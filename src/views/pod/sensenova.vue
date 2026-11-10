<template>
  <div class="sn-page">
    <a-row :gutter="12">
      <!-- 左：展平提取 + 出图 -->
      <a-col :span="15">
        <a-card size="small" class="mb">
          <template #title>
            <span>展平提取</span>
            <a-tag color="green" style="margin-left: 8px">不花配额</a-tag>
          </template>
          <template #extra>
            <a-tooltip :title="`生成式模型只会「重画」，拿不到原图的逐像素保真（文字会乱、细节会漂）。这里用几何变换把斜拍的图案拉平，原样搬运。`">
              <span class="dim">为什么不用出图来做提取？</span>
            </a-tooltip>
          </template>
          <WarpExtract />
        </a-card>

        <a-card size="small" class="mb" title="出图">
          <template #extra>
            <span class="dim">
              模型 {{ settings.model }}
              <template v-if="settings.key.configured">
                　密钥来自{{ settings.key.source === 'env' ? '环境变量' : '配置文件' }}
              </template>
              <a-tag v-else color="red" style="margin-left: 8px">未配置密钥</a-tag>
            </span>
          </template>

          <a-textarea
            v-model:value="form.prompt"
            :auto-size="{ minRows: 5, maxRows: 12 }"
            placeholder="描述你想要的图。例：一只海獭宝宝漂浮在平静海面上，柔和晨光，写实摄影风格"
          />

          <a-row :gutter="8" align="middle" class="params">
            <a-col :span="7">
              <div class="lbl">尺寸</div>
              <a-select v-model:value="form.size" size="small" :options="sizeOptions" style="width: 100%" />
            </a-col>
            <a-col v-if="form.size === 'custom'" :span="5">
              <div class="lbl">宽 x 高</div>
              <a-input-group size="small" compact>
                <a-input-number v-model:value="form.w" size="small" :min="512" :max="4096" :step="32" style="width: 50%" />
                <a-input-number v-model:value="form.h" size="small" :min="512" :max="4096" :step="32" style="width: 50%" />
              </a-input-group>
            </a-col>
            <a-col :span="3">
              <div class="lbl">张数</div>
              <a-input-number v-model:value="form.n" size="small" :min="1" :max="settings.maxN" style="width: 100%" />
            </a-col>
            <a-col :span="3">
              <div class="lbl">格式</div>
              <a-select v-model:value="form.outputFormat" size="small" style="width: 100%"
                        :options="[{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }]" />
            </a-col>
            <a-col :span="6">
              <div class="lbl">开关</div>
              <a-space size="small">
                <a-tooltip title="默认关。印刷/上架场景不要开，右下角会被烧上「AI 生成」字样">
                  <a-checkbox v-model:checked="form.watermark">水印</a-checkbox>
                </a-tooltip>
                <a-tooltip title="默认开。服务端会自动精炼扩写你的描述，细节和质感通常更好">
                  <a-checkbox v-model:checked="form.promptExtend">提示词扩写</a-checkbox>
                </a-tooltip>
              </a-space>
            </a-col>
          </a-row>
          <div class="hint">
            尺寸写 <code>2K</code>/<code>4K</code> 是服务端按比例给的档位；要精确尺寸就选「自定义」——
            宽高须为 32 的倍数、512–4096、比例不超过 3:1（否则上游会 400）。
          </div>

          <!-- 参考图：传了就走 /images/edits 图生图/改图。整个区都是投放区，直接拖图进来即可 -->
          <div class="ref-head">
            <span>参考图</span>
            <span class="dim">可选，最多 {{ settings.maxRefs }} 张；传了就走图生图（改背景/换风格/保主体）</span>
            <a-upload
              v-model:file-list="uploadList"
              :show-upload-list="false"
              accept="image/png,image/jpeg,image/webp,image/bmp"
              :before-upload="onPickRef"
              class="ref-upload"
            >
              <a-button size="small" :loading="uploading" :disabled="!canUpload">
                上传参考图{{ refs.length >= settings.maxRefs ? `（已选满 ${settings.maxRefs} 张）` : '' }}
              </a-button>
            </a-upload>
          </div>

          <div
            class="ref-drop"
            :class="{ dragging }"
            @dragenter.prevent="onDragEnter"
            @dragover.prevent
            @dragleave.prevent="onDragLeave"
            @drop.prevent="onDrop"
          >
            <div v-if="!refs.length" class="ref-drop-empty">
              {{ dragging ? '松手即上传' : '把图片拖到这里，或点右上角「上传参考图」' }}
            </div>
            <div v-else class="ref-grid">
              <div
                v-for="f in refs"
                :key="f.name"
                class="ref-item"
                :class="{ on: selectedRefs.includes(f.name) }"
                :title="`${f.name}（点击选中/取消）`"
                @click="toggleRef(f.name)"
              >
                <img v-if="f.url" :src="f.url" :alt="f.name" />
                <div v-else class="ref-ph">读取中…</div>
                <div class="ref-name">{{ f.name }}</div>
                <a class="ref-del" @click.stop="dropRef(f.name)">删</a>
              </div>
            </div>
          </div>

          <div class="run-bar">
            <a-button type="primary" :loading="generating" :disabled="!canGenerate" @click="generate">
              {{ generating ? `出图中…已 ${elapsed}s` : '开始出图' }}
            </a-button>
            <span v-if="genMs" class="dim">上次用时 {{ Math.round(genMs / 1000) }}s</span>
            <span class="dim">出口 → {{ gallery.dir || 'data/sensenova/out' }}</span>
          </div>
        </a-card>

        <a-card size="small" title="本次结果">
          <a-empty v-if="!lastFiles.length" description="出图后结果出现在这里" />
          <div v-else class="res-grid">
            <div v-for="f in lastFiles" :key="f.name" class="res-item" @click="openPreview(f.name)">
              <img v-if="galleryUrls[f.name]" :src="galleryUrls[f.name]" :alt="f.name" />
              <div v-else class="ref-ph">读取中…</div>
              <div class="res-meta">{{ f.name }}　{{ humanBytes(f.bytes) }}</div>
            </div>
          </div>
        </a-card>
      </a-col>

      <!-- 右：密钥 + 图库 -->
      <a-col :span="9">
        <a-card size="small" class="mb" title="密钥">
          <a-alert
            v-if="settings.key.configured && settings.key.source === 'env'"
            type="warning"
            show-icon
            banner
            message="当前用的是环境变量里的密钥"
            description="环境变量优先于这里填的。要改就走 SENSENOVA_API_KEY，在这里填不会生效。"
          />
          <a-alert
            v-else-if="!settings.key.configured"
            type="info"
            show-icon
            banner
            :message="settings.key.hint"
          />

          <a-space direction="vertical" style="width: 100%; margin-top: 8px">
            <a-input-password
              v-model:value="keyInput"
              placeholder="sk-...（控制台 → API 密钥）"
              allow-clear
            />
            <a-space>
              <a-button size="small" type="primary" :loading="savingKey" @click="saveKey">保存</a-button>
              <a-button size="small" :disabled="!keyInput" @click="keyInput = ''">清空输入</a-button>
              <span class="dim">
                当前：{{ settings.key.configured ? '已配置' : '未配置' }}
              </span>
            </a-space>
            <div class="hint">
              存在 <code>data/ai-config.json</code>（0600），与火山方舟的 Key 同一个文件；
              接口只回「有没有、从哪来」，不回明文，也不进日志。
            </div>
          </a-space>
        </a-card>

        <a-card size="small">
          <template #title>
            <span>图库</span>
            <a-tag v-if="gallery.files.length" style="margin-left: 8px">{{ gallery.files.length }} 张</a-tag>
          </template>
          <template #extra>
            <a-button size="small" :loading="loadingGallery" @click="reloadGallery(galleryLimit)">刷新</a-button>
          </template>

          <a-empty v-if="!gallery.files.length" description="还没有出过图" />
          <div v-else class="gal-grid">
            <div
              v-for="f in gallery.files"
              :key="f.name"
              class="gal-item"
              :title="f.prompt || f.name"
              @click="openPreview(f.name)"
            >
              <img v-if="galleryUrls[f.name]" :src="galleryUrls[f.name]" :alt="f.name" />
              <div v-else class="ref-ph">读取中…</div>
              <div class="gal-meta">
                <span>{{ f.size || '' }}</span>
                <a @click.stop="reuse(f)">复用</a>
              </div>
            </div>
          </div>
          <div v-if="gallery.files.length >= galleryLimit" class="more">
            <a-button size="small" type="link" :loading="loadingGallery" @click="reloadGallery(galleryLimit + 12)">
              加载更多（一次多读 12 张的缩略图，多了会占内存）
            </a-button>
          </div>
          <div class="hint" style="margin-top: 6px">
            每张图旁边留了一份同名 <code>.json</code>，记着当时的提示词和参数 ——
            这个模型没有种子，要复现只能靠「复用」把参数填回去。
          </div>
        </a-card>
      </a-col>
    </a-row>

    <!-- 大图预览 -->
    <a-modal
      :open="!!previewName"
      :footer="null"
      :title="previewName"
      width="80%"
      @cancel="closePreview"
    >
      <div class="preview-box">
        <img v-if="previewUrl" :src="previewUrl" :alt="previewName" />
        <a-spin v-else />
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import WarpExtract from '@/components/WarpExtract.vue';
import { createLatestGuard } from '@/utils/latest';
import {
  fetchSensenovaGallery, fetchSensenovaImage, fetchSensenovaRefs, fetchSensenovaRefImage,
  fetchSensenovaSettings, generateSensenova, removeSensenovaRef, saveSensenovaSettings,
  uploadSensenovaRef,
} from '@/api/temu';

