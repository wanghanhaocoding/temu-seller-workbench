/**
 * 淘金迁移格式（detail_json.source === 'taojin-collect-import'）→ 「肉」对象（buildMergedPayload 的输入形态）。
 *
 * 口径对齐竞品 service__temu__task__collectProductPublish.js#publish：
 *   · 标题 / 英文标题 / 轮播图 / 货号来自采集商品；
 *   · SKU 表（sku_list + sku_specs）来自引用的商品模板，行上的 productSkuId 就是模板 SKU 的 id；
 *   · SKU 图取 pic_url，否则取第 imageIndex 张轮播图（从 1 计，缺省第 1 张），序号越界显式失败；
 *   · 没有 SKU 表（淘金里还没引用模板）显式失败，与竞品「请操作引用商品模板」同义。
 * 数值单位与竞品一致（价 ×100、体积 ×10、重量 ×1000），换算仍由 buildMergedPayload 的唯一换算入口完成，
 * 故这里不声明单位（declared*Unit = null ⇒ 走权威常量）。
 *
 * 已知缺口：淘金数据没有图片宽高，所以 images 为空、详情页装饰楼层不会生成
 * （竞品的宽高来自素材上传的返回值，本模块零网络、拿不到）。
 */

export const TAOJIN_DETAIL_SOURCE = 'taojin-collect-import';

/** detail_json 是否为淘金迁移格式 */
export function isTaojinDetail(envelope) {
  return !!envelope && typeof envelope === 'object' && envelope.source === TAOJIN_DETAIL_SOURCE;
}

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * @param {object} envelope collected_goods.detail_json（淘金迁移格式）
 * @param {object} [row]    collected_goods 行（标题以行上的为准 —— 人在本工具里改过标题时不能被原始值盖回去）
 */
export function meatFromTaojinDetail(envelope, row = {}) {
  if (!isTaojinDetail(envelope)) throw new Error('detail_json 不是淘金迁移格式');
  const raw = envelope.raw ?? {};
  const goodsId = String(row.goods_id ?? raw.product_id ?? '');

  const carouselImageUrls = (Array.isArray(envelope.carouselPicUrls) ? envelope.carouselPicUrls : []).filter(nonEmpty);
  if (carouselImageUrls.length === 0) {
    throw new Error('轮播图为空：' + goodsId + '（淘金迁移数据缺 carouselPicUrls）');
  }

  const skuList = Array.isArray(envelope.skuList) ? envelope.skuList : [];
  const dims = Array.isArray(envelope.skuSpecs) ? envelope.skuSpecs : [];
  if (skuList.length === 0) {
    throw new Error('请操作引用商品模板：' + goodsId + ' 没有 SKU 表（该商品在淘金里尚未引用商品模板）');
  }

  const skuRows = skuList.map((s, i) => {
    let skuImage = nonEmpty(s?.pic_url) ? s.pic_url : null;
    if (!skuImage) {
      const idx = Number(s?.imageIndex) || 1;
      skuImage = carouselImageUrls[idx - 1] ?? null;
      if (!skuImage) {
        throw new Error('轮播图[' + idx + ']不存在：' + goodsId + ' 的 SKU 行 ' + i
          + ' 指向的轮播图序号越界（共 ' + carouselImageUrls.length + ' 张）');
      }
    }
    return {
      index: i,
      productSkuId: s?.productSkuId ?? null,
      skuImage,
      specs: Object.fromEntries(dims.map((d) => [d.parentSpecId, s?.[d.parentSpecId]])),
      supplierPrice: s?.supplierPrice ?? null,
      suggestedPrice: s?.suggestedPrice ?? null,
      volumeLen: s?.volumeLen ?? null,
      volumeWidth: s?.volumeWidth ?? null,
      volumeHeight: s?.volumeHeight ?? null,
      weightValue: s?.weightValue ?? null,
      netWeightValue: s?.netWeightValue ?? null,
      extCode: s?.extcode === null || s?.extcode === undefined ? null : String(s.extcode),
      declaredVolumeUnit: null,
      declaredWeightUnit: null,
    };
  });

  const tpl = raw.product_template ?? null;
  const tplProductId = tpl?.data?.products?.[0]?.productId ?? null;
  const extcode = envelope.extcode === null || envelope.extcode === undefined || envelope.extcode === ''
    ? null
    : String(envelope.extcode);

  return {
    goodsId,
    productName: String(nonEmpty(row.title) ? row.title : (raw.product_name ?? '')),
    productNameEn: String(nonEmpty(row.en_title) ? row.en_title : (envelope.enProductName ?? '')),
    listPrice: null,
    carouselImageUrls,
    images: [],
    skuRows,
    skuSpecs: dims.map((d) => ({
      parentSpecId: d.parentSpecId,
      parentSpecName: d.parentSpecName,
      valueGroupId: d.valueGroupId ?? 0,
    })),
    extCode: { value: extcode, source: extcode === null ? null : 'taojin' },
    dimensionsStatus: null,
    // 淘金数据没有「详情抓取状态」这个概念：留 null（任务模块的闸门只拦「非 null 且非 ok」），不伪造成 ok。
    fetchStatus: null,
    provenance: { source: TAOJIN_DETAIL_SOURCE, taojinTab: envelope.taojinTab ?? null, notAvailable: [] },
    // 商品在淘金里引用的模板（没手填模板 SPU 时由任务模块回落到这里）
    template: tpl
      ? { id: tpl.id ?? null, name: tpl.name ?? null, productId: tplProductId === null ? null : Number(tplProductId) }
      : null,
  };
}
