/**
 * 「商品确认任务」任务（竞品 tab: productConfirm）
 *
 * 接口与元素形状来源（反混淆自竞品 app.asar v2.4.32，scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__productNuclearPrice.js
 *       batchSupplierConfirm(supplierConfirmReqList)
 *         → POST /bg-brando-mms/goods/batchSupplierConfirm
 *            body: { supplierConfirmReqList: [...] }
 *   · task：public__electron__service__temu__task__productConfirm.js
 *       const r = await api.nuclearPrice().batchConfirm(list.map(x => ({ goodsId: x.goodsId })))
 *       ← **元素形状 = { goodsId }**；任务名「批量提交商品确认任务」；
 *         返回按 failedDetails 记失败项（日志「批量提交商品确认任务部分失败」）
 *
 * 说明：goodsId 是**前台商品 ID**（15 位），不是 SPU。
 *   「待确认」清单不必手输：只读接口 POST /api/kiana/mms/robin/searchForChainSupplier
 *   body {pageNum,pageSize,removeStatus:0,supplierTodoTypeList:[6]} → dataList[].{productId,productName,goodsId}
 *   （类型 6 = 供应商待确认；来源：竞品 task 反混淆里的 supplierTodoTypeList:[6] + 本项目实抓请求/响应）
 */

import { registerTask } from './task-runner.mjs';

export const PRODUCT_CONFIRM_TASK_ID = 'productConfirm';
/** 真执行单次上限（演练不限） */
export const REAL_MAX = 500;

const PATH_CONFIRM = '/bg-brando-mms/goods/batchSupplierConfirm';
const PATH_LIST = '/api/kiana/mms/robin/searchForChainSupplier';
/** 平台待办类型：6 = 商品待确认 */
export const TODO_TYPE_CONFIRM = 6;
const PAGE_SIZE = 100;
/** 翻页上限保护，避免异常数据死循环 */
const MAX_PAGES = 50;

/** 只读：拉平台当前全部「待确认」商品（分页直到取完） */
export async function loadPendingConfirm({ client } = {}) {
  const all = [];
  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
    const r = await client.globalReq(PATH_LIST, {
      pageNum, pageSize: PAGE_SIZE, removeStatus: 0, supplierTodoTypeList: [TODO_TYPE_CONFIRM],
    }, { method: 'POST' });
    const rows = r?.dataList ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

registerTask({
  id: PRODUCT_CONFIRM_TASK_ID,
  label: '商品确认任务',
  dryRunSupported: true,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  note: '批量确认商品信息（上架前确认）。接口与元素形状来自反混淆：batchSupplierConfirm，body={supplierConfirmReqList:[{goodsId}]}，失败项按 failedDetails 记录。待办清单由平台只读拉取（supplierTodoTypeList=[6]），不用手输 goodsId，也不需要确认令牌（真执行仍有 500/次上限）。',
  fields: [
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'goodsId', label: 'goodsId', hint: '留空即可：会自动载入平台当前全部待确认商品；也可手输 goodsId（前台商品 ID，15 位，每行一个），或用「选择商品」勾选' },
  candidatesLabel: '载入待确认商品',
  /** 待办项留空时由引擎自动载入（竞品这个 tab 就是只填间隔、不填 ID） */
  autoLoadCandidates: true,
  /** 只读：平台当前待确认商品清单 */
  async listCandidates({ client, limit = REAL_MAX } = {}) {
    const rows = await loadPendingConfirm({ client });
    return rows
      .map((x) => ({ goodsId: Number(x?.goodsId), name: x?.productName }))
      .filter((x) => Number.isFinite(x.goodsId) && x.goodsId > 0)
      .slice(0, limit)
      .map((x) => ({ key: String(x.goodsId), line: String(x.goodsId), label: x.name ?? String(x.goodsId) }));
  },
  async runItem({ client, item, dryRun }) {
    const goodsId = Number(item.payload?.goodsId ?? item.payload?.goods_id ?? item.key);
    if (!Number.isFinite(goodsId) || goodsId <= 0) {
      return { skipped: true, message: 'goodsId 非法' };
    }

    const body = { supplierConfirmReqList: [{ goodsId }] };

    if (dryRun) {
      return { ok: true, message: `演练：将 POST ${PATH_CONFIRM} ${JSON.stringify(body)}` };
    }

    const res = await client.globalReq(PATH_CONFIRM, body, { method: 'POST' });

    const failed = res?.failedDetails ?? [];
    if (Array.isArray(failed) && failed.length) {
      const msg = failed.map((x) => x?.failMsg ?? x?.message ?? '').filter(Boolean).join('；');
      return { ok: false, message: msg || '服务端返回失败明细' };
    }

    return { ok: true, message: `已确认商品 ${goodsId}` };
  },
});
