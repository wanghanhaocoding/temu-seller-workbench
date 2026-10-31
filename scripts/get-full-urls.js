(() => {
  const all = performance.getEntriesByType('resource').map((e) => e.name);
  const js = all.filter((n) => n.includes('.js'));
  const stock = js.filter((n) => /stock|price/i.test(n));
  return JSON.stringify({ total: js.length, stockRelated: stock, allJs: js.slice(0, 8) }, null, 1);
})()
