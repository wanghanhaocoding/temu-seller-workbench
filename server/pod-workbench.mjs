/**
 * POD 出图 · 手工出图工作台
 *
 * 使用者的真实流程是「一张一张来」：看提示词 → 手工贴到豆包 → 出图 → 下载 → 存盘改名。
 * 这个模块把其中**不涉及豆包**的部分接管掉：
 *   · 提示词：调 Codex 看图出描述（免费、CLI 契约稳定），拼骨架，缓存下来
 *   · 复制：交给前端一个按钮
 *   · 收件：他手工下载的图丢进收件箱
 *   · 归档：move 成 out/<base>.<ext> + 写 .prompt.txt
 *
 * 三个刻意的设计：
 *
 * 1. **不建数据库表，用文件系统当状态。** 所有状态都能从文件推导：
 *      输入目录有图       = 待办项
 *      prompts/<base>.txt = 提示词已生成（也是缓存）
 *      out/<base>.*       = 已归档
 *    好处是不用动那个 23353 行的 products 库（改动不可回滚），且状态是他能直接看懂、
 *    能手工干预的——改一个字、删一个文件都能生效。
 *
 * 2. **归档是 move 不是 copy。** 文件离开收件箱，就不可能被重复认领，
 *    于是「认领状态」这件事根本不需要存在。目标已存在则拒绝（不覆盖已归档的产物）。
 *
 * 3. **文件名不可信。** 收件箱里的文件名来自浏览器下载，可能带路径分隔符。
 *    所有对外部文件名入参的入口都过 safeName()，且校验 resolve 后仍落在目标目录内。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveOptions, listImagesInDir, IMAGE_EXTS, DEFAULT_INPUT_DIR, DEFAULT_OUT_DIR } from './pod-image/config.mjs';
import { askCodex, buildPrompt, replaceRatio } from './pod-image/prompt.mjs';
import { readImageInfo, ratioOf } from './pod-image/imageinfo.mjs';

/**
 * 工作台的业务错误：文件名非法、找不到图、已经有产物……
 * 带上 HTTP 状态码是因为 api-server 会把普通 Error 的 500 掩码成「内部错误」——
 * 那样使用者只能看到「归档失败：内部错误」，根本不知道是文件名还是已有产物。
 */
export class WorkbenchError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = 'WorkbenchError';
    this.status = status;
  }
}

/** 四个目录的绝对路径。options 走 resolveOptions，所以工作台与任务用同一套默认值。 */
export function dirs(options = {}) {
  const o = resolveOptions(options);
  return {
    inputDir: path.resolve(o.inputDir ?? DEFAULT_INPUT_DIR),
    outDir: path.resolve(o.outDir ?? DEFAULT_OUT_DIR),
    receivedDir: path.resolve(o.receivedDir),
    promptDir: path.resolve(o.promptDir),
    template: o.promptTemplate,
  };
}

function ensureDirs(d) {
  for (const p of [d.inputDir, d.outDir, d.receivedDir, d.promptDir]) {
    fs.mkdirSync(p, { recursive: true });
  }
}

/** 源图文件名去掉扩展名 —— 它同时是提示词缓存名和产物名，所以使用者的命名是有意义的 */
export function baseOf(fileName) {
  return path.basename(String(fileName), path.extname(String(fileName)));
}

/**
 * 只允许「本目录下的一个文件名」。
 * 收件箱里的文件名来自浏览器下载，不可信：`..\\..\\evil.png` 这种必须挡掉。
 */
export function safeName(name) {
  const s = String(name ?? '').trim();
  if (!s || s !== path.basename(s) || s.includes('..') || /[\\/]/.test(s)) {
    throw new WorkbenchError(`非法文件名：${name}`, 400);
  }
  return s;
}

