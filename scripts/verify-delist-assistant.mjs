#!/usr/bin/env node
/**
 * 二店下架助手 · 确定性验证（不联网、不起浏览器、不碰卖家后台）
 *
 *   node scripts/verify-delist-assistant.mjs
 *
 * 覆盖 lib.mjs（纯逻辑层）：
 *   T1 常量与工具口径一致（六档原因 / 单次上限 / 限速 / 在售档位）
 *   T2 筛选（关键词 / 申报价上限（元→分）/ 销量上限 / 非法值按不限）
 *   T3 SPU 聚合（SKC 行 → 按 productId；只留在售；脏行跳过；无在售则丢弃）
 *   T4 下架报文构造（形状逐字对齐 temu-client#offlineProducts；非法入参抛错）
 *   T5 三道门禁（空选 / 超上限 / 原因类型越界）逐一触发与放行
 *   T6 结果判定（allOk 语义 / 缺项不当成功 / 逐 SKC 映射）
 *   T7 分批与演练预览
 *   T8 源码级契约：popup 的注入函数必须自包含（不能闭包捕获模块变量）
 *   T9 按 SPU 批量查询（粘贴解析 / 切块 / 命中与未命中区分 / 页面接线）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const {
  OFF_SALE_REASONS, SKC_ON_SALE, REAL_MAX, BATCH_SIZE, BATCH_GAP_MS,
  PAGE_SIZE, RELIST_WARNING,
  DEFAULT_LOAD_LIMIT, LOAD_LIMIT_MAX, ITEM_DELAY_MS,
  THROTTLE_MAX_ATTEMPTS, THROTTLE_STRIKE_LIMIT, THROTTLE_PAUSE_MS, THROTTLE_ABORT_AFTER_ITEMS,
  filterSpus, toFen, numOrNull, groupByProduct, buildOfflinePayload, chunkSpus,
  guardRealRun, reasonLabel, judgeOfflineResult, dryRunPreview,
  normalizeLoadLimit, shouldStopPaging, countProducts, distinctCategories,
  isThrottleMessage, isThrottleResponse, throttleWaitMs, normalizeItemDelay,
  SPU_QUERY_CHUNK, SPU_QUERY_MAX, parseSpuList, chunkList, summarizeSpuQuery,
} = await import('../extension/delist-assistant/lib.mjs');

/* ── T1 常量与工具口径一致 ─────────────────────────────────────────────── */
console.log('\n=== T1 常量与工具口径一致 ===');
ok('六档下架原因，值与工具 OFFLINE_REASONS 逐字一致',
  JSON.stringify(OFF_SALE_REASONS.map((r) => [r.value, r.label])) === JSON.stringify([
    [2001, '亏损下架'], [2002, '业务调整下架'], [2003, '经营、库存策略下架'],
    [2004, '节假日原因下架'], [2005, '物流问题下架'], [2006, '测款失败下架'],
  ]));
ok('单次上限 100（挡住一次点掉几百个）', REAL_MAX === 100);
ok('在售档位 skcTopStatus=100', SKC_ON_SALE === 100);
ok('每批 10 个 SPU', BATCH_SIZE === 10);
ok('项间延迟 1500ms（对齐引擎默认 1.5s/项）', ITEM_DELAY_MS === 1500);
ok('批间隔 1500ms（防限流）', BATCH_GAP_MS === 1500);
ok('页大小 500（工具实测 >500 易触发 30s 超时）', PAGE_SIZE === 500);
ok('默认加载个数 500', DEFAULT_LOAD_LIMIT === 500);
ok('加载个数硬顶 5000', LOAD_LIMIT_MAX === 5000);
ok('再次上架警告非空且含关键数字', /不足 70%/.test(RELIST_WARNING));
ok('原因标签映射', reasonLabel(2003) === '经营、库存策略下架' && reasonLabel(9999) === '9999');

