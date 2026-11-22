/**
 * background.js —— MV3 service worker（module）。
 *
 * 职责：
 *   ① 收内容脚本的 {action:'collectItems', data:[...]} → **先直连**本机后端
 *      POST http://127.0.0.1:8787/api/collect/import-raw（令牌经 /api/handshake 现取，存
 *      chrome.storage.local，带 TTL）。直连成功即在**发起采集的 Temu 标签**上就地 toast，
 *      零跳转、零抢焦点、不依赖采集箱页面是否打开。
 *   ② 直连失败（后端未起 / 网络错 / 401 两次仍拒）才**回退**到页面投递路径：
 *      写 chrome.storage.local['pendingCollect'] 并投递给“已打开的采集箱标签”
 *      （tabs.sendMessage → 零跳转）；仅当没有已打开的采集箱标签、或投递被拒时，才以 active:false
 *      的后台标签新建采集页（不激活、不切换窗口 —— 唯一允许的“开页”场景）。
 *   ③ 收 content-localhost.js 的 {type:'collectResult'} → 转回发起采集的 Temu 标签，
 *      让用户**在原商品页**看到真实结果。
 *   ④ popup 的 {action:'openCollectBox'} → 确保采集箱页已打开（已开则复用，未开则后台新建）。
 *   ⑤ 旧的 {action:'stashCollect'} 作为兼容别名，走同一条 handleCollectItems 逻辑。
 *
 * 为什么现在能直连而以前不能：以前后端 ALLOWED_ORIGINS 只放行 5173/4173，扩展的
 *   Origin（chrome-extension://<ID>）会被 403。现在扩展用固定 ID（manifest 的 `key`），
 *   后端把 **这一个精确来源** 加进白名单 —— 不放宽通配、不删原 4 个 localhost origin、
 *   不给写路由加免鉴权旁路（import-raw 仍校验 X-API-Token）。
 *   ⚠️ 令牌必须在这层（service worker）fetch：content script 发出的请求 Origin 是页面的
 *   （https://...temu.com），不是扩展的；只有 SW 的请求才带 chrome-extension://<ID>。
 *
 * ⚠️ 用户体验硬约束（用户实测缺陷：点采集会跳转/抢焦点）：本文件**绝不**调用任何改变焦点或
 *   可见性的 API —— 不激活式新建标签、不更新标签、不更新窗口、不调用页面开窗 API。
 *   唯一的“开页”是回退路径里没有采集箱标签时新建一个后台标签（active:false，不置前）。
 *
 * ⚠️ 用户体验硬约束之二（用户实测缺陷：toast 停在「正在采集…」**永不返回**）：
 *   **任何消息分支都必须回应 `sendResponse`**。只用 `return true` 是不够的 —— 若异步分支
 *   内部某一跳悬挂（fetch 不返回 / 通道断开），Chrome 的响应通道就永远开着，content 侧
 *   `await sendMessage()` 永久挂住。本文件三层加固：
 *     1) 直连 fetch 全部走 `fetchWithTimeout`（AbortController，15s）→ 超时时抛 AbortError 被捕获转结构化错误；
 *     2) 每个异步监听分支挂 `makeResponder`，自带 **25s 兜底定时器**，到时必 `sendResponse({ok:false,error:'background 超时'})`；
 *     3) 监听器整体 try/catch，异常也必须 `sendResponse`。结果回送失败只重试 1 次，不做长连接。
 *   并逐步 `console.log('[collect-assistant] ...')`：让用户只看 SW 控制台就能定位卡在哪一跳。
 */

export const API_BASE = 'http://127.0.0.1:8787';
export const HANDSHAKE_URL = API_BASE + '/api/handshake';
export const IMPORT_RAW_URL = API_BASE + '/api/collect/import-raw';
/** 存在性预检（先判后采）：GET /api/collect/goods/<goodsId>/exists（只读；命中即跳过采集）。 */
export const goodsExistsUrl = (goodsId) => API_BASE + '/api/collect/goods/' + encodeURIComponent(String(goodsId)) + '/exists';

