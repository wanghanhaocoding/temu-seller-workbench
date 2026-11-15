<template>
  <div class="crud-page">
    <!-- 统计 -->
    <a-row :gutter="[16, 16]" class="stat-row">
      <a-col :xs="12" :sm="8" :md="5">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">在售商品</div>
          <div class="stat-value">{{ (meta.stats?.onSale ?? 0).toLocaleString() }}</div>
        </a-card>
      </a-col>
      <a-col :xs="12" :sm="8" :md="5">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">筛选结果</div>
          <div class="stat-value">{{ total.toLocaleString() }}</div>
        </a-card>
      </a-col>
      <a-col :xs="12" :sm="8" :md="5">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">库内总数</div>
          <div class="stat-value">{{ (meta.stats?.total ?? 0).toLocaleString() }}</div>
          <div class="stat-sub">
            在售 {{ (meta.stats?.onSale ?? 0).toLocaleString() }} · 不在售
            {{ (meta.stats?.offSale ?? 0).toLocaleString() }} · 已删除
            {{ (meta.stats?.deleted ?? 0).toLocaleString() }}
          </div>
        </a-card>
      </a-col>
      <a-col :xs="12" :sm="8" :md="5">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">已选</div>
          <div class="stat-value">{{ selectedIds.length }}</div>
        </a-card>
      </a-col>
      <a-col :xs="12" :sm="8" :md="4">
        <a-card :bordered="false" class="stat-card">
          <div class="stat-label">最后同步</div>
          <div class="stat-value small">{{ shortTime(meta.stats?.lastSync) }}</div>
        </a-card>
      </a-col>
    </a-row>

    <!-- 筛选 -->
    <a-card :bordered="false" class="filter-card">
      <a-form layout="inline">
        <a-form-item label="搜索">
          <a-input
            v-model:value="filters.q"
            placeholder="商品名 / SPU / SKC / SKU / goodsId"
            allow-clear
            style="width: 260px"
            @press-enter="handleSearch"
          />
        </a-form-item>

        <a-form-item label="类目">
          <a-select
            v-model:value="filters.catId"
            placeholder="全部类目"
            allow-clear
            show-search
            option-filter-prop="label"
            style="width: 180px"
            :options="catOptions"
          />
        </a-form-item>

        <a-form-item label="状态">
          <a-select
            v-model:value="filters.saleStatus"
            placeholder="全部"
            allow-clear
            style="width: 150px"
            :options="saleStatusOptions"
          />
        </a-form-item>

        <a-form-item label="申报价">
          <a-space>
            <a-input-number
              v-model:value="filters.priceMin"
              :min="0"
              :precision="2"
              placeholder="最低 ¥"
              style="width: 96px"
            />
            <span style="color: #bfbfbf">~</span>
            <a-input-number
              v-model:value="filters.priceMax"
              :min="0"
              :precision="2"
              placeholder="最高 ¥"
              style="width: 96px"
            />
          </a-space>
        </a-form-item>

        <a-form-item label="销量">
          <a-input-number
            v-model:value="filters.salesMax"
            :min="0"
            placeholder="上限（填0=零动销）"
            style="width: 150px"
          />
        </a-form-item>

        <a-form-item label="作废规格">
          <!-- 三态：无 = **明确没有**作废规格；还没同步过状态的商品两边都不算（不把「没数据」当成「没有」）。 -->
          <a-select
            v-model:value="filters.hasInvalidSku"
            placeholder="全部"
            allow-clear
            style="width: 150px"
            :options="invalidSkuOptions"
            title="按「有没有已作废的规格」筛。选「无」只匹配明确没有的；还没同步过状态的商品两边都不算（先点一次「同步在售」）"
          />
        </a-form-item>

        <a-form-item label="排序">
          <a-select
            v-model:value="filters.sort"
            style="width: 170px"
            :options="sortOptions"
            @change="handleSortChange"
          />
        </a-form-item>

        <a-form-item label="待办">
          <a-checkbox v-model:checked="filters.violationOnly">只看违规待整改</a-checkbox>
        </a-form-item>

        <a-form-item>
          <a-space>
            <a-button type="primary" :loading="loading" @click="handleSearch">查询</a-button>
            <a-button @click="handleReset">重置</a-button>
            <a-button :loading="syncing" @click="startSync()">
              {{ syncing ? '同步中…' : '同步在售（约1分钟）' }}
            </a-button>
            <a class="sync-all-link" @click="startSync([0, 100, 200, 300])">全量四档</a>
            <a-button :loading="violationSyncing" @click="startViolationSyncTask()">
              {{ violationSyncing ? '同步违规中…' : '同步违规' }}
            </a-button>
          </a-space>
        </a-form-item>
      </a-form>

      <div v-if="syncing && syncProgress" class="sync-bar">
        正在同步：{{ syncProgress.label }} {{ syncProgress.done }}/{{ syncProgress.total }}
        （第 {{ syncProgress.page }}/{{ syncProgress.totalPages }} 页）
      </div>
      <div v-else-if="syncError" class="sync-bar sync-bar-error">上次同步失败：{{ syncError }}</div>
      <div v-if="violationSyncing && violationProgressText" class="sync-bar">
        正在同步违规：{{ violationProgressText }}
      </div>
      <div v-else-if="violationError" class="sync-bar sync-bar-error">上次违规同步失败：{{ violationError }}</div>
    </a-card>

    <div v-if="searchHit" class="hit-bar">
      精确命中 {{ items.length }} 条 ｜ 匹配方式：{{ searchHit.matchedBy }} ｜ 来源：
      {{ searchHit.source === 'live' ? '实时接口' : '本地库' }}
      <a style="margin-left: 12px" @click="clearHit">返回列表</a>
    </div>

    <!-- 批量操作 -->
    <div v-if="selectedIds.length" class="batch-bar">
      <a-space>
        <span class="batch-count">已选 {{ selectedIds.length }} 个商品</span>
        <a-button size="small" danger @click="openBatchOffline">批量下架</a-button>
        <a-button size="small" @click="exportSelected">导出选中</a-button>
        <a-button size="small" @click="copySelectedIds">复制 ID</a-button>
        <a-button size="small" :loading="exporting" @click="exportFiltered">导出全部筛选结果</a-button>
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
        row-key="productId"
        size="middle"
        :scroll="{ y: 620 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'image'">
            <a-image
              v-if="record.imageUrl"
              :src="record.imageUrl"
              :width="56"
              :height="56"
              style="object-fit: cover; border-radius: 4px"
            />
            <span v-else class="p-noimg">无图</span>
          </template>

          <template v-else-if="column.key === 'name'">
            <div class="p-name">{{ record.name }}</div>
            <div class="p-ids">
              <a class="id-chip" title="点击复制 SPU" @click="copyId(record.productId)">
                SPU {{ record.productId }}
              </a>
              <a class="id-chip" title="点击复制 SKC" @click="copyId(record.skcId)">
                SKC {{ record.skcId || '-' }}
              </a>
              <a
                class="id-chip"
                :title="record.skuIds && record.skuIds.length ? `点击复制全部 SKU（${record.skuIds.length} 个）` : '无 SKU'"
                @click="copySkuIds(record)"
              >
                SKU {{ skuText(record) }}
              </a>
            </div>
            <div class="p-meta">goodsId {{ record.goodsId }}</div>
          </template>

          <template v-else-if="column.key === 'category'">
            <div>{{ record.category || '-' }}</div>
            <div class="p-meta">
              <span class="p-meta-tag">展示类目</span>{{ record.categoryPath || '-' }}
            </div>
          </template>

          <template v-else-if="column.key === 'price'">
            <div class="p-price">{{ priceText(record) }}</div>
            <div class="p-meta">
              SKU {{ record.skuCount ?? 0 }}
              <template v-if="record.skuInvalidCount > 0">
                ｜<span class="p-invalid-sku" :title="invalidSkuTitle(record)">已作废 {{ record.skuInvalidCount }} 个</span>
              </template>
              <template v-else-if="record.skuInvalidCount == null">
                ｜<span
                  class="p-meta-tag"
                  title="这一行还没同步过 SKU 申报状态（点一次「同步在售」即可）；上面的价格是旧口径（含已作废规格）"
                >未同步</span>
              </template>
            </div>
          </template>

          <template v-else-if="column.key === 'sales'">
            <div class="p-sales" :class="{ zero: !(record.salesTotal > 0) }">
              {{ record.salesTotal ?? 0 }}
            </div>
            <div class="p-meta">近7天 {{ record.sales7d ?? 0 }}</div>
          </template>

          <template v-else-if="column.key === 'status'">
            <a-tag :color="statusColor(record)">{{ statusText(record) }}</a-tag>
            <a-tag
              v-if="record.violationCount"
              color="red"
              style="cursor: pointer; margin-top: 4px"
              title="查看违规明细"
              @click="showViolations(record)"
            >
              违规待整改 {{ record.violationCount }}
            </a-tag>
          </template>

          <template v-else-if="column.key === 'action'">
            <a-space>
              <a @click="showDetail(record)">详情</a>
              <a @click="showCarousel(record)">轮播图</a>
              <a @click="copyId(record.productId)">复制ID</a>
              <a v-if="record.onSale" class="offline-link" @click="offlineOne(record)">下架</a>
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
          :page-size-options="['20', '50', '100', '200']"
          :show-total="(t) => `共 ${t.toLocaleString()} 条`"
          size="middle"
          @change="loadData"
          @show-size-change="loadData"
        />
      </div>
    </a-card>

    <!-- 批量下架 -->
    <a-modal v-model:open="batchOpen" title="批量下架" width="720" :footer="null">
      <TaskProgress
        v-if="batchStatus.running || batchStatus.done"
        :status="batchStatus"
        :resumable="resumable"
        @stop="stopBatch"
        @resume="doResume"
        @export="exportOfflineLog"
      />

      <!-- 轮询断了要看得见（口径同本页 syncError）：不假装还在跑、也不假装结束了，只说清读不到并给重试 -->
      <a-alert
        v-if="batchPollError"
        type="warning"
        show-icon
        style="margin-top: 10px"
      >
        <template #message>
          {{ batchPollError }}
          <a style="margin-left: 8px" @click="pollBatch">重新轮询</a>
        </template>
      </a-alert>

      <!-- 只在没有进度视图时才显示这条，避免与 TaskProgress 里的续跑块重复 -->
      <div v-if="resumable && !batchStatus.running && !batchStatus.done" class="resume-bar">
        <span>
          可续跑任务 {{ resumable.batchId }}：失败 {{ resumable.failed }} · 未完成 {{ resumable.remaining }}
          <a-tag :color="resumable.dryRun ? 'blue' : 'red'" style="margin-left: 6px">
            {{ resumable.dryRun ? '演练' : '真下架' }}
          </a-tag>
        </span>
        <a-space>
          <a-button v-if="resumable.failed" size="small" @click="doResume('failed')">
            只重试失败项 ({{ resumable.failed }})
          </a-button>
          <a-button v-if="resumable.remaining" size="small" @click="doResume('remaining')">
            继续未完成 ({{ resumable.remaining }})
          </a-button>
        </a-space>
      </div>

      <div v-if="!batchStatus.running && batchStatus.done" class="resume-actions">
        <a-button size="small" @click="resetBatchForm">新建任务</a-button>
        <a-button size="small" @click="batchOpen = false">关闭</a-button>
      </div>

      <div v-if="!batchStatus.running && !batchStatus.done" class="batch-form">
        <a-alert
          type="warning"
          show-icon
          message="下架接近不可逆"
          description="后台明确提示：再次上架成功率会随时间推移不断降低，即便立即尝试，部分地区的成功率也不足 70%。建议先用「演练」确认清单。"
          style="margin-bottom: 16px"
        />
        <a-form layout="vertical">
          <a-form-item :label="`下架商品数（已选 ${batchIds.length} 个）`">
            <div>{{ batchIds.length }} 个</div>
          </a-form-item>
          <a-form-item label="下架原因类型（必填）" required>
            <a-select v-model:value="batchForm.offSaleType" :options="reasonOptions" style="width: 260px" />
          </a-form-item>
          <a-form-item label="下架原因文本（必填，后台要求填文本）" required>
            <a-textarea
              v-model:value="batchForm.reason"
              :rows="2"
              placeholder="例：长期零动销，清理库存"
              show-count
              :maxlength="100"
            />
          </a-form-item>
          <a-form-item label="每批数量">
            <a-input-number v-model:value="batchForm.batchSize" :min="1" :max="200" style="width: 120px" />
            <span class="bp-hint">每批之间自动暂停（防风控）</span>
          </a-form-item>
          <a-form-item label="模式">
            <a-radio-group v-model:value="batchForm.dryRun" button-style="solid">
              <a-radio-button :value="true">演练（不下架，只出报告）</a-radio-button>
              <a-radio-button :value="false">真下架</a-radio-button>
            </a-radio-group>
          </a-form-item>
        </a-form>
        <div class="batch-actions">
          <a-button v-if="batchStatus.running" danger @click="stopBatch">停止</a-button>
          <a-button @click="batchOpen = false">关闭</a-button>
          <a-button
            :type="batchForm.dryRun ? 'primary' : 'danger'"
            :loading="batchStarting"
            @click="submitBatchOffline"
          >
            {{ batchForm.dryRun ? '开始演练' : '确认真下架' }}
          </a-button>
        </div>
      </div>
    </a-modal>

    <!-- 全量轮播图 -->
    <a-modal v-model:open="galleryOpen" :title="galleryTitle" width="900" :footer="null">
      <a-spin :spinning="galleryLoading">
        <div v-if="galleryImages.length" class="gallery-tip">
          共 {{ galleryImages.length }} 张图（轮播图 {{ galleryCarouselCount }} 张）· 点图可放大与左右翻页
        </div>
        <a-image-preview-group>
          <div class="gallery-grid">
            <div v-for="(url, i) in galleryImages" :key="url" class="gallery-item">
              <a-image :src="url" :width="152" :height="152" style="object-fit: cover; border-radius: 4px" />
              <div class="gallery-idx">{{ i + 1 }}</div>
              <a :href="url" target="_blank" rel="noreferrer" class="gallery-orig">原图</a>
            </div>
          </div>
        </a-image-preview-group>
        <a-empty v-if="!galleryLoading && !galleryImages.length" description="该商品没有图片" />
      </a-spin>
    </a-modal>

    <!-- 详情抽屉 -->
    <a-drawer v-model:open="detailOpen" :title="detailTitle" width="720" placement="right">
      <a-spin :spinning="detailLoading">
        <a-descriptions v-if="detail" :column="1" bordered size="small">
          <a-descriptions-item label="商品名称">{{ detail.productName }}</a-descriptions-item>
          <a-descriptions-item label="productId">{{ detail.productId }}</a-descriptions-item>
          <a-descriptions-item label="goodsId">{{ detail.goodsId }}</a-descriptions-item>
          <a-descriptions-item label="类目">
            {{ detail.categories?.cat1?.catName }} / {{ detail.categories?.cat2?.catName }} /
            {{ detail.categories?.cat3?.catName }}
          </a-descriptions-item>
          <a-descriptions-item label="SKC 数">{{ detail.productSkcList?.length ?? 0 }}</a-descriptions-item>
          <a-descriptions-item label="SKU 数">
            {{ detail.productSkcList?.[0]?.productSkuList?.length ?? 0 }}
          </a-descriptions-item>
          <a-descriptions-item label="轮播图">{{ detail.carouselImageUrls?.length ?? 0 }} 张</a-descriptions-item>
          <a-descriptions-item label="商品属性">{{ detail.productPropertyList?.length ?? 0 }} 项</a-descriptions-item>
        </a-descriptions>

        <div v-if="skuRows.length" class="sku-section">
          <h4>SKU 明细</h4>
          <a-table :columns="skuColumns" :data-source="skuRows" :pagination="false" size="small" row-key="id">
            <template #bodyCell="{ column, record }">
              <!-- 申报状态（已生效/已作废）来自本地同步成果：平台详情接口**不返回** priceReviewStatus，
                   所以按 skuId 与本地库关联；没同步过就显示「未同步」，不猜。 -->
              <template v-if="column.key === 'review'">
                <a-tag v-if="record.reviewLabel" :color="record.reviewStatus === SKU_REVIEW_INVALID ? 'red' : 'green'">
                  {{ record.reviewLabel }}
                </a-tag>
                <a-tooltip v-else title="本地还没有这个 SPU 的 SKU 申报状态（先点一次「同步在售」）；平台详情接口不返回该字段">
                  <span class="p-meta-tag">未同步</span>
                </a-tooltip>
              </template>
            </template>
          </a-table>
        </div>
      </a-spin>
    </a-drawer>

    <!-- 违规待整改明细（对齐 Temu 后台弹窗：违规维度/违规站点/违规详情/整改意见/状态） -->
    <a-modal v-model:open="violationOpen" :title="violationTitle" :footer="null" width="900px">
      <a-spin :spinning="violationLoading">
        <a-table
          :columns="violationColumns"
          :data-source="violationRows"
          :pagination="false"
          row-key="rowKey"
          size="small"
        >
          <!-- 状态列：平台后台有这个字段，但本工具**没有采集它** —— 按「未采集」诚实空态显示，
               不编造一个看起来像平台事实的值（口径同本页的「未检测」）。 -->
          <template #bodyCell="{ column }">
            <template v-if="column.key === 'state'">
              <a-tooltip title="平台后台有该状态字段，本工具未采集 → 按「未采集」显示，不编造">
                <span class="p-meta">未采集</span>
              </a-tooltip>
            </template>
          </template>
        </a-table>
        <div v-if="!violationLoading && !violationRows.length" class="p-meta">暂无违规记录</div>
      </a-spin>
    </a-modal>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { createLatestGuard } from '@/utils/latest';
