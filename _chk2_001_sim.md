# 功能手册：Temu 管理工具（我们自己的这套）

> 本文是**功能与能力清单**，回答「这个工具有什么、怎么用、接口是什么、有哪些坑」。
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
| 列表列 | 图片（缩略图，可点开大图）、商品（名称 + **SPU/SKC/SKU 三个可点复制标签** + goodsId）、类目（叶子类目 + 三级路径）、申报价（区间，CNY）、销量（累计 + 近7天）、状态（四档）、操作 |
| 筛选 | 搜索（商品名 / SPU / SKC / SKU / goodsId）、类目、在售状态四档、申报价区间、销量的上限（**填 0 = 只看零动销**）、**只看违规待整改** |
| 排序 | 最新/最早、价格升降、销量升降、名称 |
| 精确查询 | 搜索框输入 ≥6 位纯数字 → 自动识别是 SPU/SKC/SKU/goodsId（本地库优先，未命中转实时接口），命中后显示「匹配方式 + 来源」 |
| 全量轮播图 | 每行「轮播图」→ 实时取 `carouselImageUrls` 全集（+ SKC 图），可放大/翻页/看原图 |
| 单行下架 | 每行「下架」→ 实时下架该 SPU（二次确认） |
| 批量下架 | 勾选 → 顶部「批量下架」→ 弹窗选原因类型/文本/每批数量/演练或真下架 → 进度/停止/续跑/失败清单 |
| 导出 | 导出选中、导出全部筛选结果（CSV，含 SPU/SKC/SKU/goodsId/销量/申报价/图片链接） |
| 同步 | 「**同步在售**（约 1 分钟）」按钮 + 次要的「全量四档」（约 3 分钟）：异步任务 + 进度轮询，把 Temu 最新数据拉到本地库。**只刷在售不会动其他档位的状态**（残留标记只在全量同步时计算） |
| 违规待整改 | 「**同步违规**」按钮异步拉全量（本地 2.3 万个 SPU 分批查，约 1-3 分钟）+ 进度轮询；「只看违规待整改」勾选筛出有违规的商品，行内显示「违规待整改 N」徽标，点开是该 SPU 的违规明细弹窗（**违规维度 / 违规站点 / 违规详情 / 整改意见 / 状态**，字段与 Temu 后台弹窗一一对应）。明细存在本地库，点开是瞬时读库 |

> **违规待整改怎么同步的（踩过的坑）**：列表接口 `POST /api/kiana/mms/robin/searchForChainSupplier` 有**深度翻页限制**（第 60 页报「不允许深度翻页，请添加查询条件」、第 200 页报 `Exceeds 100 pages`），翻不出全部 2.3 万条。改用「本地 SPU 分批 + `productSpuIdList` 条件」：每批 100 个 SPU（`pageSize` 上限）、每批只有第 1 页 → 第 1 步只拿到**哪些 SPU 有违规**（行里的 `punishInfoList`，其 `details`/`suggestion` 为 null 的精简版），第 2 步才对命中的 SPU 逐个 `queryPunishInfo` 取完整明细（违规 SPU 占比很低，实测 207 个 SPU / 1422 条明细）。整轮无失败时才清理本地残留行，有失败则保留不删。实现见 `server/violation-sync-core.mjs`（CLI：`node server/violation-sync.mjs [--batches=N]`）。

### 3.2 分布看板（`/temu/distribution`）

- **总览**：在售数、零动销数（+占比）、类目数、销量合计；可切换「在售 / 全部」口径
- **价格带分布**：¥0-2 / 2-5 / 5-10 / 10-20 / 20-50 / 50+，蓝条=商品数、灰条=其中零动销
- **类目分布表**：商品数/在售/零动销占比/申报价区间/销量合计，可排序
- **类目 × 价格带矩阵**：色阶表示密度
- **联动**：点条形/行/格子 → 跳商品管理页并**预填筛选**（类目 + 价格区间）

### 3.3 店铺管理页的任务 tab 区 + 任务列表

> **布局对齐竞品**：任务不是独立页面 —— **配置与启动在「店铺管理」页的任务 tab 里**，
> 「任务列表」（`/temu/tasks`）只看历史/进度/续跑/失败清单。

**店铺管理页顶部**（对齐竞品）：店铺头部（店铺名 / 店铺ID / 关联账号 / 账号状态徽标，登出时优雅降级并显示原因）
+ 任务 tab 区（每个 tab 一张「配置」卡片）。

