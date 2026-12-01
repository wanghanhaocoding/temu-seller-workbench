/*
 * 淘金出海「推送前核对」面板
 *
 * 两种加载方式，同一份源码：
 *   · 浏览器扩展：extension/taojin-compare/manifest.json 以 content script（world=MAIN）加载，
 *     跑在页面自己的环境里，所以能读 localStorage 的登录态、同源调 /api（和页面一模一样）；
 *   · 淘金专用窗口：server/taojin-compare.mjs 经 CDP 注入。
 *
 * 做什么：把「待推送」订单的 商品原图 和 已绑生产图 并排给人看，人工标「一致 / 不一致」。
 * 不做什么：不改任何淘金数据（只读接口 + 标记存本窗口 localStorage）。
 *
 * 为什么不读页面表格：淘金前端一改版选择器就静默失效。这里只用页面自己的登录态调接口，
 * 页面结构怎么变都不影响；唯一依赖页面的是 localStorage 里的 taojin_auth。
 *
 * 标记的键 = 订单:SKU | 生产图 ID 列表 —— 生产图换了，旧标记自动失效（防止「核对过」的假绿）。
 */
(() => {
  if (window.__qwPushCompare) return;
  const VERSION = 4;
  const MARK_KEY = 'qw_push_compare_marks_v1';
  const AUTH_KEY = 'taojin_auth';
  const PUSH_STATUS = 1;            // 待推送
  const PAGE_SIZE = 50;
  const MAX_PAGES = 20;
  const MARK_TTL_MS = 60 * 864e5;   // 标记保留 60 天
  const ORDERS_PATH = '/merchant/orders';

  const state = { rows: [], loading: false, error: null, filter: 'todo', loadedAt: null, open: false };
  const urlCache = new Map();

  /* ── 接口（用页面自己的登录态，同源请求）──────────── */
  function token() {
    try { return JSON.parse(localStorage.getItem(AUTH_KEY) || 'null')?.accessToken || null; } catch { return null; }
  }
  async function api(path, { method = 'POST', body, query } = {}) {
    const t = token();
    if (!t) throw new Error('没有登录态：请先登录淘金出海');
    const qs = query
      ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== '')).toString()
      : '';
    const isPost = method === 'POST';
    const res = await fetch('/api' + path + qs, {
      method,
      headers: isPost ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t } : { Authorization: 'Bearer ' + t },
      body: isPost ? JSON.stringify(body || {}) : undefined,
    });
    if (res.status === 401 || res.status === 403) throw new Error('登录态失效：刷新页面重新登录');
    const env = await res.json();
    if (env?.code !== 0 && env?.code !== 200) throw new Error('接口失败：code=' + env?.code + ' ' + (env?.msg || ''));
    return env.data;
  }
  function listOf(d) {
    if (Array.isArray(d)) return d;
    for (const k of ['list', 'records', 'rows', 'items', 'data', 'content', 'result']) if (Array.isArray(d?.[k])) return d[k];
    return [];
  }
  async function pool(items, n, fn) {
    let i = 0;
    const worker = async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch { /* 单张失败不影响别的 */ } } };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  }
  async function resolveFileUrl(f) {
    if (f.url) return f.url;
    if (!f.objectKey) return '';
    if (urlCache.has(f.objectKey)) return urlCache.get(f.objectKey);
    let url = '';
    try {
      const d = await api('/common/file/view-url', { method: 'GET', query: { sceneCode: 'ORDER_PRODUCTION_IMAGE', objectKey: f.objectKey } });
      url = d?.url || '';
    } catch { /* 换不出就用 CDN 拼 */ }
    if (!url) url = 'https://cdn.taojinchuhai.cn/' + String(f.objectKey).replace(/^\/+/, '');
    urlCache.set(f.objectKey, url);
    return url;
  }

  function isOursName(name, skc) {
    if (!name || skc == null || skc === '') return false;
    const stem = String(name).replace(/\.[^.]+$/, '').replace(/^SKC/i, '').trim();
    return stem === String(skc);
  }

  /* ── 「我们抠的」判定 ───────────────────────────────
   * 条件①：生产图文件名主干 = 这单 SKC（回填桥按 <SKC>.png/.jpg 上传）；
   * 条件②：这张图是**下单之后**才进图库的。
   *   用户自己存图也用 SKC 命名（方便下次找同规格），这些旧图会被淘金自动匹配到新单上 ——
   *   它们在下单前就在图库里，靠②排除。
   * 时间来源：图片编号 TJyyMMdd… 的日期（不会变）先排除明显的旧图；同一天再比图库 updateTime（精确到秒）。 */
  const galleryTimeCache = new Map();
  async function galleryTimeOf(pictureNo) {
    if (!pictureNo) return null;
    if (galleryTimeCache.has(pictureNo)) return galleryTimeCache.get(pictureNo);
    let t = null;
    try {
      const d = await api('/merchant/gallery/items', { method: 'GET', query: { folderId: 0, pictureNo, pageNo: 1, pageSize: 5 } });
      const im = (Array.isArray(d?.images) ? d.images : listOf(d)).find((x) => x?.pictureNo === pictureNo);
      t = im?.updateTime || null;
    } catch { /* 查不到就按编号日期判 */ }
    galleryTimeCache.set(pictureNo, t);
    return t;
  }
  function pictureNoDay(no) {
    const m = /^TJ(\d{2})(\d{2})(\d{2})/.exec(String(no || ''));
    return m ? `20${m[1]}-${m[2]}-${m[3]}` : null;
  }
  async function classifyRows(rows) {
    await pool(rows, 4, async (r) => {
      r.ours = false;
      r.galleryTime = null;
      const f = r.files.find((x) => isOursName(x.name, r.skc));
      if (!f) { r.oursReason = '生产图文件名不是 SKC'; return; }
      const ot = String(r.orderTime || '');
      if (!ot) { r.ours = true; r.oursReason = '缺下单时间，按文件名判'; return; }
      const day = pictureNoDay(f.pictureNo);
      if (day && day < ot.slice(0, 10)) { r.oursReason = '图片编号日期早于下单（自动匹配的旧图）'; return; }
      const gt = await galleryTimeOf(f.pictureNo);
      r.galleryTime = gt;
      if (gt) {
        r.ours = gt >= ot;
        r.oursReason = r.ours ? '下单后新上传' : '下单前就在图库（自动匹配的旧图）';
        return;
      }
      r.ours = !!day;
      r.oursReason = day ? '图片编号日期不早于下单' : '查不到上传时间';
    });
  }

  /** 拉某状态（默认「待推送」）订单，展开成 订单 × 规格 的行 */
  async function fetchRows(status = PUSH_STATUS) {
    const orders = [];
    for (let p = 1; p <= MAX_PAGES; p++) {
      const d = await api('/merchant/order/temu/page', { body: { pageNo: p, pageSize: PAGE_SIZE, orderStatus: status } });
      const l = listOf(d);
      orders.push(...l);
      if (l.length < PAGE_SIZE) break;
    }
    const rows = [];
    for (const o of orders) {
      if (o?.orderStatus != null && Number(o.orderStatus) !== status) continue;
      const items = Array.isArray(o.items) && o.items.length ? o.items : [{}];
      for (const it of items) {
        const raw = Array.isArray(it.productionFiles) ? it.productionFiles
          : (items.length === 1 && Array.isArray(o.productionFiles) ? o.productionFiles : []);
        const files = raw.map((f) => ({
          id: f.orderFileId ?? null, pictureNo: f.pictureNo || '', name: f.originalFileName || '',
          objectKey: f.objectKey || '', url: f.fileUrl || '',
        }));
        rows.push({
          key: o.id + ':' + (it.productSkuId ?? o.productSkuId ?? ''),
          orderId: o.id,
          orderNo: o.originalPurchaseOrderSn || '',
          subNo: o.subPurchaseOrderSn || '',
          shop: o.shopName || '',
          title: o.productName || '',
          spec: it.platformSpecText || '',
          qty: it.purchaseQuantity ?? o.purchaseQuantity ?? '',
          skc: o.productSkcId ?? '',
          original: o.productSkcPicture || o.productSkcPictureUrl || it.platformImageUrl || '',
          files,
          sig: files.map((f) => String(f.id ?? f.objectKey)).sort().join(','),
          orderTime: o.purchaseTime || o.createAt || '',
          ours: false,   // classifyRows 里判定
        });
      }
    }
    await pool(rows.flatMap((r) => r.files.filter((f) => !f.url && f.objectKey)), 4, async (f) => { f.url = await resolveFileUrl(f); });
    await classifyRows(rows);
    return rows;
  }

  /* ── 标记（本窗口 localStorage）──────────────────── */
  function loadMarks() {
    try { const m = JSON.parse(localStorage.getItem(MARK_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
  }
  function saveMarks(m) {
    const now = Date.now();
    for (const k of Object.keys(m)) if (!(now - Date.parse(m[k]?.at || '') < MARK_TTL_MS)) delete m[k];
    localStorage.setItem(MARK_KEY, JSON.stringify(m));
  }
  const markKeyOf = (r) => r.key + '|' + (r.sig || 'none');
  const markOf = (r) => loadMarks()[markKeyOf(r)] || null;
  function setMark(r, verdict, reason) {
    const m = loadMarks();
    if (!verdict) delete m[markKeyOf(r)];
    else m[markKeyOf(r)] = { verdict, reason: reason || '', at: new Date().toISOString(), orderNo: r.orderNo };
    saveMarks(m);
  }
  function markBad(r) {
    const prev = markOf(r);
    const reason = window.prompt('不一致的原因（选填，比如：图案方向反了 / 颜色偏差 / 缺文字 / 比例不对）', prev?.reason || '');
    if (reason === null) return false;
    setMark(r, 'bad', reason.trim());
    return true;
  }
  function statusOf(r) {
    const mk = markOf(r);
    if (mk?.verdict === 'bad') return 'bad';
    if (!r.files.length) return 'nofile';
    if (mk?.verdict === 'ok') return 'ok';
    return 'todo';
  }

  /* ── 图片尺寸参数 ─────────────────────────────────── */
  function sized(url, w) {
    const s = String(url || '');
    if (!s || /^(blob:|data:)/i.test(s)) return s;
    const base = s.split('?')[0];
    if (/cdnfe\.com/i.test(s)) return /imageMogr2/.test(s) ? s : (w ? base + '?imageMogr2/thumbnail/' + w + 'x' : base);
    if (/taojinchuhai\.cn|aliyuncs\.com/i.test(s)) return w ? base + '?x-oss-process=image/resize,w_' + w : base;
    return s;
  }

  /* ── DOM ─────────────────────────────────────────── */
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.setAttribute('style', v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  const CSS = `
:host{all:initial}
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif}
.hidden{display:none!important}
.fab{position:fixed;right:24px;bottom:24px;z-index:2147483000;padding:10px 16px;border:0;border-radius:22px;background:#1677ff;color:#fff;font-size:14px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}
.fab:hover{background:#4096ff}
.badge{display:inline-block;min-width:20px;margin-left:8px;padding:0 6px;border-radius:10px;background:#fff;color:#1677ff;font-size:12px;line-height:20px;text-align:center}
.mask{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center}
.dlg{width:min(1280px,96vw);height:90vh;background:#fff;border-radius:8px;display:flex;flex-direction:column;overflow:hidden;color:#222;font-size:13px}
.hd{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #eee;flex-wrap:wrap}
.hd b{font-size:15px;margin-right:6px}
.btn{padding:4px 12px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;cursor:pointer;font-size:13px;color:#222}
.btn:hover{border-color:#1677ff;color:#1677ff}
.btn[disabled]{opacity:.45;cursor:not-allowed}
.btn.on{background:#1677ff;border-color:#1677ff;color:#fff}
.btn.ok{border-color:#52c41a;color:#389e0d}
.btn.ok.on{background:#52c41a;color:#fff}
.btn.bad{border-color:#ff4d4f;color:#cf1322}
.btn.bad.on{background:#ff4d4f;color:#fff}
.sp{flex:1}
.hint{color:#888;font-size:12px}
.err{color:#cf1322}
.tip{padding:6px 14px;border-bottom:1px solid #f5f5f5}
.bd{flex:1;overflow:auto;padding:10px 14px}
.row{display:grid;grid-template-columns:220px 1fr 150px;gap:12px;padding:10px;border:1px solid #f0f0f0;border-radius:6px;margin-bottom:10px}
.row.s-bad{border-color:#ffa39e;background:#fff1f0}
.row.s-ok{border-color:#b7eb8f;background:#f6ffed}
.row.s-nofile{border-color:#ffe58f;background:#fffbe6}
.meta div{margin-bottom:3px;word-break:break-all}
.meta .t{color:#555;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.imgs{display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap}
.fig{display:flex;flex-direction:column;align-items:center;gap:4px}
.fig img{width:200px;height:200px;object-fit:contain;background:#fafafa;border:1px solid #eee;border-radius:4px;cursor:zoom-in}
.fig span{font-size:12px;color:#888;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.none{width:200px;height:200px;display:flex;align-items:center;justify-content:center;border:1px dashed #faad14;color:#d48806;border-radius:4px}
.ops{display:flex;flex-direction:column;gap:6px}
.reason{font-size:12px;color:#cf1322;word-break:break-all}
.empty{padding:40px;text-align:center;color:#888}
.lb{position:fixed;inset:0;z-index:2147483002;background:#1f1f1f;display:flex;flex-direction:column}
.lbh{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 14px;background:#141414;border-bottom:1px solid #333;color:#fff;font-size:14px}
.lbh .hint{color:#aaa}
.lbb{flex:1;display:flex;gap:12px;padding:0 14px 14px;min-height:0}
.lbc{flex:1;display:flex;flex-direction:column;min-width:0}
.lbc .cap{color:#ddd;font-size:13px;margin-bottom:6px}
.lbc .stage{flex:1;min-height:0;overflow:auto;background:#333;border-radius:4px;display:flex}
.lbc .stage img{margin:auto;max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in}
.lbc .stage.zoom img{max-width:none;max-height:none;cursor:zoom-out}
.mk{font-size:12px;padding:2px 8px;border-radius:10px}
.mk-ok{background:#f6ffed;color:#389e0d}
.mk-bad{background:#fff1f0;color:#cf1322}
`;

  let host = null;
  let root = null;
  let fab = null;
  let badge = null;
  let mask = null;

  function mount() {
    host = el('div', { id: 'qw-push-compare' });
    root = host.attachShadow({ mode: 'open' });
    root.append(el('style', {}, CSS));
    badge = el('span', { class: 'badge hidden' });
    fab = el('button', { class: 'fab hidden', title: '把待推送订单的商品原图和已绑生产图并排核对（只读，不改淘金数据）', onclick: openPanel }, '推送前核对', badge);
    mask = el('div', { class: 'mask hidden', onclick: (e) => { if (e.target === mask) closePanel(); } });
    root.append(fab, mask);
    document.documentElement.append(host);
  }

  function counts() {
    const c = { todo: 0, bad: 0, ok: 0, nofile: 0 };
    for (const r of state.rows) c[statusOf(r)] += 1;
    return c;
  }

  /** 角标 = 还需要人看的：待核对 + 不一致 + 没绑生产图 */
  function updateBadge() {
    if (!badge) return;
    const c = counts();
    const n = c.todo + c.bad + c.nofile;
    badge.textContent = String(n);
    badge.classList.toggle('hidden', !state.loadedAt || !n);
  }

  let inflight = null;
  /** 正在加载时再调用 → 等同一次加载结束（不并发、也不提前返回空结果） */
  function load() {
    if (inflight) return inflight;
    state.loading = true;
    state.error = null;
    render();
    inflight = (async () => {
      try {
        const all = await fetchRows();
        state.rows = all.filter((r) => r.ours);
        state.skipped = new Set(all.filter((r) => !r.ours).map((r) => r.subNo || r.orderId)).size;
        state.allSubs = new Set(all.map((r) => r.subNo).filter(Boolean));
        state.loadedAt = new Date();
      } catch (e) {
        state.error = e?.message || String(e);
      } finally {
        state.loading = false;
        inflight = null;
        render();
        updateBadge();
        refreshInline();
      }
    })();
    return inflight;
  }

  function openPanel() { state.open = true; mask.classList.remove('hidden'); render(); load(); }
  function closePanel() { state.open = false; mask.classList.add('hidden'); }
  function refreshView() { render(); updateBadge(); refreshInline(); }

  const FILTERS = [['todo', '待核对'], ['bad', '不一致'], ['nofile', '未绑生产图'], ['ok', '已一致'], ['all', '全部']];

  function render() {
    if (!mask || !state.open) return;
    const c = counts();
    const rows = state.rows.filter((r) => state.filter === 'all' || statusOf(r) === state.filter);
    const head = el('div', { class: 'hd' },
      el('b', {}, '推送前核对 · 我们抠的 ' + state.rows.length + ' 条'),
      state.skipped ? el('span', { class: 'hint' }, '（另有 ' + state.skipped + ' 单是图库自动匹配的，不用核对）') : null,
      FILTERS.map(([k, label]) => el('button', {
        class: 'btn' + (state.filter === k ? ' on' : ''),
        onclick: () => { state.filter = k; render(); },
      }, label + (k === 'all' ? '' : ' ' + c[k]))),
      el('span', { class: 'sp' }),
      el('span', { class: 'hint' }, state.loading ? '加载中…' : (state.loadedAt ? '更新于 ' + state.loadedAt.toLocaleTimeString() : '')),
      el('button', { class: 'btn', onclick: load, disabled: state.loading }, '刷新'),
      el('button', { class: 'btn', onclick: closePanel }, '关闭'));
    const tip = el('div', { class: 'hint tip' },
      '只读：标记只存在这个窗口里，不改淘金数据。生产图换了以后旧标记自动作废，需要重新核对。点图片可并排放大。');
    let body;
    if (state.error) body = el('div', { class: 'empty err' }, '加载失败：' + state.error);
    else if (state.loading && !state.rows.length) body = el('div', { class: 'empty' }, '正在拉取待推送订单…');
    else if (!rows.length) body = el('div', { class: 'empty' }, state.rows.length ? '这个分类下没有订单' : '没有待推送订单');
    else body = rows.map(renderRow);
    mask.replaceChildren(el('div', { class: 'dlg' }, head, tip, el('div', { class: 'bd' }, body)));
  }

  function fileLabel(r, f, i) {
    return '生产图' + (r.files.length > 1 ? ' ' + (i + 1) : '') + ((f.name || f.pictureNo) ? ' · ' + (f.name || f.pictureNo) : '');
  }

  function renderRow(r) {
    const st = statusOf(r);
    const mk = markOf(r);
    const fig = (url, label) => el('div', { class: 'fig' },
      url ? el('img', { src: sized(url, 400), loading: 'lazy', onclick: () => openLightbox(r) }) : el('div', { class: 'none' }, '无图'),
      el('span', { title: label }, label));
    return el('div', { class: 'row s-' + st },
      el('div', { class: 'meta' },
        el('div', {}, el('b', {}, r.orderNo || r.orderId)),
        r.subNo ? el('div', { class: 'hint' }, '子单 ' + r.subNo) : null,
        r.shop ? el('div', {}, r.shop) : null,
        el('div', { class: 'hint' }, 'SKC ' + r.skc + (r.spec ? ' · ' + r.spec : '') + (r.qty !== '' ? ' · ' + r.qty + ' 件' : '')),
        el('div', { class: 't', title: r.title }, r.title)),
      el('div', { class: 'imgs' },
        fig(r.original, '商品原图'),
        r.files.length
          ? r.files.map((f, i) => fig(f.url, fileLabel(r, f, i)))
          : el('div', { class: 'fig' }, el('div', { class: 'none' }, '还没绑生产图'), el('span', {}, '生产图'))),
      el('div', { class: 'ops' },
        el('button', {
          class: 'btn ok' + (mk?.verdict === 'ok' ? ' on' : ''),
          disabled: !r.files.length,
          onclick: () => { setMark(r, 'ok'); refreshView(); },
        }, '✓ 一致'),
        el('button', {
          class: 'btn bad' + (mk?.verdict === 'bad' ? ' on' : ''),
          onclick: () => { if (markBad(r)) refreshView(); },
        }, '✗ 不一致'),
        mk ? el('button', { class: 'btn', onclick: () => { setMark(r, null); refreshView(); } }, '清除标记') : null,
        mk?.verdict === 'bad' && mk.reason ? el('div', { class: 'reason' }, '原因：' + mk.reason) : null,
        mk ? el('div', { class: 'hint' }, '标记于 ' + new Date(mk.at).toLocaleString()) : null));
  }

  /**
   * 并排大图：原图 + 每张生产图各占一栏，**原始分辨率**（不加缩略参数）。
   * 一单多规格时顶部可切换；点图片在「适应窗口 / 原始大小（可拖动滚动）」之间切换。
   */
  function openLightbox(r, list) {
    const rows = list && list.length ? list : [r];
    let idx = Math.max(0, rows.indexOf(r));
    const lb = el('div', { class: 'lb', onclick: (e) => { if (e.target === lb) lb.remove(); } });
    const draw = () => {
      const cur = rows[idx];
      const mk = markOf(cur);
      const imgs = [{ label: '商品原图', url: cur.original }, ...cur.files.map((f, i) => ({ label: fileLabel(cur, f, i), url: f.url }))];
      lb.replaceChildren(
        el('div', { class: 'lbh' },
          el('b', {}, (cur.orderNo || cur.orderId) + ' · SKC ' + cur.skc + (cur.spec ? ' · ' + cur.spec : '')),
          rows.length > 1 ? rows.map((x, i) => el('button', { class: 'btn' + (i === idx ? ' on' : ''), onclick: () => { idx = i; draw(); } }, x.spec || ('规格 ' + (i + 1)))) : null,
          mk ? el('span', { class: 'mk mk-' + mk.verdict }, mk.verdict === 'ok' ? '已标一致' : '已标不一致' + (mk.reason ? '：' + mk.reason : '')) : null,
          el('span', { class: 'sp' }),
          el('span', { class: 'hint' }, '点图片：原始大小 / 适应窗口'),
          el('button', {
            class: 'btn ok', disabled: !cur.files.length,
            onclick: () => { setMark(cur, 'ok'); refreshView(); if (idx < rows.length - 1) { idx++; draw(); } else lb.remove(); },
          }, '✓ 一致'),
          el('button', { class: 'btn bad', onclick: () => { if (markBad(cur)) { refreshView(); draw(); } } }, '✗ 不一致'),
          el('button', { class: 'btn', onclick: () => lb.remove() }, '关闭（Esc）')),
        el('div', { class: 'lbb' }, imgs.map((x) => {
          const cap = el('div', { class: 'cap' }, x.label);
          if (!x.url) return el('div', { class: 'lbc' }, cap, el('div', { class: 'none' }, '无图'));
          const stage = el('div', { class: 'stage' });
          const img = el('img', { src: sized(x.url, 0), onclick: () => stage.classList.toggle('zoom') });
          img.addEventListener('load', () => { cap.textContent = x.label + ' · ' + img.naturalWidth + '×' + img.naturalHeight; });
          stage.append(img);
          return el('div', { class: 'lbc' }, cap, stage);
        })));
    };
    draw();
    root.append(lb);
  }

  /* ── 订单卡片上的「对比原图」按钮 ──────────────────────
   * 按卡片头里的子单号（.order-no，WB…）对上接口数据，只给「待推送」的单挂按钮。
   * 淘金重渲染把按钮冲掉也没关系：tick 每 1.5 秒补挂一次。 */
  const INLINE_ATTR = 'data-qw-compare';
  let lastInlineLoad = 0;
  const isPushTab = () => /^待推送/.test(document.querySelector('li.el-menu-item.is-active')?.textContent.trim() || '');
  function rowsBySub() {
    const m = new Map();
    for (const r of state.rows) {
      if (!r.subNo) continue;
      if (!m.has(r.subNo)) m.set(r.subNo, []);
      m.get(r.subNo).push(r);
    }
    return m;
  }
  /** [文字, 字色, 底色, 边框] —— 一单里只要有一个规格不一致就算不一致 */
  function inlineLook(rows) {
    const sts = rows.map(statusOf);
    if (sts.includes('bad')) return ['✗ 不一致', '#cf1322', '#fff1f0', '#ffa39e'];
    if (sts.includes('nofile')) return ['对比（未绑生产图）', '#d48806', '#fffbe6', '#ffe58f'];
    if (sts.every((s) => s === 'ok')) return ['✓ 已核对', '#389e0d', '#f6ffed', '#b7eb8f'];
    return ['🔍 对比原图', '#fff', '#1677ff', '#1677ff'];
  }
  function refreshInline() {
    if (!onOrders()) return;
    const cards = document.querySelectorAll('.order-card');
    if (!cards.length) return;
    const map = rowsBySub();
    let unknown = false;
    for (const card of cards) {
      const no = card.querySelector('.order-no')?.textContent.trim() || '';
      const anchor = card.querySelector('.order-head-left') || card.querySelector('.order-no')?.parentElement;
      let btn = card.querySelector('[' + INLINE_ATTR + ']');
      const rows = map.get(no);
      if (!rows || !anchor) {
        btn?.remove();
        // 只有接口快照里压根没有的单才补拉；图库自动匹配的单本来就不挂按钮，不能触发重拉
        if (no && !rows && isPushTab() && !(state.allSubs && state.allSubs.has(no))) unknown = true;
        continue;
      }
      if (!btn || btn.getAttribute(INLINE_ATTR) !== no) {
        btn?.remove();
        btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute(INLINE_ATTR, no);
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const rs = rowsBySub().get(no);
          if (rs?.length) openLightbox(rs[0], rs);
        });
        anchor.append(btn);
      }
      const [text, color, bg, border] = inlineLook(rows);
      const label = text + (rows.length > 1 ? ' ×' + rows.length : '');
      if (btn.textContent !== label) {
        btn.textContent = label;
        btn.title = '商品原图和生产图并排放大对比' + (rows.length > 1 ? '（这单 ' + rows.length + ' 个规格，打开后在顶部切换）' : '');
        btn.setAttribute('style', `margin-left:8px;padding:2px 10px;height:24px;border:1px solid ${border};border-radius:12px;background:${bg};color:${color};font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap`);
      }
    }
    // 待推送页上有接口快照里还没有的单（刚推过来的）→ 补拉一次，20 秒内最多一次
    if (unknown && !state.loading && Date.now() - lastInlineLoad > 20000) { lastInlineLoad = Date.now(); load(); }
  }

  function onKey(e) {
    if (e.key !== 'Escape' || !root) return;
    const lb = root.querySelector('.lb');
    if (lb) { lb.remove(); return; }
    if (state.open) closePanel();
  }

  /* ── 只在订单页显示；单页路由切换靠轮询 pathname ──── */
  const onOrders = () => location.pathname.startsWith(ORDERS_PATH);
  let lastAuto = 0;
  function tick() {
    if (!fab) return;
    const show = onOrders() && !!token();
    fab.classList.toggle('hidden', !show);
    if (!show && state.open) closePanel();
    // 订单页上每 5 分钟后台刷新一次角标；面板开着时不自动刷，免得打断核对
    if (show && !state.open && !state.loading && Date.now() - lastAuto > 5 * 60000) {
      lastAuto = Date.now();
      load();
    }
    if (show) refreshInline();
  }

  // 先占位：防止注入两次（注入器会在源码跑完后往这个对象上挂 hash）
  window.__qwPushCompare = { version: VERSION };
  mount();
  document.addEventListener('keydown', onKey, true);
  const timer = setInterval(tick, 1500);
  tick();
  Object.assign(window.__qwPushCompare, {
    destroy() {
      clearInterval(timer);
      document.removeEventListener('keydown', onKey, true);
      document.querySelectorAll('[' + INLINE_ATTR + ']').forEach((b) => b.remove());
      host?.remove();
    },
    reload: load,
    /** 只读自查：某状态下每行的判定结果和理由 */
    explain: async (st) => (await fetchRows(st ?? PUSH_STATUS)).map((r) => ({
      sub: r.subNo, skc: String(r.skc), file: r.files.map((f) => f.name).join(','),
      orderTime: r.orderTime, galleryTime: r.galleryTime ?? null, ours: r.ours, reason: r.oursReason,
    })),
    stats: () => ({ rows: state.rows.length, ...counts(), error: state.error, loadedAt: state.loadedAt, fabVisible: !!fab && !fab.classList.contains('hidden'), inline: document.querySelectorAll('[' + INLINE_ATTR + ']').length }),
  });
})();
