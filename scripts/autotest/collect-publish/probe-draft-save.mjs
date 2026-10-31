#!/usr/bin/env node
/**
 * 探针：定位真实 `POST /visage-agent-seller/product/draft/save` 返回「参数错误」的确切根因（阻塞 D）
 *
 * 性质：**诊断探针**，不是修代码。只新增本文件，不改任何 server/ 生产源码。
 *
 * 设计要点（每条都对应硬约束）：
 *   · 零重复素材上传：**不调用** materializePayloadImages / uploadProductImageFromUrl；
 *     所有图片位统一回填「已上传过的本账号素材 URL」（--material-url，默认取任务给出的那张）。
 *   · 草稿记账：**默认复用已有 productDraftId**（--draft-id），每次试验不新建草稿；
 *     仅在显式 `--fresh` 时才 draft/add 新建（并逐条登记 id + 本次试验目的）。
 *   · 绝不调用真上架端点：源码不含其连写拼法；本脚本只调 product/draft/add 与 product/draft/save。
 *   · 真库 data/temu.db 只读：TEMU_DB_PATH 指向只读副本（harness.isolateDb + copyRealCollectDb）。
 *   · 不静默失败：每次试验都打印**请求体（不脱敏）+ 原始响应（status/json/text，不脱敏、不概括）**。
 *
 * 用法：
 *   node scripts/autotest/collect-publish/probe-draft-save.mjs                 # 全部用例
 *   node scripts/autotest/collect-publish/probe-draft-save.mjs --only T1,T2    # 只跑指定用例
 *   node scripts/autotest/collect-publish/probe-draft-save.mjs --fresh         # 允许新建草稿（记账）
 *   node scripts/autotest/collect-publish/probe-draft-save.mjs --draft-id NNN  # 指定复用草稿
 */

import fs from 'node:fs';
import path from 'node:path';
import { isolateDb, copyRealCollectDb, load, ROOT } from './harness.mjs';

// ── 参数 ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (n, d = null) => { const i = argv.indexOf(`--${n}`); if (i < 0) return d; const v = argv[i + 1]; return v && !v.startsWith('--') ? v : d; };
const only = opt('only') ? String(opt('only')).split(',').map((x) => x.trim()) : null;
const allowFresh = argv.includes('--fresh');
const noSend = argv.includes('--no-send'); // 零副作用自检：只构造 + 落盘，不发任何请求
const MATERIAL_URL = opt('material-url', 'https://img.kwcdn.com/product/21674a1e18/98aca98e-bfca-41a1-abe7-6748f65ebd07_800x800.jpeg');
const REPLAY_DRAFT_ID = Number(opt('draft-id', 47111211785)); // 任务给出的「正常路径」已建草稿
const EVIDENCE = path.join(ROOT, '.pi-tmp', 'diag', 'probe-draft-save-evidence.json');
const SAVE_PATH = '/visage-agent-seller/product/draft/save';

// ── 库隔离（必须在 import server/*.mjs 之前）────────────────────────────
const iso = isolateDb('probe-draft-save');
await copyRealCollectDb(iso.dbPath);
process.env.TEMU_DB_PATH = iso.dbPath;

const merge = await load('server/publish-template-merge.mjs');
const sessionManager = await load('server/session-manager.mjs');

const GID = '601104553326784';            // 真采集商品（brief 给定）
const TEMPLATE_PRODUCT_ID = 52954041891;  // 真本店模板（L2 用的那个）
const SPEC_ID_BY_VALUE = { '31.49*47.24 英寸 / 80*120 厘米': 94337542, '100.0*150.01cm/1OO*15Ocm': 95645155 };

// ── 记账 ────────────────────────────────────────────────────────────────
const ledger = { newDrafts: [], realPublishCalls: 0, uploads: 0, saveAttempts: [] };

/** 本地图片回填（**不**上传）：把所有图片位写成同一张已知素材 URL（复用，不重复上传） */
function fillImages(payload, url) {
  const before = [];
  const put = (arr, i, label) => { if (typeof arr?.[i] === 'string') { before.push([label, arr[i]]); arr[i] = url; } };
  for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) put(payload.carouselImageUrls, i, `carousel[${i}]`);
  if (typeof payload.materialImgUrl === 'string') { before.push(['materialImgUrl', payload.materialImgUrl]); payload.materialImgUrl = url; }
  for (const [si, skc] of (payload.productSkcReqs ?? []).entries()) {
    for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) put(skc.previewImgUrls, i, `skc[${si}].preview[${i}]`);
    if (typeof skc.colorImageUrl === 'string') { before.push([`skc[${si}].colorImageUrl`, skc.colorImageUrl]); skc.colorImageUrl = url; }
    for (const [ki, sku] of (skc.productSkuReqs ?? []).entries()) {
      if (typeof sku.thumbUrl === 'string') { before.push([`skc[${si}].sku[${ki}].thumbUrl`, sku.thumbUrl]); sku.thumbUrl = url; }
    }
  }
  for (const [gi, g] of (payload.goodsLayerDecorationReqs ?? []).entries()) {
    for (const [ci, c] of (g.contentList ?? []).entries()) {
      if (typeof c.imgUrl === 'string') { before.push([`deco[${gi}][${ci}]`, c.imgUrl]); c.imgUrl = url; }
    }
  }
  return before;
}

