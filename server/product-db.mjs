/**
 * 本地商品库
 *
 * Temu 的列表接口只支持 productName 一个筛选参数，
 * 所以把商品同步到本地，在这里做完整筛选。
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// 可用 TEMU_DB_PATH 覆盖（供只读校验脚本指向临时库，避免在真库上执行建表等副作用）
const DB_PATH = process.env.TEMU_DB_PATH ?? path.join(DATA_DIR, 'my-products.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  product_id     INTEGER PRIMARY KEY,
  skc_id         INTEGER,
  goods_id       INTEGER,
  name           TEXT,
  cat1_id        INTEGER, cat1_name TEXT,
  cat2_id        INTEGER, cat2_name TEXT,
  cat3_id        INTEGER, cat3_name TEXT,
  leaf_cat_id    INTEGER,
  leaf_cat_name  TEXT,
  remove_status  INTEGER,
  product_type   INTEGER,
  source_type    INTEGER,
  synced_at      TEXT NOT NULL
);
`);

// 图片 / 申报价 / 真实在售状态（新增列，允许 NULL 以兼容旧行）
for (const col of [
  'image_url TEXT',
  'price_min INTEGER',
  'price_max INTEGER',
  'sku_count INTEGER',
  'skc_status INTEGER',
  'skc_top_status INTEGER',
  'auto_delete_days INTEGER',
  'sales_total INTEGER',
  'sales_7d INTEGER',
  'sku_ids TEXT',
  // SKU 申报价审核状态（口径见下方 SKU_REVIEW_INVALID 注释）。
  // sku_invalid_count / price_min_valid / price_max_valid 是**已作废规格不计入**的聚合，
  // 供 SQL 筛选与排序用；NULL = 该行还没同步过状态（**不是 0**，别把「没数据」显示成「没有作废规格」）。
  'sku_review_json TEXT',
  'sku_invalid_count INTEGER',
  'price_min_valid INTEGER',
  'price_max_valid INTEGER',
]) {
  const name = col.split(' ')[0];
  const exists = db.prepare("SELECT COUNT(*) n FROM pragma_table_info('products') WHERE name = ?").get(name).n;
  if (!exists) db.exec(`ALTER TABLE products ADD COLUMN ${col}`);
}

db.exec(`
CREATE INDEX IF NOT EXISTS idx_name     ON products(name);
CREATE INDEX IF NOT EXISTS idx_leaf_cat ON products(leaf_cat_name);
CREATE INDEX IF NOT EXISTS idx_status   ON products(remove_status);
CREATE INDEX IF NOT EXISTS idx_goods    ON products(goods_id);
CREATE INDEX IF NOT EXISTS idx_top      ON products(skc_top_status);
CREATE INDEX IF NOT EXISTS idx_price    ON products(price_min);

CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- 「违规待整改」明细：一行 = 某 SPU 在某站点的一条违规
-- 数据源 /api/kiana/mms/robin/queryPunishInfo（body: {productId}）
CREATE TABLE IF NOT EXISTS product_violations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id        INTEGER NOT NULL,
  site_id           INTEGER,
  site_name         TEXT NOT NULL DEFAULT '',
  punish_type       TEXT,
  reason            TEXT,
  details           TEXT,
  suggestion        TEXT,
  punish_start_ts   INTEGER,
  punish_start_at   TEXT,
  synced_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_violation_product ON product_violations(product_id);
`);

/**
 * Temu 卖家中心「在售状态」四档（接口 skcTopStatus 筛选的合法值，实测四档不重叠且全覆盖）：
 *   100 = 在售        （行上 skcSiteStatus=1）
 *   0   = 不在售      （已下架但未删除，量最大）
 *   200 = 已下架/终止  （独立状态码；官方客户端的「违规下架申诉」对应这一档）
 *   300 = 已删除      （removeStatus=1，行上有 autoDeleteRemainingDays 恢复倒计时）
 *   -1  = 本地残留    （Temu 已不返回该商品，仅存在于本地库）
 */
export const SALE_STATUS = { STALE: -1, OFF: 0, ON_SALE: 100, OFF_TERMINATED: 200, DELETED: 300 };
export const SALE_STATUS_VALUES = [0, 100, 200, 300];
export const TOP_STATUS_ON_SALE = SALE_STATUS.ON_SALE;

