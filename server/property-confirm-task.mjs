/**
 * 「批量清关属性」任务（竞品 tab: propertyConfirm）
 *
 * 全部逻辑来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__propertyTodo.js
 *       pageQuery  → POST /visage-agent-seller/product/prop/adjust/task/pageQuery   （只读）
 *       editProperty(params) → POST /visage-agent-seller/product/property/edit
 *       reject({productId, propAdjustType}) → POST /visage-agent-seller/product/prop/adjust/task/reject
 *   · task：public__electron__service__temu__task__propertyConfirm.js 的 buildConfirmParams：
 *       getPropertyKey(p) = [p.templatePid, p.pid, p.refPid].join(':')
 *       pairs = todo.productPropertyReplaceInfo?.replacedPropertyPairs || []
 *       遍历 pairs：key = getPropertyKey(beforeProperty)；afterByKey.set(key, afterProperty)；
 *                   beforeProperty.refPid != null 时 refPidMap[propAdjustType].push(refPid)
 *       productProperties = product.productProperties.map(p => afterByKey.get(getPropertyKey(p)) ? {...after} : {...p})
 *       返回 { productId, editScene: 3, productProperties,
 *              propAdjustTypes: [propAdjustType], propAdjustTypeToRefPidMap }
 *
 * 真实响应形状已用只读探针核对（page 查询）：result.pageItems[].{
 *   productId, productName, productPicture, productSiteStatus, categories,
 *   productCreateTime, productProperties[{templatePid,pid,refPid,propName,vid,
 *   propValue,valueUnit,valueExtendInfo,numberInputValue}], propAdjustType,
 *   requiredNotFilledInProperties, missingPgProperty, productPropertyReplaceInfo,
 *   propAdjustTypeTaskInfoList }
 * 注意查询参数名是 `page` / `pageSize`（不是 pageNum/pageNo，写错会报 1000002）。
 *
 * 本店待办总量很小（实测 total=26），所以 runItem 直接一次拉全再按 productId 本地匹配，
 * 避免依赖未确认的过滤参数名。
 */

import { registerTask } from './task-runner.mjs';

export const PROPERTY_CONFIRM_TASK_ID = 'propertyConfirm';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'PROPERTY_CONFIRM';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 200;

const PATH_PAGE_QUERY = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
const PATH_EDIT_PROPERTY = '/visage-agent-seller/product/property/edit';
const PATH_REJECT = '/visage-agent-seller/product/prop/adjust/task/reject';

export const MODES = [
  { value: 'confirm', label: '确认属性调整' },
  { value: 'reject', label: '拒绝属性调整' },
];

/** 竞品同款属性键：templatePid:pid:refPid */
export function getPropertyKey(p) {
  return [p?.templatePid, p?.pid, p?.refPid].join(':');
}

/** 复刻 buildConfirmParams */
export function buildConfirmParams(product, todo) {
  const propAdjustType = todo?.propAdjustType ?? product?.propAdjustType;
  const pairs = todo?.productPropertyReplaceInfo?.replacedPropertyPairs
    ?? product?.productPropertyReplaceInfo?.replacedPropertyPairs
    ?? [];
  const refPidMap = { [propAdjustType]: [] };
  const afterByKey = new Map();

  for (const pair of pairs) {
    const before = pair?.beforeProperty || {};
    const after = pair?.afterProperty || {};
    afterByKey.set(getPropertyKey(before), after);
    if (before.refPid != null) refPidMap[propAdjustType].push(before.refPid);
  }
  if (afterByKey.size === 0) {
    throw new Error(`属性调整类型 ${propAdjustType} 缺少可确认的替换属性`);
  }

  const productProperties = (product?.productProperties || []).map((p) => {
    const after = afterByKey.get(getPropertyKey(p));
    return after ? { ...after } : { ...p };
  });

  return {
    productId: product.productId,
    editScene: 3,
    productProperties,
    propAdjustTypes: [propAdjustType],
    propAdjustTypeToRefPidMap: refPidMap,
  };
}

