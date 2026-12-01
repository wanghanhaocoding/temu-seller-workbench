# Temu 卖家工作台

自建的 Temu 卖家运营工作台，直接对接 Temu 官方接口，不依赖第三方付费服务。

> 非官方项目，与 Temu / 拼多多无任何关联。

---

## 知识库（按需翻阅）

> 功能与使用文档已合并成**单一核心手册** [`docs/FEATURES-OUR-TOOL.md`](docs/FEATURES-OUR-TOOL.md)，按「篇」组织
> （功能手册 / 使用手册 / 手动验证 / 自动抠图操作+方案 / 采集详情 / 开发笔记 / 竞品拆解 / 第三方工具调研）。
> 下表剩下的都是**证据链材料**，独立存放是因为门禁脚本按文件断言它们的结构。

| 文档 | 内容 |
|---|---|
| [`docs/FEATURES-OUR-TOOL.md`](docs/FEATURES-OUR-TOOL.md) | **核心手册（唯一入口，八篇合一）**：架构与访问控制、22 个任务的功能清单、139 条 API 一览、使用手册（怎么用）、手动验证、自动抠图操作与方案、采集详情落地、开发踩坑、竞品（淘金出海）拆解与复刻对照、第三方工具调研 |
| [`docs/contracts/`](docs/contracts/) | **契约与对齐结论（证据链）**：`endpoints.md`（竞品端点点集 A–E 五表）、`task-services.md`（队列语义）、`stuck-items.md`（不可闭环项）、`ALIGNMENT-VERDICT.md`（对齐裁决）、`logs-comparison.md`（日志对照）。`scripts/verify-contract-alignment.mjs` 按这些文件的锚点断言 |
| [`docs/research/`](docs/research/) | 逆向研究原始材料：`temu-seller-api.md`（接口清单）、`login-mechanism.md`（登录机制）、`PUBLISH_VERDICT.md`、`STOCK-PRICE-FINDINGS.md`、`knowledge-base.md`、`PROXY-ISOLATION.md`（IP 隔离/代理池：竞品做法、我方实现、未做项） |
| [`docs/COLLECT-REMIGRATE-RUNBOOK.md`](docs/COLLECT-REMIGRATE-RUNBOOK.md) | **采集箱「删库 → 重迁移」Runbook（待执行，需重新决定）**：11-28 复核（URL 理由已不成立、原整表删会误删 299 行）、执行前四确认、备份与基线固化、精确到行的删除范围（**只删迁移·页签行，保留自采行 / 早期导入行 / `collect_templates`**）、重迁移命令、11 项验收口径、回滚与失败止损 |
| [`docs/SKU-IMAGE-UPDATE-PLAN.md`](docs/SKU-IMAGE-UPDATE-PLAN.md) | **「预览图·按尺码」更新方案（待实现）**：术语撞名澄清（轮播图 / 预览图 / SKU 缩略图）、已实测的事实（列表页结构、懒加载、图片全 1:1、`paste.js` 的 `isTrusted` 门禁）、人排顺序 → 按尺码升序回填的方案、循环复用与 ⚠️ 标记口径、5 个工程槽点、P0–P3 验收（以「状态推进」为准）、已废弃的 VLM 判尺码路线与失败原因 |

---

## 快速开始

**Windows 上最简单的方式：双击仓库根目录的 `启动.cmd`**

它会自动：检查后端 8787 / 前端 5173 是否在跑 → 缺哪个就起哪个（新开一个服务窗口）→ 等两个都就绪 → 用默认浏览器打开 `http://localhost:5173`。

**关机：双击仓库根目录的 `停止.cmd`**

它会结束后端 / 前端，并关掉启动器开的服务窗口。安全规则：**只杀身份能对上的**（后端命令行必须含 `api-server.mjs`，前端必须含 `vite`），或者命令行带启动器签名（`chcp 65001>nul && `）的服务窗口；认不出的进程会**跳过并打印它的真实命令行**，不会误伤你自己在别的终端里跑的东西。

也可以走命令行（等价）：

```bash
# 安装
npm install

# 启动（后端 8787 + 前端 5173）
npm run dev:all

# 统一启动 / 停止入口（与双击 启动.cmd / 停止.cmd 同一条路径）
npm run start:app
npm run stop:app

# 只看看：会起哪些 / 会停哪些（都不动手）
npm run start:app -- --dry-run
npm run stop:app  -- --dry-run
```

打开 http://localhost:5173

> ⚠️ 必须用 `localhost`，别用 `127.0.0.1:5173` —— 前端 Vite 只监听 IPv6 `[::1]`，`127.0.0.1` 连不上。
>
> 只想看状态不想启动：`启动.cmd --check`（退出码 0 = 两个都已就绪）。
> 只想看会执行什么：`启动.cmd --dry-run`。

