/**
 * 抠图产物 · 补齐直角（把四角的背景区域填成主体色，输出真正的满幅矩形）
 *
 * 为什么要有：豆包出图时不听「四个角必须是 90 度直角」，它照参考图里实物的真实轮廓画，
 * 于是成品四角留一圈白（实测 498571576410：1920×1280，四角纯白，沿对角线深约 31px）。
 * 这已经是第四次在提示词上加码失败 —— 反推文本完全正确（「严禁圆角、椭圆角或任何倒角」）
 * 也照样出圆角，因为生成模型的图像先验压过了文字。所以把「直角」从提示词搬到代码里，
 * 用纯几何处理收口，不再依赖模型听不听话。
 *
 * 口径：
 *   · 背景 = 四角采样一致的那个颜色（四角彼此不一致就判定「没有统一背景」，不动）；
 *   · **只填与画面边缘连通的背景**（4 邻域洪泛）。图案里本来就有白色时（白字、白底纹），
 *     按「颜色像背景」去填会把图案一起抹掉，这一条就是防它；
 *   · 先判安全阀再裁边：角落背景纵深超过短边的 15% → 判定不是圆角（是主体缺一块/满幅图），不动；
 *   · **判「这层背景是多余留白还是设计本身的白底」**：裁到内容 bbox 后，如果背景还占 bbox 的
 *     15% 以上，就说明背景是铺在图案中间的（涂鸦/散点印花的白底），不是四角那一小圈留白。
 *     实测：圆角地垫 0.24%，白底收纳箱 26.6%，差两个数量级。
 *     ⚠ 这一条是踩坑换来的（2026-12-03 收纳箱：豆包已经出对了白底印花，旧版把白底当背景
 *     填了 653,310px（全图 26%），整张糊成深灰网格）；
 *   · **裁边只能等比裁**：画布比例就是设定档位（豆包按 3:2 出），裁完比例变了说明裁掉的是
 *     图案本身，不是多余的边 → 整张不动（见 CROP_RATIO_TOL）。
 *     ⚠ 也是踩坑换来的（2026-12-10 收纳箱 89026894267：豆包出的是 1920×1280 满幅印花，
 *     上下各一条黑边条**是图案的一部分**，四角采样全落在黑边条上 → 被当背景裁掉，
 *     1920×1280（1.500）裁成 1920×1096（1.752）/ 1920×956（2.008），比例废掉、成品没法印）；
 *   · 裁到内容 bbox（顺带干掉四周白边），再填剩下的角；
 *   · 填充取「同色同纹理」：横/纵两个方向各算一个候选色（最近内容像素往内推 K 像素后取
 *     7×7 窗口的内容平均色），**取离背景色最远的那个**当填充色。
 *     两个细节都是实测换来的：贴边取样会拿到照片边缘十几像素宽的过渡带（填出来 245,238,236，
 *     几乎还是白的）；而只看「距离更近」会在角落处选中被抗锯齿污染的横向候选。
 *   · 幂等：重算结果与现有文件一致时不写盘；已有 .cornerbak 备份时从备份重算。
 *
 * 回退：原图存在 <outDir>/.cornerbak/<文件名>，删掉产物重跑或手工还原即可。
 */
import fs from 'node:fs';
import path from 'node:path';

import { OUTPUT_JPEG_QUALITY } from './cutout-output.mjs';

let sharpLib = null;
try { sharpLib = (await import('sharp')).default; } catch { /* 没装就在调用时报错，不静默出错图 */ }

export const CORNER_BAK_DIR = '.cornerbak';
/** 单角背景纵深上限（占短边比例）：超过就认为不是圆角 */
export const CORNER_MAX_RATIO = 0.15;
/**
 * 裁到内容 bbox 之后，背景占 bbox 面积的上限。超过它 → 背景铺在图案之间，是设计本身的白底，不能填。
 * 实测：圆角地垫 0.24%（该补），白底涂鸦收纳箱 26.6%（不能动）。
 */
export const INNER_BG_MAX_RATIO = 0.15;
/**
 * 裁边允许的画幅比例偏移（相对原画布）。超过它 → 判定裁掉的是图案本身，整张不动。
 *
 * 为什么这条能分清「多余的白边」和「图案自己的边条」：画布比例就是设定档位（豆包按 3:2 出），
 * 多余白边是**四周等厚**的，裁掉后比例基本不变；而图案自己的边条只在一两条边上，
 * 裁掉就是单边少一块，比例必然明显偏移。
 * 实测：等厚白边裁边 0.03%~1.7%（正常），收纳箱黑边条 17%、34%（异常）。
 */
