/**
 * 免费抠图探针（自动抠图 TASK-001 前置实证）· 可复用实现
 *
 * 同一套逻辑两个入口：
 *   · 页面按钮  POST /api/cutout/probe（主入口，用户点一下就行）
 *   · CLI       scripts/probe-cutout-free.mjs（自动化/CI 用）
 *
 * 目的：在把「透明底」写进任何默认值之前，先用 1 张真实商品原图把它钉死。
 * 路线与线上任务一致：askCodex 看图反推 → 正向模板 → 豆包网页版 generateOne（免费）→ 解析 PNG alpha。
 *
 * 结论二值化（不留白）：
 *   ok=true                     → 透明底可用，任务 background 用 'transparent'
 *   ok=false + fallback='white-bg' → 透明底不可用，任务 background 回退 'white'
 *
 * ⚠ PNG 解析自己写（仓库零依赖约定），因此自带自检（selfCheckParser）：
 *   对 5 种行滤波分别编码「全不透明/半透明」PNG 往返断言——**必须反滤波**，
 *   否则会把滤波后的差分字节当 alpha（旧版 bug：全不透明图被判成有透明像素）。
 */

import fs from 'node:fs';
import { cutoutDirs } from './cutout-settings.mjs';
import path from 'node:path';
import zlib from 'node:zlib';

import { askCodex } from './pod-image/prompt.mjs';
import { generateOne, doubaoStatus } from './doubao-web.mjs';
import {
  ASK_FOR_CUTOUT, BG_TEXT, CUTOUT_TEMPLATE, PROBE_EVIDENCE, TEMPLATE_FILE, DEFAULT_IN_DIR, IMAGE_EXTS,
} from './cutout-task.mjs';

export const PROBE_DEFAULT_OUT = 'data/cutout/probe';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const rel = (abs) => path.relative(process.cwd(), abs).replace(/\\/g, '/');

/* ── PNG 解析（含反滤波）────────────────────────────── */

/** PNG 行反滤波：raw 是 deflate 解压后的扫描行（每行首字节是 filter 类型） */
function unfilter(raw, width, height, channels, bitDepth) {
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const stride = Math.ceil((width * channels * bitDepth) / 8);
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
      const c = (x >= bpp && y > 0) ? out[prev + x - bpp] : 0;
      let val;
      switch (filter) {
        case 0: val = byte; break;
        case 1: val = byte + a; break;
        case 2: val = byte + b; break;
        case 3: val = byte + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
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
 * 解析 PNG 的 alpha 通道并统计「全透明 / 全不透明」像素。
 * 只处理 8bit、非隔行；其余情况明确返回 unsupported（不猜）。
 */
export function inspectPngAlpha(buf) {
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return { isPng: false };
  let off = 8;
  let width = 0; let height = 0; let bitDepth = 8; let colorType = -1; let interlace = 0;
  const idat = [];
  let sawIhdr = false;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const start = off + 8;
    if (start + len + 4 > buf.length) throw new Error('PNG 块长度越界（文件被截断）');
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
  if (!sawIhdr) throw new Error('PNG 缺少 IHDR');
  const hasAlpha = colorType === 4 || colorType === 6;
  const base = { isPng: true, width, height, bitDepth, colorType, interlace, alphaChannel: hasAlpha };
  if (!hasAlpha) return { ...base, unsupported: 'no-alpha-channel' };
  if (bitDepth !== 8) return { ...base, unsupported: 'bitdepth-not-8' };
  if (interlace !== 0) return { ...base, unsupported: 'interlaced' };
  if (!idat.length) throw new Error('PNG 没有 IDAT');

  const channels = colorType === 6 ? 4 : 2;
  const pixels = unfilter(zlib.inflateSync(Buffer.concat(idat)), width, height, channels, bitDepth);
  const stride = width * channels;
  let transparent = 0; let opaque = 0; let sampled = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = pixels[y * stride + x * channels + (channels - 1)];
      sampled += 1;
      if (a === 0) transparent += 1;
      else if (a === 255) opaque += 1;
    }
  }
  return { ...base, transparentPixelCount: transparent, opaquePixelCount: opaque, sampledPixelCount: sampled };
}

/* ── 解析器自检（编码 5 种滤波的 PNG，反证统计正确）────── */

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

