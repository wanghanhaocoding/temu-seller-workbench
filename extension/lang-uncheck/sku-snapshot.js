/**
 * SKU 图更新 · 第 0 步：页面结构快照
 *
 * 为什么需要它：本功能要「扒轮播图 → 判尺码 → 回填 SKU 图」，但 Temu 后台那两个页面
 * （/material/image-task、/goods/images-edit）是内部 SPA，DOM 结构没有契约、也没抓过包。
 * 凭猜测写选择器等于赌，赌错的代价是往线上填错图。所以先只做**只读快照**：
 * 把页面上的图片、表格、文本、可能的内嵌初始状态全量倒出来，确认结构后再写抓取与回填。
 *
 * 硬约束：本脚本**不点击任何按钮、不改任何输入**，只读 DOM 并下载一个 JSON 文件。
 * 下载落盘位置由浏览器的下载目录决定（默认 Downloads）。
 *
 * 输出形状（sku-snapshot-*.json）：
 *   { capturedAt, url, title, viewport, images[], tables[], globals{}, text }
 *   · images[]  —— 每个 <img>：src / 名称 / 原始尺寸 / 渲染尺寸 / 最近的行文本 / DOM 路径
 *   · tables[]  —— 每个 <table>：表头与各行的单元格文本
 *   · globals{} —— 常见 SPA 初始状态全局量（若有，优先读它比抠 DOM 稳）
 *   · text      —— 主内容区纯文本（兜底：哪怕结构认不出来，文本里也有货号、尺码、状态）
 */
