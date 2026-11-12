/**
 * 「套装属性」任务（竞品 tab: suitProperty）—— 清关属性模板双向匹配 + 打包信息 → 批量维护
 *
 * 证据（本文件每个 path / 请求体名 / 分支都取自这三处，未猜测字段）：
 *   · api：`api/temu/suitProperty.js`（10/10 path 已解码，前缀 `/themis/seller/...`）
 *       — docs/contracts/api-modules.md#3.18、docs/contracts/obfuscated-modules.md#5
 *   · task：`service/temu/task/suitProperty.js#L78-L352`（TaskSuitPropertyService）
 *       — docs/contracts/task-services.md#2.24、docs/contracts/obfuscated-modules.md#8.1
 *       解码产物（RUN = run-8b8e1179cd70，`work/evidence/decoded/service__temu__task__suitProperty.js`）：
 *         doTask #L92-L103 / loop #L104-L182 / initProductPageMap #L184-L210 /
 *         fetchTemplateProduct #L211-L222 / submitNewFlow #L237-L283 /
 *         pollingForChaosId #L284-L306 / mergeSkuItemsFromDetail #L307-L352
 *       ⚠ 关键角色区分（解码已确认）：**模板**只提供「accessoryDetailDTOList /
 *         customsSkuItemList / properties」；`packing_list_detail` / `packing_list_edit` /
 *         `polling_todo_info` / `suit_detail` / `new_batch_edit` 全部对**候选行**
 *         （new_query_list 里匹配上的那条）的 productId + productSkuId 操作（#L241-L292 全用第三个参数 `item`）。
 *       ⚠ 三重匹配的口径以解码源码为准（`specName` 在全文件仅出现 1 次 = #L137-L151）：
 *         ② 的「模板 SKU 集合」实为**模板商品所有 SKU 的规格名并集**（`flatMap(productSkuSpecList).map(specName)`），
 *         与候选同口径集合比 size + 子集；**不是** `productSkuId` 集合比较（TASK-004 implementation#3
 *         的括号缩写「productSkuId 子集」与源码不符，本实现按源码 + 契约 §2.24 的「模板 SKU 集合」语义）。
 *         ③ 才是「单 SKU 规格名集合」（模板 SKU vs 待办行 SKU，各自 `productSkuSpecList`）。
 *   · 日志侧：`/themis/seller/*` 族在 279 个日志中 0 命中 → **static only**
 *       — docs/contracts/logs-evidence.md#5.1、docs/contracts/endpoints.md#A
 *       ⚠ 因此本任务的正确性只能靠「接口级断言 + 演练报文」，**不能**用「日志没出现」判定不可用（R-03）。
 *
 * 解码产物已知折叠缺陷（obfuscated-modules.md#1.6）与实现取舍：
 *   · D2 = `newBatchEdit` 的链式方法名在产物里是错误串，运行时真值为 `then`；D3 = `editMaintained` 同缺陷。
 *     → 本任务按「取 result」实现（与其余 9 个 API 成员一致），不受该折叠缺陷影响（它只影响文档转录）。
 *   · 契约 §2.24 的「单条 per-row catch 记子任务失败」在竞品里会吞掉单条错误；本任务按
 *     convergence_criteria#5/#4 让 submitNewFlow 的错误**上抛**（failNum>0 / 轮询超限 / 疑似已维护完成），
 *     以便通用引擎把它记为该待办项的失败并可续跑。
 *
 * 工作区替代（TASK-004 notes② / draft.deviations D4 同族处置，**禁止伪造 source 值**）：
 *   · `template.source` 在竞品里来自 L2 payload，本工作区以 `options.templateSource` 承接「非空」语义
 *     （为空即抛契约原文案）；模板的商品身份来自待办项 `productId`（模板 SPU）+ `productSkuId`（模板 SKU）。
 *   · `customsSkuItemList` / `properties` / `accessoryDetailDTOList` 同属 L2 payload：默认走平台只读查询
 *     （`product/skc/pageQuery` 建索引 + `suit_property/suit_detail` 取清单）；调用方若确有模板 payload，
 *     可用可选选项 `options.templateCustomsSkuItemList` / `templateProperties` / `templateAccessoryDetailDTOList`
 *     显式传入（**不由本任务生成/猜测任何属性值**）。
 *
 * 演练（dryRun，默认）只发只读请求：new_query_list / product-skc-pageQuery / packing_list_detail /
 * polling_todo_info / suit_detail；**绝不**调用 packing_list_edit / new_batch_edit。
 * 真执行需 confirm="SUIT_PROPERTY"，单次上限 200 项（引擎 maxReal 护栏）。
 */

import { registerTask } from './task-runner.mjs';

// ── 任务声明常量（POLICY 是唯一事实源）─────────────────────────
export const SUIT_PROPERTY_TASK_ID = 'suitProperty';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'SUIT_PROPERTY';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 200;