export const COLLECT_ORIGIN = 'http://localhost:5173';
export const COLLECT_PATHS = [COLLECT_ORIGIN + '/*', 'http://127.0.0.1:5173/*'];
export const COLLECT_URL = COLLECT_ORIGIN + '/collect?autocollect=1';
export const KEY_PENDING = 'pendingCollect';
export const KEY_LAST = 'lastCollectResult';
export const KEY_ORIGIN_TAB = 'collectOriginTabId';
export const KEY_TOKEN = 'accessToken';
/** 令牌 TTL：handshake 换来的令牌有缓存有效期，过期就重取（后端本身不校验时效，但重取更安全） */
export const TOKEN_TTL_MS = 10 * 60 * 1000;
/** 直连 fetch（handshake + import-raw）的单次硬超时：15s。超时抛 AbortError，被捕获转结构化错误。 */
export const FETCH_TIMEOUT_MS = 15000;
/** 异步监听分支的兜底回应：25s。到时必 sendResponse({ok:false,error:'background 超时'})，绝不让通道永久挂着。 */
export const BG_FALLBACK_MS = 25000;

/** 内存缓存（SW 存活期内复用；SW 被回收后靠 chrome.storage.local 恢复） */
let tokenCache = { token: '', at: 0 };

/** 统一错误文本：保证不静默、不出现 [object Object]。 */
export function errText(e) {
  if (!e) return '未知错误';
  if (typeof e === 'string') return e;
  return String(e.message || e.name || e);
}

/** 生成一次采集的唯一标识：直连结果与页面回送结果都用它去重，避免同一个采集弹两次 toast。 */
export function makeNonce() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/**
 * 带超时的 fetch（AbortController）。超时 → fetch 抛 AbortError（name='AbortError'），由调用方捕获。
 * 浏览器里 AbortController 恒存在；Node ≥15 亦有。定时器 clearTimeout 兜底，避免悬挂。
 */
