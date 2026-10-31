#!/usr/bin/env node
/**
 * step 4b-fix-high 的可复现验证探针（run-7b871a69724d，只读 + 不联网 + 零新依赖）
 *
 * 为什么放在这里、而不是 scripts/verify-*.mjs：
 *   统一验证入口 scripts/verify-all.mjs 会**自动发现** `scripts/verify-*.mjs` 并断言
 *   「npm test 仍 9/9」。本探针是修复轮的补充证据（不是清单守护对象），所以用 `probe-` 前缀
 *   留在自动发现范围之外，`npm test` 的脚本数保持 9 不变。
 *
 * 覆盖（逐条对应本次修复的验收项）：
 *   A) CORR-3 异常分流（4 场景 + 2 变体，全部走**真实引擎** startTask → task_log）：
 *      A1 产品查不到（空对象）        → skipped（契约 §2.16 #L92-L95）
 *      A2 产品查不到（null）          → skipped
 *      A3 非账号失效的普通异常        → failed（不再是 skipped），resume 可救回
 *      A4 账号失效（code=40001，生产抛出点形状）→ throw → 引擎 fatal（status=error）
 *      A5 账号失效（name=TemuAccountExpireError，既有桩形状）→ 同上（保留 name 腿不破桩）
 *      A6 限流 40002 一次后成功        → 三条腿判据生效（旧 by-name 写法下这条腿是死代码）
 *   B) 新 fixture 闸门（裁定A）：
 *      B1 `!dryRun && provider===fixture`（无 opt-in）→ **整批拒绝**、显式报错、零项执行、零落盘
 *      B2 闸门未破坏既有 fixture 自检路径：dryRun 下仍可跑通（且演练不建目录）
 *      B3 显式 opt-in 自检模式：可落盘，且 outputDir 根目录出现显眼的 FIXTURE 说明文件
 *      B4 CORR-6 非冲突子集：真执行**失败分支**的 message 也带 providerTag
 *      B5 同族 §2.9（采集商品侵权检测）共用同一道闸：默认拒绝 / dryRun 放行
 *
 * 库隔离：TEMU_DB_PATH 指向系统临时目录；真实库 data/my-products.db 不被写。
 * 图片全在临时目录里造，输出目录也在临时目录里 —— 不触碰仓库内任何数据目录。
 *
 * 运行：node scripts/probe-fix-4b-high.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fix4b-probe-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'probe.db');

// 动态 import：server/product-db.mjs 在导入期就建表，必须先给 TEMU_DB_PATH（ESM 静态 import 会被提升）
const { startTask, getTaskStatus, listTaskLog, listTaskJobs } = await import('../server/task-runner.mjs');
await import('../server/tasks-all.mjs');
const judge = await import('../server/ai-judge.mjs');
const infra = await import('../server/infringement-detect-task.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (label, cond, extra = '') => {
  if (!cond) fails++;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`);
};

async function waitDone(timeoutMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    const st = getTaskStatus();
    if (!st.running) return st;
    if (Date.now() - t0 > timeoutMs) throw new Error('任务未在超时内结束');
    await sleep(20);
  }
}

// ══════════════════════════════════════════════════════════════════
// A) CORR-3 异常分流（真实引擎路径：startTask → runQueue → runItem）
// ══════════════════════════════════════════════════════════════════

const PATH_QUERY = '/visage-agent-seller/product/query';
const PATH_PAGE = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
const PATH_EDIT = '/visage-agent-seller/product/property/edit';
const TEMPLATE_ID = 601099001;
const TODO_ID = 777;
const CAT_ID = 12345;

/** 桩 client：把待办商品的 product/query 行为按 mode 注入（其余请求一律正常） */
function makePropertyClient({ mode, editCalls }) {
  const templateInfo = {
    productId: TEMPLATE_ID,
    productPropertyList: [{ refPid: 1001, pid: 99, propName: '材质', propValue: '棉' }],
  };
  let frequentThrown = false;
  return {
    async globalReq(p, body = {}) {
      if (p === PATH_QUERY) {
        if (Number(body.productId) === TEMPLATE_ID) return templateInfo;
        switch (mode) {
          case 'not-found': return {};
          case 'not-found-null': return null;
          case 'plain-error':
            throw Object.assign(new Error(`${p} 失败: socket hang up`), { code: 503 });
          case 'account-expire-code':
            // 生产抛出点 server/temu-client.mjs:141-145 的形状：只挂 .code、name 恒为 'Error'
            throw Object.assign(new Error(`${p} 失败: Invalid Login State`), { code: 40001 });
          case 'account-expire-name': {
            const e = new Error(`${p} 失败: 登录已失效`);
            e.name = 'TemuAccountExpireError';
            throw e;
          }
          case 'frequent-once':
            if (!frequentThrown) {
              frequentThrown = true;
              throw Object.assign(new Error(`${p} 失败: 账号请求频繁`), { code: 40002 });
            }
            return { productId: TODO_ID, productPropertyList: [] };
          default:
            return { productId: TODO_ID, productPropertyList: [] };
        }
      }
      if (p === PATH_PAGE) {
        if (Array.isArray(body.productIds)) return { pageItems: [] }; // 模板自检：无结果才继续
        if (Number(body.page) === 1) {
          return { pageItems: [{ productId: TODO_ID, requiredNotFilledInProperties: [{ refPid: 1001 }] }] };
        }
        return { pageItems: [] };
      }
      if (p === PATH_EDIT) { editCalls.push(body); return {}; }
      throw new Error(`桩 client 收到未预期的 path：${p}`);
    },
  };
}

