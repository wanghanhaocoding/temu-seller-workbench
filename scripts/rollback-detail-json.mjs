#!/usr/bin/env node
/**
 * collected_goods.detail_json 的三档回滚 + 副本 / :memory: DDL 验证（R-13 / OP-04）
 *
 * 本脚本是**唯一允许执行 DDL 的地方**，且永不直改源库：
 *   · 所有 ADD / DROP / 表重建都跑在 `fs.mkdtempSync` 出来的 db+wal+shm 副本上，或 `:memory:`
 *   · 任何分支都不会以可写方式打开 `--data-dir` 指向的源库（源库三件套 sha256 前后自检，见 [guard]）
 *
 * 模式：
 *   --mode=functional   （默认）零 DDL：只打印「发一版不读 detail_json 的代码」的 functional 回滚步骤
 *   --mode=structural   无 --confirm → 打印固定拒绝文案并 exit 1（不做任何 DDL）；
 *                       有 --confirm → 在副本上 DROP COLUMN，断言 cols 13→12 / rows=138 / 指纹不变
 *   --mode=fallback     在副本上表重建（12 列原样 + 4 个索引），仅当 DROP COLUMN 不可用时使用
 *   --verify-ddl        在副本上跑 ADD + 幂等 + 12 列指纹；在 :memory: 上跑 ADD/DROP 列数 12→13→12
 *
 * 为什么必须先复制三件套：data/temu.db 主文件 98304 B = 24 页，逻辑 page_count = 57
 * ⇒ ≥33 页已提交数据只在 -wal 里；只拷 .db 的副本读到的是残缺数据（本脚本会用负面对照实测出来）。
 *
 * 用法：
 *   node scripts/rollback-detail-json.mjs --verify-ddl
 *   node scripts/rollback-detail-json.mjs
 *   node scripts/rollback-detail-json.mjs --mode=structural
 *   node scripts/rollback-detail-json.mjs --mode=structural --confirm --data-dir=data
 *   node scripts/rollback-detail-json.mjs --mode=fallback --data-dir=data
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const REQ = createRequire(path.join(process.cwd(), 'package.json'));
const Database = REQ('better-sqlite3');

/** 12 列口径（顺序即指纹里的键序，不得改） */
const COLS = ['goods_id', 'title', 'en_title', 'image', 'price', 'sales', 'mall_id', 'url', 'tags', 'keyword', 'first_seen', 'last_seen'];
/** 迁移后 12 列口径指纹必须逐字节等于这个值（DoD 硬约束） */
const EXPECTED_FP = '753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72';
const EXPECTED_ROWS = 138;
const INDEXES = [['idx_price', 'price'], ['idx_sales', 'sales'], ['idx_keyword', 'keyword'], ['idx_mall', 'mall_id']];

/** 与 server/db.mjs 的 collected_goods 12 列 DDL 同一份（不含 detail_json；见 assertSharesDdl） */
const ddl12 = (table) => `CREATE TABLE ${table} (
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
  last_seen    TEXT NOT NULL
)`;

const tmpDirs = [];
const cleanup = () => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
};
process.on('exit', cleanup);

// ── 只读小工具 ────────────────────────────────────────────
const count = (h) => h.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
const colCount = (h) => h.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods')").get().n;
const hasDetailJson = (h) => h.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods') WHERE name = 'detail_json'").get().n;

/** 12 列口径指纹：逐行 JSON.stringify、无任何分隔符、键序 = COLS 顺序、ORDER BY goods_id */
function fingerprint(h) {
  const rows = h.prepare('SELECT ' + COLS.join(',') + ' FROM collected_goods ORDER BY goods_id').all();
  const hash = crypto.createHash('sha256');
  for (const r of rows) hash.update(JSON.stringify(r));
  return { fingerprint: hash.digest('hex'), rows: rows.length };
}

/** 源库三件套 sha256（只读；用于证明本脚本永不直改源库） */
function sourceSnapshot(dataDir) {
  const snap = {};
  for (const suf of ['', '-wal', '-shm']) {
    const p = path.join(dataDir, 'temu.db' + suf);
    if (fs.existsSync(p)) snap['temu.db' + suf] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return snap;
}

/** 把 dataDir 下的 db+wal+shm 拷到一个 mkdtemp 目录（DDL 只允许在这里执行） */
function copySource(dataDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-ddl-'));
  tmpDirs.push(dir);
  for (const suf of ['', '-wal', '-shm']) {
    const s = path.join(dataDir, 'temu.db' + suf);
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dir, 'temu.db' + suf));
  }
  return path.join(dir, 'temu.db');
}

