/**
 * 自动抠图 · 服务端自动触发
 *
 * 为什么需要它：拉图是服务端定时干的（关页面也在拉），但**抠图触发**原来只在页面里
 * （cutout.vue 轮询发现新图才跑）。结果就是「页面没开 → 图拉进来了但没人抠」。
 * 本模块补上服务端触发：收件目录里有「还没产物」的图，就自动跑一轮抠图。
 *
 * 与页面触发的关系：两条都保留，互不冲突 —— 谁先发现谁跑；跑之前都看引擎是否已有任务在跑。
 *
 * 安全边界（免费通道，但仍要克制）：
 *   · 先看豆包登录态：没登录直接跳过本轮（不把整批图跑成一堆失败项）
 *   · 每轮上限 maxPerCycle（默认 20 张）+ 冷却时间（默认 60s）
 *   · 引擎已有任务在跑 → 本轮不触发
 *   · 先演练（出提示词并落档）再真执行（reuse 同一段提示词）——与页面同一套语义
 */

import fs from 'node:fs';
import path from 'node:path';

import { startTask, getTaskStatus } from './task-runner.mjs';
import { DEFAULT_IN_DIR, DEFAULT_OUT_DIR, DEFAULT_PROMPT_DIR, IMAGE_EXTS } from './cutout-task.mjs';
import { doubaoStatus } from './doubao-web.mjs';
import { sweepPush } from './cutout-upload-bridge.mjs';
import { outputNameIn } from './cutout-output.mjs';

/** 配置文件。CUTOUT_AUTO_CONFIG 可覆盖路径（测试隔离用，同 TEMU_DB_PATH 的理由） */
export const AUTO_CONFIG_FILE = process.env.CUTOUT_AUTO_CONFIG
  ? path.resolve(process.env.CUTOUT_AUTO_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'auto.json');

export const AUTO_DEFAULT_MAX_PER_CYCLE = 20;
export const AUTO_MAX_PER_CYCLE_LIMIT = 200;
/** 两轮之间的最小间隔（毫秒）——避免刚跑完立刻又跑 */
export const AUTO_COOLDOWN_MS = 60_000;

// 默认关闭：自动抠图会真跑豆包网页版（耗时间、会让豆包窗口跳到前台）——不希望它在你没注意时
// 自己动起来，所以需要时在页面上显式打开。
const DEFAULTS = { enabled: false, maxPerCycle: AUTO_DEFAULT_MAX_PER_CYCLE };
const state = { running: false, lastRunAt: null, lastResult: null, lastError: null };

function configPath() { return AUTO_CONFIG_FILE; }

export function loadAutoConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const n = Number(j?.maxPerCycle);
    return {
      enabled: j?.enabled === true,
      maxPerCycle: Number.isFinite(n) && n >= 1 ? Math.min(AUTO_MAX_PER_CYCLE_LIMIT, Math.round(n)) : AUTO_DEFAULT_MAX_PER_CYCLE,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function persist() {
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify({
    ...loadAutoConfig(), lastRunAt: state.lastRunAt, lastResult: state.lastResult, lastError: state.lastError,
  }, null, 2)}\n`);
}

function hydrate() {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    state.lastRunAt = j?.lastRunAt ?? null;
    state.lastResult = j?.lastResult ?? null;
    state.lastError = j?.lastError ?? null;
  } catch { /* 首次运行没有文件 */ }
}
hydrate();

export function saveAutoConfig({ enabled, maxPerCycle } = {}) {
  const cur = loadAutoConfig();
  const n = Number(maxPerCycle);
  const next = {
    enabled: enabled === undefined ? cur.enabled : !!enabled,
    maxPerCycle: Number.isFinite(n) && n >= 1
      ? Math.min(AUTO_MAX_PER_CYCLE_LIMIT, Math.round(n))
      : cur.maxPerCycle,
  };
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify({
    ...next, lastRunAt: state.lastRunAt, lastResult: state.lastResult, lastError: state.lastError,
  }, null, 2)}\n`);
  return next;
}

/** 收件目录里「还没有产物」的图（与 api-server 的四态口径一致：out/<主干>.jpg 或 .png 存在即已完成） */
export function pendingImages({ inputDir = DEFAULT_IN_DIR, outDir = DEFAULT_OUT_DIR } = {}) {
  const inAbs = path.resolve(inputDir);
  const outAbs = path.resolve(outDir);
  if (!fs.existsSync(inAbs)) return [];
  const outFiles = fs.existsSync(outAbs) ? fs.readdirSync(outAbs) : [];
  return fs.readdirSync(inAbs, { withFileTypes: true })
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .filter((name) => {
      const stem = path.basename(name, path.extname(name));
      return !outputNameIn(outFiles, stem);
    })
    .sort();
}

/**
 * 只做决策、不执行（便于离线断言）：
 * 返回 { action: 'run', items } 或 { action: 'skip', reason }
 */
