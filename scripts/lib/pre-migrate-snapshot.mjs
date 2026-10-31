/**
 * 迁移前真快照（`data/.backups/pre-migrate/temu.db`）↔ 当前库的**行级不变量**判据（共用小函数）
 *
 * ── 为什么「总数 = 138」不能写死（三个断言脚本曾因此实测红）──────────────────
 * `data/.backups/pre-migrate/temu.db` 是**迁移前那一刻**的真快照：138 行 / 12 列。
 * 但 `data/temu.db` 是**活的采集库**：172 条 `taojin-import` 搬运 + 实机采集会持续往里加行，
 * 实测已到 312 行 / 13 列。于是把 `COUNT(*) = 138` 当断言语义时就必然实测红
 * （rollback-detail-json `--verify-ddl`、check-collect-detail、check-collect-publish-e2e 三处）。
 *
 * 正确的语义**不是放宽**，而是换成真正的不变量：
 *   ① 快照里那 138 行（按 `goods_id`）在当前库里**仍然存在** —— `missing.length === 0`；
 *   ② 这些行的 12 列口径**逐字节不变** —— `fieldDiffs.length === 0`（逐行逐列 JSON 比对）；
 *   ③ 快照 138 行按 `goods_id` 排序后的 12 列 sha256 === DoD 常量 `EXPECTED_FP`；
 *      等价地：当前库里**只取快照那 138 个 goods_id** 后算出的指纹必须逐字节等于该常量
 *      （已实测成立：312 行库里按快照 id 子集过滤 → 753b125e…93ba72）；
 *   ④ `COUNT(*)` 只增不减 —— `currentRows >= SNAPSHOT_ROWS`；
 *   ⑤ **总是允许新增行**（`added = currentRows - SNAPSHOT_ROWS` 只作记账，不作判据）。
 *
 * ── 为什么「列数 = 12 / 13」不能写死（同一类 bug 的**第二次**发作）────────────────
 * 上一轮只修掉了行数写死（`COUNT(*) = 138`），却留下了列数写死：`collected_goods` 早已合法扩展到
 * **16 列**（12 列基线 + `detail_json` + `ref_template_id` / `group_id` / `infringement_status`，见库层工作），
 * 而 `rollback-detail-json --verify-ddl` / `check-collect-detail` / `check-collect-publish-e2e` 三处仍在断言
 * 12/13，于是实测红（15 != 12、16 期望 12 或 13 …）。
 *
 * 正确的语义**不是放宽**，而是换成真正的不变量（本文件导出，三个脚本共用一份实现）：
 *   ① **基线 12 列必须全部存在** —— `BASE_COLUMNS` + `assertBaselineColumnsPresent(h)`（存在性**集合**断言）；
 *   ② `detail_json` 的 ADD / DROP 效果是 **±1，相对于当时库的真实列数** —— `expectedAfterAdd` / `expectedAfterDrop`；
 *   ③ 「复位到基线」= 只 DROP `detail_json` ⇒ 复位后列数 = 复位前真实列数 −（存在 detail_json ? 1 : 0）
 *      —— `expectedAfterReset`，**不**是 12；
 *   ④ 库里存在**其他额外列**（现在 4 条，以后还会更多）必须被容忍，**总数不写死**；
 *   ⑤ `fallback` 表重建的 12 列是**重建目标的形状**（`assertExactColumns(h, BASE_COLUMNS)`），不是活库总数。
 * 每条断言旁统一的理由说明：`WHY_NOT_FIXED_COLUMNS`（与 `WHY_NOT_FIXED_TOTAL` 同一风格）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

/** 仓库根（scripts/lib/ → ../..） */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQ = createRequire(path.join(ROOT, 'package.json'));
const Database = REQ('better-sqlite3');

/** 12 列口径（顺序即指纹里的键序，不得改；不含 detail_json） */
export const COLS12 = ['goods_id', 'title', 'en_title', 'image', 'price', 'sales', 'mall_id', 'url', 'tags', 'keyword', 'first_seen', 'last_seen'];

