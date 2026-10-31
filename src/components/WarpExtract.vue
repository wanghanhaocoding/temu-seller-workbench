<template>
  <div class="we">
    <div class="we-hint">
      把商品实拍图的**四个角**依次点出来（顺序随意，可以拖动已放下的点微调）——
      这是几何变换，不是「重画」，所以图上的文字、花纹、细节会**逐像素原样保留**。
      不调模型、不花配额、不联网。
    </div>

    <!-- 还没选图 -->
    <div
      v-if="!imgUrl"
      class="we-drop"
      :class="{ dragging }"
      @dragenter.prevent="dragOn"
      @dragover.prevent
      @dragleave.prevent="dragOff"
      @drop.prevent="onDrop"
    >
      <div class="we-drop-text">
        {{ dragging ? '松手即载入' : '把商品实拍图拖到这里，或' }}
        <a-upload
          v-model:file-list="pickList"
          :show-upload-list="false"
          accept="image/png,image/jpeg,image/webp,image/bmp"
          :before-upload="onPick"
        >
          <a-button size="small" type="primary">选择图片</a-button>
        </a-upload>
      </div>
    </div>

    <template v-else>
      <div class="we-toolbar">
        <a-space size="small" wrap>
          <a-button size="small" :disabled="!points.length" @click="undoPoint">撤销上一个点</a-button>
          <a-button size="small" :disabled="!points.length" @click="clearPoints">重来</a-button>
          <a-upload
            v-model:file-list="pickList"
            :show-upload-list="false"
            accept="image/png,image/jpeg,image/webp,image/bmp"
            :before-upload="onPick"
          >
            <a-button size="small">换一张</a-button>
          </a-upload>
          <span class="dim">
            {{ natW }}×{{ natH }}　已点 {{ points.length }}/4
          </span>
        </a-space>
      </div>

      <!-- 取景台：img 负责显示（CSS 缩放到容器宽），SVG 覆盖层用 viewBox 直接吃原图坐标，
           于是标记点的坐标不需要任何缩放换算 —— 少一处能算错的地方 -->
      <div class="we-stage">
        <img :src="imgUrl" class="we-photo" alt="商品实拍图" draggable="false" />
        <svg
          class="we-overlay"
          :viewBox="`0 0 ${natW} ${natH}`"
          preserveAspectRatio="none"
          @pointerdown="onDown"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
          @pointerleave="onUp"
        >
          <polygon v-if="points.length >= 2" :points="polygon" class="we-poly" />
          <g v-for="(p, i) in points" :key="i">
            <circle :cx="p.x" :cy="p.y" :r="markerR" class="we-dot" :class="{ active: dragIndex === i }" />
            <text :x="p.x" :y="p.y" class="we-num" :style="{ fontSize: markerR * 1.5 }">{{ i + 1 }}</text>
          </g>
        </svg>
      </div>

      <!-- 放大镜：角点精度直接决定成品质量，1 CSS px 在大图上可能是 5 个原图像素 -->
      <canvas v-show="loupe.show" ref="loupeRef" class="we-loupe" :style="{ left: `${loupe.x}px`, top: `${loupe.y}px` }" />

      <div class="we-out">
        <a-space size="small" wrap align="center">
          <span class="dim">输出尺寸</span>
          <a-input-number v-model:value="outW" size="small" :min="16" :max="8192" :step="32" style="width: 96px" />
          <span class="dim">×</span>
          <a-input-number v-model:value="outH" size="small" :min="16" :max="8192" :step="32" style="width: 96px" />
          <a-button size="small" :disabled="points.length !== 4" @click="autoSize">按角点重新估算</a-button>
          <a-button size="small" type="primary" :loading="busy" :disabled="points.length !== 4" @click="run">
            展平
          </a-button>
        </a-space>
        <div v-if="sizeWarn" class="warn">{{ sizeWarn }}</div>
      </div>

      <div v-if="resultUrl" class="we-result">
        <div class="we-result-head">
          <span>展平结果</span>
          <span class="dim">{{ resultW }}×{{ resultH }}　{{ humanBytes(resultBytes) }}</span>
          <a-space size="small" style="margin-left: auto">
            <a-button size="small" @click="download">下载 PNG</a-button>
            <a-button size="small" :loading="savingRef" @click="asRef">设为参考图</a-button>
          </a-space>
        </div>
        <div class="we-result-box">
          <img :src="resultUrl" alt="展平结果" />
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { uploadSensenovaRef } from '@/api/temu';
import { orderCorners, suggestSize, warpQuad } from '@/utils/warp';

