/**
 * 抠图产物 · 逐张「加宽 1cm」（工厂对带边框地垫的要求）
 *
 * 口径（老板 2026-11-28 定）：
 *   · 四边各往外扩 1cm：画布变大，用边缘像素向外复制补一圈（图案本身不缩、不变形）。
 *     40×60cm 的地垫产物按 42×62cm 的比例出；像素按订单规格逐轴换算（宽边 px/cm、高边 px/cm 各算各的）。
 *   · 哪些图加：页面上逐张勾选（开关存 data/cutout/bleed.json，键 = 收件目录文件名，同 ratios.json 口径）。
 *   · 在哪一步加：出图后自动加、直接存进产物（回填淘金用的就是加宽后的图）；
 *     加宽前的原图留在 out/.nobleed/<产物文件名>，取消勾选即还原。
 *
 * 幂等：已有 .nobleed 原图时永远从原图重算，勾选/取消多少次都不会越扩越大。
 * 重抠：出了新图后先丢掉旧的 .nobleed 原图（它对应的是上一张），再按开关决定要不要加宽。
 */
import fs from 'node:fs';
import path from 'node:path';
import { dimsCm } from './carousel-order.mjs';
import { outputFileFor, OUTPUT_JPEG_QUALITY } from './cutout-output.mjs';

let sharpLib = null;
try { sharpLib = (await import('sharp')).default; } catch { /* 没装就报错，不静默出错图 */ }

export const BLEED_CM = 1;
export const NOBLEED_DIR = '.nobleed';

/** 开关表文件。CUTOUT_BLEED_CONFIG 可覆盖路径（验证脚本隔离用，同 CUTOUT_RATIO_CONFIG） */
export const BLEED_CONFIG_FILE = process.env.CUTOUT_BLEED_CONFIG
  ? path.resolve(process.env.CUTOUT_BLEED_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'bleed.json');

/* ── 开关表 ─────────────────────────────────────────── */

export function loadBleed() {
  try {
    const j = JSON.parse(fs.readFileSync(BLEED_CONFIG_FILE, 'utf8'));
    return { updatedAt: j?.updatedAt ?? null, items: j?.items && typeof j.items === 'object' ? j.items : {} };
  } catch {
    return { updatedAt: null, items: {} };
  }
}

export function isBleedOn(name) {
  return loadBleed().items[String(name ?? '').trim()] === true;
}

