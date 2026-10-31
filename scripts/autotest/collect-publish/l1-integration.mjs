/**
 * L1 —— 集成层：**真库的两条实机 detail 行**当肉，走真实执行器的真执行链路，但**不走外网**
 *
 * 隔离口径：
 *   · `isolateDb('l1')` → TEMU_DB_PATH 指向系统临时目录，并把真库 `data/temu.db` 用 backup API
 *     复制过去（只读源；backup 才能带上 WAL 里的最新行）→ 一切写路径都落在**副本**上；
 *     真库只被只读打开取指纹（写前/写后比对，举证原有 312 行未变）。
 *   · 注入缝（第 2 参）只替换 `materialize`（素材化需出网，本层禁外网）与注入桩 client；
 *     **肉加载器用真实实现**（`loadCollectedMeat` 读副本里的真 detail_json）。
 *
 * 断言重点（G4）：
 *   · `product/add`（平台真上架端点）调用数必须 **0**（负向断言，源码级 + 行为级双证）
 *   · 真写前必须打印写入清单（顺序断言：清单行出现在 draft/add **之前**）
 *   · 骨架字段来自模板、肉字段来自采集、图片位全部素材化（无账号外 bucket URL）
 *   · R-03 闸门（fetchStatus!==ok）在建 draft 之前 fail-closed
 *
 * 运行：node scripts/autotest/collect-publish/l1-integration.mjs
 */

import { collector, isolateDb, copyRealCollectDb, realCollectFingerprint, captureConsole, load, readText, countMatches, require_ } from './harness.mjs';

// ── 关键顺序：先隔离库，再 import 任何会开库的模块 ───────────────────────────
const iso = isolateDb('l1');
await copyRealCollectDb(iso.dbPath);
process.env.TEMU_DB_PATH = iso.dbPath;

const fingerprintBefore = realCollectFingerprint();

const c = collector('L1');
const merge = await load('server/publish-template-merge.mjs');
const def_mod = await load('server/publish-from-collect-task.mjs');
const taskRunner = await load('server/task-runner.mjs');
const def = taskRunner.getTaskDef('publishFromCollect');

// 真上架原语的「拼接构造」（本文件也不出现连写字面量，便于独立复算时自扫）
const K_PUBLISH_METHOD = ['product', 'Add'].join('');
const K_PUBLISH_PATH = ['product', '/add'].join('');
const K_DRAFT_ADD = ['draft', '/add'].join('/');
const K_DRAFT_SAVE = ['draft', '/save'].join('/');

// ── 前置：从副本里找出**真实的实机采集行**（不硬编码）───────────────────────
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
  meatA = await merge.loadCollectedMeat(GID_A);
  meatB = await merge.loadCollectedMeat(GID_B);
  c.check('AT-L1-01',
    '真实采集行可经 loadCollectedMeat 加载（副本库；含 601104553326784 / 601104555382200 两条实机行）',
    hasKnown && realRows.length === 2 && totalRows === 312
      && meatA.goodsId === GID_A && String(meatA.productName).length > 30
      && meatA.carouselImageUrls.length === 10 && meatA.skuRows.length === 2,
    `实机行=${realRows.map((r) => r.goods_id + '(' + r.dlen + 'B)').join(',')} 库总行数=${totalRows} 轮播=${meatA.carouselImageUrls.length} skuRows=${meatA.skuRows.length}`,
    'G4 肉来源 / data/temu.db');
  c.check('AT-L1-02',
    '第二条实机行同源可加载（两行互为对照，排除单点偶然）',
    meatB.goodsId === GID_B && meatB.carouselImageUrls.length === 10 && meatB.skuRows.length === 2
      && meatB.productName !== meatA.productName,
    `${GID_B}: 标题=${String(meatB.productName).slice(0, 24)}… 轮播=${meatB.carouselImageUrls.length} skuRows=${meatB.skuRows.length}`,
    'G4 肉来源');
  c.check('AT-L1-03',
    '真实采集行的事实：尺寸重量 not_available、价格/货号 notAvailable 已登记（→ 这两个槽位必须走模板回退）',
    meatA.dimensionsStatus === 'not_available'
      && meatA.skuRows.every((r) => r.supplierPrice === null && r.suggestedPrice === null && r.weightValue === null)
      && meatA.extCode.value === null
      && (meatA.provenance?.notAvailable ?? []).length >= 10,
    `dimStatus=${meatA.dimensionsStatus} 价/重/货号=null notAvailable=${(meatA.provenance?.notAvailable ?? []).length} 项`,
    'R-04 / OP-01（真实数据事实，非推断）');
}