/** 申报价区间：Temu 的 supplierPrice 单位是分（CNY） */
function priceRangeOf(item) {
  const prices = (item.productSkuSummaries ?? [])
    .map((s) => s.supplierPrice)
    .filter((p) => typeof p === 'number' && p > 0);
  if (!prices.length) return { min: null, max: null };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/**
 * SKU 申报价审核状态（`productSkuSummaries[].priceReviewStatus`，即卖家中心的「申报价格状态」）
 *
 * 实测口径（2026-11-13 只读核对 SPU 49580487564，与卖家中心截图逐条对应）：
 *   2 = **已生效**（¥12.94 / ¥14.92 两个规格）
 *   3 = **已作废**（¥35.75 那个规格）
 *   其它值（未观测到的 1、以及 null）＝ **不猜**，按「未标注」处理：既不算已生效、也不算已作废。
 *
 * 为什么必须单独存：作废规格的价格仍在列表接口里返回，混进申报价区间就会把上限抬高 ——
 * 实测 49580487564 的 price_max 因此成了 ¥35.75，而真正有效期是 ¥12.94~¥14.92。
 */
export const SKU_REVIEW_INVALID = 3;
/** 给前端用的文案（枚举与文案只有这一处，避免清单漂移） */
export const SKU_REVIEW_LABEL = { 2: '已生效', 3: '已作废' };

/** 仅「未作废」规格的申报价区间（明确作废的不计入；未标注的不猜，仍计入） */
function validPriceRangeOf(item) {
  const prices = (item.productSkuSummaries ?? [])
    .filter((s) => s.priceReviewStatus !== SKU_REVIEW_INVALID)
    .map((s) => s.supplierPrice)
    .filter((p) => typeof p === 'number' && p > 0);
  if (!prices.length) return { min: null, max: null };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/**
 * `{"<skuId>":[priceReviewStatus, supplierPrice]}`（只收有数值状态的 SKU；一个都没有则 null）
 *
 * 为什么是 JSON 而不是再加两个「作废价」列：作废价只用于**展示**（「已作废 1 个 ¥35.75」），
 * 不参与任何筛选/排序；真正要进 SQL 的两个聚合（有效价区间、作废个数）另存为列。
 */
function skuReviewJsonOf(item) {
  const map = {};
  for (const s of item.productSkuSummaries ?? []) {
    const id = String(s.productSkuId ?? '');
    const status = s.priceReviewStatus;
    if (!id || typeof status !== 'number') continue;
    map[id] = [status, typeof s.supplierPrice === 'number' ? s.supplierPrice : null];
  }
  return Object.keys(map).length ? JSON.stringify(map) : null;
}

function parseReviewJson(json) {
  if (!json) return null;
  try {
    const m = JSON.parse(json);
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null; // 坏单元格不该让整批同步挂掉；当作「未同步」
  }
}

/** 已作废规格数：null = 这一行还没有状态数据（不是 0） */
function invalidSkuCountOf(json) {
  const m = parseReviewJson(json);
  if (!m) return null;
  return Object.values(m).filter((v) => Array.isArray(v) && v[0] === SKU_REVIEW_INVALID).length;
}

/** 作废规格的价格区间（**只给展示用**，不进筛选/排序） */
function invalidPriceRangeOf(json) {
  const m = parseReviewJson(json);
  if (!m) return { min: null, max: null };
  const prices = Object.values(m)
    .filter((v) => Array.isArray(v) && v[0] === SKU_REVIEW_INVALID)
    .map((v) => v[1])
    .filter((p) => typeof p === 'number' && p > 0);
  if (!prices.length) return { min: null, max: null };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/** 两份状态表合并（同一 SPU 多条 SKC 行）；同 id 以更靠后的一条为准 */
function mergeReviewJson(a, b) {
  const ma = parseReviewJson(a);
  const mb = parseReviewJson(b);
  if (!ma) return mb ? JSON.stringify(mb) : null;
  if (!mb) return JSON.stringify(ma);
  return JSON.stringify({ ...ma, ...mb });
}

/** 逗号分隔 ID 列表的并集（同一 SPU 多条 SKC 行时用） */
function mergeIdList(a, b) {
  const set = new Set([...(a ?? '').split(','), ...(b ?? '').split(',')].filter(Boolean));
  return set.size ? [...set].join(',') : null;
}

const pickMin = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));
const pickMax = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));

/** 单条 SKC 行 → 入库行（statusBucket 非空时强制用筛选桶值：行自身的 skcTopStatus 与筛选结果不一定相等） */
function toRow(it, now, statusBucket = null) {
  const { min, max } = priceRangeOf(it);
  const valid = validPriceRangeOf(it);
  const skuReviewJson = skuReviewJsonOf(it);
  return {
    product_id: Number(it.productId),
    skc_id: Number(it.productSkcId ?? 0),
    goods_id: Number(it.goodsId ?? 0),
    name: it.productName ?? '',
    cat1_id: it.categories?.cat1?.catId ?? 0, cat1_name: it.categories?.cat1?.catName ?? '',
    cat2_id: it.categories?.cat2?.catId ?? 0, cat2_name: it.categories?.cat2?.catName ?? '',
    cat3_id: it.categories?.cat3?.catId ?? 0, cat3_name: it.categories?.cat3?.catName ?? '',
    leaf_cat_id: it.leafCat?.catId ?? 0,
    leaf_cat_name: it.leafCat?.catName ?? '',
    remove_status: it.removeStatus ?? 0,
    product_type: it.productType ?? 0,
    source_type: it.sourceType ?? 0,
    now,
    image_url: it.mainImageUrl ?? null,
    price_min: min,
    price_max: max,
    price_min_valid: valid.min,
    price_max_valid: valid.max,
    sku_count: (it.productSkuSummaries ?? []).length,
    sku_review_json: skuReviewJson,
    sku_invalid_count: invalidSkuCountOf(skuReviewJson),
    skc_status: it.skcStatus ?? null,
    skc_top_status: statusBucket ?? it.skcTopStatus ?? null,
    auto_delete_days: it.autoDeleteRemainingDays ?? null,
    sales_total: it.productTotalSalesVolume ?? null,
    sales_7d: it.last7DaysSalesVolume ?? null,
    sku_ids: (it.productSkuSummaries ?? [])
      .map((x) => String(x.productSkuId ?? ''))
      .filter(Boolean)
      .join(',') || null,
  };
}

