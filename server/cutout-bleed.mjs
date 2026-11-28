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
  const texts = [
    ...(im?.orders ?? []).map((o) => o?.spec),
    ...(im?.orders ?? []).map((o) => o?.title ?? o?.productName),
  ].filter((t) => typeof t === 'string' && t.trim());
  for (const t of texts) {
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
  return ext === '.png'
    ? img.png().toBuffer()
    : img.jpeg({ quality: OUTPUT_JPEG_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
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
  const px = bleedPx(meta.width, meta.height, dims);
  const out = await encodeLike(
    sharpLib(buf).extend({ top: px.y, bottom: px.y, left: px.x, right: px.x, extendWith: 'copy' }),
    path.extname(orig).toLowerCase(),
  );
  // 产物扩展名跟原图走（原图是 .jpg 就写 .jpg）；与当前产物扩展名不同时清掉旧的那份
  const dst = path.join(path.resolve(outDir), path.basename(orig));
  const tmp = dst + '.tmp';
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, dst);
  if (path.resolve(cur) !== path.resolve(dst) && fs.existsSync(cur)) fs.rmSync(cur, { force: true });
  return {
    ok: true, file: dst, px, dims,
    before: `${meta.width}×${meta.height}`, after: `${meta.width + 2 * px.x}×${meta.height + 2 * px.y}`,
    message: `已加宽 ${BLEED_CM}cm（按 ${dims.long}×${dims.short}cm：左右各 ${px.x}px、上下各 ${px.y}px，${meta.width}×${meta.height} → ${meta.width + 2 * px.x}×${meta.height + 2 * px.y}）`,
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
