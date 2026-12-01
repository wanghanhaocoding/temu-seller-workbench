/**
 * 淘金出海 —— 专用浏览器窗口（登录态来源）
 *
 * 为什么要单独开一个窗口：淘金出海的接口鉴权是 `Authorization: Bearer <accessToken>`，
 * 而这个 token 只存在于**已登录浏览器的 localStorage**（键 `taojin_auth`，值是含
 * accessToken/refreshToken/user 的 JSON）。要用它的接口，就得有一个登录态可用的浏览器。
 *
 * 两条路都能走：
 *   · 你手工从 F12 复制 token 给我 —— 快，但 token 会过期，每次失效都要重来
 *     （技能文档里 `401 → 重取裸 token` 就是个反复出现的痛点）
 *   · 你在这个专用窗口里登录一次，之后我自己从它的 localStorage 取 —— 一次性麻烦，永久免重贴
 * 选后者。窗口独立 profile + 独立端口，与 Temu（9224）、豆包（9225）三方隔离，
 * 互不干扰，也不动那两个。
 *
 * 关键设计：**token 不离开浏览器。**
 * 所有业务请求都用 `callApi()` 在**页面里**发（同源 + 页面自己的 localStorage token），
 * Node 侧只拿到响应体。这样 token 永远不进 Node 内存、不进日志、不落盘
 * —— 比「先读出来再传给 Node」强一个量级。
 *
 * ⚠ 能力边界：这是消费级网页的接口，字段/路径一变就会失效；且**接口不是对外公开的**，
 * 是前端里反推出来的。详情与契约见 docs/FEATURES-OUR-TOOL.md。
 */

import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
/** 独立 profile：绝不与 Temu（userData/7009）、豆包（userData/doubao）共用 */
export const TAOJIN_PROFILE = process.env.TAOJIN_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/taojin';
/** 9224 = Temu，9225 = 豆包，这里用 9226 */
export const TAOJIN_PORT = Number(process.env.TAOJIN_CDP_PORT ?? 9226);

/** 订单工作台（就是使用者日常用的那一页，登录也在这里做） */
export const TAOJIN_ORDER_URL = process.env.TAOJIN_URL
  ?? 'https://taojinchuhai.cn/merchant/orders';

/** 登录态在 localStorage 里的键 */
export const TAOJIN_AUTH_KEY = 'taojin_auth';
/** 接口前缀（前端 axios 的 baseURL 就是这个） */
export const TAOJIN_API_BASE = '/api';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function cdpAlive() {
  try {
    await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

/** 起淘金出海专用 Chromium（已有实例则复用），直接开在订单页 */
export async function ensureTaojinBrowser() {
  if (await cdpAlive()) return 'reused';
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chromium：${CHROME}`);
  fs.mkdirSync(TAOJIN_PROFILE, { recursive: true });

  spawn(CHROME, [
    `--user-data-dir=${TAOJIN_PROFILE}`,
    `--remote-debugging-port=${TAOJIN_PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1500,1000',
    '--window-position=260,90',
    TAOJIN_ORDER_URL,
  ], { detached: true, stdio: 'ignore' }).unref();

  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (await cdpAlive()) return 'started';
  }
  throw new Error('淘金出海浏览器启动失败（40 秒内未就绪）');
}

/**
 * 挑出该操作的页面。
 * 与豆包那边同一个理由：这个 Chromium 会攒出 about:blank 标签，/json/list 的顺序不保证，
 * 取 pages[0] 会连到空白页（实测踩过）。所以优先淘金出海页面。
 */
