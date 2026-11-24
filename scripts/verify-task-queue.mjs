#!/usr/bin/env node
/**
 * 任务队列 · 暂停 / 续跑插队 · 上游瞬断判定（确定性验证，不联网、不花钱）
 *
 *   node scripts/verify-task-queue.mjs
 *
 * 覆盖：
 *   Q1 暂停：启动后立即暂停 → 不再开新项，status 仍 running 且 pauseRequested=true
 *   Q2 暂停中插队：requeue 把项排到「下一张」，继续后它先跑
 *   Q3 运行中插队失败项：不必等整批结束；已完成计数被回退（done 不超过 total）
 *   Q4 空闲时 requeue → queued:false（调用方据此降级为 startTask/resume）
 *   Q5 上游瞬断判定：503 / No available channel 命中，鉴权/额度类不命中
 *   Q6 停止仍然有效（wakeAll 不会把停止变成死等）
 *
 * 环境隔离：先设 TEMU_DB_PATH 再动态 import，绝不写真实库（同 verify-cutout-task 的先例）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-verify-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');

const {
  registerTask, startTask, getTaskStatus, pauseTask, continueTask, requeueTask, stopTask,
} = await import('../server/task-runner.mjs');
const { isUpstreamTransient, UPSTREAM_TRANSIENT } = await import('../server/pod-image/prompt.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};

/** 轮询等待条件成立（超时即失败，不做无限等待） */
async function waitFor(fn, { timeoutMs = 8000, label = '条件' } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return true;
    await sleep(10);
  }
  console.log(`  ⚠ ${label} 等待超时（${timeoutMs}ms）`);
  return false;
}

/** 探针任务：记录执行顺序；e 第一次故意失败（模拟一次抖动） */
const calls = [];
let eFailOnce = true;
let itemMs = 50;
registerTask({
  id: 'queueProbe',
  label: '队列探针',
  needsTemu: false,
  dryRunSupported: true,
  concurrency: 1,
  async runItem({ item }) {
    calls.push(String(item.key));
    await sleep(itemMs);
    if (String(item.key) === 'e' && eFailOnce) {
      eFailOnce = false;
      throw new Error('probe boom：一次性失败');
    }
    return { ok: true, message: 'ok' };
  },
});

const itemsOf = (keys) => keys.map((k) => ({ key: k, label: k, payload: {} }));

console.log('=== Q1/Q2 暂停 + 暂停中插队 ===');
calls.length = 0;
const r1 = startTask({
  taskId: 'queueProbe', getClient: () => null, items: itemsOf(['a', 'b', 'c']),
  dryRun: true, batchSize: 10, delayMs: 80, batchPauseMs: 10,
});
assertOk('启动成功', (await r1).started === true);

const p1 = pauseTask();
assertOk('暂停被接受', p1.paused === true);
await sleep(250);
const st1 = getTaskStatus();
assertOk('暂停后不再开新项（最多在飞 1 项）', calls.length <= 1, `calls=${calls.join(',')}`);
assertOk('暂停中仍算 running（不是停止）', st1.running === true && st1.pauseRequested === true);

const q1 = requeueTask({ items: itemsOf(['c']) });
assertOk('暂停中可插队', q1.queued === true, `queued=${q1.queued}`);
const c1 = continueTask();
assertOk('继续被接受', c1.paused === false);
await waitFor(() => getTaskStatus().running === false, { label: 'Q2 批次结束' });
assertOk('继续后插队项排在剩余的 b 之前（a 是暂停时已在飞的那张）',
  calls.indexOf('c') > -1 && calls.indexOf('c') < calls.indexOf('b'), `calls=${calls.join(',')}`);
assertOk('三项全部跑完', calls.length === 3 && getTaskStatus().done === 3, `calls=${calls.join(',')}`);

console.log('=== Q3 运行中插队失败项（不等整批）===');
calls.length = 0;
eFailOnce = true;
await startTask({
  taskId: 'queueProbe', getClient: () => null, items: itemsOf(['d', 'e', 'f', 'g']),
  dryRun: true, batchSize: 10, delayMs: 80, batchPauseMs: 10,
});
const sawFail = await waitFor(() => getTaskStatus().failed === 1 && getTaskStatus().running === true,
  { label: 'e 失败且批次仍在跑' });
assertOk('失败后批次仍在跑（正好是要插队的窗口）', sawFail, `failed=${getTaskStatus().failed} running=${getTaskStatus().running}`);
const q3 = requeueTask({ items: itemsOf(['e']), options: { skipExisting: 'redo' } });
assertOk('运行中插队失败项成功', q3.queued === true, JSON.stringify(q3));
await waitFor(() => getTaskStatus().running === false, { label: 'Q3 批次结束' });
const st3 = getTaskStatus();
assertOk('插队项被重跑一次', calls.filter((x) => x === 'e').length === 2, `calls=${calls.join(',')}`);
assertOk('最终成功计数正确', st3.ok === 4 && st3.failed === 0, `ok=${st3.ok} failed=${st3.failed}`);
assertOk('done 不超过 total（计数已回退）', st3.done === 4 && st3.total === 4, `done=${st3.done} total=${st3.total}`);

console.log('=== Q4/Q6 空闲插队 / 停止 ===');
const q4 = requeueTask({ items: itemsOf(['z']) });
assertOk('空闲时 requeue 返回 queued:false（调用方降级）', q4.queued === false, String(q4.reason));

calls.length = 0;
itemMs = 200;
await startTask({
  taskId: 'queueProbe', getClient: () => null, items: itemsOf(['s1', 's2', 's3']),
  dryRun: true, batchSize: 10, delayMs: 80, batchPauseMs: 10,
});
const s1 = stopTask();
assertOk('停止被接受', s1.stopped === true);
const stopped = await waitFor(() => getTaskStatus().running === false, { label: 'Q6 停止生效', timeoutMs: 3000 });
assertOk('停止能让循环退出（不会被 wakeAll 变成死等）', stopped && getTaskStatus().status === 'stopped',
  `status=${getTaskStatus().status}`);

console.log('=== Q5 上游瞬断判定 ===');
const CASE_503 = 'codex 退出码 1：d while handling Codex endpoint /responses. Provider: htpruli.dev; model: gpt-6.2-sol; upstream_status: HTTP 503; cause: No available channel for model gpt-6.2-sol under group gpt-pi';
assertOk('截图里那条 503 判为上游瞬断', isUpstreamTransient(CASE_503) === true);
assertOk('429 / overloaded 判为上游瞬断', isUpstreamTransient('HTTP 429 Too Many Requests') && isUpstreamTransient('upstream overloaded'));
assertOk('鉴权失败不算上游瞬断（不该重试）', isUpstreamTransient('401 Unauthorized: invalid api key') === false);
assertOk('model 不存在不算上游瞬断（不该重试）', isUpstreamTransient('model gpt-6.2-sol not found') === false);
assertOk('标记名稳定（引擎/任务侧按它判断）', UPSTREAM_TRANSIENT === 'UPSTREAM_TRANSIENT');

// 临时库仍被 better-sqlite3 持有（Windows 下 unlink 会 EBUSY），清理失败不影响结论
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 留给系统的临时目录清理 */ }

if (bad) {
  console.log(`\n❌ ${bad} 项断言失败`);
  process.exitCode = 1;
}
console.log('\n🎉 queue/pause/requeue 全部断言通过');
