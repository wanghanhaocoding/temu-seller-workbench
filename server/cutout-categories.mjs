/**
 * 按品类自定义「给 Codex 的反推指令」
 *
 * 为什么要有：反推指令原来是全局一份（server/cutout/ask-template.txt）。但不同品类的
 * 描述重点完全不同 —— 收纳箱要讲折叠结构/透气网格/尺寸规格，地垫要讲防滑底/绒高/印花对版，
 * 毛巾要讲克重/缝边/毛圈。一份通用指令只能给出「平均水准」的描述，抠出来的图就会丢品类关键特征。
 * 这里让用户按品类各写一段要求，抠图时按订单规格认出品类别，拼在通用反推指令后面。
 *
 * 存储：data/cutout/categories.json（与 pull/auto 同一套 JSON 配置套路；
 *      CUTOUT_CATEGORIES_CONFIG 可覆盖路径，供验证脚本隔离，理由同 TEMU_DB_PATH）
 * 识别：订单规格（in/index.json 的 images[].orders[].spec）里命中品类关键词即归入该类
 * 生效点：cutout-task.mjs 的 runItem —— 页面抠图与服务端自动抠图两条路都走它，改一处两边生效
 *
 * 本模块刻意不 import 任何 server 模块：cutout-task.mjs 要反过来用它，
 * 互相 import 会成环。品类识别只需要「读一个窄字段」，自己读比共享 api-server 的
 * cutoutOrderMeta（那个要拼店铺/SKC/订单全量信息）更干净。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 配置文件路径（环境变量可覆盖：测试隔离用） */
export const CATEGORIES_CONFIG_FILE = process.env.CUTOUT_CATEGORIES_CONFIG
  ? path.resolve(process.env.CUTOUT_CATEGORIES_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'categories.json');

/** 单段指令长度上限：拼进反推指令的，太长只会稀释 Codex 的注意力 */
export const MAX_INSTRUCTION_CHARS = 2000;
/** 品类名长度上限 */
export const MAX_NAME_CHARS = 40;
/** 品类数量上限：够用即可，防止配置文件被当成垃圾场 */
export const MAX_CATEGORIES = 50;
/** 单个品类最多几个命中词 */
export const MAX_KEYWORDS = 20;

const DEFAULTS = { categories: [] };

/** 关键词收口：数组或「逗号/分号/空格」分隔的字符串都认，trim + 去重 + 限量 */
function normalizeKeywords(raw) {
  const list = Array.isArray(raw)
    ? raw.map((k) => String(k ?? '').trim())
    : String(raw ?? '').split(/[,，;；\s]+/).map((s) => s.trim());
  return [...new Set(list.filter(Boolean))].slice(0, MAX_KEYWORDS);
}

/** 归一化一条品类记录；不合法返回 null（保存时整体报错，读取时跳过） */
function normalizeCat(raw) {
  const name = String(raw?.name ?? '').trim();
  const instruction = String(raw?.instruction ?? '').trim();
  if (!name || !instruction) return null;
  if (name.length > MAX_NAME_CHARS || instruction.length > MAX_INSTRUCTION_CHARS) return null;
  return { name, keywords: normalizeKeywords(raw?.keywords), instruction };
}

/** 读品类库。文件缺失/损坏 → 空列表（等于「没有自定义指令」，与加这个功能之前完全一致） */
export function loadCategories() {
  try {
    const j = JSON.parse(fs.readFileSync(CATEGORIES_CONFIG_FILE, 'utf8'));
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(j?.categories) ? j.categories : []) {
      const c = normalizeCat(raw);
      if (!c || seen.has(c.name)) continue;   // 同名去重：保留第一条
      seen.add(c.name);
      out.push(c);
    }
    return out;
  } catch {
    return [...DEFAULTS.categories];
  }
}

/**
 * 整份替换保存（页面编辑器提交整个列表，后端统一归一化校验）。
 * 有一条不合法就整体抛错、什么都不写 —— 不做半保存，否则库里会留下看不懂的中间态。
 */
export function saveCategories(list) {
  if (!Array.isArray(list)) throw new Error('categories 必须是数组');
  if (list.length > MAX_CATEGORIES) throw new Error(`品类最多 ${MAX_CATEGORIES} 个`);
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const c = normalizeCat(raw);
    if (!c) throw new Error('每个品类都要填「品类名」和「反推要求」');
    if (seen.has(c.name)) throw new Error(`品类名重复：${c.name}`);
    seen.add(c.name);
    out.push(c);
  }
  fs.mkdirSync(path.dirname(CATEGORIES_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CATEGORIES_CONFIG_FILE, `${JSON.stringify({ categories: out }, null, 2)}\n`);
  return out;
}

/** 关键词命中判定：文本里含任一关键词即算这一类（大小写不敏感）。没配库 → null */
export function detectCategory(text, cats = loadCategories()) {
  const t = String(text ?? '').toLowerCase();
  if (!t) return null;
  for (const c of cats) {
    for (const k of c.keywords) {
      if (k && t.includes(k.toLowerCase())) return c;
    }
  }
  return null;
}

/**
 * 收件目录里每张图的品类（file → 品类 | null），一次读 index.json 算完整张表。
 *
 * 匹配文本 = **订单规格 + 商品名**，任一处命中就算。
 * 为什么必须两个都看：规格常常是纯尺寸（「40cmX60cm」），品类词在商品名里
 * （「长方形法兰绒地垫…」）；只匹配规格的结果就是大量「未分类」。
 * 商品名优先级更高（先匹配它）—— 规格里的尺寸词可能与多个品类撞。
 *
 * 账本缺失/损坏/没配品类 → 空 Map（不猜品类，全部走通用反推）。
 */
export function categoryMapFor(inAbs) {
  const map = new Map();
  const cats = loadCategories();
  if (!cats.length) return map;
  let images = [];
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(inAbs, 'index.json'), 'utf8'));
    if (Array.isArray(idx?.images)) images = idx.images;
  } catch {
    return map;   // 账本缺失或坏了：不猜品类，全部走通用反推
  }
  for (const im of images) {
    if (!im?.file) continue;
    const orders = im.orders ?? [];
    // 商品名优先：它才是品类词所在处；规格（纯尺寸）只作兜底
    const names = orders.map((o) => o?.title ?? '').filter(Boolean);
    const specs = orders.map((o) => o?.spec ?? '').filter(Boolean);
    const hit = names.map((s) => detectCategory(s, cats)).find(Boolean)
      ?? specs.map((s) => detectCategory(s, cats)).find(Boolean)
      ?? null;
    map.set(im.file, hit);
  }
  return map;
}

/** 单张图的品类；目录不存在/账本没有这张图 → null */
export function categoryForImage(name, inAbs) {
  return categoryMapFor(inAbs).get(name) ?? null;
}

/**
 * 拼在通用反推指令后面的品类段。没有品类、或该品类没写要求 → 空串（对提示词零影响）。
 * 明确写出「冲突时以这里为准」：用户按品类写要求，就是为了压过通用模板的平均口径。
 */
export function categoryAskSuffix(cat) {
  const instr = String(cat?.instruction ?? '').trim();
  if (!instr) return '';
  return `\n\n【品类专项要求】以下是用户为「${cat.name}」这一类商品单独指定的反推要求，与上面的通用要求冲突时以这里为准：\n${instr}`;
}
