/**
 * 透视校正（单应变换）的确定性验证 —— 纯数学，不碰浏览器、不联网
 *
 * 分两层，因为「往返能对上」单独看是有循环论证风险的（正反都用同一套求解器，
 * 求解器错得一致就也能对上）。所以先用两条**不依赖求解器**的性质把地基钉死：
 *
 *   D 校正器契约：输出图的四个角，必须等于源图上那四个角的像素
 *   E 直线不变性：源图上的一条直线，校正后必须还是直线（投影变换的数学性质）
 *
 * 再用往返证明它真的能撤销一个透视拍摄：
 *   F 造图案 → 用独立的正渲染器斜投到四边形上 → 按那 4 个角拉平 → 比对原图案
 *
 *   node scripts/verify-warp.mjs
 */
import {
  applyH, invertHomography, orderCorners, solveHomography, suggestSize, warpQuad,
} from '../src/utils/warp.js';

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${extra ? ` — ${extra}` : ''}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const r2 = (v) => Math.round(v * 100) / 100;

const mk = (w, h, fill = [255, 255, 255]) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = fill[0]; d[i + 1] = fill[1]; d[i + 2] = fill[2]; d[i + 3] = 255;
  }
  return d;
};
const put = (d, w, x, y, [r, g, b]) => {
  if (x < 0 || y < 0) return;
  const i = (y * w + x) * 4;
  if (i < 0 || i + 3 >= d.length) return;
  d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
};
const get = (d, w, x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const isColor = (c, t, tol = 40) => Math.abs(c[0] - t[0]) < tol && Math.abs(c[1] - t[1]) < tol && Math.abs(c[2] - t[2]) < tol;

/** 双线性采样（给下面的正渲染器用；与 warp.js 的那份是独立写的） */
function sampleBilinear(d, w, h, sx, sy) {
  const x0 = Math.min(Math.max(Math.floor(sx), 0), w - 1);
  const y0 = Math.min(Math.max(Math.floor(sy), 0), h - 1);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = sx - x0;
  const fy = sy - y0;
  const out = [0, 0, 0, 255];
  for (let c = 0; c < 3; c++) {
    const top = d[(y0 * w + x0) * 4 + c] + (d[(y0 * w + x1) * 4 + c] - d[(y0 * w + x0) * 4 + c]) * fx;
    const bot = d[(y1 * w + x0) * 4 + c] + (d[(y1 * w + x1) * 4 + c] - d[(y1 * w + x0) * 4 + c]) * fx;
    out[c] = top + (bot - top) * fy;
  }
  return out;
}

/**
 * 正渲染器：把一块平面图案斜着「拍」进一张画布上的四边形里 —— 校正的逆过程。
 * 故意独立写一份（构图用 invertHomography + 逐像素逆映射），
 * 免得测试变成「用同一个错函数验证它自己」。
 */
function renderIntoQuad(pattern, PW, PH, quad, outW, outH) {
  const [tl, tr, br, bl] = orderCorners(quad);
  const fwd = solveHomography([{ x: 0, y: 0 }, { x: PW, y: 0 }, { x: PW, y: PH }, { x: 0, y: PH }], [tl, tr, br, bl]);
  const back = invertHomography(fwd);
  const out = mk(outW, outH, [255, 255, 255]);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const p = applyH(back, x + 0.5, y + 0.5);
      const sx = p.x - 0.5;
      const sy = p.y - 0.5;
      if (!(sx >= 0 && sy >= 0 && sx <= PW - 1 && sy <= PH - 1)) continue; // 四边形外留白
      const c = sampleBilinear(pattern, PW, PH, sx, sy);
      const i = (y * outW + x) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = 255;
    }
  }
  return { data: out, width: outW, height: outH };
}

const meanAbsErr = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};

/** 某一列上「最红」的像素 y —— 用来量红带的位置 */
function redRowAt(d, w, h, x) {
  let bestY = -1;
  let best = -1e9;
  for (let y = 0; y < h; y++) {
    const i = (y * w + x) * 4;
    const score = d[i] - (d[i + 1] + d[i + 2]) / 2;
    if (score > best) { best = score; bestY = y; }
  }
  return bestY;
}

// ── A. 角点排序：顺序任意都得归一 ───────────────────────
console.log('=== A. 角点排序（用户点的顺序是任意的）===');
const rect = [{ x: 10, y: 20 }, { x: 210, y: 20 }, { x: 210, y: 120 }, { x: 10, y: 120 }];
const want = '10,20|210,20|210,120|10,120';
const key = (ps) => ps.map((p) => `${p.x},${p.y}`).join('|');

