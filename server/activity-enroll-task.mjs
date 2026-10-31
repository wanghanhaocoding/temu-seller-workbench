/**
 * 「批量报活动」任务（竞品 tab: activityEnroll）
 *
 * 接口与元素形状全部来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__activity.js
 *       enrollActivity(activityType, activityThematicId = null, productList = [])
 *         body = { activityType, [activityThematicId], productList }
 *         → POST /api/kiana/gamblers/marketing/enroll/submit
 *           当 account.type === 1 时改走 /api/kiana/gamblers/marketing/enroll/semi/submit
 *   · task：public__electron__service__temu__task__activityEnroll.js
 *       productList 元素 = {
 *         productId,
 *         activityStock,                     ← 本任务用字段 activityStock 提供
 *         activityEnrollPrivilegeType: 0,
 *         sessionIds,                        ← 本任务用字段 sessionIds 提供（逗号分隔）
 *         当 _0x596e60 === 1（semi 模式）→ siteInfoList: [{ siteId, skcList }]
 *         否则                          → skcList: [...]
 *       }
 *       失败按返回的 failList 逐 productId 记 failMsg（任务名「开始批量活动报名商品任务」）
 *
 * ⚠风险最高的一类写操作：报名会被平台**锁定价格/库存承诺**。
 *   activityStock 必须由使用者给出真实值（不设默认，避免误报 0 库存）；
 *   默认演练，真执行需确认令牌。
 */

import { registerTask } from './task-runner.mjs';

export const ACTIVITY_ENROLL_TASK_ID = 'activityEnroll';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'ENROLL_ACTIVITY';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 200;

const PATH_ENROLL = '/api/kiana/gamblers/marketing/enroll/submit';
const PATH_ENROLL_SEMI = '/api/kiana/gamblers/marketing/enroll/semi/submit';
const PATH_LIST = '/api/kiana/gamblers/marketing/enroll/list';

export const MODES = [
  { value: 'normal', label: '常规活动（productList[].skcList）' },
  { value: 'semi', label: '半托管/semi（productList[].siteInfoList）' },
];

/** 只读：列出可选活动（给前端选 activityType/activityThematicId 用） */
export async function pageEnrollRecord({ client, pageNo = 1, pageSize = 40 } = {}) {
  return client.globalReq(PATH_LIST, { pageNo, pageSize }, { method: 'POST' });
}

/** 把逗号/空格分隔的 ID 文本解析成数字数组 */
function numList(v) {
  if (Array.isArray(v)) return v.map(Number).filter(Number.isFinite);
  return String(v ?? '')
    .split(/[\s,，;；]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

registerTask({
  id: ACTIVITY_ENROLL_TASK_ID,
  label: '批量报活动',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 activityEnroll 行）：data.sleepTime||5s。
  sleepMs: 5000,
  note: '批量报名营销活动。接口与元素形状来自反混淆：enroll/submit（semi 模式走 enroll/semi/submit），元素={productId, activityStock, activityEnrollPrivilegeType:0, sessionIds, skcList|siteInfoList}。⚠报名会**锁定价格/库存承诺**，activityStock 必须填真实值；默认演练，真执行需确认令牌。',
  fields: [
    { name: 'activityType', label: '活动类型（activityType，必填）', type: 'number', required: true, min: 1 },
    { name: 'activityThematicId', label: '活动主题 ID（activityThematicId，可空）', type: 'text' },
    { name: 'activityStock', label: '报名库存（activityStock，必填，按真实备货填）', type: 'number', required: true, min: 0 },
    { name: 'sessionIds', label: '场次 ID（sessionIds，逗号分隔，可空）', type: 'text' },
    { name: 'mode', label: '模式', type: 'select', required: true, options: MODES, default: 'normal' },
    { name: 'siteId', label: '站点 ID（semi 模式必填）', type: 'number', min: 0 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: {
    keys: ['productId', 'skcList'],
    label: 'productId + SKC 列表',
    hint: '每行：productId skc1,skc2,skc3（第二列可省略或写多个，逗号分隔）',
  },
  async runItem({ client, item, options, dryRun }) {
    const productId = Number(item.payload?.productId);
    if (!Number.isFinite(productId) || productId <= 0) return { skipped: true, message: 'productId 非法' };

    const activityType = Number(options?.activityType);
    if (!Number.isFinite(activityType)) return { skipped: true, message: 'activityType 未填（必填）' };
    const activityStock = Number(options?.activityStock);
    if (!Number.isFinite(activityStock)) return { skipped: true, message: 'activityStock 未填（必填）' };

    const skcList = numList(item.payload?.skcList);
    const sessionIds = numList(options?.sessionIds);
    const mode = options?.mode === 'semi' ? 'semi' : 'normal';

    const el = {
      productId,
      activityStock,
      activityEnrollPrivilegeType: 0,
      sessionIds,
    };
    if (mode === 'semi') {
      const siteId = Number(options?.siteId);
      if (!Number.isFinite(siteId)) return { skipped: true, message: 'semi 模式必须填 siteId' };
      el.siteInfoList = skcList.length ? [{ siteId, skcList }] : [{ siteId }];
    } else {
      el.skcList = skcList;
    }

    const body = { activityType };
    const thematic = options?.activityThematicId;
    if (thematic !== undefined && thematic !== null && String(thematic).trim() !== '') {
      body.activityThematicId = String(thematic).trim();
    }
    body.productList = [el];

    if (dryRun) {
      return {
        ok: true,
        message: `演练：将 POST ${mode === 'semi' ? PATH_ENROLL_SEMI : PATH_ENROLL} ${JSON.stringify(body)}`,
      };
    }

    const path = mode === 'semi' ? PATH_ENROLL_SEMI : PATH_ENROLL;
    const res = await client.globalReq(path, body, { method: 'POST' });

    // 竞品按返回的 failList 逐 productId 记 failMsg
    const fail = (res?.failList ?? []).find((f) => Number(f?.productId) === productId);
    if (fail) return { ok: false, message: fail.failMsg || '服务端返回报名失败' };

    return { ok: true, message: `已报名（商品 ${productId}）` };
  },
});
