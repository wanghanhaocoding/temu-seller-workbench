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

const r1 = await ev(`(() => {
  const box = document.querySelector('.custom-spec-select_parentSelect__fWPtP');
  if (!box) return 'no box';
  const el = box.querySelector('.ST_outerWrapper_5-125-0');
  if (!el) return 'no select';
  const rc = el.getBoundingClientRect();
  const fire = (t) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: rc.x + 20, clientY: rc.y + 14 }));
  fire('mousedown'); fire('mouseup'); fire('click');
  return 'clicked';
})()`);
console.log('点击规格选择器:', r1);
await sleep(4000);

const panel = await ev(`JSON.stringify((() => {
  const SEL = '[class*=ST_dropdownPanel],[class*=DRP],[role=listbox],[class*=option]';
  const vis = [...document.querySelectorAll(SEL)].filter(e => { const r = e.getBoundingClientRect(); return r.height > 20 && r.width > 50; });
  return vis.map(e => ({ cls: String(e.className).slice(0,50), text: (e.innerText||'').slice(0, 400) })).slice(0, 4);
})())`);
console.log('下拉内容:', panel);

console.log('\n=== 请求 ===');
const seen = new Set();
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r2 = e.params.request;
    if (!/temu\.com/.test(r2.url)) continue;
    if (r2.url.includes('/pmm/') || r2.url.includes('.gif')) continue;
    const key = r2.method + ' ' + r2.url;
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(r2.method, r2.url.replace(/^https?:\/\/[^/]+/, ''));
    if (r2.postData) console.log('   body:', r2.postData.slice(0, 400));
  }
}
ws.close();
