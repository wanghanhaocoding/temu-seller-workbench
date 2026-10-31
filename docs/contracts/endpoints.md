# 端点清单（app.asar 静态声明 + 运行日志实证 并集口径）

> 本文件是 run-8b8e1179cd70 / step 1-analyze 的**端点并集口径**主文档。
>
> **口径定义（本 Run 强制）**：端点集合 = 运行日志实证集（source:log） ∪ app.asar 静态声明集（source:static）。
> - 本文 A/B/C/D/E 各表为 **source:static**：由 app.asar 内已反混淆源码中的路径字面量直接提取。
> - source:log 侧见 `docs/contracts/logs-evidence.md`（运行日志实证与并集对照表）。
> - 标 `static+log` 的条目表示两侧均出现。
>
> **两个层必须分开**（不得混为一类）：
> 1. **客户端 → Temu 直连 HTTP**（表 A）：`api/temu/*.js` 经 `request.js` 的
>    `getRequest() → withGlobalBaseUrl() → executeValidResponse(path,{method,body})` 发出。
>    伪路径写法（非 /api 开头）在 Temu 侧是真实前缀，**不做规范化**。
> 2. **服务端 → 客户端 WS 下发**（表 B）：`wss://taojinchuhai.com/ws/client.ws?token=..&clientInstanceId=..`
>    + `execFeature` 信封，由 `api/server/*.js` 处理。协议细节见 `docs/contracts/ws-protocol.md`。
>
> 生成方式：`work/tools/endpoints.cjs`（脚本产物 `work/clean/_endpoints.json`）。
> 静态路径字面量总计 **129** 条，覆盖 **32** 个模块。
> 证据指针格式：`work/evidence/decoded/<flat>.js#L<行>`（该文件为已反混淆并格式化版本；
> 原始 `app.asar` 内模块为单行压缩，故指针以「模块 ID + 反混淆行号」双写）。

## 统计

| 前缀 | 条数 |
|---|---|
| `(绝对 URL)` | 21 |
| `/api/kiana` | 18 |
| `/visage-agent-seller/product` | 11 |
| `/themis/seller` | 10 |
| `/api/v1` | 7 |
| `/temu/task` | 6 |
| `/anniston-agent-seller/sizespec` | 6 |
| `/bg/quiet` | 5 |
| `/temu/task_ai` | 3 |
| `/api/seller` | 3 |
| `/phoenix-mms/material` | 3 |
| `/ms/bg-flux-ms` | 3 |
| `/temu/account` | 2 |
| `/temu/mall` | 2 |
| `/bg/cute` | 2 |
| `/api/flash` | 2 |
| `/mms/arbok` | 2 |
| `/mms/turbo` | 2 |
| `/auth/login` | 1 |
| `/auth/userinfo` | 1 |
| `/upload/get_upload_params` | 1 |
| `/api/flow` | 1 |
| `/temu-avi/image-crop` | 1 |
| `/anniston-agent-seller/sku` | 1 |
| `/anniston-agent-seller/category` | 1 |
| `/darwin-mms/api` | 1 |
| `/bg-brando-mms/goods` | 1 |
| `/mms/scp` | 1 |
| `/bg-lich-mms/cert` | 1 |
| `/mms/venom` | 1 |
| `/public/dist` | 1 |
| `/browser/list` | 1 |
| `/browser/update` | 1 |
| `/browser/open` | 1 |
| `/browser/close` | 1 |
| `/browser/delete` | 1 |
| `/key/login` | 1 |
| `/format/avif` | 1 |
| `/format/jpg` | 1 |

## A. client→Temu 直连（api/temu/*）

