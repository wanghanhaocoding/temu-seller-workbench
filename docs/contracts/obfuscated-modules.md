# 混淆模块路径还原报告（obfuscated-modules）

> Run: `20261029-ralph-temu-client-clone` / `run-8b8e1179cd70`
> 目标：对 **6 个路径被混淆的模块**（含 5 个 `api/temu/*` 直连 HTTP 模块 + 2 个 `service/temu/task/*` 任务服务，另核对 2 个任务侧消费方）给出**明确结论**：已解出真实路径/方法 或 不可达+依据。
> 证据指针格式：`<artifact>#L<a>-L<b>`，artifact 为 RUN 相对路径（`work/evidence/decoded/...`，由 `work/clean/<flat>.js` 经 `tools/fmt.cjs` 生成的稳定行号版本）。
> Logs 指针：`logs:<app-YYYYMMDD.log>#L<line>`。

---

## 0. 结论矩阵（先看这里）

| # | 目标模块（扁平名） | 类/服务 | 结论 | 真实 path 数 | confidence |
|---|---|---|---|---|---|
| 1 | `api/temu/productNuclearPrice.js` → `api__temu__productNuclearPrice.js` | `TemuProductNuclearPriceApi` | **已解出** 10/10 方法路径 | 10 个 POST path | high |
| 2 | `api/temu/productPriceAdjust.js` → `api__temu__productPriceAdjust.js` | `TemuProductPriceAdjustApi` | **已解出** 4/4 | 4 个 POST path | high |
| 3 | `api/temu/propertyTodo.js` → `api__temu__propertyTodo.js` | `TemuPropertyTodoApi` | **已解出** 3/3 | 3 个 POST path | high |
| 4 | `api/temu/suitProperty.js` → `api__temu__suitProperty.js` | `TemuSuitPropertyApi` | **已解出** 10/10 | 10 个 POST path | high |
| 5 | `api/temu/productLivePhoto.js` → `api__temu__productLivePhoto.js` | `TemuProductLivePhotoApi` | **已解出** 3/3（`pageInfo` 为本地委托，无独立 path） | 2 个 POST path | high |
| 6 | `service/temu/task/openJit.js` + `closeJit.js` → `service__temu__task__openJit.js` / `service__temu__task__closeJit.js` | `TaskOpenJitService` / `TaskCloseJitService` | **已解出**（task service，本身无 path；还原出跨 4 个模块的调用链：`productNuclearPrice` / `productPriceAdjust` / `api/temu/product` / `api/server/task`） | 5 个上游 API path + 3 个 `/temu/task/*` 自有服务端 path | high |
| 6b | 核对 `service/temu/task/suitProperty.js`、`service/temu/task/propertyTodo.js` | `TaskSuitPropertyService` / `TaskPropertyTodoService` | **已解出**（3/4 号模块的任务侧消费方） | 见 §8 | high |

**没有任何一个模块属于「不可达」**：6 个目标的路径字面量 **100% 由 string-array + RC4 解码器生成且 `(index, key)` 在源码内静态可解析**（见 §1.4 的复核算力：每个文件只有 **1 个** 未解析调用，即数组自偏移 IIFE `(_0xARR, checksum)`，它不是路径）。因此不存在「只在日志里可见、静态不可得」的路径。依据与反证见 §1.4 / §1.6。

---

## 1. 混淆手法与还原方法

### 1.1 混淆器结构（obfuscator.io string-array + 自定义 RC4）

每个模块都是**自包含**的 4 段结构（顺序因文件而异）：

1. **字符串数组工厂**：`function _0x<arr>() { var _0x<pool>=[...116 个 Base64 风格乱码串...]; _0x<arr>=function(){return _0x<pool>;}; return _0x<arr>(); }`
   - 例：`work/evidence/decoded/api__temu__productNuclearPrice.js#L200-L207`（长度为 116 的池）。
2. **解码器**：`function _0x<dec>(idx, key)` —— 先 `idx -= C`（C 由混淆器内联成 `-0x8af+-0x10f1+0xd3f*2` 这类常量表达式，本例 C=222），取池元素，做 Base64→`decodeURIComponent`，再对本机实现的 **RC4**(KSA+PRGA) 用 `key` 异或解密，并用 `_0x<dec>['<cacheKeyBag>'][idx+pool[0]]` 做结果缓存。
   - 例：`work/evidence/decoded/api__temu__productNuclearPrice.js#L1-L51`（`_0xce03`），缓存袋 `_0xce03['nGSiUs']`、缓存键 `idx + _0x46d7()[0]`。
3. **数组自偏移 IIFE**：`(function(f,t){ ... while(!![]){ try{ <parseInt 校验和> if(===t) break; else pool.push(pool.shift()); }catch{ pool.push(pool.shift()); } } })(_0x<arr>, <target>)`
   - 作用：运行时把数组旋转到校验和匹配的位置；**静态还原必须先复现这个旋转**，否则 `arr[idx-C]` 取到错误串（这正是 §1.6 的缺陷成因方向）。
   - 例：`work/evidence/decoded/api__temu__productNuclearPrice.js#L53-L69`（`(_0x46d7, -0xd7ef7+-0x10bad5*0x1+0x28dce9)`）。
4. **类体**：所有**成员名、字符串字面量、连属性访问**都是解码器调用，本地标识符也被改名为 `_0x...`。

### 1.2 decoder 别名链（实例 + 证据）

解码器从不被直接调用，而是经过**两级别名**：

