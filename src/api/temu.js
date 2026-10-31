import http from './http';

/** 登录状态 + 店铺信息 */
export function fetchSession() {
  return http.get('/api/session');
}

/** 开始登录（后端会弹出浏览器窗口） */
export function startLogin() {
  return http.post('/api/login');
}

/** 登录进度 */
export function fetchLoginStatus() {
  return http.get('/api/login/status');
}

/** 强制刷新登录态（登录完成后调用） */
export function refreshSession() {
  return http.post('/api/session/refresh');
}

/** 打开已登录的 Temu 卖家后台窗口 */
export function openShop() {
  return http.post('/api/open-shop');
}

/** 商品分页（带上全部筛选参数，之前只转发 page/size 导致筛选失效） */
export function fetchProducts(params = {}) {
  const { page = 1, size = 20, ...rest } = params;
  return http.get('/api/products', { params: { page, size, ...rest } });
}

/** 商品详情 */
export function fetchProductDetail(productId) {
  return http.get(`/api/products/${productId}`);
}

/** 分布看板：价格带 / 类目 / 类目×价格带矩阵 */
export function fetchDistribution(params = {}) {
  return http.get('/api/products/distribution', { params });
}

/* ── 通用任务中心 ───────────────────────────── */

/** 任务类型清单（含 interfaceStatus，用于画 tab） */
export function fetchTaskTypes() {
  return http.get('/api/tasks');
}

/** 当前任务状态 */
export function fetchTaskStatus() {
  return http.get('/api/tasks/status');
}

/** 启动任意任务：startTask('offline', { productIds, options, dryRun, confirm, batchSize }) */
export function startTask(taskType, body = {}) {
  return http.post(`/api/tasks/${taskType}/start`, body);
}

/** 任务的只读候选待办（「载入待办」用，不发写请求） */
export function fetchTaskCandidates(taskType, params = {}) {
  return http.get(`/api/tasks/${taskType}/candidates`, { params });
}

/**
 * 目录校验（只读诊断）：按任务字段声明校验输入/输出目录，回 {ok,dir,imageCount,samples,error}。
 * body={field,dir,options}；目录不存在/不可读仍是 HTTP 200（ok:false），不抛错、不写盘。
 */
export function scanTaskInput(taskType, body) {
  return http.post(`/api/tasks/${taskType}/scan-input`, body);
}

/** 合规总览（实拍图/合规信息/资质/类目属性/未读消息，只读聚合） */
export function fetchComplianceOverview() {
  return http.get('/api/compliance-overview');
}

/** 某店铺的全部任务配置（对齐竞品每个 tab 的已保存配置） */
export function fetchTaskConfigs(mallId) {
  return http.get('/api/task-config', { params: { mallId } });
}

/** 某个任务的已保存配置 */
export function fetchTaskConfig(taskType, mallId) {
  return http.get(`/api/task-config/${taskType}`, { params: { mallId } });
}

/** 保存某个任务的配置（按店铺存） */
export function saveTaskConfig(taskType, body) {
  return http.post(`/api/task-config/${taskType}`, body);
}

/** 停止当前任务 */
export function stopTask() {
  return http.post('/api/tasks/stop');
}

/** 续跑任意任务 */
export function resumeTask(body) {
  return http.post('/api/tasks/resume', body);
}

/** 最近任务 */
export function fetchTaskJobs(params = {}) {
  return http.get('/api/tasks/jobs', { params });
}

/** 任务日志 / 失败清单 */
export function fetchTaskLog(params = {}) {
  return http.get('/api/tasks/log', { params });
}

/** 按 SPU / SKC / SKU / goodsId 精确查询（本地优先，未命中转实时接口） */
export function lookupProduct(q) {
  return http.get('/api/products/lookup', { params: { q } });
}

/** 批量下架（dryRun 默认 true = 演练，绝不真下架） */
export function startBatchOffline(body) {
  return http.post('/api/products/offline/batch', body);
}

/** 批量下架进度 */
export function fetchOfflineStatus() {
  return http.get('/api/products/offline/status');
}

/** 停止批量下架 */
export function stopBatchOffline() {
  return http.post('/api/products/offline/stop');
}

/** 最近的批量下架任务（用于续跑） */
export function fetchOfflineJobs(limit = 20) {
  return http.get('/api/products/offline/jobs', { params: { limit } });
}