async function runProperty(mode) {
  const editCalls = [];
  const r = await startTask({
    taskId: 'propertyTodo',
    getClient: async () => makePropertyClient({ mode, editCalls }),
    items: [{ key: `${TEMPLATE_ID} ${CAT_ID}`, label: '模板商品', payload: { productId: TEMPLATE_ID, catId: CAT_ID } }],
    options: { propAdjustTypes: '1', __frequentSleepMs: 0 }, // 限流等待压到 0：只验判据，不真等 60s
    dryRun: false,
    confirm: 'PROPERTY_TODO',
    batchSize: 10,
    delayMs: 1,
    batchPauseMs: 1,
  });
  const st = await waitDone();
  const log = listTaskLog({ batchId: r.batchId ?? null, limit: 50 });
  const job = listTaskJobs({ limit: 50, taskType: 'propertyTodo' }).find((j) => j.batchId === r.batchId);
  return { r, st, log, job, editCalls };
}

console.log('=== A) CORR-3 异常分流（真实引擎 · 桩 client · 不联网）===');
console.log('  path 常量：' + [PATH_QUERY, PATH_PAGE, PATH_EDIT].join(' / '));

// A1/A2：查不到 → skipped
for (const [mode, tag] of [['not-found', '空对象'], ['not-found-null', 'null']]) {
  const { st, log } = await runProperty(mode);
  const msg = log[0]?.message ?? '';
  check(`A 产品查不到（${tag}）→ skipped（failed=0、status=done）`,
    st.skipped === 1 && st.failed === 0 && st.ok === 0 && st.status === 'done',
    `skipped=${st.skipped} failed=${st.failed} status=${st.status}`);
  check(`   日志为「查不到」而非失败`, st.skipped === 1 && /查不到/.test(msg), msg);
}

// A3：普通异常 → failed（不再是 skipped），且 resume(mode=failed) 能救回
{
  const { st, log, job, editCalls } = await runProperty('plain-error');
  const msg = log[0]?.message ?? '';
  check('A 普通异常（code=503 / socket hang up）→ failed，不再被吞成 skipped',
    st.failed === 1 && st.skipped === 0 && st.status === 'done' && st.error === null,
    `failed=${st.failed} skipped=${st.skipped} status=${st.status} error=${JSON.stringify(st.error)}`);
  check('   失败 message 明确是「查询商品失败」', /查询商品失败/.test(msg), msg);
  check('   未发属性写请求（异常发生在查询阶段）', editCalls.length === 0, `edit=${editCalls.length}`);
  check('   handledItems 把它算作 failed → resume(mode=failed) 可救回',
    job?.failed === 1 && job?.doneOk === 0, `job.failed=${job?.failed} job.doneOk=${job?.doneOk}`);
}

// A4/A5：账号失效（两种形状）→ throw → 引擎 fatal（task-runner.mjs:520）
for (const [mode, tag] of [['account-expire-code', 'code=40001（生产形状）'], ['account-expire-name', 'name=TemuAccountExpireError（既有桩形状）']]) {
  const { st } = await runProperty(mode);
  check(`A 账号失效 ${tag} → 引擎 fatal（status=error、error 含「登录态失效」）`,
    st.status === 'error' && /登录态失效/.test(String(st.error ?? '')) && st.skipped === 0,
    `status=${st.status} error=${JSON.stringify(st.error)} skipped=${st.skipped}`);
}