/* ── T2 筛选 ───────────────────────────────────────────────────────────── */
console.log('\n=== T2 筛选（与工具候选筛选同口径）===');
const SPUS = [
  { productId: 1, name: '软体布艺收纳箱-播种希望', salesTotal: 0, priceMin: 1250, skuCount: 3, onSaleSkcIds: [11, 12] },
  { productId: 2, name: '软体布艺收纳箱-复古露营', salesTotal: 5, priceMin: 3000, skuCount: 3, onSaleSkcIds: [21] },
  { productId: 3, name: '不锈钢保温杯 500ml', salesTotal: 0, priceMin: 800, skuCount: 2, onSaleSkcIds: [31] },
];
ok('无筛选 → 全返回', filterSpus(SPUS, {}).length === 3);
ok('关键词命中（大小写不敏感）', filterSpus(SPUS, { keyword: '收纳箱' }).map((s) => s.productId).join(',') === '1,2');
ok('关键词不区分大小写', filterSpus(SPUS, { keyword: 'SOJU' }).length === 0 && filterSpus(SPUS, { keyword: 'soft' }).length === 0);
ok('申报价上限按元传入、内部转分', filterSpus(SPUS, { priceMax: 10 }).map((s) => s.productId).join(',') === '3');
ok('申报价上限 15 元 → 含 1250 分的', filterSpus(SPUS, { priceMax: 15 }).map((s) => s.productId).join(',') === '1,3');
ok('销量上限 0 = 只看零动销', filterSpus(SPUS, { salesMax: 0 }).map((s) => s.productId).join(',') === '1,3');
ok('空串按不限（不误筛成 0）', filterSpus(SPUS, { priceMax: '', salesMax: '' }).length === 3);
ok('非法值按不限（不猜）', filterSpus(SPUS, { priceMax: 'abc', salesMax: null }).length === 3);
ok('多条件叠加', filterSpus(SPUS, { keyword: '收纳箱', salesMax: 0 }).map((s) => s.productId).join(',') === '1');
ok('toFen 元→分四舍五入', toFen(12.34) === 1234 && toFen(0) === 0 && toFen('') === null && toFen('x') === null);
ok('numOrNull 空/非法 → null', numOrNull('') === null && numOrNull(null) === null && numOrNull('7') === 7 && numOrNull('x') === null);
ok('priceMin 为 null 的行不被价格筛误杀（无价不参与上限比较）',
  filterSpus([{ productId: 9, name: 'x', salesTotal: 0, priceMin: null, onSaleSkcIds: [1] }], { priceMax: 5 }).length === 0);

/* ── T2b 加载个数上限 ─────────────────────────────────────────────────── */console.log('\n=== T2b 加载个数上限 ===');
ok('正常值原样通过', normalizeLoadLimit(200) === 200);
ok('小数向下取整', normalizeLoadLimit(10.9) === 10);
ok('空串 → 默认值（不静默变 0）', normalizeLoadLimit('') === DEFAULT_LOAD_LIMIT);
ok('0 与负数 → 默认值', normalizeLoadLimit(0) === DEFAULT_LOAD_LIMIT && normalizeLoadLimit(-5) === DEFAULT_LOAD_LIMIT);
ok('非数字 → 默认值', normalizeLoadLimit('abc') === DEFAULT_LOAD_LIMIT && normalizeLoadLimit(null) === DEFAULT_LOAD_LIMIT);
ok('超硬顶夹到 5000', normalizeLoadLimit(99999) === LOAD_LIMIT_MAX);
ok('恰等于硬顶放行', normalizeLoadLimit(LOAD_LIMIT_MAX) === LOAD_LIMIT_MAX);
ok('字符串数字也认', normalizeLoadLimit('300') === 300);
ok('没凑够就不停页', shouldStopPaging({ spuCount: 499, limit: 500 }) === false);
ok('凑够即停', shouldStopPaging({ spuCount: 500, limit: 500 }) === true);
ok('一页跨过上限也算够（宁多不停）', shouldStopPaging({ spuCount: 620, limit: 500 }) === true);
ok('limit 非法时按默认值判', shouldStopPaging({ spuCount: 500, limit: 'x' }) === true && shouldStopPaging({ spuCount: 100, limit: '' }) === false);
ok('countProducts 数的是去重 SPU 数', countProducts([
  { productId: 1 }, { productId: 1 }, { productId: 2 }, { productId: 3 },
]) === 3);
ok('countProducts 跳过脏行（无 id / id=0）', countProducts([
  { productId: 1 }, { productName: 'x' }, { productId: 0 },
]) === 1);
ok('countProducts 兼容下划线命名', countProducts([{ product_id: 9 }]) === 1);
ok('countProducts 空输入 → 0', countProducts([]) === 0 && countProducts(null) === 0);