/** 续跑批量下架（mode: failed 只重试失败项 / remaining 继续未完成项） */
export function resumeBatchOffline(body) {
  return http.post('/api/products/offline/resume', body);
}

/** 批量下架日志 / 失败清单 */
export function fetchOfflineLog(params = {}) {
  return http.get('/api/products/offline/log', { params });
}

/** 商品下架（按 SPU/productId；不传 skcIds 则下架该 SPU 下的全部 SKC） */
export function offlineProduct(productId, { skcIds, reason } = {}) {
  return http.post(`/api/products/${productId}/offline`, { skcIds, reason });
}

/** 类目模板 */
export function fetchCategoryTemplate(catId) {
  return http.get(`/api/categories/${catId}`);
}

/** 创建草稿 */
export function createDraft(catId) {
  return http.post('/api/drafts', { catId });
}

/** 资质列表 */
export function fetchCertificates() {
  return http.get('/api/certificates');
}

/** ── 采集商品库 ────────────────────────── */

/** 采集库列表 */
export function fetchCollectedGoods(params = {}) {
  return http.get('/api/collect', { params });
}

/** 采集库统计 */
export function fetchCollectStats() {
  return http.get('/api/collect/stats');
}

/** 发布状态（只读聚合 task_log：按 goodsId 回最新一次发布结果；params 支持 { taskType, limit }） */
export function fetchPublishStatus(params = {}) {
  return http.get('/api/collect/publish-status', { params });
}

/** 导入采集结果 */
export function importCollected(items) {
  return http.post('/api/collect/import', { items });
}

/** 导入扩展/剪贴板回传的原始页面数据（服务端 buildDetail 规范化后按详情门禁落库） */
export function importCollectedRaw(items) {
  return http.post('/api/collect/import-raw', { items });
}

/** 批量删除采集商品（只删本地库） */
export function deleteCollected(goodsIds) {
  return http.post('/api/collect/delete', { goodsIds });
}

/** 准备采集任务 */
export function prepareCollect(keywords) {
  return http.post('/api/collect/prepare', { keywords });
}

/** 采集限流状态 */
export function fetchThrottle() {
  return http.get('/api/collect/throttle');
}

/** 采集源列表 */
export function fetchSources() {
  return http.get('/api/collect/sources');
}

/** 采集库分析 */
export function fetchAnalytics() {
  return http.get('/api/collect/analytics');
}

/** 导出 CSV */
export function fetchExport(params = {}) {
  return http.get('/api/collect/export', { params });
}

/** 商品统计 + 类目分布 */
export function fetchProductsMeta() {
  return http.get('/api/products/meta');
}

/** 商品导出 CSV */
export function fetchProductsExport(params = {}) {
  return http.get('/api/products/export', { params });
}

/** 手动同步 Temu 商品（在售状态四档 + 图 + 申报价），异步跑，用 fetchSyncStatus 轮询 */
export function startProductSync(buckets) {
  return http.post('/api/products/sync', buckets ? { buckets } : {});
}

/** 同步进度 */
export function fetchSyncStatus() {
  return http.get('/api/products/sync/status');
}

/** 「违规待整改」明细（本地库，按 SPU / 关键词查） */
export function fetchViolations(params = {}) {
  return http.get('/api/violations', { params });
}

/** 同步「违规待整改」明细（异步跑，用 fetchViolationSyncStatus 轮询） */
export function startViolationSync() {
  return http.post('/api/violations/sync');
}

/** 违规同步进度 */
export function fetchViolationSyncStatus() {
  return http.get('/api/violations/sync/status');
}

/** ── 核价 / 竞价 ────────────────────────── */

/** 核价列表 */
export function fetchPriceCompare(params = {}) {
  return http.get('/api/price-compare', { params });
}

/** 核价各标签统计 */
export function fetchPriceCompareTabs() {
  return http.get('/api/price-compare/tabs');
}

/** 核价订单详情 */
export function fetchPriceCompareDetail(id) {
  return http.get(`/api/price-compare/${id}`);
}

/** ── POD 出图 ──────────────────────── */

/** Ark 密钥状态（只回「是否已配置 / 从哪来」，不回显明文） */
export function fetchPodImageSettings() {
  return http.get('/api/pod-image/settings');
}

/** 保存/清空 Ark 密钥（传空字符串 = 清空）；存 data/ai-config.json，不入数据库不入日志 */
export function savePodImageSettings(arkApiKey) {
  return http.post('/api/pod-image/settings', { arkApiKey });
}

