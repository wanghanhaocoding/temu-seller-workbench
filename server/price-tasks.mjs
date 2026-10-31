/**
 * 价格类任务：核价（nuclearPrice）+ 拒绝调价（productPriceAdjust）
 *
 * 全部来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__productNuclearPrice.js
 *       page({pageNum,pageSize,leafCatIdList,priceReviewStatusList:[1]}) → POST /api/kiana/mms/robin/searchForChainSupplier
 *       pageForSemiSupplier → POST /api/kiana/mms/robin/searchForSemiSupplier
 *       submitPrice(itemRequest)                  → POST /api/kiana/mms/magneto/price/bargain-no-bom
 *       submitPriceForSemiSupplier({itemRequests}) → POST /api/kiana/magnus/mms/price/bargain-no-bom/batch
 *       rejectPrice(arg)                          → POST /api/kiana/mms/magneto/api/price-review-order/no-bom/review
 *   · task：public__electron__service__temu__task__nuclearPrice.js
 *       type = 1 → 接受核价记录；type = 2 → 降价核价记录
 *       itemRequest = {
 *         priceOrderId,
 *         supplierResult: type,
 *         bargainReasonList: [],
 *         items: skuIds.map(skuId => ({ productSkuId: skuId, price: price ? parseInt(price * 100) : 0 })),
 *       }   // ← price 单位是「元」，×100 转分；某 type 下会 delete items[].price
 *
 * 真实行形状（从项目已抓的 searchForChainSupplier 响应核对，data/probe-lifecycle.json）：
 *   { priceOrderId, status, orderType, supplyPrice(分), suggestSupplyPrice,
 *     productSkuList: [{ skuId, priceReviewStatus, supplierPrice("¥17.50"),
 *                        supplierPriceValue, referencePrice, lowestSupplierPrice, ... }] }
 *
 * ⚠价格类写操作直接影响利润：默认演练；真执行需确认令牌。
 *   「接受」模式直接采用平台给出的 supplyPrice（分），不做任何单位换算；
 *   「降价」模式由使用者填「元」，内部 ×100 转分（与竞品一致）。
 */

import { registerTask } from './task-runner.mjs';

const PATH_LIST = '/api/kiana/mms/robin/searchForChainSupplier';
const PATH_SUBMIT = '/api/kiana/mms/magneto/price/bargain-no-bom';
const PATH_SUBMIT_SEMI = '/api/kiana/magnus/mms/price/bargain-no-bom/batch';
const PATH_REJECT = '/api/kiana/mms/magneto/api/price-review-order/no-bom/review';
// 拒绝调价（竞品 productPriceAdjust 任务走的是 priceAdjust api，不是 nuclearPrice）
const PATH_ADJUST_LIST = '/api/kiana/mms/magneto/price-adjust/page-query';
const PATH_BATCH_REJECT = '/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust';
/** 竞品拒绝调价的默认原因 */
export const DEFAULT_REJECT_REASON = '无利润';

/** 核价结果类型（竞品同款取值） */
export const SUPPLIER_RESULTS = [
  { value: 1, label: '接受平台价' },
  { value: 2, label: '提出降价' },
];

const PAGE_SIZE = 100;
/** 分页上限保护（100×50 = 5000 条），避免异常数据导致死循环 */
const MAX_PAGES = 50;

/** 只读：查价格审核单（单页） */
export async function pagePriceReview({ client, pageNum = 1, pageSize = PAGE_SIZE, priceReviewStatusList = [1] } = {}) {
  return client.globalReq(PATH_LIST, {
    pageNum, pageSize, leafCatIdList: [], priceReviewStatusList,
  }, { method: 'POST' });
}

/**
 * 只读：分页拉全部价格审核单。
 * 旧实现只读第 1 页（pageSize 50），待核价单超过 50 条时后面的会被误判「未找到」而静默跳过——已修。
 */
export async function loadAllPriceOrders({ client, priceReviewStatusList = [1], onPage } = {}) {
  const all = [];
  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
    const r = await pagePriceReview({ client, pageNum, priceReviewStatusList });
    const rows = r?.dataList ?? r?.pageItems ?? [];
    all.push(...rows);
    onPage?.({ pageNum, got: rows.length, total: all.length });
    if (rows.length < PAGE_SIZE) break; // 已到最后一页
  }
  return all;
}

/** 建 priceOrderId → row 索引 */
export function indexByOrderId(rows) {
  const m = new Map();
  for (const r of rows ?? []) m.set(Number(r.priceOrderId), r);
  return m;
}

