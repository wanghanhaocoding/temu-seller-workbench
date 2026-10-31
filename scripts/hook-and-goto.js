(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!window.__cap) {
    window.__cap = [];
    const of = window.fetch;
    window.fetch = async function (...a) {
      const u = typeof a[0] === 'string' ? a[0] : a[0]?.url;
      const o = a[1] || {};
      const res = await of.apply(this, a);
      if (/price|nuclear|compete/i.test(String(u))) {
        const rec = { url: String(u).replace(/^https?:\/\/[^/]+/, ''), m: o.method || 'GET', b: o.body ? String(o.body).slice(0, 400) : null };
        try { rec.r = (await res.clone().text()).slice(0, 300); } catch {}
        window.__cap.push(rec);
      }
      return res;
    };
    const oo = XMLHttpRequest.prototype.open;
    const os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); this.__m = m; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      if (this.__u && /price|nuclear|compete/i.test(this.__u)) {
        const rec = { url: this.__u.replace(/^https?:\/\/[^/]+/, ''), m: this.__m, b: b ? String(b).slice(0, 400) : null };
        this.addEventListener('load', () => { try { rec.r = String(this.responseText).slice(0, 300); } catch {} });
        window.__cap.push(rec);
      }
      return os.apply(this, arguments);
    };
  }
  window.__cap.length = 0;
  await sleep(500);
  return 'hooked';
})()
