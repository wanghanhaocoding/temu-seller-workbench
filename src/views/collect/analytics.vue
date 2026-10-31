<template>
  <div class="crud-page">
    <a-spin :spinning="loading">
      <!-- 概览 -->
      <a-row :gutter="[16, 16]" class="stat-row">
        <a-col :xs="12" :sm="8" :md="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">商品数</div>
            <div class="stat-value">{{ data.overview?.total ?? 0 }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">价格区间</div>
            <div class="stat-value small">
              {{ fmtPrice(data.overview?.minPrice) }} ~ {{ fmtPrice(data.overview?.maxPrice) }}
            </div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">均价</div>
            <div class="stat-value">{{ fmtPrice(data.overview?.avgPrice) }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">总销量</div>
            <div class="stat-value">{{ (data.overview?.totalSales ?? 0).toLocaleString() }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">店铺数</div>
            <div class="stat-value">{{ data.overview?.malls ?? 0 }}</div>
          </a-card>
        </a-col>
      </a-row>

      <!-- 价格分布 -->
      <a-card :bordered="false" title="价格分布" class="sec">
        <div v-for="b in data.priceDistribution || []" :key="b.bucket" class="dist-row">
          <span class="dist-label">{{ b.bucket }}</span>
          <div class="dist-bar-wrap">
            <div class="dist-bar" :style="{ width: barWidth(b.count) }"></div>
          </div>
          <span class="dist-count">{{ b.count }} 个</span>
          <span class="dist-sales">均销量 {{ (b.avgSales ?? 0).toLocaleString() }}</span>
        </div>
      </a-card>

      <!-- 频道对比 -->
      <a-card :bordered="false" title="采集源对比" class="sec">
        <a-table
          :columns="kwColumns"
          :data-source="data.byKeyword || []"
          :pagination="false"
          size="small"
          row-key="keyword"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'avgPrice'">{{ fmtPrice(record.avgPrice) }}</template>
            <template v-else-if="column.key === 'sales'">
              {{ (record.avgSales ?? 0).toLocaleString() }} / {{ (record.maxSales ?? 0).toLocaleString() }}
            </template>
          </template>
        </a-table>
      </a-card>

      <!-- 性价比款 -->
      <a-card :bordered="false" title="💰 性价比款（销量 ≥ 10000 且 价格 ≤ $15）" class="sec">
        <a-table
          :columns="goodsColumns"
          :data-source="data.valueGoods || []"
          :pagination="false"
          size="small"
          row-key="goodsId"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'goods'">
              <div class="goods-cell">
                <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                <div class="goods-title">{{ record.title }}</div>
              </div>
            </template>
            <template v-else-if="column.key === 'price'">
              <span class="price">{{ fmtPrice(record.price) }}</span>
            </template>
            <template v-else-if="column.key === 'sales'">
              <a-tag color="red">{{ (record.sales ?? 0).toLocaleString() }}</a-tag>
            </template>
          </template>
        </a-table>
      </a-card>

      <!-- 利润款 -->
      <a-card :bordered="false" title="💎 利润款（销量 ≥ 500 且 价格 ≥ $30）" class="sec">
        <a-table
          :columns="goodsColumns"
          :data-source="data.profitGoods || []"
          :pagination="false"
          size="small"
          row-key="goodsId"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'goods'">
              <div class="goods-cell">
                <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                <div class="goods-title">{{ record.title }}</div>
              </div>
            </template>
            <template v-else-if="column.key === 'price'">
              <span class="price">{{ fmtPrice(record.price) }}</span>
            </template>
            <template v-else-if="column.key === 'sales'">
              <a-tag color="orange">{{ (record.sales ?? 0).toLocaleString() }}</a-tag>
            </template>
          </template>
        </a-table>
      </a-card>

      <!-- 销量 Top 20 -->
      <a-card :bordered="false" title="🔥 销量 Top 20" class="sec">
        <a-table
          :columns="goodsColumns"
          :data-source="data.topSales || []"
          :pagination="false"
          size="small"
          row-key="goodsId"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'goods'">
              <div class="goods-cell">
                <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                <div class="goods-title">{{ record.title }}</div>
              </div>
            </template>
            <template v-else-if="column.key === 'price'">
              <span class="price">{{ fmtPrice(record.price) }}</span>
            </template>
            <template v-else-if="column.key === 'sales'">
              <a-tag color="blue">{{ (record.sales ?? 0).toLocaleString() }}</a-tag>
            </template>
            <template v-else-if="column.key === 'keyword'">
              <a-tag>{{ record.keyword }}</a-tag>
            </template>
          </template>
        </a-table>
      </a-card>

      <!-- 店铺集中度 -->
      <a-row :gutter="[16, 16]" class="sec">
        <a-col :xs="24" :lg="12">
          <a-card :bordered="false" title="店铺集中度">
            <a-table
              :columns="mallColumns"
              :data-source="data.malls?.top || []"
              :pagination="false"
              size="small"
              row-key="mallId"
            />
            <div class="mall-note">
              共 {{ data.malls?.totalMalls ?? 0 }} 家店铺，其中
              <strong>{{ data.malls?.singleMallCount ?? 0 }} 家（{{ data.malls?.singleMallRatio ?? 0 }}%）</strong>
              只采集到 1 个商品
            </div>
          </a-card>
        </a-col>

        <a-col :xs="24" :lg="12">
          <a-card :bordered="false" title="商品标签分布">
            <div v-for="t in data.tags || []" :key="t.tag" class="tag-row">
              <a-tag color="blue">{{ t.tag }}</a-tag>
              <span class="tag-count">× {{ t.count }}</span>
            </div>
            <a-empty v-if="!(data.tags || []).length" description="无标签数据" />
          </a-card>
        </a-col>
      </a-row>
    </a-spin>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fetchAnalytics } from '@/api/temu';

const loading = ref(false);
const data = ref({});

const kwColumns = [
  { title: '采集源', dataIndex: 'keyword', key: 'keyword', width: '24%' },
  { title: '商品数', dataIndex: 'count', key: 'count', width: '16%' },
  { title: '均价', key: 'avgPrice', width: '20%' },
  { title: '均销量 / 最高', key: 'sales', width: '40%' },
];

const goodsColumns = [
  { title: '商品', key: 'goods', width: '58%' },
  { title: '价格', key: 'price', width: '16%' },
  { title: '销量', key: 'sales', width: '16%' },
  { title: '来源', dataIndex: 'keyword', key: 'keyword', width: '10%' },
];

const mallColumns = [
  { title: '店铺 ID', dataIndex: 'mallId', key: 'mallId', width: '45%' },
  { title: '商品数', dataIndex: 'count', key: 'count', width: '20%' },
  { title: '总销量', dataIndex: 'totalSales', key: 'totalSales', width: '35%' },
];

function fmtPrice(v) {
  if (v == null) return '-';
  return '$' + (Number(v) / 100).toFixed(2);
}

function barWidth(count) {
  const list = data.value.priceDistribution || [];
  const max = Math.max(...list.map(b => b.count), 1);
  return Math.round((count / max) * 100) + '%';
}

async function load() {
  loading.value = true;
  try {
    data.value = await fetchAnalytics();
  } catch (e) {
    message.error('分析加载失败: ' + e.message);
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.stat-row {
  margin-bottom: 16px;
}

.stat-card {
  border-radius: 8px;
  background: #fafafa;
}

.stat-label {
  font-size: 12px;
  color: #8c8c8c;
  margin-bottom: 4px;
}

.stat-value {
  font-size: 20px;
  font-weight: 600;
  color: #262626;
}

.stat-value.small {
  font-size: 15px;
}

.sec {
  margin-bottom: 16px;
}

.dist-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}

.dist-label {
  width: 70px;
  font-size: 13px;
  color: #595959;
  flex-shrink: 0;
}

.dist-bar-wrap {
  flex: 1;
  height: 20px;
  background: #f5f5f5;
  border-radius: 4px;
  overflow: hidden;
}

.dist-bar {
  height: 100%;
  background: linear-gradient(90deg, #1890ff, #69c0ff);
  transition: width 0.3s;
}

.dist-count {
  width: 50px;
  text-align: right;
  font-size: 13px;
  font-weight: 600;
  color: #262626;
  flex-shrink: 0;
}

.dist-sales {
  width: 130px;
  text-align: right;
  font-size: 12px;
  color: #8c8c8c;
  flex-shrink: 0;
}

.goods-cell {
  display: flex;
  gap: 10px;
  align-items: center;
}

.goods-img {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 4px;
  flex-shrink: 0;
  background: #f5f5f5;
}

.goods-title {
  font-size: 13px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.price {
  font-weight: 600;
  color: #d4380d;
}

.mall-note {
  margin-top: 12px;
  padding: 10px;
  background: #fafafa;
  border-radius: 6px;
  font-size: 13px;
  color: #595959;
}

.tag-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 0;
  border-bottom: 1px solid #f0f0f0;
}

.tag-count {
  font-size: 13px;
  color: #8c8c8c;
}
</style>