import { Modal, message } from 'ant-design-vue';
import TaskProgress from '@/components/TaskProgress.vue';
import {
  fetchProducts, fetchProductDetail, fetchProductsMeta, fetchProductsExport, offlineProduct,
  startProductSync, fetchSyncStatus, lookupProduct,
  fetchViolations, startViolationSync, fetchViolationSyncStatus,
  startBatchOffline, fetchOfflineStatus, stopBatchOffline, fetchOfflineLog,
  resumeBatchOffline, fetchOfflineJobs,
} from '@/api/temu';

const route = useRoute();
const loading = ref(false);
/** 列表加载的竞态守卫（见 src/utils/latest.js）*/
const loadGuard = createLatestGuard();
const exporting = ref(false);
const offlining = ref(false);
const batchOpen = ref(false);
const batchStarting = ref(false);
const batchIds = ref([]);
const batchForm = reactive({ offSaleType: 2001, reason: '', batchSize: 20, dryRun: true });
const batchStatus = ref({});
/** 下架进度轮询失败的原因（非空 = 已停止轮询、状态可能不新）*/
const batchPollError = ref('');
const lastBatchId = ref('');
const resumable = ref(null); // { batchId, failed, remaining, dryRun }
const reasonOptions = [
  { value: 2001, label: '亏损下架' },
  { value: 2002, label: '业务调整下架' },
  { value: 2003, label: '经营、库存策略下架' },
  { value: 2004, label: '节假日原因下架' },
  { value: 2005, label: '物流问题下架' },
  { value: 2006, label: '测款失败下架' },
];
let batchTimer = null;
const syncing = ref(false);
const syncProgress = ref(null);
const syncError = ref('');
const searchHit = ref(null);
const galleryOpen = ref(false);
const galleryLoading = ref(false);
const galleryImages = ref([]);
const galleryCarouselCount = ref(0);
const galleryTitle = ref('');
let syncTimer = null;

