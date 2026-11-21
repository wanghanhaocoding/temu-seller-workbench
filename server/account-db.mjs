/**
 * 账号池 —— 持久层（期 1：数据层 + 界面；**不接管登录链路**）
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么独立一个模块
 *   与 server/proxy-db.mjs 同构：独立文件 + 独立 db 句柄 + 独立 env 覆盖。
 *   账号是「登录身份」维度，既不属于采集库（db.mjs 的 collected_goods 一族），
 *   也不属于商品库（product-db.mjs），塞进任何一边都会污染那边的口径与指纹断言。
 *
 * 数据模型
 *   `accounts`   一行 = 一个 Temu 登录账号。
 *     · id  —— **就是浏览器 profile 目录名**（`userData/<id>`），与竞品一致
 *              （截图里的 7009 / 9614 即 profile 号；本仓默认 profile 也正是 7009）。
 *              因为要能与既有目录对上，id 由调用方给或自动分配，**不是**自增列。
 *     · online —— 三态，存 INTEGER 但读出口给 `null | true | false`：
 *              null = **从未检测**，false = 检测了但不在线，true = 检测通过且在线。
 *              「没验过」与「验了不行」合并成一个 falsy 值，UI 就无法区分（同 proxy 的体检口径）。
 *   `account_mall` 账号 ↔ 店铺，多对多**但有主**：一个账号可绑多个店铺，
 *              而**一个店铺同一时刻只属于一个账号**（换绑即从旧账号移走）。
 *              店铺是平台资产，同时挂在两个登录身份下没有业务含义，只会让「用哪个 cookie 操作它」
 *              变得二义。这条排他性做在 bindMall 里，任何调用方都绕不过去。
 *
 * 期 1 边界（**必须显式**，不许假装）
 *   本模块只负责「账号这条记录」的增删改查与在线检测写回。
 *   它**不**存 cookie、**不**改 data/session.json、**不**接管 MALL_ID ——
 *   也就是说：建了账号不等于它能登录。多会话存储与运行时选择店铺是期 2，
 *   在那之前，在线检测对「非当前活跃账号」只能回 null + 明确原因（见 checkAccount 的注释）。
 * ══════════════════════════════════════════════════════════════════════════
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve('data');
// 与 db.mjs / proxy-db.mjs 同构：可用 TEMU_ACCOUNT_DB_PATH 覆盖（校验脚本指向临时库）
const DB_PATH = process.env.TEMU_ACCOUNT_DB_PATH
  ? path.resolve(process.env.TEMU_ACCOUNT_DB_PATH)
  : path.join(DATA_DIR, 'temu.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 8000');

/** 账号状态枚举（在线三态）。前端下拉与校验都从这里取，避免清单漂移 */
export const ACCOUNT_ONLINE_STATES = Object.freeze(['online', 'offline', 'unknown']);

const ACCOUNTS_DDL = `CREATE TABLE IF NOT EXISTS accounts (
  id               INTEGER PRIMARY KEY,
  account          TEXT NOT NULL,
  note             TEXT,
  enabled          INTEGER NOT NULL DEFAULT 1,
  auto_relogin     INTEGER NOT NULL DEFAULT 0,
  online           INTEGER,
  last_checked_at  TEXT,
  last_check_error TEXT,
  password         TEXT,
  global_cookie    TEXT,
  created_by       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
)`;

const ACCOUNT_MALL_DDL = `CREATE TABLE IF NOT EXISTS account_mall (
  account_id  INTEGER NOT NULL,
  mall_id     TEXT NOT NULL,
  mall_name   TEXT,
  bound_at    TEXT NOT NULL,
  PRIMARY KEY (account_id, mall_id)
)`;

/** 入参错误（路由映射 400） */
function invalidInput(msg) {
  const e = new Error(msg);
  e.code = 'INVALID_INPUT';
  return e;
}

/** 账号不存在（路由映射 404） */
function notFound(msg) {
  const e = new Error(msg);
  e.code = 'ACCOUNT_NOT_FOUND';
  return e;
}

/** id 已被占用（路由映射 409） */
function idTaken(msg) {
  const e = new Error(msg);
  e.code = 'ACCOUNT_ID_TAKEN';
  return e;
}

/**
 * 幂等迁移：建 `accounts` + `account_mall` 两张表。
 * 无外键、不建额外索引 —— 与 db.mjs / product-db.mjs / proxy-db.mjs 同一套轻量口径；
 * `account_mall` 的合法性由 bindMall 显式校验，不靠 DB 约束静默失败。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的库；副本验证用）
 * @returns {{createdAccounts:boolean, createdAccountMall:boolean}}
 */
