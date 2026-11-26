<template>
  <div class="skc-page">
    <a-card size="small" class="mb">
      <template #title>
        <span>SKC 备图台账</span>
        <a-tag color="blue" style="margin-left: 8px">只记地垫</a-tag>
      </template>
      <template #extra>
        <span class="hint">按件数从多到少排：件数多的先改图（抽检不通过时这些 SKU 损失最大）</span>
      </template>

      <a-space wrap>
        <a-radio-group v-model:value="filter" button-style="solid" size="small" @change="load">
          <a-radio-button value="all">全部 {{ stats.skc }}</a-radio-button>
          <a-radio-button value="unreplaced">待改图 {{ stats.unreplaced }}</a-radio-button>
          <a-radio-button value="verified">已核验 {{ stats.verified }}</a-radio-button>
          <a-radio-button value="missing">有缺图 {{ stats.missingAssets }}</a-radio-button>
        </a-radio-group>
        <a-input-search v-model:value="q" placeholder="搜 SKC" allow-clear style="width: 180px" @search="load" />
        <a-button size="small" :loading="syncing" @click="syncMissing">巡检缺图</a-button>
        <a-button size="small" :loading="loading" @click="load">刷新</a-button>
      </a-space>

      <!-- 手动登记：从卖家中心复制 SKC 过来，直接判断要不要动手 -->
      <div class="add-bar">
        <a-textarea
          v-model:value="addText"
          :rows="2"
          placeholder="粘贴 SKC（可多个，换行/逗号/空格分隔）。登记后会告诉你：哪些是新的要处理、哪些之前已处理可跳过"
          allow-clear
        />
        <a-button type="primary" size="small" :loading="adding" @click="submitAdd">登记</a-button>
      </div>

      <a-alert
        v-if="addResult"
        class="add-result"
        :type="addResult.pending.length || addResult.added.length ? 'warning' : 'success'"
        show-icon
        closable
        @close="addResult = null"
      >
        <template #message>
          <span v-if="addResult.added.length">新增待处理 <b>{{ addResult.added.length }}</b> 个</span>
          <span v-if="addResult.pending.length">　之前存过但没处理完 <b>{{ addResult.pending.length }}</b> 个</span>
          <span v-if="addResult.skipHandled.length">　已处理过可跳过 <b class="ok">{{ addResult.skipHandled.length }}</b> 个</span>
        </template>
        <template #description>
          <div v-if="addResult.skipHandled.length" class="hint">
            可跳过：{{ addResult.skipHandled.map((x) => x.skcId).join('、') }}
          </div>
          <div v-if="addResult.pending.length" class="hint">
            待继续：{{ addResult.pending.map((x) => x.skcId).join('、') }}
          </div>
        </template>
      </a-alert>
    </a-card>

    <a-card size="small">
      <a-table
        :data-source="rows"
        :columns="columns"
        :loading="loading"
        :pagination="{ pageSize: 20, showSizeChanger: false }"
        size="small"
        row-key="skc_id"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'totalQty'">
            <b :class="{ danger: (record.totalQty ?? 0) >= 10 }">{{ record.totalQty ?? 0 }}</b>
          </template>
          <template v-else-if="column.key === 'status'">
            <a-tag :color="statusColor(record.replaced_status)">{{ statusText(record.replaced_status) }}</a-tag>
          </template>
          <template v-else-if="column.key === 'assets'">
            <span>在用 {{ record.assetsActive }}</span>
            <span v-if="record.assetsMissing" class="fail"> · 缺 {{ record.assetsMissing }}</span>
          </template>
          <template v-else-if="column.key === 'ops'">
            <a @click="openSkus(record)">展开 SKU</a>
            <a-divider type="vertical" />
            <a @click="openBatch(record)">批量套图</a>
            <a-divider type="vertical" />
            <a @click="mark(record, 'replaced')">已改图</a>
            <a-divider type="vertical" />
            <a @click="mark(record, 'unreplaced')">撤销</a>
          </template>
        </template>
        <template #expandedRowRender="{ record }">
          <a-table
            :data-source="skus[record.skc_id] || []"
            :columns="skuColumns"
            size="small"
            row-key="id"
            :pagination="false"
          />
        </template>
      </a-table>
    </a-card>

    <a-modal v-model:open="batchOpen" title="批量套图" width="560px" :footer="null">
      <div class="hint mb">SKC：<b>{{ batchSkc }}</b>　（同一时刻只能跑一个批次）</div>
      <a-form layout="vertical">
        <a-form-item label="底图（预设）">
          <a-select v-model:value="batchPreset" style="width: 100%" placeholder="选一张默认底图">
            <a-select-option v-for="p in presets" :key="p.file" :value="p.file">{{ p.name }}</a-select-option>
          </a-select>
        </a-form-item>
        <a-form-item label="图案（可多选，每张套一次）">
          <input type="file" accept="image/*" multiple @change="pickBatchPatterns" />
          <div v-if="batchPatterns.length" class="hint">已上传 {{ batchPatterns.length }} 张图案</div>
        </a-form-item>
        <a-form-item label="提示词（留空用默认）">
          <a-textarea v-model:value="batchPrompt" :rows="3" placeholder="留空则用服务端默认套图提示词" />
        </a-form-item>
      </a-form>
      <a-space>
        <a-button type="primary" :loading="starting" :disabled="job.running || !batchPreset || !batchPatterns.length" @click="startBatch">开始套图</a-button>
        <a-button :disabled="job.running" @click="batchOpen = false">关闭</a-button>
      </a-space>
      <div v-if="job.running || job.total" class="mt">
        <a-progress :percent="job.total ? Math.round(((job.done + job.failed) / job.total) * 100) : 0" />
        <div class="hint">
          进度 {{ job.done }}/{{ job.total }}，失败 {{ job.failed }}，跳过 {{ job.skipped }}
          <span v-if="job.current">　当前 SKU：{{ job.current }}</span>
        </div>
        <div v-if="job.lastError" class="fail">最近错误：{{ job.lastError }}</div>
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchSkcLedger, fetchSkcSkus, syncSkcMissing, setSkcStatus, startSkcBatch, fetchSkcBatchStatus, addSkcs } from '@/api/skc';
import { fetchSwapPresets, uploadSwapImage } from '@/api/temu';