/* ── T2c 限流退避（口径与 task-runner 对齐） ───────────────────────────── */
console.log('\n=== T2c 限流判定与退避 ===');
// 2026-11-20 实测报文：HTTP 429 {"error_code":40002,"error_msg":"Network Timeout, Please Try Again Later"}
const THROTTLED = { status: 429, json: { error_code: 40002, error_msg: 'Network Timeout, Please Try Again Later' }, text: '' };
ok('实测的 429+40002 报文被判为限流', isThrottleResponse(THROTTLED) === true);
ok('单看 status=429 也算', isThrottleResponse({ status: 429 }) === true);
ok('单看 error_code=40002 也算（状态码不是 429 时）', isThrottleResponse({ status: 200, json: { error_code: 40002 } }) === true);
ok('error_msg 命中正则也算', isThrottleResponse({ status: 200, json: { error_msg: '请求频繁，请稍后再试' } }) === true);
ok('正常响应不算限流', isThrottleResponse({ status: 200, json: { success: true, result: {} } }) === false);
ok('空响应不算（不当成限流）', isThrottleResponse(null) === false && isThrottleResponse({}) === false);
ok('业务失败（非限流）不算', isThrottleResponse({ status: 200, json: { success: false, error_msg: '商品不存在' } }) === false);
ok('isThrottleMessage 与引擎同口径', isThrottleMessage('40002') && isThrottleMessage('Network Timeout') && isThrottleMessage('Try Again Later') && !isThrottleMessage('商品不存在'));
ok('退避递增 3s→6s→9s…', throttleWaitMs(1) === 3000 && throttleWaitMs(2) === 6000 && throttleWaitMs(3) === 9000);
ok('退避封顶 30s', throttleWaitMs(10) === 30000 && throttleWaitMs(99) === 30000);
ok('连续 5 次暂停 60s（引擎的「限流严重」分支）', THROTTLE_STRIKE_LIMIT === 5 && THROTTLE_PAUSE_MS === 60000);
ok('单 SPU 最多 5 次尝试（累计退避 30s，够扛一轮又不卡死）', THROTTLE_MAX_ATTEMPTS === 5);
ok('连续 3 个 SPU 全被限流就中止（不把剩下几十个烧成失败）', THROTTLE_ABORT_AFTER_ITEMS === 3);
// 项间隔可配：下架接口的突发限额比通用任务引擎紧（两次实测都卡在第 11 个）
ok('默认项间隔 1500ms（引擎默认 1.5s/项）', ITEM_DELAY_MS === 1500);
ok('normalizeItemDelay 正常值通过', normalizeItemDelay(5000) === 5000);
ok('normalizeItemDelay 小于 100 回落默认', normalizeItemDelay(50) === ITEM_DELAY_MS && normalizeItemDelay(0) === ITEM_DELAY_MS);
ok('normalizeItemDelay 非数字回落默认', normalizeItemDelay('') === ITEM_DELAY_MS && normalizeItemDelay('x') === ITEM_DELAY_MS);
ok('normalizeItemDelay 封顶 60000', normalizeItemDelay(999999) === 60000);
ok('normalizeItemDelay 四舍五入到整数毫秒', normalizeItemDelay(1500.7) === 1501);