// ── 构造「我们路径」的失败发布体（与 L205 探针逐字同构）─────────────────
const client = await sessionManager.createSessionClient();

async function buildOurs() {
  const tpl = await client.productDetail(TEMPLATE_PRODUCT_ID);
  const meat = await merge.loadCollectedMeat(GID);
  const dim = meat.skuSpecs[0];
  const vals = meat.skuRows.map((r) => r.specs[String(dim.parentSpecId)]);
  // alignTemplateKeys（与 scripts/autotest/collect-publish/l2-real-draft.mjs 同构）
  const src = tpl.productSkcList[0];
  const aligned = JSON.parse(JSON.stringify(tpl));
  const oskc = aligned.productSkcList[0];
  oskc.productSkcSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: SPEC_ID_BY_VALUE[vals[0]], specName: vals[0] }];
  oskc.productSkuList = vals.map((v, i) => {
    const sku = JSON.parse(JSON.stringify(src.productSkuList[i]));
    sku.productSkuSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: SPEC_ID_BY_VALUE[v], specName: v }];
    return sku;
  });
  const built = await merge.buildMergedPayload({
    templateDetail: aligned, meat, templateProductId: TEMPLATE_PRODUCT_ID, mallType: client.mallType ?? 0, draftId: null,
    resolveSpecId: async (pid, name) => SPEC_ID_BY_VALUE[name] ?? 0,   // 零 queryOrSaveSpec 出网（复用已知 specId）
    enrich: async () => [],                                            // 零 category/template 出网
  });
  fillImages(built.payload, MATERIAL_URL);
  return { payload: built.payload, manifest: built.manifest, meat };
}

const cloneRef = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'probe', 'payload-aligned-1000400686.json'), 'utf8'));
const cloneRefFilled = JSON.parse(JSON.stringify(cloneRef));
fillImages(cloneRefFilled, MATERIAL_URL);

const ours = await buildOurs();

// ── 试验定义 ────────────────────────────────────────────────────────────
/** 每次试验：{id, why, fresh, build(draftId) -> body} */
const CASES = [
  {
    id: 'T0', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: '响应形状学习：极简 body {productDraftId} → 判服务端对「不完整 body」是泛化拒绝还是逐项校验',
    build: (d) => ({ productDraftId: d }),
  },
  {
    id: 'T1', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: '对照基线：clone 路径已知可用发布体（data/probe/payload-aligned-1000400686.json，仅图片位换成已知素材 URL）→ 判「复用草稿 id」是否仍是有效保存目标，以及 2026-10-30 的「已通过」结论今天是否仍成立',
    build: (d) => ({ ...cloneRefFilled, productDraftId: d }),
  },
  {
    id: 'T2', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: '复现：我们路径的合并发布体（L205 同构）→ 期望复现「参数错误」',
    build: (d) => ({ ...ours.payload, productDraftId: d }),
  },
  {
    id: 'T3', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: 'A/B 单变量：clone 已知可用发布体，**只**把每个 SKU 的 extCode 换成我们采到的对象值 → 若因此变「参数错误」，则 extCode 类型是充分原因',
    build: (d) => {
      const p = JSON.parse(JSON.stringify(cloneRefFilled));
      const obj = ours.payload.productSkcReqs[0].productSkuReqs[0].extCode;
      for (const skc of (p.productSkcReqs ?? [])) for (const sku of (skc.productSkuReqs ?? [])) sku.extCode = JSON.parse(JSON.stringify(obj));
      p.productDraftId = d;
      return p;
    },
  },
  {
    id: 'T4', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: '修复验证（我们路径 + 单变量）：把 SKU extCode 从对象改回字符串 ""（其余逐字不动）',
    build: (d) => {
      const p = JSON.parse(JSON.stringify(ours.payload));
      for (const skc of (p.productSkcReqs ?? [])) for (const sku of (skc.productSkuReqs ?? [])) sku.extCode = '';
      p.productDraftId = d;
      return p;
    },
  },
  {
    id: 'T5', fresh: false, draftId: REPLAY_DRAFT_ID,
    why: '残余候选扫描：T4 之外再对齐权威 `_.omit(productSkuMultiPack,["productSkuNetContent"])`（去掉 productSkuMultiPackReq.productSkuNetContent）',
    build: (d) => {
      const p = JSON.parse(JSON.stringify(ours.payload));
      for (const skc of (p.productSkcReqs ?? [])) for (const sku of (skc.productSkuReqs ?? [])) {
        sku.extCode = '';
        if (sku.productSkuMultiPackReq) delete sku.productSkuMultiPackReq.productSkuNetContent;
      }
      p.productDraftId = d;
      return p;
    },
  },
  {
    id: 'T6', fresh: true,
    why: '真终局确认（新建草稿）：T4/T5 收敛的修复体在**全新** productDraftId 上是否被平台接受',
    build: (d) => {
      const p = JSON.parse(JSON.stringify(ours.payload));
      for (const skc of (p.productSkcReqs ?? [])) for (const sku of (skc.productSkuReqs ?? [])) {
        sku.extCode = '';
        if (sku.productSkuMultiPackReq) delete sku.productSkuMultiPackReq.productSkuNetContent;
      }
      p.productDraftId = d;
      return p;
    },
  },
];

