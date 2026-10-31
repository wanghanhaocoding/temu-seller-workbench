#!/usr/bin/env node
/**
 * 采集箱数据源扩展（T1 库层）验收脚本 —— 6 个断言组
 *
 * **刻意命名为 `check-*.mjs`**：`scripts/verify-all.mjs` 自发现 `/^verify-.*\.mjs$/`，
 * `check-` 前缀**不匹配**该正则 ⇒ 本脚本不改变 `npm test` 的分母、也不进 `REQUIRED_MANIFEST`
 * （与 `scripts/check-collect-detail.mjs` 同一命名口径）。
 *
 * 验证对象（`server/db.mjs` 的 T1 迁移/回填/读写出口）：
 *   ① migration-idempotent     迁移幂等：13 列 + 无 collect_groups 的复位副本上跑两次，
 *                              首次 added=[3 列]+createdTable=true，二次 skipped=true；两次后
 *                              schema（逐列 cid/name/type/notnull/pk + collect_groups DDL 文本）逐字节相同，
 *                              且 12 列指纹与行数不变；迁移产物 schema === 真库现态 schema
 *   ② preserved-12-cols       真库 312 行既有 12 列逐字节未变：
 *                              (a) 迁移前真快照 `data/.backups/pre-migrate/temu.db` 子集比对（共用不变量实现）；
 *                              (b) 与本轮（T1）开跑前实测快照比对（行数 + goods_id 集合 sha256 + 12 列 sha256 + 列数）
 *   ③ backfill-matches-detail 回填行数 === `detail_json` 里确有侵权状态的行数（**本地独立解析**，不复用 db.mjs 的归一函数）；
 *                              列值逐行等于本地归一值、且 SQLite 类型全为 integer；空列副本首次回填行数 === 期望、二次 === 0
 *   ④ schema-shape            新列存在且为可空 / 无 DEFAULT / 类型正确；`collect_groups` 形状（AUTOINCREMENT + name UNIQUE）；
 *                              两表 0 外键、0 触发器、0 视图；`collected_goods` 索引数仍为 5（不新增索引）
 *   ⑤ groups-crud-and-bind    分组 list/create/rename/delete（重名/非法名/悬空 id 均显式 throw）、
 *                              行级绑定 ref_template_id / mall_id / infringement_status、
 *                              批量设置分组与读出口；并断言这些写**不碰既有 12 列**（唯一例外：显式 mall_id 绑定只动目标行）
 *   ⑥ real-db-guard           真库直读（readonly）：16 列 / collect_groups 存在 / 已回填 > 0；
 *                              真库三件套 sha256 前后一致（本脚本只写 mkdtemp 副本）
 *
 * 「本轮开跑前基线」怎么来的（可复算；在 `server/db.mjs` 迁移前实测一次并固化为常量）：
 *   node -e "const c=require('crypto'),D=require('better-sqlite3');const db=new D('data/temu.db',{readonly:true});
 *     const C=['goods_id','title','en_title','image','price','sales','mall_id','url','tags','keyword','first_seen','last_seen'];
 *     const r=db.prepare('SELECT '+C.join(',')+' FROM collected_goods ORDER BY goods_id').all();
 *     const h=c.createHash('sha256');for(const x of r)h.update(JSON.stringify(x));
 *     const i=c.createHash('sha256');for(const x of r)i.update(String(x.goods_id)+'\n');
 *     console.log(r.length, h.digest('hex'), i.digest('hex'), db.prepare(\"SELECT COUNT(*) n FROM pragma_table_info('collected_goods')\").get().n)"
 *   → `312 218cc568…e641 20ae6fdc…2544 13`（= 下面的 PRE_RUN_* 常量）
 * 采集库是**活库**（可能持续新增行）：`idsHash` 一变即说明行集合变了，此时只降级「全表指纹」这一条硬断言并打印原因，
 *   快照子集不变量（②a）与其它断言照旧硬判 —— 与 `scripts/lib/pre-migrate-snapshot.mjs` 的「新增行总是允许」同口径。
 *
 * 零写真库：真库只以 `readonly: true` 打开（online backup 取一致副本），一切写入都落在 `fs.mkdtempSync` 副本上。
 * 退出方式：`process.exitCode = 0|1`（不用 `process.exit()`，避免 stdout 走管道时末行被截断）。
 * 全绿末行：`OK collect-box-schema 6/6`；任一失败打印 `❌ <组名> <原因>`。
 *
 * 运行：node scripts/check-collect-box-schema.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  COLS12 as COLS, SNAPSHOT_ROWS, EXPECTED_FP,
  assertPreservedRows, summarizePreservedRows,
} from './lib/pre-migrate-snapshot.mjs';

// ── 第 1 行可执行语句：先把采集库隔离到 tmpdir，再动态 import 任何会打开 db 的模块 ──
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), 'check-collect-box-schema-' + process.pid + '.db');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQ = createRequire(path.join(ROOT, 'package.json'));
const Database = REQ('better-sqlite3');
/** 真库（只读打开；本脚本永不写它） */
const SRC_DB = path.join(ROOT, 'data', 'temu.db');