async function pickTarget() {
  // 刚启动（或刚落地址）时页面会短暂停在 about:blank，直接取它会误报「没登录」。
  // 所以：优先含 taojinchuhai 的页面；只有空白页时先等一会儿再退回空白页。
  let blank = null;
  for (let i = 0; i < 8; i++) {
    const list = await (await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/list`)).json();
    const pages = list.filter((t) => t.type === 'page');
    const hit = pages.find((t) => String(t.url).includes('taojinchuhai'));
    if (hit) return hit;
    blank = pages.find((t) => t.url === 'about:blank') ?? pages[0] ?? null;
    if (i < 7) await sleep(400);
  }
  if (!blank) throw new Error('淘金出海窗口里没有可用页面');
  return blank;
}

/** 连到淘金出海页面，返回最小 CDP 句柄 */
export async function connect() {
  const target = await pickTarget();

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };

  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async (expression, { awaitPromise = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.result?.exceptionDetails) {
      throw new Error(`页面脚本报错：${r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails).slice(0, 200)}`);
    }
    return r.result?.result?.value;
  };

  return { send, evaluate, close: () => { try { ws.close(); } catch { /* 已关闭 */ } } };
}

/** 关掉攒下来的空白标签（只关 about:blank） */
export async function closeBlankTabs() {
  if (!(await cdpAlive())) return { closed: 0 };
  const list = await (await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/list`)).json();
  const blanks = list.filter((t) => t.type === 'page' && t.url === 'about:blank');
  for (const t of blanks) await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/close/${t.id}`);
  return { closed: blanks.length };
}

/**
 * 导入登录态：把外部拿到的 taojin_auth JSON 原样写进专用窗口的 localStorage。
 *
 * 为什么需要这条：登录态本该只留在浏览器里，但用户可能已经在**日常浏览器**登录了淘金出海，
 * 而我们拿不到它（Chrome 的 LocalStorage 是 LevelDB + Snappy 块压缩；Cookies 库被浏览器独占）。
 * 于是提供一条显式导入：写完之后一切照旧（token 留在这个窗口里，请求仍在页面里发）。
 *
 * 约束：只接受合法 JSON 且必须带 accessToken；不落盘、不回显 token。
 */
export async function importAuth(authJson) {
  const raw = String(authJson ?? '').trim();
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('登录态不是合法 JSON'); }
  if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) {
    throw new Error('登录态里没有 accessToken');
  }
  await ensureTaojinBrowser();
  const { send, evaluate, close } = await connect();
  try {
    await send('Page.enable');
    const href = await evaluate('location.href');
    if (!String(href).includes('taojinchuhai')) {
      await send('Page.navigate', { url: TAOJIN_ORDER_URL });
      await sleep(4000);
    }
    await evaluate(`localStorage.setItem(${JSON.stringify(TAOJIN_AUTH_KEY)}, ${JSON.stringify(raw)})`);
    // 写完刷一下：让 SPA 读到新登录态（顺带让它自己去做续期）
    await send('Page.navigate', { url: TAOJIN_ORDER_URL });
    await sleep(4000);
  } finally {
    close();
  }
  const st = await taojinStatus();
  if (!st?.loggedIn) throw new Error('导入后仍未识别为已登录（登录态可能已过期，请重新登录一次）');
  return st;
}

/**
 * 窗口状态（**只读**，不开窗口、不导航）。
 *
 * 刻意**不返回 token**，连片段都不返回 —— 只回「登没登、什么时候过期、还剩多久」。
 * 与 Ark 密钥那条口径一致：只进不出。
 */
export async function taojinStatus() {
  if (!(await cdpAlive())) {
    return { open: false, loggedIn: false, hint: '窗口没开。点「打开淘金出海窗口」，在里面登录一次。' };
  }
  const c = await connect();
  try {
    const raw = await c.evaluate(`(() => {
      let auth = null;
      try { auth = JSON.parse(localStorage.getItem(${JSON.stringify(TAOJIN_AUTH_KEY)}) || 'null'); } catch {}
      return JSON.stringify({
        url: location.href,
        title: document.title,
        hasToken: !!(auth && auth.accessToken),
        userName: (auth && auth.user && (auth.user.nickname || auth.user.username || auth.user.name)) || null,
        expiresAt: (auth && auth.accessTokenExpiresAt) || null,
      });
    })()`);
    const s = JSON.parse(raw ?? '{}');
    const remainMin = s.expiresAt ? Math.round((new Date(s.expiresAt).getTime() - Date.now()) / 60000) : null;
    return {
      open: true,
      url: s.url,
      title: s.title,
      loggedIn: !!s.hasToken,
      userName: s.userName,
      tokenExpiresAt: s.expiresAt,
      tokenRemainMin: remainMin,
      hint: s.hasToken
        ? (remainMin !== null && remainMin <= 0 ? '登录态看起来已过期，重新登录一次（或刷新页面）' : null)
        : '还没登录：在这个窗口里扫码/账号登录一次，之后我就能自己取登录态了',
    };
  } finally {
    c.close();
  }
}

/**
 * 在**页面里**调淘金出海接口。token 由页面自己从 localStorage 取，
 * 同源请求、不带 CORS，Node 侧只拿到响应文本 —— **token 不进 Node**。
 *
 * 两种方法都需要（实测的，不是猜的）：
 *   · POST /merchant/order/temu/page、/merchant/order/temu/status-summary
 *   · GET  /common/file/view-url?sceneCode=&objectKey=   ← 对象键换可访问 URL；
 *         用 POST 打它会回 `code=405`（方法不对），所以 GET 分支是必需的
 *
 * 401 与 403 必须分开看：401 = 登录态没了（该重新登录）；403 = token 被认了但
 * 这个路径不让看 —— 实测 2026-12-01 订单接口迁到 /merchant 前缀后，旧路径就是 403。
 *
 * @param {'GET'|'POST'} [opts.method] GET 时 body 当 query 参数用（值为 undefined 的会丢掉）
 * @returns {Promise<any>} 解出来的 `data` 字段（信封 {code,msg,data} 的 data）
 */
export async function callApi(path, body, { timeoutMs = 60000, method = 'POST' } = {}) {
  if (!(await cdpAlive())) throw new Error('淘金出海窗口没开，先点「打开淘金出海窗口」并登录');
  const c = await connect();
  try {
    const isGet = String(method).toUpperCase() === 'GET';
    const qs = isGet
      ? Object.entries(body ?? {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&')
      : '';
    const url = TAOJIN_API_BASE + path + (qs ? `?${qs}` : '');
    const expr = `(async () => {
      let auth = null;
      try { auth = JSON.parse(localStorage.getItem(${JSON.stringify(TAOJIN_AUTH_KEY)}) || 'null'); } catch {}
      const token = auth && auth.accessToken;
      if (!token) return JSON.stringify({ error: '没有登录态：请在窗口里先登录淘金出海' });
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ${timeoutMs});
      try {
        const res = await fetch(${JSON.stringify(url)}, {
          method: ${JSON.stringify(isGet ? 'GET' : 'POST')},
          headers: { ${isGet ? '' : "'Content-Type': 'application/json', "}Authorization: 'Bearer ' + token },
          ${isGet ? '' : `body: ${JSON.stringify(JSON.stringify(body ?? {}))},`}
          signal: ctrl.signal,
        });
        const text = await res.text();
        return JSON.stringify({ httpStatus: res.status, text });
      } catch (e) {
        return JSON.stringify({ error: '请求失败：' + (e && e.message ? e.message : String(e)) });
      } finally {
        clearTimeout(timer);
      }
    })()`;
    const raw = await c.evaluate(expr, { awaitPromise: true });
    const r = JSON.parse(raw ?? '{}');
    if (r.error) throw new Error(r.error);
    if (r.httpStatus === 401) {
      throw new Error('登录态无效（HTTP 401）：在窗口里重新登录淘金出海');
    }
    if (r.httpStatus === 403) {
      // token 有效但路径被据：多半是接口前缀变了（例如迁到 /merchant），不是掉登录
      throw new Error(`无权限访问（HTTP 403）：登录态有效但接口被拒，通常是接口路径已变（看到的是 ${path}）`);
    }
    let env = null;
    try {
      env = JSON.parse(r.text);
    } catch {
      throw new Error(`接口返回的不是 JSON（HTTP ${r.httpStatus}）：${String(r.text).slice(0, 180)}`);
    }
    // 信封：{code, msg, data}。前端 axios 拦截器判的就是 code !== 0
    if (env?.code !== 0 && env?.code !== 200) {
      throw new Error(`接口业务失败：code=${env?.code} ${env?.msg ?? ''}`.trim());
    }
    return env?.data ?? env;
  } finally {
    c.close();
  }
}

/** 关掉窗口（浏览器级 Browser.close，不是杀进程） */
export async function closeTaojinBrowser() {
  if (!(await cdpAlive())) return { closed: false, reason: '窗口本来就没开' };
  const v = await (await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/version`)).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await new Promise((res) => {
    ws.onmessage = res;
    ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    setTimeout(res, 3000);
  });
  try { ws.close(); } catch { /* 忽略 */ }
  for (let i = 0; i < 15; i++) {
    await sleep(500);
    if (!(await cdpAlive())) return { closed: true };
  }
  return { closed: false, reason: '发了关闭指令但端口还在（可能有别的进程占了）' };
}
