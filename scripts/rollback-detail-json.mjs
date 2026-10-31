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
 *                       有 --confirm → 在副本上 DROP COLUMN，断言 cols 相对真实列数 −1 / COUNT(*) 不变 / 快照子集指纹不变
 *   --mode=fallback     在副本上表重建（ddl12 的基线 12 列原样 + 4 个索引），仅当 DROP COLUMN 不可用时使用
 *   --verify-ddl        在副本上跑 ADD + 幂等 + 12 列快照子集指纹；在 :memory: 上跑 ADD/DROP 的列数 ±1 效果
 *
 * ⚠️ 行数判据的语义（曾经写死 COUNT(*)=138 而实测红）：
 *   以 `data/.backups/pre-migrate/temu.db` 为**迁移前真快照**（138 行 / 12 列）。不变量是
 *   「快照那 138 行在当前库逐行 12 列逐字节不变（缺失=0 / 字段差=0）+ 快照子集 12 列指纹 === DoD 常量」，
 *   而不是「总数=138」—— 采摘库会持续增长（实测已 312 行），**新增行总是允许**。
 *   共用实现见 scripts/lib/pre-migrate-snapshot.mjs。
 *
 * ⚠️ 列数判据的语义（曾经写死 12 / 13 而实测红 —— 与上一轮「行数写死」是同一类 bug 的第二次发作）：
 *   列数**不是**不变量：`collected_goods` 已从 12 列合法扩展到 **16 列**（+ detail_json / ref_template_id /
 *   group_id / infringement_status），以后还会继续加列。真正的不变量是：
 *     ① 基线 12 列（BASE_COLUMNS）必须**全部存在**（存在性集合断言）；
 *     ② detail_json 的 ADD / DROP 效果是 **±1，相对于当时库的真实列数**；
 *     ③ 「复位到基线」= 只 DROP 一列 ⇒ 复位后列数 = 复位前真实列数 −（存在 detail_json ? 1 : 0），**不是 12**；
 *     ④ 其他额外列一律容忍，**总数不作判据**；fallback 的 12 列是**重建目标的形状**（assertExactColumns）。
 *   共用实现：BASE_COLUMNS / assertBaselineColumnsPresent / expectedAfterAdd / expectedAfterDrop /
 *   expectedAfterReset / assertExactColumns（同一份实现，三个脚本共用，杜绝再漂移）。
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
import {
  COLS12 as COLS, SNAPSHOT_ROWS, BASE_COLUMNS,
  assertPreservedRows, verifyPreservedRows, summarizePreservedRows, WHY_NOT_FIXED_TOTAL, WHY_NOT_FIXED_COLUMNS,
  assertBaselineColumnsPresent, assertExactColumns, columnCount as colCount, hasColumn,
  expectedAfterAdd, expectedAfterDrop, expectedAfterReset,
} from './lib/pre-migrate-snapshot.mjs';

const REQ = createRequire(path.join(process.cwd(), 'package.json'));
const Database = REQ('better-sqlite3');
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
/** 列数 / detail_json 在不在，一律走 lib 的单一实现（`columnCount` / `hasColumn`）—— 不再各自写 SQL，杜绝 12/13 再漂移 */
const hasDetailJson = (h) => hasColumn(h, 'detail_json');