// 契约口径常量（docs/contracts/task-services.md#2.24）
/** newQueryList 的 pageSize（解码常量折叠 = 25） */
export const PAGE_SIZE = 25;
/** polling_todo_info 最多轮询次数 */
export const POLL_MAX = 10;
/** 每次轮询间隔（ms） */
export const POLL_INTERVAL_MS = 2000;
/** 写接口 retry 次数（attempts = 1 + RETRY_TIMES = 3） */
export const RETRY_TIMES = 2;
/** 重试间隔（ms；测试可用 options.__retrySleepMs 覆盖） */
export const RETRY_INTERVAL_MS = 2000;
/** 单条成功后 sleep（契约「单条成功后 sleep(5000)」） */
export const PER_ITEM_SLEEP_MS = 5000;

/** product/skc/pageQuery 一次最多带多少个 productIds */
const IDS_PER_QUERY = 100;
/**
 * 同页「processed>0」时契约要求**重查同一页**（维护后待办会减少）。
 * 竞品没有轮次上限；这里加一个保险，避免平台异常时死循环（超出即抛错，不静默）。
 */
const MAX_SAME_PAGE_ROUNDS = 50;
/** 响应缺 total 时的翻页硬上限（仅防「服务端忽略 page 参数 → 同一页永不空」的死循环；
 *  有有效 total 时不用它，行为与有 total 时逐字一致） */
const MAX_PAGES_WITHOUT_TOTAL = 200;

// ── 7 个真实 path（R-07：前缀一律不改写；base URL 只允许出现在 server/temu-base-url.mjs）──
const PATH_NEW_QUERY_LIST = '/themis/seller/suit_property/new_query_list';
const PATH_PACKING_LIST_DETAIL = '/themis/seller/sku_accessory_list/packing_list_detail';
const PATH_PACKING_LIST_EDIT = '/themis/seller/sku_accessory_list/packing_list_edit';
const PATH_SUIT_DETAIL = '/themis/seller/suit_property/suit_detail';
const PATH_POLLING_TODO_INFO = '/themis/seller/sku_accessory_list/polling_todo_info';
const PATH_NEW_BATCH_EDIT = '/themis/seller/suit_property/new_batch_edit';
const PATH_SKC_PAGE_QUERY = '/visage-agent-seller/product/skc/pageQuery';

/** 本任务用到的 7 个真实 path（供校验脚本断言「无拼接、无改写」） */
export const PATHS = {
  newQueryList: PATH_NEW_QUERY_LIST,
  packingListDetail: PATH_PACKING_LIST_DETAIL,
  packingListEdit: PATH_PACKING_LIST_EDIT,
  suitDetail: PATH_SUIT_DETAIL,
  pollingTodoInfo: PATH_POLLING_TODO_INFO,
  newBatchEdit: PATH_NEW_BATCH_EDIT,
  skcPageQuery: PATH_SKC_PAGE_QUERY,
};

/** 模板不可用（契约 §2.24#L111 原文案，必须原样保留、不静默跳过） */
export const TEMPLATE_UNAVAILABLE_MESSAGE = '由于官方调整，当前清关属性模板已无法使用，请重新添加后再试';
/** 轮询超限（契约 §2.24#L305 原文案，次数由 POLL_MAX 插值） */
export const POLL_EXCEEDED_MESSAGE = `等待提交结果失败：轮询超过 ${POLL_MAX} 次`;
/** 轮询拿不到 chaosIdList：契约 §2.24#L254 原文案（SKUID 插值，指向**候选行**的 SKU） */
export const skuMaintainedMessage = (productSkuId) => `SKUID ${productSkuId}，疑似已维护完成`;

/**
 * 任务声明（registerTask 的唯一事实源；逐项对齐 docs/contracts/task-services.md#2.24）
 * 供后续校验脚本断言：interfaceStatus/confirmToken/maxReal/concurrency/sleepMs/字段/路径。
 */
export const POLICY = {
  interfaceStatus: 'ready',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  concurrency: 1,
  sleepMs: PER_ITEM_SLEEP_MS,
  itemKeys: ['productId', 'productSkuId'],
  fieldNames: ['templateSource', 'batchSize'],
  pageSize: PAGE_SIZE,
  pollMax: POLL_MAX,
  pollIntervalMs: POLL_INTERVAL_MS,
  retryTimes: RETRY_TIMES,
  retryIntervalMs: RETRY_INTERVAL_MS,
  perItemSleepMs: PER_ITEM_SLEEP_MS,
  paths: PATHS,
};

