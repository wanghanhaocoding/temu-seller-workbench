/**
 * 资质（productQualification）读写助手（竞品模块: productQualification）
 *
 * 全部来自反混淆（scripts/deobfuscate.mjs 可复现），源文件
 *   public__electron__api__temu__productQualification.js
 *   public__electron__service__temu__task__orderCompliance.js（doQualification #L177-L190）
 *
 * 证据：
 *   · docs/contracts/api-modules.md#3.15 —— page / pageInfo / certDetail / updateByTemplate /
 *     doUpdateByTemplate 的 path 与 payload 形状，且 updateByTemplate **只处理 upload_status===6 的项**。
 *   · docs/contracts/task-services.md#2.19 —— orderCompliance 三段（合规 → 实拍图 → 资质）、
 *     模板侧 pageInfo 的 `_cache` 去重、「模板商品已被删除」、**资质上传失败被吞掉（只记日志）**、无 isRunning。
 *   · docs/contracts/endpoints.md#A —— `/mms/arbok/product_cert/query/{list,detail}` 与
 *     `/bg-lich-mms/cert/product/upload` 三行（static only）。
 *
 * ★ 前提修正：资质**不需要本地文件上传**。fileUrl 取自「模板商品」certDetail 的
 *   `product_cert_info.inspect_report_files[].original_file_url` —— 即「把模板商品已上传的资质文件
 *   复用到目标商品」。工作区没有竞品服务端 FileApi.uploadS3 也不影响本能力。
 *
 * 字段名以实测为准的说明：payload 形状来自 api-modules.md#3.15 的反混淆源码
 * （productId / realPictures[].imageUrl / extendedInfo 的 5 个 gray 开关 /
 *  productCatCertReqList[].{certType, inspectReportFiles[].{fileName,authCode,fileUrl}}）。
 * 若实测响应字段不同，按实测改这里并在注记里写清差异，**不得静默改契约文档**。
 */

export const PATH_QUAL_LIST = '/mms/arbok/product_cert/query/list';
export const PATH_QUAL_DETAIL = '/mms/arbok/product_cert/query/detail';
export const PATH_QUAL_UPLOAD = '/bg-lich-mms/cert/product/upload';

/** upload_status===6 = 待上传（模板侧可复用的资质项） */
export const QUAL_UPLOAD_STATUS = 6;

/** extendedInfo 的 5 个 gray 开关（键名与竞品 payload 一致，含 `Gary` 这个竞品拼写） */
export const QUAL_EXTENDED_KEYS = [
  'hitUploadGray',
  'hitNewDocGray',
  'hitFrDocGray',
  'hitUploadMultiAuthCodesGray',
  'hitUploadMultiLanguageGary',
];

/** 模板侧 pageInfo 缓存（对齐 §2.19 的 `TaskOrderComplianceService._cache`：批次内去重） */
const templateCertCache = new Map();

/** 清空模板侧缓存（对齐 §2.19 的 `_cache` 在 doTask 开始时清空） */
export function resetQualificationCache() {
  templateCertCache.clear();
}

/** 只读：查商品的资质页行 → `product_with_cert_list[0]`（无则 null） */
export async function qualificationPageInfo({ client, productId }) {
  const r = await client.globalReq(PATH_QUAL_LIST, { product_ids: [Number(productId)] }, { method: 'POST' });
  // globalReq 已解一层 result；兼容直接给 result / 再包一层两种桩
  const rows = r?.product_with_cert_list ?? r?.result?.product_with_cert_list ?? [];
  return Array.isArray(rows) ? (rows[0] ?? null) : null;
}

/** 模板侧 pageInfo：同一个批次内按 productId 去重（对齐 §2.19 的 `_cache`） */
export async function templateQualificationInfo({ client, productId }) {
  const key = Number(productId);
  if (templateCertCache.has(key)) return templateCertCache.get(key);
  const row = await qualificationPageInfo({ client, productId: key });
  templateCertCache.set(key, row);
  return row;
}

/** 只读：按 cert_type 查模板商品的资质详情 */
export async function qualificationCertDetail({ client, productId, certType }) {
  return client.globalReq(PATH_QUAL_DETAIL, {
    product_id: Number(productId), cert_type: certType,
  }, { method: 'POST' });
}

