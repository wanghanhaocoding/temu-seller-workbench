<template>
  <div class="crud-page">
    <!-- 标签统计 -->
    <a-row :gutter="[16, 16]" class="stat-row">
      <a-col v-for="t in tabs" :key="t.tab" :xs="12" :sm="8" :md="6" :lg="5">
        <a-card
          :bordered="false"
          class="stat-card"
          :class="{ active: t.tab === currentTab }"
          @click="switchTab(t.tab)"
        >
          <div class="stat-label">{{ t.name }}</div>
          <div class="stat-value">{{ t.count.toLocaleString() }}</div>
        </a-card>
      </a-col>
      <a-col :xs="12" :sm="8" :md="6" :lg="4">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">合计</div>
          <div class="stat-value">{{ totalAll.toLocaleString() }}</div>
        </a-card>
      </a-col>
    </a-row>

    <!-- 说明 -->
    <a-alert type="info" show-icon class="hint-bar" :closable="false">
      <template #message>
        <span>「竞价成功」= 平台接受你的价格；「竞价失败」= 平台建议价低于你的售价。
        价差 <b style="color:#cf1322">↓</b> 表示建议价更低，<b style="color:#389e0d">↑</b> 表示建议价更高。</span>
      </template>
    </a-alert>

    <!-- 列表 -->
    <a-card :bordered="false">
      <a-table
        :columns="columns"
        :data-source="items"
        :loading="loading"
        :pagination="false"
        row-key="priceComparingOrderId"
        size="middle"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'order'">
            <div class="mono">{{ record.priceComparingOrderId }}</div>
            <div class="p-meta">商品 {{ record.productId }} · 起订 {{ record.minPurchaseCount || '-' }} 件</div>
          </template>

          <template v-else-if="column.key === 'current'">
            <span class="price">{{ fmt(record.supplierPrice) }}</span>
          </template>

          <template v-else-if="column.key === 'recommended'">
            <span class="price rec">{{ fmt(record.recommendedPrice) }}</span>
          </template>

          <template v-else-if="column.key === 'diff'">
            <a-tag :color="diffColor(record)">
              {{ diffText(record) }}
            </a-tag>
          </template>

          <template v-else-if="column.key === 'time'">
            <div class="p-meta">{{ shortTime(record.startTime) }}</div>
            <div class="p-meta">至 {{ shortTime(record.endTime) }}</div>
          </template>

          <template v-else-if="column.key === 'action'">
            <a @click="showDetail(record)">详情</a>
          </template>
        </template>
      </a-table>

      <div class="pagination-wrapper">
        <a-pagination
          v-model:current="page"
          v-model:page-size="size"
          :total="currentTabTotal"
          :show-size-changer="true"
          :page-size-options="['20', '50', '100']"
          :show-total="() => `第 ${page} 页 · 本页 ${items.length} 条`"
          size="middle"
          @change="loadData"
          @show-size-change="onSizeChange"
        />
      </div>
    </a-card>

    <!-- 详情抽屉 -->
    <a-drawer v-model:open="detailOpen" :title="detailTitle" width="700" placement="right">
      <a-spin :spinning="detailLoading">
        <pre v-if="detail" class="json-view">{{ JSON.stringify(detail, null, 2) }}</pre>
      </a-spin>
    </a-drawer>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchPriceCompare, fetchPriceCompareTabs, fetchPriceCompareDetail } from '@/api/temu';
import { createLatestGuard } from '@/utils/latest';

const loading = ref(false);
const items = ref([]);
const tabs = ref([]);
const currentTab = ref(4);
const page = ref(1);
const size = ref(20);

const totalAll = computed(() => tabs.value.reduce((a, b) => a + (b.count || 0), 0));
/**
 * 当前页签的真实总数（后端 tabAggregationList 每项带 count）。
 *
 * 这里曾经写死 `:total="0"` ⇒ rc-pagination 的页数 = max(1, ceil(0/size)) 恒为 1，
 * 第 2 页永远到不了，而卡片上还显示着几百条 —— 后端 listPriceComparing 本来就支持分页。
 */
