import fs from 'node:fs';
import path from 'node:path';

import { encodePng } from '../image-render/pipeline.mjs';

/**
 * 细节特写变体：纯代码裁剪/区域放大（零通道调用）
 *
 * 这个模块干什么：
 *   套图的「细节特写」变体 = 从素材图里裁一块出来放大。对应竞品的独立任务 pictureEnlargement
 *   （plan RV4：本 plan 把它内嵌为 suitImage 的一个变体开关，样机侧不内嵌）。
 *
 * ⚠ 纯代码、零通道调用：不碰豆包、不碰 Ark、不碰 rembg，只有双线性重采样。
 * ⚠ 越界显式 throw：裁切框越界时**不夹取**——夹取会把画面外的像素当成内容，
 *   「裁切正确性」就无从谈起（plan RV6 的不得静默失败）。
 *
 * 度量口径（TASK-001 阶段 1b 的 POC 用它）：输出尺寸与请求一致、左上角源像素出现在输出左上角
 *   （不错位）、4 个越界框全部抛错。
 */

/**
 * 从 source 里裁出 box 区域并重采样到 outW×outH（双线性）。
 * @param {{width:number,height:number,rgba:Buffer|Uint8ClampedArray}} source
 * @param {{x:number,y:number,w:number,h:number}} box 源图像素坐标
 * @param {number} outW
 * @param {number} outH
 * @returns {{data:Buffer,width:number,height:number}}
 */
export function cropDetail(source, { box, outW, outH }) {
  if (!Number.isInteger(outW) || !Number.isInteger(outH) || outW < 1 || outH < 1) throw new Error('输出尺寸必须是正整数');
  if (!source || !Number.isInteger(source.width) || !Number.isInteger(source.height)) throw new Error('source 需带整数 width/height');
  const { x, y, w, h } = box ?? {};
  if (![x, y, w, h].every((v) => Number.isFinite(v)) || w < 1 || h < 1) throw new Error('裁切框非法：需要 {x,y,w,h} 且 w/h ≥1');
  if (x < 0 || y < 0 || x + w > source.width || y + h > source.height) {
    throw new Error(`裁切框越界：(${x},${y},${w},${h}) 超出源图 ${source.width}×${source.height}`);
  }
  const src = source.rgba;
  const sw = source.width;
  const out = Buffer.alloc(outW * outH * 4);
  for (let oy = 0; oy < outH; oy += 1) {
    const sy = y + (oy + 0.5) * h / outH - 0.5;
    const y0 = Math.max(y, Math.min(y + h - 1, Math.floor(sy)));
    const y1 = Math.min(y + h - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let ox = 0; ox < outW; ox += 1) {
      const sx = x + (ox + 0.5) * w / outW - 0.5;
      const x0 = Math.max(x, Math.min(x + w - 1, Math.floor(sx)));
      const x1 = Math.min(x + w - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (oy * outW + ox) * 4;
      for (let c = 0; c < 4; c += 1) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
    }
  }
  return { data: out, width: outW, height: outH };
}

/** 纯代码裁剪放大：cropDetail + 编码 + 写盘（与另两条确定性变体同一形态，便于统一桩替换） */
export function renderDetail({ source, box, outW, outH, outPath, zoom = 1.5 }) {
  const w = outW ?? Math.max(1, Math.round(source.width * zoom));
  const h = outH ?? Math.max(1, Math.round(source.height * zoom));
  const cropped = cropDetail(source, { box: box ?? fullBox(source), outW: w, outH: h });
  const png = encodePng({ width: cropped.width, height: cropped.height, rgba: cropped.data });
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, png);
  return { file: outPath, width: cropped.width, height: cropped.height, bytes: png.length };
}


/** 细节特写的默认裁切框：整幅（细节特写默认看全图，人工可在后续任务裡加选区） */
export function fullBox(source) {
  return { x: 0, y: 0, w: source.width, h: source.height };
}
