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

/** 启动任意任务：startTask('offline', { productIds, options, dryRun, confirm, batchSize }, { timeout })
 *  注意：后端 start 会等整批跑完才返回，耗时任务（如自动抠图/批量出图）要显式给大超时，
 *  否则 axios 默认 60s 会把「后端仍在正常跑」误报成失败。 */
export function startTask(taskType, body = {}, options = {}) {
  return http.post(`/api/tasks/${taskType}/start`, body, options);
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

/** 暂停当前任务：当前这一项跑完就停（不打断中途），点「继续」恢复 */
export function pauseTask() {
  return http.post('/api/tasks/pause');
}

/** 从暂停恢复 */
export function continueTask() {
  return http.post('/api/tasks/continue');
}

/**
 * 运行中插队：批次未结束时把指定项排到下一张，不用等整批跑完。
 * 返回 { queued:true } 表示已插队；queued:false 时调用方自行降级为 startTask / resume。
 */
export function requeueTask(body = {}) {
  return http.post('/api/tasks/requeue', body);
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

/**
 * 采集库列表（GET /api/collect）。
 * 筛选参数与导出口径**同一份**（服务端 collectFiltersFromQuery，避免导出结果与页面不一致）：
 *   · 既有：page / size / q / keyword / minPrice / maxPrice / minSales / sort
 *   · `goodsId` + `goodsIdMode`：页面「ID」与「来源ID」两格**共用**；
 *     mode = 'both'（默认，精确或子串）/ 'exact'（走主键索引）/ 'fuzzy'（子串）
 *   · `extcode` + `extcodeMode`：货号（不在任何列里，服务端从 detail_json 提取）
 *   · `groupId`：本地分组
 *   · `infringementStatus`：整数，或字符串 'unset'（未检测）
 *   · `firstSeenStart` / `firstSeenEnd`（别名 start / end）：采集时间范围，可传 YYYY-MM-DD（end 含当天）或 ISO 时间
 * 筛选值非法 → 服务端 400（INVALID_FILTER）+ 具体原因，**不静默忽略**该条件
 *   （时间归一见 server/db.mjs 的 normalizeFirstSeenBound）。
 */
export function fetchCollectedGoods(params = {}) {
  return http.get('/api/collect', { params });
}

/** 采集库统计 */
export function fetchCollectStats() {
  return http.get('/api/collect/stats');
}

/**
 * 采集商品**详情**（GET /api/collect/goods/:goodsId/detail）。
 *
 * 回 `{ goodsId, fetchStatus, detailBytes, detail }`，其中 `detail.carousel.bannerList` 是轮播图。
 * ⚠ 注意层级：轮播图在第二层的 `detail` 里，不在最外层（外层只有索引进信息）。
 *
 * **纯只读**：只给「轮播图」查看弹窗用，不参与任何写入，也不碰 `image` 列的后端白名单
 * （image 由采集链路写入、不可手改 —— 但“看图”跟“改图”是两件事）。
 */
export function fetchCollectDetail(goodsId) {
  return http.get(`/api/collect/goods/${encodeURIComponent(goodsId)}/detail`);
}

/** 发布状态（只读聚合 task_log：按 goodsId 回最新一次发布结果；params 支持 { taskType, limit }）
 * 注：这是「task_log 派生态」的单独出口（五态里没有 published）。页签与行内标签改用下面那条
 *     **合并态**出口（fetchCollectPublishStates）；本函数保留给只关心自动路径日志的调用方。 */
export function fetchPublishStatus(params = {}) {
  return http.get('/api/collect/publish-status', { params });
}

/* ── 「已发布」人工确认（W2 新增：读出口 + 两条写路由）────────────
 * 路径与 server/api-server.mjs 里同名路由逐字一致；失败一律走 http.js 响应拦截器统一 reject
 * （Error，message = 服务端 error 字段），**不在封装里 try/catch 吞掉**：
 *   confirm  —— 不存在的 goodsId → 404；state/source 或白名单外字段 → 400
 *   unconfirm —— 没有人工确认记录（如只有 W3 导入种子）→ 404，绝不静默返回成功
 */

/**
 * 批量读**合并态**发布状态（GET /api/collect/publish-states）。
 * 返回 { ok, taskType, priority, mergedStates, recordStates, recordSources, states, counts, total }：
 *   · `states[goodsId].state` ∈ pending / published / dry_run / drafted / failed / skipped（**已按优先级合并**）
 *   · `states[goodsId].origin` ∈ priority：该行状态来自哪一层（confirm / task_log / imported / pending）
 *   · `priority` 即合并优先级字面量（前端不要自造一套，逐字用后端给的）
 * params：`{ goodsIds?, taskType?, state?, limit? }`；`goodsIds` 省略 ⇒ 任何有记录或有日志的 goodsId 全集。
 */
export function fetchCollectPublishStates(params = {}) {
  return http.get('/api/collect/publish-states', { params });
}

/**
 * 人工确认「已发布」（POST /api/collect/goods/:goodsId/confirm-published）。
 * body 白名单 `{temuProductId, mallId, note}`（全部可选）；state/source 由服务端固定为
 * published/confirm —— 本工具里唯一的「已发布」写入口，自动路径不得调用。
 * 返回 { ok, record, publishState }（publishState 是**合并后**的单行态，UI 无需二次拉列表）。
 */
export function confirmCollectedPublished(goodsId, body = {}) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/confirm-published`, body);
}

/**
 * 撤销人工确认「已发布」（POST /api/collect/goods/:goodsId/unconfirm-published）。
 * **只删 source='confirm' 那一条**：W3 从竞品迁移的 source='imported' 种子不受影响。
 * 无可撤销记录 → 404（不静默返回成功）。返回 { ok, deleted, goodsId, remaining, publishState }。
 */
export function unconfirmCollectedPublished(goodsId) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/unconfirm-published`);
}

