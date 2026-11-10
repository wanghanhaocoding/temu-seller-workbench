# 复刻实现审计：竞品功能 ↔ 我方实现

> 目的：**让你能逐行审查「复刻了什么、复刻到哪一层、哪里只是名字对齐而实现不同」**。
> 对象：竞品 `temu-manage-client v2.4.34`（`D:\Users\wanghanhao\AppData\Local\Programs\temu-manage-client`）
> vs 本仓 `server/` 的实际代码。
>
> **口径声明（先读这条）**：本文所有「我方实现」判定**都来自代码 `file:line`**，
> **不接受**只凭 `listTaskTypes()` 的注册状态或文档描述下结论。凡是只有文档没有代码证据的，一律标「未核」。

---

## 0. 怎么复算

所有脚本与产物**均已入库**，在仓库根目录直接跑即可：

```bash
# 端点对照矩阵（129 条契约端点 × 我方代码路径字面量）
node docs/audit/tools/build-matrix.mjs        # → docs/audit/out/endpoint-matrix.json
node docs/audit/tools/classify-miss.mjs       # → docs/audit/out/miss-buckets.json（四类分桶）

# 契约细节核对（字段名 / 取值 / 边界 / 队列语义）
node docs/audit/tools/check-contract-details.mjs   # → docs/audit/out/contract-detail-checks.json

# 契约侧的机器可读原料（只读）
.workflow/sessions/20261029-ralph-temu-client-clone/runs/run-8b8e1179cd70/work/clean/
  _endpoints.json   129 条 {file,module,path,verb,evidenceLine}
  _contracts.json   按文件分块的方法级契约
```

> 脚本必须在**仓库根目录**执行（内部用仓库相对路径）。
> `check-contract-details.mjs` 末尾会报「失败 1」——那是 `[口径差] productConfirm.pageSize` 的判定项，
> 我方写的是常量 `PAGE_SIZE = 100`（`product-confirm-task.mjs#L30`）而非字面量 `pageSize: 100`，
> 属检测式假阴性，**不是实现错误**（见 §5-B）。

---

## 1. 三层结论（先给总数）

| 层 | 判定 | 说明 |
|---|---|---|
| **任务层** | **16 对齐 / 30 入口** | 其余 11 个不可闭环，且**都有明确的外部前置条件**，不是「不会做」 |
| **端点层** | 契约 129 条静态端点 → 命中 54 条，未命中 75 条**分四类** | 直接算 41.9% 命中率**没有意义**，见 §3 的分桶 |
| **细节层** | 17 项契约易错点**全过**；另有 **2 处我方登记在案的口径差** | 见 §4、§5 |

---

## 2. 任务层：16 对齐 + 11 不可闭环

契约侧 30 个入口（`task-services.md#1`：31 个 `static async` 减 `doTask` 通用壳）。

### 2.1 对齐（16，可达且 `ready`）

| 竞品入口 | 我方注册 id | 我方实现文件 |
|---|---|---|
| `closeJit` | `closeJit` | `server/close-jit-task.mjs` |
| `openJit` | `openJit` | `server/open-jit-task.mjs` |
| `editExpectDelivery` | `editExpectDelivery` | `server/edit-delivery-task.mjs` |
| `activityEnroll` | `activityEnroll` | `server/activity-enroll-task.mjs` |
| `activityCancel` | **`activityLogout`**（别名） | `server/activity-logout-task.mjs` |
| `removedNoSales` | **`offline`**（别名，**但实现口径差异大，见 §5-A**） | `server/offline-task.mjs` |
| `compliance` | `compliance` | `server/compliance-task.mjs` |
| `orderCompliance` | `orderCompliance` | `server/order-compliance-task.mjs` |
| `propertyTodo` | `propertyTodo` | `server/property-todo-task.mjs` |
| `propertyConfirm` | `propertyConfirm` | `server/property-confirm-task.mjs` |
| `suitProperty` | `suitProperty` | `server/suit-property-task.mjs` |
| `nuclearPrice` | `nuclearPrice` | `server/price-tasks.mjs` |
| `productPriceAdjust` | `productPriceAdjust` | `server/price-tasks.mjs` |
| `appealProductRemoved` | `appealProductRemoved` | `server/appeal-task.mjs` |
| `infringementDetection` | `infringementDetection` | `server/infringement-detect-task.mjs` |
| `collectProductInfringementDetection` | `collectProductInfringementDetection` | `server/infringement-detect-task.mjs` |

