<template>
  <div class="fly-admin">
    <a-layout class="fly-admin-layout">
      <!-- 顶部 -->
      <a-layout-header class="app-header">
        <div class="app-logo">
          <span class="logo-text">Temu Seller Workbench</span>
        </div>

        <div class="app-header-nav">
          <a-menu
            v-model:selectedKeys="topSelected"
            mode="horizontal"
            :items="topMenuItems"
            class="app-top-menu"
            @click="onTopClick"
          />
        </div>

        <div class="app-header-tool">
          <div
            class="tool-item"
            :title="loggedIn ? '已登录（点击重新检查）' : '未登录（点击重新检查）'"
            @click="loadSession"
          >
            <span class="status-dot" :class="loggedIn ? 'on' : 'off'"></span>
            <ShopOutlined />
            <span class="tool-label">{{ shopLabel }}</span>
          </div>
          <a-button
            size="small"
            type="primary"
            ghost
            :loading="login.running"
            @click="handleLogin"
          >
            {{ login.running ? '登录中…' : '登录 Temu' }}
          </a-button>
          <a-button size="small" :loading="openingShop" @click="handleOpenShop">
            打开店铺
          </a-button>
          <!-- 竞品的「代理中心」是**分销返佣**页（邀请码 / 10% 分成 / 提现），
               本工具是自用单店工具、无支付与分账体系，**不做**该功能，故这里不带跳转。
               IP 隔离的入口在「店铺管理」页的 IP管理（见 src/views/temu/mall/index.vue）。 -->
          <div class="tool-item tool-item-muted" title="竞品的代理中心是分销返佣页，本工具不提供">
            <TeamOutlined />
            <span class="tool-label">代理中心</span>
          </div>
          <div class="tool-item">
            <a-avatar :size="28" style="background: #c9cdd4">
              <template #icon><UserOutlined /></template>
            </a-avatar>
            <span class="tool-label">{{ userName }}</span>
          </div>
        </div>
      </a-layout-header>

      <a-layout class="app-main">
        <!-- 侧边 -->
        <a-layout-sider :width="200" class="app-sider" theme="light">
          <a-menu
            v-model:selectedKeys="sideSelected"
            mode="inline"
            :items="sideMenuItems"
            class="app-side-menu"
            @click="onSideClick"
          />
        </a-layout-sider>

        <a-layout-content class="app-body">
          <div class="app-content-view">
            <router-view />
          </div>
        </a-layout-content>
      </a-layout>
    </a-layout>

    <!-- 登录进度：右下角浮窗，不遮罩、不阻断，登录期间照样能操作页面 -->
    <div v-if="loginOpen" class="login-float">
      <div class="lf-head">
        <span class="lf-title">
          <a-spin v-if="login.running" size="small" />
          {{ loginTitle }}
        </span>
        <a-space size="small">
          <a @click="loginExpanded = !loginExpanded">{{ loginExpanded ? '收起' : '详情' }}</a>
          <a @click="loginOpen = false">关闭</a>
        </a-space>
      </div>
      <div class="lf-summary">{{ lastLogLine }}</div>
      <pre v-if="loginExpanded" class="login-log">{{ login.log.join('\n') || '启动中…' }}</pre>
      <div v-if="login.exitCode === 2" class="login-tip">
        请在刚弹出的浏览器窗口里完成短信/滑块验证，然后重新点「登录 Temu」。
      </div>
      <div v-if="login.exitCode && login.exitCode !== 0" class="lf-actions">
        <a-space>
          <a-button size="small" type="primary" @click="handleLogin">重试登录</a-button>
          <a-button size="small" @click="loginOpen = false">关闭</a-button>
        </a-space>
      </div>
    </div>

  </div>
</template>

<script setup>
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { message } from 'ant-design-vue';
import { useRouter, useRoute } from 'vue-router';
import {
  fetchSession,
  fetchLoginStatus,
  openShop,
  refreshSession,
  startLogin,
} from '@/api/temu';
import {
  ShopOutlined,
  ProfileOutlined,
  WarningOutlined,
  UnorderedListOutlined,
  TeamOutlined,
  UserOutlined,
  MoneyCollectOutlined,
  PieChartOutlined,
  PictureOutlined,
  AppstoreOutlined,
  ExperimentOutlined,
} from '@ant-design/icons-vue';

const userName = 'wanghanhao';

const router = useRouter();
const route = useRoute();

const topSelected = ref(['collect']);
const sideSelected = ref(['mall']);

