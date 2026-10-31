<template>
  <div class="crud-page">
    <!-- 店铺头部（对齐竞品：店铺名 / 店铺ID / 关联账号 / 账号状态） -->
    <a-card :bordered="false" class="shop-head">
      <div class="shop-head-main">
        <div class="shop-logo">{{ shopInitial }}</div>
        <div style="min-width: 0">
          <div class="shop-name">{{ shop.mallName || '未登录' }}</div>
          <div class="shop-meta">
            <span>店铺ID: {{ shop.mallId ?? '-' }}</span>
            <span class="sep">|</span>
            <span>关联账号: {{ shop.accountId ?? '-' }}</span>
            <a-tag :color="loggedIn ? 'green' : 'red'" style="margin-left: 8px">
              {{ loggedIn ? '账号在线' : '账号离线' }}
            </a-tag>
            <a-spin v-if="shopLoading" size="small" style="margin-left: 8px" />
          </div>
          <div v-if="sessionError" class="shop-err">{{ sessionError }}</div>
        </div>
      </div>
    </a-card>

    <!-- 合规总览（数据源已实测：实拍图 667 / 未读 46 与后台一致；点数字直达对应任务 tab） -->
    <a-card :bordered="false" class="overview-card" size="small">
      <a-space wrap align="center">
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
        <a-tooltip v-if="unreadMessages.length" title="点标签看未读通知">
          <a-badge :count="unreadMessages.length" :offset="[-2, 0]" />
        </a-tooltip>
      </a-space>
      <div v-if="showUnread && unreadMessages.length" class="ov-msgs">
        <div v-for="m in unreadMessages.slice(0, 5)" :key="m.id" class="ov-msg">
          <b>{{ m.title }}</b> — {{ m.content }}
        </div>
      </div>
    </a-card>

    <!-- 任务 tab 区（对齐竞品：每个 tab 一张「配置」卡片 + 保存配置 / 保存配置并立即执行） -->
    <a-card :bordered="false" class="task-tabs-card">
      <a-tabs v-model:activeKey="activeTaskTab">
        <a-tab-pane v-for="t in taskTypes" :key="t.id">
          <template #tab>
            <span>
              {{ t.label }}
              <a-tag v-if="t.interfaceStatus !== 'ready'" color="default" style="margin-left: 4px">未接入</a-tag>
            </span>
          </template>
          <TaskConfigPanel :task="t" :mall-id="shop.mallId" @started="onTaskStarted" />
        </a-tab-pane>
      </a-tabs>
    </a-card>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import TaskConfigPanel from '@/components/TaskConfigPanel.vue';
import { fetchSession, fetchTaskTypes, fetchComplianceOverview } from '@/api/temu';

// ── 店铺头部 + 任务 tab 区（对齐竞品）──────────────
const shop = reactive({ mallName: '', mallId: null, mallStatus: null, accountId: null });
const shopLoading = ref(false);
const sessionError = ref('');
const loggedIn = computed(() => !!shop.accountId);
const shopInitial = computed(() => (shop.mallName || 'T').slice(0, 1).toUpperCase());
const taskTypes = ref([]);
const activeTaskTab = ref('');

// ── 合规总览（只读聚合，登出时优雅降级为「—」）──────────
const overview = ref({ items: [] });
const overviewLoading = ref(false);
const showUnread = ref(false);
/** 总览项 → 任务 tab id（点数字直达对应任务） */
const OVERVIEW_TASK = { livePhoto: 'orderCompliance', compliance: 'compliance', qualification: 'compliance', propAdjust: 'propertyConfirm' };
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
  const t = OVERVIEW_TASK[key];
  if (t) activeTaskTab.value = t;
}

async function loadShop() {
  shopLoading.value = true;
  sessionError.value = '';
  try {
    const s = await fetchSession();
    if (s && !s.error) {
      shop.accountId = s.accountId ?? null;
      const m = (s.malls ?? [])[0];
      if (m) { shop.mallName = m.mallName ?? ''; shop.mallId = m.mallId ?? null; shop.mallStatus = m.mallStatus ?? null; }
    } else {
      sessionError.value = String(s?.error ?? '会话不可用');
    }
  } catch (e) {
    sessionError.value = String(e.message ?? e);
  } finally {
    shopLoading.value = false;
  }
}

async function loadTaskTypes() {
  try {
    const r = await fetchTaskTypes();
    taskTypes.value = r.items ?? [];
    if (!activeTaskTab.value) {
      activeTaskTab.value = (taskTypes.value.find((t) => t.interfaceStatus === 'ready') ?? taskTypes.value[0])?.id ?? '';
    }
  } catch (e) {
    message.error('加载任务类型失败：' + e.message);
  }
}

function onTaskStarted() {
  message.info('任务已启动，进度与明细可在「任务列表」页查看', 5);
}

onMounted(() => {
  // 店铺头部 + 任务 tab 区（对齐竞品）——并行加载，登出时头部优雅降级
  loadShop();
  loadTaskTypes();
  loadOverview();
});
</script>

<style scoped>
/* 店铺头部（对齐竞品）*/
.shop-head { margin-bottom: 16px; }
.shop-head-main { display: flex; align-items: center; gap: 12px; }
.shop-logo {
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
.shop-name { font-size: 17px; font-weight: 600; color: #262626; }
.shop-meta { font-size: 12px; color: #8c8c8c; margin-top: 2px; }
.shop-meta .sep { margin: 0 6px; color: #d9d9d9; }
.shop-err { font-size: 12px; color: #fa8c16; margin-top: 4px; }
.task-tabs-card { margin-bottom: 16px; }
.overview-card { margin-bottom: 16px; }
.ov-title { font-weight: 600; color: #262626; }
.ov-tag { cursor: pointer; padding: 3px 10px; }
.ov-err { font-size: 11px; color: #8c8c8c; }
.ov-msgs { margin-top: 8px; border-top: 1px dashed #f0f0f0; padding-top: 8px; }
.ov-msg { font-size: 12px; color: #595959; line-height: 1.8; }
.task-tabs-card :deep(.ant-tabs-nav) { margin-bottom: 12px; }
</style>