// 违规待整改：同步进度 + 明细弹窗
const violationSyncing = ref(false);
const violationProgress = ref(null);
const violationError = ref('');
const violationOpen = ref(false);
const violationLoading = ref(false);
const violationTitle = ref('');
const violationRows = ref([]);
let violationTimer = null;
const items = ref([]);
const total = ref(0);
const meta = ref({});
const selectedIds = ref([]);
const selectedRows = ref([]);

const filters = reactive({
  q: '',
  catId: undefined,
  saleStatus: undefined,
  priceMin: undefined,
  priceMax: undefined,
  salesMax: undefined,
  hasInvalidSku: undefined,
  violationOnly: false,
  sort: 'id_desc',
});

const pagination = reactive({ page: 1, size: 50 });

/**
 * 类目下拉：数字跟随「状态」筛选（选在售就显示在售的数），
 * 否则会出现「下拉写 7868、列表只有 2865」的错觉。
 * 名字用的是叶子类目（leafCat，发布时选的最末级类目）。
 */
const catOptions = computed(() => {
  const onlyOnSale = filters.saleStatus === 100;
  return (meta.value.categories ?? []).map((c) => ({
    label: onlyOnSale
      ? `${c.name} (在售 ${(c.countOnSale ?? 0).toLocaleString()})`
      : `${c.name} (${c.count.toLocaleString()})`,
    value: c.id,
  }));
});

