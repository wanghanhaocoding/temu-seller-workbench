# app.asar 接口契约（Electron 客户端 temu-manage-client v2.4.32）

> 逆向来源：`D:/Users/wanghanhao/AppData/Local/Programs/temu-manage-client/resources/app.asar`
> （`asar/package.json` → `name: temu-manage-client`, `version: 2.4.32`）。
> 本目录是一次静态逆向 + 运行日志实证的产物，**不是** Temu 官方文档。

## 0. 绝对口径（先读这一节）

**权威来源仅限三者**：
1. `app.asar` 静态产物（已解包 + 已反混淆，见下方「证据定位」）；
2. `~/.temu-manage-client/logs` 的 279 个运行日志（`C:/Users/wanghanhao/.temu-manage-client/logs`）；
3. `docs/research/app-extract2`（既有提取产物）。

**端点口径 = 并集**：
> 端点集合 = **运行日志实证集（source:log）** ∪ **app.asar 静态声明集（source:static）**

每条端点记录都带 `source` 标注（`static` / `log` / `static+log`）。只出现在日志、静态不可见的
标 `log`；只出现在静态、日志未采样到的标 `static`（**不等于不存在**）。

**必须区分的两个层**（任务文本强制要求，不得混为一类）：

| 层 | 方向 | 载体 | 处理方 |
|---|---|---|---|
| L1 客户端 → Temu 直连 HTTP | 客户端发出 | `https://<temu-host>` + `/api/kiana/...`、`/visage-agent-seller/...`、`/themis/seller/...`、`/bg/quiet/...` 等 | `api/temu/*.js` 经 `api/temu/request.js` |
| L2 服务端 → 客户端 WS 下发 | 客户端接收 | `wss://taojinchuhai.com/ws/client.ws?token=..&clientInstanceId=..` + `execFeature` 信封 | `server/websocket/*` → `api/server/*` → `service/temu/task/*` |

L1 是「客户端主动调 Temu」；L2 是「服务端把任务推给客户端执行」。二者**不可互相替代**，
`source:log` 的绝大多数证据属于 L2。

## 1. 文档索引

| 文档 | 内容 | 覆盖 |
|---|---|---|
| [`endpoints.md`](./endpoints.md) | 端点并集清单（静态侧 A–E 分组表 + 统计） | 129 条静态路径字面量 / 32 模块 |
| [`api-modules.md`](./api-modules.md) | **21 个 API 模块**（client→Temu 直连）逐方法契约 | 18 × `api/temu/*` + `error/*2` + `lib/account` |
| [`task-services.md`](./task-services.md) | **27 个 task service** 契约（调度入口、params、流程、状态） | `service/temu/task/*`（不含 `publish.test.js`） |
| [`obfuscated-modules.md`](./obfuscated-modules.md) | **6 个路径混淆模块** 深度解码结论 | productNuclearPrice / productPriceAdjust / propertyTodo / suitProperty / productLivePhoto / openJit+closeJit |
| [`ws-protocol.md`](./ws-protocol.md) | L2 WS 下发协议（连接、信封、action 路由） | `server/websocket/*` + `api/server/*` |
| [`logs-evidence.md`](./logs-evidence.md) | 运行日志实证 + log/static 并集对照 | 279 个日志 |
| [`stuck-items.md`](./stuck-items.md) | 已证实卡死项结论（只结论、不实现） | 广告推广 / 商品发布 / 套图 AI 出图 |

## 2. 架构速览（静态可证）

```
main.js
 └─ service/task.js            ← L2 任务调度表：static async["<entry>"](params) → Task<X>Service.doTask(params)
      └─ service/temu/task/*.js  ← 27 个 task service（业务流程编排）
           ├─ api/temu/index.js        ← TemuApi 聚合入口（16 个子 API getter）
           │    └─ api/temu/<mod>.js   ← L1 client→Temu 接口封装
           │         └─ api/temu/request.js  ← 统一请求器：getRequest/withGlobalBaseUrl/withAdsCookie/executeValidResponse
           ├─ api/server/task.js 等    ← L2 回传（进度/结果上报服务端）
           └─ service/taskStatus.js    ← 任务状态机

server/websocket/*  ← L2 连接与信封（execFeature）；重连用 reconnecting-websocket
api/server/*        ← L2 的本地处理器（account/auth/file/mall/request/task/taskAi）
```

