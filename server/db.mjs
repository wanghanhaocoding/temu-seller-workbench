/**
 * 本地数据库 —— 采集商品库
 *
 * 表设计：
 *   collected_goods   采集的商品（goodsId 唯一）
 *   collect_log       采集记录（每次采集的元信息）
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve('data');
// 可用 TEMU_DB_PATH 覆盖（供只读/副本校验脚本指向临时库，避免在真库上执行建表等副作用）
// 与 server/product-db.mjs:15 同构的加法式修正；不设该环境变量时行为不变（仍是 data/temu.db）。
// 为什么必须支持：ensureDetailJsonColumn 要在临时副本上被验证（OP-04 / R-13），
// 若路径硬编码，任何 `import './server/db.mjs'` 都会打开真库并补列，
// scripts/verify-all.mjs 为子脚本设的 TEMU_DB_PATH 隔离对 db.mjs 会完全失效。
const DB_PATH = process.env.TEMU_DB_PATH ? path.resolve(process.env.TEMU_DB_PATH) : path.join(DATA_DIR, 'temu.db');

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS collected_goods (
  goods_id     TEXT PRIMARY KEY,
  title        TEXT,
  en_title     TEXT,
  image        TEXT,
  price        INTEGER,
  sales        INTEGER,
  mall_id      TEXT,
  url          TEXT,
  tags         TEXT,
  keyword      TEXT,
  first_seen   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  detail_json  TEXT
);

CREATE INDEX IF NOT EXISTS idx_price ON collected_goods(price);
CREATE INDEX IF NOT EXISTS idx_sales ON collected_goods(sales);
CREATE INDEX IF NOT EXISTS idx_keyword ON collected_goods(keyword);
CREATE INDEX IF NOT EXISTS idx_mall ON collected_goods(mall_id);

CREATE TABLE IF NOT EXISTS collect_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword      TEXT,
  count        INTEGER,
  created_at   TEXT NOT NULL
);
`);

/**
 * 幂等补列：collected_goods.detail_json（JSON 文本，存采集详情 envelope）
 *
 * 为什么必须有这个函数：`CREATE TABLE IF NOT EXISTS` 对已存在的表是 no-op，
 *   所以只改上面的建表文本对现存 138 行的库完全无效 —— 必须补一条 ADD COLUMN
 *   语句（先例：server/product-db.mjs:53、server/task-runner.mjs:89）。
 * 为什么安全 / 可回滚：可空 + 无 DEFAULT + 无 NOT NULL ⇒ 只改 sqlite_schema 文本、
 *   不重写表内容、既有行读回 NULL；不牵连任何索引 / 视图 / 触发器（findings U5
 *   的 6 条安全论证）。
 * 生产库上的 DDL 只有这一处（import 期一次，调用点在下方）；执行前必须先跑
 *   `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套 —— WAL 里压着 ≥33 页数据，
 *   只 cp .db 会丢数据）。
 * 幂等：先探测列是否已存在，已存在即跳过。失败即 throw，绝不静默吞异常。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库）
 * @returns {{ skipped: boolean, before: number, after: number }}
 */
export function ensureDetailJsonColumn(handle = db) {
  // DDL 文本只写一遍：可复算准则要求这条语句的字面量在 server/db.mjs 里恰好出现 1 次（写入清单与 exec 共用它）
  const DETAIL_JSON_DDL = 'ALTER TABLE collected_goods ADD COLUMN detail_json TEXT';
  const before = handle.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
  const has = handle.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods') WHERE name = 'detail_json'").get().n;
  if (has) {
    // 新建库的建表 DDL 已经带这一列，空库跳过不算事件，不打日志；
    // 有数据的库「已被补列」才值得记一笔（也让 import 期输出对脚本化复算友好）。
    if (before > 0) console.log('[migrate] collected_goods.detail_json 已存在，跳过（rows=' + before + '）');
    return { skipped: true, before, after: before };
  }
  // 写入清单（Session 硬约束：每次真写前把将写入的内容逐条打印出来，不得静默）
  console.log('[write-manifest] ' + DETAIL_JSON_DDL + ' @ ' + handle.name + ' (rows=' + before + ', 可空 / 无 DEFAULT / 无 NOT NULL / 不建索引)');
  handle.pragma('busy_timeout = 8000'); // 常驻 api-server 持连接，避免 SQLITE_BUSY
  handle.transaction(() => {
    handle.exec(DETAIL_JSON_DDL);
  })();
  const after = handle.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
  const added = handle.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods') WHERE name = 'detail_json'").get().n === 1;
  console.log('[migrate] collected_goods.detail_json rows: ' + before + ' -> ' + after + ', column_added=' + added);
  if (!added || after !== before) throw new Error('[migrate] 校验失败：column_added=' + added + ', rows ' + before + '->' + after);
  return { skipped: false, before, after };
}
ensureDetailJsonColumn();

