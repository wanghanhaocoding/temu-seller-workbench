<template>
  <div class="crud-page">
    <a-spin :spinning="loading">
      <!-- 总览 -->
      <a-row :gutter="[16, 16]" class="stat-row">
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">{{ onSaleOnly ? '在售商品' : '库内商品' }}</div>
            <div class="stat-value">{{ (d.totals?.total ?? 0).toLocaleString() }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">零动销</div>
            <div class="stat-value red">{{ (d.totals?.zeroSales ?? 0).toLocaleString() }}</div>
            <div class="stat-sub">{{ zeroRate }}% 占比</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">类目数</div>
            <div class="stat-value">{{ d.totals?.categoryCount ?? 0 }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">销量合计</div>
            <div class="stat-value">{{ (d.totals?.salesSum ?? 0).toLocaleString() }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">口径</div>
            <a-radio-group v-model:value="onSaleOnly" size="small" button-style="solid" @change="load">
              <a-radio-button :value="true">在售</a-radio-button>
              <a-radio-button :value="false">全部</a-radio-button>
            </a-radio-group>
          </a-card>
        </a-col>
      </a-row>

      <!-- 价格带分布 -->
      <a-card :bordered="false" title="价格带分布（点条形去看这类商品）" class="block">
        <div v-for="b in d.priceBands ?? []" :key="b.band" class="band-row">
          <div class="band-label">{{ b.label }}</div>
          <div class="band-bar-wrap" @click="goList({ priceMin: b.min, priceMax: b.max })">
            <div class="band-bar" :style="{ width: barWidth(b.total) }" />
            <div class="band-bar zero" :style="{ width: barWidth(b.zeroSales) }" />
          </div>
          <div class="band-num">{{ b.total.toLocaleString() }}</div>
          <div class="band-zero">零动销 {{ b.zeroSales.toLocaleString() }}</div>
        </div>
        <div class="legend">
          <span class="dot blue" /> 商品数　<span class="dot gray" /> 其中零动销
        </div>
      </a-card>

      <!-- 类目汇总 -->
      <a-card :bordered="false" title="类目分布（按商品数排序，点行去看该类目）" class="block">
        <a-table
          :columns="catColumns"
          :data-source="d.categories ?? []"
          :pagination="{ pageSize: 20, size: 'small' }"
          size="small"
          row-key="cat"
          :custom-row="(record) => ({ onClick: () => goList({ catId: record.catId }), style: 'cursor:pointer' })"
        />
      </a-card>

      <!-- 类目 × 价格带矩阵 -->
      <a-card
        :bordered="false"
        title="类目 × 价格带（数字=商品数，颜色越深越密集；点格子去看）"
        class="block"
      >
        <div class="matrix-wrap">
          <table class="matrix">
            <thead>
              <tr>
                <th class="mx-cat">类目</th>
                <th v-for="b in d.priceBands ?? []" :key="b.band">{{ b.label }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in topCats" :key="c.cat">
                <td class="mx-cat" :title="c.cat">{{ c.cat }}</td>
                <td
                  v-for="b in d.priceBands ?? []"
                  :key="b.band"
                  :style="cellStyle(countOf(c.cat, b.band))"
                  :title="`${c.cat} · ${b.label}：${countOf(c.cat, b.band)} 个`"
                  @click="countOf(c.cat, b.band) && goList({ catId: c.catId, priceMin: b.min, priceMax: b.max })"
                >
                  {{ countOf(c.cat, b.band) || '' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="legend">只显示商品数前 {{ topCats.length }} 的类目</div>
      </a-card>
    </a-spin>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { message } from 'ant-design-vue';
import { fetchDistribution } from '@/api/temu';

const router = useRouter();
const loading = ref(false);
const onSaleOnly = ref(true);
const d = ref({ totals: {}, priceBands: [], categories: [], matrix: [] });

const zeroRate = computed(() => {
  const t = d.value.totals ?? {};
  if (!t.total) return '0.0';
  return ((t.zeroSales / t.total) * 100).toFixed(1);
});

/** 矩阵：类目 × 价格带 的数量 */
const mxMap = computed(() => {
  const m = new Map();
  for (const it of d.value.matrix ?? []) m.set(`${it.cat}|${it.band}`, it);
  return m;
});
const countOf = (cat, band) => mxMap.value.get(`${cat}|${band}`)?.total ?? 0;

const maxCount = computed(() => Math.max(1, ...(d.value.matrix ?? []).map((x) => x.total)));
const maxBand = computed(() => Math.max(1, ...(d.value.priceBands ?? []).map((b) => b.total)));

function barWidth(n) {
  return `${((n ?? 0) / maxBand.value) * 100}%`;
}

/** 矩阵单元格底色：按密度取色阶 */
function cellStyle(n) {
  if (!n) return {};
  const r = n / maxCount.value;
  const alpha = 0.12 + r * 0.68;
  return { background: `rgba(24, 144, 255, ${alpha.toFixed(2)})`, color: r > 0.5 ? '#fff' : '#262626' };
}

const topCats = computed(() => (d.value.categories ?? []).slice(0, 20));

const catColumns = [
  { title: '类目', dataIndex: 'cat', width: '22%' },
  { title: '商品数', dataIndex: 'total', width: '11%', sorter: (a, b) => a.total - b.total, defaultSortOrder: 'descend' },
  { title: '在售', dataIndex: 'onSale', width: '10%' },
  {
    title: '零动销',
    key: 'zero',
    width: '16%',
    sorter: (a, b) => a.zeroSales - b.zeroSales,
    customRender: ({ record }) =>
      `${record.zeroSales.toLocaleString()}（${record.total ? ((record.zeroSales / record.total) * 100).toFixed(0) : 0}%）`,
  },
  {
    title: '申报价区间',
    key: 'price',
    width: '17%',
    customRender: ({ record }) =>
      record.priceMin == null
        ? '-'
        : `¥${(record.priceMin / 100).toFixed(2)} ~ ¥${(record.priceMax / 100).toFixed(2)}`,
  },
  { title: '销量合计', dataIndex: 'salesSum', width: '12%', sorter: (a, b) => a.salesSum - b.salesSum },
];

async function load() {
  loading.value = true;
  try {
    d.value = await fetchDistribution({ onSale: onSaleOnly.value ? 1 : undefined });
  } catch (e) {
    message.error('分布加载失败: ' + e.message);
  } finally {
    loading.value = false;
  }
}

/** 跳到商品页并带上筛选（价格用分传，商品页会换算成元） */
function goList({ catId, priceMin, priceMax }) {
  const query = {};
  if (catId) query.catId = String(catId);
  if (priceMin != null) query.priceMin = String(priceMin);
  if (priceMax != null && priceMax < Number.MAX_SAFE_INTEGER) query.priceMax = String(priceMax);
  router.push({ path: '/temu/products', query });
}

onMounted(load);
</script>

<style scoped>
.stat-row { margin-bottom: 16px; }
.stat-card { border-radius: 8px; background: #fafafa; }
.stat-label { font-size: 12px; color: #8c8c8c; margin-bottom: 4px; }
.stat-value { font-size: 20px; font-weight: 600; color: #262626; }
.stat-value.red { color: #cf1322; }
.stat-sub { margin-top: 4px; font-size: 12px; color: #8c8c8c; }

.block { margin-bottom: 16px; }

.band-row { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
.band-label { width: 64px; font-size: 13px; color: #595959; }
.band-bar-wrap { position: relative; flex: 1; height: 20px; background: #f5f5f5; border-radius: 4px; cursor: pointer; overflow: hidden; }
.band-bar { position: absolute; left: 0; top: 0; height: 100%; background: #1890ff; opacity: 0.85; }
.band-bar.zero { background: #8c8c8c; opacity: 0.75; }
.band-num { width: 70px; text-align: right; font-size: 13px; font-weight: 600; }
.band-zero { width: 120px; font-size: 12px; color: #8c8c8c; }

.legend { margin-top: 8px; font-size: 12px; color: #8c8c8c; }
.dot { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; }
.dot.blue { background: #1890ff; }
.dot.gray { background: #8c8c8c; }

.matrix-wrap { overflow-x: auto; }
.matrix { border-collapse: collapse; width: 100%; font-size: 12px; }
.matrix th, .matrix td { border: 1px solid #f0f0f0; padding: 6px 8px; text-align: center; }
.matrix th { background: #fafafa; font-weight: 500; white-space: nowrap; }
.matrix td { cursor: pointer; }
.matrix td:hover { outline: 2px solid #1890ff; }
.mx-cat { text-align: left !important; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
