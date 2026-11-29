/**
 * 自动抠图 · 图源：从淘金出海拉「待整理」订单的图片进抠图收件目录
 *
 * 为什么需要它：抠图的定时任务本身只扫本地目录（data/cutout/in）。要让「发货前图已经就位」，
 * 得有人把待整理的订单图拉进来 —— 这就是本模块。
 *
 * 复用既有的淘金出海管线（未写任何新接口）：
 *   · server/taojin-web.mjs   —— 专用 Chromium 窗口（独立 profile/端口 9226），**token 不离开浏览器**
 *   · server/taojin-client.mjs—— 状态枚举（待整理 = orderStatus 0）与分页列表
 *   · server/taojin-pull.mjs  —— 拉订单 → 取印刷生产图（1920×1280）→ 按 objectKey 去重 → 下载
 *
 * 落盘：直接落进抠图收件目录（data/cutout/in），于是后续的扫描/抠图链路不用改一行。
 * 配置与状态：data/cutout/pull.json（开关、间隔、上次结果）—— 服务端定时器读它，
 * 所以**关掉页面也在拉**（抠图触发仍在页面：见 cutout.vue 的新图自动处理）。
 */

import fs from 'node:fs';
import path from 'node:path';

import { pullOrders } from './taojin-pull.mjs';
import { ORDER_STATUS, PENDING_STATUS } from './taojin-client.mjs';
import { taojinStatus, ensureTaojinBrowser, connect, TAOJIN_ORDER_URL } from './taojin-web.mjs';
import { cutoutDirs } from './cutout-settings.mjs';
import { recordSkcPulled, skcRegistrySummary } from './cutout-skc.mjs';
import { sweepPush } from './cutout-upload-bridge.mjs';

/** 配置文件。CUTOUT_PULL_CONFIG 可覆盖路径（与 TEMU_DB_PATH / AI_CONFIG_PATH 同一个理由：
 *  验证脚本必须能把配置写到临时文件，否则一跑就把使用者真实的开关/间隔改掉）。 */
export const PULL_CONFIG_FILE = process.env.CUTOUT_PULL_CONFIG
  ? path.resolve(process.env.CUTOUT_PULL_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'pull.json');
/** 拉取状态（默认「待整理」）；其余状态供发货前后不同口径选用 */
export const PULL_ORDER_STATUS = PENDING_STATUS;
/** 可选拉取状态：待整理 / 待推送 / 生产中 / 已打包 */
export const PULL_STATUS_OPTIONS = ORDER_STATUS
  .filter((s) => [0, 1, 4, 5].includes(s.orderStatus))
  .map((s) => ({ value: s.orderStatus, label: s.label }));
/** 单次上限（防状态传错时无声拉爆） */
export const PULL_MAX_ORDERS = 200;
/** 可选间隔（分钟）；默认 15 —— 比页面巡检（5 分钟）宽，避免频繁打第三方接口 */
export const PULL_INTERVALS = [5, 15, 30, 60];
export const PULL_DEFAULT_INTERVAL = 15;

/** 默认手动：不自动拉取。要自动时由页面显式打开（避免设置文件丢失后自行拉图） */
const DEFAULTS = { enabled: false, intervalMinutes: PULL_DEFAULT_INTERVAL, orderStatus: PULL_ORDER_STATUS };

/** 内存态（与文件同步；定时器与接口共用） */
const state = { running: false, lastAt: null, lastResult: null, lastError: null, progress: null };

function configPath() { return PULL_CONFIG_FILE; }

export function loadPullConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const intervalMinutes = PULL_INTERVALS.includes(Number(j?.intervalMinutes))
      ? Number(j.intervalMinutes)
      : PULL_DEFAULT_INTERVAL;
    const allowed = PULL_STATUS_OPTIONS.map((o) => o.value);
    const orderStatus = allowed.includes(Number(j?.orderStatus)) ? Number(j.orderStatus) : PULL_ORDER_STATUS;
    return { enabled: j?.enabled === true, intervalMinutes, orderStatus };
  } catch {
    return { ...DEFAULTS };
  }
}

/** 配置 + 最近一次结果一起落盘（重启后不立刻重拉、上次结果也还在） */
function persist() {
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify({
    ...loadPullConfig(),
    lastAt: state.lastAt,
    lastResult: state.lastResult,
    lastError: state.lastError,
  }, null, 2)}\n`);
}

/** 启动时把上次状态读回内存 */
function hydrate() {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    state.lastAt = j?.lastAt ?? null;
    state.lastResult = j?.lastResult ?? null;
    state.lastError = j?.lastError ?? null;
  } catch { /* 首次运行没有文件 */ }
}
hydrate();

export function savePullConfig({ enabled, intervalMinutes, orderStatus } = {}) {
  const cur = loadPullConfig();
  const allowed = PULL_STATUS_OPTIONS.map((o) => o.value);
  const next = {
    enabled: enabled === undefined ? cur.enabled : !!enabled,
    intervalMinutes: intervalMinutes === undefined
      ? cur.intervalMinutes
      : (PULL_INTERVALS.includes(Number(intervalMinutes)) ? Number(intervalMinutes) : cur.intervalMinutes),
    orderStatus: orderStatus === undefined
      ? cur.orderStatus
      : (allowed.includes(Number(orderStatus)) ? Number(orderStatus) : cur.orderStatus),
  };
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify({
    ...next, lastAt: state.lastAt, lastResult: state.lastResult, lastError: state.lastError,
  }, null, 2)}\n`);
  return next;
}

