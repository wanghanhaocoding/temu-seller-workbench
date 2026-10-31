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

// 滚动到规格区
await ev(`(() => {
  const el = [...document.querySelectorAll('*')].find(e => (e.innerText||'').trim() === '请先选择父规格');
  if (el) el.scrollIntoView({ block: 'center' });
  return !!el;
})()`);
await sleep(2000);

// 点它
const r = await ev(`(() => {
  const el = [...document.querySelectorAll('*')].find(e => (e.innerText||'').trim() === '请先选择父规格');
  if (!el) return 'notfound';
  const rc = el.getBoundingClientRect();
  el.click();
  return JSON.stringify({ x: Math.round(rc.x), y: Math.round(rc.y), w: Math.round(rc.width) });
})()`);
console.log('点击:', r);
await sleep(3500);

// dump 弹层
const panel = await ev(`JSON.stringify((() => {
  const SEL = '[class*=DRP],[class*=dropdown],[class*=Dropdown],[role=listbox],[class*=option],[class*=Panel],[class*=panel]';
  const vis = [...document.querySelectorAll(SEL)].filter(e => { const r = e.getBoundingClientRect(); return r.height > 20 && r.width > 60; });
  return vis.map(e => ({ cls: String(e.className).slice(0,55), w: Math.round(e.getBoundingClientRect().width), text: (e.innerText||'').slice(0,300) })).slice(0, 6);
})())`);
console.log('弹层:', panel);

// 抓 spec 相关请求
console.log('\n=== 规格相关请求 ===');
const seen = new Set();
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r2 = e.params.request;
    if (/spec|Spec|property|Property|template/i.test(r2.url) && !seen.has(r2.url)) {
      seen.add(r2.url);
      console.log(r2.method, r2.url.replace(/^https?:\/\/[^/]+/, ''));
      if (r2.postData) console.log('   body:', r2.postData.slice(0, 300));
    }
  }
}
if (!seen.size) console.log('(无)');
ws.close();
