# 27 个 task service 契约（temu-manage-client v2.4.32）

> 逆向来源：`app.asar` 已解包 + 已反混淆产物。**证据指针一律指向
> `RUN/work/evidence/decoded/<flat>.js#L<a>-L<b>`**（`RUN = .workflow/sessions/20261029-ralph-temu-client-clone/runs/run-8b8e1179cd70`）。
> `RUN/work/clean/<flat>.js` 为同一内容的单行版（原始 asar 无行号，机器比对用）。
> 本文**不是** Temu 官方文档；不含实现方案。三个卡死项只出结论（见 §4）。
>
> **可核验性说明**：反混淆只做了 string-array + RC4 常量折叠，**局部标识符仍是 `_0x…`**；
> 数字常量仍是十六进制算式（如 `0x1d*0xe9+-0x118f+-0x8d1` = 5）。本文所有出现的中文/路径/数字
> 都已在原文核过。**已发现的解码残缺**（成员名被解成控制字符）单独列在 §5，不猜测填空。

---

## 0. 两层与两种"任务"入口（先说清口径）

| 层 | 方向 | 载体 | 实现 | 证据 |
|---|---|---|---|---|
| **L2** 服务端 → 客户端 | 客户端**接收**并执行 | `wss://taojinchuhai.com/ws/client.ws` + `execFeature` 信封 | `server/websocket/*` → `service/task.js` → `service/temu/task/*.js` | `work/evidence/decoded/config__config.prod.js#L78`（`wsUrl`/`apiUrl`）、`server__websocket__handle.js#L115-L145` |
| **L2'** 客户端 → 服务端 | 客户端**回传** | `https://taojinchuhai.com/api` + `/temu/task/*`、`/temu/task_ai/*`、`/upload/get_upload_params` | `api/server/request.js`（`Authorization: <authService.token>`） + `api/server/{task,taskAi,file,account}.js` | `api__server__request.js#L107-L112`、`api__server__task.js#L83-L160` |
| **L1** 客户端 → Temu 直连 | 客户端**主动调用** | `https://agentseller.temu.com`（`baseUrlType=1`）/ `https://seller.kuajingmaihuo.com`（`=2`）/ `https://ads.temu.com`（`=3`） | `api/temu/*.js` → `api/temu/request.js` | `api__temu__request.js#L96`、`#L135-L154`、`#L289` |

**task service 本体不是 HTTP 端点**：它是 L2 下发的一种 `type`，由 `service/task.js` 路由到
`Task<X>Service.doTask(params)`。因此下文「入口」= WS 信封里的 `type`，「path」指它**内部**调用的
L1/L2' 路径。

### 0.1 调度壳（所有 27 个服务共用）

```js
// service/task.js#L80-L95
static async ["doTask"](params) {
  try { TaskStatusService["startTask"](params); return await this[params["type"]](params); }
  catch (e) { if (e instanceof TemuAccountExpireError) await AccountApi["reportAccountExpire"](params["accountId"]); throw e; }
  finally { TaskStatusService["removeTask"](params); }
}
```
- `params.type` 就是 WS 信封的 `type`，**也是本表的「入口名」**。证据：`service__task.js#L80-L95`。
- `TaskStatusService` 是**纯内存**状态机：`taskList[taskId]=1` 表示运行中，`isRunning()` 判 `===1`，
  `removeTask()` 删除键。**所有循环都靠 `TaskStatusService["isRunning"](taskId)` 做停止点**。
  证据：`service__taskStatus.js#L78-L103`。
- `TemuAccountExpireError` 会让调度壳上报 `AccountApi.reportAccountExpire(params.accountId)`
  （L2' → `/temu/account/report_account_expire`）。证据：`service__task.js#L85-L89`、`api__server__account.js#L93`。
- 执行结束时 `handle.execFeature` 用返回值上报：`reportStatus(taskId, 10, message||"执行成功", data)`；
  抛错则 `reportStatus(taskId, 20, e.message)`；进程退出钩子 `reportStatus(taskId, 20, "程序关闭")`。
  证据：`server__websocket__handle.js#L115-L145`。

### 0.2 公共工具语义

| 工具 | 语义 | 证据 |
|---|---|---|
| `retry(fn, maxRetry=1, intervalMs=10000)` | **固定间隔**重试；`UnRetryError` 与任何带 `errorCode` 的错误**不重试**直接抛 | `utils__retry.js#L74-L104` |
| `pLimit(n)` | 并发闸门（`p-limit`） | 各服务 require |
| `sleep(ms)` | `ee-core/utils/helper` | 各服务 require |
| `TemuAccount.buildByTask(params)` | `new TemuAccount(params.mallThirdId, params.cookie, params.mallType)` + `withProxy(params.proxy)` | `api__temu__lib__account.js#L33-L40` |
| `TemuAccount.buildByCustom(mallThirdId, cookie, proxy=false, mallType=0)` | 同上但不带 `params` 壳 | `api__temu__lib__account.js#L41-L47` |
| `account.type` | `0` = 全托，`1` = 半托（决定走 `pageForSemiSupplier` / `loopHalfManaged` 等分支） | `api__temu__lib__account.js#L48-L50`、`service__temu__task__removedNoSales.js#L113-L118` |
| `checkTaskAiPoint(taskId, points)` | L2' 积分校验 `/temu/task_ai/check_point`；失败且 `UnRetryError` 且含「积分不足」时追加「，无法完成本次任务」 | `utils__taskAi.js#L44-L66`、`api__server__taskAi.js#L103` |
| `FileApi.uploadS3(path, resize?)` | L2' `/upload/get_upload_params` + 本地 `sharp` 缩放后直传 | `api__server__file.js#L89-L120` |
| 子任务状态码 | `0` 待执行/跳过、`1` 执行中、`10` 成功、`20` 失败 | 全体一致，例：`service__temu__task__activityLogout.js#L81`、`#L87` |

### 0.3 L2' 回传方法 → path（所有服务共用）

| TaskApi 方法 | path | 证据 |
|---|---|---|
| `startTask(taskId, subTasks)` | `POST /temu/task/start_task` | `api__server__task.js#L83`、`#L88` |
| `addSubTask(taskId, item)` | `POST /temu/task/add_sub_task` | `api__server__task.js#L96`、`#L101` |
| `addSubTasks(taskId, items)` | `POST /temu/task/add_sub_tasks` | `api__server__task.js#L109`、`#L114` |
| `reportStatus(taskId, status, message, data)` | `POST /temu/task/report_status` | `api__server__task.js#L122`、`#L129` |
| `reportSubTaskStatus(subTaskId, status, {statusText,message,data})` | `POST /temu/task/report_sub_task_status` | `api__server__task.js#L138`、`#L146` |
| `generateTaotuTitle(taskId, imageUrls)` | `POST /temu/task/generate_taotu_title` | `api__server__task.js#L154`、`#L159` |
| `TaskAiApi.generateImage(subTaskId, imageUrls, num)` | `POST /temu/task_ai/generate_image` | `api__server__taskAi.js#L75`、`#L77` |
| `TaskAiApi.generateText(subTaskId, prompt, imageUrls, ?)` | `POST /temu/task_ai/generate_text` | `api__server__taskAi.js#L85`、`#L90` |
| `TaskAiApi.checkPoint(taskId, point)` | `POST /temu/task_ai/check_point` | `api__server__taskAi.js#L98`、`#L103` |
| `FileApi.uploadS3(path)` | `POST /upload/get_upload_params` | `api__server__file.js#L89`、`#L91` |
| `AccountApi.reportAccountExpire(accountId)` | `POST /temu/account/report_account_expire` | `api__server__account.js#L93`、`#L94` |

---

## 1. 调度总表（入口方法 → 类 → 文件）

`service/task.js` 共 31 个 `static async`：`doTask`（通用壳）+ **30 个业务入口**，覆盖 27 个文件。
`aiDraw.js` 被 4 个入口复用；`activityLogout.js` 的入口名叫 `activityCancel`；
`aiDrawText.js` 入口名 `textToImage`。**`publish.test.js` 没有被 `service/task.js` require**，故无入口。

| # | 入口方法（= WS `type`） | 目标类 | 文件（`asan/public/electron/service/temu/task/…`） | 证据指针 |
|---|---|---|---|---|
| — | `doTask`（通用壳） | `TaskService` | `service/task.js` | `work/evidence/decoded/service__task.js#L80-L95` |
| 1 | `publish` | `TaskPublishService` | `publish.js` | `service__task.js#L96-L102` |
| 2 | `taotu` | `TaskTaotuService` | `taotu.js` | `service__task.js#L103-L109` |
| 3 | `compliance` | `TaskComplianceService` | `compliance.js` | `service__task.js#L110-L116` |
| 4 | `orderCompliance` | `TaskOrderComplianceService` | `orderCompliance.js` | `service__task.js#L117-L123` |
| 5 | `orderCutout` | `TaskOrderCutoutService` | `orderCutout.js` | `service__task.js#L124-L130` |
| 6 | `appealProductRemoved` | `TaskAppealProductRemoved` | `appealProductRemoved.js` | `service__task.js#L131-L134` |
| 7 | `nuclearPrice` | `TaskNuclearPriceService` | `nuclearPrice.js` | `service__task.js#L135-L141` |
| 8 | `openJit` | `TaskOpenJitService` | `openJit.js` | `service__task.js#L142-L148` |
| 9 | `productConfirm` | `TaskProductConfirmService` | `productConfirm.js` | `service__task.js#L149-L155` |
| 10 | `productPriceAdjust` | `TaskProductPriceAdjustService` | `productPriceAdjust.js` | `service__task.js#L156-L162` |
| 11 | `adsCreate` | `TaskAdsCreateService` | `adsCreate.js` | `service__task.js#L163-L169` |
| 12 | `adsUpdate` | `TaskAdsUpdateService` | `adsUpdate.js` | `service__task.js#L170-L173` |
| 13 | `adsFastStart` | `TaskAdsFastStartService` | `adsFastStart.js` | `service__task.js#L174-L180` |
| 14 | `activityEnroll` | `TaskActivityEnrollService` | `activityEnroll.js` | `service__task.js#L181-L187` |
| 15 | `activityCancel` | `TaskActivityLogoutService` | `activityLogout.js` | `service__task.js#L188-L194` |
| 16 | `editExpectDelivery` | `TaskEditExpectDeliveryService` | `editExpectDelivery.js` | `service__task.js#L195-L201` |
| 17 | `closeJit` | `TaskCloseJitService` | `closeJit.js` | `service__task.js#L202-L208` |
| 18 | `autoCutout` | `TaskAiDrawService` | `aiDraw.js` | `service__task.js#L209-L215` |
| 19 | `imageToImage` | `TaskAiDrawService` | `aiDraw.js` | `service__task.js#L216-L222` |
| 20 | `textToImage` | `TaskAiDrawTextService` | `aiDrawText.js` | `service__task.js#L223-L226` |
| 21 | `autoExpand` | `TaskAiDrawService` | `aiDraw.js` | `service__task.js#L227-L230` |
| 22 | `pictureEnlargement` | `TaskAiDrawService` | `aiDraw.js` | `service__task.js#L231-L237` |
| 23 | `infringementDetection` | `TaskAiInfringementDetectionService` | `aiInfringementDetection.js` | `service__task.js#L238-L244` |
| 24 | `generateTaotuTitle` | `TaskAiGenerateTaotuTitleService` | `aiGenerateTaotuTitle.js` | `service__task.js#L245-L251` |
| 25 | `collectProductPublish` | `TaskCollectProductPublishService` | `collectProductPublish.js` | `service__task.js#L252-L258` |
| 26 | `collectProductInfringementDetection` | `TaskCollectProductInfringementDetectionService` | `collectProductInfringementDetection.js` | `service__task.js#L259-L262` |
| 27 | `removedNoSales` | `TaskOpenJitService`（**导出类名与文件名不一致，见下**） | `removedNoSales.js` | `service__task.js#L263-L269` |
| 28 | `suitProperty` | `TaskSuitPropertyService` | `suitProperty.js` | `service__task.js#L270-L273` |
| 29 | `propertyTodo` | `TaskPropertyTodoService` | `propertyTodo.js` | `service__task.js#L274-L280` |
| 30 | `propertyConfirm` | `TaskPropertyConfirmService` | `propertyConfirm.js` | `service__task.js#L281-L287` |

**已证实的两处命名陷阱**（不是猜测，是原文可读）：
1. `removedNoSales.js` 里 `class TaskOpenJitService{…}`、末尾 `module["exports"]=TaskOpenJitService;`
   —— 与 `openJit.js` 的类**同名**，但两个是不同的类实例/文件。证据：
   `service__temu__task__removedNoSales.js#L91`、`#L398`。依赖注入靠 `require` 的变量名
   （`TaskRemovedNoSalesService`），因此运行时不受影响：`service__task.js#L71`。
2. `service__temu__task__adsUpdate.js` 第 32-90 行是**残留的混淆解码器**（`function _0x4156/_0x3842`），
   `class` 从 L91 才开始 —— 该文件比同类文件多 60 行头部噪声。

---

## 2. 27 个服务逐个契约

下文「数据槽」= `params.data.<…>`；「实例」= `TemuApi` 实例；未特别说明时
`TemuAccount["buildByTask"](params)` 构造账号。所有 `TemuApi` 子 API 的 getter 见
`api__temu__index.js#L87-L135`。

### 2.1 `activityEnroll` — `TaskActivityEnrollService`（`activityEnroll.js`）

- **文件结构**：require `#L81-L87`；`doTask` `#L89-L116`；`doLoop` `#L117-L261`；`matchProductSkuList` `#L262-L302`。
- **doTask 签名**：`static async ["doTask"](params)`；`params.taskId`、`params.data`。
- **params.data 字段**：`activityList`（`"<activityType>-<thematicId>"` 字符串数组，`#L98-L102`）、
  `activityNames`（id→名称映射，`#L100`）、`stock`（活动库存，`#L132`）、`type`（1=用推荐价，否则用底价，`#L132-L184`）、
  `sleepTime||5`（`#L134`）、`templateProducts[]`（含 `template.productSkuSpecTableProperties` / `productSkuSpecTableData`，`#L178`、`#L269-L284`）。
- **主流程**：
  1. `TaskApi["startTask"](taskId,[])`（`#L97`）→ 注意**不上报子任务初始列表**，子任务在循环内 `addSubTasks` 批量补。
  2. 逐个活动调 `doLoop`；`catch` 只吞「当前活动主题已结束」（→ `reportStatus(1, "活动【…】已结束，跳过")`，`#L104-L111`），
     其它错误**继续上抛**（`#L112`）。
  3. `doLoop`：游标翻页 + `scroll` 上下文续传；对每个商品×模板做 SKU 规格匹配，
     不匹配则记 `status:20` 子任务，匹配则批量报名。
- **TemuApi 调用 → path**（全部 L1、`withGlobalBaseUrl`、POST）：

| 调用点 | 方法 | path |
|---|---|---|
| `#L142` | `activity()["pageMatchGoods"](activityType, thematicId, scrollContext)` | `/api/kiana/gamblers/marketing/enroll/scroll/match`；`account.type===1` 时 `/api/kiana/gamblers/marketing/enroll/semi/scroll/match` |
| `#L219` | `activity()["enrollActivity"](activityType, thematicId, items)` | `/api/kiana/gamblers/marketing/enroll/submit`；`account.type===1` 时 `…/semi/submit` |
| api 侧证据 | — | `api__temu__activity.js#L78-L90`（例：`account.type===1` 切 semi）、`#L121-L132` |
| api 默认值 | `pageEnrollRecord(page=1, pageSize=40)`；`cancelEnrollRecord(ids, reason="申报错了")` | `api__temu__activity.js#L95`、`#L108` |

