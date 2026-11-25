<template>
  <div class="fly-admin">
    <a-layout class="fly-admin-layout">
      <!-- 顶部 -->
      <a-layout-header class="app-header">
        <div class="app-logo">
          <span class="logo-text">Temu 卖家工作台</span>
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
          <!-- 登录 / 打开店铺/状态灯已从顶栏移出：
               登录 → 账号管理页（src/components/TemuLogin.vue，自带右下角进度浮窗）；
               打开店铺 → UI 入口已按需求移除（后端 POST /api/open-shop 路由仍在，需要时按
               docs/FEATURES-OUR-TOOL.md 的 API 表恢复）。 -->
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

  </div>
</template>

<script setup>
import { computed, h, ref, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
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
  InboxOutlined,
  BarChartOutlined,
  ScissorOutlined,
  SwapOutlined,
  DatabaseOutlined,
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
  if (key === 'collectBox') router.push('/collect');
  else if (key === 'collectAnalytics') router.push('/collect/analytics');
  else if (key === 'account') router.push('/temu/accounts');
  else if (key === 'price') router.push('/price');
  else if (key === 'mall') router.push('/temu/mall');
  else if (key === 'products') router.push('/temu/products');
  else if (key === 'dist') router.push('/temu/distribution');
  else if (key === 'tasks') router.push('/temu/tasks');
  else if (key === 'pod') router.push('/pod/workbench');
  else if (key === 'sensenova') router.push('/pod/sensenova');
  else if (key === 'cutout') router.push('/pod/cutout');
  else if (key === 'pattern') router.push('/pod/pattern');
  else if (key === 'skc') router.push('/pod/skc');
}

/** 路由变化时同步顶栏选中态 */
watch(
  () => route.path,
  (p) => {
    if (p.startsWith('/collect')) topSelected.value = ['collect'];
    else if (p.startsWith('/pod')) topSelected.value = ['aiDraw'];
    else if (p.startsWith('/temu') || p.startsWith('/price')) topSelected.value = ['temu'];

    if (p.startsWith('/collect/analytics')) sideSelected.value = ['collectAnalytics'];
    else if (p.startsWith('/collect')) sideSelected.value = ['collectBox'];
    else if (p.startsWith('/pod/sensenova')) sideSelected.value = ['sensenova'];
    else if (p.startsWith('/pod/cutout')) sideSelected.value = ['cutout'];
    else if (p.startsWith('/pod/pattern')) sideSelected.value = ['pattern'];
    else if (p.startsWith('/pod/skc')) sideSelected.value = ['skc'];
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
  // 采集商品也是自己一块（本地采集库，不依赖 Temu 登录态）：侧栏给「采集箱 / 选品分析」。
  // 竞品这一页的左栏就是单项「采集箱」，此前这里没有分支，结果挂着 Temu 那组菜单。
  if (topSelected.value.includes('collect')) {
    return [
      { key: 'collectBox', icon: () => h(InboxOutlined), label: '采集箱' },
      { key: 'collectAnalytics', icon: () => h(BarChartOutlined), label: '选品分析' },
    ];
  }
  // AI设计是自己一块：它不碰 Temu 平台（不依赖登录态），侧栏就不该混进店铺/商品那几项
  if (topSelected.value.includes('aiDraw')) {
    return [
      { key: 'pod', icon: () => h(PictureOutlined), label: '出图工作台' },
      { key: 'sensenova', icon: () => h(ExperimentOutlined), label: '日日新生图' },
      { key: 'cutout', icon: () => h(ScissorOutlined), label: '自动抠图' },
      { key: 'pattern', icon: () => h(SwapOutlined), label: '套图' },
      { key: 'skc', icon: () => h(DatabaseOutlined), label: 'SKC 台账' },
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
// 登录 / 打开店铺已从顶栏移出：
//  · 登录  → 账号管理页（src/components/TemuLogin.vue，自带右下角进度浮窗）
//  · 打开店铺 → UI 入口已按需求移除（后端 POST /api/open-shop 路由仍在）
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

</style>