```
work/evidence/decoded/api__temu__productNuclearPrice.js#L52   var _0x15bec7=_0xce03;          // 模块级别名（decoder 真名 → 别名）
work/evidence/decoded/api__temu__productNuclearPrice.js#L82   ,_0x69f396=_0x15bec7;           // 方法内别名（别名 → 方法内别名）
work/evidence/decoded/api__temu__productNuclearPrice.js#L82-L86  this[_0x69f396(0x11d,'6BT5')][_0x69f396(0xf6,_0x145b17._0x2c8b2b)]() …
```

同类实例：

| 文件 | decoder | 模块级别名 | 方法内别名示例 | 证据 |
|---|---|---|---|---|
| productNuclearPrice | `_0xce03` | `_0x15bec7` | `_0x69f396` / `_0x1564d5` / `_0x12e7b9` … | `#L1-L51`、`#L52`、`#L82` |
| productPriceAdjust | `_0x1ff3` | `_0x4c4d92` | `_0x13e251` / `_0x4a13d2` … | `#L1-L51`、`#L52`、`#L81` |
| propertyTodo | `_0x4ff5` | `_0x5eaa5b` | `_0x2b5db6` / `_0x491bf4` … | `#L2-L66`、`#L1`、`#L81` |
| suitProperty | `_0x4b22` | `_0x249ace` | `_0x10e593` / `_0x1eb52a` … | `#L146-L196`、`#L9`、`#L89` |
| productLivePhoto | `_0x2b79` | `_0x566f19` | `_0x4b27ba` / `_0x3ce0f8` … | `#L2-L69`、`#L1`、`#L87` |
| service openJit | `_0x46d5` | `_0x1bf741` | `_0x39e7d2` / `_0x48220` / `_0x45eb2b` … | `#L19-L64`、`#L1`、`#L91` |
| service closeJit | `_0xd5bb` | `_0x2c4abf` | `_0x37652a` / `_0x1eca3b` … | `#L52`、`#L100` |

注意 **suitProperty 的顺序被打乱**：数组工厂 `_0x2b11` 在文件最前（`#L1-L8`），decoder `_0x4b22` 反而在类体之后（`#L146-L196`）。因此「按 decoder 位置切文件」的启发式在这类文件上会失效——必须做全文件的别名定点闭包（见 §1.4）。

### 1.3 RC4 key 的「对象间接引用」（实例 + 证据）

解密 key 不是字面量，而是从**死代码诱饵对象**的属性里读出来；同一个对象里其余属性全是**从未被使用的假 key**：

```
work/evidence/decoded/api__temu__productNuclearPrice.js#L79-L86
  async["page"](_0x246897={...}){
    var _0x145b17={ _0x2c8b2b:'X!m@', _0x15ae44:'2tOf', _0x5665a0:'va2i', _0x5ade85:'tFih' },   // ← 诱饵对象：4 个候选 key
        _0x69f396=_0x15bec7;
    return await this["api"][_0x69f396(0xf6,_0x145b17._0x2c8b2b)]()[_0x69f396(0xf2,'r867')]()[
        _0x69f396(0x149,_0x145b17._0x15ae44)](_0x69f396(0x132,_0x145b17._0x5665a0), …)
```

- 真实 key = `_0x145b17._0x2c8b2b` = `'X!m@'`（→ `getRequest`）；`_0x15ae44='2tOf'`（→ `executeValidResponse`）；`_0x5665a0='va2i'`（→ path）。`'tFih'` 在本方法内**从未被引用**（纯诱饵）。
- 同一模式在 `productNuclearPrice.pageForSemiSupplier`（`_0x3cb555`，`#L88-L96`）、`batchJit`（`_0x290315`，`#L161-L171`）等处重复；service 文件里同样存在（openJit `_0x7ea7bc` `#L82-L91`、`_0x5342e2` `#L88-L90`）。
- **还原做法**：用花括号配对扫描 `var|const|let _0xOBJ={...}` 得到 `_0xOBJ.prop → 值` 的全量映射，再对实参做「数字/字面量/对象属性」三态解析。

### 1.4 还原与复核方法（可复现）

**第一层（已由本 run 前的工具完成）**：`work/tools/deob.cjs` 对每个文件做常量折叠，输出 `work/clean/<flat>.js`（单行，真相源）与 `work/evidence/decoded/<flat>.js`（格式化、稳定行号，本报告引用对象）。

**第二层（本报告新增的独立复核，用于把「已解出」变成可证伪的结论）**：在 Node 中以 `new Function('module','exports','require', <原始混淆源码> + ';return {dec:<decoder>,arr:<arrayFn>}')` 直接**加载原始被混淆模块**（含 §1.1 的旋转 IIFE），从而拿到**运行时真实解码器**，然后：

1. 别名定点闭包：`(_0xX)=(_0xY)(?=[;,)]|$)` 反复迭代，直到别名集合稳定（自动收敛到模块级+方法内全部别名）；
2. 全量 callsite 扫描 + 实参三元解析（`0x…`、`'…'`、`_0xOBJ._0xPROP`）；
3. 对每个 callsite 调 `dec(idx,key)` 求真值；
4. 用真值重建整份源码，再**逐个字符串字面量**与 `work/clean/<flat>.js` 比对。

复核结果（`foldcheck.json`，本 run 生成）：

