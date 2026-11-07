/**
 * 侵权判定 · 本地 AI 判定通道（provider 抽象 + 分档 + 判定文本解析）
 *
 * ── 这是本范围唯一「有意偏离契约内部实现」的地方（plan.deviations D1：AI 提供方替换）──
 * 契约 §2.8 / §2.9 的判定文本来自**竞品自家服务端**的 AI 文本生成接口
 * （`temu/task_ai/generate_text`，L2'：客户端不含模型也不含算力 —— 归属见
 * docs/contracts/endpoints.md#B 的「服务端→客户端 WS 侧」表，同族结论见
 * docs/contracts/stuck-items.md 的 S-3「套图 AI 出图」）。本模块把**提供方**换成工作区
 * 本地能力，**并且只替换提供方**：
 *   · prompt 形状（buildJudgePrompt）、返回 JSON 形状（`infringement_index`）、
 *     分档边界（classifyDirIndex / classifyCollectIndex）、统计字段（reportData 三项）、
 *     队列语义 —— 全部与契约一致；
 *   · **不声称提供方等价**：契约里是竞品服务端算力，这里是工作区本地通道 / 离线夹具。
 *
 * 四值 provider（D1，JUDGE_PROVIDERS）：
 *   · vlm        —— 外部 VLM 通道（openai / anthropic 协议），**唯一能真跑出判定的通道**
 *   · doubao-web —— 复用 server/doubao-web.mjs 的 CDP 连接与登录态探测原语
 *   · ark        —— 复用 server/pod-image/config.mjs 的 resolveArkKey（火山方舟 Key）
 *   · fixture    —— 离线确定性夹具：sha1(key) 前 4 字节 % 101，不联网、**可复现**
 *
 * 硬约束（D1 的核心）：provider 不可用时**显式报错**（`AI 判定通道不可用：<原因>`），
 * **任何情况下都不得返回编造的 index**，也绝不在任务里写「判定失败就当作正常」。
 * 现状说明（不粉饰）：doubao-web / ark 目前只做到「能力探测 + 显式报错」——工作区既有的
 * 两条本地 AI 通道都是**出图**通道（豆包网页版出图、方舟 images/generations），没有
 * 「图片 → 侵权判定文本」的适配器；硬凑一个不存在的适配器就等于伪造判定分，所以这两条
 * 保留为显式报错。要真判定用 provider=vlm（需配 key，见 resolveVlmConfig）；
 * fixture 的判定分只用于演练/自检，任务日志里会显式标注来源
 * （见 server/infringement-detect-task.mjs）。
 *
 * 分档边界（D2：两套边界**分开实现、不得归一化**）：
 *   §2.8 classifyDirIndex    —— 0..50 正常 / 60<i<=70 疑似 / 0<i<=100 侵权（51–60 落侵权档）
 *   §2.9 classifyCollectIndex —— 0..50 normal / 50<i<=70 suspicious / 70<i<=100 infringement
 *
 * 证据行号：`service__temu__task__aiInfringementDetection.js#L95-L250`（2.8：4 个落盘目录、
 * pLimit(30)、reportData 三项、51–60 落侵权档、失败图 copyFileSync）、
 * `service__temu__task__collectProductInfringementDetection.js#L41-L147`（2.9：`products[]`
 * 输入、不落盘、`>50 && <=70` 才疑似）。
 * 重试口径：契约 §3「重试口径」记录这两处的 generateText 是 `retry(…,5,10000)`
 * （两层重试的总口径见 docs/contracts/api-modules.md#1.6）—— 本地通道没有「竞品服务端
 * 请求」可重试，所以这里在批次开始前做一次可用性预检、不可用即报错，不假装重试。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { doubaoStatus } from './doubao-web.mjs';
import { resolveArkKey, readConfigFile } from './pod-image/config.mjs';

// ── provider 抽象（D1：doubao-web / ark / vlm / fixture）────────────

export const PROVIDER_DOUBAO_WEB = 'doubao-web';
export const PROVIDER_ARK = 'ark';
export const PROVIDER_FIXTURE = 'fixture';
/** 外部 VLM 通道：两种协议，图片 → 侵权判定文本。见 resolveVlmConfig */
export const PROVIDER_VLM = 'vlm';

/** 可选提供方（顺序即前端 select 的展示顺序）；label 只用于展示 */
export const JUDGE_PROVIDERS = [
  { value: PROVIDER_VLM, label: '外部 VLM（OpenAI / Anthropic 协议；需配 VLM_API_KEY 等）' },
  { value: PROVIDER_DOUBAO_WEB, label: '豆包网页版（本地通道；需先登录一次豆包）' },
  { value: PROVIDER_ARK, label: '火山方舟 API（本地通道；需 Ark Key，按量付费）' },
  { value: PROVIDER_FIXTURE, label: '离线夹具（确定性哈希，不联网、不调模型；仅演练/自检）' },
];

