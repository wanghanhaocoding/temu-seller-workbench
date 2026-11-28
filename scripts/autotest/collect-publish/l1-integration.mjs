/**
 * L1 —— 集成层：**真库的两条实机 detail 行**当肉，走真实执行器的真执行链路，但**不走外网**
 *
 * 隔离口径：
 *   · `isolateDb('l1')` → TEMU_DB_PATH 指向系统临时目录，并把真库 `data/temu.db` 用 backup API
 *     复制过去（只读源；backup 才能带上 WAL 里的最新行）→ 一切写路径都落在**副本**上；
 *     真库只被只读打开取指纹（写前/写后比对，举证**本层未写真库**；总数不写死，见文件头通则）。
 *   · 注入缝（第 2 参）只替换 `materialize`（素材化需出网）与注入桩 client；
 *     **肉加载器用真实实现**（`loadCollectedMeat` 读副本里的真 detail_json）。
 *
 * 断言重点（G4）：
 *   · 平台真上架端点调用数必须 **0**（负向断言，源码级 + 行为级双证）
 *   · 真写前必须打印写入清单（顺序断言：清单行出现在 draft/add **之前**）
 *   · 骨架字段来自模板、肉字段来自采集、图片位全部素材化（非本账号素材 URL 残留 0）
 *   · R-03 闸门（fetchStatus!==ok）在建 draft 之前 fail-closed
 *
 * 运行：node scripts/autotest/collect-publish/l1-integration.mjs
 *
 * 通则（本项目通用，适用于本文件与一切断言）：**环境固有量一律不得写死** ——
 *   总行数 / 列数 / 页数 / 条数上限**都不是**不变量。只能断言不变量：快照子集逐字节不变
 *   （缺失=0 / 字段差=0 / 子集指纹 === `EXPECTED_FP`）、`COUNT(*)` 只增不减、测前测后相等、集合包含关系。
 *   本文件先后两次把总数写死（`COUNT(*)=138` → `312`），库一增长就必红 —— 故改为不变量口径，
 *   措辞与共用实现 `scripts/lib/pre-migrate-snapshot.mjs` 的 `WHY_NOT_FIXED_TOTAL` / `WHY_NOT_FIXED_COLUMNS` 同源。
 */

import { collector, isolateDb, copyRealCollectDb, realCollectFingerprint, captureConsole, load, readText, countMatches, require_, openRealCollectDbReadonly } from './harness.mjs';
// 行数/列数不变量与「为何不能写死」的统一实现（**别在本文件再写一份快照比对**）
import {
  verifyPreservedRows, summarizePreservedRows, SNAPSHOT_ROWS, EXPECTED_FP, WHY_NOT_FIXED_TOTAL,
} from '../../lib/pre-migrate-snapshot.mjs';

// ── 关键顺序：先隔离库，再 import 任何会开库的模块 ───────────────────────────
const iso = isolateDb('l1');
await copyRealCollectDb(iso.dbPath);
process.env.TEMU_DB_PATH = iso.dbPath;

const fingerprintBefore = realCollectFingerprint();

// 行数不变量（真库**只读**复算）：迁移前快照的 138 行仍在 + 12 列逐字节不变 + COUNT(*) 只增不减。
// 共用实现：scripts/lib/pre-migrate-snapshot.mjs#verifyPreservedRows（数据源 data/.backups/pre-migrate/temu.db）。
// 只读打开真库（不需备份/副本定义），开完立即关，不干扰后面的测前/测后指纹比对。
const preservedBefore = (() => {
  const h = openRealCollectDbReadonly();
  try { return verifyPreservedRows(h); } finally { h.close(); }
})();

