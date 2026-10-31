# client → Temu 直连 API 模块契约（21 个模块）

- run: `run-8b8e1179cd70`（step 1-analyze）
- 证据根：`work/evidence/decoded/<flat>.js`（去混淆 + 稳定行号的 pretty-print 版本；`<flat>` 规则见 EVIDENCE-PACK 第 1 节）
- 覆盖范围：`asar/public/electron/api/temu/` 下 18 个顶层模块 + `error/` 2 个 + `lib/account.js` 1 个 = **21 个模块**
- 全部结论 `source=static`（本次任务读范围限定在 RUN/work 与 docs/contracts，未做 logs 交叉验证，见 §8 C-7）
- 统计：21 个模块 / **129 条成员条目**（覆盖全部方法、静态工厂，以及 `index`、`lib/account`、`accountChinaSite` 的 constructor；其余子 API 的 constructor 只存 `this.api`，未单列）/ **77 个发请求的成员条目** / **79 次 HTTP 调用**，verb 全部为 `POST`（`product.cloneSizeSpec` 与 `accountChinaSite.login` 各发 2 次；`activity` 的 2 处路径是变量，已按 semi / 非 semi 两分支展开）

---

## 1. 传输层与公共约定

### 1.1 base URL 的真实来源（结论：硬编码常量，不是 config，不是账号字段）

`api/temu/request.js` 里三处字符串常量，一一对应三个站点；`baseUrlType` 是配套枚举（1=国际站、2=中国站、3=广告站）：

| 站点 | host | baseUrlType | 设置方式 | 证据指针 |
|---|---|---|---|---|
| 国际站（默认） | `https://agentseller.temu.com` | 1 | 字段默认值 + `withGlobalBaseUrl()` | `work/evidence/decoded/api__temu__request.js#L96`、`work/evidence/decoded/api__temu__request.js#L135-L141` |
| 中国站（跨境卖家后台） | `https://seller.kuajingmaihuo.com` | 2 | `withChinaSiteBaseUrl()` | `work/evidence/decoded/api__temu__request.js#L142-L148` |
| 广告站 | `https://ads.temu.com` | 3 | `withAdSiteBaseUrl()` | `work/evidence/decoded/api__temu__request.js#L149-L155` |

举证排除（为什么不是 config / 账号字段）：

1. `TemuRequest` 的实例字段只有 `isValidLogin / baseUrl / baseUrlType / isAntiContent / maxRetry / referer / isNeedCookie / proxy`，没有从外部注入 host 的入口；`withAccount(account)` 只读取账号的 `mallId`、`cookie`、`proxy`（`work/evidence/decoded/api__temu__request.js#L95-L109`）。
2. `TemuAccount`（`api/temu/lib/account.js`）只有 `mallId / cookie / type / proxy` 四个字段，没有任何 host/域名字段（`work/evidence/decoded/api__temu__lib__account.js#L54-L67`）。
3. 配置层不含 Temu host：`work/clean/config__config.prod.js`（单行）只有 `wsUrl:"wss://taojinchuhai.com/ws/client.ws"` 与 `apiUrl:"https://taojinchuhai.com/api"`；全 `work/clean/*.js` 中命中 `agentseller.temu.com|kuajingmaihuo|ads.temu.com` 的文件只有 `api__temu__request.js`、`api__temu__accountChinaSite.js`、`server__websocket__handle.js`、`service__lib__temuPuppeteer.js`（模块 ID 级证据：`work/clean/config__config.prod.js`、`work/evidence/decoded/api__temu__accountChinaSite.js#L119-L136`）。
4. 唯一参与 URL 选择的账号字段是 `account.type`（`activity` 用它切换到 semi 路径，不改 host）：`work/evidence/decoded/api__temu__activity.js#L90`、`work/evidence/decoded/api__temu__activity.js#L132`。

> 因此：**base URL = `api/temu/request.js` 中的 3 个常量**，`execute()` 的最终 URL 就是 `this.baseUrl + path`（`work/evidence/decoded/api__temu__request.js#L209`）。

### 1.2 路径前缀如实记录（不做规范化）

解出的路径并非都是 `/api` 前缀，按原文记录，禁止改写为 `/api/kiana/...`：

| 前缀 | 出现模块（示例） |
|---|---|
| `/api/kiana/...`、`/api/seller/...`、`/api/flow/...`、`/api/flash/...`、`/api/galerie/...` | activity, appeal, flowAnalysis, material, productLivePhoto, nuclearPrice, priceAdjust |
| `/api/v1/coconut/...` | ads（`https://ads.temu.com`） |
| `/visage-agent-seller/...` | appeal, material, product, propertyTodo, nuclearPrice |
| `/anniston-agent-seller/...`、`/darwin-mms/...` | product |
| `/phoenix-mms/...`、`/general_auth/...`、`/temu-avi/...` | material |
| `/themis/seller/...` | suitProperty |
| `/ms/bg-flux-ms/...` | productCompliance |
| `/bg-lich-mms/...` | productQualification |
| `/bg-brando-mms/...`、`/mms/scp/...` | nuclearPrice |
| `/mms/arbok/...`、`/mms/turbo/...`、`/mms/venom/...` | productQualification, sale |
| `/bg/quiet/api/...` | accountChinaSite（中国站 host） |
| `/bg/cute/api/...` | appeal |

### 1.3 鉴权 / 请求头 / cookie

`execute()` 组装请求头（`work/evidence/decoded/api__temu__request.js#L212-L228`）：

- 固定头：`content-type: application/json`、`user-agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) ... Chrome/142.0.0.0 Safari/537.36`、`x-date: new Date().toISOString()`（`work/evidence/decoded/api__temu__request.js#L214`）。
- `Cookie`：`baseUrlType === 3`（广告站）时用 `adsCookie`（`withAdsCookie()` 注入）；其余情况用 `cookie`（`withCookie()` / `withAccount()` 注入，即账号 cookie）。证据：`work/evidence/decoded/api__temu__request.js#L217-L218`。
- `referer`：仅当调用过 `withReferer()` 时带上（`work/evidence/decoded/api__temu__request.js#L219`）。
- `mallid`：**仅当 `baseUrlType === 1`（国际站）且存在 `mallId`** 时带上（`work/evidence/decoded/api__temu__request.js#L220`）。
- `anti-content`：仅当调用过 `withAntiContent()` 时，`await getAntiContent(url, options)` 计算后注入（`work/evidence/decoded/api__temu__request.js#L228`，依赖 `utils/temuAnticontent/temuAntiContent`）。
- 代理：`proxy` 存在时用 `SocksProxyAgent`（`socks5h://user:pass@ip:port`）；`isDev()` 时强制改走 `HttpsProxyAgent("http://127.0.0.1:8000")`（`work/evidence/decoded/api__temu__request.js#L232-L233`）。
- 全局副作用：`process.env.NODE_TLS_REJECT_UNAUTHORIZED='0'`（`work/evidence/decoded/api__temu__request.js#L234`）。

拿到响应后若 `isNeedCookie()` 打开：把 `set-cookie` 各条截取第一个分号前的键值、以 `; ` 连接，注入到响应体对象的 `_cookie` 字段（`work/evidence/decoded/api__temu__request.js#L283-L286`）。这是 `account.login()` 拿到国际站凭据的唯一通道。

### 1.4 统一响应包装 / 校验

- `execute(path, opts)`（`work/evidence/decoded/api__temu__request.js#L202-L288`）：
  - `opts` 支持 `method`（默认 `GET`）、`body`、`headers`、`timeout`、`responseBodyTimeout`、`withResponseMeta`、`retryFrequent`、`retryCount`、`retries`（透传 `fetchRetry`）、`agent`。
  - `withResponseMeta: true` 时返回 `{ data, response: { hasResponse, statusCode, parseError, responseText } }`；包装字段 `withResponseMeta/retryFrequent/retryCount/responseBodyTimeout` 在发请求前被删除（`work/evidence/decoded/api__temu__request.js#L227`）。
  - 普通模式返回 `JSON.parse(body)`；解析失败静默返回 `null`（`work/evidence/decoded/api__temu__request.js#L270-L279`）。
  - 读体超时默认 **30000ms**（`work/evidence/decoded/api__temu__request.js#L251`），底层超时抛 `code="RESPONSE_BODY_TIMEOUT"`（`work/evidence/decoded/utils__response.js#L78-L101`）。
- `executeValidResponse(path, opts)`（`work/evidence/decoded/api__temu__request.js#L289-L330`）= `execute()` + `validateResponse()`；业务失败抛异常，`withResponseMeta` 时把 `hasResponse/statusCode/responseParseError` 挂到异常对象上。
- `validateResponse(data, customMsg?)`（`work/evidence/decoded/api__temu__request.js#L331-L356`）判定顺序：
  1. `errorCode = data.errorCode ?? data.error_code ?? null`；`msg = customMsg || data.errorMsg || data.error_msg || data.message || "请求失败"`（`#L336`）
  2. `40001` → `AccountExpireError`（`#L337`）；`40002` → `TemRequestFrequentError`（`#L338`）
  3. `4000004 && msg.includes("Too many visitors")`（`#L339`）、`2000000 && msg.includes("Operation too frequent")`（`#L340`）、`4000000 && msg.includes("Network Timeout")`（`#L341`）→ `TemRequestFrequentError`
  4. 其他非空且 `!== 1000000` 的 `errorCode` → `Error(msg)` 且带 `error.errorCode`（`#L342-L347`）
  5. `data.success === false` → `Error(msg)`（`#L348`）
  6. 通过 → 返回原 `data`（**不自动取 `result`**；各模块自己 `.then(x => x.result)`）
  - 上述常量在解码产物中是十六进制算式（如 `#L337` 的 `0x1*-0xfda8+0x309a+0x1694f`），已按算式求值。