/**
 * 一个 SPU 对应多条 SKC 行，聚合成一行：
 * 只要任一条在售，整个 SPU 就是在售（否则 160 个在售 SPU 会被后写的非在售 SKC 冲掉）
 * 价格取全 SKC 区间，SKU 数累加。
 *
 * 有效价区间与作废规格数同样要跨 SKC 行合并：状态表按 skuId 并集，作废个数**从合并后的状态表重算**
 * （而不是把各行的计数相加）—— 这样计数永远与本行存的状态表一致，同一 skuId 在多行出现也只算一次。
 */
export function aggregateRows(items, now, statusBucket = null) {
  const map = new Map();
  for (const it of items) {
    const r = toRow(it, now, statusBucket);
    const cur = map.get(r.product_id);
    if (!cur) { map.set(r.product_id, r); continue; }

    if (cur.skc_top_status !== TOP_STATUS_ON_SALE && r.skc_top_status === TOP_STATUS_ON_SALE) {
      // 以在售的那条为主行（名称/类目/图 更贴近在售态），再把已有的合并进来
      r.sku_count += cur.sku_count;
      r.price_min = pickMin(r.price_min, cur.price_min);
      r.price_max = pickMax(r.price_max, cur.price_max);
      r.price_min_valid = pickMin(r.price_min_valid, cur.price_min_valid);
      r.price_max_valid = pickMax(r.price_max_valid, cur.price_max_valid);
      r.sku_review_json = mergeReviewJson(r.sku_review_json, cur.sku_review_json);
      r.sku_invalid_count = invalidSkuCountOf(r.sku_review_json);
      map.set(r.product_id, r);
      continue;
    }

    cur.sku_count += r.sku_count;
    cur.price_min = pickMin(cur.price_min, r.price_min);
    cur.price_max = pickMax(cur.price_max, r.price_max);
    cur.price_min_valid = pickMin(cur.price_min_valid, r.price_min_valid);
    cur.price_max_valid = pickMax(cur.price_max_valid, r.price_max_valid);
    cur.sku_review_json = mergeReviewJson(cur.sku_review_json, r.sku_review_json);
    cur.sku_invalid_count = invalidSkuCountOf(cur.sku_review_json);
    if (!cur.image_url) cur.image_url = r.image_url;
    if (cur.skc_status == null) cur.skc_status = r.skc_status;
    if (cur.auto_delete_days == null) cur.auto_delete_days = r.auto_delete_days;
    cur.sales_total = pickMax(cur.sales_total, r.sales_total);
    cur.sales_7d = pickMax(cur.sales_7d, r.sales_7d);
    cur.sku_ids = mergeIdList(cur.sku_ids, r.sku_ids);
  }
  return [...map.values()];
}

/** 批量写入（按 SPU 聚合后写）
 *
 * ⚠ INSERT 列清单与 `ON CONFLICT DO UPDATE SET` 必须同时维护：
 * 之前 image_url / 价格 / sku_count / skc_status / skc_top_status 只出现在 UPDATE 子句里，
 * 于是**首次入库**的商品这些字段全是 NULL，要等第二次同步（走 UPDATE）才补上
 * （实测 data/my-products.db 里 100 行就是这样）。新列一律两边都写。
 */
