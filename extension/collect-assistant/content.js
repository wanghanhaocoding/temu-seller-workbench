/**
 * content.js —— Temu 前台商品页的内容脚本（隔离世界）。
 *
 * 职责（只处理商品详情页）：
 *   ① 判定当前是否商品页：URL 命中 /g-(\d+)\.html/ 或 goods_id=(\d+)；
 *   ② 注入右侧浮动面板（按钮「采集到我的采集箱」）+ toast 提示；
 *   ③ 注入页面世界脚本 inject.js（chrome.runtime.getURL），并监听它用
 *      CustomEvent('__temuCollectResult') 回传的**字符串**结果；
 *   ④ 把结果交给扩展后台（chrome.runtime.sendMessage({action:'collectItems', data:[payload]})）：
 *      后台**先直连**本机后端（127.0.0.1:8787 的 import-raw，零跳转/不依赖任何页面），
 *      直连不可用时才回退到本机采集页转交。**本文件不导航、不开窗、不抢焦点**。
 *   ⑤ 监听后台回送的 {type:'collectResult'} 在**原商品页**弹出真实结果
 *      （「已采集 N 条（直连）」/「已采集 N 条（经本机页）」/「采集失败：<原因>」）。
 *   ⑥ SPA 路由变化时重新判定（进入/离开商品页要注入/清理面板）。
 *
 * ⚠️ 用户实测缺陷（本文件要根治的）：点采集后 toast 停在「正在采集…」**永不返回**。
 *   根因只可能是**某一跳的 promise 永不解决**（后台 CHROME 消息通道悬挂 / 直连 fetch 无超时 /
 *   投递端不存在）。修法：**清理#1 所有 chrome.runtime.sendMessage 都包 20s 超时**
 *   （Promise.race([sendMessage, timeout])）；超时/拒斥一律 `toast('采集失败：<原因>','error')`
 *   **并解除 loading** —— **任何分支都不允许留下永久 loading**。核心跳打
 *   `console.log('[collect-assistant] content: ...')` 便于定位卡在哪一跳。
 *
 * 机制参考（只学机制，代码自写）：竞品插件的隔离世界桥 = web_accessible_resources +
 *   注入 <script>；URL 取 id = /g-(\d+)\.html/。本扩展的令牌由后台 SW 现取，页面脚本不接触。
 */
