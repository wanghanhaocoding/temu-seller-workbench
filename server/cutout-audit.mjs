/**
 * 抠图产物自检 —— 给每张出的图做一次体检
 *
 * 为什么要它：任务跑完只说明「豆包返回了一张图」，不代表这张图对。实测事故：比例选择器不生效，
 * 选了 2:3 出的却是 3:2 —— 系统标「已完成」，一直到人肉看图才发现，而错图会直接变成 SKU 图。
 *
 * 判据只留**能判准**的（判不准的宁可不说，也不制造假警报）：
 *   ① 解码      —— PNG 读得出来吗（读不出说明文件坏了）
 *   ② 宽高比    —— 与设定档位比对（容差 1.5%；豆包给固定像素档，不可能完全精确）
 *   ③ 空白图    —— 整张几乎全白 = 生成失败的空壳
 * 边框统计（透明比例 / 白底比例）只作**参考信息**记录，不参与判定：
 *   · 实测豆包出的是 RGB 白底图（没有 alpha），且抠图产物多是「满版印刷图」——
 *     图案本来就铺到边上，用「边框必须纯白」判会全员误报。
 *
 * 全程纯计算、不出网、不花钱。
 */

import fs from 'node:fs';
import path from 'node:path';
import { decodeOutputRgba, isOutputName, OUTPUT_EXTS } from './cutout-output.mjs';

export const AUDIT_FILE = process.env.CUTOUT_AUDIT_FILE
  ? path.resolve(process.env.CUTOUT_AUDIT_FILE)
  : path.resolve('data', 'cutout', 'audit.json');

/** 比例容差：既放过固定像素档的取整误差，又不放过 2:3↔3:2 这种真错 */
export const RATIO_TOL = 0.015;
/** 边框环宽（像素），只用于记录参考信息 */
const BORDER_PX = 2;
const ALPHA_OPAQUE = 32;
const WHITE_TOL = 12;
/** 空白图判据：采样像素里「接近纯白」的比例超过这个值 → 认为是空壳 */
const BLANK_RATIO = 0.995;
/** 最短边下限（px）。正常产物是 1280~1920，豆包偶发会返回 384x256 这种低清预览图；
 *  它的**比例是对的**，只查比例会放过去，但拿去印刷会糊。 */
const MIN_SHORT_SIDE = Number(process.env.CUTOUT_MIN_SHORT_SIDE) || 800;

/** '2:3' → 0.667；'自动'/空/非比例串 → null（调用方据此跳过比例相关逻辑） */
export const parseRatio = (r) => {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(r ?? '').trim());
  return m ? Number(m[1]) / Number(m[2]) : null;
};

/**
 * 体检单张产物。
 * @param {string} file 产物绝对路径（.jpg / .png，见 cutout-output.mjs）
 * @param {{ratio?:string}} [opt] 期望比例（'自动' / 空 → 跳过比例检查）
 * @returns {{ok:boolean, width:number|null, height:number|null, mode:string|null,
 *            info:object|null, issues:{code:string,message:string}[]}}
 */
