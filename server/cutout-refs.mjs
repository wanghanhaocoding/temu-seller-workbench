/**
 * 每张首图的「自定义参考图」——给 Codex 反推和豆包出图多喂几张
 *
 * 为什么需要：拉回来的首图常常只拍到商品一面，被遮挡的结构（背面/侧面/内里/提手接口）
 * 反推不出来，豆包只能靠猜，出图大概率要重抠。人工补 1~2 张同商品的其它角度后，
 * Codex 能看全（反推提示词更准），豆包也能照着补全被遮的部分，通常一次过。
 *
 * 存储：`data/cutout/refs/<首图主干>/NN-<安全文件名>.<ext>`。
 * 不建索引 —— 目录本身即台账，与 ratios.json 一样以「首图主干」为主键
 * （产物命名也按主干走，见 cutout-task.mjs）。
 */

import fs from 'node:fs';
import path from 'node:path';

export const REF_ROOT = process.env.CUTOUT_REF_DIR
  ? path.resolve(process.env.CUTOUT_REF_DIR)
  : path.resolve('data', 'cutout', 'refs');

/** 每张首图最多额外补几张（加上首图本身 = 5 张参考图）。豆包单条消息附图有上限，别贪多。 */
export const MAX_REF_PER_IMAGE = 4;
export const MAX_REF_BYTES = 30 * 1024 * 1024;

const EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

/** 主干名会直接进目录名：只留安全字符，防 `../` 之类的路径穿越 */
export function safeStem(stem) {
  return String(stem ?? '').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(0, 80);
}

export function refDirFor(stem) {
  return path.join(REF_ROOT, safeStem(stem));
}

/** 该首图已挂的额外参考图（按文件名排序 → 顺序稳定，反推/出图的可复现性依赖它） */
export function listRefs(stem) {
  const dir = refDirFor(stem);
  if (!fs.existsSync(dir)) return [];
  const safe = safeStem(stem);
  return fs.readdirSync(dir)
    .filter((f) => EXTS.has(path.extname(f).toLowerCase()))
    .sort()
    .map((f) => ({
      file: f,
      path: path.join(dir, f),
      url: '/api/cutout/ref?stem=' + encodeURIComponent(safe) + '&file=' + encodeURIComponent(f),
    }));
}

/** 给 Codex / 豆包用的本地绝对路径清单 */
export function refPaths(stem) {
  return listRefs(stem).map((r) => r.path);
}

export function saveRef(stem, filename, buf) {
  const ext = path.extname(String(filename ?? '')).toLowerCase();
  if (!EXTS.has(ext)) throw new Error('不支持的图片格式：' + (ext || '(无扩展名)') + '（支持 jpg/png/webp/bmp）');
  if (!buf || !buf.length) throw new Error('参考图内容为空');
  if (buf.length > MAX_REF_BYTES) throw new Error('参考图超过 ' + Math.round(MAX_REF_BYTES / 1048576) + 'MB 上限');

  const cur = listRefs(stem);
  if (cur.length >= MAX_REF_PER_IMAGE) {
    throw new Error('每张首图最多再补 ' + MAX_REF_PER_IMAGE + ' 张参考图（当前已有 ' + cur.length + ' 张）');
  }

  const dir = refDirFor(stem);
  fs.mkdirSync(dir, { recursive: true });
  const seq = String(cur.length + 1).padStart(2, '0');
  const base = safeStem(path.basename(String(filename), ext)).slice(0, 40) || 'ref';
  let name = seq + '-' + base + ext;
  let n = 1;
  while (fs.existsSync(path.join(dir, name))) name = seq + '-' + base + '-' + (n++) + ext;
  fs.writeFileSync(path.join(dir, name), buf);
  return { ok: true, stem: safeStem(stem), file: name, bytes: buf.length };
}

export function removeRef(stem, file) {
  const dir = refDirFor(stem);
  const name = path.basename(String(file ?? ''));
  const target = path.join(dir, name);
  // 双保险：basename 已去掉目录部分，再确认落点确实在该主干的目录下
  if (!target.startsWith(dir + path.sep)) throw new Error('非法文件名：' + file);
  if (!fs.existsSync(target)) return { ok: false, removed: 0 };
  fs.unlinkSync(target);
  return { ok: true, removed: 1 };
}

/** 首图被删/换掉时连带清理（避免 refs 目录里留孤儿） */
export function clearRefs(stem) {
  const dir = refDirFor(stem);
  if (!fs.existsSync(dir)) return { removed: 0 };
  let removed = 0;
  for (const r of listRefs(stem)) {
    try { fs.unlinkSync(r.path); removed += 1; } catch { /* 被占用就留着，下次再说 */ }
  }
  try { fs.rmdirSync(dir); } catch { /* 非空/被占用都无所谓 */ }
  return { removed };
}