/** 12 列口径指纹改由 scripts/lib/pre-migrate-snapshot.mjs 提供（同一份实现，三个脚本共用） */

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
    // 为何列数不能写死 12/13：见 WHY_NOT_FIXED_COLUMNS —— 列数不是不变量。:memory: 表由 ddl12 定义，
    // 故这里断言的是 ① 基线 12 列**存在**（存在性集合）② ADD / DROP 相对**当时真实列数** ±1（往返回到原列数）。
    assertBaselineColumnsPresent(m, { tag: 'verify-ddl :memory:' });
    const c1Want = expectedAfterAdd(c0);
    const c2Want = expectedAfterDrop(c1);
    if (c1 !== c1Want || c2 !== c2Want) throw new Error('[verify-ddl] :memory: 列数 ' + c0 + '->' + c1 + '->' + c2 + ' 期望 ' + c0 + '->' + c1Want + '->' + c2Want + '（相对当时真实列数 ±1）');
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
  console.log('[verify-ddl] R-10 负面对照：只拷 temu.db 的副本读到 rows=' + dbOnly + '（三件套副本应含迁移前快照 ' + SNAPSHOT_ROWS + ' 行 + 后续新增行）');

  const copyDb = copySource(dataDir);
  const h = new Database(copyDb);
  try {
    const rows0 = count(h);
    // 不变量（不是写死总数）：副本必须至少含迁移前真快照的 138 行，且逐行 12 列逐字节不变。
    // 为什么不能写死 COUNT(*)=138：见 scripts/lib/pre-migrate-snapshot.mjs 的文件头。
    const guard0 = assertPreservedRows(h, { tag: 'verify-ddl 副本(复位前)' });
    console.log('[verify-ddl] ' + summarizePreservedRows(guard0));
    console.log('[verify-ddl] ' + WHY_NOT_FIXED_TOTAL);
    // 复位到「无 detail_json」（让 ADD COLUMN 分支在运行时被真正执行到）。复位只 DROP 一列
    // ⇒ 复位后列数 = 复位前真实列数 −（存在 detail_json ? 1 : 0），**不是 12**。为何列数不能写死：见 WHY_NOT_FIXED_COLUMNS。
    const colsBeforeReset = colCount(h);
    const hadDetail = hasDetailJson(h);
    if (hadDetail) {
      h.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');
      console.log('[verify-ddl] 副本已含 detail_json → 先在副本上 DROP COLUMN 复位（保证 added=1 可复算）；复位前 ' + colsBeforeReset + ' 列');
    }
    const colsReset = colCount(h);
    assertBaselineColumnsPresent(h, { tag: 'verify-ddl 复位后' });
    if (hasDetailJson(h)) throw new Error('[verify-ddl] 复位后 detail_json 仍存在');
    const resetWant = expectedAfterReset(colsBeforeReset, hadDetail);
    if (colsReset !== resetWant) throw new Error('[verify-ddl] 复位后列数 ' + colsReset + ' != ' + resetWant + '（复位前 ' + colsBeforeReset + ' − detail_json ' + (hadDetail ? 1 : 0) + '；列数不写死）');

    const r1 = ensure(h);
    if (r1.skipped !== false || r1.before !== rows0 || r1.after !== rows0) {
      throw new Error('[verify-ddl] 首次 ADD 返回 ' + JSON.stringify(r1) + '，期望 {skipped:false,before:' + rows0 + ',after:' + rows0 + '}');
    }
    const r2 = ensure(h);
    if (r2.skipped !== true || r2.before !== rows0 || r2.after !== rows0) {
      throw new Error('[verify-ddl] 二次调用返回 ' + JSON.stringify(r2) + '，期望 {skipped:true,before:' + rows0 + ',after:' + rows0 + '}');
    }
    if (!hasDetailJson(h)) throw new Error('[verify-ddl] ADD 后 detail_json 不存在（ensure 未生效）');
    assertBaselineColumnsPresent(h, { tag: 'verify-ddl ADD 后' });
    // 为何列数不能写死 13：ADD 的效果是相对**复位后真实列数** +1（r1.skipped 上面已断言为 false），见 WHY_NOT_FIXED_COLUMNS。
    const colsAfterAdd = colCount(h);
    const addWant = expectedAfterAdd(colsReset, { skipped: r1.skipped });
    if (colsAfterAdd !== addWant) throw new Error('[verify-ddl] ADD 后列数 ' + colsAfterAdd + ' != ' + addWant + '（复位后 ' + colsReset + ' + 1；列数不写死）');

    const f = assertPreservedRows(h, { tag: 'verify-ddl ADD 后' });
    if (f.currentRows !== rows0) throw new Error('[verify-ddl] ADD 后行数 ' + f.currentRows + ' != ' + rows0 + '（迁移不得增删行）');
    if (f.subsetFingerprint !== guard0.subsetFingerprint) {
      throw new Error('[verify-ddl] ADD 改变了快照 138 行子集指纹：' + guard0.subsetFingerprint + ' -> ' + f.subsetFingerprint);
    }

    memoryProbe();

    return { code: 0, touchedCopy: true, final: 'OK verify-ddl rows=' + f.currentRows + ' snapshot=' + f.snapshotRows + ' added=1 fingerprint=' + f.subsetFingerprint };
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
    // 副本先成为「真实列数 + detail_json」，才能断言 DROP 恰好 −1（**不是** 13→12；见 WHY_NOT_FIXED_COLUMNS）。
    const colsRaw = colCount(h);
    const hadDetail = hasDetailJson(h);
    if (!hadDetail) ensure(h);
    const colsBefore = colCount(h);
    const gBefore = assertPreservedRows(h, { tag: 'structural DROP 前' });
    assertBaselineColumnsPresent(h, { tag: 'structural DROP 前' });
    if (!hasDetailJson(h)) throw new Error('[structural] DROP 前 detail_json 不存在（前置 ensure 未生效）');
    const beforeWant = expectedAfterAdd(colsRaw, { skipped: hadDetail });
    if (colsBefore !== beforeWant) throw new Error('[structural] DROP 前列数 ' + colsBefore + ' != ' + beforeWant + '（副本原始 ' + colsRaw + ' 列，detail_json 原已存在=' + hadDetail + '；列数不写死 13）');

    h.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');

    const colsAfter = colCount(h);
    const f = assertPreservedRows(h, { tag: 'structural DROP 后' });
    assertBaselineColumnsPresent(h, { tag: 'structural DROP 后' });
    if (hasDetailJson(h)) throw new Error('[structural] DROP 后 detail_json 仍在');
    const afterWant = expectedAfterDrop(colsBefore);
    if (colsAfter !== afterWant) throw new Error('[structural] DROP 后列数 ' + colsAfter + ' != ' + afterWant + '（DROP 前 ' + colsBefore + ' − 1；列数不写死 12）');
    if (f.currentRows !== gBefore.currentRows) throw new Error('[structural] DROP 后行数 ' + f.currentRows + ' != ' + gBefore.currentRows + '（只删列不得删行）');
    if (f.subsetFingerprint !== gBefore.subsetFingerprint) throw new Error('[structural] DROP 后快照子集指纹变了：' + gBefore.subsetFingerprint + ' -> ' + f.subsetFingerprint);

    console.log('WARN DROP COLUMN 会永久丢失 detail_json 全部数据（本脚本只在副本上执行；真库执行前必须先跑 scripts/backup-temu-db.mjs）');
    console.log('[structural] ' + summarizePreservedRows(f));
    return { code: 0, touchedCopy: true, final: 'OK structural rollback(copy) cols=' + colsAfter + ' rows=' + f.currentRows + ' fingerprint=' + f.subsetFingerprint };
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
    const gBefore = verifyPreservedRows(h);
    h.exec('BEGIN IMMEDIATE');
    try {
      h.exec(ddl12('collected_goods_new'));
      h.exec('INSERT INTO collected_goods_new (' + COLS.join(',') + ') SELECT ' + COLS.join(',') + ' FROM collected_goods');
      const n = h.prepare('SELECT COUNT(*) AS n FROM collected_goods_new').get().n;
      // 不变量：重建后行数 === 重建前行数（不是写死 138；新增行同样要被保留）
      if (n !== gBefore.currentRows) throw new Error('[fallback] 重建行数 ' + n + ' != 重建前 ' + gBefore.currentRows);
      h.exec('DROP TABLE collected_goods');
      h.exec('ALTER TABLE collected_goods_new RENAME TO collected_goods');
      for (const [name, col] of INDEXES) h.exec('CREATE INDEX ' + name + ' ON collected_goods(' + col + ')');
      h.exec('COMMIT');
    } catch (e) {
      try { h.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
      throw e;
    }

    const colsAfter = colCount(h);
    const f = assertPreservedRows(h, { tag: 'fallback 重建后' });
    const idx = h.prepare("SELECT COUNT(*) AS n FROM pragma_index_list('collected_goods')").get().n;
    // fallback 的语义是「按 ddl12 重建到**基线 12 列形状**」—— 12 是**重建目标的形状**（BASE_COLUMNS），
    // 不是活库当前总列数（活库已 16 列）。故这里断言**列名集合恰好等于基线集合**（比“列数=12”更强）；
    // 该回滚模式下额外列（ref_template_id / group_id / infringement_status）被**有意**丢弃。见 WHY_NOT_FIXED_COLUMNS。
    assertExactColumns(h, BASE_COLUMNS, { tag: 'fallback 重建后' });
    if (f.currentRows !== gBefore.currentRows) throw new Error('[fallback] 重建后行数 ' + f.currentRows + ' != ' + gBefore.currentRows);
    if (f.subsetFingerprint !== gBefore.subsetFingerprint) throw new Error('[fallback] 重建后快照子集指纹变了：' + gBefore.subsetFingerprint + ' -> ' + f.subsetFingerprint);
    if (idx !== 5) throw new Error('[fallback] 重建后索引数 ' + idx + ' != 5');

    console.log('[fallback] 表重建 ' + colsBefore + ' 列 -> ' + colsAfter + ' 列，索引 ' + idx + ' 条（pk 自动索引随 PRIMARY KEY 重建）');
    console.log('[fallback] ' + summarizePreservedRows(f));
    return { code: 0, touchedCopy: true, final: 'OK fallback rebuild(copy) cols=' + colsAfter + ' rows=' + f.currentRows + ' fingerprint=' + f.subsetFingerprint };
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