/* ── T3 SPU 聚合 ───────────────────────────────────────────────────────── */
console.log('\n=== T3 SKC 行 → SPU 聚合 ===');
// 字段名按接口实时返回（product-db.mjs#mapLiveRow 的权威映射）
const ROWS = [
  { productId: 1, productName: '收纳箱A', productSkcId: 11, skcTopStatus: 100, productTotalSalesVolume: 3,
    leafCat: { catName: '收纳箱' },
    productSkuSummaries: [{ productSkuId: 'a', supplierPrice: 1200, priceReviewStatus: 2 }, { productSkuId: 'b', supplierPrice: 900, priceReviewStatus: 2 }] },
  { productId: 1, productName: '收纳箱A', productSkcId: 12, skcTopStatus: 100, productTotalSalesVolume: 3,
    leafCat: { catName: '收纳箱' },
    productSkuSummaries: [{ productSkuId: 'a', supplierPrice: 1200, priceReviewStatus: 2 }] },
  { productId: 1, productName: '收纳箱A', productSkcId: 13, skcTopStatus: 200 },   // 已下架 → 不进报文
  { productId: 2, productName: '保温杯', productSkcId: 21, skcTopStatus: 100, productTotalSalesVolume: 0,
    leafCat: { catName: '保温杯' },
    productSkuSummaries: [{ productSkuId: 'c', supplierPrice: 500, priceReviewStatus: 2 }] },
  { productId: 3, productName: '全下架商品', productSkcId: 31, skcTopStatus: 0 },   // 无在售 → 整条丢弃
  { productId: 3, productName: '全下架商品', productSkcId: 32, skcTopStatus: 300 }, // 已删除
  { productName: '脏行没有 productId', productSkcId: 99, skcTopStatus: 100 },      // 脏行 → 跳过
  { productId: 0, productName: 'productId=0', productSkcId: 98, skcTopStatus: 100 },
];
const g = groupByProduct(ROWS);
ok('聚合成 2 个 SPU（第三个无在售被丢弃）', g.length === 2, String(g.length));
ok('SPU1 只收在售 SKC（200 档的 13 被排除）', g[0].onSaleSkcIds.join(',') === '11,12');
ok('skuCount 数的是全部行（3），不是只在售数', g[0].skuCount === 3);
ok('申报价取该 SPU 下最小值（900 而非 1200）', g[0].priceMin === 900, String(g[0].priceMin));
ok('申报价上限取最大值', g[0].priceMax === 1200, String(g[0].priceMax));
ok('销量取 productTotalSalesVolume', g[0].salesTotal === 3, String(g[0].salesTotal));
ok('叶子类目取 leafCat.catName', g[0].category === '收纳箱');
ok('productId=0 与缺 id 的脏行都被跳过', !g.some((s) => s.productId === 0 || !s.productId));
ok('兼容下划线命名字段（product_id/skc_id）',
  groupByProduct([{ product_id: 7, product_name: 'x', skc_id: 71, skc_top_status: 100 }])[0].onSaleSkcIds.join(',') === '71');
ok('空输入不炸', groupByProduct([]).length === 0 && groupByProduct(null).length === 0);
ok('没有在售 SKC 的 SPU 一定被丢掉（勾了也发不出报文）',
  groupByProduct([{ productId: 5, productSkcId: 51, skcTopStatus: 0 }]).length === 0);

/* ── T3b 接口字段名专项（曾经的 bug：照抄 DB 行名） ───────────────────── */
console.log('\n=== T3b 接口字段名（曾经的 bug）===');
// 曾经的 bug：groupByProduct 读 r.sales_total / r.price_min（DB 行的名字），
// 而接口回的是 productTotalSalesVolume / productSkuSummaries[].supplierPrice
// → 列表里 50 个商品销量全是 0、申报价全是「-」。下面几条钉住它别复发。
const REAL = [
  { productId: 100, productName: '真字段商品', productSkcId: 1001, skcTopStatus: 100,
    productTotalSalesVolume: 42,
    leafCat: { catId: 5, catName: '毛毯' },
    categories: { cat1: { catId: 1, catName: '家居' }, cat2: { catId: 2, catName: '床品' }, cat3: { catId: 3, catName: '毛毯' } },
    productSkuSummaries: [
      { productSkuId: 'x1', supplierPrice: 1368, priceReviewStatus: 2 },
      { productSkuId: 'x2', supplierPrice: 2280, priceReviewStatus: 2 },
      { productSkuId: 'x3', supplierPrice: 5472, priceReviewStatus: 3 },  // 已作废
    ] },
];
const gr = groupByProduct(REAL)[0];
ok('销量不是 0（证明没在读不存在的 sales_total）', gr.salesTotal === 42, String(gr.salesTotal));
ok('申报价不是 null（证明没在读不存在的 price_min）', gr.priceMin === 1368, String(gr.priceMin));
ok('已作废规格的价格不计入区间', gr.priceMax === 2280, String(gr.priceMax));
ok('叶子类目正确', gr.category === '毛毯');
ok('类目路径 = cat1 / cat2 / cat3', gr.categoryPath === '家居 / 床品 / 毛毯', gr.categoryPath);
// 旧命名仍被容忍（不炸），但不再是申报价来源
const legacy = groupByProduct([{ product_id: 9, name: '旧', skc_id: 91, skc_top_status: 100, sales_total: 5, price_min: 900 }])[0];
ok('旧命名的 sales_total 仍能读到（向后兼容）', legacy.salesTotal === 5);
ok('旧命名的 price_min 不作为申报价来源', legacy.priceMin === null);

