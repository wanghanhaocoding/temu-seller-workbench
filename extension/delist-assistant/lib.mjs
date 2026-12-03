/**
 * Temu 下架助手 · 纯逻辑（不绑定店铺，任意卖家后台可用）
 *
 * 为什么单独一个文件：弹窗 UI（popup.js，跑在浏览器里）和离线验证脚本
 * （scripts/verify-delist-assistant.mjs，跑在 Node 里）都要用同一套判定。
 * 放两份必然漂移，而这里的判定错一个就是「下错商品」—— 所以必须单一真相源。
 *
 * 本文件**不碰 chrome.*、不碰 DOM、不碰 fetch**，只做数据变换与判定，
 * 因此可以直接被 Node import 做断言。
 *
 * 与工具里「下架商品」任务（server/offline-task.mjs）的关系：
 *   同一套接口、同一套筛选口径、同一套安全语义，只是一个跑在工具里、一个跑在浏览器里。
 *   改任一边的口径，另一边要同步 —— 这也是要写 verify 的原因。
 */

/* ── 常量 ──────────────────────────────────────────────────────────────── */

/** 下架原因六档（与 server/offline-task.mjs 的 OFFLINE_REASONS 逐字一致） */
export const OFF_SALE_REASONS = [
  { value: 2001, label: '亏损下架' },
  { value: 2002, label: '业务调整下架' },
  { value: 2003, label: '经营、库存策略下架' },
  { value: 2004, label: '节假日原因下架' },
  { value: 2005, label: '物流问题下架' },
  { value: 2006, label: '测款失败下架' },
];

/** 在售档位（skcTopStatus=100；与 server/product-sync-core.mjs 的 SALE_STATUS 对齐） */
export const SKC_ON_SALE = 100;

/** 单次真下架的 SPU 上限（挡住「一次点掉几百个」） */
export const REAL_MAX = 100;

/** 每批之间的间隔（毫秒）。卖家后台对批量写有限流，冲太猛会整批失败 */
export const BATCH_GAP_MS = 1500;

/** 每批多少个 SPU */
export const BATCH_SIZE = 10;

/**
 * 项间延迟（毫秒）。
 * 为什么必须是 1500：通用任务引擎的默认节奏就是 1.5s/项 + 15s/20 项，那是实测调出来的
 * （不限速会被打到 40002）。插件原来只有批间 1.5s、项间 0，等于快了近 10 倍 ——
 * 实测连成功 11 个后就全程 429。
 */
export const ITEM_DELAY_MS = 1500;

/**
 * 归一化「项间隔」。可配 —— 下架接口的突发限额比通用任务引擎紧
 * （实测 1.5s/项连发 11 个就被 40002 打死，两次都一样），
 * 所以把这个数值交给使用者调，而不是写死一个不适用的默认值。
 * 非法值回落 1500（引擎默认），夹到 100..60000。
 */
export function normalizeItemDelay(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 100) return ITEM_DELAY_MS;
  return Math.min(60000, Math.round(n));
}

/** 页大小。接口上限 1000，但工具实测 500 最稳（>500 易触发 30s 超时） */
export const PAGE_SIZE = 500;

/* ── 限流退避（口径与 server/task-runner.mjs 逐字对齐） ─────────────────── */

/**
 * 限流判定。与引擎的 isThrottle 同一正则（引擎实测：不限速会被打到 40002）。
 * 既判报文文本，也判 HTTP 状态与 body 里的 error_code —— 插件的 fetch 不抛异常，
 * 429 是作为正常响应回来的，所以必须连状态一起看。
 */
export function isThrottleMessage(msg) {
  return /40002|Network Timeout|Try Again Later|频繁|频率|frequent/i.test(String(msg ?? ''));
}

export function isThrottleResponse(res) {
  if (!res) return false;
  if (res.status === 429) return true;
  const code = res.json?.error_code ?? res.json?.errorCode;
  if (Number(code) === 40002) return true;
  return isThrottleMessage(res.json?.error_msg ?? res.text ?? '');
}

/**
 * 递增退避：第 n 次连续限流等 min(30000, 3000*n) 毫秒。与引擎 backoffForThrottle 一致。
 */
