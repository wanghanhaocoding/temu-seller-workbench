/**
 * 淘金出海 · 订单接口客户端
 *
 * 契约**从前端静态资源反推**得到（不用登录、不用抓包），已核到源码级：
 *
 *   列表   POST /api/merchant/order/temu/page           体 {orderStatus, pageNo, pageSize, ...筛选}
 *   计数   POST /api/merchant/order/temu/status-summary
 *   手工单 POST /api/merchant/order/manual/page
 *   同步   POST /api/order/temu/sync/purchase-orders   ← 页面上那个「订单同步」按钮
 *
 * ⚠ 2026-12-01 实测：订单列表/状态汇总已迁到 `/merchant/order/temu/*`。旧路径
 * `/order/temu/page` 不再返回 401，而是 **403「无权限访问」**（token 仍然有效），
 * 很容易被误判成掉登录 —— 改路径前先确认到底是 401 还是 403。
 *
 * 鉴权 `Authorization: Bearer <accessToken>`，baseURL `/api`，信封 `{code,msg,data}`。
 * **实际的 HTTP 请求由 taojin-web.mjs 在页面里发**（同源 + 页面自己的 token），
 * 所以这里只负责参数、状态枚举与响应归一化 —— Node 侧从头到尾拿不到 token。
 *
 * 状态枚举来源（`OrderWorkbenchView-*.js` 里那段 tabs 定义），不是猜的：
 */

import { callApi } from './taojin-web.mjs';

/** 备货状态。数值就是前端传给接口的 orderStatus，待整理 = 0 */
export const ORDER_STATUS = [
  { key: 'all', label: '全部', orderStatus: undefined },
  { key: 'pending', label: '待整理', orderStatus: 0 },
  { key: 'push', label: '待推送', orderStatus: 1 },
  { key: 'rejected', label: '已反审', orderStatus: 2 },
  { key: 'review', label: '工厂待审', orderStatus: 3 },
  { key: 'production', label: '生产中', orderStatus: 4 },
  { key: 'packed', label: '已打包', orderStatus: 5 },
  { key: 'shipped', label: '已发货', orderStatus: 6 },
  { key: 'completed', label: '交易完成', orderStatus: 7 },
  { key: 'externalShipped', label: '外部发货', orderStatus: 9 },
  { key: 'deleted', label: '已删除', deleted: true },
];

/** 「待整理」——本功能的主口径 */
export const PENDING_STATUS = 0;

export function statusByKey(key) {
  return ORDER_STATUS.find((s) => s.key === key) ?? null;
}

/**
 * 归一化列表响应。
 *
 * 形状是**实测**的（2026-10-29 用真实登录态打的），不是猜的：
 *   data = { pageNo, pageSize, total, records, empty }
 * 待整理/待推送/已发货/交易完成 四个状态都验过是同一形状。
 * 保留极少数同义词兜底，但把实际用到的键名回报（usedKey），接口改了能立刻看出来。
 */
function normalizePage(data) {
  if (!data || typeof data !== 'object') return { raw: data, list: [], totalCount: 0, usedKey: null };
  const listKey = ['records', 'list', 'items', 'rows'].find((k) => Array.isArray(data[k]));
  const list = listKey ? data[listKey] : [];
  const totalKey = ['total', 'totalCount', 'count'].find((k) => typeof data[k] === 'number');
  return {
    raw: data,
    list,
    totalCount: totalKey ? data[totalKey] : list.length,
    pageNo: data.pageNo ?? null,
    pageSize: data.pageSize ?? null,
    usedKey: listKey ? `${listKey}/${totalKey ?? '(无总数)'}` : '(认不出列表字段)',
  };
}

/**
 * 拉一页订单。
 * @param {object} q
 * @param {number} [q.orderStatus] 备货状态（待整理=0）；不传 = 全部
 * @param {number} [q.pageNo=1]
 * @param {number} [q.pageSize=20]
 * @param {boolean} [q.deleted] 已删除用 true（前端就是 `deleted: z==='deleted'`）
 * @param {string} [q.orderNo] 订单号
 * @param {string} [q.createTimeStart] / [q.createTimeEnd] 下单时间
 */
