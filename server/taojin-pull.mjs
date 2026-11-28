/**
 * 淘金出海 · 拉取待整理订单的 SKU 与印刷图
 *
 * 这一步的目的是**给抠图备料**：把订单里那份「够清晰的图」拉到本地，附上订单/SKU 对照关系。
 *
 * 三个实测出来的关键点（都不是猜的，见 docs/FEATURES-OUR-TOOL.md）：
 *
 * 1. **订单列表图不够用。** `productSkcPicture` 只有 **800×800 / 218KB**（Temu 列表缩略图档），
 *    拿去印刷清楚不了。真正该用的是 `items[].productionFiles[].objectKey`（印刷生产图），
 *    实测 **1920×1280 PNG / 4.6MB**。
 * 2. **对象键不能直接拼 URL。** 生产图在私有桶里，必须用
 *    `GET /common/file/view-url?sceneCode=ORDER_PRODUCTION_IMAGE&objectKey=<键>` 换出可访问地址。
 *    场景码是 `ORDER_PRODUCTION_IMAGE`（写成 `PRODUCTION_IMAGE` 会回 `code=1`）。
 * 3. **图片 CDN 有防盗链。** 必须同时带 `Referer: https://taojinchuhai.cn/` **和** 浏览器 UA，
 *    只带 Referer 会 403（这个坑实测踩过两次）。
 *
 * 还有一个业务事实：**同一个设计会被多条订单共用**（实测 7 条订单只对应 3 张图）。
 * 所以落盘按 objectKey **去重** —— 同一张图只存一份、只需要抠一次，
 * 而「哪些订单/SKU 用了它」记在 index.json 里。
 */

import fs from 'node:fs';
import path from 'node:path';
import { callApi } from './taojin-web.mjs';
import { fetchOrderPage, pickOrder, ORDER_STATUS, PENDING_STATUS } from './taojin-client.mjs';
import { outputNameIn } from './cutout-output.mjs';

export const PULL_ROOT = 'data/taojin';
/** 最近一次拉取固定落这里，下游（抠图/工作台）直接接这个目录，不用去找时间戳 */
export const LAST_PULL_DIR = `${PULL_ROOT}/last`;

/** 印刷图 CDN 的防盗链要求：Referer + 浏览器 UA 缺一不可 */
const IMG_HEADERS = {
  Referer: 'https://taojinchuhai.cn/',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
};