/**
 * 导入扩展/剪贴板回传的原始页面数据（服务端 buildDetail 规范化后按详情门禁落库）。
 * 这是采集页写入的**唯一**前端入口：扩展/剪贴板 → 本函数 → POST /api/collect/import-raw。
 * 注：先前并列的 `importCollected`（POST /api/collect/import）在 src/ 与 extension/ 全仓无任何消费者，
 *     属死代码（缺陷 FE-DEF-01 已登记），本文件已删除该封装。
 */
export function importCollectedRaw(items) {
  return http.post('/api/collect/import-raw', { items });
}

/** 批量删除采集商品（只删本地库） */
export function deleteCollected(goodsIds) {
  return http.post('/api/collect/delete', { goodsIds });
}

/* ── 采集箱：分组 CRUD（T2 新增）──────────────────
 * 五个封装逐一对应 server/api-server.mjs 里同名路由，路径逐字一致。
 * 失败一律走 http.js 响应拦截器统一 reject（Error，message = 服务端 error 字段），**不在此 try/catch 吞掉**：
 *   重名 → 409、id 不存在 → 404、空名/超长 → 400 都原样抛出，由调用方决定怎么提示。
 */

/** 分组列表（只读；每组带商品数 goodsCount，UI 直接画下拉，不必遍历全表） */
export function fetchCollectGroups() {
  return http.get('/api/collect/groups');
}

/** 新建分组；重名 → 409（GROUP_NAME_TAKEN），空名/超长 → 400（绝不静默返回旧行） */
export function createCollectGroup(name) {
  return http.post('/api/collect/groups', { name });
}

/** 重命名分组（不改 createTime）；id 不存在 → 404，重名 → 409 */
export function renameCollectGroup(id, name) {
  return http.post('/api/collect/groups/rename', { id, name });
}

/**
 * 删除分组（**级联解绑**：同一事务里把引用行的 groupId 置 NULL 再删分组）。
 * 返回 { ok, deleted, unbound } —— `unbound` 必须显式提示用户「已解绑 N 个商品」，不要静默忽略。
 */
export function deleteCollectGroup(id) {
  return http.post('/api/collect/groups/delete', { id });
}

