<template>
  <div class="pod-workbench">
    <!-- 顶部：目录一览。把「图放哪、产物在哪」摆在最上面，因为这页的主线就是手工搬文件 -->
    <a-card size="small" class="dirs">
      <a-row :gutter="12" align="middle">
        <a-col :span="6">
          <div class="dir-item">
            <div class="dir-label">待处理（源图）</div>
            <div class="dir-path" :title="dirs.inputDir">{{ tailPath(dirs.inputDir) }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.inputDir)">复制</a-button>
              <a-button size="small" type="link" @click="reveal('in')">打开</a-button>
            </a-space>
          </div>
        </a-col>
        <a-col :span="6">
          <div class="dir-item">
            <div class="dir-label">收件箱（豆包下载的图丢这里）</div>
            <div class="dir-path" :title="dirs.receivedDir">{{ tailPath(dirs.receivedDir) }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.receivedDir)">复制</a-button>
              <a-button size="small" type="link" @click="reveal('received')">打开</a-button>
            </a-space>
          </div>
        </a-col>
        <a-col :span="6">
          <div class="dir-item">
            <div class="dir-label">产物（已归档）</div>
            <div class="dir-path" :title="dirs.outDir">{{ tailPath(dirs.outDir) }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.outDir)">复制</a-button>
              <a-button size="small" type="link" @click="reveal('out')">打开</a-button>
            </a-space>
          </div>
        </a-col>
        <a-col :span="6">
          <div class="dir-item">
            <div class="dir-label">提示词留档</div>
            <div class="dir-path" :title="dirs.promptDir">{{ tailPath(dirs.promptDir) }}</div>
            <a-space size="small">
              <a-button size="small" type="link" @click="copyText(dirs.promptDir)">复制</a-button>
              <a-button size="small" type="link" @click="reveal('prompts')">打开</a-button>
            </a-space>
          </div>
        </a-col>
      </a-row>
    </a-card>

    <a-row :gutter="12" class="body">
      <!-- 左：项列表 -->
      <a-col :span="8">
        <a-card size="small" :body-style="{ padding: '8px' }">
          <template #title>
            <span>待处理项</span>
            <a-tag v-if="counts.total" style="margin-left: 8px">{{ counts.done }}/{{ counts.total }} 已归档</a-tag>
          </template>
          <template #extra>
            <a-button size="small" :loading="loading" @click="reload">刷新</a-button>
          </template>

          <a-empty v-if="!items.length" description="输入目录里还没有图片">
            <a-button size="small" @click="reveal('in')">打开源图目录</a-button>
          </a-empty>

          <div v-else class="item-list">
            <div
              v-for="it in items"
              :key="it.base"
              class="item"
              :class="{ active: it.base === current?.base }"
              @click="select(it)"
            >
              <div class="item-main">
                <div class="item-name">{{ it.srcFile }}</div>
                <div class="item-sub">
                  {{ it.srcWidth ? `${it.srcWidth}×${it.srcHeight}` : '尺寸未知' }}
                  · {{ humanBytes(it.srcBytes) }}
                  <span v-if="it.ratio"> · {{ it.ratio }}</span>
                </div>
              </div>
              <a-tag :color="it.done ? 'green' : (it.prompt ? 'blue' : 'default')" style="margin: 0">
                {{ it.done ? '已归档' : (it.prompt ? '已出词' : '待出词') }}
              </a-tag>
            </div>
          </div>
        </a-card>
      </a-col>

      <!-- 右：选中项详情 -->
      <a-col :span="16">
        <a-empty v-if="!current" description="从左边选一张图" />
        <template v-else>
          <!-- 预览：源图 / 产物。列表里不做缩略图（要管一堆 blob 生命周期），
               只预览当前这张 —— 而这恰好就是人工目检真正要看的那张 -->
          <a-card size="small" title="对照查看" class="mb">
            <a-row :gutter="12">
              <a-col :span="12">
                <div class="prev-label">源图（实拍）</div>
                <div class="prev-box">
                  <img v-if="srcUrl" :src="srcUrl" alt="源图" />
                  <a-spin v-else />
                </div>
              </a-col>
              <a-col :span="12">
                <div class="prev-label">
                  产物<span v-if="current.done">（已归档 {{ current.outFile }}）</span>
                  <span v-else>（还没归档）</span>
                </div>
                <div class="prev-box">
                  <img v-if="outUrl" :src="outUrl" alt="产物" />
                  <div v-else class="prev-empty">归档后在这里看结果</div>
                </div>
              </a-col>
            </a-row>
          </a-card>

          <!-- 提示词：这页的主产物。可编辑 → 复制 → 贴到豆包 -->
          <a-card size="small" class="mb">
            <template #title>
              <span>提示词</span>
              <a-tag v-if="current.prompt" style="margin-left: 8px" color="blue">
                {{ current.promptFrom === 'cache' ? '来自缓存' : '刚生成' }}
              </a-tag>
              <span v-if="promptMs" class="dim" style="margin-left: 8px">Codex 耗时 {{ (promptMs / 1000).toFixed(0) }}s</span>
            </template>
            <template #extra>
              <a-space size="small">
                <a-button size="small" :loading="gening" @click="genPrompt(false)">
                  {{ current.prompt ? '重新看图生成' : '生成提示词' }}
                </a-button>
                <a-button size="small" :disabled="!promptDraft" @click="savePrompt">保存改动</a-button>
                <a-button size="small" type="primary" :disabled="!promptDraft" @click="copyPrompt">复制提示词</a-button>
              </a-space>
            </template>

            <template v-if="!current.prompt && !promptDraft && !gening">
              <a-empty description="还没生成提示词" />
            </template>

            <a-space v-if="current.prompt || promptDraft" class="ratio-bar" align="center">
              <span class="dim">宽高比</span>
              <a-input v-model:value="ratioDraft" size="small" style="width: 80px" placeholder="3:4" />
              <a-button size="small" :disabled="!ratioDraft" @click="genPrompt(false)">套用</a-button>
            </a-space>
            <!-- 这段警告必须单独占一行：放进 a-space 里它会换行，而 a-space 的高度不跟着长，
                 下面的文本框就会把它盖掉（实际截图里已经盖了） -->
            <div v-if="current.prompt || promptDraft" class="hint" style="margin-bottom: 6px">
              默认按源图 {{ current.ratio || '未知' }}。⚠ 源图若是平台方图裁出来的，这个比例可能不等于商品真实比例，请按商品确认。
            </div>

            <a-textarea
              v-if="current.prompt || promptDraft || gening"
              v-model:value="promptDraft"
              :auto-size="{ minRows: 6, maxRows: 14 }"
              placeholder="提示词会出现在这里（可手工改）"
            />
            <div class="hint" style="margin-top: 6px">
              顺序：生成提示词 → 复制 → 贴到豆包出图 → 下载 → 丢进收件箱 → 在下面归档。
            </div>
          </a-card>

          <!-- 归档：全程手工搬文件，但改名/留档/防覆盖由工具做 -->
          <a-card size="small" title="收结果（归档）">
            <template v-if="current.done">
              <a-space>
                <a-tag color="green">已归档 {{ current.outFile }}</a-tag>
                <span class="dim">
                  {{ current.outWidth ? `${current.outWidth}×${current.outHeight}` : '尺寸未知' }}
                  · {{ humanBytes(current.outBytes) }}
                </span>
                <a-button size="small" danger @click="unarchive">撤销归档</a-button>
              </a-space>
            </template>
            <template v-else>
              <a-space wrap>
                <a-button type="primary" :disabled="!received.length" @click="attach(received[0]?.file)">
                  接收最新一张{{ received.length ? `（${received[0].file}）` : '' }}
                </a-button>
                <a-select
                  v-if="received.length"
                  :value="undefined"
                  style="width: 320px"
                  size="small"
                  placeholder="或者在收件箱里手工选一张"
                  :options="receivedOptions"
                  @select="attach"
                />
                <a-button size="small" @click="reveal('received')">打开收件箱</a-button>
                <a-button size="small" @click="reload">刷新收件箱</a-button>
              </a-space>
              <div class="hint" style="margin-top: 6px">
                收件箱现有 {{ received.length }} 张。
                归档 = 把它移成 <code>out/{{ current.base }}.&lt;后缀&gt;</code> 并写一份 <code>.prompt.txt</code>。
                移动不是复制，所以不会重复认领；已归档的名字不会被覆盖。
              </div>
            </template>
          </a-card>
        </template>
      </a-col>
    </a-row>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { message } from 'ant-design-vue';