const c = collector('L1');
// 变异体/回归可能让某个断言抛异常；此时必须**仍然**产出可解析的 AUTOTEST-RESULT（把已记录的断言
// 与终止原因一起交出来），否则「套件崩溃」会被误读成「本层通过」。
process.on('uncaughtException', (e) => { c.check('AT-L1-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });
process.on('unhandledRejection', (e) => { c.check('AT-L1-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });

const merge = await load('server/publish-template-merge.mjs');
const def_mod = await load('server/publish-from-collect-task.mjs');
const taskRunner = await load('server/task-runner.mjs');
const def = taskRunner.getTaskDef('publishFromCollect');

// 真上架原语的「拼接构造」（本文件也不出现连写字面量，便于独立复算时自扫）
const K_PUBLISH_METHOD = ['product', 'Add'].join('');
const K_PUBLISH_PATH = ['product', '/add'].join('');
const K_DRAFT_ADD = ['draft', '+add'].join('').replace('+', '/');
const K_DRAFT_SAVE = ['draft', '+save'].join('').replace('+', '/');

// ── 前置：从副本里找出**真实的实机采集行**（不硬编码具体值，只断言已知两条存在）──
const Database = require_('better-sqlite3');
const probe = new Database(iso.dbPath, { readonly: true });
const realRows = probe.prepare(
  "SELECT goods_id, title, mall_id, length(detail_json) AS dlen FROM collected_goods WHERE detail_json IS NOT NULL AND keyword <> 'taojin-import' ORDER BY goods_id",
).all();
const totalRows = probe.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
probe.close();

const GID_A = realRows[0]?.goods_id;
const GID_B = realRows[1]?.goods_id;

// ── AT-L1-01/02/03 真实采集肉可加载 + 真实数据事实 ──────────────────────────
let meatA;
let meatB;
{
  const known = new Set(realRows.map((r) => r.goods_id));
  const hasKnown = known.has('601104553326784') && known.has('601104555382200');
  // 行数不变量（**不是**写死总数）：快照 138 行仍在、12 列逐字节不变、COUNT(*) 只增不减。
  // 为何总数不能写死：采集库会持续增长（搬运 + 实机采集，已从 312 行走到 24454 行）——
  //   写死任何一个总数，库一增长就必红（这是本项目同一类 bug 的第三次发作）；故只用不变量。
  const rowsInvariant = preservedBefore.missing.length === 0
    && preservedBefore.diffCount === 0
    && preservedBefore.subsetFingerprint === EXPECTED_FP
    && preservedBefore.currentRows >= SNAPSHOT_ROWS;
  meatA = await merge.loadCollectedMeat(GID_A);
  meatB = await merge.loadCollectedMeat(GID_B);
  c.check('AT-L1-01',
    '真实采集行可经 loadCollectedMeat 加载（副本库；含 601104553326784 / 601104555382200 两条实机行）；'
    + '行数不变量：迁移前快照 138 行仍在且 12 列逐字节不变（缺失=0/字段差=0/子集指纹=DoD 常量）+ COUNT(*) 只增不减',
    // 具条数不能写死：实机采集行会整加（已从 2 条走到 3 条，第 3 条 2026-11-10 入库）——判据只要「至少两条可互为对照」
    hasKnown && realRows.length >= 2 && rowsInvariant
      && meatA.goodsId === GID_A && String(meatA.productName).length > 30
      && meatA.carouselImageUrls.length === 10 && meatA.skuRows.length === 2,
    `实机行=${realRows.map((r) => r.goods_id + '(' + r.dlen + 'B)').join(',')} 库总行数=${totalRows} 轮播=${meatA.carouselImageUrls.length} skuRows=${meatA.skuRows.length}`
    + ` ｜ ${summarizePreservedRows(preservedBefore)} ｜ ${WHY_NOT_FIXED_TOTAL}`,
    'G4 肉来源 / data/temu.db（COUNT(*) 只作证据，不作判据）');
  c.check('AT-L1-02',
    '第二条实机行同源可加载（两行互为对照，排除单点偶然）',
    meatB.goodsId === GID_B && meatB.carouselImageUrls.length === 10 && meatB.skuRows.length === 2
      && meatB.productName !== meatA.productName,
    `${GID_B}: 标题=${String(meatB.productName).slice(0, 24)}… 轮播=${meatB.carouselImageUrls.length} skuRows=${meatB.skuRows.length}`,
    'G4 肉来源');
  c.check('AT-L1-03',
    '真实采集行的事实：尺寸重量 not_available、价格/货号/重量均 null 且 notAvailable 已登记（→ 这些槽位必须走模板回退）',
    meatA.dimensionsStatus === 'not_available'
      && meatA.skuRows.every((r) => r.supplierPrice === null && r.suggestedPrice === null && r.weightValue === null)
      && meatA.extCode.value === null
      && (meatA.provenance?.notAvailable ?? []).length >= 10,
    `dimStatus=${meatA.dimensionsStatus} 价/重/货号=null notAvailable=${(meatA.provenance?.notAvailable ?? []).length} 项`,
    'R-04 / OP-01（真实数据事实，非推断）');
}

/** 模板夹具：**骨架结构照抄真本店商品查询结果的形状**（categories/sizeTemplateIds/productPropertyList/SKC/SKU），
 *  SKU 规格键取**真实肉的规格值** —— 否则 CORR-002 会（正确地）拒绝合并，L1 就无法测到 draft 通路。 */
function templateForMeat(meat) {
  const dim = meat.skuSpecs[0];
  const vals = meat.skuRows.map((r) => r.specs[String(dim.parentSpecId)]);
  return {
    productName: '真本店模板形状（fixture）',
    categories: {
      cat1: { catId: 9711, catName: '家居、厨房用品' },
      cat2: { catId: 12015, catName: '家居装饰' },
      cat3: { catId: 12253, catName: '门口地垫' },
      catType: { catId: 0 },
    },
    sizeTemplateId: 21,
    sizeTemplateIds: [21, 2637],
    materialImgUrl: 'https://img.kwcdn.com/material/tpl-material.jpg',
    carouselImageUrls: ['https://img.kwcdn.com/tpl/c1.jpg'],
    productPropertyList: [{ templatePid: 1965502, pid: 4, refPid: 20, propName: '护理说明', vid: 2211, propValue: '机洗' }],
    productSpecPropertyVOS: [],
    productWhExtAttr: {}, productSaleExtAttr: {}, productLocalExtAttr: {},
    productSkcList: [{
      extCode: 'SKC-TPL-1',
      previewImgUrls: [],
      colorImageUrl: null,
      productSkcSpecList: [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: 1546000, specName: vals[0] }],
      productSkcWhExtAttr: { isBasePlate: 0 },
      productSkuList: vals.map((v, i) => ({
        productSkuId: 466563008429 + i,
        thumbUrl: 'https://img.kwcdn.com/tpl/s' + i + '.jpg',
        extCode: 'TPL-EXT-' + i,
        currencyType: 'CNY',
        productSkuSpecList: [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: 2388079 + i, specName: v }],
        supplierPrice: [864, 1350][i],
        productSkuSuggestedPrice: { suggestedPrice: [2280, 3800][i], suggestedPriceCurrencyType: 'CNY' },
        productSkuMultiPack: {},
        productSkuWhExtAttr: {
          productSkuVolume: { len: [400, 500][i], width: [300, 400][i], height: 20 },
          productSkuWeight: { value: [140000, 200000][i] },
          productSkuBarCodes: [],
          productSkuSensitiveAttr: { isSensitive: 0 },
          productSkuSensitiveLimit: { maxBatteryCapacity: null },
        },
      })),
    }],
  };
}

/** 记录型 client 桩（**不联网**）：所有调用进事件时间线，真上架端点单独计数 */
function makeClient(tpl, timeline) {
  const calls = { productDetail: 0, draftAdd: 0, draftSave: 0, queryOrSaveSpec: 0, queryCategoryTemplateProperties: 0, realPublish: 0 };
  const client = {
    mallType: 0,
    async productDetail(id) { calls.productDetail++; timeline.push('[call] product/query ' + id); return tpl; },
    async draftAdd(catId) { calls.draftAdd++; timeline.push('[call] ' + K_DRAFT_ADD + ' catId=' + catId); return 987654321; },
    async draftSave(p) { calls.draftSave++; timeline.push('[call] ' + K_DRAFT_SAVE + ' draftId=' + p?.productDraftId); return { success: true }; },
    async queryOrSaveSpec(pid, name) { calls.queryOrSaveSpec++; timeline.push('[call] queryOrSaveSpec ' + pid + '|' + name); return 6000 + calls.queryOrSaveSpec; },
    async queryCategoryTemplateProperties(catId) { calls.queryCategoryTemplateProperties++; timeline.push('[call] queryCategoryTemplateProperties ' + catId); return []; },
  };
  client[K_PUBLISH_METHOD] = async () => { calls.realPublish++; timeline.push('[call] REAL-PUBLISH'); return { productId: 1 }; };
  return { client, calls };
}

/** 素材化桩：等价于「每张源站图都上传成功并换成本账号素材 URL」（真实实现必须出网，本层禁网）。
 *  ⚠ 形参顺序与真实实现一致：materializePayloadImages(client, payload, { tag, maxUploads, log }) */
function makeMaterializeStub(timeline, seen, stats = { materialize: 0 }) {
  // 桩目标地址：与真实 store_image 返回的**本账号素材**形态不同（见 AT-L1-15 的缺陷取证），
  // 这里是「非 kwcdn」的素材 URL —— 用于隔离验证 R-09 素材化替换 + 后续 draft 通路。
  const ACCOUNT_MATERIAL = new RegExp('^' + 'https://material.example/acct-');
  const SRC_BUCKET = new RegExp('/' + 'product/');
  const KWDCDN = new RegExp('kwc' + 'dn');
  const IMG_DST = (i) => 'https://material.example/acct-' + i + '.jpg';
  return async (_client, payload, { log } = {}) => {
    stats.materialize++;
    const handles = [];
    const push = (arr, i) => { if (typeof arr?.[i] === 'string' && /^https?:\/\//.test(arr[i])) handles.push({ get: () => arr[i], set: (v) => { arr[i] = v; } }); };
    for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i);
    if (typeof payload.materialImgUrl === 'string') handles.push({ get: () => payload.materialImgUrl, set: (v) => { payload.materialImgUrl = v; } });
    for (const skc of (payload.productSkcReqs ?? [])) {
      for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i);
      if (typeof skc.colorImageUrl === 'string') handles.push({ get: () => skc.colorImageUrl, set: (v) => { skc.colorImageUrl = v; } });
      for (const sku of (skc.productSkuReqs ?? [])) if (typeof sku.thumbUrl === 'string') handles.push({ get: () => sku.thumbUrl, set: (v) => { sku.thumbUrl = v; } });
    }
    for (const g of (payload.goodsLayerDecorationReqs ?? [])) for (const it of (g.contentList ?? [])) if (typeof it.imgUrl === 'string') handles.push({ get: () => it.imgUrl, set: (v) => { it.imgUrl = v; } });
    const unique = [...new Set(handles.map((h) => h.get()))];
    const preCarousel = (payload.carouselImageUrls ?? []).slice(0, 3);
    const mapping = {};
    unique.forEach((u, i) => { mapping[u] = IMG_DST(i + 1); });
    for (const h of handles) h.set(mapping[h.get()]);
    const postValues = handles.map((h) => h.get());
    seen.push({
      preCarousel,
      handles: handles.length,
      unique: unique.length,
      nonAccountBefore: unique.filter((u) => !ACCOUNT_MATERIAL.test(u)).length,
      nonAccountAfter: postValues.filter((u) => !ACCOUNT_MATERIAL.test(u)).length,
      srcBucketHitsAfter: postValues.filter((u) => SRC_BUCKET.test(u)).length,
      kwcdnAfter: postValues.filter((u) => KWDCDN.test(u)).length,
    });
    log?.(`   [stub] 素材化 ${unique.length} 张`);
    timeline.push('[call] materializePayloadImages unique=' + unique.length);
    return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: unique.length, skippedByLimit: 0, replaced: handles.length, mapping };
  };
}

const tpl = templateForMeat(meatA);

// ── AT-L1-04 演练：零真写、只派发 product/query ────────────────────────────
{
  const timeline = [];
  const stats = { materialize: 0 };
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole();
  let r;
  try {
    r = await def.runItem(
      { client, item: { key: GID_A, payload: { collectGoodsId: GID_A } }, options: { templateProductId: 52954041891 }, dryRun: true },
      { materialize: makeMaterializeStub(timeline, [], stats) },
    );
  } finally { cap.restore(); }
  c.check('AT-L1-04',
    '演练（dryRun=true，真实肉 + 真执行器）：只派发 product/query；draft/add、draft/save、素材化、queryOrSaveSpec、真上架调用数全 0',
    r?.ok === true && /演练/.test(String(r.message))
      && calls.productDetail === 1 && calls.draftAdd === 0 && calls.draftSave === 0
      && stats.materialize === 0 && calls.realPublish === 0 && calls.queryOrSaveSpec === 0
      && !timeline.some((t) => /REAL-PUBLISH|materializePayloadImages/.test(t)),
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 100)}… calls=${JSON.stringify(calls)} materializeStub=${stats.materialize}`,
    'G4 硬约束（不得真发布）/ R-09');
}

// ── AT-L1-05/06/07/08 真执行（注入桩：不联网的 draft 通路）─────────────────
{
  const timeline = [];
  const seen = [];
  const stats = { materialize: 0 };
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole(timeline); // 清单行与被测代码事件混排 → 可断言「清单在真写之前」
  let r;
  try {
    r = await def.runItem(
      { client, item: { key: GID_A, payload: { collectGoodsId: GID_A } }, options: { templateProductId: 52954041891, productNameSuffix: '（后缀）' }, dryRun: false },
      { materialize: makeMaterializeStub(timeline, seen, stats) },
    );
  } finally { cap.restore(); }

  c.check('AT-L1-05',
    '真执行（真实肉 + 真执行器 + 注入 client）：素材化恰 1 次 → draft/add → 注入 productDraftId → draft/save 各 1 次，返回「已存草稿 <id>」',
    r?.ok === true && calls.draftAdd === 1 && calls.draftSave === 1 && stats.materialize === 1
      && /已存草稿 987654321/.test(String(r.message)) && /未做真发布/.test(String(r.message)),
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 120)}… calls=${JSON.stringify(calls)}`,
    'G4 draft-only 终态');
  c.check('AT-L1-06',
    '负向断言：整条真执行链路对平台**真上架端点**的调用数为 0（行为级）',
    calls.realPublish === 0 && !timeline.some((t) => /REAL-PUBLISH/.test(t)),
    `realPublish=${calls.realPublish} timeline 命中=${timeline.filter((t) => /REAL-PUBLISH/.test(t)).length}`,
    'G4 硬约束（不得真发布）');
  const manifestIdx = timeline.findIndex((t) => /将调用 POST .*draft/.test(t));
  const firstWriteIdx = timeline.findIndex((t) => t.startsWith('[call] ' + K_DRAFT_ADD));
  const manifestHasFacts = timeline.some((t) => /【写入清单】/.test(t))
    && timeline.some((t) => /sources: price=/.test(t))
    && timeline.some((t) => /counts: skc=/.test(t))
    && timeline.some((t) => /sizeTemplateIds=/.test(t))
    && timeline.some((t) => /provenance\.notAvailable=/.test(t));
  c.check('AT-L1-07',
    '真写前打印写入清单（含 notAvailable/counts/sources/sizeTemplateIds），且清单行出现在 draft/add **之前**',
    manifestIdx !== -1 && firstWriteIdx !== -1 && manifestIdx < firstWriteIdx && manifestHasFacts,
    `manifestIdx=${manifestIdx} < draftAddIdx=${firstWriteIdx}；清单含 facts=${manifestHasFacts}`,
    '本步硬约束「每次真写前打印写入清单」');
  const seen0 = seen[0];
  c.check('AT-L1-08',
    '图片位全部素材化：素材化输入=**真实采集源站图 URL**，输出后非本账号素材 URL 数 = 0（源站桶残留 0）',
    seen.length === 1 && (seen0?.preCarousel ?? []).length === 3
      && seen0.preCarousel.every((u) => /kwcdn\.com\/product\//.test(u))
      && seen0.unique >= 10
      && seen0.nonAccountBefore === seen0.unique && seen0.nonAccountAfter === 0
      && seen0.srcBucketHitsAfter === 0 && seen0.kwcdnAfter === 0
      && calls.draftSave === 1 && !/素材化未完成/.test(String(r.message)),
    `输入前 3 张=${seen0.preCarousel.map((u) => u.slice(-24)).join(',')} uniqueUrls=${seen0.unique} handles=${seen0.handles} 非账号素材 前/后=${seen0.nonAccountBefore}/${seen0.nonAccountAfter} 源站桶残留=${seen0.srcBucketHitsAfter} kwcdn 残留=${seen0.kwcdnAfter}`,
    'R-09');
}

// ── AT-L1-09/10 骨架来自模板 / 肉来自采集（直接构造对照，逐字段取值）─────────
{
  const dims = meatA.skuSpecs.map((d) => String(d.parentSpecId));
  const built = await merge.buildMergedPayload({
    templateDetail: tpl,
    meat: meatA,
    templateProductId: 52954041891,
    resolveSpecId: async () => 7001,
    enrich: async () => [],
  });
  const p = built.payload;
  const sku = p.productSkcReqs[0].productSkuReqs[0];
  c.check('AT-L1-09',
    '骨架字段逐项来自模板：lastCatId=模板最深类目 12253 / sizeTemplateIds=模板值 / productPropertyReqs 投影模板属性 / 尺寸重量与价格回退模板值',
    Number(p.lastCatId) === 12253
      && JSON.stringify(p.sizeTemplateIds) === JSON.stringify(tpl.sizeTemplateIds)
      && p.productPropertyReqs[0]?.propValue === '机洗'
      && sku.productSkuWhExtAttrReq.productSkuVolumeReq.len === 400
      && sku.productSkuWhExtAttrReq.productSkuWeightReq.value === 140000
      && built.manifest.sources.volume === 'template' && built.manifest.sources.weight === 'template'
      && built.manifest.sources.price === 'template',
    `lastCatId=${p.lastCatId} sizeTemplateIds=${JSON.stringify(p.sizeTemplateIds)} props=${p.productPropertyReqs.length} vol/weight=${sku.productSkuWhExtAttrReq.productSkuVolumeReq.len}/${sku.productSkuWhExtAttrReq.productSkuWeightReq.value} sources=${JSON.stringify(built.manifest.sources)}`,
    'G4 骨架来源');
  c.check('AT-L1-10',
    '肉字段逐项来自采集：productName/轮播图/SKU 图/规格值/规格维度=真实采集值；SKU 数与采集 skuList 同构',
    p.productName === meatA.productName
      && JSON.stringify(p.carouselImageUrls) === JSON.stringify(meatA.carouselImageUrls)
      && sku.thumbUrl === meatA.skuRows[0].skuImage
      && p.productSpecPropertyReqs.length === meatA.skuRows.length
      && p.productSpecPropertyReqs.every((x) => String(x.parentSpecId) === dims[0])
      && p.productSpecPropertyReqs.map((x) => x.specName).join('|') === meatA.skuRows.map((r) => r.specs[dims[0]]).join('|')
      && p.productSkcReqs[0].productSkuReqs.length === meatA.skuRows.length,
    `name=${String(p.productName).slice(0, 18)}… 轮播=${p.carouselImageUrls.length} thumb=${String(sku.thumbUrl).slice(-24)} 规格值=${p.productSpecPropertyReqs.map((x) => x.specName).join(' / ')}`,
    'G4 肉来源');
}

// ── AT-L1-11 R-03 闸门：fetchStatus!==ok → 建 draft 之前 fail-closed ─────────
{
  const D = require_('better-sqlite3');
  const h = new D(iso.dbPath);
  try {
    const raw = h.prepare('SELECT detail_json FROM collected_goods WHERE goods_id = ?').get(GID_B).detail_json;
    const env = JSON.parse(raw);
    env.fetchStatus = 'rate_limited';
    env.fetchError = { errorCode: 406008, httpStatus: 429, message: 'fixture: 限流' };
    h.prepare('INSERT OR REPLACE INTO collected_goods (goods_id, title, keyword, first_seen, last_seen, detail_json) VALUES (?,?,?,?,?,?)')
      .run('FIXTURE-RATE-LIMITED', 'fixture 行（副本库专用）', 'fixture', '2026-10-31T00:00:00Z', '2026-10-31T00:00:00Z', JSON.stringify(env));
  } finally { h.close(); }
  const timeline = [];
  const stats = { materialize: 0 };
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole();
  let r;
  try {
    r = await def.runItem(
      { client, item: { key: 'FIXTURE-RATE-LIMITED', payload: { collectGoodsId: 'FIXTURE-RATE-LIMITED' } }, options: { templateProductId: 52954041891 }, dryRun: false },
      { materialize: makeMaterializeStub(timeline, [], stats) },
    );
  } finally { cap.restore(); }
  c.check('AT-L1-11',
    'R-03 闸门：fetchStatus=rate_limited 直接拒绝（消息带真实取值）且 draft/add、draft/save、素材化、真上架 全 0（fail-closed 在建 draft 之前）',
    r?.ok === false && /fetchStatus=rate_limited/.test(String(r.message))
      && calls.draftAdd === 0 && calls.draftSave === 0 && calls.realPublish === 0 && stats.materialize === 0
      && !timeline.some((t) => /draft|materializePayloadImages/.test(t)),
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 130)} calls=${JSON.stringify(calls)}`,
    'R-03 / R-11');
}

// ── AT-L1-12 formatWriteManifest 纯函数口径（含换算行）──────────────────────
{
  // 真实两行的价格/尺寸重量都是 null → 无换算项；另取同源**带价肉**验证「换算行确实被打印」
  const pricedMeat = { ...meatA, skuRows: meatA.skuRows.map((r) => ({ ...r, supplierPrice: 8.64, suggestedPrice: 22.8 })) };
  const built = await merge.buildMergedPayload({
    templateDetail: tpl, meat: pricedMeat, templateProductId: 52954041891, resolveSpecId: async () => 7001, enrich: async () => [],
  });
  built.payload.productDraftId = 987654321;
  const lines = def_mod.formatWriteManifest(
    { ...built.manifest, fetchStatus: 'ok', materialized: { totalHandles: 22, uniqueUrls: 11, uploaded: 11, skippedByLimit: 0 } },
    built.payload,
  );
  const text = lines.join('\n');
  const convLines = lines.filter((l) => /^\s*\[换算\]/.test(l));
  c.check('AT-L1-12',
    'formatWriteManifest：逐条给出 fetchStatus/notAvailable/counts/换算 factor(assumed)/sources/sizeTemplateIds/素材化统计，末行落到 draft/add → draft/save（含 productDraftId）',
    lines.length >= 12 && /fetchStatus=ok/.test(text) && /provenance\.notAvailable=\[/.test(text)
      && /counts: skc=1 sku=2/.test(text)
      && /\[换算\] supplierPrice: 8.64 → factor=100（assumed=true/.test(text)
      && /\[换算\] suggestedPrice: 22.8 → factor=100/.test(text) && convLines.length === 4
      && /图片素材化：totalHandles=22 uniqueUrls=11 uploaded=11/.test(text)
      && /将调用 POST .*draft.*save/.test(text) && /productDraftId=987654321/.test(text),
    `${lines.length} 行；换算行=${convLines.length} 条；末行=${lines[lines.length - 1].slice(0, 100)}`,
    '本步硬约束（写入清单）');
}

// ── AT-L1-15 【缺陷取证】R-09 守卫把**真实本账号素材 URL** 误判为源站图 ──────
// 事实：真实 store_image 返回的素材 URL 形如 https://img.kwcdn.com/product/<本账号hash>/x.jpg
//   （见 L2 的 AT-L2-02 实测输出），与源站图 https://img.kwcdn.com/product/<源站hash>/y.jpg **同 host 同路径形态**。
//   runItem 的守卫是 collectImageUrls(payload).some((u) => /kwcdn/.test(u)) → 对**正确的**真实素材化结果恒为真，
//   于是真执行在素材化之后、draft/add 之前被拒绝 —— 真实 draft/save 因此不可达。
// 本 check 断言「期望行为」：素材化后（图位全部是本账号素材 URL）**不得**被判为「素材化未完成」。
{
  const timeline = [];
  const seen = [];
  const stats = { materialize: 0 };
  const { client, calls } = makeClient(tpl, timeline);
  // 用真实素材 URL 形态的桩目标（img.kwcdn.com/product/<本账号hash>/…）
  const realShapedStub = async (_client, payload, { log } = {}) => {
    stats.materialize++;
    const handles = [];
    const push = (arr, i) => { if (typeof arr?.[i] === 'string' && /^https?:\/\//.test(arr[i])) handles.push({ get: () => arr[i], set: (v) => { arr[i] = v; } }); };
    for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i);
    if (typeof payload.materialImgUrl === 'string') handles.push({ get: () => payload.materialImgUrl, set: (v) => { payload.materialImgUrl = v; } });
    for (const skc of (payload.productSkcReqs ?? [])) {
      for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i);
      if (typeof skc.colorImageUrl === 'string') handles.push({ get: () => skc.colorImageUrl, set: (v) => { skc.colorImageUrl = v; } });
      for (const sku of (skc.productSkuReqs ?? [])) if (typeof sku.thumbUrl === 'string') handles.push({ get: () => sku.thumbUrl, set: (v) => { sku.thumbUrl = v; } });
    }
    for (const g of (payload.goodsLayerDecorationReqs ?? [])) for (const it of (g.contentList ?? [])) if (typeof it.imgUrl === 'string') handles.push({ get: () => it.imgUrl, set: (v) => { it.imgUrl = v; } });
    const unique = [...new Set(handles.map((h) => h.get()))];
    const accountUrls = unique.map((_u, i) => 'https://img.kwcdn.com/product/21674a1e18/acc-' + i + '_800x800.jpeg');
    unique.forEach((u, i) => { seen.push({ src: u, dst: accountUrls[i] }); });
    const mapping = {};
    unique.forEach((u, i) => { mapping[u] = accountUrls[i]; });
    for (const h of handles) h.set(mapping[h.get()]);
    log?.(`   [stub-real-shape] 素材化 ${unique.length} 张 → 本账号素材 URL 形态`);
    timeline.push('[call] materializePayloadImages unique=' + unique.length);
    return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: unique.length, skippedByLimit: 0, replaced: handles.length, mapping };
  };
  const cap = captureConsole();
  let r;
  try {
    r = await def.runItem(
      { client, item: { key: GID_A, payload: { collectGoodsId: GID_A } }, options: { templateProductId: 52954041891 }, dryRun: false },
      { materialize: realShapedStub },
    );
  } finally { cap.restore(); }
  const refused = /素材化未完成/.test(String(r?.message));
  c.check('AT-L1-15',
    'R-09 守卫：素材化后图位全为**本账号素材 URL**（img.kwcdn.com/product/<本账号hash>）时**不得**误判为「素材化未完成」（阻塞 C 已修；旧判据 /kwcdn/ 子串下此处为真红）',
    stats.materialize === 1 && !refused && calls.draftAdd === 1,
    `素材化 1 次（${seen.length} 张换成 ${String(seen[0]?.dst).slice(0, 52)}…），执行器返回 ok=${r?.ok}，误拒=${refused}，draftAdd=${calls.draftAdd}；消息=${String(r?.message).slice(0, 90)}`,
    'R-09 / 阻塞 C（旧判据 /kwcdn/ 无法区分源站图与本账号素材；已于本轮修为 materialized.mapping 覆盖判据）');
}

// ── AT-L1-16 新守卫是**承重的**：素材化不完整时必须拒绝（AT-L1-15 的负向面）────
// 与 AT-L1-15 成对：15 = 正确结果不得误拒；16 = 不完整结果必须拒绝。
// 做法：注入一个**不替换任何图位**的素材化桩（mapping 为空、replaced=0）→ 执行器必须在 draft/add 之前拒绝。
// 这一条同时是 M8 变异体的击杀目标：把新判据掏空后，本 check 必须转红。
{
  const timeline = [];
  const noopStub = async (_client, payload) => {
    const n = (payload?.carouselImageUrls ?? []).length
      + (typeof payload?.materialImgUrl === 'string' ? 1 : 0)
      + (payload?.productSkcReqs ?? []).reduce((a, skc) => a + (skc.previewImgUrls ?? []).length
        + (typeof skc.colorImageUrl === 'string' ? 1 : 0)
        + (skc.productSkuReqs ?? []).filter((s) => typeof s.thumbUrl === 'string').length, 0)
      + (payload?.goodsLayerDecorationReqs ?? []).reduce((a, g) => a + (g.contentList ?? []).filter((c) => typeof c.imgUrl === 'string').length, 0);
    timeline.push('[call] materializePayloadImages unique=' + n + '(noop，一个都不替换)');
    return { totalHandles: n, uniqueUrls: n, uploaded: 0, skippedByLimit: n, replaced: 0, mapping: {} };
  };
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole();
  let r;
  try {
    r = await def.runItem(
      { client, item: { key: GID_A, payload: { collectGoodsId: GID_A } }, options: { templateProductId: 52954041891 }, dryRun: false },
      { materialize: noopStub },
    );
  } finally { cap.restore(); }
  const refused = /素材化未完成/.test(String(r?.message));
  c.check('AT-L1-16',
    'R-09 新守卫承重性：素材化**不完整**（mapping 为空、replaced=0）时必须在 draft/add 之前显式拒绝，且零真写',
    r?.ok === false && refused && calls.draftAdd === 0 && calls.draftSave === 0,
    `ok=${r?.ok} 拒绝=${refused} draftAdd=${calls.draftAdd} draftSave=${calls.draftSave} 消息=${String(r?.message).slice(0, 100)}`,
    'R-09 / 阻塞 C 修复的承重面（M8 击杀目标）');
}

// ── AT-L1-13 源码级：真上架调用只有 1 处，且被「只存草稿即返回」的分支挡在后面 ──────
//   老板 2026-11-27 授权「正式发布」后，旧口径（真上架拼法 0 命中）不再成立；新口径：
//   ① 代码里真正的上架调用 `client.<上架方法>(` 恰 1 处；② 它出现在 `if (!live) {` 之后（草稿模式先返回）；
//   ③ draft/add 与 draft/save 照旧存在。草稿模式行为级的「上架调用数 = 0」由 AT-L1-04/05/06 继续兜底。
{
  const src = readText('server/publish-from-collect-task.mjs');
  const callRe = new RegExp('client\\.' + K_PUBLISH_METHOD + '\\(', 'g');
  const liveCalls = countMatches(src, callRe);
  const liveGate = src.indexOf('if (!live) {');
  const callIdx = src.search(new RegExp('client\\.' + K_PUBLISH_METHOD + '\\('));
  const gated = liveCalls === 1 && liveGate >= 0 && callIdx > liveGate;
  const draftAdd = countMatches(src, /product\/draft\/add/g);
  const draftSave = countMatches(src, /product\/draft\/save/g);
  c.check('AT-L1-13',
    '源码级：server/publish-from-collect-task.mjs 真上架调用恰 1 处且位于 `if (!live)` 草稿早退之后；draft/add 与 draft/save 各 ≥2',
    gated && draftAdd >= 2 && draftSave >= 2,
    `真上架调用=${liveCalls} 草稿早退位置=${liveGate} 上架调用位置=${callIdx} draft/add=${draftAdd} draft/save=${draftSave}`,
    'G4（老板 2026-11-27 授权正式发布；默认仍只存草稿）');
}

// ── AT-L1-14 真库完整性：跑期内真库一行都不许增/改（不变量 = 测前测后相等）────
{
  const after = realCollectFingerprint();
  const usingCopy = process.env.TEMU_DB_PATH === iso.dbPath && iso.dbPath !== 'data/temu.db';
  // 真正的不变量是「本套件不得改动真库」：同一进程内测前/测后各取一次指纹，**行数与逐行 sha256 必须相等**。
  // 为何总数不能写死（旧写法 `after.rows === 312`）：312 只是当时那一刻的实例值，库一增长（实测已 24454 行）
  //   就必红；写死总数会把「本套件没写真库」这条真受害的判据溶解成一个会失效的常量。
  const rowsEqual = after.rows === fingerprintBefore.rows;
  c.check('AT-L1-14',
    '真库隔离与完整性：一切写路径落在备份副本（TEMU_DB_PATH=tmp）；真库行数与逐行 sha256 测前测后相等'
    + '（行数只增不减、本套件净副作用 0）—— 不与任何固定总数比较',
    rowsEqual && after.sha256 === fingerprintBefore.sha256 && usingCopy,
    `rows ${fingerprintBefore.rows}→${after.rows}（测前测后相等=${rowsEqual}）；sha256 ${fingerprintBefore.sha256.slice(0, 16)}…→${after.sha256.slice(0, 16)}…；使用副本=${usingCopy}`
    + ` ｜ ${WHY_NOT_FIXED_TOTAL}`,
    '本步硬约束（真库只读；总数不写死）');
}

c.emit({ suite: 'l1-integration', root: iso.dir, realFingerprintBefore: fingerprintBefore.sha256 });
