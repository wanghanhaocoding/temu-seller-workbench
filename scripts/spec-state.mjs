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

// 找规格区域全貌
const st = await ev(`JSON.stringify((() => {
  const body = document.body.innerText;
  const i = body.indexOf('商品规格');
  const j = body.indexOf('商品包装信息');
  const seg = (i >= 0) ? body.slice(i, j > i ? j : i + 600) : '(未找到)';
  // 规格区所有 select
  const box = document.querySelector('[class*=spec]');
  let sels = [];
  if (box) {
    sels = [...box.querySelectorAll('.ST_outerWrapper_5-125-0')].map(e => {
      const rc = e.getBoundingClientRect();
      return { val: (e.innerText||'').trim().slice(0,20), w: Math.round(rc.width), y: Math.round(rc.y) };
    });
  }
  return { specSection: seg, sels };
})())`);
const o = JSON.parse(st);
console.log('=== 规格区 ===');
console.log(o.specSection.slice(0, 700));
console.log('\n=== 规格区内的选择器 ===');
console.log(JSON.stringify(o.sels, null, 1));

console.log('\n=== 请求 ===');
const seen = new Set();
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r2 = e.params.request;
    if (!/temu\.com/.test(r2.url) || r2.url.includes('/pmm/')) continue;
    const key = r2.method + ' ' + r2.url.replace(/^https?:\/\/[^/]+/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(r2.method, r2.url.replace(/^https?:\/\/[^/]+/, ''));
    if (r2.postData) console.log('   body:', r2.postData.slice(0, 500));
  }
}
ws.close();
