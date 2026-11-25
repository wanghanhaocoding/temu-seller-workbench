<template>
  <div class="swap-page">
    <a-card size="small" class="mb">
      <template #title>
        <span>套图</span>
        <a-tag color="green" style="margin-left: 8px">豆包网页版（免费通道）</a-tag>
      </template>
      <template #extra>
        <span class="hint">底图一张 + 图案 N 张 → 逐张套（一张底图配多个印花，就是 N 个 SKU）</span>
      </template>

      <a-row :gutter="12">
        <a-col :span="10">
          <div class="slot" :class="{ active: activeSlot === 'base', filled: !!base.url }" @click="activeSlot = 'base'">
            <div class="slot-head">
              <span class="slot-tag tag-base">底图</span>
              <span class="hint">实拍场景图 —— 商品形态/褶皱/环境都来自它</span>
            </div>
            <div class="slot-body">
              <img v-if="base.url" :src="base.url" alt="底图" />
              <div v-else class="slot-empty">
                点这里后 <b>Ctrl+V 粘贴</b>，或
                <label class="pick">选择文件<input type="file" accept="image/*" @change="(e) => pickBase(e)" /></label>
              </div>
            </div>
            <div v-if="base.name" class="hint slot-foot">
              {{ base.name }}<template v-if="base.width"> · {{ base.width }}×{{ base.height }}</template>
              <a class="link" @click.stop="clearBase">移除</a>
            </div>
          </div>

          <!-- 默认底图：点一下直接当底图用，不用每次上传 -->
          <div class="preset-bar" :class="{ active: activeSlot === 'preset' }" @click="activeSlot = 'preset'">
            <span class="hint">
              默认底图<span class="muted">（点这里后 Ctrl+V 也能加；Ctrl+点击可多选底图）</span>
              <b v-if="selectedFiles.length" class="multi-tip">已选 {{ selectedFiles.length }} 张底图 × {{ patterns.length }} 图案</b>
            </span>
            <label class="link preset-add" style="margin-left: auto" @click.stop>
              + 上传底图
              <input type="file" accept="image/*" style="display: none" @change="pickPresetFile" />
            </label>
            <span v-if="!presets.length" class="hint muted">（还没有：传一张底图后点「存为默认」）</span>
            <div
              v-for="p in presets"
              :key="p.file"
              class="preset-card"
              :class="{ on: base.name === p.file, multi: selectedFiles.includes(p.file) }"
              :title="p.name"
              @click="onPresetClick(p, $event)"
            >
              <img :src="presetUrl(p.file)" :alt="p.name" />
              <a class="preset-star" :class="{ on: p.starred }" @click.stop="toggleStar(p)">{{ p.starred ? '★' : '☆' }}</a>
              <a-input
                v-if="editingFile === p.file"
                v-model:value="editingName"
                size="small"
                class="preset-rename"
                @click.stop
                @press-enter="commitRename(p)"
                @blur="commitRename(p)"
              />
              <span v-else class="preset-name" title="点击重命名" @click.stop="startRename(p)">{{ p.name }}</span>
              <a-dropdown :trigger="['click']" @click.stop>
                <a class="preset-tag" :class="{ empty: !p.tag }" @click.stop>{{ p.tag || '未分类' }}</a>
                <template #overlay>
                  <a-menu @click="({ key }) => setTag(p, key)">
                    <a-menu-item v-for="t in PRESET_TAGS" :key="t">{{ t }}</a-menu-item>
                    <a-menu-item key="">清除标签</a-menu-item>
                  </a-menu>
                </template>
              </a-dropdown>
              <a class="preset-move left" title="前移" @click.stop="movePreset(p, -1)">‹</a>
              <a class="preset-move right" title="后移" @click.stop="movePreset(p, 1)">›</a>
              <a class="preset-del" @click.stop="removePreset(p)">×</a>
            </div>
            <a
              v-if="base.name && !base.name.startsWith('preset-')"
              class="link"
              style="margin-left: 8px"
              @click.stop="saveCurrentAsPreset"
            >存为默认</a>

          </div>
        </a-col>

        <a-col :span="14">
          <div class="slot" :class="{ active: activeSlot === 'pattern' }" @click="activeSlot = 'pattern'">
            <div class="slot-head">
              <span class="slot-tag tag-pattern">图案</span>
              <span class="hint">可一次粘/选多张（{{ patterns.length }} 张）—— 每张套一次</span>
              <label class="pick ml-auto">
                + 添加
                <input type="file" accept="image/*" multiple @change="(e) => pickPatterns(e)" />
              </label>
            </div>
            <div class="pat-grid">
              <div v-for="p in patterns" :key="p.name" class="pat-card">
                <img :src="p.url" :alt="p.name" />
                <span class="pat-del" title="移除" @click.stop="removePattern(p)">×</span>
              </div>
              <div v-if="!patterns.length" class="slot-empty pat-empty">
                点这里后 <b>Ctrl+V 粘贴</b>（可连续粘多张），或点右上角「+ 添加」
              </div>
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
        <a-textarea v-model:value="prompt" :auto-size="{ minRows: 3, maxRows: 8 }" />
      </div>

      <div class="row-line">
        <a-button type="primary" :loading="generating" :disabled="!canGenerate" @click="generateAll">
          {{ generating ? `套图中… ${progress.done}/${progress.total}（每张 1~4 分钟）` : `开始套图（${todoCount} 张）` }}
        </a-button>
        <a-button
          v-if="failedCount"
          class="ml8"
          :disabled="generating"
          @click="retryFailed"
        >重试失败（{{ failedCount }}）
        </a-button>
        <a-button v-if="doneItems.length" @click="sendAllToCutout">全部送入抠图（{{ doneItems.length }}）</a-button>
        <span v-if="err" class="fail">{{ err }}</span>
      </div>
    </a-card>

    <a-card v-if="items.length" size="small" title="进度">
      <div class="res-grid">
        <div v-for="it in items" :key="it.key" class="res-card">
          <div class="res-thumb">
            <img v-if="it.url" :src="it.url" :alt="it.patternName" @click="download(it)" />
            <div v-else class="res-ph">
              <a-spin v-if="it.status === 'running'" size="small" />
              <span v-else-if="it.status === 'failed'" class="fail">失败</span>
              <span v-else class="hint">待生成</span>
            </div>
          </div>
          <div class="res-meta">
            <span class="pat-name" :title="it.patternName">{{ it.patternName }}</span>
            <span class="hint" v-if="it.baseLabel">{{ it.baseLabel }}</span>
            <span class="hint" v-if="it.width">{{ it.width }}×{{ it.height }} · {{ humanBytes(it.bytes) }}</span>
            <span v-else-if="it.error" class="fail" :title="it.error">{{ it.error.slice(0, 40) }}</span>
          </div>
          <div class="res-actions">
            <a-button v-if="it.url" size="small" type="link" @click="download(it)">下载</a-button>
            <a-button v-if="it.url" size="small" type="link" @click="sendOneToCutout(it)">送入抠图</a-button>
            <a-button v-if="it.status === 'failed'" size="small" type="link" @click="retryOne(it)">重试</a-button>
          </div>
        </div>
      </div>
    </a-card>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import {
  uploadSwapImage, generateSwap, fetchSwapImage, sendSwapToCutout,
  fetchSwapPresets, saveSwapPresetFromBase, deleteSwapPreset, fetchSwapPresetImage, updateSwapPresetMeta,
  renameSwapPreset, moveSwapPreset,
} from '@/api/temu';