/** T1 新增的 3 个可空列（顺序 = server/db.mjs 的 ALTER 顺序 = 建表文本追加顺序） */
const EXT_COLUMNS = [
  { name: 'ref_template_id', type: 'TEXT' },
  { name: 'group_id', type: 'INTEGER' },
  { name: 'infringement_status', type: 'INTEGER' },
];
/** `collect_groups` 的形状（notnull/pk 取自 pragma_table_info） */
const GROUPS_COLUMNS = [
  { name: 'id', type: 'INTEGER', notnull: 0, pk: 1 },
  { name: 'name', type: 'TEXT', notnull: 1, pk: 0 },
  { name: 'create_time', type: 'TEXT', notnull: 1, pk: 0 },
  { name: 'update_time', type: 'TEXT', notnull: 1, pk: 0 },
];
/** 迁移前后 `collected_goods` 的索引集合（必须一字不变：新列不建索引） */
const BASE_INDEXES = ['idx_keyword', 'idx_mall', 'idx_price', 'idx_sales', 'sqlite_autoindex_collected_goods_1'];

/** 本轮（T1）开跑前的真库基线（实测；复算命令见文件头） */
const PRE_RUN_ROWS = 312;
const PRE_RUN_COLS = 13;
const PRE_RUN_INDEXES = 5;
const PRE_RUN_IDS_SHA256 = '20ae6fdc2f3ce018753a7bd530ebbe0ec0bb2d37e868a4cc53811bc2d77c2544';
const PRE_RUN_FP12 = '218cc56844aa477c7420e392ea1cda3836d1c7ccba835501dc21df3ac115e641';

const tmpDirs = [];
const cleanup = () => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
  for (const suf of ['', '-wal', '-shm']) {
    try { fs.rmSync(process.env.TEMU_DB_PATH + suf, { force: true }); } catch { /* 占用/不存在都不影响结论 */ }
  }
};
process.on('exit', cleanup);

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const count = (h) => h.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
// 注：pragma_table_info 的第 4 列名就是 `notnull`（SQL 关键字），必须引号包裹 + 用非关键字的列别名回读
const colInfo = (h, table = 'collected_goods') => h
  .prepare(`SELECT cid, name, type, "notnull" AS nn, dflt_value, pk FROM pragma_table_info('${table}')`)
  .all().map((r) => ({ cid: r.cid, name: r.name, type: r.type, notnull: r.nn, dflt_value: r.dflt_value, pk: r.pk }));
const tableExists = (h, name) => h
  .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name).n === 1;
const tableSql = (h, name) => (h.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name) ?? {}).sql ?? null;
const indexNames = (h, table) => h
  .prepare(`SELECT name FROM pragma_index_list('${table}')`).all().map((r) => r.name).sort();
const fkCount = (h, table) => h.prepare(`SELECT COUNT(*) AS n FROM pragma_foreign_key_list('${table}')`).get().n;
const objectCount = (h, type) => h.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type = ?').get(type).n;
const rows12 = (h) => h.prepare('SELECT ' + COLS.join(',') + ' FROM collected_goods ORDER BY goods_id').all();
const fpOf = (rows) => {
  const hash = crypto.createHash('sha256');
  for (const r of rows) hash.update(JSON.stringify(r));
  return hash.digest('hex');
};
const idsSha = (ids) => {
  const hash = crypto.createHash('sha256');
  for (const i of ids) hash.update(i + '\n');
  return hash.digest('hex');
};
/** 逐行逐列比对 12 列（返回 [{goods_id,col,before,after}]；字段级 JSON 全等） */
function diff12(beforeById, afterRows) {
  const out = [];
  const afterById = new Map(afterRows.map((r) => [String(r.goods_id), r]));
  for (const [id, b] of beforeById) {
    const a = afterById.get(id);
    if (!a) { out.push({ goods_id: id, col: '<row>', before: 'present', after: 'missing' }); continue; }
    for (const c of COLS) {
      if (JSON.stringify(b[c]) !== JSON.stringify(a[c])) out.push({ goods_id: id, col: c, before: b[c], after: a[c] });
    }
  }
  return out;
}