/** 在售状态四档（与后端 skc_top_status 一致） */
const saleStatusOptions = [
  { label: '在售', value: 100 },
  { label: '不在售', value: 0 },
  { label: '已下架/终止', value: 200 },
  { label: '已删除', value: 300 },
];

const SALE_LABEL = { 100: '在售', 0: '不在售', 200: '已下架/终止', 300: '已删除', '-1': '本地残留' };

/** 「含已作废规格」三态（与后端 hasInvalidSku 一致）：'1'=有 / '0'=明确没有 / 空=不限 */
const invalidSkuOptions = [
  { label: '全部', value: '' },
  { label: '含已作废规格', value: '1' },
  { label: '无作废规格', value: '0' },
];
/** 已作废的枚举值（与后端 SKU_REVIEW_INVALID 对齐；文案取自 /api/products/meta 的 skuReviewLabels） */
const SKU_REVIEW_INVALID = 3;

function statusText(record) {
  const label = SALE_LABEL[record.saleStatus] ?? '未知';
  if (record.saleStatus === 300 && record.autoDeleteDays) return `${label}·剩${record.autoDeleteDays}天`;
  return label;
}

function statusColor(record) {
  if (record.saleStatus === 100) return 'success';
  if (record.saleStatus === 300) return 'error';
  if (record.saleStatus === 200) return 'warning';
  return 'default';
}

const sortOptions = [
  { label: '最新优先', value: 'id_desc' },
  { label: '最早优先', value: 'id_asc' },
  { label: '价格从低到高', value: 'price_asc' },
  { label: '价格从高到低', value: 'price_desc' },
  { label: '销量从低到高', value: 'sales_asc' },
  { label: '销量从高到低', value: 'sales_desc' },
  { label: '违规 多→少', value: 'violation_desc' },
  { label: '违规 少→多', value: 'violation_asc' },
  { label: '名称 A-Z', value: 'name_asc' },
  { label: '名称 Z-A', value: 'name_desc' },
];

const columns = [
  { title: '图片', key: 'image', width: '6%' },
  { title: '商品', key: 'name', width: '30%' },
  {
    title: '类目',
    key: 'category',
    width: '15%',
    // 悬停提示：说明上下两行是两套目录体系，避免以为对不上
    customHeaderCell: () => ({ title: '第一行＝叶子类目（发布商品时选的最末级类目，筛选/看板用的就是它）；第二行＝平台展示类目路径。两套一一对应但叫法常不同' }),
  },
  { title: '申报价', key: 'price', width: '11%' },
  { title: '销量', key: 'sales', width: '8%' },
  { title: '状态', key: 'status', width: '10%' },
  { title: '操作', key: 'action', width: '20%' },
];

/** 违规明细弹窗（字段与 Temu 后台弹窗一一对应） */
const violationColumns = [
  { title: '违规维度', dataIndex: 'type', width: '9%' },
  { title: '违规站点', dataIndex: 'site', width: '11%' },
  { title: '违规详情', dataIndex: 'details', width: '38%' },
  { title: '整改意见', dataIndex: 'suggestion', width: '30%' },
  { title: '状态', dataIndex: 'state', key: 'state', width: '12%' },
];

const rowSelection = computed(() => ({
  selectedRowKeys: selectedIds.value,
  onChange: (keys, rows) => {
    selectedIds.value = keys;
    selectedRows.value = rows;
  },
  preserveSelectedRowKeys: true,
}));

// 详情
const detailOpen = ref(false);
const detailLoading = ref(false);
const detail = ref(null);
const detailTitle = ref('');

const skuColumns = [
  { title: '规格', dataIndex: 'spec', width: '30%' },
  { title: '申报价', dataIndex: 'price', width: '18%' },
  { title: '申报状态', dataIndex: 'reviewLabel', key: 'review', width: '14%' },
  { title: '体积', dataIndex: 'volume', width: '20%' },
  { title: '重量', dataIndex: 'weight', width: '18%' },
];

