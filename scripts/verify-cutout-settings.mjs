#!/usr/bin/env node
/**
 * 抠图配置（server/cutout-settings.mjs）· 确定性验证
 *
 *   node scripts/verify-cutout-settings.mjs
 *
 * 守的是一条线：**配置改哪一处都要真正贯通**，且坏掉时不能把人坑在「配置看着存了其实没生效」。
 * 背景：这两个值原来分散在三处（api-server 的模块级常量、cutout-task 的默认、页面的硬编码 dirs），
 * 改哪一处都不生效。现在统一到 data/cutout/settings.json，本脚本守住它的一致性。
 *
 *   T1 默认值与 cutout-task 的常量一致（两处写死字面量，不同就会「页面显示 A、任务跑 B」）
 *   T2 文件不存在 → 回默认值，不抛
 *   T3 读写往返（局部更新不动其他字段）
 *   T4 非法值回退：空目录串 / 非数字并发 / 负数 / 超上限
 *   T5 损坏的 JSON → 回默认值（不能把服务打挂）
 *   T6 原子写：写一半不会留下半截文件
 *   T7 cutoutDirs() 回绝对路径
 *   T8 环境变量 CUTOUT_SETTINGS_FILE 能改路径（验证隔离的基础）
 *
 * 全程只碰临时目录。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* ── 0) 环境隔离（必须在 import 之前）──────────────────────────────── */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-settings-verify-'));
const SETTINGS = path.join(TMP, 'settings.json');
process.env.CUTOUT_SETTINGS_FILE = SETTINGS;

// 抠图任务那侧也会被 import（取常量做一致性断言），顺手把它的配置全隔离
process.env.CUTOUT_PULL_CONFIG = path.join(TMP, 'pull.json');
process.env.CUTOUT_RATIO_CONFIG = path.join(TMP, 'ratios.json');
process.env.CUTOUT_BLEED_CONFIG = path.join(TMP, 'bleed.json');
process.env.CUTOUT_AUDIT_FILE = path.join(TMP, 'audit.json');
process.env.CUTOUT_SKC_REGISTRY = path.join(TMP, 'skc.json');
process.env.CUTOUT_CATEGORY_CONFIG = path.join(TMP, 'category-overrides.json');
process.env.CUTOUT_CATEGORIES_CONFIG = path.join(TMP, 'categories.json');
process.env.CUTOUT_PRESET_CONFIG = path.join(TMP, 'preset.json');
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');
process.env.AI_CONFIG_PATH = path.join(TMP, 'ai-config.json');
fs.writeFileSync(process.env.AI_CONFIG_PATH, '{}\n');

const s = await import('../server/cutout-settings.mjs');
const task = await import('../server/cutout-task.mjs');