/**
 * 本地独立实现：从 detail_json 文本解析侵权状态（**刻意不复用** server/db.mjs 的归一函数，避免自证）。
 * 规则（与 T1 规格同源）：`infringementStatus` 优先，否则 `raw.infringement_status`；
 * 值必须是有限数字或十进制整数字符串，否则视为非法（不落库）。
 */
function localInfringement(detailText) {
  let o = null;
  try { o = JSON.parse(detailText); } catch { return { parseError: true, path: null, value: null, bothPaths: false }; }
  if (o == null || typeof o !== 'object') return { parseError: false, path: null, value: null, bothPaths: false };
  const hasTop = o.infringementStatus !== undefined;
  const hasRaw = o.raw != null && typeof o.raw === 'object' && o.raw.infringement_status !== undefined;
  let value = null;
  let p = null;
  if (hasTop) p = 'infringementStatus';
  else if (hasRaw) p = 'raw.infringement_status';
  if (p) {
    const v = p === 'infringementStatus' ? o.infringementStatus : o.raw.infringement_status;
    if (typeof v === 'number' && Number.isFinite(v)) value = Math.trunc(v);
    else if (typeof v === 'string' && /^[+-]?\d+$/.test(v.trim())) value = Number(v.trim());
  }
  return { parseError: false, path: p, value, bothPaths: hasTop && hasRaw };
}

/** 生成临时目录（供副本落盘）+ 登记清理 */
function mkTmp(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbx-' + tag + '-'));
  tmpDirs.push(dir);
  return dir;
}

/** 真库 online backup → 一致副本（源库只读打开；WAL 内容一并落到目标库，无需 -wal/-shm 三件套） */
async function backupCopy(tag) {
  const dest = path.join(mkTmp(tag), 'temu.db');
  const src = new Database(SRC_DB, { readonly: true, fileMustExist: true });
  try {
    src.pragma('busy_timeout = 8000');
    await src.backup(dest);
  } finally {
    src.close();
  }
  return dest;
}

/** 从真库副本再拷一份并复位到迁移前基线（13 列，无 collect_groups）—— 供「首次迁移」分支真跑到 */
function makeResetCopy(srcCopyPath) {
  const dest = path.join(mkTmp('reset'), 'temu.db');
  fs.copyFileSync(srcCopyPath, dest);
  const h = new Database(dest);
  try {
    h.pragma('busy_timeout = 8000');
    for (const c of [...EXT_COLUMNS].reverse()) h.exec('ALTER TABLE collected_goods DROP COLUMN ' + c.name);
    h.exec('DROP TABLE collect_groups');
  } finally {
    h.close();
  }
  return dest;
}

