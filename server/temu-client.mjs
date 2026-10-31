/**
 * Temu 卖家后台客户端
 *
 * 登录机制（从官方客户端逆向验证）：
 *   中国站（BASE_URLS.china.baseUrl / COOKIE_HOSTS.china，见 server/temu-base-url.mjs）
 *   （登录态）→ obtainCode → 国际站 loginByCode → seller_temp cookie
 *
 * 验证结果：2026-10-24 实测通过
 *   - 中国站 userInfo  → 200 success
 *   - obtainCode       → 200 返回 code
 *   - loginByCode      → 200 返回 seller_temp
 *   - 国际站 userInfo  → 200 返回店铺列表
 */

import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first'); // 中国站 IPv6 会超时，强制 IPv4

// host 一律由 server/temu-base-url.mjs 解析（本文件不得再出现 host 字面量）
import { resolveTemuBase, resolveBaseForAccount } from './temu-base-url.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';

// ── anniston 富化端点（规格值 / 类目模板属性）────────────────────────────
// 逐字来源（R-07，路径不做任何规范化）：
//   · api__temu__product.js#L182-L201 → 规格值按名查询或新增
//   · api__temu__product.js#L235-L254 → 类目模板属性查询
//   · docs/contracts/endpoints.md#L70 / #L73（A 表 client→Temu 直连）
//   · docs/contracts/api-modules.md#L300（result.specId）/ #L302（result.properties）
const PATH_QUERY_OR_ADD_SPEC = '/anniston-agent-seller/sku/spec/byName/queryOrAdd';
const PATH_CATEGORY_TEMPLATE = '/anniston-agent-seller/category/template/query';
// 每 path 只留观一次（R-15 / OP-05）：不随调用次数增长，避免污染任务日志。
const annistonSeen = new Set();

export class TemuClient {
  /**
   * @param {object} opts
   * @param {Record<string,string>} opts.chinaCookies  中国站 cookie（COOKIE_HOSTS.china，见 server/temu-base-url.mjs）
   * @param {string} opts.mallId                       店铺 ID
   * @param {number} [opts.mallType=0]                 0=全托 / 1=半托（只切 semi 路径，不改 host）
   * @param {string} [opts.site='global']              站点选择器入参：global|china|ads（**不用 mallId 推断 host**）
   * @param {boolean} [opts.isDev=false]               true 时走 DEV_PROXY
   * @param {string|null} [opts.proxy=null]            账号代理
   */
  constructor({ chinaCookies, mallId, mallType = 0, site = 'global', isDev = false, proxy = null } = {}) {
    this.chinaCookies = chinaCookies;
    this.mallId = mallId;
    this.mallType = mallType;
    this.globalCookie = '';
    this.profile = null;

    // 账号级站点（由 site/mallType 决定，见 resolveBaseForAccount）
    const account = resolveBaseForAccount({ mallType, site, isDev, proxy });
    this.site = account.site;
    this.baseUrlType = account.baseUrlType;
    this.baseUrl = account.baseUrl;
    this.proxy = account.proxy;

    // 三个站点 base（取自同一解析器，供各站点请求方法使用）
    this.globalBase = resolveTemuBase({ site: 'global', isDev, proxy }).baseUrl;
    this.chinaBase = resolveTemuBase({ site: 'china', isDev, proxy }).baseUrl;
    this.adBase = resolveTemuBase({ site: 'ads', isDev, proxy }).baseUrl;
  }

