/**
 * 批量下架任务逻辑的确定性验证（桩客户端，不联网、不碰 Temu、用独立临时库）
 * 覆盖：演练隔离 / 真下架确认门与上限 / 重试 / 失败清单 / 停止 / 续跑 / 计数自洽
 */
const O = await import('../server/offline-task.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let delistCalls = [];   // 真正发到「下架接口」的商品
let attempts = new Map();

function makeClient({ retryFirstFor = null, failAlwaysFor = null, okAfterResumeFor = null, phase = 1 } = {}) {
  return {
    async skcsByProductId(id) {
      const s = String(id);
      if (!s.startsWith('900')) return [];     // 未知商品 → 空（触发跳过）
      return [{ productId: Number(id), productSkcId: Number(id) * 10 + 1, skcTopStatus: 100 }];
    },
    async offlineProducts({ productId, skcIds }) {
      const n = (attempts.get(productId) ?? 0) + 1;
      attempts.set(productId, n);
      if (retryFirstFor === productId && n === 1 && phase === 1) {
        throw new Error('The operation was aborted due to timeout'); // 可重试类
      }
      if (failAlwaysFor === productId && !(okAfterResumeFor === productId && phase === 2)) {
        return { results: skcIds.map((s) => ({ productSkcId: s, ok: false, message: '该SKC已下架' })), allOk: false };
      }
      delistCalls.push(productId);
      return { results: skcIds.map((s) => ({ productSkcId: s, ok: true, message: '操作成功' })), allOk: true };
    },
  };
}

const ids = (from, n) => Array.from({ length: n }, (_, i) => 900000000 + from + i);
const pass = (label, cond, extra = '') => console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`);
let bad = 0;
const assertOk = (label, cond, extra) => { if (!cond) bad++; pass(label, cond, extra); };

async function waitDone(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = O.getOfflineStatus();
    if (!st.running) return st;
    await sleep(50);
  }
  throw new Error('任务未在超时内结束');
}

console.log('=== T1 演练模式：绝不能发下架请求 ===');
delistCalls = [];
let r = await O.startOfflineTask({ getClient: () => makeClient(), productIds: ids(1, 5), dryRun: true, reason: 't1', delayMs: 10, batchPauseMs: 20 });
assertOk('启动成功且为演练', r.started && r.dryRun);
let st = await waitDone();
assertOk('下架请求数 = 0（演练隔离）', delistCalls.length === 0, `实际 ${delistCalls.length}`);
assertOk('计数自洽 ok+skipped+failed === done', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);
assertOk('5 个全部记为将下架', st.ok === 5 && st.done === 5);
assertOk('状态 done', st.status === 'done');

console.log('\n=== T2 真下架护栏：缺 confirm 必须拒绝 ===');
r = await O.startOfflineTask({ getClient: () => makeClient(), productIds: ids(1, 2), dryRun: false, reason: 't2' });
assertOk('拒绝启动', r.started === false, r.reason);
assertOk('未发出任何下架请求', delistCalls.length === 0);

console.log('\n=== T3 真下架护栏：超过上限必须拒绝 ===');
r = await O.startOfflineTask({ getClient: () => makeClient(), productIds: ids(1, 600), dryRun: false, confirm: 'DELIST', reason: 't3' });
assertOk('拒绝启动', r.started === false, r.reason);
assertOk('未发出任何下架请求', delistCalls.length === 0);

console.log('\n=== T4 真下架：超时重试 + 失败清单 ===');
delistCalls = []; attempts = new Map();
const RETRY_ID = 900000003, FAIL_ID = 900000004;
const FN = (phase) => () => makeClient({ retryFirstFor: RETRY_ID, failAlwaysFor: FAIL_ID, okAfterResumeFor: FAIL_ID, phase });
r = await O.startOfflineTask({ getClient: FN(1), productIds: ids(1, 5), dryRun: false, confirm: 'DELIST', reason: 't4', delayMs: 10, batchPauseMs: 20 });
assertOk('带 confirm 启动成功', r.started === true, r.note);
const t4Batch = r.batchId;
st = await waitDone();
assertOk('超时那个重试后成功', delistCalls.includes(RETRY_ID));
assertOk('失败项进入失败清单', st.failed === 1 && st.failures.some((f) => f.productId === FAIL_ID), JSON.stringify(st.failures));
assertOk('计数自洽', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);
assertOk('成功 4 / 失败 1 / 共 5', st.ok === 4 && st.failed === 1 && st.total === 5);

console.log('\n=== T5 续跑失败项：只重试失败的，不重复下架已成功的 ===');
const before = delistCalls.length;
r = await O.resumeOfflineTask({ getClient: FN(2), batchId: t4Batch, mode: 'failed', confirm: 'DELIST' });
assertOk('续跑启动', r.started === true, r.note);
assertOk('续跑只处理 1 个（失败项）', r.total === 1);
st = await waitDone();
assertOk('失败项这次成功', delistCalls.includes(FAIL_ID));
assertOk('只新增了 1 次下架调用（未重复下架已成功的）', delistCalls.length === before + 1, `${before} → ${delistCalls.length}`);
assertOk('该批次每个商品只有一条成功记录', (() => {
  const rows = O.listOfflineLog({ limit: 100, batchId: t4Batch }).filter((x) => x.ok === 1);
  const uniq = new Set(rows.map((x) => x.product_id));
  return uniq.size === 5 && rows.length === 5;
})(), 'success 行数应为 5 且去重后 5');
const jobs = O.listOfflineJobs({ limit: 5 });
const job = jobs.find((j) => j.batchId === t4Batch);
assertOk('任务列表里该任务已无可续跑项', job && job.remaining === 0 && job.failed === 0, JSON.stringify(job));

console.log('\n=== T6 中途停止 + 续跑未完成项 ===');
delistCalls = [];
r = await O.startOfflineTask({ getClient: () => makeClient(), productIds: ids(20, 6), dryRun: true, reason: 't6', delayMs: 250, batchPauseMs: 20 });
const t6Batch = r.batchId;
while (O.getOfflineStatus().done < 2) await sleep(50);
const stopRes = O.stopOfflineTask();
assertOk('停止请求被接受', stopRes.stopped === true);
st = await waitDone();
assertOk('确实提前停了（done < total）', st.done < st.total, `done=${st.done} total=${st.total}`);
assertOk('状态为 stopped', st.status === 'stopped', st.status);
r = await O.resumeOfflineTask({ getClient: () => makeClient(), batchId: t6Batch, mode: 'remaining' });
assertOk('续跑未完成项启动', r.started === true, r.note);
assertOk('续跑数量 = 总数 - 已处理', r.total === 6 - st.done, `续跑 ${r.total}，已处理 ${st.done}`);
st = await waitDone();
assertOk('续跑后计数自洽', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);
assertOk('该批次无重复成功记录', (() => {
  const rows = O.listOfflineLog({ limit: 100, batchId: t6Batch }).filter((x) => x.ok === 1);
  return new Set(rows.map((x) => x.product_id)).size === rows.length;
})());
assertOk('全部 6 个都处理过', new Set(O.listOfflineLog({ limit: 100, batchId: t6Batch }).map((x) => x.product_id)).size === 6);

console.log('\n=== T7 未知商品 → 跳过而不是失败 ===');
delistCalls = [];
r = await O.startOfflineTask({ getClient: () => makeClient(), productIds: [123456789], dryRun: false, confirm: 'DELIST', reason: 't7', delayMs: 10 });
st = await waitDone();
assertOk('记为跳过', st.skipped === 1 && st.failed === 0, `skipped=${st.skipped} failed=${st.failed}`);
assertOk('未发出下架请求', delistCalls.length === 0);

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 ? 0 : 1);
