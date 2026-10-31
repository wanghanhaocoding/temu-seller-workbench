import axios from 'axios';

const BASE = import.meta.env.VITE_API_BASE ?? 'http://127.0.0.1:8787';

const http = axios.create({
  baseURL: BASE,
  timeout: 60000,
});

/**
 * 访问令牌：后端启动时生成并写在 data/api-token.txt，前端无法读文件，
 * 所以用 GET /api/handshake 换取（该接口只放行本机前端来源）。
 * 令牌缓存一次；遇到 401 就清掉，下次请求重新握手。
 */
let tokenPromise = null;

function ensureToken() {
  if (!tokenPromise) {
    tokenPromise = axios
      .get(`${BASE}/api/handshake`, { timeout: 15000 })
      .then((r) => r.data?.token || '')
      .catch(() => {
        tokenPromise = null; // 失败不缓存，允许后续重试
        return '';
      });
  }
  return tokenPromise;
}

http.interceptors.request.use(async (cfg) => {
  const token = await ensureToken();
  if (token) cfg.headers = { ...cfg.headers, 'X-API-Token': token };
  return cfg;
});

http.interceptors.response.use(
  (res) => res.data,
  (error) => {
    const status = error?.response?.status;
    if (status === 401) {
      // 令牌过期/后端重启换了令牌 → 清缓存，下次请求重新握手
      tokenPromise = null;
    }
    const msg = error?.response?.data?.error || error.message;
    return Promise.reject(new Error(msg));
  },
);

export default http;
