/**
 * 淘金出海图片上传与订单生产图绑定模块。
 * 架构约束：鉴权 token 永不离开浏览器页面，所有业务接口必须经由 callApi 在页内同源发起；
 * 仅 OSS 预签名直传不依赖登录态，可由 Node 原生 fetch 直接 PUT 二进制。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { callApi } from './taojin-web.mjs';

/*
 * 上传前的格式处理。
 *
 * 2026-11-28 曾默认转 JPG95 省淘金图库空间（实测 PNG 3.4MB/张 → JPG95 约 1MB/张，分辨率不变），
 * 2026-11-29 改回默认原样传：产物要归档到自己的云盘长期留存，且图库基础 10GB 实测够用
 * （598 张 PNG ≈ 2.6GB），不需要为省空间在上传侧再压一次。
 *
 * sharp 是可选依赖（同 pattern-swap.mjs）：没装、转码失败、转完反而更大 → 一律原样传，不影响回填。
 * `TAOJIN_UPLOAD_JPEG=on` 可显式开启（只转内存里的副本，本机原图不动）。
 */
let sharpLib = null;
try { sharpLib = (await import('sharp')).default; } catch { /* 没装就原样传 */ }
export const UPLOAD_JPEG_QUALITY = 95;
/** 默认原样传（不转 JPG）；`TAOJIN_UPLOAD_JPEG=on` 才转 */
const UPLOAD_JPEG_DEFAULT = process.env.TAOJIN_UPLOAD_JPEG === 'on';

const EXT_TO_CONTENT_TYPE = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);

// 上游生产图绑定接口对单次请求的图片数量有硬上限，超过会被拒绝或超时
const BIND_BATCH_SIZE = 15;
// 生产图绑定涉及上游拉图与关联写入，耗时远高于普通接口，需给足超时时间
const BIND_TIMEOUT_MS = 300_000;
// 防止 OSS 网络抖动导致连接永久挂死
const OSS_PUT_TIMEOUT_MS = 120_000;

/**
 * 校验并读取本地图片文件，同时返回规范化的元数据。
 * 先检查路径存在性与文件类型再校验扩展名，避免传入目录时误报「扩展名不支持」。
 */
async function readLocalImage(localPath) {
  if (typeof localPath !== 'string' || !localPath.trim()) {
    throw new Error('localPath 必须是非空文件路径');
  }

  const absPath = path.resolve(localPath);
  let stats;
  try {
    stats = await fs.promises.stat(absPath);
  } catch (err) {
    throw new Error(`图片文件不存在或无法访问: ${path.basename(absPath)} (${err.code || 'stat 失败'})`);
  }

  if (stats.isDirectory()) {
    throw new Error(`目标路径是目录而非图片文件: ${path.basename(absPath)}`);
  }
  if (!stats.isFile()) {
    throw new Error(`目标路径不是普通文件: ${path.basename(absPath)}`);
  }

  const ext = path.extname(absPath).toLowerCase();
  const contentType = EXT_TO_CONTENT_TYPE.get(ext);
  if (!contentType) {
    throw new Error(`不支持的图片格式「${ext || '无扩展名'}」，仅支持 .png/.jpg/.jpeg: ${path.basename(absPath)}`);
  }

  // 以实际读入的 Buffer 长度作为 fileSize，避免 stat 与读取之间文件变动导致 OSS 签名/登记不一致
  const buffer = await fs.promises.readFile(absPath);
  return {
    absPath,
    fileName: path.basename(absPath),
    fileSize: buffer.length,
    contentType,
    buffer,
  };
}

/**
 * 将二进制直传到 OSS 预签名地址。
 * 该步骤不经过浏览器管线，因为预签名 URL 自带鉴权且页内 callApi 仅支持 JSON 请求。
 */
async function putToOss(uploadUrl, headers, buffer, contentType) {
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    // 必须原样透传票据返回的 headers，否则容易破坏 OSS 预签名校验
    headers: headers && typeof headers === 'object' ? headers : { 'Content-Type': contentType },
    body: buffer,
    signal: AbortSignal.timeout(OSS_PUT_TIMEOUT_MS),
  });

  if (!res.ok) {
    const snippet = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`OSS 直传失败 (HTTP ${res.status}): ${snippet || res.statusText}`);
  }
}

