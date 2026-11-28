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
              <img v-if="base.url" :src="base.url" alt="底图" title="点击看大图" @click.stop="openPreview(base.url)" />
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
            <div class="preset-head">
              <span class="hint">
                默认底图<span class="muted">Ctrl+V 可加 · Ctrl+点击多选</span>
                <b v-if="selectedFiles.length" class="multi-tip">已选 {{ selectedFiles.length }} × {{ patterns.length }}</b>
              </span>
              <span v-if="!presets.length" class="hint muted">还没有：传一张底图后点「存为默认」</span>
              <label class="link preset-add" @click.stop>
                + 上传
                <input type="file" accept="image/*" style="display: none" @change="pickPresetFile" />
              </label>
            </div>
            <div class="preset-list">
            <div
              v-for="p in presets"
              :key="p.file"
              class="preset-card"
              :class="{ on: base.name === p.file, multi: selectedFiles.includes(p.file) }"
              :title="p.name"
              @click="onPresetClick(p, $event)"
            >
              <div class="preset-thumb">
                <img :src="presetUrl(p.file)" :alt="p.name" title="双击看大图" @dblclick.stop="openPreview(presetUrl(p.file))" />
                <a-dropdown :trigger="['click']" @click.stop>
                  <a v-if="p.tag" class="preset-tag" :class="{ hide: p.name.includes(p.tag) }" @click.stop>{{ p.tag }}</a>
                  <a v-else class="preset-tag empty" @click.stop>+标签</a>
                  <template #overlay>
                    <a-menu @click="({ key }) => setTag(p, key)">
                      <a-menu-item v-for="t in PRESET_TAGS" :key="t">{{ t }}</a-menu-item>
                      <a-menu-item key="">清除标签</a-menu-item>
                    </a-menu>
                  </template>
                </a-dropdown>
                <a class="preset-star" :class="{ on: p.starred }" @click.stop="toggleStar(p)">{{ p.starred ? '★' : '☆' }}</a>
                <a class="preset-del" @click.stop="removePreset(p)">×</a>
                <a class="preset-move left" title="前移" @click.stop="movePreset(p, -1)">‹</a>
                <a class="preset-move right" title="后移" @click.stop="movePreset(p, 1)">›</a>
              </div>
              <a-input
                v-if="editingFile === p.file"
                v-model:value="editingName"
                size="small"
                class="preset-rename"
                @click.stop
                @press-enter="commitRename(p)"
                @blur="commitRename(p)"
              />
              <span
                v-else
                class="preset-name"
                :title="`${p.name}${p.width ? ' · ' + p.width + '×' + p.height : ''}（点击重命名）`"
                @click.stop="startRename(p)"
              >{{ p.name }}</span>
            </div>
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
                <img :src="p.url" :alt="p.name" title="点击看大图" @click.stop="openPreview(p.url)" />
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
        <a-button v-if="doneItems.length" @click="exportAllToDesktop">全部存桌面（{{ doneItems.length }}）</a-button>
        <a-button v-if="doneItems.length" @click="sendAllToCutout">全部送入抠图（{{ doneItems.length }}）</a-button>
        <span v-if="err" class="fail">{{ err }}</span>
      </div>
    </a-card>

    <a-modal v-model:open="previewOpen" :footer="null" width="76%" centered class="preview-modal">
      <img v-if="previewUrl" :src="previewUrl" style="width: 100%; display: block;" />
    </a-modal>

    <!-- 图案 vs 结果 对比：与自动抠图页「原图 vs 产物」同一套形态（全屏、并排、等高、各自 contain 不变形）。
         左侧默认是第二张输入「图案」（核对图案有没有被改字/改色/漏元素），可切到「底图」（核对场景/褶皱/透视有没有保住）。
         数据不新拉：图案 / 底图 / 结果的 blob 页面上都已经有了，直接复用。 -->
    <a-modal
      v-model:open="compareOpen"
      :title="`图案 vs 结果 · ${compareItem?.patternName ?? ''}${compareItem?.baseLabel ? ' · ' + compareItem.baseLabel : ''}`"
      width="100vw"
      wrap-class-name="compare-fullscreen"
      :footer="null"
      :z-index="1200"
    >
      <div v-if="compareMissing" class="hint" style="margin-bottom: 8px">{{ compareMissing }}</div>
      <div class="compare-grid">
        <figure class="compare-cell">
          <figcaption>
            <span class="compare-tag tag-src">参考图</span>
            <span class="hint">{{ compareLeftHint }}</span>
          </figcaption>
          <div v-if="compareLeftOptions.length > 1" class="compare-switch">
            <a-radio-group
              :value="compareLeftIndex"
              size="small"
              button-style="solid"
              @change="(e) => (compareLeftIndex = Number(e.target.value))"
            >
              <a-radio-button v-for="(o, i) in compareLeftOptions" :key="o.key" :value="i" :disabled="!o.url">
                {{ o.label }}
              </a-radio-button>
            </a-radio-group>
          </div>
          <div class="compare-stage">
            <a-image v-if="compareLeftUrl" :src="compareLeftUrl" :alt="compareLeftHint" />
            <span v-else class="hint">这张已不在页面上（图案被移除 / 底图被删），没法对比</span>
          </div>
        </figure>
        <figure class="compare-cell">
          <figcaption>
            <span class="compare-tag tag-out">结果（套图后）</span>
            <span class="hint" v-if="compareItem?.width">{{ compareItem.width }}×{{ compareItem.height }}</span>
          </figcaption>
          <div class="compare-stage">
            <a-image v-if="compareItem?.url" :src="compareItem.url" alt="结果" />
            <a-spin v-else size="large" />
          </div>
        </figure>
      </div>
      <div class="hint compare-foot">
        两张按同一高度对齐、各自居中不变形。左侧默认是「图案」，核对印花有没有改字、改色、漏元素；
        切到「底图」核对场景、褶皱、透视有没有保住。要单张看大图或下载，点图片或卡片上的「下载」。
      </div>
    </a-modal>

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
            <a-button v-if="it.url" size="small" type="link" @click="exportOne(it)">存桌面</a-button>
            <a-button v-if="it.url" size="small" type="link" @click="download(it)">下载</a-button>
            <a-button v-if="it.url" size="small" type="link" @click="sendOneToCutout(it)">送入抠图</a-button>
            <!-- 与自动抠图页的「对比」按钮同形态：没出图时禁用 + 提示，出图后并排看大图 -->
            <a-tooltip :title="it.url ? '图案 vs 结果 并排看大图' : '还没出图，先套一张'">
              <a-button size="small" type="link" :disabled="!it.url" @click="openCompare(it)">对比</a-button>
            </a-tooltip>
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
  exportSwapToDesktop,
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
/** 图片放大预览（底图/图案/预设双击都能看大图，省掉占屏面积） */
const previewOpen = ref(false);
const previewUrl = ref('');
function openPreview(url) {
  if (!url) return;
  previewUrl.value = url;
  previewOpen.value = true;
}
/** 图案：可多张（一张底图配多个印花 = 多 SKU） */
const patterns = reactive([]);