const settings = reactive({
  key: { configured: false, source: null, hint: null },
  model: '-',
  sizes: [],
  maxN: 4,
  maxRefs: 4,
});

const form = reactive({
  prompt: '',
  size: '2K',
  w: 2048,
  h: 2048,
  n: 1,
  watermark: false,
  promptExtend: true,
  outputFormat: 'png',
});

const sizeOptions = computed(() => [
  ...settings.sizes.map((s) => ({ value: s.value, label: s.label })),
  { value: 'custom', label: '自定义宽高' },
]);

/** 自定义尺寸在前端先合成成 "宽x高"，校验交给后端（那里才是唯一口径） */
const effectiveSize = computed(() => (form.size === 'custom' ? `${form.w}x${form.h}` : form.size));

const uploadList = ref([]);
const uploading = ref(false);
const refs = ref([]);
const selectedRefs = ref([]);
const canUpload = computed(() => refs.value.length < settings.maxRefs);
const dragging = ref(false);

const generating = ref(false);
const genMs = ref(0);
const elapsed = ref(0);
const savingKey = ref(false);
const keyInput = ref('');
let elapsedTimer = null;

const lastFiles = ref([]);
const gallery = reactive({ dir: '', files: [] });
const galleryLimit = ref(12);
const loadingGallery = ref(false);

