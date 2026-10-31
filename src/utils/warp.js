/**
 * 透视校正（单应变换）—— 纯数学，零依赖，可单独测试
 *
 * 为什么这里不用生成式模型：见 docs/FEATURES-OUR-TOOL.md §3.7.1。
 * 要的是「把原图的图案原样搬运到一张平的画布上」，而生成式模型只会「重画」，
 * 逐像素保真在它的能力之外。所以这件事只能靠几何变换。
 *
 * 三个纯函数：
 *   orderCorners      把用户点的 4 个角排成 左上/右上/右下/左下（点的顺序是任意的）
 *   solveHomography   求 3x3 单应矩阵（8 个未知数，高斯消元 + 部分主元）
 *   warpQuad          按单应矩阵做逆映射采样（双线性插值），得到拉平的像素
 *
 * 全部不碰 DOM / canvas —— canvas 只是取像素和回写的管道，数学在这里，
 * 于是可以在 node 里直接跑往返测试（造一张透视畸变的图，再验证能还原）。
 */

/** 高斯消元解 n 元线性方程组 Ax=b。奇异（退化四边形）返回 null，让调用方去报错 */
function solveLinear(A, b) {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    // 部分主元：不做的话，角点接近水平/垂直时会因除小数而失稳
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    }
    if (Math.abs(m[piv][col]) < 1e-12) return null;
    if (piv !== col) [m[piv], m[col]] = [m[col], m[piv]];

    const d = m[col][col];
    for (let c = col; c <= n; c++) m[col][c] /= d;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (!f) continue;
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row) => row[n]);
}

/**
 * 把 4 个点排成 左上 / 右上 / 右下 / 左下。
 * 点的顺序完全任意（顺时针、逆时针、从哪个角开始都行）—— 否则用户点错顺序就白拉一次。
 * @param {Array<{x:number,y:number}>} pts
 */
export function orderCorners(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) throw new Error('需要正好 4 个点');
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;

  // 按绕质心的角度排序 → 得到一个环序（起点任意、方向任意）
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );

  // 从最靠左上（x+y 最小）的那个点起头
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    const k = p.x + p.y;
    if (k < best) { best = k; start = i; }
  });
  const seq = [...sorted.slice(start), ...sorted.slice(0, start)];

  // 环序可能是反的：左上之后应该跟着「右上」（x 更大）。
  // 若第二点反而比第四点更靠左，说明整圈方向反了，把 1..3 倒过来。
  if (seq[1].x < seq[3].x) {
    return [seq[0], ...seq.slice(1).reverse()];
  }
  return seq;
}

/**
 * 求把 src 的 4 点映射到 dst 的 4 点的单应矩阵。
 * 对应关系 (x,y) → (u,v)：
 *   u = (h0·x + h1·y + h2) / (h6·x + h7·y + 1)
 *   v = (h3·x + h4·y + h5) / (h6·x + h7·y + 1)
 *
 * 解完会**回代验算**：只要有一个角点没被映射到位，就当退化处理返回 null。
 * 光看消元时的主元不够 —— 三个点共线那种四边形，消元能「解」出一个数值垃圾，
 * 而它拉出来的图是静默畸变的，比直接报错难查得多。
 *
 * @returns {number[]|null} 长度 9 的 3x3 行主序矩阵；退化时返回 null
 */
export function solveHomography(src, dst) {
  if (src.length !== 4 || dst.length !== 4) throw new Error('src/dst 都必须是 4 个点');
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h) return null;
  const H = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];

  // 回代验算：容差按坐标量级相对化，避免大图上过严/小图上过松
  const scale = Math.max(1, ...src.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]),
    ...dst.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]));
  for (let i = 0; i < 4; i++) {
    const m = applyH(H, src[i].x, src[i].y);
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return null;
    if (Math.hypot(m.x - dst[i].x, m.y - dst[i].y) > 1e-6 * scale) return null;
  }
  return H;
}

/** 3x3 单应矩阵求逆（列表 9 个数，行主序）。行列式近 0 返回 null */
export function invertHomography(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [
    (e * i - f * h) * k, (c * h - b * i) * k, (b * f - c * e) * k,
    (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k,
    (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k,
  ];
}

/** 用单应矩阵把一个点映射过去 */
export function applyH(H, x, y) {
  const d = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / d,
    y: (H[3] * x + H[4] * y + H[5]) / d,
  };
}

/**
 * 由四个角估算拉平后的像素尺寸：取对边长度的较大值，于是**不会凭空放大** ——
 * 原图在这个角度下每单位长度有几个像素，展平后还是几个。
 * @returns {{w:number,h:number}}
 */
export function suggestSize(quad) {
  const [tl, tr, br, bl] = orderCorners(quad);
  const len = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const w = Math.max(len(tl, tr), len(bl, br));
  const h = Math.max(len(tl, bl), len(tr, br));
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

/**
 * 把 src 图像里 quad 围出的那块区域，拉平成 outW×outH 的图像。
 * 做的是**逆映射**：遍历目标像素 → 反算它在源图里的位置 → 双线性插值取色。
 * （正映射会在目标上留下没被写到的空洞，逆映射不会。）
 *
 * @param {Uint8ClampedArray} src 源像素 RGBA
 * @param {number} sw 源宽
 * @param {number} sh 源高
 * @param {Array<{x:number,y:number}>} quad 源图上 4 个角（顺序任意）
 * @param {number} outW 目标宽
 * @param {number} outH 目标高
 * @returns {{data:Uint8ClampedArray,width:number,height:number}}
 */
export function warpQuad(src, sw, sh, quad, outW, outH) {
  if (!Number.isInteger(outW) || !Number.isInteger(outH) || outW < 1 || outH < 1) {
    throw new Error('输出尺寸必须是正整数');
  }
  const [tl, tr, br, bl] = orderCorners(quad);
  // 目标矩形 → 源四边形。这样目标每个像素都能直接算出源坐标。
  const H = solveHomography(
    [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }],
    [tl, tr, br, bl],
  );
  if (!H) throw new Error('四个角退化（有重合或共线），无法展平');

  const out = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      // 用像素中心（+0.5），否则整幅图会偏半个像素
      const p = applyH(H, x + 0.5, y + 0.5);

      // 边界夹取：落在源图外的采样点用边缘像素兜住
      let sx = p.x - 0.5;
      let sy = p.y - 0.5;
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
      sx = Math.min(Math.max(sx, 0), sw - 1);
      sy = Math.min(Math.max(sy, 0), sh - 1);

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, sw - 1);
      const y1 = Math.min(y0 + 1, sh - 1);
      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (y * outW + x) * 4;

      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
    }
  }
  return { data: out, width: outW, height: outH };
}
