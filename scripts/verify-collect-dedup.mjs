/**
 * 采集去重口径守卫 —— 重复采集的**呈现**必须维持竞品口径（红 error + 不自动消失 + 带商品标识）
 *
 * 为什么要有：去重逻辑本身（goods_id 主键 + 先判后采 + import-raw 幂等早退）与竞品早已对齐，
 *   但「重复」该以什么姿态告诉用户，本工具曾与竞品**相反**—— 我们刻意做成中性 info
 *   「已在采集箱，已跳过」（5s 自动消失），竞品做成失败态（红 error、不自动消失、逐条带商品名）。
 *   2026-11-22 用户明确要求对齐竞品，故此处从「中性」改回「失败态」。
 *   这是对既定决策的**有意回退**（当次阻塞 C 回归 + UAT S4 的判据就是它为中性），
 *   所以必须留一个守卫：将来任何人想「顺手改回中性」都会被这里拦下并看到理由。
 *
 * 覆盖三层（缺一层就有静默漂移的口子）：
 *   ① 纯函数 dupCollectedMsg：文案必须带 goodsId，能带标题时带上；
 *   ② 行为：showResult 收到 skipped/already_exists 必须调 toast(msg,'error',0)（0 = 不自动消失）；
 *   ③ 源码契约：两条跳过路径（预检命中 / import-raw 早退）都不许出现 info 样式与正超时；
 *   ④ 后端形状：import-raw 早退体必须带 failProducts/product_title/error（前端组文案的依据）。
 *
 * 完全离线：只读 extension/*.js 与 server/api-server.mjs 的源码文本，不起服务、不连库、不碰 Temu。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension', 'collect-assistant');

const checks = [];
const checkTrue = (name, ok, note) => {
  checks.push({ name, ok: !!ok, note: ok ? '' : (note || '') });
};

/* ── 把 content.js 拖进 Node（无 DOM，IIFE 在导出可测面后提前 return）───────── */
function loadContentSurface() {
  const src = fs.readFileSync(path.join(EXT, 'content.js'), 'utf8');
  // content.js 只在「导出可测面」之后才碰 document / chrome.runtime，故 Node 里能安全跑完前半段。
  // 用**间接 eval**（全局作用域）而不是 new Function：后者会把 globalThis 变成形参影子，
  // 代码里的 `globalThis.__temuCollectContent = {...}` 就落到影子对象上，读不出来。
  globalThis.chrome = {
    runtime: { sendMessage: () => {}, onMessage: { addListener: () => { } } },
    storage: { local: { get: async () => ({}), set: async () => { } } },
  };
  (0, eval)(src);
  const surface = globalThis.__temuCollectContent;
  delete globalThis.__temuCollectContent;
  delete globalThis.chrome;
  if (!surface) throw new Error('content.js 未导出 __temuCollectContent（可测面被删了？）');
  return surface;
}

let surface;
try {
  surface = loadContentSurface();
} catch (e) {
  console.log('✗ surface.load ' + e.message);
  process.exit(1);
}

/* ── ① 纯函数 dupCollectedMsg ───────────────────────────────────────────── */
checkTrue('msg.hasFn', typeof surface.dupCollectedMsg === 'function', 'dupCollectedMsg 未导出');
const msgGid = surface.dupCollectedMsg('601102473782990');
checkTrue('msg.carriesGoodsId', String(msgGid).includes('601102473782990'), msgGid);
checkTrue('msg.notNeutralWording', !/已跳过\s*$/.test(String(msgGid).replace(/（重复采集，已跳过）/, ''))
  || /采集失败/.test(String(msgGid)), '文案读起来像中性提示：' + msgGid);
checkTrue('msg.saysFailure', /采集失败/.test(String(msgGid)), '未含失败语义：' + msgGid);
const msgBoth = surface.dupCollectedMsg('601102473782990', '软体布艺收纳箱');
checkTrue('msg.carriesTitleWhenKnown', String(msgBoth).includes('软体布艺收纳箱'), msgBoth);
checkTrue('msg.carriesBoth', String(msgBoth).includes('601102473782990') && String(msgBoth).includes('软体布艺收纳箱'), msgBoth);
const msgNull = surface.dupCollectedMsg(null);
checkTrue('msg.noThrowOnNull', typeof msgNull === 'string' && msgNull.length > 0, String(msgNull));

/* ── ② 行为：showResult 的跳过路径必须 toast(msg,'error',0) ─────────────── */
checkTrue('showResult.exported', typeof surface.showResult === 'function', 'showResult 未导出');
function toastCallsFor(res) {
  const calls = [];
  surface.showResult(res, { toast: (m, k, t) => calls.push({ m, k, t }), releaseCollecting: () => { } });
  return calls;
}
const c1 = toastCallsFor({ ok: true, skipped: true, reason: 'already_exists', goodsId: '601102473782990', product_title: '软体布艺收纳箱' });
checkTrue('skip.bySkippedFlag.toastOnce', c1.length === 1, JSON.stringify(c1));
checkTrue('skip.bySkippedFlag.isError', c1[0] && c1[0].k === 'error', JSON.stringify(c1[0]));
checkTrue('skip.bySkippedFlag.noAutoDismiss', c1[0] && c1[0].t === 0, 't=' + (c1[0] && c1[0].t) + '（0 才是不自动消失）');
checkTrue('skip.bySkippedFlag.carriesGoodsId', c1[0] && String(c1[0].m).includes('601102473782990'), c1[0] && c1[0].m);

const c2 = toastCallsFor({ ok: true, reason: 'already_exists', goodsId: '601102473782990' });
checkTrue('skip.byReasonOnly.isError', c2[0] && c2[0].k === 'error', JSON.stringify(c2[0]));
checkTrue('skip.byReasonOnly.noAutoDismiss', c2[0] && c2[0].t === 0, 't=' + (c2[0] && c2[0].t));