const previewName = ref('');
const previewUrl = ref('');

/* ── object URL 生命周期 ────────────────────────────────
   <img src> 带不了 X-API-Token，所以图都走 blob → object URL。
   代价是 blob 留在内存里（2K PNG 一张几 MB），所以：
   · 图库只读最近 galleryLimit 张（默认 12），「加载更多」才多读
   · 每次重读都 revoke 掉上一批；有并发时用序号丢弃过期的这批
   不做这套，点几十次「刷新」就能把内存吃满。 */
const galleryUrls = ref({});
const refUrls = ref({});
let gallerySeq = 0;
let refSeq = 0;

const revoke = (urls) => Object.values(urls).forEach((u) => URL.revokeObjectURL(u));

async function loadUrls(names, fetchBlob, urlsRef) {
  const next = {};
  await Promise.all(names.map(async (n) => {
    try {
      next[n] = URL.createObjectURL(await fetchBlob(n));
    } catch { /* 单张读失败不该打断整页（下发文件时后端已明确报错） */ }
  }));
  return next;
}

async function reloadGallery(limit = galleryLimit.value) {
  loadingGallery.value = true;
  const seq = ++gallerySeq;
  try {
    const r = await fetchSensenovaGallery(limit);
    gallery.dir = r.dir;
    gallery.files = r.files;
    galleryLimit.value = limit;
    const next = await loadUrls(r.files.map((f) => f.name), fetchSensenovaImage, galleryUrls);
    if (seq !== gallerySeq) { revoke(next); return; } // 期间又刷新了一次，这批作废
    revoke(galleryUrls.value);
    galleryUrls.value = next;
  } catch (e) {
    message.error('读图库失败：' + e.message);
  } finally {
    loadingGallery.value = false;
  }
}

