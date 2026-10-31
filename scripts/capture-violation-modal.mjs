/**
 * 打开「违规待整改」弹窗并抓取其接口
 * 用法：node scripts/capture-violation-modal.mjs [productId]
 */
import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT ?? 9225);
const target = process.argv[2] ?? '56969461702';
const url = 'https://agentseller.temu.com/newon/product-select';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id; pend.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return 'EXC:' + String(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text).slice(0, 200);
  return r.result?.result?.value;
};

await send('Page.enable');
await send('Runtime.enable');

const HOOK = [
  '(() => {',
  '  window.__calls = [];',
  '  const rec = (url, method, reqBody, resBody) => { try { window.__calls.push({ url: String(url), method, reqBody: reqBody == null ? null : String(reqBody), resBody: resBody == null ? null : String(resBody) }); } catch (e) {} };',
  '  const of = window.fetch;',
  '  window.fetch = function (...a) {',
  '    const first = a[0]; let u, m, rb = null;',
  '    if (first && typeof first === "object" && typeof first.clone === "function") {',
  '      u = first.url; m = first.method;',
  '      try { first.clone().text().then((t) => { try { window.__calls.push({ url: String(u), method: m, reqBody: String(t), resBody: null }); } catch (e) {} }).catch(() => {}); } catch (e) {}',
  '    } else { u = first; m = (a[1] && a[1].method) || "GET"; rb = a[1] && a[1].body; }',
  '    const p = of.apply(this, a);',
  '    p.then((r) => { if (r && r.clone) r.clone().text().then((t) => rec(u, m, rb, t)).catch(() => rec(u, m, rb, null)); else rec(u, m, rb, null); }).catch(() => rec(u, m, rb, "<<err>>"));',
  '    return p;',
  '  };',
  '})();',
].join('\n');

await send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });
await send('Page.navigate', { url });
await sleep(11000);

// 1) 切到「全部」tab
const tabRes = await ev(`(() => {
  const hits = [...document.querySelectorAll('div,span,li,a')].filter(e => /^全部/.test((e.innerText||'').trim()) && e.getBoundingClientRect().top < 400);
  if (!hits.length) return 'no-tab';
  hits[0].click();
  return 'clicked:' + hits[0].innerText.trim().slice(0, 12);
})()`);
console.log('切「全部」tab:', tabRes);
await sleep(9000);

// 2) 填商品ID并查询
const fillRes = await ev(`(() => {
  const ins = [...document.querySelectorAll('input')].filter(el => el.getBoundingClientRect().width > 0);
  const box = ins.find(el => /多个查询请空格或逗号/.test(el.placeholder || ''));
  if (!box) return 'no-input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(box, ${JSON.stringify(target)});
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  return 'filled:' + box.value;
})()`);
console.log('填商品ID:', fillRes);
await sleep(1200);

const q = await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='查询'); if(!b) return 'no-btn'; b.click(); return 'clicked'; })()`);
console.log('点查询:', q);
await sleep(10000);

const text = await ev('document.body.innerText');
console.log('\n=== 页面含违规字样? ===');
console.log((String(text).match(/.{0,20}(违规|整改|禁售).{0,40}/g) ?? []).slice(0, 10).join('\n'));
console.log('\n=== 行数/SPU 命中? ===');
console.log(String(text).includes(target) ? '页面出现目标 ID' : '未出现目标 ID');

// 3) 点「违规待整改」
const clickRes = await ev(`(() => {
  const hits = [...document.querySelectorAll('div,span,button,a')].filter(e => (e.innerText||'').trim() === '违规待整改');
  if (!hits.length) return 'not-found';
  hits[hits.length - 1].click();
  return 'clicked:' + hits.length;
})()`);
console.log('\n点「违规待整改」:', clickRes);
await sleep(9000);

const modalText = await ev('(() => { const m=[...document.querySelectorAll(\"[class*=modal],[class*=Modal],[role=dialog]\")].map(e=>e.innerText).filter(Boolean); return m.join(\"\\n---\\n\").slice(0,1500); })()');
console.log('\n=== 弹窗文本 ===');
console.log(modalText);

const calls = JSON.parse(await ev('JSON.stringify((window.__calls||[]).filter(c=>/robin|punish|violation|Violation|FullyOther/i.test(c.url)))'));
console.log(`\n命中接口调用 ${calls.length} 条`);
const file = `data/violation-modal-${Date.now()}.json`;
fs.writeFileSync(file, JSON.stringify(calls, null, 2));
for (const c of calls.slice(-8)) {
  console.log('\n=== ' + c.method + ' ' + c.url.replace('https://agentseller.temu.com', ''));
  if (c.reqBody) console.log('REQ : ' + c.reqBody.replaceAll('\n', ' ').slice(0, 500));
  if (c.resBody) console.log('RES : ' + c.resBody.replaceAll('\n', ' ').slice(0, 800));
}
console.log('\n已存 ' + file);
ws.close();