- **状态/产出写入**：`TaskApi["reportStatus"](taskId,1,"延迟N秒下一页")`（`#L259`）；
  `TaskApi["addSubTasks"]`：规格不匹配→`status:20`（`#L205-L213`），报名结果→`status: 失败?20:10`（`#L239-L242`），
  整体异常→全部 `status:20`（`#L245-L248`）。**无 `params.reportData` 统计**（本服务不用 reportData）。
- **停止条件**：`!isRunning` 立即 return（`#L137`）；`pageMatchGoods` 连错 3 次 → `throw "多次查询活动商品列表失败, 请稍后再试"`（`#L152-L157`）；
  匹配列表连续 4 轮为空 → `break`（`#L164`、`#L258`）；`!hasMore` → `break`（`#L251-L257`）；
  `activityType` 解析失败 → `throw "活动类型不能为空"`（`#L101`）。

### 2.2 `activityCancel` — `TaskActivityLogoutService`（`activityLogout.js`）

- **结构**：require `#L30-L36`；`doTask` `#L38-L44`；`doLoop` `#L45-L95`。
- **params.data**：`reason`（取消原因，必填，`#L51`）、`sleepTime||5`（`#L51`）。
- **主流程**：`TaskApi.startTask(taskId,[])`（`#L43`）→ `doLoop`：页码从 **1** 起（`#L50`），
  每页取 `activity().pageEnrollRecord(page)`（`pageSize` 走 api 默认 **40**）；过滤 `canCancelEnroll`、
  已申请 `cancelApplyInfo.reviewStatus`、已处理过的 `enrollId`；有可取消项时**整页一次性**批量取消。
- **TemuApi → path**：`activity().pageEnrollRecord` → `/api/kiana/gamblers/marketing/enroll/list`（`#L58`；api 侧 `api__temu__activity.js#L95-L100`）；
  `activity().cancelEnrollRecord(enrollIds, reason)` → `/api/kiana/gamblers/marketing/enroll/cancel`（`#L80`；api 侧 `#L108-L113`）。
- **重试**：查询用 `retry(fn, 5, 30000)`（`#L58`）；写操作仅 `retry(fn)`（默认 1 次/10s，`#L80`）。
- **状态/产出**：`addSubTasks(status:10 "活动取消报名成功" / status:20 "活动取消报名失败: …")`（`#L80-L89`）；
  `reportStatus(taskId,1,"延迟N秒下一页")`（`#L93`）；`addSubTasks`/`reportStatus` 都包了 `retry`。
- **停止条件**：`!isRunning` → return（`#L53`）；`list.length===0` → `break`（`#L63`）；
  无可取消商品（`_0x3f128d.length===0`）→ **`page++` 而不是 break**（`#L74`、`#L92`）→ 依此翻到空页才结束。

### 2.3 `adsCreate` — `TaskAdsCreateService`（`adsCreate.js`）— **卡死项，见 §4.1**

- **结构**：require `#L22-L31`；`doTask` `#L32-L42`；`doSelectCreate` `#L43-L84`；`doLoopCreate` `#L85-L149`。
- **params.data**：`adsCookie`（**必填，缺失即 `throw "广告站cookie不存在"`**，`#L37-L38`）、
  `goods[]`（手选模式：`goods_id`/`budgetType`/`dailyBudget`/`roasValue`/`customRoas`/`fastStart`/`productId`/`productName`，`#L50-L58`）、
  `search`（自动模式查询条件，`#L89`）、`batch_params{fast_start,dailyBudget,budgetType,roasRule,group}`（`#L89`、`#L110`、`#L115`）。
- **主流程**：`goods.length>0` → `doSelectCreate`（一次批量）；否则 `doLoopCreate`（`pageCanCreateProducts` 翻页 +
  `randomUUID()` 作 `searchId` 生成游标，`#L90`、`#L97-L99`）。
- **TemuApi → path**（L1，但**独立 base**：`ads(cookie)` 走 `withAdSiteBaseUrl` + `withAdsCookie`）：

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L64`/`#L130` | `ads(cookie)["create"](items)` | `POST https://ads.temu.com/api/v1/coconut/ad/create_ads/create` | `api__temu__ads.js#L119-L124` |
| `#L97` | `ads(cookie)["pageCanCreateProducts"]({...search,searchId,page})` | `../ad/query_mall_goods_list` | `api__temu__ads.js#L68-L82` |
| 计价口径 | `roas*10000`、`budget*100`（`budget===1` 表示不限预算，原样传 1）、`roas_type:1` | — | `#L64-L66`、`#L130-L132` |

- **roas 取值**：`computeRoasValue(product, batch_params.roasRule)`，规则 `op ∈ {eq,gt,lt}`、`base==="fixed"` 用 `value`，
  否则以 `getRoasBaseValue` 为基做 ±`value/100`，`round4`；夹取范围 `ROAS_MIN=0.1 ~ ROAS_MAX=12`。
  证据：`utils__roasRule.js#L114-L137`、`#L88`（`ROAS_MIN/MAX`）。
- **状态/产出**：`addSubTasks`：`status = failMap[goods_id] ? 20 : 10`，文案「创建广告成功」/失败原因（`#L72-L75`、`#L137-L140`）；
  整体异常时整批 `status:20` 并 **`throw new Error("创建广告失败: …")`**（`#L77-L83`）。
  `doLoopCreate` 每轮不调 `reportStatus`（**与其它任务不同，无进度回传**；`#L91-L148`）。
- **停止条件**：`!isRunning` → return（`#L92`）；`!has_more` → `break`（`#L105`）；
  本页无新商品 → `page++` continue（`#L121-L124`）。

### 2.4 `adsUpdate` — `TaskAdsUpdateService`（`adsUpdate.js`）— **卡死项，见 §4.1**

- **结构**：require `#L22-L31`；**残留解码器** `#L32-L90`；`doTask` `#L91-L101`；`doSelectUpdate` `#L102-L158`；`doLoopUpdate` `#L159-L232`。
- **params.data**：`adsCookie`（必填，`#L96-L97`）、`goods[]`（`ad_id`/`goods_id`/`budgetType`/`dailyBudget`/`roasValue`/`customRoas`/`group`，`#L112-L120`、`#L133`）、
  `search`、`batch_params{budgetType,dailyBudget,roasRule,group}`（`#L166`、`#L187`、`#L211`）。
- **流程**：手选 → `update` + 按 `group` 分组逐个 `updateGroup`（`#L126`、`#L135-L141`）；
  自动 → `page` 翻页 + `update` + 整页 `updateGroup`（`#L174`、`#L207`、`#L211`）。

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L126`/`#L207` | `ads(cookie)["update"](items)` | `POST https://ads.temu.com/api/v1/coconut/ad/modify_ads` | `api__temu__ads.js#L132-L137` |
| `#L136`/`#L211` | `ads(cookie)["updateGroup"](goodsIds, group)` | `POST …/ad/modify_ad_group` | `api__temu__ads.js#L158-L169` |
| `#L174` | `ads(cookie)["page"]({...search,searchId,page_number})` | `POST …/ad/ads_detail` | `api__temu__ads.js#L27-L48` |

- **状态/产出**：`addSubTasks` `status = failMap ? 20 : 10`（`#L146-L149`、`#L220-L223`）；整体异常 → 整批 20 + `throw "更新广告失败: …"`（`#L151-L157`）。
  `updateGroup` 失败**只记日志不中断**（`#L136-L140`、`#L211-L215`）。无 `reportStatus` 进度。
- **停止条件**：`!isRunning` → return（`#L169`）；`list.length===0` → `break`（`#L182`）；无新商品 → `page++`（`#L198-L201`）。
- **解码残缺**：`#L177` 的 `total` 字段被解成 `["ZP\x17\`x"]`（见 §5-C2）。

### 2.5 `adsFastStart` — `TaskAdsFastStartService`（`adsFastStart.js`）— **卡死项，见 §4.1**

- **结构**：`doTask` `#L91-L99`；`doLoopUpdate` `#L100-L183`；`getTemplateCatIds` `#L184-L198`；`getProductCatMap` `#L199-L213`。
- **params.data**：`adsCookie`（必填 `#L96-L97`）、`status`（**只允许 0/1**，否则 `throw "极速起量状态只能为0或1"`，`#L104-L105`）、
  `adStatus||[]`（`#L104`）、`sleepTime||5`（`#L104`）、`templateProducts||[]`（`#L104`）。
- **流程**：先由模板商品解析 `catIds`（有 `catId` 直接用，否则用 `product().page` 反查 `leafCat.catId`，`#L188-L197`）→
  `ads().page({ad_status, search_id, page_number})` 翻页（`#L113-L116`）→ 类目过滤（`#L137-L144`）→
  `updateFastStart([{goods_id,status}])`（`#L162-L165`）。
- **TemuApi → path**：

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L113` | `ads(cookie)["page"]({ad_status,search_id,page_number})` | `POST https://ads.temu.com/api/v1/coconut/ad/ads_detail` | `api__temu__ads.js#L27-L48` |
| `#L162` | `ads(cookie)["updateFastStart"](items)` | `POST …/fast_start/fast_start_modify` | `api__temu__ads.js#L145-L150` |
| `#L205`（`getProductCatMap`） | `product()["page"]({page,pageSize,productIds})` | `POST https://agentseller.temu.com/visage-agent-seller/product/skc/pageQuery` | `api__temu__product.js#L103-L107` |

- **状态/产出**：`addSubTasks` 「开启/关闭极速起量成功」=10、失败=20（`#L166-L177`）；
  每轮 `reportStatus(taskId,1,"延迟N秒下一页",{page})`（`#L152-L155`、`#L178-L181`）。**不写 `params.reportData`**。
- **停止条件**：`!isRunning` → return（`#L108`）；`list.length===0` → `break`（`#L121`）；
  本页无新商品 → `page++` + sleep + continue（`#L151-L157`）；跳过的三类：无 `goods_id`、`fast_start_state===1`、
  已处理过，另加「缺 `spu_id`」「类目不在模板内」（`#L124-L145`）。

### 2.6 `autoCutout` / `imageToImage` / `autoExpand` / `pictureEnlargement` — `TaskAiDrawService`（`aiDraw.js`）— **卡死项，见 §4.3**

> **4 个入口共用同一个 `doTask`**，服务内部**不读 `params.type`**，差异全在 payload 上。

- **结构**：require `#L30-L39`；`doTask` `#L92-L182`；`doSubTask` `#L183-L229`；`generateImages` `#L230-L257`；
  `getOutputNum` `#L258-L265`；`getPrompts` `#L266-L273`；`getImageName` `#L274-L283`。
- **params.data**：`inputDir`（必填）、`outputDir`（必填）、`generationMode==="multiple"`（多提示词模式，`#L113`）、
  `prompts[]`（多提示词模式必填非空字符串数组，`#L271`）、`outputNum||1`（须为正整数，`#L262-L264`）、
  `nameRuleStartNumber||1`（`#L115`）、`nameRulePrefix`/`nameRulePaddingDigits`（`#L279-L281`）。
- **主流程**：
  1. 校验/建目录（`#L100-L110`），扫描 `getFolderImages(inputDir)`（`#L111`），空则 `throw "没有可处理的图片"`。
  2. `checkTaskAiPoint(taskId, 图片数×(多提示词?prompts数:1)×outputNum)`（`#L113-L114`）。
  3. 为每张图（×每个 prompt）建子任务，`pLimit(30)` 并发（`#L139`）。
  4. 子任务内：`TaskApi.addSubTask(status:1)`（`#L145`）→ `doSubTask` → 校验产出张数 → 全部生成完成后把原图
     `renameSync` 到 `inputDir/已处理/`（`#L158`）→ `reportSubTaskStatus(id,10)`。
- **TemuApi / TaskAiApi → path**：
  `TaskAiApi["generateImage"](subTaskId, [inputDir 图片的 S3 url], outputNum)` → `POST https://taojinchuhua.com/api/temu/task_ai/generate_image`（`#L238`；api `api__server__taskAi.js#L75-L77`）；
  输入图先 `FileApi["uploadS3"](path)` → `POST /upload/get_upload_params`（`#L194`；api `api__server__file.js#L89-L91`）；
  产出图由**客户端自己** `fetch(url)` 下载落盘 `.png`（`#L215-L216`）。
- **失败口径**：张数不符 → `throw "期望 N 张，生成结果 M 张，实际保存 K 张；重新执行会按任务配置重新生成 N 张，请确认后操作"`（`#L152`）；
  `generateImage` 非数组 → `"生成图片失败: 返回结果格式错误"`（`#L248`）；`UnRetryError` → `"生成图片失败: …"`，否则 `"生成图片请求失败，请稍后重试: …"`（`#L240-L247`）。
- **停止条件**：`!isRunning` 时子任务**静默 return**（`#L143`）；`TaskStopError` 直接吞掉（`#L164`）；`doSubTask` 前再次 `isRunning` 否则抛 `TaskStopError("任务已停止")`（`#L188`）。
- **证据**：`service__temu__task__aiDraw.js#L92-L283`。

### 2.7 `textToImage` — `TaskAiDrawTextService`（`aiDrawText.js`）— **卡死项，见 §4.3**

- **结构**：require `#L19-L31`；`doTask` `#L33-L100`；`doSubTask` `#L101-L149`；`getImageName` `#L150-L159`。
- **params.data**：`outputDir`（必填）、`outputNum`（**必填，无默认**，直接用于 `checkTaskAiPoint` 与子任务数，`#L46-L51`）、
  `nameRuleStartNumber||1`、`nameRulePrefix`/`nameRulePaddingDigits||6`（`#L156`）。
- **流程**：`checkTaskAiPoint(taskId, outputNum)`（`#L47`）→ 组装 `outputNum` 个子任务 →
  **`TaskApi["startTask"](taskId, subTasks)`（一次性建好子任务并回填 id）**（`#L64-L69`）→ `pLimit(30)` 并发 →
  子任务 `reportSubTaskStatus(1)` → `doSubTask` → `reportSubTaskStatus(10,{data})`。
- **TemuApi / TaskAiApi → path**：`TaskAiApi["generateImage"](subTaskId, [])` → `POST /temu/task_ai/generate_image`（`#L113`；api `api__server__taskAi.js#L75-L77`；**只传 2 个参数**，第 3 参 `num` 走 api 默认值 `1` → 即请求生成 1 张）；
  结果**只取 `data[0]`** 一张（`#L123-L124`），落盘 `image-<index>.png`（经命名规则与 `checkDuplicateFileName`）。
- **失败口径**：空数组 → `"生成图片失败: 没有生成图片"`（`#L123`）；下载失败 → `"获取图片数据失败"`（`#L143`）。
- **停止条件**：`isRunning` 为假 → `doSubTask` 抛 `TaskStopError("任务已停止")`（`#L106`），子任务 catch 内 `TaskStopError` 静默 return（`#L84`）。
- **证据**：`service__temu__task__aiDrawText.js#L33-L159`。

### 2.8 `infringementDetection` — `TaskAiInfringementDetectionService`（`aiInfringementDetection.js`）