// 反向：成功态不能被误判成跳过（样式/超时都不能变成 error/0）
const c3 = toastCallsFor({ ok: true, count: 1, mode: 'direct' });
checkTrue('success.stillSuccess', c3[0] && c3[0].k === 'success', JSON.stringify(c3[0]));
checkTrue('success.stillAutoDismiss', c3[0] && c3[0].t > 0, 't=' + (c3[0] && c3[0].t));
// 反向：真失败态仍是 error（且可自动消失，8s）—— 别把两者混一谈
const c4 = toastCallsFor({ ok: false, error: 'HTTP 500' });
checkTrue('realFailure.stillError', c4[0] && c4[0].k === 'error', JSON.stringify(c4[0]));

/* ── ③ 源码契约：两条跳过路径不许回退成 info / 正超时 ───────────────────── */
const contentSrc = fs.readFileSync(path.join(EXT, 'content.js'), 'utf8');
const bgSrc = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');

// 预检命中路径：dToast(dupCollectedMsg(...), 'error', 0)
checkTrue('contract.precheckUsesDupMsg', /dToast\(dupCollectedMsg\(/.test(contentSrc), '预检路径没走 dupCollectedMsg');
const precheckBlock = contentSrc.match(/if \(res\.exists === true\) \{[\s\S]{0,600}?\}/);
checkTrue('contract.precheckBlockFound', !!precheckBlock, '没找到 exists===true 分支');
checkTrue('contract.precheckIsErrorZero', !!precheckBlock && /'error',\s*0/.test(precheckBlock[0]),
  '预检分支不是 error/0：' + (precheckBlock ? precheckBlock[0].slice(0, 200) : ''));
checkTrue('contract.precheckNoInfoSkip', !!precheckBlock && !/dToast\([^)]*已在采集箱，已跳过/.test(precheckBlock[0]),
  '预检分支又出现了中性 toast 调用');
// showResult 跳过路径
const srBlock = contentSrc.match(/if \(res\.skipped === true \|\| res\.reason === 'already_exists'\) \{[\s\S]{0,500}?\}/);
checkTrue('contract.showResultBlockFound', !!srBlock, '没找到 showResult 的跳过分支');
checkTrue('contract.showResultIsErrorZero', !!srBlock && /'error',\s*0/.test(srBlock[0]),
  'showResult 跳过分支不是 error/0');
checkTrue('contract.showResultNoInfoSkip', !!srBlock && !/toast\([^)]*已在采集箱，已跳过/.test(srBlock[0]),
  'showResult 跳过分支又出现了中性 toast 调用');
// 中性文案在整个 content.js 里最多只能出现在注释/说明里，不能出现在 toast(...) 调用里
const neutralToastCalls = contentSrc.match(/toast\([^)]*已在采集箱，已跳过/g) || [];
checkTrue('contract.noNeutralToastCall', neutralToastCalls.length === 0,
  '仍有 ' + neutralToastCalls.length + ' 处中性 toast 调用');
// 后台必须把商品身份随结果回传（否则前端文案只剩 goodsId 或什么都没有）
checkTrue('contract.bgCarriesIdentity', /goodsId:\s*direct\.goodsId/.test(bgSrc) && /product_title:\s*direct\.product_title/.test(bgSrc),
  'background.js 直连跳过分支没回传 goodsId/product_title');
checkTrue('contract.contentRelaysIdentity', /goodsId:\s*msg\.goodsId/.test(contentSrc) && /product_title:\s*msg\.product_title/.test(contentSrc),
  'content.js 的 collectResult 监听没透传 goodsId/product_title');

/* ── ④ 后端形状：import-raw 早退体 ──────────────────────────────────────── */
const apiSrc = fs.readFileSync(path.join(ROOT, 'server', 'api-server.mjs'), 'utf8');
const earlyReturn = apiSrc.match(/ok: true, skipped: true, reason: 'already_exists',[\s\S]{0,500}?\};/);
checkTrue('be.earlyReturnFound', !!earlyReturn, '没找到 import-raw 早退返回体');
checkTrue('be.hasFailProducts', !!earlyReturn && /failProducts/.test(earlyReturn[0]), '早退体缺 failProducts');
checkTrue('be.hasProductTitle', !!earlyReturn && /product_title:/.test(earlyReturn[0]), '早退体缺 product_title');
checkTrue('be.hasErrorField', !!earlyReturn && /error: ALREADY_IN_BOX_ERROR/.test(earlyReturn[0]), '早退体缺 error');
checkTrue('be.keepsOkSkipped', !!earlyReturn && /ok: true,\s*skipped: true/.test(earlyReturn[0]), '早退体丢了 ok/skipped（破坏既有消费者）');
checkTrue('be.stillHttp200Semantics', /skippedCount: existingIds\.length/.test(apiSrc), '早退体丢了 skippedCount');
// failProducts 逐条形状必须对齐竞品：product_name + error
checkTrue('be.failProductsShape', /product_name:\s*baseMap\.get\(id\)\?\.title/.test(apiSrc)
  && /error: ALREADY_IN_BOX_ERROR/.test(apiSrc), 'failProducts 条目形状不对');

/* ── 汇总 ───────────────────────────────────────────────────────────────── */
const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ' → ' + c.note}`);
console.log(failed.length === 0
  ? `采集去重口径：${checks.length}/${checks.length} 一致`
  : `采集去重口径：${checks.length - failed.length}/${checks.length} 不一致`);
process.exitCode = failed.length === 0 ? 0 : 1;