### 1.5 错误类型

| 类 | 文件 | 构造/消息 | 触发条件 | 证据指针 |
|---|---|---|---|---|
| `TemuAccountExpireError` | `api/temu/error/accountExpireError.js` | `super("账号cookie已过期")`、`name="TemuAccountExpireError"` | `errorCode===40001` | `work/evidence/decoded/api__temu__error__accountExpireError.js#L19-L27`、`work/evidence/decoded/api__temu__request.js#L337` |
| `TemRequestFrequentError` | `api/temu/error/temRequestFrequentError.js` | `constructor(msg="账号请求频繁")`、`name="TemRequestFrequentError"` | `errorCode ∈ {40002, 4000004("Too many visitors"), 2000000("Operation too frequent"), 4000000("Network Timeout")}` | `work/evidence/decoded/api__temu__error__temRequestFrequentError.js#L70-L78`、`work/evidence/decoded/api__temu__request.js#L338-L341` |
| 普通 `Error` | — | `msg` + `.errorCode` | 其他失败 `errorCode`；`success===false` | `work/evidence/decoded/api__temu__request.js#L342-L348` |

### 1.6 重试与限流（两层）

**第一层：网络层 `fetchRetry`（`utils/fetchRetry.js`）**

- 默认 `retries = 3`、`timeout = 30000ms`、`retryDelay = 500ms`，退避 `retryDelay * 2^attempt`（`work/evidence/decoded/utils__fetchRetry.js#L98-L138`，默认值 `#L99`，退避 `#L123`、`#L134`）。
- `shouldRetry`：网络码 `ECONNRESET/ETIMEDOUT/ESOCKETTIMEDOUT/ECONNREFUSED/EPIPE/ENOTFOUND/EAI_AGAIN`、`name==="AbortError"`、message 命中 `/socket hang up|ECONNRESET/i`；HTTP 状态 `500/502/503/504` 与 `429`（`work/evidence/decoded/utils__fetchRetry.js#L80-L97`）。
- `UnRetryError`（`exception/unRetryError`）显式禁止重试；超时抛 `Error("请求超时")`。
- 注入默认头 `User-Agent: Mozilla/5.0`、`Accept: */*`、`Connection: close`，调用方 headers 覆盖（`work/evidence/decoded/utils__fetchRetry.js#L115-L118`）。

**第二层：业务限流重试 `executeValidResponse`**

- 条件：`opts.retryFrequent !== false` 且异常是 `TemRequestFrequentError` 且 `retryCount < 3` → 记日志后 `setTimeout` **60000ms** 递归重试，`retryCount+1`（`work/evidence/decoded/api__temu__request.js#L306-L330`）。
- 唯一例外是 `product.create()`：显式传 `retryFrequent:false, retries:0, withResponseMeta:true, timeout:90000`（`work/evidence/decoded/api__temu__product.js#L167-L169`；`PRODUCT_CREATE_REQUEST_TIMEOUT` 见 `work/evidence/decoded/api__temu__product.js#L30`，算式求值 = 90000）。

### 1.7 聚合入口 `api/temu/index.js`

`TemuApi(account)` 只保存 `this.account`（`work/evidence/decoded/api__temu__index.js#L80-L86`）；`getRequest()` 返回 `TemuRequest.withAccount(this.account)`（`#L87-L90`）；15 个工厂方法各自 `new Temu<X>Api(this)`，其中 `ads(adsCookie)` 额外传 cookie（`#L118-L120`）。头部 require 共 16 个模块（15 个子 API + `request`）：`work/evidence/decoded/api__temu__index.js#L70`。

| 工厂 | 返回实例 | 源文件 | 证据指针 |
|---|---|---|---|
| `product()` | `TemuProductApi` | `api/temu/product.js` | `work/evidence/decoded/api__temu__index.js#L91-L93` |
| `material()` | `TemuMaterialApi` | `api/temu/material.js` | `work/evidence/decoded/api__temu__index.js#L94-L96` |
| `account()` | `TemuAccountApi` | `api/temu/account.js` | `work/evidence/decoded/api__temu__index.js#L97-L99` |
| `compliance()` | `TemuComplianceApi` | `api/temu/productCompliance.js` | `work/evidence/decoded/api__temu__index.js#L100-L102` |
| `qualification()` | `TemuProductQualificationApi` | `api/temu/productQualification.js` | `work/evidence/decoded/api__temu__index.js#L103-L105` |
| `livePhoto()` | `TemuProductLivePhotoApi` | `api/temu/productLivePhoto.js` | `work/evidence/decoded/api__temu__index.js#L106-L108` |
| `appeal()` | `TemuAppealApi` | `api/temu/appeal.js` | `work/evidence/decoded/api__temu__index.js#L109-L111` |
| `nuclearPrice()` | `TemuProductNuclearPriceApi` | `api/temu/productNuclearPrice.js` | `work/evidence/decoded/api__temu__index.js#L112-L114` |
| `priceAdjust()` | `TemuProductPriceAdjustApi` | `api/temu/productPriceAdjust.js` | `work/evidence/decoded/api__temu__index.js#L115-L117` |
| `ads(adsCookie)` | `TemuAdsApi` | `api/temu/ads.js` | `work/evidence/decoded/api__temu__index.js#L118-L120` |
| `activity()` | `TemuActivityApi` | `api/temu/activity.js` | `work/evidence/decoded/api__temu__index.js#L121-L123` |
| `sale()` | `TemuSaleApi` | `api/temu/sale.js` | `work/evidence/decoded/api__temu__index.js#L124-L126` |
| `suitProperty()` | `TemuSuitPropertyApi` | `api/temu/suitProperty.js` | `work/evidence/decoded/api__temu__index.js#L127-L129` |
| `flowAnalysis()` | `TemuFlowAnalysisApi` | `api/temu/flowAnalysis.js` | `work/evidence/decoded/api__temu__index.js#L130-L132` |
| `propertyTodo()` | `TemuPropertyTodoApi` | `api/temu/propertyTodo.js` | `work/evidence/decoded/api__temu__index.js#L133-L138` |

### 1.8 账号对象 `api/temu/lib/account.js`

| 成员 | 说明 | 证据指针 |
|---|---|---|
| `static buildMall(mallId)` | 用 `MallApi.getCookie(mallId)` 取 cookie 后构造 | `work/evidence/decoded/api__temu__lib__account.js#L29-L35` |
| `static buildByCookie(mallId, cookie)` | 直接构造 | `work/evidence/decoded/api__temu__lib__account.js#L36-L38` |
| `static buildByTask(task)` | `new TemuAccount(task.mallThirdId, task.cookie, task.mallType)`，有 `task.proxy` 则 `withProxy` | `work/evidence/decoded/api__temu__lib__account.js#L39-L46` |
| `static buildByCustom(mallId, cookie, proxy=false, type=0)` | 构造并 `withProxy(proxy)` | `work/evidence/decoded/api__temu__lib__account.js#L47-L53` |
| `constructor(mallId, cookie, type=0)` | 字段 `mallId/cookie/type`（`type` 参与 semi 路径选择） | `work/evidence/decoded/api__temu__lib__account.js#L54-L60` |
| `withProxy(proxy)` | 设置 `this.proxy` | `work/evidence/decoded/api__temu__lib__account.js#L61-L67` |

---

## 2. `api/temu/request.js` — `TemuRequest`（传输核心）

