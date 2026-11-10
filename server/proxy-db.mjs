/**
 * 代理 IP 池（IP 隔离）—— 持久层
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么独立一个模块而不是塞进 db.mjs
 *   db.mjs 是**采集库**（collected_goods 一族），行级不变量与采集/发布强绑定。
 *   代理池与采集毫无关系，塞进去会污染既有 16 列口径，也让 scripts 的采集指纹断言
 *   多出无关表。故与 server/product-db.mjs 同构：独立文件 + 独立 db 句柄。
 *
 * 数据模型（对标竞品「IP隔离」弹窗，见 docs/research/PROXY-ISOLATION.md）
 *   一行 = 一个代理资源；`assigned_mall_id` 非空 = 已分配给某店铺。
 *   · source  —— 代理来源，决定前端走哪个 tab：
 *                'manual' = 「自带代理」tab（用户手工录入，对应截图「添加IP」）
 *                'bit'    = 「比特IP」tab（从比特浏览器本地 API 同步，多一个 bit_profile_id）
 *   · protocol —— 'socks5h' | 'socks5' | 'http' | 'https'
 *                socks5h 的 h = **DNS 也在远端解析**，防 DNS 泄漏；这是竞品的选择，默认值。
 *   · expire_at —— 代理是租的，有生命周期；过期后 status 由**计算**得出，不入库
 *                 （避免「定时任务没跑 → 库里说正常 → 实际已过期」的假绿）。
 *
 * 状态口径
 *   status 不存库，读出口由 expire_at 实时算：expired / normal。
 *   存库的状态只有「人可干预」的那一种：enabled=1 正常 / enabled=0 停用。
 *   竞品截图的「正常 / 已过期」两个 tab 即 = enabled & !expired / expired。
 *
 * 分配策略（**关键，不做在 UI 上**）
 *   同一个 /24 网段内活跃店铺数必须受限 —— 行业实践是超 3 个触发人工复审。
 *   因此分配函数按**网段**去重，而不是按 IP 字符串去重（`1.2.3.4` 与 `1.2.3.5` 算同段）。
 *   这条规则写在 assignProxy / listAssignableProxies 里，任何调用方都绕不过去。
 * ══════════════════════════════════════════════════════════════════════════
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve('data');
// 与 db.mjs / product-db.mjs 同构：可用 TEMU_PROXY_DB_PATH 覆盖（校验脚本指向临时库）
const DB_PATH = process.env.TEMU_PROXY_DB_PATH
  ? path.resolve(process.env.TEMU_PROXY_DB_PATH)
  : path.join(DATA_DIR, 'temu.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 8000');

/**
 * 代理来源枚举（唯一来源：库层校验 / 路由 / 前端都从这里取，杜绝清单漂移）
 *   manual    —— 自己买好、手工录入（自带代理）
 *   bit       —— 从比特浏览器同步
 *   purchased —— 在本工具内用积分购买（对标竞品「购买IP」）
 */
export const PROXY_SOURCES = Object.freeze(['manual', 'bit', 'purchased']);

/** 协议枚举。socks5h 排在首位 = 默认值（DNS 远端解析，防泄漏） */
export const PROXY_PROTOCOLS = Object.freeze(['socks5h', 'socks5', 'http', 'https']);

/** 同一 /24 网段允许的最大活跃代理数（超过即触发平台人工复审的经验阈值） */
export const MAX_PER_SUBNET = 3;

/**
 * 待生效代理的占位 host（真实 host 不可能长这样，避免与真值混淆）。
 * 购买流程先建占位记录、拿到供应商下发信息后回填 —— 占位记录 enabled=0 且不参与分配。
 */
export const PENDING_HOST = '<pending>';

const PROXY_DDL = `CREATE TABLE IF NOT EXISTS proxy (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source          TEXT NOT NULL,
  protocol        TEXT NOT NULL,
  host            TEXT NOT NULL,
  port            INTEGER NOT NULL,
  username        TEXT,
  password        TEXT,
  bit_profile_id  TEXT,
  assigned_mall_id TEXT,
  country         TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  expire_at       TEXT,
  note            TEXT,
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
)`;

/** 入参错误（路由映射 400），与 db.mjs 的 invalidInput 同语义 */
function invalidInput(msg) {
  const e = new Error(msg);
  e.code = 'INVALID_INPUT';
  return e;
}

/** 记录不存在（路由映射 404） */
function notFound(msg) {
  const e = new Error(msg);
  e.code = 'NOT_FOUND';
  return e;
}

function tableExists(handle, name) {
  return !!handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
}