| method | path | 模块（模块 ID） | 层 | source | 证据指针 |
|---|---|---|---|---|---|
| POST | `/anniston-agent-seller/category/template/query` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L243` |
| POST | `/anniston-agent-seller/sizespec/createSizeSpec` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L223` |
| POST | `/anniston-agent-seller/sizespec/query` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L212` |
| POST | `/anniston-agent-seller/sku/spec/byName/queryOrAdd` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L190` |
| POST | `/api/flash/real_picture/list` | `api__temu__productLivePhoto` | client→Temu | static | `work/evidence/decoded/api__temu__productLivePhoto.js#L91` |
| POST | `/api/flash/real_picture/upload_new` | `api__temu__productLivePhoto` | client→Temu | static | `work/evidence/decoded/api__temu__productLivePhoto.js#L115` |
| POST | `/api/flow/analysis/list` | `api__temu__flowAnalysis` | client→Temu | static | `work/evidence/decoded/api__temu__flowAnalysis.js#L105` |
| POST | `/api/kiana/gamblers/marketing/enroll/cancel` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L113` |
| POST | `/api/kiana/gamblers/marketing/enroll/list` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L100` |
| - | `/api/kiana/gamblers/marketing/enroll/scroll/match` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L89` |
| POST | `/api/kiana/gamblers/marketing/enroll/semi/scroll/match` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L90` |
| POST | `/api/kiana/gamblers/marketing/enroll/semi/submit` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L132` |
| - | `/api/kiana/gamblers/marketing/enroll/submit` | `api__temu__activity` | client→Temu | static | `work/evidence/decoded/api__temu__activity.js#L131` |
| POST | `/api/kiana/magnus/mms/price/bargain-no-bom/batch` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L116` |
| POST | `/api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L191` |
| POST | `/api/kiana/marvel-supplier/api/ultraman/chat/reception/queryProductSkcBasicInfo` | `api__temu__appeal` | client→Temu | static | `work/evidence/decoded/api__temu__appeal.js#L91` |
| POST | `/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust` | `api__temu__productPriceAdjust` | client→Temu | static | `work/evidence/decoded/api__temu__productPriceAdjust.js#L95` |
| POST | `/api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice` | `api__temu__productPriceAdjust` | client→Temu | static | `work/evidence/decoded/api__temu__productPriceAdjust.js#L127` |
| POST | `/api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L142` |
| POST | `/api/kiana/mms/magneto/api/price-review-order/no-bom/review` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L126` |
| POST | `/api/kiana/mms/magneto/price-adjust/page-query` | `api__temu__productPriceAdjust` | client→Temu | static | `work/evidence/decoded/api__temu__productPriceAdjust.js#L85` |
| POST | `/api/kiana/mms/magneto/price-adjust/product-adjust-query` | `api__temu__productPriceAdjust` | client→Temu | static | `work/evidence/decoded/api__temu__productPriceAdjust.js#L111` |
| POST | `/api/kiana/mms/magneto/price/bargain-no-bom` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L106` |
| POST | `/api/kiana/mms/robin/searchForChainSupplier` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L83` |
| POST | `/api/kiana/mms/robin/searchForSemiSupplier` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L96` |
| POST | `/api/seller/auth/loginByCode` | `api__temu__account` | client→Temu | static | `work/evidence/decoded/api__temu__account.js#L104` |
| POST | `/api/seller/auth/userInfo` | `api__temu__account` | client→Temu | static | `work/evidence/decoded/api__temu__account.js#L118` |
| POST | `/api/seller/full/flow/analysis/goods/list` | `api__temu__flowAnalysis` | client→Temu | static | `work/evidence/decoded/api__temu__flowAnalysis.js#L93` |
| POST | `/api/v1/coconut/ad/ads_detail` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L48` |
| POST | `/api/v1/coconut/ad/create_ads/create` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L124` |
| POST | `/api/v1/coconut/ad/modify_ad_group` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L169` |
| POST | `/api/v1/coconut/ad/modify_ads` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L137` |
| POST | `/api/v1/coconut/ad/query_mall_goods_list` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L82` |
| POST | `/api/v1/coconut/fast_start/fast_start_modify` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L150` |
| POST | `/api/v1/coconut/pred/getBid` | `api__temu__ads` | client→Temu | static | `work/evidence/decoded/api__temu__ads.js#L114` |
| POST | `/bg-brando-mms/goods/batchSupplierConfirm` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L152` |
| POST | `/bg-lich-mms/cert/product/upload` | `api__temu__productQualification` | client→Temu | static | `work/evidence/decoded/api__temu__productQualification.js#L145` |
| POST | `/bg/cute/api/merchantService/chat/queryMessage` | `api__temu__appeal` | client→Temu | static | `work/evidence/decoded/api__temu__appeal.js#L104` |
| POST | `/bg/cute/api/merchantService/chat/sendMessage` | `api__temu__appeal` | client→Temu | static | `work/evidence/decoded/api__temu__appeal.js#L117` |
| POST | `/bg/quiet/api/auth/obtainCode` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L166` |
| POST | `/bg/quiet/api/mms/key/login` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L119` |
| POST | `/bg/quiet/api/mms/login` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L128` |
| POST | `/bg/quiet/api/mms/userInfo` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L141` |
| POST | `/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L263` |
| POST | `/mms/arbok/product_cert/query/detail` | `api__temu__productQualification` | client→Temu | static | `work/evidence/decoded/api__temu__productQualification.js#L106` |
| POST | `/mms/arbok/product_cert/query/list` | `api__temu__productQualification` | client→Temu | static | `work/evidence/decoded/api__temu__productQualification.js#L83` |
| POST | `/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L178` |
| POST | `/mms/turbo/supplier/pick/out/config/editExpectReceiveArea` | `api__temu__sale` | client→Temu | static | `work/evidence/decoded/api__temu__sale.js#L108` |
| POST | `/mms/turbo/supplier/pick/out/config/pageQuerySkcPickOutConfig` | `api__temu__sale` | client→Temu | static | `work/evidence/decoded/api__temu__sale.js#L98` |
| POST | `/mms/venom/api/supplier/sales/management/listOverall` | `api__temu__sale` | client→Temu | static | `work/evidence/decoded/api__temu__sale.js#L124` |
| POST | `/ms/bg-flux-ms/compliance_property/edit_compliance` | `api__temu__productCompliance` | client→Temu | static | `work/evidence/decoded/api__temu__productCompliance.js#L141` |
| POST | `/ms/bg-flux-ms/compliance_property/page_query` | `api__temu__productCompliance` | client→Temu | static | `work/evidence/decoded/api__temu__productCompliance.js#L91` |
| POST | `/ms/bg-flux-ms/compliance_property/query_detail` | `api__temu__productCompliance` | client→Temu | static | `work/evidence/decoded/api__temu__productCompliance.js#L114` |
| POST | `/phoenix-mms/material/create` | `api__temu__material` | client→Temu | static | `work/evidence/decoded/api__temu__material.js#L102` |
| POST | `/phoenix-mms/material/edit` | `api__temu__material` | client→Temu | static | `work/evidence/decoded/api__temu__material.js#L157` |
| POST | `/phoenix-mms/material/pageQuery` | `api__temu__material` | client→Temu | static | `work/evidence/decoded/api__temu__material.js#L170` |
| POST | `/temu-avi/image-crop` | `api__temu__material` | client→Temu | static | `work/evidence/decoded/api__temu__material.js#L186` |
| POST | `/themis/seller/sku_accessory_list/packing_list_detail` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L90` |
| POST | `/themis/seller/sku_accessory_list/packing_list_edit` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L100` |
| POST | `/themis/seller/sku_accessory_list/polling_todo_info` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L120` |
| POST | `/themis/seller/sku_accessory_list/query_all_info` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L80` |
| POST | `/themis/seller/suit_property/edit` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L70` |
| POST | `/themis/seller/suit_property/edit_maintained` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L140` |
| POST | `/themis/seller/suit_property/new_batch_edit` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L130` |
| POST | `/themis/seller/suit_property/new_query_list` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L57` |
| POST | `/themis/seller/suit_property/query_list` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L42` |
| POST | `/themis/seller/suit_property/suit_detail` | `api__temu__suitProperty` | client→Temu | static | `work/evidence/decoded/api__temu__suitProperty.js#L110` |
| POST | `/visage-agent-seller/product/add` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L167` |
| POST | `/visage-agent-seller/product/draft/add` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L94` |
| POST | `/visage-agent-seller/product/draft/save` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L154` |
| POST | `/visage-agent-seller/product/image/querySuggestSkcColorImage` | `api__temu__material` | client→Temu | static | `work/evidence/decoded/api__temu__material.js#L204` |
| POST | `/visage-agent-seller/product/prop/adjust/task/pageQuery` | `api__temu__propertyTodo` | client→Temu | static | `work/evidence/decoded/api__temu__propertyTodo.js#L85` |
| POST | `/visage-agent-seller/product/prop/adjust/task/reject` | `api__temu__propertyTodo` | client→Temu | static | `work/evidence/decoded/api__temu__propertyTodo.js#L108` |
| POST | `/visage-agent-seller/product/property/edit` | `api__temu__propertyTodo` | client→Temu | static | `work/evidence/decoded/api__temu__propertyTodo.js#L98` |
| POST | `/visage-agent-seller/product/query` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L132` |
| POST | `/visage-agent-seller/product/skc/batch/change/sale/status` | `api__temu__appeal` | client→Temu | static | `work/evidence/decoded/api__temu__appeal.js#L130` |
| POST | `/visage-agent-seller/product/skc/batchOpenJit` | `api__temu__productNuclearPrice` | client→Temu | static | `work/evidence/decoded/api__temu__productNuclearPrice.js#L165` |
| POST | `/visage-agent-seller/product/skc/pageQuery` | `api__temu__product` | client→Temu | static | `work/evidence/decoded/api__temu__product.js#L107` |
| - | `http://127.0.0.1:8000` | `api__temu__request` | client→Temu | static | `work/evidence/decoded/api__temu__request.js#L233` |
| - | `https://ads.temu.com` | `api__temu__request` | client→Temu | static | `work/evidence/decoded/api__temu__request.js#L154` |
| - | `https://agentseller.temu.com` | `api__temu__request` | client→Temu | static | `work/evidence/decoded/api__temu__request.js#L96` |
| POST | `https://agentseller.temu.com/main/authentication` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L168` |
| - | `https://seller.kuajingmaihuo.com` | `api__temu__request` | client→Temu | static | `work/evidence/decoded/api__temu__request.js#L147` |
| POST | `https://seller.kuajingmaihuo.com/login?redirectUrl=https%3A%2F%2Fseller.kuajingmaihuo.com%2Fsettle%2Fsite-main` | `api__temu__accountChinaSite` | client→Temu | static | `work/evidence/decoded/api__temu__accountChinaSite.js#L128` |

