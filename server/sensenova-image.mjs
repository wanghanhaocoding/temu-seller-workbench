/**
 * 日日新（SenseNova）生图 · 服务端实现
 *
 * 这里是**唯一的 HTTP 契约来源**：根目录的命令行程序（sensenova-image.mjs）与
 * 页面用的 /api/sensenova/* 都走这一份，避免请求体、响应解析、坑位处理各写一遍。
 *
 * 接口（官方文档 https://platform.sensenova.cn/docs 与商汤 U1.5 Lite 接入公告）：
 *   POST {base}/images/generations   文生图
 *   POST {base}/images/edits         参考图编辑（图生图）
 *   Authorization: Bearer $SENSENOVA_API_KEY
 *
 * 四个必须显式处理的点（不查文档就会踩）：
 *   · `response_format:"url"` 的链接 **24 小时失效** → 拿到就当场下载落盘
 *   · `watermark` 官方示例是 true → 印刷/Temu 场景禁水印，默认 false
 *   · `size` 有硬约束：32 的倍数、512–4096、比例不超过 3:1 → 本地先校验
 *   · 参考图走 `images:[{image_url}]`，本地文件要转 data URI（官方不接受裸 base64）
 *
 * 两个与 Web 有关的决定：
 *
 * 1. **密钥落在 data/ai-config.json 的 `sensenovaApiKey`**，与 Ark Key 共用同一个
 *    0o600 文件（那里本来就是「AI 密钥」的地方，见 pod-image/config.mjs 顶部）。
 *    优先级 env(SENSENOVA_API_KEY) > 文件。状态接口只回「有没有、从哪来」，不回明文。
 *
 * 2. **用文件系统当状态，不建表**：产物 data/sensenova/out，参考图 data/sensenova/refs。
 *    与 pod-workbench.mjs 同一路子 —— 刷新即真相、能手工干预、改动可回滚。
 *
 * 上游错误到本服务的状态码映射（刻意不是原样透传 401）：
 *   上游 4xx（密钥/参数/端点）→ 400；上游 429 → 429；上游 5xx 与网络失败 → 502。
 *   不能把上游 401 原样抛给前端 —— src/api/http.js 见到 401 会清掉本地 API 令牌去重握手，
 *   那是「本机后端没授权」的语义，跟「日日新密钥不对」完全是两件事。
 */

import fs from 'node:fs';
import path from 'node:path';

import { AI_CONFIG_FILE, ensureAiConfigFile, readConfigFile } from './pod-image/config.mjs';

// Base URL 可被环境变量覆盖：既方便指到别的 region，也让「服务端到上游」这段能在测试里指向本地假上游
export const SENSENOVA_BASE = (process.env.SENSENOVA_BASE_URL ?? '').trim().replace(/\/+$/, '') || 'https://token.sensenova.cn/v1';
export const SENSENOVA_MODEL = 'sensenova-u1.5-lite';

/** 页面下拉用的常用档位。服务端同时接受 `宽x高`（32 的倍数、512–4096、≤3:1） */
export const SIZE_PRESETS = [
  { value: '2K', label: '2K（推荐，约 2048 边长）' },
  { value: '4K', label: '4K（最高 4096）' },
  { value: '2048x2048', label: '2048x2048（1:1 方图）' },
  { value: '2496x1664', label: '2496x1664（3:2 横图，POD 常用）' },
  { value: '1664x2496', label: '1664x2496（2:3 竖图）' },
  { value: '2752x1536', label: '2752x1536（16:9 横图）' },
  { value: '1536x2752', label: '1536x2752（9:16 竖图）' },
];

export const MAX_N = 4;
export const MAX_REFS = 4;
/** 单张参考图上限：与 Ark 通道的 30MB 同口径，避免一次把几百 MB 塞进内存 */
export const MAX_REF_BYTES = 30 * 1024 * 1024;

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif',
};
const IMAGE_EXTS = Object.keys(MIME);