/** 与服务端 server/pattern-swap.mjs 的 DEFAULT_SWAP_PROMPT 同文（改一处记得同步另一处） */
const DEFAULT_PROMPT = '生成图片：把第二张图的图案套到第一张图的商品上。'
  + '保留第一张图里的实拍场景、光线、商品形态、褶皱、悬挂方式与透视，只替换商品表面的图案与配色；'
  + '图案要按第一张图里商品的实际形状与走向贴合（跟着褶皱与透视走），不拉伸、不镜像、不裁切、不重复平铺；'
  + '商品上原有的其它图案、文字、水印全部去掉，不新增任何元素。';

const ratioOptions = ['自动', '1:1', '9:16', '2:3', '3:4', '4:3', '3:2', '16:9', '1:2'];

const prompt = ref(DEFAULT_PROMPT);
const ratio = ref('自动');
/** 当前接收粘贴的那一格：base / pattern */
const activeSlot = ref('base');
const generating = ref(false);
const err = ref('');
const progress = reactive({ done: 0, total: 0 });

const base = reactive({ name: '', url: '', width: null, height: null });
/** 图案：可多张（一张底图配多个印花 = 多 SKU） */
const patterns = reactive([]);
/** 出图结果队列（与 patterns 一一对应） */
const items = reactive([]);