function columnNames(handle, table) {
  return handle.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

/**
 * 幂等迁移：建 `proxy` 表。
 *
 * 为什么新表而不是复用既有表：代理池与采集库/商品库无任何关系，独立表才能独立演进
 *   （未来加 wallet/供应商字段不影响采集指纹）。
 * 为什么无外键：与 db.mjs / product-db.mjs 一致的轻量口径（可空列 / 无 FK / 不建额外索引）；
 *   `assigned_mall_id` 的合法性由分配函数显式校验，不靠 DB 约束静默失败。
 * 落地顺序：先 `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套）→ 本函数（import 期一次）。
 *
 * @param {import('better-sqlite3').Database} [handle] 目标库（默认本模块的代理库；副本验证用）
 * @returns {{skipped:boolean, createdTable:boolean}}
 */
export function ensureProxyTable(handle = db) {
  if (tableExists(handle, 'proxy')) {
    // 表已存在：CREATE TABLE IF NOT EXISTS 是 no-op，新列必须显式 ADD COLUMN。
    // 本仓既有约定（见 db.mjs#ensureDetailJsonColumn）：加法式修正，不重建表、不动既有行。
    ensureProxyColumns(handle);
    return { skipped: true, createdTable: false };
  }

  // 写入清单（硬约束：每次真写前把将写入的内容逐条打印，不得静默）
  console.log('[write-manifest] ' + PROXY_DDL.replace(/\s+/g, ' ') + ' @ ' + handle.name
    + ' (新表 / 无外键 / 无触发器 / 不建显式索引)');

  handle.transaction(() => {
    handle.exec(PROXY_DDL);
  })();

  const created = tableExists(handle, 'proxy');
  if (!created) throw new Error('[migrate] 校验失败：proxy 未创建');
  ensureProxyColumns(handle);
  const cols = columnNames(handle, 'proxy');
  console.log('[migrate] proxy created=' + created + ' cols=[' + cols.join(',') + ']');
  return { skipped: false, createdTable: true };
}

/**
 * 幂等补列（已有库升级用）。
 *
 * 为什么单独一段：`CREATE TABLE IF NOT EXISTS` 对已存在的表是 no-op，
 * 加了新列旧库不会自动获得 —— 这是本仓踩过的坑（见 db.mjs 的 detail_json 迁移注释）。
 * 只做加法（ADD COLUMN），不重建、不删列、不动既有行。
 */
const ADDED_COLUMNS = [
  { name: 'country', ddl: 'country TEXT' },
  // ── 健康巡检与归属维度所需字段（加法式，旧库自动获得）──
  // 体检结果写回池子，才能回答「这条代理上次什么时候测过、结果如何、出口在哪个 ASN」
  { name: 'exit_ip', ddl: 'exit_ip TEXT' },
  { name: 'asn', ddl: 'asn TEXT' },
  { name: 'ip_type', ddl: 'ip_type TEXT' },
  { name: 'latency_ms', ddl: 'latency_ms INTEGER' },
  { name: 'last_checked_at', ddl: 'last_checked_at TEXT' },
  { name: 'last_check_ok', ddl: 'last_check_ok INTEGER' },
  { name: 'last_check_error', ddl: 'last_check_error TEXT' },
];

function ensureProxyColumns(handle = db) {
  const have = new Set(columnNames(handle, 'proxy'));
  for (const col of ADDED_COLUMNS) {
    if (have.has(col.name)) continue;
    console.log('[write-manifest] ALTER TABLE proxy ADD COLUMN ' + col.ddl + ' @ ' + handle.name
      + ' (加法式补列 / 不重建表 / 不动既有行)');
    handle.transaction(() => {
      handle.exec('ALTER TABLE proxy ADD COLUMN ' + col.ddl);
    })();
    const after = columnNames(handle, 'proxy');
    if (!after.includes(col.name)) throw new Error('[migrate] 校验失败：proxy.' + col.name + ' 未添加');
    console.log('[migrate] proxy.' + col.name + ' added');
  }
}

// ── 入参归一 ────────────────────────────────────────────

function requireEnum(field, value, allowed) {
  const s = value == null ? '' : String(value).trim();
  if (!allowed.includes(s)) {
    throw invalidInput(`[proxy] ${field} 非法（需 ${allowed.join(' / ')}）：${JSON.stringify(value)}`);
  }
  return s;
}

/** host：主域名或 IPv4/v6，不接受空白与控制字符，不做 DNS 解析（离线校验） */
function requireHost(raw) {
  const s = raw == null ? '' : String(raw).trim();
  if (!s) throw invalidInput('[proxy] host 必填');
  if (s.length > 255) throw invalidInput('[proxy] host 超长（>255）：' + s.length);
  if (/[\s\u0000-\u001f\u007f]/.test(s)) {
    throw invalidInput('[proxy] host 含空白或控制字符：' + JSON.stringify(s.slice(0, 80)));
  }
  if (!/^[A-Za-z0-9._:\-\[\]]+$/.test(s)) {
    throw invalidInput('[proxy] host 含非法字符：' + JSON.stringify(s.slice(0, 80)));
  }
  return s;
}

/** 国家码校验（供指纹的时区/语言派生；允许空 = 未知） */
function requireCountry(raw) {
  const s = raw == null ? '' : String(raw).trim().toUpperCase();
  if (!s) return null;
  if (!/^[A-Z]{2}$/.test(s)) {
    throw invalidInput('[proxy] country 需两位国家码（如 US / DE / CN），收到 ' + JSON.stringify(raw));
  }
  return s;
}

function requirePort(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw invalidInput('[proxy] port 需 1..65535 的整数，收到 ' + JSON.stringify(raw));
  }
  return n;
}

/** 可选字符串字段：null/空串 ⇒ null；超长或含控制字符 ⇒ throw（不静默 trim 成看似合法的值） */
function optionalText(field, raw, max) {
  if (raw == null) return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw invalidInput(`[proxy] ${field} 需字符串或数字（可空），收到 ${typeof raw}`);
  }
  const s = String(raw).trim();
  if (!s) return null;
  if (s.length > max) throw invalidInput(`[proxy] ${field} 超长（>${max}）：${s.length}`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) {
    throw invalidInput(`[proxy] ${field} 含控制字符`);
  }
  return s;
}

/** 过期时间归一：接受 ISO 或 `YYYY-MM-DD HH:mm:ss`；非法 ⇒ throw（不猜） */
function optionalExpireAt(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;

  // 纯日期（YYYY-MM-DD）按「当地当天结束」算，不能交给 Date.parse。
  // ES 规范把「只有日期」的表单按 UTC 零点解析，于是「到期时间 2026-11-07」
  // 在 11-07 当天一早就已过期 —— 而供应商给的正是这种纯日期格式，
  // 于是录入即失效（同一缺口在两条真实代理上复现过两次）。
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const [, y, mo, d] = dateOnly;
    const t = new Date(Number(y), Number(mo) - 1, Number(d), 23, 59, 59, 999).getTime();
    if (Number.isNaN(t)) {
      throw invalidInput('[proxy] expireAt 无法解析为日期：' + JSON.stringify(s));
    }
    return new Date(t).toISOString();
  }

  const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T'));
  if (Number.isNaN(t)) {
    throw invalidInput('[proxy] expireAt 无法解析为时间：' + JSON.stringify(s));
  }
  return new Date(t).toISOString();
}

/**
 * 网段键：IPv4 取前三段（/24）；IPv6 取前 4 组（/64）；域名原样返回。
 * 为什么不按 IP 字符串去重：`1.2.3.4` 与 `1.2.3.5` 同属一个 /24，
 *   平台看到的是同一出口集群，按字符串去重会放过这种情况。
 */
export function subnetKey(host) {
  const s = String(host ?? '').trim();
  if (!s) return '';
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (s.includes(':')) {
    const groups = s.replace(/^\[|\]$/g, '').split(':').filter(Boolean);
    if (groups.length >= 4) return groups.slice(0, 4).join(':') + '::/64';
  }
  return s.toLowerCase();
}