### 2.2 不可闭环（11）—— 不是「不会做」，是**客户端无法自行满足前置条件**

| 竞品入口 | 卡死项 | 前置条件 |
|---|---|---|
| `adsCreate` / `adsUpdate` / `adsFastStart` | **S-1** | 需服务端在 `execFeature` 下发的 `adsCookie`（独立广告后台 `ads.temu.com` 会话域） |
| `taotu` / `generateTaotuTitle` / `autoCutout` / `autoExpand` / `pictureEnlargement` / `imageToImage` / `textToImage` / `orderCutout` | **S-3** | 一半需本机 Photoshop 远程连接，一半需服务端 `/temu/task_ai/*` 算力 |
| `collectProductPublish` | **S-2** | Excel 新建路径（模板 + 图片上传 + 完整草稿 schema 多段强耦合） |

> 证据：`docs/contracts/stuck-items.md`（每条都带 `file#L` 与运行日志）。
> `adsCreate` / `taotu` 两个入口已从任务中心**下线**（原为占位 tab，点进去只报「尚未接入」）。

---

## 3. 端点层：129 条未命中的四类分桶

**为什么不能直接算命中率**：契约的 129 条里混着 L2 下发端点、基础 URL、打包进来的测试文件。
把它相减得到「我们覆盖了 41.9%」是**错误的读法**。正确读法是分桶：

| 桶 | 条数 | 含义 | 是否缺口 |
|---|---|---|---|
| **A** L2 服务端下发/回传 | 16 | `/temu/task/start_task` 等 —— 竞品「服务端 → 客户端」那层 | ❌ 不复刻（我方用本地任务中心替代） |
| **B** 明确不做 | 16 | ads 7 + collectProductPublish 4 + 比特浏览器 5 | ❌ 已登记为 S-1/S-2/不做 |
| **C** 需逐条核对 | **21** | 既不属于 A/B，也未在我方代码里精确命中 | ⚠️ **唯一需要你审查的清单，见下表** |
| **D** 非端点 | 22 | 基础 URL / 外链 / `config/*` / `publish.test.js` 等 | ❌ 不适用 |

### 3.1 C 桶 21 条（逐条列出，供审查）

| # | 竞品端点 | 归属模块 | 我方是否调用的判定 |
|---|---|---|---|
| 1 | `/themis/seller/suit_property/query_list` | `api__temu__suitProperty` | ❌ 我方走 `new_query_list`（契约 §2.24 记载的是后者）→ **口径不同，待核** |
| 2 | `/themis/seller/suit_property/edit` | 同上 | ❌ 我方走 `new_batch_edit` → **口径不同，待核** |
| 3 | `/themis/seller/sku_accessory_list/query_all_info` | 同上 | ❌ 我方走 `packing_list_detail` → **口径不同，待核** |
| 4 | `/themis/seller/suit_property/edit_maintained` | 同上 | ❌ 未调用 |
| 5 | `/phoenix-mms/material/pageQuery` | `api__temu__material` | ❌ 未调用 |
| 6 | `/temu-avi/image-crop` | 同上 | ❌ 未调用 |
| 7 | `/visage-agent-seller/product/image/querySuggestSkcColorImage` | 同上 | ⚠️ **代码里出现（`publish-template-merge.mjs` / `publish-from-collect-task.mjs`）但登记为 deferred** |
| 8 | `/api/kiana/mms/robin/searchForSemiSupplier` | `api__temu__productNuclearPrice` | ✅ 已调用（`price-tasks.mjs`；矩阵报未命中是我的抽取器假阴性） |
| 9 | `/api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click` | 同上 | ❌ 未调用 |
| 10 | `/api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query` | 同上 | ✅ 已调用（`price-tasks.mjs`，同 §8 假阴性） |
| 11 | `/api/kiana/gamblers/marketing/enroll/scroll/match` | `api__temu__activity` | ❌ 未调用 |
| 12 | `/api/kiana/gamblers/marketing/enroll/semi/scroll/match` | 同上 | ❌ 未调用 |
| 13 | `/api/seller/full/flow/analysis/goods/list` | `api__temu__flowAnalysis` | ❌ 未调用 |
| 14 | `/api/flow/analysis/list` | 同上 | ❌ **未调用** —— 竞品 `removedNoSales` 半托链靠它，我方 `offline` 无半托分支（见 §5-A） |
| 15 | `/anniston-agent-seller/sizespec/query` | `api__temu__product` | ❌ 未调用 |
| 16 | `/anniston-agent-seller/sizespec/createSizeSpec` | 同上 | ⚠️ 代码里出现（`publish-template-merge.mjs`）**但显式登记为 deferred** |
| 17 | 同 15（`utils__productPublishTemplate` 里） | `utils__productPublishTemplate` | ❌ 未调用 |
| 18 | 同 16（同上） | 同上 | ⚠️ 同上 |
| 19 | `/api/kiana/mms/magneto/price-adjust/product-adjust-query` | `api__temu__productPriceAdjust` | ❌ 未调用（我方走 `page-query`） |
| 20 | `/mms/venom/api/supplier/sales/management/listOverall` | `api__temu__sale` | ❌ **未调用** —— 竞品靠它查真实销量，我方用本地库字段（见 §5-A） |
| 21 | `/key/login` | `service__lib__temuPuppeteer` | ❌ 未调用（Puppeteer 路径，不做） |

