# 竞品 2.4.34 变更清单

> 对比对象：`Temu管理工具-win-2.4.34-x64.exe`（安装于 `D:\Users\wanghanhao\AppData\Local\Programs\temu-manage-client`，
> 11-07 23:07 自动更新；`resources/app.asar` 内部 `package.json` 的 `version` 即 2.4.34）。
> 基准：`docs/research/app-extract2/`（上一次逆向，10-29 产出）。
> 本次产物：`docs/research/app-extract3/`——`raw/` 为原始提取（107 个文件，含逐文件 sha256 的 `_manifest.json`），
> `clean/` 为反混淆产物（105 个）。
>
> **顺序：先读本文的「结论」与「方法学局限」两节，再读明细。** 局限直接决定了下面每一条「未见变化」的可信边界。

### 复现方式（工具已入库在 `tools/`）

```bash
ASAR="D:/Users/wanghanhao/AppData/Local/Programs/temu-manage-client/resources/app.asar"

# 1) 看整包结构 / 列目录
node docs/research/app-extract3/tools/asar-tree.mjs "$ASAR"
node docs/research/app-extract3/tools/asar-ls.mjs   "$ASAR" public/electron/

# 2) 提取（不带整包解，按路径直读）
node docs/research/app-extract3/tools/asar-extract.mjs \
  "$ASAR" docs/research/app-extract3/raw public/electron/ utils/temuAnticontent/temuLib.js

# 3) 反混淆（复用 app-extract2/tools 的 deob2.mjs + fold.mjs）
node docs/research/app-extract3/tools/deob-batch.mjs

# 4) 与旧版对比（两个维度，路径需在仓库根下执行）
node docs/research/app-extract3/tools/diff-semantic.mjs   # 语义字符串
node docs/research/app-extract3/tools/diff-shape.mjs      # 控制流构件
```

`asar-read.mjs` 是头部读取器：直接解析 asar 的 `size + JSON header`，按需读取单文件，
不用把 115 MB 的包整个解开（也正是因为这样，才能只花 1.46 MB 就把逻辑层拿下来）。

---

## 一、结论

**2.4.34 没有改动我们已复刻的功能面。**

两条独立证据：

| 证据 | 结果 |
|---|---|
| **任务注册表**（`service/task.js`）：旧版 `deob/task_service.pretty.js` vs 新版 `clean/service/task.clean.js` | 两版的字符串集合**逐字一致**（36 项，连顺序都一样） |
| **13 个同口径文件**的控制流构件（`function` / `=>` / `if` / `for` / `await` / `try` 计数） | 全部一致；语义字符串（接口路径 / 导入路径 / URL / 中文文案）也一致 |

初版对比曾报 `orderCutout` 新增一条中文文案 `生成图片失败`，经复核为**假阳性**——该文案在旧 `orderCutout.pretty.js`、
旧 `orderCutout.deob.js`、新 `orderCutout.clean.js` 三个产物里**都是 1 处**。成因见「方法学局限」第 3 条。

**为什么看起来「更新了」却没变化**：日志里可见该客户端更新极频繁
（`2.3.7 → 2.3.30 → 2.3.33 → 2.4.1 → 2.4.4 → 2.4.9 → 2.4.10 → 2.4.15 → 2.4.21 → 2.4.22 → 2.4.26 → 2.4.27 → 2.4.32 → 2.4.34`），
绝大多数是补丁级发布，不动功能面。

---

## 二、方法学局限（先读这节）

1. **没有旧版二进制，无法做文件清单级 diff。**
   更新器缓存只剩 2.4.34 一个安装包（`installer.exe` 与 `pending/Temu管理工具-win-2.4.34-x64.exe` 的 sha256 相同，
   是同一个文件），机器上没有更早的副本。因此**「新增 / 删除文件」这一层无法判定**——
   只能对**旧版已提取过的那些文件**做内容对比。
