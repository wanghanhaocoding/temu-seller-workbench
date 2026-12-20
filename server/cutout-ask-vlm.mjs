/**
 * 自动抠图 · 反推提示词的「外部 VLM API」通道
 *
 * 背景：反推（看商品原图写提示词）原来只有一条路——本机已登录的 Codex CLI 订阅
 * （见 server/pod-image/prompt.mjs 的 askCodex）。本模块加第二条路：直接调一个
 * OpenAI 兼容协议的视觉模型 API（地址/Key/模型/推理强度都可配），不依赖本机装没装
 * Codex、也不占它的订阅额度。两条路通过 server/cutout-task.mjs 的 `askers` 注册表
 * 切换（`asker: 'codex' | 'vlm'`），互不影响、互为备选。
 *
 * 配置存放：沿用 server/pod-image/config.mjs 的 data/ai-config.json（0o600，同一份
 * 「AI 密钥」文件；Ark Key、ai-judge 的 VLM 判定 Key 也存在这里，字段名各不相同、
 * 互不冲突）。字段：
 *   cutoutAskChannel         —— 'codex'（默认）| 'vlm'
 *   cutoutAskBaseUrl         —— 反推 API 地址（OpenAI 兼容：POST {baseUrl}/chat/completions）
 *   cutoutAskModel           —— 反推用的模型名
 *   cutoutAskReasoningEffort —— 推理强度：'low' | 'medium'（默认）| 'high'
 *   cutoutAskApiKey          —— 反推 API Key（绝不回显明文，只回「配没配」）
 * 优先级同 resolveArkKey：环境变量 > 配置文件 > 默认值
 * （CUTOUT_ASK_CHANNEL / CUTOUT_ASK_BASE_URL / CUTOUT_ASK_MODEL /
 *   CUTOUT_ASK_REASONING_EFFORT / CUTOUT_ASK_API_KEY）。
 */

import fs from 'node:fs';
import path from 'node:path';

import { readConfigFile, AI_CONFIG_FILE, ensureAiConfigFile } from './pod-image/config.mjs';
import { isUpstreamTransient, UPSTREAM_TRANSIENT } from './pod-image/prompt.mjs';

/** 可选反推通道（顺序即前端 select 的展示顺序） */
export const CUTOUT_ASK_CHANNELS = Object.freeze([
  { value: 'codex', label: 'Codex CLI（本机订阅，默认，看图写反推）' },
  { value: 'vlm', label: '外部 VLM API（OpenAI 兼容协议，需配置地址 / Key / 模型 / 推理强度）' },
]);
export const DEFAULT_CUTOUT_ASK_CHANNEL = 'codex';

/** 推理强度档位：对应主流 OpenAI 兼容协议的 reasoning_effort 取值 */
export const REASONING_EFFORTS = Object.freeze(['low', 'medium', 'high']);
export const DEFAULT_REASONING_EFFORT = 'medium';

const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bmp': 'image/bmp',
};

function channelOf(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  return CUTOUT_ASK_CHANNELS.some((c) => c.value === v) ? v : DEFAULT_CUTOUT_ASK_CHANNEL;
}

function effortOf(raw, fallback = DEFAULT_REASONING_EFFORT) {
  const v = String(raw ?? '').trim().toLowerCase();
  return REASONING_EFFORTS.includes(v) ? v : fallback;
}

/**
 * 解析「反推」整条配置：通道 + 外部 VLM 的地址 / Key / 模型 / 推理强度。
 * 任何异常都不抛——文件缺失/损坏一律回默认值，由 missing 列出还缺什么。
 */