// ── 小工具 ────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0)));
const numOr = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/**
 * 本地 retry 包装 —— 复刻 `utils/retry.js`（解码产物 utils__retry.js#L74-L104）：
 *   · attempts = 1 + maxRetry（契约调用点 `retry(fn, 2)` → 3 次尝试）；
 *   · `UnRetryError` 或**任何带 errorCode 的错误**不重试，直接抛；
 *   · 间隔固定（竞品默认 10000ms；本任务口径见 TASK-004 implementation#5：options.__retrySleepMs ?? 2000）。
 * 本工作区客户端在平台返回失败时抛的 Error 带 `.code`（= errorCode），同样按「不重试」处理。
 */
async function withRetry(fn, { maxRetry = RETRY_TIMES, intervalMs = RETRY_INTERVAL_MS } = {}) {
  let used = 0;
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (e?.name === 'UnRetryError' || e?.errorCode != null || e?.code != null) throw e;
      if (used >= maxRetry) throw e;
      used++;
      await sleep(intervalMs);
    }
  }
}

// ── 请求体构造（契约 §2.24，导出供断言）────────────────────
/**
 * newQueryList 请求体（契约 §2.24#L112-L126）：
 *   `{page, pageSize:25, maintainStatus:1, isCustomsSuit: <模板有 customsSkuItemList ? 1 : 2>}`
 * ⚠ 分页参数名是 `page` / `pageSize`（**不是** pageNum / pageNo，写错会被平台拒）。
 */
export function buildNewQueryBody({ page = 1, pageSize = PAGE_SIZE, isCustomsSuit = 2 } = {}) {
  return {
    page: Number(page) || 1,
    pageSize: Number(pageSize) || PAGE_SIZE,
    maintainStatus: 1,
    isCustomsSuit: Number(isCustomsSuit) === 1 ? 1 : 2,
  };
}

/** 规格名（兼容 `specName`（竞品）/ `propName` 两种字段名；取不到即 null，不猜测） */
function specNameOf(spec) {
  const name = spec?.specName ?? spec?.propName;
  return name == null ? null : String(name);
}

/** 规格名集合（复刻竞品 `new Set(list.map(x => x.specName).filter(Boolean))`） */
function namesOf(list) {
  return new Set((Array.isArray(list) ? list : []).map(specNameOf).filter(Boolean));
}

/**
 * 读某个 SKU 汇总行的规格列表。
 *
 * 字段名以**工作区实测响应**为准（TASK-004 notes③）：先按竞品的 `productSkuSpecList`，
 * 取不到再兼容 `properties`；两者都不是数组时返回 field=null（调用方按「跳过 + 写明字段名」处理，
 * **不猜测**字段名、不为了跑通而编造规格）。
 */
export function readSkuSpecList(summary) {
  if (Array.isArray(summary?.productSkuSpecList)) return { list: summary.productSkuSpecList, field: 'productSkuSpecList' };
  if (Array.isArray(summary?.properties)) return { list: summary.properties, field: 'properties' };
  return { list: [], field: null };
}

/** 商品行 → catId（竞品读 `leafCat.catId`；兼容 `catId` / `leafCatId`） */
function rowCatIdOf(row) {
  return row?.leafCat?.catId ?? row?.catId ?? row?.leafCatId ?? null;
}

/**
 * 从模板商品行提取「三重匹配」用的模板侧要素（契约 §2.24#L137-L151）：
 *   catId、②商品 SKU 集合（全部 SKU 的规格名并集）、③模板单 SKU 的规格名集合。
 */
export function buildTemplateSkus({ templateRow, templateSkuId } = {}) {
  const summaries = Array.isArray(templateRow?.productSkuSummaries) ? templateRow.productSkuSummaries : [];
  const skuIdSet = new Set(summaries.map((s) => Number(s?.productSkuId)).filter(Number.isFinite));
  const skuSpecNameSet = new Set();
  const specFields = new Set();
  for (const s of summaries) {
    const r = readSkuSpecList(s);
    specFields.add(r.field);
    for (const n of namesOf(r.list)) skuSpecNameSet.add(n);
  }

  const wantedSkuId = Number(templateSkuId);
  const templateSkuSummary = summaries.find((s) => Number(s?.productSkuId) === wantedSkuId) ?? null;
  const own = readSkuSpecList(templateSkuSummary);

  return {
    catId: rowCatIdOf(templateRow),
    templateSkuId: Number.isFinite(wantedSkuId) ? wantedSkuId : null,
    skuIdSet,
    skuSpecNameSet,
    templateSkuSummary,
    templateSkuSpecNameSet: namesOf(own.list),
    specField: own.field,
    specFieldsObserved: [...specFields],
  };
}