/** 行 → API 形状（读出口统一映射；status 在这里实时算，不入库） */
function mapRow(r) {
  const now = Date.now();
  const expireTs = r.expire_at ? Date.parse(r.expire_at) : null;
  const expired = expireTs != null && !Number.isNaN(expireTs) && expireTs <= now;
  return {
    id: r.id,
    source: r.source,
    protocol: r.protocol,
    host: r.host,
    port: r.port,
    username: r.username ?? null,
    // 密码不回传明文：前端只需知道「有没有设认证」
    hasAuth: !!(r.username || r.password),
    bitProfileId: r.bit_profile_id ?? null,
    assignedMallId: r.assigned_mall_id ?? null,
    country: r.country ?? null,
    enabled: !!r.enabled,
    expireAt: r.expire_at ?? null,
    expired,
    status: expired ? 'expired' : (r.enabled ? 'normal' : 'disabled'),
    subnet: subnetKey(r.host),
    note: r.note ?? null,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,

    // ── 体检结果（F4）与归属维度（F5）──
    // 「从未体检」与「体检失败」必须能分开：lastCheckOk 为 null = 没测过，false = 测了但不通。
    // 把它们合并成一个 falsy 值，UI 就没法区分「没验过」和「验了不行」。
    asn: r.asn ?? null,
    ipType: r.ip_type ?? null,
    exitIp: r.exit_ip ?? null,
    latencyMs: r.latency_ms ?? null,
    lastCheckedAt: r.last_checked_at ?? null,
    lastCheckOk: r.last_check_ok == null ? null : !!r.last_check_ok,
    lastCheckError: r.last_check_error ?? null,
  };
}

/** 构造上游代理 URL（给 undici ProxyAgent / proxy-chain 用） */
export function proxyUrlOf(row) {
  const auth = row.username
    ? `${encodeURIComponent(row.username)}:${encodeURIComponent(row.password ?? '')}@`
    : '';
  return `${row.protocol}://${auth}${row.host}:${row.port}`;
}

// ── 查询 ────────────────────────────────────────────────

/**
 * 列表查询（对标截图顶部那排筛选：ID / IP / 已分配账号 / 过期时间 / 创建人 / 创建时间）。
 *
 * @param {object} [q]
 * @param {string} [q.source]       'manual' | 'bit'
 * @param {string} [q.status]       'normal' | 'expired' | 'disabled'（截图「正常 / 已过期」即取前两者）
 * @param {string} [q.keyword]      ID 或 IP 模糊匹配
 * @param {string} [q.mallId]       已分配账号精确匹配
 * @param {string} [q.createdBy]    创建人
 * @param {string} [q.expireFrom]   过期时间起（含）
 * @param {string} [q.expireTo]     过期时间止（含）
 * @param {string} [q.createdFrom]  创建时间起
 * @param {string} [q.createdTo]    创建时间止
 * @param {number} [q.page=1]
 * @param {number} [q.size=20]
 */
/**
 * 代理筛选条件的**唯一**定义处：列表与统计共用。
 *
 * 为什么要抽出来：曾经列表自己拼 WHERE、统计（`proxyStats`）不带任何条件。
 * 于是按「已分配账号=某店」筛出空列表时，上方标签仍显示「正常 2 / 共 2」——
 * 用户看到的是「说有 2 条却一条都不显示」，跟坏了一样。
 */
