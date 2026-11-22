/**
 * 反推提示词（品类）· 逐张覆盖
 *
 * 为什么需要：品类是**按订单规格/商品名自动识别**的，但识别不了的情况很多 ——
 * 规格是纯尺寸（「40cmX60cm」）、商品名里没有品类词、或者识别出来但其实不对。
 * 认不出来的图只能吃通用反推指令，而不同品类的描述重点完全不同
 * （地垫要讲防滑底与绒高，收纳箱要讲折叠结构与尺寸），通用指令只能给个平均水准。
 *
 * 所以给每张图一个可改的品类：默认跟随自动识别，人工在下拉里指定或改回自动。
 * 覆盖存 `data/cutout/category-overrides.json`（键 = 收件目录里的文件名），
 * **不写进 in/index.json** —— 那个文件每次拉取都会重写，覆盖会被抹掉
 * （与 ratios.json 同一条理由）。
 *
 * 只认品类库里已有的品类名：不允许手输新名字 —— 那会造出一个没有 instruction
 * 的品类，等于静默退回通用指令。
 */

import fs from 'node:fs';
import path from 'node:path';

import { loadCategories } from './cutout-categories.mjs';

/** 覆盖表文件。CUTOUT_CATEGORY_CONFIG 可覆盖路径（验证脚本隔离用，同 CUTOUT_PULL_CONFIG） */
export const CATEGORY_CONFIG_FILE = process.env.CUTOUT_CATEGORY_CONFIG
  ? path.resolve(process.env.CUTOUT_CATEGORY_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'category-overrides.json');

function file() { return CATEGORY_CONFIG_FILE; }

/** 读覆盖表。文件缺失/损坏一律回空表（不该让抠图链路崩） */
export function loadCategoryOverrides() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    const categories = j?.categories && typeof j.categories === 'object' ? j.categories : {};
    return { updatedAt: j?.updatedAt ?? null, categories };
  } catch {
    return { updatedAt: null, categories: {} };
  }
}

function persist(reg) {
  const p = file();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  reg.updatedAt = new Date().toISOString();
  fs.writeFileSync(p, `${JSON.stringify(reg, null, 2)}\n`);
}

/**
 * 设/清某张图的反推品类。
 * @param {string} name 收件目录里的文件名（如 SKC99101221525.jpg）
 * @param {string|null} category 品类库里已有的品类名；null / '' / '自动' = 清除覆盖（回到自动识别）
 * @returns {{name:string, category:string|null}} 生效值（null = 已回到自动识别）
 */
export function saveCategory(name, category) {
  const key = String(name ?? '').trim();
  if (!key) throw new Error('图片名不能为空');
  const reg = loadCategoryOverrides();

  const clean = category == null || category === '' || category === '自动' ? null : String(category).trim();
  if (clean === null) {
    delete reg.categories[key];
    persist(reg);
    return { name: key, category: null };
  }
  // 只认库里有的品类：手输新名字会造出没有 instruction 的空品类，静默退回通用指令
  if (!loadCategories().some((c) => c.name === clean)) {
    throw new Error(`品类不存在：${JSON.stringify(clean)}（只认「品类反推提示词」里已配的品类）`);
  }
  reg.categories[key] = clean;
  persist(reg);
  return { name: key, category: clean };
}

/**
 * 某张图的有效品类名：逐张覆盖优先，否则回自动识别的结果（可能为 null）。
 */
export function categoryFor(name, autoName) {
  const reg = loadCategoryOverrides();
  return reg.categories[String(name ?? '').trim()] ?? autoName ?? null;
}
