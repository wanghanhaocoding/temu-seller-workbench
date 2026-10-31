/**
 * 数据分析 —— 从采集库产出选品洞察
 *
 * 用法：node analytics.mjs
 */

import { db } from './db.mjs';

const fmtPrice = (cents) => (cents == null ? '-' : '$' + (cents / 100).toFixed(2));

function section(title) {
  console.log('\n' + '='.repeat(60));
  console.log('  ' + title);
  console.log('='.repeat(60));
}

// ── 1. 总体概览 ─────────────────────────────────────
section('总体概览');
const overview = db.prepare(`
  SELECT
    COUNT(*) AS total,
    MIN(price) AS minPrice,
    MAX(price) AS maxPrice,
    ROUND(AVG(price)) AS avgPrice,
    SUM(sales) AS totalSales,
    COUNT(DISTINCT mall_id) AS malls
  FROM collected_goods
`).get();

console.log(`商品数     ${overview.total}`);
console.log(`店铺数     ${overview.malls}`);
console.log(`价格区间   ${fmtPrice(overview.minPrice)} ~ ${fmtPrice(overview.maxPrice)}`);
console.log(`均价       ${fmtPrice(overview.avgPrice)}`);
console.log(`总销量     ${overview.totalSales.toLocaleString()}`);

// ── 2. 价格分布 ─────────────────────────────────────
section('价格分布');
const priceBuckets = db.prepare(`
  SELECT
    CASE
      WHEN price < 500 THEN '< $5'
      WHEN price < 1000 THEN '$5-10'
      WHEN price < 2000 THEN '$10-20'
      WHEN price < 5000 THEN '$20-50'
      WHEN price < 10000 THEN '$50-100'
      ELSE '>= $100'
    END AS bucket,
    COUNT(*) AS n,
    ROUND(AVG(sales)) AS avgSales,
    SUM(sales) AS totalSales
  FROM collected_goods
  GROUP BY bucket
  ORDER BY MIN(price)
`).all();

const maxN = Math.max(...priceBuckets.map(b => b.n));
priceBuckets.forEach(b => {
  const bar = '█'.repeat(Math.round((b.n / maxN) * 30));
  console.log(`${b.bucket.padEnd(10)} ${String(b.n).padStart(3)} 个  ${bar}`);
  console.log(`${' '.repeat(10)} 均销量 ${String(b.avgSales).padStart(7)}  总销量 ${b.totalSales.toLocaleString()}`);
});

// ── 3. 销量 Top 20 ──────────────────────────────────
section('销量 Top 20');
const topSales = db.prepare(`
  SELECT goods_id, title, price, sales, keyword
  FROM collected_goods
  ORDER BY sales DESC
  LIMIT 20
`).all();

topSales.forEach((r, i) => {
  console.log(
    `${String(i + 1).padStart(2)}. ${String(r.sales).padStart(7)} 销量  ${fmtPrice(r.price).padStart(9)}  ${r.title.slice(0, 34)}`
  );
});

// ── 4. 高销量低价格（性价比款）──────────────────────
section('高销量低价格（性价比款，销量>10000 且 价格<$15）');
const valueGoods = db.prepare(`
  SELECT goods_id, title, price, sales
  FROM collected_goods
  WHERE sales > 10000 AND price < 1500
  ORDER BY sales DESC
  LIMIT 15
`).all();

if (valueGoods.length) {
  valueGoods.forEach(r => {
    console.log(`  ${String(r.sales).padStart(7)}  ${fmtPrice(r.price).padStart(9)}  ${r.title.slice(0, 40)}`);
  });
} else {
  console.log('  无匹配商品');
}

// ── 5. 高价格高销量（利润款）────────────────────────
section('高价格高销量（利润款，销量>500 且 价格>$30）');
const profitGoods = db.prepare(`
  SELECT goods_id, title, price, sales
  FROM collected_goods
  WHERE sales > 500 AND price > 3000
  ORDER BY sales DESC
  LIMIT 15
`).all();

if (profitGoods.length) {
  profitGoods.forEach(r => {
    console.log(`  ${String(r.sales).padStart(7)}  ${fmtPrice(r.price).padStart(9)}  ${r.title.slice(0, 40)}`);
  });
} else {
  console.log('  无匹配商品');
}

// ── 6. 各频道对比 ───────────────────────────────────
section('各频道对比');
const byKeyword = db.prepare(`
  SELECT
    keyword,
    COUNT(*) AS n,
    ROUND(AVG(price)) AS avgPrice,
    ROUND(AVG(sales)) AS avgSales,
    MAX(sales) AS maxSales
  FROM collected_goods
  GROUP BY keyword
  ORDER BY n DESC
`).all();

byKeyword.forEach(k => {
  console.log(
    `${k.keyword.padEnd(16)} ${String(k.n).padStart(3)} 个  均价 ${fmtPrice(k.avgPrice).padStart(9)}  均销量 ${String(k.avgSales).padStart(7)}  最高 ${k.maxSales.toLocaleString()}`
  );
});

// ── 7. 标签统计 ─────────────────────────────────────
section('商品标签分布');
const allTags = db.prepare('SELECT tags FROM collected_goods').all();
const tagCount = {};
for (const r of allTags) {
  try {
    const tags = JSON.parse(r.tags || '[]');
    for (const t of tags) tagCount[t] = (tagCount[t] || 0) + 1;
  } catch {}
}
const sortedTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 15);
if (sortedTags.length) {
  sortedTags.forEach(([t, n]) => console.log(`  ${t.padEnd(20)} ${n}`));
} else {
  console.log('  无标签数据');
}

// ── 8. 店铺集中度 ───────────────────────────────────
section('店铺集中度');
const mallStats = db.prepare(`
  SELECT mall_id, COUNT(*) AS n, SUM(sales) AS totalSales
  FROM collected_goods
  GROUP BY mall_id
  ORDER BY n DESC
  LIMIT 10
`).all();

console.log(`共 ${overview.malls} 个店铺，Top 10：`);
mallStats.forEach(r => {
  console.log(`  ${r.mall_id}  ${r.n} 个商品  总销量 ${r.totalSales.toLocaleString()}`);
});

const singleMall = db.prepare(`
  SELECT COUNT(*) AS n FROM (
    SELECT mall_id FROM collected_goods GROUP BY mall_id HAVING COUNT(*) = 1
  )
`).get();
console.log(`\n仅有 1 个商品的店铺：${singleMall.n} 个（占 ${Math.round((singleMall.n / overview.malls) * 100)}%）`);