/**
 * 带 HTTP 状态码的业务错误。
 * api-server 的兜底处理器会把普通 Error 的 500 掩码成「内部错误」，
 * 所以凡是要让使用者看懂的错误，都必须带真实状态码。
 */
export class SensenovaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SensenovaError';
    this.status = status;
  }
}

// ── 目录与文件名 ────────────────────────────────────────
export function outDir() {
  return path.resolve(process.env.SENSENOVA_OUT_DIR ?? path.join('data', 'sensenova', 'out'));
}

export function refsDir() {
  return path.resolve(process.env.SENSENOVA_REF_DIR ?? path.join('data', 'sensenova', 'refs'));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 只允许「一个文件名」：参考图名可能来自上传/查询串，`../evil.png` 必须挡掉 */
export function safeName(name) {
  const s = String(name ?? '').trim();
  if (!s || s !== path.basename(s) || s.includes('..') || /[\\/]/.test(s)) {
    throw new SensenovaError(`非法文件名：${name}`, 400);
  }
  return s;
}

function resolveIn(dir, name) {
  const abs = path.resolve(dir, safeName(name));
  if (path.dirname(abs) !== path.resolve(dir)) throw new SensenovaError(`路径越界：${name}`, 400);
  return abs;
}

// ── 密钥 ────────────────────────────────────────────────
/** 取密钥；返回 { key, source }，没有则 key=null。优先级：环境变量 > 配置文件 */
export function resolveSensenovaKey() {
  const env = (process.env.SENSENOVA_API_KEY ?? '').trim();
  if (env) return { key: env, source: 'env' };
  const file = String(readConfigFile().sensenovaApiKey ?? '').trim();
  if (file) return { key: file, source: 'file' };
  return { key: null, source: null };
}

/** 给接口用的状态：只说有没有、从哪来，绝不说是什么 */
export function sensenovaKeyStatus() {
  const { key, source } = resolveSensenovaKey();
  return {
    configured: !!key,
    source,
    model: SENSENOVA_MODEL,
    base: SENSENOVA_BASE,
    hint: key ? null : `未配置：设环境变量 SENSENOVA_API_KEY，或在本页填入（存 ${path.relative(process.cwd(), AI_CONFIG_FILE).replace(/\\/g, '/')}，0o600）`,
  };
}

/** 写/清空密钥（空串 = 清掉）。只动 sensenovaApiKey，不碰 arkApiKey */
export function saveSensenovaKey(value) {
  ensureAiConfigFile();
  const cfg = readConfigFile();
  const v = String(value ?? '').trim();
  if (v) cfg.sensenovaApiKey = v;
  else delete cfg.sensenovaApiKey;
  fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return sensenovaKeyStatus();
}

// ── 纯逻辑 ──────────────────────────────────────────────
/** Base URL → 端点。裸根地址补 /v1，已带版本段就直接追加。 */
export function endpointOf(base, kind) {
  let b = String(base ?? '').trim().replace(/\/+$/, '');
  if (!b) throw new SensenovaError('Base URL 为空', 400);
  if (/\/images\/(generations|edits)$/.test(b)) return b.replace(/\/(generations|edits)$/, `/${kind}`);
  if (!/\/v\d+[a-z]*$/i.test(b)) b += '/v1';
  return `${b}/images/${kind}`;
}

/**
 * 本地校验尺寸。官方约束：32 的倍数、512–4096、最大比例 3:1。
 * @returns {{ok:true,value:string}|{ok:false,msg:string}}
 */
export function validateSize(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, msg: '尺寸为空' };
  if (/^(2k|4k)$/i.test(s)) return { ok: true, value: s.toUpperCase() };
  if (s.toLowerCase() === 'auto') return { ok: true, value: 'auto' };

  const m = /^(\d{3,4})\s*[x×*]\s*(\d{3,4})$/i.exec(s);
  if (!m) return { ok: false, msg: `尺寸格式不对：${s}（支持 2K / 4K / auto / 宽x高，如 2048x2048）` };
  const w = Number(m[1]);
  const h = Number(m[2]);
  for (const [label, v] of [['宽', w], ['高', h]]) {
    if (v < 512 || v > 4096) return { ok: false, msg: `${label} ${v} 超出 512–4096 范围` };
    if (v % 32 !== 0) return { ok: false, msg: `${label} ${v} 不是 32 的倍数` };
  }
  const ratio = Math.max(w, h) / Math.min(w, h);
  if (ratio > 3.0001) return { ok: false, msg: `宽高比 ${ratio.toFixed(2)}:1 超过 3:1 上限` };
  return { ok: true, value: `${w}x${h}` };
}