/* ── 图案 vs 结果 对比（与自动抠图页 openCompare 同形态）──────────────── */
const compareOpen = ref(false);
const compareKey = ref('');
const compareMissing = ref('');
/** 0 = 图案（第二张输入，默认），1 = 底图 */
const compareLeftIndex = ref(0);
// 用 computed 跟着 items 走：弹窗开着时点了「重试」，右侧会换成新结果，不会挂着旧图
const compareItem = computed(() => items.find((i) => i.key === compareKey.value) ?? null);
/** 底图 blob：预设走 presetBlobs；手动上传的底图只有当前那一张（base） */
function baseUrlOf(it) {
  if (!it) return '';
  return presetUrl(it.baseName) || (base.name === it.baseName ? base.url : '');
}
const compareLeftOptions = computed(() => {
  const it = compareItem.value;
  return [
    { key: 'pattern', label: '图案', hint: it?.patternName ?? '', url: patterns.find((p) => p.name === it?.patternName)?.url ?? '' },
    { key: 'base', label: '底图', hint: it?.baseLabel ?? it?.baseName ?? '', url: baseUrlOf(it) },
  ];
});
const compareLeftUrl = computed(() => compareLeftOptions.value[compareLeftIndex.value]?.url ?? '');
const compareLeftHint = computed(() => compareLeftOptions.value[compareLeftIndex.value]?.hint ?? '');