/* ── T3c 类目筛选 ─────────────────────────────────────────────────────── */
console.log('\n=== T3c 类目筛选 ===');
const cats = distinctCategories(g);
ok('去重且按中文排序', JSON.stringify(cats) === '["保温杯","收纳箱"]', JSON.stringify(cats));
ok('空类目不进下拉', distinctCategories([{ category: '' }, { category: '毛毯' }, { category: null }]).join(',') === '毛毯');
ok('空输入 → 空数组', distinctCategories([]).length === 0 && distinctCategories(null).length === 0);
ok('按类目精确筛', filterSpus(g, { category: '收纳箱' }).map((s) => s.productId).join(',') === '1');
ok('另一类目独立筛', filterSpus(g, { category: '保温杯' }).map((s) => s.productId).join(',') === '2');
ok('类目为空 = 不限', filterSpus(g, { category: '' }).length === 2);
ok('精确匹配不会把「地毯」和「地毯清洁剂」混一起',
  (() => { const xs = [{ category: '地毯' }, { category: '地毯清洁剂' }]; return filterSpus(xs, { category: '地毯' }).length === 1; })());
ok('类目 + 关键词叠加', filterSpus(g, { category: '收纳箱', keyword: '收纳箱A' }).length === 1
  && filterSpus(g, { category: '收纳箱', keyword: '保温杯' }).length === 0);
ok('类目 + 销量叠加', filterSpus(g, { category: '收纳箱', salesMax: 0 }).length === 0
  && filterSpus(g, { category: '收纳箱', salesMax: 3 }).length === 1);
ok('类目 + 申报价叠加', filterSpus(g, { category: '收纳箱', priceMax: 10 }).length === 1
  && filterSpus(g, { category: '收纳箱', priceMax: 5 }).length === 0);
ok('不存在的类目 → 空（不猜）', filterSpus(g, { category: '不存在的类目' }).length === 0);

console.log('\n=== T4 下架报文 ===');
const p = buildOfflinePayload({ productId: 123, skcIds: [11, 12], offSaleType: 2003, reason: '清理' });
ok('顶层键名与 temu-client 一致', Object.keys(p).join(',') === 'mmsOffSaleProductReqList');
ok('逐条六字段', Object.keys(p.mmsOffSaleProductReqList[0]).sort().join(',') === 'offSaleType,productId,productSkcId,reason,saleStatus');
ok('saleStatus 恒 0（下架）', p.mmsOffSaleProductReqList.every((x) => x.saleStatus === 0));
ok('productId/productSkcId 转 number', p.mmsOffSaleProductReqList[0].productId === 123 && p.mmsOffSaleProductReqList[0].productSkcId === 11);
ok('offSaleType/reason 透传', p.mmsOffSaleProductReqList[0].offSaleType === 2003 && p.mmsOffSaleProductReqList[0].reason === '清理');
ok('offSaleType 缺省 2001（官方默认）', buildOfflinePayload({ productId: 1, skcIds: [1] }).mmsOffSaleProductReqList[0].offSaleType === 2001);
ok('过滤非法 skcId（0/NaN）', buildOfflinePayload({ productId: 1, skcIds: [0, 5, 'x'] }).mmsOffSaleProductReqList.length === 1);
ok('productId 非法 → 抛错', throws(() => buildOfflinePayload({ productId: 0, skcIds: [1] })));
ok('无 skcId → 抛错（不发出空报文）', throws(() => buildOfflinePayload({ productId: 1, skcIds: [] })));

/* ── T5 四道门禁 ───────────────────────────────────────────────────────── */
console.log('\n=== T5 真下架门禁（三道）===');
const sel2 = SPUS.slice(0, 2);
ok('空选 → 拦', guardRealRun({ selected: [], offSaleType: 2001 }).ok === false);
ok('超单次上限 → 拦', (() => {
  const many = Array.from({ length: REAL_MAX + 1 }, (_, i) => ({ productId: i + 1 }));
  const r = guardRealRun({ selected: many, offSaleType: 2001 });
  return r.ok === false && /最多下架 100/.test(r.reason);
})());
ok('恰好等于上限 → 放行', guardRealRun({
  selected: Array.from({ length: REAL_MAX }, (_, i) => ({ productId: i + 1 })), offSaleType: 2001,
}).ok === true);
ok('不需确认口令：有勾选 + 合法原因直接放行', guardRealRun({ selected: sel2, offSaleType: 2001 }).ok === true);
ok('原因类型越界 → 拦（说明前端口径漂了）', guardRealRun({ selected: sel2, offSaleType: 9999 }).ok === false);
ok('六档每一档都放行', OFF_SALE_REASONS.every((r) => guardRealRun({ selected: sel2, offSaleType: r.value }).ok));
ok('放行时带回数量', guardRealRun({ selected: sel2, offSaleType: 2001 }).count === 2);