export function upsertProducts(items, { statusBucket = null } = {}) {
  const now = new Date().toISOString();
  const rows = aggregateRows(items, now, statusBucket);

  const stmt = db.prepare(`
    INSERT INTO products (
      product_id, skc_id, goods_id, name,
      cat1_id, cat1_name, cat2_id, cat2_name, cat3_id, cat3_name,
      leaf_cat_id, leaf_cat_name, remove_status, product_type, source_type, synced_at,
      auto_delete_days,
      image_url, price_min, price_max, price_min_valid, price_max_valid,
      sku_count, skc_status, skc_top_status, sku_review_json, sku_invalid_count,
      sales_total, sales_7d, sku_ids
    ) VALUES (
      @product_id, @skc_id, @goods_id, @name,
      @cat1_id, @cat1_name, @cat2_id, @cat2_name, @cat3_id, @cat3_name,
      @leaf_cat_id, @leaf_cat_name, @remove_status, @product_type, @source_type, @now,
      @auto_delete_days,
      @image_url, @price_min, @price_max, @price_min_valid, @price_max_valid,
      @sku_count, @skc_status, @skc_top_status, @sku_review_json, @sku_invalid_count,
      @sales_total, @sales_7d, @sku_ids
    )
    ON CONFLICT(product_id) DO UPDATE SET
      skc_id = @skc_id, goods_id = @goods_id, name = @name,
      cat1_id = @cat1_id, cat1_name = @cat1_name,
      cat2_id = @cat2_id, cat2_name = @cat2_name,
      cat3_id = @cat3_id, cat3_name = @cat3_name,
      leaf_cat_id = @leaf_cat_id, leaf_cat_name = @leaf_cat_name,
      remove_status = @remove_status, product_type = @product_type,
      source_type = @source_type, synced_at = @now,
      image_url = @image_url, price_min = @price_min, price_max = @price_max,
      price_min_valid = @price_min_valid, price_max_valid = @price_max_valid,
      sku_count = @sku_count, skc_status = @skc_status, skc_top_status = @skc_top_status,
      sku_review_json = @sku_review_json, sku_invalid_count = @sku_invalid_count,
      sales_total = @sales_total, sales_7d = @sales_7d,
      sku_ids = @sku_ids
  `);

  let n = 0;
  const tx = db.transaction((list) => {
    for (const row of list) {
      stmt.run(row);
      n++;
    }
    return n;
  });
  const written = tx(rows);
  return { received: items.length, written };
}

/** 违规条数排序用的相关子查询：与 violationCounts() 数的是同一批行 */
const VIOLATION_COUNT_SQL = '(SELECT COUNT(*) FROM product_violations v WHERE v.product_id = products.product_id)';

/** 查询（本地筛选） */
export function queryProducts(opts = {}) {
  const {
    page = 1, size = 20,
    q,            // 名称 / ID 模糊搜索
    catId,        // 叶子类目 ID
    cat,          // 叶子类目名
    status,       // 0=在售, 非0=已下架（remove_status，历史字段）
    onSale,       // 1=在售（skc_top_status=100）, 0=不在售
    saleStatus,   // 四档在售状态精确值：0 / 100 / 200 / 300
    salesMax,     // 销量上限（填 0 = 只看零动销）
    priceMin,     // 申报价下限（分）
    priceMax,     // 申报价上限（分）
    hasInvalidSku, // 含已作废规格：'1'=有 / '0'=明确没有 / 缺省=不限
    violationOnly, // 只看有「违规待整改」的商品
    sort = 'default',
  } = opts;

  const where = [];
  const params = {};

  if (q) {
    where.push('(name LIKE @q OR CAST(product_id AS TEXT) LIKE @q OR CAST(goods_id AS TEXT) LIKE @q OR CAST(skc_id AS TEXT) LIKE @q OR sku_ids LIKE @q)');
    params.q = `%${q}%`;
  }
  if (catId) { where.push('leaf_cat_id = @catId'); params.catId = Number(catId); }
  if (cat) { where.push('leaf_cat_name = @cat'); params.cat = cat; }
  if (status != null && status !== '') {
    where.push('remove_status = @status');
    params.status = Number(status);
  }
  if (onSale != null && onSale !== '') {
    where.push(Number(onSale) ? 'skc_top_status = 100' : '(skc_top_status IS NULL OR skc_top_status != 100)');
  }
  if (saleStatus != null && saleStatus !== '') {
    where.push('skc_top_status = @saleStatus');
    params.saleStatus = Number(saleStatus);
  }
  if (salesMax != null && salesMax !== '') {
    where.push('COALESCE(sales_total, 0) <= @salesMax');
    params.salesMax = Number(salesMax);
  }
  // 申报价筛选/排序一律按**有效价**（已作废规格不计入），与列表里显示的数字同一个口径；
  // 未重新同步过的行回退到旧口径 price_min —— 否则他们会整批从价格筛选里消失（那种「商品不见了」比口径不一致更难排查）。
  const priceCol = 'COALESCE(price_min_valid, price_min)';
  if (priceMin != null && priceMin !== '') { where.push(`${priceCol} >= @priceMin`); params.priceMin = Number(priceMin); }
  if (priceMax != null && priceMax !== '') { where.push(`${priceCol} <= @priceMax`); params.priceMax = Number(priceMax); }
  // 含已作废规格三态：'1'=有 / '0'=**明确没有** / 缺省=不限。
  // '0' 只匹配 = 0，不把 NULL（没同步过状态）当成「没有」—— 那是假绿（同账号在线三态口径）。
  if (hasInvalidSku === '1' || hasInvalidSku === 1 || hasInvalidSku === true) {
    where.push('sku_invalid_count > 0');
  } else if (hasInvalidSku === '0' || hasInvalidSku === 0 || hasInvalidSku === false) {
    where.push('sku_invalid_count = 0');
  }
  if (violationOnly) where.push('product_id IN (SELECT product_id FROM product_violations)');

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const orderSql = {
    name_asc: 'ORDER BY name ASC',
    name_desc: 'ORDER BY name DESC',
    id_desc: 'ORDER BY product_id DESC',
    id_asc: 'ORDER BY product_id ASC',
    price_asc: `ORDER BY (${priceCol} IS NULL), ${priceCol} ASC`,
    price_desc: `ORDER BY (${priceCol} IS NULL), ${priceCol} DESC`,
    sales_asc: 'ORDER BY COALESCE(sales_total, 0) ASC, product_id DESC',
    sales_desc: 'ORDER BY COALESCE(sales_total, 0) DESC, product_id DESC',
    // 违规条数与列表里的「违规待整改 N」同源：都数 product_violations 的行数
    violation_desc: `ORDER BY ${VIOLATION_COUNT_SQL} DESC, product_id DESC`,
    violation_asc: `ORDER BY ${VIOLATION_COUNT_SQL} ASC, product_id DESC`,
    default: 'ORDER BY product_id DESC',
  }[sort] ?? 'ORDER BY product_id DESC';

  const total = db.prepare(`SELECT COUNT(*) AS n FROM products ${whereSql}`).get(params).n;

  const rows = db.prepare(`
    SELECT * FROM products ${whereSql} ${orderSql} LIMIT @limit OFFSET @offset
  `).all({ ...params, limit: size, offset: (page - 1) * size });

  // 违规条数单独查一次再合并：避免 JOIN 让 products.product_id 在既有筛选/排序里变歧义
  const counts = violationCounts(rows.map((r) => r.product_id));

  return {
    total,
    page,
    size,
    items: rows.map((r) => mapRow(r, counts.get(r.product_id) ?? 0)),
  };
}

