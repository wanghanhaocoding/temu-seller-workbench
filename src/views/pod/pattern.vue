<template>
  <div class="swap-page">
    <a-card size="small" class="mb">
      <template #title>
        <span>套图</span>
        <a-tag color="green" style="margin-left: 8px">豆包网页版（免费通道）</a-tag>
      </template>
      <template #extra>
        <span class="hint">底图 + 图案 → 把图案套到底图的商品上，保留实拍场景与褶皱</span>
      </template>

      <a-row :gutter="12">
        <a-col :span="12">
          <div
            class="slot"
            :class="{ active: activeSlot === 'base', filled: !!base.url }"
            @click="activeSlot = 'base'"
          >
            <div class="slot-head">
              <span class="slot-tag tag-base">底图</span>
              <span class="hint">实拍场景图 —— 要保留的那张（商品形态/褶皱/环境都来自它）</span>
            </div>
            <div class="slot-body">
              <img v-if="base.url" :src="base.url" alt="底图" />
              <div v-else class="slot-empty">
                点这里后 <b>Ctrl+V 粘贴</b>，或
                <label class="pick">选择文件<input type="file" accept="image/*" @change="(e) => pick(e, 'base')" /></label>
              </div>
            </div>
            <div v-if="base.name" class="hint slot-foot">
              {{ base.name }}<template v-if="base.width"> · {{ base.width }}×{{ base.height }}</template>
              <a class="link" @click.stop="clearSlot('base')">移除</a>
            </div>
          </div>
        </a-col>

        <a-col :span="12">
          <div
            class="slot"
            :class="{ active: activeSlot === 'pattern', filled: !!pattern.url }"
            @click="activeSlot = 'pattern'"
          >
            <div class="slot-head">
              <span class="slot-tag tag-pattern">图案</span>
              <span class="hint">只要图案的那张（会按底图商品的形状与走向贴上去）</span>
            </div>
            <div class="slot-body">
              <img v-if="pattern.url" :src="pattern.url" alt="图案" />
              <div v-else class="slot-empty">
                点这里后 <b>Ctrl+V 粘贴</b>，或
                <label class="pick">选择文件<input type="file" accept="image/*" @change="(e) => pick(e, 'pattern')" /></label>
              </div>
            </div>
            <div v-if="pattern.name" class="hint slot-foot">
              {{ pattern.name }}<template v-if="pattern.width"> · {{ pattern.width }}×{{ pattern.height }}</template>
              <a class="link" @click.stop="clearSlot('pattern')">移除</a>
            </div>
          </div>
        </a-col>
      </a-row>

      <div class="row-line">
        <span class="lbl">出图比例</span>
        <a-select v-model:value="ratio" size="small" style="width: 110px">
          <a-select-option v-for="r in ratioOptions" :key="r" :value="r">{{ r }}</a-select-option>
        </a-select>
        <span class="hint">比例写在提示词末尾（选择器一律自动），1:2 等非常规档也能出</span>
      </div>

      <div class="row-line col">
        <span class="lbl">提示词</span>
        <a-textarea v-model:value="prompt" :rows="4" :auto-size="{ minRows: 3, maxRows: 8 }" />
      </div>

      <div class="row-line">
        <a-button type="primary" :loading="generating" :disabled="!canGenerate" @click="generate">
          {{ generating ? `生成中… ${elapsed}s（通常 1~4 分钟）` : '开始套图' }}
        </a-button>
        <a-button v-if="result.url" @click="generate">再生成一张</a-button>
        <span v-if="err" class="fail">{{ err }}</span>
      </div>
    </a-card>

    <a-card v-if="result.url" size="small" title="产物">
      <template #extra>
        <a-space>
          <span class="hint" v-if="result.width">{{ result.width }}×{{ result.height }} · {{ humanBytes(result.bytes) }}</span>
          <a-button size="small" @click="download">下载</a-button>
        </a-space>
      </template>
      <div class="result">
        <img :src="result.url" alt="套图产物" />
      </div>
    </a-card>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { uploadSwapImage, generateSwap, fetchSwapImage } from '@/api/temu';

/** 与服务端 server/pattern-swap.mjs 的 DEFAULT_SWAP_PROMPT 同文（改一处记得同步另一处） */
const DEFAULT_PROMPT = '生成图片：把第二张图的图案套到第一张图的商品上。'
  + '保留第一张图里的实拍场景、光线、商品形态、褶皱、悬挂方式与透视，只替换商品表面的图案与配色；'
  + '图案要按第一张图里商品的实际形状与走向贴合（跟着褶皱与透视走），不拉伸、不镜像、不裁切、不重复平铺；'
  + '商品上原有的其它图案、文字、水印全部去掉，不新增任何元素。';

// 与服务端 supported 档位同序（1:2 也支持：走提示词末尾的比例）
const ratioOptions = ['自动', '1:1', '9:16', '2:3', '3:4', '4:3', '3:2', '16:9', '1:2'];

const prompt = ref(DEFAULT_PROMPT);
const ratio = ref('自动');
/** 当前接收粘贴的那一格：base / pattern。点哪格就是哪格，避免「粘完才发现粘错了地方」 */
const activeSlot = ref('base');
const generating = ref(false);
const elapsed = ref(0);
const err = ref('');

