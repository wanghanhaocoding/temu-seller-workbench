/**
 * 本地数据库 —— 采集商品库
 *
 * 表设计：
 *   collected_goods   采集的商品（goodsId 唯一）
 *   collect_log       采集记录（每次采集的元信息）
 *   collect_groups    采集箱分组（采集箱页「分组 / 设置分组」，T1 库层新增）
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
  detail_json  TEXT,
  ref_template_id      TEXT,
  group_id             INTEGER,
  infringement_status  INTEGER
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

/* ══════════════════════════════════════════════════════════════════════════
 * 采集箱数据源扩展（T1 库层）
 *   collected_goods 再补 3 个可空列：ref_template_id / group_id / infringement_status
 *   + 新表 collect_groups（分组）
 *   + 新表 collect_templates（商品模板，可 CRUD；首建时从 detail_json 灌种子）
 *   + 从 detail_json 回填 infringement_status（只写新列）
 * 与 ensureDetailJsonColumn 同一套口径：幂等探测 → [write-manifest] → 事务 → 校验，
 *   失败即 throw（不静默）。可空 + 无 DEFAULT + 无 NOT NULL ⇒ 不重写既有行、
 *   既有 12 列逐字节不变；不建索引（保持 structural 回滚可用）。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 采集箱扩展列（顺序 = ALTER 顺序 = 建表文本里的追加顺序，保证「新建库」与「迁移库」cid 一致） */
const COLLECT_EXT_COLUMNS = [
  { name: 'ref_template_id', ddl: 'ALTER TABLE collected_goods ADD COLUMN ref_template_id TEXT' },
  { name: 'group_id', ddl: 'ALTER TABLE collected_goods ADD COLUMN group_id INTEGER' },
  { name: 'infringement_status', ddl: 'ALTER TABLE collected_goods ADD COLUMN infringement_status INTEGER' },
];

/** 分组表 DDL（在本文件只出现 1 次：新建库与迁移库共用同一条，写法与浅式 ADD COLUMN 同源） */
const COLLECT_GROUPS_DDL = `CREATE TABLE IF NOT EXISTS collect_groups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  create_time  TEXT NOT NULL,
  update_time  TEXT NOT NULL
)`;

/**
 * 商品模板表 DDL。
 *
 * 为什么是**真表**而不是从采集数据聚合：竞品「采集商品模板管理」有新增/编辑/删除/创建时间，
 * 那是一张可 CRUD 的表；聚合只能读，做不出这些。
 *
 * `id` **不是自增**：它就是淘金的模板编号（8441/10647…），`collected_goods.ref_template_id`
 * 绑的就是它。竞品「新增」表单第一栏就是手输 ID，所以这里必须是调用方给定。
 *
 * `shop_product_id` / `sku_count` 竞品表里没有，但发布时要用（`product().info(shopProductId)`
 * 取骨架），所以随模板一起存成快照。
 */
const COLLECT_TEMPLATES_DDL = `CREATE TABLE IF NOT EXISTS collect_templates (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL,
  cat_name        TEXT,
  shop_product_id TEXT,
  sku_count       INTEGER,
  create_time     TEXT NOT NULL,
  update_time     TEXT NOT NULL
)`;

const rowsIn = (handle) => handle.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
const templateRowsIn = (handle) => {
  if (!tableExists(handle, 'collect_templates')) return -1;   // 表不在 → 让调用方走建表分支
  return handle.prepare('SELECT COUNT(*) AS n FROM collect_templates').get().n;
};
const tableExists = (handle, name) => handle
  .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name).n === 1;
const columnNames = (handle, table) => handle
  .prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((r) => r.name);

/**
 * 幂等迁移：采集箱扩展 3 列 + collect_groups 表。
 *
 * 为什么必须有：上游竞品采集箱页有「商品模板 / 分组 / 侵权状态」三列，而本库此前只有 12 列 + detail_json。
 *   建表文本改了对**已存在**的表仍是 no-op（`CREATE TABLE IF NOT EXISTS`），故必须 ADD COLUMN。
 * 为什么安全：三列均可空 + 无 DEFAULT + 无 NOT NULL ⇒ 只改 sqlite_schema 文本，不重写行、
 *   既有行读回 NULL；`collect_groups` 是**新表**，与 collected_goods 无外键、无触发器、不建额外索引
 *   （`name UNIQUE` 自带一条 `sqlite_autoindex_collect_groups_1`）。
 * 幂等：逐项探测（列表 + 表），全已存在即跳过；已存在项不重复 ALTER。
 * 落地顺序：先 `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套）→ 本函数（import 期一次）。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库）
 * @returns {{skipped:boolean, addedColumns:string[], createdTable:boolean, createdGroups:boolean, createdTemplates:boolean, seededTemplates:number, before:number, after:number}}
 *   `createdTable` 是 `createdGroups` 的历史别名（check-collect-box-schema.mjs 仍在断言它），
 *   两个值始终相同；新代码请用 createdGroups / createdTemplates。
 */
export function ensureCollectBoxSchema(handle = db) {
  const before = rowsIn(handle);
  const existing = new Set(columnNames(handle, 'collected_goods'));
  const missing = COLLECT_EXT_COLUMNS.filter((c) => !existing.has(c.name));
  const hasGroups = tableExists(handle, 'collect_groups');
  const hasTemplates = tableExists(handle, 'collect_templates');

  if (!missing.length && hasGroups && hasTemplates) {
    if (before > 0) console.log('[migrate] 采集箱扩展（ref_template_id/group_id/infringement_status + collect_groups + collect_templates）已存在，跳过（rows=' + before + '）');
    return { skipped: true, addedColumns: [], createdTable: false, before, after: before };
  }

  // 写入清单（Session 硬约束：每次真写前把将写入的内容逐条打印出来，不得静默）
  for (const c of missing) {
    console.log('[write-manifest] ' + c.ddl + ' @ ' + handle.name + ' (rows=' + before + ', 可空 / 无 DEFAULT / 无 NOT NULL / 不建索引)');
  }
  if (!hasGroups) {
    console.log('[write-manifest] ' + COLLECT_GROUPS_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name + ' (新表 / 无外键 / name UNIQUE 自带 1 条隐式索引)');
  }
  if (!hasTemplates) {
    console.log('[write-manifest] ' + COLLECT_TEMPLATES_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name + ' (新表 / 无外键 / id 由调用方给定=淘金模板编号)');
  }

  handle.pragma('busy_timeout = 8000'); // 常驻 api-server 持连接，避免 SQLITE_BUSY
  handle.transaction(() => {
    for (const c of missing) handle.exec(c.ddl);
    if (!hasGroups) handle.exec(COLLECT_GROUPS_DDL);
    if (!hasTemplates) handle.exec(COLLECT_TEMPLATES_DDL);
  })();

  // 一次性种子：把采集数据里已存在的模板灌进新表。
  // 为什么必须种子：模板早就埋在 detail_json 里，不灌进去用户看到的是一个空表，
  // 而「商品模板」列本来能显示名字。灌完这张表就是唯一真相源，此后与采集数据无关。
  //
  // 幂等判据是「**表行数为 0**」而不是「表不存在」：建表提交后、种子插到一半时崩溃，
  // 表已存在但只有部分行 —— 用「表不存在」判断的话下次启动 hasTemplates=true，
  // 种子永不重跑，缺的模板没有任何自愈路径。用 INSERT OR IGNORE + 行数判空，
  // 任何半途状态都能在下次启动自愈（15 行，成本可忽略）。
  // 顺带解掉并发首迁：两个进程同时首迁都看到空表并各自灌，裸 INSERT 会撞主键
  // 让后到者进程起不来；OR IGNORE 下后者静默跳过。
  let seeded = 0;
  if (!hasTemplates || templateRowsIn(handle) === 0) {
    seeded = seedCollectTemplates(handle);
  }

  const after = rowsIn(handle);
  const nowCols = new Set(columnNames(handle, 'collected_goods'));
  const stillMissing = COLLECT_EXT_COLUMNS.filter((c) => !nowCols.has(c.name)).map((c) => c.name);
  const groupsNow = tableExists(handle, 'collect_groups');
  const templatesNow = tableExists(handle, 'collect_templates');
  console.log('[migrate] 采集箱扩展 added=[' + missing.map((c) => c.name).join(',') + '] collect_groups=' + groupsNow + ' collect_templates=' + templatesNow + ' seeded=' + seeded + ' rows: ' + before + ' -> ' + after);
  if (stillMissing.length || !groupsNow || !templatesNow) {
    throw new Error('[migrate] 校验失败：缺列=' + stillMissing.join(',') + ', collect_groups=' + groupsNow + ', collect_templates=' + templatesNow);
  }
  if (after !== before) throw new Error('[migrate] 校验失败：rows ' + before + ' -> ' + after + '（迁移不得增删行）');
  return { skipped: false, addedColumns: missing.map((c) => c.name), createdTable: !hasGroups, createdGroups: !hasGroups, createdTemplates: !hasTemplates, seededTemplates: seeded, before, after };
}

/**
 * 从采集数据聚合模板并灌进 `collect_templates`（幂等：只在表空时调用）。
 *
 * `create_time` 取该模板被引用项里**最早的 `raw.create_time`** —— 那是淘金侧真实存在的时间，
 * 比「导入本工具的此刻」更接近事实；取不到才退 now()。
 *
 * SQL 留在本文件（ARCH-003：`collected_goods` 的读取只在 db.mjs）。用 json_extract 只取模板段，
 * 不物化整行 26KB 的 detail_json。
 *
 * @returns {number} 灌入的行数
 */
