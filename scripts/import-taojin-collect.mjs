#!/usr/bin/env node
/**
 * 淘金出海采集箱 → 本工具采集箱（迁移）· CLI
 *
 * 纯逻辑在 server/taojin-collect-import.mjs（可离线断言），本文件只负责接 IO：
 * CDP 连淘金专用窗口、页面内分页 fetch、SQLite 读写、缓存落盘。
 *
 * 用法：
 *   node scripts/import-taojin-collect.mjs                        # dry-run（默认，不写库）
 *   node scripts/import-taojin-collect.mjs --yes-write            # 真写
 *   node scripts/import-taojin-collect.mjs --yes-write --reuse-cache   # 复用上次抓的缓存，不再联网
 *   node scripts/import-taojin-collect.mjs --tabs=published --limit=300  # 冒烟
 *
 * 前置：淘金专用窗口开着、且停在 taojinchuhai.com 的页面上（端口 9226）。
 *   没开就跑：npm run cli -- taojin open   （或页面「打开淘金出海窗口登录一次」）
 *
 * 参数：--tabs=published,failed --limit=0 --page-size=100 --gap-ms=300
 *       --cache-dir=… --max-retry=3 --tolerate-drift --yes-write --reuse-cache
 *
 * ⚠ 与 .pi-tmp 旧版的差异：只搬了位置、拆了纯逻辑，**安全语义一条没改**
 *   （默认 dry-run / 反静默截断 / write-manifest / 写前写后全表快照 / token 不离开浏览器）。
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  TAB_STATE, IMPORT_KEYWORD, parseTabs, bodyFor, assertFetchClosed,
  planImport, closureOf, productIdOf, toItem, toDetail, toPublishState, sampleOf,
} from '../server/taojin-collect-import.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ── 参数 ──────────────────────────────────────────────────────────────── */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const req = createRequire(path.join(ROOT, 'package.json'));
const Database = req('better-sqlite3');

if (args.help || args.h) {
  console.log(`淘金出海采集箱 → 本工具采集箱（迁移）

用法:
  node scripts/import-taojin-collect.mjs                        # dry-run（默认，不写库）
  node scripts/import-taojin-collect.mjs --yes-write            # 真写
  node scripts/import-taojin-collect.mjs --yes-write --reuse-cache   # 复用上次缓存，不再联网
  node scripts/import-taojin-collect.mjs --tabs=published --limit=300  # 冒烟

前置:
  淘金专用窗口开着且停在 taojinchuhai.com 页面（CDP 端口 9226）。
  没开就跑 npm run cli -- taojin open，或页面「打开淘金出海窗口登录一次」。

选项:
  --tabs <列表>       页签，逗号分隔；只支持 published / failed
  --limit <n>         0=全部；>0 为冒烟（会跳过闭合断言）
  --page-size <n>     每页条数，默认 100（接口硬上限 100；实测 >100 返回 code=1「每页条数必须为 1～100 的整数」）
  --gap-ms <n>        翻页间隔，默认 300
  --cache-dir <路径>  缓存目录，默认 .pi-tmp/taojin/cache
  --max-retry <n>     单页重试次数，默认 3
  --tolerate-drift    服务端 count 在抓取期间变大时放行（默认不放行）
  --reuse-cache       复用上次抓到的 jsonl/ids，完全不联网
  --yes-write         真写库（不给就是 dry-run）
  -h, --help          显示本帮助

退出码:
  0 = dry-run 完成 / 真写且自检全通过
  1 = 任一闭合或写后自检失败（未写或已中止）
  2 = 参数错误
`);
  process.exit(0);
}

const TABS = parseTabs(args.tabs ?? 'published,failed');
const LIMIT = Number(args.limit ?? 0);              // 0 = 全部
const PAGE_SIZE = Number(args['page-size'] ?? 100);   // 接口硬上限 100（2026-11-19 起 >100 直接 code=1 拒绝）
const GAP_MS = Number(args['gap-ms'] ?? 300);
const WRITE = !!args['yes-write'];
const REUSE = !!args['reuse-cache'];
const TOLERATE_DRIFT = !!args['tolerate-drift'];
const MAX_RETRY = Number(args['max-retry'] ?? 3);
const DB_PATH = process.env.TEMU_DB_PATH ?? path.join(ROOT, 'data', 'temu.db');
const CACHE_DIR = path.resolve(ROOT, args['cache-dir'] ?? '.pi-tmp/taojin/cache');
const PORT = Number(process.env.TAOJIN_CDP_PORT ?? 9226);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hhmmss = (ms) => (ms / 1000).toFixed(1) + 's';