import {
  fetchWorkbenchState, genWorkbenchPrompt, saveWorkbenchPrompt, attachWorkbenchResult,
  unarchiveWorkbenchResult, revealWorkbenchDir, fetchWorkbenchImage,
} from '@/api/temu';

const loading = ref(false);
const gening = ref(false);
const promptMs = ref(0);
const dirs = reactive({ inputDir: '', outDir: '', receivedDir: '', promptDir: '' });
const counts = reactive({ total: 0, prompted: 0, done: 0, received: 0 });
const items = ref([]);
const received = ref([]);
const currentBase = ref(null);
const promptDraft = ref('');
const ratioDraft = ref('');

const current = computed(() => items.value.find((i) => i.base === currentBase.value) ?? null);
const receivedOptions = computed(() => received.value.map((f) => ({
  value: f.file,
  label: `${f.file}　${f.width ? `${f.width}×${f.height}` : '尺寸未知'}　${humanBytes(f.bytes)}`,
})));

/* ── 预览：blob object URL ──────────────────────
   两个 URL 分开管，切换项时必须 revoke，否则 4MB 一张、点几十下就把内存吃满。 */
const srcUrl = ref('');
const outUrl = ref('');

function revoke(urlRef) {
  if (urlRef.value) URL.revokeObjectURL(urlRef.value);
  urlRef.value = '';
}

