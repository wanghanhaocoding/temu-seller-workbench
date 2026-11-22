/**
 * RED-first 证据驱动 —— **变异击杀矩阵（mutation kill matrix）**
 *
 * 为什么不是「先跑红再跑绿」的字面重演：G4 的实现（publish-template-merge / publish-status /
 * publish-from-collect-task / 采集页）在本步开工前**已经存在**，因此无法把时间倒回「实现尚未落地」。
 * 可复算、不可作弊的 RED 口径是：把被测实现复制到临时目录，**单点注入缺陷**（不碰生产源码），
 * 用同一套断言跑变异体 —— 该缺陷对应的用例必须变红。这直接证明：
 *   · 用例不是恒真/空断言（否则变异体也会全绿）；
 *   · 每条用例与其声明的实现语义**绑定**（可定位到具体行为）。
 * 真实源码上的 GREEN = 各层正式运行（本驱动会为每个变异体的对应层同时跑一次真实源码基线做对照）。
 *
 * 另外：`AT-L1-15`/`AT-L1-16` 是 R-09 守卫的**承重面对**（15 = 正确结果不得误拒；16 = 不完整结果必须拒绝）；
 * `M8` 变异体掏空该守卫的判据 → `AT-L1-16` 必须转红（证明新判据承重）。
 *
 * 运行：node scripts/autotest/collect-publish/red-green.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './harness.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git']);

function copyTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const s = path.join(srcDir, e.name);
    const d = path.join(dstDir, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

const MUTATIONS = [
  {
    id: 'M1', suite: 'l0-merge-status.mjs', expectFail: ['AT-L0-18'],
    why: 'publish-status：dryRun 分支去掉 ok 判定（CORR-004 失败优先被破坏）',
    edits: [{
      file: 'server/publish-status.mjs',
      from: "    const state = dryRun\n      ? (ok ? 'dry_run' : 'failed')\n      : ok ? 'drafted' : skipped ? 'skipped' : 'failed';",
      to: "    const state = dryRun\n      ? 'dry_run'\n      : ok ? 'drafted' : skipped ? 'skipped' : 'failed';",
    }],
  },
  {
    id: 'M2', suite: 'l0-merge-status.mjs', expectFail: ['AT-L0-14'],
    why: 'merge：matchMeatRowForSku 去掉「匹配不上即失败」，退回按下标取（CORR-002 被破坏）',
    edits: [{
      file: 'server/publish-template-merge.mjs',
      from: "    throw new Error('采集侧找不到与 ' + where + ' 规格值元组匹配的行（规格：' + desc + '；肉行数=' + meatRows.length + '）—— 拒绝按下标映射，CORR-002');",
      to: "    return meatRows[0]; // mutant M2：按下标臆测",
    }],
  },
  {
    id: 'M3', suite: 'l0-merge-status.mjs', expectFail: ['AT-L0-01', 'AT-L0-02'],
    why: 'merge：重量换算常量 1000 → 1（单位换算被破坏）',
    edits: [{
      file: 'server/publish-template-merge.mjs',
      from: "export const CONVERSION_FACTORS = Object.freeze({ price: 100, volume: 10, weight: 1000 });",
      to: "export const CONVERSION_FACTORS = Object.freeze({ price: 100, volume: 10, weight: 1 });",
    }],
  },
  {
    id: 'M4', suite: 'l0-merge-status.mjs', expectFail: ['AT-L0-10'],
    why: 'merge：assertAuthoritativeSkcSkuShape 直接 return（SKC/SKU 键集门禁被摘除）',
    edits: [{
      file: 'server/publish-template-merge.mjs',
      from: "export function assertAuthoritativeSkcSkuShape(skcReqs, { mallType = 0 } = {}) {\n  const skuAllowed = new Set([...AUTHORITATIVE_SKU_KEYS,",
      to: "export function assertAuthoritativeSkcSkuShape(skcReqs, { mallType = 0 } = {}) {\n  return; // mutant M4：门禁失效\n  const skuAllowed = new Set([...AUTHORITATIVE_SKU_KEYS,",
    }],
  },
  {
    id: 'M5', suite: 'l0-merge-status.mjs', expectFail: ['AT-L0-06'],
    why: 'merge：去掉主销售规格「列表缺失 → 显式拒绝」闸门（R-08 被破坏；全 0 占位本就应透传，不再作为变异点）',
    edits: [{
      file: 'server/publish-template-merge.mjs',
      from: "  if (out.length === 0) {\n    throw new Error('主销售规格为空：模板商品 productSkcSpecList 缺失（R-08）');\n  }",
      to: "  // mutant M5：丢掉列表缺失的显式拒绝（R-08 被破坏）",
    }],
  },
  {
    id: 'M6', suite: 'l1-integration.mjs', expectFail: ['AT-L1-06', 'AT-L1-13'],
    why: 'executor：在 draft/save 之后补一次平台**真上架**调用（draft-only 硬约束被破坏）',
    edits: [{
      file: 'server/publish-from-collect-task.mjs',
      from: "      await client.draftSave(payload);\n      return { ok: true, message: '已存草稿 ' + draftId + '（未做真发布）：' + lines2.join(' | ') };",
      to: "      await client.draftSave(payload);\n      await client.productAdd(payload); // mutant M6：越界到真发布\n      return { ok: true, message: '已存草稿 ' + draftId + '（未做真发布）：' + lines2.join(' | ') };",
    }],
  },
  {
    id: 'M7', suite: 'l1-integration.mjs', expectFail: ['AT-L1-11'],
    why: 'executor + merge：同时摘掉两道 R-03（fetchStatus!==ok）闸门',
    edits: [
      {
        file: 'server/publish-template-merge.mjs',
        from: "  if (envelope.fetchStatus !== 'ok') {",
        to: "  if (false && envelope.fetchStatus !== 'ok') { // mutant M7a",
      },
      {
        file: 'server/publish-from-collect-task.mjs',
        from: "    if (meatFetchStatus !== null && meatFetchStatus !== 'ok') {",
        to: "    if (false && meatFetchStatus !== null && meatFetchStatus !== 'ok') { // mutant M7b",
      },
    ],
  },
  {
    id: 'M8', suite: 'l1-integration.mjs', expectFail: ['AT-L1-16'],
    why: 'executor：掏空 R-09 新守卫（把「图位未被 materialized.mapping 全覆盖」判据置为假）→ 素材化不完整也不再拒绝',
    edits: [{
      file: 'server/publish-from-collect-task.mjs',
      from: "      if (mat.replaced < mat.totalHandles || unbacked.length) {",
      to: "      if (false && (mat.replaced < mat.totalHandles || unbacked.length)) { // mutant M8",
    }],
  },
  {
    id: 'M9', suite: 'l3-ui-api.mjs', expectFail: ['AT-L3-05', 'AT-L3-06'],
    why: 'UI：成功态文案被改成「已发布」（draft-only 口径被破坏）',
    edits: [{
      file: 'src/views/collect/index.vue',
      from: "  drafted: { color: 'green', text: '已建草稿（draft，待人类授权真发布）' },",
      to: "  drafted: { color: 'green', text: '已发布' }, // mutant M9",
    }],
  },
  {
    id: 'M10', suite: 'l3-ui-api.mjs', expectFail: ['AT-L3-09', 'AT-L3-05'],
    why: 'UI：删掉 skipped 态（前后端五态枚举不一致）',
    edits: [{
      file: 'src/views/collect/index.vue',
      from: "  skipped: { color: 'orange', text: '已跳过' },\n",
      to: '',
    }],
  },
];

const results = [];
// 变异体目录必须**留在仓库内**（否则 ESM 解析不到 node_modules 里的 better-sqlite3 等依赖）
const tmpRoot = path.join(ROOT, '.tests', 'auto-test', '.redgreen');
fs.rmSync(tmpRoot, { recursive: true, force: true });
fs.mkdirSync(tmpRoot, { recursive: true });
const logDir = path.join(ROOT, '.tests', 'auto-test', 'red-green');
fs.mkdirSync(logDir, { recursive: true });

/** 跑一个层套件，返回 { exitCode, result(解析后的 AUTOTEST-RESULT), log } */
function runSuite(suite, srcDir) {
  const env = { ...process.env };
  delete env.TEMU_DB_PATH;
  if (srcDir) env.AUTOTEST_SRC_DIR = srcDir;
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'autotest', 'collect-publish', suite)], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 600_000,
  });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  const line = out.split('\n').filter((l) => l.startsWith('AUTOTEST-RESULT ')).pop();
  let parsed = null;
  try { parsed = line ? JSON.parse(line.slice('AUTOTEST-RESULT '.length)) : null; } catch { parsed = null; }
  return { exitCode: r.status, result: parsed, log: out };
}