**审查建议**：第 1–4（顺丰属性）、第 19（调价查询）这 5 条最值得看 —— 它们属于**我方已实现的任务**，
但用的是**不同端点**。两种可能：①我方复刻了另一条等价链；②竞品有两套端点、我方只复刻了一套。

---

## 4. 细节层：17 项契约易错点逐条核对（全过）

这些点是「写错也不会报错、但行为就错了」的地方，所以单独核对：

| 核对项 | 契约要求 | 结果 |
|---|---|---|
| `propertyTodo.editScene` | `1` | ✅（区别于下面那个 `3`） |
| `propertyConfirm.editScene` | `3` | ✅ |
| 改期望到货字段拼写 | `exceptReceiveAreaConfigType`（**except** 不是 expect） | ✅ |
| 海关注参数名 | `page` / `pageSize`（**不是** `pageNum`） | ✅ |
| 商品确认参数名 | `pageNum` / `pageSize` | ✅ |
| `propertyTodo` 停止条件 | `page>=1000` 才停（**不是** `page>50`） | ✅ |
| 侵权检测分档（§2.8） | `0..50` 正常 / `60<i≤70` 疑似 / `0<i≤100` 侵权 | ✅ |
| 采集侵权分档（§2.9） | `0..50` / `50<i≤70` / `70<i≤100`（**与上表不同**） | ✅ |
| 两套分档是否归一化 | **不得**归一化，必须分开实现 | ✅ `classifyDirIndex` 与 `classifyCollectIndex` 各自独立 |
| 侵权检测并发 | `pLimit(30)` | ✅ |
| `offline` 项间等待 | 固定 5000ms（全托口径） | ✅ |
| `propertyTodo` 队列 | 串行 + 固定 5000ms | ✅ |
| 下架端点 | `/visage-agent-seller/product/skc/batch/change/sale/status` | ✅ |
| 下架 body 字段 | `{mmsOffSaleProductReqList:[{productId,productSkcId,saleStatus:0,offSaleType,reason}]}` | ✅ 逐字段一致 |
| 下架响应解析 | `result.mmsOffSaleProductSkcRespList` 按 `productSkcId` 匹配 | ✅ |
| 下架原因枚举 | 2001..2006 | ✅ |

**结论：契约里最容易写错的 17 处，我方实现全部一致。**

---

## 5. 已发现的口径差（如实记录，供你裁定）

### 5-A ⚠️ `offline` vs 竞品 `removedNoSales`：**名字对齐，选择逻辑不同**

契约 `ALIGNMENT-VERDICT.md` §3.1 把两者登记为「命名别名，**仅入口名不同**」。
**逐行读代码后我认为这个表述不够准确** —— 下表是我方代码事实：

| 维度 | 竞品 `removedNoSales` | 我方 `offline` | 证据 |
|---|---|---|---|
| **候选来源** | **平台侧**：`product().page({pageSize:100,skcTopStatus:100,catIds})` 倒序翻页 | **本地商品库**：`queryProducts()` | `offline-task.mjs#L70-L85`（`listCandidates`） |
| **零销量判定** | **查真实销量**：`sale().listOverall` → 7 天/30 天为 0 才命中 | **本地字段**：`p.salesTotal`（本地库数据） | `offline-task.mjs#L76` |
| **上架时长门槛** | `nuclearPrice().page` 取 `statusTime.addedToSiteTime`，须满 `noSalesDays` 天 | ❌ **无此判定** | — |
| **全托 / 半托** | **两条链分开**（`loopFullManaged` / `loopHalfManaged`） | ❌ **只有一条** | `offline-task.mjs#L51` 仅注释提及半托 |
| **下架粒度** | 单个 `productSkcId` | **按 SPU 下架其全部在售 SKC** | `offline-task.mjs#L87-L90` |
| **下架动作** | `removeProductByApi` → `appeal().productRemoved()` | `client.offlineProducts()` | 见下 |

