import http from './http';

/**
 * 代理 IP 池（IP 隔离）—— 对应组件 src/components/ProxyIsolationModal.vue
 *
 * 后端实现在 server/proxy-db.mjs，路由在 server/api-server.mjs 的 `routes` 里。
 * 设计说明：docs/research/PROXY-ISOLATION.md
 */

/** 枚举与阈值（sources / protocols / maxPerSubnet / statuses）—— 前端不重复写枚举 */
export function proxyMeta() {
  return http.get('/api/proxy/meta');
}

/**
 * 列表（含 stats 与 subnet 占用，一次拿全）
 * @param {object} [params] source / status / keyword / mallId / createdBy /
 *                          expireFrom / expireTo / createdFrom / createdTo / page / size
 */
export function listProxies(params = {}) {
  return http.get('/api/proxy/list', { params });
}

/** 单条 */
export function getProxy(id) {
  return http.get(`/api/proxy/${id}`);
}

/** 新增（source='manual' 自带代理 / 'bit' 比特IP） */
export function createProxy(body) {
  return http.post('/api/proxy/create', body);
}

/** 修改（只传要改的字段；password 留空 = 不改） */
export function updateProxy(id, patch) {
  return http.post(`/api/proxy/${id}/update`, patch);
}

/**
 * 实测出口 IP：「配置了代理」≠「真的在走代理」。
 *
 * 在店铺浏览器**内部**真发一次请求，把实际出口 IP 拿回来与记录的代理比对。
 * 不能拿 Node 侧测的结果代替：undici 的 ProxyAgent 与浏览器的 `--proxy-server`
 * 是两条独立链路，Node 测通推不出浏览器走了代理。
 *
 * @param {string|number} mallId
 * @returns verdict: error | direct | match | ip-mismatch | country-mismatch | unverifiable
 */
export function verifyProxyExit(mallId) {
  return http.post('/api/proxy/verify-exit', { mallId });
}

/**
 * 一键体检：逐条经代理请求出口检测，结果写回池子。
 * 不传 ids = 测全部（后端会自己排除占位/未启用）。
 * 不选任何行、也不点按钮，就不会发起任何外网请求 —— 体检从不静默跑。
 */
export function healthProxies(ids) {
  return http.post('/api/proxy/health', ids && ids.length ? { ids } : {});
}

/** 一键分配：单店铺只留 1 个（自动解绑旧的），同 /24 最多 maxPerSubnet 个 */
export function assignProxies(ids, mallId, allowSubnetOverflow = false) {
  return http.post('/api/proxy/assign', { ids, mallId, allowSubnetOverflow });
}

/** 解绑（移回池） */
export function unassignProxies(ids) {
  return http.post('/api/proxy/unassign', { ids });
}

/**
 * 一键分配店铺IP：给这些店铺各挑一条空闲可用代理绑上。
 * 回 `{assigned:[{mallId,proxyId,host,port}], skipped:[{mallId,reason}]}` ——
 * 逐店结果分开回（有的成有的不成是常态，常见原因是池里空了）。
 */
export function autoAssignProxies(mallIds) {
  return http.post('/api/proxy/auto-assign', { mallIds });
}

/** 一键续费（以「当前过期时间与今天的较晚者」为基准累加） */
export function renewProxies(ids, days) {
  return http.post('/api/proxy/renew', { ids, days });
}

/** 删除 */
export function deleteProxies(ids) {
  return http.post('/api/proxy/delete', { ids });
}

/**
 * 从比特浏览器同步代理。
 *
 * 注意：后端目前**未实现**该能力（需要本机比特客户端 + 其本地 API 地址），
 * 调用会明确报错而不是假装成功。弹窗里的「从比特同步」按钮已按这个口径给出提示。
 */
export function syncBitProxies() {
  return http.post('/api/proxy/sync-bit', {});
}

/* ── 积分与购买（对标竞品「购买IP」弹窗）────────────── */

/** 定价 + 周期 + 余额（弹窗一次拿全，前端不重复写死价格） */
export function walletMeta() {
  return http.get('/api/wallet/meta');
}

/** 报价：quotePurchase(qty, cycle) → { formula: '9000 × 1 = 9000', total, ... } */
export function quotePurchase(qty, cycle) {
  return http.get('/api/wallet/quote', { params: { qty, cycle } });
}

/** 流水 */
export function fetchLedger(limit = 50) {
  return http.get('/api/wallet/ledger', { params: { limit } });
}

/** 充值（手工录入；本工具无支付网关） */
export function topUp(points, note) {
  return http.post('/api/wallet/topup', { points, note });
}

/**
 * 购买 IP：建占位记录 + 扣积分（同一事务）。
 * 返回的代理是「待生效」状态，需 fulfillProxy 回填真实 host/port 后才启用。
 */
export function purchaseProxies({ qty, cycle, country, note }) {
  return http.post('/api/proxy/purchase', { qty, cycle, country, note });
}

/** 回填供应商下发的真实代理信息；回填成功后该代理才 enabled */
export function fulfillProxy(id, info) {
  return http.post(`/api/proxy/${id}/fulfill`, info);
}
