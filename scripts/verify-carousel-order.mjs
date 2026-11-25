#!/usr/bin/env node
/**
 * 轮播图编排模块（server/carousel-order.mjs）的确定性门禁
 *
 * 守的是什么：
 *   · 尺码归一化（英寸/厘米混写、多件套取最大边）—— 排错了就是把小图放主图位；
 *   · 文件名匹配（SKU 图 ↔ 轮播图）；
 *   · 模型回复解析：解析不出来必须返回 null，**绝不能编一个默认值**（编了就会被当成真判定写进排序）；
 *   · decideOrder 的槽位语义与「凑不齐就标人工」的保守边界。
 *
 * 全程零依赖、不联网、不碰数据库 —— 固定数据即可复现。
 */
import {
  fileKeyOf, sizeCm, matchByFilename, parseClassifyReply, buildClassifyPrompt, decideOrder, crossCheck,
} from '../server/carousel-order.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('  ✅', name, extra); }
  else { fail += 1; console.log('  ❌', name, extra); }
};

console.log('— fileKeyOf —');
ok('取最后一段文件名并去查询串', fileKeyOf('https://x/a/b_800x800.jpeg?q=1') === 'b_800x800.jpeg');
ok('空值返回 null', fileKeyOf('') === null);

console.log('— sizeCm —');
ok('英寸+厘米混写 → 取厘米 120', sizeCm('31.49*47.24 英寸 / 80*120 厘米') === 120);
ok('纯厘米 → 150', sizeCm('100.0*150.01cm/1OO*15Ocm') === 150);
ok('多件套取最大边 119.4', sizeCm('20*30英寸+17*47英寸（2件）') === 119.4);

console.log('— matchByFilename —');
const skus = [
  { specs: [{ specValue: '80*120 厘米' }], thumbUrl: 'https://x/p/s1_800.jpeg' },
  { specs: [{ specValue: '100*150 厘米' }], thumbUrl: 'https://x/p/s2_800.jpeg' },
];
const banners = [
  { url: 'https://x/p/other.jpeg' },
  { url: 'https://x/p/s2_800.jpeg' },
  { url: 'https://x/p/s1_800.jpeg' },
];
const m = matchByFilename(skus, banners);
ok('命中 2 张', m.size === 2, 'size=' + m.size);
ok('能读出尺码文本', !!([...m.values()][0]?.sizeText));

console.log('— parseClassifyReply —');
ok('解析合法 JSON', parseClassifyReply('说明 {"type":"scene","dim_text":null,"size_class":"large","confidence":0.9} 结束')?.type === 'scene');
ok('非法内容 → null（不编默认值）', parseClassifyReply('没有 json') === null);
ok('缺字段 → null', parseClassifyReply('{"type":"scene"}') === null);

console.log('— buildClassifyPrompt —');
const p = buildClassifyPrompt();
ok('提示词含四种图类型', /size_chart/.test(p) && /with_dim/.test(p));
ok('提示词要求 JSON', /JSON/i.test(p));

console.log('— decideOrder：尺码凑不齐 —');
const r1 = decideOrder({ skus: skus.slice(0, 2), banners, filenameMatches: m });
ok('标 needsHuman 且不硬排', Array.isArray(r1.needsHuman) && r1.needsHuman.length > 0, JSON.stringify(r1.needsHuman).slice(0, 70));

