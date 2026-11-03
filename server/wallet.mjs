/**
 * 积分账户与代理定价 —— 对标竞品「购买IP」弹窗
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 竞品的原型（从截图反推，这不是推测，是界面直接给出的算式）
 *
 *   数量：1        周期：○月 ○季 ○半年 ○年
 *   所需积分：9000 * 1 = 9000
 *   [取消] [确认购买]
 *
 * 关键设计：**用积分而不是直连支付**。
 *   为什么这样更好 —— 积分是预付的，购买 IP 只是「扣积分」这个内部动作，
 *   不需要为每一次购买接一次支付网关、处理回调、对账。支付只发生在「充值积分」一处。
 *   这正是竞品的做法，也是本工具该复用的部分。
 *
 * 定价（用户实测口径）：9 元 / IP / 月，即 **1000 积分 = 1 元**
 *   月   = 9000 积分 = 9 元   （与被截图的算式一致）
 *   季   = 9000 * 3 * 0.95 ≈ 25650 → 取整 25700（95 折）
 *   半年 = 9000 * 6 * 0.90 = 48600（9 折）
 *   年   = 9000 * 12 * 0.85 = 91800（85 折）
 *
 * ⚠ 这是**计费/记账**，不是支付。本工具自用，充值由人手工录入。
 *   没有、也不应该有支付网关对接 —— 那需要商户资质与资金合规，与自用工具定位不符。
 * ══════════════════════════════════════════════════════════════════════════
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

import { PENDING_HOST } from './proxy-db.mjs';

const DATA_DIR = path.resolve('data');
const DB_PATH = process.env.TEMU_PROXY_DB_PATH
  ? path.resolve(process.env.TEMU_PROXY_DB_PATH)
  : path.join(DATA_DIR, 'temu.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 8000');

/** 积分与人民币的换算：1000 积分 = 1 元（竞品实证：9000 积分 = 9 元/月） */
export const POINTS_PER_YUAN = 1000;

/** 单个 IP 的月价（积分） */
export const POINTS_PER_IP_MONTH = 9000;

/**
 * 周期定义（对标截图的「月 / 季 / 半年 / 年」四个单选项）。
 * months 用于计算过期时间；discount 用于量大优惠。
 */
export const PLAN_CYCLES = Object.freeze([
  { key: 'month', label: '月', months: 1, discount: 1 },
  { key: 'quarter', label: '季', months: 3, discount: 0.95 },
  { key: 'halfYear', label: '半年', months: 6, discount: 0.9 },
  { key: 'year', label: '年', months: 12, discount: 0.85 },
]);

/** 单次购买的数量上限（防手滑与误操作；不是业务限制） */
export const MAX_PURCHASE_QTY = 20;

function invalidInput(msg) {
  const e = new Error(msg);
  e.code = 'INVALID_INPUT';
  return e;
}

function notFound(msg) {
  const e = new Error(msg);
  e.code = 'NOT_FOUND';
  return e;
}

/**
 * 积分账户（单账户，本工具自用无多租户）。
 *
 * `balance` 是物化余额，`ledger` 是流水（append-only）。
 * 为什么要两张表：余额用于快速校验，流水用于对账与审计。
 *   只存余额无法解释「为什么是这个数」，只存流水每次算余额会慢且易错。
 * 两者必须一致 —— 每次变动在**同一事务**里同时写。
 */
const WALLET_DDL = `CREATE TABLE IF NOT EXISTS wallet (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  balance     INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
)`;