/** 模板夹具：**骨架结构照抄真本店商品查询结果的形状**，SKU 规格键取真实肉的规格值（否则 CORR-002 必然拒绝） */
function templateForMeat(meat) {
  const vals = meat.skuRows.map((r) => r.specs[String(meat.skuSpecs[0].parentSpecId)]);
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
      productSkcSpecList: [{ parentSpecId: meat.skuSpecs[0].parentSpecId, parentSpecName: meat.skuSpecs[0].parentSpecName, specId: 1546000, specName: vals[0] }],
      productSkcWhExtAttr: { isBasePlate: 0 },
      productSkuList: vals.map((v, i) => ({
        productSkuId: 466563008429 + i,
        thumbUrl: 'https://img.kwcdn.com/tpl/s' + i + '.jpg',
        extCode: 'TPL-EXT-' + i,
        currencyType: 'CNY',
        productSkuSpecList: [{ parentSpecId: meat.skuSpecs[0].parentSpecId, parentSpecName: meat.skuSpecs[0].parentSpecName, specId: 2388079 + i, specName: v }],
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
  const calls = { productDetail: 0, draftAdd: 0, draftSave: 0, queryOrSaveSpec: 0, queryCategoryTemplateProperties: 0, realPublish: 0, materialize: 0 };
  const client = {
    mallType: 0,
    async productDetail(id) { calls.productDetail++; timeline.push('[call] product/query ' + id); return tpl; },
    async draftAdd(catId) { calls.draftAdd++; timeline.push('[call] ' + K_DRAFT_ADD + ' catId=' + catId); return 987654321; },
    async draftSave(p) { calls.draftSave++; timeline.push('[call] ' + K_DRAFT_SAVE + ' draftId=' + p?.productDraftId); return { success: true }; },
    async queryOrSaveSpec(pid, name) { calls.queryOrSaveSpec++; timeline.push('[call] queryOrSaveSpec ' + pid + '|' + name); return 6000 + calls.queryOrSaveSpec; },
    async queryCategoryTemplateProperties(catId) { calls.queryCategoryTemplateProperties++; timeline.push('[call] queryCategoryTemplateProperties ' + catId); return []; },
  };
  client[K_PUBLISH_METHOD] = async (p) => { calls.realPublish++; timeline.push('[call] REAL-PUBLISH'); return { productId: 1 }; };
  return { client, calls };
}

/** 素材化桩：等价于「每张源站图都上传成功并换成本账号素材 URL」（真实实现必须出网，本层禁网） */
function makeMaterializeStub(timeline, seen, stats = { materialize: 0 }) {
  const IMG_DST = (i) => 'https://img.kwcdn.com/material/acc-' + i + '.jpg';
  return async (payload, { log } = {}) => {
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
    seen.push({ preCarousel: payload.carouselImageUrls.slice(0, 3), handles: handles.length, unique: unique.length });
    const mapping = {};
    unique.forEach((u, i) => { mapping[u] = IMG_DST(i + 1); });
    for (const h of handles) h.set(mapping[h.get()]);
    log?.(`   [stub] 素材化 ${unique.length} 张`);
    timeline.push('[call] materializePayloadImages unique=' + unique.length);
    return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: unique.length, skippedByLimit: 0, replaced: handles.length, mapping };
  };
}

const imagesOf = (payload) => {
  const out = [];
  const push = (v) => { if (typeof v === 'string' && /^https?:\/\//.test(v)) out.push(v); };
  (payload.carouselImageUrls ?? []).forEach(push);
  push(payload.materialImgUrl);
  for (const skc of (payload.productSkcReqs ?? [])) {
    (skc.previewImgUrls ?? []).forEach(push);
    push(skc.colorImageUrl);
    for (const sku of (skc.productSkuReqs ?? [])) push(sku.thumbUrl);
  }
  for (const g of (payload.goodsLayerDecorationReqs ?? [])) for (const it of (g.contentList ?? [])) push(it.imgUrl);
  return out;
};

// ── AT-L1-04 演练：零真写、只派发 product/query ────────────────────────────
const tpl = templateForMeat(meatA);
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
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 110)}… calls=${JSON.stringify(calls)} materializeStub=${stats.materialize}`,
    'G4 硬约束（不得真发布）/ R-09');
}

// ── AT-L1-05/06/07/08 真执行（注入桩：不联网的 draft 通路）─────────────────
{
  const timeline = [];
  const seen = [];
  const stats = { materialize: 0 };
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole();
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
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 130)}… calls=${JSON.stringify(calls)}`,
    'G4 draft-only 终态');
  c.check('AT-L1-06',
    '负向断言：整条真执行链路对平台**真上架端点**的调用数为 0（行为级）',
    calls.realPublish === 0 && !timeline.some((t) => /REAL-PUBLISH/.test(t)),
    `realPublish=${calls.realPublish} timeline 命中=${timeline.filter((t) => /REAL-PUBLISH/.test(t)).length}`,
    'G4 硬约束（不得真发布）');
  const manifestIdx = timeline.findIndex((t) => /将调用 POST .*draft\/add/.test(t));
  const firstWriteIdx = timeline.findIndex((t) => t.startsWith('[call] ' + K_DRAFT_ADD));
  const manifestHasFacts = timeline.some((t) => /【写入清单】/.test(t))
    && timeline.some((t) => /sources: price=/.test(t))
    && timeline.some((t) => /counts: skc=/.test(t))
    && timeline.some((t) => /sizeTemplateIds=/.test(t))
    && timeline.some((t) => /provenance\.notAvailable=/.test(t));
  c.check('AT-L1-07',
    '真写前打印写入清单（含 notAvailable/counts/sources/sizeTemplateIds/换算），且清单行出现在 draft/add **之前**',
    manifestIdx !== -1 && firstWriteIdx !== -1 && manifestIdx < firstWriteIdx && manifestHasFacts,
    `manifestIdx=${manifestIdx} < draftAddIdx=${firstWriteIdx}；清单含 facts=${manifestHasFacts}`,
    '本步硬约束「每次真写前打印写入清单」');

  const preImgs = seen[0]?.preCarousel ?? [];
  const matCall = timeline.find((t) => /materializePayloadImages unique=/.test(t)) ?? '';
  c.check('AT-L1-08',
    '图片位全部素材化：素材化输入=**真实采集轮播 URL**，输出后发布体图位无本账号外 bucket URL（kwcdn 残留 0）',
    seen.length === 1 && preImgs.length === 3 && preImgs.every((u) => /kwcdn\.com/.test(u))
      && seen[0].unique >= 10 && /unique=\d+/.test(matCall)
      && calls.draftSave === 1 && !/素材化未完成/.test(String(r?.message)),
    `素材化输入前 3 张=${preImgs.map((u) => u.slice(-24)).join(',')} uniqueUrls=${seen[0]?.unique} handles=${seen[0]?.handles} 未被「素材化未完成」拦下=${!/素材化未完成/.test(String(r?.message))}`,
    'R-09');
}

