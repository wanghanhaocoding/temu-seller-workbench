/**
 * 请求抓取器 —— 注入会话后访问页面，抓取真实 API 请求
 *
 * 用法：
 *   node capture.mjs <页面URL> [等待秒数]
 *   node capture.mjs https://agentseller.temu.com/goods/stock-edit 20
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = 'C:/Users/wanghanhao/.pi/browser-profiles/temu-capture';
const PORT = Number(process.env.CDP_PORT ?? 9225);

const targetUrl = process.argv[2];
const waitSec = Number(process.argv[3] ?? 20);
if (!targetUrl) { console.error('用法: node capture.mjs <URL> [秒数]'); process.exit(1); }

const session = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 启动浏览器 ──────────────────────────────────────
console.log('启动浏览器…');
spawn(CHROME, [
  `--user-data-dir=${PROFILE}`,
  `--remote-debugging-port=${PORT}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-blink-features=AutomationControlled',
  '--window-size=1400,1000',
  'about:blank',
], { detached: true, stdio: 'ignore' }).unref();

let ready = false;
for (let i = 0; i < 30; i++) {
  await sleep(1000);
  try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); ready = true; break; } catch {}
}
if (!ready) { console.error('浏览器启动失败'); process.exit(1); }
console.log('就绪');

// ── CDP ─────────────────────────────────────────────
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
const events = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id; pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value;
};

await send('Network.enable');
await send('Page.enable');

// ── 注入 cookie ─────────────────────────────────────
console.log('注入会话 cookie…');
// 国际站 cookie 来自 session.json
const pairs = (session.globalCookie ?? '').split(';').map((s) => s.trim()).filter(Boolean);
for (const p of pairs) {
  const eq = p.indexOf('=');
  if (eq < 0) continue;
  const name = p.slice(0, eq);
  const value = p.slice(eq + 1);
  if (name === 'mallid') continue;
  await send('Network.setCookie', { name, value, domain: '.temu.com', path: '/', secure: true });
}
// 中国站 cookie（部分接口需要）
if (session.chinaCookie) {
  for (const p of session.chinaCookie.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    await send('Network.setCookie', {
      name: p.slice(0, eq), value: p.slice(eq + 1),
      domain: '.kuajingmaihuo.com', path: '/', secure: true,
    });
  }
}

// ── 访问页面 ────────────────────────────────────────
console.log('访问:', targetUrl);
await send('Page.navigate', { url: targetUrl });
await sleep(8000);

const pageState = await ev(`JSON.stringify({ url: location.href, title: document.title, len: document.body.innerText.length })`);
const st = JSON.parse(pageState);
console.log('URL:', st.url);
console.log('标题:', st.title, '| 内容长度:', st.len);

console.log(`\n采集 ${waitSec} 秒…`);
await sleep(waitSec * 1000);

// ── 输出请求 ────────────────────────────────────────
const posts = [];
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r = e.params.request;
    if (!/temu\.com|kuajingmaihuo\.com/.test(r.url)) continue;
    if (r.url.includes('/pmm/') || r.url.includes('.gif')) continue;
    if (r.method !== 'POST') continue;
    posts.push({ url: r.url.replace(/^https?:\/\/[^/]+/, ''), body: r.postData });
  }
}

const outFile = `data/captured-${Date.now()}.json`;
fs.mkdirSync('data', { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(posts, null, 2));

console.log(`\n共 ${posts.length} 个 POST 请求：`);
const seen = new Set();
for (const p of posts) {
  const key = p.url;
  if (seen.has(key)) continue;
  seen.add(key);
  console.log(`  ${key}`);
}
console.log(`\n已保存: ${outFile}`);

// 高亮库存/价格相关的
const relevant = posts.filter((p) => /stock|price|nuclear|inventory/i.test(p.url));
if (relevant.length) {
  console.log('\n=== 库存/价格相关 ===');
  for (const p of relevant) {
    console.log(`\n${p.url}`);
    console.log('body:', (p.body ?? '').slice(0, 500));
  }
}

try { ws.close(); } catch {}