(() => {
  'use strict';

  const PANEL_ID = '__temu_collect_panel';
  const STYLE_ID = '__temu_collect_style';
  const TOAST_ID = '__temu_collect_toast';
  const RESULT_EVENT = '__temuCollectResult';

  /** 内容脚本 → 后台 的单跳超时：**硬上限 20s**（任何一跳都不许永久挂住）。 */
  const REQUEST_TIMEOUT_MS = 20000;
  /** 回退页面路径「已投递成功」后，等后台 relay 真实结果的最长等待；超时提示到采集箱查看（仍解除 loading）。 */
  const RESULT_FALLBACK_MS = 30000;

  function errText(e) {
    if (!e) return '未知错误';
    if (typeof e === 'string') return e;
    return String(e.message || e.name || e);
  }

  /** 取商品 id：/g-123.html 或 ?goods_id=123 */
  function productId() {
    const href = (typeof location !== 'undefined' && location.href) || '';
    const m1 = href.match(/g-(\d+)\.html/);
    if (m1) return m1[1];
    const m2 = href.match(/[?&]goods_id=(\d+)/);
    if (m2) return m2[1];
    return null;
  }
  const isProductPage = () => !!productId();

  // ── 单跳发送：Promise.race([sendMessage, timeout])；超时/拒斥都转成结构化结果，绝不永久 pending ──
  /** 原始 sendMessage 的 Promise 化（callback 形态，兼容 lastError 语义）。 */
  function sendMessageRaw(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
          resolve(res);
        });
      } catch (e) { reject(e); }
    });
  }

  /**
   * 带超时的单跳发送。**永不 reject**：超时/拒斥都返回 {ok:false, error, timedOut}。
   * @returns {Promise<{ok:boolean, res?:any, error?:string, timedOut?:boolean}>}
   */
  function sendMessageWithTimeout(message, timeoutMs = REQUEST_TIMEOUT_MS) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Object.assign(new Error('后台响应超时（' + timeoutMs + 'ms）'), { name: 'TimeoutError' })),
        timeoutMs,
      );
    });
    return Promise.race([sendMessageRaw(message), timeout])
      .then((res) => ({ ok: true, res }))
      .catch((e) => {
        const timedOut = !!(e && e.name === 'TimeoutError');
        const error = timedOut ? ('后台响应超时（' + timeoutMs + 'ms）') : ('送入失败：' + errText(e));
        try { console.warn('[collect-assistant] content: ' + error); } catch { /* ignore */ }
        return { ok: false, error, timedOut };
      })
      .finally(() => { if (timer) clearTimeout(timer); });
  }

  // ── loading / 结果展示（**所有终态都必须 releaseCollecting**）────────────────
  let toastTimer = null;
  let pendingBtn = null;
  let pendingTimer = null;
  let lastNonce = null;

  const isCollecting = () => !!pendingBtn;

  function releaseCollecting() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    if (pendingBtn) { pendingBtn.disabled = false; pendingBtn = null; }
  }

  /**
   * 重复采集的提示文案（两条跳过路径共用，保证口径一致）。
   *
   * 竞品对齐（用户 2026-11-22 明确要求）：竞品把重复项归入 failProducts，以
   * `s(msg,'error',0)` 渲染 —— 红色 error 样式、**不自动消失**、逐条带商品标识。
   * 本函数与之对齐：goodsId 是稳定身份必带；竞品带的 product_name 在能拿到时一并带上
   * （预检路径只有 goodsId；import-raw 早退路径后端会回 title）。
   * 调用方一律以 `toast(msg,'error',0)` 呈现。
   *
   * ⚠ 有意回退既定决策：改为失败态前，本工具对「已存在」一律是**中性**提示
   *   （当次阻塞 C 回归 + UAT S4 的判据即「已在采集箱，已跳过」为中性提示）。
   *   此次按用户要求回到竞品口径，故在此留痕，避免后人误以为是无意回退又想改回去。
   * @param {?string} goodsId
   * @param {?string} [productName]
   * @returns {string}
   */
  function dupCollectedMsg(goodsId, productName) {
    const id = goodsId ? String(goodsId) : '(未知 goodsId)';
    const name = productName ? String(productName) : '';
    return '采集失败：' + id + (name ? '（' + name + '）' : '') + ' 已在采集箱（重复采集，已跳过）';
  }

  function toast(text, kind = 'info', timeout = 4000) {
    if (typeof document === 'undefined') return; // Node 桩（可测面）：无 DOM，跳过渲染
    injectStyle();
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      (document.body || document.documentElement).appendChild(el);
    }
    el.dataset.kind = kind;
    el.textContent = text;
    if (toastTimer) clearTimeout(toastTimer);
    if (timeout > 0) {
      toastTimer = setTimeout(() => {
        const cur = document.getElementById(TOAST_ID);
        if (cur) cur.remove();
      }, timeout);
    }
  }

  // 后台回送的兜底：RESULT_FALLBACK_MS 内未收到真实结果 → 提示到采集箱查看，**绝不让按钮静默挂着 loading**
  function armResultFallback() {
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (!pendingBtn) return;
      toast('已发送，结果请到采集箱查看', 'warning', 6000);
      releaseCollecting();
    }, RESULT_FALLBACK_MS);
  }

  // 同一个采集的结果可能经「直连 sendResponse」与「后台 relay」两条路各到一次；
  // 按 nonce 去重，保证只弹一次 toast。
  function showResult(res, deps = {}) {
    if (!res) return;
    const dToast = deps.toast || toast;
    const dRelease = deps.releaseCollecting || releaseCollecting;
    const n = res.nonce || '';
    if (n && n === lastNonce) return;
    if (n) lastNonce = n;
    if (res.skipped === true || res.reason === 'already_exists') {
      // 竞品对齐（用户 2026-11-22 明确要求）：重复采集按**失败**呈现 —— 红色 error、
      // 不自动消失、带商品标识。
      // ⚠ 这是对既定决策的**有意回退**：本处原为刻意设计的中性 info「已在采集箱，已跳过」
      //   （当次「阻塞 C 回归」+ UAT S4 场景的判据就是它为中性提示）。改回失败态是用户
      //   要求的竞品口径对齐，不是无意回退 —— 竞品源码 content.js 把重复项放进
      //   failProducts，渲染成 s(msg,'error',0)（t=0 即不自动消失）。
      dToast(dupCollectedMsg(res.goodsId, res.product_title), 'error', 0);
    } else if (res.ok) {
      const mode = res.mode === 'direct' ? '直连' : '经本机页';
      dToast('已采集 ' + (Number(res.count) || 0) + ' 条（' + mode + '）', 'success', 6000);
    } else {
      // 只有直连业务错误才用红色 error 样式
      dToast('采集失败：' + (res.error || '未知原因'), 'error', 8000);
    }
    dRelease();
  }

  /**
   * 核心跳：把 payload 交给后台。**任何失败都在此解除 loading 并给出明确 error**，绝不永久挂住。
   * @returns {Promise<{ok:boolean, error?:string, mode?:string, res?:any}>}
   */
  function handleCollectSend(payload, timeoutMs = REQUEST_TIMEOUT_MS) {
    const gid = payload && payload.goodsId;
    try { console.log('[collect-assistant] content: 送入后台 goodsId=' + gid); } catch { /* ignore */ }
    return sendMessageWithTimeout({ action: 'collectItems', data: [payload] }, timeoutMs)
      .then((out) => {
        if (!out || !out.ok) {
          const reason = (out && out.error) || '未知错误';
          try { console.warn('[collect-assistant] content: 送入后台失败 → ' + reason); } catch { /* ignore */ }
          toast('采集失败：' + reason, 'error', 8000);
          releaseCollecting();
          return { ok: false, error: reason };
        }
        const res = out.res;
        if (res && res.ok && res.mode === 'page') {
          // 回退路径：已投递给采集页，真实结果稍后经后台 relay 回来 → 等它，并挂兜底
          toast('正在采集…', 'info', 0);
          armResultFallback();
          return { ok: true, mode: 'page', res };
        }
        if (res) {
          // 直连成功/失败：这里就能给出结果（showResult 按 nonce 去重，不会与 relay 重复）
          showResult(res);
          return res;
        }
        toast('采集失败：后台返回空结果', 'error', 8000);
        releaseCollecting();
        return { ok: false, error: '后台返回空结果' };
      })
      .catch((e) => {
        // sendMessageWithTimeout 不会 reject；此处为纵深防御：**仍必须解除 loading**
        const reason = errText(e);
        try { console.warn('[collect-assistant] content: handleCollectSend 异常 → ' + reason); } catch { /* ignore */ }
        toast('采集失败：' + reason, 'error', 8000);
        releaseCollecting();
        return { ok: false, error: reason };
      });
  }

  /**
   * 点击采集的编排：**先判后采**（无 DOM 依赖，可被 Node 桩直接驱动）。
   *   ① 调后台 {action:'checkExists', goodsId} → GET /api/collect/goods/<id>/exists
   *   ② exists===true → 按竞品口径报「重复采集」失败态并**直接结束**：
   *        不注入 inject.js、不执行提取、不发 collectItems（注入器调用计数=0）。
   *   ③ exists===false → 注入提取脚本，走现有「提取 → 回传」流程。
   *   ④ 预检失败（后端不可达 / 401 / 超时 / 后台报错）→ **降级**：照常采集，
   *        但 toast 标注「预检失败，已直接采集」（绝不让预检故障阻断采集）。
   * deps 全部可注入（默认浏览器实现），供可测面复算「exists=true 时零注入」。
   * @param {?string} goodsId
   * @param {object} [deps]
   * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string, exists?:boolean, degraded?:boolean, error?:string}>}
   */
  function collectWithExistenceCheck(goodsId, deps = {}) {
    const dInject = deps.injectExtractor || injectExtractor;
    const dToast = deps.toast || toast;
    const dRelease = deps.releaseCollecting || releaseCollecting;
    const dSend = deps.sendMessage || sendMessageWithTimeout;
    const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : REQUEST_TIMEOUT_MS;

    const degrade = (reason) => {
      dToast('预检失败，已直接采集（' + reason + '）', 'warning', 6000);
      dInject();
      return { ok: true, degraded: true, error: reason };
    };

    if (!goodsId) {
      dToast('无法从 URL 解析 goodsId', 'error');
      dRelease();
      return Promise.resolve({ ok: false, error: '无法从 URL 解析 goodsId' });
    }

    return dSend({ action: 'checkExists', goodsId }, timeoutMs)
      .then((out) => {
        if (!out || !out.ok) return degrade((out && out.error) || '未知错误');
        // 兼容两种形状：后台 checkGoodsExists 返回**平铺** {ok,exists}（真实实现），
        // 历史/桩为嵌套 {ok,res:{exists}}。缺了这层兼容会让预检永远判不出已存在 →
        // 白白注入+抓取一次（实机已复现：服务端幂等兜住，但预检形同虚设）。
        const res = out.res || out;
        if (res.ok === false) return degrade(res.error || '未知错误');
        if (res.exists === true) {
          // 已存在 → 不注入、不提取、不发采集（省掉 inject + 最多 15s 轮询 + 一次平台请求）。
          // 呈现口径见 dupCollectedMsg 处的竞品对齐注释：红色 error + 不自动消失。
          dToast(dupCollectedMsg(goodsId), 'error', 0);
          dRelease();
          return { ok: true, skipped: true, reason: 'already_exists', exists: true, product_name: goodsId };
        }
        dInject();
        return { ok: true, exists: false };
      })
      .catch((e) => degrade(errText(e)));
  }

  // ── 可测面（无害）：把纯工具与核心跳挂到 globalThis，Node 桩可直接驱动；浏览器里只是多一个全局引用 ──
  try {
    if (typeof globalThis !== 'undefined') {
      globalThis.__temuCollectContent = {
        REQUEST_TIMEOUT_MS,
        RESULT_FALLBACK_MS,
        errText,
        productId,
        isProductPage,
        sendMessageRaw,
        sendMessageWithTimeout,
        handleCollectSend,
        collectWithExistenceCheck,
        releaseCollecting,
        isCollecting,
        dupCollectedMsg,
        showResult,
        /** 测试用：模拟点击后的 loading（无 DOM 依赖） */
        armCollectingForTest: () => { pendingBtn = { disabled: true }; return pendingBtn; },
      };
    }
  } catch { /* 环境不支持/被冻结：忽略 */ }

  // ── Node（无 DOM）到此为止：上面已导出可测面，下面全是浏览器运行时 ────────────
  if (typeof document === 'undefined') return;

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${PANEL_ID} {
        position: fixed; right: 16px; top: 40%; z-index: 2147483000;
        background: #fff; color: #262626; border-radius: 10px;
        box-shadow: 0 4px 20px rgba(0,0,0,0.18); padding: 12px;
        font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        display: flex; flex-direction: column; gap: 8px;
        min-width: 150px; max-width: 240px;
      }
      /* 标题是拖拽把手（对齐竞品）：抓手光标 + 禁掉选中，否则拖的时候会选中文字 */
      #${PANEL_ID} .tc-title {
        font-size: 13px; font-weight: 600; color: #333; text-align: center;
        cursor: grab; user-select: none; -webkit-user-select: none; touch-action: none;
      }
      #${PANEL_ID}.tc-dragging .tc-title { cursor: grabbing; }
      #${PANEL_ID} button {
        padding: 8px 14px; background: #ff6b35; color: #fff; border: none; border-radius: 6px;
        cursor: pointer; font-size: 13px; white-space: nowrap; transition: background .2s;
      }
      #${PANEL_ID} button:hover { background: #ff5722; }
      #${PANEL_ID} button:disabled { background: #ffb59a; cursor: not-allowed; }
      #${TOAST_ID} {
        position: fixed; top: 20px; left: 50%; transform: translateX(-50%);
        z-index: 2147483001; padding: 10px 18px; border-radius: 6px; color: #fff;
        font-size: 13px; max-width: 60vw; white-space: pre-line;
        font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      #${TOAST_ID}[data-kind="info"] { background: #2196f3; }
      #${TOAST_ID}[data-kind="success"] { background: #4caf50; }
      #${TOAST_ID}[data-kind="warning"] { background: #ff9800; }
      #${TOAST_ID}[data-kind="error"] { background: #f44336; }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function removePanel() {
    const el = document.getElementById(PANEL_ID);
    if (el) {
      // 清掉拖拽注册的 window 监听：面板随 SPA 路由反复重建，
      // 不清理会一路堆积（旧监听指向已断开的节点）。
      try { if (typeof el.__tcCleanup === 'function') el.__tcCleanup(); } catch { /* ignore */ }
      el.remove();
    }
  }

  /**
   * 面板标题：用**扩展名**（对齐竞品）—— 用户要能看出这个浮动面板是哪个扩展画的。
   * 拿不到就退化成中性文案（不让标题变空）。
   */
  function panelTitleName() {
    try {
      const n = chrome.runtime.getManifest().name;
      if (n) return n;
    } catch { /* MV3 下一般拿得到；拿不到也不该让面板没标题 */ }
    return '自有采集箱';
  }

  /**
   * 把面板做成可拖拽（标题作把手）—— 对齐竞品。
   *
   * 三个细节都是有原因的：
   *   · 拖拽期间把 left/top 固定成 px、right 置 auto —— 否则与初始的 `right:16px` 打架，面板会跳。
   *   · 每次移动都做**视口边界钳制** —— 否则能拖出屏幕、再也拖不回来。
   *   · **松手贴边**（按中心点在左半/右半吸附到最近的边）—— 与竞品一致；面板停在中问
   *     会正好压在商品页内容上，贴边才能把遮挡降到最小。
   */
  function makeDraggable(panel, handle) {
    const PAD = 8;
    let drag = null;

    const clamp = (left, top) => {
      const r = panel.getBoundingClientRect();
      const maxL = Math.max(PAD, window.innerWidth - r.width - PAD);
      const maxT = Math.max(PAD, window.innerHeight - r.height - PAD);
      return { left: Math.min(Math.max(left, PAD), maxL), top: Math.min(Math.max(top, PAD), maxT) };
    };
    const place = (left, top) => {
      const p = clamp(left, top);
      panel.style.left = p.left + 'px';
      panel.style.top = p.top + 'px';
      panel.style.right = 'auto';
      return p;
    };
    const snapToEdge = () => {
      const r = panel.getBoundingClientRect();
      const toLeft = r.left + r.width / 2 <= window.innerWidth / 2;
      place(toLeft ? PAD : window.innerWidth - r.width - PAD, r.top);
    };

    const onDown = (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const r = panel.getBoundingClientRect();
      drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      place(r.left, r.top);
      panel.classList.add('tc-dragging');
      try { handle.setPointerCapture(e.pointerId); } catch { /* 拿不到捕获也能拖，只是移出窗口时会丢 */ }
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      place(e.clientX - drag.dx, e.clientY - drag.dy);
    };
    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      panel.classList.remove('tc-dragging');
      try { if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      snapToEdge();
    };
    const onResize = () => {
      if (!panel.isConnected || !panel.style.left) return;
      const r = panel.getBoundingClientRect();
      place(r.left, r.top);
    };

    handle.addEventListener('pointerdown', onDown);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', onResize);

    return () => {
      handle.removeEventListener('pointerdown', onDown);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', onResize);
    };
  }

  /** 注入页面世界脚本（每次点击都重新注入 → 重新执行一次提取） */
  function injectExtractor() {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('inject.js');
    s.onload = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  }

  function showPanel() {
    if (document.getElementById(PANEL_ID)) return;
    injectStyle();
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    const title = document.createElement('div');
    title.className = 'tc-title';
    title.textContent = panelTitleName();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '采集到我的采集箱';
    btn.addEventListener('click', () => {
      if (!isProductPage()) {
        toast('当前不是 Temu 商品详情页', 'warning');
        return;
      }
      // ⚠️ 点击**只**置 loading + 提示，不做任何导航/开新页/抢焦点动作
      pendingBtn = btn;
      btn.disabled = true;
      // 先判后采：先问「在不在采集箱」，命中即跳过（不注入 inject.js、不提取、不发采集），
      // 不在箱里才注入提取脚本。预检故障不阻断采集（降级为直接采集并标注）。
      toast('正在检查…', 'info', 0);
      void collectWithExistenceCheck(productId());
    });
    panel.appendChild(title);
    panel.appendChild(btn);
    // 拖拽把手指向标题（对齐竞品）；清理函数挂在元素上，removePanel 时调用
    panel.__tcCleanup = makeDraggable(panel, title);
    (document.body || document.documentElement).appendChild(panel);
  }

  // 接收页面世界回传的结果（字符串）→ 交给后台（后台优先直连，失败回退本机页）
  // ⚠️ 这条链路上任何一步失败都必须 toast + 解除 loading（见 handleCollectSend）。
  document.addEventListener(RESULT_EVENT, (evt) => {
    let raw;
    try {
      raw = JSON.parse(evt.detail);
    } catch (e) {
      toast('解析页面数据失败：' + errText(e), 'error');
      releaseCollecting();
      return;
    }
    if (raw && raw.ok === false && raw.error) {
      toast('提取失败：' + raw.error, 'error');
      releaseCollecting();
      return;
    }
    const goodsId = productId();
    if (!goodsId) {
      toast('无法从 URL 解析 goodsId', 'error');
      releaseCollecting();
      return;
    }
    const payload = {
      goodsId,
      store: raw.store ?? null,
      rawStore: raw.rawStore ?? null,
      readFrom: raw.readFrom ?? 'initial_props_store',
      waitedMs: raw.waitedMs,
      url: raw.url || location.href,
      title: raw.title || document.title || '',
    };
    void handleCollectSend(payload);
  });

  // 后台回送的**真实结果** → 在用户当前所在的商品页上展示
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'collectResult') return;
    try { console.log('[collect-assistant] content: 收到后台结果 ok=' + !!msg.ok + ' count=' + (Number(msg.count) || 0) + ' mode=' + (msg.mode || 'page')); } catch { /* ignore */ }
    showResult({ ok: !!msg.ok, count: Number(msg.count) || 0, error: msg.error || '', mode: msg.mode || 'page', nonce: msg.nonce || '', skipped: !!msg.skipped, reason: msg.reason || '', goodsId: msg.goodsId != null ? String(msg.goodsId) : '', product_title: msg.product_title || '' });
  });

  /** 进入/离开商品页时注入或清理面板 */
  function sync() {
    if (isProductPage()) {
      injectStyle();
      showPanel();
    } else {
      removePanel();
    }
  }

  // SPA 路由监听：MutationObserver 捕捉 DOM 变化，另加 1s 轮询兜底
  let lastHref = location.href;
  function checkRoute() {
    const href = location.href;
    if (href === lastHref) return;
    lastHref = href;
    removePanel();
    sync();
  }
  try {
    const observer = new MutationObserver(checkRoute);
    observer.observe(document.documentElement, { subtree: true, childList: true });
  } catch { /* 极端情况下 documentElement 尚未就绪，轮询仍可兜底 */ }
  setInterval(checkRoute, 1000);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sync);
  } else {
    sync();
  }
})();
