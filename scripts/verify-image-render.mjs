#!/usr/bin/env node
/**
 * 共享确定性渲染底座 · 确定性验证（TASK-001）
 *
 *   node scripts/verify-image-render.mjs
 *
 * 覆盖六条断言（纯离线：不联网、不起浏览器、零 npm 依赖）：
 *   T1 编解码往返逐字节一致（4×2 与 8×8 两组）
 *   T2 区域外零泄漏（区域外 alpha=0 且 RGB 等于底图值，plan RV3 口径）
 *   T3 solveHomography 与 src/utils/warp.js 数值等价（JSON.stringify 逐字符相比）
 *   T4 renderIntoQuad 2K 2048×2048 单张 P95 ≤5000ms
 *   T5 退化四边形（三点重合）→ throw 且不写 PNG（管线契约；真实失败路径的端到端覆盖在 verify-suit-image ④c）
 *   T6 不支持的 PNG（16-bit / colorType 3）→ 显式 throw
 *
 * 另守两条「不许退回去」的形态断言：不 import src/**、不调用 warpQuad。
 *
 * 为什么 T2 用「alpha=0 且 RGB=底图」而不是「四通道都等于底图」：
 *   底图半透明时，「四通道等于底图」会让零泄漏判据恒不为 0（区域外 alpha 仍是底图那个非零值）。
 *   plan RV3 因此把口径定为「区域外 alpha=0、RGB 保留底图值」。
 *   产品路径（样机/套图场景，底图是不透明照片）另走 outside:'base'，见 pipeline.mjs 注释。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/* 环境隔离（仓库惯例：验证脚本先指临时库再 import server 模块） */
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), `verify-image-render-${process.pid}.db`);

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'image-render-verify-'));
const OUT_SIZE = 2048; // 2K
const SAMPLES = 20;

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};

const {
  decodePng, encodePng, orderCorners, solveHomography, invertHomography, applyH,
  compositeIntoQuad, renderIntoQuad, renderLayersIntoQuad,
} = await import('../server/image-render/pipeline.mjs');

/* ── 造图小工具（本脚本自带的确定性 PNG 构造器）────────────────── */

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
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** 按指定 bitDepth/colorType 造一个「只有 IHDR + 空 IDAT + IEND」的 PNG（供支持面断言） */
function pngWith({ width = 4, height = 4, bitDepth = 8, colorType = 6 }) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(0))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 确定性伪噪声（让底图不是死板纯色，泄漏判定才不会退化） */
function noiseAt(x, y, salt) {
  let h = (x * 374761393 + y * 668265263 + salt * 2246822519) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) % 13 - 6;
}

