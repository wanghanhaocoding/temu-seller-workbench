/**
 * 「修改期望到货」任务（竞品 tab: editExpectDelivery）
 *
 * 接口与字段来源（反混淆自竞品 app.asar v2.4.32，可用 scripts/deobfuscate.mjs 复现）：
 *   · api 模块 public__electron__api__temu__sale.js
 *       updateExpectDeliveryProducts(exceptReceiveAreaConfigType, productSkcIdList)
 *         → POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea
 *            body: { exceptReceiveAreaConfigType, productSkcIdList }
 *       pageExpectDeliveryProducts({ pageSize, pageNumber })
 *         → POST /mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig   （只读）
 *   · task 模块 public__electron__service__temu__task__editExpectDelivery.js
 *       area      = task.data.area      || 1     ← exceptReceiveAreaConfigType 默认 1
 *       sleepTime = task.data.sleepTime || 5     ← 每页间隔秒数
 *       成功后按批回写子任务：addSubTasks(taskId, [{ message:'修改期望发货地址成功', status:10 }])
 *
 * 注意：字段名是 except（竞品接口的拼写），不是 expect。
 * 引擎负责演练/限速/退避/停/续跑/日志，runItem 只管「改一个 SKC」这件事。
 */

import { registerTask } from './task-runner.mjs';

export const EDIT_DELIVERY_TASK_ID = 'editExpectDelivery';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'EDIT_DELIVERY';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 500;

const PATH_EDIT = '/mms/turbo/supplier/pick/out/config/editExpectReceiveArea';
const PATH_QUERY = '/mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig';

/** exceptReceiveAreaConfigType 取值。默认 1 来自竞品默认值；其余值需在后台页面逐个核对后再补。 */
export const AREA_TYPES = [
  { value: 1, label: '默认（竞品默认值 1）' },
];

/** 只读：分页查 SKC 备货/期望到货配置（演练与排查用，不写任何数据） */
export async function queryExpectDeliveryConfigs({ client, pageSize = 20, pageNumber = 1 } = {}) {
  return client.globalReq(PATH_QUERY, { pageSize, pageNumber }, { method: 'POST' });
}

registerTask({
  id: EDIT_DELIVERY_TASK_ID,
  label: '修改期望到货',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 editExpectDelivery 行）：data.sleepTime||5s。
  sleepMs: 5000,
  note: '批量设置 SKC 的期望收货区域。接口与字段来自反混淆（exceptReceiveAreaConfigType + productSkcIdList）。区域取值目前只确认了默认值 1，其余取值需在后台核对后再执行真写。',
  fields: [
    { name: 'area', label: '期望收货区域类型', type: 'select', required: true, options: AREA_TYPES, default: 1 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'productSkcId', label: 'SKC ID', hint: '每行一个 SKC ID（productSkcId），或用商品页复制' },
  // 只读候选待办：分页拉 SKC 备货/期望到货配置（pageQuerySkcPickOutConfig）。
  // 行字段来自竞品反混淆源码（editExpectDelivery.clean.js）：items[].{productId, productName, productSkcId, expectReceiveAreaConfigType}
  // 只读不写 editExpectReceiveArea；按 productSkcId 去重；达到 limit 即停（竞品契约 pageSize=100）。
  autoLoadCandidates: true,
  candidatesLabel: '载入 SKC 待办',
  async listCandidates({ client, limit = 500, options = {} } = {}) {
    const out = [];
    const seen = new Set();
    for (let page = 1; page <= 50; page++) {
      const r = await queryExpectDeliveryConfigs({ client, pageSize: 100, pageNumber: page });
      const items = r?.items ?? [];
      for (const row of items) {
        const skc = Number(row.productSkcId);
        if (!Number.isFinite(skc) || skc <= 0 || seen.has(skc)) continue;
        seen.add(skc);
        out.push({
          key: skc,
          line: String(skc),
          label: row.productName || String(skc),
          payload: {
            productId: Number(row.productId) || null,
            productSkcId: skc,
            expectReceiveAreaConfigType: row.expectReceiveAreaConfigType ?? null,
          },
        });
        if (out.length >= limit) return out;
      }
      if (items.length < 100) break;
    }
    return out;
  },
  async runItem({ client, item, options, dryRun }) {
    const productSkcId = Number(item.payload?.productSkcId ?? item.payload?.skcId ?? item.key);
    if (!Number.isFinite(productSkcId) || productSkcId <= 0) {
      return { skipped: true, message: 'SKC 非法' };
    }
    const area = Number.parseInt(options?.area ?? AREA_TYPES[0].value, 10);
    if (!Number.isFinite(area)) return { skipped: true, message: '期望收货区域类型非法' };

    const body = { exceptReceiveAreaConfigType: area, productSkcIdList: [productSkcId] };

    if (dryRun) {
      // 演练输出精确报文（可逐字核对），而不是一句计划文案
      return { ok: true, message: `演练：将 POST ${PATH_EDIT} ${JSON.stringify(body)}` };
    }

    await client.globalReq(PATH_EDIT, body, { method: 'POST' });

    return { ok: true, message: `已设为 ${area}` };
  },
});