/**
 * 批量设置/清除分组（groupId 传 null ⇒ 解绑）。
 * 返回 { ok, updated, goodsIds, groupId, missing }：`missing` = 传了但不存在的行数，要按失败提示。
 * goodsIds 为空 → 400；悬空 groupId → 404（拒绝写入悬空分组）。
 */
export function assignCollectGroup(goodsIds, groupId = null) {
  return http.post('/api/collect/groups/assign', { goodsIds, groupId });
}

/* ── 采集箱：行级写入（T2 新增）────────────────────
 * 五条路由都只改目标行、成功后回最新整行 `row`（UI 无需二次拉列表）；
 * 行不存在 → 404（updated === 0），字段非法 → 400 且**整条拒绝**（不做「跳过坏字段写其余」的部分写）。
 */

/** 行级绑定预发布店铺（写 mall_id；mallId 传 null/空串 ⇒ 解绑） */
export function bindCollectedMall(goodsId, mallId = null) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/mall`, { mallId });
}

/** 行级绑定商品模板（写 ref_template_id；refTemplateId 传 null/空串 ⇒ 解绑） */
export function bindCollectedRefTemplate(goodsId, refTemplateId = null) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/ref-template`, { refTemplateId });
}

/**
 * 商品模板清单（采集页「商品模板管理」用）。
 *
 * 真相源是本工具自己的 `collect_templates` 表（可增改删），**不是**从采集数据聚合 ——
 * 竞品那张表有新增/编辑/删除/创建时间，聚合做不出这些。首次建表时 db.mjs 会把
 * 采集数据里已存在的模板一次性灌进去，此后与采集数据无关。
 *
 * ⚠ 两个 ID 不是一回事，UI 都要显示，别混：
 *   `id`（淘金模板编号，ref_template_id 绑的是它）
 *   `shopProductId`（真正的店铺商品 ID，发布时要用它查商品详情）
 */
export function fetchCollectTemplates({ id, name, catName } = {}) {
  const params = {};
  if (id) params.id = id;
  if (name) params.name = name;
  if (catName) params.catName = catName;
  return http.get('/api/collect/templates', { params });
}

/** 新增商品模板。ID 重复 → 409；字段非法 → 400 且整条拒绝 */
export function createCollectTemplate(body) {
  return http.post('/api/collect/templates/create', body);
}

/** 改商品模板（name / catName / shopProductId / skuCount）。**ID 不可改** */
export function updateCollectTemplate(id, body) {
  return http.post('/api/collect/templates/update', { id, ...body });
}

/** 批量删除商品模板；仍引用它的采集项会解绑 */
export function deleteCollectTemplates(ids) {
  return http.post('/api/collect/templates/delete', { ids });
}

/** 创建/编辑模板弹窗的下拉数据源：店铺列表 + 商品列表（都来自本地库，不联网） */
export function fetchCollectTemplateOptions() {
  return http.get('/api/collect/template-options');
}

/** 行级设置本地分组（groupId 传 null ⇒ 解绑；悬空 id → 404） */
export function setCollectedGroup(goodsId, groupId = null) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/group`, { groupId });
}

/**
 * 行级编辑（白名单：title / en_title / price / sales / tags / keyword，键名与库列名一致）。
 * price / sales 是**整数**，price 以**分**为单位；tags 传字符串数组（或 JSON 数组字符串）。
 * 白名单外的名字一律 400 并带原因：mall_id / group_id / ref_template_id / infringement_status
 *   各自指向下面/上面三条专用封装；goods_id 与 first_seen 不可改。任何字段非法 → 整条请求 400，不部分写。
 * 返回体带 editableFields（服务端 EDITABLE_GOODS_FIELDS 的键），UI 可据此渲染表单，不必在前端硬编码白名单。
 */
export function editCollectedFields(goodsId, fields) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/edit`, { fields });
}