export async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => { if (controller) controller.abort(); }, timeoutMs);
  try {
    const opts = Object.assign({}, options);
    if (controller && !opts.signal) opts.signal = controller.signal;
    return await fetch(url, opts);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 纯函数（无副作用、不碰任何 chrome API）：给定 chrome.tabs.query({url:COLLECT_PATHS}) 的结果，
 * 决定唯一投递动作。抽出来是为了能用桩验证「找到 → 零 create/update；没找到 → 仅一次后台新建」。
 *   - 找到已打开的采集箱标签 → { kind:'deliver', tabId }
 *   - 没找到                 → { kind:'create', url, active:false }
 */
export function planDelivery(collectTabs) {
  const tab = Array.isArray(collectTabs) ? collectTabs[0] : null;
  if (tab && tab.id != null) return { kind: 'deliver', tabId: tab.id };
  return { kind: 'create', url: COLLECT_URL, active: false };
}

/** 清掉内存 + storage 里的令牌（401/403 后强制重取一次用）。 */
export async function clearToken() {
  tokenCache = { token: '', at: 0 };
  try {
    await chrome.storage.local.remove(KEY_TOKEN);
  } catch { /* storage 不可用时忽略：内存已清，下次仍会重取 */ }
}

/**
 * 取访问令牌。优先用未过期的缓存（内存 → storage），否则在 **service worker 里** fetch
 * GET /api/handshake（带 15s 超时）。SW 的请求带 Origin: chrome-extension://<扩展ID>；
 * 只有后端白名单里有该来源才会返回令牌。取到后写 chrome.storage.local['accessToken']（含取用时间）。
 * @returns {Promise<string>} 令牌
 */
export async function ensureToken() {
  const now = Date.now();
  if (tokenCache.token && now - tokenCache.at < TOKEN_TTL_MS) return tokenCache.token;
  try {
    const stored = await chrome.storage.local.get([KEY_TOKEN]);
    const s = stored && stored[KEY_TOKEN];
    if (s && typeof s.token === 'string' && s.token && now - Number(s.at || 0) < TOKEN_TTL_MS) {
      tokenCache = { token: s.token, at: Number(s.at) };
      return tokenCache.token;
    }
  } catch { /* storage 读失败 → 直接走 handshake 重取 */ }

  console.log('[collect-assistant] handshake start url=' + HANDSHAKE_URL);
  const res = await fetchWithTimeout(HANDSHAKE_URL, { method: 'GET' });
  if (!res.ok) throw new Error('handshake HTTP ' + res.status);
  const data = await res.json().catch(() => ({}));
  if (!data || typeof data.token !== 'string' || !data.token) throw new Error('handshake 未返回令牌');
  tokenCache = { token: data.token, at: Date.now() };
  try {
    await chrome.storage.local.set({ [KEY_TOKEN]: tokenCache });
  } catch { /* 写失败不致命：内存缓存已生效 */ }
  console.log('[collect-assistant] handshake ok（令牌已缓存）');
  return tokenCache.token;
}

/**
 * 直连：POST /api/collect/import-raw（带 15s AbortController 超时）。
 * @param {object[]} items 每项 {goodsId, store|rawStore, readFrom, waitedMs, url, ...}
 * @param {{retryOn401?:boolean, timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, count:number, error:string, retriable?:boolean, status?:number, timedOut?:boolean}>}
 *   retriable=true 表示“值得回退到页面投递”（后端没起 / 网络错 / 401、403 重取令牌后仍拒）；
 *   业务 4xx（400/413 等）retriable=false —— 它们回退到页面也是同样的错，直接报给用户。
 */
export async function deliverCollectDirect(items, opts = {}) {
  const retryOn401 = opts.retryOn401 !== false;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FETCH_TIMEOUT_MS;
  let token;
  try {
    token = await ensureToken();
  } catch (e) {
    // handshake 都拿不到（后端未起 / 来源被拒 / 超时）→ 值得回退
    const err = 'handshake 失败：' + errText(e);
    console.warn('[collect-assistant] direct error=' + err);
    return { ok: false, count: 0, error: err, retriable: true, status: 0 };
  }
  console.log('[collect-assistant] direct start url=' + IMPORT_RAW_URL + ' items=' + (Array.isArray(items) ? items.length : 0));
  let res;
  try {
    res = await fetchWithTimeout(IMPORT_RAW_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Token': token },
      body: JSON.stringify({ items }),
    }, timeoutMs);
  } catch (e) {
    // 网络层失败（后端未起 / 连接被拒 / **超时被 abort**）→ 值得回退
    const name = (e && e.name) || 'Error';
    const message = (e && e.message) || String(e);
    const timedOut = name === 'AbortError' || /abort/i.test(message);
    const err = '网络错误：' + name + ' ' + message + (timedOut ? '（直连超时 ' + timeoutMs + 'ms）' : '');
    console.warn('[collect-assistant] direct error=' + err);
    return { ok: false, count: 0, error: err, retriable: true, status: 0, timedOut };
  }
  console.log('[collect-assistant] direct resp status=' + res.status);

  if (res.status === 401 || res.status === 403) {
    if (retryOn401) {
      console.warn('[collect-assistant] direct resp 401/403 → 清令牌重取一次');
      await clearToken();
      return deliverCollectDirect(items, { retryOn401: false, timeoutMs });
    }
    // 清令牌重取一次仍被拒 → 值得回退（也许页面路径的令牌来源不同）
    const err = '令牌被拒（HTTP ' + res.status + '）';
    console.warn('[collect-assistant] direct error=' + err);
    return { ok: false, count: 0, error: err, retriable: true, status: res.status };
  }

  const data = await res.json().catch(() => ({}));
  console.log('[collect-assistant] direct resp body=' + JSON.stringify(data || {}).slice(0, 200));
  if (!res.ok) {
    const msg = (data && data.error) || ('HTTP ' + res.status);
    console.warn('[collect-assistant] direct 业务失败 status=' + res.status + ' error=' + msg);
    return { ok: false, count: 0, error: msg, retriable: false, status: res.status };
  }
  // 幂等跳过（200 {ok:true,skipped:true,reason:'already_exists'}）：HTTP 层是**成功**（200，非 4xx），
  // 但**呈现层按失败态**（红 error、不自动消失、带商品标识）—— 竞品口径，用户 2026-11-22 要求对齐。
  // 后端 import-raw 的早退即此形状（兼底并发竞态：预检说不存在但写入时已被别的入口写入）。
  // 返回体带 goodsId/product_title，供 content.js 的 dupCollectedMsg 组文案。
  if (data && data.skipped === true) {
    console.log('[collect-assistant] direct skipped reason=' + (data.reason || 'already_exists'));
    // 竞品对齐：重复项以失败态回到发起页（红色 error、不自动消失、带商品标识），
    // 故这里要把商品身份带回去 —— 后端早退体回 product_title/goodsId，缺则用请求项的。
    const first = list[0] || {};
    return {
      ok: true, count: 0, skipped: true, reason: data.reason || 'already_exists', error: '', status: res.status,
      goodsId: String(data.goodsId != null ? data.goodsId : (first.goodsId != null ? first.goodsId : '')),
      product_title: String(data.product_title || first.title || ''),
    };
  }
  const count = Number(data && (data.inserted || 0) + (data.updated || 0)) || Number(data && data.received) || items.length;
  console.log('[collect-assistant] direct ok count=' + count);
  return { ok: true, count, error: '', status: res.status };
}