export const CROP_RATIO_TOL = 0.05;
/** 背景色判定容差（每通道差值） */
export const BG_TOL = 12;
/** 四角采样块边长 */
const SAMPLE = 8;
/**
 * 取色点往主体内部推多少（占短边比例）：照片边缘的过渡带（阴影+抗锯齿）常有十几像素宽，
 * 贴着边界取色会把过渡色当成主体色，填出来就是一片发白。
 */
const SRC_INSET_RATIO = 0.02;
const SIBLING_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

/** 开关：默认开；`CUTOUT_SQUARE_CORNERS=off` 关闭（出图流程用） */
export const isSquareOn = () => process.env.CUTOUT_SQUARE_CORNERS !== 'off';

/** 新图落下时作废旧备份（否则会从上一张的备份重算，越处理越偏） */
export function dropCornerBak(outDir, stem) {
  const dir = path.join(path.resolve(outDir), CORNER_BAK_DIR);
  for (const ext of SIBLING_EXTS) {
    const p = path.join(dir, `${stem}${ext}`);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
}

const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/** 取 (x,y) 起 sample×sample 区域的平均色 */
function blockAvg(buf, info, x, y, sample = SAMPLE) {
  const { width: W, height: H, channels: C } = info;
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = 0; dy < sample; dy++) {
    const yy = y + dy;
    if (yy < 0 || yy >= H) continue;
    for (let dx = 0; dx < sample; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= W) continue;
      const i = (yy * W + xx) * C;
      r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; n += 1;
    }
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}