- **结构**：require `#L78-L93`；`doTask` `#L95-L203`；`copyFailedImage` `#L204-L212`；`doSubTask` `#L213-L250`。
- **params.data**：`inputDir`（必填）、`outputDir`（必填）。产出目录固定 4 个：`正常图片/疑似图片/侵权图片/失败图片`（`#L110-L129`）。
- **主流程**：`params.reportData = {normalNum:0,suspiciousNum:0,infringementNum:0}`（`#L130-L132`）→
  `checkTaskAiPoint(taskId, 图片数)`（`#L135`）→ `pLimit(30)` + `withTimeout(new Mutex(),30000)` 串行累加计数（`#L148`）→
  每张图 `addSubTask(1)` → `doSubTask` → 计数器自增 → `reportStatus(taskId,1,"正在执行",reportData)` → `reportSubTaskStatus(10)`。
- **TemuApi / TaskAiApi → path**：先 `FileApi["uploadS3"](imagePath)`（`#L223`）→
  `retry(() => TaskAiApi["generateText"](subTaskId, '', [s3url]), 5, 10000)` → `POST /temu/task_ai/generate_text`（`#L226`；api `api__server__taskAi.js#L85-L90`）。
  返回文本先剥 ```` ```json … ``` ```` 围栏再 `JSON.parse`（`#L228-L229`）。
- **判定分档（`infringement_index`）**：`0..50 → 1 正常`；`>60 && <=70 → 2 疑似`；`>0 && <=100 → 3 侵权`；
  其余（含 `51..60`、负数、`>100`）→ `throw "识别图片失败: 识别结果不合法<index>"`（`#L240-L248`）。
  **注意 51–60 区间会落到第 3 档（`>0 && <=100`）判为侵权**——与同族服务
  `collectProductInfringementDetection`（`>50 && <=70` 才是疑似）**判定边界不一致**，属实测行为差异，见 §5-C5。
- **失败路径**：失败图片 `copyFileSync` 到「失败图片」目录（`#L182`、`#L204-L211`）后再 `reportSubTaskStatus(20)`。
- **停止条件**：`!isRunning` → 子任务 return（`#L155`）；`TaskStopError` 吞掉（`#L176`）；`doSubTask` 前 `isRunning` 否则 `TaskStopError`（`#L218`）。
- **证据**：`service__temu__task__aiInfringementDetection.js#L95-L250`。

### 2.9 `collectProductInfringementDetection` — `TaskCollectProductInfringementDetectionService`（`collectProductInfringementDetection.js`）

- **结构**：require `#L19-L31`；`doTask` `#L41-L110`；`doSubTask` `#L111-L147`。
- **params.data**：`products[]`（必填非空，元素 `{id, product_name, urls}`，`#L51-L64`）。
- **与 2.8 的差异**：输入不是本地目录而是**云端商品图片 URL**（`urls` 直接作为 `generateText` 的第 3 个参数，`#L123`），
  且**只分类不打分目录**（不落盘、不复制文件），分档边界为 `0..50 / >50&&<=70 / >70&&<=100`（`#L137-L145`）。
- **调用**：`retry(()=>TaskAiApi["generateText"](subTaskId,'', urlList), 5, 10000)`（`#L123`）；`pLimit(30)` + `withTimeout(new Mutex(),30000)`（`#L70`）。
- **状态/产出**：`params.reportData={normalNum,suspiciousNum,infringementNum}`（`#L53-L55`）自增（`#L80-L87`）→
  `reportStatus(taskId,1,"正在执行",reportData)`（`#L88`）→ `reportSubTaskStatus(10)`。
- **停止条件**：`isRunning` 为假 → `TaskStopError("任务已停止")`（`#L116`）；子任务 catch 内 `TaskStopError` 静默 return（`#L94`）。
- **证据**：`service__temu__task__collectProductInfringementDetection.js#L41-L147`。

### 2.10 `generateTaotuTitle` — `TaskAiGenerateTaotuTitleService`（`aiGenerateTaotuTitle.js`）— **卡死项，见 §4.3**

- **结构**：require `#L78-L93`；`doTask` `#L95-L162`；`doSubTask` `#L163-L175`；`generateTaotuTitle` `#L176-L205`；`createExcel` `#L206-L212`；`appendExcel` `#L213-L235`。
- **params.data**：`imageFolderPath`（必填）。服务**自行改写** `params.data.excelFilePath = imageFolderPath + "/生成-" + Date.now() + <残缺后缀>`（`#L105`，见 §5-C4）。
- **流程**：建 Excel（`#L106`）→ `getFolderImages` → `checkTaskAiPoint(taskId, 图片数)`（`#L108`）→ `reportStatus(1,"开始执行",{excelFilePath})`（`#L122`）→
  `pLimit(30)` 子任务 → `addSubTask(1)` → 每张图 `FileApi.uploadS3(path,{width:300,height:300,fit:"inside"})`（`#L183-L186`）→
  `retry(()=>TaskAiApi["generateText"](subTaskId,'',urls), 5, 10000)`（`#L200`）→ `ensureAiTitleGenerated` 规范化（`#L204`，`utils__taskAi.js#L67-L72`）→
  `Mutex` 串行 `appendExcel`（`#L221-L234`）→ `reportSubTaskStatus(10)`。
  > 注意：`doSubTask` `#L174` 引用了一个可读为 `_0x28ec20` 的变量作为图片列表（该行被混淆截断），
  > 实际图片列表来源以 `generateTaotuTitle(subTaskId, ...)` 形参为准（`#L176`）；此点标 §5-C6。
- **状态/产出**：Excel 表头 `['货号','标题','商品ID','英文标题','子目录']`（`#L126`、`#L210`）；行内容由 `appendExcel` 写入
  `[extcode, productName, '', '', '']`（`#L225-L226`）。产物通过 `reportStatus` 的 `data.excelFilePath` 回传（`#L122-L125`），
  但**最终结果不修 `params.reportData`**。
- **停止条件**：`isRunning` 为假 → 子任务 return（`#L130`）；`TaskStopError` 吞掉（`#L144`）；`doSubTask` 前 `isRunning` 否则 `TaskStopError`（`#L168`）。
- **证据**：`service__temu__task__aiGenerateTaotuTitle.js#L95-L235`。

### 2.11 `appealProductRemoved` — `TaskAppealProductRemoved`（`appealProductRemoved.js`）

- **结构**：require `#L78-L90`；`doTask` `#L92-L139`；`doSubTask` `#L140-L153`。
- **params 特殊点**：**账号不是 `buildByTask`**，而是 `TemuAccount["buildByCustom"](params.mallThirdId, params.cookie, params.proxy, params.mallType)`（`#L96`）；
  子任务内部再对 `item`（原始 mall 结构）单独 `buildByTask(item)`（`#L144`）——**一个任务里两个账号**。
- **params.data**：`list[]`（元素含 `mallId/mallName` 与 `products[]{appealId,productId,productName}`，`#L97-L106`）、
  `reasonType`、`reason`（`#L101`）。
- **流程**：扁平化成子任务 → `TaskApi["startTask"](taskId, subTasks)` 并把返回 id 回填（`#L108-L113`）→
  **串行**执行（无 pLimit），每步 `reportSubTaskStatus(1)` → `doSubTask` → `reportSubTaskStatus(10,{message})` →
  `reportStatus(1,"延迟5秒执行下一个")` + `sleep(5000)`（固定 5s，`#L114`、`#L125`）。
- **TemuApi → path**：`product()["page"]({productIds:[productId],skcTopStatus:100,page:1,pageSize:1})` →
  `POST /visage-agent-seller/product/skc/pageQuery`（`#L144-L147`；api `api__temu__product.js#L103-L107`）；
  随后交给 `removeProductByApi(TemuApi, productId, productSkcId)`（`#L152`，模块 `service/temu/removeProduct.js`）。
- **产出语义**：查不到商品 → 子任务 message `"该商品未上架，无需下架"`（视为成功，`#L149`）；无 SKC → `throw "未查询到商品SKC ID"`（`#L151`）。
- **停止条件**：**没有 `isRunning` 检查**（整个 `doTask` 无 `TaskStatusService` 引用，`#L92-L139`）——
  停止只能靠外部 `removeTask` 后本任务自然跑完；`TemuAccountExpireError` 会 `throw` 中断后续（`#L132`）。
- **证据**：`service__temu__task__appealProductRemoved.js#L92-L153`。

### 2.12 `nuclearPrice` — `TaskNuclearPriceService`（`nuclearPrice.js`）

- **结构**：require `#L27-L36`；`doTask` `#L89-L114`；`doNuclearPrice` `#L115-L265`；`getProductNuclearTypeAndPrice` `#L266-L356`。
- **params.data**：`templateProducts[]`（每个 `productId/templateId/templateName/catId/template{productMatchType,productMatchPrefix,productMatchInclude,reductionType,reductionPercent,specMatch,skuMatchType,productSkuSpecProperties,productSkuSpecTableData}`，`#L98`、`#L144-L167`、`#L286-L337`）、`sleepTime||5`（`#L124`）。
- **流程**：逐个模板 → `doNuclearPrice`：页码从 1 起，**`page>50` 直接 return**（`#L127`）→
  `account.type===1 ? nuclearPrice().pageForSemiSupplier(...) : nuclearPrice().page(...)`（`#L132-L135`）→
  货号前缀/包含过滤（`#L145-L166`）→ 每个 `supplierPriceReviewInfoList` 项算价 → 提交 → `addSubTask`。
  没有任何 `pLimit`（串行）。
- **TemuApi → path**：

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L132` | `nuclearPrice()["page"]({pageNum,pageSize:100,removeStatus:0,leafCatIdList,priceReviewStatusList:[1],secondarySelectStatusList:[7]})` | `POST /api/kiana/mms/robin/searchForChainSupplier` | `api__temu__productNuclearPrice.js#L75-L83` |
| `#L132` | `nuclearPrice()["pageForSemiSupplier"](…)` | `POST /api/kiana/mms/robin/searchForSemiSupplier` | `#L88-L96` |
| `#L281` | `nuclearPrice()["getSuggestSupplyPrice"](priceOrderId)`（仅半托） | `POST /api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query` | `#L186-L191` |
| `#L213` | `nuclearPrice()["submitPriceForSemiSupplier"]({itemRequests:[…]})`（仅半托） | `POST /api/kiana/magnus/mms/price/bargain-no-bom/batch` | `#L111-L116` |
| `#L218` | `nuclearPrice()["rejectPrice"](priceOrderId)`（`type===3`） | `POST /api/kiana/mms/magneto/api/price-review-order/no-bom/review` | `#L121-L126` |
| `#L219` | `nuclearPrice()["submitPrice"]({priceOrderId,supplierResult,bargainReasonList,items})` | `POST /api/kiana/mms/magneto/price/bargain-no-bom` | `#L101-L106` |

- **报价决策**（`getProductNuclearTypeAndPrice`）：`suggestSupplyPrice>=acceptPrice` → `type=1` 接受；
  否则 `times<模板次数` → `type=2` 降价（价 = 半托 `supplierPrice - reductionPrice*times`，全托 `supplyPrice - reductionPrice`）；
  否则 `times>=次数 && suggest>=basePrice` → `type=1`；否则 `type=3` 拒绝（`#L339-L354`）。
  规格匹配失败 → `throw "当前商品规格未匹配到对应模板规格，跳过"`（`#L333`，外层 catch 吞掉并 `continue`，`#L175-L178`）。
- **状态/产出**：`params.reportData.{acceptedCount,rejectCount,reductionCount,skipCount}` 按页面累加（`#L255-L259`），
  每页 `reportStatus(taskId,1,"延迟N秒下一页",reportData)`；子任务 `addSubTask({status:10,message:<接受/降价/拒绝核价|跳过>,data})`，
  失败 `status:20 "核价失败：…"`（`#L230-L243`）。
- **停止条件**：`!isRunning` → return（`#L126`）；`page>50` → return（`#L127`）；`dataList.length===0` → `break`（`#L140`）；
  本页无新增项 → `page++` continue（`#L247-L250`）。
- **证据**：`service__temu__task__nuclearPrice.js#L89-L356`。

### 2.13 `openJit` — `TaskOpenJitService`（`openJit.js`）

- **结构**：require `#L70-L79`；`doTask` `#L81-L115`；`loopJit` `#L116-L197`；`loopStock` `#L198-L271`；`doStock` `#L272-L292`。
- **params.data**：`enableJit`、`enableStock`（两个开关，`#L101`、`#L106`）、`templateProducts[]`（用 `catId` 过滤，`#L137`、`#L220`）、
  `stockNum||999`（`#L207`）。`params.reportData` 预置 `{jitCount,jitFailCount,stockCount,stockFailCount}`（`#L94-L100`）。
- **流程**：两个阶段可独立执行：
  - `loopJit`：`nuclearPrice().page({pageNum,pageSize:100,removeStatus:0,secondarySelectStatusList:[10],supplierTodoTypeList:[],leafCatIdList?})`（`#L133-L138`）→
    `product().page({productIds,page:1,pageSize:100,isJitForMms:false})` 交叉确认 SKC 存在（`#L140-L143`、`#L153`）→
    `nuclearPrice().batchJit([{productId,productSkcId}])`（`#L168-L171`）→ `pLimit(3)` 逐条 `addSubTask`（`#L125`、`#L177-L187`）→
    `reportStatus(…,"延迟5秒下一页",reportData)` + `sleep(5000)`（`#L191`）。
  - `loopStock`：`product().page({page,pageSize:100,isJitForMms:true,jitStockQuantitySection:{leftValue:0,rightValue:0},catIds?})`（`#L214-L221`）→
    `doStock`：只挑 `virtualStock===0` 的 SKU 做 `virtualStockDiff = stockNum`（`#L279-L286`）→
    `product().editStock(productId,[{productSkcId,stockUpdateSource:1,skuVirtualStockChangeList}])`（`#L288-L291`）。
- **TemuApi → path**：`nuclearPrice().page` → `/api/kiana/mms/robin/searchForChainSupplier`（`api__temu__productNuclearPrice.js#L75-L83`）；
  `nuclearPrice().batchJit` → `/visage-agent-seller/product/skc/batchOpenJit`（`api__temu__productNuclearPrice.js#L160-L165`）；
  `product().page` → `/visage-agent-seller/product/skc/pageQuery`（`api__temu__product.js#L103-L107`）；
  `product().editStock` → `/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock`（`api__temu__product.js#L255-L263`）。
- **状态/产出**：批量结果用 `handleProductFailedMsgList` 逐项匹配 → `addSubTask(status: 失败?20:10, message: "开通Jit成功/开通Jit失败：…")`（`#L171-L187`）；
  库存修改成功/失败 → `addSubTask(status:10/20)`，返回 0/1 供计数（`#L227-L261`）；
  统计写 `reportData.jitCount/jitFailCount/stockCount/stockFailCount`（`#L188`、`#L265`）；
  全程无商品时 `reportStatus(1,"没有需要开通jit的商品",reportData)`（`#L193`）。
- **停止条件**：`!isRunning` → return（`#L128`、`#L209`）；`dataList.length===0` → `break`（`#L139`）；`pageItems.length===0` → `break`（`#L222`）；
  本页无可处理项 → `page++`（`#L144-L147`、`#L160-L163`、`#L257-L260`）。
- **证据**：`service__temu__task__openJit.js#L81-L292`。

### 2.14 `productConfirm` — `TaskProductConfirmService`（`productConfirm.js`）— **卡死项，见 §4.2**

