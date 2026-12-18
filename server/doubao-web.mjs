/**
 * 豆包网页版 —— POD 出图的「出图」通道
 *
 * 为什么走浏览器：豆包没有对外接口（火山方舟那条 API 要按张付费，使用者明确不走），
 * 免费额度只在网页版。这里复用 server/temu-browser.mjs 的裸 CDP 手法（Node 22 内置
 * WebSocket + fetch，无 Playwright/Puppeteer 依赖），但**独立 profile + 独立调试端口**：
 *   · Temu 窗口可能正开着（同机 9224 端口），两个 Chromium 实例互不干扰
 *   · 豆包 cookie 与 Temu 店铺会话彻底隔离 —— 豆包那边出问题不会连累店铺登录态
 *
 * 三个刻意的取舍：
 *   · **不自动关窗口**：你随时能看到它到底在干什么；登录态留在 profile 里，下次直接复用
 *   · **登录由人来做**：豆包要扫码/短信，也只该由本人操作一次；这里只负责检测「登没登」
 *   · **不隐藏自动化痕迹**：只加常规的 AutomationControlled 关闭项，不做指纹伪装
 *     （伪装既不可靠又更像作弊，不如老实跑；真被风控了就如实告诉你）
 *
 * ⚠ 能力边界：这是消费级网页 UI 的自动化，DOM 一变就会失效，且网页版图片生成有每日额度。
 * 详见 docs/FEATURES-OUR-TOOL.md 的「POD 出图」一行。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { profileHolderPids } from './browser-instance.mjs';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';

/* ── 账号（多窗口）────────────────────────────────────────────────────
 *
 * 为什么要多账号：Codex 反推与豆包出图是两个独立通道，豆包侧是唯一瓶颈（实测 37s/张）。
 * 两个手机号 = 两个 profile + 两个 CDP 端口 = 两个窗口同时跑，吞吐才可能翻倍。
 *
 * ⚠ 兼容约定：所有对外函数不传 account 时一律用**第一个账号**，
 * 所以 cutout-task / pattern-swap / api-server 那些旧调用零改动。
 *
 * 默认两个账号；要用更多或改路径 → 写 data/cutout/doubao-accounts.json：
 *   [{ "id": "acc1", "label": "...", "profile": "...", "port": 9225 }, ...]
 */
const DEFAULT_ACCOUNTS = Object.freeze([
  {
    id: 'acc1',
    label: '豆包账号 1',
    // 独立 profile：绝不与 Temu 共用（9224 那套在 userData/7009）
    profile: process.env.DOUBAO_PROFILE ?? 'C:/Users/wanghanhao/.temu-manager/userData/doubao',
    port: Number(process.env.DOUBAO_CDP_PORT ?? 9225),
  },
  {
    id: 'acc2',
    label: '豆包账号 2',
    // 第二个账号必须用**另一个 profile 目录**：共用 profile 会让第二个 Chromium 实例
    // 复用第一个的进程（同一 user-data-dir 只能一个实例），看似开了两个窗口实际是一个。
    profile: process.env.DOUBAO_PROFILE_2 ?? 'C:/Users/wanghanhao/.temu-manager/userData/doubao2',
    port: Number(process.env.DOUBAO_CDP_PORT_2 ?? 9227),
  },
]);

/** 账号配置文件（可选覆盖）。CUTOUT_DOUBAO_ACCOUNTS 可改路径（验证隔离用） */
const ACCOUNTS_FILE = process.env.CUTOUT_DOUBAO_ACCOUNTS
  ? path.resolve(process.env.CUTOUT_DOUBAO_ACCOUNTS)
  : path.join(process.cwd(), 'data', 'cutout', 'doubao-accounts.json');

/** 每账号一份运行时状态：host 缓存、锁链、忙碌标记。
 *  之前这四个是模块级单例，导致「第二个窗口的请求会串到第一个」且锁也互相堵。 */
const ACCOUNT_STATE = new Map();
function stateOf(id) {
  if (!ACCOUNT_STATE.has(id)) {
    ACCOUNT_STATE.set(id, { host: null, tail: Promise.resolve(), busy: false });
  }
  return ACCOUNT_STATE.get(id);
}

/** 归一化一条账号配置：字段缺失/非法就回默认值，保证永远有一组可用账号 */
function normalizeAccount(raw, fallback, idx) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const port = Number(o.port);
  return {
    id: String(o.id ?? '').trim() || fallback.id,
    label: String(o.label ?? '').trim() || fallback.label || `豆包账号 ${idx + 1}`,
    profile: String(o.profile ?? '').trim() || fallback.profile,
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : fallback.port,
  };
}

let accountsCache = null;
/** 账号列表（带缓存；文件缺失/损坏 → 默认两个，绝不抛） */
export function listDoubaoAccounts() {
  if (accountsCache) return accountsCache;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')); } catch { raw = null; }
  const arr = Array.isArray(raw) ? raw : null;
  if (!arr || !arr.length) {
    accountsCache = DEFAULT_ACCOUNTS.map((a) => ({ ...a }));
  } else {
    // 至少保留一个；每条都过一遍归一化，避免一个坏条目把整体拖垮
    accountsCache = arr.map((a, i) => normalizeAccount(a, DEFAULT_ACCOUNTS[i] ?? DEFAULT_ACCOUNTS[0], i));
  }
  // 端口去重：两个账号抢同一端口时第二个会连到同一个窗口，「看起来有两个其实是其一」
  const seen = new Set();
  for (const a of accountsCache) {
    let p = a.port;
    while (seen.has(p)) p += 1;
    a.port = p;
    seen.add(p);
  }
  return accountsCache;
}

/** 测试/配置热更用：清缓存下次重读文件 */
export function resetDoubaoAccounts() { accountsCache = null; }

/** 把 account（id 字符串 / 对象 / undefined）解析成账号定义。undefined → 第一个账号 */
export function resolveDoubaoAccount(account) {
  const list = listDoubaoAccounts();
  if (account == null || account === '') return list[0];
  if (typeof account === 'object' && account.port) return account;
  const key = String(account).trim();
  const hit = list.find((a) => a.id === key) ?? list.find((a) => String(a.port) === key);
  if (!hit) throw new Error(`未知豆包账号：${key}（可用：${list.map((a) => a.id).join(', ')}）`);
  return hit;
}

/** 默认账号（向后兼容：旧调用都落到它） */
export const DOUBAO_ACCOUNT = DEFAULT_ACCOUNTS[0];
/** @deprecated 保留导出给旧引用；多账号场景请用 resolveDoubaoAccount() */
export const DOUBAO_PROFILE = DEFAULT_ACCOUNTS[0].profile;
/** @deprecated 同上 */
export const DOUBAO_PORT = DEFAULT_ACCOUNTS[0].port;

/**
 * CDP 的 HTTP 端点。
 * 为什么不能写死 127.0.0.1：Chromium 的 --remote-debugging-port 在某些机器/版本上
 * 只绑定了 IPv6（实测：127.0.0.1 返回连接失败，localhost / [::1] 正常），
 * 写死 IPv4 就表现为「40 秒内未就绪」，而浏览器其实早就起来了。
 * 所以这里记住「上次成功的 host」，首次两种都试。（多账号下 host 缓存按账号分开存在 stateOf().host）
 */
const CDP_HOSTS = ['127.0.0.1', 'localhost'];

/** 拼 CDP 地址（优先该账号上次成功的 host） */
function cdpBase(account) {
  const a = resolveDoubaoAccount(account);
  const st = stateOf(a.id);
  return `http://${st.host ?? CDP_HOSTS[0]}:${a.port}`;
}