export function migrateAccounts(handle = db) {
  const has = (name) => !!handle
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
    .get(name);

  const createdAccounts = !has('accounts');
  if (createdAccounts) {
    console.log('[write-manifest] CREATE TABLE IF NOT EXISTS accounts ( id INTEGER PRIMARY KEY, '
      + 'account TEXT NOT NULL, note TEXT, enabled INTEGER NOT NULL DEFAULT 1, '
      + 'auto_relogin INTEGER NOT NULL DEFAULT 0, online INTEGER, last_checked_at TEXT, '
      + 'last_check_error TEXT, password TEXT, global_cookie TEXT, created_by TEXT, '
      + 'created_at TEXT NOT NULL, updated_at TEXT NOT NULL ) '
      + '@ ' + DB_PATH + ' (新表 / 无外键 / 无触发器 / 不建显式索引)');
    handle.exec(ACCOUNTS_DDL);
  }

  const createdAccountMall = !has('account_mall');
  if (createdAccountMall) {
    console.log('[write-manifest] CREATE TABLE IF NOT EXISTS account_mall ( account_id INTEGER NOT NULL, '
      + 'mall_id TEXT NOT NULL, mall_name TEXT, bound_at TEXT NOT NULL, PRIMARY KEY (account_id, mall_id) ) '
      + '@ ' + DB_PATH + ' (新表 / 无外键 / 复合主键自带唯一索引 / 不建显式索引)');
    handle.exec(ACCOUNT_MALL_DDL);
  }

  ensureAccountColumns(handle);

  return { createdAccounts, createdAccountMall };
}

/**
 * 幂等补列（已有库升级用）。
 *
 * 为什么单独一段：`CREATE TABLE IF NOT EXISTS` 对已存在的表是 no-op —— 旧库不会自动获得新列。
 * 只做加法（ADD COLUMN），不重建、不删列、不动既有行。
 *
 * `password` / `global_cookie` 是「完整复刻竞品创建表单」所必需的字段，但它们是**凭据**：
 *   · 读出口（mapRow）**只给 hasPassword / hasCookie 布尔位**，原文一律不出库、不上前端；
 *   · 与 proxy.password 同一口径（同库、同 gitignore 覆盖范围）。
 */
const ACCOUNT_ADDED_COLUMNS = [
  { name: 'password', ddl: 'password TEXT' },
  { name: 'global_cookie', ddl: 'global_cookie TEXT' },
];

function ensureAccountColumns(handle = db) {
  const have = new Set(
    handle.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name),
  );
  for (const col of ACCOUNT_ADDED_COLUMNS) {
    if (have.has(col.name)) continue;
    console.log('[write-manifest] ALTER TABLE accounts ADD COLUMN ' + col.ddl + ' @ ' + DB_PATH
      + ' (加法式补列 / 不重建表 / 不动既有行)');
    handle.exec('ALTER TABLE accounts ADD COLUMN ' + col.ddl);
    const after = handle.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
    if (!after.includes(col.name)) throw new Error('[migrate] 校验失败：accounts.' + col.name + ' 未添加');
    console.log('[migrate] accounts.' + col.name + ' added');
  }
}

// import 期一次（与 proxy-db 同）
migrateAccounts();

// ── 入参校验 ────────────────────────────────────────────────

function requirePositiveIntId(raw, label = 'id') {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw invalidInput(`[account] ${label} 必须是正整数（它就是浏览器 profile 目录名），收到：${JSON.stringify(raw)}`);
  }
  return n;
}

function requireAccount(raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw invalidInput('[account] account（登录账号）必填');
  if (s.length > 64) throw invalidInput('[account] account 过长（上限 64 字符）');
  return s;
}

function optionalText(v, max = 500) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.slice(0, max);
}

/** 接受 true/false/1/0/'1'/'0'/null → 0 | 1 | null；其余抛 400（不静默当 false） */
function optionalFlag(v, label) {
  if (v == null || v === '') return null;
  if (v === true || v === 1 || v === '1') return 1;
  if (v === false || v === 0 || v === '0') return 0;
  throw invalidInput(`[account] ${label} 只能是 true/false（收到 ${JSON.stringify(v)}）`);
}

function requireFlag(v, label) {
  const f = optionalFlag(v, label);
  if (f == null) throw invalidInput(`[account] ${label} 必填`);
  return f;
}

