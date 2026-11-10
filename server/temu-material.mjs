/**
 * 素材上传链路 —— 把一张图变成「本账号素材 URL」
 *
 * 为什么需要它：发布体里的图片字段（`carouselImageUrls` / SKU 的 `thumbUrl` / 详情楼层 `imgUrl`）
 * 直接进 `product/add`，而它们必须是**本账号素材**。采集来的图是**源商品**的 kwcdn URL，必须先转换。
 * 证据：`utils__productPublishTemplate.js#L372`（carouselImageUrls 直接取自 payload）、`#L191`（SKU thumbUrl）。
 *
 * 权威实现（反混淆产物 `api__temu__material.js`，明文可读）：
 *   · `getUploadSignature(tag)`                 #L116-127
 *       POST /general_auth/get_signature?sdk_version=js-0.0.49&tag_name=<tag>&scene_id=agent-seller
 *       body {bucket_tag: tag}  →  result.signature      ← 签名是**问服务端要的**，不是本地算
 *   · `uploadProductImage(path, tag)`           #L128-146
 *       FormData: url_width_height=true + upload_sign=<sig> + image=<file>
 *       POST /api/galerie/v3/store_image?sdk_version=js-0.0.49&tag_name=<tag>
 *   · `editProductImage({id,url,materialName,materialType,uploadStatus})`   #L147+
 *       POST /phoenix-mms/material/edit  body {id, url, materialName, uploadStatus, materialType}
 *   · `createUploadTask(paths)`                 #L100-114
 *       逐文件 md5 → POST /phoenix-mms/material/create {folderId:0,createDetailList:[{materialType:1,materialMd5,materialName}]}
 *       → result.responseDetailList[]（再挂回 imagePath）
 *
 * 注意：`store_image` 的返回体格式**未经实测确认**，故本模块原样返回 raw 响应，由调用方/probe 判断。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const DEFAULT_TAG = 'product-material-tag';
const SDK_VERSION = 'js-0.0.49';

const GUESS_TYPE = (p) => {
  const e = path.extname(p).toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.webp') return 'image/webp';
  if (e === '.gif') return 'image/gif';
  return 'image/jpeg';
};

/** 问服务端要上传签名（`result.signature`） */
export async function getUploadSignature(client, tag = DEFAULT_TAG) {
  // 实测（2026-10-30）：/general_auth/get_signature 的返回体是**顶层** `{signature:"..."}`，
  // 不是 globalReq 默认假设的 `{success:true, result:{...}}`，故必须走 rawResponse。
  const raw = await client.globalReq(
    `/general_auth/get_signature?sdk_version=${SDK_VERSION}&tag_name=${encodeURIComponent(tag)}&scene_id=agent-seller`,
    { bucket_tag: tag },
    { rawResponse: true },
  );
  const sig = raw?.json?.signature ?? raw?.json?.result?.signature;
  if (!sig) throw new Error(`get_signature 未返回 signature（HTTP ${raw?.status}）：${String(raw?.text ?? '').slice(0, 300)}`);
  return sig;
}

/**
 * 上传一个**本地文件**到素材库，返回 raw 响应 {status, json, text}
 * （返回值刻意不加工：`store_image` 的字段名待实测确认）
 */
export async function uploadProductImageFile(client, filePath, tag = DEFAULT_TAG) {
  const sig = await getUploadSignature(client, tag);
  const buf = fs.readFileSync(filePath);
  const fd = new FormData();
  fd.append('url_width_height', 'true');
  fd.append('upload_sign', sig);
  fd.append('image', new Blob([buf], { type: GUESS_TYPE(filePath) }), path.basename(filePath));
  return client.globalReq(
    `/api/galerie/v3/store_image?sdk_version=${SDK_VERSION}&tag_name=${encodeURIComponent(tag)}`,
    fd,
    { rawResponse: true },
  );
}

/** 下载图片到临时文件 */
/**
 * 本机自产图片的路由路径白名单。将来再加别的本机图路由时**必须同步这里**。
 * 为什么要路径限定：光看 host 不能证明「这是自己的图」 —— 见下面端口与路径的双重判据。
 */
const LOCAL_IMAGE_PATHS = ['/api/collect/carousel-image'];

