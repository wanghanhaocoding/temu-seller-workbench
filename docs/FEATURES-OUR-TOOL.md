# 功能手册：Temu 管理工具（我们自己的这套）

> 本文是**功能与能力清单**，回答「这个工具有什么、接口是什么、有哪些坑」。
> 只想“怎么用” → [`USER-MANUAL.md`](USER-MANUAL.md)（使用手册）。
> 相关文档：
> - 开发踩坑与逆向过程 → [`DEVELOPMENT-NOTES.md`](DEVELOPMENT-NOTES.md)
> - Temu 卖家接口逆向清单 → [`research/temu-seller-api.md`](research/temu-seller-api.md)
> - 登录机制细节 → [`research/login-mechanism.md`](research/login-mechanism.md)
> - 竞品功能对照与复刻状态 → [`FEATURES-COMPETITOR.md`](FEATURES-COMPETITOR.md)

---

## 1. 架构总览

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

## 2. 访问控制（安全边界，**不要放开**）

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

## 3. 功能模块

### 3.1 商品管理（`/temu/mall`）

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

### 3.2 分布看板（`/temu/distribution`）

- **总览**：在售数、零动销数（+占比）、类目数、销量合计；可切换「在售 / 全部」口径
- **价格带分布**：¥0-2 / 2-5 / 5-10 / 10-20 / 20-50 / 50+，蓝条=商品数、灰条=其中零动销
- **类目分布表**：商品数/在售/零动销占比/申报价区间/销量合计，可排序
- **类目 × 价格带矩阵**：色阶表示密度
- **联动**：点条形/行/格子 → 跳商品管理页并**预填筛选**（类目 + 价格区间）

### 3.3 店铺管理（卡片列表 → 店铺详情）+ 任务列表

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

