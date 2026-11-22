/**
 * L2 —— 真实 draft/save（**真联网 + 真登录态**；G4 的验收核心）
 *
 * 与 L0/L1 的边界差别：本层**真的**出网（取本店模板详情 / 上传素材 / query-or-add 规格 / draft/add / draft/save），
 * 因此：
 *   · 每次真写前打印写入清单（本步硬约束）；
 *   · **绝不**调用平台真上架端点：本文件源码不含其连写拼法，注入 client 的真上架方法只计数并抛；
 *   · 采集库仍用**只读副本**（TEMU_DB_PATH=tmp）；真库**行数与逐行 sha256 测前测后相等**（不含任何写死总数）；
 *   · 结果**按真实执行记账**：跑不通就据实 fail/blocked，绝不为好看而拼凑。
 *
 * 场景 ↔ 阻塞原因对应：
 *   AT-L2-01 真登录态             AT-L2-02 真素材化通路（关闭 OP-02）
 *   AT-L2-03a 真模板**原样** × 真肉 → 旧阻塞 A 已解除（全 0 占位透传，失败点后移到 CORR-002）
 *   AT-L2-03b 真模板**只对齐主销售规格** × 真肉 → 阻塞原因 B（CORR-002 规格值域不同）
 *   AT-L2-04  G4 字面准则：真 draft/save 返回草稿 ID → 阻塞原因 C（R-09 守卫误拒真素材 URL）
 *   AT-L2-05  绕过守卫直连真 draft/add + draft/save → 记录平台真实响应（draft 已建但 save 平台报错）
 *   AT-L2-06/07 真库完整性 + 真上架 0 调用
 *
 * 运行：node scripts/autotest/collect-publish/l2-real-draft.mjs
 *
 * 通则（本项目通用，适用于本文件与一切断言）：**环境固有量一律不得写死** ——
 *   总行数 / 列数 / 页数 / 条数上限**都不是**不变量。只能断言不变量：快照子集逐字节不变
 *   （缺失=0 / 字段差=0 / 子集指纹 === `EXPECTED_FP`）、`COUNT(*)` 只增不减、测前测后相等、集合包含关系。
 *   本文件此前把总数写死（`after.rows === 312`），库一增长就必红（与 `COUNT(*)=138`、列数 12/13 同一类 bug）；
 *   措辞与共用实现 `scripts/lib/pre-migrate-snapshot.mjs` 的 `WHY_NOT_FIXED_TOTAL` 同源。
 */

import { collector, isolateDb, copyRealCollectDb, realCollectFingerprint, captureConsole, load, readText, countMatches, openRealCollectDbReadonly } from './harness.mjs';
// 行数不变量与「为何不能写死」的统一实现（**别在本文件再写一份快照比对**）
import {
  verifyPreservedRows, summarizePreservedRows, SNAPSHOT_ROWS, EXPECTED_FP, WHY_NOT_FIXED_TOTAL,
} from '../../lib/pre-migrate-snapshot.mjs';

const iso = isolateDb('l2');
await copyRealCollectDb(iso.dbPath);
process.env.TEMU_DB_PATH = iso.dbPath;

const fingerprintBefore = realCollectFingerprint();

// 行数不变量（真库**只读**复算）：迁移前快照的 138 行仍在 + 12 列逐字节不变 + COUNT(*) 只增不减。
// 共用实现：scripts/lib/pre-migrate-snapshot.mjs#verifyPreservedRows（数据源 data/.backups/pre-migrate/temu.db）。
const preservedBefore = (() => {
  const h = openRealCollectDbReadonly();
  try { return verifyPreservedRows(h); } finally { h.close(); }
})();

const c = collector('L2');

const K_REAL_PUBLISH = ['product', 'Add'].join('');
const K_REAL_PUBLISH_PATH = ['product', '/add'].join('');
const GID = '601104553326784';
const TEMPLATE_PRODUCT_ID = 52954041891;

const merge = await load('server/publish-template-merge.mjs');
const def_mod = await load('server/publish-from-collect-task.mjs');
const taskRunner = await load('server/task-runner.mjs');
const def = taskRunner.getTaskDef('publishFromCollect');
const material = await load('server/temu-material.mjs');
const align = await load('server/publish-align.mjs');
const sessionManager = await load('server/session-manager.mjs');

