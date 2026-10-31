/**
 * POD 出图 · 配置解析
 *
 * 两类配置分开放，理由不同：
 *   · **密钥**（火山方舟 Ark API Key）→ data/ai-config.json（0o600）或环境变量 ARK_API_KEY。
 *     绝不进 SQLite、绝不进任务日志、绝不回显明文（接口只回传「是否已配置」）。
 *   · **出图参数**（输入/输出目录、模型、尺寸、提示词骨架）→ 走既有的任务配置
 *     task_config.options，也就是页面上那个「保存配置」，按店铺隔离、改完即存。
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * AI 密钥文件。`AI_CONFIG_PATH` 可覆盖路径 —— 与 `TEMU_DB_PATH` 同一个理由：
 * 验证脚本必须能把密钥写到临时文件去，否则它一跑就把使用者真实的密钥配置改掉。
 */
export const AI_CONFIG_FILE = process.env.AI_CONFIG_PATH
  ? path.resolve(process.env.AI_CONFIG_PATH)
  : path.join(process.cwd(), 'data', 'ai-config.json');

/** 火山方舟图片生成端点（官方文档：region cn-beijing） */
export const ARK_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3/images/generations';

/**
 * 模型 id → 计费。数值来自官方价格表（D:/Temp/ark-price.md 快照）。
 *   · flash 输出价是**不分像素档位的单一价**（0.12 元/张）
 *   · pro 单图生成按**输出图总像素**分档：≤261万 0.30、>261万 0.60
 *   · 输入图首张免费，第 2 张起 0.02 元/张（本任务每项只传 1 张，故按 0 计）
 * 注：价格表对 flash 是否也按像素分档没有明说；这里取「单一价」，若账单有差异以账单为准。
 */
export const MODELS = [
  { id: 'doubao-seedream-5-0-260128', label: 'Seedream 5.0 Flash（网页版同款，0.12 元/张）', pricing: { flat: 0.12 } },
  { id: 'doubao-seedream-5-0-pro-260628', label: 'Seedream 5.0 Pro（更贵，≤261万像素 0.30 / >261万 0.60）', pricing: { t1: 0.3, t2: 0.6, thresholdPx: 2_610_000 } },
];
export const DEFAULT_MODEL = MODELS[0].id;

/** 图片生成场景可选的分辨率档位（5.0 pro/flash 无 4K） */
export const SIZES = ['1K', '1.5K', '2K'];
export const DEFAULT_SIZE = '2K';

/** 输入图片：官方限制 ≤30MB、png/jpeg、单张 512²~6000² */
export const MAX_INPUT_BYTES = 30 * 1024 * 1024;
export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];

export const DEFAULT_INPUT_DIR = 'data/pod/in';
export const DEFAULT_OUT_DIR = 'data/pod/out';
/** 手工出图工作台用：收件箱（把豆包下载好的图丢这里）与提示词缓存 */
export const DEFAULT_RECEIVED_DIR = 'data/pod/received';
export const DEFAULT_PROMPT_DIR = 'data/pod/prompts';

/** 出图通道：doubao-web（豆包网页版，免费，默认）| ark（火山方舟 API，按张付费） */
export const PROVIDERS = [
  { value: 'doubao-web', label: '豆包网页版（免费，需要先登录一次）' },
  { value: 'ark', label: '火山方舟 API（按张付费，需要 Ark Key）' },
];

// ── 密钥（只这两条来源，优先级：环境变量 > 配置文件）─────
/**
 * 首次加载就把配置文件建出来（0o600）。
 * 好处：「密钥存在哪」是可指认的（文档、前端提示、排查都指这一个路径），
 * 且保存密钥时不需要再判目录。跟 product-db.mjs 加载时建 data/ 是同一个路子。
 */
export function ensureAiConfigFile() {
  if (fs.existsSync(AI_CONFIG_FILE)) return false;
  fs.mkdirSync(path.dirname(AI_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(AI_CONFIG_FILE, '{}\n', { mode: 0o600 });
  return true;
}

export function readConfigFile() {
  ensureAiConfigFile();
  try {
    return JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/** 取 Ark Key；返回 { key, source }，没有则 key=null */
export function resolveArkKey() {
  const env = (process.env.ARK_API_KEY ?? '').trim();
  if (env) return { key: env, source: 'env' };
  const file = String(readConfigFile().arkApiKey ?? '').trim();
  if (file) return { key: file, source: 'file' };
  return { key: null, source: null };
}

/** 给接口用的状态：只说有没有、从哪来，绝不说是什么 */
export function arkKeyStatus() {
  const { key, source } = resolveArkKey();
  return { configured: !!key, source, hint: key ? null : '未配置：设环境变量 ARK_API_KEY，或在本页填入（存 data/ai-config.json，0o600）' };
}

/** 写/清空 Ark Key（空串 = 清掉）。返回写入后的状态 */
export function saveArkKey(arkApiKey) {
  const cfg = readConfigFile();
  const v = String(arkApiKey ?? '').trim();
  if (v) cfg.arkApiKey = v;
  else delete cfg.arkApiKey;
  fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return arkKeyStatus();
}

// ── 出图参数（来自任务配置 options）────────────────────
export function resolveOptions(options = {}) {
  const o = options ?? {};
  const model = MODELS.some((m) => m.id === o.model) ? o.model : DEFAULT_MODEL;
  return {
    provider: PROVIDERS.some((p) => p.value === o.provider) ? o.provider : 'doubao-web',
    inputDir: String(o.inputDir ?? DEFAULT_INPUT_DIR),
    outDir: String(o.outDir ?? DEFAULT_OUT_DIR),
    receivedDir: String(o.receivedDir ?? DEFAULT_RECEIVED_DIR),
    promptDir: String(o.promptDir ?? DEFAULT_PROMPT_DIR),
    model,
    size: SIZES.includes(o.size) ? o.size : DEFAULT_SIZE,
    outputFormat: o.outputFormat === 'jpeg' ? 'jpeg' : 'png',
    promptMode: o.promptMode === 'template' ? 'template' : 'codex',
    subject: String(o.subject ?? '商品').trim() || '商品',
    ratio: String(o.ratio ?? '3:2').trim() || '3:2',
    promptTemplate: typeof o.promptTemplate === 'string' && o.promptTemplate.trim() ? o.promptTemplate : null,
    maxCandidates: Math.max(1, Math.min(500, Number(o.maxCandidates) || 100)),
    // 出图张数（一次请求出多张候选）；1 = 只出一张
    count: Math.max(1, Math.min(4, Number(o.count) || 1)),
  };
}

/** 计费：按模型价目表 + 实际输出像素算一张图多少钱 */
export function priceOf(modelId, sizeStr) {
  const m = MODELS.find((x) => x.id === modelId);
  if (!m?.pricing) return null;
  if (m.pricing.flat != null) return m.pricing.flat;
  const [w, h] = String(sizeStr ?? '').split('x').map(Number);
  const px = Number.isFinite(w) && Number.isFinite(h) ? w * h : 0;
  return px > (m.pricing.thresholdPx ?? Infinity) ? m.pricing.t2 : m.pricing.t1;
}

/** 解析输入目录里的图片文件（只读，不递归） */
export function listImagesInDir(dir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return { dir: abs, exists: false, files: [] };
  const files = fs.readdirSync(abs)
    .filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))
    .sort();
  return { dir: abs, exists: true, files };
}
