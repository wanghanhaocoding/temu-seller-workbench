/**
 * 「批量取消报活动」任务（竞品 tab: activityLogout）
 *
 * 接口与字段来源（反混淆自竞品 app.asar v2.4.32，用 scripts/deobfuscate.mjs 可复现）：
 *   · public__electron__api__temu__activity.js
 *       cancelEnrollRecord(enrollIds, cancelReason = '申报错了')
 *         → POST /api/kiana/gamblers/marketing/enroll/cancel
 *            body: { enrollIds, cancelReason }
 *       pageEnrollRecord(pageNo = 1, pageSize = 40)
 *         → POST /api/kiana/gamblers/marketing/enroll/list          （只读：列已报名记录）
 *   · public__electron__service__temu__task__activityLogout.js
 *       任务名「开始批量活动取消报名商品任务」，逐条记录用 enrollId / EnrollRecord，
 *       分页 sleepTime 控制节奏
 *
 * 取消报名是**纯取消**（不花钱、不改价），但仍会真实改变平台侧报名状态 → 默认演练。
 */

import { registerTask } from './task-runner.mjs';

export const ACTIVITY_LOGOUT_TASK_ID = 'activityLogout';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'CANCEL_ENROLL';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 500;

const PATH_CANCEL = '/api/kiana/gamblers/marketing/enroll/cancel';
const PATH_LIST = '/api/kiana/gamblers/marketing/enroll/list';

/** 竞品里的默认取消原因 */
export const DEFAULT_CANCEL_REASON = '申报错了';

/** 只读：列出已报名记录（给前端选待取消项 / 排查用，不写任何数据） */
export async function pageEnrollRecord({ client, pageNo = 1, pageSize = 40 } = {}) {
  return client.globalReq(PATH_LIST, { pageNo, pageSize }, { method: 'POST' });
}

registerTask({
  id: ACTIVITY_LOGOUT_TASK_ID,
  label: '批量取消报活动',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 activityCancel 行）：data.sleepTime||5s。
  sleepMs: 5000,
  note: '批量退出已报名的营销活动（纯取消，不涉及费用与价格）。默认演练；真执行需确认令牌。取消原因默认沿用竞品的「申报错了」。',
  fields: [
    { name: 'cancelReason', label: '取消原因', type: 'text', required: true, maxlength: 50, default: DEFAULT_CANCEL_REASON },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'enrollId', label: '报名记录 ID', hint: '每行一个 enrollId（可用「载入待办」列出）' },
  /** 只读候选待办：已报名活动记录 */
  async listCandidates({ client, limit = 200 } = {}) {
    const r = await pageEnrollRecord({ client, pageNo: 1, pageSize: Math.min(100, limit) });
    const rows = r?.pageItems ?? r?.dataList ?? r?.list ?? [];
    return rows.slice(0, limit).map((x) => ({
      key: x.enrollId ?? x.id,
      label: `报名 ${x.enrollId ?? x.id}`,
      detail: x.activityName ?? x.productName ?? '',
    }));
  },
  async runItem({ client, item, options, dryRun }) {
    const enrollId = Number(item.payload?.enrollId ?? item.payload?.id ?? item.key);
    if (!Number.isFinite(enrollId) || enrollId <= 0) {
      return { skipped: true, message: '报名记录 ID 非法' };
    }
    const cancelReason = String(options?.cancelReason ?? DEFAULT_CANCEL_REASON).slice(0, 50);
    if (!cancelReason) return { skipped: true, message: '取消原因不能为空' };

    const body = { enrollIds: [enrollId], cancelReason };

    if (dryRun) {
      return { ok: true, message: `演练：将 POST ${PATH_CANCEL} ${JSON.stringify(body)}` };
    }

    await client.globalReq(PATH_CANCEL, body, { method: 'POST' });

    return { ok: true, message: `已取消报名 ${enrollId}` };
  },
});
