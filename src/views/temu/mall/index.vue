<template>
  <div class="crud-page">
    <!-- 登出也要把店铺列出来：卡片来自「账号管理」的绑定关系，只是没有在线证据 -->
    <a-alert
      v-if="sessionError"
      class="block"
      type="warning"
      show-icon
      message="当前没有可用登录态"
      :description="`${sessionError}。下面的店铺来自「账号管理」的绑定关系；账号在线状态与任务执行都需要先登录。`"
    />

    <!-- ① 筛选 -->
    <a-card :bordered="false" class="block">
      <a-form layout="inline" :model="query" class="filter-form" @submit.prevent>
        <a-form-item label="店铺ID">
          <a-input v-model:value="query.mallId" placeholder="请输入店铺ID" allow-clear style="width: 170px" />
        </a-form-item>
        <a-form-item label="店铺名称">
          <a-input v-model:value="query.mallName" placeholder="请输入店铺名称" allow-clear style="width: 170px" />
        </a-form-item>
        <a-form-item label="关联账号">
          <a-select
            v-model:value="query.accountId"
            :options="accountOptions"
            placeholder="请选择关联账号"
            allow-clear
            show-search
            option-filter-prop="label"
            style="width: 190px"
          />
        </a-form-item>
        <a-form-item label="更新时间">
          <a-range-picker v-model:value="query.updatedRange" value-format="YYYY-MM-DD" style="width: 240px" />
        </a-form-item>
        <a-form-item>
          <a-space>
            <a-button type="primary" :loading="loading" @click="loadAll">查询</a-button>
            <a-button @click="resetQuery">重置</a-button>
          </a-space>
        </a-form-item>
      </a-form>

      <!-- ② 工具栏 -->
      <div class="toolbar">
        <a-space wrap>
          <a-tooltip :title="NOT_READY.autoRun">
            <a-button type="primary" @click="notReady('一键运行')">
              <ThunderboltOutlined /> 一键运行
            </a-button>
          </a-tooltip>
          <a-tooltip :title="NOT_READY.autoRunCfg">
            <a-button @click="notReady('默认自动运行配置')">默认自动运行配置</a-button>
          </a-tooltip>
          <a-button :loading="loading" @click="loadAll"><ReloadOutlined /> 刷新</a-button>
        </a-space>
        <span class="toolbar-hint">
          共 {{ filtered.length }} 个店铺
          <template v-if="meta.activeMallId">｜当前活跃店铺 ID：{{ meta.activeMallId }}</template>
          ｜「更新时间」用的是店铺绑定到账号的时间
        </span>
      </div>

      <!-- ③ 合规总览（真实只读聚合；点数字直达对应任务的配置面板） -->
      <div v-if="overview.items.length" class="overview">
        <span class="ov-title">合规总览</span>
        <a-tag
          v-for="o in overview.items"
          :key="o.key"
          :color="o.error ? 'default' : (o.count ? 'orange' : 'green')"
          class="ov-tag"
          @click="gotoOverview(o.key)"
        >
          {{ o.label }}：<b>{{ o.error ? '—' : (o.count ?? '-') }}</b>
          <span v-if="o.error" class="ov-err">（未登录或读取失败）</span>
        </a-tag>
        <a-button size="small" :loading="overviewLoading" @click="loadOverview">刷新</a-button>
        <a-badge v-if="unreadMessages.length" :count="unreadMessages.length" :offset="[-2, 0]" />
        <span v-if="overview.error" class="ov-err">{{ overview.error }}</span>
        <div v-if="showUnread && unreadMessages.length" class="ov-msgs">
          <div v-for="m in unreadMessages.slice(0, 5)" :key="m.id" class="ov-msg">
            <b>{{ m.title }}</b> — {{ m.content }}
          </div>
        </div>
      </div>
    </a-card>

    <!-- ④ 店铺卡片网格 -->
    <a-spin :spinning="loading">
      <div v-if="paged.length" class="shop-grid">
        <a-card
          v-for="shop in paged"
          :key="shop.mallId"
          :bordered="false"
          class="shop-card"
          :class="{ 'is-active': shop.active }"
        >
          <!-- 头部：图标 / 店名 + 操作 / ID + IP -->
          <div class="sc-head">
            <div class="sc-avatar">{{ avatarText(shop) }}</div>
            <div class="sc-main">
              <div class="sc-name-row">
                <div class="sc-name">
                  {{ shop.mallName || '未命名店铺' }}
                  <a-tag v-if="manageView(shop)" :color="manageView(shop).color" class="sc-managed">
                    {{ manageView(shop).label }}
                  </a-tag>
                  <a-tag v-if="shop.active" color="blue" class="sc-managed">当前店铺</a-tag>
                </div>
                <div class="sc-ops">
                  <a-button size="small" type="primary" @click="openFeature(shop)">功能中心</a-button>
                  <a-dropdown trigger="click">
                    <a-button size="small">更多 <DownOutlined /></a-button>
                    <template #overlay>
                      <a-menu @click="(e) => onMore(e.key, shop)">
                        <a-menu-item key="proxy">IP管理</a-menu-item>
                        <a-menu-item key="exit">验证出口</a-menu-item>
                        <a-menu-item key="unbind" :disabled="!shop.accountId">解绑账号</a-menu-item>
                      </a-menu>
                    </template>
                  </a-dropdown>
                </div>
              </div>
              <div class="sc-meta">
                店铺ID：{{ shop.mallId }}
                <a-tooltip title="复制店铺ID">
                  <CopyOutlined class="sc-copy" @click="copyText(shop.mallId)" />
                </a-tooltip>
              </div>
              <!-- 「配置了代理」≠「真的在走代理」：这里只陈述配置，实测结论由「验证出口」给 -->
              <div class="sc-meta">
                IP：{{ shop.ip ? `已配置：${shop.ip}` : '未配置代理（直连本机 IP）' }}
                <a-tag v-if="shop.ipStatus && shop.ipStatus !== 'normal'" color="orange" class="sc-mini">
                  {{ shop.ipStatus === 'expired' ? '已过期' : '已停用' }}
                </a-tag>
              </div>
              <div v-if="exitLoading[shop.mallId]" class="sc-exit">
                <a-spin size="small" /> <span class="sc-exit-note">正在实测出口…</span>
              </div>
              <div v-else-if="exitResults[shop.mallId]" class="sc-exit">
                <a-tag :color="exitResults[shop.mallId].color">{{ exitResults[shop.mallId].label }}</a-tag>
                <span class="sc-exit-note" :class="exitResults[shop.mallId].ok ? 'ok' : 'bad'">
                  {{ exitResults[shop.mallId].detail }}
                </span>
              </div>
            </div>
          </div>

          <!-- 中部：自动运行 / 账号状态 / 店铺状态 -->
          <div class="sc-body">
            <div class="sc-row">
              <span class="sc-row-lbl"><ThunderboltOutlined /> 自动运行功能</span>
              <a-tooltip :title="NOT_READY.autoRunCfg">
                <a-button size="small" type="primary" @click="notReady('自动运行功能')">配置</a-button>
              </a-tooltip>
            </div>
            <div class="sc-row">
              <span class="sc-row-lbl">
                <UserOutlined /> 账号状态
                <span v-if="shop.accountName" class="sc-row-sub">（{{ shop.accountName }}）</span>
              </span>
              <a-tag :color="accountView(shop).color">{{ accountView(shop).label }}</a-tag>
            </div>
            <div class="sc-row">
              <span class="sc-row-lbl"><ShopOutlined /> 店铺状态</span>
              <a-tooltip :title="NOT_READY.mallEnabled">
                <a-tag color="default">待接入</a-tag>
              </a-tooltip>
            </div>
          </div>

          <!-- 底部：正在执行的任务 -->
          <div class="sc-tasks">
            <div class="sc-tasks-head">
              <SyncOutlined :spin="!!taskOf(shop)" /> 正在执行的任务
              <a-tooltip title="任务按店铺串行执行，且只作用在当前登录的店铺上，所以只显示在「当前店铺」那张卡片里">
                <InfoCircleOutlined class="sc-info" />
              </a-tooltip>
            </div>
            <div v-if="taskPollError" class="sc-pollerr">{{ taskPollError }}</div>
            <template v-if="taskOf(shop)">
              <div class="sc-task">
                <div class="sc-task-name">{{ taskOf(shop).taskLabel || taskOf(shop).taskType }}</div>
                <div class="sc-task-meta">
                  已处理 {{ taskOf(shop).done }} / {{ taskOf(shop).total }}
                  <span v-if="taskOf(shop).failed" class="sc-task-fail">· 失败 {{ taskOf(shop).failed }}</span>
                  <a-tag :color="taskOf(shop).dryRun ? 'blue' : 'red'" class="sc-mini">
                    {{ taskOf(shop).dryRun ? '演练' : '真执行' }}
                  </a-tag>
                </div>
                <a-progress
                  :percent="percentOf(taskOf(shop))"
                  :status="taskOf(shop).failed ? 'exception' : 'active'"
                  size="small"
                  :show-info="false"
                />
                <a class="sc-task-link" @click="goTasks">在任务列表查看</a>
              </div>
            </template>
            <div v-else class="sc-empty">
              <InboxOutlined class="sc-empty-icon" />
              <div>暂无执行任务</div>
            </div>
          </div>
        </a-card>
      </div>
      <a-empty
        v-else-if="!loading"
        :description="shops.length ? '没有匹配的店铺：清一下筛选条件' : '没有店铺：先在「账号管理」里绑定店铺，或先登录一次'"
      />
    </a-spin>

    <!-- ⑤ 分页（卡片在前端分页：店铺数量以账号绑定量级为准） -->
    <div v-if="filtered.length" class="pager">
      <span class="pager-total">共 {{ filtered.length }} 条</span>
      <a-pagination
        v-model:current="query.page"
        v-model:page-size="query.size"
        :total="filtered.length"
        :page-size-options="['10', '20', '50']"
        show-size-changer
        size="small"
      />
    </div>

    <!-- IP 隔离（对标竞品「IP隔离」弹窗）：按卡片这一家店铺作用 -->
    <ProxyIsolationModal
      v-model:open="proxyOpen"
      :mall-id="proxyMallId"
      :malls="proxyMalls"
      @changed="onProxyChanged"
    />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Modal, message } from 'ant-design-vue';
