/**
 * 套图（pattern swap）—— 把「图案图」套到「底图」的商品上
 *
 * 手工流程就是在豆包里丢两张图 + 一句「把第二个的图案套到第一个上」。本模块把这条固定链路
 * 收进页面：两张图（base = 实拍场景底图 / pattern = 只要图案的那张）→ 豆包网页版出图。
 *
 * 为什么两张图一起给：只给底图，模型只能瞎猜图案；只给图案，褶皱、悬挂、光影全丢。
 * 两张一起给，模型才能「保留第一张的场景与形态、只把表面图案换成第二张的」。
 *
 * 与抠图的区别：抠图要**去掉**背景，套图要**保留**背景（实拍场景本身就是要的）。
 * 所以提示词模板不共用 —— 抠图的模板里写死了「去掉背景/薄景/纯色底」，套图用它等于毁图。
 */

import fs from 'node:fs';
import { cutoutDirs } from './cutout-settings.mjs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

import { generateOne } from './doubao-web.mjs';
import { readImageInfo } from './pod-image/imageinfo.mjs';

/**
 * sharp 是可选依赖：只是为了把 3~6MB 的 PNG 压到几百 KB（上传到平台时快得多）。
 * 压缩失败/未安装时**必须原样保留 PNG** —— 因为图已经出了，重跑要花额度。
 */
let sharpLib = null;
try { sharpLib = (await import('sharp')).default; } catch { /* 没装就跳过压缩 */ }

export const SWAP_IN_DIR = process.env.PATTERN_SWAP_IN ? path.resolve(process.env.PATTERN_SWAP_IN) : path.resolve('data', 'pattern-swap', 'in');
export const SWAP_OUT_DIR = process.env.PATTERN_SWAP_OUT ? path.resolve(process.env.PATTERN_SWAP_OUT) : path.resolve('data', 'pattern-swap', 'out');

export const MAX_SWAP_BYTES = 30 * 1024 * 1024;
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
export const ROLES = new Set(['base', 'pattern']);

/** 默认提示词：手工流程里那句话的完整版（多写约束，避免模型顺手改场景/换商品） */
export const DEFAULT_SWAP_PROMPT = [
  '生成图片：把第二张图的图案套到第一张图的商品上。',
  '保留第一张图里的实拍场景、光线、商品形态、褶皱、悬挂方式与透视，只替换商品表面的图案与配色；',
  '图案要按第一张图里商品的实际形状与走向贴合（跟着褶皱与透视走），不拉伸、不镜像、不裁切、不重复平铺；',
  '商品上原有的其它图案、文字、水印全部去掉，不新增任何元素。',
].join('');

const safeName = (n) => String(n ?? '').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(0, 60);

/** 存一张输入图（base / pattern）。文件名由服务端生成，客户端只提供扩展名 */
export function saveSwapInput(role, filename, buf) {
  const r = String(role ?? '');
  if (!ROLES.has(r)) throw new Error('role 只能是 base 或 pattern');
  const ext = path.extname(String(filename ?? '')).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) throw new Error('不支持的图片格式：' + (ext || '(无扩展名)') + '（支持 jpg/png/webp/bmp）');
  if (!buf || !buf.length) throw new Error('图片内容为空');
  if (buf.length > MAX_SWAP_BYTES) throw new Error('图片超过 ' + Math.round(MAX_SWAP_BYTES / 1048576) + 'MB 上限');

  fs.mkdirSync(SWAP_IN_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = r + '-' + stamp + '-' + (safeName(path.basename(String(filename), ext)) || 'img') + ext;
  fs.writeFileSync(path.join(SWAP_IN_DIR, name), buf);
  const info = readImageInfo(path.join(SWAP_IN_DIR, name));
  return { ok: true, role: r, name, bytes: buf.length, width: info.width, height: info.height };
}

/** 输入图落盘路径（只允许 in 目录里的文件名，防路径穿越） */
export function swapInputPath(name) {
  const p = path.join(SWAP_IN_DIR, path.basename(String(name ?? '')));
  if (!p.startsWith(SWAP_IN_DIR + path.sep)) throw new Error('非法文件名');
  if (!fs.existsSync(p)) throw new Error('找不到输入图：' + name + '（可能已被清理，请重新上传）');
  return p;
}