/** 只允许出现在文件名里的字符（标题会被拿来命名，必须净化） */
function safeFilePart(s, max = 24) {
  return String(s ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '未命名';
}

function ensureDir(dir) {
  fs.mkdirSync(path.resolve(dir), { recursive: true });
  return path.resolve(dir);
}

/** 采购单号在记录里的字段名（实测字段叫 originalPurchaseOrderSn，不是 orderNo） */
function originalSnOf(order) {
  return order.originalPurchaseOrderSn ?? order.orderNo ?? null;
}

/** 对象键 → 可访问 URL。生产图在私有桶，必须换。 */
export async function viewUrl(sceneCode, objectKey) {
  const r = await callApi('/common/file/view-url', { sceneCode, objectKey }, { method: 'GET' });
  return r?.url ?? null;
}

async function download(url, dst) {
  const res = await fetch(url, { headers: IMG_HEADERS });
  if (!res.ok) throw new Error(`图片下载 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dst, buf);
  return buf.length;
}

/**
 * 商品图的清晰版。
 *
 * 实测（2026-10-29）：淘金/Temu 的图片 CDN 支持7牛 `imageMogr2` 参数，且**只缩不放**——
 * 所以能要大图就说明原图就那么大。同一张图：
 *   裸 URL                                      → 800×800（218KB）
 *   ?imageMogr2/thumbnail/2000x                 → 2000×2000
 *   ?imageMogr2/thumbnail/4000x                 → 4000×4000（2.5MB）
 *   ?imageMogr2/thumbnail/8000x（还没到顶）     → 8000×8000（6.7MB）
 * 两个域名都支持（`img.cdnfe.com` 与 `img.kwcdn.com`），不用换域名。
 *
 * 默认取 2400：印刷档足够，又不至于每张拉几 MB。
 */
export function hiResUrl(url, size = 2400) {
  if (!url) return url;
  const s = String(url);
  if (!/^https?:/i.test(s)) return s;
  if (/imageMogr2|imageslim|x-oss-process/i.test(s)) return s; // 已经带过参数就不叠了
  return `${s.split('?')[0]}?imageMogr2/thumbnail/${size}x`;
}

/**
 * 从一个订单里取出「该拿去抠图的图」。
 *
 * 两类图源，用途完全不同（这是实测出来的，不是假想）：
 *
 * · 商品实拍图（`productSkcPicture`）= **抠图的输入**。有场景、有家具、商品主体突出，
 *   印花就印在商品上——正是抠图模板「保留商品主体、去掉背景」要吃的那种图。
 *   裸 URL 只有 800×800，但用 hiResUrl() 能要到 **≥4000×4000**。
 * · `productionFiles` = **已经做好的印刷稿**。实测拿回来的是满版平面设计稿（1920×1280 PNG、
 *   无透视、无背景、无实物，就几个大字）—— 它本身就是抠图的**产物**，不是输入。
 *   订单一旦有了它就会离开「待整理」（实测状态 1/6/7/9 里 productionFileReady 全是 true）。
 *
 * 所以：**商品实拍图优先**；它缺失时才退回印刷稿（标 kind='production'，
 * 页面/日志能看出源头不同，不至于把平面稿当成“抠图输入”去用）。
 */
export function sourcesOf(order) {
  const out = [];

  // ① 商品实拍图**优先**：有场景、商品主体突出、印花就印在商品上。
  //    抠图的模板是「保留商品主体、去掉背景」，输入本来就该是这种图。
  //    （以前这里优先 productionFiles，结果拉回来的是纯文字平面稿，抠图无从下手 —— 已按实测纠正）
  const goodsUrl = hiResUrl(order.productSkcPicture ?? order.productSkcPictureUrl);
  if (goodsUrl) {
    out.push({
      kind: 'goods-hires',
      url: goodsUrl,
      objectKey: `hires:${order.productSkcPicture ?? order.productSkcPictureUrl}`,
      title: order.productName,
      orderId: order.id,
      orderNo: originalSnOf(order),
      skuId: order.items?.[0]?.productSkuId,
      spec: order.items?.[0]?.platformSpecText,
      shopName: order.shopName ?? null,
      platformName: order.platformName ?? null,
      skcId: order.productSkcId ?? null,
      quantity: order.purchaseQuantity ?? null,
    });
  }

  // ② 印刷稿 productionFiles = 已经做好的满版平面稿（本身就是抠图的产物，不是输入）。
  //    商品图缺失时才退回它，至少还有张能看的；kind 标清楚，页面/日志能分辨来源。
  if (!out.length) {
    for (const it of order.items ?? []) {
      for (const pf of it.productionFiles ?? []) {
        if (pf?.objectKey) {
          out.push({
            kind: 'production',
            sceneCode: 'ORDER_PRODUCTION_IMAGE',
            objectKey: pf.objectKey,
            title: order.productName,
            orderId: order.id,
            orderNo: originalSnOf(order),
            skuId: it.productSkuId,
            spec: it.platformSpecText,
            originalFileName: pf.originalFileName,
            pictureNo: pf.pictureNo,
            shopName: order.shopName ?? null,
            platformName: order.platformName ?? null,
            skcId: order.productSkcId ?? null,
            quantity: order.purchaseQuantity ?? null,
          });
        }
      }
    }
  }
  return out;
}

/**
 * 把订单的图源按 **SKC** 分组成「一个商品一张图」。
 *
 * 为什么按 SKC 而不是 objectKey：
 *   · SKC 唯一标识一个商品；SKU 才是按规格分的（一个 SKC 下多个 SKU）。
 *   · 实测同一个 SKC 的图会被重复上传成**不同 objectKey**（Temu 的 CDN 按上传日期分目录，
 *     路径不同但 pictureNo / 字节完全相同），只按 objectKey 去重 = 同一张图抠两遍、白花额度。
 *
 * ⚠ SKC 只有**订单级**字段（productSkcId），item 级没有。一个订单含多个不同 SKC 时，
 *   订单级 SKC 就代表不了每张图 → 那种订单回退按 objectKey 去重，避免把不同商品错合成一张。
 *
 * @returns {Map<string, object>} key = `skc:<SKC>` 或 `obj:<objectKey>`；value 带合并后的 orders /
 *   dupObjectKeys（被合并掉的重复上传）、skcId
 */
export function groupSourcesBySkc(orders = []) {
  // 订单含**多个 item** 时，订单级 productSkcId 代表不了每一张图（可能一单多品），
  // 此时按 objectKey 去重，避免把不同商品的图错合成一张。
  // 注：SKC 只有订单级字段，item 级没有，所以无法按 item 逐一比对，只能这样保守判断。
  const isMultiItemOrder = (o) => {
    const n = (o.items ?? []).length;
    const files = (o.items ?? []).reduce((a, it) => a + (it?.productionFiles?.length ?? 0), 0);
    return n > 1 || files > 1;
  };
  const byKey = new Map();
  for (const o of orders) {
    const orderSkcUnreliable = isMultiItemOrder(o);
    for (const s of sourcesOf(o)) {
      const skc = orderSkcUnreliable ? null : s.skcId;
      const k = skc != null ? `skc:${skc}` : `obj:${s.objectKey}`;
      if (!byKey.has(k)) byKey.set(k, { ...s, orders: [] });
      const bucket = byKey.get(k);
      // title（商品名）必须一起存：品类识别原先只匹配 spec（纯尺寸如「40cmX60cm」），
      // 而品类词在**商品名**里（「长方形法兰绒地垫…」）—— 不带 title 就永远未分类。
      bucket.orders.push({ orderId: s.orderId, orderNo: s.orderNo, skuId: s.skuId, spec: s.spec, title: s.title, quantity: null });
      // 同一 SKC 下保留第一个可下载的 objectKey；后面重复上传的记下来不另存
      if (skc != null && bucket.objectKey !== s.objectKey) {
        bucket.dupObjectKeys = [...(bucket.dupObjectKeys ?? []), s.objectKey];
      }
    }
  }
  return byKey;
}

/**
 * 一个 SKC 在「收件目录 / 产物目录」里已经有什么。
 *
 * 命名约定（本模块自己定的，别处不要另起一套）：
 *   · 输入   `<SKC ID><ext>`   —— ext 取自实际 URL，同 SKC 多次拉取可能不同
 *   · 产物   `<SKC ID>.png`    —— 抠图产物，主干 = 输入主干
 * 所以「抠过没」要去**产物目录**看，「拉过没」看收件目录有没有同主干的输入。
 *
 * ⚠ 两个目录必须分开传：拉取写的是收件目录，产物在另一个目录。只传一个目录
 *   会让「已抠过」永远判不出来（实测踩过：in/ 里当然没有 out/ 的产物）。
 *
 * ⚠ 旧命名兼容：老数据输入/产物叫 `SKC<id>.<ext>`（带前缀）。两种都认 ——
 *   否则一改命名，老的全部被当成「没拉过」重拉一遍、老产物也不再被复用。
 *
 * @param {string} inDir 收件目录（待抠的输入）
 * @param {string|null} [productDir=inDir] 产物目录；不传就认为同一个
 * @param {string|number} skcId
 * @returns {{input:string|null, product:string|null}}
 */
export function skcFilesIn(inDir, productDir, skcId) {
  const id = String(skcId ?? '').trim();
  if (!id) return { input: null, product: null };
  const list = (d) => {
    try {
      const abs = path.resolve(d);
      return fs.existsSync(abs) ? fs.readdirSync(abs) : [];
    } catch {
      return [];
    }
  };
  const inFiles = list(inDir);
  const productFiles = list(productDir ?? inDir);
  // 产物：<id>.jpg / <id>.png（JPG 优先），兼容旧命名 SKC<id>.*。
  // ⚠ 收件目录与产物目录是同一个时（productDir 不传），只认 .png 为产物 —— 拉下来的原图本身多是 <id>.jpg，
  //   同目录下认 .jpg 会把「只拉了原图」误判成「已抠过」。JPG 产物只在产物目录分开时才认（实际调用都分开传）。
  const sameDir = path.resolve(inDir) === path.resolve(productDir ?? inDir);
  const productNames = sameDir ? productFiles.filter((f) => f.toLowerCase().endsWith('.png')) : productFiles;
  const found = outputNameIn(productNames, id) ?? outputNameIn(productNames, `SKC${id}`);
  // 新命名是裸 ID，旧命名带 SKC 前缀；输入只要主干对得上就算「拉过」（同目录时 .png 产物不算输入）
  const notInput = new Set([`${id}.png`, `skc${id}.png`]);
  const stems = [`${id}.`, `SKC${id}.`];
  const isInput = (f) => stems.some((p) => f.startsWith(p)) && !notInput.has(f.toLowerCase());
  return {
    input: inFiles.find(isInput) ?? null,
    // 产物也算一种「输入已在」：有产物必然有过输入，别把两种情况报混。
    // 返回统一成新命名 `<id>.<ext>`（旧命名 SKC<id>.png 也报 <id>.png，与原契约一致）
    product: found ? `${id}${path.extname(found).toLowerCase()}` : null,
  };
}

/**
 * 拉取指定状态的订单并下载图片。
 *
 * @param {object} opts
 * @param {number} [opts.orderStatus=PENDING_STATUS] 备货状态，默认「待整理」
 * @param {string} [opts.outDir=LAST_PULL_DIR]
 * @param {number} [opts.maxOrders=200] 上限，防止状态传错时无声拉爆
 * @param {boolean} [opts.download=true] 只列清单不下图时设 false
 * @param {boolean} [opts.skipExisting=true] **跨次**跳过：已有产物的 SKC 不再下一遍
 * @param {string|null} [opts.productDir] 产物目录（判「这个 SKC 抠过没」用；不传 = 就当和 outDir 同一个）
 * @param {(msg:string)=>void} [opts.onProgress]
 */
export async function pullOrders({
  orderStatus = PENDING_STATUS,
  outDir = LAST_PULL_DIR,
  maxOrders = 200,
  download: doDownload = true,
  skipExisting = true,
  productDir = null,
  onProgress = () => {},
} = {}) {
  const dir = ensureDir(outDir);
  const label = ORDER_STATUS.find((s) => s.orderStatus === orderStatus)?.label ?? `orderStatus=${orderStatus}`;

  // ── 1) 分页拉订单 ─────────────────────────────
  const orders = [];
  let pageNo = 1;
  let totalCount = null;
  const pageSize = 50;
  while (orders.length < maxOrders) {
    const p = await fetchOrderPage({ orderStatus, pageNo, pageSize });
    if (totalCount === null) totalCount = p.totalCount;
    if (!p.list.length) break;
    orders.push(...p.list);
    onProgress(`拉订单：第 ${pageNo} 页，累计 ${orders.length}/${totalCount ?? '?'}`);
    if (orders.length >= (totalCount ?? 0) || p.list.length < pageSize) break;
    pageNo += 1;
    if (pageNo > 100) break;
  }
  const capped = orders.slice(0, maxOrders);

  // ── 2) 收集图源并按 SKC 去重（实现见 groupSourcesBySkc，导出以便单测）─────
  const byKey = groupSourcesBySkc(capped);
  onProgress(`${capped.length} 条订单 → ${byKey.size} 张不同的图（去重后）`);

  // ── 2b) 跨次跳过：这个 SKC 以前拉过/抠过吗 ─────────────────
  // 单次去重只挡「同一轮里重复上传」，挡不住「上一轮拉过的这轮再拉一遍」。
  // 印刷生产图按 SKC 一商品一值、同 SKC 的字节完全相同，所以重拉纯属浪费，
  // 更糟的是它会把已抠好的产物对应的输入重新写一遍、让人重抠。
  //   · 已有产物 → reused（同 SKC 复用那张图，后续订单直接用）
  //   · 只有输入 → present（输入还在，等抠；不重下）
  // 没有 SKC 的（订单级 SKC 不可靠、回退 objectKey 那群）不敢跳 —— 没有稳定名字可判。
  const skipped = { reused: 0, present: 0 };
  if (skipExisting) {
    for (const [groupKey, s] of byKey) {
      if (s.skcId == null) continue;
      const have = skcFilesIn(dir, productDir ?? dir, s.skcId);
      if (have.product) { s.skip = 'reused'; skipped.reused += 1; }
      else if (have.input) { s.skip = 'present'; skipped.present += 1; }
    }
    if (skipped.reused || skipped.present) {
      onProgress(`跳过 ${skipped.reused} 个已有产物 + ${skipped.present} 个已有输入（SKC 跨次去重）`);
    }
  }

  // ── 3) 换 URL + 下载 ──────────────────────────
  const images = [];
  let i = 0;
  for (const [groupKey, s] of byKey) {
    i += 1;
    // 扩展名必须来自**实际 URL**，不是 originalFileName（商品图那条路径没有它）。
    // 否则 hiResUrl 的 .jpg 会被命名成 .png，文件头与扩展名不符，上传/识别会出问题。
    const urlPath = (() => { try { return new URL(s.url ?? '').pathname; } catch { return ''; } })();
    const ext = path.extname(urlPath) || path.extname(s.originalFileName || '') || path.extname(String(s.objectKey).replace(/^hires:/, '')) || '.png';
    // 文件**直接用 SKC 的 ID 命名**（不带 "SKC" 前缀、不带序号）。
    // 为什么用裸 ID：使用者的最终流程是「去 out/ 文件夹找图 → 上传淘金出海 → 点推送」，
    // 他是按 SKC ID 找图的，文件名多一层前缀只是多一层噪音。
    // 为什么不带序号：SKC 一商品一值，序号会让同一 SKC 在两次拉取里叫 001_xxx / 005_xxx，
    // 产物对应不上，抠图就失去幂等性（每次都当新图重抠 → 反而烧额度）。
    //
    // ⚠ 兼容旧命名：老数据是 `SKC<id>.<ext>`，skcFilesIn 两种都认，所以不清数据、不重抠。
    const skc = s.skcId;
    const file = skc != null
      ? `${safeFilePart(skc, 20)}${ext}`
      : `${String(i).padStart(3, '00')}_${safeFilePart(s.title)}${ext}`;   // 没 SKC 才退回序号+标题
    const dst = path.join(dir, file);
    const rec = {
      file,
      kind: s.kind,
      // 这一条图属于哪个 SKC（去重与命名的依据），以及被合并掉的重复上传
      skcId: s.skcId ?? null,
      dupObjectKeys: s.dupObjectKeys ?? [],
      sceneCode: s.sceneCode ?? null,
      objectKey: s.objectKey,
      url: null,
      bytes: null,
      width: null,
      height: null,
      // 跨次跳过的结果：reused = 已有产物（同 SKC 复用）/ present = 已有输入等抠
      skip: s.skip ?? null,
      status: s.skip ? s.skip : 'pending',
      error: null,
      orders: s.orders,
      originalFileName: s.originalFileName ?? null,
      pictureNo: s.pictureNo ?? null,
    };
    if (s.skip) {
      // 不下一遍图，也不去换 URL —— 目的就是不打第三方接口、不覆盖盘上已有的东西
      onProgress(`跳过 ${i}/${byKey.size}：${file}（${s.skip === 'reused' ? '已有产物，同 SKC 复用' : '已有输入，等抠'}）`);
      images.push(rec);
      continue;
    }
    try {
      let url = s.url;
      if (!url) url = await viewUrl(s.sceneCode, objectKey);
      if (!url) throw new Error('换不到可访问 URL');
      rec.url = url;
      if (doDownload) {
        rec.bytes = await download(url, dst);
        const { readImageInfo } = await import('./pod-image/imageinfo.mjs');
        const info = readImageInfo(dst);
        rec.width = info.width;
        rec.height = info.height;
        rec.format = info.format;
        rec.status = 'ok';
      } else {
        rec.status = 'skipped';
      }
      onProgress(`下图 ${i}/${byKey.size}：${file}${rec.width ? ` ${rec.width}×${rec.height}` : ''}`);
    } catch (e) {
      rec.status = 'failed';
      rec.error = e.message;
      onProgress(`下图失败 ${i}/${byKey.size}：${file} — ${e.message}`);
    }
    images.push(rec);
  }

  // ── 4) 落盘对照关系 ───────────────────────────
  const ordersJson = capped.map(pickOrder);
  // 订单 → 本地图片文件名反填：以前 orders.json 里只有远程 picture URL，
  // 看不出这张单对应收件目录里哪个文件（现成的图就在盘上，却还得靠猜）。
  // 一张图可能被多单共用，所以 imageFiles 是数组。
  const filesOfOrder = new Map();   // orderNo → Set(file)
  for (const im of images) {
    for (const o of im.orders ?? []) {
      const k = o.orderNo ?? o.orderId;
      if (k == null) continue;
      if (!filesOfOrder.has(k)) filesOfOrder.set(k, new Set());
      filesOfOrder.get(k).add(im.file);
    }
  }
  for (const o of ordersJson) {
    const set = filesOfOrder.get(o.orderNo);
    o.imageFiles = set ? [...set] : [];
  }
  fs.writeFileSync(path.join(dir, 'orders.json'), JSON.stringify(ordersJson, null, 2));
  const index = {
    pulledAt: new Date().toISOString(),
    orderStatus,
    statusLabel: label,
    orderCount: capped.length,
    reportedTotal: totalCount,
    cappedAt: maxOrders,
    imageCount: images.length,
    downloaded: images.filter((x) => x.status === 'ok').length,
    failed: images.filter((x) => x.status === 'failed').length,
    // 跨次跳过分开计数：它们既不是「成功下载」也不是「失败」，混在一起会让人以为拉取不完整
    reused: images.filter((x) => x.skip === 'reused').length,
    present: images.filter((x) => x.skip === 'present').length,
    images,
  };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));

  // 拉完顺手登记 SKC 台账：只记地垫（非地垫由 matHintOf 过滤掉），
  // 失败不影响拉取本身 —— 台账是辅助视图，不能让主链路因它断掉。
  try {
    const { registerPull } = await import('./skc-ledger.mjs');
    const reg = registerPull({ orders: ordersJson, images, dir });
    console.log(`[skc-ledger] 登记完成：SKC ${reg.skcTotal}，图片 ${reg.assets}，SKU 关联 ${reg.bindings}，跳过非地垫 ${reg.skippedNonMat}`);
  } catch (e) {
    console.warn('[skc-ledger] 登记失败（不影响拉取）：' + (e?.message ?? e));
  }

  onProgress(`完成：订单 ${index.orderCount} 条，图 ${index.imageCount} 张（成功 ${index.downloaded}）→ ${dir}`);
  return { dir, index, orders: ordersJson };
}

/** 读最近一次拉取的结果（工作台/下游用） */
export function readLastPull(outDir = LAST_PULL_DIR) {
  const dir = path.resolve(outDir);
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 抠图提示词骨架 —— 跟使用者手工在用的那段同构（透视校正 / 满版 / 不新增 / 尺寸），
 * 但**意图从「生成一张图」改成「把印在货上的图案抠出来」**（他要的是抠图，不是重新出图）。
 *
 * 与 POD 那边同一个道理：**只让 Codex 写「图案描述」那一段**，
 * 骨架（哪些必须保留、哪些必须去掉）由模板逐字保证 —— 否则每次措辞都会漂。
 * 骨架可以改（存到 prompts/_template.txt），改完对新图生效，不重跑已生成的。
 */
export const CUTOUT_TEMPLATE = '抠图：请以我提供的图片为唯一视觉参考，把{{SUBJECT}}表面印制的图案完整抠出来，只保留图案本身，去掉商品实物、背景、拍摄环境、透视角度、光影与阴影；把因拍摄或织物褶皱而变形、斜置的图案校正为正视、平整、可直接用于印刷的单张平面图；按图案本身的宽高比例保留构图，不按整张照片的比例裁切，不拉伸变形，不裁掉图案边缘或任何主体细节。完整保留图案主题：{{DETAIL}}忠实保留原图的配色与明暗层次，不新增物体、文字、标志或装饰，不改写文字，不改变各元素的布局。最终只输出一张完整的印刷图案平面图，不出现{{SUBJECT}}实物、房间、拍摄环境、产品模型、展示场景、手、边框、留白、阴影、水印或多视图；图案从画布一边完整铺到另一边，四周满幅、无空白边、无额外边框，确保重要图案不被裁切，并呈现清晰、干净、适合印刷的高分辨率成品。';

/** 模板文件（可改）：data/taojin/prompts/_template.txt */
export const CUTOUT_TEMPLATE_FILE = `${PULL_ROOT}/prompts/_template.txt`;

function readTemplate() {
  try {
    const t = fs.readFileSync(path.resolve(CUTOUT_TEMPLATE_FILE), 'utf8').trim();
    if (t) return t;
  } catch { /* 没就就用默认 */ }
  return CUTOUT_TEMPLATE;
}

/**
 * 给拉回来的图逐张生成抠图提示词（调 Codex 看图，约 60s/张，走已有订阅）。
 * 写到 `<dir>/prompts/<图名>.txt`，已存在则跳过（不重复花时间）。
 *
 * @param {object} opts
 * @param {string} [opts.outDir=LAST_PULL_DIR]
 * @param {number} [opts.limit] 只跑前 N 张（先验几张看效果）
 * @param {boolean} [opts.force] 重跑已有的
 */
export async function genCutoutPrompts({ outDir = LAST_PULL_DIR, limit, force = false, onProgress = () => {} } = {}) {
  const dir = ensureDir(outDir);
  const promptDir = path.join(dir, 'prompts');
  fs.mkdirSync(promptDir, { recursive: true });
  const index = readLastPull(outDir);
  if (!index) throw new Error(`${outDir} 里没有 index.json —— 先拉一次订单`);

  const template = readTemplate();
  const { askCodex, buildPrompt } = await import('./pod-image/prompt.mjs');
  const { readImageInfo, ratioOf } = await import('./pod-image/imageinfo.mjs');

  const todo = index.images.filter((x) => x.status === 'ok').slice(0, limit ?? undefined);
  const done = [];
  let i = 0;
  for (const im of todo) {
    i += 1;
    const src = path.join(dir, im.file);
    const dst = path.join(promptDir, `${im.file}.txt`);
    if (!force && fs.existsSync(dst)) {
      done.push({ file: im.file, prompt: fs.readFileSync(dst, 'utf8'), from: 'cache' });
      onProgress(`提示词 ${i}/${todo.length}：${im.file} — 已有，跳过`);
      continue;
    }
    try {
      onProgress(`提示词 ${i}/${todo.length}：${im.file} — Codex 看图…（约 60s）`);
      const detail = await askCodex({ imagePath: src });
      const info = readImageInfo(src);
      const subject = im.orders?.[0]?.spec ? `商品图案` : '商品图案';
      const prompt = buildPrompt({
        template,
        subject,
        // 比例按**图本身**算（生产图就是拿来印的，它的比例就是该印的比例）
        ratio: ratioOf(info.width, info.height) ?? '3:2',
        detail,
      });
      fs.writeFileSync(dst, prompt);
      done.push({ file: im.file, prompt, from: 'codex', width: info.width, height: info.height, ratio: ratioOf(info.width, info.height) });
      onProgress(`提示词 ${i}/${todo.length}：${im.file} — 完成（${prompt.length} 字）`);
    } catch (e) {
      done.push({ file: im.file, error: e.message });
      onProgress(`提示词 ${i}/${todo.length}：${im.file} — ❌ ${e.message}`);
    }
  }

  index.prompts = done;
  index.promptedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));
  return { dir, promptDir, results: done, template };
}