import {
  CopyOutlined, DownOutlined, InfoCircleOutlined, InboxOutlined, ReloadOutlined,
  ShopOutlined, SyncOutlined, ThunderboltOutlined, UserOutlined,
} from '@ant-design/icons-vue';
import ProxyIsolationModal from '@/components/ProxyIsolationModal.vue';
import { fetchTaskStatus, fetchComplianceOverview } from '@/api/temu';
import { unbindAccountMall } from '@/api/accounts';
import { verifyProxyExit } from '@/api/proxy';
import { accountView, loadShops, manageView } from '@/utils/shops';

const router = useRouter();

/** 竞品卡片上有、我们后端还没有的能力 —— 按钮照放，点了一律说清「待接入」，不做假实现 */
const NOT_READY = {
  autoRun: '待接入：后端还没有按店铺调度任务的自动运行器（任务仍由「功能中心」手动启动）',
  autoRunCfg: '待接入：默认自动运行配置没有存储与调度（不伪造一个存不下来的开关）',
  mallEnabled: '待接入：没有店铺级启用状态（现状是「账号管理」里的账号级是否启用）',
};
function notReady(what) {
  message.info(`${what}：待接入 —— 后端还没有这个能力，不做假实现`, 4);
}

const meta = reactive({ activeMallId: null });
const loading = ref(false);
const sessionError = ref('');
/** 合并后的全部店铺（会话店铺 ∪ 账号已绑定店铺） */
const shops = ref([]);
const accounts = ref([]);
const taskStatus = ref({});
const taskPollError = ref('');