### 运行日志（出问题先看这里）

启动、每个 HTTP 请求、任务引擎的每一次重试/限流退避、未捕获异常，都会同时打印到控制台并写到仓库根目录的 `logs/`：

| 文件 | 内容 |
|---|---|
| `logs/app-YYYYMMDD.log` | 后端全量日志（含逐请求进出与耗时） |
| `logs/app-error-YYYYMMDD.log` | **只看这个就能定位大部分故障**：仅 WARN/ERROR，含堆栈 |
| `logs/launcher-YYYYMMDD.log` | 启动器（点了启动后倒底起了什么、探测到哪个进程在跑） |

行格式 `YYYY-MM-DD HH:mm:ss,mmm LEVEL pid [tag] message`；默认保留 7 天；日志写不进去时只提示一次，不影响主流程。常用开关：

```bash
TEMU_LOG_LEVEL=info  npm run dev:all   # 默认 debug；嫌日志太详细就用 info
TEMU_LOG_CONSOLE=0   npm run dev:api   # 只落盘、不往控制台打
TEMU_LOG_DIR=D:/tmp/logs npm run dev:all
```

> 🔒 令牌 / cookie / Authorization 一律在落盘前脱敏（`server/logger.mjs` 的 `redact()`），别把这些字段直接写进业务日志。

---

## 功能

### 1. 采集商品（可用）

从 Temu 商城频道页采集商品数据，存入本地库。

**采集源**（3 个频道，各 40-60 条）：

| ID | 名称 | 条数 |
|---|---|---|
| `best-sellers` | 热销榜 | 40 |
| `full-star` | 五星好评 | 60 |
| `local-warehouse` | 本地仓 | 40 |

**限制**：
- 每个频道固定 40-60 条，**无法翻页**（页面无翻页入口，API 需签名）
- 不同区域（us/uk/au/ca）返回相同商品
- 搜索页易触发限流，需间隔 3 分钟以上

**限流规则**：

```js
两次采集间隔   3 分钟
每小时最多     6 次
每天最多       30 次
风控冷却       30 分钟
```

### 2. 选品分析（可用）

http://localhost:5199/collect/analytics

- 价格分布（6 档，带条形图）
- 采集源对比
- 性价比款（销量 ≥10000 且价格 ≤$15）
- 利润款（销量 ≥500 且价格 ≥$30）
- 销量 Top 20
- 店铺集中度
- 标签分布

### 3. 导出（可用）

```bash
node server/export.mjs csv
node server/export.mjs csv --keyword=best-sellers
node server/export.mjs csv --minSales=1000 --maxPrice=2000 --sort=sales_desc
```

前端也有「⬇ 导出 CSV」按钮，按当前筛选条件导出。

### 4. 商品管理（可用 ✅）

23,263 个商品同步到本地库，支持完整筛选和批量操作。

**为什么要同步到本地**：Temu 的列表接口只支持 `productName` 一个筛选参数，类目/状态筛选全部被忽略。同步到本地后，筛选是瞬时的。

```bash
# 四档全量同步（并发拉取，约 3 分钟；可中断重跑，写入是幂等的）
node server/product-sync.mjs

# 只刷在售档（约 74 秒；其余档保持旧值）
node server/product-sync.mjs --bucket=100

# 自测（每档只拉 N 页）
node server/product-sync.mjs --pages=2
```

> 前端商品页也有「同步 Temu」按钮（同一套核心逻辑，带进度与逐档核对）。

**功能**：

| 功能 | 说明 |
|---|---|
| 搜索 | 商品名 / productId / goodsId 模糊匹配 |
| 类目筛选 | 下拉带数量，如「门口地垫 (3478)」 |
| 状态筛选 | 在售 / 已下架 |
| 排序 | 最新 / 最早 / 名称 A-Z / Z-A |
| 批量勾选 | 跨页保持选择 |
| 导出选中 | CSV |
| 导出全部筛选结果 | CSV |
| 复制 ID | 批量复制到剪贴板 |
| 商品详情 | 侧栏显示 SKU 明细、价格、体积重量 |

**界面**：http://localhost:5173/temu/mall

## 登录

### 一条命令搞定

```bash
# 1. 保存账号密码（只做一次）
echo '{"loginName":"你的登录手机号","password":"你的密码"}' > data/credentials.json

# 2. 登录
npm run login
```

执行过程：

```
[1/6] 启动浏览器
[2/6] 检查登录状态
[3/6] 填写表单
[4/6] 提交登录
[5/6] 等待登录结果 → ✓ 登录成功
[6/6] 建立国际站会话
     账号 33422344517873 | 店铺 Hearth Wares
     ✅ 会话已保存
```

