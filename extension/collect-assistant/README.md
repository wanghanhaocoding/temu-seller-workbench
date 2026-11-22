# Temu 采集助手（自有采集箱）· MV3 扩展

在 **Temu 前台商品页**点一下「采集到我的采集箱」→ 商品详情进你**自己的**本地采集箱。
**点采集不会跳转、不会抢焦点**：结果就在你当前所在的商品页上用 toast 显示。

采集有两条路径（**先直连，失败才回退**）：

- **直连（默认主路径）**：扩展后台（service worker）直接 `POST http://127.0.0.1:8787/api/collect/import-raw`
  —— 完全不涉及任何页面/标签（不跳转、不抢焦点、**不依赖采集箱页面是否开着**）。
- **回退（直连不可用时）**：把数据交给本机前端采集页（`http://localhost:5173/collect`）由页面代发。
  触发条件仅限「后端没起 / 网络错 / 令牌被拒（401、403 重取一次后仍拒）」。

> 为什么能直连：扩展用**固定 ID**（`manifest.json` 的 `key`），后端把 **`chrome-extension://<这个 ID>`
> 这一个精确来源**加进 CORS 白名单，并允许它访问 `127.0.0.1:8787`。**没有**放宽成通配来源、
> **没有**删掉原有 4 个 localhost 来源、**也没有**给任何写路由加免鉴权旁路
> （`import-raw` 仍然必须带正确的 `X-API-Token`）。

---

## 1. 数据流

```
Temu 商品页 → [点「采集到我的采集箱」]
  → content.js 注入 inject.js（页面世界）拿 window.__INITIAL_PROPS__ / window.rawData
  → chrome.runtime.sendMessage({action:'collectItems', data:[payload]})  → background.js
  → background.handleCollectItems：
      ★ 主路径（直连）：ensureToken()（SW 内 GET /api/handshake）→
        POST /api/collect/import-raw（带 X-API-Token）
          → buildDetail() 规范化 → 详情门禁 → 写库
          → 立即经【结果回送】把 {ok,count,mode:'direct'} 转回发起采集的 Temu 标签 → toast
            「已采集 N 条（直连）」/「采集失败：<reason>」
      ☆ 回退（仅当直连 retriable 失败）：写 chrome.storage.local['pendingCollect'] 并投递：
          - 已有打开的采集箱标签 → tabs.sendMessage(tabId,{type:'deliverCollect',payload})（零跳转）
          - 没有 → 后台新建采集页标签（active:false，不置前）
        → 采集页 POST /api/collect/import-raw（页面持令牌）
        → 采集页把结果 postMessage → content-localhost.js 转发 {type:'collectResult'}
        → background 转回发起采集的 Temu 标签 → toast「已采集 N 条（经本机页）」
```

### 先判后采：已在采集箱的商品不再采

点「采集到我的采集箱」后**先** `chrome.runtime.sendMessage({action:'checkExists', goodsId})` →
background 用现有令牌 `GET /api/collect/goods/<goodsId>/exists`（只读）：
- `exists===true` → `toast(dupCollectedMsg(goodsId),'error',0)` 并**直接结束**：**不注入 inject.js、不执行提取、
  不发 `collectItems`**（省掉 inject + 最多 15s 轮询 + 一次无意义的平台请求）。
- `exists===false` → 走上面既有流程（注入 inject.js → 提取 → 回传）。
- `checkExists` 失败（后端不可达 / 401 / 超时）→ **降级**：照常采集，但 toast 标注「预检失败，已直接采集」
  （绝不让预检故障阻断采集）。

> **重复采集的呈现 = 失败态（红 error、不自动消失、带商品标识），这是 2026-11-22 按用户要求对齐的竞品口径。**
> 竞品把重复项归入 `failProducts`，以 `s(msg,'error',0)` 渲染；我们同一口径：`toast(msg,'error',0)`，
> 文案由 `dupCollectedMsg(goodsId, productName)` 生成。
> ⚠ **这是对既定决策的有意回退**：此前本工具对「已存在」一律是**中性** `info` 提示（当次阻塞 C 回归 +
> UAT S4 的判据即它为中性）。改动理由与防回退守卫见 `scripts/verify-collect-dedup.mjs`。
>
> **HTTP 层仍是成功**：`import-raw` 对已存在 goodsId 回 `200 {ok:true,skipped:true,reason:'already_exists',
> failProducts:[…]}` —— 不是 4xx、**不进失败列表**。「失败」只发生在**呈现层**。两层语义分离，别混。

