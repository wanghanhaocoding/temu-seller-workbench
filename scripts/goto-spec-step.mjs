import fs from 'node:fs';
const PORT = 9225;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const s = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const events = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) events.push(m); };
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 40000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 200));
  return r.result?.result?.value;
};

await send('Network.enable');

console.log('=== 当前页 ===');
console.log('URL:', await ev('location.href'));
console.log('文本:', (await ev('document.body.innerText')).slice(0, 300).replace(/\n+/g, ' | '));

// 找类目链接
const cats = await ev(`JSON.stringify([...document.querySelectorAll('*')].filter(e => {
  const t = (e.innerText||'').trim();
  const r = e.getBoundingClientRect();
  return r.width > 60 && r.height > 20 && r.height < 60 && t.length > 1 && t.length < 20 && e.children.length <= 1;
}).map(e => (e.innerText||'').trim()).filter((v,i,a) => a.indexOf(v)===i).slice(0, 25))`);
console.log('候选类目:', cats);
ws.close();
