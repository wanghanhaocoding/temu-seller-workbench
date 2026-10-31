/**
 * 商品发布 payload 构造器（基于实测验证）
 *
 * 字段命名规律：
 *   详情接口返回 xxxVO / xxxList / xxxAttr
 *   发布接口要求 xxxReqs / xxxReq / xxxList
 *
 * 已通过服务端校验的项（按校验顺序）：
 *   ① cat1Id..cat10Id + catTypeId + lastCatId
 *   ② productWhExtAttrReq
 *   ③ productPropertyList
 *   ④ goodsLayerDecorationReqs[].contentList[].textModuleDetails
 *      { fontSize, fontColor, fontFamily, align, backgroundColor }
 *   ⑤ productSkcReqs[].productSkuReqs[].productSkuWhExtAttrReq
 */

/**
 * 构造可用于 product/add 的 payload
 * @param {object} source     商品详情（/product/query 的返回）
 * @param {object} overrides  覆盖字段
 */
export function buildAddPayload(source, overrides = {}) {
  const {
    productName = source.productName,
    carouselImageUrls = source.carouselImageUrls ?? [],
  } = overrides;

  // ① 类目链（镜像权威 `:121-125`：对 categories 的**每个** entry 写 `${key}Id`，
  //    只在值 truthy 时更新 lastCatId。`catType` 也会生成 `catTypeId`，
  //    故 publish-align 的 BASE_ALLOW 必须同步放行 `catTypeId` —— 两者成对，漏一处必红）
  const catChain = {};
  let lastCatId = 0;
  for (const [key, cat] of Object.entries(source.categories ?? {})) {
    const id = cat?.catId || 0;
    catChain[`${key}Id`] = id;
    if (id) lastCatId = id;
  }

  return {
    // ── 基础 ──────────────────────────────────────────
    // 坑：顶层**没有**编码键（权威 `:371-399` 的 29 键字面量里不存在；RP-05 不走回头路）。
    // 验收口径（TASK-006）：本文件对该键的连写拼法只允许下面 SKC/SKU 级那两处，注释里不写出来。
    productName,
    ...catChain,
    lastCatId,

    // ── 图片 ──────────────────────────────────────────
    carouselImageUrls,
    carouselImageI18nReqs: [],
    carouseVideoVOList: [],
    detailVideoVOList: [],
    materialImgUrl: source.materialImgUrl,
    outerPackageImages: source.outerPackageImages ?? [],

    // ── 属性 ──────────────────────────────────────────
    productPropertyReqs: normalizeProps(source.productPropertyList),
    productSpecPropertyReqs: source.productSpecPropertyVOS ?? [],

    // ── 详情页装饰（必须填颜色，否则报错）────────────
    goodsLayerDecorationReqs: (source.goodsLayerDecorationVOList ?? []).map((g) => ({
      floorId: g.floorId ?? null,
      key: g.key,
      lang: g.lang ?? 'zh',
      type: g.type,
      priority: g.priority ?? 0,
      contentList: (g.contentList ?? []).map((c) => ({
        imgUrl: c.imgUrl,
        height: c.height,
        width: c.width,
        text: c.text ?? null,
        textModuleDetails: {
          fontSize: 0,
          fontColor: '#000000',
          fontFamily: '',
          align: 0,
          backgroundColor: '#FFFFFF',
        },
      })),
    })),

    // ── SKC / SKU ─────────────────────────────────────
    productSkcReqs: (source.productSkcList ?? []).map((skc) => ({
      extCode: skc.extCode ?? '',
      productSkcSpecList: skc.productSkcSpecList ?? [],
      previewImgUrls: skc.previewImgUrls ?? [],
      colorImageUrl: skc.colorImageUrl ?? null,
      productSkcCarouselImageI18nVOList: [],
      productSkcWhExtAttr: skc.productSkcWhExtAttr ?? { isBasePlate: 0 },
      // 主销售规格：只保留 4 个字段
      // 主销售规格：从 SKU 规格里去重（parentSpecId 维度只保留一个）
      mainProductSkuSpecReqs: (() => {
        const seen = new Set();
        const out = [];
        for (const sku of skc.productSkuList ?? []) {
          for (const i of sku.productSkuSpecList ?? []) {
            if (!i.parentSpecId) continue;
            const key = String(i.parentSpecId);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ parentSpecId: i.parentSpecId, parentSpecName: i.parentSpecName, specId: i.specId, specName: i.specName });
          }
        }
        return out;
      })(),
      productSkuReqs: (skc.productSkuList ?? []).map((sku) => ({
        extCode: sku.extCode ?? '',
        thumbUrl: sku.thumbUrl,
        productSkuThumbUrlI18nVOList: [],
        productSkuSpecReqs: sku.productSkuSpecList ?? sku.productSkuSpecReqs ?? [],
        currencyType: sku.currencyType ?? 'CNY',
        supplierPrice: sku.supplierPrice,
        productSkuSuggestedPriceReq: {
          suggestedPrice: sku.productSkuSuggestedPrice?.suggestedPrice ?? sku.supplierPrice,
          suggestedPriceCurrencyType: sku.currencyType ?? 'CNY',
        },
        // ⭐ 关键：带 Req 后缀的仓储属性
        productSkuWhExtAttrReq: buildSkuWhExtAttr(sku.productSkuWhExtAttr ?? {}),
        productSkuSaleExtAttrReq: buildSkuSaleExtAttr(sku.productSkuSaleExtAttr ?? {}),
      })),
    })),

    // ── 扩展属性 ──────────────────────────────────────
    productWhExtAttrReq: source.productWhExtAttr ?? {},
    productLocalExtAttrReq: source.productLocalExtAttr ?? {},
    productSaleExtAttrReq: source.productSaleExtAttr ?? {},
    productNonAuditExtAttrReq: source.productNonAuditExtAttr ?? {},

    // ── 尺码 ──────────────────────────────────────────
    sizeTemplateId: source.sizeTemplateId,
    sizeTemplateIds: source.sizeTemplateIds ?? [],
    showSizeTemplateIds: source.showSizeTemplateIds ?? [],

    // ── 多语言 ────────────────────────────────────────
    // 权威口径：en 槽只在有 productNameEn 时才有值（权威 `:357-361`）；
    // 由 publish-align 依 detail.productI18nList / 采集表单 productNameEn 重算覆盖。
    productI18nReqs: [],

    // ── 其他 ──────────────────────────────────────────
    goodsModelReqs: source.goodsModelList ?? null,
    productGuideFileNewReqList: source.productGuideFileNewVOList ?? [],
  };
}

