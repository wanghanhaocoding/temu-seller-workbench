/**
 * 核价规则引擎（纯计算，不调写接口）
 *
 * 输入：模板 + 一条竞价记录
 * 输出：判定动作 + 理由
 *
 * 规则（推演自原工具「编辑模板」的字段）：
 *
 *   1. 找到该商品对应的尺码配置
 *   2. 若「建议价 ≥ 核价接受价」→ accept（接受）
 *   3. 否则：
 *      - 按策略降价：
 *         fixed   → 新价 = 当前价 - reduction
 *         percent → 新价 = 当前价 × (1 - reduction/100)
 *      - 若「新价 < 核价底价」→ reject（拒绝，降到底了）
 *      - 否则 → reduce（降价到 newPrice）
 *
 * 注意：这是「单次判定」。原工具还有「核价次数」，表示可重复尝试；
 * 这里按次数计算「可降价的轮数上限」，预演时展示首轮动作与最大可降幅度。
 */

/**
 * @param {object} template  模板（含 sizes）
 * @param {object} item      竞价记录（来自 listPriceComparing）
 * @returns {object}         判定结果
 */
export function decide(template, item) {
  const rec = item.recommendedPrice;   // 平台建议价
  const cur = item.supplierPrice;      // 当前售价

  const base = {
    priceComparingOrderId: item.priceComparingOrderId,
    productId: item.productId,
    goodsId: item.goodsId,
    supplierPrice: cur,
    recommendedPrice: rec,
  };

  // 缺数据
  if (rec == null || cur == null) {
    return { ...base, action: 'skip', reason: '缺少价格数据' };
  }

  // 找尺码配置（这里按「最小的尺码配置」兜底；实际匹配在调用方按 SKU 做）
  const sizeCfg = pickSize(template, item);
  if (!sizeCfg) {
    return { ...base, action: 'skip', reason: '模板里没有匹配的尺码配置' };
  }

  const { sizeName, acceptPrice, floorPrice, reduction, count } = sizeCfg;

  const common = { ...base, sizeName, acceptPrice, floorPrice, reduction, count };

  // 规则 2：建议价 ≥ 接受价 → 接受
  if (rec >= acceptPrice) {
    return {
      ...common,
      action: 'accept',
      targetPrice: rec,
      diff: rec - cur,
      reason: `建议价 ¥${fmt(rec)} ≥ 接受价 ¥${fmt(acceptPrice)}`,
    };
  }

  // 规则 3：降价
  const newPrice = applyReduction(cur, reduction, template.strategyType);
  const rounds = Math.max(1, Number(count) || 1);

  // 降到底了
  if (newPrice < floorPrice) {
    return {
      ...common,
      action: 'reject',
      targetPrice: null,
      diff: 0,
      reason: `建议价 ¥${fmt(rec)} < 接受价，降价后 ¥${fmt(newPrice)} < 底价 ¥${fmt(floorPrice)}`,
    };
  }

  // 检查能否在 count 轮内达到建议价
  let p = cur;
  let reached = false;
  let roundsUsed = 0;
  for (let i = 0; i < rounds; i++) {
    p = applyReduction(p, reduction, template.strategyType);
    roundsUsed++;
    if (p <= rec) { reached = true; break; }
    if (p < floorPrice) break;
  }

  return {
    ...common,
    action: 'reduce',
    targetPrice: newPrice,
    diff: newPrice - cur,
    rounds,
    roundsUsed,
    finalPrice: Math.max(p, floorPrice),
    reachRecommended: reached,
    reason: reached
      ? `建议价 ¥${fmt(rec)} < 接受价；降价 ${roundsUsed} 轮可达建议价`
      : `建议价 ¥${fmt(rec)} < 接受价；降价 ${rounds} 轮最低到 ¥${fmt(Math.max(p, floorPrice))}，仍高于建议价`,
  };
}

/** 按固定值或百分比降价 */
export function applyReduction(price, reduction, strategyType) {
  if (strategyType === 'percent') {
    return Math.max(0, Math.round(price * (1 - reduction / 100)));
  }
  return Math.max(0, price - reduction);
}

/**
 * 选尺码配置
 * 优先按记录的尺码名精确匹配；否则用第一个配置兜底
 */
function pickSize(template, item) {
  const sizes = template.sizes ?? [];
  if (!sizes.length) return null;
  const name = item.sizeName ?? item.specName ?? '';
  if (name) {
    const hit = sizes.find((s) => s.sizeName === name);
    if (hit) return hit;
  }
  return sizes[0];
}

/** 批量预演 */
export function preview(template, items) {
  const results = items.map((it) => decide(template, it));
  const summary = {
    total: results.length,
    accept: results.filter((r) => r.action === 'accept').length,
    reduce: results.filter((r) => r.action === 'reduce').length,
    reject: results.filter((r) => r.action === 'reject').length,
    skip: results.filter((r) => r.action === 'skip').length,
  };
  return { summary, results };
}

function fmt(cents) {
  return (Number(cents) / 100).toFixed(2);
}