- 类：`TemuRequest`（`work/evidence/decoded/api__temu__request.js#L94`）；其他全部模块都通过它发请求。
- 实例字段默认值：`isValidLogin=true`、`baseUrl="https://agentseller.temu.com"`、`baseUrlType=1`、`isAntiContent=false`、`maxRetry=2`、`referer` 空串、`isNeedCookie=false`、`proxy=false`（`work/evidence/decoded/api__temu__request.js#L95-L102`；`maxRetry` 算式求值 = 2，但 `execute()` 未使用它）。
- 静态工厂 = `new TemuRequest().withMallId(account.mallId).withCookie(account.cookie).withAccount(account).withProxy(account.proxy)`（`work/evidence/decoded/api__temu__request.js#L103-L109`）。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuRequest.withAccount(account) [static]` | - | - | account:{mallId,cookie,proxy} | - | TemuRequest 实例（new TemuRequest().withMallId().withCookie().withAccount().withProxy()） | `work/evidence/decoded/api__temu__request.js#L103-L109` |
| `withAccount(account)` | - | - | 账号对象 | - | this（this.account=account） | `work/evidence/decoded/api__temu__request.js#L110-L116` |
| `withCookie(cookie)` | - | - | cookie 字符串 | - | this（this.cookie） | `work/evidence/decoded/api__temu__request.js#L117-L120` |
| `withAdsCookie(adsCookie)` | - | - | 广告站 cookie | - | this（this.adsCookie） | `work/evidence/decoded/api__temu__request.js#L121-L127` |
| `withMallId(mallId)` | - | - | 店铺 id | - | this（this.mallId） | `work/evidence/decoded/api__temu__request.js#L128-L134` |
| `withGlobalBaseUrl()` | - | https://agentseller.temu.com | 无 | - | this（baseUrl=agentseller.temu.com, baseUrlType=1） | `work/evidence/decoded/api__temu__request.js#L135-L141` |
| `withChinaSiteBaseUrl()` | - | https://seller.kuajingmaihuo.com | 无 | - | this（baseUrl=seller.kuajingmaihuo.com, baseUrlType=2） | `work/evidence/decoded/api__temu__request.js#L142-L148` |
| `withAdSiteBaseUrl()` | - | https://ads.temu.com | 无 | - | this（baseUrl=ads.temu.com, baseUrlType=3） | `work/evidence/decoded/api__temu__request.js#L149-L155` |
| `withNoLogin()` | - | - | 无 | - | this（isValidLogin=false） | `work/evidence/decoded/api__temu__request.js#L156-L162` |
| `withNeedCookie()` | - | - | 无 | - | this（isNeedCookie=true） | `work/evidence/decoded/api__temu__request.js#L163-L169` |
| `withReferer(referer)` | - | - | referer URL | - | this（this.referer） | `work/evidence/decoded/api__temu__request.js#L170-L173` |
| `withRetry(maxRetry)` | - | - | 次数 | - | this（this.maxRetry） | `work/evidence/decoded/api__temu__request.js#L174-L180` |
| `withAntiContent()` | - | - | 无 | - | this（isAntiContent=true） | `work/evidence/decoded/api__temu__request.js#L181-L184` |
| `withProxy(proxy)` | - | - | URL 字符串或 {ip,port,user?,pass?} | - | this（this.proxy） | `work/evidence/decoded/api__temu__request.js#L185-L201` |
| `execute(path, opts)` | - | 运行时 URL = this.baseUrl + path | opts:{method,body,headers,timeout,responseBodyTimeout,withResponseMeta,retryFrequent,retryCount,retries,agent} | 调用方传入（本仓均为 JSON.stringify 对象；material.uploadProductImage 为 FormData） | Object/null；withResponseMeta 时 {data,response:{hasResponse,statusCode,parseError,responseText}}；isNeedCookie 时响应体附加 _cookie | `work/evidence/decoded/api__temu__request.js#L202-L288`、`work/evidence/decoded/api__temu__request.js#L212-228` |
| `executeValidResponse(path, opts)` | - | 运行时 URL = this.baseUrl + path | 同 execute | 同 execute | 校验通过的原始响应对象（不自动取 result）；withResponseMeta 时 {data,response} | `work/evidence/decoded/api__temu__request.js#L289-L330`、`work/evidence/decoded/api__temu__request.js#L306-330` |
| `validateResponse(data, customMsg="")` | - | - | 响应体 + 自定义错误文案 | - | 原样返回 data；否则抛异常 | `work/evidence/decoded/api__temu__request.js#L331-L356`、`work/evidence/decoded/api__temu__request.js#L337-348` |

## 3. 18 个顶层业务模块

### 3.1 `api/temu/account.js` — `TemuAccountApi`

类 `TemuAccountApi`（`work/evidence/decoded/api__temu__account.js#L79`），构造只存 `this.api`；登录链路 = 中国站 `userinfo()/obtainCode()` → 国际站 `loginByCode`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuAccountApi.login(accountCookie, proxy=false, onProgress) [static]` | POST | /api/seller/auth/loginByCode | accountCookie, proxy, onProgress 回调 | {code, confirm:false, targetUniqueId}（code 来自中国站 obtainCode()；targetUniqueId 来自中国站 userinfo().companyList[0].malInfoList[0].uniqueId） | _cookie 字符串；缺 _cookie 抛 Error("国际站未返回登录凭据，请检查账号状态后重试")；取不到店铺 id 抛 Error("获取店铺ID失败") | `work/evidence/decoded/api__temu__account.js#L87-L113`、`work/evidence/decoded/api__temu__account.js#L104` |
| `TemuAccountApi.userinfo()` | POST | /api/seller/auth/userInfo | 无 | {} | 未取 result，返回原始校验响应对象 | `work/evidence/decoded/api__temu__account.js#L114-L125`、`work/evidence/decoded/api__temu__account.js#L118` |
| `TemuAccountApi.isLogin()` | - | - | 无 | - | true / false（异常被吞掉） | `work/evidence/decoded/api__temu__account.js#L126-L138` |

### 3.2 `api/temu/accountChinaSite.js` — `TemuAccountChinaSiteApi`

类 `TemuAccountChinaSiteApi`（`work/evidence/decoded/api__temu__accountChinaSite.js#L79`），构造 `(chinaSiteCookie, proxy=false)`；本模块自己选中国站 host。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuAccountChinaSiteApi(chinaSiteCookie, proxy=false) constructor` | - | - | chinaSiteCookie, proxy | - | this.{chinaSiteCookie,proxy} | `work/evidence/decoded/api__temu__accountChinaSite.js#L80-L86` |
| `getEncryptPassword(password, publicKey)` | - | - | 明文密码, PEM 公钥 | - | base64(RSA_PKCS1 加密结果) | `work/evidence/decoded/api__temu__accountChinaSite.js#L87-L96` |
| `formatPublicKeyToPem(publicKey)` | - | - | base64 公钥体 | - | PEM 字符串（每 64 字符换行） | `work/evidence/decoded/api__temu__accountChinaSite.js#L97-L106` |
| `getRequest()` | - | https://seller.kuajingmaihuo.com | 无 | - | TemuRequest（withChinaSiteBaseUrl + withCookie(this.chinaSiteCookie) [+withProxy]） | `work/evidence/decoded/api__temu__accountChinaSite.js#L107-L114` |
| `TemuAccountChinaSiteApi.login(loginName, password) [static]` | POST | /bg/quiet/api/mms/key/login 然后 /bg/quiet/api/mms/login | loginName, password | ① {} → 取 result.publicKey ② {loginName, encryptPassword, keyVersion:1} | 无返回值，仅 console.log("loginData")/console.log("cookie") | `work/evidence/decoded/api__temu__accountChinaSite.js#L115-L136`、`work/evidence/decoded/api__temu__accountChinaSite.js#L119` |
| `TemuAccountChinaSiteApi.userinfo()` | POST | /bg/quiet/api/mms/userInfo | 无 | {} | result | `work/evidence/decoded/api__temu__accountChinaSite.js#L137-L148`、`work/evidence/decoded/api__temu__accountChinaSite.js#L141` |
| `TemuAccountChinaSiteApi.isLogin()` | - | - | 无 | - | true / false | `work/evidence/decoded/api__temu__accountChinaSite.js#L149-L161` |
| `TemuAccountChinaSiteApi.obtainCode()` | POST | /bg/quiet/api/auth/obtainCode | 无 | {redirectUrl:"https://agentseller.temu.com/main/authentication"} | result.code | `work/evidence/decoded/api__temu__accountChinaSite.js#L162-L174`、`work/evidence/decoded/api__temu__accountChinaSite.js#L166` |

### 3.3 `api/temu/activity.js` — `TemuActivityApi`

类 `TemuActivityApi`（`work/evidence/decoded/api__temu__activity.js#L70`），链 `api.getRequest().withGlobalBaseUrl()`；`account.type === 1` 时切到 semi（半托管）路径。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuActivityApi.pageMatchGoods(activityType, activityThematicId=null, searchScrollContext=null)` | POST | /api/kiana/gamblers/marketing/enroll/scroll/match；account.type===1 时 /api/kiana/gamblers/marketing/enroll/semi/scroll/match | activityType, activityThematicId, searchScrollContext | {activityType, rowCount:50, productSkcExtCodes:[], [activityThematicId], [searchScrollContext]} | result | `work/evidence/decoded/api__temu__activity.js#L78-L94`、`work/evidence/decoded/api__temu__activity.js#L90` |
| `TemuActivityApi.pageEnrollRecord(pageNo=1, pageSize=40)` | POST | /api/kiana/gamblers/marketing/enroll/list | pageNo, pageSize | {pageNo, pageSize} | result | `work/evidence/decoded/api__temu__activity.js#L95-L107`、`work/evidence/decoded/api__temu__activity.js#L100` |
| `TemuActivityApi.cancelEnrollRecord(enrollIds, cancelReason="申报错了")` | POST | /api/kiana/gamblers/marketing/enroll/cancel | enrollIds, cancelReason | {enrollIds, cancelReason} | result | `work/evidence/decoded/api__temu__activity.js#L108-L120`、`work/evidence/decoded/api__temu__activity.js#L113` |
| `TemuActivityApi.enrollActivity(activityType, activityThematicId=null, productList=[])` | POST | /api/kiana/gamblers/marketing/enroll/submit；account.type===1 时 /api/kiana/gamblers/marketing/enroll/semi/submit | activityType, activityThematicId, productList | {activityType, productList, [activityThematicId]} | result | `work/evidence/decoded/api__temu__activity.js#L121-L136`、`work/evidence/decoded/api__temu__activity.js#L132` |

### 3.4 `api/temu/ads.js` — `TemuAdsApi`