/**
 * 默认提供方 = vlm。
 *
 * 为什么不再默认豆包网页版：它和 ark 都**只实现了「出图」**，没有
 * 「图片 → 判定文本」适配器，选它们只会拿到明确的报错（那是正确的，但无用）。
 * vlm 是唯一能真跑出判定的通道；未配置时也会给可操作的错，而不是「通道已损坏」。
 */
export const DEFAULT_JUDGE_PROVIDER = PROVIDER_VLM;

// ── 外部 VLM 通道：配置 ──────────────────────────────────
//
// 为什么需要它：契约 §2.8 / §2.9 的判定文本本来来自**竞品服务端**（L2'，客户端不含
// 模型也不含算力）。本模块只替换**提供方** —— prompt（buildJudgePrompt）、
// 返回 JSON 形状（infringement_index）、分档边界、统计字段全部与契约一致。
//
// 两种协议（与 collectbox-guard 技能的多通道一致，便于复用同一把 key）：
//   openai    → POST {base}/chat/completions，Authorization: Bearer <key>
//   anthropic → POST {base}/v1/messages，x-api-key: <key> + anthropic-version
// 图片两种传法：url（直接给链接，最快）/ base64（本地读文件转 data URL）
//
// 为什么不读 Pi 的 models.json：那是**别的工具的凭证库**。本工具走自己的
// `data/ai-config.json`（与 Ark Key 同一处，0o600），边界清晰、可单独撤销。