/** 真实源码基线（GREEN 参照）：按 suite 缓存 */
const baseline = {};
function baselineOf(suite) {
  if (!baseline[suite]) {
    const r = runSuite(suite, null);
    baseline[suite] = r;
    fs.writeFileSync(path.join(logDir, `baseline-${suite}.log`), r.log);
  }
  return baseline[suite];
}

for (const m of MUTATIONS) {
  const dir = path.join(tmpRoot, m.id);
  copyTree(path.join(ROOT, 'server'), path.join(dir, 'server'));
  copyTree(path.join(ROOT, 'src'), path.join(dir, 'src'));
  const applied = [];
  let applyErr = '';
  for (const e of m.edits) {
    const f = path.join(dir, e.file);
    const before = fs.readFileSync(f, 'utf8');
    // 变体源文件在 Windows 上是 CRLF，而变体的 from 串用 LF 书写 —— 两侧统一成 LF 再比，
    // 否则多行变异体一律 not-applied（M4/M5/M6/M10 曾因此假阴性）。
    const hay = before.replace(/\r\n/g, '\n');
    const needle = String(e.from).replace(/\r\n/g, '\n');
    if (!hay.includes(needle)) { applyErr = `变异未生效（源文本未命中）：${e.file}`; break; }
    fs.writeFileSync(f, hay.replace(needle, String(e.to).replace(/\r\n/g, '\n')));
    applied.push(e.file);
  }
  const base = baselineOf(m.suite);
  const baseStatus = (id) => base.result?.checks?.find((k) => k.id === id)?.status ?? 'missing';
  let out = null;
  if (!applyErr) {
    out = runSuite(m.suite, dir);
    fs.writeFileSync(path.join(logDir, `${m.id}-${m.suite}.log`), out.log);
  }
  const statusOf = (id) => out?.result?.checks?.find((k) => k.id === id)?.status ?? 'missing';
  const killed = (m.expectFail ?? []).filter((id) => statusOf(id) === 'fail');
  const baselineGreen = (m.expectFail ?? []).filter((id) => baseStatus(id) === 'pass');
  const fixFlipped = m.fixPreview ? statusOf(m.fixPreview) === 'pass' && baseStatus(m.fixPreview) === 'fail' : null;
  const ok = applyErr
    ? false
    : m.fixPreview
      ? fixFlipped === true
      : killed.length === (m.expectFail ?? []).length && baselineGreen.length === (m.expectFail ?? []).length;
  results.push({
    mutant: m.id,
    suite: m.suite,
    why: m.why,
    mutatedFiles: applied,
    apply_error: applyErr || null,
    expected_fail: m.expectFail ?? [],
    actual_killed: killed,
    baseline_pass: baselineGreen,
    fix_preview_flipped: fixFlipped,
    verdict: ok ? 'killed' : (applyErr ? 'not-applied' : 'missed'),
    mutant_exit: out?.exitCode ?? null,
    detail: (m.expectFail ?? []).map((id) => `${id}: baseline=${baseStatus(id)} mutant=${statusOf(id)}`).join(' | ')
      + (m.fixPreview ? ` || ${m.fixPreview}: baseline=${baseStatus(m.fixPreview)} mutant=${statusOf(m.fixPreview)}` : ''),
  });
  console.log(`  ${ok ? '✅' : '❌'} [${m.id}] ${m.why} → ${results[results.length - 1].verdict}` +
    `（期望击杀 ${(m.expectFail ?? []).join(',') || '∅'}；实际击杀 ${killed.join(',') || '∅'}${m.fixPreview ? `；修复预览 ${m.fixPreview} ${fixFlipped ? '转绿' : '未转绿'}` : ''}）`);
}