| 文件 | decoder | 数组长度 | 别名数 | 解析成功 callsite | 未解析 | 字面量比对 | 折叠缺陷 |
|---|---|---|---|---|---|---|---|
| api__temu__productNuclearPrice | `_0xce03` | 116 | 14 | 113 | 1 | 350 vs 350 | **1（见 §1.6）** |
| api__temu__productPriceAdjust | `_0x1ff3` | 64 | 8 | 54 | 1 | 189 vs 189 | 0 |
| api__temu__propertyTodo | `_0x4ff5` | 49 | 7 | 41 | 1 | 145 vs 145 | 0 |
| api__temu__suitProperty | `_0x4b22` | 115 | 14 | 112 | 1 | 334 vs 299（被缺陷串吞引号，见 §1.6） | **2（见 §1.6）** |
| api__temu__productLivePhoto | `_0x2b79` | 68 | 7 | 58 | 1 | 202 vs 202 | 0 |
| service__temu__task__openJit | `_0x46d5` | 230 | 12 | 230 | 1 | 618 vs 618 | 0 |
| service__temu__task__closeJit | `_0xd5bb` | 245 | 18 | 245 | 1 | 660 vs 660 | 0 |
| service__temu__task__suitProperty | `_0x37e8` | 266 | 14 | 266 | 1 | 728 vs 728 | 0 |
| service__temu__task__propertyTodo | `_0x1f3e` | 124 | 6 | 124 | 1 | 356 vs 356 | 0 |

**「未解析 = 1」的解释（即「不可达」的唯一候选，结论：不是路径）**：每个文件恰好有 1 个无法静态解析的调用，就是 §1.1 第 3 步的数组自偏移 IIFE 调用 `(_0x<arr>, <checksum>)` —— 它的第 1 个实参是**函数引用**而非 index/key，属于混淆器骨架，**不产生任何 URL**。例如 `work/evidence/decoded/api__temu__productNuclearPrice.js#L69`、`work/evidence/decoded/api__temu__suitProperty.js#L26`、`work/evidence/decoded/service__temu__task__openJit.js#L18`。

复核命令（只读、可重跑）：

```bash
cd <RUN>/work
node --no-deprecation tools/deob.cjs asar/public/electron/api/temu/productNuclearPrice.js   # decode 报告（strings/unresolvedList）
node --no-deprecation tools/contracts.cjs ../evidence/decoded clean/_contracts.json
```

### 1.5 两层传输层（严禁混层）

| 层 | 底座 | 实现 | 证据 |
|---|---|---|---|
| **A. client → Temu 直连 HTTP** | `https://agentseller.temu.com`（默认）/ `https://seller.kuajingmaihuo.com`（中国站）/ `https://ads.temu.com`（广告） | `api/temu/*.js` 经 `api/temu/request.js`：`getRequest()` → `withGlobalBaseUrl()` → `executeValidResponse(path,{method,body})` | `work/evidence/decoded/api__temu__request.js#L96`（默认 baseUrl）、`#L135-L140`（`withGlobalBaseUrl`）、`#L145-L151`（中国站）、`#L153-L155`（广告）、`#L209`（`baseUrl+path`）、`#L289-L330`（`executeValidResponse`）；facade `work/evidence/decoded/api__temu__index.js#L87-L89`、`#L106-L135` |
| **B. client → 自有服务端（HTTP，非 WS）** | `https://taojinchuhai.com/api` | `api/server/*.js`（任务/账号/文件/商城）；WS 另在 `server/websocket/*` | `work/evidence/decoded/config__config.prod.js#L78`（`apiUrl`/`wsUrl`）、`work/evidence/decoded/api__server__task.js#L88`（`/temu/task/start_task`）、`#L101`、`#L114`、`#L129`、`#L146`、`#L159` |

**归属判定**：
- §2–§6 的 **5 个 `api/temu/*` 模块全部属于 A 层**（client→Temu 直连 HTTP）。其中 `TemuProductApi.editStock`（`work/evidence/decoded/api__temu__product.js#L255-L275`）**不调用 `withGlobalBaseUrl()`** 而直接 `executeValidResponse(path,…)`，即沿用默认 baseUrl —— 注意这个差异，它导致「是否有 `withGlobalBaseUrl`」不能作为「是否 Temu 接口」的判据。
- **§7 的 openJit / closeJit 是 task service，本身不含 URL**：它们组合调用 A 层多个 API + B 层 `/temu/task/*`。

### 1.6 已发现并已定性修正的「折叠缺陷」3 处（原混淆源码无缺陷，缺陷在解码产物里）

| # | 位置 | 产物里的错误字面量 | 正确值（运行时解码器求出） | 依据 |
|---|---|---|---|---|
| D1 | `work/evidence/decoded/api__temu__productNuclearPrice.js#L165`（`batchJit`，`#L160-L172`） | `"D\u000bHHW\u008aùå¡k4³Ë\u008d^h"`（作为属性名访问 request 包装器） | **`withGlobalBaseUrl`** | 原始 callsite：`work/asar/public/electron/api/temu/productNuclearPrice.js` 中 `_0xfb21d7(_0x290315._0x2fd7fe,_0x290315._0x50770a)`，该对象 `_0x290315={…,_0x2fd7fe:0x100,…,_0x50770a:'czZG',…}`；运行时复算 `dec(0x100,'czZG') === 'withGlobalBaseUrl'`；同文件另外 9 个方法处的同名调用折叠后**全部**为 `"withGlobalBaseUrl"`（`#L83`、`#L96`、`#L106`、`#L116`、`#L126`、`#L142`、`#L152`、`#L178`、`#L191`）；独立交叉校验亦显示产物中 `batchJit` 方法体内**不含** `withGlobalBaseUrl`，而其余 9 个方法体均含 |
| D2 | `work/evidence/decoded/api__temu__suitProperty.js#L133`（`newBatchEdit`） | `"\u000b¡\u000f\\"` | **`then`** | 原始 callsite `_0x29e103(0x100,'ezkj')`（`_0x29e103=_0x249ace=_0x4b22`）；运行时复算 `dec(0x100,'ezkj') === 'then'` |
| D3 | `work/evidence/decoded/api__temu__suitProperty.js#L143`（`editMaintained`） | `"\u000b¡\u000f\\"` | **`then`** | 原始 callsite `_0x10b8bb(0x100,'ezkj')`；同上复算 |