> **不跳转/不抢焦点**是硬约束：后台主动投递绝不调用会改变焦点或可见性的 API
> （不激活式新建标签、不更新标签、不更新窗口、不调用页面开窗 API）。
> 唯一允许的“开页”是回退路径里没有采集箱标签时新建一个后台标签（不置前）。

### 永不挂住：每一跳都有超时，任何失败都给明确结果（用户实测缺陷的根治）

用户实测：「点采集后 toast 停在『正在采集…』**永不返回**」。根因是**某一跳的 promise 永不解决**
（后台消息通道悬挂 / 直连 `fetch` 无超时 / 投递端不存在）。现在四层加固，**无论哪一跳失败，都必须在
≤20s 内给出明确结果（成功 / 失败+原因）并解除 loading**：

| 跳 | 加固 | 超时 | 失败表现 |
|---|---|---|---|
| content → background | `sendMessageWithTimeout`：`Promise.race([sendMessage(...), timeout])` | **20s**（`REQUEST_TIMEOUT_MS`） | `toast('采集失败：后台响应超时（20000ms）','error')` + **解除 loading** |
| background 直连 `fetch` | `fetchWithTimeout` + `AbortController` | **15s**（`FETCH_TIMEOUT_MS`） | 捕获 `AbortError` → `{ok:false, error:'网络错误：AbortError …（直连超时 15000ms）', retriable:true, timedOut:true}` |
| background 任意异步监听分支 | `makeResponder`：`return true` 的同时挂兜底定时器，到时**必** `sendResponse` | **25s**（`BG_FALLBACK_MS`） | `sendResponse({ok:false,error:'background 超时'})`；双调保护只回应一次 |
| 回退投递 / 结果回送 | `tabs.sendMessage` 拒斥被 `try/catch` 捕获（`console.warn`），投递失败回退后台新建；结果回送**只重试 1 次** | — | 不阻塞主流程、不静默 |

- **任何分支都不留下永久 loading**：content 的 `handleCollectSend` 每个终态（超时 / 拒斥 / 空结果 / 异常）
  都 `toast` + `releaseCollecting()`。
- 回退页面路径：投递成功后在商品页提示「正在采集…」，等待真实结果回送；**30s** 内没等到则提示
  「已发送，结果请到采集箱查看」并解除 loading（`RESULT_FALLBACK_MS`）。
- **只看 SW 控制台即可定位卡在哪一跳**（`chrome://extensions` → 「检查视图 service worker」）：
  `[collect-assistant] direct start url=…` → `direct resp status=…` → `direct resp body=…` →
  `direct ok count=…` / `direct error=…` → `fallback to page（directError=…）` →
  `deliver to tab=… ok` / `deliver to tab=… 失败 → 回退后台新建采集页` → `relay result ok=… count=…`。
  content 侧对应打印 `[collect-assistant] content: 送入后台 goodsId=…`。
- **SW 存活**：直连 15s 超时 + 兜底 25s 回应，整个流程控制在数秒级，结果回送失败只重试 1 次、不做长连接。

### 令牌与来源（安全边界）

- 令牌只在 **扩展 service worker** 里获取（`GET http://127.0.0.1:8787/api/handshake`）。
  **必须**在 SW 里 fetch：内容脚本发出的请求 `Origin` 是页面的（`https://…temu.com`），
  只有 SW 的请求才带 `Origin: chrome-extension://<扩展ID>`。
- 令牌存 `chrome.storage.local['accessToken']`（带 10 分钟 TTL）。401/403 → 清令牌重取一次再试；
  仍拒 → 回退页面路径（页面用自己已持有的令牌）。
- 后端只放行两个扩展相关来源：`chrome-extension://<扩展ID>`（CORS）与
  `http://127.0.0.1:8787/*`、`http://localhost:8787/*`（`host_permissions`）。
  若扩展 ID 与后端不一致，后端会打印一行可定位日志：
  `[cors] 拒绝未授权扩展来源 <origin>（如为你的采集扩展，把它加到 ALLOWED_ORIGINS）`。

---

## 2. 固定扩展 ID（可复现）

扩展 ID 由 `manifest.json` 顶层 `key`（RSA 2048 公钥 **SPKI DER** 的 base64）决定 —— 装了 `key`
后本扩展在任何机器上都是**同一个 ID**，后端白名单才能写死成常量。

**生成一对新密钥并算出 ID（一次性，若要换密钥才跑）**：