const rows = ref([]);
const stats = reactive({ skc: 0, unreplaced: 0, verified: 0, missingAssets: 0 });
const skus = reactive({});
const filter = ref('unreplaced'); // 默认看「还没改图」的，这才是日常要处理的清单
const q = ref('');
const loading = ref(false);
const syncing = ref(false);

const columns = [
  { title: 'SKC', dataIndex: 'skc_id', key: 'skc_id', width: 160 },
  { title: '类目依据', dataIndex: 'category_hit', key: 'category_hit', width: 120 },
  { title: '图片', key: 'assets', width: 120 },
  { title: 'SKU', dataIndex: 'skuCount', key: 'skuCount', width: 60 },
  {
    title: '件数', dataIndex: 'totalQty', key: 'totalQty', width: 70, align: 'right',
    // 件数决定风险：抽检不通过是这个 SKU 后面全部订单一起承担
    sorter: (a, b) => (a.totalQty ?? 0) - (b.totalQty ?? 0),
    defaultSortOrder: 'descend',
  },
  { title: '替换状态', key: 'status', width: 130 },
  { title: '最近订单', dataIndex: 'last_order_at', key: 'last_order_at', width: 170, customRender: ({ text }) => (text ? new Date(text).toLocaleString() : '—') },
  { title: '操作', key: 'ops' },
];

const skuColumns = [
  { title: '订单', dataIndex: 'order_id', key: 'order_id', width: 180 },
  { title: 'SKU', dataIndex: 'sku_id', key: 'sku_id', width: 160 },
  { title: '规格', dataIndex: 'spec_raw', key: 'spec_raw' },
  { title: '套图产物', dataIndex: 'mockup_path', key: 'mockup_path' },
  { title: '状态', dataIndex: 'job_state', key: 'job_state', width: 90 },
];

const statusText = (s) => ({
  unreplaced: '未替换', partial_replaced: '部分替换', replaced_unverified: '未核验', replaced_verified: '已核验',
}[s] ?? s);
const statusColor = (s) => ({
  unreplaced: 'default', partial_replaced: 'orange', replaced_unverified: 'gold', replaced_verified: 'green',
}[s] ?? 'default');

async function load() {
  loading.value = true;
  try {
    const r = await fetchSkcLedger({ filter: filter.value, q: q.value });
    rows.value = r.items ?? [];
    Object.assign(stats, r.stats ?? {});
  } catch (e) {
    message.error('读取台账失败：' + (e?.message ?? e));
  } finally {
    loading.value = false;
  }
}

