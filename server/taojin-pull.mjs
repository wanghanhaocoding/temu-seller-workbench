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
 * · `productionFiles` = **已经做好的印刷稿**。实测拿回来的就是满版平面设计稿（1920×1280 PNG、
 *   无透视、无背景、无实物）—— 也就是说**它本身就是抠图的产物，不是输入**。
 *   订单一旦有了它就会离开「待整理」（实测状态 1/6/7/9 里 productionFileReady 全是 true，0 例外），
 *   所以对**已备好的订单抠图是白干**。
 * · 商品图（`productSkcPicture` / 选品站商品图）才真是**待整理的输入**：订单还没印刷稿时，
 *   要拿它抠出图案才能做出印刷稿。它默认只有 800×800，
 *   但用 hiResUrl() 能要到 **≥4000×4000** —— 这才是「清晰的图」。
 *
 * 所以：优先 productionFiles（对已备好的订单有意义）；没有就退回**高清商品图**（待整理的真实情况）。
 */
function sourcesOf(order) {
  const out = [];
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
        });
      }
    }
  }
  if (!out.length) {
    // 待整理的真实情况：还没有印刷稿，只能用商品图。**要高清版**（裸 URL 只有 800×800，印不了）
    const url = hiResUrl(order.productSkcPicture);
    if (url) {
      out.push({
        kind: 'goods-hires',
        url,
        objectKey: `hires:${order.productSkcPicture}`,
        title: order.productName,
        orderId: order.id,
        orderNo: originalSnOf(order),
        skuId: order.items?.[0]?.productSkuId,
        spec: order.items?.[0]?.platformSpecText,
      });
    }
  }
  return out;
}

/**
 * 拉取指定状态的订单并下载图片。
 *
 * @param {object} opts
 * @param {number} [opts.orderStatus=PENDING_STATUS] 备货状态，默认「待整理」
 * @param {string} [opts.outDir=LAST_PULL_DIR]
 * @param {number} [opts.maxOrders=200] 上限，防止状态传错时无声拉爆
 * @param {boolean} [opts.download=true] 只列清单不下图时设 false
 * @param {(msg:string)=>void} [opts.onProgress]
 */
export async function pullOrders({
  orderStatus = PENDING_STATUS,
  outDir = LAST_PULL_DIR,
  maxOrders = 200,
  download: doDownload = true,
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

  // ── 2) 收集图源并按 objectKey 去重 ─────────────
  const byKey = new Map();
  for (const o of capped) {
    for (const s of sourcesOf(o)) {
      const k = s.objectKey;
      if (!byKey.has(k)) byKey.set(k, { ...s, orders: [] });
      byKey.get(k).orders.push({ orderId: s.orderId, orderNo: s.orderNo, skuId: s.skuId, spec: s.spec, quantity: null });
    }
  }
  onProgress(`${capped.length} 条订单 → ${byKey.size} 张不同的图（去重后）`);

  // ── 3) 换 URL + 下载 ──────────────────────────
  const images = [];
  let i = 0;
  for (const [objectKey, s] of byKey) {
    i += 1;
    const ext = path.extname(s.originalFileName || s.objectKey) || '.png';
    const file = `${String(i).padStart(3, '0')}_${safeFilePart(s.title)}${ext}`;
    const dst = path.join(dir, file);
    const rec = {
      file,
      kind: s.kind,
      sceneCode: s.sceneCode ?? null,
      objectKey,
      url: null,
      bytes: null,
      width: null,
      height: null,
      status: 'pending',
      error: null,
      orders: s.orders,
      originalFileName: s.originalFileName ?? null,
      pictureNo: s.pictureNo ?? null,
    };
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
    images,
  };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));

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