function seedCollectTemplates(handle = db) {
  const rows = listCollectTemplateRows(handle);

  const byId = new Map();
  for (const r of rows) {
    let tpl = null;
    try { tpl = JSON.parse(String(r.templateJson ?? 'null')); } catch { /* 坏行跳过，不阻断种子 */ }
    if (!tpl?.id) continue;
    const id = String(tpl.id);
    const itemTime = r.itemCreateTime ? String(r.itemCreateTime) : null;
    let rec = byId.get(id);
    if (!rec) {
      const p = Array.isArray(tpl.data?.products) ? tpl.data.products[0] : null;
      rec = {
        id,
        name: tpl.name ?? '',
        catName: tpl.cat_name ?? null,
        shopProductId: p?.productId != null && p.productId !== '' ? String(p.productId) : null,
        skuCount: Array.isArray(tpl.data?.productSkuSpecTableData) ? tpl.data.productSkuSpecTableData.length : 0,
        earliest: itemTime,
      };
      byId.set(id, rec);
    } else if (itemTime && (!rec.earliest || itemTime < rec.earliest)) {
      rec.earliest = itemTime;
    }
  }

  const now = nowIso();
  const ins = handle.prepare(`
    INSERT OR IGNORE INTO collect_templates (id, name, cat_name, shop_product_id, sku_count, create_time, update_time)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  let n = 0;
  handle.transaction(() => {
    for (const t of byId.values()) {
      // 淘金的 'YYYY-MM-DD HH:mm:ss' 不是 ISO-8601；补成 ISO 才好被前端 dayjs 稳定解析
      const ct = t.earliest ? `${t.earliest.replace(' ', 'T')}Z` : now;
      // OR IGNORE：已存在的行 changes=0。只数真插入的，日志才反映「这次补了多少」
      if (ins.run(t.id, t.name, t.catName, t.shopProductId, t.skuCount, ct, now).changes > 0) n++;
    }
  })();
  console.log('[collect_templates] seeded ' + n + ' rows from collected_goods.detail_json（聚合到 ' + byId.size + ' 个，其余已存在则忽略）');
  return n;
}

/**
 * 侵权状态归一：数字 → 截断取整；十进制整数字符串 → Number；其余（null/''/'未知'/对象/布尔…）→ null。
 * 为什么单独一个函数：detail_json 里同一语义有两条路径（`infringementStatus` / `raw.infringement_status`），
 *   且值可能是数字或字符串；归一规则只写一笔，回填与行级写侧（setGoodsInfringementStatus）共用。
 * @param {unknown} value
 * @returns {number|null}
 */
export function normalizeInfringementStatus(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : null;
  if (typeof value === 'string') {
    const s = value.trim();
    return /^[+-]?\d+$/.test(s) ? Number(s) : null;
  }
  return null;
}

/** 取侵权状态的两条候选路径（前者优先）；返回 {value, path}，两条都没有时 {value: undefined, path: null} */
function pickInfringementRaw(detail) {
  if (detail == null || typeof detail !== 'object') return { value: undefined, path: null };
  if (detail.infringementStatus !== undefined) return { value: detail.infringementStatus, path: 'infringementStatus' };
  const raw = detail.raw;
  if (raw != null && typeof raw === 'object' && raw.infringement_status !== undefined) {
    return { value: raw.infringement_status, path: 'raw.infringement_status' };
  }
  return { value: undefined, path: null };
}

/**
 * 回填：把 `detail_json` 里的侵权状态提升到 `infringement_status` 列（**只写这一列**）。
 *
 * 为什么要有：172 行 taojin 导入行的侵权状态只活在 detail_json（`infringementStatus` +
 *   `raw.infringement_status`，实测两路径同时存在），SQL 无法直接筛选/统计、页面上要展示为列。
 * 为什么只写新列：`UPDATE ... SET infringement_status = ? WHERE goods_id = ?` 单列赋值，
 *   既不重写既有 12 列，也不动 detail_json；幂等（只处理 `infringement_status IS NULL` 的行）。
 * 为什么先走 JS 解析而不是 SQL json_extract：需要「非法值不落库」的显式判定 + 可复算的计数，
 *   坏 JSON / 非数字值必须被记账（`invalid` / `unparsable`），不能静默写成 0。
 * 依赖：`ensureCollectBoxSchema` 必须先跑（列不存在时直接 throw，不静默跳过）。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库）
 * @returns {{scanned:number,withValue:number,updated:number,alreadySet:number,invalid:number,unparsable:number}}
 */
export function backfillInfringementStatus(handle = db) {
  if (!columnNames(handle, 'collected_goods').includes('infringement_status')) {
    throw new Error('[backfill] infringement_status 列不存在 —— 必须先跑 ensureCollectBoxSchema');
  }
  const rows = handle
    .prepare('SELECT goods_id, detail_json, infringement_status FROM collected_goods WHERE detail_json IS NOT NULL')
    .all();
  const pending = [];
  let withValue = 0;
  let alreadySet = 0;
  let invalid = 0;
  let unparsable = 0;

  for (const r of rows) {
    let detail = null;
    try { detail = JSON.parse(r.detail_json); } catch { unparsable++; continue; }
    const { value } = pickInfringementRaw(detail);
    if (value === undefined) continue;
    const norm = normalizeInfringementStatus(value);
    if (norm == null) { invalid++; continue; }
    withValue++;
    if (r.infringement_status == null) pending.push({ goods_id: r.goods_id, value: norm });
    else alreadySet++;
  }

  if (unparsable) console.warn('[backfill] ⚠ detail_json 不可解析行数=' + unparsable + '（不静默：这些行无法回填）');
  if (invalid) console.warn('[backfill] ⚠ 侵权状态值非法（非数字/非整数字符串）行数=' + invalid + '，按 null 处理不回填');

  if (!pending.length) {
    if (rows.length > 0) console.log('[backfill] infringement_status 已回填，跳过（withValue=' + withValue + ', alreadySet=' + alreadySet + '）');
    return { scanned: rows.length, withValue, updated: 0, alreadySet, invalid, unparsable };
  }

  // 写入清单（Session 硬约束：真写前逐条打印将写入的行）
  console.log('[write-manifest] UPDATE collected_goods SET infringement_status = ? WHERE goods_id = ? @ ' + handle.name
    + ' (target_rows=' + pending.length + '/' + rows.length + ' scanned, 只写 infringement_status 新列，不动其余 12 列与 detail_json)');

  handle.pragma('busy_timeout = 8000');
  const stmt = handle.prepare('UPDATE collected_goods SET infringement_status = ? WHERE goods_id = ?');
  let updated = 0;
  handle.transaction((list) => {
    for (const it of list) updated += stmt.run(it.value, it.goods_id).changes;
  })(pending);

  console.log('[backfill] 侵权状态回填 updated=' + updated + ' withValue=' + withValue + ' alreadySet=' + alreadySet + ' invalid=' + invalid + ' unparsable=' + unparsable);
  if (updated !== pending.length) {
    throw new Error('[backfill] 校验失败：updated=' + updated + ' != 目标行数=' + pending.length);
  }
  return { scanned: rows.length, withValue, updated, alreadySet, invalid, unparsable };
}

/* ── 分组 CRUD（collect_groups；唯一写者仍是本模块，路由不得散写 SQL—ARCH-003）── */

const nowIso = () => new Date().toISOString();

/**
 * 带 `code` 的可预期错误。
 *
 * 为什么必须分型：HTTP 层要把「入参不合法」映射成 400/404/409，把「数据库坏了」映射成 500。
 *   若全靠字符串猜，路由会写出脆弱的 /非法/.test(msg)，或者把所有异常吞成 500（用户看不到该改什么）。
 * `code` 的取值是 API 层唯一认得的信号，路由见 api-server.mjs 的 `mapDbError`。
 * @param {string} code
 * @param {string} message
 */
function codedError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 入参不合法（路由 → 400）。绝不静默：错误信息里必须带上是哪个值、为什么不行。 */
const invalidInput = (message) => codedError('INVALID_INPUT', message);

function requireGroupId(id) {
  const gid = Number(id);
  if (!Number.isInteger(gid) || gid <= 0) throw invalidInput('[collect_groups] 分组 id 非法：' + JSON.stringify(id));
  return gid;
}

function requireGoodsId(goodsId) {
  const id = goodsId == null ? '' : String(goodsId);
  // 空白（含全空白串）一律算非法入参：显式 400，而不是带着一个空白 id 去查库后回「不存在」（那会让人
  // 以为是数据问题）。返回值保持原样（不 trim）——既有调用方的语义一字不改。
  if (!id.trim()) throw invalidInput('[collected_goods] goodsId 非法：' + JSON.stringify(goodsId));
  return id;
}

/** 分组名归一：去首尾空白，非空字符串，长度 ≤ 64（其余一律 throw，不静默） */
function requireGroupName(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) throw invalidInput('[collect_groups] 分组名不能为空');
  if (clean.length > 64) throw invalidInput('[collect_groups] 分组名过长（>64）：' + clean.length);
  return clean;
}

/** 把 name UNIQUE 的约束错误翻成带 code 的显式错误（不静默吞异常） */
function throwGroupNameTaken(err, name) {
  const e = new Error('[collect_groups] 分组名已存在：' + name);
  e.code = 'GROUP_NAME_TAKEN';
  e.cause = err;
  return e;
}

/**
 * 分组列表（按 id 升序 = 创建顺序）+ 每组当前商品数（供 UI 直接展示，不在前端遍历全表）。
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{id:number,name:string,createTime:string,updateTime:string,goodsCount:number}[]}
 */
export function listCollectGroups(handle = db) {
  return handle.prepare(`
    SELECT g.id, g.name, g.create_time, g.update_time,
           (SELECT COUNT(*) FROM collected_goods c WHERE c.group_id = g.id) AS goods_count
    FROM collect_groups g ORDER BY g.id ASC
  `).all().map((r) => ({
    id: r.id,
    name: r.name,
    createTime: r.create_time,
    updateTime: r.update_time,
    goodsCount: r.goods_count,
  }));
}

/**
 * 新建分组。重名 → throw（`err.code = 'GROUP_NAME_TAKEN'`，由路由映射 409），不静默返回旧行。
 * @param {string} name
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{id:number,name:string,createTime:string,updateTime:string}}
 */
export function createCollectGroup(name, handle = db) {
  const clean = requireGroupName(name);
  const now = nowIso();
  console.log('[write-manifest] INSERT INTO collect_groups (name, create_time, update_time) VALUES (?, ?, ?) @ ' + handle.name + ' (name=' + clean + ')');
  let info;
  try {
    info = handle.prepare('INSERT INTO collect_groups (name, create_time, update_time) VALUES (?, ?, ?)').run(clean, now, now);
  } catch (e) {
    if (String(e && e.code) === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE/i.test(String(e && e.message))) throw throwGroupNameTaken(e, clean);
    throw e;
  }
  return { id: Number(info.lastInsertRowid), name: clean, createTime: now, updateTime: now };
}

/**
 * 重命名分组（不改 create_time）。id 不存在 → `{ updated: 0, group: null }`（调用方 404）；重名 → throw。
 * @param {number|string} id
 * @param {string} name
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, group:object|null}}
 */
export function renameCollectGroup(id, name, handle = db) {
  const gid = requireGroupId(id);
  const clean = requireGroupName(name);
  const now = nowIso();
  console.log('[write-manifest] UPDATE collect_groups SET name = ?, update_time = ? WHERE id = ? @ ' + handle.name + ' (id=' + gid + ', name=' + clean + ')');
  let info;
  try {
    info = handle.prepare('UPDATE collect_groups SET name = ?, update_time = ? WHERE id = ?').run(clean, now, gid);
  } catch (e) {
    if (String(e && e.code) === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE/i.test(String(e && e.message))) throw throwGroupNameTaken(e, clean);
    throw e;
  }
  return { updated: info.changes, group: info.changes ? { id: gid, name: clean, updateTime: now } : null };
}

/**
 * 删除分组，并把仍挂在该组下的行**解绑**（`group_id = NULL`，同一事务）。
 * 为什么解绑而不是拒绝删除：`group_id` 无外键（保持可空列 / 无 FK 的轻量口径），
 *   拒绝删除会让 UI 必须两步走；解绑是显式的（返回值里 `unbound` 记账，不静默）。
 * 只写 `group_id` 新列 + 删 collect_groups 行，不碰既有 12 列。
 * @param {number|string} id
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{deleted:number, unbound:number}}
 */
export function deleteCollectGroup(id, handle = db) {
  const gid = requireGroupId(id);
  console.log('[write-manifest] UPDATE collected_goods SET group_id = NULL WHERE group_id = ? + DELETE FROM collect_groups WHERE id = ? @ ' + handle.name + ' (id=' + gid + ')');
  const tx = handle.transaction((groupId) => {
    const unbound = handle.prepare('UPDATE collected_goods SET group_id = NULL WHERE group_id = ?').run(groupId).changes;
    const deleted = handle.prepare('DELETE FROM collect_groups WHERE id = ?').run(groupId).changes;
    return { deleted, unbound };
  });
  const r = tx(gid);
  console.log('[collect_groups] delete id=' + gid + ' deleted=' + r.deleted + ' unbound=' + r.unbound);
  return r;
}

/* ── 商品模板 CRUD（采集页「商品模板管理」；竞品同构：筛选 + 增改删 + 创建时间）── */

/** 模板名：必填、≤64（与分组同口径） */
function requireTemplateName(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) throw invalidInput('[collect_templates] 模板名称不能为空');
  if (clean.length > 64) throw invalidInput('[collect_templates] 模板名称过长（>64）：' + clean.length);
  return clean;
}

/** 类目名：可空，但**有值就得有上限**（与 name 同口径；不截断会让超长值静默入库） */
function optionalTemplateCatName(v) {
  if (v == null || v === '') return null;
  const clean = String(v).trim();
  if (!clean) return null;
  if (clean.length > 64) throw invalidInput('[collect_templates] 类目名过长（>64）：' + clean.length);
  return clean;
}

/** SKU 数：必须是非负整数。NaN/小数/字符串静默兜 0 会把人填错的值藏起来 */
function optionalSkuCount(v) {
  if (v == null || v === '') return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw invalidInput('[collect_templates] SKU 数必须是非负整数：' + JSON.stringify(v));
  }
  return n;
}

/**
 * 模板 ID：必填正整数。
 * 为什么是正整数而不是自增：这个 ID 就是淘金的模板编号，`ref_template_id` 绑的是它；
 * 竞品「新增」表单第一栏就是手输 ID。
 */
function requireTemplateId(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    throw invalidInput('[collect_templates] 模板 ID 必须为正整数：' + JSON.stringify(id));
  }
  return n;
}

function throwTemplateIdTaken(e, id) {
  const err = new Error(`[collect_templates] 模板 ID 已存在：${id}`);
  err.code = 'TEMPLATE_ID_TAKEN';
  return err;
}

/** 模板行 → 出口形状（含被多少采集项引用 / 其中多少已绑） */
function mapTemplateRow(r) {
  return {
    id: r.id,
    name: r.name,
    catName: r.cat_name ?? null,
    shopProductId: r.shop_product_id ?? null,
    skuCount: r.sku_count ?? 0,
    createTime: r.create_time,
    updateTime: r.update_time,
    goodsCount: r.goods_count ?? 0,
    boundCount: r.bound_count ?? 0,
  };
}

/**
 * 模板列表（支持 ID / 名称 / 类目筛选，对齐竞品弹窗那一行）。
 * `goodsCount` = 采集数据里引用该模板的项数（与绑定无关，是「这个模板有多常用」）；
 * `boundCount` = `ref_template_id` 绑成它的项数。两者分开：人改绑后前者不变、后者变。
 *
 * ⚠ 两个计数**不能写成相关子查询**：那等于每个模板各扫一遍 collected_goods
 * （每行约 26KB 的 detail_json 要重新 json_extract 解析）。真库实测 15 个模板
 * 要 6.9~9.5 秒，而且是 better-sqlite3 的**同步**调用 —— 整个 api-server 事件循环
 * 被堵住，同一进程里其它请求一起 stalls；且随模板数线性恶化（~100 个模板 ≈ 60s，
 * 正好撞前端 axios 超时变硬失败）。
 * 改成**两次 GROUP BY 全表扫 + JS join**：实测 1.17s（1063ms 取 goods + 104ms 取 bound）。
 * 不给 collected_goods 加表达式索引 —— db.mjs:105-111 自述「不建索引（保持 structural
 * 回滚可用）」，为这一个读接口破例不值得。
 */
export function listCollectTemplates({ id, name, catName } = {}, handle = db) {
  const where = [];
  const params = {};
  // LIKE ESCAPE 子句：转义 % 和 _，否则用户搜「100%」会被当成任意后缀。
  // 反斜杠用 fromCharCode 构造 —— 直接写 '\\' 在编辑器/工具链里会被还原成空串，
  // 变成 `ESCAPE ''`，better-sqlite3 抛 "ESCAPE expression must be a single character"，
  // 而调用方只看到空列表（实测踩过）。
  const LIKE_ESCAPE = ' LIKE @p ESCAPE ' + Q + BS + Q;
  if (id != null && id !== '') { where.push('t.id = @id'); params.id = requireTemplateId(id); }
  if (name) { where.push('t.name' + LIKE_ESCAPE); params.p = likePattern(name); }
  if (catName) { where.push('t.cat_name' + LIKE_ESCAPE); params.p = likePattern(catName); }
  const tail = where.length ? ' WHERE ' + where.join(' AND ') : '';

  // 两个计数各一次全表聚合（不是每模板一次）；key 一律 String 化后与 t.id 比对
  const goodsById = new Map();
  for (const r of handle.prepare(`
    SELECT json_extract(detail_json, '$.raw.product_template.id') AS tid, COUNT(*) AS n
      FROM collected_goods
     WHERE json_extract(detail_json, '$.source') = 'taojin-collect-import'
       AND json_extract(detail_json, '$.raw.product_template.id') IS NOT NULL
     GROUP BY tid
  `).all()) goodsById.set(String(r.tid), r.n);

  const boundById = new Map();
  for (const r of handle.prepare(`
    SELECT ref_template_id AS rid, COUNT(*) AS n
      FROM collected_goods
     WHERE ref_template_id IS NOT NULL AND ref_template_id != ''
     GROUP BY rid
  `).all()) boundById.set(String(r.rid), r.n);

  return handle.prepare(`
    SELECT t.id, t.name, t.cat_name, t.shop_product_id, t.sku_count, t.create_time, t.update_time
      FROM collect_templates t ${tail}
     ORDER BY t.id ASC
  `).all(params).map((r) => mapTemplateRow({
    ...r,
    goods_count: goodsById.get(String(r.id)) ?? 0,
    bound_count: boundById.get(String(r.id)) ?? 0,
  }));
}

/**
 * LIKE 通配符转义：`%` / `_` 是 SQL 通配符，用户搜「100%」会被当成任意后缀。
 * 只转义，**不包 %** —— 包通配符是 `likePattern` 的事，两个职责分开。
 */
function likeEscape(s) {
  return String(s ?? '').replace(/([\\%_])/g, '\\$1');
}

/** 包成 `%转义后的值%`（子串匹配） */
function likePattern(s) {
  return '%' + likeEscape(String(s ?? '').trim()) + '%';
}

/** 单个反斜杠字符（SQL 的 LIKE ESCAPE 用；避开源码里的转义层） */
const BS = String.fromCharCode(92);
/** 单引号字符（同上） */
const Q = String.fromCharCode(39);

/**
 * 新增模板。
 *
 * `id` **可缺省**：竞品「创建商品模板」表单没有 ID 输入栏，ID 由后端分配。
 * 缺省时取 `MAX(id)+1` —— 已种子的行保留淘金原 ID（6692~12758），新行从其后继续，
 * 不会与既有绑定冲突。显式传 id 仍可用（导入 / 修数据用），重复 → 409。
 *
 * 删掉「当前最大 ID 的模板」再新建会复用那个 ID —— 没有正确性影响（旧行没了、
 * 它的绑定已在删除时解绑），所以不为此引入序列表。
 */
export function createCollectTemplate(input = {}, handle = db) {
  const hasId = input.id != null && input.id !== '';
  const id = hasId ? requireTemplateId(input.id) : nextTemplateId(handle);
  const name = requireTemplateName(input.name);
  const catName = optionalTemplateCatName(input.catName);
  const shopProductId = input.shopProductId == null || input.shopProductId === ''
    ? null : String(input.shopProductId).trim() || null;
  const skuCount = optionalSkuCount(input.skuCount);
  const now = nowIso();
  console.log('[write-manifest] INSERT INTO collect_templates (id=' + id + ', name=' + name + ') @ ' + handle.name);
  let info;
  try {
    info = handle.prepare(`
      INSERT INTO collect_templates (id, name, cat_name, shop_product_id, sku_count, create_time, update_time)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, catName, shopProductId, skuCount, now, now);
  } catch (e) {
    // `id` 是 INTEGER PRIMARY KEY（rowid 别名），重复插入抛的是 SQLITE_CONSTRAINT_PRIMARYKEY
    // 而不是 _UNIQUE；只判前者会让 409 退化依赖 SQLite 的英文 message，换措辞就静默变 500。
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
      || /UNIQUE/i.test(String(e && e.message))) {
      throw throwTemplateIdTaken(e, id);
    }
    throw e;
  }
  if (info.changes !== 1) throw new Error('[collect_templates] 插入未生效（changes=' + info.changes + '）');
  return { id, name, catName, shopProductId, skuCount, createTime: now, updateTime: now, goodsCount: 0, boundCount: 0 };
}