export function swapOutputPath(file) {
  const p = path.join(SWAP_OUT_DIR, path.basename(String(file ?? '')));
  if (!p.startsWith(SWAP_OUT_DIR + path.sep)) throw new Error('非法文件名');
  if (!fs.existsSync(p)) throw new Error('找不到产物：' + file);
  return p;
}

/**
 * 导出一批套图产物到桌面。
 *
 * 为什么要后端做：浏览器不允许网页指定保存路径（<a download> 只能落到默认下载目录），
 * 而这个服务的进程在本机、有文件系统权限 —— 由 Node 直接写桌面才是真的"默认存到桌面"。
 *
 * 桌面路径必须探测：企业/个人环境常见三种（Desktop、OneDrive\Desktop、中文「桌面」），
 * 写死 Desktop 在 OneDrive 开启的机器上会往一个不存在或不同步的目录里丢文件。
 *
 * @param {string[]} files 产物文件名（会经 basename 收口，防路径穿越）
 * @returns {{dir:string, saved:{file:string,path:string}[], failed:{file:string,error:string}[]}}
 */
export function exportToDesktop(files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  if (!list.length) throw new Error('没有要导出的文件');

  const home = os.homedir();
  const candidates = [
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Desktop'),
    path.join(home, '桌面'),
  ];
  const dir = candidates.find((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } })
    ?? path.join(home, 'Desktop');
  fs.mkdirSync(dir, { recursive: true });

  const saved = [];
  const failed = [];
  for (const f of list) {
    try {
      const src = swapOutputPath(f);
      // 目标重名不覆盖：导出是给人的中间产物，静默覆盖会丢上一批
      const ext = path.extname(path.basename(f));
      const stem = path.basename(f, ext);
      let target = path.join(dir, path.basename(f));
      for (let i = 2; fs.existsSync(target); i += 1) target = path.join(dir, `${stem}-${i}${ext}`);
      fs.copyFileSync(src, target);
      saved.push({ file: path.basename(f), path: target });
    } catch (e) {
      failed.push({ file: String(f), error: e?.message ?? String(e) });
    }
  }
  return { dir, saved, failed };
}

/**
 * 跑一次套图。
 * @param {{baseName:string, patternName:string, prompt?:string, ratio?:string, onStep?:(s:string)=>void}} o
 * @returns {Promise<{ok:true, file:string, bytes:number, width:number, height:number, ms:number}>}
 */
/** 超过这个体积才压：小图没必要二次编码（有损） */
const COMPRESS_THRESHOLD_BYTES = 800 * 1024;
/** 质量 88：实测 1536² 场景图约 500KB，纹理与文字边缘仍清晰 */
const COMPRESS_QUALITY = 88;

/**
 * 把套图产物压成 JPEG（仅套图链路使用，抠图产物保持原样）。
 *
 * 为什么在套图而不是通用出图模块里做：抠图产物可能用于印刷/需要原画质，
 * 全局压缩会静默降低那些图的质量。
 *
 * 任何异常都返回原文件 —— 图已经出了，压缩失败不该让整张图作废。
 * @returns {{file:string, compressed:boolean, before?:number, after?:number}}
 */
async function maybeCompressSwapOut(absFile) {
  if (!sharpLib) return { file: absFile, compressed: false };
  let before = 0;
  try {
    before = fs.statSync(absFile).size;
    if (before <= COMPRESS_THRESHOLD_BYTES) return { file: absFile, compressed: false, before };

    const dst = absFile.replace(/\.[^.]+$/, '') + '.jpg';
    await sharpLib(absFile).jpeg({ quality: COMPRESS_QUALITY, mozjpeg: true }).toFile(dst);
    const after = fs.statSync(dst).size;
    // 压完反而更大（极少见，如纯色图）：留原图更划算
    if (after >= before) {
      fs.unlinkSync(dst);
      return { file: absFile, compressed: false, before };
    }
    fs.unlinkSync(absFile); // 原 PNG 不再保留，避免 out 目录翻倍
    return { file: dst, compressed: true, before, after };
  } catch {
    return { file: absFile, compressed: false, before };
  }
}