/** 只读：按 adjustId 找调价单（分页拉全） */
export async function findPriceAdjust({ client, adjustId }) {
  const all = await loadAllPriceAdjusts({ client });
  return all.find((x) => Number(x.adjustId) === Number(adjustId)) ?? null;
}

/** 只读：分页拉全部调价待办（page-query，body={pageInfo:{pageSize,pageNo}}） */
export async function loadAllPriceAdjusts({ client, pageSize = 100, maxPages = 50, onPage } = {}) {
  const all = [];
  for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
    const r = await client.globalReq(PATH_ADJUST_LIST, { pageInfo: { pageSize, pageNo } }, { method: 'POST' });
    const rows = r?.list ?? r?.items ?? r?.dataList ?? r?.pageItems ?? [];
    all.push(...rows);
    onPage?.({ pageNo, got: rows.length, total: all.length });
    if (rows.length < pageSize) break;
  }
  return all;
}

/** 复刻竞品 batchRejectPrice 的请求体 */
export function buildRejectBody({ adjustIds, reason }) {
  return {
    adjustList: adjustIds.map((id) => ({ adjustId: Number(id), result: 2, reason })),
  };
}

/** 复刻竞品的 itemRequest 构造 */
export function buildItemRequest({ row, supplierResult, priceYuan }) {
  const skuIds = (row?.productSkuList ?? []).map((s) => Number(s.skuId)).filter(Number.isFinite);
  const priceFen = supplierResult === 2
    ? Math.round(Number(priceYuan) * 100)          // 元 → 分（竞品同样 ×100）
    : Number(row?.supplyPrice);                    // 接受：直接用平台给的 supplyPrice（已是分）
  const req = {
    priceOrderId: Number(row.priceOrderId),
    supplierResult,
    bargainReasonList: [],
    items: skuIds.map((skuId) => ({ productSkuId: skuId, price: Number.isFinite(priceFen) ? priceFen : 0 })),
  };
  // 竞品在「拒绝/无需给价」的类型下会删掉 price
  if (supplierResult !== 1 && supplierResult !== 2) {
    for (const it of req.items) delete it.price;
  }
  return req;
}

// ── 核价任务 ─────────────────────────────────────────
registerTask({
  id: 'nuclearPrice',
  label: '核价任务',
  dryRunSupported: true,
  confirmToken: 'SUBMIT_PRICE',
  maxReal: 200,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 nuclearPrice 行）：无并发闸门 + data.sleepTime||5s
  // + 四个统计键（acceptedCount/rejectCount/reductionCount/skipCount）。
  sleepMs: 5000,
  reportData: { acceptedCount: 0, rejectCount: 0, reductionCount: 0, skipCount: 0 },
  note: '处理价格审核单（核价）：接受平台价或提出降价。逻辑来自反混淆：先只读查 searchForChainSupplier 找到该 priceOrderId 与 skuId 列表，再提交 bargain-no-bom（semi 走 batch）。⚠影响利润；「接受」用平台给的 supplyPrice，「降价」填元（内部×100 转分）。默认演练。',
  fields: [
    { name: 'supplierResult', label: '核价结果', type: 'select', required: true, options: SUPPLIER_RESULTS, default: 1 },
    { name: 'priceYuan', label: '降价报价（元，仅「提出降价」必填）', type: 'number', min: 0 },
    { name: 'mode', label: '供应商模式', type: 'select', required: true, options: [{ value: 'normal', label: '常规' }, { value: 'semi', label: 'semi（批量接口）' }], default: 'normal' },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 100 },
  ],
  item: { key: 'priceOrderId', label: '价格审核单 ID', hint: '每行一个 priceOrderId（可用「载入待办」列出）' },
  /** 只读候选待办：待核价单 */
  async listCandidates({ client, limit = 200 } = {}) {
    const rows = await loadAllPriceOrders({ client });
    return rows.slice(0, limit).map((r) => ({
      key: r.priceOrderId,
      label: `价格单 ${r.priceOrderId}`,
      detail: `${r.productSkuList?.length ?? 0} 个 SKU ｜ 平台价 ${r.supplyPrice ?? '-'}`,
    }));
  },
  async beforeRun({ client, engine }) {
    // 批次级预载：分页拉全待核价单并建索引（整个批次只查一次列表，不再每项查一次）
    const rows = await loadAllPriceOrders({ client, onPage: (p) => engine?.note?.(`预载价格单 ${p.total} 条…`) });
    return { byOrderId: indexByOrderId(rows), total: rows.length };
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    const priceOrderId = Number(item.payload?.priceOrderId ?? item.key);
    if (!Number.isFinite(priceOrderId) || priceOrderId <= 0) return { skipped: true, message: 'priceOrderId 非法' };

    const supplierResult = Number(options?.supplierResult ?? 1);
    if (supplierResult === 2 && !Number.isFinite(Number(options?.priceYuan))) {
      return { skipped: true, message: '「提出降价」必须填降价报价（元）' };
    }

    const row = preloaded?.byOrderId?.get(priceOrderId) ?? null;
    if (!row) {
      return { skipped: true, message: `未在待核价列表中找到（已拉取 ${preloaded?.total ?? 0} 条待核价单）` };
    }

    const req = buildItemRequest({ row, supplierResult, priceYuan: options?.priceYuan });
    if (!req.items.length) return { skipped: true, message: '该单没有可提交的 SKU' };

    const mode = options?.mode === 'semi' ? 'semi' : 'normal';
    if (dryRun) {
      return {
        ok: true,
        message: `演练：将使价格单 ${priceOrderId} 的 ${req.items.length} 个 SKU 按「${SUPPLIER_RESULTS.find((x) => x.value === supplierResult)?.label}」提交`
          + `（单价 ${req.items[0]?.price} 分，模式 ${mode}）`,
      };
    }

    if (mode === 'semi') {
      await client.globalReq(PATH_SUBMIT_SEMI, { itemRequests: [req] }, { method: 'POST' });
    } else {
      await client.globalReq(PATH_SUBMIT, req, { method: 'POST' });
    }
    return { ok: true, message: `已提交核价（${req.items.length} 个 SKU）` };
  },
});