/** 把 safeName 结果拼到一个目录下，并复核没跑出去（防符号链接/竞态之外的意外） */
function resolveIn(dir, name) {
  const abs = path.resolve(dir, safeName(name));
  if (path.dirname(abs) !== path.resolve(dir)) throw new WorkbenchError(`路径越界：${name}`, 400);
  return abs;
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** 列出收件箱里的图片，最新的在前（「接收最新一张」靠这个） */
export function listReceived(options = {}) {
  const d = dirs(options);
  if (!fs.existsSync(d.receivedDir)) return { dir: d.receivedDir, files: [] };
  const files = fs.readdirSync(d.receivedDir)
    .filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))
    .map((f) => {
      const abs = path.join(d.receivedDir, f);
      const st = fs.statSync(abs);
      const info = readImageInfo(abs);
      return { file: f, bytes: st.size, mtime: st.mtimeMs, ...info };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return { dir: d.receivedDir, files };
}

/** 找已归档的产物文件（按后缀匹配，因为可能是 png 也可能是 jpeg） */
function findOutFile(outDir, base) {
  if (!fs.existsSync(outDir)) return null;
  const hit = fs.readdirSync(outDir).find((f) => {
    const ext = path.extname(f).toLowerCase();
    return IMAGE_EXTS.includes(ext) && path.basename(f, path.extname(f)) === base;
  });
  return hit ? path.join(outDir, hit) : null;
}

/**
 * 工作台主数据：项列表 + 收件箱。
 * 每次调用都现算，不缓存 —— 使用者可能刚手工删了文件、或拖了一张新图进去，
 * 缓存会让界面骗人。
 */
export function listItems(options = {}) {
  const d = dirs(options);
  ensureDirs(d);

  const { files } = listImagesInDir(d.inputDir);
  const seen = new Map();
  const items = files.map((file) => {
    const base = baseOf(file);
    const dup = seen.has(base) ? seen.get(base) : null;
    if (!dup) seen.set(base, file);

    const srcPath = path.join(d.inputDir, file);
    const srcInfo = readImageInfo(srcPath);
    const promptPath = path.join(d.promptDir, `${base}.txt`);
    const cached = readIfExists(promptPath);
    const outFile = findOutFile(d.outDir, base);
    const outInfo = outFile ? readImageInfo(outFile) : null;

    return {
      base,
      srcFile: file,
      srcBytes: srcInfo.bytes,
      srcWidth: srcInfo.width,
      srcHeight: srcInfo.height,
      srcFormat: srcInfo.format,
      ratio: ratioOf(srcInfo.width, srcInfo.height),
      prompt: cached,
      promptFrom: cached ? 'cache' : 'none',
      done: !!outFile,
      outFile: outFile ? path.basename(outFile) : null,
      outBytes: outInfo?.bytes ?? null,
      outWidth: outInfo?.width ?? null,
      outHeight: outInfo?.height ?? null,
      outFormat: outInfo?.format ?? null,
      // 两个源图同名（只差扩展名）会共用同一个 base，产物会互相覆盖 —— 得让使用者看见
      dupOf: dup,
    };
  });

  const received = listReceived(options);
  return {
    dirs: { inputDir: d.inputDir, outDir: d.outDir, receivedDir: d.receivedDir, promptDir: d.promptDir },
    items,
    received: received.files,
    counts: {
      total: items.length,
      prompted: items.filter((i) => i.prompt).length,
      done: items.filter((i) => i.done).length,
      received: received.files.length,
    },
  };
}

/**
 * 生成/取回提示词。
 * 默认命中缓存直接返回（Codex 一次 60s，不该为同一张图重复花）；
 * `regenerate=true` 才重新看图。生成后落盘 promptDir —— 既是缓存也是「留档」，
 * 归档时把它复制成产物边的 .prompt.txt。
 *
 * 比例默认取**源图真实宽高比**（而不是配置里写死的 3:2）：实测过默认值把纵向图案裁坏。
 */
export async function genPrompt(base, { regenerate = false, ratio, subject, options = {} } = {}) {
  const d = dirs(options);
  ensureDirs(d);
  const safeBase = safeName(base);
  const srcFile = listImagesInDir(d.inputDir).files.find((f) => baseOf(f) === safeBase);
  if (!srcFile) throw new WorkbenchError(`输入目录里找不到 ${safeBase} 对应的图片`, 404);

  const promptPath = path.join(d.promptDir, `${safeBase}.txt`);
  if (!regenerate) {
    const cached = readIfExists(promptPath);
    if (cached) {
      // 只换比例不需要重跑 Codex：比例就写在结尾那一段，直接改掉
      if (ratio) {
        const next = replaceRatio(cached, ratio);
        if (next !== cached) {
          fs.writeFileSync(promptPath, next);
          return { base: safeBase, prompt: next, from: 'cache-ratio', ms: 0 };
        }
      }
      return { base: safeBase, prompt: cached, from: 'cache', ms: 0 };
    }
  }

  const srcPath = path.join(d.inputDir, srcFile);
  const info = readImageInfo(srcPath);
  const started = Date.now();
  const detail = await askCodex({ imagePath: srcPath });
  const prompt = buildPrompt({
    template: d.template,
    subject: subject || safeBase,
    ratio: ratio || ratioOf(info.width, info.height) || '3:2',
    detail,
  });
  fs.writeFileSync(promptPath, prompt);
  return { base: safeBase, prompt, from: 'codex', ms: Date.now() - started, srcWidth: info.width, srcHeight: info.height };
}

/** 手工编辑后的提示词存回缓存（前端可改，改完能复制，也能被归档带上） */
export function savePrompt(base, text, options = {}) {
  const d = dirs(options);
  ensureDirs(d);
  const safeBase = safeName(base);
  const v = String(text ?? '').trim();
  if (!v) throw new WorkbenchError('提示词不能为空', 400);
  fs.writeFileSync(path.join(d.promptDir, `${safeBase}.txt`), v);
  return { base: safeBase, prompt: v, bytes: Buffer.byteLength(v) };
}

/**
 * 归档：把收件箱里的一张图 move 成 out/<base>.<ext>，并把提示词留档在旁边。
 * 已经归档过就拒绝 —— 不覆盖，避免手滑把好的产物盖掉。
 */
export function attach(base, file, options = {}) {
  const d = dirs(options);
  ensureDirs(d);
  const safeBase = safeName(base);
  const src = resolveIn(d.receivedDir, file);

  if (!fs.existsSync(src)) throw new WorkbenchError(`收件箱里没有这个文件：${file}`, 404);
  if (!IMAGE_EXTS.includes(path.extname(src).toLowerCase())) throw new WorkbenchError(`不是支持的图片格式：${file}`, 400);
  if (findOutFile(d.outDir, safeBase)) throw new WorkbenchError(`${safeBase} 已经有产物了，先撤销归档再重挂`);

  const ext = path.extname(src).toLowerCase();
  const dst = path.join(d.outDir, `${safeBase}${ext}`);
  if (fs.existsSync(dst)) throw new WorkbenchError(`目标已存在：${path.basename(dst)}`);

  fs.renameSync(src, dst);
  // 提示词留档失败不该让归档算失败 —— 图已经归位了
  let promptSaved = false;
  const prompt = readIfExists(path.join(d.promptDir, `${safeBase}.txt`));
  if (prompt) {
    try {
      fs.writeFileSync(path.join(d.outDir, `${safeBase}.prompt.txt`), prompt);
      promptSaved = true;
    } catch { /* 见上 */ }
  }

  const info = readImageInfo(dst);
  return {
    base: safeBase,
    outFile: path.basename(dst),
    bytes: info.bytes,
    width: info.width,
    height: info.height,
    format: info.format,
    promptSaved,
  };
}

/** 撤销归档：产物移回收件箱，删掉旁边的 .prompt.txt。挂错了靠它回头 */
export function unarchive(base, options = {}) {
  const d = dirs(options);
  const safeBase = safeName(base);
  const outFile = findOutFile(d.outDir, safeBase);
  if (!outFile) throw new WorkbenchError(`${safeBase} 没有已归档的产物`, 404);

  ensureDirs(d);
  let dst = path.join(d.receivedDir, path.basename(outFile));
  let n = 1;
  while (fs.existsSync(dst)) dst = path.join(d.receivedDir, `${safeBase}-${++n}${path.extname(outFile)}`);
  fs.renameSync(outFile, dst);

  try {
    fs.rmSync(path.join(d.outDir, `${safeBase}.prompt.txt`));
  } catch { /* 没有就算了 */ }

  return { base: safeBase, movedTo: path.basename(dst) };
}

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
};