/* ── T1 编解码往返 ──────────────────────────────────────────── */
console.log('=== T1 编解码往返逐字节一致 ===');
for (const [w, h] of [[4, 2], [8, 8]]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 1) rgba[i] = (i * 7) % 256;
  const back = decodePng(encodePng({ width: w, height: h, rgba }));
  assertOk(`${w}×${h} 往返：尺寸与逐字节一致`, back.width === w && back.height === h && Buffer.from(back.rgba).equals(Buffer.from(rgba)));
}
// 三种 colorType 都能解码并被规整成 RGBA（旧断言 `rgb.length === 12` 是**永真**占位 ——
// rgb 是脚本内 new Uint8ClampedArray(2*2*3)，长度恒为 12，colorType 2/0 实际零覆盖）
{
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrOf = (colorType) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType;
    return ihdr;
  };
  /** filter 0 扫描行：每行 1 字节 filter + w*channels 字节数据 */
  const rawOf = (channels, pixel) => {
    const rows = [];
    for (let y = 0; y < 2; y += 1) {
      const row = Buffer.alloc(1 + 2 * channels);
      row[0] = 0;
      for (let x = 0; x < 2; x += 1) pixel(x, y).forEach((v, c) => { row[1 + x * channels + c] = v; });
      rows.push(row);
    }
    return Buffer.concat(rows);
  };
  const pngOf = (colorType, channels, pixel) => Buffer.concat([
    SIG, pngChunk('IHDR', ihdrOf(colorType)),
    pngChunk('IDAT', zlib.deflateSync(rawOf(channels, pixel))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  // colorType 2（RGB）：三通道照搬 + alpha 补 255
  const rgb = decodePng(pngOf(2, 3, (x, y) => [10 + x, 20 + y, 30 + x * 2]));
  assertOk('colorType 2（RGB）解码为 RGBA 且 alpha=255',
    rgb.width === 2 && rgb.height === 2 && rgb.rgba.length === 16
    && rgb.rgba[0] === 10 && rgb.rgba[1] === 20 && rgb.rgba[2] === 30 && rgb.rgba[3] === 255
    && rgb.rgba[4] === 11 && rgb.rgba[5] === 20 && rgb.rgba[6] === 32 && rgb.rgba[7] === 255
    && rgb.rgba[8] === 10 && rgb.rgba[9] === 21 && rgb.rgba[10] === 30 && rgb.rgba[11] === 255
    && rgb.rgba[12] === 11 && rgb.rgba[13] === 21 && rgb.rgba[14] === 32 && rgb.rgba[15] === 255,
    `rgba=${[...rgb.rgba].join(',')}`);
  // colorType 0（灰度）：单通道复制到 RGB + alpha 补 255
  const gray = decodePng(pngOf(0, 1, () => [77]));
  assertOk('colorType 0（灰度）解码为 RGBA 且三通道复制',
    gray.width === 2 && gray.height === 2
    && gray.rgba[0] === 77 && gray.rgba[1] === 77 && gray.rgba[2] === 77 && gray.rgba[3] === 255
    && gray.rgba[8] === 77 && gray.rgba[11] === 255,
    `rgba[0..3]=${[...gray.rgba.slice(0, 4)].join(',')}`);
}

/* ── T2 区域外零泄漏 ────────────────────────────────────────── */
console.log('\n=== T2 区域外零泄漏（RV3 口径）===');
{
  const W = 64; const H = 64;
  const base = new Uint8ClampedArray(W * H * 4).fill(20);
  const dW = 32; const dH = 32;
  const design = new Uint8ClampedArray(dW * dH * 4);
  for (let i = 0; i < dW * dH; i += 1) {
    design[i * 4] = 255; design[i * 4 + 1] = 0; design[i * 4 + 2] = 0; design[i * 4 + 3] = 255;
  }
  const quad = [{ x: 16, y: 16 }, { x: 48, y: 16 }, { x: 48, y: 48 }, { x: 16, y: 48 }];
  const o = compositeIntoQuad({ base, baseW: W, baseH: H, design, designW: dW, designH: dH, quad, outW: W, outH: H });
  let leak = 0;
  let insideRed = 0;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const inside = x >= 16 && x < 48 && y >= 16 && y < 48;
      const i = (y * W + x) * 4;
      if (inside === false && (o.data[i + 3] !== 0 || o.data[i] !== 20 || o.data[i + 1] !== 20 || o.data[i + 2] !== 20)) leak += 1;
      if (inside && o.data[i] > 200 && o.data[i + 1] < 60) insideRed += 1;
    }
  }
  assertOk('区域外泄漏 = 0（alpha=0 且 RGB 等于底图值）', leak === 0, `泄漏 ${leak} 像素`);
  assertOk('区域内确实贴上去了（不是整幅都没写）', insideRed > 900, `区域内偏红像素 ${insideRed}`);
  // 反证：把 quad 挪到画布外，整幅外露 → 同样零泄漏（判据不是靠「恰好贴满」骗过的）
  {
    const o2 = compositeIntoQuad({
      base, baseW: W, baseH: H, design, designW: dW, designH: dH,
      quad: [{ x: -40, y: -40 }, { x: -8, y: -40 }, { x: -8, y: -8 }, { x: -40, y: -8 }], outW: W, outH: H,
    });
    let leak2 = 0;
    for (let i = 0; i < W * H; i += 1) {
      const p = i * 4;
      if (o2.data[p + 3] !== 0 || o2.data[p] !== 20 || o2.data[p + 1] !== 20 || o2.data[p + 2] !== 20) leak2 += 1;
    }
    assertOk('四边形整体在画布外 → 同样零泄漏', leak2 === 0, `泄漏 ${leak2} 像素`);
  }
  // 产品口径（outside:'base'）：底图不透明照片，区域外必须逐字节保留
  {
    const opaqueBase = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i += 1) {
      opaqueBase[i * 4] = 200; opaqueBase[i * 4 + 1] = 180; opaqueBase[i * 4 + 2] = 160; opaqueBase[i * 4 + 3] = 255;
    }
    const o3 = compositeIntoQuad({
      base: opaqueBase, baseW: W, baseH: H, design, designW: dW, designH: dH, quad, outW: W, outH: H, outside: 'base',
    });
    let diff = 0;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        if (x >= 16 && x < 48 && y >= 16 && y < 48) continue;
        const i = (y * W + x) * 4;
        if (o3.data[i] !== 200 || o3.data[i + 1] !== 180 || o3.data[i + 2] !== 160 || o3.data[i + 3] !== 255) diff += 1;
      }
    }
    assertOk("outside:'base' 区域外逐字节保留底图（产品路径不打透明洞）", diff === 0, `偏离 ${diff} 像素`);
  }
}