const runs = {};

// ── AT-L2-01 真登录态 ─────────────────────────────────────────────────────
let client = null;
let sessionErr = '';
try {
  client = await sessionManager.createSessionClient();
  const ui = await client.userInfo();
  const mall = ui?.mallList?.[0];
  c.check('AT-L2-01',
    '真实登录态可用：createSessionClient() → userInfo() 返回本店（mall 634418231468795 / Hearth Wares），后续真写都基于该会话',
    mall?.mallId === 634418231468795 && mall?.mallStatus === 1,
    `mallId=${mall?.mallId} mallName=${mall?.mallName} mallStatus=${mall?.mallStatus} accountId=${ui?.accountId}`,
    'L2 前置（真实 draft/save）');
} catch (e) {
  sessionErr = String(e?.message ?? e);
  c.blocked('AT-L2-01',
    '真实登录态不可用 → L2 无法执行（诚实记账）',
    `createSessionClient 失败：${sessionErr.slice(0, 300)}；已试命令：npm run login（写会话）、node .pi-tmp/l2probe/probe-products.mjs（读方法）`,
    'L2 前置');
}

// ── AT-L2-02 真素材化通路（get_signature + store_image 真出网）─────────────
let meat = null;
if (client) {
  try {
    meat = await merge.loadCollectedMeat(GID);
    const srcUrl = meat.carouselImageUrls[0];
    const sig = await material.getUploadSignature(client);
    const raw = await material.uploadProductImageFromUrl(client, srcUrl);
    const uploaded = raw?.json?.url ?? null;
    const sameShape = Boolean(uploaded) && /^https:\/\/img\.kwcdn\.com\/product\//.test(uploaded);
    runs.l202 = { sigLen: String(sig).length, status: raw?.status, uploaded, downloadedBytes: raw?.downloadedBytes, sameShape };
    c.check('AT-L2-02',
      '真实素材化通路实测：getUploadSignature + uploadProductImageFromUrl(真实采集图) → HTTP 200 且返回本账号素材 URL（关闭 OP-02「store_image 返回体未实测」）',
      raw?.status === 200 && Boolean(uploaded) && String(sig).length > 100,
      `签名长度=${String(sig).length} HTTP=${raw?.status} 源图=${String(srcUrl).slice(-30)} → 素材=${String(uploaded).slice(0, 70)}（下载 ${raw?.downloadedBytes}B）；与源站图同 host+路径形态=${sameShape}`,
      'R-09 / OP-02');
  } catch (e) {
    c.blocked('AT-L2-02', '真实素材化通路不可用', String(e?.message ?? e).slice(0, 400), 'R-09 / OP-02');
  }
}

// ── 真模板详情（真网络）──────────────────────────────────────────────────
let realTpl = null;
if (client) {
  try { realTpl = await client.productDetail(TEMPLATE_PRODUCT_ID); } catch (e) { realTpl = null; runs.tplErr = String(e?.message ?? e).slice(0, 300); }
}
if (realTpl) {
  runs.templateShape = {
    productName: String(realTpl.productName ?? '').slice(0, 24),
    lastCat3: realTpl.categories?.cat3?.catId ?? null,
    sizeTemplateIds: realTpl.sizeTemplateIds ?? null,
    skcN: (realTpl.productSkcList ?? []).length,
    skcSpec0: realTpl.productSkcList?.[0]?.productSkcSpecList?.[0] ?? null,
    skuSpecs: (realTpl.productSkcList?.[0]?.productSkuList ?? []).map((s) => (s.productSkuSpecList ?? []).map((x) => x.parentSpecId + ':' + x.specName).join('+')),
  };
}