## B. 服务端→客户端（api/server/*，经 WS 下发）

| method | path | 模块（模块 ID） | 层 | source | 证据指针 |
|---|---|---|---|---|---|
| - | `/auth/login` | `api__server__auth` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__auth.js#L88` |
| - | `/auth/userinfo` | `api__server__auth` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__auth.js#L98` |
| POST | `/temu/account/report_account_expire` | `api__server__account` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__account.js#L93` |
| POST | `/temu/account/report_cookie` | `api__server__account` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__account.js#L80` |
| - | `/temu/mall/get_cookie` | `api__server__mall` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__mall.js#L88` |
| POST | `/temu/mall/run_self_auto_feature_malls` | `api__server__mall` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__mall.js#L101` |
| POST | `/temu/task_ai/check_point` | `api__server__taskAi` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__taskAi.js#L103` |
| POST | `/temu/task_ai/generate_image` | `api__server__taskAi` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__taskAi.js#L77` |
| POST | `/temu/task_ai/generate_text` | `api__server__taskAi` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__taskAi.js#L90` |
| POST | `/temu/task/add_sub_task` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L101` |
| POST | `/temu/task/add_sub_tasks` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L114` |
| POST | `/temu/task/generate_taotu_title` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L159` |
| POST | `/temu/task/report_status` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L129` |
| POST | `/temu/task/report_sub_task_status` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L146` |
| POST | `/temu/task/start_task` | `api__server__task` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__task.js#L88` |
| - | `/upload/get_upload_params` | `api__server__file` | server→client(WS 侧) | static | `work/evidence/decoded/api__server__file.js#L91` |

