/**
 * 「开通JIT任务」任务（竞品 tab: openJit）
 *
 * 全部来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__productNuclearPrice.js
 *       batchJit(productSkcSubSellModeReqList) → POST /visage-agent-seller/product/skc/batchOpenJit
 *   · api：public__electron__api__temu__product.js
 *       editStock(productId, skcVirtualStockChangeDTOList)
 *         → POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock
 *   · task：public__electron__service__temu__task__openJit.js（竞品 tab 的完整行为）
 *       doTask:
 *         ① await batchJit(list.map(x => ({ productId, productSkcId })))       ← 「☑ 是否开通jit功能」
 *         ② if (task.data.enableStock) await loopStock(task, account)          ← 「☑ 修改库存数量」
 *         reportData: { jitFailCount, stockCount, stockFailCount }
 *       loopStock: const stockNum = task.data.stockNum || 999   ← 竞品默认值就是 999（常量算出来）
 *                  pLimit(3) 并发；逐页查商品 → 对每行 doStock(task, account, row, row.productSkuSummaries, stockNum)
 *       doStock:
 *         const changes = skuSummaries
 *           .filter(s => Number(s.virtualStock) === 0)        ← 只补「虚拟库存为 0」的 SKU
 *           .map(s => ({ productSkuId: s.productSkuId,
 *                        currentStockAvailable: Number(s.virtualStock),
 *                        virtualStockDiff: stockNum }));     ← diff = 目标值（因为原值为 0）
 *         if (!changes.length) return false;                  ← 无 SKU 需要补 → 不发请求
 *         await editStock(row.productId, [{ productSkcId: row.productSkcId,
 *                                           stockUpdateSource: 1,
 *                                           skuVirtualStockChangeList: changes }])
 *
 * 风险：开通 JIT 会改变履约方式；改库存是真实写操作。默认演练，真执行需确认令牌。
 */

import { registerTask } from './task-runner.mjs';

export const OPEN_JIT_TASK_ID = 'openJit';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'OPEN_JIT';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 500;

const PATH_OPEN_JIT = '/visage-agent-seller/product/skc/batchOpenJit';
const PATH_EDIT_STOCK = '/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock';
/** 竞品的默认库存数量（常量还原：999） */
export const DEFAULT_STOCK_NUM = 999;
/** 每批查询的 SPU 数（skcPage 的 productIds 过滤上限经验值） */
const IDS_PER_QUERY = 100;

const YN = [{ value: true, label: '是' }, { value: false, label: '否' }];

/** 对一批 SPU 拉 SKC 行（含 productSkuSummaries），供库存处理用 */
async function fetchSkuRows({ client, productIds }) {
  const out = [];
  for (let i = 0; i < productIds.length; i += IDS_PER_QUERY) {
    const chunk = productIds.slice(i, i + IDS_PER_QUERY);
    const r = await client.skcPage({ page: 1, size: IDS_PER_QUERY, productIds: chunk });
    out.push(...(r?.pageItems ?? []));
  }
  return out;
}

/**
 * 只读：分页拉「JIT 商品列表」
 * 用途：① 为准入类操作整批预载 SKU 行；② 提供「载入全部 JIT 商品」候选，
 * 使用者不需要逐只手输 productId —— 对齐竞品 tab 的「全部商品 / 选择全部」。
 */
export async function loadJitProducts({ client, pageSize = IDS_PER_QUERY, maxPages = 50, onPage } = {}) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await client.skcPage({ page, size: pageSize, isJitForMms: true });
    const rows = r?.pageItems ?? [];
    all.push(...rows);
    onPage?.({ page, got: rows.length, total: all.length });
    if (rows.length < pageSize) break;   // 已到最后一页
  }
  return all;
}

/** 把 JIT 商品行转成「一行两个 ID」的候选（前端直接追加） */
export function jitRowsToCandidates(rows, limit = 500) {
  return (rows ?? [])
    .filter((r) => Number(r?.productId) > 0 && Number(r?.productSkcId) > 0)
    .slice(0, limit)
    .map((r) => ({
      key: String(r.productId),
      label: r.productName ? String(r.productName).slice(0, 40) : `SPU ${r.productId}`,
      detail: `SKC ${r.productSkcId}`,
      line: `${r.productId} ${r.productSkcId}`,
    }));
}

/** 复刻竞品 doStock 的元素构造；返回 null 表示该 SKC 没有需要补的 SKU */
export function buildStockChange({ row, productSkcId, stockNum }) {
  const summaries = row?.productSkuSummaries ?? [];
  const changes = summaries
    .filter((s) => Number(s?.virtualStock) === 0)
    .map((s) => ({
      productSkuId: Number(s.productSkuId),
      currentStockAvailable: Number(s.virtualStock),
      virtualStockDiff: Number(stockNum),
    }))
    .filter((x) => Number.isFinite(x.productSkuId));
  if (!changes.length) return null;
  return [{
    productSkcId: Number(productSkcId),
    stockUpdateSource: 1,
    skuVirtualStockChangeList: changes,
  }];
}