/**
 * 批量写入采集结果（按 goods_id upsert）
 * @returns {{ inserted: number, updated: number }}
 */
export function upsertGoods(items) {
  const now = new Date().toISOString();

  const exists = db.prepare('SELECT goods_id FROM collected_goods WHERE goods_id = ?');
  const insert = db.prepare(`
    INSERT INTO collected_goods
      (goods_id, title, en_title, image, price, sales, mall_id, url, tags, keyword, first_seen, last_seen)
    VALUES
      (@goods_id, @title, @en_title, @image, @price, @sales, @mall_id, @url, @tags, @keyword, @now, @now)
  `);
  const update = db.prepare(`
    UPDATE collected_goods SET
      title = @title, en_title = @en_title, image = @image,
      price = @price, sales = @sales, mall_id = @mall_id, url = @url,
      tags = @tags, keyword = @keyword, last_seen = @now
    WHERE goods_id = @goods_id
  `);

  let inserted = 0;
  let updated = 0;

  const tx = db.transaction((rows) => {
    for (const it of rows) {
      const row = {
        goods_id: String(it.goodsId),
        title: it.title ?? '',
        en_title: it.enTitle ?? '',
        image: it.image ?? '',
        price: typeof it.price === 'number' ? it.price : null,
        sales: Number(it.sales) || 0,
        mall_id: String(it.mallId ?? ''),
        url: it.url ?? '',
        tags: JSON.stringify(it.tags ?? []),
        keyword: it.keyword ?? '',
        now,
      };
      if (exists.get(row.goods_id)) {
        update.run(row);
        updated++;
      } else {
        insert.run(row);
        inserted++;
      }
    }
  });

  tx(items);
  return { inserted, updated };
}

/**
 * 写入单个采集商品的详情（detail_json 的写侧）；upsertGoods 保持 12 列口径不动。
 *
 * 为什么单独一条 UPDATE：详情是「行已存在之后的二次写」，独立成函数既不动 :59-62 的
 *   12 列 INSERT 与 :65 起的 UPDATE，也让门禁失败的请求在 upsertGoods 之前就整批 throw
 *   （零行级副作用）。detail 可为 envelope 对象或已是 JSON 文本；对象一律 JSON.stringify 后落库。
 * 调用方（server/api-server.mjs 的 POST /api/collect/import）必须先过 validateDetailForWrite，
 *   本函数不做门禁（纯写）。
 * @param {string} goodsId
 * @param {object|string} detail
 * @returns {{ updated: number }}
 */
export function updateGoodsDetail(goodsId, detail) {
  const text = (typeof detail === 'string') ? detail : JSON.stringify(detail);
  const info = db.prepare('UPDATE collected_goods SET detail_json = ? WHERE goods_id = ?').run(text, String(goodsId));
  return { updated: info.changes };
}

/**
 * 读取单个采集商品的详情（只读出口的读侧）
 *
 * 返回值区分三种状态（供路由区分两种 404）：
 *   · 行不存在                   → null
 *   · 行在但 detail_json 为 NULL → { goodsId, detail: null, detailBytes: 0 }
 *   · 有文本                     → { goodsId, detail: 解析结果（失败为 null）, detailBytes: 文本长度 }
 * 不做任何写入；detailBytes 用源文本长度（不是解析后对象大小），便于 UI 直觉展示。
 * @param {string} goodsId
 * @returns {{goodsId:string,detail:object|null,detailBytes:number}|null}
 */
export function getGoodsDetail(goodsId) {
  const row = db.prepare('SELECT detail_json FROM collected_goods WHERE goods_id = ?').get(String(goodsId));
  if (!row) return null;
  const text = row.detail_json;
  if (text == null) return { goodsId: String(goodsId), detail: null, detailBytes: 0 };
  let detail = null;
  try { detail = JSON.parse(text); } catch { detail = null; }
  return { goodsId: String(goodsId), detail, detailBytes: text.length };
}