/** 下一个可用的模板 ID（现有最大 + 1；空表 = 1） */
function nextTemplateId(handle = db) {
  const row = handle.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM collect_templates').get();
  return Number(row?.m ?? 0) + 1;
}

/**
 * 改模板（名称 / 类目 / 店铺商品ID / SKU 数）。**ID 不可改** —— 它是绑定键，改了会让
 * `ref_template_id` 全部指向一个不存在的模板。id 不存在 → `{updated: 0}`（调用方 404）。
 */
export function updateCollectTemplate(id, patch = {}, handle = db) {
  const tid = requireTemplateId(id);
  const sets = [];
  const args = [];
  if ('name' in patch) { sets.push('name = ?'); args.push(requireTemplateName(patch.name)); }
  if ('catName' in patch) { sets.push('cat_name = ?'); args.push(optionalTemplateCatName(patch.catName)); }
  if ('shopProductId' in patch) { sets.push('shop_product_id = ?'); args.push(patch.shopProductId == null || patch.shopProductId === '' ? null : String(patch.shopProductId).trim() || null); }
  if ('skuCount' in patch) { sets.push('sku_count = ?'); args.push(optionalSkuCount(patch.skuCount)); }
  if (!sets.length) throw invalidInput('[collect_templates] 没有可更新的字段（name / catName / shopProductId / skuCount；ID 不可改）');
  const now = nowIso();
  console.log('[write-manifest] UPDATE collect_templates SET ' + sets.map((s) => s.split(' = ')[0]).join(',') + ' WHERE id = ' + tid + ' @ ' + handle.name);
  const info = handle.prepare('UPDATE collect_templates SET ' + sets.join(', ') + ', update_time = ? WHERE id = ?').run(...args, now, tid);
  return { updated: info.changes, id: tid, updateTime: now };
}