/**
 * 凭据字段的取值语义（**放在库层，因为库层是所有调用方的唯一入口**）：
 *   · 缺省 / `undefined` / 空白串 → `undefined` = **不改**
 *   · `null`                      → `null`      = **显式清空**
 *   · 非空串              → 去空白后的值       = 覆盖
 *
 * 为什么不能只用「键存在就算改」：编辑弹窗里 password / globalCookie 是**空白**的
 * （读口只回 hasPassword/hasCookie，不回原文），那种语义下「打开编辑框直接保存」
 * 就会把已存的密码默默抹掉。清空必须是刻意的动作（传 null），不能顺手发生。
 */
function credentialValue(v, max) {
  if (v == null) return v === null ? null : undefined;
  const s = String(v).trim();
  return s ? s.slice(0, max) : undefined;
}

/** 时间筛选用：只接受可解析的时间串，非法即 400（与 proxy 的 expire 筛选同口径） */
function optionalIso(v, label) {
  if (v == null || v === '') return null;
  const t = Date.parse(String(v));
  if (Number.isNaN(t)) throw invalidInput(`[account] ${label} 不是可解析的时间：${JSON.stringify(v)}`);
  return new Date(t).toISOString();
}

// ── 读写 ────────────────────────────────────────────────────

function mapRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    account: r.account,
    note: r.note ?? null,
    enabled: !!r.enabled,
    autoRelogin: !!r.auto_relogin,
    /** 三态：null = 从未检测（不是 false） */
    online: r.online == null ? null : !!r.online,
    lastCheckedAt: r.last_checked_at ?? null,
    lastCheckError: r.last_check_error ?? null,
    // 凭据「只进不出」：读口只回布尔位，password / globalCookie 原文一律不出库。
    // 与 proxy 的 hasAuth 同一口径 —— 前端需要知道「填过没有」，永远不需要看到原文。
    hasPassword: !!r.password,
    hasCookie: !!r.global_cookie,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 下一页可用的 id：现有最大 id + 1（空库 = 1）。不与既有 profile 目录号冲突，也不需要自增列 */
function nextAccountId() {
  const row = db.prepare('SELECT MAX(id) AS m FROM accounts').get();
  return Number(row?.m ?? 0) + 1;
}

export function createAccount(input = {}) {
  const account = requireAccount(input.account);
  const id = input.id == null || input.id === '' ? nextAccountId() : requirePositiveIntId(input.id);
  const enabled = input.enabled == null ? 1 : requireFlag(input.enabled, 'enabled');
  const autoRelogin = input.autoRelogin == null ? 0 : requireFlag(input.autoRelogin, 'autoRelogin');

  if (db.prepare('SELECT id FROM accounts WHERE id = ?').get(id)) {
    throw idTaken(`[account] id=${id} 已被占用（id 就是 profile 目录名，不能重复）`);
  }

  const now = new Date().toISOString();
  console.log('[write-manifest] INSERT INTO accounts (id=' + id + ', account=' + account
    + ', enabled=' + enabled + ', auto_relogin=' + autoRelogin + ', password=' + (input.password ? 'yes' : 'no')
    + ', global_cookie=' + (input.globalCookie ? 'yes' : 'no') + ') @ ' + DB_PATH);
  db.prepare(
    `INSERT INTO accounts (id, account, note, enabled, auto_relogin, online, last_checked_at, last_check_error, password, global_cookie, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?)`
  ).run(id, account, optionalText(input.note), enabled, autoRelogin,
    optionalText(input.password, 200), optionalText(input.globalCookie, 8192),
    optionalText(input.createdBy, 64), now, now);

  return getAccount(id);
}