/**
 * 基线 12 列的**名字集合**（存在性断言口径）。与 `COLS12` 同源：
 * `COLS12` 是同一组列的**指纹键序**用法，`BASE_COLUMNS` 是它的**存在性集合**用法（两者不得分叉）。
 */
export const BASE_COLUMNS = COLS12;

/** 三个脚本共同断言的表 */
const TABLE = 'collected_goods';

/** DoD 硬约束：迁移后 12 列口径指纹必须逐字节等于这个值（= 迁移前快照 138 行的指纹） */
export const EXPECTED_FP = '753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72';

/** 迁移前真快照的固定行数（这是**快照本身**的不变量：那一刻就是 138 行） */
export const SNAPSHOT_ROWS = 138;

/** 迁移前真快照（**只读副本**语义；见 snapshotInfo 为什么先拷三件套） */
export const SNAPSHOT_DB = path.join(ROOT, 'data', '.backups', 'pre-migrate', 'temu.db');

/** 经 `pragma_table_info` 读列名（顺序 = cid 顺序；额外列一律照原样返回，**不做过滤**） */
export function columnNames(h, table = TABLE) {
  return h.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name);
}

/** 列数（活库**真实**口径）—— 任何断言都不得把它与字面量 12 / 13 比较，见 WHY_NOT_FIXED_COLUMNS */
export function columnCount(h, table = TABLE) {
  return h.prepare('SELECT COUNT(*) AS n FROM pragma_table_info(?)').get(table).n;
}

/** 表里是否存在某列（如 detail_json）—— 「该列在不在」必须直查，不得用列数反推 */
export function hasColumn(h, name, table = TABLE) {
  return columnNames(h, table).includes(name);
}

/**
 * **基线 12 列必须全部存在**（存在性集合断言）—— 这是列相关的真不变量。
 * 其他额外列（`detail_json` / `ref_template_id` / `group_id` / `infringement_status` / 以后新增的任何列）一律容忍；
 * 列的总数**不作判据**。
 * @param {import('better-sqlite3').Database} h
 * @param {{tag?: string, table?: string}} [opts]
 * @returns {string[]} 当前列名（便于调用方写日志）
 */
export function assertBaselineColumnsPresent(h, { tag = 'baseline', table = TABLE } = {}) {
  const names = columnNames(h, table);
  const have = new Set(names);
  const missing = BASE_COLUMNS.filter((c) => !have.has(c));
  if (missing.length) {
    throw new Error('[' + tag + '] ' + table + ' 缺基线列（不得丢基线列）：' + missing.join(',') + '；当前 ' + names.length + ' 列：' + names.join(','));
  }
  return names;
}

/**
 * 列名集合必须**恰好**等于 `cols` —— 只用于「按已知基线形状重建」这类真形状不变量（如 fallback 的 ddl12）；
 * 绝不可拿它去判活库（活库列数会持续增长）。
 * @param {import('better-sqlite3').Database} h
 * @param {string[]} cols
 * @param {{tag?: string, table?: string}} [opts]
 */
export function assertExactColumns(h, cols, { tag = 'exact', table = TABLE } = {}) {
  const names = columnNames(h, table);
  const same = names.length === cols.length && names.every((n) => cols.includes(n));
  if (!same) {
    throw new Error('[' + tag + '] ' + table + ' 列集合 [' + names.join(',') + '] != 期望 [' + cols.join(',') + ']');
  }
  return names;
}

/**
 * `ALTER TABLE ... ADD COLUMN detail_json` 之后应有的列数：相对**当时真实列数** +1。
 * 幂等跳过（`skipped=true`，该列本来就有）时列数**不变**。
 * @param {number} before 执行前的真实列数（不是 12）
 * @param {{skipped?: boolean}} [opts]
 */
export function expectedAfterAdd(before, { skipped = false } = {}) {
  return skipped ? before : before + 1;
}