/** 打开淘金出海窗口并停在订单页（登录一次用；token 由页面自己持有） */
export async function openTaojinOrders() {
  await ensureTaojinBrowser();
  const { send, close } = await connect();
  try {
    await send('Page.enable');
    await send('Page.navigate', { url: TAOJIN_ORDER_URL });
  } finally {
    close();
  }
  await new Promise((r) => setTimeout(r, 4000));
  return taojinStatus();
}

/**
 * 跑一次拉取：待整理订单 → 图片落进收件目录。
 * 失败也记 lastAt（避免定时器每分钟重试轰炸第三方接口）。
 */
export async function runPull({ reason = 'manual', maxOrders = PULL_MAX_ORDERS, onProgress } = {}) {
  if (state.running) return { ok: false, error: '已有拉取在进行中，请稍候', running: true };
  state.running = true;
  state.progress = '开始：检查淘金出海登录态…';
  const step = (m) => { state.progress = m; try { onProgress?.(m); } catch { /* 进度回调不影响主流程 */ } };
  try {
    const st = await taojinStatus();
    if (!st?.loggedIn) {
      throw new Error(st?.open
        ? '淘金出海未登录：在专用窗口里登录一次后重试'
        : '淘金出海窗口没开：先点「打开淘金出海窗口登录一次」');
    }
    const cfg = loadPullConfig();
    step(`拉取「${PULL_STATUS_OPTIONS.find((o) => o.value === cfg.orderStatus)?.label ?? cfg.orderStatus}」订单…`);
    // 目录一律跟随配置（收件/产物都可在页面「⚙ 配置」里改）：
    // 若这里写死常量，就会出现「改了收件目录、拉取还往旧目录下」的静默错位。
    const { inputDir: pullDir, outDir: pullProductDir } = cutoutDirs();
    const r = await pullOrders({
      orderStatus: cfg.orderStatus,
      outDir: pullDir,
      // 产物目录：判「这个 SKC 抠过没」要看 out/，收件目录里当然没有产物
      productDir: pullProductDir,
      maxOrders,
      download: true,
      skipExisting: true,
      onProgress: step,
    });
    // SKC 登记：一个 SKC 一张图，后续同 SKC 的订单直接复用产物
    const skcRec = recordSkcPulled((r.index?.images ?? []).map((im) => ({
      skcId: im.skcId,
      sourceFile: im.file,
      orderNos: (im.orders ?? []).map((o) => o.orderNo ?? o.orderId),
    })));
    const result = {
      at: new Date().toISOString(),
      reason,
      statusLabel: r.index?.statusLabel ?? String(cfg.orderStatus),
      orderCount: r.index?.orderCount ?? 0,
      imageCount: r.index?.imageCount ?? 0,
      downloaded: r.index?.downloaded ?? 0,
      failed: r.index?.failed ?? 0,
      reused: r.index?.reused ?? 0,
      present: r.index?.present ?? 0,
      skcTotal: skcRec.total,
      skc: skcRegistrySummary(pullProductDir),
      dir: path.relative(process.cwd(), pullDir).replace(/\\/g, '/'),
    };
    state.lastAt = result.at;
    state.lastResult = result;
    state.lastError = null;
    persist();
    // 拉到的新订单里，SKC 已有产物的不会再抠 —— 立刻补回填（开关关着就不动；不阻塞拉取返回）
    sweepPush({ dryRun: false, requireEnabled: true, reason: 'pull' }).catch(() => { /* 台账里已记录 */ });
    step(`完成：订单 ${result.orderCount} 条 → 图 ${result.imageCount} 张（新下 ${result.downloaded}，跳过 ${result.reused + result.present}：已有产物 ${result.reused} / 已有输入 ${result.present}）`);
    return { ok: true, ...result };
  } catch (e) {
    state.lastAt = new Date().toISOString();
    state.lastError = String(e?.message ?? e);
    persist();
    step(`失败：${state.lastError}`);
    return { ok: false, error: state.lastError };
  } finally {
    state.running = false;
    state.progress = null;
  }
}

/** 给页面/接口的快照 */
export function pullState() {
  const cfg = loadPullConfig();
  return {
    ...cfg,
    running: state.running,
    progress: state.progress,
    lastAt: state.lastAt,
    lastResult: state.lastResult,
    lastError: state.lastError,
    statusLabel: PULL_STATUS_OPTIONS.find((o) => o.value === cfg.orderStatus)?.label ?? String(cfg.orderStatus),
    orderStatus: cfg.orderStatus,
    statusOptions: PULL_STATUS_OPTIONS,
    maxOrders: PULL_MAX_ORDERS,
    intervals: PULL_INTERVALS,
  };
}

/**
 * 服务端定时器：每 60s 检查一次是否到期。放服务端（而不是页面）的理由：
 * 用户没开页面时也要把图拉进来 —— 这是「发货前图已就位」的前提。
 */
let timer = null;
export function startPullScheduler() {
  if (timer) return;
  timer = setInterval(async () => {
    const cfg = loadPullConfig();
    if (!cfg.enabled || state.running) return;
    // 首次（从未拉过）不立即拉：刚启动就往第三方接口发请求太突然，等一个间隔或用户点「立即拉取」
    if (!state.lastAt) { state.lastAt = new Date().toISOString(); persist(); return; }
    const last = Date.parse(state.lastAt);
    if (Date.now() - last < cfg.intervalMinutes * 60 * 1000) return;
    await runPull({ reason: 'schedule' }).catch(() => { /* runPull 内部已记录 */ });
  }, 60 * 1000);
  timer.unref?.();   // 不要因为定时器让进程无法退出
}

export function stopPullScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
