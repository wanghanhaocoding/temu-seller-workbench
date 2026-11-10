/**
 * 采集商品「轮播图」编辑 —— 批量编辑弹窗 → 轮播图页签的服务端。
 *
 * 为什么单独一个模块：这条链跟本仓别处都不一样。
 *   · 它改的**不是行级列**（那些走 `EDITABLE_GOODS_FIELDS` 白名单 + `updateGoodsFields`），
 *     而是 `detail_json.carousel.bannerList` —— 采集链路写进去的产物。
 *   · 它要落**用户自己电脑里的图**，并把它们以「本机 URL」存进 bannerList。发布时
 *     `server/temu-material.mjs` 会先 `downloadToTemp(url)` 把图下到临时文件再传平台素材，
 *     所以 `127.0.0.1` 的 URL 走得通（**但那条路必须带 X-API-Token**，见 temu-material.mjs
 *     里 loopback 补头那段 —— 不补就是 401，而且发布链会把失败当「保持原样」，
 *     最后带着 127.0.0.1 的 URL 去发布）。
 *
 * 三条硬规矩：
 *   1) **留底**：第一次人工编辑时把原 bannerList 存进 `carousel.collectedBannerList`，
 *      之后不再覆盖。人工编辑是覆盖性动作，没有留底就再也回不到「采集原样」。
 *   2) **只动 carousel**：只改 `bannerList` 与本模块自述的 `editedAt` / `editedBy` /
 *      `collectedBannerList` 三个键；envelope 其余键（`_meta` / `identity` / `pricing` /
 *      `provenance` …）一字不动。
 *   3) **上限 10 张**：来源是竞品采集助手的轮播图面板显示 `8/10`（同一平台的限额）。
 *      另外至少留 1 张 —— 第一张会被 `publish-template-merge.mjs` 当作平台主图
 *      （`payload.materialImgUrl = carouselImageUrls[0]`），清空等于把主图交还给模板。
 *
 * 图片存储口径复用 POD 参考图那一套（`safeName` 禁 `..` 与路径分隔 + 扩展名白名单 +
 * 字节上限 + `ensureDir`），但**文件名由服务端生成**（`car-<时间>-<随机>`），
 * 避免同名覆盖、也不让客户端决定落盘名。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getGoodsDetail, getGoodsRowById, updateGoodsDetail } from './db.mjs';

/** 轮播图张数上限（竞品 UI 的 8/10；超限由平台侧拒，这里先卡住并给可操作提示） */
export const CAROUSEL_MAX = 10;
/** 单张图片字节上限：条图一般几百 KB，给自己的图留足余量即可 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** 允许的扩展名 → Content-Type（图片条目本身不需要 bmp/gif：平台素材侧只认这几种） */
const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const IMAGE_EXTS = Object.keys(MIME);

/* ── 错误（带 code，由 api-server 的兜底映射成 4xx；口径同 account-db）───────── */

/** 商品不在采集库 / 没有详情（路由映射 404） */
function notFound(msg) {
  const e = new Error(msg);
  e.code = 'CAROUSEL_NOT_FOUND';
  return e;
}

/** 入参不合法（路由映射 400） */
function invalid(msg) {
  const e = new Error(msg);
  e.code = 'CAROUSEL_INVALID';
  return e;
}

/** 图片过大（路由映射 413） */
function tooLarge(msg) {
  const e = new Error(msg);
  e.code = 'IMAGE_TOO_LARGE';
  return e;
}

/* ── 图片落盘 / 读取 ────────────────────────────────────────────────────── */