/** 预置通道；自定义网关用 VLM_BASE_URL + VLM_PROTOCOL + VLM_MODEL 覆盖 */
export const VLM_PRESETS = Object.freeze({
  stepfun: { protocol: 'openai', baseUrl: 'https://api.stepfun.com/step_plan/v1', model: 'step-5-preview' },
  openai: { protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
});

const VLM_PROTOCOLS = ['openai', 'anthropic'];
const VLM_IMG_MODES = ['url', 'base64'];

/**
 * 解析外部 VLM 配置。优先级：环境变量 > data/ai-config.json > 预置。
 *
 * @returns {{presetName,protocol,baseUrl,model,apiKey,imgMode,timeoutMs,missing,configured}}
 *   `missing` 列出还缺哪些项（供报错文案直接用），`configured` 为 missing 为空。
 */
export function resolveVlmConfig() {
  const cfg = readConfigFile();
  const envOf = (k) => String(process.env[k] ?? '').trim();
  const fileOf = (k) => String(cfg?.[k] ?? '').trim();
  const pick = (ek, fk) => envOf(ek) || fileOf(fk);

  const presetName = (pick('VLM_PRESET', 'vlmPreset') || 'stepfun').toLowerCase();
  const preset = VLM_PRESETS[presetName] ?? null;
  const protocol = (pick('VLM_PROTOCOL', 'vlmProtocol') || preset?.protocol || 'openai').toLowerCase();
  const baseUrl = (pick('VLM_BASE_URL', 'vlmBaseUrl') || preset?.baseUrl || '').replace(/\/+$/, '');
  const model = pick('VLM_MODEL', 'vlmModel') || preset?.model || '';
  const apiKey = pick('VLM_API_KEY', 'vlmApiKey');
  const imgMode = (pick('VLM_IMG_MODE', 'vlmImgMode') || 'url').toLowerCase();
  const timeoutMs = Number(pick('VLM_TIMEOUT_MS', 'vlmTimeoutMs') || 60000) || 60000;

  const missing = [];
  if (!apiKey) missing.push('VLM_API_KEY');
  if (!baseUrl) missing.push('VLM_BASE_URL');
  if (!model) missing.push('VLM_MODEL');
  if (!VLM_PROTOCOLS.includes(protocol)) missing.push('VLM_PROTOCOL（需 ' + VLM_PROTOCOLS.join(' / ') + '）');
  if (!VLM_IMG_MODES.includes(imgMode)) missing.push('VLM_IMG_MODE（需 ' + VLM_IMG_MODES.join(' / ') + '）');

  return { presetName, protocol, baseUrl, model, apiKey, imgMode, timeoutMs, missing, configured: missing.length === 0 };
}

/** 未配置时给的可操作文案（外部不能编造 key，只能告诉去哪儿配） */
export function vlmBlockerText(cfg = resolveVlmConfig()) {
  const where = process.env.AI_CONFIG_PATH
    ? process.env.AI_CONFIG_PATH
    : path.resolve('data', 'ai-config.json');
  return '外部 VLM 通道未配置完整（缺 ' + cfg.missing.join(' / ') + '）。'
    + '两种配法：① 设环境变量（VLM_API_KEY / VLM_BASE_URL / VLM_MODEL，图片传输用 VLM_IMG_MODE=url|base64）；'
    + '② 写进 ' + where + '（0o600）：vlmApiKey / vlmBaseUrl / vlmModel。'
    + '预置通道可用 VLM_PRESET 选：' + Object.keys(VLM_PRESETS).join(' / ')
    + '；自定义网关用 VLM_BASE_URL + VLM_PROTOCOL（' + VLM_PROTOCOLS.join(' / ') + '）+ VLM_MODEL';
}

/** 给接口用的状态：只说配没配、缺什么，绝不说 key 是什么 */
export function vlmStatus() {
  const cfg = resolveVlmConfig();
  return {
    configured: cfg.configured,
    protocol: cfg.protocol,
    baseUrl: cfg.baseUrl || null,
    model: cfg.model || null,
    imgMode: cfg.imgMode,
    missing: cfg.missing,
    hint: cfg.configured ? null : vlmBlockerText(cfg),
  };
}

/** 图片 → 各协议要求的内容片段 */
function imagePartFor(cfg, { url, filePath }) {
  let src = url ?? null;
  if (cfg.imgMode === 'base64') {
    if (!filePath) {
      throw new Error('VLM_IMG_MODE=base64 但调用方只给了 URL（' + (url ?? '无')
        + '）：请改传 imagePaths，或把 VLM_IMG_MODE 设为 url');
    }
    const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'jpeg';
    const mime = 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
    src = 'data:' + mime + ';base64,' + fs.readFileSync(filePath).toString('base64');
  }
  if (!src) throw new Error('没有可判定的图片（imagePaths / imageUrls 都为空）');

  if (cfg.protocol === 'anthropic') {
    if (src.startsWith('data:')) {
      const semi = src.indexOf(';');
      const comma = src.indexOf(',');
      return { type: 'image', source: { type: 'base64', media_type: src.slice(5, semi), data: src.slice(comma + 1) } };
    }
    return { type: 'image', source: { type: 'url', url: src } };
  }
  return { type: 'image_url', image_url: { url: src } };
}

/**
 * 发出判定请求，返回模型给的**原始文本**（解析交给 parseJudgementText）。
 * 任何异常都抛出，绝不回退成某个默认分。
 */
export async function callVlm(cfg, prompt, image) {
  const isAnthropic = cfg.protocol === 'anthropic';
  const endpoint = isAnthropic ? cfg.baseUrl + '/v1/messages' : cfg.baseUrl + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (isAnthropic) {
    headers['x-api-key'] = cfg.apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.Authorization = 'Bearer ' + cfg.apiKey;
  }

  const part = imagePartFor(cfg, image);
  const body = isAnthropic
    // Anthropic：图片在前、指令在后
    ? { model: cfg.model, max_tokens: 512, messages: [{ role: 'user', content: [part, { type: 'text', text: prompt }] }] }
    // OpenAI：指令在前、图片在后（与技能里的顺序一致）
    : { model: cfg.model, temperature: 0.1, messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, part] }] };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error('VLM 通道返回 HTTP ' + res.status + '：' + text.replace(/\s+/g, ' ').slice(0, 200));

  let j;
  try { j = JSON.parse(text); } catch { throw new Error('VLM 通道返回的不是 JSON：' + text.replace(/\s+/g, ' ').slice(0, 200)); }
  const out = isAnthropic
    ? (Array.isArray(j.content) ? j.content.map((c) => c?.text ?? '').join('') : '')
    : (j.choices?.[0]?.message?.content ?? '');
  if (!String(out).trim()) throw new Error('VLM 通道返回空文本（不得伪造判定分）');
  return String(out);
}

/** 归一化 provider 取值；未知取值直接抛错（不静默回落到某个通道） */
export function resolveJudgeProvider({ provider } = {}) {
  const v = String(provider ?? '').trim() || DEFAULT_JUDGE_PROVIDER;
  const hit = JUDGE_PROVIDERS.find((p) => p.value === v);
  if (!hit) {
    throw new Error(`未知的 AI 判定通道：${v}（可选 ${JUDGE_PROVIDERS.map((p) => p.value).join(' / ')}）`);
  }
  return hit.value;
}

// ── 判定文本：prompt 形状 / 解析（与契约 §2.8 的解析顺序一致）────────

