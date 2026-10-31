/**
 * Temu base URL 运行时解析 —— 全仓**唯一**的 Temu host 字面量来源（R-01 / R-BASEURL）
 *
 * 契约依据（docs/contracts/）：
 *   - api-modules.md#1.1：base URL 的真实来源是 `api/temu/request.js` 里的**三处字符串常量**
 *     （一一对应三个站点），`baseUrlType` 是配套枚举 **1=国际站、2=中国站、3=广告站**；
 *     举证排除：既不是 config，也不是账号字段（`TemuAccount` 只有 mallId/cookie/type/proxy）。
 *   - api-modules.md#1.2：路径前缀十余个、**禁止规范化**（本模块只解析 host，不改 path）。
 *   - api-modules.md#2：`TemuRequest` 字段与三个选择器
 *     `withGlobalBaseUrl()` / `withChinaSiteBaseUrl()` / `withAdSiteBaseUrl()`。
 *   - endpoints.md#A：21 条绝对 URL；其中 `http://127.0.0.1:8000` 与三个 host 被并列为「候选 base」。
 *
 * 【口径差异，原样保留、不抹平】
 *   endpoints.md#A 把 `http://127.0.0.1:8000` 与三个 host 并列为候选 base；
 *   而 api-modules.md#1.3 的证据（`api__temu__request.js#L232-L233`）显示它是
 *   `isDev()` 时强制改走的 `HttpsProxyAgent("http://127.0.0.1:8000")` 目标 ——
 *   即第 4 个候选是**代理**（DEV_PROXY），不是 base。本模块按证据建模为 DEV_PROXY，
 *   并把两个文档的口径差记录在此，不修改契约文档。
 *
 * 为什么必须是运行时解析：静态不可判定（真实 base 由账号对象 + 站点选择器决定），
 * 因此这里给出「唯一来源 + 可执行断言」（见 TASK-014 的 `scripts/verify-g2-deviations.mjs`）。
 */

/** 三个站点 base（`baseUrlType` 枚举 1/2/3 与契约 api-modules.md#1.1 表格逐行对应） */
export const BASE_URLS = {
  global: {
    site: 'global',
    baseUrl: 'https://agentseller.temu.com',
    baseUrlType: 1,
    selector: 'withGlobalBaseUrl',
  },
  china: {
    site: 'china',
    baseUrl: 'https://seller.kuajingmaihuo.com',
    baseUrlType: 2,
    selector: 'withChinaSiteBaseUrl',
  },
  ads: {
    site: 'ads',
    baseUrl: 'https://ads.temu.com',
    baseUrlType: 3,
    selector: 'withAdSiteBaseUrl',
  },
};

/**
 * cookie 主机名（不含协议）—— 用于 cookiesForHost / 描述文案。
 * 与 BASE_URLS 同源：host 只在这里写一次，其它模块一律引用。
 */
export const COOKIE_HOSTS = {
  global: 'agentseller.temu.com',
  china: 'seller.kuajingmaihuo.com',
  ads: 'ads.temu.com',
};

/**
 * dev 代理目标（**不是** base）：api-modules.md#1.3 —— `isDev()` 时强制
 * `new HttpsProxyAgent("http://127.0.0.1:8000")`。
 */
export const DEV_PROXY = 'http://127.0.0.1:8000';

/** 选择器：与契约三个选择器同名（契约把它们当作 baseUrlType 的开关） */
export function withGlobalBaseUrl() {
  return { ...BASE_URLS.global };
}

export function withChinaSiteBaseUrl() {
  return { ...BASE_URLS.china };
}

export function withAdSiteBaseUrl() {
  return { ...BASE_URLS.ads };
}

/** site → 选择器名（便于与契约成员名比对） */
const SITE_SELECTORS = {
  global: withGlobalBaseUrl,
  china: withChinaSiteBaseUrl,
  ads: withAdSiteBaseUrl,
};

/**
 * 解析某一站点的 base（唯一的 host 取值入口）
 *
 * @param {{site?: 'global'|'china'|'ads', isDev?: boolean, proxy?: string|null}} [opts]
 * @returns {{site: string, baseUrl: string, baseUrlType: number, proxy: string|false, selector: string}}
 */
export function resolveTemuBase({ site = 'global', isDev = false, proxy = null } = {}) {
  const key = Object.hasOwn(SITE_SELECTORS, site) ? site : 'global';
  const picked = SITE_SELECTORS[key]();
  return {
    site: picked.site,
    baseUrl: picked.baseUrl,
    baseUrlType: picked.baseUrlType,
    // isDev 时强制走 dev 代理（api-modules.md#1.3）；否则用账号自带 proxy，缺省 false 表示不走代理
    proxy: isDev ? DEV_PROXY : (proxy ?? false),
    selector: picked.selector,
  };
}

/**
 * 按账号对象解析站点 —— **禁止用 mallId 推断 host**
 *
 * 规则（api-modules.md#1.1 举证排除 4：唯一参与 URL 选择的账号字段是 `account.type`，
 * 且它只切换 semi 路径、不改 host）：
 *   - `mallType`（0=全托 / 1=半托）都走国际站；
 *   - 中国站仅当显式 `site === 'china'`；
 *   - 广告站仅当显式 `site === 'ads'` 且带 `adsCookie`（api-modules.md#1.3：baseUrlType===3 用 adsCookie）。
 *
 * @param {{mallType?: number, site?: string, adsCookie?: string|null, isDev?: boolean, proxy?: string|null}} [account]
 * @returns {ReturnType<typeof resolveTemuBase>}
 */
export function resolveBaseForAccount(account = {}) {
  const { mallType = 0, site = null, adsCookie = null, isDev = false, proxy = null } = account ?? {};
  // mallType 只影响 semi 路径选择，不参与 host 选择（此处显式声明，避免被误用为 host 依据）
  void mallType;
  if (site === 'ads' && adsCookie) return resolveTemuBase({ site: 'ads', isDev, proxy });
  if (site === 'china') return resolveTemuBase({ site: 'china', isDev, proxy });
  return resolveTemuBase({ site: 'global', isDev, proxy });
}
