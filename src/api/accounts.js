import http from './http';

/**
 * 账号池（账号管理）—— 对应 src/views/temu/accounts.vue
 *
 * 后端实现在 server/account-db.mjs，路由在 server/api-server.mjs 的 `routes` 里。
 *
 * 期 1 边界（与后端一致，别在前端假装更多）：
 *   只做「账号这条记录」的增删改查 + 在线检测写回。
 *   **不存 cookie、不改 data/session.json、不接管登录** —— 建了账号不等于它能登录。
 */

/** 枚举 + 当前活跃店铺 + 期 1 检测能力边界（前端不重复写枚举与文案） */
export function accountMeta() {
  return http.get('/api/accounts/meta');
}

/**
 * 列表
 * @param {object} [params] id / account / note / online / enabled / createdBy /
 *                          createdFrom / createdTo / page / size
 *   online 三态：'online' | 'offline' | 'unknown'（unknown = 从未检测，不是离线）
 */
export function listAccounts(params = {}) {
  return http.get('/api/accounts', { params });
}

/** 单条（带它绑定的店铺列表） */
export function getAccount(id) {
  return http.get(`/api/accounts/${id}`);
}

/**
 * 创建
 * @param {object} body `{id?, account, password?, globalCookie?, note?, enabled?, autoRelogin?, createdBy?}`
 *   `id` 就是浏览器 profile 目录名，省略则自动分配（现有最大 id + 1）
 *   **凭据只进不出**：`password` / `globalCookie` 只接受写入，任何读口只回 `hasPassword` / `hasCookie`
 */
export function createAccount(body) {
  return http.post('/api/accounts/create', body);
}

/**
 * 修改（只改显式传入的字段：account / note / enabled / autoRelogin / password / globalCookie）
 *   `password` / `globalCookie` 传空字符串 = **不改**（不是清空）
 */
export function updateAccount(id, body) {
  return http.post(`/api/accounts/${id}/update`, body);
}

/** 批量删除（连带清掉它的店铺绑定） */
export function deleteAccounts(ids) {
  return http.post('/api/accounts/delete', { ids });
}

/** 在线检测（写回 online / 最后检测时间 / 失败原因） */
export function checkAccount(id) {
  return http.post(`/api/accounts/${id}/check`);
}

/**
 * 用该账号**自己的账号/密码**登录（凭据由后端按 id 从库里取，前端不接触密码）。
 * 期 1 fail-closed：若该账号不是当前会话的账号，后端回 409 并说明原因（防串店）。
 */
export function loginAccount(id) {
  return http.post(`/api/accounts/${id}/login`);
}

/** 绑定店铺（一账号多店；一个店铺同时只属于一个账号，换绑即从旧账号移走） */
export function bindAccountMall(id, body) {
  return http.post(`/api/accounts/${id}/bind-mall`, body);
}

/** 解绑店铺 */
export function unbindAccountMall(accountId, mallId) {
  return http.post('/api/accounts/unbind-mall', { accountId, mallId });
}