/** 单行 DB 记录 → 前端列表项（本地查询与命中查询共用同一形状） */
function mapRow(r, violationCount = 0) {
  const invalid = invalidPriceRangeOf(r.sku_review_json);
  return {
    productId: r.product_id,
    skcId: r.skc_id,
    goodsId: r.goods_id,
    name: r.name,
    category: r.leaf_cat_name,
    // 叶子类目 ID：前端「选择商品」两列待办（item.keys=['productId','catId']）的第二列取值。
    // 键名与 TaskConfigPanel.vue 的 PICK_FIELD_MAP.catId 对齐（= 商品库列名 products.leaf_cat_id）。
    leaf_cat_id: r.leaf_cat_id,
    categoryPath: [r.cat1_name, r.cat2_name, r.cat3_name].filter(Boolean).join(' / '),
    removeStatus: r.remove_status,
    skcTopStatus: r.skc_top_status,
    saleStatus: r.skc_top_status,
    onSale: r.skc_top_status === TOP_STATUS_ON_SALE,
    autoDeleteDays: r.auto_delete_days,
    salesTotal: r.sales_total,
    sales7d: r.sales_7d,
    skuIds: r.sku_ids ? r.sku_ids.split(',') : [],
    imageUrl: r.image_url,
    priceMin: r.price_min,
    priceMax: r.price_max,
    // 已作废规格不计入的申报价区间；NULL = 这一行还没同步过状态（前端要显式标注，不能当 0）
    priceMinValid: r.price_min_valid,
    priceMaxValid: r.price_max_valid,
    skuInvalidCount: r.sku_invalid_count,
    // 下面两个只用于展示「被排除的是什么」；**不进筛选/排序**
    priceMinInvalid: invalid.min,
    priceMaxInvalid: invalid.max,
    skuCount: r.sku_count,
    syncedAt: r.synced_at,
    violationCount,
  };
}

/**
 * 接口原始行 → 前端列表项（用于 SPU/SKC/SKU 实时查询；不写本地库，避免污染四档口径）
 * 注意：实时行的 skcTopStatus 是该 SPU 的代表状态，不等价于四档筛选口径。
 */
export function mapLiveRow(it) {
  const { min, max } = priceRangeOf(it);
  const valid = validPriceRangeOf(it);
  const reviewJson = skuReviewJsonOf(it);
  const invalid = invalidPriceRangeOf(reviewJson);
  return {
    productId: Number(it.productId),
    skcId: Number(it.productSkcId ?? 0),
    goodsId: Number(it.goodsId ?? 0),
    name: it.productName ?? '',
    category: it.leafCat?.catName ?? '',
    categoryPath: [it.categories?.cat1?.catName, it.categories?.cat2?.catName, it.categories?.cat3?.catName].filter(Boolean).join(' / '),
    removeStatus: it.removeStatus ?? 0,
    saleStatus: it.skcTopStatus ?? null,
    onSale: it.skcTopStatus === TOP_STATUS_ON_SALE,
    autoDeleteDays: it.autoDeleteRemainingDays ?? null,
    salesTotal: it.productTotalSalesVolume ?? null,
    sales7d: it.last7DaysSalesVolume ?? null,
    skuIds: (it.productSkuSummaries ?? []).map((x) => String(x.productSkuId)).filter(Boolean),
    imageUrl: it.mainImageUrl ?? null,
    priceMin: min,
    priceMax: max,
    priceMinValid: valid.min,
    priceMaxValid: valid.max,
    skuInvalidCount: invalidSkuCountOf(reviewJson),
    priceMinInvalid: invalid.min,
    priceMaxInvalid: invalid.max,
    skuCount: (it.productSkuSummaries ?? []).length,
    syncedAt: null,
  };
}