- **结构**：require `#L70-L79`；`doTask` `#L81-L102`；`loop` `#L103-L169`。
- **params.data**：`sleepTime||5`（`#L112`）。其余无字段。
- **流程**：`TaskApi.startTask(taskId,[])`（`#L89`）→ `params.reportData={}`（`#L91`）→ `loop`：
  `nuclearPrice().page({pageNum,pageSize:50,supplierTodoTypeList:[6]})`（`#L120-L124`，固定筛「待商品确认」）→
  去重 → `nuclearPrice().batchConfirm([{goodsId}])`（`#L142-L145`）→ `pLimit(3)` 逐条 `addSubTask`（`#L112`、`#L151-L159`）→
  `reportStatus(1,"延迟N秒下一页")` + sleep。
- **TemuApi → path**：`nuclearPrice().page` → `/api/kiana/mms/robin/searchForChainSupplier`（`api__temu__productNuclearPrice.js#L75-L83`）；
  `nuclearPrice().batchConfirm` → `POST /bg-brando-mms/goods/batchSupplierConfirm`（`api__temu__productNuclearPrice.js#L147-L152`）。
- **状态/产出**：`batchConfirm` 返回的 `failedDetails[]` 按 `goodsId` 匹配 →
  `addSubTask({status: 失败?20:10, message: "确认商品成功" / "确认商品失败：<errorMsg>", data})`（`#L145-L159`）。**不修 `reportData`**。
- **停止条件**：`!isRunning` → return（`#L114`）；**`page>50` → return（硬上限，`#L115`）**；`dataList.length===0` → `break`（`#L125`）；
  本页去重后为空 → `page++` continue（`#L134-L137`）。
- **证据**：`service__temu__task__productConfirm.js#L81-L169`。

### 2.15 `productPriceAdjust` — `TaskProductPriceAdjustService`（`productPriceAdjust.js`）

- **结构**：require `#L27-L36`；`doTask` `#L89-L113`；`loop` `#L114-L172`。
- **params.data**：`sleepTime||5`、`reason||"无利润"`（`#L120`）。
- **流程**：`reportData.{confirmCount,confirmFailCount}` 预置（`#L99-L103`）→ `loop`：
  `priceAdjust().page({pageInfo:{pageSize:100,pageNo},status:1,quickSearch:[]})`（`#L128-L135`）→
  去重 → `priceAdjust().batchRejectPrice(adjustIds, reason)`（`#L153`）→ `pLimit(3)` `addSubTask`（`#L120`、`#L154-L162`）→
  `reportStatus(1,"延迟N秒下一页",reportData)` + sleep。
- **TemuApi → path**：`priceAdjust().page` → `POST /api/kiana/mms/magneto/price-adjust/page-query`（`api__temu__productPriceAdjust.js#L75-L85`）；
  `priceAdjust().batchRejectPrice` → `POST /api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust`（`api__temu__productPriceAdjust.js#L90-L95`）。
- **状态/产出**：`addSubTask({status:10,message:"拒绝调价成功",data})`——**成功分支里 `_0xf3a4a6` 被硬编码为 `false`，
  所以失败的 20 分支实际不可达**（`#L156-L158`）；`reportData.confirmCount/confirmFailCount` 声明了但**无自增代码**（`#L102-L103`、`#L163-L166`）。
- **停止条件**：`!isRunning` → return（`#L122`）；**`page>50` → return（`#L123`）**；`list.length===0` → `break`（`#L136`）；
  本页去重后为空 → `page++`（`#L145-L148`）。
- **证据**：`service__temu__task__productPriceAdjust.js#L89-L172`。

### 2.16 `propertyTodo` — `TaskPropertyTodoService`（`propertyTodo.js`）

- **结构**：require `#L19-L25`；`doTask` `#L35-L60`；`doPropertyTodo` `#L61-L162`。
- **params.data**：`templateProducts[]`（必填，用 `productId` 与 `template.product.catId`，`#L44`、`#L65-L77`）。
- **流程**：`startTask(taskId,[])`（`#L43`）→ `reportData={}`（`#L45`）→ 逐模板：
  1. `product()["info"](templateProductId)`，为空 → `throw "商品模板已被删除"`（`#L65-L66`）。
  2. 先用 `propertyTodo().pageQuery({page:1,pageSize:20,productIds:[模板商品],propAdjustTypes:[1]})` **自检**，
     有结果 → `throw "模板商品属性不完善"`（`#L67-L71`）。
  3. 主循环（`page` 从 1，**`page>=1000` 才 break**，`#L160`）：按 `catIds:[模板类目]` + `propAdjustTypes:[1]` 翻页（`#L76-L79`）→
     对每条待办 `product().info(待办商品)` 取模板属性值 → 只挑模板里**能补上**的 `refPid` →
     `propertyTodo().editProperty({productId,productProperties,editScene:1})`（`#L132-L134`）。
- **TemuApi → path**：`propertyTodo().pageQuery` → `POST /visage-agent-seller/product/prop/adjust/task/pageQuery`（`api__temu__propertyTodo.js#L78-L85`）；
  `propertyTodo().editProperty` → `POST /visage-agent-seller/product/property/edit`（`api__temu__propertyTodo.js#L93-L98`）；
  `product().info` → `POST /visage-agent-seller/product/query`（`api__temu__product.js#L126-L132`）。
- **状态/产出**：`addSubTask({status:10,message:"提交成功",data:{productId,productName}})`（`#L135-L140`）；
  失败 `status:20 "处理失败: …"`（`#L143-L148`）。跳过条件（都不写子任务）：`requiredNotFilledInProperties` 为空（`#L97`）、
  有属性在模板里找不到值（`#L117-L124`）、**没有可补的属性**（`#L125-L131`）、商品查不到（`#L92-L95`）。
- **停止条件**：`!isRunning` → `break`（`#L74`、`#L86`）；`page>=1000`（`#L160`）；`pageItems.length===0` → `break`（`#L84`）；
  连续 3 次异常 → `throw "重试多次失败：…"`（`#L157-L158`）；`TemRequestFrequentError` → sleep 60s 后重试（`#L156`）。
- **证据**：`service__temu__task__propertyTodo.js#L35-L162`。

### 2.17 `propertyConfirm` — `TaskPropertyConfirmService`（`propertyConfirm.js`）

- **结构**：常量 `#L79-L82`；`doTask` `#L84-L108`；`loop` `#L109-L144`；`handleTaskInfo` `#L145-L181`；
  `buildConfirmParams` `#L182-L217`；`getPropertyKey` `#L218-L224`；`getTemplateCatIds` `#L225-L231`；`getUnsupportedPropAdjustType` `#L232-L243`。
- **常量**：`PROPERTY_ADJUST_TYPES=[201,200,300]`、`SUPPORTED_CONFIRM_TYPE=201`、
  `PROPERTY_ADJUST_TYPE_NAMES={200:"系统属性有变更",201:"与系统推荐不符",300:"平台推荐"}`、`DEFAULT_SLEEP_TIME=5`（`#L79-L82`）。
- **params.data**：`sleepTime||5`（`#L113`）、`confirmType ∈ {"confirm","reject"}`（**必填，否则 `throw "属性确认任务参数 confirmType 异常"`**，`#L115`）、
  `templateProducts[]`（用 `template.product.catId` 过滤；给了模板却解析不出类目 → `throw "指定模板商品未包含有效类目，无法执行属性确认任务"`，`#L116`）。
- **流程**：`loop`：`propertyTodo().pageQuery({page,propAdjustTypes:[201,200,300],catIds?})`（`#L119-L124`）→
  **只要遇到非 201 的待办类型就整任务抛错** `"暂未适配属性待办类型 <type>（<名称>）"`（`#L130-L131`、`#L232-L243`）→
  按 `productId:propAdjustType` 去重 → `handleTaskInfo`：`confirm` 走 `editProperty(buildConfirmParams(...))`（要求返回 `success===true`，否则用 `errorMsg` 抛错）
  ；`reject` 走 `reject({productId,propAdjustType})`（`#L145-L168`）。
- **TemuApi → path**：`propertyTodo().pageQuery` → `/visage-agent-seller/product/prop/adjust/task/pageQuery`；
  `propertyTodo().editProperty` → `/visage-agent-seller/product/property/edit`；
  `propertyTodo().reject` → `/visage-agent-seller/product/prop/adjust/task/reject`（`api__temu__propertyTodo.js#L103-L108`）。
- **状态/产出**：成功 `addSubTask({status:10,message:"确认属性调整成功"/"拒绝属性调整成功",data:{productId,productName,propAdjustType,confirmType,goodsCommitId?}})`（`#L165-L168`）；
  失败 `status:20 "…属性调整失败：<msg>"`（`#L176-L179`）；每轮 `reportStatus(taskId,1,"延迟N秒继续查询属性确认待办",reportData)`（`#L142`）。
- **提交体（confirm）**：`{productId, editScene:3, productProperties:(模板属性用 afterProperty 覆盖), propAdjustTypes:[type], propAdjustTypeToRefPidMap}`（`#L189-L216`）；
  无可替换属性 → `throw "属性调整类型 <t> 缺少可确认的替换属性"`（`#L201`）。
- **停止条件**：`!isRunning` → return（`#L118`、`#L136`）；`pageItems.length===0` → **return（整任务结束）**（`#L129`）；
  本页无新项 → `page++`（`#L142`）。
- **证据**：`service__temu__task__propertyConfirm.js#L79-L243`。

### 2.18 `compliance` — `TaskComplianceService`（`compliance.js`）

- **结构**：常量 `#L84`（`RECENT_PRODUCT_CACHE_SIZE=1000`、`MAX_PAGE_DRAIN_ROUNDS=20`）；静态缓存 `#L86`；
  `doTask` `#L87-L129`；`doCompliance` `#L218-L315`；`doLivePhoto` `#L316-L413`；`doQualification` `#L414-L517`；
  辅助 `toSpecNames` `#L130-L136`、`fetchTemplateSpecNames` `#L137-L143`、`initProductPageMap` `#L144-L158`、
  `getProductPageItem` `#L159-L165`、`isSpecMatched` `#L166-L177`、`normalizePaginationConfig` `#L178-L196`、
  `createRecentProductTracker` `#L197-L217`。
- **params.data**：`templateProducts[]`（用 `productId`、`catId`，`#L102`、`#L240`）、`matchType`（`!=="category"` 时按「模板商品 SKU 规格名集合」过滤，`#L107`、`#L172`）、
  `compliance{enable,start_page,end_page,page_size,task_status_list,rapid_screen_type_list}`（`#L108`、`#L225-L244`）、
  `livePhoto{enable,start_page,end_page,page_size,check_type_status_list}`（`#L113`、`#L323-L342`）、
  `qualification{enable,start_page,end_page,page_size,upload_status_list}`（`#L118`、`#L421-L440`）。
  分页钳制：`start_page`/`end_page`/`page_size ∈ {10,20,50}`，非法回落到 `1/1000/10`（`#L187-L195`）。
- **流程**：对每个模板商品，按三个 enable 开关分别执行三条独立子流程；每条自带「翻页 + 同页排空」双循环：
  当页有新增处理数且排空轮次 `<MAX_PAGE_DRAIN_ROUNDS` → 原地重试同页，否则 `page++`（`#L291-L302`、`#L389-L400`、`#L493-L504`）。
- **TemuApi → path**：

| 子流程 | 调用点 | 方法 | path | api 证据 |
|---|---|---|---|---|
| compliance | `#L228`/`#L156` | `compliance()["pageInfo"](productId)`（内部 = `page({spu_id_list:[id]})` 取 `data[0]`） | `POST /ms/bg-flux-ms/compliance_property/page_query` | `api__temu__productCompliance.js#L99-L105`、`#L83-L91` |
| compliance | `#L230`/`#L159` | `compliance()["detail"](goods_id,spu_id,wait_task_dtolist)` | `POST /ms/bg-flux-ms/compliance_property/query_detail` | `api__temu__productCompliance.js#L109-L114` |
| compliance | `#L245` | `compliance()["page"]({cat_ids,page_num,page_size,task_status_list?,rapid_screen_type_list?})` | 同上 `page_query` | `#L83-L91` |
| compliance | `#L272` | `compliance()["updateByTemplate"](detail, item)` | `POST /ms/bg-flux-ms/compliance_property/edit_compliance` | `#L122-L141` |
| livePhoto | `#L326`/`#L344` | `livePhoto()["pageInfo"]` / `["page"]({cate_id_list,page,page_size,goods_status_list:[1,2,4,3],check_type_status_list?})` | `POST /api/flash/real_picture/list` | `api__temu__productLivePhoto.js#L99-L105`、`#L83-L91` |
| livePhoto | `#L369` | `livePhoto()["updateByTemplate"]` | `POST /api/flash/real_picture/upload_new` | `#L109-L115` |
| qualification | `#L424`/`#L440` | `qualification()["pageInfo"]` / `["page"]({cat_ids,page,page_size,upload_status_list?})` | `POST /mms/arbok/product_cert/query/list` | `api__temu__productQualification.js#L91-L97`、`#L75-L83` |
| qualification | `#L474` | `qualification()["updateByTemplate"]` → 内部 `certDetail`+`doUpdateByTemplate` | `POST /mms/arbok/product_cert/query/detail`、`POST /bg-lich-mms/cert/product/upload` | `api__temu__productQualification.js#L101-L106`、`#L114-L140`+`#L145` |
| 规格缓存 | `#L151`/`#L195` | `product()["page"]({page:1,pageSize:N,productIds})` | `POST /visage-agent-seller/product/skc/pageQuery` | `api__temu__product.js#L103-L107` |
| 模板规格 | `#L141` | `product()["pageByProductId"](productId)` | 同 `skc/pageQuery` | `api__temu__product.js#L113-L117` |

- **并发**：compliance `pLimit(3)`（`#L232`）；livePhoto `pLimit(1)`（`#L330`）；qualification `pLimit(1)`（`#L428`）。
  阈值/节流：compliance 同页排空后 sleep **5000ms**（`#L298`）；livePhoto 每条子任务后 sleep **10000ms**（`#L381`）、页间 sleep 3000ms（`#L396`）；
  qualification 页间 sleep 3000ms（`#L500`）。
- **状态/产出**：每条子流程都 `TaskApi["addSubTask"](taskId,{status:1,message:"<合规|实拍图|资质上传>执行中",data:{productId,productName}})` 再 `reportSubTaskStatus(id,10|20)`（`#L264-L283`、`#L361-L380`、`#L466-L485`）；
  `reportData.complianceTotal / livePhotoTotal / qualificationTotal` 首次取接口 `total` 并累加（`#L247`、`#L344`、`#L442`）；
  `reportStatus(taskId,1,"正在执行<合规|实拍图|资质上传>")`（同上）。去重用 `createRecentProductTracker()`（LRU 1000，`#L197-L216`）。
- **停止条件**：`!isRunning` → `break`（`#L235`、`#L333`、`#L431`）；`data/items/product_with_cert_list` 为空 → `break`（`#L249`、`#L346`、`#L444-L447`）；
  单个子流程内连续 3 次异常 → `throw "重试多次失败：…"`（`#L312`、`#L410`、`#L514`）；`TemRequestFrequentError` → sleep 60s 后 `continue`（`#L307-L310`、`#L405-L408`、`#L509-L512`）；
  `TemuAccountExpireError` 直接上抛（同上）。
- **证据**：`service__temu__task__compliance.js#L84-L517`。

### 2.19 `orderCompliance` — `TaskOrderComplianceService`（`orderCompliance.js`）