export function planAutoCut({ nowMs = Date.now(), inputDir, outDir } = {}) {
  const cfg = loadAutoConfig();
  if (!cfg.enabled) return { action: 'skip', reason: 'disabled' };
  if (state.running) return { action: 'skip', reason: 'already-running' };
  if (getTaskStatus().running) return { action: 'skip', reason: 'task-busy' };
  if (state.lastRunAt && nowMs - Date.parse(state.lastRunAt) < AUTO_COOLDOWN_MS) {
    return { action: 'skip', reason: 'cooldown' };
  }
  const pending = pendingImages({ inputDir, outDir });
  if (!pending.length) return { action: 'skip', reason: 'no-pending' };
  return { action: 'run', items: pending.slice(0, cfg.maxPerCycle), total: pending.length };
}

/**
 * 真跑一轮：先演练（写提示词留档）再真执行（reuse 同一段提示词）。
 * 豆包没登录 → 跳过本轮并记原因（不静默、也不把整批跑成失败项）。
 */
export async function runAutoCut({ reason = 'schedule', onProgress, inputDir, outDir, promptDir } = {}) {
  const plan = planAutoCut({ inputDir, outDir });
  if (plan.action !== 'run') return { ok: false, skipped: true, reason: plan.reason };
  state.running = true;
  const step = (m) => { try { onProgress?.(m); } catch { /* 进度回调不影响主流程 */ } };
  try {
    const st = await doubaoStatus();
    if (!st?.loggedIn) {
      state.lastRunAt = new Date().toISOString();
      state.lastError = '豆包未登录：自动抠图跳过（先在页面点「打开豆包窗口登录一次」）';
      persist();
      return { ok: false, error: state.lastError };
    }
    const items = plan.items.map((name) => ({ key: name, label: name, payload: { file: name } }));
    const options = {
      provider: 'doubao-web',
      inputDir: inputDir ?? DEFAULT_IN_DIR,
      outDir: outDir ?? DEFAULT_OUT_DIR,
      promptDir: promptDir ?? DEFAULT_PROMPT_DIR,
      skipExisting: 'skip',
    };
    // 单步真执行（同时出提示词与图）。
    // 刻意**不做「先演练再真执行」两步**：两批之间引擎可能还没清掉 running，
    // 第二步会被拒（已有任务在跑）—— 那就会变成「只演练不出图」的空转（实测踩过：43 次演练 / 0 张产物）。
    //
    // 提示词来源只有一种：Codex 反推即提示词（产出原样发豆包，不套模板）。
    // 不再跟着任何开关走 —— 服务端与页面必须是同一条链路，否则会出现
    // 「页面不套模板、服务端套」的静默不一致（cutout-preset.mjs 已随口径一起删除）。
    step(`真执行 ${items.length} 张（Codex 反推 + 出图）…`);
    const r = await startTask({ taskId: 'cutout', getClient: () => null, items, options, dryRun: false });
    if (r?.started !== true) {
      state.lastRunAt = new Date().toISOString();
      state.lastError = `启动失败：${r?.reason ?? '未知原因'}`;
      persist();
      return { ok: false, error: state.lastError };
    }
    // startTask 只回「启动了」；计数要看引擎状态
    const finalSt = getTaskStatus();
    const result = {
      at: new Date().toISOString(),
      reason,
      count: items.length,
      backlog: Math.max(0, (plan.total ?? items.length) - items.length),
      ok: finalSt.ok ?? r?.ok ?? null,
      failed: finalSt.failed ?? r?.failed ?? null,
      skipped: finalSt.skipped ?? r?.skipped ?? null,
    };
    state.lastRunAt = result.at;
    state.lastResult = result;
    state.lastError = null;
    persist();
    step(`完成：${result.count} 张（成功 ${result.ok}，失败 ${result.failed}）`);
    return { ok: true, ...result };
  } catch (e) {
    state.lastRunAt = new Date().toISOString();
    state.lastError = String(e?.message ?? e);
    persist();
    return { ok: false, error: state.lastError };
  } finally {
    state.running = false;
  }
}

export function autoState() {
  return {
    ...loadAutoConfig(),
    running: state.running,
    lastRunAt: state.lastRunAt,
    lastResult: state.lastResult,
    lastError: state.lastError,
    cooldownMs: AUTO_COOLDOWN_MS,
    maxPerCycleLimit: AUTO_MAX_PER_CYCLE_LIMIT,
  };
}

/** 服务端定时器：每 60s 看一次该不该跑（页面没开也在跑） */
let timer = null;
export function startAutoScheduler() {
  if (timer) return;
  timer = setInterval(() => {
    // plan 里已含 enabled / busy / cooldown / 有无待处理 的全部判断
    runAutoCut({ reason: 'schedule' })
      .catch(() => { /* runAutoCut 内部已记录 */ })
      // 补回填：同 SKC 复用产物的新订单不会再抠，出图时回填覆盖不到，靠这里每轮补一次。
      // 与自动抠图开关无关，只看「自动回填淘金」开关；没有待补的单时不发任何请求。
      .finally(() => {
        sweepPush({ dryRun: false, requireEnabled: true, reason: 'schedule' }).catch(() => { /* 台账里已记录 */ });
      });
  }, 60 * 1000);
  timer.unref?.();
}

export function stopAutoScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