/**
 * 采集箱是否已有该 goodsId（只读、幂等）。
 *
 * 为什么收敛到本模块：collected_goods 的读取入口统一收敛在 db.mjs（ARCH-003），
 *   路由不得散写 SQL（与 findGoodsUrlsByIds / findCollectedBaseByIds 同一条约束）。
 * 为什么单次主键查询 + 只 SELECT 1：goods_id 是 PRIMARY KEY（命中索引），
 *   且不物化 detail_json（对比 getGoodsDetail 会读 detail_json），是「存在性」最省的判定。
 * 空 / 缺 goodsId 返回 false（调用方负责把空值判成 400，本函数不做校验、不抛异常）。
 * @param {string|number} goodsId
 * @returns {boolean} 存在返回 true
 */
export function goodsExists(goodsId) {
  const id = goodsId == null ? '' : String(goodsId);
  if (!id) return false;
  return db.prepare('SELECT 1 AS x FROM collected_goods WHERE goods_id = ? LIMIT 1').get(id) != null;
}

/**
 * 读取单个采集商品「发布肉」所需的最小列（发布链路的唯一读入口，ARCH-003）。
 * 为什么收敛到这里：`collected_goods` 的列名/排序口径原散在 publish-template-merge.mjs 与
 *   publish-from-collect-task.mjs 两处，加列或改名需多处同改、漏改只会在运行时以 `no such column` 爆出。
 *   现由本模块（唯一数据访问模块）提供具名列的只读查询，业务模块不再持有 SQL 文本。
 * @param {string|number} goodsId
 * @returns {{goods_id:string,title:string,en_title:string,detail_json:string|null}|null}
 */
export function getCollectedGoodsRow(goodsId) {
  return db
    .prepare('SELECT goods_id, title, en_title, detail_json FROM collected_goods WHERE goods_id = ?')
    .get(String(goodsId)) ?? null;
}

/**
 * 采集箱候选只读列表（ARCH-003）：返回每行 goodsId / title / fetchStatus（服务端解析 detail_json）。
 * 业务模块（任务定义的 listCandidates）只消费本导出，不再内联 SQL 或自行开库。
 * @param {{limit?: number}} [opts]
 * @returns {{goodsId:string,title:string,fetchStatus:string}[]}
 */
export function listCollectedSummaries({ limit = 200 } = {}) {
  const rows = db
    .prepare('SELECT goods_id, title, detail_json FROM collected_goods ORDER BY last_seen DESC LIMIT ?')
    .all(Math.min(500, Number(limit) || 200));
  return rows.map((r) => {
    let fetchStatus = 'none';
    try { fetchStatus = JSON.parse(r.detail_json ?? 'null')?.fetchStatus ?? 'none'; } catch { fetchStatus = 'parse_error'; }
    return { goodsId: r.goods_id, title: r.title ?? '', fetchStatus };
  });
}

/**
 * 批量按主键取 goods_id → url（PERF-002）：单次 `WHERE goods_id IN (...)` 命中主键索引，
 * 只选必要列（不再 N 次 queryGoods 全表扫 + 最多 N×500 行含 detail_json 物化）。
 * @param {(string|number)[]} goodsIds
 * @returns {Map<string,string|null>}
 */
