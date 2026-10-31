(async () => {
  const js = [...new Set(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('product-compete')))];
  const t = await (await fetch(js[0])).text();
  const i = t.indexOf('PriceComparingOrderSupplierRpcService');
  if (i < 0) return 'not found';
  // 取前后 1500 字符
  const seg = t.slice(Math.max(0, i - 900), i + 700);
  // 找 service 名列表
  const svcs = [...new Set((t.match(/[A-Za-z]+RpcService/g) || []))];
  // 找 api 路径片段
  const paths = [...new Set((t.match(/["'`][^"'`]{0,60}(search|accept|reject|submit|confirm|update|query)[A-Za-z]*["'`]/gi) || []))]
    .map((s) => s.replace(/["'`]/g, ''))
    .filter((s) => s.length < 70)
    .slice(0, 25);
  return JSON.stringify({ services: svcs, methods: paths, context: seg.replace(/\s+/g, ' ').slice(0, 800) }, null, 1);
})()
