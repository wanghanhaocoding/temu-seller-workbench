#!/usr/bin/env node
/**
 * 回填桥（抠图产物 → 淘金生产图）· 确定性验证
 *
 *   node scripts/verify-cutout-push.mjs
 *
 * 覆盖「只回填勾选的那几张图」（onlySkcs）以及它绝不能破坏的原有行为：
 *   T1 skcFromOutFile：产物文件名 → SKC 主干（.png / .jpg / 无扩展名 / SKC 前缀）
 *   T2 planSweep 不传 onlySkcs：所有「有产物的待整理 SKC」都进计划（基线行为不变）
 *   T3 planSweep 传 onlySkcs：只回填勾选的那几个 SKC，范围外的一个不进
 *   T4 onlySkcs + only 同时传：两个条件取交集（不是并集）
 *   T5 onlySkcs 指向没有产物的 SKC：静默跳过，不报错、不拖垮整轮
 *   T6 sweepPush(dryRun) + onlySkcs：演练计划同样被限制，且**零网络请求**
 *   T7 台账保护仍在：已绑过的单不进计划，哪怕它的 SKC 被勾选了
 *   T8 上限护栏：maxSkc 仍然生效（勾选也绕不过）
 *
 * 全程不联网、不碰淘金 CDP（死端口）、不碰真实台账（CUTOUT_TAOJIN_PUSH 指到临时文件）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* ── 0) 环境隔离（必须在任何 server 模块 import 之前）──────────────── */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-push-verify-'));
process.env.CUTOUT_TAOJIN_PUSH = path.join(TMP, 'taojin-push.json');
// 死端口：淘金 CDP 探测必然失败 —— 验证脚本绝不能碰到真实窗口/真实接口
process.env.TAOJIN_CDP_PORT = '19997';
process.env.DOUBAO_CDP_PORT = '19996';
process.env.DOUBAO_CDP_PORT_2 = '19995';
// 桥模块会传递导入这几个，顺手隔离，避免误写真实 data/
process.env.CUTOUT_PULL_CONFIG = path.join(TMP, 'pull.json');
process.env.CUTOUT_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.CUTOUT_RATIO_CONFIG = path.join(TMP, 'ratios.json');
process.env.CUTOUT_BLEED_CONFIG = path.join(TMP, 'bleed.json');
process.env.CUTOUT_AUDIT_FILE = path.join(TMP, 'audit.json');
process.env.CUTOUT_SKC_REGISTRY = path.join(TMP, 'skc.json');
process.env.CUTOUT_CATEGORY_CONFIG = path.join(TMP, 'category-overrides.json');
process.env.CUTOUT_CATEGORIES_CONFIG = path.join(TMP, 'categories.json');
process.env.CUTOUT_PRESET_CONFIG = path.join(TMP, 'preset.json');
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');
process.env.AI_CONFIG_PATH = path.join(TMP, 'ai-config.json');
fs.writeFileSync(process.env.AI_CONFIG_PATH, '{}\n');

const bridge = await import('../server/cutout-upload-bridge.mjs');
const { skcFromOutFile, planSweep, sweepPush, ordersForSkc } = bridge;

let bad = 0;
function assertOk(label, cond, extra = '') {
  const ok = !!cond;
  if (!ok) bad++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !extra ? '' : '  → ' + extra}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const skcsOf = (plan) => plan.map((p) => p.skc).sort();
const ordersOf = (plan) => plan.reduce((n, p) => n + p.targets.length, 0);

/* ── 造隔离数据 ───────────────────────────────────────────────────── */
const inDir = path.join(TMP, 'in');
const outDir = path.join(TMP, 'out');
fs.mkdirSync(inDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

/** 待整理订单快照（orderStatus=0 = 待整理）。skcId 用纯数字 —— 与真实 orders.json 一致 */
const ORDERS = [
  { id: 1001, skuId: 55, skcId: '1001', orderStatus: 0, orderNo: 'WP001' },
  { id: 1002, skuId: 56, skcId: '1001', orderStatus: 0, orderNo: 'WP002' }, // 同 SKC 第二单
  { id: 2001, skuId: 57, skcId: '2001', orderStatus: 0, orderNo: 'WP003' },
  { id: 3001, skuId: 58, skcId: '3001', orderStatus: 0, orderNo: 'WP004' },
  { id: 4001, skuId: 59, skcId: '4001', orderStatus: 0, orderNo: 'WP005' }, // 有订单没产物
  { id: 9001, skuId: 60, skcId: '1001', orderStatus: 3, orderNo: 'WP006' }, // 非待整理，必须被排除
];
fs.writeFileSync(path.join(inDir, 'orders.json'), JSON.stringify(ORDERS));
// 产物文件名 = <skcId>.<ext>（真实约定：主干就是 SKC ID）
for (const s of ['1001', '2001', '3001']) {
  fs.writeFileSync(path.join(outDir, `${s}.png`), 'x');
}

console.log('\n=== T1 skcFromOutFile：产物文件名 → SKC 主干 ===');
assertOk('`SKC521299768929.png` → `521299768929`', skcFromOutFile('SKC521299768929.png') === '521299768929', skcFromOutFile('SKC521299768929.png'));
assertOk('`521299768929.jpg` → `521299768929`', skcFromOutFile('521299768929.jpg') === '521299768929');
assertOk('无扩展名也认', skcFromOutFile('521299768929') === '521299768929');
assertOk('空值不炸', skcFromOutFile(null) === '' && skcFromOutFile(undefined) === '');

console.log('\n=== T2 planSweep 不传 onlySkcs（基线：行为不能变）===');
{
  const { plan } = planSweep({ inputDir: inDir, outDir });
  assertOk('3 个有产物的待整理 SKC 全进计划', eq(skcsOf(plan), ['1001', '2001', '3001']), skcsOf(plan).join(','));
  assertOk('SKC4001（没产物）被跳过', !plan.some((p) => p.skc === '4001'));
  assertOk('同 SKC 两单都进 targets', plan.find((p) => p.skc === '1001')?.targets.length === 2, JSON.stringify(plan.find((p) => p.skc === '1001')?.targets));
  assertOk('非待整理单（status=3）没进来', ordersOf(plan) === 4, String(ordersOf(plan)));
}

console.log('\n=== T3 planSweep 传 onlySkcs（本次新增）===');
{
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['2001'] });
  assertOk('只回勾选的 SKC 2001', eq(skcsOf(plan), ['2001']), skcsOf(plan).join(','));
  assertOk('SKC1001 虽有两单也不进（范围外）', !plan.some((p) => p.skc === '1001'));
  assertOk('订单数 = 1', ordersOf(plan) === 1, String(ordersOf(plan)));
}
{
  // 前端传的是文件名，走 skcFromOutFile 归一后再进计划
  const picked = ['SKC1001.png', '3001.jpg'].map(skcFromOutFile);
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: picked });
  assertOk('文件名归一成 SKC 后再过滤', eq(skcsOf(plan), ['1001', '3001']), skcsOf(plan).join(','));
  assertOk('SKC2001 被排除', !plan.some((p) => p.skc === '2001'));
}

