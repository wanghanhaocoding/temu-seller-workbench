# Temu 卖家工作台 · 核心手册

> **单一文档**：原 9 篇（功能手册 / 使用手册 / 手动验证 / 自动抠图操作 / 自动抠图方案 /
> 采集详情落地 / 开发笔记 / 竞品拆解 / 第三方工具调研）已全部合并到本文，按「篇」组织。
> 仍在 `docs/` 下独立存放的是**证据链材料**，不是功能说明：
> - `docs/contracts/` —— 契约端点点集、队列语义、对齐结论（`scripts/verify-contract-alignment.mjs` 强依赖）
> - `docs/research/` —— 逆向研究原始材料
> - `docs/audit/` —— 审计产物

## 目录

- [第一篇 · 功能手册（架构 / 模块 / API / 数据）](#%E7%AC%AC%E4%B8%80%E7%AF%87-%E5%8A%9F%E8%83%BD%E6%89%8B%E5%86%8C)
- [第二篇 · 使用手册](#%E7%AC%AC%E4%BA%8C%E7%AF%87-%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C)
- [第三篇 · 手动验证手册](#%E7%AC%AC%E4%B8%89%E7%AF%87-%E6%89%8B%E5%8A%A8%E9%AA%8C%E8%AF%81%E6%89%8B%E5%86%8C)
- [第四篇 · 自动抠图（操作 + 方案）](#%E7%AC%AC%E5%9B%9B%E7%AF%87-%E8%87%AA%E5%8A%A8%E6%8A%A0%E5%9B%BE)
- [第五篇 · 采集详情落地（`collected_goods.detail_json`）](#%E7%AC%AC%E4%BA%94%E7%AF%87-%E9%87%87%E9%9B%86%E8%AF%A6%E6%83%85%E8%90%BD%E5%9C%B0)
- [第六篇 · 开发笔记（踩坑与逆向过程）](#%E7%AC%AC%E5%85%AD%E7%AF%87-%E5%BC%80%E5%8F%91%E7%AC%94%E8%AE%B0)
- [第七篇 · 竞品功能拆解与复刻对照（淘金出海）](#%E7%AC%AC%E4%B8%83%E7%AF%87-%E7%AB%9E%E5%93%81%E5%8A%9F%E8%83%BD%E6%8B%86%E8%A7%A3%E4%B8%8E%E5%A4%8D%E5%88%BB%E5%AF%B9%E7%85%A7)
- [第八篇 · 第三方工具调研](#%E7%AC%AC%E5%85%AB%E7%AF%87-%E7%AC%AC%E4%B8%89%E6%96%B9%E5%B7%A5%E5%85%B7%E8%B0%83%E7%A0%94)

---

## 第一篇 · 功能手册（架构 / 模块 / API / 数据）

> 原 `FEATURES-OUR-TOOL.md`。回答「这个工具有什么、接口是什么、有哪些坑」。


> 只想“怎么用” → 第二篇 · 使用手册（使用手册）。
> 相关文档：
> - 开发踩坑与逆向过程 → 第六篇 · 开发笔记
> - Temu 卖家接口逆向清单 → [`research/temu-seller-api.md`](research/temu-seller-api.md)
> - 登录机制细节 → [`research/login-mechanism.md`](research/login-mechanism.md)
> - 竞品功能对照与复刻状态 → 第七篇 · 竞品功能拆解与复刻对照

---

### 1. 架构总览

```
┌───────────────┐   HTTP + X-API-Token   ┌──────────────────┐
│ 前端 Vue3     │ ─────────────────────► │ 后端 Node 22 ESM │
│ ant-design-vue│ ◄───────────────────── │ 原生 http :8787   │
│ Vite :5173    │      JSON              └────────┬─────────┘
└───────────────┘                                 │
                                        ┌─────────┴──────────┐
                                        ▼                    ▼
                                 SQLite（4 个库）      Temu 卖家 API
                                 本地缓存与日志        agentseller.temu.com
```

| 层 | 技术 | 位置 |
|---|---|---|
| 前端 | Vue 3 + ant-design-vue + Vite（无图表库，图形用 CSS/表格实现） | `src/`，`vite.config.js` |
| 后端 | Node 22 ESM，原生 `node:http`，无框架 | `server/*.mjs` |
| 存储 | better-sqlite3（WAL），4 个库 / 7 张表 | `data/*.db` |
| 外部 | Temu 卖家后台 API（国际站 + 中国站换票） | `server/temu-client.mjs` |

**端口**：后端 8787（只绑 `127.0.0.1`），前端 5173（Vite dev）。

---

### 2. 访问控制（安全边界，**不要放开**）

这套服务能触发对真实商品的**不可逆操作**，所以有硬性加固：

| 机制 | 实现 | 位置 |
|---|---|---|
| 只绑本机 | `server.listen(PORT, HOST)`，`HOST` 默认 `127.0.0.1` | `server/api-server.mjs` |
| 访问令牌 | 启动时读/生成 `data/api-token.txt`（0o600）；除 `GET /api/handshake` 外所有请求必须带 `X-API-Token`，否则 401 | 同上 |
| 前端换令牌 | `src/api/http.js` 启动时向 `/api/handshake` 取令牌并缓存；401 时清缓存重握手 | `src/api/http.js` |
| CORS 白名单 | 只对 `localhost/127.0.0.1` 的 5173/4173 回 CORS 头，**不用 `*`**；`Allow-Headers` 仅 `Content-Type, X-API-Token` | `server/api-server.mjs` |
| 拒绝陌生来源 | 请求带 `Origin` 且不在白名单 → 403 | 同上 |
| 同步 ⇄ 任务互斥 | 同步进行中启动任务 → 409；任务运行中触发同步 → 409（两者都打 Temu，同时跑易触发 40002 限流） | 同上 |
| 请求体上限 | 1MB，超限 413 | 同上 |
| 错误脱敏 | 非 ApiError 一律回「内部错误」，但**放行可操作信号**（登录过期/请重新登录/限流） | 同上 |

> 历史教训：早期版本 `server.listen(PORT)` 绑了 `0.0.0.0` + CORS `*` + 无鉴权，等于把「下架真实商品」的能力开放给局域网和任意网页；且 `decodeURIComponent` 在 try 之外，一条 `%E0%A4%A` 就能打崩进程。两处均已修复并回归验证。

---

### 3. 功能模块

#### 3.1 商品管理（`/temu/mall`）

| 功能 | 说明 |
|---|---|
| 列表列 | 图片（缩略图，可点开大图）、商品（名称 + **SPU/SKC/SKU 三个可点复制标签** + goodsId）、类目（叶子类目 + 三级路径）、申报价（区间，CNY；**已作废规格不计入**，另标「已作废 N 个」，悬停给出被排除的价格；未同步过状态的行回退旧区间并显式标「未同步」）、销量（累计 + 近7天）、状态（四档）、操作 |
| 筛选 | 搜索（商品名 / SPU / SKC / SKU / goodsId）、类目、在售状态四档、申报价区间（**按有效价**，口径同上）、销量的上限（**填 0 = 只看零动销**）、**含已作废规格**（有 / 无；「无」只匹配**明确没有**的，还没同步过状态的商品两边都不算）、**只看违规待整改** |
| 排序 | 最新/最早、价格升降、销量升降、名称 |
| 精确查询 | 搜索框输入 ≥6 位纯数字 → 自动识别是 SPU/SKC/SKU/goodsId（本地库优先，未命中转实时接口），命中后显示「匹配方式 + 来源」 |
| 全量轮播图 | 每行「轮播图」→ 实时取 `carouselImageUrls` 全集（+ SKC 图），可放大/翻页/看原图 |
| 单行下架 | 每行「下架」→ 实时下架该 SPU（二次确认） |
| 批量下架 | 勾选 → 顶部「批量下架」→ 弹窗选原因类型/文本/每批数量/演练或真下架 → 进度/停止/续跑/失败清单 |
| 导出 | 导出选中、导出全部筛选结果（CSV，含 SPU/SKC/SKU/goodsId/销量/申报价/图片链接/已作废规格数；申报价与列表同一个口径） |
| 同步 | 「**同步在售**（约 1 分钟）」按钮 + 次要的「全量四档」（约 3 分钟）：异步任务 + 进度轮询，把 Temu 最新数据拉到本地库。**只刷在售不会动其他档位的状态**（残留标记只在全量同步时计算） |
| 违规待整改 | 「**同步违规**」按钮异步拉全量（本地 2.3 万个 SPU 分批查，约 1-3 分钟）+ 进度轮询；「只看违规待整改」勾选筛出有违规的商品，行内显示「违规待整改 N」徽标，点开是该 SPU 的违规明细弹窗（**违规维度 / 违规站点 / 违规详情 / 整改意见 / 状态**，字段与 Temu 后台弹窗一一对应）。⚠ **「状态」列本工具未采集**（`queryViolations` 与 `product_violations` 表都没有该字段）→ 按「未采集」诚实空态显示，**不编造**平台状态；其余四列是真数据。明细存在本地库，点开是瞬时读库 |

> **违规待整改怎么同步的（踩过的坑）**：列表接口 `POST /api/kiana/mms/robin/searchForChainSupplier` 有**深度翻页限制**（第 60 页报「不允许深度翻页，请添加查询条件」、第 200 页报 `Exceeds 100 pages`），翻不出全部 2.3 万条。改用「本地 SPU 分批 + `productSpuIdList` 条件」：每批 100 个 SPU（`pageSize` 上限）、每批只有第 1 页 → 第 1 步只拿到**哪些 SPU 有违规**（行里的 `punishInfoList`，其 `details`/`suggestion` 为 null 的精简版），第 2 步才对命中的 SPU 逐个 `queryPunishInfo` 取完整明细（违规 SPU 占比很低，实测 207 个 SPU / 1422 条明细）。整轮无失败时才清理本地残留行，有失败则保留不删。实现见 `server/violation-sync-core.mjs`（CLI：`node server/violation-sync.mjs [--batches=N]`）。

#### 3.2 分布看板（`/temu/distribution`）

- **总览**：在售数、零动销数（+占比）、类目数、销量合计；可切换「在售 / 全部」口径
- **价格带分布**：¥0-2 / 2-5 / 5-10 / 10-20 / 20-50 / 50+，蓝条=商品数、灰条=其中零动销
- **类目分布表**：商品数/在售/零动销占比/申报价区间/销量合计，可排序
- **类目 × 价格带矩阵**：色阶表示密度
- **联动**：点条形/行/格子 → 跳商品管理页并**预填筛选**（类目 + 价格区间）

#### 3.3 店铺管理（卡片列表 → 店铺详情）+ 任务列表

> **布局对齐竞品**：店铺管理页是**店铺卡片列表**（一家店一张卡）；点卡片的「功能中心」进入
> **店铺详情页**（`/temu/mall/:mallId`）= 店铺信息 + 各任务配置 tab；「任务列表」（`/temu/tasks`）
> 只看历史/进度/续跑/失败清单。

**店铺管理页**（`src/views/temu/mall/index.vue`，对齐竞品）：筛选（店铺ID / 店铺名称 / 关联账号 / 更新时间）
+ 工具栏（一键运行 / 默认自动运行配置 / 刷新）+ 合规总览条 + 店铺卡片网格 + 前端分页。

**卡片数据全部来自既有接口的合成，不新增后端接口、不写库**：

| 信息 | 来源 |
|---|---|
| 卡片的存在依据（列出哪些店） | `account_mall` 绑定关系（`GET /api/accounts` 每个账号带回它绑的店铺）**∪** 当前会话的 `mallList` |
| 店名 / 托管类型（全托管·半托管） | 会话 `mallList`（`managedType`）；拿不到就不显示标签，不猜 |
| IP | 代理池按 `assignedMallId` 匹配（`GET /api/proxy/list`）；只陈述「已配置：host:port」，**不等于真的在走代理** —— 实测结论看「验证出口」 |
| 账号状态 | 该店所属账号的 `online` 三态（在线/离线/未检测）；没绑账号显示「未绑定账号」 |
| 正在执行的任务 | `GET /api/tasks/status`（每 5s 轮询）。**任务状态里没有 mallId**，任务只作用在当前登录的店铺上，所以只挂到「当前店铺」那张卡，其余卡片显示空态 |

**卡片动作**：「功能中心」（跳店铺详情页 `/temu/mall/:mallId`）/「更多」（IP管理 · 验证出口 · 解绑账号 —— 全部既有能力，按这一家店铺作用）。

> ⚠ **竞品有、我们还没有的（按钮在，但点了一律说「待接入」，不伪造）**：
> 「一键运行」「默认自动运行配置」「自动运行功能·配置」「店铺状态·启用开关」—— 后端没有自动运行调度，
> 也没有店铺级启用状态（现状是「账号管理」里的**账号级**是否启用）。

**店铺详情页**（`src/views/temu/mall/detail.vue`，对齐竞品详情页）：头部（托管类型头像 / 店名 / 店铺ID / 关联账号 /
账号状态徽标 / 刷新 / 返回列表）+ 顶层 tab：**店铺信息**（基本信息表：店铺名称 · 店铺ID · 关联账号 · 账号状态 ·
绑定时间 · 账号最近更新 · 代理IP · 会话可见性）+ **全部 20 个任务 tab**。

- 合并口径与卡片共用一份：`src/utils/shops.js`（`mergeShops` / `loadShops`），兩页不会漂。
- tab 写回 URL（`?task=<taskId>`）：刷新链接、或从列表页合规总览点数字，都能直达对应任务。
- 只挂载当前 tab 的配置面板：20 个面板同时挂载会各自拉一份配置。
- ⚠ **执行归属**：`POST /api/tasks/:type/start` 用的是**当前会话店铺**，而 `task_config` 按 `mallId` 存。
  所以打开「非当前登录店铺」的详情页时，任务 tab 顶部会显式告警：配置存到本店，但演练/真执行都作用在当前登录店铺。
  这不是 UI 缺陷，是期 1「后端只服务一个店铺」的真实边界（要跨店执行得一期支持或换登录账号）。
- 未做：店铺改名（后端只能靠重绑改 `mall_name`，会重置绑定时间）、店铺级启用开关。

**任务配置卡片**（`src/components/TaskConfigPanel.vue`，所有任务共用）：

| 部件 | 说明 |
|---|---|
| 范围 | 待办项输入 + 「选择商品」（从商品库勾选，支持选择本页/选择全部筛选结果）+ 「载入待办」（按任务自声明文案，如「按条件载入候选」/「载入全部 JIT 商品」）；候选可携带当前字段值作为筛选条件 |
| 字段 | 由后端 `task.fields` 驱动渲染（支持 `optionsFrom: 'categories'` 动态类目下拉） |
| 模式 | 演练 / 真执行（真执行必填确认令牌） |
| 按钮 | **保存配置** / **保存配置并立即执行**（对齐竞品的两个按钮） |

**保存配置**按「店铺 + 任务」持久化到 `task_config` 表；切回该 tab 会自动带出上次的字段与范围。

#### 3.3.1 任务列表（`/temu/tasks`）



通用任务引擎（`server/task-runner.mjs`）驱动，所有任务共享同一套能力：

| 能力 | 说明 |
|---|---|
| 演练模式 | `dryRun=true` **默认**，绝不写。演练逐条输出**将要发送的精确报文**（`POST <路径> <JSON body>`），可直接逐字校对；能只读预载的任务（价格/清关属性/合规/申诉）还会带上真实数据（命中条数、平台单价、待办类型等）。**预处理拉数据失败会把任务置为 error，不会伪装成「全部跳过」** |
| 真执行护栏 | 任务定义可声明 `confirmToken`（真执行必须带）+ `maxReal`（单次上限），不满足直接拒绝且不发请求 |
| 限速 | 逐项间隔（默认 1.5s）+ 每批暂停（默认 15s/20 项），演练也暂停 |
| 限流自适应退避 | 识别 `40002 / Network Timeout / Try again later` → 自动等 3s→6s→…最多 30s；连续 5 次暂停 60s |
| 重试 | 可重试类错误（超时/连接/限流）自动重试 3 次（间隔 3s、6s） |
| 停止 / 续跑 | `stop` 后可用 `resume(mode=failed)` 只重试失败项，或 `mode=remaining` 继续未完成项；**已成功的绝不重复执行** |
| 日志与失败清单 | 每条写入 `task_log`，失败清单可导出 CSV |
| 待办项输入 | 任务用 `item.{key\|keys}` 声明「一条待办长什么样」，前端据此渲染。**凡待办 ID 能从商品库直接取出（`productId`/`spuId`/`productSkcId`/`skcId`/`goodsId`/`skcList`）的任务，表单里会多一个「选择商品」按钮**：弹窗内可按商品名/SPU/SKC/goodsId 搜索、勾选（手写勾选列，**跨页累加不丢项**）、「选择本页」/「选择全部筛选结果」（上限 2000 条），确定后按任务的 keys 逐行拼成 `productId productSkcId` 形式追加到输入框（自动去重、缺字段的项会被跳过并提示）。像 `enrollId`/`priceOrderId`/`adjustId` 这类不属于商品库的 ID，**不显示选择器、而是显示「载入待办」**：调 `GET /api/tasks/:type/candidates`（只读，从平台分页拉当前待办，上限 500）把 ID 追加到输入框。按钮文案由任务自声明（`candidatesLabel`）：开启 JIT = 「载入商品列表（JIT 视图）」、关闭Jit = 「载入全部 JIT 商品」、核价/拒绝调价/批量取消报活动 = 「载入待办」——**这四个任务都不需要手输 ID**。候选支持 `line` 字段（一行多 ID），双键任务（如开通JIT的 `productId productSkcId`）也能一键填。两条通道都自动去重 |
| 计数自洽 | `ok + skipped + failed === done` 恒成立（`done++` 在 finally） |
| 队列语义（契约 §3 横向对照） | 任务定义可声明 `concurrency`（= 竞品 `pLimit(n)`，默认 `1` = 严格串行）、`sleepMs`（固定项间等待）、`reportData`（初始统计对象）、`retry`（`{maxRetry, intervalMs}`）。节奏优先级：调用方显式 `delayMs` > `def.sleepMs`（仅真执行，演练例外）> 引擎默认 `1.5s/项`；`retry` 不声明 = 引擎既有加固（3 次尝试 / 3s·6s）。**向后兼容**：不声明这些字段的任务行为完全不变（`concurrency` 默认 1 时逐项严格串行，`sleepMs` 默认 0 时不覆盖既有 `delayMs` 限速） |
| 统计与唯一停止点（任务侧 API） | `engine.count(name, delta=1)` 累加 `reportData[name]`（只在任务声明了统计口径时才有意义）；`engine.isRunning()` 是**唯一停止点**（`stop` 之后为 false，任务循环据此 return） |
| 只读输入校验 | `POST /api/tasks/:type/scan-input`（只读诊断）：对字段声明了 `check: 'dir'` 的目录做校验，回 `{ok, dir, imageCount, samples, error}`，**不建目录、不写文件、不调平台**；用于「侵权检测」这类目录型任务在执行前先看清输入目录有几张图 |

**当前 22 个任务（详情页的 tab，接口状态见徽标）**：

| 任务 | 状态 | 说明 |
|---|---|---|
| 下架商品 | ✅ **可用** | 按 SPU 下架其全部在售 SKC；上限 500/次，真下架需 `confirm="DELIST"` |
| 关闭Jit | ✅ **可用** | 对齐竞品 tab 的两个动作：①「关闭 jit」→ `POST /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit`，body `{productSkcIdList}`；②「顺带改价」→ `POST /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice`，body `{adjustReason:1, operateSource:30, adjustItems:[{productName,productSkcId,productId,supplierId,skuAdjustList:[{targetPriceCurrency,oldPriceCurrency,oldSupplyPrice,skuId,targetSupplyPrice,syncPurchasePrice:1}]}]}`；`calcPrice` 已复刻（type1 = 原价×百分比/100、type2 = 原价−元×100），**只处理 `forbid!==true` 且拿得到 `originSupplyPrice` 的 SKU**（拿不到只跳过改价、仍关 JIT）。JIT 商品行由 `beforeRun` 分页预载。真执行需 `confirm="CLOSE_JIT"` |
| 开通JIT任务 | ✅ **可用** | 对齐竞品 tab 的两个勾选项：①「是否开通 jit 功能」→ `POST /visage-agent-seller/product/skc/batchOpenJit`，body `{productSkcSubSellModeReqList:[{productId,productSkcId}]}`；②「修改库存数量」→ `POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock`，body `{productId, skcVirtualStockChangeDTOList:[{productSkcId, stockUpdateSource:1, skuVirtualStockChangeList:[{productSkuId, currentStockAvailable, virtualStockDiff}]}]}`，**只补 `virtualStock===0` 的 SKU**、diff=目标值（竞品默认 999）。SKU 行由 `beforeRun` 整批预载。真执行需 `confirm="OPEN_JIT"`，上限 500/次。⚠改变履约方式、改库存是真实写操作 |
| 修改期望到货 | ✅ **可用** | `POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea`，body `{exceptReceiveAreaConfigType, productSkcIdList}`（字段名是 **except**）；真执行需 `confirm="EDIT_DELIVERY"`，上限 500/次。区域取值目前只确认竞品默认值 `1` |
| 自动抠图 | ✅ **可用** | 商品实拍图 → Codex 按你给的话反推提示词 → **原样**发给豆包出图 → PNG 落盘。**免费通道**：`provider: doubao-web`（豆包网页版自动化，**免费**，需人工登录一次）。**不碰 Temu、不依赖登录态**。**提示词只有一种来路：Codex 反推即提示词** —— Codex 的返回值直接当最终提示词发给豆包，**不套任何模板**。这是使用者手工流程的复刻（他给 Codex 的那段话里已写全要求：铺满/只要正面/不要分段）。⚠ 曾有三种口径（`panel` 满版印刷面板 / `codex` 去背景商品图 / `direct` 反推即提示词）做下拉选择，2026-11-22 全部删掉，原因：除 `direct` 外每一种都会把 Codex 的描述再套一层模板，而模板里写死的「商品居中 / 四边留白 / 纯白背景」会冲掉指令里要求的「铺满 / 全铺满」（实测同一张收纳箱：套模板出白底商品图，不套出满版印刷图）；且 `panel` 建好后从没真用过。**两种用法**：① **真执行**（默认）—— 自动驱动豆包网页版出图并把结果图取回落盘，约 30~90 秒/张（豆包窗口会被带到前台：页面不可见时豆包的 React 不会提交渲染，回复和结果图都不会进 DOM）；② **演练**—— 只出提示词并写进留档目录（`prompts/<主干>.prompt.txt`；Codex 走 `~/.codex/config.toml` 里已配好的 provider，不新增密钥），把提示词贴到豆包网页版手工出图。**给 GPT 的反推指令可自定义**（默认文案 `server/cutout/ask-template.txt`；任务配置里的「给 GPT 的反推指令」优先于文件；按品类另写的要求走品类库）。真执行上限 200/次、关闭引擎重试（不重试轰炸免费额度）。**图源**：页面「图源（待整理）」卡可「立即拉取待整理图片」—— 复用淘金出海管线（专用窗口登录一次，orderStatus 0 = 待整理 → **商品实拍图**（`productSkcPicture`，1:1 高清 2400×2400；印刷稿仅兜底）→ **按 SKC 去重**（同 SKC 重复上传的不同 objectKey 只留一份）→ 按 `<SKC ID>.<ext>`（裸 ID，不带前缀）命名落进收件目录），并支持**服务端定时自动拉取**（开关 + 间隔 5/15/30/60 分钟；**默认关闭 = 手动拉取**）。**拉取状态可选**（待整理/待推送/生产中/已打包，默认待整理）。**抠图触发**：只有页面上的「演练」/「开始抠图」两种，没有服务端定时触发（自动抠图已于 2026-11-29 删除）。⚠ **背景口径已下线**：豆包网页版实测给不出透明底（返回无 alpha 通道），且满版图案本无「背景」可去，故抠图任务不再有 background 参数、页面也不再显示该选项。探针 `node scripts/probe-cutout-free.mjs` 保留为独立诊断工具。前台监控页 `/pod/cutout`（顶栏「AI设计」→侧栏「自动抠图」）：**无定时轮询** —— 收件目录 `data/cutout/in` 只在「立即检查」时扫，发现新图只提示不自动处理（额度相关，不能趁没人看着时跑）、「开始抠图」手动触发、四态列表（待处理/处理中/已完成/失败）+ 产物缩略按需预览 + **每行展示该商品自己的提示词**（逐商品一份，不共用）。`provider: ark` 为按张付费备选，默认不用 |
| 商品套图 | ✅ **可用** | 商品实拍图/主图 → 同商品多风格场景图（白底 rembg 本地抠图 / 细节特写纯代码裁剪 / 场景模板透视合成）。**默认路径零 AI 调用、零额度消耗**：白底走本地 u2net.onnx（`server/suit-image/rembg.mjs`，`onnxruntime-node` 只进 optionalDependencies，模型一次性下载到 `data/models/u2net/` 并 sha256 校验，之后零成本）；细节与场景走纯代码（`server/suit-image/detail.mjs` 的双线性裁剪 / `server/image-render/pipeline.mjs` 的透视合成，零新 npm 依赖）。产品形态对齐竞品 whole 模式：模板定义版式（`data/suit/templates/*.json`，图层数 = 每组素材数），素材组 × 模板交叉产出，`nameRule` 控制输出结构（默认 `%输出目录%/%模板名称%/%素材名称%/%序号%`，变体维度进素材名）。四条失败语义显式抛错（模板图层数无效 / 素材不足 / 产物为空 / rembg 模型不可用），不静默失败、不回退 AI。逐张维护 suite meta（`<outDir>/<素材组>.suite.json`），续跑只补缺失/失败的变体，**不照搬「同名即跳过」**。**AI 场景增强 = 可选开关默认关闭**（`aiSceneEnhance` + `provider` 双开关，启用才走付费 Ark 且带 maxReal=200 护栏）。真执行上限 200/次、关闭引擎重试。监控页 `/pod/suit`（顶栏「AI设计」→侧栏「套图场景生成」）：四目录卡 + 按素材组分组的「一套」进度 + 竞品参数面表单（图层前缀 / 对齐九值 / 缩放三值 / 保留画布 / PPI 自适应 / 使用图片尺寸 / 命名规则 / 模板选择模式 / SKU 样机开关）+ 变体开关 + AI 增强付费警示 |
| 批量取消报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/cancel`，body `{enrollIds, cancelReason}`（默认原因「申报错了」）；真执行需 `confirm="CANCEL_ENROLL"`，上限 500/次。只读列活动：`enroll/list` |
| 批量报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/submit`（semi 模式走 `/enroll/semi/submit`），body `{activityType, activityThematicId?, productList:[{productId, activityStock, activityEnrollPrivilegeType:0, sessionIds, skcList | siteInfoList:[{siteId,skcList}]}]}`；真执行需 `confirm="ENROLL_ACTIVITY"`，上限 200/次。⚠**报名会锁定价格/库存承诺**，`activityStock` 必须填真实值（不设默认） |
| 批量清关属性 | ✅ **可用** | 处理「属性调整待办」（走 `propertyTodo` api，非 compliance）：只读 `POST /visage-agent-seller/product/prop/adjust/task/pageQuery`（参数名是 `page`/`pageSize`）→ 本地匹配 productId → 确认走 `POST /visage-agent-seller/product/property/edit`（body `{productId, editScene:3, productProperties, propAdjustTypes, propAdjustTypeToRefPidMap}`，`buildConfirmParams` 已完整复刻）或拒绝走 `POST /visage-agent-seller/product/prop/adjust/task/reject`（body `{productId, propAdjustType}`）。真执行需 `confirm="PROPERTY_CONFIRM"`；无待办自动跳过 |
| 合规任务 | ✅ **可用** | 提交 SPU 合规信息（不改属性值，走竞品代码里真实存在的「无输入→原样透传模板」分支）：只读 `POST /ms/bg-flux-ms/compliance_property/page_query`（body `{page_num,page_size,spu_id_list}`）→ `.../query_detail`（body `{goods_id,spu_id,wait_task_list}`）→ 回填 `task_id/task_status` → `.../edit_compliance`（body `{cat_id,spu_id,group_sku_by_same_info:true,goods_id,template_edit_request_list}`）。真执行需 `confirm="COMPLIANCE"`；无合规待办自动跳过 |
| 订单合规 | ✅ **可用** | 对齐竞品 `orderCompliance` 组合任务，按 SPU 同时处理三类待办：①商品合规（复用上面的流程）②**实拍图** → 只读 `POST /api/flash/real_picture/list`（body `{spu_id_list:[spuId]}`）→ 写 `POST /api/flash/real_picture/upload_new`（body `{confirm_type:4, spu_id, goods_id, real_picture_info_list:[{position, is_same_sku, sku_photo_info_list:[{sku_id, image_list}]}]}`，由 `position_detail` 驱动）③**资质** → 只读 `POST /mms/arbok/product_cert/query/list`（body `{product_ids:[spuId]}`）→ `POST /mms/arbok/product_cert/query/detail`（body `{product_id,cert_type}`）→ 写 `POST /bg-lich-mms/cert/product/upload`。真执行需 `confirm="ORDER_COMPLIANCE"`；三类可单独开关。**资质已支持**：按**模板商品** `certDetail` 的 `inspect_report_files[].original_file_url` 复用提交（仅 `upload_status===6` 的项），**不需本地文件**（原先把「缺本地文件」当阻塞是误判） |
| 商品确认任务 | ✅ **可用** | **不用手输 ID**：待办清单由平台只读拉取 `POST /api/kiana/mms/robin/searchForChainSupplier`（body `{pageNum,pageSize:100,removeStatus:0,supplierTodoTypeList:[6]}`，行里的 `goodsId`；类型 6 = 商品待确认，来源：竞品 task 反混淆 + 实抓），待办项留空即自动载入（也可点「载入待确认商品」/「选择商品」/手输）；确认写 `POST /bg-brando-mms/goods/batchSupplierConfirm`，body `{supplierConfirmReqList:[{goodsId}]}`；**真执行不需要确认令牌**（无 `confirmToken`），上限 500/次（goodsId 为前台商品 ID）。契约 §2.14 的只读校对结论（端点一致；`MAX_PAGES=50` 与契约 `page>50` 无差异，但 `pageSize` 为 **100 ≠ 契约的 50**；不写 `reportData`；仍属 §4.2「发布卡死族」）见第七篇 §3.1 |
| 商品发布任务 | ✅ **可用** | **克隆发布**：以源商品 SPU 的详情为模板重建发布体并提交。流程：只读 `POST /visage-agent-seller/product/query`（body `{productId}`，**单数**）→ `server/publish-builder.mjs` 构造 → `server/publish-align.mjs` 对齐权威 schema（`utils__productPublishTemplate.js`）→ `POST /visage-agent-seller/product/draft/add`（body `{catId}` → `productDraftId`）→ `POST /visage-agent-seller/product/add`（payload 含 `productDraftId`，超时 90s）；失败时自动补 `draft/save` 兑底保留草稿。真执行需 `confirm="PUBLISH_CLONE"`，上限 10/次。**源商品自带类目链与已托管图片，故无需类目规格接口与图片上传链路**，绕开了竞品 Excel 路径的卡点。⚠**真发布不可逆且失败是常态**；标题默认沿用源商品，建议用「标题后缀」区分。**Excel 新建路径未实现**（见 §6 与 `stuck-items.md` 的「S-2 实测更新」） |
| 采集商品发布 | ✅ **可用** | **以本店商品为骨架 + 采集箱详情为肉**（Session 新能力，`server/publish-from-collect-task.mjs`）：只读 `POST /visage-agent-seller/product/query`（body `{productId}`，**单数**）取模板骨架 → `collected_goods.detail_json` 供肉 → `server/publish-template-merge.mjs` 合并（图片经 `materializePayloadImages` 素材化）→ `POST /visage-agent-seller/product/draft/add`（body `{catId}`）→ `POST /visage-agent-seller/product/draft/save`。**只到草稿，绝不做真发布（不调 product/add）**；`detail_json.fetchStatus !== 'ok'` 时直接拒绝建草稿。真执行需 `confirm="PUBLISH_FROM_COLLECT"`，上限 5/次。真写前打印完整写入清单（含不建议字段/换算假设/notAvailable）。**两道 R-03 闸门**：合并模块的 `meatFromDetailJson` 对非 ok 直接 throw（第 1 道），任务模块再做一次显式复核（第 2 道，纵深防御「防注入实现绕过」）。⚠ 第 2 道与写入清单里的 `fetchStatus` 都读 `meat.fetchStatus`，而它**曾经因为肉没带出该字段而恒为 null**（第 2 道从不生效、审计物展示假值）—— 已修（`meatFromDetailJson` 现携带真实 fetchStatus，由 `scripts/verify-publish-meat.mjs` 守着）。 |
| 核价任务 | ✅ **可用** | 先只读查单（`POST /api/kiana/mms/robin/searchForChainSupplier`，`priceReviewStatusList:[1]`）按 priceOrderId 匹配 → 提交 `POST /api/kiana/mms/magneto/price/bargain-no-bom`（semi 走 `/api/kiana/magnus/mms/price/bargain-no-bom/batch`），body `{priceOrderId, supplierResult(1=接受/2=降价), bargainReasonList:[], items:[{productSkuId, price}]}`（接受用平台 supplyPrice（分）；降价填元、内部 ×100）。真执行需 `confirm="SUBMIT_PRICE"` |
| 拒绝调价任务 | ✅ **可用** | 走 priceAdjust api（不是 nuclearPrice）：只读 `POST /api/kiana/mms/magneto/price-adjust/page-query`（body `{pageInfo:{pageSize,pageNo}}`，行里是 `adjustId`）→ 写 `POST /api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust`，body `{adjustList:[{adjustId, result:2, reason}]}`（`result:2` 即拒绝，reason 默认「无利润」）。列表由 `beforeRun` 整批预载。真执行需 `confirm="REJECT_PRICE"` |
| 批量推广 | 已下线 | `coconut/ad/*` 已知，但它走 `ads.temu.com` 独立授权（客户端**只消费不获取**，全库确认），本工具拿不到凭证。**2026-10-30 从任务中心下线** —— 原为占位 tab，点进去只报「尚未接入」，属无效功能面。要恢复见 `server/task-catalog.mjs` 注释 |
| 套图任务 | 已下线 | 素材接口已知（`phoenix-mms/material`）；AI 出图依赖竞品自家服务。**2026-10-30 同由占位下线** |
| POD 出图 | ✅ **可用** | 把实拍图做成可直接印刷的平面图案（POD 场景），**不碰 Temu、不依赖登录态、零边际成本**。**主线是「出图工作台」（顶栏「AI设计」）**：① 提示词自动化 —— `codex exec -i <图> -s read-only --ephemeral --skip-git-repo-check`（本机已装 CLI，走已有订阅）看图产出「图案描述」，再拼进可编辑的骨架模板（`{{SUBJECT}}`/`{{DETAIL}}`，宽高比接在句尾）。**只让 Codex 写描述、骨架逐字不变**，否则每次措辞都会漂；比例默认取**源图真实宽高比**（不是写死的 3:2 —— 实测默认值把纵向的沙滩巾图案裁坏过）。② 界面上显示提示词、可改、一键复制。③ 你手工贴到豆包网页版出图并下载 —— **出图这步不必再自动化**，理由见下方「为何不进豆包网页版自动化」；这一步的人工只几十秒（剩下 2 分钟是等豆包）。④ 图丢进**收件箱** `data/pod/received/`，点「接收最新一张」→ 工具 move 成 `out/<源图名>.<后缀>` 并写 `.prompt.txt` 留档；同名拒绘不覆盖，挂错可一键撤销。状态全用文件系统表达（输入目录有图=待办、`prompts/<名>.txt`=已出词、`out/<名>.*`=已归档），不建库表，你能直接看懂并手工干预。⚠ 顺序：源图放 `data/pod/in/` → 生成提示词 → 复制 → 豆包出图 → 下载丢收件箱 → 归档。**源图文件名决定产物名**，所以命名它时就有意义。 |
| POD 出图（批量·备用） | ⚙️ **可用但不作主线** | 同一条链路做成批量任务（店铺详情页 → `POD 出图` tab），用于**一次性批量赶货**。演练=只出提示词、不出图、不落盘（可出图前逐项审阅）；真执行上限 200/次。两个通道：`provider: doubao-web`（**豆包网页版自动化，免费**：独立 profile `userData/doubao` + 独立调试端口 9225，靠 `data-testid` 锚点操作，监听网络里 `/rc_gen_image/` 的响应后直下签名直链，实测 1920×1280 / 4MB 级 PNG，单张 3~4 分钟）与 `provider: ark`（火山方舟 API，`doubao-seedream-5-0-260128` 0.12 元/张，需 Ark Key）。⚠ **为何不作主线**：这是消费级网页 UI 的自动化，**DOM 一改就失效**（实测一小时里就撞到两个真坑：SPA 未水合导致找不到元素、窗口里攒出 about:blank 标签导致连错页面）；且换来的只是每天十分钟，却要押上一个**无法证明的账号风险**（已核：公开的豆包封号原因全在内容侧，没有一条是「用了脚本」，但也没人能给你安全背书）。量大时先撞的是免费额度，所以「值得自动化」与「额度够用」两个区间几乎不重叠。 |
| 违规下架申诉 | ✅ **可用** | 走客服 chat 会话（流程复刻自 removeProduct.js）：只读 `queryProductSkcBasicInfo`（body `{productSkcId, toolId}`）→ 构造内容 `{name, img, dataType:1, dataId:String(skcId), toolId}` → `POST /bg/cute/api/merchantService/chat/sendMessage`（body `{contentType:7, content}`）→ 轮询 `queryMessage`（body `{msgId, direction:2, limit:20}`）取回复。真执行需 `confirm="APPEAL_REMOVED"`；输入＝上面的「违规待整改」明细 |
| 属性待办 | ✅ **可用** | 用「模板商品」补齐属性调整待办（竞品 tab `propertyTodo`）：① `POST /visage-agent-seller/product/query` 查模板商品存在性（为空即报契约原文案「商品模板已被删除」）② 自检 `POST /visage-agent-seller/product/prop/adjust/task/pageQuery`（`{page:1,pageSize:20,productIds:[模板],propAdjustTypes:[1]}`，有结果即报「模板商品属性不完善」）③ 按模板类目翻页拉待办（`page>=1000` 才停，**不是** `page>50`）④ 只补模板里能补上的 `refPid`（有必填属性在模板里找不到值 → 整条跳过）⑤ 提交 `POST /visage-agent-seller/product/property/edit`（body `{productId, productProperties, editScene:1}`，区别于「批量清关属性」的 `editScene:3`）。队列语义：串行 + 固定 5000ms、无统计字段；40002 限流等 60s 重试、连续 3 次异常抛「重试多次失败」。真执行需 `confirm="PROPERTY_TODO"`，上限 200/次。⚠属性影响上架，默认演练 |
| 套装属性 | ✅ **可用** | 竞品 tab `suitProperty`（清关/套装属性模板双向匹配）：模板行由 `POST /visage-agent-seller/product/skc/pageQuery` 取（**模板只提供属性 payload**，操作对象始终是候选行）；候选来自 `POST /themis/seller/suit_property/new_query_list`（`{page,pageSize:25,maintainStatus:1,isCustomsSuit}`）；按「catId + 商品 SKU 规格名集合 + 单 SKU 规格名集合」三重匹配；匹配上后 `POST /themis/seller/sku_accessory_list/packing_list_detail` → `POST /themis/seller/sku_accessory_list/packing_list_edit` → 非 `directSubmit` 才轮询 `POST /themis/seller/sku_accessory_list/polling_todo_info` → `POST /themis/seller/suit_property/suit_detail` → `POST /themis/seller/suit_property/new_batch_edit`。模板来源必填（为空即报契约原文案「由于官方调整，当前清关属性模板已无法使用…」）；写请求 retry 2 次、`failNum>0` 报错；`/themis/seller/*` 族在 279 个日志里 0 命中 → **只有 static 证据**，正确性靠接口级断言 + 演练报文。真执行需 `confirm="SUIT_PROPERTY"`，上限 200/次。⚠会真实改写清关/套装属性，默认演练 |
| 侵权检测 | ✅ **可用** | 竞品 tab `aiInfringementDetection`（契约 §2.8）：输入＝本地**图片目录**，逐张判侵权 → 真执行把图 `copyFileSync` 进输出目录下固定的 4 个子目录 `正常图片` / `疑似图片` / `侵权图片` / `失败图片`（失败图复制进「失败图片」）。并发 `pLimit(30)`（工作区 `concurrency: 30`、无固定 sleep）、统计 `reportData = {normalNum, suspiciousNum, infringementNum}`（`engine.count` 累加）；分档 `classifyDirIndex`：0..50 正常 / 60<i≤70 疑似 / 0<i≤100 侵权（**51–60 落侵权档**，与 §2.9 不同、**不得归一化**）。判定文本来自**本地 AI 判定通道**（`provider`: `doubao-web` / `ark` / `fixture`），**不是竞品服务端**（竞品打 `temu/task_ai/generate_text`）；通道不可用**显式报错**、绝不伪造判定分，`fixture` 的分数在日志里标明来源。**不碰 Temu**。真执行需 `confirm="INFRINGE_DETECT"`，上限 2000/次 |
| 采集商品侵权检测 | ✅ **可用** | 竞品 tab `collectProductInfringementDetection`（契约 §2.9）：输入＝采集商品 JSON（元素 `{id, product_name, urls}`），对图片 URL 逐个商品判侵权，**只分类、不落盘、不碰 Temu**；并发 `pLimit(30)`、统计同上三项；分档 `classifyCollectIndex`：0..50 normal / 50<i≤70 suspicious / 70<i≤100 infringement（**与 §2.8 是两套边界**，分开实现）。判定通道同「侵权检测」（不可用显式报错）。真执行需 `confirm="COLLECT_INFRINGE"`，上限 2000/次 |

#### 3.4 采集商品（`/collect`、`/collect/analytics`）

- 采集 Temu 前台频道/搜索页（读 `window.rawData.store.goodsList`，一次 40 条）
- 本地库：`data/temu.db` 的 `collected_goods`
- 限流保护：`server/throttle.mjs`（最小间隔 3 分钟 / 每小时 6 次 / 每天 30 次 / 封禁冷却 30 分钟）。**状态文件损坏时不静默重置**：直接拒绝采集并回 **409**、消息里点名该删哪个文件与会丢失什么（以前是 `catch {}` → 空状态，等于把冷却与配额一起静默清零）；写状态是**原子写**（temp + rename），不会留下半截 JSON。最小间隔按**最大**的采集时间判（不拿数组末位当「最近一次」—— 时钟回拨/手改文件后会错）。
- 选品分析页：价格/销量分布、关键词统计
- 详情落地为 `collected_goods.detail_json`（**仅 `fetchStatus==='ok'` 才写入**，`partial`/`parse_error`/`rate_limited` 一律不落库）；列表用 `hasDetail` 零成本标记「详情可用」（不做 JSON 解析）；每次写入前逐条打印 `[write-manifest]`；只读出口与提取脚本下发见第 4 节采集段新增的两条路由。
- **「轮播图」查看（只读）**：列表里只显示**首图**（`collected_goods.image`），轮播图在 `detail_json.carousel.bannerList` —— 此前**没有任何入口**：采集页的「未接入项」把轮播图登记为待接入，但那条理由说的是 *image 列不可手改*（即「改图」），而「看图」从来没人单独处理过。现在**点行首图**或**操作列「轮播图」**都会打开只读弹窗（`a-image-preview-group` 九宫格：点开大图 / 左右翻页 / 「原图」新标签打开 / 复制全部 URL），数据源 `GET /api/collect/goods/:goodsId/detail`（⚠ 轮播图在第二层 `detail` 里，外层只有 `goodsId/fetchStatus/detailBytes`）。**纯只读，不产生任何写入**；空态区分「详情状态非 ok（没采到）」与「本来就没有」，不编造。**编辑/替换图片仍待接入**（image 列被后端白名单拒绝 + 无素材化入口）。类名/结构与商品页 `/temu/mall` 的「全量轮播图」保持一致。
- **「轮播图」编辑（批量编辑 → 轮播图页签，已接入）**：面板结构照竞品截图。上半是**暂存区**（蓝色「添加/替换图片」开关）：单选 `插入原图片列表 / 替换原图片` + `图片添加到第 [N] 张` + `添加图片：`（虚线上传框，可多选）+ 该块自己的 `取消 / 应用` —— **先选图 + 选模式 + 选位置，点「应用」才进下面的列表**。
  - **两种模式的语义（不让人猜：界面上一行提示会随模式 / 位置 / 张数实时变）**：插入 = 这 N 张插到第 X 张**之前**，原有图往后顺延；替换 = **从第 X 张开始逐张覆盖**，现有位置放不下的新图**追加到末尾**。两者都受 10 张上限约束，**超了显式拒绝**（提示「应用后会有 11 张…请先删掉几张再加」并保留暂存区），不静默截断。
  - **暂存区里的图还没进列表**：不点「应用」就点底部「确定」会被拦住（提示「暂存区还有未应用的图」），不会静默丢掉。
  - 下半：灰条「轮播图（可拖动图片调整顺序）」→ 白框内「标题 + N/10 徽标 + **单行横向滚动**的缩略图行（不换行，对齐竞品）+ 虚线 `+` 框」。原生 HTML5 拖拽排序（本仓无拖拽库）；第 1 张打「主图」角标 —— 因为发布链里 `payload.materialImgUrl = carouselImageUrls[0]`，**顺序真的决定平台主图**。
  - **每个选中行一块**（勾 1 行时与竞品完全一致；多行时每行独立，因为轮播图是逐商品的东西）。
  - **编辑在本地草稿里做，点「确定」才真上传 + 写回**：新选的图先用 `createObjectURL` 预览，中途取消不会在 `data/collect-images/` 里留孤儿文件。
  - **留底**：第一次人工编辑时把原 `bannerList` 存进 `carousel.collectedBannerList`，之后不再覆盖（人工编辑是覆盖性动作，没留底就再也回不到采集原样）；面板底部会显示「已人工编辑过（时间），原始 N 张已留底」。
  - 上限 **10 张**（来源：竞品面板的 `8/10`，同一平台的限额）；**至少 1 张** —— 清空等于把主图交还给模板。
  - ⚠ **一个容易踩的坑（已处理）**：本机图存的是 `http://127.0.0.1:8787/api/collect/carousel-image?...`，而图片路由要令牌。发布链的 `downloadToTemp` 原本是裸 `fetch`，会 **401**，而 `materializePayloadImages` 把失败当「保持原样」→ 结果是带着 `127.0.0.1` 的 URL 去发布。现在 `temu-material.mjs` 的 `localAuthHeaders` 对 loopback URL 补 `X-API-Token`（外部 URL 一字不加）。刻意没走的另两条路：把图片路由改成免鉴权（多一条 token 旁路）/ 把令牌写进 URL（`url.slice(-40)` 的日志会把令牌尾巴打出来）。
  - 守护：`scripts/verify-collect-carousel.mjs`（44 条，**起隔离实例 + 临时库**，不碰真实库；已登记进 `REQUIRED_MANIFEST`）。
  - ⚠ **一处刻意偏离**：竞品最新截图上的缩略图**看不到每图的「替换/删除」图标**（可能 hover 才显），我们**保留了**它们（快操作），与暂存区并存；另外幂等重选同一文件也能触发（选择前会清空 input.value）。
  - **落盘的本机图会被回收**：写回时把「这次被删/被换掉、且不再被新 `bannerList` 或留底引用」的图从 `data/collect-images/` 删掉（URL 里的 `name` 来自可写的 bannerList、**不可信**，删前再过 `safeName`，越界名直接跳过）。已知残余：上传成功但随后的写回失败时，那几张图会留在盘上（单次 ≤10 张、≤100MB）—— 不做全库扫描（要解析 2.4 万行 detail_json），代价不值。
- **列表首列「序号」（本机行号）**：本库没有自增主键（主键就是 `goods_id`），所以列表路由把 SQLite 的 `rowid` 一并当 `seq` 带出（`server/db.mjs`：`SELECT *, rowid AS seq`），前端渲染为「序号」—— **不改表结构、不回填、不动写入路径**（`upsertGoods` 的 12 列 INSERT 一字未动，红线守住）。语义：只在本机有意义、删过行会不连续、**与 Temu 无关**（表头 hover 里写明）。竞品这列是它们的自增短 ID；我们**保留** `ID` 列 = `goods_id`（用户裁定），序号是**另加**的一列。
- **页签区右侧**：`共 N 条`（当前页签 + 当前筛选）· `实时值（本页不缓存数字）` · **`采集插件`**（点开 = 安装引导弹窗：4 步 + 平台限流；内容取自 `extension/collect-assistant/README.md`，**不写扩展 ID** —— 那个值在 `api-server.mjs` 的 CORS 白名单里已有一份，再写一份必然漂）。⚠ 竞品那句「缓存 5 分钟，数量可能延迟」**没有照抄**：本页没有缓存（每次按当前筛选实拉），照抄就是假陈述。**位置照抄、话按真实情况写**：筛选卡与页签之间有一条同款蓝色横幅，内容是「采集记录只存在本机 `data/temu.db`，不会自动清理；同一 goods_id 重复采集不会新增」—— 竞品那句「采集记录保留 180 天，清理后仍保留去重标识」**没抄**，因为本库**没有任何清理/过期逻辑**（全仓只有按 goodsId 的删除与全库清空）。
- **左侧栏**：采集商品走自己的侧栏（`采集箱 / 选品分析`），不再挂 Temu 菜单（`src/App.vue` 的 `sideMenuItems` 新增 collect 分支）—— 与竞品这页的左栏一致。工具栏按竞品去掉「批量操作」文字标签、右侧加图标组（**保留了「执行方式 演练/真执行」开关**：那是安全边界，不是多余装饰）。图标组只放真的能用的两个：**↻ 刷新**（走切页签同一条取数路径）与 **⚙ 列设置**（真做列显隐：`COLUMN_TOGGLES` 白名单 + `localStorage` 持久化，坏数据/无痕/配额满一律当「全显示」不抛；「商品信息」「操作」锁死不可关）。竞品那组还有 T（密度）/⛶（全屏）两个图标 —— **没做**，因为那得真做功能，不想画皮。
- **筛选表单改为横向**（对齐竞品）：原来是 label 在上的竖向表单，竞品是 label 在左、右对齐、约占 25%。改用 `layout="horizontal"` + `label-col {span:6}` / `wrapper-col {span:18}`（实测 label 84px : 输入框 252px，比例与竞品一致）。顺带把「更多筛选」那个折叠区**搬进 a-form 内部** —— 原来是 form 的兄弟节点，里面的 a-form-item 是游离的（拿不到表单布局），搬进去后才吃到同样的横向 label，一页不会出现两种 label 方向。
- **商品标题改单行省略**（对齐竞品行高）：原来 `-webkit-line-clamp: 2` 截两行 —— 行高主要由这一格决定，实测改单行后行高 **94px**，与竞品齐平；完整标题仍可 hover 看到（给标题加了 `:title`）。
- **发布状态列 + 单行/批量发布**（draft-only 口径）：列表新增「发布状态」列，五态 `待发布 / 已演练 / 已建草稿 / 发布失败 / 已跳过`。**「待发布」由前端本地计算** —— 只读路由 `GET /api/collect/publish-status` 只回「有 `publishFromCollect` 任务日志记录的 goodsId」的最新一次结果（由 `server/publish-status.mjs` 的纯函数折叠 `task_log`），缺失即待发布，故无需让 API 去 join `collected_goods` 全表。**「已建草稿」= `product/draft/save` 成功（草稿已建），语义上不等于真发布**；真发布（平台上架端点）仍不实现、需人类单独授权。失败态 hover 展示 `task_log` 里那条 message（含真实原因），不做「失败」空壳。
- **「已发布」= 人工确认（W2）**：竞品的模型是「工具只建草稿 → 人在平台点发布 → 回工具**人工确认**（带可选 Temu 商品 ID）」—— 本工具此前**没有**能承载「人工确认」的持久记录（发布状态全是从 `task_log` 聚合派生），W2 补上这一层：新表 `collect_publish_state`（`goods_id` 主键 + `state/source/mall_id/temu_product_id/note/updated_at`，`source` 区分 `confirm`（人工确认）/ `imported`（W3 从竞品迁移的种子）），写读函数与迁移都在 `server/db.mjs`（幂等、可回滚、每次真写前打 `[write-manifest]`，非法入参显式报错）。**状态合并优先级（高 → 低）：① 人工确认态（`published`，`source='confirm'`）→ ② `task_log` 派生态 → ③ 导入种子态（`source='imported'`，只在 task_log 无记录时生效）→ ④ 待发布**；即**人工确认过的不被日志覆盖**（要回落到下层只能由人显式「撤销标记」，见 `POST /api/collect/goods/:goodsId/unconfirm-published`）。合并只有**一份实现**（`server/api-server.mjs` 的 `mergePublishStateEntry` / `collectPublishStatesFor`）：列表路由 `GET /api/collect` 的每个 item 多带一个**新字段** `publishState`（既有字段与语义一字未改；`withPublishState=0` 可关掉），批量读出口 `GET /api/collect/publish-states` 与两条写路由的返回值走同一函数，不存在第二份会漂移的合并逻辑。**自动路径禁写「已发布」**：只有人工确认路由写 `published`，行内成功态仍逐字「已建草稿（draft，待人类授权真发布）」；D3 口径的正式修订与全链验收由 W5 收口。
- 交互：工具栏填**模板商品 SPU**（必填）→ 选「演练 / 真执行」（默认演练）→ 真执行需填确认令牌 `PUBLISH_FROM_COLLECT` 并二次确认；单行「发布」按钮与批量「发布选中」按钮都走既有 `POST /api/tasks/publishFromCollect/start`（`items:[{key:goodsId, payload:{collectGoodsId:goodsId}}]`，`options:{templateProductId}`，`dryRun`）。真执行单次上限 5 项。发起后 5 秒自动刷新一次发布状态。

#### 3.5 核价管理（`/price`）

- 核价列表（按标签分页）、核价订单详情、申诉原因
- 接口：`price-compare.mjs`（`listOverall`、tab 统计等）

#### 3.6 登录与会话（`server/session-manager.mjs`）

三级回退：`data/session.json` 的国际站 cookie → 中国站 cookie 续期 → Temu 客户端 profile cookie。
中国站登录态**约 7 天过期**，过期后同步/下架会返回 `40001 登录过期，请重新登录`，到**账号管理页点那一行的「登录」**重新授权即可（用的是该账号自己的账号密码；登录进度是右下角浮窗，不阻断操作）。

#### 3.7 日日新生图（`/pod/sensenova`）

顶栏「AI设计」下的第二个页面。**纯生图工具**：填提示词 / 传参考图直接出图，不依赖实拍图和 Codex 提示词链路，**不碰 Temu、不依赖登录态**。

- **模型与接口**：`sensenova-u1.5-lite`（商汤日日新 U1.5 Lite，生成+编辑一体、支持 4K）。Base URL `https://token.sensenova.cn/v1`（可用 `SENSENOVA_BASE_URL` 覆盖，测试时用来指向本地假上游）；文生图 `POST /images/generations`，参考图编辑 `POST /images/edits`。
- **实现只有一份**：`server/sensenova-image.mjs` 是唯一的 HTTP 契约来源，页面（`/api/sensenova/*`）与命令行程序（`npm run image:sensenova`）都走它 —— 命令行的 `--dry-run` 展示的请求体与真正发出去的是同一个 `buildBody()`，不存在「预览和实际不一致」的空间。
- **密钥**：`data/ai-config.json` 的 `sensenovaApiKey`，与 Ark Key **同一个 0o600 文件**；优先级 env(`SENSENOVA_API_KEY`) > 文件。状态接口只回「有没有、从哪来」，保存时只动自己那个字段、不会把 Ark Key 挤掉。⚠ 若密钥来自环境变量，页面顶部会明确提示「在这里填不会生效」—— env 优先。
- **参考图上传走原始二进制**（`POST /api/sensenova/ref`，文件名走 query）：api-server 的全局请求体上限是 1MB，实拍图动辄几 MB、base64 还要再涨 1/3，塞进 JSON 必被 413。单张上限 30MB（与 Ark 通道同口径）。入口有两个 —— 右上角按钮点选，或**直接把图拖进参考图区**（整个区都是投放区；整页也拦了默放，避免拖歪一下浏览器就把页面当文件打开）。传完默认选中；同名是覆盖语义。
- **上游状态码要映射，不能透传**：上游 401/403/404 → **400**、429 → 429、5xx 与网络失败 → 502。不能把上游 401 原样抛给前端 —— `src/api/http.js` 见到 401 会当成「本机后端没授权」去清令牌重新握手，那是另一件事（实测过：无密钥打真实端点回 `{"error":{"code":16,"message":"Forbidden"}}`，且网关**先鉴权再校验路径**，错路径也回 401，所以按状态码补一句能照做的提示才有人能自己解决）。
- **`response_format:"url"` 的链接 24 小时失效** → 拿到就当场下载落盘，不留待以后。`watermark` 官方示例是 `true`，本页默认 **false**（印刷/Temu 场景禁水印）。`size` 有硬约束（32 的倍数、512–4096、比例 ≤3:1），**发请求前本地先校验**，报错不花配额。
- **产物** `data/sensenova/out/`，参考图 `data/sensenova/refs/`，用文件系统当状态（与出图工作台同一路子，不建表、刷新即真相）。每张产物旁边留一份同名 `.json`，记着当时的提示词与参数 —— 这个模型没有种子，要复现只能靠页面上的「复用」把参数填回去。
- 页面为 2K/4K 缩略图走 blob → object URL（`<img src>` 带不了 `X-API-Token`），所以图库默认只读最近 12 张、「加载更多」才多读，每次重读 revoke 上一批 —— 不做这套，点几十次刷新就能把内存吃满。
- 回归入口：`npm test`（库与命令行：`scripts/verify-sensenova-image.mjs`；HTTP 边界：`scripts/verify-sensenova-api.mjs`）与 `npm run smoke:sensenova`（真 Chromium 加载真页面走完一次出图）。⚠ 冒烟脚本的前端端口**必须落在 api-server 的 CORS 白名单里**（5173/4173）：POST 浏览器一定会带 `Origin`，代理又会把它原样转给后端，换端口就会 403「来源不允许」；GET 不带 Origin 所以能过 —— 这个坑只在写操作上炸。后端端口可以任意（页面走同源 + vite 代理）。

#### 3.7.1 展平提取（透视校正）—— 为什么「从实拍图取出图案」不能用生成式模型

上面那个页面里还有一张「展平提取」卡片，和生成无关：把商品实拍图斜拍变形的印花**原样**拉平成正视图。

**先说结论（这是实测得出的，不是预防性的）**：拿生成式模型做「图案提取」，**做不到**，而且不是提示词的问题。用真实产物说话 —— 拿同一张门垫实拍图做图生图提取，输出里：

- 鹅**长了两个头两张嘴**（橙色喙叠在一起）
- 原图那套**细密的小朵瓷绘花纹变成了大朵稀疏的花** —— 图案密度整个漂了
- 另一张（飞机行李箱）上，中间那架飞机和右边那架**焊在一起**，还有一条不属于任何一架的机翼横穿画面

根因：扩散/生成式模型**没有「复制」这个操作**。每一根线、每个字、每片花瓣都是从训练分布里重新采样出来的 —— 「鹅」「飞机」「花」它都会画，但画的是它心里的鹅，不是你那张图上的鹅。所以文字必乱、复杂结构必崩、细节密度必漂。提示词里写三十个「禁止…」「严格保留…」也**在数学上无法被执行**。

**这条链路的正确工具是几何变换**：图片里本来就已经有你要的完整图案，是 1:1 像素级的；唯一的缺陷只是拍摄角度带来的透视。所以：

```
点商品印刷区的 4 个角 → 解单应矩阵（homography）→ 逆映射双线性采样 → 拉平成矩形
```

结果逐像素就是原图的花纹：文字一字不差，鹅只有一个头，花纹密度完全一致，零幻觉。

- **数学在 `src/utils/warp.js`**（纯函数、零依赖，不碰 DOM/canvas）—— canvas 只负责取像素和回写。于是 `scripts/verify-warp.mjs` 能在 node 里直接跑**往返测试**：造一张已知图案 → 斜投到四边形上 → 按四角拉平 → 与原图案比对（实测平均色差 0.64/255，基本无损）。
- 该验证脚本刻意用两条**不依赖求解器**的性质先钉地基（否则正反用同一套求解器，错得一致也能对上）：**校正器契约**（输出四角 == 源图四角像素）与**直线不变性**（源图上的直线校正后必须还是直线 —— 实测偏离 0.65px，而斜拍图上是弯的）。另外配一条**证伪对照**：角点故意点错必须明显更差。
- 界面上：点的顺序任意（24 种排列都会归一到 左上/右上/右下/左下，否则点错顺序就白拉一次）；点可拖动微调，拖动时带**像素级放大镜**（1 CSS px 在大图上可能是 5 个原图像素，精度直接决定成品）；输出尺寸自动按角点边长估算，**不凭空放大**，放大时明确提示「几何展平不会增加细节」。
- **能力边界（必须知道）**：它只做几何。**不**修光照不均、高光反光、布料纹理、遮挡和相机噪点；也**不**增加分辨率。要更清晰只能拍更高分辨率的原图。如果照片里商品角被挡了或拍缺了，拉出来就是缺的。
- 另一条更省事的路：**供应商通常有平面图/源文件**。能要到就不必做这一步。

---

#### 3.8 账号管理（`/temu/accounts`）

**期 1：数据层 + 界面。** 侧栏「账号管理」此前是「还没开发」的灰项，现已可用。

- 一张表管账号：`ID`（**就是浏览器 profile 目录名** `userData/<id>`，与竞品口径一致）、账号、备注、是否在线、是否启用、是否自动重登、创建人、最后检测时间、创建时间
- 行操作：登录 / 绑定店铺 / IP管理 / 修改 / 删除；工具栏：+创建 / 批量删除 / IP隔离 / 刷新 / 自动检测开关 + 间隔（1/5/15/30 分钟，默认 5 分钟）
- **没有单独的「检测」按钮**：点「刷新」= 重拉列表 + 立刻按同一口径检测一轮（逐条串行、就地写回、不重置分页/筛选/勾选），
  结果用**一条**提示汇总「在线 / 离线 / 未判定」。行内少一个入口，检测跟着刷新走。
- **自动检测是页面级轮询**（只有本页开着才跑，离开即停；后端不做常驻定时 —— 与代理健康巡检同一口径）。
  每轮只测**当前页**里「已启用 且 绑定当前活跃店铺」的账号，其余行原样不动（期 1 只服务一个店铺，测别的账号
  只会把上次结论抹成「未判定」）；每轮结果就地写回表格并在工具栏显示「在线/离线/未判定」计数。
  **只检测、不登录** —— 判定离线不会自动重登（见下表）。

> **登录入口在行操作里**（工具栏**不放**登录按钮 —— 与竞品一致）。
> 点某一行的「登录」= 用**该行自己的账号与密码**登录（凭据由后端按 id 从库里取，前端不接触密码；
> 密码没存过会提示先去「修改」补上）。
>
> ⚠ **期 1 边界（刻意 fail-closed）**：后端只服务一个店铺（`MALL_ID`），登录用的浏览器 profile 也是按
> **店铺**分的（`userData/<mallId>`）。若该账号不是当前会话的账号，后端回 **409** 并说明原因 ——
> 因为拿另一个账号的凭据登进去会造成「B 的登录态写进 A 的 profile，请求带着 B 的身份走 A 的代理与指纹」
> （串店）。**跨账号登录需要期 2**（会话按账号存 + 解除 `MALL_ID` 硬编码）。
- **一账号多店铺**，但**一个店铺同时只属于一个账号**（换绑即从旧账号移走 —— 排他做在库里）
- **绑定店铺弹窗**是竞品那套**勾选列表**（不是手填 ID）：每行带 `全托管/半托管`（平台 `managedType`）、
  `已绑定`、`未分配IP/已分配IP` 三个标签 + 行内「分配IP」「解绑」，顶部有「一键分配店铺IP」；
  底部显示「已选择 N 个店铺」。其中「一键分配」走 `POST /api/proxy/auto-assign`（见 §4）
- 持久层 `server/account-db.mjs`：`accounts` + `account_mall` 两张表，落在 `data/temu.db`

**「是否在线」是三态**：`在线` / `离线` / `未检测`。`null`（从未检测，或本次也判不出来）
**绝不与 `false`（判定为离线）合并** —— 合并了 UI 就会把「查不了」显示成「不行」。

**创建/修改表单照竞品「创建Temu账号」完整复刻**：`账号`(必填) / `密码` / `国际站Cookie`(多行) / `备注` / `是否自动重登`(是·否，默认**是**)。
`ID` 不在表单里 —— 它由服务端自动分配（就是 profile 目录名），与竞品一致。

**凭据（密码 / 国际站Cookie）的纪律：只进不出。**

| 规则 | 说明 |
|---|---|
| 读口 | **只回 `hasPassword` / `hasCookie` 布尔位**，`password` / `global_cookie` 原文一律不出库、不上前端（与 `proxy` 的 `hasAuth` 同一口径） |
| 写入 | 空串或省略 = **不改**（否则「打开编辑框直接保存」就会把已存的密码抹掉） |
| 清空 | 必须显式传 `null` —— 刻意的动作，不会顺手发生 |
| 存储 | `data/temu.db` 的 `accounts` 表（该库已被 `.gitignore` 覆盖），与 `proxy.password` 同一处置口径 |

> ⚠ 本工具无本地登录用户体系，`createdBy` 默认 `local`（与 `createProxy` 同）。

**期 1 明确不做（别当成已具备）**：

| 项 | 现状 |
|---|---|
| 多账号登录 | ❌ 后端仍只服务一个店铺（`MALL_ID`）。「登录」按钮在账号不是当前活跃店铺时会**明确弹窗说做不到**，不做点了没用的假按钮 |
| 每账号独立 cookie / 会话 | ❌ `data/session.json` 仍只存一份（期 2） |
| 是否自动重登 | ⚠️ 只记录开关，调度未实现（期 3） |
| 「下载指纹浏览器」 | ❌ **不克隆**：本工具走自建指纹注入（`server/fingerprint.mjs`，按 mallId 确定性派生），理由见 [`research/PROXY-ISOLATION.md`](research/PROXY-ISOLATION.md) |

---

### 4. API 一览

> 鉴权：除 `GET /api/handshake` 外都必须带 `X-API-Token`。
>
> **入参口径（不静默）**：`page`/`size` 非整数 → 400 并点名参数（越界仍按既有语义钳制）；非法 `sort` → 400；
> 请求体不是合法 JSON → 400（此前会被静默当 `{}`，而 mall / ref-template / group / infringement
> 四条路由把「字段缺省/null」当**解绑**，等于静默破坏性写入）；无 body 与空 body 仍等同空对象。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/handshake` | 换取访问令牌 |
| GET | `/api/health` | 健康探针（**免鉴权**）：回 `{ok, startedAt, pid}`。`startedAt` 是进程启动时刻，给 `scripts/verify-server-fresh.mjs` 判断「跑着的服务是不是旧代码」用（改完 `server/` 忘重启就红）。只回非敏感信息，不回令牌/配置 |
| GET | `/api/session` | 登录状态 + 店铺列表。`malls[]` 每条：`mallId` / `mallName` / `mallStatus` / **`managedType`**（托管类型：0=全托管、1=半托管，�实测字段名；拿不到给 `null` 不猜 —— 绑定店铺弹窗那个标签用它） |
| POST | `/api/login` | 启动登录 |
| GET | `/api/login/status` | 登录进度 |
| POST | `/api/session/refresh` | 强制刷新会话 |
| POST | `/api/open-shop` | 打开店铺后台窗口。⚠ **UI 入口已按需求移除**（原在顶栏「打开店铺」按钮）；路由保留，需要时在任意页面调一次即可恢复入口 |
| GET | `/api/products` | 商品列表（q/catId/saleStatus/priceMin/priceMax/salesMax/hasInvalidSku/sort/page/size；非整数 page/size → 400） |
| GET | `/api/products/meta` | 统计 + 类目分布 |
| GET | `/api/products/:id` | 商品详情（实时） |
| GET | `/api/products/lookup` | 按 SPU/SKC/SKU/goodsId 精确查（本地→实时） |
| GET | `/api/products/distribution` | 分布看板数据 |
| GET | `/api/products/export` | 导出 CSV |
| POST | `/api/products/sync` | 启动同步任务 |
| GET | `/api/products/sync/status` | 同步进度 |
| POST | `/api/products/:id/offline` | 单个下架（实时） |
| POST | `/api/products/offline/batch` | 批量下架（旧接口，dryRun 默认 true） |
| GET | `/api/products/offline/status` | 批量下架进度 |
| POST | `/api/products/offline/stop` | 停止批量下架 |
| GET | `/api/products/offline/log` | 批量下架日志 / 失败清单 |
| GET | `/api/products/offline/jobs` | 批量下架任务列表 |
| POST | `/api/products/offline/resume` | 批量下架续跑 |
| GET | `/api/violations` | 「违规待整改」明细列表（page/size/productId/q；非整数 page/size → 400） |
| POST | `/api/violations/sync` | 启动违规明细同步（异步，与商品同步/任务中心互斥 409） |
| GET | `/api/violations/sync/status` | 违规同步进度 + 上次结果 |
| GET | `/api/tasks` | 任务类型清单（含 interfaceStatus） |
| GET | `/api/tasks/status` | 当前任务状态 |
| POST | `/api/tasks/stop` | 停止当前任务 |
| POST | `/api/tasks/pause` | 暂停当前任务：当前项跑完即停（不打断豆包/Codex 中途），项间等待/批间暂停/限流退避立即惊醒 |
| POST | `/api/tasks/continue` | 从暂停恢复 |
| POST | `/api/tasks/requeue` | 运行中插队（body `{items, options?, front?}`）：把指定项排到「下一张」，不必等整批跑完；已处理过的项会回退已完成计数。没有运行中的任务时回 `queued:false`，调用方降级为 start/resume |
| GET | `/api/tasks/jobs` | 任务列表（可按 taskType 过滤） |
| GET | `/api/tasks/log` | 任务日志 / 失败清单 |
| POST | `/api/tasks/:type/start` | 启动任意任务 |
| GET | `/api/tasks/:type/candidates` | 任务的只读候选待办（「载入待办」，不发写请求；可带 `options=<json>` 传入筛选条件） |
| POST | `/api/tasks/:type/scan-input` | 只读校验任务的目录型字段（body `{field, dir}`）：回 `{ok, dir, imageCount, samples, error}`，**不建目录、不写文件、不调平台** |
| GET | `/api/task-config` | 某店铺全部任务配置（`?mallId=`） |
| GET | `/api/task-config/:type` | 某任务的已保存配置（`?mallId=`） |
| GET | `/api/compliance-overview` | 合规总览：实拍图待办 / 合规信息待办 / 资质 / 类目属性 / 未读消息与通知（并发聚合，单源失败不影响其他） |
| POST | `/api/task-config/:type` | 保存某任务的配置（body `{mallId, options, scope}`，不依赖登录态） |
| POST | `/api/tasks/resume` | 任意任务续跑 |
| GET | `/api/pod-image/settings` | Ark 密钥状态（**只回「配没配 / 从哪来」，不回显明文**）+ 默认模型与分辨率档位 |
| POST | `/api/pod-image/settings` | 保存/清空 Ark 密钥（body `{arkApiKey}`，空串=清空；写 `data/ai-config.json` 0o600，**不进数据库、不进任务日志**） |
| POST | `/api/pod-image/prompt` | 预览单张图的提示词（body `{image, options}`；只读、不落盘、不花钱）。`image` 必须是**纯文件名**（过 `safeName`，带 `/`、`\`、`..` → 400）—— `options.inputDir` 本身可配是本工具的设计（用户指向自己的图目录），但文件名那半不开放 |
| GET | `/api/pod-image/doubao/status` | 豆包窗口状态（开没开 / 登没登；只读，不开窗口） |
| POST | `/api/pod-image/doubao/open` | 打开/复用豆包窗口（首次登录用；会在桌面弹窗且不自动关） |
| GET | `/api/pod-workbench/state` | 出图工作台全量状态（项列表 + 收件箱 + 四个目录绝对路径；每次现算不缓存） |
| GET | `/api/cutout/state` | 待抠图列表 + 四态计数 + 任务进度（扫 `data/cutout/in` 得出；不含背景口径，该字段已下线） |
| GET | `/api/cutout/state?src=<文件名>` | 抠图**原图**缩略（二进制；只认收件目录里已存在的文件，basename 收口挡路径穿越） |
| POST | `/api/cutout/open-folder` | 在系统文件管理器打开抠图目录（body.kind 只接受 input/out/prompt 三个白名单；不接受任意路径；目录不存在先建） |
| POST | `/api/cutout/remove` | 从列表删除（连带磁盘上的原图、产物、提示词留档，**不可恢复**；body.names 只接受收件目录内已有文件名，basename 收口防路径穿越；同步剔掉 in/index.json 对应条目） |
| GET | `/api/cutout/pull/status` | 图源拉取状态 + 淘金出海登录态（含 CDP 探测；单独查，不跟常规巡检走） |
| POST | `/api/cutout/pull` | 手动拉一次淘金出海「待整理」（orderStatus 0）订单图进收件目录（需专用窗口已登录，未登录回可操作错误） |
| POST | `/api/cutout/pull/settings` | 图源设置：自动拉取开关 + 间隔（5/15/30/60 分钟，落盘 data/cutout/pull.json；**默认关闭 = 手动拉取**） |
| POST | `/api/cutout/audit` | 产物自检全量复查：把 `data/cutout/out` 里每张 png 按「该图设定的比例」重算一遍（纯本地解码，不出网不花钱）。判据只留能判准的三条：能解码 / 宽高比符合设定 / 不是空白图（≥99.5% 像素接近纯白）。边框透明比例与白底比例只作参考信息记录 —— 实测豆包出的是 RGB 白底图且产物多为满版印刷图，用「边框必须纯白」判会全员误报。结果落 `data/cutout/audit.json`，页面据此标红并提供「重抠不合格」 |
| POST | `/api/cutout/ratio` | 逐张出图比例：body `{name, ratio}`。`ratio` 传 `null`/空串 = 清除覆盖、回到跟随全局默认（3:2）；可选档位 = 选择器原生 8 档 + `1:2`（后者走提示词补丁，见 §8），别的 400 并列出合法值。落盘 `data/cutout/ratios.json`（**不写 index.json** —— 那个每次拉取都重写，覆盖会被抹掉） |
| POST | `/api/pattern-swap/upload` | 套图输入图上传：raw 二进制 body + 查询串 `?role=base|pattern&name=<原文件名>`。base = 实拍场景底图（要保留的那张），pattern = 只要图案的那张。落盘 `data/pattern-swap/in/`，文件名由服务端生成（时间戳 + 安全化原名）。单张 30MB |
| POST | `/api/pattern-swap/generate` | 跑一次套图：body `{baseName, patternName, prompt?, ratio?}`。**同步等结果**（豆包网页版 1~4 分钟），前端要给 15 分钟超时。两张图按「第一张=底图、第二张=图案」顺序喂给模型，提示词默认用模块里的 `DEFAULT_SWAP_PROMPT`（保留场景/褶皱，只换表面图案） |
| POST | `/api/pattern-swap/send-to-cutout` | 把套图产物**复制**进抠图收件目录（`data/cutout/in`），body `{files:[]}`。「套完直接抠」不用手动搬文件；用复制而非移动（产物留在 out 里仍可预览/下载），重名自动加 `-1/-2` |
| GET | `/api/pattern-swap/image` | 取套图产物（`?file=`），二进制通道（`<img>` 带不了 X-API-Token，前端走 blob） |
| POST | `/api/cutout/ref` | 给某张首图上传一张**自定义参考图**（额外角度）：raw 二进制 body + 查询串 `?stem=<首图主干>&name=<原文件名>`，不走 JSON（base64 会撑爆 1MB 限制）；上限每张首图 4 张、单张 30MB。落盘 `data/cutout/refs/<stem>/NN-<安全名>.<ext>`（序号由服务端生成）。反推与出图时这张图会跟首图一起喂给 Codex / 豆包 |
| GET | `/api/cutout/ref` | 取自定义参考图（blob，`?stem=&file=`）：`<img>` 带不了 X-API-Token，所以前端走 blob 再转 object URL |
| POST | `/api/cutout/ref/remove` | 删除一张自定义参考图：body `{stem, file}`。删首图（`/api/cutout/remove`）时会连带清理该主干下的参考图，不留孤儿 |
| POST | `/api/cutout/category` | 逐张反推品类（页面行内下拉）：body `{name, category}`。`category` 传 `null`/''/'自动' = 清除覆盖、回到按「订单规格 + 商品名」的自动识别；只认「品类反推提示词」里已配的品类（手输新名字会造出没有 instruction 的空品类，静默退回通用指令）。落盘 `data/cutout/category-overrides.json`，同样不写 index.json。⚠ 覆盖表的键是**完整文件名**（`SKC99101221525.jpg`）—— runItem 里的 `basename` 去扩展名、`src` 带目录，三者不同，拿错就永远匹配不上 |
| POST | `/api/cutout/pull/open-login` | 打开淘金出海专用窗口并停在订单页（登录一次用；token 始终留在浏览器里） |
| POST | `/api/cutout/pull/import-login` | 导入登录态：把日常浏览器里的 taojin_auth 写进专用窗口（一次性；token 只进浏览器、不回显） |
| POST | ~~`/api/cutout/auto/settings`~~ | 已删除（2026-11-29）：服务端自动抠图整个下线，连同它的 cutout-auto 模块。它兼着的回填每分钟补漏已搬到 api-server 启动后的 `setInterval` |
| GET | `/api/cutout/categories` | 品类反推指令库（页面「品类反推提示词」编辑器用）：按**订单规格 + 商品名**认品类 → 把该品类的要求拼进 Codex 反推指令。两个字段都看是因为淘金的规格常是纯尺寸（「40cmX60cm」），品类词在商品名里（「长方形法兰绒地垫…」）；商品名优先，规格兜底 |
| POST | `/api/cutout/categories` | 整份替换品类库（编辑器提交整个列表，后端统一归一化校验；有一条不合法就整体报错、什么都不写，不做半保存） |
| POST | `/api/cutout/probe` | 免费探针（独立诊断，不再接进抠图任务）：用收件目录的一张图跑一次 Codex 反推 + 豆包网页版生成 + alpha 校验，写 `data/evidence/` 下的 cutout-probe.json 并回结论（body.image 只接受收件目录内已有文件名）。用途：验证豆包能不能出透明底 —— 实测结论是不可用（返回无 alpha 通道），故抠图任务不再有背景参数 |
| GET | `/api/cutout/state` | 自动抠图监控状态（收件目录待抠图列表 + 四态计数 + 任务进度；`?thumb=<图片名>` 回产物 PNG 二进制，basename 收口 + 白名单防穿越） |
| GET | `/api/cutout/settings` | 抠图配置：三个目录（收件/产物/提示词留档）+ 反推并发数。**服务端为真相源**（落 `data/cutout/settings.json`）—— 状态列表、拉取、缩略图、ref、自检、加宽、抠图任务全读这一份，所以改一处就处处生效。同时回 `resolved`（绝对路径）、`defaults`、`limits`（并发数 1~32）供页面展示与校验 |
| POST | `/api/cutout/settings` | 保存抠图配置（局部更新，只改传进来的字段）。空串/非法值回退到当前值不写坏配置；并发数夹到 1~32；原子写。回 `moved` 列出变了的目录 —— 旧目录里的文件不会自动搬，页面据此提醒 |
| GET | `/api/suit/state` | 套图产物列表 + 按素材组分组 + 四态计数 + 模板登记 + 任务进度（扫 `data/suit/{in,out,prompts,templates}` 得出；`?thumb=<图片名>` 回产物 PNG 二进制、`?src=<图片名>` 回输入图，basename 收口 + 白名单防穿越） |
| POST | `/api/pod-workbench/prompt` | 生成/取回某张图的提示词（body `{base, regenerate, ratio, subject}`；默认命中缓存即返回） |
| POST | `/api/pod-workbench/prompt/save` | 手工改过的提示词存回缓存（body `{base, text}`） |
| POST | `/api/pod-workbench/attach` | 归档：收件箱的一张图 move 成 `out/<名>.<后缀>` + 写 `.prompt.txt`（body `{base, file}`） |
| POST | `/api/pod-workbench/unarchive` | 撤销归档（产物移回收件箱，body `{base}`） |
| POST | `/api/pod-workbench/reveal` | 在资源管理器里打开工作台目录（body `{which}`：in/out/received/prompts） |
| GET | `/api/pod-workbench/image` | 图片预览（query `dir`+`name`；回二进制，不走统一 JSON 分发） |
| GET | `/api/sensenova/settings` | 日日新密钥状态（**只回「配没配 / 从哪来」，不回显明文**）+ 模型 / 尺寸档位 / 张数与参考图上限 |
| POST | `/api/sensenova/settings` | 保存/清空日日新密钥（body `{apiKey}`，空串=清空；写 `data/ai-config.json` 0o600，**与 Ark Key 同一个文件且互不覆盖**） |
| POST | `/api/sensenova/generate` | 日日新出图（body `{prompt, size, n, watermark, promptExtend, outputFormat, refs}`；`refs` 非空即改走参考图编辑接口做图生图）。上游 401/403/404 映射为 400、429→429、5xx 与网络失败→502（**不能透传 401**，理由见 §3.7） |
| GET | `/api/sensenova/gallery` | 图库（最新在前；带回留档的提示词与尺寸，供「复用参数」；query `limit`） |
| GET | `/api/sensenova/refs` | 参考图列表（`data/sensenova/refs/`） |
| POST | `/api/sensenova/ref/remove` | 删一张参考图（body `{name}`） |
| GET | `/api/sensenova/image` | 产物图预览（query `name`；回二进制，不走统一 JSON 分发） |
| GET | `/api/sensenova/ref` | 参考图预览（query `name`；回二进制）。**同路径的 POST 是上传**：body 就是图片原始二进制、文件名走 query 的 name —— 同样不走统一 JSON 分发，因为全局请求体上限 1MB 装不下实拍图 |
| GET | `/api/collect` | 采集库列表。筛选（与导出**同一份解析**）：`page/size/q/keyword/minPrice/maxPrice/minSales/sort` + **T2 新增** `goodsId`（ID 与「来源ID」两格共用；`goodsIdMode=both(默认/exact/fuzzy)`）、`extcode`（货号，detail_json 内 JSON 提取、无索引）、`groupId`、`infringementStatus`（整数或 `unset`=未检测）、`firstSeenStart/firstSeenEnd`（别名 `start/end`，采集时间范围，纯日期含当天）；**W2 新增** `goodsIds`（逗号分隔的 goods_id 白名单，≤500，走主键索引 —— 「已发布 / 发布失败」页签先取 id 集再取行）、`withPublishState=0`（不附 `publishState` 字段）；非法筛选值 → 400 + 具体原因（不静默忽略）。**每个 item 多带一个新字段** `publishState`（合并后发布状态，规则同下行；既有字段与语义一字未改） |
| GET | `/api/collect/stats` | 采集库统计 |
| GET | `/api/collect/publish-status` | 发布状态（只读聚合 task_log：按 goodsId 回「最新一次发布」的待发布/已演练/已建草稿/发布失败/已跳过；query 支持 taskType 与 limit）。**只反映自动路径**，「已发布」不在其中（见下行） |
| GET | `/api/collect/publish-states` | **合并后的**发布状态（批量读出口，W2）。query `goodsIds`（逗号分隔；**省略 ⇒ 任何有记录或有日志的 goodsId 全集**）、`taskType`（白名单，仅 `publishFromCollect`）、`state`（按合并后的态过滤，取值见下，非法 → 400）、`limit`（≤2000）。回 `{ok,taskType,priority,mergedStates,recordStates,recordSources,states,counts,total}`；`states[goodsId].state` ∈ `pending/published/dry_run/drafted/failed/skipped`，`origin` ∈ `confirm/task_log/imported/pending`（状态来自哪一层）。**合并优先级（高→低）：人工确认态 → task_log 派生态 → 导入种子态（`source='imported'`）→ 待发布**；人工确认过的不被日志覆盖（只能人工显式撤销），导入种子只在 task_log 无记录时生效。非法 `taskType` / `state` → 400 |
| POST | `/api/collect/goods/:goodsId/confirm-published` | **人工确认「已发布」**（本工具唯一的「已发布」写入口，W2）。body（全部可选，白名单）`{temuProductId, mallId, note}`；`state=/source=` 由服务端固定为 `published/confirm`，传了就 400（多余字段一律 400 并列出允许项）。写 `collect_publish_state`（**新表**，`collected_goods` 一个字节不动）、真写前打 `[write-manifest]`、幂等（同一 goodsId 重复确认是**更新同一条**）；goodsId 不在采集库 → 404、默认值/类型/长度非法 → 400（含空白 goodsId、含空格的 Temu 商品 ID、note > 500）；回 `{ok,record,publishState}`（`record` 为库内原始记录，`publishState` 为合并后状态） |
| POST | `/api/collect/goods/:goodsId/unconfirm-published` | **撤销人工确认**（反向动作，W2）。**只删 `source='confirm'` 那条**：W3 迁移来的 `source='imported'` 种子不受影响；撤销后合并状态自然回落到 task_log 派生态 / 导入种子 / 待发布。无可撤销记录 → 404（不静默报成功）；回 `{ok,deleted,goodsId,remaining,publishState}` |
| GET | `/api/collect/sources` | 采集源列表 |
| GET | `/api/collect/sources/:id/extract` | 取采集提取脚本 |
| GET | `/api/collect/analytics` | 采集库分析 |
| GET | `/api/collect/export` | 采集库导出 CSV |
| GET | `/api/collect/throttle` | 采集限流状态 |
| POST | `/api/collect/import` | 导入采集结果 |
| POST | `/api/collect/import-raw` | 导入扩展/剪贴板回传的原始页面数据（服务端 buildDetail 规范化，按详情门禁 fetchStatus===ok 落库） |
| POST | `/api/collect/delete` | 删除采集商品（本地库）。**同一个事务里同步清 `collect_publish_state`** —— 该表的写入侧本来就拒绝悬空记录，删除侧不跟着清就不对称，而 `goods_id` 是平台商品 id（删了再采同一件是常规操作），新行会立刻继承旧的 `published` + 旧 temuProductId，UI 每行直接显示「已发布」。回 `{deleted, publishStatesDeleted}` |
| POST | `/api/collect/prepare` | 准备采集任务 |
| POST | `/api/collect/throttle/clear` | 手动解除采集冷却 |
| GET | `/api/collect/goods/:goodsId/detail` | 采集商品详情（detail_json 只读；无详情返回 404） |
| GET | `/api/collect/goods/:goodsId/carousel` | 轮播图读出口（批量编辑→轮播图面板的数据源；回 `bannerList` + `limit` + 留底信息 `collectedCount`/`editedAt`；无详情 404）|
| POST | `/api/collect/goods/:goodsId/carousel` | 轮播图写回（**整表覆盖**：提交的是编辑后的完整顺序，第 1 张 = 平台主图位）。只动 `detail_json.carousel` 的 `bannerList` + `editedAt`/`editedBy`/`collectedBannerList`（**留底只在第一次写**）；空列表 / 超 10 张 / 非 http(s) → 400，无详情 → 404 |
| POST | `/api/collect/carousel-image` | 上传一张本地轮播图（**raw 二进制**，文件名走 `?name=`；同参考图上传口径 —— 全局 1MB JSON 上限装不下几 MB 的图）。落盘名由服务端生成，回 `{name,bytes,mime,url}`；扩展名不白名单 → 400，超 10MB → 413 |
| GET | `/api/collect/carousel-image` | 取本机轮播图（二进制；**仍要 `X-API-Token`**，没有开免鉴权旁路 —— 前端用 `responseType:'blob'` 取，发布链用 `localAuthHeaders` 补头）|
| GET | `/api/collect/goods/:goodsId/exists` | 采集箱存在性查询（只读；扩展点击前预检 —— 已在箱里即跳过采集：不读页面 / 不发采集请求 / 不写库，回 `{goodsId, exists}`） |
| POST | `/api/collect/detail/prepare` | 下发详情提取脚本（按 goodsIds） |
| GET | `/api/collect/groups` | 采集箱分组列表（只读；含每组商品数 `goodsCount`）。回 `{ok:true, groups:[…]}` |
| GET | `/api/collect/templates` | **商品模板列表**（采集页「商品模板管理」；对齐竞品弹窗的 ID/名称/类目筛选，query 同名字段可选）。真相源是 `collect_templates` **真表**（可增改删），不是从采集数据聚合 —— 竞品那张表有新增/编辑/删除/创建时间，聚合做不出这些。每项 `{id, name, catName, shopProductId, skuCount, createTime, updateTime, goodsCount, boundCount}`，另回 `nameMap`（模板ID→名字）供列表列显示。`goodsCount`=采集数据里引用该模板的项数，`boundCount`=`ref_template_id` 绑成它的项数（改绑后变），两者语义不同别混。⚠ `id`（淘金模板编号，`ref_template_id` 绑的是它）与 `shopProductId`（真正的店铺商品 ID，发布时要用它查商品详情）**不是一回事** |
| POST | `/api/collect/templates/create` | 新增商品模板。body `{name, catName?, shopMallId?, shopProductId?, skuCount?, id?}`。**`id` 可缺省**（竞品「创建商品模板」表单没有 ID 输入栏）：缺省时后端分配 `MAX(id)+1`；显式传仍可用（导入/修数据），重复 → 409 `TEMPLATE_ID_TAKEN`。`shopProductId` 是**店铺商品 ID**（发布时要用它查商品详情），与模板 ID 不是一回事。名称空/超64 → 400 且整条拒绝 |
| GET | `/api/collect/template-options` | 创建/编辑模板弹窗的下拉数据源：`shops`（来自 `account_mall`，含 mallId/mallName/account）+ `products`（来自采集数据 `raw.product_template.data.products[]`，含 productId/名称/类目/所属模板，实测 15 个真实商品）。**两者都来自本地库，不联网** |
| POST | `/api/collect/templates/update` | 改商品模板。body `{id, name?, catName?, shopProductId?, skuCount?}`。**ID 不可改**（它是 `ref_template_id` 的绑定键，改了会让引用全变悬空）；id 不存在 → 404；没有可改字段 → 400 |
| POST | `/api/collect/templates/delete` | 批量删除商品模板。body `{ids:[…]}`；**仍引用它的采集项会一并解绑**（`ref_template_id=NULL`，同一事务，不留悬空引用）|
| POST | `/api/collect/groups` | 新建分组；body `{name}`（去首尾空白、≤64 字）；重名 → **409**（`GROUP_NAME_TAKEN`）、空名/超长 → 400 |
| POST | `/api/collect/groups/rename` | 重命名分组；body `{id,name}`（不改 `create_time`）；id 不存在 → 404、重名 → 409 |
| POST | `/api/collect/groups/delete` | 删除分组；body `{id}`。**引用处理 = 级联解绑**：同一事务把仍挂在该组的行 `group_id` 置 NULL，回 `{deleted,unbound}`（**不静默丢数据**：`unbound` 随响应返回，商品行与其它列一字不动）；id 不存在 → 404 |
| POST | `/api/collect/groups/assign` | 批量设置/清除分组；body `{goodsIds:[…], groupId}`（`groupId:null` ⇒ 解绑）；悬空 groupId → 404；回 `{updated,goodsIds,groupId,missing}` |
| POST | `/api/collect/goods/:goodsId/mall` | **行级**绑定预发布店铺（写既有 `mall_id` 列；空串/null ⇒ 解绑）；body `{mallId}`；只改目标行、写前打 `[write-manifest]`；行不存在 → 404；回 `{ok,updated,goodsId,mallId,row}` |
| POST | `/api/collect/goods/:goodsId/ref-template` | **行级**绑定商品模板（写 `ref_template_id`；空串/null ⇒ 解绑）；body `{refTemplateId}`；行不存在 → 404 |
| POST | `/api/collect/goods/:goodsId/group` | **行级**设置本地分组；body `{groupId}`（null ⇒ 解绑）；悬空 id → 404 |
| POST | `/api/collect/goods/:goodsId/edit` | **行级编辑（白名单）**；body `{fields:{…}}`，只允许 `title / en_title / price(分,整数) / sales / tags / keyword`；`goods_id`/`first_seen`（及 `mall_id`/`group_id`/`ref_template_id`/`infringement_status`）一律 400 并指明该走哪条路由；逐字段校验类型/范围/长度，非法即整条 400（**不部分写**）；行不存在 → 404；回 `{ok,updated,goodsId,fields,row,editableFields}` |
| POST | `/api/collect/goods/:goodsId/infringement` | **行级**写侵权状态（写 `infringement_status`，供后续输入；当前无检测服务）；body `{status}`（整数；null/空串 ⇒ 清空；非法 → 400）；行不存在 → 404 |
| GET | `/api/price-compare` | 核价列表 |
| GET | `/api/price-compare/tabs` | 核价标签统计 |
| GET | `/api/price-compare/:id` | 核价订单详情 |
| GET | `/api/price-compare/:id/reasons` | 申诉原因 |
| GET | `/api/categories/:catId` | 类目模板 |
| POST | `/api/drafts` | 创建商品草稿 |
| GET | `/api/certificates` | 资质列表 |
| GET | `/api/proxy/meta` | IP 隔离·枚举与阈值（`sources`/`protocols`/`maxPerSubnet`/`statuses`/`pendingHost`）。前端下拉与上限提示的唯一来源，不在前端再写一份枚举。`pendingHost` = 「待回填」占位值，列表里「回填」链接的可见性靠它判断 |
| GET | `/api/proxy/list` | IP 隔离·列表 + `stats` + `subnet` 占用 + `groups` 双维度占用（一次拿全，避免前端连发三个请求）。**`stats` 与列表同一套筛选**（否则筛出空列表时状态标签还显示全池数字，看着像坏了）；`subnet`/`groups` **故意保持全池** —— 它们表达的是分配上限（同一 /24 ≤ `maxPerSubnet`）与归属维度，本就该跨筛选成立。query：`source`（manual/bit）/`status`（normal/expired/disabled）/`keyword`（ID 或 IP）/`mallId`/`createdBy`/`expireFrom`/`expireTo`/`createdFrom`/`createdTo`/`page`/`size`。记录带体检字段：`asn`/`ipType`/`exitIp`/`latencyMs`/`lastCheckedAt`/`lastCheckOk`/`lastCheckError`；**`lastCheckOk === null` 表示从未体检（不是 false）**。`groups` = `{ maxPerSubnet, subnets[], asns[], asnUnknown }`，未体检的已分配代理计入 `asnUnknown`（不归入任何 ASN 组，也不当「无风险」） |
| GET | `/api/proxy/:id` | IP 隔离·单条代理 |
| POST | `/api/proxy/create` | IP 隔离·添加代理（截图那个「购买IP」在本工具里换成语义等价的「添加IP」）。body `{source,host,port,protocol?,username?,password?,bitProfileId?,expireAt?,note?}`；`source=bit` 必须带 `bitProfileId`；缺 host / port 越界 / 非法 protocol 或 source / 有 user 无 pass / expireAt 不可解析 → **400**。**密码不回传明文**（读出口只给 `hasAuth`） |
| POST | `/api/proxy/:id/update` | IP 隔离·修改（只改显式传入的字段；`password` 留空 = 不改，避免「打开编辑框一保存就把密码清空」）；无字段可改 → 400 |
| POST | `/api/proxy/assign` | IP 隔离·一键分配。body `{ids:[…], mallId}`。三条规则：① 同一店铺只保留 1 个代理（自动解绑旧的）；② 同一 **/24 网段**活跃代理数 ≤ `maxPerSubnet`（默认 3）——超限返回 **409** 并指出是哪几段（硬阻塞）；③ **ASN 同源只提示不阻塞**（写进响应 `warnings`）——云厂商常成段分配，不同 /24 但同一 ASN 仍可能被归到一起，但 ASN 没有可引用的行业阈值，且「同一供应商给几个不同 /24」是常见采购方式，所以不自创一个数字去拦；`allowSubnetOverflow:true` 可显式绕过②（前端会弹二次确认，不静默）。依赖体检结果：未体检的代理没有 ASN，也就不参与③ |
| POST | `/api/proxy/unassign` | IP 隔离·解绑/移回池。body `{ids:[…]}`；回 `{released,ids}` |
| POST | `/api/proxy/auto-assign` | IP 隔离·**一键分配店铺IP**（对应「绑定店铺」弹窗顶部那个按钮）。body `{mallIds:[…]}`。逐店：已有可用代理 → 跳过；已绑定但不可用（停用/过期/占位/体检挂） → **跳过**（不重绑一条，否则旧的那条永远没人管，“一店一 IP”也被绕过）；否则从池里取一条**空闲且可用**的（口径与 `proxyForMall` 逐条对齐）并调 `assignProxies` —— 所以 /24 上限等规则照样生效。回 `{assigned:[{mallId,proxyId,host,port,protocol,lastCheckOk,lastCheckedAt}], skipped:[{mallId,reason}]}`。**逐店结果分开回**：有的成有的不成是常态（典型原因：池里没空闲了），不因为一个店失败就整批 500。`lastCheckedAt` 为 null = 该代理从未体检（按现有口径仍算可用，但体检没过会 fail-closed，前端会就此提醒） |
| POST | `/api/proxy/renew` | IP 隔离·一键续费。body `{ids:[…], days}`；以「当前过期时间与今天的**较晚者**」为基准累加（避免「已过期很久 + 续 30 天」比「今天过期 + 续 30 天」更早） |
| POST | `/api/proxy/delete` | IP 隔离·删除。body `{ids:[…]}`；回 `{deleted,ids}` |
| POST | `/api/proxy/health` | IP 隔离·**健康巡检**。body `{ids?: number[], timeoutMs?}`；不传 `ids` = 测所有「可体检」的（`enabled=1` 且已回填；**占位/未启用一律不测** —— 测了必然失败，徒增噪声）。串行探测（并发打多个代理易被供应商当滥用）；结果写回池子（`exit_ip`/`asn`/`ip_type`/`latency_ms`/`last_checked_at`/`last_check_ok`/`last_check_error`），回 `{checked, ok, failed, results[]}`。**`country` 只在原本为空时用实测值回填 —— 绝不覆盖用户显式选择**（国家决定指纹时区/语言，不能替用户改）。失败也写回（`last_check_ok=0` + 原因），**不会静默当通过**。手动触发，**无后台定时**（发真实外网请求的频率是使用者的决定）。**有界**：`ids` 一次最多 **100**（超了 400），且 5 分钟总预算用尽就停 —— 剩余未测的如实回在 `skippedByBudget`（不以静默冒充全绿），回体 `{checked, ok, failed, skippedByBudget, budgetMs, results[]}` |
| POST | `/api/proxy/verify-exit` | IP 隔离·**实测出口 IP**（「配置了」≠「真的在走」）。body `{mallId?}`（缺省用 `MALL_ID`，缺失→400）。在**该店铺的浏览器实例内部**开临时标签页访问 IP 回显服务，把实际出口 IP 拿回来与记录比对；回 `{browser, configured, exit, verdict, ok, reasons}`，`verdict` 为 `match`/`direct`/`ip-mismatch`/`country-mismatch`/`unverifiable`/`error` 之一（不是布尔值：「不一致」与「探测失败」必须能分开）。 |
| GET | `/api/wallet/meta` | 积分与购买·定价元数据（`balance`/`pointsPerYuan`/`pointsPerIpMonth`/`cycles`/`maxQty`/`countries`）。前端购买弹窗一次拿全，**不重复写死价格** |
| GET | `/api/wallet/quote` | 积分与购买·报价。query `qty` + `cycle`（month/quarter/halfYear/year）；回 `{ formula: '9000 × 1 = 9000', total, discount, cycle }` —— 复刻竞品「所需积分：9000 * 1 = 9000」那行算式。数量越界或周期非法 → **400** |
| GET | `/api/wallet/ledger` | 积分与购买·流水（append-only）。query `limit`（≤500）；回 `{records:[{id,delta,balanceAfter,reason,ref,note,createdAt}]}` |
| POST | `/api/wallet/topup` | 积分与购买·充值。body `{points, note?}`。**本工具无支付通道**：只登记积分，实际付款自行与服务商结算。非正整数/超上限 → 400 |
| POST | `/api/proxy/purchase` | 积分与购买·购买 IP。body `{qty, cycle, country?, note?}`。**两步同一事务**：建 N 条占位记录（`host=<pending>`, `enabled=0`）+ 扣积分。扣费失败自动删占位，绝不出现「钱扣了没 IP」。积分不足 → **402**（`INSUFFICIENT_POINTS`）。返回待生效记录，需 fulfill 回填 |
| POST | `/api/proxy/:id/fulfill` | 积分与购买·回填供应商下发的真实 host/port/user/pass。**回填成功才 `enabled=1`**；仅 `source=purchased` 的占位记录可回填，其它 → 400 |
| POST | `/api/proxy/sync-bit` | IP 隔离·从比特浏览器同步。未设 `BIT_API_URL` → **501** 并给出设置方法；已设但未实现同样 501 并说明需对接 `/browser/list`。**不返回假成功** |
| GET | `/api/accounts/meta` | 账号管理·枚举与当前活跃店铺（`onlineStates` / `activeMallId`）。前端不重复写枚举 |
| GET | `/api/accounts` | 账号管理·列表。query `id` / `account` / `note` / `online`（online/offline/unknown）/ `enabled`（1/0）/ `createdBy` / `createdFrom` / `createdTo` / `page` / `size`；每条记录一次带回它绑定的店铺（不做 N+1）。**`online === null` 表示从未检测，不是离线** |
| GET | `/api/accounts/:id` | 账号管理·单条（含绑定店铺）；不存在 → 404 |
| POST | `/api/accounts/create` | 账号管理·创建。body `{id?, account, password?, globalCookie?, note?, enabled?, autoRelogin?, createdBy?}`。`id` **就是浏览器 profile 目录名**（`userData/<id>`），省略则自动分配（现有最大 id + 1）；id 已被占用 → **409**；account 缺失或超长 → 400。**`password` / `globalCookie` 是凭据：写进去就再也读不回来**（读口只回 `hasPassword` / `hasCookie`）；`createdBy` 缺省为 `local` |
| POST | `/api/accounts/:id/update` | 账号管理·修改，**只改显式传入的字段**（`account` / `note` / `enabled` / `autoRelogin` / `password` / `globalCookie`）。凭据两条规则：**空串或省略 = 不改**（否则「打开编辑框直接保存」会把已存的密码抹掉）；**只有传 `null` 才清空**。无可改字段 → 400；不存在 → 404 |
| POST | `/api/accounts/delete` | 账号管理·批量删除。body `{ids:[…]}`；连带清掉这些账号的店铺绑定，不留悬空绑定 |
| POST | `/api/accounts/:id/check` | 账号管理·在线检测。**`online=true` 必须有平台证据**：只有当该账号绑定了当前活跃店铺时，才用现有会话真探一次 `userInfo`；绑定为空或都不是当前店铺 → 写回 `online=null` + 原因。**绝不把「判不出来」写成 `false`** |
| POST | `/api/accounts/:id/bind-mall` | 账号管理·绑定店铺。body `{mallId, mallName?}`。一账号可绑多店，但**一个店铺同时只属于一个账号**：换绑会先把它从原账号摘掉（排他做在库里，任何调用方都绕不过） |
| POST | `/api/accounts/unbind-mall` | 账号管理·解绑店铺。body `{accountId, mallId}`；回 `{released, accountId, mallId}` |
| POST | `/api/accounts/:id/login` | 账号管理·**用该账号自己的账号/密码登录**。凭据由后端按 id 从库里取（`getAccountCredential`，全仓唯一会交出凭据原文的出口，**绝不经路由返回**）；调用 `startLogin({credentials})` 前先写临时凭据文件（`TEMU_CRED_FILE`，0o600，跑完即删）—— 密码**不进命令行**（命令行会出现在进程列表里）。响应只回 `{started, reason?, loginAs, sessionAccountBefore}`，不含凭据。⚠ **fail-closed**：该账号未存密码 → **400**；该账号不是当前会话的账号 → **409** 并说明串店风险（跨账号登录属期 2） |

**IP 隔离的生效范围（两处，缺一即漏）**：

| 通道 | 实现 | 说明 |
|---|---|---|
| HTTP 接口（批量任务） | `server/temu-client.mjs` 的 `#req` 接 undici `ProxyAgent` | `buildClient` 从 `proxyForMall(MALL_ID)` 取该店铺代理；无代理则直连 |
| 浏览器（登录 / 打开店铺） | `server/proxy-relay.mjs` 本地中转 → `--proxy-server` | Chromium **不支持**带认证的 SOCKS5，必须中转代填凭据；登录也走代理（否则「登录本机 IP + 操作代理 IP」是关联信号） |

配套：profile 按 `mallId` 分目录（`profileDirFor`），一店一 profile；浏览器加
`--force-webrtc-ip-handling-policy=disable_non_proxied_udp` 防 WebRTC 绕过代理漏本机 IP。
实测证据与竞品对照见 [`research/PROXY-ISOLATION.md`](research/PROXY-ISOLATION.md)。

**「配了代理」≠「真的在走代理」——实测出口 IP**（`server/proxy-exit.mjs`）：

店铺卡片那张标签现在只说明**配置**（蓝色「已配置：`socks5h://host:port`」）——
从前它是绿色的「`IP: host:port`」，而浏览器其实在直连时它也会变绿，等于 UI 在替一个
从未被验证的事实背书。要看隔离到底生效没有，点**「验证出口」**：

| verdict | 含义 |
|---|---|
| `match` | 代理 host（IP 形式）与实测出口一致 |
| `direct` | 该店铺没配代理 —— 直连本机 IP 是**预期行为**，不算失败 |
| `ip-mismatch` | 实测出口与记录里的 host 不同。两种读法：① 代理没生效（要立刻查）② 供应商是网关/轮换出口（属正常，按国家比对） |
| `country-mismatch` | 出口国家与记录里的国家不符 —— 出口地与时区语言不一致是平台的强关联信号 |
| `unverifiable` | 代理用域名且没标国家，无法比对（补上「国家」即可） |
| `error` | 探针失败 —— **绝不当作通过**（这是新的静默假绿入口，门禁有断言守） |

为什么必须在浏览器里测、不能在 Node 里测：undici 的 `ProxyAgent` 与浏览器的
`--proxy-server` 是**两条独立链路**，Node 侧测通推不出浏览器走了代理 —— 那正是
「盲复用导致实际直连、却报告已隔离」那个缺陷的场景。
回显地址默认 `https://ipinfo.io/json`，可用 `TEMU_IP_ECHO_URL` 覆盖（国内网络与离线测试用）。

**代理 IP 质量自检**（`scripts/check-proxy-quality.mjs`，`npm run check:proxy`）—— 买之前验供应商、买之后验货；
分类器（ASN 提取 / 机房 vs 住宅）与后端体检共用 `server/proxy-quality.mjs`（单一真相源，不各写一份正则）：

```bash
npm run check:proxy -- --proxy socks5h://user:pass@1.2.3.4:1080 --expect-country US
npm run check:proxy -- --id 3 --webrtc   # 含 WebRTC 泄漏检测
```

测：连通性、出口 IP、归属地/ASN、**机房 vs 住宅**（ASN 启发式）、国家匹配、DNS 解析位置、
DNS 泄漏（近似）、**WebRTC 泄漏**（真实 Chromium）、同 `/24` 占用。
退出码 `0` 通过 / `1` 有 error / `2` 参数错误。
⚠ 明确无法检测「是否共享池」与「IP 历史信誉」——需向供应商确认。

**指纹隔离**（`server/fingerprint.mjs`）—— IP 隔离只解决网络身份，设备身份需要指纹：

| 层 | 手段 | 覆盖 |
|---|---|---|
| 启动参数 | `--lang` `--window-size` `--accept-lang` | 语言、窗口（内核级，最稳） |
| CDP 注入 | `Page.addScriptToEvaluateOnNewDocument` | 时区、UA、Client Hints、`hardwareConcurrency`、`deviceMemory`、屏幕、WebGL、Canvas 噪声、Audio 噪声 |

三条原则：**确定性**（按 mallId 哈希派生，同店铺永远同一套，指纹漂移比不变更可疑）、
**互异性**（不同店铺必须不同）、**地理自洽**（时区/语言由代理归属地决定）。
档位 `TEMU_FINGERPRINT_LEVEL=full|conservative|off`（默认 full）。

> 竞品实测只在用 `puppeteer-extra-plugin-stealth`（反自动化检测）+ 一个**无效的**
> `--fingerprint` 启动参数（A/B 实测 7 项指纹零变化），**没有**真正的指纹隔离。详见
> [`research/PROXY-ISOLATION.md`](research/PROXY-ISOLATION.md) 的「浏览器指纹隔离」附节。

> ⚠ **不要混淆**：竞品顶栏的「代理中心」是**分销返佣**页（邀请码 / 10% 分成 / 提现），
> 与 IP 隔离无关。本工具不做返佣，顶栏该项置灰并注明；IP 隔离入口在**店铺管理页的「IP管理」**。

---

### 4.1 与契约的差异登记（收口记录）

> 以下差异是**有意保留**的（不是待修问题）：契约描述的是竞品客户端的实现事实，本工具在少数地方用等价或更安全的方式实现。
> 登记口径：能判别的差异才写；实测「无差异」的也照样写出来（避免把「以为有差异」当成结论）。

| 编号 | 差异 | 为什么（契约 vs 工作区） | 风险 |
|---|---|---|---|
| D1 | base URL 运行时解析 | 契约把 3 个站点 base（国际站 `agentseller` / 中国站 `kuajingmaihuo` / 广告站 `ads`）散在各模块，第 4 个候选是 dev 代理；工作区把这些 host 字面量**只允许**出现在 `server/temu-base-url.mjs`（唯一来源），其余模块走运行时解析 | 低（单点、可断言）；换站只改一处 |
| D2 | 侵权检测的 AI 提供方被替换 | 契约 §2.8/§2.9 走竞品自家服务端 `temu/task_ai/generate_text`；工作区换成本地通道（`doubao-web` / `ark` / `fixture`，见 `server/ai-judge.mjs`） | 中（**不声称提供方等价**）；护栏：通道不可用即显式报错，**绝不伪造 index** |
| D3 | 分档边界保留两套、**不归一化** | 契约 §2.8 `classifyDirIndex`（51–60 落**侵权**档）与 §2.9 `classifyCollectIndex`（50<i≤70 才是**疑似**）本就是两套；工作区在 `server/ai-judge.mjs` 分别实现 | 低（如实保留差异）；归一化会改变落档结果 |
| D4 | 两个「无停止检查」例外 | 契约 §3 明确 `appealProductRemoved` 与 `orderCompliance` **没有** `isRunning` 检查；工作区所有任务都走逐项停止点（`engine.isRunning()`） | 低（工作区更安全）；但与契约「该两服务不可中途停止」的语义不同 |
| D5 | 统计口径只声明、不自增 | 契约 §5-C6 已确认 `productConfirm` / `productPriceAdjust` 的 `reportData` 声明后**无 `+=`**；工作区 `server/product-confirm-task.mjs` 同样不写 `reportData`（口径一致） | 低；**不得为「补齐」而自增**，否则与契约口径不一致 |
| D6 | 任务注册入口改为目录扫描 | 契约无此概念；工作区把注册入口 `server/tasks-all.mjs` 改成按 `server/*-task(s).mjs` 目录扫描（`task-catalog.mjs` 的 3 个占位最后加载） | 低（新增任务 = 新增文件，不再对注册文件产生写冲突） |
| D7 | 本店无 L2 下发的 `templateProducts[]` | 契约里模板商品来自服务端下发的 L2 payload；工作区没有该通道，改由操作者在 tab 里逐行指定模板 SPU/SKU/类目 | 中（需人工准备模板；本工具**不生成、不猜测**任何属性值） |
| D8 | `productConfirm` 的 `pageSize` 不同 | 契约 §2.14 调用点 `pageSize:50`；工作区 `PAGE_SIZE = 100`。两者页数上限一致（均 `MAX_PAGES = 50`，即契约的 `page>50` 硬上限） | 低-中（同样页数下拉到的待办更多）；靠「已成功的绝不重复执行」+ 500/次上限护住 |

---

### 5. 数据模型

| 库 | 表 | 用途 |
|---|---|---|
| `my-products.db` | `products` | 商品主表（23344 + 9 条本地残留） |
| | `sync_state` | 同步时间戳等 |
| | `task_job` / `task_log` | 通用任务与逐条日志（任务中心） |
| | `product_violations` | 「违规待整改」明细（`product_id` / `site_name` / `reason` / `details` / `suggestion` / `punish_start_at` / `synced_at`） |
| | `offline_job` / `offline_log` | 旧表（历史记录已迁到 `task_*`，保留不删） |
| `temu.db` | `collected_goods` / `collect_log` | 采集库 |
| `price-templates.db` | `price_template` / `price_template_size` | 价格模板 |

#### `products` 关键字段

| 字段 | 含义 |
|---|---|
| `product_id` | **SPU**（卖家后台商品 ID，也是下架用的 key） |
| `skc_id` | 该 SPU 的代表 **SKC** |
| `sku_ids` | 该 SPU 全部 **SKU ID**（逗号分隔；多 SKU 商品 7811 个） |
| `goods_id` | 前台商品 ID（15 位） |
| `sku_count` | SKU 数 |
| `price_min` / `price_max` | **申报价**区间（分，CNY；**含已作废规格**，保留历史口径） |
| `price_min_valid` / `price_max_valid` | **有效申报价**区间（分，CNY）：**已作废规格不计入**；NULL = 该行还没同步过 SKU 状态 |
| `sku_invalid_count` | 已作废规格数；**NULL = 还没同步过状态（不是 0）** |
| `sku_review_json` | 逐 SKU 申报状态 `{"<skuId>":[priceReviewStatus, supplierPrice]}`（详情抽屉按 skuId 关联用） |
| `sales_total` / `sales_7d` | 累计销量 / 近 7 天销量 |
| `image_url` | 主图 |
| `skc_top_status` | **在售状态四档**（见下） |
| `auto_delete_days` | 已删除商品的「剩余可恢复天数」 |
| `leaf_cat_name` / `cat1~3_name` | 叶子类目与三级类目路径 |

#### `priceReviewStatus`（SKU 申报状态）已知取值

| 值 | 含义 | 判定证据 |
|---|---|---|
| `2` | **已生效** | 2026-11-13 只读核对 SPU `49580487564`：`¥12.94`（收纳箱25cm\*25cm\*35cm）与 `¥14.92`（30cm\*30cm\*42cm）两个规格，卖家中心均标「已生效」 |
| `3` | **已作废** | 同一 SPU 的 `¥35.75`（收纳箱35cm\*35cm\*50cm），卖家中心标「已作废」 |
| 其它值与 `null` | **不猜** | 本工具未拿到可判定的语义 → 按「未同步/未标注」处理：既不算已生效、也不算已作废（同 `null` 不代表 0 的口径） |

为什么单列：作废规格的价格**仍从列表接口返回**，混进申报价区间就会把上限抬高 —— 同例 `price_max` 因此成了 `¥35.75`，而实际可售区间是 `¥12.94~¥14.92`。所以 `price_min_valid/max_valid` 与 `sku_invalid_count` 都按上表口径算，`hasInvalidSku` 筛选只认 `sku_invalid_count`（NULL 不算「无」）。

#### `skc_top_status` 四档语义（实测得出，务必按此理解）

| 值 | 含义 | 判定证据 |
|---|---|---|
| `100` | **在售** | 与卖家后台「在售」数一致（9997） |
| `0` | 不在售（已下架/未上架） | 数量最大（13040），`removeStatus=0` |
| `200` | **已下架 / 终止** | 与后台「下架/终止」tab 一致（155 → 下架 47 个后变 197） |
| `300` | 已删除（可恢复倒计时） | `removeStatus=1` + `autoDeleteRemainingDays` 24~26 |
| `-1` | 本地残留 | Temu 已不返回的老数据（9 条） |

> **口径陷阱**：不带筛选时列表接口返回的 `skcTopStatus` 是 SPU 的**代表状态**（9837），只有按 `skcTopStatus=100` **筛选**才是「至少一个 SKC 在售」的权威口径（9997）。同步就是按四档筛选逐轮拉取，所以四档计数能与接口逐一核对上。

---

### 6. 实测约束与坑（都是真金白银换来的）

| 坑 | 事实 | 应对 |
|---|---|---|
| 价格不能服务端筛/排 | 试过 8 个候选参数名（priceMin/priceMax/…）与 7 个排序参数名，**全被忽略** | 只能本地缓存 → 这就是「同步」存在的唯一理由 |
| 类目能筛 | `catIds: [id]` 生效（`catId`/`leafCatId` 无效） | 已用 |
| ID 搜索只能复数 | `productIds` / `productSkcIds` / `productSkuIds`，单数形式被忽略 | 已用 |
| 大整数精度 | SPU 11 位、SKC/SKU 12 位、goodsId 15 位，均 < 2^53 | 直接 `Number()` 安全 |
| `productCreateTime` 不可信 | 抽样在售商品全显示“当天” | 不作为任何判据 |
| 单页成本 | pageSize=500 → 13s / 6.24MB；上限 1000（且易 30s 超时） | 用 500 |
| 同步耗时 | 串行 4.6 分钟 → **并发 8**：在售档（约 9850 条）**实测 67 秒**、四档全量约 2.5~3 分钟 | 已并发化；**界面按钮默认只同步在售**；同步与任务互斥（同时跑会 409） |
| 下架接口限流 | 400ms/个 会被打成 `40002 Network Timeout`（实测 48 个里失败 12 个） | 1.5s/个 + 15s/批 + 自适应退避 |
| 下架参数 | `saleStatus: 0` 下架；`offSaleType: 2001` = **亏损下架**（已在后台核对确认）；`reason` 文本必填 | 已用 |
| 下架不可逆 | 后台原文：再次上架成功率随时间下降，即便立即尝试**部分地区不足 70%** | 默认演练 + 二次确认 + 单次上限 |
| 商品发布卡住 | `product/add` 强制要 `mainProductSkuSpecReqs`，但项目扫 250 个商品**都没有可用类目规格**；官方软件靠 `templateProductId` 模板商品 | 需先解决模板商品来源 |
| 前台限流 | 搜索页几分钟 5-7 次就触发（`pageSn: 10009`） | `throttle.mjs` 保护 |
| **两套类目体系**（易误判） | 列表/筛选/看板用的是 **叶子类目 `leafCat`**（发布商品时选的最末级类目，如「收纳箱」）；类目路径是 **`categories.cat1~3`**（平台展示类目，如「家居、厨房用品 / 收纳用品 / 衣柜收纳」）。**两套一一对应但叫法常不同**：在售里 72.7% 名称不一致（例：`收纳箱` ↔ `衣柜收纳`，都恰好 2865 个；`餐具晾干垫` ↔ `厨房用具和小工具`，都 1312 个） | 界面上路径已加「展示类目」前缀、列头有 tooltip；筛选下拉的数字**跟随状态筛选**（选「在售」就显示在售数，避免「下拉写 7868、列表只有 2865」的错觉） |
| 筛选下拉计数口径 | `categoryStats()` 同时返回 `count`（全库）与 `countOnSale`（在售） | 前端按当前状态挑一个显示 |
| 豆包出图的两个默认值 | ① `watermark` 官方默认 **true** → 结果右下角会被烧上「AI 生成」字样（而 Temu 禁水印/文字，POD 图案上带水印直接不能用）；② `response_format:"url"` 的链接**只有 24 小时有效** | 调接口时显式传 `watermark:false`，并**当场下载落盘**（代码里两处均已固定，见 `server/pod-image/ark.mjs`；`scripts/verify-pod-image.mjs` 有断言守着） |
| 豆包网页版自动化的两个事实 | ① 「下载原图」按钮**只在鼠标悬停时出现**，按它做完成信号会一直等不到（实测 180s 无信号）；② 出图结果在 `*.byteimg.com` 的**签名直链**上，页面 img 的 src 就是 4MB 级原图 | 不用悬停交互：改成监听网络里 `/rc_gen_image/` 的响应并直接下直链（`server/doubao-web.mjs` 的 `generateOne`）。另：`Page.navigate` 后不能立即找元素（SPA 未水合），改成轮询等待具体锚点 |
| 出图分辨率天花板 | 豆包网页版/Ark 图片生成场景都到 `2K` 级（实测豆包网页版输出 1920×1280），**没有 4K** | 做上架图足够；要更高精度印刷这就是天花板 —— 想再高只能换模型/外部放大，不是参数问题 |

---

### 7. 运维手册

```bash
# 启动（推荐：双击仓库根目录的 启动.cmd，同一条路径）
npm run start:app                 # 检查 8787/5173 → 缺哪个起哪个 → 就绪后开浏览器
npm run start:app -- --check      # 只报状态（退出码 0 = 两个都已就绪）
npm run start:app -- --dry-run    # 只打印将要执行的命令

# 停止（推荐：双击仓库根目录的 停止.cmd）
npm run stop:app                  # 停后端 + 前端 + 关掉启动器开的服务窗口
npm run stop:app -- --dry-run     # 只看会停哪些，不动手
#   安全规则：只结束后端命令行含 api-server.mjs / 前端含 vite 的进程，
#   或命令行带启动器签名（chcp 65001>nul && ）的服务窗口；身份不符则跳过并报出命令行

# 启动（开发）
npm run dev:all            # 后端 8787 + 前端 5173

# 只起后端
node server/api-server.mjs
# 只起前端
npx vite --port 5173

# 同步 Temu 数据（四档全量，约 3 分钟）
node server/product-sync.mjs
node server/product-sync.mjs --bucket=100     # 只刷在售档（实测约 56 秒）
node server/product-sync.mjs --pages=2        # 自测

# 任务引擎回归测试（桩客户端，不联网、不碰真实商品）
node scripts/verify-offline-task.mjs

# 登录（会开浏览器窗口）
npm run login

# 重启后端（改了 server/*.mjs 必须重启）
netstat -ano | grep ':8787' | grep LISTENING    # 找到 PID
powershell -NoProfile -Command "Stop-Process -Id <PID> -Force"
node server/api-server.mjs
```

#### 常见故障

| 现象 | 原因 | 解决 |
|---|---|---|
| 页面全部接口 401 | 前端没拿到令牌（后端换过令牌/页面是旧缓存） | 强刷 `Ctrl+Shift+R` |
| `40001 登录过期` | 中国站登录态过期（约 7 天） | 到**账号管理页工具栏**点「登录 Temu」重新授权 |
| 同步/下架报 `40002 Network Timeout` | Temu 限流 | 等几分钟，引擎会自动退避；失败项可「只重试失败项」 |
| 本地显示「在售」但后台已下架 | 本地是快照 | 点「同步 Temu」刷新 |
| `Invalid Login State` | 国际站 cookie 失效 | 重启后端或点「同步/登录」触发换票 |
| 采集 `pageSn: 10009` | 前台搜索限流 | 等 1-2 小时 |

---

### 8. 如何新增一个任务（三步）

以「修改期望到货」为例：

```js
// ① server/tasks/xxx.mjs（或并入现有文件）注册任务定义
import { registerTask } from '../task-runner.mjs';

registerTask({
  id: 'editExpectDelivery',          // 与 task-catalog.mjs 里的占位 id 一致
  label: '修改期望到货',
  confirmToken: null,                 // 若会影响真实数据，建议设一个
  maxReal: 500,
  interfaceStatus: 'ready',           // 改掉占位状态，前端 tab 变成可用
  fields: [ /* 表单字段描述，前端据此渲染 */ ],
  item: { key: 'productSkcId', label: 'SKC ID', hint: '每行一个' },   // 待办项 ID 字段（前端通用表单据 item.key / item.keys 解析）
  // 可选：批次级只读预处理，整批只调一次，返回值作为 preloaded 给每个 runItem。
  // 用它做「分页拉全列表 + 建索引」，不要在每个 runItem 里查列表（否则是 O(N) 查询，
  // 且容易只读到第一页而静默漏项）。预处理抛错会把任务置为 error，不会当成「全部跳过」。
  async beforeRun({ client, items, options }) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const r = await client.globalReq('/xxx/pageQuery', { page, pageSize: 100 }, { method: 'POST' });
      const rows = r?.pageItems ?? [];
      all.push(...rows);
      if (rows.length < 100) break;
    }
    return new Map(all.map((x) => [Number(x.productId), x]));
  },
  async runItem({ client, item, options, dryRun, preloaded }) {
    // ② 只写“这一项该干什么”，返回 {ok|skipped, message}；需要查表就用 preloaded
    const row = preloaded?.get(Number(item.key));
    if (!row) return { skipped: true, message: '不在待办列表' };
    if (dryRun) return { ok: true, message: '演练：将修改为 ' + options.area };
    await client.globalReq('/mms/turbo/supplier/pick/out/config/editExpectReceiveArea', { ... });
    return { ok: true, message: '已修改' };
  },
});
```

③ 前端 `src/views/temu/tasks.vue` 把该 tab 的表单接上（调用 `startTask('editExpectDelivery', {...})`）。

引擎会自动负责：演练隔离、限速、限流退避、重试、停止、续跑、日志、失败清单、计数。
**唯一要自己保证的是：`dryRun` 为真时绝不发写请求。**

---

### 采集商品发布（draft-only）验收结论

> 本节是 Session `20261030-ralph-collect-publish`（执行 run `run-d4f67591f059`）**TASK-011** 追加的收尾小节。
> **完整验收结论**（覆盖矩阵 / `R-01..R-15` 处置表 / 数字台账 / 回滚与备份 / 口径差与已知边界 / 未闭合项）见
> [`COLLECT-PUBLISH-VERDICT.md`](contracts/COLLECT-PUBLISH-VERDICT.md)（= `docs/contracts/COLLECT-PUBLISH-VERDICT.md`）。

#### 链路（draft-only）

采集箱 goodsId → `collected_goods.detail_json`（仅 `fetchStatus==='ok'`）→ 本店模板商品作骨架 →
`server/publish-template-merge.mjs` 合并 → `materializePayloadImages` 素材化 → `draft/add` + `draft/save`。

对应实现：`server/publish-from-collect-task.mjs`（draft-only 执行器，任务 id `publishFromCollect`）
+ `server/publish-template-merge.mjs`（骨架×肉合并）+ `server/temu-material.mjs`（素材化）。

#### UI 发布态文案（逐字）

自动路径五态：`待发布 / 已演练 / 已建草稿（draft，待人类授权真发布）/ 发布失败 / 已跳过`；
**W2 起另有合并态 `已发布`**（来源：人工确认 / 竞品导入种子），列表页签 = `全部 / 待发布 / 已发布 / 已建草稿 / 发布失败`。

（实现：`src/views/collect/index.vue` 的发布态页签与行内标签 `publishTagText(publishStateKey(record))`；
「待发布」由前端本地计算，无记录/无日志即为待发布；失败态 hover（`publishStateTip`）展示 `task_log` 原文。）

#### 边界（不静默）

- **自动/草稿路径不调 `product/add`，不做真发布**：自动/草稿路径终止于 `draft/add` + `draft/save`；行内成功态文案逐字是
  「已建草稿（draft，待人类授权真发布）」，**自动/草稿路径不得写「已发布」**。
- **「已发布」= 有界白名单（W5 修订口径，取代早先的「UI 绝不出现『已发布』」旧口径）**：**人工确认**
  （人在平台真发布后回工具标记，`source='confirm'`）与 **竞品导入种子**（W3 迁移，`source='imported'`）
  **可以**把「已发布」用作**已发布态** —— D3 的本意是「不得**谎报**」，人工确认是**如实**的。
  判据**不是** `includes` 真值判断，而是 `scripts/autotest/collect-publish/harness.mjs#assessPublishedLiteralD3`
  的 **7 区白名单 + 逐处枚举**（白名单外 1 处即失败 / 锚点缺失即失败 / 字面 0 次出现也失败）；
  旧口径「整个 `src/views/collect/index.vue` 不得出现该字面」已**废止**（同一条 `includes` 命令现在返回 `true`）。
- **一次真实 draft/save 需人类单独授权后手工执行，不属于 `npm test`**（本 Session 明文禁联网调平台接口；
  本次只做行为等价演练，产物 `data/evidence/collect-publish-e2e.json` 中 `productAddCalls=0`）。
- **工作区既有 `server/publish-clone-task.mjs` 仍含真发布路径**（`client.productAdd(payload)` 调平台 `product/add` 上架端点），
  它属上一 Session 的既有产物，**不在本 Session 授权范围**，不得重做。

---

## 第二篇 · 使用手册

> 原 `USER-MANUAL.md`。我要做什么 → 点哪里 → 填什么 → 会看到什么 → 注意什么。


> 这本是**怎么用**（操作手册）：我要做什么 → 点哪里 → 填什么 → 会看到什么 → 注意什么。
>
> | 想查什么 | 看哪本 |
> |---|---|
> | **怎么用**（页面、按钮、做某件事的步骤） | **本文** |
> | 功能与接口清单、数据模型、坑 | 第一篇 · 功能手册 |
> | 逐项验收（我照着点一遍确认没坏） | 第三篇 · 手动验证手册 |
> | 竞品怎么做的、复刻到哪一层 | 第七篇 · 竞品功能拆解与复刻对照 |

---

### 0. 一分钟上手

```
① 双击仓库根目录的   启动.cmd      → 它会起服务并打开浏览器
② 地址必须是         http://localhost:5173   （不能用 127.0.0.1:5173）
③ 首次使用：Temu → 账号管理 → 那一行点「登录」→ 完成登录
④ 要做批量操作：Temu → 店铺管理 → 卡片「功能中心」（进店铺详情页）→ 选任务 tab → 「演练」→ 保存配置并立即执行
⑤ 用完双击          停止.cmd
```

⚠ **默认永远是「演练」**。真执行会对真实店铺产生**不可逆**写入，必须显式填确认令牌。

---

### 1. 启动 / 停止

| 动作 | 双击 | 命令行等价 |
|---|---|---|
| 启动 | `启动.cmd` | `npm run start:app` |
| 停止 | `停止.cmd` | `npm run stop:app` |

- `启动.cmd` 会：检查后端 8787 / 前端 5173 → 缺哪个起哪个（新开一个服务窗口）→ 等就绪 → 打开浏览器。
- **服务窗口别关**：后端日志都在那里，出问题要看它。
- 只想看状态：`启动.cmd --check`（退出码 0 = 都就绪）；只想看会执行什么：`启动.cmd --dry-run`。

---

### 2. 界面地图

#### 顶栏

| 位置 | 是什么 |
|---|---|
| 左 | 品牌字 `Temu 卖家工作台` |
| 中 | 主菜单：**Temu**（全部店铺/商品/任务功能）· **AI设计**（出图）· **采集商品** · 控制台/系统（灰=未开发） |
| 右 | 代理中心（灰，本工具不做返佣）· 用户名/头像 |

> **顶栏没有登录按钮** —— 登录在「账号管理」页那一行（见 §3）。也没有登录状态灯/打开店铺按钮（已移除）。

#### Temu 侧栏各页做什么

| 页面 | 用途 | 什么时候来 |
|---|---|---|
| **账号管理** | 管账号：登录、绑定店铺、IP管理、检测在线、改备注/密码/Cookie、删除 | 首次使用；换了账号；登录态过期 |
| **店铺管理** | 店铺卡片列表（一家店一张卡：店名/ID/IP/账号状态/正在执行的任务）+ 合规总览；点卡片「功能中心」进**店铺详情页**（店铺信息 + 各任务 tab ＝所有批量任务的入口）| 日常干活主战场 |
| **商品列表** | 本地商品库：按类目/价格/销量/状态/含已作废规格筛，批量下架、导出 | 选品、清理、批量下架 |
| **分布看板** | 价格带分布 / 类目分布（点条形或行可以钻取到具体商品） | 看整体结构 |
| **核价管理** | 平台核价单：看详情、看申诉原因 | 有核价待办时 |
| **任务列表** | 任务**历史**：看进度、看失败清单、续跑、导出失败项 | 任务跑完后 |

> 侧栏底部的 **订单处理 / 违规下架** 是灰的占位（还没开发，点了不跳转）；
> 其中「违规待整改明细」在**商品列表**页里，对应的批量动作是任务中心里的 `违规下架申诉`。

#### 采集商品 / AI设计

| 顶栏 | 侧栏 | 用途 |
|---|---|---|
| 采集商品 | 采集箱 | 采集 Temu 前台好货（本地库 + 详情） |
| 采集商品 | 选品分析 | 价格分布 / 采集源对比 |
| AI设计 | 出图工作台 | 把实拍图做成可印刷平面图案（POD） |
| AI设计 | 日日新生图 | 纯生图：填提示词 / 传参考图直接出图 |

---

### 3. 第一次使用：登录 → 建账号 → 绑店铺 → 配代理

#### 3.1 登录（必做第一步）

1. `Temu → 账号管理`
2. 若还没有账号记录：工具栏 **「+ 创建」** 填 `账号（手机号）/ 密码 / 国际站Cookie（可留空）/ 备注` → 确定
3. 在那一行点 **「登录」**
4. 弹出的浏览器窗口里完成登录（短信/滑块）
5. 右下角出现**登录进度浮窗**（不遮挡页面），跑完自动关闭

**关于「登录」的三件事**

- 它用的是**该行账号自己的账号+密码**（密码没存过会提示先去「修改」补上）。
- ⚠ **期 1 只能登当前会话那个账号**：如果这一行不是当前会话的账号，会直接报 409 并说明原因（**不会真的去登**）。原因：后端目前只服务一个店铺，拿另一个账号的凭据登进去会让它的登录态与这个店铺的代理/指纹混在一起（串店）。**要两个账号随意切，需要「期 2」**。
- 登录态**约 7 天过期**（中国站）。过期后同步/下架会返回 `40001 登录过期，请重新登录` → 回到本页该行再点「登录」。

#### 3.2 绑定店铺

行操作 **「绑定店铺」** 会弹出一个**店铺勾选列表**（不是手填 ID 的表单）：

```
选择需要绑定的店铺                          [一键分配店铺IP]
☐  Hearth Wares  「全托管」「已绑定」「未分配IP」        分配IP  解绑
   店铺ID: 634418231468795
                                         已选择 0 个店铺
```

| 元素 | 含义 |
|---|---|
| 勾选框 | 勾上 → 点「确定」就是绑定（可多选） |
| `全托管` / `半托管` | 托管类型（平台的 `managedType`：0/1）；取不到就不显示这个标签 |
| `已绑定` | 已绑到**当前这个账号** |
| `未分配IP` / `已分配IP` | 该店铺有没有代理；已分配时下面会写出 `协议://host:port` |
| **分配IP** | 只给这一个店铺配代理 → 打开 IP 隔离弹窗 |
| **解绑** | 仅已绑定的行有；把这个店铺从该账号移走 |
| **一键分配店铺IP** | 给**勾选的**店铺各挑一条空闲代理；一个都没勾时作用于**该账号已绑定的**店铺 |

- 规则：**一个账号可以绑多个店铺，但一个店铺同时只属于一个账号**（换绑会自动从旧账号移走）。
- 「一键分配店铺IP」可能会**逐店部分成功**：池里空闲代理不够时，弹窗会列出哪几个没分到以及原因。
- 「一键分配」会优先用**未体检过也算可用**的代理（否则新买的永远用不上）—— 所以分完它会提醒你
  「其中 N 条从没体检过，建议先体检」；**没体检过不阻塞**，但体检**没过**的代理会 fail-closed（那才会真的用不了）。
- 列表里「绑定店铺」列显示 `未绑定` 说明还没绑 —— 检测/在线判定需要有绑定关系。

#### 3.3 检测「是否在线」

- **没有单独的「检测」按钮**：点工具栏 **「刷新」** = 重拉列表 + 立刻检测一轮，写回 `是否在线 / 最后检测时间 / 失败原因`，
  并弹**一条**汇总提示（在线 / 离线 / 未判定）。
- **三态必须分清楚**：`在线` / `离线` / `未检测`。「未检测」= 查不了（不是"不行"），鼠标悬停看原因。
- 口径：**`在线` 必须有平台证据**（实探一次会话）。期 1 只能判定"当前正在使用的店铺"，其他账号会显示「未检测」并给出原因。

#### 3.4 配 IP 隔离（一店一代理）

- 工具栏 **「IP隔离」**（不勾选时作用于**当前正在使用的店铺**；勾选后作用于选中账号的店铺）→ 弹出代理池。
- 弹窗里：
  - **添加IP**：手工录入 `host / port / 协议(默认 socks5h) / 用户名 / 密码 / 到期时间 / 国家`
  - **购买IP**：用积分购买（先建待生效记录 → **回填**供应商给的 host/port/账号密码 才启用）
  - **一键分配**：把选中的代理绑给某个店铺（同店铺只保留 1 个；同 /24 网段活跃上限 3，超了会拦）
  - **一键续费** / **移入到（解绑）** / **删除**
  - **体检全部**：逐条实测连通性/出口 IP/ASN，结果写回池子
- **出口实测**（店铺管理页的「验证出口」）：在**该店铺的浏览器里**真访问一次 IP 回显服务，把实际出口 IP 拿回来比对 → 结论分 `实测一致 / 直连本机IP / 出口与配置不符 / 国家不符 / 无法验证 / 探测失败`。

> ⚠ 两条重要口径：
> 1. **「已配置代理」≠「真的在走代理」** —— 只有「验证出口」的实测结论才算数。
> 2. **体检未通过的代理会被视为不可用**（fail-closed）：登录/同步会明确报错并指到那条代理，**不会静默改走直连**。修好凭据后重新「体检」即可自愈。

#### 3.5 店铺详情页（店铺信息 + 任务 tab）

- 入口：店铺管理页卡片上的 **「功能中心」** → `/temu/mall/<店铺ID>`；右上「返回列表」回去。
- **店铺信息** tab：店铺名称 / 店铺ID / 关联账号 / 账号状态 / 绑定时间 / 账号最近更新 / 代理IP / 会话可见性。
- **其余 tab 就是 20 个任务**（下架商品、批量报活动、核价任务…），每个 tab 里是同一张配置卡片（范围 + 字段 + 演练/真执行 + 保存配置）。
- 任务 tab 会写进 URL（`?task=核价任务` 之类的 id），把链接收藏起来就是直达。
- ⚠ **执行归属**：任务的演练/真执行**总是作用在当前登录的那个店铺**上（期 1 后端只服务一个店铺）。
  如果你打开的是另一家店的详情页，任务 tab 顶部会显式告警 —— 那里的配置会存到这家店，但跑起来打的是当前登录店。
  要真在那家店跑：先去「账号管理」用它的账号登录（不是当前会话账号会被 409 拒绝）。
- 未做：**店铺改名**（后端只能靠重绑改名字，会重置绑定时间）与**店铺级启用开关**。

---

### 4. 日常操作手册（按「我要做什么」找）

#### 4.0 通用套路：所有批量任务都一样

```
Temu → 店铺管理 → 在你那家店的卡片上点「功能中心」→ 进店铺详情页 → 选任务 tab
  → 范围：点「选择商品」从本地库勾选 / 点「载入待办」从平台拉（弹勾选表格）/ 留空=自动载入
  → 填该任务的字段（由后端声明，页面自动渲染）
  → 模式：演练（默认）  ｜  真执行（需填确认令牌）
  → 「保存配置并立即执行」
  → 进度与逐条结果去  Temu → 任务列表
```

- **配置会记住**：按「店铺 + 任务」保存，下次在详情页选同一个任务 tab 时自动带出。
- **演练**会逐条打印**将要发送的精确报文**（路径 + JSON），可以逐字校对，且**不发任何写请求**。
- **停止 / 续跑**：任务列表里可 `停止`，之后可「只重试失败项」或「继续未完成项」——**已成功的绝不重复执行**。
- **失败清单**可导出 CSV。

#### 4.1 批量下架（清理不想要的商品）

`下架商品` tab · 真执行令牌 **`DELIST`** · 上限 **500/次** · ⚠**不可逆**
- 按 SPU 下架其全部在售 SKC。可先从「商品列表」按销量/价格（**按有效申报价**）筛出目标再勾选。
- 价格被作废规格抬高的商品：在商品列表把「作废规格」筛成**含已作废规格**，这些商品要么去平台重新申报价，要么作为清理对象——不会再把它们的价格当成真实区间看完。
- 下架原因枚举 2001–2006，按需选择。

#### 4.2 关闭 JIT / 开通 JIT

| 任务 | 做什么 | 令牌 | 上限 |
|---|---|---|---|
| `关闭Jit` | 关闭 JIT 备货；可**顺带改价**（百分比 / 固定金额两种算法） | `CLOSE_JIT` | — |
| `开通JIT任务` | 开通 JIT；可**顺带补库存**（只补 `virtualStock=0` 的 SKU） | `OPEN_JIT` | 500 |

#### 4.3 到货与活动

| 任务 | 做什么 | 令牌 | 上限 |
|---|---|---|---|
| `修改期望到货` | 批量改 SKC 的期望收货区域 | `EDIT_DELIVERY` | 500 |
| `自动抠图` | 商品原图批量抠成去背景商品图（免费通道；背景口径见任务说明） | 无需令牌（上限 200/次） | 200 |
| `商品套图` | 一商品多风格场景图（白底 rembg 本地抠图 / 细节特写 / 场景模板透视合成；默认零 AI 调用；AI 场景增强可选，上限 200/次） | 无需令牌 | 200 |
| `批量报活动` | 报名营销活动（普通 / semi 双模式）| `ENROLL_ACTIVITY` | 200 |
| `批量取消报活动` | 退出已报名活动 | `CANCEL_ENROLL` | 500 |

> ⚠ **报名会锁定价格/库存承诺**，`活动库存` 必须填真实值（不设默认）。
> `核价/拒绝调价/批量取消报活动/开通JIT` 这几个任务**不需要手输 ID**，点「载入待办」即可。

#### 4.4 属性与合规

| 任务 | 做什么 | 令牌 |
|---|---|---|
| `批量清关属性` | 处理「属性调整待办」：确认(`editScene:3`)或拒绝 | `PROPERTY_CONFIRM` |
| `属性待办` | 用**模板商品**属性补齐其他商品的属性待办（`editScene:1`）| `PROPERTY_TODO` |
| `套装属性` | 清关/套装属性模板双向匹配后批量改写 | `SUIT_PROPERTY` |
| `合规任务` | 提交 SPU 合规信息（不改属性值，透传模板）| `COMPLIANCE` |
| `订单合规` | 按 SPU 同时处理三类待办：商品合规 / **实拍图** / **资质** | `ORDER_COMPLIANCE` |
| `商品确认任务` | 处理「商品待确认」队列（**不需令牌**）| — |

> `订单合规` 的**资质**是按**模板商品**的 `certDetail` 复用提交，**不需要本地文件**。
> 三类待办可单独开关；无待办会自动跳过。

#### 4.5 核价与调价

| 任务 | 做什么 | 令牌 |
|---|---|---|
| `核价任务` | 接受平台供货价，或填降价（元，内部×100 转为分）| `SUBMIT_PRICE` |
| `拒绝调价任务` | 批量拒绝平台调价（默认原因「无利润」）| `REJECT_PRICE` |

#### 4.6 违规下架申诉

`违规下架申诉` tab · 令牌 `APPEAL_REMOVED`
- 走客服会话流程：查 SKC 基本信息 → 发申诉消息 → 轮询回复。
- 输入来自「商品列表」页的**违规待整改明细**。

#### 4.7 发布商品

| 任务 | 做什么 | 令牌 | 上限 |
|---|---|---|---|
| `商品发布任务` | **克隆发布**：以源商品 SPU 详情为模板重建发布体并提交，可建草稿/可真发布 | `PUBLISH_CLONE` | 10 |
| `采集商品发布` | **以本店商品为骨架 + 采集箱详情为肉**，只到**草稿**，绝不做真发布 | `PUBLISH_FROM_COLLECT` | 5 |

> ⚠ 真发布**不可逆且失败是常态**（平台侧失败率高）。建议：先在标题上加后缀区分；先建草稿确认无误再发。
> `采集商品发布` 的「模板商品 SPU」必填（它提供类目与骨架）。

#### 4.8 采集商品与选品

- `采集商品` 页：采集 Temu 前台频道/搜索页 → 本地库；可按采集时间/名称/来源/货号/侵权状态筛。
- **左侧栏是「采集箱 / 选品分析」**（顶栏点「采集商品」进入）：这页不依赖 Temu 登录态，所以不把 Temu 那组菜单带过来。
- **列表首列「序号」**：本机库内行号（只在这台机器上有意义，**与 Temu 无关**；删过行会不连续）。真正的商品号是它右边那列 `ID`（= Temu 的来源 ID）。
- **页签区右侧**：`共 N 条`（当前页签 + 当前筛选）· `实时值（本页不缓存数字）` · **`采集插件`**（点开 = 采集扩展安装引导：4 步 + 平台限流说明）。
- **筛选卡下方那条蓝色横幅**：保留策略的如实说明 —— 记录只存本机 `data/temu.db`、**不会自动清理**、同一商品重复采集不会新增（已在箱里就直接跳过）。
- **批量改轮播图**：列表勾选行 → 工具栏「批量编辑」→ 左栏「轮播图」。
  - 上半是**暂存区**（点蓝按钮「添加/替换图片」开关）：先单选 **插入原图片列表 / 替换原图片**，再填 **图片添加到第几 张**，然后选图（可多选），最后点 **应用** 才进下面的列表；点 **取消** 就丢弃。
    - **插入**：新图插到第 N 张**之前**，原有图往后顺延。
    - **替换**：**从第 N 张开始逐张覆盖**；新图比现有位置多的，追加到末尾。
    - 界面上一行提示会随模式/位置/张数实时变，先看清再点应用。
  - 下半是轮播图列表：**拖拽可调顺序**；第 1 张带「主图」角标 —— **它就是发布到草稿时的平台主图**；每张图下也有 **替换 / 删除**（与暂存区两条路都行）；末尾虚线 `+` 框 = 追加到末尾。
  - 每行最多 **10 张**，**至少留 1 张**（清空等于把主图交还给模板）；单张超 10MB 或非 jpg/png/webp 会被拒（逐张说明）。
  - 点「确定」才真上传 + 写回；暂存区里没点「应用」的图不会被写回（会拦住并提示）。
  - 每行一块：蓝色 **添加/替换图片**（可一次选多张追加；单张超 10MB 或非 jpg/png/webp 会被拒）、每张图下的 **替换 / 删除**、虚线 `+` 框也是添加。
  - **拖拽图片可以调顺序**；第 1 张带「主图」角标 —— **它就是发布到草稿时的平台主图**，所以排序不是摆设。
  - 每行最多 **10 张**，**至少留 1 张**（清空等于把主图交还给模板）。
  - 点「确定」才真上传 + 写回：中途取消不会在磁盘上留残留文件。
  - **改之前的样子会自动留底**（第一次改时才存），面板底部会写「已人工编辑过（时间），原始 N 张已留底」；写回后**发布到草稿用的就是改后的图**。
  - ⚠ 只想看看、不改：用列表里的「轮播图」只读弹窗（点行首图也行）。
- **工具栏右侧 ⚙ 列设置**：勾选要显示哪些列（序号/ID/侵权状态/销量/预发布店铺/商品模板/采集时间）；
  「商品信息」「操作」**固定显示**（关掉表格就没法看/没地方点）。设置存**浏览器本地**（localStorage
  `temu.collect.hiddenColumns.v1`）：不写后端、不随账号同步，换设备/清缓存会回到全显示。
- **发布状态列**（五态）：`待发布 / 已演练 / 已建草稿 / 发布失败 / 已跳过`。
  - `已建草稿` **不等于**已发布（真发布需人类在平台操作，然后回来「标记已发布」）。
  - 失败态悬停能看到**真实原因**。
- 限流保护：最小间隔 3 分钟 / 每小时 6 次 / 每天 30 次。遇到 `pageSn: 10009` 等 1–2 小时。
- **看这条商品的轮播图**：在列表里**点最左边那张首图**，或点操作列的 **「轮播图」** → 弹出九宫格。
  - 能做的：点图放大、左右翻页、「原图」在新标签打开、`复制全部 URL`。
  - 弹窗第一行会告诉你总数（如 `共 8 张轮播图`）。
  - 看不到图时，弹窗会**明说是哪种**：`详情状态是 parse_error，没有轮播图可看`（这条详情没采到）／`这条没有采到轮播图`（本来就没有）。
  - ⚠ 列表里那个小图只是**首图**，不是全部图；轮播图要点开才有。
  - 这里**只能看、不能改图**（上传/替换图片仍待接入）。

#### 4.9 侵权检测

| 任务 | 输入 | 令牌 | 上限 |
|---|---|---|---|
| `侵权检测` | 本地**图片目录**；结果按分档复制进 4 个子目录（正常/疑似/侵权/失败）| `INFRINGE_DETECT` | 2000 |
| `采集商品侵权检测` | 采集商品 JSON（按图片 URL 判）| `COLLECT_INFRINGE` | 2000 |

- 判定文本来自**本地 AI 判定通道**（`豆包网页版 / 火山方舟 / fixture`）。通道不可用会**显式报错**，绝不伪造判定分。
- 两个任务的**分档边界不同**，不要互相套用（这是刻意保留的平台行为差异）。

#### 4.10 AI 设计（出图）

| 页面 | 怎么用 |
|---|---|
| **出图工作台**（POD 主线）| ① 源图放 `data/pod/in/` ② 点生成提示词（自动看图写描述）③ 复制提示词去豆包网页版出图 ④ 下载丢进收件箱 `data/pod/received/` ⑤ 点「接收最新一张」→ 归档到 `out/` 并留档提示词。同名不覆盖，挂错可撤销。 |
| **日日新生图** | 填提示词 / 传参考图 → 直接出图（纯生图工具，不依赖 Temu 登录态）|

> POD 批量出图也有任务项（店铺详情页的 `POD 出图` tab，上限 200），但**主线是工作台**：批量那条靠消费级网页 UI 自动化，DOM 一改就失效。

#### 4.11 账号管理（多用几个账号时）

- 表格列：`ID / 账号 / 备注 / 绑定店铺 / 是否在线 / 是否启用 / 是否自动重登 / 创建人 / 最后检测时间 / 创建时间`
- 行操作：`登录 / 绑定店铺 / IP管理 / 修改 / 删除`
- 工具栏：`+ 创建 / 删除（批量）/ IP隔离 / 刷新 / 自动检测（开关 + 间隔 1·5·15·30 分钟，默认 5 分钟）`
- **「刷新」自带检测**：每次点刷新都会按下面同一口径立刻检测一轮（结果汇总成一条提示）；行里不再有单独的「检测」。
- **自动检测**：打开后在**本页**按间隔自动跑「检测」，离开页面即停（后端没有常驻定时）。
  每轮只测**当前页**里**已启用 且 绑定当前活跃店铺**的账号（期 1 只服务一个店铺，别的账号测了只会变「未检测」），
  工具栏会显示上一轮时间与「在线 / 离线 / 未判定」计数。**它只检测，不会自动登录**。
- **`ID` 就是浏览器 profile 目录名**（`userData/<id>`），建好后不建议改（改了等于换浏览器身份）。
- `是否启用 / 是否自动重登` 目前**只记录不生效**（调度未实现）；「刷新」触发的检测与工具栏「自动检测」都只写回在线状态。
- ⚠ **登录只能登「当前会话那个账号」**（见 §3.1）；跨账号切换需要「期 2」。

---

### 5. 演练 vs 真执行（怎么安全地试）

| | 演练（默认） | 真执行 |
|---|---|---|
| 发写请求 | ❌ 绝不 | ✅ 真的写 |
| 能看到什么 | 逐条打印**将要发送的精确报文**（路径 + JSON）；能只读预载的还会带真实数据 | 逐条结果、失败原因 |
| 需要什么 | 什么都不用 | 该任务的**确认令牌**（见各任务表） |
| 上限 | 无 | 每个任务有单次上限 |

**建议流程**：先演练逐字核对报文 → 确认无误 → 小批量（如 1–2 项）真执行 → 看无异常再放量。

---

### 6. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面接口全部 401 | 前端没拿到令牌 | `Ctrl+Shift+R` 强刷 |
| 整页 Network Error / 打不开 | 后端没起，或用了 `127.0.0.1:5173` | 起后端；改用 `localhost:5173` |
| `40001 登录过期` | 中国站登录态过期（约 7 天） | 到「账号管理」那一行点「登录」 |
| `40002 Network Timeout` | Temu 限流 | 等几分钟；引擎会自动退避，失败项可「只重试失败项」 |
| 登录报「该店铺的浏览器已在运行（PID …）但没有调试端口」 | 有别的 Chromium 占着本工具的 profile 目录 | 关掉那个窗口（或结束该 PID）后重试 |
| 「数据库被占用」 | 竞品客户端在跑 | 完全退出竞品客户端 |
| 登录窗口 `ERR_TUNNEL_CONNECTION_FAILED` / 日志 `fetch failed` | 绑定的代理认证失败（它 enabled、未过期，看着正常） | 「IP管理」选中那条 → **体检**；不行就换凭据或**显式解绑**改直连 |
| 检测显示「未检测」而不是「离线」 | 期 1 只能判定当前正在使用的店铺 | 属预期，看悬停里的原因 |
| 本地显示「在售」但后台已下架 | 本地是快照 | 点「同步 Temu」刷新 |
| 详情页任务 tab 里「载入待办」拉不到东西 | 该任务无待办，或登录态过期 | 先确认登录态；无待办会让任务跳过而不是报错 |

---

### 7. 安全须知

1. **演练优先**。真执行前一定先演练核对报文。
2. **不可逆操作**：下架、发布、报活动、改清关属性、关/开 JIT、拒绝调价 —— 都会真实改变店铺状态，且部分不可回退。
3. **本工具无支付通道**：积分只是本地记账，实际付款自行与服务商结算。
4. **访问控制不要放开**：服务只绑本机、所有请求要 `X-API-Token`、CORS 只放行本机前端来源。
5. **不要提交 `data/`**：里面有会话 cookie、代理密码、账号密码、数据库 —— 仓库已把它 `.gitignore`。

---

## 第三篇 · 手动验证手册

> 原 `MANUAL-VERIFICATION.md`。由人照着点，逐项确认功能是否正常。


> 用途：**由人照着点，逐项确认功能是否正常**。每一条都写清「操作 / 预期 / 不通过时看什么」。
> 相关文档：使用手册 第二篇 · 使用手册（**怎么用**） ·
> 功能清单 第一篇 · 功能手册 ·
> 竞品对照 第七篇 · 竞品功能拆解与复刻对照 ·
> 开发踩坑 第六篇 · 开发笔记
>
> **安全铁律：全程只用「演练」模式，不要点「真执行」** —— 真执行会不可逆地写真实店铺。

---

### 0. 打开工具

**最简：双击仓库根目录的 `启动.cmd`** —— 它会检查后端/前端是否在跑，缺哪个就起哪个，就绪后自动用默认浏览器打开 `http://localhost:5173`。

**用完关机：双击 `停止.cmd`** —— 停后端 + 前端，并关掉启动器开的服务窗口（只杀身份能对上的进程，认不出的会跳过并报告）。

也可以走命令行（等价）：

```bash
cd "C:/Users/wanghanhao/Desktop/temu管理工具"
npm run start:app        # 与双击 启动.cmd 同一条路径
npm run stop:app         # 与双击 停止.cmd 同一条路径
npm run dev:all          # 或只起服务：后端 8787 + 前端 5173
```

浏览器访问（**必须用 `localhost`**；`127.0.0.1:5173` 连不上，因为前端只监听 IPv6 `[::1]`）：

```
http://localhost:5173
```

#### 导航速查

| 位置 | 内容 |
|---|---|
| 顶栏菜单 | 控制台（灰=未开发） / **Temu** / **AI设计** / **采集商品** / 系统（灰） |
| 顶栏右侧 | 代理中心（灰，本工具不提供）· 用户名/头像 |
| Temu 侧栏 | **账号管理**·**店铺管理**·**商品列表**·**分布看板**·**核价管理**·**任务列表**· 订单处理（灰）· 违规下架（灰） |
| AI设计 侧栏 | **出图工作台**·**日日新生图** |

> 灰色项是「还没开发」的占位，鼠标悬停会说明去向 —— 点了没反应属正常。

---

### 1. 现在就能验的（**不需要登录**）

这组与 Temu 登录态无关，纯本地库/本地文件，打开即可测。

| # | 页面 | 操作 | 应该看到 | 不对时说明 |
|---|---|---|---|---|
| 1 | Temu → **商品列表** | 打开 | 有商品行、能翻页；总数约 **23353** | 空白 = 后端没连上 |
| 2 | Temu → **分布看板** | 打开 | 价格/销量分布图与表格有数 | 全 0 = 数据没同步过 |
| 3 | **采集商品**（左栏=采集箱） | 打开 | 约 **24455** 条；**筛选表单是横向的**（ID:/商品名称: 等 label 在输入框左侧）；首列「序号」有值；标题单行省略（hover 看完整）；页签「待发布 / 已发布 / 已建草稿 / 发布失败」；右上「共 N 条 · 实时值 · 采集插件」；工具栏右侧 ↻ 与 ⚙（列设置） | 空 = 采集库没数据 |
| 3.1 | 采集商品 → 勾 1 行 → **批量编辑** → 左栏「轮播图」 | 打开 | 出现「添加/替换图片」+ **暂存区**（单选「插入原图片列表 / 替换原图片」+「图片添加到第 N 张」+ 虚线上传框 + 取消/应用）+ 灰条「轮播图（可拖动图片调整顺序）」+ 该商品缩略图行（**单行横向滚动**）+ `N/10` 徽标；拖拽可换序；暂存区点「应用」才进列表；点「确定」才写回（**会真的改库**，改前自动留底） | 面板空白 = 该行没采到详情（回 404）；后端没重启 = 404；暂存区没点应用就点确定 = 被拦住（正常） |
| 4 | 采集箱 → **选品分析** | 打开 | 价格/销量分布、关键词统计 | — |
| 5 | AI设计 → **出图工作台** | 看 `data/pod/` 有无图 | 有图则列出，无图则提示放图到 `data/pod/in/` | — |
| 6 | AI设计 → **日日新生图** | 打开 | 显示模型与尺寸档位；**密钥框必须为空** | 回显密钥明文 = 缺陷 |
| 7 | Temu → **任务列表** | 打开 | 历史批次列表（演练=蓝标签，真执行=红标签） | — |

---

### 2. 登录（所有 Temu 功能的前提）

**操作**

1. 到 `Temu → 账号管理`，在那一行点 **「登录」**（登录的是**该行账号自己**）
2. 在弹出的浏览器窗口里完成登录（短信 / 滑块）
3. 右下角出现**登录进度浮窗**（不遮挡页面、不阻断操作），跑完自动关闭

**预期**：浮窗标题从「Temu 登录中…」变「Temu 登录成功」，并提示登录成功。

> 登录入口是**行操作**（工具栏没有登录按钮，与竞品一致）。用的是**该行的账号与密码** ——
> 密码没存过会提示先去「修改」补上。
>
> ⚠ 期 1 边界：若该账号**不是当前会话的账号**，会直接报 409 并说明原因，**不会真的去登**。
> 原因：后端只服务一个店铺，拿另一个账号的凭据登进去会把它的登录态写进本店铺的 profile，
> 并让请求带着它的身份走本店铺的代理与指纹（串店）。跨账号登录需要期 2。

**失败时**

| 提示 | 处理 |
|---|---|
| 窗口里没登进去 | 点浮窗的「**重试登录**」 |
| 「数据库被占用」 | **完全退出**竞品 `temu-manage-client` 客户端再试 |
| `40001 登录过期` | 正常现象，重新登录即可 |
| 顶栏一直红灯 | 点顶栏店铺名那一块，触发「重新检查」 |
| 弹「**读取任务状态/下架进度失败，已停止轮询（任务可能仍在运行）**」 | **不是故障**，是保护：轮询遇到网络/后端重启就停，并**如实**告诉你「状态可能不新」。点旁边的「重新轮询」即可；任务本身不受影响，下架类的「停止」按钮仍然有效 |
| 点「保存并执行」但没启动任务 | 看提示：配置（含 Ark Key）**保存失败时不会再启动**任务 —— 以前会静默继续跑 |
| 弹「**限流状态文件损坏，拒绝继续采集**」（HTTP 409） | 不是故障，是保护：`data/collect-throttle.json` 坏了（半截写 / 手改过）。**不会**帮你静默重置（那等于把 30 分钟冷却 + 6 次/小时配额一起清零）。确认要重置就删掉该文件，然后重试 |

**另**：顶栏「**打开店铺**」按钮会把当前有效会话注入浏览器并打开卖家后台，用于交叉核对。

---

### 3. 登录后逐页验证

#### 3.1 店铺管理（`Temu → 店铺管理`）—— **最重要的一页**

| # | 操作 | 预期结果 | 不通过时说明 |
|---|---|---|---|
| 1 | 看页面顶部 | 店铺名 / 店铺ID / 关联账号 / 账号状态徽标 **都有值** | 有值但 ID 不对 → 会话取错店 |
| 2 | 看「**合规总览**」卡片 | 各待办数字有值；未登录时应优雅显示「—」而不是报错 | 出现「（未登录或读取失败）」= 会话问题 |
| 3 | 点合规总览里的**数字** | 自动跳到对应任务 tab | 不跳 = 映射错 |
| 4 | 点 **「IP管理」** | 弹出代理池弹窗，能看到已配置的代理条目 | 弹窗空 = 代理表读不到 |
| 5 | 点 **「出口实测」** | 出现结论标签：`✓ 实测一致` / `直连本机 IP` / `✗ 出口与配置不符` / `✗ 国家不符` / `? 无法验证` / `✗ 探测失败` | 「不一致」与「探测失败」必须能分开看出 |

#### 3.2 IP管理弹窗

| 操作 | 预期 |
|---|---|
| 看列表 | 每条含 source / 协议 / `host:port` / 绑定店铺 / 到期时间 / 国家 / ASN / 延迟 |
| 给同一家店绑第二条代理 | 应自动**解绑旧的那条**（一店一代理） |
| 绑定一个空闲代理 | 允许绑定 |

#### 3.3 商品列表 / 分布看板 / 核价管理

| 页面 | 操作 | 预期 |
|---|---|---|
| 商品列表 | 按类目 / 价格带 / 销量 / 状态筛选 | 结果随筛选变化；分页总数一致 |
| 商品列表 | 搜一个 SPU / SKC / goodsId | 精确命中（查询词 `q` 必填；纯数字走本地库） |
| 分布看板 | 打开 | 与商品列表口径一致 |
| 核价管理 | 打开 | 核价列表按标签分页；点进详情能看到订单与申诉原因 |

#### 3.4 采集商品

| 操作 | 预期 |
|---|---|
| 看「发布状态」列 | 五态之一：待发布 / 已演练 / 已建草稿 / 发布失败 / 已跳过 |
| 把发布失败的行悬停 | 显示**具体失败原因**（不能是空壳「失败」） |
| 点「批量编辑」 | 出现类目导航 + 标题文本运算 + 逐行 before/after 预览 |

> ⚠️ **不要点采集商品页的「发布」按钮** —— 那会真的建草稿。

---

### 4. 任务演练专项（**验证核心**）

这一节验证的是「工具到底会不会按契约发出正确报文」。

#### 4.1 操作步骤（每个任务重复一遍）

1. `Temu → 店铺管理` → 在**任务 tab 区**点一个任务 tab
2. 模式选 **「演练」**（默认即是）
3. 范围那一栏，三选一：
   - 有「**选择商品**」按钮 → 从本地商品库勾选（弹窗内可搜索、可跨页累加）
   - 有「**载入待办**」按钮 → 点它，从平台拉当前待办（四个任务无需手输 ID）
   - 留空 → 执行时自动载入平台全部待办
4. 点 **「保存配置并立即执行」**
5. 切到 `Temu → 任务列表` → 点这条批次 → 右侧抽屉「**任务明细**」

#### 4.2 演练通过标准

| 检查点 | 正确表现 |
|---|---|
| **零写入** | 明细「消息」列每条都是 `演练：将 POST <路径> {...}` 或 `演练：POST ...` |
| **路径逐字对** | 报文路径与你预期一致 |
| **body 字段对** | 能逐字核对 JSON |
| **计数自洽** | 任务行上 `成功 + 跳过 + 失败 === 总数` |
| **预处理失败不掩盖** | 拉待办失败 → 任务状态为 **error**，绝不能显示「全部跳过」 |

#### 4.3 优先验这 5 个任务

| 任务 | 重点看什么 |
|---|---|
| **修改期望到货** | 字段名 `exceptReceiveAreaConfigType`（易写成 `expect`）+ `productSkcIdList` |
| **关闭Jit** | 两个动作：`doCloseJit` + 顺带改价 `gmpProductBatchAdjustPrice`；核对 `calcPrice` 两种算法（type1 百分比、type2 固定金额） |
| **批量取消报活动** | `enrollIds` + 默认原因「申报错了」 |
| **批量清关属性** | `editScene:3`（区别于「属性待办」的 `editScene:1`） |
| **属性待办** | 停止条件是 `page>=1000`（**不是** 50）；`editScene:1`；串行 + 固定 5000ms |

#### 4.4 三个**不需要登录**就能跑的任务

引擎对任务会**先取 Temu 客户端**，取不到就整体置 `error`；只有声明 `needsTemu: false` 的任务例外。当前仅 3 个：

- **侵权检测**（输入＝本地图片目录，需配好判定通道）
- **采集商品侵权检测**（输入＝采集商品 JSON）
- **POD 出图**（演练＝只出提示词、不出图、不落盘）

> 结论：**演练 ≠ 免登录**。除这 3 个外，其余 17 个任务的演练同样需要有效登录态。

---

### 5. 判定标准

| 等级 | 标准 |
|---|---|
| ✅ 通过 | 演练 0 请求 + 路径正确 + body 正确 + 计数自洽 |
| ⚠️ 可接受偏差 | 文案/排序差异；分页 size 与契约不同（已知 `productConfirm.pageSize=100` ≠ 契约 50） |
| ❌ 不通过 | 演练发起了真实请求；报文路径/字段错；预处理失败被伪装成「全部跳过」；错误被吞成「内部错误」 |

---

### 6. 排错表

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面接口全 401 | 前端没拿到令牌 | `Ctrl+Shift+R` 强刷 |
| 整页 Network Error | 后端没起；或用了 `127.0.0.1:5173` | 起后端；改用 `localhost:5173` |
| `40001 登录过期` | 中国站会话过期（约 7 天） | 到**账号管理页点那一行的「登录」**（用该账号自己的账号密码） |
| `40002 Network Timeout` | Temu 限流 | 等几分钟，引擎会自动退避 |
| 「数据库被占用」 | 竞品客户端在运行 | 完全退出客户端 |
| 登录报「该店铺的浏览器已在运行（PID …）但没有调试端口」 | 有别的 Chromium 占着本工具的 profile 目录（本工具用 `~/.temu-manager/userData/<店铺ID>`，调试端口 9224）。因为 `--user-data-dir` 不可变，Chromium 会把新的启动请求**交给已有实例后自己退出** → 9224 永远起不来 | 关掉那个 Chromium 窗口（或结束该 PID）后重试。本工具**无法接管没有调试端口的实例**（没有端口就走不了 CDP），所以不会强行杀掉它 |
| 登录窗口 `ERR_TUNNEL_CONNECTION_FAILED`，或日志里 `fetch failed` | **绑定的代理认证失败**——它 enabled、未过期，所以看着“正常”，但连不上 | 「店铺管理 → IP管理」→ 选中那条 → **体检**；不行就换凭据，或**显式解绑**改直连 |
| `Invalid Login State` | 国际站 cookie 失效 | 重启后端，或点「同步 / 登录」触发换票 |
| 本地显示「在售」但后台已下架 | 本地是快照 | 点「同步 Temu」刷新 |
| 采集 `pageSn: 10009` | 前台搜索限流 | 等 1–2 小时 |

---

### 7. 命令行侧的验证（可选）

```bash
cd "C:/Users/wanghanhao/Desktop/temu管理工具"

npm test                 # 离线回归套件（15 个脚本，临时库隔离、不联网）
npm test -- --list       # 只看脚本清单，不执行
```

`npm test` 末行会打印 `全部验证通过：N/N` 或 `验证失败：N/N`。

---

### 8. 本次基线（供对照）

以下是本手册成文时在**当前机器**上实测到的数字，用来判断「是否退化」：

> ⚠ 下表是**某次实测的快照**，刻意不随后续变化回改（数据量会涨、套件规模会变）。
> 复算时以脚本末行与 `data/evidence/*.json` 的**实际输出**为准，不要把本表当验收线。

| 项 | 基线值（快照） |
|---|---|
| 本地商品库 `products` | 23353 条 |
| 违规表 `product_violations` | 2942 条 |
| 采集库 `collected_goods` | 24454 条 |
| 采集发布状态 `collect_publish_state` | 24157 条 |
| 任务定义（任务 tab） | 20 个 |
| 代理池 `proxy` | 2 条 |
| 安全边界 | 41/41 一致 |
| IP 隔离 | 109/109 一致 |
| 外部 VLM 判定通道 | 27/27 一致 |
| 离线回归 `npm test` | **14/15 通过** |

> 上文快照时期的那条失败（`verify-logs-evidence.mjs`）已在其判定语义改为「单调增长」后转绿；
> 当前 `npm test` 的末行以实际输出为准（脚本数量也已从 15 涨到 17）。

- 原因：竞品客户端日志目录**持续增长**（实测已达 app/core/error 各 100 个文件、约 930 万行），
  而脚本里的锚点是旧采样快照的固定数字 → 采样漂移。
- 判定：**环境/快照问题，非产品缺陷**。重启竞品客户端或重新采样后即可恢复。

---

### 9. 一句话流程

```
打开 localhost:5173
  → 第 1 节：先验 7 项免登录功能
  → 在那一行点「登录」（用该账号的账号密码）登进去（第 2 节）
  → 店铺管理页走第 3.1 节（含 IP管理 / 出口实测）
  → 卡片「功能中心」→ 店铺详情页里选任务 tab：演练 + 保存配置并立即执行 → 任务列表看报文（第 4 节）
  → 有疑问对照第 8 节基线数字
```

---

## 第四篇 · 自动抠图（操作 + 方案）

> 原 `CUTOUT-OPERATION.md` + `AUTO-CUTOUT-PLAN.md` 两篇合并。


> 适用：把商品原图抠成去背景的商品图（发货前用）。
> 全程在页面上点按钮，**不需要敲命令**；命令只出现在最后一节「技术自检」。
> 相关文档：方案 本篇 4.2 方案｜功能口径 [FEATURES-OUR-TOOL.md](FEATURES-OUR-TOOL.md)。

---

### 0. 开始之前（一次性，约 1 分钟）

1. 双击项目根目录的 **`启动.cmd`**（等价于 `npm run dev:all`）——会同时起后端（`127.0.0.1:8787`）与前端（`localhost:5173`），就绪后自动打开浏览器。
2. 浏览器打开 **http://localhost:5173**。
3. 顶栏点 **「AI设计」** → 左侧栏点 **「自动抠图」**，进入 `/pod/cutout`。

**判定成功**：页面自上而下有五块——

| 位置 | 内容 |
|---|---|
| 第 1 块 | 收件目录 / 产物目录 / 提示词留档（三个路径，各带「复制」） |
| 第 2 块 | 豆包登录状态 |
| 第 3 块 | 图源（待整理） |
| 第 4 块 | 背景口径 |
| 第 5 块 | 控制条（四态计数 + 按钮）+「待抠图列表」 |

> 也可以从 **Temu → 店铺管理 → 某店铺卡片 → 功能中心 → 任务 tab「自动抠图」** 进入。那是任务中心入口，配置项与监控页等价；监控页多出图源 / 自动触发那两块。

---

### 1. 登录豆包（免费通道，只做一次）

第 2 块「豆包登录」→ 点 **「打开豆包窗口登录一次」**。

- 会弹出一个独立的 Chromium 窗口（豆包网页版），在里面扫码或手机号登录。
- 登录完回页面点 **「刷新状态」**。

**判定成功**：标签从橙色「未登录」变成绿色 **「已登录」**。

> 登录态存在专用 profile 里，**之后不用再登**（除非豆包自己失效）。

#### ⚠️ 这个窗口别最小化、别完全挡住

实测结论：豆包页面一旦被 Chrome 判定为「不可见」（窗口被遮挡或最小化），**它的 React 就不再渲染** —— 回复和结果图**永远不会进 DOM**，你只会一直等到超时。

- 真执行时工具会把这个窗口自动带到前台，**你别再切走**就行。
- 如果卡住了：把窗口调到前台 → 点「立即检查」→ 对该行「重抠」。

| 现象 | 原因 | 处理 |
|---|---|---|
| 标签仍「窗口已开、未登录」 | 还没在弹窗里登完 | 登完再点「刷新状态」 |
| 标签「未登录」，窗口已关 | 登录态没保存成功 | 再点一次「打开豆包窗口登录一次」 |
| 真执行时提示「豆包未登录」 | 同上前提 | 同上 |

---

### 2. 把「要抠的图」放到位（两种来源，任选）

#### 来源 A：本地丢图（最简单，推荐先用这个跑通）

把商品原图（`jpg / png / webp / bmp`）复制进 **`data\cutout\in`**。

#### 来源 B：从淘金出海拉订单图

第 3 块「图源（待整理）」：

1. 点 **「打开淘金出海窗口登录一次」**（专用窗口，登录一次即可；token 只留在浏览器里）
2. 选要拉的状态：**待整理 / 待推送 / 生产中 / 已打包**（默认「待整理」；待整理为空就拉「待推送」）
3. 点 **「立即拉取待整理图片」**（或把开关拨到 **「自动」**，让它按间隔自己拉）

**判定成功**：卡片下方出现一行结果，例如
`上次拉取 2026-11-15 19:20:31：订单 3 条 → 图 3 张（新下 3）`，并且「待抠图列表」里出现这些图。

#### 一个 SKC 一张图，全程只抠一次

拉取侧按 **SKC**（不是 objectKey）去重和命名，而且**跨次也去重**：

| 情况 | 拉取时的行为 |
|---|---|
| 这个 SKC **已经有产物**（`out/<id>.png` 在；旧数据 `out/SKC<id>.png` 同样认） | **跳过**，不下一遍图、不打第三方接口。后续同 SKC 的订单直接复用那张图 |
| 这个 SKC **只有输入**（`in/<id>.*` 在，还没抠；旧命名同样认） | 跳过下载（输入还在，等抠），不重写文件 |
| 从没见过的新 SKC | 正常拉取 |
| 订单级 SKC 不可靠（单订单多 SKC）| 不敢跳 —— 没有稳定名字可判，退回按 objectKey |

结果行会把跳过数分开报：`图 5 张（新下 1，跳过 4：已有产物 3 / 已有输入 1）`。
**跳过既不算「成功下载」也不算「失败」**，混在一起会让人以为拉取不完整。

SKC 登记在 `data\cutout\skc.json`（见过哪些 SKC、输入文件名、关联哪些订单）。
**「抠过没」不存表里，每次现查磁盘** —— 存了就会和「你手动删了产物」打架，
出现「表里说抠过了但其实没有」的假绿。页面图源卡上会显示 `SKC 已收录 N 个，其中 M 个已出图`。

| 现象 | 原因 | 处理 |
|---|---|---|
| 提示「淘金出海窗口没开」 | 专用窗口没启动 | 点「打开淘金出海窗口登录一次」 |
| 提示「淘金出海未登录」 | 窗口开着但没登 | 在窗口里登录一次，再点「立即拉取待整理图片」 |
| 拉到 0 条订单 | 当前确实没有该状态的订单 | 到淘金出海看订单页的对应计数 |

> **拉图不需要 Temu 登录态**，只跟淘金出海的登录有关。
> 若你已在**日常浏览器**登录了淘金出海、不想再登一次：可以让工具把那份登录态导入专用窗口（一次性，token 只进浏览器、不回显）。

#### 让列表认到新图

新放的图不一定立刻出现在列表里 —— 点控制条上的 **「立即检查」**。

**判定成功**：新图出现在「待抠图列表」，状态是蓝色 **「待处理」**。

---

### 3.（建议做一次）检测透明底能力

第 4 块「背景口径」→ 点 **「检测透明底能力」**。

它会拿**收件目录第 1 张图**试跑一次（Codex 反推 + 豆包网页版生成 + alpha 校验），约 **1~4 分钟**，**不新增计费**（Codex 走本机已配好的模型通道，豆包网页版免费）。需要：豆包已登录 + 收件目录里有图。

**判定与含义**：

| 结果 | 页面显示 | 含义 |
|---|---|---|
| 透明底可用 | 「已实测」+ 口径标签变**透明底** | 以后抠图都出透明底 PNG |
| 透明底不可用 | 提示「不可用（原因）→ 已切白底」 | 自动改出**纯白底 #FFFFFF**（发货平台要白底时正好） |
| 还没测 | 「未实测：按白底跑」 | 安全默认，不会无证据宣称透明底 |

证据落在 `data\evidence\cutout-probe.json`（含 `colorType`、透明像素数、耗时）。**口径按证据即时生效，不用重启后端**；想复测随时再点一次。

#### 本次实测结论（2026-11-16）

**豆包网页版出不来透明底。** 探针明确请求了透明背景（`background: "transparent"`），豆包返回的仍是无 alpha 通道的图：

```json
{ "background": "transparent", "colorType": 2, "alphaChannel": false,
  "ok": false, "fallback": "white-bg" }
```

也就是说，**这套免费通道的产物是白底商品图，不是透明底 PNG**。想要真透明底需要换路线（例如本地抠图模型出 alpha），当前实现做不到。

| 现象 | 原因 | 处理 |
|---|---|---|
| 按钮灰/点不动 | 收件目录里没图 | 先做第 2 步 |
| 提示「收件目录里没有图片」 | 同上 | 同上 |
| 提示「豆包未登录…」 | 第 1 步没做 | 回第 1 步 |
| 提示「产物不是 PNG / 无 alpha 通道 / 没有全透明像素」 | 免费通道这次没出透明底 | 已自动回退白底，可继续用 |

---

### 4. 抠图

#### 4.1 自动（服务端）—— **已删除**

服务端自动抠图（定时器自动跑待处理图）**已于 2026-11-29 整个删除**：
没有页面入口、默认关、每 60s 空转一次永远 skip，属于无 UI 的孤儿功能。
删掉的文件：cutout-auto 模块，以及它落盘的 auto.json 配置文件；
删掉的路由：`POST /api/cutout/auto/settings`；状态接口不再回 `auto` 字段。

⚠ **但它兼着的「每分钟补回填」（`sweepPush`）保留**，现挂在 api-server 启动后的 `setInterval` 上。
那段逻辑与自动抠图无关 —— 它只看「自动回填」开关，给「同 SKC 复用产物」的新订单补回填。

另外，页面**不会定时轮询**：发现新图只在列表里标出来并提示，由你点「立即检查」刷新、点「开始抠图」处理（Codex 反推 + 豆包出图都要额度，不能趁没人看着时自动跑）。

#### 4.2 手动（唯一入口，推荐先走一遍这个）

控制条上的按钮：

| 按钮 | 作用 |
|---|---|
| **立即检查** | 立刻扫一遍收件目录（不用等定时） |
| **演练（出提示词·推荐）** | 只让 Codex 出提示词、**不调豆包出图**。提示词落档 `data\cutout\prompts\<原图名>.prompt.txt` |
| **真执行（豆包自动出图）** | 自动驱动豆包网页版出图，并把结果图取回落盘，**约 30~90 秒/张** |
| 产物预览列 | **自动显示**当前页的产物缩小图（不用点任何按钮）。**点图**才开大图弹窗（带下载 / 复制） |
| 每行 **对比** | 原图 vs 产物**全屏并排**（铺满视口；同一高度对齐、各自 `object-fit: contain` 居中不变形），用来一眼看出「抠完的」和「原图」差在哪。无产物的行禁用 |
| 每行 **重抠** | 对已完成的那张重跑（内部用「照样重抠」，不会被已有产物跳过） |
| **批量重抠** | 一次重抠多张：**勾了行就只抠勾中的，没勾就抠当前列表全部**。与「开始抠图」只差一个参数（`skipExisting` 从 `skip` 变 `redo`）—— 「开始抠图」是首次语义、会跳过已有产物的行，批量重抠则无视产物重跑，用来救「对结果不满意」的那批。**一张一张顺序跑，不并发**（引擎 `concurrency=1`；豆包是同一个窗口同一个对话流，并发只会互相踩也不会更快） |
| 图片列那个**比例标签** | 逐张改出图比例。默认跟随全局（大部分是 **3:2**）；标签旁还显示**原图自然比例**作参考，两者不一致就说明这张被单独改过、或原图本就特殊 |

**建议顺序**：先点「演练（出提示词·推荐）」→ **看一眼提示词对不对**（主体描述像不像那件商品、背景口径对不对）→ 确认没问题再点「真执行（豆包自动出图）」。

为什么值得先演练：Codex 反推是非确定性的，而真执行会**复用**演练落档的那段提示词 —— 所以"演练看到的"就是"真执行用的"，出图前你能先审一遍。

**判定成功**：

- 「已填/计数」里 **待处理** 减少、**已完成** 增加；
- 「抠图任务」进度条出现 `运行中｜真执行｜<百分比>%（n/N）`，进度条下方一行是「成功 x / 跳过 y / 失败 z｜已用 N 秒」，再下面一行是**正在处理哪张图 + 卡在哪一步**（`Codex 正在看图` → `豆包：上传参考图` → `豆包：等待生成` → `豆包：取回结果图`）；
- ⚠ **只有一张图时百分比会一直停在 0%**，直到最后一步才跳 100% —— 这不是卡住，是 `done` 按「张」计而非按「步」计。这时候请看下面那行步骤文案与已用秒数；
- 列表该行状态从「待处理」→「处理中」→「已完成」（失败则红色 + 失败原因）。

| 现象 | 原因 | 处理 |
|---|---|---|
| 提示「已有任务在跑」 | 上一批还没跑完 | 等它跑完（进度条会动） |
| 提示「豆包未登录，请先…」 | 第 1 步没做 | 回第 1 步 |
| 某行一直「处理中」不动 | 豆包窗口被挡住/最小化了 | 把窗口调到前台，等一会儿点「立即检查」 |
| 最终报「等豆包生成结果超时」 | 同上（页面不可见就不渲染） | 同上，然后对该行「重抠」 |
| 批量时前端报超时 | 批量图多、耗时超过请求超时 | 后端仍在跑，等一会儿点「立即检查」看结果即可（抠图请求已配 30 分钟超时，正常不会误报） |

---

### 5. 取产物（发货用）

产物都在 **`data\cutout\out`**：

| 文件 | 说明 |
|---|---|
| `<SKC ID>.png` | **抠好的商品图**（白底；见第 3 节实测结论）。**文件名就是 SKC 的裸 ID** —— 你按 ID 去文件夹里找图、上传淘金出海，直接用 |
| `<SKC ID>.prompt.txt` | 这次用的提示词（留档，排查用） |

> 旧数据（2026-11-21 之前拉的）叫 `SKC<id>.png`，带前缀。**两种都认**，不清数据、不重抠；新拉的才是裸 ID。

提示词另有一份留档在 `data\cutout\prompts\<主干>.prompt.txt`（演练 / 真执行复用读的就是它）。

**人工看一眼质量**（自动化测不出这个）：主体完整、边缘干净、**没有白色描边**、没有原背景残影。不满意就点该行「重抠」。

---

### 6. 自动化开关（都在页面上）

| 开关 | 位置 | 默认 | 作用 |
|---|---|---|---|
| 立即检查 | 控制条「立即检查」 | — | 手动重扫收件目录并刷新列表与四态计数（**无定时轮询**，页面不再自己扫） |
| 自动拉取 | 图源卡开关 + 间隔 | 开 / 15 分钟 | **服务端**定时从淘金出海拉图（关掉页面也在拉）；间隔 5/15/30/60 |

配置落盘：`data\cutout\pull.json`（拉取）。

> 「**自动抠图（服务端）**」一行已从监控页下线：服务端不再自动跑图（`auto.json` 为关），抠图固定由你点「开始抠图」触发。后端模块与路由保留但无页面入口。
>
> 提示词只有一种来路（Codex 反推即提示词，不套模板），见 [第 7 节](#7-提示词codex-反推即提示词只有一种来路)。
>
> 「**出图比例**」全局默认 3:2，但可逐张改，见 [第 8 节](#8-出图比例全局默认-32逐张可改)。

---

### 7. 提示词：Codex 反推即提示词（只有一种来路）

```
图片 + 你给 Codex 的那段话  →  Codex  →  产出原样  →  豆包出图
```

**中间不套任何模板。** 这是使用者手工流程的复刻 —— 他给 Codex 的话里已经写全了要求
（铺满 / 全铺满 / 只要正面 / 不要分段），再套一层模板只会把这些要求冲掉。

**为什么曾经有口径下拉、现在删了**

曾有三种口径做显式选择：

| 口径 | 产物 | 结局 |
|---|---|---|
| `codex` 去背景商品图 | 商品居中、四边留白、纯白底 | 删 |
| `panel` 满版印刷面板 | 只取印字面板、矫正透视、底色铺满四角 | 删 |
| `direct` 反推即提示词 | Codex 说什么就是什么 | **留下，且成为唯一** |

删的理由有两条，都是实测出来的：

1. **模板与指令互相矛盾。** `codex`/`panel` 都会把 Codex 的描述塞进一个写死了
   「商品居中 / 四边留白 / 纯白背景」的模板骨架。而使用者在 ask 里写的是
   「铺满的平面图，全铺满，只需要正面」——两组要求直接对冲。实测同一张收纳箱：
   套模板 → 白底商品图；不套 → 满版印刷图。选错口径**不报错**，只是安静地给出另一张图。
2. **`panel` 从没被真用过。** `data/cutout/prompts/` 里 7 份留档，零份含 panel 口径的措辞
   （建好后只跑过验证，没产出过实物）。

配套删掉的东西：预设提示词模块（`cutout-preset`）、panel 口径的 ask / 模板两份 txt、
`POST /api/cutout/preset` 路由、`buildCutoutPrompt` 模板拼装函数、
以及当时服务端自动抠图路径里「跟着预设开关切口径」那段逻辑
（服务端与页面必须是同一条链路，否则会出现「页面不套模板、服务端套」的静默不一致）。
（那条服务端路径本身已于 2026-11-29 连同该模块一起删除，见 4.1。）

**要自己写要求 → 填这两处之一**

| 位置 | 作用范围 |
|---|---|
| 任务配置的「**给 GPT 的反推指令**」 | 全局默认，留空才用 `server/cutout/ask-template.txt` |
| 页面「**品类反推提示词**」编辑器 | 按品类另写（拼在默认指令后面） |

> ⚠ **默认指令与品类指令必须是同一个目标。** 2026-11-22 出过事：默认指令还是旧「去背景商品图」文案
> （「去掉背景」「视角与朝向」「抠出商品主体后忠实还原」），而品类里写的是「铺满的平面图，全铺满」——
> 两组要求直接打架，Codex 听哪边全看运气。同一批两张图，盖毯出了满版印花，收纳箱出了带地板、墙面
> 和投影的立体商品图。品类段那句「冲突时以这里为准」压不住它：默认段是**正向列举**（第 2 条明确要求
> 覆盖视角与朝向），不是冲突，是覆盖不到。现在默认指令已改成满版印刷口径，两边同向；
> 自检有断言盯着旧指纹不许回来。

**出图比例要显式给。** 豆包网页版作曲栏的选择器只有 8 个固定档位
（`自动 / 1:1 / 9:16 / 2:3 / 3:4 / 4:3 / 3:2 / 16:9`），不设的话出图比例是随机的；
**真正生效的是提示词末尾的比例段**：豆包发消息时会在提示词末尾追加比例，停在「自动比例」时按它出图。
所以现在的做法统一是「选择器一律停在自动 + 提示词末尾补『，比例』」——
实测选择器点 2:3 / 9:16 都不生效（产物仍是 3:2），点 1:1 还会反过来盖掉提示词；
而「自动 + 提示词」五档全对：2:3=1280×1920、9:16=1152×2048、3:2=1920×1280、1:1=1536×1536、1:2=1088×2176。全局默认 3:2，每行还能单独改（见[第 8 节](#8-出图比例全局默认-32逐张可改)）。

> 踩过的两个坑：① 自动档下那个按钮的文本是「**自动比例**」而不是「自动」（弹层里的选项才叫「自动」），
> 只认「自动」会永远找不到它；② 新会话里技能栏只是「列出」了图像生成这个选项、并没真的切过去
> （作曲栏要的是「已切过去」的状态）。

**为什么不是一个口径而是删到只剩一个**：`panel` 要求「只取一块面板、铺满无白边」，
`codex` 要求「取整个商品、居中留白、白底」——这两组要求在提示词里直接互相矛盾，
塞进同一个模板只会互相稀释。而当使用者自己在 ask 里就把要求写全时，模板只剩帮倒忙。

---

### 8. 出图比例：全局默认 3:2，逐张可改

任务配置里的「出图比例」是**全局一档**，但一批图里各商品面板的宽高比并不相同（有的是 3:2，有的是 2:3）。用全局一档去抠，注定有一部分图被拉成错的比例 —— 而豆包只认固定 8 档，**提示词里写「画布宽高比以面板为准」它并不理会**，比例只能在选择器里设。

所以每张图有一个可改的比例：

| | 说明 |
|---|---|
| **默认** | 跟随全局，大部分是 **3:2**（`1920×1280`） |
| **原图自然比例** | 图片列里一并显示作参考（如 `原图 2:3`）。**只显示、不当默认** —— 实测拉回来的商品图有 2400×2400 方的，而使用者要的大部分是 3:2 |
| **逐张改** | 点图片列那个比例标签 → 下拉选一档 → 保存。改过的标签变**橙色**，没改的是**蓝色** |
| **生效时机** | 下次「重抠 / 批量重抠」按新比例出图 |
| **存哪儿** | `data\cutout\ratios.json`（键 = 收件目录里的文件名）。**不写进 `in/index.json`** —— 那个文件每次拉取都会重写，覆盖会被抹掉 |

档位只有豆包那 8 个：`自动 / 1:1 / 9:16 / 2:3 / 3:4 / 4:3 / 3:2 / 16:9`。传别的会被拒并列出合法值 —— 不静默接受，否则比例会 silently 保持原样。

> **怎么用**：大部分图不用管（默认 3:2）。只有原图明显是竖的（2:3 / 9:16）、或者你想要竖版时，才点标签单独改。改完对那一行「重抠」即可。

---

### 9. 想改提示词，改哪里

| 想改什么 | 改哪里 |
|---|---|
| **给 GPT 的反推指令**（默认文案） | `server\cutout\ask-template.txt` —— 改这个文件，监控页和任务都跟着变。**改它必须同步改 `server/cutout-task.mjs` 里的 `ASK_FOR_CUTOUT` 内联兜底**（文件缺失时就静默回退到那份），自检有断言盯着两边逐字相同 |
| 给 GPT 的反推指令（一次性覆盖） | 任务中心（Temu → 店铺管理 → 某店铺卡片 → 功能中心 → 任务 tab「自动抠图」）配置里的「给 GPT 的反推指令」，**优先于文件** |
| **最终发给豆包的提示词** | **没有模板骨架** —— Codex 的反推产出原样就是提示词（见[第 7 节](#7-提示词codex-反推即提示词只有一种来路)）。`server\cutout\prompt-template.txt` 只剩 TASK-001 探针做独立诊断时读，不属本任务链路 |Codex 反推出的面板描述） |
| **问 Codex 的话（反推指令）** | 只有一份：`server\cutout\ask-template.txt`。任务配置里的「给 GPT 的反推指令」可一次性覆盖 |
| 商品名 | 任务配置里的「商品名」（填进 `{{SUBJECT}}`） |

**注意**：演练出的提示词会落档并**被真执行复用**，所以改了反推指令（或模板）之后，**要重新演练一次**，真执行才会用上新文案。

---

### 10. 完整验收清单（照着勾）

| # | 步骤 | 判定标准 | 结果 |
|---|---|---|---|
| 1 | 启动并进入 `/pod/cutout` | 五块都在，列表能显示 | ☐ |
| 2 | 豆包登录 | 标签变绿「已登录」 | ☐ |
| 3 | 放图（本地丢 1 张到 `data\cutout\in`） | 点「立即检查」后列表出现该图，状态「待处理」 | ☐ |
| 4 | 点「演练（出提示词·推荐）」 | 任务进度出现，**out 目录不新增产物**，`prompts\` 里出现提示词 | ☐ |
| 5 | 点「真执行（豆包自动出图）」 | out 目录出现 `<主干>.png`，行状态「已完成」 | ☐ |
| 6 | 真执行完成后**直接看列表**（不用点任何按钮） | 产物预览列自动显示缩小图；**点图**才开大图弹窗（可下载 / 复制） | ☐ |
| 6b | 点某一行的「**对比**」 | **铺满整个屏幕**，并排两张（原图 / 产物）等高对齐不变形；没产出的行该按钮是禁用的 | ☐ |
| 7 | 人工看图 | 主体完整、边缘干净、无白边 | ☐ |
| 8 | （可选）「检测透明底能力」 | 出结论并把口径切对 | ☐ |
| 9 | （可选）图源登录后「立即拉取待整理图片」 | 出现拉取结果行 + 列表新增图；**再点一次** → 同样的 SKC 全部报「跳过」，不重下 | ☐ |
| 10 | 行「重抠」 | 产物被重跑（不会被跳过） | ☐ |
| 10b | 勾 2 行 → 点「批量重抠」 | 确认框里写「选中的 2 张」；进度条一张张走（0/2→1/2→2/2），不并发 | ☐ |
| 10c | 不勾行 → 点「批量重抠」 | 确认框里写「当前列表全部 N 张」 | ☐ |
| 10d | 点某行图片列的比例标签 → 改成 `2:3` → 对该行「重抠」 | 产物变成 1280×1920（2:3）；标签变橙色、旁示原图比例 | ☐ |
| 10e | 同一個弹窗里把比例清成「跟随默认」 | 标签回蓝色、显示 3:2 | ☐ |
| 11 | 点「立即检查」 | 「上次检查」时间刷新 | ☐ |
| 12 | 点一次「演练」看一眼提示词 | 提示词**就是 Codex 的描述本身**，没有「请以我提供的图片为唯一视觉参考」这种模板开头，也没有「商品居中」「纯白背景」 | ☐ |
| 13 | 任务配置里填一段自己的「给 GPT 的反推指令」→ 再演练 | 提示词按你那段话的描述风格走（证明覆盖生效） | ☐ |
| 14 | 真执行一张 | 进度步骤里出现 `豆包：设出图比例：3:2`；产物 PNG 是 **1920×1280**（3:2），不是方图 | ☐ |
| 15 | 任务配置把「出图比例」改成 `16:9` 再真执行 | 产物变成 16:9 宽高比 | ☐ |

---

### 11. 故障排查速查

| 现象 | 最可能原因 | 处理 |
|---|---|---|
| 页面 401 / 全是错误 | 前端没拿到令牌（后端换过令牌或页面旧缓存） | `Ctrl+Shift+R` 强刷 |
| 「收件目录不存在」 | 首次没建目录 | 页面会自动建；或手动建 `data\cutout\in` |
| 拉图报「窗口没开 / 未登录」 | 淘金出海专用窗口 | 点「打开淘金出海窗口登录一次」 |
| 抠图失败原因写「豆包未登录」 | 豆包登录态 | 回第 1 步重新登录 |
| 某行一直「处理中」/最后超时 | **豆包窗口被挡住或最小化**（页面不可见就不渲染） | 把窗口调到前台，再「重抠」 |
| 失败原因写「输入图不存在」 | 图在扫描后被挪走/删了 | 放回去再跑 |
| 失败原因写「同名主干不同扩展名…」 | 同一个主干有两张图（如 `A.jpg` 与 `A.png`） | 改名（加 `-1`/`-2`）后重跑 |
| 产物是白底但我想要透明底 | 豆包网页版出不了 alpha（见第 3 节实测） | 这套通道做不到；需要换路线 |
| 改了提示词但出图没变化 | 真执行复用的是已落档的提示词 | **重新演练一次**，再真执行 |
| 产物是白底整箱图，但我要的是满版印花稿 | 旧版本的「口径」还是**去背景商品图**（2026-11-22 已删） | 现在只剩「Codex 反推即提示词」一种来路，不会再套模板；要满版就在「给 GPT 的反推指令」里写清楚 |
| 出来的提示词里有「商品居中」「纯白」 | 你看到的是**删口径之前**的旧留档（`data/cutout/prompts/*.prompt.txt`） | 删掉那份留档再重抠；现行链路不产这种提示词 |
| 工具抠的和我手工抠的不是一张图 | 旧版本在 Codex 之后多套了一层模板（2026-11-22 已删） | 现在两种流程逐字一致：都是「自己那段话 → Codex → 豆包」。仍有差异就看「给 GPT 的反推指令」是不是你手工那段 |
| 想清掉旧结果重来 | —— | 删 `data\cutout\out` 里的对应 `<主干>.png`，再「重抠」或点「真执行」 |

---

### 12.（可选）技术自检

日常操作**不需要**这些；只在「怀疑功能有问题」时跑：

```bash
# 抠图全链路离线自检（233 条断言：不联网、不调 Codex/豆包、不写真实库）
node scripts/verify-cutout-task.mjs

# 探针的 PNG alpha 解析器自检（5 种行滤波往返；防「全不透明图被误判成透明底」）
node scripts/probe-cutout-free.mjs --selfcheck

# 全量验证（21 个脚本；其中 verify-logs-evidence 因竞品日志轮转而失败属已知环境问题）
node scripts/verify-all.mjs
```

> 注意：后台任务/子代理里跑 `npm test` 可能被路由到 WSL 而失败 —— 直接用 `node scripts/verify-all.mjs`。

#### 4.2 方案（发货场景 · 免费通道版）

> 修订版（2026-11-15）：用户硬约束 **免费**——默认通道改为豆包网页版（doubao-web，免费），新增前台监控页（定时拉取待整理图片）。
> 基线 = Session `20261114-plan-auto-cutout` 的 plan 工件；修订 = Session `20261115-plan-cutout-free-page` / Run `run-b601e001ffec`（复检 PASS，置信度 0.85）。
> 结构化工件：`.workflow/sessions/20261115-plan-cutout-free-page/runs/run-b601e001ffec/outputs/`（plan.json + tasks/TASK-001..005.json + waves.json + dependency-graph.json）。
> 本文档是人类可读交付物；执行以 plan.json 任务分解为准。

### 1. 背景与目标

用户每天早晚两次发货，需要从商品原图快速抠出商品图（去背景的商品主体图）。**免费是硬约束**：不花一分钱 API 费用。

**交付形态**：
- 任务中心新增「自动抠图」任务（批量抠图，dryRun/真执行/失败回退照抄任务引擎语义）
- **前台监控页 `/pod/cutout`**（**侧栏有独立菜单入口**）：定时（5 分钟，间隔可配置）拉取本地收件目录的待整理图片，新图到达自动处理，列表展示待处理/处理中/已完成/失败 + 结果缩略预览；「立即检查」按钮可手动触发一轮完整轮询

### 2. 技术路线（免费，已核实可行性）

```
商品原图（丢进 data/cutout/in 收件目录）
  └─ 前台页 5 分钟轮询发现新图
      └─① askCodex 反推提示词（本机 Codex CLI，走 ~/.codex/config.toml 里已配好的 provider，不新增凭据）
          └─② 豆包网页版 generateOne（doubao-web 通道，CDP 驱动，免费，人工登录一次）
              └─ 透明底商品 PNG → data/cutout/out/
```

**① 反推提示词（0 新增计费）**：`askCodex`（`server/pod-image/prompt.mjs:88`，本机 Codex CLI —— 复用 `~/.codex/config.toml` 里既有的 provider/令牌，不新增密钥）——项目现成的「看图反推」入口。需新写**正向抠图模板**（`server/cutout/prompt-template.txt`：保留商品主体、去掉背景）。
⚠️ 命名陷阱：`taojin-pull.mjs` 的 `CUTOUT_TEMPLATE` 是「抠印刷图案」（逐字含「只保留图案本身，去掉商品实物」），语义相反；判据含正向 grep「商品主体」+ 负向值级断言（不含「只保留图案本身」）。

**② 豆包图生图（免费）**：`doubao-web` 通道——`server/doubao-web.mjs` CDP 驱动独立 Chromium 窗口（端口 9225）跑豆包网页版，`generateOne(prompt, 原图)`（:276）上传参考图+提示词生成。免费、不需 arkApiKey，**用户只需在弹窗里人工登录豆包一次**。
- **Ark API 通道（约 0.12 元/张）降级为付费备选，默认不用**；`provider` 字段保留可切换，判据把 provider 钉回 `'doubao-web'`。
- SenseNova 通道（已配 key）同样为付费备选。
- **透明底能力**：外部确认 Seedream 5.5 支持原生 RGBA 透明；免费网页通道能否出透明底由 TASK-001 免费 POC 实测（结论二值化：可用 / 回退白底 #FFFFFF）。

### 3. 方案总览：5 任务 / 3 波次

```
W1 串行闸门  TASK-001  免费 POC：askCodex 反推 + 豆包网页版生成实测（0 扣费）
W2 纵向切片  TASK-002  抠图任务（server/cutout-task.mjs + 正向模板）
            ‖ TASK-005  前台监控页（/pod/cutout + /api/cutout/state + 5 分钟轮询）
W3 并行两路  TASK-003  验证固化 ‖ TASK-004（可选二期）订单图源 CLI
```

依赖：`TASK-001 → TASK-002 → TASK-003 / TASK-004`；`TASK-002 → TASK-005`（同波内顺序 002→005）。
写集互斥：TASK-002={server/cutout-task.mjs, server/cutout/prompt-template.txt} ∩ TASK-005={src/views/pod/cutout.vue, src/router/index.js, src/api/temu.js, src/App.vue, api-server.mjs 路由段}=∅。

### 4. 任务详情

#### TASK-001 前置实证：免费 POC（0 扣费）
- **类型**：probe，30–45m。**不需要任何 API key、不扣费**。
- **做什么**：`scripts/probe-cutout-free.mjs`——1 张样图 → askCodex 反推提示词（自定义 ask 只描述商品主体）→ 豆包网页版 `generateOne` 免费生成 → 解析 PNG IHDR colorType + zlib 统计全透明像素。
- **前置**：用户在弹出的豆包窗口里登录一次（人工操作）。
- **产出**：`data/evidence/` 下的 cutout-probe.json（provider/free/costApproxCny=0/ok/fallback/ms 等 12 键），结论二值化：`ok=true`（透明底可用）或 `ok=false + fallback='white-bg'`（回退白底）。
- **判据**：无 `images/generations`/`ARK_API_KEY`/ark.mjs import；`costApproxCny===0`。

#### TASK-002 自动抠图任务（核心）
- **类型**：feature，60–90m。**写集仅 2 文件**：`server/cutout-task.mjs` + `server/cutout/prompt-template.txt`（不碰 ark.mjs / TaskConfigPanel / api-server，与 TASK-005 零碰撞）。
- **registerTask 形状**（照抄 pod-image-task.mjs）：`id:'cutout'`、`label:'自动抠图'`、`dryRunSupported:true`、`needsTemu:false`、`maxReal:200`、`interfaceStatus:'ready'`、fields（provider/inputDir/outDir/promptDir/ratio/askPrompt/subject/skipExisting/maxCandidates）、`listCandidates`（只读扫 `data/cutout/in`）、`runItem`；不声明 sleepMs（D-EXEC-2）。
- **runItem 流程**：读原图 → **品类识别**（订单规格 + 商品名，人工覆盖优先）→ `askers.codex`（可替换注册表，支撑自检换桩）按「反推指令 + 品类段」反推 → **返回值即最终提示词**（不套模板）→ 已有产物且非 redo 则**在调 Codex 之前就跳过**（省额度）→ `generators['doubao-web']`（可替换注册表，支撑演练桩计数）→ `generateOne(prompt, 原图, ratio)` → 落盘 `<outDir>/<主干>.png` + `<主干>.prompt.txt`（照抄 pod 命名与 skipExisting）。
- **判据**：provider 夹回 `'doubao-web'`；dryRun 零调用 generateOne（桩计数）；请求体字段形状；反推指令/品类拼装值级断言；**Codex 产出原样即提示词**（换桩 → 提示词整体换，证明无模板骨架）。

#### TASK-005 前台监控页（用户要求的页面）
- **类型**：feature（纵向切片），60–90m，**4 条 [UI-observable] 判据**（修订后共 16 条判据）。**写集 5 文件**。
- **侧栏入口**：`src/App.vue` 侧边栏「AI设计」分组在既有菜单项（出图工作台 / 日日新生图）之后新增「**自动抠图**」项，点击 `router.push('/pod/cutout')`——逐字照抄既有菜单项形状（key/label/路由字段同构），不自创字段。
- **后端**：`server/api-server.mjs` 只新增 `GET /api/cutout/state` 路由段（照抄 pod-workbench 只读路由模式与鉴权链）——扫描 `data/cutout/in` 返回 `{items, counts, dirs, task, checkedAt}`：每图 `{name, stem, bytes, mtimeMs, status, result, failMessage}`，status=pending/processing/done/failed；空目录 200+空列表；只回计数与 basename 不回绝对路径（R-05 口径）。另有 `?thumb=<name>` 二进制下发（basename 收口防路径穿越，白名单校验，200/404）。
- **前端**：`src/views/pod/cutout.vue`（照抄 workbench.vue 结构与 blob 预览生命周期）+ 路由 `/pod/cutout` + `fetchCutoutState()/fetchCutoutThumb()`。
  - **「立即检查」按钮**：点击立即执行一轮完整 poll（重扫收件目录 + 发现新图并提示），不等任何间隔
  - **新图到达只提示、不自动处理**：`processedNames` 比对，新图出现只登记并弹提示，等你点「开始抠图」（Codex 反推 + 豆包出图都要额度，绝不能趁没人看着时自动跑）；未登录豆包同样只提示
  - **列表四态**：待处理/处理中/已完成/失败 + 结果缩略图（blob URL）+ 失败原因；另有「演练」「开始抠图」手动按钮（手动触发抠图）
  - 豆包登录状态条：复用 `fetchDoubaoStatus()`/`openDoubaoWindow()`（temu.js:440），未登录时引导登录一次
- **判据**：POLL_MS 常量钉 5 分钟（已可配置）；四态计数；缩略 blob；手动触发调用 startTask；未登录阻止真执行；**侧栏入口**（App.vue 含「自动抠图」文案且路由指向 /pod/cutout；[UI-observable] 侧栏可见入口、点击导航到页面）。

#### TASK-003 回归固化：验证脚本
- **类型**：test，45–60m。`scripts/verify-cutout-task.mjs` + `verify-all.mjs` 登记。
- **断言**：桩替换 `generators['doubao-web']` 的演练零调用/真执行恰 1 次；起临时 api-server 子进程断言 `/api/cutout/state`（空目录空列表/非空清单/缩略 200/404/`../` 穿越 404）；缺 Key 可操作报错（动态 import + 临时 AI_CONFIG_PATH）；模板正向/负向；skipExisting。

#### TASK-004（可选二期）订单生产图源 CLI
- **类型**：feature，45–60m。`scripts/` 下的 cutout-from-orders.mjs（二期）：`taojin-pull.mjs` 的 `pullOrders({maxOrders})` 拉订单生产图 → `genCutoutPrompts` → 接抠图任务（`options.provider='doubao-web'`，不再 import MODELS/不需 Ark 密钥）。形成订单抠图闭环（对标竞品 orderCutout）。不改 taojin-pull 与 verify 文件。

### 5. 集成点与目录约定

| 目录/路由 | 用途 |
|---|---|
| `data/cutout/in` | 收件目录：把商品原图丢这里（页面 5 分钟轮询扫描） |
| `data/cutout/out` | 产物：`<主干>.png`（透明底商品图）+ `<主干>.prompt.txt` |
| `data/cutout/prompts` | 提示词留档 |
| `/pod/cutout` | 前台监控页（侧栏「AI设计」分组有「自动抠图」菜单入口） |
| `/api/cutout/state` | 轮询状态 API（含 `?thumb=` 缩略图） |
| 豆包窗口（9225 端口独立 profile） | doubao-web 通道，人工登录一次 |

**发货工作流**：项目当前没有发货工作流（侧栏「订单处理」是禁用占位），一期不绑定；用户发货前把图丢进收件目录即可。

### 6. 成本与速度

- **成本**：豆包网页版**免费**；Codex 反推走本机已配好的模型通道（**不新增密钥/账号/计费**，消耗该通道既有额度）。Ark/SenseNova 为按张付费备选，默认不启用。
- 速度：askCodex 反推单张数秒–数十秒（本地 CLI）；豆包网页版生成单张数十秒（网页 UI 自动化）。
- 频率适配：早晚两次发货前丢一批图进收件目录，5 分钟内页面自动发现并处理。

### 7. 验收标准（摘要，全量见 plan.json acceptance_criteria，共 19 条）

1. 抠图任务注册：`/api/tasks` 含 `cutout`（ready）
2. dryRun 演练零调用（桩计数 generateOne=0）
3. 真执行经 doubao-web 通道（provider 钉值）
4. 输出 PNG：alpha 通道 + 全透明像素统计（白底回退时校验纯白像素）
5. 批量 + skipExisting + 失败计数
6. 缺前置（未登录豆包）可操作提示，不静默
7. UI×4+：监控页四态列表 / 间隔选择器（1/5/10/30+自定义，localStorage 记忆，默认 5 分钟）/ 「立即检查」手动触发 / 缩略预览 / 手动触发抠图
11. 侧栏入口：`src/App.vue` 侧边栏「AI设计」分组含「自动抠图」菜单项，点击导航到 `/pod/cutout`（照抄既有 pod 菜单项形状）
8. `/api/cutout/state`：空目录 200 空列表、清单字段、缩略 200/404、路径穿越 404
9. 既有回归不破：`npm test` 全绿
10. 密钥卫生：不新增付费密钥依赖；模板正向/负向断言

### 8. 风险与已知关注点

| # | 关注点 | 影响 | 处置 |
|---|---|---|---|
| R1 | 免费网页通道能否出透明底未实测 | 路线根基 | TASK-001 免费 POC 硬前置，二值化结论 |
| R2 | 豆包网页版 CDP 自动化对 UI 变更敏感 | 免费通道稳定性 | POC 先验证；失败可回退 Ark（付费）或人工 |
| R3 | 豆包需人工登录一次 | 首次使用门槛 | 页面登录状态条引导 |
| R4 | askCodex 依赖本地 Codex CLI 订阅可用性 | 反推通道 | POC 一并实测 |
| R5 | 子代理环境 bash 被路由 WSL 失败（主会话正常） | 验证脚本在子代理内不可跑 | 判据写 node 直跑形式，主会话执行 |
| R6 | C5（上一轮复检器发现、细节未落盘） | 执行前未知 | 修订后复检 PASS（0.85）已覆盖修订增量；执行 TASK-002 时顺带人工复核 |
| R7 | 复检为静态核对（checker bash 不可用），判据未实跑 | 置信度残余 | 执行阶段用真实验证脚本兜底 |

### 9. 下一步

- 执行顺序：TASK-001（免费 POC，你只需登录豆包一次 + 给 1 张样图）→ TASK-002+TASK-005（W2 纵向切片）→ TASK-003（验证）；TASK-004 按需。
- 你确认后 `/maestro-next` 路由 execute，消费本 plan（current-plan = 修订版 plan.json）。
- 本轮修订置信度 0.85（复检 PASS，静态核对）；最弱维度「免费通道透明底未实测」由 TASK-001 闭环。

---

## 第五篇 · 采集详情落地（`collected_goods.detail_json`）

> 原 `COLLECT-DETAIL.md`。envelope 契约、迁移、备份、回滚、验收基线、指纹算法。

> 本文件是 **TASK-001（`detail_json` 可回滚迁移）** 的落地文档：envelope 契约、迁移方式、
> 迁移前备份、三档回滚、验收基线、指纹算法。
> 相关代码：`server/db.mjs`（`ensureDetailJsonColumn`）、`scripts/backup-temu-db.mjs`、
> `scripts/rollback-detail-json.mjs`。写入 `detail_json` 的路径**不在本任务**（归 TASK-003），
> 本任务只提供列容器 + 可回滚的迁移与验证。
>
> 硬约束（来自 Session DoD）：`collected_goods` 现有 **138 行不得丢失**；迁移后 12 列口径
> `sha256` 必须仍等于 `753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72`。

---

### 1. `detail_json` envelope

列定义：`collected_goods.detail_json TEXT`（**可空、无 DEFAULT、不建索引**）。
为什么是 TEXT 而不是 JSONB：SQLite 无原生 JSON 类型（3.53 有 json1 函数但类型仍是 TEXT）；
直接存 JSON 文本，读取时 `JSON.parse` + `_meta.schema` 版本分支，避免破坏既有 12 列口径。

顶层 envelope（逐字承接 analyze 步 `findings.json#detail_json_schema.envelope`）：

```json
{
  "_meta": { "kind": "collected-goods-detail", "schema": "collected-goods-detail/1.0" },
  "goodsId": "string（必填，冗余自 collected_goods.goods_id，便于单行自洽）",
  "url": "string（采集源 URL）",
  "fetchedAt": "ISO8601 string",
  "fetchStatus": "enum: ok | rate_limited | blocked | parse_error | partial",
  "fetchError": "object|null —— 命中 429 时必填 { errorCode:406008, errorMsg, httpStatus:429, source:'ssr'|'csr' }",
  "identity": {
    "title": "string|null（store.goods / pageAlt 优先）",
    "titleEn": "string|null（pageAltMap 优先）",
    "goodsId": "string",
    "mallId": "string|null",
    "brand": "string|null"
  },
  "carousel": {
    "bannerList": "[{ url, urlId, id, type, priority, width, height, video:{videoUrl,width,height}|null }] —— 来自 store.goods.bannerList，或按 type∈{1,13} 从 store.goods.gallery 拆分",
    "detailList": "[{ url, type:2, priority }]",
    "customImageList": "[{ url, type:17, priority }]",
    "rawGallery": "[…]（未拆分的 store.goods.gallery 原样，留作回归比对）",
    "video": "{ videoUrl, width, height }|null",
    "defaultGalleryIndex": "number|null",
    "bannerRatio": "number|null"
  },
  "skus": {
    "skuList": "[{ skuId, isOnsale, thumbUrl, galleryId, skuExt, specs:[{ specKey, specKeyId, specValue, specValueId, specKeyShowName }] }]",
    "skuList[].skuExt": "**对象**（真实形态；实测真库 4/4 条 SKU 均为 dict，形如 {salePrice,skuModel,isOnsale,limitQuantity,unitMainPrice}）—— **它不是货号**。发布体的 productSkuReqs[].extCode 要求 string，故 server/publish-template-merge.mjs 的 toExtCodeString 负责归一（对象内无已知货号键 → ''，与权威 collectProductPublish.js#L212 的 extcode || '' 同语义）；透传对象会让平台只回泛化的「参数错误」(errorCode 1000002)。",
    "skcList": "[{ skcId, specId, specValueId, gallery:[{ url, priority }] }]",
    "specDimensions": "[{ type, specKeyId, specKeyShowName, values:[string], valueIds:[string] }]（来自 store.formatSkuData.skuTypeValues）",
    "sku4Valid": "[…]",
    "defaultSku": "object|null",
    "specValueId2SpecValueMap": "object<string,string>",
    "specKeyId2SpecKeyMap": "object<string,string>"
  },
  "properties": {
    "goodsProperty": "[{ key, values:[string], iconV2:{url,pcWidth,pcHeight}|null, copyable:boolean, valueColor, showType, enhanceDisplay, enhanceIcon }]",
    "goodsEnhanceProperty": "[…同上]",
    "dimensionIllustration": "{ entrance:{ text } }|null",
    "mPids": "{ key, value: { [skuId]: string } }|null（疑似货号，语义待实测确认）"
  },
  "dimensionsWeight": {
    "_status": "not_available（消费者详情页无 typed 字段，实测 0 命中）",
    "volumeLen": "number|null",
    "volumeWidth": "number|null",
    "volumeHeight": "number|null",
    "volumeUnit": "enum: cm|mm|null（待成功采样实测）",
    "weightValue": "number|null",
    "netWeightValue": "number|null",
    "weightUnit": "enum: g|kg|null（待成功采样实测）",
    "source": "manual|seller_api|property_text_regex|null"
  },
  "extCode": {
    "value": "string|null",
    "level": "sku|skc|unknown|null",
    "source": "mPids|seller_api|manual|null"
  },
  "pricing": {
    "listPrice": "number|null（列表页 priceInfo.price，单位待实测确认）",
    "supplierPrice": "number|null",
    "suggestedPrice": "number|null"
  },
  "delivery": "object|null（store.delivery / store.skuInfoMap[skuId].delivery 摘要）",
  "provenance": {
    "readFrom": "enum: initial_props_store | rawData_store | api_intercept",
    "pathsUsed": "[string]（实际命中的字段路径，便于回归）",
    "notAvailable": "[string]（本次取不到的路径，必须显式登记，禁止静默）"
  }
}
```

**兼容规则**：除 `_meta` / `goodsId` / `fetchStatus` 外全部字段可为 `null`；读取方按
`fetchStatus` + `provenance.notAvailable` 决定降级策略；未来升版**只加字段不删字段**。
size 预算 8~40 KB/商品。

**未闭合项（不得写死）**：`OP-01` —— 详情页「主体非空」样本尚未取得（本机出口 IP 持续
429）。因此 `dimensionsWeight` 恒为 `_status:"not_available"`、`volumeUnit`/`weightUnit` 的
枚举值、`mPids` 的货号语义、`bannerList` 每项完整键集合都**保持待实测**。任何实现都不许
把猜测值写成确定值（R-04）。

---

### 2. 迁移

#### 2.1 DDL（唯一一处）

```sql
ALTER TABLE collected_goods ADD COLUMN detail_json TEXT
```

**为什么必须走 ALTER，而不是只改建表文本**：`server/db.mjs` 用的是
`CREATE TABLE IF NOT EXISTS`，对**已存在**的表是 no-op ⇒ 只改 DDL 文本不会给现存 138 行的
库加列。新建库靠 DDL 文本（已把 `detail_json  TEXT` 追加为最后一列），现存库靠这条 ADD COLUMN。

**为什么安全（findings U5 的 6 条论证）**：

1. 可空 + 无 DEFAULT ⇒ 只改 `sqlite_schema` 文本，不重写表内容、不扫描既有行，既有行读回 `NULL`。
2. 无 NOT NULL ⇒ 既有 138 行不可能违反新 schema。
3. 无 DEFAULT ⇒ 不伪造任何值。
4. 不牵连索引 / 约束 / 视图 / 外键（`index_list` 5 条均无关；全库 0 触发器 0 视图；DDL 无 `REFERENCES`）。
5. 所有读路径忽略新列（`server/db.mjs` 的 `SELECT *` 只映射具名字段；`analytics*.mjs` 全用显式列清单）。
6. 所有写路径仍合法（`collected_goods` 的唯一写者 `server/db.mjs` 的 INSERT 显式列 12 列、
   UPDATE 具名列、DELETE），**本任务不改 `upsertGoods` 的 12 列 INSERT**。

**追加在最后一列**：`ALTER ... ADD COLUMN` 只能尾追，把 `detail_json` 也放在建表文本末尾，
可以让「新建库」与「迁移库」的 `cid` 顺序一致。

#### 2.2 幂等骨架与插入点

实现：`server/db.mjs` 的 `export function ensureDetailJsonColumn(handle = db)`，模块作用域调用一次。

插入点：`collected_goods` / `collect_log` 建表 DDL 块**之后**、`export function upsertGoods`
**之前** —— 保证任何 `SELECT *` 读路径之前列已存在；`import` 期建库即完成补列。

流程（失败即 `throw`，绝不静默吞异常）：

```
before  = SELECT COUNT(*) FROM collected_goods
has     = SELECT COUNT(*) FROM pragma_table_info('collected_goods') WHERE name='detail_json'
if has  → 跳过（rows>0 时打印一行跳过提示；空库不打：新建库的建表 DDL 已含该列）
[write-manifest] 打印将执行的 DDL + 目标库 + 预期行数      ← Session 硬约束：真写前打印写入清单
busy_timeout = 8000                                        ← 常驻 api-server 持连接，避免 SQLITE_BUSY
事务内 ALTER TABLE ... ADD COLUMN
[migrate] 打印 rows: before -> after, column_added=<bool>
if !column_added || after !== before → throw
```

`handle` 参数是为了让副本验证（`scripts/rollback-detail-json.mjs`）能在**不变**模块单例的情况下
对任意库执行同一份逻辑。

#### 2.3 `TEMU_DB_PATH` 隔离（加法式修正）

`server/db.mjs` 的库路径改为：

```js
const DB_PATH = process.env.TEMU_DB_PATH ? path.resolve(process.env.TEMU_DB_PATH) : path.join(DATA_DIR, 'temu.db');
```

与 `server/product-db.mjs:15` 同构；**不设该环境变量时行为不变**。为什么必须支持：
`scripts/verify-all.mjs` 给每个子脚本注入 `TEMU_DB_PATH`，但路径硬编码时该隔离对 `db.mjs`
完全无效 —— 任何 `import './server/db.mjs'`（含副本验证、任何校验脚本）都会直接打开真库并补列。
有了它，副本验证才可能「DDL 只跑在临时副本上」。

#### 2.4 落地顺序（不可颠倒）

```bash
node scripts/backup-temu-db.mjs                    # ① 先备三件套（见 §3）
node scripts/rollback-detail-json.mjs --verify-ddl  # ② 副本 / :memory: 上验完 DDL
node --input-type=module -e "await import('./server/db.mjs')"   # ③ 才触发真库迁移
```

---

### 3. 迁移前必做：备份三件套（R-10）

实测（迁移前）：

| 文件 | 字节 | 说明 |
|---|---|---|
| `data/temu.db` | **98304** | 主文件 = 24 页 |
| `data/temu.db-wal` | **531512** | 129 帧 |
| `data/temu.db-shm` | **32768** | WAL 索引 |

而逻辑 `PRAGMA page_count` = **57**（57 × 4096 = 233472 B）⇒ **至少 33 页已提交数据只活在 `-wal` 里**。
**只 cp 一个 `.db` 的迁移前快照会丢数据**：把 `data/temu.db` 单独拷到临时目录后用只读连接读，
`SELECT COUNT(*)` 只有 **40** 行（应 138）—— 本仓库的 `--verify-ddl` 会把这个负面对照实测出来。

```bash
node scripts/backup-temu-db.mjs                                    # → data/.backups/<ISO 时间戳>/
node scripts/backup-temu-db.mjs --out=data/.backups/pre-migrate    # 迁移前固定落点（推荐）
```

脚本行为：逐个文件打印 `bytes` + `sha256` 并复算拷贝后的 sha256 比对；**三件缺一或 wal 字节
为 0 即 `FAIL backup ...` + exit 1**；末行 `OK backup files=3 dir=<dir> db=<n> wal=<n> shm=<n>`。
本脚本**只读源文件**：绝不 checkpoint / DROP / DELETE / 写源库。
（注意：checkpoint 之后 `-wal` 可能被截断为 0 字节 —— 那时脚本会 FAIL，这是刻意的：它只用于
**迁移前**快照。）

备份落点默认 `data/.backups/`；`.gitignore` 只忽略 `data/*.db`，**不**覆盖子目录 ⇒ 备份目录
不要提交进版本库。

---

### 4. 回滚三方案

| 方案 | 丢数据？ | 需要 DDL？ | 前置条件 | 命令 |
|---|---|---|---|---|
| **preferred / functional** | 否（数据全留） | 否 | 无 | `node scripts/rollback-detail-json.mjs` |
| **structural** | **是（`detail_json` 全部数据永久丢失）** | 是（`DROP COLUMN`） | 必须先备 db+wal；列未被索引/视图/触发器引用 | `node scripts/rollback-detail-json.mjs --mode=structural --confirm` |
| **fallback** | 否（重建 12 列，`detail_json` 一并消失） | 是（表重建） | 仅当 `DROP COLUMN` 不可用 | `node scripts/rollback-detail-json.mjs --mode=fallback` |

1. **preferred —— 功能回滚（零风险零丢数据）**：发一版不读取 `detail_json` 的代码。列留在库里、
   数据全保留、无 DDL、无锁冲突。**任何**「新功能出问题想下线」都应先选这一档。
   末行（精确）：`OK functional rollback: 无需 DDL，代码停止读取 detail_json`。
2. **structural —— `DROP COLUMN`**：SQLite ≥ 3.35.0 支持，本机实测 3.53.4。
   ⚠️ **永久丢失 `detail_json` 全部数据**（只恢复 schema，不恢复数据）；执行前必须先
   `node scripts/backup-temu-db.mjs`。不带 `--confirm` 时脚本只打印计划并以 exit 1 拒绝：
   `拒绝执行：structural 回滚会永久丢失 detail_json 数据，需 --confirm 且先备份`。
   约束：该列不得被索引 / 唯一 / 主键 / 外键 / 视图 / 触发器引用（设计上就不建索引）。
3. **fallback —— 表重建**（仅当 `DROP COLUMN` 不可用）：`BEGIN IMMEDIATE` → 建
   `collected_goods_new`（逐字复制 12 列，含两个 NOT NULL）→ `INSERT ... SELECT` 12 列 →
   断言 `COUNT=138` 否则 `ROLLBACK` → `DROP` 旧表 → `RENAME` → 手工重建 4 个索引
   （`sqlite_autoindex_collected_goods_1` 随 PK 自动重建）→ `COMMIT` → 重放 12 列指纹。

**安全边界（关键）**：`scripts/rollback-detail-json.mjs` **永不直改源库** ——
所有 DDL 只跑在 `fs.mkdtempSync` 出来的 db+wal+shm 副本上（或 `:memory:`）。脚本在开头 / 结尾
各算一次源库三件套 sha256 并打印 `[guard] ... unchanged=true/false`，且只以可写方式打开副本。

---

### 5. 验收基线

| 项 | 基线值 |
|---|---|
| `collected_goods` 行数 | **138** |
| 12 列口径指纹 | `sha256=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` |
| 列数（迁移后） | **13**（12 原有列 + `detail_json`） |
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA index_list(collected_goods)` | **5** 条：`idx_mall` / `idx_keyword` / `idx_sales` / `idx_price` / `sqlite_autoindex_collected_goods_1`(pk) |
| `detail_json` 是否建索引 | **否**（否则 structural 回滚的 `DROP COLUMN` 会被拒绝） |
| SQLite / better-sqlite3 | 3.53.4 / 13.0.3 |

回归口径：本任务**不新增、不修改任何 `scripts/verify-*.mjs`**，`scripts/verify-all.mjs` 的
分母恒为 **9**（`node scripts/verify-all.mjs --list | wc -l` → `9`）。目标 `9/9`；
本 Session 开工实测为 **8/9**，唯一失败项 `verify-logs-evidence.mjs` 是竞品客户端持续写日志
导致的计数漂移（容差 5、实测漂移 8）——**环境性既存失败，与本迁移无关**
（见 `.workflow/sessions/20261030-ralph-collect-publish/runs/run-d4f67591f059/work/evidence/BASELINE.md`）。

迁移后复算（只读，最强断言）：

```bash
node --input-type=module -e "import {createRequire} from 'node:module'; import crypto from 'node:crypto'; const req=createRequire(process.cwd()+'/package.json'); const D=req('better-sqlite3'); const db=new D('data/temu.db',{readonly:true,fileMustExist:true}); const cols=['goods_id','title','en_title','image','price','sales','mall_id','url','tags','keyword','first_seen','last_seen']; const rows=db.prepare('SELECT '+cols.join(',')+' FROM collected_goods ORDER BY goods_id').all(); const h=crypto.createHash('sha256'); for(const r of rows) h.update(JSON.stringify(r)); console.log('rows='+rows.length,'fingerprint='+h.digest('hex'),'detail_json='+(db.prepare(\"SELECT COUNT(*) n FROM pragma_table_info('collected_goods') WHERE name='detail_json'\").get().n?'present':'absent'));"
```

期望输出：

```
rows=138 fingerprint=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72 detail_json=present
```

---

### 6. 12 列口径指纹的精确算法

口径必须**逐字**如下，任何变体都不命中（planner 实测过 7 种候选拼接，只有这一种命中）：

* 列顺序固定：`goods_id, title, en_title, image, price, sales, mall_id, url, tags, keyword, first_seen, last_seen`
  （**不含** `detail_json`）。
* `ORDER BY goods_id`。
* 逐行 `JSON.stringify(row)` 依次喂入**同一个** `crypto.createHash('sha256')`，
  **无任何分隔符**（不拼 `\n`、不拼 `,`、不拼 `|`）。
* `digest('hex')`。

```bash
node -e "const req=require('module').createRequire(process.cwd()+'/package.json'); const D=req('better-sqlite3'); const crypto=require('node:crypto'); const db=new D('data/temu.db',{readonly:true,fileMustExist:true}); const cols=['goods_id','title','en_title','image','price','sales','mall_id','url','tags','keyword','first_seen','last_seen']; const rows=db.prepare('SELECT '+cols.join(',')+' FROM collected_goods ORDER BY goods_id').all(); const h=crypto.createHash('sha256'); for(const r of rows) h.update(JSON.stringify(r)); console.log('rows='+rows.length,'fingerprint='+h.digest('hex'));"
```

脚本内部（`scripts/rollback-detail-json.mjs` 的 `fingerprint(handle)`）用同一口径实现，
并在副本 / 重建后的表上把它与常量
`753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` 逐字节比对。

---

### 7. 验证基线（采集详情轨）

> 本节交代采集详情轨验收脚本**为什么命名为 `check-*.mjs`**、**为什么 `npm test` 的分母不因它而变化**，
> 以及 6 个断言组与 R-id 的对应关系与复跑命令。**只追加，不删改第 1-6 节。**

#### 7.1 分母不因本脚本而变（代替「新增一个 verify 脚本」）

`scripts/verify-all.mjs`（= `npm test` 入口）用 `readdirSync('scripts')` + `/^verify-.*\.mjs$/`
**自发现**验证脚本，并以 `found.length` 作为分母。若本轨验收脚本命名为
`scripts/verify-collect-detail.mjs`，分母会被 +1，与 Session DoD 硬约束「`npm test` 基线保持不动」冲突。

因此本轨验收脚本命名为 **`scripts/check-collect-detail.mjs`**：`check-` 前缀**不匹配** `^verify-.*\.mjs$`
⇒ **不被 `verify-all` 自发现** ⇒ 分母不因它变化；同时由既有 `scripts/verify-new-tasks.mjs` **末尾新增的
一段 `spawnSync` 调用**（T23 段）把它纳入 `npm test` 的执行路径。于是「新增断言组」与「分母不动」同时成立：

- `scripts/verify-all.mjs` **逐字节未改**，sha256 仍 = `48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982`；
- `REQUIRED_MANIFEST` **不增条目**；
- `verify-new-tasks.mjs` 之外，`verify-all` 自发现到的其余 9 个 verify 脚本**零改动**；
  `verify-new-tasks.mjs` 只在末尾**新增** 1 条 `assertOk` + 顶部新增 1 行 `node:url` import，T1..T22 断言**一字不改**。

> ⚠️ 计划时（2026-10-30）分母 = **9**；本 Session 执行窗口内另一个工作流新增了
> `scripts/verify-sensenova-image.mjs`（与本轨无关），使 `verify-all` 自发现分母变为 **10**。
> 即「分母保持 9」的**运行时不变式**是「**分母不因本脚本 +1**」（现基线 10，本脚本不使其变 11）；
> 该外部文件不由本轨控制，也未被本轨修改。

#### 7.2 6 个断言组 ↔ R-id

| 断言组 | R-id | 断言要点 |
|---|---|---|
| `429-empty-shell` | R-01 | `detectRateLimit` 命中 `{errorCode:406008, httpStatus:429}`（ssr / csr 两分支）；空壳判 `fetchStatus=rate_limited`、`ok=false`，**不得**下探成空详情；写库门禁拒绝且消息含 `fetchStatus=rate_limited` |
| `rawdata-snapshot` | R-02 | 只读 `rawData`（SSR 快照）且主体为空 ⇒ `readFrom=rawData_store` + `fetchStatus=parse_error`（≠ ok）；门禁拒绝且消息含 `fetchStatus=parse_error` |
| `normal-sample` | G2 | 主体齐备样本 ⇒ `fetchStatus=ok` / `ok=true`；envelope 15 顶层键**定序**、`_meta`、identity / carousel / skus / extCode / pricing 逐字段、`validateDetailForWrite` 放行、JSON 往返等价 |
| `not-available` | R-04 | 尺寸重量 7 条路径 + 价格 2 条 + `extCode.*` 恒登记 `not_available`；即使 store 里塞「疑似重量」诱饵也**不伪造**数值 |
| `migration-fingerprint` | R-13 / OP-04 | 在 `data/temu.db` 的 **online-backup 临时副本**上真跑一次 `ensureDetailJsonColumn`：`rows=138`、12 列口径 sha256 逐字节 = DoD 常量、既有行逐列不变、既有行 `detail_json` 仍为 NULL；含 data-guard（`DB_PATH` 非 `data/temu.db`） |
| `server-gate` | R-03 / R-11 | `validateDetailForWrite` 全拒绝码（`not_object` / `schema_mismatch` / `goods_id_mismatch` / `fetch_status_not_ok`）与唯一放行路径（`fetchStatus=ok`）；源码级顺序 `门禁 < [write-manifest] < upsertGoods < updateGoodsDetail` |

#### 7.3 复跑命令（全部离线、库隔离）

```bash
node scripts/check-collect-detail.mjs         # 期望末行 OK collect-detail 6/6（exit 0）
node scripts/verify-new-tasks.mjs            # 期望末行 🎉 全部断言通过（含 T23 段 + OK collect-detail 6/6）
node scripts/verify-all.mjs --list | wc -l   # 期望 10（计划基线 9，外部新增 1 个 verify 脚本；本脚本不使其变化）
node scripts/verify-all.mjs --list           # 输出中不含 check-collect-detail.mjs
```

`check-collect-detail.mjs` **完全离线**：第 1 行可执行语句即把 `TEMU_DB_PATH` 指向系统临时目录，
0 次联网、0 次真实采集、0 次写 `data/temu.db`（迁移指纹组只在 online-backup 副本上执行 DDL，
并对源库三件套做 `[guard] ... unchanged=true` 断言）。

---

### 8. 验收结论与数字台账

> 本节是 **TASK-011（收尾）** 追加的采集详情轨验收结论。**完整验收结论（覆盖矩阵 / `R-01..R-15` 处置 /
> 回滚与备份 / 口径差与已知边界 / 未闭合项）见** [`contracts/COLLECT-PUBLISH-VERDICT.md`](contracts/COLLECT-PUBLISH-VERDICT.md)
> —— 本文件只登记**采集详情轨**这一段的断言与数字，不重复造数。**只追加，不删改第 1-7 节。**

#### 8.1 六组断言 ↔ R-id 对照

| 断言组 | R-id | 要点（复算见 §8.2） |
|---|---|---|
| `429-empty-shell` | R-01 | `detectRateLimit` 命中 `{errorCode:406008, httpStatus:429}`（ssr / csr 两分支）；空壳判 `fetchStatus=rate_limited`、**不得**下探成空详情 |
| `rawdata-snapshot` | R-02 | 只读 `rawData`（SSR 快照）且主体为空 ⇒ `readFrom=rawData_store` + `fetchStatus=parse_error`（≠ ok） |
| `normal-sample` | G2 | 主体齐备样本 ⇒ `fetchStatus=ok`；envelope 15 顶层键定序、`_meta` / identity / carousel / skus / extCode / pricing 逐字段、门禁放行、JSON 往返等价 |
| `not-available` | R-04 | 尺寸重量 7 条路径 + 价格 2 条 + `extCode.*` 恒登记 `not_available`；塞「疑似重量」诱饵也**不伪造**数值 |
| `migration-fingerprint` | R-13 / OP-04 | 在 `data/temu.db` 的 online-backup 副本上真跑 `ensureDetailJsonColumn`：`rows=138`、12 列口径 sha256 = DoD 常量、既有行逐列不变 |
| `server-gate` | R-03 / R-11 | `validateDetailForWrite` 全拒绝码与唯一放行路径；源码级顺序 `门禁 < [write-manifest] < upsertGoods < updateGoodsDetail` |

#### 8.2 复跑命令（全部离线、库隔离）

```bash
node scripts/check-collect-detail.mjs         # 期望末行 OK collect-detail 6/6（exit 0）
node scripts/verify-all.mjs --list | wc -l    # 期望 9（计划基线；本轨不新增 verify-*.mjs）
node scripts/verify-all.mjs                   # 期望末行 全部验证通过：9/9
```

> ⚠️ 实际执行窗口内，`scripts/verify-all.mjs` 的**自发现分母**被**外部写入**（非本 Session 新增的
> `scripts/verify-sensenova-image.mjs`）从 9 推为 **10**，`--list | wc -l` 实测 **10**；且 `verify-logs-evidence.mjs`
> 存在**开工前既存**的环境性失败（竞品客户端持续写日志导致 2 条硬锚点漂移）。故上面两条命令的**字面期望值**
> 在本次窗口内不可达 —— 真实结论见 `contracts/COLLECT-PUBLISH-VERDICT.md` 的 Deviations D1/D2/D-wal，
> 以及 `data/evidence/verify-report.json`（`passed=9 / total=10 / failed=1`）。**未削弱任何断言、未新增/未修改 verify 脚本。**

#### 8.3 数字台账（采集详情轨）

| 数字 | 来源 | 复算 |
|---|---|---|
| `rows=138`（迁移前后 `COUNT(*)` 不变） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.rows` | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.rows)"` |
| 12 列口径 `sha256=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.{fingerprint,fingerprintBefore}` | 只读 SQL 复算见本文件 §5 / §6（`fingerprint` 逐字节相等） |
| 备份三件套 `98304 / 531512 / 32768`（计划期基线；本次实测 wal=`535632`，漂移 +4120） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.backup` | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.backup)"` |
| `page_count=57`（57 × 4096 = 233472 B） | `data/temu.db`（只读） | `node -e "const D=require('better-sqlite3');const db=new D('data/temu.db',{readonly:true,fileMustExist:true});console.log('page_count',db.pragma('page_count',{simple:true}))"` |
| `detail_json` 列存在（`colsBefore=12 → colsAfter=13`） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.{colsBefore,colsAfter,columnAdded}` | 同上行复算 |

#### 8.4 未闭合项 `OP-01`（显式登记，不静默）

- 详情页「商品**主体非空**」的真实样本**未取得**（本机出口 IP 对详情 SSR/CSR 上游持续 **429**）⇒
  `dimensionsWeight` 保持 `_status='not_available'`，`volumeUnit`/`weightUnit` 的枚举值、`mPids` 的货号语义、
  `bannerList` 每项完整键集合均**保持待实测**。
- 闭合方式：限流窗口过后重跑详情探测（`work/probe-detail-v3.mjs` 或人工在真实浏览器执行提取片段）。
  **拿到采样后只需**更新 `server/publish-template-merge.mjs` 里 `/product/query` 回退常量与区间带
  （`RANGE_GUARD` 的**单点**），不需改结构。
- 与之配套的 `OP-02`（`queryOrSaveSpec` / `queryCategoryTemplateProperties` 的完整响应 schema）与
  `OP-05`（anniston 端点是否需 `anti-content`）同样未闭合，逐条见 `contracts/COLLECT-PUBLISH-VERDICT.md#9`。

---

### 9. 采集箱数据源扩展（T1 库层：3 个可空列 + 分组表 + 侵权状态回填）

> 本节是 **T1（库层）** 追加的。**只追加，不删改第 1-8 节**：第 1-8 节记的是 `detail_json` 那一次迁移，
> 本节记的是同一张表上的**第二次**加法式迁移（供「按竞品重做采集箱页」的 T2/T3/T4 消费）。
> 竞品列（ID / 商品信息 / 侵权状态 / 销量 / 预发布店铺 / 商品模板 / 采集时间 / 操作）与本库的对应关系：
> `ID`=既有 `goods_id`（**不新增列**）、`预发布店铺`=**复用既有 `mall_id`**（不新增店铺列）、
> `商品模板`=`ref_template_id`、`分组`=`group_id` + `collect_groups`、`侵权状态`=`infringement_status`。

#### 9.1 新增列 / 表的语义

| 列 | 类型 | 可空 | 语义 | 写侧唯一入口（`server/db.mjs`） |
|---|---|---|---|---|
| `ref_template_id` | TEXT | 是 | 该行「引用的商品模板」id（来自模板管理模块，**不建外键**、不做存在性校验，保持可空列的轻量口径） | `bindGoodsRefTemplate(goodsId, id)` |
| `group_id` | INTEGER | 是 | 指向 `collect_groups.id`（**不建外键**）；`NULL` = 未分组 | `assignGoodsGroup(ids, groupId)`（批量=逐行，同一事务；写前校验分组存在，拒绝悬空 id） |
| `infringement_status` | INTEGER | 是 | 侵权状态（`0` = 采集侧返回的原始值；`NULL` = 未知 / 未检测）。由 `detail_json` 回填或行级改写 | `setGoodsInfringementStatus(goodsId, v)` |
| `mall_id`（既有列，T1 未改其类型） | TEXT | 是 | 「预发布店铺」列**直接复用**它（实测非空 140 行），T1 只**新增**一个独立写入口 | `bindGoodsMall(goodsId, mallId)` |

| 表 | 列 | 说明 |
|---|---|---|
| `collect_groups` | `id INTEGER PRIMARY KEY AUTOINCREMENT`、`name TEXT NOT NULL UNIQUE`、`create_time TEXT NOT NULL`、`update_time TEXT NOT NULL` | 分组表（新表）。`name` 的 `UNIQUE` 自带 1 条隐式索引 `sqlite_autoindex_collect_groups_1`；0 外键、0 触发器、0 视图 |

**为什么不建索引 / 不建外键**：三条 `ADD COLUMN` 只有「可空 + 无 DEFAULT + 无 NOT NULL + 不建索引」才能在
**不重写既有行**的前提下完成（与 §2.1 的 6 条论证同源，`DROP COLUMN` 也才可用）；外键会让 `DROP`/重建路径变复杂，
且 `group_id` 的悬空风险已由**写侧显式校验**（`assignGoodsGroup` 抛错）与**删除分组时同事务解绑**覆盖。

**读出口**：`queryGoods()` 的每个 item **新增** `refTemplateId` / `groupId` / `infringementStatus` 三个字段
（旧字段与旧语义**一字未改**），并**新增**可选筛选参数 `groupId` / `infringementStatus`（不传 ⇒ `WHERE` 与迁移前逐字相同）；
批量读新列为 `findCollectedExtByIds(ids)`。既有函数（`getCollectedGoodsRow` / `findCollectedBaseByIds` /
`listCollectedSummaries` / `getGoodsDetail`）**零改动**。

#### 9.2 迁移与回填（幂等；实现见 `server/db.mjs`）

```sql
ALTER TABLE collected_goods ADD COLUMN ref_template_id TEXT
ALTER TABLE collected_goods ADD COLUMN group_id INTEGER
ALTER TABLE collected_goods ADD COLUMN infringement_status INTEGER
CREATE TABLE IF NOT EXISTS collect_groups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  create_time  TEXT NOT NULL,
  update_time  TEXT NOT NULL
)
```

- 实现：`export function ensureCollectBoxSchema(handle = db)`（import 期调用一次，**幂等**：逐项探测列/表，已存在即跳过），
  失败即 `throw`（`缺列=` / `rows before -> after` 校验），**[write-manifest] 在每次真写前逐条打印**。
- 建表文本（`CREATE TABLE IF NOT EXISTS collected_goods`）也把这三列**追加在 `detail_json` 之后**，
  保证「新建库」与「迁移库」的 `cid` 顺序一致（与 §2.1 的「追加在最后一列」同一口径）。
- 回填：`export function backfillInfringementStatus(handle = db)` 把 `detail_json` 里的侵权状态**提升到新列**，
  兼容两条路径（`infringementStatus` 优先，其次 `raw.infringement_status`），值归一为 INTEGER
  （有限数字 → 截断取整；十进制整数字符串 → `Number`；其余（`null` / `''` / 中文 / 对象）**不回填**，
  并打印 `⚠ 非法值行数=`，**绝不静默写成 0**）。`UPDATE` **只写 `infringement_status` 一列**
  （`WHERE goods_id = ?`），不动其余 12 列、不动 `detail_json`；幂等（只处理该列为 `NULL` 的行）。
- 归一函数单独导出：`normalizeInfringementStatus(value)`（回填与行级写侧共用同一套规则）。
- 落地顺序（与 §2.4 同构）：① 先备三件套 → ② 副本/`check` 脚本上验 → ③ 才在真库上触发：
  `node --input-type=module -e "await import('./server/db.mjs')"`。

**真库（`data/temu.db`）T1 实测**：

| 项 | 值 |
|---|---|
| 迁移前 → 迁移后列数 | 13 → **16**；迁移前后 `COUNT(*)` 均 **312** |
| 新增表 | `collect_groups`（4 列，1 条 UNIQUE 隐式索引） |
| 回填 | `detail_json` 非空 174 行中 **172 行**有侵权状态（两路径同时存在），`updated=172`；值全为整数 `0` |
| 既有 12 列 | 全表 12 列 sha256 = `218cc56844aa477c7420e392ea1cda3836d1c7ccba835501dc21df3ac115e641`（与迁移前**逐字节相同**，diff=0；`goods_id` 集合 sha256 = `20ae6fdc…2544`） |
| 二次/三次运行 | 均 `[migrate] … 已存在，跳过` + `[backfill] … 已回填，跳过`（幂等） |

#### 9.3 回滚（与 `scripts/rollback-detail-json.mjs` **同一口径**）

`scripts/rollback-detail-json.mjs` 只认 `detail_json` 那一列（本 T1 **不改该脚本**，它正被另一任务引用）；
本节新增的列/表**沿用它的三档口径**（同一语义、同一安全边界：DDL 只跑在 `fs.mkdtempSync` 副本上、永不直改真库）：

| 档 | 对 T1 新增列/表的等价操作 | 丢数据？ | 需要 DDL？ | 前置条件 |
|---|---|---|---|---|
| **functional（首选）** | **发一版不读取/不写入 `ref_template_id` / `group_id` / `infringement_status` / `collect_groups` 的代码**。列与表留在库里、数据全保留、无 DDL、无锁冲突 | 否 | 否 | 无 |
| **structural** | `ALTER TABLE collected_goods DROP COLUMN ref_template_id` / `… group_id` / `… infringement_status` + `DROP TABLE collect_groups`。**需 `--confirm` 与器具（三件套）备份**；`DROP COLUMN` 要求该列未被索引/唯一/主键/外键/视图/触发器引用（本设计满足） | **是**（新建的分组与绑定信息永久丢失） | 是 | 必须先 `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套） |
| **fallback** | 表重建（12 列原样 + 4 个索引），仅当 `DROP COLUMN` 不可用 | 是（重建只搬 12 列） | 是 | 同 structural |

> ⚠️ **口径提醒（不静默）**：`rollback-detail-json.mjs --verify-ddl` 与另两个脚本把
> 「复位后列数」写死为 **12 / 13**（`scripts/rollback-detail-json.mjs:184`、`scripts/check-collect-detail.mjs:307,330`、
> `scripts/check-collect-publish-e2e.mjs:343,352`）。T1 在真库上加了 3 列后，这些断言**必然实测红**
> （`复位后列数 15 != 12` / `副本列数 16 期望 12 或 13`）。本 T1 **未改**这三个脚本（它们由另一并发任务持有）；
> 待其把断言改为「12 列口径不受新列影响 / 列数 ≥13」后即可复绿。**这不削弱任何数据不变量**：
> 「迁移前快照 138 行 12 列逐字节不变」这条真正的判据（`scripts/lib/pre-migrate-snapshot.mjs`）仍然全绿。

#### 9.4 T1 验收（离线、真库只读）

```bash
node scripts/check-collect-box-schema.mjs     # 期望末行 OK collect-box-schema 6/6（exit 0）
```

6 个断言组：`migration-idempotent`（复位副本 13→16 列 + 新表，跑两次结果一致）/ `preserved-12-cols`
（快照 138 行子集 + 本轮开跑前基线 `312 行 / idsSha256 / fp12`，**diff=0**）/ `backfill-matches-detail`
（回填行数 **172** = `detail_json` 里确有侵权状态的行数，**本地独立解析**，逐行比对 + SQLite 类型全为 integer；
空列副本首次 172、二次 0）/ `schema-shape`（可空/无 DEFAULT/类型/0 外键/0 触发器/0 视图/索引仍 5 条）/
`groups-crud-and-bind`（分组 CRUD + 行级绑定 模板/店铺/侵权 + 批量设置分组；写操作**不碰 12 列**）/
`real-db-guard`（真库 `16 列 / collect_groups / 已回填 172` + 三件套 sha256 `unchanged=true`）。

脚本命名用 `check-` 前缀（与 §7.1 同一理由）：**不进 `npm test` 的分母**，`scripts/verify-all.mjs`
逐字节未改（sha256 仍为 `48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982`）。

### 10. 从淘金出海采集箱迁移（把数据搬到本机）

> 本节与 §1~§9 是两件事：那几节讲 `detail_json` 这一**列**怎么落地；本节讲**整库记录**怎么从竞品搬过来。

#### 10.1 为什么需要

采集记录原先存在竞品服务端，而竞品明写「采集记录保留 180 天，清理后仍保留去重标识」—— 超期即清。
本工具把记录搬进**本机** `data/temu.db` 之后就不受那条策略影响（本库没有任何过期/清理逻辑，
全仓只有按 `goodsId` 的删除与全库清空）。所以迁移的价值是：**趁还够得着，先把数据搬到自己的盘上。**

⚠ **迁移与去重无关。** 去重自始至终只依赖本库 `goods_id TEXT PRIMARY KEY` + upsert +
`import-raw` 的幂等预检，三层全是本地的。竞品服务端是否还在、是否已清，对去重零影响。

#### 10.2 数据来源与鉴权

- 接口：`POST https://taojinchuhai.com/api/collect/product/page`（游标翻页）
- 页签：只搬 `published`（`is_publish=1`）与 `failed`（`mall_publish_status=20`）。
  **「待发布」页签不在支持范围** —— 那一票一直是采集扩展在采的。
- 鉴权：**只在页面里**取、只在页面里用（同源 fetch），Node 侧只拿响应体。
  token 永远不进 Node 内存、不进日志、不落盘。两条路：捕获该页 SPA 自己发出的
  `Authorization` 头（主）；页面内读 `localStorage['access_token']` **原样**作该头（备）——
  `.com` 域带 `Bearer ` 前缀实测 401，原样 200。

前置：淘金专用窗口开着、且停在 `taojinchuhai.com` 页面（CDP 端口 9226）。
没开就跑页面上的「打开淘金出海窗口登录一次」。

#### 10.3 怎么跑

```bash
node scripts/import-taojin-collect.mjs                             # dry-run（默认，不写库）
node scripts/import-taojin-collect.mjs --yes-write                 # 真写
node scripts/import-taojin-collect.mjs --yes-write --reuse-cache   # 复用上次缓存，不联网
node scripts/import-taojin-collect.mjs --tabs=published --limit=300   # 冒烟
```

| 参数 | 含义 |
|---|---|
| `--tabs` | 页签，逗号分隔；只认 `published` / `failed`，未知值直接报错（不静默跳过） |
| `--limit` | `0`=全部；`>0` 为冒烟，会跳过闭合断言 |
| `--page-size` | 每页条数，默认 500（单页响应逼近 4MB 时调小） |
| `--reuse-cache` | 复用上次抓到的 jsonl/ids，完全不联网 |
| `--tolerate-drift` | 服务端 count 在抓取期间变大时放行（默认不放行） |

#### 10.4 安全语义（一条都不能丢）

- **默认 dry-run**：不给 `--yes-write` 就一个字节都不写。
- **反静默截断**：HTTP 非 2xx / `code!==0` / 分页总量不闭合 / 页尾异常 —— 一律 throw，绝不悄悄少搬。
  四条闭合断言分别对应：没拿到服务端 `count`（无从判断抓全没有）、页间出现重复 `product_id`
  （翻页期间数据挪动，快照不自洽）、唯一数 `< count`（典型静默截断）、
  唯一数 `> count`（抓取期间服务端新增，需 `--tolerate-drift` 显式放行）。
- **闭环算术**：`唯一 = 新增 + 跳过` 与 `收到 = 唯一 + 页内重复 + 无 product_id` 两条都必须成立，
  否则说明「抓到的」和「去重算的」对不上 —— 那是真 bug，不是可以忽略的警告。
- **write-manifest**：真写前逐条打印 `goods_id + 标题`，清单行数必须与去重结果一致。
- **写前/写后全表快照**：举证「既有行一个字节都没动」，再叠一层
  `scripts/lib/pre-migrate-snapshot.mjs` 的 12 列口径指纹校验。

#### 10.5 三处刻意留空（别"顺手补全"）

| 字段 | 值 | 理由 |
|---|---|---|
| `price` | `null` | 竞品这两个页签没有价格字段 → 不猜 |
| `mall_id` | `''` | 竞品 `mall_id` 是它自己的店铺 id，**不是** Temu mall id → 写进去会污染 Temu 口径 |
| `temuProductId` | `null` | 竞品 `malls[].publish_product_id` 经实证**不是** Temu 商品 ID（24145/24145 条全为 10~11 位，无一命中本库任何 15 位 Temu goodsId，也无 60x/61x 形状）→ 不把来源不明的外部 id 写进「Temu 商品 ID」列。原值保留在 `detail_json.taojinPublishProductId` |

迁移行的 `keyword='taojin-import'`，写后核证按它筛。`detail_json` 里**保留竞品原始行**
（`raw` 字段）—— 迁移的本质就是别丢原始数据，丢了等于白迁。

#### 10.6 180 天超期的盲区（重要）

- 竞品**已经清掉**的超期记录，重跑也拿不回来 —— 那是永久丢失，不是延迟。
- 所以迁移要**趁早、周期性跑**。每次跑完看 dry-run 报告的「相较上次缓存新增」，
  这个数长期为 0 就说明竞品那边已经没有新货可搬了。
- 反过来，本库永不清理，所以时间越长本库是竞品可见集合的**超集**。

#### 10.7 代码与验证

| 文件 | 作用 |
|---|---|
| `server/taojin-collect-import.mjs` | 纯逻辑（页签白名单 / 请求体 / 去重 / 闭环 / 行映射），import 无副作用 |
| `scripts/import-taojin-collect.mjs` | CLI，接真实 IO（CDP / 页面内 fetch / SQLite / 缓存） |
| `scripts/verify-taojin-collect-import.mjs` | 73 条断言，全离线（死端口 + 临时库），不碰真实库 |

已入 `scripts/verify-all.mjs` 的 `REQUIRED_MANIFEST`，随 `npm test` 一起跑。

#### 10.8 上一轮迁移的实况（2026-11-01）

| 页签 | 服务端 count | 落库 |
|---|---|---|
| `published` | 24,145 | ✅ 24,145 |
| `failed` | 11 | ✅ 11 |

写后核证：既有行逐字节未改动、`verifyPreservedRows` 指纹匹配、悬空发布状态 0、非法 state 0。
完整报告在 `.pi-tmp/taojin/cache/write-report.json`。

#### 10.9 URL 归一化：竞品 `product_url` 丢查询串（2026-11-22 修）

竞品插件的 `product_url` 是 `location.origin + location.pathname` —— 对
`https://www.temu.com/goods.html?goods_id=123` 这类**非 SEO 链接**会丢掉查询串里的 goodsId，
于是不同商品共用同一个 `https://www.temu.com/goods.html`。本库曾因此有 **130 行**URL 不可用
（且详情下发要靠 URL，那 130 行详情也采不了）。根因分析与候选键实测见
[`knowledge-base.md`](research/knowledge-base.md) §3.7 / §3.8。

修法两件，都只做加法、不猜：

- **导入侧**：`server/taojin-collect-import.mjs` 的 `normalizeProductUrl(url, goodsId)` ——
  pathname 以 `/goods.html` 结尾且查询串无 goods_id 时按 goods_id 补全；其余形态原样返回。
  `toItem.url` 与 `toDetail.originProductUrl` 都走它（`raw` 里仍逐字保留竞品原值）。
- **存量**：`node scripts/backfill-collect-url.mjs [--yes-write]` —— 默认 dry-run；真写只改
  `url` 列与 `detail_json.originProductUrl`，写前快照 + 写后逐行举证「未受影响行一个字节都没动」。

⚠ **幂等依赖**：已带 goods_id 的 URL 会被原样返回，所以「补过一次再跑迁移」不会二次改写 `url` 列。
反过来，**若存量还没补就跑迁移**，`import-taojin-collect.mjs` 的写后核证会因 `url` 列变化而中止 ——
那是它在正确地报警，不是 bug。

---

## 第六篇 · 开发笔记（踩坑与逆向过程）

> 原 `DEVELOPMENT-NOTES.md`。关键技术决策与踩过的坑。

> 记录关键技术决策和踩过的坑，供后续维护参考。

---

### 一、为什么不用第三方采集插件

原方案：淘金出海采集助手（Chrome 扩展）

**问题**：
1. 必须逐个点进商品详情页才能采集（列表页不注入按钮）
2. 数据上报到 `taojinchuhai.com`，需要会员
3. 会员到期即失效

**我们的方案**：直接读 Temu 商城页面的 `window.rawData.store.goodsList`，一次拿 40 条。

---

### 二、登录为什么不用密码

Temu 卖家后台是**双站换票**机制：

```
中国站 seller.kuajingmaihuo.com  （需账号密码登录）
  ↓ obtainCode → code
国际站 agentseller.temu.com
  ↓ loginByCode(code, targetUniqueId)
  → seller_temp cookie（24小时）
```

**只要有中国站登录态，就能反复换出国际站 cookie，全程不需要密码。**

中国站登录态存在 Chromium profile 的 cookie 里，从磁盘解密即可。

#### 坑 1：换票请求不能带国际站 cookie

第一次试的时候带了 `seller_temp`，返回：

```
{"success":false,"errorCode":3000000,"errorMsg":"Authorization login exception, please retry"}
```

**必须用干净的请求**（源码里的 `withNoLogin()`）。

#### 坑 2：obtainCode 需要 redirectUrl

不带参数报「参数不能为空」，实际需要：

```js
{ redirectUrl: 'https://agentseller.temu.com/main/authentication' }
```

#### 坑 3：Chrome 130+ cookie 明文前有 32 字节

解密后的明文前 32 字节是 `SHA256(host_key)`，必须剥离：

```js
if (plain.length > 32) plain = plain.subarray(32);
```

#### 坑 4：中国站 IPv6 会超时

```js
dns.setDefaultResultOrder('ipv4first');
```

---

### 三、反混淆方法

`app.asar` 里的 JS 是 obfuscator.io 混淆的（RC4 + 数组轮转）。

**解出来的关键结构**：

```js
function _0x5d84() { const _0x5e292a = [...]; _0x5d84 = function(){return _0x5e292a;}; return _0x5d84(); }
function _0xcff4(idx, key) { ... }              // 解码函数
(function(_0x...,_0x...){ ... }(_0x5d84, 0x...))  // 数组旋转 IIFE
```

**提取步骤**：

1. 抓 `function _0x5d84(` 到 `_0x5d84=function(){return _0x5e292a;};` 再补 `;return _0x5d84();}`
2. 抓 `function _0xcff4(` 到匹配的 `}`（字符串感知的括号匹配）
3. 抓 IIFE：从 `(function(_0x` 开始做括号平衡
4. 在 vm 沙箱里执行这三段
5. 批量替换 `_0xXXXX(0xNNN, 'key')` 调用为解码结果

**关键点**：
- 数组函数末尾必须有 `return _0x5d84();`
- 括号匹配必须跳过字符串内的括号
- 别名可能多层（`_0x2db86c` → `_0x486e72` → `_0x5e6d`）

完整实现见 `docs/research/app-extract/`（已生成 `.full.js`）。

---

### 四、发布为什么卡住

#### 校验器是单层递进的

每修一个就暴露下一个，共 11 层：

```
① Level 10 Category ID              → cat1Id..cat10Id + lastCatId
② Warehouse & Supply Chain Ext Attr → productWhExtAttrReq
③ Product Attribute                 → productPropertyReqs（不是 productPropertyList）
④ Background Color                  → textModuleDetails.backgroundColor
⑤ Font Color / Font Size            → 同上
⑥ Product SKU barcode               → productSkuWhExtAttrReq.productSkuBarCodeReqs
⑦ Commodity SKU WH Ext Attr         → 字段名必须是 productSkuWhExtAttrReq
⑧ Main Sales Specification List     → mainProductSkuSpecReqs
⑨ 商品名必须英文
⑩ 主销售属性不合法                   ← 卡在这
```

#### 根因：类目没有销售规格

```
catId 12253（门口地垫）
17 个属性，全部 isSale=false, isSku=false
→ 没有任何属性可以作销售规格
```

但接口强制要 `mainProductSkuSpecReqs` 非空。

**源商品自己也没有**：
```json
{
  "productSpecPropertyVOS": [],
  "mainParentSpecIds": [],
  "productSkcSpecList": [{ "parentSpecId": 0, "specId": 0, "specName": "" }],
  "sizeTemplateId": null
}
```

尺码只在 SKU 层（`productSkuSpecList`，parentSpecId=3001）。

**扫了 250 个商品，全部如此。**

#### 官方软件为什么能发

它需要一个 `templateProductId` 指向**有非空 `productSkcSpecList` 的模板商品**。你的店铺里没有。

---

### 五、采集为什么不能翻页

#### 试过的方法

| 方法 | 结果 |
|---|---|
| `window.scrollTo(0, document.body.scrollHeight)` | 无请求触发 |
| 分段滚动（每次 500px） | 无请求触发 |
| 点击「查看更多」 | 有请求，但 `goodsList` 不追加 |
| 直接 POST `/api/poppy/v1/search` | `{"intercepted": true}` |

#### 根因

- 频道页**固定 40-60 条**，页面底部没有「加载更多」按钮
- `store.hasMore: true` 是遗留字段，不反映实际情况
- 搜索 API 需要签名（`anti-content` 类似机制）

#### 结论

每个频道 40-60 条，3 个频道合计约 140 条唯一商品。**这是上限。**

---

### 六、限流的真实情况

#### 触发条件

短时间内（几分钟）连续导航 5-7 个搜索页。

#### 表现

```js
{
  pageSn: 10009,        // 异常值（正常是 10125 之类）
  goodsList: [],
  isRobot: false,       // 注意：不是机器人判定
  banned: false
}
```

**首页正常，只有搜索页失效。** 是搜索接口级别的限流。

#### 恢复

等待 1-2 小时。无法绕过。

#### 保护机制

`server/throttle.mjs`：

```js
minIntervalMs: 3 分钟
perHour: 6
perDay: 30
banCooldownMs: 30 分钟
```

---

### 七、销量字段的坑

Temu 返回的 `salesNum` 格式多样：

```
"184"     → 184
"30K+"    → 30000
"100K+"   → 100000
"1M+"     → 1000000
```

直接 `parseInt` 会得到 `30`、`100`，**差 1000 倍**。

`server/num.mjs` 的 `parseSales()` 处理这个。

#### 价格单位

`priceInfo.price` 是整数，单位是**分**。

```
11344 → $113.44
```

---

### 八、状态与恢复

#### 检查系统状态

```bash
# 后端
curl http://127.0.0.1:8787/api/collect/stats

# 卖家后台登录态
npm run cli login
```

#### 常见故障

| 现象 | 原因 | 解决 |
|---|---|---|
| `Invalid Login State` | 国际站 cookie 过期 | 重启 API 服务（会自动换票） |
| `登录过期，请重新登录` | 中国站 cookie 过期 | 浏览器重新登录 `seller.kuajingmaihuo.com` |
| `pageSn: 10009` | 搜索限流 | 等 1-2 小时 |
| `采集受限：距离上次...` | 本地限流保护 | 等待或 `POST /api/collect/throttle/clear` |
| 前端页面空白 | 组件渲染错误 | 检查浏览器控制台，通常是 antd 组件属性问题 |

#### 重启服务

```bash
# 后端
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'api-server' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
node server/api-server.mjs

# 前端
npx vite --port 5199
```

---

### 九、待突破清单

| # | 问题 | 建议方案 |
|---|---|---|
| 1 | 商品发布卡主销售属性 | 页面自动化（CDP 点按钮） |
| 2 | 库存字段名未知 | 抓真实请求 |
| 3 | 翻页需签名 | 放弃，接受 140 条上限 |
| 4 | 中国站登录态 7 天过期 | 需要手动重新登录（无解） |

#### 抓真实请求的具体做法

```bash
# 1. 关闭 Temu 客户端
# 2. 用同一 profile 启动可调试 Chromium
chrome.exe \
  --user-data-dir="C:\Users\<user>\.temu-manage-client\userData\634418231468795" \
  --remote-debugging-port=9222

# 3. 页面上手工操作（发布/改库存）
# 4. 抓 Network 里对应请求的 payload
```

---

## 第七篇 · 竞品功能拆解与复刻对照（淘金出海）

> 原 `FEATURES-COMPETITOR.md`。竞品有哪些功能、背后是什么接口、我们复刻到哪一步。


> 本文回答「竞品有哪些功能、背后是什么接口、我们复刻到哪一步」。
> 对标对象是**一套产品的两种形态**（同一家）：
> - **web 版任务中心**：`taojinchuhai.com/temu/mall/center`（15 个任务 tab）
> - **桌面版客户端**：`Temu管理工具.exe` v2.4.32（Electron）
>
> 桌面版已被本项目反混淆，源码提取物在 `docs/research/app-extract/`（**这是抄接口的宝库**）。
> 相关文档：我方功能手册 → 第一篇 · 功能手册；接口逆向清单 → [`research/temu-seller-api.md`](research/temu-seller-api.md)。

---

### 1. 一句话结论

竞品那 15 个 tab **不是 15 个新接口**，而是「同一批 Temu 卖家接口 + 任务队列 + 批量调度」的组合。
其中：

- **接口已定位**（能直接照抄反混淆源码）：9 个任务
- **接口已全部解码**（结论矩阵见 `docs/contracts/obfuscated-modules.md`：6 组模块 100% 解出、无不可达）：4 个模块
- **依赖竞品自家 AI 服务，无法照抄**：1 个（套图/AI 出图）
- **我方已实现**：1 个（下架无动销商品）

而「任务队列 + 批量调度」这一层，**我方已经自建完成**（`server/task-runner.mjs` 通用任务引擎，含演练/限速/限流退避/停止/续跑/失败清单），竞品的这一层反而不是必需的。

---

### 2. 竞品 15 个 tab × 复刻对照

| # | 竞品 tab | 竞品在做什么 | 背后接口 | 我方状态 | 复刻路径 | 风险 |
|---|---|---|---|---|---|---|
| 1 | 店铺信息 | 展示店铺名/ID/绑定账号/账号状态/代理IP | 无（本地+userInfo） | ✅ **已有**（页面顶部显示店铺） | — | — |
| 2 | **下架无动销商品** | 批量下架长期零动销商品 | `/visage-agent-seller/product/skc/batch/change/sale/status` | ✅ **已实现并实战**（列表筛「销量=0」+ 批量下架，已下架 47 个） | — | 中（不可逆） |
| 3 | 修改期望到货 | 批量改 SKC 的期望收货区域 | `/mms/turbo/supplier/pick/out/config/editExpectReceiveArea` | ✅ **已接入**（`editExpectDelivery`） | **直接抄**（最简单的一个） | **低** |
| 4 | 批量取消报活动 | 批量退出已报名活动 | `/api/kiana/gamblers/marketing/enroll/cancel` | ✅ **已接入**（`activityLogout`） | 直接抄 | 低 |
| 5 | 商品确认任务 | 批量确认商品信息（上架前确认） | `POST /bg-brando-mms/goods/batchSupplierConfirm` | ✅ **已接入**（`productConfirm`） | 抄模块 + 写 runItem | 中 |
| 6 | 合规任务 | 批量修改合规属性 | `/ms/bg-flux-ms/compliance_property/{page_query,query_detail,edit_compliance}` | ✅ **已接入**（`compliance`，走竞品真实的「无输入→透传模板」分支） | 直接抄 | 中（影响上架） |
| 7 | 批量清关属性 | 批量填清关属性 | `/visage-agent-seller/product/property/edit` + `.../prop/adjust/task/reject` | ✅ **已接入**（`propertyConfirm`，`buildConfirmParams` 已完整复刻） | 抄 compliance + 核对字段 | 中 |
| 8 | 批量报活动 | 批量报名营销活动 | `/api/kiana/gamblers/marketing/enroll/{list,submit,scroll/match,semi/submit,semi/scroll/match}` | ✅ **已接入**（`activityEnroll`，normal/semi 双模式） | 直接抄 | **高（价格/库存承诺）** |
| 9 | 批量推广 | 创建/修改广告计划、快速起量、出价建议 | `/api/v1/coconut/ad/{create_ads/create,modify_ads,modify_ad_group,ads_detail,query_mall_goods_list,fast_start/fast_start_modify,pred/getBid}` | ❌ **未接入**：`ads.temu.com` 独立授权 cookie（客户端只消费不获取，全库确认）。**2026-10-30 已从任务中心下线**（占位 tab 点进去只报「尚未接入」，属无效功能面） | 直接抄 | **高（花钱）** |
| 10 | 商品发布任务 | 批量发布新商品 | `/visage-agent-seller/product/draft/add` → `draft/save` → `product/add` | ✅ **已接入**：**克隆发布**（2026-10-30，`server/publish-clone-task.mjs`，id=`publish`，真执行令牌 `PUBLISH_CLONE`，上限 10/次）。以源商品 SPU 详情为模板重建发布体并提交，可建草稿/可真发布；**Excel 新建路径**仍未实现 | 源商品详情自带类目链与已托管图片，**无需**类目规格接口与图片上传链路 → 见 §5 与 [`stuck-items.md#S-2`](contracts/stuck-items.md) 的「S-2 实测更新」 | 高（`product/add` 为不可逆真写，且契约记载失败是常态） |
| 11 | 关闭Jit | 批量关闭 JIT（备货模式） | `/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit` + `.../priceAdjust/gmpProductBatchAdjustPrice`（顺带改价） | ✅ **已接入**（`closeJit`，含「顺带改价」`calcPrice` 两种算法） | 本地解码 harness | 高（改变履约方式） |
| 12 | 开通JIT任务 | 批量开通 JIT | `/visage-agent-seller/product/skc/batchOpenJit` + `/darwin-mms/.../updateMmsProductSalesStock`（顺带改库存） | ✅ **已接入**（`openJit`，含「修改库存数量」） | 本地解码 harness | 高 |
| 13 | 核价任务 | 批量核价/申报供货价 | `/api/kiana/mms/magneto/price/bargain-no-bom`（+semi batch） | ✅ **已接入**（`nuclearPrice`，接受/降价两种，单位区分已处理） | 本地解码 harness | 中（影响报价） |
| 14 | 拒绝调价任务 | 批量拒绝平台调价 | `/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust`（body `{adjustList:[{adjustId,result:2,reason}]}`） | ✅ **已接入**（`productPriceAdjust`） | 本地解码 harness | **高（价格/可能处罚）** |
| 15 | 套图任务 | 批量生成商品套图（AI 出图 + 抠图 + 裁切） | 素材：`/phoenix-mms/material/*`、`/temu-avi/image-crop`；**AI 出图是竞品自家服务** | ❌ **未接入**：AI 出图需选型（竞品打自家服务端，无法照抄）。**2026-10-30 已从任务中心下线** | 素材部分可抄；AI 部分需自找模型（或用已有的 AI 生图能力） | 中 |

| + | 订单合规（非 tab，见 §3 模块清单） | 批量处理商品合规 + 实拍图 + 资质待办 | `/api/flash/real_picture/{list,upload_new}` + `compliance_property/*` + `product_cert/query/{list,detail}` + `cert/product/upload` | ✅ **已接入**（`orderCompliance`；**资质：已支持** —— 按模板商品 `certDetail` 的 `inspect_report_files` 复用提交，仅 `upload_status===6` 的项，不需本地文件） | — | 中（影响上架） |

---

### 3. 竞品的内部模块清单（抄接口的入口）

反混淆产物里与任务直接相关的模块：

**任务服务（27 个）** —— `public__electron__service__temu__task__*.js`
```
activityEnroll  activityLogout  adsCreate  adsFastStart  adsUpdate
aiDraw  aiDrawText  aiGenerateTaotuTitle  aiInfringementDetection
appealProductRemoved  closeJit  collectProductInfringementDetection
collectProductPublish  compliance  editExpectDelivery  nuclearPrice
openJit  orderCompliance  orderCutout  productConfirm  productPriceAdjust
propertyConfirm  propertyTodo  publish  removedNoSales  suitProperty  taotu
```
> `removedNoSales`（下架无动销）与 `appealProductRemoved`（违规下架申诉）就是本项目已读过的两个 —— 后者揭示了「下架接口 + 逐 SKC 结果校验」的完整写法，也是我方批量下架的实现依据。

**API 模块（21 个）** —— `public__electron__api__temu__*.js`
```
account  accountChinaSite  activity  ads  appeal  flowAnalysis  index
lib__account  material  product  productCompliance  productLivePhoto
productNuclearPrice  productPriceAdjust  productQualification
propertyTodo  request  sale  suitProperty  error__accountExpireError
error__temRequestFrequentError
```

**已提取到路径、可直接抄的接口**（按模块）：

| 模块 | 接口 |
|---|---|
| product | `product/{add,draft/add,draft/save,query,skc/pageQuery}`、`anniston-agent-seller/{category/template/query,sizespec/query,sizespec/createSizeSpec,sku/spec/byName/queryOrAdd}`、`darwin-mms/.../updateMmsProductSalesStock` |
| productCompliance | `ms/bg-flux-ms/compliance_property/{page_query,query_detail,edit_compliance}` |
| activity | `api/kiana/gamblers/marketing/enroll/{list,submit,cancel,scroll/match,semi/submit,semi/scroll/match}` |
| ads | `api/v1/coconut/ad/*`（7 个） |
| sale | `mms/turbo/supplier/pick/out/config/{editExpectReceiveArea,pageQuerySkcPickOutConfig}`、`mms/venom/api/supplier/sales/management/listOverall` |
| material | `phoenix-mms/material/{create,edit,pageQuery}`、`temu-avi/image-crop`、`visage-agent-seller/product/image/querySuggestSkcColorImage` |
| productQualification | `mms/arbok/product_cert/query/{list,detail}`、`bg-lich-mms/cert/product/upload`；方法名：`page / pageInfo / certDetail / updateByTemplate / doUpdateByTemplate`（**支持按模板批量更新资质**） |

---

### 4. （已过期 / superseded，见 `docs/contracts/obfuscated-modules.md`）被解码模块的挖法 —— 历史记录

> **已过期 / superseded**：本节原结论「路径被混淆的模块提取不出接口、需要本地解码」**已被推翻** ——
> REA 反混淆解码报告 `docs/contracts/obfuscated-modules.md#0` 给出的是结论矩阵：**6 组模块全部已解出（无不可达）**，
> 6 组目标的 path 字面量 100% 由 string-array + RC4 解码器生成且 `(index, key)` 在源码内静态可解析；
> 同时定性 **3 处折叠缺陷（D1/D2/D3）**：D1 = `productNuclearPrice.batchJit` 的 `withGlobalBaseUrl` 在**解码产物**里被折叠成错误串；
> D2/D3 = `suitProperty` 的 `newBatchEdit` / `editMaintained` 链式方法名同样被折叠（运行时真值是 `then`）——
> 只影响文档转录，不影响任何 URL / method / body。
> 本节只保留「当初怎么判断、后来怎么推翻、挖法怎么用」的历史价值，**不再是现行结论**；现行权威 = `docs/contracts/obfuscated-modules.md`。

这 6 组模块文件都在，但内部方法名/路径被混淆成间接调用，直接 grep 抓不到：

| 模块 | 已知线索 |
|---|---|
| `productNuclearPrice`（核价） | 文件存在，无明文路径 |
| `productPriceAdjust`（调价） | 文件存在，无明文路径 |
| `propertyTodo`（属性待办） | 文件存在，无明文路径 |
| `suitProperty`（套装属性） | 文件存在，无明文路径 |
| `productLivePhoto`（实拍图） | 文件存在，无明文路径 |
| `task__openJit` / `task__closeJit` | 服务文件存在，路径在其中（间接调用） |

**解码配方（本项目已实战成功过一次 —— appeal 那套接口就是这么解出来的）**：

1. 把被截断的文件补上函/wrapper（提取物头尾常被切掉：头部 `xxxApi;`、尾部 `module[...]=Temu`）
2. 在 Node `vm` 沙箱里执行：`require` 用桩函数、`console` 桩掉
3. 拿到内部解码器（形如 `_0xXXXX(idx,'key')`）后：
   - 要么**批量解码所有 `_0x..(0x..,'..')` 调用**（正则扫描源码里的调用点）
   - 要么**桩掉 `api` 对象**（实现 `getRequest()/withGlobalBaseUrl()/executeValidResponse()` 链），直接调用类方法，把传进来的 `path + body` 捕获出来（这招最稳，能直接拿到 payload 形状）
4. 不需要登录、不联网、零风控风险

> 备选：在卖家后台手工操作一次并抓包（Network → Copy as fetch），拿到真实请求再核对。适合解码结果与真实请求有出入时交叉验证。


#### 4.1 已解出接口的模块（原「未实现」清单，已逐行标注现状）

| 竞品模块 | 已解出的接口 | 为什么没做 |
|---|---|---|
| `suitProperty`（套装属性/清关属性） | 读 `POST /themis/seller/suit_property/new_query_list`（body `{maintainStatus:1,page,pageSize,...}`）→ `suit_detail`；写 `POST /themis/seller/suit_property/new_batch_edit`，body `{chaosIdList, properties, productSkuEditList:[], editSuitPropertiesList:[]}`（返回 `{successNum,failNum}`，failNum>0 需报错）；另有 `packing_list_detail/edit`、`polling_todo_info`、`edit_maintained` | ✅ **已实现（工作区）** —— `server/suit-property-task.mjs`：模板 SPU/SKU 三重匹配（catId + 商品 SKU 规格名集合 + 单 SKU 规格名集合）→ `packing_list_detail` / `packing_list_edit` → `polling_todo_info` → `suit_detail` / `new_batch_edit`。`properties` / `customsSkuItemList` / `accessoryDetailDTOList` 原属服务端下发的 L2 payload：工作区默认改走平台只读查询（`skc/pageQuery` + `suit_detail`），也可由调用方用 `options.template*` 显式传入；**本工具不生成、不猜测任何属性值** |
| `qualification`（资质） | 读 `POST /mms/arbok/product_cert/query/list`（body `{product_ids:[id]}`）→ `query/detail`；写 `POST /bg-lich-mms/cert/product/upload`（需 `original_file_url` / `inspect_report_files` / `auth_code`） | ✅ **已实现（工作区）** —— `server/product-qualification-task.mjs`（`page` / `pageInfo` / `certDetail` / `updateByTemplate`，只处理 `upload_status===6` 的模板项）。**不需要本地文件**：fileUrl 取自模板商品 `certDetail` 的 `product_cert_info.inspect_report_files[].original_file_url`；原先把「缺本地文件」当成阻塞是**误判** |
| `adsCreate` / `adsFastStart` / `adsUpdate`（广告） | 7 个 `/api/v1/coconut/*` 接口已解出（create_ads/create、modify_ads、modify_ad_group、ads_detail、query_mall_goods_list、fast_start/fast_start_modify、pred/getBid） | 走 `https://ads.temu.com`（与卖家后台不同域），必须带专用 `adsCookie`；全库检索确认客户端**只消费不获取**该 cookie → 需独立授权 |
| `taotu` / `aiDraw` / `aiDrawText` / `aiGenerateTaotuTitle` / `aiInfringementDetection` | 素材侧可抄（`/phoenix-mms/material/*`、`/temu-avi/image-crop`）；`aiDraw*` 与 `aiInfringementDetection` 打的是**竞品自家服务端** | `aiInfringementDetection`（侵权检测）**✅ 已实现（工作区）** —— `server/infringement-detect-task.mjs` + `server/ai-judge.mjs`（AI 提供方替换为 `doubao-web` / `ark` / `fixture`，通道不可用即显式报错、绝不伪造判定分）；`taotu` / `aiDraw*` 仍属 §4.3 卡死族（AI 出图需自建/选型） |
| `orderCutout`（订单抠图） | 未细挖（图像处理流程） | 同上，需图像服务 |
| `collectProductPublish`（采集箱发布） | 依赖商品发布链路 | 商品发布本身卡平台类目规格 |
| `collectProductInfringementDetection`（采集商品侵权检测） | 输入＝采集商品 JSON（元素 `{id, product_name, urls}`），逐商品对图片 URL 判侵权；**不落盘、不碰 Temu** | ✅ **已实现（工作区）** —— 同 `server/infringement-detect-task.mjs` + `server/ai-judge.mjs`（`classifyCollectIndex` 独立分档，**不与 §2.8 的 `classifyDirIndex` 归一化**）；原先作为替代形态的 `collectbox-guard` skill 仍可用，但任务中心已有对应 tab |

**`productConfirm` 与契约 §2.14 的只读校对结论**（本次只做只读校对 + 文档登记：**未排实现队列、未改其代码** —— `sha1sum server/product-confirm-task.mjs` 前后一致）：

- **端点一致**：`nuclearPrice().page` → `/api/kiana/mms/robin/searchForChainSupplier`（固定筛「待商品确认」，`supplierTodoTypeList:[6]`）；`nuclearPrice().batchConfirm` → `POST /bg-brando-mms/goods/batchSupplierConfirm`（body `{supplierConfirmReqList:[{goodsId}]}`）。工作区 `server/product-confirm-task.mjs` 的 path 与请求体形状与契约 §2.14 一致。
- **差异登记 1（分页上限）—— 实测「无差异」**：契约 §2.14 的停止条件是 `page>50` → return（硬上限 50 页）；工作区 `MAX_PAGES = 50`（循环 `pageNum <= MAX_PAGES`），**与契约一致**。原先预期「有差异」，核对后确认为**无差异**，如实回写。
- **差异登记 2（`pageSize` 不同）**：契约调用点是 `pageSize:50`，工作区 `PAGE_SIZE = 100`（同样 `pageNum <= 50` 上限；断页条件是 `rows.length < PAGE_SIZE`）。**这是真实差异**（同样页数下取到的待办更多），使任务只能靠「已成功的绝不重复执行」与上限护栏控风险，不改代码。
- **差异登记 3（统计口径）—— 一致**：契约 §5-C6 已确认 `productConfirm` 的 `reportData={}` 声明后**无自增**；工作区**同样不写** `reportData`（`grep -c 'reportData' server/product-confirm-task.mjs` = `0`），口径一致；**不得为「补齐统计」而自增**。
- **与 §4.2 卡死结论的关系**：契约把 `productConfirm` 归入 §4.2「商品发布卡死族」，理由是它在竞品里只是「待确认队列的一条腿」，离开服务端下发的待办列表即无对象，不能独立闭环发布。工作区实现的是**只读拉取待办 + `batchSupplierConfirm` 确认**这条腿（不含发布链路，`publish` / `collectProductPublish` 仍未实现），因此**不影响 §4.2 的卡死结论**。

---

### 5. 已知的硬坑（复刻前必须知道）

| 坑 | 事实 | 影响 |
|---|---|---|
| 商品发布卡「主销售属性」 | `product/add` 强制要 `mainProductSkuSpecReqs` 非空；但项目扫了 250 个商品，**类目 17 个属性全部 `isSale=false/isSku=false`**，源商品自己 `productSkcSpecList` 也是空 | 官方软件靠 `templateProductId`（一个"有规格的模板商品"）绕开；店铺里没有 → 发布任务短期不可做 |
| 报活动/推广/调价是**花钱或影响价格**的写操作 | 报名会被平台锁定价格/库存承诺；广告要消耗预算；调价直接影响利润 | 必须演练 + 二次确认 + 单次上限（我方引擎已提供） |
| 关闭/开通 JIT 改变履约方式 | 影响备货与发货时效 | 高风险，需逐个确认 |
| 下架接近不可逆 | 后台原文：再次上架成功率随时间下降，即便立即尝试部分地区不足 70% | 已下线的商品想回来可能回不来 |
| 接口限流 | 批量写接口连打会返回 `40002 Network Timeout`（实测 400ms/个时 48 个里失败 12 个） | 必须 1.5s/个 + 15s/批 + 自适应退避（我方引擎已实现） |
| 套图依赖竞品自有 AI 服务 | `aiDraw / aiDrawText` 打的是竞品服务端 | 只能换成自己的模型（本项目已有 AI 生图配置） |
| 侵权检测的 AI 判定通道是**替换过的** | 契约 §2.8/§2.9 的判定文本来自竞品自家服务端（`temu/task_ai/generate_text`，客户端无模型无算力）；本工具走 `server/ai-judge.mjs` 的本地通道（provider: `doubao-web` / `ark` / `fixture`） | **只替换提供方、不声称等价**：prompt 形状 / 返回 `infringement_index` / 两套分档边界 / 统计字段 / 队列语义均与契约一致；通道不可用**显式报错**，绝不伪造判定分（`fixture` 的分数在任务日志里标明来源） |

---

### 6. 复刻建议顺序（按「接口已知度 × 风险 × 价值」排）

| 优先级 | 任务 | 理由 | 预计成本 |
|---|---|---|---|
| **P0** | 修改期望到货 | 接口已知、风险最低，用来**验证骨架好不好用** | runItem ~40 行 + tab |
| **P0** | 批量取消报活动 | 接口已知、纯取消、风险低 | ~50 行 |
| **P1** | 合规任务 / 批量清关属性 | 接口已知、影响上架，价值高 | ~120 行（要处理属性字段映射） |
| **P1** | 批量报活动 | 接口已知，价值高但要演练 | ~150 行 |
| **P1** | 批量推广 | 接口已知，但要花钱 | ~200 行（广告结构较复杂） |
| **P2** | 关闭Jit / 开通JIT | 需解码 + 高风险 | 解码 ~30 分钟 + ~80 行 |
| **P2** | 核价 / 拒绝调价 | 需解码，影响价格 | 解码 + ~120 行 |
| **P3** | 商品发布 | 先要解决「模板商品」来源 | 阻塞 |
| **P3** | 套图任务 | 依赖 AI 服务，需自建 | 需选型 |

**每个任务的固定配方**（回归到 §8 of 第一篇 · 功能手册）：

```
① 抄接口（本地反混淆源码 / 解码 harness）
② 写 registerTask({ id, label, fields, confirmToken, maxReal, runItem })
③ 前端 tab 接表单 → startTask(id, {...})
```

引擎负责其余一切（演练隔离、限速、限流退避、重试、停止、续跑、日志、失败清单、计数）。
**唯一需要自律的点：`dryRun` 为真时绝不发写请求。**

---

### 7. 开源项目调研（2026-10-26）

> 结论：**没有找到与本项目同形态（自建服务 + 逆向卖家后台接口 + 批量任务中心）的成熟开源项目**，
> 但有两个方向明确的项目，各自代表一条可借鉴的路线。已克隆到工作区外（未拷入本项目，避免 License 风险）。

#### 7.1 路线 A：走 Temu 官方合作伙伴 OpenAPI —— `8YFish/temu-omni`

- 形态：Python（FastAPI + SQLAlchemy + Alembic）+ React/TS + 独立 `proxy-server` + nginx + docker 多环境（约 283 文件）
- 认证：**OAuth 合作伙伴授权**，每店铺一套 `app_key` / `app_secret` / `access_token`（CN 区另有 `cn_*`）
- 网关与调用形态：单端点 `POST https://openapi-b-us.temu.com/openapi/router`
  （另有 `openapi-b-eu` / `openapi-b-global`；CN 区 `https://openapi.kuajingmaihuo.com/openapi/router`），
  报文用 `type` 区分子接口
- 签名算法（其 `backend/app/temu/client.py`）：  `sign = MD5(app_secret + 排序后的参数串 + app_secret).upper()`
- **它抓存了一份官方文档** `temu-partner-documentation.md`（含 80 个 `bg.*` 接口 type）
- 申请入口：`https://partner-us.temu.com/app/app-mgmt/detail/edit`（合作伙伴平台 → 应用管理）

**官方 type 覆盖（摘录，正好补我们逆向拿不到的部分）**：

| 官方 type 家族 | 能力 | 对应我们 15 个 tab |
|---|---|---|
| `bg.local.goods.priceorder.{query,negotiate,accept,change.sku.price}` | **价格查询 / 协商 / 接受 / 改 SKU 价** | 核价任务、拒绝调价任务（**已接入**：两条路径我们分别走了 `nuclearPrice().submitPrice` 与 `priceAdjust().batchRejectPrice`） |
| `bg.aftersales.parentaftersales.list.get`、`bg.aftersales.aftersales.list.get`、`bg.aftersales.parentreturnorder.get` | **售后 / 退货退款** | 我们目前**拿不到**的售后数据 |
| `bg.local.goods.compliance.{edit,property.check,rules.get,info.fill.list.query}` | **合规 / 清关属性** | 合规任务、批量清关属性 |
| `bg.local.goods.{add,partial.update,detail.query,list.query,image.upload,category.*}` | 商品发布/编辑/图片/类目 | 商品发布任务 |
| `bg.goods.list.get`、`bg.glo.goods.list.get`、`bg.goods.compliancelabel.get` | 商品列表 / 合规标签 | 商品管理 |
| `bg.freight.template.list.query`、`bg.goods.replenishment.*` | 运费模板 / 补货 | — |

> **意义**：我们 15 个 tab 里最难的三块（调价协商、售后数据、报活动/合规）在官方接口里**都有**，
> 走官方路线可以**不用逆向**。代价是需要申请合作伙伴账号并为每个店铺做授权 —— 这是商业决策，不是技术决策。

#### 7.2 路线 B：浏览器/页面自动化 —— `SEVENTEEN-TAN/TEMU-Tools`

- 形态：Electron 27 桌面应用（约 46 文件），模块化插槽系统（`modules/`）+ IPC
- 已有模块：**在售商品**（含 Excel 导出）、**批量取消活动**（按活动名分组、`enrollId` 选择、结果导出 CSV）、看板
- 机制：**复用浏览器登录态 + 驱动卖家后台页面**（不硬编码接口路径），因此不受签名/接口变动影响
- 可借鉴：批量取消活动的**分组交互**（按活动名分组 → 勾选 → 提交）；我们的接口版更稳（`enroll/cancel` 已知）

#### 7.3 与本项目的路线对比

| | 本项目（现状） | temu-omni | TEMU-Tools |
|---|---|---|---|
| 认证 | 读本机 Temu 客户端 cookie 换票 | OAuth（app_key/secret + token） | 浏览器登录态 |
| 接口 | 卖家后台内部接口（逆向） | 官方 OpenAPI（`/openapi/router` + type） | 后台页面自动化 |
| 文档 | 无（本项目 `docs/research/` 自建） | 官方文档（仓库内附副本） | 无 |
| 优势 | 零申请成本、功能覆盖后台最全 | 官方支持、有售后/调价/合规、有 webhook | 不碰接口、界面不变就能用 |
| 劣势 | 风控限流、接口随时变 | 需申请审核 + 逐店授权 | 慢、页面一变就坏、只能做页面能做的 |

**对本项目的建议**：短期继续走现状（零成本、已验证）；
若要把「售后数据 / 调价协商 / 合规批量」做深，**评估申请合作伙伴 OpenAPI**，
用它替换这几个任务的底层实现（我们的任务引擎可以并行支持两条通道 —— 只换 `runItem`）。

### 8. 我方能直接复用的既有能力（不必重写）

| 能力 | 位置 |
|---|---|
| 任务引擎（进度/演练/限速/退避/停/续跑/失败清单） | `server/task-runner.mjs` |
| 任务中心页 + 共用进度组件 | `src/views/temu/tasks.vue`、`src/components/TaskProgress.vue` |
| 接口客户端与会话（双站换票、三级回退、30s 超时） | `server/temu-client.mjs`、`server/session-manager.mjs` |
| 本地商品库（SPU/SKC/SKU/goodsId/申报价/销量/四档状态/类目） | `server/product-db.mjs` |
| 批量筛选（类目 × 价格带 × 销量 × 状态） | `GET /api/products` + 分布看板 |
| 回归测试（桩客户端，27 断言） | `scripts/verify-offline-task.mjs` |
| 反混淆提取物与解码 harness 经验 | `docs/research/app-extract/`、第六篇 · 开发笔记 §三 |

---

## 第八篇 · 第三方工具调研

> 原 `THIRD-PARTY-TOOLS.md`。市面上"直接可用"的 Temu 管理工具。

> 调研日期：2026-10-26｜方法：网络检索（中文商业工具 / 开源可部署 / 官方自带能力 / 英文生态四路）
> ⚠️ **局限声明**：下列工具**均未安装实测**，信息来自①厂商官网与插件商店页面（属营销材料）②行业盘点文章③一篇开发者实测记录。
> 判断"到底好不好用"需要装上真跑一遍。相关：开源项目调研见 第七篇 · 竞品功能拆解与复刻对照 §7。

---

### 1. 一句话结论

**能直接用的工具确实有且很成熟（插件档 + ERP 档），但没有任何一个能替掉本项目** ——
因为项目的核心动作是「**按自定义口径（申报价 × 销量 × 四档状态 × 图片人工判断）筛出候选 → 批量下架**」，
第三方工具给的是**通用批量功能**和**大盘/榜单数据**，不是"你自己的口径 + 演练 + 审计 + 可续跑"。

正确姿势是**分工**，不是替换（见 §6）。

---

### 2. 插件档：装上即用，功能与本项目重合度最高

| 工具 | 覆盖能力 | 与本项目重合 | 限制 / 证据强度 |
|---|---|---|---|
| **凌风TEMU工具箱**（来源：kuajingabc.com，插件商店 4.9 分 / 190 评分） | **智能核价**（预设核价策略 → 定时自动核价任务）、**批量活动申报**（批量筛选 + 批量设活动价/库存 + 一键报名）、采集上架、批量上架、**店铺搬家**（一个店铺商品原封不动搬到另一个店铺）、抢仓、库存洞察、利润计算、大数据选品 | 竞品 15 个 tab 里的**核价任务**与**批量报活动** | 宣称永久免费；证据=厂商页面 + 盘点文章（**未实测**） |
| **商家助手(Temu版)**（来源：kuajing-help.com） | 店铺运营 + 财务大盘：今日/7日/30日**销量与销额、毛利**、库存数量与资金、待结算/结算中资金 | 补「利润」维度（面板的数据源我们没做） | 证据=厂商页面 |
| **TemuHunt**（来源：temuhunt.com） | 永久免费的**选品数据分析**：热销/新品/降价/断货榜单、**以图搜货源**、竞品分析、商品标签生成 | 补「前台选品」维度 | 证据=厂商页面 + 盘点文章 |

> 与你需求的直接关系：**批量下架**这类"写完不可逆"的动作，插件档普遍**不做**（做的是核价、活动、搬家、选品）；这恰好是本项目的主场。

---

### 3. ERP 档：补"订单 / 备货 / JIT / 物流 / 打单"（本项目不做这块）

| 工具 | 免费版直接可用性 | 关键信息 | 证据强度 |
|---|---|---|---|
| **妙手ERP** | 免费版授权 2 个店铺 | 文章称其为 **Temu 官方认证服务商**（认证编号 TEMU-ERP-2023-089，2023-07 完成 API 对接）；覆盖全托管 / 半托管 / **JIT(Y2)** | 认证信息来自第三方文章，**未向官方核验** |
| **店小秘 ERP** | 免费版 **1 店铺 + 每月 100 单** | 有开发者实测：超 100 单/月即提示上限，付费约 199 元/月管 3 店；对接 70+ 平台 | **开发者实测**（可信度较高） |
| **BigSeller** | 免费 | 半托管批量上品、**批量改价 / 库存 / 标题**、跨平台搬家 | 厂商页面 |
| **客优云 / 4Seller** | 免费 ERP | 采集、批量上架、订单、进销存 | 厂商页面 |

---

### 4. 开源可部署档

见 第七篇 · 竞品功能拆解与复刻对照 §7：`8YFish/temu-omni`（走**官方合作伙伴 OpenAPI**，含官方文档副本与 80 个 `bg.*` 接口 type）与 `SEVENTEEN-TAN/TEMU-Tools`（Electron **页面自动化**，含批量取消活动模块）。**没有与本项目同形态（自建服务 + 逆向卖家后台接口 + 批量任务中心）的成熟开源项目。**

---

### 5. 三个必须知道的坑

1. **第三方销量数据准确度约 75%~85%，算账需人工复核**（盘点文章原文）——
   本项目的数据来自**卖家后台官方接口**（平台自身数据），这是本项目的优势项，不是劣势。
2. **非官方接口有封号风险**（盘点文章原文："这条没有妥协空间"）—— 走**官方认证的 SaaS**（如妙手）或**官方 OpenAPI** 更安全。
3. **"免费"都有硬限制**（店铺数 / 订单量 / 功能阉割），先看限制再看价格。

---

### 6. 推荐组合（分工，不是二选一）

| 需求 | 交给谁 | 理由 |
|---|---|---|
| 订单 / 备货 / **JIT** / 物流 / 打单 | **ERP**（妙手免费版 / 店小秘免费版） | 本项目没做，ERP 是专业的 |
| 毛利 / 资金 / 前台选品 / 抢仓 / 搬店 | **凌风工具箱** / **商家助手** / **TemuHunt** 补 | 本项目没做 |
| **商品评审 + 自定义口径批量下架** | **本项目** | 只有本项目有：多条件筛选（类目×价格带×销量×四档状态）+ 演练 + 限速/限流退避 + 失败清单 + 续跑 + 审计日志 |
| 售后数据 / 调价协商 / 合规批量 | **官方合作伙伴 OpenAPI**（`bg.aftersales.*` / `bg.local.goods.priceorder.*` / `bg.local.goods.compliance.*`） | 官方支持、稳定；需申请账号 → 本项目任务引擎可只换 `runItem` 接入 |

---

### 7. 本项目的差异化（写下来避免以后自我怀疑）

| 能力 | 第三方 | 本项目 |
|---|---|---|
| 数据口径 | 第三方抓取，约 75~85% 准确 | **卖家后台官方接口，平台原生数据** |
| 筛选口径 | 固定榜单/大盘 | **任意组合**（类目 × 申报价区间 × 销量上限 × 四档状态 × 关键词）+ 分布看板可视化 |
| 批量下架 | 有（通用） | 有，且带**下架原因类型 + 统一原因文本 + 演练模式 + 限速 + 限流退避 + 失败清单 + 断点续跑 + 逐条审计日志** |
| 风控意识 | 不透明 | 实测过 `40002` 限流并做了自适应退避（1.5s/项 + 15s/批）；同步与任务互斥 |
| 成本 | 免费版有限制 / 付费 | 0（自建） |

---

### 8. 待办（若继续这项调研）

- [ ] 装 **凌风TEMU工具箱** 实测：它的"智能核价"和"批量活动申报"能否导出清单？节奏可控吗？（与本项目重合度最高，最值得先验）
- [ ] 注册 **妙手免费版**（2 店铺）确认：JIT 任务、备货单、核价是否齐全
- [ ] 向 Temu 官方核验 **妙手认证编号** 与 **合作伙伴 OpenAPI 申请条件**（是否接受个人/普通卖家）

---
