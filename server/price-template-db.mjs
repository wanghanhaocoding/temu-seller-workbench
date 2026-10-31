/**
 * 核价模板存储
 *
 * 模板结构（参照原工具「编辑模板」弹窗）：
 *   name                 模板名称
 *   templateProductId    参照商品 ID
 *   category             类别（自动从参照商品带出）
 *   strategyType         fixed（固定值）/ percent（百分比）
 *   matchRules           匹配规则 JSON
 *   sizes[]              按尺码的价格表
 *     sizeName           尺码名，如 40cmX60cm
 *     reduction          降价策略（元，单位分）
 *     count              核价次数
 *     acceptPrice        核价接受价（分）
 *     floorPrice         核价底价（分）
 */

import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';

const DATA_DIR = path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'price-templates.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS price_template (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  template_product_id INTEGER,
  template_goods_id   INTEGER,
  template_product_name TEXT,
  category            TEXT,
  strategy_type       TEXT NOT NULL DEFAULT 'fixed',   -- fixed | percent
  reduction_value     INTEGER NOT NULL DEFAULT 0,       -- 全局降价（分或百分比）
  match_rules         TEXT,                             -- JSON
  enabled             INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS price_template_size (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id   INTEGER NOT NULL,
  size_name     TEXT NOT NULL,
  reduction     INTEGER NOT NULL DEFAULT 0,
  count         INTEGER NOT NULL DEFAULT 1,
  accept_price  INTEGER NOT NULL DEFAULT 0,
  floor_price   INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (template_id) REFERENCES price_template(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_size_tpl ON price_template_size(template_id);
`);

const now = () => new Date().toISOString();

/** 新建模板 */
export function createTemplate({ name, templateProductId, templateGoodsId, templateProductName, category, strategyType, reductionValue, matchRules, sizes }) {
  const t = now();
  const info = db.prepare(`
    INSERT INTO price_template
      (name, template_product_id, template_goods_id, template_product_name, category,
       strategy_type, reduction_value, match_rules, created_at, updated_at)
    VALUES
      (@name, @tpid, @tgid, @tpname, @category, @stype, @rval, @mrules, @t, @t)
  `).run({
    name: name ?? '未命名模板',
    tpid: templateProductId ?? null,
    tgid: templateGoodsId ?? null,
    tpname: templateProductName ?? '',
    category: category ?? '',
    stype: strategyType ?? 'fixed',
    rval: Number(reductionValue) || 0,
    mrules: JSON.stringify(matchRules ?? {}),
    t,
  });
  const id = info.lastInsertRowid;
  if (Array.isArray(sizes) && sizes.length) replaceSizes(id, sizes);
  return getTemplate(id);
}

/** 替换尺码表 */
export function replaceSizes(templateId, sizes) {
  db.prepare('DELETE FROM price_template_size WHERE template_id = ?').run(templateId);
  const ins = db.prepare(`
    INSERT INTO price_template_size (template_id, size_name, reduction, count, accept_price, floor_price)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction((list) => {
    for (const s of list) {
      ins.run(
        templateId,
        s.sizeName ?? '',
        Number(s.reduction) || 0,
        Number(s.count) || 1,
        Number(s.acceptPrice) || 0,
        Number(s.floorPrice) || 0,
      );
    }
  });
  tx(sizes);
}

/** 更新模板 */
export function updateTemplate(id, patch) {
  const cur = getTemplate(id);
  if (!cur) throw new Error('模板不存在');
  db.prepare(`
    UPDATE price_template SET
      name = @name, template_product_id = @tpid, template_goods_id = @tgid,
      template_product_name = @tpname, category = @category,
      strategy_type = @stype, reduction_value = @rval, match_rules = @mrules,
      enabled = @enabled, updated_at = @t
    WHERE id = @id
  `).run({
    id,
    name: patch.name ?? cur.name,
    tpid: patch.templateProductId ?? cur.templateProductId,
    tgid: patch.templateGoodsId ?? cur.templateGoodsId,
    tpname: patch.templateProductName ?? cur.templateProductName,
    category: patch.category ?? cur.category,
    stype: patch.strategyType ?? cur.strategyType,
    rval: patch.reductionValue ?? cur.reductionValue,
    mrules: JSON.stringify(patch.matchRules ?? cur.matchRules ?? {}),
    enabled: patch.enabled != null ? (patch.enabled ? 1 : 0) : (cur.enabled ? 1 : 0),
    t: now(),
  });
  if (Array.isArray(patch.sizes)) replaceSizes(id, patch.sizes);
  return getTemplate(id);
}

export function deleteTemplate(id) {
  db.prepare('DELETE FROM price_template_size WHERE template_id = ?').run(id);
  return db.prepare('DELETE FROM price_template WHERE id = ?').run(id).changes;
}

export function getTemplate(id) {
  const r = db.prepare('SELECT * FROM price_template WHERE id = ?').get(id);
  if (!r) return null;
  return mapTemplate(r);
}

export function listTemplates() {
  return db.prepare('SELECT * FROM price_template ORDER BY id DESC').all().map(mapTemplate);
}

function mapTemplate(r) {
  const sizes = db.prepare('SELECT * FROM price_template_size WHERE template_id = ? ORDER BY id').all(r.id);
  return {
    id: r.id,
    name: r.name,
    templateProductId: r.template_product_id,
    templateGoodsId: r.template_goods_id,
    templateProductName: r.template_product_name,
    category: r.category,
    strategyType: r.strategy_type,
    reductionValue: r.reduction_value,
    matchRules: safeParse(r.match_rules),
    enabled: !!r.enabled,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    sizes: sizes.map((s) => ({
      sizeName: s.size_name,
      reduction: s.reduction,
      count: s.count,
      acceptPrice: s.accept_price,
      floorPrice: s.floor_price,
    })),
  };
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

export { db };
