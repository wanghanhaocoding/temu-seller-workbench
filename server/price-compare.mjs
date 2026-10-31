/**
 * 核价 / 竞价管理
 *
 * 来源：反混淆 Temu 前端 product-compete.chunk.js
 *
 * 接口：
 *   searchForSupplier              列表
 *   queryPriceComparingOrderDetail 详情
 *   confirmInvitation              确认邀约
 *   queryAppealReason              申诉原因
 *   priceComparingProductAppeal    商品申诉
 *
 * 状态枚举（priceComparingItemTab）：
 *   1 = 待竞价
 *   2 = 竞价中
 *   3 = 待确认结果
 *   4 = 竞价成功
 *   5 = 竞价失败
 */

const SVC = '/api/kiana/zoro/PriceComparingOrderSupplierRpcService';

export const TAB = {
  1: '待竞价',
  2: '竞价中',
  3: '待确认结果',
  4: '竞价成功',
  5: '竞价失败',
};

/**
 * 查询核价列表
 * @param {object} client  已登录的 TemuClient
 * @param {object} opts
 * @param {number} opts.tab      1-5
 * @param {number} opts.page
 * @param {number} opts.size
 */
export async function listPriceComparing(client, { tab = 4, page = 1, size = 20 } = {}) {
  const r = await client.globalReq(`${SVC}/searchForSupplier`, {
    priceComparingItemTab: tab,
    page,
    pageSize: size,
  });

  const items = (r?.orderItemList ?? []).map((it) => ({
    priceComparingOrderId: it.priceComparingOrderId,
    productId: it.productId,
    goodsId: it.goodsId,
    type: it.type,
    // 价格：单位分
    supplierPrice: it.supplierPrice,
    recommendedPrice: it.recommendedPrice,
    currencyType: it.currencyType,
    currentPriceFirst: it.currentPriceFirst,
    // 状态
    confirmInvitingStatus: it.confirmInvitingStatus,
    currentPriceSort: it.currentPriceSort,
    lowestSupplierPrice: it.lowestSupplierPrice,
    productCount: it.productCount,
    minPurchaseCount: it.minPurchaseCount,
    // 时间
    startTime: it.startTime,
    endTime: it.endTime,
    allSkcUnPublish: it.allSkcUnPublish,
    skcUnPublishCnt: it.skcUnPublishCnt,
  }));

  const tabs = (r?.tabAggregationList ?? []).map((t) => ({
    tab: t.priceComparingItemTab,
    name: TAB[t.priceComparingItemTab] ?? String(t.priceComparingItemTab),
    count: t.count,
  }));

  return { items, tabs };
}

/** 只取各标签的统计（轻量） */
export async function tabCounts(client) {
  const r = await client.globalReq(`${SVC}/searchForSupplier`, {
    priceComparingItemTab: 1,
    page: 1,
    pageSize: 1,
  });
  return (r?.tabAggregationList ?? []).map((t) => ({
    tab: t.priceComparingItemTab,
    name: TAB[t.priceComparingItemTab] ?? String(t.priceComparingItemTab),
    count: t.count,
  }));
}

/** 订单详情 */
export async function orderDetail(client, priceComparingOrderId) {
  return client.globalReq(`${SVC}/queryPriceComparingOrderDetail`, { priceComparingOrderId });
}

/** 申诉原因列表 */
export async function appealReasons(client, priceComparingOrderId) {
  return client.globalReq(`${SVC}/queryAppealReason`, { priceComparingOrderId });
}

/**
 * 确认邀约（接受核价）
 * ⚠️ 会真实改变价格，调用前必须确认
 */
export async function confirmInvitation(client, payload) {
  return client.globalReq(`${SVC}/confirmInvitation`, payload);
}

/** 价格转字符串 */
export function formatPrice(cents, currency = 'CNY') {
  if (cents == null) return '-';
  const sym = currency === 'CNY' ? '¥' : '$';
  return `${sym}${(cents / 100).toFixed(2)}`;
}

/** 价差（建议价 - 当前价） */
export function priceDiff(item) {
  if (item.recommendedPrice == null || item.supplierPrice == null) return null;
  return item.recommendedPrice - item.supplierPrice;
}
