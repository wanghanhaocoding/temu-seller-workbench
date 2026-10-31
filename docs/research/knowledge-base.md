# Temu 管理工具 — 调研知识库

> 持续更新。每条结论都标注**证据来源**和**置信度**。
> 置信度：✅ 已验证（看到真实数据/源码） | ⚠️ 推断（有依据但未直接验证） | ❓ 未确认

---

## 0. 项目目标

复刻并自建一套 Temu 店铺管理工具，替代对 `taojinchuhai.com`（淘金出海）会员的依赖。

**核心痛点**：采集 Temu 前端商品必须逐个点进详情页，无法批量，极耗时间。

**当前规模**：1 个店铺，近期可能扩到 2 个。

**不做什么**：
- 不调用他人系统的写接口
- 不做多租户 / 复杂权限体系

---

## 1. 原系统架构（taojinchuhai.com）

### 1.1 技术栈 ✅

| 层 | 技术 |
|---|---|
| 前端 | Vue 3 + Pinia + Vue Router 4 + Ant Design Vue + Tailwind |
| 底座 | `ele-admin`（class 前缀 `ele-admin-*`） |
| 构建 | Vite，单入口 `assets/index.[hash].js` |
| 鉴权 | `localStorage.access_token`，请求头 `Authorization` |

### 1.2 后端接口清单 ✅

来源：浏览器 `performance.getEntriesByType('resource')` 实测抓取。

```
# 认证
GET  /api/system/auth/captcha
POST /api/system/auth/login
GET  /api/system/auth/logout
GET  /api/info/admin

# 店铺
POST /api/temu/mall/page                    店铺分页
GET  /api/temu/mall/get_global_auto_features 全局自动运行功能
POST /api/temu/mall/execute_features        执行功能
POST /api/temu/mall/open_browser            打开浏览器（本地驱动入口）

# 账号
GET  /api/temu/account/page

# 订单
GET  /api/temu/mall_order/page

# 违规
GET  /api/temu/mall_appeal/page

# 任务
GET  /api/temu/task/page
GET  /api/temu/task/info
GET  /api/temu/task_log/page

# 采集
POST /api/collect/product/report_collect    插件上报采集结果
GET  /api/collect/product/page              采集箱列表
GET  /api/collect/group/page                本地分组

# 其他
GET  /api/system/setting/common
GET  /api/enum
GET  /api/system/staff_account/list
```

### 1.3 页面路由 ✅

```
/temu/mall            店铺管理
/temu/mall/center     功能中心
/temu/account         账号管理
/temu/order           订单处理
/temu/appeal          违规下架
/temu/task            任务列表
/collect/product      采集箱
/collect/group        分组管理
/aiDraw/*             AI设计（7 个子功能）
/collect/product      采集商品
/order/order          订单
/combo/account        套餐
/system/*             系统管理
/agent/center         代理中心
/point-log            积分日志
```

---

## 2. 采集插件（淘金出海采集助手 v1.0.3）

位置：`C:\Users\wanghanhao\Desktop\淘金出海采集助手-1.0.3\`

### 2.1 文件结构 ✅

| 文件 | 作用 |
|---|---|
| `manifest.json` | MV3，权限：cookies / storage / tabs / activeTab |
| `config.js` | `API_BASE_URL = https://taojinchuhai.com/api` |
| `api.js` | 请求封装，`collectItems()` 调 `report_collect` |
| `background.js` | service worker，转发采集消息 |
| `content.js` | **核心**：注入采集面板 + 组装数据 |
| `inject.js` | 把 `window.rawData.store.goods` 写到 `<body data-raw-goods>` |
| `popup.html` | 登录界面 |

### 2.2 触发条件 ✅

```js
window.location.href.includes('temu.com/') &&
( /g-\d+\.html/.test(url) || /goods.html[\s\S]*?goods_id=\d+/.test(url) )
```

**只有商品详情页才会注入采集面板** → 这就是"必须逐个点开"的根因。

### 2.3 采集的数据字段 ✅

```js
{
  product_id:        t.goodsId,              // Temu goodsId
  product_name:      t.goodsName,
  en_product_name:   "",                     // ⚠️ 硬编码空字符串
  product_url:       location.origin + location.pathname,
  carousel_pic_urls: t.gallery.map(g => g.url),
  sale_count:        t.soldQuantity
}
```

### 2.4 上报方式 ✅

```js
POST https://taojinchuhai.com/api/collect/product/report_collect
Header: Authorization: <token>
Body:   { list: [ ...items ] }
```

- `list` 是**数组**，接口本身支持批量
- token 来自网页登录态共享（`chrome.storage.local.access_token`）

### 2.5 返回处理 ✅

```js
{
  successCount: N,
  failProducts: [ { product_name, error } ]
}
```

插件把 `failProducts` 渲染成 toast，`error` 文案由服务端决定。

---

## 3. 去重校验机制

### 3.1 结论 ✅

**校验完全在服务端，插件端不查重。**

判断依据是 **`product_id`（Temu goodsId）**，不是采集箱列表里那个自增 ID。

### 3.2 两个 ID 的区别 ✅

从采集箱真实数据观察：

```
ID: 10037492                 ← 采集箱内部自增主键
商品信息: 1pc 复古黑猫咪图案...
  来源ID：606869196230986     ← Temu goodsId，去重依据
```

### 3.3 流程

```
Temu 页面 goodsId
   ↓
插件 POST { list: [{ product_id: goodsId }] }
   ↓
服务端查 collect_product 表
   ├─ product_id 已存在 → failProducts.push({ error: '...' })
   └─ 不存在 → 插入，successCount++
```

### 3.4 未确认的点 ❓

- 是否联合 `子账号` / `本地分组` 去重（可能换账号能重复采）
- `error` 的确切文案
- 是否软删除（删除后能否重采）

