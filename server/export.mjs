/**
 * 导出采集库
 *
 * 用法：
 *   node server/export.mjs csv            导出 CSV
 *   node server/export.mjs csv --sort=sales_desc
 *   node server/export.mjs csv --keyword=best-sellers
 *   node server/export.mjs csv --minSales=1000 --maxPrice=2000
 */

import fs from 'node:fs';
import path from 'node:path';
import { queryGoods } from './db.mjs';

const DATA_DIR = path.resolve('data');

// 解析参数
const args = process.argv.slice(2);
const format = args[0] === 'csv' ? 'csv' : 'json';

const opts = {};
for (const a of args) {
  const m = a.match(/^--(\w+)=(.+)$/);
  if (m) opts[m[1]] = isNaN(Number(m[2])) ? m[2] : Number(m[2]);
}

/** CSV 转义 */
function esc(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** 价格格式化 */
function price(cents) {
  if (cents == null) return '';
  return (Number(cents) / 100).toFixed(2);
}

/** 主流程 */
const all = [];
let page = 1;
const PAGE_SIZE = 500;

while (true) {
  const r = queryGoods({
    page,
    size: PAGE_SIZE,
    keyword: opts.keyword,
    q: opts.q,
    minPrice: opts.minPrice,
    maxPrice: opts.maxPrice,
    minSales: opts.minSales,
    sort: opts.sort ?? 'sales_desc',
  });
  all.push(...r.items);
  if (all.length >= r.total || r.items.length === 0) break;
  page++;
  if (page > 100) break; // 安全上限
}

console.log(`导出 ${all.length} 条商品`);

fs.mkdirSync(DATA_DIR, { recursive: true });
const stamp = Date.now();

if (format === 'csv') {
  const headers = [
    'goodsId', '标题', '英文标题', '价格(USD)', '销量', '店铺ID', '采集源', '标签', '链接', '首次采集', '最后采集',
  ];
  const lines = [headers.join(',')];

  for (const it of all) {
    lines.push([
      esc(it.goodsId),
      esc(it.title),
      esc(it.enTitle),
      esc(price(it.price)),
      esc(it.sales),
      esc(it.mallId),
      esc(it.keyword),
      esc((it.tags || []).join('|')),
      esc(it.url),
      esc(it.firstSeen),
      esc(it.lastSeen),
    ].join(','));
  }

  const file = path.join(DATA_DIR, `export-${stamp}.csv`);
  // BOM 让 Excel 正确识别 UTF-8
  fs.writeFileSync(file, '\uFEFF' + lines.join('\n'), 'utf8');
  console.log(`已保存：${file}`);
} else {
  const file = path.join(DATA_DIR, `export-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(all, null, 2));
  console.log(`已保存：${file}`);
}
