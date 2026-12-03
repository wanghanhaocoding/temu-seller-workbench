#!/usr/bin/env node
/**
 * 批量补直角：把 out 目录里已完成的抠图产物四角的背景色填成主体色（满幅矩形）。
 *
 * 用途：补角是后来加的，之前出好的图不用重抠（重抠要花 Codex 与豆包额度），直接就地补。
 * 幂等：已补过的会从 .cornerbak 备份重算，反复跑不会越填越花；本来就是直角的原样不动。
 *
 * 用法：
 *   node scripts/squarize-cutout.mjs                # 处理 data/cutout/out 下全部产物
 *   node scripts/squarize-cutout.mjs --dry-run      # 只报会动哪些，不写文件
 *   node scripts/squarize-cutout.mjs 某文件.jpg      # 只处理一个文件
 *   node scripts/squarize-cutout.mjs 某目录          # 处理指定目录
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { squareCorners, CORNER_BAK_DIR, isSquareOn } from '../server/cutout-square.mjs';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targets = args.filter((a) => !a.startsWith('-'));

const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const DEFAULT_DIR = path.join(process.cwd(), 'data', 'cutout', 'out');

/** 收集要处理的文件：单个文件原样返回，目录则取一层里的图片（跳过备份目录） */
function collect(targetsArg) {
  const list = [];
  for (const t of targetsArg) {
    const abs = path.resolve(t);
    if (!fs.existsSync(abs)) { console.log(`跳过（不存在）：${t}`); continue; }
    if (fs.statSync(abs).isDirectory()) {
      for (const name of fs.readdirSync(abs)) {
        if (name === CORNER_BAK_DIR) continue;
        if (!IMG_EXTS.has(path.extname(name).toLowerCase())) continue;
        list.push(path.join(abs, name));
      }
    } else {
      list.push(abs);
    }
  }
  return list.sort();
}

if (!isSquareOn()) {
  console.log('⚠ CUTOUT_SQUARE_CORNERS=off：开关是关的，但这个脚本是手动执行，继续处理。');
}

const files = collect(targets.length ? targets : [DEFAULT_DIR]);
console.log(`补直角${dryRun ? '（演练，不写文件）' : ''}：${files.length} 个文件`);

let changed = 0, kept = 0, failed = 0;
for (const f of files) {
  try {
    // 演练：拷到临时目录上跑一遍真实判定（幂等 + 不碰备份），再丢掉副本
    let target = f;
    let tmpDir = null;
    if (dryRun) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'squarize-'));
      target = path.join(tmpDir, path.basename(f));
      fs.copyFileSync(f, target);
    }
    const r = await squareCorners(target);
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    const tag = r.changed ? (dryRun ? '将补角' : '✓') : '-';
    if (r.changed) changed += 1; else kept += 1;
    console.log(`  ${tag} ${path.basename(f)}：${r.message}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✗ ${path.basename(f)}：${String(e?.message ?? e)}`);
  }
}

console.log(dryRun
  ? '演练结束（没有写任何文件）'
  : `完成：补角 ${changed}，未改 ${kept}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
