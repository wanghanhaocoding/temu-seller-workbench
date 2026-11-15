#!/usr/bin/env node
/**
 * 商品库「SKU 申报状态 / 有效申报价」回归验证（只读真库，不联网）。
 *
 * 为什么要有它：本次新增了 4 个列与一条新筛选口径，但它们全部由**同步时的聚合**决定 ——
 * 一旦以后有人改了 toRow/aggregateRows 的算法或 queryProducts 的三态语义，界面上只会
 * 悄悄少几条或多数几条，看不出错。所以断言钉在函数边界上：
 *   · 加法式迁移：旧库（只有基础表）能升级，旧行不被重建、新列为 NULL（未知）
 *   · 有效价口径：`priceReviewStatus=3`（已作废）不计入区间，其它值一律不猜
 *   · `hasInvalidSku` 三态：'1'=有 / '0'=**明确没有** / NULL 两边都不算
 *   · 申报价筛选/排序走有效价，未重新同步的行回退旧口径（不会整批消失）
 *   · 跨 SKC 行聚合：作废数按 skuId 并集算（重复 id 不能重复计数）
 *   · upsert 的 INSERT 列清单完整（历史缺陷：新商品首入库时 price/image/sku_count 为 NULL）
 *
 * 库隔离：`TEMU_DB_PATH` 指向系统临时目录，真实 `data/my-products.db` 不受影响。
 *
 * 产物：`data/evidence/product-sku-review.json`（键排序、2 空格缩进、无时间戳）
 * 运行：`node scripts/verify-product-db.mjs`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'product-sku-review.json');
const TMP_DB = path.join(os.tmpdir(), `verify-product-db-${process.pid}.db`);

const checks = [];
function check(name, ok, actual, expected) {
  checks.push({ actual, expected, name, ok: !!ok });
}

// ════ 0) 先造一个「旧库」：只有最初那版列，没有任何新增列 ════
// 目的就是走一遍加法式迁移（ADD COLUMN）而不是靠新库掩盖旧库升级路径。
const OLD_ROW_ID = 9001;
{
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(TMP_DB + suffix, { force: true });
  const raw = new Database(TMP_DB);
  raw.exec(`CREATE TABLE products (
    product_id INTEGER PRIMARY KEY, skc_id INTEGER, goods_id INTEGER, name TEXT,
    cat1_id INTEGER, cat1_name TEXT, cat2_id INTEGER, cat2_name TEXT, cat3_id INTEGER, cat3_name TEXT,
    leaf_cat_id INTEGER, leaf_cat_name TEXT, remove_status INTEGER, product_type INTEGER, source_type INTEGER,
    synced_at TEXT NOT NULL)`);
  raw.prepare('INSERT INTO products (product_id, name, synced_at) VALUES (?, ?, ?)')
    .run(OLD_ROW_ID, '旧库遗留行', new Date().toISOString());
  raw.close();
}

process.env.TEMU_DB_PATH = TMP_DB;
const db = await import(pathToFileURL(path.join(ROOT, 'server', 'product-db.mjs')).href);
const {
  db: handle, upsertProducts, queryProducts, getSkuReviewMap, mapLiveRow,
  SKU_REVIEW_INVALID, SKU_REVIEW_LABEL,
} = db;
const EFFECTIVE_DB_PATH = path.resolve(process.env.TEMU_DB_PATH);

// ════ A) 库隔离与加法式迁移 ════
check('db.isolatedToTempPath', EFFECTIVE_DB_PATH === path.resolve(TMP_DB), EFFECTIVE_DB_PATH, TMP_DB);
check('db.doesNotTouchRealProductDb', EFFECTIVE_DB_PATH !== path.resolve(ROOT, 'data', 'my-products.db'),
  EFFECTIVE_DB_PATH, '≠ data/my-products.db');

const cols = handle.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
const wantCols = ['sku_review_json', 'sku_invalid_count', 'price_min_valid', 'price_max_valid'];
check('migrate.newColumnsAdded', wantCols.every((c) => cols.includes(c)),
  JSON.stringify(cols.filter((c) => wantCols.includes(c))), JSON.stringify(wantCols));

const oldRow = handle.prepare('SELECT * FROM products WHERE product_id = ?').get(OLD_ROW_ID);
check('migrate.oldRowSurvives', oldRow?.name === '旧库遗留行', String(oldRow?.name), '旧库遗留行');
check('migrate.oldRowNewColumnsAreUnknown',
  oldRow.sku_invalid_count === null && oldRow.price_min_valid === null && oldRow.sku_review_json === null,
  JSON.stringify([oldRow.sku_invalid_count, oldRow.price_min_valid, oldRow.sku_review_json]), '[null,null,null]');

// 「未知」不能被当成「没有」：两种筛选都不该把旧行收进来
const oldIdIn = (flag) => queryProducts({ hasInvalidSku: flag }).items.some((x) => x.productId === OLD_ROW_ID);
check('filter.unknownRowNotTreatedAsClean', oldIdIn('0') === false, String(oldIdIn('0')), 'false');
check('filter.unknownRowNotTreatedAsInvalid', oldIdIn('1') === false, String(oldIdIn('1')), 'false');

// ════ B) 有效价口径：已作废规格不计入 ════
// 形状取自 2026-11-13 对 SPU 49580487564 的只读核对（与卖家中心截图逐条对应）
const POLLUTED_ID = 49580487564;
const pollutedItem = {
  productId: POLLUTED_ID, productSkcId: 546249950482, goodsId: 607034250521537,
  productName: '【JIT】2D FLAT-夏日禅意收纳盒', skcTopStatus: 100, skcStatus: 11, removeStatus: 0,
  mainImageUrl: 'https://example.invalid/a.jpg',
  leafCat: { catId: 7, catName: '收纳箱' },
  categories: { cat1: { catName: '家居' }, cat2: { catName: '厨房用品' }, cat3: { catName: '衣柜收纳' } },
  productSkuSummaries: [
    { productSkuId: 584998711261, supplierPrice: 1294, priceReviewStatus: 2 }, // 已生效
    { productSkuId: 554513627214, supplierPrice: 1492, priceReviewStatus: 2 }, // 已生效
    { productSkuId: 514618875196, supplierPrice: 3575, priceReviewStatus: 3 }, // 已作废
  ],
};
upsertProducts([pollutedItem]);
const polluted = queryProducts({ q: String(POLLUTED_ID) }).items[0];

check('pricing.validRangeExcludesInvalid',
  polluted.priceMinValid === 1294 && polluted.priceMaxValid === 1492,
  JSON.stringify([polluted.priceMinValid, polluted.priceMaxValid]), '[1294,1492]');
check('pricing.rawRangeKeptForCompat',
  polluted.priceMin === 1294 && polluted.priceMax === 3575,
  JSON.stringify([polluted.priceMin, polluted.priceMax]), '[1294,3575]');
check('pricing.invalidCount', polluted.skuInvalidCount === 1, String(polluted.skuInvalidCount), '1');
check('pricing.invalidPriceRangeReported',
  polluted.priceMinInvalid === 3575 && polluted.priceMaxInvalid === 3575,
  JSON.stringify([polluted.priceMinInvalid, polluted.priceMaxInvalid]), '[3575,3575]');
check('pricing.invalidEnumIsThree', SKU_REVIEW_INVALID === 3, String(SKU_REVIEW_INVALID), '3');
check('pricing.labelsOnlyForObservedValues',
  JSON.stringify(SKU_REVIEW_LABEL) === JSON.stringify({ 2: '已生效', 3: '已作废' }),
  JSON.stringify(SKU_REVIEW_LABEL), JSON.stringify({ 2: '已生效', 3: '已作废' }));

// 没有状态值的 SKU（平台 18 例为 null）→ 不猜：不算作废，也不能报「0 个作废」这种假绿
const UNKNOWN_ID = 9002;
upsertProducts([{
  productId: UNKNOWN_ID, productSkcId: 90020, goodsId: 900200, productName: '无状态行',
  skcTopStatus: 100, removeStatus: 0,
  productSkuSummaries: [{ productSkuId: 900201, supplierPrice: 500 }],
}]);
const unknown = queryProducts({ q: String(UNKNOWN_ID) }).items[0];
check('pricing.unknownStatusNotGuessed',
  unknown.skuInvalidCount === null && unknown.priceMinValid === 500,
  JSON.stringify([unknown.skuInvalidCount, unknown.priceMinValid]), '[null,500]');

// ════ C) 三态筛选与有效价筛选 ════
const hasInvalid = queryProducts({ hasInvalidSku: '1' });
check('filter.hasInvalidOnlyPollutedRow',
  hasInvalid.total === 1 && hasInvalid.items[0].productId === POLLUTED_ID,
  `${hasInvalid.total}/${hasInvalid.items.map((x) => x.productId).join(',')}`, `1/${POLLUTED_ID}`);
check('filter.noInvalidExcludesPollutedRow',
  !queryProducts({ hasInvalidSku: '0' }).items.some((x) => x.productId === POLLUTED_ID),
  'polluted row present', 'absent');

// 申报价筛选按有效价（1294），不是被污染的 3575
check('filter.priceMinUsesValidRange',
  queryProducts({ priceMin: 1400 }).total === 0 && queryProducts({ priceMin: 1200 }).total >= 1,
  `1400→${queryProducts({ priceMin: 1400 }).total} / 1200→${queryProducts({ priceMin: 1200 }).total}`,
  '1400→0 / 1200→≥1');

// ════ D) upsert 的 INSERT 列清单必须完整 ════
// 历史缺陷：image_url / price_min / price_max / sku_count / skc_status / skc_top_status 只在
// ON CONFLICT DO UPDATE 里赋值 → 首次入库的商品这些字段全是 NULL（真库实测 100 行如此）。
const raw = handle.prepare(`SELECT image_url, price_min, price_max, price_min_valid, price_max_valid,
  sku_count, skc_status, skc_top_status, sku_review_json, sku_invalid_count FROM products WHERE product_id = ?`)
  .get(POLLUTED_ID);
const insertMissing = Object.entries(raw).filter(([, v]) => v === null).map(([k]) => k);
check('upsert.insertWritesAllColumns', insertMissing.length === 0, JSON.stringify(insertMissing), '[]');

// ════ E) 跨 SKC 行聚合：作废数按 skuId 并集 ════
// 同一 SPU 两条 SKC 行、且两行都带同一个作废 SKU → 计数必须是 1（并集），不是 2（相加）
const MERGE_ID = 9003;
upsertProducts([
  { productId: MERGE_ID, productSkcId: 90031, goodsId: 900300, productName: '多 SKC 行', skcTopStatus: 0, removeStatus: 0,
    productSkuSummaries: [
      { productSkuId: 900311, supplierPrice: 1000, priceReviewStatus: 2 },
      { productSkuId: 900312, supplierPrice: 2000, priceReviewStatus: 3 },
    ] },
  { productId: MERGE_ID, productSkcId: 90032, goodsId: 900300, productName: '多 SKC 行', skcTopStatus: 100, removeStatus: 0,
    productSkuSummaries: [
      { productSkuId: 900312, supplierPrice: 2000, priceReviewStatus: 3 },
      { productSkuId: 900313, supplierPrice: 1500, priceReviewStatus: 2 },
    ] },
]);
const merged = queryProducts({ q: String(MERGE_ID) }).items[0];
check('aggregate.invalidCountIsSkuIdUnion', merged.skuInvalidCount === 1, String(merged.skuInvalidCount), '1');
check('aggregate.validRangeMergedAcrossSkcRows',
  merged.priceMinValid === 1000 && merged.priceMaxValid === 1500,
  JSON.stringify([merged.priceMinValid, merged.priceMaxValid]), '[1000,1500]');
check('aggregate.reviewMapIsUnion', Object.keys(getSkuReviewMap(MERGE_ID)).length === 3,
  String(Object.keys(getSkuReviewMap(MERGE_ID)).length), '3');

// ════ F) 详情用 per-SKU 状态表 & 实时行同一口径 ════
const reviewMap = getSkuReviewMap(POLLUTED_ID);
check('detail.skuReviewMap',
  reviewMap['514618875196'] === 3 && reviewMap['584998711261'] === 2,
  JSON.stringify(reviewMap), '{"584998711261":2,"554513627214":2,"514618875196":3}');
check('detail.unknownSkuReviewIsEmptyObject',
  Object.keys(getSkuReviewMap(UNKNOWN_ID)).length === 0,
  JSON.stringify(getSkuReviewMap(UNKNOWN_ID)), '{}');
const live = mapLiveRow(pollutedItem);
check('detail.liveRowSamePricingRules',
  live.skuInvalidCount === 1 && live.priceMinValid === 1294 && live.priceMaxValid === 1492,
  JSON.stringify([live.skuInvalidCount, live.priceMinValid, live.priceMaxValid]), '[1,1294,1492]');

// ════ 产物 ════
const failed = checks.filter((c) => !c.ok);
fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
const report = {
  checks: checks.map((c) => ({ actual: String(c.actual), expected: String(c.expected), name: c.name, ok: c.ok }))
    .sort((a, b) => (a.name < b.name ? -1 : 1)),
  failed: failed.length,
  passed: checks.length - failed.length,
  total: checks.length,
};
fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(report, null, 2) + '\n');

for (const c of checks) {
  console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `  实际 ${c.actual} ≠ 期望 ${c.expected}`}`);
}
console.log(`\nevidence=${EVIDENCE_FILE}`);
console.log(`SKU 申报状态/有效申报价：${report.passed}/${report.total} 一致`);
process.exitCode = failed.length ? 1 : 0;