/** 带 host 兜底的 CDP 请求：失败就换下一个候选 host，成功则记住它（按账号记） */
async function cdpFetch(account, pathname, { timeoutMs = 0, init = {} } = {}) {
  const a = resolveDoubaoAccount(account);
  const st = stateOf(a.id);
  const hosts = st.host ? [st.host, ...CDP_HOSTS.filter((h) => h !== st.host)] : CDP_HOSTS;
  let lastErr = null;
  for (const h of hosts) {
    try {
      const opts = { ...init };
      if (timeoutMs) opts.signal = AbortSignal.timeout(timeoutMs);
      const res = await fetch(`http://${h}:${a.port}${pathname}`, opts);
      st.host = h;
      return res;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr ?? new Error('CDP 不可达');
}

/** 豆包对话页（新对话） */
export const DOUBAO_CHAT_URL = process.env.DOUBAO_URL ?? 'https://www.doubao.com/chat/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 豆包窗口互斥锁 ───────────────────────────────────────────────────
 * 为什么必须有：套图和抠图都会连同一个豆包窗口（9225）。两个都跑时，
 * 后启动的那个会 Page.navigate 把前一个的对话刷掉，结果图取不到、还会互相
 * 抢 Emulation.setFocusEmulationEnabled 的可见性，表现为「莫名超时」。
 * 所以进程内做单通道排队：同一时刻只允许一个 generateOne 操作**同一个**窗口。
 * 多账号下每个账号各一条链（stateOf().tail），两个窗口互不阻塞。
 * 只在本进程有效（api-server 是单进程，够用）；跨进程（如 CLI 与页面同时跑）不覆盖。
 */

/** 排队执行一段需要独占豆包窗口的任务；返回该任务自身的结果/异常。
 *  @param {object} [opts] label 日志标签；account 指定窗口（不传 = 第一个账号） */
export function withDoubaoLock(task, { label = '任务', account } = {}) {
  const a = resolveDoubaoAccount(account);
  const st = stateOf(a.id);
  const run = st.tail.then(async () => {
    const startedAt = Date.now();
    if (startedAt - st.lastReleaseAt > 50) {
      console.log(`[doubao-lock] 取得窗口（${label}）`);
    }
    try {
      return await task();
    } finally {
      st.lastReleaseAt = Date.now();
    }
  });
  // 链尾吞掉异常：否则一次失败会让后续所有任务都拿不到锁
  st.tail = run.then(() => {}, () => {});
  return run;
}

export async function cdpAlive(account) {
  try {
    await cdpFetch(account, '/json/version', { timeoutMs: 1500 });
    return true;
  } catch {
    return false;
  }
}

/** 按账号与真实屏幕尺寸计算窗口位置；窄屏改为级联，避免第二个窗口被放到屏幕外。 */
function doubaoWindowGeometry(account, screenW, screenH) {
  const all = listDoubaoAccounts();
  const idx = Math.max(0, all.findIndex((x) => x.id === account.id));
  const slots = Math.max(1, all.length);
  const sideBySide = screenW >= 1600;
  const slotW = Math.floor(screenW / (sideBySide ? slots : 1));
  return {
    left: sideBySide ? idx * slotW : idx * 40,
    top: sideBySide ? 0 : idx * 40,
    width: Math.min(Math.max(0, screenW - 20), Math.max(600, slotW - 10)),
    height: Math.min(Math.max(0, screenH - 20), Math.max(600, screenH - 60)),
  };
}

/**
 * 起豆包专用 Chromium（已有实例则复用）。多账号时按 account 起对应 profile/端口。
 * @param {string|object} [account] 不传 = 第一个账号
 * @returns {Promise<'reused'|'started'>}
 */
export async function ensureDoubaoBrowser(account) {
  const a = resolveDoubaoAccount(account);
  if (await cdpAlive(a)) {
    // 端口活着不代表这个窗口就是豆包：淘金出海等其它浏览器也可能占用同一端口。
    // 只有目标 profile 确实有主进程时才能复用，否则会把别人的窗口当成豆包，
    // 状态误报「未登录」，后续 Page.navigate 还会直接破坏对方页面。
    if (profileHolderPids(a.profile).length) return 'reused';
    throw new Error(`豆包端口 ${a.port} 已被其它浏览器实例占用，但目标 profile 未运行（${a.profile}）；拒绝复用。请关闭占用该端口的窗口，或为豆包账号配置独立端口。`);
  }
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chromium：${CHROME}`);
  fs.mkdirSync(a.profile, { recursive: true });

  // 窗口**并排**摆放，不是错开叠放。
  //
  // 为什么必须并排：豆包只有标签页 visible 时才会渲染回复。Chrome 把「被其它窗口完全遮挡」
  // 的标签页判成 hidden → 挂起 rAF → 豆包的 React 不再提交渲染 → 回复和结果图永远不进 DOM。
  // 实测：两个窗口叠着跑时，后面那个的提示词发出去了但**一直等不到回复**（卡到超时）。
  // 并排各占半屏就都不算被遮挡，才能真并行。
  const screenW = Number(process.env.DOUBAO_SCREEN_W) || 1920;
  const screenH = Number(process.env.DOUBAO_SCREEN_H) || 1080;
  // 初始位置先用配置/默认屏幕；openChat 连接后会按页面回报的真实屏幕尺寸再校正一次。
  const geometry = doubaoWindowGeometry(a, screenW, screenH);
  spawn(CHROME, [
    `--user-data-dir=${a.profile}`,
    `--remote-debugging-port=${a.port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    `--window-size=${geometry.width},${geometry.height}`,
    `--window-position=${geometry.left},${geometry.top}`,
    'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();

  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (await cdpAlive(a)) return 'started';
  }
  throw new Error('豆包浏览器启动失败（40 秒内未就绪）');
}

/**
 * 从 target 列表里挑出应该操作的那个页面。
 *
 * 为什么不能直接取 pages[0]：这个 Chromium 里会攒出 about:blank 标签（启动参数带的、
 * 或登录流程弹出的），而 /json/list 的顺序不保证。取第一个就会连到空白页 ——
 * 实测遇到过：状态接口误报「未登录」，出图也会跑在错的标签上。
 * 所以：优先豆包页面，其次空白页（可以拿来开新对话），最后才退而取第一个。
 */
async function pickTarget(account) {
  const list = await (await cdpFetch(account, '/json/list')).json();
  const pages = list.filter((t) => t.type === 'page');
  const chosen = pages.find((t) => String(t.url).includes('doubao.com'))
    ?? pages.find((t) => t.url === 'about:blank')
    ?? pages[0];
  if (!chosen) throw new Error('豆包窗口里没有可用页面');
  return chosen;
}

/** 关掉攒下来的空白标签（只关 about:blank，不碰豆包页面） */
export async function closeBlankTabs(account) {
  if (!(await cdpAlive(account))) return { closed: 0 };
  const list = await (await cdpFetch(account, '/json/list')).json();
  const blanks = list.filter((t) => t.type === 'page' && t.url === 'about:blank');
  for (const t of blanks) {
    await cdpFetch(account, `/json/close/${t.id}`);
  }
  return { closed: blanks.length };
}

/**
 * 连到**豆包页面**，返回最小 CDP 句柄。
 * evaluate 支持 awaitPromise —— 页面里 fetch 取值要靠它。
 */
export async function connect(account) {
  const target = await pickTarget(account);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  // 连接断了要把在途请求当场失败：响应永远不会来了，默默挂着会让整个任务卡死
  // （实测踩过：undici 收到超限消息后以 1006 关连接，之后每个 await 都变成永久等待）
  const failAll = (why) => {
    for (const [id, res] of pending) res({ id, error: { message: why } });
    pending.clear();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    pending.get(m.id)(m);
    pending.delete(m.id);
  };
  ws.onerror = () => failAll('CDP 连接出错（豆包窗口被关掉或调试端口断了）');
  ws.onclose = () => failAll('CDP 连接已关闭（豆包窗口被关掉或调试端口断了）');

  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { pending.delete(id); res({ id, error: { message: `发送失败：${e.message}` } }); }
  });

  const evaluate = async (expression, { awaitPromise = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.error) throw new Error(`CDP 调用失败：${r.error.message}`);
    if (r.result?.exceptionDetails) {
      throw new Error(`页面脚本报错：${r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails).slice(0, 200)}`);
    }
    return r.result?.result?.value;
  };

  return {
    send,
    evaluate,
    close: () => { try { ws.close(); } catch { /* 已关闭 */ } },
  };
}

/** 关掉我们起的那个窗口（用浏览器级 Browser.close，不是杀进程） */
export async function closeDoubaoBrowser(account) {
  if (!(await cdpAlive(account))) return { closed: false, reason: '豆包窗口本来就没开' };
  const v = await (await cdpFetch(account, '/json/version')).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  await sleep(800);
  try { ws.close(); } catch { /* 无所谓 */ }
  return { closed: true };
}

/**
 * 让页面的**逻辑视口**比物理窗口宽。
 *
 * 为什么需要：豆包的 UI 在物理宽度 ~950 时会折叠 —— 「图片生成」技能点开后比例按钮不出现，
 * 抠图直接报「切不到图像生成模式」。但两个窗口要并行又必须各占半屏（被遮挡的标签页会被判
 * hidden，豆包不渲染回复）。
 *
 * 解法：用 deviceMetrics 把布局视口撑到 1400，再 fitWindow 缩放进物理窗口。
 * 这样「可见」与「UI 够宽」同时成立。实测 deviceMetrics 确实能改变豆包的布局
 * （reload 后按钮数随 width 变化），不是纯视觉缩放。
 */
const WIDE_VIEWPORT = { width: Number(process.env.DOUBAO_VIEWPORT_W) || 1400, height: Number(process.env.DOUBAO_VIEWPORT_H) || 900 };

async function applyWideViewport(send) {
  try {
    const r = await send('Emulation.setDeviceMetricsOverride', {
      width: WIDE_VIEWPORT.width,
      height: WIDE_VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
      fitWindow: true,   // 关键：1400 的布局缩进 950 的窗口，否则右侧会被裁掉
    });
    // 失败要能看见：不报的话，后续会以「切不到图像生成模式」的名义失败，
    // 那个错误点完全指不到「视口没撑开」这个真实原因，排查会走大弯路。
    if (r?.error) console.warn(`[doubao] 撑宽视口失败：${r.error.message}`);
    return !r?.error;
  } catch (e) {
    console.warn(`[doubao] 撑宽视口异常：${e.message}`);
    return false;
  }
}

/**
 * 给该账号窗口的标题加前缀（如「[豆包账号 2]」），并在豆包改回原标题时自动补回。
 *
 * 为什么需要：两个窗口都是 Chromium 进程，任务栏图标一模一样、标题也都叫
 * 「豆包 - 字节跳动旗下 AI 智能助手」，人根本分不出谁是谁。图标换不了
 * （Windows 任务栏图标由 exe 决定，普通窗口不跟随 favicon），**标题是唯一可靠的区分**。
 *
 * 做法：注册成 "new document" 脚本，之后每次导航（含出图时的 Page.navigate）都会自动带上；
 * 当前页再用 evaluate 立即执行一次（addScript 只对下次导航生效）。
 * 幂等：window.__doubaoTitleTag 相同就直接返回，不会叠出多个 observer。
 */
async function ensureTitleTag(send, evaluate, account) {
  const a = resolveDoubaoAccount(account);
  const idx = listDoubaoAccounts().findIndex((x) => x.id === a.id);
  const prefix = `[${a.label || `账号 ${idx + 1}`}] `;
  const source = `(() => {
    const PREFIX = ${JSON.stringify(prefix)};
    const tag = () => {
      const t = document.title || '';
      if (t && !t.startsWith(PREFIX)) document.title = PREFIX + t;
    };
    if (window.__doubaoTitleTag === PREFIX) { tag(); return; }
    window.__doubaoTitleTag = PREFIX;
    const arm = () => {
      tag();
      const el = document.querySelector('title');
      // 盯 <title> 的文本变化：豆包是 SPA，路由切换会重设标题
      if (el && window.MutationObserver) {
        new MutationObserver(tag).observe(el, { childList: true, characterData: true, subtree: true });
      }
      // head 被整个重建时 observer 会失效，用低频定时兜底（2s，代价可忽略）
      setInterval(tag, 2000);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arm);
    else arm();
  })();`;
  const st = stateOf(a.id);
  // 先移除上次注册的：多次点「打开」不该叠出多份脚本
  if (st.titleScriptId) {
    try { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: st.titleScriptId }); } catch { /* 已失效 */ }
  }
  try {
    const r = await send('Page.addScriptToEvaluateOnNewDocument', { source });
    st.titleScriptId = r?.result?.identifier ?? null;
  } catch { st.titleScriptId = null; }
  try { await evaluate(source); } catch { /* 当前页设不上不影响主流程 */ }
}