/* ── T3 与 src/utils/warp.js 数值等价 ───────────────────────── */
console.log('\n=== T3 单应数学与 src/utils/warp.js 数值等价 ===');
{
  const warp = await import('../src/utils/warp.js');
  const s = [{ x: 12, y: 34 }, { x: 260, y: 18 }, { x: 300, y: 190 }, { x: 30, y: 210 }];
  const d = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }];
  const mine = solveHomography(s, d);
  const theirs = warp.solveHomography(s, d);
  assertOk('solveHomography 逐字符一致', JSON.stringify(mine) === JSON.stringify(theirs), JSON.stringify(mine)?.slice(0, 60));
  assertOk('invertHomography 逐字符一致', JSON.stringify(invertHomography(mine)) === JSON.stringify(warp.invertHomography(theirs)));
  assertOk('applyH 逐字符一致', JSON.stringify(applyH(mine, 37.5, 61.25)) === JSON.stringify(warp.applyH(theirs, 37.5, 61.25)));
  assertOk('orderCorners 逐字符一致', JSON.stringify(orderCorners(s)) === JSON.stringify(warp.orderCorners(s)));
  // 随机四边形批量比对：orderCorners 的排序比较器写错一个变量（a.x 写成两遍）不会在单个用例上现形，
  // 但会把角点排成「蝴蝶形」→ 单应解出来是数值垃圾、区域判定整体失效、图案泄到四边形外。
  // 所以这里跑一批随机四点逐字符比对，把这坑钉死。
  {
    let mismatches = 0;
    let firstBad = null;
    for (let t = 0; t < 2000; t += 1) {
      const pts = [];
      for (let i = 0; i < 4; i += 1) pts.push({ x: Math.round((Math.random() * 2000 - 200) * 100) / 100, y: Math.round((Math.random() * 2000 - 200) * 100) / 100 });
      const mine = JSON.stringify(orderCorners(pts));
      const theirs = JSON.stringify(warp.orderCorners(pts));
      if (mine !== theirs) { mismatches += 1; if (!firstBad) firstBad = { pts, mine, theirs }; }
    }
    assertOk('orderCorners 与 warp.js 在 2000 组随机四边形上逐字符一致（防蝴蝶形排序）', mismatches === 0, mismatches ? `${mismatches} 处不一致，首例 ${JSON.stringify(firstBad).slice(0, 160)}` : '2000/2000');
  }
  // 退化四边形：两边都必须返回 null（不得一边解出「数值垃圾」）
  const degen = [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 9, y: 9 }, { x: 7, y: 7 }];
  assertOk('退化四边形两边都判退化解（返回 null）', solveHomography(degen, d) === null && warp.solveHomography(degen, d) === null);
}