/** 请求号 / 条目号：前端用的是随机串，这里同样只要求唯一 */
function requestNo() {
  return `${Date.now()}-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/**
 * 上传本地图片到淘金**图库**；返回 { galleryImageId, fileId(=galleryImageId，兼容旧调用), objectKey, fileUrl, pictureNo }
 *
 * 链路照淘金前端 OrderWorkbenchView「上传生产图」的写法（2026-11-27 从线上 JS 核对）：
 *   1. POST /merchant/gallery/uploads  {requestNo, targetFolderId, usage:'GALLERY', items:[{clientItemNo, originalFileName, fileSize, contentType}]}
 *      → {allowed, items:[{clientItemNo, galleryImageId, objectKey, uploadUrl, headers}]}
 *   2. PUT uploadUrl（原样带 headers）
 *   3. POST /merchant/gallery/uploads/confirm {galleryImageIds} → {items:[{galleryImageId, success, errorMessage}]}
 *
 * ⚠ 以前走的是 /common/file/upload-token + /common/file/confirm（通用附件），拿到的是 fileId，
 *   不是图库图片 ID —— 绑生产图时上游回「图库图片已删除或不可用」。
 */
/**
 * 读本地图片并按需转成 JPG（质量 95、4:4:4 不降色度、透明处铺白）。
 * 返回 readLocalImage 的字段 + { converted, originalSize, originalContentType, convertNote }。
 */
/**
 * 读图片像素宽高（淘金图库「分辨率」就靠上传登记时带的 width/height —— 网页上传会量，不带就显示「分辨率未知」）。
 * 优先 sharp；没装就直接解析 PNG IHDR / JPEG SOF 头。读不出返回 null（不带这两个字段，与旧行为一致）。
 */
export async function imageSizeOf(buffer) {
  if (sharpLib) {
    try {
      const m = await sharpLib(buffer).metadata();
      if (m.width > 0 && m.height > 0) return { width: m.width, height: m.height };
    } catch { /* 落到手工解析 */ }
  }
  return headerSizeOf(buffer);
}

function headerSizeOf(b) {
  if (!Buffer.isBuffer(b) || b.length < 24) return null;
  // PNG：8 字节签名 + IHDR（宽高在 16..24）
  if (b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') {
    const width = b.readUInt32BE(16);
    const height = b.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // JPEG：扫段，取 SOF0..SOF15（除 DHT C4 / JPG C8 / DAC CC）
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const mk = b[i + 1];
      if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0xff) { i += mk === 0xff ? 1 : 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (mk >= 0xc0 && mk <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mk)) {
        const height = b.readUInt16BE(i + 5);
        const width = b.readUInt16BE(i + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (mk === 0xda || len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

export async function prepareUploadImage(localPath, { jpeg = UPLOAD_JPEG_DEFAULT } = {}) {
  const prepared = await convertUploadImage(localPath, { jpeg });
  // 宽高按**最终要传的那份字节**量（转 JPG 不改像素，但以实际上传内容为准）
  const size = await imageSizeOf(prepared.buffer);
  return { ...prepared, width: size?.width ?? null, height: size?.height ?? null };
}

async function convertUploadImage(localPath, { jpeg }) {
  const img = await readLocalImage(localPath);
  const base = { ...img, converted: false, originalSize: img.fileSize, originalContentType: img.contentType, convertNote: null };
  if (!jpeg) return { ...base, convertNote: '已关闭转 JPG' };
  if (img.contentType === 'image/jpeg') return { ...base, convertNote: '本来就是 JPG' };
  if (!sharpLib) return { ...base, convertNote: '未安装 sharp，原样上传' };
  try {
    const out = await sharpLib(img.buffer)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: UPLOAD_JPEG_QUALITY, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer();
    if (out.length >= img.fileSize) return { ...base, convertNote: '转 JPG 后不更小，原样上传' };
    return {
      ...base,
      buffer: out,
      fileSize: out.length,
      contentType: 'image/jpeg',
      fileName: path.basename(img.fileName, path.extname(img.fileName)) + '.jpg',
      converted: true,
    };
  } catch (e) {
    return { ...base, convertNote: `转 JPG 失败，原样上传：${String(e?.message ?? e).slice(0, 120)}` };
  }
}

export async function uploadImage(localPath, { targetFolderId = 0, jpeg } = {}) {
  const prepared = await prepareUploadImage(localPath, { jpeg });
  const { fileName, fileSize, contentType, buffer, width, height } = prepared;

  const clientItemNo = requestNo();
  const ticket = await callApi('/merchant/gallery/uploads', {
    requestNo: requestNo(),
    targetFolderId,
    usage: 'GALLERY',
    // width/height 与淘金网页 GalleryView 上传同口径（量不出就不带，同网页的 `||void 0`）
    items: [{ clientItemNo, originalFileName: fileName, fileSize, contentType, width: width || undefined, height: height || undefined }],
  });
  if (ticket?.allowed === false) throw new Error('淘金图库空间不足');
  const item = (ticket?.items ?? []).find((i) => i?.clientItemNo === clientItemNo) ?? ticket?.items?.[0];
  if (!item?.uploadUrl || item.galleryImageId == null) {
    throw new Error('申请图库上传失败：上游缺少 uploadUrl / galleryImageId');
  }

  await putToOss(item.uploadUrl, item.headers, buffer, contentType);

  const confirmed = await callApi('/merchant/gallery/uploads/confirm', { galleryImageIds: [item.galleryImageId] });
  const c = (confirmed?.items ?? []).find((i) => String(i?.galleryImageId) === String(item.galleryImageId));
  if (!c?.success) throw new Error(`图库确认失败：${c?.errorMessage ?? '上游未返回成功'}`);

  return {
    galleryImageId: item.galleryImageId,
    fileId: item.galleryImageId,
    objectKey: item.objectKey ?? null,
    fileUrl: c.imageUrl ?? c.fileUrl ?? null,
    pictureNo: c.pictureNo ?? null,
    fileName,
    contentType,
    fileSize,
    width,
    height,
    originalSize: prepared.originalSize,
    converted: prepared.converted,
    convertNote: prepared.convertNote,
  };
}

/** 把图库图片绑到订单生产图；galleryImageIds 内部按 15 个切批 */
export async function bindProductionImages({ orderId, productSkuId, galleryImageIds } = {}) {
  if (orderId == null || orderId === '') {
    throw new Error('绑定生产图缺少 orderId');
  }
  if (productSkuId == null || productSkuId === '') {
    throw new Error('绑定生产图缺少 productSkuId');
  }
  if (!Array.isArray(galleryImageIds)) {
    throw new Error('galleryImageIds 必须是数组');
  }
  if (galleryImageIds.length === 0) {
    return { items: [], successCount: 0, failedCount: 0 };
  }

  // 上游要求 galleryImageIds 为数字数组，统一提前转换并拦截非法 ID
  const normalizedIds = galleryImageIds.map((rawId) => {
    const num = Number(rawId);
    if (!Number.isFinite(num)) {
      throw new Error(`非法的 galleryImageId: ${rawId}`);
    }
    return num;
  });

  const items = [];

  // 逐批顺序执行而非并发，降低触发上游限流或同订单写锁冲突的风险
  for (let i = 0; i < normalizedIds.length; i += BIND_BATCH_SIZE) {
    const batch = normalizedIds.slice(i, i + BIND_BATCH_SIZE);
    try {
      const data = await callApi(
        '/order/temu/merchant/production-files/from-gallery',
        {
          orderId,
          productSkuId: Number(productSkuId),
          galleryImageIds: batch,
          reason: '从图库选择生产图',   // 淘金前端同一接口带的就是这句
        },
        { timeoutMs: BIND_TIMEOUT_MS },
      );

      if (Array.isArray(data?.items)) {
        items.push(...data.items);
      } else {
        // 兜底：若上游异常未返回明细，将该批标记为失败以便调用方感知并重试
        for (const galleryImageId of batch) {
          items.push({
            galleryImageId,
            success: false,
            errorMessage: '绑定接口未返回 items 明细',
          });
        }
      }
    } catch (err) {
      // 单批异常不中断整批任务，把当前批次逐条记为失败，保证其余批次仍能落库
      const errorMessage = err?.message || String(err);
      for (const galleryImageId of batch) {
        items.push({
          galleryImageId,
          success: false,
          errorMessage,
        });
      }
    }
  }

  // 统一由合并后的明细重算汇总计数，避免单批兜底失败时统计值失真
  const successCount = items.filter((item) => item.success).length;
  const failedCount = items.length - successCount;

  return { items, successCount, failedCount };
}

/** 一步到位：本地图片 → 图库 → 绑到订单；返回 { upload, bind } */
export async function uploadAndBind({ localPath, orderId, productSkuId } = {}) {
  const upload = await uploadImage(localPath);
  const bind = await bindProductionImages({
    orderId,
    productSkuId,
    galleryImageIds: [upload.fileId],
  });
  return { upload, bind };
}
