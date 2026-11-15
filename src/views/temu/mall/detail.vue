<template>
  <div class="crud-page">
    <a-alert
      v-if="sessionError"
      class="block"
      type="warning"
      show-icon
      message="当前没有可用登录态"
      :description="`${sessionError}。店铺信息来自「账号管理」的绑定关系；任务执行需要先登录。`"
    />

    <!-- 店铺头部（对齐竞品详情页：托管类型图标 / 店名 / 店铺ID / 关联账号 / 账号状态） -->
    <a-card v-if="shop" :bordered="false" class="block">
      <div class="md-head">
        <div class="md-avatar">{{ initial }}</div>
        <div class="md-main">
          <div class="md-name">
            {{ shop.mallName || '未命名店铺' }}
            <a-tag v-if="managed" :color="managed.color" class="md-tag">{{ managed.label }}</a-tag>
            <a-tag v-if="shop.active" color="blue" class="md-tag">当前店铺</a-tag>
          </div>
          <div class="md-meta">
            店铺ID：{{ shop.mallId }}
            <a-tooltip title="复制店铺ID">
              <CopyOutlined class="md-copy" @click="copyText(shop.mallId)" />
            </a-tooltip>
            <span class="sep">|</span>
            <UserOutlined /> 关联账号：{{ shop.accountName || '-' }}
            <a-tag :color="acc.color" class="md-tag">{{ acc.label }}</a-tag>
          </div>
        </div>
        <div class="md-ops">
          <a-button :loading="loading" @click="load">刷新</a-button>
          <a-button @click="goBack"><ArrowLeftOutlined /> 返回列表</a-button>
        </div>
      </div>
    </a-card>

    <a-card v-else-if="!loading" :bordered="false" class="block">
      <a-empty :description="`没找到店铺 ${mallId}：它可能已经被解绑，或账号里没有这条绑定`" />
      <div style="text-align: center">
        <a-button type="primary" @click="goBack">返回店铺列表</a-button>
      </div>
    </a-card>

    <!-- 店铺信息 + 任务 tab（对齐竞品：第一个 tab 是店铺信息，其余是各任务配置） -->
    <a-card v-if="shop" :bordered="false" class="tabs-card">
      <a-tabs v-model:activeKey="activeTab">
        <a-tab-pane key="info" tab="店铺信息">
          <div class="md-sub">基本信息</div>
          <a-descriptions bordered :column="2" size="middle" class="md-desc">
            <a-descriptions-item label="店铺名称">{{ shop.mallName || '-' }}</a-descriptions-item>
            <a-descriptions-item label="店铺ID">{{ shop.mallId }}</a-descriptions-item>
            <a-descriptions-item label="关联账号">{{ shop.accountName || '-' }}</a-descriptions-item>
            <a-descriptions-item label="账号状态">
              <a-tag :color="acc.color">{{ acc.label }}</a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="绑定时间">{{ fmt(shop.boundAt) }}</a-descriptions-item>
            <a-descriptions-item label="账号最近更新">{{ fmt(shop.accountUpdatedAt) }}</a-descriptions-item>
            <a-descriptions-item label="代理IP" :span="2">
              {{ shop.ip ? `已配置：${shop.ip}` : '未配置代理（直连本机 IP）' }}
              <a-tag v-if="shop.ipStatus && shop.ipStatus !== 'normal'" color="orange" class="md-tag">
                {{ shop.ipStatus === 'expired' ? '已过期' : '已停用' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="会话可见性" :span="2">
              <a-tag :color="sessionView.color">{{ sessionView.label }}</a-tag>
            </a-descriptions-item>
          </a-descriptions>
          <div class="md-hint">
            「配置了代理」≠「真的在走代理」：实测结论请回列表页该卡片的「更多 → 验证出口」。
            店铺改名与店铺级启用状态后端还没有（不做假实现）。
          </div>
        </a-tab-pane>

        <a-tab-pane v-for="t in taskTypes" :key="t.id">
          <template #tab>
            <span>
              {{ t.label }}
              <a-tag v-if="t.interfaceStatus !== 'ready'" color="default" style="margin-left: 4px">未接入</a-tag>
            </span>
          </template>
          <!-- 执行归属必须说清：后端启动任务用的是「当前登录店铺」，不是这个 URL 里的店铺 -->
          <a-alert
            v-if="!shop.active"
            type="warning"
            show-icon
            class="md-warn"
            message="这家店不是当前登录的店铺"
            :description="`任务配置会保存到店铺 ${shop.mallId}，但演练/真执行都作用在当前登录店铺（${meta.activeMallId || '未知'}）—— 期 1 后端只服务一个店铺。要在这家店上跑，先去「账号管理」用它的账号登录（不是当前会话账号会被 409 拒绝）。`"
          />
          <!-- 只挂载当前 tab：20 个面板同时挂载会各自拉配置 -->
          <TaskConfigPanel
            v-if="activeTab === t.id"
            :task="t"
            :mall-id="shop.mallId"
            @started="onTaskStarted"
          />
        </a-tab-pane>
      </a-tabs>
    </a-card>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import dayjs from 'dayjs';
import { message } from 'ant-design-vue';
import { ArrowLeftOutlined, CopyOutlined, UserOutlined } from '@ant-design/icons-vue';
import TaskConfigPanel from '@/components/TaskConfigPanel.vue';
import { fetchTaskTypes } from '@/api/temu';
import { accountView, loadShops, manageView } from '@/utils/shops';

const route = useRoute();
const router = useRouter();

/** 路由参数就是店铺 ID（卡片的「功能中心」跳过来的） */
const mallId = computed(() => String(route.params.mallId ?? ''));

const loading = ref(false);
const shops = ref([]);
const meta = ref({ activeMallId: null });
const sessionError = ref('');
const taskTypes = ref([]);
const activeTab = ref('info');

const shop = computed(() => shops.value.find((s) => s.mallId === mallId.value) ?? null);
const managed = computed(() => manageView(shop.value));
const acc = computed(() => accountView(shop.value));
/** 会话可见性：「登录态拿不到」与「登录了但看不到这家店」不是一回事，不能都写成一个灰标签 */
const sessionView = computed(() => {
  if (shop.value?.inSession) return { color: 'green', label: '当前登录账号能看到这家店' };
  if (sessionError.value) return { color: 'default', label: '登录态不可用（未登录或登录过期），无法判断' };
  return { color: 'orange', label: '登录了，但这个账号看不到这家店' };
});

const initial = computed(() => String(shop.value?.mallName || shop.value?.mallId || 'T').slice(0, 1).toUpperCase());

function fmt(v) {
  if (!v) return '-';
  const d = dayjs(v);
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : String(v);
}

async function load() {
  loading.value = true;
  try {
    const r = await loadShops();
    shops.value = r.shops;
    meta.value = { activeMallId: r.activeMallId };
    sessionError.value = r.sessionError;
    if (r.accountsError) message.error('账号/店铺绑定读取失败：' + r.accountsError);
  } finally {
    loading.value = false;
  }
}

async function loadTaskTypes() {
  try {
    taskTypes.value = (await fetchTaskTypes())?.items ?? [];
  } catch (e) {
    message.error('加载任务类型失败：' + e.message);
  }
}

function goBack() {
  router.push({ name: 'TemuMall' });
}

function copyText(text) {
  navigator.clipboard.writeText(String(text))
    .then(() => message.success('已复制：' + text))
    .catch(() => message.warning('剪贴板不可用，请手动复制：' + text));
}

function onTaskStarted() {
  message.info('任务已启动：进度与逐条结果在「任务列表」页', 5);
}

/** tab 写回 URL（?task=xxx）：刷新/分享链接后还停在同一个任务上 */
watch(activeTab, (key) => {
  const q = key && key !== 'info' ? { task: key } : {};
  if (String(route.query.task ?? '') !== String(q.task ?? '')) {
    router.replace({ query: { ...route.query, ...q } });
  }
});

onMounted(async () => {
  const wanted = String(route.query.task ?? '');
  if (wanted) activeTab.value = wanted; // 由列表页的合规总览跳进来时直达对应任务
  await Promise.all([load(), loadTaskTypes()]);
});
</script>

<style scoped>
.block { margin-bottom: 16px; }
.md-head { display: flex; align-items: center; gap: 12px; }
.md-avatar {
  width: 52px;
  height: 52px;
  border-radius: 12px;
  background: linear-gradient(135deg, #6b5ce7, #a855f7);
  color: #fff;
  font-size: 22px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.md-main { flex: 1; min-width: 0; }
.md-name {
  font-size: 18px;
  font-weight: 600;
  color: #262626;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.md-tag { font-size: 11px; line-height: 18px; margin-inline-end: 0; }
.md-meta { font-size: 12px; color: #8c8c8c; margin-top: 4px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.md-meta .sep { color: #d9d9d9; }
.md-copy { cursor: pointer; }
.md-copy:hover { color: #1677ff; }
.md-ops { display: flex; gap: 8px; flex: none; }

.tabs-card { margin-bottom: 16px; }
.md-sub { font-size: 15px; font-weight: 600; color: #262626; margin: 4px 0 12px; }
.md-desc { max-width: 1100px; }
.md-hint { font-size: 12px; color: #8c8c8c; margin-top: 10px; line-height: 1.7; }
.md-warn { margin-bottom: 12px; }
</style>