const skuRows = computed(() => {
  const skus = detail.value?.productSkcList?.[0]?.productSkuList ?? [];
  const reviewMap = detail.value?.skuReview ?? {};
  const labels = meta.value.skuReviewLabels ?? {};
  return skus.map((s) => {
    const reviewStatus = reviewMap[String(s.productSkuId)] ?? null;
    return {
      id: s.productSkuId,
      spec: (s.productSkuSpecList ?? []).map((x) => `${x.parentSpecName}:${x.specName}`).join(' / '),
      price: s.supplierPrice != null ? `$${(s.supplierPrice / 100).toFixed(2)}` : '-',
      reviewStatus,
      // 未观测到的取值不编文案：没标签就不显示（模板里会显示「未同步」）
      reviewLabel: reviewStatus == null ? '' : (labels[reviewStatus] ?? ''),
      volume: s.productSkuWhExtAttr?.productSkuVolume
        ? `${s.productSkuWhExtAttr.productSkuVolume.len / 10}×${s.productSkuWhExtAttr.productSkuVolume.width / 10}×${s.productSkuWhExtAttr.productSkuVolume.height / 10} cm`
        : '-',
      weight: s.productSkuWhExtAttr?.productSkuWeight?.value != null
        ? formatWeight(s.productSkuWhExtAttr.productSkuWeight.value)
        : '-',
    };
  });
});

function formatWeight(g) {
  return g >= 1000 ? `${(g / 1000).toFixed(2)} kg` : `${g} g`;
}

function shortTime(iso) {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '-';
  }
}

/**
 * 申报价（分 → 元），区间展示。
 * **已作废规格不计入**（与后端筛选同一个口径）；未重新同步过的行没有有效价，
 * 回退到旧区间（单元格里会另行标「未同步」—— 不一致要说出来，不能静静显示一个偏高的区间）。
 */
function priceText(record) {
  // 全部规格都已作废：这一行**没有任何有效申报价**，不能把作废价当商品价格显示
  if (record.priceMinValid == null && record.skuInvalidCount > 0) return '—';
  const min = record.priceMinValid ?? record.priceMin;
  const max = record.priceMaxValid ?? record.priceMax;
  if (min == null) return '-';
  const lo = (min / 100).toFixed(2);
  if (max == null || max === min) return `¥${lo}`;
  return `¥${lo} ~ ¥${(max / 100).toFixed(2)}`;
}

/** 「已作废 N 个」的悬停说明：把它们被排除在区间外的价格也报出来 */
function invalidSkuTitle(record) {
  const lo = record.priceMinInvalid;
  const hi = record.priceMaxInvalid;
  const prices = lo == null ? ''
    : lo === hi ? `：¥${(lo / 100).toFixed(2)}`
      : `：¥${(lo / 100).toFixed(2)} ~ ¥${(hi / 100).toFixed(2)}`;
  return `已作废 ${record.skuInvalidCount} 个规格${prices}（不计入上面的申报价，平台上这些规格的申报价不会再被审核/报价流程使用）`;
}

function currentParams() {
  return {
    q: filters.q || undefined,
    catId: filters.catId || undefined,
    saleStatus: filters.saleStatus ?? undefined,
    priceMin: filters.priceMin != null ? Math.round(filters.priceMin * 100) : undefined,
    priceMax: filters.priceMax != null ? Math.round(filters.priceMax * 100) : undefined,
    salesMax: filters.salesMax != null ? filters.salesMax : undefined,
    hasInvalidSku: filters.hasInvalidSku || undefined,
    violationOnly: filters.violationOnly ? 1 : undefined,
    sort: filters.sort,
  };
}

async function loadMeta() {
  try {
    meta.value = await fetchProductsMeta();
  } catch (e) {
    message.error('统计加载失败: ' + e.message);
  }
}

async function loadData() {
  const seq = loadGuard.begin(); // 竞态守卫：旧响应不许覆盖新选择（见 src/utils/latest.js）
  loading.value = true;
  try {
    const r = await fetchProducts({
      page: pagination.page,
      size: pagination.size,
      ...currentParams(),
    });
    if (!loadGuard.isLatest(seq)) return;
    items.value = r.items ?? [];
    total.value = r.total ?? 0;
  } catch (e) {
    if (!loadGuard.isLatest(seq)) return;
    message.error('加载失败: ' + e.message);
    items.value = [];
    total.value = 0;
  } finally {
    if (loadGuard.isLatest(seq)) loading.value = false;
  }
}

function handleSearch() {
  const q = (filters.q || '').trim();
  // 纯数字长 ID → 先精确命中（本地优先，未命中转实时接口）
  if (/^\d{6,}$/.test(q)) return lookup(q);
  searchHit.value = null;
  pagination.page = 1;
  loadData();
}

/** 换排序立即重查，不用再点一次「查询」 */
function handleSortChange() {
  searchHit.value = null;
  pagination.page = 1;
  loadData();
}

/** 精确查 SPU / SKC / SKU */
async function lookup(q) {
  loading.value = true;
  try {
    const r = await lookupProduct(q);
    if (!r.items?.length) {
      searchHit.value = null;
      message.warning(r.reason || '没查到该 ID');
      return;
    }
    searchHit.value = {
      source: r.source,
      // 本地命中时按实际命中的列区分；万一一个数字同时命中多种（库里目前 0 例），全部列出
      matchedBy: [...new Set(r.items.map((x) => x.matchedBy).filter(Boolean))].join('/') || r.matchedBy,
    };
    items.value = r.items;
    total.value = r.items.length;
  } catch (e) {
    message.error('查询失败: ' + e.message);
  } finally {
    loading.value = false;
  }
}

function clearHit() {
  searchHit.value = null;
  pagination.page = 1;
  loadData();
}

/** 全量轮播图（实时调详情） */
async function showCarousel(record) {
  galleryOpen.value = true;
  galleryLoading.value = true;
  galleryTitle.value = `全量轮播图 · ${record.productId}`;
  galleryImages.value = [];
  galleryCarouselCount.value = 0;
  try {
    const d = await fetchProductDetail(record.productId);
    const carousel = d?.carouselImageUrls ?? [];
    galleryCarouselCount.value = carousel.length;
    const skcImgs = (d?.productSkcList ?? []).flatMap((s) => [
      ...(s.productSkcImageExtList ?? []).map((x) => x.imgUrl),
      ...(s.previewImgUrls ?? []),
      s.colorImageUrl,
    ]);
    galleryImages.value = [...new Set([...carousel, ...skcImgs].filter(Boolean))];
  } catch (e) {
    message.error('轮播图加载失败: ' + e.message);
  } finally {
    galleryLoading.value = false;
  }
}

function handleReset() {
  filters.q = '';
  filters.catId = undefined;
  filters.saleStatus = undefined;
  filters.priceMin = undefined;
  filters.priceMax = undefined;
  filters.salesMax = undefined;
  filters.hasInvalidSku = undefined;
  filters.violationOnly = false;
  filters.sort = 'id_desc';
  pagination.page = 1;
  loadData();
}