/**
 * 三重匹配（契约 §2.24#L137-L151，逐字复刻解码源码）：
 *   ① 候选行 catId（`leafCat.catId`）=== 模板 catId；
 *   ② 候选商品「全部 SKU 的规格名并集」=== 模板商品同口径集合（size>0、size 相同、逐项 ⊆）；
 *   ③ 候选**待办行 SKU** 的规格名集合 === 模板 SKU 的规格名集合（同口径相等）。
 * 三者全中才返回 matched=true。返回 `{matched, code, reason}`，reason 直接进日志/明细（跳过原因可见）。
 *
 * @param {object}  o
 * @param {object}  o.templateSkus   `buildTemplateSkus()` 的返回值
 * @param {number}  [o.templateCatId] 模板 catId（缺省取 templateSkus.catId）
 * @param {object}  o.row            候选商品行（product/skc/pageQuery 行：leafCat + productSkuSummaries）
 * @param {number}  [o.productSkuId]  候选**待办行**的 SKU ID（new_query_list 行的 productSkuId；缺省取 row.productSkuId）
 */
export function matchTemplateSku({ templateSkus, templateCatId = null, row, productSkuId = null } = {}) {
  const catId = templateCatId ?? templateSkus?.catId ?? null;
  if (catId == null) {
    return { matched: false, code: 'NO_TEMPLATE_CAT_ID', reason: '模板商品行未返回 catId（leafCat.catId 缺失，跳过以免误判）' };
  }
  const cat = rowCatIdOf(row);
  if (cat == null || Number(cat) !== Number(catId)) {
    return { matched: false, code: 'CAT_ID_MISMATCH', reason: `catId 不匹配（模板 ${catId} / 候选 ${cat}）` };
  }

  const summaries = Array.isArray(row?.productSkuSummaries) ? row.productSkuSummaries : [];
  const rowSkuIdSet = new Set(summaries.map((s) => Number(s?.productSkuId)).filter(Number.isFinite));
  const templateSkuIdSet = templateSkus?.skuIdSet ?? new Set();
  if (!templateSkuIdSet.size) {
    return { matched: false, code: 'NO_TEMPLATE_SKU_SET', reason: '模板行未返回 productSkuSummaries（SKU 集合缺失，跳过）' };
  }

  // ② 商品 SKU 集合 = 全部 SKU 的规格名并集（解码 #L137-L143：map(specName) 后比 size + 子集）
  const templateSkuSpecUnion = templateSkus?.skuSpecNameSet ?? new Set();
  const rowSkuSpecUnion = new Set();
  for (const s of summaries) for (const n of namesOf(readSkuSpecList(s).list)) rowSkuSpecUnion.add(n);
  if (!templateSkuSpecUnion.size) {
    return {
      matched: false,
      code: 'NO_TEMPLATE_SKU_SET',
      reason: `模板商品未返回 SKU 规格名集合（已探测字段：${(templateSkus?.specFieldsObserved ?? []).join('/') || 'none'}；兼容 productSkuSpecList/properties）`,
    };
  }
  if (rowSkuSpecUnion.size !== templateSkuSpecUnion.size || ![...templateSkuSpecUnion].every((x) => rowSkuSpecUnion.has(x))) {
    return {
      matched: false,
      code: 'SKU_SET_MISMATCH',
      reason: `商品 SKU 集合不匹配（模板 [${[...templateSkuSpecUnion].join(',')}] / 候选 [${[...rowSkuSpecUnion].join(',')}]）`,
    };
  }

  // ③ 单 SKU 规格集合：模板 SKU 的规格名集合 vs 候选**待办行 SKU** 的规格名集合
  const rowSkuId = Number(productSkuId ?? row?.productSkuId);
  const rowSummary = summaries.find((s) => Number(s?.productSkuId) === rowSkuId) ?? null;
  if (!rowSummary) {
    return { matched: false, code: 'SKU_NOT_IN_CANDIDATE', reason: `候选行不含 SKU ${productSkuId ?? row?.productSkuId} 的 SKU 汇总（跳过）` };
  }
  const templateSpecs = templateSkus?.templateSkuSpecNameSet ?? new Set();
  if (!templateSpecs.size) {
    return {
      matched: false,
      code: 'NO_TEMPLATE_SPEC_SET',
      reason: `模板 SKU ${templateSkus?.templateSkuId ?? '?'} 未返回规格集合（已探测字段：${templateSkus?.specField ?? 'none'}；兼容字段 productSkuSpecList/properties）`,
    };
  }
  const rowOwn = readSkuSpecList(rowSummary);
  const rowSpecs = namesOf(rowOwn.list);
  if (rowSpecs.size !== templateSpecs.size || ![...templateSpecs].every((x) => rowSpecs.has(x))) {
    return {
      matched: false,
      code: 'SKU_SPEC_MISMATCH',
      reason: `单 SKU 规格集合不匹配（模板 [${[...templateSpecs].join(',')}] / 候选 [${[...rowSpecs].join(',')}]；候选字段 ${rowOwn.field ?? 'missing'}）`,
    };
  }

  return { matched: true, code: 'MATCHED', reason: 'catId + 商品 SKU 集合 + 单 SKU 规格集合 三重匹配' };
}

