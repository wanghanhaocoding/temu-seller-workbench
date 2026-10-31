<template>
  <div class="crud-page">
    <div class="ele-body ele-body-card">
      <!-- 统计卡片 -->
      <a-row :gutter="[16, 16]" class="stat-row">
        <a-col :xs="12" :sm="8" :md="6" :lg="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">商品总数</div>
            <div class="stat-value">{{ stats.total ?? 0 }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="6" :lg="5">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">价格区间</div>
            <div class="stat-value small">
              {{ fmtPrice(stats.priceMin) }} ~ {{ fmtPrice(stats.priceMax) }}
            </div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="6" :lg="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">均价</div>
            <div class="stat-value">{{ fmtPrice(stats.priceAvg) }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="6" :lg="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">总销量</div>
            <div class="stat-value">{{ (stats.salesTotal ?? 0).toLocaleString() }}</div>
          </a-card>
        </a-col>
        <a-col :xs="12" :sm="8" :md="6" :lg="4">
          <a-card :bordered="false" class="stat-card">
            <div class="stat-label">店铺数</div>
            <div class="stat-value">{{ stats.malls ?? 0 }}</div>
          </a-card>
        </a-col>
      </a-row>

      <!-- 采集操作 -->
      <a-card :bordered="false" class="filter-card">
        <a-space wrap>
          <a-select
            v-model:value="selectedSource"
            style="width: 160px"
            :options="sourceOptions"
            placeholder="选择采集源"
          />
          <a-input
            v-if="currentSourceType === 'search'"
            v-model:value="collectKeyword"
            placeholder="搜索词，如 door mat"
            style="width: 200px"
          />
          <a-button type="primary" :loading="collecting" @click="handleCollect">
            采集
          </a-button>
          <a-button @click="$router.push('/collect/analytics')">
            📊 选品分析
          </a-button>
          <a-button :loading="exporting" @click="handleExport">
            ⬇ 导出 CSV
          </a-button>
          <a-button :loading="importing" @click="importFromClipboard">
            📋 从剪贴板导入
          </a-button>
          <a-tag :color="throttle.allowed ? 'green' : 'orange'">
            {{ throttle.allowed ? '可采集' : (throttle.reason || '受限') }}
          </a-tag>
          <span class="hint">
            间隔 3 分钟 / 每小时 6 次 {{ throttle.waitSeconds ? '· 等待 ' + throttle.waitSeconds + 's' : '' }}
          </span>
        </a-space>

        <!-- 发布到草稿（draft-only）：模板商品 SPU + 演练/真执行 + 确认令牌 -->
        <a-space wrap style="margin-top: 12px">
          <span class="hint">发布到草稿：</span>
          <a-input-number
            v-model:value="templateProductId"
            :min="1"
            placeholder="模板商品 SPU"
            style="width: 160px"
          />
          <a-radio-group v-model:value="publishDryRun" button-style="solid">
            <a-radio-button :value="true">演练</a-radio-button>
            <a-radio-button :value="false">真执行</a-radio-button>
          </a-radio-group>
          <a-input
            v-if="!publishDryRun"
            v-model:value="publishConfirm"
            placeholder="PUBLISH_FROM_COLLECT"
            style="width: 220px"
          />
          <a-button
            type="primary"
            :loading="publishing"
            :disabled="!templateProductId"
            @click="publishSelected"
          >
            发布选中{{ selectedIds.length ? `（${selectedIds.length}）` : '' }}
          </a-button>
          <a-button :loading="publishLoading" @click="loadPublishStatus">刷新发布状态</a-button>
          <span class="hint">真执行只建草稿（不真发布）；需令牌 + 二次确认，单次上限 5 项</span>
        </a-space>
      </a-card>

      <!-- 筛选 -->
      <a-card :bordered="false" class="filter-card">
        <a-form layout="inline">
          <a-form-item label="搜索">
            <a-input
              v-model:value="filters.q"
              placeholder="标题 / goodsId"
              allow-clear
              style="width: 200px"
              @press-enter="handleSearch"
            />
          </a-form-item>

          <a-form-item label="关键词">
            <a-select
              v-model:value="filters.keyword"
              style="width: 140px"
              allow-clear
              placeholder="全部"
              :options="keywordOptions"
            />
          </a-form-item>

          <a-form-item label="价格">
            <a-input-number v-model:value="filters.minPrice" placeholder="最低" style="width: 90px" />
            <span style="margin: 0 4px">~</span>
            <a-input-number v-model:value="filters.maxPrice" placeholder="最高" style="width: 90px" />
          </a-form-item>

          <a-form-item label="最低销量">
            <a-input-number v-model:value="filters.minSales" style="width: 90px" />
          </a-form-item>

          <a-form-item label="排序">
            <a-select v-model:value="filters.sort" style="width: 120px" :options="sortOptions" />
          </a-form-item>

          <a-form-item>
            <a-space>
              <a-button type="primary" :loading="loading" @click="handleSearch">查询</a-button>
              <a-button @click="handleReset">重置</a-button>
            </a-space>
          </a-form-item>
        </a-form>
      </a-card>

      <!-- 批量操作 -->
      <div v-if="selectedIds.length" class="batch-bar">
        <a-space>
          <span class="batch-count">已选 {{ selectedIds.length }} 个商品</span>
          <a-button size="small" @click="exportSelected">导出选中</a-button>
          <a-button size="small" @click="copySelectedIds">复制 ID</a-button>
          <a-button size="small" :loading="exporting" @click="handleExport">导出全部筛选结果</a-button>
          <a-button size="small" danger :loading="deleting" @click="handleBatchDelete">批量删除</a-button>
          <a-button size="small" type="link" @click="clearSelection">清空选择</a-button>
        </a-space>
      </div>

      <!-- 列表 -->
      <a-card :bordered="false">
        <a-table
          :columns="columns"
          :data-source="items"
          :loading="loading"
          :pagination="false"
          :row-selection="rowSelection"
          row-key="goodsId"
          size="middle"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'goods'">
              <div class="goods-cell">
                <img v-if="record.image" :src="record.image" class="goods-img" loading="lazy" />
                <div class="goods-info">
                  <div class="goods-title">{{ record.title }}</div>
                  <div class="goods-meta">
                    goodsId {{ record.goodsId }} · 店铺 {{ record.mallId }}
                  </div>
                </div>
              </div>
            </template>

            <template v-else-if="column.key === 'price'">
              <div class="price">{{ fmtPrice(record.price) }}</div>
            </template>

            <template v-else-if="column.key === 'sales'">
              <a-tag :color="record.sales > 500 ? 'red' : record.sales > 100 ? 'orange' : 'default'">
                {{ record.sales }}
              </a-tag>
            </template>

            <template v-else-if="column.key === 'tags'">
              <a-space wrap :size="4">
                <a-tag v-for="t in (record.tags || []).slice(0, 2)" :key="t" color="blue">{{ t }}</a-tag>
              </a-space>
            </template>

            <template v-else-if="column.key === 'keyword'">
              <a-tag>{{ record.keyword || '-' }}</a-tag>
            </template>

            <template v-else-if="column.key === 'publish'">
              <a-tooltip
                v-if="publishState(record).state === 'failed'"
                :title="publishState(record).message || '发布失败（无 message）'"
                placement="topLeft"
              >
                <a-tag color="red">发布失败</a-tag>
              </a-tooltip>
              <a-tag v-else :color="publishTagColor(publishState(record).state)">
                {{ publishTagText(publishState(record).state) }}
              </a-tag>
            </template>

            <template v-else-if="column.key === 'action'">
              <a-space>
                <a @click="publishOne(record)">发布</a>
                <a v-if="record.url" :href="record.url" target="_blank" rel="noopener">查看</a>
                <a @click="copyId(record)">复制ID</a>
              </a-space>
            </template>
          </template>
        </a-table>

        <div class="pagination-wrapper">
          <a-pagination
            v-model:current="pagination.page"
            v-model:page-size="pagination.size"
            :total="total"
            :show-size-changer="true"
            :page-size-options="['20', '50', '100']"
            :show-total="(t) => `共 ${t} 条`"
            size="middle"
            @change="loadData"
            @show-size-change="loadData"
          />
        </div>
      </a-card>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { fetchCollectedGoods, fetchCollectStats, prepareCollect, fetchThrottle, fetchSources, fetchExport, deleteCollected, fetchPublishStatus, startTask, importCollectedRaw } from '@/api/temu';
import { h } from 'vue';

const loading = ref(false);
const items = ref([]);
const total = ref(0);
const stats = ref({});
const keywordList = ref([]);

const collecting = ref(false);
const collectKeyword = ref("");
const throttle = ref({ allowed: true });
const exporting = ref(false);
const deleting = ref(false);
const sources = ref([]);
const selectedSource = ref("best-sellers");
const importing = ref(false);
const currentSourceType = computed(() => {
  const src = sources.value.find(x => x.id === selectedSource.value);
  return src ? src.type : "channel";
});
const sourceOptions = computed(() =>
  sources.value.map(s => ({ label: s.name, value: s.id }))
);

const filters = reactive({
  q: '',
  keyword: undefined,
  minPrice: null,
  maxPrice: null,
  minSales: null,
  sort: 'newest',
});

const pagination = reactive({ page: 1, size: 20 });

/** 多选（与店铺管理页一致：翻页会清空已选） */
const selectedIds = ref([]);
const selectedRows = computed(() =>
  items.value.filter((x) => selectedIds.value.includes(x.goodsId)),
);
const rowSelection = computed(() => ({
  selectedRowKeys: selectedIds.value,
  onChange: (keys) => { selectedIds.value = keys; },
}));

const sortOptions = [
  { label: '最新采集', value: 'newest' },
  { label: '价格升序', value: 'price_asc' },
  { label: '价格降序', value: 'price_desc' },
  { label: '销量最高', value: 'sales_desc' },
];

const keywordOptions = computed(() =>
  keywordList.value.map((k) => ({ label: `${k.keyword} (${k.n})`, value: k.keyword })),
);

const columns = [
  { title: '商品', key: 'goods', width: '32%' },
  { title: '价格', key: 'price', width: '10%' },
  { title: '销量', key: 'sales', width: '8%' },
  { title: '标签', key: 'tags', width: '12%' },
  { title: '关键词', key: 'keyword', width: '12%' },
  { title: '发布状态', key: 'publish', width: '12%' },
  { title: '操作', key: 'action', width: '14%' },
];

/* ── 发布状态（draft-only：成功态是「已建草稿」，不是真发布）────────── */

/** 与后端白名单一致：采集商品发布任务 id */
const PUBLISH_TASK_TYPE = 'publishFromCollect';

const publishStates = ref({});
const publishLoading = ref(false);
const publishing = ref(false);
const templateProductId = ref(null);
const publishDryRun = ref(true);
const publishConfirm = ref('');

/** 五态标签文案（draft-only：drafted＝草稿已建，非真发布；pending 由前端本地补） */
const PUBLISH_TAG = {
  drafted: { color: 'green', text: '已建草稿（draft，待人类授权真发布）' },
  failed: { color: 'red', text: '发布失败' },
  dry_run: { color: 'blue', text: '已演练' },
  skipped: { color: 'orange', text: '已跳过' },
  pending: { color: 'default', text: '待发布' },
};

/** 取某个 goodsId 的发布状态；无日志记录 → 前端本地判定为「待发布」 */
function publishState(record) {
  return publishStates.value[String(record.goodsId)] ?? { state: 'pending' };
}
function publishTagColor(state) {
  return (PUBLISH_TAG[state] ?? PUBLISH_TAG.pending).color;
}
function publishTagText(state) {
  return (PUBLISH_TAG[state] ?? PUBLISH_TAG.pending).text;
}

/** 只读拉「最新一次发布」状态（后端只回有日志记录的 goodsId；缺失＝待发布） */
async function loadPublishStatus() {
  publishLoading.value = true;
  try {
    const r = await fetchPublishStatus({ taskType: PUBLISH_TASK_TYPE, limit: 2000 });
    publishStates.value = r?.states ?? {};
  } catch (e) {
    message.error('发布状态加载失败: ' + e.message);
  } finally {
    publishLoading.value = false;
  }
}

/** 组装单个待办项：item.key = goodsId，payload.collectGoodsId = goodsId */
function publishItem(goodsId) {
  return { key: goodsId, label: String(goodsId), payload: { collectGoodsId: goodsId } };
}

/** 发布前校验：模板 SPU 必填；真执行必须有令牌 */
function checkPublishInputs() {
  const spu = Number(templateProductId.value);
  if (!Number.isFinite(spu) || spu <= 0) {
    message.warning('请先填模板商品 SPU');
    return null;
  }
  if (!publishDryRun.value && !publishConfirm.value.trim()) {
    message.warning('真执行必须填写确认令牌');
    return null;
  }
  return spu;
}

/** 启动发布任务（复用既有 startTask + confirmToken 语义；真执行前二次确认） */
async function startPublish(items) {
  const spu = checkPublishInputs();
  if (!spu) return;
  const dryRun = publishDryRun.value;
  if (!dryRun && items.length > 5) {
    message.warning('真执行单次最多 5 项（draft-only 上限），请分批');
    return;
  }
  const run = async () => {
    publishing.value = true;
    try {
      const res = await startTask(PUBLISH_TASK_TYPE, {
        items,
        options: { templateProductId: spu },
        dryRun,
        confirm: dryRun ? undefined : publishConfirm.value.trim(),
      });
      message.success(`发布任务已启动（${dryRun ? '演练' : '真执行'}，${res?.total ?? items.length} 项）`);
      // 任务异步跑；5 秒后刷新一次发布状态
      setTimeout(loadPublishStatus, 5000);
    } catch (e) {
      message.error('发布启动失败: ' + e.message);
    } finally {
      publishing.value = false;
    }
  };
  if (dryRun) {
    await run();
  } else {
    Modal.confirm({
      title: `确认真执行发布（${items.length} 项）？`,
      content: '真执行会调用 draft/add + draft/save 在平台建草稿（不真发布）；需令牌，且不可撤销。',
      okText: '建草稿',
      okType: 'danger',
      onOk: run,
    });
  }
}

/** 批量：发布当前勾选的采集商品 */
function publishSelected() {
  const ids = [...selectedIds.value];
  if (!ids.length) {
    message.warning('请先勾选要发布的采集商品');
    return;
  }
  startPublish(ids.map(publishItem));
}

/** 单行：发布一条 */
function publishOne(record) {
  startPublish([publishItem(String(record.goodsId))]);
}

/** 价格格式：Temu 存的是分 */
function fmtPrice(v) {
  if (v == null || v === '') return '-';
  const n = Number(v);
  if (Number.isNaN(n)) return '-';
  return '$' + (n / 100).toFixed(2);
}

async function loadSources() {
  try {
    const r = await fetchSources();
    sources.value = r.sources ?? [];
    if (sources.value.length && !selectedSource.value) {
      selectedSource.value = sources.value[0].id;
    }
  } catch {}
}

async function loadThrottle() {
  try {
    throttle.value = await fetchThrottle();
  } catch {}
}

async function loadStats() {
  try {
    const r = await fetchCollectStats();
    stats.value = r.stats ?? {};
    keywordList.value = r.keywords ?? [];
  } catch (e) {
    message.error('统计加载失败: ' + e.message);
  }
}

async function loadData() {
  loading.value = true;
  try {
    const r = await fetchCollectedGoods({
      page: pagination.page,
      size: pagination.size,
      q: filters.q || undefined,
      keyword: filters.keyword || undefined,
      minPrice: filters.minPrice ?? undefined,
      maxPrice: filters.maxPrice ?? undefined,
      minSales: filters.minSales ?? undefined,
      sort: filters.sort,
    });
    items.value = r.items ?? [];
    total.value = r.total ?? 0;
    selectedIds.value = [];
  } catch (e) {
    message.error('加载失败: ' + e.message);
    items.value = [];
  } finally {
    loading.value = false;
  }
}

function handleSearch() {
  pagination.page = 1;
  loadData();
}

function handleReset() {
  filters.q = '';
  filters.keyword = undefined;
  filters.minPrice = null;
  filters.maxPrice = null;
  filters.minSales = null;
  filters.sort = 'newest';
  pagination.page = 1;
  loadData();
}

/** 批量删除（只删本地采集库，不动 Temu） */
function handleBatchDelete() {
  const ids = [...selectedIds.value];
  if (!ids.length) return;

  Modal.confirm({
    title: `删除选中的 ${ids.length} 个商品？`,
    content: '只从本地采集库移除，不会影响 Temu 上的商品，也不会动店铺商品库。',
    okText: '删除',
    okType: 'danger',
    cancelText: '取消',
    async onOk() {
      deleting.value = true;
      try {
        const r = await deleteCollected(ids);
        message.success(`已删除 ${r.deleted} 条`);
        selectedIds.value = [];
        await loadData();
        await loadStats();
      } catch (e) {
        message.error('删除失败: ' + e.message);
      } finally {
        deleting.value = false;
      }
    },
  });
}

function clearSelection() {
  selectedIds.value = [];
}

async function copySelectedIds() {
  if (!selectedIds.value.length) return;
  try {
    await navigator.clipboard.writeText(selectedIds.value.join('\n'));
    message.success(`已复制 ${selectedIds.value.length} 个 ID`);
  } catch {
    message.error('复制失败');
  }
}

function downloadCsv(csv, name) {
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** 导出选中的（从已选行生成，列与后端导出一致） */
function exportSelected() {
  const rows = selectedRows.value;
  if (!rows.length) {
    message.warning('没有选中商品');
    return;
  }
  const esc = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const header = ['goodsId', '标题', '英文标题', '价格USD', '销量', '店铺ID', '采集源', '标签', '链接'];
  const lines = [header.join(',')];
  for (const it of rows) {
    lines.push([
      it.goodsId, it.title, it.enTitle,
      it.price == null ? '' : (Number(it.price) / 100).toFixed(2),
      it.sales, it.mallId, it.keyword, (it.tags || []).join('|'), it.url,
    ].map(esc).join(','));
  }
  downloadCsv(lines.join('\n'), `temu-collected-selected-${Date.now()}.csv`);
  message.success(`已导出 ${rows.length} 条`);
}

async function copyId(record) {
  try {
    await navigator.clipboard.writeText(record.goodsId);
    message.success('已复制 ' + record.goodsId);
  } catch {
    message.error('复制失败');
  }
}

/** 导出 CSV */
async function handleExport() {
  exporting.value = true;
  try {
    const params = {
      sort: filters.sort,
      ...(filters.q ? { q: filters.q } : {}),
      ...(filters.keyword ? { keyword: filters.keyword } : {}),
      ...(filters.minPrice != null ? { minPrice: filters.minPrice } : {}),
      ...(filters.maxPrice != null ? { maxPrice: filters.maxPrice } : {}),
      ...(filters.minSales != null ? { minSales: filters.minSales } : {}),
    };
    const data = await fetchExport(params);
    // 加 BOM 让 Excel 正确识别 UTF-8
    const blob = new Blob(['﻿' + data.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'temu-collected-' + Date.now() + '.csv';
    a.click();
    URL.revokeObjectURL(url);
    message.success(`已导出 ${data.count} 条商品`);
  } catch (e) {
    message.error('导出失败: ' + e.message);
  } finally {
    exporting.value = false;
  }
}

/** 采集：调用后端准备 → 提示用户在 Pi 会话执行 */
async function handleCollect() {
  const kw = collectKeyword.value.trim();
  const srcType = currentSourceType.value;
  if (srcType === "search" && !kw) {
    message.warning("请输入搜索词");
    return;
  }
  if (!throttle.value.allowed) {
    message.warning(`采集受限：${throttle.value.reason || '请稍后再试'}`);
    return;
  }
  collecting.value = true;
  try {
    const r = await prepareCollect([kw || selectedSource.value]);
    const code = r.extractCode;
    // 把提取代码复制到剪贴板，方便在 Pi 会话中直接用
    try {
      await navigator.clipboard.writeText(code);
    } catch {}
    message.success({
      content: `已准备 "${kw}" 的采集脚本，代码已复制`,
      duration: 4,
    });
    window.__collectTask = { keyword: kw, url: r.urls[0], code };
    console.log("采集任务已准备:", window.__collectTask);
    Modal.info({
      title: `采集 "${kw}"`,
      width: 720,
      content: h("div", [
        h("p", "在 Pi 会话中执行以下步骤："),
        h("ol", { style: "padding-left:18px" }, [
          h("li", `打开 ${r.urls[0]}`),
          h("li", "等待页面加载完成"),
          h("li", "执行已复制到剪贴板的提取代码"),
          h("li", "把结果通过 POST /api/collect/import 导入"),
        ]),
        h("p", { style: "margin-top:12px;color:#8c8c8c;font-size:12px" },
          "也可以直接在 Pi 里说：帮我采集 " + kw),
      ]),
    });
  } catch (e) {
    message.error("准备失败: " + e.message);
  } finally {
    collecting.value = false;
  }
}

/* ── 扩展桥：接收本机 content script 转交的原始页面数据 → 服务端规范化路由 ─────
 * 扩展不持令牌、不直连后端；它把 Temu 商品页的原始 store 经 window.postMessage 递给本页，
 * 由本页（已持有令牌）调 POST /api/collect/import-raw。
 * 只接受 event.origin === location.origin 且 data.source === 'temu-collect' 的消息，
 * 避免任意第三方页面往本页 postMessage 注入采集数据。 */
function onCollectMessage(event) {
  if (event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== 'temu-collect') return;
  const payload = data.payload;
  if (!payload) return;
  handleRawImport([payload]);
}

/** 把导入的真实结果回传给本机扩展桥（content-localhost.js 转发给后台 → 发起采集的 Temu 标签），
 * 让用户**在原商品页**看到成功/失败，而不是被跳转/抢焦点。 */
function postCollectResult(ok, count, error) {
  try {
    window.postMessage(
      { source: 'temu-collect-result', ok: !!ok, count: Number(count) || 0, error: error || '' },
      location.origin,
    );
  } catch {
    /* postMessage 失败不影响本地导入本身 */
  }
}

/** 把原始页面数据（单个或多个）经新路由导入；成功/失败都要给明确提示。 */
async function handleRawImport(payloads) {
  const items = (Array.isArray(payloads) ? payloads : [payloads])
    .filter(Boolean)
    .map((p) => ({
      goodsId: String(p.goodsId ?? ''),
      store: p.store ?? null,
      rawStore: p.rawStore ?? null,
      readFrom: p.readFrom ?? 'initial_props_store',
      waitedMs: p.waitedMs,
      url: p.url ?? null,
    }))
    .filter((x) => x.goodsId);
  if (!items.length) {
    message.warning('没有可导入的数据（缺 goodsId）');
    return;
  }
  importing.value = true;
  try {
    const r = await importCollectedRaw(items);
    message.success(`已导入 ${r?.detailWritten ?? 0} 条详情（收到 ${r?.received ?? items.length} 条）`);
    postCollectResult(true, r?.detailWritten ?? 0, '');
    await loadData();
    await loadStats();
  } catch (e) {
    // 门禁拒绝会带 fetchStatus=<值> 的明确 message，原样透出，不静默
    message.error('导入失败：' + e.message, 8);
    postCollectResult(false, 0, e.message);
  } finally {
    importing.value = false;
  }
}

/** 兜底：从剪贴板读 JSON 导入（数组 / {items:[...]} / 单个对象都接受） */
async function importFromClipboard() {
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch (e) {
    message.error('读取剪贴板失败：' + e.message);
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    message.error('剪贴板内容不是合法 JSON');
    return;
  }
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : [parsed]);
  await handleRawImport(arr);
}

onMounted(async () => {
  window.addEventListener('message', onCollectMessage);
  await loadSources();
  await loadThrottle();
  await loadStats();
  await loadData();
  await loadPublishStatus();
});

onUnmounted(() => {
  window.removeEventListener('message', onCollectMessage);
});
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

.filter-card {
  margin-bottom: 16px;
}

.goods-cell {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.goods-img {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: 6px;
  flex-shrink: 0;
  background: #f5f5f5;
}

.goods-info {
  min-width: 0;
}

.goods-title {
  font-size: 13px;
  font-weight: 500;
  color: #262626;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.goods-meta {
  margin-top: 4px;
  font-size: 12px;
  color: #8c8c8c;
}

.price {
  font-weight: 600;
  color: #d4380d;
}

.hint {
  color: #8c8c8c;
  font-size: 12px;
}

.batch-bar {
  margin-bottom: 12px;
  padding: 10px 16px;
  background: #e6f7ff;
  border: 1px solid #91d5ff;
  border-radius: 6px;
}

.batch-count {
  font-weight: 600;
  color: #1890ff;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}
</style>
