/**
 * SKC 备图台账
 *
 * 解决的事：订单的 SKU 和本地图片本来对不上，出单时才发现图还是老图案。
 * 这里把「SKC ↔ 本地图片 ↔ 订单/SKU ↔ 套图产物」记下来，并给一个可信的「是否已替换」状态。
 *
 * 三条设计原则（都是踩坑换来的）：
 *   1. **删图片不删记录**：本地文件没了只把 asset 标 missing，SKC 主记录保留 ——
 *      否则删一个文件就把「这个 SKC 还没替换」的历史线索一起丢了。
 *   2. **状态不能只靠手点**：`replaced_verified` 要求该 SKC 的套图产物真实存在，
 *      且生成时间晚于原图和最近出单，避免「点了已替换但其实没做」。
 *   3. **只认地垫**：黑名单先拦（杯垫/鼠标垫/瑜伽垫/汽车脚垫…），白名单命中，
 *      再用尺寸兜底，防止把别的品类混进台账。
 */
import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve('data');
const DB_PATH = process.env.TEMU_DB_PATH ? path.resolve(process.env.TEMU_DB_PATH) : path.join(DATA_DIR, 'temu.db');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(DB_PATH);

db.exec(`
CREATE TABLE IF NOT EXISTS skc_ledger (
  skc_id           TEXT PRIMARY KEY,
  shop_id          TEXT,
  category_hit     TEXT,
  replaced_status  TEXT NOT NULL DEFAULT 'unreplaced',
  replaced_at      INTEGER,
  last_order_at    INTEGER,
  updated_at       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skc_assets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  skc_id        TEXT NOT NULL,
  file_key      TEXT NOT NULL,
  local_path    TEXT NOT NULL,
  file_sha256   TEXT,
  file_mtime    INTEGER,
  asset_status  TEXT NOT NULL DEFAULT 'active',
  checked_at    INTEGER,
  UNIQUE (skc_id, file_key)
);
CREATE TABLE IF NOT EXISTS skc_sku_bindings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  skc_id        TEXT NOT NULL,
  order_id      TEXT,
  sku_id        TEXT,
  spec_raw      TEXT,
  size_cm_max   REAL,
  quantity      INTEGER NOT NULL DEFAULT 0,
  mockup_path   TEXT,
  mockup_mtime  INTEGER,
  job_state     TEXT NOT NULL DEFAULT 'idle',
  UNIQUE (skc_id, sku_id, order_id)
);
CREATE INDEX IF NOT EXISTS idx_skc_assets_skc ON skc_assets(skc_id);
CREATE INDEX IF NOT EXISTS idx_skc_bindings_skc ON skc_sku_bindings(skc_id);
`);

// 老库补列：CREATE TABLE IF NOT EXISTS 不会给已存在的表加字段，
// 而 quantity 是后加的（用于按件数排优先级），所以单独 ALTER 一次。
{
  const cols = db.prepare('PRAGMA table_info(skc_sku_bindings)').all().map((c) => c.name);
  if (!cols.includes('quantity')) {
    db.exec('ALTER TABLE skc_sku_bindings ADD COLUMN quantity INTEGER NOT NULL DEFAULT 0');
  }
}

/* ── 地垫判定 ───────────────────────────────────────────── */
const BLACK = ['杯垫', '鼠标垫', '瑜伽垫', '宠物垫', '汽车脚垫', '手机壳', '贴纸', '挂画', '抱枕', '袜子', '鞋垫', '桌垫', 'coaster', 'mouse pad', 'yoga mat', 'car mat', 'pillow'];
const WHITE = ['地垫', '门垫', '地毯', '浴室垫', '厨房垫', '入户垫', 'door mat', 'floor mat', 'rug', 'bath mat', 'kitchen mat', 'mat'];

/** 规格里能认出常见地垫尺寸（厘米），用于类目模糊时兜底 */
const MAT_SIZES = [[40, 60], [45, 75], [50, 80], [60, 90], [80, 120], [80, 160], [90, 150], [100, 150], [120, 160]];