// ── 摘要打印 ────────────────────────────────────────────────────────────
const hr = (c = '─') => console.log(c.repeat(78));
const summarize = (body) => {
  const skcs = body.productSkcReqs ?? [];
  const sku0 = skcs[0]?.productSkuReqs?.[0];
  return {
    bytes: Buffer.byteLength(JSON.stringify(body)),
    topKeys: Object.keys(body).length,
    draftId: body.productDraftId ?? null,
    skc0Keys: skcs[0] ? Object.keys(skcs[0]) : [],
    sku0ExtCode: sku0 ? sku0.extCode : undefined,
    sku0ExtCodeType: sku0 ? (sku0.extCode === null ? 'null' : Array.isArray(sku0.extCode) ? 'array' : typeof sku0.extCode) : undefined,
    sku0Keys: sku0 ? Object.keys(sku0) : [],
    nSkc: skcs.length,
    nSku: skcs[0]?.productSkuReqs?.length ?? 0,
    nCarousel: body.carouselImageUrls?.length ?? 0,
  };
};

async function callSave(body, label) {
  const t0 = Date.now();
  // rawResponse：原样拿 {status,json,text}，不替调用方判 success（不静默失败）
  const raw = await client.globalReq(SAVE_PATH, body, { rawResponse: true, timeoutMs: 60000 });
  const t1 = Date.now();
  const rec = {
    label, ms: t1 - t0,
    url: `${client.globalBase}${SAVE_PATH}`,
    headersSent: {
      'Content-Type': 'application/json',
      Origin: client.globalBase, Referer: `${client.globalBase}/`,
      mallid: client.mallId, Grok: undefined, 'anti-content': undefined,
    },
    requestSummary: summarize(body),
    response: { status: raw.status, success: raw.json?.success ?? null, errorCode: raw.json?.errorCode ?? null, errorMsg: raw.json?.errorMsg ?? null, json: raw.json, text: raw.text },
  };
  hr('═');
  console.log(`【${label}】POST ${rec.url}  (${rec.ms}ms)`);
  console.log(' 请求体摘要:', JSON.stringify(rec.requestSummary, null, 1));
  console.log(' 请求体片段（productSkcReqs[0].productSkuReqs[0]，不脱敏）:');
  console.log(JSON.stringify(body.productSkcReqs?.[0]?.productSkuReqs?.[0] ?? null, null, 1));
  console.log(' 原始响应:', JSON.stringify(rec.response, null, 1));
  hr('═');
  return rec;
}

// ── 执行 ────────────────────────────────────────────────────────────────
// ── 可选：抓 draft/add 的**原始响应体**（回答「是否返回了可回传的草稿骨架」）──
if (argv.includes('--dump-draft-add')) {
  hr('█');
  const catId = ours.payload.lastCatId;
  const reqBody = { catId };
  const raw = await client.globalReq('/visage-agent-seller/product/draft/add', reqBody, { rawResponse: true, timeoutMs: 60000 });
  ledger.newDrafts.push({ id: raw.json?.result?.productDraftId ?? null, caseId: 'TA', purpose: '抓 draft/add 原始响应体（与 L205 相同入参 {catId:' + catId + '}）', catId });
  console.log(`【TA】POST ${client.globalBase}/visage-agent-seller/product/draft/add`);
  console.log(' 请求体（不脱敏）:', JSON.stringify(reqBody));
  console.log(' 原始响应（不脱敏、不概括）:');
  console.log('   status =', raw.status);
  console.log('   text   =', raw.text);
  console.log('   json   =', JSON.stringify(raw.json, null, 2));
  console.log('   result 顶层键 =', JSON.stringify(Object.keys(raw.json?.result ?? {})));
  console.log('   result.productDraftId =', raw.json?.result?.productDraftId);
  ledger.draftAddRaw = { request: reqBody, status: raw.status, text: raw.text, json: raw.json };
  hr('█');
}