export async function auditOutput(file, { ratio } = {}) {
  const issues = [];
  const r = { ok: true, width: null, height: null, mode: null, info: null, issues };
  if (!fs.existsSync(file)) {
    issues.push({ code: 'missing', message: '产物文件不存在' });
    r.ok = false;
    return r;
  }

  let img;
  try {
    img = await decodeOutputRgba(fs.readFileSync(file));
  } catch (e) {
    issues.push({ code: 'decode', message: '无法解析产物：' + String(e?.message ?? e) });
    r.ok = false;
    return r;
  }
  const { width: w, height: h, rgba } = img;
  r.width = w;
  r.height = h;
  r.mode = img.hasAlpha ? 'alpha' : 'white';

  // ① 宽高比
  const want = parseRatio(ratio);
  if (want) {
    const got = w / h;
    if (Math.abs(got - want) / want > RATIO_TOL) {
      issues.push({
        code: 'ratio',
        message: `比例不符：期望 ${ratio}（${want.toFixed(3)}），实际 ${w}×${h}（${got.toFixed(3)}）`,
      });
    }
  }

  // ② 最小分辨率。豆包偶发返回低清预览图（实测 384x256），比例可能完全正确，
  //    只查比例会静默放过 —— 这种图回填淘金、工厂印出来就是糊的。
  const shortSide = Math.min(w, h);
  if (shortSide < MIN_SHORT_SIDE) {
    issues.push({
      code: 'lowres',
      message: `分辨率过低：${w}×${h}，最短边 ${shortSide}px 小于 ${MIN_SHORT_SIDE}px（印刷会糊，建议重抠）`,
    });
  }

  // ② 空白图 + 边框参考信息（一次遍历，隔行采样控制在几千个点，2K 图也瞬间）
  const isNearWhite = (i) => rgba[i] >= 255 - WHITE_TOL && rgba[i + 1] >= 255 - WHITE_TOL && rgba[i + 2] >= 255 - WHITE_TOL;
  let sampled = 0; let whiteAll = 0;
  const stepPx = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
  for (let y = 0; y < h; y += stepPx) {
    for (let x = 0; x < w; x += stepPx) {
      sampled += 1;
      if (isNearWhite((y * w + x) * 4)) whiteAll += 1;
    }
  }
  const whiteAllRatio = sampled ? whiteAll / sampled : 0;
  if (whiteAllRatio >= BLANK_RATIO) {
    issues.push({ code: 'blank', message: `疑似空白图：${(whiteAllRatio * 100).toFixed(1)}% 的像素接近纯白（生成失败）` });
  }

  let border = 0; let transparent = 0; let borderWhite = 0;
  const visit = (x, y) => {
    const i = (y * w + x) * 4;
    border += 1;
    if (rgba[i + 3] < ALPHA_OPAQUE) { transparent += 1; return; }
    if (isNearWhite(i)) borderWhite += 1;
  };
  for (let y = 0; y < h; y += 1) {
    for (let d = 0; d < BORDER_PX; d += 1) { visit(d, y); visit(w - 1 - d, y); }
  }
  for (let x = BORDER_PX; x < w - BORDER_PX; x += 1) {
    for (let d = 0; d < BORDER_PX; d += 1) { visit(x, d); visit(x, h - 1 - d); }
  }
  const opaque = border - transparent;
  r.info = {
    hasAlpha: img.hasAlpha,
    borderTransparentRatio: border ? Number((transparent / border).toFixed(3)) : null,
    borderWhiteRatio: opaque ? Number((borderWhite / opaque).toFixed(3)) : null,
    whiteRatio: Number(whiteAllRatio.toFixed(3)),
  };

  r.ok = issues.length === 0;
  return r;
}

/* ── 结果落盘：产物一多不可能每次现算（解码一张 2K PNG 要几十毫秒） ───────── */

export function loadAudit() {
  try {
    const j = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
    return { updatedAt: j?.updatedAt ?? null, items: j?.items && typeof j.items === 'object' ? j.items : {} };
  } catch {
    return { updatedAt: null, items: {} };
  }
}

export function saveAudit(items) {
  fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true });
  fs.writeFileSync(AUDIT_FILE, JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2));
}

/** 记一条（生成后立刻写，页面不用等全量扫描） */
export function recordAudit(stem, result) {
  const reg = loadAudit();
  reg.items[stem] = { ...result, at: new Date().toISOString() };
  saveAudit(reg.items);
  return reg.items[stem];
}

/**
 * 全量重扫产物目录（历史产物靠它才看得见问题）。
 * @param {string} outDir
 * @param {(stem:string)=>string|null} ratioOf 取该图设定的比例（'自动' 视为不检查）
 */
export async function auditDir(outDir, ratioOf) {
  const abs = path.resolve(outDir);
  const items = {};
  let checked = 0;
  let failed = 0;
  if (fs.existsSync(abs)) {
    // 同主干 .jpg / .png 都在时只查 .jpg（与「找产物」的优先级一致）
    const files = fs.readdirSync(abs).filter(isOutputName)
      .sort((a, b) => OUTPUT_EXTS.indexOf(path.extname(a).toLowerCase()) - OUTPUT_EXTS.indexOf(path.extname(b).toLowerCase()));
    const seen = new Set();
    for (const f of files) {
      const stem = path.basename(f, path.extname(f));
      if (seen.has(stem)) continue;
      seen.add(stem);
      // 加宽过的产物按加宽前原图（.nobleed/）查比例：加宽本身就会让比例偏离档位，不能算不合格
      const pre = ['.jpg', '.png'].map((e) => path.join(abs, '.nobleed', stem + e)).find((p) => fs.existsSync(p));
      const res = await auditOutput(pre ?? path.join(abs, f), { ratio: ratioOf ? ratioOf(stem) : null });
      items[stem] = { ...res, at: new Date().toISOString() };
      checked += 1;
      if (!res.ok) failed += 1;
    }
  }
  saveAudit(items);
  return { checked, failed, items };
}
