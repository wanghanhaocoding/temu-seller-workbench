/**
 * 抠图配置（单一真相源）：目录 + 批次并发反推的并发度
 *
 * 为什么要有它：这两个值原来分散在三处 ——
 *   ① 后端 api-server 里 import 了 cutout-task 的模块级常量（`CUTOUT_IN_DIR` 等，用了 15+ 处）；
 *   ② cutout-task 的 resolveOptions 有自己的默认；
 *   ③ 抠图页又硬编码了一份 `dirs` reactive。
 * 结果就是「改哪一处都不生效」：页面改不了、后端常量编译期固定，使用者只能改代码。
 *
 * 现在统一成 `data/cutout/settings.json`：文件缺失/损坏/字段非法一律回默认值，
 * 保证「没有配置文件也能跑」，且任何一处读到的都是同一份。
 *
 * 路径语义：存相对路径（相对项目 cwd），与既有常量口径一致；读取方自己 path.resolve。
 *
 * ⚠ 不 import cutout-task，避免与 resolveOptions 形成循环依赖 —— 默认值在这里再写一份字面量。
 * 两边一致性由 scripts/verify-cutout-task.mjs 的断言兜住（它们必须相等）。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 默认值。必须与 cutout-task.mjs 的 DEFAULT_IN_DIR / DEFAULT_OUT_DIR / DEFAULT_PROMPT_DIR 一致 */
export const SETTINGS_DEFAULTS = Object.freeze({
  inputDir: 'data/cutout/in',
  outDir: 'data/cutout/out',
  promptDir: 'data/cutout/prompts',
  askConcurrency: 8,
});

/** 并发反推的合法区间。上限 32：每个 codex 进程都要加载图片，且上游出现过 503 */
export const ASK_CONCURRENCY_MIN = 1;
export const ASK_CONCURRENCY_MAX = 32;

/** 配置文件路径。CUTOUT_SETTINGS_FILE 可覆盖（验证脚本隔离用，同 CUTOUT_RATIO_CONFIG 的理由） */
export const SETTINGS_FILE = process.env.CUTOUT_SETTINGS_FILE
  ? path.resolve(process.env.CUTOUT_SETTINGS_FILE)
  : path.join(process.cwd(), 'data', 'cutout', 'settings.json');

/**
 * 目录字段：**只收非空字符串**，其他一律回退。
 *
 * 不能写成 `String(raw).trim()` —— 那样配置文件里手改坏的 `inputDir: 123` 会被当成目录 "123"，
 * 于是在 cwd 下凭空建个叫 123 的目录，而人以为配置没生效。
 * （数字/对象/数组都是「类型就不对」，不是「写错了路径」）
 */
function dirOf(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim();
  return s || fallback;
}

/** 并发度：夹到 [1, 32] 并取整；非数字 → 默认 */
function concurrencyOf(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(ASK_CONCURRENCY_MAX, Math.round(n));
}

/**
 * 读配置。任何异常（文件缺失、JSON 损坏、类型不对）都回默认值，绝不抛。
 * @returns {{inputDir:string, outDir:string, promptDir:string, askConcurrency:number, fromFile:boolean}}
 */
export function loadCutoutSettings() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    raw = null;
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    inputDir: dirOf(o.inputDir, SETTINGS_DEFAULTS.inputDir),
    outDir: dirOf(o.outDir, SETTINGS_DEFAULTS.outDir),
    promptDir: dirOf(o.promptDir, SETTINGS_DEFAULTS.promptDir),
    askConcurrency: concurrencyOf(o.askConcurrency, SETTINGS_DEFAULTS.askConcurrency),
    fromFile: raw != null,
  };
}

/**
 * 写配置（局部更新；只覆盖传进来的字段，其余保持当前值）。
 * @param {{inputDir?:string, outDir?:string, promptDir?:string, askConcurrency?:number}} patch
 * @returns {{inputDir:string, outDir:string, promptDir:string, askConcurrency:number, fromFile:boolean}}
 */
export function saveCutoutSettings(patch = {}) {
  const cur = loadCutoutSettings();
  const p = patch && typeof patch === 'object' ? patch : {};
  const next = {
    inputDir: p.inputDir === undefined ? cur.inputDir : dirOf(p.inputDir, cur.inputDir),
    outDir: p.outDir === undefined ? cur.outDir : dirOf(p.outDir, cur.outDir),
    promptDir: p.promptDir === undefined ? cur.promptDir : dirOf(p.promptDir, cur.promptDir),
    askConcurrency: p.askConcurrency === undefined ? cur.askConcurrency : concurrencyOf(p.askConcurrency, cur.askConcurrency),
  };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  // 原子写：半截文件会让下次 load 回默认值，等于配置被静默重置
  const tmp = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(tmp, SETTINGS_FILE);
  return { ...next, fromFile: true };
}

/** 当前生效的三个目录（已 path.resolve，直接可用） */
export function cutoutDirs() {
  const s = loadCutoutSettings();
  return {
    inputDir: path.resolve(s.inputDir),
    outDir: path.resolve(s.outDir),
    promptDir: path.resolve(s.promptDir),
  };
}
