/**
 * 「订单合规」任务（竞品模块: orderCompliance）
 *
 * 竞品的 orderCompliance 是个**组合任务**：对每个商品依次驱动三类待办，
 * 每类都是 `pageInfo → updateByTemplate` 的 pass-through 模式：
 *   compliance    → 商品合规/清关属性（我们已单独实现为「合规任务」）
 *   livePhoto     → 实拍图（本任务新增）
 *   qualification → 资质（按**模板商品已上传的资质文件复用**提交上传，见 §3.15/§2.19）
 *                   ——原先记为「本工具没有资质文件来源」是误判：文件来自模板商品 certDetail
 *                   的 product_cert_info.inspect_report_files[].original_file_url，不需要本地文件
 *
 * 全部来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · public__electron__service__temu__task__orderCompliance.js
 *       调用 compliance / livePhoto / qualification 的 pageInfo + updateByTemplate；
 *       带 _cache（同一商品只查一次 pageInfo）
 *   · public__electron__api__temu__productLivePhoto.js
 *       pageInfo(spuId)   → POST /api/flash/real_picture/list，body {spu_id_list:[spuId]}
 *       updateByTemplate(spu) → POST /api/flash/real_picture/upload_new，
 *         body = { confirm_type: 4, spu_id, goods_id,
 *                  real_picture_info_list: [0,1].map(i => ({
 *                    position: i + 1,
 *                    is_same_sku: spu.position_detail?.[i]?.is_same_sku,
 *                    sku_photo_info_list: spu.sku_info.map(s => ({
 *                      sku_id: s.sku_id,
 *                      image_list: spu.position_detail?.[i]?.sku_photo_info_list?.[0]?.image_list,
 *                    })),
 *                  })) }
 *   · public__electron__api__temu__productQualification.js（已实现为 product-qualification-task.mjs）
 *       pageInfo(productId) → POST /mms/arbok/product_cert/query/list，body {product_ids:[productId]}
 *                             → product_with_cert_list[0]
 *       certDetail         → POST /mms/arbok/product_cert/query/detail {product_id,cert_type}
 *       upload             → POST /bg-lich-mms/cert/product/upload（只处理 upload_status===6 的模板项）
 *
 * 三段顺序对齐 §2.19：合规 → 实拍图 → 资质；三段可各自开关。
 * 失败口径按契约区分：合规/实拍图失败 → rethrow（中断该项后续段）；
 * **资质失败被吞掉（只记日志）** → 写进 skippedParts，不中断。
 *
 * 默认演练；真执行需确认令牌。
 */

import { registerTask } from './task-runner.mjs';
import { buildComplianceSubmission } from './compliance-task.mjs';
import {
  PATH_QUAL_UPLOAD,
  qualificationPageInfo,
  templateQualificationInfo,
  resetQualificationCache,
  updateByTemplate,
} from './product-qualification-task.mjs';

export const ORDER_COMPLIANCE_TASK_ID = 'orderCompliance';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'ORDER_COMPLIANCE';
/** 真执行单次上限 */
export const REAL_MAX = 200;

const PATH_LIVE_PHOTO_LIST = '/api/flash/real_picture/list';
const PATH_LIVE_PHOTO_UPLOAD = '/api/flash/real_picture/upload_new';
const PATH_COMPLIANCE_EDIT = '/ms/bg-flux-ms/compliance_property/edit_compliance';
/** 实拍图确认类型（竞品固定 4） */
export const LIVE_PHOTO_CONFIRM_TYPE = 4;

/**
 * 实拍图位置索引：**契约写死的 [0,1]**，不是「按 position_detail 长度展开」。
 *
 * 依据：解码源码 `productLivePhoto.updateByTemplate(spu)` 里是
 *   `real_picture_info_list: [0,1].map(i => ({ position: i+1, is_same_sku: spu.position_detail?.[i]?.is_same_sku, … }))`
 * （本文件头注释 L20-26 逐字记录），全程用可选链访问 → 位置不足时照样产出 2 条（字段为 undefined）。
 *
 * ⚠ 取舍（CORR-5，2026-11-12 由「已登记偏离」转为按契约实现）：
 *   若平台回传 3 个及以上的 position，第 3 条起**按契约不发**（与竞品行为一致）。
 *   改回 `positions.map(...)` 会让本断言又变成偏离，请先重新裁定契约再动。
 */