async function reloadRefs() {
  const seq = ++refSeq;
  try {
    const r = await fetchSensenovaRefs();
    refs.value = r.files;
    // 选中的图被删掉了就摘掉，否则会带着不存在的名字去出图
    selectedRefs.value = selectedRefs.value.filter((n) => r.files.some((f) => f.name === n));
    const next = await loadUrls(r.files.map((f) => f.name), fetchSensenovaRefImage, refUrls);
    if (seq !== refSeq) { revoke(next); return; }
    revoke(refUrls.value);
    refUrls.value = next;
    refs.value = r.files.map((f) => ({ ...f, url: next[f.name] ?? '' }));
  } catch (e) {
    message.error('读参考图失败：' + e.message);
  }
}

const canGenerate = computed(() => settings.key.configured && form.prompt.trim() && !generating.value);

async function loadSettings() {
  try {
    Object.assign(settings, await fetchSensenovaSettings());
  } catch (e) {
    message.error('读配置失败：' + e.message);
  }
}

/* ── 动作 ─────────────────────────────────────────────── */
/* ── 参考图上传（点选与拖入共用一条路径）─────────────── */
const REF_MIME = /^image\/(png|jpe?g|webp|bmp)$/i;
const REF_EXT = /\.(png|jpe?g|webp|bmp)$/i;

/**
 * 上传一批参考图。
 * 串行而不是并发：同名是覆盖语义，并发时「谁最后写」不确定；而且上传完只刷一次列表。
 * 超出名额的部分直接忽略并说明 —— 后端也会再卡一道（400/413），这里只是为了早点告诉人。
 */
async function uploadRefs(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const room = settings.maxRefs - refs.value.length;
  if (room <= 0) {
    message.warning(`参考图最多 ${settings.maxRefs} 张，先删掉几张再传`);
    return;
  }
  if (files.length > room) message.warning(`最多还能传 ${room} 张，多余的已忽略`);

  uploading.value = true;
  const added = [];
  try {
    for (const f of files.slice(0, room)) {
      // 有些系统/浏览器给不出 type，所以扩展名也算一道
      if (!REF_MIME.test(f.type ?? '') && !REF_EXT.test(f.name ?? '')) {
        message.warning(`跳过非图片文件：${f.name}`);
        continue;
      }
      await uploadSensenovaRef(f);
      added.push(f.name);
    }
    if (!added.length) return;
    await reloadRefs();
    // 刚传的默认选上：绝大多数时候传参考图就是为了用它
    for (const n of added) if (!selectedRefs.value.includes(n)) selectedRefs.value.push(n);
    selectedRefs.value = selectedRefs.value.slice(0, settings.maxRefs);
    message.success(`已上传 ${added.length} 张参考图`);
  } catch (e) {
    message.error('上传参考图失败：' + e.message);
  } finally {
    uploading.value = false;
  }
}

async function onPickRef(file) {
  await uploadRefs([file]);
  uploadList.value = []; // 受控清空，否则 Upload 内部列表会一直涨
  return false;          // 交给上面的逻辑发请求，不要 antd 再自动传一次
}

/* dragenter/dragleave 会随子元素反复触发，用计数抵消，否则拖到网格上的时候边框会闪 */
let dragDepth = 0;
function onDragEnter() {
  dragDepth += 1;
  dragging.value = true;
}
function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dragging.value = false;
}
function resetDrag() {
  dragDepth = 0;
  dragging.value = false;
}
async function onDrop(e) {
  resetDrag();
  await uploadRefs(e.dataTransfer?.files ?? []);
}