function imagesDir() {
  return path.join(process.cwd(), 'data', 'collect-images');
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 只准纯文件名：挡 `..`、路径分隔、目录穿越（与 sensenova-image.safeName 同口径） */
function safeName(name) {
  const s = String(name ?? '').trim();
  if (!s || s !== path.basename(s) || s.includes('..') || /[\\/]/.test(s)) {
    throw invalid(`非法图片文件名：${name}`);
  }
  return s;
}

/**
 * 存一张轮播图；**文件名由服务端生成**（客户端只提供扩展名线索）。
 * @param {string} originalName 客户端原始文件名（只用来取扩展名）
 * @param {Buffer} buffer
 * @returns {{name:string, bytes:number, mime:string}}
 */
export function saveCarouselImage(originalName, buffer) {
  const ext = path.extname(String(originalName ?? '')).toLowerCase();
  if (!MIME[ext]) {
    throw invalid(`图片格式不支持：${ext || '(无扩展名)'}（支持 ${IMAGE_EXTS.join(' / ')}）`);
  }
  if (!buffer?.length) throw invalid('图片内容为空');
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw tooLarge(`图片 ${(buffer.length / 1048576).toFixed(1)}MB 超过 ${MAX_IMAGE_BYTES / 1048576}MB 上限`);
  }
  const name = `car-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(ensureDir(imagesDir()), name), buffer);
  console.log('[write-manifest] 轮播图落盘 ' + name + ' (' + buffer.length + ' bytes) @ ' + imagesDir());
  return { name, bytes: buffer.length, mime: MIME[ext] };
}

/** 读一张轮播图（供 GET 路由流式下发） */
export function readCarouselImage(name) {
  const safe = safeName(name);
  const abs = path.join(imagesDir(), safe);
  if (!fs.existsSync(abs)) throw notFound('图片不存在：' + safe);
  const ext = path.extname(safe).toLowerCase();
  const content = fs.readFileSync(abs);
  return { content, mime: MIME[ext] ?? 'application/octet-stream', bytes: content.length };
}

/**
 * 本机图片的对外 URL。
 *
 * 端口由调用方传（api-server 的 PORT），本模块不重复定义一份 —— 两处各写一个 8787
 * 迟早会漂。用 127.0.0.1 而不是 localhost：发布链的 loopback 判定按 hostname 认这两个
 * 名字，写死 IP 少一层解析歧义。
 */
export function carouselImageUrl(name, port) {
  return `http://127.0.0.1:${port}/api/collect/carousel-image?name=${encodeURIComponent(safeName(name))}`;
}

/* ── 读 / 写轮播图 ──────────────────────────────────────────────────────── */

/** 从 detail envelope 里取轮播图数组（取不到就是空数组，不抛） */
function bannerOf(detail) {
  return Array.isArray(detail?.carousel?.bannerList) ? detail.carousel.bannerList : [];
}

/**
 * 读一条采集商品的轮播图（批量编辑面板的数据源）。
 *
 * 与只读的「查看」不同：这里额外回 `collectedCount`（留底里还剩几张原图）与
 * `editedAt`，面板据此显示「人工编辑过」。
 */
export function readCarousel(goodsId) {
  const id = String(goodsId ?? '').trim();
  if (!id) throw invalid('缺少 goodsId');
  const row = getGoodsRowById(id);
  if (!row) throw notFound('采集库没有该商品：' + id);
  const got = getGoodsDetail(id);
  if (!got) throw notFound('采集库没有该商品：' + id);
  if (got.detail == null) throw notFound('该商品未采集详情（detail_json 为空），没有轮播图可编辑：' + id);
  const carousel = got.detail.carousel ?? {};
  const bannerList = bannerOf(got.detail);
  return {
    goodsId: id,
    title: row.title ?? '',
    image: row.image ?? null,
    bannerList,
    collectedCount: Array.isArray(carousel.collectedBannerList) ? carousel.collectedBannerList.length : null,
    editedAt: carousel.editedAt ?? null,
    limit: CAROUSEL_MAX,
  };
}

/** 校验一条 bannerList 条目：只认 http(s) 的 url，其余字段原样保留（type 等平台侧还要用） */
function normalizeItem(raw, idx) {
  if (!raw || typeof raw !== 'object') throw invalid(`第 ${idx + 1} 张不是对象`);
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) throw invalid(`第 ${idx + 1} 张的 url 必须是 http(s) 地址：${raw.url ?? '(空)'}`);
  const out = { ...raw, url };
  if (out.type == null) out.type = 1;
  return out;
}