/** 列表 + 筛选 + 分页；每条记录带上它绑定的店铺（一次查完，不做 N+1） */
export function listAccounts(q = {}) {
  const where = [];
  const args = [];

  if (q.id != null && q.id !== '') {
    where.push('id = ?');
    args.push(requirePositiveIntId(q.id));
  }
  if (q.account) {
    const kw = String(q.account).trim();
    if (kw) { where.push('account LIKE ?'); args.push(`%${kw}%`); }
  }
  if (q.note) {
    const kw = String(q.note).trim();
    if (kw) { where.push('note LIKE ?'); args.push(`%${kw}%`); }
  }
  if (q.createdBy) {
    const kw = String(q.createdBy).trim();
    if (kw) { where.push('created_by LIKE ?'); args.push(`%${kw}%`); }
  }

  const enabled = optionalFlag(q.enabled, 'enabled 筛选');
  if (enabled != null) { where.push('enabled = ?'); args.push(enabled); }

  // 在线三态筛选：unknown 必须能单独筛出来（= 从未检测），不能与 offline 合并
  if (q.online != null && q.online !== '') {
    if (q.online === 'online' || q.online === '1') where.push('online = 1');
    else if (q.online === 'offline' || q.online === '0') where.push('online = 0');
    else if (q.online === 'unknown') where.push('online IS NULL');
    else throw invalidInput('[account] online 筛选非法（需 online / offline / unknown）：' + JSON.stringify(q.online));
  }

  const from = optionalIso(q.createdFrom, 'createdFrom');
  const to = optionalIso(q.createdTo, 'createdTo');
  if (from) { where.push('created_at >= ?'); args.push(from); }
  if (to) { where.push('created_at <= ?'); args.push(to); }

  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const size = Math.min(200, Math.max(1, Number(q.size ?? 20) || 20));
  const tail = where.length ? ' WHERE ' + where.join(' AND ') : '';

  const total = db.prepare('SELECT COUNT(*) AS n FROM accounts' + tail).get(...args).n;
  const rows = db.prepare(
    'SELECT * FROM accounts' + tail + ' ORDER BY id DESC LIMIT ? OFFSET ?'
  ).all(...args, size, (page - 1) * size);

  const records = rows.map(mapRow);
  const ids = records.map((r) => r.id);
  const mallMap = new Map();
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    for (const m of db.prepare(
      `SELECT account_id, mall_id, mall_name, bound_at FROM account_mall WHERE account_id IN (${ph}) ORDER BY bound_at ASC`
    ).all(...ids)) {
      if (!mallMap.has(m.account_id)) mallMap.set(m.account_id, []);
      mallMap.get(m.account_id).push({ mallId: m.mall_id, mallName: m.mall_name ?? null, boundAt: m.bound_at });
    }
  }
  for (const r of records) r.malls = mallMap.get(r.id) ?? [];

  return { page, size, total, records };
}

export function getAccount(id) {
  const n = requirePositiveIntId(id);
  const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(n);
  if (!row) return null;
  const rec = mapRow(row);
  rec.malls = db.prepare(
    'SELECT mall_id, mall_name, bound_at FROM account_mall WHERE account_id = ? ORDER BY bound_at ASC'
  ).all(n).map((m) => ({ mallId: m.mall_id, mallName: m.mall_name ?? null, boundAt: m.bound_at }));
  return rec;
}

/** 只改显式传入的字段（未传 = 不动），避免「打开编辑框一保存就把别处清空」 */
export function updateAccount(id, patch = {}) {
  const n = requirePositiveIntId(id);
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(n)) throw notFound(`[account] 账号不存在：${n}`);

  const sets = [];
  const args = [];
  const set = (col, val) => { sets.push(col + ' = ?'); args.push(val); };

  if ('account' in patch) set('account', requireAccount(patch.account));
  if ('note' in patch) set('note', optionalText(patch.note));
  if ('enabled' in patch) set('enabled', requireFlag(patch.enabled, 'enabled'));
  if ('autoRelogin' in patch) set('auto_relogin', requireFlag(patch.autoRelogin, 'autoRelogin'));
  // 凭据：空串/缺省 = 不改；只有传 null 才清空（见 credentialValue 注释）
  if ('password' in patch) {
    const v = credentialValue(patch.password, 200);
    if (v !== undefined) set('password', v);
  }
  if ('globalCookie' in patch) {
    const v = credentialValue(patch.globalCookie, 8192);
    if (v !== undefined) set('global_cookie', v);
  }

  if (!sets.length) throw invalidInput('[account] 没有可更新的字段（只接受 account / note / enabled / autoRelogin / password / globalCookie）');

  const now = new Date().toISOString();
  console.log('[write-manifest] UPDATE accounts SET ' + sets.map((s) => s.split(' = ')[0]).join(', ')
    + ' WHERE id = ' + n + ' @ ' + DB_PATH);
  db.prepare('UPDATE accounts SET ' + sets.join(', ') + ', updated_at = ? WHERE id = ?').run(...args, now, n);
  return getAccount(n);
}

/** 批量删除；连带清掉它的店铺绑定（不留悬空绑定） */
export function deleteAccounts(ids) {
  const list = (Array.isArray(ids) ? ids : []).map((x) => requirePositiveIntId(x, 'ids[]'));
  if (!list.length) throw invalidInput('[account] 缺少 ids');
  const ph = list.map(() => '?').join(',');

  console.log('[write-manifest] DELETE FROM account_mall WHERE account_id IN (' + list.join(',') + ') @ ' + DB_PATH);
  const malls = db.prepare(`DELETE FROM account_mall WHERE account_id IN (${ph})`).run(...list).changes;

  console.log('[write-manifest] DELETE FROM accounts WHERE id IN (' + list.join(',') + ') @ ' + DB_PATH);
  const accounts = db.prepare(`DELETE FROM accounts WHERE id IN (${ph})`).run(...list).changes;

  return { deleted: accounts, boundMallsRemoved: malls, ids: list };
}

