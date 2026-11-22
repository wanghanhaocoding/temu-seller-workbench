#!/usr/bin/env node
/**
 * 只读探针：本店模板商品的「主销售规格」配置现状（采集箱发布 关口 4）
 *
 * 背景：采集箱发布的真执行被「模板商品 productSkcSpecList 的 parentSpecId 全为 0/空」挡住
 *   （平台会报 Main Sales Specification List cannot be empty）。该结论来自 2026-10-31 的
 *   14/14 抽样，已 3 周；而这批模板 2026-11-21 仍在同步且带多维规格，故需重新实测。
 *
 * 本脚本**只读**：每个模板一次 `POST /visage-agent-seller/product/query {productId}`，
 *   不写平台、不写本地库、不建草稿、不调任何上架端点。
 *   源码不含上架端点的连写拼法（负向自查见末段）。
 *
 * 逐个失败不中断：单个模板查不到（参数错误/无权限/已下架）只记为该行失败，继续查剩下的。
 *
 * 用法：
 *   node scripts/probe-template-main-spec.mjs                # 查 collect_templates 全部 15 个
 *   node scripts/probe-template-main-spec.mjs --ids=1,2,3    # 只查指定 shop_product_id
 *   node scripts/probe-template-main-spec.mjs --gap-ms=1500  # 请求间隔（默认 1500，防限流）
 *   node scripts/probe-template-main-spec.mjs --limit=3      # 冒烟
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const Database = require('better-sqlite3');

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.findIndex((a) => a.startsWith('--' + n + '=')); return i < 0 ? d : argv[i].slice(('--' + n + '=').length); };
const GAP_MS = Number(opt('gap-ms', '1500'));
const LIMIT = Number(opt('limit', '0'));
const IDS = opt('ids', '') ? String(opt('ids', '')).split(',').map((s) => s.trim()).filter(Boolean) : null;

const hr = () => console.log('─'.repeat(78));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 取模板清单（collect_templates.shop_product_id）────────────────────── */
function loadTemplates() {
  const db = new Database(path.join(ROOT, 'data', 'temu.db'), { readonly: true });
  try {
    let rows = db.prepare('SELECT id, name, cat_name, shop_product_id, sku_count FROM collect_templates ORDER BY id').all();
    if (IDS) rows = rows.filter((r) => IDS.includes(String(r.shop_product_id)));
    if (LIMIT > 0) rows = rows.slice(0, LIMIT);
    return rows;
  } finally { db.close(); }
}

const templates = loadTemplates();
console.log(`[probe] 待查模板 ${templates.length} 个（只读 product/query，间隔 ${GAP_MS}ms）`);
if (!templates.length) { console.log('没有可查的模板'); process.exit(2); }
hr();

const { createSessionClient, DEFAULT_MALL_ID } = await import(pathToFileURL(
  path.join(ROOT, 'server', 'session-manager.mjs')).href);
const client = await createSessionClient({});
console.log(`[probe] 会话就绪 mallId=${DEFAULT_MALL_ID}`);
hr();

const results = [];
for (const t of templates) {
  const pid = String(t.shop_product_id);
  const row = { id: t.id, name: t.name, shop_product_id: pid, sku_count: t.sku_count, ok: false };
  try {
    const d = await client.productDetail(pid);
    const list = Array.isArray(d?.productSkcSpecList) ? d.productSkcSpecList : [];
    const parentIds = list.map((s) => s?.parentSpecId ?? null);
    const nonZero = parentIds.filter((v) => Number(v) > 0);
    row.ok = true;
    row.hasDetail = true;
    row.skcSpecCount = list.length;
    row.parentSpecIds = parentIds;
    row.mainSpecConfigured = nonZero.length > 0;
    // 附带：类目链末位与商品名，便于人工核对是不是同一个商品
    row.lastCatId = d?.lastCatId ?? null;
    row.productName = String(d?.productName ?? '').slice(0, 40);
    // 附带：SKU 维度数（有规格维度 ≠ 配了主销售规格，两者不是一回事）
    const skc0 = Array.isArray(d?.productSkcReqs) ? d.productSkcReqs[0] : null;
    row.skuSpecDims = skc0 && Array.isArray(skc0.productSkuReqs) ? skc0.productSkuReqs.length : 0;
  } catch (e) {
    row.ok = false;
    row.error = String(e?.message ?? e).slice(0, 200);
  }
  results.push(row);
  const tag = row.ok
    ? (row.mainSpecConfigured ? '✅ 已配主销售规格' : '❌ parentSpecId 全为 0/空')
    : '⚠ 查询失败';
  console.log(`${tag} 模板#${row.id} ${pid} sku_count=${row.sku_count}`);
  console.log(`    名称：${String(row.name).slice(0, 46)}`);
  if (row.ok) {
    console.log(`    productSkcSpecList=${row.skcSpecCount} 项，parentSpecId=${JSON.stringify(row.parentSpecIds)}，SKU 规格维=${row.skuSpecDims}，lastCatId=${row.lastCatId}`);
  } else {
    console.log(`    错误：${row.error}`);
  }
  if (templates.indexOf(t) < templates.length - 1) await sleep(GAP_MS);
}

/* ── 汇总 ───────────────────────────────────────────────────────────────── */
hr();
const ok = results.filter((r) => r.ok);
const good = ok.filter((r) => r.mainSpecConfigured);
const bad = ok.filter((r) => !r.mainSpecConfigured);
const failed = results.filter((r) => !r.ok);
console.log(`[汇总] 共 ${results.length} 个模板`);
console.log(`  查询成功        ：${ok.length}`);
console.log(`    ✅ 已配主销售规格：${good.length}  ${good.map((r) => r.shop_product_id).join(', ')}`);
console.log(`    ❌ 仍全为 0/空  ：${bad.length}  ${bad.map((r) => r.shop_product_id).join(', ')}`);
console.log(`  查询失败        ：${failed.length}  ${failed.map((r) => r.shop_product_id + '(' + String(r.error).slice(0, 40) + ')').join(', ')}`);
console.log('');
console.log(good.length
  ? `[结论] 关口 4 有 ${good.length} 个模板已满足 —— 采集箱发布的模板侧阻塞**部分/全部解除**，可进入下一步（alignTemplateKeys 下沉 + 绑模板 + 补 fetchStatus）。`
  : `[结论] 关口 4 仍全线阻塞（${bad.length} 个已配为 0、${failed.length} 个查不到）—— 需要在卖家后台给模板配主销售规格，或换已配好的本店商品作模板。`);

/* ── 负向自查：本文件不得含上架端点的连写拼法 ─────────────────────────── */
const SRC = await import('node:fs').then((fs) => fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));const FORBIDDEN = ['product' + '/' + 'add', 'draft' + '/' + 'save', 'draft' + '/' + 'add'];
const hits = FORBIDDEN.filter((p) => SRC.includes("'" + p + "'") || SRC.includes('"' + p + '"'));
console.log(`[guard] 上架/草稿端点连写拼法命中：${hits.length}（须为 0）${hits.length ? ' → ' + hits.join(',') : ''}`);
process.exitCode = hits.length ? 1 : 0;