/**
 * 复刻契约 §2.24 的 `mergeSkuItemsFromDetail`（#L307-L352）：
 * 以 `customsSkuItemList` 每条 `vid` 为键，从 suit_detail 返回里补 `sequenceId`/`productSkuId`，
 * 并按 `pid`/`valueList[].vid` 合并属性明细；模板清单里找不到对应 vid → 抛错（不静默丢项）。
 */
export function mergeSkuItemsFromDetail(templateItems, detailItems) {
  const byVid = new Map();
  for (const d of detailItems ?? []) {
    if (d?.vid != null) byVid.set(d.vid, d);
  }
  return (templateItems ?? []).map((item) => {
    const hit = byVid.get(item?.vid);
    if (!hit) throw new Error(`customsSkuItemList 中未找到匹配项: vid=${item?.vid}`);
    const merged = { ...item, sequenceId: hit.sequenceId, productSkuId: hit.productSkuId };
    if (Array.isArray(item?.properties) && Array.isArray(hit?.properties)) {
      const byPid = new Map(hit.properties.filter((p) => p?.pid != null).map((p) => [p.pid, p]));
      merged.properties = item.properties.map((p) => {
        const after = byPid.get(p?.pid);
        if (!after) return p;
        let valueList = p?.valueList;
        if (Array.isArray(p?.valueList) && Array.isArray(after?.valueList)) {
          const byValueVid = new Map(after.valueList.filter((v) => v?.vid != null).map((v) => [v.vid, v]));
          valueList = p.valueList.map((v) => ({ ...v, ...(byValueVid.get(v?.vid) ?? {}) }));
        }
        return { ...p, productLabelCode: after?.productLabelCode ?? p?.productLabelCode, valueList };
      });
    }
    return merged;
  });
}

// ── 只读查询 ──────────────────────────────────────────────
/** 按 productIds 拉商品行并建 `productId → 行` 索引（产品页 SKC 视图；契约 §2.24#L184-L210 / #L217） */
async function loadProductRows(req, productIds) {
  const ids = [...new Set((productIds ?? []).map(Number).filter((x) => Number.isFinite(x) && x > 0))];
  const map = new Map();
  if (!ids.length) return map;
  for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
    const chunk = ids.slice(i, i + IDS_PER_QUERY);
    // TASK-004 定为 pageSize:100；解码实现用 ids.length（同页候选 ≤25，这里取较大值避免 >100 时截断）
    const pageSize = Math.max(IDS_PER_QUERY, chunk.length);
    const r = await req(PATH_SKC_PAGE_QUERY, { page: 1, pageSize, productIds: chunk });
    for (const row of r?.pageItems ?? []) {
      if (row?.productId != null) map.set(Number(row.productId), row);
    }
  }
  return map;
}

/**
 * 轮询提交结果（契约 §2.24#L284-L306）：
 * 最多 POLL_MAX 次 `polling_todo_info`，每次间隔 POLL_INTERVAL_MS（可用 options.__pollSleepMs 覆盖）；
 * 连续 needPolling=true 到第 POLL_MAX 次 → 抛 `等待提交结果失败：轮询超过 10 次`（原文案）。
 * 请求体为解码产物原文：`{pollingCount, batchEdit:false, relatedProductSkuInfoDTOList:[],
 * productSkuInfoDTOList:[{productId,productSkuId}]}`（平台按 DTO 列表取值，指向**候选行**）。
 */
export async function pollingForChaosId({ req, productId, productSkuId, pollSleepMs = POLL_INTERVAL_MS }) {
  for (let i = 1; i <= POLL_MAX; i++) {
    const r = await req(PATH_POLLING_TODO_INFO, {
      pollingCount: i,
      batchEdit: false,
      relatedProductSkuInfoDTOList: [],
      productSkuInfoDTOList: [{ productId, productSkuId }],
    });
    if (!r?.needPolling) return r?.chaosIdList ?? null;
    if (i === POLL_MAX) throw new Error(POLL_EXCEEDED_MESSAGE);
    await sleep(pollSleepMs);
  }
  /* istanbul ignore next —— POLL_MAX ≥ 1 时不可达，仅作保险 */
  throw new Error(POLL_EXCEEDED_MESSAGE);
}

/**
 * 构造 `new_batch_edit` 请求体（契约 §2.24#L258-L276）：
 *   · 有模板 customsSkuItemList → `suit_detail({chaosIdList})` 取明细后 merge（editSuitPropertiesList:[]）；
 *   · 只有模板 properties → `{chaosIdList, properties, productSkuEditList:[]}`；
 *   · 两者都没有（工作区默认：L2 payload 不可得）→ 以 `suit_detail` 返回的清单为准（D4 同族替代）。
 *   suit_detail 清单为空 → 抛 `SKUID <id>，疑似已维护完成`（TASK-004 implementation#7，指向候选 SKU）。
 */