2. **反混淆只解字符串与常量，不解标识符。**
   工具链 `deob2.mjs`（字符串数组解码 + 对象成员映射）→ `fold.mjs`（常量折叠）保留混淆前导码，
   残留 `_0x` 标识符 200+ 个（与旧版产物同量级：新 245 / 旧 247，说明口径一致）。
   所以逐字节文本比对**不可用**，对比改以「语义字符串集合 + 控制流构件计数」为准。
3. **前导码切片对「不同处理口径」的文件会失真。**
   `deob/*.pretty.js`（旧）与 `clean/*.clean.js`（新）不是同一处理层级，切片后长度差异明显
   （如 `orderCutout` 13185 → 11598、`photoshop` 13542 → 12474），会制造假阳性。
   这类对比已在明细里标为**无基准**。
4. **「未见变化」的边界**：它意味着**字符串与语句结构不变**。
   纯逻辑改动若既不引入字符串、也不改变构件计数（例如调整判断顺序、换一个已存在的字段名、
   改一个数字常量），本方法**发现不了**。数字常量尤其不可靠——旧 12 次 / 新 112 次的差异
   既可能是真改，也可能是折叠效果差异，故本次**不把数字差异当作变更证据**。

---

## 三、明细：旧版已有基准的文件

口径：**同层级**（旧 `clean` vs 新 `clean`）。

| 旧产物 | 新产物 | 剥离前导码后长度 | 控制流构件 | 语义字符串 |
|---|---|---|---|---|
| `api_server_file.js.clean.js` | `api/server/file.clean.js` | 6973 → 7000 | 一致 | 一致 |
| `api_server_request.js.clean.js` | `api/server/request.clean.js` | 6181 → 6015 | 一致 | 一致 |
| `api_server_task.js.clean.js` | `api/server/task.clean.js` | 6064 → 6159 | 一致 | 一致 |
| `taskAi.clean.js` | `api/server/taskAi.clean.js` | 4842 → 4781 | 一致 | 一致 |
| `utils_taskAi.js.clean.js` | `utils/taskAi.clean.js` | 5005 → 4931 | 一致 | 一致 |
| `service_taotu.js.clean.js` | `service/taotu.clean.js` | 4975 → 5178 | 一致 | 一致 |
| `service_temu_task_adsFastStart.js.clean.js` | `service/temu/task/adsFastStart.clean.js` | 12825 → 12544 | 一致 | 一致 |
| `service_temu_task_aiGenerateTaotuTitle.js.clean.js` | `service/temu/task/aiGenerateTaotuTitle.clean.js` | 13430 → 13298 | 一致 | 一致 |
| `aiDraw.clean.js` | `service/temu/task/aiDraw.clean.js` | 17867 → 18168 | 一致 | 一致 |
| `aiDrawText.clean.js` | `service/temu/task/aiDrawText.clean.js` | 11076 → 11122 | 一致 | 一致 |

**口径不同、只能标为「无基准」的 3 个**（旧 `deob/*.pretty.js` vs 新 `clean/*.clean.js`）：

| 旧产物 | 新产物 | 为什么无基准 |
|---|---|---|
| `deob/orderCutout.pretty.js` | `service/temu/task/orderCutout.clean.js` | 处理层级不同（长度 13185 → 11598）；已人工复核唯一差异为假阳性 |
| `deob/photoshop.pretty.js` | `service/lib/photoshop.clean.js` | 同上（13542 → 12474） |
| `deob/puppeteer_taojin.pretty.js` | `service/lib/puppeteer-taojin.clean.js` | 同上（14200 → 12878） |

---

## 四、明细：无基准的部分

新版 `public/electron/` 共 **107 个文件**（另 1 个 `utils/temuAnticontent/temuLib.js` 13.7 MB 为内置反检测库，
已登记在 `raw/_manifest.json` 的 `skipped` 里，未展开）。旧版只提取过 13 个 → **94 个文件此前从未分析**，
本次**不能**断言它们「未变化」。

按目录归类（完整清单见 `raw/_manifest.json`）：

