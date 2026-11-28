/**
 * 「采集商品发布」任务（id=publishFromCollect）—— 本店模板骨架 × 采集箱详情肉 → **只到草稿**
 *
 * 三件事写在最前（Session 硬约束 / PLAN-CTX §2）：
 *   ① 两种发布方式（任务选项 `publishMode`，默认 `draft`）：
 *      · draft（默认）：只到草稿 —— POST /visage-agent-seller/product/draft/add + POST /visage-agent-seller/product/draft/save，
 *        **绝不**调用正式上架（行为级负向断言仍成立：draft 模式下上架调用数 = 0）。
 *      · publish（老板 2026-11-27 授权）：draft/add → draft/save（先把工作存下）→ 正式上架 `client.productAdd`。
 *        上架失败或未返回商品 ID 时草稿已保存，返回显式失败并提示「先核实是否已发布，避免重复发布」。
 *        上架调用在本文件里**只有一处**，且只在 `publishMode === 'publish'` 且非演练时可达。
 *   ② 与既有 server/publish-clone-task.mjs（id=publish、克隆发布、令牌 PUBLISH_CLONE，仍含真发布路径）的关系：
 *      两者共享 server/publish-builder.mjs / server/publish-align.mjs / server/publish-template-merge.mjs，
 *      但语义不同 —— 克隆＝「源商品即模板」；本任务＝「本店某商品作骨架 + 采集箱 detail_json 作肉」。
 *      既有克隆任务保持原样不动（PLAN-CTX §2「不得重做」）。
 *   ③ 依赖 TASK-001/TASK-002 落地的`collected_goods.detail_json`列与内容（采集侧产出）。
 *
 * 接口（同一族；证据见 server/publish-clone-task.mjs 头注释 + 反混淆 api__temu__product.js）：
 *   · POST /visage-agent-seller/product/query       { productId }  只读，取模板骨架详情（**单数**端点）
 *   · POST /visage-agent-seller/product/draft/add   { catId } → productDraftId
 *   · POST /visage-agent-seller/product/draft/save  payload（注入 productDraftId 后保存）
 *   两个富化端点（TASK-005 已就绪）以**注入回调**形式使用：
 *   · queryOrSaveSpec(parentSpecId, specName) → specId（语义是 query**OrAdd**，属写操作 → 演练绝不调用）
 *   · queryCategoryTemplateProperties(catId) → properties[]
 *
 * 闸门顺序（坑 4：任何失败路径都不许已经建过 draft）：
 *   fetchStatus → 模板详情 → 合并构造（主销售规格 / 尺寸重量）→ schema 自检 → 素材化
 *   全部在 `draftAdd` **之前**；演练只允许 `product/query` 这一个只读调用。
 *
 * 复用不重写（R-09）：合并构造取 server/publish-template-merge.mjs 的 `buildMergedPayload`（
 *   它内部用 TASK-007 的换算/memo/富化），素材化直接调既有 `materializePayloadImages`（原地改 payload）。
 *   ⚠ 素材化后**不得重建 payload**：重建会从肉重新取源站图 URL，把素材化结果覆盖掉 —— 这正是 R-09 静默反弹点。
 */

import { registerTask } from './task-runner.mjs';
import { buildMergedPayload, loadCollectedMeat } from './publish-template-merge.mjs';
import { verifySchema } from './publish-align.mjs';
import { materializePayloadImages } from './temu-material.mjs';

export const PUBLISH_TASK_ID = 'publishFromCollect';
/** 真执行确认令牌（双门之一：令牌 + 上限） */
export const CONFIRM_TOKEN = 'PUBLISH_FROM_COLLECT';
/** 真执行单次上限（演练不限）。draft-only，但仍取小值防误批量。 */
export const REAL_MAX = 5;