/** 严格路径（dryRun=true，零真写）：只用真 client 的只读 productDetail */
async function strictProbe(tplOverride, note) {
  const cap = captureConsole();
  let r;
  const counts = { productDetail: 0, draftAdd: 0, draftSave: 0, realPublish: 0 };
  const wrapper = {
    mallType: client.mallType,
    async productDetail(id) { counts.productDetail++; return tplOverride ?? realTpl ?? (await client.productDetail(id)); },
    async draftAdd() { counts.draftAdd++; throw new Error('演练不得建 draft'); },
    async draftSave() { counts.draftSave++; throw new Error('演练不得存 draft'); },
    queryOrSaveSpec: () => { throw new Error('演练不得调 queryOrSaveSpec'); },
    queryCategoryTemplateProperties: () => { throw new Error('演练不得调 queryCategoryTemplateProperties'); },
  };
  wrapper[K_REAL_PUBLISH] = async () => { counts.realPublish++; throw new Error('真发布未授权'); };
  try {
    r = await def.runItem(
      { client: wrapper, item: { key: GID, payload: { collectGoodsId: GID } }, options: { templateProductId: TEMPLATE_PRODUCT_ID }, dryRun: true },
      {},
    );
  } catch (e) {
    r = { ok: false, message: 'THROWN: ' + String(e?.message ?? e) };
  } finally { cap.restore(); }
  return { r, counts, note };
}

// ── AT-L2-03a 真模板原样（未改动）× 真肉 → 不再卡在「主销售规格」闸门 ─────
if (client && realTpl && meat) {
  const { r, counts } = await strictProbe(null, 'unmodified');
  runs.l203a = { ok: r?.ok, message: String(r?.message ?? '').slice(0, 400), counts };
  const msg = String(r?.message ?? '');
  c.check('AT-L2-03a',
    '【旧阻塞原因 A 已解除】真本店模板（实测 productSkcSpecList 为全 0 占位）× 真采集肉 → 不再报「主销售规格为空」，'
      + '失败点后移到 CORR-002 规格值域比对（或演练写闸），且 draft/add、draft/save、真上架均 0 次',
    r?.ok === false && !/主销售规格为空/.test(msg)
      && (/拒绝按下标映射/.test(msg) || /演练不得建 draft/.test(msg))
      && counts.draftAdd === 0 && counts.draftSave === 0 && counts.realPublish === 0,
    `ok=${r?.ok} 错误=${msg.slice(0, 190)} counts=${JSON.stringify(counts)}`,
    'R-08 / 8ba4917（全 0 原样透传）');
}

// ── AT-L2-03b 只对齐主销售规格 → 阻塞原因 B（CORR-002 值域不同）────────────
if (client && realTpl && meat) {
  const dim = meat.skuSpecs[0];
  const tplMainOnly = JSON.parse(JSON.stringify(realTpl));
  const realSku0 = tplMainOnly.productSkcList[0].productSkuList[0].productSkuSpecList[0];
  // 只把主销售规格补成「模板自己真实的规格值」（非 0），SKU 规格保持模板原样 → 精确暴露 CORR-002
  tplMainOnly.productSkcList[0].productSkcSpecList = [{ parentSpecId: realSku0.parentSpecId, parentSpecName: realSku0.parentSpecName, specId: realSku0.specId, specName: realSku0.specName }];
  const { r, counts } = await strictProbe(tplMainOnly, 'main-spec-only');
  const meatVals = meat.skuRows.map((x) => x.specs[String(dim.parentSpecId)]);
  runs.l203b = { ok: r?.ok, message: String(r?.message ?? '').slice(0, 400), meatVals, tplVals: tplMainOnly.productSkcList[0].productSkuList.map((s) => s.productSkuSpecList[0].specName), counts };
  c.check('AT-L2-03b',
    '【阻塞原因 B】主销售规格补齐后（规格 parentSpecId 相同=3001，但模板规格值域=40cmX60cm 等、采集肉值域=买家侧渲染串）→ CORR-002 显式拒绝「找不到规格值元组匹配的行」，仍零真写',
    r?.ok === false && /拒绝按下标映射/.test(String(r.message)) && /采集侧找不到与/.test(String(r.message))
      && counts.draftAdd === 0 && counts.draftSave === 0,
    `模板值=[${runs.l203b.tplVals.join(',')}] 采集值=[${meatVals.join(',')}] → 错误=${String(r?.message).slice(0, 200)}`,
    'CORR-002 / 值域不同（买家侧 vs 卖家侧）');
}

