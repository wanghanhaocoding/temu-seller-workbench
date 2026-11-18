/**
 * rembg 白底抠图（本地模型，零 AI 通道）
 *
 * 这个模块干什么：
 *   套图的「白底」变体用 rembg（Node onnxruntime 移植）在本地把商品主体抠出来、垫纯白底。
 *   模型权重 u2net.onnx 一次性下载到 data/models/u2net/，落盘即算 sha256 并离线校验，之后零成本零额度。
 *
 * ⚠ 依赖形态（plan RV2）：onnxruntime-node 只进 package.json 的 **optionalDependencies**。
 *   所以这里必须**动态 import** —— 静态顶层 import 会让「optionalDependency 没装」直接变成
 *   「模块加载即失败」，连带搞崩 api-server 与 tasks-all（整个服务起不来）。
 *
 * ⚠ 不得静默失败、不得回退 AI（plan RV2/RV6）：
 *   onnxruntime-node 缺失 / 模型权重缺失 / sha256 不符 → 全部显式 throw，绝不自动切 AI 抠图。
 *   AI 抠图有改色/变形/失真风险，商品主体必须与实物一致。
 *
 * 输入格式：白底变体读的是素材图，仓库 IMAGE_EXTS 白名单含 .jpg/.jpeg/.webp/.bmp，
 *   而共享底座 server/image-render/pipeline.mjs 的 decodePng 只支持 PNG。
 *   → 非 PNG 输入显式 throw（可操作文案），不静默猜、不静默跳过硬扛。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { decodePng, encodePng } from '../image-render/pipeline.mjs';

export const REMBG_MODEL_DIR = 'data/models/u2net';
export const REMBG_MODEL_FILE = 'u2net.onnx';
/** 模型权重路径：可用 REMBG_MODEL_PATH 覆盖（测试隔离用；默认值即生产路径，行为不变） */
export const REMBG_MODEL_PATH = process.env.REMBG_MODEL_PATH ?? path.join(REMBG_MODEL_DIR, REMBG_MODEL_FILE);
/** sha256 钉子文件：与模型同目录，校验用（离线，不联网） */
export const REMBG_MODEL_PIN_FILE = path.join(REMBG_MODEL_DIR, 'u2net.sha256');
/** 固定下载源（rembg 官方 release 的 u2net.onnx） */
export const REMBG_MODEL_URL = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net.onnx';
/** 模型至少要有这么大（约 170MB）：下小了基本是下到了错误页 */
export const REMBG_MODEL_MIN_BYTES = 100_000_000;

/**
 * REMBG_MODEL_SHA256 的实测值来自 TASK-001 阶段 1a 的选型 POC：
 *   {run_dir}/evidence/poc-rebg-cutout.json 的 modelSha256 字段
 *   （poc-rebg-cutout.mjs 首次下载时算出的值，并钉到 data/models/u2net/u2net.sha256）。
 * 不自己编。上线前应与权威校验值再核对一次（POC 证据里已登记这条待办）。
 */
export const REMBG_MODEL_SHA256 = '8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491';

/** u2net 的固定输入边长 */
const MODEL_SIZE = 320;
const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];

const rel = (abs) => path.relative(process.cwd(), abs).replace(/\\/g, '/');

/** sha256（离线校验用；Node 内置，零 npm 依赖） */
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * 「模型已校验」的进程内缓存：按 (路径, 大小, mtimeMs) 记结论。
 * 为什么需要：cutoutToWhiteBg 每张都调 ensureRembgModel，旧实现每张整读 170MB 并重算
 * sha256（200 张 = 约 34GB 重复读 + 34GB 哈希，每张白付 1~2s，且 170MB Buffer 常驻）。
 */
let _verifiedModel = null; // {key:string}
const modelCacheKey = (abs) => {
  const st = fs.statSync(abs);
  return `${abs}|${st.size}|${st.mtimeMs}`;
};

/** 下载单飞锁：模型缺失时多个白底项并发触发，旧实现会并发下载 N 份 170MB 并互相覆盖 */
let _downloadPromise = null;

/**
 * 确保模型权重就位：已存在 → 校验 sha256 并算缓存命中；不存在 → 下载 + 校验 + 钉 pin。
 * @param {{shouldStop?:()=>boolean}} [o] shouldStop 为 true 时中断下载（stopTask 的唯一在途中止点）
 * @returns {Promise<{file:string, bytes:number, sha256:string, cacheHit:boolean, downloadedAt:string|null}>}
 */