const MAX_OUT_PIXELS = 40e6; // 一次展平的像素上限：再大主线程会卡住，且内存吃不消

const pickList = ref([]);
const imgUrl = ref('');
const natW = ref(0);
const natH = ref(0);
const points = ref([]);
const dragIndex = ref(-1);
const dragging = ref(false);
const busy = ref(false);
const savingRef = ref(false);
const outW = ref(2048);
const outH = ref(1280);
const resultUrl = ref('');
const resultW = ref(0);
const resultH = ref(0);
const resultBlob = ref(null);
const resultBytes = ref(0);
const loupeRef = ref(null);
const loupe = reactive({ show: false, x: 0, y: 0 });

let imgEl = null;
let dragDepth = 0;

/** 标记半径按图宽取，保证在大图上看得见、在小图上不过分 */
const markerR = computed(() => Math.max(4, natW.value / 160));
const polygon = computed(() => points.value.map((p) => `${p.x},${p.y}`).join(' '));
const sizePixels = computed(() => outW.value * outH.value);

const sizeWarn = computed(() => {
  if (points.value.length !== 4) return '';
  if (sizePixels.value > MAX_OUT_PIXELS) {
    return `输出 ${(sizePixels.value / 1e6).toFixed(0)} 百万像素，超过上限 ${MAX_OUT_PIXELS / 1e6} 百万 —— 展平会卡住甚至崩页面，请调小。`;
  }
  // 展平后的真实像素密度：角点围出的区域在源图上本来有多少像素
  const s = suggestSize(points.value);
  if (outW.value > s.w * 1.2 || outH.value > s.h * 1.2) {
    return `输出比原图那块区域（约 ${s.w}×${s.h}）还大 —— 几何展平**不会**凭空增加细节，放大只是插值。要更清晰得拍到更高分辨率的原图。`;
  }
  return '';
});

const humanBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.round(n / 1024)}KB`);

function revokeResult() {
  if (resultUrl.value) URL.revokeObjectURL(resultUrl.value);
  resultUrl.value = '';
  resultBlob.value = null;
  resultBytes.value = 0;
  resultW.value = 0;
  resultH.value = 0;
}

/* ── 载入图片 ─────────────────────────────────────────── */
function dragOn() { dragDepth += 1; dragging.value = true; }
function dragOff() { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dragging.value = false; }

async function onDrop(e) {
  dragDepth = 0;
  dragging.value = false;
  const f = [...(e.dataTransfer?.files ?? [])].find((x) => /^image\//.test(x.type ?? '') || /\.(png|jpe?g|webp|bmp)$/i.test(x.name ?? ''));
  if (!f) return message.warning('没看到图片文件');
  await loadFile(f);
}

async function onPick(file) {
  pickList.value = [];
  await loadFile(file);
  return false;
}

async function loadFile(file) {
  revokeResult();
  points.value = [];
  dragIndex.value = -1;
  loupe.show = false;
  if (imgUrl.value) URL.revokeObjectURL(imgUrl.value);

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'sync';
  try {
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = () => rej(new Error('这个文件解不成图片'));
      img.src = url;
    });
  } catch (e) {
    URL.revokeObjectURL(url);
    return message.error(e.message);
  }
  imgEl = img;
  imgUrl.value = url;
  natW.value = img.naturalWidth;
  natH.value = img.naturalHeight;
  message.success(`已载入 ${img.naturalWidth}×${img.naturalHeight}，请点 4 个角`);
}

/* ── 角点交互 ─────────────────────────────────────────── */
const stageRect = () => document.querySelector('.we-stage')?.getBoundingClientRect();

/** 屏幕坐标 → 原图像素坐标（SVG 的 viewBox 直接吃原图坐标） */
function toNatural(e) {
  const r = stageRect();
  if (!r) return null;
  return {
    x: ((e.clientX - r.left) / r.width) * natW.value,
    y: ((e.clientY - r.top) / r.height) * natH.value,
  };
}

function onDown(e) {
  const p = toNatural(e);
  if (!p) return;
  const grab = markerR.value * 2.2; // 按原图尺度给一个抓取半径
  let hit = -1;
  points.value.forEach((q, i) => {
    if (hit < 0 && Math.hypot(q.x - p.x, q.y - p.y) <= grab) hit = i;
  });

  if (hit < 0) {
    if (points.value.length >= 4) return;
    points.value = [...points.value, p];
    hit = points.value.length - 1;
    if (points.value.length === 4) autoSize();
  }
  dragIndex.value = hit;
  // 合成事件、或指针在 setPointerCapture 前就已被释放时，浏览器会抛 NotFoundError。
  // 捕获失败只影响「拖出元素外还能继续拖」这点体验，不该让整个交互报错。
  try { e.target.setPointerCapture?.(e.pointerId); } catch { /* 忽略 */ }
  showLoupe(p, e);
}

function onMove(e) {
  if (dragIndex.value < 0) return;
  const p = toNatural(e);
  if (!p) return;
  const next = [...points.value];
  next[dragIndex.value] = p;
  points.value = next;
  showLoupe(p, e);
}

function onUp(e) {
  if (dragIndex.value < 0) return;
  dragIndex.value = -1;
  loupe.show = false;
  try { e.target.releasePointerCapture?.(e.pointerId); } catch { /* 忽略 */ }
}

function undoPoint() {
  points.value = points.value.slice(0, -1);
  loupe.show = false;
}

function clearPoints() {
  points.value = [];
  dragIndex.value = -1;
  loupe.show = false;
}

/** 放大镜跟着指针走，画的是光标周围一小块原图 */
function showLoupe(p, e) {
  const r = stageRect();
  const cv = loupeRef.value;
  if (!r || !cv || !imgEl) return;
  const SRC = Math.max(24, natW.value / 26);
  const ZOOM = 3;
  cv.width = SRC * ZOOM;
  cv.height = SRC * ZOOM;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = false; // 要的是看清像素落点，模糊反而没用
  ctx.drawImage(imgEl, p.x - SRC / 2, p.y - SRC / 2, SRC, SRC, 0, 0, cv.width, cv.height);
  ctx.strokeStyle = '#ff4d4f';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cv.width / 2, 0); ctx.lineTo(cv.width / 2, cv.height);
  ctx.moveTo(0, cv.height / 2); ctx.lineTo(cv.width, cv.height / 2);
  ctx.stroke();

  // 摆在指针旁边，但不越出取景台
  const pad = 16;
  const x = e.clientX - r.left + pad;
  const y = e.clientY - r.top + pad;
  loupe.x = Math.min(Math.max(0, x), Math.max(0, r.width - cv.width));
  loupe.y = Math.min(Math.max(0, y), Math.max(0, r.height - cv.height));
  loupe.show = true;
}

function autoSize() {
  if (points.value.length !== 4) return;
  const s = suggestSize(points.value);
  outW.value = s.w;
  outH.value = s.h;
}

/* ── 展平 ─────────────────────────────────────────────── */
async function run() {
  if (points.value.length !== 4) return;
  if (sizePixels.value > MAX_OUT_PIXELS) return message.error('输出太大，先调小尺寸');
  busy.value = true;
  loupe.show = false;
  try {
    // 原图像素只在真要算的时候才取：大图 getImageData 是几十 MB
    const src = document.createElement('canvas');
    src.width = natW.value;
    src.height = natH.value;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(imgEl, 0, 0);
    const srcData = sctx.getImageData(0, 0, natW.value, natH.value).data;

    // 交给一个宏任务，好让「计算中」的 loading 先渲染出来
    await new Promise((r) => setTimeout(r, 16));

    const out = warpQuad(srcData, natW.value, natH.value, points.value, outW.value, outH.value);

    const dst = document.createElement('canvas');
    dst.width = out.width;
    dst.height = out.height;
    dst.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);

    const blob = await new Promise((r) => dst.toBlob(r, 'image/png'));
    if (!blob) throw new Error('导出 PNG 失败');
    revokeResult();
    resultUrl.value = URL.createObjectURL(blob);
    resultBlob.value = blob;
    resultBytes.value = blob.size;
    resultW.value = out.width;
    resultH.value = out.height;
    message.success(`已展平 ${out.width}×${out.height}`);
  } catch (e) {
    message.error('展平失败：' + e.message);
  } finally {
    busy.value = false;
  }
}

function download() {
  if (!resultUrl.value) return;
  const name = `${(imgEl?.src ? 'flat' : 'flat')}-${resultW.value}x${resultH.value}.png`;
  const a = document.createElement('a');
  a.href = resultUrl.value;
  a.download = name;
  a.click();
}

/** 直接喂给「参考图」——展平后的图正是出图/改设计最该用的那张 */
async function asRef() {
  if (!resultBlob.value) return;
  savingRef.value = true;
  try {
    const name = `flat-${Date.now()}.png`;
    await uploadSensenovaRef(new File([resultBlob.value], name, { type: 'image/png' }));
    message.success(`已设为参考图：${name}（刷新参考图列表即可看到）`);
  } catch (e) {
    message.error('设为参考图失败：' + e.message);
  } finally {
    savingRef.value = false;
  }
}

onBeforeUnmount(() => {
  revokeResult();
  if (imgUrl.value) URL.revokeObjectURL(imgUrl.value);
});
</script>

<style scoped>
.we-hint {
  font-size: 12px;
  color: #888;
  line-height: 1.7;
  margin-bottom: 10px;
}
.we-drop {
  min-height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed #d9d9d9;
  border-radius: 6px;
  transition: border-color 0.2s, background 0.2s;
}
.we-drop.dragging {
  border-color: #1677ff;
  background: #f0f7ff;
}
.we-drop-text {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #bbb;
  font-size: 13px;
}
.we-toolbar {
  margin-bottom: 8px;
}
.we-stage {
  position: relative;
  line-height: 0;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
  background: #fafafa;
}
.we-photo {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
}
.we-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: none;
}
.we-poly {
  fill: rgba(22, 119, 255, 0.12);
  stroke: #1677ff;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.we-dot {
  fill: #1677ff;
  stroke: #fff;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.we-dot.active {
  fill: #ff4d4f;
}
.we-num {
  fill: #fff;
  text-anchor: middle;
  dominant-baseline: central;
  pointer-events: none;
  font-weight: 700;
}
.we-loupe {
  position: absolute;
  z-index: 5;
  border: 1px solid #ff4d4f;
  border-radius: 4px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.3);
  pointer-events: none;
  image-rendering: pixelated;
}
.we-out {
  margin-top: 10px;
}
.we-result {
  margin-top: 12px;
}
.we-result-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 13px;
}
.we-result-box {
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  background: #fafafa;
  padding: 8px;
  text-align: center;
}
.we-result-box img {
  max-width: 100%;
  max-height: 420px;
  object-fit: contain;
}
.dim {
  color: #888;
  font-size: 12px;
}
.warn {
  margin-top: 6px;
  color: #d46b08;
  font-size: 12px;
  line-height: 1.6;
}
</style>
