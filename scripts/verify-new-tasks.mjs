/**
 * 新接入任务（editExpectDelivery / activityLogout）的确定性验证
 * 桩客户端，不联网、不碰 Temu。覆盖：演练隔离 / 真执行确认门与上限 /
 * 请求路径与请求体形状 / 未知项跳过 / 计数自洽。
 *
 *   node scripts/verify-new-tasks.mjs
 */
import { fileURLToPath } from 'node:url';
import { startTask, getTaskStatus, listTaskLog, getTaskDef, saveTaskConfig, getTaskConfig } from '../server/task-runner.mjs';
import '../server/edit-delivery-task.mjs';
import '../server/activity-logout-task.mjs';
import '../server/close-jit-task.mjs';
import { calcPrice as closeCalcPrice, buildSkuAdjustList } from '../server/close-jit-task.mjs';
import { buildLivePhotoBody } from '../server/order-compliance-task.mjs';
import '../server/open-jit-task.mjs';
import '../server/product-confirm-task.mjs';
import '../server/property-confirm-task.mjs';
import '../server/activity-enroll-task.mjs';
import '../server/price-tasks.mjs';
import '../server/appeal-task.mjs';
import '../server/compliance-task.mjs';
import { db } from '../server/product-db.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let calls = [];

function makeClient() {
  return {
    async globalReq(path, body, opts) {
      calls.push({ path, body, method: opts?.method ?? 'POST' });
      return { ok: true };
    },
  };
}

