#!/usr/bin/env node
/**
 * 把历史上传过的底图（data/pattern-swap/in/base-*）批量收为「默认底图」
 *
 * 为什么需要：套图页的预设条只认 preset- 前缀，而以前每次上传的底图都叫 base-<时间>-<原名>，
 * 用户想复用还得重新找图上传。这个脚本把已有的那些一次性转成预设，幂等（同内容不重复写）。
 *
 * 用法：node scripts/import-swap-presets.mjs [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { SWAP_IN_DIR, PRESET_PREFIX, listBasePresets, saveBasePresetFromInput } from '../server/pattern-swap.mjs';

const dry = process.argv.includes('--dry-run');

// base-2026-11-24T23-47-18-049Z-门口场景.png → 门口场景
const labelOf = (f) => {
  const m = f.match(/^base-\d{4}-\d{2}-\d{2}T[\d-]+Z-(.+)$/);
  return m ? m[1].replace(/\.[^.]+$/, '') : f.replace(/^base-/, '').replace(/\.[^.]+$/, '');
};

fs.mkdirSync(SWAP_IN_DIR, { recursive: true });
const files = fs.readdirSync(SWAP_IN_DIR)
  .filter((f) => f.startsWith('base-') && /\.(png|jpe?g|webp|bmp)$/i.test(f));

const before = listBasePresets().length;
let added = 0;
let deduped = 0;

for (const f of files) {
  const label = labelOf(f);
  if (dry) {
    console.log(`[dry] 将导入 ${f} → ${PRESET_PREFIX}${label}`);
    continue;
  }
  try {
    const r = saveBasePresetFromInput(f, label);
    if (r.deduped) { deduped += 1; console.log(`跳过（已存在同图）：${f} → ${r.file}`); }
    else { added += 1; console.log(`导入 ${f} → ${r.file}`); }
  } catch (e) {
    console.error(`失败 ${f}：${e?.message ?? e}`);
  }
}

const after = listBasePresets().length;
console.log(`\n底图 ${files.length} 张：新增 ${added}，已存在 ${deduped}；默认底图 ${before} → ${after}`);