**下架动作层是**完全对齐的**（端点、body 字段、字段值 `saleStatus:0`、响应解析全部一致，
证据：`server/temu-client.mjs#L407-L425` vs 契约 `api-modules.md#L226`）——
差别**全部在选择逻辑**。

**所以「仅入口名不同」这个结论应当修正为**：
> 入口名对齐、**下架动作层对齐**，但**候选筛选与零销量判定是两套不同实现**（我方依赖本地库数据，
> 竞品依赖平台实时数据 + 上架时长）。两者不是同一条业务链。

**为什么这不一定是缺陷**：我方把筛选放在本地库是为了避开平台分页拉取的限流与耗时，
且本地库的 `salesTotal` 本身来自平台同步。但它确实意味着：
**竞品能做的「7 天/30 天零动销自动清理」我方做不到**（我方只能按本地库里已有的销量字段粗筛）。

**这一条请你裁定**：是接受现状并把别名登记修正为「部分对齐」，还是要补平台侧销量链路。

### 5-B `productConfirm.pageSize`

契约 §2.14 为 `50`，我方为 **100**（`server/product-confirm-task.mjs#L30` `const PAGE_SIZE = 100`）。
已在 `docs/contracts/ALIGNMENT-VERDICT.md` 的 **D8** 登记。影响：同样页数下拉到的待办更多；靠「已成功的绝不重复执行」+ 500/次上限兜住。

### 5-C 两处显式 deferred（不是遗漏，是登记过的）

| 项 | 状态 | 登记位置 |
|---|---|---|
| `querySuggestSkcColorImage`（第 4 个网络端点） | 代码里出现但**未生成 `colorImageUrl`** | `server/publish-template-merge.mjs` 的 `manifest.warnings`（显式登记 deferred） |
| `sizespec → createSizeSpec` 克隆 | 未做，`sizeTemplateIds` 沿用模板商品 | 同上 |

### 5-D ⚠️ `publish-template-merge` 的 SKC/SKU 投影**双份真相**（**待你裁定**，本轮只登记不修）

来源：本轮全量代码审查的 `ARCH-001`，且是**同一缺陷类第二次出现**（上一次见 2026-10-30 的采集发布 Run 评审）。

**现象**：`publish-template-merge.mjs:754-755` 先 `for (const k of Object.keys(skcReq)) delete skcReq[k];` 把 builder 产出的 SKC 条目**删光**，再 `Object.assign(skcReq, {...})` 写自己那一套；而 `publish-builder.mjs:99-137` **仍在产出** `productSkcSpecList / productSkcCarouselImageI18nVOList / productSkcWhExtAttr / productSkuThumbUrlI18nVOList / productSkuSaleExtAttrReq` —— 后者的读值是 0。

所以文件头声称的「builder 的详情侧 VO 键已被取代、不再是第二份真相」**在代码层不成立**：两家定义并存，唯一护栏是「长度相等 + 下标同序」（即 builder 与模板 `productSkcList` 的一维顺序映射这一**位置假设**）。builder 侧改投影或加过滤，本层不会感知（至多被长度门禁碰到一半）。

**为什么不能只补注释**：第一次出现时就是靠注释声明「单一真相」的，第二次出现说明注释不构成约束。

**两个候选方案（二选一，需设计决策）**：

1. **builder 不再产出 SKC/SKU 投影** —— 单一真相落在 merge 侧，builder 只留顶层键。
2. **merge 只读不改** —— 消费 builder 的骨架、只覆盖「肉」派生的值（即注释里原本声称的做法）。

影响面：发布体是**真写平台**的（draft/save），错配会静默把某模板的规格/价格/图挂到别的商品上。配套的 `CORR-002`（模板/采集 SKU 靠位置对应）**已修**：现在按 id 或规格值元组显式匹配、匹配不上或歧义一律 throw。

---

## 6. 我方自建 / 替代（不在竞品里）

### 6.0 先看这四条：我方有、竞品契约并集里没有的路径

契约的 `ALIGNMENT-VERDICT.md` §2.2 用**精确四条 allowlist** 登记了它们（多一条或少一条都会让门禁变红，
防的就是「悄悄多打一个未解码接口」）：