export function resolveCutoutAskConfig() {
  let cfg = {};
  try { cfg = readConfigFile(); } catch { cfg = {}; }
  const envOf = (k) => String(process.env[k] ?? '').trim();
  const fileOf = (k) => String(cfg?.[k] ?? '').trim();
  const pick = (ek, fk) => envOf(ek) || fileOf(fk);

  const channel = channelOf(pick('CUTOUT_ASK_CHANNEL', 'cutoutAskChannel'));
  const baseUrl = pick('CUTOUT_ASK_BASE_URL', 'cutoutAskBaseUrl').replace(/\/+$/, '');
  const model = pick('CUTOUT_ASK_MODEL', 'cutoutAskModel');
  const apiKeyEnv = envOf('CUTOUT_ASK_API_KEY');
  const apiKeyFile = fileOf('cutoutAskApiKey');
  const apiKey = apiKeyEnv || apiKeyFile || null;
  const keySource = apiKeyEnv ? 'env' : (apiKeyFile ? 'file' : null);
  const reasoningEffort = effortOf(pick('CUTOUT_ASK_REASONING_EFFORT', 'cutoutAskReasoningEffort'));
  const timeoutMs = Number(pick('CUTOUT_ASK_TIMEOUT_MS', 'cutoutAskTimeoutMs')) || 120000;

  // 只有真选了 vlm 通道才要求配齐；留在 codex 通道时不逼着人填一堆用不上的字段
  const missing = [];
  if (channel === 'vlm') {
    if (!baseUrl) missing.push('反推 API 地址');
    if (!apiKey) missing.push('反推 API Key');
    if (!model) missing.push('反推模型');
  }
  return {
    channel, baseUrl, model, apiKey, keySource, reasoningEffort, timeoutMs, missing, configured: missing.length === 0,
  };
}

/** 给接口用的状态：只说配没配、缺什么、从哪来，绝不回显 key 明文 */
export function cutoutAskConfigStatus() {
  const c = resolveCutoutAskConfig();
  return {
    channel: c.channel,
    baseUrl: c.baseUrl || '',
    model: c.model || '',
    reasoningEffort: c.reasoningEffort,
    keyConfigured: !!c.apiKey,
    keySource: c.keySource,
    missing: c.missing,
    hint: c.channel === 'vlm' && c.missing.length
      ? `外部 VLM 反推通道未配置完整（缺 ${c.missing.join(' / ')}）：在「反推配置」里填，或设环境变量 CUTOUT_ASK_BASE_URL / CUTOUT_ASK_API_KEY / CUTOUT_ASK_MODEL`
      : null,
  };
}

/**
 * 局部更新反推配置（只改传进来的字段）。apiKey 传空字符串 = 清空，不传 = 不动。
 * 与 saveArkKey 同一份文件、同一个 0o600 权限。
 */