async function loadPreview(dir, name, urlRef) {
  revoke(urlRef);
  if (!name) return;
  try {
    const blob = await fetchWorkbenchImage(dir, name);
    // 切换过程中又换项了：这个 URL 已经没人用，直接丢掉
    if (!blob) return;
    urlRef.value = URL.createObjectURL(blob);
  } catch {
    // 预览失败只是看不到图，不该弹错打断流程（下发文件时后端已明确报错）
  }
}

/** 选中项变化 → 同步提示词草稿与两张预览图 */
watch(current, (it) => {
  promptDraft.value = it?.prompt ?? '';
  // 比例草稿单独管：它是「下次生成时用哪个比例」，而不是提示词的内容本身
  ratioDraft.value = it?.prompt?.match(/，([\d.]+:[\d.]+)$/)?.[1] ?? it?.ratio ?? '';
  promptMs.value = 0;
  loadPreview('in', it?.srcFile, srcUrl);
  loadPreview('out', it?.outFile, outUrl);
}, { immediate: true });

onBeforeUnmount(() => {
  revoke(srcUrl);
  revoke(outUrl);
});

/* ── 数据 ─────────────────────────────────────── */
async function reload(keepSelection = true) {
  loading.value = true;
  try {
    const r = await fetchWorkbenchState();
    Object.assign(dirs, r.dirs);
    Object.assign(counts, r.counts);
    items.value = r.items;
    received.value = r.received;
    // 默认选中第一个还没归档的，省一次点击
    if (!keepSelection || !items.value.some((i) => i.base === currentBase.value)) {
      currentBase.value = (items.value.find((i) => !i.done) ?? items.value[0])?.base ?? null;
    }
  } catch (e) {
    message.error('读工作台状态失败：' + e.message);
  } finally {
    loading.value = false;
  }
}

function select(it) {
  currentBase.value = it.base;
}