/**
 * 存在性预检（先判后采）：GET /api/collect/goods/<goodsId>/exists。
 *
 * 为什么在 content 侧点击时就调：命中即在**页面提取之前**跳过采集 —— 不注入 inject.js、
 *   不执行提取、不发 collectItems，省掉一次无意义的页面请求与平台请求。
 * 令牌：与直连同源 —— 在 **service worker** 里经 ensureToken 现取（页面脚本不接触令牌）。
 * 失败不得静默：后端不可达 / 401（重取一次仍拒）/ 超时一律回 {ok:false, error}，
 *   由内容脚本降级为「照常采集」并标注「预检失败，已直接采集」（绝不用预检故障阻断采集）。
 * @param {string} goodsId
 * @param {{retryOn401?:boolean, timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, exists?:boolean, error?:string}>}
 */
export async function checkGoodsExists(goodsId, opts = {}) {
  const retryOn401 = opts.retryOn401 !== false;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FETCH_TIMEOUT_MS;
  const gid = goodsId == null ? '' : String(goodsId);
  if (!gid) return { ok: false, error: '缺少 goodsId' };
  let token;
  try {
    token = await ensureToken();
  } catch (e) {
    return { ok: false, error: 'handshake 失败：' + errText(e) };
  }
  let res;
  try {
    res = await fetchWithTimeout(goodsExistsUrl(gid), { method: 'GET', headers: { 'X-API-Token': token } }, timeoutMs);
  } catch (e) {
    const name = (e && e.name) || 'Error';
    return { ok: false, error: '网络错误：' + name + ' ' + ((e && e.message) || String(e)) };
  }
  if (res.status === 401 || res.status === 403) {
    if (retryOn401) {
      await clearToken();
      return checkGoodsExists(gid, { retryOn401: false, timeoutMs });
    }
    return { ok: false, error: '令牌被拒（HTTP ' + res.status + '）' };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: (data && data.error) || ('HTTP ' + res.status) };
  return { ok: true, exists: !!(data && data.exists) };
}

/**
 * 按 planDelivery 的结果执行投递。**绝不**调用任何改变焦点/可见性的 API。
 * 返回实际走的 plan，便于调用方/桩测试断言路径。
 * 投递被拒（接收端不存在 / 扩展刚重载）→ 捕获后回退到后台新建采集页（active:false），
 * **不阻塞主流程、不静默**（payload 早已落 storage，新建页会经 content-localhost.js 兜底投递）。
 * @param {object|null} message 要投递给采集箱页的消息；为 null 时只保证采集页已打开。
 */
