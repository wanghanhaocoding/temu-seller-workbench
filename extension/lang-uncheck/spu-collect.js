/**
 * 「图片/视频更新任务」列表页 · 采集当前页 SPU
 *
 * 干什么：把当前这一页表格里的商品行读成结构化清单（SPU / 分类 / 货号 / SKC /
 * 素材问题 / 更新状态 / 失败原因 / 任务时间），支持复制与导出 CSV/JSON。
 *
 * 只读：不改页面、不点任何按钮（除了它自己的浮层），不发网络请求。
 *
 * 解析规则写在纯函数里（`parseCells` / `parseRowText`），不碰 DOM —— 这样能用 `vm`
 * 离线测试（见 scripts/verify-spu-collect.mjs）。DOM 那一段只在浏览器里跑。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.__spuCollect = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SPU_RE = /SPU[:：]\s*(\d+)/;
  const SKC_RE = /SKC[：:]\s*(\d+)/;
  const CATEGORY_RE = /货品分类[:：]\s*([^\s]+)/;
  const SKU_NO_RE = /货号[:：]\s*(\S+)/;
  const STATUS_WORDS = ['待更新', '更新中', '待发布', '待确认', '已完成'];

  const tidy = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  /** 更新状态原文 → 归一化；认不出返回 unknown（不猜） */
  function normalizeStatus(text) {
    const t = tidy(text);
    if (!t) return 'unknown';
    return STATUS_WORDS.find((w) => t.includes(w)) || 'unknown';
  }

  /** 只要 SPU（给「一键复制 SPU 列表」用） */
  function extractSpu(text) {
    const m = String(text == null ? '' : text).match(SPU_RE);
    return m ? m[1] : null;
  }

  /**
   * 一行表格 → 结构化商品。
   *
   * 列序（2026-12-01 实测）：勾选 | 商品信息 | 素材语言类型 | 是否要模拍 | 素材信息 |
   * 素材问题 | 更新状态 | 失败原因 | 任务生成时间 | 操作
   *
   * 不按固定下标取，而是先找到含 `SPU:` 的那一格再按偏移取其余列 —— 有无勾选列、
   * 列宽怎么变都不会错位。取不到 SPU 就返回 null（不编造）。
   */
  function parseCells(cells) {
    const list = (Array.isArray(cells) ? cells : []).map(tidy);
    const infoIdx = list.findIndex((c) => SPU_RE.test(c));
    if (infoIdx < 0) return null;

    const info = list[infoIdx];
    const get = (off) => list[infoIdx + off] || '';
    const skuNoRaw = (info.match(SKU_NO_RE) || [])[1] || null;

    return {
      spu: (info.match(SPU_RE) || [])[1],
      category: (info.match(CATEGORY_RE) || [])[1] || null,
      skuNo: skuNoRaw && skuNoRaw !== '-' ? skuNoRaw : null,
      language: get(1) || null,
      needMockup: get(2) === '是',
      skc: (get(3).match(SKC_RE) || [])[1] || null,
      problem: get(4) || null,
      statusRaw: get(5) || null,
      status: normalizeStatus(get(5)),
      failReason: get(6) && get(6) !== '-' ? get(6) : null,
      createdAt: get(7) || null,
    };
  }

  /** 退化路径：整行没有规整单元格时，从整行文本里抠 SPU 与状态（够用即可，不装全） */
  function parseRowText(text) {
    const t = tidy(text);
    const spu = extractSpu(t);
    if (!spu) return null;
    return {
      spu,
      category: (t.match(CATEGORY_RE) || [])[1] || null,
      skuNo: null,
      language: null,
      needMockup: false,
      skc: (t.match(SKC_RE) || [])[1] || null,
      problem: null,
      statusRaw: null,
      status: normalizeStatus(t),
      failReason: null,
      createdAt: null,
    };
  }

  /** 批量解析 + 按 SPU 去重（保留首次出现顺序） */
  function parseRows(rows) {
    const out = [];
    const seen = new Set();
    for (const row of rows || []) {
      const parsed = row && row.cells ? parseCells(row.cells) : parseRowText(row && row.text);
      if (!parsed || seen.has(parsed.spu)) continue;
      seen.add(parsed.spu);
      out.push(parsed);
    }
    return out;
  }

  /** 导出 CSV（带 BOM，Excel 打开不乱码） */
  function toCsv(items) {
    const head = ['SPU', '分类', '货号', 'SKC', '素材问题', '更新状态', '失败原因', '任务生成时间'];
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [head.map(esc).join(',')];
    for (const it of items || []) {
      lines.push([
        it.spu, it.category, it.skuNo, it.skc, it.problem, it.statusRaw || it.status, it.failReason, it.createdAt,
      ].map(esc).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  return { SPU_RE, STATUS_WORDS, normalizeStatus, extractSpu, parseCells, parseRowText, parseRows, toCsv };
});

/* ── 下面只在浏览器里执行（vm 测试时没有 document，直接跳过）────────── */
(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  if (window.__spuCollectReady) return;
  if (!/\/material\/image-task/.test(location.pathname)) return;
  window.__spuCollectReady = true;

  const api = window.__spuCollect;
  const BTN_ID = 'spu-collect-btn';
  const PANEL_ID = 'spu-collect-panel';
  let items = [];

  const tidy = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  /** 读当前页表格行：优先用真实 <table>，退化到「按 SPU 文本找行容器」 */
  function readRows() {
    const rows = [];
    for (const tr of document.querySelectorAll('table tr')) {
      const cells = [...tr.children].map((td) => td.innerText || '');
      if (!cells.some((c) => api.SPU_RE.test(c))) continue;
      rows.push({ cells });
    }
    if (rows.length) return rows;

    // 非 table 布局：找所有「直接含 SPU 文本」的最内层元素，往上找行容器
    for (const el of document.querySelectorAll('div,li,section')) {
      const t = tidy(el.textContent);
      if (!api.SPU_RE.test(t)) continue;
      if ([...el.children].some((c) => api.SPU_RE.test(tidy(c.textContent)))) continue;
      let box = el;
      for (let i = 0; i < 5 && box.parentElement; i += 1, box = box.parentElement) {
        if (box.getBoundingClientRect().height > 260) break;
      }
      rows.push({ text: tidy(box.textContent) });
    }
    return rows;
  }

  function render() {
    const box = document.getElementById(PANEL_ID);
    if (!box) return;
    const list = box.querySelector('.spu-list');
    list.textContent = '';
    box.querySelector('.spu-meta').textContent = items.length
      ? `本页 ${items.length} 个 SPU`
      : '没识别到 SPU —— 确认当前页是「图片/视频更新任务」且有数据行';
    for (const it of items) {
      const line = document.createElement('div');
      line.className = 'spu-line';
      const bad = it.problem || it.failReason;
      line.innerHTML = '';
      const a = document.createElement('b');
      a.textContent = it.spu;
      line.appendChild(a);
      const rest = document.createElement('span');
      rest.textContent = ` · ${it.category || '-'} · ${it.statusRaw || it.status}`
        + (it.skc ? ` · SKC ${it.skc}` : '')
        + (bad ? ` · ⚠ ${tidy(bad).slice(0, 40)}` : '');
      line.appendChild(rest);
      list.appendChild(line);
    }
  }

  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  }

  async function copySpus() {
    const text = items.map((i) => i.spu).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      window.__spuCollectToast?.(`已复制 ${items.length} 个 SPU`);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); window.__spuCollectToast?.(`已复制 ${items.length} 个 SPU`); }
      catch { window.__spuCollectToast?.('复制失败，请用「导出 CSV」'); }
      ta.remove();
    }
  }

  function collect() {
    items = api.parseRows(readRows());
    render();
    return items;
  }

  function mount() {
    if (document.getElementById(BTN_ID)) return;

    const style = document.createElement('style');
    style.textContent = `
#${BTN_ID}{position:fixed;left:12px;bottom:56px;z-index:2147483646;font:13px/1.5 system-ui,sans-serif;
  background:#7c3aed;color:#fff;border:none;border-radius:8px;padding:8px 12px;cursor:pointer;
  box-shadow:0 2px 10px rgba(0,0,0,.25)}
#${PANEL_ID}{position:fixed;left:12px;bottom:100px;z-index:2147483646;width:520px;max-height:60vh;
  overflow:auto;font:12px/1.6 system-ui,sans-serif;background:#fff;color:#222;border:1px solid #d9d9d9;
  border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.18);display:none}
#${PANEL_ID} .spu-head{display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:8px 10px;background:#7c3aed;color:#fff;border-radius:9px 9px 0 0}
#${PANEL_ID} .spu-head b{font-size:13px}
#${PANEL_ID} .spu-head button{all:unset;cursor:pointer;padding:0 6px;opacity:.9}
#${PANEL_ID} .spu-body{padding:8px 10px 12px}
#${PANEL_ID} .spu-meta{color:#666;margin-bottom:6px}
#${PANEL_ID} .spu-row{display:flex;gap:6px;margin-bottom:8px}
#${PANEL_ID} .spu-row button{flex:1;padding:6px 8px;border:1px solid #7c3aed;background:#f5f0ff;
  color:#5b21b6;border-radius:6px;cursor:pointer;font-size:12px}
#${PANEL_ID} .spu-list{max-height:34vh;overflow:auto;border-top:1px dashed #eee;padding-top:6px}
#${PANEL_ID} .spu-line{padding:2px 0;border-bottom:1px dotted #f3f3f3}
#${PANEL_ID} .spu-toast{position:fixed;left:12px;bottom:150px;background:#111;color:#fff;
  padding:6px 10px;border-radius:6px;z-index:2147483647;font-size:12px;opacity:.92}
`;
    document.head.appendChild(style);

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = '采集本页 SPU';
    btn.addEventListener('click', () => {
      collect();
      document.getElementById(PANEL_ID).style.display = 'block';
    });

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div class="spu-head"><b>本页 SPU</b><button class="spu-close" title="关闭">✕</button></div>
      <div class="spu-body">
        <div class="spu-meta"></div>
        <div class="spu-row">
          <button class="spu-copy">复制 SPU 列表</button>
          <button class="spu-csv">导出 CSV</button>
          <button class="spu-json">导出 JSON</button>
        </div>
        <div class="spu-list"></div>
      </div>`;

    document.body.appendChild(btn);
    document.body.appendChild(panel);

    panel.querySelector('.spu-close').onclick = () => { panel.style.display = 'none'; };
    panel.querySelector('.spu-copy').onclick = copySpus;
    panel.querySelector('.spu-csv').onclick = () => {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      download(`spu-${stamp}.csv`, api.toCsv(items), 'text/csv;charset=utf-8');
    };
    panel.querySelector('.spu-json').onclick = () => {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      download(`spu-${stamp}.json`, JSON.stringify(items, null, 1), 'application/json');
    };

    window.__spuCollectToast = (msg) => {
      const t = document.createElement('div');
      t.className = 'spu-toast';
      t.textContent = msg;
      document.body.appendChild(t);
      setTimeout(() => t.remove(), 2500);
    };

    console.log('[SPU采集] 就绪：点左下角「采集本页 SPU」');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