/**
 * 某个 SPU 的逐 SKU 申报状态：`{ skuId: priceReviewStatus }`（详情抽屉用）。
 *
 * 为什么不塞进列表行：列表一页 200 行，每行都拖一份 JSON 不划算；而详情一次只问一个 SPU。
 * 平台详情接口（`/visage-agent-seller/product/query`）**不返回** priceReviewStatus，
 * 所以详情里的申报状态只能由本地库这份同步成果补上（按 skuId 关联）。
 * 返回空对象 = 该 SPU 还没同步过状态（前端显示「未同步」，不猜）。
 */
export function getSkuReviewMap(productId) {
  const row = db.prepare('SELECT sku_review_json FROM products WHERE product_id = ?').get(Number(productId));
  const m = parseReviewJson(row?.sku_review_json);
  if (!m) return {};
  return Object.fromEntries(Object.entries(m).map(([id, v]) => [id, Array.isArray(v) ? v[0] : v]));
}

/** 本地精确命中：SPU(productId) / SKC(productSkcId) / goodsId（用户粘的一般是完整 ID，用 = 而非 LIKE） */
export function lookupProduct(q) {
  const s = String(q).trim();
  if (!/^\d+$/.test(s)) return [];
  const n = Number(s);
  const rows = db.prepare(`
    SELECT * FROM products
    WHERE product_id = ? OR skc_id = ? OR goods_id = ?
       OR INSTR(',' || COALESCE(sku_ids, '') || ',', ',' || ? || ',') > 0
    LIMIT 5
  `).all(n, n, n, String(n));
  return rows.map((r) => {
    const matchedBy = r.product_id === n ? 'SPU'
      : r.skc_id === n ? 'SKC'
        : r.goods_id === n ? 'goodsId' : 'SKU';
    return { ...mapRow(r), matchedBy };
  });
}

/**
 * 类目分布（用于筛选下拉）
 *
 * 注意：同时给出「全库」与「在售」两个计数 —— 因为下拉数字不跟随状态筛选会让人以为对不上
 * （例如 收纳箱 全库 7868 / 在售 2865）。前端按当前状态选一个显示。
 *
 * 类目名用 **leafCat（叶子类目，发布商品时选的最末级类目）**；
 * 它不是 categories.cat1~3（平台展示类目路径）里的名字 —— 两套目录一一对应但叫法常不同。
 */
export function categoryStats() {
  return db.prepare(`
    SELECT leaf_cat_name AS name, leaf_cat_id AS id,
           COUNT(*) AS count,
           SUM(CASE WHEN skc_top_status = ${TOP_STATUS_ON_SALE} THEN 1 ELSE 0 END) AS countOnSale
    FROM products WHERE leaf_cat_name != ''
    GROUP BY leaf_cat_name, leaf_cat_id
    ORDER BY count DESC
  `).all();
}

/** 总体统计 */
export function productStats() {
  const total = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  const onSale = db.prepare('SELECT COUNT(*) AS n FROM products WHERE skc_top_status = ?').get(TOP_STATUS_ON_SALE).n;
  const withImage = db.prepare('SELECT COUNT(*) AS n FROM products WHERE image_url IS NOT NULL').get().n;
  const withPrice = db.prepare('SELECT COUNT(*) AS n FROM products WHERE price_min IS NOT NULL').get().n;
  const zeroSales = db.prepare('SELECT COUNT(*) AS n FROM products WHERE skc_top_status = ? AND COALESCE(sales_total, 0) = 0').get(TOP_STATUS_ON_SALE).n;
  const byStatus = db.prepare(`
    SELECT remove_status AS status, COUNT(*) AS count
    FROM products GROUP BY remove_status
  `).all();
  const bySaleStatus = db.prepare(`
    SELECT skc_top_status AS status, COUNT(*) AS count
    FROM products GROUP BY skc_top_status
  `).all();
  const countOf = (v) => bySaleStatus.find((x) => x.status === v)?.count ?? 0;
  const lastSync = db.prepare("SELECT value FROM sync_state WHERE key = 'last_sync'").get()?.value ?? null;
  return {
    total,
    onSale,
    offSale: countOf(SALE_STATUS.OFF),
    offTerminated: countOf(SALE_STATUS.OFF_TERMINATED),
    deleted: countOf(SALE_STATUS.DELETED),
    stale: countOf(SALE_STATUS.STALE),
    withImage,
    withPrice,
    zeroSales,
    byStatus,
    bySaleStatus,
    lastSync,
  };
}