export async function generateSwap({ baseName, patternName, prompt, ratio = '自动', onStep } = {}) {
  const base = swapInputPath(baseName);
  const pattern = swapInputPath(patternName);
  const text = String(prompt ?? '').trim() || DEFAULT_SWAP_PROMPT;

  fs.mkdirSync(SWAP_OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const basename = 'swap-' + stamp;

  const t0 = Date.now();
  const r = await generateOne({
    // 顺序不能反：模型按「第一张=底图、第二张=图案」理解提示词里的「第一张/第二张」
    imagePaths: [base, pattern],
    prompt: text,
    ratio,
    outDir: SWAP_OUT_DIR,
    basename,
    onStep,
  });
  // 套图产物是实拍场景图，不需要透明通道，所以压成 JPEG：
  // 豆包出的是 1536² PNG（实测 3.6~6.1MB），上传平台要等很久；
  // JPEG q=88 同一张图约 500KB，肉眼几乎无差。
  const compressed = await maybeCompressSwapOut(r.file);
  const file = path.basename(compressed.file);
  const info = readImageInfo(path.join(SWAP_OUT_DIR, file));
  const bytes = fs.statSync(path.join(SWAP_OUT_DIR, file)).size;
  return { ok: true, file, bytes, width: info.width, height: info.height, ms: Date.now() - t0 };
}

/** 抠图收件目录 —— 跟随「⚙ 配置」里的当前生效值。
 *  不能写死常量：改了收件目录后，套图产物会复制进旧目录，抠图列表看不到它。 */
export function cutoutInDir() {
  return process.env.CUTOUT_IN_DIR ? path.resolve(process.env.CUTOUT_IN_DIR) : cutoutDirs().inputDir;
}

/**
 * 把套图产物复制进抠图收件目录 —— 「套完直接抠」，不用手动下载再搬文件。
 * 用**复制**而不是移动：产物留在 out 里，页面还能预览/下载；抠图那边按它自己的命名规则落产物。
 * 重名自动加 -1/-2，不覆盖已有图。
 */
export function sendOutputsToCutout(files = []) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (!list.length) throw new Error('没有要送入的产物');
  const destDir = cutoutInDir();
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  for (const f of list) {
    const src = swapOutputPath(f);
    // 产物本身就带 swap- 前缀，别再叠一层（否则会变成 swap-swap-…）
    // 扩展名必须沿用源文件：套图产物现在可能是 JPEG，硬写成 .png 会让抠图按 PNG 解析而失败
    const ext = path.extname(String(f)) || '.png';
    const stem = path.basename(String(f), ext);
    let dst = path.join(destDir, stem + ext);
    let n = 1;
    while (fs.existsSync(dst)) dst = path.join(destDir, `${stem}-${n++}.png`);
    fs.copyFileSync(src, dst);
    copied.push(path.basename(dst));
  }
  return { ok: true, copied: copied.length, files: copied, dir: destDir };
}

/* ── 默认底图（预设）────────────────────────────────────────────────
 * 为什么单独一套命名前缀而不是另开目录：
 *   出图链路本来就是「按 SWAP_IN_DIR 里的文件名取底图」，把预设也放这里，
 *   generateSwap 一行都不用改；只用 `preset-` 前缀把它们和每次临时上传区分开，
 *   列表时能稳定筛出来，也不会误把用户的临时底图当成预设。
 */
export const PRESET_PREFIX = 'preset-';

const presetPath = (file) => {
  const base = path.basename(String(file ?? ''));
  if (!base.startsWith(PRESET_PREFIX)) throw new Error('不是预设文件：' + base);
  const p = path.join(SWAP_IN_DIR, base);
  if (!p.startsWith(SWAP_IN_DIR + path.sep)) throw new Error('非法文件名');
  return p;
};

/**
 * 预设的元数据（星标 / 场景标签 / 使用次数）。
 * 为什么单独一个 json 而不是塞进文件名：标签和星标是**可变的展示属性**，
 * 编进文件名就得改名，改名会打断「记住上次底图」的引用。文件仍按 preset- 前缀识别，
 * 出图链路一行不用改。
 */
const PRESET_META_FILE = path.join(SWAP_IN_DIR, 'presets.json');

function readPresetMeta() {
  try { return JSON.parse(fs.readFileSync(PRESET_META_FILE, 'utf8')); } catch { return {}; }
}
function writePresetMeta(meta) {
  fs.mkdirSync(SWAP_IN_DIR, { recursive: true });
  fs.writeFileSync(PRESET_META_FILE, JSON.stringify(meta, null, 1));
}

