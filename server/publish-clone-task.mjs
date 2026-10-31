/**
 * 「商品发布任务」（竞品 tab: publish）—— **克隆发布**实现
 *
 * 语义：把一个**已存在**的商品（源商品 SPU）的详情当作模板，重建一份发布体并提交，
 * 从而在店里生成一个同款新商品。与竞品原始 publish 的差别见下。
 *
 * 为什么走克隆路径而不是复刻竞品的 Excel 路径：
 *   契约 docs/contracts/stuck-items.md#S-2 记载竞品 `publish` 依赖
 *   「Excel 模板解析 → 图片下载/裁剪/上传 → 类目与规格模板匹配 → 草稿创建 → 提交」的强耦合多段链路，
 *   且日志无成功终态。克隆路径以平台详情为输入，**源商品自带类目链与已托管图片**，因此：
 *     · 不需要 anniston-agent-seller/category/template/query 与 skuspec/byName/queryOrAdd
 *     · 不需要 material/create → galerie/store_image → material/edit 图片上传链路
 *     · 不需要本地 xlsx、文件占用重试、商品 ID 回写与失败导出
 *   已实测（2026-10-30）：draft/add 返回 productDraftId、draft/save 通过。详见 S-2 的「实测更新」节。
 *
 * 接口（反混淆自竞品 app.asar v2.4.32）：
 *   · POST /visage-agent-seller/product/query          { productId }            （单数！只读，取详情）
 *   · POST /visage-agent-seller/product/draft/add      { catId } → productDraftId
 *   · POST /visage-agent-seller/product/add            payload（含 productDraftId）← 真发布
 *   · POST /visage-agent-seller/product/draft/save     payload（失败时兜底保留草稿）
 *
 * 发布体的构造与对齐：
 *   · server/publish-builder.mjs  详情 → payload（既有实现，未改动）
 *   · server/publish-align.mjs    按权威 util utils__productPublishTemplate.js#L371-L399 整形顶层 schema
 *
 * 引擎负责演练/限速/限流退避/停止/续跑/失败清单，runItem 只管「发布一个商品」这件事。
 */

import { registerTask } from './task-runner.mjs';
import { buildAddPayload } from './publish-builder.mjs';
import { alignToAuthoritativeSchema, verifySchema } from './publish-align.mjs';

export const PUBLISH_TASK_ID = 'publish';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'PUBLISH_CLONE';
/** 真执行单次上限（演练不限）。发布不可逆且平台校验重，故取小值。 */
export const REAL_MAX = 10;

registerTask({
  id: PUBLISH_TASK_ID,
  label: '商品发布任务',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  note: '克隆发布：以源商品 SPU 的详情为模板重建发布体并提交，生成同款新商品。'
    + '源商品自带类目链与已托管图片，故不需要类目规格接口与图片上传链路。'
    + '真发布会真实上架（不可逆），且契约记载发布失败是常态；失败时会自动保存草稿以保留工作。'
    + '标题默认沿用源商品，建议用「标题后缀」区分。',
  fields: [
    { name: 'productNameSuffix', label: '标题后缀', type: 'text', default: '', hint: '拼在源商品标题之后；留空则标题与源商品完全相同' },
    { name: 'catId', label: '类目 ID（留空取源商品最深类目）', type: 'number' },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 1, min: 1, max: 20 },
  ],
  item: { key: 'productId', label: '源商品 ID', hint: '每行一个 productId（要作为模板的 SPU）' },
  async runItem({ client, item, options, dryRun }) {
    const productId = Number(item.payload?.productId ?? item.key);
    if (!Number.isFinite(productId) || productId <= 0) {
      return { skipped: true, message: 'productId 非法' };
    }

    // 1) 只读取源商品详情
    let detail;
    try {
      detail = await client.productDetail(productId);
    } catch (e) {
      // 「商品查不到」是可跳过的业务态；其余异常交引擎按失败处理
      if (/Product ID cannot be empty|不存在/.test(e.message ?? '')) {
        return { skipped: true, message: `源商品 ${productId} 查不到` };
      }
      return { ok: false, message: `取详情失败：${e.message}` };
    }

    const sourceName = String(detail.productName ?? '');
    if (!sourceName) return { skipped: true, message: '源商品无标题' };

    const suffix = String(options?.productNameSuffix ?? '');
    const overrides = { productName: suffix ? `${sourceName}${suffix}` : sourceName };

    // 2) 构造 + 对齐（dry 不注入 productDraftId）
    const build = (draftId) => alignToAuthoritativeSchema(buildAddPayload(detail, overrides), detail, draftId);
    let payload = build(null);

    const catId = Number(options?.catId ?? payload.lastCatId);
    if (!Number.isFinite(catId) || catId <= 0) {
      return { skipped: true, message: '源商品类目链为空，无法发布' };
    }
    if (!payload.productSkcReqs?.length) {
      return { skipped: true, message: '源商品无 SKC，无内容可发布' };
    }

    // 3) 发布体自检：缺权威字段或多出权威没见过的键都视为异常（不静默发布）
    const { missing, extra } = verifySchema(payload, { expectDraftId: false });
    if (missing.length || extra.length) {
      return { ok: false, message: `发布体 schema 异常：缺[${missing.join(',')}] 多[${extra.join(',')}]` };
    }

    // 4) 演练：只报将发生什么，零写入
    if (dryRun) {
      const skc = payload.productSkcReqs.length;
      const sku = payload.productSkcReqs.reduce((n, s) => n + (s.productSkuReqs?.length ?? 0), 0);
      return {
        ok: true,
        message: `演练：将 POST /product/draft/add {catId:${catId}} → /product/add`
          + `（标题「${overrides.productName.slice(0, 24)}」，${skc} SKC / ${sku} SKU / ${Object.keys(payload).length} 字段）`,
      };
    }

    // 5) 真执行：先建草稿拿 productDraftId，再提交
    //    （权威 util 会把 productDraftId 注入发布体；失败时补 draftSave 兜底保留）
    let draftId;
    try {
      draftId = await client.draftAdd(catId);
    } catch (e) {
      return { ok: false, message: `draft/add 失败：${e.message}（未提交，无副作用）` };
    }
    if (!draftId) return { ok: false, message: 'draft/add 未返回 productDraftId' };

    payload = build(draftId);
    try {
      const r = await client.productAdd(payload);
      const newId = r?.productId;
      if (!newId) {
        // 契约把「未返回商品 ID」列为明确失败态
        return { ok: false, message: '已提交但未返回商品 ID（草稿 ' + draftId + '）；请核实是否已发布，避免重复发布' };
      }
      return { ok: true, message: `已发布 ${newId}（草稿 ${draftId}）` };
    } catch (e) {
      try {
        await client.draftSave(payload);
        return { ok: false, message: `发布失败：${e.message}（已保存草稿 ${draftId}；请核实是否已发布，避免重复发布）` };
      } catch (e2) {
        return { ok: false, message: `发布失败：${e.message}；草稿保存也失败：${e2.message}` };
      }
    }
  },
});
