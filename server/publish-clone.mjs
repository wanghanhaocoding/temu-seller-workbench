#!/usr/bin/env node
/**
 * 克隆发布 —— 把一个已有商品「复制」成一个新商品
 *
 * 用法（模式默认 dry，零平台写入）：
 *   node server/publish-clone.mjs --product-id <id>                              # dry：只取详情+构造 payload+审计
 *   node server/publish-clone.mjs --product-id <id> --out payload.json           # 顺带导出 payload 供人审阅
 *   node server/publish-clone.mjs --product-id <id> --mode draft --yes-write      # 建草稿（真写，不上架）
 *   node server/publish-clone.mjs --product-id <id> --mode live  --yes-write --i-know-this-publishes
 *
 * 为什么这条链路能绕开契约里的「商品发布卡死」结论：
 *   竞品 `publish` 卡死的原因之一是「拿不到可用的类目规格」。但**克隆发布**以已存在商品的
 *   详情为输入，源商品自带 4 层类目链（cat1..cat4 → lastCatId）与已托管在 CDN 的图片，
 *   因此既不需要类目规格接口，也可能不需要 material 上传链路。
 *   详见 docs/contracts/stuck-items.md#S-2。
 *
 * 设计约束（刻意为之，别改）：
 *   1. 默认 dry，且写模式需要显式令牌 —— 见下方 requiresWrite / requiresLive 两个闸门。
 *   2. 本脚本**不注册为任务**：server/task-catalog.mjs 里 `publish` 必须保持
 *      interfaceStatus='todo'，否则 scripts/verify-contract-alignment.mjs 的负向断言会让 npm test 失败。
 *   3. 补全层（completeAuthoritativeFields）不修改 server/publish-builder.mjs —— 那是已经过
 *      服务端校验的既有实现，保持原样；差异在此处显式叠加并注明证据。
 */
import fs from 'node:fs';
import { createSessionClient, DEFAULT_PROFILE, DEFAULT_MALL_ID } from './session-manager.mjs';
import { buildAddPayload } from './publish-builder.mjs';
import { alignToAuthoritativeSchema, verifySchema } from './publish-align.mjs';

// ── 参数解析 ─────────────────────────────────────────────
const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const opt = (n, dflt = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : dflt;
};

const productId = Number(opt('product-id', 0));
const mode = String(opt('mode', 'dry')).toLowerCase();
const outPath = opt('out', null);
const catIdOverride = opt('cat-id', null);
const yesWrite = has('yes-write');
const iKnowLive = has('i-know-this-publishes');

const MODES = ['dry', 'draft', 'live'];
const log = (...a) => console.log(...a);
const hr = () => log('─'.repeat(68));

if (argv.includes('--help') || argv.includes('-h')) {
  log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*?/, ''));
  process.exit(0);
}
if (!productId) { console.error('❌ 缺少 --product-id'); process.exit(2); }
if (!MODES.includes(mode)) { console.error(`❌ --mode 只能是 ${MODES.join('|')}`); process.exit(2); }

// ── 写入闸门（两把锁）───────────────────────────────────
// 草稿：一次确认；真发布：额外再加一把，避免肌肉记忆把 live 跑出去
if (mode === 'draft' && !yesWrite) {
  console.error('❌ --mode draft 会在 Temu 上真实创建草稿。确认请加 --yes-write');
  process.exit(2);
}
if (mode === 'live' && !(yesWrite && iKnowLive)) {
  console.error('❌ --mode live 会真实上架商品。需同时给 --yes-write --i-know-this-publishes');
  process.exit(2);
}

// ── 开会前先把「将发生什么」打出来 ──────────────────────
hr();
log(`克隆发布｜productId=${productId}｜mode=${mode}`);
log(`profile=${DEFAULT_PROFILE}`);
log(`mallId =${DEFAULT_MALL_ID}`);
if (mode === 'dry') log('模式：dry —— 只读，不向平台写入任何数据');
if (mode === 'draft') log('模式：draft —— 将调用 draft/add 与 draft/save，在卖家后台创建一个草稿（不上架）');
if (mode === 'live') log('模式：live —— 将调用 product/add，真实上架一个商品（失败是常态，且不可逆）');
hr();

// ── 对齐层 ───────────────────────────────────────────────
// 实现已抽到共享模块 server/publish-align.mjs（任务模块 publish-clone-task.mjs 也用它），
// 按权威 util utils__productPublishTemplate.js#L371-L399 把 builder 输出整形为写接口期望的
// 顶层 schema。刻意不修改 publish-builder.mjs —— 那是既有实现，保持原样。

// ── 主流程 ───────────────────────────────────────────────
let client;
try {
  client = await createSessionClient({ profileDir: DEFAULT_PROFILE, mallId: DEFAULT_MALL_ID });
  const me = await client.userInfo();
  log(`✅ 会话可用：accountId=${me?.accountId ?? '?'}`);
} catch (e) {
  console.error(`❌ 会话建立失败：${e.message}`);
  process.exit(2);
}

log('\n【1/4】拉取源商品详情');
let detail;
try {
  detail = await client.productDetail(productId);
} catch (e) {
  console.error(`❌ productDetail 失败：${e.message}`);
  process.exit(3);
}
const catChain = Object.entries(detail.categories ?? {})
  .filter(([k, v]) => /^cat\d+$/.test(k) && (v?.catId ?? 0) > 0)
  .map(([k, v]) => `${k}=${v.catId}`);
