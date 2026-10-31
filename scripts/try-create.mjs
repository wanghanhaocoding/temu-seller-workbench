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

await send('Network.enable');
events.length = 0;

// 点创建
const r1 = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(e => (e.innerText||'').trim() === '创建');
  if (!b) return 'notfound';
  b.click();
  return 'clicked';
})()`);
console.log('点创建:', r1);
await sleep(6000);

// 看是否有校验错误
const err = await ev(`JSON.stringify((() => {
  const errs = [...document.querySelectorAll('[class*=error],[class*=Error],[class*=message],[class*=Message]')]
    .map(e => (e.innerText||'').trim()).filter(t => t && t.length < 200 && /请|不能|必须|填写|上传|选择/.test(t));
  const uniq = [...new Set(errs)];
  return { errors: uniq.slice(0, 10), bodySnippet: document.body.innerText.slice(-400) };
})())`);
console.log('校验提示:', err);

// 看有没有发出请求
console.log('\n=== 发出的请求 ===');
const seen = new Set();
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r2 = e.params.request;
    if (r2.method !== 'POST') continue;
    if (!/temu\.com/.test(r2.url) || r2.url.includes('/pmm/')) continue;
    const key = r2.url.replace(/^https?:\/\/[^/]+/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(key, '| body:', (r2.postData || '').slice(0, 200));
  }
}
if (!seen.size) console.log('(无 POST 请求，说明前端校验拦下了)');
ws.close();
