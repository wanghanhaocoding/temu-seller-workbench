(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { steps: [] };

  // 记录所有请求
  if (!window.__cap) {
    window.__cap = [];
    const of = window.fetch;
    window.fetch = async function (...a) {
      const u = typeof a[0] === 'string' ? a[0] : a[0]?.url;
      const o = a[1] || {};
      const rec = { url: String(u).replace(/^https?:\/\/[^/]+/, ''), m: o.method || 'GET', b: o.body ? String(o.body).slice(0, 600) : null };
      const res = await of.apply(this, a);
      if (/stock|route|warehouse/i.test(String(u))) {
        try { rec.r = (await res.clone().text()).slice(0, 400); } catch {}
        window.__cap.push(rec);
      }
      return res;
    };
    const oo = XMLHttpRequest.prototype.open;
    const os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); this.__m = m; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      if (this.__u && /stock|route|warehouse/i.test(this.__u)) {
        window.__cap.push({ url: this.__u.replace(/^https?:\/\/[^/]+/, ''), m: this.__m, b: b ? String(b).slice(0, 600) : null });
      }
      return os.apply(this, arguments);
    };
  }
  window.__cap.length = 0;

  // 找「批量填写」按钮并点击
  const btn = [...document.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === '批量填写');
  if (!btn) { out.steps.push('未找到批量填写按钮'); return JSON.stringify(out); }
  btn.click();
  out.steps.push('已点击批量填写');
  await sleep(3000);

  // dump 弹窗
  const dlg = document.querySelector('[class*=modal],[class*=Modal],[class*=drawer],[class*=Drawer],[class*=dialog]');
  out.dialogText = dlg ? dlg.innerText.slice(0, 800) : '(无弹窗)';
  out.dialogExists = !!dlg;
  out.inputs = [...document.querySelectorAll('input,textarea,select')]
    .filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => ({ tag: e.tagName, type: e.type, ph: e.placeholder, accept: e.accept }));
  out.buttons = dlg ? [...dlg.querySelectorAll('button')].map((b) => (b.innerText || '').trim()).filter(Boolean) : [];

  await sleep(2000);
  out.requests = window.__cap;
  return JSON.stringify(out, null, 1);
})()