function buildProxyWhere(q = {}) {
  const where = [];
  const args = [];

  if (q.source) {
    where.push('source = ?');
    args.push(requireEnum('source', q.source, PROXY_SOURCES));
  }

  if (q.keyword) {
    const kw = String(q.keyword).trim();
    if (kw) {
      const asId = Number(kw);
      if (Number.isInteger(asId) && asId > 0) {
        where.push('(id = ? OR host LIKE ?)');
        args.push(asId, `%${kw}%`);
      } else {
        where.push('host LIKE ?');
        args.push(`%${kw}%`);
      }
    }
  }

  if (q.mallId) {
    where.push('assigned_mall_id = ?');
    args.push(String(q.mallId).trim());
  }

  if (q.createdBy) {
    where.push('created_by = ?');
    args.push(String(q.createdBy).trim());
  }

  if (q.country) {
    where.push('country = ?');
    args.push(requireCountry(q.country));
  }

  const iso = optionalExpireAt;
  if (q.expireFrom) { where.push('expire_at >= ?'); args.push(iso(q.expireFrom)); }
  if (q.expireTo) { where.push('expire_at <= ?'); args.push(iso(q.expireTo)); }
  if (q.createdFrom) { where.push('created_at >= ?'); args.push(iso(q.createdFrom)); }
  if (q.createdTo) { where.push('created_at <= ?'); args.push(iso(q.createdTo)); }

  // status 是算出来的，不能在 SQL 里筛（SQLite 不会自动把 now 带进 WHERE）——
  // 故先按 enabled/expire_at 拆成等价 SQL 条件，保持口径与 mapRow 一致。
  const nowIso = new Date().toISOString();
  if (q.status === 'expired') {
    where.push('expire_at IS NOT NULL AND expire_at <= ?');
    args.push(nowIso);
  } else if (q.status === 'normal') {
    where.push("enabled = 1 AND (expire_at IS NULL OR expire_at > ?)");
    args.push(nowIso);
  } else if (q.status === 'disabled') {
    where.push('enabled = 0');
  } else if (q.status) {
    throw invalidInput('[proxy] status 非法（需 normal / expired / disabled）：' + JSON.stringify(q.status));
  }

  return { tail: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}

export function listProxies(q = {}) {
  const { tail, args } = buildProxyWhere(q);
  const page = Math.max(1, Number(q.page ?? 1) || 1);
  const size = Math.min(200, Math.max(1, Number(q.size ?? 20) || 20));

  const total = db.prepare('SELECT COUNT(*) AS n FROM proxy' + tail).get(...args).n;
  const rows = db.prepare(
    'SELECT * FROM proxy' + tail + ' ORDER BY id DESC LIMIT ? OFFSET ?'
  ).all(...args, size, (page - 1) * size);

  return { page, size, total, records: rows.map(mapRow) };
}

/** 单条 */
export function getProxy(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw invalidInput('[proxy] id 非正整数：' + JSON.stringify(id));
  const r = db.prepare('SELECT * FROM proxy WHERE id = ?').get(n);
  if (!r) throw notFound('代理不存在：' + n);
  return mapRow(r);
}

/** 内部：取原始行（含密码，供传输层构造 agent；不外传） */
export function getProxyRow(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw invalidInput('[proxy] id 非正整数：' + JSON.stringify(id));
  return db.prepare('SELECT * FROM proxy WHERE id = ?').get(n) ?? null;
}

/**
 * 可体检的代理行（enabled 且已回填真实地址），按 id 升序。
 *
 * 返回**原始行**（不是 mapRow 后的形状）—— `proxyUrlOf()` 需要读 `password`，
 * 而 mapRow 故意不回传密码。巡检/分配这类要真连代理的调用方必须拿原始行。
 */
export function listCheckableProxies() {
  return db.prepare(
    'SELECT * FROM proxy WHERE enabled = 1 AND host != ? AND port > 0 ORDER BY id'
  ).all(PENDING_HOST);
}

/**
 * 取某店铺当前应使用的代理行（供 TemuClient / 浏览器层调用）。
 * 只返回「可用」的：enabled=1 且未过期。不可用一律 null。
 *
 * ⚠ 需要区分「从未分配」与「分配过但失效」时，用 `proxyAssignment()` ——
 *   本函数的 null 把这两种情况混在一起，直接拿来决定「直连」会漏掉后者。
 */
export function proxyForMall(mallId) {
  if (mallId == null || String(mallId).trim() === '') return null;
  const nowIso = new Date().toISOString();
  // 体检未通过的一律不算可用（last_check_ok = 0）。
  // 为什么必须在这里而不是只在上层的报错文案里：认证失败/连不通的代理，
  // enabled 与 expire_at 全是“正常”的 —— 不卡在这一层就会一路通过，
  // 直到真实请求处才炸成裸 `fetch failed` / `ERR_TUNNEL_CONNECTION_FAILED`，
  // 错误完全指不到代理。null = 从未体检 → 仍可用（否则新买的代理永远无法启用）。
  const r = db.prepare(
    `SELECT * FROM proxy
     WHERE assigned_mall_id = ? AND enabled = 1
       AND host != ?
       AND port > 0
       AND (expire_at IS NULL OR expire_at > ?)
       AND (last_check_ok IS NULL OR last_check_ok = 1)
     ORDER BY id DESC LIMIT 1`
  ).get(String(mallId).trim(), PENDING_HOST, nowIso);
  return r ?? null;
}

/**
 * 该店铺的代理分配状态 —— 三态，调用方据此区分「直连是预期」还是「必须报错」。
 *
 * 为什么不能只看 `proxyForMall` 的 null：
 *   它把「从未分配」和「分配过但当前不可用（过期 / 停用 / 待回填占位）」合并成同一个 null。
 *   前者直连是对的；后者直连是**静默泄漏** —— 界面显示已配置代理，请求却从本机 IP 出去。
 *   本项目已数次栽在「不报错但错」，所以这里把两态拆开，由调用方决定。
 *
 * @param {string|number|null} mallId
 * @returns {{state:'none'|'ok'|'unavailable', row:object|null, reason:string|null}}
 *   - `none`        从未分配 → 直连是正确行为
 *   - `ok`          有可用代理 → 用它
 *   - `unavailable` 分配过但当前不可用 → **必须报错**；reason 是可直接展示的可操作文案
 */
export function proxyAssignment(mallId) {
  const id = mallId == null ? '' : String(mallId).trim();
  if (!id) return { state: 'none', row: null, reason: null };

  const usable = proxyForMall(id);
  if (usable) return { state: 'ok', row: usable, reason: null };

  // 没有可用行：查是否「分配过」—— 有指派才算 unavailable，否则是干净的 none
  const assigned = db.prepare(
    'SELECT * FROM proxy WHERE assigned_mall_id = ? ORDER BY id DESC LIMIT 1'
  ).get(id);
  if (!assigned) return { state: 'none', row: null, reason: null };

  const m = mapRow(assigned);
  let why;
  // 占位先判：占位记录也是 enabled=0，先判 enabled 会把「没回填」误报成「被停用」
  if (isPending(assigned)) why = '该店铺绑定的代理还是「待回填」占位记录，没有真实 host/port';
  else if (!m.enabled) why = '该店铺绑定的代理已被停用';
  else if (m.expired) why = '该店铺绑定的代理已于 ' + m.expireAt + ' 过期';
  else if (m.lastCheckOk === false) {
    why = '该店铺绑定的代理未通过体检（错误：' + (m.lastCheckError || '未记录原因')
      + '），可点「体检」重新确认是否已恢复';
  } else why = '该店铺绑定的代理当前不可用';

  return {
    state: 'unavailable',
    row: assigned,
    reason: why + '（id=' + m.id + '，' + m.host + ':' + m.port + '）。'
      + '已绑定的代理失效时不会自动退回直连 —— 那会让请求从本机 IP 出去。'
      + '请续费、改绑可用代理，或显式解绑该店铺的代理。',
  };
}

// ── 写入 ────────────────────────────────────────────────

/**
 * 新增代理（对标截图「添加IP」；source=manual 手工录入 / source=bit 从比特同步）。
 *
 * @param {object} input
 * @param {string} input.source
 * @param {string} [input.protocol='socks5h']
 * @param {string} input.host
 * @param {number|string} input.port
 * @param {string} [input.username]
 * @param {string} [input.password]
 * @param {string} [input.bitProfileId]
 * @param {string} [input.expireAt]
 * @param {string} [input.note]
 * @param {string} [input.createdBy]
 * @returns {object} 与 getProxy 同形状
 */
export function createProxy(input = {}) {
  const source = requireEnum('source', input.source, PROXY_SOURCES);
  const protocol = input.protocol
    ? requireEnum('protocol', input.protocol, PROXY_PROTOCOLS)
    : 'socks5h';
  const host = requireHost(input.host);
  const port = requirePort(input.port);
  const username = optionalText('username', input.username, 200);
  const password = optionalText('password', input.password, 200);
  const bitProfileId = optionalText('bitProfileId', input.bitProfileId, 128);
  const country = input.country ? requireCountry(input.country) : null;
  const expireAt = optionalExpireAt(input.expireAt);
  const note = optionalText('note', input.note, 500);
  const createdBy = optionalText('createdBy', input.createdBy, 100);

  if (source === 'bit' && !bitProfileId) {
    throw invalidInput('[proxy] source=bit 必须带 bitProfileId');
  }
  if (username && !password && protocol === 'socks5h') {
    // 带用户名不给密码在 SOCKS5 认证里一定失败 —— 早早报错，不要留到连接阶段
    throw invalidInput('[proxy] 填了 username 就必须填 password');
  }

  const now = new Date().toISOString();
  console.log('[write-manifest] INSERT INTO proxy (source=' + source + ', protocol=' + protocol
    + ', host=' + host + ', port=' + port + ', auth=' + (username ? 'yes' : 'no')
    + ', expire_at=' + (expireAt ?? 'null') + ') @ ' + db.name);

  const info = db.prepare(
    `INSERT INTO proxy
       (source, protocol, host, port, username, password, bit_profile_id,
        assigned_mall_id, country, enabled, expire_at, note, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, ?, ?)`
  ).run(source, protocol, host, port, username, password, bitProfileId,
    country, expireAt, note, createdBy, now, now);

  return getProxy(info.lastInsertRowid);
}

/**
 * 修改代理（不含分配 — 分配走 assignProxy / unassignProxy）。
 *
 * 只更新显式传入的字段（undefined = 不改），`null` = 清空（仅限可空字段）。
 */
export function updateProxy(id, patch = {}) {
  const cur = getProxyRow(id);
  if (!cur) throw notFound('代理不存在：' + id);

  const sets = [];
  const args = [];
  const set = (col, val) => { sets.push(col + ' = ?'); args.push(val); };

  if (patch.source !== undefined) set('source', requireEnum('source', patch.source, PROXY_SOURCES));
  if (patch.protocol !== undefined) set('protocol', requireEnum('protocol', patch.protocol, PROXY_PROTOCOLS));
  if (patch.host !== undefined) set('host', requireHost(patch.host));
  if (patch.port !== undefined) set('port', requirePort(patch.port));
  if (patch.username !== undefined) set('username', optionalText('username', patch.username, 200));
  if (patch.password !== undefined) set('password', optionalText('password', patch.password, 200));
  if (patch.bitProfileId !== undefined) set('bit_profile_id', optionalText('bitProfileId', patch.bitProfileId, 128));
  if (patch.country !== undefined) set('country', patch.country ? requireCountry(patch.country) : null);
  if (patch.expireAt !== undefined) set('expire_at', optionalExpireAt(patch.expireAt));
  if (patch.note !== undefined) set('note', optionalText('note', patch.note, 500));
  if (patch.enabled !== undefined) set('enabled', patch.enabled ? 1 : 0);

  if (!sets.length) throw invalidInput('[proxy] 没有可更新的字段');

  set('updated_at', new Date().toISOString());
  console.log('[write-manifest] UPDATE proxy SET ' + sets.map((s) => s.split(' = ')[0]).join(', ')
    + ' WHERE id = ' + Number(id) + ' @ ' + db.name);

  db.prepare('UPDATE proxy SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, Number(id));
  return getProxy(id);
}

/**
 * 续费：把过期时间往后推（对标截图「一键续费」）。
 *
 * 语义：以**当前过期时间与此刻的较大者**为基准累加，避免「已过期很久 + 续 30 天」
 *   反而比「今天过期 + 续 30 天」时间更早的反直觉结果。
 *
 * @param {number[]} ids
 * @param {number} days 天数（正整数）
 */
export function renewProxies(ids, days) {
  const list = normalizeIds(ids);
  const n = Number(days);
  if (!Number.isInteger(n) || n <= 0 || n > 3650) {
    throw invalidInput('[proxy] days 需 1..3650 的整数，收到 ' + JSON.stringify(days));
  }

  const now = Date.now();
  const ms = n * 24 * 60 * 60 * 1000;
  const nowIso = new Date(now).toISOString();
  const updatedAt = new Date(now).toISOString();

  console.log('[write-manifest] UPDATE proxy SET expire_at = max(expire_at, now) + ' + n
    + 'd WHERE id IN (' + list.join(',') + ') @ ' + db.name);

  const tx = db.transaction((rows) => {
    const out = [];
    for (const id of rows) {
      const cur = getProxyRow(id);
      if (!cur) throw notFound('代理不存在：' + id);
      const base = cur.expire_at ? Math.max(Date.parse(cur.expire_at), now) : now;
      const next = new Date(base + ms).toISOString();
      db.prepare('UPDATE proxy SET expire_at = ?, enabled = 1, updated_at = ? WHERE id = ?')
        .run(next, updatedAt, id);
      out.push(mapRow(db.prepare('SELECT * FROM proxy WHERE id = ?').get(id)));
    }
    return out;
  });

  return { days: n, records: tx(list), baseFrom: nowIso };
}

/** id 列表归一（去重、正整数、非空） */
function normalizeIds(ids) {
  if (!Array.isArray(ids) || !ids.length) {
    throw invalidInput('[proxy] ids 需非空数组');
  }
  const out = [];
  for (const raw of ids) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) {
      throw invalidInput('[proxy] ids 含非正整数：' + JSON.stringify(raw));
    }
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * 一键分配：把代理分给店铺（对标截图「一键分配」）。
 *
 * 两条硬规则（写在函数里，任何调用方绕不过去）：
 *   1. 一个店铺只能有 **1 个** 活跃代理（先解绑该店铺旧的，再绑新的）——
 *      否则「哪条 IP 在跑」不可判定，且会被平台看到同店多 IP 快速切换。
 *   2. 同一 /24 网段内活跃代理数 ≤ MAX_PER_SUBNET —— 超过即拒绝并指出是哪几条。
 *
 * @param {number[]} ids       要分配的代理
 * @param {string} mallId      目标店铺
 * @param {{allowSubnetOverflow?:boolean}} [opts]
 * @returns {{mallId:string, unassigned:number[], assigned:object[], warnings:string[]}}
 */
export function assignProxies(ids, mallId, opts = {}) {
  const list = normalizeIds(ids);
  const target = String(mallId ?? '').trim();
  if (!target) throw invalidInput('[proxy] mallId 必填');

  const warnings = [];
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    // 规则 1：该店铺已有的分配先解绑（一店一 IP）
    const previous = db.prepare('SELECT id FROM proxy WHERE assigned_mall_id = ?').all(target);
    const unassigned = previous.map((r) => r.id);

    // 当前活跃（未过期且已分配，且不含本次将要解绑的）——
    // /24 与 ASN 两个维度都用它，所以提到 if 外面，不在两个分支里各查一遍
    const active = db.prepare(
      'SELECT id, host, asn, assigned_mall_id, enabled, expire_at FROM proxy WHERE assigned_mall_id IS NOT NULL AND enabled = 1'
    ).all().filter((r) => !r.expire_at || Date.parse(r.expire_at) > Date.now())
      .filter((r) => !unassigned.includes(r.id));

    // 规则 2：网段占用检查（把「将分配」的也计入）
    if (!opts.allowSubnetOverflow) {
      const counts = new Map();
      for (const r of active) {
        const k = subnetKey(r.host);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      const incoming = new Map();
      for (const id of list) {
        const row = getProxyRow(id);
        if (!row) throw notFound('代理不存在：' + id);
        const k = subnetKey(row.host);
        incoming.set(k, (incoming.get(k) ?? 0) + 1);
      }
      const overflow = [];
      for (const [k, n] of incoming) {
        const used = counts.get(k) ?? 0;
        if (used + n > MAX_PER_SUBNET) overflow.push(`${k}（已用 ${used}，本次 +${n}，上限 ${MAX_PER_SUBNET}）`);
      }
      if (overflow.length) {
        const e = new Error(
          '[proxy] 网段超限，拒绝分配：' + overflow.join('；')
          + '。同一 /24 内活跃店铺过多会触发平台人工复审。'
        );
        e.code = 'SUBNET_OVERFLOW';
        e.detail = { overflow };
        throw e;
      }
    }

    // 规则 3（**提示，不阻塞**）：ASN 同源。
    // 云厂商常成段分配 —— 不同 /24 但同一 ASN 仍可能被平台归到一起，只按 /24 去重会漏掉。
    // 但不设硬上限：/24 的 3 是从行业惯例取的值，ASN 没有可引用的阈值；
    // 而且「同一家供应商给几个不同 /24」是常见且合理的采购方式，自己发明一个数字去拦人不合适。
    // 所以把数量和风险摆出来，判断留给使用者。
    const activeAsn = new Map();
    for (const r of active) if (r.asn) activeAsn.set(r.asn, (activeAsn.get(r.asn) ?? 0) + 1);
    const sameAsn = [];
    for (const id of list) {
      const row = getProxyRow(id);
      if (!row?.asn) continue;
      const used = activeAsn.get(row.asn) ?? 0;
      if (used > 0) sameAsn.push(`${row.asn}（已有 ${used} 条活跃，本次再分配 #${row.id}）`);
    }

    if (unassigned.length) {
      console.log('[write-manifest] UPDATE proxy SET assigned_mall_id = NULL WHERE id IN ('
        + unassigned.join(',') + ') @ ' + db.name);
      db.prepare(
        'UPDATE proxy SET assigned_mall_id = NULL, updated_at = ? WHERE id IN (' + unassigned.map(() => '?').join(',') + ')'
      ).run(now, ...unassigned);
    }

    console.log('[write-manifest] UPDATE proxy SET assigned_mall_id = ' + target
      + ' WHERE id IN (' + list.join(',') + ') @ ' + db.name);
    db.prepare(
      'UPDATE proxy SET assigned_mall_id = ?, updated_at = ? WHERE id IN (' + list.map(() => '?').join(',') + ')'
    ).run(target, now, ...list);

    const assigned = db.prepare('SELECT * FROM proxy WHERE id IN (' + list.map(() => '?').join(',') + ')')
      .all(...list).map(mapRow);
    return { mallId: target, unassigned, assigned, sameAsn };
  });

  const result = tx();
  if (list.length > 1) {
    warnings.push('一个店铺只应绑定 1 个代理，本次绑定了 ' + list.length + ' 个；排障时 "当前出口" 不可判定');
  }
  const expiredCount = result.assigned.filter((r) => r.expired).length;
  if (expiredCount) warnings.push('其中有 ' + expiredCount + ' 条已过期，不会生效');
  // ASN 同源只提示：同一家供应商的多个不同 /24 常属同一 ASN，这本身不是错，只是关联风险更高
  if (result.sameAsn?.length) {
    warnings.push('ASN 同源：' + result.sameAsn.join('；')
      + '。不同 /24 但同一 ASN 仍可能被平台归到一起，建议错开供应商或错开 ASN（此项只提示、不阻止分配）');
  }
  return { ...result, warnings };
}

/** 解绑（对标截图「移入到」的反向操作 / 释放回池） */
export function unassignProxies(ids) {
  const list = normalizeIds(ids);
  const now = new Date().toISOString();
  console.log('[write-manifest] UPDATE proxy SET assigned_mall_id = NULL WHERE id IN ('
    + list.join(',') + ') @ ' + db.name);
  const info = db.prepare(
    'UPDATE proxy SET assigned_mall_id = NULL, updated_at = ? WHERE id IN (' + list.map(() => '?').join(',') + ')'
  ).run(now, ...list);
  return { released: info.changes, ids: list };
}

/** 删除 */
/**
 * 池里**空闲且可用**的代理（供「一键分配店铺IP」用）。
 *
 * 「可用」的判定与 `proxyForMall` **逐条对齐**（enabled / 未过期 / 非占位 / 体检未挂）——
 * 否则会出现「自动挑了一条体检失败的绑上去」而调用方还以为成功了。
 * 排序用 id ASC（老资源先用）：不按延迟排，因为延迟只有体检过才有，会变成「体检过的优先」。
 */
export function listFreeProxies(limit = 200) {
  const nowIso = new Date().toISOString();
  return db.prepare(
    `SELECT * FROM proxy
     WHERE assigned_mall_id IS NULL AND enabled = 1
       AND host != ? AND port > 0
       AND (expire_at IS NULL OR expire_at > ?)
       AND (last_check_ok IS NULL OR last_check_ok = 1)
     ORDER BY id ASC LIMIT ?`
  ).all(PENDING_HOST, nowIso, Math.max(1, Number(limit) || 200)).map(mapRow);
}

/**
 * 一键分配：给每个还没有可用代理的店铺，从池里挑一条空闲代理绑上。
 *
 * 为什么放在库层：分配规则（一店一 IP、/24 上限）全在 `assignProxies` 里，
 * 这里只决定“挑谁”，规则不能绕 —— 所以仍然逐店调 `assignProxies`，
 * 它抛什么（如 SUBNET_OVERFLOW）就如实记进 `skipped`，**不静默跳过也不整批失败**。
 */
export function autoAssignProxies(mallIds) {
  const targets = (Array.isArray(mallIds) ? mallIds : [])
    .map((m) => String(m ?? '').trim()).filter(Boolean);
  if (!targets.length) throw invalidInput('[proxy] 缺少 mallIds');

  const assigned = [];
  const skipped = [];

  for (const mallId of targets) {
    if (proxyForMall(mallId)) { skipped.push({ mallId, reason: '该店铺已有可用代理' }); continue; }
    // 已绑定但不可用（停用/过期/占位/体检挂）不能当“没配过”——否则会再绑一条，
    // 旧的那条永远留在库里没人管，而“一店一 IP”也被绕过。
    const existing = proxyAssignment(mallId);
    if (existing.state === 'unavailable') {
      skipped.push({ mallId, reason: '已绑定但不可用：' + existing.reason });
      continue;
    }

    const free = listFreeProxies(1)[0];
    if (!free) { skipped.push({ mallId, reason: '池里没有空闲可用代理' }); continue; }

    try {
      assignProxies([free.id], mallId);
      // 带上体检状态：
      // 「未体检过」的代理按现有口径**算可用**（否则新买的永远启用不了），但让「一键分配」
      // 能把它报出来 —— 否则用户会莫名其妙地发现“配了代理就不能用了”（体检没过会 fail-closed）。
      assigned.push({
        mallId, proxyId: free.id, host: free.host, port: free.port, protocol: free.protocol,
        lastCheckOk: free.lastCheckOk ?? null, lastCheckedAt: free.lastCheckedAt ?? null,
      });
    } catch (e) {
      skipped.push({ mallId, reason: String(e?.message ?? e) });
    }
  }

  console.log('[write-manifest] 一键分配店铺IP：assigned=' + assigned.length + ' skipped=' + skipped.length
    + ' @ ' + DB_PATH);
  return { assigned, skipped };
}

export function deleteProxies(ids) {
  const list = normalizeIds(ids);
  console.log('[write-manifest] DELETE FROM proxy WHERE id IN (' + list.join(',') + ') @ ' + db.name);
  const info = db.prepare('DELETE FROM proxy WHERE id IN (' + list.map(() => '?').join(',') + ')')
    .run(...list);
  return { deleted: info.changes, ids: list };
}

/**
 * 归属维度占用概览：**双维度**（/24 网段 与 ASN）。
 *
 * 为什么加 ASN：知识库已点名「同运营商不同网段仍可能被关联」—— 云厂商常成段分配，
 * 只按 /24 去重会漏掉「不同 /24 但同一 ASN」这种情况。
 * 但 
 * **ASN 不设硬上限**：/24 的 3 是从行业惯例取的值，ASN 没有可引用的阈值，
 * 而且「同一供应商给多个不同 /24」是常见且合理的（自己发明一个数字去拦人不合适）。
 * 所以只把数量和风险摆出来，判由人做。
 */
export function groupUsage() {
  const nowIso = new Date().toISOString();
  const rows = db.prepare(
    `SELECT id, host, asn, assigned_mall_id FROM proxy
     WHERE assigned_mall_id IS NOT NULL AND enabled = 1 AND (expire_at IS NULL OR expire_at > ?)`
  ).all(nowIso);

  const subnets = new Map();
  const asns = new Map();
  const push = (map, key, keyName, r) => {
    if (!map.has(key)) map.set(key, { [keyName]: key, count: 0, mallIds: [], proxyIds: [] });
    const e = map.get(key);
    e.count += 1;
    e.mallIds.push(r.assigned_mall_id);
    e.proxyIds.push(r.id);
  };

  let asnUnknown = 0;
  for (const r of rows) {
    push(subnets, subnetKey(r.host), 'subnet', r);
    // 没体检过就没有 ASN —— 计入 asnUnknown，不归到任何 ASN 组（更不能当成“无风险”）
    if (r.asn) push(asns, r.asn, 'asn', r);
    else asnUnknown += 1;
  }

  return {
    maxPerSubnet: MAX_PER_SUBNET,
    subnets: [...subnets.values()].sort((a, b) => b.count - a.count),
    asns: [...asns.values()].sort((a, b) => b.count - a.count),
    asnUnknown,
  };
}

/** 网段占用概览（前端显示 / 分配前自检）—— 与 groupUsage 同一份计算，不另写一遍 */
export function subnetUsage() {
  const g = groupUsage();
  return {
    maxPerSubnet: g.maxPerSubnet,
    subnets: g.subnets,
    overflow: g.subnets.filter((e) => e.count > MAX_PER_SUBNET).map((e) => e.subnet),
  };
}

/**
 * 购买流程第一步：创建「待生效」的代理占位记录（对标竞品「购买IP」）。
 *
 * 为什么需要占位：竞品的购买是「先买后下发」——服务端分配 IP 需要时间，
 * 所以订单先落库，拿到 IP 后回填 host/port/user/pass。
 * 本工具没有真实供应商，因此占位记录保持 `host='<pending>'`，
 * 由人工或未来的供应商 API 在 `fulfillProxy` 里回填。
 *
 * 关键：**占位记录不参与分配**（`proxyForMall` 会排除 host 为占位值的行），
 * 避免「买了但没生效的代理」被误用后静默直连。
 *
 * @param {object} input
 * @param {number} input.qty
 * @param {string} input.country
 * @param {string} [input.note]
 */
export function createPendingProxies({ qty, country = null, note = null } = {}) {
  const n = Number(qty);
  if (!Number.isInteger(n) || n < 1 || n > 20) {
    throw invalidInput('[proxy] qty 需 1..20 的整数，收到 ' + JSON.stringify(qty));
  }
  const cc = country ? requireCountry(country) : null;
  const now = new Date().toISOString();
  const noteText = optionalText('note', note, 500);

  const ids = db.transaction(() => {
    const out = [];
    const stmt = db.prepare(
      `INSERT INTO proxy
         (source, protocol, host, port, username, password, bit_profile_id,
          assigned_mall_id, country, enabled, expire_at, note, created_by, created_at, updated_at)
       VALUES ('purchased', 'socks5h', ?, 0, NULL, NULL, NULL, NULL, ?, 0, NULL, ?, 'purchase', ?, ?)`
    );
    for (let i = 0; i < n; i++) {
      // host 用占位值，enabled=0：未回填真实信息前不可用，也不会被自动分配
      const info = stmt.run(PENDING_HOST, cc, noteText, now, now);
      out.push(info.lastInsertRowid);
    }
    return out;
  })();

  console.log('[write-manifest] 创建 ' + n + ' 条待生效代理（source=purchased, enabled=0）@ ' + db.name);
  return { ids, qty: n, country: cc };
}

/** 判断一条记录是否还没回填真实信息 */
export function isPending(row) {
  return !row || row.host === PENDING_HOST || !row.port;
}

/**
 * 回填真实代理信息（供应商下发后）。回填成功后代理才可用。
 * @param {number} id
 * @param {{host:string, port:number, username?:string, password?:string, protocol?:string}} info
 */
export function fulfillProxy(id, info = {}) {
  const row = getProxyRow(id);
  if (!row) throw notFound('代理不存在：' + id);
  if (row.source !== 'purchased') {
    throw invalidInput('[proxy] 只有 source=purchased 的占位记录需要回填，当前是 ' + row.source);
  }
  const host = requireHost(info.host);
  const port = requirePort(info.port);
  const protocol = info.protocol ? requireEnum('protocol', info.protocol, PROXY_PROTOCOLS) : row.protocol;
  const username = optionalText('username', info.username, 200);
  const password = optionalText('password', info.password, 200);
  const now = new Date().toISOString();

  console.log('[write-manifest] 回填代理 #' + Number(id) + ' host=' + host + ':' + port
    + ' auth=' + (username ? 'yes' : 'no') + ' @ ' + db.name);
  db.prepare(
    'UPDATE proxy SET host = ?, port = ?, protocol = ?, username = ?, password = ?, enabled = 1, updated_at = ? WHERE id = ?'
  ).run(host, port, protocol, username, password, now, Number(id));
  return getProxy(id);
}

/**
 * 写回体检结果（健康巡检 F4）。
 *
 * 一条铁律：**`country` 只在原本为空时用实测值回填，绝不覆盖用户显式选择。**
 * 国家决定指纹的时区/语言（`countryFromProxy` → `deriveFingerprint`），
 * 悄悄改它等于替用户改了指纹口径 —— 那是不能替用户做的决定。
 *
 * @param {number} id
 * @param {object} result probeProxyQuality() 的返回值
 */
export function recordProxyHealth(id, result = {}) {
  const row = getProxyRow(id);
  if (!row) throw notFound('代理不存在：' + id);

  const now = new Date().toISOString();
  const ok = !!result.ok;
  const sets = [];
  const args = [];
  const set = (col, val) => { sets.push(col + ' = ?'); args.push(val); };

  set('last_checked_at', now);
  set('last_check_ok', ok ? 1 : 0);
  set('last_check_error', ok ? null : String(result.error ?? '未知原因').slice(0, 300));
  if (ok) {
    set('exit_ip', optionalText('exitIp', result.ip, 64));
    set('asn', optionalText('asn', result.asn, 32));
    set('ip_type', optionalText('ipType', result.ipType, 16));
    set('latency_ms', Number.isFinite(result.latencyMs) ? Math.round(result.latencyMs) : null);
    // 只回填空值；且实测国家非法（非两位码）时宁可不写，不让一次体检写回把整条记录搞坏
    const cc = result.country == null ? '' : String(result.country).trim().toUpperCase();
    if (!row.country && /^[A-Z]{2}$/.test(cc)) set('country', cc);
  }
  set('updated_at', now);

  console.log('[write-manifest] UPDATE proxy SET ' + sets.map((s) => s.split(' = ')[0]).join(', ')
    + ' WHERE id = ' + Number(id) + ' @ ' + db.name);
  db.prepare('UPDATE proxy SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, Number(id));
  return getProxy(id);
}

/** 统计（前端 tab 上的数字） */
/**
 * 池子统计（
 * @param {object} [q] 与 `listProxies` **同一套筛选**。
 *
 * 为什么必须带筛选：这些数字是「**当前视图**的汇总」，跟列表一起显示。
 * 曾经它们是全池口径，于是按「已分配账号=某店」筛出空列表时，
 * 标签还显示「正常 2 / 共 2」—— 用户看到的是「说有 2 条却一条都不显示」，跟坏了一样。
 *
 * 注：`subnetUsage()` / `groupUsage()` **故意保持全池口径** —— 它们表达的是分配上限
 *     （同一 /24 活跃代理数 ≤ MAX_PER_SUBNET）与归属维度，本就该跨筛选成立。
 */
export function proxyStats(q = {}) {
  const { tail, args } = buildProxyWhere(q);
  const nowIso = new Date().toISOString();
  /** 在筛选条件之上再叠一个条件（extra 为空就是纯筛选口径） */
  const one = (extra = null, ...extraArgs) => {
    const clause = extra ? (tail ? tail + ' AND ' + extra : ' WHERE ' + extra) : tail;
    return db.prepare('SELECT COUNT(*) AS n FROM proxy' + clause).get(...args, ...extraArgs).n;
  };
  return {
    total: one(),
    normal: one('enabled = 1 AND (expire_at IS NULL OR expire_at > ?)', nowIso),
    expired: one('expire_at IS NOT NULL AND expire_at <= ?', nowIso),
    disabled: one('enabled = 0'),
    assigned: one('assigned_mall_id IS NOT NULL'),
    bySource: {
      manual: one("source = 'manual'"),
      bit: one("source = 'bit'"),
    },
  };
}

// import 期一次（与 db.mjs 的 ensureXxx 同插入点口径：任何读路径之前结构就绪）
ensureProxyTable();

export { db as proxyDb, DB_PATH as PROXY_DB_PATH };