类 `TemuAdsApi`（`work/evidence/decoded/api__temu__ads.js#L19`），链固定 `api.getRequest().withAdSiteBaseUrl().withAdsCookie(this.adsCookie)`；见 §7 卡住项。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuAdsApi.page(params={page_number:1,page_size:10,search_id:null,search:null,group:null,site_id:null,status:1})` | POST | /api/v1/coconut/ad/ads_detail | params（status/group/site_id/search/search_id/page_number/page_size） | {ad_status（status 为数组则原样；status===1→[8]；status===2→[7,1,5,2,3,0,6,14,15]）, start_time=今天00:00:00.000, end_time=今天23:59:59.999, [ad_group_list], [selected_site_id_list], page_number, page_size, ad_advice_types:[], specific_query_info, sort_by:0, sort_type:"desc", need_calculate_goods_summary:true, list_id, columns_type:0, selected_roas_type:1, filter_cooperative_ad_type:0, ad_phase:-1} | {...result, total, has_more, list}（list 由 result.ads_detail 改名并删除 ads_detail）；列表非空时按 goods_id 调 queryAdInvestmentReturnRate 并回填每项 rate | `work/evidence/decoded/api__temu__ads.js#L27-L67`、`work/evidence/decoded/api__temu__ads.js#L48` |
| `TemuAdsApi.pageCanCreateProducts({searchId, page=1, search="", site_id=null, category_id=null})` | POST | /api/v1/coconut/ad/query_mall_goods_list | searchId, page, search, site_id, category_id | {page_number, page_size:20, is_gray:false, list_id, [search_text], [selected_site_id], [selected_category_id]} | {...result, total, has_more, page_number, list}（goods_info_list 改名）；补 rate 同上 | `work/evidence/decoded/api__temu__ads.js#L68-L102`、`work/evidence/decoded/api__temu__ads.js#L82` |
| `TemuAdsApi.queryAdInvestmentReturnRate(goodsIds)` | POST | /api/v1/coconut/pred/getBid | goodsIds 数组 | {goods_info_list:[{goods_id}]} | result | `work/evidence/decoded/api__temu__ads.js#L103-L118`、`work/evidence/decoded/api__temu__ads.js#L114` |
| `TemuAdsApi.create(createAdReqs)` | POST | /api/v1/coconut/ad/create_ads/create | createAdReqs | {create_ad_reqs: createAdReqs} | 原始校验响应（未取 result） | `work/evidence/decoded/api__temu__ads.js#L119-L131`、`work/evidence/decoded/api__temu__ads.js#L124` |
| `TemuAdsApi.update(modifyAdDtos)` | POST | /api/v1/coconut/ad/modify_ads | modifyAdDtos | {modify_ad_dtos} | 原始校验响应 | `work/evidence/decoded/api__temu__ads.js#L132-L144`、`work/evidence/decoded/api__temu__ads.js#L137` |
| `TemuAdsApi.updateFastStart(fastStartGoodsList)` | POST | /api/v1/coconut/fast_start/fast_start_modify | fastStartGoodsList | {fast_start_goods_list} | 原始校验响应 | `work/evidence/decoded/api__temu__ads.js#L145-L157`、`work/evidence/decoded/api__temu__ads.js#L150` |
| `TemuAdsApi.updateGroup(goodsIds, targetGroup)` | POST | /api/v1/coconut/ad/modify_ad_group | goodsIds, targetGroup | {status:2, target_group, modify_list:[{goods_id}]} | 原始校验响应 | `work/evidence/decoded/api__temu__ads.js#L158-L173`、`work/evidence/decoded/api__temu__ads.js#L169` |

### 3.5 `api/temu/appeal.js` — `TemuAppealApi`

类 `TemuAppealApi`（`work/evidence/decoded/api__temu__appeal.js#L78`），链 `api.getRequest().withGlobalBaseUrl()`；四个方法都不取 `result`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuAppealApi.queryProductSkcBasicInfo(productSkcId, toolId=<解出为大整数>)` | POST | /api/kiana/marvel-supplier/api/ultraman/chat/reception/queryProductSkcBasicInfo | productSkcId, toolId | {productSkcId, toolId} | 原始校验响应（未取 result） | `work/evidence/decoded/api__temu__appeal.js#L86-L98`、`work/evidence/decoded/api__temu__appeal.js#L91` |
| `TemuAppealApi.queryMessage(msgId="")` | POST | /bg/cute/api/merchantService/chat/queryMessage | msgId | {msgId, direction:2, limit:20} | 原始校验响应 | `work/evidence/decoded/api__temu__appeal.js#L99-L111`、`work/evidence/decoded/api__temu__appeal.js#L104` |
| `TemuAppealApi.sendMessage(contentType, content)` | POST | /bg/cute/api/merchantService/chat/sendMessage | contentType, content | {contentType, content} | 原始校验响应 | `work/evidence/decoded/api__temu__appeal.js#L112-L124`、`work/evidence/decoded/api__temu__appeal.js#L117` |
| `TemuAppealApi.productRemoved(productId, productSkcId, offSaleType=2001, reason="无")` | POST | /visage-agent-seller/product/skc/batch/change/sale/status | productId, productSkcId, offSaleType, reason | {mmsOffSaleProductReqList:[{productId, productSkcId, saleStatus:0, offSaleType, reason}]} | 原始校验响应 | `work/evidence/decoded/api__temu__appeal.js#L125-L140`、`work/evidence/decoded/api__temu__appeal.js#L130` |

### 3.6 `api/temu/flowAnalysis.js` — `TemuFlowAnalysisApi`

类 `TemuFlowAnalysisApi`（`work/evidence/decoded/api__temu__flowAnalysis.js#L78`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuFlowAnalysisApi.goodsList(params={})` | POST | /api/seller/full/flow/analysis/goods/list | params 原样 | params 原样 | result | `work/evidence/decoded/api__temu__flowAnalysis.js#L86-L97`、`work/evidence/decoded/api__temu__flowAnalysis.js#L93` |
| `TemuFlowAnalysisApi.halfManagedList(params={})` | POST | /api/flow/analysis/list | params 原样 | params 原样 | result | `work/evidence/decoded/api__temu__flowAnalysis.js#L98-L109`、`work/evidence/decoded/api__temu__flowAnalysis.js#L105` |

### 3.7 `api/temu/index.js` — `TemuApi`

聚合入口，见 §1.7；成员级证据：`constructor` `work/evidence/decoded/api__temu__index.js#L80-L86`、`getRequest` `#L87-L90`、15 个工厂 `#L91-L138`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuApi(account) constructor` | - | - | account（TemuAccount 实例） | - | this.account | `work/evidence/decoded/api__temu__index.js#L80-L86` |
| `getRequest()` | - | - | 无 | - | TemuRequest.withAccount(this.account) | `work/evidence/decoded/api__temu__index.js#L87-L90` |
| `product()` | - | - | 无 | - | new TemuProductApi(this) | `work/evidence/decoded/api__temu__index.js#L91-L93` |
| `material()` | - | - | 无 | - | new TemuMaterialApi(this) | `work/evidence/decoded/api__temu__index.js#L94-L96` |
| `account()` | - | - | 无 | - | new TemuAccountApi(this) | `work/evidence/decoded/api__temu__index.js#L97-L99` |
| `compliance()` | - | - | 无 | - | new TemuComplianceApi(this) | `work/evidence/decoded/api__temu__index.js#L100-L102` |
| `qualification()` | - | - | 无 | - | new TemuProductQualificationApi(this) | `work/evidence/decoded/api__temu__index.js#L103-L105` |
| `livePhoto()` | - | - | 无 | - | new TemuProductLivePhotoApi(this) | `work/evidence/decoded/api__temu__index.js#L106-L108` |
| `appeal()` | - | - | 无 | - | new TemuAppealApi(this) | `work/evidence/decoded/api__temu__index.js#L109-L111` |
| `nuclearPrice()` | - | - | 无 | - | new TemuProductNuclearPriceApi(this) | `work/evidence/decoded/api__temu__index.js#L112-L114` |
| `priceAdjust()` | - | - | 无 | - | new TemuProductPriceAdjustApi(this) | `work/evidence/decoded/api__temu__index.js#L115-L117` |
| `ads(adsCookie)` | - | - | adsCookie | - | new TemuAdsApi(this, adsCookie) | `work/evidence/decoded/api__temu__index.js#L118-L120` |
| `activity()` | - | - | 无 | - | new TemuActivityApi(this) | `work/evidence/decoded/api__temu__index.js#L121-L123` |
| `sale()` | - | - | 无 | - | new TemuSaleApi(this) | `work/evidence/decoded/api__temu__index.js#L124-L126` |
| `suitProperty()` | - | - | 无 | - | new TemuSuitPropertyApi(this) | `work/evidence/decoded/api__temu__index.js#L127-L129` |
| `flowAnalysis()` | - | - | 无 | - | new TemuFlowAnalysisApi(this) | `work/evidence/decoded/api__temu__index.js#L130-L132` |
| `propertyTodo()` | - | - | 无 | - | new TemuPropertyTodoApi(this) | `work/evidence/decoded/api__temu__index.js#L133-L138` |

### 3.8 `api/temu/lib/account.js` — `TemuAccount`

账号对象构造器，见 §1.8（6 个成员，无 HTTP）。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuAccount.buildMall(mallId) [static]` | - | - | mallId | - | TemuAccount 实例（cookie 来自 MallApi.getCookie(mallId)） | `work/evidence/decoded/api__temu__lib__account.js#L29-L35` |
| `TemuAccount.buildByCookie(mallId, cookie) [static]` | - | - | mallId, cookie | - | TemuAccount 实例 | `work/evidence/decoded/api__temu__lib__account.js#L36-L38` |
| `TemuAccount.buildByTask(task) [static]` | - | - | task:{mallThirdId,cookie,mallType,proxy?} | - | TemuAccount 实例（type=task.mallType） | `work/evidence/decoded/api__temu__lib__account.js#L39-L46` |
| `TemuAccount.buildByCustom(mallId, cookie, proxy=false, type=0) [static]` | - | - | mallId, cookie, proxy, type | - | TemuAccount 实例 | `work/evidence/decoded/api__temu__lib__account.js#L47-L53` |
| `TemuAccount(mallId, cookie, type=0) constructor` | - | - | mallId, cookie, type | - | this.{mallId,cookie,type} | `work/evidence/decoded/api__temu__lib__account.js#L54-L60` |
| `withProxy(proxy)` | - | - | proxy | - | this（this.proxy） | `work/evidence/decoded/api__temu__lib__account.js#L61-L67` |

