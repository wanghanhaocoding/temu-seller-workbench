/**
 * 「关闭Jit」任务（竞品 tab: closeJit）
 *
 * 接口与元素形状全部来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__productNuclearPrice.js
 *       batchCloseJit(productSkcIdList) → POST /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit
 *   · api：public__electron__api__temu__productPriceAdjust.js
 *       batchAdjust(body) → POST /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice
 *   · task：public__electron__service__temu__task__closeJit.js（竞品 tab 的真实行为）
 *       doTask:
 *         ① if (task.data.changePrice) → selectChangePriceByProducts / loopChangePrice   ← 「顺带改价」
 *         ② if (task.data.closeJit)    → selectCloseJitByProducts / loopCloseJit          ← 「关闭JIT」
 *         selectMode: 'product' | 'category' | 其他(全部)；reportData:{changePriceCount,changePriceFailCount,closeJitCount,closeJitFailCount}
 *       calcPrice(changeType, changeValue, originSupplyPrice):
 *         changeType === 1 → origin * (changeValue / 100)      ← 按百分比（如 90 = 打九折）
 *         changeType === 2 → origin - changeValue * 100        ← 按固定金额（元；origin 单位是分）
 *         其他 → throw '不支持的核价类型'
 *       doChangePrice 的消息体：
 *         { adjustReason: 1, operateSource: 30,
 *           adjustItems: [{ productName: '', productSkcId, productId, supplierId,
 *                           skuAdjustList: [{ targetPriceCurrency, oldPriceCurrency,
 *                                             oldSupplyPrice, skuId,
 *                                             targetSupplyPrice, syncPurchasePrice: 1 }] }] }
 *         SKU 来自商品行的 productSkuSummaries，过滤掉 forbid===true 的
 *
 * ⚠关闭 JIT 会改变履约方式；改价直接影响利润。默认演练，真执行需确认令牌。
 * 安全设计：改价依赖 SKU 行里的 originSupplyPrice 等字段；**拿不到就跳过该 SKC，绝不乱写价格**。
 */

import { registerTask } from './task-runner.mjs';
import { loadJitProducts, jitRowsToCandidates } from './open-jit-task.mjs';

export const CLOSE_JIT_TASK_ID = 'closeJit';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'CLOSE_JIT';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 500;

const PATH_CLOSE_JIT = '/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit';
const PATH_BATCH_ADJUST = '/api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice';
const IDS_PER_QUERY = 100;

const YN = [{ value: true, label: '是' }, { value: false, label: '否' }];
export const CHANGE_TYPES = [
  { value: 1, label: '按百分比（如 90 = 原价九折）' },
  { value: 2, label: '按固定金额（元，从原价里减）' },
];

/** 复刻竞品 calcPrice */
export function calcPrice(changeType, changeValue, originSupplyPrice) {
  const v = parseFloat(changeValue);
  const origin = Number(originSupplyPrice);
  if (!Number.isFinite(origin) || !Number.isFinite(v)) return null;
  if (changeType === 1) return Math.round(origin * (v / 100));
  if (changeType === 2) return Math.round(origin - v * 100);
  throw new Error('不支持的核价类型');
}

/** 复刻竞品 doChangePrice 的 SKU 列表构造；返回 null 表示没有可调价的 SKU */
export function buildSkuAdjustList({ row, changeType, changeValue }) {
  const skus = (row?.productSkuSummaries ?? []).filter((s) => s?.forbid !== true);
  const list = [];
  for (const s of skus) {
    const origin = Number(s?.originSupplyPrice);
    if (!Number.isFinite(origin) || origin <= 0) continue;   // 拿不到原价 → 不动这个 SKU
    const target = calcPrice(changeType, changeValue, origin);
    if (!Number.isFinite(target) || target <= 0) continue;
    list.push({
      targetPriceCurrency: s.targetPriceCurrency ?? s.currencyType ?? null,
      oldPriceCurrency: s.targetPriceCurrency ?? s.currencyType ?? null,
      oldSupplyPrice: origin,
      skuId: Number(s.productSkuId),
      targetSupplyPrice: target,
      syncPurchasePrice: 1,
    });
  }
  return list.length ? list : null;
}

/** 分页拉「整个 JIT 商品列表」——竞品 loopChangePrice 就是这个做法（不依赖待办里带 SPU） */
async function fetchAllJitRows({ client, onPage }) {
  // 实现抽到 open-jit-task.mjs 的 loadJitProducts（两个任务共用同一份分页拉取）
  return loadJitProducts({ client, onPage });
}