const LIVE_PHOTO_POSITION_INDEXES = Object.freeze([0, 1]);

const YN = [{ value: true, label: '是' }, { value: false, label: '否' }];

/** 只读：查商品的实拍图信息 */
export async function livePhotoPageInfo({ client, spuId }) {
  return client.globalReq(PATH_LIVE_PHOTO_LIST, { spu_id_list: [Number(spuId)] }, { method: 'POST' });
}

/** 从 pageInfo 结果里取出该 SPU 的行（兼容 data/list/rows/pageItems 几种包法） */
export function pickSpuRow(info, spuId) {
  const rows = info?.data ?? info?.list ?? info?.rows ?? info?.pageItems ?? [];
  if (Array.isArray(rows)) {
    return rows.find((r) => Number(r?.spu_id ?? r?.spuId) === Number(spuId)) ?? rows[0] ?? null;
  }
  return rows && typeof rows === 'object' ? rows : null;
}

/** 复刻竞品 livePhoto 的 upload_new 请求体；缺关键字段返回 null（不发请求） */
export function buildLivePhotoBody({ spu }) {
  if (!spu || spu.spu_id === undefined || spu.goods_id === undefined) return null;
  const skuInfo = Array.isArray(spu.sku_info) ? spu.sku_info : [];
  const positions = Array.isArray(spu.position_detail) ? spu.position_detail : [];
  // 守卫：一个位置都没有 = 没有实拍图信息可提交，不发请求（竞品的可选链会产出 2 条空记录，
  // 但那是「无意义的写」；本守卫是本工具的有意加固，不改契约可见形状）
  if (!skuInfo.length || !positions.length) return null;
  return {
    confirm_type: LIVE_PHOTO_CONFIRM_TYPE,
    spu_id: spu.spu_id,
    goods_id: spu.goods_id,
    real_picture_info_list: LIVE_PHOTO_POSITION_INDEXES.map((i) => ({
      position: i + 1,
      is_same_sku: spu.position_detail?.[i]?.is_same_sku,
      sku_photo_info_list: skuInfo.map((s) => ({
        sku_id: s?.sku_id,
        image_list: spu.position_detail?.[i]?.sku_photo_info_list?.[0]?.image_list,
      })),
    })),
  };
}