**验证方式限制**：不能向他人数据库写测试数据，故保持未确认。

---

## 4. Temu 前端数据源（关键发现）✅

### 4.1 列表页可批量拿数据

URL 示例：`https://www.temu.com/search_result.html?search_key=phone%20case`

```js
window.rawData.store.goodsList   // 40 条/页
```

每条结构：`{ data: {...}, customizeReportData: {...} }`

### 4.2 `goodsList[i].data` 完整字段 ✅

| 字段 | 示例 | 说明 |
|---|---|---|
| `goodsId` | `606995897798999` | 商品 ID ⭐ |
| `title` | `2D Flat 闪灯驯鹿...` | 中文标题 |
| `pageAlt` | 同上（英文 SEO 版） | **英文名，插件漏了** ⭐ |
| `thumbUrl` | `https://img.kwcdn.com/product/fancy/...jpg` | 主图 |
| `salesNum` | `"184"` | 销量 |
| `salesTip` | `184 已售` | 销量文案 |
| `seoLinkUrl` | `/us-zh-Hans/...g-606995897798999.html` | 商品链接 ⭐ |
| `linkUrl` | `goods.html?goods_id=...` | 详情页链接 |
| `priceInfo` | `{ price, marketPrice, priceStr, ... }` | 价格信息 |
| `mallId` | `634418228413600` | 店铺 ID |
| `image` | `{ width, height, url }` | 图片对象 |
| `goodsTags` | `[{ text, iconUrl, ... }]` | 标签 |
| `extendFields` | 大量营销字段 | 一般不用 |
| `visible` | `true` | 是否可见 |
| `adultGoods` | `false` | 成人用品标记 |

### 4.3 `rawData.store` 其他有用字段 ✅

```
currentPage        当前页码
pageSize           每页数量
totalPage          总页数
hasMore            是否还有更多
goodsList          商品数组
isLoading          加载中
isGoodsListRequesting  请求中
searchKey          搜索词
realSearchKey      实际搜索词
listId             本次会话 ID
userRegion         用户地区
isLogin            是否登录
```

**`hasMore` + `currentPage` 存在 → 支持自动翻页采集** ⚠️（机制待实际验证）

### 4.4 详情页数据源 ✅

```js
window.rawData.store.goods
// { goodsId, goodsName, gallery: [{url}], soldQuantity, ... }
```

`inject.js` 就是把这个对象序列化后写到 `document.body` 的 `data-raw-goods` 属性上。

---

## 5. 自建方案设计

### 5.1 三档方案对比

| 档位 | 范围 | 工期 | 风险 |
|---|---|---|---|
| A | 只做前端壳 | 1-2 天 | 无 |
| B | 前端 + 自己后端 + 采集器 | 2-3 周 | 低 |
| C | 含 Temu 后台自动化（发布/合规/核价/JIT/库存） | 1 月+ | 高 |

**选择：B 起步，C 后续再做。**

### 5.2 技术选型

| 层 | 选型 | 理由 |
|---|---|---|
| 前端 | Vue 3 + Ant Design Vue + Tailwind | 与原系统一致，界面可复用 |
| 存储 | SQLite | 单机、1-2 店铺，够用 |
| 采集 | 自写 Chrome 扩展 | 不依赖他人服务 |
| 后端 | Node（待定框架） | 与前端同栈 |

### 5.3 数据表设计（草案）

```sql
-- 采集商品
CREATE TABLE collected (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id   TEXT NOT NULL UNIQUE,   -- Temu goodsId，去重键
  title        TEXT,
  en_title     TEXT,
  image        TEXT,
  images       TEXT,                    -- JSON 数组
  price        REAL,
  sales        INTEGER,
  mall_id      TEXT,
  source_url   TEXT,
  group_name   TEXT,
  status       TEXT DEFAULT 'pending',  -- pending/published/failed
  collected_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME
);

-- 店铺
CREATE TABLE mall (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  mall_id    TEXT UNIQUE,     -- Temu 店铺 ID
  name       TEXT,
  account    TEXT,
  enabled    INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 模板
CREATE TABLE template (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  name    TEXT,
  config  TEXT     -- JSON
);

-- 任务
CREATE TABLE task (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  mall_id    TEXT,
  type       TEXT,        -- publish/compliance/price/jit/stock
  status     TEXT,        -- pending/running/success/failed
  total      INTEGER,
  success    INTEGER,
  failed     INTEGER,
  detail     TEXT,        -- JSON
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

### 5.4 采集器设计（待实现）

```
Temu 列表页
  ↓ 注入按钮「采集本页」
  ↓ 读 window.rawData.store.goodsList
  ↓ 映射为 collected 结构
  ↓ 本地查 product_id 去重
  ↓ 新商品入 SQLite，重复的标黄提示
```

---

## 6. 待确认清单

| # | 问题 | 影响 |
|---|---|---|
| 1 | `goodsList` 滚动/翻页时是追加还是覆盖 | 决定能否批量翻页采集 |
| 2 | Temu 列表页商品数据是否受登录态影响 | 决定采集是否要登录 |
| 3 | 采集频率限制 / 风控策略 | 决定采集速度和稳定性 |
| 4 | 原系统"商品模板"字段结构 | 决定模板功能设计 |
| 5 | 批量发布走哪个 Temu 接口 | 决定 C 档可行性 |
| 6 | 比特浏览器是否必须（指纹隔离需求） | 决定多店铺方案 |
| 7 | 账号登录态如何持久化 | 决定自动化架构 |

---

## 7. 变更记录

| 日期 | 内容 |
|---|---|
| 2026-10-23 | 初始调研：原系统技术栈、接口清单、插件源码分析、Temu 数据源、去重机制 |