registerTask({
  id: OPEN_JIT_TASK_ID,
  label: '开通JIT任务',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 openJit 行）：pLimit(3) + 5000ms + 四个统计键。
  // 统计键由竞品在页面级累加后通过 reportStatus 回传；本地实现只声明口径（引擎侧 engine.count 可用）。
  concurrency: 3,
  sleepMs: 5000,
  reportData: { jitCount: 0, jitFailCount: 0, stockCount: 0, stockFailCount: 0 },
  note: '按「SPU + SKC」开通 JIT（转备货模式），并可顺带把「虚拟库存为 0」的 SKU 补到指定数量（对齐竞品 tab 的「是否开通jit功能」+「修改库存数量」两个勾选项）。接口与元素形状全部来自反混淆。⚠会改变履约方式、且改库存是真实写操作，默认演练。',
  fields: [
    { name: 'enableJit', label: '是否开通 JIT 功能', type: 'select', required: true, options: YN, default: true },
    { name: 'enableStock', label: '是否修改库存数量', type: 'select', required: true, options: YN, default: false },
    { name: 'stockNum', label: '库存数量（仅补虚拟库存为 0 的 SKU）', type: 'number', default: DEFAULT_STOCK_NUM, min: 0 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: {
    keys: ['productId', 'productSkcId'],
    label: '商品ID + SKC ID',
    hint: '可点「载入商品列表（JIT 视图）」一键填充（推荐，不必手输）；也可用「选择商品」勾选；或手输每行 productId productSkcId',
  },
  /** 只读：平台 JIT 商品列表（一键填充，避免手输 SPU） */
  candidatesLabel: '载入商品列表（JIT 视图）',
  async listCandidates({ client, limit = 500 } = {}) {
    const rows = await loadJitProducts({ client });
    return jitRowsToCandidates(rows, limit);
  },
  async beforeRun({ client, items, options, engine }) {
    // 仅当需要改库存时才预载 SKU 行（整批只查若干次，不在每个 runItem 里查）
    if (!options?.enableStock) return { skuRows: null };
    const ids = [...new Set(items.map((it) => Number(it.payload?.productId)).filter(Number.isFinite))];
    if (!ids.length) return { skuRows: null };
    engine?.note?.(`预载 ${ids.length} 个 SPU 的 SKU 行…`);
    const rows = await fetchSkuRows({ client, productIds: ids });
    const map = new Map();
    for (const r of rows) map.set(`${Number(r.productId)}:${Number(r.productSkcId)}`, r);
    return { skuRows: map };
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    const productId = Number(item.payload?.productId);
    const productSkcId = Number(item.payload?.productSkcId);
    if (!Number.isFinite(productId) || productId <= 0 || !Number.isFinite(productSkcId) || productSkcId <= 0) {
      return { skipped: true, message: '需要同时提供 productId 与 productSkcId（每行两个 ID）' };
    }

    const enableJit = options?.enableJit !== false;
    const enableStock = options?.enableStock === true;
    const stockNum = Number(options?.stockNum ?? DEFAULT_STOCK_NUM);
    if (!enableJit && !enableStock) return { skipped: true, message: '两个开关都是否，无事可做' };

    const jitBody = { productSkcSubSellModeReqList: [{ productId, productSkcId }] };

    // 库存变更（仅当开关打开）：只补 virtualStock === 0 的 SKU
    let stockBody = null;
    if (enableStock) {
      const row = preloaded?.skuRows?.get(`${productId}:${productSkcId}`) ?? null;
      if (!row) return { skipped: true, message: '未预载到该 SKC 的 SKU 行，跳过（不改任何数据）' };
      stockBody = buildStockChange({ row, productSkcId, stockNum });
    }

    if (dryRun) {
      const parts = [];
      if (enableJit) parts.push(`POST ${PATH_OPEN_JIT} ${JSON.stringify(jitBody)}`);
      if (enableStock) {
        parts.push(stockBody
          ? `POST ${PATH_EDIT_STOCK} ${JSON.stringify({ productId, skcVirtualStockChangeDTOList: stockBody })}`
          : '库存：该 SKC 没有虚拟库存为 0 的 SKU，将不发库存请求');
      }
      return { ok: true, message: `演练：${parts.join(' ｜ ')}` };
    }

    const done = [];
    if (enableJit) {
      const res = await client.globalReq(PATH_OPEN_JIT, jitBody, { method: 'POST' });
      const failed = res?.handleProductFailedMsgList ?? res?.failedDetails ?? [];
      if (Array.isArray(failed) && failed.length) {
        return { ok: false, message: `开通JIT失败：${failed.map((x) => x?.failMsg ?? x?.message ?? '').filter(Boolean).join('；') || '服务端返回部分失败'}` };
      }
      done.push('已开通 JIT');
    }
    if (enableStock) {
      if (!stockBody) {
        done.push('库存无需处理（无虚拟库存为 0 的 SKU）');
      } else {
        await client.globalReq(PATH_EDIT_STOCK, { productId, skcVirtualStockChangeDTOList: stockBody }, { method: 'POST' });
        done.push(`已补库存 ${stockBody[0].skuVirtualStockChangeList.length} 个 SKU → ${stockNum}`);
      }
    }
    return { ok: true, message: `${done.join('；')}（SPU ${productId} / SKC ${productSkcId}）` };
  },
});