// A6：限流 40002 一次 → 三条腿判据命中 → sleep 后重试成功（旧 by-name 写法下这条腿是死代码）
{
  const { st, editCalls } = await runProperty('frequent-once');
  check('A 限流 40002 一次后重试成功（判据腿 2：code 命中 40002 族）',
    st.ok === 1 && st.failed === 0 && editCalls.length === 1,
    `ok=${st.ok} failed=${st.failed} edit=${editCalls.length}`);
}

// 判据助手单测（三条腿逐个点名）
{
  const { isAccountExpireError, isRequestFrequentError } = await import('../server/property-todo-task.mjs');
  const e1 = Object.assign(new Error('x'), { code: 40001 });
  const e2 = Object.assign(new Error('x'), { name: 'TemuAccountExpireError' });
  const e3 = new Error('/visage-agent-seller/product/query 失败: Invalid Login State');
  const e4 = Object.assign(new Error('x'), { code: 40002 });
  const e5 = Object.assign(new Error('Too many visitors'), { code: 4000004 });
  const e6 = new Error('Network Timeout');
  check('判据助手 isAccountExpireError：code 腿 / name 腿 / 文案腿',
    isAccountExpireError(e1) && isAccountExpireError(e2) && isAccountExpireError(e3));
  check('判据助手 isAccountExpireError：普通异常不误判', !isAccountExpireError(new Error('socket hang up')));
  check('判据助手 isRequestFrequentError：40002 族三值 + 文案腿',
    isRequestFrequentError(e4) && isRequestFrequentError(e5) && isRequestFrequentError(e6));
  check('判据助手 isRequestFrequentError：普通异常不误判', !isRequestFrequentError(new Error('socket hang up')));
}

// ══════════════════════════════════════════════════════════════════
// B) 新 fixture 闸门（裁定A）+ CORR-6 非冲突子集
// ══════════════════════════════════════════════════════════════════

const inDir = path.join(TMP, 'in');
fs.mkdirSync(inDir, { recursive: true });
const pngs = ['aaa.png', 'bbb.png', 'ccc.png'].map((n) => {
  const p = path.join(inDir, n);
  fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])); // 目录型任务只按扩展名枚举
  return p;
});
const imgItems = pngs.map((p) => ({ key: p, label: path.basename(p), payload: { imagePath: p } }));

async function runInfringe({ dryRun, options, outDir }) {
  const r = await startTask({
    taskId: 'infringementDetection',
    getClient: async () => { throw new Error('本任务不碰 Temu'); },
    items: imgItems,
    options: { inputDir: inDir, outputDir: outDir, provider: 'fixture', ...options },
    dryRun,
    confirm: 'INFRINGE_DETECT',
    batchSize: 10,
    delayMs: 1,
    batchPauseMs: 1,
  });
  const st = await waitDone();
  const log = r.started ? listTaskLog({ batchId: r.batchId, limit: 50 }) : [];
  return { r, st, log };
}

console.log('\n=== B) 新 fixture 闸门（裁定A）+ CORR-6 失败分支 providerTag ===');

// B1：默认整批拒绝
{
  const outDir = path.join(TMP, 'out-A');
  const { r, st, log } = await runInfringe({ dryRun: false, options: {}, outDir });
  const err = String(st.error ?? '');
  check('B1 !dryRun + provider=fixture（无 opt-in）→ 整批拒绝、显式报错',
    r.started === true && st.status === 'error' && /fixture 判定通道禁止用于真执行/.test(err),
    `status=${st.status} error=${JSON.stringify(err.slice(0, 90))}`);
  check('B1 零项执行（done=0、ok=0、无 task_log 行）',
    st.done === 0 && st.ok === 0 && log.length === 0, `done=${st.done} log=${log.length}`);
  check('B1 零落盘（outputDir 根本没被创建）', !fs.existsSync(outDir), outDir);
}

// B2：dryRun 下 fixture 自检路径仍可用
{
  const outDir = path.join(TMP, 'out-B');
  const { st, log } = await runInfringe({ dryRun: true, options: {}, outDir });
  const sum = (st.reportData?.normalNum ?? 0) + (st.reportData?.suspiciousNum ?? 0) + (st.reportData?.infringementNum ?? 0);
  check('B2 闸门未破坏既有 fixture 自检路径：dryRun 下仍跑通 3/3',
    st.status === 'done' && st.ok === 3 && st.failed === 0,
    `status=${st.status} ok=${st.ok}`);
  check('B2 演练不建目录（zero 落盘语义未变）', !fs.existsSync(outDir), outDir);
  check('B2 演练日志带 providerTag', log.every((l) => /【fixture 判定：分数来自稳定哈希，非真实 AI 结论】/.test(l.message)), log[0]?.message);
  check('B2 reportData 三项合计 = 处理数', sum === 3, `sum=${sum}`);
}

