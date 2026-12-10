/**
 * 抠图产物 · 逐张「加宽 2cm」（工厂对带边框地垫的要求）
 *
 * 口径（老板 2026-11-28 定，2026-12-07 改为 2cm）：
 *   · 四边各往外扩 2cm：画布变大，用边缘像素向外复制补一圈（图案本身不缩、不变形）。
 *     40×60cm 的地垫产物按 44×64cm 的比例出；像素按订单规格逐轴换算（宽边 px/cm、高边 px/cm 各算各的）。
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

export const BLEED_CM = 2;
export const NOBLEED_DIR = '.nobleed';

/** 开关表文件。CUTOUT_BLEED_CONFIG 可覆盖路径（验证脚本隔离用，同 CUTOUT_RATIO_CONFIG） */
export const BLEED_CONFIG_FILE = process.env.CUTOUT_BLEED_CONFIG
  ? path.resolve(process.env.CUTOUT_BLEED_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'bleed.json');

/* ── 开关表 ─────────────────────────────────────────── */

/**
 * 补边方式。
 *   · mirror：取最外一圈往里翻（默认）。满版纹理图（草地/手柄/渐变）用它，
 *     裁切偏差露出的那一丝与原图边缘一致，看不出接缝。
 *   · solid：取边缘内侧条带的中位色填满外圈。带边框的图（金框、卷草角花）用它，
 *     否则镜像会把边框复制一份贴在画布外面，成品上出现两道框。
 *
 * 为什么手动选而不是自动判：实测三种统计判据（边缘跳变率 / 沿边-垂直梯度比 /
 * 边缘剖面起伏）在同一批图上全部重叠——同样是带框图，剖面起伏能从 0.078 到 0.904，
 * 而满版手柄图能到 0.988。判错了直接印在成品上，所以让人定，不猜。
 */
export const BLEED_MODES = ['solid', 'mirror'];
/**
 * 默认纯色。为什么不是镜像：这批图大多是带金框/角花的地垫图案，镜像会把边框复制一份
 * 贴在画布外面，成品上多出一道框；纯色外圈在印刷出血里是标准做法，且永不串图。
 * 满版纹理图（草地、渐变、无边框图）需要纹理连续时才手动改成镜像。
 */
export const DEFAULT_BLEED_MODE = 'solid';

export function loadBleed() {
  try {
    const j = JSON.parse(fs.readFileSync(BLEED_CONFIG_FILE, 'utf8'));
    return {
      updatedAt: j?.updatedAt ?? null,
      items: j?.items && typeof j.items === 'object' ? j.items : {},
      modes: j?.modes && typeof j.modes === 'object' ? j.modes : {},
    };
  } catch {
    return { updatedAt: null, items: {}, modes: {} };
  }
}

export function isBleedOn(name) {
  return loadBleed().items[String(name ?? '').trim()] === true;
}

/** 某张图选的补边方式；没存过/存坏了 → 默认（纯色） */
export function bleedModeOf(name) {
  const m = loadBleed().modes[String(name ?? '').trim()];
  return BLEED_MODES.includes(m) ? m : DEFAULT_BLEED_MODE;
}

