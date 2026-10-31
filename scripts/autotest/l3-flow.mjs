#!/usr/bin/env node
/**
 * L3 · 用户流程 / 端到端层（本地、确定性、桩驱动；不需要 Electron 窗口、不需要登录态、不联网）
 *
 * 说明（诚实登记）：本层不含真实浏览器/Electron 窗口流程 —— 那需要 `npm run desktop:smoke / desktop:e2e`
 * 与图形环境，且会覆盖 data/evidence/*（超出本步允许的副作用范围）。本层用两种"用户可见面"替代：
 *   ① 引擎侧全流程：任务目录 → 保存配置 → 起任务（演练）→ 轮询状态 → 逐条日志 → 失败→续跑闭环；
 *   ② 真实 HTTP 面：以隔离端口（8801 + 临时库）起一份 api-server，对「校验目录」只读路由做活体探针。
 *   两条都不碰 Temu、不写真实库。
 *
 * 运行：node scripts/autotest/l3-flow.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { ROOT, collector, fileText, grepCount, isolateDb, waitDone } from './harness.mjs';

const tmp = isolateDb('l3');
const C = collector('L3');

const { startTask, getTaskStatus, resumeTask, listTaskLog, listTaskJobs, listTaskTypes, saveTaskConfig, getTaskConfig } =
  await import('../../server/task-runner.mjs');
await import('../../server/tasks-all.mjs');

const FAST = { batchSize: 10, delayMs: 1, batchPauseMs: 1 };
const P_QUERY = '/visage-agent-seller/product/query';
const P_PAGE = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
const P_EDIT = '/visage-agent-seller/product/property/edit';
const TSPU = 601099001; const CAT = 12345; const TODO = 777;

console.log('=== L3 用户流程 / 端到端 ===');

// ── 构造：可切换模式的桩 client（先失败、续跑时成功）────────────────
const state = { mode: 'ok' };
const calls = [];
function client() {
  return {
    async globalReq(p, body = {}) {
      calls.push({ path: p, body });
      if (p === P_QUERY) {
        if (Number(body.productId) === TSPU) return { productId: TSPU, productPropertyList: [{ refPid: 1001, pid: 99, propName: '材质', propValue: '棉' }] };
        if (state.mode === 'fail') throw Object.assign(new Error('socket hang up'), { code: 503 });
        return { productId: TODO, productPropertyList: [] };
      }
      if (p === P_PAGE) {
        if (Array.isArray(body.productIds)) return { pageItems: [] };
        if (Number(body.page) === 1) return { pageItems: [{ productId: TODO, requiredNotFilledInProperties: [{ refPid: 1001 }] }] };
        return { pageItems: [] };
      }
      if (p === P_EDIT) return {};
      throw new Error('unexpected ' + p);
    },
  };
}

// ══ AT-L3-01 全流程（演练）：目录 → 配置 → 起任务 → 状态 → 逐条日志 → 零写 ══
{
  state.mode = 'ok';
  calls.length = 0;
  // ① 任务目录里能看到属性待办（用户 tab 面的数据源）
  const t = listTaskTypes().find((x) => x.id === 'propertyTodo');
  const catalogOk = t && t.label === '属性待办' && t.interfaceStatus === 'ready' && t.confirmToken === 'PROPERTY_TODO'
    && t.item && Array.isArray(t.item.keys) && t.item.keys.join(',') === 'productId,catId';

  // ② 保存 / 读取配置（前端「保存配置」面）
  saveTaskConfig({ mallId: 'at-mall', taskType: 'propertyTodo', options: { propAdjustTypes: '1' }, scope: 'all', confirmToken: '' });
  const cfg = getTaskConfig({ mallId: 'at-mall', taskType: 'propertyTodo' });

  // ③ 起演练任务（用户点「保存配置并立即执行（演练）」）
  const r = await startTask({
    taskId: 'propertyTodo', getClient: async () => client(),
    items: [{ key: `${TSPU} ${CAT}`, label: '模板商品', payload: { productId: TSPU, catId: CAT } }],
    options: { propAdjustTypes: '1', __frequentSleepMs: 0 }, dryRun: true, ...FAST,
  });

  // ④ 轮询状态（前端进度面）
  const st = await waitDone(getTaskStatus);

  // ⑤ 逐条日志 + 批次作业（前端明细抽屉面）
  const log = listTaskLog({ batchId: r.batchId, limit: 20 });
  const job = listTaskJobs({ limit: 20, taskType: 'propertyTodo' }).find((j) => j.batchId === r.batchId);

  const writes = calls.filter((c) => c.path === P_EDIT).length;
  C.check('AT-L3-01', '全流程（演练）：目录可见「属性待办」→ 配置可存取 → 起任务 → 状态 done → 逐条日志 → 批次作业可见',
    !!catalogOk && cfg?.options?.propAdjustTypes === '1' && r.started === true
    && st.status === 'done' && st.ok === 1 && log.length === 1 && job?.batchId === r.batchId && job.dryRun === true,
    `catalog=${!!catalogOk} started=${r.started} status=${st.status} ok=${st.ok} log=${log.length} job.dryRun=${job?.dryRun}`,
    'TASK-007 / TASK-003');
  C.check('AT-L3-01b', '全流程（演练）零写：dryRun 下 property/edit 调用 0 次，日志为「演练：将 POST …」报文',
    writes === 0 && /演练：将 POST /.test(String(log[0]?.message ?? '')),
    `edit=${writes} msg=${String(log[0]?.message).slice(0, 45)}`, 'TASK-003');
}

// ══ AT-L3-02 失败 → 续跑闭环（用户面：失败清单 → resume(mode=failed) 救回）══
{
  state.mode = 'fail';
  calls.length = 0;
  const r = await startTask({
    taskId: 'propertyTodo', getClient: async () => client(),
    items: [{ key: `${TSPU} ${CAT}`, label: '模板商品', payload: { productId: TSPU, catId: CAT } }],
    options: { propAdjustTypes: '1', __frequentSleepMs: 0 }, dryRun: false, confirm: 'PROPERTY_TODO', ...FAST,
  });
  const st1 = await waitDone(getTaskStatus);
  const job1 = listTaskJobs({ limit: 20, taskType: 'propertyTodo' }).find((j) => j.batchId === r.batchId);

  state.mode = 'ok';
  const rr = await resumeTask({ batchId: r.batchId, mode: 'failed', confirm: 'PROPERTY_TODO', getClient: async () => client() });
  const st2 = await waitDone(getTaskStatus);
  const job2 = listTaskJobs({ limit: 20, taskType: 'propertyTodo' }).find((j) => j.batchId === r.batchId);
  const log = listTaskLog({ batchId: r.batchId, limit: 20 });

  C.check('AT-L3-02', 'CORR-3 用户面闭环：首次普通异常 → failed（可见失败清单）→ resume(mode=failed) 可救回为 doneOk',
    st1.failed === 1 && job1?.failed === 1 && job1?.doneOk === 0
    && rr.started === true && st2.ok === 1 && st2.failed === 0
    && job2?.doneOk === 1 && job2?.failed === 0 && log.some((l) => l.ok === 1),
    `run1 failed=${st1.failed} job1.failed=${job1?.failed} resume.started=${rr.started} run2 ok=${st2.ok} job2.doneOk=${job2?.doneOk}`,
    'CORR-3');
}

// ══ AT-L3-03 fixture 闸门端到端（用户面：起任务即整批报错、零落盘、批次作业落 error）══
{
  const inDir = path.join(tmp, 'e2e-in');
  fs.mkdirSync(inDir, { recursive: true });
  const p = path.join(inDir, 'x.png');
  fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const outDir = path.join(tmp, 'e2e-out');
  const r = await startTask({
    taskId: 'infringementDetection', getClient: async () => { throw new Error('不碰 Temu'); },
    items: [{ key: p, label: 'x.png', payload: { imagePath: p } }],
    options: { inputDir: inDir, outputDir: outDir, provider: 'fixture' },
    dryRun: false, confirm: 'INFRINGE_DETECT', ...FAST,
  });
  const st = await waitDone(getTaskStatus);
  const job = listTaskJobs({ limit: 20, taskType: 'infringementDetection' }).find((j) => j.batchId === r.batchId);
  const log = listTaskLog({ batchId: r.batchId, limit: 10 });
  C.check('AT-L3-03', '裁定A 端到端：fixture + 真执行（无 opt-in）→ 任务立即整批报错、批次状态 error、零项执行、零落盘',
    r.started === true && st.status === 'error' && job?.status === 'error' && log.length === 0 && !fs.existsSync(outDir),
    `status=${st.status} job.status=${job?.status} log=${log.length} outDir=${fs.existsSync(outDir)}`, '裁定A');
}

// ══ AT-L3-04 真实 HTTP 面：隔离端口起 api-server，「校验目录」只读路由活体探针 ══
{
  const PROBE_PORT = 8801;
  const probeDb = path.join(tmp, 'api.db');
  const tokenFile = path.join(ROOT, 'data', 'api-token.txt');
  const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : '';
  const canConnect = (port) => new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(800, () => { s.destroy(); resolve(false); });
  });
  let out = { okByRoute: false, rejectField: false, missingDir: false, noToken: false };
  let child = null;
  try {
    child = spawn(process.execPath, ['server/api-server.mjs'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(PROBE_PORT), TEMU_DB_PATH: probeDb },
    });
    let ready = false;
    for (let i = 0; i < 100; i++) { if (await canConnect(PROBE_PORT)) { ready = true; break; } await new Promise((r) => setTimeout(r, 100)); }
    if (!ready) throw new Error('隔离 api-server 未在 5s 内就绪');
    const post = async (body, withToken = true) => {
      const res = await fetch(`http://127.0.0.1:${PROBE_PORT}/api/tasks/infringementDetection/scan-input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(withToken ? { 'X-API-Token': token } : {}) },
        body: JSON.stringify(body),
      });
      let json = null; try { json = await res.json(); } catch { /* 可能无 body */ }
      return { status: res.status, json };
    };
    const inDir = path.join(tmp, 'scan-in');
    fs.mkdirSync(inDir, { recursive: true });
    for (const n of ['a.png', 'b.jpg', 'c.txt']) fs.writeFileSync(path.join(inDir, n), 'x');

    const ok = await post({ field: 'inputDir', dir: inDir });
    out.okByRoute = ok.status === 200 && ok.json?.ok === true && ok.json.imageCount === 2
      && Array.isArray(ok.json.samples) && ok.json.samples.length <= 5
      && ok.json.samples.every((s) => !s.includes('/') && !s.includes('\\'));
    out.routeDetail = JSON.stringify(ok.json);

    const bad = await post({ field: '/etc' });
    out.rejectField = bad.status === 400 && /该字段不可校验/.test(String(bad.json?.error ?? ''));
    out.rejectDetail = `${bad.status} ${JSON.stringify(bad.json)}`;

    const miss = await post({ field: 'inputDir', dir: path.join(tmp, 'no-such-dir') });
    out.missingDir = miss.status === 200 && miss.json?.ok === false && typeof miss.json?.error === 'string';

    const nt = await post({ field: 'inputDir', dir: inDir }, false);
    out.noToken = nt.status === 401;
  } catch (e) {
    out.error = String(e.message);
  } finally {
    if (child) { try { child.kill(); } catch { /* ignore */ } }
    await new Promise((r) => setTimeout(r, 300));
  }
  C.check('AT-L3-04', '「校验目录」只读路由活体探针（隔离端口 8801 + 临时库）：计数正确 + 只回 basename + 未声明字段 400 + 目录不存在 200/ok:false + 无令牌 401',
    out.okByRoute && out.rejectField && out.missingDir && out.noToken,
    `ok=${out.okByRoute} reject=${out.rejectField}(${out.rejectDetail ?? ''}) missingDir=${out.missingDir} 401=${out.noToken}${out.error ? ' err=' + out.error : ''}`,
    'TASK-007');
}

// ══ AT-L3-05 前端接线（静态：用户点击面所需的三处接线）══
{
  const ok = grepCount('server/api-server.mjs', /POST \/api\/tasks\/:type\/scan-input/) >= 1
    && grepCount('src/components/TaskConfigPanel.vue', /scanTaskInput/) >= 1
    && grepCount('src/api/temu.js', /scanTaskInput/) >= 1
    && grepCount('src/views/temu/tasks.vue', /reportData/) >= 1
    && /catId: 'leaf_cat_id'/.test(fileText('src/components/TaskConfigPanel.vue'));
  C.check('AT-L3-05', '前端接线：路由已声明 + scanTaskInput 前后端各 ≥1 + 任务视图渲染 reportData + catId→leaf_cat_id 映射',
    ok, `api-server=${grepCount('server/api-server.mjs', /scan-input/)} panel=${grepCount('src/components/TaskConfigPanel.vue', /scanTaskInput/)} api/temu.js=${grepCount('src/api/temu.js', /scanTaskInput/)} tasks.vue=${grepCount('src/views/temu/tasks.vue', /reportData/)}`,
    'TASK-007');
}

C.emit({ db_isolation: 'TEMU_DB_PATH → tmpdir', tmp_dir: tmp });