const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS wallet_ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  delta       INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  reason      TEXT NOT NULL,
  ref         TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL
)`;

function tableExists(handle, name) {
  return !!handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
}

/**
 * 幂等迁移：wallet + wallet_ledger。
 * 初始余额 0（充值由人手工录入；不预置假余额，否则对账时无从解释）。
 */
export function ensureWalletTables(handle = db) {
  const created = [];
  if (!tableExists(handle, 'wallet')) {
    console.log('[write-manifest] ' + WALLET_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name
      + ' (新表 / 单行账户 / 无外键)');
    handle.transaction(() => {
      handle.exec(WALLET_DDL);
      handle.prepare('INSERT INTO wallet (id, balance, updated_at) VALUES (1, 0, ?)')
        .run(new Date().toISOString());
    })();
    created.push('wallet');
  }
  if (!tableExists(handle, 'wallet_ledger')) {
    console.log('[write-manifest] ' + LEDGER_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name
      + ' (新表 / append-only 流水 / 无外键)');
    handle.transaction(() => {
      handle.exec(LEDGER_DDL);
    })();
    created.push('wallet_ledger');
  }
  if (created.length) console.log('[migrate] 创建: ' + created.join(', '));
  return { skipped: created.length === 0, created };
}

/** 当前积分余额 */
export function getBalance() {
  const row = db.prepare('SELECT balance, updated_at FROM wallet WHERE id = 1').get();
  return { balance: row?.balance ?? 0, updatedAt: row?.updated_at ?? null };
}

/**
 * 计算购买所需积分（对标截图那个 `9000 * 1 = 9000` 的算式）。
 *
 * @param {number} qty        数量
 * @param {string} cycleKey   周期 key（month/quarter/halfYear/year）
 * @returns {{qty:number, cycle:object, perIpPoints:number, subtotal:number, total:number, discount:number, formula:string}}
 */
export function quotePurchase(qty, cycleKey) {
  const n = Number(qty);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PURCHASE_QTY) {
    throw invalidInput(`[wallet] 数量需 1..${MAX_PURCHASE_QTY} 的整数，收到 ${JSON.stringify(qty)}`);
  }
  const cycle = PLAN_CYCLES.find((c) => c.key === cycleKey);
  if (!cycle) {
    throw invalidInput('[wallet] 周期非法（需 ' + PLAN_CYCLES.map((c) => c.key).join(' / ') + '）：'
      + JSON.stringify(cycleKey));
  }
  // 单价（含周期折扣），向上取整到 100 积分（对用户更透明，避免 25649.99 这种数）
  const perIpRaw = POINTS_PER_IP_MONTH * cycle.months * cycle.discount;
  const perIpPoints = Math.ceil(perIpRaw / 100) * 100;
  const total = perIpPoints * n;
  return {
    qty: n,
    cycle,
    perIpPoints,
    subtotal: perIpPoints * n,
    total,
    discount: cycle.discount,
    formula: `${perIpPoints} × ${n} = ${total}`,
  };
}

/** 纯记账：改余额 + 写流水（必须在事务里调用） */
function applyDelta(handle, delta, reason, ref, note, now) {
  const cur = handle.prepare('SELECT balance FROM wallet WHERE id = 1').get();
  if (!cur) throw new Error('[wallet] 账户不存在（ensureWalletTables 未执行）');
  const next = cur.balance + delta;
  if (next < 0) {
    const e = new Error(`[wallet] 积分不足：当前 ${cur.balance}，需要 ${Math.abs(delta)}，差 ${Math.abs(delta) - cur.balance}`);
    e.code = 'INSUFFICIENT_POINTS';
    e.detail = { balance: cur.balance, required: Math.abs(delta) };
    throw e;
  }
  handle.prepare('UPDATE wallet SET balance = ?, updated_at = ? WHERE id = 1').run(next, now);
  const info = handle.prepare(
    'INSERT INTO wallet_ledger (delta, balance_after, reason, ref, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(delta, next, reason, ref ?? null, note ?? null, now);
  return { balance: next, ledgerId: info.lastInsertRowid };
}

/**
 * 充值（手工录入；本工具无支付网关）。
 *
 * @param {number} points  正数积分
 * @param {{note?:string}} [opts]
 */
export function topUp(points, opts = {}) {
  const n = Number(points);
  if (!Number.isInteger(n) || n <= 0) {
    throw invalidInput('[wallet] 充值积分为正整数，收到 ' + JSON.stringify(points));
  }
  if (n > 100_000_000) throw invalidInput('[wallet] 单次充值上限 1 亿积分');
  const now = new Date().toISOString();
  console.log('[write-manifest] 充值 +' + n + ' 积分（≈ ' + (n / POINTS_PER_YUAN).toFixed(2) + ' 元）@ ' + db.name);
  const r = db.transaction(() => applyDelta(db, n, 'topup', null, opts.note ?? null, now))();
  return { balance: r.balance, added: n, ledgerId: r.ledgerId };
}

/** 流水（最近 N 条） */
export function listLedger(limit = 50) {
  const n = Math.min(500, Math.max(1, Number(limit) || 50));
  return db.prepare(
    'SELECT id, delta, balance_after, reason, ref, note, created_at FROM wallet_ledger ORDER BY id DESC LIMIT ?'
  ).all(n).map((r) => ({
    id: r.id,
    delta: r.delta,
    balanceAfter: r.balance_after,
    reason: r.reason,
    ref: r.ref ?? null,
    note: r.note ?? null,
    createdAt: r.created_at,
  }));
}

/**
 * 购买 IP：扣积分 + 回写该批代理的过期时间。
 *
 * 为什么「扣积分」和「写代理」必须在同一事务里：
 *   若先扣积分后写代理失败，用户钱没了但没拿到 IP；反之则白拿。
 *   这是唯一需要跨表原子性的地方。
 *
 * @param {object} input
 * @param {number[]} input.ids     要购买的代理（已由上游创建为 pending 状态）
 * @param {string} input.cycle     周期 key
 * @param {string} [input.note]
 * @returns {{balance:number, total:number, ids:number[], expireAt:string, ledgerId:number}}
 */
export function chargePurchase({ ids, cycle, note } = {}) {
  if (!Array.isArray(ids) || !ids.length) throw invalidInput('[wallet] ids 需非空数组');
  const list = [...new Set(ids.map(Number))];
  if (list.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw invalidInput('[wallet] ids 含非正整数');
  }

  const q = quotePurchase(list.length, cycle);
  const now = new Date();
  const nowIso = now.toISOString();

  const result = db.transaction(() => {
    // 先校验每个代理都存在，避免扣了钱却有一半没写
    for (const id of list) {
      const row = db.prepare('SELECT id FROM proxy WHERE id = ?').get(id);
      if (!row) throw notFound('代理不存在：' + id);
    }

    const charged = applyDelta(db, -q.total, 'purchase', `proxy:${list.join(',')}`,
      note ?? `${q.cycle.label} × ${q.qty}`, nowIso);

    // 过期时间：以「现有过期时间与当前时刻的较晚者」为基准 + 周期月数
    const ms = q.cycle.months * 30 * 24 * 60 * 60 * 1000;
    const newExpiry = new Date(now.getTime() + ms).toISOString();
    for (const id of list) {
      const row = db.prepare('SELECT expire_at, host, port FROM proxy WHERE id = ?').get(id);
      const base = row.expire_at ? Math.max(Date.parse(row.expire_at), now.getTime()) : now.getTime();
      // ⚠ 只续期，不无条件启用：占位记录（host=<pending> 或 port=0）买了但供应商还没下发，
      //   启用它会让 proxyForMall 取到一条连不上的记录。只有回填真实信息后才由
      //   fulfillProxy 置 enabled=1。
      const usable = row.host && row.host !== PENDING_HOST && row.port > 0;
      db.prepare('UPDATE proxy SET expire_at = ?, enabled = ?, updated_at = ? WHERE id = ?')
        .run(new Date(base + ms).toISOString(), usable ? 1 : 0, nowIso, id);
    }

    return { balance: charged.balance, ledgerId: charged.ledgerId, expireAt: newExpiry };
  })();

  return { ...result, total: q.total, ids: list, quote: q };
}

// import 期一次（与 proxy-db.mjs 同插入点口径）
ensureWalletTables();

export { db as walletDb };
