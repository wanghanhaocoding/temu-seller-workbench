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

// 1. 点常用推荐的「门口地垫」
const r1 = await ev(`(() => {
  const el = [...document.querySelectorAll('*')].find(e => (e.innerText||'').trim() === '家居、厨房用品>...>门口地垫');
  if (el) { el.click(); return 'clicked'; }
  return 'notfound';
})()`);
console.log('点快捷类目:', r1);
await sleep(3000);

// 2. 点下一步
const r2 = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(e => /下一步/.test(e.innerText||''));
  if (b) { b.click(); return 'clicked'; }
  return 'notfound';
})()`);
console.log('点下一步:', r2);
await sleep(15000);

// 3. 当前页
console.log('\n新页面:', await ev('location.href'));
console.log('文本长度:', await ev('document.body.innerText.length'));

// 4. 找规格区
const spec = await ev(`JSON.stringify((() => {
  const body = document.body.innerText;
  const i = body.indexOf('商品规格');
  const section = i >= 0 ? body.slice(i, i + 300) : '(未找到)';
  const els = [...document.querySelectorAll('*')].filter(e => {
    const t = (e.innerText||'').trim();
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && t.length < 24 && /父规格|销售规格|添加规格/.test(t) && e.children.length <= 2;
  }).map(e => ({ t: (e.innerText||'').trim(), y: Math.round(e.getBoundingClientRect().y) }));
  return { section, specEls: [...new Map(els.map(x=>[x.t,x])).values()].slice(0,8) };
})())`);
console.log(JSON.parse(spec));
ws.close();
