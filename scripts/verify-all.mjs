#!/usr/bin/env node
/**
 * 统一验证入口（`npm test` → 本脚本）
 *
 * 为什么要有它：G4 的回归用例必须收成**一个入口**，而不是另起一套平行的验证体系。
 * 入口自己发现 `scripts/verify-*.mjs`（排除自身），所以以后新增验证脚本会被自动纳入，
 * 不需要维护第二份「要跑哪些脚本」的清单；REQUIRED_MANIFEST 则负责守住基座不被漏跑/误删。
 *
 * 只读 + 不联网 + 零新依赖（只用 node:fs / node:os / node:path / node:child_process）。
 *
 * 行为：
 *   1) 自发现        readdirSync('scripts') → /^verify-.*\.mjs$/ → 排除自身 → 字典序
 *   2) 清单守护      REQUIRED_MANIFEST（既有 5 个 + 本侧 3 个 + 账号池 1 个 + 商品库 1 个）任一缺失 → `缺少验证脚本：<名>` + exit 1
 *   3) 串行执行      spawnSync(process.execPath, [脚本])，单步 300s 超时；
 *                    **串行**是因为这些脚本会写同一 sqlite 的 task_log/task_config（并行互相干扰），
 *                    也会抢 data/pod/_verify_ 临时目录；
 *                    **库隔离**：env.TEMU_DB_PATH 指向系统临时目录，真实库 data/my-products.db 不被写
 *                    （server/product-db.mjs 用 `process.env.TEMU_DB_PATH ?? data/my-products.db`）；
 *   4) 报告与退出码  写 data/evidence/verify-report.json；全绿末行 `全部验证通过：<pass>/<total>`；
 *                    有失败 → 打印 `<script> exit=<code>` + 该脚本 stdout 末 12 行，
 *                    末行 `验证失败：<fail>/<total>（详见 data/evidence/verify-report.json）` 并 exit 1
 *   5) 产物齐备断言  六份证据产物（AC-DOD-03）：前五份缺失即失败（exit 1）；
 *                    data/evidence/desktop-dryrun-e2e.json 由 `npm run desktop:e2e` 产出，缺失只打印
 *                    ⚠ 告警、不改变退出码 → 保证 `npm test` 可独立跑绿
 *   6) --list        只列出发现到的脚本名（一行一个，无前缀）并 exit 0，不执行任何脚本
 *
 * 本入口只写一个文件：data/evidence/verify-report.json（不写 docs/contracts，也不碰真实库）。
 *
 * 确定性说明：verify-report.json 的键一律字典序、无时间戳，**唯一**非确定字段是每个脚本的
 * `ms`（真实运行耗时）与 stdout `tail`（子脚本自己的输出，例如临时库路径里带 pid）。
 * 本任务的幂等口径是收敛准则 5：连续两次 `npm test` 均退出码 0。
 *
 * 退出方式：`process.exitCode = main()` —— 不用 `process.exit()`，否则 stdout 走管道（`| sort`）
 * 时异步写可能被截断，把聚合末行吞掉。
 *
 * 运行：node scripts/verify-all.mjs [--list]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'scripts');
const EVIDENCE_DIR = path.join(ROOT, 'data', 'evidence');
const REPORT_REL = 'data/evidence/verify-report.json';
const SELF = 'verify-all.mjs';
/** 单步超时：300s（不许放宽成无限；超时即失败） */
const STEP_TIMEOUT_MS = 300_000;
/** 报告里保留的 stdout 末行数 */
const TAIL_LINES = 12;

/** 清单守护：既有 5 个 + 本侧 3 个 + 账号池 1 个 + 采集迁移 1 个 + 下架插件 1 个 + 后端新鲜度 1 个必须齐备（少一个就红） */
const REQUIRED_MANIFEST = [
  'verify-docs.mjs',
  'verify-offline-task.mjs',
  'verify-new-tasks.mjs',
  'verify-cutout-task.mjs',
  'verify-pod-image.mjs',
  'verify-pod-workbench.mjs',
  'verify-contract-alignment.mjs',
  'verify-logs-evidence.mjs',
  'verify-security-boundary.mjs',
  'verify-accounts.mjs',
  'verify-product-db.mjs',
  'verify-collect-carousel.mjs',
  'verify-throttle.mjs',
  'verify-publish-meat.mjs',
  'verify-taojin-collect-import.mjs',
  'verify-server-fresh.mjs',
];

/** 六份证据产物（AC-DOD-03）：前五份缺失即失败；desktop 那份只告警 */
const ARTIFACTS = [
  { file: 'data/evidence/contract-alignment.json', required: true, producedBy: 'scripts/verify-contract-alignment.mjs' },
  { file: 'data/evidence/logs-comparison.json', required: true, producedBy: 'scripts/verify-logs-evidence.mjs' },
  { file: 'data/evidence/security-boundary.json', required: true, producedBy: 'scripts/verify-security-boundary.mjs' },
  { file: 'data/evidence/g2-deviations.json', required: true, producedBy: 'scripts/verify-g2-deviations.mjs' },
  { file: 'data/evidence/verify-report.json', required: true, producedBy: 'scripts/verify-all.mjs（本入口写入）' },
  { file: 'data/evidence/desktop-dryrun-e2e.json', required: false, producedBy: 'npm run desktop:e2e' }, // 不在本入口的脚本清单里：缺失只告警
];