## C. 配置/更新域名（config/*）

| method | path | 模块（模块 ID） | 层 | source | 证据指针 |
|---|---|---|---|---|---|
| - | `/public/dist/index.html` | `config__config.default` | local/config | static | `work/evidence/decoded/config__config.default.js#L120` |
| - | `http://127.0.0.1:25101/admin` | `config__config.default` | local/config | static | `work/evidence/decoded/config__config.default.js#L123` |
| - | `http://electron-egg.kaka996.com/` | `config__config.default` | local/config | static | `work/evidence/decoded/config__config.default.js#L105` |
| - | `https://taojinchuhai.com/api` | `config__config.prod` | local/config | static | `work/evidence/decoded/config__config.prod.js#L78` |
| - | `https://taojinchuhai.com/update/` | `config__config.default` | local/config | static | `work/evidence/decoded/config__config.default.js#L97` |
| - | `https://tj.taojinchuhai.com/update/` | `config__config.prod` | local/config | static | `work/evidence/decoded/config__config.prod.js#L82` |

## D. task service / puppeteer 侧（service/*）

| method | path | 模块（模块 ID） | 层 | source | 证据指针 |
|---|---|---|---|---|---|
| POST | `/anniston-agent-seller/sizespec/createSizeSpec` | `service__temu__task__collectProductPublish` | client→Temu | static | `work/evidence/decoded/service__temu__task__collectProductPublish.js#L404` |
| POST | `/anniston-agent-seller/sizespec/query` | `service__temu__task__collectProductPublish` | client→Temu | static | `work/evidence/decoded/service__temu__task__collectProductPublish.js#L393` |
| - | `/bg/quiet/api/mms/userInfo` | `service__lib__temuPuppeteer` | client→Temu | static | `work/evidence/decoded/service__lib__temuPuppeteer.js#L42` |
| - | `/browser/close` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L261` |
| - | `/browser/delete` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L272` |
| - | `/browser/list` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L119` |
| - | `/browser/open` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L196` |
| - | `/browser/update` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L158` |
| - | `/format/avif` | `service__temu__task__collectProductPublish` | client→Temu | static | `work/evidence/decoded/service__temu__task__collectProductPublish.js#L503` |
| - | `/format/jpg` | `service__temu__task__collectProductPublish` | client→Temu | static | `work/evidence/decoded/service__temu__task__collectProductPublish.js#L503` |
| - | `/key/login` | `service__lib__temuPuppeteer` | client→Temu | static | `work/evidence/decoded/service__lib__temuPuppeteer.js#L82` |
| - | `http://127.0.0.1:` | `service__lib__puppeteer-taojin` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-taojin.js#L151` |
| - | `http://127.0.0.1:54345` | `service__lib__puppeteer-bite` | client→Temu | static | `work/evidence/decoded/service__lib__puppeteer-bite.js#L218` |
| - | `https://dl.kwcdn.com/seller-public-file-us-tag/2079f603b6/56888d17d8166a6700c9f3e82972e813.html` | `service__temu__task__collectProductPublish` | client→Temu | static | `work/evidence/decoded/service__temu__task__collectProductPublish.js#L451` |
| - | `https://dl.kwcdn.com/seller-public-file-us-tag/2079f603b6/56888d17d8166a6700c9f3e82972e813.html` | `service__temu__task__publish` | client→Temu | static | `work/evidence/decoded/service__temu__task__publish.js#L638` |
| - | `https://img.kwcdn.com/product/fancy/9e245143-c6ab-4977-bb7d-d3a87a0b273e.jpg` | `service__temu__task__publish.test` | client→Temu | static | `work/evidence/decoded/service__temu__task__publish.test.js#L121` |
| - | `https://img.kwcdn.com/product/fancy/c054ae11-31a8-47e2-82ee-cfd58adfab6b.jpg` | `service__temu__task__publish.test` | client→Temu | static | `work/evidence/decoded/service__temu__task__publish.test.js#L155` |
| - | `https://img.kwcdn.com/product/fancy/d90e2e98-097d-40c4-9910-d487b0e6c27e.jpg` | `service__temu__task__publish.test` | client→Temu | static | `work/evidence/decoded/service__temu__task__publish.test.js#L239` |
| - | `https://img.kwcdn.com/product/fancy/ec9ac116-e6b1-44e0-a2fb-112d459758db.jpg` | `service__temu__task__publish.test` | client→Temu | static | `work/evidence/decoded/service__temu__task__publish.test.js#L200` |
| - | `https://seller.kuajingmaihuo.com/labor/withdraw/apply` | `service__lib__temuPuppeteer` | client→Temu | static | `work/evidence/decoded/service__lib__temuPuppeteer.js#L93` |