export function matHintOf(text) {
  const s = String(text ?? '').toLowerCase();
  if (!s) return null;
  for (const b of BLACK) if (s.includes(b.toLowerCase())) return null;
  const hit = WHITE.find((w) => s.includes(w.toLowerCase()));
  if (hit) return hit;
  // 尺寸兜底：长边 40~240cm 且短边 >= 35cm
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*[*x×]\s*(\d+(?:\.\d+)?)/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (!a || !b) continue;
    const long = Math.max(a, b);
    const short = Math.min(a, b);
    if (long >= 40 && long <= 240 && short >= 35) return '尺寸兜底';
  }
  return null;
}

const now = () => Date.now();

function sha256Of(abs) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } catch { return null; }
}

/* ── 写入 ───────────────────────────────────────────────── */

/**
 * 拉取完成后登记：orders 来自 taojin-client 的 pickOrder，images 来自 index.images。
 * 只登记地垫（matHintOf 命中），其余直接忽略并计数返回，方便界面上说明「为什么少了」。
 */
export function registerPull({ orders = [], images = [], dir = 'data/taojin/last', shopId = null } = {}) {
  const ts = now();
  let skippedNonMat = 0;
  let skcCount = 0;
  let assetCount = 0;
  let bindCount = 0;

  const insertLedger = db.prepare(`
    INSERT INTO skc_ledger (skc_id, shop_id, category_hit, replaced_status, last_order_at, updated_at)
    VALUES (@skc, @shop, @hit, 'unreplaced', @lastOrderAt, @ts)
    ON CONFLICT(skc_id) DO UPDATE SET
      shop_id = COALESCE(excluded.shop_id, skc_ledger.shop_id),
      category_hit = COALESCE(excluded.category_hit, skc_ledger.category_hit),
      last_order_at = MAX(COALESCE(skc_ledger.last_order_at, 0), excluded.last_order_at),
      updated_at = excluded.updated_at
  `);

  const upsertAsset = db.prepare(`
    INSERT INTO skc_assets (skc_id, file_key, local_path, file_sha256, file_mtime, asset_status, checked_at)
    VALUES (@skc, @key, @p, @sha, @mtime, 'active', @ts)
    ON CONFLICT(skc_id, file_key) DO UPDATE SET
      local_path = excluded.local_path,
      file_sha256 = excluded.file_sha256,
      file_mtime = excluded.file_mtime,
      asset_status = 'active',
      checked_at = excluded.checked_at
  `);

  const upsertBinding = db.prepare(`
    INSERT INTO skc_sku_bindings (skc_id, order_id, sku_id, spec_raw, size_cm_max, quantity, job_state)
    VALUES (@skc, @order, @sku, @spec, @cm, @qty, 'idle')
    ON CONFLICT(skc_id, sku_id, order_id) DO UPDATE SET
      spec_raw = excluded.spec_raw,
      size_cm_max = excluded.size_cm_max,
      quantity = excluded.quantity
  `);

  const tx = db.transaction(() => {
    for (const o of orders) {
      const skc = String(o?.skcId ?? '').trim();
      if (!skc) continue;
      const hint = matHintOf(`${o.title ?? ''} ${o.category ?? ''}`);
      if (!hint) { skippedNonMat += 1; continue; }
      insertLedger.run({ skc, shop: shopId, hit: hint, lastOrderAt: ts, ts });
      upsertBinding.run({
        skc, order: String(o.id ?? o.orderNo ?? ''), sku: String(o.skuId ?? ''),
        spec: String(o.title ?? '').slice(0, 120), cm: null,
        qty: Number(o.quantity) > 0 ? Math.round(Number(o.quantity)) : 0,
      });
      bindCount += 1;
    }

    for (const im of images) {
      const skc = String(im?.skcId ?? '').trim();
      if (!skc) continue;
      // 图片记录本身通常没有标题，靠文件名判类目会全部漏掉。
      // 只要该 SKC 已经因为订单命中过地垫白名单，就直接认 —— 图跟着订单走。
      const known = db.prepare('SELECT 1 AS ok FROM skc_ledger WHERE skc_id = ?').get(skc);
      const hint = known ? 'skc 已命中' : matHintOf(`${im?.file ?? ''} ${im?.title ?? ''}`);
      if (!hint) { skippedNonMat += 1; continue; }
      const abs = path.resolve(dir, im.file);
      const mtime = fs.existsSync(abs) ? fs.statSync(abs).mtimeMs : null;
      insertLedger.run({ skc, shop: shopId, hit: hint, lastOrderAt: ts, ts });
      upsertAsset.run({ skc, key: String(im.file).toLowerCase(), p: abs, sha: sha256Of(abs), mtime, ts });
      assetCount += 1;
    }
    skcCount = db.prepare('SELECT COUNT(*) AS n FROM skc_ledger').get().n;
  });
  tx();
  return { skcTotal: skcCount, assets: assetCount, bindings: bindCount, skippedNonMat };
}

