import fs from 'node:fs';
import path from 'node:path';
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

await send('DOM.enable');
await send('Network.enable');
events.length = 0;

const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
const nodes = await send('DOM.querySelectorAll', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' });
const imgNodeId = nodes.result.nodeIds[0];

// 绝对路径
const base = path.resolve('data/test-images');
const files = ['img1.png','img2.png','img3.png','img4.png','img5.png'].map(f => path.join(base, f));
console.log('准备上传:', files.length, '张');
console.log(files[0]);

const r = await send('DOM.setFileInputFiles', { nodeId: imgNodeId, files });
console.log('上传命令结果:', JSON.stringify(r.result ?? r.error ?? r).slice(0, 200));

await sleep(15000);

// 看是否上传成功
const st = await ev(`JSON.stringify((() => {
  const body = document.body.innerText;
  const errs = [...document.querySelectorAll('[class*=error],[class*=Error]')].map(e => (e.innerText||'').trim()).filter(t => t && /请|不能|失败/.test(t));
  return {
    errors: [...new Set(errs)].slice(0, 6),
    hasUploadedText: body.includes('上传成功'),
  };
})())`);
console.log('状态:', st);

// 上传相关的请求
console.log('\n=== 上传请求 ===');
const seen = new Set();
for (const e of events) {
  if (e.method === 'Network.requestWillBeSent') {
    const r2 = e.params.request;
    if (r2.method !== 'POST') continue;
    if (!/upload|image|file|oss|cdn/i.test(r2.url)) continue;
    const key = r2.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 90);
    if (seen.has(key)) continue;
    seen.add(key);
    console.log(key);
  }
}
if (!seen.size) console.log('(无)');
ws.close();