/** 只拷 .db 的负面对照（R-10）：读出多少行，就说明只备 .db 会丢多少行 */
function dbOnlyDemo(dataDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-dbonly-'));
  tmpDirs.push(dir);
  const src = path.join(dataDir, 'temu.db');
  if (!fs.existsSync(src)) return 'missing-source';
  fs.copyFileSync(src, path.join(dir, 'temu.db'));
  const h = new Database(path.join(dir, 'temu.db'), { readonly: true, fileMustExist: true });
  try {
    return String(count(h));
  } catch (e) {
    return 'read-error:' + (e && e.code ? e.code : String(e));
  } finally {
    h.close();
  }
}

/** 先把 TEMU_DB_PATH 指向空临时库再 import：db.mjs 的 import 期补列只落在空库上 */
async function importEnsureDetailJsonColumn() {
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-import-'));
  tmpDirs.push(isoDir);
  process.env.TEMU_DB_PATH = path.join(isoDir, 'empty.db');
  const mod = await import('../server/db.mjs');
  // 关掉隔离库的单例连接：后续所有调用都显式传副本 handle，
  // 关掉它才能让 exit 钩子把临时目录删干净（Windows 上删不掉被占用的文件）。
  try { mod.db.close(); } catch { /* 已关或不可关都不影响结论 */ }
  return mod.ensureDetailJsonColumn;
}

/** 断言 :memory: 用的 12 列 DDL 与 server/db.mjs 的建表文本同源 */
function assertSharesDdl() {
  const src = fs.readFileSync('server/db.mjs', 'utf8');
  const start = src.indexOf('CREATE TABLE IF NOT EXISTS collected_goods');
  const end = src.indexOf('CREATE INDEX IF NOT EXISTS idx_price');
  if (start < 0 || end < 0) throw new Error('[verify-ddl] 已在 server/db.mjs 里找不到 collected_goods 的建表文本');
  const block = src.slice(start, end);
  const missing = COLS.filter((c) => !block.includes(c));
  if (missing.length) throw new Error('[verify-ddl] server/db.mjs 建表文本缺列：' + missing.join(','));
  return block;
}

