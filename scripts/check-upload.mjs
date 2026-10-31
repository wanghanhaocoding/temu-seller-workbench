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
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 30000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 200));
  return r.result?.result?.value;
};
await send('Network.enable');
events.length = 0;

// 看图片区状态
const st = await ev(`JSON.stringify((() => {
  const imgs = [...document.querySelectorAll('img')].filter(i => i.src && i.src.includes('kwcdn')).length;
  const slots = [...document.querySelectorAll('*')].filter(e => (e.innerText||'').trim() === '高清大图').length;
  const uploading = [...document.querySelectorAll('*')].filter(e => /上传中|正在上传|\d+%/.test(e.innerText||'')).map(e=>(e.innerText||'').trim().slice(0,20)).slice(0,5);
  return { kwcdnImages: imgs, emptySlots: slots, uploading };
})())`);
console.log('图片状态:', st);

// 点一次「创建」看还剩什么必填
await ev(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='创建'); if(b) b.click(); return true; })()`);
await sleep(5000);
const err = await ev(`JSON.stringify([...new Set([...document.querySelectorAll('[class*=error],[class*=Error]')].map(e => (e.innerText||'').trim()).filter(t => t && t.length < 40 && /不能为空/.test(t)))].slice(0, 12))`);
console.log('剩余必填:', err);
ws.close();