/** 文件名主干：尽量从提示词里取语义片段，取不到就用 sensenova */
export function slugify(prompt, max = 24) {
  const ascii = String(prompt ?? '')
    .replace(/[^\x20-\x7e]+/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return ascii || 'sensenova';
}

export function timestamp(d = new Date()) {
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * HTTP 状态码 → 可执行的下一步。
 * 实测（无密钥打真实端点）：网关**先鉴权再校验路径**，错路径也回 401，
 * 且信封是 {"error":{"code":16,"message":"Forbidden"}} —— 光把「16 Forbidden」
 * 丢给使用者等于什么都没说，所以这里按状态码补一句能直接照做的话。
 */
export function hintFor(status) {
  if (status === 401) return '密钥无效或未授权：核对密钥是否是控制台里那个 sk- 开头的';
  if (status === 403) return '账号无权调用该模型：确认已开通 sensenova-u1.5-lite';
  if (status === 404) return `端点不存在：核对 Base URL（默认 ${SENSENOVA_BASE}）`;
  if (status === 429) return '限流或免费配额用尽（公测额度：每 5 小时 1500 次）';
  if (status >= 500) return '日日新服务端错误：稍后重试';
  return null;
}

/** 上游状态码 → 本服务状态码。401 不原样透传，理由见文件头 */
function mapUpstreamStatus(status) {
  if (status === 429) return 429;
  if (status >= 400 && status < 500) return 400;
  return 502;
}

// ── 参考图 ──────────────────────────────────────────────
/** 存一张参考图（原始字节）。同名覆盖，返回落盘文件名 */
export function saveRef(name, buffer) {
  const safe = safeName(name);
  const ext = path.extname(safe).toLowerCase();
  if (!MIME[ext]) throw new SensenovaError(`参考图格式不支持：${ext || '(无扩展名)'}（支持 ${IMAGE_EXTS.join('/')}）`, 400);
  if (!buffer?.length) throw new SensenovaError('参考图内容为空', 400);
  if (buffer.length > MAX_REF_BYTES) {
    throw new SensenovaError(`参考图 ${(buffer.length / 1048576).toFixed(1)}MB 超过 ${MAX_REF_BYTES / 1048576}MB 上限`, 413);
  }
  fs.writeFileSync(path.join(ensureDir(refsDir()), safe), buffer);
  return { name: safe, bytes: buffer.length };
}

export function listRefs() {
  const dir = refsDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, bytes: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

export function readRef(name) {
  return readImageIn(refsDir(), name);
}

export function removeRef(name) {
  const abs = resolveIn(refsDir(), name);
  if (!fs.existsSync(abs)) throw new SensenovaError(`参考图不存在：${name}`, 404);
  fs.rmSync(abs);
  return { name: safeName(name), removed: true };
}

// ── 产物图库 ────────────────────────────────────────────
function readImageIn(dir, name) {
  const abs = resolveIn(dir, name);
  const mime = MIME[path.extname(abs).toLowerCase()];
  if (!mime) throw new SensenovaError(`不是支持的图片格式：${name}`, 400);
  if (!fs.existsSync(abs)) throw new SensenovaError(`文件不存在：${name}`, 404);
  const content = fs.readFileSync(abs);
  return { content, mime, bytes: content.length, name: safeName(name) };
}

export function readGalleryImage(name) {
  return readImageIn(outDir(), name);
}

/** 每张产物旁边留一份同名 .json：无种子模型要复现只能靠「提示词+参数」留档 */
function metaPath(out, basename) {
  return path.join(out, `${basename}.json`);
}

function readMeta(out, basename) {
  try {
    return JSON.parse(fs.readFileSync(metaPath(out, basename), 'utf8'));
  } catch {
    return null;
  }
}

/** 图库：最新在前。limit 只截返回条数，不影响磁盘上的文件 */
export function listGallery(limit = 60) {
  const out = outDir();
  if (!fs.existsSync(out)) return { dir: out, files: [] };
  const files = fs.readdirSync(out)
    .filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))
    .map((f) => {
      const abs = path.join(out, f);
      const st = fs.statSync(abs);
      const base = path.basename(f, path.extname(f));
      const meta = readMeta(out, base);
      return {
        name: f,
        bytes: st.size,
        mtime: st.mtimeMs,
        prompt: meta?.prompt ?? null,
        size: meta?.size ?? null,
        refs: meta?.refs ?? [],
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return { dir: out, files: files.slice(0, Math.max(0, limit)) };
}

// ── 出图 ────────────────────────────────────────────────
/** 参考图标识 → 官方要的 image_url（公网 URL 透传，本地文件名转 data URI） */
function refToImageUrl(ref) {
  const s = String(ref ?? '').trim();
  if (!s) throw new SensenovaError('参考图项为空', 400);
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s)) return s;
  const abs = resolveIn(refsDir(), s);
  const mime = MIME[path.extname(abs).toLowerCase()];
  if (!mime) throw new SensenovaError(`参考图格式不支持：${path.extname(abs)}`, 400);
  if (!fs.existsSync(abs)) throw new SensenovaError(`参考图不存在：${s}`, 404);
  return `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
}

/** 组装请求体。导出是为了让命令行的 --dry-run 展示的就是真正会发出去的那一份 */
export function buildBody(o, refs) {
  const body = {
    model: o.model,
    prompt: o.prompt,
    n: o.n,
    size: o.size,
    watermark: o.watermark,
    prompt_extend: o.promptExtend,
    response_format: o.b64 ? 'b64_json' : 'url',
  };
  if (refs.length) body.images = refs.map((image_url) => ({ image_url }));
  else body.output_format = o.outputFormat;
  return body;
}

async function requestUpstream(url, key, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const why = e.name === 'TimeoutError' ? `超时（${Math.round(timeoutMs / 1000)}s）` : e.message;
    throw new SensenovaError(`连接 ${new URL(url).host} 失败：${why}`, 502);
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SensenovaError(`日日新返回非 JSON（HTTP ${res.status}）：${text.replace(/\s+/g, ' ').slice(0, 200)}`, 502);
  }
  if (!res.ok || json.error) {
    const err = json.error ?? json;
    const code = err.code ? `${err.code} ` : '';
    const msg = String(err.message ?? err.msg ?? text).replace(/\s+/g, ' ').slice(0, 300);
    const hint = hintFor(res.status);
    throw new SensenovaError(
      `日日新出图失败（HTTP ${res.status}）${code}${msg}${hint ? `\n  → ${hint}` : ''}`,
      mapUpstreamStatus(res.status),
    );
  }
  return json;
}

async function downloadTo(url, dst, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new SensenovaError(`下载结果图失败（HTTP ${res.status}）`, 502);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dst, buf);
  return buf.length;
}

/**
 * 出图并当场落盘。
 * @param {object} o
 * @param {string} o.outDir   输出目录（默认 data/sensenova/out）
 * @param {string} o.basename 文件名主干（不含扩展名）；不给就按提示词+时间生成
 * @param {string} [o.outFile] 指定完整文件路径（此时只能出一张）
 * @param {string[]} [o.refs]  参考图标识：refs 目录下的文件名 / 公网 URL / data URI
 * @returns {Promise<{files:Array<{file:string,name:string,bytes:number,size:string|null}>, ms:number, mode:string}>}
 */
export async function generateImages({
  prompt, size = '2K', n = 1, watermark = false, promptExtend = true, outputFormat = 'png',
  refs = [], outDir: outDirArg, outFile = null, basename = null, model = SENSENOVA_MODEL,
  b64 = false, timeoutMs = 300_000, base = SENSENOVA_BASE,
} = {}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new SensenovaError('提示词不能为空', 400);

  const { key } = resolveSensenovaKey();
  if (!key) throw new SensenovaError(sensenovaKeyStatus().hint, 400);

  const counted = Math.trunc(Number(n));
  if (!Number.isInteger(counted) || counted < 1 || counted > MAX_N) {
    throw new SensenovaError(`张数必须是 1–${MAX_N} 的整数，收到 ${n}`, 400);
  }
  const refList = Array.isArray(refs) ? refs.filter((r) => String(r ?? '').trim()) : [];
  if (refList.length > MAX_REFS) throw new SensenovaError(`参考图最多 ${MAX_REFS} 张，收到 ${refList.length} 张`, 400);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new SensenovaError('超时必须是正数毫秒', 400);

  const checked = validateSize(size);
  if (!checked.ok) throw new SensenovaError(checked.msg, 400);

  const isEdit = refList.length > 0;
  const url = endpointOf(base, isEdit ? 'edits' : 'generations');
  const imageUrls = refList.map(refToImageUrl);
  const body = buildBody({
    model, prompt: text, n: counted, size: checked.value, watermark, promptExtend, outputFormat, b64,
  }, imageUrls);

  const startedAt = Date.now();
  const json = await requestUpstream(url, key, body, timeoutMs);

  const items = Array.isArray(json.data) ? json.data : [];
  if (!items.length) throw new SensenovaError('日日新没有返回任何图片', 502);

  const out = outFile ? path.dirname(path.resolve(outFile)) : ensureDir(outDirArg ? path.resolve(outDirArg) : outDir());
  ensureDir(out);
  const ext = outputFormat === 'jpeg' ? 'jpg' : 'png';
  const stem = basename ? safeName(basename) : `${slugify(text)}-${timestamp()}`;
  if (outFile && items.length > 1) {
    throw new SensenovaError(`指定了单个文件，但服务端返回了 ${items.length} 张；请改成目录，或把张数设为 1`, 400);
  }

  const files = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const name = outFile
      ? path.basename(outFile)
      : (items.length > 1 ? `${stem}-${i + 1}.${ext}` : `${stem}.${ext}`);
    const dst = outFile ? path.resolve(outFile) : path.join(out, name);
    if (outFile) ensureDir(path.dirname(dst));

    let bytes;
    if (it.b64_json) {
      const buf = Buffer.from(it.b64_json, 'base64');
      fs.writeFileSync(dst, buf);
      bytes = buf.length;
    } else if (it.url) {
      bytes = await downloadTo(it.url, dst, timeoutMs);
    } else {
      throw new SensenovaError(`第 ${i + 1} 张结果既没有 url 也没有 b64_json`, 502);
    }
    files.push({ file: dst, name: path.basename(dst), bytes, size: it.size ?? null });
  }

  // 留档：无种子模型要复现只能靠提示词+参数。
  // 放在产物旁边（outFile 给的是别处时也跟过去），否则 "--out 到别处" 会留下一份没有图的孤儿 meta
  try {
    const metaBase = outFile ? path.basename(outFile, path.extname(outFile)) : stem;
    fs.writeFileSync(metaPath(out, metaBase), `${JSON.stringify({
      prompt: text, model, size: checked.value, n: counted,
      watermark, promptExtend, refs: refList, mode: isEdit ? 'edits' : 'generations',
      files: files.map((f) => f.name), created: new Date().toISOString(),
    }, null, 2)}\n`);
  } catch { /* 留档失败不该让出图算失败 —— 图已经落盘了 */ }

  return { files, ms: Date.now() - startedAt, mode: isEdit ? 'edits' : 'generations' };
}