function openCompare(it) {
  if (!it?.url) return;
  compareKey.value = it.key;
  const opts = compareLeftOptions.value;
  // 每次打开都从「图案」看起；图案已被移除时退到底图，两张都没了就在弹窗里说明
  compareLeftIndex.value = opts[0].url ? 0 : (opts[1].url ? 1 : 0);
  const miss = opts.filter((o) => !o.url).map((o) => o.label);
  compareMissing.value = miss.length ? `页面上已没有：${miss.join(' / ')}（重新粘一次就能对比）` : '';
  compareOpen.value = true;
}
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

/**
 * 待跑数量必须**按当前 底图×图案 组合**算。
 * 原来用「组合数 - 已完成总数」：切换底图后，上一张底图已出好的图也被算成"已完成"，
 * 结果 todoCount 变 0、按钮直接禁用，看着像坏了。
 */
const todoCount = computed(() => {
  const bases = basesForRun();
  let n = 0;
  for (const b of bases) {
    for (const p of patterns) {
      const hit = items.find((i) => i.key === b.name + '||' + p.name);
      if (!hit || !hit.url) n += 1;
    }
  }
  return n;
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
      if (hit) usePreset(hit, false); // 恢复不记使用次数，避免与 loadPresets 互相触发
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

/**
 * 设为当前底图。
 * @param {boolean} recordUse 是否记一次使用。**自动恢复上次底图时必须传 false** ——
 *   否则 loadPresets → usePreset → 记使用 → 再 loadPresets 会形成死循环（实测把日志刷爆）。
 */
function usePreset(p, recordUse = true) {
  // 注意：这里**不** revoke 旧 base.url —— 它可能是预设缩略图共用的 blob，
  // revoke 掉会让列表里那张图同时裂开。只管换引用。
  Object.assign(base, { name: p.file, url: presetUrl(p.file), width: p.width ?? null, height: p.height ?? null });
  // 记住这次选的底图：下次打开直接选中（复用场景下底图选择 = 0 次点击）
  try { localStorage.setItem(LAST_BASE_KEY, p.file); } catch { /* 隐私模式下写不了，忽略 */ }
  if (!recordUse) return;
  // 只上报计数，**不再回调 loadPresets**：排序已改为「星标 → 创建时间」，
  // 使用次数不参与排序，没必要为它重新拉一次列表。
  updateSwapPresetMeta(p.file, { touch: true }).catch(() => {});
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

/** 存到桌面：由服务端写文件（浏览器不能指定下载路径，只有服务端能真的落到桌面） */
async function exportFiles(files) {
  const list = (files ?? []).filter(Boolean);
  if (!list.length) return;
  try {
    const r = await exportSwapToDesktop(list);
    if (r.failed?.length) message.warning(`存桌面：成功 ${r.count} 张，失败 ${r.failed.length} 张（${r.failed[0].error}）`);
    else message.success(`已存到桌面 ${r.count} 张 → ${r.dir}`);
  } catch (e) {
    message.error('存桌面失败：' + (e?.message ?? e));
  }
}

function exportOne(it) {
  if (!it?.file) return;
  return exportFiles([it.file]);
}

function exportAllToDesktop() {
  return exportFiles(doneItems.value.map((i) => i.file));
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
.slot-body { height: 150px; display: flex; align-items: center; justify-content: center; background: #fafafa; border-radius: 6px; overflow: hidden; }
.slot-body img { max-width: 100%; max-height: 100%; object-fit: contain; }
.slot-empty { font-size: 13px; color: #8c8c8c; }
.pat-grid { min-height: 150px; display: flex; flex-wrap: wrap; gap: 8px; align-content: flex-start; background: #fafafa; border-radius: 6px; padding: 8px; }
.pat-card { position: relative; width: 72px; height: 72px; border-radius: 6px; overflow: hidden; border: 1px solid #eee; background: #fff; }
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

/* 默认底图条（规格来自 Gemini 的紧凑方案：80×76、缩略图 52、单行名 11px） */
.preset-bar {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #eee;
}
.preset-bar.active { outline: 2px dashed #91caff; outline-offset: 4px; border-radius: 6px; }
.preset-bar .muted { color: #bfbfbf; font-size: 11px; }
.multi-tip { color: #389e0d; margin-left: 6px; font-weight: 600; }
.preset-add { flex: 0 0 auto; font-size: 12px; }

.preset-card {
  position: relative;
  width: 80px;
  box-sizing: border-box;
  padding: 2px;
  border: 2px solid transparent;
  border-radius: 6px;
  cursor: pointer;
  background: #fafafa;
}
.preset-card.on { border-color: #1677ff; }
.preset-card.multi { box-shadow: 0 0 0 2px #52c41a inset; }

.preset-thumb { position: relative; width: 100%; height: 52px; border-radius: 4px; overflow: hidden; }
.preset-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }

.preset-tag {
  position: absolute; left: 3px; bottom: 3px;
  padding: 0 4px; border-radius: 3px;
  font-size: 10px; line-height: 14px;
  background: rgba(0, 0, 0, .55); color: #fff;
}
.preset-tag.empty { background: rgba(0, 0, 0, .25); }
/* 名字里已含场景词（如「门口A」）时不再重复压胶囊 */
.preset-tag.hide { display: none; }

.preset-star {
  position: absolute; top: 1px; left: 2px;
  font-size: 12px; line-height: 13px;
  color: rgba(255, 255, 255, .9); text-shadow: 0 0 2px rgba(0, 0, 0, .7);
  opacity: 0;
}
.preset-star.on { color: #faad14; opacity: 1; }
.preset-card:hover .preset-star { opacity: 1; }

.preset-del {
  position: absolute; top: 0; right: 2px;
  width: 13px; height: 13px; line-height: 12px; text-align: center;
  font-size: 11px; border-radius: 50%; color: #fff;
  background: rgba(0, 0, 0, .45);
  opacity: 0;
}
.preset-card:hover .preset-del { opacity: 1; }

.preset-move {
  position: absolute; top: 50%; transform: translateY(-50%);
  width: 14px; height: 22px; line-height: 20px; text-align: center;
  font-size: 12px; border-radius: 3px; color: #fff;
  background: rgba(0, 0, 0, .45);
  display: none;
}
.preset-move.left { left: 1px; }
.preset-move.right { right: 1px; }
.preset-card:hover .preset-move { display: block; }

.preset-name {
  display: block; margin-top: 2px; padding: 0 2px;
  font-size: 11px; line-height: 16px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  cursor: text; color: #262626;
}
.preset-rename { width: 74px; font-size: 11px; }

/* 输入框收窄：图片够看即可，点击可放大看全部 */
.slot-body { padding: 4px; }
.slot-body img { cursor: zoom-in; }
.pat-card img { cursor: zoom-in; }
.preset-thumb img { cursor: zoom-in; }

/* 默认底图：标题与卡片分两行，避免卡片被挤到第二行 */
.preset-bar { flex-direction: column; align-items: stretch; gap: 6px; }
.preset-head { display: flex; align-items: center; gap: 8px; }
.preset-head .preset-add { margin-left: auto; }
.preset-list { display: flex; flex-wrap: wrap; gap: 6px; }
.preset-bar .muted { color: #bfbfbf; font-size: 11px; margin-left: 6px; }
.preview-modal .ant-modal-body { padding: 0; }

/* ── 图案 vs 结果 对比（与 cutout.vue 的 compare-* 同一套样式，改一处记得同步另一处）── */
.compare-switch { margin: 0 0 8px; }
.compare-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  align-items: stretch;
  flex: 1;
  min-height: 0;
}
.compare-cell { margin: 0; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.compare-cell figcaption { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex: none; }
.compare-tag { display: inline-block; padding: 1px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; color: #fff; }
.tag-src { background: #8c8c8c; }
.tag-out { background: #1677ff; }
.compare-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
}
.compare-stage :deep(.ant-image) { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.compare-stage :deep(.ant-image img) { max-width: 100%; max-height: 100%; object-fit: contain; }
.compare-foot { margin-top: 10px; flex: none; }
</style>

<!-- 全屏覆盖规则必须在非 scoped 块里（antd Modal 被 Teleport 到 body，拿不到 data-v 属性；见 cutout.vue 同名块的说明）。
     不能指望 cutout.vue 那份：那是懒加载路由，没进过抠图页时它的样式根本没注入。规则与那份逐条相同，重复注入无害。 -->
<style>
.compare-fullscreen .ant-modal { margin: 0; top: 0; padding-bottom: 0; }
.compare-fullscreen .ant-modal-content { display: flex; flex-direction: column; height: 100vh; border-radius: 0; }
.compare-fullscreen .ant-modal-header { flex: none; margin-bottom: 0; }
.compare-fullscreen .ant-modal-body { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
.compare-fullscreen .ant-modal-close { top: 12px; inset-inline-end: 16px; }
</style>
