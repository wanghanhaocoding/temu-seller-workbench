/**
 * 抓「上新生命周期管理」页（含「违规待整改」弹窗）的接口
 *
 * 用法：
 *   node scripts/capture-lifecycle.mjs [URL] [等待秒数]
 *
 * 与 capture.mjs 的区别：用 CDP 在文档创建前注入 fetch/XHR hook，
 * 同时记录 请求 body 与 响应 JSON，避免只拿到 URL 拿不到响应结构。
 */

import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = 'C:/Users/wanghanhao/.pi/browser-profiles/temu-capture';
const PORT = Number(process.env.CDP_PORT ?? 9225);

const targetUrl = process.argv[2] ?? 'https://agentseller.temu.com/newon/product-select';
const waitSec = Number(process.argv[3] ?? 18);

const session = JSON.parse(fs.readFileSync('data/session.json', 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 去掉协议+域名，只留路径（避免用带反斜杠的正则） */
const short = (u) => {
  const i = u.indexOf('://');
  if (i < 0) return u;
  const j = u.indexOf('/', i + 3);
  return j < 0 ? u.slice(i + 3) : u.slice(j);
};
/** 单行化，方便打印 */
const flat = (s) => String(s).replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' ');

// ── 浏览器 ────────────────────────────────────────────
let alive = false;
try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) }); alive = true; } catch {}
if (!alive) {
  console.log('启动浏览器…');
  spawn(CHROME, [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000',
    'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    try { await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) }); alive = true; break; } catch {}
  }
}
if (!alive) { console.error('浏览器启动失败'); process.exit(1); }
console.log('就绪');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id; pending.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
  return r.result?.result?.value;
};

await send('Network.enable');
await send('Page.enable');
await send('Runtime.enable');

// ── cookie ───────────────────────────────────────────
for (const [raw, domain] of [[session.globalCookie ?? '', '.temu.com'], [session.chinaCookie ?? '', '.kuajingmaihuo.com']]) {
  for (const p of raw.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const name = p.slice(0, eq);
    if (domain === '.temu.com' && name.toLowerCase() === 'mallid') continue;
    await send('Network.setCookie', { name, value: p.slice(eq + 1), domain, path: '/', secure: true });
  }
}

// ── 注入 hook（文档创建前生效）────────────────────────
const HOOK = [
  '(() => {',
  '  window.__reqs = [];',
  '  const push = (url, method, body, res) => {',
  '    try { window.__reqs.push({ url: String(url), method, body: body == null ? null : String(body).slice(0, 6000), res: res == null ? null : String(res).slice(0, 30000) }); } catch (e) {}',
  '  };',
  '  const of = window.fetch;',
  '  window.fetch = function (...a) {',
  '    const u = typeof a[0] === "string" ? a[0] : (a[0] && a[0].url);',
  '    const m = (a[1] && a[1].method) || "GET";',
  '    const b = a[1] && a[1].body;',
  '    const p = of.apply(this, a);',
  '    p.then((r) => { if (r && r.clone) { r.clone().text().then((t) => push(u, m, b, t)).catch(() => push(u, m, b, null)); } else { push(u, m, b, null); } })',
  '     .catch(() => push(u, m, b, "<<fetch-error>>"));',
  '    return p;',
  '  };',
  '  const oo = XMLHttpRequest.prototype.open;',
  '  const os = XMLHttpRequest.prototype.send;',
  '  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); this.__m = m; return oo.apply(this, arguments); };',
  '  XMLHttpRequest.prototype.send = function (b) {',
  '    this.addEventListener("load", () => { try { push(this.__u, this.__m, b, this.responseText); } catch (e) { push(this.__u, this.__m, b, null); } });',
  '    return os.apply(this, arguments);',
  '  };',
  '})();',
].join('\n');
await send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });

// ── 访问页面 ─────────────────────────────────────────
await send('Page.navigate', { url: targetUrl });
await sleep(9000);
const state = JSON.parse(await ev('JSON.stringify({url:location.href,title:document.title,len:(document.body&&document.body.innerText.length)||0})'));
console.log('URL:', state.url);
console.log('标题:', state.title, '| 内容长度:', state.len);

console.log(`等待首屏接口 ${waitSec}s…`);
await sleep(waitSec * 1000);

// ── 尝试点击「违规待整改」 ────────────────────────────
const clicked = await ev(`(() => {
  const hits = [...document.querySelectorAll('div,span,button,a')]
    .filter(e => (e.innerText || '').trim() === '违规待整改');
  if (!hits.length) return 'not-found';
  hits[hits.length - 1].click();
  return 'clicked:' + hits.length;
})()`);
console.log('点击「违规待整改」:', clicked);
await sleep(8000);

// ── 导出 ─────────────────────────────────────────────
const reqs = JSON.parse(await ev('JSON.stringify(window.__reqs || [])'));
const isApi = (u) => u.includes('temu.com') || u.includes('kuajingmaihuo.com');
const isStatic = (u) => {
  const bare = u.split('?')[0];
  for (const e of ['.js', '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.woff', '.woff2', '.svg', '.ico']) {
    if (bare.endsWith(e)) return true;
  }
  return bare.includes('/pmm/') || bare.endsWith('/b/th') || bare.includes('/api/web-performace');
};
const api = reqs.filter((r) => isApi(r.url) && !isStatic(r.url));

const out = `data/lifecycle-${Date.now()}.json`;
fs.writeFileSync(out, JSON.stringify(api, null, 2));
console.log(`\n共 ${api.length} 个接口调用（已存 ${out}）：`);
const seen = new Set();
for (const r of api) {
  const key = r.method + ' ' + short(r.url);
  if (seen.has(key)) continue;
  seen.add(key);
  console.log('  ' + r.method + ' ' + short(r.url));
}

// 关键词命中：打印请求+响应片段
const kw = /violat|appeal|punish|todo|task|qualit|optimiz|lifecycle|newon|product|select|filter|count/i;
console.log('\n=== 关键词命中（请求/响应） ===');
for (const r of api) {
  const s = short(r.url);
  if (!kw.test(s)) continue;
  console.log('\n--- ' + r.method + ' ' + s);
  if (r.body) console.log('body: ' + flat(r.body).slice(0, 500));
  if (r.res) console.log('res : ' + flat(r.res).slice(0, 1000));
}

try { ws.close(); } catch {}