| 目录 | 文件数 | 说明 |
|---|---|---|
| `api/server/` | 7 | account / auth / file / mall / request / task / taskAi |
| `api/temu/` | 29 | 商品、订单、活动、合规、广告、素材、资质、核价…… |
| `service/temu/task/` | 27 | 竞品的全部任务模块 |
| `service/`（其余） | 7 | auth / auto_updater / taotu / task / taskStatus / runSelfAutoFeatureMalls / example |
| `service/lib/` | 5 | photoshop / puppeteer-bite / puppeteer-taojin / puppeteer / temuPuppeteer |
| `server/websocket/` | 5 | handle / index / reconnectingWebSocket / websocket / websocket3 |
| `utils/` | 18 | 含 `productPublishTemplate.js`(51 KB)、`roasRule.js`、`fetchRetry.js`、`login-progress.js` 等 |
| 其余 | 9 | `main.js`、`preload/`、`config/`、`controller/`、`exception/`、`addon/` |

**其中值得看的，应当以契约自己声明的「未覆盖范围」（`task-services.md` §5 C9）为准，而不是凭文件大小猜：**

C9 明确声明未展开的：

| 项 | C9 原文口径 | 本次能否补上 |
|---|---|---|
| `service/temu/task/publish.test.js`（29.6 KB） | 「未读（按任务文本排除）」 | ✅ **可以**——本次已提取并反混淆（`clean/service/temu/task/publish.clean.js`；测试文件本体在 `raw/`），可直接读 |
| `utils/productPublishTemplate.js`（51.1 KB） | 「未展开内部实现，只按调用契约引用」 | ✅ 可以——已提取反混淆，可与工作区对应物对差 |
| `service/temu/removeProduct.js`（11.3 KB） | 同上 | ✅ 可以——已提取反混淆，可验证下架动作的精确报文 |
| `service/lib/photoshop.js`（16.1 KB） | 同上 | ✅ 可以——已提取反混淆（但受 S-3 卡死，优先级低） |

所以本次提取的**直接副产品**是：**C9 里那四项的源码现在都在本地了**，以前只是「存在但未展开」。
是否要展开、展开到哪一层，是独立决定，详见第六节。

其余 90 个无基准文件（含 `service/lib/puppeteer-*.js`、`server/websocket/*`、`api/temu/*` 的实现细节）：
契约大多按调用点引用过，**不建议逐个展开**。

---

## 五、竞品任务注册表 vs 我方已实现

竞品 `service/task.js` 注册 **36 个字符串**，去掉 7 个基础设施项（`accountId` / `type` / `doTask` / `startTask` / `removeTask` / `exports` / `reportAccountExpire`）
后，**功能任务 29 个**。
我方注册任务以运行时真值为准（`listTaskTypes()`）：**20 个**。

```
我方：activityEnroll activityLogout appealProductRemoved closeJit
      collectProductInfringementDetection compliance editExpectDelivery
      infringementDetection nuclearPrice offline openJit orderCompliance
      podImage productConfirm productPriceAdjust propertyConfirm propertyTodo
      publish publishFromCollect suitProperty
```

**已对齐**（名称一致或语义等价，15 个）：

```
activityEnroll  appealProductRemoved  closeJit  compliance  editExpectDelivery
infringementDetection  nuclearPrice  openJit  orderCompliance  productConfirm
productPriceAdjust  propertyConfirm  propertyTodo  publish  suitProperty
collectProductPublish ≈ publishFromCollect
```

**竞品有、我方没有的**（下表全部已在契约里有结论，不是本次新发现）：