/**
 * 本机自产图片（轮播图编辑落盘的图）走的是**自己的受令牌保护路由**，所以下载时要补
 * `X-API-Token`；其余一律不加。
 *
 * 判据有三条，缺一不可：
 *   ① host 是 loopback；
 *   ② **端口是自己这个**（`port` 参数，默认与 api-server 同源的 `PORT ?? 8787`）；
 *   ③ 路径在白名单里。
 *
 * ⚠ 为什么必须带 ② 与 ③：这个 url 的源头是 `detail_json.carousel.bannerList[].url`，
 * 而那张表是**可写**的（轮播图写回只校验 `^https?://`）。只看 hostname（不含端口）
 * 会变成「把令牌发给任意 loopback 端口」—— 滑头的写法就能把它引到本地其他服务上。
 *
 * 为什么不让图片路由免鉴权：那会多一条 token 旁路（安全边界要求除 `/api/handshake`
 * 外都要令牌）。为什么把令牌写进 URL：materialize 的日志里有 `url.slice(-40)`，
 * 令牌尾巴会直接被打出来。
 *
 * 令牌读不到就不加头（让 401 显式暴露），且**不缓存失败态** —— 否则常驻进程内就再也不重试了。
 * 导出且带 port 参数是**可测面**：scripts/verify-collect-carousel.mjs 要在别一个端口上断言这三条判据。
 */
let cachedLocalToken;
let localTokenWarned = false;
export function localAuthHeaders(url, port = Number(process.env.PORT ?? 8787)) {
  try {
    const u = new URL(url);
    if (!/^(127\.0\.0\.1|localhost|\[?::1\]?)$/.test(u.hostname)) return undefined;
    if (Number(u.port || 80) !== Number(port)) return undefined;
    if (!LOCAL_IMAGE_PATHS.includes(u.pathname)) return undefined;
    if (cachedLocalToken === undefined) {
      try {
        const t = fs.readFileSync(path.join(process.cwd(), 'data', 'api-token.txt'), 'utf8').trim();
        if (t) cachedLocalToken = t; // **只有真读到才缓存**
        else if (!localTokenWarned) {
          localTokenWarned = true;
          console.warn('[material] data/api-token.txt 为空 → 本机图会 401（不缓存失败态，下次调用会重试）');
        }
      } catch (e) {
        if (!localTokenWarned) {
          localTokenWarned = true;
          console.warn('[material] 读不到 data/api-token.txt（' + (e?.code ?? e?.message) + '）→ 本机图会 401（不缓存失败态，下次调用会重试）');
        }
      }
    }
    return cachedLocalToken ? { 'X-API-Token': cachedLocalToken } : undefined;
  } catch { return undefined; }
}