- 影响面：**只影响这两处「请求包装器的链式方法名」的文档转录**，不影响任何 URL、method、body（这些字面量在产物里完好）。
- 根因**未定位**（confidence: low，已记入 fragment `concerns`）：不是「单纯取错数组下标/用错 key」——对 productNuclearPrice 把该文件**全部 106 个候选 key × 全部 116 个数组下标**穷举解码，**没有任何组合**等于该错误串；且其余 112 个 callsite 与产物完全一致，说明旋转与解密实现是对的。倾向「折叠工具内部的跨 callsite/跨文件记忆化污染」，但未取得证据，故不做结论。

---

## 2. 模块 1：`api/temu/productNuclearPrice.js`

- 模块 ID：`work/asar/public/electron/api/temu/productNuclearPrice.js`（单行）
- 扁平名：`api__temu__productNuclearPrice.js`；证据文件：`work/evidence/decoded/api__temu__productNuclearPrice.js`
- **类名：`TemuProductNuclearPriceApi`**（`#L70`），`constructor(api)` 保存 `this["api"]`（`#L71-L74`）
- facade 访问器：`TemuApi.nuclearPrice()` → `new TemuProductNuclearPriceApi(this)`（`work/evidence/decoded/api__temu__index.js#L112-L114`）
- 统一出参约定：`executeValidResponse(...)["then"](r => r["result"])`；仅 `getSuggestSupplyPrice` 走 `r?.result?.priceReviewItemList[0]`。
- 层：**A（client→Temu 直连 HTTP）**，均 `method:"POST"`，`baseUrl = https://agentseller.temu.com`。

| 成员 | method | 真实 path（baseUrl + 下列 path） | 入参 | 出参 | 调用方 | 证据指针 |
|---|---|---|---|---|---|---|
| `page` | POST | `/api/kiana/mms/robin/searchForChainSupplier` | `{pageNum:1,pageSize:10,leafCatIdList:[],priceReviewStatusList:[1],secondarySelectStatusList:[7],supplierTodoTypeList:[]}`（默认值，可覆盖） | `result`（调用方读 `dataList[]`、`skcList[].skcId`） | openJit.`loopJit`、closeJit.`getCloseJitSubTasks`、nuclearPrice、removedNoSales | `#L75-L87`；`#L83`（path） |
| `pageForSemiSupplier` | POST | `/api/kiana/mms/robin/searchForSemiSupplier` | 同上（`priceReviewStatusList:[1]`、`secondarySelectStatusList:[7]`） | `result` | nuclearPrice（`type===0` 分支） | `#L88-L100`；`#L96` |
| `submitPrice` | POST | `/api/kiana/mms/magneto/price/bargain-no-bom` | 业务体（调用方直接传对象） | `result` | nuclearPrice | `#L101-L110`；`#L106` |
| `submitPriceForSemiSupplier` | POST | `/api/kiana/magnus/mms/price/bargain-no-bom/batch` | 业务体 | `result` | nuclearPrice | `#L111-L120`；`#L116` |
| `rejectPrice` | POST | `/api/kiana/mms/magneto/api/price-review-order/no-bom/review` | `priceOrderId`（字符串）→ body `{priceOrderId}` | `result` | nuclearPrice | `#L121-L133`；`#L126` |
| `batchPrice` | POST | `/api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click` | `{items:[],rejectOrderIdList:[]}`（默认） | `result` | 未在本 run 解码范围内发现调用点 | `#L134-L146`；`#L142` |
| `batchConfirm` | POST | `/bg-brando-mms/goods/batchSupplierConfirm` | `supplierConfirmReqList`（数组）→ body `{supplierConfirmReqList}` | `result` | `service/temu/task/productConfirm.js` | `#L147-L159`；`#L152` |
| `batchJit` | POST | `/visage-agent-seller/product/skc/batchOpenJit` | `productSkcSubSellModeReqList`（数组，元素 `{productId,productSkcId}`）→ body 同名键 | `result`（调用方读 `handleProductFailedMsgList[]`） | **`service/temu/task/openJit.js`（本 run 核心）** | `#L160-L172`；`#L165`（path 完好；同处第 3 段方法名折叠缺陷 D1） |
| `batchCloseJit` | POST | `/mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit` | `productSkcIdList`（数组）→ body 同名键 | `result` | **`service/temu/task/closeJit.js`** | `#L173-L185`；`#L178` |
| `getSuggestSupplyPrice` | POST | `/api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query` | `orderId` → body `{orderIds:[orderId]}` | `result.priceReviewItemList[0]` | nuclearPrice | `#L186-L199`；`#L191` |

日志侧证据（source = static+log）：
- `logs:app-20260826.log#L190442` → `2026-08-26 17:26:01,146 ERROR 32940 请求url:  /visage-agent-seller/product/skc/batchOpenJit`
- `logs:app-20260809.log#L140312` → `… 请求url:  /api/kiana/mms/robin/searchForChainSupplier`
- `logs:app-20260804.log#L14896` → `fetchRetry error https://agentseller.temu.com/bg-brando-mms/goods/batchSupplierConfirm AbortError…`（同时验证 baseUrl+path 拼接）
- `logs:app-20261008.log#L492058` → `… 请求url:  /api/kiana/mms/magneto/price/bargain-no-bom`

