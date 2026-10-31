(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__full = [];
  const of = window.fetch;
  window.fetch = async function (...a) {
    const u = typeof a[0] === 'string' ? a[0] : a[0]?.url;
    if (/PriceComparing/i.test(String(u))) window.__full.push({ url: String(u), m: (a[1] || {}).method || 'GET' });
    return of.apply(this, a);
  };
  const oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = (function (os) {
    return function (b) {
      if (this.__u && /PriceComparing/i.test(this.__u)) window.__full.push({ url: this.__u, m: this.__m });
      return os.apply(this, arguments);
    };
  })(XMLHttpRequest.prototype.send);
  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); this.__m = m; return oo.apply(this, arguments); };

  // 触发一次查询
  location.href = 'https://agentseller.temu.com/newon/compete-manager';
  await sleep(1000);
  return 'hooked';
})()