| 竞品任务 | 契约结论 |
|---|---|
| `adsCreate` / `adsUpdate` / `adsFastStart` | 卡死 **S-1**：客户端实现齐全，但需要服务端在 `execFeature` 下发的 `adsCookie`（独立广告后台 `ads.temu.com` 的会话域），**客户端无法自行取得** |
| `taotu` / `generateTaotuTitle` / `autoCutout` / `autoExpand` / `pictureEnlargement` / `imageToImage` / `textToImage` / `orderCutout` | 卡死 **S-3**：一半依赖本机 Photoshop 远程连接，一半依赖服务端 `/temu/task_ai/*` 算力 |
| `collectProductPublish` | 卡死 **S-2**（Excel 新建路径）。（我方 `publishFromCollect` 不是它的复刻，是我们自己走通的另一条路：以本店商品为骨架 + 采集箱详情） |

**两处命名别名**（契约 §3.1 已登记，接口一致、仅入口名不同）：

| 契约入口名 | 我方注册 id |
|---|---|
| `removedNoSales` | **`offline`** |
| `activityCancel` | **`activityLogout`** |

> 所以「竞品有、我方没有」的集合里**不包含** `removedNoSales` —— 契约 `task-services.md` §2.23 有它完整的结构 / 参数 /
> 流程 / 停止条件条目（证据到 `service__temu__task__removedNoSales.js#L91-L398`），映射关系登记在 `ALIGNMENT-VERDICT.md` §3.1。

两边能力集合也不是镜像：我方有 `offline`（= 竞品 `removedNoSales` 的别名）/ `podImage`（POD 出图，不碰 Temu）/
`publishFromCollect` 这类自建任务；竞品则有整类广告与 AI 出图能力是我方明确不做的。

### ⚠️ 一处需要更正的表述

本会话早先我曾把契约 S-1 / S-3 转述为「**客户端不含该实现**」。**这是错的**，
`docs/contracts/stuck-items.md` 的原意是「**客户端有实现，但存在客户端无法自行满足的外部前置条件**」
（S-1：服务端下发的 `adsCookie`；S-3：本机 Photoshop + 服务端 AI 算力）。
2.4.34 的 `service/temu/task/` 下 `adsCreate.js`(17 KB) / `taotu.js`(67 KB) / `aiDraw.js`(24 KB) 都在，与契约描述一致。
契约本身没有问题，需要更正的是我那两句转述。

---

## 六、下一步建议

**本次版本对比不产生任何需要复刻的变更。** 理由是上面两条独立证据（任务注册表逐字一致 + 同口径文件结构与语义字符串一致），
且竞品全部任务类型在 `docs/contracts/ALIGNMENT-VERDICT.md` 里都已有结论。因此本节只列**与本次更新无关、但顺手发现值得做**的事：

1. **用 `service/temu/task/publish.test.js`（29.6 KB）交叉校验我方发布体** —— 竞品把自己的测试文件也打包了，
   内含发布体的期望形状。可用来反向校验 `server/publish-template-merge.mjs` 的对齐结果，成本极低、收益直接。
2. **`utils/productPublishTemplate.js`（51.1 KB）与工作区对应物交叉校验** —— 发布模板权威 schema，
   我方已有对应物（`utils__productPublishTemplate.js` 同源），可对两版差异。
3. 其余 94 个无基准文件：**不建议逐个展开**。本次对比已表明功能面未变，应改为**按需提取**——
   哪天要用到某个能力，再定向提取那一个模块（提取方法已工具化：`.pi-tmp/asar-lib.mjs` + `asar-extract.mjs` + `deob-batch.mjs`）。

### 更正记录

本文初版曾把 `removedNoSales` 标为「未闭环」、`activityCancel` 标为「关系未明确」，**两处都是错的**：
它们分别是 `offline` / `activityLogout` 的命名别名，契约 `task-services.md` §2.23 与 `ALIGNMENT-VERDICT.md` §3.1
已有完整记录。错误成因：我只 grep 了字面出现次数（14 次 / 10 次），没有查 `/^## S-/` 以外的条目形式——
结论条目在 `task-services.md` 的 `### 2.xx` 与 `ALIGNMENT-VERDICT.md` 的表格里，不在 `stuck-items.md` 里。
已按实际证据改正，并保留此记录避免以后重复同样的查法。
