(async () => {
  const targets = [
    '/static/temu-sca-goods/product-create-stock.6dba1d5d.chunk.js',
  ];
  const out = {};

  const findApis = (text) => {
    const re = /["'`](\/[a-zA-Z0-9_\-]{4,120})["'`]/g;
    const set = new Set();
    let m;
    while ((m = re.exec(text))) set.add(m[1]);
    return [...set];
  };

  for (const u of targets) {
    try {
      const r = await fetch(u);
      const t = await r.text();
      const apis = findApis(t);
      out[u] = {
        size: t.length,
        totalPaths: apis.length,
        stockApis: apis.filter((a) => /stock|inventory/i.test(a)),
        priceApis: apis.filter((a) => /price|nuclear/i.test(a)),
        sample: t.slice(0, 200),
      };
    } catch (e) {
      out[u] = { error: String(e) };
    }
  }
  return JSON.stringify(out, null, 1);
})()