function clearSelection() {
  selectedIds.value = [];
  selectedRows.value = [];
}

async function copyId(id) {
  try {
    await navigator.clipboard.writeText(String(id));
    message.success('已复制 ' + id);
  } catch {
    message.error('复制失败');
  }
}

const MAX_INLINE_SKU = 2;

/** SKU 列展示：<=2 个直接列 ID，多了只显示个数（完整列表在 tooltip / 复制里） */
function skuText(record) {
  const ids = record.skuIds ?? [];
  if (!ids.length) return record.skuCount ? `${record.skuCount} 个` : '-';
  if (ids.length <= MAX_INLINE_SKU) return ids.join(', ');
  return `${ids.slice(0, MAX_INLINE_SKU).join(', ')} 等 ${ids.length} 个`;
}

async function copySkuIds(record) {
  const ids = record.skuIds ?? [];
  if (!ids.length) { message.warning('该商品没有 SKU ID'); return; }
  try {
    await navigator.clipboard.writeText(ids.join('\n'));
    message.success(`已复制 ${ids.length} 个 SKU ID`);
  } catch {
    message.error('复制失败');
  }
}

async function copySelectedIds() {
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

/** 导出选中的（从已选行生成） */
function exportSelected() {
  const rows = selectedRows.value.length ? selectedRows.value : items.value.filter((x) => selectedIds.value.includes(x.productId));
  if (!rows.length) { message.warning('没有选中商品'); return; }
  const header = ['SPU(productId)', 'SKC(skcId)', 'SKU(skuIds)', 'goodsId', '商品名称', '叶子类目', '类目路径', '在售状态', '累计销量', '近7天销量', '申报价下限CNY', '申报价上限CNY', 'SKU数', '图片链接'];
  // 公式注入防护：= + - @ 开头的单元格会被 Excel 当公式执行
  const esc = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.productId, r.skcId, (r.skuIds ?? []).join(' '), r.goodsId, r.name, r.category, r.categoryPath,
      SALE_LABEL[r.saleStatus] ?? '',
      r.salesTotal ?? 0,
      r.sales7d ?? '',
      r.priceMin != null ? (r.priceMin / 100).toFixed(2) : '',
      r.priceMax != null ? (r.priceMax / 100).toFixed(2) : '',
      r.skuCount ?? '',
      r.imageUrl ?? '',
    ].map(esc).join(','));
  }
  downloadCsv(lines.join('\n'), `selected-${Date.now()}.csv`);
  message.success(`已导出 ${rows.length} 条`);
}

/** 导出全部筛选结果 */
async function exportFiltered() {
  exporting.value = true;
  try {
    const r = await fetchProductsExport(currentParams());
    downloadCsv(r.csv, `products-${Date.now()}.csv`);
    message.success(`已导出 ${r.count} 条`);
  } catch (e) {
    message.error('导出失败: ' + e.message);
  } finally {
    exporting.value = false;
  }
}

/** ── 手动同步 Temu ───────────────── */

async function refreshSyncStatus() {
  const s = await fetchSyncStatus();
  syncing.value = s.running;
  syncProgress.value = s.progress;
  syncError.value = s.error || '';
  return s;
}

function stopPolling() {
  if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
}

function watchSync() {
  stopPolling();
  syncTimer = setInterval(async () => {
    try {
      const s = await refreshSyncStatus();
      if (!s.running) {
        stopPolling();
        if (s.error) message.error('同步失败：' + s.error, 10);
        else if (s.lastResult) {
          const line = s.lastResult.counts
            .filter((c) => c.api != null)
            .map((c) => `${c.label} ${c.db}`)
            .join(' · ');
          message.success(`同步完成：${line}`, 8);
        }
        await loadMeta();
        await loadData();
      }
    } catch (e) {
      stopPolling();
      syncing.value = false;
      syncError.value = e.message;
    }
  }, 2000);
}

async function startSync(buckets) {
  if (syncing.value) return;
  try {
    await startProductSync(buckets);
    syncing.value = true;
    syncError.value = '';
    message.info(buckets ? '已开始全量四档同步（约 3 分钟）' : '已开始同步在售档（约 1 分钟），可继续浏览', 6);
    watchSync();
  } catch (e) {
    message.warning(e.message);
  }
}

/** ── 违规待整改（同步 + 明细） ────────── */

const violationProgressText = computed(() => {
  const p = violationProgress.value;
  if (!p) return '';
  if (p.phase === 'scan-start') return `扫描 ${p.spuTotal} 个 SPU，分 ${p.batches} 批`;
  if (p.phase === 'scan') return `扫描 ${p.done}/${p.total} 批（已扫 ${p.scanned} 个，命中违规 ${p.found}）`;
  if (p.phase === 'detail-start') return `拉违规明细：${p.found} 个 SPU`;
  if (p.phase === 'detail') return `拉违规明细 ${p.done}/${p.total}（已入库 ${p.writtenProducts} 个 SPU）`;
  if (p.phase === 'retry') return `重试 ${p.tag}（第 ${p.attempt} 次）`;
  return '';
});

async function refreshViolationStatus() {
  const s = await fetchViolationSyncStatus();
  violationSyncing.value = s.running;
  violationProgress.value = s.progress;
  violationError.value = s.error || '';
  return s;
}

function stopViolationPolling() {
  if (violationTimer) { clearInterval(violationTimer); violationTimer = null; }
}

function watchViolation() {
  stopViolationPolling();
  violationTimer = setInterval(async () => {
    try {
      const s = await refreshViolationStatus();
      if (s.running) return;
      stopViolationPolling();
      if (s.error) {
        message.error('违规同步失败：' + s.error, 10);
      } else if (s.lastResult) {
        const r = s.lastResult;
        message.success(`违规同步完成：命中 ${r.violatingProducts} 个商品 / 入库 ${r.writtenRows} 条明细`, 8);
      }
      await loadMeta();
      await loadData();
    } catch (e) {
      stopViolationPolling();
      violationSyncing.value = false;
      violationError.value = e.message;
    }
  }, 2000);
}

async function startViolationSyncTask() {
  if (violationSyncing.value) return;
  try {
    await startViolationSync();
    violationSyncing.value = true;
    violationError.value = '';
    message.info('已开始同步违规明细（约 1-3 分钟），可继续浏览', 6);
    watchViolation();
  } catch (e) {
    message.warning(e.message);
  }
}

