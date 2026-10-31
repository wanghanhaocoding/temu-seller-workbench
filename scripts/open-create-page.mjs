import fs from 'node:fs';
const PORT = 9225;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const s = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 40000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 200));
  return r.result?.result?.value;
};

await send('Network.enable');
await send('Page.enable');

// 注入 cookie
let n = 0;
for (const p of (s.globalCookie || '').split(';').map(x => x.trim()).filter(Boolean)) {
  const i = p.indexOf('='); if (i < 0) continue;
  const name = p.slice(0, i), value = p.slice(i + 1);
  const r1 = await send('Network.setCookie', { name, value, domain: '.temu.com', path: '/', secure: true });
  const r2 = await send('Network.setCookie', { name, value, domain: 'agentseller.temu.com', path: '/', secure: true });
  if (r1.result?.success || r2.result?.success) n++;
}
for (const p of (s.chinaCookie || '').split(';').map(x => x.trim()).filter(Boolean)) {
  const i = p.indexOf('='); if (i < 0) continue;
  await send('Network.setCookie', { name: p.slice(0, i), value: p.slice(i + 1), domain: '.kuajingmaihuo.com', path: '/', secure: true });
  await send('Network.setCookie', { name: p.slice(0, i), value: p.slice(i + 1), domain: 'seller.kuajingmaihuo.com', path: '/', secure: true });
}
console.log('注入 cookie:', n, '个');

await send('Page.navigate', { url: 'https://agentseller.temu.com/goods/create/category' });
await sleep(14000);
console.log('当前页:', await ev('location.href'));
console.log('内容长度:', await ev('document.body.innerText.length'));
ws.close();