export async function dispatchToCollectBox(message) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: COLLECT_PATHS });
  } catch (e) {
    console.warn('[collect-assistant] tabs.query 失败（退化为后台新建）：' + errText(e));
    tabs = []; // query 失败时退化为“后台新建”，仍然不抢焦点
  }
  let plan = planDelivery(tabs);
  let attemptedDeliver = false;
  if (plan.kind === 'deliver') {
    if (!message) return plan;
    attemptedDeliver = true;
    try {
      await chrome.tabs.sendMessage(plan.tabId, message);
      console.log('[collect-assistant] deliver to tab=' + plan.tabId + ' ok（零跳转）');
      return plan;
    } catch (e) {
      // 直达失败（如内容脚本尚未注入 / 标签已失效）→ 不静默，回退到后台新建采集页
      console.warn('[collect-assistant] deliver to tab=' + plan.tabId + ' 失败：' + errText(e) + ' → 回退后台新建采集页');
      plan = planDelivery([]); // → { kind:'create', url: COLLECT_URL, active:false }
    }
  }
  // 唯一允许的开页场景：后台标签，不激活、不切窗口
  try {
    await chrome.tabs.create({ url: plan.url, active: false });
    console.log('[collect-assistant] create background collect tab（active:false）');
    return { kind: 'create', url: plan.url, active: false, fellBack: attemptedDeliver };
  } catch (e) {
    console.warn('[collect-assistant] tabs.create 失败：' + errText(e));
    return { kind: 'deliver-pending', error: errText(e) };
  }
}

/**
 * 把结果转回发起采集的 Temu 标签（供 content.js 展示）。
 * **失败只重试 1 次，不阻塞主流程**（无接收端时忽略即可），并 console.warn 记录。
 */
export async function relayResultToOriginTab(result) {
  let originTabId = null;
  try {
    const data = await chrome.storage.local.get([KEY_ORIGIN_TAB]);
    originTabId = data && data[KEY_ORIGIN_TAB];
  } catch (e) {
    console.warn('[collect-assistant] relay result ok=false error=' + errText(e));
    return { ok: false, error: '读取发起标签失败：' + errText(e) };
  }
  if (originTabId == null) {
    console.warn('[collect-assistant] relay result ok=false error=没有记录发起采集的标签');
    return { ok: false, error: '没有记录发起采集的标签' };
  }
  const msg = Object.assign({ type: 'collectResult' }, result);
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) { // 初次 + 重试 1 次
    try {
      await chrome.tabs.sendMessage(originTabId, msg);
      console.log('[collect-assistant] relay result ok=true count=' + (Number(result && result.count) || 0) + ' attempts=' + attempt);
      return { ok: true, attempts: attempt };
    } catch (e) {
      lastErr = e;
      console.warn('[collect-assistant] relay to tab=' + originTabId + ' 第 ' + attempt + ' 次失败（不阻塞主流程）：' + errText(e));
    }
  }
  console.warn('[collect-assistant] relay result ok=false count=' + (Number(result && result.count) || 0) + ' error=' + errText(lastErr));
  return { ok: false, error: errText(lastErr) };
}

/** 只保留 popup 需要的最近一次结果摘要（不含大数据）。 */
function lastFromRecord(record, mode) {
  return {
    goodsId: String(record.goodsId),
    url: record.url || '',
    readFrom: record.readFrom || '',
    waitedMs: record.waitedMs,
    stashedAt: record.stashedAt,
    mode: mode || '',
  };
}

/**
 * 采集主流程：先直连，失败（后端未起/网络错/401 两次）才回退到页面投递。
 * **不得因为直连失败就丢数据或静默** —— 回退路径与直连各自的成功/失败都会回到发起标签。
 * @param {object[]} items
 * @param {object} sender chrome.runtime.onMessage 的 sender
 * @returns {Promise<object>} 供 sendResponse 的 {ok, mode, count?, error?, delivered?}
 */