/**
 * 写回轮播图（整表覆盖：面板提交的就是「编辑后的完整顺序」）。
 * @param {string} goodsId
 * @param {unknown} rawList
 * @returns {ReturnType<typeof readCarousel>}
 */
export function writeCarousel(goodsId, rawList) {
  const id = String(goodsId ?? '').trim();
  if (!id) throw invalid('缺少 goodsId');
  if (!Array.isArray(rawList)) throw invalid('bannerList 必须是数组');
  if (rawList.length === 0) {
    throw invalid('轮播图不能为空：至少留 1 张（第一张会作为平台主图）');
  }
  if (rawList.length > CAROUSEL_MAX) {
    throw invalid(`轮播图最多 ${CAROUSEL_MAX} 张，当前 ${rawList.length} 张`);
  }
  const list = rawList.map(normalizeItem);
  const got = getGoodsDetail(id);
  if (!got) throw notFound('采集库没有该商品：' + id);
  if (got.detail == null) throw notFound('该商品未采集详情（detail_json 为空），没有轮播图可编辑：' + id);

  const envelope = got.detail;
  const original = bannerOf(envelope);
  const carousel = (envelope.carousel && typeof envelope.carousel === 'object') ? envelope.carousel : {};
  const firstEdit = !Array.isArray(carousel.collectedBannerList);

  envelope.carousel = carousel;
  carousel.bannerList = list;
  // 留底只在第一次写：之后无论如何都不覆盖（人工编辑的中间态不是「采集原样」）
  if (firstEdit) carousel.collectedBannerList = original;
  carousel.editedAt = new Date().toISOString();
  carousel.editedBy = 'manual';

  console.log('[write-manifest] UPDATE collected_goods.detail_json.carousel '
    + `goodsId=${id} bannerList=${original.length} -> ${list.length} 张`
    + ` 留底=${firstEdit ? '本次写入(' + original.length + ' 张)' : '已存在，未覆盖'}`);

  const r = updateGoodsDetail(id, envelope);
  if (r.updated !== 1) throw notFound('写回失败：采集库没有该商品或未更新任何行：' + id);
  // 回收：这次被删掉/被替换掉的本机图，如果不再被新列表或留底引用，就从盘上删掉 ——
  // 否则 data/collect-images 只增不减（落盘名带随机数，永不覆盖）。
  gcDroppedImages([...list, ...(carousel.collectedBannerList ?? [])], original);
  return readCarousel(id);
}

/**
 * 本机图的落盘名（外链返回 null）。
 * 注意：URL 里的 name 来自可写入的 bannerList，**不可信** —— 取出来必须再过 safeName
 * （与 carouselImageUrl() 的 encode 成对；不这样做就等于把路径穿越引进删除例程）。
 */
function localImageName(url) {
  const m = /\/api\/collect\/carousel-image\?name=([^&]+)/.exec(String(url ?? ''));
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null; // 花式百分号编码解不出来就跳过（宁可漏回收，不可错删）
  }
}

/**
 * 回收不再被引用的本机图。
 *
 * 保守策略：只要还出现在「新 bannerList」或「留底」里就不删 ——
 * 留底是给人回退用的，把它引用的图删了，回退就成了空壳。
 * 已知残余：上传成功但随后的写回失败时，那些图会留在盘上（单次 ≤ 10 张、≤ 100MB）；
 * 不做全库扫描（要解析 2.4 万行 detail_json），代价不值 —— 已在文档里写明。
 */
function gcDroppedImages(keepLists, droppedList) {
  const keep = new Set(keepLists.flat().map((b) => localImageName(b?.url)).filter(Boolean));
  const dropped = [...new Set(droppedList.map((b) => localImageName(b?.url)).filter(Boolean))];
  for (const n of dropped) {
    if (keep.has(n)) continue;
    let safe;
    try {
      safe = safeName(n); // 越界名直接跳过（绝不拼进 unlink 路径）
    } catch {
      continue;
    }
    try {
      fs.unlinkSync(path.join(imagesDir(), safe));
      console.log('[write-manifest] 轮播图回收（已不被引用） ' + safe);
    } catch {
      /* 文件已不在就算了 */
    }
  }
}