const base = reactive({ name: '', url: '', width: null, height: null });
const pattern = reactive({ name: '', url: '', width: null, height: null });
const result = reactive({ url: '', blob: null, width: null, height: null, bytes: null, file: '' });

let timer = null;
const canGenerate = computed(() => !!base.name && !!pattern.name && !generating.value);

const humanBytes = (b) => (!b ? '—' : b > 1048576 ? (b / 1048576).toFixed(1) + 'MB' : Math.round(b / 1024) + 'KB');

function setSlot(slot, obj) {
  const target = slot === 'base' ? base : pattern;
  if (target.url) URL.revokeObjectURL(target.url);
  Object.assign(target, obj);
}

async function uploadTo(slot, file) {
  try {
    const r = await uploadSwapImage(slot, file);
    setSlot(slot, {
      name: r.name,
      url: URL.createObjectURL(file),
      width: r.width ?? null,
      height: r.height ?? null,
    });
    message.success(`${slot === 'base' ? '底图' : '图案'}已就位`);
  } catch (e) {
    message.error(`上传失败：${e?.message ?? e}`);
  }
}

function pick(ev, slot) {
  const file = ev?.target?.files?.[0];
  if (ev?.target) ev.target.value = '';
  if (file) uploadTo(slot, file);
}

function clearSlot(slot) {
  setSlot(slot, { name: '', url: '', width: null, height: null });
}

/**
 * 粘贴只认「当前选中的那一格」，且剪贴板里确实有图片 —— 否则不拦（别处粘文本照旧）。
 */
function onPaste(e) {
  const blobs = Array.from(e.clipboardData?.items ?? [])
    .filter((it) => it.kind === 'file' && String(it.type).startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (!blobs.length) return;
  e.preventDefault();
  const d = new Date();
  const type = String(blobs[0].type || 'image/png');
  const ext = type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('bmp') ? '.bmp' : '.png';
  const file = new File([blobs[0]], `paste-${d.getTime()}${ext}`, { type });
  uploadTo(activeSlot.value, file);
}

async function generate() {
  if (!canGenerate.value) return;
  err.value = '';
  generating.value = true;
  elapsed.value = 0;
  timer = setInterval(() => { elapsed.value += 1; }, 1000);
  try {
    const r = await generateSwap({
      baseName: base.name,
      patternName: pattern.name,
      prompt: prompt.value,
      ratio: ratio.value,
    });
    const blob = await fetchSwapImage(r.file);
    if (result.url) URL.revokeObjectURL(result.url);
    Object.assign(result, {
      blob,
      url: URL.createObjectURL(blob),
      width: r.width ?? null,
      height: r.height ?? null,
      bytes: r.bytes ?? null,
      file: r.file,
    });
    message.success(`已出图（${Math.round((r.ms ?? 0) / 1000)}s）`);
  } catch (e) {
    err.value = `生成失败：${e?.message ?? e}`;
  } finally {
    generating.value = false;
    clearInterval(timer);
    timer = null;
  }
}

function download() {
  if (!result.blob) return;
  const a = document.createElement('a');
  a.href = result.url;
  a.download = result.file || 'swap.png';
  a.click();
}

onMounted(() => window.addEventListener('paste', onPaste));
onBeforeUnmount(() => {
  window.removeEventListener('paste', onPaste);
  if (timer) clearInterval(timer);
  for (const o of [base, pattern]) if (o.url) URL.revokeObjectURL(o.url);
  if (result.url) URL.revokeObjectURL(result.url);
});
</script>

<style scoped>
.swap-page { padding: 12px; }
.mb { margin-bottom: 12px; }
.hint { font-size: 12px; color: #8c8c8c; }
.fail { font-size: 12px; color: #cf1322; }
.slot { border: 1px dashed #d9d9d9; border-radius: 8px; padding: 10px; cursor: pointer; transition: border-color 0.2s, background 0.2s; }
.slot:hover { border-color: #91caff; }
.slot.active { border-color: #1677ff; background: #f0f8ff; border-style: solid; }
.slot.filled { border-style: solid; }
.slot-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.slot-tag { font-size: 12px; padding: 1px 8px; border-radius: 4px; color: #fff; }
.tag-base { background: #1677ff; }
.tag-pattern { background: #722ed1; }
.slot-body { height: 320px; display: flex; align-items: center; justify-content: center; background: #fafafa; border-radius: 6px; overflow: hidden; }
.slot-body img { max-width: 100%; max-height: 100%; object-fit: contain; }
.slot-empty { font-size: 13px; color: #8c8c8c; }
.pick { color: #1677ff; cursor: pointer; }
.pick input { display: none; }
.slot-foot { margin-top: 6px; display: flex; justify-content: space-between; }
.link { color: #cf1322; }
.row-line { display: flex; align-items: center; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
.row-line.col { align-items: flex-start; flex-direction: column; gap: 6px; }
.lbl { font-size: 13px; color: #595959; }
.result { display: flex; justify-content: center; background: #fafafa; border-radius: 6px; padding: 8px; }
.result img { max-width: 100%; max-height: 70vh; object-fit: contain; }
</style>