/** 更新一个预设的元数据（tag / starred / 使用计数） */
export function updatePresetMeta(file, patch = {}) {
  const base = path.basename(String(file ?? ''));
  if (!base.startsWith(PRESET_PREFIX)) throw new Error('不是预设文件：' + base);
  if (!fs.existsSync(path.join(SWAP_IN_DIR, base))) throw new Error('预设不存在：' + base);
  const meta = readPresetMeta();
  const cur = meta[base] ?? {};
  const next = { ...cur };
  if (patch.tag !== undefined) next.tag = String(patch.tag || '').slice(0, 12);
  if (patch.starred !== undefined) next.starred = !!patch.starred;
  if (patch.touch) {
    next.usedCount = Number(cur.usedCount || 0) + 1;
    next.lastUsedAt = new Date().toISOString();
  }
  meta[base] = next;
  writePresetMeta(meta);
  return { ok: true, file: base, meta: next };
}

/** 列出所有预设底图（按文件名排序，稳定） */
export function listBasePresets() {
  fs.mkdirSync(SWAP_IN_DIR, { recursive: true });
  const meta = readPresetMeta();
  return fs.readdirSync(SWAP_IN_DIR)
    .filter((f) => f.startsWith(PRESET_PREFIX) && IMAGE_EXTS.has(path.extname(f).toLowerCase()))
    .sort()
    .map((file) => {
      const abs = path.join(SWAP_IN_DIR, file);
      let info = { width: null, height: null };
      try { info = readImageInfo(abs) ?? info; } catch { /* 读不出尺寸不影响列表 */ }
      const m = meta[file] ?? {};
      const st = fs.statSync(abs);
      return {
        file,
        name: file.slice(PRESET_PREFIX.length, file.length - path.extname(file).length),
        tag: m.tag ?? '',
        starred: !!m.starred,
        usedCount: Number(m.usedCount || 0),
        lastUsedAt: m.lastUsedAt ?? null,
        width: info.width ?? null,
        height: info.height ?? null,
        bytes: st.size,
        createdAt: st.birthtimeMs || st.ctimeMs || 0,
        order: Number.isFinite(m.order) ? m.order : null,
      };
    })
    // 位置必须**稳定**：按创建时间排，只有星标能把它顶到前面。
    // 之前按「最近使用」排，点一下就换位置，一顿操作下来整排顺序全乱，
    // 想反复套同一个底图时根本找不到它。
    .sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      // 显式 sortOrder 优先（用户手动排过的），没排过的按创建时间兜底
      const ao = Number.isFinite(a.order) ? a.order : Number.MAX_SAFE_INTEGER;
      const bo = Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.file.localeCompare(b.file);
    });
}