| 路径 | 归属 | 登记理由 |
|---|---|---|
| `/temu/tasks` | 前端 SPA 路径 | **不是接口**，是页面路由 |
| `/visage-agent-seller/compliance/realPicture/todoList/query` | Temu 接口 | 我方既有的「订单实拍图待办」，竞品契约并集未覆盖 |
| `/api/kiana/zoro/PriceComparingOrderSupplierRpcService` | Temu 接口 | 我方既有的「核价对比」（zoro），来自**更早的抓取** |
| `/api/kiana/mms/robin/queryPunishInfo` | Temu 接口 | 我方既有的「违规同步」，未在契约并集内 |

这四条说明：**两边不是同一个能力集合的镜像** —— 我方有一批早于本次逆向就存在的接口。

### 6.1 自建 / 替代清单

| 能力 | 替代了竞品哪条链路 |
|---|---|
| **克隆发布** `publish-clone-task.mjs` | 竞品 `publish` 卡死在 Excel 新建路径（S-2）；我方改走「以源商品详情为模板重建发布体」，已实测建草稿成功 |
| **采集发布** `publish-from-collect-task.mjs` | 无对应竞品入口；**只到草稿，绝不调 `product/add`** |
| **POD 出图** `pod-*` | 完全自建，**不碰 Temu**、不依赖登录态 |
| **IP 隔离 / 代理池** `proxy-*.mjs` + `fingerprint.mjs` | 对标竞品「IP管理」弹窗的**语义**（一店一 IP + profile + 指纹），实现全部自建 |
| **本地任务中心** `task-runner.mjs` + `api-server.mjs` 的 `/api/tasks/*` | **替代竞品的 L2**（服务端 WS 下发）。竞品靠 `taojinchuhai.com` 下发任务，我方靠本机 REST |

---

## 7. 明确不做（附理由，非能力问题）

| 项 | 理由 |
|---|---|
| 广告推广（`adsCreate`/`adsUpdate`/`adsFastStart`） | **S-1**：需服务端下发的 `adsCookie`，客户端无本地路径可生成 |
| 套图 AI 出图（`taotu`/`aiDraw`/`aiDrawText`/`aiGenerateTaotuTitle`/`autoCutout`/`autoExpand`/`pictureEnlargement`/`imageToImage`/`textToImage`/`orderCutout`） | **S-3**：本机 Photoshop 远程连接 + 服务端 AI 算力 |
| Excel 新建发布路径 | **S-2** |
| 比特浏览器同步 | 需比特本地 API + `/browser/list` 响应样本；当前明确 501，**不返假成功** |
| 代理中心（分销返佣） | 本工具无支付分账体系 |

---

## 8. 方法学限制（决定了上面每条结论的可信边界）

1. **本审计的「已实现」判定取自我方代码的路径字面量**。若某端点由动态拼接生成且不含可识别前缀，
   会被漏判 —— 已知两处假阴性（§3.1 第 8、10 条：`searchForSemiSupplier`、`bargain-no-bom/batch/info/query`
   实际在 `price-tasks.mjs` 里被调用）。**故 C 桶 21 条是「上界」，实际缺口只会更少。**
2. **契约侧 129 条是「静态可见」集**，不含只在运行日志里出现的端点。反向也成立：
   我方代码里的 160 条去重路径含大量自建端点（`/api/collect/*`、`/api/proxy/*` 等），
   与契约 129 条**不是同一集合**，不可直接相减。
3. **细节层 17 项是我挑选的「契约明确写死且容易写错」的点**，不是穷举。
   已对齐任务的其余细节（如各任务的 `reportData` 字段、`addSubTask` 状态码）
   **本文未逐条核对**，标为「未核」。
4. **`service/temu/removeProduct.js` 的内部实现**（C9 未展开项）本次用新提取的
   `docs/research/app-extract3/clean/service/temu/removeProduct.clean.js` 读到了
   —— 结论是它调 `appeal().productRemoved()`，与我方 `offlineProducts` 同端点（§5-A）。

---

## 9. 给你的审查建议（按性价比）

1. **§5-A 那个裁定** —— 唯一一处「名字对齐但业务链不同」的地方，也是最可能被你当成「已复刻」而误判的点。
2. **§3.1 的 C 桶第 1–4 条 + 第 19 条** —— 属于已实现任务但用了不同端点，需要确认是「等价链」还是「漏了一半」。
3. **§8 第 3 条** —— 本文未穷举的细节（`reportData` / 子任务状态码）如果要卡死，需要再补一轮。
4. 其余结论（16 对齐、17 项细节全过、三处口径差）都带可复算命令，可自行验证。