const query = reactive({
  mallId: '', mallName: '', accountId: undefined, updatedRange: [],
  page: 1, size: 10,
});

const accountOptions = computed(() => accounts.value.map((a) => ({
  value: a.id,
  label: `${a.account}${a.note ? ` · ${a.note}` : ''}`,
})));

function avatarText(shop) {
  const n = shop.mallName || shop.mallId || 'T';
  return String(n).slice(0, 1).toUpperCase();
}

// ── 数据：4 个既有接口合成店铺卡片（合并口径在 src/utils/shops.js，与详情页共用一份）──
async function loadAll() {
  loading.value = true;
  try {
    const r = await loadShops();
    shops.value = r.shops;
    accounts.value = r.accounts;
    meta.activeMallId = r.activeMallId;
    sessionError.value = r.sessionError;
    if (r.accountsError) message.error('账号/店铺绑定读取失败：' + r.accountsError);
  } finally {
    loading.value = false;
  }
}

const filtered = computed(() => {
  const id = query.mallId.trim();
  const name = query.mallName.trim();
  const [from, to] = query.updatedRange ?? [];
  return shops.value.filter((s) => {
    if (id && !s.mallId.includes(id)) return false;
    if (name && !(s.mallName ?? '').includes(name)) return false;
    if (query.accountId != null && s.accountId !== query.accountId) return false;
    if (from || to) {
      const d = (s.boundAt ?? '').slice(0, 10); // 更新时间只有「绑定时间」这一个来源
      if (!d) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
    }
    return true;
  });
});