## E. 其他（utils/*）

| method | path | 模块（模块 ID） | 层 | source | 证据指针 |
|---|---|---|---|---|---|
| POST | `/anniston-agent-seller/sizespec/createSizeSpec` | `utils__productPublishTemplate` | client→Temu | static | `work/evidence/decoded/utils__productPublishTemplate.js#L331` |
| POST | `/anniston-agent-seller/sizespec/query` | `utils__productPublishTemplate` | client→Temu | static | `work/evidence/decoded/utils__productPublishTemplate.js#L315` |
| - | `https://dl.kwcdn.com/seller-public-file-us-tag/2079f603b6/56888d17d8166a6700c9f3e82972e813.html` | `utils__productPublishTemplate` | client→Temu | static | `work/evidence/decoded/utils__productPublishTemplate.js#L396` |

## 未解出 / 不可达声明

- `api/temu/request.js` 内的 base URL 常量（`https://agentseller.temu.com` / `https://seller.kuajingmaihuo.com` /
  `https://ads.temu.com` / `http://127.0.0.1:8000`）是**多账号/多站点切换用的候选 base**，真实取值由账号对象决定，
  静态不可判定到唯一值；已记录为 `concerns`（详见 `outputs/risk-matrix.json` 的 `R-BASEURL`）。