async function buildNewBatchEditBody({ req, targetSkuId, chaosIdList, templateItems, templateProperties }) {
  if (Array.isArray(templateProperties) && templateProperties.length) {
    return { chaosIdList, properties: templateProperties, productSkuEditList: [] };
  }
  const detail = await req(PATH_SUIT_DETAIL, { chaosIdList });
  const detailItems = detail?.customsSkuItemList;
  if (!Array.isArray(detailItems) || !detailItems.length) {
    throw new Error(`${skuMaintainedMessage(targetSkuId)}（suit_detail 未返回 customsSkuItemList）`);
  }
  const base = Array.isArray(templateItems) && templateItems.length ? templateItems : null;
  const customsSkuItemList = base ? mergeSkuItemsFromDetail(base, detailItems) : detailItems;
  return { chaosIdList, customsSkuItemList, editSuitPropertiesList: [] };
}

/**
 * 提交链路（契约 §2.24#L237-L283，全部对**候选行** `target` 操作）：
 *   packing_list_detail（判 directSubmit）→ packing_list_edit（retry 2）→
 *   非 directSubmit 才 polling_todo_info（最多 10×2000ms）→ suit_detail + new_batch_edit（retry 2）。
 * directSubmit=true 时跳过轮询与 new_batch_edit（TASK-004 implementation#5 / 契约「非 directSubmit 时」）。
 */
async function submitNewFlow({ req, target, dryRun, pollSleepMs, options }) {
  const targetSkuId = target.productSkuId;
  const templateItems = options?.templateCustomSkuItemList;
  const templateProperties = options?.templateProperties;
  const editBody = {
    productId: target.productId,
    productSkuId: target.productSkuId,
    accessoryDetailDTOList: Array.isArray(options?.templateAccessoryDetailDTOList) ? options.templateAccessoryDetailDTOList : [],
  };

  const detail = await req(PATH_PACKING_LIST_DETAIL, { productId: target.productId, productSkuId: target.productSkuId });
  const directSubmit = Boolean(detail?.directSubmit);

  if (dryRun) {
    // 演练：只读链留在原地（detail 已发），写请求只给出「将要发的精确报文」，绝不真的调用
    const parts = [`POST ${PATH_PACKING_LIST_EDIT} ${JSON.stringify(editBody)}`];
    if (directSubmit) {
      parts.push('packing_list_detail.directSubmit=true → 将跳过 polling_todo_info 与 new_batch_edit');
      return { ok: true, message: `演练：${parts.join(' ｜ ')}` };
    }
    const chaosIdList = await pollingForChaosId({ req, ...target, pollSleepMs });
    if (!Array.isArray(chaosIdList) || !chaosIdList.length) {
      return { skipped: true, message: `演练：${skuMaintainedMessage(targetSkuId)}（轮询未返回 chaosIdList，将不发写请求）` };
    }
    const body = await buildNewBatchEditBody({ req, targetSkuId, chaosIdList, templateItems, templateProperties });
    parts.push(`POST ${PATH_NEW_BATCH_EDIT} ${JSON.stringify(body)}`);
    return { ok: true, message: `演练：${parts.join(' ｜ ')}` };
  }

  await req(PATH_PACKING_LIST_EDIT, editBody);
  if (directSubmit) return { ok: true, message: '执行成功（directSubmit=true，无需轮询与批量维护）' };

  const chaosIdList = await pollingForChaosId({ req, ...target, pollSleepMs });
  if (!Array.isArray(chaosIdList) || !chaosIdList.length) throw new Error(skuMaintainedMessage(targetSkuId));

  const body = await buildNewBatchEditBody({ req, targetSkuId, chaosIdList, templateItems, templateProperties });
  const res = await req(PATH_NEW_BATCH_EDIT, body);
  if (Number(res?.failNum) > 0) throw new Error(`${targetSkuId} 维护属性失败`);
  return { ok: true, message: '执行成功' };
}