/** 巡检本地文件：不存在就软失效（不删记录） */
export function syncMissingAssets() {
  const rows = db.prepare("SELECT id, local_path FROM skc_assets WHERE asset_status = 'active'").all();
  const upd = db.prepare("UPDATE skc_assets SET asset_status = 'missing', checked_at = ? WHERE id = ?");
  let missing = 0;
  const ts = now();
  db.transaction(() => {
    for (const r of rows) {
      if (!fs.existsSync(r.local_path)) { upd.run(ts, r.id); missing += 1; }
    }
  })();
  return { checked: rows.length, missing };
}

/**
 * 标记是否已替换。
 * `replaced_verified` 需要产物校验：任一 SKU 的 mockup 存在且比原图和最近出单都新。
 * 不满足就降级成 `replaced_unverified`，并在返回里说明原因 —— 不假装成功。
 */
export function setReplacedStatus(skcId, want) {
  const skc = String(skcId ?? '').trim();
  const row = db.prepare('SELECT * FROM skc_ledger WHERE skc_id = ?').get(skc);
  if (!row) throw new Error('台账里没有该 SKC：' + skc);

  const assets = db.prepare("SELECT * FROM skc_assets WHERE skc_id = ? AND asset_status = 'active'").all(skc);
  const binds = db.prepare('SELECT * FROM skc_sku_bindings WHERE skc_id = ?').all(skc);
  const newestAsset = assets.reduce((m, a) => Math.max(m, a.file_mtime ?? 0), 0);
  const fresh = binds.filter((b) => b.mockup_path && fs.existsSync(b.mockup_path)
    && (b.mockup_mtime ?? 0) >= newestAsset && (b.mockup_mtime ?? 0) >= (row.last_order_at ?? 0));

  const ts = now();
  let status = want;
  let note = null;
  if (want === 'replaced' || want === 'replaced_verified') {
    if (!binds.length) { status = 'replaced_unverified'; note = '该 SKC 还没有关联 SKU'; }
    else if (!fresh.length) { status = 'replaced_unverified'; note = '未检测到最新的套图产物（可能还没套或产物比原图旧）'; }
    else status = 'replaced_verified';
  } else if (want === 'unreplaced') {
    status = 'unreplaced';
  }
  db.prepare('UPDATE skc_ledger SET replaced_status = ?, replaced_at = ?, updated_at = ? WHERE skc_id = ?')
    .run(status, status === 'unreplaced' ? null : ts, ts, skc);
  return { ok: true, skc, status, note, freshMockups: fresh.length };
}

/* ── 读取 ───────────────────────────────────────────────── */

export function listLedger({ filter = 'all', q = '' } = {}) {
  const where = [];
  const params = {};
  if (q) { where.push('l.skc_id LIKE @q'); params.q = `%${q}%`; }
  if (filter === 'unreplaced') where.push("l.replaced_status = 'unreplaced'");
  if (filter === 'verified') where.push("l.replaced_status = 'replaced_verified'");
  if (filter === 'missing') where.push('EXISTS (SELECT 1 FROM skc_assets a WHERE a.skc_id = l.skc_id AND a.asset_status = \'missing\')');
  const sql = `
    SELECT l.*,
      (SELECT COUNT(*) FROM skc_assets a WHERE a.skc_id = l.skc_id AND a.asset_status = 'active') AS assetsActive,
      (SELECT COUNT(*) FROM skc_assets a WHERE a.skc_id = l.skc_id AND a.asset_status = 'missing') AS assetsMissing,
      (SELECT COUNT(*) FROM skc_sku_bindings b WHERE b.skc_id = l.skc_id) AS skuCount,
      (SELECT COALESCE(SUM(b.quantity), 0) FROM skc_sku_bindings b WHERE b.skc_id = l.skc_id) AS totalQty
    FROM skc_ledger l
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY
      CASE l.replaced_status WHEN 'unreplaced' THEN 0 ELSE 1 END,
      totalQty DESC,
      l.updated_at DESC
    LIMIT 500`;
  return db.prepare(sql).all(params);
}

