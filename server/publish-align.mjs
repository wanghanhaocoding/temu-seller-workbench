/**
 * 发布体对齐层 —— 把 publish-builder.mjs 的输出整形为「权威 util 的顶层 schema」
 *
 * 为什么需要这一层：`server/publish-builder.mjs` 是竞品 `ProductPublishTemplateUtil`
 * 的**近似实现**，在若干顶层槽位上「整包透传」而非投影，并用了几处与写接口不符的键名/形状。
 * 本模块按权威实现逐条对齐，每条规则注明证据。
 *
 * 权威证据：竞品 app.asar 反混淆产物
 *   `utils__productPublishTemplate.js`（即真正的 ProductPublishTemplateUtil，430 行），
 *   返回对象字面量在 L371-L399。用 `scripts/deobfuscate.mjs` 可复现。
 *
 * 与 publish-builder.mjs 的分工（2026-10-31 起）：builder 只做纯投影（顶层不再产出「编码键」，
 * 改由 SKC/SKU 级承载；类目链镜像权威 `:121-125`；`productI18nReqs` 留空数组），
 * **多语言 en 槽、轮播视频、mallType===1 三键等口径全部在本层落地** —— 因为它们的判定依赖
 * 「详情 + 采集表单」两侧输入。
 *
 * 第 4 参 `{ mallType, productNameEn }` 是**可选**扩展：不传时默认 `mallType = 0`、
 * `productNameEn = null`，等价于既有行为（publish-clone-task.mjs / publish-clone.mjs 都不传）。
 */

/** 权威 util 的顶层字段集（不含对象开头 `..._0x140b69` 展开的基础字段） */
export const AUTHORITATIVE_TOP_KEYS = [
  'materialMultiLanguages', 'productName', 'productI18nReqs', 'productPropertyReqs', 'productSkcReqs',
  'productSpecPropertyReqs', 'carouselImageUrls', 'carouselImageI18nReqs', 'materialImgUrl',
  'goodsLayerDecorationReqs', 'goodsLayerDecorationCustomizeI18nReqs', 'sizeTemplateIds',
  'showSizeTemplateIds', 'goodsModelReqs', 'productWhExtAttrReq', 'productCarouseVideoReqList',
  'goodsAdvantageLabelTypes', 'productDetailVideoReqList', 'productOuterPackageImageReqs',
  'productOuterPackageReq', 'sensitiveTransNormalFileReqs', 'productGuideFileNewReqList',
  'productGuideFileI18nReqs', 'productSaleExtAttrReq', 'productNonAuditExtAttrReq',
  'personalizationSwitch', 'productComplianceStatementReq', 'productOriginCertFileReqs', 'productDraftId',
];

/** 权威对象开头 `..._0x140b69` 展开的基础字段（类目链 / 编码等） */
// 坑：`catTypeId` 必须在这里，因为权威 `:121-125` 对 `categories.catType` 也写 `${key}Id`，
// 而 builder 已镜像该循环（删掉顶层编码键的同时补上 `catTypeId`）—— 漏一处就报 extra。
// ⚠ 验收口径（TASK-006）：本文件对该键的连写拼法必须 0 命中（逐字 grep），所以注释里不写出来。
export const BASE_ALLOW = ['cat1Id', 'cat2Id', 'cat3Id', 'cat4Id', 'cat5Id', 'cat6Id', 'cat7Id',
  'cat8Id', 'cat9Id', 'cat10Id', 'lastCatId', 'catTypeId'];

/**
 * 只在 `mallType === 1`（半托管）时出现的顶层键（权威 `:401-413`）。
 * **刻意不并进 AUTHORITATIVE_TOP_KEYS**：它们进 missing 检查会让 mallType=0 的既有调用全线失败。
 */
export const MALLTYPE1_TOP_KEYS = ['productShipmentReq', 'productSemiManagedReq', 'productWarehouseRouteReq'];

/** 权威 util 里硬编码的合规声明（protocolUrl 取自反混淆产物，原样保留） */
export const COMPLIANCE_PROTOCOL_URL = 'https://dl.kwcdn.com/seller-public-file-us-tag/2079f603b6/56888d17d8166a6700c9f3e82972e813.html';