// ── 任务注册（文件被 server/tasks-all.mjs 目录扫描后自动注册）──────
export const TASK_DEF = {
  id: SUIT_PROPERTY_TASK_ID,
  label: '套装属性',
  dryRunSupported: POLICY.dryRunSupported,
  confirmToken: POLICY.confirmToken,
  maxReal: POLICY.maxReal,
  interfaceStatus: POLICY.interfaceStatus,
  // 队列语义（docs/contracts/task-services.md#2.24 + §3 横向对照）：
  // 竞品该服务**无 pLimit**（串行）+ 每轮 sleep(sleepTime||5s) → concurrency:1 / sleepMs:5000。
  concurrency: POLICY.concurrency,
  sleepMs: POLICY.sleepMs,
  note: '按「模板 SPU + 模板 SKU」匹配平台待维护的套装/清关属性待办（catId + 商品 SKU 集合 + 单 SKU 规格集合 三重匹配），再对匹配上的候选商品走打包信息（packing_list_detail/packing_list_edit）与批量维护（suit_detail/new_batch_edit）。路径与报文全部来自反混淆（/themis/seller/* 族在日志中 0 命中 → static only）。⚠会真实改写商品清关/套装属性，默认演练。模板来源必须填写（为空即报「由于官方调整，当前清关属性模板已无法使用」）。',
  fields: [
    { name: 'templateSource', label: '清关属性模板来源（template.source）', type: 'text', required: true },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: {
    keys: POLICY.itemKeys,
    label: '模板商品 SPU + 模板 SKU ID',
    hint: '每行两个值：模板 productId（SPU）与模板 productSkuId；也可点「载入待维护待办（套装属性）」一键填充',
  },
  candidatesLabel: '载入待维护待办（套装属性）',
  /** 只读：拉 `new_query_list` 候选（page:1 / pageSize:25 / maintainStatus:1），供一键填充 */
  async listCandidates({ client, limit = REAL_MAX } = {}) {
    const r = await client.globalReq(PATH_NEW_QUERY_LIST, { page: 1, pageSize: PAGE_SIZE, maintainStatus: 1 }, { method: 'POST' });
    const rows = Array.isArray(r?.items) ? r.items : [];
    const cap = Math.max(1, Number(limit) || REAL_MAX);
    const out = [];
    for (const row of rows) {
      const productId = Number(row?.productId);
      if (!Number.isFinite(productId) || productId <= 0) continue;   // 脏数据（无 productId）直接过滤
      const productSkuId = Number(row?.productSkuId);
      const hasSku = Number.isFinite(productSkuId) && productSkuId > 0;
      out.push({
        key: String(productId),
        label: row?.goodsName ? String(row.goodsName).slice(0, 40) : `SPU ${productId}`,
        line: hasSku ? `${productId} ${productSkuId}` : `${productId}`,
        ...(hasSku ? {} : { hint: '该候选行未返回 productSkuId，需手工补模板 SKU ID' }),
      });
      if (out.length >= cap) break;
    }
    return out;
  },
  async runItem({ client, item, options, dryRun, engine }) {
    // ① 模板来源为空 → 契约 §2.24#L111 原文案（本任务不静默跳过）；必须早于任何请求
    const templateSource = String(options?.templateSource ?? '').trim();
    if (!templateSource) throw new Error(TEMPLATE_UNAVAILABLE_MESSAGE);

    const productId = Number(item?.payload?.productId ?? item?.key);
    const productSkuId = Number(item?.payload?.productSkuId);
    if (!Number.isFinite(productId) || productId <= 0 || !Number.isFinite(productSkuId) || productSkuId <= 0) {
      return { skipped: true, message: '需要同时提供 productId（模板 SPU）与 productSkuId（模板 SKU），每行两个值' };
    }

    const pollSleepMs = numOr(options?.__pollSleepMs, POLL_INTERVAL_MS);
    const retrySleepMs = numOr(options?.__retrySleepMs, RETRY_INTERVAL_MS);
    const itemSleepMs = numOr(options?.__itemSleepMs, PER_ITEM_SLEEP_MS);

    // 所有平台调用走同一层：POST + 本地 retry（attempts = 1 + RETRY_TIMES = 3）
    const req = (path, body) => withRetry(() => client.globalReq(path, body, { method: 'POST' }), { intervalMs: retrySleepMs });

    const stopped = () => typeof engine?.isRunning === 'function' && !engine.isRunning();
    const stoppedResult = { skipped: true, message: '已停止（引擎请求停止），本项未处理完' };

    // ② 模板行（只读）：模板 SKU 集合与单 SKU 规格集合都取自该行（L2 payload 不可得时的替代）
    const templatePage = await req(PATH_SKC_PAGE_QUERY, { page: 1, pageSize: IDS_PER_QUERY, productIds: [productId] });
    const templateRow = (templatePage?.pageItems ?? []).find((r) => Number(r?.productId) === productId) ?? null;
    if (!templateRow) {
      return { skipped: true, message: `模板商品 SPU ${productId} 查询不到（${PATH_SKC_PAGE_QUERY} 未返回该商品行），跳过` };
    }
    const template = buildTemplateSkus({ templateRow, templateSkuId: productSkuId });
    // isCustomsSuit：模板带 customsSkuItemList → 1，否则 2（契约 §2.24#L115）
    const isCustomsSuit = Array.isArray(options?.templateCustomSkuItemList) && options.templateCustomSkuItemList.length ? 1 : 2;

    const results = [];
    let lastReason = '（尚未进入候选页）';
    let page = 1;
    let pageRounds = 0;
    let candidateCount = 0;

    for (;;) {
      if (stopped()) return stoppedResult;
      const listRes = await req(PATH_NEW_QUERY_LIST, buildNewQueryBody({ page, pageSize: PAGE_SIZE, isCustomsSuit }));
      const rows = Array.isArray(listRes?.items) ? listRes.items : [];
      // 坑（CORR-4）：实测有的响应**没有 total**。此前写法是 `Number(listRes?.total ?? 0) || 0`
      // → totalPage = 0 → 第一页就 break，候题从未进入三重匹配，任务静默空跑。
      // 现在：total 有效才拿它做页数上限；缺失/非法则按「无限页」处理，停止条件退回「本页为空」。
      const totalNum = Number(listRes?.total);
      const totalPage = Number.isFinite(totalNum) && totalNum > 0 ? Math.ceil(totalNum / PAGE_SIZE) : Infinity;
      candidateCount += rows.length;
      // ④ 停止条件：本页为空 或 页码越过总页数 → break
      if (rows.length === 0 || page > totalPage) break;
      // 无 total 时加一道硬护栏：服务端如果忽略 page 参数，就永远不会出现「本页为空」
      if (totalPage === Infinity && page > MAX_PAGES_WITHOUT_TOTAL) {
        throw new Error(`${PATH_NEW_QUERY_LIST} 响应未给 total 且已翻到第 ${page} 页仍不空，可能存在分页死循环，已中止`);
      }

      const candidateMap = await loadProductRows(req, rows.map((r) => r?.productId));
      let processed = 0;
      for (const row of rows) {
        if (stopped()) return stoppedResult;
        // 竞品按 maintainStatus===1 过滤；字段缺失时不跳过（避免因字段缺失把待办全部误判为「不匹配」）
        if (row?.maintainStatus != null && Number(row.maintainStatus) !== 1) {
          lastReason = `SPU ${row?.productId} 的 maintainStatus=${row.maintainStatus}（非 1，竞品按待维护过滤）`;
          continue;
        }
        const candidate = candidateMap.get(Number(row?.productId)) ?? null;
        if (!candidate) {
          lastReason = `候选 SPU ${row?.productId} 未在 ${PATH_SKC_PAGE_QUERY} 返回商品行（缺行，跳过）`;
          continue;
        }
        // ② 商品 SKU 集合/③ 单 SKU 规格集：商品侧取 pageQuery 行，SKU 侧取**待办行**的 productSkuId（解码 #L145-L151）
        const todoSkuId = Number(row?.productSkuId);
        const verdict = matchTemplateSku({
          templateSkus: template,
          templateCatId: template.catId,
          row: candidate,
          productSkuId: todoSkuId,
        });
        if (!verdict.matched) {
          lastReason = `SPU ${row?.productId} / SKU ${row?.productSkuId}：${verdict.reason}`;
          continue;
        }
        // ③ 匹配上 → 对**待办行**（new_query_list 的 productId + productSkuId）走提交链路
        //    （解码 #L241-L292：packing_list_* / polling / suit_detail / new_batch_edit 均用 `item` 的 ID；
        //     模板只提供属性 payload。注意 pageQuery 行通常没有顶层 productSkuId，不能用它当钥匙。）
        const target = { productId: Number(row?.productId), productSkuId: todoSkuId };
        const out = await submitNewFlow({
          req,
          target,
          dryRun,
          pollSleepMs,
          options,
        });
        results.push({ ...out, candidate: `SPU ${target.productId} / SKU ${target.productSkuId}` });
        if (out?.ok) {
          processed++;
          if (!dryRun) await sleep(itemSleepMs);   // 契约：单条成功后 sleep(5000)
        }
      }
      // ④ 同页匹配数为 0 → page++（不是 break）；真执行有成功维护项 → 重查同一页（待办会减少）；
      //    演练什么都没改，直接进下一页。
      if (dryRun || processed === 0) {
        page++;
        pageRounds = 0;
      } else {
        pageRounds++;
        if (pageRounds > MAX_SAME_PAGE_ROUNDS) {
          throw new Error(`同一页连续 ${MAX_SAME_PAGE_ROUNDS} 轮仍有可维护项（page=${page}），已中止以免死循环`);
        }
      }
    }

    const okResults = results.filter((r) => r.ok);
    if (okResults.length) {
      return { ok: true, message: `${okResults.map((r) => r.message).join('；')}（匹配 ${results.length} 个候选）` };
    }
    if (results.length) {
      // 匹配上了但没提交（演练里「疑似已维护完成」等）→ 跳过并说明
      return { skipped: true, message: results.map((r) => `${r.candidate}：${r.message}`).join('；') };
    }
    return {
      skipped: true,
      message: `模板 SKU 不在候选页：模板 SPU ${productId} / SKU ${productSkuId} 在 ${candidateCount} 条候选中无三重匹配（最后原因：${lastReason}）`,
    };
  },
};

registerTask(TASK_DEF);
