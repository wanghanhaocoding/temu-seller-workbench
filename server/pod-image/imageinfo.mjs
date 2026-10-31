/**
 * POD 出图 · 图片头解析
 *
 * 只为了三件事：拿宽高、算比例、看体积。所以**不装图像库**（项目里没有 sharp/canvas，
 * 为一个尺寸去引一个带原生二进制的依赖不划算），直接读文件头。
 *
 * 支持 PNG / JPEG / GIF —— 覆盖了本场景的两端：手机实拍（JPEG）与豆包出图（PNG）。
 * 其它格式（webp/bmp/avif…）如实返回 format='unknown' + 宽高 null，
 * **不猜**：猜错的尺寸会被当成真数据用在提示词比例和上架校验里。
 *
 * 顺带一提，这里解析出的宽高还解决了一个真问题：提示词结尾的宽高比原先写死 `3:2`，
 * 结果把纵向的沙滩巾图案裁掉了（已实测）。现在默认按源图真实比例算。
 */

import fs from 'node:fs';
import path from 'node:path';

/** PNG：8 字节签名 + 4 字节长度 + 'IHDR' + 宽(4) 高(4)，都是大端 */
function pngSize(buf) {
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * JPEG：从 SOI 开始逐个跳 marker，找到 SOFn（0xC0~0xCF，排除 C4/DHT、C8/JPG、CC/DAC）即拿到尺寸。
 * 不能只找第一个 0xFFC0：EXIF 缩略图里也可能有 SOF，但它在 APP1 段内，按长度跳过去就不会误读。
 */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; } // 填充字节
    const marker = buf[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    // 无长度字段的 marker：SOI/EOI/RSTn/TEM
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > buf.length) return null;
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
    if (marker === 0xda) return null; // 进入扫描数据，后面不会再有 SOF
    i += 2 + len;
  }
  return null;
}

/** GIF：'GIF87a'/'GIF89a' + 逻辑屏幕宽(2, 小端) 高(2, 小端) */
function gifSize(buf) {
  if (buf.length < 10) return null;
  if (buf.toString('latin1', 0, 3) !== 'GIF') return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

/**
 * 解析 Buffer 里的图片尺寸。
 * @returns {{width:number,height:number,format:string}|null} 认不出就返回 null
 */
export function parseImageInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  const png = pngSize(buf);
  if (png?.width && png?.height) return { ...png, format: 'png' };
  const jpg = jpegSize(buf);
  if (jpg?.width && jpg?.height) return { ...jpg, format: 'jpeg' };
  const gif = gifSize(buf);
  if (gif?.width && gif?.height) return { ...gif, format: 'gif' };
  return null;
}

/** 读文件拿尺寸；读不了或认不出就返回 { format:'unknown', width:null, height:null, bytes } */
export function readImageInfo(filePath) {
  const abs = path.resolve(filePath);
  let bytes = 0;
  try {
    bytes = fs.statSync(abs).size;
  } catch {
    return { width: null, height: null, format: 'unknown', bytes: 0, exists: false };
  }
  let info = null;
  try {
    // 头 64KB 足够：JPEG 的 SOF 可能被较大的 EXIF/ICC 段推到后面，但不会超过这个量级
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(Math.min(65536, bytes));
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      info = parseImageInfo(buf.subarray(0, read));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    info = null;
  }
  return {
    width: info?.width ?? null,
    height: info?.height ?? null,
    format: info?.format ?? 'unknown',
    bytes,
    exists: true,
  };
}

/** 最大公约数 */
function gcd(a, b) {
  let x = Math.abs(a); let y = Math.abs(b);
  while (y) { [x, y] = [y, x % y]; }
  return x || 1;
}

/**
 * 简化宽高比，如 1920×1280 → '3:2'、1340×1785 → '3:4'。
 *
 * 先用 GCD：手机实拍多为 4032×3024、3024×4032 这种整数比，GCD 直接就能化简。
 * GCD 化不开时（例如 1080×1439）再去比常见的商品比例，取相对误差 <2% 最接近的那个 ——
 * 直接输出 '1080:1439' 或 '0.75:1' 对模型没有意义，'3:4' 才有。
 */
const COMMON_RATIOS = [
  [1, 1], [2, 3], [3, 4], [4, 5], [5, 7], [1, 2],
  [3, 2], [4, 3], [5, 4], [7, 5], [2, 1], [16, 9], [9, 16], [3, 1], [1, 3],
];

export function ratioOf(width, height) {
  const w = Number(width); const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const g = gcd(Math.round(w), Math.round(h));
  const rw = Math.round(w) / g; const rh = Math.round(h) / g;
  if (rw <= 20 && rh <= 20) return `${rw}:${rh}`;
  const target = w / h;
  let best = null;
  for (const [a, b] of COMMON_RATIOS) {
    const err = Math.abs(a / b - target) / target;
    if (err < 0.02 && (!best || err < best.err)) best = { err, text: `${a}:${b}` };
  }
  return best?.text ?? null;
}