  #chinaCookieHeader() {
    return Object.entries(this.chinaCookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** 与 api/temu/request.js 的 `this.baseUrl + path` 同构：base 由调用方传入，不是模块常量 */
  async #req(base, path, { method = 'POST', body, headers = {}, timeoutMs = 30000 } = {}) {
    const url = base + path;
    // multipart（FormData）不能手写 Content-Type —— 必须让 fetch 自己带 boundary，
    // 否则服务端解析不出上传字段（素材上传走这条路）。
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const res = await fetch(url, {
      method,
      headers: {
        'User-Agent': UA,
        ...(isForm ? {} : { 'Content-Type': 'application/json' }),
        Accept: 'application/json, text/plain, */*',
        ...headers,
      },
      body: method === 'GET' ? undefined : (isForm ? body : JSON.stringify(body ?? {})),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, json, text, setCookies: res.headers.getSetCookie?.() ?? [] };
  }

  // ── 中国站 ────────────────────────────────────────────────
  async chinaUserInfo() {
    const r = await this.#req(this.chinaBase, '/bg/quiet/api/mms/userInfo', {
      headers: { Cookie: this.#chinaCookieHeader(), Origin: this.chinaBase, Referer: `${this.chinaBase}/` },
    });
    if (!r.json?.success) throw new Error(`中国站 userInfo 失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);
    return r.json.result;
  }

  async obtainCode() {
    const r = await this.#req(this.chinaBase, '/bg/quiet/api/auth/obtainCode', {
      body: { redirectUrl: `${this.globalBase}/main/authentication` },
      headers: { Cookie: this.#chinaCookieHeader(), Origin: this.chinaBase, Referer: `${this.chinaBase}/` },
    });
    const code = r.json?.result?.code;
    if (!code) throw new Error(`obtainCode 失败: ${r.json?.errorMsg ?? r.text.slice(0, 100)}`);
    return code;
  }

  // ── 换票登录 ──────────────────────────────────────────────
  /**
   * 完成中国站 → 国际站的登录态换取。
   * 注意：换票请求必须不带国际站 cookie（否则会报 Authorization login exception）。
   */
  async login() {
    const userInfo = await this.chinaUserInfo();
    const mall = userInfo.companyList?.[0]?.malInfoList?.[0];
    if (!mall) throw new Error('账号下没有店铺');

    const targetUniqueId = mall.uniqueId;
    const code = await this.obtainCode();

    const r = await this.#req(this.globalBase, '/api/seller/auth/loginByCode', {
      body: { code, confirm: false, targetUniqueId },
      headers: { Origin: this.globalBase, Referer: `${this.globalBase}/` },
    });

    if (!r.json?.success) {
      throw new Error(`换票失败: ${r.json?.errorMsg ?? r.text.slice(0, 120)}`);
    }

    const pick = (name) => r.setCookies.find((c) => c.startsWith(`${name}=`))?.split(';')[0];
    const parts = [pick('seller_temp'), pick('sessionType'), pick('api_uid')].filter(Boolean);
    if (!parts.length) throw new Error('换票未返回 cookie');

    this.globalCookie = [...parts, `mallid=${this.mallId}`].join('; ');
    this.profile = { userId: userInfo.userId, mallId: mall.mallId, mallName: mall.mallName };
    return { profile: this.profile, cookies: parts };
  }

  // ── 国际站（已认证）────────────────────────────────────────
  async globalReq(path, body = {}, { method = "POST", headers = {}, timeoutMs, rawResponse = false } = {}) {
    if (!this.globalCookie) await this.login();
    const r = await this.#req(this.globalBase, path, {
      method,
      body,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      headers: {
        Cookie: this.globalCookie,
        Origin: this.globalBase,
        Referer: `${this.globalBase}/`,
        mallid: this.mallId,
        ...headers,
      },
    });
    // rawResponse：不替调用方判 success，原样返回 {status,json,text,setCookies}。
    // 素材上传（store_image）等端点的返回体格式与 {success,result} 不同，需要它。
    if (rawResponse) return r;
    if (!r.json?.success) {
      const err = new Error(`${path} 失败: ${r.json?.errorMsg ?? r.text.slice(0, 120)}`);
      err.code = r.json?.errorCode;
      throw err;
    }
    return r.json.result;
  }

  /**
   * 广告站请求（baseUrlType=3）
   *
   * 与 globalReq 的差别（api-modules.md#1.3）：base 取 this.adBase，Cookie 用 **adsCookie**
   * （不复用卖家 cookie）；`mallid` 头仅国际站（baseUrlType===1）才带，故此处不带。
   * 路径原样拼接、不做规范化（api-modules.md#1.2）。
   *
   * @param {string} adsCookie 广告站 cookie
   * @param {string} path      路径（如 /api/v1/coconut/ad/ads_detail）
   * @param {object} [body]
   * @param {{method?: string, headers?: Record<string,string>}} [opts]
   */
  async adsReq(adsCookie, path, body = {}, { method = 'POST', headers = {} } = {}) {
    if (!adsCookie) throw new Error('广告站请求缺少 adsCookie');
    const r = await this.#req(this.adBase, path, {
      method,
      body,
      headers: {
        Cookie: adsCookie,
        Origin: this.adBase,
        Referer: `${this.adBase}/`,
        ...headers,
      },
    });
    if (!r.json?.success) {
      const err = new Error(`${path} 失败: ${r.json?.errorMsg ?? r.text.slice(0, 120)}`);
      err.code = r.json?.errorCode;
      throw err;
    }
    return r.json.result;
  }

  // ── 业务接口 ──────────────────────────────────────────────
  async userInfo() { return this.globalReq('/api/seller/auth/userInfo'); }

  /**
   * @deprecated 此方法**无法工作**，保留仅为兼容潜在历史调用点。
   *
   * 实测（2026-10-30）：`/visage-agent-seller/product/query` 需要**单数 `productId`**；
   * 传 `pageNum/pageSize` 会被服务端判为未提供 → 报 `Product ID cannot be empty`。
   * 也就是说同一个端点并不兼任列表查询。请改用：
   *   · 取**单个商品详情** → `productDetail(productId)`
   *   · 取**商品列表**     → `skcPage({ page, size })`（`/product/skc/pageQuery`）
   */
  async productPage() {
    throw new Error(
      'productPage 不可用：/visage-agent-seller/product/query 需要单数 productId（传 pageNum/pageSize 会报 '
      + 'Product ID cannot be empty）。取详情请用 productDetail(productId)，取列表请用 skcPage({page,size})。',
    );
  }

  /**
   * 单个商品详情（发给 publish-builder 构造发布体的那种完整结构）
   *
   * 注意：同一个 `/product/query` 端点，列表用 `pageNum/pageSize`，详情用**单数 `productId`**。
   * 传 `productIds: [...]`（复数）会被服务端判为未提供 → 报
   * `Product ID cannot be empty`，所以不要用 productPage 去取详情。
   */
  async productDetail(productId) {
    const id = Number(productId);
    if (!id) throw new Error('productDetail: productId 必填');
    return this.globalReq('/visage-agent-seller/product/query', { productId: id });
  }

  /** SKC 分页 */
  async skcPage({ page = 1, size = 20, ...rest } = {}) {
    return this.globalReq("/visage-agent-seller/product/skc/pageQuery", { page, pageSize: size, ...rest });
  }

  /** 某个 SPU（productId）下的全部 SKC 行（下架前取 skcId 用） */
  async skcsByProductId(productId) {
    const r = await this.skcPage({ page: 1, size: 100, productIds: [Number(productId)] });
    return r?.pageItems ?? [];
  }

  /**
   * 商品下架（按 SPU/productId，一次可下架该 SPU 下的多个 SKC）
   *
   * 路径与报文来自官方客户端逆向（service/temu/removeProduct.js → TemuAppealApi.productRemoved）：
   *   POST /visage-agent-seller/product/skc/batch/change/sale/status
   *   { mmsOffSaleProductReqList: [{ productId, productSkcId, saleStatus: 0, offSaleType, reason }] }
   *   返回 result.mmsOffSaleProductSkcRespList: [{ productId, productSkcId, result, message }]
   *
   * saleStatus: 0=下架。offSaleType 官方默认 2001。
   *
   * @param {{ productId: number, skcIds: number[], offSaleType?: number, reason?: string }} o
   * @returns {Promise<{ results: {productSkcId: number, ok: boolean, message: string}[], allOk: boolean }>}
   */
  async offlineProducts({ productId, skcIds, offSaleType = 2001, reason = '无' }) {
    const reqList = skcIds.map((skcId) => ({
      productId: Number(productId),
      productSkcId: Number(skcId),
      saleStatus: 0,
      offSaleType,
      reason,
    }));

    const result = await this.globalReq('/visage-agent-seller/product/skc/batch/change/sale/status', {
      mmsOffSaleProductReqList: reqList,
    });

    const respList = result?.mmsOffSaleProductSkcRespList ?? [];
    const results = reqList.map(({ productSkcId }) => {
      const item = respList.find((x) => Number(x.productSkcId) === productSkcId);
      return {
        productSkcId,
        ok: Boolean(item?.result),
        message: item?.message ?? (item ? '' : '未获取到下架结果'),
      };
    });

    return { results, allOk: results.every((r) => r.ok) };
  }

  /** 创建商品草稿（按类目） */
  async draftAdd(catId) {
    const r = await this.globalReq('/visage-agent-seller/product/draft/add', { catId });
    return r?.productDraftId;
  }

  /** 保存草稿 */
  async draftSave(payload) {
    return this.globalReq('/visage-agent-seller/product/draft/save', payload);
  }

  /**
   * 正式发布商品 ⭐
   *
   * timeoutMs=90000 来自契约 api-modules.md#L299（create 的 opts{retries:0, retryFrequent:false,
   * timeout:90000}）。默认 30s 对发布太短：发布一旦超时，**无法知道它到底成没成**
   * （契约原文把超时文案改为「发布异常，请核实商品是否发布成功，避免重复发布」）。
   * 重试方面：本客户端 #req 本就不做任何重试，故 retries:0 天然满足 —— 不会因重试重复上架。
   */
  async productAdd(payload) {
    return this.globalReq('/visage-agent-seller/product/add', payload, { timeoutMs: 90000 });
  }

  /** 合规列表 */
  async compliancePage(payload = {}) {
    return this.globalReq('/ms/bg-flux-ms/compliance_property/page_query', payload);
  }

  /** 合规详情 */
  async complianceDetail(payload = {}) {
    return this.globalReq('/ms/bg-flux-ms/compliance_property/query_detail', payload);
  }

  /** 修改合规属性 ⭐ */
  async complianceEdit(payload) {
    return this.globalReq('/ms/bg-flux-ms/compliance_property/edit_compliance', payload);
  }

  /** 修改库存 ⭐ */
  async updateStock(payload) {
    return this.globalReq('/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock', payload);
  }

  // ── anniston 富化（发布子步骤：规格值 / 类目模板属性）────────────
  /**
   * 规格值「按名查询或新增」（POST PATH_QUERY_OR_ADD_SPEC，见模块级常量定义）
   *
   * 证据：api__temu__product.js#L182-L201（body 恰为 {parentSpecId, specName}，
   * **两个位置标量参数**，不是对象；出参 result.specId）；endpoints.md#L73；
   * api-modules.md#L300。契约 wrapper 是裸 getRequest().executeValidResponse：
   * 无 withGlobalBaseUrl、无 anti-content、无 retries —— 本方法同样不带 anti-content，
   * globalReq 会自动注入 Cookie/Origin/Referer/mallid。
   *
   * memo：按 `${parentSpecId}_${specName}` 去重（权威 util 的 memo key 是
   * `parentSpecId + '_' + row[parentSpecId]`，即**值维度**，见
   * utils__productPublishTemplate.js#L149-L158）。命中即返回、零请求；
   * 仅**成功**后写 memo —— 失败（风控/网络）不得缓存成永久空值，否则一次 429
   * 会让整批富化静默降级（「不得静默失败」在缓存层的落地）。
   *
   * 可观测留痕（G2 缺口补证）：命中与新解析各打一行结构化日志
   *   `[spec-memo] hit  parentSpecId=<id> value=<v> specValueId=<id> memoSize=<n> hits=<n> misses=<n>`
   *   `[spec-memo] miss parentSpecId=<id> value=<v> specValueId=<id> memoSize=<n> hits=<n> misses=<n>`
   * 用于把「缓存命中生效」从夹具级（注入回调 + 夹具 memo）变成真机可独立观测的原始输出。
   *
   * @param {number|string} parentSpecId
   * @param {string} specName 规格值文本
   * @returns {Promise<number|string>} result.specId（裸 id）
   */
  async queryOrSaveSpec(parentSpecId, specName) {
    if (parentSpecId == null || String(parentSpecId) === '') {
      throw new Error('queryOrSaveSpec: parentSpecId 必填');
    }
    this.specMemo ??= new Map();
    this.specMemoStats ??= { hits: 0, misses: 0 };
    const key = String(parentSpecId) + '_' + String(specName ?? '');
    if (this.specMemo.has(key)) {
      const cached = this.specMemo.get(key);
      this.specMemoStats.hits += 1;
      console.log('[spec-memo] hit parentSpecId=' + parentSpecId + ' value=' + String(specName ?? '')
        + ' specValueId=' + cached + ' memoSize=' + this.specMemo.size
        + ' hits=' + this.specMemoStats.hits + ' misses=' + this.specMemoStats.misses);
      return cached;
    }

    const raw = await this.globalReq(PATH_QUERY_OR_ADD_SPEC, { parentSpecId, specName }, { rawResponse: true });
    this.#observeAnnistonFirstCall(PATH_QUERY_OR_ADD_SPEC, raw);
    if (!raw.json?.success) {
      // R-15：失败不得静默 —— 把 HTTP status 与 errorCode 一并带进错误消息。
      const err = new Error(
        PATH_QUERY_OR_ADD_SPEC + ' 失败: ' + (raw.json?.errorMsg ?? String(raw.text ?? '').slice(0, 120))
        + '（HTTP ' + raw.status + ', errorCode ' + (raw.json?.errorCode ?? 'null') + '）',
      );
      err.code = raw.json?.errorCode;
      err.status = raw.status;
      throw err;
    }
    const specId = raw.json.result?.specId;
    if (specId == null) {
      throw new Error(
        'queryOrSaveSpec 未返回 result.specId（parentSpecId=' + parentSpecId + '，specName=' + specName + '）',
      );
    }
    this.specMemo.set(key, specId);
    this.specMemoStats.misses += 1;
    console.log('[spec-memo] miss parentSpecId=' + parentSpecId + ' value=' + String(specName ?? '')
      + ' specValueId=' + specId + ' memoSize=' + this.specMemo.size
      + ' hits=' + this.specMemoStats.hits + ' misses=' + this.specMemoStats.misses);
    return specId;
  }

  /**
   * 类目模板属性（POST PATH_CATEGORY_TEMPLATE，见模块级常量定义）
   *
   * 证据：api__temu__product.js#L235-L254（body 恰为 {catId, langList:['en']}，
   * **langList 源码里硬编码，不暴露为入参**；出参 result.properties）；endpoints.md#L70；
   * api-modules.md#L302。
   *
   * 缓存：按 `String(catId)` 去重。竞品把它嵌在 sizeTemplateIds 循环里、对同一 lastCatId
   * **重复调用**（C-05/RP-04，utils__productPublishTemplate.js#L335-L355）—— 去重做进
   * client 层后，调用方「按 lastCatId 调一次」才是零成本的（TASK-007 断言）。
   * catId 缺失/非正数直接抛错、不发请求；仅**成功**后写缓存。
   *
   * @param {number|string} catId
   * @returns {Promise<object[]>} result.properties
   */
  async queryCategoryTemplateProperties(catId) {
    const id = Number(catId);
    if (!Number.isFinite(id) || id <= 0) {
      throw new Error(
        'queryCategoryTemplateProperties: catId 必填且必须为正数（收到 ' + JSON.stringify(catId ?? null) + '）',
      );
    }
    this.categoryPropsCache ??= new Map();
    const key = String(id);
    if (this.categoryPropsCache.has(key)) return this.categoryPropsCache.get(key);

    const raw = await this.globalReq(PATH_CATEGORY_TEMPLATE, { catId: id, langList: ['en'] }, { rawResponse: true });
    this.#observeAnnistonFirstCall(PATH_CATEGORY_TEMPLATE, raw);
    if (!raw.json?.success) {
      // R-15：失败不得静默 —— 把 HTTP status 与 errorCode 一并带进错误消息。
      const err = new Error(
        PATH_CATEGORY_TEMPLATE + ' 失败: ' + (raw.json?.errorMsg ?? String(raw.text ?? '').slice(0, 120))
        + '（HTTP ' + raw.status + ', errorCode ' + (raw.json?.errorCode ?? 'null') + '）',
      );
      err.code = raw.json?.errorCode;
      err.status = raw.status;
      throw err;
    }
    const props = raw.json.result?.properties;
    if (!Array.isArray(props)) {
      throw new Error('queryCategoryTemplateProperties 未返回 result.properties[]（catId=' + id + '）');
    }
    this.categoryPropsCache.set(key, props);
    return props;
  }

  /**
   * anniston 富化端点首次调用留观（R-15 / OP-05）：每个 path 只打一次，
   * 把首次真调用的 HTTP status / success / errorCode 记进日志。
   * 若被风控 4xx 拒绝，可见其 status/errorCode；本客户端无 anti-content 能力，
   * 按 R-15 residual 交由后续任务/人类决定是否补，**不在此伪造 anti-content**。
   */
  #observeAnnistonFirstCall(path, raw) {
    if (annistonSeen.has(path)) return;
    annistonSeen.add(path);
    console.log(
      '[anniston] 首次调用 ' + path + '（未带 anti-content，OP-05 待观测）：HTTP ' + raw?.status
      + ' success=' + Boolean(raw?.json?.success) + ' errorCode=' + (raw?.json?.errorCode ?? 'null'),
    );
  }
}