/**
 * `ALTER TABLE ... DROP COLUMN detail_json` 之后应有的列数：相对**当时真实列数** −1。
 * @param {number} before 执行前的真实列数（不是 13）
 */
export function expectedAfterDrop(before) {
  return before - 1;
}

/**
 * 「复位到无 detail_json 的基线」之后应有的列数：复位只 DROP 一列
 * ⇒ `复位前真实列数 −（存在 detail_json ? 1 : 0）`。**不是 12**（活库真实列数已 16）。
 * @param {number} before 复位前的真实列数
 * @param {boolean} hasDetailJson 复位前是否已有 detail_json
 */
export function expectedAfterReset(before, hasDetailJson) {
  return hasDetailJson ? expectedAfterDrop(before) : before;
}

let _snapshot = null;

/** 12 列口径指纹：逐行 JSON.stringify、无分隔符、键序 = COLS12、ORDER BY goods_id */
export function fingerprintOf(rows) {
  const hash = crypto.createHash('sha256');
  for (const r of rows) hash.update(JSON.stringify(r));
  return hash.digest('hex');
}

/**
 * 读迁移前真快照（模块级缓存）。缺文件 / 行数 / 指纹不符一律**显式抛错**（不静默跳过）。
 *
 * 为什么先把三件套拷到 tmpdir 再打开（而不是就地 readonly 打开）：
 *   快照库是 WAL 模式。即便用 `readonly: true` 打开，SQLite 仍需要/会重建共享内存索引文件
 *   `temu.db-shm` —— 那会**改动 `data/.backups/pre-migrate/` 目录**（本步硬约束：不得动）。
 *   故一律先拷 `temu.db{,-wal,-shm}` 到 `fs.mkdtempSync` 出来的临时目录，在**副本**上读，
 *   读完即删；快照三件套的字节与 mtime 均保持原样。
 * @returns {{rows: object[], ids: string[], fingerprint: string, path: string}}
 */
export function snapshotInfo() {
  if (_snapshot) return _snapshot;
  if (!fs.existsSync(SNAPSHOT_DB)) {
    throw new Error('[snapshot] 迁移前真快照缺失：' + SNAPSHOT_DB + '（该判据不得跳过，也不得用当前库自证）');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'premig-snap-'));
  for (const suf of ['', '-wal', '-shm']) {
    const s = SNAPSHOT_DB + suf;
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(dir, 'temu.db' + suf));
  }
  const h = new Database(path.join(dir, 'temu.db'));
  try {
    const rows = h.prepare('SELECT ' + COLS12.join(',') + ' FROM collected_goods ORDER BY goods_id').all();
    const fp = fingerprintOf(rows);
    if (rows.length !== SNAPSHOT_ROWS) {
      throw new Error('[snapshot] 快照行数 ' + rows.length + ' != ' + SNAPSHOT_ROWS + '（快照本身应是迁移前那一刻的 138 行）');
    }
    if (fp !== EXPECTED_FP) {
      throw new Error('[snapshot] 快照 12 列指纹 ' + fp + ' != ' + EXPECTED_FP);
    }
    _snapshot = { rows, ids: rows.map((r) => String(r.goods_id)), fingerprint: fp, path: SNAPSHOT_DB };
    return _snapshot;
  } finally {
    try { h.close(); } catch { /* 已关或不可关都不影响结论 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时副本清不掉不影响结论 */ }
  }
}

/**
 * 在任意 handle（迁移前/后副本、当前库）上复算「快照那 138 行」的不变量。
 *
 * @param {import('better-sqlite3').Database} h  含 `collected_goods` 的 handle（只读使用）
 * @returns {{snapshotRows:number, snapshotFingerprint:string, currentRows:number, subsetRows:number,
 *            subsetFingerprint:string, missing:string[], fieldDiffs:Array, diffCount:number, added:number}}
 */
