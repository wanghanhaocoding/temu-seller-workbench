/**
 * 浏览器动作 —— 对应老客户端首页的两个按钮
 *
 *   登录     → 起 Chromium 走中国站登录（auto-login.mjs），跑完自动换票
 *   打开店铺 → 复用同一个 Chromium profile，注入国际站 cookie 后打开卖家后台
 *
 * 两个动作共用同一个 profile 与 CDP 端口，所以「登录」留下的窗口会被「打开店铺」直接复用。
 */

import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveTemuBase } from './temu-base-url.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = process.env.TEMU_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/7009';
const PORT = Number(process.env.CDP_PORT ?? 9224);

/** 打开店铺的目标地址（改成中国站就换这个 env；默认值从 server/temu-base-url.mjs 解析，不写 host 字面量） */
export const SELLER_URL = process.env.TEMU_SELLER_URL ?? resolveTemuBase({ site: 'global' }).baseUrl + '/';

const LOG_LIMIT = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 登录：子进程 + 日志缓冲 ────────────────────────────
const login = { running: false, startedAt: 0, finishedAt: 0, exitCode: null, log: [] };

export function loginStatus() {
  return { ...login, log: login.log.slice(-LOG_LIMIT) };
}

/** 起一次登录；已在跑则拒绝，避免两个窗口抢同一个 profile */
export function startLogin() {
  if (login.running) return { started: false, reason: '登录正在进行中' };

  login.running = true;
  login.startedAt = Date.now();
  login.finishedAt = 0;
  login.exitCode = null;
  login.log = [];

  // --keep-open：登录完把窗口留着，点「打开店铺」可以直接复用
  const child = spawn(process.execPath, ['auto-login.mjs', '--keep-open'], { cwd: ROOT });

  const push = (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (line.trim()) login.log.push(line);
    }
    if (login.log.length > LOG_LIMIT * 2) login.log.splice(0, login.log.length - LOG_LIMIT);
  };

  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('error', (e) => {
    login.log.push(`启动失败: ${e.message}`);
    login.running = false;
    login.exitCode = -1;
  });
  child.on('close', (code) => {
    login.running = false;
    login.exitCode = code;
    login.finishedAt = Date.now();
  });

  return { started: true };
}

// ── Chromium / CDP ────────────────────────────────────
async function cdpAlive() {
  try {
    await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

/** 用 Temu profile 起 Chromium（已有实例则复用） */
async function ensureBrowser() {
  if (await cdpAlive()) return 'reused';
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chromium: ${CHROME}`);

  spawn(CHROME, [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000',
    'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();

  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (await cdpAlive()) return 'started';
  }
  throw new Error('浏览器启动失败（40 秒内未就绪）');
}

/** 连到第一个 page target，返回最小 CDP 句柄 */
async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('浏览器里没有可用页面');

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

  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return r.result?.result?.value;
  };

  return { send, evaluate, close: () => { try { ws.close(); } catch {} } };
}

/**
 * 打开店铺：注入国际站 cookie → 导航到卖家后台
 * @param {{ cookie: string, url?: string }} opts cookie 由调用方从当前有效会话取
 */
export async function openShop({ cookie, url = SELLER_URL } = {}) {
  if (!cookie) throw new Error('没有国际站会话，请先登录');

  const launched = await ensureBrowser();
  const { send, evaluate, close } = await connect();

  try {
    await send('Network.enable');
    await send('Page.enable');

    const host = new URL(url).hostname;
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    let cookieCount = 0;

    for (const part of cookie.split(';')) {
      const kv = part.trim();
      const i = kv.indexOf('=');
      if (i < 1) continue;
      const r = await send('Network.setCookie', {
        name: kv.slice(0, i),
        value: kv.slice(i + 1),
        domain: host,
        path: '/',
        secure: true,
        expires,
      });
      if (!r.error && r.result?.success !== false) cookieCount += 1;
    }

    if (!cookieCount) throw new Error('cookie 注入失败');

    await send('Page.navigate', { url });
    await sleep(5000);

    const finalUrl = await evaluate('location.href');
    const title = await evaluate('document.title');
    const text = await evaluate('document.body ? document.body.innerText.slice(0, 200) : ""');

    return {
      browser: launched,
      cookieCount,
      url: finalUrl ?? url,
      title: title ?? '',
      // 落在登录/授权页说明 cookie 没被接受
      loggedIn: !/login|authentication/i.test(finalUrl ?? ''),
      hint: (text ?? '').split('\n').filter(Boolean).slice(0, 3).join(' | '),
    };
  } finally {
    close();
  }
}
