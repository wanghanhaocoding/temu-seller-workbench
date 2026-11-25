import { createRouter, createWebHistory } from 'vue-router';

/**
 * 落地页：日常只用「自动抠图 / 套图」，采集箱只是偶尔看数据。
 * 所以根路径不再固定跳采集箱，而是回到**上次停留的 AI 页面**，
 * 第一次打开兜底到自动抠图。白名单限定，避免把采集箱/详情页也记成落地页。
 */
const LAST_PAGE_KEY = 'ui:lastPage';
const LANDING_PAGES = ['/pod/cutout', '/pod/pattern', '/pod/skc', '/pod/workbench'];
const DEFAULT_LANDING = '/pod/cutout';

function landingPath() {
  try {
    const last = localStorage.getItem(LAST_PAGE_KEY);
    if (last && LANDING_PAGES.includes(last)) return last;
  } catch { /* 隐私模式下读不到就用默认 */ }
  return DEFAULT_LANDING;
}

const routes = [
  { path: '/', redirect: () => landingPath() },

  {
    path: '/collect',
    name: 'Collect',
    component: () => import('@/views/collect/index.vue'),
    meta: { title: '采集商品' },
  },
  {
    path: '/collect/analytics',
    name: 'CollectAnalytics',
    component: () => import('@/views/collect/analytics.vue'),
    meta: { title: '选品分析' },
  },

  {
    path: '/price',
    name: 'PriceCompare',
    component: () => import('@/views/price/index.vue'),
    meta: { title: '核价管理' },
  },
  {
    path: '/temu/tasks',
    name: 'TemuTasks',
    component: () => import('@/views/temu/tasks.vue'),
    meta: { title: '任务列表' },
  },
  {
    path: '/temu/distribution',
    name: 'TemuDistribution',
    component: () => import('@/views/temu/distribution.vue'),
    meta: { title: '分布看板' },
  },
  {
    path: '/temu/mall',
    name: 'TemuMall',
    component: () => import('@/views/temu/mall/index.vue'),
    meta: { title: '店铺管理' },
  },
  {
    // 店铺详情（卡片的「功能中心」跳进来）：店铺信息 + 各任务配置 tab
    path: '/temu/mall/:mallId',
    name: 'TemuMallDetail',
    component: () => import('@/views/temu/mall/detail.vue'),
    meta: { title: '店铺管理' },
  },
  {
    path: '/temu/accounts',
    name: 'TemuAccounts',
    component: () => import('@/views/temu/accounts.vue'),
    meta: { title: '账号管理' },
  },
  {
    path: '/temu/products',
    name: 'TemuProducts',
    component: () => import('@/views/temu/products.vue'),
    meta: { title: '商品列表' },
  },

  {
    path: '/pod/workbench',
    name: 'PodWorkbench',
    component: () => import('@/views/pod/workbench.vue'),
    meta: { title: '出图工作台' },
  },
  {
    path: '/pod/sensenova',
    name: 'SensenovaImage',
    component: () => import('@/views/pod/sensenova.vue'),
    meta: { title: '日日新生图' },
  },
  {
    path: '/pod/skc',
    name: 'SkcLedger',
    component: () => import('@/views/pod/skc.vue'),
    meta: { title: 'SKC 台账' },
  },
  {
    path: '/pod/pattern',
    name: 'PodPattern',
    component: () => import('@/views/pod/pattern.vue'),
    meta: { title: '套图' },
  },
  {
    path: '/pod/cutout',
    name: 'PodCutout',
    component: () => import('@/views/pod/cutout.vue'),
    meta: { title: '自动抠图' },
  },

  { path: '/:pathMatch(.*)*', redirect: '/collect' },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.afterEach((to) => {
  if (to.meta?.title) document.title = `${to.meta.title} - Temu 卖家工作台`;
  // 只记 AI 三个页面：下次启动直接回到上次干活的地方
  if (LANDING_PAGES.includes(to.path)) {
    try { localStorage.setItem(LAST_PAGE_KEY, to.path); } catch { /* 忽略 */ }
  }
});

export default router;