---

## 3. 模块 2：`api/temu/productPriceAdjust.js`

- 模块 ID：`work/asar/public/electron/api/temu/productPriceAdjust.js`；证据：`work/evidence/decoded/api__temu__productPriceAdjust.js`
- **类名：`TemuProductPriceAdjustApi`**（`#L70`）；facade：`TemuApi.priceAdjust()`（`api__temu__index.js#L115-L117`）
- 层 A，全部 POST，baseUrl `https://agentseller.temu.com`；统一 `then(r=>r.result)`。

| 成员 | method | 真实 path | 入参 | 出参 | 调用方 | 证据指针 |
|---|---|---|---|---|---|---|
| `page` | POST | `/api/kiana/mms/magneto/price-adjust/page-query` | `{pageInfo:{pageSize:100,pageNo:1}}`（默认） | `result`（调用方读 `result.list[]`，元素含 `adjustId`） | `service/temu/task/productPriceAdjust.js` | `#L75-L89`；`#L85` |
| `batchRejectPrice` | POST | `/api/kiana/mms/gmp/bg/magneto/api/price-adjust/batch/adjust` | `(adjustIds[], reason)` → body `{adjustList:[{adjustId,result:2,reason}]}` | `result` | `service/temu/task/productPriceAdjust.js` | `#L90-L105`；`#L95` |
| `batchQueryPrice` | POST | `/api/kiana/mms/magneto/price-adjust/product-adjust-query` | `(supplierId, productIds[])` → body `{items:[{productId,supplierId:parseInt(supplierId)}]}` | `result`（调用方读 `result.adjustResult`） | **`service/temu/task/closeJit.js`（调价链路）** | `#L106-L121`；`#L111` |
| `batchAdjust` | POST | `/api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice` | 业务体（closeJit 传 `{adjustReason:1,adjustItems:[…],operateSource:30}`） | `result` | **`service/temu/task/closeJit.js`** | `#L122-L132`；`#L127` |

日志侧：本 run 日志中未检索到 `price-adjust/page-query`、`product-adjust-query`、`gmpProductBatchAdjustPrice`（`grep -rl` 命中 0 文件）→ 该模块为 **static-only（source=static）**，依据是 logs 覆盖期为 2.3.7（见包版本 2.4.32 与 `current version: 2.3.7` 的落差，EVIDENCE-PACK §4）。

---

## 4. 模块 3：`api/temu/propertyTodo.js`

- 模块 ID：`work/asar/public/electron/api/temu/propertyTodo.js`；证据：`work/evidence/decoded/api__temu__propertyTodo.js`
- **类名：`TemuPropertyTodoApi`**（`#L70`）；facade：`TemuApi.propertyTodo()`（`api__temu__index.js#L133-L135`）
- 层 A，全部 POST，统一 `then(r=>r.result)`。

| 成员 | method | 真实 path | 入参 | 出参 | 调用方 | 证据指针 |
|---|---|---|---|---|---|---|
| `pageQuery` | POST | `/visage-agent-seller/product/prop/adjust/task/pageQuery` | `{}`（默认）→ body `{page:1,pageSize:10,...params}` | `result` | `service/temu/task/propertyTodo.js`（`#L67`、`#L76`）、`service/temu/task/propertyConfirm.js` | `#L78-L92`；`#L85` |
| `editProperty` | POST | `/visage-agent-seller/product/property/edit` | 业务体（直接透传） | `result` | `service/temu/task/propertyTodo.js`（`#L132`）、`propertyConfirm.js` | `#L93-L102`；`#L98` |
| `reject` | POST | `/visage-agent-seller/product/prop/adjust/task/reject` | 业务体（直接透传） | `result` | `propertyConfirm.js` | `#L103-L113`；`#L108` |

日志侧证据：`logs:app-20261018.log#L73445` → `… 请求url:  /visage-agent-seller/product/prop/adjust/task/reject`（`pageQuery`/`property/edit` 未在日志出现）。

---

## 5. 模块 4：`api/temu/suitProperty.js`

- 模块 ID：`work/asar/public/electron/api/temu/suitProperty.js`；证据：`work/evidence/decoded/api__temu__suitProperty.js`
- **类名：`TemuSuitPropertyApi`**（`#L27`）；facade：`TemuApi.suitProperty()`（`api__temu__index.js#L127-L129`）
- 层 A，全部 POST，**path 前缀为 `/themis/seller/…`**，统一 `then(r=>r.result)`。
- 混淆结构特殊性：数组工厂 `_0x2b11` 在 `#L1-L8`（文件头），decoder `_0x4b22` 在 `#L146-L196`（类体之后），别名在 `#L9`。**该文件含 2 处折叠缺陷 D2/D3（`then`）**，见 §1.6。

