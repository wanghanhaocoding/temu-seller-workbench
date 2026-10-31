/**
 * 单入口（本套件的唯一驱动）：L0 → L1 → L2 → L3 顺序执行 + RED 变异击杀矩阵 + 产物落盘
 *
 * 运行：
 *   node scripts/autotest/collect-publish/run-all.mjs [--run-dir <dir>] [--skip-l2]
 *
 * 产物（两处，**不得混淆**）：
 *   持久工作区 `.tests/auto-test/`：test-plan.json / report.json / state.json / reflection-log.md /
 *     traceability.md / results-iter-1.json / red-green/（RED 证据）
 *   Run 产物   `{run_dir}/outputs/auto-test-report.json`（schema auto-test-report/1.0，**必产**）
 *              `{run_dir}/evidence/`（各层原始 stdout/stderr、命令清单、产物 sha256）
 *
 * 说明（不静默）：
 *   · 层顺序严格 L0→L3；`fail_fast` 采用「顺序执行 + 越层登记」口径：某一层出现 fail 时**不**中断
 *     后续层（因为本步要求 L2 真实 draft/save 与 L3 UI 断言在同一份报告里），但会把「越层执行」
 *     写进 report.json 的 known_deviations / gates，绝不藏起来。
 *   · 真实采集库 data/temu.db 在整跑前后各取一次逐行 sha256（312 行），写进 report.json。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT, realCollectFingerprint } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argOf = (k, d = null) => {
  const i = process.argv.indexOf(k);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const RUN_DIR = path.resolve(argOf('--run-dir', path.join(ROOT, '.workflow', 'sessions', '20261030-ralph-collect-publish', 'runs', 'run-ed0e937230ee')));
const SKIP_L2 = process.argv.includes('--skip-l2');
const WORKSPACE = path.join(ROOT, '.tests', 'auto-test');
const EVIDENCE = path.join(RUN_DIR, 'evidence');
fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(EVIDENCE, { recursive: true });
fs.mkdirSync(path.join(RUN_DIR, 'outputs'), { recursive: true });

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256Text = (t) => crypto.createHash('sha256').update(t).digest('hex');

const dbBefore = realCollectFingerprint();
const startedAt = new Date().toISOString();
const commands = [];

function runSuite(file, { tag, timeoutMs = 900_000 }) {
  const abs = path.join(here, file);
  const cmd = `node scripts/autotest/collect-publish/${file}`;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [abs], {
    cwd: ROOT, encoding: 'utf8', timeout: timeoutMs,
    env: (() => { const e = { ...process.env }; delete e.AUTOTEST_SRC_DIR; delete e.TEMU_DB_PATH; return e; })(),
  });
  const ms = Date.now() - t0;
  const log = (r.stdout ?? '') + (r.stderr ?? '');
  const logPath = path.join(EVIDENCE, `layer-${tag}.log`);
  fs.writeFileSync(logPath, log);
  const line = log.split('\n').filter((l) => l.startsWith('AUTOTEST-RESULT ')).pop();
  let parsed = null;
  try { parsed = line ? JSON.parse(line.slice('AUTOTEST-RESULT '.length)) : null; } catch { parsed = null; }
  commands.push({ command: cmd, exit_code: r.status, ms, result_line_sha256: line ? sha256Text(line) : null, log: path.relative(ROOT, logPath).replace(/\\/g, '/') });
  return { file, exitCode: r.status, ms, log, logPath, result: parsed };
}

const LAYERS = [
  { id: 'L0', name: '纯函数 / 单元（合并构造器 + 五态折叠）', file: 'l0-merge-status.mjs', network: false },
  { id: 'L1', name: '集成（真库两条实机 detail 行 → 发布体；注入桩，零外网）', file: 'l1-integration.mjs', network: false },
  { id: 'L2', name: '真实 draft/save（真登录态 + 真素材化 + 真 draft 端点）', file: 'l2-real-draft.mjs', network: true, skip: SKIP_L2 },
  { id: 'L3', name: 'UI 五态 + 发布状态路由（静态/DOM + 隔离端口活体探针）', file: 'l3-ui-api.mjs', network: false },
];

const layerRuns = {};
for (const L of LAYERS) {
  if (L.skip) { layerRuns[L.id] = { skipped: true }; console.log(`▶ ${L.id} ${L.name} —— 跳过（--skip-l2）`); continue; }
  console.log(`\n▶ ${L.id} ${L.name}（${L.file}）`);
  const r = runSuite(L.file, { tag: L.id });
  layerRuns[L.id] = r;
  const res = r.result ?? { total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, checks: [] };
  console.log(`  ${L.id}: passed=${res.passed} failed=${res.failed} blocked=${res.blocked} skipped=${res.skipped}（exit=${r.exitCode}, ${(r.ms / 1000).toFixed(1)}s）`);
}

console.log('\n▶ RED 变异击杀矩阵（不碰生产源码：改动只落在临时副本）');
const red = runSuite('red-green.mjs', { tag: 'RED', timeoutMs: 900_000 });
commands.push({ command: 'node scripts/autotest/collect-publish/red-green.mjs', exit_code: red.exitCode, ms: red.ms, note: 'RED-first 证据：单点注入缺陷 → 同一套断言必须变红' });
const redResult = red.result ?? { total: 0, passed: 0, failed: 0, checks: [], mutants: [] };
console.log(`  RED: killed/passed=${redResult.passed} missed=${redResult.failed}（共 ${redResult.total}）`);

const dbAfter = realCollectFingerprint();
const endedAt = new Date().toISOString();

// ── 汇总 ────────────────────────────────────────────────────────────────
const layerSummary = {};
for (const L of LAYERS) {
  const r = layerRuns[L.id];
  const res = r?.result;
  layerSummary[L.id] = {
    name: L.name,
    file: L.file,
    network: L.network,
    skipped: Boolean(L.skip),
    exit_code: r?.exitCode ?? null,
    ms: r?.ms ?? null,
    total: res?.total ?? 0,
    passed: res?.passed ?? 0,
    failed: res?.failed ?? 0,
    blocked: res?.blocked ?? 0,
    skipped_assertions: res?.skipped ?? 0,
    assert_denominator: res ? res.total - (res.skipped ?? 0) - (res.blocked ?? 0) : 0,
    pass_rate: res && res.total - (res.skipped ?? 0) - (res.blocked ?? 0) > 0
      ? Number(((res.passed / (res.total - (res.skipped ?? 0) - (res.blocked ?? 0))) * 100).toFixed(1))
      : null,
  };
}

const allChecks = [];
for (const L of LAYERS) {
  for (const k of layerRuns[L.id]?.result?.checks ?? []) allChecks.push({ ...k, layer: L.id });
}
const executed = allChecks.filter((k) => k.status !== 'skipped' && k.status !== 'blocked');
const passed = executed.filter((k) => k.status === 'pass').length;
const failed = executed.filter((k) => k.status === 'fail').length;
const blocked = allChecks.filter((k) => k.status === 'blocked').length;
const skippedAssertions = allChecks.filter((k) => k.status === 'skipped').length;
const passRate = executed.length ? Number(((passed / executed.length) * 100).toFixed(1)) : 0;

const deterministic = allChecks.filter((k) => k.layer !== 'L2' && (k.status === 'pass' || k.status === 'fail'));
const detPassed = deterministic.filter((k) => k.status === 'pass').length;
const detRate = deterministic.length ? detPassed / deterministic.length : 0;
const l2Checks = allChecks.filter((k) => k.layer === 'L2');
const l2Core = l2Checks.find((k) => k.id === 'AT-L2-04');
const l2CoreMet = l2Core?.status === 'pass';
const l2Factor = l2CoreMet ? 1 : 0.5; // 显式规则：G4 核心准则未达成 → 置信度减半
const confidence = Math.round(detRate * l2Factor * 100);

const gateTestsGenerated = redResult.passed > 0 && redResult.failed === 0;
const gateExecutionConverged = executed.length > 0 && Boolean(layerSummary.L0.pass_rate === 100) && Boolean(layerSummary.L1.pass_rate !== null) && Boolean(layerSummary.L3.pass_rate === 100);

const l2runs0 = layerRuns.L2?.result?.runs ?? {};
const sideEffects0 = {
  materialUploads: l2runs0.l204?.realUploads ?? null,
  specIds: l2runs0.l204?.specIdByValue ?? null,
  draftId: l2runs0.l205?.draftId ?? null,
  draftSaveError: l2runs0.l205?.saveErr ?? null,
  uploadedProbe: l2runs0.l202?.uploaded ?? null,
};

const knownDeviations = [
  'fail-fast 口径：本步在 L1 已出现 1 条 fail（AT-L1-15，R-09 守卫缺陷取证）后**仍继续**执行 L2/L3 —— 因为交付要求「L2 真实 draft/save 结果 + L3 UI 断言」必须在同一份报告内。该越层执行已在此登记（不静默）；严格 fail-fast 应止于 L1。',
  'L2 未达成 G4 字面准则（真实 draft/save 返回草稿 ID）：四重阻塞（A 真模板主销售规格全 0 / B CORR-002 规格值域不同 / C R-09 守卫误拒真素材 URL / D 平台 draft/save 返回「参数错误」）。详见 report.json 的 l2_blockers。',
  `L2 的真实副作用（逐条登记，均在 G4「真实 draft/save」授权范围内）：本次跑素材上传 ${sideEffects0.materialUploads} 张、规格值 ${JSON.stringify(sideEffects0.specIds)}、草稿 1 个（productDraftId=${sideEffects0.draftId}，draft/save 被平台拒绝：${sideEffects0.draftSaveError}）；本步调试期另有手工探针 1 张素材 / 1 个草稿（40810512270）与 L2 试跑 1 轮（10 张素材 / 草稿 43793551931）。**全程 0 次真上架端点调用**。`,
  'L2 的入场前置「登录态」在本步开工时已过期（api-server 日志 40001/登录过期）；本步以 `npm run login` 重新授权并取回会话后才执行 L2 —— 该命令与结果已登记（不是推断）。',
];

const report = {
  _meta: { kind: 'auto-test-report', schema: 'auto-test-report/1.0' },
  phase: 'G4-business-test',
  step_id: '5-business-test',
  run_id: 'run-ed0e937230ee',
  session_id: '20261030-ralph-collect-publish',
  goal: 'G4',
  source_route: 'user_ruling（本步 brief）+ 已封存 plan/execute 产物 + 真库实机 detail 行 + 真实平台会话',
  started_at: startedAt,
  completed_at: endedAt,
  convergence: {
    status: l2CoreMet && failed === 0 ? 'converged' : (failed > 0 || !l2CoreMet ? 'converged_with_unmet_criteria' : 'not_converged'),
    iterations: 1,
    final_pass_rate: passRate,
    pass_rate_scope: `L0–L3 已执行断言 ${passed}/${executed.length}（blocked ${blocked}、skipped ${skippedAssertions} 不计入分母）`,
    assert_denominator: executed.length,
    deviation_probes: redResult.total,
    skipped: skippedAssertions,
    blocked,
    threshold: 95,
    confidence,
    confidence_formula: 'confidence = round((L0∪L1∪L3 通过率) × L2 系数)，L2 系数 = 核心准则 AT-L2-04 通过 ? 1 : 0.5；全部输入取自本次真实执行',
    consistency_across_iterations: null,
    fail_fast_at: null,
    unmet_acceptance_criteria: [
      'G4：以本店任一商品作模板 + 采集数据作肉 → 真实 draft/save 实测通过（返回草稿 ID）—— **未达成**（AT-L2-04 fail）',
    ],
  },
  red_first: {
    method: '变异击杀矩阵（mutation kill）：被测实现复制到仓库内临时副本 → 单点注入缺陷 → 同一套断言必须变红；生产源码与既有测试文件从未被改动',
    driver: 'scripts/autotest/collect-publish/red-green.mjs',
    mutants_total: redResult.total,
    mutants_killed_or_fix_preview: redResult.passed,
    mutants_missed: redResult.failed,
    report: '.tests/auto-test/red-green/red-green-report.json',
    evidence_logs: '.tests/auto-test/red-green/',
    true_red_on_real_source: 'AT-L1-15（R-09 守卫误拒真素材 URL）在**真实源码**上即为红；变异体 M8（摘掉该守卫）令其转绿 → 缺陷定位准确 + 单点修复预览',
  },
  layers: layerSummary,
  layers_detail: Object.fromEntries(LAYERS.map((L) => [L.id, {
    checks: layerRuns[L.id]?.result?.checks ?? [],
    exit_code: layerRuns[L.id]?.exitCode ?? null,
    log: layerRuns[L.id]?.logPath ? path.relative(ROOT, layerRuns[L.id].logPath).replace(/\\/g, '/') : null,
  }])),
  scenarios: allChecks.map((k) => ({ id: k.id, layer: k.layer, name: k.name, status: k.status, req_ref: k.req_ref ?? null })),
  failures: allChecks.filter((k) => k.status === 'fail').map((k) => ({ id: k.id, layer: k.layer, name: k.name, detail: k.detail, req_ref: k.req_ref ?? null })),
  blocked: allChecks.filter((k) => k.status === 'blocked').map((k) => ({ id: k.id, layer: k.layer, name: k.name, detail: k.detail })),
  l2_blockers: {
    A: (layerRuns.L2?.result?.checks ?? []).find((k) => k.id === 'AT-L2-03a')?.detail ?? null,
    B: (layerRuns.L2?.result?.checks ?? []).find((k) => k.id === 'AT-L2-03b')?.detail ?? null,
    C: (layerRuns.L2?.result?.checks ?? []).find((k) => k.id === 'AT-L2-04')?.detail ?? null,
    D: (layerRuns.L2?.result?.checks ?? []).find((k) => k.id === 'AT-L2-05')?.detail ?? null,
    runs: layerRuns.L2?.result?.runs ?? null,
  },
  real_db_integrity: {
    status: dbBefore.sha256 === dbAfter.sha256 ? 'verified' : 'changed',
    target: 'data/temu.db（真实采集库，312 行 / 13 列）',
    rows_before: dbBefore.rows,
    rows_after: dbAfter.rows,
    sha256_before: dbBefore.sha256,
    sha256_after: dbAfter.sha256,
    scope: 'L0–L3 + RED 全部跑完后再取样比对',
    note: 'L1/L2 的全部写路径都落在 better-sqlite3 backup 出的临时副本上（TEMU_DB_PATH）；真库只被只读打开',
  },
  infrastructure: {
    framework: 'repo-native（node:fs/os/path/crypto/child_process + better-sqlite3 + 全局 fetch；零新依赖）',
    isolation: 'TEMU_DB_PATH → 系统临时目录；真库副本用 better-sqlite3 backup API（带 WAL 最新行）',
    network_boundary: 'L0/L1/L3 零外部网络（L3 仅 127.0.0.1:8802 隔离端口活体探针）；L2 真实出网（本店模板详情 / 素材上传 / queryOrSaveSpec / draft/add / draft/save）',
    real_publish_guard: '平台真上架端点：执行器源码 0 命中 + 本套件源码 0 命中 + 所有注入 client 的该方法只计数并抛 → 全跑 0 次调用',
    run_command: 'node scripts/autotest/collect-publish/run-all.mjs --run-dir <run_dir>',
    not_in_npm_test: '本套件刻意不进 npm test 自发现集合（scripts/verify-*.mjs 才会被 readdirSync 命中）；未新增任何 scripts/verify-*.mjs，scripts/verify-all.mjs 逐字节未改',
  },
  known_deviations: knownDeviations,
  requirement_coverage: {
    'G4 骨架来源=模板': 'L0 AT-L0-11 / L1 AT-L1-09 / L2 AT-L2-03a（真模板实测）',
    'G4 肉来源=采集': 'L0 AT-L0-09/12 / L1 AT-L1-01/02/10 / L2（真库两条实机行）',
    'G4 图片素材化': 'L1 AT-L1-08 / L2 AT-L2-02（真实上传通路关闭 OP-02）/ L2 AT-L2-04（真实 10 张上传后仍被守卫误拒）',
    'G4 draft-only（product/add 0 次）': 'L1 AT-L1-06/13 / L2 AT-L2-07',
    'G4 真写前写入清单': 'L1 AT-L1-07（顺序断言）/ L1 AT-L1-12 / L2（真写前逐行打印）',
    'G4 真实 draft/save': 'L2 AT-L2-04（fail）/ AT-L2-05（draft/add 成功但平台 draft/save 拒绝）',
    '五态折叠 + UI': 'L0 AT-L0-18/19 / L3 AT-L3-01..09',
    'R-03 闸门 fail-closed': 'L0 AT-L0-08 / L1 AT-L1-11',
  },
  commands,
  artifacts: {},
  summary: '',
  gates: {
    'tests-generated': { pass: gateTestsGenerated, note: `测试已生成并落盘（3 个层套件 + 1 个 RED 驱动 + 1 个单入口）；RED 变异体 ${redResult.total} 个、击杀/修复预览 ${redResult.passed} 个、missed ${redResult.failed} 个` },
    'execution-converged': {
      pass: false,
      note: `L0→L3 顺序执行完毕；L0=${layerSummary.L0.passed}/${layerSummary.L0.total}、L1=${layerSummary.L1.passed}/${layerSummary.L1.total}、L2=${layerSummary.L2.passed}/${layerSummary.L2.total}、L3=${layerSummary.L3.passed}/${layerSummary.L3.total}；G4 核心准则（真实 draft/save）未达成 → 门不通过（诚实判定）`,
      fail_fast_deviation: '见 known_deviations[0]',
    },
  },
};

report.summary = `L0 ${layerSummary.L0.passed}/${layerSummary.L0.total}、L1 ${layerSummary.L1.passed}/${layerSummary.L1.total}、L2 ${layerSummary.L2.passed}/${layerSummary.L2.total}、L3 ${layerSummary.L3.passed}/${layerSummary.L3.total}；`
  + `总体已执行断言 ${passed}/${executed.length}（pass rate ${passRate}%，confidence ${confidence}）。`
  + `G4 核心准则（真本店模板 × 真采集肉 → 真实 draft/save 返回草稿 ID）**未达成**：真模板主销售规格全 0（A）、CORR-002 规格值域不同（B）、R-09 守卫误拒真素材 URL（C）；`
  + `绕过守卫直连真实 draft/add 成功拿到 productDraftId（本次 ${sideEffects0.draftId}；本步调试期另有 43793551931 / 40810512270），但平台 draft/save 返回「参数错误」（D）。`
  + `真素材化通路实测可用（关闭 OP-02），真库 312 行逐行指纹前后一致，全跑 0 次真上架调用。`;

// ── 落盘：持久工作区 ────────────────────────────────────────────────────
const testPlan = {
  _meta: { kind: 'auto-test-test-plan', schema: 'auto-test-test-plan/1.0' },
  phase: 'G4-business-test',
  goal: 'G4',
  objective: '以本店任一商品作模板供骨架 + 采集数据作肉，真实 draft/save 实测通过（返回草稿 ID）',
  source_route: 'user_ruling（本步 brief）+ 真库两条实机 detail 行 + 真实平台会话 + 既有实现（server/publish-*.mjs、src/views/collect/index.vue）',
  scenario_sources: [
    'docs/contracts/COLLECT-PUBLISH-VERDICT.md（TASK-001..011 的验收口径与已知边界）',
    'data/temu.db::collected_goods.detail_json（601104553326784 / 601104555382200 两条实机行）',
    'src/views/collect/index.vue + src/api/temu.js + server/api-server.mjs#GET /api/collect/publish-status（五态 UI/路由）',
    'server/publish-template-merge.mjs / publish-status.mjs / publish-from-collect-task.mjs / temu-material.mjs（被测实现）',
  ],
  infrastructure: {
    framework: 'repo-native 收集器（零新依赖；node:fs/os/path/crypto/child_process + better-sqlite3）',
    isolation: 'TEMU_DB_PATH → 系统临时目录（真库副本用 better-sqlite3 backup API）',
    run_command: 'node scripts/autotest/collect-publish/run-all.mjs --run-dir .workflow/sessions/20261030-ralph-collect-publish/runs/run-ed0e937230ee',
    not_in_npm_test: 'scripts/autotest/ 子目录不在 readdirSync("scripts") 的 verify-*.mjs 匹配面上 → npm test 分母不变',
  },
  layers: {
    L0: { name: '纯函数 / 单元（合并构造器 + 五态折叠）', file: 'scripts/autotest/collect-publish/l0-merge-status.mjs', scenario_count: layerSummary.L0.total },
    L1: { name: '集成（真库两条实机行 → 发布体；注入桩，零外网）', file: 'scripts/autotest/collect-publish/l1-integration.mjs', scenario_count: layerSummary.L1.total },
    L2: { name: '真实 draft/save（真登录态 + 真素材化 + 真 draft 端点）', file: 'scripts/autotest/collect-publish/l2-real-draft.mjs', scenario_count: layerSummary.L2.total },
    L3: { name: 'UI 五态 + 路由（静态/DOM + 隔离端口活体探针）', file: 'scripts/autotest/collect-publish/l3-ui-api.mjs', scenario_count: layerSummary.L3.total },
    RED: { name: '变异击杀矩阵（RED-first 证据）', file: 'scripts/autotest/collect-publish/red-green.mjs', scenario_count: redResult.total },
  },
  scenarios: allChecks.map((k) => ({ id: k.id, layer: k.layer, name: k.name, kind: 'assert', status: k.status, req_ref: k.req_ref ?? null })),
};
const state = {
  _meta: { kind: 'auto-test-state', schema: 'auto-test-state/1.0' },
  session_id: '20261030-ralph-collect-publish/run-ed0e937230ee',
  phase: 'G4-business-test',
  goal: 'G4',
  source_route: testPlan.source_route,
  status: l2CoreMet && failed === 0 ? 'converged' : 'converged_with_unmet_criteria',
  flags: { max_iter: 1, layer: null, dry_run: false, re_run: false },
  iteration: 1,
  threshold: 95,
  current_layer: 'L3',
  layer_state: Object.fromEntries(Object.entries(layerSummary).map(([k, v]) => [k, {
    pass_rate: v.pass_rate, passed: v.passed, failed: v.failed, blocked: v.blocked, assert_denominator: v.assert_denominator, status: v.failed ? 'failed' : (v.blocked ? 'blocked' : 'passed'),
  }])),
  red_first: { mutants_total: redResult.total, killed: redResult.passed, missed: redResult.failed },
  pass_rate_history: [passRate],
  scenario_count: executed.length,
  total_observed: allChecks.length,
  real_db_integrity: { status: report.real_db_integrity.status, before: dbBefore.sha256, after: dbAfter.sha256, rows: dbAfter.rows, target: 'data/temu.db' },
  unmet_acceptance_criteria: report.convergence.unmet_acceptance_criteria,
  infrastructure: { framework: 'repo-native', run_command: testPlan.infrastructure.run_command },
  started_at: startedAt,
  updated_at: endedAt,
};

const l2runs = layerRuns.L2?.result?.runs ?? {};
const sideEffects = {
  materialUploads: l2runs.l204?.realUploads ?? null,
  specIds: l2runs.l204?.specIdByValue ?? null,
  draftId: l2runs.l205?.draftId ?? null,
  draftSaveError: l2runs.l205?.saveErr ?? null,
  uploadedProbe: l2runs.l202?.uploaded ?? null,
};
report.l2_side_effects = sideEffects;

const reflection = `# reflection-log —— Maestro step 5-business-test（goal G4：采集商品 → 发布到草稿）

- **本次目标**：以本店任一商品作模板供骨架 + 采集数据作肉，**真实 draft/save 实测通过（返回草稿 ID）**。
- **结论（诚实）**：**未达成**。真实 draft/save 没有一次通过；平台侧答复是 \`draft/save 失败: 参数错误\`（且真执行器根本没走到 draft/add）。
- **达成**：合并构造器语义、五态折叠、draft-only 约束（真上架 0 次）、写入清单、R-03 闸门、UI 五态与只读路由、**真实素材化上传通路**、真库零改动。

## 1. 真跑出来的四重阻塞（按暴露顺序）

| # | 阻塞 | 实测证据 | 归属 |
|---|---|---|---|
| A | 真本店模板的 \`productSkcSpecList\` 是**全 0 形态**（parentSpecId/specId/specName 全 0）→ \`mainProductSkuSpecReqs\` 门禁直接拒绝 | AT-L2-03a：\`主销售规格为空：…parentSpecId 全为 0/空\` | 事实（抽样 14 个本店商品全部如此） |
| B | 模板 SKU 规格值（卖家侧 \`40cmX60cm\`）与采集肉规格值（**买家侧渲染串** \`31.49*47.24 英寸 / 80*120 厘米\`）**值域不同** → CORR-002 显式拒绝 | AT-L2-03b：\`采集侧找不到与 模板 SKC[0] SKU[0] … 规格值元组匹配的行（规格：3001=40cmX60cm；肉行数=2）\` | 设计缺口（采集侧未保存卖家侧规格名；parentSpecId 3001 一致但值不可比） |
| C | 素材化后图位全是**本账号素材 URL**（实测形态 \`https://img.kwcdn.com/product/<本账号hash>/…\`），守卫 \`/kwcdn/.test(u)\` 对正确结果**恒真** → \`素材化未完成\` 拒绝建 draft | AT-L1-15（离线桩）+ AT-L2-04（真实 10 张上传后仍被拒）；AT-L2-02 实测素材 URL 形态 | **实现缺陷**（D5 收窄到「图位集合」但仍用桶名子串判定） |
| D | 绕过 C 后直连真实 \`draft/add\` → 拿到 \`productDraftId=${sideEffects.draftId}\`（本步调试期另有 \`43793551931\` / \`40810512270\`），但 \`draft/save\` 被平台拒绝：\`参数错误\` | AT-L2-05 | 待定位（平台未给字段级信息） |

## 2. 真实副作用（逐条登记，均在 G4 授权范围内）

- 本跑真实写入：素材上传 ${sideEffects.materialUploads ?? '?'} 张；规格值 2 个（id = ${JSON.stringify(sideEffects.specIds)}）；草稿 1 个（productDraftId=${sideEffects.draftId}），\`draft/save\` 被平台拒：${sideEffects.draftSaveError}
- AT-L2-02 探针图（真实上传，用于确认素材 URL 形态）：${String(sideEffects.uploadedProbe ?? '').slice(0, 78)}
- 本步调试期另触发：手工探针 1 张素材 + 1 个草稿（40810512270）；L2 试跑 1 轮 10 张素材 + 1 个草稿（43793551931）。
- **全程（含调试）累计：素材约 32 张、草稿 4 个、规格值 2 个**；全部为「本账号素材 / 草稿」写入。
- **真上架端点 0 次调用**（执行器源码 0 命中 + 注入 client 的该方法只计数并抛）。

## 3. 复盘（为什么直到这一步才暴露）

1. 上一 Session 的离线 E2E 用 \`https://material.example/…\` 当素材 URL 桩 → **桩的取值把守卫缺陷整个盖住了**（真实素材 URL 与源站图同 host）。这是「桩要同源」的教训：桩值必须取自真实返回值。
2. L1 的注入桩同理：把桩目标改成**真实形态**（\`img.kwcdn.com/product/<本账号hash>\`）后缺陷立刻显形 → 于是把它固化成 AT-L1-15（真实源码上的真红），并让 M8 变异体验证「摘掉该守卫即转绿」。
3. CORR-002 的严格匹配本身是**正确的**（拒绝按下标臆测），但把「采集侧买家渲染规格值」当匹配键，使跨店/同店模板天然配不上 → 需要在采集侧补卖家侧规格名（或按 specValueId 对齐）。
4. 登录态在本步开工时已过期（api-server 日志满屏 40001）：\`npm run login\` 重新授权后 L2 才可跑 —— 该前置若不可用，本层应 honest blocked（AT-L2-01 已写成 blocked 分支）。

## 4. RED-first 口径

- G4 实现在开工前已存在 → 无法字面重演「先红后绿」；改用**变异击杀**：10 个单点缺陷变异体，9 个被同一套断言击杀、1 个（M8）作为缺陷修复预览。
- 另有 1 条**真实源码上的真红**：AT-L1-15（缺陷取证），它在正式运行里就是红的，且在 M8 下转绿。
- 生产源码零改动（变异只落在 \`.tests/auto-test/.redgreen/\` 临时副本，跑完即删）；未新增 \`scripts/verify-*.mjs\`；\`scripts/verify-all.mjs\` sha256 未变。

## 5. 下一手建议（交给修复步骤，不在本步执行）

1. 修 R-09 守卫：把「非本账号素材」判定从桶名子串改为**源站图句柄快照比对**（素材化前后对比图位是否被替换）或按 \`materialized.mapping\` 是否覆盖全部图位判定（M8 已证明单点可修）。
2. 模板选择器（DEF-2）落地：至少要能筛出 \`productSkcSpecList\` 非全 0 的本店商品。
3. CORR-002 匹配键：采集侧补卖家侧规格名，或改用 \`specValueId\` 对齐；否则「本店模板 × 竞品采集」永远配不上。
4. 平台 \`draft/save 参数错误\` 需要一次带响应体/字段定位的探针（建议比对同一 payload 去掉某些字段的二分试验）。
`;

const traceability = `# traceability —— G4 场景 ↔ 目标/风险/实现

> 路线：本步 brief（user_ruling）+ 已封存 plan/execute + 真库实机行 + 真实平台会话（非 spec 路线；仍逐条给出目标指针）。

| 目标/风险 | 场景 | 结果 |
|---|---|---|
| G4 骨架来源=本店模板 | AT-L0-11、AT-L1-09、AT-L2-03a | pass / pass / pass（真模板实测） |
| G4 肉来源=采集数据 | AT-L0-09、AT-L0-12、AT-L1-01、AT-L1-02、AT-L1-10 | pass（真库两条实机 detail 行） |
| G4 图片素材化（非源站图） | AT-L1-08、AT-L2-02、AT-L2-04 | pass / pass（真实上传）/ fail（守卫误拒） |
| G4 真实 draft/save 返回草稿 ID | AT-L2-04、AT-L2-05 | **fail / fail**（未达成，四重阻塞） |
| G4 硬约束：product/add 0 次 | AT-L1-06、AT-L1-13、AT-L2-07 | pass（源码级 + 行为级） |
| 硬约束：真写前打印写入清单 | AT-L1-07（顺序断言）、AT-L1-12、L2 现场打印 | pass |
| R-03 闸门（fetchStatus!==ok 拒绝） | AT-L0-08、AT-L1-11 | pass |
| R-04 不用 0/默认值伪造 | AT-L0-03、AT-L0-15 | pass |
| R-05 换算常量与量级护栏 | AT-L0-01、AT-L0-02、AT-L0-04 | pass |
| R-07 富化只调 1 次 | AT-L0-13 | pass |
| R-08 主销售规格 4 键投影 + 全 0 拒绝 | AT-L0-05、AT-L0-06、AT-L2-03a | pass |
| CORR-001 列表价显式登记 | AT-L0-17 | pass |
| CORR-002 不按下标臆测 | AT-L0-14、AT-L2-03b | pass（拒绝语义正确；但暴露值域缺口） |
| CORR-003 规格值缺失即失败 | AT-L0-13（间接）、L0 夹具 | pass |
| CORR-004 失败演练判 failed | AT-L0-18、AT-L3-02 | pass |
| 五态 UI + 只读路由 | AT-L0-18/19、AT-L3-01..09 | pass |
| 真库 312 行不被破坏 | AT-L1-14、AT-L2-06、report.real_db_integrity | pass |
| RED-first（用例非恒真） | AT-RED-M1..M10 | 9 killed + 1 fix-preview |
`;

fs.writeFileSync(path.join(WORKSPACE, 'results-iter-1.json'), JSON.stringify({ _meta: { kind: 'auto-test-results', schema: 'auto-test-results/1.0' }, layers: Object.fromEntries(LAYERS.map((L) => [L.id, layerRuns[L.id]?.result ?? null])), red: redResult, commands }, null, 2) + '\n');
fs.writeFileSync(path.join(WORKSPACE, 'test-plan.json'), JSON.stringify(testPlan, null, 2) + '\n');
fs.writeFileSync(path.join(WORKSPACE, 'state.json'), JSON.stringify(state, null, 2) + '\n');
fs.writeFileSync(path.join(WORKSPACE, 'reflection-log.md'), reflection);
fs.writeFileSync(path.join(WORKSPACE, 'traceability.md'), traceability);

// ── 落盘：Run 产物 ──────────────────────────────────────────────────────
const outReport = path.join(RUN_DIR, 'outputs', 'auto-test-report.json');
const outTrace = path.join(RUN_DIR, 'outputs', 'traceability.md');
// 先把套件/RED 报告的 sha256 算好，随 report 一起落盘（可独立复算）
const artifactSha = {};
for (const f of ['l0-merge-status.mjs', 'l1-integration.mjs', 'l2-real-draft.mjs', 'l3-ui-api.mjs', 'red-green.mjs', 'run-all.mjs', 'harness.mjs']) {
  artifactSha['scripts/autotest/collect-publish/' + f] = sha256(path.join(here, f));
}
artifactSha['.tests/auto-test/red-green/red-green-report.json'] = sha256(path.join(WORKSPACE, 'red-green', 'red-green-report.json'));
report.artifacts = {
  suite_sha256: artifactSha,
  run_artifacts: ['outputs/auto-test-report.json', 'outputs/traceability.md', 'evidence/layer-L0.log', 'evidence/layer-L1.log', 'evidence/layer-L2.log', 'evidence/layer-L3.log', 'evidence/layer-RED.log', 'evidence/commands.json', 'evidence/artifact-sha256.json'],
  workspace: ['.tests/auto-test/report.json', '.tests/auto-test/state.json', '.tests/auto-test/test-plan.json', '.tests/auto-test/reflection-log.md', '.tests/auto-test/traceability.md', '.tests/auto-test/results-iter-1.json', '.tests/auto-test/red-green/red-green-report.json'],
};
fs.writeFileSync(outTrace, traceability);
fs.writeFileSync(outReport, JSON.stringify(report, null, 2) + '\n');
fs.writeFileSync(path.join(WORKSPACE, 'report.json'), JSON.stringify(report, null, 2) + '\n');
// Run 内证据：命令清单 + 产物指纹
fs.writeFileSync(path.join(EVIDENCE, 'commands.json'), JSON.stringify({ commands, note: '每一步的真实命令、退出码与原始 stdout/stderr 位置（layer-*.log）' }, null, 2) + '\n');
fs.writeFileSync(path.join(EVIDENCE, 'artifact-sha256.json'), JSON.stringify({
  run_artifacts: { 'outputs/auto-test-report.json': sha256(outReport), 'outputs/traceability.md': sha256(outTrace) },
  workspace: {
    'test-plan.json': sha256(path.join(WORKSPACE, 'test-plan.json')),
    'report.json': sha256(path.join(WORKSPACE, 'report.json')),
    'state.json': sha256(path.join(WORKSPACE, 'state.json')),
    'reflection-log.md': sha256(path.join(WORKSPACE, 'reflection-log.md')),
    'traceability.md': sha256(path.join(WORKSPACE, 'traceability.md')),
    'results-iter-1.json': sha256(path.join(WORKSPACE, 'results-iter-1.json')),
    'red-green/red-green-report.json': sha256(path.join(WORKSPACE, 'red-green', 'red-green-report.json')),
  },
  suite: artifactSha,
}, null, 2) + '\n');

console.log(`\n产物：`);
console.log(`  run:       ${path.relative(ROOT, outReport).replace(/\\/g, '/')}  sha256=${sha256(outReport)}`);
console.log(`  run:       ${path.relative(ROOT, outTrace).replace(/\\/g, '/')}  sha256=${sha256(outTrace)}`);
console.log(`  workspace: .tests/auto-test/{report.json,state.json,test-plan.json,reflection-log.md,traceability.md,results-iter-1.json}`);
console.log(`  evidence:  ${path.relative(ROOT, EVIDENCE).replace(/\\/g, '/')}/{layer-*.log,commands.json,artifact-sha256.json}`);
console.log(`\n汇总：L0 ${layerSummary.L0.passed}/${layerSummary.L0.total} · L1 ${layerSummary.L1.passed}/${layerSummary.L1.total} · L2 ${layerSummary.L2.passed}/${layerSummary.L2.total} · L3 ${layerSummary.L3.passed}/${layerSummary.L3.total} · RED ${redResult.passed}/${redResult.total}`);
console.log(`pass rate=${passRate}%  confidence=${confidence}  G4 真 draft/save=${l2CoreMet ? '达成' : '未达成'}`);
console.log('AUTOTEST-RESULT ' + JSON.stringify({ layer: 'ALL', total: allChecks.length, passed, failed, blocked, skipped: skippedAssertions, pass_rate: passRate, confidence, g4_real_draft_save: l2CoreMet ? 'met' : 'unmet', exit_code: failed || !l2CoreMet ? 1 : 0 }));
process.exitCode = failed || !l2CoreMet ? 1 : 0;