export async function handleCollectItems(items, sender) {
  const list = Array.isArray(items) ? items.filter((it) => it && it.goodsId != null) : [];
  if (!list.length) return { ok: false, error: '缺少 goodsId' };

  const nonce = makeNonce();
  const originTabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
  const record = Object.assign({}, list[0], { stashedAt: Date.now(), nonce });
  console.log('[collect-assistant] collect start goodsId=' + record.goodsId + ' originTab=' + originTabId + ' nonce=' + nonce);
  if (originTabId != null) {
    try { await chrome.storage.local.set({ [KEY_ORIGIN_TAB]: originTabId }); } catch { /* 忽略 */ }
  }

  // ── 主路径：直连（完全不涉及任何页面/标签）────────────────
  const direct = await deliverCollectDirect(list);
  if (direct.ok) {
    try { await chrome.storage.local.set({ [KEY_LAST]: lastFromRecord(record, 'direct') }); } catch { /* 忽略 */ }
    // 幂等跳过（已在采集箱）也必须原样回到发起标签。
    // ⚠ 呈现口径：竞品把重复项当**失败**（红 error、不自动消失、带商品标识），
    //   用户 2026-11-22 要求对齐，故 goodsId/product_title 必须随结果回传（见 content.js 的 dupCollectedMsg）。
    const result = direct.skipped
      ? { ok: true, skipped: true, reason: direct.reason || 'already_exists', count: 0, mode: 'direct', nonce, goodsId: direct.goodsId || '', product_title: direct.product_title || '' }
      : { ok: true, count: direct.count, mode: 'direct', nonce };
    await relayResultToOriginTab(result);
    return { ok: true, mode: 'direct', count: direct.count, skipped: !!direct.skipped, reason: direct.reason || '', nonce };
  }

  // 业务错误（400/413…）：回退到页面也是同样的错 → 直接报，不折腾用户
  if (!direct.retriable) {
    console.warn('[collect-assistant] 业务失败不回退：' + direct.error);
    const result = { ok: false, error: direct.error, mode: 'direct', nonce };
    await relayResultToOriginTab(result);
    return { ok: false, mode: 'direct', error: direct.error, nonce };
  }

  // ── 回退路径：页面投递（数据先落 storage，绝不丢）────────
  console.log('[collect-assistant] fallback to page（directError=' + direct.error + '）');
  try {
    await chrome.storage.local.set({ [KEY_PENDING]: record, [KEY_LAST]: lastFromRecord(record, 'page') });
  } catch { /* storage 失败不致命：deliverCollect 消息仍会带 payload */ }

  let plan;
  try {
    plan = await dispatchToCollectBox({ type: 'deliverCollect', payload: record });
  } catch (e) {
    const result = { ok: false, error: '回退投递失败：' + errText(e), mode: 'page', nonce };
    await relayResultToOriginTab(result);
    return { ok: false, mode: 'page', error: result.error, nonce };
  }

  // 回退已投递（直达 / 后台新建 / 投递被拒后新建）：最终结果由采集页 POST 后经 collectResult 回送
  return { ok: true, mode: 'page', delivered: plan.kind === 'deliver' || plan.kind === 'create', directError: direct.error, nonce };
}

/**
 * 异步监听分支的“必调 sendResponse”兜底：
 *   - 正常 done(payload) → 立即回应；
 *   - 25s 内没有任何回应 → 强制 sendResponse({ok:false,error:'background 超时'})，**通道绝不永久挂着**；
 *   - 双调保护：只回应一次（Chrome 二次 sendResponse 会报错）。
 * @returns {(payload:object)=>void} done
 */
