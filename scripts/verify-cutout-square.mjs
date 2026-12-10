#!/usr/bin/env node
/**
 * 自检 · 补直角（server/cutout-square.mjs）
 *
 * 全部用 sharp 现造图，不读真实产物、不联网：
 *   T1 白底圆角 + 四周白边 → 裁掉白边、四角填成主体色，**内部白色图案不被抹掉**
 *   T2 满幅图（无圆角） → 幂等：字节不变、不产生备份
 *   T3 主体缺一大角（纵深 > 15%） → 不动，说明原因（安全阀）
 *   T4 四角颜色不一致 → 不动（没有统一背景，不该乱填）
 *   T5 对已补过的图再跑一次 → 从 .cornerbak 重算，结果稳定
 *   T6 白底散点印花 → 不动（白底属于设计）
 *   T7 满幅印花的黑边条（四角采样落在图案自己身上）→ 不动，**比例必须不变**
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';

import { squareCorners, CORNER_BAK_DIR } from '../server/cutout-square.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-verify-'));
let failed = 0;
const assertOk = (label, cond, detail = '') => {
  console.log(`  ${cond ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`);
  if (!cond) failed += 1;
};

const BROWN = [200, 145, 90];
// 容差 32：填充取的是「最近内容像素周围 7×7 的平均色」，会捎上贴边那圈抗锯齿过渡色，
// 结果比纯棕略亮几个单位 —— 这是刻意的（过渡自然，不是硬贴一块色），但必须确认不是背景色。
const near = (a, b, tol = 32) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const farFromBg = (a) => Math.abs(a[0] - 255) + Math.abs(a[1] - 255) + Math.abs(a[2] - 255) > 150;

async function makeSvg(file, svg) {
  await sharp(Buffer.from(svg)).png().toFile(file);
}
async function raw(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x, y) => { const i = (y * info.width + x) * info.channels; return [data[i], data[i + 1], data[i + 2]]; };
  return { px, W: info.width, H: info.height };
}

/* T1 白底圆角 + 白边 + 内部白色图案 */
console.log('\n=== T1 圆角 + 白边：裁边并填四角，内部白图案保留 ===');
const f1 = path.join(TMP, 'rounded.png');
await makeSvg(f1, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
  <rect width="400" height="300" fill="#ffffff"/>
  <rect x="20" y="20" width="360" height="260" rx="40" ry="40" fill="rgb(200,145,90)"/>
  <rect x="150" y="120" width="100" height="60" fill="#ffffff"/>
</svg>`);
const r1 = await squareCorners(f1);
const i1 = await raw(f1);
assertOk('识别为需要补角并已改写', r1.changed === true, r1.message);
assertOk('裁到主体 bbox（去掉四周白边）', i1.W === 360 && i1.H === 260, `${i1.W}×${i1.H}`);
assertOk('左上角被填成主体色', near(i1.px(0, 0), BROWN) && farFromBg(i1.px(0, 0)), String(i1.px(0, 0)));
assertOk('右上角被填成主体色', near(i1.px(i1.W - 1, 0), BROWN) && farFromBg(i1.px(i1.W - 1, 0)), String(i1.px(i1.W - 1, 0)));
assertOk('左下角被填成主体色', near(i1.px(0, i1.H - 1), BROWN) && farFromBg(i1.px(0, i1.H - 1)), String(i1.px(0, i1.H - 1)));
assertOk('右下角被填成主体色', near(i1.px(i1.W - 1, i1.H - 1), BROWN) && farFromBg(i1.px(i1.W - 1, i1.H - 1)), String(i1.px(i1.W - 1, i1.H - 1)));
assertOk('**内部白色图案没被抹掉**', near(i1.px(180, 130), [255, 255, 255]), String(i1.px(180, 130)));
assertOk('留了 .cornerbak 备份', fs.existsSync(path.join(TMP, CORNER_BAK_DIR, 'rounded.png')));

/* T2 满幅图：幂等 */
console.log('\n=== T2 满幅图：幂等，不动文件 ===');
const f2 = path.join(TMP, 'square.png');
await makeSvg(f2, `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">
  <rect width="300" height="200" fill="rgb(200,145,90)"/>
  <circle cx="150" cy="100" r="40" fill="#000000"/>
</svg>`);
const before2 = fs.readFileSync(f2);
const r2 = await squareCorners(f2);
assertOk('判定为不需要补角', r2.changed === false, r2.message);
assertOk('文件字节不变', Buffer.compare(before2, fs.readFileSync(f2)) === 0);
assertOk('没产生备份', !fs.existsSync(path.join(TMP, CORNER_BAK_DIR, 'square.png')));

/* T3 主体缺一大角：安全阀 */
console.log('\n=== T3 主体缺一大角（超 15%）：不动 ===');
const f3 = path.join(TMP, 'chunk.png');
await makeSvg(f3, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
  <rect width="400" height="300" fill="#ffffff"/>
  <rect x="20" y="20" width="360" height="260" fill="rgb(200,145,90)"/>
  <rect x="20" y="20" width="100" height="100" fill="#ffffff"/>
</svg>`);
const before3 = fs.readFileSync(f3);
const r3 = await squareCorners(f3);
assertOk('纵深超阀值 → 判定不是圆角，未补', r3.changed === false && /纵深/.test(r3.message), r3.message);
assertOk('文件没动', Buffer.compare(before3, fs.readFileSync(f3)) === 0);