- 服务端（taojinchuhai.com）向客户端下发的 action 清单不可能从 app.asar 静态穷举（服务端私有），
  已解出的部分见 `docs/contracts/ws-protocol.md`，其余按「不可达 + 依据」记录。

---

## F. 本机工具 API（`server/api-server.mjs`，自研；**不属 app.asar 并集口径**）

> 为什么单列一节而不是塞进 A–E：A–E 五表的口径是「app.asar 静态声明 ∪ 运行日志实证」的**竞品端点并集**
> （`scripts/verify-contract-alignment.mjs` 的 `EXPECT_TOTAL=129` / `EXPECT_BY_GROUP`，以及
> `scripts/verify-logs-evidence.mjs` 的 static 集解析都只认 `## A.`–`## E.` 四个表头）。
> 本机自研路由（`/api/collect/*`、`/api/tasks/*` …）既不是 Temu 端点也不是 taojinchuhai 服务端契约端点，
> 放进 A–E 会直接打破 129 条断言，故本节标题用 `## F.`，两个解析器走到这里会把 group 置 null、**整节不计入**。
> 本节的权威登记位置是 `docs/FEATURES-OUR-TOOL.md §4 API 一览`（`scripts/verify-docs.mjs` 逐行比对该表与
> `server/api-server.mjs` 的路由字面量）；本节只登记 **T2（采集箱服务端 API）** 的新增路由，作为契约侧副记录。
>
> 统一口径（与 A–E 的列不同，这里用「方法 / 路径 / 入参 / 返回 / 门禁」）：
> · 门禁：除 `GET /api/handshake` 外**全部**要求 `X-API-Token`（令牌在 `data/api-token.txt`，0o600），
>   且只放行 `http://localhost:5173|127.0.0.1:5173|localhost:4173|127.0.0.1:4173` + 自有扩展来源的 CORS；**无免鉴权旁路**。
> · 失败一律显式：`{ok:false, error, message}` + 非 2xx（400 入参 / 404 行或分组不存在 / 409 重名 / 401 令牌 / 403 来源）。
> · 写路径：库层每次真写前打印 `[write-manifest]`，先把将写入的列与目标行打进日志，再执行。