**配置卡片**（`src/components/TaskConfigPanel.vue`，所有任务共用）：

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

**当前 15 个任务 tab**（接口状态见任务中心页徽标）：

| 任务 | 状态 | 说明 |
|---|---|---|
| 下架商品 | ✅ **可用** | 按 SPU 下架其全部在售 SKC；上限 500/次，真下架需 `confirm="DELIST"` |
| 关闭Jit | ✅ **可用** | 对齐竞品 tab 的两个动作：①「关闭 jit」→ `POST /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit`，body `{productSkcIdList}`；②「顺带改价」→ `POST /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice`，body `{adjustReason:1, operateSource:30, adjustItems:[{productName,productSkcId,productId,supplierId,skuAdjustList:[{targetPriceCurrency,oldPriceCurrency,oldSupplyPrice,skuId,targetSupplyPrice,syncPurchasePrice:1}]}]}`；`calcPrice` 已复刻（type1 = 原价×百分比/100、type2 = 原价−元×100），**只处理 `forbid!==true` 且拿得到 `originSupplyPrice` 的 SKU**（拿不到只跳过改价、仍关 JIT）。JIT 商品行由 `beforeRun` 分页预载。真执行需 `confirm="CLOSE_JIT"` |
| 开通JIT任务 | ✅ **可用** | 对齐竞品 tab 的两个勾选项：①「是否开通 jit 功能」→ `POST /visage-agent-seller/product/skc/batchOpenJit`，body `{productSkcSubSellModeReqList:[{productId,productSkcId}]}`；②「修改库存数量」→ `POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock`，body `{productId, skcVirtualStockChangeDTOList:[{productSkcId, stockUpdateSource:1, skuVirtualStockChangeList:[{productSkuId, currentStockAvailable, virtualStockDiff}]}]}`，**只补 `virtualStock===0` 的 SKU**、diff=目标值（竞品默认 999）。SKU 行由 `beforeRun` 整批预载。真执行需 `confirm="OPEN_JIT"`，上限 500/次。⚠改变履约方式、改库存是真实写操作 |
| 修改期望到货 | ✅ **可用** | `POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea`，body `{exceptReceiveAreaConfigType, productSkcIdList}`（字段名是 **except**）；真执行需 `confirm="EDIT_DELIVERY"`，上限 500/次。区域取值目前只确认竞品默认值 `1` |
| 批量取消报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/cancel`，body `{enrollIds, cancelReason}`（默认原因「申报错了」）；真执行需 `confirm="CANCEL_ENROLL"`，上限 500/次。只读列活动：`enroll/list` |
| 批量报活动 | ✅ **可用** | `POST /api/kiana/gamblers/marketing/enroll/submit`（semi 模式走 `/enroll/semi/submit`），body `{activityType, activityThematicId?, productList:[{productId, activityStock, activityEnrollPrivilegeType:0, sessionIds, skcList | siteInfoList:[{siteId,skcList}]}]}`；真执行需 `confirm="ENROLL_ACTIVITY"`，上限 200/次。⚠**报名会锁定价格/库存承诺**，`activityStock` 必须填真实值（不设默认） |
| 批量清关属性 | ✅ **可用** | 处理「属性调整待办」（走 `propertyTodo` api，非 compliance）：只读 `POST /visage-agent-seller/product/prop/adjust/task/pageQuery`（参数名是 `page`/`pageSize`）→ 本地匹配 productId → 确认走 `POST /visage-agent-seller/product/property/edit`（body `{productId, editScene:3, productProperties, propAdjustTypes, propAdjustTypeToRefPidMap}`，`buildConfirmParams` 已完整复刻）或拒绝走 `POST /visage-agent-seller/product/prop/adjust/task/reject`（body `{productId, propAdjustType}`）。真执行需 `confirm="PROPERTY_CONFIRM"`；无待办自动跳过 |
| 合规任务 | ✅ **可用** | 提交 SPU 合规信息（不改属性值，走竞品代码里真实存在的「无输入→原样透传模板」分支）：只读 `POST /ms/bg-flux-ms/compliance_property/page_query`（body `{page_num,page_size,spu_id_list}`）→ `.../query_detail`（body `{goods_id,spu_id,wait_task_list}`）→ 回填 `task_id/task_status` → `.../edit_compliance`（body `{cat_id,spu_id,group_sku_by_same_info:true,goods_id,template_edit_request_list}`）。真执行需 `confirm="COMPLIANCE"`；无合规待办自动跳过 |
| 订单合规 | ✅ **可用** | 对齐竞品 `orderCompliance` 组合任务，按 SPU 同时处理两类待办：①商品合规（复用上面的流程）②**实拍图** → 只读 `POST /api/flash/real_picture/list`（body `{spu_id_list:[spuId]}`）→ 写 `POST /api/flash/real_picture/upload_new`（body `{confirm_type:4, spu_id, goods_id, real_picture_info_list:[{position, is_same_sku, sku_photo_info_list:[{sku_id, image_list}]}]}`，由 `position_detail` 驱动）。真执行需 `confirm="ORDER_COMPLIANCE"`；两类可单独开关；**资质（qualification）未支持**（需上传资质文件，本工具无文件来源） |
| 商品确认任务 | ✅ **可用** | **不用手输 ID**：待办清单由平台只读拉取 `POST /api/kiana/mms/robin/searchForChainSupplier`（body `{pageNum,pageSize:100,removeStatus:0,supplierTodoTypeList:[6]}`，行里的 `goodsId`；类型 6 = 商品待确认，来源：竞品 task 反混淆 + 实抓），待办项留空即自动载入（也可点「载入待确认商品」/「选择商品」/手输）；确认写 `POST /bg-brando-mms/goods/batchSupplierConfirm`，body `{supplierConfirmReqList:[{goodsId}]}`；**真执行不需要确认令牌**（无 `confirmToken`），上限 500/次（goodsId 为前台商品 ID） |
| 商品发布任务 | 待接入 | `product/add` 已知但有坑（见 §6） |
| 核价任务 | ✅ **可用** | 先只读查单（`POST /api/kiana/mms/robin/searchForChainSupplier`，`priceReviewStatusList:[1]`）按 priceOrderId 匹配 → 提交 `POST /api/kiana/mms/magneto/price/bargain-no-bom`（semi 走 `/api/kiana/magnus/mms/price/bargain-no-bom/batch`），body `{priceOrderId, supplierResult(1=接受/2=降价), bargainReasonList:[], items:[{productSkuId, price}]}`（接受用平台 supplyPrice（分）；降价填元、内部 ×100）。真执行需 `confirm="SUBMIT_PRICE"` |
| 拒绝调价任务 | ✅ **可用** | 走 priceAdjust api（不是 nuclearPrice）：只读 `POST /api/kiana/mms/magneto/price-adjust/page-query`（body `{pageInfo:{pageSize,pageNo}}`，行里是 `adjustId`）→ 写 `POST /api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust`，body `{adjustList:[{adjustId, result:2, reason}]}`（`result:2` 即拒绝，reason 默认「无利润」）。列表由 `beforeRun` 整批预载。真执行需 `confirm="REJECT_PRICE"` |
| 批量推广 | 待接入 | `coconut/ad/*` 已知（要花钱） |
| 套图任务 | 待接入 | 素材接口已知；AI 出图依赖竞品自有服务 |
| POD 出图 | ✅ **可用** | 把实拍图做成可直接印刷的平面图案（POD 场景），**不碰 Temu、不依赖登录态、零边际成本**。**主线是「出图工作台」（顶栏「AI设计」）**：① 提示词自动化 —— `codex exec -i <图> -s read-only --ephemeral --skip-git-repo-check`（本机已装 CLI，走已有订阅）看图产出「图案描述」，再拼进可编辑的骨架模板（`{{SUBJECT}}`/`{{DETAIL}}`，宽高比接在句尾）。**只让 Codex 写描述、骨架逐字不变**，否则每次措辞都会漂；比例默认取**源图真实宽高比**（不是写死的 3:2 —— 实测默认值把纵向的沙滩巾图案裁坏过）。② 界面上显示提示词、可改、一键复制。③ 你手工贴到豆包网页版出图并下载 —— **出图这步不必再自动化**，理由见下方「为何不进豆包网页版自动化」；这一步的人工只几十秒（剩下 2 分钟是等豆包）。④ 图丢进**收件箱** `data/pod/received/`，点「接收最新一张」→ 工具 move 成 `out/<源图名>.<后缀>` 并写 `.prompt.txt` 留档；同名拒绘不覆盖，挂错可一键撤销。状态全用文件系统表达（输入目录有图=待办、`prompts/<名>.txt`=已出词、`out/<名>.*`=已归档），不建库表，你能直接看懂并手工干预。⚠ 顺序：源图放 `data/pod/in/` → 生成提示词 → 复制 → 豆包出图 → 下载丢收件箱 → 归档。**源图文件名决定产物名**，所以命名它时就有意义。 |
| POD 出图（批量·备用） | ⚙️ **可用但不作主线** | 同一条链路做成批量任务（「店铺管理」→ 任务 tab `podImage`），用于**一次性批量赶货**。演练=只出提示词、不出图、不落盘（可出图前逐项审阅）；真执行上限 200/次。两个通道：`provider: doubao-web`（**豆包网页版自动化，免费**：独立 profile `userData/doubao` + 独立调试端口 9225，靠 `data-testid` 锚点操作，监听网络里 `/rc_gen_image/` 的响应后直下签名直链，实测 1920×1280 / 4MB 级 PNG，单张 3~4 分钟）与 `provider: ark`（火山方舟 API，`doubao-seedream-5-0-260128` 0.12 元/张，需 Ark Key）。⚠ **为何不作主线**：这是消费级网页 UI 的自动化，**DOM 一改就失效**（实测一小时里就撞到两个真坑：SPA 未水合导致找不到元素、窗口里攒出 about:blank 标签导致连错页面）；且换来的只是每天十分钟，却要押上一个**无法证明的账号风险**（已核：公开的豆包封号原因全在内容侧，没有一条是「用了脚本」，但也没人能给你安全背书）。量大时先撞的是免费额度，所以「值得自动化」与「额度够用」两个区间几乎不重叠。 |
| 违规下架申诉 | ✅ **可用** | 走客服 chat 会话（流程复刻自 removeProduct.js）：只读 `queryProductSkcBasicInfo`（body `{productSkcId, toolId}`）→ 构造内容 `{name, img, dataType:1, dataId:String(skcId), toolId}` → `POST /bg/cute/api/merchantService/chat/sendMessage`（body `{contentType:7, content}`）→ 轮询 `queryMessage`（body `{msgId, direction:2, limit:20}`）取回复。真执行需 `confirm="APPEAL_REMOVED"`；输入＝上面的「违规待整改」明细 |

### 3.4 采集商品（`/collect`、`/collect/analytics`）

- 采集 Temu 前台频道/搜索页（读 `window.rawData.store.goodsList`，一次 40 条）
- 本地库：`data/temu.db` 的 `collected_goods`
- 限流保护：`server/throttle.mjs`（最小间隔 3 分钟 / 每小时 6 次 / 每天 30 次 / 封禁冷却 30 分钟）
- 选品分析页：价格/销量分布、关键词统计

### 3.5 核价管理（`/price`）

- 核价列表（按标签分页）、核价订单详情、申诉原因
- 接口：`price-compare.mjs`（`listOverall`、tab 统计等）

### 3.6 登录与会话（`server/session-manager.mjs`）

三级回退：`data/session.json` 的国际站 cookie → 中国站 cookie 续期 → Temu 客户端 profile cookie。
中国站登录态**约 7 天过期**，过期后同步/下架会返回 `40001 登录过期，请重新登录`，点页面「登录 Temu」重新授权即可（登录进度是右下角浮窗，不阻断操作）。

---

## 4. API 一览

> 鉴权：除 `GET /api/handshake` 外都必须带 `X-API-Token`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/handshake` | 换取访问令牌 |
| GET | `/api/session` | 登录状态 + 店铺列表 |
| POST | `/api/login` | 启动登录 |
| GET | `/api/login/status` | 登录进度 |
| POST | `/api/session/refresh` | 强制刷新会话 |
| POST | `/api/open-shop` | 打开店铺后台窗口 |
| GET | `/api/products` | 商品列表（q/catId/saleStatus/priceMin/priceMax/salesMax/sort/page/size） |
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
| GET | `/api/violations` | 「违规待整改」明细列表（page/size/productId/q） |
| POST | `/api/violations/sync` | 启动违规明细同步（异步，与商品同步/任务中心互斥 409） |
| GET | `/api/violations/sync/status` | 违规同步进度 + 上次结果 |
| GET | `/api/tasks` | 任务类型清单（含 interfaceStatus） |
| GET | `/api/tasks/status` | 当前任务状态 |
| POST | `/api/tasks/stop` | 停止当前任务 |
| GET | `/api/tasks/jobs` | 任务列表（可按 taskType 过滤） |
| GET | `/api/tasks/log` | 任务日志 / 失败清单 |
| POST | `/api/tasks/:type/start` | 启动任意任务 |
| GET | `/api/tasks/:type/candidates` | 任务的只读候选待办（「载入待办」，不发写请求；可带 `options=<json>` 传入筛选条件） |
| GET | `/api/task-config` | 某店铺全部任务配置（`?mallId=`） |
| GET | `/api/task-config/:type` | 某任务的已保存配置（`?mallId=`） |
| GET | `/api/compliance-overview` | 合规总览：实拍图待办 / 合规信息待办 / 资质 / 类目属性 / 未读消息与通知（并发聚合，单源失败不影响其他） |
| POST | `/api/task-config/:type` | 保存某任务的配置（body `{mallId, options, scope}`，不依赖登录态） |
| POST | `/api/tasks/resume` | 任意任务续跑 |
| GET | `/api/pod-image/settings` | Ark 密钥状态（**只回「配没配 / 从哪来」，不回显明文**）+ 默认模型与分辨率档位 |
| POST | `/api/pod-image/settings` | 保存/清空 Ark 密钥（body `{arkApiKey}`，空串=清空；写 `data/ai-config.json` 0o600，**不进数据库、不进任务日志**） |
| POST | `/api/pod-image/prompt` | 预览单张图的提示词（body `{image, options}`；只读、不落盘、不花钱） |
| GET | `/api/pod-image/doubao/status` | 豆包窗口状态（开没开 / 登没登；只读，不开窗口） |
| POST | `/api/pod-image/doubao/open` | 打开/复用豆包窗口（首次登录用；会在桌面弹窗且不自动关） |
| GET | `/api/pod-workbench/state` | 出图工作台全量状态（项列表 + 收件箱 + 四个目录绝对路径；每次现算不缓存） |
| POST | `/api/pod-workbench/prompt` | 生成/取回某张图的提示词（body `{base, regenerate, ratio, subject}`；默认命中缓存即返回） |
| POST | `/api/pod-workbench/prompt/save` | 手工改过的提示词存回缓存（body `{base, text}`） |
| POST | `/api/pod-workbench/attach` | 归档：收件箱的一张图 move 成 `out/<名>.<后缀>` + 写 `.prompt.txt`（body `{base, file}`） |
| POST | `/api/pod-workbench/unarchive` | 撤销归档（产物移回收件箱，body `{base}`） |
| POST | `/api/pod-workbench/reveal` | 在资源管理器里打开工作台目录（body `{which}`：in/out/received/prompts） |
| GET | `/api/pod-workbench/image` | 图片预览（query `dir`+`name`；回二进制，不走统一 JSON 分发） |
| GET | `/api/collect` | 采集库列表 |
| GET | `/api/collect/stats` | 采集库统计 |
| GET | `/api/collect/sources` | 采集源列表 |
| GET | `/api/collect/sources/:id/extract` | 取采集提取脚本 |
| GET | `/api/collect/analytics` | 采集库分析 |
| GET | `/api/collect/export` | 采集库导出 CSV |
| GET | `/api/collect/throttle` | 采集限流状态 |
| POST | `/api/collect/import` | 导入采集结果 |
| POST | `/api/collect/delete` | 删除采集商品（本地库） |
| POST | `/api/collect/prepare` | 准备采集任务 |
| POST | `/api/collect/throttle/clear` | 手动解除采集冷却 |
| GET | `/api/price-compare` | 核价列表 |
| GET | `/api/price-compare/tabs` | 核价标签统计 |
| GET | `/api/price-compare/:id` | 核价订单详情 |
| GET | `/api/price-compare/:id/reasons` | 申诉原因 |
| GET | `/api/categories/:catId` | 类目模板 |
| POST | `/api/drafts` | 创建商品草稿 |
| GET | `/api/certificates` | 资质列表 |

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
| `price_min` / `price_max` | **申报价**区间（分，CNY） |
| `sales_total` / `sales_7d` | 累计销量 / 近 7 天销量 |
| `image_url` | 主图 |
| `skc_top_status` | **在售状态四档**（见下） |
| `auto_delete_days` | 已删除商品的「剩余可恢复天数」 |
| `leaf_cat_name` / `cat1~3_name` | 叶子类目与三级类目路径 |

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
| `40001 登录过期` | 中国站登录态过期（约 7 天） | 点「登录 Temu」重新授权 |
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
| 属性待办 | ✅ **可用** | x |
| 套装属性 | ✅ **可用** | x |
| 侵权检测 | ✅ **可用** | x |
| 采集商品侵权检测 | ✅ **可用** | x |