(function () {
  if (window.__SKU_SNAPSHOT_READY__) return;
  window.__SKU_SNAPSHOT_READY__ = true;

  const BTN_ID = 'sku-snapshot-btn';
  const LOG_ID = 'sku-snapshot-log';
  // 单张图/单个全局量超过这个体积就不原样塞进去，改为记录「被截断 + 结构摘要」
  const MAX_GLOBAL_CHARS = 1_500_000;

  /** 取元素的简短 DOM 路径（tag + 前两个 class），用于确认选择器 */
  function pathOf(el) {
    const parts = [];
    let cur = el;
    for (let i = 0; i < 6 && cur && cur.tagName; i++) {
      const tag = cur.tagName.toLowerCase();
      const cls = (cur.className && typeof cur.className === 'string' ? cur.className : '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((c) => `.${c}`)
        .join('');
      parts.unshift(tag + cls);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  /** 图片所在的「行」文本：向上找第一个文本长度合适的祖先，避免整页文本 */
  function rowTextOf(el) {
    let cur = el.parentElement;
    for (let i = 0; i < 8 && cur; i++) {
      const t = (cur.innerText || '').replace(/\s+/g, ' ').trim();
      if (t.length >= 6 && t.length <= 400) return t;
      cur = cur.parentElement;
    }
    return '';
  }

  function safeStringify(value) {
    try {
      const s = JSON.stringify(value);
      if (s == null) return null;
      if (s.length <= MAX_GLOBAL_CHARS) return { json: s };
      return { truncated: true, chars: s.length, preview: s.slice(0, 20000) };
    } catch (e) {
      return { error: String(e && e.message) };
    }
  }

  function collectImages() {
    const seen = new Set();
    const out = [];
    for (const img of document.images) {
      const src = img.currentSrc || img.src || '';
      if (!src || src.startsWith('data:') || seen.has(src)) continue;
      seen.add(src);
      const r = img.getBoundingClientRect();
      out.push({
        src,
        alt: img.alt || '',
        title: img.title || '',
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        width: Math.round(r.width),
        height: Math.round(r.height),
        rowText: rowTextOf(img),
        path: pathOf(img),
      });
      if (out.length >= 600) break;
    }
    return out;
  }

  function collectTables() {
    return [...document.querySelectorAll('table')].slice(0, 12).map((table) => ({
      path: pathOf(table),
      headers: [...table.querySelectorAll('thead th')].map((th) => (th.innerText || '').trim()),
      rows: [...table.querySelectorAll('tbody tr')].slice(0, 80).map((tr) => ({
        cells: [...tr.children].map((td) => (td.innerText || '').replace(/\s+/g, ' ').trim()),
        images: [...tr.querySelectorAll('img')].map((img) => img.currentSrc || img.src).filter(Boolean),
      })),
    }));
  }

  /**
   * 结构轮廓：把主内容区的元素树压平成「tag / class / 文字 / 尺寸」清单。
   *
   * 为什么需要：images/tables 拿不到「按钮」——而「预览图这格到底怎么换图」恰恰取决于
   * 它是按钮、图标、还是可点的缩略图。有了轮廓，不用反复让我猜，也不用你贴日志。
   * 只收「有信息量」的节点（有直接文字 / 是按钮或图 / class 像图或按钮容器），并限量。
   */
  function collectOutline(limit = 1500) {
    const out = [];
    const TAG_OK = /^(DIV|SPAN|BUTTON|A|IMG|TD|TH|LABEL|P|LI|I|SVG|INPUT)$/;
    const CLS_HINT = /img|pic|thumb|photo|cover|banner|preview|upload|btn|button|icon|material|sku|mat/i;
    const walk = (el, depth) => {
      if (out.length >= limit || depth > 14 || !el || el.nodeType !== 1) return;
      const tag = el.tagName;
      if (!TAG_OK.test(tag)) {
        for (const c of el.children) walk(c, depth);
        return;
      }
      const ownText = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const cls = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '');
      const interesting = !!ownText || tag === 'BUTTON' || tag === 'IMG' || tag === 'INPUT' || CLS_HINT.test(cls);
      if (interesting) {
        const r = el.getBoundingClientRect();
        out.push({
          d: depth,
          tag,
          cls: cls.slice(0, 90),
          text: (ownText || '').slice(0, 30),
          aria: el.getAttribute('aria-label') || el.getAttribute('title') || '',
          src: tag === 'IMG' ? (el.currentSrc || el.src || '').split('?')[0] : '',
          box: `${Math.round(r.width)}x${Math.round(r.height)}@${Math.round(r.left)},${Math.round(r.top)}`,
          n: el.children.length,
        });
      }
      if (out.length >= limit) return;
      for (const c of el.children) walk(c, depth + 1);
    };
    const root = document.querySelector('main') || document.body;
    walk(root, 0);
    return out;
  }

  function collectGlobals() {
    const names = [
      '__INITIAL_PROPS__', '__INITIAL_STATE__', '__PRELOADED_STATE__',
      '__NEXT_DATA__', '__NUXT__', '__STORE__', '__APP_STATE__',
    ];
    const out = {};
    for (const n of names) {
      if (window[n] === undefined) continue;
      out[n] = safeStringify(window[n]);
    }
    return out;
  }

  function mainText() {
    const root = document.querySelector('main')
      || document.querySelector('.ant-layout-content')
      || document.body;
    return (root.innerText || '').slice(0, 400000);
  }

  function buildSnapshot() {
    return {
      capturedAt: new Date().toISOString(),
      url: location.href,
      title: document.title,
      viewport: { width: innerWidth, height: innerHeight },
      images: collectImages(),
      tables: collectTables(),
      outline: collectOutline(),
      globals: collectGlobals(),
      text: mainText(),
    };
  }

  function download(snapshot) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const page = location.pathname.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '') || 'page';
    const name = `sku-snapshot-${page}-${stamp}.json`;
    const blob = new Blob([JSON.stringify(snapshot, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return name;
  }

  function log(msg) {
    const box = document.getElementById(LOG_ID);
    if (!box) return;
    const line = document.createElement('div');
    line.textContent = msg;
    box.appendChild(line);
    while (box.childElementCount > 6) box.removeChild(box.firstChild);
    console.log('[SKU快照]', msg);
  }

  function run() {
    try {
      log('正在读取页面…');
      const snapshot = buildSnapshot();
      const name = download(snapshot);
      log(`已导出 ${name}`);
      log(`图片 ${snapshot.images.length} 张 · 表格 ${snapshot.tables.length} 个 · 结构 ${snapshot.outline.length} 节点`);
      log('把这个文件路径发我即可。');
    } catch (e) {
      log(`失败：${e && e.message}`);
    }
  }

  function mount() {
    if (document.getElementById(BTN_ID)) return;
    const wrap = document.createElement('div');
    wrap.style.cssText = [
      'position:fixed', 'left:12px', 'bottom:12px', 'z-index:2147483647',
      'font:13px/1.5 system-ui,sans-serif', 'background:#1677ff', 'color:#fff',
      'padding:8px 10px', 'border-radius:8px', 'box-shadow:0 2px 10px rgba(0,0,0,.25)',
      'max-width:360px', 'user-select:none',
    ].join(';');

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = '抓取快照（只读）';
    btn.style.cssText = 'all:unset;cursor:pointer;font-weight:600;padding:2px 4px;';
    btn.addEventListener('click', run);

    const box = document.createElement('div');
    box.id = LOG_ID;
    box.style.cssText = 'margin-top:4px;font-size:12px;opacity:.92;max-height:110px;overflow:auto;';

    wrap.appendChild(btn);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
