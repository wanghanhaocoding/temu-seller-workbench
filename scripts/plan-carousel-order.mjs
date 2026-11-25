#!/usr/bin/env node
/**
 * 轮播图编排 —— 按尺码把 SKU 图排到固定槽位（**只演练，不写库**）
 *
 *   node scripts/plan-carousel-order.mjs                 # 扫全部，报告哪些能排、哪些跳过
 *   node scripts/plan-carousel-order.mjs --goods=<goodsId>
 *   node scripts/plan-carousel-order.mjs --size-chart=<原轮播图序号>   # 指定「尺寸对照图」用原第几张
 *
 * 业务规则（使用者口述，地垫类目）：
 *   第 1 张：最大尺码效果图（= 平台主图）
 *   第 2 张：次大 + 第三大
 *   第 3 张：尺寸对照图
 *   第 4 张：最小尺码效果图
 *   第 5 张起：其余图，保持原相对顺序
 *   ⚠ 尺码凑不齐 4 个 → **整条跳过**，标出「人工处理」，绝不猜着排。
 *
 * 为什么只演练：轮播图第 1 张就是平台主图（publish-template-merge 的 materialImgUrl），
 * 排错了直接影响点击率，必须先看清单再决定是否写回（写回走 collect-carousel 的整表覆盖）。
 */
import Database from 'better-sqlite3';

const argOf = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const ONLY_GOODS = argOf('goods');
const SIZE_CHART_INDEX = Number(argOf('size-chart') ?? 0) || null;
const DO_WRITE = process.argv.includes('--write');
const MIN_SIZES = Number(argOf('min-sizes') ?? 4) || 4;

/**
 * 图片身份：取 URL 最后一段文件名（去掉查询串、统一小写）。
 * 为什么不比 hash 片段：同一张图在 SKU 缩略图和轮播图里可能带不同前缀/参数，
 * 比整个文件名（含扩展名）才稳定；截取片段容易在多图同前缀时撞车。
 */
const fileKeyOf = (u) => {
  const s = String(u || '').split('?')[0];
  const seg = s.slice(s.lastIndexOf('/') + 1).toLowerCase();
  return seg || null;
};

/** 规格文本 → 厘米刻度（英寸 ×2.54；OCR 错字如 1OO 自然跳过） */
function sizeCm(text) {
  const s = String(text || '').toLowerCase();
  let max = 0;
  for (const seg of s.split(/[/、,，+＋]/)) {
    const isInch = /英寸|inch|in\b/.test(seg);
    for (const m of seg.matchAll(/\d+(?:\.\d+)?/g)) {
      let n = Number(m[0]);
      if (!Number.isFinite(n) || n <= 0) continue;
      if (isInch) n *= 2.54;
      if (n > max) max = n;
    }
  }
  return Math.round(max * 10) / 10;
}

const db = new Database(process.env.TEMU_DB_PATH || 'data/temu.db', { readonly: !DO_WRITE });
const rows = ONLY_GOODS
  ? db.prepare('SELECT goods_id, title, detail_json FROM collected_goods WHERE goods_id = ? AND detail_json IS NOT NULL').all(ONLY_GOODS)
  : db.prepare('SELECT goods_id, title, detail_json FROM collected_goods WHERE detail_json IS NOT NULL').all();

let planned = 0;
const skipped = [];