- **结构**：require `#L19-L25`；静态缓存 `TaskOrderComplianceService._cache` `#L35-L37`；`doTask` `#L38-L82`；
  `doSubTask` `#L83-L145`；`doCompliance` `#L146-L162`；`doLivePhoto` `#L163-L176`；`doQualification` `#L177-L190`；
  `toSpecNames` `#L191-L197`；`matchTemplate` `#L198-L212`。
- **params.data**：`list[]`（元素 `{mallId,mallName,featureId,feature{templateProducts[]},products[]{productId,productName,orderId}}`，`#L43-L50`、`#L88-L89`）。
- **流程**：扁平化成子任务 → **`TaskApi["startTask"](taskId, subTasks)` 并回填 id**（`#L54-L59`）→ `_cache` 清空（`#L60-L62`）→
  **串行**逐子任务；每个子任务做三段（合规 → 实拍图 → 资质上传），每段前都 `reportSubTaskStatus(id,1,{message:"正在执行XXX上传"})`：
  1. `product().pageByProductId(被处理商品)`（`#L94`）→ `matchTemplate` 用模板商品的 SKU 规格名集合匹配（`#L96`、`#L198-L212`），
     匹配不到 → 日志后 **return（该子任务仍被外层记为 10「执行完成」）**（`#L97-L103`、`#L65-L68`）。
  2. 三段分别：`compliance()/livePhoto()/qualification()` 先 `pageInfo(被处理商品)`，
     再对**模板商品** `pageInfo`（带 `_cache` 去重）+ `detail`（仅合规）→ `updateByTemplate(模板侧, 被处理侧)`（`#L152-L161`、`#L167-L175`、`#L181-L189`）。
  3. 模板商品被删（`not_edit`）→ `throw "模板商品已被删除"`（`#L158`）。
- **TemuApi → path**：同 2.18 的三组路径（`skc/pageQuery`、`compliance_property/*`、`real_picture/*`、`product_cert/*`）。
- **状态/产出**：子任务成功 → `reportSubTaskStatus(id,10,"执行完成")`（`#L65-L68`）；失败 → `reportSubTaskStatus(id,20, e.message)`（`#L70-L74`）；
  **合规失败会 rethrow（中断该子任务后续两段）**（`#L113-L117`），实拍图失败同样 rethrow（`#L127-L131`），
  **资质上传失败被吞掉（只记日志）**（`#L141-L144`）。无 `reportStatus` 进度、无 `reportData`。
- **停止条件**：**无 `TaskStatusService` 引用**（`#L38-L212` 内没有 `isRunning`）→ 不支持中途停止；`TemuAccountExpireError` → 上抛（`#L75`、`#L115`、`#L129`、`#L143`）。
- **证据**：`service__temu__task__orderCompliance.js#L35-L212`。

### 2.20 `orderCutout` — `TaskOrderCutoutService`（`orderCutout.js`）— **AI 出图族，见 §4.3**

- **结构**：require `#L78-L84`；`doTask` `#L86-L150`；`doSubTask` `#L151-L204`；`getImageName` `#L205-L214`。
- **params.data**：`outputDir`（必填）、`list[]`（元素 `{orderId,name,url,productId,productName,mallId,mallName}`，`#L99`、`#L102-L109`）、
  `outputNum||1`（`#L162`）、`nameRuleStartNumber||1`（`#L100`）、`nameRulePrefix`/`nameRulePaddingDigits`（`#L210-L212`）。
- **流程**：组装子任务（`imagePath = resolve(outputDir, list[i].name)`，`imageUrl = list[i].url`）→
  **`TaskApi["startTask"](taskId, subTasks)` + 回填 id**（`#L114-L119`）→ `pLimit(200)` 并发（`#L120`）→
  `reportSubTaskStatus(1)` → `doSubTask` → `reportSubTaskStatus(10,{data})`。
- **调用**：`TaskAiApi["generateImage"](subTaskId, [imageUrl], outputNum)`（`#L165`）→ `POST /temu/task_ai/generate_image`（`api__server__taskAi.js#L75-L77`）；
  结果 `fetch(url)` 落盘 `.png`（`#L188-L189`），多张时后缀 `-<index>`（`#L184-L186`）。
- **状态/产出**：`data.outputImagePaths` 回写并随 `reportSubTaskStatus(10)` 上报（`#L128-L131`）。
- **失败口径**：`UnRetryError` → `"生成图片失败: …"`，否则 `"生成图片请求失败，请稍后重试: …"`（`#L172-L173`）；下载失败 → `"获取图片数据失败"`（`#L196`）。
- **停止条件**：`isRunning` 为假 → `TaskStopError("任务已停止")`（`#L156`）；子任务 catch 内 `TaskStopError` return（`#L134`）。
- **证据**：`service__temu__task__orderCutout.js#L86-L214`。

### 2.21 `editExpectDelivery` — `TaskEditExpectDeliveryService`（`editExpectDelivery.js`）

- **结构**：require `#L30-L36`；`doTask` `#L89-L98`；`loop` `#L99-L152`。
- **params.data**：`sleepTime||5`（`#L107`）、`area`（期望发货区域值，`#L107`，默认 = `0xcf*0x13+-0x4f9+-0xa63` = **1**）；另有 `params.scope`（注意在 `params` 上、不在 `data` 内，`#L122`）。
- **流程**：`TaskApi.startTask(taskId,[])`（`#L91`）→ `loop`：`sale().pageExpectDeliveryProducts({pageNumber,pageSize:100})`（`#L114-L118`）→
  `scope==="not_set"` 时只保留 `expectReceiveAreaConfigType ∈ {3,-1}`（`#L122`）→ 去重 → `sale().updateExpectDeliveryProducts(area, skcIds)`（`#L135`）。
- **TemuApi → path**：`sale().pageExpectDeliveryProducts` → `POST /mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig`（`api__temu__sale.js#L90-L98`）；
  `sale().updateExpectDeliveryProducts` → `POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea`（`api__temu__sale.js#L103-L108`）。
- **状态/产出**：`addSubTasks(status:10 "修改期望发货地址成功" / status:20 "修改期望发货地址失败: …")`（`#L135-L148`）；
  `reportStatus(taskId,1,"延迟N秒下一页")`（`#L149`）；结束打印 `"修改期望发货地址执行完成"`（`#L150-L152`）。
- **停止条件**：`!isRunning` → return（`#L104`）；`items.length===0` → `break`（`#L119`）；
  本页无可处理项 → `page++` continue（`#L130-L133`）。
- **证据**：`service__temu__task__editExpectDelivery.js#L89-L152`。

### 2.22 `closeJit` — `TaskCloseJitService`（`closeJit.js`）

- **结构**：require `#L78-L87`；`doTask` `#L89-L154`；`loopCloseJit` `#L155-L197`；`selectCloseJitByProducts` `#L198-L205`；
  `getCloseJitSubTasks` `#L206-L225`；`batchCloseJit` `#L226-L248`；`loopChangePrice` `#L249-L286`；
  `selectChangePriceByProducts` `#L287-L294`；`buildProductSubTasks` `#L295-L301`；`batchChangePrice` `#L302-L319`；
  `doChangePrice` `#L320-L344`；`calcPrice` `#L345-L356`。
- **params.data**：`products||[]`、`selectMode||"all"`（`"product"` 手选 / `"category"` 按品类 / 其它=全量，`#L107`、`#L113-L129`、`#L132-L148`）、
  `changePrice`、`closeJit`（两个动作开关，`#L112`、`#L131`）、`changeType||1`（1=按百分比，2=按绝对额，`#L257`、`#L351-L353`）、
  `changeValue`（`#L257`）、`sleepTime||5`（`#L161`、`#L257`）、`templateProducts[].catId`（`#L123`、`#L142`）。
- **params.reportData 预置**：`{changePriceCount,changePriceFailCount,closeJitCount,closeJitFailCount}`（`#L108-L110`）。
- **流程（关闭 JIT）**：`loopCloseJit`：`product().page({page,pageSize:50,isJitForMms:true,...catIds?})`（`#L168-L172`）→
  `getCloseJitSubTasks` 对候选 SKC 调 `nuclearPrice().page({pageNum:1,pageSize:50,removeStatus:0,jitStatus:1,supplierTodoTypeList:[],productSkcIdList})`，
  只保留 `closeJitStatus===0 && applyJitStatus===3`（`#L210-L224`）→ `batchCloseJit` 按 **50 一批** 调
  `nuclearPrice().batchCloseJit(skcIds)`（`#L231-L239`）→ `reportStatus(…,reportData)` + sleep。
- **流程（发起调价）**：`loopChangePrice`：`product().page({page,pageSize:100,isJitForMms:true,...catIds?})`（`#L264-L268`）→
  `doChangePrice`：`priceAdjust().batchQueryPrice(params.mallThirdId, productIds)`（`#L324`）→ 过滤 `forbid!==true` 的 SKU、
  用 `calcPrice(changeType,changeValue,originSupplyPrice)` 算目标价 → `priceAdjust().batchAdjust({adjustReason:1,adjustItems,operateSource:30})`（`#L338-L343`）。
- **TemuApi → path**：

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L172`/`#L268` | `product().page(...)` | `POST /visage-agent-seller/product/skc/pageQuery` | `api__temu__product.js#L103-L107` |
| `#L210` | `nuclearPrice().page(...)` | `POST /api/kiana/mms/robin/searchForChainSupplier` | `api__temu__productNuclearPrice.js#L75-L83` |
| `#L236` | `nuclearPrice().batchCloseJit(skcIds)` | `POST /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit` | `api__temu__productNuclearPrice.js#L173-L178` |
| `#L324` | `priceAdjust().batchQueryPrice(mallThirdId, productIds)` | `POST /api/kiana/mms/magneto/price-adjust/product-adjust-query` | `api__temu__productPriceAdjust.js#L106-L111` |
| `#L343` | `priceAdjust().batchAdjust(payload)` | `POST /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice` | `api__temu__productPriceAdjust.js#L122-L127` |

- **状态/产出**：`batchCloseJit` 成功 `addSubTasks(status:10,"关闭jit成功")` 且 `reportData.closeJitCount+=n`；失败 `status:20` + `closeJitFailCount+=n`（`#L236-L246`）；
  `batchChangePrice` 成功 `addSubTasks(status:10,"发起调价成功")` + `changePriceCount+=n`，失败 `status:20` + `changePriceFailCount+=n`（`#L308-L318`）；
  手选模式下额外 `reportStatus(1,"执行中",reportData)`（`#L204`、`#L293`）。
- **价格公式**：`changeType===1` → `price * (value/100)`；`===2` → `price - value*100`；其它 `throw "不支持的核价类型"`（`#L350-L355`）。
- **停止条件**：`!isRunning` → return（`#L163`、`#L259`）；`pageItems/dataList.length===0` → `break`（`#L173`、`#L269`）；
  抓不到可处理项 → `page++`（`#L182-L190`、`#L276-L279`）；**`TemuAccountExpireError` 只记日志不中断**（`#L116`、`#L126`、`#L135`、`#L145`）。
- **证据**：`service__temu__task__closeJit.js#L89-L356`。

### 2.23 `removedNoSales` — `TaskOpenJitService`（`removedNoSales.js`，类名与文件不符）

- **结构**：require `#L19-L31`；`doTask` `#L92-L104`；`loop` `#L105-L120`；`loopFullManaged` `#L121-L201`；
  `loopHalfManaged` `#L202-L246`；`removeFullManagedSkcBySales` `#L247-L310`；`removeFullManagedProduct` `#L311-L358`；
  `querySales` `#L359-L365`；`getAddedToSiteTime` `#L366-L379`；`isAddedToSiteLongEnough` `#L380-L386`；`removeProduct` `#L387-L396`。
- **params.data**：`sleepTime||10`（`#L109`）、`removeLimit||100000`（下架数量上限，`#L109`）、`noSalesDays||30`（7 或 30，`#L109`、`#L192`）、
  `templateProducts[].catId`（类目过滤，`#L109`、`#L135`、`#L211`）。
- **流程**：按 `account.type` 二分（`#L113-L118`）：
  - **全托**（`type!==1`）`loopFullManaged`：先 `product().page({pageSize:100,skcTopStatus:100,...catIds})` 取 `total` **倒序翻页**（`#L136-L155`）；
    逐商品 `sale().listOverall({isLack:0,pageNo:1,pageSize:100,productSkcIdList})` 查销量（`#L359-L364`）；
    7 天/30 天销量为 0 → 命中（`#L192-L197`）→ `removeFullManagedSkcBySales`：
    再次 `product().page({productIds:[id]})` 校验 `skcTopStatus===100`（`#L260-L277`）→
    `nuclearPrice().page({pageNum:1,pageSize:1,productSkcIdList})` 取 `statusTime.addedToSiteTime`（`#L370-L378`）→
    满 `noSalesDays` 天（`#L380-L386`）→ `removeProductByApi(TemuApi, productId, productSkcId)`（`#L395`）。
    每个商品处理完 `finally sleep(5000)`（`#L307-L309`）。
  - **半托**（`type===1`）`loopHalfManaged`：`flowAnalysis().halfManagedList({pageSize:100,pageNumber,timeDimension: noSalesDays===7?4:5,sortMode:1,sortType:6,catIdList?})`（`#L209`、`#L218-L223`）；
    `orderPayOrderNum!==0` → **整任务 break**（`#L231-L234`）；命中 → `removeFullManagedProduct`（`#L235-L238`）。
- **TemuApi → path**：`product().page`/`pageByProductId` → `/visage-agent-seller/product/skc/pageQuery`（`api__temu__product.js#L103-L107`、`#L113-L117`）；
  `sale().listOverall` → `/mms/venom/api/supplier/sales/management/listOverall`（`api__temu__sale.js#L116-L124`）；
  `nuclearPrice().page` → `/api/kiana/mms/robin/searchForChainSupplier`（`api__temu__productNuclearPrice.js#L75-L83`）；
  `flowAnalysis().halfManagedList` → `/api/flow/analysis/list`（`api__temu__flowAnalysis.js#L98-L105`）；
  下架动作统一走 `removeProductByApi`（`service/temu/removeProduct.js`，被 `#L29-L31` require）。
- **状态/产出**：本地计数器 `{removedSuccessCount,removedFailCount}`（`#L109-L112`）+ 日志；子任务状态用
  `addSubTask({message:"开始执行",status:1,data})` / `reportSubTaskStatus(id,10|20,{message})`（`#L256-L259`、`#L294-L304`、`#L326-L329`、`#L346-L355`）；
  达到上限 → 返回文案 `"执行完成，达到下架数量限制数"`（`#L177`、`#L230`）。
- **停止条件**：`!isRunning` → return（`#L148-L151`、`#L213-L216`）；全托倒序页处理完 → return（`#L144-L147`）；
  连续 2 次空页 → return（`#L158-L166`）；半托列表空 → return（`#L225-L228`）；半托处理完 total → return（`#L240-L243`）；
  达到 `removeLimit` → return（`#L177`、`#L230`）。**注意：本服务没有 `pLimit`，全托/半托都是串行 + 固定 sleep。**
- **证据**：`service__temu__task__removedNoSales.js#L91-L398`。

### 2.24 `suitProperty` — `TaskSuitPropertyService`（`suitProperty.js`）