### 3.9 `api/temu/material.js` — `TemuMaterialApi`

类 `TemuMaterialApi`（`work/evidence/decoded/api__temu__material.js#L79`），链 `api.getRequest().withGlobalBaseUrl()`；依赖 `crypto/fs/path/form-data`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuMaterialApi.createUploadTask(filePaths)` | POST | /phoenix-mms/material/create | 本地文件路径数组（逐文件算 md5） | {folderId:0, createDetailList:[{materialType:1, materialMd5, materialName}]} | result.responseDetailList.map(x=>({...x, imagePath: 本地路径})) | `work/evidence/decoded/api__temu__material.js#L87-L116`、`work/evidence/decoded/api__temu__material.js#L102` |
| `TemuMaterialApi.getUploadSignature(tag)` | POST | /general_auth/get_signature?sdk_version=js-0.0.49&tag_name=<tag>&scene_id=agent-seller | tag | {bucket_tag: tag} | 校验响应的 signature 字段（未取 result） | `work/evidence/decoded/api__temu__material.js#L117-L133`、`work/evidence/decoded/api__temu__material.js#L122` |
| `TemuMaterialApi.uploadProductImage(imagePath, tag="product-material-tag")` | POST | /api/galerie/v3/store_image?sdk_version=js-0.0.49&tag_name=<tag> | imagePath, tag | FormData：url_width_height="true"、upload_sign=<signature>、image=<文件流>；headers=form.getHeaders() | 原始校验响应对象 | `work/evidence/decoded/api__temu__material.js#L134-L148`、`work/evidence/decoded/api__temu__material.js#L144` |
| `TemuMaterialApi.editProductImage({id, materialName, materialType, uploadStatus, url})` | POST | /phoenix-mms/material/edit | 解构对象 {id, materialName, materialType, uploadStatus, url} | {id, url, materialName, uploadStatus, materialType} | result.imgUrl | `work/evidence/decoded/api__temu__material.js#L149-L164`、`work/evidence/decoded/api__temu__material.js#L157` |
| `TemuMaterialApi.findById(materialIds)` | POST | /phoenix-mms/material/pageQuery | materialIds（或数组） | {pageInfo:{pageNo:1,pageSize:50}, uploadStatusList:[3], materialIdList:Array.isArray()?入参:[入参], folderId:0, materialTypeList:[1], notContainProcessingTagList:[1], lteProportionTwoToOne:true, gteProportionOneToTwo:true} | result.materialList | `work/evidence/decoded/api__temu__material.js#L165-L180`、`work/evidence/decoded/api__temu__material.js#L170` |
| `TemuMaterialApi.imageCrop(url, width=1340, height=1340, dx=0, dy=225)` | POST | /temu-avi/image-crop | url, width, height, dx, dy | {url, cutConfig:{width,height,dx,dy}, extendConfig:{maxSize:"2m"}} | result.url | `work/evidence/decoded/api__temu__material.js#L181-L198`、`work/evidence/decoded/api__temu__material.js#L186` |
| `TemuMaterialApi.querySuggestSkcColorImage(catId, imageUrl)` | POST | /visage-agent-seller/product/image/querySuggestSkcColorImage | catId, imageUrl | {catId, colorImageReq:[{originImageUrl, rgba:{r:255,g:0,b:0,a:1}}]} | result.colorImageList[0].colorImageUrl | `work/evidence/decoded/api__temu__material.js#L199-L216`、`work/evidence/decoded/api__temu__material.js#L204` |

### 3.10 `api/temu/product.js` — `TemuProductApi`

类 `TemuProductApi`（`work/evidence/decoded/api__temu__product.js#L82`），模块级常量 `PRODUCT_CREATE_REQUEST_TIMEOUT = 90000`（`#L30`）。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductApi.draftAdd(catId)` | POST | /visage-agent-seller/product/draft/add | catId | {catId} | result.productDraftId | `work/evidence/decoded/api__temu__product.js#L90-L102`、`work/evidence/decoded/api__temu__product.js#L94` |
| `TemuProductApi.page(params)` | POST | /visage-agent-seller/product/skc/pageQuery | params 原样 | params 原样 | result | `work/evidence/decoded/api__temu__product.js#L103-L112`、`work/evidence/decoded/api__temu__product.js#L107` |
| `TemuProductApi.pageByProductId(productId)` | POST | /visage-agent-seller/product/skc/pageQuery | productId | {page:1, pageSize:20, productIds:[productId]} | result.pageItems[0] | `work/evidence/decoded/api__temu__product.js#L113-L125`、`work/evidence/decoded/api__temu__product.js#L117` |
| `TemuProductApi.info(productId)` | POST | /visage-agent-seller/product/query | productId | {productId} | result；异常 message 含 "无权访问" 时改写为 "当前商品或模板疑似已被删除" 后重抛 | `work/evidence/decoded/api__temu__product.js#L126-L145`、`work/evidence/decoded/api__temu__product.js#L132` |
| `TemuProductApi.draftSave(payload)` | POST | /visage-agent-seller/product/draft/save | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__product.js#L146-L162`、`work/evidence/decoded/api__temu__product.js#L154` |
| `TemuProductApi.create(payload)` | POST | /visage-agent-seller/product/add | payload 原样 | payload 原样；opts {retries:0, retryFrequent:false, withResponseMeta:true, timeout:90000} | data.result.productId；缺失时抛 Error("接口未返回商品ID")（parseError 时 "接口返回数据异常"）并附 hasResponse/statusCode/responseParseError | `work/evidence/decoded/api__temu__product.js#L163-L181`、`work/evidence/decoded/api__temu__product.js#L167-L169` |
| `TemuProductApi.queryOrSaveSpec(parentSpecId, specName)` | POST | /anniston-agent-seller/sku/spec/byName/queryOrAdd | parentSpecId, specName | {parentSpecId, specName} | result.specId | `work/evidence/decoded/api__temu__product.js#L182-L201`、`work/evidence/decoded/api__temu__product.js#L190` |
| `TemuProductApi.cloneSizeSpec(catId, businessId)` | POST | ① /anniston-agent-seller/sizespec/query ② /anniston-agent-seller/sizespec/createSizeSpec | catId, businessId | ① {businessId, reusable:false}；② {content:vo.contentVO, catId, classId:vo.<未解出成员>, name:vo.name, reusable:false, ext:vo.ext, productCreateTime:null} | ① result.sizeSpecDataVO；② result.businessId | `work/evidence/decoded/api__temu__product.js#L202-L234`、`work/evidence/decoded/api__temu__product.js#L212-L234` |
| `TemuProductApi.queryCategoryTemplateProperties(catId)` | POST | /anniston-agent-seller/category/template/query | catId | {catId, langList:["en"]} | result.properties | `work/evidence/decoded/api__temu__product.js#L235-L254`、`work/evidence/decoded/api__temu__product.js#L243` |
| `TemuProductApi.editStock(productId, stockChangeList)` | POST | /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock | productId, stockChangeList | {productId, skcVirtualStockChangeDTOList: stockChangeList} | result | `work/evidence/decoded/api__temu__product.js#L255-L274`、`work/evidence/decoded/api__temu__product.js#L263` |

### 3.11 `api/temu/productCompliance.js` — `TemuProductComplianceApi`

类 `TemuProductComplianceApi`（`work/evidence/decoded/api__temu__productCompliance.js#L78`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductComplianceApi.page(params={page_num:1,page_size:10})` | POST | /ms/bg-flux-ms/compliance_property/page_query | params | {page_num:1, page_size:10, type:2, ...params} | result | `work/evidence/decoded/api__temu__productCompliance.js#L83-L98`、`work/evidence/decoded/api__temu__productCompliance.js#L91` |
| `TemuProductComplianceApi.pageInfo(spuId)` | - | - | spuId | 内部 page({spu_id_list:[spuId]}) | data[0] | `work/evidence/decoded/api__temu__productCompliance.js#L99-L108` |
| `TemuProductComplianceApi.detail(goodsId, spuId, waitTaskList)` | POST | /ms/bg-flux-ms/compliance_property/query_detail | goodsId, spuId, waitTaskList | {goods_id, spu_id, wait_task_list} | result | `work/evidence/decoded/api__temu__productCompliance.js#L109-L121`、`work/evidence/decoded/api__temu__productCompliance.js#L114` |
| `TemuProductComplianceApi.updateByTemplate(templateData, taskInfo)` | POST | /ms/bg-flux-ms/compliance_property/edit_compliance | templateData（用户填写的模板）, taskInfo（含 goods_id/spu_id/wait_task_dtolist/cat_id/sku_info_list） | {cat_id, spu_id, group_sku_by_same_info:true, goods_id, template_edit_request_list:[按 task_type 合并 sku_multi_detail / sku_group_multi_detail_list / properties / rep_detail_list(仅 default_select) / reject_reason_list / images / input_text]} | result | `work/evidence/decoded/api__temu__productCompliance.js#L122-L222`、`work/evidence/decoded/api__temu__productCompliance.js#L141` |

### 3.12 `api/temu/productLivePhoto.js` — `TemuProductLivePhotoApi`