/* ── 提示词 ───────────────────────────────────── */
async function genPrompt(regenerate) {
  const base = current.value?.base;
  if (!base) return;
  gening.value = true;
  try {
    const r = await genWorkbenchPrompt(base, { regenerate, ratio: ratioDraft.value || undefined });
    promptDraft.value = r.prompt;
    ratioDraft.value = r.prompt.match(/，([\d.]+:[\d.]+)$/)?.[1] ?? ratioDraft.value;
    promptMs.value = r.ms ?? 0;
    const label = {
      cache: '用的是已缓存的提示词',
      'cache-ratio': '只换了结尾的比例（没重跑 Codex）',
      codex: `Codex 出词完成（${((r.ms ?? 0) / 1000).toFixed(0)}s）`,
    }[r.from] ?? '完成';
    message.success(label);
    await reload();
  } catch (e) {
    message.error('生成提示词失败：' + e.message);
  } finally {
    gening.value = false;
  }
}

async function savePrompt() {
  const base = current.value?.base;
  if (!base) return;
  try {
    await saveWorkbenchPrompt(base, promptDraft.value);
    message.success('提示词已保存');
    await reload();
  } catch (e) {
    message.error('保存失败：' + e.message);
  }
}

async function copyPrompt() {
  await copyText(promptDraft.value, '提示词已复制，去豆包粘贴');
}

/* ── 归档 ─────────────────────────────────────── */
async function attach(file) {
  const base = current.value?.base;
  if (!base || !file) return;
  try {
    const r = await attachWorkbenchResult(base, file);
    message.success(`已归档 → ${r.outFile}${r.promptSaved ? '（含提示词留档）' : '（没找到提示词，未留档）'}`);
    await reload();
  } catch (e) {
    message.error('归档失败：' + e.message);
  }
}

async function unarchive() {
  const base = current.value?.base;
  if (!base) return;
  try {
    const r = await unarchiveWorkbenchResult(base);
    message.success(`已撤销，产物回到收件箱：${r.movedTo}`);
    await reload();
  } catch (e) {
    message.error('撤销失败：' + e.message);
  }
}

/* ── 小工具 ───────────────────────────────────── */
async function copyText(text, okMsg = '已复制') {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    message.success(okMsg);
  } catch {
    message.warning('浏览器不允许自动复制，请手工选中复制');
  }
}

/**
 * 只显示路径尾部几段。四个目录的前缀完全一样（都在项目的 data/pod 下），
 * 显示头部的话四个都叫「C:\Users\wanghanhao\Desktop\temu管理...」，根本看不出区别。
 * 完整路径仍在 title 里，复制按钮复制的也是完整路径。
 */
function tailPath(p, n = 3) {
  if (!p) return '';
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts.slice(-n).join('\\');
}

function humanBytes(n) {
  if (!n) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

async function reveal(which) {
  try {
    const r = await revealWorkbenchDir(which);
    if (!r.opened) message.info(`请手工打开：${r.path}`);
  } catch (e) {
    message.error('打开目录失败：' + e.message);
  }
}

onMounted(reload);
</script>

<style scoped>
.pod-workbench {
  padding: 12px;
}
.dirs .dir-item {
  border-left: 2px solid #1677ff;
  padding-left: 8px;
}
.dir-label {
  font-size: 12px;
  color: #888;
}
.dir-path {
  font-size: 12px;
  font-family: Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin: 2px 0;
}
.body {
  margin-top: 12px;
}
.item-list {
  max-height: calc(100vh - 340px);
  overflow-y: auto;
}
.item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: 6px;
  cursor: pointer;
}
.item:hover {
  background: #f5f5f5;
}
.item.active {
  background: #e6f4ff;
}
.item-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-sub {
  font-size: 12px;
  color: #888;
}
.prev-label {
  font-size: 12px;
  color: #888;
  margin-bottom: 4px;
}
.prev-box {
  height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  border: 1px solid #f0f0f0;
  border-radius: 6px;
  overflow: hidden;
}
.prev-box img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.prev-empty {
  color: #bbb;
  font-size: 13px;
}
.mb {
  margin-bottom: 12px;
}
.ratio-bar {
  margin-bottom: 6px;
}
.dim {
  color: #888;
  font-size: 12px;
}
.hint {
  color: #888;
  font-size: 12px;
}
</style>