| 方法 | 路径 | 入参 | 返回 | 门禁 |
|---|---|---|---|---|
| GET | `/api/collect` | query：`page,size,q,keyword,minPrice,maxPrice,minSales,sort`（既有）+ `goodsId,goodsIdMode(both/exact/fuzzy)`、`extcode,extcodeMode`、`groupId`、`infringementStatus`（整数或 `unset`）、`firstSeenStart/firstSeenEnd`（别名 `start/end`） | `{total,page,size,items:[…16 字段…]}` | 令牌 + CORS |
| GET | `/api/collect/export` | 同上（筛选项与列表**同一份解析**） | `{csv,count}` | 令牌 + CORS |
| GET | `/api/collect/groups` | — | `{ok:true, groups:[{id,name,createTime,updateTime,goodsCount}]}` | 令牌 + CORS |
| POST | `/api/collect/groups` | `{name}` | `{ok:true, group:{id,name,createTime,updateTime}}` | 令牌 + CORS |
| POST | `/api/collect/groups/rename` | `{id,name}` | `{ok:true, updated, group}` | 令牌 + CORS |
| POST | `/api/collect/groups/delete` | `{id}` | `{ok:true, deleted, unbound}`（**级联解绑**：同事务把引用行 `group_id` 置 NULL，`unbound` 记账） | 令牌 + CORS |
| POST | `/api/collect/groups/assign` | `{goodsIds:[…], groupId}`（null ⇒ 解绑） | `{ok:true, updated, goodsIds, groupId, missing}` | 令牌 + CORS |
| POST | `/api/collect/goods/:goodsId/mall` | `{mallId}`（空串/null ⇒ 解绑） | `{ok:true, updated, goodsId, mallId, row}` | 令牌 + CORS |
| POST | `/api/collect/goods/:goodsId/ref-template` | `{refTemplateId}`（空串/null ⇒ 解绑） | `{ok:true, updated, goodsId, refTemplateId, row}` | 令牌 + CORS |
| POST | `/api/collect/goods/:goodsId/group` | `{groupId}`（null ⇒ 解绑） | `{ok:true, updated, goodsIds, groupId, row}` | 令牌 + CORS |
| POST | `/api/collect/goods/:goodsId/edit` | `{fields:{title,en_title,price,sales,tags,keyword}}`（白名单；`goods_id`/`first_seen` 等拒改） | `{ok:true, updated, goodsId, fields, row, editableFields}` | 令牌 + CORS |
| POST | `/api/collect/goods/:goodsId/infringement` | `{status}`（整数/null） | `{ok:true, updated, goodsId, infringementStatus, row}` | 令牌 + CORS |

补充事实（可复算，实测于 T2）：
- `extcode` 不在任何列里，只能 `json_extract` 三条已知路径（`$.extcode` / `$.raw.extcode` / `$.extCode.value`）。
  **代价**：无索引 ⇒ 全表扫 + 逐行 JSON 解析；**实测命中 0 行**（现库 174 行 detail_json 里 `extcode` 键都在但值为 null，
  `extCode` 是 `{value:null,level:null,source:'mPids'}`）。如实登记，不做「假装支持」。
- `infringement_status`：现库 172 行 = 0、140 行 = NULL；`unset` 就是筛 NULL 那一档。
- `first_seen` 是 `new Date().toISOString()` 写的 ISO-8601 UTC 文本 ⇒ 字符串比较即时间比较；
  纯日期上界补 `T23:59:59.999Z`（含当天）。
- 库层约束（`scripts/check-collect-box-schema.mjs` 断言）：`collected_goods` 索引集合必须保持 5 条
  （`idx_price/idx_sales/idx_keyword/idx_mall` + 主键隐式索引）⇒ **T2 不得为筛选加索引**；
  列数 16（13 + 3 新列）⇒ 不得加列。