类 `TemuProductLivePhotoApi`（`work/evidence/decoded/api__temu__productLivePhoto.js#L78`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductLivePhotoApi.page(params={page:1,page_size:10})` | POST | /api/flash/real_picture/list | params | {page:1, page_size:10, ...params} | result | `work/evidence/decoded/api__temu__productLivePhoto.js#L83-L98`、`work/evidence/decoded/api__temu__productLivePhoto.js#L91` |
| `TemuProductLivePhotoApi.pageInfo(spuId)` | - | - | spuId | 内部 page({spu_id_list:[spuId]}) | items[0] | `work/evidence/decoded/api__temu__productLivePhoto.js#L99-L108` |
| `TemuProductLivePhotoApi.updateByTemplate(positionDetailData, taskInfo)` | POST | /api/flash/real_picture/upload_new | positionDetailData, taskInfo（spu_id/goods_id/sku_info） | {confirm_type:4, spu_id, goods_id, real_picture_info_list:[{position:1, is_same_sku, sku_photo_info_list:[{sku_id,image_list}]}, {position:2, ...}]} | result | `work/evidence/decoded/api__temu__productLivePhoto.js#L109-L134`、`work/evidence/decoded/api__temu__productLivePhoto.js#L115` |

### 3.13 `api/temu/productNuclearPrice.js` — `TemuProductNuclearPriceApi`

类 `TemuProductNuclearPriceApi`（`work/evidence/decoded/api__temu__productNuclearPrice.js#L70`），链 `api.getRequest().withGlobalBaseUrl()`（`batchJit` 处方法名未解出，见 §6 C-3）。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductNuclearPriceApi.page(params={pageNum:1,pageSize:10,leafCatIdList:[],priceReviewStatusList:[1],secondarySelectStatusList:[7],supplierTodoTypeList:[]})` | POST | /api/kiana/mms/robin/searchForChainSupplier | params | params 原样（默认值见左） | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L75-L87`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L83` |
| `TemuProductNuclearPriceApi.pageForSemiSupplier(params={pageNum:1,pageSize:10,leafCatIdList:[],priceReviewStatusList:[1],secondarySelectStatusList:[7],supplierTodoTypeList:[]})` | POST | /api/kiana/mms/robin/searchForSemiSupplier | params | params 原样 | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L88-L100`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L96` |
| `TemuProductNuclearPriceApi.submitPrice(payload)` | POST | /api/kiana/mms/magneto/price/bargain-no-bom | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L101-L110`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L106` |
| `TemuProductNuclearPriceApi.submitPriceForSemiSupplier(payload)` | POST | /api/kiana/magnus/mms/price/bargain-no-bom/batch | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L111-L120`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L116` |
| `TemuProductNuclearPriceApi.rejectPrice(priceOrderId)` | POST | /api/kiana/mms/magneto/api/price-review-order/no-bom/review | priceOrderId | {priceOrderId} | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L121-L133`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L126` |
| `TemuProductNuclearPriceApi.batchPrice(params={items:[],rejectOrderIdList:[]})` | POST | /api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click | params | params 原样 | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L134-L146`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L142` |
| `TemuProductNuclearPriceApi.batchConfirm(supplierConfirmReqList)` | POST | /bg-brando-mms/goods/batchSupplierConfirm | supplierConfirmReqList | {supplierConfirmReqList} | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L147-L159`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L152` |
| `TemuProductNuclearPriceApi.batchJit(productSkcSubSellModeReqList)` | POST | /visage-agent-seller/product/skc/batchOpenJit | productSkcSubSellModeReqList | {productSkcSubSellModeReqList} | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L160-L172`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L165` |
| `TemuProductNuclearPriceApi.batchCloseJit(productSkcIdList)` | POST | /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit | productSkcIdList | {productSkcIdList} | result | `work/evidence/decoded/api__temu__productNuclearPrice.js#L173-L185`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L178` |
| `TemuProductNuclearPriceApi.getSuggestSupplyPrice(orderId)` | POST | /api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query | orderId | {orderIds:[orderId]} | result.priceReviewItemList[0] | `work/evidence/decoded/api__temu__productNuclearPrice.js#L186-L198`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L191` |

### 3.14 `api/temu/productPriceAdjust.js` — `TemuProductPriceAdjustApi`

类 `TemuProductPriceAdjustApi`（`work/evidence/decoded/api__temu__productPriceAdjust.js#L70`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductPriceAdjustApi.page(params={pageInfo:{pageSize:100,pageNo:1}})` | POST | /api/kiana/mms/magneto/price-adjust/page-query | params | params 原样 | result | `work/evidence/decoded/api__temu__productPriceAdjust.js#L75-L89`、`work/evidence/decoded/api__temu__productPriceAdjust.js#L85` |
| `TemuProductPriceAdjustApi.batchRejectPrice(adjustIds, reason)` | POST | /api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust | adjustIds, reason | {adjustList:[{adjustId, result:2, reason}]} | result | `work/evidence/decoded/api__temu__productPriceAdjust.js#L90-L105`、`work/evidence/decoded/api__temu__productPriceAdjust.js#L95` |
| `TemuProductPriceAdjustApi.batchQueryPrice(supplierId, productIds)` | POST | /api/kiana/mms/magneto/price-adjust/product-adjust-query | supplierId, productIds | {items:[{productId, supplierId:parseInt(supplierId)}]} | result | `work/evidence/decoded/api__temu__productPriceAdjust.js#L106-L121`、`work/evidence/decoded/api__temu__productPriceAdjust.js#L111` |
| `TemuProductPriceAdjustApi.batchAdjust(payload)` | POST | /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__productPriceAdjust.js#L122-L131`、`work/evidence/decoded/api__temu__productPriceAdjust.js#L127` |

### 3.15 `api/temu/productQualification.js` — `TemuProductQualificationApi`

类 `TemuProductQualificationApi`（`work/evidence/decoded/api__temu__productQualification.js#L70`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuProductQualificationApi.page(params={page:1,page_size:10})` | POST | /mms/arbok/product_cert/query/list | params | {page:1, page_size:10, ...params} | result | `work/evidence/decoded/api__temu__productQualification.js#L75-L90`、`work/evidence/decoded/api__temu__productQualification.js#L83` |
| `TemuProductQualificationApi.pageInfo(productId)` | - | - | productId | 内部 page({product_ids:[productId]}) | product_with_cert_list[0] | `work/evidence/decoded/api__temu__productQualification.js#L91-L100` |
| `TemuProductQualificationApi.certDetail(productId, certType)` | POST | /mms/arbok/product_cert/query/detail | productId, certType | {product_id, cert_type} | result | `work/evidence/decoded/api__temu__productQualification.js#L101-L113`、`work/evidence/decoded/api__temu__productQualification.js#L106` |
| `TemuProductQualificationApi.updateByTemplate(templateInfo, taskInfo)` | - | - | templateInfo, taskInfo | 遍历 templateInfo.product_cert_info_list，仅 upload_status===6 的项：certDetail() → {productId, realPictures:[{imageUrl}], extendedInfo:{hitUploadGray,hitNewDocGray,hitFrDocGray,hitUploadMultiAuthCodesGray,hitUploadMultiLanguageGary}, productCatCertReqList:[{certType, inspectReportFiles:[{fileName,authCode,fileUrl}]}]} 逐条提交 | 无返回（循环 await doUpdateByTemplate） | `work/evidence/decoded/api__temu__productQualification.js#L114-L139` |
| `TemuProductQualificationApi.doUpdateByTemplate(payload)` | POST | /bg-lich-mms/cert/product/upload | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__productQualification.js#L140-L149`、`work/evidence/decoded/api__temu__productQualification.js#L145` |

### 3.16 `api/temu/propertyTodo.js` — `TemuPropertyTodoApi`

类 `TemuPropertyTodoApi`（`work/evidence/decoded/api__temu__propertyTodo.js#L70`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuPropertyTodoApi.pageQuery(params={})` | POST | /visage-agent-seller/product/prop/adjust/task/pageQuery | params | {page:1, pageSize:10, ...params} | result | `work/evidence/decoded/api__temu__propertyTodo.js#L78-L92`、`work/evidence/decoded/api__temu__propertyTodo.js#L85` |
| `TemuPropertyTodoApi.editProperty(payload)` | POST | /visage-agent-seller/product/property/edit | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__propertyTodo.js#L93-L102`、`work/evidence/decoded/api__temu__propertyTodo.js#L98` |
| `TemuPropertyTodoApi.reject(payload)` | POST | /visage-agent-seller/product/prop/adjust/task/reject | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__propertyTodo.js#L103-L112`、`work/evidence/decoded/api__temu__propertyTodo.js#L108` |

### 3.17 `api/temu/sale.js` — `TemuSaleApi`

类 `TemuSaleApi`（`work/evidence/decoded/api__temu__sale.js#L82`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuSaleApi.pageExpectDeliveryProducts(params={pageSize:100,pageNumber:1})` | POST | /mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig | params | params 原样 | result | `work/evidence/decoded/api__temu__sale.js#L90-L102`、`work/evidence/decoded/api__temu__sale.js#L98` |
| `TemuSaleApi.updateExpectDeliveryProducts(configType, skcIdList)` | POST | /mms/turbo/supplier/pick/out/config/editExpectReceiveArea | configType, skcIdList | {exceptReceiveAreaConfigType:parseInt(configType), productSkcIdList:skcIdList} | result | `work/evidence/decoded/api__temu__sale.js#L103-L115`、`work/evidence/decoded/api__temu__sale.js#L108` |
| `TemuSaleApi.listOverall(params={pageSize:100,pageNo:1,isLack:0})` | POST | /mms/venom/api/supplier/sales/management/listOverall | params | params 原样 | result | `work/evidence/decoded/api__temu__sale.js#L116-L128`、`work/evidence/decoded/api__temu__sale.js#L124` |

### 3.18 `api/temu/suitProperty.js` — `TemuSuitPropertyApi`

类 `TemuSuitPropertyApi`（`work/evidence/decoded/api__temu__suitProperty.js#L27`），链 `api.getRequest().withGlobalBaseUrl()`。