let allSame = true;
let perms = 0;
(function permute(arr, cur = []) {
  if (!arr.length) {
    perms++;
    if (key(orderCorners(cur)) !== want) allSame = false;
    return;
  }
  arr.forEach((p, i) => permute([...arr.slice(0, i), ...arr.slice(i + 1)], [...cur, p]));
})(rect);
assertOk('24 种点选顺序全部归一到 左上/右上/右下/左下', allSame && perms === 24, `${perms} 种`);
assertOk('逆序也能归一', key(orderCorners([rect[3], rect[2], rect[1], rect[0]])) === want);
const skewQuad = [{ x: 40, y: 60 }, { x: 300, y: 20 }, { x: 340, y: 200 }, { x: 60, y: 260 }];
assertOk('斜四边形同样归一（不是只认正矩形）',
  key(orderCorners([skewQuad[2], skewQuad[0], skewQuad[3], skewQuad[1]])) === key(orderCorners(skewQuad)));
assertOk('点数不对直接报错', (() => {
  try { orderCorners([{ x: 0, y: 0 }]); return false; } catch { return true; }
})());

// ── B/C. 单应矩阵与求逆 ─────────────────────────────────
console.log('\n=== B. 单应矩阵 ===');
const srcQ = [{ x: 12, y: 34 }, { x: 260, y: 18 }, { x: 300, y: 190 }, { x: 30, y: 210 }];
const dstQ = [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }];
const H = solveHomography(srcQ, dstQ);
assertOk('解得出矩阵', Array.isArray(H) && H.length === 9 && H[8] === 1);
let maxMiss = 0;
srcQ.forEach((p, i) => {
  const m = applyH(H, p.x, p.y);
  maxMiss = Math.max(maxMiss, Math.abs(m.x - dstQ[i].x), Math.abs(m.y - dstQ[i].y));
});
assertOk('4 个角点都被映射到位（残差 < 1e-9）', maxMiss < 1e-9, `最大 ${maxMiss.toExponential(2)}`);
assertOk('退化检测确实在做回代验算（三点共线的四边形被拒）',
  solveHomography([{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 100 }, { x: 0, y: 100 }], dstQ) === null);
assertOk('四点全共线被拒', solveHomography(
  [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }], dstQ,
) === null);
assertOk('两点重合被拒', solveHomography(
  [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 50, y: 80 }, { x: 10, y: 90 }], dstQ,
) === null);

console.log('\n=== C. 矩阵求逆 ===');
const Hinv = invertHomography(H);
assertOk('可求逆', Array.isArray(Hinv));
let invMiss = 0;
[[37, 41], [200, 150], [399, 299], [0, 0]].forEach(([x, y]) => {
  const f = applyH(H, x, y);
  const bk = applyH(Hinv, f.x, f.y);
  invMiss = Math.max(invMiss, Math.abs(bk.x - x), Math.abs(bk.y - y));
});
assertOk('H 与 H⁻¹ 复合回原点（误差 < 1e-9）', invMiss < 1e-9, `最大 ${invMiss.toExponential(2)}`);

// ── D. 校正器契约：输出四角 == 源图四角像素 ──────────────
console.log('\n=== D. 校正器契约（不依赖求解器的一条硬性质）===');
const SW = 400;
const SH = 300;
const corners = [
  { x: 80, y: 70, c: [255, 0, 0] },     // 左上 红
  { x: 330, y: 40, c: [0, 200, 0] },    // 右上 绿
  { x: 350, y: 250, c: [0, 0, 255] },   // 右下 蓝
  { x: 60, y: 270, c: [255, 0, 255] },  // 左下 洋红
];
const srcImg = mk(SW, SH, [255, 255, 255]);
for (const { x, y, c } of corners) {
  for (let dy = -14; dy <= 14; dy++) for (let dx = -14; dx <= 14; dx++) put(srcImg, SW, x + dx, y + dy, c);
}
const flat = warpQuad(srcImg, SW, SH, corners.map(({ x, y }) => ({ x, y })), 300, 200);
const at = [
  [1, 1, corners[0].c, '左上'],
  [298, 1, corners[1].c, '右上'],
  [298, 198, corners[2].c, '右下'],
  [1, 198, corners[3].c, '左下'],
];
for (const [x, y, c, name] of at) {
  assertOk(`输出${name}角取到的就是源图${name}角的颜色`, isColor(get(flat.data, 300, x, y), c),
    `${get(flat.data, 300, x, y).join(',')} vs ${c.join(',')}`);
}