const killMatrix = results.filter((r) => !r.fix_preview_flipped && r.verdict === 'killed').length;
const missed = results.filter((r) => r.verdict === 'missed');
const notApplied = results.filter((r) => r.verdict === 'not-applied');
const payload = {
  layer: 'RED',
  total: results.length,
  passed: results.filter((r) => r.verdict === 'killed' || r.fix_preview_flipped === true).length,
  failed: missed.length + notApplied.length,
  blocked: 0,
  skipped: 0,
  checks: results.map((r) => ({
    id: 'AT-RED-' + r.mutant,
    name: `${r.mutant} ${r.why}`,
    status: r.verdict === 'killed' || r.fix_preview_flipped === true ? 'pass' : 'fail',
    detail: r.detail,
    req_ref: r.suite,
  })),
  mutants: results,
  killMatrix,
  baseline: Object.fromEntries(Object.entries(baseline).map(([k, v]) => [k, { exitCode: v.exitCode, passed: v.result?.passed, failed: v.result?.failed, total: v.result?.total }])),
  note: 'RED 口径 = 变异击杀：同一套断言在「单点注入缺陷」的副本上必须变红；GREEN = 真实源码上的各层正式运行',
};
fs.writeFileSync(path.join(logDir, 'red-green-report.json'), JSON.stringify(payload, null, 2) + '\n');
fs.rmSync(tmpRoot, { recursive: true, force: true }); // 变异体副本用完即删（生产源码从未被改动）
console.log(`  ── RED（变异击杀）：killed=${killMatrix} missed=${missed.length} not-applied=${notApplied.length}（共 ${results.length} 个变异体）`);
console.log('AUTOTEST-RESULT ' + JSON.stringify(payload));
process.exitCode = payload.failed ? 1 : 0;
