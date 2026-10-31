/**
 * 采集库 → 分析数据（供前端调用）
 */

import { db } from './db.mjs';

const fmt = (cents) => (cents == null ? null : cents);

/** 总览 */
export function overview() {
  const o = db.prepare(`
    SELECT
      COUNT(*) AS total,
      MIN(price) AS minPrice,
      MAX(price) AS maxPrice,
      ROUND(AVG(price)) AS avgPrice,
      SUM(sales) AS totalSales,
      COUNT(DISTINCT mall_id) AS malls
    FROM collected_goods
  `).get();
  return o;
}

/** 价格分布 */
export function priceDistribution() {
  return db.prepare(`
    SELECT
      CASE
        WHEN price < 500 THEN '< $5'
        WHEN price < 1000 THEN '$5-10'
        WHEN price < 2000 THEN '$10-20'
        WHEN price < 5000 THEN '$20-50'
        WHEN price < 10000 THEN '$50-100'
        ELSE '>= $100'
      END AS bucket,
      MIN(price) AS sortKey,
      COUNT(*) AS count,
      ROUND(AVG(sales)) AS avgSales,
      SUM(sales) AS totalSales
    FROM collected_goods
    GROUP BY bucket
    ORDER BY sortKey
  `).all();
}

/** 销量 Top N */
export function topSales(limit = 20) {
  return db.prepare(`
    SELECT goods_id AS goodsId, title, price, sales, keyword,
           image, url, mall_id AS mallId
    FROM collected_goods
    ORDER BY sales DESC
    LIMIT ?
  `).all(limit);
}

/** 性价比款：高销量 + 低价格 */
export function valueGoods({ minSales = 10000, maxPrice = 1500, limit = 20 } = {}) {
  return db.prepare(`
    SELECT goods_id AS goodsId, title, price, sales, keyword, image, url
    FROM collected_goods
    WHERE sales >= ? AND price <= ?
    ORDER BY sales DESC
    LIMIT ?
  `).all(minSales, maxPrice, limit);
}

/** 利润款：高价格 + 有销量 */
export function profitGoods({ minSales = 500, minPrice = 3000, limit = 20 } = {}) {
  return db.prepare(`
    SELECT goods_id AS goodsId, title, price, sales, keyword, image, url
    FROM collected_goods
    WHERE sales >= ? AND price >= ?
    ORDER BY sales DESC
    LIMIT ?
  `).all(minSales, minPrice, limit);
}

/** 各频道对比 */
export function byKeyword() {
  return db.prepare(`
    SELECT
      keyword,
      COUNT(*) AS count,
      ROUND(AVG(price)) AS avgPrice,
      ROUND(AVG(sales)) AS avgSales,
      MAX(sales) AS maxSales,
      SUM(sales) AS totalSales
    FROM collected_goods
    GROUP BY keyword
    ORDER BY count DESC
  `).all();
}

/** 标签分布 */
export function tagDistribution(limit = 15) {
  const rows = db.prepare('SELECT tags FROM collected_goods').all();
  const count = {};
  for (const r of rows) {
    try {
      for (const t of JSON.parse(r.tags || '[]')) {
        count[t] = (count[t] || 0) + 1;
      }
    } catch {}
  }
  return Object.entries(count)
    .map(([tag, n]) => ({ tag, count: n }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/** 店铺集中度 */
export function mallConcentration(limit = 10) {
  const top = db.prepare(`
    SELECT mall_id AS mallId, COUNT(*) AS count, SUM(sales) AS totalSales
    FROM collected_goods
    GROUP BY mall_id
    ORDER BY count DESC
    LIMIT ?
  `).all(limit);

  const single = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT mall_id FROM collected_goods GROUP BY mall_id HAVING COUNT(*) = 1
    )
  `).get();

  const totalMalls = db.prepare('SELECT COUNT(DISTINCT mall_id) AS n FROM collected_goods').get();

  return {
    top,
    singleMallCount: single.n,
    totalMalls: totalMalls.n,
    singleMallRatio: totalMalls.n ? Math.round((single.n / totalMalls.n) * 100) : 0,
  };
}

/** 一次性返回全部分析 */
export function fullAnalytics() {
  return {
    overview: overview(),
    priceDistribution: priceDistribution(),
    topSales: topSales(20),
    valueGoods: valueGoods(),
    profitGoods: profitGoods(),
    byKeyword: byKeyword(),
    tags: tagDistribution(),
    malls: mallConcentration(),
  };
}