/* ── T4 2K 性能 ─────────────────────────────────────────────── */
console.log(`\n=== T4 renderIntoQuad 2K ${OUT_SIZE}×${OUT_SIZE} P95 ≤5000ms（${SAMPLES} 张）===`);
{
  const baseRgba = Buffer.alloc(OUT_SIZE * OUT_SIZE * 4);
  for (let y = 0; y < OUT_SIZE; y += 1) {
    for (let x = 0; x < OUT_SIZE; x += 1) {
      const o = (y * OUT_SIZE + x) * 4;
      const n = noiseAt(x, y, 7);
      baseRgba[o] = 235 + n; baseRgba[o + 1] = 235 + n; baseRgba[o + 2] = 235 + n; baseRgba[o + 3] = 255;
    }
  }
  const dSize = 1024;
  const designRgba = Buffer.alloc(dSize * dSize * 4);
  for (let y = 0; y < dSize; y += 1) {
    for (let x = 0; x < dSize; x += 1) {
      const o = (y * dSize + x) * 4;
      const n = noiseAt(x, y, 11) >> 2;
      designRgba[o] = 70 + n; designRgba[o + 1] = 110 + n; designRgba[o + 2] = 170 + n; designRgba[o + 3] = 255;
    }
  }
  const baseBuf = encodePng({ width: OUT_SIZE, height: OUT_SIZE, rgba: baseRgba });
  const designBuf = encodePng({ width: dSize, height: dSize, rgba: designRgba });
  const quadFor = (i) => {
    const cx = OUT_SIZE / 2 + 0.37 + (i % 3) * 0.11;
    const cy = OUT_SIZE / 2 - 0.23 + (i % 5) * 0.07;
    const w = 620 + (i % 4) * 25 + (i % 7) * 0.13;
    const h = 430 + (i % 3) * 30 + (i % 5) * 0.09;
    const k = 40 + (i % 4) * 12 + (i % 3) * 0.17;
    const a = (i / SAMPLES) * Math.PI;
    const cos = Math.cos(a); const sin = Math.sin(a);
    const rot = (px, py) => ({ x: cx + px * cos - py * sin, y: cy + px * sin + py * cos });
    return [rot(-w - k, -h), rot(w + k, -h), rot(w, h), rot(-w, h)];
  };
  const ms = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    const r = renderIntoQuad({
      baseBuf, designBuf, quad: quadFor(i), outW: OUT_SIZE, outH: OUT_SIZE,
      outPath: path.join(TMP, `t4-${i}.png`),
    });
    ms.push(r.ms);
    if (r.width !== OUT_SIZE || r.height !== OUT_SIZE) assertOk(`样本 ${i} 输出尺寸`, false, `${r.width}×${r.height}`);
  }
  const sorted = [...ms].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)];
  assertOk(`P95 ${p95}ms ≤5000ms`, p95 <= 5000, `min=${sorted[0]} p95=${p95} max=${sorted.at(-1)}`);
  assertOk('产物文件都写出来了', fs.readdirSync(TMP).filter((f) => /^t4-\d+\.png$/.test(f)).length === SAMPLES);
}

/* ── T5 失败探针：退化四边形不写 PNG、写 .failed.json、退出码非 0 ── */
console.log('\n=== T5 退化四边形失败探针 ===');
{
  // 口径：只验**管线契约** —— 退化四边形必须显式 throw、且不留下半个 PNG（写盘是最后一步）。
  // 旧版在这里自造 `.failed.json` + 自算 exitCode 再断言「退出码非 0」：那是一段只存在于测试里的
  // 机制（生产失败路径写的是 suite meta ok:false，见 verify-suit-image ④c 的端到端覆盖），
  // 退出码断言更是自证永真。真实失败契约由 verify-suit-image 驱动，这里不重复造轮子。
  const base64Png = encodePng({ width: 64, height: 64, rgba: (() => {
    const a = new Uint8ClampedArray(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i += 1) { a[i * 4] = 120; a[i * 4 + 1] = 120; a[i * 4 + 2] = 120; a[i * 4 + 3] = 255; }
    return a;
  })() });
  const runProbe = (fn, outPath) => {
    let error = null;
    try { fn(outPath); } catch (e) { error = String(e?.message ?? e); }
    return { threw: !!error, error, pngWritten: fs.existsSync(outPath) };
  };
  const degenQuad = [{ x: 20, y: 20 }, { x: 20, y: 20 }, { x: 44, y: 44 }, { x: 12, y: 44 }];
  const fineQuad = [{ x: 8, y: 8 }, { x: 56, y: 8 }, { x: 56, y: 56 }, { x: 8, y: 56 }];
  const dst = path.join(TMP, 't5-degenerate.png');
  const probe = runProbe((outPath) => renderIntoQuad({ baseBuf: base64Png, designBuf: base64Png, quad: degenQuad, outW: 64, outH: 64, outPath }), dst);
  assertOk('三点重合 → throw', probe.threw, probe.error);
  assertOk('抛的是「四边形退化」而不是尺寸/其它偶因', /退化/.test(probe.error ?? ''), probe.error);
  assertOk('没有写输出 PNG（失败不留半张图）', !probe.pngWritten);
  // 多层合成路径同口径：任一层四边形退化 → 整体 throw 且不落盘
  const mlDst = path.join(TMP, 't5-degenerate-layers.png');
  const mlProbe = runProbe((outPath) => renderLayersIntoQuad({
    baseBuf: base64Png,
    layers: [
      { designBuf: base64Png, quad: fineQuad },
      { designBuf: base64Png, quad: degenQuad },
    ],
    outW: 64, outH: 64, outPath, outside: 'base',
  }), mlDst);
  assertOk('多层路径：第二层退化 → throw 且不落盘', mlProbe.threw && /退化/.test(mlProbe.error ?? '') && !mlProbe.pngWritten, mlProbe.error ?? '');
  // 反证：非退化四边形同一条路能写出 PNG（探针不是「什么都不写」）
  const okDst = path.join(TMP, 't5-fine.png');
  const okProbe = runProbe((outPath) => renderIntoQuad({ baseBuf: base64Png, designBuf: base64Png, quad: fineQuad, outW: 64, outH: 64, outPath }), okDst);
  assertOk('非退化四边形 → 正常写 PNG（探针有区分度）', !okProbe.threw && okProbe.pngWritten, okProbe.error ?? '');
  // 多层正常路径：两层都能落盘（回归「只合 layers[0]」那类静默丢层缺陷）
  const mlOkDst = path.join(TMP, 't5-fine-layers.png');
  const mlOk = runProbe((outPath) => renderLayersIntoQuad({
    baseBuf: base64Png,
    layers: [
      { designBuf: base64Png, quad: fineQuad },
      { designBuf: base64Png, quad: [{ x: 16, y: 16 }, { x: 48, y: 16 }, { x: 48, y: 48 }, { x: 16, y: 48 }] },
    ],
    outW: 64, outH: 64, outPath, outside: 'base',
  }), mlOkDst);
  assertOk('多层正常路径 → 落盘且尺寸正确', !mlOk.threw && mlOk.pngWritten, mlOk.error ?? '');
}

