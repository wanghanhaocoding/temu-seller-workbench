#!/usr/bin/env node
/**
 * 只读探针：本店模板商品的「主销售规格」配置现状（采集箱发布 关口 4）
 *
 * 背景：采集箱发布的真执行曾被「模板商品 productSkcSpecList 的 parentSpecId 全为 0/空」挡住
 *   （平台报 Main Sales Specification List cannot be empty）。该结论来自 2026-10-31 的 14/14 抽样；
 *   2026-11-19 重新实测仍是 14/14 全 0，但合并层已改为原样透传（8ba4917），故此形态**不再构成阻塞**。
 *   本脚本的职责从此是「如实记录模板侧形态」，并为「平台是否接受全 0 条目」的真机复核留参照。
 *
 * 字段位置（2026-11-19 实测）：规格不在顶层 —— productSkcSpecList 嵌在 productSkcList[0] 内，
 *   SKU 级规格在 productSkuList[i].productSkuSpecList；类目取 categories.cat1..catN 最深的非 0 项。
 *
 * 本脚本**只读**：每个模板一次 `POST /visage-agent-seller/product/query {productId}`，
 *   不写平台、不写本地库、不建草稿、不调任何上架端点。
 *   源码不含上架端点的连写拼法（负向自查见末段）。
 *
 * 逐个失败不中断：单个模板查不到（参数错误/无权限/已下架）只记为该行失败，继续查剩下的。
 *
 * 用法：
 *   node scripts/probe-template-main-spec.mjs                # 查 collect_templates 全部模板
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

/** /product/query 的类目是 categories.cat1..catN（cat6+ 常为 catId=0 的空位），取最深层 catId>0 的那个 */
function lastCatIdOf(categories) {
  if (!categories || typeof categories !== 'object') return null;
  let last = null;
  for (let i = 1; i <= 10; i += 1) {
    const c = categories['cat' + i];
    if (c && Number(c.catId) > 0) last = Number(c.catId);
  }
  return last;
}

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
    // 字段位置按 /product/query 实测返回体（2026-11-19）：productSkcSpecList 嵌在 productSkcList[0] 内，
    // 没有顶层 productSkcSpecList / lastCatId / productSkcReqs —— 读错位置会把「字段不存在」误报成「0 项、全 0」。
    const skcs = Array.isArray(d?.productSkcList) ? d.productSkcList : [];
    const skc0 = skcs[0] ?? null;
    const list = Array.isArray(skc0?.productSkcSpecList) ? skc0.productSkcSpecList : [];
    const parentIds = list.map((s) => s?.parentSpecId ?? null);
    const nonZero = parentIds.filter((v) => Number(v) > 0);
    row.ok = true;
    row.skcCount = skcs.length;
    row.skcSpecCount = list.length;
    row.parentSpecIds = parentIds;
    row.mainSpecConfigured = nonZero.length > 0;
    // 附带：类目链末位与商品名，便于人工核对是不是同一个商品
    row.lastCatId = lastCatIdOf(d?.categories);
    row.productName = String(d?.productName ?? '').slice(0, 40);
    // 附带：SKU 数（有 SKU ≠ 配了主销售规格，两者不是一回事）
    row.skuCount = skc0 && Array.isArray(skc0.productSkuList) ? skc0.productSkuList.length : 0;
  } catch (e) {
    row.ok = false;
    row.error = String(e?.message ?? e).slice(0, 200);
  }
  results.push(row);
  const tag = row.ok
    ? (row.mainSpecConfigured ? '✅ SKC 规格带非 0 parentSpecId' : (row.skcSpecCount === 0 ? '⚠ productSkcSpecList 为空' : '· SKC 规格为全 0 占位'))
    : '⚠ 查询失败';
  console.log(`${tag} 模板#${row.id} ${pid} sku_count=${row.sku_count}`);
  console.log(`    名称：${String(row.name).slice(0, 46)}`);
  if (row.ok) {
    console.log(`    productSkcList=${row.skcCount} 个 / productSkcSpecList=${row.skcSpecCount} 项，parentSpecId=${JSON.stringify(row.parentSpecIds)}，SKU 数=${row.skuCount}，lastCatId=${row.lastCatId}`);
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
console.log(`    ✅ SKC 规格带非 0 parentSpecId：${good.length}  ${good.map((r) => r.shop_product_id).join(', ')}`);
console.log(`    · SKC 规格为全 0 占位：${bad.length}  ${bad.map((r) => r.shop_product_id).join(', ')}`);
console.log(`  查询失败        ：${failed.length}  ${failed.map((r) => r.shop_product_id + '(' + String(r.error).slice(0, 40) + ')').join(', ')}`);
console.log('');
console.log(good.length
  ? `[结论] ${good.length} 个模板的 SKC 规格带非 0 parentSpecId（另 ${bad.length} 个为全 0 占位）—— 模板侧形态混合，发布时以实际取到的模板为准。`
  : `[结论] ${bad.length}/${ok.length} 个模板的 productSkcSpecList 都是全 0 占位条目（单行 parentSpecId=0），SKU 规格实际记在 productSkuList[i].productSkuSpecList。`
    + `全 0 占位**不是**阻塞：合并层自 8ba4917 起按权威 :246 口径原样透传，权威发布样本也没有 mainProductSkuSpecReqs 键。`
    + `待复核的只剩「平台是否接受全 0 条目」—— 需一次人类授权的真机 draft 才能实测（本次未执行）。`);

/* ── 负向自查：本文件不得含上架端点的连写拼法 ─────────────────────────── */
const SRC = await import('node:fs').then((fs) => fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'));const FORBIDDEN = ['product' + '/' + 'add', 'draft' + '/' + 'save', 'draft' + '/' + 'add'];
const hits = FORBIDDEN.filter((p) => SRC.includes("'" + p + "'") || SRC.includes('"' + p + '"'));
console.log(`[guard] 上架/草稿端点连写拼法命中：${hits.length}（须为 0）${hits.length ? ' → ' + hits.join(',') : ''}`);
process.exitCode = hits.length ? 1 : 0;
