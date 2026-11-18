/**
 * 套图变体矩阵 + 每张完成元数据 + AI 可选路径提示词
 *
 * 这个模块干什么：
 *   把「一个商品出一套图」拆成可枚举、可续跑、可对账的**输出单元**：
 *     · SUIT_VARIANT_IDS / VARIANTS  三个变体的权威定义（白底 / 细节特写 / 场景）
 *     · planSuite                     一个「素材组 × 模板」展开成哪几张产物、期望几张
 *     · suiteMeta 读写                每张的完成元数据（ok/bytes/ms/error/at）
 *     · missingOutputs                只返回缺失或失败的变体 —— 续跑据此只补缺口
 *
 * ⚠ 续跑语义（plan brief §1-8，锁定）：**不得照搬 podImage 的「同名即跳过」**
 *   （server/pod-image-task.mjs:129 用 startsWith(basename.) 做前缀匹配，一张成功两张失败会被判整套完成）。
 *   这里逐张记元数据，missingOutputs 只认「该张文件在 且 meta 记 ok」。
 *
 * ⚠ AI 可选路径（plan RV1，默认关闭）：buildScenePrompt 只给 AI 场景增强分支用；
 *   默认路径（aiSceneEnhance=false）根本不调它，也不调任何出图通道。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 三个变体的 id 顺序即默认勾选顺序（前端变体开关组照这个顺序渲染） */
export const SUIT_VARIANT_IDS = ['white-bg', 'detail-closeup', 'scene'];

/**
 * 变体定义表。deterministic=true 表示该变体走本地确定性管线（零通道调用）；
 * needsTemplate=true 表示该变体需要 data/suit/templates 里的场景模板。
 * 三个变体**全部** deterministic —— AI 只作为 scene 的可选增强，不是一个独立变体。
 */
export const VARIANTS = [
  { variantId: 'white-bg', label: '白底（rembg 本地抠图）', deterministic: true, needsTemplate: false },
  { variantId: 'detail-closeup', label: '细节特写（纯代码裁剪放大）', deterministic: true, needsTemplate: false },
  { variantId: 'scene', label: '场景（模板透视合成）', deterministic: true, needsTemplate: true },
];

const VARIANT_SET = new Set(SUIT_VARIANT_IDS);

/** 变体 id 是否合法（不合法即抛，避免把一个拼错的变体名静默塞进产物名） */
export function assertVariantIds(variantIds) {
  const list = Array.isArray(variantIds) ? variantIds : [];
  for (const v of list) {
    if (!VARIANT_SET.has(v)) throw new Error(`未知变体：${v}（合法值 ${SUIT_VARIANT_IDS.join('|')}）`);
  }
  if (!list.length) throw new Error(`变体不能为空（至少选一个：${SUIT_VARIANT_IDS.join('|')}）`);
  return list;
}

/** 该变体的定义（找不到即抛） */
export function variantOf(variantId) {
  const v = VARIANTS.find((x) => x.variantId === variantId);
  if (!v) throw new Error(`未知变体：${variantId}`);
  return v;
}

/**
 * 一个「素材组 × 模板」展开成哪几张产物。
 * @param {{assetGroupKey:string, templateId:string, variantIds?:string[]}} o
 * @returns {{assetGroupKey:string, templateId:string, outputs:Array<{variantId:string,file:string}>, expectedCount:number}}
 */
export function planSuite({ assetGroupKey, templateId, variantIds = SUIT_VARIANT_IDS } = {}) {
  const ids = assertVariantIds(variantIds);
  return {
    assetGroupKey: String(assetGroupKey ?? ''),
    templateId: String(templateId ?? ''),
    outputs: ids.map((variantId) => ({
      variantId,
      file: `${assetGroupKey}--${templateId}--${variantId}.png`,
    })),
    expectedCount: ids.length,
  };
}

/** 一套图的元数据文件：<outDir>/<assetGroupKey>.suite.json */
export function suiteMetaPath(outDir, assetGroupKey) {
  return path.join(path.resolve(outDir), `${assetGroupKey}.suite.json`);
}

/**
 * 读一套图的元数据。
 * 文件不存在 → 空骨架（没跑过就是没跑过）；文件在但**解析失败** → 带 corrupt 标记的空骨架
 * （不静默当成「没跑过」：崩溃/并发写留下的截断 JSON 会被续跑误判成重跑，AI 增强路径就是重复付费）。
 */
export function readSuiteMeta(outDir, assetGroupKey) {
  const file = suiteMetaPath(outDir, assetGroupKey);
  let text = null;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { assetGroupKey, templateId: null, outputs: [], updatedAt: null, corrupt: false };
  }
  try {
    const j = JSON.parse(text);
    return {
      assetGroupKey,
      templateId: j.templateId ?? null,
      outputs: Array.isArray(j.outputs) ? j.outputs : [],
      updatedAt: j.updatedAt ?? null,
      corrupt: false,
    };
  } catch (e) {
    return { assetGroupKey, templateId: null, outputs: [], updatedAt: null, corrupt: true, corruptReason: String(e?.message ?? e) };
  }
}

/**
 * 一条输出的身份键：**模板 × 变体**。
 * 为什么不能只用 variantId：同一个素材组会配多份模板（素材组 × 模板交叉），
 * 只用 variantId 会让 tpl-a 的 scene 和 tpl-b 的 scene 互相覆盖，续跑就此漏跑/误跳。
 */
