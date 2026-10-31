import fs from 'node:fs';
const PORT = 9225;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const events = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method) events.push(m);
};
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 40000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 200));
  return r.result?.result?.value;
};

// 当前状态
console.log('URL:', await ev('location.href'));
const st = await ev(`JSON.stringify((() => {
  const inputs = [...document.querySelectorAll('input')].filter(e => e.getBoundingClientRect().width > 0).length;
  const emptyImgs = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === '高清大图').length;
  const nameInput = [...document.querySelectorAll('input')].find(e => /商品名称/.test((e.closest('[class*=formItem]')||{}).innerText || '')) ? 'found' : 'missing';
  const body = document.body.innerText;
  return {
    inputCount: inputs,
    imageSlots: emptyImgs,
    hasSpecSection: body.includes('父规格1'),
    hasCreateBtn: [...document.querySelectorAll('button')].some(b => /创建|提交/.test(b.innerText||'')),
    buttons: [...document.querySelectorAll('button')].map(b => (b.innerText||'').trim()).filter(Boolean).slice(-8),
  };
})())`);
console.log(JSON.parse(st));
ws.close();