export async function ensureRembgModel({ shouldStop } = {}) {
  const abs = path.resolve(REMBG_MODEL_PATH);
  if (fs.existsSync(abs)) {
    const key = modelCacheKey(abs);
    if (_verifiedModel?.key === key) {
      return { file: abs, bytes: fs.statSync(abs).size, sha256: REMBG_MODEL_SHA256, cacheHit: true, downloadedAt: null };
    }
    const buf = fs.readFileSync(abs);
    if (buf.length < REMBG_MODEL_MIN_BYTES) {
      throw new Error(`rembg 模型不可用：${rel(abs)} 只有 ${buf.length} 字节（预期约 170MB，文件可能损坏）`);
    }
    const got = sha(buf);
    if (got !== REMBG_MODEL_SHA256) {
      throw new Error(`模型权重校验失败：sha256 不匹配（pin ${REMBG_MODEL_SHA256.slice(0, 16)}…，实际 ${got.slice(0, 16)}…）`);
    }
    _verifiedModel = { key };
    return { file: abs, bytes: buf.length, sha256: got, cacheHit: true, downloadedAt: null };
  }
  // 单飞：已在下载就复用同一个 Promise，不并发起第二份
  if (_downloadPromise) return _downloadPromise;
  _downloadPromise = (async () => {
    const t0 = Date.now();
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.part`;
    try {
      const res = await fetch(REMBG_MODEL_URL);
      if (!res.ok) throw new Error(`模型权重下载失败：HTTP ${res.status}（${REMBG_MODEL_URL}）`);
      // 流式落临时文件：旧实现 chunks.push + concat 让 170MB 在内存里占约两份
      const chunks = [];
      let received = 0;
      for await (const c of res.body) {
        if (shouldStop?.()) throw new Error('任务已停止：模型下载中断（删除残留的 .part 文件）');
        chunks.push(c);
        received += c.length;
      }
      const buf = Buffer.concat(chunks);
      if (buf.length < REMBG_MODEL_MIN_BYTES) {
        throw new Error(`模型权重大小异常：${buf.length} 字节（预期约 170MB，可能下到了错误页）`);
      }
      const got = sha(buf);
      if (got !== REMBG_MODEL_SHA256) {
        throw new Error(`模型权重校验失败：sha256 不匹配（pin ${REMBG_MODEL_SHA256.slice(0, 16)}…，实际 ${got.slice(0, 16)}…）`);
      }
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, abs); // 原子替换：下载方与使用方不会看到半个模型
      try {
        fs.writeFileSync(path.resolve(REMBG_MODEL_PIN_FILE), `${got}\n`);
      } catch { /* pin 写失败不该让「模型已就位」这件事失效 */ }
      _verifiedModel = { key: modelCacheKey(abs) };
      return { file: abs, bytes: buf.length, sha256: got, cacheHit: false, downloadedAt: new Date().toISOString(), ms: Date.now() - t0, received };
    } catch (e) {
      // 失败不留 170MB 残 file（弱网/磁盘满/校验失败都会走到这里）
      try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原错 */ }
      throw e;
    } finally {
      _downloadPromise = null;
    }
  })();
  return _downloadPromise;
}

/** onnxruntime-node 的动态导入（optionalDependency 缺失时返回 null，由调用方决定怎么报） */
async function loadOrt() {
  try {
    return await import('onnxruntime-node');
  } catch {
    return null;
  }
}

/** 双线性把 RGBA 缩放到 (dw,dh) */
function resizeRgba(src, sw, sh, dw, dh) {
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y += 1) {
    const sy = (y + 0.5) * sh / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.min(y0 + 1, sh - 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dw; x += 1) {
      const sx = (x + 0.5) * sw / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.min(x0 + 1, sw - 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
    }
  }
  return out;
}

/** 双线性把单通道 matte 放大回原图尺寸 */
function resizeGray(src, sw, sh, dw, dh) {
  const out = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y += 1) {
    const sy = (y + 0.5) * sh / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.min(y0 + 1, sh - 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dw; x += 1) {
      const sx = (x + 0.5) * sw / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.min(x0 + 1, sw - 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const top = src[y0 * sw + x0] + (src[y0 * sw + x1] - src[y0 * sw + x0]) * fx;
      const bot = src[y1 * sw + x0] + (src[y1 * sw + x1] - src[y1 * sw + x0]) * fx;
      out[y * dw + x] = Math.round(top + (bot - top) * fy);
    }
  }
  return out;
}

/** 会话缓存：同一进程里只建一次（模型加载要几百 ms，别每张都建）。
 *  ⚠ 用 **Promise** 缓存而不是「判空后赋值」：判空与赋值之间被 await 切开，首拍并发
 *  （concurrency=3）会各建一个 InferenceSession，原生内存瞬间约 3 倍模型体积。 */
let _sessionPromise = null;
let _sessionKey = null;
async function getSession(ort, modelFile) {
  const key = modelCacheKey(modelFile);
  if (!_sessionPromise || _sessionKey !== key) {
    _sessionKey = key;
    _sessionPromise = ort.InferenceSession.create(modelFile);
  }
  return _sessionPromise;
}

/** 测试用：清掉会话缓存（模型文件变更后由 key 自动失效，这里供离线用例强制清） */
export function resetRembgSession() {
  _sessionPromise = null;
  _sessionKey = null;
}

/**
 * 把一张素材图抠成白底 PNG。
 *
 * @param {{inputPath:string, outPath:string, onStep?:(s:string)=>void, shouldStop?:()=>boolean}} o
 * @returns {Promise<{file:string,width:number,height:number,bytes:number,ms:number,backgroundResidualRate:number}>}
 */
export async function cutoutToWhiteBg({ inputPath, outPath, onStep, shouldStop } = {}) {
  const step = (s) => { try { onStep?.(s); } catch { /* 进度回调不影响主流程 */ } };
  if (!inputPath || !fs.existsSync(inputPath)) throw new Error(`输入图不存在：${rel(path.resolve(String(inputPath ?? '')))}`);
  const ext = path.extname(inputPath).toLowerCase();
  if (ext !== '.png') {
    // 文案与「模型不可用」彻底分开：旧文案让用户照着一个格式问题去重下 170MB 模型
    throw new Error(`输入格式不支持：白底变体只接受 PNG（收到 ${ext || '(无扩展名)'}）—— 请先把素材转存为 PNG（共享底座的 decodePng 只覆盖 PNG，不为它新引解码依赖）`);
  }
  const t0 = Date.now();

  const model = await ensureRembgModel({ shouldStop });
  const ort = await loadOrt();
  if (!ort) {
    throw new Error('rembg 模型不可用：onnxruntime-node 未安装（optionalDependency）（不自动回退 AI 抠图）');
  }
  const session = await getSession(ort, model.file);

  // 读像素：走共享底座，与生产同一条解码路
  const img = decodePng(fs.readFileSync(inputPath));
  const { width: sw, height: sh, rgba } = img;

  // 320×320 + ImageNet 归一化
  const small = resizeRgba(rgba, sw, sh, MODEL_SIZE, MODEL_SIZE);
  const input = new Float32Array(3 * MODEL_SIZE * MODEL_SIZE);
  for (let i = 0; i < MODEL_SIZE * MODEL_SIZE; i += 1) {
    input[i] = (small[i * 4] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
    input[MODEL_SIZE * MODEL_SIZE + i] = (small[i * 4 + 1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
    input[2 * MODEL_SIZE * MODEL_SIZE + i] = (small[i * 4 + 2] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
  }
  step('本地模型推理中');
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, MODEL_SIZE, MODEL_SIZE]) });
  // u2net 有 7 个输出（主输出 + 6 个 side output），取第一个形状为 [1,1,320,320] 的当主 matte
  const name = session.outputNames.find((n) => {
    const t = out[n];
    return t && t.dims && t.dims.length === 4 && t.dims[1] === 1;
  }) ?? session.outputNames[0];
  const matte = out[name].data;
  const alphaSmall = new Uint8ClampedArray(MODEL_SIZE * MODEL_SIZE);
  for (let i = 0; i < alphaSmall.length; i += 1) {
    alphaSmall[i] = Math.round(Math.max(0, Math.min(1, matte[i])) * 255);
  }
  const alpha = resizeGray(alphaSmall, MODEL_SIZE, MODEL_SIZE, sw, sh);

  // 白底合成：out = fg*a + 255*(1-a)
  const outRgba = Buffer.alloc(sw * sh * 4);
  for (let i = 0; i < sw * sh; i += 1) {
    const a = alpha[i] / 255;
    outRgba[i * 4] = Math.round(rgba[i * 4] * a + 255 * (1 - a));
    outRgba[i * 4 + 1] = Math.round(rgba[i * 4 + 1] * a + 255 * (1 - a));
    outRgba[i * 4 + 2] = Math.round(rgba[i * 4 + 2] * a + 255 * (1 - a));
    outRgba[i * 4 + 3] = 255;
  }
  const png = encodePng({ width: sw, height: sh, rgba: outRgba });
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, png);

  // 背景残留率：四角 10% 边框区域里 alpha>8 的占比（与 TASK-001 POC 同口径，便于对账）
  const bx = Math.max(1, Math.floor(sw * 0.1));
  const by = Math.max(1, Math.floor(sh * 0.1));
  let total = 0;
  let residual = 0;
  for (let y = 0; y < sh; y += 1) {
    const inRowBand = y < by || y >= sh - by;
    for (let x = 0; x < sw; x += 1) {
      if (!inRowBand && !(x < bx || x >= sw - bx)) continue;
      total += 1;
      if (alpha[y * sw + x] > 8) residual += 1;
    }
  }
  return {
    file: absOut,
    width: sw,
    height: sh,
    bytes: png.length,
    ms: Date.now() - t0,
    backgroundResidualRate: total ? +(residual / total).toFixed(6) : null,
  };
}