log(`   ✅ ${String(detail.productName ?? '').slice(0, 40)}`);
log(`   ✅ 类目链：${catChain.join(' → ') || '（无）'}`);
log(`   ✅ SKC ${detail.productSkcList?.length ?? 0} 个 / 详情楼层 ${detail.goodsLayerDecorationVOList?.length ?? 0} 个 / 轮播图 ${detail.carouselImageUrls?.length ?? 0} 张`);

log('\n【2/4】构造发布体');
let payload = buildAddPayload(detail);
log(`   ✅ buildAddPayload → 顶层 ${Object.keys(payload).length} 字段`);

log('\n【3/4】对齐权威 util 的顶层 schema');
const before = new Set(Object.keys(payload));
payload = alignToAuthoritativeSchema(payload, detail, null);
const after = new Set(Object.keys(payload));
const added = [...after].filter((k) => !before.has(k));
const removed = [...before].filter((k) => !after.has(k));
log(`   ✅ 新增 ${added.length}：${added.join(' ') || '（无）'}`);
log(`   ✅ 删除 ${removed.length}：${removed.join(' ') || '（无）'}`);

// ── 审计 ─────────────────────────────────────────────────
const REQUIRED = ['productName', 'lastCatId', 'carouselImageUrls', 'productPropertyReqs',
  'goodsLayerDecorationReqs', 'productSkcReqs', 'productWhExtAttrReq', 'productI18nReqs',
  'productComplianceStatementReq', 'productOriginCertFileReqs', 'sensitiveTransNormalFileReqs'];
log('\n【4/4】发布体审计');
let missing = 0;
for (const k of REQUIRED) {
  const v = payload[k];
  const empty = v == null || (Array.isArray(v) && v.length === 0 && k !== 'productOriginCertFileReqs' && k !== 'sensitiveTransNormalFileReqs');
  if (empty) missing++;
  log(`   ${empty ? '⚠️ ' : '✅'} ${k.padEnd(30)} ${Array.isArray(v) ? `array(${v.length})` : (v == null ? String(v) : typeof v)}`);
}
log(`   ── lastCatId=${payload.lastCatId}｜SKC=${payload.productSkcReqs?.length ?? 0}｜` +
  `SKU=${payload.productSkcReqs?.[0]?.productSkuReqs?.length ?? 0}｜楼层=${payload.goodsLayerDecorationReqs?.length ?? 0}`);

const imgBlob = JSON.stringify(payload.carouselImageUrls ?? []) + JSON.stringify(payload.productSkcReqs?.[0]?.previewImgUrls ?? []);
log(`   ── 图片已在 CDN 托管：${/(kwcdn|alicdn|temu|pddpic|kuajingmaihuo)/i.test(imgBlob) ? '✅ 是（可能无需 material 上传）' : '❓ 未识别'}`);

const schema = verifySchema(payload, { expectDraftId: false });
log(`\n   权威字段：${schema.missing.length ? '⚠️ 缺 ' + schema.missing.join(' ') : '✅ 齐全'}`);
log(`   多余字段：${schema.extra.length ? '⚠️ ' + schema.extra.join(' ') : '✅ 无'}`);

if (outPath) {
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
  log(`\n   📄 payload 已导出：${outPath}（${fs.statSync(outPath).size} B）`);
}

// ── 写入（dry 到此结束）──────────────────────────────────
if (mode === 'dry') {
  hr();
  log(`dry 结束：${missing === 0 ? '字段齐全' : `仍有 ${missing} 个必需字段为空`}；未向平台写入任何数据。`);
  process.exit(missing === 0 ? 0 : 1);
}

const catId = Number(catIdOverride ?? payload.lastCatId);
log('\n' + '─'.repeat(68));
log(`即将写入（mode=${mode}）：catId=${catId}`);
log(mode === 'draft' ? '   POST /visage-agent-seller/product/draft/add' : '   POST /visage-agent-seller/product/draft/add');
log('   POST /visage-agent-seller/product/draft/save');
if (mode === 'live') log('   POST /visage-agent-seller/product/add   ← 真上架');
log('─'.repeat(68));

let draftId = null;
try {
  draftId = await client.draftAdd(catId);
  log(`✅ draft/add → productDraftId=${draftId}`);
} catch (e) {
  console.error(`❌ draft/add 失败：${e.message}（到此为止，未继续写入）`);
  process.exit(4);
}

payload = alignToAuthoritativeSchema(buildAddPayload(detail), detail, draftId);
try {
  const r = await client.draftSave(payload);
  log(`✅ draft/save 成功：${JSON.stringify(r).slice(0, 200)}`);
} catch (e) {
  console.error(`❌ draft/save 失败：${e.message}`);
  process.exit(5);
}

if (mode === 'draft') {
  hr();
  log(`draft 结束：草稿已创建（productDraftId=${draftId}），未上架。`);
  process.exit(0);
}

// mode === 'live'
log('\n' + '!'.repeat(68));
log('即将真实上架（product/add）。失败是常态，成功则产生一个真实在售商品。');
log('!'.repeat(68));
try {
  const r = await client.productAdd(payload);
  log(`✅ product/add 返回：${JSON.stringify(r).slice(0, 300)}`);
} catch (e) {
  console.error(`❌ product/add 失败（契约记载这是常态）：${e.message}`);
  process.exit(6);
}
