# 已证实卡死项：结论清单（不实现）

> run-8b8e1179cd70 / step 1-analyze。**本节只产出结论，不给实现方案**（任务文本明确要求）。
> 「卡死」的判定标准（三者都满足才算）：
> 1. 静态链路完整可读（能追到真实 path / 依赖）；
> 2. 存在**客户端无法自行满足的外部前置条件**（凭证、外部软件、服务端算力、第三方后台）；
> 3. 运行日志中无一次成功终态（只有异常/超时/无终态）。

---

## S-1 广告推广（adsCreate / adsUpdate / adsFastStart）

**结论：卡死 —— 前置条件是「广告后台会话凭证」，客户端无法自行取得。**

| 事实 | 证据 |
|---|---|
| ads 全部接口走独立 base（`withAdSiteBaseUrl()` → `https://ads.temu.com`）与独立凭证 `withAdsCookie(adsCookie)`，**不复用**卖家 cookie（`withGlobalBaseUrl()`） | `work/evidence/decoded/api__temu__ads.js#L82`、`#L114`、`#L124`、`#L137`、`#L150`、`#L169`；`work/evidence/decoded/api__temu__request.js#L121`（withAdsCookie）、`#L149`（withAdSiteBaseUrl）、`#L135`（withGlobalBaseUrl） |
| `adsCookie` 是 `execFeature` 下发 payload 的 `data.adsCookie`，非本地生成 | `work/evidence/decoded/service__temu__task__adsCreate.js#L37`：`_0x205e75=data` → `_0x3d5e3e=_0x205e75["adsCookie"]` → `TemuApi["ads"](_0x3d5e3e)` |
| 该凭证是**广告后台专属会话**（含 `auth_token` / `ad_uin` / `MALL_ID` / `ad_site` / `ad_area`），与卖家侧 `seller_temp`+`mallid` 完全不同的凭据体系 | 运行日志：`logs:app-20260803.log#L9513`，`execFeature {... "type":"adsCreate" ... "data":{"area":2,...,"adsCookie":"auth_token=eyJ...; ad_uin=...; ad_site=\"\"; MALL_ID=634418231468795; api_uid=...; ad_language=zh-Hans; mall_ad_timezone=Asia%2FShanghai; ad_area=2"}}` |
| 已解出的 7 个 ads 接口（`/api/v1/coconut/ad/ads_detail`、`/query_mall_goods_list`、`/pred/getBid`、`/ad/create_ads/create`、`/ad/modify_ads`、`/fast_start/fast_start_modify`、`/ad/modify_ad_group`）全部要求上述凭证；缺凭证时静态链路可读但**不可执行** | `work/evidence/decoded/api__temu__ads.js#L48#L82#L114#L124#L137#L150#L169`；`docs/contracts/endpoints.md` 表 A `api__temu__ads` 行 |

**卡死原因**：广告投放链路在 Temu 侧是**独立广告后台**（ads.temu.com）的会话域，凭证由服务端在 `execFeature` 中下发（服务端持有广告账号授权）。客户端没有任何本地路径可以生成/推导该凭证，因此本工具无法脱离服务端独立实现广告推广，只能作为「服务端下发 + 客户端执行」的从属链路被记录。

---

## S-2 商品发布（publish / collectProductPublish / productConfirm）

**结论（2026-10-30 修订）**：**Excel 新建路径**卡死 —— 依赖 Excel 模板 + 图片上传 + 完整商品草稿 schema 的多段强耦合链路，且日志无成功终态。