/**
 * 打开（或复用）豆包对话页，并回报登录态。
 * @returns {Promise<{browser:string,url:string,title:string,loggedIn:boolean,hint:string}>}
 */
export async function openChat({ url = DOUBAO_CHAT_URL, account } = {}) {
  const browser = await ensureDoubaoBrowser(account);
  const { send, evaluate, close } = await connect(account);
  try {
    await send('Page.enable');
    // 先把窗口提到前台，再导航。
    //
    // 为什么需要：这个入口的文案是「打开豆包窗口登录」，但 ensureDoubaoBrowser 在窗口
    // 已经开着时只回 'reused'、不新开 —— 如果不再 bringToFront，窗口就留在后面（实测：
    // 窗口是 normal 状态、只是被别的窗口遮住），使用者只看到前端一条提示、找不到窗口。
    // 浏览器域的方法在页面 session 上可用（已实测 getWindowForTarget/setWindowBounds 都通）。
    try {
      await send('Page.bringToFront');
      const w = await send('Browser.getWindowForTarget');
      const windowId = w?.result?.windowId;
      // 最小化时只设 windowState 有时不会恢复位置；用真实屏幕尺寸一次性写完整 Bounds。
      if (windowId != null) {
        const screen = await evaluate('({ w: screen.availWidth || screen.width, h: screen.availHeight || screen.height })');
        const geometry = doubaoWindowGeometry(
          resolveDoubaoAccount(account),
          Number(screen?.w) || Number(process.env.DOUBAO_SCREEN_W) || 1920,
          Number(screen?.h) || Number(process.env.DOUBAO_SCREEN_H) || 1080,
        );
        await send('Browser.setWindowBounds', { windowId, bounds: { ...geometry, windowState: 'normal' } });
      }
    } catch { /* 提不到前台不影响导航与状态检测 */ }
    // 先把逻辑视口撑宽：窗口只有半屏宽，但豆包 UI 需要 1400 宽才不会折叠
    await applyWideViewport(send);
    // 再把标题前缀注册上（对下面这次导航以及之后的每次导航都生效）
    await ensureTitleTag(send, evaluate, account);
    await send('Page.navigate', { url });
    await sleep(4000);
    // 导航完成后立即再补一次：addScript 刚注册时，本次导航可能已经跑完了脚本注入时机
    try {
      const a = resolveDoubaoAccount(account);
      const idx = listDoubaoAccounts().findIndex((x) => x.id === a.id);
      const prefix = `[${a.label || `账号 ${idx + 1}`}] `;
      await evaluate(`(() => { const t = document.title || ''; if (t && !t.startsWith(${JSON.stringify(prefix)})) document.title = ${JSON.stringify(prefix)} + t; })()`);
    } catch { /* 标题设不上不影响主流程 */ }
    const info = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean);
      const txt = (document.body ? document.body.innerText : '').replace(/\\s+/g,' ');
      return {
        url: location.href,
        title: document.title,
        text: txt.slice(0, 300),
        // 「登录」按钮在 = 没登录（比看输入框可靠：未登录时输入框也在）
        hasLoginBtn: btns.includes('登录'),
        hasComposer: !!document.querySelector('[contenteditable="true"], textarea'),
        btnCount: btns.length,
      };
    })()`);
    return {
      browser,
      url: info?.url ?? url,
      title: info?.title ?? '',
      loggedIn: !!info?.hasComposer && info?.hasLoginBtn === false,
      hint: (info?.text ?? '').slice(0, 200),
    };
  } finally {
    close();
  }
}

/** 只读状态：窗口开没开、在哪一页。不开窗口、不导航 */
export async function doubaoStatus(account) {
  const a = resolveDoubaoAccount(account);
  if (!(await cdpAlive(a))) {
    return { open: false, account: a.id, profile: a.profile, port: a.port, hint: '豆包窗口未打开' };
  }
  const { evaluate, close } = await connect(a);
  try {
    const info = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean);
      return {
        url: location.href, title: document.title,
        text: (document.body ? document.body.innerText : '').replace(/\\s+/g,' ').slice(0, 200),
        loggedIn: !!document.querySelector('[contenteditable="true"], textarea') && !btns.includes('登录'),
      };
    })()`);
    return {
      open: true, account: a.id, profile: a.profile, port: a.port,
      url: info?.url ?? '', title: info?.title ?? '', loggedIn: !!info?.loggedIn, hint: info?.text ?? '',
    };
  } catch (e) {
    return { open: true, account: a.id, profile: a.profile, port: a.port, error: String(e.message).slice(0, 200) };
  } finally {
    close();
  }
}

/** 截图（排障用：卡住时把现场留下，比「失败了」三个字有用） */
/**
 * 页面文案里代表「这个账号今天出不了图」的提示（只收实测见过的原文）。
 *
 * 为什么要它：额度用尽时页面不报错、事件也不变，只是**不出图** —— 原来的等待循环只盯
 * `/rc_gen_image/` 的图，于是每张都干等到出图超时（300s）才判失败，一个没额度的账号
 * 能把整批拖成一场空等。识别到文案就立刻失败，由调用方把账号移出轮询池。
 */
export const QUOTA_HINTS = Object.freeze([
  '今日图片生成免费额度已用完',
  '开通订阅畅享更多额度',
  '额度已用完',
]);

/** 在一段页面正文里找额度提示；没有 → null */
export function quotaHitOf(text) {
  const s = String(text ?? '');
  for (const h of QUOTA_HINTS) if (s.includes(h)) return h;
  return null;
}

/** 额度用尽 → 带 code 的错误：调用方靠这个 code 把账号移出轮询池，而不是当成普通超时 */
export function quotaErrorOf(label, hit, accountId) {
  const e = new Error(`豆包账号「${label ?? accountId ?? '默认账号'}」今日图片生成额度已用完${hit ? `（页面提示：${hit}）` : ''}`);
  e.code = 'DOUBAO_QUOTA_EXHAUSTED';
  e.account = accountId ?? null;
  e.label = label ?? null;
  return e;
}

/**
 * 只读探一次额度：连上已有窗口读页面正文，不发消息、不点按钮。
 * 窗口没开 → closed；读不到正文 → unknown（**不**当成没额度，避免误伤可用账号）。
 * @returns {Promise<{account:string,label:string,state:'ok'|'exhausted'|'closed'|'unknown',hit?:string}>}
 */
export async function probeQuota(account) {
  const a = resolveDoubaoAccount(account);
  const base = { account: a.id, label: a.label };
  if (!(await cdpAlive(a))) return { ...base, state: 'closed' };
  const { evaluate, close } = await connect(a);
  try {
    const body = await evaluate("document.body ? document.body.innerText : ''");
    const hit = quotaHitOf(body);
    return hit ? { ...base, state: 'exhausted', hit } : { ...base, state: 'ok' };
  } catch (e) {
    return { ...base, state: 'unknown', error: String(e?.message ?? e).slice(0, 120) };
  } finally {
    close();
  }
}