### 为什么用浏览器登录

Temu 的登录接口需要 `anti-content` 签名（14MB 混淆虚拟机生成）。**直接调接口会被判定"账号异常"。**

用浏览器登录则不需要逆向签名——页面自己会做加密和签名。

实测：密码加密、请求格式都正确，但接口返回 `40002 账号异常`；改用浏览器后一次成功。

### 会话生命周期

```
data/session.json
├── chinaCookie    中国站登录态（约 7 天）
├── globalCookie   国际站登录态（24 小时）
└── profile        账号/店铺信息
```

**三级自动回退**（`server/session-manager.mjs`）：

```
1. 用 globalCookie  →  有效则直接用
2. 失效 → 用 chinaCookie 重新换票（自动续期，实测有效）
3. 中国站也失效 → 回退到 Temu 客户端 profile
4. 都失效 → 重新跑 npm run login
```

所以正常情况下，**24 小时内不用管**；只要中国站 cookie 还在，国际站 cookie 会自动续。

### 需要人工干预的情况

如果登录时弹出短信/滑块验证，脚本会提示：

```
⚠ 需要人工验证
请在浏览器窗口中完成验证，然后重新运行 npm run login
```

### 登录原理

```
浏览器（自动填表）
  ↓ POST /bg/quiet/api/mms/login  {loginName, encryptPassword, keyVersion}
  → 中国站 cookie
  ↓ POST /bg/quiet/api/auth/obtainCode
  → code
  ↓ POST agentseller.temu.com/api/seller/auth/loginByCode {code, targetUniqueId}
  → seller_temp（国际站）
```

密码用 RSA PKCS1 加密，公钥从 `/bg/quiet/api/mms/key/login` 获取。

**关键坑**：换票请求不能带任何国际站 cookie，否则返回 `Authorization login exception`。

## 命令

### 启动

```bash
npm run dev:all        # 后端 + 前端
npm run dev:api        # 只后端
npm run dev            # 只前端
npm run login          # 自动登录（需要 data/credentials.json）
```

### 卖家后台 CLI

```bash
npm run cli login              # 登录验证
npm run cli list 1             # 商品列表
npm run cli detail <productId> # 商品详情
npm run cli template <catId>   # 类目模板
npm run cli draft <catId>      # 创建草稿
npm run cli cert               # 资质列表
npm run cli export 10          # 导出
```

### 采集

```bash
node server/export.mjs csv     # 导出采集库
node server/analytics.mjs      # 终端报表
```

---

## API

### 采集库

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/collect?page&size&q&keyword&minPrice&maxPrice&minSales&sort` | 列表 |
| GET | `/api/collect/stats` | 统计 |
| GET | `/api/collect/analytics` | 完整分析 |
| GET | `/api/collect/export` | 导出 CSV |
| GET | `/api/collect/sources` | 采集源列表 |
| GET | `/api/collect/sources/:id/extract` | 取提取脚本 |
| GET | `/api/collect/throttle` | 限流状态 |
| POST | `/api/collect/prepare` | 准备采集任务 |
| POST | `/api/collect/import` | 导入 `{items}` |
| POST | `/api/collect/throttle/clear` | 解除冷却 |

### 卖家后台

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/session` | 登录状态 + 店铺 |
| GET | `/api/products?page&size` | 商品列表 |
| GET | `/api/products/:id` | 商品详情 |
| GET | `/api/categories/:catId` | 类目模板 |
| POST | `/api/drafts` | 创建草稿 |
| GET | `/api/certificates` | 资质列表 |

---

## 数据结构

### SQLite（`data/temu.db`）

```sql
collected_goods (
  goods_id     TEXT PRIMARY KEY,   -- Temu商品ID，去重键
  title, en_title, image,
  price        INTEGER,            -- 单位：分
  sales        INTEGER,            -- 已解析（"30K+" → 30000）
  mall_id, url, tags TEXT,
  keyword      TEXT,               -- 采集源
  first_seen, last_seen
)

collect_log (id, keyword, count, created_at)
```

### 采集商品字段

| 字段 | 来源 | 说明 |
|---|---|---|
| `goodsId` | `goodsId` | 商品 ID |
| `title` | `title` | 中文标题 |
| `enTitle` | `pageAlt` | 英文标题 |
| `image` | `thumbUrl` | 主图 |
| `price` | `priceInfo.price` | 单位分 |
| `sales` | `salesNum` | 需解析单位 |
| `mallId` | `mallId` | 店铺 ID |
| `url` | `seoLinkUrl` | 商品链接 |
| `tags` | `goodsTags[].text` | 营销标签 |

---

## 采集原理

```js
// Temu 商城页面的全局数据
window.rawData.store.goodsList   // 40 条/页
```

