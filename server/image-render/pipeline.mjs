/**
 * 共享确定性渲染底座（TASK-001 交付）
 *
 * 这个模块干什么：
 *   把「PNG 解码 → 单应逆映射 + 区域判定 → 预乘 alpha 合成 → PNG 编码」这条服务端像素管线
 *   生产化，作为**唯一**的像素原语来源：
 *     · 套图场景变体（server/suit-image-task.mjs 的 scene 变体）
 *     · 样机渲染（server/mockup/render.mjs，本模块的 facade）
 *   两边共用同一份实现，从根上消除「各自维护一份单应数学副本」的漂移风险（plan RV3）。
 *
 * 为什么不用生成式模型：商品主体必须与实物一致，AI 生图有改色/变形/失真风险（用户架构决策）；
 * 这里做的只是「把图案原样搬运到目标四边形里」，逐像素保真在几何变换的能力之内。
 *
 * 依赖纪律：只用 Node 内置模块（node:zlib / node:fs / node:path）+ 自写 PNG 行反滤波 / CRC32
 *   （参考 server/cutout-probe.mjs），**零新 npm 依赖**。服务端代码禁 import src/**
 *   （仓库无此先例），所以单应数学在这里维护等价副本。
 *
 * ⚠ 关键纠正（plan brief §1-3 / RV3）：不得调用 warpQuad（src/utils/warp.js:163-210）做目标画布合成 ——
 *   它是「四边形展平到矩形」，其边界夹取在目标画布上会扩散边缘像素。本模块另写区域判定：
 *   逆映射采样点落在目标四边形外 → 不采样设计图、不写任何图案像素。
 *
 * source-of-truth: src/utils/warp.js:49/88-154（本文件为服务端等价副本，禁 import src/**）
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/* ── PNG 解码（8-bit、非隔行、colorType 6/2/0；其余显式 throw）──────── */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG 行反滤波：raw 是 deflate 解压后的扫描行（每行首字节是 filter 类型） */
function unfilter(raw, width, height, channels) {
  const bpp = channels; // 仅支持 8-bit，所以 bpp === channels
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y += 1) {
    if (pos >= raw.length) throw new Error('PNG 数据不完整（扫描行被截断）');
    const filter = raw[pos];
    pos += 1;
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[pos + x];
      if (byte === undefined) throw new Error('PNG 数据不完整（扫描行被截断）');
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= bpp && y > 0 ? out[prev + x - bpp] : 0;
      let val;
      switch (filter) {
        case 0: val = byte; break;
        case 1: val = byte + a; break;
        case 2: val = byte + b; break;
        case 3: val = byte + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          val = byte + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
          break;
        }
        default: throw new Error(`未知的 PNG 行滤波类型：${filter}`);
      }
      out[row + x] = val & 0xff;
    }
    pos += stride;
  }
  return out;
}

/**
 * 解码 PNG → {width, height, rgba(Buffer, 4 通道)}。
 * 支持面**显式收口**：仅 8-bit 且 colorType 6(RGBA)/2(RGB)/0(灰度)，其余 throw，不猜。
 * @param {Buffer} buf
 */