/** 从画面边缘洪泛，标出「与边缘连通的背景」 */
function borderConnectedBg(data, W, H, C, bg) {
  const isBg = (idx) => {
    const i = idx * C;
    if (data[i + 3] < 8) return true;                       // 透明也算背景
    return Math.abs(data[i] - bg[0]) <= BG_TOL
      && Math.abs(data[i + 1] - bg[1]) <= BG_TOL
      && Math.abs(data[i + 2] - bg[2]) <= BG_TOL;
  };
  const mark = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  let sp = 0;
  const push = (idx) => { if (!mark[idx] && isBg(idx)) { mark[idx] = 1; stack[sp++] = idx; } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (sp > 0) {
    const idx = stack[--sp];
    const x = idx % W;
    const y = (idx - x) / W;
    if (x > 0) push(idx - 1);
    if (x < W - 1) push(idx + 1);
    if (y > 0) push(idx - W);
    if (y < H - 1) push(idx + W);
  }
  return mark;
}

/**
 * 补直角主函数。就地改写 file（原图先备份到 .cornerbak）。
 * @param {string} file 产物路径
 * @returns {Promise<{ok:boolean, changed:boolean, file:string, message:string, backup?:string}>}
 */
export async function squareCorners(file) {
  const abs = path.resolve(String(file ?? ''));
  if (!file || !fs.existsSync(abs)) throw new Error('产物不存在');
  if (!sharpLib) throw new Error('未安装 sharp，无法补角');

  const dir = path.dirname(abs);
  const name = path.basename(abs);
  const ext = path.extname(abs).toLowerCase();
  const bakDir = path.join(dir, CORNER_BAK_DIR);
  const bak = path.join(bakDir, name);
  // 有备份就从备份重算：反复跑不会把上一次的填充当成原图继续加工
  const source = fs.existsSync(bak) ? bak : abs;
  const current = fs.readFileSync(abs);

  const input = fs.readFileSync(source);
  const meta = await sharpLib(input).metadata();
  const hasAlpha = !!meta.hasAlpha;
  const { data, info } = await sharpLib(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, C = info.channels;

  const corners = [
    blockAvg(data, info, 0, 0),
    blockAvg(data, info, W - SAMPLE, 0),
    blockAvg(data, info, 0, H - SAMPLE),
    blockAvg(data, info, W - SAMPLE, H - SAMPLE),
  ];
  // 四角必须彼此接近才算「有统一背景」；不一致说明画面本身就是满幅图案 → 不动
  for (let i = 1; i < 4; i++) {
    if (dist(corners[0], corners[i]) > BG_TOL * 3) {
      return { ok: true, changed: false, file: abs, message: '四角颜色不一致（无统一背景），未补角' };
    }
  }
  const bg = corners[0];
  const mask = borderConnectedBg(data, W, H, C, bg);
  const isBgAt = (x, y) => mask[y * W + x] === 1;

  // 内容 bbox（按「非边缘背景」算，白字等内部同色像素不算背景）
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (isBgAt(x, y)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { ok: true, changed: false, file: abs, message: '整张都是背景，未补角' };

  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;

  // bbox 内的边缘背景像素数：不搬 buffer 就能算，下面三道判据都要用
  let bgCount = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * W;
    for (let x = x0; x <= x1; x++) if (mask[row + x]) bgCount += 1;
  }
  if (!bgCount) {
    return { ok: true, changed: false, file: abs, message: `本来就是直角（尺寸 ${W}×${H}）` };
  }

  // 分清「多余留白」和「设计本身的白底」：白底印花（涂鸦/散点）一点都不能填
  const innerBgRatio = bgCount / (cw * ch);
  if (innerBgRatio > INNER_BG_MAX_RATIO) {
    return {
      ok: true, changed: false, file: abs,
      message: `背景占画面 ${(innerBgRatio * 100).toFixed(1)}%（超过 ${(INNER_BG_MAX_RATIO * 100).toFixed(0)}%），白底属于设计本身，未补角`,
    };
  }

  // 画布比例 = 设定档位。裁完比例明显偏了就说明裁的是图案自己的边条（不是多余的边），整张不动：
  // 单边裁掉一块会把 3:2 印成 2.0，成品直接没法用，比留一圈边更糟。
  const ratioBefore = W / H;
  const ratioAfter = cw / ch;
  if (Math.abs(ratioAfter / ratioBefore - 1) > CROP_RATIO_TOL) {
    return {
      ok: true, changed: false, file: abs,
      message: `裁到内容会变成 ${cw}×${ch}（比例 ${ratioAfter.toFixed(3)}，原 ${ratioBefore.toFixed(3)}，`
        + `偏离 ${(Math.abs(ratioAfter / ratioBefore - 1) * 100).toFixed(0)}% 超过 ${(CROP_RATIO_TOL * 100).toFixed(0)}%），`
        + `说明边缘是图案本身，未补角`,
    };
  }

  // 裁到 bbox：像素与「边缘背景」标记一起搬
  const crop = Buffer.alloc(cw * ch * C);
  const cMask = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((y0 + y) * W + x0) * C;
    data.copy(crop, y * cw * C, srcStart, srcStart + cw * C);
    for (let x = 0; x < cw; x++) cMask[y * cw + x] = mask[(y0 + y) * W + x0 + x];
  }

  // 安全阀：角落背景纵深超过短边的 15% → 判定不是圆角（是主体缺一块）
  const shortFull = Math.min(W, H);
  const depthAt = (cx, cy, dx, dy) => {
    let d = 0;
    let x = cx, y = cy;
    while (x >= 0 && x < W && y >= 0 && y < H && isBgAt(x, y)) { d += 1; x += dx; y += dy; }
    return d;
  };
  const maxDepthFull = Math.max(
    depthAt(0, 0, 1, 1), depthAt(W - 1, 0, -1, 1), depthAt(0, H - 1, 1, -1), depthAt(W - 1, H - 1, -1, -1),
  );
  if (maxDepthFull > shortFull * CORNER_MAX_RATIO) {
    return {
      ok: true, changed: false, file: abs,
      message: `角落背景纵深 ${maxDepthFull}px 超过短边上限 ${Math.round(shortFull * CORNER_MAX_RATIO)}px，判定不是圆角，未补角`,
    };
  }

  // 取色：先把内容掩膜「腐蚀」 K 像素，取样点只从腐蚀后的区域取 ——
  // 这样窗口一定落在主体内部，不会捕到照片边缘十几像素宽的过渡带（实测：贴边取样填出 245,238,236）。
  // 腐蚀区域取不到时（主体太窄/角太琛）再退回未腐蚀内容，至少能填上。
  const R = 3;
  const K = Math.max(R, Math.round(Math.min(cw, ch) * SRC_INSET_RATIO));
  const avgContentAt = (cx, cy) => {
    let ox = cx, oy = cy;
    if (ox < 0) ox = 0; else if (ox >= cw) ox = cw - 1;
    if (oy < 0) oy = 0; else if (oy >= ch) oy = ch - 1;
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -R; dy <= R; dy++) {
      const y = oy + dy;
      if (y < 0 || y >= ch) continue;
      for (let dx = -R; dx <= R; dx++) {
        const x = ox + dx;
        if (x < 0 || x >= cw) continue;
        const idx = y * cw + x;
        if (cMask[idx]) continue;                           // 背景像素不参与平均
        const i = idx * C;
        r += crop[i]; g += crop[i + 1]; b += crop[i + 2]; n += 1;
      }
    }
    return n ? [r / n, g / n, b / n] : null;
  };

  /** 可分离腐蚀（半径 r）：像素及周围 r 像素全是内容才留下来 */
  const erode = (mask, r) => {
    const h = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      const row = y * cw;
      const pre = new Int32Array(cw + 1);
      for (let x = 0; x < cw; x++) pre[x + 1] = pre[x] + mask[row + x];
      for (let x = 0; x < cw; x++) {
        const a = Math.max(0, x - r), b = Math.min(cw - 1, x + r);
        h[row + x] = (pre[b + 1] - pre[a]) === (b - a + 1) ? 1 : 0;
      }
    }
    const v = new Uint8Array(cw * ch);
    for (let x = 0; x < cw; x++) {
      const pre = new Int32Array(ch + 1);
      for (let y = 0; y < ch; y++) pre[y + 1] = pre[y] + h[y * cw + x];
      for (let y = 0; y < ch; y++) {
        const a = Math.max(0, y - r), b = Math.min(ch - 1, y + r);
        v[y * cw + x] = (pre[b + 1] - pre[a]) === (b - a + 1) ? 1 : 0;
      }
    }
    return v;
  };

  const content = new Uint8Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) content[i] = cMask[i] ? 0 : 1;
  const strong = erode(content, K);  let strongCount = 0;
  for (let i = 0; i < cw * ch; i++) if (strong[i]) strongCount += 1;

  const out = Buffer.from(crop);
  /** 当前已选填充色离背景的距离；-1 = 还没选 */
  const best = new Int32Array(cw * ch).fill(-1);
  const consider = (idx, rgb) => {
    if (!rgb) return;
    const d = dist(rgb, bg);
    if (d <= best[idx]) return;
    best[idx] = d;
    const i = idx * C;
    out[i] = Math.round(rgb[0]); out[i + 1] = Math.round(rgb[1]); out[i + 2] = Math.round(rgb[2]);
    if (C > 3) out[i + 3] = 255;
  };

  /** 四个方向各扫一遍，拿最近源像素周围的平均色当候选（多个候选取离背景最远的） */
  const sweep = (src) => {
    for (let y = 0; y < ch; y++) {
      let last = -1;
      for (let x = 0; x < cw; x++) {
        const idx = y * cw + x;
        if (src[idx]) { last = x; continue; }
        if (cMask[idx] && last >= 0) consider(idx, avgContentAt(last, y));
      }
      let next = -1;
      for (let x = cw - 1; x >= 0; x--) {
        const idx = y * cw + x;
        if (src[idx]) { next = x; continue; }
        if (cMask[idx] && next >= 0) consider(idx, avgContentAt(next, y));
      }
    }
    for (let x = 0; x < cw; x++) {
      let last = -1;
      for (let y = 0; y < ch; y++) {
        const idx = y * cw + x;
        if (src[idx]) { last = y; continue; }
        if (cMask[idx] && last >= 0) consider(idx, avgContentAt(x, last));
      }
      let next = -1;
      for (let y = ch - 1; y >= 0; y--) {
        const idx = y * cw + x;
        if (src[idx]) { next = y; continue; }
        if (cMask[idx] && next >= 0) consider(idx, avgContentAt(x, next));
      }
    }
  };

  if (strongCount) sweep(strong);      // 第一轮：只用内部（干净）像素
  sweep(content);                      // 第二轮：剩下没填上的退回未腐蚀内容（至少不留白）

  let filled = 0;
  for (let idx = 0; idx < cw * ch; idx++) if (best[idx] >= 0) filled += 1;

  let pipe = sharpLib(out, { raw: { width: cw, height: ch, channels: C } });
  if (hasAlpha) pipe = pipe.png();
  else if (ext === '.png') pipe = pipe.removeAlpha().png();
  else pipe = pipe.removeAlpha().jpeg({ quality: OUTPUT_JPEG_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true });
  const encoded = await pipe.toBuffer();

  // 重算结果与现有文件一致 → 不写盘、不留备份（反复跑同一张不会产生写放大）
  if (Buffer.compare(encoded, current) === 0) {
    return { ok: true, changed: false, file: abs, message: '已是直角（重算结果与原图一致，未写盘）' };
  }

  fs.mkdirSync(bakDir, { recursive: true });
  if (!fs.existsSync(bak)) fs.copyFileSync(source, bak);
  fs.writeFileSync(abs, encoded);

  const notes = [];
  if (cw !== W || ch !== H) notes.push(`裁边 ${W}×${H} → ${cw}×${ch}`);
  notes.push(`填补边缘背景 ${filled}px`);
  return { ok: true, changed: true, file: abs, backup: bak, message: `已补直角（${notes.join('，')}）` };
}