console.log('— decideOrder：4 尺码齐全 —');
const skus4 = [
  { specs: [{ specValue: '40*60 厘米' }], thumbUrl: 'https://x/p/a.jpeg' },
  { specs: [{ specValue: '50*80 厘米' }], thumbUrl: 'https://x/p/b.jpeg' },
  { specs: [{ specValue: '60*90 厘米' }], thumbUrl: 'https://x/p/c.jpeg' },
  { specs: [{ specValue: '80*120 厘米' }], thumbUrl: 'https://x/p/d.jpeg' },
];
const banners4 = [
  { url: 'https://x/p/zz.jpeg' }, { url: 'https://x/p/a.jpeg' }, { url: 'https://x/p/b.jpeg' },
  { url: 'https://x/p/c.jpeg' }, { url: 'https://x/p/d.jpeg' }, { url: 'https://x/p/scene.jpeg' },
];
const r2 = decideOrder({ skus: skus4, banners: banners4, filenameMatches: matchByFilename(skus4, banners4) });
ok('无人工告警', r2.needsHuman.length === 0, JSON.stringify(r2.needsHuman));
ok('plan 覆盖全部轮播图', Array.isArray(r2.plan) && r2.plan.length === banners4.length, 'len=' + (r2.plan?.length ?? 0));
ok('第 1 槽 = 最大尺码 80*120', String(r2.plan?.[0]?.sizeText ?? '').includes('80*120'), JSON.stringify(r2.plan?.[0]));
ok('plan 内 originIndex 不重复', new Set(r2.plan.map((s) => s.originIndex)).size === r2.plan.length);

console.log('— decideOrder：尺码不足时不得伪造槽位 —');
const skus2 = [
  { specs: [{ specValue: '80*120 厘米' }], thumbUrl: 'https://x/p/q1.jpeg' },
  { specs: [{ specValue: '100*150 厘米' }], thumbUrl: 'https://x/p/q2.jpeg' },
];
const banners2 = [{ url: 'https://x/p/z.jpeg' }, { url: 'https://x/p/q1.jpeg' }, { url: 'https://x/p/q2.jpeg' }, { url: 'https://x/p/c.jpeg' }];
const r3 = decideOrder({ skus: skus2, banners: banners2, filenameMatches: matchByFilename(skus2, banners2), opts: { minSizes: 2 } });
ok('第 1 槽 = 最大 100*150', String(r3.plan?.[0]?.sizeText ?? '').includes('100*150'), JSON.stringify(r3.plan?.[0]));
ok('第 2 槽 = 次大 80*120', String(r3.plan?.[1]?.sizeText ?? '').includes('80*120'));
ok('不伪造 size_chart 槽位', !r3.plan.some((s) => s.role === 'size_chart'));
ok('不重复占用同一张图', new Set(r3.plan.map((s) => s.originIndex)).size === r3.plan.length);
ok('槽位号连续', r3.plan.every((s, i) => s.slot === i + 1));

console.log('— crossCheck：容差内不报冲突 —');
const fmx = new Map([[4, { sizeText: '80*120 厘米', cm: 120 }]]);
const clx = new Map([[4, { type: 'with_dim', dimText: '126cm × 80cm', confidence: 0.9 }]]);
ok('126 vs 120 在 ±8cm 容差内', crossCheck({ filenameMatches: fmx, classifications: clx }).conflicts.length === 0);

console.log('— crossCheck：超容差必须报 —');
const clY = new Map([[4, { type: 'with_dim', dimText: '150cm × 100cm', confidence: 0.9 }]]);
const cfY = crossCheck({ filenameMatches: fmx, classifications: clY }).conflicts;
ok('150 vs 120 → 报 1 条', cfY.length === 1, JSON.stringify(cfY[0] ?? {}).slice(0, 80));
ok('冲突里带双边取值', !!cfY[0]?.fromFile && !!cfY[0]?.fromVlm);

console.log('— crossCheck：英寸能换算 —');
const clZ = new Map([[4, { type: 'with_dim', dimText: '31.5in × 47.2in', confidence: 0.9 }]]);
const vlmCm = crossCheck({ filenameMatches: fmx, classifications: clZ }).vlmCmByIndex.get(4);
ok('47.2in → 约 120cm', Math.abs(vlmCm.long - 119.9) < 2, String(Math.round(vlmCm.long * 10) / 10));


console.log(`\n${fail ? `验证失败：${fail} 项不通过（通过 ${pass}）` : `全部验证通过：${pass}/${pass}`}`);
process.exit(fail ? 1 : 0);
