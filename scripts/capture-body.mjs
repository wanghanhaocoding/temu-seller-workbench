/**
 * 抓 robin 接口的「请求体」—— app 用 fetch(Request) 形式发送，普通 hook 读不到 body
 *
 * 用法：node scripts/capture-body.mjs [URL] [秒数] [--click=查询]
 */
import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT ?? 9225);
const url = process.argv[2] ?? 'https://agentseller.temu.com/newon/product-select';
const sec = Number(process.argv[3] ?? 20);
const clickText = (process.argv.find((a) => a.startsWith('--click=')) ?? '').slice(8) || null;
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
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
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
  '    const first = a[0];',
  '    let u, m, rb = null;',
  '    if (first && typeof first === "object" && typeof first.clone === "function") {',
  '      u = first.url; m = first.method;',
  '      try { first.clone().text().then((t) => { try { window.__calls.push({ url: String(u), method: m, reqBody: String(t), resBody: null }); } catch (e) {} }).catch(() => {}); } catch (e) {}',
  '    } else {',
  '      u = first; m = (a[1] && a[1].method) || "GET"; rb = a[1] && a[1].body;',
  '    }',
  '    const p = of.apply(this, a);',
  '    p.then((r) => { if (r && r.clone) r.clone().text().then((t) => rec(u, m, rb, t)).catch(() => rec(u, m, rb, null)); else rec(u, m, rb, null); }).catch(() => rec(u, m, rb, "<<err>>"));',
  '    return p;',
  '  };',
  '  const oo = XMLHttpRequest.prototype.open;',
  '  const os = XMLHttpRequest.prototype.send;',
  '  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); this.__m = m; return oo.apply(this, arguments); };',
  '  XMLHttpRequest.prototype.send = function (b) { this.addEventListener("load", () => { try { rec(this.__u, this.__m, b, this.responseText); } catch (e) {} }); return os.apply(this, arguments); };',
  '})();',
].join('\n');

await send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });
await send('Page.navigate', { url });
await sleep(10000);

if (clickText) {
  const r = await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()===${JSON.stringify(clickText)}); if(!b) return 'no-btn'; b.click(); return 'clicked'; })()`);
  console.log(`点击「${clickText}」:`, r);
  await sleep(10000);
}

const calls = JSON.parse(await ev('JSON.stringify((window.__calls||[]).filter(c=>/robin|searchForChain|FullyOther|batchQuery|product/i.test(c.url)))'));
console.log(`\n命中调用 ${calls.length} 条`);
const file = `data/bodies-${Date.now()}.json`;
fs.writeFileSync(file, JSON.stringify(calls, null, 2));
for (const c of calls) {
  console.log('\n=== ' + c.method + ' ' + c.url.replace('https://agentseller.temu.com', ''));
  if (c.reqBody) console.log('REQ : ' + c.reqBody.replaceAll('\n', ' ').slice(0, 700));
  if (c.resBody) console.log('RES : ' + c.resBody.replaceAll('\n', ' ').slice(0, 700));
}
console.log('\n已存 ' + file);
ws.close();