/* ── T6 PNG 支持面收口 ──────────────────────────────────────── */
console.log('\n=== T6 不支持的 PNG 显式 throw ===');
{
  const cases = [
    ['16-bit RGBA', pngWith({ bitDepth: 16, colorType: 6 }), /bitDepth=16/],
    ['colorType 3（调色板）', pngWith({ bitDepth: 8, colorType: 3 }), /colorType=3/],
    ['colorType 4（灰度+alpha）', pngWith({ bitDepth: 8, colorType: 4 }), /colorType=4/],
  ];
  for (const [label, buf, re] of cases) {
    let msg = '';
    try { decodePng(buf); } catch (e) { msg = String(e.message); }
    assertOk(`${label} → throw 且说明是哪一项`, msg.length > 0 && re.test(msg), msg);
  }
  let sigMsg = '';
  try { decodePng(Buffer.from('not-a-png-at-all')); } catch (e) { sigMsg = String(e.message); }
  assertOk('非 PNG 字节 → throw', sigMsg.length > 0, sigMsg);
}

/* ── T7 形态断言：不 import src/**、不调用 warpQuad ───────────── */
console.log('\n=== T7 形态断言 ===');
{
  const src = fs.readFileSync(path.join(ROOT, 'server', 'image-render', 'pipeline.mjs'), 'utf8');
  // 全部导入形态一起抓：静态 from / 动态 import() / require，单双引号都算 ——
  // 旧正则只匹配单引号 from，改成 import("../../src/…") 或 require('../../src/…') 都能绕过。
  const imports = [...src.matchAll(/(?:from|import\s*\(|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assertOk('不 import src/**（仓库无此先例）', !imports.some((s) => s.includes('src/')), imports.join(',') || '(无)');
  assertOk('不调用 warpQuad（展平函数，边界夹取会扩散边缘像素）', !/warpQuad\s*\(/.test(src));
  assertOk('头注释钉死数学 source-of-truth 行号', src.includes('source-of-truth: src/utils/warp.js:49/88-154'));
  const external = imports.filter((s) => !s.startsWith('node:') && !s.startsWith('.') && !s.startsWith('/'));
  assertOk('零新 npm 依赖（只有 node: 内置）', external.length === 0, external.join(',') || '(无第三方导入)');
}

console.log('');
if (bad === 0) {
  console.log('OK image-render 全部断言通过');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(0);
} else {
  console.log(`FAIL image-render：${bad} 条断言未通过（临时目录保留：${TMP}）`);
  process.exit(1);
}