export async function screenshot({ outFile, account } = {}) {
  const { send, close } = await connect(account);
  try {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (!r.result?.data) throw new Error('截图失败');
    const dst = outFile ?? path.join('data', 'pod', `doubao-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(path.resolve(dst)), { recursive: true });
    fs.writeFileSync(dst, Buffer.from(r.result.data, 'base64'));
    return { file: dst, bytes: fs.statSync(dst).size };
  } finally {
    close();
  }
}

// ── 生成一张图（实测跑通的步骤，全部基于 data-testid 锚点）──────
/** 页面上的固定锚点：豆包是 React 应用，data-testid 比 class 稳得多 */
const SEL = {
  skillImage: '[data-testid=skill_bar_button_3]',
  composer: '[data-testid=chat_input]',
  input: '[data-testid=chat_input_input]',
  fileInput: 'input[data-testid=upload-file-input]',
  uploadBtn: '[data-testid=upload_file_button]',
  sendBtn: '[data-testid=chat_input_send_button]',
};

/**
 * 豆包出图的比例档位（图像生成模式 · 作曲栏那个按钮点开的弹出层）。
 * 实测（2026-11-21，Chrome 142 / 豆包网页版）就这 8 个，顺序即界面上的排布。
 * 为什么必须是白名单：豆包只认这几个字面量，传别的进去既选不中也不会报错 ——
 * 出图比例就 silently 保持原样，正是「以为设了其实没设」那类假阳性。
 */
export const DOUBAO_RATIOS = Object.freeze(['自动', '1:1', '9:16', '2:3', '3:4', '4:3', '3:2', '16:9']);
/**
 * 比例**选择器**里没有、但豆包照样能出的档位。
 *
 * 机制（使用方观察）：豆包发消息时会在提示词末尾追加比例段；图像模式停在「自动比例」时，
 * 它按提示词末尾那个比例出图。所以这类档位不点选择器，改成「选择器=自动 + 提示词末尾补『，1:2』」。
 * 别把它塞进 DOUBAO_RATIOS —— 那会去弹层里找一个根本不存在的选项，然后超时抛错。
 */
export const EXTRA_RATIOS = Object.freeze(['1:2']);
/** 页面/任务配置可选的全部比例 = 选择器原生档 + 提示词补丁档 */
export const SUPPORTED_RATIOS = Object.freeze([...DOUBAO_RATIOS, ...EXTRA_RATIOS]);

/** 把比例段缀到提示词末尾：已是比例段就替换，否则去掉尾部标点再补「，比例」 */
/**
 * 抹掉提示词里 Codex 自己写进去的**画布比例值**，只保留系统指定的那一个。
 *
 * 为什么必须做：反推指令要求「覆盖整体构图」，Codex 就会顺势把比例也写进描述
 * （实测：「宽高比例约为 0.77:1」「纵向约 4:5 比例」）。这些值和系统末尾拼的比例
 * 直接矛盾，而豆包实测会跟 Codex 那句 —— 于是要 2:3 的图出成 1408×1760(0.800)。
 *
 * 只删**数字比例值**，不碰「按原图比例完整保留」「大小比例保持原样」这类描述：
 * 那些是说「别改动原有构图」，不是指定画布比例，删了会让指令失去约束力。
 *
 * 匹配范围（都要命中）：
 *   · 数字比例     0.77:1 / 4:5 / 3:2 / 16:9
 *   · 带小数       0.667:1
 *   · 前后包裹词   「约为」「约」「是」「为」「宽高比例」「长宽比」「比例」等
 * 把整句里从比例词到数字的那一段抹掉，句子里剩下的文字保留。
 */
const RATIO_VALUE_RE = /(?:宽高比例|长宽比|宽高比|纵横比|比例)?\s*(?:约|大约|大致|为|是|等于|按)?\s*\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?/g;
/** 删掉数字比例后可能残留的破句尾巴：「宽高比例约」「比例约」「纵横比为」…… */
const RATIO_TAIL_RE = /(?:宽高比例|长宽比|宽高比|纵横比|比例)\s*(?:约|大约|大致|为|是|等于|按|就是)?\s*(?=[,，。；！？]|$)/g;

export function stripRatioValues(prompt) {
  const text = String(prompt ?? '');
  if (!text) return text;
  // 全角数字先归一成半角：Codex 偶尔写「４：５」，而下面的正则只认 \d。
  // 不归一就会漏掉，漏掉的那个比例会和系统末尾拼的比例同时出现在提示词里。
  // 等长替换（只动数字字形，不动其它字符）。
  const norm = text.replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  // 只处理含 "N:N" 的片段；纯文字的「保持原图比例」不受影响
  return norm
    .replace(RATIO_VALUE_RE, '')
    .replace(RATIO_TAIL_RE, '')
    // 收尾：把删剩的标点空壳一次理干净。
    //   前面两条正则的前缀是可选的，会把紧邻的逗号一起吃掉，留下「，。」「，，「」这类残渣，
    //   所以这里用「任意空白 + 标点 + 任意空白」的重复来兜，而不是逐类 replace（顺序敏感，容易漏）。
    .replace(/[\s]*[,，。；！？][\s]*([,，。；！？])[\s]*/g, '$1')
    .replace(/[\s]*[,，][\s]*$/g, '')
    .replace(/[\s]+([,，。；！？])/g, '$1')
    .trim();
}

export function withRatioTail(prompt, ratio) {
  const text = stripRatioValues(String(prompt ?? '')).trim();
  if (!ratio) return text;
  const at = text.lastIndexOf('，');
  if (at >= 0 && /^[\d.]+:[\d.]+[,，。.\s]*$/.test(text.slice(at + 1))) {
    return text.slice(0, at + 1) + ratio;
  }
  return text.replace(/[。.!！?？\s]+$/, '') + '，' + ratio;
}
/** 默认 3:2：POD 印刷稿的主用比例；调用方不传就用它 */
export const DEFAULT_DOUBAO_RATIO = '3:2';

/**
 * 作曲栏里那个「当前比例」按钮（没有 data-testid，只能按文本认）。
 * 图像生成模式下它在作曲栏底部，文本**随当前档位变**：
 *   · 自动档  → 「自动比例」（不是「自动」！弹层里的选项才叫「自动」）
 *   · 具体档位 → 「3:2」「16:9」…
 * 实测踩过：只认「自动」会在自动档下永远找不到这个按钮，然后误判成「不在图像生成模式」。
 */
const RATIO_BTN_EXPR = [
  '(function () {',
  '  var bar = document.querySelector("' + SEL.composer + '");',
  '  if (!bar) return null;',
  '  var bs = bar.querySelectorAll("button,[role=button]");',
  '  for (var i = 0; i < bs.length; i++) {',
  '    var t = (bs[i].textContent || "").trim();',
  '    if (t === "自动比例" || /^\\d+:\\d+$/.test(t)) {',
  '      var r = bs[i].getBoundingClientRect();',
  '      if (r.width > 0) return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: t };',
  '    }',
  '  }',
  '  return null;',
  '})()',
].join('\n');

/** 当前档位 → 归一化成档位名（「自动比例」归成「自动」，好与 DOUBAO_RATIOS 比对） */
const normalizeRatioText = (t) => (t === '自动比例' ? '自动' : t);

/**
 * 弹出层里「文本正好是 target」的那个选项按钮。
 *
 * 为什么要排除作曲栏内部：作曲栏自己也有一个同文本的按钮（显示当前档位），
 * 不排除就会点到「开关」而不是「选项」，弹出层关掉、比例什么都没变。
 * 判定用「不在 ' + SEL.composer + ' 里」，比坐标可靠（弹出层位置随窗口尺寸变）。
 */
/**
 * 弹出层里「文本正好是 target」的那个选项。
 *
 * ⚠ 不能靠「不在 chat_input 里」来排除当前档位按钮：实测比例弹层**就渲染在
 * composer 内部**，那么排会把真选项一起排掉。改成排除当前档位按钮**及其子树** ——
 * 只有它（和它内部的 span）文本会等于当前档位，弹层选项的文本是目标档位。
 */
function ratioOptionExpr(target) {
  return [
    '(function () {',
    '  var want = ' + JSON.stringify(target) + ';',
    '  var bar = document.querySelector("' + SEL.composer + '");',
    '  if (!bar) return null;',
    // 先定位当前档位按钮（文本是「自动比例」或某个 x:y），它是要排除的对象
    '  var curBtn = null;',
    '  var bs = bar.querySelectorAll("button,[role=button]");',
    '  for (var i = 0; i < bs.length; i++) {',
    '    var t = (bs[i].textContent || "").trim();',
    '    if (t === "自动比例" || /^\\d+:\\d+$/.test(t)) { curBtn = bs[i]; break; }',
    '  }',
    '  // 全文档找目标选项；排除当前档位按钮本身和它的子树',
    '  var all = document.querySelectorAll("button,[role=button],[role=menuitem],[role=option],div,span");',
    '  for (var j = 0; j < all.length; j++) {',
    '    var el = all[j];',
    '    if (curBtn && (el === curBtn || curBtn.contains(el))) continue;',
    '    if ((el.textContent || "").trim() !== want) continue;',
    '    var r = el.getBoundingClientRect();',
    '    if (r.width <= 0) continue;',
    '    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };',
    '  }',
    '  return null;',
    '})()',
  ].join('\n');
}

/** 真实鼠标点击（mouseMoved → pressed → released）。
 *  为什么不用 el.click()：实测这个比例按钮的 JS .click() 打不开弹出层（React 的合成事件
 *  要真实指针序列才认），而发送按钮又是另一套脾气（.click() 与指针点击都不行，只有 Enter）。
 *  所以每个元素都得按实测来，不能想当然套用同一招。 */
async function realClick(send, box) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
  await sleep(120);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(60);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
}

/**
 * 把豆包的出图比例设成 target。
 *
 * 为什么值得单独一步：豆包默认给的是方图（实测 1536×1536），而 POD 印刷稿要的是
 * 面板原比。提示词里写「画布宽高比以面板为准」豆包并不理会 —— 比例只能在这个选择器里设。
 *
 * 设不成就抛错，不静默继续：继续下去会安静地产出错误比例的图，
 * 那比当场失败更难发现（与代理失效不静默直连同一条纪律）。
 */
async function selectRatio(send, evaluate, target) {
  if (!DOUBAO_RATIOS.includes(target)) {
    throw new Error(`不支持的出图比例 ${JSON.stringify(target)}（豆包只有：${DOUBAO_RATIOS.join(' / ')}）`);
  }

  // ① 找比例按钮。找不到≠不在图像生成模式：**新会话里技能栏只是「列出」了图像生成这个选项，
  //    并没有真的切过去**（实测：此时作曲栏 16 个按钮全是技能 chip + 「快速」，没有比例按钮）。
  //    而既有的模式判断用的是「作曲栏文本含『图像生成』」—— 技能 chip 就在作曲栏里，
  //    所以那个判断恒为真、点击被跳过，模式一直停在「快速」。
  //    所以这里补一次真实点击把模式切过去（只点一次：反复点会把模式点开又关掉）。
  let cur = await evaluate(RATIO_BTN_EXPR);
  if (!cur) {
    await evaluate(`(() => { const b = document.querySelector('${SEL.skillImage}'); if (b) b.click(); return !!b; })()`);
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !cur) {
      await sleep(600);
      cur = await evaluate(RATIO_BTN_EXPR);
    }
  }
  if (!cur) throw new Error('找不到出图比例按钮（切到图像生成模式后仍然没有；锚点：' + await evaluate(listTestIds) + '）');

  // ② 已经是目标档位就什么都不做（省掉一次弹窗，也少一个失效点）
  if (normalizeRatioText(cur.text) === target) return;

  // 先等按钮就绪：见 ③ 的实测说明
  await sleep(2500);

  // ③ 点开弹出层，等目标选项真的出现。
  //    ⚠ 刚切完图像生成模式时比例按钮虽已在 DOM 里，但点击**尚未就绪** —— 立即点
  //    不会打开弹层。实测四种时序：立即点 ✗／切后等 3s ✓／hover 800ms ✓／JS click ✗。
  //    就绪时间有波动（同一份代码先后跑出成功与失败），所以不能赌一个固定 sleep：
  //    · 先等 2.5s 让按钮就绪（覆盖实测成功的路径）；
  //    · 每次尝试**重新读坐标** —— 上一次点击可能改变布局，旧坐标会点空；
  //    · 加长 hover（realClick 只 hover 120ms，这里 500ms）—— 实测 hover 更久必开。
  let opt = null;
  for (let attempt = 1; attempt <= 4 && !opt; attempt++) {
    const btn = (await evaluate(RATIO_BTN_EXPR)) ?? cur;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn.x, y: btn.y });
    await sleep(500);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
    await sleep(60);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
    const optDeadline = Date.now() + 2500;
    while (Date.now() < optDeadline && !opt) {
      await sleep(400);
      opt = await evaluate(ratioOptionExpr(target));
    }
    if (!opt && attempt < 4) await sleep(1500);   // 给页面就绪时间再重点
  }
  if (!opt) throw new Error(`点开出图比例后没找到「${target}」选项（当前档位：${cur.text}）`);
  await realClick(send, opt);

  // ④ 复核：作曲栏显示的档位必须变成目标值，否则就是「点了没生效」
  const okDeadline = Date.now() + 6000;
  let after = null;
  while (Date.now() < okDeadline) {
    await sleep(400);
    after = await evaluate(RATIO_BTN_EXPR);
    if (after && normalizeRatioText(after.text) === target) return;
  }
  throw new Error(`出图比例没变成「${target}」（现在还是「${after?.text ?? '未知'}」）`);
}

/** 「只回文字」的宽限：豆包常见是文字先到、图随后同一条消息里补上 */
const TEXT_ONLY_GRACE_MS = 25000;

/** 单张出图的等待上限（不含人工验证码时间）。实测单张约 37s，300s 太长：卡住一张会把同账号后面的全部堵住。可用环境变量调大 */
const DEFAULT_GEN_TIMEOUT_MS = Number(process.env.DOUBAO_GEN_TIMEOUT_MS) || 90000;
/** 人工处理图片验证码的最长等待；超过就放弃这一张，别无限占着账号锁 */
const CAPTCHA_MAX_WAIT_MS = Number(process.env.DOUBAO_CAPTCHA_MAX_WAIT_MS) || 10 * 60 * 1000;
/** 验证码通过后，若还没有任何出图进展的最长等待（超过就判卡住并快速失败） */
const POST_CAPTCHA_MAX_MS = Number(process.env.DOUBAO_POST_CAPTCHA_MAX_MS) || 90000;
/** 验证码通过后多久还没动静，就检查「消息是不是根本没发出去」并补发一次 */
const POST_CAPTCHA_RESEND_MS = 15000;

/**
 * 探测页面上是否有「可见的」验证码弹层，返回其文字片段；没有 → null。
 * 只在弹层/对话框/验证码容器/验证码 iframe 里找，不扫整页正文，
 * 避免豆包回复里恰好出现「验证」二字被误判。
 * ⚠ 豆包验证码的真实 DOM 未实测（来自用户描述：图片验证码），这里按通用特征匹配，
 *   首次命中会在日志里打出文字，方便之后收紧。
 */
const CAPTCHA_EXPR = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) return false;
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const TXT = /(安全验证|人机验证|图片验证|验证码|请完成.{0,6}验证|拖动.{0,6}滑块|按顺序点击|依次点击|点击.{0,8}(图|下方|文字)|向右滑动)/;
  const frames = [...document.querySelectorAll('iframe')].filter((f) => /captcha|verify|geetest|turing/i.test(f.src || '') && vis(f));
  if (frames.length) return 'iframe:' + (frames[0].src || '').slice(0, 80);
  const boxes = document.querySelectorAll('[role=dialog],[class*=captcha i],[id*=captcha i],[class*=verify i],[class*=modal i],[class*=mask i]');
  for (const el of boxes) {
    if (!vis(el)) continue;
    const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (t.length < 400 && TXT.test(t)) return t.slice(0, 80);
    if (/captcha/i.test((el.className || '') + ' ' + (el.id || ''))) return 'class:' + String(el.className || el.id).slice(0, 60);
  }
  return null;
})()`;

/** 结果图的 CDN 路径特征（豆包把生成图放 /rc_gen_image/ 下，与界面图标 /rc/icon/ 区分开） */
const RESULT_PATH = '/rc_gen_image/';

/**
 * 页面上已经渲染出来的生成结果图 URL。DOM 是唯一真相：结果图的 src 就是那份签名 CDN 直链。
 * 靠 DOM 而不是 Network 域，是因为开了 Network 域会被它的 CDP 事件洪流挤爆连接（见 fetchResultBytes）。
 */
const RESULT_IMGS_EXPR = `(() => [...document.querySelectorAll('img')]
  .map((i) => i.currentSrc || i.src || '')
  .filter((u) => u.indexOf('${RESULT_PATH}') >= 0))()`;

/**
 * 等一个条件成立。
 *
 * 为什么不直接用 sleep：页面是 SPA，navigate 后要等水合；固定时长要么不够（找不到元素）、
 * 要么浪费。这里改成「轮询到条件成立为止」，超时了报出当时到底有什么。
 */
async function waitFor(evaluate, expr, { timeoutMs = 30000, intervalMs = 700, label = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await evaluate(expr); } catch (e) { last = `报错: ${e.message}`; }
    if (last === true) return true;
    await sleep(intervalMs);
  }
  throw new Error(`等待「${label}」超时（${Math.round(timeoutMs / 1000)}s），当前状态：${JSON.stringify(last)?.slice(0, 300)}`);
}

/**
 * 「豆包回了文字但没出图」探针：最后一条助手消息**已经说完**（出现操作栏）且里面没有结果图。
 * 返回该消息的尾部文字（给报错用），否则 null。
 *
 * 为什么要它：等结果那段只认 `/rc_gen_image/`，一旦豆包拒答/只让你改描述（纯文本回复），
 * 就只能是空等满 300s —— 实测一次卡死 300s 还把同一账号的下一张排了 5 分钟队。
 */
const TEXT_ONLY_REPLY_EXPR = `(() => {
  const msgs = [...document.querySelectorAll('[data-testid=receive_message]')];
  const last = msgs.at(-1);
  if (!last) return null;
  const done = !!last.querySelector('[data-testid=message_action_bar]');
  const hasImg = !!last.querySelector('[data-testid=message_image_content] img, img[src*="${RESULT_PATH}"]');
  return done && !hasImg ? (last.innerText || '').trim().slice(-300) : null;
})()`;

/** 当前页面有哪些 testid 锚点（差异化了就靠它重新对锚点） */
const listTestIds = `(() => [...document.querySelectorAll('[data-testid]')].map(e => e.getAttribute('data-testid')).filter((v,i,a) => a.indexOf(v) === i).join(','))()`;

/** CDP 的 send 不会 reject（连接断了就永远不 resolve），关键步骤套个超时兜底 */
const cdpWithTimeout = (p, ms = 8000) => Promise.race([
  p,
  new Promise((res) => setTimeout(() => res({ error: { message: `CDP 调用超时（${ms}ms）` } }), ms)),
]);

/** 派发一次真实 Enter 键事件（React 只认 CDP 键事件，页面里自己 dispatchEvent 造的不算） */
async function dispatchEnter(send) {
  const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await send('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r', ...base });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/**
 * 判断消息到底发出去没有，两个信号任一条成立即算发出：
 *   · 输入框被清空（发出后豆包会清掉编辑器内容）
 *   · 页面路径不再是裸的 /chat/（发出会建出新会话 /chat/<id>）
 * 为什么要判断：按钮兜底只能在这两条都还没成立时点，否则会把「生成中」的按钮点成「停止生成」。
 * 为什么读 textContent：标签页不在前台时 innerText 会返回空串（实测踩过）。
 */
async function waitSent({ evaluate, expr, timeoutMs = 6000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await evaluate(`({ t: ${expr}, p: location.pathname })`);
      if (!r?.t) return true;
      if (r.p && !/^\/chat\/?$/.test(r.p)) return true;
    } catch { /* 页面切走时 evaluate 会报错，继续轮询 */ }
    await sleep(700);
  }
  return false;
}

/**
 * PNG 结构完整性校验（TASK-000 截断缺陷修复的落地闸门）。
 *
 * 为什么必须做：POC 实证（run-4469d007832f/evidence/poc-suit-consistency.json）——
 *   Page 域的 getResourceContent 取回大图会被截断（该路径 10/25 截断），而旧判据只校
 *   `buf.length > 1024`，于是「声明 8192 字节 IDAT、实际只给 1024 字节」的截断文件被当成
 *   成功落盘，之后解码才抛「PNG 块长度越界」。同一条取图路被 cutout 探针与 podImage 共用。
 *
 * 实现取「**逐块累加声明长度 vs 实际剩余字节**」而不是「zlib.inflateSync 解出来再按行数校验」：
 *   · 前者 O(块数) 且能在第一个越界块上就报出精确字节数（"IDAT 声明 N 字节，实际只剩 M"），
 *     错误信息直接告诉人「差多少字节」；
 *   · 后者要把整个 IDAT 拼起来解压，截断时只会得到一句 "unexpected end of file"，
 *     且对一张几 MB 的图白付一次 inflate 成本。
 *   截断的本质就是「块声明长度 > 文件实际剩余」，所以逐块累加是**充分**的（不缺字节就不可能
 *   在中途断掉）；另外补一条 `IEND` 必须见到，挡住「刚好断在块边界、缺结束块」那种截断。
 *
 * 覆盖范围**只到 PNG**（豆包结果图就是 PNG）：JPEG/WebP 不做结构深校验，由调用方的
 * `isProbablyImage` 魔数 + 长度把关（不硬套 PNG 逻辑）。因此：
 *   · 完整 PNG            → 返回 true
 *   · 非 PNG（JPEG/WebP） → 返回 true（本函数不猜其它格式，交给魔数+长度）
 *   · PNG 签名在不完整文件上 → **throw**（让调用方把这条路记成失败并落到下一条）
 */
export function assertPngComplete(buf) {
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return true; // 非 PNG：不深校验
  let off = 8;
  let sawIhdr = false;
  let sawIend = false;
  let idatChunks = 0;
  let idatBytes = 0;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const start = off + 8;
    if (start + len + 4 > buf.length) {
      const label = type === 'IDAT' ? 'IDAT' : `块 ${type}`;
      throw new Error(`PNG 不完整：${label} 声明 ${len} 字节，实际只剩 ${Math.max(0, buf.length - start)}（文件被截断）`);
    }
    if (type === 'IHDR') sawIhdr = true;
    else if (type === 'IDAT') { idatChunks += 1; idatBytes += len; }
    else if (type === 'IEND') { sawIend = true; break; }
    off = start + len + 4;
  }
  if (!sawIhdr) throw new Error('PNG 不完整：缺 IHDR（文件被截断）');
  if (!idatChunks || idatBytes <= 0) throw new Error('PNG 不完整：没有 IDAT 数据块（文件被截断）');
  if (!sawIend) throw new Error('PNG 不完整：缺 IEND 结束块（文件被截断）');
  return true;
}

