#!/usr/bin/env node
/**
 * 轮播图编排 —— 按尺码把图排到固定槽位（默认只演练，`--write` 才写库）
 *
 *   node scripts/plan-carousel-order.mjs                       # 扫全部，报告能排/跳过
 *   node scripts/plan-carousel-order.mjs --goods=<goodsId>
 *   node scripts/plan-carousel-order.mjs --size-chart=3        # 尺寸对照图用原第 3 张
 *   node scripts/plan-carousel-order.mjs --vlm                 # 强制走视觉通道（未配置直接报错）
 *   node scripts/plan-carousel-order.mjs --no-vlm              # 只用文件名匹配
 *   node scripts/plan-carousel-order.mjs --write               # 真写回 bannerList（自动留底）
 *
 * 两条通道：
 *   ① 文件名匹配（数据口径，零成本）：SKU.thumbUrl 的文件名 == 轮播图文件名
 *   ② 视觉兜底（要 VLM 配置）：判图类型 + 读图上尺寸数字
 * 两者冲突时**不静默取舍**，记为人工复核项（发布填的是 SKU 口径，填错就是卖错尺寸）。
 *
 * 缓存：识图结果按「文件名 + 提示词版本」落 data/carousel-vlm-cache.json，
 * 同一张图永远只判一次（重跑商品不重复花钱）。
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  sizeCm, matchByFilename, buildClassifyPrompt, parseClassifyReply, decideOrder, crossCheck, fileKeyOf,
} from '../server/carousel-order.mjs';
import { resolveVlmConfig, vlmBlockerText, callVlm } from '../server/ai-judge.mjs';

const argOf = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const has = (flag) => process.argv.includes(`--${flag}`);

const ONLY_GOODS = argOf('goods');
const SIZE_CHART_INDEX = Number(argOf('size-chart') ?? 0) || null;
const MIN_SIZES = Number(argOf('min-sizes') ?? 4) || 4;
const DO_WRITE = has('write');
const NO_VLM = has('no-vlm');
const FORCE_VLM = has('vlm');

const CACHE_FILE = path.resolve('data/carousel-vlm-cache.json');
const PROMPT_VERSION = 'carousel-classify/v1';

function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return {}; }
}
function writeCache(cache) {
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1));
}

const cache = readCache();
const prompt = buildClassifyPrompt();

/** 单张图 → 分类结果（先查缓存；未配置 VLM 时返回 null 而不是瞎猜） */
async function classifyOne(vlmCfg, url) {
  const key = `${fileKeyOf(url)}@${PROMPT_VERSION}`;
  if (cache[key]) return { ...cache[key], cached: true };
  const raw = await callVlm(vlmCfg, prompt, { url });
  const parsed = parseClassifyReply(raw);
  if (!parsed) return null; // 解析不出来＝这张当没判，交给人工；绝不编默认值
  cache[key] = parsed;
  return { ...parsed, cached: false };
}

const db = new Database(process.env.TEMU_DB_PATH || 'data/temu.db', { readonly: !DO_WRITE });
const rows = ONLY_GOODS
  ? db.prepare('SELECT goods_id, title, detail_json FROM collected_goods WHERE goods_id = ? AND detail_json IS NOT NULL').all(ONLY_GOODS)
  : db.prepare('SELECT goods_id, title, detail_json FROM collected_goods WHERE detail_json IS NOT NULL').all();

// —— 视觉通道可用性：只有真配置了才用，否则明确降级为「仅文件名匹配」——
const vlmCfg = resolveVlmConfig();
let useVlm = vlmCfg.configured && !NO_VLM;
if (FORCE_VLM && !vlmCfg.configured) {
  console.error('视觉通道未配置：' + vlmBlockerText(vlmCfg));
  process.exit(2);
}
if (NO_VLM) useVlm = false;
console.log(useVlm
  ? `视觉通道：${vlmCfg.protocol} / ${vlmCfg.model}（缓存 ${Object.keys(cache).length} 条）`
  : `视觉通道：未启用（${vlmCfg.configured ? '本次指定 --no-vlm' : vlmBlockerText(vlmCfg)}）`);
console.log('');

let planned = 0;
let warned = 0;
const skipped = [];