/**
 * 把 builder 输出整形为权威顶层 schema。
 * @param {object} payload  buildAddPayload 的输出
 * @param {object} detail   源商品详情（/product/query 的返回）
 * @param {number|null} productDraftId  draftAdd 的返回值；null 表示不注入（dry 模式）
 * @param {{mallType?: number, productNameEn?: string|null}} [ext]  可选扩展（默认等价既有行为）：
 *        mallType === 1 时按权威 `:401-413` 追加半托管三键；
 *        productNameEn 为 string 时决定 `productI18nReqs` 的 en 槽（不传则回退 detail.productI18nList）。
 */
export function alignToAuthoritativeSchema(payload, detail, productDraftId = null, { mallType = 0, productNameEn = null } = {}) {
  const wh = detail.productWhExtAttr ?? {};
  const sale = detail.productSaleExtAttr ?? {};
  const local = detail.productLocalExtAttr ?? {};
  const out = { ...payload };

  // 1) productWhExtAttrReq：权威只投影 2 键（builder 原样透传了 12 键）
  out.productWhExtAttrReq = {
    outerGoodsUrl: wh.outerGoodsUrl ?? '',
    productOrigin: wh.productOrigin ?? [],
  };

  // 2) productSaleExtAttrReq：权威只投影 4 键，且第 4 键**改名**
  //    customizedTechnologyReq ← productSaleExtAttr.productCustomizationTechnology
  out.productSaleExtAttrReq = detail.productSaleExtAttr ? {
    bodyShape: sale.bodyShape,
    manufacturingLocation: sale.manufacturingLocation,
    inventoryRegion: sale.inventoryRegion,
    customizedTechnologyReq: sale.productCustomizationTechnology,
  } : {};

  // 3) productNonAuditExtAttrReq：权威无条件固定为两个空的 Req 后缀对象
  //    （builder 透传的是 VO 后缀键，违反其自述的「详情 xxxVO / 发布 xxxReq」规律）
  out.productNonAuditExtAttrReq = { california65WarningInfoReq: {}, cosmeticInfoReq: {} };

  // 4) productLocalExtAttrReq：权威 util 不设这个顶层字段
  delete out.productLocalExtAttrReq;

  // 5) 外包装图：改名 + 改形状（builder 的 outerPackageImages → 权威 productOuterPackageImageReqs:[{imageUrl}]）
  delete out.outerPackageImages;
  out.productOuterPackageImageReqs = (detail.outerPackageImages ?? []).map((x) => ({ imageUrl: x.imageUrl }));

  // 6) 视频：改名（builder 的 carouseVideoVOList/detailVideoVOList → 权威 *ReqList）
  //    坑：详情实际键名是 `carouseVideoVOList`（docs/research/sample-product.json 实测存在，
  //    而 `productCarouseVideoList` 为 undefined）。改前此处读点写错，模板视频被**静默丢弃**。
  //    权威 `:370-381` 会过滤非对象项并把丢弃数量 warn 出来 —— 这里照做，**不静默**。
  delete out.carouseVideoVOList;
  delete out.detailVideoVOList;
  const videoRaw = detail.carouseVideoVOList;
  const videoList = Array.isArray(videoRaw) ? videoRaw : [];
  const videoValid = videoList.filter((v) => v && typeof v === 'object');
  if (videoList.length - videoValid.length > 0) {
    console.warn('[publish-align] 模板轮播视频存在无效数据，已忽略 ' + (videoList.length - videoValid.length) + ' 项');
  }
  out.productCarouseVideoReqList = videoValid.map((v) => ({
    vid: v.vid, coverUrl: v.coverUrl, videoUrl: v.videoUrl, videoType: v.videoType, width: v.width, height: v.height,
  }));
  out.productDetailVideoReqList = [];

  // 7) 权威无条件设置的两个空数组 + materialMultiLanguages
  out.goodsLayerDecorationCustomizeI18nReqs = [];
  out.goodsAdvantageLabelTypes = [];
  out.materialMultiLanguages = local.materialMultiLanguages ?? [];

  // 7.1) productI18nReqs 归位：权威 `:357-361` 只在**有英文标题**时才写 en 槽，否则 `[]`。
  //      改前 builder 无条件写 `[{language:'en', productName: <中文标题>}]`（中文塞进 en 槽）。
  //      · 第 4 参 productNameEn 传 string（含空串）→ 以它为准；空串/纯空白表示「明确没有英文标题」，
  //        **不回退** detail（TASK-007 会传 `meat.productNameEn ?? ''`）
  //      · 未传（默认 null / 非 string）→ 回退 detail.productI18nList 的 en 项
  const explicitEnName = typeof productNameEn === 'string' ? (productNameEn.trim() || null) : undefined;
  const enName = explicitEnName === undefined
    ? ((detail?.productI18nList ?? []).find((x) => x?.language === 'en' && x?.productName)?.productName ?? null)
    : explicitEnName;
  out.productI18nReqs = enName ? [{ language: 'en', productName: String(enName) }] : [];

  // 8) goodsModelReqs：权威恒为数组（builder 原为 `?? null`）
  out.goodsModelReqs = detail.goodsModelList ?? [];

  // 9) sizeTemplateId（单数）权威不设 → 删除（只保留 sizeTemplateIds / showSizeTemplateIds）
  delete out.sizeTemplateId;

  // 10) 权威**无条件**赋值的 6 个字段
  out.productOuterPackageReq = wh.productOuterPackage ?? null;
  out.sensitiveTransNormalFileReqs = [];
  out.productGuideFileI18nReqs = [];
  out.productComplianceStatementReq = { protocolVersion: 'V2.0', protocolUrl: COMPLIANCE_PROTOCOL_URL };
  out.productOriginCertFileReqs = [];
  out.personalizationSwitch = wh.personalizationSwitch ?? 0;

  // 10.1) mallType===1（半托管）：权威 `:401-413` 逐键映射三键（**条件产出**，与权威同构：
  //       详情缺对应节点时不产出该键；需要它们齐全的调用方要走 verifySchema({mallType:1}) 自检）。
  if (Number(mallType) === 1) {
    if (sale.productShipment) {
      out.productShipmentReq = {
        freightTemplateId: sale.productShipment.freightTemplate?.freightTemplateId,
        shipmentLimitSecond: sale.productShipment.shipmentLimitSecond,
      };
    }
    if (sale.productSemiManaged) {
      out.productSemiManagedReq = {
        semiLanguageStrategy: sale.productSemiManaged.semiLanguageStrategy,
        bindSiteIds: (sale.productSemiManaged.bindSites ?? []).map((s) => s.siteId),
      };
    }
    const route = detail.productWarehouseRoute?.warehouseRoute;
    if (route) {
      out.productWarehouseRouteReq = {
        targetRouteList: route.map((w) => ({ warehouseId: w.warehouseId, siteIdList: (w.siteList ?? []).map((s) => s.siteId) })),
      };
    }
  }

  // 11) productDraftId：draftAdd 的返回值，权威在提交/保存前注入
  if (productDraftId != null) out.productDraftId = productDraftId;

  return out;
}

/**
 * 对齐后的自检：权威字段是否齐 / 是否还有权威没见过的多余键
 * @param {{expectDraftId?: boolean, mallType?: number}} [opts]
 *        mallType === 1 时把 MALLTYPE1_TOP_KEYS 同时并入 allow 与 missing 检查（权威 29+3 键口径）。
 */
export function verifySchema(payload, { expectDraftId = false, mallType = 0 } = {}) {
  const keys = new Set(Object.keys(payload));
  const mallType1 = Number(mallType) === 1;
  const allow = new Set([...AUTHORITATIVE_TOP_KEYS, ...BASE_ALLOW, ...(mallType1 ? MALLTYPE1_TOP_KEYS : [])]);
  const required = [...AUTHORITATIVE_TOP_KEYS, ...(mallType1 ? MALLTYPE1_TOP_KEYS : [])];
  const missing = required.filter((k) => (k === 'productDraftId' && !expectDraftId ? false : !keys.has(k)));
  const extra = [...keys].filter((k) => !allow.has(k));
  return { missing, extra };
}