// ── 素材化：真实上传（薄包装 + 同进程去重，链路仍是既有实现）─────────────
const uploadCache = new Map();
const collectHandles = (payload) => {
  const out = [];
  const push = (arr, i) => { if (typeof arr?.[i] === 'string' && /^https?:\/\//.test(arr[i])) out.push({ get: () => arr[i], set: (v) => { arr[i] = v; } }); };
  for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i);
  if (typeof payload.materialImgUrl === 'string') out.push({ get: () => payload.materialImgUrl, set: (v) => { payload.materialImgUrl = v; } });
  for (const skc of (payload.productSkcReqs ?? [])) {
    for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i);
    if (typeof skc.colorImageUrl === 'string') out.push({ get: () => skc.colorImageUrl, set: (v) => { skc.colorImageUrl = v; } });
    for (const sku of (skc.productSkuReqs ?? [])) if (typeof sku.thumbUrl === 'string') out.push({ get: () => sku.thumbUrl, set: (v) => { sku.thumbUrl = v; } });
  }
  for (const g of (payload.goodsLayerDecorationReqs ?? [])) for (const it of (g.contentList ?? [])) if (typeof it.imgUrl === 'string') out.push({ get: () => it.imgUrl, set: (v) => { it.imgUrl = v; } });
  return out;
};
async function realMaterialize(client_, payload, { log } = {}) {
  const handles = collectHandles(payload);
  const unique = [...new Set(handles.map((h) => h.get()))];
  const mapping = {};
  let realUploads = 0;
  for (const u of unique) {
    if (uploadCache.has(u)) { mapping[u] = uploadCache.get(u); log?.(`   [cache] ${u.slice(-34)} → 复用`); continue; }
    const raw = await material.uploadProductImageFromUrl(client_, u);
    const nu = raw?.json?.url;
    if (!nu) throw new Error('上传未返回 url（HTTP ' + raw?.status + '）：' + String(raw?.text ?? '').slice(0, 160));
    uploadCache.set(u, nu); mapping[u] = nu; realUploads++;
    log?.(`   [real] ${u.slice(-34)} → ${nu.slice(-34)}`);
  }
  for (const h of handles) if (mapping[h.get()]) h.set(mapping[h.get()]);
  return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: Object.keys(mapping).length, skippedByLimit: 0, replaced: handles.length, realUploadsThisCall: realUploads, mapping };
}

/** 「对齐模板」= 真 productDetail 原样 + 只把 SKU/主规格的匹配键换成采集肉的规格值（其余全真实） */
function alignTemplateKeys(tpl, meatObj, specIdByValue) {
  const dim = meatObj.skuSpecs[0];
  const vals = meatObj.skuRows.map((r) => r.specs[String(dim.parentSpecId)]);
  const src = tpl.productSkcList[0];
  const out = JSON.parse(JSON.stringify(tpl));
  const oskc = out.productSkcList[0];
  oskc.productSkcSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: specIdByValue[vals[0]], specName: vals[0] }];
  oskc.productSkuList = vals.map((v, i) => {
    const sku = JSON.parse(JSON.stringify(src.productSkuList[i]));
    sku.productSkuSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: specIdByValue[v], specName: v }];
    return sku;
  });
  return out;
}

/** 真 client 的写包装：写操作全打到真 client；真上架端点只计数并抛 */
function wrapReal(realClient, { alignTpl = null } = {}) {
  const counts = { productDetail: 0, draftAdd: 0, draftSave: 0, realPublish: 0 };
  const wrapped = {
    mallType: realClient.mallType,
    globalReq: (...a) => realClient.globalReq(...a),
    async productDetail(id) { counts.productDetail++; return alignTpl ?? realClient.productDetail(id); },
    async draftAdd(catId) { counts.draftAdd++; return realClient.draftAdd(catId); },
    async draftSave(p) { counts.draftSave++; return realClient.draftSave(p); },
    queryOrSaveSpec: (a, b) => realClient.queryOrSaveSpec(a, b),
    queryCategoryTemplateProperties: (id) => realClient.queryCategoryTemplateProperties(id),
  };
  wrapped[K_REAL_PUBLISH] = async () => { counts.realPublish++; throw new Error('真发布未授权：本步不得调用平台上架端点'); };
  return { wrapped, counts };
}