`api/temu/index.js` 暴露的子 API（静态可证）：`product`、`material`、`account`、`compliance`、
`qualification`、`livePhoto`、`appeal`、`nuclearPrice`、`priceAdjust`、`ads(adsCookie)`、`activity`、
`sale`、`suitProperty`、`flowAnalysis`、`propertyTodo` + `getRequest()`。

## 3. 证据定位（如何核验每一条）

原始 `app.asar` 内 `public/electron/**/*.js` 被 obfuscator.io 混淆（string-array + RC4），
且**编译成单行**，没有原始行号。因此本次逆向先做**常量折叠式反混淆**，再格式化出可引用行号：

| 用途 | 路径 |
|---|---|
| 反混淆后源码（单行，机器比对用） | `work/clean/<flat>.js` |
| 反混淆 + 格式化（**证据指针就是引这份的行号**） | `work/evidence/decoded/<flat>.js#L<a>-L<b>` |
| 逐文件解码报告（折叠次数/解出字符串/未解出项） | `work/clean/_report.json` |
| 逐文件方法块与路径（机器可读契约原料） | `work/clean/_contracts.json` |
| 静态端点字面量清单 | `work/clean/_endpoints.json` |
| 反混淆/提取/格式化工具 | `work/tools/deob.cjs`、`contracts.cjs`、`endpoints.cjs`、`fmt.cjs` |

`<flat>` 命名：`asar/public/electron/api/temu/productPriceAdjust.js` → `api__temu__productPriceAdjust.js`。
证据指针同时给出**模块 ID**（原始 asar 内路径），因为原始文件无行号可用。

## 4. 规模核对（与任务文本对齐）

| 项 | 任务要求 | 实测 | 对齐 |
|---|---|---|---|
| API 模块 | 21 | 18 + `error/`2 + `lib/`1 = **21** | ✅ |
| task service | 27 | `service/temu/task/*.js` 共 28 个文件，去掉 `publish.test.js` = **27** | ✅ |
| 重点混淆模块 | 6 | productNuclearPrice、productPriceAdjust、propertyTodo、suitProperty、productLivePhoto、openJit/closeJit（6 组 7 文件） | ✅ |
| 卡死项 | 3 类，只出结论 | 广告推广 / 商品发布 / 套图 AI 出图 → `stuck-items.md` | ✅ |

## 5. 已知边界与未决风险

- **base URL 非唯一**：`api/temu/request.js` 中的候选 base（`agentseller.temu.com`、
  `seller.kuajingmaihuo.com`、`ads.temu.com`、`http://127.0.0.1:8000`）由账号/站点运行时决定，
  静态不可判定到唯一值（见 `outputs/risk-matrix.json` 的 `R-BASEURL`）。
- **服务端私有 action 无法穷举**：L2 的 action 全集由服务端定义，`app.asar` 只能看到客户端**支持**的集合，
  不等于服务端会下发的全集。
- **日志采样偏差**：279 个日志只覆盖 `2026-07-29` 起的采样期；「日志无记录」≠「不存在」。
- **凭据类字段**：日志中的 `token` / `cookie` / `auth_token` 等为**真实凭证**，本目录只做结构性描述，
  已在文档中截断，不应外传。

## 6. 禁止事项（本 Run 约束）

- 本目录**不涉及**、也不得引用既有 session `20261029-ralph-client-api-contract` 的任何产物。
- 三个卡死项（广告推广 / 商品发布 / 套图 AI 出图）**只产出结论，不实现**。
- 卡死项文档中不得出现实现方案、代码骨架或"如何绕过"的建议。