let bad = 0;
function assertOk(label, cond, extra = '') {
  const ok = !!cond;
  if (!ok) bad++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !extra ? '' : '  → ' + extra}`);
}
const rmSettings = () => { try { fs.rmSync(SETTINGS, { force: true }); } catch { /* 忽略 */ } };
const writeSettings = (obj) => fs.writeFileSync(SETTINGS, typeof obj === 'string' ? obj : JSON.stringify(obj));

/* ── T1 默认值与 cutout-task 常量一致 ─────────────────────────────── */
console.log('\n=== T1 默认值与 cutout-task 常量一致 ===');
// 两处各写一份字面量（settings 不 import task，避免与 resolveOptions 循环依赖），
// 所以必须由断言把它们钉在一起，否则会静默漂移成「页面显示 A、任务跑 B」。
assertOk('inputDir 默认值一致', s.SETTINGS_DEFAULTS.inputDir === task.DEFAULT_IN_DIR, `${s.SETTINGS_DEFAULTS.inputDir} vs ${task.DEFAULT_IN_DIR}`);
assertOk('outDir 默认值一致', s.SETTINGS_DEFAULTS.outDir === task.DEFAULT_OUT_DIR, `${s.SETTINGS_DEFAULTS.outDir} vs ${task.DEFAULT_OUT_DIR}`);
assertOk('promptDir 默认值一致', s.SETTINGS_DEFAULTS.promptDir === task.DEFAULT_PROMPT_DIR, `${s.SETTINGS_DEFAULTS.promptDir} vs ${task.DEFAULT_PROMPT_DIR}`);
assertOk('askConcurrency 默认值一致', s.SETTINGS_DEFAULTS.askConcurrency === task.ASK_CONCURRENCY, `${s.SETTINGS_DEFAULTS.askConcurrency} vs ${task.ASK_CONCURRENCY}`);
// resolveOptions 不传 askConcurrency 时应落回同一个默认值
assertOk('resolveOptions 不传并发数 → 用默认值', task.resolveOptions({}).askConcurrency === s.SETTINGS_DEFAULTS.askConcurrency);

/* ── T2 文件不存在 → 默认值 ──────────────────────────────────────── */
console.log('\n=== T2 文件不存在 → 默认值（不抛） ===');
rmSettings();
{
  const c = s.loadCutoutSettings();
  assertOk('回默认目录', c.inputDir === s.SETTINGS_DEFAULTS.inputDir && c.outDir === s.SETTINGS_DEFAULTS.outDir && c.promptDir === s.SETTINGS_DEFAULTS.promptDir);
  assertOk('回默认并发数', c.askConcurrency === s.SETTINGS_DEFAULTS.askConcurrency);
  assertOk('fromFile=false（区分「没配过」与「配了就是默认值」）', c.fromFile === false);
}

/* ── T3 读写往返 + 局部更新 ─────────────────────────────────────── */
console.log('\n=== T3 读写往返（局部更新不动其他字段） ===');
rmSettings();
{
  const a = s.saveCutoutSettings({ askConcurrency: 16 });
  assertOk('写并发数', a.askConcurrency === 16);
  assertOk('其他字段保持默认', a.inputDir === s.SETTINGS_DEFAULTS.inputDir && a.outDir === s.SETTINGS_DEFAULTS.outDir);
  assertOk('落盘了（fromFile=true）', fs.existsSync(SETTINGS) && s.loadCutoutSettings().fromFile === true);
  const b = s.saveCutoutSettings({ inputDir: 'data/mine/in' });
  assertOk('改目录不动并发数', b.inputDir === 'data/mine/in' && b.askConcurrency === 16, JSON.stringify(b));
  const c = s.saveCutoutSettings({ outDir: 'data/mine/out', promptDir: 'data/mine/prompts' });
  assertOk('三次局部更新累积正确', c.inputDir === 'data/mine/in' && c.outDir === 'data/mine/out' && c.promptDir === 'data/mine/prompts' && c.askConcurrency === 16, JSON.stringify(c));
  assertOk('文件里只有约定的四个字段', Object.keys(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))).sort().join(',') === 'askConcurrency,inputDir,outDir,promptDir');
}

/* ── T4 非法值回退 ──────────────────────────────────────────────── */
console.log('\n=== T4 非法值回退（不写坏配置） ===');
rmSettings();
{
  s.saveCutoutSettings({ inputDir: 'data/keep/in', askConcurrency: 12 });
  const empty = s.saveCutoutSettings({ inputDir: '   ' });
  assertOk('空目录串 → 保持当前值（不会落成空，空会 resolve 到 cwd）', empty.inputDir === 'data/keep/in', empty.inputDir);
  assertOk('并发数超上限 → 夹到 32', s.saveCutoutSettings({ askConcurrency: 999 }).askConcurrency === 32);
  assertOk('并发数负数 → 保持当前值', s.saveCutoutSettings({ askConcurrency: -5 }).askConcurrency === 32);
  assertOk('并发数非数字 → 保持当前值', s.saveCutoutSettings({ askConcurrency: 'abc' }).askConcurrency === 32);
  assertOk('并发数小数 → 取整', s.saveCutoutSettings({ askConcurrency: 7.6 }).askConcurrency === 8, String(s.loadCutoutSettings().askConcurrency));
  assertOk('并发数 0 → 保持当前值（0 会让工作池死锁）', s.saveCutoutSettings({ askConcurrency: 0 }).askConcurrency === 8);
}

/* ── T5 损坏的 JSON ─────────────────────────────────────────────── */
console.log('\n=== T5 损坏的 JSON → 回默认（不能把服务打挂） ===');
{
  writeSettings('{ this is not json');
  const c = s.loadCutoutSettings();
  assertOk('坏 JSON 回默认值，不抛', c.inputDir === s.SETTINGS_DEFAULTS.inputDir && c.askConcurrency === s.SETTINGS_DEFAULTS.askConcurrency);
  writeSettings('[1,2,3]');
  assertOk('顶层是数组 → 回默认值', s.loadCutoutSettings().inputDir === s.SETTINGS_DEFAULTS.inputDir);
  writeSettings('null');
  assertOk('顶层是 null → 回默认值', s.loadCutoutSettings().askConcurrency === s.SETTINGS_DEFAULTS.askConcurrency);
  writeSettings({ inputDir: 123, askConcurrency: {} });
  const bad2 = s.loadCutoutSettings();
  assertOk('字段类型不对 → 各自回默认', bad2.inputDir === s.SETTINGS_DEFAULTS.inputDir && bad2.askConcurrency === s.SETTINGS_DEFAULTS.askConcurrency, JSON.stringify(bad2));
}

/* ── T6 原子写 ─────────────────────────────────────────────────── */
console.log('\n=== T6 原子写（不留半截文件） ===');
rmSettings();
{
  s.saveCutoutSettings({ askConcurrency: 10 });
  assertOk('写完后没有 .tmp 残留', !fs.existsSync(SETTINGS + '.tmp'));
  assertOk('写期间旧文件一直可读（rename 而非截断重写）', (() => {
    // 连写 20 次，中间每次都能解析 —— 若用 writeFileSync 直接覆盖，这里可能读到空/半截
    for (let i = 0; i < 20; i++) {
      s.saveCutoutSettings({ askConcurrency: 1 + (i % 30) });
      try { JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return false; }
    }
    return true;
  })());
}

/* ── T7 cutoutDirs 绝对路径 ───────────────────────────────────── */
console.log('\n=== T7 cutoutDirs() 回绝对路径 ===');
rmSettings();
{
  s.saveCutoutSettings({ inputDir: 'data/x/in', outDir: 'data/x/out', promptDir: 'data/x/p' });
  const d = s.cutoutDirs();
  assertOk('三个都是绝对路径', [d.inputDir, d.outDir, d.promptDir].every((x) => path.isAbsolute(x)), JSON.stringify(d));
  assertOk('解析到 cwd 之下', d.inputDir === path.resolve('data/x/in'), d.inputDir);
}

/* ── T8 环境变量可改路径 ───────────────────────────────────────── */
console.log('\n=== T8 CUTOUT_SETTINGS_FILE 生效 ===');
assertOk('模块常量指向临时文件（验证隔离的前提）', path.resolve(s.SETTINGS_FILE) === path.resolve(SETTINGS), s.SETTINGS_FILE);

/* ── T9 【回归】所有抠图模块必须读配置，不能残留模块级常量 ──
 * 这条守的是一个**已经踩过的坑**：初版只改了 api-server，cutout-pull 还在用
 * `DEFAULT_IN_DIR`，于是「改了收件目录、拉取还往旧目录下」——页面看着生效，实际没生效。
 * 只能用源码级断言：这类错位运行时表现就是「看起来正常」。
 */
console.log('\n=== T9 【回归】抠图模块都接上了配置 ===');
{
  const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const mustUseSettings = ['cutout-pull.mjs', 'cutout-upload-bridge.mjs', 'pattern-swap.mjs', 'cutout-probe.mjs', 'api-server.mjs'];
  for (const f of mustUseSettings) {
    const src = fs.readFileSync(path.join(ROOT, 'server', f), 'utf8');
    assertOk(`${f} 读过 cutout-settings（目录才跟着配置走）`,
      /from '\.\/cutout-settings\.mjs'/.test(src), '未 import cutout-settings');
  }
  // 这几个模块里残留模块级常量 = 配置对它们不生效
  const mustNotHardcode = ['cutout-pull.mjs', 'cutout-upload-bridge.mjs'];
  for (const f of mustNotHardcode) {
    const src = fs.readFileSync(path.join(ROOT, 'server', f), 'utf8');
    // 允许：import 行、注释、以及 resolvePullDir 里那个显式兼容兜底
    const offenders = src.split('\n')
      .map((line, i) => ({ line, no: i + 1 }))
      .filter(({ line }) => /DEFAULT_(IN|OUT)_DIR/.test(line))
      .filter(({ line }) => !/^\s*(\*|\/\/)/.test(line))          // 注释
      .filter(({ line }) => !/^import /.test(line))                // import
      .filter(({ line }) => !/LAST_PULL_DIR, DEFAULT_IN_DIR/.test(line));  // 显式兜底
    assertOk(`${f} 不再把目录常量当默认值用`,
      offenders.length === 0, offenders.map((o) => `L${o.no}: ${o.line.trim()}`).join(' | '));
  }
  // 测试自身也必须隔离配置，否则会读真实 settings.json → 结果随使用者配置飘
  for (const f of ['verify-cutout-task.mjs', 'verify-cutout-push.mjs', 'verify-cutout-settings.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8');
    assertOk(`${f} 隔离了 CUTOUT_SETTINGS_FILE`,
      /process\.env\.CUTOUT_SETTINGS_FILE\s*=/.test(src), '未隔离，会读真实配置');
  }
}

/* ── 收尾 ──────────────────────────────────────────────────────── */
// 清理尽力而为：本脚本 import 了 cutout-task，它传递 import 的 SQLite 会占着 verify.db，
// Windows 上删不掉打开的文件 —— 残留不影响验证结论。
try {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录已清理）`);
} catch (e) {
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录有残留：${e.code || e.message}，不影响结论）`);
}
process.exit(bad === 0 ? 0 : 1);