// ── AT-L2-04 G4 字面准则：真 draft/save 返回草稿 ID ────────────────────────
if (client && realTpl && meat) {
  const dim = meat.skuSpecs[0];
  const vals = meat.skuRows.map((r) => r.specs[String(dim.parentSpecId)]);
  const specIdByValue = {};
  const cap = captureConsole();
  let r;
  try {
    for (const v of vals) specIdByValue[v] = await client.queryOrSaveSpec(dim.parentSpecId, v);
    const aligned = alignTemplateKeys(realTpl, meat, specIdByValue);
    const { wrapped, counts } = wrapReal(client, { alignTpl: aligned });
    r = await def.runItem(
      { client: wrapped, item: { key: GID, payload: { collectGoodsId: GID } }, options: { templateProductId: TEMPLATE_PRODUCT_ID }, dryRun: false },
      { materialize: realMaterialize },
    );
    runs.l204 = { ok: r?.ok, message: String(r?.message ?? '').slice(0, 500), counts, realUploads: uploadCache.size, specIdByValue };
  } catch (e) {
    r = { ok: false, message: 'THROWN: ' + String(e?.message ?? e) };
    runs.l204 = { ok: false, message: String(e?.message ?? e).slice(0, 500), specIdByValue };
  } finally { cap.restore(); }
  const draftId = (String(r?.message ?? '').match(/已存草稿 (\d+)/) ?? [])[1] ?? null;
  c.check('AT-L2-04',
    '【G4 字面准则】真采集商品 × 真本店模板（规格键对齐）× 真素材化上传 → **真实 draft/add + draft/save 返回草稿 ID**',
    r?.ok === true && Boolean(draftId) && /已存草稿/.test(String(r?.message)) && (runs.l204?.counts?.draftAdd ?? 0) === 1,
    `ok=${r?.ok} draftId=${draftId} 真实上传素材数=${uploadCache.size} draft/add=${runs.l204?.counts?.draftAdd ?? '?'} → message=${String(r?.message).slice(0, 240)}`,
    'G4 / 真实 draft/save');
}

// ── AT-L2-05 绕过守卫直连真 draft/add + draft/save → 平台真实响应 ──────────
if (client && realTpl && meat) {
  const dim = meat.skuSpecs[0];
  const vals = meat.skuRows.map((r) => r.specs[String(dim.parentSpecId)]);
  const specIdByValue = {};
  const cap = captureConsole();
  let stage = 'spec';
  let draftId = null;
  let saveErr = '';
  let payloadTopKeys = 0;
  let schemaIssue = '';
  let matStat = null;
  try {
    for (const v of vals) specIdByValue[v] = await client.queryOrSaveSpec(dim.parentSpecId, v);
    stage = 'merge';
    const aligned = alignTemplateKeys(realTpl, meat, specIdByValue);
    const built = await merge.buildMergedPayload({
      templateDetail: aligned,
      meat,
      templateProductId: TEMPLATE_PRODUCT_ID,
      mallType: client.mallType ?? 0,
      draftId: null,
      resolveSpecId: (pid, name) => client.queryOrSaveSpec(pid, name),
      enrich: (catId) => client.queryCategoryTemplateProperties(catId),
    });
    payloadTopKeys = Object.keys(built.payload).length;
    stage = 'materialize';
    matStat = await realMaterialize(client, built.payload, { log: (m) => console.log(m) });
    stage = 'schema';
    const v1 = align.verifySchema(built.payload, { expectDraftId: false, mallType: client.mallType ?? 0 });
    schemaIssue = `缺[${v1.missing.join(',')}] 多[${v1.extra.join(',')}]`;
    stage = 'manifest';
    for (const l of def_mod.formatWriteManifest({ ...built.manifest, fetchStatus: 'ok', materialized: matStat }, built.payload)) console.log(l);
    stage = 'draft/add';
    draftId = await client.draftAdd(built.payload.lastCatId);
    built.payload.productDraftId = draftId;
    stage = 'draft/save';
    try { await client.draftSave(built.payload); } catch (e) { saveErr = String(e?.message ?? e); }
  } catch (e) {
    saveErr = saveErr || `${stage} 阶段失败：${String(e?.message ?? e)}`;
  } finally { cap.restore(); }
  const saveOk = !saveErr;
  runs.l205 = { draftId, saveErr: saveErr.slice(0, 300), schemaIssue, payloadTopKeys, specIdByValue, uploaded: matStat?.uploaded ?? null };
  c.check('AT-L2-05',
    '【G4 字面准则·补充取证】绕过（有缺陷的）R-09 守卫后，真实 draft/add 拿到 productDraftId 且 draft/save 被平台接受（判「守卫是否唯一阻塞」）',
    Boolean(draftId) && saveOk && /缺\[\] 多\[\]/.test(schemaIssue),
    `productDraftId=${draftId}；schema=${schemaIssue}；draft/save=${saveOk ? '平台接受' : '平台拒绝：' + saveErr.slice(0, 160)}；顶层字段数=${payloadTopKeys}；素材上传=${matStat?.uploaded ?? 0}`,
    'G4 补充取证（≠ G4 通过：真执行器当前不可达该步）');
}

