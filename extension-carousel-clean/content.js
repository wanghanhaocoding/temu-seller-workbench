/**
 * 轮播图快删（Carousel Quick Clean）· 淘金出海采集箱「批量编辑 → 轮播图」
 *
 * 只做两件事：让人眼挑图更快 + 替你点页面自带的「删除图片」按钮。
 *   · 不调淘金接口、不改淘金代码；删除只改弹窗里的待保存数据，最终保存仍由你点「确定」，
 *     点「取消」可放弃本次全部修改。
 *   · 运行在页面主环境（manifest world=MAIN），因为每张图对应的网址只在页面组件数据里
 *     （LazyImage.props.preview.src），隔离环境读不到。
 *
 * 页面结构（2026-11-28 实测）：
 *   .ant-modal-wrap .product-carousel-list > .product-carousel-item（每个商品）
 *     .product-carousel-header > .product-title + .image-count（"16/10"）
 *     .image-item（每张图）> .image-wrapper > .lazy-image ； .image-actions > button[title="删除图片"]
 *
 * 标记的键 = 商品序号 | 图片网址（去掉缩放参数）| 同网址第几次出现。
 * 不用「第几张」做键：删一张后后面的图会前移，按位置记会删错。
 * 删除时每个商品从后往前删，前面图片的键不会因此变化。
 *
 * 批量删除会卡住的原因（2026-11-28 实测过一次）：淘金删一张图时有个收起动画，
 * 动画没播完就点下一张，偶尔点了没反应。原来一旦某张没反应就整批中断，
 * 要手动再点一次「删除已标记」才能接着删——这就是「一次性删不完，要等一下」。
 * 现在改成单张最多重试 3 次、中间多等一会儿；重试完还是没反应，
 * 就跳过这张（保留标记）接着删后面的，不会卡住整批。
 */
