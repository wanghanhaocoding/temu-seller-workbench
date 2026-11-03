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
        <!-- 操作区（对齐竞品店铺页操作列：登录 / 绑定店铺 / IP管理 / 修改 / 删除） -->
        <div class="shop-head-ops">
          <a-space wrap>
            <a-button size="small" type="primary" :loading="proxyLoading" @click="openProxy">
              IP管理
            </a-button>
            <a-button size="small" :loading="exitLoading" @click="doVerifyExit">验证出口</a-button>
            <!-- 只说明「配置」，不暗示「已生效」：真的走没走代理由「验证出口」的实测结论回答。
                 从前这里是一张绿色「IP: host:port」，在浏览器其实直连时也会变绿 —— UI 在替一个
                 从未被验证的事实背书。 -->
            <a-tag v-if="proxySummary.enabled" color="blue" class="ip-tag">
              已配置：{{ proxySummary.upstream || '已启用' }}
            </a-tag>
            <a-tag v-else color="orange" class="ip-tag">未配置代理（直连本机 IP）</a-tag>
            <a-tag v-if="exitResult" :color="exitResult.color" class="ip-tag">{{ exitResult.label }}</a-tag>
          </a-space>
          <div v-if="exitResult" class="exit-note" :class="exitResult.ok ? 'ok' : 'bad'">
            {{ exitResult.detail }}
          </div>
        </div>
      </div>
    </a-card>

    <!-- IP 隔离（对标竞品「IP隔离」弹窗）：双 tab = 自带代理 / 比特IP -->
    <ProxyIsolationModal
      v-model:open="proxyOpen"
      :mall-id="shop.mallId ? String(shop.mallId) : ''"
      :malls="shop.mallId ? [{ tag: 'shop', ID: String(shop.mallId), mallName: shop.mallName }] : []"
      @changed="loadProxySummary"
    />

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
import ProxyIsolationModal from '@/components/ProxyIsolationModal.vue';
import { fetchSession, fetchTaskTypes, fetchComplianceOverview } from '@/api/temu';
import { listProxies, verifyProxyExit } from '@/api/proxy';

// ── 店铺头部 + 任务 tab 区（对齐竞品）──────────────
const shop = reactive({ mallName: '', mallId: null, mallStatus: null, accountId: null });
const shopLoading = ref(false);
const sessionError = ref('');
const loggedIn = computed(() => !!shop.accountId);
const shopInitial = computed(() => (shop.mallName || 'T').slice(0, 1).toUpperCase());
const taskTypes = ref([]);
const activeTaskTab = ref('');

// ── IP 隔离：当前店铺的代理摘要（让「有没有走代理」在页面上可见）──────
const proxyOpen = ref(false);
const proxyLoading = ref(false);
const proxySummary = reactive({ enabled: false, upstream: '' });

function openProxy() {
  proxyOpen.value = true;
}

// ── 出口实测（不做持久化：这是「这一次探测的事实」，不该被缓存成「曾经通过」）──
const exitLoading = ref(false);
const exitResult = ref(null);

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

async function doVerifyExit() {
  if (!shop.mallId) { message.warning('还没有店铺信息，先登录 / 绑定店铺'); return; }
  exitLoading.value = true;
  exitResult.value = null;
  try {
    const r = await verifyProxyExit(String(shop.mallId));
    const view = EXIT_VIEW[r.verdict] ?? { color: 'orange', label: r.verdict };
    const ipPart = r.exit?.ok
      ? `实测出口 ${r.exit.ip}${r.exit.country ? ' / ' + r.exit.country : ''}`
      : '未取得出口 IP';
    exitResult.value = {
      ok: !!r.ok,
      color: view.color,
      label: view.label,
      detail: `${ipPart}。${(r.reasons ?? []).join('；')}`,
    };
  } catch (e) {
    // 接口本身报错（含国家推不出来那类业务错误）也要如实显示，不能静默
    exitResult.value = { ok: false, color: 'red', label: '✗ 探测失败', detail: e?.message || '探测失败' };
  } finally {
    exitLoading.value = false;
  }
}

async function loadProxySummary() {
  // 配置变了，上一次实测结论就过期了 —— 不能留着旧的绿标签让人误以为刚验过
  exitResult.value = null;
  if (!shop.mallId) { proxySummary.enabled = false; proxySummary.upstream = ''; return; }
  proxyLoading.value = true;
  try {
    const r = await listProxies({ mallId: String(shop.mallId), status: 'normal', page: 1, size: 1 });
    const hit = r.records?.[0];
    proxySummary.enabled = !!hit;
    proxySummary.upstream = hit ? `${hit.protocol}://${hit.host}:${hit.port}` : '';
  } catch {
    // 摘要失败不影响页面其它部分（代理本就不是必需项）
    proxySummary.enabled = false;
    proxySummary.upstream = '';
  } finally {
    proxyLoading.value = false;
  }
}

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
      await loadProxySummary();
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
.shop-head-ops { margin-left: auto; text-align: right; }
.ip-tag { font-size: 11px; }
.exit-note { font-size: 11px; margin-top: 6px; max-width: 460px; margin-left: auto; }
.exit-note.ok { color: #389e0d; }
.exit-note.bad { color: #cf1322; }
.task-tabs-card { margin-bottom: 16px; }
.overview-card { margin-bottom: 16px; }
.ov-title { font-weight: 600; color: #262626; }
.ov-tag { cursor: pointer; padding: 3px 10px; }
.ov-err { font-size: 11px; color: #8c8c8c; }
.ov-msgs { margin-top: 8px; border-top: 1px dashed #f0f0f0; padding-top: 8px; }
.ov-msg { font-size: 12px; color: #595959; line-height: 1.8; }
.task-tabs-card :deep(.ant-tabs-nav) { margin-bottom: 12px; }
</style>
