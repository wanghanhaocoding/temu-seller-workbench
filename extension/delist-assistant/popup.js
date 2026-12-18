/**
 * Temu 下架助手 · 弹窗逻辑（不绑定店铺）
 *
 * 架构：popup 自己不发请求。它用 chrome.scripting.executeScript 把一个**自包含**的
 * fetch 函数注入当前 agentseller.temu.com 标签页，在页面上下文里发同源请求 ——
 * 这样浏览器自动带上该店的 cookie，插件不需要持有、也不需要读取任何登录态。
 * （与 server/session-manager.mjs「token 不离开浏览器」是同一条设计原则。）
 *
 * ⚠ chrome.scripting.executeScript 的 func 是**序列化函数源码**后注入的，
 *   不能闭包捕获模块里的任何变量。所以 fetchInPage / readShopInfo 必须完全自包含。
 *
 * 安全语义（与工具「下架商品」任务一致，一条不减）：
 *   · 默认演练 —— 演练只展示将发送的报文，绝不调用下架接口
 *   · 真下架受单次上限 / 限速约束，按钮本身就是「真下架」，不另外收口令
 *   · 每条 SKC 的结果逐条展示，不聚合成一个「成功」了事
 */

import {
  OFF_SALE_REASONS, PAGE_SIZE, BATCH_SIZE, BATCH_GAP_MS, ITEM_DELAY_MS, REAL_MAX,
  RELIST_WARNING, SKC_ON_SALE,
  DEFAULT_LOAD_LIMIT, LOAD_LIMIT_MAX,
  THROTTLE_MAX_ATTEMPTS, THROTTLE_STRIKE_LIMIT, THROTTLE_PAUSE_MS, THROTTLE_ABORT_AFTER_ITEMS,
  SPU_QUERY_CHUNK, SPU_QUERY_MAX, parseSpuList, chunkList, summarizeSpuQuery,
  groupByProduct, filterSpus, buildOfflinePayload, chunkSpus,
  guardRealRun, judgeOfflineResult, reasonLabel, dryRunPreview,
  normalizeLoadLimit, shouldStopPaging, countProducts, distinctCategories,
  normalizeItemDelay, isThrottleResponse, throttleWaitMs,
} from './lib.mjs';

const $ = (id) => document.getElementById(id);

/** 当前标签页（必须是卖家后台，否则同源 fetch 会打到别的站上） */
const SELLER_HOST = 'agentseller.temu.com';

/** 状态 */
let allSpus = [];        // 加载到的全部在售 SPU（未筛选）
let viewSpus = [];       // 筛选后展示的
const checked = new Set();

/* ── 注入页面里执行的自包含函数 ─────────────────────────────────────────── */

/**
 * 在页面里发一次同源 POST。凭据由浏览器带， mallid 头尽量补上（读不到就算了，
 * cookie 里本来就有它，头只是冗余保险 —— 与 server/temu-client.mjs 的做法一致）。
 */
function fetchInPage(path, body) {
  const h = { 'Content-Type': 'application/json' };
  try {
    const m = /(?:^|;\s*)mallid=([^;]+)/.exec(document.cookie);
    if (m) h.mallid = decodeURIComponent(m[1]);
  } catch { /* 读不到 cookie 不阻塞：cookie 会由浏览器自动带 */ }
  return fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: h,
    body: JSON.stringify(body),
  }).then(async (r) => {
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON：把原文带回去给人看 */ }
    return { status: r.status, json, text: text.slice(0, 300) };
  });
}

/**
 * 读当前页面的店铺信息（**仅用于展示「你在操作哪个店」，不参与请求、不外传**）。
 * 为什么要读店名：插件不绑定店铺，多店同时登录时最容易点错店，
 * 只给一个 mallId 数字没人能立刻判断对错，能读到名字就读。
 */
