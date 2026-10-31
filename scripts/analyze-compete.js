(async () => {
  const js = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('.js')))];
  const target = js.find((u) => u.includes('product-compete'));
  if (!target) return JSON.stringify({ error: 'not found' });
  const t = await (await fetch(target)).text();
  const apis = [...new Set((t.match(/["'`](\/[a-zA-Z0-9_\-]{4,130})["'`]/g) || []).map((s) => s.slice(1, -1)))];
  // 找 PriceComparing 相关
  const pc = [...new Set((t.match(/PriceComparing[A-Za-z]*/g) || []))];
  return JSON.stringify({ size: t.length, apiCount: apis.length, priceApis: apis.filter((a) => /price|compar/i.test(a)), pcClasses: pc }, null, 1);
})()