/** 产物齐备断言：返回缺失的必需产物数（desktop 那份只告警，不改退出码） */
function checkArtifacts() {
  let missing = 0;
  const alreadyReported = new Set();
  // 第一遍：id 自写的 report 留给第二遍（写完才有）
  for (const a of ARTIFACTS) {
    if (a.file === REPORT_REL) continue;
    if (fs.existsSync(path.join(ROOT, a.file))) continue;
    if (!a.required) {
      console.log(`⚠ 未生成 ${a.file}（需先跑 ${a.producedBy}）`);
      continue;
    }
    console.log(`缺少产物：${a.file}（应由 ${a.producedBy} 产出）`);
    alreadyReported.add(a.file);
    missing++;
  }
  // 第二遍：覆盖全部必需产物（含本入口自己写出的 report）
  for (const a of ARTIFACTS) {
    if (!a.required || alreadyReported.has(a.file)) continue;
    if (fs.existsSync(path.join(ROOT, a.file))) continue;
    console.log(`缺少产物：${a.file}（应由 ${a.producedBy} 产出）`);
    missing++;
  }
  return missing;
}

function main() {
  // ── 1) 自发现：以后新增 scripts/verify-*.mjs 会被自动纳入 ────────────
  const found = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((f) => /^verify-.*\.mjs$/.test(f) && f !== SELF) // 排除自身，防自递归
    .sort();

  // ── 2) 清单守护 ─────────────────────────────────────────────────────
  const missingScripts = REQUIRED_MANIFEST.filter((f) => !found.includes(f));
  if (missingScripts.length) {
    for (const m of missingScripts) console.error(`缺少验证脚本：${m}`);
    return 1;
  }

  // ── 6) --list：只看清单，不跑任何脚本 ───────────────────────────────
  if (process.argv.includes('--list')) {
    for (const f of found) console.log(f);
    return 0;
  }

  console.log(`统一验证入口：发现 ${found.length} 个验证脚本（清单守护 ${REQUIRED_MANIFEST.length} 个）`);
  console.log(`逐脚本串行执行（单步超时 ${STEP_TIMEOUT_MS / 1000}s，TEMU_DB_PATH → tmpdir 隔离，真实库 data/my-products.db 不受影响）\n`);

  // ── 3) 串行执行 ─────────────────────────────────────────────────────
  const results = [];
  for (const [i, f] of found.entries()) {
    const abs = path.join(SCRIPTS_DIR, f);
    const tmpDb = path.join(os.tmpdir(), `verify-all-${f.replace(/\W+/g, '_')}.db`);
    console.log(`▶ [${i + 1}/${found.length}] ${f}`);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [abs], {
      cwd: ROOT,
      timeout: STEP_TIMEOUT_MS, // 超时即失败，不放宽
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, TEMU_DB_PATH: tmpDb }, // 库隔离：绝不碰 data/my-products.db
    });
    const ms = Date.now() - t0;

    let exitCode = r.status;
    if (r.error) {
      exitCode = r.error.code === 'ETIMEDOUT' ? 124 : 125;
      console.error(`  ✗ 子进程异常：${r.error.code ?? r.error.message}`);
    } else if (exitCode === null) {
      exitCode = 126; // 被信号终止
      console.error(`  ✗ 子进程被信号终止：${r.signal}`);
    }

    const stdout = r.stdout ?? '';
    const stderr = r.stderr ?? '';
    if (stdout) process.stdout.write(stdout.endsWith('\n') ? stdout : stdout + '\n');
    if (stderr) process.stderr.write(stderr.endsWith('\n') ? stderr : stderr + '\n');

    const tail = stdout.split('\n').filter((l) => l.trim() !== '').slice(-TAIL_LINES);
    results.push({ script: f, exitCode, ms, tail });
    console.log(`  ── ${f} exit=${exitCode}（${(ms / 1000).toFixed(1)}s）\n`);
  }

  const total = results.length;
  const failed = results.filter((s) => s.exitCode !== 0).length;
  const passed = total - failed;

  // ── 4) 报告（键一律字典序；无时间戳）────────────────────────────────
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const report = {
    failed,
    passed,
    scripts: results.map((s) => ({ exitCode: s.exitCode, ms: s.ms, script: s.script, tail: s.tail })),
    total,
  };
  fs.writeFileSync(path.join(ROOT, REPORT_REL), JSON.stringify(report, null, 2) + '\n');

  // ── 5) 产物齐备 + 聚合末行与退出码 ─────────────────────────────────
  const missingArtifacts = checkArtifacts();
  if (failed === 0 && missingArtifacts === 0) {
    console.log(`\n全部验证通过：${passed}/${total}`);
    return 0;
  }
  for (const s of results.filter((x) => x.exitCode !== 0)) {
    console.error(`${s.script} exit=${s.exitCode}`);
    for (const line of s.tail) console.error(`  | ${line}`);
  }
  console.log(`\n验证失败：${failed}/${total}（详见 ${REPORT_REL}）`);
  return 1;
}

process.exitCode = main();