/** 属性转换：详情用 productPropertyList，提交用 productPropertyReqs */
function normalizeProps(list) {
  return (list ?? []).map((p) => ({
    templatePid: p.templatePid,
    pid: p.pid,
    refPid: p.refPid,
    propName: p.propName,
    vid: p.vid,
    propValue: p.propValue,
    valueUnit: p.valueUnit ?? "",
    valueExtendInfo: p.valueExtendInfo ?? "",
    numberInputValue: p.numberInputValue ?? "",
  }));
}

/** SKU 仓储属性：详情用 xxxVolume/xxxWeight，提交用 xxxReq */
function buildSkuWhExtAttr(attr) {
  const out = {
    productSkuVolumeReq: normalizeVolume(attr.productSkuVolume),
    productSkuWeightReq: normalizeWeight(attr.productSkuWeight),
    productSkuBarCodeReqs: [],
    productSkuSensitiveAttrReq: attr.productSkuSensitiveAttr ?? {
      isSensitive: 0,
      sensitiveTypes: [],
      sensitiveList: [],
      isForce2Normal: false,
    },
    productSkuSensitiveLimitReq: attr.productSkuSensitiveLimit ?? {},
  };

  if (attr.productSkuNetWeight?.value != null) {
    out.productSkuNetWeightReq = { value: attr.productSkuNetWeight.value };
  }
  if (attr.productSkuFragileLabelAttr) {
    out.productSkuFragileLabelAttrReq = attr.productSkuFragileLabelAttr;
  }
  return out;
}

function normalizeVolume(v) {
  if (!v) return { len: 0, width: 0, height: 0 };
  return { len: v.len ?? 0, width: v.width ?? 0, height: v.height ?? 0 };
}

function normalizeWeight(w) {
  if (!w) return { value: 0 };
  return { value: w.value ?? 0 };
}

function buildSkuSaleExtAttr(attr) {
  return {
    productSkuCustomizationTmpl: attr.productSkuCustomizationTmpl ?? null,
    productSkuShippingMode: attr.productSkuShippingMode ?? null,
    productSkuIndividuallyPacked: attr.productSkuIndividuallyPacked ?? null,
  };
}