/** 文件内容哈希（去重用：同图不同名也算同一张） */
function sha256Of(abs) {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

/**
 * 把一张已上传的底图收为预设（复制而不是移动 —— 当前这次套图还要继续用它）。
 *
 * 为什么按内容哈希去重：预设会被反复添加，靠文件名去重挡不住「同一张图换个名字再存」，
 * 几天就堆一排一模一样的缩略图。命中已有内容时**不写盘**，把原预设回给前端高亮。
 */
export function saveBasePresetFromInput(baseName, displayName) {
  const src = swapInputPath(baseName);
  const ext = path.extname(src).toLowerCase();
  // 默认名从原始文件名里剥掉 base-<ISO时间>- 前缀：否则预设条上是一串
  // 「base-2026-11-25T14-35-34-532Z-paste-1795617334513-1」，根本认不出是什么场景
  const rawLabel = path.basename(baseName, ext);
  const friendly = rawLabel.replace(/^base-\d{4}-\d{2}-\d{2}T[\d-]+Z-/, '');
  const label = safeName(displayName || friendly) || 'preset';
  fs.mkdirSync(SWAP_IN_DIR, { recursive: true });

  const digest = sha256Of(src);
  for (const it of listBasePresets()) {
    try {
      if (sha256Of(path.join(SWAP_IN_DIR, it.file)) === digest) {
        return { ok: true, deduped: true, file: it.file, name: it.name };
      }
    } catch { /* 单张读不了不影响继续查 */ }
  }

  const maxOrder = listBasePresets().reduce((mx, it) => (Number.isFinite(it.order) ? Math.max(mx, it.order) : mx), 0);
  const file = PRESET_PREFIX + label + ext;
  // 同名不同图：加序号，避免覆盖
  let finalFile = file;
  for (let i = 2; fs.existsSync(path.join(SWAP_IN_DIR, finalFile)); i += 1) {
    finalFile = `${PRESET_PREFIX}${label}-${i}${ext}`;
  }
  fs.copyFileSync(src, path.join(SWAP_IN_DIR, finalFile));
  // 新图排到队尾：不写 order 会被当成"未排序"插到中间，用户会以为它消失了
  const meta0 = readPresetMeta();
  meta0[finalFile] = { ...(meta0[finalFile] ?? {}), order: maxOrder + 1 };
  writePresetMeta(meta0);
  return {
    ok: true,
    deduped: false,
    file: finalFile,
    name: finalFile.slice(PRESET_PREFIX.length, finalFile.length - ext.length),
  };
}

/**
 * 重命名预设。
 * 为什么保留扩展名与前缀：出图链路按文件名找图，扩展名丢了就读不出格式；
 * 前缀丢了就不再被当成预设（会被当成临时底图）。元数据按文件名为键，必须一起迁移，
 * 否则星标/标签/使用次数会挂到旧名字上变成孤儿。
 */
export function renameBasePreset(file, newName) {
  const src = presetPath(file);
  const ext = path.extname(src).toLowerCase();
  const label = safeName(newName);
  if (!label) throw new Error('新名字不能为空');
  const targetFile = PRESET_PREFIX + label + ext;
  if (targetFile === path.basename(src)) return { ok: true, file: targetFile, name: label, unchanged: true };
  const target = path.join(SWAP_IN_DIR, targetFile);
  if (fs.existsSync(target)) throw new Error('已存在同名预设：' + label);

  fs.renameSync(src, target);
  const meta = readPresetMeta();
  if (meta[file]) {
    meta[targetFile] = meta[file];
    delete meta[file];
    writePresetMeta(meta);
  }
  return { ok: true, file: targetFile, name: label };
}

/**
 * 左右移动预设（只在同一组内换位：星标与普通图各排各的，
 * 否则普通图一挪就会跨进星标区，把「星标置顶」的规则搞乱）。
 *
 * 为什么写显式 order 而不是改创建时间：创建时间是文件系统事实，
 * 改它等于伪造数据；而且 fs 时间在不同分区/网盘上不可靠。
 *
 * @param {string} file 预设文件名
 * @param {-1|1} dir -1 前移，1 后移
 */
export function moveBasePreset(file, dir) {
  const list = listBasePresets();
  const idx = list.findIndex((x) => x.file === path.basename(String(file ?? '')));
  if (idx < 0) throw new Error('预设不存在：' + file);
  const cur = list[idx];
  const group = list.filter((x) => x.starred === cur.starred);
  const gi = group.findIndex((x) => x.file === cur.file);
  const gj = gi + (dir < 0 ? -1 : 1);
  if (gj < 0 || gj >= group.length) return { ok: true, moved: false, reason: '已到边界' };

  const meta = readPresetMeta();
  // 先按当前顺序把整组压实成 0..n-1，再交换两项：避免多处 order 相同时交换无效
  group.forEach((it, i) => { meta[it.file] = { ...(meta[it.file] ?? {}), order: i }; });
  const a = group[gi].file;
  const b = group[gj].file;
  const ao = meta[a].order;
  meta[a].order = meta[b].order;
  meta[b].order = ao;
  writePresetMeta(meta);
  return { ok: true, moved: true, file: a, swappedWith: b };
}

/** 删除预设（只删 preset- 前缀的文件，临时底图动不了） */
export function deleteBasePreset(file) {
  const p = presetPath(file);
  if (!fs.existsSync(p)) throw new Error('预设不存在：' + file);
  fs.unlinkSync(p);
  return { ok: true, deleted: path.basename(p) };
}

/** 预设图预览的绝对路径（供 HTTP 路由流式下发） */
export function presetImagePath(file) {
  const p = presetPath(file);
  if (!fs.existsSync(p)) throw new Error('预设不存在：' + file);
  return p;
}