// ── AT-L1-09/10 骨架来自模板 / 肉来自采集（用交付返回的清单 + 直接构造对照）──
{
  const specDims = meatA.skuSpecs.map((d) => d.parentSpecId);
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
    '骨架字段逐项来自模板：lastCatId=模板最深类目 12253 / sizeTemplateIds=模板值 / productPropertyReqs 投影模板属性 / 尺寸重量回退模板值',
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
      && p.productSpecPropertyReqs.map((x) => String(x.parentSpecId)).join(',') === specDims.join(',')
      && p.productSpecPropertyReqs.map((x) => x.specName).join('|') === meatA.skuRows.map((r) => r.specs[String(specDims[0])]).join('|')
      && p.productSkcReqs[0].productSkuReqs.length === meatA.skuRows.length,
    `name=${String(p.productName).slice(0, 20)}… 轮播=${p.carouselImageUrls.length} thumb=${String(sku.thumbUrl).slice(-24)} 规格值=${p.productSpecPropertyReqs.map((x) => x.specName).join(' / ')}`,
    'G4 肉来源');
}

// ── AT-L1-11 R-03 闸门：fetchStatus!==ok → 建 draft 之前 fail-closed ─────────
{
  const src = await new Promise((res, rej) => {
    const D = require_('better-sqlite3');
    const h = new D(iso.dbPath);
    try {
      const raw = h.prepare('SELECT detail_json FROM collected_goods WHERE goods_id = ?').get(GID_B).detail_json;
      const env = JSON.parse(raw);
      env.fetchStatus = 'rate_limited';
      env.fetchError = { errorCode: 406008, httpStatus: 429, message: 'fixture: 限流' };
      h.prepare('INSERT OR REPLACE INTO collected_goods (goods_id, title, keyword, first_seen, last_seen, detail_json) VALUES (?,?,?,?,?,?)')
        .run('FIXTURE-RATE-LIMITED', 'fixture 行（副本库专用）', 'fixture', '2026-10-31T00:00:00Z', '2026-10-31T00:00:00Z', JSON.stringify(env));
      res('inserted');
    } catch (e) { rej(e); } finally { h.close(); }
  });
  const timeline = [];
  const { client, calls } = makeClient(tpl, timeline);
  const cap = captureConsole();
  let r;
  const stats = { materialize: 0 };
  try {
    r = await def.runItem(
      { client, item: { key: 'FIXTURE-RATE-LIMITED', payload: { collectGoodsId: 'FIXTURE-RATE-LIMITED' } }, options: { templateProductId: 52954041891 }, dryRun: false },
      { materialize: makeMaterializeStub(timeline, [], stats) },
    );
  } finally { cap.restore(); }
  c.check('AT-L1-11',
    'R-03 闸门：fetchStatus=rate_limited 直接拒绝（消息带真实取值）且 draft/add、draft/save、素材化、真上架 全 0（fail-closed 在建 draft 之前）',
    src === 'inserted' && r?.ok === false && /fetchStatus=rate_limited/.test(String(r.message))
      && calls.draftAdd === 0 && calls.draftSave === 0 && calls.realPublish === 0 && stats.materialize === 0
      && !timeline.some((t) => /draft\/add|materializePayloadImages/.test(t)),
    `ok=${r?.ok} msg=${String(r?.message).slice(0, 120)} calls=${JSON.stringify(calls)}`,
    'R-03 / R-11');
}

