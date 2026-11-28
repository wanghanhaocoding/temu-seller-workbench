// Temu 卖家后台 · 发起图片更新页：一键取消「素材语言」里除英语以外的所有勾选。
// 只模拟用户点击复选框，不点「提交」。页面是单页应用，所以按网址定时显示/隐藏按钮。
(() => {
  const PAGE_RE = /\/goods\/images-edit/;
  const BTN_ID = '__lang_uncheck_btn__';
  // 以「英语」开头的都保留：英语、英语 (中东市场)、英语（英国市场）
  const keep = (text) => text.replace(/\s+/g, '').startsWith('英语');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/\s+/g, '');

  // 找到「素材语言」那一行：从这个文字节点往上找，第一个包含 ≥5 个复选框的祖先
  function findLangRow() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (norm(node.textContent).replace(/^\*/, '') !== '素材语言') continue;
      let el = node.parentElement;
      for (let i = 0; el && i < 8; i++, el = el.parentElement) {
        if (el.querySelectorAll('input[type=checkbox],[role=checkbox]').length >= 5) return el;
      }
    }
    return null;
  }

  // 每个语言项：可点击的外层（label 优先）、显示文字、是否勾选、是否禁用
  function items(row) {
    return [...row.querySelectorAll('input[type=checkbox],[role=checkbox]')].map((box) => {
      const wrap = box.closest('label') || box.parentElement?.parentElement || box;
      const cls = (el) => (typeof el?.className === 'string' ? el.className : '');
      const checked = box.checked === true || box.getAttribute('aria-checked') === 'true'
        || /(^|[-_\s])checked/i.test(cls(box.parentElement) + ' ' + cls(wrap));
      const disabled = box.disabled === true || box.getAttribute('aria-disabled') === 'true'
        || /disabled/i.test(cls(box.parentElement) + ' ' + cls(wrap));
      return { box, wrap, text: (wrap.innerText || wrap.textContent || '').trim(), checked, disabled };
    });
  }

  // 取消勾选可能弹「确认取消该语言素材」之类的对话框：只在对话框/气泡确认框里找「确定/确认」
  function confirmDialog() {
    const scopes = document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=MDL_],[class*=opconfirm],[class*=PP_]');
    for (const scope of scopes) {
      if (!scope.offsetParent && getComputedStyle(scope).position !== 'fixed') continue;
      const btn = [...scope.querySelectorAll('button')].find((b) => /^(确定|确认)$/.test(norm(b.textContent)) && b.offsetParent);
      if (btn) { btn.click(); return true; }
    }
    return false;
  }

  async function run(btn) {
    const row = findLangRow();
    if (!row) { alert('没找到「素材语言」这一行，页面可能还没加载完。'); return; }
    btn.disabled = true;
    const done = [];
    const failed = new Set();
    // 每点一次都重新读：点完页面可能整行重绘
    for (let i = 0; i < 40; i++) {
      const target = items(row).find((it) => it.checked && !it.disabled && !keep(it.text) && !failed.has(it.text));
      if (!target) break;
      btn.textContent = `取消中：${target.text}`;
      target.wrap.click();
      await sleep(250);
      if (confirmDialog()) await sleep(300);
      const after = items(row).find((it) => it.text === target.text);
      if (after?.checked) failed.add(target.text); else done.push(target.text);
    }
    btn.disabled = false;
    btn.textContent = '只留英语';
    const msg = [`已取消 ${done.length} 个：${done.join('、') || '无'}`];
    if (failed.size) msg.push(`没取消掉：${[...failed].join('、')}（可能需要手动处理弹窗）`);
    console.log('[只留英语]', msg.join('；'));
    toast(msg.join('\n'), failed.size > 0);
  }

  function toast(text, warn) {
    const t = document.createElement('div');
    t.textContent = text;
    Object.assign(t.style, {
      position: 'fixed', right: '24px', bottom: '140px', zIndex: 2147483647, maxWidth: '360px',
      padding: '10px 14px', borderRadius: '6px', whiteSpace: 'pre-line', fontSize: '13px',
      color: '#fff', background: warn ? '#d46b08' : '#389e0d', boxShadow: '0 2px 8px rgba(0,0,0,.25)',
    });
    document.body.appendChild(t);
    setTimeout(() => t.remove(), warn ? 8000 : 4000);
  }

  function ensureButton() {
    const existing = document.getElementById(BTN_ID);
    if (!PAGE_RE.test(location.pathname)) { existing?.remove(); return; }
    if (existing || !document.body) return;
    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = '只留英语';
    btn.title = '取消「素材语言」里除英语以外的所有勾选（不会提交）';
    Object.assign(btn.style, {
      position: 'fixed', right: '24px', bottom: '90px', zIndex: 2147483647,
      padding: '10px 16px', border: 'none', borderRadius: '6px', cursor: 'pointer',
      fontSize: '14px', color: '#fff', background: '#fb7701', boxShadow: '0 2px 8px rgba(0,0,0,.25)',
    });
    btn.addEventListener('click', () => run(btn));
    document.body.appendChild(btn);
  }

  ensureButton();
  setInterval(ensureButton, 1000);
})();