/**
 * 规范化 SKC。
 *
 * 为什么必须做：从网页复制出来的编号经常带不可见字符 ——
 * 零宽空格(​)、BOM(﻿)、全角数字、首尾空白。
 * 它们肉眼完全看不出区别，但字符串比较不相等，于是同一个 SKC 会被当成新的登记第二遍，
 * 台账里就出现两条一模一样的记录（实测：带 ​ 的会被判为新增）。
 *
 * @param {unknown} raw
 * @returns {string} 规整后的 SKC，可能为空串
 */
export function normalizeSkc(raw) {
  let v = String(raw ?? '');
  // 全角 ASCII（数字/字母/常见符号）→ 半角：ＦＦ０１ 这种全角编号很常见
  v = v.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  v = v.replace(/　/g, ' ');       // 全角空格
  v = v.replace(/[\s​-‍﻿]/g, ''); // 空白 + 零宽字符
  return v.trim();
}

/**
 * 手动登记一个/一批 SKC（从卖家中心复制过来）。
 *
 * 存在的意义：自动登记只在「拉订单图」时发生，而实际场景是——
 * 在后台看到某个 SKC，想先记下来"这个要改图"，否则过一会儿就忘了。
 *
 * 返回值必须能直接回答「要不要动手」：
 *   · isNew=true            → 第一次存，待处理
 *   · isNew=false + 已改图  → 之前处理过，可以跳过
 *   · isNew=false + 未改图  → 之前存过但没处理完，得继续
 *
 * @param {string[]} skcIds 一批 SKC（已去空、已去重由调用方保证顺序无关）
 * @returns {{added:object[], existed:object[]}}
 */
export function addSkcs(skcIds) {
  const list = Array.isArray(skcIds) ? skcIds : [];
  const ts = now();
  const added = [];
  const existed = [];

  const findOne = db.prepare('SELECT * FROM skc_ledger WHERE skc_id = ?');
  const insertOne = db.prepare(`
    INSERT INTO skc_ledger (skc_id, shop_id, category_hit, replaced_status, last_order_at, updated_at)
    VALUES (?, NULL, NULL, 'unreplaced', NULL, ?)
  `);

  db.transaction(() => {
    for (const raw of list) {
      const skc = normalizeSkc(raw);
      if (!skc) continue;
      const hit = findOne.get(skc);
      if (hit) {
        existed.push({
          skcId: skc,
          status: hit.replaced_status,
          handled: hit.replaced_status === 'replaced_verified',
          replacedAt: hit.replaced_at,
        });
      } else {
        insertOne.run(skc, ts);
        added.push({ skcId: skc, status: 'unreplaced' });
      }
    }
  })();

  return { added, existed };
}

export function listSkus(skcId) {
  return db.prepare('SELECT * FROM skc_sku_bindings WHERE skc_id = ? ORDER BY size_cm_max DESC').all(String(skcId ?? ''));
}

export function ledgerStats() {
  const one = (sql) => db.prepare(sql).get()?.n ?? 0;
  return {
    skc: one('SELECT COUNT(*) AS n FROM skc_ledger'),
    unreplaced: one("SELECT COUNT(*) AS n FROM skc_ledger WHERE replaced_status = 'unreplaced'"),
    verified: one("SELECT COUNT(*) AS n FROM skc_ledger WHERE replaced_status = 'replaced_verified'"),
    missingAssets: one("SELECT COUNT(*) AS n FROM skc_assets WHERE asset_status = 'missing'"),
  };
}