// B3：显式 opt-in 自检模式 → 落盘 + 显眼 FIXTURE 说明文件
{
  const outDir = path.join(TMP, 'out-C');
  const { st } = await runInfringe({ dryRun: false, options: { [infra.ALLOW_FIXTURE_REAL_WRITE]: true }, outDir });
  const notice = path.join(outDir, infra.FIXTURE_NOTICE_FILE);
  const exists = fs.existsSync(notice);
  const body = exists ? fs.readFileSync(notice, 'utf8') : '';
  check('B3 显式 opt-in 自检模式可落盘（ok=3、status=done）',
    st.status === 'done' && st.ok === 3, `status=${st.status} ok=${st.ok}`);
  check(`B3 outputDir 根目录出现显眼 FIXTURE 说明文件（${infra.FIXTURE_NOTICE_FILE}）`, exists, notice);
  check('B3 说明文件内容为「不是真实 AI 判定」告警 + 触发条件', /不是真实 AI 侵权判定结果/.test(body) && /allowFixtureRealWrite/.test(body));
  check('B3 说明文件幂等（不含时间戳/随机值）', !/\d{4}-\d{2}-\d{2}T/.test(body));
}

// B4：真执行失败分支也带 providerTag（CORR-6 非冲突子集）
{
  const outDir = path.join(TMP, 'out-D');
  judge.setFixtureFault((key) => String(key).includes('bbb.png'));
  try {
    const { st, log } = await runInfringe({ dryRun: false, options: { [infra.ALLOW_FIXTURE_REAL_WRITE]: true }, outDir });
    const failMsg = log.find((l) => (l.ok === 0 || l.skipped === 0) && l.message?.includes('bbb.png'))?.message ?? log.find((l) => l.ok === 0)?.message ?? '';
    check('B4 注入判错 → 该项 failed，其余成功', st.failed === 1 && st.ok === 2, `failed=${st.failed} ok=${st.ok}`);
    check('B4 失败分支 message 带 providerTag（修复前不带）',
      /【fixture 判定：分数来自稳定哈希，非真实 AI 结论】/.test(failMsg), failMsg.slice(0, 120));
    check('B4 失败图落「失败图片」目录',
      fs.existsSync(path.join(outDir, '失败图片', 'bbb.png')), path.join(outDir, '失败图片'));
  } finally {
    judge.setFixtureFault(null);
  }
}

// B5：同族 §2.9 共用同一道闸
{
  const collectItems = [{ key: '9001', label: 'p', payload: { id: 9001, product_name: 'x', urls: ['https://example.invalid/a.png'] } }];
  const runCollect = async (dryRun) => {
    const r = await startTask({
      taskId: 'collectProductInfringementDetection',
      getClient: async () => { throw new Error('本任务不碰 Temu'); },
      items: collectItems,
      options: { provider: 'fixture' },
      dryRun,
      confirm: 'COLLECT_INFRINGE',
      batchSize: 10,
      delayMs: 1,
      batchPauseMs: 1,
    });
    return { r, st: await waitDone() };
  };
  const rejected = await runCollect(false);
  check('B5 §2.9 真执行 + fixture（无 opt-in）→ 整批拒绝',
    rejected.st.status === 'error' && /fixture 判定通道禁止用于真执行/.test(String(rejected.st.error ?? '')),
    `status=${rejected.st.status} error=${JSON.stringify(String(rejected.st.error ?? '').slice(0, 80))}`);
  const dry = await runCollect(true);
  check('B5 §2.9 dryRun + fixture 仍可用', dry.st.status === 'done' && dry.st.ok === 1, `status=${dry.st.status} ok=${dry.st.ok}`);
}

console.log(`\n${fails === 0 ? '全部通过' : '验证失败'}：${fails === 0 ? 'fix-4b-high 6 组断言全绿' : `${fails} 条断言失败`}`);
console.log(`临时目录（可删）：${TMP}`);
process.exitCode = fails === 0 ? 0 : 1;