const currentTabTotal = computed(() => tabs.value.find((t) => t.tab === currentTab.value)?.count ?? 0);

const columns = [
  { title: '核价单号', key: 'order', width: '24%' },
  { title: '当前售价', key: 'current', width: '13%' },
  { title: '平台建议价', key: 'recommended', width: '13%' },
  { title: '价差', key: 'diff', width: '14%' },
  { title: '时间', key: 'time', width: '22%' },
  { title: '操作', key: 'action', width: '14%' },
];

function fmt(cents) {
  if (cents == null) return '-';
  return '¥' + (cents / 100).toFixed(2);
}

function diffOf(r) {
  if (r.recommendedPrice == null || r.supplierPrice == null) return null;
  return r.recommendedPrice - r.supplierPrice;
}

function diffText(r) {
  const d = diffOf(r);
  if (d == null) return '-';
  if (d === 0) return '持平';
  return (d > 0 ? '↑ +' : '↓ ') + (d / 100).toFixed(2);
}

function diffColor(r) {
  const d = diffOf(r);
  if (d == null) return 'default';
  if (d > 0) return 'green';
  if (d < 0) return 'red';
  return 'default';
}

function shortTime(ms) {
  if (!ms) return '-';
  try {
    const d = new Date(ms);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch { return '-'; }
}

async function loadTabs() {
  try {
    tabs.value = await fetchPriceCompareTabs();
  } catch (e) {
    message.error('统计加载失败: ' + e.message);
  }
}

/** 列表加载的竞态守卫（见 src/utils/latest.js）：切标签 + 翻页并发时旧响应不许覆盖新选择 */
const loadGuard = createLatestGuard();

async function loadData() {
  const seq = loadGuard.begin();
  loading.value = true;
  try {
    const r = await fetchPriceCompare({ tab: currentTab.value, page: page.value, size: size.value });
    if (!loadGuard.isLatest(seq)) return;
    items.value = r.items ?? [];
    if (r.tabs?.length) tabs.value = r.tabs;
  } catch (e) {
    if (!loadGuard.isLatest(seq)) return;
    message.error('加载失败: ' + e.message);
    items.value = [];
  } finally {
    if (loadGuard.isLatest(seq)) loading.value = false;
  }
}

function switchTab(tab) {
  currentTab.value = tab;
  page.value = 1;
  loadData();
}

function onSizeChange() {
  page.value = 1;
  loadData();
}

// 详情
const detailOpen = ref(false);
const detailLoading = ref(false);
const detail = ref(null);
const detailTitle = ref('');

async function showDetail(record) {
  detailOpen.value = true;
  detailLoading.value = true;
  detailTitle.value = record.priceComparingOrderId;
  detail.value = null;
  try {
    detail.value = await fetchPriceCompareDetail(record.priceComparingOrderId);
  } catch (e) {
    message.error('详情加载失败: ' + e.message);
  } finally {
    detailLoading.value = false;
  }
}

onMounted(async () => {
  await loadTabs();
  await loadData();
});
</script>

<style scoped>
.stat-row { margin-bottom: 16px; }

.stat-card {
  border-radius: 8px;
  background: #fafafa;
  cursor: pointer;
  transition: all 0.2s;
  border: 1px solid transparent;
}

.stat-card:hover { background: #f0f5ff; }
.stat-card.active { background: #e6f7ff; border-color: #1890ff; }

.stat-label { font-size: 12px; color: #8c8c8c; margin-bottom: 4px; }
.stat-value { font-size: 20px; font-weight: 600; color: #262626; }

.hint-bar { margin-bottom: 16px; }

.mono { font-family: Consolas, Monaco, monospace; font-size: 13px; font-weight: 600; }
.p-meta { font-size: 12px; color: #8c8c8c; margin-top: 2px; }

.price { font-weight: 600; }
.price.rec { color: #1890ff; }

.pagination-wrapper { display: flex; justify-content: flex-end; margin-top: 16px; }

.json-view {
  background: #fafafa;
  padding: 12px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
  max-height: 600px;
  overflow: auto;
}
</style>