function saveBleed(reg) {
  reg.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(BLEED_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(BLEED_CONFIG_FILE, `${JSON.stringify(reg, null, 2)}\n`);
}

export function setBleedFlag(name, on) {
  const key = String(name ?? '').trim();
  if (!key) throw new Error('图片名不能为空');
  const reg = loadBleed();
  // 取消勾选时连补边方式一起清：下次勾上就是干净的默认值（纯色），不留上回选过的值
  if (on) reg.items[key] = true;
  else { delete reg.items[key]; delete reg.modes[key]; }
  saveBleed(reg);
  return { name: key, on: !!on };
}

/**
 * 改补边方式。只有已勾选加宽的图才能存（没勾的存了也没意义，只会变成脏数据）。
 * 默认值也显式存：默认是纯色，所以选「镜像」必须落盘，否则读回来又是纯色。
 */
export function setBleedMode(name, mode) {
  const key = String(name ?? '').trim();
  if (!key) throw new Error('图片名不能为空');
  if (!BLEED_MODES.includes(mode)) throw new Error(`补边方式只支持 ${BLEED_MODES.join(' / ')}`);
  const reg = loadBleed();
  if (reg.items[key] !== true) throw new Error('这张图还没勾选加宽');
  reg.modes[key] = mode;
  saveBleed(reg);
  return { name: key, mode };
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
 * 每边要补多少像素：按图的朝向把长短边对上（横图宽=长边，竖图高=长边），逐轴换算 cm 的像素。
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
 * 纯色补边（带框图案用）。
 *
 * 取边缘内侧一条带求**中位色**（不用均值：均值会被边缘那道细金线拉亮），
 * 再把外圈填成这个颜色。
 *
 * 为什么不用 sharp 的 `extendWith:'copy'`：copy 把最外一列像素原样往外锺，
 * 带框图的边缘是卷草角花和各种框线，铺出去就变成一道道竖条纹（实测很明显），
 * 比镜像还楷。纯色至少是干净的，印刷厂做出血也是这个做法。
 *
 * @returns {Promise<{buffer:Buffer, px:{x:number,y:number}, fill:string}>}
 */
async function solidExpand(buf, px) {
  const { x: wantX, y: wantY } = px;
  if (wantX <= 0 && wantY <= 0) return { buffer: buf, px: { x: 0, y: 0 }, fill: '' };

  const { data, info } = await sharpLib(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  // 与镜像同一道上限：条带不能比图本身还宽，否则会跟自己重叠
  const lx = Math.min(wantX, Math.floor(W / 2));
  const ry = Math.min(wantY, Math.floor(H / 2));

  // 取样带 = 边缘往里 3%（避开最外侧那根细框本身），逐通道取中位色
  const band = Math.max(4, Math.round(Math.min(W, H) * 0.03));
  const chans = Array.from({ length: ch }, () => []);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < band || x >= W - band || y < band || y >= H - band) {
        const i = (y * W + x) * ch;
        for (let c = 0; c < ch; c++) chans[c].push(data[i + c]);
      }
    }
  }
  const fill = chans.map((arr) => {
    if (!arr.length) return 0;
    const s = Float64Array.from(arr).sort();
    return s[Math.floor(s.length / 2)];
  });

  const OW = W + 2 * lx, OH = H + 2 * ry;
  const out = Buffer.alloc(OW * OH * ch);
  for (let oy = 0; oy < OH; oy++) {
    const insideY = oy >= ry && oy < ry + H;
    for (let ox = 0; ox < OW; ox++) {
      const o = (oy * OW + ox) * ch;
      if (insideY && ox >= lx && ox < lx + W) {
        const s = ((oy - ry) * W + (ox - lx)) * ch;
        for (let c = 0; c < ch; c++) out[o + c] = data[s + c];
      } else {
        for (let c = 0; c < ch; c++) out[o + c] = fill[c];
      }
    }
  }

  return {
    buffer: await sharpLib(out, { raw: { width: OW, height: OH, channels: ch } }).png().toBuffer(),
    px: { x: lx, y: ry },
    fill: `rgb(${fill.slice(0, 3).join(',')})`,
  };
}

/**
 * 四边镜像补边（满版纹理图用）。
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
 * 给某张产物四边各扩 BLEED_CM（幂等：有 .nobleed 原图就从原图算）。
 * @param {{outDir:string, inDir:string, name:string, mode?:'mirror'|'solid'}} p
 *   name = 收件目录文件名；mode 不传 → 读这张图存的设置（默认 mirror）
 * @returns {Promise<{ok:boolean, file?:string, message:string, px?:{x:number,y:number}, dims?:object, before?:string, after?:string}>}
 */
export async function applyBleed({ outDir, inDir, name, mode }) {
  const stem = path.basename(name, path.extname(name));
  const cur = outputFileFor(outDir, stem);
  if (!cur) return { ok: false, message: '还没有产物，抠完会自动加宽' };
  if (!sharpLib) return { ok: false, message: '未安装 sharp，没法加宽' };
  const dims = orderDimsCm(inDir, name);
  if (!dims) return { ok: false, message: `订单规格里读不出地垫尺寸（要像「40cmX60cm」这样长宽都有），没法换算 ${BLEED_CM}cm 是多少像素` };
  const how = BLEED_MODES.includes(mode) ? mode : bleedModeOf(name);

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
  // 两种补边都在原图（.nobleed/）上算，所以切换方式不会越扩越大
  const { buffer: expanded, px } = how === 'solid'
    ? await solidExpand(buf, want)
    : await mirrorExpand(buf, want);
  const out = await encodeLike(sharpLib(expanded), path.extname(orig).toLowerCase());
  // 产物扩展名跟原图走（原图是 .jpg 就写 .jpg）；与当前产物扩展名不同时清掉旧的那份
  const dst = path.join(path.resolve(outDir), path.basename(orig));
  const tmp = dst + '.tmp';
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, dst);
  if (path.resolve(cur) !== path.resolve(dst) && fs.existsSync(cur)) fs.rmSync(cur, { force: true });
  // px 用实际回报的值：条带被夹到图宽/高一半时，实际加的比换算值少，
  // 按换算值报尺寸会与实际落盘大小不符（会骗到页面和自检）。
  const clamped = px.x < want.x || px.y < want.y;
  const bandName = how === 'solid' ? '纯色' : '镜像';
  return {
    ok: true, file: dst, px, dims, clamped, mode: how,
    before: `${meta.width}×${meta.height}`, after: `${meta.width + 2 * px.x}×${meta.height + 2 * px.y}`,
    message: `已加宽 ${BLEED_CM}cm（按 ${dims.long}×${dims.short}cm：左右各 ${px.x}px、上下各 ${px.y}px，${meta.width}×${meta.height} → ${meta.width + 2 * px.x}×${meta.height + 2 * px.y}；${bandName}补边）`
      + (clamped ? `；注意：图太小，补边条带已截到图的一半，实际比 ${BLEED_CM}cm 少` : ''),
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