每条的 `data` 字段包含完整商品信息。通过 Pi 浏览器桥（CDP）在页面上下文读取。

---

## 已确认的接口清单

### 卖家后台（`agentseller.temu.com`）

```
# 商品
POST /visage-agent-seller/product/query            商品详情（需 productId）
POST /visage-agent-seller/product/skc/pageQuery    商品列表 ⭐
POST /visage-agent-seller/product/draft/add        创建草稿
POST /visage-agent-seller/product/draft/query      读草稿
POST /visage-agent-seller/product/draft/save       保存草稿（需 anti-content）
POST /visage-agent-seller/product/add              发布商品

# 类目
POST /anniston-agent-seller/category/template/query  类目模板
POST /anniston-agent-seller/sizespec/query           尺码表
POST /anniston-agent-seller/sku/spec/byName/queryOrAdd 规格值

# 合规
POST /ms/bg-flux-ms/compliance_property/page_query
POST /ms/bg-flux-ms/compliance_property/query_detail
POST /ms/bg-flux-ms/compliance_property/edit_compliance

# 库存
POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock

# 资质
POST /mms/arbok/product_cert/query/list

# 认证
POST /api/seller/auth/loginByCode
POST /api/seller/auth/userInfo
```

### 中国站（`seller.kuajingmaihuo.com`）

```
POST /bg/quiet/api/auth/obtainCode   获取授权码
POST /bg/quiet/api/mms/userInfo      账号+店铺信息
POST /bg/quiet/api/mms/login         账号密码登录
```

---

## 未能突破的部分

### 1. 商品发布

**现象**：`product/add` 报「主销售属性不合法」

**根因**：
```
类目 12253（门口地垫）的 17 个属性
全部 isSale=false, isSku=false
→ 没有任何属性可以作销售规格
```

但 API 强制要求 `mainProductSkuSpecReqs` 非空。

**已修完 11 层参数校验**（类目链、仓储属性、商品属性、图片颜色、SKU 条码、SKU 仓储、商品名英文等），只卡在最后一层。

**可行方案**：
- 页面自动化（CDP 操作发布页，绕开参数校验）
- 或先手工建一个有颜色规格的商品做模板

### 2. 翻页采集

**现象**：所有页面滚动/点击都不追加商品

**根因**：
- 频道页固定 40 条，页面无翻页入口
- API `/api/poppy/v1/search` 返回 `{"intercepted": true}`，需签名

### 3. 库存修改

**现象**：`Must specify virtual inventory`

**根因**：`skuVirtualStockChangeList[].?` 的库存字段名未知（试过 20+ 个候选）

---

## 风险

1. **Temu 接口是未公开 API**，批量调用可能触发风控
2. **cookie 24 小时过期**，需重新换票（已自动化）
3. **中国站登录态约 7 天过期**，需手动重新登录
4. **接口可能随时变更**
5. **采集有频率限制**，已有保护机制

---

## 目录结构

```
temu管理工具/
├── server/
│   ├── api-server.mjs      HTTP API 服务
│   ├── db.mjs              SQLite 采集库
│   ├── sources.mjs         采集源配置
│   ├── throttle.mjs        限流保护
│   ├── num.mjs             数值解析（销量单位/价格单位）
│   ├── analytics-api.mjs   分析数据
│   ├── analytics.mjs       终端报表
│   ├── export.mjs          导出 CSV/JSON
│   ├── temu-client.mjs     Temu API 客户端
│   ├── cookie-reader.mjs   Chromium cookie 解密
│   ├── publish-builder.mjs 发布 payload 构造器
│   └── cli.mjs             命令行工具
├── src/
│   ├── api/                前端接口封装
│   ├── router/index.js     路由
│   └── views/
│       ├── collect/
│       │   ├── index.vue       采集库
│       │   └── analytics.vue   选品分析
│       └── temu/mall/
│           └── index.vue       店铺管理
├── data/
│   ├── temu.db             SQLite 数据库
│   └── export-*.csv        导出文件
├── docs/research/          调研文档
└── login-cdp.mjs           浏览器登录工具
```

---

## 文档索引

| 文件 | 内容 |
|---|---|
| `README.md` | 本文件 |
| `docs/research/knowledge-base.md` | 项目全貌与调研记录 |
| `docs/research/temu-seller-api.md` | 完整接口清单 |
| `docs/research/login-mechanism.md` | 登录机制详解 |
| `docs/research/PUBLISH_VERDICT.md` | 发布功能最终结论 |
| `docs/research/app-extract/` | 反混淆源码（29 个文件） |
| `docs/research/PROXY-ISOLATION.md` | IP 隔离 / 代理池实现说明（含未做项） |