const paged = computed(() => {
  const start = (query.page - 1) * query.size;
  return filtered.value.slice(start, start + query.size);
});

// 筛选条件变了就回第一页（否则会停在一个不存在的页码上，看起来像「没有数据」）
watch(
  [() => query.mallId, () => query.mallName, () => query.accountId, () => query.updatedRange],
  () => { query.page = 1; },
);

function resetQuery() {
  Object.assign(query, { mallId: '', mallName: '', accountId: undefined, updatedRange: [], page: 1 });
}

// 行数/每页数变了要把页码夹回合法范围，否则会停在空页上（看起来像「一家店都没有」）
watch([() => filtered.value.length, () => query.size], (n) => {
  const total = typeof n === 'number' ? n : filtered.value.length;
  const maxPage = Math.max(1, Math.ceil(total / query.size));
  if (query.page > maxPage) query.page = maxPage;
});

// ── 出口实测：结论按店铺分开存（不做持久化 —— 「这一次探测的事实」不该被缓存成「曾经通过」）──
const exitResults = reactive({});  // mallId -> { ok, color, label, detail }
const exitLoading = reactive({});  // mallId -> boolean

/** verdict → 展示。四类结论必须能分开看出：「不一致」与「探测失败」不能混成一个红点。
 *  键统一加引号：让「六类结论都还在」可以被静态断言（gate: ui.allExitVerdictsDistinct）。 */
const EXIT_VIEW = {
  'match': { color: 'green', label: '✓ 实测一致' },
  'direct': { color: 'orange', label: '直连本机 IP' },
  'ip-mismatch': { color: 'red', label: '✗ 出口与配置不符' },
  'country-mismatch': { color: 'red', label: '✗ 国家不符' },
  'unverifiable': { color: 'orange', label: '? 无法验证' },
  'error': { color: 'red', label: '✗ 探测失败' },
};

async function doVerifyExit(shop) {
  const key = shop.mallId;
  exitLoading[key] = true;
  exitResults[key] = null;
  try {
    const r = await verifyProxyExit(String(key));
    const view = EXIT_VIEW[r.verdict] ?? { color: 'orange', label: r.verdict };
    const ipPart = r.exit?.ok
      ? `实测出口 ${r.exit.ip}${r.exit.country ? ` / ${r.exit.country}` : ''}`
      : '未取得出口 IP';
    exitResults[key] = {
      ok: !!r.ok,
      color: view.color,
      label: view.label,
      detail: `${ipPart}。${(r.reasons ?? []).join('；')}`,
    };
  } catch (e) {
    // 接口本身报错（含「推不出国家」那类业务错误）也要如实显示，不能静默
    exitResults[key] = { ok: false, color: 'red', label: '✗ 探测失败', detail: e?.message || '探测失败' };
  } finally {
    exitLoading[key] = false;
  }
}

