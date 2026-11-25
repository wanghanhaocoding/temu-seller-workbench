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
  sizeCm, matchByFilename, buildClassifyPrompt, parseClassifyReply, decideOrder, crossCheck, fileKeyOf, sizeHintToCm,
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
const PROMPT_VERSION = 'carousel-classify/v3-door-type';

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
    // 优先用「门宽对照」给的尺码候选（size_hint），它不依赖图上印字，
    // 这才是没有尺寸标注的场景图能判大小的依据；没有 hint 才退回读图上标注
    const hintCm = sizeHintToCm(c?.sizeHint);
    if (hintCm != null) {
      vlmMatches.set(idx, { sizeText: `门宽对照 ${c.sizeHint}`, cm: hintCm });
      continue;
    }
    const dims = String(c?.dimText ?? '').match(/\d+(?:\.\d+)?/g);
    if (!dims || dims.length < 2) continue;
    const nums = dims.map(Number).sort((a, b) => b - a);
    const cm = Math.max(...nums) <= 20 ? nums[0] * 2.54 : nums[0];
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

  // 尺码凑不齐时不再只报「人工复核」就完事：改用门宽对照给的**展示顺序**
  // （满铺/双开门 → 和门一样宽 → 比门窄 → 尺寸对照图 → 细节图），
  // 这样单尺码商品（如只有 40*60）也有可执行的排法，而不是给个空结果。
  const sceneOnly = result.plan.length === 0 && classifications.size > 0;
  if (sceneOnly) {
    // 排序优先级：图上印的尺寸/门宽对照给的档位 > 门宽关系 > 图类型。
    // 有印尺寸的图最好判（那是硬事实），没印的才退回门宽关系。
    const cmOf = (c) => {
      if (!c) return null;
      const hint = sizeHintToCm(c.size_hint);
      if (hint != null) return hint;
      const nums = [];
      for (const seg of String(c.dim_text ?? '').toLowerCase().split(/[/、,，×x+＋]/)) {
        const inch = /英寸|inch|in/.test(seg);
        for (const m of seg.matchAll(/\d+(?:\.\d+)?/g)) nums.push(inch ? Number(m[0]) * 2.54 : Number(m[0]));
      }
      return nums.length ? Math.max(...nums) : null;
    };
    const rankOf = (c) => {
      if (!c) return 5;
      // 主图优先级按「门型」：双开门 > 单开门但门很宽 > 普通单门 > 没门。
      // 使用者的口径：第一张用双门场景最直观，单门但门宽也可以顶主图。
      const DOOR_RANK = { double: 0, single_wide: 1, single: 2, none: 3 };
      if (c.type === 'detail') return 5;
      if (c.type === 'size_chart') return 4;
      if (c.door_type && c.door_type in DOOR_RANK) return DOOR_RANK[c.door_type];
      const cm = cmOf(c);
      if (cm != null) return cm >= 120 ? 0 : cm >= 80 ? 1 : 3;
      return ({ full_cover: 0, double_door: 0, same_as_door: 1, narrower: 3, no_door: 3 })[c.door_relation] ?? 2;
    };
    const ordered = banners.map((_, i) => i).sort((a, b) => {
      const ra = rankOf(classifications.get(a));
      const rb = rankOf(classifications.get(b));
      if (ra !== rb) return ra - rb;
      // 同档内按读到的大小从大到小，再按原序号兜底
      const ca = cmOf(classifications.get(a));
      const cb = cmOf(classifications.get(b));
      if (ca != null && cb != null && ca !== cb) return cb - ca;
      return a - b;
    });
    planned += 1;
    console.log('  （尺码不足 4 个 → 按门宽对照出「展示顺序」，不是按尺码）');
    ordered.forEach((oldIdx, i) => {
      const c = classifications.get(oldIdx) ?? {};
      const cmShown = cmOf(c);
      // 有印尺寸就以尺寸为准（硬事实），门宽关系只在没尺寸时才有意义 ——
      // 否则会出现「无门/看着不大，约 126cm」这种自相矛盾的标签
      const why = c.type === 'size_chart' ? '尺寸对照图' : c.type === 'detail' ? '细节图'
        : (c.door_type ? ({ double: '双开门', single_wide: '单开门·门很宽', single: '单开门', none: '无门' })[c.door_type]
          : (cmShown != null ? '带尺寸图' : ({ full_cover: '满铺/双开门', double_door: '双开门', same_as_door: '和门一样宽', narrower: '比门窄一截', no_door: '无门/看着不大' })[c.door_relation] ?? '未判'));
      const sizeNote = cmShown != null ? `，约 ${Math.round(cmShown)}cm` : '';
      console.log(`  第 ${String(i + 1).padStart(2)} 张 ← 原第 ${String(oldIdx + 1).padStart(2)} 张（${why}${sizeNote}）`);
    });
    console.log('');
    continue;
  }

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