| 成员 | method | path | 入参 | 出参 | 证据指针 |
|---|---|---|---|---|---|
| `TemuSuitPropertyApi.queryList(params={})` | POST | /themis/seller/suit_property/query_list | params | {maintainStatusList:[1], page:1, pageSize:10, ...params} | result | `work/evidence/decoded/api__temu__suitProperty.js#L35-L49`、`work/evidence/decoded/api__temu__suitProperty.js#L42` |
| `TemuSuitPropertyApi.newQueryList(params={})` | POST | /themis/seller/suit_property/new_query_list | params | {maintainStatus:1, page:1, pageSize:10, ...params} | result | `work/evidence/decoded/api__temu__suitProperty.js#L50-L64`、`work/evidence/decoded/api__temu__suitProperty.js#L57` |
| `TemuSuitPropertyApi.edit(payload)` | POST | /themis/seller/suit_property/edit | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L65-L74`、`work/evidence/decoded/api__temu__suitProperty.js#L70` |
| `TemuSuitPropertyApi.v2Info(payload)` | POST | /themis/seller/sku_accessory_list/query_all_info | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L75-L84`、`work/evidence/decoded/api__temu__suitProperty.js#L80` |
| `TemuSuitPropertyApi.packingListDetail(payload)` | POST | /themis/seller/sku_accessory_list/packing_list_detail | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L85-L94`、`work/evidence/decoded/api__temu__suitProperty.js#L90` |
| `TemuSuitPropertyApi.packingListEdit(payload)` | POST | /themis/seller/sku_accessory_list/packing_list_edit | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L95-L104`、`work/evidence/decoded/api__temu__suitProperty.js#L100` |
| `TemuSuitPropertyApi.suitDetail(payload)` | POST | /themis/seller/suit_property/suit_detail | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L105-L114`、`work/evidence/decoded/api__temu__suitProperty.js#L110` |
| `TemuSuitPropertyApi.pollingTodoInfo(payload)` | POST | /themis/seller/sku_accessory_list/polling_todo_info | payload 原样 | payload 原样 | result | `work/evidence/decoded/api__temu__suitProperty.js#L115-L124`、`work/evidence/decoded/api__temu__suitProperty.js#L120` |
| `TemuSuitPropertyApi.newBatchEdit(payload)` | POST | /themis/seller/suit_property/new_batch_edit | payload 原样 | payload 原样 | result（取 result 的方法名未解出，实为 then） | `work/evidence/decoded/api__temu__suitProperty.js#L125-L134`、`work/evidence/decoded/api__temu__suitProperty.js#L130-L133` |
| `TemuSuitPropertyApi.editMaintained(payload)` | POST | /themis/seller/suit_property/edit_maintained | payload 原样 | payload 原样 | result（同上前置 then 未解出） | `work/evidence/decoded/api__temu__suitProperty.js#L135-L144`、`work/evidence/decoded/api__temu__suitProperty.js#L140-L143` |
---

## 4. `error/` 两个错误类（无 HTTP）

| 模块 | 类 | 成员 | 证据指针 |
|---|---|---|---|
| `api/temu/error/accountExpireError.js` | `TemuAccountExpireError extends Error` | `constructor()` → `super("账号cookie已过期")`、`this.name="TemuAccountExpireError"`；由 `request.validateResponse` 在 `errorCode===40001` 时抛出 | `work/evidence/decoded/api__temu__error__accountExpireError.js#L19-L27`、`work/evidence/decoded/api__temu__request.js#L337` |
| `api/temu/error/temRequestFrequentError.js` | `TemRequestFrequentError extends Error` | `constructor(msg="账号请求频繁")` → `this.name="TemRequestFrequentError"`；由 `errorCode ∈ {40002,4000004,2000000,4000000}` 抛出并驱动 §1.6 第二层重试 | `work/evidence/decoded/api__temu__error__temRequestFrequentError.js#L70-L78`、`work/evidence/decoded/api__temu__request.js#L338-L341`、`work/evidence/decoded/api__temu__request.js#L306-L330` |

---

## 5. 端点总表（77 个发请求的成员 / 79 次 HTTP 调用，verb 全部 POST）

端点数 = 发请求的成员数；`79 次调用 = 77 + 2`（`accountChinaSite.login` 与 `product.cloneSizeSpec` 各 2 次）。host 由模块选择的 `withXxxBaseUrl()` 决定：`https://seller.kuajingmaihuo.com`（accountChinaSite，4 次）/ `https://ads.temu.com`（ads，7 次）/ 其余全部 `https://agentseller.temu.com`（68 次）。逐条证据在同一行的本文件 §2/§3 方法行。

| 模块 | 端点数 | path（按出现顺序） | 证据指针示例 |
|---|---|---|---|
| `account` | 2 | `/api/seller/auth/loginByCode` `/api/seller/auth/userInfo` | `work/evidence/decoded/api__temu__account.js#L104` |
| `accountChinaSite` | 3 | `/bg/quiet/api/mms/key/login 然后 /bg/quiet/api/mms/login` `/bg/quiet/api/mms/userInfo` `/bg/quiet/api/auth/obtainCode` | `work/evidence/decoded/api__temu__accountChinaSite.js#L119` |
| `activity` | 4 | `/api/kiana/gamblers/marketing/enroll/scroll/match`、`/api/kiana/gamblers/marketing/enroll/list`、`/api/kiana/gamblers/marketing/enroll/cancel`、`/api/kiana/gamblers/marketing/enroll/submit`（`account.type===1` 时前两者分别换成 `/api/kiana/gamblers/marketing/enroll/semi/scroll/match`、`/api/kiana/gamblers/marketing/enroll/semi/submit`） | `work/evidence/decoded/api__temu__activity.js#L90` |
| `ads` | 7 | `/api/v1/coconut/ad/ads_detail` `/api/v1/coconut/ad/query_mall_goods_list` `/api/v1/coconut/pred/getBid` `/api/v1/coconut/ad/create_ads/create` `/api/v1/coconut/ad/modify_ads` `/api/v1/coconut/fast_start/fast_start_modify` `/api/v1/coconut/ad/modify_ad_group` | `work/evidence/decoded/api__temu__ads.js#L48` |
| `appeal` | 4 | `/api/kiana/marvel-supplier/api/ultraman/chat/reception/queryProductSkcBasicInfo` `/bg/cute/api/merchantService/chat/queryMessage` `/bg/cute/api/merchantService/chat/sendMessage` `/visage-agent-seller/product/skc/batch/change/sale/status` | `work/evidence/decoded/api__temu__appeal.js#L91` |
| `flowAnalysis` | 2 | `/api/seller/full/flow/analysis/goods/list` `/api/flow/analysis/list` | `work/evidence/decoded/api__temu__flowAnalysis.js#L93` |
| `material` | 7 | `/phoenix-mms/material/create` `/general_auth/get_signature?sdk_version=js-0.0.49&tag_name=<tag>&scene_id=agent-seller` `/api/galerie/v3/store_image?sdk_version=js-0.0.49&tag_name=<tag>` `/phoenix-mms/material/edit` `/phoenix-mms/material/pageQuery` `/temu-avi/image-crop` `/visage-agent-seller/product/image/querySuggestSkcColorImage` | `work/evidence/decoded/api__temu__material.js#L102` |
| `product` | 10 | `/visage-agent-seller/product/draft/add` `/visage-agent-seller/product/skc/pageQuery` `/visage-agent-seller/product/query` `/visage-agent-seller/product/draft/save` `/visage-agent-seller/product/add` `/anniston-agent-seller/sku/spec/byName/queryOrAdd` `① /anniston-agent-seller/sizespec/query ② /anniston-agent-seller/sizespec/createSizeSpec` `/anniston-agent-seller/category/template/query` `/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock` | `work/evidence/decoded/api__temu__product.js#L94` |
| `productCompliance` | 3 | `/ms/bg-flux-ms/compliance_property/page_query` `/ms/bg-flux-ms/compliance_property/query_detail` `/ms/bg-flux-ms/compliance_property/edit_compliance` | `work/evidence/decoded/api__temu__productCompliance.js#L91` |
| `productLivePhoto` | 2 | `/api/flash/real_picture/list` `/api/flash/real_picture/upload_new` | `work/evidence/decoded/api__temu__productLivePhoto.js#L91` |
| `productNuclearPrice` | 10 | `/api/kiana/mms/robin/searchForChainSupplier` `/api/kiana/mms/robin/searchForSemiSupplier` `/api/kiana/mms/magneto/price/bargain-no-bom` `/api/kiana/magnus/mms/price/bargain-no-bom/batch` `/api/kiana/mms/magneto/api/price-review-order/no-bom/review` `/api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click` `/bg-brando-mms/goods/batchSupplierConfirm` `/visage-agent-seller/product/skc/batchOpenJit` `/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit` `/api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query` | `work/evidence/decoded/api__temu__productNuclearPrice.js#L83` |
| `productPriceAdjust` | 4 | `/api/kiana/mms/magneto/price-adjust/page-query` `/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust` `/api/kiana/mms/magneto/price-adjust/product-adjust-query` `/api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice` | `work/evidence/decoded/api__temu__productPriceAdjust.js#L85` |
| `productQualification` | 3 | `/mms/arbok/product_cert/query/list` `/mms/arbok/product_cert/query/detail` `/bg-lich-mms/cert/product/upload` | `work/evidence/decoded/api__temu__productQualification.js#L83` |
| `propertyTodo` | 3 | `/visage-agent-seller/product/prop/adjust/task/pageQuery` `/visage-agent-seller/product/property/edit` `/visage-agent-seller/product/prop/adjust/task/reject` | `work/evidence/decoded/api__temu__propertyTodo.js#L85` |
| `sale` | 3 | `/mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig` `/mms/turbo/supplier/pick/out/config/editExpectReceiveArea` `/mms/venom/api/supplier/sales/management/listOverall` | `work/evidence/decoded/api__temu__sale.js#L98` |
| `suitProperty` | 10 | `/themis/seller/suit_property/query_list` `/themis/seller/suit_property/new_query_list` `/themis/seller/suit_property/edit` `/themis/seller/sku_accessory_list/query_all_info` `/themis/seller/sku_accessory_list/packing_list_detail` `/themis/seller/sku_accessory_list/packing_list_edit` `/themis/seller/suit_property/suit_detail` `/themis/seller/sku_accessory_list/polling_todo_info` `/themis/seller/suit_property/new_batch_edit` `/themis/seller/suit_property/edit_maintained` | `work/evidence/decoded/api__temu__suitProperty.js#L42` |
---