for (const r of rows) {
  let d = null;
  try { d = JSON.parse(r.detail_json); } catch { continue; }
  const skus = d?.skus?.skuList ?? [];
  const banners = d?.carousel?.bannerList ?? [];
  if (!skus.length || !banners.length) continue;

  const filenameMatches = matchByFilename(skus, banners);

  // 只有「文件名没对上」或「要找尺寸对照图」时才值得花视觉额度
  const needClassify = useVlm && (SIZE_CHART_INDEX == null || banners.some((_, i) => !filenameMatches.has(i)));
  const classifications = new Map();
  if (needClassify) {
    for (let i = 0; i < banners.length; i += 1) {
      try {
        const c = await classifyOne(vlmCfg, banners[i].url);
        if (c) classifications.set(i, c);
      } catch (e) {
        // 单张失败不影响整条：记下来，最后汇总成「人工复核」原因
        classifications.set(i, { type: 'unknown', dimText: null, confidence: 0, error: String(e?.message ?? e) });
      }
    }
  }

  const { conflicts } = crossCheck({ filenameMatches, classifications });

  // 把视觉读出的尺码并进决定层：没有文件名匹配时，靠它认出「第几张是哪个尺码」
  const vlmMatches = new Map(filenameMatches);
  for (const [idx, c] of classifications) {
    if (vlmMatches.has(idx)) continue;
    const dims = String(c?.dimText ?? '').match(/\d+(?:\.\d+)?/g);
    if (!dims || dims.length < 2) continue;
    const nums = dims.map(Number).sort((a, b) => b - a);
    const cm = Math.max(...nums) <= 20 ? nums[0] * 2.54 : nums[0]; // 纯英寸（如 47.2）自动折算
    vlmMatches.set(idx, { sizeText: `图上标注 ${c.dimText}`, cm: Math.round(cm * 10) / 10 });
  }

  const result = decideOrder({
    skus, banners, filenameMatches: vlmMatches, classifications, sizeChartIndex: SIZE_CHART_INDEX,
    opts: { minSizes: MIN_SIZES },
  });

  const needsHuman = [...(result.needsHuman ?? [])];
  for (const c of conflicts) {
    needsHuman.push(`图 ${c.originIndex + 1}：${c.reason}（SKU ${c.fromFile} vs 图上 ${c.fromVlm}，差 ${c.diffCm}cm）`);
  }

  console.log('═'.repeat(66));
  console.log(`商品 ${r.goods_id} | ${String(r.title).slice(0, 26)}`);
  console.log(`轮播图 ${banners.length} 张，SKU ${skus.length} 个，文件名命中 ${filenameMatches.size} 张${classifications.size ? `，视觉判定 ${classifications.size} 张` : ''}`);

  if (needsHuman.length) {
    warned += 1;
    console.log('  ⚠ 人工复核（不自动排）：');
    for (const x of needsHuman) console.log('    · ' + x);
    console.log('');
    continue;
  }

  planned += 1;
  for (const s of result.plan) {
    // 标签跟着 role 走，不跟槽位号走：尺码不足 4 个时第 3/4 位就是普通图，
    // 按槽位号标会把它们误显示成「尺寸图 / 最小」，使用者照这个填序号就填错了
    const tag = {
      largest: '① 最大', second_largest: '② 次大', size_chart: '③ 尺寸图', smallest: '④ 最小',
    }[s.role] ?? '';
    const what = s.sizeText ? `（${s.sizeText}｜${s.cm}cm）` : '';
    console.log(`  ${String(tag).padEnd(8)} 第 ${String(s.slot).padEnd(2)} 张 ← 原第 ${s.originIndex + 1} 张 ${what}`);
  }
  // 只报真正有尺码语义的槽位；尺码不足时不要凭空写 4 个序号
  const idxSlots = result.plan
    .filter((s) => ['largest', 'second_largest', 'size_chart', 'smallest'].includes(s.role))
    .map((s) => s.slot);
  if (idxSlots.length) console.log('  模板「图片序号」填：' + idxSlots.join('、'));

  if (DO_WRITE) {
    const { writeCarousel } = await import('../server/collect-carousel.mjs');
    const byOriginIndex = new Map(result.plan.map((s) => [s.originIndex, s]));
    const nextList = result.plan.every((s) => byOriginIndex.has(s.originIndex))
      ? result.plan.map((s) => banners[s.originIndex])
      : null;
    try {
      if (!nextList) throw new Error('plan 与轮播图对不上（内部错误，放弃写回）');
      writeCarousel(r.goods_id, nextList);
      console.log('  ✅ 已写回（原样已留底 collectedBannerList）');
    } catch (e) {
      console.log('  ✗ 写回失败：' + (e?.message ?? e));
    }
  }
  console.log('');
}

writeCache(cache);
db.close();

console.log('─'.repeat(66));
console.log(`可编排：${planned} 条｜人工复核：${warned} 条｜跳过：${skipped.length} 条`);
for (const s of skipped.slice(0, 10)) console.log(`  跳过 ${s.goodsId} ${s.title} —— ${s.reason}`);
if (!planned && !warned && !skipped.length) console.log('没有同时具备轮播图与 SKU 明细的商品');
if (!useVlm) console.log('提示：配置 data/ai-config.json 的 VLM 通道后，文件名对不上的图可用视觉兜底。');