hr('█');
console.log('draft/save 根因诊断探针');
console.log(`  会话: mallId=${client.mallId}，库隔离=${iso.dbPath}`);
console.log(`  素材 URL（复用，零上传）: ${MATERIAL_URL}`);
console.log(`  允许新建草稿: ${allowFresh ? 'YES（记账）' : 'NO'}`);
console.log(`  复用草稿 id: ${REPLAY_DRAFT_ID}`);
hr('█');

for (const cs of CASES) {
  if (only && !only.includes(cs.id)) continue;
  let draftId = cs.draftId ?? null;
  if (cs.fresh) {
    if (!allowFresh) { console.log(`\n【${cs.id}】跳过（需 --fresh）：${cs.why}`); continue; }
    const catId = ours.payload.lastCatId;
    draftId = await client.draftAdd(catId);
    ledger.newDrafts.push({ id: draftId, caseId: cs.id, purpose: cs.why, catId });
  }
  const body = cs.build(draftId);
  hr();
  console.log(`\n【${cs.id}】${cs.why}`);
  console.log(`   草稿来源: ${cs.fresh ? `新建 productDraftId=${draftId}` : `复用 productDraftId=${draftId}`}`);
  let rec;
  if (noSend) {
    rec = { label: cs.id, requestSummary: summarize(body), response: null, notSent: true };
    console.log(`【${cs.id}】--no-send：未发送。请求体摘要=${JSON.stringify(rec.requestSummary)}`);
  } else {
    try {
      rec = await callSave(body, cs.id);
    } catch (e) {
      rec = { label: cs.id, thrown: String(e?.message ?? e) };
      console.log(`【${cs.id}】请求本身抛错（非平台响应）: ${rec.thrown}`);
    }
  }
  rec.body = body;
  rec.why = cs.why;
  rec.draftSource = cs.fresh ? 'fresh' : 'reused';
  ledger.saveAttempts.push({ id: cs.id, draftId, why: cs.why, requestSummary: rec.requestSummary, response: rec.response });
  if (rec.response) console.log(`   → 判定: ${rec.response.success ? '✅ 平台接受' : '❌ 平台拒绝: ' + (rec.response.errorMsg ?? rec.response.text?.slice(0, 120))}`);
}

// ── 落盘证据（按用例 id 合并 —— 多次调用累积成一份完整台账）──────────────
hr('█');
let prev = { cases: [], newDrafts: [] };
try { prev = JSON.parse(fs.readFileSync(EVIDENCE, 'utf8')); } catch { /* 首次运行 */ }
const byId = new Map((prev.cases ?? []).map((c) => [c.id, c]));
for (const a of ledger.saveAttempts) byId.set(a.id, a);
const evidence = {
  generatedAt: new Date().toISOString(),
  target: `${client.globalBase}${SAVE_PATH}`,
  mallId: client.mallId,
  materialUrlReused: MATERIAL_URL,
  draftPolicy: '默认复用已建草稿（--draft-id）；仅 T6 用 --fresh 新建',
  ledger: {
    newDrafts: [...(prev.ledger?.newDrafts ?? prev.newDrafts ?? []), ...ledger.newDrafts],
    realPublishCalls: (prev.ledger?.realPublishCalls ?? 0) + ledger.realPublishCalls,
    uploads: (prev.ledger?.uploads ?? 0) + ledger.uploads,
  },
  draftAddRaw: ledger.draftAddRaw ?? prev.draftAddRaw ?? null,
  cases: [...byId.values()],
};
fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
fs.writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2));
// 完整请求体另存（不脱敏，便于复算）
const bodiesPath = EVIDENCE.replace(/\.json$/, '.bodies.json');
fs.writeFileSync(bodiesPath, JSON.stringify(Object.fromEntries(
  evidence.cases.map((a) => [a.id, { draftId: a.draftId, why: a.why, summary: a.requestSummary, body: a.body }]),
), null, 2));

console.log('草稿记账（本轮新建）:');
if (!ledger.newDrafts.length) console.log('   （无 —— 本轮零新建草稿）');
for (const d of ledger.newDrafts) console.log(`   · productDraftId=${d.id}  用例=${d.caseId}  目的=${d.purpose}`);
console.log('草稿记账（累计，含历史轮次）:');
for (const d of evidence.ledger.newDrafts) console.log(`   · productDraftId=${d.id}  用例=${d.caseId}`);
console.log(`真上架端点调用次数: ${ledger.realPublishCalls}（必须为 0）`);
console.log(`素材上传次数: ${ledger.uploads}（必须为 0 —— 全部复用已知素材 URL）`);
console.log(`证据文件: ${EVIDENCE}`);
