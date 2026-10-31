import fs from 'node:fs';
const PORT = 9225;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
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
events.length = 0;

// 找「父规格1」附近的选择器
const info = await ev(`JSON.stringify((() => {
  const lbl = [...document.querySelectorAll('*')].find(e => (e.innerText||'').trim() === '父规格1');
  if (!lbl) return { error: 'no label' };
  let box = lbl.parentElement;
  for (let i = 0; i < 6 && box; i++) {
    if (box.getBoundingClientRect().width > 800) break;
    box = box.parentElement;
  }
  if (!box) return { error: 'no box' };
  // 在 box 里找 select 类元素
  const sels = [...box.querySelectorAll('[class*=ST_outerWrapper],[class*=ST_head],[class*=selectValue],[class*=Select]')].map(e => {
    const rc = e.getBoundingClientRect();
    return { cls: String(e.className).slice(0,50), w: Math.round(rc.width), h: Math.round(rc.height), x: Math.round(rc.x), y: Math.round(rc.y) };
  }).filter(x => x.w > 50);
  return { boxCls: String(box.className).slice(0,50), sels: sels.slice(0, 8) };
})())`);
console.log(JSON.parse(info));
ws.close();
