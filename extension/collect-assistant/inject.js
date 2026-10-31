/**
 * inject.js —— 在「页面世界（MAIN world）」执行商品详情提取。
 *
 * 为什么必须在页面世界：window.__INITIAL_PROPS__.store 是 mobx-state-tree 实例、
 *   window.rawData 是页面自己的 SSR 快照 —— 它们只存在于页面的 JS 世界；扩展的内容脚本
 *   （隔离世界）读不到。所以由隔离世界（content.js）注入本 <script>，在页面世界里取样，
 *   再用 DOM CustomEvent 把结果回传。
 *
 * ⚠️ CORS / 跨世界：回传的 detail **必须是字符串**（JSON.stringify(result)）——
 *   直接递对象会踩 structured-clone 的边缘情况（且内容脚本与页面世界不是同一 JS 堆）。
 *   这里固定 dispatchEvent(new CustomEvent('__temuCollectResult', { detail: <string> }))。
 *
 * 与 server/detail-extract.mjs 的 EXTRACT_DETAIL **同步**（语义一致，未改契约）：
 *   轮询 ≤15000ms / 每 300ms；优先 window.__INITIAL_PROPS__.store.toJSON()，
 *   window.rawData.store 兜底；返回 { ok, readFrom, waitedMs, store, rawStore, url, title }。
 *   ⚠️ 上游若修改 EXTRACT_DETAIL，本文件必须同步（本文件是浏览器侧拷贝）。
 *
 * ⚠️ rawStore 为什么要裁剪（用户实测 bug）：window.rawData.store 是**页面活对象**，可达 DOM 节点
 *   （HTMLDivElement → React __reactFiber$… → stateNode 回指）⇒ 环形引用，直接 JSON.stringify 必抛
 *   「Converting circular structure to JSON」（content.js 显示成「提取失败：…」）。`store` 走
 *   mobx-state-tree 的 toJSON() 会被剥成纯数据，rawStore 不会；而服务端 detectRateLimit 总共只读
 *   rawStore.webLayoutError.{status,errorMsg} 与 rawStore.error.{errorCode,errorMsg} ⇒ 裁到这两个
 *   子对象不可能改变 429 判据，却能去掉环形引用。emit() 另加 safeStringify 做纵深防御。
 */
(() => {
  const RESULT_EVENT = '__temuCollectResult';

  /** 与 server/detail-extract.mjs 导出的 EXTRACT_DETAIL 逐字一致（自执行 async IIFE 字符串） */
  const EXTRACT_DETAIL = `(async () => {
  const t0 = Date.now();
  const MAX_WAIT_MS = 15000;
  const STEP_MS = 300;
  function pick() {
    const ip = window.__INITIAL_PROPS__ && window.__INITIAL_PROPS__.store;
    let store = null;
    if (ip) {
      try { store = (typeof ip.toJSON === 'function') ? ip.toJSON() : ip; } catch (e) { store = null; }
    }
    const rdRaw = (window.rawData && window.rawData.store) || null;
    const rd = rdRaw ? { webLayoutError: rdRaw.webLayoutError || null, error: rdRaw.error || null } : null;
    return { store: store, rd: rd };
  }
  function filled() {
    return !!cur.store && !!cur.store.goods && Object.keys(cur.store.goods).length > 0;
  }
  let cur = pick();
  while (!filled() && Date.now() - t0 < MAX_WAIT_MS) {
    await new Promise(function (r) { setTimeout(r, STEP_MS); });
    cur = pick();
  }
  return {
    ok: true,
    readFrom: cur.store ? 'initial_props_store' : 'rawData_store',
    waitedMs: Date.now() - t0,
    store: cur.store,
    rawStore: cur.rd,
    url: String(location.href),
    title: String(document.title || '')
  };
})()`;

  /**
   * 等价内联实现（CSP 若禁 eval 时的退回路径）。
   * 语义与上面的字符串常量严格一致：同样的 pick/filled/轮询口径。
   */
  async function extractInline() {
    const t0 = Date.now();
    const MAX_WAIT_MS = 15000;
    const STEP_MS = 300;
    const pick = () => {
      const ip = window.__INITIAL_PROPS__ && window.__INITIAL_PROPS__.store;
      let store = null;
      if (ip) {
        try { store = (typeof ip.toJSON === 'function') ? ip.toJSON() : ip; } catch (e) { store = null; }
      }
      const rdRaw = (window.rawData && window.rawData.store) || null;
      const rd = rdRaw ? { webLayoutError: rdRaw.webLayoutError || null, error: rdRaw.error || null } : null;
      return { store, rd };
    };
    let cur = pick();
    const filled = () => !!cur.store && !!cur.store.goods && Object.keys(cur.store.goods).length > 0;
    while (!filled() && Date.now() - t0 < MAX_WAIT_MS) {
      await new Promise((r) => setTimeout(r, STEP_MS));
      cur = pick();
    }
    return {
      ok: true,
      readFrom: cur.store ? 'initial_props_store' : 'rawData_store',
      waitedMs: Date.now() - t0,
      store: cur.store,
      rawStore: cur.rd,
      url: String(location.href),
      title: String(document.title || ''),
    };
  }

  /** safeStringify:start **（与 server/detail-extract.mjs 的同名导出逐字同步）
   * 带 replacer 的「永不再抛」JSON 序列化：把三类非 JSON 值替换掉并**计数**，绝不静默。
   *   函数         → '[fn]'
   *   DOM 节点      → '[dom]'（typeof Node 守卫）
   *   已访问引用/环  → '[circular]'（WeakSet 去重）
   * 命中任意一项时，把替换次数写回根对象的 droppedNonJson。
   */
  function safeStringify(root) {
    const seen = new WeakSet();
    let dropped = 0;
    const json = JSON.stringify(root, function (key, value) {
      if (typeof value === 'function') { dropped++; return '[fn]'; }
      if (typeof Node !== 'undefined' && value instanceof Node) { dropped++; return '[dom]'; }
      if (value && typeof value === 'object') {
        if (seen.has(value)) { dropped++; return '[circular]'; }
        seen.add(value);
      }
      return value;
    });
    if (dropped > 0 && root && typeof root === 'object') {
      const plain = JSON.parse(json);
      plain.droppedNonJson = dropped;
      return JSON.stringify(plain);
    }
    return json;
  }
  /** safeStringify:end **/

  function emit(obj) {
    let detail;
    try {
      detail = safeStringify(obj);
    } catch (e) {
      // 极端兜底：连 safeStringify 都抛时，退回可操作的最小对象（**不带 store/rawStore**），
      // 让用户看到 "stringify failed: …" 而不是难定位的 Converting circular structure。
      const minimal = {
        ok: false,
        error: 'stringify failed: ' + (e && e.message),
        readFrom: (obj && obj.readFrom) || null,
        waitedMs: obj && obj.waitedMs,
        url: (obj && obj.url) || '',
        title: (obj && obj.title) || '',
      };
      try { detail = JSON.stringify(minimal); }
      catch (e2) { detail = '{"ok":false,"error":"stringify failed"}'; }
    }
    document.dispatchEvent(new CustomEvent(RESULT_EVENT, { detail }));
  }

  (async () => {
    let result;
    try {
      // 优先执行与上游逐字一致的字符串常量；页面 CSP 禁 eval 时抛 EvalError → 退回内联实现。
      // eslint-disable-next-line no-eval
      result = await (0, eval)(EXTRACT_DETAIL);
    } catch (e) {
      try {
        result = await extractInline();
      } catch (e2) {
        emit({ ok: false, error: String((e2 && e2.message) || e2) });
        return;
      }
    }
    emit(result);
  })();
})();