/**
 * 分布统计：价格带 / 类目 / 类目×价格带矩阵
 * 数据量只有 2 万多行，一次 SELECT 轻量列后在 JS 聚合最简单也最灵活。
 */
export const PRICE_BANDS = [
  { key: '0-2', label: '¥0~2', min: 0, max: 200 },
  { key: '2-5', label: '¥2~5', min: 200, max: 500 },
  { key: '5-10', label: '¥5~10', min: 500, max: 1000 },
  { key: '10-20', label: '¥10~20', min: 1000, max: 2000 },
  { key: '20-50', label: '¥20~50', min: 2000, max: 5000 },
  { key: '50+', label: '¥50+', min: 5000, max: Number.MAX_SAFE_INTEGER },
];

function bandOf(priceFen) {
  if (priceFen == null) return null;
  return PRICE_BANDS.find((b) => priceFen >= b.min && priceFen < b.max)?.key ?? null;
}

export function distribution({ onSale = false } = {}) {
  const where = onSale ? 'WHERE skc_top_status = 100' : '';
  const rows = db.prepare(`
    SELECT leaf_cat_name cat, leaf_cat_id catId, price_min, price_max, sales_total, skc_top_status
    FROM products ${where}
  `).all();

  const cats = new Map();
  const bands = new Map();
  const matrix = new Map();
  let totalSales = 0;
  let zeroSales = 0;

  for (const r of rows) {
    const cat = r.cat || '(未分类)';
    const isOnSale = r.skc_top_status === TOP_STATUS_ON_SALE;
    const sales = r.sales_total ?? 0;
    totalSales += sales;
    if (sales === 0) zeroSales++;

    if (!cats.has(cat)) {
      cats.set(cat, { cat, catId: r.catId, total: 0, onSale: 0, zeroSales: 0, salesSum: 0, priceMin: null, priceMax: null });
    }
    const c = cats.get(cat);
    c.total++;
    if (isOnSale) c.onSale++;
    if (sales === 0) c.zeroSales++;
    c.salesSum += sales;
    c.priceMin = pickMin(c.priceMin, r.price_min);
    c.priceMax = pickMax(c.priceMax, r.price_max);

    const band = bandOf(r.price_min);
    if (band) {
      if (!bands.has(band)) bands.set(band, { band, total: 0, onSale: 0, zeroSales: 0 });
      const b = bands.get(band);
      b.total++;
      if (isOnSale) b.onSale++;
      if (sales === 0) b.zeroSales++;

      const key = `${cat}|${band}`;
      if (!matrix.has(key)) matrix.set(key, { cat, band, total: 0, zeroSales: 0 });
      const m = matrix.get(key);
      m.total++;
      if (sales === 0) m.zeroSales++;
    }
  }

  const categories = [...cats.values()].sort((a, b) => b.total - a.total);
  const priceBands = PRICE_BANDS.map((b) => bands.get(b.key) ?? { band: b.key, total: 0, onSale: 0, zeroSales: 0 });

  return {
    totals: {
      total: rows.length,
      onSale: rows.filter((r) => r.skc_top_status === TOP_STATUS_ON_SALE).length,
      zeroSales,
      categoryCount: categories.length,
      salesSum: totalSales,
    },
    priceBands: priceBands.map((b, i) => ({ ...b, label: PRICE_BANDS[i].label, min: PRICE_BANDS[i].min, max: PRICE_BANDS[i].max })),
    categories,
    matrix: [...matrix.values()],
  };
}

/** 导出全部（按筛选） */
export function exportProducts(opts = {}) {
  const all = [];
  let page = 1;
  while (true) {
    const r = queryProducts({ ...opts, page, size: 1000 });
    all.push(...r.items);
    if (all.length >= r.total || !r.items.length || page > 50) break;
    page++;
  }
  return all;
}

export function setSyncState(key, value) {
  db.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?')
    .run(key, value, value);
}

/** 回写单个 SPU 的下架状态（值取自 Temu 返回的 removeStatus，不做推测） */
export function setRemoveStatus(productId, removeStatus) {
  return db.prepare('UPDATE products SET remove_status = ?, synced_at = ? WHERE product_id = ?')
    .run(Number(removeStatus), new Date().toISOString(), Number(productId)).changes;
}

/**
 * 标记本地残留行：四档全量同步结束后，synced_at 早于本次开始的行 = Temu 已不返回的老数据。
 * 标成 STALE(-1)，这样四档计数就能与接口总数逐一核对上。
 */
export function markStaleProducts(runStartedAt) {
  return db.prepare('UPDATE products SET skc_top_status = ? WHERE synced_at < ?')
    .run(SALE_STATUS.STALE, runStartedAt).changes;
}

export function clearProducts() {
  db.exec('DELETE FROM products');
}

