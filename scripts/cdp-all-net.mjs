/**
 * 浏览器级抓包 —— 对所有 target（page / worker / service_worker）开启 Network 域
 * 用于微前端把请求放到 Web Worker 里发出、页面侧抓不到的情况。
 *
 * 用法：node scripts/cdp-all-net.mjs [URL] [秒数] [--click=查询]
 */
import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT ?? 9225);
const url = process.argv[2] ?? 'https://agentseller.temu.com/newon/product-select';
const sec = Number(process.argv[3] ?? 25);
const clickText = (process.argv.find((a) => a.startsWith('--click=')) ?? '').slice(8) || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pend = new Map();
const sessions = new Map();   // sessionId -> targetInfo
const reqs = [];              // {target, url, method, body}

const raw = (method, params = {}, sessionId) => new Promise((res) => {
  const i = ++id; pend.set(i, res);
  const msg = { id: i, method, params };
  if (sessionId) msg.sessionId = sessionId;
  ws.send(JSON.stringify(msg));
});

ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
  if (m.method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo } = m.params;
    sessions.set(sessionId, targetInfo);
    console.log('attached:', targetInfo.type, (targetInfo.url || '').slice(0, 70));
    raw('Network.enable', {}, sessionId);
    if (targetInfo.type === 'page') raw('Page.enable', {}, sessionId);
  }
  if (m.method === 'Target.detachedFromTarget') sessions.delete(m.params.sessionId);
  if (m.method === 'Network.requestWillBeSent') {
    const r = m.params.request;
    const tp = sessions.get(m.sessionId);
    reqs.push({ target: tp ? tp.type : '?', url: r.url, method: r.method, body: r.postData ?? null });
  }
};

await raw('Target.setDiscoverTargets', { discover: true });
await raw('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
await sleep(1500);

// 找到 page 目标并导航
const tid = [...sessions.entries()].find(([, t]) => t.type === 'page');
if (!tid) { console.error('没有 page 目标'); process.exit(1); }
const [pageSession, pageInfo] = tid;
console.log('navigate →', url);
await raw('Page.navigate', { url }, pageSession);
await sleep(sec * 1000);

if (clickText) {
  const r = await raw('Runtime.evaluate', {
    expression: `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()===${JSON.stringify(clickText)}); if(!b) return 'no-btn'; b.click(); return 'clicked'; })()`,
    returnByValue: true,
  }, pageSession);
  console.log(`点击「${clickText}」:`, r.result?.result?.value);
  await sleep(10000);
}

const short = (u) => { const i = u.indexOf('://'); if (i < 0) return u; const j = u.indexOf('/', i + 3); return j < 0 ? u.slice(i + 3) : u.slice(j); };
const isStatic = (u) => {
  const bare = u.split('?')[0];
  for (const e of ['.js', '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.woff', '.woff2', '.svg', '.ico']) if (bare.endsWith(e)) return true;
  if (bare.startsWith('/png;')) return true;
  return bare.includes('/pmm/') || bare.endsWith('/b/th');
};

const uniq = new Map();
for (const r of reqs) {
  const k = r.target + ' ' + r.method + ' ' + short(r.url);
  if (!uniq.has(k)) uniq.set(k, r);
}
console.log(`\n共 ${reqs.length} 个请求 / ${uniq.size} 个去重`);
const out = [];
for (const r of uniq.values()) {
  const s = short(r.url);
  if (isStatic(s)) continue;
  out.push(r);
  console.log(`[${r.target.padEnd(14)}] ${r.method.padEnd(4)} ${s}` + (r.body ? '  body=' + String(r.body).replaceAll('\n', ' ').slice(0, 180) : ''));
}
const file = `data/allnet-${Date.now()}.json`;
fs.writeFileSync(file, JSON.stringify(out, null, 2));
console.log('\n已存 ' + file);
ws.close();