/* T4 四角颜色不一致：不动 */
console.log('\n=== T4 四角颜色不一致：不动 ===');
const f4 = path.join(TMP, 'mixed.png');
await makeSvg(f4, `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200">
  <rect width="300" height="200" fill="#ffffff"/>
  <rect x="0" y="0" width="80" height="80" fill="#ff0000"/>
  <rect x="220" y="0" width="80" height="80" fill="#00ff00"/>
  <rect x="0" y="120" width="80" height="80" fill="#0000ff"/>
  <rect x="220" y="120" width="80" height="80" fill="#ffff00"/>
</svg>`);
const before4 = fs.readFileSync(f4);
const r4 = await squareCorners(f4);
assertOk('四角不一致 → 不动', r4.changed === false && /四角颜色不一致/.test(r4.message), r4.message);
assertOk('文件没动', Buffer.compare(before4, fs.readFileSync(f4)) === 0);

/* T5 重复处理：从备份重算，结果稳定 */
console.log('\n=== T5 再跑一次：从 .cornerbak 重算，结果稳定 ===');
const once = fs.readFileSync(f1);
const r5 = await squareCorners(f1);
assertOk('第二次不再重复加工', r5.changed === false, r5.message);
assertOk('结果与第一次一致', Buffer.compare(once, fs.readFileSync(f1)) === 0);

/* T6 白底散点印花：白底是设计本身，不能填 */
console.log('\n=== T6 白底散点印花：判定为设计白底，不动 ===');
const f6 = path.join(TMP, 'doodle.png');
const dots = Array.from({ length: 24 }, (_, i) => {
  const x = 20 + (i % 6) * 60;
  const y = 20 + Math.floor(i / 6) * 60;
  return `<circle cx="${x}" cy="${y}" r="18" fill="rgb(${40 + i * 8},${80 + i * 5},${120 + i * 4})"/>`;
}).join('');
await makeSvg(f6, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
  <rect width="400" height="300" fill="#ffffff"/>
  ${dots}
</svg>`);
const before6 = fs.readFileSync(f6);
const r6 = await squareCorners(f6);
assertOk('白底散点 → 不动（白底属于设计）', r6.changed === false && /白底属于设计/.test(r6.message), r6.message);
assertOk('文件没动', Buffer.compare(before6, fs.readFileSync(f6)) === 0);

/* T7 满幅印花的边条：四角采样落在图案自己的边条上，不能当白边裁 */
console.log('\n=== T7 满幅印花 + 图案自带黑边条（3:2）→ 不动，比例不变 ===');
const f7 = path.join(TMP, 'framed.png');
// 1920×1280 的缩小版：上下各一条波浪边的黑边条（波浪 = 真实产物那种不齐的边），中间红底
await makeSvg(f7, `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400">
  <rect width="600" height="400" fill="rgb(190,45,50)"/>
  <path d="M0,0 H600 V50 L540,40 L480,52 L420,41 L360,50 L300,42 L240,51 L180,43 L120,50 L60,41 L0,49 Z" fill="#111111"/>
  <path d="M0,400 H600 V350 L540,360 L480,348 L420,359 L360,350 L300,358 L240,349 L180,357 L120,350 L60,359 L0,351 Z" fill="#111111"/>
</svg>`);
const before7 = fs.readFileSync(f7);
const r7 = await squareCorners(f7);
const i7 = await raw(f7);
assertOk('边条是图案本身 → 不补角', r7.changed === false && /图案本身/.test(r7.message), r7.message);
assertOk('**画幅比例不变（3:2）**', i7.W === 600 && i7.H === 400, `${i7.W}×${i7.H}`);
assertOk('文件字节不变', Buffer.compare(before7, fs.readFileSync(f7)) === 0);
assertOk('没产生备份', !fs.existsSync(path.join(TMP, CORNER_BAK_DIR, 'framed.png')));

fs.rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\nFAIL 补直角自检：${failed} 条不通过` : '\nOK cutout-square 全部断言通过');
process.exit(failed ? 1 : 0);