/**
 * 判定用的固定文案。为什么做成函数：形状要能被逐字校对（含 `infringement_index`、
 * `0-100`、`只输出 JSON`、` ```json ` 围栏），函数本身无副作用、无参数副作用。
 */
export function buildJudgePrompt({ count = 1 } = {}) {
  const n = Math.max(1, Number(count) || 1);
  return [
    '你是跨境电商平台的商品图片侵权审核助手。',
    `请审核下面这 ${n} 张商品图片是否存在侵权风险（他人品牌/商标、受版权保护的形象、明星肖像、他人商品图等）。`,
    '给出一个 0-100 的整数判定分 infringement_index：0 = 完全正常，100 = 明确侵权，分数越高风险越大。',
    '只输出 JSON，不要输出任何解释文字。',
    '必须用 ```json 代码围栏包住，格式如下：',
    '```json',
    '{"infringement_index": 0, "reason": "一句话理由"}',
    '```',
  ].join('\n');
}

/** 先剥 ` ```json … ``` ` 围栏，再 JSON.parse（顺序与契约 §2.8 #L228-L229 一致） */
export function parseJudgementText(text) {
  const raw = String(text ?? '');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : raw).trim();
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('识别图片失败: 返回结果不是 JSON');
  }
}

/** 从判定对象里取 `infringement_index`；缺失/非数值返回 null（由调用方按失败处理） */
export function pickInfringementIndex(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const v = obj.infringement_index;
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

// ── 分档（D2：两套边界分开实现，**不得归一化**）────────────────────

/**
 * §2.8 的分档：`infringement_index` → 落盘目录名。
 * `0..50 → 正常图片`；`60<i<=70 → 疑似图片`；`0<i<=100 → 侵权图片`；其余 → 抛错。
 * （契约 §2.8 #L240-L248：其余含负数、>100 都抛「识别结果不合法」。）
 *
 * ⚠ 51–60 落侵权档：契约记载的**实测行为差异**，**原样保持**、不得归一化
 *   （见 docs/contracts/task-services.md#2.8 与 §5-C5：同族 §2.9 的边界是 `>50 && <=70`
 *   才算疑似）。不要「顺手统一」成 51..70 疑似 —— 那会直接改掉实测行为
 *   （TASK-014 的复算断言盯着这两个词）。
 */
export function classifyDirIndex(index) {
  const i = Number(index);
  if (i >= 0 && i <= 50) return '正常图片';
  if (i > 60 && i <= 70) return '疑似图片';
  if (i > 0 && i <= 100) return '侵权图片';
  throw new Error('识别图片失败: 识别结果不合法' + index);
}

/**
 * §2.9 的分档：`infringement_index` → normal / suspicious / infringement。
 * `0..50 → normal`；`50<i<=70 → suspicious`；`70<i<=100 → infringement`；其余 → 抛错。
 *
 * 与 classifyDirIndex **分开实现、不得共用同一个实现**（D2）：两者的边界实测就不一致
 * （§2.8 的 51–60 落侵权档 vs §2.9 的 51–70 落疑似档），共用一份实现等于把差异抹平。
 */
export function classifyCollectIndex(index) {
  const i = Number(index);
  if (i >= 0 && i <= 50) return 'normal';
  if (i > 50 && i <= 70) return 'suspicious';
  if (i > 70 && i <= 100) return 'infringement';
  throw new Error('识别图片失败: 识别结果不合法' + index);
}

// ── fixture：离线确定性夹具 ────────────────────────────────────────

/**
 * 稳定哈希：同一个 key 永远得到同一个 0..100 的 index（不掺时间、不掺随机 → 可复现）。
 * 取 sha1 前 4 字节再 % 101，保证落在契约的值域 [0,100] 内。
 */
export function fixtureIndexOf(key) {
  const digest = crypto.createHash('sha1').update(String(key)).digest();
  return digest.readUInt32BE(0) % 101;
}

/**
 * 仅离线自检用：让 fixture 对匹配的 key 抛一次判定错误（默认关闭，生产路径不受影响）。
 * 为什么必须有：契约 §2.8 的失败路径（失败图 copyFileSync 到「失败图片」）必须能在
 * 不联网、不接真模型的条件下被**真实触发**，否则那条路径永远无法验证。
 * matcher 传字符串 = 按 key 子串命中；传函数 = 自定义判定。
 */
let fixtureFault = null;
export function setFixtureFault(matcher = null) {
  fixtureFault = matcher;
}

function assertNoFixtureFault(key) {
  if (!fixtureFault) return;
  const hit = typeof fixtureFault === 'function' ? !!fixtureFault(key) : String(key).includes(String(fixtureFault));
  if (hit) throw new Error(`识别图片失败: fixture 注入的判定失败（离线自检用）：${key}`);
}

// ── 通道可用性（不可用 → 显式报错，绝不伪造 index）──────────────────

/**
 * 返回「为什么这个通道现在不可用」；可用时返回 null。
 * 批次预检与 judgeImages 共用同一份判断，避免两处口径漂移。
 */
export async function judgeProviderBlocker({ provider } = {}) {
  const p = resolveJudgeProvider({ provider });
  if (p === PROVIDER_FIXTURE) return null;

  if (p === PROVIDER_VLM) {
    // 只查配置，不联网、不试探（错误文案里包含「去哪儿配」，供 UI 直接展示）
    const cfg = resolveVlmConfig();
    return cfg.configured ? null : vlmBlockerText(cfg);
  }

  if (p === PROVIDER_DOUBAO_WEB) {
    // 只做只读探测：窗口开没开、登录态在不在（doubaoStatus 不开窗口、不导航）
    const st = await doubaoStatus();
    if (!st?.open) return '豆包窗口未打开：先打开豆包并登录一次（判定通道复用它的登录态；不自动开窗）';
    if (st.error) return `豆包通道探测失败：${st.error}`;
    if (!st.loggedIn) return '豆包未登录：打开豆包窗口完成一次登录后重试';
    return '已登录豆包，但工作区现有的豆包通道只实现「出图」，尚未实现「图片 → 侵权判定文本」适配器（不得伪造判定分）';
  }

  const { key, source } = resolveArkKey();
  if (!key) {
    return '未配置 Ark API Key：设环境变量 ARK_API_KEY，或在本工具里填入（存 data/ai-config.json，0o600）';
  }
  return `已配置 Ark Key（来源 ${source}），但工作区现有的 Ark 通道只实现「出图」（images/generations），尚未实现「图片 → 侵权判定文本」适配器（不得伪造判定分）`;
}

/**
 * 判定一组图片，返回 `{ provider, index, raw, source, subTaskId }`。
 *
 * 形状说明（与契约一致）：`raw` 是判定文本，`index` 是从文本里取出的 `infringement_index`
 * （就像契约里 `generateText` 拿到文本后再 JSON.parse 取字段一样）。
 * fixture → 确定性哈希；其余通道不可用即抛 `AI 判定通道不可用：<原因>`。
 */
export async function judgeImages({ provider, imagePaths = [], imageUrls = [], subTaskId = null } = {}) {
  const p = resolveJudgeProvider({ provider });

  if (p === PROVIDER_VLM) {
    const cfg = resolveVlmConfig();
    if (!cfg.configured) throw new Error('AI 判定通道不可用：' + vlmBlockerText(cfg));

    const source = String(imagePaths?.[0] ?? imageUrls?.[0] ?? '');
    if (!source) throw new Error('识别图片失败: 没有可判定的图片（imagePaths / imageUrls 都为空）');

    const raw = await callVlm(cfg, buildJudgePrompt({ count: 1 }), {
      filePath: imagePaths?.[0] ?? null,
      url: imageUrls?.[0] ?? null,
    });
    // 解析走契约同一套；取不到分就明确失败，**绝不**回退成某个默认分
    const picked = pickInfringementIndex(parseJudgementText(raw));
    if (picked === null) {
      throw new Error('识别图片失败: 返回里没有有效的 infringement_index：' + raw.replace(/\s+/g, ' ').slice(0, 200));
    }
    return { provider: PROVIDER_VLM, index: picked, raw, source, subTaskId };
  }

  if (p !== PROVIDER_FIXTURE) {
    const reason = await judgeProviderBlocker({ provider: p });
    if (reason) throw new Error('AI 判定通道不可用：' + reason);
    // 走到这里说明通道探测通过、但本模块没有它的「图片 → 判定文本」适配器；
    // 按硬约束**绝不**返回编造的 index。
    throw new Error(`AI 判定通道不可用：${p} 未返回判定文本（不得伪造 index）`);
  }

  const source = String(imagePaths?.[0] ?? imageUrls?.[0] ?? '');
  if (!source) throw new Error('识别图片失败: 没有可判定的图片（imagePaths / imageUrls 都为空）');

  assertNoFixtureFault(source);
  const index = fixtureIndexOf(source);
  const raw = JSON.stringify({ infringement_index: index, provider: PROVIDER_FIXTURE });
  const picked = pickInfringementIndex(parseJudgementText(raw));
  if (picked !== index) throw new Error('识别图片失败: fixture 判定分自洽性校验未通过');

  return { provider: PROVIDER_FIXTURE, index: picked, raw, source, subTaskId };
}