registerTask({
  id: CLOSE_JIT_TASK_ID,
  label: '关闭Jit',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 closeJit 行）：无并发闸门 + data.sleepTime||5s + 四个统计键。
  sleepMs: 5000,
  reportData: { changePriceCount: 0, changePriceFailCount: 0, closeJitCount: 0, closeJitFailCount: 0 },
  note: '对齐竞品 tab 的两个动作：①「关闭 jit」→ doCloseJit；②「顺带改价」→ batch/adjust（changeType 1=按百分比、2=按固定金额元，SKU 取自商品行的 productSkuSummaries）。⚠关闭 JIT 会改变履约方式、改价直接影响利润；改价源字段（originSupplyPrice）拿不到时会跳过该 SKC，绝不乱写。默认演练。',
  fields: [
    { name: 'closeJit', label: '是否关闭 JIT', type: 'select', required: true, options: YN, default: true },
    { name: 'changePrice', label: '是否顺带改价', type: 'select', required: true, options: YN, default: false },
    { name: 'changeType', label: '改价方式（仅改价时生效）', type: 'select', options: CHANGE_TYPES, default: 1 },
    { name: 'changeValue', label: '改价数值（百分比数字，或元的金额）', type: 'number', min: 0 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'productSkcId', label: 'SKC ID', hint: '可点「载入全部 JIT 商品」一键填充（推荐），或用「选择商品」勾选，也可手输每行一个 productSkcId' },
  /** 只读：平台 JIT 商品列表（一键填充） */
  candidatesLabel: '载入全部 JIT 商品',
  async listCandidates({ client, limit = 500 } = {}) {
    const rows = await loadJitProducts({ client });
    return jitRowsToCandidates(rows, limit).map((c) => ({ ...c, key: c.line.split(' ')[1] }));
  },
  async beforeRun({ client, options, engine }) {
    // 仅当需要改价时才预载。待办里只有 SKC，所以按竞品做法分页拉整个 JIT 商品列表，
    // 再按 productSkcId 建索引（整批只查若干次，不在每个 runItem 里查）。
    if (!options?.changePrice) return { skuRows: null };
    const rows = await fetchAllJitRows({ client, onPage: (p) => engine?.note?.(`预载 JIT 商品行 ${p.total} 条…`) });
    const map = new Map();
    for (const r of rows) {
      const skc = Number(r.productSkcId);
      if (Number.isFinite(skc)) map.set(skc, r);
    }
    return { skuRows: map, total: map.size };
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    const productSkcId = Number(item.payload?.productSkcId ?? item.payload?.skcId ?? item.key);
    if (!Number.isFinite(productSkcId) || productSkcId <= 0) {
      return { skipped: true, message: 'SKC 非法' };
    }

    const doClose = options?.closeJit !== false;
    const doChange = options?.changePrice === true;
    const changeType = Number(options?.changeType ?? 1);
    const changeValue = Number(options?.changeValue);
    if (!doClose && !doChange) return { skipped: true, message: '两个动作都是否，无事可做' };
    if (doChange && (!Number.isFinite(changeValue) || changeValue < 0)) {
      return { skipped: true, message: '改价必须填有效的改价数值' };
    }

    const closeBody = { productSkcIdList: [productSkcId] };

    // 改价：需要商品行 → SKU 列表（拿不到就跳过，不放行错的价）
    let adjustBody = null;
    let adjustSkipReason = null;
    if (doChange) {
      const row = preloaded?.skuRows?.get(productSkcId) ?? null;
      if (!row) {
        adjustSkipReason = '未预载到该 SKC 的商品行，跳过改价';
      } else {
        const skuAdjustList = buildSkuAdjustList({ row, changeType, changeValue });
        if (!skuAdjustList) {
          adjustSkipReason = '该 SKC 的 SKU 行里没有可用的 originSupplyPrice，跳过改价（未写任何价格）';
        } else {
          adjustBody = {
            adjustReason: 1,
            operateSource: 30,
            adjustItems: [{
              productName: '', productSkcId,
              productId: Number(row.productId),
              supplierId: row.supplierId ?? null,
              skuAdjustList,
            }],
          };
        }
      }
    }

    if (dryRun) {
      const parts = [];
      if (doClose) parts.push(`POST ${PATH_CLOSE_JIT} ${JSON.stringify(closeBody)}`);
      if (doChange) {
        parts.push(adjustBody
          ? `POST ${PATH_BATCH_ADJUST} ${JSON.stringify(adjustBody)}`
          : `改价：${adjustSkipReason}`);
      }
      return { ok: true, message: `演练：${parts.join(' ｜ ')}` };
    }

    const done = [];
    const skippedNotes = [];

    if (doClose) {
      await client.globalReq(PATH_CLOSE_JIT, closeBody, { method: 'POST' });
      done.push('已关闭 JIT');
    }
    if (doChange) {
      if (adjustBody) {
        await client.globalReq(PATH_BATCH_ADJUST, adjustBody, { method: 'POST' });
        done.push(`已发起改价（${adjustBody.adjustItems[0].skuAdjustList.length} 个 SKU）`);
      } else {
        skippedNotes.push(`改价跳过：${adjustSkipReason}`);
      }
    }

    const msg = [...done, ...skippedNotes].join('；');
    // 两个动作都没做成 → 记为跳过，而不是成功
    if (!done.length) return { skipped: true, message: msg || '无动作可执行' };
    return { ok: true, message: `${msg}（SKC ${productSkcId}）` };
  },
});
