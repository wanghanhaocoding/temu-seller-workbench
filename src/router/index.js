import { createRouter, createWebHistory } from 'vue-router';

const routes = [
  { path: '/', redirect: '/collect' },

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
});

export default router;
