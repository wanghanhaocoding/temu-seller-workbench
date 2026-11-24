/**
 * 抠图产物 → 淘金出海「生产图」的回填桥
 *
 * 链路：抠图出的 `data/cutout/out/<SKC>.png`  ← 主干 = 拉取时的 SKC ID（taojin-pull 的命名约定）
 *       → 从 `data/taojin/last/orders.json` 找出同一 SKC 的订单（内部 orderId + Temu SKU）
 *       → 上传图库（taojin-upload.uploadImage）→ 绑到订单生产图（bindProductionImages）
 *
 * 为什么单独一层：抠图任务不该知道淘金的接口细节，也不该在没人看着时写线上数据。
 * 所以这里默认 **dryRun**，只把「会绑哪几单」算出来，不写任何东西。
 *
 * 重要语义：**一张设计图常被多条订单共用**（实测 7 单共用 3 张图），所以一个 SKC
 * 可能对应多条订单，回填时要逐单绑，不是只绑第一条。
 */

import fs from 'node:fs';
import path from 'node:path';
import { LAST_PULL_DIR } from './taojin-pull.mjs';
import { uploadAndBind } from './taojin-upload.mjs';

/** 单个 SKC 一次最多回填多少单 —— 防止一次误触把几十单都改了 */
export const MAX_ORDERS_PER_SKC = 20;

/** 从产物文件名取 SKC 主干（`521299768929.png` → `521299768929`） */
export function skcFromOutFile(outFile) {
  return path.basename(String(outFile ?? '')).replace(/\.[^.]+$/, '').trim();
}

/**
 * 读最近一次拉取的 orders.json，找出该 SKC 对应的订单。
 * @returns {{ orderId: any, productSkuId: any, orderNo: string|null }[]}
 */
export function ordersForSkc(skcId, { pullDir = LAST_PULL_DIR } = {}) {
  const want = String(skcId ?? '').trim();
  if (!want) return [];
  const file = path.join(path.resolve(pullDir), 'orders.json');
  if (!fs.existsSync(file)) return [];
  let list;
  try {
    list = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const hit = list.filter((o) => String(o?.skcId ?? '').trim() === want);
  const seen = new Set();
  const out = [];
  for (const o of hit) {
    // 同一订单可能因多 SKU 重复出现：按 orderId 去重，但要保留它自己的 productSkuId
    const key = `${o.id}:${o.skuId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ orderId: o.id, productSkuId: o.skuId, orderNo: o.orderNo ?? null });
  }
  return out;
}

/**
 * 把一个抠图产物回填到淘金。
 *
 * @param {object} opts
 * @param {string} opts.outFile   抠图产物路径（如 data/cutout/out/521299768929.png）
 * @param {string} [opts.pullDir] 拉取目录（默认 data/taojin/last）
 * @param {boolean} [opts.dryRun] 默认 true —— 只算目标，不上传也不绑定
 * @param {number} [opts.maxOrders]
 * @returns {Promise<{skc:string, targets:object[], skipped:string|null, results:object[]}>}
 */
export async function pushCutoutToTaojin({
  outFile, pullDir = LAST_PULL_DIR, dryRun = true, maxOrders = MAX_ORDERS_PER_SKC,
} = {}) {
  const abs = path.resolve(String(outFile ?? ''));
  if (!fs.existsSync(abs)) throw new Error(`抠图产物不存在：${abs}`);
  const skc = skcFromOutFile(abs);
  let targets = ordersForSkc(skc, { pullDir });
  let skipped = null;
  if (!targets.length) {
    skipped = `orders.json 里没有 SKC ${skc} 的订单（可能这次不是从淘金拉的图，或拉取已过期）`;
  } else if (!targets.some((t) => t.orderId != null && t.productSkuId != null)) {
    skipped = `SKC ${skc} 的订单缺 orderId／Temu SKU，无法绑定`;
  } else {
    targets = targets.filter((t) => t.orderId != null && t.productSkuId != null).slice(0, maxOrders);
  }

  if (dryRun || skipped) return { skc, targets, skipped, results: [] };

  const results = [];
  for (const t of targets) {
    try {
      const r = await uploadAndBind({
        localPath: abs, orderId: t.orderId, productSkuId: t.productSkuId,
      });
      results.push({ ...t, ok: true, fileUrl: r.upload?.fileUrl ?? null, bind: r.bind });
    } catch (e) {
      results.push({ ...t, ok: false, error: e?.message ?? String(e) });
    }
  }
  return { skc, targets, skipped, results };
}

/** 给人看的一行摘要 */
export function summarize(result) {
  const { skc, targets, skipped, results } = result;
  if (skipped) return `SKC ${skc}：跳过 —— ${skipped}`;
  if (!results.length) return `SKC ${skc}：演练，将回填 ${targets.length} 单（${targets.map((t) => t.orderNo ?? t.orderId).join('、')}）`;
  const ok = results.filter((r) => r.ok).length;
  const fail = results.length - ok;
  return `SKC ${skc}：回填 ${results.length} 单，成功 ${ok}${fail ? `，失败 ${fail}（${results.find((r) => !r.ok)?.error ?? ''}）` : ''}`;
}