/** 预览单张图的提示词：只读、不花钱（Codex 看图较慢，给足超时） */
export function previewPodPrompt(image, options = {}) {
  return http.post('/api/pod-image/prompt', { image, options }, { timeout: 300000 });
}

/** 豆包窗口状态（默认出图通道；只读，不开窗口） */
export function fetchDoubaoStatus() {
  return http.get('/api/pod-image/doubao/status');
}

/** 打开/复用豆包窗口（首次登录用；会在桌面弹窗，且不会自己关） */
export function openDoubaoWindow() {
  return http.post('/api/pod-image/doubao/open', {}, { timeout: 120000 });
}

/* ── POD 出图工作台（手工出图这条主线）────────── */

/** 工作台全量状态：项列表 + 收件箱 + 目录 */
export function fetchWorkbenchState() {
  return http.get('/api/pod-workbench/state');
}

/** 生成/取回某张图的提示词（命中缓存立即回；未命中要跑 Codex 看图约 60s） */
export function genWorkbenchPrompt(base, { regenerate = false, ratio, subject } = {}) {
  return http.post('/api/pod-workbench/prompt', { base, regenerate, ratio, subject }, { timeout: 300000 });
}

/** 手工改过的提示词存回缓存 */
export function saveWorkbenchPrompt(base, text) {
  return http.post('/api/pod-workbench/prompt/save', { base, text });
}

/** 归档：收件箱里的一张图 → out/<名>.<后缀>（并写 .prompt.txt 留档） */
export function attachWorkbenchResult(base, file) {
  return http.post('/api/pod-workbench/attach', { base, file });
}

/** 撤销归档（产物移回收件箱） */
export function unarchiveWorkbenchResult(base) {
  return http.post('/api/pod-workbench/unarchive', { base });
}

/** 在资源管理器里打开工作台目录：in / out / received / prompts */
export function revealWorkbenchDir(which) {
  return http.post('/api/pod-workbench/reveal', { which });
}

/**
 * 取图片给预览。走 blob：预览靠 <img src>，而 <img> 没法带 X-API-Token 头，
 * 所以用 axios 拉成 blob 再转 object URL（比给图片接口开一条免鉴权旁路安全）。
 */
export function fetchWorkbenchImage(dir, name) {
  return http.get('/api/pod-workbench/image', { params: { dir, name }, responseType: 'blob' });
}

/* ── 日日新生图（独立页，不碰 Temu，没登录态也能用）────────── */

/** 密钥状态 + 模型/尺寸档位 + 张数/参考图上限。只回「有没有、从哪来」，不回明文 */
export function fetchSensenovaSettings() {
  return http.get('/api/sensenova/settings');
}

/** 保存/清空日日新密钥（传空字符串 = 清空）；存 data/ai-config.json，不入数据库不入日志 */
export function saveSensenovaSettings(apiKey) {
  return http.post('/api/sensenova/settings', { apiKey });
}

/** 出图。上游要推理，一次 10–60s，超时必须给足，否则前端先断 */
export function generateSensenova(payload) {
  return http.post('/api/sensenova/generate', payload, { timeout: 300000 });
}

/** 图库（最新在前，带回留档的提示词，供「复用参数」） */
export function fetchSensenovaGallery(limit = 12) {
  return http.get('/api/sensenova/gallery', { params: { limit } });
}

/** 参考图列表 */
export function fetchSensenovaRefs() {
  return http.get('/api/sensenova/refs');
}

/** 删一张参考图 */
export function removeSensenovaRef(name) {
  return http.post('/api/sensenova/ref/remove', { name });
}

/**
 * 上传参考图：**原始二进制**，文件名走查询串。
 * 不走 JSON base64 —— 后端全局请求体上限是 1MB，实拍图动辄几 MB，base64 还要再涨 1/3，
 * 塞 JSON 必被 413。直接把 File 当 body 发，没有转码开销。
 */
export function uploadSensenovaRef(file) {
  return http.post('/api/sensenova/ref', file, {
    params: { name: file.name },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 120000,
  });
}

/** 取产物图给预览（blob：<img src> 带不了 X-API-Token） */
export function fetchSensenovaImage(name) {
  return http.get('/api/sensenova/image', { params: { name }, responseType: 'blob' });
}

/** 取参考图给预览（blob，同上） */
export function fetchSensenovaRefImage(name) {
  return http.get('/api/sensenova/ref', { params: { name }, responseType: 'blob' });
}