/**
 * 给任意 promise 加超时。定时器**不 unref** —— 必须让它把 event loop 撑住，
 * 否则出错时进程会以「unsettled top-level await」静默退出（exit=13）而不报我们的错。
 */
function withTimeout(p, ms, msg) {
  let timer;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(msg)), ms); }),
  ]);
}

const jsonlOf = (t) => path.join(CACHE_DIR, `${t}.jsonl`);
const idsOf = (t) => path.join(CACHE_DIR, `${t}.ids.json`);
const T_ALL = Date.now();

/* ══ CDP：连到 taojin 专用窗口（不夺焦点、不新开窗口） ══════════════════════ */
/**
 * 绑定一个标签页的 CDP 会话。
 * `ws.onclose/onerror` **必须**把所有挂起请求 reject —— 否则 Node 的 event loop 会排空
 * 而顶层 await 永不落定，进程直接以 exit=13 静默死掉（已实测踩过一次，元凶是
 * Node 内建 WebSocket 的 ~4MB 单条消息上限：超出即 1006 关连）。
 */
async function attachTab(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const failAll = (err) => { for (const p of pending.values()) p.rej(err); pending.clear(); wsDead = true; };
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p.res(m); }
  };
  ws.onclose = (e) => {
    console.log(`    !! CDP WebSocket 关闭 code=${e.code}${e.reason ? ' reason=' + e.reason : ''} → 挂起请求作废，将重连重试`);
    failAll(new Error(`CDP WebSocket 关闭 code=${e.code}${e.reason ? ' ' + e.reason : ''}`));
  };
  ws.onerror = (e) => { console.log('    !! CDP WebSocket onerror：' + (e?.message ?? e)); };
  const send = (m, p = {}) => new Promise((res, rej) => {
    const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method: m, params: p }));
  });
  const evaluate = async (expr, { awaitPromise = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r.result?.exceptionDetails) {
      throw new Error(String(r.result.exceptionDetails.exception?.description).slice(0, 300));
    }
    return r.result?.result?.value;
  };
  return { send, evaluate, close: () => { try { ws.close(); } catch { /* 已断 */ } } };
}

/** 捕获鉴权头的 hook（值留在页面里，本进程只问「有没有」） */
const HOOK = `(()=>{window.__cap={auth:null};
const authOf=h=>{try{if(!h)return null;if(h instanceof Headers)return h.get('Authorization')||h.get('authorization');const k=Object.keys(h).find(k=>/^authorization$/i.test(k));return k?h[k]:null}catch{return null}};
const of=window.fetch;window.fetch=async function(i,n){const u=typeof i==='string'?i:(i&&i.url)||'';const o=n||{};const r=await of.apply(this,arguments);if(u.includes('/collect/')){const a=authOf(o.headers);if(a)window.__cap.auth=a}return r};
const os=XMLHttpRequest.prototype.setRequestHeader;
XMLHttpRequest.prototype.setRequestHeader=function(k,v){try{if(/^authorization$/i.test(k))window.__cap.auth=v}catch{}return os.apply(this,arguments)}})();`;