// ── 卡片「更多」：全部是既有真实能力，按这一家店铺作用 ──────────
const proxyOpen = ref(false);
const proxyMallId = ref('');
const proxyMalls = ref([]);

function openProxy(shop) {
  proxyMallId.value = String(shop.mallId);
  proxyMalls.value = [{ tag: 'shop', ID: String(shop.mallId), mallName: shop.mallName || String(shop.mallId) }];
  proxyOpen.value = true;
}

async function onProxyChanged() {
  // 代理变了，上一次出口实测结论就过期了 —— 不能留着旧绿标签让人以为刚验过
  delete exitResults[proxyMallId.value];
  await loadAll();
}

function doUnbind(shop) {
  Modal.confirm({
    title: `把店铺 ${shop.mallName || shop.mallId} 从账号 ${shop.accountName || shop.accountId} 解绑？`,
    content: '只是断开「账号 ↔ 店铺」的绑定关系（不会动 Temu 上的任何东西，也不删代理记录）。',
    okType: 'danger',
    async onOk() {
      try {
        await unbindAccountMall(shop.accountId, shop.mallId);
        message.success('已解绑');
        await loadAll();
      } catch (e) {
        message.error(e.message);
      }
    },
  });
}

function onMore(key, shop) {
  if (key === 'proxy') openProxy(shop);
  else if (key === 'exit') doVerifyExit(shop);
  else if (key === 'unbind') doUnbind(shop);
}

function copyText(text) {
  navigator.clipboard.writeText(String(text))
    .then(() => message.success('已复制：' + text))
    .catch(() => message.warning('剪贴板不可用，请手动复制：' + text));
}

/** 「功能中心」= 店铺详情页（店铺信息 + 任务配置 tab；对齐竞品详情页，不再用抽屉） */
function openFeature(shop, taskId) {
  if (!shop) return;
  router.push({
    name: 'TemuMallDetail',
    params: { mallId: shop.mallId },
    query: taskId ? { task: taskId } : {},
  });
}

// ── 正在执行的任务：任务按店铺串行跑，且只作用在当前登录的店铺上 ──────
const runningTaskMallId = computed(() => (
  taskStatus.value.running && meta.activeMallId ? meta.activeMallId : null
));

/**
 * 任务状态里**没有 mallId**：任务跑在当前会话的店铺上。
 * 所以只把全局任务挂到 activeMallId 那一张卡，而不是每张卡都显示同一个任务。
 */
function taskOf(shop) {
  return shop.mallId === runningTaskMallId.value ? taskStatus.value : null;
}

function percentOf(st) {
  const total = Number(st?.total ?? 0);
  const done = Number(st?.done ?? 0);
  return total ? Math.round((done / total) * 100) : 0;
}

function goTasks() {
  router.push('/temu/tasks');
}

async function pollTask() {
  try {
    taskStatus.value = (await fetchTaskStatus())?.status ?? {};
    taskPollError.value = '';
  } catch (e) {
    // 轮询失败不能静默：卡片会显示「暂无执行任务」，那可能就是错的
    taskPollError.value = '任务状态读取失败：' + (e?.message ?? '未知原因');
  }
}

function onTaskStarted() {
  message.info('任务已启动：进度在卡片底部与「任务列表」页', 5);
  pollTask();
}

// ── 合规总览（只读聚合，登出时优雅降级为「—」）──────────
const overview = ref({ items: [] });
const overviewLoading = ref(false);
const showUnread = ref(false);
/** 总览项 → 任务 id（点数字直达对应任务的配置面板） */
const OVERVIEW_TASK = {
  livePhoto: 'orderCompliance', compliance: 'compliance', qualification: 'compliance', propAdjust: 'propertyConfirm',
};
const unreadMessages = computed(() => overview.value.items?.find((x) => x.key === 'unread')?.messages ?? []);

async function loadOverview() {
  overviewLoading.value = true;
  try {
    overview.value = await fetchComplianceOverview();
  } catch (e) {
    overview.value = { items: [], error: e.message };
  } finally {
    overviewLoading.value = false;
  }
}