export function findGoodsUrlsByIds(goodsIds) {
  const ids = [...new Set((goodsIds ?? []).map((x) => String(x)).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT goods_id, url FROM collected_goods WHERE goods_id IN (${placeholders})`)
    .all(...ids);
  for (const r of rows) out.set(r.goods_id, r.url ?? null);
  return out;
}

/**
 * 批量按主键取回「基础 12 列」既有行（import-raw 的「只补空、不清空」合并用，ARCH-003）。
 *
 * 为什么收敛到这里：import-raw 需要按 goods_id 判断行是否已存在并取回既有字段做合并；
 *   这段 SQL 属于 collected_goods 的读入口，必须留在唯一数据访问模块 db.mjs，
 *   不允许在路由里散写 SQL（与 findGoodsUrlsByIds 同一条 ARCH-003 约束）。
 * 为什么单次 IN：主键索引命中；N 行逐条 queryGoods 是全表扫 + 物化 detail_json，O(N) 且昂贵。
 * 只选合并需要的 10 列（不含 detail_json / first_seen），**不 SELECT ***。
 * tags 以库内原始 TEXT 返回；JSON.parse 由调用方（import-raw）负责并在失败时显式告警。
 * 空数组（或全被过滤）返回空 Map。
 * @param {(string|number)[]} goodsIds
 * @returns {Map<string,{goods_id:string,title:string|null,en_title:string|null,image:string|null,mall_id:string|null,url:string|null,price:number|null,sales:number|null,tags:string|null,keyword:string|null}>}
 */
export function findCollectedBaseByIds(goodsIds) {
  const ids = [...new Set((goodsIds ?? []).map((x) => String(x)).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare('SELECT goods_id, title, en_title, image, mall_id, url, price, sales, tags, keyword '
      + `FROM collected_goods WHERE goods_id IN (${placeholders})`)
    .all(...ids);
  for (const r of rows) out.set(r.goods_id, r);
  return out;
}

/** 记录一次采集 */
export function logCollect(keyword, count) {
  db.prepare('INSERT INTO collect_log (keyword, count, created_at) VALUES (?, ?, ?)')
    .run(keyword, count, new Date().toISOString());
}

/**
 * 查询商品
 * @param {object} opts
 * @param {number} opts.page
 * @param {number} opts.size
 * @param {string} opts.keyword
 * @param {string} opts.q          标题模糊搜索
 * @param {number} opts.minPrice
 * @param {number} opts.maxPrice
 * @param {number} opts.minSales
 * @param {string} opts.sort       price_asc | price_desc | sales_desc | newest
 */
export function queryGoods(opts = {}) {
  const {
    page = 1,
    size = 20,
    keyword,
    q,
    minPrice,
    maxPrice,
    minSales,
    sort = 'newest',
  } = opts;

  const where = [];
  const params = {};

  if (keyword) { where.push('keyword = @keyword'); params.keyword = keyword; }
  if (q) { where.push('(title LIKE @q OR en_title LIKE @q OR goods_id = @qExact)'); params.q = `%${q}%`; params.qExact = q; }
  if (minPrice != null) { where.push('price >= @minPrice'); params.minPrice = minPrice; }
  if (maxPrice != null) { where.push('price <= @maxPrice'); params.maxPrice = maxPrice; }
  if (minSales != null) { where.push('sales >= @minSales'); params.minSales = minSales; }

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const orderSql = {
    price_asc: 'ORDER BY price ASC NULLS LAST',
    price_desc: 'ORDER BY price DESC NULLS LAST',
    sales_desc: 'ORDER BY sales DESC',
    newest: 'ORDER BY first_seen DESC',
  }[sort] ?? 'ORDER BY first_seen DESC';

  const total = db.prepare(`SELECT COUNT(*) AS n FROM collected_goods ${whereSql}`).get(params).n;

  const rows = db.prepare(`
    SELECT * FROM collected_goods ${whereSql} ${orderSql} LIMIT @limit OFFSET @offset
  `).all({ ...params, limit: size, offset: (page - 1) * size });

  return {
    total,
    page,
    size,
    items: rows.map(r => ({
      goodsId: r.goods_id,
      title: r.title,
      enTitle: r.en_title,
      image: r.image,
      price: r.price,
      sales: r.sales,
      mallId: r.mall_id,
      url: r.url,
      tags: safeParse(r.tags),
      keyword: r.keyword,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      hasDetail: r.detail_json != null,
    })),
  };
}

/** 批量删除（本地采集库，按 goodsId） */
export function deleteGoods(goodsIds) {
  const ids = (goodsIds ?? []).map(String).filter(Boolean);
  if (!ids.length) return { deleted: 0 };

  const stmt = db.prepare('DELETE FROM collected_goods WHERE goods_id = ?');
  const tx = db.transaction((list) => {
    let n = 0;
    for (const id of list) n += stmt.run(id).changes;
    return n;
  });

  return { deleted: tx(ids) };
}

/** 汇总统计 */
export function stats() {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS total,
      MIN(price) AS priceMin,
      MAX(price) AS priceMax,
      ROUND(AVG(price), 2) AS priceAvg,
      SUM(sales) AS salesTotal,
      COUNT(DISTINCT mall_id) AS malls,
      COUNT(DISTINCT keyword) AS keywords
    FROM collected_goods
  `).get();
  return row;
}

/** 关键词列表 */
export function keywords() {
  return db.prepare(`
    SELECT keyword, COUNT(*) AS n FROM collected_goods
    WHERE keyword != '' GROUP BY keyword ORDER BY n DESC
  `).all();
}

/** 清空 */
export function clearAll() {
  db.exec('DELETE FROM collected_goods; DELETE FROM collect_log;');
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return []; }
}

export { db, DB_PATH };