async function syncMissing() {
  syncing.value = true;
  try {
    const r = await syncSkcMissing();
    message.success(`巡检 ${r.checked} 个文件，发现缺图 ${r.missing} 个`);
    await load();
  } catch (e) {
    message.error('巡检失败：' + (e?.message ?? e));
  } finally {
    syncing.value = false;
  }
}

async function openSkus(record) {
  if (skus[record.skc_id]) { delete skus[record.skc_id]; return; }
  try {
    const r = await fetchSkcSkus(record.skc_id);
    skus[record.skc_id] = r.items ?? [];
  } catch (e) {
    message.error('读取 SKU 失败：' + (e?.message ?? e));
  }
}

async function mark(record, status) {
  try {
    const r = await setSkcStatus(record.skc_id, status);
    if (r.status === 'replaced_unverified') message.warning(`已标记，但未通过核验：${r.note ?? ''}`);
    else message.success('已标记：' + statusText(r.status));
    await load();
  } catch (e) {
    message.error('标记失败：' + (e?.message ?? e));
  }
}

/* ── 手动登记 SKC ─────────────────────────────────── */
const addText = ref('');
const adding = ref(false);
const addResult = ref(null);

/**
 * 登记后立刻回答「要不要动手」：
 * 新增=要处理；pending=之前存过但没做完；skipHandled=已处理过可跳过。
 */
async function submitAdd() {
  const ids = String(addText.value || '').split(/[\s,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (!ids.length) { message.warning('请先粘贴 SKC'); return; }
  adding.value = true;
  try {
    const r = await addSkcs(ids);
    addResult.value = r;
    addText.value = '';
    const skip = r.skipHandled.length;
    if (r.added.length || r.pending.length) message.warning(`新增 ${r.added.length} 个待处理，${r.pending.length} 个没处理完${skip ? `，${skip} 个可跳过` : ''}`);
    else message.success(`这 ${skip} 个之前都处理过了，不用再动`);
    await load();
  } catch (e) {
    message.error('登记失败：' + (e?.message ?? e));
  } finally {
    adding.value = false;
  }
}

/* ── 批量套图 ─────────────────────────────────────── */
const batchOpen = ref(false);
const batchSkc = ref('');
const batchPreset = ref(undefined);
const batchPatterns = ref([]);
const batchPrompt = ref('');
const presets = ref([]);
const starting = ref(false);
const job = reactive({ running: false, total: 0, done: 0, failed: 0, skipped: 0, current: null, lastError: null });
let timer = null;

async function openBatch(record) {
  batchSkc.value = record.skc_id;
  batchPatterns.value = [];
  batchOpen.value = true;
  if (!presets.value.length) {
    try { presets.value = (await fetchSwapPresets())?.items ?? []; } catch { /* 列表失败不阻塞 */ }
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
    const r = await startSkcBatch({
      skcId: batchSkc.value, presetFile: batchPreset.value, patterns: batchPatterns.value, prompt: batchPrompt.value,
    });
    if (r.started === false) { message.info(r.note || '没有需要出图的 SKU'); await load(); return; }
    message.success(`已启动，共 ${r.total} 个 SKU（跳过 ${r.skipped}）`);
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
  } catch { /* 轮询失败下轮再试 */ }
}

function startPolling() {
  if (timer) clearInterval(timer);
  timer = setInterval(async () => {
    await pollOnce();
    if (!job.running) { clearInterval(timer); timer = null; }
  }, 5000);
}

onMounted(() => { load(); });

// 轮询是 5 秒一次的自循环：不在这里清掉，离开页面后它会一直跑并继续打接口
onBeforeUnmount(() => {
  if (timer) { clearInterval(timer); timer = null; }
});
</script>

<style scoped>
.skc-page .hint { color: #8c8c8c; font-size: 12px; }
.skc-page .fail { color: #cf1322; }
.skc-page :deep(.ant-table-expanded-row) { background: #fafafa; }

.mb { margin-bottom: 10px; }
.mt { margin-top: 14px; }

.skc-page .danger { color: #cf1322; }

.add-bar { display: flex; gap: 8px; align-items: flex-start; margin-top: 10px; }
.add-bar :deep(textarea) { font-size: 12px; }
.add-result { margin-top: 10px; }
.add-result .ok { color: #389e0d; }
</style>