const humanBytes = (b) => (!b ? '—' : b > 1048576 ? (b / 1048576).toFixed(1) + 'MB' : Math.round(b / 1024) + 'KB');
/** 本次要跑的底图：有勾选就用勾选的，否则用当前这张 */
function basesForRun() {
  if (selectedFiles.length) {
    return selectedFiles.map((f) => ({ name: f, url: presetUrl(f), label: (presets.value.find((x) => x.file === f)?.name) ?? f }));
  }
  return base.name ? [{ name: base.name, url: base.url, label: base.name }] : [];
}

const todoCount = computed(() => {
  const bases = basesForRun();
  const done = items.filter((i) => i.url).length;
  return Math.max(0, bases.length * patterns.length - done);
});
const canGenerate = computed(() => basesForRun().length > 0 && todoCount.value > 0 && !generating.value);
/** 失败张数：单张失败不卡整批，但要能一键补跑 */
const failedCount = computed(() => items.filter((i) => i.status === 'failed').length);
const doneItems = computed(() => items.filter((i) => i.url));

async function uploadTo(slot, file) {
  try {
    const r = await uploadSwapImage(slot, file);
    if (slot === 'base') {
      if (base.url) URL.revokeObjectURL(base.url);
      Object.assign(base, { name: r.name, url: URL.createObjectURL(file), width: r.width ?? null, height: r.height ?? null });
    } else {
      patterns.push({ name: r.name, url: URL.createObjectURL(file), width: r.width ?? null, height: r.height ?? null });
    }
  } catch (e) {
    message.error(`上传失败：${e?.message ?? e}`);
  }
}

function pickBase(ev) {
  const file = ev?.target?.files?.[0];
  if (ev?.target) ev.target.value = '';
  if (file) uploadTo('base', file);
}

async function pickPatterns(ev) {
  const files = Array.from(ev?.target?.files ?? []);
  if (ev?.target) ev.target.value = '';
  for (const f of files) await uploadTo('pattern', f);
}

function removePattern(p) {
  const i = patterns.findIndex((x) => x.name === p.name);
  if (i >= 0) { URL.revokeObjectURL(patterns[i].url); patterns.splice(i, 1); }
  for (let j = items.length - 1; j >= 0; j -= 1) {
    if (items[j].patternName !== p.name) continue;
    if (items[j].url) URL.revokeObjectURL(items[j].url);
    items.splice(j, 1);
  }
}

function clearBase() {
  if (base.url) URL.revokeObjectURL(base.url);
  Object.assign(base, { name: '', url: '', width: null, height: null });
  try { localStorage.removeItem(LAST_BASE_KEY); } catch { /* 同上 */ }
}

/* ── 默认底图 ─────────────────────────────────────── */
const LAST_BASE_KEY = 'pattern:lastBase';
/** 场景标签固定这几个：地垫实际投放位置就这几种，不让人自由输一堆同义词 */
const PRESET_TAGS = ['门口', '玄关', '客厅', '浴室', '其他'];
const presets = ref([]);
/**
 * 多选底图：Ctrl+点击预设可多选，出图时按「每张底图 × 每张图案」交叉排任务。
 * 为什么要交叉：一个 SKU 常需要门口/玄关/客厅多张场景图，逐张手点太慢。
 */