function readShopInfo() {
  const pick = (keys) => {
    for (const k of keys) {
      try {
        const m = new RegExp('(?:^|;\s*)' + k + '=([^;]+)').exec(document.cookie);
        if (m) { const v = decodeURIComponent(m[1]); if (v && v !== 'null' && v !== 'undefined') return v; }
      } catch { /* 单个 key 读不了就试下一个 */ }
    }
    return null;
  };
  return {
    mallId: pick(['mallid', 'mallId', 'MALLID']),
    mallName: pick(['mallname', 'mallName', 'shopname', 'shopName', 'mall_name']),
  };
}

/**
 * 抓取当前页面上显示的 SPU（自包含，注入所有 frame 执行）。
 * 商品列表每行形如「SPU: 8090849436」；只读 DOM 文本，不发请求。
 */
function scrapeSpusInPage() {
  const ids = [];
  const re = /SPU\s*[:：]?\s*(\d{6,})/gi;
  const text = document.body ? document.body.innerText : '';
  let m;
  while ((m = re.exec(text))) ids.push(m[1]);
  return ids;
}

/** 取当前标签页；不是卖家后台就返回 null（调用方据此禁用按钮） */
async function sellerTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !String(tab.url ?? '').includes(SELLER_HOST)) return null;
  return tab;
}