registerTask({
  id: ORDER_COMPLIANCE_TASK_ID,
  label: '订单合规',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  note: '按 SPU 批量处理「商品合规」「实拍图」「资质」三类待办（对齐竞品 orderCompliance 的三段顺序）。资质那一类按模板商品已上传的资质文件复用提交（upload_status===6 项，fileUrl 取自模板商品 certDetail，不需本地文件）。前两类是只读查询后原样回传的确认动作，不修改任何属性值。⚠仍属影响上架的写操作，默认演练。',
  fields: [
    { name: 'enableCompliance', label: '处理商品合规', type: 'select', required: true, options: YN, default: true },
    { name: 'enableLivePhoto', label: '处理实拍图', type: 'select', required: true, options: YN, default: true },
    { name: 'enableQualification', label: '处理资质上传', type: 'select', required: true, options: YN, default: true },
    { name: 'templateProductId', label: '资质模板商品 SPU（留空=用本商品自身）', type: 'text' },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  // 批次级：清空模板侧 pageInfo 缓存（对齐 §2.19 的 `_cache` 在 doTask 开始时清空）。无请求。
  async beforeRun() { resetQualificationCache(); return null; },
  item: { key: 'productId', label: 'SPU（productId）', hint: '每行一个 productId；没有对应待办的会自动跳过' },
  async runItem({ client, item, options, dryRun }) {
    const spuId = Number(item.payload?.productId ?? item.payload?.spuId ?? item.key);
    if (!Number.isFinite(spuId) || spuId <= 0) return { skipped: true, message: 'productId 非法' };

    const doCompliance = options?.enableCompliance !== false;
    const doLivePhoto = options?.enableLivePhoto !== false;
    const doQualification = options?.enableQualification !== false;
    if (!doCompliance && !doLivePhoto && !doQualification) return { skipped: true, message: '三个开关都是否，无事可做' };

    const plan = [];       // 演练用：将要发送的报文
    const done = [];       // 真执行结果
    const skippedParts = [];

    // ① 商品合规（pass-through，与「合规任务」共用同一套构造）
    if (doCompliance) {
      const built = await buildComplianceSubmission({ client, spuId });
      if (built.skipReason) {
        skippedParts.push(`合规跳过：${built.skipReason}`);
      } else if (dryRun) {
        plan.push(`POST ${PATH_COMPLIANCE_EDIT} ${JSON.stringify(built.body)}`);
      } else {
        await client.globalReq(PATH_COMPLIANCE_EDIT, built.body, { method: 'POST' });
        done.push(`合规已提交（${built.templates.length} 个模板）`);
      }
    }

    // ② 实拍图（pass-through）
    if (doLivePhoto) {
      const info = await livePhotoPageInfo({ client, spuId });
      const spu = pickSpuRow(info, spuId);
      const body = buildLivePhotoBody({ spu });
      if (!body) {
        skippedParts.push('实拍图跳过：未查到可提交的实拍图信息（缺 sku_info/position_detail）');
      } else if (dryRun) {
        plan.push(`POST ${PATH_LIVE_PHOTO_UPLOAD} ${JSON.stringify(body)}`);
      } else {
        await client.globalReq(PATH_LIVE_PHOTO_UPLOAD, body, { method: 'POST' });
        done.push(`实拍图已提交（${body.real_picture_info_list.length} 个位置）`);
      }
    }

    // ③ 资质（按模板商品已上传的资质文件复用；对齐 §2.19 的 doQualification）
    //   §2.19：**资质上传失败被吞掉（只记日志）**，不中断子任务 —— 所以这一段整体包在
    //   try/catch 内、把失败写进 skippedParts，与上面两段的 rethrow 行为明确区分。
    if (doQualification) {
      try {
        // 预检：目标商品没有资质行（product_with_cert_list 为空）= 没有「待上传/上传失败」待办
        const targetInfo = await qualificationPageInfo({ client, productId: spuId });
        if (!targetInfo) {
          skippedParts.push('资质跳过：无资质待办');
        } else {
          const templateProductId = Number(options?.templateProductId) > 0
            ? Number(options.templateProductId)
            : spuId;
          // 模板 = 本商品时直接复用刚取到的行，不重复查询；否则按批次缓存取一次
          const templateInfo = templateProductId === spuId
            ? targetInfo
            : await templateQualificationInfo({ client, productId: templateProductId });
          // 对齐 §2.19：模板侧取不到 / not_edit →「模板商品已被删除」（被下面的 catch 吞掉）
          if (!templateInfo || templateInfo.not_edit) throw new Error('模板商品已被删除');

          const res = await updateByTemplate({
            client, templateCertInfo: templateInfo, templateProductId, targetProductId: spuId, dryRun,
          });
          if (dryRun) {
            for (const payload of res.payloads) plan.push(`POST ${PATH_QUAL_UPLOAD} ${JSON.stringify(payload)}`);
          } else if (res.submitted.length) {
            done.push(`资质已提交（${res.submitted.length} 项：${res.submitted.join(',')}）`);
          }
          for (const s of res.skipped) skippedParts.push(`资质跳过：${s.message}`);
          if (!res.payloads.length && !res.skipped.length) {
            skippedParts.push('资质跳过：模板商品没有待上传（upload_status===6）的资质项');
          }
        }
      } catch (e) {
        // §2.19：资质失败只记日志、不中断（与合规/实拍图的 rethrow 不同）
        skippedParts.push(`资质跳过：${String(e?.message ?? e)}`);
      }
    }

    if (dryRun) {
      if (!plan.length) return { skipped: true, message: skippedParts.join('；') || '无动作可执行' };
      return { ok: true, message: `演练：${plan.join(' ｜ ')}` };
    }

    if (!done.length) return { skipped: true, message: skippedParts.join('；') || '无动作可执行' };
    const msg = [...done, ...skippedParts].join('；');
    return { ok: true, message: `${msg}（SPU ${spuId}）` };
  },
});