/** 真库三件套 sha256（只读；证明本脚本没写真库） */
function srcHashes() {
  const out = {};
  for (const suf of ['', '-wal', '-shm']) {
    const p = SRC_DB + suf;
    if (fs.existsSync(p)) out['temu.db' + suf] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return out;
}

// ── 组 ①：迁移幂等 ─────────────────────────────────────────
function groupMigrationIdempotent(resetPath, srcCopyPath, dbmod) {
  const h = new Database(resetPath);
  try {
    const n0 = count(h);
    expect(colInfo(h).length === PRE_RUN_COLS, '复位副本列数 ' + colInfo(h).length + ' != ' + PRE_RUN_COLS);
    expect(!tableExists(h, 'collect_groups'), '复位副本不该有 collect_groups');
    const info0 = colInfo(h).map((c) => c.name + ':' + c.type);
    const fp0 = fpOf(rows12(h));

    const r1 = dbmod.ensureCollectBoxSchema(h);
    expect(r1.skipped === false, '首次迁移 skipped 应为 false：' + JSON.stringify(r1));
    expect(r1.addedColumns.join(',') === EXT_COLUMNS.map((c) => c.name).join(','),
      '首次迁移 addedColumns=' + r1.addedColumns.join(',') + ' 期望 ' + EXT_COLUMNS.map((c) => c.name).join(','));
    expect(r1.createdTable === true, '首次迁移 createdTable 应为 true：' + JSON.stringify(r1));
    expect(r1.before === n0 && r1.after === n0, '首次迁移 before/after 应为 ' + n0 + '：' + JSON.stringify(r1));

    const info1 = colInfo(h).map((c) => c.name + ':' + c.type + ':notnull=' + c.notnull + ':pk=' + c.pk);
    const gsql1 = tableSql(h, 'collect_groups');

    const r2 = dbmod.ensureCollectBoxSchema(h);
    expect(r2.skipped === true && r2.addedColumns.length === 0 && r2.createdTable === false,
      '二次迁移应整体跳过：' + JSON.stringify(r2));
    const info2 = colInfo(h).map((c) => c.name + ':' + c.type + ':notnull=' + c.notnull + ':pk=' + c.pk);
    const gsql2 = tableSql(h, 'collect_groups');
    expect(JSON.stringify(info1) === JSON.stringify(info2), '二次迁移后 collected_goods 列定义不一致');
    expect(gsql1 === gsql2, '二次迁移后 collect_groups DDL 文本不一致');

    // 「跑两次结果一致」的独立复算：另一份复位副本同样跑一次，schema 必须逐字节相同
    const fp1 = fpOf(rows12(h));
    expect(fp1 === fp0, '迁移改变了 12 列指纹：' + fp0 + ' -> ' + fp1);
    expect(count(h) === n0, '迁移改变了行数：' + n0 + ' -> ' + count(h));
    expect(JSON.stringify(info0) === JSON.stringify(info1.slice(0, PRE_RUN_COLS).map((x) => x.split(':').slice(0, 2).join(':'))),
      '迁移改动了既有 13 列的 cid/name/type 顺序：' + info1.join(','));

    // 迁移产物 schema === 真库现态 schema（证明真库处于「同一份 DDL 跑过一次」的状态）
    const h2 = new Database(srcCopyPath);
    try {
      const infoReal = colInfo(h2).map((c) => c.name + ':' + c.type + ':notnull=' + c.notnull + ':pk=' + c.pk);
      expect(JSON.stringify(info1) === JSON.stringify(infoReal), '复位副本迁移产物与真库现态列定义不一致');
      expect(gsql1 === tableSql(h2, 'collect_groups'), '复位副本迁移产物与真库 collect_groups DDL 不一致');
    } finally { h2.close(); }

    console.log('   [migration-idempotent] 复位副本 ' + PRE_RUN_COLS + ' 列 -> ' + colInfo(h).length + ' 列 + collect_groups；'
      + '首次 added=[' + r1.addedColumns.join(',') + ']/createdTable=true，二次 skipped=true；12 列指纹不变 ' + fp1.slice(0, 12) + '…');
  } finally { h.close(); }
}

// ── 组 ②：既有 12 列逐字节未变 ─────────────────────────────
function groupPreserved12(srcCopyPath) {
  const h = new Database(srcCopyPath);
  try {
    const g = assertPreservedRows(h, { tag: 'cbx 真库副本' });
    expect(g.missing.length === 0 && g.fieldDiffs.length === 0, '快照 138 行出现缺失/字段差');
    expect(g.subsetFingerprint === EXPECTED_FP,
      '快照子集 12 列指纹 ' + g.subsetFingerprint + ' != DoD 常量 ' + EXPECTED_FP);
    console.log('   [preserved-12-cols] (a) ' + summarizePreservedRows(g));

    const rows = rows12(h);
    const ids = rows.map((r) => String(r.goods_id));
    const idsH = idsSha(ids);
    const fp = fpOf(rows);
    if (idsH === PRE_RUN_IDS_SHA256) {
      expect(rows.length === PRE_RUN_ROWS, '行数 ' + rows.length + ' != 本轮开跑前基线 ' + PRE_RUN_ROWS);
      expect(fp === PRE_RUN_FP12, '12 列全表指纹 ' + fp + ' != 本轮开跑前基线 ' + PRE_RUN_FP12);
      console.log('   [preserved-12-cols] (b) 本轮开跑前基线 rows=' + PRE_RUN_ROWS + ' / idsSha256=' + idsH.slice(0, 12)
        + '… / fp12=' + fp.slice(0, 12) + '… 逐字节相等（diff=0）');
    } else {
      console.log('   [preserved-12-cols] (b) ⚠ 采集库行集合已变（idsSha256=' + idsH.slice(0, 12) + '… ≠ 开跑前 '
        + PRE_RUN_IDS_SHA256.slice(0, 12) + '…）：跳过「全表指纹」硬断言，快照子集不变量 (a) 仍硬判');
    }
  } finally { h.close(); }
}

// ── 组 ③：回填行数 === detail_json 里确有侵权状态的行数 ────
function groupBackfill(srcCopyPath, resetPath, dbmod) {
  const h = new Database(srcCopyPath);
  let expected = 0;
  let bothPaths = 0;
  const paths = new Set();
  const invalid = [];
  const unparsable = [];
  const perRow = new Map();
  try {
    for (const r of h.prepare('SELECT goods_id, detail_json FROM collected_goods').all()) {
      if (r.detail_json == null) continue;
      const got = localInfringement(r.detail_json);
      if (got.parseError) { unparsable.push(String(r.goods_id)); continue; }
      if (got.value == null) { if (got.path) invalid.push(String(r.goods_id)); continue; }
      expected++;
      paths.add(got.path);
      if (got.bothPaths) bothPaths++;
      perRow.set(String(r.goods_id), got.value);
    }

    const actual = h.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE infringement_status IS NOT NULL').get().n;
    expect(actual === expected,
      '回填行数 ' + actual + ' != detail_json 里确有侵权状态的行数 ' + expected + '（本地独立解析）');
    expect(expected > 0, 'detail_json 里没有任何可回填的侵权状态（期望 >0）');
    const typeBad = h.prepare("SELECT COUNT(*) AS n FROM collected_goods WHERE infringement_status IS NOT NULL AND typeof(infringement_status) != 'integer'").get().n;
    expect(typeBad === 0, '有 ' + typeBad + ' 行 infringement_status 的 SQLite 类型不是 integer');

    let mismatch = 0;
    let firstMismatch = null;
    for (const [id, want] of perRow) {
      const got = h.prepare('SELECT infringement_status AS v FROM collected_goods WHERE goods_id = ?').get(id).v;
      if (got !== want) { mismatch++; if (!firstMismatch) firstMismatch = { id, want, got }; }
    }
    expect(mismatch === 0, '逐行比对不符 ' + mismatch + ' 行，例如 ' + JSON.stringify(firstMismatch));

    // 空列副本（组① 刚迁移完，列全为 NULL）上真跑回填：首次 === 期望，二次 === 0
    const h2 = new Database(resetPath);
    let b1;
    let b2;
    try {
      const nullBefore = h2.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE infringement_status IS NULL').get().n;
      expect(nullBefore === count(h2), '迁移后的副本 infringement_status 应全为 NULL（实为 ' + nullBefore + '/' + count(h2) + '）');
      b1 = dbmod.backfillInfringementStatus(h2);
      expect(b1.updated === expected, '首次回填 updated=' + b1.updated + ' != 期望 ' + expected);
      expect(b1.withValue === expected && b1.alreadySet === 0, '首次回填计数异常：' + JSON.stringify(b1));
      b2 = dbmod.backfillInfringementStatus(h2);
      expect(b2.updated === 0 && b2.alreadySet === expected, '二次回填应 0 行：' + JSON.stringify(b2));
      const after = h2.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE infringement_status IS NOT NULL').get().n;
      expect(after === expected, '副本回填后行数 ' + after + ' != ' + expected);
    } finally { h2.close(); }

    console.log('   [backfill-matches-detail] 期望（本地独立解析）=' + expected + '，真库实测=' + actual
      + '；路径=' + [...paths].join('+') + '，两路径同时存在=' + bothPaths
      + (invalid.length ? '，非法值=' + invalid.length : '') + (unparsable.length ? '，不可解析=' + unparsable.length : ''));
    console.log('   [backfill-matches-detail] 空列副本首次回填 updated=' + b1.updated + ' / 二次 updated=' + b2.updated
      + '（幂等）；逐行比对 mismatch=0、SQLite 类型全为 integer');
  } finally { h.close(); }
}

// ── 组 ④：新列/新表形状 ────────────────────────────────────
function groupSchemaShape(srcCopyPath) {
  const h = new Database(srcCopyPath);
  try {
    const info = colInfo(h);
    const names = info.map((c) => c.name);
    const want = [...COLS, 'detail_json', ...EXT_COLUMNS.map((c) => c.name)];
    expect(JSON.stringify(names) === JSON.stringify(want), 'columns ' + names.join(',') + ' != ' + want.join(','));
    for (const c of EXT_COLUMNS) {
      const got = info.find((x) => x.name === c.name);
      expect(!!got, '缺列 ' + c.name);
      expect(got.type === c.type, c.name + ' 类型 ' + got.type + ' != ' + c.type);
      expect(got.notnull === 0, c.name + ' 必须可空（notnull=' + got.notnull + '）');
      expect(got.dflt_value === null, c.name + ' 不应有 DEFAULT（' + JSON.stringify(got.dflt_value) + '）');
      expect(got.pk === 0, c.name + ' 不应是主键');
    }

    expect(tableExists(h, 'collect_groups'), '缺 collect_groups 表');
    const ginfo = colInfo(h, 'collect_groups');
    expect(JSON.stringify(ginfo.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, pk: c.pk })))
      === JSON.stringify(GROUPS_COLUMNS), 'collect_groups 列形状不符：' + JSON.stringify(ginfo));
    const gsql = tableSql(h, 'collect_groups');
    expect(/AUTOINCREMENT/.test(gsql), "collect_groups 缺 AUTOINCREMENT：" + gsql);
    expect(/name\s+TEXT\s+NOT NULL UNIQUE/.test(gsql), 'collect_groups.name 未声明 NOT NULL UNIQUE：' + gsql);
    expect(indexNames(h, 'collect_groups').length === 1, 'collect_groups 索引数应为 1（UNIQUE 隐式索引），实为 '
      + indexNames(h, 'collect_groups').join(','));
    const gidxUnique = h.prepare("SELECT COUNT(*) AS n FROM pragma_index_list('collect_groups') WHERE \"unique\" = 1").get().n;
    expect(gidxUnique === 1, 'collect_groups 缺 UNIQUE 索引');

    expect(fkCount(h, 'collect_groups') === 0, 'collect_groups 不应有外键');
    expect(fkCount(h, 'collected_goods') === 0, 'collected_goods 不应有外键');
    expect(objectCount(h, 'trigger') === 0, '不应有触发器（实为 ' + objectCount(h, 'trigger') + '）');
    expect(objectCount(h, 'view') === 0, '不应有视图（实为 ' + objectCount(h, 'view') + '）');
    expect(JSON.stringify(indexNames(h, 'collected_goods')) === JSON.stringify(BASE_INDEXES),
      'collected_goods 索引集合变了：' + indexNames(h, 'collected_goods').join(','));
    expect(count(h) >= SNAPSHOT_ROWS, '行数 ' + count(h) + ' < 迁移前快照 ' + SNAPSHOT_ROWS);
    expect(colInfo(h).length === PRE_RUN_COLS + EXT_COLUMNS.length, '列数 ' + colInfo(h).length);

    console.log('   [schema-shape] collected_goods ' + colInfo(h).length + ' 列（含 detail_json + 3 新列，全部可空/无 DEFAULT）；'
      + 'collect_groups ' + ginfo.length + ' 列 / 1 条 UNIQUE 隐式索引 / 0 外键；两表 0 触发器 0 视图；索引仍为 ' + PRE_RUN_INDEXES + ' 条');
  } finally { h.close(); }
}

