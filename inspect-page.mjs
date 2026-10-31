/**
 * 页面交互探查 —— 打开页面，列出可操作元素
 *
 * 用法: node inspect-page.mjs <URL>
 */

import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CHROME = 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = 'C:/Users/wanghanhao/.pi/browser-profiles/temu-capture';
const PORT = Number(process.env.CDP_PORT ?? 9225);

const url = process.argv[2];
if (!url) { console.error('用法: node inspect-page.mjs <URL>'); process.exit(1); }

const session = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 复用已开的浏览器，或启动新的
let running = false;
try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); running = true; } catch {}

if (!running) {
  spawn(CHROME, [
    `--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000', 'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); break; } catch {}
  }
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value;
};

await send('Network.enable');
await send('Page.enable');

// 注入 cookie
for (const p of (session.globalCookie ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
  const eq = p.indexOf('=');
  if (eq < 0 || p.startsWith('mallid=')) continue;
  await send('Network.setCookie', { name: p.slice(0, eq), value: p.slice(eq + 1), domain: '.temu.com', path: '/', secure: true });
}
if (session.chinaCookie) {
  for (const p of session.chinaCookie.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    await send('Network.setCookie', { name: p.slice(0, eq), value: p.slice(eq + 1), domain: '.kuajingmaihuo.com', path: '/', secure: true });
  }
}

await send('Page.navigate', { url });
await sleep(10000);

const info = JSON.parse(await ev(`JSON.stringify({
  url: location.href,
  title: document.title,
  text: document.body.innerText.slice(0, 800),
  inputs: [...document.querySelectorAll('input')].filter(e => e.getBoundingClientRect().width > 0).map(e => ({ ph: e.placeholder, type: e.type })),
  buttons: [...document.querySelectorAll('button')].filter(e => e.getBoundingClientRect().width > 0).map(e => e.innerText.trim()).filter(Boolean).slice(0, 15),
  selects: [...document.querySelectorAll('[class*=select]')].filter(e => e.getBoundingClientRect().width > 0).map(e => (e.innerText||'').trim().slice(0,20)).filter(Boolean).slice(0, 8),
})`));

console.log('URL:', info.url);
console.log('标题:', info.title);
console.log('\n=== 输入框 ===');
console.log(JSON.stringify(info.inputs, null, 1));
console.log('\n=== 按钮 ===');
console.log(JSON.stringify(info.buttons));
console.log('\n=== 下拉 ===');
console.log(JSON.stringify(info.selects));
console.log('\n=== 页面文本 ===');
console.log(info.text.split('\n').filter(Boolean).slice(0, 25).join('\n'));