### 3.3.1 任务列表（`/temu/tasks`）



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
| 自动抠图 | ✅ **可用** | 商品实拍图 → **去掉背景、只保留商品主体**（卧室/门口等场景图 → 干净纯底的商品图）。**免费通道**：`provider: doubao-web`（豆包网页版自动化，**免费**，需人工登录一次）+ `askCodex` 看图反推商品主体描述 → 正向模板（`server/cutout/prompt-template.txt`，去背景只留主体、印花与参考图一致、不裁切不变形）。**不碰 Temu、不依赖登录态**。**两种用法**：① **真执行**（默认）——自动驱动豆包网页版出图并把结果图取回落盘，约 30~90 秒/张（豆包窗口会被带到前台：页面不可见时豆包的 React 不会提交渲染，回复和结果图都不会进 DOM）；② **演练**——只出提示词并写进留档目录（`promptMode:'codex'` → `prompts/<主干>.prompt.txt`；Codex 走 `~/.codex/config.toml` 里已配好的 provider，不新增密钥），把提示词贴到豆包网页版手工出图。**给 GPT 的反推指令可自定义**（默认文案 `server/cutout/ask-template.txt`；任务配置里的「给 GPT 的反推指令」优先于文件）。服务端自动抠图**默认关闭**、真执行上限 200/次、关闭引擎重试（不重试轰炸免费额度）。**图源**：页面「图源（待整理）」卡可「立即拉取待整理图片」——复用淘金出海管线（专用窗口登录一次，orderStatus 0 = 待整理 → **商品实拍图**（`productSkcPicture`，1:1 高清 2400×2400；印刷稿仅兜底）→ **按 SKC 去重**（同 SKC 重复上传的不同 objectKey 只留一份）→ 按 `SKC<id>.<ext>` 命名落进收件目录），并支持**服务端定时自动拉取**（开关 + 间隔 5/15/30/60 分钟；**默认关闭 = 手动拉取**）。**拉取状态可选**（待整理/待推送/生产中/已打包，默认待整理）。**抠图触发**：服务端一路**默认关闭**（需要时在页面显式打开）；页面开着时可用「演练」或「真执行」。⚠ **背景口径已下线**：豆包网页版实测给不出透明底（返回无 alpha 通道），且满版图案本无「背景」可去，故抠图任务不再有 background 参数、页面也不再显示该选项。探针 `node scripts/probe-cutout-free.mjs` 保留为独立诊断工具。前台监控页 `/pod/cutout`（顶栏「AI设计」→侧栏「自动抠图」）：巡检收件目录 `data/cutout/in`（间隔可配 1/5/10/30+自定义，localStorage `cutout_poll_minutes`）、新图到达自动先演练后真执行（任务运行中到达的新图等本轮结束再处理）、「立即检查」可手动触发、四态列表（待处理/处理中/已完成/失败）+ 产物缩略按需预览 + **每行展示该商品自己的提示词**（逐商品一份，不共用）。`provider: ark` 为按张付费备选，默认不用 |
| 商品套图 | ✅ **可用** | 商品实拍图/主图 → 同商品多风格场景图（白底 rembg 本地抠图 / 细节特写纯代码裁剪 / 场景模板透视合成）。**默认路径零 AI 调用、零额度消耗**：白底走本地 u2net.onnx（`server/suit-image/rembg.mjs`，`onnxruntime-node` 只进 optionalDependencies，模型一次性下载到 `data/models/u2net/` 并 sha256 校验，之后零成本）；细节与场景走纯代码（`server/suit-image/detail.mjs` 的双线性裁剪 / `server/image-render/pipeline.mjs` 的透视合成，零新 npm 依赖）。产品形态对齐竞品 whole 模式：模板定义版式（`data/suit/templates/*.json`，图层数 = 每组素材数），素材组 × 模板交叉产出，`nameRule` 控制输出结构（默认 `%输出目录%/%模板名称%/%素材名称%/%序号%`，变体维度进素材名）。四条失败语义显式抛错（模板图层数无效 / 素材不足 / 产物为空 / rembg 模型不可用），不静默失败、不回退 AI。逐张维护 suite meta（`<outDir>/<素材组>.suite.json`），续跑只补缺失/失败的变体，**不照搬「同名即跳过」**。**AI 场景增强 = 可选开关默认关闭**（`aiSceneEnhance` + `provider` 双开关，启用才走付费 Ark 且带 maxReal=200 护栏）。真执行上限 200/次、关闭引擎重试。监控页 `/pod/suit`（顶栏「AI设计」→侧栏「套图场景生成」）：四目录卡 + 按素材组分组的「一套」进度 + 竞品参数面表单（图层前缀 / 对齐九值 / 缩放三值 / 保留画布 / PPI 自适应 / 使用图片尺寸 / 命名规则 / 模板选择模式 / SKU 样机开关）+ 变体开关 + AI 增强付费警示 |
| 批量取消报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/cancel`，body `{enrollIds, cancelReason}`（默认原因「申报错了」）；真执行需 `confirm="CANCEL_ENROLL"`，上限 500/次。只读列活动：`enroll/list` |
| 批量报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/submit`（semi 模式走 `/enroll/semi/submit`），body `{activityType, activityThematicId?, productList:[{productId, activityStock, activityEnrollPrivilegeType:0, sessionIds, skcList | siteInfoList:[{siteId,skcList}]}]}`；真执行需 `confirm="ENROLL_ACTIVITY"`，上限 200/次。⚠**报名会锁定价格/库存承诺**，`activityStock` 必须填真实值（不设默认） |
| 批量清关属性 | ✅ **可用** | 处理「属性调整待办」（走 `propertyTodo` api，非 compliance）：只读 `POST /visage-agent-seller/product/prop/adjust/task/pageQuery`（参数名是 `page`/`pageSize`）→ 本地匹配 productId → 确认走 `POST /visage-agent-seller/product/property/edit`（body `{productId, editScene:3, productProperties, propAdjustTypes, propAdjustTypeToRefPidMap}`，`buildConfirmParams` 已完整复刻）或拒绝走 `POST /visage-agent-seller/product/prop/adjust/task/reject`（body `{productId, propAdjustType}`）。真执行需 `confirm="PROPERTY_CONFIRM"`；无待办自动跳过 |
| 合规任务 | ✅ **可用** | 提交 SPU 合规信息（不改属性值，走竞品代码里真实存在的「无输入→原样透传模板」分支）：只读 `POST /ms/bg-flux-ms/compliance_property/page_query`（body `{page_num,page_size,spu_id_list}`）→ `.../query_detail`（body `{goods_id,spu_id,wait_task_list}`）→ 回填 `task_id/task_status` → `.../edit_compliance`（body `{cat_id,spu_id,group_sku_by_same_info:true,goods_id,template_edit_request_list}`）。真执行需 `confirm="COMPLIANCE"`；无合规待办自动跳过 |
| 订单合规 | ✅ **可用** | 对齐竞品 `orderCompliance` 组合任务，按 SPU 同时处理三类待办：①商品合规（复用上面的流程）②**实拍图** → 只读 `POST /api/flash/real_picture/list`（body `{spu_id_list:[spuId]}`）→ 写 `POST /api/flash/real_picture/upload_new`（body `{confirm_type:4, spu_id, goods_id, real_picture_info_list:[{position, is_same_sku, sku_photo_info_list:[{sku_id, image_list}]}]}`，由 `position_detail` 驱动）③**资质** → 只读 `POST /mms/arbok/product_cert/query/list`（body `{product_ids:[spuId]}`）→ `POST /mms/arbok/product_cert/query/detail`（body `{product_id,cert_type}`）→ 写 `POST /bg-lich-mms/cert/product/upload`。真执行需 `confirm="ORDER_COMPLIANCE"`；三类可单独开关。**资质已支持**：按**模板商品** `certDetail` 的 `inspect_report_files[].original_file_url` 复用提交（仅 `upload_status===6` 的项），**不需本地文件**（原先把「缺本地文件」当阻塞是误判） |
| 商品确认任务 | ✅ **可用** | **不用手输 ID**：待办清单由平台只读拉取 `POST /api/kiana/mms/robin/searchForChainSupplier`（body `{pageNum,pageSize:100,removeStatus:0,supplierTodoTypeList:[6]}`，行里的 `goodsId`；类型 6 = 商品待确认，来源：竞品 task 反混淆 + 实抓），待办项留空即自动载入（也可点「载入待确认商品」/「选择商品」/手输）；确认写 `POST /bg-brando-mms/goods/batchSupplierConfirm`，body `{supplierConfirmReqList:[{goodsId}]}`；**真执行不需要确认令牌**（无 `confirmToken`），上限 500/次（goodsId 为前台商品 ID）。契约 §2.14 的只读校对结论（端点一致；`MAX_PAGES=50` 与契约 `page>50` 无差异，但 `pageSize` 为 **100 ≠ 契约的 50**；不写 `reportData`；仍属 §4.2「发布卡死族」）见 `docs/FEATURES-COMPETITOR.md` §3.1 |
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