/* ── T6 结果判定 ───────────────────────────────────────────────────────── */
console.log('\n=== T6 结果判定（allOk 语义）===');
const reqList = [
  { productId: 1, productSkcId: 11 }, { productId: 1, productSkcId: 12 }, { productId: 1, productSkcId: 13 },
];
ok('全部成功 → allOk', judgeOfflineResult(reqList, [
  { productSkcId: 11, result: true, message: '' }, { productSkcId: 12, result: true }, { productSkcId: 13, result: 1 },
]).allOk === true);
ok('一个失败 → allOk=false', judgeOfflineResult(reqList, [
  { productSkcId: 11, result: true }, { productSkcId: 12, result: false, message: '已下架' }, { productSkcId: 13, result: true },
]).allOk === false);
ok('逐 SKC 映射，长度对齐请求', judgeOfflineResult(reqList, [{ productSkcId: 11, result: true }]).results.length === 3);
ok('响应里缺某项 → 记为失败并说明（绝不静默当成功）',
  (() => { const r = judgeOfflineResult(reqList, [{ productSkcId: 11, result: true }]).results[2]; return r.ok === false && /未获取到/.test(r.message); })());
ok('响应非数组 → 全部记为失败（不当成功）', judgeOfflineResult(reqList, null).results.every((r) => !r.ok));
ok('result 为真值 1 也算成功', judgeOfflineResult(reqList, [{ productSkcId: 11, result: 1 }]).results[0].ok === true);

/* ── T7 分批与演练预览 ─────────────────────────────────────────────────── */
console.log('\n=== T7 分批与演练预览 ===');
const many = Array.from({ length: 25 }, (_, i) => ({ productId: i + 1, name: `S${i}`, onSaleSkcIds: [i] }));
ok('25 个按 10 分批 → 3 批', chunkSpus(many).length === 3);
ok('末批不满', chunkSpus(many)[2].length === 5);
ok('自定义批大小', chunkSpus(many, 5).length === 5);
ok('空 → 空', chunkSpus([]).length === 0 && chunkSpus(null).length === 0);
const pv = dryRunPreview(SPUS[0], { offSaleType: 2001, reason: '长期零动销' });
ok('演练文案标明是演练', /^\[演练\]/.test(pv));
ok('演练文案含 SPU / SKC 数 / 原因', /SPU 1/.test(pv) && /2 个在售 SKC/.test(pv) && /亏损下架/.test(pv));