/* ── 「违规待整改」明细 ────────────────────────────────
 * 数据源：POST /api/kiana/mms/robin/queryPunishInfo { productId }
 * Temu 每次返回的是该 SPU「当前有效」的违规，所以写入用「先删后插」：
 * 整改完成/已过期的违规会自然消失，不需要额外对账。
 */

/** 覆盖写入某个 SPU 的违规明细（syncedAt 传本次同步开始时间，供最后清理残留行） */
export function replaceViolations(productId, list, syncedAt) {
  const pid = Number(productId);
  const rows = Array.isArray(list) ? list : [];
  const ins = db.prepare(`
    INSERT INTO product_violations (
      product_id, site_id, site_name, punish_type, reason, details, suggestion,
      punish_start_ts, punish_start_at, synced_at
    ) VALUES (
      @product_id, @site_id, @site_name, @punish_type, @reason, @details, @suggestion,
      @punish_start_ts, @punish_start_at, @synced_at
    )
  `);

  return db.transaction(() => {
    db.prepare('DELETE FROM product_violations WHERE product_id = ?').run(pid);
    for (const it of rows) {
      const ts = Number.isFinite(Number(it.punishStartTimestamp)) ? Number(it.punishStartTimestamp) : null;
      ins.run({
        product_id: pid,
        site_id: it.siteId == null ? null : Number(it.siteId),
        site_name: it.site ?? '',
        punish_type: it.type ?? null,
        reason: it.reason ?? null,
        details: it.details ?? null,
        suggestion: it.suggestion ?? null,
        punish_start_ts: ts,
        punish_start_at: ts == null ? null : new Date(ts).toISOString(),
        synced_at: syncedAt,
      });
    }
    return rows.length;
  })();
}

/**
 * 清理本次同步没写到的违规行：整轮同步结束后，synced_at 早于本次开始时间的行
 * 说明该 SPU 本次已不再有违规（或已不在扫描结果里），删掉才能让本地与 Temu 一致。
 * 只在整轮成功跑完时调用。
 */
export function pruneViolations(runStartedAt) {
  return db.prepare('DELETE FROM product_violations WHERE synced_at < ?').run(runStartedAt).changes;
}

/** 批量取一批 SPU 的违规条数 → Map<productId, count> */
export function violationCounts(productIds) {
  const ids = [...new Set((productIds ?? []).map(Number).filter(Number.isFinite))];
  const out = new Map();
  if (!ids.length) return out;
  const placeholders = ids.map(() => '?').join(',');
  for (const r of db.prepare(`
    SELECT product_id, COUNT(*) AS n FROM product_violations
    WHERE product_id IN (${placeholders}) GROUP BY product_id
  `).all(...ids)) {
    out.set(r.product_id, r.n);
  }
  return out;
}

/** 违规明细查询（带商品名，供接口直接返回） */
export function queryViolations({ page = 1, size = 50, productId, q } = {}) {
  const where = [];
  const params = {};
  if (productId) { where.push('v.product_id = @productId'); params.productId = Number(productId); }
  if (q) { where.push('(p.name LIKE @q OR CAST(v.product_id AS TEXT) LIKE @q)'); params.q = `%${q}%`; }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = db.prepare(`
    SELECT COUNT(*) AS n FROM product_violations v
    LEFT JOIN products p ON p.product_id = v.product_id
    ${whereSql}
  `).get(params).n;

  const rows = db.prepare(`
    SELECT v.*, p.name AS product_name, p.image_url AS image_url
    FROM product_violations v
    LEFT JOIN products p ON p.product_id = v.product_id
    ${whereSql}
    ORDER BY COALESCE(v.punish_start_ts, 0) DESC, v.product_id DESC
    LIMIT @limit OFFSET @offset
  `).all({ ...params, limit: size, offset: (page - 1) * size });

  return {
    total,
    page,
    size,
    items: rows.map((r) => ({
      productId: r.product_id,
      name: r.product_name ?? '',
      imageUrl: r.image_url ?? null,
      siteId: r.site_id,
      site: r.site_name,
      type: r.punish_type,
      reason: r.reason,
      details: r.details,
      suggestion: r.suggestion,
      punishStartTs: r.punish_start_ts,
      punishStartAt: r.punish_start_at,
      syncedAt: r.synced_at,
    })),
  };
}

/** 全部商品 SPU（违规扫描的输入：列表接口不接受深度翻页，只能分批按 SPU 查） */
export function listProductIds() {
  return db.prepare('SELECT product_id FROM products ORDER BY product_id').all().map((r) => r.product_id);
}

/** 违规统计（条数 / 涉及 SPU 数 / 上次同步时间） */
export function violationStats() {
  const rows = db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT product_id) AS spu FROM product_violations').get();
  const lastSync = db.prepare("SELECT value FROM sync_state WHERE key = 'last_violation_sync'").get()?.value ?? null;
  return { total: rows.n, productCount: rows.spu, lastSync };
}

export { db, DB_PATH };