/** 发布方式：只存草稿（默认）/ 正式发布（存草稿后上架） */
export const PUBLISH_MODE_DRAFT = 'draft';
export const PUBLISH_MODE_LIVE = 'publish';
export const PUBLISH_MODES = [
  { value: PUBLISH_MODE_DRAFT, label: '只存草稿' },
  { value: PUBLISH_MODE_LIVE, label: '正式发布（存草稿后上架）' },
];
/** 正式发布成功时 message 的固定前缀（publish-status.mjs 据此折叠成 published 态，改动需两边同步） */
export const LIVE_OK_PREFIX = '已发布 ';

/** 解析本次发布方式：只认字面值 'publish'，其余一律按草稿（fail-safe） */
export function publishModeOf(item, options) {
  const v = item?.payload?.publishMode ?? options?.publishMode;
  return v === PUBLISH_MODE_LIVE ? PUBLISH_MODE_LIVE : PUBLISH_MODE_DRAFT;
}

/** 从待办项解析「采集商品 goodsId」（供夹具断言复用；引擎按 item.key 传值）。 */
export function collectGoodsIdOf(item) {
  return String(item?.payload?.collectGoodsId ?? item?.key ?? '').trim();
}

/** 收集一个发布体里所有「像图片 URL」的位（去重；供演练清单报「将素材化 N 张图」）。 */
function collectImageUrls(payload) {
  const urls = new Set();
  const add = (u) => { if (typeof u === 'string' && /^https?:\/\//.test(u)) urls.add(u); };
  for (const u of (payload?.carouselImageUrls ?? [])) add(u);
  add(payload?.materialImgUrl);
  for (const skc of (payload?.productSkcReqs ?? [])) {
    for (const u of (skc.previewImgUrls ?? [])) add(u);
    add(skc.colorImageUrl);
    for (const sku of (skc.productSkuReqs ?? [])) add(sku.thumbUrl);
  }
  for (const g of (payload?.goodsLayerDecorationReqs ?? [])) {
    for (const c of (g.contentList ?? [])) add(c.imgUrl);
  }
  return [...urls];
}

/**
 * 写入清单（Session 硬约束：每次真写前逐条打印，stdout + 返回体；**不得**用「详见 manifest」概括代替）。
 * 逐条输出：fetchStatus / provenance.notAvailable[] / 骨架与肉来源 / counts / 图片素材化统计 /
 * 每条换算（含 factor+assumed，R-05/C-04）/ sources / sizeTemplateIds / warnings / 富化调用次数 /
 * 末行「将调用 draft/add → draft/save」。
 * @param {object} manifest buildMergedPayload 的 manifest（本模块会补 fetchStatus / materialized）
 * @param {object} payload  合并后的发布体（读 productDraftId / lastCatId / sizeTemplateIds）
 * @returns {string[]}
 */
export function formatWriteManifest(manifest, payload) {
  const m = manifest ?? {};
  const counts = m.counts ?? {};
  const lines = [];
  lines.push('【写入清单】采集商品 ' + (m.goodsId ?? '?') + ' → 模板 ' + (m.templateProductId ?? '?'));
  lines.push('  fetchStatus=' + (m.fetchStatus ?? 'null') + '（本闸门只接受 ok）');
  const na = m.provenance?.notAvailable ?? [];
  lines.push('  provenance.notAvailable=[' + na.join(',') + ']' + (na.length ? '（采集侧未取到，已按策略回退/登记）' : '（无）'));
  for (const p of na) lines.push('    · 未采集到：' + p);
  lines.push('  骨架来源=模板商品（server/publish-builder.mjs + server/publish-align.mjs） / 肉来源=collected_goods.detail_json');
  lines.push('  counts: skc=' + (counts.skc ?? 0) + ' sku=' + (counts.sku ?? 0)
    + ' carouselImages=' + (counts.carouselImages ?? 0) + ' specProperties=' + (counts.specProperties ?? 0)
    + ' sizeTemplates=' + ((payload?.sizeTemplateIds ?? []).length));

  const mat = m.materialized;
  lines.push('  图片素材化：' + (mat
    ? ('totalHandles=' + mat.totalHandles + ' uniqueUrls=' + mat.uniqueUrls + ' uploaded=' + mat.uploaded
      + ' skippedByLimit=' + (mat.skippedByLimit ?? 0))
    : '（演练不素材化 / 真执行未到此处）'));

  for (const c of (m.conversions ?? [])) {
    lines.push('  [换算] ' + c.field + ': ' + c.input + ' → factor=' + c.factor
      + '（assumed=' + !!c.assumed + ', declaredUnit=' + (c.declaredUnit ?? '') + '） → ' + c.output);
  }
  const s = m.sources ?? {};
  lines.push('  sources: price=' + s.price + ' volume=' + s.volume + ' weight=' + s.weight
    + ' netWeight=' + s.netWeight + ' extCode=' + s.extCode);
  // CORR-001：采集列表价显式登记为「已知不消费」，不得当死字段。
  lines.push('  采集列表价 listPrice=' + (m.collectedListPrice ?? 'null') + '（sources.listPrice=' + (s.listPrice ?? 'none')
    + '，已知不消费：发布体价格取自模板 supplierPrice/suggestedPrice）');
  lines.push('  sizeTemplateIds=' + JSON.stringify(payload?.sizeTemplateIds ?? []) + '（未做 sizespec 克隆）');
  for (const w of (m.warnings ?? [])) lines.push('  ' + w);

  const resolved = m.enrich?.resolvedSpecIds ?? 0;
  lines.push('  富化：enrich(catId=' + (m.lastCatId ?? 'null') + ') 调用 ' + (m.enrich?.called ?? 0)
    + ' 次；queryOrSaveSpec 唯一组合 ' + resolved + ' 个');

  const catId = m.lastCatId ?? payload?.lastCatId ?? '?';
  const draftId = payload?.productDraftId;
  lines.push('  将调用 POST /visage-agent-seller/product/draft/add {catId:' + catId + '} → POST /visage-agent-seller/product/draft/save'
    + (draftId != null ? '（productDraftId=' + draftId + '）' : '（含 productDraftId）'));
  return lines;
}

registerTask({
  id: PUBLISH_TASK_ID,
  label: '采集商品发布',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  note: '以本店某商品为骨架 + 采集箱 detail_json 为肉，合并构造发布体。发布方式默认「只存草稿」（product/draft/add + product/draft/save）；'
    + '选「正式发布」时先存草稿再正式上架（不可逆；上架失败时草稿已保留）。detail_json.fetchStatus !== "ok" 时直接拒绝。'
    + '真执行需 confirm="PUBLISH_FROM_COLLECT"，上限 5/次。真写前逐条打印写入清单（含 notAvailable / 换算 factor / warnings）。',
  fields: [
    { name: 'templateProductId', label: '模板商品 SPU（本店，供骨架）', type: 'number', required: true, hint: '来自 POST /visage-agent-seller/product/query（单数 productId）；建议选一个属性/规格配置完整的本店商品' },
    { name: 'productNameSuffix', label: '标题后缀', type: 'text', default: '', hint: '拼在采集标题之后' },
    { name: 'priceUnit', label: '采集价单位', type: 'text', default: '', hint: '留空=按权威假设「元」×100 换算；填 cent 表示采集值已是最小单位（不再乘）' },
    { name: 'publishMode', label: '发布方式', type: 'select', default: PUBLISH_MODE_DRAFT, options: PUBLISH_MODES, hint: '正式发布 = 存草稿后直接上架（不可逆）' },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 1, min: 1, max: 5 },
  ],
  item: { key: 'collectGoodsId', label: '采集商品 goodsId', hint: '每行一个 collected_goods.goods_id（采集箱里的商品，不是本店商品）' },
  // 按钮文案（未映射到 PICK_FIELD_MAP 的 key → 走「载入采集箱商品」而非「选择商品」）
  candidatesLabel: '载入采集箱商品',
  // 刻意不设 autoLoadCandidates：避免「待办留空 → 自动把整个采集箱变成待发布」
  /**
   * 只读列采集箱候选（本地、不碰 Temu）。`./db.mjs` **懒加载** —— 采集库不是任务库，
   * 顶层 import 会让每次 `npm test`（导入 tasks-all）打开真实 data/temu.db 并执行建表/WAL。
   */
  async listCandidates({ limit = 200 } = {}) {
    // ARCH-003：collected_goods 读取收敛到 server/db.mjs 的唯一导出（本模块不再持有 SQL 文本、不自行开库）。
    const { listCollectedSummaries } = await import('./db.mjs');
    return listCollectedSummaries({ limit }).map((r) => ({
      key: r.goodsId,
      label: r.goodsId + '（详情:' + r.fetchStatus + '）' + (r.title ? ' ' + String(r.title).slice(0, 24) : ''),
      line: r.goodsId,
    }));
  },
  /**
   * 第 2 参是**测试注入缝**：引擎只传第 1 参（默认值即真实实现）；夹具用第 2 参注入桩，
   * 从而零网络、零真实库读取地验证 R-03 闸门 / 演练零写 / 真执行链路。
   */
  async runItem({ client, item, options, dryRun }, { materialize = materializePayloadImages, loadMeat = loadCollectedMeat } = {}) {
    // 步骤 1：goodsId 校验
    const goodsId = collectGoodsIdOf(item);
    if (!goodsId) return { ok: false, message: '缺少采集商品 goodsId（item.key / payload.collectGoodsId）' };
    // 发布方式：只认字面值 'publish' 才正式上架，其余一律只存草稿（fail-safe）
    const live = publishModeOf(item, options) === PUBLISH_MODE_LIVE;

    // 步骤 2：手填的模板 SPU（可空 —— 淘金迁移来的商品自带引用模板，校验挪到取到采集肉之后的步骤 3b）
    const given = (v) => (v === null || v === undefined || v === '' || Number(v) === 0 ? undefined : v);
    const explicitTemplateId = given(item?.payload?.templateProductId) ?? given(options?.templateProductId);

    // 步骤 3（R-03 第一道闸门）：采集肉。异常原样转显式失败（不吞错误 —— loadCollectedMeat→meatFromDetailJson
    //   的错误消息里已带 `fetchStatus=<值>` 字面值）。此闸门在 draftAdd 之前，故不会在平台留下草稿。
    let meat;
    try {
      meat = await loadMeat(goodsId);
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
    // 显式复核字面值（防注入实现绕过；真实 loadCollectedMeat 返回的 meat 无顶层 fetchStatus，此时依赖它自己的抛错）
    const meatFetchStatus = meat?.fetchStatus ?? meat?.provenance?.fetchStatus ?? null;
    if (meatFetchStatus !== null && meatFetchStatus !== 'ok') {
      return { ok: false, message: '采集详情 fetchStatus=' + meatFetchStatus + ' 不是 ok，拒绝建 draft（R-03）' };
    }

    // 步骤 3b：模板 SPU —— 手填优先，否则用商品自带的引用模板（淘金迁移数据）；都没有则拒绝
    const templateProductId = Number(explicitTemplateId ?? meat?.template?.productId);
    if (!Number.isFinite(templateProductId) || templateProductId <= 0) {
      return { ok: false, message: '模板商品 SPU 必填且必须为正数（本店商品，供骨架）：未手填，采集数据里也没有引用的商品模板' };
    }

    // 步骤 4：模板骨架详情（只读）
    let templateDetail;
    try {
      templateDetail = await client.productDetail(templateProductId);
    } catch (e) {
      return { ok: false, message: '取模板商品详情失败：' + (e?.message ?? e) };
    }
    if (!templateDetail?.productName) {
      return { ok: false, message: '模板商品 ' + templateProductId + ' 无标题（可能查不到/无权访问）' };
    }

    const mallType = client?.mallType ?? 0;
    const priceUnit = String(options?.priceUnit ?? '');
    const suffix = String(options?.productNameSuffix ?? '');

    // 步骤 5：合并构造（dry 与真执行都构造，但注入的富化回调不同）。
    //   演练注入桩：resolveSpecId 返回 0 占位并记录「将解析 N 个规格值」；enrich 不发请求。
    const dryPlan = { specCalls: [], enrichCalls: [] };
    let resolveSpecId;
    let enrich;
    if (dryRun) {
      resolveSpecId = async (pid, name) => { dryPlan.specCalls.push({ parentSpecId: pid, specName: name }); return 0; };
      enrich = async (catId) => { dryPlan.enrichCalls.push(catId); return []; };
    } else {
      resolveSpecId = (pid, name) => client.queryOrSaveSpec(pid, name);
      enrich = (catId) => client.queryCategoryTemplateProperties(catId);
    }

    let payload;
    let manifest;
    try {
      const built = await buildMergedPayload({
        templateDetail,
        meat,
        templateProductId,
        mallType,
        draftId: null,
        resolveSpecId,
        enrich,
        priceUnit,
      });
      payload = built.payload;
      manifest = built.manifest;
    } catch (e) {
      // 「主销售规格为空…」「尺寸重量缺失…」「fetchStatus…」等都在这里被转成显式失败（不静默）
      return { ok: false, message: '发布体构造失败（拒绝建 draft）：' + (e?.message ?? e) };
    }
    if (suffix) {
      payload.productName = String(payload.productName ?? '') + suffix;
      manifest.warnings.push('ℹ 标题后缀已追加：' + suffix);
    }
    // ARCH-002：colorImageUrl 未生成（querySuggestSkcColorImage deferred）时**显式告警**而非静默丢源站色板图。
    const skcColorMissing = (payload.productSkcReqs ?? []).filter((s) => s?.colorImageUrl == null).length;
    if (skcColorMissing > 0) {
      const w = '⚠ colorImageUrl 未生成（' + skcColorMissing + ' 个 SKC；querySuggestSkcColorImage 第 4 个网络端点 deferred）：'
        + '源站 SKC 颜色图未携带进发布体，SKC 色板图槽留空 —— 已显式告警，非静默丢弃（DEF-4）。';
      manifest.warnings.push(w);
      console.warn(w);
    }
    // 合并模块的 manifest.fetchStatus 取 meat.provenance.fetchStatus（真实 envelope 没有该字段）；
    // 这里用本模块复核实测到的 fetchStatus 覆盖，保证写入清单展示真实状态。
    manifest.fetchStatus = meatFetchStatus;

    // 步骤 6：发布体 schema 自检（与克隆任务同口径：缺权威字段 / 多出权威没见过的键都算异常）
    const v1 = verifySchema(payload, { expectDraftId: false, mallType });
    if (v1.missing.length || v1.extra.length) {
      return { ok: false, message: '发布体 schema 异常（未建 draft）：缺[' + v1.missing.join(',') + '] 多[' + v1.extra.join(',') + ']' };
    }

    // 步骤 7（R-09 素材化）：真执行才做；演练不调用。原地修改 → 之后禁止重建 payload。
    let mat = null;
    if (!dryRun) {
      try {
        mat = await materialize(client, payload, { log: (msg) => console.log('   ' + msg) });
      } catch (e) {
        return { ok: false, message: '图片素材化失败（拒绝建 draft）：' + (e?.message ?? e) };
      }
      // R-09 素材化完成判据（修正版）。
      // 旧判据「图位 URL 里还含 kwcdn」**不成立**：真实 store_image 返回的**本账号素材** URL 形如
      //   img.kwcdn.com/product/<本账号 hash>/x.jpg
      // 与源站商品图 img.kwcdn.com/product/<源站 hash>/y.jpg **同 host、同路径形态**，
      // （两处都只是 URL 形状示意，不带 scheme —— AT-L0-04 禁止任务模块出现 base URL 字面量）
      // 于是该判据对**正确的**素材化结果恒为真 → 真上传 10 张后仍被误拒、draft/add 0 次
      // （AT-L1-15 与 AT-L2-04 实测取证；变异体 M8 摘掉本守卫即转绿）。
      // 新判据：以 materializePayloadImages 自己的替换台账为准 —— 每个图位都必须被 mapping 覆盖。
      const matValues = new Set(Object.values(mat.mapping ?? {}));
      const unbacked = collectImageUrls(payload).filter((u) => !matValues.has(u));
      if (mat.replaced < mat.totalHandles || unbacked.length) {
        return {
          ok: false,
          message: '素材化未完成：图位未被本账号素材全覆盖（已替换 ' + mat.replaced + '/' + mat.totalHandles
            + '，未覆盖 URL ' + unbacked.length + ' 个'
            + (unbacked.length ? '：' + unbacked.slice(0, 3).map((u) => u.slice(-40)).join(', ') : '')
            + '），拒绝建 draft（R-09）',
        };
      }
    }
    manifest.materialized = mat;

    // 步骤 8：写入清单（真写前逐条打印；stdout + 返回体）
    const lines = formatWriteManifest(manifest, payload);
    for (const l of lines) console.log(l);

    // 步骤 9：演练出口（零写）
    if (dryRun) {
      const uniqueSpecs = new Set(dryPlan.specCalls.map((x) => x.parentSpecId + '|' + x.specName)).size;
      const imgCount = collectImageUrls(payload).length;
      return {
        ok: true,
        message: '演练（零写入，发布方式=' + (live ? '正式发布' : '只存草稿') + '）：未调用 queryOrSaveSpec/queryCategoryTemplateProperties/materializePayloadImages/draft/add/draft/save' + (live ? '/正式上架' : '') + '；'
          + '将解析 ' + uniqueSpecs + ' 个规格值、素材化 ' + imgCount + ' 张图、写入 ' + Object.keys(payload).length + ' 个顶层字段。清单：' + lines.join(' | '),
      };
    }

    // 步骤 10：真执行 —— 先 draft/add 拿 productDraftId，注入后 draft/save；publishMode=publish 时再走步骤 11 正式上架
    let draftId;
    try {
      draftId = await client.draftAdd(payload.lastCatId);
    } catch (e) {
      return { ok: false, message: 'draft/add 失败：' + (e?.message ?? e) + '（未提交，无副作用）' };
    }
    if (!draftId) return { ok: false, message: 'draft/add 未返回 productDraftId' };
    // 直接注入 productDraftId，**不重建** buildMergedPayload（重建会覆盖步骤 7 的素材化结果，R-09）
    payload.productDraftId = draftId;
    const v2 = verifySchema(payload, { expectDraftId: true, mallType });
    if (v2.missing.length || v2.extra.length) {
      return { ok: false, message: '发布体 schema 异常（注入 productDraftId 后）：缺[' + v2.missing.join(',') + '] 多[' + v2.extra.join(',') + ']' };
    }
    const lines2 = formatWriteManifest(manifest, payload);
    if (live) lines2.push('  发布方式=正式发布：draft/save 成功后将正式上架（不可逆）');
    for (const l of lines2) console.log(l);
    try {
      await client.draftSave(payload);
    } catch (e) {
      return { ok: false, message: 'draft/save 失败：' + (e?.message ?? e) + '（草稿 ' + draftId + ' 已创建但未保存' + (live ? '，未上架' : '') + '）' };
    }
    if (!live) {
      return { ok: true, message: '已存草稿 ' + draftId + '（未做真发布）：' + lines2.join(' | ') };
    }

    // 步骤 11（仅 publishMode=publish）：正式上架。草稿已保存，失败也不丢工作。
    let added;
    try {
      added = await client.productAdd(payload);
    } catch (e) {
      return { ok: false, message: '正式发布失败：' + (e?.message ?? e) + '（草稿 ' + draftId + ' 已保存；请先在平台核实是否已发布，避免重复发布）' };
    }
    const newId = added?.productId;
    if (!newId) {
      return { ok: false, message: '已提交正式发布但未返回商品 ID（草稿 ' + draftId + '）；请在平台核实是否已发布，避免重复发布' };
    }
    return { ok: true, message: LIVE_OK_PREFIX + newId + '（草稿 ' + draftId + '）：' + lines2.join(' | ') };
  },
});