export function outputKeyOf(variantId, templateId) {
  return String(templateId ?? '') + '::' + String(variantId ?? '');
}

/** 某一「模板 × 变体」是否已完成（meta 记 ok）。文件在不在由调用方另判（元数据与磁盘互为印证） */
export function suiteEntryOk(meta, variantId, templateId) {
  const key = outputKeyOf(variantId, templateId);
  return (meta?.outputs ?? []).some((o) => outputKeyOf(o.variantId, o.templateId) === key && o.ok === true);
}

/**
 * 写一套图的元数据（合并式：同一「模板 × 变体」重跑就覆盖那一条，不动别的）。
 *
 * ⚠ 并发安全：suite meta 文件按「素材组」共用一个文件（模板 × 变体都往里写），而任务
 *   concurrency=3 —— 无锁的读-改-写会互相覆盖（后写者整体盖掉前写者，成功/失败记录凭空
 *   消失，续跑判定与对账全部失真）。这里按 assetGroupKey 维护进程内 Promise 链串行化，
 *   并用「临时文件 + rename」保证磁盘上的原子性（读方不会看到半截 JSON）。
 *
 * @param {string} outDir
 * @param {string} assetGroupKey
 * @param {{variantId:string, templateId:string, file:string, bytes?:number, ms?:number, ok:boolean, error?:string}} entry
 */
const _metaWrites = new Map();
export function writeSuiteMeta(outDir, assetGroupKey, entry) {
  const absOut = path.resolve(outDir);
  const lockKey = `${absOut}\u0000${assetGroupKey}`;
  // 链式串行：同一把锁上的写操作排队执行，互不等待地发起
  const prev = _metaWrites.get(lockKey) ?? Promise.resolve();
  const run = prev.then(() => writeSuiteMetaLocked(absOut, assetGroupKey, entry));
  _metaWrites.set(lockKey, run.catch(() => { /* 锁链不能因一次写失败而永久断掉 */ }));
  return run;
}

function writeSuiteMetaLocked(absOut, assetGroupKey, entry) {
  fs.mkdirSync(absOut, { recursive: true });
  const cur = readSuiteMeta(absOut, assetGroupKey);
  const at = new Date().toISOString();
  const rec = {
    variantId: String(entry.variantId),
    templateId: String(entry.templateId ?? cur.templateId ?? ''),
    file: String(entry.file),
    bytes: entry.bytes ?? null,
    ms: entry.ms ?? null,
    ok: !!entry.ok,
    error: entry.ok ? null : String(entry.error ?? '失败'),
    at,
  };
  const key = outputKeyOf(rec.variantId, rec.templateId);
  const outputs = cur.outputs.filter((o) => outputKeyOf(o.variantId, o.templateId) !== key);
  outputs.push(rec);
  outputs.sort((x, y) => (x.templateId + x.variantId).localeCompare(y.templateId + y.variantId));
  const next = { assetGroupKey, templateId: rec.templateId, outputs, updatedAt: at };
  const file = suiteMetaPath(absOut, assetGroupKey);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + String.fromCharCode(10));
  fs.renameSync(tmp, file); // 原子替换：读方要么看到旧全文、要么看到新全文
  return next;
}

/**
 * 只返回缺失/失败的变体（plan brief §1-8 的续跑口径）。
 * 「该张 meta 记 ok」才算完成 —— 一张成功两张失败不得判整套完成。
 * @param {object} meta readSuiteMeta 的返回值
 * @param {string[]} variantIds
 * @param {string} [templateId] 传了就连模板一起认（同一素材组配多份模板时必传，否则会互相覆盖）
 * @returns {string[]} 需要重跑的 variantId 清单
 */
export function missingOutputs(meta, variantIds = SUIT_VARIANT_IDS, templateId) {
  const ids = assertVariantIds(variantIds);
  if (templateId === undefined || templateId === null || templateId === '') {
    // 未指定模板：该变体在任意模板下成功过就算完成（单模板用法的向后兼容口径）
    const done = new Set((meta?.outputs ?? []).filter((o) => o.ok).map((o) => o.variantId));
    return ids.filter((v) => !done.has(v));
  }
  return ids.filter((v) => !suiteEntryOk(meta, v, templateId));
}

/**
 * AI 可选路径的场景提示词（**只**在 aiSceneEnhance===true 且 provider==='ark' 时使用）。
 * 默认路径不调这个函数，也不调任何出图通道。
 */
export function buildScenePrompt({ variantId, subject, detail, ratio } = {}) {
  if (variantId !== 'scene') {
    throw new Error(`AI 场景增强只作用于 scene 变体，收到 ${variantId}`);
  }
  const sub = String(subject ?? '商品').trim() || '商品';
  const det = String(detail ?? '').trim();
  const r = String(ratio ?? '1:1').trim() || '1:1';
  return [
    `请以我提供的商品实拍图为唯一视觉参考，生成一张「${sub}」的场景展示图。`,
    det ? `商品主体细节：${det}。` : '',
    '硬性要求：商品主体的造型、比例、结构、颜色、表面印花与文字必须与参考图完全一致，不改字、不改色、不美化、不新增或减少任何印花元素，不做风格化重绘；',
    '只替换/补充背景与摆放场景，商品本体逐像素保真；',
    `画面比例 ${r}，商品居中完整、四边留出少量干净留白，无水印、无边框、无多余文字。`,
  ].filter(Boolean).join('');
}
