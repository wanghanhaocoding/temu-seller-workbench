/**
 * POD 出图 · 火山方舟（豆包 Seedream）调用
 *
 * 端点与参数全部来自官方文档（D:/Temp/ark-img.md 快照）：
 *   POST https://ark.cn-beijing.volces.com/api/v3/images/generations
 *   { model, prompt, image, size, output_format, response_format, watermark }
 *
 * 两个必须显式处理的默认值（不查文档就会踩）：
 *   · `watermark` 默认 **true** → 右下角会被烧上「AI 生成」字样，而 Temu 禁水印/文字
 *   · `response_format:"url"` 的链接**只有 24 小时有效** → 必须当场下载落盘
 *
 * 输入图用 base64 data URI 内联：输入是本机文件，没必要先传图床；
 * 官方限制 ≤30MB、png/jpeg、单张。
 */

import fs from 'node:fs';
import path from 'node:path';

import { ARK_ENDPOINT, MAX_INPUT_BYTES, priceOf, resolveArkKey } from './config.mjs';

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp',
};

/** 本地图片 → base64 data URI（官方格式：`data:image/<格式>;base64,<数据>`，格式需小写） */
export function toDataUri(filePath) {
  const abs = path.resolve(filePath);
  const st = fs.statSync(abs);
  if (st.size > MAX_INPUT_BYTES) {
    throw new Error(`输入图 ${(st.size / 1048576).toFixed(1)}MB 超过 30MB 上限`);
  }
  const mime = MIME[path.extname(abs).toLowerCase()];
  if (!mime) throw new Error(`不支持的输入图格式：${path.extname(abs)}`);
  return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
}

/**
 * 发起一次图片生成请求（图生图：参考图 + 提示词）。
 * @returns {Promise<{data:Array, usage:object}>}
 */
export async function requestImages({
  prompt, image, model, size = '2K', outputFormat = 'png', count = 1, timeoutMs = 240000,
} = {}) {
  const { key } = resolveArkKey();
  if (!key) {
    throw new Error('未配置 Ark API Key：设环境变量 ARK_API_KEY，或在「POD 出图」页填入（存 data/ai-config.json）');
  }

  const body = {
    model,
    prompt,
    image,
    size,
    output_format: outputFormat,
    response_format: 'url',
    watermark: false, // ⚠ 官方默认 true，会烧「AI 生成」水印
  };
  // 一次多张候选（官方：组图模式）
  if (count > 1) {
    body.sequential_image_generation = 'auto';
    body.sequential_image_generation_options = { max_images: count };
  }

  let res;
  try {
    res = await fetch(ARK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(`连接火山方舟失败：${e.name === 'TimeoutError' ? `超时（${Math.round(timeoutMs / 1000)}s）` : e.message}`);
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`火山方舟返回非 JSON（HTTP ${res.status}）：${text.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  if (!res.ok || json.error || json.code) {
    const err = json.error ?? json;
    const code = err.code ? `${err.code} ` : '';
    const msg = String(err.message ?? text).replace(/\s+/g, ' ').slice(0, 240);
    throw new Error(`火山方舟出图失败（HTTP ${res.status}）${code}${msg}`);
  }
  return json;
}

/** 下载一张结果图到本地（URL 只有 24h 有效，必须当场落地） */
async function fetchOne(url, dst, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`下载结果图失败（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dst, buf);
  return buf.length;
}

/**
 * 出图并当场落盘。
 * @param {object} o
 * @param {string} o.outDir   输出目录
 * @param {string} o.basename 文件名主干（不含扩展名）
 * @returns {Promise<{files:Array<{file:string,size:string,cost:number}>, cost:number, usage:object, ms:number}>}
 */
export async function generateAndSave({
  imagePath, prompt, model, size = '2K', outputFormat = 'png', outDir, basename, count = 1, timeoutMs = 240000,
} = {}) {
  const startedAt = Date.now();
  const json = await requestImages({
    prompt, image: toDataUri(imagePath), model, size, outputFormat, count, timeoutMs,
  });

  const items = Array.isArray(json.data) ? json.data : [];
  if (!items.length) throw new Error('火山方舟未返回任何图片');

  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const files = [];
  let cost = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const ext = it.output_format === 'jpeg' ? 'jpg' : (it.output_format || outputFormat);
    const name = items.length > 1 ? `${basename}-${i + 1}.${ext}` : `${basename}.${ext}`;
    const dst = path.join(absOut, name);

    if (it.b64_json) {
      fs.writeFileSync(dst, Buffer.from(it.b64_json, 'base64'));
    } else if (it.url) {
      await fetchOne(it.url, dst, timeoutMs);
    } else {
      throw new Error(`结果 ${i + 1} 既没有 url 也没有 b64_json`);
    }

    const unit = priceOf(model, it.size) ?? 0;
    cost += unit;
    files.push({ file: dst, size: it.size ?? null, format: it.output_format ?? outputFormat, cost: unit });
  }

  return { files, cost: Number(cost.toFixed(4)), usage: json.usage ?? null, ms: Date.now() - startedAt };
}
