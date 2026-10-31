/**
 * 「合规任务」任务（竞品 tab: compliance）
 *
 * 全部来自反混淆（scripts/deobfuscate.mjs 可复现），源文件
 *   public__electron__api__temu__productCompliance.js
 *   public__electron__service__temu__task__compliance.js
 *
 * 接口：
 *   page({page_num, page_size, ...})   → POST /ms/bg-flux-ms/compliance_property/page_query
 *   pageInfo(spuId) = page({spu_id_list:[spuId]}).data[0]
 *   detail(goods_id, spu_id, wait_task_list) → POST /ms/bg-flux-ms/compliance_property/query_detail
 *       body = { goods_id, spu_id, wait_task_list }
 *   updateByTemplate(inputs, row)      → POST /ms/bg-flux-ms/compliance_property/edit_compliance
 *       body = { cat_id, spu_id, group_sku_by_same_info: true, goods_id, template_edit_request_list }
 *
 * 竞品 updateByTemplate 的真实逻辑（已完整解出）：
 *   1) detail = detail(row.goods_id, row.spu_id, row.wait_task_dtolist)
 *   2) 把 wait_task_dtolist 里的 task_id / status 回填到 detail.template_list 每个模板
 *   3) template_edit_request_list = detail.template_list.map(tpl => {
 *        const input = inputs.template_list.find(x => x.task_type === tpl.task_type);
 *        if (!input) return tpl;                      ← ★ 没有输入时原样透传（本任务走这条）
 *        ... sku_multi_detail 按 sku_name 双向映射、sku_group_multi_detail_list 同理、
 *            property_upload_detail 里 vid_list 恰好为 [0] 的项删掉 vid_list、
 *            properties / rep_detail_list(过滤 default_select) / reject_reason_list / images / input_text 透传
 *      })
 *
 * 本任务采用**第 3 步的「无输入」分支**：只做只读查询 → 回填 task_id/status → 原样提交模板。
 * 即「确认/提交 SPU 的合规信息，不修改任何属性值」——这是竞品代码里真实存在的路径。
 * 若要真正改属性值（input_text / images / properties），需要把 inputs 结构接进来（后续可扩展）。
 *
 * ⚠合规信息影响上架，默认演练；真执行需确认令牌。
 */

import { registerTask } from './task-runner.mjs';

export const COMPLIANCE_TASK_ID = 'compliance';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'COMPLIANCE';
/** 真执行单次上限 */
export const REAL_MAX = 200;

const PATH_PAGE = '/ms/bg-flux-ms/compliance_property/page_query';
const PATH_DETAIL = '/ms/bg-flux-ms/compliance_property/query_detail';
const PATH_EDIT = '/ms/bg-flux-ms/compliance_property/edit_compliance';

/** 只读：按 SPU 查合规页行（pageInfo 等价实现） */
export async function pageInfo({ client, spuId }) {
  const r = await client.globalReq(PATH_PAGE, {
    page_num: 1, page_size: 10, spu_id_list: [Number(spuId)],
  }, { method: 'POST' });
  const rows = r?.data ?? r?.list ?? [];
  return rows[0] ?? null;
}

/** 只读：查合规详情（goods_id + spu_id + wait_task_list） */
export async function queryDetail({ client, goodsId, spuId, waitTaskList }) {
  return client.globalReq(PATH_DETAIL, {
    goods_id: goodsId, spu_id: Number(spuId), wait_task_list: waitTaskList,
  }, { method: 'POST' });
}

/**
 * 组装 edit_compliance 的请求体：只读 page_query 取行 → query_detail 取模板 → 回填 task_id/task_status。
 * 不可提交时返回 { skipReason }（不改任何数据）。合规任务与订单合规任务共用。
 */
export async function buildComplianceSubmission({ client, spuId }) {
  const row = await pageInfo({ client, spuId });
  if (!row) return { skipReason: '未查到该 SPU 的合规信息' };
  const waitTaskList = row.wait_task_dtolist ?? [];
  if (!waitTaskList.length) return { skipReason: '该 SPU 没有合规待办' };
  const detail = await queryDetail({
    client, goodsId: row.goods_id, spuId: row.spu_id ?? spuId, waitTaskList,
  });
  const templates = detail?.template_list ?? [];
  if (!templates.length) return { skipReason: '合规模板不存在' };
  fillTaskRefs(templates, waitTaskList);
  return {
    templates,
    body: {
      cat_id: row.cat_id,
      spu_id: row.spu_id ?? spuId,
      group_sku_by_same_info: true,
      goods_id: row.goods_id,
      template_edit_request_list: templates,
    },
  };
}

/** 复刻竞品第 2 步：把 task_id / task_status 从 wait_task_dtolist 回填到模板 */
export function fillTaskRefs(templateList, waitTaskList) {
  for (const tpl of templateList ?? []) {
    const wt = (waitTaskList ?? []).find((x) => x.task_type === tpl.task_type);
    if (wt) {
      tpl.task_id = wt.task_id;
      tpl.task_status = wt.status;
    }
  }
  return templateList ?? [];
}

registerTask({
  id: COMPLIANCE_TASK_ID,
  label: '合规任务',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 compliance 行）：三段闸门 pLimit(3)/pLimit(1)/pLimit(1)
  // 无单一并发值 → 不声明 concurrency（引擎默认 1；TASK-011 允许 {1,3} 并记录实际值）；
  // 固定 sleep 取三档（3000/5000/10000）中的 5000；三个统计键属「声明口径」。
  sleepMs: 5000,
  reportData: { complianceTotal: 0, livePhotoTotal: 0, qualificationTotal: 0 },
  note: '提交 SPU 的合规信息（不改属性值，走竞品代码里的「无输入→原样透传模板」分支）。流程复刻自反混淆：只读 page_query 取行 → query_detail 取模板 → 回填 task_id/task_status → edit_compliance 提交。⚠影响上架，默认演练；真执行需确认令牌。',
  fields: [
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'spuId', label: 'SPU（productId）', hint: '每行一个 productId；没有合规待办的会被跳过' },
  async runItem({ client, item, dryRun }) {
    const spuId = Number(item.payload?.spuId ?? item.payload?.productId ?? item.key);
    if (!Number.isFinite(spuId) || spuId <= 0) return { skipped: true, message: 'spuId 非法' };

    const built = await buildComplianceSubmission({ client, spuId });
    if (built.skipReason) return { skipped: true, message: built.skipReason };
    const templates = built.templates;

    if (dryRun) {
      return {
        ok: true,
        message: `演练：将 POST ${PATH_EDIT} ${JSON.stringify(built.body)}`,
      };
    }

    await client.globalReq(PATH_EDIT, built.body, { method: 'POST' });
    return { ok: true, message: `已提交合规信息（${templates.length} 个模板）` };
  },
});