| 成员 | method | 真实 path | 入参 | 出参 | 调用方 | 证据指针 |
|---|---|---|---|---|---|---|
| `queryList` | POST | `/themis/seller/suit_property/query_list` | `{}` → body `{maintainStatusList:[1],page:1,pageSize:10,...params}` | `result` | 本 run 解码范围内的 service 未调用（仅 API 侧） | `#L35-L49`；`#L42` |
| `newQueryList` | POST | `/themis/seller/suit_property/new_query_list` | `{}` → body `{maintainStatus:1,page:1,pageSize:10,...params}` | `result` | **`service/temu/task/suitProperty.js#L115`** | `#L50-L64`；`#L57` |
| `edit` | POST | `/themis/seller/suit_property/edit` | 业务体 | `result` | 同上范围未调用 | `#L65-L74`；`#L70` |
| `v2Info` | POST | `/themis/seller/sku_accessory_list/query_all_info` | 业务体 | `result` | 同上范围未调用 | `#L75-L84`；`#L80` |
| `packingListDetail` | POST | `/themis/seller/sku_accessory_list/packing_list_detail` | 业务体 | `result` | **`service/temu/task/suitProperty.js#L241`** | `#L85-L94`；`#L90` |
| `packingListEdit` | POST | `/themis/seller/sku_accessory_list/packing_list_edit` | 业务体 | `result` | **`service/temu/task/suitProperty.js#L248`** | `#L95-L104`；`#L100` |
| `suitDetail` | POST | `/themis/seller/suit_property/suit_detail` | 业务体 | `result`（调用方读 `customsSkuItemList`） | **`service/temu/task/suitProperty.js#L258`** | `#L105-L114`；`#L110` |
| `pollingTodoInfo` | POST | `/themis/seller/sku_accessory_list/polling_todo_info` | 业务体 | `result`（调用方读 `needPolling`） | **`service/temu/task/suitProperty.js#L292`** | `#L115-L124`；`#L120` |
| `newBatchEdit` | POST | `/themis/seller/suit_property/new_batch_edit` | 业务体 | `result`（**产物此处 `then` 被折叠错误 D2**） | **`service/temu/task/suitProperty.js#L276`** | `#L125-L134`；`#L130`；缺陷 `#L133` |
| `editMaintained` | POST | `/themis/seller/suit_property/edit_maintained` | 业务体 | `result`（**产物此处 `then` 被折叠错误 D3**） | 本 run 解码范围内未调用 | `#L135-L145`；`#L140`；缺陷 `#L143` |

日志侧：`/themis/seller/...` 在 282 个日志文件中命中 **0** → static-only。

---

## 6. 模块 5：`api/temu/productLivePhoto.js`

- 模块 ID：`work/asar/public/electron/api/temu/productLivePhoto.js`；证据：`work/evidence/decoded/api__temu__productLivePhoto.js`
- **类名：`TemuProductLivePhotoApi`**（`#L78`）；facade：`TemuApi.livePhoto()`（`api__temu__index.js#L106-L108`）
- 层 A，全部 POST（`/api/flash/real_picture/*`）；`pageInfo` 是**本地委托**，不产生新 path。

| 成员 | method | 真实 path | 入参 | 出参 | 调用方 | 证据指针 |
|---|---|---|---|---|---|---|
| `page` | POST | `/api/flash/real_picture/list` | `{page:1,page_size:10}` → body `{page:1,page_size:10,...params}`（含 `spu_id_list`） | `result`（调用方读 `result.total`、`result.items`） | `service/temu/task/compliance.js#L342`、`orderCompliance.js` | `#L83-L98`；`#L91` |
| `pageInfo` | POST（**复用 `page`**） | **本地委托 → `/api/flash/real_picture/list`** | `spuId` → `this["page"]({spu_id_list:[spuId]})` | `result.items[0]` | `service/temu/task/compliance.js#L326`、`orderCompliance.js#L167`/`#L171` | `#L99-L107` |
| `updateByTemplate` | POST | `/api/flash/real_picture/upload_new` | `(positionDetail, product)`；本地前置校验 `positionDetail.position_detail.length < 2` → `throw new Error("实拍图位置数量不足")`；body `{confirm_type:4,spu_id,goods_id,real_picture_info_list:[{position:1,is_same_sku:…,sku_photo_info_list: product.sku_info.map(…)} ,{position:2,…}]}` | `result` | `service/temu/task/compliance.js#L369`、`orderCompliance.js#L175` | `#L109-L135`；`#L115` |

日志侧证据（source = static+log）：
- `logs:app-20260801.log#L19452` → `… 请求url:  /api/flash/real_picture/list`
- `logs:app-20260801.log#L19317` → `… 请求url:  /api/flash/real_picture/upload_new`

---

## 7. 模块 6：task service `openJit` / `closeJit`

> **这两个不是 HTTP API 模块**：本身**没有任何 URL 字面量**（全文件 0 个 `executeValidResponse`/path），而是**编排器**——调用 §2–§5 的 TemuApi 方法 + `api/server/task.js`（B 层 `/temu/task/*`）。因此「真实 path」通过调用链还原。

### 7.1 `service/temu/task/openJit.js` → `service__temu__task__openJit.js`

- **服务类：`TaskOpenJitService`**（`#L80`），全静态方法：`doTask`（`#L81`）、`loopJit`（`#L116`）、`loopStock`（`#L198`）、`doStock`（`#L272`）
- 依赖：`api/server/task`(B)、`api/temu/lib/account`、`api/temu`(facade)、`utils/logger`、`api/temu/error/accountExpireError`、`utils/retry`、`service/taskStatus`、`p-limit`（`#L76-L79`）
- 混淆结构：decoder `_0x46d5`（`#L19-L64`）、别名 `_0x1bf741`（`#L1`）、数组 `_0x249e`（`#L295+`）

成员方法表：