const itemsOf = (key, ids, payloadExtra = {}) =>
  ids.map((id) => ({ key: String(id), label: String(id), payload: { [key]: id, ...payloadExtra } }));

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`);
};

async function waitDone(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = getTaskStatus();
    if (!st.running) return st;
    await sleep(30);
  }
  throw new Error('任务未在超时内结束');
}

const FAST = { batchSize: 10, delayMs: 5, batchPauseMs: 10 };

// ── T0 修改期望到货：候选只读（listCandidates）──────────
console.log('=== T0 editExpectDelivery listCandidates：只读 + 去重 + 分页 + 上限 ===');
calls = [];
let pageCalls = 0;
const edCandClient = {
  async globalReq(path, body) {
    calls.push({ path, body, method: 'POST' });
    if (path === '/mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig') {
      pageCalls += 1;
      const pageNumber = body.pageNumber;
      if (pageNumber === 1) {
        // 100 条合法（SKC 1..100）+ 1 条重复 + 1 条非法 → 满页继续翻页
        const rows = [];
        for (let i = 1; i <= 100; i += 1) rows.push({ productId: i, productName: `商品${i}`, productSkcId: i, expectReceiveAreaConfigType: i % 2 ? 1 : -1 });
        rows.push({ productId: 9, productName: '重复', productSkcId: 1, expectReceiveAreaConfigType: 1 });
        rows.push({ productId: 10, productName: '非法', productSkcId: 'abc', expectReceiveAreaConfigType: 1 });
        return { items: rows };
      }
      if (pageNumber === 2) {
        return { items: [
          { productId: 201, productName: '商品201', productSkcId: 201, expectReceiveAreaConfigType: 3 },
          { productId: 202, productName: '商品202', productSkcId: 202, expectReceiveAreaConfigType: -1 },
        ]};
      }
      return { items: [] };
    }
    return { ok: true };
  },
};
const ED_DEF = getTaskDef('editExpectDelivery');
const cands = await ED_DEF.listCandidates({ client: edCandClient, limit: 500 });
assertOk('候选 = 102 条（非法 SKC 跳过、重复去重）', cands.length === 102, `实际 ${cands.length}`);
assertOk('key 为 SKC ID、line 为字符串', cands.every((c) => c.key === Number(c.line)));
assertOk('payload 带 expectReceiveAreaConfigType', cands.every((c) => c.payload.expectReceiveAreaConfigType !== undefined && c.payload.expectReceiveAreaConfigType !== null));
assertOk('label 带商品名', cands[0].label === '商品1', cands[0].label);
assertOk('全部请求都是只读查询路径（未碰 editExpectReceiveArea）', calls.length > 0 && calls.every((c) => c.path === '/mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig'));
assertOk('pageSize=100 契约；末页不满 100 即停', pageCalls === 2, `pageCalls=${pageCalls}`);
calls = []; pageCalls = 0;
const cands2 = await ED_DEF.listCandidates({ client: edCandClient, limit: 2 });
assertOk('limit 截断为 2 条', cands2.length === 2, `实际 ${cands2.length}`);
assertOk('声明 autoLoadCandidates（引擎自动载入语义）', ED_DEF.autoLoadCandidates === true);
assertOk('声明 candidatesLabel（前端按钮文案）', ED_DEF.candidatesLabel === '载入 SKC 待办', ED_DEF.candidatesLabel);

// ── T1 修改期望到货：演练隔离 ─────────────────────────
console.log('=== T1 editExpectDelivery 演练：绝不能发请求 ===');
calls = [];
let r = await startTask({
  taskId: 'editExpectDelivery',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [111, 222, 333]),
  options: { area: 1 },
  dryRun: true,
  ...FAST,
});
assertOk('启动成功且为演练', r.started === true && r.dryRun === true);
let st = await waitDone();
assertOk('请求数 = 0（演练隔离）', calls.length === 0, `实际 ${calls.length}`);
assertOk('3 项全部成功', st.ok === 3 && st.done === 3);
assertOk('计数自洽 ok+skipped+failed === done', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);
assertOk('状态 done', st.status === 'done');

// ── T2 真执行护栏：缺 confirm ─────────────────────────
console.log('\n=== T2 editExpectDelivery 真执行：缺 confirm 必须拒绝 ===');
calls = [];
r = await startTask({
  taskId: 'editExpectDelivery',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [111]),
  options: { area: 1 },
  dryRun: false,
  ...FAST,
});
assertOk('拒绝启动', r.started === false, r.reason);
assertOk('未发出任何请求', calls.length === 0);

// ── T3 真执行：路径与请求体形状 ───────────────────────
console.log('\n=== T3 editExpectDelivery 真执行：路径与请求体 ===');
calls = [];
r = await startTask({
  taskId: 'editExpectDelivery',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [111, 222]),
  options: { area: 1 },
  dryRun: false,
  confirm: 'EDIT_DELIVERY',
  ...FAST,
});
assertOk('启动成功', r.started === true, r.reason);
st = await waitDone();
assertOk('发 2 次请求', calls.length === 2, `实际 ${calls.length}`);
assertOk('路径 = /mms/turbo/supplier/pick/out/config/editExpectReceiveArea', calls.every((c) => c.path === '/mms/turbo/supplier/pick/out/config/editExpectReceiveArea'));
assertOk('方法 POST', calls.every((c) => c.method === 'POST'));
assertOk('字段名用 except 不是 expect', calls.every((c) => 'exceptReceiveAreaConfigType' in c.body));
assertOk('exceptReceiveAreaConfigType = 1', calls.every((c) => c.body.exceptReceiveAreaConfigType === 1));
assertOk('productSkcIdList 是数组且含该项', calls.every((c) => Array.isArray(c.body.productSkcIdList) && c.body.productSkcIdList.length === 1));
assertOk('两个 SKC 都被覆盖', JSON.stringify(calls.map((c) => c.body.productSkcIdList[0]).sort()) === JSON.stringify([111, 222]));
assertOk('计数自洽', st.ok + st.skipped + st.failed === st.done);

// ── T4 非法项 → 跳过而不是失败 ────────────────────────
console.log('\n=== T4 非法 SKC → 跳过 ===');
calls = [];
r = await startTask({
  taskId: 'editExpectDelivery',
  getClient: () => makeClient(),
  items: [{ key: 'x', label: 'x', payload: { productSkcId: 'abc' } }],
  options: { area: 1 },
  dryRun: false,
  confirm: 'EDIT_DELIVERY',
  ...FAST,
});
st = await waitDone();
assertOk('记为跳过', st.skipped === 1 && st.failed === 0, `skipped=${st.skipped} failed=${st.failed}`);
assertOk('未发请求', calls.length === 0);

// ── T5 取消报活动：演练隔离 ───────────────────────────
console.log('\n=== T5 activityLogout 演练：绝不能发请求 ===');
calls = [];
r = await startTask({
  taskId: 'activityLogout',
  getClient: () => makeClient(),
  items: itemsOf('enrollId', [9001, 9002]),
  options: { cancelReason: '申报错了' },
  dryRun: true,
  ...FAST,
});
assertOk('启动成功且为演练', r.started === true && r.dryRun === true);
st = await waitDone();
assertOk('请求数 = 0', calls.length === 0, `实际 ${calls.length}`);
assertOk('2 项成功', st.ok === 2 && st.done === 2);

// ── T6 真执行：路径与请求体 + 默认原因 ────────────────
console.log('\n=== T6 activityLogout 真执行：路径与请求体 ===');
calls = [];
r = await startTask({
  taskId: 'activityLogout',
  getClient: () => makeClient(),
  items: itemsOf('enrollId', [9001]),
  options: {},
  dryRun: false,
  confirm: 'CANCEL_ENROLL',
  ...FAST,
});
assertOk('启动成功', r.started === true, r.reason);
st = await waitDone();
assertOk('发 1 次请求', calls.length === 1);
assertOk('路径 = /api/kiana/gamblers/marketing/enroll/cancel', calls[0]?.path === '/api/kiana/gamblers/marketing/enroll/cancel');
assertOk('enrollIds 为数组', Array.isArray(calls[0]?.body?.enrollIds) && calls[0].body.enrollIds[0] === 9001);
assertOk('默认取消原因 = 申报错了', calls[0]?.body?.cancelReason === '申报错了', calls[0]?.body?.cancelReason);

// ── T7 自定义取消原因透传 ─────────────────────────────
console.log('\n=== T7 activityLogout 自定义取消原因 ===');
calls = [];
r = await startTask({
  taskId: 'activityLogout',
  getClient: () => makeClient(),
  items: itemsOf('enrollId', [9003]),
  options: { cancelReason: '价格不合适' },
  dryRun: false,
  confirm: 'CANCEL_ENROLL',
  ...FAST,
});
st = await waitDone();
assertOk('原因透传', calls[0]?.body?.cancelReason === '价格不合适', calls[0]?.body?.cancelReason);

// ── T8 真执行单次上限 ─────────────────────────────────
console.log('\n=== T8 真执行上限（maxReal=500）===');
const many = itemsOf('enrollId', Array.from({ length: 501 }, (_, i) => 10000 + i));
r = await startTask({
  taskId: 'activityLogout',
  getClient: () => makeClient(),
  items: many,
  options: {},
  dryRun: false,
  confirm: 'CANCEL_ENROLL',
  ...FAST,
});
assertOk('501 项被拒绝', r.started === false, r.reason);
assertOk('演练不受上限约束（501 项可演练）', (await startTask({
  taskId: 'activityLogout',
  getClient: () => makeClient(),
  items: many,
  options: {},
  dryRun: true,
  batchSize: 200,
  delayMs: 1,
  batchPauseMs: 1,
})).started === true);
st = await waitDone(60000);
assertOk('演练 501 项计数自洽', st.ok + st.skipped + st.failed === st.done && st.done === 501, `done=${st.done}`);

// ── T9 关闭Jit：演练隔离 ──────────────────────────
console.log('\n=== T9 closeJit 演练：绝不能发请求 ===');
calls = [];
r = await startTask({
  taskId: 'closeJit',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [77001, 77002]),
  options: {},
  dryRun: true,
  ...FAST,
});
assertOk('启动成功且为演练', r.started === true && r.dryRun === true);
st = await waitDone();
assertOk('请求数 = 0', calls.length === 0, `实际 ${calls.length}`);
assertOk('2 项成功', st.ok === 2 && st.done === 2);

// ── T10 关闭Jit 真执行：路径与请求体 ────────────────
console.log('\n=== T10 closeJit 真执行：路径与请求体 ===');
calls = [];
r = await startTask({
  taskId: 'closeJit',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [77001]),
  options: {},
  dryRun: false,
  confirm: 'CLOSE_JIT',
  ...FAST,
});
assertOk('启动成功', r.started === true, r.reason);
st = await waitDone();
assertOk('发 1 次请求', calls.length === 1);
assertOk('路径 = /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit', calls[0]?.path === '/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit', calls[0]?.path);
assertOk('body 只有 productSkcIdList 且为单元素数组', Array.isArray(calls[0]?.body?.productSkcIdList) && calls[0].body.productSkcIdList.length === 1 && calls[0].body.productSkcIdList[0] === 77001);
assertOk('计数自洽', st.ok + st.skipped + st.failed === st.done);

// ── T11 关闭Jit 缺 confirm 必须拒绝 ──────────────────
console.log('\n=== T11 closeJit 真执行：缺 confirm 必须拒绝 ===');
calls = [];
r = await startTask({
  taskId: 'closeJit',
  getClient: () => makeClient(),
  items: itemsOf('productSkcId', [77001]),
  options: {},
  dryRun: false,
  ...FAST,
});
assertOk('拒绝启动', r.started === false, r.reason);
assertOk('未发出任何请求', calls.length === 0);


// ── T11b 关闭Jit 的「顺带改价」（calcPrice 复刻 + 防御式跳过）──
console.log('\n=== T11b 关闭Jit + 顺带改价 ===');
// 单元：竞品 calcPrice 两种算法
assertOk('calcPrice type1 按百分比：1000 分 × 90% = 900', closeCalcPrice(1, 90, 1000) === 900, String(closeCalcPrice(1, 90, 1000)));
assertOk('calcPrice type2 按固定金额：1000 分 − 2 元 = 800', closeCalcPrice(2, 2, 1000) === 800, String(closeCalcPrice(2, 2, 1000)));
let threw = false;
try { closeCalcPrice(9, 1, 1000); } catch { threw = true; }
assertOk('calcPrice 未知类型抛错', threw);
// 单元：SKU 列表构造（过滤 forbid + 缺原价）
assertOk('buildSkuAdjustList 过滤 forbid 与缺原价',
  JSON.stringify(buildSkuAdjustList({ row: { productSkuSummaries: [
    { productSkuId: 1, originSupplyPrice: 1000, currencyType: 'CNY' },
    { productSkuId: 2, originSupplyPrice: 0 },
    { productSkuId: 3, originSupplyPrice: 500, forbid: true },
  ] }, changeType: 1, changeValue: 90 })) === JSON.stringify([
    { targetPriceCurrency: 'CNY', oldPriceCurrency: 'CNY', oldSupplyPrice: 1000, skuId: 1, targetSupplyPrice: 900, syncPurchasePrice: 1 },
  ]));

const jitRow = { productId: 88001, productSkcId: 880011, supplierId: 77,
  productSkuSummaries: [{ productSkuId: 1111, originSupplyPrice: 1000, currencyType: 'CNY' }] };
const jitCloseClient = (rows) => ({
  async skcPage({ productIds }) { calls.push({ path: 'skcPage', body: { productIds } }); return { pageItems: rows }; },
  async globalReq(path, body, opts) { calls.push({ path, body, method: opts?.method ?? 'POST' }); return { success: true }; },
});
const CLOSE_PATH = '/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit';
const ADJUST_PATH = '/api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice';

// 演练：两段精确报文、零写
calls = [];
r = await startTask({ taskId: 'closeJit', getClient: () => jitCloseClient([jitRow]), items: itemsOf('productSkcId', [880011]),
  options: { closeJit: true, changePrice: true, changeType: 1, changeValue: 90 }, dryRun: true, ...FAST });
await waitDone();
const jitDry = listTaskLog({ batchId: r.batchId, limit: 50 })[0]?.message ?? '';
assertOk('关JIT 演练含 doCloseJit 报文', jitDry.includes(CLOSE_PATH) && jitDry.includes('"productSkcIdList":[880011]'), jitDry.slice(0, 80));
assertOk('关JIT 演练含改价报文（targetSupplyPrice=900）', jitDry.includes(ADJUST_PATH) && jitDry.includes('"targetSupplyPrice":900') && jitDry.includes('"operateSource":30'), jitDry.slice(-170));
assertOk('关JIT 改价演练零写', !calls.some((c) => c.path.startsWith('/')));

// 真执行：两个接口都发
calls = [];
r = await startTask({ taskId: 'closeJit', getClient: () => jitCloseClient([jitRow]), items: itemsOf('productSkcId', [880011]),
  options: { closeJit: true, changePrice: true, changeType: 2, changeValue: 2 }, dryRun: false, confirm: 'CLOSE_JIT', ...FAST });
st = await waitDone();
const adj = calls.find((c) => c.path === ADJUST_PATH);
assertOk('真执行发 doCloseJit + batchAdjust', !!calls.find((c) => c.path === CLOSE_PATH) && !!adj, calls.map((c) => c.path).join(','));
assertOk('改价 body={adjustReason:1,operateSource:30,adjustItems:[{skuAdjustList:[{...}]}]}',
  adj?.body?.adjustReason === 1 && adj?.body?.operateSource === 30
  && JSON.stringify(adj?.body?.adjustItems?.[0]?.skuAdjustList) === JSON.stringify([{
    targetPriceCurrency: 'CNY', oldPriceCurrency: 'CNY', oldSupplyPrice: 1000, skuId: 1111, targetSupplyPrice: 800, syncPurchasePrice: 1 }]),
  JSON.stringify(adj?.body?.adjustItems?.[0]?.skuAdjustList));
assertOk('item 带 productId/supplierId', adj?.body?.adjustItems?.[0]?.productId === 88001 && adj?.body?.adjustItems?.[0]?.supplierId === 77);

// 防御：拿不到 originSupplyPrice → 只关 JIT、不写价格、仍算成功
calls = [];
r = await startTask({ taskId: 'closeJit', getClient: () => jitCloseClient([{ productId: 88001, productSkcId: 880011, productSkuSummaries: [{ productSkuId: 1 }] }]),
  items: itemsOf('productSkcId', [880011]), options: { closeJit: true, changePrice: true, changeType: 1, changeValue: 90 }, dryRun: false, confirm: 'CLOSE_JIT', ...FAST });
st = await waitDone();
assertOk('缺原价 → 不写价格但关闭 JIT 成功', !calls.some((c) => c.path === ADJUST_PATH) && !!calls.find((c) => c.path === CLOSE_PATH) && st.ok === 1, `ok=${st.ok}`);

// 两个动作都关 → 跳过
calls = [];
r = await startTask({ taskId: 'closeJit', getClient: () => makeClient(), items: itemsOf('productSkcId', [880011]),
  options: { closeJit: false, changePrice: false }, dryRun: false, confirm: 'CLOSE_JIT', ...FAST });
st = await waitDone();
assertOk('两动作都关 → 跳过且零请求', st.skipped === 1 && calls.length === 0);

// ── T12 开通JIT：双字段元素形状 + 演练隔离 ───────────
console.log('\n=== T12 openJit 演练与真执行 ===');
const jitItems = [[88001, 880011], [88002, 880021]].map(([p, s]) => ({
  key: String(p), label: `${p} ${s}`, payload: { productId: p, productSkcId: s },
}));
calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => makeClient(), items: jitItems, options: {}, dryRun: true, ...FAST });
st = await waitDone();
assertOk('演练零请求', calls.length === 0 && st.ok === 2);

calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => makeClient(), items: [jitItems[0]], options: {}, dryRun: false, confirm: 'OPEN_JIT', ...FAST });
st = await waitDone();
assertOk('路径 = /visage-agent-seller/product/skc/batchOpenJit', calls[0]?.path === '/visage-agent-seller/product/skc/batchOpenJit', calls[0]?.path);
const el = calls[0]?.body?.productSkcSubSellModeReqList?.[0];
assertOk('元素形状 = {productId, productSkcId}', el && el.productId === 88001 && el.productSkcId === 880011, JSON.stringify(el));
assertOk('只带这两个字段', el && Object.keys(el).sort().join(',') === 'productId,productSkcId', el && Object.keys(el).join(','));

// 缺任一 ID → 跳过（不是失败）
calls = [];
r = await startTask({
  taskId: 'openJit', getClient: () => makeClient(),
  items: [{ key: 'x', label: 'x', payload: { productId: 88003 } }],
  options: {}, dryRun: false, confirm: 'OPEN_JIT', ...FAST,
});
st = await waitDone();
assertOk('缺 productSkcId → 跳过且零请求', st.skipped === 1 && st.failed === 0 && calls.length === 0);

// 服务端返回失败明细 → 记为失败
calls = [];
const failClient = {
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    return { handleProductFailedMsgList: [{ productSkcId: 880011, failMsg: '该SKC不支持JIT' }] };
  },
};
r = await startTask({ taskId: 'openJit', getClient: () => failClient, items: [jitItems[0]], options: {}, dryRun: false, confirm: 'OPEN_JIT', ...FAST });
st = await waitDone();
assertOk('服务端失败明细 → 计为 failed', st.failed === 1 && /不支持JIT/.test(st.failures?.[0]?.message ?? ''), st.failures?.[0]?.message);

// ── T12b 开通JIT 顺带改库存（对齐竞品 tab 的「修改库存数量」）──
console.log('\n=== T12b 开通JIT + 改库存 ===');
const skuRows = [{
  productId: 88001, productSkcId: 880011,
  productSkuSummaries: [
    { productSkuId: 1111, virtualStock: 0 },   // 会被补
    { productSkuId: 1112, virtualStock: 5 },   // 非 0 → 不补
  ],
}];
const jitStockClient = (rows) => ({
  async skcPage({ productIds }) { calls.push({ path: 'skcPage', body: { productIds } }); return { pageItems: rows }; },
  async globalReq(path, body, opts) { calls.push({ path, body, method: opts?.method ?? 'POST' }); return { success: true }; },
});
const STOCK_PATH = '/darwin-mms/api/kiana/foreana/sales/stock/updateMmsProductSalesStock';
const STOCK_PATH_REAL = '/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock';

// 演练：应同时给出「开通」与「库存」两段报文，且零写请求
calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => jitStockClient(skuRows), items: [jitItems[0]], options: { enableJit: true, enableStock: true, stockNum: 999 }, dryRun: true, ...FAST });
await waitDone();
const jitDryMsg = listTaskLog({ batchId: r.batchId, limit: 50 })[0]?.message ?? '';
assertOk('演练含开通报文', jitDryMsg.includes('/visage-agent-seller/product/skc/batchOpenJit'), jitDryMsg.slice(0, 90));
assertOk('演练含库存报文与 diff=999', jitDryMsg.includes(STOCK_PATH_REAL) && jitDryMsg.includes('"virtualStockDiff":999'), jitDryMsg.slice(-160));
assertOk('演练零写请求', !calls.some((c) => c.path.startsWith('/')), calls.map((c) => c.path).join(','));

// 真执行：skcPage 预载 + batchOpenJit + editStock
calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => jitStockClient(skuRows), items: [jitItems[0]], options: { enableJit: true, enableStock: true, stockNum: 999 }, dryRun: false, confirm: 'OPEN_JIT', ...FAST });
st = await waitDone();
const stockCall = calls.find((c) => c.path === STOCK_PATH_REAL);
assertOk('走了库存接口', !!stockCall, calls.map((c) => c.path).join(','));
const dto = stockCall?.body?.skcVirtualStockChangeDTOList?.[0];
assertOk('stockUpdateSource=1 且 productSkcId 正确', dto?.stockUpdateSource === 1 && dto?.productSkcId === 880011, JSON.stringify({ s: dto?.stockUpdateSource, k: dto?.productSkcId }));
assertOk('只补 virtualStock=0 的 SKU（diff=999）', JSON.stringify(dto?.skuVirtualStockChangeList) === JSON.stringify([{ productSkuId: 1111, currentStockAvailable: 0, virtualStockDiff: 999 }]), JSON.stringify(dto?.skuVirtualStockChangeList));
assertOk('预载 SKU 行只查一次（不是每项一次）', calls.filter((c) => c.path === 'skcPage').length === 1);

// 没有虚拟库存为 0 的 SKU → 不发库存请求，但仍算成功
calls = [];
r = await startTask({
  taskId: 'openJit',
  getClient: () => jitStockClient([{ productId: 88001, productSkcId: 880011, productSkuSummaries: [{ productSkuId: 1111, virtualStock: 3 }] }]),
  items: [jitItems[0]], options: { enableJit: true, enableStock: true, stockNum: 999 }, dryRun: false, confirm: 'OPEN_JIT', ...FAST,
});
st = await waitDone();
assertOk('无零库存 SKU → 不发库存请求但仍 ok', !calls.some((c) => c.path === STOCK_PATH_REAL) && st.ok === 1, `ok=${st.ok}`);

// 预载里没有该 SKC → 跳过（不改任何数据）
calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => jitStockClient([]), items: [jitItems[0]], options: { enableJit: true, enableStock: true, stockNum: 999 }, dryRun: false, confirm: 'OPEN_JIT', ...FAST });
st = await waitDone();
assertOk('预载缺该 SKC → 跳过且零写', st.skipped === 1 && !calls.some((c) => c.path.startsWith('/')), `skipped=${st.skipped}`);

// 两个开关都关 → 跳过
calls = [];
r = await startTask({ taskId: 'openJit', getClient: () => makeClient(), items: [jitItems[0]], options: { enableJit: false, enableStock: false }, dryRun: false, confirm: 'OPEN_JIT', ...FAST });
st = await waitDone();
assertOk('两开关都关 → 跳过且零请求', st.skipped === 1 && calls.length === 0);

// ── T13 商品确认 ─────────────────────────────────
console.log('\n=== T13 productConfirm 演练与真执行 ===');
calls = [];
r = await startTask({
  taskId: 'productConfirm', getClient: () => makeClient(),
  items: itemsOf('goodsId', [607685609157643]), options: {}, dryRun: true, ...FAST,
});
st = await waitDone();
assertOk('演练零请求', calls.length === 0 && st.ok === 1);

calls = [];
r = await startTask({
  taskId: 'productConfirm', getClient: () => makeClient(),
  items: itemsOf('goodsId', [607685609157643]), options: {}, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('真执行不需要确认令牌', r?.started === true, JSON.stringify(r));
assertOk('路径 = /bg-brando-mms/goods/batchSupplierConfirm', calls[0]?.path === '/bg-brando-mms/goods/batchSupplierConfirm', calls[0]?.path);
assertOk('元素形状 = {goodsId}', calls[0]?.body?.supplierConfirmReqList?.[0]?.goodsId === 607685609157643, JSON.stringify(calls[0]?.body));

assertOk('getTaskDef 不再要求令牌', getTaskDef('productConfirm')?.confirmToken == null, String(getTaskDef('productConfirm')?.confirmToken));
assertOk('真执行上限仍=500', getTaskDef('productConfirm')?.maxReal === 500);

// 不填 ID：留空 → 只读拉平台待办（supplierTodoTypeList=[6]）后逐项确认
console.log('\n=== T13b productConfirm 空待办自动载入 ===');
const pcTodoClient = (rows) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path === '/api/kiana/mms/robin/searchForChainSupplier') return { total: rows.length, dataList: rows };
    return { ok: true };
  },
});
const pcRows = [
  { productId: 111, productName: '甲', goodsId: 607685609157643 },
  { productId: 222, productName: '乙', goodsId: 606845271954405 },
];

calls = [];
r = await startTask({
  taskId: 'productConfirm', getClient: () => pcTodoClient(pcRows),
  items: [], options: {}, dryRun: false, ...FAST,
});
st = await waitDone();
const pcList = calls.find((c) => c.path === '/api/kiana/mms/robin/searchForChainSupplier');
assertOk('空待办 → 只读查待办列表且类型=6', pcList?.body?.supplierTodoTypeList?.[0] === 6, JSON.stringify(pcList?.body));
assertOk('自动载入 2 项并全部确认', r?.started === true && r?.total === 2 && st.ok === 2, JSON.stringify({ total: r?.total, ok: st.ok }));
assertOk('确认报文用载入到的 goodsId',
  calls.filter((c) => c.path === '/bg-brando-mms/goods/batchSupplierConfirm')
    .map((c) => c.body.supplierConfirmReqList[0].goodsId).join(',') === '607685609157643,606845271954405',
  calls.filter((c) => c.path.endsWith('batchSupplierConfirm')).map((c) => JSON.stringify(c.body)).join(' '));

calls = [];
r = await startTask({
  taskId: 'productConfirm', getClient: () => pcTodoClient([]),
  items: [], options: {}, dryRun: true, ...FAST,
});
// 断的是「不启动」，不锁死具体措辞：任务措辞改成任务中立（本地目录型任务也说「平台没有待办」不准确）
assertOk('平台无待办 → 不启动（不伪装成空跑）', r?.started === false && /没有可处理项|没有待办/.test(r?.reason ?? ''), r?.reason);
assertOk('平台无待办 → 零写请求', calls.every((c) => c.path === '/api/kiana/mms/robin/searchForChainSupplier'));

// ── T14 批量清关属性：无待办→跳过 / 确认 / 拒绝 ───────
console.log('\n=== T14 propertyConfirm ===');
const todoRow = {
  productId: 555000111,
  propAdjustType: 'material',
  productProperties: [
    { templatePid: 100, pid: 2, refPid: 20, propName: '材料', propValue: '涤纶' },
    { templatePid: 100, pid: 3, refPid: 30, propName: '风格', propValue: '当代' },
  ],
  productPropertyReplaceInfo: {
    replacedPropertyPairs: [
      { beforeProperty: { templatePid: 100, pid: 2, refPid: 20, propValue: '涤纶' }, afterProperty: { templatePid: 100, pid: 2, refPid: 20, propValue: '棉' } },
    ],
  },
};
const propClient = (rows) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/pageQuery')) return { total: rows.length, pageItems: rows };
    return { success: true, goodsCommitId: 'GC-1' };
  },
});
/** 分页感知：pages[i] = 第 i+1 页 */
const propPaged = (pages) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/pageQuery')) return { pageItems: pages[(body?.page ?? 1) - 1] ?? [] };
    return { success: true, goodsCommitId: 'GC-1' };
  },
});

// 无待办 → 跳过（只读查询仍会发一次，但绝不能发写请求）
calls = [];
r = await startTask({ taskId: 'propertyConfirm', getClient: () => propClient([]), items: itemsOf('productId', [999]), options: { mode: 'confirm' }, dryRun: false, confirm: 'PROPERTY_CONFIRM', ...FAST });
st = await waitDone();
assertOk('无待办 → 跳过', st.skipped === 1 && st.failed === 0, `skipped=${st.skipped} failed=${st.failed}`);
assertOk('未发写请求', calls.every((c) => c.path.endsWith('/pageQuery')), calls.map((c) => c.path).join(','));

// 确认：只读查询 + property/edit
calls = [];
r = await startTask({ taskId: 'propertyConfirm', getClient: () => propClient([todoRow]), items: itemsOf('productId', [555000111]), options: { mode: 'confirm' }, dryRun: false, confirm: 'PROPERTY_CONFIRM', ...FAST });
st = await waitDone();
const edit = calls.find((c) => c.path === '/visage-agent-seller/product/property/edit');
assertOk('走了 /product/property/edit', !!edit, calls.map((c) => c.path).join(','));
assertOk('editScene=3', edit?.body?.editScene === 3);
assertOk('propAdjustTypes=[material]', JSON.stringify(edit?.body?.propAdjustTypes) === JSON.stringify(['material']));
assertOk('propAdjustTypeToRefPidMap 含 refPid 20', JSON.stringify(edit?.body?.propAdjustTypeToRefPidMap) === JSON.stringify({ material: [20] }), JSON.stringify(edit?.body?.propAdjustTypeToRefPidMap));
const mat = edit?.body?.productProperties?.find((p) => p.refPid === 20);
assertOk('材料已替换为 afterProperty（棉）', mat?.propValue === '棉', JSON.stringify(mat));
const style = edit?.body?.productProperties?.find((p) => p.refPid === 30);
assertOk('未涉及的属性原样保留', style?.propValue === '当代');

// 拒绝：走 reject 而不是 edit
calls = [];
r = await startTask({ taskId: 'propertyConfirm', getClient: () => propClient([todoRow]), items: itemsOf('productId', [555000111]), options: { mode: 'reject' }, dryRun: false, confirm: 'PROPERTY_CONFIRM', ...FAST });
st = await waitDone();
const rej = calls.find((c) => c.path.endsWith('/reject'));
assertOk('拒绝走 /prop/adjust/task/reject', !!rej);
assertOk('reject body={productId,propAdjustType}', rej?.body?.productId === 555000111 && rej?.body?.propAdjustType === 'material', JSON.stringify(rej?.body));
assertOk('拒绝时未调 edit', !calls.some((c) => c.path.endsWith('/product/property/edit')));

// T14b 清关属性：分页不漏项 + 不做 O(N) 查询
console.log('\n--- T14b 清空属性分页 ---');
const propFiller = (n, from) => Array.from({ length: n }, (_, i) => ({ productId: from + i, propAdjustType: null }));
const propTargetPage2 = { ...todoRow, productId: 888000222 };
calls = [];
r = await startTask({
  taskId: 'propertyConfirm', getClient: () => propPaged([propFiller(100, 1), [propTargetPage2]]),
  items: [...itemsOf('productId', [1]), ...itemsOf('productId', [888000222])],
  options: { mode: 'confirm' }, dryRun: true, ...FAST,
});
st = await waitDone();
const propQueries = calls.filter((c) => c.path.endsWith('/pageQuery')).length;
assertOk('清关属性分页拉全（2 页）且只预载一次', propQueries === 2, `实际 ${propQueries}`);
assertOk('第 2 页的待办没被误判跳过', st.done === 2, `done=${st.done}`);

// 演练：零写请求
calls = [];
r = await startTask({ taskId: 'propertyConfirm', getClient: () => propClient([todoRow]), items: itemsOf('productId', [555000111]), options: { mode: 'confirm' }, dryRun: true, ...FAST });
st = await waitDone();
assertOk('演练零写请求', !calls.some((c) => c.path.endsWith('/product/property/edit')) && st.ok === 1);

// ── T15 批量报活动：元素形状 / 模式分支 / 必填护栏 ────
console.log('\n=== T15 activityEnroll ===');
const enrollOpts = { activityType: 77, activityThematicId: 'TH-9', activityStock: 50, sessionIds: '1,2', mode: 'normal' };
const enrollItems = [{ key: '9001', label: '9001 111,222', payload: { productId: 9001, skcList: '111,222' } }];

// 必填缺失 → 跳过且零请求
calls = [];
r = await startTask({ taskId: 'activityEnroll', getClient: () => makeClient(), items: enrollItems, options: { activityType: 77, mode: 'normal' }, dryRun: false, confirm: 'ENROLL_ACTIVITY', ...FAST });
st = await waitDone();
assertOk('缺 activityStock → 跳过且零请求', st.skipped === 1 && calls.length === 0);

// 演练 → 零请求
calls = [];
r = await startTask({ taskId: 'activityEnroll', getClient: () => makeClient(), items: enrollItems, options: enrollOpts, dryRun: true, ...FAST });
st = await waitDone();
assertOk('演练零请求', calls.length === 0 && st.ok === 1);

// 真执行（normal）
calls = [];
r = await startTask({ taskId: 'activityEnroll', getClient: () => makeClient(), items: enrollItems, options: enrollOpts, dryRun: false, confirm: 'ENROLL_ACTIVITY', ...FAST });
st = await waitDone();
assertOk('路径 = /api/kiana/gamblers/marketing/enroll/submit', calls[0]?.path === '/api/kiana/gamblers/marketing/enroll/submit', calls[0]?.path);
assertOk('body.activityType=77', calls[0]?.body?.activityType === 77);
assertOk('body.activityThematicId=TH-9', calls[0]?.body?.activityThematicId === 'TH-9');
const e1 = calls[0]?.body?.productList?.[0];
assertOk('元素含 productId/activityStock/privilegeType/sessionIds', e1?.productId === 9001 && e1?.activityStock === 50 && e1?.activityEnrollPrivilegeType === 0 && JSON.stringify(e1?.sessionIds) === '[1,2]', JSON.stringify(e1));
assertOk('normal 模式用 skcList 数组', JSON.stringify(e1?.skcList) === '[111,222]' && !e1?.siteInfoList, JSON.stringify(e1));

// 真执行（semi）→ 换端点 + siteInfoList
calls = [];
r = await startTask({ taskId: 'activityEnroll', getClient: () => makeClient(), items: enrollItems, options: { ...enrollOpts, mode: 'semi', siteId: 9 }, dryRun: false, confirm: 'ENROLL_ACTIVITY', ...FAST });
st = await waitDone();
assertOk('semi 走 /enroll/semi/submit', calls[0]?.path === '/api/kiana/gamblers/marketing/enroll/semi/submit', calls[0]?.path);
const e2 = calls[0]?.body?.productList?.[0];
assertOk('semi 元素用 siteInfoList=[{siteId,skcList}]', JSON.stringify(e2?.siteInfoList) === JSON.stringify([{ siteId: 9, skcList: [111, 222] }]), JSON.stringify(e2?.siteInfoList));
assertOk('semi 不带 skcList', !e2?.skcList);

// semi 缺 siteId → 跳过
calls = [];
r = await startTask({ taskId: 'activityEnroll', getClient: () => makeClient(), items: enrollItems, options: { ...enrollOpts, mode: 'semi' }, dryRun: false, confirm: 'ENROLL_ACTIVITY', ...FAST });
st = await waitDone();
assertOk('semi 缺 siteId → 跳过且零请求', st.skipped === 1 && calls.length === 0);

// 服务端 failList → 记为失败
calls = [];
const enrollFailClient = { async globalReq(path, body, opts) { calls.push({ path, body }); return { failList: [{ productId: 9001, failMsg: '不在活动范围' }] }; } };
r = await startTask({ taskId: 'activityEnroll', getClient: () => enrollFailClient, items: enrollItems, options: enrollOpts, dryRun: false, confirm: 'ENROLL_ACTIVITY', ...FAST });
st = await waitDone();
assertOk('failList → failed 且带原因', st.failed === 1 && /不在活动范围/.test(st.failures?.[0]?.message ?? ''), st.failures?.[0]?.message);

// ── T16 核价 / 拒绝调价 ───────────────────────────
console.log('\n=== T16 核价 + 拒绝调价 ===');
const priceRow = {
  priceOrderId: 261024761524453,
  status: 2,
  supplyPrice: 1750,                 // 分
  productSkuList: [
    { skuId: 568018194973, priceReviewStatus: 2, supplierPrice: '¥17.50' },
    { skuId: 568018194974, priceReviewStatus: 2, supplierPrice: '¥17.50' },
  ],
};
const priceClient = (rows) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/searchForChainSupplier')) return { total: rows.length, dataList: rows };
    return { success: true };
  },
});
/** 分页感知的桩：pages[i] = 第 i+1 页的行 */
const pricePaged = (pages) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/searchForChainSupplier')) return { dataList: pages[(body?.pageNum ?? 1) - 1] ?? [] };
    return { success: true };
  },
});
const priceItems = itemsOf('priceOrderId', [261024761524453]);

// 查不到单 → 跳过
calls = [];
r = await startTask({ taskId: 'nuclearPrice', getClient: () => priceClient([]), items: priceItems, options: { supplierResult: 1, mode: 'normal' }, dryRun: false, confirm: 'SUBMIT_PRICE', ...FAST });
st = await waitDone();
assertOk('查不到单 → 跳过且无写请求', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/bargain-no-bom')), calls.map((c) => c.path).join(','));

// 接受平台价（normal）
calls = [];
r = await startTask({ taskId: 'nuclearPrice', getClient: () => priceClient([priceRow]), items: priceItems, options: { supplierResult: 1, mode: 'normal' }, dryRun: false, confirm: 'SUBMIT_PRICE', ...FAST });
st = await waitDone();
const sub = calls.find((c) => c.path === '/api/kiana/mms/magneto/price/bargain-no-bom');
assertOk('接受走 /price/bargain-no-bom', !!sub, calls.map((c) => c.path).join(','));
assertOk('supplierResult=1', sub?.body?.supplierResult === 1);
assertOk('priceOrderId 正确', sub?.body?.priceOrderId === 261024761524453);
assertOk('接受时 price=平台 supplyPrice(1750 分，不再 ×100)', sub?.body?.items?.every((x) => x.price === 1750), JSON.stringify(sub?.body?.items));
assertOk('items 含两个 SKU', JSON.stringify(sub?.body?.items?.map((x) => x.productSkuId)) === JSON.stringify([568018194973, 568018194974]));

// 降价（semi）→ 换接口 + 元×100
calls = [];
r = await startTask({ taskId: 'nuclearPrice', getClient: () => priceClient([priceRow]), items: priceItems, options: { supplierResult: 2, priceYuan: 15.5, mode: 'semi' }, dryRun: false, confirm: 'SUBMIT_PRICE', ...FAST });
st = await waitDone();
const subSemi = calls.find((c) => c.path === '/api/kiana/magnus/mms/price/bargain-no-bom/batch');
assertOk('semi 走 /bargain-no-bom/batch 且包 itemRequests', !!subSemi && Array.isArray(subSemi.body?.itemRequests), calls.map((c) => c.path).join(','));
assertOk('降价 15.5 元 → 1550 分', subSemi?.body?.itemRequests?.[0]?.items?.every((x) => x.price === 1550), JSON.stringify(subSemi?.body?.itemRequests?.[0]?.items));

// 降价但没填报价 → 跳过
calls = [];
r = await startTask({ taskId: 'nuclearPrice', getClient: () => priceClient([priceRow]), items: priceItems, options: { supplierResult: 2, mode: 'normal' }, dryRun: false, confirm: 'SUBMIT_PRICE', ...FAST });
st = await waitDone();
assertOk('降价缺报价 → 跳过且零写请求', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/bargain-no-bom')));

// 演练零写
calls = [];
r = await startTask({ taskId: 'nuclearPrice', getClient: () => priceClient([priceRow]), items: priceItems, options: { supplierResult: 1, mode: 'normal' }, dryRun: true, ...FAST });
st = await waitDone();
assertOk('核价演练零写请求', !calls.some((c) => c.path.endsWith('/bargain-no-bom')) && st.ok === 1);

// 拒绝调价（正确 api：priceAdjust 的 page-query 列表 + batch/adjust 写）
console.log('\n=== T16c 拒绝调价（adjustId + reason）===');
const adjustRow = { adjustId: 777000111, productId: 1, priceOrderId: 2 };
const adjustClient = (rows) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path === '/api/kiana/mms/magneto/price-adjust/page-query') return { list: rows };
    return { success: true };
  },
});
const adjustItems = itemsOf('adjustId', [777000111]);
const ADJ_LIST = '/api/kiana/mms/magneto/price-adjust/page-query';
const ADJ_WRITE = '/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust';

calls = [];
r = await startTask({ taskId: 'productPriceAdjust', getClient: () => adjustClient([adjustRow]), items: adjustItems, options: {}, dryRun: true, ...FAST });
await waitDone();
const adjustDry = listTaskLog({ batchId: r.batchId, limit: 50 })[0]?.message ?? '';
assertOk('用 price-adjust/page-query 预载', calls.some((c) => c.path === ADJ_LIST), calls.map((c) => c.path).join(','));
assertOk('演练含精确报文（result:2 + reason 无利润）', adjustDry.includes(ADJ_WRITE) && adjustDry.includes('"result":2') && adjustDry.includes('"reason":"无利润"'), adjustDry.slice(-150));
assertOk('演练零写', !calls.some((c) => c.path === ADJ_WRITE));

calls = [];
r = await startTask({ taskId: 'productPriceAdjust', getClient: () => adjustClient([adjustRow]), items: adjustItems, options: {}, dryRun: false, confirm: 'REJECT_PRICE', ...FAST });
st = await waitDone();
const rejCall = calls.find((c) => c.path === ADJ_WRITE);
assertOk('走 /price-adjust/batch/adjust（不是 price-review-order）', !!rejCall && !calls.some((c) => c.path.includes('price-review-order')), calls.map((c) => c.path).join(','));
assertOk('body={adjustList:[{adjustId,result:2,reason}]}', JSON.stringify(rejCall?.body) === JSON.stringify({ adjustList: [{ adjustId: 777000111, result: 2, reason: '无利润' }] }), JSON.stringify(rejCall?.body));
assertOk('一条待办只预载一次列表', calls.filter((c) => c.path === ADJ_LIST).length === 1);

calls = [];
r = await startTask({ taskId: 'productPriceAdjust', getClient: () => adjustClient([]), items: adjustItems, options: {}, dryRun: false, confirm: 'REJECT_PRICE', ...FAST });
st = await waitDone();
assertOk('不在调价待办 → 跳过且零写', st.skipped === 1 && !calls.some((c) => c.path === ADJ_WRITE), `skipped=${st.skipped}`);

// T16b 分页漏项修复：目标单在第 2 页（旧实现只读第 1 页 → 会被误判「未找到」跳过）
console.log('\n=== T16b 价格任务：分页不漏项 + 不做 O(N) 查询 ===');
const filler = (n, from) => Array.from({ length: n }, (_, i) => ({ priceOrderId: from + i, supplyPrice: 100, productSkuList: [{ skuId: 1 }] }));
const page2Row = { ...priceRow, priceOrderId: 999999999999 };
const targetItems = [
  ...itemsOf('priceOrderId', [1, 2, 3]),          // 第 1 页里的（填充单）
  ...itemsOf('priceOrderId', [999999999999]),     // 第 2 页里的
];
calls = [];
r = await startTask({
  taskId: 'nuclearPrice', getClient: () => pricePaged([filler(100, 1), [page2Row]]),
  items: targetItems, options: { supplierResult: 1, mode: 'normal' },
  dryRun: true, ...FAST,
});
st = await waitDone();
const listQueries = calls.filter((c) => c.path.endsWith('/searchForChainSupplier')).length;
assertOk('分页拉全（2 页）', listQueries === 2, `实际 ${listQueries}`);
assertOk('4 项共用一次预载（不是每项查一次）', listQueries === 2 && st.done === 4, `queries=${listQueries} done=${st.done}`);
assertOk('第 2 页的单没被误判跳过', st.skipped === 0 && st.ok === 4, `ok=${st.ok} skipped=${st.skipped}`);
assertOk('预处理失败不会当成「全部跳过」', calls.filter((c) => c.path.endsWith('/searchForChainSupplier')).length > 0);

// 预处理阶段报错 → 任务应为 error 而不是静默跳过
calls = [];
r = await startTask({
  taskId: 'nuclearPrice',
  getClient: () => ({ async globalReq() { throw new Error('拉待核价列表失败'); } }),
  items: targetItems, options: { supplierResult: 1, mode: 'normal' }, dryRun: true, ...FAST,
});
st = await waitDone();
assertOk('预载失败 → 任务 error（不静默跳过）', st.status === 'error' && /预处理失败/.test(st.error ?? ''), `${st.status} / ${st.error}`);

// ── T17 违规下架申诉（chat 流程）─────────────────
console.log('\n=== T17 appealProductRemoved ===');
const appealClient = (info) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.includes('queryProductSkcBasicInfo')) return { result: info };
    if (path.endsWith('/sendMessage')) return { success: true, result: { msgId: 'M-1' } };
    if (path.endsWith('/queryMessage')) return { result: { messageList: [{ parentMsgId: 'M-1', content: '已为您恢复销售' }] } };
    return { success: true };
  },
});
const appealItems = itemsOf('skcId', [568018194973]);
const infoOk = { productName: '测试商品', productPicture: 'https://img/x.jpg' };

// 查不到商品 → 跳过
calls = [];
r = await startTask({ taskId: 'appealProductRemoved', getClient: () => appealClient({}), items: appealItems, options: {}, dryRun: false, confirm: 'APPEAL_REMOVED', ...FAST });
st = await waitDone();
assertOk('查不到商品 → 跳过且无写请求', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/sendMessage')));

// 演练：只读查信息，不发消息
calls = [];
r = await startTask({ taskId: 'appealProductRemoved', getClient: () => appealClient(infoOk), items: appealItems, options: {}, dryRun: true, ...FAST });
st = await waitDone();
assertOk('演练：只读查信息且不发消息', calls.some((c) => c.path.includes('queryProductSkcBasicInfo')) && !calls.some((c) => c.path.endsWith('/sendMessage')) && st.ok === 1);

// 真执行：sendMessage body 与内容体
calls = [];
r = await startTask({ taskId: 'appealProductRemoved', getClient: () => appealClient(infoOk), items: appealItems, options: { pollTimes: 1, pollIntervalMs: 500 }, dryRun: false, confirm: 'APPEAL_REMOVED', batchSize: 1, delayMs: 5, batchPauseMs: 10 });
st = await waitDone();
const send = calls.find((c) => c.path.endsWith('/sendMessage'));
assertOk('发了 sendMessage', !!send, calls.map((c) => c.path).join(','));
assertOk('contentType = 7', send?.body?.contentType === 7, String(send?.body?.contentType));
let parsed = null;
try { parsed = JSON.parse(send?.body?.content ?? '{}'); } catch {}
assertOk('内容是 JSON 且含 name/img/dataType/dataId/toolId', parsed?.name === '测试商品' && parsed?.img === 'https://img/x.jpg' && parsed?.dataType === 1 && parsed?.dataId === '568018194973' && typeof parsed?.toolId === 'number', JSON.stringify(parsed));
const qmsg = calls.find((c) => c.path.endsWith('/queryMessage'));
assertOk('轮询 queryMessage 带 msgId/direction/limit', qmsg?.body?.msgId === 'M-1' && qmsg?.body?.direction === 2 && qmsg?.body?.limit === 20, JSON.stringify(qmsg?.body));
assertOk('收到回复→ok', st.ok === 1 && st.failed === 0, `ok=${st.ok} failed=${st.failed}`);

// 默认不轮询（pollTimes=0）→ 不应有 queryMessage；旧默认 5 次会把总耗时拉成 5×3s×项数
calls = [];
r = await startTask({ taskId: 'appealProductRemoved', getClient: () => appealClient(infoOk), items: appealItems, options: {}, dryRun: false, confirm: 'APPEAL_REMOVED', ...FAST });
st = await waitDone();
assertOk('默认不轮询（无 queryMessage）', !calls.some((c) => c.path.endsWith('/queryMessage')) && st.ok === 1, calls.map((c) => c.path.split('/').pop()).join(','));

// ── T18 合规任务（只读链 + 模板透传）─────────────
console.log('\n=== T18 compliance ===');
const compRow = {
  cat_id: 12807, spu_id: 555000111, goods_id: 607685609157643,
  wait_task_dtolist: [
    { task_type: 'material', task_id: 991, status: 3 },
    { task_type: 'origin', task_id: 992, status: 7 },
  ],
};
const compDetail = {
  template_list: [
    { task_type: 'material', properties: [{ pid: 2 }] },
    { task_type: 'origin' },
    { task_type: 'other' },
  ],
};
const compClient = (row, detail) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/page_query')) return { data: row ? [row] : [] };
    if (path.endsWith('/query_detail')) return detail;
    return { success: true, result: {} };
  },
});
const compItems = itemsOf('spuId', [555000111]);

// 查不到行 → 跳过
calls = [];
r = await startTask({ taskId: 'compliance', getClient: () => compClient(null, compDetail), items: compItems, options: {}, dryRun: false, confirm: 'COMPLIANCE', ...FAST });
st = await waitDone();
assertOk('查不到行 → 跳过且无写请求', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/edit_compliance')), calls.map((c) => c.path).join(','));

// 没有待办 → 跳过（不应再查详情）
calls = [];
r = await startTask({ taskId: 'compliance', getClient: () => compClient({ ...compRow, wait_task_dtolist: [] }, compDetail), items: compItems, options: {}, dryRun: false, confirm: 'COMPLIANCE', ...FAST });
st = await waitDone();
assertOk('无待办 → 跳过且不查详情', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/query_detail')), calls.map((c) => c.path).join(','));

// 演练：只读两步，不写
calls = [];
r = await startTask({ taskId: 'compliance', getClient: () => compClient(compRow, compDetail), items: compItems, options: {}, dryRun: true, ...FAST });
st = await waitDone();
assertOk('演练：走了 page_query+query_detail 且无写', calls.some((c) => c.path.endsWith('/page_query')) && calls.some((c) => c.path.endsWith('/query_detail')) && !calls.some((c) => c.path.endsWith('/edit_compliance')) && st.ok === 1);

// 真执行：校验 edit_compliance 的 body
calls = [];
r = await startTask({ taskId: 'compliance', getClient: () => compClient(compRow, compDetail), items: compItems, options: {}, dryRun: false, confirm: 'COMPLIANCE', ...FAST });
st = await waitDone();
const edit2 = calls.find((c) => c.path.endsWith('/edit_compliance'));
assertOk('走 /compliance_property/edit_compliance', !!edit2, calls.map((c) => c.path).join(','));
assertOk('body.cat_id / spu_id / goods_id 正确', edit2?.body?.cat_id === 12807 && edit2?.body?.spu_id === 555000111 && edit2?.body?.goods_id === 607685609157643);
assertOk('group_sku_by_same_info=true', edit2?.body?.group_sku_by_same_info === true);
const tpls = edit2?.body?.template_edit_request_list;
assertOk('模板数与详情一致 (3)', Array.isArray(tpls) && tpls.length === 3, String(tpls?.length));
assertOk('task_id/task_status 已回填', tpls?.[0]?.task_id === 991 && tpls?.[0]?.task_status === 3 && tpls?.[1]?.task_id === 992 && tpls?.[1]?.task_status === 7, JSON.stringify(tpls?.slice(0, 2)));
assertOk('未被 wait_task_dtolist 覆盖的模板保持原样', tpls?.[2]?.task_id === undefined);

// ── T19 演练必须给出「精确报文」而不是一句计划文案 ──
console.log('\n=== T19 演练输出精确报文 ===');
const lastLog = (batchId) => listTaskLog({ batchId, limit: 50 });

calls = [];
r = await startTask({
  taskId: 'editExpectDelivery', getClient: () => makeClient(),
  items: itemsOf('productSkcId', [111]), options: { area: 1 }, dryRun: true, ...FAST,
});
await waitDone();
let msg = lastLog(r.batchId)[0]?.message ?? '';
assertOk('编辑期望到货演练含接口路径', msg.includes('/mms/turbo/supplier/pick/out/config/editExpectReceiveArea'), msg.slice(0, 120));
assertOk('含可逐字校对的 JSON 报文', msg.includes('"exceptReceiveAreaConfigType":1') && msg.includes('"productSkcIdList":[111]'), msg.slice(0, 160));
assertOk('演练仍零请求', calls.length === 0);

calls = [];
r = await startTask({
  taskId: 'closeJit', getClient: () => makeClient(),
  items: itemsOf('productSkcId', [77001]), options: {}, dryRun: true, ...FAST,
});
await waitDone();
msg = lastLog(r.batchId)[0]?.message ?? '';
assertOk('关闭Jit 演练含路径与报文', msg.includes('/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit') && msg.includes('"productSkcIdList":[77001]'), msg.slice(0, 160));

calls = [];
r = await startTask({
  taskId: 'activityEnroll', getClient: () => makeClient(),
  items: [{ key: '9001', label: '9001 111', payload: { productId: 9001, skcList: '111' } }],
  options: enrollOpts, dryRun: true, ...FAST,
});
await waitDone();
msg = lastLog(r.batchId)[0]?.message ?? '';
assertOk('报活动演练含路径与 productList', msg.includes('/api/kiana/gamblers/marketing/enroll/submit') && msg.includes('"activityType":77') && msg.includes('"productList"'), msg.slice(0, 200));
assertOk('演练仍零请求', calls.length === 0);

// ── T20 「载入待办 / 载入全部」候选通道（不必手输 ID）──
console.log('\n=== T20 候选通道 ===');
const candJitRows = [
  { productId: 101, productSkcId: 1011, productName: 'A' },
  { productId: 102, productSkcId: 1022, productName: 'B' },
  { productId: 0, productSkcId: 0 },
];
const candClient = (rows) => ({ async skcPage() { return { pageItems: rows }; } });
const openDef = getTaskDef('openJit');
const closeDef = getTaskDef('closeJit');
const openCands = await openDef.listCandidates({ client: candClient(candJitRows), limit: 10 });
assertOk('开通JIT 候选给出「一行两 ID」的 line', openCands.length === 2 && openCands[0].line === '101 1011', JSON.stringify(openCands[0]));
assertOk('脏数据（无 productId/skcId）被过滤', openCands.every((c) => !c.line.startsWith('0 ')), JSON.stringify(openCands.map((c) => c.line)));
const closeCands = await closeDef.listCandidates({ client: candClient(candJitRows), limit: 10 });
assertOk('关闭Jit 是单键任务：key=SKC，line 仍是一行两 ID', closeCands[0]?.key === '1011' && closeCands[0]?.line === '101 1011', JSON.stringify(closeCands[0]));
assertOk('两个任务的候选按钮文案已区分', openDef.candidatesLabel !== closeDef.candidatesLabel, `${openDef.candidatesLabel} / ${closeDef.candidatesLabel}`);
assertOk('hasCandidates 已投影给前端', openDef.hasCandidates !== false && closeDef.hasCandidates !== false);
assertOk('核价/调价/取消报活动 也都有候选通道',
  ['nuclearPrice', 'productPriceAdjust', 'activityLogout'].every((id) => typeof getTaskDef(id)?.listCandidates === 'function'));

// ── T21 订单合规（商品合规 + 实拍图）──
console.log('\n=== T21 订单合规 ===');
const spuRow = {
  spu_id: 555000111, goods_id: 607685609157643,
  sku_info: [{ sku_id: 111 }, { sku_id: 222 }],
  position_detail: [
    { is_same_sku: true, sku_photo_info_list: [{ image_list: ['img-a'] }] },
    { is_same_sku: false, sku_photo_info_list: [{ image_list: ['img-b'] }] },
  ],
};
const lpBody = buildLivePhotoBody({ spu: spuRow });
assertOk('实拍图 body：confirm_type=4 且两个 position', lpBody?.confirm_type === 4 && lpBody.real_picture_info_list.length === 2, JSON.stringify(lpBody).slice(0, 110));
assertOk('position i 的 is_same_sku / image_list 取自 position_detail[i]',
  lpBody.real_picture_info_list[0].is_same_sku === true && lpBody.real_picture_info_list[1].is_same_sku === false
  && lpBody.real_picture_info_list[0].sku_photo_info_list[0].image_list[0] === 'img-a'
  && lpBody.real_picture_info_list[1].sku_photo_info_list[1].image_list[0] === 'img-b',
  JSON.stringify(lpBody.real_picture_info_list.map((x) => [x.position, x.is_same_sku, x.sku_photo_info_list[0].image_list])));
assertOk('缺 sku_info/position_detail → 返回 null（不发请求）', buildLivePhotoBody({ spu: { spu_id: 1, goods_id: 2 } }) === null);

const ocClient = ({ compliance = compRow, detail = compDetail, live = [spuRow] } = {}) => ({
  async globalReq(path, body, opts) {
    calls.push({ path, body, method: opts?.method ?? 'POST' });
    if (path.endsWith('/page_query')) return { data: compliance ? [compliance] : [] };
    if (path.endsWith('/query_detail')) return detail;
    if (path === '/api/flash/real_picture/list') return { data: live };
    return { success: true };
  },
});
const ocItems = itemsOf('productId', [555000111]);

calls = [];
r = await startTask({ taskId: 'orderCompliance', getClient: () => ocClient(), items: ocItems, options: { enableCompliance: true, enableLivePhoto: true }, dryRun: true, ...FAST });
await waitDone();
const ocDry = listTaskLog({ batchId: r.batchId, limit: 50 })[0]?.message ?? '';
assertOk('演练含合规报文', ocDry.includes('/ms/bg-flux-ms/compliance_property/edit_compliance'), ocDry.slice(0, 70));
assertOk('演练含实拍图报文（confirm_type:4 + image_list）', ocDry.includes('/api/flash/real_picture/upload_new') && ocDry.includes('"confirm_type":4') && ocDry.includes('img-a'), ocDry.slice(-150));
assertOk('演练零写请求', !calls.some((c) => c.path.endsWith('/edit_compliance') || c.path === '/api/flash/real_picture/upload_new'));

calls = [];
r = await startTask({ taskId: 'orderCompliance', getClient: () => ocClient(), items: ocItems, options: { enableCompliance: true, enableLivePhoto: true }, dryRun: false, confirm: 'ORDER_COMPLIANCE', ...FAST });
st = await waitDone();
assertOk('真执行同时发 edit_compliance + upload_new',
  !!calls.find((c) => c.path.endsWith('/edit_compliance')) && !!calls.find((c) => c.path === '/api/flash/real_picture/upload_new'),
  calls.map((c) => c.path).join(','));
const lpCall = calls.find((c) => c.path === '/api/flash/real_picture/upload_new');
assertOk('upload_new body 正确', lpCall?.body?.confirm_type === 4 && lpCall?.body?.spu_id === 555000111 && lpCall?.body?.goods_id === 607685609157643, JSON.stringify(lpCall?.body).slice(0, 90));

calls = [];
r = await startTask({ taskId: 'orderCompliance', getClient: () => ocClient(), items: ocItems, options: { enableCompliance: false, enableLivePhoto: true }, dryRun: false, confirm: 'ORDER_COMPLIANCE', ...FAST });
st = await waitDone();
assertOk('只开实拍图 → 不调合规接口', !calls.some((c) => c.path.endsWith('/edit_compliance')) && !!calls.find((c) => c.path === '/api/flash/real_picture/upload_new'));

calls = [];
r = await startTask({ taskId: 'orderCompliance', getClient: () => ocClient({ compliance: null, live: [] }), items: ocItems, options: { enableCompliance: true, enableLivePhoto: true }, dryRun: false, confirm: 'ORDER_COMPLIANCE', ...FAST });
st = await waitDone();
assertOk('两类都没待办 → 跳过且零写', st.skipped === 1 && !calls.some((c) => c.path.endsWith('/edit_compliance') || c.path === '/api/flash/real_picture/upload_new'));

// ── T22 任务配置：记住 / 忘记确认令牌 ───────────
console.log('\n=== T22 任务配置记住确认令牌 ===');
const TEST_MALL = '__verify__';
const TEST_TASK = 'productConfirm';
db.prepare('DELETE FROM task_config WHERE mall_id = ?').run(TEST_MALL);

let c1 = saveTaskConfig({ mallId: TEST_MALL, taskType: TEST_TASK, options: { batchSize: 5 }, scope: { text: 'a' }, confirmToken: 'PRODUCT_CONFIRM' });
assertOk('填了就记住', c1?.confirmToken === 'PRODUCT_CONFIRM', JSON.stringify(c1));
let c2 = saveTaskConfig({ mallId: TEST_MALL, taskType: TEST_TASK, options: { batchSize: 7 }, scope: { text: 'b' } });
assertOk('不传令牌不会把记住的抹掉', c2?.confirmToken === 'PRODUCT_CONFIRM' && c2?.options?.batchSize === 7, JSON.stringify(c2));
assertOk('下次读配置带出令牌', getTaskConfig({ mallId: TEST_MALL, taskType: TEST_TASK })?.confirmToken === 'PRODUCT_CONFIRM');
let c3 = saveTaskConfig({ mallId: TEST_MALL, taskType: TEST_TASK, options: {}, scope: {}, confirmToken: '' });
assertOk('传空字符串 = 忘记', c3?.confirmToken === null, JSON.stringify(c3));
db.prepare('DELETE FROM task_config WHERE mall_id = ?').run(TEST_MALL);
assertOk('测试行已清理', getTaskConfig({ mallId: TEST_MALL, taskType: TEST_TASK }) === null);

// ── T23 采集详情轨（check-collect-detail.mjs：刻意不匹配 verify-*.mjs，故不进 verify-all 分母）──
console.log('\n=== T23 采集详情轨（scripts/check-collect-detail.mjs）===');
{
  const { spawnSync } = await import('node:child_process');
  const target = fileURLToPath(new URL('./check-collect-detail.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [target], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env } });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  assertOk('check-collect-detail.mjs 退出码 0 且末行 OK collect-detail 7/7', r.status === 0 && /OK collect-detail 7\/7\s*$/.test(String(r.stdout ?? '').trim()));
}

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 ? 0 : 1);