/** 只读：拉属性调整待办（分页；整批只调一次） */
export async function loadAllPropertyTodos({ client, pageSize = 100, maxPages = 50, onPage } = {}) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await client.globalReq(PATH_PAGE_QUERY, { page, pageSize }, { method: 'POST' });
    const rows = r?.pageItems ?? [];
    all.push(...rows);
    onPage?.({ page, got: rows.length, total: all.length });
    if (rows.length < pageSize) break;
  }
  return all;
}

/** 建 productId → 待办行 索引 */
export function indexByProductId(rows) {
  const m = new Map();
  for (const r of rows ?? []) m.set(Number(r.productId), r);
  return m;
}

/** 只读：单页查询（对外兼容用） */
export async function pagePropertyTodo({ client, page = 1, pageSize = 100 } = {}) {
  return client.globalReq(PATH_PAGE_QUERY, { page, pageSize }, { method: 'POST' });
}

registerTask({
  id: PROPERTY_CONFIRM_TASK_ID,
  label: '批量清关属性',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 propertyConfirm 行）：data.sleepTime||5s；
  // 契约 reportData={} 且无自增 → 不声明 reportData（也不得新增自增调用）。
  sleepMs: 5000,
  note: '处理「属性调整待办」：确认或拒绝。逻辑与请求体来自反混淆（buildConfirmParams 已完整复刻：getPropertyKey=[templatePid,pid,refPid]，确认走 property/edit，拒绝走 prop/adjust/task/reject）。运行时会先只读查询待办再匹配 productId，没有待办的会被跳过。⚠影响上架属性，默认演练。',
  fields: [
    { name: 'mode', label: '处理方式', type: 'select', required: true, options: MODES, default: 'confirm' },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'productId', label: 'SPU（productId）', hint: '每行一个 productId；无待办的会自动跳过' },
  async beforeRun({ client, engine }) {
    // 批次级预载：分页拉全待办并建索引（旧实现是每个待办都全量查一次 pageSize:200）
    const rows = await loadAllPropertyTodos({ client, onPage: (p) => engine?.note?.(`预载属性待办 ${p.total} 条…`) });
    return { byProductId: indexByProductId(rows), total: rows.length };
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    const productId = Number(item.payload?.productId ?? item.key);
    if (!Number.isFinite(productId) || productId <= 0) return { skipped: true, message: 'productId 非法' };
    const mode = options?.mode === 'reject' ? 'reject' : 'confirm';

    // 从批次预载的索引里取（不再每项查一次列表）
    const target = preloaded?.byProductId?.get(productId) ?? null;
    if (!target) {
      return { skipped: true, message: `没有属性调整待办，跳过（已拉取 ${preloaded?.total ?? 0} 条）` };
    }

    const propAdjustType = target.propAdjustType
      ?? target.propAdjustTypeTaskInfoList?.[0]?.propAdjustType;
    if (propAdjustType == null) return { skipped: true, message: '该商品无待处理的属性调整类型' };

    if (mode === 'reject') {
      if (dryRun) return { ok: true, message: `演练：将拒绝 SPU ${productId} 的属性调整（类型 ${propAdjustType}）` };
      await client.globalReq(PATH_REJECT, { productId, propAdjustType }, { method: 'POST' });
      return { ok: true, message: `已拒绝属性调整（类型 ${propAdjustType}）` };
    }

    const params = buildConfirmParams(target, target);
    if (dryRun) {
      return {
        ok: true,
        message: `演练：将确认 SPU ${productId} 的属性调整（类型 ${propAdjustType}，涉及 ${params.productProperties.length} 个属性）`,
      };
    }
    const res = await client.globalReq(PATH_EDIT_PROPERTY, params, { method: 'POST' });
    return { ok: true, message: `已确认属性调整${res?.goodsCommitId ? `（commitId ${res.goodsCommitId}）` : ''}` };
  },
});
