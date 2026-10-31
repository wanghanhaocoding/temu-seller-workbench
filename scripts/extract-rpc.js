(async () => {
  const js = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('product-compete')))];
  const t = await (await fetch(js[0])).text();
  const i = t.indexOf('searchForSupplier');
  const seg = i >= 0 ? t.slice(Math.max(0, i - 400), i + 400) : '(未找到 searchForSupplier)';
  // 找所有形如 /api/kiana/ 开头的片段
  const apiSegs = [...new Set((t.match(/\/api\/kiana\/[A-Za-z0-9_\-/]+/g) || []))];
  // 找 zoro 相关
  const zoro = [...new Set((t.match(/zoro[A-Za-z0-9_\-/]*/g) || []))];
  return JSON.stringify({ seg: seg.replace(/\s+/g, ' ').slice(0, 700), apiSegs, zoro }, null, 1);
})()