/**
 * 批量删除模板，并把仍引用它的采集项**解绑**（`ref_template_id = NULL`，同一事务）。
 * 与 deleteCollectGroup 同一条纪律：不留悬空引用。
 */
export function deleteCollectTemplates(ids, handle = db) {
  const list = (Array.isArray(ids) ? ids : []).map((x) => requireTemplateId(x));
  if (!list.length) throw invalidInput('[collect_templates] 缺少 ids');
  // 双端 CAST 成 TEXT：`ref_template_id` 列是 TEXT，而模板 ID 在 JS 侧是 number。
  // `WHERE ref_template_id IN (?)` 绑数字**不匹配**（SQLite 的 IN 不做列亲和转换，实测
  // unbound=0 而行内 boundCount 用 CAST 却能命中）—— 必须两边都显式转成同一类型。
  const keys = list.map((x) => String(x));
  const ph = keys.map(() => '?').join(',');
  const tx = handle.transaction((idList) => {
    const unbound = handle.prepare(`UPDATE collected_goods SET ref_template_id = NULL WHERE CAST(ref_template_id AS TEXT) IN (${ph})`).run(...idList).changes;
    const deleted = handle.prepare(`DELETE FROM collect_templates WHERE CAST(id AS TEXT) IN (${ph})`).run(...idList).changes;
    return { deleted, unbound };
  });
  const r = tx(keys);
  console.log('[collect_templates] delete ids=[' + keys.join(',') + '] deleted=' + r.deleted + ' unbound=' + r.unbound);
  return { ...r, ids: list };
}

/** `模板ID → 名称` 映射（采集列表列显示用；表只有十几行，比扫 detail_json 便宜几个数量级） */
export function collectTemplateNameMap(handle = db) {
  const out = {};
  for (const r of handle.prepare('SELECT id, name FROM collect_templates').all()) {
    if (r.name) out[String(r.id)] = r.name;
  }
  return out;
}

/**
 * 店铺列表（创建商品模板弹窗的「选择店铺」用）。
 *
 * 来源是 `account_mall`（账号 ↔ 店铺绑定），与 collected_goods **同一个物理库**（都是 data/temu.db），
 * 这里只读、不写，所以不构成跨模块写耦合。
 * 为什么不用采集箱里的 `mall_id`：那一百多个值只是淘金导入时带的裸 ID，没有店名，
 * 选起来等于猜。
 */
export function listCollectShops(handle = db) {
  const hasTable = handle.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='account_mall'").get().n === 1;
  if (!hasTable) return [];
  return handle.prepare(`
    SELECT m.mall_id AS mallId, m.mall_name AS mallName, a.account AS account
      FROM account_mall m LEFT JOIN accounts a ON a.id = m.account_id
     ORDER BY m.mall_id ASC
  `).all();
}

/**
 * 商品列表（创建商品模板弹窗的「选择商品」用）。
 *
 * 来源是采集数据里 `raw.product_template.data.products[]` —— 那是**真实的店铺商品**
 * （productId / 名称 / 类目），淘金导入时一起存了。聚合去重后 15 个。
 *
 * 为什么不用 products 表：那张表当前 0 行（没跑过商品同步），而且它是「本店在售商品」\ * 全量快照，与「采集箱引用了哪些商品」不是一回事。
 */
/**
 * 商品列表（创建商品模板弹窗的「选择商品」用）。
 *
 * 来源是采集数据里 `raw.product_template.data.products[]` —— 那是**真实的店铺商品**
 * （productId / 名称 / 类目），淘金导入时一起存了。聚合去重后 15 个。
 *
 * 为什么不用 products 表：那张表当前 0 行（没跑过商品同步），而且它是「本店在售商品」
 * 全量快照，与「采集箱引用了哪些商品」不是一回事。
 *
 * ⚠ `mallId` 目前**恒为 null**：采集数据里的模板对象不带店铺字段。所以前端
 * 「选择店铺 → 选择商品」那个级联**筛不动**任何东西 —— 与其用 disabled 暗示一个
 * 不存在的依赖，不如把 mallId 如实带回，由 UI 据实展示（见 create 弹窗的说明）。
 */
