/**
 * 抠图产物的文件格式（单一来源）
 *
 * 为什么要它：产物原来固定是 `<主干>.png`（豆包给的 2K PNG 一张 3~6MB），判「已完成」/缩略图/跳过/自检/回填
 * 各处都手写 `${stem}.png`。2026-11-28 曾改为默认转 JPG95 省空间，2026-11-29 又改回默认 PNG：
 *   · 产物要归档到自己的云盘（百度/123 云盘）长期留存，PNG 无损更合适；
 *   · 淘金图库基础 10GB 够用（实测 598 张 PNG ≈ 2.6GB），不需要为省空间牺牲画质。
 *   · 想省空间时 `CUTOUT_OUTPUT_JPEG=on` 显式开启：质量 95、4:4:4 不降色度、mozjpeg、透明处铺白，
 *     落成 `<主干>.jpg`，转成功后删掉原 PNG。
 *   · 所有「找产物」的地方都走这里：`.jpg` 优先、`.png` 兼容（历史 JPG 产物不用重抠）。
 *
 * 降级：sharp 没装 / 转码失败 → 保留原图（不影响出图和回填）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodePngRgba } from './cutout-probe.mjs';

let sharpLib = null;
try { sharpLib = (await import('sharp')).default; } catch { /* 没装就保留原格式 */ }

export const OUTPUT_JPEG_QUALITY = 95;
/** 产物扩展名，按优先级排：同主干两份都在时以 .jpg 为准 */
export const OUTPUT_EXTS = Object.freeze(['.jpg', '.png']);
/** 出图通道可能落出的其他格式（豆包按魔数定扩展名，可能给 .webp），收尾时一并清掉旧的 */
const SIBLING_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

/** 默认保持 PNG（无损）；`CUTOUT_OUTPUT_JPEG=on` 才转 JPG95 */
const jpegEnabled = () => process.env.CUTOUT_OUTPUT_JPEG === 'on';

/** 是不是产物文件名（只看扩展名） */
export function isOutputName(name) {
  return OUTPUT_EXTS.includes(path.extname(String(name ?? '')).toLowerCase());
}

/** 在一份 readdir 结果里找某主干的产物文件名；没有 → null */
export function outputNameIn(files, stem) {
  const set = files instanceof Set ? files : new Set(files ?? []);
  for (const ext of OUTPUT_EXTS) {
    const n = `${stem}${ext}`;
    if (set.has(n)) return n;
  }
  return null;
}

/** 磁盘上某主干的产物绝对路径；没有 → null */
export function outputFileFor(outDir, stem) {
  const abs = path.resolve(outDir);
  for (const ext of OUTPUT_EXTS) {
    const p = path.join(abs, `${stem}${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** 某主干所有可能的产物路径（删除时用：两种都删干净） */
export function outputCandidates(outDir, stem) {
  const abs = path.resolve(outDir);
  return OUTPUT_EXTS.map((ext) => path.join(abs, `${stem}${ext}`));
}

export function contentTypeOf(name) {
  return path.extname(String(name ?? '')).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
}

const mb = (n) => (n / 1048576).toFixed(1) + 'MB';

/**
 * 出图收尾：把刚落盘的产物定成最终格式，并清掉同主干的旧产物（避免旧 .jpg 盖住新 .png，或反过来）。
 * @param {string} file 出图通道落盘的文件
 * @returns {Promise<{file:string, converted:boolean, bytesBefore:number|null, bytesAfter:number|null, note:string}>}
 *   file = 最终产物路径（转成功是 .jpg，否则原样）
 */
export async function finalizeOutput(file) {
  const abs = path.resolve(String(file ?? ''));
  const res = { file: abs, converted: false, bytesBefore: null, bytesAfter: null, note: '' };
  if (!file || !fs.existsSync(abs)) { res.note = '产物不存在，未转 JPG'; return res; }
  const dir = path.dirname(abs);
  const stem = path.basename(abs, path.extname(abs));
  const ext = path.extname(abs).toLowerCase();
  const jpg = path.join(dir, `${stem}.jpg`);
  const clearSiblings = (keep) => {
    for (const e of SIBLING_EXTS) {
      const p = path.join(dir, `${stem}${e}`);
      if (p !== keep && fs.existsSync(p)) fs.rmSync(p, { force: true });
    }
  };

  if (ext === '.jpg') { clearSiblings(abs); res.note = '本来就是 JPG'; return res; }
  if (ext === '.jpeg') {
    // 只是后缀不同：改名不重编码（JPG 再压一次会二次损失）
    fs.renameSync(abs, jpg);
    clearSiblings(jpg);
    return { ...res, file: jpg, note: '本来就是 JPG（改后缀）' };
  }
  if (!jpegEnabled()) { clearSiblings(abs); res.note = '已关闭转 JPG'; return res; }
  if (!sharpLib) { clearSiblings(abs); res.note = '未安装 sharp，保留原格式'; return res; }
  try {
    const buf = fs.readFileSync(abs);
    const out = await sharpLib(buf)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: OUTPUT_JPEG_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer();
    const tmp = jpg + '.tmp';
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, jpg);
    clearSiblings(jpg);
    return {
      file: jpg, converted: true, bytesBefore: buf.length, bytesAfter: out.length,
      note: `已转 JPG${OUTPUT_JPEG_QUALITY}（${mb(buf.length)} → ${mb(out.length)}）`,
    };
  } catch (e) {
    clearSiblings(abs);
    res.note = '转 JPG 失败，保留原图：' + String(e?.message ?? e).slice(0, 120);
    return res;
  }
}

/**
 * 读图片尺寸（只取宽高，不解全图）：出图后要靠它校验「出图比例到底对不对」。
 * PNG 直接读 IHDR（不依赖 sharp）；其余格式走 sharp metadata；拿不到 → null。
 * @returns {Promise<{width:number, height:number}|null>}
 */
export async function imageSizeOf(file) {
  const abs = path.resolve(String(file ?? ''));
  if (!fs.existsSync(abs)) return null;
  try {
    const buf = fs.readFileSync(abs);
    // PNG：头部 8 字节签名 + IHDR（宽高在 16..24，大端）
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (sharpLib) {
      const m = await sharpLib(buf).metadata();
      if (m?.width && m?.height) return { width: m.width, height: m.height };
    }
  } catch { /* 拿不到就当没有：调用方不因此判失败 */ }
  return null;
}

/**
 * 产物解码成 RGBA（自检用）：PNG 走自带解码器（不依赖 sharp），其他格式走 sharp。
 * @returns {Promise<{width:number, height:number, rgba:Buffer, hasAlpha:boolean}>}
 */
export async function decodeOutputRgba(buf) {
  if (buf?.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return decodePngRgba(buf);
  }
  if (!sharpLib) throw new Error('非 PNG 产物需要 sharp 才能解码');
  const meta = await sharpLib(buf).metadata();
  const { data, info } = await sharpLib(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, rgba: data, hasAlpha: !!meta.hasAlpha };
}