export function throttleWaitMs(strikes) {
  return Math.min(30000, 3000 * Math.max(1, Number(strikes) || 1));
}

/** 连续这么多次限流后，额外暂停 60 秒并把计数清零（引擎的「限流严重」分支） */
export const THROTTLE_STRIKE_LIMIT = 5;
export const THROTTLE_PAUSE_MS = 60000;

/**
 * 连续多少个 SPU 全是限流失败就中止整轮。
 *
 * 为什么需要：实测封锁窗口比累计退避（30s）长 —— 第 12 个 SPU 试 5 次
 * （等 3+6+9+12s）仍 429，紧接着第 13 个又被挡。这时候继续跑只是
 * 把剩下几十个全烧成失败，不如停下来让人工等一会儿再跑。
 * 引擎那边是「项目内无人值守，退避后继续」；插件是**有人盯着**，
 * 语义不同，所以这里选中止而不是硬扛。
 */
export const THROTTLE_ABORT_AFTER_ITEMS = 3;

/**
 * 单个 SPU 最多尝试几次。引擎的项内重试是 maxRetry=2（共 3 次），但那是给「抛异常」用的；
 * 插件的 429 是正常响应、且这个 SPU 确实还没下架成功，所以多给几次 ——
 * 5 次尝试的累计退避 3+6+9+12 = 30s，够扛过一轮限流又不至于卡死。
 */
export const THROTTLE_MAX_ATTEMPTS = 5;

/** 默认一次加载多少个 SPU。在售常近万，全拉既慢又没必要 */
export const DEFAULT_LOAD_LIMIT = 500;
/** 加载个数硬顶，挡住误输天文数字导致长时间拉取 */
export const LOAD_LIMIT_MAX = 5000;

/**
 * 再次上架的成功率警告。数字来自 server/offline-task.mjs 的实测教训注释，
 * 必须原样展示 —— 这是用户做决定前唯一该知道的风险。
 */
export const RELIST_WARNING = '下架后再次上架成功率随时间下降，即便立即尝试部分地区也不足 70%。';

/* ── 筛选（与工具下架任务的候选筛选同口径） ────────────────────────────── */

/**
 * 按条件筛 SPU。
 *
 * @param {object[]} spus   groupByProduct 的输出
 * @param {object} f        { keyword, priceMax, salesMax, category }
 *        keyword   商品名包含（大小写不敏感；空 = 不限）
 *        priceMax  申报价上限（**元**，内部 ×100 转分；null/'' = 不限）
 *        salesMax  销量上限（0 = 只看零动销；null/'' = 不限）
 *        category  叶子类目名，**精确相等**（空 = 不限）
 *                  为什么精确而不包含：类目名是平台枚举，包含匹配会把
 *                  「地毯」和「地毯清洁剂」混在一起，选起来反而更难挑。
 */
export function filterSpus(spus, f = {}) {
  const kw = String(f.keyword ?? '').trim().toLowerCase();
  const priceMax = toFen(f.priceMax);
  const salesMax = numOrNull(f.salesMax);
  const cat = String(f.category ?? '').trim();
  return (spus ?? []).filter((s) => {
    if (kw && !String(s.name ?? '').toLowerCase().includes(kw)) return false;
    if (cat && String(s.category ?? '') !== cat) return false;
    if (priceMax != null && !(s.priceMin != null && s.priceMin <= priceMax)) return false;
    if (salesMax != null && !(Number(s.salesTotal) <= salesMax)) return false;
    return true;
  });
}

