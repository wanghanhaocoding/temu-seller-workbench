#!/usr/bin/env node
/**
 * 自检 · 套图底色（server/pattern-swap.mjs）
 *
 * 背景：2026-12-05 实测，米色底 #BCB4A4 的印花套到白毯上，成品整块变白——
 * 模型把图案的大片底色当成「背景」丢掉，只把黑字印到底图商品自己的白色上。
 *
 * 这里全部用 sharp 现造图，不联网、不调豆包：
 *   T1 图案主色识别：米色底 + 黑色文字 → 取到米色，且黑字不算底色
 *   T2 色值注入：主色写成含具体 #RRGGBB 的约束句
 *   T3 产物核对：同色图命中高、白底图命中≈0（白底就是“没套上”的特征）
 *   T4 默认提示词带底色归属那条（不能只靠注入，用户自填提示词时也要有兜底）
 *   T5 源码契约：generateSwap 确实注入主色、且出图后确实做核对
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import {
  DEFAULT_SWAP_PROMPT, BASE_COLOR_MIN_SHARE,
  patternBaseColor, baseColorClause, baseColorShare,
} from '../server/pattern-swap.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-verify-'));
let failed = 0;
const assertOk = (label, cond, detail = '') => {
  console.log(`  ${cond ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`);
  if (!cond) failed += 1;
};

const BEIGE = { r: 188, g: 180, b: 164 };

/* T1 主色识别 */
console.log('\n=== T1 图案主色识别 ===');
const pattern = path.join(TMP, 'pattern.png');
await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="560">
  <rect width="400" height="560" fill="rgb(188,180,164)"/>
  <rect x="40" y="60" width="320" height="40" fill="#111111"/>
  <rect x="40" y="140" width="320" height="24" fill="#111111"/>
  <rect x="40" y="200" width="320" height="24" fill="#111111"/>
  <rect x="40" y="260" width="320" height="24" fill="#111111"/>
  <rect x="40" y="320" width="320" height="24" fill="#111111"/>
</svg>`)).png().toFile(pattern);
const c = await patternBaseColor(pattern);
assertOk('取到主色', !!c, c ? c.hex : 'null');
assertOk('主色≈图案的米色（每通道 ±8）',
  !!c && Math.abs(c.r - BEIGE.r) <= 8 && Math.abs(c.g - BEIGE.g) <= 8 && Math.abs(c.b - BEIGE.b) <= 8,
  c ? `rgb(${c.r},${c.g},${c.b})` : '');
assertOk('黑字没被当成底色（底色仍占多数）', !!c && c.share > 0.7, c ? (c.share * 100).toFixed(1) + '%' : '');

/* T2 色值注入 */
console.log('\n=== T2 色值注入 ===');
const clause = baseColorClause(c);
assertOk('注入句含具体色值', !!c && clause.includes(c.hex), clause.slice(0, 60));
assertOk('注入句明确「不得替换成白色」', clause.includes('不得替换成白色'));
assertOk('没有主色时不注入（不产生空话）', baseColorClause(null) === '');

/* T3 产物核对 */
console.log('\n=== T3 产物核对 ===');
const same = path.join(TMP, 'same.png');
const white = path.join(TMP, 'white.png');
await sharp({ create: { width: 300, height: 400, channels: 3, background: { r: 188, g: 180, b: 164 } } }).png().toFile(same);
await sharp({ create: { width: 300, height: 400, channels: 3, background: { r: 253, g: 253, b: 253 } } }).png().toFile(white);
const shareSame = await baseColorShare(same, c);
const shareWhite = await baseColorShare(white, c);
assertOk('同色产物 → 占比≈1', shareSame > 0.95, String(shareSame));
assertOk('白底产物 → 占比≈0（正是「没套上」的特征）', shareWhite < 0.01, String(shareWhite));
assertOk('阈值能分开这两种情况', shareWhite < BASE_COLOR_MIN_SHARE && BASE_COLOR_MIN_SHARE < shareSame);

/* T4 默认提示词 */
console.log('\n=== T4 默认提示词 ===');
assertOk('默认提示词说明「图案底色也是印花的一部分」', DEFAULT_SWAP_PROMPT.includes('底色') && DEFAULT_SWAP_PROMPT.includes('也是印花的一部分'));
assertOk('默认提示词禁止沿用底图商品原来的底色', DEFAULT_SWAP_PROMPT.includes('不得保留第一张图里商品原来的底色'));
assertOk('不再用含糊的「配色」（已改成「颜色」）', !DEFAULT_SWAP_PROMPT.includes('图案与配色') && DEFAULT_SWAP_PROMPT.includes('图案与颜色'));

/* T5 源码契约 */
console.log('\n=== T5 源码契约 ===');
const src = fs.readFileSync(path.join(process.cwd(), 'server', 'pattern-swap.mjs'), 'utf8');
assertOk('generateSwap 里注入了主色', /patternBaseColor\(pattern\)/.test(src) && /baseColorClause\(baseColor\)/.test(src));
assertOk('出图后做了底色核对', /baseColorShare\(compressed\.file/.test(src));
assertOk('核对失败会写 note（页面/批量都能看到）', /colorCheck && !colorCheck\.ok/.test(src));

fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\nFAIL 套图底色自检：${failed} 条不通过` : '\nOK pattern-swap 全部断言通过');
process.exit(failed ? 1 : 0);