async function downloadToTemp(url, timeoutMs = 60000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: localAuthHeaders(url) });
  if (!res.ok) throw new Error(`下载图片失败 HTTP ${res.status}：${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const ext = (() => {
    try { const e = path.extname(new URL(url).pathname).toLowerCase(); return /^\.(jpe?g|png|webp|gif)$/.test(e) ? e : '.jpg'; }
    catch { return '.jpg'; }
  })();
  const file = path.join(os.tmpdir(), `temu-material-${crypto.randomUUID()}${ext}`);
  fs.writeFileSync(file, buf);
  return { file, bytes: buf.length };
}

/**
 * 上传一个**网络图片 URL** 到素材库（下载到临时文件再上传，随后删除临时文件）
 * 这是「采集图 → 本账号素材」的主路径。
 */
export async function uploadProductImageFromUrl(client, url, tag = DEFAULT_TAG) {
  const { file, bytes } = await downloadToTemp(url);
  try {
    const raw = await uploadProductImageFile(client, file, tag);
    return { ...raw, downloadedBytes: bytes };
  } finally {
    try { fs.unlinkSync(file); } catch { /* 临时文件清理失败不致命 */ }
  }
}

/** 素材元数据处理（`uploadStatus:3` 是竞品用的值，语义未确认） */
export async function editProductImage(client, { id, url, materialName, materialType = 1, uploadStatus = 3 }) {
  return client.globalReq('/phoenix-mms/material/edit', {
    id, url, materialName, uploadStatus, materialType,
  });
}

/**
 * 建上传任务（竞品 `batchUploadImage` 的第一步）
 * 逐个文件算 md5 建 material 记录，返回 responseDetailList 并挂回 imagePath。
 */
export async function createUploadTask(client, filePaths) {
  const createDetailList = [];
  const pathByMd5 = {};
  for (const p of filePaths) {
    const md5 = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
    createDetailList.push({
      materialType: 1,
      materialMd5: md5,
      materialName: path.basename(p).replace(/\.[^.]+$/, ''),
    });
    pathByMd5[md5] = p;
  }
  const r = await client.globalReq('/phoenix-mms/material/create', { folderId: 0, createDetailList });
  const list = r?.responseDetailList ?? [];
  return list.map((d) => ({ ...d, imagePath: pathByMd5[d.materialMd5] }));
}

// ── 把发布体里的图片换成「本账号素材 URL」────────────────────

/** 收集一个发布体里所有「像图片 URL」的位（返回可直接回写的句柄） */
function collectImageHandles(payload) {
  const out = [];
  const push = (arr, idx, label) => {
    const v = arr?.[idx];
    if (typeof v === 'string' && /^https?:\/\//.test(v)) {
      out.push({ label, get: () => arr[idx], set: (nv) => { arr[idx] = nv; } });
    }
  };
  for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i, `carouselImageUrls[${i}]`);
  if (typeof payload.materialImgUrl === 'string' && /^https?:\/\//.test(payload.materialImgUrl)) {
    out.push({ label: 'materialImgUrl', get: () => payload.materialImgUrl, set: (nv) => { payload.materialImgUrl = nv; } });
  }
  for (const [si, skc] of (payload.productSkcReqs ?? []).entries()) {
    for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i, `productSkcReqs[${si}].previewImgUrls[${i}]`);
    if (typeof skc.colorImageUrl === 'string' && /^https?:\/\//.test(skc.colorImageUrl)) {
      out.push({ label: `productSkcReqs[${si}].colorImageUrl`, get: () => skc.colorImageUrl, set: (nv) => { skc.colorImageUrl = nv; } });
    }
    for (const [ki, sku] of (skc.productSkuReqs ?? []).entries()) {
      if (typeof sku.thumbUrl === 'string' && /^https?:\/\//.test(sku.thumbUrl)) {
        out.push({ label: `productSkcReqs[${si}].productSkuReqs[${ki}].thumbUrl`, get: () => sku.thumbUrl, set: (nv) => { sku.thumbUrl = nv; } });
      }
    }
  }
  for (const [gi, g] of (payload.goodsLayerDecorationReqs ?? []).entries()) {
    for (const [ci, c] of (g.contentList ?? []).entries()) {
      if (typeof c.imgUrl === 'string' && /^https?:\/\//.test(c.imgUrl)) {
        out.push({ label: `goodsLayerDecorationReqs[${gi}].contentList[${ci}].imgUrl`, get: () => c.imgUrl, set: (nv) => { c.imgUrl = nv; } });
      }
    }
  }
  return out;
}

/**
 * 把发布体里所有图片位换成**本账号素材 URL**（原地修改 payload）。
 *
 * @param {object} opts
 * @param {string} [opts.tag]         素材 tag（默认 product-material-tag）
 * @param {number} [opts.maxUploads]  最多上传多少个**不同 URL**（试跑用；不传=不限）
 * @param {(m:string)=>void} [opts.log]
 * @returns {{totalHandles:number, uniqueUrls:number, uploaded:number, skippedByLimit:number, mapping:Record<string,string>}}
 */
export async function materializePayloadImages(client, payload, { tag = DEFAULT_TAG, maxUploads, log } = {}) {
  const handles = collectImageHandles(payload);
  const unique = [...new Set(handles.map((h) => h.get()))];
  const mapping = {};
  const queue = maxUploads === undefined ? unique : unique.slice(0, maxUploads);
  let skippedByLimit = unique.length - queue.length;

  for (const url of queue) {
    try {
      const raw = await uploadProductImageFromUrl(client, url, tag);
      const newUrl = raw?.json?.url;
      if (!newUrl) { log?.(`   ⚠️ 上传未返回 url，跳过：${String(raw?.text).slice(0, 120)}`); skippedByLimit++; continue; }
      mapping[url] = newUrl;
      log?.(`   ↑ ${url.slice(-40)} → ${newUrl.slice(-40)}`);
    } catch (e) {
      log?.(`   ❌ 上传失败（该图保持原样）：${e.message}`);
      skippedByLimit++;
    }
  }

  let replaced = 0;
  for (const h of handles) {
    const nv = mapping[h.get()];
    if (nv) { h.set(nv); replaced++; }
  }

  return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: Object.keys(mapping).length, skippedByLimit, replaced, mapping };
}
