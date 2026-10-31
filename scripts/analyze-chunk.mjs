import fs from 'node:fs';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36';
const files = [
  'https://bstatic.kwcdn.com/static/temu-sca-goods/product-create-stock.6dba1d5d.chunk.js',
];
for (const u of files) {
  const r = await fetch(u, { headers: { 'User-Agent': UA } });
  const t = await r.text();
  console.log('=== ' + u.split('/').pop() + ' ===');
  console.log('大小:', t.length);
  fs.writeFileSync('data/stock-chunk.js', t);

  // 接口路径
  const apis = [...new Set((t.match(/["'`](\/[a-zA-Z0-9_\-]{4,120})["'`]/g) || []).map(s => s.slice(1, -1)))];
  console.log('接口数:', apis.length);
  apis.filter(a => /stock|inventory|price/i.test(a)).forEach(a => console.log('  ' + a));

  // 字段名
  const fields = [...new Set((t.match(/([a-zA-Z][a-zA-Z0-9_]{2,40})\s*:/g) || []).map(s => s.replace(/\s*:$/, '')))];
  const sf = fields.filter(f => /stock|inventory|quantity|virtual|qty/i.test(f));
  console.log('库存字段:', sf.join(', ') || '(无)');
}