// ── 拒绝调价任务 ─────────────────────────────────────
registerTask({
  id: 'productPriceAdjust',
  label: '拒绝调价任务',
  dryRunSupported: true,
  confirmToken: 'REJECT_PRICE',
  maxReal: 200,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 productPriceAdjust 行）：pLimit(3) + data.sleepTime||5s
  // + reportData{confirmCount,confirmFailCount}。后两键属契约 §5-C6「声明但不自增」：
  // 这里只声明口径，**不得**新增 engine.count 自增调用（那属于实测保真，不是待补的缺口）。
  concurrency: 3,
  sleepMs: 5000,
  reportData: { confirmCount: 0, confirmFailCount: 0 },
  note: '批量拒绝平台调价。逻辑来自反混淆：先只读查价格单，再调 rejectPrice → POST /api/kiana/mms/magneto/api/price-review-order/no-bom/review。⚠可能引起平台侧处罚，默认演练。',
  fields: [
    { name: 'reason', label: '拒绝原因（竞品默认「无利润」）', type: 'text', required: true, maxlength: 50, default: DEFAULT_REJECT_REASON },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 100 },
  ],
  item: { key: 'adjustId', label: '调价单 ID（adjustId）', hint: '每行一个 adjustId（可用「载入待办」列出；不是 priceOrderId）' },
  /** 只读候选待办：调价单 */
  async listCandidates({ client, limit = 200 } = {}) {
    const rows = await loadAllPriceAdjusts({ client });
    return rows.slice(0, limit).map((r) => ({
      key: r.adjustId,
      label: `调价单 ${r.adjustId}`,
      detail: r.productName ? String(r.productName).slice(0, 40) : '',
    }));
  },
  async beforeRun({ client, engine }) {
    // 批次级预载：分页拉全调价待办并建索引
    const rows = await loadAllPriceAdjusts({ client, onPage: (p) => engine?.note?.(`预载调价单 ${p.total} 条…`) });
    const map = new Map();
    for (const r of rows) map.set(Number(r.adjustId), r);
    return { byAdjustId: map, total: rows.length };
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    const adjustId = Number(item.payload?.adjustId ?? item.key);
    if (!Number.isFinite(adjustId) || adjustId <= 0) return { skipped: true, message: 'adjustId 非法' };

    const reason = String(options?.reason ?? DEFAULT_REJECT_REASON).slice(0, 50);
    if (!reason) return { skipped: true, message: '拒绝原因不能为空' };

    const row = preloaded?.byAdjustId?.get(adjustId) ?? null;
    if (!row) return { skipped: true, message: `未在调价待办中找到（已拉取 ${preloaded?.total ?? 0} 条）` };

    const body = buildRejectBody({ adjustIds: [adjustId], reason });

    if (dryRun) {
      return { ok: true, message: `演练：将 POST ${PATH_BATCH_REJECT} ${JSON.stringify(body)}` };
    }

    await client.globalReq(PATH_BATCH_REJECT, body, { method: 'POST' });
    return { ok: true, message: `已拒绝调价（adjustId ${adjustId}，原因 ${reason}）` };
  },
});