/** 脱放到投放区之外时，别让浏览器直接把文件当导航打开（整页被顶掉，没存的东西全没了） */
function stopStrayDrop(e) {
  e.preventDefault();
}

function toggleRef(name) {
  const i = selectedRefs.value.indexOf(name);
  if (i >= 0) selectedRefs.value.splice(i, 1);
  else if (selectedRefs.value.length >= settings.maxRefs) message.warning(`最多选 ${settings.maxRefs} 张参考图`);
  else selectedRefs.value.push(name);
}

async function dropRef(name) {
  try {
    await removeSensenovaRef(name);
    await reloadRefs();
  } catch (e) {
    message.error('删除失败：' + e.message);
  }
}

async function saveKey() {
  savingKey.value = true;
  try {
    const r = await saveSensenovaSettings(keyInput.value);
    settings.key = r.key;
    keyInput.value = '';
    message.success(settings.key.configured ? '密钥已保存' : '密钥已清空');
  } catch (e) {
    message.error('保存失败：' + e.message);
  } finally {
    savingKey.value = false;
  }
}

async function generate() {
  generating.value = true;
  genMs.value = 0;
  elapsed.value = 0;
  elapsedTimer = setInterval(() => { elapsed.value += 1; }, 1000);
  const t0 = Date.now();
  try {
    const r = await generateSensenova({
      prompt: form.prompt,
      size: effectiveSize.value,
      n: form.n,
      watermark: form.watermark,
      promptExtend: form.promptExtend,
      outputFormat: form.outputFormat,
      refs: selectedRefs.value,
    });
    genMs.value = Date.now() - t0;
    lastFiles.value = r.files;
    message.success(`出图 ${r.files.length} 张（${r.mode === 'edits' ? '图生图' : '文生图'}）`);
    // 先拿到缩略图再刷新列表：否则结果区会短暂显示「读取中」而看不到刚出的图
    await reloadGallery(Math.max(galleryLimit.value, r.files.length));
  } catch (e) {
    // 后端把上游的错误原因与可执行提示都带回来了，这里原样给用户看
    message.error({ content: e.message, duration: 8 });
  } finally {
    clearInterval(elapsedTimer);
    generating.value = false;
  }
}

/** 把某张历史图的提示词与参数填回表单（没有种子，复现只能靠这个） */
function reuse(f) {
  if (!f.prompt) return message.warning('这张图没有留档，无法复用参数');
  form.prompt = f.prompt;
  if (f.size && f.size !== 'auto') {
    if (settings.sizes.some((s) => s.value === f.size)) form.size = f.size;
    else if (/^\d+x\d+$/.test(f.size)) {
      form.size = 'custom';
      [form.w, form.h] = f.size.split('x').map(Number);
    }
  }
  message.success('提示词与尺寸已填回表单');
}

/**
 * 预览**自建**的那把 objectURL（不在 galleryUrls 字典里，字典那套管不到它）。
 * 不记下来就会每点一次凌漏一张 2K PNG（数 MB），可无限累积 —— 下面的
 *「不在字典里就新建一把」分支就是泄漏源（本次结果区刚出图还没进字典、超过 galleryLimit 的、
 * 重拉图库失败时字典为空都会走到）。
 */
let ownedPreviewUrl = '';
/** 快速连点不同图时，先发起那次回来后已经没人要了 —— 用共享守卫把它作废（与列表竞态同一机制）*/
const previewGuard = createLatestGuard();

/** 释放预览自建的 objectURL。字典持有的那把**不能**在这里 revoke（由图库那套统一管理）*/
function releaseOwnedPreview() {
  if (!ownedPreviewUrl) return;
  const u = ownedPreviewUrl;
  ownedPreviewUrl = '';
  if (Object.values(galleryUrls.value).includes(u)) return; // 双保险：真不该发生
  URL.revokeObjectURL(u);
}

