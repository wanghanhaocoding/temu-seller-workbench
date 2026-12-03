// Temu 卖家后台 · 发起图片更新页：鼠标停在图片格子上按 Ctrl+V（或把图片拖到格子上），
// 自动走「素材中心 → 本地上传 → 选中刚传的图 → 确认」，图就填进这一格。不会点「提交」。
// 跑在页面主世界（MAIN）：上传组件会用 input.click() 打开系统选文件框，这里拦下来直接把图片塞给它。
(() => {
  if (window.__tmPasteUpload__) return;
  window.__tmPasteUpload__ = true;

  const PAGE_RE = /\/goods\/images-edit/;
  const TRIGGER = '素材中心';
  const log = (...a) => console.log('[粘贴上传]', ...a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/\s+/g, '');
  const onPage = () => PAGE_RE.test(location.pathname);
  const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0
    && getComputedStyle(el).visibility !== 'hidden';
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)}MB`;

  async function waitFor(fn, timeout, step = 200) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }

  // 文字恰好是 text 的最内层可见元素
  function byText(root, text, sel = 'a,span,div,button,p,label') {
    if (!root) return [];
    return [...root.querySelectorAll(sel)].filter((el) => norm(el.textContent) === text
      && ![...el.children].some((c) => norm(c.textContent) === text) && visible(el));
  }

  // ---------- 拦截选文件框：把粘贴的图片直接交给上传组件 ----------
  let pending = null; // { file, used }
  const isFileInput = (el) => el instanceof HTMLInputElement && el.type === 'file';
  function feed(input) {
    if (!pending || pending.used) return false;
    pending.used = true;
    const dt = new DataTransfer();
    dt.items.add(pending.file);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    log('已把图片交给上传组件', input);
    return true;
  }
  const nativeClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...args) {
    if (isFileInput(this) && pending && !pending.used) { feed(this); return undefined; }
    return nativeClick.apply(this, args);
  };
  if (HTMLInputElement.prototype.showPicker) {
    const nativePicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function (...args) {
      if (isFileInput(this) && pending && !pending.used) { feed(this); return undefined; }
      return nativePicker.apply(this, args);
    };
  }
  // 通过 <label> 触发的选文件框不走 click()：在捕获阶段拦住默认行为
  window.addEventListener('click', (e) => {
    if (isFileInput(e.target) && pending && !pending.used) {
      e.preventDefault();
      const input = e.target;
      setTimeout(() => feed(input), 0);
    }
  }, true);

  // ---------- 素材中心弹窗 / 图片格子 ----------
  // 弹窗：含「本地上传」且往上能找到「确认」「取消」两个按钮的容器
  function findModal() {
    for (const link of byText(document, '本地上传')) {
      let el = link.parentElement;
      for (let i = 0; el && i < 15; i++, el = el.parentElement) {
        const names = [...el.querySelectorAll('button')].map((b) => norm(b.textContent));
        if (names.includes('确认') && names.includes('取消')) return { modal: el, upload: link };
      }
    }
    return null;
  }
  let modalCache = { t: 0, v: null };
  function getModal(fresh) {
    if (fresh || Date.now() - modalCache.t > 500) modalCache = { t: Date.now(), v: findModal() };
    return modalCache.v;
  }

  // 页面上（弹窗外）空格子里的「素材中心」按钮
  function triggers(root = document) {
    const m = getModal()?.modal;
    return byText(root, TRIGGER).filter((el) => !(m && m.contains(el)) && !el.closest('a[href]'));
  }

  // 鼠标所在的格子：表格里取所在 td；不是表格就往上找不太大的、只含 1 个「素材中心」的容器
  function slotFrom(el) {
    if (!(el instanceof Element)) return null;
    const m = getModal()?.modal;
    if (m && m.contains(el)) return null;
    const td = el.closest('td');
    if (td) return triggers(td).length === 1 ? td : null;
    for (let i = 0; el && el !== document.body && i < 5; i++, el = el.parentElement) {
      if (el.getBoundingClientRect().height > 250) break;
      if (triggers(el).length === 1) return el;
    }
    return null;
  }

  let hoverSlot = null;
  function mark(slot) {
    if (slot === hoverSlot) return;
    if (hoverSlot) {
      hoverSlot.style.outline = hoverSlot.__tmOutline || '';
      hoverSlot.style.outlineOffset = hoverSlot.__tmOffset || '';
    }
    hoverSlot = slot;
    if (slot) {
      slot.__tmOutline = slot.style.outline;
      slot.__tmOffset = slot.style.outlineOffset;
      slot.style.outline = '2px dashed #fb7701';
      slot.style.outlineOffset = '-2px';
    }
  }

  // 这一格的图片要求：从格子往上找表头提示，如「宽高比例为1:1且>800px，小于2M」
  function rulesFor(slot) {
    let el = slot;
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      const t = norm(el.textContent);
      if (!t.includes('宽高比例') && !/小于\d+(\.\d+)?M/i.test(t)) continue;
      const ratio = t.match(/宽高比例为?(\d+)[:：](\d+)/);
      const min = t.match(/>(\d+)px/i);
      const max = t.match(/小于(\d+(?:\.\d+)?)M/i);
      return {
        ratio: ratio ? [+ratio[1], +ratio[2]] : null,
        minPx: min ? +min[1] : 0,
        maxBytes: max ? +max[1] * 1024 * 1024 : 0,
      };
    }
    return {};
  }

  const stamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };

  // 按这一格的要求检查；格式不是 PNG/JPG 或超过大小上限时转 JPG 压缩
  async function prepare(raw, rules, step) {
    const bmp = await createImageBitmap(raw).catch(() => null);
    if (!bmp) throw new Error('读不了这张图片');
    const { width: w, height: h } = bmp;
    try {
      if (rules.ratio) {
        const [a, b] = rules.ratio;
        if (Math.abs(w / h - a / b) > 0.01) throw new Error(`图片是 ${w}×${h}，这一格要求宽高比 ${a}:${b}`);
      }
      if (rules.minPx && Math.min(w, h) < rules.minPx) throw new Error(`图片是 ${w}×${h}，这一格要求大于 ${rules.minPx}px`);
      let blob = raw;
      let type = raw.type;
      if (!['image/png', 'image/jpeg'].includes(type) || (rules.maxBytes && raw.size > rules.maxBytes)) {
        step('压缩图片…');
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, w, h);
        g.drawImage(bmp, 0, 0);
        for (const q of [0.92, 0.85, 0.75, 0.6]) {
          blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
          if (!rules.maxBytes || blob.size <= rules.maxBytes) break;
        }
        type = 'image/jpeg';
        if (rules.maxBytes && blob.size > rules.maxBytes) {
          throw new Error(`压到 JPG 60% 质量还有 ${mb(blob.size)}，超过这一格 ${mb(rules.maxBytes)} 的上限`);
        }
      }
      const name = `粘贴-${stamp()}`;
      const ext = type === 'image/png' ? 'png' : 'jpg';
      log(`准备上传 ${name}.${ext}：${w}×${h}，${mb(blob.size)}`, rules);
      return { file: new File([blob], `${name}.${ext}`, { type }), name };
    } finally {
      bmp.close();
    }
  }

  // 弹窗里的素材卡片：从每个「裁剪」往上找到够高的卡片容器
  function cards(m) {
    const out = [];
    for (const el of byText(m, '裁剪')) {
      let c = el.parentElement;
      for (let i = 0; c && c !== m && i < 6; i++, c = c.parentElement) {
        if (c.getBoundingClientRect().height >= 120) break;
      }
      if (c && c !== m && !out.includes(c)) out.push(c);
    }
    return out;
  }
  const cardKey = (c) => norm(c.textContent);
  function findNewCard(m, name, before) {
    const list = cards(m);
    const hit = list.find((c) => (c.textContent || '').includes(name)
      || [...c.querySelectorAll('[title]')].some((t) => t.title.includes(name)));
    if (hit) return hit;
    // 名字对不上时（平台没用文件名当素材名）：列表第一张是上传前没有的，就当它是
    const first = list[0];
    return first && !before.has(cardKey(first)) ? first : null;
  }
  function selectedCount(m) {
    const hit = norm(m?.textContent).match(/已选(\d+)个/);
    return hit ? +hit[1] : -1;
  }
  function confirmButton(m) {
    return [...(m?.querySelectorAll('button') || [])].find((b) => norm(b.textContent) === '确认');
  }
  const usable = (b) => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !/disabled/i.test(b.className);

  /* ── 上传途中弹出的确认框：自动点确认 ─────────────────────────────────
   * 典型例子：这一格之前传过图，或同一张素材已在别的规格用过时，平台会弹一个
   * 「是否继续/替换」的确认框。弹窗在等图流里，不点它就卡住，所以上传期间自动点。
   * 安全边界：
   *   · 只在「粘贴上传」流程进行中才点（autoConfirmOn），平时一律不碰；
   *   · 绝不点素材中心弹窗自己的「确认」（那是选完图才该点的按钮）；
   *   · 只点文本在白名单里、且没禁用的按钮（确定/确认/继续/替换/是/覆盖）。
   */
  let autoConfirmOn = false;
  let autoConfirmTimer = 0;
  const CONFIRM_WORDS = /^(确定|确认|继续|继续上传|替换|是|同意|覆盖|好的|允许|使用已有|应用|我知道了|我已知晓|仍要上传|继续应用)$/;
  const CANCEL_WORDS = /^(取消|关闭|否|暂不|跳过|放弃|稍后|不用了)$/;
  const DIALOG_SEL = '.ant-modal-confirm, .ant-popconfirm, [role=dialog], [role=alertdialog], .ant-modal, [class*=dialog], [class*=Dialog], [class*=modal], [class*=Modal], [class*=MDL_], [class*=PP_]';

  const seenDialogs = new Set();

  /** 当前可见的弹窗容器，由内到外（先看最内层那个，避免点到外层弹窗的按钮） */
  function dialogScopes() {
    const all = [...document.querySelectorAll(DIALOG_SEL)].filter(visible);
    return all.sort((a, b) => {
      if (a === b) return 0;
      if (a.contains(b)) return 1;      // a 包着 b → b 优先
      if (b.contains(a)) return -1;
      return a.getBoundingClientRect().width - b.getBoundingClientRect().width; // 小的（更内层）优先
    });
  }

  /**
   * 找一个该自动点的按钮。
   * 素材中心弹窗**内部**弹出的确认框也要点（那个才是挡流程的），只避开素材中心自己那个 footer 的「确认」。
   */
  function findAutoConfirm() {
    const main = getModal()?.modal || null;
    const mainConfirm = confirmButton(main);
    for (const scope of dialogScopes()) {
      if (main && scope === main) continue;
      for (const b of scope.querySelectorAll('button')) {
        if (b === mainConfirm || (mainConfirm && mainConfirm.contains(b))) continue;
        if (!visible(b) || !usable(b)) continue;
        const t = norm(b.textContent);
        if (!t || CANCEL_WORDS.test(t)) continue;
        const primary = /primary|danger/i.test(String(b.className));
        if (!primary && !CONFIRM_WORDS.test(t)) continue;
        return { btn: b, text: t, scope };
      }
    }
    return null;
  }

  /** 把看到的弹窗按钮记一次控制台（自测/排查用：没自动点时看看到底是什么文案） */
  function logDialogsOnce() {
    for (const scope of dialogScopes()) {
      const labels = [...scope.querySelectorAll('button')].filter(visible).map((b) => norm(b.textContent)).filter(Boolean);
      if (!labels.length) continue;
      const key = norm(scope.textContent).slice(0, 120) + ' ## ' + labels.join('/');
      if (seenDialogs.has(key)) continue;
      seenDialogs.add(key);
      log('看到弹窗：' + norm(scope.textContent).slice(0, 150) + ' ｜按钮：' + labels.join(' / '));
    }
  }

  function tickAutoConfirm() {
    if (!autoConfirmOn) return;
    logDialogsOnce();
    const hit = findAutoConfirm();
    if (!hit) return;
    const label = norm(hit.scope.textContent).slice(0, 80);
    log('自动点了弹窗按钮：' + hit.text + (label ? '（弹窗：' + label + '）' : ''));
    hit.btn.click();
  }

  function setAutoConfirm(on) {
    autoConfirmOn = on;
    if (on && !autoConfirmTimer) {
      autoConfirmTimer = setInterval(() => { try { tickAutoConfirm(); } catch { /* 单次失败不影响流程 */ } }, 300);
    } else if (!on && autoConfirmTimer) {
      clearInterval(autoConfirmTimer);
      autoConfirmTimer = 0;
    }
  }

  function dropOnto(el, file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
  }

  async function upload(raw, slot, step) {
    let opened = getModal(true);
    let prepared;
    if (opened) {
      prepared = await prepare(raw, {}, step);
    } else {
      if (!slot) {
        const all = triggers();
        if (all.length !== 1) {
          throw new Error(all.length ? '先把鼠标停在要填的那一格上，再按 Ctrl+V' : '这一页没有空的图片格（已有图的格子请先点 × 删掉）');
        }
        slot = slotFrom(all[0]) || all[0].parentElement;
      }
      const trig = triggers(slot)[0];
      if (!trig) throw new Error('这一格已经有图了，先点 × 删掉再粘贴');
      prepared = await prepare(raw, rulesFor(slot), step);
      step('打开素材中心…');
      trig.click();
      opened = await waitFor(() => getModal(true), 8000);
      if (!opened) throw new Error('点了「素材中心」但没等到弹窗');
    }
    const { file, name } = prepared;

    await waitFor(() => cards(getModal(true)?.modal).length > 0, 3000);
    let m = getModal(true).modal;
    const before = new Set(cards(m).map(cardKey));
    const selBefore = Math.max(0, selectedCount(m));

    step('本地上传中…');
    pending = { file, used: false };
    getModal(true).upload.click();
    if (!(await waitFor(() => pending.used, 1500))) {
      // 点「本地上传」没触发选文件框：直接找文件输入框，再不行就找拖拽区
      m = getModal(true)?.modal;
      const inputs = [...document.querySelectorAll('input[type=file]')].filter((i) => !i.disabled);
      const input = inputs.find((i) => m && m.contains(i)) || inputs[inputs.length - 1];
      if (input) {
        log('「本地上传」没打开选文件框，改为直接填文件输入框');
        feed(input);
      } else {
        const zone = [...document.querySelectorAll('div,span,p')].reverse()
          .find((el) => visible(el) && /拖拽|拖到|拖动/.test(el.textContent || '') && el.children.length < 6);
        if (!zone) throw new Error('点了「本地上传」，但没找到能放图片的地方');
        log('改为把图片拖进拖拽区', zone);
        pending.used = true;
        dropOnto(zone, file);
      }
    }
    await sleep(1200);
    const startBtn = [...document.querySelectorAll('button')]
      .find((b) => visible(b) && /^(开始上传|确认上传|确定上传)$/.test(norm(b.textContent)) && usable(b));
    if (startBtn) { log('点了', norm(startBtn.textContent)); startBtn.click(); }

    step('等素材中心处理完…');
    let card = null;
    let lastRefresh = Date.now();
    const end = Date.now() + 90000;
    while (!card && Date.now() < end) {
      await sleep(700);
      m = getModal(true)?.modal;
      if (!m) throw new Error('素材中心弹窗被关掉了');
      card = findNewCard(m, name, before);
      if (!card && Date.now() - lastRefresh > 3000) {
        byText(m, '刷新')[0]?.click();
        lastRefresh = Date.now();
      }
    }
    if (!card) throw new Error(`90 秒内没在素材中心列表里看到刚传的「${name}」（可能还在处理，或被平台拒了，看看页面上有没有红色提示）`);
    log('找到刚传的图', card);

    step('选中刚传的图…');
    card.scrollIntoView({ block: 'center' });
    await sleep(200);
    const picked = () => {
      const mm = getModal(true)?.modal;
      const n = selectedCount(mm);
      return n >= 0 ? n > selBefore : usable(confirmButton(mm));
    };
    const box = card.querySelector('input[type=checkbox],[role=checkbox]');
    for (const el of [box, card.firstElementChild, card].filter(Boolean)) {
      el.click();
      if (await waitFor(picked, 1200)) break;
    }
    if (!picked()) throw new Error('图已经传上去了，但没能自动选中，请在弹窗里手动点它再点「确认」');

    step('确认…');
    const ok = confirmButton(getModal(true)?.modal);
    if (!usable(ok)) throw new Error('「确认」按钮是灰的，请看看弹窗里的提示');
    ok.click();
    if (!(await waitFor(() => !getModal(true), 5000))) throw new Error('点了「确认」但弹窗没关，请看看弹窗里的提示');
    if (slot && slot.isConnected && !(await waitFor(() => !slot.isConnected || !triggers(slot).length, 5000))) {
      log('弹窗已关，但这一格看起来还是空的');
    }
  }

  // ---------- 提示 ----------
  function toast(text, kind, ms = 4000) {
    const t = document.createElement('div');
    t.textContent = text;
    Object.assign(t.style, {
      position: 'fixed', right: '24px', bottom: '190px', zIndex: 2147483647, maxWidth: '380px',
      padding: '10px 14px', borderRadius: '6px', whiteSpace: 'pre-line', fontSize: '13px', color: '#fff',
      background: { ok: '#389e0d', warn: '#d46b08', info: '#1677ff' }[kind] || '#1677ff',
      boxShadow: '0 2px 8px rgba(0,0,0,.25)',
    });
    document.body.appendChild(t);
    if (ms) setTimeout(() => t.remove(), ms);
    return t;
  }

  let busy = false;
  async function start(files, slot) {
    if (busy) { toast('上一张还在上传，请稍等', 'warn'); return; }
    busy = true;
    setAutoConfirm(true);
    const tip = toast('准备上传…', 'info', 0);
    try {
      if (files.length > 1) log(`一次给了 ${files.length} 张，只传第 1 张`);
      await upload(files[0], slot, (s) => { tip.textContent = s; log(s); });
      tip.remove();
      toast(files.length > 1 ? `已填入这一格（一次只传 1 张，其余 ${files.length - 1} 张没传）` : '已填入这一格，提交前请检查一下', 'ok');
    } catch (err) {
      tip.remove();
      log('失败', err);
      toast(`没填进去：${err.message}\n（按 F12 在控制台看「[粘贴上传]」开头的日志）`, 'warn', 10000);
    } finally {
      setAutoConfirm(false);
      pending = null;
      busy = false;
      mark(null);
    }
  }

  const imagesOf = (list) => [...(list || [])].filter((f) => f.type.startsWith('image/'));

  document.addEventListener('mouseover', (e) => {
    if (!onPage() || busy) return;
    mark(slotFrom(e.target));
  }, true);

  document.addEventListener('paste', (e) => {
    if (!onPage()) return;
    const files = imagesOf(e.clipboardData?.files);
    if (!files.length) return;
    const t = e.target;
    if (t instanceof Element && t.closest('input,textarea,[contenteditable]:not([contenteditable=false])')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    start(files, hoverSlot);
  }, true);

  document.addEventListener('dragover', (e) => {
    if (!e.isTrusted || !onPage() || busy || !e.dataTransfer?.types?.includes('Files')) return;
    const slot = slotFrom(e.target);
    mark(slot);
    if (slot) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  }, true);

  document.addEventListener('drop', (e) => {
    if (!e.isTrusted || !onPage() || busy) return;
    const slot = slotFrom(e.target);
    const files = imagesOf(e.dataTransfer?.files);
    if (!slot || !files.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    start(files, slot);
  }, true);
})();
