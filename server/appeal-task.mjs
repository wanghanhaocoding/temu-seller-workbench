/**
 * 「违规下架申诉」任务（竞品 tab: appealProductRemoved）
 *
 * 完整流程来自反混淆（scripts/deobfuscate.mjs 可复现）：
 *   · api：public__electron__api__temu__appeal.js
 *       queryProductSkcBasicInfo(productSkcId, toolId)  → POST /api/kiana/marvel-supplier/api/ultraman/chat/reception/queryProductSkcBasicInfo
 *           body = { productSkcId, toolId }
 *       queryMessage(msgId = '')                        → POST /bg/cute/api/merchantService/chat/queryMessage
 *           body = { msgId, direction: 2, limit: 20 }
 *       sendMessage(contentType, content)               → POST /bg/cute/api/merchantService/chat/sendMessage
 *           body = { contentType, content }
 *       productRemoved(...)                             → POST /visage-agent-seller/product/skc/batch/change/sale/status（走 API 下架，本任务不用）
 *   · flow：public__electron__service__temu/removeProduct.js（申诉任务委托给它）
 *       const info = await appeal().queryProductSkcBasicInfo(skcId)          // { productName, productPicture }
 *       const content = JSON.stringify({
 *         name: info.result.productName,
 *         img:  info.result.productPicture,
 *         dataType: 1,
 *         dataId: String(skcId),
 *         toolId: 0x2303e7c019f,
 *       })
 *       const r = await appeal().sendMessage(7, content)                     // contentType=7
 *       const msgId = r.result.msgId
 *       轮询 queryMessage(msgId) → messageList.find(m => m.parentMsgId === msgId)?.content
 *       日志口径：「开始下架商品(chat)」「下架成功」「下架商品完成(chat)」「多次未查询到下架结果」
 *
 * 说明：这是**通过客服会话提交整改/下架请求**，不是静默删除。默认演练；真执行需确认令牌。
 *       toolId 的默认值在竞品里是个算术常量表达式，这里逐字沿用同一表达式以保证与客户端一致。
 */

import { registerTask } from './task-runner.mjs';

export const APPEAL_TASK_ID = 'appealProductRemoved';
/** 真执行确认令牌 */
export const CONFIRM_TOKEN = 'APPEAL_REMOVED';
/** 真执行单次上限 */
export const REAL_MAX = 100;

const PATH_SKC_INFO = '/api/kiana/marvel-supplier/api/ultraman/chat/reception/queryProductSkcBasicInfo';
const PATH_QUERY_MSG = '/bg/cute/api/merchantService/chat/queryMessage';
const PATH_SEND_MSG = '/bg/cute/api/merchantService/chat/sendMessage';

/** 竞品里的 contentType 常量（0x17c*0xc + 0x123a - 0x2403 = 7） */
export const APPEAL_CONTENT_TYPE = 7;
/** 竞品里的 toolId 常量表达式，逐字沿用 */
export const APPEAL_TOOL_ID = 0xc13975a * 0x2a5 + 0x453fc8a67d7 - 0x6836449ca * 0x59;
/** 消息内容里 dataType 固定 1 */
const DATA_TYPE = 1;
/** 内容体里的工具 ID（竞品在 content 里带的是这个） */
const CONTENT_TOOL_ID = 0x2303e7c019f;

/** 只读：查 SKC 基本信息（演练也用，用来预览将要发送的内容） */
export async function querySkcBasicInfo({ client, productSkcId, toolId = APPEAL_TOOL_ID }) {
  return client.globalReq(PATH_SKC_INFO, { productSkcId, toolId }, { method: 'POST' });
}

/** 只读：查会话消息 */
export async function queryMessage({ client, msgId = '' }) {
  return client.globalReq(PATH_QUERY_MSG, { msgId, direction: 2, limit: 20 }, { method: 'POST' });
}