async function openPreview(name) {
  const seq = previewGuard.begin();
  releaseOwnedPreview(); // 先释放上一张（自建的那把）
  previewName.value = name;
  previewUrl.value = ''; // 失败时不要留着上一张的 src
  try {
    // 图库里已有的直接复用那把 URL，不再多拉一份 blob
    const shared = galleryUrls.value[name];
    if (shared) {
      previewUrl.value = shared;
      return;
    }
    const url = URL.createObjectURL(await fetchSensenovaImage(name));
    if (!previewGuard.isLatest(seq)) {
      URL.revokeObjectURL(url); // 期间又点了别的图：这把没人用，当场释放
      return;
    }
    ownedPreviewUrl = url;
    previewUrl.value = url;
  } catch (e) {
    if (previewGuard.isLatest(seq)) message.error('读图失败：' + e.message);
  }
}

function closePreview() {
  releaseOwnedPreview();
  previewName.value = '';
  previewUrl.value = '';
}

function humanBytes(n) {
  if (!Number.isFinite(n)) return '';
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.round(n / 1024)}KB`;
}

onMounted(async () => {
  await loadSettings();
  await Promise.all([reloadRefs(), reloadGallery()]);
  window.addEventListener('dragover', stopStrayDrop);
  window.addEventListener('drop', stopStrayDrop);
});

onBeforeUnmount(() => {
  clearInterval(elapsedTimer);
  window.removeEventListener('dragover', stopStrayDrop);
  window.removeEventListener('drop', stopStrayDrop);
  releaseOwnedPreview(); // 预览自建的那把也要释放（之前只释放了两个字典）
  revoke(galleryUrls.value);
  revoke(refUrls.value);
});
</script>

<style scoped>
.sn-page {
  padding: 12px;
}
.mb {
  margin-bottom: 12px;
}
.dim {
  color: #888;
  font-size: 12px;
}
.hint {
  color: #888;
  font-size: 12px;
  margin-top: 6px;
}
.lbl {
  font-size: 12px;
  color: #888;
}
.params {
  margin-top: 10px;
}
.ref-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  font-size: 13px;
}
.ref-upload {
  margin-left: auto;
}
.ref-drop {
  margin-top: 8px;
  padding: 8px;
  min-height: 96px;
  border: 1px dashed #d9d9d9;
  border-radius: 6px;
  transition: border-color 0.2s, background 0.2s;
}
.ref-drop.dragging {
  border-color: #1677ff;
  background: #f0f7ff;
}
.ref-drop-empty {
  min-height: 78px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #bbb;
  font-size: 13px;
  text-align: center;
}
.ref-grid,
.gal-grid,
.res-grid {
  display: grid;
  gap: 8px;
}
.ref-grid {
  grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
  margin-top: 8px;
}
.gal-grid {
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  max-height: calc(100vh - 420px);
  overflow-y: auto;
}
.res-grid {
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
}
.ref-item,
.gal-item,
.res-item {
  position: relative;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
  cursor: pointer;
  background: #fafafa;
}
.ref-item.on {
  border-color: #1677ff;
  box-shadow: 0 0 0 2px rgba(22, 119, 255, 0.15);
}
.ref-item img,
.gal-item img,
.res-item img {
  display: block;
  width: 100%;
  height: 84px;
  object-fit: cover;
  background: #fff;
}
.res-item img {
  height: 150px;
  object-fit: contain;
}
.ref-ph {
  height: 84px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #bbb;
  font-size: 12px;
}
.ref-name,
.res-meta {
  font-size: 11px;
  color: #666;
  padding: 2px 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.res-meta {
  font-size: 12px;
}
.gal-meta {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: #666;
  padding: 2px 4px;
}
.ref-del {
  position: absolute;
  top: 2px;
  right: 4px;
  font-size: 11px;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  border-radius: 3px;
  padding: 0 4px;
}
.run-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
}
.more {
  text-align: center;
}
.preview-box {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 320px;
}
.preview-box img {
  max-width: 100%;
  max-height: 76vh;
  object-fit: contain;
}
</style>