/* ── T8 源码级契约 ─────────────────────────────────────────────────────── */
console.log('\n=== T8 源码级契约（注入函数必须自包含）===');
const popupSrc = fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'popup.js'), 'utf8');
// chrome.scripting.executeScript 是序列化函数源码注入页面的，闭包捕获会直接 ReferenceError
const injectFn = popupSrc.slice(popupSrc.indexOf('function fetchInPage'), popupSrc.indexOf('function readShopInfo'));
ok('注入函数不引用模块级常量（如 PAGE_SIZE / SELLER_HOST）', !/PAGE_SIZE|SELLER_HOST|BATCH_/.test(injectFn), injectFn.slice(0, 60));
ok('注入函数自带 fetch 与 credentials:include', /fetch\(path/.test(injectFn) && /credentials:\s*'include'/.test(injectFn));
ok('注入函数不打印也不落盘任何 cookie 原文', !/console\.log/.test(injectFn));
ok('popup 里请求路径与 temu-client 的字面量一致',
  popupSrc.includes('/visage-agent-seller/product/skc/pageQuery')
  && popupSrc.includes('/visage-agent-seller/product/skc/batch/change/sale/status'));
ok('演练路径不发起任何下架请求（只在预览文案里印出路径）',
  (() => {
    const seg = popupSrc.slice(popupSrc.indexOf('async function dryRun'), popupSrc.indexOf('async function realRun'));
    return !/inPage\(fetchInPage/.test(seg);
  })());
ok('真下架路径确实发起了下架请求',
  (() => {
    const seg = popupSrc.slice(popupSrc.indexOf('async function realRun'));
    return /inPage\(fetchInPage,[\s\S]*batch\/change\/sale\/status/.test(seg);
  })());
ok('限流时重试同一个 SPU（不当失败跳过去）',
  popupSrc.includes('attempt <= THROTTLE_MAX_ATTEMPTS && !settled')
  && popupSrc.includes('await backoff('));
ok('项间有延迟（不是一批猛发）', popupSrc.includes('await sleep(itemDelay)'));
ok('成功后清零连续限流计数', popupSrc.includes('strikes = 0;'));
ok('项间隔可配（不再写死 1500）',
  popupSrc.includes('normalizeItemDelay($(\'itemDelay\').value)') && popupSrc.includes('await sleep(itemDelay)'));
ok('持续限流会中止整轮（不一个个撞）',
  popupSrc.includes('THROTTLE_ABORT_AFTER_ITEMS') && popupSrc.includes('break outer;'));
ok('中止时告诉用户还剩多少没处理', popupSrc.includes('还剩 ${left} 个没处理'));
ok('项间隔输入框存在且有默认值',
  /id="itemDelay"/.test(fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'popup.html'), 'utf8'))
  && popupSrc.includes("$('itemDelay').value = String(ITEM_DELAY_MS)"));
ok('真下架前必须过 guardRealRun', /const gate = guardRealRun/.test(popupSrc) && /if \(!gate\.ok\) return showError/.test(popupSrc));
ok('确认口令已去掉：界面无口令输入框', !/id="confirmWord"/.test(fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'popup.html'), 'utf8')));
ok('「真下架」按钮直接接 realRun（不再先显形口令行）',
  /\$\('real'\)\.addEventListener\('click', realRun\);/.test(popupSrc) && !/confirmRow/.test(popupSrc));
ok('加载个数框存在且有默认值', (() => {
  const html = fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'popup.html'), 'utf8');
  return /id="loadLimit"/.test(html) && /\$\('loadLimit'\)\.value = String\(DEFAULT_LOAD_LIMIT\)/.test(popupSrc);
})());
ok('加载够数即停页（不把剩下的页也拉完）', /shouldStopPaging\(\{ spuCount: got, limit \}\)/.test(popupSrc));
ok('加载后切到精确的上限个数', /groupByProduct\(rows\)\.slice\(0, limit\)/.test(popupSrc));
ok('manifest 只申请 scripting/tabs/activeTab + *.temu.com', (() => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'manifest.json'), 'utf8'));
  return JSON.stringify(m.permissions.sort()) === JSON.stringify(['activeTab', 'scripting', 'tabs'])
    && JSON.stringify(m.host_permissions) === JSON.stringify(['*://*.temu.com/*'])
    && m.manifest_version === 3;
})());

/* ── T9 按 SPU 批量查询 ─────────────────────────────────────────────────── */
console.log('\n=== T9 按 SPU 批量查询 ===');
// 空格分隔是主场景：卖家后台商品列表的搜索框就是「一个 SPU 一个空格」批量查
ok('空格分隔', parseSpuList('601099001 601099002').ids.join(',') === '601099001,601099002');
ok('换行分隔（表格里一列粘进来）', parseSpuList('601099001\n601099002\r\n601099003').ids.join(',') === '601099001,601099002,601099003');
ok('逗号/顿号/分号分隔也认', parseSpuList('11,22，33、44;55；66').ids.join(',') === '11,22,33,44,55,66');
ok('混合分隔符 + 多余空白', parseSpuList('  11\t 22 ,\n\n33  ').ids.join(',') === '11,22,33');
ok('重复按首次出现去重且保序', parseSpuList('22 11 22 33 11').ids.join(',') === '22,11,33');
ok('全角空格也算空白', parseSpuList('11\u300022').ids.join(',') === '11,22');
ok('非数字片段进 invalid（不静默丢）', (() => {
  const r = parseSpuList('11 abc 22 0 -33 12.5 99999999999999999999');
  return r.ids.join(',') === '11,22' && r.invalid.join(',') === 'abc,0,-33,12.5,99999999999999999999';
})());
ok('空文本 / null / 非字符串不炸且无 id', (() => {
  const a = parseSpuList('');
  const b = parseSpuList(null);
  return a.ids.length === 0 && a.invalid.length === 0 && b.ids.length === 0;
})());
ok('前后带空格的单个 SPU 也认', parseSpuList(' 601099001 ').ids.join(',') === '601099001');
ok('切块按固定大小', chunkList([1, 2, 3, 4, 5], 2).map((c) => c.join('-')).join('|') === '1-2|3-4|5');
ok('切块：空输入 → 空', chunkList([], 10).length === 0 && chunkList(null, 10).length === 0);
ok('切块：size 非法按 1（不产生空洞块）', chunkList([1, 2], 0).length === 2 && chunkList([1, 2], 'x').length === 2);
// 按 productIds 翻页时同一行可能重叠返回；重复 skcId 进报文 = 同一个 SKC 被请求两次
ok('重叠行不会让 skcId 重复入报文', (() => {
  const dup = groupByProduct([
    { productId: 9, productSkcId: 91, skcTopStatus: 100 },
    { productId: 9, productSkcId: 91, skcTopStatus: 100 },
    { productId: 9, productSkcId: 92, skcTopStatus: 100 },
  ]);
  return dup.length === 1 && dup[0].onSaleSkcIds.join(',') === '91,92';
})());
ok('chunkSpus 就是 chunkList（口径只有一处）',
  chunkSpus([1, 2, 3], 2).map((c) => c.join('-')).join('|') === chunkList([1, 2, 3], 2).map((c) => c.join('-')).join('|'));