export async function fetchOrderPage(q = {}) {
  const body = {
    pageNo: Math.max(1, Number(q.pageNo) || 1),
    pageSize: Math.min(200, Math.max(1, Number(q.pageSize) || 20)),
  };
  if (typeof q.orderStatus === 'number') body.orderStatus = q.orderStatus;
  if (q.deleted) body.deleted = true;
  if (q.orderNo) body.orderNo = q.orderNo;
  if (q.createTimeStart) body.createTimeStart = q.createTimeStart;
  if (q.createTimeEnd) body.createTimeEnd = q.createTimeEnd;
  if (q.goodsId != null) body.goodsId = q.goodsId;

  return normalizePage(await callApi('/merchant/order/temu/page', body));
}

/** 左侧各状态的件数/件量（页面左导航那些数字） */
/**
 * 左侧各状态的件数/件量（页面左导航那些数字）。
 * 实测返回：
 *   { totalCount, totalQuantity,
 *     orderStatusCounts: {"0":n, ...},           // 按 orderStatus 的件数
 *     orderStatusQuantityCounts: {"0":n, ...},   // 按 orderStatus 的件量
 *     factoryReviewStatusCounts, factoryProductionStatusCounts }
 * 注意键是**字符串**（"0" 不是 0）。
 */
export async function fetchStatusSummary(q = {}) {
  const body = {};
  if (q.createTimeStart) body.createTimeStart = q.createTimeStart;
  if (q.createTimeEnd) body.createTimeEnd = q.createTimeEnd;
  return callApi('/merchant/order/temu/status-summary', body);
}

/** 手工订单（页面另一个页签） */
export async function fetchManualOrderPage(q = {}) {
  return normalizePage(await callApi('/merchant/order/manual/page', {
    pageNo: Math.max(1, Number(q.pageNo) || 1),
    pageSize: Math.min(200, Math.max(1, Number(q.pageSize) || 20)),
  }));
}

/**
 * 分页拉完某一状态。
 * `maxPages` 是硬上限：单次最多 100 页（×200 = 2 万条），
 * 避免状态筛错了（比如误传 undefined = 全部）时无声拉爆。
 */
export async function fetchAllOrders({ orderStatus, pageSize = 50, maxPages = 100, onPage } = {}) {
  const all = [];
  let pageNo = 1;
  let totalCount = null;
  let usedKey = null;
  while (pageNo <= maxPages) {
    const p = await fetchOrderPage({ orderStatus, pageNo, pageSize });
    usedKey = usedKey ?? p.usedKey;
    if (totalCount === null) totalCount = p.totalCount;
    all.push(...p.list);
    onPage?.({ pageNo, got: p.list.length, total: all.length, totalCount });
    if (!p.list.length) break;
    if (totalCount != null && all.length >= totalCount) break;
    if (p.list.length < pageSize) break;
    pageNo += 1;
  }
  return { list: all, totalCount, usedKey, pages: Math.min(pageNo, maxPages) };
}

/**
 * 只取需要的字段。
 *
 * ⚠ 这里的字段名是拿**真实记录**逐个核过的（一个待推送订单的 129 个字段全打出来对比），
 * 不是照前端展示对象拄的 —— 两边名字不一样（展示层叫 skuNo，原始字段其实是 productSkuId）。
 */
export function pickOrder(o) {
  return {
    id: o.id,
    orderNo: o.originalPurchaseOrderSn ?? null,        // 采购单号（页面上「订单号」就是它）
    subOrderNo: o.subPurchaseOrderSn ?? null,          // 子采购单号
    shopName: o.shopName ?? null,
    platformName: o.platformName ?? null,
    title: o.productName ?? null,
    // 抠图的输入就是这张图；同一个设计可能被多张订单共用（实测两条订单同图）
    picture: o.productSkcPicture ?? o.productSkcPictureUrl ?? null,
    productId: o.productId ?? null,
    skuId: o.productSkuId ?? null,
    skcId: o.productSkcId ?? null,
    productSn: o.productSn ?? null,
    extCode: o.extCode ?? null,
    quantity: o.purchaseQuantity ?? null,
    category: o.category ?? null,
    isCustomProduct: o.isCustomProduct ?? null,
    isCloseJit: o.isCloseJit ?? null,
    orderStatus: o.orderStatus ?? null,
    shopId: o.shopId ?? null,
    purchaseTime: o.purchaseTime ?? null,
  };
}