const selectedFiles = reactive([]);
/**
 * 预设缩略图必须走带鉴权的请求再转 blob：
 * /api/* 全链路要 X-API-Token，<img src="/api/..."> 拿不到头，会 401 裂图。
 */
const presetBlobs = reactive({});
const presetUrl = (file) => presetBlobs[file] ?? '';

async function ensurePresetBlobs() {
  for (const p of presets.value) {
    if (presetBlobs[p.file]) continue;
    try {
      const blob = await fetchSwapPresetImage(p.file);
      presetBlobs[p.file] = URL.createObjectURL(blob);
    } catch { /* 单张失败不阻塞列表 */ }
  }
}

async function loadPresets() {
  try {
    const r = await fetchSwapPresets();
    presets.value = r?.items ?? [];
    await ensurePresetBlobs();
    // 自动恢复上次选的底图（找不到就保持空，不报错 —— 预设可能已被删）
    try {
      const last = localStorage.getItem(LAST_BASE_KEY);
      const hit = last && presets.value.find((p) => p.file === last);
      if (hit) usePreset(hit);
    } catch { /* 同上 */ }
  } catch (e) {
    // 列表拿不到不该挡住主流程：套图仍然可以手动传底图
    console.warn('读取默认底图失败：' + (e?.message ?? e));
  }
}

/** 点预设 = 直接把它当底图（文件已在服务端，不需要再上传） */
/** 普通点击=只选这一张；Ctrl/Cmd+点击=加入/移出多选 */
function onPresetClick(p, ev) {
  const multi = ev?.ctrlKey || ev?.metaKey;
  if (!multi) {
    selectedFiles.splice(0, selectedFiles.length);
    usePreset(p);
    return;
  }
  const i = selectedFiles.indexOf(p.file);
  if (i >= 0) selectedFiles.splice(i, 1);
  else selectedFiles.push(p.file);
  usePreset(p); // 预览仍跟随最后点的那张
  message.info(selectedFiles.length ? `已选 ${selectedFiles.length} 张底图` : '已取消多选');
}

function usePreset(p) {
  // 注意：这里**不** revoke 旧 base.url —— 它可能是预设缩略图共用的 blob，
  // revoke 掉会让列表里那张图同时裂开。只管换引用。
  Object.assign(base, { name: p.file, url: presetUrl(p.file), width: p.width ?? null, height: p.height ?? null });
  // 记住这次选的底图：下次打开直接选中（复用场景下底图选择 = 0 次点击）
  try { localStorage.setItem(LAST_BASE_KEY, p.file); } catch { /* 隐私模式下写不了，忽略 */ }
  // 使用计数只用于排序，失败不影响主流程
  updateSwapPresetMeta(p.file, { touch: true }).then(loadPresets).catch(() => {});
}

/* 重命名：行内编辑，回车或失焦提交（比弹窗少一步） */
const editingFile = ref('');
const editingName = ref('');

function startRename(p) {
  editingFile.value = p.file;
  editingName.value = p.name;
}

async function commitRename(p) {
  if (editingFile.value !== p.file) return;
  const name = String(editingName.value || '').trim();
  editingFile.value = '';
  if (!name || name === p.name) return;
  try {
    const r = await renameSwapPreset(p.file, name);
    // 当前底图正指向它时，跟着改名，否则会指向不存在的文件
    if (base.name === p.file) {
      Object.assign(base, { name: r.file, url: presetUrl(r.file) });
      try { localStorage.setItem(LAST_BASE_KEY, r.file); } catch { /* 忽略 */ }
    }
    await loadPresets();
    message.success('已重命名：' + r.name);
  } catch (e) {
    message.error('重命名失败：' + (e?.message ?? e));
  }
}

/** 把一张 File 收为预设并选中（选择文件与 Ctrl+V 粘贴共用同一条路） */
async function uploadPreset(file) {
  if (!file) return;
  try {
    const up = await uploadSwapImage('base', file);
    const r = await saveSwapPresetFromBase(up.name, '');
    await loadPresets();
    const hit = presets.value.find((x) => x.file === r.file);
    if (hit) usePreset(hit);
    message.success('已加入默认底图：' + r.name);
  } catch (e) {
    message.error('上传失败：' + (e?.message ?? e));
  }
}