export function decodePng(buf) {
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('不支持的 PNG：签名不符（不是 PNG 文件）');
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = -1;
  let interlace = 0;
  const idat = [];
  let sawIhdr = false;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const start = off + 8;
    if (start + len + 4 > buf.length) throw new Error('不支持的 PNG：块长度越界（文件被截断）');
    if (type === 'IHDR') {
      width = buf.readUInt32BE(start);
      height = buf.readUInt32BE(start + 4);
      bitDepth = buf[start + 8];
      colorType = buf[start + 9];
      interlace = buf[start + 12];
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, start + len));
    } else if (type === 'IEND') {
      break;
    }
    off = start + len + 4;
  }
  if (!sawIhdr) throw new Error('不支持的 PNG：缺少 IHDR');
  // 尺寸护栏：一张 12000×12000 的图原始 RGBA 约 1.4GB，解码直接把常驻 api-server 进程拖爆
  // （本地确定性链路没有付费链路的 MAX_INPUT_BYTES 那样的闸门，补在共享底座这一处）。
  if (width > MAX_PNG_SIDE || height > MAX_PNG_SIDE || width * height > MAX_PNG_PIXELS) {
    throw new Error(`不支持的 PNG：尺寸超限 ${width}×${height}（上限单边 ${MAX_PNG_SIDE}、总像素 ${MAX_PNG_PIXELS}）—— 请先把素材缩到目标尺寸`);
  }
  if (bitDepth !== 8) throw new Error(`不支持的 PNG：bitDepth=${bitDepth}（仅支持 8-bit）`);
  if (interlace !== 0) throw new Error('不支持的 PNG：隔行扫描（interlaced）');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : -1;
  if (channels < 0) throw new Error(`不支持的 PNG：colorType=${colorType}（仅支持 6/2/0）`);
  if (!idat.length) throw new Error('不支持的 PNG：没有 IDAT');

  const raw = unfilter(zlib.inflateSync(Buffer.concat(idat)), width, height, channels);
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, n = width * height; i < n; i += 1) {
    const s = i * channels;
    const d = i * 4;
    if (channels === 4) {
      rgba[d] = raw[s]; rgba[d + 1] = raw[s + 1]; rgba[d + 2] = raw[s + 2]; rgba[d + 3] = raw[s + 3];
    } else if (channels === 3) {
      rgba[d] = raw[s]; rgba[d + 1] = raw[s + 1]; rgba[d + 2] = raw[s + 2]; rgba[d + 3] = 255;
    } else {
      rgba[d] = raw[s]; rgba[d + 1] = raw[s]; rgba[d + 2] = raw[s]; rgba[d + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/* ── PNG 编码（filter 0 + zlib.deflateSync + CRC32）───────────────── */

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * 编码 RGBA → PNG（filter 0；与 decodePng 互逆，往返逐字节一致）。
 * 既收 Buffer 也收 Uint8ClampedArray（调用方常用后者直接造图）。
 */
export function encodePng({ width, height, rgba }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('输出尺寸必须是正整数');
  }
  if (rgba.length !== width * height * 4) throw new Error('rgba 长度与尺寸不符');
  const src = Buffer.isBuffer(rgba) ? rgba : Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter 0
    src.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ── 单应数学（src/utils/warp.js 的服务端等价副本）────────────────── */

/** 高斯消元解 n 元线性方程组 Ax=b。奇异（退化四边形）返回 null，让调用方去报错 */
function solveLinear(A, b) {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col += 1) {
    // 部分主元：不做的话，角点接近水平/垂直时会因除小数而失稳
    let piv = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    }
    if (Math.abs(m[piv][col]) < 1e-12) return null;
    if (piv !== col) [m[piv], m[col]] = [m[col], m[piv]];

    const d = m[col][col];
    for (let c = col; c <= n; c += 1) m[col][c] /= d;

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = m[r][col];
      if (!f) continue;
      for (let c = col; c <= n; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row) => row[n]);
}

/**
 * 把 4 个点排成 左上 / 右上 / 右下 / 左下。点的顺序完全任意。
 * @param {Array<{x:number,y:number}>} pts
 */
export function orderCorners(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) throw new Error('需要正好 4 个点');
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;

  // 按绕质心的角度排序 → 得到一个环序（起点任意、方向任意）
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );

  // 从最靠左上（x+y 最小）的那个点起头
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    const k = p.x + p.y;
    if (k < best) { best = k; start = i; }
  });
  const seq = [...sorted.slice(start), ...sorted.slice(0, start)];

  // 环序可能是反的：左上之后应该跟着「右上」（x 更大）。
  // 若第二点反而比第四点更靠左，说明整圈方向反了，把 1..3 倒过来。
  if (seq[1].x < seq[3].x) {
    return [seq[0], ...seq.slice(1).reverse()];
  }
  return seq;
}

/**
 * 求把 src 的 4 点映射到 dst 的 4 点的单应矩阵。
 * 解完会**回代验算**：只要有一个角点没被映射到位，就当退化处理返回 null
 * （三个点共线那种四边形，消元能「解」出一个数值垃圾，而它拉出来的图是静默畸变的）。
 * @returns {number[]|null} 长度 9 的 3x3 行主序矩阵；退化时返回 null
 */
export function solveHomography(src, dst) {
  if (src.length !== 4 || dst.length !== 4) throw new Error('src/dst 都必须是 4 个点');
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h) return null;
  const H = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];

  // 回代验算：容差按坐标量级相对化，避免大图上过严/小图上过松
  const scale = Math.max(1, ...src.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]),
    ...dst.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]));
  for (let i = 0; i < 4; i += 1) {
    const m = applyH(H, src[i].x, src[i].y);
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return null;
    if (Math.hypot(m.x - dst[i].x, m.y - dst[i].y) > 1e-6 * scale) return null;
  }
  return H;
}