const topMenuItems = [
  { key: 'dashboard', label: '控制台', disabled: true },
  { key: 'temu', label: 'Temu' },
  { key: 'aiDraw', label: 'AI设计' },
  { key: 'collect', label: '采集商品' },
  { key: 'system', label: '系统', disabled: true },
];

/** 顶栏切换 */
function onTopClick({ key }) {
  if (key === 'temu') router.push('/temu/mall');
  else if (key === 'collect') router.push('/collect');
  else if (key === 'aiDraw') router.push('/pod/workbench');
}

/** 侧栏切换 */
function onSideClick({ key }) {
  if (key === 'account') router.push('/temu/accounts');
  else if (key === 'price') router.push('/price');
  else if (key === 'mall') router.push('/temu/mall');
  else if (key === 'products') router.push('/temu/products');
  else if (key === 'dist') router.push('/temu/distribution');
  else if (key === 'tasks') router.push('/temu/tasks');
  else if (key === 'pod') router.push('/pod/workbench');
  else if (key === 'sensenova') router.push('/pod/sensenova');
}

/** 路由变化时同步顶栏选中态 */
watch(
  () => route.path,
  (p) => {
    if (p.startsWith('/collect')) topSelected.value = ['collect'];
    else if (p.startsWith('/pod')) topSelected.value = ['aiDraw'];
    else if (p.startsWith('/temu') || p.startsWith('/price')) topSelected.value = ['temu'];

    if (p.startsWith('/pod/sensenova')) sideSelected.value = ['sensenova'];
    else if (p.startsWith('/pod')) sideSelected.value = ['pod'];
    else if (p.startsWith('/price')) sideSelected.value = ['price'];
    else if (p.startsWith('/temu/accounts')) sideSelected.value = ['account'];
    else if (p.startsWith('/temu/tasks')) sideSelected.value = ['tasks'];
    else if (p.startsWith('/temu/distribution')) sideSelected.value = ['dist'];
    else if (p.startsWith('/temu/products')) sideSelected.value = ['products'];
    else if (p.startsWith('/temu')) sideSelected.value = ['mall'];
  },
  { immediate: true },
);

const sideMenuItems = computed(() => {
  // AI设计是自己一块：它不碰 Temu 平台（不依赖登录态），侧栏就不该混进店铺/商品那几项
  if (topSelected.value.includes('aiDraw')) {
    return [
      { key: 'pod', icon: () => h(PictureOutlined), label: '出图工作台' },
      { key: 'sensenova', icon: () => h(ExperimentOutlined), label: '日日新生图' },
    ];
  }
  // disabled + title 的项是「还没开发」的占位：点了不跳转，鼠标悬停会说明去向，
  // 避免像以前那样点了没反应的死链。
  return [
    { key: 'account', icon: () => h(UserOutlined), label: '账号管理' },
    { key: 'mall', icon: () => h(ShopOutlined), label: '店铺管理' },
    { key: 'products', icon: () => h(AppstoreOutlined), label: '商品列表' },
    { key: 'dist', icon: () => h(PieChartOutlined), label: '分布看板' },
    { key: 'price', icon: () => h(MoneyCollectOutlined), label: '核价管理' },
    { key: 'tasks', icon: () => h(UnorderedListOutlined), label: '任务列表' },
    { key: 'order', icon: () => h(ProfileOutlined), label: '订单处理', disabled: true, title: '还没开发（占位）' },
    { key: 'appeal', icon: () => h(WarningOutlined), label: '违规下架', disabled: true, title: '还没开发（占位）；违规待整改明细在「商品列表」页里' },
  ];
});

// ── 登录 / 打开店铺 ──────────────────────────────
const session = ref(null);
const loginOpen = ref(false);
const loginExpanded = ref(false);
let loginHideTimer = null;

/** 浮窗只显示最后一行日志，避免占地方 */
const lastLogLine = computed(() => {
  const logs = login.value.log ?? [];
  return logs.length ? logs[logs.length - 1] : '启动中…';
});
const openingShop = ref(false);
const login = ref({ running: false, exitCode: null, log: [] });
let loginTimer = null;

const shopLabel = computed(() => session.value?.malls?.[0]?.mallName ?? '未登录');

/** 红灯=未登录，绿灯=已登录 */
const loggedIn = computed(() => !!session.value?.accountId);

const loginTitle = computed(() => {
  if (login.value.running) return 'Temu 登录中…';
  if (login.value.exitCode === 0) return 'Temu 登录成功';
  if (login.value.exitCode === 2) return '需要人工完成验证';
  if (login.value.exitCode === null) return 'Temu 登录';
  return 'Temu 登录失败';
});