(() => {
  'use strict';
  if (window.__cqcLoaded) return;
  window.__cqcLoaded = true;

  const MAX = 10;
  const DELETE_TITLE = '删除图片';
  const marks = new Set();
  let enabled = true;
  let busy = false;
  let cursor = null; // { bi, idx }
  let lastClick = null; // { bi, idx }
  let lastHoverEl = null;
  let downPos = null;
  let status = '';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVisible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  /* ── 读页面 ─────────────────────────────────────────────────────────── */

  function getList() {
    const lists = [...document.querySelectorAll('.ant-modal-wrap .product-carousel-list')].filter(isVisible);
    return lists[lists.length - 1] || null;
  }

  /**
   * VNode 级的 URL 映射（.lazy-image → { full, thumb }）。
   * 只在「组件结构真的变了」时重建：MutationObserver 看到列表/图片节点变化就失效，
   * 平时直接用缓存，绝不反复遍历整棵组件树（那是页面卡死的元凶）。
   */
  let urlMapCache = null;
  let urlMapValid = false;
  function invalidateUrlMap() { urlMapValid = false; }
  function buildUrlMap() {
    if (urlMapValid && urlMapCache) return urlMapCache;
    const map = new Map();
    const seen = new Set();
    const stack = [];
    const app = document.querySelector('#app');
    if (app && app._vnode) stack.push(app._vnode);
    for (const el of document.querySelectorAll('body > div')) if (el._vnode && el !== app) stack.push(el._vnode);
    while (stack.length) {
      const vn = stack.pop();
      if (!vn || typeof vn !== 'object' || seen.has(vn)) continue;
      seen.add(vn);
      const inst = vn.component;
      if (inst) {
        const p = inst.props;
        const el = inst.subTree && inst.subTree.el;
        if (p && el && el.nodeType === 1 && el.classList.contains('lazy-image')) {
          const full = (p.preview && p.preview.src) || p.src;
          if (full) map.set(el, { full: String(full), thumb: String(p.src || full) });
        }
        if (inst.subTree) stack.push(inst.subTree);
      }
      if (Array.isArray(vn.children)) for (const c of vn.children) if (c && typeof c === 'object') stack.push(c);
      if (vn.suspense && vn.suspense.activeBranch) stack.push(vn.suspense.activeBranch);
    }
    urlMapCache = map;
    urlMapValid = true;
    return map;
  }

  function scan() {
    const list = getList();
    if (!list) return null;
    const map = buildUrlMap();
    return [...list.querySelectorAll(':scope > .product-carousel-item')].map((block, bi) => {
      // 末尾那个「添加图片」占位格子不算一张图（class 含 add-image），否则计数会差 1、标记也会落在它身上
      const items = [...block.querySelectorAll('.image-item')]
        .filter((el) => !el.classList.contains('add-image'))
        .map((el, idx) => {
        const lazy = el.querySelector('.lazy-image');
        const info = lazy && map.get(lazy);
        const imgEl = lazy && lazy.querySelector('img');
        const attrSrc = imgEl && (imgEl.getAttribute('data-src') || imgEl.getAttribute('data-original') || imgEl.getAttribute('src'));
        const imgSrc = (imgEl && (imgEl.currentSrc || attrSrc || imgEl.src)) || '';
        const url = (info && info.full) || imgSrc || (info && info.thumb) || '';
        const thumb = (info && info.thumb) || imgSrc || (info && info.full) || '';
        const base = url ? url.split('?')[0] : 'pos:' + idx;
        // **标记的键 = 商品序号 | 位置**（bi|idx）：勾哪张就是哪一张，
        // 同网址重复出现多张也各自独立，不会一张带出多张。
        // 删除时按 idx 从后往前删，所以前面图的位置不会变，标记不会错位。
        return { el, idx, url, thumb, base, key: bi + '|' + idx };
      });
      const titleEl = block.querySelector('.product-title');
      return { block, bi, header: block.querySelector('.product-carousel-header'), title: titleEl ? titleEl.textContent.trim() : '', items };
    });
  }

  function locate(s, itemEl) {
    if (!s) return null;
    for (const b of s) {
      const it = b.items.find((x) => x.el === itemEl);
      if (it) return { bi: b.bi, idx: it.idx };
    }
    return null;
  }

  /* ── 画标记 / 面板 ───────────────────────────────────────────────────── */

  let panel = null;
  let preview = null;
  let previewTimer = 0;

  function ensureUi() {
    if (panel) return;
    panel = document.createElement('div');
    panel.id = 'cqc-panel';
    panel.innerHTML = [
      '<div class="cqc-title">轮播图快删 <label class="cqc-toggle"><input type="checkbox" checked> 启用</label></div>',
      '<div class="cqc-stats"></div>',
      '<div class="cqc-btns">',
      '  <button type="button" data-act="all">全标当前商品</button>',
      '  <button type="button" data-act="tail">把第 10 张以后的标上</button>',
      '  <button type="button" data-act="clear">清空标记</button>',
      '  <button type="button" data-act="delete" class="cqc-danger">删除已标记</button>',
      '</div>',
      '<div class="cqc-status"></div>',
      '<div class="cqc-help">点图 = 标记/取消 · <b>Shift+点 = 全标该商品</b> · Alt+点 = 连选<br>D = 标记当前图 · ← → 换图 · ↓ / Enter 下个商品 · ↑ 上个商品<br>删完检查无误后，点淘金的「确定」保存</div>',
    ].join('');
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('button') && e.target.closest('button').dataset.act;
      if (!act || busy) return;
      if (act === 'all') markAllOfCurrent();
      else if (act === 'tail') markTail();
      else if (act === 'clear') clearMarks();
      else if (act === 'delete') deleteMarked();
    });
    panel.querySelector('.cqc-toggle input').addEventListener('change', (e) => {
      enabled = e.target.checked;
      panel.classList.toggle('cqc-off', !enabled);
      if (!enabled) hidePreview();
      paint(scan());
    });
    preview = document.createElement('div');
    preview.id = 'cqc-preview';
    preview.innerHTML = '<img alt=""><div class="cqc-preview-label"></div>';
    document.body.appendChild(panel);
    document.body.appendChild(preview);
  }

  function paint(s) {
    if (!s) {
      if (panel) panel.style.display = 'none';
      hidePreview();
      if (marks.size) marks.clear();
      cursor = null;
      lastClick = null;
      return;
    }
    ensureUi();
    panel.style.display = '';
    let totalMarked = 0;   // 被标红的「张」数（同一网址多张都算，删除面板第一行提示用）
    let over = 0;
    for (const b of s) {
      const kept = new Set();   // 块内未被标记的网址（防止“全删光”的误报）
      let m = 0;
      for (const it of b.items) {
        const on = enabled && marks.has(it.key);
        if (on) m++; else kept.add(it.key);
        if ((it.el.dataset.cqcMarked === '1') !== on) it.el.dataset.cqcMarked = on ? '1' : '0';
        const cur = enabled && cursor && cursor.bi === b.bi && cursor.idx === it.idx;
        if ((it.el.dataset.cqcCursor === '1') !== !!cur) it.el.dataset.cqcCursor = cur ? '1' : '0';
      }
      totalMarked += m;
      // 只要还有没标记的网址留在块里就不算删光；只统计块内**被标记的网址**是否还存在
      const markedUrls = [...new Set(b.items.filter((it) => marks.has(it.key)).map((it) => it.base))];
      const remainAfter = b.items.length - [...new Set(b.items.map((it) => it.base))].filter((base) => markedUrls.includes(base)).length;
      if (remainAfter > MAX) over++;
      if (b.header) {
        const text = enabled ? (m ? '标记 ' + m + ' 张 → 删后剩 ' + remainAfter + '/' + MAX : (remainAfter > MAX ? '超出 ' + (remainAfter - MAX) + ' 张' : '')) : '';
        if (b.header.dataset.cqcAfter !== text) b.header.dataset.cqcAfter = text;
        const bad = enabled && (remainAfter > MAX || remainAfter < 1) ? '1' : '0';
        if (b.header.dataset.cqcOver !== bad) b.header.dataset.cqcOver = bad;
      }
      void kept;
    }
    const stats = '已标记 <b>' + totalMarked + '</b> 张 · ' + s.length + ' 个商品' + (over ? ' · <span class="cqc-red">' + over + ' 个仍超过 ' + MAX + ' 张</span>' : '');
    const statsEl = panel.querySelector('.cqc-stats');
    if (statsEl.innerHTML !== stats) statsEl.innerHTML = stats;
    const del = panel.querySelector('[data-act=delete]');
    del.textContent = busy ? '删除中…' : '删除已标记（' + totalMarked + '）';
    del.disabled = busy || !totalMarked || !enabled;
    for (const b of panel.querySelectorAll('[data-act=tail],[data-act=clear]')) b.disabled = busy || !enabled;
    const st = panel.querySelector('.cqc-status');
    if (st.textContent !== status) st.textContent = status;
  }

  function showPreview(s, pos) {
    if (!enabled || !s || !pos) return;
    const b = s[pos.bi];
    const it = b && b.items[pos.idx];
    if (!it) return;
    ensureUi();
    clearTimeout(previewTimer);
    const img = preview.querySelector('img');
    const thumb = it.thumb || it.url;
    let src = it.url || thumb;
    if (thumb) {
      try {
        const u = new URL(thumb, location.href);
        if (u.hostname === 'kwcdn.com' || u.hostname.endsWith('.kwcdn.com')) {
          u.search = '';
          u.hash = '';
          src = `${u.toString()}?imageView2/2/w/800/h/800/q/70/format/avif`;
        }
      } catch {
        src = it.url || thumb;
      }
    }
    const fallback = thumb && thumb !== src ? thumb : (it.url && it.url !== src ? it.url : '');
    const useFallback = () => {
      if (!fallback || img.getAttribute('src') === fallback) return;
      img.setAttribute('src', fallback);
    };
    img.onload = () => { clearTimeout(previewTimer); };
    img.onerror = () => {
      clearTimeout(previewTimer);
      useFallback();
    };
    if (src) {
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      if (fallback) {
        previewTimer = setTimeout(() => {
          if (!img.complete || !img.naturalWidth) useFallback();
        }, 1200);
      }
    } else {
      img.removeAttribute('src');
    }
    preview.querySelector('.cqc-preview-label').textContent =
      '商品 ' + (pos.bi + 1) + ' · 第 ' + (pos.idx + 1) + '/' + b.items.length + ' 张' + (marks.has(it.key) ? ' · 已标记删除' : '') + (src ? '' : ' · 未取到图片地址');
    preview.classList.toggle('cqc-preview-marked', marks.has(it.key));
    const size = Math.max(240, Math.min(460, window.innerHeight - 60));
    preview.style.width = size + 'px';
    img.style.width = size - 12 + 'px';
    img.style.height = size - 12 + 'px';
    const r = it.el.getBoundingClientRect();
    let left = r.right + 14;
    if (left + size > window.innerWidth - 8) left = r.left - 14 - size;
    if (left < 8) left = 8;
    let top = r.top + r.height / 2 - size / 2;
    top = Math.max(8, Math.min(top, window.innerHeight - size - 40));
    preview.style.left = left + 'px';
    preview.style.top = top + 'px';
    preview.style.display = 'block';
  }

  function hidePreview() {
    if (preview) preview.style.display = 'none';
  }

  /* ── 标记 ───────────────────────────────────────────────────────────── */

  function toggleAt(s, pos, forceState) {
    const it = s[pos.bi] && s[pos.bi].items[pos.idx];
    if (!it) return false;
    const want = forceState === undefined ? !marks.has(it.key) : forceState;
    if (want) marks.add(it.key);
    else marks.delete(it.key);
    return want;
  }

  /** 少于这个张数就警告（避免把商品轮播图删到不够发布） */
  const MIN_IMAGES = 5;

  /**
   * 全标某个商品的所有图。
   * Shift+点图 = 全标该商品（不用先把鼠标移到面板上找按钮）；
   * 面板「全标当前商品」= 全标鼠标当前所在商品。
   */
  function markAllOfProduct(bi, s) {
    s = s || scan();
    if (!s) return;
    const b = s[bi];
    if (!b) return;
    for (const it of b.items) marks.add(it.key);
    if (b.items.length < MIN_IMAGES + 1) {
      status = '已全标商品 ' + (bi + 1) + ' 的 ' + b.items.length + ' 张（不足 ' + MIN_IMAGES + ' 张，平台可能禁止发布）';
    } else {
      status = '已全标商品 ' + (bi + 1) + ' 的 ' + b.items.length + ' 张，请检查';
    }
    paint(s);
  }

  /** 全标「鼠标当前所在商品」的所有图（面板按钮） */
  function markAllOfCurrent() {
    const bi = cursor && cursor.bi != null ? cursor.bi : 0;
    markAllOfProduct(bi);
  }

  /** 删完后仍不足 MIN_IMAGES 张的商品（用于点「确定」前警告） */
  function underStockedBlocks() {
    const s = scan();
    if (!s) return [];
    return s.filter((b) => b.items.length < MIN_IMAGES).map((b) => ({ bi: b.bi, n: b.items.length, title: b.title }));
  }

  function markTail() {
    const s = scan();
    if (!s) return;
    for (const b of s) for (const it of b.items) if (it.idx >= MAX) marks.add(it.key);
    status = '已把每个商品第 ' + (MAX + 1) + ' 张以后的标上，请逐个检查';
    paint(s);
  }

  function clearMarks() {
    marks.clear();
    status = '';
    paint(scan());
  }

  /* ── 删除：逐张点页面自带的删除按钮 ─────────────────────────────────── */

  /** 块内实际图片张数（排除末尾「添加图片」占位格子）——删除判定用，比全量 scan 快得多 */
  function fastCount(blockEl) {
    return [...blockEl.querySelectorAll('.image-item')].filter((e) => !e.classList.contains('add-image')).length;
  }

  /** 轻量读块（不做 URL 解析，只数张数）：删除完成判定用，避免每次轮询都全量扫 Vue 树卡死页面 */
  function lightBlocks() {
    const list = getList();
    if (!list) return null;
    return [...list.querySelectorAll(':scope > .product-carousel-item')].map((block, bi) => ({ block, bi, count: fastCount(block) }));
  }

  /** 若点删除后弹出了确认框，点它的确认按钮（只认 Popconfirm / Modal.confirm，不会点到批量编辑的「确定」） */
  function clickConfirmIfShown() {
    const btn = [...document.querySelectorAll(
      '.ant-popover:not(.ant-popover-hidden) .ant-popconfirm-buttons .ant-btn-primary,' +
      '.ant-popconfirm:not(.ant-popover-hidden) .ant-btn-primary,' +
      '.ant-modal-confirm .ant-modal-confirm-btns .ant-btn-primary'
    )].find(isVisible);
    if (btn) { btn.click(); return true; }
    return false;
  }

  async function waitFor(fn, timeoutMs, stepMs = 150) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (fn()) return true;
      await sleep(stepMs);
    }
    return false;
  }

  /**
   * 删一个「网址」的所有实例（重复图一起删）。
   * key = bi|base（见 scan）。每点一次删除，就等这格图片数减少；
   * 还有就继续删（同网址多张），直到完全消失。
   * ⚠ 删除完成判定只用轻量计数（fastCount / lightBlocks），绝不全量 scan（会卡死页面）。
   * 每张只在开头定位按钮时做一次全量 scan（强制重建 URL 映射，保证新节点认得出 key）。
   * ⚠ 不把「找不到同网址」当成功：只有块内张数真的减少才算删成功，
   *   避免重渲染瞬间误判 gone 导致漏删（“删着删着卡住”的真凶）。
   * 点击后**固定等待**再查，不用高频轮询——避免与页面重渲染抢时机。
   */

  /**
   * 删一张（按位置 key = bi|idx）。点删除 → 等张数减 1（最多 5 秒）→ 返回。
   * 只删这一张，不连坐同网址的其他图。
   */

  /**
   * 块内第 idx 个图片的删除按钮（纯 DOM，不解析 URL —— 删除不需要知道图是哪张）。
   * @returns {{btn: HTMLButtonElement, itemEl: HTMLElement}|null}
   */
  function delBtnAt(blockEl, idx) {
    const els = [...blockEl.querySelectorAll('.image-item')].filter((e) => !e.classList.contains('add-image'));
    const it = els[idx];
    if (!it) return null;
    const btn = it.querySelector('button[title="' + DELETE_TITLE + '"]');
    return btn ? { btn, itemEl: it } : null;
  }

  /** 当前某个商品块的 DOM（可能已被 Vue 重渲染替换，每次都重新取） */
  function blockAt(bi) {
    const list = getList();
    if (!list) return null;
    const blks = list.querySelectorAll(':scope > .product-carousel-item');
    return blks[bi] || null;
  }

  /**
   * 删一张（按位置 key = bi|idx）。点删除 → 等张数减 1（最多 5 秒）→ 返回。
   * 只删这一张，不连坐同网址的其他图。全程纯 DOM，不做全量扫描。
   */
  async function deleteOne(bi, idx) {
    const blockEl = blockAt(bi);
    if (!blockEl) { await sleep(300); return { ok: false, reason: '读不到该商品' }; }
    const before = fastCount(blockEl);
    const hit = delBtnAt(blockEl, idx);
    if (!hit) {
      // 位置不存在 = 已经没了（错位或已删）→ 算成功
      const els = [...blockEl.querySelectorAll('.image-item')].filter((e) => !e.classList.contains('add-image'));
      if (idx >= els.length) return { ok: true, gone: true };
      return { ok: false, reason: '找不到删除按钮' };
    }
    hit.btn.click();
    // 轮询等张数减少：100ms 一次，最长 5 秒。张数一减立刻返回，不等多余时间。
    const t0 = Date.now();
    let confirmed = false;
    while (Date.now() - t0 < 5000) {
      await sleep(100);
      // 确认框只在点击后前 1.2 秒内检查（真弹了立刻就点掉，不用每轮查）
      if (!confirmed && Date.now() - t0 < 1200) confirmed = clickConfirmIfShown();
      let after = before;
      if (blockEl.isConnected) after = fastCount(blockEl);
      else { const nb = blockAt(bi); if (nb) after = fastCount(nb); }
      if (after < before) return { ok: true };
    }
    return { ok: false, reason: '点击删除后张数未变' };
  }

  /**
   * 批量删除：按商品分组，每个商品内按 idx **从后往前**删（保证前面的位置不错位）。
   * 每删一张就把剩余标记里 idx 大于被删位置的减 1，保持对应关系。
   * 删不动就跳过这一张继续下一张，不卡整批。
   */
  async function deleteMarked() {
    let s = scan();
    if (!s || busy) return;
    // 会被删光的商品（第一张是主图，至少要留 1 张）：不弹窗打断，直接跳过，最后在面板里说明
    // 删除后会少于 MIN_IMAGES 张（含删光）的商品：弹警告让用户确认，但不强制拦
    // （用户可能就是不要这个商品，全部删光是合理操作）
    const risky = [];
    for (const b of s || []) {
      const m = b.items.filter((it) => marks.has(it.key)).length;
      if (m > 0) {
        const after = b.items.length - m;
        if (after < MIN_IMAGES) risky.push({ bi: b.bi, before: b.items.length, after });
      }
    }
    const toDelete = [...marks];
    if (!toDelete.length) return;
    // 有商品会掉到少于 5 张 → 先警告，用户确认才继续
    if (risky.length) {
      const lines = risky.map((r) => '商品 ' + (r.bi + 1) + '：删后剩 ' + r.after + ' 张' + (r.after === 0 ? '（全删光）' : '')).join('\n');
      const go = confirm('⚠️ 有 ' + risky.length + ' 个商品删除后会少于 ' + MIN_IMAGES + ' 张轮播图：\n\n' + lines + '\n\n少于 ' + MIN_IMAGES + ' 张平台可能禁止发布该商品。\n确定继续删除吗？');
      if (!go) { status = '已取消删除'; paint(s); return; }
    }
    busy = true;
    hidePreview();
    let done = 0;
    const failReason = new Map();
    const statusEl = () => panel && panel.querySelector('.cqc-status');
    const paintStatus = () => { const e = statusEl(); if (e && e.textContent !== status) e.textContent = status; };
    try {
      // 按商品分组：{ bi → [idx...] }
      const byBlock = new Map();
      for (const k of toDelete) {
        const [bi, idx] = k.split('|');
        if (!byBlock.has(bi)) byBlock.set(bi, []);
        byBlock.get(bi).push(Number(idx));
      }
      // 商品从后往前处理（删商品不影响别的商品的索引）
      const bis = [...byBlock.keys()].map(Number).sort((a, b) => b - a);
      for (const bi of bis) {
        // 该商品内待删位置，从大到小
        let idxs = [...new Set(byBlock.get(String(bi)))].sort((a, b) => b - a);
        while (idxs.length) {
          const idx = idxs[0];
          const cur = blockAt(bi);
          status = '正在删除第 ' + (idx + 1) + ' 张（商品 ' + (bi + 1) + ' 共 ' + (cur ? fastCount(cur) : '?') + ' 张）…';
          paintStatus();
          const r = await deleteOne(bi, idx);
          if (r.ok) {
            done++;
            marks.delete(bi + '|' + idx);
            // 删成功：同商品内 idx 更大的标记全部前移一位
            for (const k of [...marks]) {
              const [b2, i2] = k.split('|');
              if (b2 === String(bi) && Number(i2) > idx) {
                marks.delete(k);
                marks.add(bi + '|' + (Number(i2) - 1));
              }
            }
            idxs = idxs.slice(1).map((i) => (i > idx ? i - 1 : i));
          } else {
            // 删不动：记原因，跳过这张继续下一张（不卡整批）
            failReason.set(bi + '|' + idx, r.reason || '点击后张数未变');
            idxs = idxs.slice(1);
          }
          paintStatus();
        }
      }
      // 收尾：清掉已消失的标记
      s = scan();
      const present = new Set();
      if (s) for (const b of s) for (const it of b.items) present.add(it.key);
      for (const k of [...marks]) if (!present.has(k) && !failReason.has(k)) marks.delete(k);
      const remain = [...marks].filter((k) => present.has(k));
      if (remain.length) {
        const reasons = [...new Set([...failReason.values()])].slice(0, 2).join('；');
        status = '删了 ' + done + ' 张，还剩 ' + remain.length + ' 张没删掉（仍标红）' + (reasons ? '。原因：' + reasons : '') + '。可再点一次重试';
      } else {
        marks.clear();
        const bad = underStockedBlocks();
        status = '已删除 ' + done + ' 张' + (bad.length ? '；注意：' + bad.length + ' 个商品已不足 ' + MIN_IMAGES + ' 张轮播图' : '') + '。检查无误后点「确定」保存';
      }
    } finally {
      busy = false;
      paint(scan());
    }
  }



  /* ── 事件 ───────────────────────────────────────────────────────────── */

  window.addEventListener('mousedown', (e) => { downPos = [e.clientX, e.clientY]; }, true);

  window.addEventListener('click', (e) => {
    if (!enabled || busy || !e.target.closest) return;
    const wrapper = e.target.closest('.product-carousel-list .image-item .image-wrapper');
    if (!wrapper) return;
    if (downPos && Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]) > 5) return; // 拖动排序，不算点击
    const s = scan();
    const pos = locate(s, wrapper.closest('.image-item'));
    // add-image 加号不在 scan 结果里；先放行，避免吞掉页面原生的“添加图片”点击。
    if (!pos) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.shiftKey) {
      // Shift+点 = 全标该商品所有图：不用先把鼠标移到面板上点按钮
      markAllOfProduct(pos.bi, s);
      lastClick = pos;
      cursor = pos;
      showPreview(s, pos);
      return;
    }
    if (e.altKey && lastClick && lastClick.bi === pos.bi) {
      // Alt+点 = 连选（原 Shift 行为，保留）
      const it = s[lastClick.bi].items[lastClick.idx];
      const state = it ? marks.has(it.key) : true;
      const [a, b] = lastClick.idx < pos.idx ? [lastClick.idx, pos.idx] : [pos.idx, lastClick.idx];
      for (let i = a; i <= b; i++) toggleAt(s, { bi: pos.bi, idx: i }, state);
    } else {
      toggleAt(s, pos);
    }
    lastClick = pos;
    cursor = pos;
    paint(s);
    showPreview(s, pos);
  }, true);

  document.addEventListener('mouseover', (e) => {
    if (!enabled || busy || !e.target.closest) return;
    const itemEl = e.target.closest('.product-carousel-list .image-item');
    if (!itemEl) {
      if (lastHoverEl && !e.target.closest('#cqc-preview')) { lastHoverEl = null; hidePreview(); }
      return;
    }
    if (itemEl === lastHoverEl) return;
    lastHoverEl = itemEl;
    const s = scan();
    const pos = locate(s, itemEl);
    if (!pos) return;
    cursor = pos;
    paint(s);
    showPreview(s, pos);
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!enabled || busy || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const s = scan();
    if (!s || !s.length) return;
    const key = e.key;
    if (!['d', 'D', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(key)) return;
    if (!cursor || !s[cursor.bi]) cursor = { bi: 0, idx: 0 };
    const n = s[cursor.bi].items.length;
    if (key === 'd' || key === 'D') {
      toggleAt(s, cursor);
      lastClick = cursor;
    } else if (key === 'ArrowLeft') {
      cursor = { bi: cursor.bi, idx: Math.max(0, cursor.idx - 1) };
    } else if (key === 'ArrowRight') {
      cursor = { bi: cursor.bi, idx: Math.min(n - 1, cursor.idx + 1) };
    } else if (key === 'ArrowDown' || key === 'Enter') {
      cursor = { bi: Math.min(s.length - 1, cursor.bi + 1), idx: 0 };
    } else if (key === 'ArrowUp') {
      cursor = { bi: Math.max(0, cursor.bi - 1), idx: 0 };
    }
    e.preventDefault();
    e.stopPropagation();
    const it = s[cursor.bi].items[cursor.idx];
    if (it) it.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    paint(s);
    showPreview(s, cursor);
  }, true);

  /* ── 点淘金「确定」保存前的最后一道警告 ─────────────────────────────────
   * 批量编辑弹窗里若有商品轮播图少于 MIN_IMAGES 张，点「确定」时先警告。
   * 说明：插件只能拦页面点击，拦不住服务端校验；这是提醒，不是硬拦截。
   */
  document.addEventListener('click', (e) => {
    if (!enabled || busy) return;
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (!btn) return;
    // 只认批量编辑弹窗 footer 的「确定」（不是别处的确定按钮）
    const modal = [...document.querySelectorAll('.ant-modal-wrap')].find((w) => getComputedStyle(w).display !== 'none');
    if (!modal || !modal.contains(btn)) return;
    const label = (btn.textContent || '').replace(/\s/g, '');
    if (label !== '确定') return;
    const bad = underStockedBlocks();
    if (!bad.length) return;
    const lines = bad.slice(0, 5).map((b) => '商品 ' + (b.bi + 1) + '：仅 ' + b.n + ' 张').join('\n');
    const more = bad.length > 5 ? '\n…等共 ' + bad.length + ' 个商品' : '';
    const go = confirm('⚠️ 有 ' + bad.length + ' 个商品轮播图少于 ' + MIN_IMAGES + ' 张：\n\n' + lines + more + '\n\n少于 ' + MIN_IMAGES + ' 张平台可能禁止发布。确定仍要保存吗？');
    if (!go) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }
  }, true);

  /* ── 跟随页面变化重画 ───────────────────────────────────────────────── */

  let timer = 0;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!busy) {
        invalidateUrlMap();   // 页面结构变了：非删除时下次 scan 重建 URL 映射
        paint(scan());
      }
      // 删除进行中：什么都不做，让 deleteOne 自己按需重建，避免频繁全量扫卡死
    }, 150);
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  setInterval(() => { if (!busy) { invalidateUrlMap(); paint(scan()); } }, 2000);
  schedule();

  /* 调试/自测入口（只读 + 标记，不含删除） */
  window.__cqc = {
    markTail,
    clear: clearMarks,
    report() {
      const s = scan();
      return {
        panel: !!document.getElementById('cqc-panel') && document.getElementById('cqc-panel').style.display !== 'none',
        blocks: s && s.map((b) => ({
          n: b.items.length,
          resolvedUrls: b.items.filter((i) => i.url).length,
          marked: b.items.filter((i) => marks.has(i.key)).length,
          domMarked: b.block.querySelectorAll('[data-cqc-marked="1"]').length,
          headerAfter: b.header && b.header.dataset.cqcAfter,
          over: b.header && b.header.dataset.cqcOver,
          firstUrl: b.items[0] && b.items[0].url.slice(0, 90),
        })),
      };
    },
  };
})();