| 成员 | 作用 | 调用的 API 方法（→ 真实 path） | 证据指针 |
|---|---|---|---|
| `doTask(params)` | 入口：`TaskApi.startTask(taskId,[])`；`TemuAccount.buildByTask(params)` → `new TemuApi(account)`；初始化 `reportData{jitCount,jitFailCount,stockCount,stockFailCount}`；按 `data.enableJit` / `data.enableStock` 分支；返回 `{message:"执行完成"}` | `POST https://taojinchuhai.com/api/temu/task/start_task` | `#L81-L114`；`#L86`（buildByTask）；`#L97`（enableJit） |
| `loopJit(task, temuApi)` | 分页查待 JIT 列表 → 拉商品页 → 组 `{productId,productName,productSkcId}` → 批量开 JIT → 并发写子任务（`pLimit(3)`）→ 上报统计 → `sleep(5s)`；`TaskStatusService.isRunning` 可中断 | ① `nuclearPrice().page({...})` → `POST /api/kiana/mms/robin/searchForChainSupplier`（`#L138`）<br>② `product().page({productIds,page:1,pageSize:100,isJitForMms:false})` → `POST /visage-agent-seller/product/skc/pageQuery`（`#L140`）<br>③ `nuclearPrice().batchJit([{productId,productSkcId}])` → `POST /visage-agent-seller/product/skc/batchOpenJit`（`#L168`）<br>④ `TaskApi.addSubTask` / `TaskApi.reportStatus` → `POST /temu/task/add_sub_task` / `POST /temu/task/report_status`（`#L186`、`#L194`） | `#L116-L197` |
| `loopStock(task, temuApi)` | 分页查待核价/库存商品（`isJitForMms:true`、`jitStockQuantitySection`）→ 每个商品 `doStock` → 并发 `pLimit(3)` 写子任务 → 上报 → `sleep(5s)` | ① `product().page({page,pageSize:100,isJitForMms:true,jitStockQuantitySection:{leftValue:0,rightValue:0}})` → `POST /visage-agent-seller/product/skc/pageQuery`（`#L221`）<br>② `TaskApi.addSubTask` / `TaskApi.reportStatus`（`#L236`、`#L267`） | `#L198-L271` |
| `doStock(task, temuApi, product, skuSummaries, stockNum)` | 过滤 `virtualStock===0` 的 SKU，组装 `skuVirtualStockChangeList`；为空则返回 `false` | `product().editStock(productId,[{productSkcId,stockUpdateSource:1,skuVirtualStockChangeList:[{productSkuId,currentStockAvailable,virtualStockDiff}]}])` → **`POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock`**（注意：`TemuProductApi.editStock` **不带 `withGlobalBaseUrl`**） | `#L272-L293`；调用点 `#L288`；path 证据 `api__temu__product.js#L255-L275`（path 在 `#L263`） |

日志侧证据：`logs:app-20260826.log#L190442`（batchOpenJit）、`logs:app-20260824.log#L139` → `fetchRetry error https://agentseller.temu.com/darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock AbortError…`（同时验证 B 层无关、A 层 baseUrl 拼接）。

### 7.2 `service/temu/task/closeJit.js` → `service__temu__task__closeJit.js`

- **服务类：`TaskCloseJitService`**（`#L88`），静态方法：`doTask`（`#L89`）、`loopCloseJit`（`#L155`）、`selectCloseJitByProducts`（`#L198`）、`getCloseJitSubTasks`（`#L206`）、`batchCloseJit`（`#L226`）、`loopChangePrice`（`#L249`）、`selectChangePriceByProducts`（`#L287`）、`batchChangePrice`（`#L302`）、`doChangePrice`（`#L320`）、`calcPrice`（`#L345`）
- decoder `_0xd5bb`、别名 `_0x2c4abf`（`#L52`）

成员方法表 + 调用链：

| 成员 | 作用 | 调用的 API 方法（→ 真实 path） | 证据指针 |
|---|---|---|---|
| `doTask(params)` | `TaskApi.startTask`；`reportData{changePriceCount,changePriceFailCount,closeJitCount,closeJitFailCount}`；`selectMode: "product"` 走 select* 分支，否则走 loop*（`"category"` 时带 `catIds`）；`data.changePrice` 与 `data.closeJit` 可独立开关；返回 `{message:"执行完成"}` | `POST /temu/task/start_task` | `#L89-L154`；`#L103`（reportData）；`#L113`/`#L132`（分支） |
| `loopCloseJit(task, api, filter)` | 分页 `product().page({page,pageSize:50,isJitForMms:true,...filter})` → 去重 → `getCloseJitSubTasks` → `batchCloseJit` → `reportStatus` → `sleep(sleepTime默认5s)` | ① `POST /visage-agent-seller/product/skc/pageQuery`（`#L172`）<br>② `POST /temu/task/report_status`（`#L181`） | `#L155-L197` |
| `getCloseJitSubTasks(api, skcIds[])` | 用核价待办接口按 `jitStatus:1`+`productSkcIdList` 过滤出 `closeJitStatus===0 && applyJitStatus===0` 的 SKC | `nuclearPrice().page({pageNum:1,pageSize:50,removeStatus:0,jitStatus:1,supplierTodoTypeList:[],productSkcIdList:skcIds})` → `POST /api/kiana/mms/robin/searchForChainSupplier` | `#L206-L225`；`#L210` |
| `batchCloseJit(task, api, items[])` | 50 个一批：`nuclearPrice().batchCloseJit(skcIds)` → `TaskApi.addSubTasks(成功/失败)` → 统计 | `POST /mms/scp/sale/strategy/api/supplier/close/jit/doCloseJit`（`#L236`）；`POST /temu/task/add_sub_tasks` | `#L226-L248` |
| `loopChangePrice(task, api, filter)` | 分页 `product().page({page,pageSize:100,isJitForMms:true,...filter})` → `buildProductSubTasks` → `batchChangePrice` → `sleep` | `POST /visage-agent-seller/product/skc/pageQuery`（`#L268`） | `#L249-L286` |
| `batchChangePrice` | `doChangePrice` → 成功 `TaskApi.addSubTasks(status:10)` / 失败 `status:20` + 统计 | `POST /temu/task/add_sub_tasks` | `#L302-L319` |
| `doChangePrice(task, api, subTasks, changeType, changeValue)` | ① `priceAdjust().batchQueryPrice(mallThirdId, productIds[])` → `adjustResult`；逐 SKU 过滤 `forbid`、`calcPrice` 算目标供货价、`syncPurchasePrice:1`；② `priceAdjust().batchAdjust({adjustReason:1,adjustItems,operateSource:30})` | ① `POST /api/kiana/mms/magneto/price-adjust/product-adjust-query`（`#L324`）<br>② `POST /api/kiana/mms/gmp/bg/magneto/api/price/priceAdjust/gmpProductBatchAdjustPrice`（`#L343`） | `#L320-L344` |
| `calcPrice(changeType, changeValue, originPrice)` | `1` → 按比例 `originPrice * (changeValue/100)`；`2` → 减固定额 `originPrice - changeValue`；否则 `throw new Error("不支持的核价类型")` | — | `#L345-L356` |