/**
 * 读一张图给前端预览（回二进制）。
 * 只允许 in / out / received 三个目录 —— 提示词目录不给读，它不是图片。
 */
export function readWorkbenchImage(which, name, options = {}) {
  const d = dirs(options);
  const map = { in: d.inputDir, out: d.outDir, received: d.receivedDir };
  const dir = map[String(which)];
  if (!dir) throw new WorkbenchError(`未知目录：${which}（可选 in / out / received）`, 400);
  const abs = resolveIn(dir, name);
  const ext = path.extname(abs).toLowerCase();
  if (!MIME[ext]) throw new WorkbenchError(`不是支持的图片格式：${name}`, 400);
  if (!fs.existsSync(abs)) throw new WorkbenchError(`文件不存在：${name}`, 404);
  const content = fs.readFileSync(abs);
  return { content, mime: MIME[ext], bytes: content.length };
}

/** 在系统文件管理器里打开某个目录（把下载的图拖进去用）。非 Windows 不自动开，只回路径 */
export function revealDir(which, options = {}) {
  const d = dirs(options);
  const map = { in: d.inputDir, out: d.outDir, received: d.receivedDir, prompts: d.promptDir };
  const target = map[String(which)];
  if (!target) throw new WorkbenchError(`未知目录：${which}（可选 in / out / received / prompts）`, 400);
  fs.mkdirSync(target, { recursive: true });
  if (process.platform !== 'win32') {
    return { opened: false, path: target, hint: '非 Windows 未做自动打开，请手工打开此路径' };
  }
  // explorer 只认反斜杠；path 在 Windows 上就是 win32 实现，resolve 出来的已经是反斜杠
  spawn('explorer', [target], { detached: true, stdio: 'ignore' }).unref();
  return { opened: true, path: target };
}