/** 3x3 单应矩阵求逆（列表 9 个数，行主序）。行列式近 0 返回 null */
export function invertHomography(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [
    (e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k,
    (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k,
    (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k,
  ];
}

/** 用单应矩阵把一个点映射过去 */
export function applyH(H, x, y) {
  const d = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / d,
    y: (H[3] * x + H[4] * y + H[5]) / d,
  };
}

/* ── 合成：逆映射 + 区域判定 + 预乘 alpha ───────────────────────── */

/** 区域判定的浮点容差（设计图像素） */
const EPS = 1e-9;
/** 双线性采样的临时缓冲（模块级复用，避免每像素分配） */
const dTmp = [0, 0, 0, 0];
/** decodePng 的尺寸护栏（防超大图把常驻进程拖爆；单边 10000、总像素 40M） */
export const MAX_PNG_SIDE = 10_000;
export const MAX_PNG_PIXELS = 40_000_000;
/** 写 Buffer 前的 round + clamp（见 compositeIntoQuad 内的口径说明） */
const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

/**
 * 把 design 合成进 base 的目标四边形 quad（base 像素坐标），输出与底图同尺寸。
 *
 * 区域内：双线性采样 design 的 RGBA，按预乘 alpha 与底图做 source-over，写出前反预乘
 *          （outA = dA + bA*(1-dA)）。
 * 区域外：不采样设计图、不写任何图案像素。
 *
 * `outside` 决定区域外那部分像素的 alpha 怎么写（两种口径都有真实用途）：
 *   · 'transparent'（**默认**，plan RV3 口径）：区域外 alpha=0，RGB 原样保留底图值。
 *     这样「零图案泄漏」的判据才能写成「区域外 alpha>0 或 RGB 偏离底图」—— 若区域外连底图
 *     自己的 alpha 一起保留，该判据在底图半透明处会恒不为 0（plan 明确否掉了那种写法）。
 *   · 'base'（**产品路径口径**）：底图像素逐字节保留（RGB 与 alpha 都不动）。
 *     样机/套图场景的底图是一张不透明的产品照/场景照，区域外必须还是那张照，不能被打出
 *     透明洞。server/mockup/render.mjs 与套图 scene 变体走这一种。
 *
 * ⚠ 输出画布必须与底图同尺寸（原地合成）：quad 是 base 像素坐标，改了输出尺寸就得同时重采样
 *    底图，那会把 AC-5 实测过的几何/性能口径一起改掉。需要别的尺寸时，由调用方先把底图做到
 *    目标尺寸（模板 canvas 就是干这个的）。
 */
export function compositeIntoQuad({
  base, baseW, baseH, design, designW, designH, quad, outW = baseW, outH = baseH, outside = 'transparent',
} = {}) {
  if (outW !== baseW || outH !== baseH) {
    throw new Error(`输出画布必须与底图同尺寸（原地合成）：底图 ${baseW}×${baseH}，要求 ${outW}×${outH}`);
  }
  if (!Array.isArray(quad) || quad.length !== 4) throw new Error('quad 必须是 4 个点');
  if (outside !== 'transparent' && outside !== 'base') throw new Error(`outside 只支持 transparent|base，收到 ${outside}`);
  const transparentOutside = outside === 'transparent';
  const corners = orderCorners(quad); // tl / tr / br / bl
  // 设计图矩形 → 目标四边形；再求逆得到「输出画布 → 设计图」的逆映射
  const H = solveHomography(
    [{ x: 0, y: 0 }, { x: designW, y: 0 }, { x: designW, y: designH }, { x: 0, y: designH }],
    corners,
  );
  if (!H) throw new Error('四个角退化（有重合或共线），无法合成');
  const Hi = invertHomography(H);
  if (!Hi) throw new Error('单应矩阵不可逆（四边形退化）');
  // ⚠ 不能假设 Hi[8]===1：solveHomography 把 H 归一成 H[8]=1，但 invertHomography 返回的
  // 逆矩阵最后一元是伴随矩阵的一项，一般不等于 1（实测踩过：按 1 算会让整幅图整体错位
  // 几十~上百像素，且区域判定跟着失效、图案泄到四边形外）。applyH 用的是 Hi[8]，这里也必须用。
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = Hi;

  const out = Buffer.from(base); // 从底图副本起步：区域外保留底图
  const dw1 = designW - 1;
  const dh1 = designH - 1;
  for (let y = 0; y < outH; y += 1) {
    const py = y + 0.5; // 像素中心，否则整幅图偏半个像素
    for (let x = 0; x < outW; x += 1) {
      const px = x + 0.5;
      const w = h6 * px + h7 * py + h8;
      const u = (h0 * px + h1 * py + h2) / w;
      const v = (h3 * px + h4 * py + h5) / w;
      const o = (y * outW + x) * 4;
      // 区域判定：落在设计图矩形外 → 不写任何图案像素
      if (u < -EPS || v < -EPS || u > designW + EPS || v > designH + EPS) {
        if (transparentOutside) out[o + 3] = 0; // alpha=0，RGB 保留底图值
        continue;
      }
      const su = Math.min(Math.max(u, 0), dw1);
      const sv = Math.min(Math.max(v, 0), dh1);
      const x0 = Math.floor(su);
      const y0 = Math.floor(sv);
      const x1 = Math.min(x0 + 1, dw1);
      const y1 = Math.min(y0 + 1, dh1);
      const fx = su - x0;
      const fy = sv - y0;
      const i00 = (y0 * designW + x0) * 4;
      const i10 = (y0 * designW + x1) * 4;
      const i01 = (y1 * designW + x0) * 4;
      const i11 = (y1 * designW + x1) * 4;
      for (let c = 0; c < 4; c += 1) {
        const top = design[i00 + c] + (design[i10 + c] - design[i00 + c]) * fx;
        const bot = design[i01 + c] + (design[i11 + c] - design[i01 + c]) * fx;
        dTmp[c] = top + (bot - top) * fy;
      }
      // 预乘 alpha 合成：out' = d' + b'*(1-da)；写出前反预乘
      const da = dTmp[3] / 255;
      const ba = base[o + 3] / 255;
      const inv = 1 - da;
      const oa = da + ba * inv;
      if (oa <= 0) {
        out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0;
        continue;
      }
      const k = 1 / oa;
      // Buffer 赋值按 ToUint8 **截断**（127.999 → 127）：半透明混色像素会系统性偏暗 1 LSB，
      // 像素级对账时表现为稳定小偏差。统一 round + clamp，与 rembg 白底合成的口径一致。
      out[o] = clamp255((dTmp[0] * da + base[o] * ba * inv) * k);
      out[o + 1] = clamp255((dTmp[1] * da + base[o + 1] * ba * inv) * k);
      out[o + 2] = clamp255((dTmp[2] * da + base[o + 2] * ba * inv) * k);
      out[o + 3] = clamp255(oa * 255);
    }
  }
  return { data: out, width: outW, height: outH };
}

/**
 * 读字节 → decodePng → compositeIntoQuad → encodePng → 写盘。
 * 返回 {file,width,height,bytes,ms}。合成抛错时不会留下半个文件（写盘是最后一步）。
 *
 * @param {{baseBuf:Buffer, designBuf:Buffer, quad:Array<{x:number,y:number}>, outW?:number, outH?:number, outPath:string, outside?:'transparent'|'base'}} o
 */
export function renderIntoQuad({
  baseBuf, designBuf, quad, outW, outH, outPath, outside = 'transparent',
} = {}) {
  if (!outPath) throw new Error('renderIntoQuad 需要 outPath');
  const t0 = Date.now();
  const b = decodePng(baseBuf);
  const d = decodePng(designBuf);
  const r = compositeIntoQuad({
    base: b.rgba, baseW: b.width, baseH: b.height,
    design: d.rgba, designW: d.width, designH: d.height,
    quad, outW, outH, outside,
  });
  const png = encodePng({ width: r.width, height: r.height, rgba: r.data });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, png);
  return { file: outPath, width: r.width, height: r.height, bytes: png.length, ms: Date.now() - t0 };
}

/**
 * 多图层合成：底图 + N 个「素材图 × 目标四边形」，按 layers 顺序逐层 source-over 到同一画布。
 *
 * 为什么需要它（而不是循环调 renderIntoQuad）：模板 schema 允许 1..9 层，而素材分组
 * （groupAssetsByLayerCount）按图层数分组 —— 只合 layers[0] 会让同组其余素材**静默丢失**，
 * 产物缺图层却报 ok:true。逐层原地合成（compositeIntoQuad 的 outside='base' 口径）后只编码
 * 写盘一次，避免 N 次 PNG 编解码的中间损耗与性能浪费。
 *
 * @param {{baseBuf:Buffer, layers:Array<{designBuf:Buffer, quad:Array<{x:number,y:number}>}>, outW?:number, outH?:number, outPath:string, outside?:'transparent'|'base'}} o
 * @returns {{file:string,width:number,height:number,bytes:number,ms:number,layerCount:number}}
 */
export function renderLayersIntoQuad({
  baseBuf, layers, outW, outH, outPath, outside = 'transparent',
} = {}) {
  if (!outPath) throw new Error('renderLayersIntoQuad 需要 outPath');
  if (!Array.isArray(layers) || !layers.length) throw new Error('renderLayersIntoQuad 需要非空 layers（每层 {designBuf, quad}）');
  const t0 = Date.now();
  const b = decodePng(baseBuf);
  let cur = b.rgba;
  let curW = b.width;
  let curH = b.height;
  for (const [i, layer] of layers.entries()) {
    if (!layer?.designBuf) throw new Error(`第 ${i + 1} 层缺少 designBuf`);
    const d = decodePng(layer.designBuf);
    const r = compositeIntoQuad({
      base: cur, baseW: curW, baseH: curH,
      design: d.rgba, designW: d.width, designH: d.height,
      quad: layer.quad, outW, outH, outside,
    });
    cur = r.data;
    curW = r.width;
    curH = r.height;
  }
  const png = encodePng({ width: curW, height: curH, rgba: cur });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, png);
  return { file: outPath, width: curW, height: curH, bytes: png.length, ms: Date.now() - t0, layerCount: layers.length };
}