/** 打开某个 SPU 的违规明细（数据来自本地库，与 Temu 后台弹窗字段一致） */
async function showViolations(record) {
  violationOpen.value = true;
  violationLoading.value = true;
  violationTitle.value = `违规待整改 · SPU ${record.productId}`;
  violationRows.value = [];
  try {
    const r = await fetchViolations({ productId: record.productId, size: 200 });
    // 不编造 state：后端 queryViolations 与 product_violations 表都**没有**这一列
    // （平台后台的弹窗有它，我们尚未采集）。空态由表格的 bodyCell 渲染成「未采集」。
    violationRows.value = (r.items ?? []).map((x, i) => ({
      ...x,
      rowKey: `${x.productId}-${x.site}-${x.punishStartTs}-${i}`,
    }));
  } catch (e) {
    message.error('违规明细加载失败: ' + e.message);
  } finally {
    violationLoading.value = false;
  }
}

async function showDetail(record) {
  detailOpen.value = true;
  detailLoading.value = true;
  detailTitle.value = (record.name || '').slice(0, 30) || '商品详情';
  detail.value = null;
  try {
    detail.value = await fetchProductDetail(record.productId);
  } catch (e) {
    message.error('详情加载失败: ' + e.message);
  } finally {
    detailLoading.value = false;
  }
}

/** ── 下架 ────────────────────────────── */