function gotoOverview(key) {
  if (key === 'unread') { showUnread.value = !showUnread.value; return; }
  const taskId = OVERVIEW_TASK[key];
  const shop = shops.value.find((s) => s.active) ?? shops.value[0];
  if (!shop) { message.warning('还没有店铺，先把店铺绑到账号上'); return; }
  openFeature(shop, taskId);
}

let taskTimer = null;

onMounted(() => {
  loadAll();
  loadOverview();
  pollTask();
  taskTimer = setInterval(pollTask, 5000);
});

onUnmounted(() => {
  if (taskTimer) { clearInterval(taskTimer); taskTimer = null; }
});
</script>

<style scoped>
.block { margin-bottom: 16px; }
.filter-form :deep(.ant-form-item) { margin-bottom: 12px; }
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.toolbar-hint { color: #8c8c8c; font-size: 12px; }

/* 合规总览（与工具栏同一张卡，保持「筛选 + 工具 + 卡片」三段式）*/
.overview {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed #f0f0f0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ov-title { font-weight: 600; color: #262626; }
.ov-tag { cursor: pointer; padding: 3px 10px; }
.ov-err { font-size: 11px; color: #8c8c8c; }
.ov-msgs { width: 100%; border-top: 1px dashed #f0f0f0; padding-top: 8px; }
.ov-msg { font-size: 12px; color: #595959; line-height: 1.8; }

/* 店铺卡片网格（对齐竞品：一屏两列，窄屏自动堆叠）*/
.shop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
  gap: 16px;
}
.shop-card { border-radius: 10px; }
.shop-card.is-active { box-shadow: 0 0 0 1px #91caff inset; }

.sc-head { display: flex; gap: 10px; align-items: flex-start; }
.sc-avatar {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  background: linear-gradient(135deg, #6b5ce7, #a855f7);
  color: #fff;
  font-size: 20px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.sc-main { flex: 1; min-width: 0; }
.sc-name-row { display: flex; align-items: flex-start; gap: 8px; justify-content: space-between; }
.sc-name {
  font-size: 15px;
  font-weight: 600;
  color: #262626;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.sc-ops { display: flex; gap: 6px; align-items: center; flex: none; }
.sc-managed { font-size: 11px; line-height: 18px; margin-inline-end: 0; }
.sc-meta { font-size: 12px; color: #8c8c8c; margin-top: 3px; }
.sc-copy { cursor: pointer; margin-left: 4px; color: #8c8c8c; }
.sc-copy:hover { color: #1677ff; }
.sc-mini { font-size: 10px; line-height: 16px; margin-inline-end: 0; }
.sc-exit { margin-top: 4px; display: flex; gap: 6px; align-items: flex-start; }
.sc-exit-note { font-size: 11px; line-height: 1.5; color: #8c8c8c; }
.sc-exit-note.ok { color: #389e0d; }
.sc-exit-note.bad { color: #cf1322; }

.sc-body {
  margin-top: 12px;
  background: #fafafa;
  border-radius: 8px;
  padding: 8px 10px;
}
.sc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
}
.sc-row-lbl { font-size: 13px; color: #595959; display: flex; align-items: center; gap: 6px; }
.sc-row-sub { font-size: 12px; color: #8c8c8c; }

.sc-tasks { margin-top: 12px; }
.sc-tasks-head {
  font-size: 13px;
  font-weight: 600;
  color: #262626;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.sc-info { color: #bfbfbf; font-size: 12px; }
.sc-pollerr { font-size: 12px; color: #fa8c16; margin-bottom: 6px; }
.sc-task { border: 1px solid #f0f0f0; border-radius: 8px; padding: 10px; }
.sc-task-name { font-size: 13px; font-weight: 600; color: #262626; }
.sc-task-meta {
  font-size: 12px;
  color: #8c8c8c;
  margin: 4px 0 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.sc-task-fail { color: #cf1322; }
.sc-task-link { font-size: 12px; }
.sc-empty { text-align: center; color: #bfbfbf; padding: 14px 0 6px; font-size: 12px; }
.sc-empty-icon { font-size: 26px; display: block; margin-bottom: 6px; }

.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 16px;
}
.pager-total { font-size: 12px; color: #8c8c8c; }

</style>