**结论行（模块 6）**：openJit / closeJit **已解出**：二者为纯编排层（无自有 URL），其真实端点完全由 §2（`productNuclearPrice`）、§3（`productPriceAdjust`）、`api/temu/product`（`page`/`editStock`）与 B 层 `api/server/task` 决定，上表给出逐调用点指针。**不存在不可达路径**。

---

## 8. 附：任务侧消费方核对（3/4 号模块的消费方）

### 8.1 `service/temu/task/suitProperty.js` → `service__temu__task__suitProperty.js`
- 服务类 `TaskSuitPropertyService`（`#L91`）：`doTask`（`#L92`）、`loop`（`#L104`）、`initProductPageMap`（`#L184`）、`fetchTemplateProduct`（`#L211`）、`submitNewFlow`（`#L237`）、`pollingForChaosId`（`#L284`）
- 消费 §5 的 API（→ 真实 path）：

| 调用点 | API 方法 | → path | 证据指针 |
|---|---|---|---|
| `#L115` | `suitProperty().newQueryList(params)` | `/themis/seller/suit_property/new_query_list` | `#L115` ↔ `api__temu__suitProperty.js#L50-L64` |
| `#L241` | `suitProperty().packingListDetail(...)` | `/themis/seller/sku_accessory_list/packing_list_detail` | `#L241` |
| `#L248` | `suitProperty().packingListEdit(...)` | `/themis/seller/sku_accessory_list/packing_list_edit` | `#L248` |
| `#L258` | `suitProperty().suitDetail(...)` | `/themis/seller/suit_property/suit_detail` | `#L258`（返回 `customsSkuItemList`，`#L262` 校验非空） |
| `#L276` | `suitProperty().newBatchEdit(...)` | `/themis/seller/suit_property/new_batch_edit` | `#L276`（**该 API 方法的 `then` 在产物中被折叠为错误串，见 D2**） |
| `#L292` | `suitProperty().pollingTodoInfo(...)` | `/themis/seller/sku_accessory_list/polling_todo_info` | `#L292`（读 `needPolling`，`#L299`） |

### 8.2 `service/temu/task/propertyTodo.js` → `service__temu__task__propertyTodo.js`
- 服务类 `TaskPropertyTodoService`（`#L34`）：`doTask`（`#L35`）、`doPropertyTodo`（`#L61`）
- 消费 §4 的 API：`propertyTodo().pageQuery`（`#L67`、`#L76` → `/visage-agent-seller/product/prop/adjust/task/pageQuery`）、`propertyTodo().editProperty`（`#L132` → `/visage-agent-seller/product/property/edit`）
- 额外消费方：`service/temu/task/propertyConfirm.js`（`pageQuery` / `editProperty` / `reject`）

---

## 9. 反证与残余风险（自检）

1. **路径是否可能只在日志里**？否。6 个目标模块的每一个 path 都能在 `work/evidence/decoded/*` 里以字面量取到，且 §1.4 的独立复核用**运行时解码器**重建了全部 callsite（除 1 个非路径的自偏移 IIFE）。日志仅用于**旁证**（3 个模块 static+log，3 个 static-only）。
2. **`withGlobalBaseUrl` 是否等于「Temu 接口」**？不等于。`TemuProductApi.editStock`（`api__temu__product.js#L263`）不调用它但仍是 Temu 接口；因此本报告对 5 个 `api/temu/*` 模块的归属判定依据是**模块归属 + baseUrl 默认值**（`api__temu__request.js#L96`），而非该链式调用是否存在。
3. **`productLivePhoto` 的 `pageInfo` 是否有独立 path**？没有，是 `page` 的本地封装（`#L99-L107`），若按「path 数」计数必须记为 2。
4. **产物折叠缺陷（D1/D2/D3）**：已定性并给出正确值；但**根因未定位**（confidence low）。若后续有人依据产物文本做自动化代码生成，需对这两处做修正，否则会生成 `obj["D\u000b…"]()` 这类无效调用。
5. **`foldcheck.json` 与 `work/evidence/decoded` 的行号稳定性**：本报告所有 `#L` 均指 `work/evidence/decoded/<flat>.js`（由 `tools/fmt.cjs` 生成，重跑同版本工具输出行号不变）。`work/clean/<flat>.js` 为单行，不做行号引用。
6. **未覆盖项（本 run 明确不做）**：ads 推广、商品发布（publish/collectProductPublish/productConfirm）、套图 AI 出图（taotu/aiDraw/aiDrawText/photoshop）按 EVIDENCE-PACK §5 仅为「已确认卡住」，本报告不涉及。