/**
 * 魔数判定「这团字节是不是图片」，并对能廉价校验结构的格式**顺带校完整性**。
 * 旧判据只校 `buf.length > 1024`，于是「豆包 CDN 的 ~82 字节占位/错误页 HTML」也能被当成
 * 成功结果落盘。这里按 PNG / JPEG / WebP 三种魔数分流，非图片字节直接判失败。
 *
 * 为什么 WebP 也要校结构：POC 实测 getResourceContent 对大图会截断（10/25），而截断的 WebP
 * 只有 RIFF/WEBP 头是完好的 —— 不校 RIFF 尺寸就会把「声明 900KB、实际 2KB」当成功落盘，
 * 落盘名还硬编码 .png，直到下游解码才炸（TASK-000 同族缺陷）。
 */
export function isProbablyImage(b) {
  if (!b || b.length < 12) return false;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;      // PNG（深度校验走 assertPngComplete）
  if (b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9) return true; // JPEG SOI…EOI
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    // RIFF 尺寸字段（LE u32，不含 'RIFF'+size 头 8 字节）必须与实收字节数吻合，否则就是截断
    const riffLen = b.readUInt32LE(4) + 8;
    return riffLen <= b.length;
  }
  return false;
}

/** 按魔数推导扩展名：落盘名必须与真实格式一致（旧代码硬编码 .png，JPEG/WebP 会被打错后缀）。 */
export function imageExtOf(b) {
  if (!b || b.length < 12) return '.png';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return '.png';
}