/** 在页面里跑一次注入函数 */
async function inPage(func, args) {
  const tab = await sellerTab();
  if (!tab) throw new Error(`当前标签页不是 ${SELLER_HOST}。请先在卖家后台打开你要操作的店铺，再点这个插件。`);
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  if (!res) throw new Error('注入失败：页面可能刚加载完，稍等两秒再试');
  return res.result;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 按 SPU 查 SKC 时，单块最多翻多少页。一个 SPU 可能有多行 SKC，页满就得翻，否则会漏 SKC */
const SPU_QUERY_MAX_PAGES = 20;

/* ── 环境自检 ──────────────────────────────────────────────────────────── */

async function checkEnv() {
  const tag = $('pageTag');
  const env = $('env');
  const tab = await sellerTab();
  if (!tab) {
    tag.textContent = '未在卖家后台页面';
    tag.className = 'tag bad';
    env.textContent = `请先在浏览器打开 https://${SELLER_HOST}/ 并登录要操作的店铺，再点这个插件。`;
    $('load').disabled = true;
    $('scrapeSpu').disabled = true;
    $('dry').disabled = true;
    $('real').disabled = true;
    return;
  }
  tag.textContent = '卖家后台已就绪';
  tag.className = 'tag ok';

  let info = null;
  try { info = await inPage(readShopInfo); } catch { /* 读不到不阻塞功能 */ }

  // 同一浏览器开了多个卖家后台标签页时提示 —— 多店场景里最容易下错店
  let tabNote = '';
  try {
    const tabs = await chrome.tabs.query({ url: `*://${SELLER_HOST}/*` });
    if (tabs.length > 1) tabNote = `　⚠ 同时开了 ${tabs.length} 个卖家后台标签页，本插件只作用于当前标签页对应的店铺`;
  } catch { /* 查不到标签页就算了 */ }

  const who = info?.mallName
    ? `${info.mallName}${info.mallId ? `（mallId=${info.mallId}）` : ''}`
    : (info?.mallId ? `mallId=${info.mallId}` : null);

  env.textContent = who
    ? `当前店铺：${who}　操作前请确认这就是你要下架的那家店${tabNote}`
    : `已连上 ${SELLER_HOST}（读不到店铺信息，请自行确认这是你要操作的店铺）${tabNote}`;
}

/* ── 加载在售商品 ──────────────────────────────────────────────────────── */

async function loadProducts() {
  const btn = $('load');
  btn.disabled = true;
  $('loadInfo').textContent = '加载中…';
  const limit = normalizeLoadLimit($('loadLimit').value);
  try {
    /** 拉一页在售 SKC 行；凑够 limit 个 SPU 就停，不把剩下的页也拉完 */
    const rows = [];
    let page = 1;
    for (;;) {
      const r = await inPage(fetchInPage, [
        '/visage-agent-seller/product/skc/pageQuery',
        { page, pageSize: PAGE_SIZE, skcTopStatus: SKC_ON_SALE },
      ]);
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${r.json?.errorMsg ?? r.text}`);
      if (!r.json?.success) throw new Error(`接口失败：${r.json?.errorMsg ?? r.text}`);
      const items = r.json?.result?.pageItems ?? [];
      rows.push(...items);
      const got = countProducts(rows);
      $('loadInfo').textContent = `已拉 ${got}/${limit} 个 SPU…`;
      if (items.length < PAGE_SIZE) break;                 // 末页
      if (shouldStopPaging({ spuCount: got, limit })) break; // 凑够了
      page += 1;
      if (page > 200) throw new Error('页数超过 200，疑为分页异常，已停止（防无限拉取）');
    }
    // 一页 500 行可能跨过上限，这里切到精确的 limit 个
    allSpus = groupByProduct(rows).slice(0, limit);
    checked.clear();
    renderCategoryOptions();
    applyFilter();
    const capped = countProducts(rows) > allSpus.length;
    $('loadInfo').textContent = `已加载 ${allSpus.length} 个在售 SPU（上限 ${limit}）${capped ? '，还有更多未加载' : ''}`;
  } catch (e) {
    $('loadInfo').textContent = '';
    showError(`加载失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

/* ── 抓取当页 SPU ─────────────────────────────────────────── */

/**
 * 读当前标签页（含 iframe）上已渲染的 SPU，去重后填进输入框，由用户再点「查询」。
 * 只抓页面 DOM 里现有的行：换页 / 滚动加载后需再点一次；列表若是虚拟滚动，只会抓到已渲染部分。
 */
async function scrapePageSpus() {
  const btn = $('scrapeSpu');
  btn.disabled = true;
  try {
    const tab = await sellerTab();
    if (!tab) throw new Error(`当前标签页不是 ${SELLER_HOST}`);
    const frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: scrapeSpusInPage,
    });
    const seen = new Set();
    for (const f of frames) for (const id of f.result ?? []) seen.add(id);
    const ids = [...seen];
    if (!ids.length) {
      $('spuInfo').textContent = '';
      showError('当前页面没找到 SPU。请先在商品列表点「查询」出结果，再点抓取。');
      return;
    }
    $('spuInput').value = ids.join('\n');
    $('spuInfo').textContent = `抓到当页 ${ids.length} 个 SPU，已填入输入框；确认后点「查询这些 SPU 的在售 SKC」`
      + (ids.length > SPU_QUERY_MAX ? `（超单批 ${SPU_QUERY_MAX}，后面的需分批）` : '');
    $('out').textContent = '';
  } catch (e) {
    showError(`抓取失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

/* ── 按 SPU 直接查询 ──────────────────────────────────────────────────── */

/**
 * 粘一批 SPU 直接把它们的在售 SKC 查出来。
 *
 * 为什么走 `productIds` 过滤而不是逐条调详情：`skc/pageQuery` 本身支持一次性带多个
 * `productIds`（`server/suit-property-task.mjs` / `server/open-jit-task.mjs` 都这么用），
 * 一次拿到的就是 SKC 级行 —— 刚好是 `groupByProduct` 和报文需要的形状，不用转。
 */
async function queryBySpu() {
  const btn = $('querySpu');
  const { ids, invalid } = parseSpuList($('spuInput').value);
  if (!ids.length) {
    showError('没读到有效 SPU。一个 SPU 一个空格（或一行一个），例如：601099001 601099002');
    return;
  }
  const targets = ids.slice(0, SPU_QUERY_MAX);
  const dropped = ids.length - targets.length;
  btn.disabled = true;
  $('spuInfo').textContent = `查询中… 0/${targets.length}`;
  try {
    const rows = [];
    let asked = 0;
    for (const chunk of chunkList(targets, SPU_QUERY_CHUNK)) {
      for (let page = 1; ; page += 1) {
        const r = await inPage(fetchInPage, [
          '/visage-agent-seller/product/skc/pageQuery',
          { page, pageSize: PAGE_SIZE, productIds: chunk },
        ]);
        if (r.status !== 200) throw new Error(`HTTP ${r.status} ${r.json?.errorMsg ?? r.text}`);
        if (!r.json?.success) throw new Error(`接口失败：${r.json?.errorMsg ?? r.text}`);
        const items = r.json?.result?.pageItems ?? [];
        rows.push(...items);
        if (items.length < PAGE_SIZE) break;                     // 末页
        if (page >= SPU_QUERY_MAX_PAGES) {
          throw new Error(`这一块查到第 ${page} 页还没结束，疑为分页异常，已停止（先把 SPU 分成更小的批）`);
        }
      }
      asked += chunk.length;
      $('spuInfo').textContent = `查询中… ${asked}/${targets.length}`;
    }

    // 接口可能把未请求的商品也带回来（productIds 是过滤而非投影），所以只在请求集合里取
    const want = new Set(targets);
    const scoped = rows.filter((r) => want.has(Number(r.productId ?? r.product_id)));
    const grouped = groupByProduct(scoped);
    const byId = new Map(grouped.map((s) => [s.productId, s]));
    const found = targets.filter((id) => byId.has(id));
    const { missing, noOnSale } = summarizeSpuQuery({
      requested: targets, found, seen: scoped.map((r) => Number(r.productId ?? r.product_id)),
    });

    if (!found.length) {
      showError([
        '这批 SPU 一个都没查到在售 SKC。',
        missing.length ? `接口查不到：${missing.join(' ')}` : '',
        noOnSale.length ? `已无在售 SKC（应该已经下架过）：${noOnSale.join(' ')}` : '',
        '请确认 SPU 没打错、且当前标签页就是这些商品所在的店。',
      ].filter(Boolean).join('\n'));
      $('spuInfo').textContent = '';
      return;
    }

    allSpus = found.map((id) => byId.get(id));
    // 按 SPU 查的时候先清掉列表筛选，否则刚查到的商品会被上一次的关键词/价格筛没
    for (const id of ['kw', 'pmax', 'smax']) $(id).value = '';
    $('cat').value = '';
    checked.clear();
    for (const s of allSpus) checked.add(s.productId);   // 按 SPU 点名的默认全勾，想留再取消
    renderCategoryOptions();
    applyFilter();

    const skcTotal = allSpus.reduce((a, s) => a + s.onSaleSkcIds.length, 0);
    $('spuInfo').textContent = `命中 ${allSpus.length} 个 SPU / ${skcTotal} 个在售 SKC，已全部勾选`
      + (allSpus.length > REAL_MAX ? `（超单次上限 ${REAL_MAX}，请分批下架）` : '');

    const notes = [];
    if (missing.length) notes.push(`接口查不到 ${missing.length} 个 SPU：${missing.join(' ')}（检查 id 或确认是本店）`);
    if (noOnSale.length) notes.push(`${noOnSale.length} 个 SPU 已无在售 SKC（已下架过）：${noOnSale.join(' ')}`);
    if (invalid.length) notes.push(`${invalid.length} 段粘贴内容不是 SPU，已跳过：${invalid.join(' ')}`);
    if (dropped > 0) notes.push(`超过单批 ${SPU_QUERY_MAX} 个，后 ${dropped} 个未查询，请分批粘贴`);
    if (notes.length) showLines(notes);
  } catch (e) {
    $('spuInfo').textContent = '';
    showError(`按 SPU 查询失败：${e.message}`);
  } finally {
    btn.disabled = false;
  }
}

/* ── 渲染 ──────────────────────────────────────────────────────────────── */

function applyFilter() {
  viewSpus = filterSpus(allSpus, {
    keyword: $('kw').value,
    category: $('cat').value,
    priceMax: $('pmax').value,
    salesMax: $('smax').value,
  });
  // 勾选集合只保留仍在视图里的，避免「筛掉了但还算勾选」
  for (const id of [...checked]) if (!viewSpus.some((s) => s.productId === id)) checked.delete(id);
  renderRows();
}

/** 类目下拉：选项来自**本次加载到的** SPU（接口不支持按类目筛选，只能客户端筛） */
function renderCategoryOptions() {
  const sel = $('cat');
  const cur = sel.value;
  sel.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = `全部类目（${allSpus.length}）`;
  sel.appendChild(all);
  for (const c of distinctCategories(allSpus)) {
    const o = document.createElement('option');
    o.value = c;
    o.textContent = c;
    sel.appendChild(o);
  }
  // 尽量保留用户之前选的那项（重新加载后该类目可能没了）
  if (cur && distinctCategories(allSpus).includes(cur)) sel.value = cur;
}

function renderRows() {
  const tb = $('rows');
  tb.textContent = '';
  for (const s of viewSpus) {
    const tr = document.createElement('tr');
    const tdCk = document.createElement('td');
    const ck = document.createElement('input');
    ck.type = 'checkbox';
    ck.checked = checked.has(s.productId);
    ck.addEventListener('change', () => {
      if (ck.checked) checked.add(s.productId); else checked.delete(s.productId);
      syncSelCount();
    });
    tdCk.appendChild(ck);
    const tdName = document.createElement('td');
    tdName.textContent = `${s.productId}｜${s.name}`;
    tdName.title = s.name;
    const tdSales = document.createElement('td');
    tdSales.className = 'num';
    tdSales.textContent = String(s.salesTotal);
    const tdCat = document.createElement('td');
    tdCat.textContent = s.category || '-';
    tdCat.title = s.categoryPath || s.category || '';
    const tdPrice = document.createElement('td');
    tdPrice.className = 'num';
    // 区间显示：已作废规格的价格已按 product-db#validPriceRangeOf 的口径剔掉
    tdPrice.textContent = s.priceMin == null ? '-'
      : (s.priceMax != null && s.priceMax !== s.priceMin
        ? `¥${(s.priceMin / 100).toFixed(2)}~${(s.priceMax / 100).toFixed(2)}`
        : `¥${(s.priceMin / 100).toFixed(2)}`);
    const tdSku = document.createElement('td');
    tdSku.className = 'num';
    tdSku.textContent = String(s.onSaleSkcIds.length);
    tr.append(tdCk, tdName, tdCat, tdSales, tdPrice, tdSku);
    tb.appendChild(tr);
  }
  $('totalCount').textContent = String(viewSpus.length);
  syncSelCount();
}

function syncSelCount() { $('selCount').textContent = String(checked.size); }

function selectedSpus() { return viewSpus.filter((s) => checked.has(s.productId)); }

function showError(msg) {
  const d = document.createElement('div');
  d.className = 'err';
  d.textContent = msg;
  $('out').textContent = '';
  $('out').appendChild(d);
}

function showLines(lines) {
  const pre = document.createElement('div');
  pre.className = 'muted';
  pre.style.whiteSpace = 'pre-wrap';
  pre.textContent = lines.join('\n');
  $('out').textContent = '';
  $('out').appendChild(pre);
}

/* ── 演练 / 真下架 ─────────────────────────────────────────────────────── */

function currentOpts() {
  return { offSaleType: Number($('offType').value), reason: $('reason').value };
}

async function dryRun() {
  const sel = selectedSpus();
  if (!sel.length) return showError('还没勾选任何商品');
  const { offSaleType, reason } = currentOpts();
  const maxGate = sel.length > REAL_MAX
    ? [`⚠ 勾了 ${sel.length} 个，超单次上限 ${REAL_MAX} —— 真下架会被拦，请分批（按 SPU 查时把清单拆成 ≤${REAL_MAX} 个一段）`]
    : [];
  const lines = [`演练：将下架 ${sel.length} 个 SPU / 共 ${sel.reduce((a, s) => a + s.onSaleSkcIds.length, 0)} 个在售 SKC`,
    `原因：${reasonLabel(offSaleType)}｜${reason}`, ...maxGate, '── 逐条报文预览（不会发送）──'];
  for (const s of sel) {
    const payload = buildOfflinePayload({ productId: s.productId, skcIds: s.onSaleSkcIds, offSaleType, reason });
    lines.push(dryRunPreview(s, { offSaleType, reason }));
    lines.push(`    POST /visage-agent-seller/product/skc/batch/change/sale/status`);
    lines.push(`    ${JSON.stringify(payload).slice(0, 300)}${JSON.stringify(payload).length > 300 ? '…' : ''}`);
  }
  lines.push('', '（演练结束：未调用下架接口。要真下架请点「真下架」）');
  showLines(lines);
}

async function realRun() {
  const sel = selectedSpus();
  const { offSaleType, reason } = currentOpts();
  const gate = guardRealRun({ selected: sel, offSaleType });
  if (!gate.ok) return showError(`已拦截：${gate.reason}`);

  const btn = $('real');
  btn.disabled = true;
  const lines = [];
  const itemDelay = normalizeItemDelay($('itemDelay').value);
  let strikes = 0;
  let throttleItems = 0;     // 连续多少个 SPU 全是限流失败
  let aborted = false;
  const backoff = async (why) => {
    strikes += 1;
    const wait = throttleWaitMs(strikes);
    lines.push(`… ${why}，等 ${wait / 1000}s（连续第 ${strikes} 次）`);
    showLines(lines);
    await sleep(wait);
    if (strikes >= THROTTLE_STRIKE_LIMIT) {
      lines.push('… 限流严重，暂停 60s 后继续');
      showLines(lines);
      await sleep(THROTTLE_PAUSE_MS);
      strikes = 0;
    }
  };
  try {
    const batches = chunkSpus(sel, BATCH_SIZE);
    lines.push(`真下架开始：${sel.length} 个 SPU，分 ${batches.length} 批，项间隔 ${itemDelay}ms，批间隔 ${BATCH_GAP_MS}ms`);
    let done = 0;
    let okCount = 0;
    let failCount = 0;
    outer:
    for (const [bi, batch] of batches.entries()) {
      for (const s of batch) {
        const payload = buildOfflinePayload({ productId: s.productId, skcIds: s.onSaleSkcIds, offSaleType, reason });
        // 限流时重试同一个 SPU：它确实还没下架成功，不能当成失败跳过去
        let settled = null;
        let throttled = false;
        for (let attempt = 1; attempt <= THROTTLE_MAX_ATTEMPTS && !settled; attempt++) {
          const r = await inPage(fetchInPage, [
            '/visage-agent-seller/product/skc/batch/change/sale/status',
            payload,
          ]);
          if (isThrottleResponse(r)) {
            throttled = true;
            if (attempt < THROTTLE_MAX_ATTEMPTS) {
              await backoff(`[${done + 1}/${sel.length}] ${s.productId} 触发限流`);
              continue;
            }
            settled = { ok: false, msg: `限流重试 ${THROTTLE_MAX_ATTEMPTS} 次仍失败：HTTP ${r.status} ${r.json?.error_msg ?? r.text}` };
            break;
          }
          strikes = 0;   // 这一项通了，连续限流计数清零
          throttled = false;
          done += 1;
          if (r.status !== 200 || !r.json?.success) {
            settled = { ok: false, msg: `请求失败：HTTP ${r.status} ${r.json?.error_msg ?? r.text}` };
            break;
          }
          const { results, allOk } = judgeOfflineResult(payload.mmsOffSaleProductReqList, r.json?.result?.mmsOffSaleProductSkcRespList);
          if (allOk) {
            settled = { ok: true, msg: `${results.length} 个 SKC 全部下架` };
          } else {
            const bad = results.filter((x) => !x.ok).map((x) => `SKC ${x.productSkcId}: ${x.message || '无说明'}`).join('；');
            settled = { ok: false, partial: true, msg: `部分失败 ${bad}` };
          }
          break;
        }
        if (!settled) settled = { ok: false, msg: '未知原因未完成' };
        if (settled.ok) { okCount += 1; throttleItems = 0; }
        else {
          failCount += 1;
          if (throttled) throttleItems += 1; else throttleItems = 0;
        }
        lines.push(`${settled.ok ? '✅' : (settled.partial ? '⚠️ ' : '❌')} [${done}/${sel.length}] SPU ${s.productId} ${s.name}｜${settled.msg}`);
        showLines(lines);
        // 持续限流：中止而不是把剩下几十个全烧成失败
        if (throttleItems >= THROTTLE_ABORT_AFTER_ITEMS) {
          const left = sel.length - done;
          lines.push('', `已中止：连续 ${throttleItems} 个 SPU 都被限流，封锁窗口明显比退避时间长。`,
            `已完成 ${done}/${sel.length}（成功 ${okCount}，失败 ${failCount}），还剩 ${left} 个没处理。`,
            `等几分钟（或把「项间隔」调大，比如 5000ms）后再点一次「真下架」接着跑。`);
          showLines(lines);
          aborted = true;
          break outer;
        }
        await sleep(itemDelay);
      }
      if (aborted) break;
      lines.push(`── 第 ${bi + 1}/${batches.length} 批完成，等 ${BATCH_GAP_MS}ms ──`);
      showLines(lines);
      if (bi < batches.length - 1) await sleep(BATCH_GAP_MS);
    }
    lines.push('', `汇总：成功 ${okCount} 个 SPU，失败 ${failCount} 个 SPU。`);
    lines.push('请回卖家后台商品列表核对一遍。已下架的 SPU 不在「在售」档里了 —— 点「加载在售商品」可刷新列表。');
    showLines(lines);
    // 清掉勾选：下一次真下架必须重新确认要下哪些
    checked.clear();
    syncSelCount();
  } catch (e) {
    lines.push('', `中断：${e.message}`);
    showLines(lines);
  } finally {
    btn.disabled = false;
  }
}

/* ── 初始化 ────────────────────────────────────────────────────────────── */

function initReasons() {
  const sel = $('offType');
  for (const r of OFF_SALE_REASONS) {
    const o = document.createElement('option');
    o.value = String(r.value);
    o.textContent = r.label;
    sel.appendChild(o);
  }
}

$('load').addEventListener('click', loadProducts);
$('querySpu').addEventListener('click', queryBySpu);
$('scrapeSpu').addEventListener('click', scrapePageSpus);
$('spuInput').addEventListener('keydown', (e) => {
  // Ctrl/Cmd+Enter 直接查：粘一大段清单后不用再去找鼠标
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); queryBySpu(); }
});
$('dry').addEventListener('click', dryRun);
$('real').addEventListener('click', realRun);
$('selAll').addEventListener('click', () => { for (const s of viewSpus) checked.add(s.productId); renderRows(); });
$('selNone').addEventListener('click', () => { checked.clear(); renderRows(); });
for (const id of ['kw', 'cat', 'pmax', 'smax']) $(id).addEventListener('input', applyFilter);

$('relistWarn').textContent = `⚠ ${RELIST_WARNING} 单次最多 ${REAL_MAX} 个 SPU，超了请分批。`;
$('spuInput').title = `粘 SPU 清单：空格 / 换行 / 逗号分隔都认（Ctrl+Enter 直接查）。单批最多 ${SPU_QUERY_MAX} 个。`;
$('loadLimit').value = String(DEFAULT_LOAD_LIMIT);
$('loadLimit').title = `一次最多加载多少个在售 SPU（1~${LOAD_LIMIT_MAX}，默认 ${DEFAULT_LOAD_LIMIT}）。在售常近万，不必全拉。`;
$('itemDelay').value = String(ITEM_DELAY_MS);
$('itemDelay').title = `每下架一个 SPU 等多久（默认 ${ITEM_DELAY_MS}ms）。下架接口突发限额比通用任务紧 —— 实测 1.5s/项连发 11 个就被 40002 打死；被限流就调大，比如 5000。`;
initReasons();
checkEnv();