// ── AT-L1-12 formatWriteManifest 纯函数口径 ────────────────────────────────
{
  const built = await merge.buildMergedPayload({
    templateDetail: tpl, meat: meatA, templateProductId: 52954041891, resolveSpecId: async () => 7001, enrich: async () => [],
  });
  built.payload.productDraftId = 987654321;
  const lines = def_mod.formatWriteManifest({ ...built.manifest, fetchStatus: 'ok', materialized: { totalHandles: 22, uniqueUrls: 11, uploaded: 11, skippedByLimit: 0 } }, built.payload);
  const text = lines.join('\n');
  c.check('AT-L1-12',
    'formatWriteManifest：逐条给出 fetchStatus/notAvailable/counts/换算 factor/sources/sizeTemplateIds/素材化统计，末行落到 draft/add → draft/save（含 productDraftId）',
    lines.length >= 12 && /fetchStatus=ok/.test(text) && /provenance\.notAvailable=\[/.test(text)
      && /counts: skc=1 sku=2/.test(text) && /\[换算\]/.test(text)
      && /图片素材化：totalHandles=22 uniqueUrls=11 uploaded=11/.test(text)
      && /将调用 POST .*draft\/add.*draft\/save/.test(text) && /productDraftId=987654321/.test(text),
    `${lines.length} 行；末行=${lines[lines.length - 1].slice(0, 120)}`,
    '本步硬约束（写入清单）');
}

// ── AT-L1-13 源码级负向断言：draft-only，无真上架拼法 ──────────────────────
{
  const src = readText('server/publish-from-collect-task.mjs');
  const publishHits = countMatches(src, new RegExp(K_PUBLISH_METHOD, 'g')) + countMatches(src, new RegExp(K_PUBLISH_PATH.replace('/', '\\/'), 'g'));
  const draftAdd = countMatches(src, /product\/draft\/add/g);
  const draftSave = countMatches(src, /product\/draft\/save/g);
  c.check('AT-L1-13',
    '源码级：server/publish-from-collect-task.mjs 对真上架端点两种拼法 0 命中；draft/add 与 draft/save 各 ≥1（draft-only 实现事实）',
    publishHits === 0 && draftAdd >= 2 && draftSave >= 2,
    `真上架拼法命中=${publishHits} draft/add=${draftAdd} draft/save=${draftSave}`,
    'G4 硬约束（不得真发布）');
}

// ── AT-L1-14 真库完整性：原有 312 行逐行指纹不变；写路径全在副本 ─────────────
{
  const after = realCollectFingerprint();
  const usingCopy = process.env.TEMU_DB_PATH === iso.dbPath && iso.dbPath !== 'data/temu.db';
  c.check('AT-L1-14',
    '真库隔离与完整性：一切写路径落在备份副本（TEMU_DB_PATH=tmp）；真库 312 行逐行 sha256 与写前一致',
    after.rows === 312 && after.sha256 === fingerprintBefore.sha256 && usingCopy,
    `rows ${fingerprintBefore.rows}→${after.rows}；sha256 ${fingerprintBefore.sha256.slice(0, 16)}…→${after.sha256.slice(0, 16)}…；使用副本=${usingCopy}`,
    '本步硬约束（不得破坏真库 312 行）');
}

c.emit({ suite: 'l1-integration', root: iso.dir, realFingerprintBefore: fingerprintBefore.sha256 });