/**
 * 取回结果图的字节，返回 {buf, via, tried}。
 *
 * ⚠ 为什么**不开 Network 域**（不用那条看起来更直接的 getResponseBody 路）：
 *   豆包页面一旦被 Network 域监听，会持续吐出大量 CDP 事件（请求头、上传体、WebSocket 帧），
 *   实测会把 Node 内置 WebSocket（undici）的单条消息上限挤爆 —— 报
 *   「Max decompressed message size exceeded」并以 1006 关掉连接，
 *   之后**所有** CDP 调用都变成永久等待（踩过一次，排查很久）。
 *   所以全程不开 Network 域：结果图从 DOM 里找 URL，字节用 Page 域要过来。
 *
 * 两条路，逐条试；全失败时把每条的原因一起报出来（比「失败了」三个字有用）：
 *   ① 带 Referer 的直连 —— 防盗链只差个来源头时能救；POC 实测 0/5 截断，对大图可靠
 *      （原先它在第 ② 位，结果大图都从会截断的 getResourceContent 出来，见 TASK-000）
 *   ② Page 域的 getResourceContent —— 页面已加载资源的原始内容（DevTools「来源」面板同一条路）；
 *      POC 实测 10/25 截断，降为兜底；图可能还没加载完，所以带轮询重试
 *
 * ⚠ 每条路都要**独立 try**：完整性校验失败只是「这条路不行」，必须把原因记进 tried[]
 *   再落到下一条路；让 assertPngComplete 的 throw 直接穿出函数，就等于把两条路合成了一条。
 */
async function fetchResultBytes({ send, url, timeoutMs = 60000 }) {
  const tried = [];
  // deadline 覆盖**两条路的总耗时**（旧代码只在路径②前起算，路径①的直连可以无偿占用 60s，
  // 调用方传的 timeoutMs 对直连毫无约束 —— 最坏 60+60=120s 远超名义值）。
  const deadline = Date.now() + timeoutMs;
  // 三道一起判：长度 + 魔数 + PNG 结构完整性。旧判据只校长度，是截断缺陷的根因。
  const okBuf = (b) => b && b.length > 1024 && isProbablyImage(b) && assertPngComplete(b);
  let frameId = null;

  // ① 带 Referer 的直连（原路径②，POC 实测 0/5 截断 → 提前为第一条路）
  try {
    const remain = Math.max(1000, Math.min(60000, deadline - Date.now()));
    const res = await fetch(url, { headers: { Referer: 'https://www.doubao.com/' }, signal: AbortSignal.timeout(remain) });
    if (!res.ok) tried.push(`直连：HTTP ${res.status}`);
    else {
      const buf = Buffer.from(await res.arrayBuffer());
      try {
        if (okBuf(buf)) return { buf, via: 'direct-fetch', tried };
        tried.push(`直连：${buf.length} 字节，未通过完整性校验`);
      } catch (e) {
        tried.push(`直连：${e.message ?? e}`);
      }
    }
  } catch (e) {
    tried.push(`直连：${e.message ?? e}`);
  }

  // ② Page.getResourceContent（原路径①，POC 实测 10/25 截断 → 降为轮询兜底）
  while (Date.now() < deadline) {
    if (frameId === null) {
      const tree = await cdpWithTimeout(send('Page.getResourceTree'));
      if (tree.error) {
        tried.push(`getResourceTree：${tree.error.message}`);
        // frameId 保持 null：旧代码在 error 时把它置成 ''（非 null），此后 `frameId === null`
        // 永假、`if (frameId)` 永假 → 路径②一次 getResourceContent 都不发，只剩空转到 deadline。
        // 优先级对调后路径②是唯一兜底，这个既有缺陷被放大，必须让下一轮重新取 frameTree。
      } else {
        frameId = tree.result?.frameTree?.frame?.id ?? '';
      }
    }
    if (frameId) {
      const g = await cdpWithTimeout(send('Page.getResourceContent', { frameId, url }), 20000);
      if (g.error) tried.push(`getResourceContent：${g.error.message}`);
      else {
        const buf = g.result.base64Encoded ? Buffer.from(g.result.content, 'base64') : Buffer.from(g.result.content, 'utf8');
        try {
          if (okBuf(buf)) return { buf, via: 'cdp-getResourceContent', tried };
          tried.push(`getResourceContent：只 ${buf.length} 字节，未通过完整性校验`);
        } catch (e) {
          tried.push(`getResourceContent：${e.message ?? e}`);
        }
      }
    }
    await sleep(1500);
  }

  throw new Error(`取回结果图失败（两条路都试过）：${[...new Set(tried)].join(' / ')}`);
}

/**
 * 跑一次「上传参考图 → 填提示词 → 发送 → 等结果 → 落盘」。
 *
 * 为什么每张图都新建对话：
 *   · 同一对话里连续发图，模型会带着上文（上一张的描述）理解新图，结果会串味
 *   · 新对话里「新出现的 /rc_gen_image/ 图」就是明确的完成信号，不会误拿上一张的结果
 *
 * 取图为什么不用「下载原图」按钮、也不直连 CDN：
 *   · 那个按钮只在鼠标悬停时才出现，多一层失效点
 *   · 结果图 CDN 是签名直链 + 防盗链（Node 直连只给 ~82 字节占位），页面内 fetch 被 CORS 挡
 *   所以结果图从 DOM 里找 URL，字节走 Page.getResourceContent（见 fetchResultBytes）。
 *
 * ⚠ 刻意**不开 Network 域**（原因见 fetchResultBytes 顶部：开了会被它的 CDP 事件洪流
 *   挤爆 Node 内置 WebSocket，连接以 1006 关闭后所有 CDP 调用永久挂起）。
 */
/**
 * 生成一张图（**独占豆包窗口**，与抠图/套图其它调用排队）。
 * 包装层只做互斥，逻辑仍在 generateOneInner 里，签名与返回值不变。
 */
export async function generateOne(opts = {}) {
  const account = opts.account;
  return withDoubaoLock(() => generateOneInner(opts), {
    label: '生成 ' + (opts.basename ?? path.basename(String(opts.imagePath ?? opts.imagePaths?.[0] ?? '图'))),
    // 锁按账号分：两个窗口各一条队列，互不阻塞（之前是全局一条，第二个窗口只会排队干等）
    account,
  });
}