- **结构**：require `#L78-L90`；`doTask` `#L92-L103`；`loop` `#L104-L182`；静态缓存 `#L183`；
  `initProductPageMap` `#L184-L210`；`fetchTemplateProduct` `#L211-L222`；`getProductPageItem` `#L223-L229`；
  `getList` `#L230-L236`；`submitNewFlow` `#L237-L283`；`pollingForChaosId` `#L284-L306`；`mergeSkuItemsFromDetail` `#L307-L352`。
- **params.data**：`sleepTime||5`（`#L108`）、`templateProducts[]`（元素 `template{source,productId,productSkuId,customsSkuItemList,properties,accessoryDetailDTOList}`，`#L108-L114`、`#L241-L255`）。
- **流程**：逐模板：`template.source` 为空 → `throw "由于官方调整，当前清关属性模板已无法使用，请重新添加后再试"`（`#L111`）→
  `fetchTemplateProduct(template.productId)`（`#L112`、`#L217-L221`）→ 翻页 `suitProperty().newQueryList({page,pageSize:25,maintainStatus:1,isCustomsSuit: 有 customsSkuItemList?1:2})`（`#L112-L126`）→
  三重匹配（catId、模板 SKU 集合、单 SKU 规格集合，`#L137-L151`）→ `submitNewFlow` →
  `packingListDetail({productId,productSkuId})` 判 `directSubmit`（`#L241-L247`）→
  `packingListEdit({productId,productSkuId,accessoryDetailDTOList},2)`（`#L248-L251`）→
  非 directSubmit 时 `pollingForChaosId`（最多 **10** 次、每次 sleep **2000ms**，`#L284-L305`）→
  `suitDetail({chaosIdList})` + `mergeSkuItemsFromDetail`（`#L258-L268`）→ `newBatchEdit({chaosIdList,customsSkuItemList|properties,...})`（`#L276`）。
- **TemuApi → path**（全部 L1，`withGlobalBaseUrl`）：

| 调用点 | 方法 | path | api 证据 |
|---|---|---|---|
| `#L123` | `suitProperty().newQueryList(payload)` | `POST /themis/seller/suit_property/new_query_list` | `api__temu__suitProperty.js#L50-L57` |
| `#L241` | `suitProperty().packingListDetail(...)` | `POST /themis/seller/sku_accessory_list/packing_list_detail` | `#L85-L90` |
| `#L248` | `suitProperty().packingListEdit(...)`（retry 2 次） | `POST /themis/seller/sku_accessory_list/packing_list_edit` | `#L95-L100` |
| `#L258` | `suitProperty().suitDetail({chaosIdList})` | `POST /themis/seller/suit_property/suit_detail` | `#L105-L110` |
| `#L292` | `suitProperty().pollingTodoInfo({pollingCount,batchEdit:false,...})` | `POST /themis/seller/sku_accessory_list/polling_todo_info` | `#L115-L120` |
| `#L276` | `suitProperty().newBatchEdit(payload)`（retry 2 次） | `POST /themis/seller/suit_property/new_batch_edit` | `#L125-L130` |
| `#L195`/`#L217` | `product().page({page:1,pageSize:N,productIds})` | `POST /visage-agent-seller/product/skc/pageQuery` | `api__temu__product.js#L103-L107` |

- **状态/产出**：成功 `addSubTask({status:10,message:"执行成功",data:{productId,productSkuId,productName}})`（`#L155-L160`）；
  失败 `status:20 "执行失败: …"`（`#L166-L171`）；每页 `reportStatus(taskId,1,"延迟N秒",{page})`（`#L176-L179`）；
  单条成功后 `sleep(5000)`（`#L160`）。`newBatchEdit` 返回 `failNum>0` → `throw "<skuId> 维护属性失败"`（`#L281`）。
- **停止条件**：`!isRunning` → return（`#L122`）；`items.length===0 || page>totalPage` → `break`（`#L131`）；
  本页处理数为 0 → `page++`（`#L179`）；轮询 10 次仍 `needPolling` → `throw "等待提交结果失败：轮询超过 10 次"`（`#L305`）；
  疑似已维护完成 → `throw "SKUID <id>，疑似已维护完成"`（`#L254`）。
- **证据**：`service__temu__task__suitProperty.js#L78-L352`。

### 2.25 `publish` — `TaskPublishService`（`publish.js`）— **卡死项，见 §4.2**

- **结构**：常量 `#L39`（`IMAGE_UPLOAD_CONCURRENCY=3`、`EXCEL_READ_MAX_ATTEMPTS=3`、`EXCEL_READ_RETRY_INTERVAL=500`、
  `EXCEL_FILE_ACCESS_ERROR_CODES={EBUSY,EACCES,EPERM}`）；错误工厂 `#L91-L103`；`doTask` `#L105-L215`；
  `doSubTask` `#L216-L249`；`parseExcel` `#L250-L300`；`validExcel` `#L301-L321`；`readExcelWorkbook` `#L322-L348`；
  `updateExcelProductId` `#L349-L380`；`addFailureRow` `#L381-L394`；`getFailureMessage` `#L395-L402`；
  `exportFailureRows` `#L403-L425`；`publish` `#L426-L507`；**类内 `buildProductRequestByProductTemplate` `#L508-L643`（未见调用点）**；
  `batchUploadImage` `#L645-L715`。
- **params 字段**：`taskId/accountId/mallThirdId/cookie/proxy/mallType`（信封）+ `params.data`：
  `productId`（模板商品 ID，必填，`#L120`）、`excelFilePath`（**必须是 `.xlsx`**，`#L121-L123`）、
  `imageFolderPath`（必填，`#L127`）、`productSkuSpecList`（**必填，服务用它 + 模板商品构建发布体**，`#L129`）。
- **流程**：
  1. 文件占用三连检查（`isFileLockedSync` + `readExcelWorkbook` 的 EBUSY/EACCES/EPERM 重试 3×500ms）→
     `validExcel` 要求表头含 `货号`/`商品ID`/`标题`（`#L124-L126`、`#L313-L316`）。
  2. `parseExcel`：把每行映射为 `{excelIndex, productName, productId, extCode, enProductName, subFolderName, imageFolderPath, error}`，
     并校验「标题非空 / 货号非空 / `imageFolderPath/{子目录?}/{货号}` 目录存在」（`#L282-L292`）；出错行直接进 `status:20` 队列（`#L136-L143`）。
  3. 空队列 → 返回 `{message:"没有商品需要发布"}`（`#L144-L150`）。
  4. `TaskApi["startTask"](taskId,[])`（`#L154`）→ `pLimit(2)` 并发逐行（`#L157`）：
     `addSubTask(status:0)` → `doSubTask` → `publish()`；
     **一旦出现 `AccountExpireError` 就缓存到 `_0x56d497`，后续所有子任务直接抛该错误（快速失败）**（`#L165-L168`）。
  5. `publish()`：`batchUploadImage`（只取前 10 张，`#L660`）→ 组装 `productSkuSpecTableData`
     （SKU 图按 `imageIndex-1` 取 URL、`extCode` 拼接并截断 22 字符，`#L452-L465`）→
     `ProductPublishTemplateUtil["buildProductRequestByProductTemplate"](TemuApi, TemuApi, templateProductId, payload, templateData)`（`#L475`）→
     `product().create(body)`（`#L485`）；失败时若「系统异常」或 `responseBodyTimeout` → 文案改写为
     `"发布异常，请核实商品是否发布成功，避免重复发布"`；`hasResponse` 为真 → 追加 `product().draftSave(body)` 保存草稿（`#L487-L503`）。
  6. 成功后 `updateExcelProductId`（回写源 Excel 的商品ID 列，`Mutex` 串行、`retry(…,3)`），
     回写失败 → `throw "商品已创建，商品ID=<id>，但写入源文件失败：…"`（`#L239-L248`）。
  7. `finally` 导出失败行到 `{源文件名}_发布失败_{UTC时间戳}.xlsx`（新增列「发布失败原因」，sheet 名 `…_发布失败`，`#L403-L425`），
     返回 `{message:"全部执行完成，失败商品已导出：<path>", data:{failureExcelPath}}` 或 `"全部执行完成"`（`#L204-L214`）。
- **L1/L2' 调用 → path**：
  | 调用点 | 方法 | path | 证据 |
  |---|---|---|---|
  | `#L485` | `product()["create"](body)` | `POST /visage-agent-seller/product/add` | `api__temu__product.js#L163-L167` |
  | `#L494` | `product()["draftSave"](body)` | `POST /visage-agent-seller/product/draft/save` | `api__temu__product.js#L146-L154` |
  | `#L664` | `material()["createUploadTask"](paths)` | `POST /phoenix-mms/material/create` | `api__temu__material.js#L87-L102` |
  | `#L668` | `material()["findById"](ids)` | `POST /phoenix-mms/material/pageQuery` | `api__temu__material.js#L165-L170` |
  | `#L690` | `material()["uploadProductImage"](path)` | `POST /api/galerie/v3/store_image?sdk_version=js-0.0.49&tag_name=product-material-tag`（先 `POST /general_auth/get_signature?...`） | `api__temu__material.js#L134-L144`、`#L117-L127` |
  | `#L690` | `material()["editProductImage"]({id,materialName,materialType:1,uploadStatus:3,url})` | `POST /phoenix-mms/material/edit` | `api__temu__material.js#L149-L157` |
  | `buildProductRequestByProductTemplate` | `material()["querySuggestSkcColorImage"]` / `["imageCrop"]`、`product()["draftAdd"]` | `/visage-agent-seller/product/image/querySuggestSkcColorImage`、`/temu-avi/image-crop`、`/visage-agent-seller/product/draft/add` | `api__temu__material.js#L199-L204`、`#L181-L186`；`api__temu__product.js#L90-L94` |
- **并发/重试**：外层 `pLimit(2)`（`#L157`）；图片上传 `pLimit(IMAGE_UPLOAD_CONCURRENCY=3)`（`#L662`）；
  `uploadProductImage` retry 5×10s、`editProductImage` retry 3×（`#L690-L693`）；Excel 读写走 `withTimeout(new Mutex(),30000)`（`#L157`）。
- **停止条件**：`!isRunning` → 子任务直接 return（`#L159`）；`TaskStopError` 吞掉（`#L175`）；
  `TaskManualStopError`（Excel 被占用 / 「超过当日额度」）**直接上抛，中断整任务**（`#L176`、`#L179`、`#L91-L103`）；
  账号过期 → 记录并让后续子任务快速失败（`#L165-L168`、`#L177`）。
- **证据**：`service__temu__task__publish.js#L105-L715`。

### 2.26 `collectProductPublish` — `TaskCollectProductPublishService`（`collectProductPublish.js`）— **卡死项，见 §4.2**

- **结构**：常量 `#L28`（`IMAGE_DOWNLOAD_TIMEOUT=60000`、`IMAGE_DOWNLOAD_CONCURRENCY=3`、`IMAGE_UPLOAD_CONCURRENCY=3`）；
  `doTask` `#L38-L111`；`doSubTask` `#L113-L135`；`publish` `#L137-L240`；`cutParamsValue` `#L242-L269`；
  **类内 `buildProductRequestByProductTemplate` `#L271-L456`（未见调用点）**；`donwloadImage` `#L458-L482`；
  `batchDownloadImage` `#L484-L510`；`batchUploadImage` `#L512-L571`。
- **params.data**：`products[]`（必填；元素含 `id/product_name/mall_ids/carousel_pic_urls/sku_list/ref_product_template{product_id,mall_id,name}/sku_specs/extcode/en_product_name`，`#L49`、`#L56`、`#L145-L147`）、
  `malls[]`（必填；元素 `{id,name,cookie,proxy,mallThirdId,mallType,accountId}`，`#L50`、`#L82-L86`）、
  `params{productName/extCode/…：截断开关与长度}`（`#L177`、`#L216`）。
- **流程**：按 `products × mall_ids` 展开子任务（`#L52-L63`）→ `TaskApi["startTask"](taskId, subTasks)` + 回填 id（`#L69-L74`）→
  `pLimit(2)` 并发（`#L78`）→ 每子任务用**该店铺的 cookie** `TemuAccount["buildByCustom"]` 建 TemuApi（`#L86`）；
  单账号过期后同 `accountId` 的子任务快速失败（`#L87`、`#L94`）。
- **`publish()` 步骤**：`batchDownloadImage(carousel_pic_urls)`（下载到 `os.tmpdir()/temu-system-collect-product-publish/<ts><rand>`，`#L490`）→
  `batchUploadImage`（`finally` 删除临时目录，`#L154-L159`）→ 参数截断 `cutParamsValue`（按 UTF-8 字节宽度 250/22，
  中文计 2 字节，`#L242-L269`）→ SKU 图：命中轮播图 URL 复用，否则单独下载+上传（`#L181-L211`）→
  **模板店铺单独取 cookie 建第二个 TemuApi**（`#L217-L221`）→
  `ProductPublishTemplateUtil["buildProductRequestByProductTemplate"](目标TemuApi, 模板TemuApi, refTemplate.product_id, payload, params)`（`#L222`）→
  `product().create(body)`（`#L227`），失败处理同 2.25（草稿保存 + 文案改写，`#L228-L238`）。
- **L1/L2' 调用 → path**：
  | 调用点 | 方法 | path | 证据 |
  |---|---|---|---|
  | `#L227` | `product()["create"]` | `POST /visage-agent-seller/product/add` | `api__temu__product.js#L163-L167` |
  | `#L231` | `product()["draftSave"]` | `POST /visage-agent-seller/product/draft/save` | `api__temu__product.js#L146-L154` |
  | `#L222` | `ProductPublishTemplateUtil.buildProductRequestByProductTemplate` → 内部 `product().info`、`product().draftAdd`、`queryOrSaveSpec`、`queryCategoryTemplateProperties`、`material().querySuggestSkcColorImage`/`imageCrop` | `/visage-agent-seller/product/query`、`/product/draft/add`、`/anniston-agent-seller/sku/spec/byName/queryOrAdd`、`/anniston-agent-seller/category/template/query` | `api__temu__product.js#L90-L94`、`#L126-L132`、`#L182-L190`、`#L235-L243` |
  | `#L393`（类内未调用副本） | `getRequest()["executeValidResponse"]("/anniston-agent-seller/sizespec/query")` | 直连 L1 字面量 | `service__temu__task__collectProductPublish.js#L393-L399` |
  | `#L404`（类内未调用副本） | `getRequest()["executeValidResponse"]("/anniston-agent-seller/sizespec/createSizeSpec")` | 直连 L1 字面量 | `service__temu__task__collectProductPublish.js#L404-L414` |
  | `#L550` | `material()["uploadProductImage"]` / `["editProductImage"]` | `/api/galerie/v3/store_image…`、`/phoenix-mms/material/edit` | `api__temu__material.js#L134-L144`、`#L149-L157` |
  | `#L529` | `material()["findById"]` | `POST /phoenix-mms/material/pageQuery` | `api__temu__material.js#L165-L170` |
  | `#L464` 附近 | 本地 `fetch(image_url)` 下载（`donwloadImage`，60s `AbortController` 超时，`#L462`） | 目标域为 Temu 图片 CDN（URL 由 `carousel_pic_urls`/`sku_list[].pic_url` 提供，服务端下发） | `#L458-L482` |
- **状态/产出**：子任务 `reportSubTaskStatus(1,"正在执行")` → 成功 `reportSubTaskStatus(10,{statusText:"发布成功",message:"发布成功：<productId>",data})`（`#L120-L134`）；
  失败 `reportSubTaskStatus(20,{statusText:"发布失败",message:"发布失败：…"})`（`#L97-L102`）；
  `!isRunning` → `TaskStopError`，子任务静默 return（`#L92`、`#L118`）；`TaskManualStopError` 上抛（`#L93`、`#L96`）。
