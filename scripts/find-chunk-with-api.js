(async () => {
  const js = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('.js')))];
  const hits = [];
  for (const u of js) {
    try {
      const t = await (await fetch(u)).text();
      if (t.includes('searchForSupplier') || t.includes('PriceComparing')) {
        hits.push({ u: u.split('/').pop(), size: t.length });
      }
    } catch {}
  }
  return JSON.stringify({ jsCount: js.length, hits }, null, 1);
})()
