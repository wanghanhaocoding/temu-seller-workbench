/**
 * SKU 图更新 · 顺序映射（纯函数，扩展与测试共用）
 *
 * 产品口径（2026-11-30 定）：
 *   ① 不从图里猜尺码 —— 由人排顺序；
 *   ② 按「尺码从小到大」依次对应：第 1 张图 → 最小尺码；
 *   ③ 页面提交要求**每档尺码都有图**，所以图不够时循环复用填满，但每一格要能看出是复用的
 *      （面板标 ⚠️），由人决定提交前要不要换。
 *
 * 为什么只解析 `cm` 标签：面板读的是后台尺码行的文字（`40cmX60cm`）。英寸只出现在
 * 「尺寸表图片」里面，那是服务端 carousel-order.mjs 的通用换算负责的事，这里不重复实现
 * 一套单位换算——两套实现必然漂移。
 *
 * 这个文件同时给浏览器（`window.__skuMap`）和 Node（`vm` 里跑，见 scripts/verify-sku-image.mjs）
 * 用，所以写成 UMD 风格、零依赖、无 DOM 引用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.__skuMap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 「40cmX60cm」「40CM×60CM」「40 cm x 60 cm」「40x60」都认；不认 "120cm" 这种单边写法。
  // 为什么单位可选：面板里行的 size 已经是归一化过的（`40x60`），再归一化一次必须幂等——
  // 之前要求必然带 cm，导致「已经归一化的值」被当成非法值丢掉，映射直接变 0 档。
  const CM_LABEL_RE = /^\s*(\d+(?:\.\d+)?)\s*(?:cm)?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(?:cm)?\s*$/i;

  /** 尺码标签 → `短x长` 厘米形式（如 "40x60"）；不是一档尺码就返回 null */
  function normalizeSize(text) {
    const m = String(text ?? '').match(CM_LABEL_RE);
    if (!m) return null;
    const a = Math.round(Number(m[1]));
    const b = Math.round(Number(m[2]));
    if (!a || !b || a === b) return null;
    return `${Math.min(a, b)}x${Math.max(a, b)}`;
  }

  /** 按短边升序（40x60 → 50x80 → 60x90 → 80x120） */
  function sortSizes(sizes) {
    return [...new Set((sizes ?? []).map(normalizeSize).filter(Boolean))].sort((x, y) => {
      const [xs, xl] = x.split('x').map(Number);
      const [ys, yl] = y.split('x').map(Number);
      return xs - ys || xl - yl;
    });
  }

  /**
   * 顺序映射：第 i 张图 → 第 i 档尺码。
   * @param {{sizes: string[], images: string[], fill?: 'all'|'strict'}} input
   * @returns {{sizes: string[], mapping: {size:string,url:string,index:number,reused:boolean}[],
   *            missing: string[], unused: string[], reusedCount: number, complete: boolean}}
   */
  function mapInOrder(input) {
    const { sizes, images, fill } = input || {};
    const ordered = sortSizes(sizes);
    const urls = (images ?? []).filter((u) => typeof u === 'string' && u.trim());
    const useAll = fill !== 'strict';

    const mapping = [];
    if (urls.length > 0) {
      const count = useAll ? ordered.length : Math.min(ordered.length, urls.length);
      for (let i = 0; i < count; i += 1) {
        const index = i % urls.length;
        mapping.push({ size: ordered[i], url: urls[index], index, reused: i >= urls.length });
      }
    }

    return {
      sizes: ordered,
      mapping,
      missing: ordered.slice(mapping.length),
      unused: urls.slice(Math.min(ordered.length, urls.length)),
      reusedCount: mapping.filter((m) => m.reused).length,
      complete: ordered.length > 0 && mapping.length === ordered.length,
    };
  }

  /** 回填步骤（扩展按顺序逐格执行，面板可据此标进度） */
  function buildFillSteps(plan) {
    if (!plan || !Array.isArray(plan.mapping)) return [];
    return plan.mapping.map((m, i) => ({
      order: i + 1,
      size: m.size,
      url: m.url,
      reused: m.reused === true,
      action: 'fill-size-row',
    }));
  }

  return { CM_LABEL_RE, normalizeSize, sortSizes, mapInOrder, buildFillSteps };
});