/** 模板侧可提交项：**只认 upload_status===6**（与 §3.15 的 updateByTemplate 过滤一致） */
export function selectUploadableItems(templateInfo) {
  const list = templateInfo?.product_cert_info_list;
  if (!Array.isArray(list)) return [];
  return list.filter((x) => Number(x?.upload_status) === QUAL_UPLOAD_STATUS);
}

/** 兼容 camelCase / snake_case 两种实测响应：real_pictures → [{imageUrl}] */
export function toRealPictures(list) {
  return (Array.isArray(list) ? list : []).map((p) => ({ imageUrl: p?.imageUrl ?? p?.image_url }));
}

/** 兼容 camelCase / snake_case：inspect_report_files → [{fileName,authCode,fileUrl}] */
export function toInspectReportFiles(list) {
  return (Array.isArray(list) ? list : []).map((f) => ({
    fileName: f?.fileName ?? f?.file_name,
    authCode: f?.authCode ?? f?.auth_code,
    fileUrl: f?.fileUrl ?? f?.original_file_url,
  }));
}

/** 兼容 camelCase / snake_case：extended_info → 5 个 gray 开关（缺失补 null，不伪造布尔值） */
export function toExtendedInfo(info) {
  const src = info ?? {};
  const out = {};
  for (const k of QUAL_EXTENDED_KEYS) {
    const snake = k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    out[k] = src[k] ?? src[snake] ?? null;
  }
  return out;
}

/**
 * 组装 doUpdateByTemplate 的请求体（顶层键与 §3.15 一一对应）。
 *   { productId, realPictures:[{imageUrl}], extendedInfo:{5 个 gray},
 *     productCatCertReqList:[{certType, inspectReportFiles:[{fileName,authCode,fileUrl}]}] }
 */
export function buildQualificationPayload({ certType, inspectReportFiles, realPictures, extendedInfo, targetProductId }) {
  return {
    productId: Number(targetProductId),
    realPictures: toRealPictures(realPictures),
    extendedInfo: toExtendedInfo(extendedInfo),
    productCatCertReqList: [
      { certType, inspectReportFiles: toInspectReportFiles(inspectReportFiles) },
    ],
  };
}

/**
 * 复刻竞品 `updateByTemplate(templateInfo, taskInfo)`：
 * 遍历**模板侧** product_cert_info_list → 逐项 certDetail 取已上传的资质文件 →
 * 组装目标商品的 payload → POST /bg-lich-mms/cert/product/upload。
 *
 * 与竞品的两处刻意差异（防御式，契约 §3.15 未规定）：
 *   1. 模板侧该 certType 的 `inspect_report_files` 为空（或缺 fileUrl）时**跳过该项**，
 *      不提交空文件、不造假 URL；
 *   2. `dryRun=true` 时只组装 payload 不发请求（演练隔离）。
 *
 * @returns {{ payloads: object[], submitted: any[], skipped: {certType:any,message:string}[] }}
 */
export async function updateByTemplate({
  client, templateCertInfo, templateProductId, targetProductId, dryRun = false,
}) {
  const templateId = Number(templateProductId ?? templateCertInfo?.product_base_info?.product_id);
  const payloads = [];
  const submitted = [];
  const skipped = [];

  for (const item of selectUploadableItems(templateCertInfo)) {
    const certType = item?.cert_type;
    const detail = await qualificationCertDetail({ client, productId: templateId, certType });
    const certInfo = detail?.product_cert_info ?? detail?.result?.product_cert_info ?? {};
    const files = toInspectReportFiles(certInfo.inspect_report_files);

    // 只复用模板侧**已上传**的文件：一个文件都没有 / 有文件但缺 fileUrl → 跳过该项
    if (!files.length || files.some((f) => !f.fileUrl)) {
      skipped.push({
        certType,
        message: `模板商品的资质文件缺失 fileUrl（certType=${certType}），已跳过（不提交空文件）`,
      });
      continue;
    }

    const payload = buildQualificationPayload({
      targetProductId,
      certType,
      inspectReportFiles: certInfo.inspect_report_files,
      realPictures: certInfo.real_pictures,
      extendedInfo: detail?.extended_info,
    });
    payloads.push(payload);
    if (dryRun) continue;   // 演练：只产出报文，不发写请求

    await client.globalReq(PATH_QUAL_UPLOAD, payload, { method: 'POST' });
    submitted.push(certType);
  }

  return { payloads, submitted, skipped };
}