```bash
node -e '
const c=require("node:crypto");
const {publicKey}=c.generateKeyPairSync("rsa",{modulusLength:2048,
  publicKeyEncoding:{type:"spki",format:"der"},
  privateKeyEncoding:{type:"pkcs8",format:"pem"}});
const hex=c.createHash("sha256").update(publicKey).digest("hex");
const id=hex.slice(0,32).split("").map(d=>String.fromCharCode(97+parseInt(d,16))).join("");
console.log("key =", publicKey.toString("base64"));
console.log("id  =", id);
'
```

**从已提交的 `key` 复算 ID（可复现校验，任何时候都能跑）**：

```bash
node -e '
const c=require("node:crypto"), fs=require("node:fs");
const mf=JSON.parse(fs.readFileSync("extension/collect-assistant/manifest.json","utf8"));
const der=Buffer.from(mf.key,"base64");
const hex=c.createHash("sha256").update(der).digest("hex");
const id=hex.slice(0,32).split("").map(d=>String.fromCharCode(97+parseInt(d,16))).join("");
console.log("key_b64_first16 =", mf.key.slice(0,16));
console.log("sha256(DER)     =", hex);
console.log("extension id    =", id);
'
```

本仓库当前值（两边必须一致）：

| 项 | 值 |
|---|---|
| `key`（base64，前 16 字符） | `MIIBIjANBgkqhkiG` |
| `sha256(DER)` | `781dbaa51d5cf5d3e6a76b2101c487d9823a6213eb7fa278054c9ca02310635d` |
| **扩展 ID** | `hibnlkkfbnfmpfndogkhglcbabmeihnj` |
| 允许来源常量 | `chrome-extension://hibnlkkfbnfmpfndogkhglcbabmeihnj` |

算法（Chrome 规则）：`ID = sha256(SPKI DER) 的前 16 字节`，每个 nibble（0-15）映射到字母
`'a'+n`（0→a、15→p），共 32 字符。扩展启动时 SW 会打印
`[collect-assistant] extension id = <ID>`；若与上表不一致，说明 `key` 没生效或被改动。

> 换了 `key` 就要同步改后端 `EXTENSION_ORIGIN`（`server/api-server.mjs`）与本表。

---

## 3. 前置条件：先跑起本机后端（直连必需）

- **直连**需要后端在 `http://127.0.0.1:8787`（`npm run dev:api` 或 `npm run dev:all`）。
  后端没起 → 自动回退到前端页面路径。
- **回退**需要本机前端在 `http://localhost:5173`（Vite 默认端口）。

```bash
# 仓库根目录
npm run dev:all      # 同时起 api-server（8787）+ vite（5173）
```

若你把 Vite 端口改成别的（如 `5174`），需要同步改两处：

- `manifest.json` 里第二条 `content_scripts.matches` 的 `localhost:5173/*`、`127.0.0.1:5173/*`；
- `background.js` 顶部的 `COLLECT_ORIGIN` / `COLLECT_URL`。

> 为什么只支持 5173：后端 CORS 白名单只认 5173/4173。换端口需同时改后端白名单（不建议）。

---

## 4. 在 Chrome / Edge 里「加载已解压的扩展程序」

1. 打开 `chrome://extensions`（Edge 是 `edge://extensions`）。
2. 打开右上角「开发者模式」。
3. 点「加载已解压的扩展程序」，选择本目录 `extension/collect-assistant/`。
4. 到 Temu 商品页（URL 形如 `.../g-123456.html` 或带 `?goods_id=123456`），
   右侧会出现浮动面板（标题是扩展名，**标题就是拖拽把手 —— 可拖动，松手会自动贴到最近的一侧**），
   点「采集到我的采集箱」。
5. 结果会回到你当前所在的商品页：toast 显示「已采集 N 条（直连）」或
   「已采集 N 条（经本机页）」或「采集失败：原因」。

> 面板可拖拽与「松手贴边」是对齐竞品（淘金出海采集助手 v1.0.6）的：两边面板都压在页面右侧，
> 而 Temu 商品页右侧本来就有内容 —— 不能拖就只能被它挡着。
> 每次移动都做视口边界钳制，否则能拖出屏幕、再也拖不回来。

> 修改扩展代码后，回到 `chrome://extensions` 点该扩展的「刷新」按钮重载。
> 更新后可在 SW 控制台（`chrome://extensions` → 「检查视图 service worker」）核对打印的扩展 ID。

---

## 5. 权限与安全说明（为什么**不要**更多权限）

本扩展只申请：