> ⚠️ **「整个商品发布不可实现」已被实测推翻**：**克隆路径**（以已有商品详情为输入重建发布体）已于 2026-10-30 在真实平台成功建草稿（`productDraftId=54582825572`）。
> 详见文末 ["S-2 实测更新"](#s-2-实测更新2026-10-30)。

下面的证据与卡死原因**仅适用于 Excel 新建路径**，保留不改。

| 事实 | 证据 |
|---|---|
| publish 依赖 `xlsx` 读 Excel 商品表，且有文件名占用/重试常量（`EXCEL_READ_MAX_ATTEMPTS`、`EXCEL_READ_RETRY_INTERVAL`、`EXCEL_FILE_ACCESS_ERROR_CODES = {EBUSY,EACCES,EPERM}`） | `work/evidence/decoded/service__temu__task__publish.js#L27-L39` |
| 发布动作经 `TemuApi` → `/visage-agent-seller/product/draft/add`、`/product/draft/save`、`/product/add`，另有素材上传 `/api/galerie/v3/store_image`、`/phoenix-mms/material/*`、图片裁剪 `/temu-avi/image-crop`、类目/规格 `/anniston-agent-seller/category/template/query`、`/anniston-agent-seller/sizespec/*` | `work/evidence/decoded/api__temu__product.js#L94#L107#L132#L154#L167`；`api__temu__material.js#L144#L204`；`docs/contracts/endpoints.md` 表 A |
| 客户端把「未返回商品ID」当作明确失败态（`发布失败，未返回商品ID`），并设计失败导出（`发布失败商品已导出`、`全部执行完成，失败商品已导出：`），说明失败是**常态**而非异常 | `work/evidence/decoded/service__temu__task__publish.js`（失败文案常量）、`service__temu__task__collectProductPublish.js` |
| 运行日志存在从 `collectProductPublish` 抛出的异常栈（发布流程中断） | `logs:app-20260801.log`：`at async TaskCollectProductPublishService.publish (...\service\temu\task\collectProductPublish.js:182:33)` |
| 该链路在日志中只出现 `execFeature` 下发 + 批量上传图片阶段，无「发布成功」终态记录 | `logs:app-20260801.log`（`开始批量上传图片 D:\Temp\wanghanhao\temu-system-collect-product-publish\...`） |

**卡死原因**：商品发布不是单一接口，而是「Excel 模板解析 → 图片下载/裁剪/上传 → 类目与规格模板匹配 → 草稿创建 → 合规校验 → 提交」的强耦合多段链路，任一段依赖 Temu 侧账号资质、类目模板与图片 CDN 直传。日志显示实际运行中该链路在 gather 阶段即中断，未达终态。**就 Excel 新建路径而言：不可在本工具内闭环实现。**

---

## S-2 实测更新（2026-10-30）

**结论：`publish` 不再可笼统称为「卡死」——存在一条已验证可行的替代路径（克隆发布）。**

**实测证据**（全部为本次真实平台调用，非推断）：

| 项 | 实测结果 |
|---|---|
| 源商品详情 | `POST /visage-agent-seller/product/query { productId }`（**单数** `productId`；传 `productIds` 复数会报 `Product ID cannot be empty`）→ 返回 52 键完整详情 |
| 类目链 | 源商品自带 4 层：`cat1=15945 → cat2=17483 → cat3=17491 → cat4=17494`（`lastCatId=17494`） |
| 图片 | 轮播/预览图 URL 已在 CDN 托管（`kwcdn` 等）→ **无需 material 上传链路** |
| 草稿创建 | `POST /visage-agent-seller/product/draft/add { catId: 17494 }` → **`result.productDraftId = 54582825572`** |
| 草稿保存 | `POST /visage-agent-seller/product/draft/save`（payload 注入 `productDraftId`）→ **未抛错即通过**（`executeValidResponse` 失败会抛），返回体为 `{}` |

**为什么克隆路径能绕开卡点**：

1. **不需要类目规格接口** —— 源商品详情里已经带着完整类目链与规格（`productSkcList[].productSkuList[].productSkuSpecList`），因此不需要 `anniston-agent-seller/category/template/query` 与 `skuspec/byName/queryOrAdd`。
2. **不需要图片上传链路** —— 复用源商品已托管的 material URL，因此不需要 `material/create → galerie/store_image → material/edit`（见 §2.25 的 `batchUploadImage`）。
3. **不需要 Excel 路径** —— 输入是平台详情而非本地 xlsx，因此不涉及模板解析、文件占用重试、商品 ID 回写与失败导出。

**发布体的权威构造参照**：`utils__productPublishTemplate.js`（反混淆产物，即竞品真正的 `ProductPublishTemplateUtil`，430 行）。它是**逐字段投影**而非整包透传；`publish-builder.mjs` 是它的近似实现，实测有约 10 处顶层槽位差异（`productWhExtAttrReq` 12 键 vs 权威 2 键、`productNonAuditExtAttrReq` 的 `VO` 后缀键 vs 权威固定 `Req` 空对象、`outerPackageImages` vs `productOuterPackageImageReqs`、多余的 `productLocalExtAttrReq`/`sizeTemplateId`、缺 `goodsAdvantageLabelTypes`/`materialMultiLanguages` 等）。对齐后权威字段齐全且无多余键，服务端接受。

**仍未验证 / 仍需保留的结论**：

| 项 | 状态 |
|---|---|
| `POST /visage-agent-seller/product/add`（**真上架**） | ❌ **未测**。`draft/save` 通过 ≠ `product/add` 会通过（草稿校验可能更宽） |
| 草稿读回 | ❌ 平台无 draft 读取端点（只有 add/save）；草稿不出现在 `skc/pageQuery` 列表（total=23324）→ 只能人工在卖家后台看 |
| `productPage()` | ❌ 该封装**无法工作**：`/product/query` 需要 `productId`，真列表接口是 `skcPage()`（`/product/skc/pageQuery`） |
| Excel 新建路径 | ❌ 仍卡死（本节上半部分的证据与原因不变） |
| 半托管字段 | ⚠️ 权威 util 会在 `mallType` 判定后补 `productShipmentReq`/`productSemiManagedReq`/`productWarehouseRouteReq`，当前未实现 |

**入口**：`server/publish-clone.mjs`（默认 `mode=dry`，`draft` 需 `--yes-write`，`live` 需 `--yes-write --i-know-this-publishes`）。该脚本**刻意未注册为任务**，故 `server/task-catalog.mjs` 里 `publish` 保持 `interfaceStatus='todo'`，`verify-contract-alignment.mjs` 的负向断言无需改动。

---

## S-3 套图 AI 出图（taotu / aiDraw / aiDrawText / aiGenerateTaotuTitle）

**结论：卡死 —— 一半依赖本机 Photoshop 远程连接，一半依赖服务端 AI 算力，客户端都不具备。**

| 事实 | 证据 |
|---|---|
| `taotu` 直接 require 本地 Photoshop 服务，并走 `Mutex` + 超时锁 | `work/evidence/decoded/service__temu__task__taotu.js#L19`（`PhotoshopService=require("../../lib/photoshop")`）、`#L25`（`withTimeout(new Mutex(),...)`） |
| Photoshop 服务在连不上时抛出的就是「环境缺失」类错误：`未启动photoshop / 未开启远程连接`（基于 `connect ECONNREFUSED`）、`photoshop connect failed`、`photoshop connection reset failed`、`photoshop exec timeout`、`photoshop exec invalid result` | `work/evidence/decoded/service__lib__photoshop.js#L118`、`#L138-L139`、`#L146-L151`、`#L218-L222` |
| AI 出图/出文走**服务端接口**（不是本地模型）：`/temu/task_ai/generate_image`、`/temu/task_ai/generate_text`、`/temu/task_ai/check_point` | `work/evidence/decoded/api__server__taskAi.js#L75-L103` |
| `aiDraw` 依赖 `TaskAiApi`（服务端 AI）+ `FileApi` 回传，产出文案为「生成图片失败 / 返回结果格式错误 / 请稍后重试」 | `work/evidence/decoded/service__temu__task__aiDraw.js#L30-L39`（require 链） |
| 运行时确实初始化了本机 jsx：`初始化套图jsx文件：C:\Users\wanghanhao\.temu-manage-client\taotu.jsx`（说明设计假设「本机装有 Photoshop 且开启远程连接」） | `logs:app-20260729.log`、`logs:app-20260730.log`、`logs:app-20260801.log`（多处 `初始化套图jsx文件`） |

**卡死原因**：出图的两条腿都不在客户端能力范围内 —— ①PS 套图需要本机 Photoshop 的远程脚本端口（`photoshop-lib`），属于外部桌面软件依赖；②AI 生图/生文必须调用服务端 `/temu/task_ai/*`（客户端无模型、无推理能力）。故只能记录为结论。

---

## 附：日志实测「在跑」与「不跑」的任务类型对照

`execFeature` 的 `type` 在 279 个运行日志中的出现次数（source:log）：

| type | 出现次数 | 本 Run 归类 |
|---|---|---|
| productConfirm | 2831 | 正常在跑 |
| openJit | 2800 | 正常在跑（本 Run 6 个重点模块之一） |
| adsCreate | 2767 | **卡死 S-1** |
| nuclearPrice | 2588 | 正常在跑（本 Run 6 个重点模块之一） |
| compliance | 1920 | 正常在跑 |
| collectProductPublish | 852 | **卡死 S-2** |
| collectProductInfringementDetection | 145 | 正常在跑 |
| appealProductRemoved | 76 | 正常在跑 |
| editExpectDelivery | 41 | 正常在跑 |
| propertyConfirm | 1 | 正常在跑 |

复现命令（可核验）：
```bash
cd ~/.temu-manage-client/logs && grep -ho '"type":"[a-zA-Z]*"' *.log | sort | uniq -c | sort -rn
```

**注**：`closeJit` / `suitProperty` / `propertyTodo` / `productPriceAdjust` / `taotu` / `aiDraw` 等在本批日志中**无 `execFeature` 记录**——
这不等于不存在，只表示本次采样期内未被服务端下发（口径：日志实证 ≠ 全量）。详见
`docs/contracts/logs-evidence.md` 的并集对照表。