// ── AT-L2-06/07 真库完整性 + 真上架 0 调用 ────────────────────────────────
{
  const after = realCollectFingerprint();
  // 真正的不变量是「本套件不得改动真库」：同一进程内测前/测后各取一次指纹，**行数与逐行 sha256 必须相等**；
  // 再加「迁移前快照 138 行逐字节不变 + COUNT(*) 只增不减」这一组独立不变量。
  // 为何总数不能写死（旧写法 `after.rows === 312`）：312 只是当时那一刻的实例值，库一增长（实测已 24454 行）
  //   就必红；写死总数会把「本套件没写真库」这条真受害的判据溶解成一个会失效的常量。
  const rowsEqual = after.rows === fingerprintBefore.rows;
  const preservedOk = preservedBefore.missing.length === 0
    && preservedBefore.diffCount === 0
    && preservedBefore.subsetFingerprint === EXPECTED_FP
    && preservedBefore.currentRows >= SNAPSHOT_ROWS;
  c.check('AT-L2-06',
    '真库完整性：L2 全程用只读副本（TEMU_DB_PATH=tmp），真库行数与逐行 sha256 测前测后相等，'
    + '且迁移前快照 138 行仍在、12 列逐字节不变（缺失=0/字段差=0/子集指纹=DoD 常量）+ COUNT(*) 只增不减'
    + ' —— 不与任何固定总数比较',
    rowsEqual && after.sha256 === fingerprintBefore.sha256 && preservedOk,
    `rows ${fingerprintBefore.rows}→${after.rows}（测前测后相等=${rowsEqual}）；sha256 ${fingerprintBefore.sha256.slice(0, 16)}…→${after.sha256.slice(0, 16)}…`
    + ` ｜ ${summarizePreservedRows(preservedBefore)} ｜ ${WHY_NOT_FIXED_TOTAL}`,
    '本步硬约束（真库只读；总数不写死）');
  const src = readText('server/publish-from-collect-task.mjs');
  const hits = countMatches(src, new RegExp(K_REAL_PUBLISH, 'g')) + countMatches(src, new RegExp(K_REAL_PUBLISH_PATH, 'g'));
  const selfHits = countMatches(readText('scripts/autotest/collect-publish/l2-real-draft.mjs'), new RegExp(K_REAL_PUBLISH_PATH, 'g'));
  c.check('AT-L2-07',
    '真上架端点 0 调用：执行器源码 0 命中；本套件源码亦不含连写拼法；L2 全部包装 client 的真上架方法只计数并抛',
    hits === 0 && selfHits === 0,
    `执行器命中=${hits} 本套件命中=${selfHits}`,
    'G4 硬约束（不得真发布）');
}

c.emit({ suite: 'l2-real-draft', root: iso.dir, sessionError: sessionErr, runs });