async function listTargets() {
  return (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page');
}

let cdp = null;
let wsDead = false;
let firstAttachDone = false;
let authMode = 'n/a';

/** 在**页面内**读 token 并直接当作该页 fetch 的头 —— 值不离开浏览器、不落盘、不打印 */
const injectLocalToken = `(()=>{const t=localStorage.getItem('access_token')||sessionStorage.getItem('access_token');if(!t)return false;window.__cap=window.__cap||{};window.__cap.auth=t;return true})()`;

/** 建立（或重建）CDP 会话，并保证页面内 window.__cap.auth 可用 */
async function ensureCdp() {
  if (cdp && !wsDead) return cdp;
  const target = (await listTargets()).find((t) => String(t.url).includes('taojinchuhai.com'));
  if (!target) {
    throw new Error('没有 taojinchuhai.com 的标签页，请先在 taojin 专用窗口打开 https://taojinchuhai.com/collect/product');
  }
  cdp = await attachTab(target);
  wsDead = false;
  if (!firstAttachDone) {
    firstAttachDone = true;
    await cdp.send('Page.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK });
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(11000);
  }
  const captured = await withTimeout(cdp.evaluate('!!(window.__cap && window.__cap.auth)'), 20000, 'CDP 探测鉴权超时');
  if (captured) {
    if (authMode === 'n/a') {
      authMode = '页面自行发出的 Authorization 头（值未读出浏览器；实测等价于裸 token，无 Bearer）';
    }
  } else {
    const ok = await withTimeout(cdp.evaluate(injectLocalToken), 20000, 'CDP 注入 token 超时');
    if (!ok) throw new Error('未捕获到鉴权头，且 localStorage/sessionStorage 里没有 access_token（页面大概已登出）');
    authMode = '回退：页面内 localStorage["access_token"] 原样作 Authorization（无 Bearer 前缀，带前缀实测 401）';
  }
  console.log(`[0] CDP ${PORT} 已连：${authMode}`);
  return cdp;
}

/* ══ 拉取：一页一请求，429/错误显式报错，绝不静默截断 ═══════════════════════ */
async function fetchPage(tab, page, ps) {
  const body = bodyFor(tab, page, ps);
  // 直接返回 {status,text} **对象**（returnByValue）—— 绝不能先在页面里 JSON.stringify 一次再返回：
  // 那会二次转义把报文体翻倍（实测 500 行 → 3.8MB，直接顶穿 Node WebSocket 的 ~4MB 上限而静默断连）。
  const expr = `(async()=>{const r=await fetch('/api/collect/product/page',{method:'POST',headers:{'Content-Type':'application/json',Authorization:window.__cap.auth},body:${JSON.stringify(JSON.stringify(body))}});return {status:r.status,text:await r.text()}})()`;
  let last = null;
  for (let attempt = 1; attempt <= MAX_RETRY; attempt++) {
    let out;
    try {
      out = await withTimeout((await ensureCdp()).evaluate(expr, { awaitPromise: true }), 120000,
        `${tab} 第 ${page} 页 CDP evaluate 超时（120s）`);
    } catch (e) {
      last = `evaluate 失败：${e.message}`;
      console.log(`    !! ${tab} 第 ${page} 页 第 ${attempt} 次异常：${last}`);
      wsDead = true; cdp = null;
      if (attempt < MAX_RETRY) { await sleep(2000 * attempt); continue; }
      break;
    }
    if (!out || typeof out !== 'object') { last = `返回值形状异常：${JSON.stringify(out).slice(0, 200)}`; break; }
    const { status, text } = out;
    if (status === 429) {
      last = 'HTTP 429 限流';
      console.log(`    !! ${tab} 第 ${page} 页 命中 429 限流（第 ${attempt} 次），退避 ${3 * attempt}s`);
      if (attempt < MAX_RETRY) { await sleep(3000 * attempt); continue; }
      break;
    }
    if (status < 200 || status >= 300) {
      last = `HTTP ${status} body=${String(text).slice(0, 200)}`;
      console.log(`    !! ${tab} 第 ${page} 页 HTTP ${status}（第 ${attempt} 次）`);
      if (attempt < MAX_RETRY && status >= 500) { await sleep(2000 * attempt); continue; }
      break;
    }
    let j;
    try { j = JSON.parse(text); } catch { last = `HTTP ${status} 响应不是 JSON：${String(text).slice(0, 200)}`; break; }
    if (j.code !== 0) { last = `接口非 0：code=${j.code} msg=${j.msg}`; break; }
    if (!j.data || !Array.isArray(j.data.list)) { last = `响应缺 data.list：${JSON.stringify(j).slice(0, 200)}`; break; }
    // has_more：服务端说还有没有下一页。2026-11-19 起接口不再回 count，改回这个 ——
    // 它比「自己数够不够」权威，所以闭合以它为主（见 assertFetchClosed）。
    return { list: j.data.list, count: j.data.count ?? null, hasMore: j.data.has_more ?? null, bytes: text.length };
  }
  throw new Error(`[拉取失败·不得静默截断] ${tab} 第 ${page} 页 经 ${MAX_RETRY} 次尝试仍失败 → ${last}`);
}

/* ══ 阶段一：抓取 + 落盘缓存 ════════════════════════════════════════════════ */
const tFetch0 = Date.now();
const fetched = {};   // tab → {total, rows, ids:Set, dupInFetch, pages, bytes, ms, srcNew, rawRows, noId}
for (const tab of TABS) {
  let prevIds = null;
  if (fs.existsSync(idsOf(tab))) {
    try { prevIds = new Set(JSON.parse(fs.readFileSync(idsOf(tab), 'utf8')).ids.map(String)); } catch { prevIds = null; }
  }
  const cacheOk = REUSE && fs.existsSync(jsonlOf(tab));
  if (cacheOk) {
    cdp?.close(); cdp = null;
    const ids = JSON.parse(fs.readFileSync(idsOf(tab), 'utf8'));
    console.log(`[1] ${tab}：--reuse-cache 复用 ${idsOf(tab)}（${ids.ids.length} 条 / API count=${ids.count} / 抓取耗时 ${hhmmss(ids.ms ?? 0)}）`);
    fetched[tab] = {
      total: ids.count, rows: ids.ids.length, ids: new Set(ids.ids.map(String)), dupInFetch: ids.dupInFetch ?? 0,
      rawRows: ids.rawRows ?? ids.ids.length, noId: ids.noId ?? 0,
      pages: ids.pages, bytes: ids.bytes ?? 0, ms: 0, srcNew: [], skippedFetch: true, prevIds,
    };
    continue;
  }
  if (!cdp || wsDead) await ensureCdp();

  const maxRows = LIMIT > 0 ? LIMIT : Infinity;
  if (LIMIT > 0) console.log(`    （--limit=${LIMIT} 为冒烟用：页大小固定 ${PAGE_SIZE}，实际可能略超该值）`);
  const ids = new Set();
  let dupInFetch = 0;
  let count = null;
  let pages = 0;
  let bytes = 0;
  let lastCountChanged = null;
  let rawRows = 0;
  let noId = 0;
  let maxPageBytes = 0;
  let lastHasMore = null;
  fs.writeFileSync(jsonlOf(tab), '');
  const t0 = Date.now();
  const maxPages = (LIMIT > 0 ? Math.ceil(LIMIT / PAGE_SIZE) : 400) + 5;

  for (let p = 1; p <= maxPages; p++) {
    const ps = PAGE_SIZE;
    const t1 = Date.now();
    const { list, count: cnt, hasMore, bytes: pageBytes } = await fetchPage(tab, p, ps);
    const dt = Date.now() - t1;
    if (pageBytes / 1048576 > 3.2) {
      console.log(`    !! ${tab} 第 ${p} 页响应 ${(pageBytes / 1048576).toFixed(2)} MiB，已逼近 CDP ~4MB 上限（建议调小 --page-size）`);
    }
    maxPageBytes = Math.max(maxPageBytes, pageBytes);
    pages++;
    lastHasMore = hasMore;
    if (cnt != null) {
      if (count != null && cnt !== count) {
        lastCountChanged = `${count} → ${cnt}`;
        console.log(`    ~ ${tab} 服务端 count 变化：${lastCountChanged}（继续抓，末页后统一闭合）`);
      }
      count = cnt;
    }
    if (!list.length) { console.log(`      ${tab} 第 ${p} 页 → 0 条（末页，${dt}ms）`); break; }
    let buf = '';
    for (const r of list) {
      const line = `${JSON.stringify(r)}\n`;
      buf += line;
      bytes += line.length;
      rawRows++;
      const pid = productIdOf(r);
      if (!pid) { noId++; continue; }
      if (ids.has(pid)) dupInFetch++;
      else ids.add(pid);
    }
    fs.appendFileSync(jsonlOf(tab), buf);
    console.log(`      ${tab} 第 ${p} 页 → ${list.length} 条，累计唯一 ${ids.size}/${count ?? '?'}（${dt}ms）`);
    // has_more=false 是服务端原话：到此为止，比「本页不满」更强
    if (hasMore === false) { console.log(`      ${tab} 第 ${p} 页 has_more=false → 末页`); break; }
    if (ids.size >= maxRows) break;
    if (list.length < ps) { console.log(`      ${tab} 第 ${p} 页 ${list.length} < 请求 ${ps} → 视为末页`); break; }
    await sleep(GAP_MS);
  }
  const ms = Date.now() - t0;

  assertFetchClosed({ tab, count, unique: ids.size, dupInFetch, limit: LIMIT, tolerateDrift: TOLERATE_DRIFT, lastCountChanged, hasMore: lastHasMore });

  const srcNew = prevIds ? [...ids].filter((x) => !prevIds.has(x)) : [];
  fs.writeFileSync(idsOf(tab), JSON.stringify({
    tab, count, ids: [...ids], dupInFetch, rawRows, noId, pages, bytes, maxPageBytes, ms,
    srcNewCount: srcNew.length, at: new Date().toISOString(),
  }));
  console.log(`[1] ${tab}：收到 ${rawRows} 行 → 唯一 product_id ${ids.size} 条 / ${pages} 页 / ${(bytes / 1048576).toFixed(1)} MiB / 抓取耗时 ${hhmmss(ms)}`
    + ` | 页内重复 ${dupInFetch} | 无 product_id ${noId} | 最大单页 ${(maxPageBytes / 1048576).toFixed(2)} MiB | 相较上次缓存新增 ${srcNew.length}`);
  fetched[tab] = { total: count, rows: ids.size, ids, dupInFetch, rawRows, noId, pages, bytes, ms, srcNew, skippedFetch: false, prevIds };
}
cdp?.close(); cdp = null;
const fetchMs = Date.now() - tFetch0;

/* ══ 去重：按 product_id 与本库比对 ════════════════════════════════════════ */
const tDedup0 = Date.now();
const ro = new Database(DB_PATH, { readonly: true });
const localIds = new Set(ro.prepare('SELECT goods_id FROM collected_goods').all().map((r) => String(r.goods_id)));
ro.close();
const localRows = localIds.size;

const plan = planImport({ tabs: TABS, fetched: Object.fromEntries(TABS.map((t) => [t, fetched[t].ids])), localIds });
const { newIds, dupIds, allIds, crossTabDup } = plan;

console.log(`\n[2] 去重（按 product_id ↔ collected_goods.goods_id；本库现有 ${localRows} 行）`);
for (const tab of TABS) {
  const f = fetched[tab];
  const p = plan.perTab[tab];
  const c = closureOf(tab, f, plan);
  console.log(`    ${tab}: 页签总数 ${f.total}｜收到 ${f.rawRows} 行｜抓取唯一 ${f.rows}｜将新增 ${p.willAdd}｜已存在跳过 ${p.skipExisting}`
    + `｜页内重复 ${f.dupInFetch}｜无 product_id ${f.noId}`
    + `｜闭环A(唯一=新增+跳过) ${c.closedA ? `✅ ${f.rows}=${p.willAdd}+${p.skipExisting}` : `❌ ${c.detail}`}`
    + `｜闭环B(收到=唯一+页内重复+无ID) ${c.closedB ? `✅ ${f.rawRows}=${f.rows}+${f.dupInFetch}+${f.noId}` : `❌ ${c.detail}`}`);
  if (!c.closedA || !c.closedB) throw new Error('[中止] 去重算术不闭合：' + tab);
}
console.log(`    两页签并集：${allIds.size}｜跨页签重复 ${crossTabDup.length}${crossTabDup.length ? ` ❌ ${JSON.stringify(crossTabDup.slice(0, 5))}` : ''}`);
console.log(`    合计：将新增 ${newIds.size}｜已存在跳过 ${dupIds.size}｜闭合 ${allIds.size === newIds.size + dupIds.size ? '✅' : '❌'}`);
if (allIds.size !== newIds.size + dupIds.size) throw new Error('[中止] 并集闭环不成立');
const srcNewTotal = TABS.reduce((a, t) => a + fetched[t].srcNew.length, 0);
if (srcNewTotal) {
  const fresh = [...newIds].filter((x) => TABS.some((t) => fetched[t].srcNew.includes(x))).length;
  console.log(`    ~ 相较上一份缓存，服务端新出现 ${srcNewTotal} 条（其中 ${fresh} 条未在本库）`);
}
const dedupMs = Date.now() - tDedup0;

/* ══ 样本 ═════════════════════════════════════════════════════════════════ */
async function pickSamples(tab, want, predicate) {
  const out = [];
  const rl = readline.createInterface({ input: fs.createReadStream(jsonlOf(tab)), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const pid = productIdOf(r);
    if (!pid || !predicate(pid)) continue;
    out.push(sampleOf(tab, r));
    if (out.length >= want) break;
  }
  rl.close();
  return out;
}
const samples = { new: {}, dup: {} };
for (const tab of TABS) {
  samples.new[tab] = await pickSamples(tab, 5, (pid) => newIds.has(pid));
  samples.dup[tab] = await pickSamples(tab, 3, (pid) => dupIds.has(pid));
}
console.log('\n[3] 样本（将新增，每页签 5 条）');
for (const tab of TABS) for (const s of samples.new[tab]) {
  console.log(`    ${tab} | ${s.goodsId} | ${s.title} | 销量 ${s.sales} | 轮播 ${s.carousel} | SKU ${s.sku} | 竞品店 ${s.taojinMallId}/${s.taojinMallName ?? '-'} | publish_product_id ${s.publishProductId ?? '-'} | → state=${s.mappedState} | ${s.jsonBytes}B`);
  if (tab === 'failed') console.log(`        note = ${s.note} | failReason = ${s.failReason ?? '-'}`);
}
for (const tab of TABS) if (samples.dup[tab].length) {
  console.log('    （已存在跳过样本）');
  for (const s of samples.dup[tab]) console.log(`    ${tab} | ${s.goodsId} | ${s.title} | 本库已有 → 跳过`);
}

const reportPath = path.join(CACHE_DIR, 'dry-run-report.json');
fs.writeFileSync(reportPath, JSON.stringify({
  at: new Date().toISOString(), authMode, db: DB_PATH, limit: LIMIT, pageSize: PAGE_SIZE, gapMs: GAP_MS,
  authModeNote: 'primary=页面请求头捕获；fallback=localStorage access_token 原样（无 Bearer）',
  perTab: Object.fromEntries(TABS.map((t) => [t, {
    apiCount: fetched[t].total, fetchedRows: fetched[t].rows, rawRows: fetched[t].rawRows,
    noProductId: fetched[t].noId, pages: fetched[t].pages, bytes: fetched[t].bytes, fetchMs: fetched[t].ms,
    dupInFetch: fetched[t].dupInFetch, reuseCache: !!fetched[t].skippedFetch,
    srcNewSinceLastCache: fetched[t].srcNew.length,
    willAdd: plan.perTab[t].willAdd, skipExisting: plan.perTab[t].skipExisting,
    mappedState: TAB_STATE[t],
  }])),
  union: allIds.size, willAdd: newIds.size, skipExisting: dupIds.size, crossTabDup: crossTabDup.length,
  localRowsBefore: localRows, fetchPhaseMs: fetchMs, dedupMs,
  samples,
}, null, 2));
console.log(`\n[3b] dry-run 报告 → ${reportPath}`);
console.log(`[耗时] 阶段一：抓取 ${hhmmss(fetchMs)}（含间隔 ${GAP_MS}ms）＋ 去重 ${hhmmss(dedupMs)} = ${hhmmss(fetchMs + dedupMs)}`);

if (!WRITE) {
  console.log('\n(dry-run 结束：未写库、未动 collected_goods / collect_publish_state。要真写请加 --yes-write)');
  process.exit(0);
}

/* ══ 阶段二：真写 ═════════════════════════════════════════════════════════ */
const tWrite0 = Date.now();
console.log('\n' + '═'.repeat(78));
console.log('[phase2] 真写开始');

/* 写前快照：全表（全部列）—— 用于写后举证「既有行一个字节都没动」 */
const COLS_ALL = ['goods_id', 'title', 'en_title', 'image', 'price', 'sales', 'mall_id', 'url', 'tags', 'keyword',
  'first_seen', 'last_seen', 'detail_json', 'ref_template_id', 'group_id', 'infringement_status'];
function snapshotAll(tag) {
  const h = new Database(DB_PATH, { readonly: true });
  const rows = h.prepare(`SELECT ${COLS_ALL.join(',')} FROM collected_goods ORDER BY goods_id`).all();
  h.close();
  const m = new Map(rows.map((r) => [String(r.goods_id), JSON.stringify(r)]));
  console.log(`[snap] ${tag}：collected_goods ${rows.length} 行（全 ${COLS_ALL.length} 列）`);
  return m;
}
const preAll = snapshotAll('写前');

const { verifyPreservedRows, summarizePreservedRows } = await import('../scripts/lib/pre-migrate-snapshot.mjs');
function preserved(tag) {
  const h = new Database(DB_PATH, { readonly: true });
  const r = verifyPreservedRows(h);
  h.close();
  console.log(`[snap] ${tag} verifyPreservedRows → ${summarizePreservedRows(r)}`
    + ` | missing=${r.missing.length} fieldDiffs=${r.diffCount} 指纹${r.subsetFingerprint === r.snapshotFingerprint ? '匹配✅' : '不符❌'}`);
  return r;
}
const prePreserved = preserved('写前');

/* 现在才 import db.mjs（它会跑 ensureCollectBoxSchema / backfillInfringementStatus /
   ensureCollectPublishStateTable —— 幂等迁移；preAll 已在其之前取，故此后的 diff 可归因） */
const db = await import('../server/db.mjs');
const midAll = snapshotAll('import db.mjs 之后（写前）');
const importChanged = [...preAll].filter(([k, v]) => midAll.has(k) && midAll.get(k) !== v).map(([k]) => k);
if (importChanged.length) {
  throw new Error(`[中止] import server/db.mjs 本身改动了既有行：${importChanged.slice(0, 5).join(',')}`);
}

/* [write-manifest] —— 逐条 goods_id + 标题前 30 字 */
console.log(`\n[write-manifest] 目标 DB=${DB_PATH}`);
console.log(`[write-manifest] 新增 ${newIds.size} 行 → collected_goods（keyword='${IMPORT_KEYWORD}'，price 留空，mall_id 留空）`
  + `；${newIds.size} 行 → collect_publish_state（source='imported'）`
  + `；跳过 ${dupIds.size} 行（本库已存在）`);
console.log(`[write-manifest] 状态映射：${TABS.map((t) => `${t} → state='${TAB_STATE[t]}'`).join(' / ')}`);
let manifestLines = 0;
for (const tab of TABS) {
  const rl = readline.createInterface({ input: fs.createReadStream(jsonlOf(tab)), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const pid = productIdOf(r);
    if (!pid || !newIds.has(pid)) continue;
    console.log(`   + ${pid}  ${String(r.product_name ?? '').slice(0, 30)}  [${TAB_STATE[tab]}]`);
    manifestLines++;
  }
  rl.close();
}
console.log(`[write-manifest] 清单共 ${manifestLines} 行（理论上 = ${newIds.size}）` + (manifestLines === newIds.size ? ' ✅' : ' ❌'));
if (manifestLines !== newIds.size) throw new Error('[中止] write-manifest 行数与去重结果不一致');

/* 真写：逐页签、逐块（块内 upsertGoods 一次事务 → 再逐行补 detail / 写发布状态） */
let inserted = 0;
let updatedWrong = 0;
let detailWritten = 0;
let stateWritten = 0;
const stateByTab = {};
const writtenIds = new Set();
for (const tab of TABS) {
  const rl = readline.createInterface({ input: fs.createReadStream(jsonlOf(tab)), crlfDelay: Infinity });
  let chunk = [];
  const flush = async () => {
    if (!chunk.length) return;
    const items = chunk.map((r) => toItem(r));
    const res = db.upsertGoods(items);
    inserted += res.inserted;
    updatedWrong += res.updated;
    for (const r of chunk) {
      const pid = String(r.product_id);
      detailWritten += db.updateGoodsDetail(pid, toDetail(tab, r)).updated;
      db.upsertCollectPublishState(toPublishState(tab, r));
      stateWritten++;
      stateByTab[tab] = (stateByTab[tab] ?? 0) + 1;
      writtenIds.add(pid);
      if (writtenIds.size % 5000 === 0) console.log(`    … 已写 ${writtenIds.size}/${newIds.size}`);
    }
    chunk = [];
  };
  for await (const line of rl) {
    if (!line) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const pid = productIdOf(r);
    if (!pid || !newIds.has(pid)) continue;
    chunk.push(r);
    if (chunk.length >= 2000) await flush();
  }
  await flush();
  rl.close();
}
const writeMs = Date.now() - tWrite0;
console.log(`\n[4] 写入完成：collected_goods inserted=${inserted} updated=${updatedWrong}（updated 必须为 0）`
  + `｜detail_json 写入 ${detailWritten} 行｜collect_publish_state 写入 ${stateWritten} 行 ${JSON.stringify(stateByTab)}`);
if (inserted !== newIds.size || updatedWrong !== 0 || detailWritten !== newIds.size || stateWritten !== newIds.size) {
  throw new Error('[中止·写后自检失败] inserted/updated/detail/state 与预期不符');
}

/* ══ 写后核证 ═════════════════════════════════════════════════════════════ */
const tVerify0 = Date.now();
const postAll = snapshotAll('写后');
const changed = [...preAll].filter(([k, v]) => postAll.get(k) !== v).map(([k]) => k);
const stillThere = [...preAll.keys()].filter((k) => !postAll.has(k));
console.log('[5] 写后核证');
console.log(`    collected_goods 总行数：${postAll.size}（写前 ${preAll.size}，新增 ${postAll.size - preAll.size}）`);
console.log(`    既有 ${preAll.size} 行：缺失 ${stillThere.length} 行｜逐字节被改动 ${changed.length} 行`
  + `  ${stillThere.length === 0 && changed.length === 0 ? '✅ 一个字节都没动' : `❌ ${JSON.stringify([...stillThere, ...changed].slice(0, 5))}`}`);
if (stillThere.length || changed.length) throw new Error('[中止·写后自检失败] 既有行被改动或丢失');
const postPreserved = preserved('写后');
if (postPreserved.missing.length || postPreserved.diffCount || postPreserved.subsetFingerprint !== postPreserved.snapshotFingerprint) {
  throw new Error('[中止·写后自检失败] verifyPreservedRows 不满足：' + summarizePreservedRows(postPreserved));
}
const h2 = new Database(DB_PATH, { readonly: true });
const stateGroups = h2.prepare('SELECT state, source, COUNT(*) c FROM collect_publish_state GROUP BY state, source ORDER BY state').all();
const stateTotal = h2.prepare('SELECT COUNT(*) c FROM collect_publish_state').get().c;
const migRows = h2.prepare(`SELECT COUNT(*) c FROM collected_goods WHERE keyword='${IMPORT_KEYWORD}'`).get().c;
const migDetail = h2.prepare(`SELECT COUNT(*) c FROM collected_goods WHERE keyword='${IMPORT_KEYWORD}' AND detail_json IS NOT NULL`).get().c;
const nullTitle = h2.prepare(`SELECT COUNT(*) c FROM collected_goods WHERE keyword='${IMPORT_KEYWORD}' AND (title IS NULL OR title='')`).get().c;
const stateOrphan = h2.prepare('SELECT COUNT(*) c FROM collect_publish_state s LEFT JOIN collected_goods g ON g.goods_id = s.goods_id WHERE g.goods_id IS NULL').get().c;
const stateStateMismatch = h2.prepare(`SELECT COUNT(*) c FROM collect_publish_state WHERE source='imported' AND state NOT IN ('published','failed')`).get().c;
const dbBytes = fs.statSync(DB_PATH).size;
h2.close();
console.log(`    collect_publish_state 行数 ${stateTotal}｜按 state×source 分组 ${JSON.stringify(stateGroups)}`);
console.log(`    keyword='${IMPORT_KEYWORD}' 行数 ${migRows}｜其中有 detail_json ${migDetail}｜空标题 ${nullTitle}`);
console.log(`    悬空发布状态（指向不存在的 goods_id）${stateOrphan}｜非法 state ${stateStateMismatch}`);
if (stateOrphan || stateStateMismatch) throw new Error('[中止·写后自检失败] 发布状态存在悬空或非法 state');
console.log(`    data/temu.db 体积 ${(dbBytes / 1048576).toFixed(1)} MiB`);
const verifyMs = Date.now() - tVerify0;
console.log(`[耗时] 阶段二：写 ${hhmmss(writeMs)} ＋ 写后核证 ${hhmmss(verifyMs)} = ${hhmmss(writeMs + verifyMs)}`);
console.log(`[耗时] 全程 ${hhmmss(Date.now() - T_ALL)}`);

fs.writeFileSync(path.join(CACHE_DIR, 'write-report.json'), JSON.stringify({
  at: new Date().toISOString(), authMode, db: DB_PATH,
  willAdd: newIds.size, skipExisting: dupIds.size,
  inserted, updatedWrong, detailWritten, stateWritten, stateByTab,
  rowsAfter: postAll.size, rowsBefore: preAll.size,
  existingRowsMissing: stillThere.length, existingRowsChanged: changed.length,
  preserved: { missing: postPreserved.missing.length, fieldDiffs: postPreserved.diffCount, fingerprint: postPreserved.subsetFingerprint },
  collectPublishState: { total: stateTotal, groups: stateGroups, orphan: stateOrphan, badState: stateStateMismatch },
  taojinImportRows: migRows, taojinImportWithDetail: migDetail, emptyTitle: nullTitle,
  timing: { fetchMs, dedupMs, writeMs, verifyMs, totalMs: Date.now() - T_ALL },
}, null, 2));
console.log(`[6] 写入报告 → ${path.join(CACHE_DIR, 'write-report.json')}`);