| 权限 | 为什么必需 |
|---|---|
| `storage` | 存访问令牌（`accessToken`）与回退用的采集数据（`pendingCollect`）、最近一次结果。 |
| `tabs` | 查询/复用已有的本机采集页标签、把采集结果回送给发起页，并用**后台标签**（`active:false`）打开采集箱。弹窗「打开我的采集箱」也用它。 |
| `host_permissions: ["http://127.0.0.1:8787/*", "http://localhost:8787/*"]` | 直连主路径要由 SW 请求本机后端的 `/api/handshake`、`/api/collect/import-raw` 与只读预检 `/api/collect/goods/<id>/exists`。**只这两个来源**，不含任何 Temu/其它域。 |

**刻意不申请**：

- ❌ `cookies` —— 扩展不碰 Temu/本机后端的任何 cookie；登录态与令牌换发全在后端。
- ❌ `host_permissions: ["http://*/*", "https://*/*"]` —— 不需要全站访问。
  内容脚本作用域仍只由两条 `content_scripts.matches` 限定：
  `*://*.temu.com/*` 与 `http://localhost:5173/*`、`http://127.0.0.1:5173/*`。
- ❌ 通配的扩展来源白名单 —— 后端只放行 `chrome-extension://<本扩展固定 ID>` 一条。
- ❌ 免鉴权写路由 —— `import-raw` 仍然校验 `X-API-Token`。

`web_accessible_resources` 只对 Temu 开放 `inject.js`（页面世界取样脚本），
本机前端页面拿不到它。

---

## 6. 兜底：从剪贴板导入

采集页工具栏有「📋 从剪贴板导入」按钮：把形如
`{"goodsId":"...","store":{...},"rawStore":{...},"readFrom":"...","url":"..."}`
（或它们的数组 / `{items:[...]}`）粘进剪贴板后点击即可走同一路由导入。
用于扩展未安装、或页面数据需要人工搬运的场景。

---

## 7. 与后端的一致性（有守卫）

`inject.js` 里那份 `EXTRACT_DETAIL` 是后端 `server/detail-extract.mjs` 的**浏览器侧拷贝**，
必须与它逐字一致 —— 漂了就会让详情形状对不上写库门禁。以前**没有任何脚本在盯**，现已加硬断言：

```bash
node scripts/check-collect-detail.mjs      # 组名 extension-sync（已含在 npm test 里）
```

> ⚠ 比较时**归一化换行**：两边的 working-tree 换行不一定一致（实测 `inject.js` 是 w/crlf、
> `detail-extract.mjs` 是 w/lf，取决于谁被 git 检出、谁被编辑工具写过；索引里都是 LF）。
> 换行在 JS 里无语义，拿原始字节比会在 Windows 上误报。

---

## 8. 文件说明

| 文件 | 作用 |
|---|---|
| `manifest.json` | MV3 清单：`key`（固定 ID）、`permissions`（storage/tabs）、`host_permissions`（仅 127.0.0.1/localhost:8787）、两条 content_scripts（temu + localhost）、web_accessible_resources、background（module）。 |
| `inject.js` | 页面世界取样脚本；`EXTRACT_DETAIL` 与 `server/detail-extract.mjs` **同步**（轮询 ≤15s/300ms，`__INITIAL_PROPS__.store` 优先、`rawData.store` 兜底）；结果 `JSON.stringify` 后经 CustomEvent 回传。 |
| `content.js` | Temu 商品页：URL 判定、**可拖拽浮动面板**（标题=扩展名，作拖拽把手，含视口钳制与松手贴边）、toast、注入 inject.js、SPA 路由重判；点采集**不导航**，先 `checkExists`（已在采集箱即按竞品口径报失败态 `toast(msg,'error',0)` 并不注入/不提取/不发采集），不在箱里才把数据交给后台（`collectItems`，**单跳 20s 超时**），并在原页展示真实结果（含直连/回退/重复标注）；任何失败都解除 loading。 |
| `content-localhost.js` | 仅 5173/127.0.0.1:5173：接收 `deliverCollect`（或读 storage 兜底）→ `postMessage`；并把采集页结果 `temu-collect-result` 回送后台。 |
| `background.js` | 先便查 `checkExists`（只读 `/api/collect/goods/<id>/exists`），再直连（`ensureToken` + `deliverCollectDirect`，**15s AbortController 超时**），失败回退页面投递；已存在（`skipped`）HTTP 层当成功回送、呈现层按竞品口径报失败态，并把 goodsId/product_title 一并带回供组文案；把结果转回发起标签（失败只重试 1 次）；每个异步分支都有 **25s 必回应兜底**；启动时打印扩展 ID。 |
| `popup.html` / `popup.js` | 弹窗状态 + 当前模式（直连/回退）+ **扩展 ID** + 「打开我的采集箱」（不激活/不抢焦点）。 |
| `README.md` | 本文件。 |