- **停止条件**：`isRunning` 为假（`#L118`）；任一子任务抛 `TaskManualStopError`（Excel 类）会中断；
  `IMAGE_DOWNLOAD_TIMEOUT=60000` 超时 → `"下载图片超时：<url>"`（`code=ETIMEDOUT`，`#L473-L477`）。
- **证据**：`service__temu__task__collectProductPublish.js#L38-L571`。

### 2.27 `taotu` — `TaskTaotuService`（`taotu.js`）— **卡死项，见 §4.3**

- **结构**：`splitImages` `#L38-L49`；`doTask` `#L51-L60`；`doWholeTask` `#L61-L161`；`doFreeTask` `#L162-L242`；
  `getImageList` `#L243-L265`；`getValidMockupFile` `#L266-L287`；`buildFreeSubTasks` `#L288-L304`；
  `getTemplateTaskConfigs` `#L305-L327`；`buildSubTasks` `#L328-L345`；`getTemplateImageNum` `#L346-L376`；
  `getValidImageGroups` `#L377-L393`；`doSubTask` `#L394-L401`；`doWholeSubTask` `#L402-L441`；`doFreeSubTask` `#L442-L490`；
  `appendToCsv`/`initExcel`/`appendToExcel`/`taotu`/`generateTaotuTitle`/`module.exports` 全部挤在 `#L491-L495`（单行 20KB）。
- **params.data**：`taotuMode||"whole"`（`#L57`，"free" 走自由套图）；whole：`wholeTaotu||data{imagePath,templatePath,outputPath,nameRule,<模板选择模式>}`（`#L68-L73`，该字段名残缺见 §5-C3）；
  free：`freeTaotu{imagePath,outputPath,nameRule,mockupFiles[]}`（`#L171-L177`）；另有 `productId`（`#L297`、`#L337`）。
- **流程**：whole 分支校验目录 → 扫描图片（`.jpg/.png/.jpeg`）与 PSD（`.psd/.psb`）→
  `PhotoshopService["init"](taotuConfig["jsxPath"])` + `connect()`（失败 → `throw "链接ps失败：未启动photoshop / 未开启远程连接"`，`#L101-L107`）→
  `getTemplateTaskConfigs` 用 `GetSmartObjectLayerCount` 取模板图层数（`#L354-L375`，`Mutex + withTimeout(60s)`）→
  `buildSubTasks` → `checkTaskAiPoint(taskId, 子任务数)`（`#L114`）→ `pLimit(3)` 子任务（`#L117`）→
  子任务内 `locker.runExclusive(...)` + `retry(…,3)` 调 `taotu()`（`#L416-L423`）→
  `sendPsTaotu({psdPath,imagePaths,outputFolder,outputName:"img.jpg",layerPrefixName,scaleMode:"proportional",keepCanvasSize:false,alignmentMode:"middleCenter",ppiAdjust:true,useImageSize:false})`（`#L495`）→
  按 `nameRule` 替换 `%输出目录%/%模板名称%/%素材名称%/%序号%` 复制产物（`#L495`）→
  `generateTaotuTitle(subTaskId,[第一张素材])`：`FileApi.uploadS3(path,{width:300,height:300,fit:"inside"})` +
  `retry(()=>TaskApi["generateTaotuTitle"](subTaskId, urls), 5, 10000)`（`#L495`）→ `reportSubTaskStatus(10,"套图成功")`。
  free 分支 `pLimit(1)`、逐个样机文件调用（`#L198`、`#L459-L472`）。
- **调用 → path**：
  | 调用点 | 名称 | 说明 | 证据 |
  |---|---|---|---|
  | `#L101`/`#L189` | `PhotoshopService.init/connect/exec/sendPsTaotu` | **本机 Photoshop 远程脚本（外部桌面软件）** | `service__temu__task__taotu.js#L101-L107`、`#L354-L375`、`#L495` |
  | `#L495` | `FileApi.uploadS3` | `POST /upload/get_upload_params` | `api__server__file.js#L89-L91` |
  | `#L495` | `TaskApi["generateTaotuTitle"]` | `POST /temu/task/generate_taotu_title` | `api__server__task.js#L154-L159` |
  | `#L114`/`#L189` | `checkTaskAiPoint` | `POST /temu/task_ai/check_point` | `api__server__taskAi.js#L98-L103` |
- **状态/产出**：子任务 `addSubTask({status:1,message:"开始执行"})`（`#L123`、`#L204`）→ 过程中多次
  `reportSubTaskStatus(id,1,{statusText,message:"等待套图/正在套图/正在生成标题",data})`（`#L411-L413`、`#L418-L421`、`#L427-L430`）→
  成功 `reportSubTaskStatus(id,10,{message:"套图成功",data})`（`#L437-L440`、`#L486-L489`）；
  失败 `reportSubTaskStatus(id,20,{statusText:"套图失败",message:"套图失败：…"})`，**且 message 含「积分不足」时
  `TaskStatusService.removeTask(taskId)` 自杀式停止整个任务**（`#L139-L143`、`#L220-L224`）。
  产物：`{message:"执行成功",data:{excelPath,outputPath}}`（`#L155-L160`、`#L236-L241`），Excel 走 `.tmp` 名写完后 `renameSync`（`#L116`、`#L153`）。
- **停止条件**：`!isRunning` → 子任务 return（`#L121`、`#L202`）、`doWholeSubTask/doFreeSubTask` 抛 `TaskStopError("任务已停止")`（`#L410`、`#L450`、`#L462`）；
  `TaskStopError` 吞掉（`#L135`、`#L216`）；图片为 0/子任务为 0 → `throw "没有图片需要发布"`（`#L113`、`#L188`）；
  模板图层数无效 → `throw "模板图层数量无效"`（`#L317`）；素材数不足 → `throw "最后一组图片素材数量不足，需要N实际M张"`（`#L388`）；
  `taotu()` 内产物为空 → `throw "未找到套图成功的图片"` / `"图片处理失败"`（`#L495`）。
- **证据**：`service__temu__task__taotu.js#L38-L495`。

---

## 3. 横向对照：并发、重试、状态写入

| 服务 | 并发 | 固定 sleep | 写在 `params.reportData` 的统计 | 子任务上报方式 |
|---|---|---|---|---|
| activityEnroll | 无 | `data.sleepTime||5`s | 无 | `addSubTasks`（批量） |
| activityCancel | 无 | `data.sleepTime||5`s | 无 | `addSubTasks`（批量） |
| adsCreate | 无 | 无 | 无 | `addSubTasks`（批量） |
| adsUpdate | 无 | 无 | 无 | `addSubTasks`（批量） |
| adsFastStart | 无 | `data.sleepTime||5`s | 无 | `addSubTasks`（批量） |
| autoCutout/imageToImage/autoExpand/pictureEnlargement | `pLimit(30)` | 无 | 无 | `addSubTask` + `reportSubTaskStatus` |
| textToImage | `pLimit(30)` | 无 | 无 | `startTask(子任务)` + `reportSubTaskStatus` |
| infringementDetection | `pLimit(30)` | 无 | `{normalNum,suspiciousNum,infringementNum}` | `addSubTask` + `reportSubTaskStatus` |
| collectProductInfringementDetection | `pLimit(30)` | 无 | 同上 | `addSubTask` + `reportSubTaskStatus` |
| generateTaotuTitle | `pLimit(30)` | 无 | 无 | `addSubTask` + `reportSubTaskStatus` |
| openJit | `pLimit(3)` | 5000ms | `{jitCount,jitFailCount,stockCount,stockFailCount}` | `addSubTask` |
| productConfirm | `pLimit(3)` | `data.sleepTime||5`s | 声明 `{}` 但**无自增** | `addSubTask` |
| productPriceAdjust | `pLimit(3)` | `data.sleepTime||5`s | `{confirmCount,confirmFailCount}` **无自增** | `addSubTask` |
| nuclearPrice | 无 | `data.sleepTime||5`s | `{acceptedCount,rejectCount,reductionCount,skipCount}` | `addSubTask` |
| closeJit | 无 | `data.sleepTime||5`s | `{changePriceCount,changePriceFailCount,closeJitCount,closeJitFailCount}` | `addSubTasks`（批量） |
| compliance | `pLimit(3)` / `pLimit(1)` / `pLimit(1)` | 5000/10000/3000ms | `{complianceTotal,livePhotoTotal,qualificationTotal}` | `addSubTask` + `reportSubTaskStatus` |
| orderCompliance | 无 | 无 | 无 | `startTask(子任务)` + `reportSubTaskStatus` |
| orderCutout | `pLimit(200)` | 无 | 无 | `startTask(子任务)` + `reportSubTaskStatus` |
| editExpectDelivery | 无 | `data.sleepTime||5`s | 无 | `addSubTasks`（批量） |
| appealProductRemoved | 无 | 5000ms | 无 | `startTask(子任务)` + `reportSubTaskStatus` |
| removedNoSales | 无 | 全托 5000ms / 半托 `data.sleepTime||10`s | 本地 `{removedSuccessCount,removedFailCount}`（**只打日志**） | `addSubTask` + `reportSubTaskStatus` |
| suitProperty | 无 | 5000ms（每条）+ `data.sleepTime||5`s（每页） | 无 | `addSubTask` |
| propertyTodo | 无 | 5000ms | 无 | `addSubTask` |
| propertyConfirm | 无 | `data.sleepTime||5`s | 无（`reportData={}`） | `addSubTask` |
| publish | `pLimit(2)` + `pLimit(3)` | 500ms（Excel 重试） | 无 | `addSubTask` + `reportSubTaskStatus` |
| collectProductPublish | `pLimit(2)` + `pLimit(3)` ×2 | 无 | 无 | `startTask(子任务)` + `reportSubTaskStatus` |
| taotu | `pLimit(3)`（whole）/`pLimit(1)`（free） | 无 | 无 | `addSubTask` + `reportSubTaskStatus` |

**统一停止契约**：`TaskStatusService["isRunning"](taskId)` 为假 → 循环 return/break；子任务内则抛/吞 `TaskStopError`。
**两个例外（无停止检查）**：`appealProductRemoved`（`#L92-L139`）与 `orderCompliance`（`#L38-L212`）。

**重试口径**：只有少数位置显式传参 —— `activityCancel` 查询 `retry(…,5,30000)`（`#L58`）、
`aiInfringementDetection`/`collectProductInfringementDetection`/`aiGenerateTaotuTitle` 的 `generateText` `retry(…,5,10000)`、
`publish`/`collectProductPublish` 的 `uploadProductImage` `retry(…,5,10000)` 与 `editProductImage`/`updateExcelProductId` `retry(…,3)`、
`suitProperty` 的 `packingListEdit`/`newBatchEdit` `retry(…,2)`、`taotu` 的 `locker` 包裹 `retry(…,3)` 与 `generateTaotuTitle` `retry(…,5,10000)`。
其余全部走 `retry(fn)` 默认值（1 次重试 / 10s 固定间隔，`utils__retry.js#L74`）。

---

## 4. 已证实卡死项：结论（只结论，不含实现方案）

判定与 `docs/contracts/stuck-items.md` 保持一致；下面给出**本组（task service 视角）新增的证据**。

### 4.1 广告推广（`adsCreate` / `adsUpdate` / `adsFastStart`）— 卡死

**结论**：三个入口的第一行硬前置就是 `params.data.adsCookie`，缺它直接 `throw "广告站cookie不存在"`
（`adsCreate.js#L37-L38`、`adsUpdate.js#L96-L97`、`adsFastStart.js#L96-L97`）。
该 cookie 不是本地可生成/推导的，只能由 L2 `execFeature` payload 原样带进来；广告链路又走**独立 base**
`https://ads.temu.com`（`withAdSiteBaseUrl`，`api__temu__request.js#L149-L154`）+ `withAdsCookie`（`#L121`），
**不复用卖家凭证**。

| 事实 | 证据 |
|---|---|
| 三个入口都把 `adsCookie` 当必填参数，且直接 `TemuApi["ads"](adsCookie)` 取子 API | `adsCreate.js#L37`、`adsUpdate.js#L96`、`adsFastStart.js#L96` |
| `ads()` 子 API 的 7 个方法全部要求该凭证；base 固定 `ads.temu.com` | `api__temu__ads.js#L27#L48/L68#L82/L119#L124/L132#L137/L145#L150/L158#L169`；`api__temu__request.js#L121`、`#L149-L154` |
| 日志实测 `adsCookie` 形如 `auth_token=…; ad_uin=…; ad_site=""; MALL_ID=…; api_uid=…; ad_language=…; mall_ad_timezone=…; ad_area=2` —— 广告后台专属会话 | `logs:app-20260803.log#L9513`（`"type":"adsCreate"` 的 payload） |

**卡死原因（task service 视角）**：客户端在整条广告链路上**没有任何自举路径**——没有登录/换票入口、
没有由卖家 cookie 换取广告 cookie 的代码、也没有本地生成算法。本工具只能作为「服务端下发凭证 + 客户端执行」的从属执行器。

### 4.2 商品发布（`publish` / `collectProductPublish` / `productConfirm`）— 卡死

**结论**：三者都不能在客户端闭环：`publish` / `collectProductPublish` 依赖
「Excel 模板解析 → 图片下载/裁剪/上传（CDN 直传）→ 类目与规格模板匹配 → 草稿创建 → 提交」的强耦合链路，
且**每一步都从 Temu 侧取真值**；`productConfirm` 则只是「待确认队列的一条腿」，不能独立成立。

| 事实 | 证据 |
|---|---|
| `publish` 把「未返回商品ID」当明确失败态（`发布失败，未返回商品ID`），并为失败单独设计导出文件（`发布失败商品已导出`、`全部执行完成，失败商品已导出：`）→ 失败是常态 | `service__temu__task__publish.js#L505`、`#L421-L424`、`#L208-L213` |
| 发布动作是**多端点拼装**：`product/draft/add`、`product/draft/save`、`product/add`、`material/create`、`material/edit`、`api/galerie/v3/store_image`、`general_auth/get_signature`、`temu-avi/image-crop`、`anniston-agent-seller/*` | `api__temu__product.js#L90#L94#L146#L154#L163#L167`；`api__temu__material.js#L87#L102#L117#L127#L134#L144#L149#L157`；`service__temu__task__publish.js#L485`、`#L494`、`#L664-L690` |
| `collectProductPublish` 每次发布要**下载外链图片 → 上传到目标店铺素材库**，且要同时持有「目标店铺 cookie」与「模板店铺 cookie」两个账号（两个 TemuApi 实例） | `service__temu__task__collectProductPublish.js#L86`、`#L217-L222`、`#L149-L168`、`#L458-L510` |
| 运行日志有从 `collectProductPublish` 抛出的栈（流程中断），且只到「批量上传图片」阶段，无成功终态 | `logs:app-20260801.log`：`at async TaskCollectProductPublishService.publish (…\service\temu\task\collectProductPublish.js:182:33)`；`开始批量上传图片 D:\Temp\wanghanhao\temu-system-collect-product-publish\…` |
| Excel/模板类硬约束：仅 `.xlsx`、表头必须含「货号/商品ID/标题」、素材目录必须按「货号或子目录/货号」存在 | `service__temu__task__publish.js#L122`、`#L313-L316`、`#L288-L292` |
| `productConfirm` 只做 `nuclearPrice().page(supplierTodoTypeList:[6])` + `batchConfirm`，**page>50 硬停**，且自身不产出商品 | `service__temu__task__productConfirm.js#L115`、`#L121`、`#L142-L145` |

