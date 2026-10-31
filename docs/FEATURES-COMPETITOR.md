# 竞品功能拆解与复刻对照（淘金出海 / Temu管理工具）

> 本文回答「竞品有哪些功能、背后是什么接口、我们复刻到哪一步」。
> 对标对象是**一套产品的两种形态**（同一家）：
> - **web 版任务中心**：`taojinchuhai.com/temu/mall/center`（15 个任务 tab）
> - **桌面版客户端**：`Temu管理工具.exe` v2.4.32（Electron）
>
> 桌面版已被本项目反混淆，源码提取物在 `docs/research/app-extract/`（**这是抄接口的宝库**）。
> 相关文档：我方功能手册 → [`FEATURES-OUR-TOOL.md`](FEATURES-OUR-TOOL.md)；接口逆向清单 → [`research/temu-seller-api.md`](research/temu-seller-api.md)。

---

## 1. 一句话结论

竞品那 15 个 tab **不是 15 个新接口**，而是「同一批 Temu 卖家接口 + 任务队列 + 批量调度」的组合。
其中：

- **接口已定位**（能直接照抄反混淆源码）：9 个任务
- **接口已全部解码**（结论矩阵见 `docs/contracts/obfuscated-modules.md`：6 组模块 100% 解出、无不可达）：4 个模块
- **依赖竞品自家 AI 服务，无法照抄**：1 个（套图/AI 出图）
- **我方已实现**：1 个（下架无动销商品）

而「任务队列 + 批量调度」这一层，**我方已经自建完成**（`server/task-runner.mjs` 通用任务引擎，含演练/限速/限流退避/停止/续跑/失败清单），竞品的这一层反而不是必需的。

---

## 2. 竞品 15 个 tab × 复刻对照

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

## 3. 竞品的内部模块清单（抄接口的入口）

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

## 4. （已过期 / superseded，见 `docs/contracts/obfuscated-modules.md`）被解码模块的挖法 —— 历史记录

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


### 3.1 已解出接口的模块（原「未实现」清单，已逐行标注现状）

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

## 5. 已知的硬坑（复刻前必须知道）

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

## 6. 复刻建议顺序（按「接口已知度 × 风险 × 价值」排）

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

**每个任务的固定配方**（回归到 §8 of `FEATURES-OUR-TOOL.md`）：

```
① 抄接口（本地反混淆源码 / 解码 harness）
② 写 registerTask({ id, label, fields, confirmToken, maxReal, runItem })
③ 前端 tab 接表单 → startTask(id, {...})
```

引擎负责其余一切（演练隔离、限速、限流退避、重试、停止、续跑、日志、失败清单、计数）。
**唯一需要自律的点：`dryRun` 为真时绝不发写请求。**

---

## 7. 开源项目调研（2026-10-26）

> 结论：**没有找到与本项目同形态（自建服务 + 逆向卖家后台接口 + 批量任务中心）的成熟开源项目**，
> 但有两个方向明确的项目，各自代表一条可借鉴的路线。已克隆到工作区外（未拷入本项目，避免 License 风险）。

### 7.1 路线 A：走 Temu 官方合作伙伴 OpenAPI —— `8YFish/temu-omni`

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

### 7.2 路线 B：浏览器/页面自动化 —— `SEVENTEEN-TAN/TEMU-Tools`

- 形态：Electron 27 桌面应用（约 46 文件），模块化插槽系统（`modules/`）+ IPC
- 已有模块：**在售商品**（含 Excel 导出）、**批量取消活动**（按活动名分组、`enrollId` 选择、结果导出 CSV）、看板
- 机制：**复用浏览器登录态 + 驱动卖家后台页面**（不硬编码接口路径），因此不受签名/接口变动影响
- 可借鉴：批量取消活动的**分组交互**（按活动名分组 → 勾选 → 提交）；我们的接口版更稳（`enroll/cancel` 已知）

### 7.3 与本项目的路线对比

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

## 7. 我方能直接复用的既有能力（不必重写）

| 能力 | 位置 |
|---|---|
| 任务引擎（进度/演练/限速/退避/停/续跑/失败清单） | `server/task-runner.mjs` |
| 任务中心页 + 共用进度组件 | `src/views/temu/tasks.vue`、`src/components/TaskProgress.vue` |
| 接口客户端与会话（双站换票、三级回退、30s 超时） | `server/temu-client.mjs`、`server/session-manager.mjs` |
| 本地商品库（SPU/SKC/SKU/goodsId/申报价/销量/四档状态/类目） | `server/product-db.mjs` |
| 批量筛选（类目 × 价格带 × 销量 × 状态） | `GET /api/products` + 分布看板 |
| 回归测试（桩客户端，27 断言） | `scripts/verify-offline-task.mjs` |
| 反混淆提取物与解码 harness 经验 | `docs/research/app-extract/`、`DEVELOPMENT-NOTES.md` §三 |