async function generateOneInner({
  imagePath, imagePaths, prompt, outDir = 'data/pod/out', basename, timeoutMs = DEFAULT_GEN_TIMEOUT_MS, onStep, ratio = DEFAULT_DOUBAO_RATIO,
  account,
} = {}) {
  // 多张参考图：imagePaths 优先（第一张仍作为产物命名的主图）；单张调用照旧用 imagePath
  const imgs = (Array.isArray(imagePaths) && imagePaths.length ? imagePaths : [imagePath])
    .filter(Boolean).map((p) => path.resolve(p));
  if (!imgs.length) throw new Error('参考图为空');
  const missing = imgs.filter((p) => !fs.existsSync(p));
  if (missing.length) throw new Error(`参考图不存在：${missing.join(', ')}`);
  if (!String(prompt ?? '').trim()) throw new Error('提示词为空');
  // 比例以**提示词末尾**为准，选择器一律停在「自动」。
  //
  // 实测（2026-11-23，同一张图/同一段提示词，只改比例来源）：
  //   · 选择器点 2:3 / 9:16 → 产物都是 1920x1280（3:2），选择器没生效；
  //   · 选择器点 1:1 且提示词也写 1:1 → 仍是 1920x1280（选择器反而把提示词盖掉）；
  //   · 选择器=自动 + 提示词末尾「，比例」→ 2:3=1280x1920 / 9:16=1152x2048 / 3:2=1920x1280 /
  //     1:1=1536x1536 / 1:2=1088x2176，五种全对。
  // 所以只走一条路：选择器自动 + 提示词补比例。别再点选择器 —— 它既不可靠，还会和提示词打架。
  // 2026-12-03 复测（同一张盖毯、同一段提示词、目标 2:3）：
  //   · 点选择器 + 提示词尾巴 → 连出 3 张全错（3:2、1:1、3:2）；
  //   · 不点选择器、只用提示词尾巴 → 3 张里 2 张对（1280x1920）。
  // 与 2026-11-23 的结论一致：**选择器会跟提示词打架**。
  // 所以默认只走一条路：选择器不动 + 提示词末尾补比例；
  // 真的需要再试选择器时设 DOUBAO_RATIO_PICKER=on（保留下面的实现便于以后复测）。
  const usePicker = process.env.DOUBAO_RATIO_PICKER === 'on';
  const pickerRatio = ratio;
  const promptText = ratio && ratio !== '自动' ? withRatioTail(prompt, ratio) : String(prompt);

  const step = (s) => { try { onStep?.(s); } catch { /* 进度回调不该影响主流程 */ } };
  const startedAt = Date.now();
  const name = basename ?? path.basename(imgs[0], path.extname(imgs[0]));

  await ensureDoubaoBrowser(account);
  const { send, evaluate, close } = await connect(account);
  try {
    await send('DOM.enable');
    await send('Page.enable');
    // 让页面保持「可见」。豆包窗口常常被别的窗口挡住，Chrome 的窗口遮挡检测会把标签页标成
    // hidden，从而挂起 rAF —— 豆包的 React 就不再提交渲染，回复（带结果图）压根不会进 DOM，
    // 等多久都等不到（实测：hidden 时结果图永不出现；翻成 visible 后 5s 内就出现）。
    // ⚠ bringToFront 只能短暂生效（窗口马上又被挡住），焦点模拟才是稳定的那条。
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    // 逻辑视口撑到 1400（物理窗口只有半屏宽，不撑宽的话豆包 UI 会折叠到点不出比例按钮）
    await applyWideViewport(send);

    step('新建对话');
    await send('Page.navigate', { url: DOUBAO_CHAT_URL });
    // 等输入框出现 = 页面水合完成（navigate 后立刻找元素是找不到的，实测踩过）
    await waitFor(evaluate, `!!document.querySelector('${SEL.input}')`, { timeoutMs: 40000, label: '新对话输入框' });

    step('切换图像生成模式');
    // 先等技能栏出来，避免水合未完成时空点
    await waitFor(evaluate, `!!document.querySelector('${SEL.skillImage}')`, { timeoutMs: 25000, label: '图像生成入口' });
    // 「是否已在图像生成模式」的判据**不能**看作曲栏文本含不含『图像生成』：
    // 技能栏那一排 chip（对话/项目/图像生成/视频生成…）本来就是 [data-testid=chat_input] 的
    // 子元素，所以那个判断**恒为 true**，点击从来没执行过 —— 模式一直停在「快速」，
    // 出图能成功纯粹是因为提示词以「生成图片：」开头且带参考图，豆包自己会路由过去。
    // 哪天它不再自动路由，抠图就会静默失败，而日志还显示「模式切换成功」。
    // 可靠判据是**只在图像生成模式下才存在**的元素：比例按钮（或模型选择器）。
    const inImageMode = async () => !!(await evaluate(RATIO_BTN_EXPR));
    // 批量抠图时偶发：点击落在水合未完成/视口未撑开的页面上被吞掉，之后比例按钮永远不出现。
    // 所以最多尝试 3 轮：每轮先重新撑宽视口，点技能按钮（第 2 轮起改用真实鼠标点击），
    // 只等 8s；仍不在图像模式才进下一轮，第 3 轮前整页重载。
    // 每轮点之前都先判 inImageMode，已切过去就不再点（反复点会把模式开了又关）。
    const clickSkill = async (real) => {
      if (!real) {
        await evaluate(`(() => { const b = document.querySelector('${SEL.skillImage}'); if (b) b.click(); return !!b; })()`);
        return;
      }
      const pt = await evaluate(`(() => { const b = document.querySelector('${SEL.skillImage}'); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null; })()`);
      if (!pt) return;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    };
    for (let attempt = 1; attempt <= 3 && !(await inImageMode()); attempt++) {
      if (attempt > 1) step(`切换图像生成模式：第 ${attempt} 次重试`);
      if (attempt === 3) {
        await send('Page.navigate', { url: DOUBAO_CHAT_URL });
        await waitFor(evaluate, `!!document.querySelector('${SEL.input}')`, { timeoutMs: 40000, label: '新对话输入框' });
        await waitFor(evaluate, `!!document.querySelector('${SEL.skillImage}')`, { timeoutMs: 25000, label: '图像生成入口' });
      }
      await applyWideViewport(send);
      await sleep(800);
      await clickSkill(attempt >= 2);
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !(await inImageMode())) await sleep(500);
    }
    if (!(await inImageMode())) {
      throw new Error('切不到图像生成模式（点了技能按钮后比例按钮仍未出现；锚点：' + await evaluate(listTestIds) + '）');
    }

    // 出图比例：默认**只靠提示词末尾的「，比例」**，选择器保持页面默认（不点）。
    // DOUBAO_RATIO_PICKER=on 才点选择器 —— 实测点了反而更不准（见上面 promptText 那段）。
    if (usePicker && ratio && ratio !== '自动') {
      step(`设出图比例：${ratio}（点选择器，DOUBAO_RATIO_PICKER=on）`);
      await selectRatio(send, evaluate, pickerRatio);
    } else if (ratio && ratio !== '自动') {
      step(`出图比例：${ratio}（写在提示词末尾，不动选择器）`);
    }

    // 上传参考图：直接给隐藏的 file input 设文件（比拦文件选择框少一层不确定）。
    // 若 input 还没挂上，先点一下上传按钮把它催出来。
    step('上传参考图');
    await waitFor(evaluate, `(() => {
      if (document.querySelector('${SEL.fileInput}')) return true;
      const b = document.querySelector('${SEL.uploadBtn}');
      if (b) b.click();
      return false;
    })()`, { timeoutMs: 20000, label: '上传输入框（upload-file-input）' });

    // 拿 file input 的句柄：DOM.getDocument({depth:-1}) 会把整棵 DOM 拉过来（实测 400KB+），
    // 而这里只要一个元素，用 Runtime 拿 objectId 更省也更稳。
    // 附件就绪的判据不能用「composer 里有 img」：技能栏那排图标也是 composer 的子元素
    // （实测 11 张），所以拿上传前的张数当基线，比基线多才算附件到了。
    const composerImgs = (await evaluate(`document.querySelectorAll('${SEL.composer} img').length`)) ?? 0;
    const h = await send('Runtime.evaluate', { expression: `document.querySelector('${SEL.fileInput}')` });
    const objectId = h.result?.result?.objectId;
    if (!objectId) throw new Error('拿不到上传输入框的句柄；当前锚点：' + await evaluate(listTestIds));
    await send('DOM.setFileInputFiles', { files: imgs, objectId });
    // 附件就绪判据要等**全部**参考图到位（N 张就等基线 +N），否则提示词会在图还没传完时发出去
    await waitFor(evaluate, `document.querySelectorAll('${SEL.composer} img').length >= ${composerImgs + imgs.length}`, { timeoutMs: 60000, intervalMs: 1000, label: '参考图附件就绪（' + imgs.length + ' 张）' });

    step('填入提示词');
    // 传完附件后焦点落在附件区，纯 JS focus() 不总生效（ProseMirror 的内容区要真点击才接焦点），
    // 于是 insertText 打空、后面误报「提示词没填进输入框」。改成：先 CDP 真点一下，再 focus，再插入，
    // 插入后仍为空就重试（最多 3 次）。
    const focusInput = async () => {
      const box = await evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (!ed) return null; const r = ed.getBoundingClientRect(); return r.width > 0 ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null; })()`);
      if (box) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await sleep(120);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
        await sleep(60);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
        await sleep(300);
      }
      return evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (!ed) return false; ed.focus(); return true; })()`);
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      await focusInput();
      await send('Input.insertText', { text: promptText });
      await sleep(800);
      const got = String(await evaluate(`(document.querySelector('${SEL.input}')?.textContent || '').trim()`));
      if (got) break;
      if (attempt === 3) break;
      await sleep(1200);
    }
    await sleep(600);

    // 发送判据是「输入框被清空」，所以填词必须先真的填进去（填不进去就分不清
    // 「没发出去」和「根本没内容可发」，那会静默把空消息当成已发送）。
    // 用 textContent：标签页不在前台时 innerText 返回空串（实测踩过）。
    const inputText = `(document.querySelector('${SEL.input}')?.textContent || '').trim()`;
    if (!String(await evaluate(inputText) ?? '')) throw new Error(`提示词没填进输入框（当前锚点：${await evaluate(listTestIds)}`);
    step('发送');
    await waitFor(evaluate, `!!document.querySelector('${SEL.sendBtn}')`, { timeoutMs: 15000, label: '发送按钮' });
    // 实测：这个发送按钮的 JS .click() 与 CDP 指针点击都不生效，只有真实键盘 Enter 发得出去。
    // 但也出现过「Enter 后输入框没被清空、随后点按钮才发出」，所以两条都留着：
    // 先派发 Enter，只在「确认还没发出去」时才点按钮兜底——
    // 消息一旦发出去输入框会被清空/会话已建立，那时再点按钮就变成「停止生成」，会把正在出的图掐掉。
    await evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (ed) ed.focus(); return !!ed; })()`);
    await dispatchEnter(send);
    if (!(await waitSent({ evaluate, expr: inputText }))) {
      step('发送（Enter 没反应，点按钮兜底）');
      await evaluate(`(() => { const b = document.querySelector('${SEL.sendBtn}'); if (b) b.click(); return !!b; })()`);
      if (!(await waitSent({ evaluate, expr: inputText }))) {
        let shot = null;
        try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-send-fail-${Date.now()}.png`), account })).file; } catch { /* 截图失败不掩盖原错 */ }
        throw new Error(`没能把消息发出去${shot ? `，现场截图：${shot}` : ''}；当前锚点：${await evaluate(listTestIds)}`);
      }
    }

    // 等结果：以「DOM 里出现 /rc_gen_image/ 的图」为准
    step('等待生成');
    let pick = null;
    // 「只回文字」判定的起始时刻：宽限期内图片晚到就不算失败
    let textOnlySince = null;
    let genDeadline = Date.now() + timeoutMs;
    // 缩略图兜底的计时起点：必须是「开始等结果」而不是函数开头（那里还含导航/上传/发送，
    // 90s 的 60% 只有 54s，会过早退而求其次拿到低清缩略图）
    const waitStartedAt = Date.now();
    // 验证码人工处理的时间不计入超时：累计暂停时长，从 deadline 与 60% 判据里扣掉
    let pausedMs = 0;
    let captchaSince = null;
    let afterCaptchaAt = null;
    let resent = false;
    while (Date.now() < genDeadline) {
      await sleep(3000);
      let cap = null;
      try { cap = await evaluate(CAPTCHA_EXPR); } catch { /* 页面切换瞬间 evaluate 会报错，下轮再看 */ }
      if (cap) {
        // 误判保险：弹层判据是通用特征，万一误命中而结果图其实已出，不能被它拦住 10 分钟
        try {
          const early = ((await evaluate(RESULT_IMGS_EXPR)) ?? []).filter((u) => u.indexOf('qvalue') < 0);
          if (early.length) { pick = early.at(-1); console.warn(`[doubao] 验证码判据命中但结果图已出，按已出图处理：${cap}`); break; }
        } catch { /* 取不到就按验证码处理 */ }
        if (captchaSince === null) {
          captchaSince = Date.now();
          console.warn(`[doubao] 检测到验证码：${cap}`);
          step('豆包弹出验证码，请在豆包窗口里手动完成');
          try { await send('Page.bringToFront'); } catch { /* 提不到前台不影响等待 */ }
        }
        if (Date.now() - captchaSince > CAPTCHA_MAX_WAIT_MS) {
          let shot = null;
          try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-captcha-${Date.now()}.png`), account })).file; } catch { /* 截图失败不掩盖原错 */ }
          const e = new Error(`豆包验证码 ${Math.round(CAPTCHA_MAX_WAIT_MS / 60000)} 分钟内没人处理，放弃这一张${shot ? `（现场截图：${shot}）` : ''}`);
          e.code = 'DOUBAO_CAPTCHA_TIMEOUT';
          throw e;
        }
        continue;
      }
      if (captchaSince !== null) {
        const waited = Date.now() - captchaSince;
        pausedMs += waited;
        genDeadline += waited;
        captchaSince = null;
        afterCaptchaAt = Date.now();
        textOnlySince = null;
        step('验证码已通过，继续等待出图');
        // 过验证后重新确认焦点模拟 + 视口：人工操作期间窗口常被切走/遮挡，豆包会停止渲染
        try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch { /* 无所谓 */ }
        await applyWideViewport(send);
      }
      const urls = (await evaluate(RESULT_IMGS_EXPR)) ?? [];
      // 优先拿非压缩变体（qvalue 是界面缩略图，几万字节；原图是 MB 级）
      const full = urls.filter((u) => u.indexOf('qvalue') < 0);
      pick = (full.length ? full : urls).at(-1) ?? null;
      if (pick && pick.indexOf('qvalue') < 0) break;
      if (pick && Date.now() - waitStartedAt - pausedMs > timeoutMs * 0.6) break;
      // 过验证码后的「卡住」兜底：
      //   ① 一段时间没动静且输入框里还躺着提示词 = 验证码打断了发送 → 补发一次 Enter（只补一次，
      //      且只在确认「没发出去」时才补，否则会重复出图、白耗额度）
      //   ② 总等待超过 POST_CAPTCHA_MAX_MS 仍没出图 → 快速失败并留截图，不再干等
      if (afterCaptchaAt !== null && !pick) {
        const since = Date.now() - afterCaptchaAt;
        if (!resent && since > POST_CAPTCHA_RESEND_MS) {
          const pending = String((await evaluate(inputText)) ?? '');
          const replies = Number(await evaluate("document.querySelectorAll('[data-testid=receive_message]').length")) || 0;
          if (pending && replies === 0) {
            resent = true;
            step('验证码后消息没发出去，补发一次');
            await evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (ed) ed.focus(); return !!ed; })()`);
            await dispatchEnter(send);
            await waitSent({ evaluate, expr: inputText });
            afterCaptchaAt = Date.now();
          }
        }
        if (since > POST_CAPTCHA_MAX_MS) {
          let shot = null;
          try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-after-captcha-${Date.now()}.png`), account })).file; } catch { /* 截图失败不掩盖原错 */ }
          const e = new Error(`豆包过完验证码后 ${Math.round(POST_CAPTCHA_MAX_MS / 1000)}s 仍没出图，判定卡住${shot ? `（现场截图：${shot}）` : ''}`);
          e.code = 'DOUBAO_STALLED_AFTER_CAPTCHA';
          throw e;
        }
      }
      // 没图可拿 → 先看是不是额度用尽：命中就立刻失败，不必等满 300s（原来这段是纯空等）
      const quotaHit = quotaHitOf(await evaluate("document.body ? document.body.innerText : ''"));
      if (quotaHit) {
        const acct = resolveDoubaoAccount(account);
        throw quotaErrorOf(acct.label, quotaHit, acct.id);
      }
      // 再判「只回了文字、没出图」：留 TEXT_ONLY_GRACE_MS 宽限（图片常在同一消息里晚到），
      // 宽限过了还不出来就立刻失败 —— 比空等 300s 快 10 倍，且错误里带豆包原话。
      const onlyText = await evaluate(TEXT_ONLY_REPLY_EXPR);
      if (onlyText) {
        if (textOnlySince === null) textOnlySince = Date.now();
        else if (Date.now() - textOnlySince > TEXT_ONLY_GRACE_MS) {
          let shot = null;
          try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-textonly-${Date.now()}.png`), account })).file; } catch { /* 截图失败不掩盖原错 */ }
          throw new Error(`豆包只回了文字、没出图：${onlyText.slice(-160)}${shot ? `（现场截图：${shot}）` : ''}`);
        }
      } else {
        textOnlySince = null;
      }
    }
    if (!pick) {
      let shot = null;
      try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-fail-${Date.now()}.png`), account })).file; } catch { /* 截图失败不掩盖原错 */ }
      const tail = String(await evaluate("document.body ? document.body.innerText : ''") ?? '').trim().slice(-160);
      throw new Error(`等豆包生成结果超时（${Math.round(timeoutMs / 1000)}s）${shot ? `，现场截图：${shot}` : ''}${tail ? `；页面尾部：${tail}` : ''}`);
    }

    step('取回结果图');
    const absOut = path.resolve(outDir);
    fs.mkdirSync(absOut, { recursive: true });
    const r = await fetchAndSaveResult({ send, url: pick, name, absOut });

    return { ...r, ms: Date.now() - startedAt };
  } finally {
    close();
  }
}

/**
 * 取回结果图 → 落盘前完整性闸门 → 写盘。
 *
 * 为什么从 generateOne 里抽出来（TASK-000）：落盘前这第二道闸门是压力测试才发现的漏修点 ——
 * 只修 fetchResultBytes 内的 okBuf，>1024 字节的截断图仍会从 generateOne 落盘。抽成独立函数
 * 才能被离线回归用例（scripts/verify-doubao-fetch.mjs）直接驱动，不必为了跑一条断言去起真浏览器。
 * 行为与抽出来之前逐字节一致：先 fetchResultBytes，再判完整性，最后才 writeFileSync。
 *
 * `_fetchResultBytes` 只给离线回归用例用：桩掉取图路，专测「落盘前这道闸门真的会拦」——
 * 正常链路上 okBuf 已经把截断图挡在 fetchResultBytes 里了，不注入就摸不到这道闸门。
 * 生产调用一律不传。
 */
export async function fetchAndSaveResult({ send, url, name, absOut, timeoutMs, _fetchResultBytes }) {
  const fetchBytes = _fetchResultBytes ?? fetchResultBytes;
  const got = await fetchBytes({ send, url, timeoutMs });
  if (!got?.buf?.length) {
    throw new Error(`取回结果图返回空（via=${got?.via ?? '未知'}）；试过的路径：${[...new Set(got?.tried ?? [])].join(' / ') || '（无）'}`);
  }
  // 扩展名按魔数推导：JPEG/WebP 结果若硬编码 .png 落盘，下游按 PNG 解析会得到打不开/后缀错标的文件。
  const dst = path.join(absOut, `${name}${imageExtOf(got.buf)}`);
  // 落盘前第二道闸门（TASK-000）：旧判据只校一个「够不够 1024 字节」，于是 >1024 字节的
  // 截断图仍会被 writeFileSync 落盘 —— fetchResultBytes 内的 okBuf 修了也不够，必须在这里
  // 再判一次。assertPngComplete 对不完整的 PNG 是 throw 而不是返回 false，所以包一层 try，
  // 让两种失败形态都归到同一句「取回的结果图不完整」上，并带上 via / 字节数 / 双路原因。
  let complete = false;
  let why = '';
  try {
    complete = isProbablyImage(got.buf) && !!assertPngComplete(got.buf);
  } catch (e) {
    complete = false;
    why = String(e?.message ?? e);
  }
  if (!complete) {
    throw new Error(`取回的结果图不完整（${got.via}，${got.buf.length} 字节）${why ? `：${why}` : ''}；试过的路径：${[...new Set(got.tried)].join(' / ')}`);
  }
  fs.writeFileSync(dst, got.buf);
  return { file: dst, url, bytes: got.buf.length, via: got.via };
}