function pickPresetFile(ev) {
  const file = ev?.target?.files?.[0];
  if (ev?.target) ev.target.value = '';
  uploadPreset(file);
}

/** 左右移动（同组内），顺序落库，位置稳定不再跳 */
async function movePreset(p, dir) {
  try {
    const r = await moveSwapPreset(p.file, dir);
    if (r?.moved === false) return;
    await loadPresets();
  } catch (e) {
    message.error('移动失败：' + (e?.message ?? e));
  }
}

async function toggleStar(p) {
  try {
    await updateSwapPresetMeta(p.file, { starred: !p.starred });
    await loadPresets();
  } catch (e) {
    message.error('星标失败：' + (e?.message ?? e));
  }
}

async function setTag(p, tag) {
  try {
    await updateSwapPresetMeta(p.file, { tag });
    await loadPresets();
  } catch (e) {
    message.error('设置标签失败：' + (e?.message ?? e));
  }
}

async function saveCurrentAsPreset() {
  if (!base.name) return;
  try {
    const r = await saveSwapPresetFromBase(base.name, '');
    if (r?.deduped) message.info(`这张已经在默认里了：${r.name}`);
    else message.success(`已存为默认底图：${r.name}`);
    await loadPresets();
  } catch (e) {
    message.error('存为默认失败：' + (e?.message ?? e));
  }
}

async function removePreset(p) {
  try {
    await deleteSwapPreset(p.file);
    // 如果当前底图正是这个预设，清掉，避免指向已删除的文件
    if (base.name === p.file) clearBase();
    await loadPresets();
    message.success('已删除预设：' + p.name);
  } catch (e) {
    message.error('删除失败：' + (e?.message ?? e));
  }
}

