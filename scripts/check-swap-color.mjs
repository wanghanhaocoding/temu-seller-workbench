#!/usr/bin/env node
/**
 * 手动核对：套图产物有没有把「图案底色」套上去。
 *
 * 用法：
 *   node scripts/check-swap-color.mjs <图案图> <产物文件或目录> [...]
 *   node scripts/check-swap-color.mjs            # 图案取 in 目录里最新的 pattern-*，产物扫 out 目录
 *
 * 为什么是手动工具而不是自动拦截：这个指标是启发式的（场景里的米色地毯、木地板也会命中同一色系），
 * 自动报警容易误报或漏报。所以出图流程只在返回值里带一份数据 + 一句「可能」提示，
 * 真要逐张确认时跑这个脚本。判定基准（2026-12-05）：图案自身 67%，套成白底的产物只有 2.95%。
 */
import fs from 'node:fs';
import path from 'node:path';

import { patternBaseColor, baseColorShare, BASE_COLOR_MIN_SHARE } from '../server/pattern-swap.mjs';

const args = process.argv.slice(2);
const IN_DIR = path.join(process.cwd(), 'data', 'pattern-swap', 'in');
const OUT_DIR = path.join(process.cwd(), 'data', 'pattern-swap', 'out');

function newestPattern() {
  const list = fs.readdirSync(IN_DIR)
    .filter((n) => n.startsWith('pattern-') && /\.(png|jpe?g|webp)$/i.test(n))
    .map((n) => ({ n, t: fs.statSync(path.join(IN_DIR, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  return list.length ? path.join(IN_DIR, list[0].n) : null;
}

function collectOutputs(targets) {
  const out = [];
  for (const t of targets) {
    const abs = path.resolve(t);
    if (!fs.existsSync(abs)) { console.log(`跳过（不存在）：${t}`); continue; }
    if (fs.statSync(abs).isDirectory()) {
      for (const n of fs.readdirSync(abs)) {
        if (/\.(png|jpe?g|webp)$/i.test(n)) out.push(path.join(abs, n));
      }
    } else out.push(abs);
  }
  return out.sort();
}

const patternFile = args[0] ? path.resolve(args[0]) : newestPattern();
if (!patternFile) {
  console.error('找不到图案图：请显式指定一个 pattern 文件');
  process.exit(2);
}
const outputs = collectOutputs(args.length > 1 ? args.slice(1) : [OUT_DIR]);

const c = await patternBaseColor(patternFile);
if (!c) {
  console.error('取不到图案底色（sharp 未安装或图读不了）');
  process.exit(2);
}
console.log(`图案：${path.basename(patternFile)}`);
console.log(`底色：${c.hex} rgb(${c.r},${c.g},${c.b})，在图案里占 ${(c.share * 100).toFixed(1)}%`);
console.log(`阈值：${(BASE_COLOR_MIN_SHARE * 100).toFixed(0)}% 以下判为「可能没套上」\n`);

// 早于图案文件的产物不可能套的是这张图案，直接跳过（否则整个 out 目录会被全部标黄）
const patternMtime = fs.statSync(patternFile).mtimeMs;
let bad = 0, checked = 0, skipped = 0;
for (const f of outputs) {
  if (fs.statSync(f).mtimeMs < patternMtime) { skipped += 1; continue; }
  const share = await baseColorShare(f, c);
  if (share == null) { console.log(`  ?  ${path.basename(f)}：读不了`); continue; }
  checked += 1;
  const ok = share >= BASE_COLOR_MIN_SHARE;
  if (!ok) bad += 1;
  console.log(`  ${ok ? '✅' : '⚠'}  ${path.basename(f)}：底色占 ${(share * 100).toFixed(2)}%`);
}
console.log(`\n检查 ${checked} 张（早于图案的 ${skipped} 张已跳过），可疑 ${bad} 张（启发式判断，最终以肉眼为准）`);
process.exit(0);
