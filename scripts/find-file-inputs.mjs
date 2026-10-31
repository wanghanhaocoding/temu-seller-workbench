import fs from 'node:fs';
const PORT = 9225;
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const t = list.find(x => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 30000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description?.slice(0, 200));
  return r.result?.result?.value;
};

// 用 DOM 域找所有 file input
await send('DOM.enable');
const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
const nodes = await send('DOM.querySelectorAll', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' });
console.log('file input 数量:', nodes.result?.nodeIds?.length ?? 0);

const infos = [];
for (const nid of (nodes.result?.nodeIds ?? [])) {
  const d = await send('DOM.describeNode', { nodeId: nid });
  const attrs = {};
  for (let i = 0; i < (d.result?.node?.attributes?.length ?? 0); i += 2) {
    attrs[d.result.node.attributes[i]] = d.result.node.attributes[i+1];
  }
  // 找它附近的文字
  const near = await ev(`(() => {
    const ins = [...document.querySelectorAll('input[type=file]')];
    const el = ins[${(nodes.result.nodeIds ?? []).indexOf(nid)}];
    if (!el) return null;
    let p = el;
    for (let i=0;i<8&&p;i++){ if((p.innerText||'').length>3 && (p.innerText||'').length<80) return (p.innerText||'').trim().slice(0,60); p=p.parentElement; }
    return null;
  })()`);
  infos.push({ nodeId: nid, accept: attrs.accept, multiple: attrs.multiple, near });
}
console.log(JSON.stringify(infos, null, 1));
ws.close();
