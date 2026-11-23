/**
 * 出图比例 · 逐张覆盖
 *
 * 为什么需要：任务配置里的「出图比例」是**全局**一档，但一批图里各商品面板的
 * 宽高比并不相同（有的是 3:2，有的是 2:3）。用全局一档去抠，注定有一部分图被
 * 拉成错的比例 —— 而豆包只认固定 8 档，提示词里写「按面板比例」它并不理会。
 *
 * 所以给每张图一个可改的比例：默认跟随全局（大部分是 3:2），个别不对的单独覆盖。
 * 覆盖存 `data/cutout/ratios.json`（键 = 收件目录里的文件名），
 * **不写进 in/index.json** —— 那个文件每次拉取都会重写，覆盖会被抹掉。
 *
 * 「自动」= 不干预，让豆包自己决定（等于不设比例）。
 */

import fs from 'node:fs';
import path from 'node:path';

import { SUPPORTED_RATIOS } from './doubao-web.mjs';

/** 覆盖表文件。CUTOUT_RATIO_CONFIG 可覆盖路径（验证脚本隔离用，同 CUTOUT_PULL_CONFIG） */
export const RATIO_CONFIG_FILE = process.env.CUTOUT_RATIO_CONFIG
  ? path.resolve(process.env.CUTOUT_RATIO_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'ratios.json');

function file() { return RATIO_CONFIG_FILE; }

/** 读覆盖表。文件缺失/损坏一律回空表（不该让抠图链路崩） */
export function loadRatios() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const ratios = j?.ratios && typeof j.ratios === 'object' ? j.ratios : {};
    return { updatedAt: j?.updatedAt ?? null, ratios };
  } catch {
    return { updatedAt: null, ratios: {} };
  }
}

function persist(reg) {
  const p = file();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  reg.updatedAt = new Date().toISOString();
  fs.writeFileSync(p, `${JSON.stringify(reg, null, 2)}\n`);
}

/**
 * 设/清某张图的出图比例。
 * @param {string} name 收件目录里的文件名（如 SKC99101221525.jpg）
 * @param {string|null} ratio DOUBAO_RATIOS 之一；null / '' = 清除覆盖（回到跟随全局）
 * @returns {{name:string, ratio:string|null}} 生效值（null = 已回到跟随全局）
 */
export function saveRatio(name, ratio) {
  const key = String(name ?? '').trim();
  if (!key) throw new Error('图片名不能为空');
  const reg = loadRatios();
  if (ratio == null || ratio === '') {
    delete reg.ratios[key];
    persist(reg);
    return { name: key, ratio: null };
  }
  if (!SUPPORTED_RATIOS.includes(ratio)) {
    throw new Error(`不支持的比例 ${JSON.stringify(ratio)}（可选：${SUPPORTED_RATIOS.join(' / ')}）`);
  }
  reg.ratios[key] = ratio;
  persist(reg);
  return { name: key, ratio };
}

/** 某张图的有效比例：逐张覆盖优先，否则跟随全局默认 */
export function ratioFor(name, fallback) {
  const reg = loadRatios();
  return reg.ratios[String(name ?? '').trim()] ?? fallback;
}