/** 用指定行滤波把 RGBA 像素编码成 PNG（仅供自检；编码端与解码端互逆） */
export function encodePng({ width, height, rgba, filter = 0 }) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x += 1) {
      const byte = rgba[y * stride + x];
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = (x >= 4 && y > 0) ? rgba[(y - 1) * stride + x - 4] : 0;
      let v;
      switch (filter) {
        case 0: v = byte; break;
        case 1: v = byte - a; break;
        case 2: v = byte - b; break;
        case 3: v = byte - ((a + b) >> 1); break;
        default: {
          const p = a + b - c;
          const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
          v = byte - (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
        }
      }
      raw[y * (stride + 1) + 1 + x] = v & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * 解码 PNG 为 RGBA（8bit、非隔行、colorType=6）。
 * 产物自检要用**像素**判「边缘是否透明 / 底色是否纯白」，只统计 alpha 数量不够。
 * 不支持的类型显式抛错，调用方据此降级（不猜）。
 */
export function decodePngRgba(buf) {
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('不是 PNG 文件');
  let off = 8; let width = 0; let height = 0; let bitDepth = 8; let colorType = -1; let interlace = 0;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const start = off + 8;
    if (start + len + 4 > buf.length) throw new Error('PNG 块长度越界（文件被截断）');
    if (type === 'IHDR') {
      width = buf.readUInt32BE(start); height = buf.readUInt32BE(start + 4);
      bitDepth = buf[start + 8]; colorType = buf[start + 9]; interlace = buf[start + 12];
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, start + len));
    } else if (type === 'IEND') break;
    off = start + len + 4;
  }
  // 豆包产出常是 colorType=2（RGB，没有 alpha）—— 那正是「没抠透」的形态，必须能解出来才判得了
  const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const ch = CHANNELS[colorType];
  if (!ch || bitDepth !== 8 || interlace !== 0) {
    throw new Error('解码只支持 8bit 非隔行的灰度/RGB/RGBA（colorType=' + colorType + ', bitDepth=' + bitDepth + ', interlace=' + interlace + '）');
  }
  if (!idat.length) throw new Error('PNG 没有 IDAT');
  const src = unfilter(zlib.inflateSync(Buffer.concat(idat)), width, height, ch, 8);
  const hasAlpha = ch === 4 || ch === 6;
  let rgba = src;
  if (ch !== 4) {
    // 统一转成 RGBA：灰度补三通道、RGB 补不透明 alpha
    rgba = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      const si = i * ch; const di = i * 4;
      if (ch === 3) { rgba[di] = src[si]; rgba[di + 1] = src[si + 1]; rgba[di + 2] = src[si + 2]; rgba[di + 3] = 255; }
      else if (ch === 2) { const g = src[si]; rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g; rgba[di + 3] = src[si + 1]; }
      else { const g = src[si]; rgba[di] = g; rgba[di + 1] = g; rgba[di + 2] = g; rgba[di + 3] = 255; }
    }
  }
  return { width, height, rgba, hasAlpha };
}

/** 自检：5 种行滤波 × 「全不透明/半透明」往返。全不透明必须报 0 个透明像素 */
export function selfCheckParser() {
  const w = 4; const h = 2;
  const opaque = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    opaque[i * 4] = 200; opaque[i * 4 + 1] = 30; opaque[i * 4 + 2] = 30; opaque[i * 4 + 3] = 255;
  }
  const half = Buffer.from(opaque);
  const expectedHalf = (w / 2) * h;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w / 2; x += 1) half[y * w * 4 + x * 4 + 3] = 0;

  const results = [];
  for (const filter of [0, 1, 2, 3, 4]) {
    const a = inspectPngAlpha(encodePng({ width: w, height: h, rgba: opaque, filter }));
    const b = inspectPngAlpha(encodePng({ width: w, height: h, rgba: half, filter }));
    results.push({
      filter,
      opaqueTransparent: a.transparentPixelCount,
      halfTransparent: b.transparentPixelCount,
      pass: a.transparentPixelCount === 0 && b.transparentPixelCount === expectedHalf,
    });
  }
  return { ok: results.every((r) => r.pass), expectedHalf, results };
}

/* ── 探针主流程 ─────────────────────────────────────── */

function templateText() {
  try { return fs.readFileSync(TEMPLATE_FILE, 'utf8').trim() || CUTOUT_TEMPLATE; } catch { return CUTOUT_TEMPLATE; }
}

/** 收件目录里第一张图（按钮入口的默认样图） */
export function firstInboxImage(dir = cutoutDirs().inputDir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return null;
  const f = fs.readdirSync(abs).find((n) => IMAGE_EXTS.has(path.extname(n).toLowerCase()));
  return f ? path.join(abs, f) : null;
}

/**
 * 跑一次探针并把证据写到 data/evidence/cutout-probe.json。
 * @param {{ imagePath: string, outDir?: string, onStep?: (s:string)=>void }} o
 * @returns {Promise<object>} 证据对象（含 ok / fallback / error / colorType / alphaChannel / transparentPixelCount）
 */
