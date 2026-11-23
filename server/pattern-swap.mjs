/**
 * 套图（pattern swap）—— 把「图案图」套到「底图」的商品上
 *
 * 手工流程就是在豆包里丢两张图 + 一句「把第二个的图案套到第一个上」。本模块把这条固定链路
 * 收进页面：两张图（base = 实拍场景底图 / pattern = 只要图案的那张）→ 豆包网页版出图。
 *
 * 为什么两张图一起给：只给底图，模型只能瞎猜图案；只给图案，褶皱、悬挂、光影全丢。
 * 两张一起给，模型才能「保留第一张的场景与形态、只把表面图案换成第二张的」。
 *
 * 与抠图的区别：抠图要**去掉**背景，套图要**保留**背景（实拍场景本身就是要的）。
 * 所以提示词模板不共用 —— 抠图的模板里写死了「去掉背景/薄景/纯色底」，套图用它等于毁图。
 */

import fs from 'node:fs';
import path from 'node:path';

import { generateOne } from './doubao-web.mjs';
import { readImageInfo } from './pod-image/imageinfo.mjs';

export const SWAP_IN_DIR = process.env.PATTERN_SWAP_IN ? path.resolve(process.env.PATTERN_SWAP_IN) : path.resolve('data', 'pattern-swap', 'in');
export const SWAP_OUT_DIR = process.env.PATTERN_SWAP_OUT ? path.resolve(process.env.PATTERN_SWAP_OUT) : path.resolve('data', 'pattern-swap', 'out');

export const MAX_SWAP_BYTES = 30 * 1024 * 1024;
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
export const ROLES = new Set(['base', 'pattern']);

/** 默认提示词：手工流程里那句话的完整版（多写约束，避免模型顺手改场景/换商品） */
export const DEFAULT_SWAP_PROMPT = [
  '生成图片：把第二张图的图案套到第一张图的商品上。',
  '保留第一张图里的实拍场景、光线、商品形态、褶皱、悬挂方式与透视，只替换商品表面的图案与配色；',
  '图案要按第一张图里商品的实际形状与走向贴合（跟着褶皱与透视走），不拉伸、不镜像、不裁切、不重复平铺；',
  '商品上原有的其它图案、文字、水印全部去掉，不新增任何元素。',
].join('');

const safeName = (n) => String(n ?? '').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(0, 60);

/** 存一张输入图（base / pattern）。文件名由服务端生成，客户端只提供扩展名 */
export function saveSwapInput(role, filename, buf) {
  const r = String(role ?? '');
  if (!ROLES.has(r)) throw new Error('role 只能是 base 或 pattern');
  const ext = path.extname(String(filename ?? '')).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) throw new Error('不支持的图片格式：' + (ext || '(无扩展名)') + '（支持 jpg/png/webp/bmp）');
  if (!buf || !buf.length) throw new Error('图片内容为空');
  if (buf.length > MAX_SWAP_BYTES) throw new Error('图片超过 ' + Math.round(MAX_SWAP_BYTES / 1048576) + 'MB 上限');

  fs.mkdirSync(SWAP_IN_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = r + '-' + stamp + '-' + (safeName(path.basename(String(filename), ext)) || 'img') + ext;
  fs.writeFileSync(path.join(SWAP_IN_DIR, name), buf);
  const info = readImageInfo(path.join(SWAP_IN_DIR, name));
  return { ok: true, role: r, name, bytes: buf.length, width: info.width, height: info.height };
}

/** 输入图落盘路径（只允许 in 目录里的文件名，防路径穿越） */
export function swapInputPath(name) {
  const p = path.join(SWAP_IN_DIR, path.basename(String(name ?? '')));
  if (!p.startsWith(SWAP_IN_DIR + path.sep)) throw new Error('非法文件名');
  if (!fs.existsSync(p)) throw new Error('找不到输入图：' + name + '（可能已被清理，请重新上传）');
  return p;
}

export function swapOutputPath(file) {
  const p = path.join(SWAP_OUT_DIR, path.basename(String(file ?? '')));
  if (!p.startsWith(SWAP_OUT_DIR + path.sep)) throw new Error('非法文件名');
  if (!fs.existsSync(p)) throw new Error('找不到产物：' + file);
  return p;
}

/**
 * 跑一次套图。
 * @param {{baseName:string, patternName:string, prompt?:string, ratio?:string, onStep?:(s:string)=>void}} o
 * @returns {Promise<{ok:true, file:string, bytes:number, width:number, height:number, ms:number}>}
 */
export async function generateSwap({ baseName, patternName, prompt, ratio = '自动', onStep } = {}) {
  const base = swapInputPath(baseName);
  const pattern = swapInputPath(patternName);
  const text = String(prompt ?? '').trim() || DEFAULT_SWAP_PROMPT;

  fs.mkdirSync(SWAP_OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const basename = 'swap-' + stamp;

  const t0 = Date.now();
  const r = await generateOne({
    // 顺序不能反：模型按「第一张=底图、第二张=图案」理解提示词里的「第一张/第二张」
    imagePaths: [base, pattern],
    prompt: text,
    ratio,
    outDir: SWAP_OUT_DIR,
    basename,
    onStep,
  });
  const file = path.basename(r.file);
  const info = readImageInfo(path.join(SWAP_OUT_DIR, file));
  const bytes = fs.statSync(path.join(SWAP_OUT_DIR, file)).size;
  return { ok: true, file, bytes, width: info.width, height: info.height, ms: Date.now() - t0 };
}

/** 抠图收件目录（与 cutout-task.mjs 的 DEFAULT_IN_DIR 同值；套完直接进抠图队列用） */
export const CUTOUT_IN_DIR = process.env.CUTOUT_IN_DIR ? path.resolve(process.env.CUTOUT_IN_DIR) : path.resolve('data', 'cutout', 'in');

/**
 * 把套图产物复制进抠图收件目录 —— 「套完直接抠」，不用手动下载再搬文件。
 * 用**复制**而不是移动：产物留在 out 里，页面还能预览/下载；抠图那边按它自己的命名规则落产物。
 * 重名自动加 -1/-2，不覆盖已有图。
 */
export function sendOutputsToCutout(files = []) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (!list.length) throw new Error('没有要送入的产物');
  fs.mkdirSync(CUTOUT_IN_DIR, { recursive: true });
  const copied = [];
  for (const f of list) {
    const src = swapOutputPath(f);
    // 产物本身就带 swap- 前缀，别再叠一层（否则会变成 swap-swap-…）
    const stem = path.basename(String(f), path.extname(String(f)));
    let dst = path.join(CUTOUT_IN_DIR, stem + '.png');
    let n = 1;
    while (fs.existsSync(dst)) dst = path.join(CUTOUT_IN_DIR, `${stem}-${n++}.png`);
    fs.copyFileSync(src, dst);
    copied.push(path.basename(dst));
  }
  return { ok: true, copied: copied.length, files: copied, dir: CUTOUT_IN_DIR };
}
