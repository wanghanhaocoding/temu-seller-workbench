# Temu 卖家后台 API 逆向结果

> 来源：反混淆 `Temu管理工具.exe`（Electron，v2.4.32）的 `app.asar`。
> 这些是 **Temu 官方卖家后台接口**，不是淘金出海私有接口。
> 置信度：✅ 从源码字符串直接提取

---

## 1. 基础信息

### 1.1 API 域名（三个站点）

| 用途 | Base URL | 源码依据 |
|---|---|---|
| 全球站（主） | `https://agentseller.temu.com` | `TemuRequest.baseUrl` 默认值 |
| 中国站 | `https://seller.kuajingmaihuo.com` | `withChinaSiteBaseUrl()` |
| 广告站 | `https://ads.temu.com` | `withAdSiteBaseUrl()` |

### 1.2 认证

```
POST /api/seller/auth/loginByCode    扫码/验证码登录
GET  /api/seller/auth/userInfo       当前用户信息
```

中国站登录走另一套：
```
POST /bg/quiet/api/mms/login
POST /bg/quiet/api/mms/key/login
GET  /bg/quiet/api/auth/obtainCode
GET  /bg/quiet/api/mms/userInfo
```

### 1.3 请求构造器（源码里的链式 API）

`TemuRequest` 类提供的修饰器，决定了每个请求带什么：

| 方法 | 作用 |
|---|---|
| `withGlobalBaseUrl()` | 用 `agentseller.temu.com` |
| `withChinaSiteBaseUrl()` | 用 `seller.kuajingmaihuo.com` |
| `withAdSiteBaseUrl()` | 用 `ads.temu.com` |
| `withAccount(account)` | 注入账号信息 |
| `withMallId(id)` | 注入店铺 ID |
| `withCookie(cookie)` | 注入 cookie |
| `withAdsCookie(c)` | 注入广告 cookie |
| `withProxy(p)` | 走代理（支持 socks/https） |
| `withNeedCookie()` / `withNoLogin()` | 是否需要 cookie |
| `withRetry(n)` / `withAntiContent()` | 重试 / 内容风控标记 |
| `execute()` / `executeValidResponse()` | 执行请求 |

**关键**：`isValidLogin`、`isAntiContent`、`maxRetry`、`referer` 都是实例字段，说明每个请求可独立配置。

---

## 2. 商品（发布核心）⭐

### 2.1 发布流程（三段式）

```
① POST /visage-agent-seller/product/draft/add
   body: { catId }                    ← 按类目创建草稿
   resp: { result: { productDraftId } }

② POST /visage-agent-seller/product/draft/save
   body: 完整商品数据
   
③ POST /visage-agent-seller/product/add        ← 正式提交
   body: 完整商品数据
```

**`product/add` 就是"发布商品"的接口。**

### 2.2 商品查询

```
POST /visage-agent-seller/product/query        商品列表/详情
POST /visage-agent-seller/product/skc/pageQuery  SKC 分页
```

### 2.3 类目与规格

```
POST /anniston-agent-seller/category/template/query   类目模板属性
POST /anniston-agent-seller/sizespec/query            尺码表查询
POST /anniston-agent-seller/sizespec/createSizeSpec   创建尺码表
POST /anniston-agent-seller/sku/spec/byName/queryOrAdd SKU 规格
```

### 2.4 库存

```
POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock
```

### 2.5 图片素材

```
POST /phoenix-mms/material/create
POST /phoenix-mms/material/edit
POST /phoenix-mms/material/pageQuery
POST /temu-avi/image-crop
POST /visage-agent-seller/product/image/querySuggestSkcColorImage
```

---

## 3. 合规 ⭐

```
POST /ms/bg-flux-ms/compliance_property/page_query      合规列表
POST /ms/bg-flux-ms/compliance_property/query_detail    合规详情
POST /ms/bg-flux-ms/compliance_property/edit_compliance 修改合规属性 ⭐
```

---

## 4. 资质

```
POST /mms/arbok/product_cert/query/list     资质列表
POST /mms/arbok/product_cert/query/detail   资质详情
POST /bg-lich-mms/cert/product/upload       上传资质
```

---

## 5. 销售 / 备货

```
POST /mms/venom/api/supplier/sales/management/listOverall
POST /mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig
POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea
```

---

## 6. 营销活动

```
POST /api/kiana/gamblers/marketing/enroll/list
POST /api/kiana/gamblers/marketing/enroll/submit
POST /api/kiana/gamblers/marketing/enroll/cancel
POST /api/kiana/gamblers/marketing/enroll/scroll/match
POST /api/kiana/gamblers/marketing/enroll/semi/scroll/match
POST /api/kiana/gamblers/marketing/enroll/semi/submit
```

---

## 7. 广告（ads.temu.com）

```
POST /api/v1/coconut/ad/ads_detail
POST /api/v1/coconut/ad/create_ads/create
POST /api/v1/coconut/ad/modify_ads
POST /api/v1/coconut/ad/modify_ad_group
POST /api/v1/coconut/ad/query_mall_goods_list
POST /api/v1/coconut/fast_start/fast_start_modify
POST /api/v1/coconut/pred/getBid
```

---

## 8. 核价（待补充）

`productNuclearPrice.js` 反混淆后未提取到路径，需要单独处理（可能路径在嵌套结构里）。

---

## 9. 浏览器控制方式（客户端如何操作）

源码 `service/lib/puppeteer-taojin.js`：

```js
const findChrome = require('find-chrome');
const { launchWithDiagnostics } = require('...');

function getUserDataDir(profileId) {
  return path.join(ps.homedir(), '.temu-manage-client/userData/' + profileId);
}

// 启动参数（实测进程命令行）
chrome.exe
  --user-data-dir=C:\Users\<user>\.temu-manage-client\userData\<mallId>
  --remote-debugging-pipe        ← Puppeteer 用管道控制，不占端口
  --no-sandbox
  --disable-background-networking
  ...
```

**结论**：每个店铺一个独立 Chromium profile，登录态保存在 profile 里，Puppeteer 通过 stdin/stdout 管道控制（`--remote-debugging-pipe`）。

---

## 10. 对自建系统的意义

### 可以复用的

| 能力 | 实现方式 |
|---|---|
| 登录态 | 接管 profile 目录，或自己登录一次 |
| 商品发布 | 直接调 `product/draft/add` → `draft/save` → `product/add` |
| 合规修改 | 调 `compliance_property/edit_compliance` |
| 库存修改 | 调 `updateMmsProductSalesStock` |
| 商品查询 | 调 `product/query`、`skc/pageQuery` |

### 需要注意的

1. **请求必须带登录 cookie**，cookie 从 profile 里取
2. **可能有签名/风控**：源码里有 `isAntiContent`、`withAntiContent()`，说明部分接口需要额外参数
3. **`referer` 可配置**：说明后端可能校验来源
4. **代理支持**：说明它支持 IP 隔离（对应"IP隔离"功能）

### 最小可行路径

```
1. 从 Chromium profile 读取 cookie（或用 CDP 从已登录页面取）
2. 用这些 cookie 请求 POST /visage-agent-seller/product/add
3. 验证返回
```

---

## 11. 变更记录

| 日期 | 内容 |
|---|---|
| 2026-10-24 | 完成 29 个文件反混淆，提取全部 API 路径 |
