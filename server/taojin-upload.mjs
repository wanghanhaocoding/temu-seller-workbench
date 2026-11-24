/**
 * 淘金出海图片上传与订单生产图绑定模块。
 * 架构约束：鉴权 token 永不离开浏览器页面，所有业务接口必须经由 callApi 在页内同源发起；
 * 仅 OSS 预签名直传不依赖登录态，可由 Node 原生 fetch 直接 PUT 二进制。
 */
import fs from 'node:fs';
import path from 'node:path';
import { callApi } from './taojin-web.mjs';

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
    throw new Error(`图片文件不存在或无法访问: ${absPath} (${err.code || err.message})`);
  }

  if (stats.isDirectory()) {
    throw new Error(`目标路径是目录而非图片文件: ${absPath}`);
  }
  if (!stats.isFile()) {
    throw new Error(`目标路径不是普通文件: ${absPath}`);
  }

  const ext = path.extname(absPath).toLowerCase();
  const contentType = EXT_TO_CONTENT_TYPE.get(ext);
  if (!contentType) {
    throw new Error(`不支持的图片格式「${ext || '无扩展名'}」，仅支持 .png/.jpg/.jpeg: ${absPath}`);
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

/** 上传本地图片到淘金图库；返回 { fileId, objectKey, fileUrl } */
export async function uploadImage(localPath, { sceneCode = 'GOODS_IMAGE' } = {}) {
  const { fileName, fileSize, contentType, buffer } = await readLocalImage(localPath);

  // 第 1 步：向淘金申请 OSS 预签名上传票据
  const basePayload = { fileName, fileSize, contentType, sceneCode };
  const ticket = await callApi('/common/file/upload-token', basePayload);
  if (!ticket?.uploadUrl || ticket.fileId == null || !ticket.objectKey) {
    throw new Error('获取上传票据失败：上游缺少 uploadUrl / fileId / objectKey');
  }

  // 第 2 步：直接把图片二进制 PUT 到 OSS
  await putToOss(ticket.uploadUrl, ticket.headers, buffer, contentType);

  // 第 3 步：确认登记；不调用此接口则文件停留在裸存储态，不会进入淘金图库
  // 契约要求前四个字段与第 1 步完全一致，再补上票据返回的 fileId 与 objectKey
  const confirmed = await callApi('/common/file/confirm', {
    ...basePayload,
    fileId: ticket.fileId,
    objectKey: ticket.objectKey,
  });

  return {
    fileId: confirmed?.fileId ?? ticket.fileId,
    objectKey: confirmed?.objectKey ?? ticket.objectKey,
    fileUrl: confirmed?.fileUrl,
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
          productSkuId,
          galleryImageIds: batch,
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
export async function uploadAndBind({ localPath, orderId, productSkuId, sceneCode } = {}) {
  const upload = await uploadImage(localPath, { sceneCode });
  const bind = await bindProductionImages({
    orderId,
    productSkuId,
    galleryImageIds: [upload.fileId],
  });
  return { upload, bind };
}