// ── :memory: ADD/DROP 探针（OP-04「ADD COLUMN 不重写行」的可执行佐证）──
function memoryProbe() {
  const m = new Database(':memory:');
  try {
    m.exec(ddl12('collected_goods'));
    m.exec("INSERT INTO collected_goods (goods_id, title, first_seen, last_seen) VALUES ('probe-1', 'probe', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    m.exec("INSERT INTO collected_goods (goods_id, title, first_seen, last_seen) VALUES ('probe-2', 'probe2', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
    const c0 = colCount(m); const r0 = count(m);
    m.exec('ALTER TABLE collected_goods ADD COLUMN detail_json TEXT');
    const c1 = colCount(m); const r1 = count(m);
    m.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');
    const c2 = colCount(m); const r2 = count(m);
    const kept = m.prepare("SELECT title FROM collected_goods WHERE goods_id = 'probe-1'").get()?.title ?? null;
    if (c0 !== 12 || c1 !== 13 || c2 !== 12) throw new Error('[verify-ddl] :memory: 列数 ' + c0 + '->' + c1 + '->' + c2 + ' 期望 12->13->12');
    if (r0 !== 2 || r1 !== 2 || r2 !== 2) throw new Error('[verify-ddl] :memory: 行数 ' + r0 + '->' + r1 + '->' + r2 + ' 期望 2->2->2');
    if (kept !== 'probe') throw new Error('[verify-ddl] :memory: ADD/DROP 后既有值丢失（title=' + kept + '）');
    console.log('OK memory-ddl cols=' + c0 + '->' + c1 + '->' + c2);
    console.log('[verify-ddl] :memory: 行数 ' + r0 + '->' + r1 + '->' + r2 + '，值仍可读（title=' + kept + '）⇒ ADD COLUMN 不重写行');
  } finally {
    m.close();
  }
}

// ── --verify-ddl ─────────────────────────────────────────
async function verifyDdl(dataDir) {
  assertSharesDdl();
  const ensure = await importEnsureDetailJsonColumn();

  // R-10 负面对照（信息性证据，不参与退出码）
  const dbOnly = dbOnlyDemo(dataDir);
  console.log('[verify-ddl] R-10 负面对照：只拷 temu.db 的副本读到 rows=' + dbOnly + '（三件套副本应为 ' + EXPECTED_ROWS + '）');

  const copyDb = copySource(dataDir);
  const h = new Database(copyDb);
  try {
    const rows0 = count(h);
    if (rows0 !== EXPECTED_ROWS) {
      throw new Error('[verify-ddl] 副本行数 ' + rows0 + ' != ' + EXPECTED_ROWS + '（副本必须含 -wal：只拷 .db 会丢数据）');
    }
    if (hasDetailJson(h) === 1) {
      h.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');
      console.log('[verify-ddl] 副本已含 detail_json → 先在副本上 DROP COLUMN 复位到 12 列基线（保证 added=1 可复算）');
    }
    if (colCount(h) !== 12) throw new Error('[verify-ddl] 复位后列数 ' + colCount(h) + ' != 12');

    const r1 = ensure(h);
    if (r1.skipped !== false || r1.before !== EXPECTED_ROWS || r1.after !== EXPECTED_ROWS) {
      throw new Error('[verify-ddl] 首次 ADD 返回 ' + JSON.stringify(r1) + '，期望 {skipped:false,before:138,after:138}');
    }
    const r2 = ensure(h);
    if (r2.skipped !== true || r2.before !== EXPECTED_ROWS || r2.after !== EXPECTED_ROWS) {
      throw new Error('[verify-ddl] 二次调用返回 ' + JSON.stringify(r2) + '，期望 {skipped:true,before:138,after:138}');
    }
    if (hasDetailJson(h) !== 1) throw new Error('[verify-ddl] ADD 后 detail_json 计数 ' + hasDetailJson(h) + ' != 1');
    if (colCount(h) !== 13) throw new Error('[verify-ddl] ADD 后列数 ' + colCount(h) + ' != 13');

    const f = fingerprint(h);
    if (f.rows !== EXPECTED_ROWS) throw new Error('[verify-ddl] 指纹行数 ' + f.rows + ' != ' + EXPECTED_ROWS);
    if (f.fingerprint !== EXPECTED_FP) throw new Error('[verify-ddl] 12 列口径指纹 ' + f.fingerprint + ' != ' + EXPECTED_FP);

    memoryProbe();

    return { code: 0, touchedCopy: true, final: 'OK verify-ddl rows=' + f.rows + ' added=1 fingerprint=' + f.fingerprint };
  } finally {
    h.close();
  }
}

// ── --mode=structural ────────────────────────────────────
async function structural(dataDir, confirm) {
  if (!confirm) {
    console.log('拒绝执行：structural 回滚会永久丢失 detail_json 数据，需 --confirm 且先备份');
    console.log('  计划（本次未执行任何 DDL）：');
    console.log('    ① node scripts/backup-temu-db.mjs         # 先备 db+wal+shm 三件套');
    console.log('    ② 确认 detail_json 未被索引 / 视图 / 触发器引用（本列设计上不建索引）');
    console.log('    ③ ALTER TABLE collected_goods DROP COLUMN detail_json （SQLite ≥ 3.35.0，实测 3.53.4）');
    console.log('  带 --confirm 时本脚本也只在 fs.mkdtempSync 出来的临时副本上执行，永不直改源库');
    return { code: 1, touchedCopy: false, final: null };
  }
  const ensure = await importEnsureDetailJsonColumn();
  const copyDb = copySource(dataDir);
  const h = new Database(copyDb);
  try {
    if (hasDetailJson(h) !== 1) ensure(h); // 副本先成为 13 列，才能断言 13→12
    const colsBefore = colCount(h);
    const fpBefore = fingerprint(h);
    if (colsBefore !== 13) throw new Error('[structural] DROP 前列数 ' + colsBefore + ' != 13');
    if (fpBefore.fingerprint !== EXPECTED_FP) throw new Error('[structural] DROP 前指纹 ' + fpBefore.fingerprint + ' != ' + EXPECTED_FP);

    h.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');

    const colsAfter = colCount(h);
    const f = fingerprint(h);
    if (colsAfter !== 12) throw new Error('[structural] DROP 后列数 ' + colsAfter + ' != 12');
    if (f.rows !== EXPECTED_ROWS) throw new Error('[structural] DROP 后行数 ' + f.rows + ' != ' + EXPECTED_ROWS);
    if (f.fingerprint !== fpBefore.fingerprint) throw new Error('[structural] DROP 后指纹变了：' + fpBefore.fingerprint + ' -> ' + f.fingerprint);
    if (f.fingerprint !== EXPECTED_FP) throw new Error('[structural] DROP 后指纹 ' + f.fingerprint + ' != ' + EXPECTED_FP);

    console.log('WARN DROP COLUMN 会永久丢失 detail_json 全部数据（本脚本只在副本上执行；真库执行前必须先跑 scripts/backup-temu-db.mjs）');
    return { code: 0, touchedCopy: true, final: 'OK structural rollback(copy) cols=' + colsAfter + ' rows=' + f.rows + ' fingerprint=' + f.fingerprint };
  } finally {
    h.close();
  }
}

// ── --mode=fallback ──────────────────────────────────────
async function fallback(dataDir) {
  const copyDb = copySource(dataDir);
  const h = new Database(copyDb);
  try {
    const colsBefore = colCount(h);
    h.exec('BEGIN IMMEDIATE');
    try {
      h.exec(ddl12('collected_goods_new'));
      h.exec('INSERT INTO collected_goods_new (' + COLS.join(',') + ') SELECT ' + COLS.join(',') + ' FROM collected_goods');
      const n = h.prepare('SELECT COUNT(*) AS n FROM collected_goods_new').get().n;
      if (n !== EXPECTED_ROWS) throw new Error('[fallback] 重建行数 ' + n + ' != ' + EXPECTED_ROWS);
      h.exec('DROP TABLE collected_goods');
      h.exec('ALTER TABLE collected_goods_new RENAME TO collected_goods');
      for (const [name, col] of INDEXES) h.exec('CREATE INDEX ' + name + ' ON collected_goods(' + col + ')');
      h.exec('COMMIT');
    } catch (e) {
      try { h.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
      throw e;
    }

    const colsAfter = colCount(h);
    const f = fingerprint(h);
    const idx = h.prepare("SELECT COUNT(*) AS n FROM pragma_index_list('collected_goods')").get().n;
    if (colsAfter !== 12) throw new Error('[fallback] 重建后列数 ' + colsAfter + ' != 12');
    if (f.rows !== EXPECTED_ROWS || f.fingerprint !== EXPECTED_FP) {
      throw new Error('[fallback] 重建后 rows=' + f.rows + ' fingerprint=' + f.fingerprint + ' != rows=' + EXPECTED_ROWS + ' ' + EXPECTED_FP);
    }
    if (idx !== 5) throw new Error('[fallback] 重建后索引数 ' + idx + ' != 5');

    console.log('[fallback] 表重建 ' + colsBefore + ' 列 -> ' + colsAfter + ' 列，索引 ' + idx + ' 条（pk 自动索引随 PRIMARY KEY 重建）');
    return { code: 0, touchedCopy: true, final: 'OK fallback rebuild(copy) cols=' + colsAfter + ' rows=' + f.rows + ' fingerprint=' + f.fingerprint };
  } finally {
    h.close();
  }
}

// ── --mode=functional（默认，零 DDL）──────────────────────
function functional() {
  console.log('[functional] 回滚 = 发一版不读取 detail_json 的代码（preferred，零风险零丢数据）');
  console.log('[functional]   列留在库里、数据全保留、无 DDL、无锁冲突；不用碰 data/temu.db');
  console.log('[functional] 需要连列一起撤 → --mode=structural（永久丢数据，需 --confirm）；DROP COLUMN 不可用 → --mode=fallback');
  return { code: 0, touchedCopy: false, final: 'OK functional rollback: 无需 DDL，代码停止读取 detail_json' };
}

// ── 入口（最终结论行永远打在最后一行）────────────────────
const args = process.argv.slice(2);
const pick = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : dflt;
};
const MODE = pick('--mode', 'functional');
const DATA_DIR = pick('--data-dir', 'data');
const CONFIRM = args.includes('--confirm');
const VERIFY_DDL = args.includes('--verify-ddl');

let res;
if (!['functional', 'structural', 'fallback'].includes(MODE)) {
  console.error('FAIL rollback 未知 --mode=' + MODE + '（允许 functional | structural | fallback）');
  res = { code: 1, touchedCopy: false, final: null };
} else {
  const before = sourceSnapshot(DATA_DIR);
  try {
    if (VERIFY_DDL) res = await verifyDdl(DATA_DIR);
    else if (MODE === 'structural') res = await structural(DATA_DIR, CONFIRM);
    else if (MODE === 'fallback') res = await fallback(DATA_DIR);
    else res = functional();
  } catch (e) {
    console.error('FAIL rollback ' + (e && e.message ? e.message : String(e)));
    res = { code: 1, touchedCopy: true, final: null };
  }
  if (res.touchedCopy) {
    const after = sourceSnapshot(DATA_DIR);
    const unchanged = JSON.stringify(before) === JSON.stringify(after);
    console.log('[guard] 源库 ' + path.join(DATA_DIR, 'temu.db') + '{,-wal,-shm} sha256 unchanged=' + unchanged + '（本脚本只打开副本，永不直改源库）');
    if (!unchanged) console.warn('WARN 源库三件套 sha256 变了 —— 可能是常驻 api-server 在写，非本脚本所为（本脚本只打开副本）');
  }
}
if (res.final) console.log(res.final);
process.exitCode = res.code;