export function makeResponder(sendResponse, anchor, timeoutMs = BG_FALLBACK_MS) {
  let sent = false;
  let timer = null;
  const finish = (payload) => {
    if (sent) return;
    sent = true;
    if (timer) { clearTimeout(timer); timer = null; }
    try {
      sendResponse(payload);
    } catch (e) {
      console.warn('[collect-assistant] sendResponse 抛错（' + anchor + '）：' + errText(e));
    }
  };
  timer = setTimeout(() => {
    console.warn('[collect-assistant] background 兜底超时 ' + timeoutMs + 'ms（' + anchor + '）→ 强制回应 ok:false');
    finish({ ok: false, error: 'background 超时' });
  }, timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref(); // Node 桩：不阻止进程退出
  return finish;
}

// ── 扩展启动自检：打印实际扩展 ID，与 README 里算出的固定 ID 对照（不匹配立刻可见）──
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
  console.log('[collect-assistant] extension id =', chrome.runtime.id);
  console.log('[collect-assistant] 直连目标 =', IMPORT_RAW_URL, '（失败回退本机页投递）');
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const anchor = (msg && (msg.action || msg.type)) || 'unknown';
    try {
      if (!msg || (typeof msg.action !== 'string' && typeof msg.type !== 'string')) return undefined;

      // 新主路径：内容脚本把采集数据直接交给后台（后台决定直连 or 回退页面）
      if (msg.action === 'collectItems') {
        const items = Array.isArray(msg.data) ? msg.data : [];
        if (!items.length) {
          sendResponse({ ok: false, error: '缺少 items' });
          return true;
        }
        const done = makeResponder(sendResponse, anchor);
        handleCollectItems(items, sender)
          .then(done)
          .catch((e) => done({ ok: false, error: errText(e) }));
        return true; // 异步 sendResponse + 25s 兜底
      }

      // 兼容别名（旧内容脚本）：payload 单条 → 同一条主流程
      if (msg.action === 'stashCollect') {
        const payload = msg.payload;
        if (!payload || !payload.goodsId) {
          sendResponse({ ok: false, error: '缺少 goodsId' });
          return true;
        }
        const done = makeResponder(sendResponse, anchor);
        handleCollectItems([payload], sender)
          .then(done)
          .catch((e) => done({ ok: false, error: errText(e) }));
        return true;
      }

      // 先判后采：内容脚本点击时先问「这商品在不在采集箱」。失败（后端不可达/401/超时）→
      // {ok:false,error}（**不得静默**），由内容脚本降级为「照常采集」并标注提示。
      if (msg.action === 'checkExists') {
        const goodsId = msg.goodsId != null ? String(msg.goodsId) : '';
        if (!goodsId) {
          sendResponse({ ok: false, error: '缺少 goodsId' });
          return true;
        }
        const done = makeResponder(sendResponse, anchor);
        checkGoodsExists(goodsId)
          .then((r) => done(r))
          .catch((e) => done({ ok: false, error: errText(e) }));
        return true;
      }

      if (msg.action === 'openCollectBox') {
        const done = makeResponder(sendResponse, anchor);
        dispatchToCollectBox(null)
          .then((plan) => done({ ok: true, reused: plan.kind === 'deliver' }))
          .catch((e) => done({ ok: false, error: errText(e) }));
        return true;
      }

      if (msg.type === 'collectResult') {
        const result = {
          ok: !!msg.ok,
          count: Number(msg.count) || 0,
          error: msg.error ? String(msg.error) : '',
          mode: msg.mode || 'page',
          skipped: !!msg.skipped,
          reason: msg.reason ? String(msg.reason) : '',
          nonce: msg.nonce || '',
        };
        const done = makeResponder(sendResponse, anchor);
        relayResultToOriginTab(result)
          .then((r) => done(r))
          .catch((e) => done({ ok: false, error: errText(e) }));
        return true;
      }

      return undefined;
    } catch (e) {
      // 同步异常也必须回应，绝不让通道挂着
      console.warn('[collect-assistant] listener 异常（' + anchor + '）：' + errText(e));
      try { sendResponse({ ok: false, error: 'background 异常：' + errText(e) }); } catch { /* ignore */ }
      return true;
    }
  });
}
