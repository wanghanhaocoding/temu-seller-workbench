#!/usr/bin/env node
/**
 * L2 · 引擎集成 / 业务规则层（真实 task-runner 引擎路径 startTask → runQueue → task_log；桩 client；无网络）
 *
 * 重点回归（人裁定后的四项修复）：
 *   CORR-3 异常分流：产品查不到→skipped / 普通异常→failed（不再被吞）/ 账号失效→引擎 fatal
 *   CORR-6 失败分支 providerTag + 自检落盘 FIXTURE 说明文件
 *   裁定A fixture 闸门：fixture + 非 dryRun + 无 opt-in → 整批拒绝；dryRun 自检路径仍可用
 *   §2.9 beforeRun 透传 dryRun（原先 dryRun=undefined ⇒ !dryRun 恒真的隐患）
 * 以及引擎声明层语义（TASK-002）：concurrency 闸门 / reportData 累加 / 重试次数口径 / 停止契约。
 *
 * 库隔离：TEMU_DB_PATH → tmpdir；输入图片与输出目录全在临时目录里造，仓库内数据目录零触碰。
 * 运行：node scripts/autotest/l2-business.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collector, isolateDb, waitDone } from './harness.mjs';

const tmp = isolateDb('l2');
const C = collector('L2');

const { startTask, getTaskStatus, stopTask, listTaskLog, listTaskJobs, registerTask, getTaskDef } =
  await import('../../server/task-runner.mjs');
await import('../../server/tasks-all.mjs');
const judge = await import('../../server/ai-judge.mjs');
const infra = await import('../../server/infringement-detect-task.mjs');

const noTemu = async () => { throw new Error('本用例不需要 Temu 客户端'); };
const FAST = { batchSize: 10, delayMs: 1, batchPauseMs: 1 };

console.log('=== L2 引擎集成 / 业务规则 ===');

// ══════════════════════════════════════════════════════════════════
// A) CORR-3 异常分流（真实引擎 · 桩 client）
// ══════════════════════════════════════════════════════════════════
const P_QUERY = '/visage-agent-seller/product/query';
const P_PAGE = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
const P_EDIT = '/visage-agent-seller/product/property/edit';
const TEMPLATE_ID = 601099001; const TODO_ID = 777; const CAT_ID = 12345;

function makePropertyClient({ mode, editCalls }) {
  const templateInfo = { productId: TEMPLATE_ID, productPropertyList: [{ refPid: 1001, pid: 99, propName: '材质', propValue: '棉' }] };
  let frequentThrown = false;
  return {
    async globalReq(p, body = {}) {
      if (p === P_QUERY) {
        if (Number(body.productId) === TEMPLATE_ID) return templateInfo;
        switch (mode) {
          case 'not-found': return {};
          case 'not-found-null': return null;
          case 'plain-error': throw Object.assign(new Error(`${p} 失败: socket hang up`), { code: 503 });
          case 'account-expire-code': throw Object.assign(new Error(`${p} 失败: Invalid Login State`), { code: 40001 });
          case 'account-expire-name': { const e = new Error(`${p} 失败: 登录已失效`); e.name = 'TemuAccountExpireError'; throw e; }
          case 'frequent-once':
            if (!frequentThrown) { frequentThrown = true; throw Object.assign(new Error(`${p} 失败: 账号请求频繁`), { code: 40002 }); }
            return { productId: TODO_ID, productPropertyList: [] };
          default: return { productId: TODO_ID, productPropertyList: [] };
        }
      }
      if (p === P_PAGE) {
        if (Array.isArray(body.productIds)) return { pageItems: [] };
        if (Number(body.page) === 1) return { pageItems: [{ productId: TODO_ID, requiredNotFilledInProperties: [{ refPid: 1001 }] }] };
        return { pageItems: [] };
      }
      if (p === P_EDIT) { editCalls.push(body); return {}; }
      throw new Error('桩 client 收到未预期的 path：' + p);
    },
  };
}
async function runProperty(mode) {
  const editCalls = [];
  const r = await startTask({
    taskId: 'propertyTodo', getClient: async () => makePropertyClient({ mode, editCalls }),
    items: [{ key: `${TEMPLATE_ID} ${CAT_ID}`, label: '模板商品', payload: { productId: TEMPLATE_ID, catId: CAT_ID } }],
    options: { propAdjustTypes: '1', __frequentSleepMs: 0 },
    dryRun: false, confirm: 'PROPERTY_TODO', batchSize: 10, delayMs: 1, batchPauseMs: 1,
  });
  const st = await waitDone(getTaskStatus);
  const log = listTaskLog({ batchId: r.batchId ?? null, limit: 50 });
  const job = listTaskJobs({ limit: 50, taskType: 'propertyTodo' }).find((j) => j.batchId === r.batchId);
  return { r, st, log, job, editCalls };
}

// AT-L2-01/02 产品查不到（空对象 / null）→ skipped（不是 failed）
for (const [mode, tag, id] of [['not-found', '空对象', 'AT-L2-01'], ['not-found-null', 'null', 'AT-L2-02']]) {
  const { st, log } = await runProperty(mode);
  C.check(id, `CORR-3：待办商品查不到（${tag}）→ skipped、failed=0、status=done，日志为「查不到」`,
    st.skipped === 1 && st.failed === 0 && st.ok === 0 && st.status === 'done' && /查不到/.test(String(log[0]?.message ?? '')),
    `skipped=${st.skipped} failed=${st.failed} status=${st.status} msg=${String(log[0]?.message).slice(0, 30)}`,
    'CORR-3');
}

// AT-L2-03 普通异常 → failed（不再被吞成 skipped），且 resume(mode=failed) 可救回
{
  const { st, log, job, editCalls } = await runProperty('plain-error');
  const msg = String(log[0]?.message ?? '');
  C.check('AT-L2-03', 'CORR-3：普通异常（code=503/socket hang up）→ failed（不是 skipped），error=null、status=done',
    st.failed === 1 && st.skipped === 0 && st.status === 'done' && st.error === null,
    `failed=${st.failed} skipped=${st.skipped} status=${st.status} error=${JSON.stringify(st.error)}`, 'CORR-3');
  C.check('AT-L2-03b', 'CORR-3：失败 message 明确「查询商品失败」，异常发生在查询阶段 → 零 attribute 写请求',
    /查询商品失败/.test(msg) && editCalls.length === 0, `msg=${msg.slice(0, 60)} edit=${editCalls.length}`, 'CORR-3');
  C.check('AT-L2-03c', 'CORR-3：handledItems 把该项记为 failed 而非 doneOk → resume(mode=failed) 可救回',
    job?.failed === 1 && job?.doneOk === 0, `job.failed=${job?.failed} job.doneOk=${job?.doneOk}`, 'CORR-3');
}

// AT-L2-04/05 账号失效（两种抛出形状）→ 引擎级 fatal
for (const [mode, tag, id] of [['account-expire-code', 'code=40001（生产抛出点形状）', 'AT-L2-04'], ['account-expire-name', 'name=TemuAccountExpireError（既有桩形状）', 'AT-L2-05']]) {
  const { st } = await runProperty(mode);
  C.check(id, `CORR-3：账号失效 ${tag} → 引擎 fatal（status=error、error 含「登录态失效」、skipped=0）`,
    st.status === 'error' && /登录态失效/.test(String(st.error ?? '')) && st.skipped === 0,
    `status=${st.status} error=${JSON.stringify(st.error)} skipped=${st.skipped}`, 'CORR-3');
}

// AT-L2-06 40002 限流一次后重试成功（code 腿判据生效）
{
  const { st, editCalls } = await runProperty('frequent-once');
  C.check('AT-L2-06', 'CORR-2/CORR-3：限流 40002（code 腿）一次后重试成功，写请求恰好 1 次',
    st.ok === 1 && st.failed === 0 && editCalls.length === 1,
    `ok=${st.ok} failed=${st.failed} edit=${editCalls.length}`, 'CORR-2 / CORR-3');
}

// ══════════════════════════════════════════════════════════════════
// B) 裁定A fixture 闸门 + CORR-6
// ══════════════════════════════════════════════════════════════════
const inDir = path.join(tmp, 'in');
fs.mkdirSync(inDir, { recursive: true });
const pngs = ['aaa.png', 'bbb.png', 'ccc.png'].map((n) => {
  const p = path.join(inDir, n);
  fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return p;
});
const imgItems = pngs.map((p) => ({ key: p, label: path.basename(p), payload: { imagePath: p } }));

async function runInfringe({ dryRun, options, outDir }) {
  const r = await startTask({
    taskId: 'infringementDetection', getClient: noTemu, items: imgItems,
    options: { inputDir: inDir, outputDir: outDir, provider: 'fixture', ...options },
    dryRun, confirm: 'INFRINGE_DETECT', ...FAST,
  });
  const st = await waitDone(getTaskStatus);
  const log = r.started ? listTaskLog({ batchId: r.batchId, limit: 50 }) : [];
  return { r, st, log };
}

// AT-L2-07 整批拒绝（默认）
{
  const outDir = path.join(tmp, 'out-A');
  const { r, st, log } = await runInfringe({ dryRun: false, options: {}, outDir });
  C.check('AT-L2-07', '裁定A：fixture + 非 dryRun + 无 opt-in → 整批拒绝、显式报错（status=error）',
    r.started === true && st.status === 'error' && /fixture 判定通道禁止用于真执行/.test(String(st.error ?? '')),
    `status=${st.status} error=${JSON.stringify(String(st.error ?? '').slice(0, 70))}`, '裁定A');
  C.check('AT-L2-07b', '裁定A：拒绝时零项执行（done=0/ok=0、task_log 零行）且零落盘（outputDir 未被创建）',
    st.done === 0 && st.ok === 0 && log.length === 0 && !fs.existsSync(outDir),
    `done=${st.done} log=${log.length} outDir=${fs.existsSync(outDir)}`, '裁定A');
}

// AT-L2-08 dryRun 自检路径仍可用
{
  const outDir = path.join(tmp, 'out-B');
  const { st, log } = await runInfringe({ dryRun: true, options: {}, outDir });
  const sum = (st.reportData?.normalNum ?? 0) + (st.reportData?.suspiciousNum ?? 0) + (st.reportData?.infringementNum ?? 0);
  C.check('AT-L2-08', '裁定A：闸门未破坏既有 fixture 自检路径 —— dryRun 下仍 3/3 通过且零落盘',
    st.status === 'done' && st.ok === 3 && st.failed === 0 && !fs.existsSync(outDir),
    `status=${st.status} ok=${st.ok} outDir=${fs.existsSync(outDir)}`, '裁定A');
  C.check('AT-L2-08b', '裁定A：dryRun 演练日志逐条带 providerTag，reportData 三项合计 = 处理数',
    log.length === 3 && log.every((l) => /【fixture 判定：分数来自稳定哈希，非真实 AI 结论】/.test(l.message)) && sum === 3,
    `log=${log.length} tagged=${log.filter((l) => /fixture 判定/.test(l.message)).length} sum=${sum}`, '裁定A');
}

// AT-L2-09 显式 opt-in 自检落盘 + FIXTURE 说明文件
{
  const outDir = path.join(tmp, 'out-C');
  const { st } = await runInfringe({ dryRun: false, options: { [infra.ALLOW_FIXTURE_REAL_WRITE]: true }, outDir });
  const notice = path.join(outDir, infra.FIXTURE_NOTICE_FILE);
  const exists = fs.existsSync(notice);
  const body = exists ? fs.readFileSync(notice, 'utf8') : '';
  C.check('AT-L2-09', '裁定A：显式 opt-in 自检模式可落盘（ok=3/status=done），outputDir 根目录出现 FIXTURE 说明文件',
    st.status === 'done' && st.ok === 3 && exists,
    `status=${st.status} ok=${st.ok} notice=${infra.FIXTURE_NOTICE_FILE}`, '裁定A');
  C.check('AT-L2-09b', '裁定A：说明文件内容为「不是真实 AI 侵权判定结果」+ 触发条件，且幂等（无时间戳）',
    /不是真实 AI 侵权判定结果/.test(body) && /allowFixtureRealWrite/.test(body) && !/\d{4}-\d{2}-\d{2}T/.test(body),
    `bytes=${body.length} 含时间戳=${/\d{4}-\d{2}-\d{2}T/.test(body)}`, '裁定A');
}

// AT-L2-10 CORR-6 失败分支 providerTag + 失败图落「失败图片」
{
  const outDir = path.join(tmp, 'out-D');
  judge.setFixtureFault((key) => String(key).includes('bbb.png'));
  try {
    const { st, log } = await runInfringe({ dryRun: false, options: { [infra.ALLOW_FIXTURE_REAL_WRITE]: true }, outDir });
    const failMsg = String(log.find((l) => l.ok === 0 && l.skipped === 0)?.message ?? '');
    C.check('AT-L2-10', 'CORR-6：注入判定失败 → 该项 failed、其余成功（failed=1 / ok=2）',
      st.failed === 1 && st.ok === 2, `failed=${st.failed} ok=${st.ok}`, 'CORR-6');
    C.check('AT-L2-10b', 'CORR-6：**失败分支** message 也带 providerTag（修复前不带）',
      /【fixture 判定：分数来自稳定哈希，非真实 AI 结论】/.test(failMsg), failMsg.slice(0, 90), 'CORR-6');
    C.check('AT-L2-10c', 'CORR-6：失败图落「失败图片」目录（copyFailedImage 生效）',
      fs.existsSync(path.join(outDir, '失败图片', 'bbb.png')), path.join(outDir, '失败图片'), 'CORR-6');
  } finally {
    judge.setFixtureFault(null);
  }
}

// AT-L2-11 §2.9 共用同一道闸 + beforeRun 透传 dryRun
{
  const collectItems = [{ key: '9001', label: 'p', payload: { id: 9001, product_name: 'x', urls: ['https://example.invalid/a.png'] } }];
  let globalReqCalls = 0;
  const counterClient = { async globalReq() { globalReqCalls++; throw new Error('不该发请求'); } };
  const runCollect = async (dryRun) => {
    const r = await startTask({
      taskId: 'collectProductInfringementDetection', getClient: async () => counterClient,
      items: collectItems, options: { provider: 'fixture' }, dryRun, confirm: 'COLLECT_INFRINGE', ...FAST,
    });
    return { r, st: await waitDone(getTaskStatus), log: r.started ? listTaskLog({ batchId: r.batchId, limit: 50 }) : [] };
  };
  const dry = await runCollect(true);
  C.check('AT-L2-11', '§2.9 修复：beforeRun 透传 dryRun —— dryRun + fixture 不再被误拒（status=done/ok=1）',
    dry.st.status === 'done' && dry.st.ok === 1,
    `status=${dry.st.status} ok=${dry.st.ok}（若 dryRun 漏传，!dryRun 恒真会被整批拒绝）`, '§2.9 修复 / 裁定A');
  const rej = await runCollect(false);
  C.check('AT-L2-11b', '§2.9 与 §2.8 共用同一道闸：真执行 + fixture（无 opt-in）→ 同为整批拒绝',
    rej.st.status === 'error' && /fixture 判定通道禁止用于真执行/.test(String(rej.st.error ?? '')),
    `status=${rej.st.status} error=${JSON.stringify(String(rej.st.error ?? '').slice(0, 60))}`, '裁定A');
  C.check('AT-L2-11c', '§2.9 采集任务不碰 Temu：桩 client globalReq 调用 0 次（只判图、不落盘）',
    globalReqCalls === 0, `globalReq=${globalReqCalls}`, 'TASK-005');
}

// ══════════════════════════════════════════════════════════════════
// C) 引擎声明层语义（TASK-002）—— 探测任务，经真实 startTask 路径
// ══════════════════════════════════════════════════════════════════
let concPeek = 0;
let concInflight = 0;
registerTask({
  id: '__atProbeConc', label: 'AT 并发闸门探测', needsTemu: false,
  concurrency: 2, reportData: { normalNum: 0, infringementNum: 0 },
  async runItem({ engine }) {
    concInflight++; concPeek = Math.max(concPeek, concInflight);
    await new Promise((r) => setTimeout(r, 40));
    concInflight--;
    engine.count('normalNum', 1);
    return { ok: true, message: 'ok' };
  },
});
let retryCalls = 0;
registerTask({
  id: '__atProbeRetry', label: 'AT 重试口径探测', needsTemu: false,
  retry: { maxRetry: 2, intervalMs: 0 },
  async runItem({ item }) {
    retryCalls++;
    if (item.key === 'account') throw Object.assign(new Error('账号cookie已过期'), { errorCode: 40001 });
    throw new Error('socket hang up');
  },
});
registerTask({
  id: '__atProbeStop', label: 'AT 停止契约探测', needsTemu: false,
  async runItem({ engine }) {
    for (let i = 0; i < 600; i++) {
      if (!engine.isRunning()) return { skipped: true, message: '任务已停止' };
      await new Promise((r) => setTimeout(r, 5));
    }
    return { ok: true, message: '未收到停止' };
  },
});

// AT-L2-12 并发闸门 + reportData
{
  const r = await startTask({
    taskId: '__atProbeConc', getClient: noTemu,
    items: [1, 2, 3, 4, 5, 6].map((i) => ({ key: `k${i}`, payload: {} })),
    dryRun: true, ...FAST,
  });
  const st = await waitDone(getTaskStatus);
  const types = (await import('../../server/task-runner.mjs')).listTaskTypes().find((t) => t.id === '__atProbeConc');
  C.check('AT-L2-12', 'TASK-002：def.concurrency=2 时 6 项在飞峰值恰好 2（并发闸门生效）',
    r.started === true && concPeek === 2 && st.ok === 6,
    `peek=${concPeek} ok=${st.ok}`, 'TASK-002');
  C.check('AT-L2-12b', 'TASK-002：reportData 声明初值 + engine.count 累加 = 6；listTaskTypes 暴露声明初值',
    st.reportData?.normalNum === 6 && st.reportData?.infringementNum === 0
    && types?.reportData?.normalNum === 0 && types?.reportData?.infringementNum === 0,
    `status.reportData=${JSON.stringify(st.reportData)} declared=${JSON.stringify(types?.reportData)}`, 'TASK-002');
}

// AT-L2-13 重试口径：带 errorCode 不重试；普通可重试错误重试 maxRetry 次（只看次数，不做退避时序断言 —— 裁定B）
{
  retryCalls = 0;
  await startTask({
    taskId: '__atProbeRetry', getClient: noTemu,
    items: [{ key: 'account', payload: {} }], dryRun: true, ...FAST,
  });
  const st1 = await waitDone(getTaskStatus);
  const accountAttempts = retryCalls;
  retryCalls = 0;
  await startTask({
    taskId: '__atProbeRetry', getClient: noTemu,
    items: [{ key: 'net', payload: {} }], dryRun: true, ...FAST,
  });
  const st2 = await waitDone(getTaskStatus);
  const netAttempts = retryCalls;
  C.check('AT-L2-13', 'TASK-002 重试口径：带 errorCode 的错误恰好尝试 1 次（不重试），普通可重试错误尝试 3 次（=1+maxRetry 2）',
    accountAttempts === 1 && netAttempts === 3 && st1.failed === 1 && st2.failed === 1,
    `errorCode尝试=${accountAttempts} 普通尝试=${netAttempts}`, 'TASK-002');
}

// AT-L2-14 停止契约：engine.isRunning() 是唯一停止点；stopTask 后 runItem 返回「任务已停止」、状态 stopped
{
  const r = await startTask({
    taskId: '__atProbeStop', getClient: noTemu,
    items: [{ key: 's1', payload: {} }], dryRun: true, ...FAST,
  });
  await new Promise((res) => setTimeout(res, 40));
  stopTask();
  const st = await waitDone(getTaskStatus, 15000);
  const log = listTaskLog({ batchId: r.batchId, limit: 10 });
  C.check('AT-L2-14', 'TASK-002 停止契约：stopTask 后 runItem 经 engine.isRunning() 立刻返回「任务已停止」，状态 stopped',
    st.status === 'stopped' && st.skipped === 1 && /任务已停止/.test(String(log[0]?.message ?? '')),
    `status=${st.status} skipped=${st.skipped} msg=${String(log[0]?.message).slice(0, 20)}`, 'TASK-002');
}

// AT-L2-15 真执行双闸：确认令牌 + 单次上限（引擎级，防误触）
{
  const r1 = await startTask({
    taskId: 'propertyTodo', getClient: async () => ({ async globalReq() { return {}; } }),
    items: [{ key: `${TEMPLATE_ID} ${CAT_ID}`, payload: { productId: TEMPLATE_ID, catId: CAT_ID } }],
    dryRun: false, confirm: '', ...FAST,
  });
  const r2 = await startTask({
    taskId: 'propertyTodo', getClient: async () => ({ async globalReq() { return {}; } }),
    items: Array.from({ length: 201 }, (_, i) => ({ key: `601099001 ${10000 + i}`, payload: { productId: TEMPLATE_ID, catId: 10000 + i } })),
    dryRun: false, confirm: 'PROPERTY_TODO', ...FAST,
  });
  C.check('AT-L2-15', '真执行双闸：缺 confirm 令牌被拒；超过 maxReal=200 被拒（引擎级护栏）',
    r1.started === false && /confirm/.test(String(r1.reason)) && r2.started === false && /最多 200 项/.test(String(r2.reason)),
    `无令牌=${r1.started} 超上限=${r2.started} reason2=${String(r2.reason).slice(0, 40)}`, 'TASK-003 / 安全护栏');
}

// AT-L2-16 库隔离抽查：真实库 data/my-products.db 的 sha1 未变（本套件全程只写 tmpdir 库）
// 注（fix 步 5b-fix-test-evidence 修复点②）：本断言只覆盖「L2 时刻」这一时点；覆盖**全部层**
// （L0–L3 结束后）的重新取样对照由 run-all.mjs 统一完成。同时**去掉**了原先的
// `realSha === null ||` 真值短路 —— 库不存在/缺运行前基准时这里显式记为 skipped，不再自动判真。
{
  const real = path.join(process.cwd(), 'data', 'my-products.db');
  const crypto = await import('node:crypto');
  const realSha = fs.existsSync(real) ? crypto.createHash('sha1').update(fs.readFileSync(real)).digest('hex') : null;
  const isolated = process.env.TEMU_DB_PATH.startsWith(os.tmpdir());
  const before = process.env.AUTOTEST_REAL_DB_SHA1 ?? '';
  if (realSha === null || !before) {
    C.skip('AT-L2-16', '库隔离：无法对照真实库 sha1 → 显式 skipped（库不存在或缺运行前基准；不再以 realSha===null 自动判真）',
      `isolated=${isolated} realSha=${realSha ? realSha.slice(0, 12) : 'absent'} before=${before ? before.slice(0, 12) : 'n/a'}`, 'R-隔离');
  } else {
    C.check('AT-L2-16', '库隔离（L2 时刻抽查）：TEMU_DB_PATH 指向 tmpdir，且真实库 data/my-products.db 的 sha1 与运行前一致',
      isolated && realSha === before,
      `isolated=${isolated} realSha=${realSha.slice(0, 12)} before=${before.slice(0, 12)}`, 'R-隔离');
  }
}

C.emit({ db_isolation: 'TEMU_DB_PATH → tmpdir', tmp_dir: tmp });