export function verifyPreservedRows(h) {
  const snap = snapshotInfo();
  const placeholders = snap.ids.map(() => '?').join(',');
  const got = h.prepare('SELECT ' + COLS12.join(',') + ' FROM collected_goods WHERE goods_id IN (' + placeholders + ') ORDER BY goods_id').all(...snap.ids);
  const gotById = new Map(got.map((r) => [String(r.goods_id), r]));

  const missing = [];
  const fieldDiffs = [];
  for (const srow of snap.rows) {
    const crow = gotById.get(String(srow.goods_id));
    if (!crow) { missing.push(srow.goods_id); continue; }
    for (const c of COLS12) {
      if (JSON.stringify(srow[c]) !== JSON.stringify(crow[c])) {
        fieldDiffs.push({ goods_id: String(srow.goods_id), col: c, snapshot: srow[c], current: crow[c] });
      }
    }
  }
  const currentRows = h.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
  return {
    snapshotRows: snap.rows.length,
    snapshotFingerprint: snap.fingerprint,
    currentRows,
    subsetRows: got.length,
    subsetFingerprint: fingerprintOf(got),
    missing,
    fieldDiffs,
    diffCount: fieldDiffs.length,
    added: currentRows - snap.rows.length,
  };
}

/**
 * `verifyPreservedRows` + 硬断言（任一违反即抛；新增行永不违反）。
 * @param {import('better-sqlite3').Database} h
 * @param {{tag?: string}} [opts]
 */
export function assertPreservedRows(h, { tag = 'snapshot' } = {}) {
  const r = verifyPreservedRows(h);
  if (r.missing.length) {
    throw new Error('[' + tag + '] 迁移前快照有 ' + r.missing.length + ' 行在当前库缺失（不得丢行）：' + r.missing.slice(0, 5).join(','));
  }
  if (r.diffCount) {
    throw new Error('[' + tag + '] 迁移前快照的行有 ' + r.diffCount + ' 处字段变化（不得改写）：' + JSON.stringify(r.fieldDiffs.slice(0, 3)));
  }
  if (r.subsetFingerprint !== EXPECTED_FP) {
    throw new Error('[' + tag + '] 快照 138 行子集 12 列指纹 ' + r.subsetFingerprint + ' != ' + EXPECTED_FP);
  }
  if (r.currentRows < r.snapshotRows) {
    throw new Error('[' + tag + '] 当前行数 ' + r.currentRows + ' < 快照行数 ' + r.snapshotRows + '（COUNT(*) 只增不减）');
  }
  return r;
}

/** 一行可打印的不变量摘要（写进各脚本 stdout，便于独立复核） */
export function summarizePreservedRows(r) {
  return 'snapshot=' + r.snapshotRows + '行 current=' + r.currentRows + '行 新增=' + r.added
    + ' 缺失=' + r.missing.length + ' 字段差=' + r.diffCount
    + ' 子集12列指纹=' + r.subsetFingerprint.slice(0, 12) + '…';
}

/** 为什么总数不能写死的统一说明（各脚本断言旁引用同一份措辞，避免漂移） */
export const WHY_NOT_FIXED_TOTAL =
  '为何总数不能写死：138 只是「迁移前那一刻」的快照行数；采集库会持续增长（搬运 + 实机采集，实测已 312 行），'
  + '故真正的不变量是「快照的 138 行在当前库逐行 12 列逐字节不变（缺失=0、字段差=0）+ COUNT(*) 只增不减」，新增行总是允许。';

/** 为什么**列数**不能写死的统一说明（同上一次行数写死是同一类 bug 的第二次发作；各脚本断言旁引用同一份措辞） */
export const WHY_NOT_FIXED_COLUMNS =
  '为何列数不能写死：collected_goods 是活库表，已从 12 列合法扩展到 16 列（+ detail_json / ref_template_id / group_id / infringement_status），'
  + '以后还会继续加列；故真正的不变量是「基线 12 列（BASE_COLUMNS）必须全部存在」+「detail_json 的 ADD/DROP 相对当时真实列数 ±1」'
  + '+「其他额外列一律容忍、总数不作判据」，而不是「列数 = 12/13」。';
