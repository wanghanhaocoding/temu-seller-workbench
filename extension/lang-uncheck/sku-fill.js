/**
 * SKU 图更新 · 页面面板（排序 → 映射 → 回填）
 *
 * 跑在 `/goods/images-edit`（MAIN world，与 paste.js 同世界，才能调用它的上传流程）。
 *
 * 它做四件事，**绝不点「提交」**：
 *   ① 扫描：「轮播图」tab 取图 → 切到「预览图」tab 取尺码行（结束停在预览图，回填要在这一屏）
 *   ② 排序：把图排成你要的顺序（拖拽，或点 ↑↓ 微调）
 *   ③ 映射：第 1 张 → 最小尺码…（规则在 sku-map.js，纯函数、有离线门禁）；图不够循环复用并标 ⚠️
 *   ④ 回填：逐格执行「先删旧图 → 素材中心 → 本地上传 → 选中 → 确认」，逐格报进度，失败即停
 *
 * 为什么不自己写上传：那段流程（三级兜底、上传确认框、按格子要求压缩）已在 paste.js 里
 * 跑通并有踩坑注释，重复写一份必然漂移。这里只通过 `window.__temuPasteApi` 调用它；
 * 拿不到就明确报错，不降级成"看起来像填好了"。
 *
 * 为什么 DOM 识别要这么宽：Temu 后台是内部 SPA，没有稳定 class 契约。所以面板不假设具体选择器，
 * 只按「文字 + 尺寸 + 结构」三个弱信号收窄，并把识别结果全量显示出来；识别不对时点
 * 「诊断」导出 JSON，按真实结构改一处即可——比猜一个精确选择器然后在线上出错更安全。
 */