// ── 组 ⑤：分组 CRUD + 行级绑定（且不碰既有 12 列）─────────
function groupCrudAndBind(resetPath, dbmod) {
  const h = new Database(resetPath);
  try {
    const baseRows = rows12(h);
    const baseById = new Map(baseRows.map((r) => [String(r.goods_id), r]));
    expect(baseRows.length >= 3, '副本行数 ' + baseRows.length + ' < 3，无法做行级绑定断言');
    const ids = baseRows.slice(0, 3).map((r) => String(r.goods_id));

    const g1 = dbmod.createCollectGroup('  分组A  ', h);
    expect(g1.name === '分组A', '分组名未去首尾空白：' + JSON.stringify(g1.name));
    expect(Number.isInteger(g1.id) && g1.id > 0, '分组 id 非正整数：' + JSON.stringify(g1.id));
    const g2 = dbmod.createCollectGroup('分组B', h);
    expect(g2.id !== g1.id, '两次创建拿到同一 id');

    const dup = (() => { try { dbmod.createCollectGroup('分组A', h); return null; } catch (e) { return e; } })();
    expect(dup && dup.code === 'GROUP_NAME_TAKEN', '重名未抛 GROUP_NAME_TAKEN：' + (dup && dup.message));
    for (const bad of ['', '   ', null, undefined, 123, {}]) {
      const err = (() => { try { dbmod.createCollectGroup(bad, h); return null; } catch (e) { return e; } })();
      expect(!!err, '非法分组名未抛错：' + JSON.stringify(bad));
    }
    const longErr = (() => { try { dbmod.createCollectGroup('x'.repeat(65), h); return null; } catch (e) { return e; } })();
    expect(!!longErr, '超长分组名未抛错');

    const list0 = dbmod.listCollectGroups(h);
    expect(list0.length === 2, '分组数 ' + list0.length + ' != 2');
    expect(list0[0].id === g1.id && list0[1].id === g2.id, '分组未按 id 升序');
    expect(list0.every((x) => x.name && x.createTime && x.updateTime && x.goodsCount === 0), '分组行形状不符：' + JSON.stringify(list0));

    const a1 = dbmod.assignGoodsGroup(ids, g1.id, h);
    expect(a1.updated === ids.length && a1.groupId === g1.id, '批量设置分组失败：' + JSON.stringify(a1));
    expect(dbmod.listCollectGroups(h).find((x) => x.id === g1.id).goodsCount === ids.length, 'goodsCount 未随绑定更新');
    const dangling = (() => { try { dbmod.assignGoodsGroup(ids, 99999, h); return null; } catch (e) { return e; } })();
    expect(!!dangling, '悬空 group_id 未被拒绝');
    const a2 = dbmod.assignGoodsGroup(ids, null, h);
    expect(a2.updated === ids.length && a2.groupId === null, '解绑失败：' + JSON.stringify(a2));
    expect(dbmod.listCollectGroups(h).find((x) => x.id === g1.id).goodsCount === 0, '解绑后 goodsCount 应回 0');
    dbmod.assignGoodsGroup(ids, g1.id, h);

    const rn = dbmod.renameCollectGroup(g2.id, '分组B2', h);
    expect(rn.updated === 1 && rn.group.name === '分组B2', '改名失败：' + JSON.stringify(rn));
    const rdup = (() => { try { dbmod.renameCollectGroup(g2.id, '分组A', h); return null; } catch (e) { return e; } })();
    expect(rdup && rdup.code === 'GROUP_NAME_TAKEN', '改名撞名未抛 GROUP_NAME_TAKEN');
    expect(dbmod.renameCollectGroup(99999, '不存在', h).updated === 0, '不存在 id 的改名应返回 updated=0');
    const idErr = (() => { try { dbmod.renameCollectGroup('abc', 'x', h); return null; } catch (e) { return e; } })();
    expect(!!idErr, '非法分组 id 未抛错');

    const bt = dbmod.bindGoodsRefTemplate(ids[0], 'TPL-001', h);
    expect(bt.updated === 1 && bt.refTemplateId === 'TPL-001', '绑定模板失败：' + JSON.stringify(bt));
    expect(dbmod.bindGoodsRefTemplate(ids[0], '', h).refTemplateId === null, '空串未解绑模板');
    expect(dbmod.bindGoodsRefTemplate(ids[0], 'TPL-001', h).refTemplateId === 'TPL-001', '重复绑定失败');

    const si = dbmod.setGoodsInfringementStatus(ids[1], '2', h);
    expect(si.updated === 1 && si.infringementStatus === 2, '写侵权状态失败：' + JSON.stringify(si));
    expect(Number.isInteger(dbmod.setGoodsInfringementStatus(ids[1], 3, h).infringementStatus), '数字入参未归一');
    const badStatus = (() => { try { dbmod.setGoodsInfringementStatus(ids[1], '已侵权', h); return null; } catch (e) { return e; } })();
    expect(!!badStatus, '非法侵权状态未抛错（禁止静默写成 0）');

    const ext = dbmod.findCollectedExtByIds([...ids, 'no-such-id'], h);
    expect(ext.size === ids.length, '读出口返回 ' + ext.size + ' 行（不存在的 id 不应出现）');
    expect(ext.get(ids[0]).refTemplateId === 'TPL-001' && ext.get(ids[0]).groupId === g1.id, '读出口值不符：' + JSON.stringify(ext.get(ids[0])));
    expect(ext.get(ids[1]).infringementStatus === 3, '读出口侵权状态不符：' + JSON.stringify(ext.get(ids[1])));
    expect(dbmod.findCollectedExtByIds([], h).size === 0, '空数组应返回空 Map');

    const d0 = diff12(baseById, rows12(h));
    expect(d0.length === 0, '分组/模板/侵权写入改动了既有 12 列：' + JSON.stringify(d0.slice(0, 3)));

    const mallRes = dbmod.bindGoodsMall(ids[2], 'MALL-T1', h);
    expect(mallRes.updated === 1 && mallRes.mallId === 'MALL-T1', '绑定店铺失败：' + JSON.stringify(mallRes));
    const d1 = diff12(baseById, rows12(h));
    expect(d1.length === 1 && d1[0].col === 'mall_id' && d1[0].goods_id === ids[2],
      '行级店铺绑定影响了非目标列：' + JSON.stringify(d1.slice(0, 5)));
    dbmod.bindGoodsMall(ids[2], baseById.get(ids[2]).mall_id, h);
    expect(diff12(baseById, rows12(h)).length === 0, '恢复 mall_id 后仍有 12 列差异');

    const del = dbmod.deleteCollectGroup(g1.id, h);
    expect(del.deleted === 1 && del.unbound === ids.length, '删除分组失败：' + JSON.stringify(del));
    expect(dbmod.listCollectGroups(h).length === 1, '删除后分组数应为 1');
    expect(h.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE group_id IS NOT NULL').get().n === 0, '删除分组未解绑行');
    expect(diff12(baseById, rows12(h)).length === 0, '删除分组改动了 12 列');

    console.log('   [groups-crud-and-bind] list/create/rename/delete + 批量设置分组 + 行级绑定 模板/店铺/侵权 全部通过；'
      + '12 列 diff=0（唯一例外：显式 mall_id 绑定只动目标行，' + (d1.length) + ' 处）');
  } finally { h.close(); }
}

// ── 组 ⑥：真库直读 + 守卫 ─────────────────────────────────
function groupRealDbGuard(hashesBefore, dbmod) {
  const h = new Database(SRC_DB, { readonly: true, fileMustExist: true });
  let cols = 0;
  let filled = 0;
  try {
    cols = colInfo(h).length;
    expect(cols === PRE_RUN_COLS + EXT_COLUMNS.length, '真库列数 ' + cols + ' != ' + (PRE_RUN_COLS + EXT_COLUMNS.length));
    expect(tableExists(h, 'collect_groups'), '真库缺 collect_groups 表');
    for (const c of EXT_COLUMNS) {
      const n = h.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods') WHERE name = ?").get(c.name).n;
      expect(n === 1, '真库缺列 ' + c.name);
    }
    filled = h.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE infringement_status IS NOT NULL').get().n;
    expect(filled > 0, '真库 infringement_status 未回填（filled=0）');
    expect(JSON.stringify(indexNames(h, 'collected_goods')) === JSON.stringify(BASE_INDEXES),
      '真库 collected_goods 索引集合变了：' + indexNames(h, 'collected_goods').join(','));
  } finally { h.close(); }

  const hashesAfter = srcHashes();
  const unchanged = JSON.stringify(hashesBefore) === JSON.stringify(hashesAfter);
  if (unchanged) {
    console.log('[guard] data/temu.db{,-wal,-shm} sha256 unchanged=true（本脚本只以 readonly 打开真库、只写 mkdtemp 副本）');
  } else {
    console.log('⚠ 真库三件套 sha256 变化（before=' + JSON.stringify(hashesBefore) + ' / after=' + JSON.stringify(hashesAfter)
      + '）—— 本脚本以 readonly 打开、不可能写真库；可能是常驻 api-server 在写，非本脚本所为');
  }
  console.log('   [real-db-guard] 真库 cols=' + cols + ' / collect_groups=true / 已回填=' + filled + ' 行；'
    + 'DB_PATH 隔离=' + path.resolve(dbmod.DB_PATH));
}

// ── 入口 ───────────────────────────────────────────────────
async function main() {
  console.log('=== 采集箱数据源扩展（T1 库层）验收（6 个断言组）===');
  console.log('库隔离：TEMU_DB_PATH=' + process.env.TEMU_DB_PATH);
  console.log('真库（只读打开，永不被本脚本写入）：' + SRC_DB + '\n');

  const dbmod = await import('../server/db.mjs');
  const dbPath = path.resolve(dbmod.DB_PATH);
  expect(dbPath !== path.resolve(SRC_DB), 'data-guard 失败：模块单例 DB_PATH 指向 data/temu.db');
  expect(!dbPath.startsWith(path.resolve(ROOT, 'data') + path.sep), 'data-guard 失败：模块单例 DB_PATH 落在 data/ 下');
  expect(fs.existsSync(SRC_DB), '真库不存在：' + SRC_DB);

  const hashesBefore = srcHashes();
  const srcCopy = await backupCopy('src');
  const resetCopy = makeResetCopy(srcCopy);

  const groups = [
    ['migration-idempotent', () => groupMigrationIdempotent(resetCopy, srcCopy, dbmod)],
    ['preserved-12-cols', () => groupPreserved12(srcCopy)],
    ['backfill-matches-detail', () => groupBackfill(srcCopy, resetCopy, dbmod)],
    ['schema-shape', () => groupSchemaShape(srcCopy)],
    ['groups-crud-and-bind', () => groupCrudAndBind(resetCopy, dbmod)],
    ['real-db-guard', () => groupRealDbGuard(hashesBefore, dbmod)],
  ];

  let pass = 0;
  const fails = [];
  for (const [name, fn] of groups) {
    try {
      await fn();
      pass++;
      console.log('✅ ' + name);
    } catch (e) {
      fails.push(name);
      console.log('❌ ' + name + ' ' + (e && e.message ? e.message : String(e)));
    }
  }

  // 隔离库单例（import 期在 tmpdir 建的）也一并清理
  try { dbmod.db.close(); } catch { /* 已关或不可关都不影响结论 */ }

  if (fails.length === 0) {
    console.log('\nOK collect-box-schema ' + pass + '/6');
    process.exitCode = 0;
  } else {
    console.log('\nFAIL collect-box-schema ' + pass + '/6（失败：' + fails.join(',') + '）');
    process.exitCode = 1;
  }
}

await main();