// ── E. 直线不变性：投影变换必须把直线映成直线 ────────────
console.log('\n=== E. 直线不变性（把「斜的就该拉直」量出来）===');
const lineImg = mk(SW, SH, [255, 255, 255]);
// 在四边形内部画一条缓斜的直线（每列一个点，避免一列多个点）
const linePts = [];
for (let x = 90; x <= 340; x++) {
  const y = Math.round(110 + (x - 90) * 0.18);
  linePts.push([x, y]);
  for (let d = -1; d <= 1; d++) put(lineImg, SW, x, y + d, [255, 0, 0]);
}
// 源图上这条线是**直的**，但它在斜拍下会被投影成曲线 —— 先看是不是真的这样
const photoLine = renderIntoQuad(lineImg, SW, SH, corners.map(({ x, y }) => ({ x, y })), 500, 380);
function maxLineResidual(d, w, h, xFrom, xTo) {
  const pts = [];
  for (let x = xFrom; x <= xTo; x++) {
    const y = redRowAt(d, w, h, x);
    if (y >= 0) pts.push([x, y]);
  }
  if (pts.length < 10) return { res: Infinity, n: pts.length };
  const n = pts.length;
  const sx = pts.reduce((s, p) => s + p[0], 0) / n;
  const sy = pts.reduce((s, p) => s + p[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) { num += (x - sx) * (y - sy); den += (x - sx) ** 2; }
  const k = num / den;
  return { res: Math.max(...pts.map(([x, y]) => Math.abs(y - (sy + k * (x - sx))))), n };
}
const recLine = warpQuad(photoLine.data, 500, 380, corners.map(({ x, y }) => ({ x, y })), SW, SH);
const lineRes = maxLineResidual(recLine.data, SW, SH, 120, 310);
assertOk('校正后那条线回到直线（偏离 ≤ 1.5px）', lineRes.res <= 1.5, `最大偏离 ${r2(lineRes.res)}px，用了 ${lineRes.n} 列`);
assertOk('（对照）斜拍图上同一条线不再是直线', (() => {
  const photoRes = maxLineResidual(photoLine.data, 500, 380, 150, 400);
  return photoRes.res > lineRes.res;
})(), '斜拍图上它是弯的 —— 说明上面那条断言不是空测试');

// ── F. 往返：斜拍图 → 拉平 ──────────────────────────────
console.log('\n=== F. 往返：把斜拍的图案拉回原样 ===');
const PW = 200;
const PH = 100;
const pattern = mk(PW, PH, [255, 255, 255]);
for (let y = 0; y < PH; y++) {
  for (let x = 0; x < PW; x++) {
    const red = y >= 45 && y < 55;
    const blue = x >= 95 && x < 105;
    if (red && blue) put(pattern, PW, x, y, [128, 0, 128]);
    else if (red) put(pattern, PW, x, y, [255, 0, 0]);
    else if (blue) put(pattern, PW, x, y, [0, 0, 255]);
  }
}
const photoQuad = [{ x: 70, y: 60 }, { x: 420, y: 30 }, { x: 450, y: 300 }, { x: 40, y: 330 }];
const photo = renderIntoQuad(pattern, PW, PH, photoQuad, 480, 360);

const photoRed = [120, 240, 360].map((x) => redRowAt(photo.data, 480, 360, x));
const photoSlant = Math.max(...photoRed) - Math.min(...photoRed);
assertOk('假实拍图确实是斜的（红带各列高度差 > 8px）', photoSlant > 8, `高度差 ${photoSlant}px`);

const rec = warpQuad(photo.data, 480, 360, photoQuad, PW, PH);
const recRed = [40, 100, 160].map((x) => redRowAt(rec.data, PW, PH, x));
assertOk('拉平后红带回到水平（各列高度差 ≤ 2px）',
  Math.max(...recRed) - Math.min(...recRed) <= 2, `位置 ${recRed.join('/')}`);

// 量色带位置的基准必须是**同一个量法**：redRowAt 返回的是色带上沿而不是中心。
// 差 ≤1px 即可 —— 剩下那不到 1px 是双线性在硬边上的必然模糊，不是错位
// （整幅图的平均色差 0.64/255 也说明没有整体偏移；真有 4px 偏移时它会到十几）。
const patRed = [40, 100, 160].map((x) => redRowAt(pattern, PW, PH, x));
assertOk('红带回到与图案一致的位置（与图案同尺子量，差 ≤1px）',
  recRed.every((y, i) => Math.abs(y - patRed[i]) <= 1), `恢复 ${recRed.join('/')} vs 图案 ${patRed.join('/')}`);

const colOfBlue = (d, y) => {
  let bestX = -1;
  let best = -1e9;
  for (let x = 0; x < PW; x++) {
    const i = (y * PW + x) * 4;
    const s = d[i + 2] - (d[i] + d[i + 1]) / 2;
    if (s > best) { best = s; bestX = x; }
  }
  return bestX;
};
const recBlue = [25, 50, 75].map((y) => colOfBlue(rec.data, y));
const patBlue = [25, 50, 75].map((y) => colOfBlue(pattern, y));
assertOk('蓝带回到垂直且落在与图案一致的位置',
  Math.max(...recBlue) - Math.min(...recBlue) <= 2 && recBlue.every((x, i) => Math.abs(x - patBlue[i]) <= 1),
  `恢复 ${recBlue.join('/')} vs 图案 ${patBlue.join('/')}`);

const err = meanAbsErr(rec.data, pattern);
assertOk('整幅图与原图案的平均色差很小（< 8/255）', err < 8, `平均差 ${r2(err)}/255`);

// 证伪对照：角点故意点错，应当明显更差 —— 否则上面的断言都是空测试
const wrongQuad = [{ x: 90, y: 80 }, { x: 400, y: 50 }, { x: 430, y: 280 }, { x: 60, y: 310 }];
const wrongErr = meanAbsErr(warpQuad(photo.data, 480, 360, wrongQuad, PW, PH).data, pattern);
assertOk('角点点错了明显更差（证伪对照）', wrongErr > err * 1.2, `错 ${r2(wrongErr)} vs 对 ${r2(err)}`);

// ── G. 恒等变换必须逐像素精确 ───────────────────────────
console.log('\n=== G. 恒等变换 ===');
assertOk('不缩放时逐像素完全一致（像素中心不能偏半格）',
  meanAbsErr(warpQuad(pattern, PW, PH, [
    { x: 0, y: 0 }, { x: PW, y: 0 }, { x: PW, y: PH }, { x: 0, y: PH },
  ], PW, PH).data, pattern) === 0);

// ── H. 输出尺寸与边界 ───────────────────────────────────
console.log('\n=== H. 尺寸与边界 ===');
const s1 = suggestSize(rect);
assertOk('正矩形按实际边长给尺寸', s1.w === 200 && s1.h === 100, `${s1.w}x${s1.h}`);
const s2 = suggestSize(srcQ);
assertOk('斜四边形给正尺寸且不凭空放大（介于真实边长与斜边长度之间）',
  s2.w >= 200 && s2.h >= 100 && s2.w < 600, `${s2.w}x${s2.h}`);
assertOk('退化角点会抛错而不是产出静默畸变的图', (() => {
  try {
    warpQuad(pattern, PW, PH, [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 100 }, { x: 0, y: 100 }], 100, 100);
    return false;
  } catch { return true; }
})());
assertOk('非正整数输出尺寸会抛错', (() => {
  try { warpQuad(pattern, PW, PH, rect, 0, 100); return false; } catch { return true; }
})());
assertOk('输出尺寸与通道数正确', (() => {
  const o = warpQuad(pattern, PW, PH, rect, 64, 32);
  return o.width === 64 && o.height === 32 && o.data.length === 64 * 32 * 4;
})());
assertOk('角点越界时用边缘像素兜住，不产生空洞、alpha 不塌',
  (() => {
    const o = warpQuad(pattern, PW, PH, [
      { x: -50, y: -50 }, { x: 250, y: -50 }, { x: 250, y: 150 }, { x: -50, y: 150 },
    ], 40, 40);
    for (let i = 3; i < o.data.length; i += 4) if (o.data[i] !== 255) return false;
    return true;
  })());
assertOk('小尺寸四边形也判得准（残差容差随坐标量级缩放）', (() => {
  const tiny = solveHomography([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }], dstQ);
  if (!tiny) return false;
  return near(applyH(tiny, 4, 3).x, 400, 1e-6) && near(applyH(tiny, 4, 3).y, 300, 1e-6);
})());

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 ? 0 : 1);