(function () {
  if (window.__skuFillPanelReady) return;
  window.__skuFillPanelReady = true;
  if (!/\/goods\/images-edit/.test(location.pathname)) return;

  const PANEL_ID = 'sku-fill-panel';
  const MAX_LOG = 80;
  const CAROUSEL_TAB = '轮播图';
  // 显示在面板标题上：确认「刷新扩展后真的用上了新代码」（与 manifest.version 一致，门禁会验）
  const PANEL_VERSION = '0.4.1';
  const SIZE_TAB = '预览图';

  const state = {
    carousel: [], // [{url, el}]
    rows: [], // [{size, label, slot, hasImage, el}]
    order: [], // 图片顺序（url 数组）
    running: false,
    learnMode: false,
    learn: null, // 学到的结构签名（见下）
    captures: [], // 示范点击的记录（导出给开发者看真实结构）
    rowStrategy: null, // 本次尺码行是用哪种策略认出来的
    log: [],
  };

  // ── 工具 ────────────────────────────────────────────────────────
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isPanel = (el) => !!(el && el.closest && el.closest('#' + PANEL_ID));
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  function log(msg) {
    state.log.push(`${new Date().toLocaleTimeString()} ${msg}`);
    if (state.log.length > MAX_LOG) state.log.shift();
    const box = document.querySelector('#' + PANEL_ID + ' .sf-log');
    if (box) {
      const line = document.createElement('div');
      line.textContent = msg;
      box.appendChild(line);
      while (box.childElementCount > 14) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
    }
    console.log('[SKU图回填]', msg);
  }

  async function waitFor(fn, timeoutMs = 5000, stepMs = 150) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      let v = null;
      try { v = fn(); } catch { v = null; }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(stepMs);
    }
  }

  // ── 学习：把「你实际点中的结构」记下来，下次自动用 ────────────────
  //
  // 为什么需要：Temu 后台是内部 SPA，class 没有契约。写死选择器就是赌，赌错要你试一轮。
  // 所以让**你的点击当标注**：记下被点元素的 tag + 稳定 class + 祖先链（签名），
  // 之后按签名相似度去找，不再依赖「文字完全等于轮播图」这种脆弱前提。
  // 通常不用手动学：**扫描成功就把当时点中的两个 tab 自动记下**；
  // 只有扫描失败时才需要点「示范点击」手动教一次。
  //
  // 存 localStorage：按浏览器实例（=一个店铺）天然隔离，不会串店；也不发出去。
  const LEARN_KEY = 'sku-fill:learned:v1';

  function loadLearn() {
    try { return JSON.parse(localStorage.getItem(LEARN_KEY) || 'null'); } catch { return null; }
  }

  function saveLearn(next) {
    state.learn = next;
    try { localStorage.setItem(LEARN_KEY, JSON.stringify(next)); } catch { /* 隐私模式写不进去不影响本次使用 */ }
  }

  function classesOf(el) {
    return String(el && el.className || '')
      .split(/\s+/)
      .filter((c) => c && c.length <= 40)
      .slice(0, 3);
  }

  /** 元素的「结构签名」：tag + 少量 class + 4 层祖先链 */
  function signatureOf(el) {
    if (!el) return null;
    const chain = [];
    let cur = el;
    for (let i = 0; i < 4 && cur && cur !== document.body; i += 1, cur = cur.parentElement) {
      chain.push({
        tag: cur.tagName,
        role: cur.getAttribute ? cur.getAttribute('role') : null,
        cls: classesOf(cur),
      });
    }
    return { tag: el.tagName, text: norm(el.textContent).slice(0, 12), cls: classesOf(el), chain };
  }

  /** 签名相似度：同 tag 起步，class 与祖先链加成；≤ 0 视为不像 */
  function matchScore(el, sig) {
    if (!sig || !el || el.tagName !== sig.tag) return -1;
    let score = classesOf(el).filter((c) => (sig.cls || []).includes(c)).length * 2;
    let cur = el;
    for (let i = 0; i < (sig.chain || []).length && cur; i += 1, cur = cur.parentElement) {
      const node = sig.chain[i];
      if (!node) break;
      if (cur.tagName !== node.tag) break;
      const cls = classesOf(cur);
      if (node.cls.length && node.cls.every((x) => cls.includes(x))) score += (sig.chain.length - i) * 2;
      else if (node.cls.some((x) => cls.includes(x))) score += 1;
      else score -= 1;
    }
    return score;
  }

  function findBySignature(sig) {
    if (!sig || !sig.tag) return null;
    let best = null;
    let bestScore = 0;
    for (const el of document.querySelectorAll(sig.tag.toLowerCase())) {
      if (isPanel(el) || !visible(el)) continue;
      const s = matchScore(el, sig);
      if (s > bestScore) { best = el; bestScore = s; }
    }
    return best;
  }

  // ── tab 切换 ────────────────────────────────────────────────────
  /**
   * 找可点的 tab。三级策略，从可靠到宽容：
   *   ① 学过的签名（用你点过的那个元素当标注）；
   *   ② 文字**包含** label 且不长（允许「轮播图2」「轮播图 (3)」这种角标）；
   *   ③ role=tab / class 带 tab 的祖先加分。
   * 不再用「文字完全等于」—— 那正是上一轮认不出 tab 的直接原因。
   */
  function findTab(label) {
    const learned = state.learn && state.learn.tabs && state.learn.tabs[label];
    if (learned) {
      const hit = findBySignature(learned);
      if (hit && norm(hit.textContent).includes(label)) return hit.closest('[role=tab]') || hit;
    }

    const hits = [];
    for (const el of document.querySelectorAll('div,span,a,li,button,[role=tab]')) {
      if (isPanel(el)) continue;
      const t = norm(el.textContent);
      if (!t.includes(label)) continue;
      // 太长就是整块容器；只留最内层的那个
      if (t.length > label.length + 6) continue;
      if ([...el.children].some((c) => {
        const ct = norm(c.textContent);
        return ct.includes(label) && ct.length <= label.length + 6;
      })) continue;
      if (!visible(el)) continue;
      hits.push(el);
    }
    if (!hits.length) return null;
    const scored = hits.map((el) => {
      let score = 0;
      let cur = el;
      for (let i = 0; i < 5 && cur; i++, cur = cur.parentElement) {
        if (cur.getAttribute && cur.getAttribute('role') === 'tab') score += 3;
        const cls = String(cur.className || '');
        if (/tab/i.test(cls)) score += 2;
        if (/active|selected|current/i.test(cls)) score += 1;
      }
      return { el, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0].el;
  }

  async function switchTab(label) {
    const tab = findTab(label);
    if (!tab) throw new Error(`页面上找不到「${label}」这个 tab`);
    const clickable = tab.closest('[role=tab]') || tab;
    clickable.click();
    // tab 内容渲染（含图片懒加载）没有可等待的确定性信号，所以只能给一段固定停留；
    // 真正的「等到了没有」交给调用方的 waitFor 去判。
    await sleep(800);
    return tab;
  }

  // ── 图源：三个来源合并，解决「图没显示就扫不出」 ──────────────────
  //
  // BUG 背景（2026-11-30 截图复现）：发起图片更新页的格子大面积是**空的**（只有 × 占位），
  // 图的 DOM 节点根本不存在 → 按 DOM 扫只能得到 1 张，映射就成了「3 个尺码共用 1 张图」。
  // 但「格子空」不等于「图不存在」：图片可能已经从网络加载过、只是节点被回收
  // （虚拟滚动 / 切 tab / 懒加载重渲染）。所以候选池必须是多来源：
  //   ① 手动粘贴（最直白：你手上就有图，直接给我 URL）
  //   ② DOM 里真渲染的（保留页面顺序，排序体验好）
  //   ③ Performance 资源记录里加载过的（节点没了但请求发生过）
  // 三个来源去重后合并，并在面板上分开报数，不让人误以为「就这么多」。

  const PRODUCT_IMG_RE = /https?:\/\/img\.kwcdn\.com\/[^\s"'()\\]+/g;

  /** 从一段文本/属性值里抠出商品图 URL（去查询串） */
  function urlsIn(text) {
    const out = [];
    PRODUCT_IMG_RE.lastIndex = 0;
    let m;
    while ((m = PRODUCT_IMG_RE.exec(String(text || ''))) !== null) out.push(m[0].split('?')[0]);
    return out;
  }

  /**
   * DOM 里现在带的商品图 URL——**不只 `<img>`**。
   *
   * 2026-11-30 用户反馈的实际情形：格子里「其实是有图的，只是没显示出来」。
   * 这种情况下 `<img>` 根本不存在，图片只存在于：
   *   · inline `style="background-image:url(...)"` / CSS 背景
   *   · `src` / `srcset` / `poster` / `data-*` 属性里
   *   · 虽然坏了没渲染、但属性还在的 img
   * 所以这里做**一遍 DOM 遍历，把任何位置的 kwcdn 商品图 URL 都抠出来**，并保留 DOM 顺序。
   * 只认 `img.kwcdn.com`（界面图标在 `bstatic.kwcdn.com`，不区分会把 logo 当商品图）。
   */
  function domImages() {
    const out = [];
    const seen = new Set();
    const push = (url) => {
      const key = String(url || '').split('?')[0];
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({ url: key, el: null });
    };

    let bgChecked = 0;
    for (const el of document.querySelectorAll('*')) {
      if (isPanel(el)) continue;
      if (el.closest('[class*=modal],[class*=Modal],[class*=drawer]')) continue;

      // 左侧导航区不算（图标也都在 bstatic 上，这里只是多一道保险）
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.left < 180) continue;

      // ① <img>：已渲染的（要过大小的门槛，过小的多半是角标）
      if (el.tagName === 'IMG') {
        const okSize = el.naturalWidth === 0 || (el.naturalWidth >= 60 && el.naturalHeight >= 60);
        const src = el.currentSrc || el.src || '';
        if (okSize && src.includes('kwcdn')) urlsIn(src).forEach(push);
      }

      // ② 属性：src / srcset / style / poster / data-*
      for (const attr of el.attributes || []) {
        if (!/^(src|srcset|style|poster|data-.*)$/i.test(attr.name)) continue;
        const v = attr.value || '';
        if (!v.includes('kwcdn')) continue;
        urlsIn(v).forEach(push);
      }

      // ③ CSS 背景：只对「像图容器」的元素查计算样式，避免全量 getComputedStyle
      const cls = String((el.className && el.className.baseVal) || el.className || '');
      if (bgChecked < 500 && /img|pic|thumb|photo|cover|banner|preview|mat|sku/i.test(cls)) {
        bgChecked += 1;
        try {
          const bg = getComputedStyle(el).backgroundImage;
          if (bg && bg.includes('kwcdn')) urlsIn(bg).forEach(push);
        } catch { /* 个别元素取不到样式不影响全局 */ }
      }
    }

    // 把还能找到对应 <img> 的 URL 重新挂上元素，方便面板显示缩略图
    for (const item of out) {
      item.el = [...document.images].find((im) => (im.currentSrc || im.src || '').split('?')[0] === item.url) || null;
    }
    return out;
  }

  /** 页面**加载过**的商品图（含已从 DOM 消失的节点）—— 这是「图不显示也能扫到」的关键 */
  function loadedImages() {
    const out = [];
    const seen = new Set();
    let entries = [];
    try { entries = performance.getEntriesByType('resource') || []; } catch { entries = []; }
    for (const e of entries) {
      const name = String((e && e.name) || '');
      if (!/^https?:\/\/img\.kwcdn\.com\//.test(name)) continue;
      const key = name.split('?')[0];
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
    return out;
  }

  /** 页面内嵌初始数据里的图 URL（有的 SPA 会把商品详情整个塞进全局变量） */
  function globalsImages() {
    const names = ['__INITIAL_PROPS__', '__INITIAL_STATE__', '__PRELOADED_STATE__', '__NEXT_DATA__', '__APP_STATE__'];
    const out = [];
    const seen = new Set();
    for (const n of names) {
      let v = null;
      try { v = window[n]; } catch { v = null; }
      if (!v) continue;
      let text = '';
      try { text = JSON.stringify(v); } catch { continue; }
      if (!text || text.length > 8_000_000) continue; // 超大对象不强转，避免卡页面
      for (const u of urlsIn(text)) {
        if (seen.has(u)) continue;
        seen.add(u);
        out.push(u);
      }
    }
    return out;
  }

  /** 面板里手动粘的 URL（一行一个） */
  function manualImages() {
    return String(state.manualUrls || '')
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter((u) => /^https?:\/\//.test(u))
      .map((u) => u.split('?')[0]);
  }

  /** 合并候选池（手动 > 页面 > 页面数据 > 网络记录），并给出各自计数 */
  function collectCandidates() {
    const dom = domImages().map((i) => i.url);
    const stateUrls = globalsImages();
    const loaded = loadedImages();
    const manual = manualImages();
    const domSet = new Set(dom);
    const all = [...new Set([...manual, ...dom, ...stateUrls, ...loaded])];
    return {
      all,
      counts: {
        manual: manual.length,
        dom: dom.length,
        state: stateUrls.filter((u) => !domSet.has(u)).length,
        loaded: loaded.filter((u) => !domSet.has(u)).length,
      },
    };
  }

  /** 兼容旧名（诊断里用） */
  function contentImages() {
    return domImages();
  }

  /** 把可滚动容器滚一遍，触发懒加载（图不显示往往是没滚到） */
  async function scrollThrough() {
    const targets = new Set();
    if (document.scrollingElement) targets.add(document.scrollingElement);
    let cur = document.querySelector('img') || document.body;
    for (let i = 0; i < 12 && cur && cur !== document.body; i++, cur = cur.parentElement) {
      const st = getComputedStyle(cur);
      if (cur.scrollHeight > cur.clientHeight + 40 && /auto|scroll/.test(st.overflowY)) { targets.add(cur); break; }
    }
    for (const el of targets) {
      const before = el.scrollTop;
      for (let i = 0; i < 5; i++) {
        el.scrollTop = el.scrollHeight;
        await sleep(220);
      }
      el.scrollTop = before;
    }
  }

  /** 找「素材中心」触发器（paste.js 用同一段文字定位） */
  function hasMaterialTrigger(el) {
    const api = window.__temuPasteApi;
    if (api) return api.triggers(el).length > 0;
    return [...el.querySelectorAll('*')].some((n) => norm(n.textContent) === '素材中心');
  }

  /** 这一格里现在有没有图：只看真图（kwcdn 商品图），不靠「素材中心按钮在不在」——
   *  那个触发器可能 hover 才渲染，按它判会把空格子误认成已填，之后去点永远不存在的 ×。 */
  function boxHasImage(box) {
    if (!box) return false;
    return [...box.querySelectorAll('img')]
      .some((i) => /^https?:\/\/img\.kwcdn\.com\//.test(i.src || '') && i.naturalWidth > 60);
  }

  /**
   * 从「素材中心」格子反推尺码行：不依赖尺码文字在哪，而是先把所有格子找出来
   * （`paste.js` 的 triggers），再往上找带 cm 标签的文本。
   *
   * 为什么要这个方向：文字不一定在尺码行里（可能是表头/悬浮提示），从文字出发的旧策略
   * 就是因此一行都认不出。
   *
   * **局限（必须说清）**：如果「预览图」格子根本不用素材中心（截图里看到的是「AI制图」
   * 按钮 + 「批量填写」），这里就会返回空 —— 那就不是这个页面用错了策略，而是整条回填
   * 路径不同，必须先拿到真实证据再写（见「示范点击」的 captures）。
   */
  function rowsFromTriggers() {
    const api = window.__temuPasteApi;
    const map = window.__skuMap;
    if (!api || !map) return [];
    let trigs = [];
    try { trigs = api.triggers(document.body) || []; } catch { trigs = []; }
    const rows = [];
    const seen = new Set();
    for (const trig of trigs) {
      if (isPanel(trig) || !visible(trig)) continue;
      let slot = null;
      try { slot = api.slotFrom(trig); } catch { slot = null; }
      const box = slot || (trig.closest && trig.closest('td')) || trig.parentElement;
      if (!box || seen.has(box)) continue;
      seen.add(box);
      const size = sizeOfRow(box, map);
      rows.push({
        size,
        label: size || '(未识别尺码)',
        slot: box,
        hasImage: boxHasImage(box),
        el: box,
        viaTrigger: true,
      });
    }
    return rows;
  }

  /** 从格子往上 4 层找带 cm 的尺码文本 */
  function sizeOfRow(box, map) {
    let cur = box;
    for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
      const t = norm(cur.textContent);
      const m = t.match(/(\d{2,3}(?:\.\d+)?)\s*cm\s*[xX×*]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i);
      if (m) {
        const n = map.normalizeSize(`${m[1]}cmX${m[2]}cm`);
        if (n) return n;
      }
      if (t.length > 400) break;
    }
    return null;
  }

  function collectRows() {
    const api = window.__temuPasteApi;
    const map = window.__skuMap;

    // 策略一：从格子反推（更可靠，不依赖文字位置）
    const byTrigger = rowsFromTriggers().filter((r) => r.size);
    if (byTrigger.length) {
      state.rowStrategy = '格子反推';
      return dedupeRows(byTrigger);
    }

    // 策略二（回退）：从尺码文字出发
    state.rowStrategy = '文字匹配';
    const labels = [];
    for (const el of document.querySelectorAll('div,span,td,p,label,b,strong')) {
      if (isPanel(el)) continue;
      const t = norm(el.textContent);
      if (!t || t.length > 40) continue;
      if (map.normalizeSize(t) === null) continue;
      if ([...el.children].some((c) => map.normalizeSize(norm(c.textContent)) !== null)) continue;
      if (!visible(el)) continue;
      labels.push(el);
    }

    const rows = [];
    for (const el of labels) {
      const size = map.normalizeSize(norm(el.textContent));
      // slot：优先用 paste.js 的定位器（它专门找「只有一个素材中心触发器」的那一格）
      let slot = null;
      if (api) {
        slot = api.slotFrom(el);
      }
      let box = slot;
      if (!box) {
        let cur = el;
        for (let i = 0; i < 6 && cur; i++, cur = cur.parentElement) {
          const r = cur.getBoundingClientRect();
          if (r.height > 260) break;
          if (hasMaterialTrigger(cur) || cur.querySelector('img')) { box = cur; break; }
        }
      }
      const box2 = box || el.parentElement;
      rows.push({
        size,
        label: norm(el.textContent),
        slot: slot || box2,
        hasImage: boxHasImage(slot || box2),
        el,
      });
    }
    return dedupeRows(rows);
  }

  /** 同尺码只留第一行（多行时打印一次，别刷屏） */
  function dedupeRows(rows) {
    const seen = new Set();
    const unique = [];
    for (const r of rows) {
      if (seen.has(r.size)) continue;
      seen.add(r.size);
      unique.push(r);
    }
    if (unique.length !== rows.length) log(`⚠️ 同尺码出现多行，已只取第一行（${rows.length}→${unique.length}）`);
    return unique;
  }

  async function scan() {
    if (state.running) return;
    setBusy(true, '扫描中…');
    try {
      if (!window.__skuMap) throw new Error('sku-map.js 没加载（扩展请在 chrome://extensions 点刷新）');
      if (!window.__temuPasteApi) throw new Error('paste.js 没加载，回填会不可用（仍可扫描）');

      log('切到「轮播图」…');
      const carouselTab = await switchTab(CAROUSEL_TAB);
      await waitFor(() => (domImages().length ? true : null), 3000); // 给渲染一点时间，不阻塞
      await scrollThrough(); // 懒加载：不滚到底，很多格子不会出图
      const cand = collectCandidates();
      state.carousel = cand.all;
      state.order = cand.all.slice();
      state.imgCounts = cand.counts;
      log(`轮播图候选 ${cand.all.length} 张（手动 ${cand.counts.manual} / 页面 ${cand.counts.dom} / 页面数据 ${cand.counts.state} / 网络记录 ${cand.counts.loaded}）`);
      if (cand.all.length <= 1) {
        log('⚠️ 候选太少：这个商品的格子可能全是空占位（图根本没加载）。把轮播图 URL 粘到面板「手动填图片 URL」里，一行一个，再点「① 扫描页面」重新生成。');
      }

      log('切到「预览图」…');
      const sizeTab = await switchTab(SIZE_TAB);
      state.rows = await waitFor(() => {
        const rows = collectRows();
        return rows.length ? rows : null;
      }, 6000) || [];
      log(`尺码行 ${state.rows.length} 行（识别方式：${state.rowStrategy || '-'}）${state.rows.length ? '：' + state.rows.map((r) => r.size).join(' / ') : ''}`);

      // 扫描成功即自动记住：把这次点中的两个 tab 记成结构签名，下次直接按签名找
      if (carouselTab && sizeTab) {
        saveLearn({
          ...(state.learn || {}),
          tabs: { [CAROUSEL_TAB]: signatureOf(carouselTab), [SIZE_TAB]: signatureOf(sizeTab) },
          rowStrategy: state.rowStrategy || null,
          at: new Date().toISOString(),
        });
        log('已记住这次的 tab 结构（下次自动用）');
      }

      if (!state.rows.length) {
        log('⚠️ 没认出尺码行：点「示范」→ 手动点一下任意一个尺码格子（只点一下，不用真上传）→ 再点「诊断」把 JSON 发我。');
      } else if (!state.order.length) {
        log('⚠️ 没扫到轮播图：把 URL 粘到「手动填图片 URL」里，或先滚一下页面再扫。');
      }
      if (state.rows.length) await preflight();
      render();
    } catch (e) {
      log('扫描失败：' + e.message);
    } finally {
      setBusy(false);
    }
  }

  // ── 映射 ────────────────────────────────────────────────────────
  function currentPlan() {
    if (!window.__skuMap) return null;
    return window.__skuMap.mapInOrder({
      sizes: state.rows.map((r) => r.size),
      images: state.order,
    });
  }

  // ── 图片 → File ────────────────────────────────────────────────
  const fileCache = new Map();
  async function fileFromUrl(url) {
    if (fileCache.has(url)) return fileCache.get(url);
    let res;
    try {
      res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    } catch (e) {
      // 实测 img.kwcdn.com 带 ACAO:*，但页面 CSP 的 connect-src 可能更严。
      // 真遇到这里时报出具体原因，不要默默消失。
      throw new Error(`取图失败（可能是页面 CSP 限制 connect-src）：${e.message}`);
    }
    if (!res.ok) throw new Error(`下载图失败 HTTP ${res.status}`);
    const blob = await res.blob();
    const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    const file = new File([blob], `sku-${Date.now()}.${ext}`, { type: blob.type || 'image/jpeg' });
    fileCache.set(url, file);
    return file;
  }

  /** 这一格已有旧图时先点 ×（paste.js 的要求：有图的格子必须先删）。
   *  判「有没有图」用**当前实时 DOM**，不用扫描时的快照——回填重跑时旧值会过期。 */
  /** 这一格里的 × / 删除控件（clearSlot 与预检共用） */
  function findDeleteControl(box) {
    if (!box) return null;
    return [...box.querySelectorAll('*')].find((el) => {
      const t = norm(el.textContent);
      const label = `${el.getAttribute?.('aria-label') || ''} ${el.getAttribute?.('title') || ''}`;
      const isX = t === '×' || t === 'x' || t === '✕';
      const isDel = /删除|移除/.test(label) || /删除|移除/.test(t);
      if (!isX && !isDel) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.width <= 48 && r.height <= 48;
    }) || null;
  }

  async function clearSlot(row) {
    const box = row.slot || (row.el && row.el.parentElement);
    if (!boxHasImage(box)) return;
    const del = findDeleteControl(box);
    if (!del) throw new Error('这一格已有图，但没找到 × 删除按钮');
    del.click();
    log(`  已点 × 清掉旧图（${row.size}）`);
    await sleep(500);
  }

  // ── 预检：不动任何东西，先把「能不能填」查清 ──────────────────
  //
  // 为什么需要：我不知道「预览图」格子到底走不走「素材中心」（截图里只有 图+×+AI制图）。
  // 与其让你点一次回填然后失败，不如先把每行的**可操作入口**摊出来：
  //   · 素材中心触发器有几个（paste.js 的上传路径靠它）
  //   · 有没有 × 可以清旧图
  //   · 这一行里有哪些按钮文字 / icon label
  // 全程只读 + 一次 mouseover（只为唤醒 hover 才渲染的按钮），不点任何按钮。
  function rowAffordance(row) {
    const box = row.slot || (row.el && row.el.parentElement);
    const api = window.__temuPasteApi;
    const triggers = api && box ? api.triggers(box).length : (box && hasMaterialTrigger(box) ? 1 : 0);
    const texts = box ? [...new Set([...box.querySelectorAll('button,a,span,div')]
      .map((el) => norm(el.textContent))
      .filter((t) => t && t.length <= 8))].slice(0, 8) : [];
    const labels = box ? [...new Set([...box.querySelectorAll('[aria-label],[title]')]
      .map((el) => el.getAttribute('aria-label') || el.getAttribute('title'))
      .filter(Boolean))].slice(0, 6) : [];
    // 行内「能点的东西」—— 预览图这几格没有素材中心时，靠它定位真正的入口
    const clickables = box ? [...box.querySelectorAll('button,[role=button],a,img,svg,[class*=icon],[class*=Icon]')]
      .filter((el) => visible(el))
      .slice(0, 10)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          text: norm(el.textContent).slice(0, 12),
          aria: el.getAttribute('aria-label') || el.getAttribute('title') || null,
          cls: String(el.className || '').slice(0, 60),
          size: `${Math.round(r.width)}x${Math.round(r.height)}`,
        };
      }) : [];
    return {
      size: row.size,
      hasImage: boxHasImage(box),
      triggers,
      hasDelete: !!findDeleteControl(box),
      texts,
      labels,
      clickables,
    };
  }

  /** 页面上所有可见的小按钮文字（帮我看清到底有「批量填写 / 上传 / 替换」哪些入口） */
  function pageAffordances() {
    const out = new Set();
    for (const el of document.querySelectorAll('button,a,[role=button],[class*=btn],[class*=Btn]')) {
      if (isPanel(el) || !visible(el)) continue;
      const t = norm(el.textContent);
      if (t && t.length <= 10) out.add(t);
    }
    return [...out].slice(0, 80);
  }

  async function preflight() {
    // 逐行 mouseover：素材中心/上传图标很多是 hover 才渲染的（paste.js 的 triggers 也是这种情况）。
    // 之前只 hover 第一行 → 其余行一律报「0 个入口」，会误判成「这条路走不通」。
    const rows = [];
    for (const row of state.rows) {
      const box = row.slot || (row.el && row.el.parentElement);
      if (box) {
        try { box.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch { /* 忽略 */ }
        await sleep(120);
      }
      rows.push(rowAffordance(row));
    }
    const withTrigger = rows.filter((r) => r.triggers > 0).length;
    state.preflight = { rows, pageButtons: pageAffordances(), withTrigger };

    log(`预检：${rows.length} 行中 ${withTrigger} 行有「素材中心」入口`);
    for (const r of rows) {
      log(`  ${r.size}：${r.hasImage ? '已有图' : '空'} · 素材中心 ${r.triggers} · × ${r.hasDelete ? '有' : '没找到'}`
        + (r.texts.length ? ` · 行内文字[${r.texts.join('/')}]` : ''));
      if (r.clickables.length) {
        log(`    可点：${r.clickables.map((c) => `${c.tag}${c.text ? '[' + c.text + ']' : ''}(${c.size})`).join(' · ')}`);
      }
    }
    if (!withTrigger) {
      log('⚠️ 逐行 hover 后仍没有「素材中心」入口 → 预览图这几格可能不是走素材中心。点「示范」手动传一格 + 「诊断」，我按真实入口改。');
    }
    return state.preflight;
  }

  async function fillAll() {
    if (state.running) return;
    const plan = currentPlan();
    // 四种「没法填」的原因分开报：一句笼统的「没有可回填的映射」等于什么都没说
    if (!plan) { log('✗ sku-map.js 没加载，无法计算映射（扩展请在 chrome://extensions 点刷新）'); return; }
    if (!state.rows.length) {
      log('✗ 没认出尺码行（0 行）→ 先切到「预览图」tab（能看到 40cmX60cm 那几行），再点「① 扫描页面」');
      return;
    }
    if (!state.order.length) {
      log('✗ 没扫到轮播图（0 张）→ 切到「轮播图」tab 确认里面有图；如果是懒加载，先在页面上滚一下再扫描');
      return;
    }
    if (!plan.mapping.length) {
      log(`✗ 映射为空（尺码 ${plan.sizes.length} 档 / 图 ${state.order.length} 张）→ 点「诊断」把 JSON 发我`);
      return;
    }
    const api = window.__temuPasteApi;
    if (!api) { log('✗ paste.js 未加载，无法回填（扩展请重载）'); return; }
    if (state.preflight && state.preflight.withTrigger === 0) {
      log('✗ 「预览图」这几格没有「素材中心」入口（行内只有 预览 / AI 制图）→ 逐格回填这条路在这里不适用。');
      const first = state.preflight.rows && state.preflight.rows[0];
      if (first && first.clickables && first.clickables.length) {
        log(`  该行可点：${first.clickables.map((c) => `${c.tag}${c.text ? '[' + c.text + ']' : ''}(${c.size})`).join(' · ')}`);
      }
      log('  下一步：点「示范」→ 在预览图那一格手动换一次图（点到弹窗就行，不用真传）→ 点「诊断」，我按真实入口改。');
      return;
    }
    if (plan.missing.length) {
      log(`⚠️ 有尺码没有对应图：${plan.missing.join(' / ')}（不会自动补）`);
    }

    setBusy(true, '回填中…');
    let ok = 0;
    try {
      for (const step of plan.mapping) {
        const row = state.rows.find((r) => r.size === step.size);
        if (!row) { log(`✗ ${step.size}：页面上找不到这一行，跳过`); continue; }
        try {
          const imgNo = state.order.indexOf(step.url) + 1;
          log(`▶ ${step.size} ← 第 ${imgNo} 张${step.reused ? '（复用）' : ''}`);
          await clearSlot(row);
          // 触发器可能 hover 才渲染：先唤醒再定位（paste.js 的 triggers 也一样依赖它）
          const rowBox = row.slot || (row.el && row.el.parentElement);
          if (rowBox) {
            try { rowBox.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); } catch { /* 忽略 */ }
            await sleep(150);
          }
          // 删图会让页面重建这一格的节点，slot 可能已失效，重新定位一次
          let slot = row.slot;
          if (api.slotFrom && row.el && row.el.isConnected) slot = api.slotFrom(row.el) || slot;
          if (!slot || !slot.isConnected) throw new Error('尺码行节点被页面重建了，请重新点「扫描」再回填');
          const file = await fileFromUrl(step.url);
          await api.fill(file, slot);
          ok += 1;
          log(`   ✓ ${step.size} 已填入`);
          await sleep(400);
        } catch (e) {
          log(`   ✗ ${step.size} 失败：${e.message}`);
          log('   已停止（不会带着半填状态继续跑）。修好后可重新点「回填」，已填好的格子会先被 × 清掉。');
          break;
        }
      }
      log(`完成：${ok}/${plan.mapping.length} 格。**请自己检查后再点「提交」**（本工具不点提交）。`);
    } finally {
      setBusy(false);
      render();
    }
  }

  // ── 示范点击：把你实际操作点到的元素记下来 ──────────────────────
  //
  // 为什么需要：如果「预览图」格子根本不用素材中心（截图里看到的是「AI制图」+「批量填写」），
  // 那我们猜的上传路径就是错的。与其再赌一版，不如让你**真实操作一次**，把点中的元素
  // 和祖先链记下来 —— 这是能写对代码的唯一证据（同时也能学会 tab 的结构）。
  const MAX_CAPTURES = 12;

  function describeEl(el) {
    if (!el || !el.tagName) return null;
    const chain = [];
    let cur = el;
    for (let i = 0; i < 5 && cur && cur !== document.body; i++, cur = cur.parentElement) {
      chain.push({
        tag: cur.tagName,
        cls: String(cur.className || '').slice(0, 160),
        role: cur.getAttribute ? cur.getAttribute('role') : null,
        text: norm(cur.textContent).slice(0, 60),
      });
    }
    return {
      tag: el.tagName,
      cls: String(el.className || '').slice(0, 160),
      text: norm(el.textContent).slice(0, 60),
      aria: (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || null,
      chain,
    };
  }

  function recordClick(e) {
    if (!state.learnMode) return;
    const t = e.target;
    if (!t || isPanel(t)) return;
    state.captures.push({ at: new Date().toISOString(), el: describeEl(t) });
    log(`记下第 ${state.captures.length} 次点击：<${String(t.tagName).toLowerCase()}> ${norm(t.textContent).slice(0, 14)}`);

    // 顺手把 tab 结构学会（你的点击就是标准答案）
    const txt = norm(t.textContent);
    for (const label of [CAROUSEL_TAB, SIZE_TAB]) {
      if (txt.includes(label)) {
        saveLearn({
          ...(state.learn || {}),
          tabs: { ...((state.learn && state.learn.tabs) || {}), [label]: signatureOf(t.closest('[role=tab]') || t) },
          at: new Date().toISOString(),
        });
        log(`记住了「${label}」的结构`);
      }
    }

    if (state.captures.length >= MAX_CAPTURES) toggleLearn(false);
    if (els.status) els.status.textContent = `示范已记 ${state.captures.length} 次`;
  }

  function toggleLearn(on) {
    state.learnMode = typeof on === 'boolean' ? on : !state.learnMode;
    if (els.learn) els.learn.textContent = state.learnMode ? '示范中…' : '示范';
    log(state.learnMode
      ? '示范模式：按你平时的方式点一下（切 tab / 点尺码格子都可以，最多记 12 次），完事点「诊断」导出'
      : '示范模式已关闭');
    if (els.status) els.status.textContent = state.learnMode ? '示范中：去点一下页面' : '';
  }

  // ── 诊断 ────────────────────────────────────────────────────────
  function diagnose() {
    const tabs = [];
    for (const el of document.querySelectorAll('div,span,a,li,button')) {
      if (isPanel(el)) continue;
      const t = norm(el.textContent);
      if (!t || t.length > 8) continue;
      if (!/轮播图|预览图|主图视频|详情视频|详情图文/.test(t)) continue;
      if ([...el.children].some((c) => norm(c.textContent) === t)) continue;
      tabs.push({ text: t, tag: el.tagName, cls: String(el.className || '').slice(0, 120) });
    }
    const rows = state.rows.map((r) => ({
      size: r.size,
      label: r.label,
      hasImage: r.hasImage,
      slotTag: r.slot?.tagName,
      slotCls: String(r.slot?.className || '').slice(0, 140),
      slotText: norm(r.slot?.textContent).slice(0, 160),
    }));
    const contentImgs = contentImages().map((i) => ({ url: i.url, nw: i.el.naturalWidth, nh: i.el.naturalHeight }));
    const data = {
      at: new Date().toISOString(),
      url: location.href,
      hasMap: !!window.__skuMap,
      hasPaste: !!window.__temuPasteApi,
      tabs,
      carouselCount: state.carousel.length,
      contentImgs,
      rows,
      rowStrategy: state.rowStrategy || null,
      imgCounts: state.imgCounts || null,
      imgOrder: state.order.slice(0, 60),
      preflight: state.preflight || null,
      learned: state.learn || null,
      captures: state.captures || [],
      rowLabelCandidates: [...new Set([...document.querySelectorAll('div,span,td')]
        .filter((el) => !isPanel(el) && visible(el))
        .map((el) => norm(el.textContent))
        .filter((t) => t && t.length <= 20 && /\d/.test(t) && /cm/i.test(t)))].slice(0, 60),
    };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sku-fill-diagnose-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    log('已导出诊断 JSON，发我即可按真实结构修选择器');
  }

  // ── UI ─────────────────────────────────────────────────────────
  let els = {};

  function setBusy(busy, text) {
    state.running = busy;
    if (els.scan) els.scan.disabled = busy;
    if (els.fill) els.fill.disabled = busy;
    if (els.diag) els.diag.disabled = busy;
    if (els.status) els.status.textContent = text || '';
  }

  function moveImage(from, to) {
    if (to < 0 || to >= state.order.length || from === to) return;
    const [u] = state.order.splice(from, 1);
    state.order.splice(to, 0, u);
    render();
  }

  function renderStrip() {
    const strip = els.strip;
    strip.textContent = '';
    if (!state.order.length) {
      const p = document.createElement('div');
      p.className = 'sf-muted';
      p.textContent = '还没扫描到轮播图';
      strip.appendChild(p);
      return;
    }
    state.order.forEach((url, i) => {
      const card = document.createElement('div');
      card.className = 'sf-card';
      card.draggable = true;
      card.dataset.i = String(i);

      const badge = document.createElement('div');
      badge.className = 'sf-badge';
      badge.textContent = `#${i + 1}`;

      const img = document.createElement('img');
      img.src = url;
      img.loading = 'lazy';

      const ctrl = document.createElement('div');
      ctrl.className = 'sf-ctrl';
      const prev = document.createElement('button');
      prev.textContent = '‹';
      prev.title = '前移';
      prev.onclick = (e) => { e.stopPropagation(); moveImage(i, i - 1); };
      const next = document.createElement('button');
      next.textContent = '›';
      next.title = '后移';
      next.onclick = (e) => { e.stopPropagation(); moveImage(i, i + 1); };
      ctrl.appendChild(prev);
      ctrl.appendChild(next);

      card.appendChild(img);
      card.appendChild(badge);
      card.appendChild(ctrl);

      card.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', String(i));
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('sf-dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('sf-dragging'));
      card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('sf-over'); });
      card.addEventListener('dragleave', () => card.classList.remove('sf-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('sf-over');
        const from = Number(e.dataTransfer.getData('text/plain'));
        if (Number.isFinite(from)) moveImage(from, i);
      });

      strip.appendChild(card);
    });
  }

  function renderPlan() {
    const box = els.plan;
    box.textContent = '';
    const plan = currentPlan();
    if (!plan || !state.rows.length) {
      const p = document.createElement('div');
      p.className = 'sf-muted';
      p.textContent = '扫描后这里显示「尺码 ← 第几张图」';
      box.appendChild(p);
      return;
    }
    for (const step of window.__skuMap.buildFillSteps(plan)) {
      const line = document.createElement('div');
      line.className = 'sf-line';
      const left = document.createElement('span');
      left.textContent = step.size;
      const right = document.createElement('span');
      right.textContent = `← 第 ${step.order} 张${step.reused ? ' ⚠️ 复用' : ''}`;
      if (step.reused) right.className = 'sf-warn';
      line.appendChild(left);
      line.appendChild(right);
      box.appendChild(line);
    }
    for (const size of plan.missing) {
      const line = document.createElement('div');
      line.className = 'sf-line sf-warn';
      line.textContent = `${size} ← 没有图（不会自动补）`;
      box.appendChild(line);
    }
  }

  function render() {
    if (!els.root) return;
    renderStrip();
    renderPlan();
    if (els.meta) {
      els.meta.textContent = `轮播图 ${state.order.length} 张${state.imgCounts
        ? `（手动 ${state.imgCounts.manual || 0} / 页面 ${state.imgCounts.dom || 0} / 数据 ${state.imgCounts.state || 0} / 网络 ${state.imgCounts.loaded || 0}）`
        : ''} · 尺码 ${state.rows.length} 行`;
    }
  }

  function styleOnce() {
    if (document.getElementById('sku-fill-style')) return;
    const st = document.createElement('style');
    st.id = 'sku-fill-style';
    st.textContent = `
#${PANEL_ID}{position:fixed;right:20px;bottom:240px;width:340px;max-height:70vh;overflow:auto;
  z-index:2147483646;background:#fff;border:1px solid #d9d9d9;border-radius:10px;
  box-shadow:0 6px 24px rgba(0,0,0,.18);font:13px/1.5 system-ui,-apple-system,sans-serif;color:#222}
#${PANEL_ID} .sf-head{display:flex;align-items:center;justify-content:space-between;
  padding:8px 10px;background:#1677ff;color:#fff;border-radius:9px 9px 0 0;font-weight:600}
#${PANEL_ID} .sf-head button{all:unset;cursor:pointer;padding:0 6px;opacity:.85}
#${PANEL_ID} .sf-body{padding:8px 10px 12px}
#${PANEL_ID} .sf-row{display:flex;gap:6px;margin-bottom:8px}
#${PANEL_ID} button.sf-btn{flex:1;padding:6px 8px;border:1px solid #1677ff;background:#e8f2ff;
  color:#0b57c2;border-radius:6px;cursor:pointer;font-size:12px}
#${PANEL_ID} button.sf-btn[disabled]{opacity:.45;cursor:not-allowed}
#${PANEL_ID} button.sf-primary{background:#1677ff;color:#fff;border-color:#1677ff;font-weight:600}
#${PANEL_ID} .sf-meta{font-size:12px;color:#666;margin-bottom:6px}
#${PANEL_ID} .sf-strip{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:8px}
#${PANEL_ID} .sf-card{position:relative;border:1px solid #eee;border-radius:6px;overflow:hidden;
  cursor:grab;background:#fafafa}
#${PANEL_ID} .sf-card img{display:block;width:100%;height:74px;object-fit:cover}
#${PANEL_ID} .sf-card.sf-dragging{opacity:.4}
#${PANEL_ID} .sf-card.sf-over{outline:2px dashed #1677ff;outline-offset:-2px}
#${PANEL_ID} .sf-badge{position:absolute;left:3px;top:3px;background:rgba(0,0,0,.62);color:#fff;
  font-size:11px;padding:0 4px;border-radius:3px}
#${PANEL_ID} .sf-ctrl{position:absolute;right:2px;bottom:2px;display:flex;gap:2px}
#${PANEL_ID} .sf-ctrl button{all:unset;cursor:pointer;background:rgba(0,0,0,.55);color:#fff;
  width:16px;height:16px;border-radius:3px;font-size:12px;line-height:16px;text-align:center}
#${PANEL_ID} .sf-plan{border-top:1px dashed #eee;padding-top:6px;margin-bottom:6px}
#${PANEL_ID} .sf-line{display:flex;justify-content:space-between;font-size:12px;padding:1px 0}
#${PANEL_ID} .sf-warn{color:#d46b08;font-weight:600}
#${PANEL_ID} .sf-muted{color:#999;font-size:12px}
#${PANEL_ID} .sf-log{font-size:11px;color:#555;background:#fafafa;border:1px solid #f0f0f0;
  border-radius:6px;padding:6px;max-height:120px;overflow:auto;white-space:pre-wrap}
#${PANEL_ID} .sf-foot{font-size:11px;color:#999;margin-top:6px}
`;
    document.head.appendChild(st);
  }

  function build() {
    if (document.getElementById(PANEL_ID)) return;
    styleOnce();

    const root = document.createElement('div');
    root.id = PANEL_ID;

    const head = document.createElement('div');
    head.className = 'sf-head';
    const title = document.createElement('span');
    const pid = (location.search.match(/productId=(\d+)/) || [])[1];
    title.textContent = `SKU 图回填 v${PANEL_VERSION}${pid ? ' · ' + pid : ''}`;
    const toggle = document.createElement('button');
    toggle.textContent = '—';
    head.appendChild(title);
    head.appendChild(toggle);

    const body = document.createElement('div');
    body.className = 'sf-body';

    const meta = document.createElement('div');
    meta.className = 'sf-meta';

    const row1 = document.createElement('div');
    row1.className = 'sf-row';
    const scanBtn = document.createElement('button');
    scanBtn.className = 'sf-btn';
    scanBtn.textContent = '① 扫描页面';
    scanBtn.onclick = scan;
    const learnBtn = document.createElement('button');
    learnBtn.className = 'sf-btn';
    learnBtn.textContent = '示范';
    learnBtn.title = '扫描认不出时：点它，然后按你平时的方式点页面上的 tab / 尺码格子';
    learnBtn.onclick = () => toggleLearn();
    const diagBtn = document.createElement('button');
    diagBtn.className = 'sf-btn';
    diagBtn.textContent = '诊断';
    diagBtn.onclick = diagnose;
    row1.appendChild(scanBtn);
    row1.appendChild(learnBtn);
    row1.appendChild(diagBtn);

    const strip = document.createElement('div');
    strip.className = 'sf-strip';

    const planBox = document.createElement('div');
    planBox.className = 'sf-plan';

    const row2 = document.createElement('div');
    row2.className = 'sf-row';
    const fillBtn = document.createElement('button');
    fillBtn.className = 'sf-btn sf-primary';
    fillBtn.textContent = '② 回填到尺码行';
    fillBtn.onclick = fillAll;
    row2.appendChild(fillBtn);

    // 手动补图：格子是空占位、图根本没加载时，这是唯一的入图口
    const manualBtn = document.createElement('button');
    manualBtn.className = 'sf-btn';
    manualBtn.textContent = '手动填图片 URL';
    const manualWrap = document.createElement('div');
    manualWrap.style.display = 'none';
    manualWrap.style.marginBottom = '8px';
    const manualTa = document.createElement('textarea');
    manualTa.placeholder = '一行一个图片 URL（粘完直接生效，不用重扫）';
    manualTa.style.cssText = 'width:100%;height:58px;box-sizing:border-box;font:11px/1.4 ui-monospace,monospace;padding:4px;border:1px solid #d9d9d9;border-radius:6px;resize:vertical';
    manualTa.oninput = () => {
      state.manualUrls = manualTa.value;
      applyManual();
    };
    manualWrap.appendChild(manualTa);
    manualBtn.onclick = () => {
      manualWrap.style.display = manualWrap.style.display === 'none' ? 'block' : 'none';
      if (manualWrap.style.display === 'block') manualTa.focus();
    };

    const status = document.createElement('div');
    status.className = 'sf-meta';

    const logBox = document.createElement('div');
    logBox.className = 'sf-log';

    const foot = document.createElement('div');
    foot.className = 'sf-foot';
    foot.textContent = '不点「提交」，提交前请自己核对每一格。';

    body.appendChild(meta);
    body.appendChild(row1);
    body.appendChild(strip);
    body.appendChild(planBox);
    body.appendChild(row2);
    body.appendChild(manualBtn);
    body.appendChild(manualWrap);
    body.appendChild(status);
    body.appendChild(logBox);
    body.appendChild(foot);

    root.appendChild(head);
    root.appendChild(body);
    document.body.appendChild(root);

    els = { root, strip, plan: planBox, meta, scan: scanBtn, learn: learnBtn, fill: fillBtn, diag: diagBtn, status };

    let collapsed = false;
    toggle.onclick = () => {
      collapsed = !collapsed;
      body.style.display = collapsed ? 'none' : 'block';
      toggle.textContent = collapsed ? '+' : '—';
    };

    // 恢复上次学到的结构 + 挂上示范点击的监听（capture 阶段，只记录不影响页面自身行为）
    state.learn = loadLearn();
    document.addEventListener('click', recordClick, true);

    render();
    log(state.learn
      ? `已就绪（用过上次学到的结构${state.learn.at ? '，' + state.learn.at.slice(0, 10) : ''}）：先点「① 扫描页面」`
      : '已就绪：先点「① 扫描页面」');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build, { once: true });
  } else {
    build();
  }
})();