/** 二次确认（下架是对 Temu 的真实写操作，不可撤销） */
function confirmOffline(count, hint) {
  return new Promise((resolve) => {
    Modal.confirm({
      title: `确认下架 ${count} 个商品？`,
      content: `${hint || ''}下架后该 SPU 下的全部 SKC 都会在 Temu 前台停售，需重新上架才能恢复。`,
      okText: '确认下架',
      okType: 'danger',
      cancelText: '取消',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

/** 返回失败描述；全部成功返回 null */
function offlineFailure(productId, res) {
  if (res?.allOk) return null;
  const bad = (res?.results ?? []).filter((x) => !x.ok);
  const why = bad.map((x) => x.message).filter(Boolean).join('；') || '部分 SKC 未下架';
  return `${productId}（${why}）`;
}

/** 单个下架 */
async function offlineOne(record) {
  const ok = await confirmOffline(1, `productId ${record.productId}\n`);
  if (!ok) return;
  offlining.value = true;
  try {
    const res = await offlineProduct(record.productId);
    const fail = offlineFailure(record.productId, res);
    if (fail) message.warning(`下架未完全成功：${fail}`, 8);
    else message.success(`已下架 ${record.productId}`);
    await loadData();
    await loadMeta();
  } catch (e) {
    message.error('下架失败: ' + e.message);
  } finally {
    offlining.value = false;
  }
}

/** 批量下架（后端任务 + 演练模式） */

function openBatchOffline() {
  const rows = (selectedRows.value.length
    ? selectedRows.value
    : items.value.filter((x) => selectedIds.value.includes(x.productId)))
    .filter((x) => x.onSale);
  if (!rows.length) { message.warning('选中的商品里没有在售的'); return; }
  batchIds.value = rows.map((r) => r.productId);
  batchForm.reason = batchForm.reason || '长期零动销，清理库存';
  batchStatus.value = {};
  batchOpen.value = true;
  loadResumable();
}

/** 查最近任务，判断有没有可续跑的（失败项/未完成项） */
async function loadResumable() {
  try {
    const r = await fetchOfflineJobs(10);
    resumable.value = (r.items ?? []).find((j) => j.failed > 0 || j.remaining > 0) ?? null;
  } catch {
    resumable.value = null;
  }
}

async function doResume(mode) {
  const job = resumable.value;
  if (!job) return;
  if (!job.dryRun) {
    const ok = await new Promise((resolve) => {
      Modal.confirm({
        title: `确认继续真下架？`,
        content: `继续任务 ${job.batchId}（${mode === 'failed' ? '只重试失败项' : '继续未完成项'}）。下架接近不可逆，请确认。`,
        okText: '继续',
        okType: 'danger',
        cancelText: '取消',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!ok) return;
  }
  try {
    const r = await resumeBatchOffline({ batchId: job.batchId, mode, confirm: job.dryRun ? undefined : 'DELIST' });
    message.success(r.note || '已开始续跑');
    lastBatchId.value = r.batchId;
    resumable.value = null;
    pollBatch();
  } catch (e) {
    message.error('续跑失败: ' + e.message);
  }
}

async function submitBatchOffline() {
  if (!batchForm.reason.trim()) { message.warning('下架原因必填'); return; }
  if (batchForm.dryRun === false) {
    const ok = await new Promise((resolve) => {
      Modal.confirm({
        title: `确认真下架 ${batchIds.value.length} 个商品？`,
        content: '后台提示：再次上架成功率会随时间降低，即便立即尝试部分地区也不足 70%。此操作接近不可逆。',
        okText: '确认下架',
        okType: 'danger',
        cancelText: '取消',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!ok) return;
  }
  batchStarting.value = true;
  try {
    const r = await startBatchOffline({
      productIds: batchIds.value,
      offSaleType: batchForm.offSaleType,
      reason: batchForm.reason.trim(),
      batchSize: batchForm.batchSize,
      dryRun: batchForm.dryRun,
      // 真下架必须带确认令牌（后端只认这个字符串），防止误触/被调用
      confirm: batchForm.dryRun ? undefined : 'DELIST',
    });
    lastBatchId.value = r.batchId || lastBatchId.value;
    message.success(r.note || '任务已启动');
    pollBatch();
  } catch (e) {
    message.error('启动失败: ' + e.message);
  } finally {
    batchStarting.value = false;
  }
}

function pollBatch() {
  clearInterval(batchTimer);
  batchPollError.value = '';
  batchTimer = setInterval(async () => {
    try {
      const r = await fetchOfflineStatus();
      batchStatus.value = r.status;
      if (!r.status.running) {
        clearInterval(batchTimer);
        batchTimer = null;
        if (r.status.error) message.error('任务中止：' + r.status.error, 8);
        else if (r.status.dryRun) message.info(`演练完成：${r.status.ok} 个将被下架、跳过 ${r.status.skipped}、失败 ${r.status.failed}`, 8);
        else message.success(`下架完成：成功 ${r.status.ok}、失败 ${r.status.failed}`, 8);
        await loadData();
        await loadMeta();
        await loadResumable();
      }
    } catch (e) {
      // 失败不许静默停轮询：下架是**不可逆**操作，用户会以为任务还在跑。
      // 不把 batchStatus 伪造成「已结束」（任务可能真的还在跑）—— 如实说「读不到了」+ 给重试。
      clearInterval(batchTimer);
      batchTimer = null;
      batchPollError.value = '读取下架进度失败，已停止轮询：' + e.message + '（任务可能仍在运行）';
    }
  }, 1500);
}

function resetBatchForm() {
  batchStatus.value = {};
  loadResumable();
}

async function stopBatch() {
  try { await stopBatchOffline(); message.info('已请求停止'); } catch (e) { message.error(e.message); }
}

async function exportOfflineLog() {
  try {
    const r = await fetchOfflineLog({ onlyFailed: 1, limit: 1000 });
    const header = ['productId', 'SKC数', '原因类型', '原因', '消息', '演练', '时间'];
    const esc = (v) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const lines = [header.join(',')];
    for (const x of r.items) {
      lines.push([x.product_id, x.skc_count, x.off_sale_type, x.reason, x.message, x.dry_run ? '是' : '否', x.at].map(esc).join(','));
    }
    downloadCsv(lines.join('\n'), `offline-failed-${Date.now()}.csv`);
  } catch (e) {
    message.error('导出失败: ' + e.message);
  }
}


onMounted(async () => {
  // 从「分布看板」点格子跳过来时，用 URL 参数预填筛选
  const q = route.query;
  if (q.catId) filters.catId = Number(q.catId);
  if (q.priceMin) filters.priceMin = Number(q.priceMin) / 100;
  if (q.priceMax) filters.priceMax = Number(q.priceMax) / 100;
  if (q.salesMax != null) filters.salesMax = Number(q.salesMax);
  if (q.saleStatus != null) filters.saleStatus = Number(q.saleStatus);
  await loadMeta();
  await loadData();
  // 刷新页面时如果后端正在同步，继续显示进度
  try {
    const s = await refreshSyncStatus();
    if (s.running) watchSync();
  } catch { /* 进度查询失败不影响列表 */ }
  try {
    const s = await refreshViolationStatus();
    if (s.running) watchViolation();
  } catch { /* 同上 */ }
});

onUnmounted(() => { stopPolling(); stopViolationPolling(); clearInterval(batchTimer); });
</script>

<style scoped>
.stat-row { margin-bottom: 16px; }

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

.stat-value.small { font-size: 14px; }

.filter-card { margin-bottom: 16px; }

.filter-card :deep(.ant-form-item) { margin-bottom: 8px; }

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

.p-name {
  font-weight: 500;
  color: #262626;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.p-meta {
  margin-top: 2px;
  font-size: 12px;
  color: #8c8c8c;
}

.p-meta-tag {
  display: inline-block;
  margin-right: 4px;
  padding: 0 4px;
  font-size: 11px;
  color: #8c8c8c;
  background: #f5f5f5;
  border-radius: 3px;
}

.p-ids {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.id-chip {
  padding: 0 6px;
  font-size: 12px;
  line-height: 18px;
  color: #0958d9;
  background: #f0f7ff;
  border: 1px solid #d6e8ff;
  border-radius: 4px;
  white-space: nowrap;
}

.id-chip:hover {
  color: #003eb3;
  background: #e6f4ff;
  border-color: #91caff;
}

.offline-link { color: #ff4d4f; }
.offline-link:hover { color: #ff7875; }

.p-price { font-weight: 600; color: #d4380d; }
/* 已作废规格标记：提醒「上面的区间已经把它们排除了」，别以为规格丢了 */
.p-invalid-sku { color: #d46b08; cursor: help; }
.p-sales { font-weight: 600; color: #0958d9; }
.p-sales.zero { color: #bfbfbf; font-weight: 400; }
.p-noimg { font-size: 12px; color: #bfbfbf; }

.stat-sub { margin-top: 4px; font-size: 12px; color: #8c8c8c; }

.sync-all-link { margin-left: 10px; font-size: 12px; color: #8c8c8c; }
.sync-all-link:hover { color: #1890ff; }

.sync-bar {
  margin-top: 8px;
  padding: 6px 12px;
  font-size: 13px;
  color: #0958d9;
  background: #e6f4ff;
  border: 1px solid #91caff;
  border-radius: 6px;
}

.sync-bar-error {
  color: #cf1322;
  background: #fff2f0;
  border-color: #ffccc7;
}

.resume-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
  padding: 8px 12px;
  font-size: 13px;
  color: #0958d9;
  background: #e6f4ff;
  border: 1px solid #91caff;
  border-radius: 6px;
}
.resume-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 12px; }
.batch-progress { padding: 4px 0; }
.bp-head { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; font-size: 13px; }
.bp-ok { color: #389e0d; }
.bp-skip { color: #8c8c8c; }
.bp-fail { color: #cf1322; }
.bp-cur { color: #8c8c8c; }
.bp-err { margin-top: 10px; color: #cf1322; font-size: 13px; }
.bp-note { margin-top: 8px; color: #d46b08; font-size: 13px; }
.bp-fail-list { margin-top: 12px; max-height: 260px; overflow: auto; font-size: 12px; }
.bp-fail-item { padding: 3px 0; color: #cf1322; }
.bp-hint { margin-left: 8px; font-size: 12px; color: #8c8c8c; }
.batch-actions { display: flex; justify-content: flex-end; gap: 10px; }

.hit-bar {
  margin-bottom: 12px;
  padding: 8px 14px;
  font-size: 13px;
  color: #0958d9;
  background: #e6f4ff;
  border: 1px solid #91caff;
  border-radius: 6px;
}

.gallery-tip { margin-bottom: 12px; font-size: 13px; color: #595959; }

.gallery-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.gallery-item { position: relative; }

.gallery-idx {
  position: absolute;
  top: 4px;
  left: 4px;
  min-width: 20px;
  padding: 0 5px;
  font-size: 12px;
  line-height: 18px;
  color: #fff;
  text-align: center;
  background: rgba(0, 0, 0, 0.45);
  border-radius: 10px;
}

.gallery-orig {
  position: absolute;
  right: 4px;
  bottom: 4px;
  padding: 0 6px;
  font-size: 12px;
  line-height: 18px;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  border-radius: 10px;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.sku-section { margin-top: 24px; }

.sku-section h4 { margin-bottom: 12px; font-weight: 600; }
</style>