console.log('\n=== T4 onlySkcs + only 取交集（不是并集）===');
{
  // only 限定 SKC1001 的第一单（1001:55）；onlySkcs 放开 1001/2001
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['1001', '2001'], only: ['1001:55'] });
  assertOk('只剩 SKC1001', eq(skcsOf(plan), ['1001']), skcsOf(plan).join(','));
  assertOk('且只剩 1001:55 一单', ordersOf(plan) === 1 && plan[0].targets[0].orderId === 1001, JSON.stringify(plan[0]?.targets));
}
{
  // only 指向范围外 SKC 的单 → 空计划（不能因为勾选就把范围外的单带上）
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['2001'], only: ['1001:55'] });
  assertOk('only 与 onlySkcs 无交集 → 空计划', plan.length === 0, skcsOf(plan).join(','));
}

console.log('\n=== T5 onlySkcs 指向没有产物的 SKC ===');
{
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['4001'] });
  assertOk('没产物 → 静默跳过，不报错', plan.length === 0, skcsOf(plan).join(','));
}
{
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['4001', '2001'] });
  assertOk('混着传时，有产物的那个照常回', eq(skcsOf(plan), ['2001']), skcsOf(plan).join(','));
}

console.log('\n=== T6 sweepPush(dryRun) + onlySkcs：演练同样受限，且零请求 ===');
{
  const r = await sweepPush({ inputDir: inDir, outDir, dryRun: true, reason: 'verify', onlySkcs: ['3001'] });
  assertOk('dryRun 正常返回', r.ok === true, JSON.stringify(r));
  assertOk('演练计划只含勾选的 SKC', eq((r.plan || []).map((p) => p.skc).sort(), ['3001']), (r.plan || []).map((p) => p.skc).join(','));
  assertOk('订单数 = 1', r.orders === 1, String(r.orders));
  assertOk('dryRun 不产生 results（没真绑）', (r.results || []).length === 0);
}

console.log('\n=== T7 台账保护：已绑过的单不进计划（勾选也绕不过）===');
{
  // 手工写台账：把 SKC2001 那单标记成已绑定
  fs.writeFileSync(process.env.CUTOUT_TAOJIN_PUSH, JSON.stringify({
    enabled: false, bound: { '2001:57': { orderNo: 'WP003' } }, failed: {}, left: {}, uploads: {},
  }));
  const { plan } = planSweep({ inputDir: inDir, outDir, onlySkcs: ['2001'] });
  assertOk('已绑过的单被滤掉 → 空计划', plan.length === 0, skcsOf(plan).join(','));
  assertOk('勾选 SKC1001 仍正常（没被台账误伤）', eq(skcsOf(planSweep({ inputDir: inDir, outDir, onlySkcs: ['1001'] }).plan), ['1001']));
}

console.log('\n=== T8 上限护栏：maxSkc 仍然生效 ===');
{
  const { plan } = planSweep({ inputDir: inDir, outDir, maxSkc: 1 });
  assertOk('maxSkc=1 时只进 1 个 SKC', plan.length === 1, skcsOf(plan).join(','));
  const { plan: p2 } = planSweep({ inputDir: inDir, outDir, maxSkc: 1, onlySkcs: ['1001', '2001', '3001'] });
  assertOk('勾选 3 个 + maxSkc=1 → 仍只进 1 个', p2.length === 1, skcsOf(p2).join(','));
}

console.log('\n=== T9 ordersForSkc 未受影响 ===');
assertOk('仍能按 SKC 取到 2 单', ordersForSkc('1001', { orders: ORDERS }).length === 2);
assertOk('不存在的 SKC 返回空', ordersForSkc('9999', { orders: ORDERS }).length === 0);

/* ── 收尾 ─────────────────────────────────────────────────────────── */
// 清理尽力而为：桥模块传递 import 的 SQLite 可能还持着 verify.db 的句柄，
// Windows 上删不掉打开的文件 —— 清理残留不影响验证结论。
try {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录已清理）`);
} catch (e) {
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录有残留：${e.code || e.message}，不影响结论）`);
}
process.exit(bad === 0 ? 0 : 1);
