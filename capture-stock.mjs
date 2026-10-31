/**
 * 库存批量填写 —— 交互并抓包
 */

import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CHROME = 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = 'C:/Users/wanghanhao/.pi/browser-profiles/temu-capture';
const PORT = 9225;

const session = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 确保浏览器在跑
let running = false;
try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); running = true; } catch {}
if (!running) {
  spawn(CHROME, [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check', '--window-size=1400,1000', 'about:blank'], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) { await sleep(1000); try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); break; } catch {} }
}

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
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
  return r.result?.result?.value;
};
const click = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};

await send('Network.enable');
await send('Page.enable');

// 注入 cookie
for (const p of (session.globalCookie ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
  const eq = p.indexOf('=');
  if (eq < 0 || p.startsWith('mallid=')) continue;
  await send('Network.setCookie', { name: p.slice(0, eq), value: p.slice(eq + 1), domain: '.temu.com', path: '/', secure: true });
}
for (const p of (session.chinaCookie ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
  const eq = p.indexOf('=');
  if (eq < 0) continue;
  await send('Network.setCookie', { name: p.slice(0, eq), value: p.slice(eq + 1), domain: '.kuajingmaihuo.com', path: '/', secure: true });
}

await send('Page.navigate', { url: 'https://agentseller.temu.com/goods/stock-edit' });
await sleep(10000);

// ── 步骤 1：点第一个下拉（站点）───────────────
console.log('步骤1: 点击站点下拉');
let pos = JSON.parse(await ev(`JSON.stringify((() => {
  const inputs = [...document.querySelectorAll('input')].filter(e => e.getBoundingClientRect().width > 0);
  if (!inputs.length) return null;
  const rc = inputs[0].getBoundingClientRect();
  return { x: Math.round(rc.x + rc.width/2), y: Math.round(rc.y + rc.height/2) };
})())`));
console.log('  位置:', JSON.stringify(pos));
if (pos) { await click(pos.x, pos.y); await sleep(2000); }

let opts = await ev(`JSON.stringify([...document.querySelectorAll('[class*=option],[class*=Option],[role=option]')].filter(e => e.getBoundingClientRect().width > 0).map(e => ({ t: (e.innerText||'').trim().slice(0,30), y: Math.round(e.getBoundingClientRect().y) })).slice(0, 10))`);
console.log('  选项:', opts);

// 选第一个选项
let optList = JSON.parse(opts);
if (optList.length) {
  const first = optList[0];
  const p2 = JSON.parse(await ev(`JSON.stringify((() => {
    const els = [...document.querySelectorAll('[class*=option],[class*=Option],[role=option]')].filter(e => e.getBoundingClientRect().width > 0);
    if (!els.length) return null;
    const rc = els[0].getBoundingClientRect();
    return { x: Math.round(rc.x + rc.width/2), y: Math.round(rc.y + rc.height/2) };
  })())`));
  if (p2) { await click(p2.x, p2.y); console.log('  已选:', first.t); await sleep(2000); }
}

// ── 步骤 2：点第二个下拉（发货仓）─────────────
console.log('\n步骤2: 点击发货仓下拉');
pos = JSON.parse(await ev(`JSON.stringify((() => {
  const inputs = [...document.querySelectorAll('input')].filter(e => e.getBoundingClientRect().width > 0);
  if (inputs.length < 2) return null;
  const rc = inputs[1].getBoundingClientRect();
  return { x: Math.round(rc.x + rc.width/2), y: Math.round(rc.y + rc.height/2) };
})())`));
console.log('  位置:', JSON.stringify(pos));
if (pos) { await click(pos.x, pos.y); await sleep(2000); }

opts = await ev(`JSON.stringify([...document.querySelectorAll('[class*=option],[class*=Option],[role=option]')].filter(e => e.getBoundingClientRect().width > 0).map(e => (e.innerText||'').trim().slice(0,30)).slice(0, 10))`);
console.log('  选项:', opts);

optList = JSON.parse(opts);
if (optList.length) {
  const p2 = JSON.parse(await ev(`JSON.stringify((() => {
    const els = [...document.querySelectorAll('[class*=option],[class*=Option],[role=option]')].filter(e => e.getBoundingClientRect().width > 0);
    if (!els.length) return null;
    const rc = els[0].getBoundingClientRect();
    return { x: Math.round(rc.x + rc.width/2), y: Math.round(rc.y + rc.height/2) };
  })())`));
  if (p2) { await click(p2.x, p2.y); console.log('  已选:', optList[0]); await sleep(2000); }
}

// ── 步骤 3：点「批量填写」────────────────────
console.log('\n步骤3: 点击批量填写');
events.length = 0;
const btn = JSON.parse(await ev(`JSON.stringify((() => {
  const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').trim() === '批量填写' && e.getBoundingClientRect().width > 0);
  if (!b) return null;
  const rc = b.getBoundingClientRect();
  return { x: Math.round(rc.x + rc.width/2), y: Math.round(rc.y + rc.height/2) };
})())`));
console.log('  按钮:', JSON.stringify(btn));
if (btn) { await click(btn.x, btn.y); await sleep(3000); }

const after = JSON.parse(await ev(`JSON.stringify({
  hasDialog: !!document.querySelector('[class*=modal],[class*=Modal],[class*=drawer],[class*=Drawer]'),
  text: (document.querySelector('[class*=modal],[class*=Modal],[class*=drawer]')?.innerText || document.body.innerText).slice(0, 600),
  inputs: [...document.querySelectorAll('input,textarea')].filter(e => e.getBoundingClientRect().width > 0).map(e => ({ tag: e.tagName, ph: e.placeholder })),
})`));
console.log('\n  弹窗:', after.hasDialog);
console.log('  内容:', after.text.split('\n').filter(Boolean).slice(0, 12).join(' | '));
console.log('  输入:', JSON.stringify(after.inputs));

// ── 输出本阶段请求 ──────────────────────────
await sleep(3000);
const posts = [];
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r = e.params.request;
    if (r.method !== 'POST') continue;
    if (!/temu\.com|kuajingmaihuo\.com/.test(r.url)) continue;
    if (r.url.includes('/pmm/') || r.url.includes('.gif')) continue;
    posts.push({ url: r.url.replace(/^https?:\/\/[^/]+/, ''), body: r.postData });
  }
}
console.log('\n=== 捕获的请求 ===');
const seen = new Set();
for (const p of posts) {
  if (seen.has(p.url)) continue;
  seen.add(p.url);
  console.log(`  ${p.url}${p.body ? '  body=' + p.body.slice(0, 150) : ''}`);
}
fs.writeFileSync(`data/captured-stock-${Date.now()}.json`, JSON.stringify(posts, null, 2));

try { ws.close(); } catch {}