/**
 * 绑定店铺（一账号多店；**一个店铺同时只属于一个账号**）。
 * 排他性做在这里：先把该 mallId 从任何账号上摘掉，再挂到目标账号。
 * 少了这一步，同一个店铺会同时出现在两个账号下，之后「该用哪个 cookie 操作它」就没有答案。
 */
export function bindMall(accountId, { mallId, mallName = null } = {}) {
  const n = requirePositiveIntId(accountId);
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(n)) throw notFound(`[account] 账号不存在：${n}`);

  const mid = String(mallId ?? '').trim();
  if (!mid) throw invalidInput('[account] mallId 必填');

  const now = new Date().toISOString();
  console.log('[write-manifest] DELETE FROM account_mall WHERE mall_id = ' + mid + '（换绑排他）@ ' + DB_PATH);
  db.prepare('DELETE FROM account_mall WHERE mall_id = ?').run(mid);

  console.log('[write-manifest] INSERT INTO account_mall (account_id=' + n + ', mall_id=' + mid + ') @ ' + DB_PATH);
  db.prepare(
    `INSERT INTO account_mall (account_id, mall_id, mall_name, bound_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, mall_id) DO UPDATE SET mall_name = excluded.mall_name, bound_at = excluded.bound_at`
  ).run(n, mid, optionalText(mallName, 200), now);

  return getAccount(n);
}

/**
 * 反过来查：这个店铺当前属于哪个账号（`bindMall` 的排他性保证最多一个）。
 *
 * 为什么需要：会话刷新拿到的是「这份会话能看到哪些店铺」，要把结论写回账号行
 * 就得先知道该写哪一行 —— `getAccount` 只能账号 → 店铺，给不了这个方向。
 * @returns {number|null} 账号 id；没有账号绑这个店铺时 null
 */
export function accountIdForMall(mallId) {
  const mid = String(mallId ?? '').trim();
  if (!mid) return null;
  const row = db.prepare('SELECT account_id FROM account_mall WHERE mall_id = ?').get(mid);
  return row ? row.account_id : null;
}

export function unbindMall(accountId, mallId) {
  const n = requirePositiveIntId(accountId);
  const mid = String(mallId ?? '').trim();
  if (!mid) throw invalidInput('[account] mallId 必填');

  console.log('[write-manifest] DELETE FROM account_mall WHERE account_id = ' + n + ' AND mall_id = ' + mid + ' @ ' + DB_PATH);
  const info = db.prepare('DELETE FROM account_mall WHERE account_id = ? AND mall_id = ?').run(n, mid);
  return { released: info.changes, accountId: n, mallId: mid };
}

/**
 * 在线检测写回。
 * @param {number} id
 * @param {{online: boolean|null, error?: string|null}} result
 *   online 三态：true/false/null。**null 表示「这次也没能判定」**，
 *   必须与 false（判定为不在线）分开写，否则 UI 会把「查不了」显示成「离线」。
 */
export function recordAccountCheck(id, result = {}) {
  const n = requirePositiveIntId(id);
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(n)) throw notFound(`[account] 账号不存在：${n}`);

  const online = result.online == null
    ? null
    : (result.online === true || result.online === 1 || result.online === '1' ? 1 : 0);
  const err = online === true ? null : optionalText(result.error, 300);

  const now = new Date().toISOString();
  console.log('[write-manifest] UPDATE accounts SET online=' + String(online)
    + ', last_checked_at, last_check_error WHERE id = ' + n + ' @ ' + DB_PATH);
  db.prepare(
    'UPDATE accounts SET online = ?, last_checked_at = ?, last_check_error = ?, updated_at = ? WHERE id = ?'
  ).run(online, now, err, now, n);

  return getAccount(n);
}

/**
 * 取某账号的**可用登录凭据**（仅给登录流程用）。
 *
 * ⚠ 这是全仓唯一会把凭据原文交出去的出口，两条纪律：
 *   1) **绝不经路由返回给前端**（路由只回 `hasPassword` / `hasCookie`）；
 *   2) 调用方用完即弃 —— 不打印、不落日志、不写进任何产物。
 * 没有它就无法实现「用这一行的账号密码登录」。
 */
export function getAccountCredential(id) {
  const n = requirePositiveIntId(id);
  const r = db.prepare('SELECT account, password FROM accounts WHERE id = ?').get(n);
  if (!r) throw notFound(`[account] 账号不存在：${n}`);
  return { account: r.account, password: r.password ?? null };
}

export { db as accountDb, DB_PATH as ACCOUNT_DB_PATH };