export function listCollectProducts(handle = db) {
  const rows = listCollectTemplateRows(handle);
  const byId = new Map();
  for (const r of rows) {
    let tpl = null;
    try { tpl = JSON.parse(String(r.templateJson ?? 'null')); } catch { /* 坏行跳过 */ }
    if (!tpl?.id) continue;
    for (const p of Array.isArray(tpl.data?.products) ? tpl.data.products : []) {
      if (p?.productId == null || p.productId === '') continue;
      const pid = String(p.productId);
      if (!byId.has(pid)) {
        byId.set(pid, {
          productId: pid,
          productName: p.productName ?? '',
          catId: p.catId ?? null,
          catName: p.catName ?? '',
          mallId: null,
          templateId: String(tpl.id),
          templateName: tpl.name ?? '',
        });
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.productId.localeCompare(b.productId));
}

/* ── 行级绑定（均为单列 UPDATE；只写对应新列，不动其余列）── */
/**
 * 行级绑定商品模板（`ref_template_id`，可空；空串/null ⇒ 解绑为 NULL）。
 * @param {string|number} goodsId
 * @param {string|number|null} refTemplateId
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, goodsId:string, refTemplateId:string|null}}
 */
export function bindGoodsRefTemplate(goodsId, refTemplateId, handle = db) {
  const id = requireGoodsId(goodsId);
  const value = refTemplateId == null || String(refTemplateId).trim() === '' ? null : String(refTemplateId).trim();
  console.log('[write-manifest] UPDATE collected_goods SET ref_template_id = ? WHERE goods_id = ? @ ' + handle.name + ' (goods_id=' + id + ', ref_template_id=' + value + ')');
  const info = handle.prepare('UPDATE collected_goods SET ref_template_id = ? WHERE goods_id = ?').run(value, id);
  return { updated: info.changes, goodsId: id, refTemplateId: value };
}

/**
 * 行级绑定预发布店铺（复用既有 `mall_id` 列，**不新增店铺列**）。
 * @param {string|number} goodsId
 * @param {string|number|null} mallId
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, goodsId:string, mallId:string|null}}
 */
export function bindGoodsMall(goodsId, mallId, handle = db) {
  const id = requireGoodsId(goodsId);
  const value = mallId == null || String(mallId).trim() === '' ? null : String(mallId).trim();
  console.log('[write-manifest] UPDATE collected_goods SET mall_id = ? WHERE goods_id = ? @ ' + handle.name + ' (goods_id=' + id + ', mall_id=' + value + ')');
  const info = handle.prepare('UPDATE collected_goods SET mall_id = ? WHERE goods_id = ?').run(value, id);
  return { updated: info.changes, goodsId: id, mallId: value };
}

/**
 * 行级/批量设置分组（`group_id`）。groupId 为 null ⇒ 解绑；非空时必须已存在于 collect_groups（否则 throw，不静默写入悬空 id）。
 * @param {(string|number)[]} goodsIds
 * @param {number|string|null} groupId
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, goodsIds:string[], groupId:number|null}}
 */
export function assignGoodsGroup(goodsIds, groupId, handle = db) {
  const ids = [...new Set((goodsIds ?? []).map((x) => String(x)).filter(Boolean))];
  const gid = groupId == null ? null : requireGroupId(groupId);
  if (gid != null) {
    const exists = handle.prepare('SELECT 1 AS x FROM collect_groups WHERE id = ?').get(gid) != null;
    if (!exists) throw codedError('GROUP_NOT_FOUND', '[collect_groups] 分组不存在：' + gid + '（拒绝写入悬空 group_id）');
  }
  if (!ids.length) return { updated: 0, goodsIds: [], groupId: gid };
  console.log('[write-manifest] UPDATE collected_goods SET group_id = ? WHERE goods_id = ? @ ' + handle.name + ' (target_rows=' + ids.length + ', group_id=' + gid + ')');
  const stmt = handle.prepare('UPDATE collected_goods SET group_id = ? WHERE goods_id = ?');
  let updated = 0;
  handle.transaction((list) => { for (const id of list) updated += stmt.run(gid, id).changes; })(ids);
  return { updated, goodsIds: ids, groupId: gid };
}

/**
 * 行级写侵权状态（`infringement_status`，可空）。value 为 null ⇒ 清空；非法值（非数字/非整数字符串）⇒ throw。
 * @param {string|number} goodsId
 * @param {number|string|null} status
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, goodsId:string, infringementStatus:number|null}}
 */
export function setGoodsInfringementStatus(goodsId, status, handle = db) {
  const id = requireGoodsId(goodsId);
  let value = null;
  if (status != null && String(status).trim() !== '') {
    value = normalizeInfringementStatus(status);
    if (value == null) throw invalidInput('[collected_goods] 侵权状态非法（需数字或整数字符串）：' + JSON.stringify(status));
  }
  console.log('[write-manifest] UPDATE collected_goods SET infringement_status = ? WHERE goods_id = ? @ ' + handle.name + ' (goods_id=' + id + ', infringement_status=' + value + ')');
  const info = handle.prepare('UPDATE collected_goods SET infringement_status = ? WHERE goods_id = ?').run(value, id);
  return { updated: info.changes, goodsId: id, infringementStatus: value };
}

/**
 * 批量按主键取回三个新列（T4 列表/详情的一次性读出口，避免 N 次单行查询）。
 * 空数组返回空 Map；不存在的 goodsId 不出现（与 findGoodsUrlsByIds / findCollectedBaseByIds 同口径）。
 * @param {(string|number)[]} goodsIds
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {Map<string,{refTemplateId:string|null,groupId:number|null,infringementStatus:number|null}>}
 */
export function findCollectedExtByIds(goodsIds, handle = db) {
  const ids = [...new Set((goodsIds ?? []).map((x) => String(x)).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = handle
    .prepare('SELECT goods_id, ref_template_id, group_id, infringement_status FROM collected_goods '
      + `WHERE goods_id IN (${placeholders})`)
    .all(...ids);
  for (const r of rows) {
    out.set(r.goods_id, {
      refTemplateId: r.ref_template_id ?? null,
      groupId: r.group_id ?? null,
      infringementStatus: r.infringement_status ?? null,
    });
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════════════════
 * T2 服务端 API 能力（库层）
 *   · 行级编辑白名单（EDITABLE_GOODS_FIELDS / updateGoodsFields）
 *   · 单行读出口（getGoodsRowById）
 *   · 筛选：采集时间范围归一（normalizeFirstSeenBound）
 * 与 T1 同一套口径：写前打 [write-manifest]、失败抛带 code 的显式错误、不静默。
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 行级可编辑列白名单（**唯一来源**：库层校验 / 路由 / 前端都从这里取，杜绝清单漂移）。
 *
 * 为什么必须白名单：`POST /api/collect/goods/:goodsId/edit` 是唯一的「任意字段」写入口。
 *   若照请求体自由拼 SET，等于把 goods_id（业务主键）与 first_seen（首次采集时间）暴露成可改，
 *   也会绕开 mall_id / group_id / ref_template_id / infringement_status 各自的专用写入口
 *   （那些字段各有审计口径与返回体，不能被一条通用路由旁路）。
 * 单位：price / sales 都是**整数**；price 以「分」为单位（与采集链路 upsertGoods 同口径）。
 */
export const EDITABLE_GOODS_FIELDS = Object.freeze({
  title: { type: 'string', max: 500 },
  en_title: { type: 'string', max: 500 },
  price: { type: 'int', min: 0, max: 100000000 },
  sales: { type: 'int', min: 0, max: 1000000000 },
  tags: { type: 'tags' },
  keyword: { type: 'string', max: 100 },
});

/**
 * 明确拒绝的字段（键 → 拒绝理由，含 camelCase 别名）。
 * 为什么单独一张表：这样报错能直接告诉 caller「该走哪条路由」，而不是干巴巴一句「不允许」；
 *   两个清单之外的名字一律报「未知字段」（同样显式）。
 */
const GOODS_EDIT_REJECTED = Object.freeze({
  goods_id: '主键不可改',
  goodsId: '主键不可改',
  first_seen: '首次采集时间不可改',
  firstSeen: '首次采集时间不可改',
  last_seen: '最近采集时间由采集链路维护，不可手改',
  lastSeen: '最近采集时间由采集链路维护，不可手改',
  image: '图片由采集链路写入，不可手改',
  url: '链接由采集链路写入，不可手改',
  detail_json: '详情由采集门禁写入，不可手改',
  detailJson: '详情由采集门禁写入，不可手改',
  mall_id: '请用 POST /api/collect/goods/:goodsId/mall',
  mallId: '请用 POST /api/collect/goods/:goodsId/mall',
  group_id: '请用 POST /api/collect/goods/:goodsId/group',
  groupId: '请用 POST /api/collect/goods/:goodsId/group',
  ref_template_id: '请用 POST /api/collect/goods/:goodsId/ref-template',
  refTemplateId: '请用 POST /api/collect/goods/:goodsId/ref-template',
  infringement_status: '请用 POST /api/collect/goods/:goodsId/infringement',
  infringementStatus: '请用 POST /api/collect/goods/:goodsId/infringement',
});

const editableFieldList = () => Object.keys(EDITABLE_GOODS_FIELDS).join(' / ');

/**
 * 逐字段校验 + 归一（白名单里每个字段一条规则，全部显式报错，不静默截断/不静默丢弃）。
 * 空语义：string 的 null ⇒ ''（可清空）；int 的 null/空串 ⇒ null（可清空）；tags 的 null ⇒ []。
 * @param {string} field
 * @param {{type:string,max?:number,min?:number}} spec
 * @param {unknown} raw
 * @returns {string|number|null|string[]}
 */
function validateEditValue(field, spec, raw) {
  if (spec.type === 'string') {
    if (raw == null) return '';
    if (typeof raw !== 'string') throw invalidInput(`[collected_goods] 字段 ${field} 需字符串，收到 ${typeof raw}：` + JSON.stringify(raw).slice(0, 120));
    if (raw.length > spec.max) throw invalidInput(`[collected_goods] 字段 ${field} 超长（${raw.length} > ${spec.max}）`);
    return raw;
  }
  if (spec.type === 'int') {
    if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return null;
    const s = typeof raw === 'string' ? raw.trim() : raw;
    const n = typeof s === 'number' ? s : (/^[+-]?\d+$/.test(String(s)) ? Number(s) : NaN);
    if (!Number.isInteger(n)) throw invalidInput(`[collected_goods] 字段 ${field} 需整数（不接受小数/非数字），收到：` + JSON.stringify(raw));
    if (n < spec.min || n > spec.max) throw invalidInput(`[collected_goods] 字段 ${field} 超出范围 [${spec.min}, ${spec.max}]：` + n);
    return n;
  }
  if (spec.type === 'tags') {
    if (raw == null) return [];
    let arr = null;
    if (Array.isArray(raw)) arr = raw;
    else if (typeof raw === 'string') {
      const t = raw.trim();
      if (t === '') return [];
      try { const v = JSON.parse(t); arr = Array.isArray(v) ? v : null; } catch { arr = null; }
    }
    if (!arr) throw invalidInput('[collected_goods] 字段 tags 需字符串数组或 JSON 数组字符串，收到：' + JSON.stringify(raw).slice(0, 120));
    if (arr.length > 50) throw invalidInput('[collected_goods] 字段 tags 元素过多（上限 50）：' + arr.length);
    const out = [];
    for (const t of arr) {
      if (t != null && typeof t === 'object') throw invalidInput('[collected_goods] tags 元素需字符串/数字，收到：' + JSON.stringify(t).slice(0, 80));
      const s = t == null ? '' : String(t).trim();
      if (!s) continue; // 空串元素直接丢弃（不是错误）
      if (s.length > 100) throw invalidInput('[collected_goods] tags 元素超长（上限 100）：' + s.slice(0, 40));
      out.push(s);
    }
    return out;
  }
  throw new Error('[collected_goods] 未实现的白名单类型：' + spec.type);
}

/**
 * 行级编辑（白名单）。只生成命中白名单的单列赋值，`goods_id` 只出现在 WHERE 里。
 *
 * 为什么只允许白名单：见 EDITABLE_GOODS_FIELDS 的注释；这里再补一条 —— 任何字段非法值
 *   （类型不对 / 越界 / 超长 / 未知名字 / 明确拒绝的名字）都**整条请求 throw**，
 *   不做「跳过坏字段写其余字段」的部分写（那正是静默失败）。
 * 返回 `row` = 更新后的整行（与 queryGoods items 同形状），供 UI 一次调用直接刷新；
 *   `updated === 0` ⇒ 该 goods_id 不存在（`row` 为 null，路由映射 404）。
 *
 * @param {string|number} goodsId
 * @param {Record<string, unknown>} patch 只含白名单字段的对象（键名与列名一致）
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{updated:number, goodsId:string, fields:object, row:object|null}}
 */
export function updateGoodsFields(goodsId, patch, handle = db) {
  const id = requireGoodsId(goodsId);
  if (patch == null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw invalidInput('[collected_goods] 编辑体必须是 JSON 对象：' + JSON.stringify(patch));
  }
  const keys = Object.keys(patch);
  if (!keys.length) throw invalidInput('[collected_goods] 编辑体不能为空（无字段可改）；可改字段：' + editableFieldList());

  const sets = [];
  const params = [];
  const normalized = {};
  for (const k of keys) {
    const rejected = GOODS_EDIT_REJECTED[k];
    if (rejected) throw invalidInput(`[collected_goods] 字段 ${k} 不在白名单：${rejected}（可改字段：${editableFieldList()}）`);
    const spec = EDITABLE_GOODS_FIELDS[k];
    if (!spec) throw invalidInput(`[collected_goods] 未知字段 ${k}（可改字段：${editableFieldList()}）`);
    const v = validateEditValue(k, spec, patch[k]);
    // 列名只可能来自 EDITABLE_GOODS_FIELDS 的固定键 ⇒ 无注入面
    sets.push(k + ' = ?');
    params.push(k === 'tags' ? JSON.stringify(v) : v);
    normalized[k] = v;
  }

  // 写入清单（真写前打印，与 T1 各写函数同一口径；不静默）
  console.log('[write-manifest] UPDATE collected_goods SET ' + sets.join(', ') + ' WHERE goods_id = ? @ ' + handle.name
    + ' (goods_id=' + id + ', fields=' + keys.join(',') + ', value=' + JSON.stringify(normalized) + ')');

  const info = handle.prepare(`UPDATE collected_goods SET ${sets.join(', ')} WHERE goods_id = ?`).run(...params, id);
  return {
    updated: info.changes,
    goodsId: id,
    fields: normalized,
    row: info.changes === 1 ? getGoodsRowById(id, handle) : null,
  };
}

/**
 * 单行读出口（只读）：按主键取一行，返回与 `queryGoods().items[i]` **同形状**的对象。
 * 为什么要有：写路由（绑定/编辑/侵权状态）要回「更新后的这一行」让 UI 直接刷新，
 *   而 queryGoods 只给分页列表；同时避免调用方用 `SELECT *` 在路由里散写 SQL（ARCH-003）。
 * @param {string|number} goodsId
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {object|null} 行不存在 ⇒ null
 */
export function getGoodsRowById(goodsId, handle = db) {
  const id = goodsId == null ? '' : String(goodsId);
  if (!id) return null;
  // `rowid AS seq` 必须带上：本函数回的是「整行」，而前端 patchRow 用 `{...旧行, ...新行}`
  // 合并写路由的返回体 —— `seq: null` 是**真实存在的键**，会把列表里的「序号」列清空
  // （只有重拉列表才恢复）。口径与列表路径（`SELECT *, rowid AS seq`）保持一致。
  const r = handle.prepare('SELECT *, rowid AS seq FROM collected_goods WHERE goods_id = ?').get(id);
  return r ? mapCollectedRow(r) : null;
}

/**
 * 采集时间范围归一（`first_seen` 是 ISO-8601 UTC 文本，字典序 = 时间序，故 SQL 用字符串比较）。
 *
 * 为什么需要归一：页面上的时间范围选择器给的是日期（`2026-10-24`），直接当 end 用会把当天整段排除掉。
 *   · 纯日期 + start → `T00:00:00.000Z`；纯日期 + end → `T23:59:59.999Z`（含当天，符合直觉）
 *   · 其余值一律 `Date.parse` 后转 `toISOString()`；**解析不了就 throw**（不静默忽略筛选条件）
 * @param {unknown} value
 * @param {'start'|'end'} kind
 * @returns {string|null} 空值 ⇒ null（表示不过滤）
 */
export function normalizeFirstSeenBound(value, kind) {
  if (value == null || String(value).trim() === '') return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return kind === 'end' ? raw + 'T23:59:59.999Z' : raw + 'T00:00:00.000Z';
  }
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) {
    throw codedError('INVALID_FILTER', '[collected_goods] 时间筛选值非法（需 YYYY-MM-DD 或可被 Date.parse 解析的 ISO 时间）：' + JSON.stringify(value));
  }
  return new Date(t).toISOString();
}

/* ══════════════════════════════════════════════════════════════════════════
 * 「已发布」人工确认持久层（W2）
 *
 * 为什么必须新增这一层：本工具的发布状态此前**只能**从 `task_log` 聚合派生
 *   （server/publish-status.mjs#publishStatesFromLog —— 自动路径的逐条事实），
 *   没有任何位置能承载「人在平台上真发布之后回工具确认」这件事。
 *   竞品的模型是「工具只负责建草稿 → 人在平台点发布 → 回工具人工确认（带可选 Temu 商品 ID）」，
 *   本表就是那个「人工确认」的持久记录。
 * 表设计：
 *   · 一行 = 一个 goods_id 的一条**发布状态覆盖记录**（PRIMARY KEY 天然幂等：重复确认是 UPDATE 不是新增行）
 *   · `source` 区分两种来源：`confirm`（人在工具里点「标记已发布」）/ `imported`（W3 从竞品迁移的种子）
 *   · `state` 只允许 PUBLISH_RECORD_STATES（published / failed），非枚举值一律显式报错，不静默写坏状态
 *   · 与 collected_goods **无外键**（保持「可空列 / 无 FK / 不建额外索引」的轻量口径）；
 *     但写入前会校验 goods_id 在采集库里存在（拒绝悬空记录，见 GOODS_NOT_FOUND）
 * 与 T1 同一套落地口径：幂等探测 → [write-manifest] → 事务 → 读回校验，失败即 throw（不静默）。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 表 DDL（在本文件只出现 1 次：新建库与迁移库共用同一条） */
const COLLECT_PUBLISH_STATE_DDL = `CREATE TABLE IF NOT EXISTS collect_publish_state (
  goods_id          TEXT PRIMARY KEY,
  state             TEXT NOT NULL,
  source            TEXT NOT NULL,
  mall_id           TEXT,
  temu_product_id   TEXT,
  note              TEXT,
  updated_at        TEXT NOT NULL
)`;

/**
 * 记录态枚举（**唯一来源**：库层校验 / 路由 / 前端都从这里取，杜绝清单漂移）。
 *
 * 只收两种「自动路径永远写不出来」的状态：
 *   · published —— 人工确认「平台上已发布」（或 W3 从竞品「已发布」页签迁移来的种子）
 *   · failed    —— W3 从竞品「发布失败」页签迁移来的种子（自动路径的失败在 task_log 里，不进本表）
 * 竞品发布态 {0:待发布,10:发布中,20:发布失败} 里的「待发布 / 发布中」**不是本表的记录**：
 *   它们由「本表无记录」与 `task_log` 派生态表达，故不在此枚举里（避免出现永不写入的枚举值）。
 */
export const PUBLISH_RECORD_STATES = Object.freeze(['published', 'failed']);

/** 来源枚举：`confirm` = 人在工具里人工确认；`imported` = W3 从竞品迁移的种子 */
export const PUBLISH_RECORD_SOURCES = Object.freeze(['confirm', 'imported']);

/**
 * 幂等迁移：建 `collect_publish_state` 表。
 *
 * 为什么新表而不是给 collected_goods 补列：一条 goodsId 只该有一条「人工确认」，
 *   但同一 goodsId 未来可能有多个来源（confirm + imported）需要分别记账与撤销，
 *   塞进 collected_goods 会立刻需要第二列/第三个可空字段并污染既有 16 列的行级不变量。
 * 为什么安全/可回滚：**新表**，与 collected_goods 无外键、无触发器、**不建显式索引**
 *   （`goods_id TEXT PRIMARY KEY` 自带 1 条隐式唯一索引，在 sqlite_master 里显示为
 *   `sqlite_autoindex_collect_publish_state_1`，非本模块指令创建、也不会与既有索引集合冲突），
 *   `collected_goods` 的 312 行一个字节都不动。
 * 幂等：先探测表是否存在，已存在即跳过；二次运行结果逐字节一致。
 * 落地顺序：先 `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套）→ 本函数（import 期一次）。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{skipped:boolean, createdTable:boolean, before:number, after:number}}
 */
export function ensureCollectPublishStateTable(handle = db) {
  const before = rowsIn(handle);
  if (tableExists(handle, 'collect_publish_state')) {
    if (before > 0) console.log('[migrate] collect_publish_state 已存在，跳过（rows=' + before + '）');
    return { skipped: true, createdTable: false, before, after: before };
  }

  // 写入清单（Session 硬约束：每次真写前把将写入的内容逐条打印出来，不得静默）
  console.log('[write-manifest] ' + COLLECT_PUBLISH_STATE_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name
    + ' (新表 / 无外键 / 无触发器 / goods_id TEXT PRIMARY KEY 自带 1 条隐式唯一索引 / 不建显式索引 / 不动 collected_goods 任何行)');

  handle.pragma('busy_timeout = 8000'); // 常驻 api-server 持连接，避免 SQLITE_BUSY
  handle.transaction(() => {
    handle.exec(COLLECT_PUBLISH_STATE_DDL);
  })();

  const after = rowsIn(handle);
  const created = tableExists(handle, 'collect_publish_state');
  const cols = created ? columnNames(handle, 'collect_publish_state') : [];
  console.log('[migrate] collect_publish_state created=' + created + ' cols=[' + cols.join(',') + ']'
    + ' rows(collected_goods): ' + before + ' -> ' + after);
  if (!created) throw new Error('[migrate] 校验失败：collect_publish_state 未创建');
  if (after !== before) throw new Error('[migrate] 校验失败：rows ' + before + ' -> ' + after + '（迁移不得增删行）');
  return { skipped: false, createdTable: true, before, after };
}

/** 记录态枚举校验（非法值显式报错，绝不静默兜底成一个默认态） */
function requirePublishRecordState(state) {
  const s = state == null ? '' : String(state).trim();
  if (!PUBLISH_RECORD_STATES.includes(s)) {
    throw invalidInput('[collect_publish_state] state 非法（需 ' + PUBLISH_RECORD_STATES.join(' / ') + '）：' + JSON.stringify(state));
  }
  return s;
}

/** 来源枚举校验（非法值显式报错） */
function requirePublishRecordSource(source) {
  const s = source == null ? '' : String(source).trim();
  if (!PUBLISH_RECORD_SOURCES.includes(s)) {
    throw invalidInput('[collect_publish_state] source 非法（需 ' + PUBLISH_RECORD_SOURCES.join(' / ') + '）：' + JSON.stringify(source));
  }
  return s;
}

/**
 * 可选 token 字段归一（mall_id / temu_product_id）：null / 空串 ⇒ null；非字符串或数字 ⇒ throw；
 * 超长（> max）或含空白/控制字符 ⇒ throw（Temu 商品 ID 不该带空格，静默 trim 会把用户输错的值写成合法值）。
 */
function optionalPublishToken(field, raw, max) {
  if (raw == null) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw invalidInput('[collect_publish_state] ' + field + ' 需字符串或数字（可空），收到 ' + typeof raw + '：' + JSON.stringify(raw).slice(0, 120));
  }
  const s = String(raw).trim();
  if (!s) return null;
  if (s.length > max) throw invalidInput('[collect_publish_state] ' + field + ' 超长（>' + max + '）：' + s.length);
  if (/[\s\u0000-\u001f\u007f]/.test(s)) throw invalidInput('[collect_publish_state] ' + field + ' 含空白或控制字符：' + JSON.stringify(s.slice(0, 80)));
  return s;
}

/** 可选备注归一：null/空串 ⇒ null；非字符串 ⇒ throw；>500 字或含控制字符 ⇒ throw（允许正常空格与换行） */
function optionalPublishNote(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    throw invalidInput('[collect_publish_state] note 需字符串（可空），收到 ' + typeof raw + '：' + JSON.stringify(raw).slice(0, 120));
  }
  const s = raw.trim();
  if (!s) return null;
  if (s.length > 500) throw invalidInput('[collect_publish_state] note 超长（>500）：' + s.length);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) throw invalidInput('[collect_publish_state] note 含控制字符');
  return s;
}

/** 行 → API 形状（读出口统一映射，避免调用方各自拼字段名） */
function mapPublishRecordRow(r) {
  return {
    goodsId: r.goods_id,
    state: r.state,
    source: r.source,
    mallId: r.mall_id ?? null,
    temuProductId: r.temu_product_id ?? null,
    note: r.note ?? null,
    updatedAt: r.updated_at,
  };
}

/**
 * 写入 / 覆盖一条发布状态记录（按 goods_id 幂等 upsert）。
 *
 * 语义：`state='published'` + `source='confirm'` 就是**本工具里唯一的「已发布」写入口** ——
 *   自动路径（任务引擎 / 采集 / 发布任务）不得调用它，故自动路径永远写不出「已发布」（D3 口径）。
 * 为什么 upsert 而不是 insert：同一个人可能先误点再纠正（改 mallId / 改 Temu 商品 ID / 改备注），
 *   重复确认必须是**更新同一条**而不是堆多行（PRIMARY KEY 天然保证）。
 * 为什么先查 collected_goods：无外键（轻量口径），但**拒绝写入悬空记录**是显式的 404 语义
 *   （`err.code='GOODS_NOT_FOUND'`，路由映射 404），绝不静默写一条指向不存在商品的记录。
 * 非法入参（goodsId 空 / state 非枚举 / source 非枚举 / mallId、temuProductId、note 类型或长度不对）
 *   一律 throw `INVALID_INPUT`（路由映射 400），**不做任何部分写**。
 * 真写前打印 [write-manifest]（含全部将写入的值），写入后读回校验，不一致即 throw。
 *
 * @param {{goodsId:string|number, state:string, source?:string, mallId?:string|number|null, temuProductId?:string|number|null, note?:string|null}} input
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{goodsId:string,state:string,source:string,mallId:string|null,temuProductId:string|null,note:string|null,updatedAt:string}}
 */
export function upsertCollectPublishState(input, handle = db) {
  const goodsId = requireGoodsId(input?.goodsId);
  const state = requirePublishRecordState(input?.state);
  const source = requirePublishRecordSource(input?.source ?? 'confirm');
  const mallId = optionalPublishToken('mall_id', input?.mallId, 64);
  const temuProductId = optionalPublishToken('temu_product_id', input?.temuProductId, 64);
  const note = optionalPublishNote(input?.note);
  const updatedAt = nowIso();

  const exists = handle.prepare('SELECT 1 AS x FROM collected_goods WHERE goods_id = ?').get(goodsId);
  if (!exists) throw codedError('GOODS_NOT_FOUND', '[collect_publish_state] 采集库没有该商品（拒绝写入悬空发布状态）：' + goodsId);

  // 写入清单（真写前逐字段打印，不静默；含将覆盖的旧值）
  const prev = readCollectPublishState(goodsId, handle);
  console.log('[write-manifest] INSERT INTO collect_publish_state (goods_id, state, source, mall_id, temu_product_id, note, updated_at)'
    + ' VALUES (…, ?, ?, ?, ?, ?) ON CONFLICT(goods_id) DO UPDATE SET … @ ' + handle.name
    + ' (goods_id=' + goodsId + ', state=' + state + ', source=' + source
    + ', mall_id=' + mallId + ', temu_product_id=' + temuProductId
    + ', note=' + (note === null ? 'null' : JSON.stringify(note)) + ', updated_at=' + updatedAt
    + ', prev=' + (prev ? JSON.stringify(prev) : 'null') + ')');

  handle.pragma('busy_timeout = 8000');
  handle.transaction(() => {
    handle.prepare(`
      INSERT INTO collect_publish_state (goods_id, state, source, mall_id, temu_product_id, note, updated_at)
      VALUES (@goods_id, @state, @source, @mall_id, @temu_product_id, @note, @updated_at)
      ON CONFLICT(goods_id) DO UPDATE SET
        state = @state, source = @source, mall_id = @mall_id,
        temu_product_id = @temu_product_id, note = @note, updated_at = @updated_at
    `).run({
      goods_id: goodsId, state, source, mall_id: mallId, temu_product_id: temuProductId, note, updated_at: updatedAt,
    });
  })();

  const row = readCollectPublishState(goodsId, handle);
  if (!row || row.state !== state || row.source !== source
    || row.mallId !== mallId || row.temuProductId !== temuProductId || row.note !== note) {
    throw new Error('[collect_publish_state] 校验失败：写入后读回不一致 goods_id=' + goodsId + ' → ' + JSON.stringify(row));
  }
  return row;
}

/**
 * 读一条发布状态记录（只读）。空 goodsId / 无记录 ⇒ null（不抛异常，调用方决定 404 与否）。
 * @param {string|number} goodsId
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {object|null}
 */
export function readCollectPublishState(goodsId, handle = db) {
  const id = goodsId == null ? '' : String(goodsId);
  if (!id) return null;
  const r = handle
    .prepare('SELECT goods_id, state, source, mall_id, temu_product_id, note, updated_at FROM collect_publish_state WHERE goods_id = ?')
    .get(id);
  return r ? mapPublishRecordRow(r) : null;
}

/**
 * 批量读发布状态记录（只读；单次 `WHERE goods_id IN (…)` 命中主键索引，不做 N 次单行查询）。
 * @param {{goodsIds?: (string|number)[]|string|number|null, source?: string|null}} [opts]
 *   `goodsIds` 省略 ⇒ 全表；`source` 省略 ⇒ 不过滤（传入则必须是枚举值，非法即 throw）
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {object[]} 按 updated_at DESC, goods_id ASC（确定性序）
 */
export function listCollectPublishStates({ goodsIds, source = null } = {}, handle = db) {
  const where = [];
  const params = [];
  if (goodsIds != null) {
    const ids = [...new Set((Array.isArray(goodsIds) ? goodsIds : [goodsIds])
      .map((x) => (x == null ? '' : String(x))).filter(Boolean))];
    if (!ids.length) return [];
    where.push(`goods_id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  if (source != null) { where.push('source = ?'); params.push(requirePublishRecordSource(source)); }
  const sql = 'SELECT goods_id, state, source, mall_id, temu_product_id, note, updated_at FROM collect_publish_state'
    + (where.length ? ' WHERE ' + where.join(' AND ') : '')
    + ' ORDER BY updated_at DESC, goods_id ASC';
  return handle.prepare(sql).all(...params).map(mapPublishRecordRow);
}

/**
 * 删除一条发布状态记录（撤销）。
 *
 * `source` 省略 ⇒ 按主键删任意来源（W3 迁移重跑时清理用）；
 * `source='confirm'` ⇒ **只**删人工确认记录（撤销语义：绝不顺手删掉 W3 的导入种子）。
 * 不抛「不存在」异常（`deleted: 0` 由调用方决定 404），也不静默：真写前打 [write-manifest]。
 * @param {string|number} goodsId
 * @param {{source?: string|null}} [opts]
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的采集库；副本验证用）
 * @returns {{deleted:number, goodsId:string, remaining:object|null}}
 */
export function deleteCollectPublishState(goodsId, { source = null } = {}, handle = db) {
  const id = requireGoodsId(goodsId);
  const src = source == null ? null : requirePublishRecordSource(source);
  console.log('[write-manifest] DELETE FROM collect_publish_state WHERE goods_id = ?'
    + (src ? ' AND source = ?' : '') + ' @ ' + handle.name + ' (goods_id=' + id + (src ? ', source=' + src : '') + ')');
  const info = src
    ? handle.prepare('DELETE FROM collect_publish_state WHERE goods_id = ? AND source = ?').run(id, src)
    : handle.prepare('DELETE FROM collect_publish_state WHERE goods_id = ?').run(id);
  return { deleted: info.changes, goodsId: id, remaining: readCollectPublishState(id, handle) };
}

// import 期一次（与 ensureDetailJsonColumn 同插入点口径：任何读路径之前结构就绪）
ensureCollectBoxSchema();
backfillInfringementStatus();
ensureCollectPublishStateTable();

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
 * 采集数据里的模板段（ARCH-003：`collected_goods` 的读取只在 db.mjs，上层不内联 SQL）。
 *
 * 只取 `raw.product_template` 那一段 JSON 文本，不物化整行约 26KB 的 detail_json。
 * 调用方：`seedCollectTemplates`（灌种子）与 `listCollectProducts`（创建弹窗的商品下拉）——
 * 两者都要解析同一个模板对象，所以提取只写一处。
 *
 * 只认淘金导入格式（`source='taojin-collect-import'`）：我们自己采的 envelope 没有
 * `raw.product_template`，硬取只会得到一堆 null。
 *
 * @returns {{templateJson:string|null, itemCreateTime:string|null}[]}
 */
export function listCollectTemplateRows(handle = db) {
  return handle.prepare(`
    SELECT json_extract(detail_json, '$.raw.product_template') AS templateJson,
           json_extract(detail_json, '$.raw.create_time')       AS itemCreateTime
      FROM collected_goods
     WHERE json_extract(detail_json, '$.source') = 'taojin-collect-import'
       AND json_extract(detail_json, '$.raw.product_template.id') IS NOT NULL
  `).all();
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
 * 行 → API 形状（queryGoods 与 getGoodsRowById 共用一份映射）。
 * 为什么要共用：两条读路径必须返回**同形状**的对象（UI 拿到写接口回的 row 就能直接替换列表项），
 *   两份映射迟早漂移；旧字段与语义一字未改，老调用方不受影响。
 * @param {object} r collected_goods 的原始行
 */
function mapCollectedRow(r) {
  return {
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
    // 本地行号（rowid）：只是「本机库里的第几行」，与 Temu 无关；删过行会不连续。
    // 用途：列表首列显示短序号（对齐竞品观感）—— 15 位 goods_id 一眼分不清。
    seq: r.seq ?? null,
    // 采集箱扩展列（T1 新增字段；旧字段与语义一字未改，老调用方不受影响）
    refTemplateId: r.ref_template_id ?? null,
    groupId: r.group_id ?? null,
    infringementStatus: r.infringement_status ?? null,
  };
}

/** 三种匹配模式（goodsId / extcode 共用一套），非法值显式报错而不是默默当 exact */
const MATCH_MODES = ['both', 'exact', 'fuzzy'];
/** `goodsIds` 白名单筛选的条数上限（无界 IN 会生成超长 SQL；500 与列表页容量同量级） */
const GOODS_ID_LIST_MAX = 500;
const requireMatchMode = (mode, name) => {
  const m = mode == null || mode === '' ? 'both' : String(mode);
  if (!MATCH_MODES.includes(m)) throw codedError('INVALID_FILTER', `[collected_goods] ${name} 非法（需 both/exact/fuzzy）：` + JSON.stringify(mode));
  return m;
};

/**
 * detail_json 里的 JSON 取值表达式（`extcode` 不在 12 列也不在 3 个新列里，只能从 JSON 里取）。
 *
 * 为什么包一层 `json_valid` 的 CASE：`json_extract` 遇到坏 JSON 会**直接抛 SQL 错**（整条查询失败），
 *   而 detail_json 由多个来源写入 —— 坏 JSON 必须只让该行不命中，不能让整个列表接口 500。
 * 代价（如实说明）：无法走索引 ⇒ 每次筛选都是全表扫 + 逐行 JSON 解析；当前 312 行可接受，
 *   行数上万时必须改成「物化出一列 extcode + 索引」（那会改 schema，属于另一个任务）。
 * @param {string} jsonPath 只来自本文件内的字面量列表
 */
const jsonExtractGuarded = (jsonPath) =>
  `json_extract(CASE WHEN json_valid(detail_json) THEN detail_json ELSE 'null' END, '${jsonPath}')`;

/** `extcode` 在库内的 3 条已知路径（多路径 OR；命中任意一条即算匹配） */
const EXTCODE_JSON_PATHS = ['$.extcode', '$.raw.extcode', '$.extCode.value'];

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
 * @param {string|number} opts.goodsId   ID / 来源ID 两格共用（用户裁定：ID 直接用 goods_id）
 * @param {string} opts.goodsIdMode      both(默认) | exact | fuzzy
 * @param {(string|number)[]} opts.goodsIds  goods_id **白名单**（W2：给「已发布 / 发布失败」页签用 ——
 *        先由批量状态路由取 id 集，再用本筛选取这些行的完整数据；与 goodsId 同时传即 AND 叠加）
 * @param {string} opts.extcode          货号（detail_json 内的 extcode，JSON 提取，无索引）
 * @param {string} opts.extcodeMode      both(默认) | exact | fuzzy
 * @param {number} opts.groupId          分组筛选（可选；不传则不过滤。采集箱扩展列）
 * @param {number|string} opts.infringementStatus 侵权状态筛选（整数；字符串 'unset' ⇒ 只要未设置的行）
 * @param {string} opts.firstSeenStart   采集时间下界（YYYY-MM-DD 或 ISO 时间）
 * @param {string} opts.firstSeenEnd     采集时间上界（纯日期 ⇒ 含当天 23:59:59.999Z）
 * @param {string} opts.sort             price_asc | price_desc | sales_desc | newest
 */
export function queryGoods(opts = {}) {
  const {
    page = 1,
    size = 20,
    keyword,
    q,
    goodsId,
    goodsIdMode = 'both',
    goodsIds,
    extcode,
    extcodeMode = 'both',
    minPrice,
    maxPrice,
    minSales,
    groupId,
    infringementStatus,
    firstSeenStart,
    firstSeenEnd,
    sort = 'newest',
  } = opts;

  const where = [];
  const params = {};

  if (keyword) { where.push('keyword = @keyword'); params.keyword = keyword; }
  if (q) { where.push('(title LIKE @q OR en_title LIKE @q OR goods_id = @qExact)'); params.q = `%${q}%`; params.qExact = q; }
  if (minPrice != null) { where.push('price >= @minPrice'); params.minPrice = minPrice; }
  if (maxPrice != null) { where.push('price <= @maxPrice'); params.maxPrice = maxPrice; }
  if (minSales != null) { where.push('sales >= @minSales'); params.minSales = minSales; }

  // ── 采集箱扩展筛选：只在显式传入时生效（不传 ⇒ WHERE 与迁移前逐字相同，老调用方零影响）──
  // ID / 来源ID（两格共用一个参数）：exact 命中主键（走索引）；fuzzy 是子串匹配（全表扫）。
  if (goodsId != null && String(goodsId).trim() !== '') {
    const gid = String(goodsId).trim();
    const mode = requireMatchMode(goodsIdMode, 'goodsIdMode');
    const terms = [];
    if (mode !== 'fuzzy') { terms.push('goods_id = @gidExact'); params.gidExact = gid; }
    if (mode !== 'exact') { terms.push('goods_id LIKE @gidLike'); params.gidLike = `%${gid}%`; }
    where.push('(' + terms.join(' OR ') + ')');
  }
  // 白名单 id 集（W2 新增筛选，**不传即 WHERE 与之前逐字相同**）：命中主键索引的 IN 查询。
  // 为什么需要：发布状态合并后的「已发布 / 发布失败」页签是先拿到 id 集（GET /api/collect/publish-states）
  //   再取行；没有这个筛选，前端只能全量分页到本地过滤。上限 500 条（与导出/列表页容量同量级）避免无界 IN。
  if (goodsIds != null) {
    const ids = [...new Set((Array.isArray(goodsIds) ? goodsIds : [goodsIds])
      .map((x) => (x == null ? '' : String(x))).filter(Boolean))];
    if (!ids.length) throw codedError('INVALID_FILTER', '[collected_goods] goodsIds 筛选为空（要么不传该参数，要么给至少 1 个 id）：' + JSON.stringify(goodsIds));
    if (ids.length > GOODS_ID_LIST_MAX) throw codedError('INVALID_FILTER', '[collected_goods] goodsIds 过多（上限 ' + GOODS_ID_LIST_MAX + '）：' + ids.length);
    where.push(`goods_id IN (${ids.map((_, i) => '@gidList' + i).join(',')})`);
    ids.forEach((v, i) => { params['gidList' + i] = v; });
  }
  // 货号（extcode）：不在任何列里，只能 JSON 提取（详见 jsonExtractGuarded 的代价说明）。
  if (extcode != null && String(extcode).trim() !== '') {
    const ec = String(extcode).trim();
    const mode = requireMatchMode(extcodeMode, 'extcodeMode');
    const terms = [];
    if (mode !== 'fuzzy') { params.ecExact = ec; for (const p of EXTCODE_JSON_PATHS) terms.push(`${jsonExtractGuarded(p)} = @ecExact`); }
    if (mode !== 'exact') { params.ecLike = `%${ec}%`; for (const p of EXTCODE_JSON_PATHS) terms.push(`${jsonExtractGuarded(p)} LIKE @ecLike`); }
    where.push('(' + terms.join(' OR ') + ')');
  }
  // 采集时间范围：first_seen 是 ISO-8601 UTC 文本 ⇒ 字符串比较即时间比较（见 normalizeFirstSeenBound）。
  {
    const start = normalizeFirstSeenBound(firstSeenStart, 'start');
    const end = normalizeFirstSeenBound(firstSeenEnd, 'end');
    if (start && end && start > end) {
      throw codedError('INVALID_FILTER', '[collected_goods] 采集时间范围非法：start > end（' + start + ' > ' + end + '）');
    }
    if (start) { where.push('first_seen >= @firstSeenStart'); params.firstSeenStart = start; }
    if (end) { where.push('first_seen <= @firstSeenEnd'); params.firstSeenEnd = end; }
  }
  if (groupId != null) { where.push('group_id = @groupId'); params.groupId = requireGroupId(groupId); }
  if (infringementStatus != null) {
    if (typeof infringementStatus === 'string' && infringementStatus.trim().toLowerCase() === 'unset') {
      where.push('infringement_status IS NULL');   // 「未检测」也是一档筛选（当前 140/312 行未设置）
    } else {
      const n = normalizeInfringementStatus(infringementStatus);
      if (n == null) throw codedError('INVALID_FILTER', '[collected_goods] infringementStatus 非法（需整数或字符串 "unset"）：' + JSON.stringify(infringementStatus));
      where.push('infringement_status = @infringementStatus'); params.infringementStatus = n;
    }
  }

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const ORDER_BY = {
    price_asc: 'ORDER BY price ASC NULLS LAST',
    price_desc: 'ORDER BY price DESC NULLS LAST',
    sales_desc: 'ORDER BY sales DESC',
    newest: 'ORDER BY first_seen DESC',
  };
  // 非法 sort 不许静默回退 newest：同一入口里 goodsIdMode / extcodeMode / 时间范围非法
  // 都是 throw INVALID_FILTER（路由映射 400），这里单独静默会让用户拿到一个「看起来正常、
  // 其实按采集时间排」的列表而毫无信号。
  if (sort != null && sort !== '' && !ORDER_BY[sort]) {
    throw codedError('INVALID_FILTER', '[collected_goods] 未知的排序方式：' + JSON.stringify(sort)
      + '（可选：' + Object.keys(ORDER_BY).join(' / ') + '）');
  }
  const orderSql = ORDER_BY[sort] ?? ORDER_BY.newest;

  const total = db.prepare(`SELECT COUNT(*) AS n FROM collected_goods ${whereSql}`).get(params).n;

  // rowid 当作「序号」一并带出（前端那列表头显示本地行号）：不改表结构、不动写入路径、
  // 也不需要回填 —— 本库没有自增主键（主键就是 goods_id），rowid 是本机现成的行号。
  const rows = db.prepare(`
    SELECT *, rowid AS seq FROM collected_goods ${whereSql} ${orderSql} LIMIT @limit OFFSET @offset
  `).all({ ...params, limit: size, offset: (page - 1) * size });

  return {
    total,
    page,
    size,
    items: rows.map(mapCollectedRow),
  };
}

/** 批量删除（本地采集库，按 goodsId） */
export function deleteGoods(goodsIds) {
  const ids = (goodsIds ?? []).map(String).filter(Boolean);
  if (!ids.length) return { deleted: 0 };

  const stmt = db.prepare('DELETE FROM collected_goods WHERE goods_id = ?');
  // 人工确认记录**必须同删**：collect_publish_state 的写入侧明确拒绝悬空记录
  // （upsertCollectPublishState 里的 GOODS_NOT_FOUND），删除侧不跟着清就留下不一致态 ——
  // goods_id 是平台商品 id，删了再采同一件是常规操作，新行会**立刻继承**旧的 published
  // + 旧 temuProductId/mallId/note，UI 每行直接显示「已发布」。
  // 同一个事务里做：不能出现「行删了、确认记录还在」的中间态。
  const pubStmt = db.prepare('DELETE FROM collect_publish_state WHERE goods_id = ?');
  const tx = db.transaction((list) => {
    let n = 0;
    let pub = 0;
    for (const id of list) {
      n += stmt.run(id).changes;
      pub += pubStmt.run(id).changes;
    }
    return { n, pub };
  });

  console.log('[write-manifest] DELETE FROM collected_goods WHERE goods_id = ?'
    + ' +（同事务）DELETE FROM collect_publish_state WHERE goods_id = ?'
    + ' × ' + ids.length + ' 个 goodsId @ ' + db.name);
  const { n, pub } = tx(ids);
  if (pub > 0) console.log('[delete] 同步清掉人工确认记录 ' + pub + ' 条（避免重采同一商品继承旧的「已发布」）');
  return { deleted: n, publishStatesDeleted: pub };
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
  // collect_publish_state 也要清：否则全库清了之后，重新采集的商品会继承旧的「已发布」
  console.log('[write-manifest] DELETE FROM collected_goods; DELETE FROM collect_log; DELETE FROM collect_publish_state; @ ' + db.name);
  db.exec('DELETE FROM collected_goods; DELETE FROM collect_log; DELETE FROM collect_publish_state;');
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return []; }
}

export { db, DB_PATH };
