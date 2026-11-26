<template>
  <div class="skc-page">
    <!-- 一行登记：粘贴 SKC 就能判断要不要动手 -->
    <div class="bar">
      <a-input
        v-model:value="addText"
        size="small"
        placeholder="粘贴 SKC（可多个，逗号/空格/换行分隔）"
        allow-clear
        @press-enter="submitAdd"
      />
      <a-button type="primary" size="small" :loading="adding" @click="submitAdd">登记</a-button>
      <a-button size="small" :loading="loading" @click="load">刷新</a-button>
    </div>

    <div v-if="addTip" class="tip" :class="{ warn: addTip.warn }" @click="addTip = null">{{ addTip.text }}</div>

    <div class="bar2">
      <a-radio-group v-model:value="filter" size="small" button-style="solid" @change="load">
        <a-radio-button value="unreplaced">待改图 {{ stats.unreplaced }}</a-radio-button>
        <a-radio-button value="all">全部 {{ stats.skc }}</a-radio-button>
      </a-radio-group>
      <a-input v-model:value="q" size="small" placeholder="搜 SKC" allow-clear class="q" @press-enter="load" />
    </div>

    <a-table
      :data-source="rows"
      :columns="columns"
      :loading="loading"
      :pagination="rows.length > 30 ? { pageSize: 30, size: 'small' } : false"
      size="small"
      row-key="skc_id"
      class="tbl"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'totalQty'">
          <b :class="{ danger: (record.totalQty ?? 0) >= 10 }">{{ record.totalQty ?? 0 }}</b>
        </template>
        <template v-else-if="column.key === 'status'">
          <a-tag :color="statusColor(record.replaced_status)">{{ statusText(record.replaced_status) }}</a-tag>
        </template>
        <template v-else-if="column.key === 'ops'">
          <a @click="mark(record, 'replaced')">已改</a>
          <a-divider type="vertical" />
          <a @click="openBatch(record)">套图</a>
          <a-divider type="vertical" />
          <a @click="mark(record, 'unreplaced')">撤销</a>
        </template>
      </template>
    </a-table>

    <a-modal v-model:open="batchOpen" title="批量套图" width="520px" :footer="null">
      <div class="hint mb">SKC：<b>{{ batchSkc }}</b></div>
      <a-form layout="vertical">
        <a-form-item label="底图">
          <a-select v-model:value="batchPreset" size="small" style="width: 100%" placeholder="选一张默认底图">
            <a-select-option v-for="p in presets" :key="p.file" :value="p.file">{{ p.name }}</a-select-option>
          </a-select>
        </a-form-item>
        <a-form-item label="图案（可多选）">
          <input type="file" accept="image/*" multiple @change="pickBatchPatterns" />
          <div v-if="batchPatterns.length" class="hint">已上传 {{ batchPatterns.length }} 张</div>
        </a-form-item>
      </a-form>
      <a-space>
        <a-button type="primary" size="small" :loading="starting" :disabled="job.running || !batchPreset || !batchPatterns.length" @click="startBatch">开始</a-button>
        <a-button size="small" :disabled="job.running" @click="batchOpen = false">关闭</a-button>
      </a-space>
      <div v-if="job.running || job.total" class="mt">
        <a-progress :percent="job.total ? Math.round(((job.done + job.failed) / job.total) * 100) : 0" size="small" />
        <div class="hint">{{ job.done }}/{{ job.total }}<span v-if="job.failed">　失败 {{ job.failed }}</span><span v-if="job.current">　{{ job.current }}</span></div>
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchSkcLedger, setSkcStatus, startSkcBatch, fetchSkcBatchStatus, addSkcs } from '@/api/skc';
import { fetchSwapPresets, uploadSwapImage } from '@/api/temu';

const rows = ref([]);
const stats = reactive({ skc: 0, unreplaced: 0 });
const filter = ref('unreplaced'); // 默认只看没改图的：这才是日常要处理的清单
const q = ref('');
const loading = ref(false);

const columns = [
  { title: 'SKC', dataIndex: 'skc_id', key: 'skc_id' },
  {
    title: '件数', dataIndex: 'totalQty', key: 'totalQty', width: 70, align: 'right',
    // 件数决定风险：抽检不通过赔的是这个 SKU 后面全部订单
    sorter: (a, b) => (a.totalQty ?? 0) - (b.totalQty ?? 0),
    defaultSortOrder: 'descend',
  },
  { title: '状态', key: 'status', width: 96 },
  { title: '操作', key: 'ops', width: 150 },
];

const statusText = (s) => ({
  unreplaced: '待改图', partial_replaced: '部分替换', replaced_unverified: '未核验', replaced_verified: '已改图',
}[s] ?? s);
const statusColor = (s) => ({
  unreplaced: 'red', partial_replaced: 'orange', replaced_unverified: 'gold', replaced_verified: 'green',
}[s] ?? 'default');