export function setBleedFlag(name, on) {
  const key = String(name ?? '').trim();
  if (!key) throw new Error('图片名不能为空');
  const reg = loadBleed();
  if (on) reg.items[key] = true; else delete reg.items[key];
  reg.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(BLEED_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(BLEED_CONFIG_FILE, `${JSON.stringify(reg, null, 2)}\n`);
  return { name: key, on: !!on };
}

/* ── 订单尺寸 ───────────────────────────────────────── */

/**
 * 从 in/index.json 取这张图的订单规格尺寸（cm）。规格优先，商品名兜底；必须长短边都认得出。
 * @returns {{long:number, short:number, text:string}|null}
 */
export function orderDimsCm(inAbs, name) {
  return orderDimsMap(inAbs).get(name) ?? null;
}

/** 一次读 index.json，算出整目录「文件名 → 订单尺寸」（状态接口逐行用，别每行重读一次文件） */
export function orderDimsMap(inAbs) {
  const map = new Map();
  let idx;
  try { idx = JSON.parse(fs.readFileSync(path.join(path.resolve(inAbs), 'index.json'), 'utf8')); } catch { return map; }
  for (const im of idx?.images ?? []) {
    if (im?.file) {
      const d = dimsOfImage(im);
      if (d) map.set(im.file, d);
    }
  }
  return map;
}

function dimsOfImage(im) {
  // 只信 spec（订单规格字段）。
  //
  // 不能保底到标题：「1 件猫咪趣味文字 ... 100% 聚酯纤维可机洗矩形大号门」这种标题会被
  // 共享解析器 parseDimsCm 拿任意两个数字当成尺寸对，算出 {long:254, short:2.5}（254 = 100×2.54，
  // 被当成英寸；2.5 是另一个数字）。拿这种尺寸去 bleedPx 会得出「上下各补 512px」，图直接变形。
  // 加宽是给印刷留出血，宁可读不出就不加，也不能拿错尺寸乱扩。
  const specs = (im?.orders ?? []).map((o) => o?.spec).filter((t) => typeof t === 'string' && t.trim());
  for (const t of specs) {
    const d = dimsCm(t);
    if (d?.long && d?.short) return { long: d.long, short: d.short, text: t.trim() };
  }
  return null;
}

/**
 * 每边要补多少像素：按图的朝向把长短边对上（横图宽=长边，竖图高=长边），逐轴换算 1cm 的像素。
 * @returns {{x:number, y:number}} 左右各 x、上下各 y
 */
export function bleedPx(width, height, dims, cm = BLEED_CM) {
  const [wCm, hCm] = width >= height ? [dims.long, dims.short] : [dims.short, dims.long];
  return { x: Math.round((width / wCm) * cm), y: Math.round((height / hCm) * cm) };
}

/* ── 原图备份 ───────────────────────────────────────── */

/** 某主干在 .nobleed/ 里的加宽前原图；没有 → null */
export function nobleedFileFor(outDir, stem) {
  return outputFileFor(path.join(path.resolve(outDir), NOBLEED_DIR), stem);
}

/** 删除用：某主干的 .nobleed 原图候选路径（两种扩展名） */
export function nobleedCandidates(outDir, stem) {
  const d = path.join(path.resolve(outDir), NOBLEED_DIR);
  return ['.jpg', '.png'].map((e) => path.join(d, `${stem}${e}`));
}

/** 出了新图：丢掉上一张的 .nobleed 原图（不然取消勾选会把旧图还原回来） */
export function dropNobleed(outDir, stem) {
  for (const p of nobleedCandidates(outDir, stem)) if (fs.existsSync(p)) fs.rmSync(p, { force: true });
}

/* ── 加宽 / 还原 ────────────────────────────────────── */

async function encodeLike(img, ext) {
  // 转 JPG 必须先 flatten：JPEG 不支持 alpha，直接编会把透明像素按原始 RGB 落成黑块。
  // 与 cutout-output.mjs 的 finalizeOutput 同口径（铺白），否则同一张图走加宽/不走加宽会出两种底色。
  return ext === '.png'
    ? img.png().toBuffer()
    : img.flatten({ background: '#ffffff' })
      .jpeg({ quality: OUTPUT_JPEG_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
}

/**
 * 四边镜像补边（代替 `extendWith:'copy'`）。
 *
 * 为什么不用 copy：copy 把最外圈像素原样往外铺，遇到做旧/锈蚀/渐变的边框会变成
 * 一条纯色平带，跟纹理拼在一起很违和（实测 WHAT HAPPENS IN THE CATIO 这类图）。
 * 镜像反射把边缘区域翻转铺出去，纹理连续、没有硬切边。
 *
 * 做法：把「贴着边的那一条」整体镜像到外面，**原图像素一个不动**。
 *   · 左/右：取挨着该边的 lx 列翻转 → 铺到外侧
 *   · 上/下：取挨着该边的 ry 行翻转 → 铺到外侧
 *   · 四个角：左/右条带的对应角区再上下翻转一次，保证角上也连续
 *
 * 为什么用 raw 手工拼而不是反复 extract：extract 每次都从原 buffer 重新解码整图，
 * 1920×1280 的 PNG 解一次就是 7.3MB，拼一整圈要解 8 次——纯浪费。这里只解码一次。
 *
 * 不用 AI 扩图的原因：项目已接的三个通道（SenseNova /images/edits、火山方舟
 * /images/generations、豆包网页版）都没有 mask 参数，做不了「只补空白、原图不动」
 * 的真扩图；没有 mask 只能整图重绘，而这批图全是文字（CATIO、TATTOO STUDIOO 等），
 * 重绘会把字母画错，印刷品直接报废。
 *
 * @returns {Promise<{buffer:Buffer, px:{x:number,y:number}}>} px = **实际用了**的像素数
 */
async function mirrorExpand(buf, px) {
  const { x: bx, y: by } = px;
  if (bx <= 0 && by <= 0) return { buffer: buf, px: { x: 0, y: 0 } };

  const { data, info } = await sharpLib(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;

  // 镜像条带不能比图本身还宽/高，否则会与自己重叠。超出就截到一半，并把实际值返回出去
  // （否则调用方按原 px 算出的 after 尺寸与实际落盘尺寸不符）。
  const lx = Math.min(bx, Math.floor(W / 2));
  const ry = Math.min(by, Math.floor(H / 2));
  const OW = W + 2 * lx, OH = H + 2 * ry;
  const out = Buffer.alloc(OW * OH * ch);

  // 取原图某像素（越界就夹住，避免边缘外取到脏数据）
  const src = (x, y) => {
    const sx = x < 0 ? 0 : x >= W ? W - 1 : x;
    const sy = y < 0 ? 0 : y >= H ? H - 1 : y;
    return (sy * W + sx) * ch;
  };

  // 逐像素填：把输出坐标映射回「镜像后」的源坐标
  for (let oy = 0; oy < OH; oy++) {
    // 纵向：上方 ry 行镜像，中间原图，下方 ry 行镜像
    let sy;
    let flipY = false;
    if (oy < ry) { sy = ry - 1 - oy; flipY = true; }
    else if (oy < ry + H) { sy = oy - ry; }
    else { sy = H - 1 - (oy - ry - H); flipY = true; }
    if (flipY && sy < 0) sy = 0;
    for (let ox = 0; ox < OW; ox++) {
      let sx;
      if (ox < lx) { sx = lx - 1 - ox; }
      else if (ox < lx + W) { sx = ox - lx; }
      else { sx = W - 1 - (ox - lx - W); }
      if (sx < 0) sx = 0;
      const s = src(sx, sy);
      const o = (oy * OW + ox) * ch;
      for (let c = 0; c < ch; c++) out[o + c] = data[s + c];
    }
  }

  return {
    buffer: await sharpLib(out, { raw: { width: OW, height: OH, channels: ch } }).png().toBuffer(),
    px: { x: lx, y: ry },
  };
}

/**
 * 给某张产物四边各扩 1cm（幂等：有 .nobleed 原图就从原图算）。
 * @param {{outDir:string, inDir:string, name:string}} p name = 收件目录文件名
 * @returns {Promise<{ok:boolean, file?:string, message:string, px?:{x:number,y:number}, dims?:object, before?:string, after?:string}>}
 */
export async function applyBleed({ outDir, inDir, name }) {
  const stem = path.basename(name, path.extname(name));
  const cur = outputFileFor(outDir, stem);
  if (!cur) return { ok: false, message: '还没有产物，抠完会自动加宽' };
  if (!sharpLib) return { ok: false, message: '未安装 sharp，没法加宽' };
  const dims = orderDimsCm(inDir, name);
  if (!dims) return { ok: false, message: '订单规格里读不出地垫尺寸（要像「40cmX60cm」这样长宽都有），没法换算 1cm 是多少像素' };

  const backupDir = path.join(path.resolve(outDir), NOBLEED_DIR);
  fs.mkdirSync(backupDir, { recursive: true });
  let orig = nobleedFileFor(outDir, stem);
  if (!orig) {
    orig = path.join(backupDir, path.basename(cur));
    fs.copyFileSync(cur, orig);
  }
  const buf = fs.readFileSync(orig);
  const meta = await sharpLib(buf).metadata();
  const want = bleedPx(meta.width, meta.height, dims);
  const { buffer: expanded, px } = await mirrorExpand(buf, want);
  const out = await encodeLike(sharpLib(expanded), path.extname(orig).toLowerCase());
  // 产物扩展名跟原图走（原图是 .jpg 就写 .jpg）；与当前产物扩展名不同时清掉旧的那份
  const dst = path.join(path.resolve(outDir), path.basename(orig));
  const tmp = dst + '.tmp';
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, dst);
  if (path.resolve(cur) !== path.resolve(dst) && fs.existsSync(cur)) fs.rmSync(cur, { force: true });
  // px 用 mirrorExpand 回报的**实际值**：条带被夹到图宽/高一半时，实际加的比换算值少，
  // 按换算值报尺寸会与实际落盘大小不符（会骗到页面和自检）。
  const clamped = px.x < want.x || px.y < want.y;
  return {
    ok: true, file: dst, px, dims, clamped,
    before: `${meta.width}×${meta.height}`, after: `${meta.width + 2 * px.x}×${meta.height + 2 * px.y}`,
    message: `已加宽 ${BLEED_CM}cm（按 ${dims.long}×${dims.short}cm：左右各 ${px.x}px、上下各 ${px.y}px，${meta.width}×${meta.height} → ${meta.width + 2 * px.x}×${meta.height + 2 * px.y}）`
      + (clamped ? `；注意：图太小，镜像条带已截到图的一半，实际比 ${BLEED_CM}cm 少` : ''),
  };
}

/** 取消加宽：把 .nobleed 原图放回产物位置。没有原图（本来就没加宽过）→ 什么都不做 */
export function removeBleed({ outDir, name }) {
  const stem = path.basename(name, path.extname(name));
  const orig = nobleedFileFor(outDir, stem);
  if (!orig) return { ok: true, restored: false, message: '本来就没加宽' };
  const outAbs = path.resolve(outDir);
  for (const e of ['.jpg', '.png']) {
    const p = path.join(outAbs, `${stem}${e}`);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  const dst = path.join(outAbs, path.basename(orig));
  fs.renameSync(orig, dst);
  return { ok: true, restored: true, file: dst, message: '已还原成加宽前的原图' };
}