## 6. 无法解出的成员（未解出 + 依据）

去混淆后仍有 5 处标识符是乱码。**不猜测、不留空**：下表的“未解出的成员”列是原文（转义后），依据列是该处 callsite 形态，推断列不作为事实，已同步进 fragment 的 `concerns`。

| # | 位置 | 未解出的成员 | 依据（该处 callsite 形态） | 推断（不作为事实） | 证据指针 |
|---|---|---|---|---|---|
| C-1 | `api/temu/material.js:141` | `_0x398e8a["<乱码>"]("url_width_height","true")` | 同一语句后续对同一 `FormData` 实例显式调用 `["append"]("upload_sign",…)` 与 `["append"]("image",…)`，形态为 `form.<member>(name, value)` | 极可能是 `append` | `work/evidence/decoded/api__temu__material.js#L141` |
| C-2 | `api/temu/product.js:225` | `_0xc2b1ff["á¤ª;àL4"]` | 同一 body 对象里并列读取 `contentVO`、`name`、`ext`，该字段位于 `catId` 与 `name` 之间 | 极可能是 `classId` | `work/evidence/decoded/api__temu__product.js#L225` |
| C-3 | `api/temu/productNuclearPrice.js:165` | `getRequest()["DHHW…"]()` | 同模块其余 9 处均为 `.withGlobalBaseUrl()`，该处后接 `.executeValidResponse("/visage-agent-seller/product/skc/batchOpenJit", …)` | 极可能是 `withGlobalBaseUrl` | `work/evidence/decoded/api__temu__productNuclearPrice.js#L165` |
| C-4 | `api/temu/appeal.js:86` | `toolId` 默认值 | 默认参数算式求值 = `2406230000031`（同时 `#L125` 的 `offSaleType` 求值 = `2001`） | 解码器对大整数常量的折叠可疑，不可当业务常量使用 | `work/evidence/decoded/api__temu__appeal.js#L86`、`work/evidence/decoded/api__temu__appeal.js#L125` |
| C-5 | `api/temu/suitProperty.js:133`、`:143` | `["¡\\"]` | 同模块其余 8 处均为 `)["then"](x => x["result"])` | 极可能是 `then` | `work/evidence/decoded/api__temu__suitProperty.js#L133`、`work/evidence/decoded/api__temu__suitProperty.js#L143` |

---

## 7. 本轮 run 的「已知卡住项」在 API 模块层的落点（结论，非可用能力）

按 EVIDENCE-PACK 第 5 节，以下三项只能作为结论记录：

1. **ads 推广**（adsCreate / adsUpdate / adsFastStart）：21 个 API 模块内确实存在 `api/temu/ads.js` 的 `create` / `update` / `updateFastStart`（path/verb/body 见 §3.4），但该功能整体卡住、不可实现。注意命名差异：模块内**没有** `adsCreate/adsUpdate/adsFastStart` 这三个成员名，对应的是 `create/update/updateFastStart`（服务层文件名才是 `task/adsCreate.js` 等，超出本次 21 模块范围）。证据：`work/evidence/decoded/api__temu__ads.js#L119-L157`。
2. **商品发布**（publish / collectProductPublish / productConfirm）：属 `service/temu/task/*` 任务服务层，**不在本次 21 个 API 模块内**，本文件与 fragment 不含其条目；仅 `api/temu/product.js` 的发布子步骤（`draftAdd/draftSave/create/queryOrSaveSpec/cloneSizeSpec/queryCategoryTemplateProperties`）记录在 §3.10（`work/evidence/decoded/api__temu__product.js#L90-L254`）。
3. **套图 AI 出图**（taotu / aiDraw / aiDrawText / photoshop）：属 `service/taotu.js`、`service/temu/task/aiDraw*.js`、`service/lib/photoshop.js` 层，**不在本次 21 个 API 模块内**；API 层只有 `api/temu/material.js` 的图片上传/裁剪/配色建议（§3.9，`work/evidence/decoded/api__temu__material.js#L134-L216`）。
---

## 8. Concerns（与 fragment `concerns` 一一对应）

| # | 问题 | 原因 | 证据 |
|---|---|---|---|
| C-1…C-5 | 5 处标识符乱码（详见 §6） | 去混淆后成员名不可静态恢复 | `work/evidence/decoded/api__temu__material.js#L141`、`work/evidence/decoded/api__temu__product.js#L225`、`work/evidence/decoded/api__temu__productNuclearPrice.js#L165`、`work/evidence/decoded/api__temu__appeal.js#L86`、`work/evidence/decoded/api__temu__suitProperty.js#L133` 与 `work/evidence/decoded/api__temu__suitProperty.js#L143` |
| C-6 | `accountChinaSite.static login()` 内 `TemuRequest.withAccount(this.account)` 在静态上下文取到 `undefined`，而 `TemuRequest.withAccount` 会立刻读 `account.mallId` | 静态方法误用实例字段；该静态 `login()` 全仓无调用点（`TemuAccountChinaSiteApi` 只被 `api/temu/account.js` 引用且仅调用 `userinfo()/obtainCode()`），属**死代码**；真实登录链是 `api/temu/account.js` 的 `static login()`，由 `server/websocket/handle.js` 调用 | `work/evidence/decoded/api__temu__accountChinaSite.js#L115-L136`、`work/evidence/decoded/api__temu__request.js#L103-L109`、`work/evidence/decoded/api__temu__account.js#L87-L113`、`work/evidence/decoded/server__websocket__handle.js`（单行文件，命中 `TemuAccountApi` 的 `login` 调用） |
| C-7 | 全部条目 `source=static`，未与 `logs` 交叉验证（EVIDENCE-PACK 允许 `static+log`） | 本任务显式限定读范围：只允许在 `RUN/work` 与 `docs/contracts` 下读，`LOGS` 目录不在允许范围内 | `work/EVIDENCE-PACK.md`（§1 列 `LOGS` 为权威根；§2 给出 `logs:<file>#<grep-pattern>` 形式） |
| C-8 | `api/temu/material.js:142` 的 multipart content type 字面量为 `"image/com/"+crypto.randomUUID()` | 该字符串是稳定解码值（非乱码），但 `image/com/` 不是合法 MIME 主类型，疑似上游源码占位/拼装错误 | `work/evidence/decoded/api__temu__material.js#L140-L143` |
| C-9 | `api/temu/material.js:141` 的 `url_width_height` 传字符串 `"true"`，其余参数走 `append` 形态 | 与 C-1 同源的乱码成员：字段名可靠、方法名不可靠 | `work/evidence/decoded/api__temu__material.js#L141` |
| C-10 | `TemuRequest` 的 `maxRetry`（`withRetry()`）在 `execute()` 中未被使用 | 重试实际由 `fetchRetry(retries/timeout/retryDelay)` 与 `executeValidResponse` 的 `retryCount`（上限 3）控制；`withRetry` 目前是空设置 | `work/evidence/decoded/api__temu__request.js#L99`、`work/evidence/decoded/api__temu__request.js#L174-L180`、`work/evidence/decoded/api__temu__request.js#L237`、`work/evidence/decoded/api__temu__request.js#L312` |
| C-11 | `appeal.productRemoved` 的 `offSaleType` 默认值求值 = `2001`，`saleStatus` 硬编码 `0` | 默认值来自折叠算式，业务含义未在源码中说明 | `work/evidence/decoded/api__temu__appeal.js#L125-L139` |
| C-12 | `activity` 用 `account.type === 1` 切换 semi 路径，但 `TemuAccount.type` 默认值为 `0`，全仓未见 `type` 的取值字典 | `type` 语义需在服务层/服务端字段侧确认，超出 21 模块读范围 | `work/evidence/decoded/api__temu__activity.js#L90`、`work/evidence/decoded/api__temu__activity.js#L132`、`work/evidence/decoded/api__temu__lib__account.js#L43`、`work/evidence/decoded/api__temu__lib__account.js#L54-L60` |
| C-13 | run 级结论的 ads/publish/taotu 三项卡住项与本次覆盖范围的关系 | ads 的 create/update/updateFastStart 在 API 模块内确有代码路径但功能整题卡住；publish/collectProductPublish/productConfirm 与 taotu/aiDraw/aiDrawText/photoshop 属 service 层，不在 21 个 API 模块内，故无对应条目 | `work/evidence/decoded/api__temu__ads.js#L119-L157`、`work/EVIDENCE-PACK.md` |

> fragment 的 `concerns` 数组与本节同源（C-1…C-5 在 fragment 中逐条列为 5 个独立 concern，C-6…C-13 对应其余条目）。