/** 元 → 分。非法值返回 null（不限），不猜 */
export function toFen(yuan) {
  if (yuan === '' || yuan == null) return null;
  const n = Number(yuan);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/** 数字或 null（空串/非法 → null = 不限） */
export function numOrNull(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* ── 加载个数上限 ─────────────────────────────────────────────────────── */

/**
 * 归一化「最多加载多少个 SPU」。
 *
 * 为什么不让它为空/无限：在售商品常近万（工具同步实测约 9900 条），全拉要几十页、
 * 几十秒，而绝大多数时候你只想处理眼前这批。所以必须有个数，且夹在 1..LOAD_LIMIT_MAX。
 * 非法/越界一律回落到默认值 —— 不猜、不静默改成 0（0 会变成「什么都加载不到」）。
 */
export function normalizeLoadLimit(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LOAD_LIMIT;
  return Math.min(LOAD_LIMIT_MAX, Math.floor(n));
}

/** 分页中判断该不该停：拿到的去重 SPU 数已达上限就停（不必把剩下的页也拉完） */
export function shouldStopPaging({ spuCount, limit }) {
  return spuCount >= normalizeLoadLimit(limit);
}

/** 累计行里去重后的 SPU 数（分页过程中用，避免把整批拉完才知道够了） */
export function countProducts(rows) {
  const s = new Set();
  for (const r of rows ?? []) {
    const pid = Number(r.productId ?? r.product_id);
    if (Number.isFinite(pid) && pid > 0) s.add(pid);
  }
  return s.size;
}

/* ── SKC 行 → SPU 分组 ─────────────────────────────────────────────────── */

/** SKU 申报价审核状态：3 = 已作废。作废规格的价格仍在列表接口里返回，
 *  混进申报价区间会把上限抬高（实测 49580487564 的 price_max 因此成了 ¥35.75，
 *  而真正有效期是 ¥12.94~¥14.92）—— 所以必须剔掉。 */
export const SKU_REVIEW_INVALID = 3;

/**
 * 把接口返回的 SKC 行按 productId 聚合成 SPU。
 *
 * 为什么必须聚合：接口 `skc/pageQuery` 回的是 **SKC 级**行（一行一个 skcId），
 * 而「下架商品」在卖家语义里是 SPU 级（一次下架该 SPU 下全部在售 SKC）。
 * 不聚合就会出现「同一个商品出现 N 行、勾一行只下一个 SKC」的困惑。
 *
 * 字段名全部对齐 `server/product-db.mjs#mapLiveRow`（实时行的权威映射）：
 *   销量   → productTotalSalesVolume（不是 sale_count，那是采集侧的名字）
 *   申报价 → productSkuSummaries[].supplierPrice，剔掉已作废（priceReviewStatus===3）的
 *   类目   → leafCat.catName / categories.cat1..cat3.catName
 * 早期版本照抄了 DB 行的名字（sales_total / price_min），导致列表里销量全是 0、
 * 申报价全是「-」—— 已按实时字段修正。
 *
 * 只保留**在售** SKC：已下架/已删除的 skcId 不该进下架报文（接口会报错，
 * 而且会把「无可下架」伪装成「下架失败」）。
 *
 * @param {object[]} rows 接口 pageItems
 */
export function groupByProduct(rows) {
  const map = new Map();
  // 同一 skcId 可能因分页重叠出现两次（按 productIds 查询翻页时尤为可能）——
  // 重复的 skcId 进报文会让同一个 SKC 被请求两次（结果也是两条），必须去重
  const skcSeen = new Map();
  for (const r of rows ?? []) {
    const productId = Number(r.productId ?? r.product_id);
    if (!Number.isFinite(productId) || productId <= 0) continue;   // 脏行跳过，不猜
    const skcId = Number(r.productSkcId ?? r.skcId ?? r.skc_id);
    const onSale = Number(r.skcTopStatus ?? r.skc_top_status) === SKC_ON_SALE;
    let g = map.get(productId);
    if (!g) {
      g = {
        productId,
        name: String(r.productName ?? r.name ?? `SPU ${productId}`),
        salesTotal: Number(r.productTotalSalesVolume ?? r.salesTotal ?? r.sales_total ?? 0) || 0,
        priceMin: null,
        priceMax: null,
        skuCount: 0,
        onSaleSkcIds: [],
        category: r.leafCat?.catName ?? '',
        categoryPath: [r.categories?.cat1?.catName, r.categories?.cat2?.catName, r.categories?.cat3?.catName]
          .filter(Boolean).join(' / '),
      };
      map.set(productId, g);
    }
    if (Number.isFinite(skcId) && onSale) {
      let ids = skcSeen.get(productId);
      if (!ids) { ids = new Set(); skcSeen.set(productId, ids); }
      if (!ids.has(skcId)) { ids.add(skcId); g.onSaleSkcIds.push(skcId); }
    }
    g.skuCount += 1;
    // 申报价区间：只收未作废规格的 supplierPrice（口径同 product-db#validPriceRangeOf）
    for (const s of r.productSkuSummaries ?? []) {
      if (s?.priceReviewStatus === SKU_REVIEW_INVALID) continue;
      const p = Number(s?.supplierPrice);
      if (!Number.isFinite(p) || p <= 0) continue;
      if (g.priceMin == null || p < g.priceMin) g.priceMin = p;
      if (g.priceMax == null || p > g.priceMax) g.priceMax = p;
    }
  }
  // 没有在售 SKC 的 SPU 直接丢掉：勾了也发不出报文，只会变成一条假失败
  return [...map.values()].filter((g) => g.onSaleSkcIds.length > 0);
}

/** 加载到的 SPU 里出现过的叶子类目（去重、按名字排序），给下拉框用 */
export function distinctCategories(spus) {
  const s = new Set();
  for (const p of spus ?? []) if (p.category) s.add(p.category);
  return [...s].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/* ── 按 SPU 直接查询（批量粘贴） ────────────────────────────────────────── */

/**
 * 一次 `skc/pageQuery` 带多少个 `productIds`。
 * 与 `server/suit-property-task.mjs#IDS_PER_QUERY`、`server/open-jit-task.mjs` 取同一个经验值。
 */
export const SPU_QUERY_CHUNK = 100;

/**
 * 一次最多查多少个 SPU。
 * 查询本身比下架便宜，但粘一万个会变成 100 次请求、几十秒，还可能自己被限流；
 * 而真下架单次只放行 REAL_MAX(100) 个，所以 500 已经足够「先查清楚再分批点」。
 * 超出部分不查，并明确告诉用户还有多少没查（绝不静默截断）。
 */
export const SPU_QUERY_MAX = 500;

/**
 * 解析粘贴的 SPU 文本 → `{ ids, invalid }`。
 *
 * 分隔符：空白（空格 / Tab / 换行）与逗号（中英文）、分号、顿号。
 * 为什么允许空格分隔：卖家后台商品列表的搜索框就是「一个 SPU 一个空格」地批量查，
 * 用户会照着那个习惯粘过来，插件必须认。
 *
 * 重复的按首次出现去重（保留粘贴顺序，用户能一行行对上自己的清单）；
 * 非法片段**不静默丢弃**，回给调用方展示 —— 少下一个和多下一个都是事故。
 */
export function parseSpuList(text) {
  const ids = [];
  const invalid = [];
  const seen = new Set();
  for (const raw of String(text ?? '').split(/[\s,，、;；]+/)) {
    const t = raw.trim();
    if (!t) continue;
    if (!/^\d+$/.test(t)) { invalid.push(t); continue; }
    const n = Number(t);
    // 超出安全整数（粘贴了别的长数字）也当非法：转成 number 就丢了精度，不能拿它去下架
    if (!Number.isSafeInteger(n) || n <= 0) { invalid.push(t); continue; }
    if (seen.has(n)) continue;
    seen.add(n);
    ids.push(n);
  }
  return { ids, invalid };
}

/** 按固定大小切块（通用）。空输入 → 空数组，size 非法按 1 处理，不产生空洞块 */
export function chunkList(list, size) {
  const out = [];
  const arr = list ?? [];
  const n = Math.max(1, Math.floor(Number(size)) || 1);
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/**
 * 按 SPU 查询之后的对账：哪些命中、哪些接口根本没有、哪些查到了但没有在售 SKC。
 *
 * 三种结果必须分开说，因为它们对应三种完全不同的处置：
 *   missing   → SPU 输错 / 不是这家店 / 已彻底删除（重新核对 id）
 *   noOnSale  → 查得到但这个 SPU 已经没有在售 SKC（已经下架过了，不用再点）
 *   found     → 可以真下架
 * 把后两者混成一句「没找到」，用户会反复重试一个已经下架完的商品。
 */
export function summarizeSpuQuery({ requested, found, seen }) {
  const foundSet = new Set((found ?? []).map(Number));
  const seenSet = new Set((seen ?? []).map(Number));
  const missing = [];
  const noOnSale = [];
  for (const id of requested ?? []) {
    const n = Number(id);
    if (foundSet.has(n)) continue;
    if (seenSet.has(n)) noOnSale.push(n);
    else missing.push(n);
  }
  return { found: (found ?? []).map(Number), missing, noOnSale };
}

/* ── 下架报文 ──────────────────────────────────────────────────────────── */

/**
 * 构造下架报文（与 server/temu-client.mjs#offlineProducts 的形状逐字一致）。
 *
 * saleStatus 恒 0（下架）；offSaleType 缺省 2001（官方默认）。
 */
export function buildOfflinePayload({ productId, skcIds, offSaleType = 2001, reason = '' }) {
  const pid = Number(productId);
  const ids = (skcIds ?? []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!Number.isFinite(pid) || pid <= 0) throw new Error('productId 非法');
  if (!ids.length) throw new Error('该 SPU 没有在售 SKC，无可下架');
  return {
    mmsOffSaleProductReqList: ids.map((skcId) => ({
      productId: pid,
      productSkcId: skcId,
      saleStatus: 0,
      offSaleType: Number(offSaleType) || 2001,
      reason: String(reason ?? ''),
    })),
  };
}

/** 按 SPU 拆成一批批（限速 + 单次上限用） */
export function chunkSpus(spus, size = BATCH_SIZE) {
  return chunkList(spus, size);
}

/* ── 安全判定 ──────────────────────────────────────────────────────────── */

/**
 * 真下架前的门禁。返回 {ok, reason}，ok=false 时**绝不发请求**。
 *
 * 三道闸门，对应三种真实的误操作：
 *   ① 没选商品              → 空跑
 *   ② 超单次上限            → 一次点掉几百个，想停停不下来
 *   ③ 原因类型不在六档里     → 接口会拒，且说明前端口径漂了
 *
 * （原本还有一道「输入确认口令」，按使用者要求已去掉：演练按钮依然独立存在，
 * 且真下架仍受单次上限与限速约束。）
 */
export function guardRealRun({ selected, offSaleType, max = REAL_MAX }) {
  const n = (selected ?? []).length;
  if (n === 0) return { ok: false, reason: '还没勾选任何商品' };
  if (n > max) return { ok: false, reason: `一次最多下架 ${max} 个 SPU，当前勾了 ${n} 个（请分批）` };
  if (!OFF_SALE_REASONS.some((r) => r.value === Number(offSaleType))) {
    return { ok: false, reason: `下架原因类型不在六档之内：${offSaleType}` };
  }
  return { ok: true, count: n };
}

/** 原因类型 → 中文标签（展示用；找不到原样返回） */
export function reasonLabel(v) {
  return OFF_SALE_REASONS.find((r) => r.value === Number(v))?.label ?? String(v ?? '');
}

/**
 * 一条下架结果的判定（与 server/offline-task.mjs 的 allOk 语义一致）。
 * 接口回 mmsOffSaleProductSkcRespList: [{ productId, productSkcId, result, message }]
 */
export function judgeOfflineResult(reqList, respList) {
  const resp = Array.isArray(respList) ? respList : [];
  const results = (reqList ?? []).map(({ productSkcId }) => {
    const item = resp.find((x) => Number(x.productSkcId) === Number(productSkcId));
    return {
      productSkcId: Number(productSkcId),
      ok: Boolean(item?.result),
      message: item?.message ?? (item ? '' : '未获取到下架结果'),
    };
  });
  return { results, allOk: results.every((r) => r.ok) };
}

/** 演练预览文案：把「将要发送什么」原样摊给人看，不发请求 */
export function dryRunPreview(spu, { offSaleType, reason }) {
  return `[演练] SPU ${spu.productId}｜${spu.name}｜将下架 ${spu.onSaleSkcIds.length} 个在售 SKC`
    + `｜原因 ${reasonLabel(offSaleType)}｜${String(reason ?? '').slice(0, 40)}`;
}