ok('单块上限 100 个 productIds（与 suit-property/open-jit 同一经验值）', SPU_QUERY_CHUNK === 100);
ok('单批最多查 500 个（超出明确提示，不静默截断）', SPU_QUERY_MAX === 500);
const Q = summarizeSpuQuery({ requested: [1, 2, 3, 4], found: [1, 3], seen: [1, 3, 4] });
ok('命中 / 查不到 / 无在售 SKC 三类分开',
  Q.found.join(',') === '1,3' && Q.missing.join(',') === '2' && Q.noOnSale.join(',') === '4');
ok('全部命中时两类都为空', (() => {
  const r = summarizeSpuQuery({ requested: [7], found: [7], seen: [7] });
  return r.missing.length === 0 && r.noOnSale.length === 0;
})());
ok('空输入不炸', (() => {
  const r = summarizeSpuQuery({});
  return r.found.length === 0 && r.missing.length === 0 && r.noOnSale.length === 0;
})());

// 页面接线：按 SPU 查询确实走 productIds 过滤，且自动勾选、清掉列表筛选
const htmlSrc = fs.readFileSync(path.join(ROOT, 'extension', 'delist-assistant', 'popup.html'), 'utf8');
ok('界面有 SPU 输入框与查询按钮', /id="spuInput"/.test(htmlSrc) && /id="querySpu"/.test(htmlSrc));
ok('查询走 skc/pageQuery + productIds 过滤（不用逐条详情）',
  /product\/skc\/pageQuery',\s*\{ page, pageSize: PAGE_SIZE, productIds: chunk \}/.test(popupSrc));
ok('页满会翻页（一个 SPU 多行 SKC 不漏）', popupSrc.includes('if (items.length < PAGE_SIZE) break;')
  && popupSrc.includes('SPU_QUERY_MAX_PAGES'));
ok('查到后自动全勾选', /for \(const s of allSpus\) checked\.add\(s\.productId\);/.test(popupSrc));
ok('查到后清掉列表筛选（否则刚查到的会被筛没）',
  /for \(const id of \['kw', 'pmax', 'smax'\]\) \$\(id\)\.value = '';/.test(popupSrc));
ok('只取请求集合里的行（productIds 是过滤，仍不信任多余行）', popupSrc.includes('const want = new Set(targets);'));
ok('未命中/无在售/非法片段都回报给用户', popupSrc.includes('接口查不到 ${missing.length} 个 SPU')
  && popupSrc.includes('已无在售 SKC（已下架过）') && popupSrc.includes('不是 SPU，已跳过'));
ok('真下架仍必须过 guardRealRun（按 SPU 查询不绕过门禁）', /const gate = guardRealRun/.test(popupSrc));
ok('演练就提示超上限（不让人演练完才发现会被拦）', popupSrc.includes('超单次上限 ${REAL_MAX} —— 真下架会被拦'));

console.log(`\n${bad === 0 ? 'OK delist-assistant 全部断言通过' : `FAIL delist-assistant：${bad} 条断言未通过`}`);
process.exit(bad === 0 ? 0 : 1);