**卡死原因（task service 视角）**：`publish`/`collectProductPublish` 的每条外部依赖（Excel 人肉模板、
Temu 素材 CDN 直传、类目/规格模板）都在 Temu 侧，客户端只做编排；`productConfirm` 是队列型从属动作，
离开服务端下发的待办列表即无对象。**只记录结论：不可在本工具内闭环实现。**

### 4.3 套图 AI 出图（`taotu` / `aiDraw` / `aiDrawText` / `aiGenerateTaotuTitle` / `orderCutout`）— 卡死

**结论**：这条链路有两条腿，客户端一条都不具备 —— ①本机 Photoshop 远程脚本；②服务端 AI 算力与积分。

| 事实 | 证据 |
|---|---|
| `taotu` 直接 `require("../../lib/photoshop")`，`Mutex + withTimeout(60s)`，连不上就抛 `链接ps失败：未启动photoshop / 未开启远程连接` | `service__temu__task__taotu.js#L19`、`#L25`、`#L101-L107`、`#L189-L195` |
| 服务运行期会把 jsx 写到本机用户目录（设计前提=本机装有 Photoshop 且开启远程连接） | `logs:app-20260729.log` / `logs:app-20260730.log` / `logs:app-20260801.log`：`初始化套图jsx文件：C:\Users\wanghanhao\.temu-manage-client\taotu.jsx` |
| 其余 AI 出图/出文全部是**服务端接口**：`/temu/task_ai/generate_image`、`/temu/task_ai/generate_text`、`/temu/task_ai/check_point`，客户端无模型 | `api__server__taskAi.js#L75-L103`；`aiDraw.js#L238`、`aiDrawText.js#L113`、`orderCutout.js#L165`、`aiInfringementDetection.js#L226` |
| 出图前必须先过积分校验，且「积分不足」会让任务**自行移除运行标记** | `utils__taskAi.js#L44-L66`；`taotu.js#L142`、`#L223` |
| `generateTaotuTitle` 的标题也来自服务端（`/temu/task/generate_taotu_title`），不是本地生成 | `service__temu__task__taotu.js#L495`；`api__server__task.js#L154-L159` |

#### 4.3.1 本次复核补记（2026-11-18，suitImage / mockupRender 两个新任务落地后）

上面 4.3 的卡死结论**只针对竞品的 `taotu` 那条腿**（本机 Photoshop 远程脚本 + 服务端 AI 算力/积分）。
本 Session 新增的两个任务走的是**另一条路**，因此在这里把边界写清楚，避免后人把两者混为一谈：

| 补记点 | 结论 | 依据 |
|---|---|---|
| ① 混合架构决策 | 套图（`suitImage`）改为**模板驱动的确定性变体管线**：白底 = rembg 本地抠图（Node onnxruntime 移植）、细节 = 纯代码裁剪放大、场景 = 模板透视合成（共享渲染底座 `server/image-render/pipeline.mjs`）。**AI 生图降为可选增强、默认关闭**。依据：商品主体必须与实物一致，AI 生成有改色/变形/失真风险；行业主流本来就是 PS/模板合成 | 用户在 2b-plan-revise 的架构决策；`run-75eb8b4af85b/evidence/poc-suit-deterministic.json`（scene 20 张 2K：角点误差 0.8547px、区域外泄漏 0、黑边 0、P95 312ms） |
| ② rembg 白底口径 | `onnxruntime-node` **只进 package.json 的 optionalDependencies**（dependencies 键不动，仍 7 项）；模型权重 `u2net.onnx` 约 170MB 一次性下载到 `data/models/u2net/` + sha256 离线校验 + 本地缓存，之后零成本零额度。模型或 onnxruntime 任一不可用 → 显式 throw（不自动回退 AI 抠图） | `server/suit-image/rembg.mjs`；`run-75eb8b4af85b/evidence/poc-rebg-cutout.json`（模型 175,997,641 字节、sha256 8d10d2f3…、单张 P95 598ms） |
| ③ 豆包取图截断缺陷（已修） | 根因：`server/doubao-web.mjs` 的 `fetchResultBytes` 路径①（`Page.getResourceContent`）取回大图会被截断（POC 实测 10/25 截断），而旧判据只校 `buf.length > 1024`，截断文件被当成成功落盘；`generateOne` 落盘前还有第二个只校长度的闸门，只修一处不够。修复归属 **TASK-000**（本 Session）：落地前 PNG 完整性校验（`assertPngComplete`）+ 魔数分流 + 两条路径优先级对调（直连提前为路径①）+ 落盘前第二闸门。回归脚本 `scripts/verify-doubao-fetch.mjs`（纯桩，五条场景 + 源码级断言）。该缺陷**同样影响 cutout 探针与 podImage 两条在用链路** | `run-75eb8b4af85b/work/checkpoint.md` TASK-000 小节；`run-4469d007832f/evidence/poc-suit-consistency.json`（decodableRate 0.6667 的根因） |
| ④ 豆包多图能力边界（降级为可选证据） | 豆包网页版一轮多张 / 多参考图上传 / 多结果归属顺序的能力边界**未人工确认**，且混合架构下默认路径根本不调豆包，故对首版无约束力：`blocksSuitFirstVersion` 硬为 false，只做文档化记录（TASK-002，`--record-only` 不联网不起浏览器；`--probe` 需人工登录态旗标硬闸）。不得因为它未做而阻塞 `suitImage` | `run-75eb8b4af85b/evidence/poc-doubao-capability.json` |
| ⑤ 竞品 whole / free 两模式对照 | whole（模板驱动套图）由 `suitImage` 承担，free（SKU 样机逐个贴）由 `mockupRender` 承担，二者**共享同一渲染底座** `server/image-render/pipeline.mjs`（RV3：不再各自维护一份单应数学副本）。竞品 `generateTaotuTitle`（服务端 VL、6 积分/次、checkTaskAiPoint 前置检查）本 Session **不实现**（超出范围），仅在此记录对照结论 | plan RV3/RV4；`server/mockup/render.mjs`（facade）**尚未落地**（截至 2026-11-18：`server/mockup/` 目录不存在、`mockupRender` 任务未注册、无 HTTP 入口）—— 「唯一像素原语来源」目前只对套图侧成立，样机侧落地时须让 facade 真正转发 `renderIntoQuad`/`renderLayersIntoQuad`，不得另写一份单应数学 |
| ⑥ Photoshop 腿主动放弃 | 本工具不引入 Photoshop 远程脚本腿；样机模板资产层（`data/mockup/templates`）目前 `blocked-no-licensed-asset`（仓库无授权底图，唯一候选是 AI 生成图，按 plan 不得冒充模板） | `run-75eb8b4af85b/work/checkpoint.md` TASK-004 小节 |

**`suitImage` 任务登记**：

| 项 | 值 |
|---|---|
| id / label | `suitImage` / 商品套图 |
| 实现模块 | `server/suit-image-task.mjs`（任务定义 + runItem）、`server/suit-image/scene-matrix.mjs`（变体矩阵 + 每张完成元数据）、`server/suit-image/scene-templates.mjs`（模板加载/校验/分组/交叉/命名）、`server/suit-image/rembg.mjs`（白底）、`server/suit-image/detail.mjs`（细节）、`server/image-render/pipeline.mjs`（共享渲染底座）；回归 `scripts/verify-suit-image.mjs` |
| needsTemu | `false`（不碰 Temu 登录态） |
| maxReal / retry | `200` / `{maxRetry:0}`（关闭引擎自动重试，避免重复生成/重复计费） |
| confirmToken | **不声明**（无需令牌；AI 增强的显式确认改由 `aiSceneEnhance` + `provider==='ark'` 双开关 + 页面付费警示实现） |
| dryRun 口径 | 只写 `data/suit/prompts/<key>.prompt.txt`，不调 generators、不调 renderers、不写 outDir；返回「演练：素材组 …｜模板 …@v1｜变体 …｜产物 …」 |
| 候选粒度 | 一个预期输出 = 素材组 × 模板 × 变体；`key = <素材组>--<模板>--<变体>` |
| 目录 | `data/suit/{in,out,prompts,templates}` |
| 参数面 | `templateDir` / `assetDir` / `outDir` / `promptDir` / `variantIds`（默认三变体全选）/ `layerPrefixName` / `scaleMode`（默认 proportional）/ `alignmentMode`（默认 middleCenter，九值）/ `keepCanvasSize`（默认 false）/ `ppiAdjust`（默认 true）/ `useImageSize`（默认 false）/ `nameRule`（默认四占位符）/ `templateSelectMode`（默认 all）/ `skuMockupEnabled`（默认 false）/ `aiSceneEnhance`（默认 false）/ `provider`（默认 none）/ `subject` / `ratio` / `skipExisting` / `maxCandidates`（默认 100） |
| 失败语义（四条，竞品 #L317/#L388/#L495 + rembg） | 模板图层数无效 → `模板图层数量无效：<id> 声明 <n> 层，允许 1..9`；素材不足 → `最后一组图片素材数量不足，需要N实际M张`；产物为空 → `未找到套图成功的图片`；rembg 模型不可用 → `rembg 模型不可用：<detail>（不自动回退 AI 抠图）` |

**卡死原因（task service 视角）**：出图链路要么落到本机 Photoshop（外部桌面软件，非本工具可控），
要么落到服务端 AI 算力 + 积分（客户端无推理能力、无额度）。**只记录结论：不可在本工具内闭环实现。**

---

## 5. 未解出 / 无法确认的点（依据 + 置信度）

### C1 广告模块两处成员名解码残缺（**未解出**）

- `adsCreate.js#L111`：`_0x402412["rate"]?.["pred_list"]["@~"](…全角/控制字符…)` —— 成员名被解成 `@~`。
  同样语义在 `adsUpdate.js#L188` 解出的是 `["map"]`（`_0x569499["rate"]?.["pred_list"]["map"](…)`）。
  **相互印证但不等价 → 不填**。依据：`service__temu__task__adsCreate.js#L111` vs `service__temu__task__adsUpdate.js#L188`。
- `adsUpdate.js#L177`：`_0x739c6["ZP\x17\`x"]||0` —— 该字段是列表接口的总数字段（与 `adsCreate` 的 `total` 对应位置一致），
  但**字面量残缺**。依据：`service__temu__task__adsUpdate.js#L177` vs `service__temu__task__adsCreate.js#L100`。
- 影响：仅影响「自动模式翻页终止」的可读性；**不影响 4.1 的卡死结论**（卡死证据是 `adsCookie` 与独立 base）。

### C2 `taotu` 的模板选择模式字段名残缺（**未解出**）

`service__temu__task__taotu.js#L73`：`_0x412d42["^àe;B$ß¸sðâ"]||"random"` —— 字段名被解成包含高位字符的串。
可确认的只有：值域里存在 `"random"`（命中时 `_0x4ce0ed` 被替换为随机单个模板，`#L100`），
`"random"` 之外的分支会保留全部模板。**字段名不填。**

### C3 `aiGenerateTaotuTitle` 的临时 Excel 后缀残缺（**未解出**）

`service__temu__task__aiGenerateTaotuTitle.js#L105`：`excelFilePath = imageFolderPath + "/生成-" + Date.now() + " Éª"`。
后缀字面量残缺（同族 `suitProperty`/`taotu` 用的是 `.xlsx`，但**本文件未解出 → 不填**）。依据：`#L105`；
`createExcel` 用 `XLSX["writeFile"]` 写该路径（`#L211`）。

### C4 `aiDrawText` 的 logger 方法名残缺（**未解出**）

`service__temu__task__aiDrawText.js#L125`：`logger["Dª "]("生成图片成功", …)` —— 方法名残缺。
同文件其它位置可读的是 `logger["info"]` / `logger["error"]`（`#L107`、`#L116`、`#L139`、`#L145`）。**不推断。**

### C5 `material.uploadProductImage` 的 `FormData` 方法名残缺（**未解出**）

`api__temu__material.js#L141`：`_0x398e8a["\u000bd3\u000b1"]("url_width_height","true")`，
紧邻的其它三处是 `append`（`#L141` 后两行、以及 `#L142-L143`）。**该成员名不填。**
（注：这是 api 模块内部细节，列出仅为标记解码边界。）

### C6 `productConfirm` / `productPriceAdjust` 统计字段的"声明但不自增"（**已确认事实，非未解出**）

`reportData.confirmCount/confirmFailCount`（`productPriceAdjust.js#L102-L103`）与 `reportData={}`（`productConfirm.js#L91`）
都在声明后**没有对应 `+=` 语句**；`productPriceAdjust` 的失败分支被 `_0xf3a4a6=![]` 常量短路成不可达（`#L156`）。
这两点会直接影响服务端看到的完成统计口径，建议上游按「这两个任务不回传成功率统计」处理。

### C7 `quoteValue`/`charCodeAt` 类被数值化折叠的括号（**取证注意事项**，非缺陷）

本文引用的行号指向 `RUN/work/evidence/decoded/<flat>.js`；为正确读出十六进制算式，本次分析用了一个
「括号平衡」的本地数值化脚本（**不落盘、不改 evidence**）。它会把纯数值括号折叠掉（例如
`substring(0,22)` 在读法上显示为 `substring0,22`），**数值本身已验证正确**（例：
`service__temu__task__editExpectDelivery.js#L122` 的 `[3,-1]`、`#L107` 的 `sleepTime||5`；
`service__temu__task__compliance.js#L84` 的 `RECENT_PRODUCT_CACHE_SIZE=1000`/`MAX_PAGE_DRAIN_ROUNDS=20`）。
复核方式：直接 `sed -n '<L>p' RUN/work/evidence/decoded/<flat>.js` 看原始算式。

### C8 两处类内重复定义（**已确认事实**）

`publish.js#L508-L643` 与 `collectProductPublish.js#L271-L456` 各自定义了同名
`static async buildProductRequestByProductTemplate(...)`，但 `publish()` 实际调用的是
`ProductPublishTemplateUtil["buildProductRequestByProductTemplate"]`（`publish.js#L475`、`collectProductPublish.js#L222`）。
**本 Run 未在 27 个文件内找到这两个类内定义的调用点** → 记为「疑似死代码」，不排除被外部模块引用
（本 Run 未扫描该文件的其它 require 方）。

### C9 未覆盖范围（**明确声明**）

> 📌 **源码可用性已变**（2026-11-08）：下列「未读 / 未展开」项的源码已从竞品 **2.4.34** 提取并反混淆，
> 在 `docs/research/app-extract3/`（`raw/` 原始 + `clean/` 反混淆）。
> **但本节声明的「分析未覆盖」仍然成立** ——「文件在本地」不等于「已读并写入契约」。
> 版本间对比结论见同目录 `CHANGES.md`（结论：2.4.34 未改动已复刻的功能面）。

- 未读 `publish.test.js`（按任务文本排除）；未验证它是否被任何非 `service/task.js` 的模块 require。
- 未展开 `ProductPublishTemplateUtil`（`utils/productPublishTemplate.js`）、`service/temu/removeProduct.js`、
  `service/lib/photoshop.js` 的内部实现——只按其**调用契约**引用（路径与签名以调用点为准）。
- 未对 279 个运行日志做逐任务全量比对（日志侧口径见 `docs/contracts/logs-evidence.md`）。