async function load() {
  loading.value = true;
  try {
    const r = await fetchSkcLedger({ filter: filter.value, q: q.value });
    rows.value = r.items ?? [];
    Object.assign(stats, r.stats ?? {});
  } catch (e) {
    message.error('读取失败：' + (e?.message ?? e));
  } finally {
    loading.value = false;
  }
}

/* ── 登记 SKC ─────────────────────────────────────── */
const addText = ref('');
const adding = ref(false);
const addTip = ref(null);

async function submitAdd() {
  const ids = String(addText.value || '').split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (!ids.length) { message.warning('请先粘贴 SKC'); return; }
  adding.value = true;
  try {
    const r = await addSkcs(ids);
    addText.value = '';
    const parts = [];
    if (r.added.length) parts.push(`新增 ${r.added.length} 个（要改图）`);
    if (r.pending.length) parts.push(`已登记过 ${r.pending.length} 个（还没改完）`);
    if (r.skipHandled.length) parts.push(`已改过 ${r.skipHandled.length} 个（可跳过）`);
    const dup = r.pending.length + r.skipHandled.length;
    addTip.value = {
      warn: !!(r.added.length || r.pending.length),
      text: (parts.join('，') || '全部已处理过') + (dup ? `　未重复登记` : ''),
    };
    await load();
  } catch (e) {
    message.error('登记失败：' + (e?.message ?? e));
  } finally {
    adding.value = false;
  }
}

async function mark(record, status) {
  try {
    const r = await setSkcStatus(record.skc_id, status);
    if (r.status === 'replaced_unverified') message.warning(`已标记，但未通过核验：${r.note ?? ''}`);
    else message.success('已改图');
    await load();
  } catch (e) {
    message.error('标记失败：' + (e?.message ?? e));
  }
}

/* ── 批量套图 ─────────────────────────────────────── */
const batchOpen = ref(false);
const batchSkc = ref('');
const batchPreset = ref(undefined);
const batchPatterns = ref([]);
const presets = ref([]);
const starting = ref(false);
const job = reactive({ running: false, total: 0, done: 0, failed: 0, current: null });
let timer = null;

async function openBatch(record) {
  batchSkc.value = record.skc_id;
  batchPatterns.value = [];
  batchOpen.value = true;
  if (!presets.value.length) {
    try { presets.value = (await fetchSwapPresets())?.items ?? []; } catch { /* 失败不阻塞 */ }
  }
  await pollOnce();
  if (job.running) startPolling();
}

async function pickBatchPatterns(ev) {
  const files = Array.from(ev?.target?.files ?? []);
  if (ev?.target) ev.target.value = '';
  for (const f of files) {
    try {
      const r = await uploadSwapImage('pattern', f);
      batchPatterns.value.push(r.name);
    } catch (e) {
      message.error('图案上传失败：' + (e?.message ?? e));
    }
  }
}

async function startBatch() {
  starting.value = true;
  try {
    const r = await startSkcBatch({ skcId: batchSkc.value, presetFile: batchPreset.value, patterns: batchPatterns.value });
    if (r.started === false) { message.info(r.note || '没有需要出图的 SKU'); await load(); return; }
    message.success(`已启动，共 ${r.total} 个`);
    startPolling();
  } catch (e) {
    message.error('启动失败：' + (e?.message ?? e));
  } finally {
    starting.value = false;
  }
}

async function pollOnce() {
  try {
    const r = await fetchSkcBatchStatus();
    Object.assign(job, r || {});
    if (!r?.running && r?.total) await load();
  } catch { /* 下轮再试 */ }
}

function startPolling() {
  if (timer) clearInterval(timer);
  timer = setInterval(async () => {
    await pollOnce();
    if (!job.running) { clearInterval(timer); timer = null; }
  }, 5000);
}

onMounted(load);

// 轮询是自循环，离开页面必须清掉，否则会一直打接口
onBeforeUnmount(() => {
  if (timer) { clearInterval(timer); timer = null; }
});
</script>

<style scoped>
.skc-page { padding: 12px; }
.bar { display: flex; gap: 8px; margin-bottom: 8px; }
.bar2 { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
.bar2 .q { width: 150px; margin-left: auto; }
.tip { font-size: 12px; padding: 4px 8px; margin-bottom: 8px; border-radius: 4px; background: #f6ffed; color: #389e0d; cursor: pointer; }
.tip.warn { background: #fffbe6; color: #ad6800; }
.hint { color: #8c8c8c; font-size: 12px; }
.mb { margin-bottom: 8px; }
.mt { margin-top: 10px; }
.danger { color: #cf1322; }
.tbl :deep(.ant-table-cell) { padding: 6px 8px !important; }
</style>