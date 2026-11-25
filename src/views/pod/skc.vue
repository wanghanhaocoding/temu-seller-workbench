<template>
  <div class="skc-page">
    <a-card size="small" class="mb">
      <template #title>
        <span>SKC 备图台账</span>
        <a-tag color="blue" style="margin-left: 8px">只记地垫</a-tag>
      </template>
      <template #extra>
        <span class="hint">拉取时自动登记；本地图删了只标「缺图」，台账记录不丢</span>
      </template>

      <a-space wrap>
        <a-radio-group v-model:value="filter" button-style="solid" size="small" @change="load">
          <a-radio-button value="all">全部 {{ stats.skc }}</a-radio-button>
          <a-radio-button value="unreplaced">未替换 {{ stats.unreplaced }}</a-radio-button>
          <a-radio-button value="verified">已核验 {{ stats.verified }}</a-radio-button>
          <a-radio-button value="missing">有缺图 {{ stats.missingAssets }}</a-radio-button>
        </a-radio-group>
        <a-input-search v-model:value="q" placeholder="搜 SKC" allow-clear style="width: 180px" @search="load" />
        <a-button size="small" :loading="syncing" @click="syncMissing">巡检缺图</a-button>
        <a-button size="small" :loading="loading" @click="load">刷新</a-button>
      </a-space>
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
          <template v-if="column.key === 'status'">
            <a-tag :color="statusColor(record.replaced_status)">{{ statusText(record.replaced_status) }}</a-tag>
          </template>
          <template v-else-if="column.key === 'assets'">
            <span>在用 {{ record.assetsActive }}</span>
            <span v-if="record.assetsMissing" class="fail"> · 缺 {{ record.assetsMissing }}</span>
          </template>
          <template v-else-if="column.key === 'ops'">
            <a @click="openSkus(record)">展开 SKU</a>
            <a-divider type="vertical" />
            <a @click="mark(record, 'replaced')">标已替换</a>
            <a-divider type="vertical" />
            <a @click="mark(record, 'unreplaced')">标未替换</a>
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
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchSkcLedger, fetchSkcSkus, syncSkcMissing, setSkcStatus } from '@/api/skc';

const rows = ref([]);
const stats = reactive({ skc: 0, unreplaced: 0, verified: 0, missingAssets: 0 });
const skus = reactive({});
const filter = ref('all');
const q = ref('');
const loading = ref(false);
const syncing = ref(false);

const columns = [
  { title: 'SKC', dataIndex: 'skc_id', key: 'skc_id', width: 160 },
  { title: '类目依据', dataIndex: 'category_hit', key: 'category_hit', width: 120 },
  { title: '图片', key: 'assets', width: 120 },
  { title: 'SKU', dataIndex: 'skuCount', key: 'skuCount', width: 70 },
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

onMounted(load);
</script>

<style scoped>
.skc-page .hint { color: #8c8c8c; font-size: 12px; }
.skc-page .fail { color: #cf1322; }
.skc-page :deep(.ant-table-expanded-row) { background: #fafafa; }
</style>