/** 粘贴只认当前选中格，且剪贴板里有图才拦 */
function onPaste(e) {
  const blobs = Array.from(e.clipboardData?.items ?? [])
    .filter((it) => it.kind === 'file' && String(it.type).startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (!blobs.length) return;
  e.preventDefault();
  const slot = activeSlot.value;
  const files = blobs.map((b, i) => {
    const type = String(b.type || 'image/png');
    const ext = type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('bmp') ? '.bmp' : '.png';
    return new File([b], `paste-${Date.now()}-${i + 1}${ext}`, { type });
  });
  if (slot === 'base') uploadTo('base', files[0]);
  else if (slot === 'preset') {
    // 粘到「默认底图」条上：直接收为预设并选中（省掉"先传底图再点存为默认"两步）
    files.forEach((f) => uploadPreset(f));
  } else for (const f of files) uploadTo('pattern', f);
}

/** 逐张套：一张一行跑（豆包同一窗口，本来也不能并发） */
/** 按「底图 × 图案」补齐待跑任务（已出图的组合不重复建） */
function ensureTasks() {
  const bases = basesForRun();
  for (const b of bases) {
    for (const pat of patterns) {
      const key = b.name + '||' + pat.name;
      if (!items.find((i) => i.key === key)) {
        items.push({
          key,
          baseName: b.name,
          baseLabel: b.label,
          patternName: pat.name,
          status: 'pending',
          url: '',
          blob: null,
          file: '',
          width: null,
          height: null,
          bytes: null,
          error: '',
        });
      }
    }
  }
}

/** 单条任务执行：底图与图案都取自 item 自身，天然支持多底图交叉 */
async function runItem(it) {
  it.status = 'running';
  it.error = '';
  try {
    const r = await generateSwap({
      baseName: it.baseName, patternName: it.patternName, prompt: prompt.value, ratio: ratio.value,
    });
    const blob = await fetchSwapImage(r.file);
    if (it.url) URL.revokeObjectURL(it.url);
    Object.assign(it, {
      status: 'done', blob, url: URL.createObjectURL(blob), file: r.file,
      width: r.width ?? null, height: r.height ?? null, bytes: r.bytes ?? null,
    });
  } catch (e) {
    it.status = 'failed';
    it.error = String(e?.message ?? e);
  }
}

async function generateAll() {
  if (!canGenerate.value) return;
  err.value = '';
  ensureTasks();
  const queue = items.filter((i) => i.status !== 'running' && !i.url);
  progress.total = queue.length;
  progress.done = 0;
  generating.value = true;
  try {
    for (const it of queue) {
      await runItem(it);
      progress.done += 1;
    }
    if (items.some((i) => i.status === 'failed')) message.warning('部分失败，可点「重试失败」补齐');
  } finally {
    generating.value = false;
  }
}

async function retryOne(it) {
  await runItem(it);
}

/** 一键重试所有失败项（逐张串行，豆包窗口本来也只能一张一张跑） */
async function retryFailed() {
  if (!base.name) return message.warning('底图没了，请重新放底图');
  if (generating.value) return;
  generating.value = true;
  try {
    for (const it of items.filter((i) => i.status === 'failed')) {
      await retryOne(it);
    }
    if (!items.some((i) => i.status === 'failed')) message.success('失败项已全部补齐');
  } finally {
    generating.value = false;
  }
}

function download(it) {
  if (!it.blob) return;
  const a = document.createElement('a');
  a.href = it.url;
  const stem = `${String(it.patternName).replace(/\.[^.]+$/, '')}_${String(it.baseLabel ?? '').replace(/\.[^.]+$/, '')}`;
  a.download = it.file || `${stem || 'swap'}.png`;
  a.click();
}

async function sendAllToCutout() {
  const files = doneItems.value.map((i) => i.file).filter(Boolean);
  await sendFiles(files);
}

async function sendOneToCutout(it) {
  if (it.file) await sendFiles([it.file]);
}

async function sendFiles(files) {
  if (!files.length) return;
  try {
    const r = await sendSwapToCutout(files);
    message.success(`已送入抠图收件目录 ${r.copied} 张（去「自动抠图」页即可看到）`);
  } catch (e) {
    message.error('送入失败：' + (e?.message ?? e));
  }
}

onMounted(() => {
  window.addEventListener('paste', onPaste);
  loadPresets();
});
onBeforeUnmount(() => {
  window.removeEventListener('paste', onPaste);
  Object.values(presetBlobs).forEach((u) => URL.revokeObjectURL(u));
  if (base.url) URL.revokeObjectURL(base.url);
  for (const p of patterns) URL.revokeObjectURL(p.url);
  for (const i of items) if (i.url) URL.revokeObjectURL(i.url);
});
</script>

<style scoped>
.swap-page { padding: 12px; }
.mb { margin-bottom: 12px; }
.hint { font-size: 12px; color: #8c8c8c; }
.fail { font-size: 12px; color: #cf1322; }
.ml-auto { margin-left: auto; }
.slot { border: 1px dashed #d9d9d9; border-radius: 8px; padding: 10px; cursor: pointer; transition: border-color 0.2s, background 0.2s; }
.slot:hover { border-color: #91caff; }
.slot.active { border-color: #1677ff; background: #f0f8ff; border-style: solid; }
.slot.filled { border-style: solid; }
.slot-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.slot-tag { font-size: 12px; padding: 1px 8px; border-radius: 4px; color: #fff; }
.tag-base { background: #1677ff; }
.tag-pattern { background: #722ed1; }
.slot-body { height: 300px; display: flex; align-items: center; justify-content: center; background: #fafafa; border-radius: 6px; overflow: hidden; }
.slot-body img { max-width: 100%; max-height: 100%; object-fit: contain; }
.slot-empty { font-size: 13px; color: #8c8c8c; }
.pat-grid { min-height: 300px; display: flex; flex-wrap: wrap; gap: 8px; align-content: flex-start; background: #fafafa; border-radius: 6px; padding: 8px; }
.pat-card { position: relative; width: 96px; height: 96px; border-radius: 6px; overflow: hidden; border: 1px solid #eee; background: #fff; }
.pat-card img { width: 100%; height: 100%; object-fit: cover; }
.pat-del { position: absolute; top: 2px; right: 2px; width: 16px; height: 16px; line-height: 14px; text-align: center; border-radius: 50%; background: rgba(0, 0, 0, 0.55); color: #fff; font-size: 12px; }
.pat-empty { width: 100%; text-align: center; align-self: center; }
.pick { color: #1677ff; cursor: pointer; font-size: 12px; }
.pick input { display: none; }
.slot-foot { margin-top: 6px; display: flex; justify-content: space-between; }
.link { color: #cf1322; }
.row-line { display: flex; align-items: center; gap: 10px; margin-top: 12px; flex-wrap: wrap; }
.row-line.col { align-items: flex-start; flex-direction: column; gap: 6px; }
.lbl { font-size: 13px; color: #595959; }
.res-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
.res-card { border: 1px solid #f0f0f0; border-radius: 8px; padding: 8px; }
.res-thumb { height: 180px; display: flex; align-items: center; justify-content: center; background: #fafafa; border-radius: 6px; overflow: hidden; }
.res-thumb img { max-width: 100%; max-height: 100%; object-fit: contain; cursor: pointer; }
.res-ph { font-size: 12px; }
.res-meta { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; }
.pat-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.res-actions { display: flex; gap: 2px; }

/* 默认底图条 */
.preset-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed #eee;
}
.preset-bar .muted { color: #bfbfbf; }
.preset-card {
  position: relative;
  width: 72px;
  cursor: pointer;
  border: 2px solid transparent;
  border-radius: 6px;
  overflow: hidden;
  background: #fafafa;
}
.preset-card img { width: 100%; height: 56px; object-fit: cover; display: block; }
.preset-card.on { border-color: #1677ff; }
.preset-name {
  display: block;
  font-size: 11px;
  color: #595959;
  padding: 2px 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preset-del {
  position: absolute;
  top: 0;
  right: 2px;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  width: 14px;
  height: 14px;
  line-height: 12px;
  text-align: center;
  border-radius: 50%;
  font-size: 11px;
}

.preset-star { position: absolute; top: 0; left: 2px; color: #fff; text-shadow: 0 0 2px rgba(0,0,0,.6); font-size: 13px; line-height: 14px; }
.preset-star.on { color: #faad14; }
.preset-tag { display: block; font-size: 10px; color: #8c8c8c; padding: 0 4px 2px; }
.preset-tag.empty { color: #d9d9d9; }

.preset-rename { width: 64px; font-size: 11px; }
.preset-name { cursor: text; }

.preset-bar.active { outline: 2px dashed #91caff; outline-offset: 4px; border-radius: 6px; }

/* 预设卡片：名字可能很长（原文件名），一律单行省略，否则会把卡片撑变形 */
.preset-card { width: 84px; }
.preset-card img { height: 62px; }
.preset-name {
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-size: 11px;
  line-height: 15px;
  padding: 1px 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.preset-tag {
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-size: 10px;
  line-height: 14px;
  padding: 0 4px 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.preset-card.multi { box-shadow: 0 0 0 2px #52c41a inset; }
.multi-tip { color: #389e0d; margin-left: 6px; font-weight: 600; }

/* 名字给两行，长文件名也能看出是哪张；超出仍省略 */
.preset-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  white-space: normal;
  word-break: break-all;
  line-height: 14px;
  max-height: 30px;
}
.preset-card { width: 92px; }
.preset-add { flex: 0 0 auto; }
.preset-bar { align-items: flex-start; }

/* 移动按钮只在悬停时出现，不干扰选图 */
.preset-move {
  position: absolute;
  top: 50%;
  transform: translateY(-40%);
  color: #fff;
  background: rgba(0, 0, 0, .45);
  width: 14px; height: 18px; line-height: 16px;
  text-align: center; border-radius: 3px; font-size: 12px;
  display: none;
}
.preset-move.left { left: 2px; }
.preset-move.right { right: 2px; }
.preset-card:hover .preset-move { display: block; }
</style>