export async function runCutoutProbe({ imagePath, outDir = PROBE_DEFAULT_OUT, onStep } = {}) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const step = (s) => { try { onStep?.(s); } catch { /* 进度回调不影响主流程 */ } };

  // 证据骨架：结论字段先占位，任何退出路径都必须填成二选一（不留白）
  const evidence = {
    _meta: { kind: 'cutout-probe', schema: 'cutout-probe/1.0' },
    provider: 'doubao-web',
    free: true,
    costApproxCny: 0,
    image: imagePath ? path.basename(imagePath) : null,
    promptMode: 'codex',
    background: 'transparent',
    colorType: null,
    alphaChannel: null,
    transparentPixelCount: null,
    opaquePixelCount: null,
    outputFile: null,
    ok: false,
    fallback: null,
    ms: null,
    startedAt,
    finishedAt: null,
    error: null,
  };

  const finish = () => {
    evidence.fallback = evidence.ok ? null : 'white-bg';
    evidence.ms = Date.now() - t0;
    evidence.finishedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(path.resolve(PROBE_EVIDENCE)), { recursive: true });
    fs.writeFileSync(path.resolve(PROBE_EVIDENCE), `${JSON.stringify(evidence, null, 2)}\n`);
    return evidence;
  };

  try {
    // 0) 自己的尺子先量准
    const sc = selfCheckParser();
    evidence.parserSelfCheck = sc.ok;
    if (!sc.ok) throw new Error(`PNG 解析器自检失败：${JSON.stringify(sc.results)}`);

    const src = imagePath ? path.resolve(imagePath) : firstInboxImage();
    if (!src) throw new Error(`没有样图：先放一张商品原图进 ${cutoutDirs().inputDir} 再点检测`);
    if (!fs.existsSync(src)) throw new Error(`样图不存在：${src}`);
    evidence.image = path.basename(src);

    step('Codex 正在看图反推商品描述…');
    const detail = await askCodex({ imagePath: src, ask: ASK_FOR_CUTOUT });
    const prompt = templateText()
      .replaceAll('{{SUBJECT}}', '商品')
      .replaceAll('{{DETAIL}}', detail)
      .replaceAll('{{BACKGROUND}}', BG_TEXT.transparent)
      .replace(/\s+/g, ' ')
      .trim();
    evidence.promptChars = prompt.length;
    evidence.promptHead = prompt.slice(0, 120);

    const st = await doubaoStatus();
    if (!st?.loggedIn) throw new Error('豆包未登录：先在页面点「打开豆包窗口登录一次」，登录后重新点检测');

    step('豆包网页版正在免费生成（约 1~4 分钟）…');
    const outAbs = path.resolve(outDir);
    fs.mkdirSync(outAbs, { recursive: true });
    const basename = `probe-${Date.now()}`;
    const r = await generateOne({
      imagePath: src, prompt, outDir: outAbs, basename,
      onStep: (s) => step(`豆包：${s}`),
    });
    const outFile = r?.file ? path.resolve(r.file) : path.join(outAbs, `${basename}.png`);
    try { fs.writeFileSync(path.join(outAbs, `${basename}.prompt.txt`), prompt); } catch { /* 留档失败不算失败 */ }

    step('校验 alpha 通道…');
    const buf = fs.readFileSync(outFile);
    const info = inspectPngAlpha(buf);
    evidence.outputFile = rel(outFile);
    evidence.colorType = info.colorType ?? null;
    evidence.alphaChannel = !!info.alphaChannel;
    evidence.transparentPixelCount = info.transparentPixelCount ?? null;
    evidence.opaquePixelCount = info.opaquePixelCount ?? null;
    evidence.png = { width: info.width, height: info.height, bytes: r?.bytes ?? buf.length, unsupported: info.unsupported ?? null };

    // 二值化：唯一「可用」形态 = 有 alpha 通道且确实存在全透明像素
    if (!info.isPng) evidence.error = '产物不是 PNG';
    else if (!info.alphaChannel) evidence.error = `产物无 alpha 通道（colorType=${info.colorType}）`;
    else if (info.unsupported) evidence.error = `PNG 形态暂不支持统计：${info.unsupported}`;
    else if (!(info.transparentPixelCount > 0)) evidence.error = '产物存在 alpha 通道但没有任何全透明像素（背景未真正透明）';
    else { evidence.ok = true; evidence.error = null; }

    return finish();
  } catch (e) {
    // 异常路径同样给出「二选一」结论：没法证明透明底 → 回退白底
    evidence.error = String(e?.message ?? e);
    evidence.ok = false;
    return finish();
  }
}