/** 行级写侵权状态（status 传整数或整数字符串；null/空串 ⇒ 清空；非整数 → 400） */
export function setCollectedInfringement(goodsId, status = null) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/infringement`, { status });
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
export function openDoubaoWindow(body = {}) {
  return http.post('/api/pod-image/doubao/open', body, { timeout: 120000 });
}

/** 豆包多账号：全部账号 + 各自窗口/登录态（每个账号一次 CDP 探测，未开也 200） */
export function fetchDoubaoAccounts() {
  return http.get('/api/pod-image/doubao/accounts', { timeout: 30000 });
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

/* ── 自动抠图监控（本地收件目录，不碰 Temu，没登录态也能用）────────── */

/** 抠图监控状态：待抠图列表 + 四态计数 + 当前任务进度 */
export function fetchCutoutState() {
  return http.get('/api/cutout/state');
}

/** 抠图配置（三个目录 + 反推并发数）。服务端为真相源：状态列表、拉取、缩略图都读它 */
export function fetchCutoutSettings() {
  return http.get('/api/cutout/settings');
}

/**
 * 反推（看图写提示词）配置状态：通道（codex/vlm）+ 外部 VLM 的地址/模型/推理强度/Key 配没配。
 * Key 只回「配没配、从哪来」，不回明文。
 */
export function fetchCutoutAskConfig() {
  return http.get('/api/cutout/ask-config');
}

/**
 * 保存反推配置（局部更新）。body: { channel?, baseUrl?, model?, reasoningEffort?, apiKey? }
 * apiKey 传空字符串 = 清空，不传 = 不改动。
 */
export function saveCutoutAskConfig(body) {
  return http.post('/api/cutout/ask-config', body);
}

/** 保存抠图配置（局部更新）。只传要改的字段 */
export function saveCutoutSettings(body) {
  return http.post('/api/cutout/settings', body);
}

/** 取抠图产物缩略图（blob：`<img>` 带不了 X-API-Token 头，转 object URL 再预览） */
export function fetchCutoutThumb(name) {
  return http.get('/api/cutout/state', { params: { thumb: name }, responseType: 'blob' });
}

/** 取抠图**原图**（待抠的输入）。与产物缩略同一接口，只是参数是 src。 */
export function fetchCutoutSource(name) {
  return http.get('/api/cutout/state', { params: { src: name }, responseType: 'blob' });
}

/** 逐张「加宽 2cm」开关：on=true 立刻加宽已有产物（之后重抠也自动加），false 还原加宽前原图。mode 可选传('mirror'|'solid') */
export function saveCutoutBleed(name, on, mode) {
  return http.post('/api/cutout/bleed', mode ? { name, on, mode } : { name, on });
}

/** 只改补边方式（不动勾选）：服务端会立刻按新方式重算已有产物 */
export function saveCutoutBleedMode(name, mode) {
  return http.post('/api/cutout/bleed-mode', { name, mode });
}

/** 设/清某张图的出图比例。ratio 传 null/'' = 清除覆盖，回到跟随全局默认（3:2） */
export function saveCutoutRatio(name, ratio) {
  return http.post('/api/cutout/ratio', { name, ratio });
}

/**
 * 设/清某张图的反推品类（行内下拉）。
 * category 传 null/''/'自动' = 清除覆盖，回到按订单规格+商品名的自动识别。
 * 只认「品类反推提示词」里已配的品类。
 */
export function saveCutoutCategory(name, category) {
  return http.post('/api/cutout/category', { name, category });
}

/**
 * 逐张「手填提示词」：存了就用它出图（Codex 反推一步不跑）；空串 = 清除。
 * 调提示词口径时用它：把图放进收件箱 → 这行填自己的话 → 直接出图。
 */
export function saveCutoutManualPrompt(name, prompt) {
  return http.post('/api/cutout/manual-prompt', { name, prompt });
}

/* ── 抠图：自定义参考图（额外角度）──────────────────────────────────
 * 与服务端 server/cutout-refs.mjs 一一对应，以「首图主干名」为主键：
 *   POST /api/cutout/ref?stem=&name=   上传（raw 二进制，同参考图口径）
 *   GET  /api/cutout/ref?stem=&file=   取图（blob：<img src> 带不了 X-API-Token）
 *   POST /api/cutout/ref/remove        删除
 * 上传后 Codex 反推与豆包出图会用「首图 + 这些参考图」一起喂给模型。
 */

/** 上传一张自定义参考图（原始二进制，不走 JSON base64 —— 几 MB 的图会 413） */
export function uploadCutoutRef(stem, file) {
  return http.post('/api/cutout/ref', file, {
    params: { stem, name: file.name },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 120000,
  });
}

/** 删除一张自定义参考图 */
export function removeCutoutRef(stem, file) {
  return http.post('/api/cutout/ref/remove', { stem, file });
}

/** 取自定义参考图给预览（blob） */
export function fetchCutoutRef(stem, file) {
  return http.get('/api/cutout/ref', { params: { stem, file }, responseType: 'blob' });
}

/* ── 套图（pattern swap）：底图 + 图案 → 豆包出图 ─────────────────
 *   POST /api/pattern-swap/upload?role=base|pattern&name=  上传（raw 二进制）
 *   POST /api/pattern-swap/generate                        出图（同步等 1~4 分钟）
 *   GET  /api/pattern-swap/image?file=                     取产物（blob）
 */

/** 上传套图输入图：role = base（底图）/ pattern（图案） */
export function uploadSwapImage(role, file) {
  return http.post('/api/pattern-swap/upload', file, {
    params: { role, name: file.name },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 120000,
  });
}

/* ── 套图默认底图（预设）────────────────────────────── */

/** 默认底图列表 */
export function fetchSwapPresets() {
  return http.get('/api/pattern-swap/presets');
}

/** 把当前底图收为默认底图（复制，不动这次用的那张） */
export function saveSwapPresetFromBase(baseName, name) {
  return http.post('/api/pattern-swap/presets/from-base', { baseName, name });
}

/** 左右移动默认底图（dir: -1 前移 / 1 后移） */
export function moveSwapPreset(file, dir) {
  return http.post('/api/pattern-swap/presets/move', { file, dir });
}

/** 重命名默认底图 */
export function renameSwapPreset(file, name) {
  return http.post('/api/pattern-swap/presets/rename', { file, name });
}

/** 更新默认底图元数据（星标 / 场景标签；touch=true 表示记一次使用） */
export function updateSwapPresetMeta(file, patch = {}) {
  return http.post('/api/pattern-swap/presets/meta', { file, ...patch });
}

/** 删除默认底图 */
export function deleteSwapPreset(file) {
  return http.post('/api/pattern-swap/presets/delete', { file });
}

/**
 * 取预设底图（**必须走客户端**：/api 全链路要 X-API-Token，
 * 直接把它当 <img src> 会 401 —— 图上就裂成一个小图标）。
 */
export function fetchSwapPresetImage(file) {
  return http.get('/api/pattern-swap/preset-image', { params: { file }, responseType: 'blob' });
}

/** 默认底图预览地址（直接给 img src 用） */
export function swapPresetImageUrl(file) {
  return '/api/pattern-swap/preset-image?file=' + encodeURIComponent(file);
}

/** 跑一次套图（后端同步等豆包出图，给足 15 分钟） */
export function generateSwap(body) {
  return http.post('/api/pattern-swap/generate', body, { timeout: 15 * 60 * 1000 });
}

/** 取套图产物（blob） */
export function fetchSwapImage(file) {
  return http.get('/api/pattern-swap/image', { params: { file }, responseType: 'blob' });
}

/** 产物自检全量复查（纯本地解码，不出网）：把 out 目录里每张 png 按设定比例重算一遍 */
export function auditCutout() {
  return http.post('/api/cutout/audit', {}, { timeout: 180000 });
}

/** 品类反推指令库：按订单规格识品类 → 把品类要求拼进 Codex 反推指令 */
export function fetchCutoutCategories() {
  return http.get('/api/cutout/categories');
}

/** 保存品类库（整份替换：页面编辑器提交整个列表） */
export function saveCutoutCategories(categories) {
  return http.post('/api/cutout/categories', { categories });
}

/** 跑一次免费抠图探针（页面按钮入口）：服务端会写证据并把背景口径切过去。
 *  会调 Codex 反推 + 豆包网页版出图（免费、約 1~4 分钟），所以给 15 分钟超时。 */
export function runCutoutProbe(image) {
  return http.post('/api/cutout/probe', image ? { image } : {}, { timeout: 15 * 60 * 1000 });
}

/** 在系统文件管理器里打开抠图目录（kind: input | out | prompt；后端只接受这三个白名单） */
export function openCutoutFolder(kind) {
  return http.post('/api/cutout/open-folder', { kind });
}

/** 从待抠图列表删除（连带磁盘上的原图/产物/提示词留档，不可恢复）。
 *  传单个名字或名字数组都行；后端一次请求删完，返回 removed / skipped。 */
export function removeCutoutItem(names) {
  return http.post('/api/cutout/remove', { names: Array.isArray(names) ? names : [names] });
}

/** 图源：从淘金出海拉「待整理」订单图进收件目录（需专用窗口已登录；拉图+下载给大超时） */
export function runCutoutPull() {
  return http.post('/api/cutout/pull', {}, { timeout: 15 * 60 * 1000 });
}

/** 图源设置：自动拉取开关 + 间隔（分钟） */
export function saveCutoutPullSettings(body) {
  return http.post('/api/cutout/pull/settings', body);
}

/** 自动回填淘金出海（生产图）开关 */
export function saveCutoutPushSettings(body) {
  return http.post('/api/cutout/push/settings', body);
}

/** 立即补回填：{ dryRun: true } 只演练。逐单绑定较慢，给足超时 */
export function runCutoutPush(body = {}) {
  return http.post('/api/cutout/push/run', body, { timeout: 15 * 60 * 1000 });
}

/** 打开淘金出海窗口并停在订单页（登录一次用） */
export function openTaojinLogin() {
  return http.post('/api/cutout/pull/open-login', {}, { timeout: 60000 });
}

/** 拉取状态 + 淘金出海登录态（含 CDP 探测；单独查，不跟着常规巡检走） */
export function fetchCutoutPullStatus() {
  return http.get('/api/cutout/pull/status', { timeout: 30000 });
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

/* ── 轮播图编辑（批量编辑 → 轮播图页签）────────────────────────────
 * 与 server/collect-carousel.mjs 一一对应：
 *   GET  /api/collect/goods/:goodsId/carousel   读（含留底信息：collectedCount / editedAt）
 *   POST /api/collect/goods/:goodsId/carousel   写回（整表覆盖，第一张 = 平台主图）
 *   POST /api/collect/carousel-image?name=      上传本地图（raw 二进制，同参考图口径）
 *   GET  /api/collect/carousel-image?name=      取图（blob：<img src> 带不了 X-API-Token）
 */

/** 读一条采集商品的轮播图（面板数据源） */
export function fetchCollectedCarousel(goodsId) {
  return http.get(`/api/collect/goods/${encodeURIComponent(goodsId)}/carousel`);
}

/** 写回轮播图（提交的是「编辑后的完整顺序」） */
export function saveCollectedCarousel(goodsId, bannerList) {
  return http.post(`/api/collect/goods/${encodeURIComponent(goodsId)}/carousel`, { bannerList });
}

/**
 * 上传一张本地轮播图：**原始二进制**，文件名走查询串（与参考图上传同一套口径）。
 * 不走 JSON base64 —— 全局请求体上限 1MB，几 MB 的图必被 413。
 * 注意：只在点「确定」时才真上传（取消不留孤儿文件）。
 */
export function uploadCollectedCarouselImage(file) {
  return http.post('/api/collect/carousel-image', file, {
    params: { name: file.name },
    headers: { 'Content-Type': 'application/octet-stream' },
    timeout: 120000,
  });
}

/** 取本机轮播图给预览（blob；外链图不走这里） */
export function fetchCollectedCarouselImage(name) {
  return http.get('/api/collect/carousel-image', { params: { name }, responseType: 'blob' });
}

/** 把套图产物导出到桌面（服务端写文件；返回 { dir, saved, failed, count }） */
export function exportSwapToDesktop(files) {
  return http.post('/api/pattern-swap/export-desktop', { files }, { timeout: 120000 });
}