### 3.4 采集商品（`/collect`、`/collect/analytics`）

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

### 3.5 核价管理（`/price`）

- 核价列表（按标签分页）、核价订单详情、申诉原因
- 接口：`price-compare.mjs`（`listOverall`、tab 统计等）

### 3.6 登录与会话（`server/session-manager.mjs`）

三级回退：`data/session.json` 的国际站 cookie → 中国站 cookie 续期 → Temu 客户端 profile cookie。
中国站登录态**约 7 天过期**，过期后同步/下架会返回 `40001 登录过期，请重新登录`，到**账号管理页点那一行的「登录」**重新授权即可（用的是该账号自己的账号密码；登录进度是右下角浮窗，不阻断操作）。

### 3.7 日日新生图（`/pod/sensenova`）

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

### 3.7.1 展平提取（透视校正）—— 为什么「从实拍图取出图案」不能用生成式模型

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

### 3.8 账号管理（`/temu/accounts`）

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

## 4. API 一览

> 鉴权：除 `GET /api/handshake` 外都必须带 `X-API-Token`。
>
> **入参口径（不静默）**：`page`/`size` 非整数 → 400 并点名参数（越界仍按既有语义钳制）；非法 `sort` → 400；
> 请求体不是合法 JSON → 400（此前会被静默当 `{}`，而 mall / ref-template / group / infringement
> 四条路由把「字段缺省/null」当**解绑**，等于静默破坏性写入）；无 body 与空 body 仍等同空对象。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/handshake` | 换取访问令牌 |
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
| POST | `/api/cutout/pull/open-login` | 打开淘金出海专用窗口并停在订单页（登录一次用；token 始终留在浏览器里） |
| POST | `/api/cutout/pull/import-login` | 导入登录态：把日常浏览器里的 taojin_auth 写进专用窗口（一次性；token 只进浏览器、不回显） |
| POST | `/api/cutout/auto/settings` | 服务端自动抠图设置：开关 + 每轮上限（落盘 data/cutout/auto.json） |
| POST | `/api/cutout/probe` | 免费探针（独立诊断，不再接进抠图任务）：用收件目录的一张图跑一次 Codex 反推 + 豆包网页版生成 + alpha 校验，写 `data/evidence/` 下的 cutout-probe.json 并回结论（body.image 只接受收件目录内已有文件名）。用途：验证豆包能不能出透明底 —— 实测结论是不可用（返回无 alpha 通道），故抠图任务不再有背景参数 |
| GET | `/api/cutout/state` | 自动抠图监控状态（收件目录待抠图列表 + 四态计数 + 任务进度；`?thumb=<图片名>` 回产物 PNG 二进制，basename 收口 + 白名单防穿越） |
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

## 4.1 与契约的差异登记（收口记录）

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

## 5. 数据模型

| 库 | 表 | 用途 |
|---|---|---|
| `my-products.db` | `products` | 商品主表（23344 + 9 条本地残留） |
| | `sync_state` | 同步时间戳等 |
| | `task_job` / `task_log` | 通用任务与逐条日志（任务中心） |
| | `product_violations` | 「违规待整改」明细（`product_id` / `site_name` / `reason` / `details` / `suggestion` / `punish_start_at` / `synced_at`） |
| | `offline_job` / `offline_log` | 旧表（历史记录已迁到 `task_*`，保留不删） |
| `temu.db` | `collected_goods` / `collect_log` | 采集库 |
| `price-templates.db` | `price_template` / `price_template_size` | 价格模板 |

### `products` 关键字段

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

### `priceReviewStatus`（SKU 申报状态）已知取值

| 值 | 含义 | 判定证据 |
|---|---|---|
| `2` | **已生效** | 2026-11-13 只读核对 SPU `49580487564`：`¥12.94`（收纳箱25cm\*25cm\*35cm）与 `¥14.92`（30cm\*30cm\*42cm）两个规格，卖家中心均标「已生效」 |
| `3` | **已作废** | 同一 SPU 的 `¥35.75`（收纳箱35cm\*35cm\*50cm），卖家中心标「已作废」 |
| 其它值与 `null` | **不猜** | 本工具未拿到可判定的语义 → 按「未同步/未标注」处理：既不算已生效、也不算已作废（同 `null` 不代表 0 的口径） |

为什么单列：作废规格的价格**仍从列表接口返回**，混进申报价区间就会把上限抬高 —— 同例 `price_max` 因此成了 `¥35.75`，而实际可售区间是 `¥12.94~¥14.92`。所以 `price_min_valid/max_valid` 与 `sku_invalid_count` 都按上表口径算，`hasInvalidSku` 筛选只认 `sku_invalid_count`（NULL 不算「无」）。

### `skc_top_status` 四档语义（实测得出，务必按此理解）

| 值 | 含义 | 判定证据 |
|---|---|---|
| `100` | **在售** | 与卖家后台「在售」数一致（9997） |
| `0` | 不在售（已下架/未上架） | 数量最大（13040），`removeStatus=0` |
| `200` | **已下架 / 终止** | 与后台「下架/终止」tab 一致（155 → 下架 47 个后变 197） |
| `300` | 已删除（可恢复倒计时） | `removeStatus=1` + `autoDeleteRemainingDays` 24~26 |
| `-1` | 本地残留 | Temu 已不返回的老数据（9 条） |

> **口径陷阱**：不带筛选时列表接口返回的 `skcTopStatus` 是 SPU 的**代表状态**（9837），只有按 `skcTopStatus=100` **筛选**才是「至少一个 SKC 在售」的权威口径（9997）。同步就是按四档筛选逐轮拉取，所以四档计数能与接口逐一核对上。

---

## 6. 实测约束与坑（都是真金白银换来的）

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

## 7. 运维手册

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

### 常见故障

| 现象 | 原因 | 解决 |
|---|---|---|
| 页面全部接口 401 | 前端没拿到令牌（后端换过令牌/页面是旧缓存） | 强刷 `Ctrl+Shift+R` |
| `40001 登录过期` | 中国站登录态过期（约 7 天） | 到**账号管理页工具栏**点「登录 Temu」重新授权 |
| 同步/下架报 `40002 Network Timeout` | Temu 限流 | 等几分钟，引擎会自动退避；失败项可「只重试失败项」 |
| 本地显示「在售」但后台已下架 | 本地是快照 | 点「同步 Temu」刷新 |
| `Invalid Login State` | 国际站 cookie 失效 | 重启后端或点「同步/登录」触发换票 |
| 采集 `pageSn: 10009` | 前台搜索限流 | 等 1-2 小时 |

---

## 8. 如何新增一个任务（三步）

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

## 采集商品发布（draft-only）验收结论

> 本节是 Session `20261030-ralph-collect-publish`（执行 run `run-d4f67591f059`）**TASK-011** 追加的收尾小节。
> **完整验收结论**（覆盖矩阵 / `R-01..R-15` 处置表 / 数字台账 / 回滚与备份 / 口径差与已知边界 / 未闭合项）见
> [`COLLECT-PUBLISH-VERDICT.md`](contracts/COLLECT-PUBLISH-VERDICT.md)（= `docs/contracts/COLLECT-PUBLISH-VERDICT.md`）。

### 链路（draft-only）

采集箱 goodsId → `collected_goods.detail_json`（仅 `fetchStatus==='ok'`）→ 本店模板商品作骨架 →
`server/publish-template-merge.mjs` 合并 → `materializePayloadImages` 素材化 → `draft/add` + `draft/save`。

对应实现：`server/publish-from-collect-task.mjs`（draft-only 执行器，任务 id `publishFromCollect`）
+ `server/publish-template-merge.mjs`（骨架×肉合并）+ `server/temu-material.mjs`（素材化）。

### UI 发布态文案（逐字）

自动路径五态：`待发布 / 已演练 / 已建草稿（draft，待人类授权真发布）/ 发布失败 / 已跳过`；
**W2 起另有合并态 `已发布`**（来源：人工确认 / 竞品导入种子），列表页签 = `全部 / 待发布 / 已发布 / 已建草稿 / 发布失败`。

（实现：`src/views/collect/index.vue` 的发布态页签与行内标签 `publishTagText(publishStateKey(record))`；
「待发布」由前端本地计算，无记录/无日志即为待发布；失败态 hover（`publishStateTip`）展示 `task_log` 原文。）

### 边界（不静默）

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