/** 复刻竞品的内容体构造 */
export function buildAppealContent({ skcId, productName, productPicture }) {
  return JSON.stringify({
    name: productName,
    img: productPicture,
    dataType: DATA_TYPE,
    dataId: String(skcId),
    toolId: CONTENT_TOOL_ID,
  });
}

registerTask({
  id: APPEAL_TASK_ID,
  label: '违规下架申诉',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 appealProductRemoved 行）：固定 5000ms。
  // 注意：契约允许本服务的「无停止检查」例外，引擎层不强制打断（差异由文档登记）。
  sleepMs: 5000,
  note: '通过客服会话提交整改/下架申诉（chat 接口，contentType=7）。逻辑来自反混淆 removeProduct.js：queryProductSkcBasicInfo → 构造 {name,img,dataType:1,dataId,toolId} → sendMessage →（可选）轮询 queryMessage 取回复。演练会先只读查商品信息并展示将要发送的内容；真执行需确认令牌。⚠轮询是在逐项循环里同步等待的，默认关闭（pollTimes=0）；需要看回复再调大，但会显著拉长总耗时。',
  fields: [
    { name: 'pollTimes', label: '回复轮询次数（0=不等回复，不阻塞）', type: 'number', default: 0, min: 0, max: 20 },
    { name: 'pollIntervalMs', label: '轮询间隔(ms)', type: 'number', default: 3000, min: 500, max: 30000 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 10, min: 1, max: 50 },
  ],
  item: { key: 'skcId', label: 'SKC ID', hint: '每行一个 productSkcId（违规待整改的 SKC）' },
  async runItem({ client, item, options, dryRun }) {
    const skcId = Number(item.payload?.skcId ?? item.payload?.productSkcId ?? item.key);
    if (!Number.isFinite(skcId) || skcId <= 0) return { skipped: true, message: 'skcId 非法' };

    // 只读：拿商品信息（演练也走这一步，用来预览内容）
    const info = await querySkcBasicInfo({ client, productSkcId: skcId });
    const r = info?.result ?? info;
    const productName = r?.productName;
    const productPicture = r?.productPicture;
    if (!productName) return { skipped: true, message: '未查到该 SKC 的商品信息（可能不是违规下架商品）' };

    const content = buildAppealContent({ skcId, productName, productPicture });

    if (dryRun) {
      return { ok: true, message: `演练：将就「${String(productName).slice(0, 24)}…」发送申诉（contentType ${APPEAL_CONTENT_TYPE}，内容 ${content.length} 字节）` };
    }

    const sent = await client.globalReq(PATH_SEND_MSG, {
      contentType: APPEAL_CONTENT_TYPE,
      content,
    }, { method: 'POST' });
    if (sent?.success !== true) {
      return { ok: false, message: `申诉发送失败：${sent?.errorMsg ?? ''}${sent?.errorCode ? `（${sent.errorCode}）` : ''}` };
    }

    const msgId = sent?.result?.msgId;
    const times = Number(options?.pollTimes ?? 0);
    const interval = Number(options?.pollIntervalMs ?? 3000);

    // 默认不等回复：轮询是「逐项同步等待」，会把总耗时拉成 times × interval × 项数
    if (!(times > 0) || !msgId) {
      return { ok: true, message: '已提交申诉（未等待回复，可稍后到客服会话查看）' };
    }

    let reply = null;
    for (let i = 0; i < times && msgId; i++) {
      await new Promise((res) => setTimeout(res, interval));
      const q = await queryMessage({ client, msgId });
      reply = (q?.result?.messageList ?? []).find((m) => m?.parentMsgId === msgId);
      if (reply?.content) break;
    }

    if (reply?.content) {
      return { ok: true, message: `已提交申诉，收到回复：${String(reply.content).slice(0, 120)}` };
    }
    return { ok: true, message: '已提交申诉，多次未查询到回复（可稍后到客服会话查看）' };
  },
});
