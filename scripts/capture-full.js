(async () => {
  const out = [];
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    const opt = args[1] || {};
    const rec = {
      url: String(url).replace(/^https?:\/\/[^/]+/, ''),
      method: opt.method || 'GET',
      headers: opt.headers ? Object.fromEntries(Object.entries(opt.headers)) : null,
      body: opt.body ? String(opt.body).slice(0, 800) : null,
    };
    const res = await origFetch.apply(this, args);
    if (/stock|inventory/i.test(String(url))) {
      try { rec.resp = (await res.clone().text()).slice(0, 600); } catch {}
      out.push(rec);
    }
    return res;
  };
  window.__stockCalls = out;
  return 'hooked';
})()
