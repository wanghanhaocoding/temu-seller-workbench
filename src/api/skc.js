import http from '@/api/http';

/** SKC 备图台账列表（filter: all|unreplaced|verified|missing；q: SKC 模糊搜索） */
export function fetchSkcLedger({ filter = 'all', q = '' } = {}) {
  return http.get('/api/skc-ledger', { params: { filter, q } });
}

/** 某 SKC 下的 SKU 明细 */
export function fetchSkcSkus(skc) {
  return http.get('/api/skc-ledger/skus', { params: { skc } });
}

/** 巡检本地图是否被删（软失效，不删台账记录） */
export function syncSkcMissing() {
  return http.post('/api/skc-ledger/sync', {});
}

/** 标记替换状态（后端会做产物校验，不满足会降级为 replaced_unverified） */
export function setSkcStatus(skcId, status) {
  return http.post('/api/skc-ledger/status', { skcId, status });
}

/** 启动某个 SKC 的批量套图（异步，返回后要用 fetchSkcBatchStatus 轮询） */
export function startSkcBatch({ skcId, presetFile, patterns, prompt = '', ratio = '自动' }) {
  return http.post('/api/skc-ledger/batch/start', { skcId, presetFile, patterns, prompt, ratio });
}

/** 批量套图进度 */
export function fetchSkcBatchStatus() {
  return http.get('/api/skc-ledger/batch/status');
}

/** 手动登记 SKC（支持批量）；返回 added / skipHandled / pending 三类 */
export function addSkcs(skcIds) {
  return http.post('/api/skc-ledger/add', { skcIds });
}