for (const r of rows) {
  let d = null;
  try { d = JSON.parse(r.detail_json); } catch { continue; }
  const skus = d?.skus?.skuList ?? [];
  const banners = d?.carousel?.bannerList ?? [];
  if (!skus.length || !banners.length) continue;

  const idxOf = new Map();
  banners.forEach((b, i) => { const h = fileKeyOf(b.url); if (h) idxOf.set(h, i); });

  const cards = skus.map((s) => {
    const sizeText = (s.specs || []).map((x) => x.specValue).join(' / ');
    const h = fileKeyOf(s.thumbUrl);
    return { sizeText, cm: sizeCm(sizeText), oldIndex: idxOf.has(h) ? idxOf.get(h) : null };
  });

  // 判据：至少 MIN_SIZES 个互不相同的尺码 + 每个尺码的图都能在轮播图里找到
  const uniq = new Map();
  for (const c of cards) if (c.cm > 0) uniq.set(c.cm, c);
  if (uniq.size < MIN_SIZES || cards.some((c) => c.oldIndex == null)) {
    skipped.push({
      goodsId: r.goods_id,
      title: String(r.title || '').slice(0, 24),
      reason: uniq.size < MIN_SIZES
        ? `尺码只有 ${uniq.size} 个（需 ${MIN_SIZES} 个）`
        : '有尺码图不在轮播图里',
    });
    continue;
  }

  const sorted = [...uniq.values()].sort((a, b) => b.cm - a.cm); // 大 → 小
  const biggest = sorted[0];
  const smallest = sorted[sorted.length - 1];
  const mids = sorted.slice(1, -1);
  const used = new Set([biggest, ...mids, smallest].map((c) => c.oldIndex));
  const chart = SIZE_CHART_INDEX ? [SIZE_CHART_INDEX - 1] : [];
  chart.forEach((i) => used.add(i));
  const rest = banners.map((_, i) => i).filter((i) => !used.has(i));

  const order = [
    biggest.oldIndex,
    ...mids.map((c) => c.oldIndex),
    ...chart,
    smallest.oldIndex,
    ...rest,
  ].filter((i) => i != null);

  planned += 1;
  console.log('═'.repeat(66));
  console.log(`商品 ${r.goods_id} | ${String(r.title).slice(0, 26)}`);
  console.log(`轮播图 ${banners.length} 张，尺码 4 个${SIZE_CHART_INDEX ? `，尺寸图取原第 ${SIZE_CHART_INDEX} 张` : '，⚠ 尺寸图槽位待定（加 --size-chart=<原序号>）'}`);
  const slotName = ['① 最大', '② 次大', '② 第三', '③ 尺寸图', '④ 最小'];
  let slot = 0;
  order.forEach((oldIdx, i) => {
    let label = '（其它图）';
    const owner = [biggest, ...mids, smallest].find((c) => c.oldIndex === oldIdx);
    if (owner) label = `（${owner.sizeText.slice(0, 24)}｜${owner.cm}cm）`;
    else if (SIZE_CHART_INDEX && oldIdx === SIZE_CHART_INDEX - 1) label = '（尺寸对照图）';
    const tag = i < 5 ? (slotName[i] ?? '') : '';
    if (tag) slot += 1;
    console.log(`  ${tag.padEnd(8)} 第 ${String(i + 1).padEnd(2)} 张 ← 原第 ${oldIdx + 1} 张 ${label}`);
  });
  console.log('\n  模板「图片序号」填：' + [1, 2, 3, 4].slice(0, Math.min(4, order.length)).join('、'));

  if (DO_WRITE) {
    const { writeCarousel } = await import('../server/collect-carousel.mjs');
    const nextList = order.map((i) => banners[i]);
    try {
      writeCarousel(r.goods_id, nextList);
      console.log('  ✅ 已写回 detail_json.carousel.bannerList（原样已留底 collectedBannerList）');
    } catch (e) {
      console.log('  ✗ 写回失败：' + (e?.message ?? e));
    }
  }
}

console.log('\n' + '─'.repeat(66));
console.log(`可编排：${planned} 条｜跳过：${skipped.length} 条`);
for (const s of skipped.slice(0, 10)) console.log(`  跳过 ${s.goodsId} ${s.title} —— ${s.reason}`);
if (skipped.length > 10) console.log(`  …另有 ${skipped.length - 10} 条`);
if (!planned && !skipped.length) console.log('没有同时具备轮播图与 SKU 明细的商品');
db.close();