async function loadSession() {
  try {
    session.value = await fetchSession();
  } catch {
    session.value = null;
  }
}

async function handleLogin() {
  loginOpen.value = true;
  try {
    const r = await startLogin();
    if (!r.started) message.info(r.reason ?? '登录正在进行中');
  } catch (e) {
    message.error(e.message);
    return;
  }
  login.value = { running: true, exitCode: null, log: ['已启动登录窗口…'] };
  clearTimeout(loginTimer);
  pollLogin();
}

function pollLogin() {
  loginTimer = setTimeout(async () => {
    let st;
    try {
      st = await fetchLoginStatus();
    } catch (e) {
      login.value = { ...login.value, running: false, log: [...login.value.log, `读取进度失败: ${e.message}`] };
      return;
    }
    login.value = st;
    if (st.running) return pollLogin();

    if (st.exitCode === 0) {
      try {
        session.value = await refreshSession();
        message.success(`登录成功：${shopLabel.value}`);
        // 成功后过一会儿自动收起浮窗，不用手动点
        clearTimeout(loginHideTimer);
        loginHideTimer = setTimeout(() => { loginOpen.value = false; }, 6000);
      } catch (e) {
        message.error(`登录态刷新失败: ${e.message}`);
      }
    } else if (st.exitCode === 2) {
      message.warning('需要在浏览器窗口里完成验证，完成后重新点「登录 Temu」');
    } else {
      message.error('登录失败，请看窗口里的日志');
    }
  }, 1500);
}

async function handleOpenShop() {
  openingShop.value = true;
  try {
    const r = await openShop();
    if (r.loggedIn) message.success(`已打开店铺：${r.title || r.url}`);
    else message.warning('窗口打开了，但看起来没登录上，建议先点「登录 Temu」');
  } catch (e) {
    message.error(e.message);
  } finally {
    openingShop.value = false;
    // 顺手把红绿灯校准成实际状态
    await loadSession();
  }
}

onMounted(loadSession);
onBeforeUnmount(() => { clearTimeout(loginTimer); clearTimeout(loginHideTimer); });
</script>

<style scoped>
.fly-admin {
  height: 100%;
}

.fly-admin-layout {
  height: 100%;
}

.app-header {
  display: flex;
  align-items: center;
  height: 56px;
  padding: 0 16px;
  background: #fff;
  border-bottom: 1px solid #f0f0f0;
  line-height: 56px;
}

.app-logo {
  display: flex;
  align-items: center;
  min-width: 160px;
  font-size: 16px;
  font-weight: 600;
  color: #262626;
}

.app-header-nav {
  flex: 1;
  min-width: 0;
}

.app-top-menu {
  border-bottom: none !important;
  line-height: 56px;
}

.app-header-tool {
  display: flex;
  align-items: center;
  gap: 18px;
}

.tool-item {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #595959;
  cursor: pointer;
  font-size: 14px;
}

.tool-item:hover {
  color: #1890ff;
}

/* 不提供跳转的项（如竞品有、本工具明确不做的功能）：不误导用户去点 */
.tool-item-muted,
.tool-item-muted:hover {
  color: #bfbfbf;
  cursor: default;
}

.app-main {
  height: calc(100% - 56px);
}

.app-sider {
  background: #fff;
  border-right: 1px solid #f0f0f0;
  overflow: auto;
}

.app-side-menu {
  border-inline-end: none !important;
  padding-top: 8px;
}

.app-body {
  padding: 16px 20px;
  overflow: auto;
  background: #f5f7fa;
}

.app-content-view {
  min-height: 100%;
}

.login-float {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 1000;
  width: 380px;
  max-width: calc(100vw - 40px);
  padding: 12px 14px;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.16);
  font-size: 13px;
}

.lf-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}

.lf-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}

.lf-summary {
  max-height: 36px;
  overflow: hidden;
  font-size: 12px;
  color: #8c8c8c;
  word-break: break-all;
}

.login-float .login-log {
  max-height: 200px;
  margin-top: 8px;
}

.lf-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

.login-log {
  max-height: 320px;
  overflow: auto;
  padding: 12px;
  margin: 0;
  background: #1f1f1f;
  color: #d9d9d9;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}

.login-tip {
  margin-top: 12px;
  color: #d46b08;
  font-size: 13px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.status-dot.off {
  background: #ff4d4f;
  box-shadow: 0 0 0 2px rgba(255, 77, 79, 0.15);
}

.status-dot.on {
  background: #52c41a;
  box-shadow: 0 0 0 2px rgba(82, 196, 26, 0.15);
}
</style>