export function saveCutoutAskConfig(patch = {}) {
  ensureAiConfigFile();
  let cfg = {};
  try { cfg = readConfigFile(); } catch { cfg = {}; }
  const p = patch && typeof patch === 'object' ? patch : {};

  if (p.channel !== undefined) cfg.cutoutAskChannel = channelOf(p.channel);
  if (p.baseUrl !== undefined) {
    const v = String(p.baseUrl ?? '').trim();
    if (v) cfg.cutoutAskBaseUrl = v; else delete cfg.cutoutAskBaseUrl;
  }
  if (p.model !== undefined) {
    const v = String(p.model ?? '').trim();
    if (v) cfg.cutoutAskModel = v; else delete cfg.cutoutAskModel;
  }
  if (p.reasoningEffort !== undefined) {
    cfg.cutoutAskReasoningEffort = effortOf(p.reasoningEffort, cfg.cutoutAskReasoningEffort ?? DEFAULT_REASONING_EFFORT);
  }
  if (p.apiKey !== undefined) {
    const v = String(p.apiKey ?? '').trim();
    if (v) cfg.cutoutAskApiKey = v; else delete cfg.cutoutAskApiKey;
  }

  const tmp = `${AI_CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, AI_CONFIG_FILE);
  return cutoutAskConfigStatus();
}

/** 本地图片 → base64 data URI（格式不认得时按 jpeg 兜底，不因扩展名生僻直接报错） */
function toDataUri(filePath) {
  const abs = path.resolve(filePath);
  const mime = MIME[path.extname(abs).toLowerCase()] || 'image/jpeg';
  return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
}

/** 可被 shouldAbort 提前打断的等待（停止任务时不必干等下一次重试），同 askCodex 的实现 */
async function waitOrAbort(ms, shouldAbort) {
  let left = Math.max(0, Number(ms) || 0);
  while (left > 0) {
    if (shouldAbort?.()) return false;
    await new Promise((r) => setTimeout(r, Math.min(500, left)));
    left -= 500;
  }
  return !shouldAbort?.();
}

/** 单次调用（不含重试）。OpenAI 兼容：POST {baseUrl}/chat/completions */
async function callOnce({ cfg, imgs, askText, timeoutMs }) {
  const endpoint = `${cfg.baseUrl}/chat/completions`;
  const content = [
    { type: 'text', text: askText },
    ...imgs.map((p) => ({ type: 'image_url', image_url: { url: toDataUri(p) } })),
  ];
  const body = { model: cfg.model, temperature: 0.3, messages: [{ role: 'user', content }] };
  // 推理强度：主流 OpenAI 兼容协议认 reasoning_effort；模型不认这个字段的网关通常直接忽略，
  // 不会报错——所以统一带上，不按模型名做白名单（白名单会漏新模型）。
  if (cfg.reasoningEffort) body.reasoning_effort = cfg.reasoningEffort;

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const err = new Error(`连接反推 API 失败：${e.name === 'TimeoutError' ? `超时（${Math.round(timeoutMs / 1000)}s）` : e.message}`);
    if (isUpstreamTransient(e.message)) err.code = UPSTREAM_TRANSIENT;
    throw err;
  }

  const text = await res.text();
  if (!res.ok) {
    const why = text.replace(/\s+/g, ' ').slice(0, 300);
    const err = new Error(`反推 API 返回 HTTP ${res.status}：${why}`);
    if (res.status === 429 || res.status >= 500 || isUpstreamTransient(why)) err.code = UPSTREAM_TRANSIENT;
    throw err;
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`反推 API 返回的不是 JSON：${text.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  const out = json.choices?.[0]?.message?.content ?? '';
  const clean = String(out).replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('反推 API 返回空描述');
  return clean;
}

/**
 * 外部 VLM 反推通道：图 + 指令 → 一段描述文本。
 *
 * 与 askCodex 同形状（imagePath/imagePaths/ask/shouldAbort → Promise<string>），
 * 这样 server/cutout-task.mjs 的 `askers` 注册表可以互换调用，不用分叉上层逻辑。
 * 未配置完整直接报错（不得静默退回 Codex——那会让人以为用的是 VLM，实际在用 Codex 的配额）；
 * 上游瞬时错误（429/5xx/限流）按 UPSTREAM_TRANSIENT 自动重试，退避口径同 askCodex。
 */
export async function askVlm({
  imagePath, imagePaths, ask, timeoutMs, retry = null, shouldAbort = null,
} = {}) {
  const cfg = resolveCutoutAskConfig();
  if (!cfg.configured) {
    throw new Error(`外部 VLM 反推通道未配置完整（缺 ${cfg.missing.join(' / ')}）：在「反推配置」里填`);
  }
  const rawImgs = Array.isArray(imagePaths) && imagePaths.length ? imagePaths : [imagePath];
  const imgs = rawImgs.filter(Boolean).map((p) => path.resolve(p));
  if (!imgs.length) throw new Error('askVlm：至少需要一张参考图');
  const askText = imgs.length > 1
    ? `${ask}\n\n（本次提供 ${imgs.length} 张参考图，它们是**同一个商品**的不同角度或局部细节：请综合全部图片判断商品的完整形态、结构与被遮挡的部分，不要把它们当作多个商品分别描述。）`
    : ask;

  const { maxRetry = 3, delays = [5000, 15000, 30000] } = retry ?? {};
  const attempts = 1 + Math.max(0, Number(maxRetry) || 0);
  const tmo = Number(timeoutMs) || cfg.timeoutMs;
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await callOnce({ cfg, imgs, askText, timeoutMs: tmo });
    } catch (e) {
      lastErr = e;
      if (e?.code !== UPSTREAM_TRANSIENT || attempt >= attempts) break;
      const wait = delays[Math.min(attempt - 1, delays.length - 1)];
      console.warn(`[cutout-ask-vlm] 上游瞬时不可用，${Math.round(wait / 1000)}s 后重试（第 ${attempt}/${attempts - 1} 次）：${String(e.message).slice(-140)}`);
      if (!(await waitOrAbort(wait, shouldAbort))) break;
    }
  }
  throw lastErr;
}
