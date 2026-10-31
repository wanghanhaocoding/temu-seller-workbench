# L2 协议：服务端 → 客户端 WebSocket 下发（`execFeature`）

> run-8b8e1179cd70 / step 1-analyze。
> **这是 L2 层**：服务端 `taojinchuhai.com` 把任务推给客户端执行。
> **与 L1（客户端 → Temu 直连 HTTP，见 `endpoints.md`）是两个层，不可互相替代。**
>
> 证据：`work/evidence/decoded/server__websocket__*.js`、`api__server__*.js`、
> `config__config.*.js`，并由运行日志正向印证（source:log 标注）。

---

## 1. 连接建立

### 1.1 URL 来源与拼接

| 事实 | 证据 |
|---|---|
| 生产 wsUrl 常量：`wss://taojinchuhai.com/ws/client.ws` | `work/evidence/decoded/config__config.prod.js#L78`（同处 `apiUrl: "https://taojinchuhai.com/api"`） |
| 开发/默认 wsUrl：`ws://127.0.0.1:20301/client.ws`（`wsReconnectStatusTimeout: 0xea60` = 60000ms） | `work/evidence/decoded/config__config.default.js#L123` |
| 拼接代码：`wsUrl + "?token=" + encodeURIComponent(token) + "&clientInstanceId=" + encodeURIComponent(getClientInstanceId())` | `work/evidence/decoded/server__websocket__index.js#L146-L147` |
| 日志上印证（`Server run` → `websocket url …`） | `logs:app-20260729.log`：`websocket url wss://taojinchuhai.com/ws/client.ws?token=<redacted>`；`logs:app-20260801.log` 起形态为 `…?token=<redacted>&clientInstanceId=335321a5-…` |

**鉴权 token 来源**：`Server.start(token)` 的入参；由登录流程产出后传入（`index.js#L133` 形参 `_0x4fdf9a` → `_clientToken`）。
`clientInstanceId` 由 `Server.getClientInstanceId()` 产生并缓存（`index.js#L94` `static _clientInstanceId`）。
两者都以 `encodeURIComponent` 编码后拼进 query，**不在 header 里**。

### 1.2 连接与重连参数

| 参数 | 值 | 证据 |
|---|---|---|
| `reconnectInterval` | 5000ms（`0x1388`） | `work/evidence/decoded/server__websocket__index.js#L149` |
| `heartbeatInterval` | 5000ms（`0x1388`） | 同上 |
| `heartbeatTimeout` | 15000ms（`0x3a98`） | 同上 |
| `reconnectStatusTimeout` | 来自 `config.other.wsReconnectStatusTimeout`（default `0xea60`=60000） | `index.js#L149`、`config__config.default.js#L123` |
| 心跳动作 | 连接 OPEN 后 `sendAction("ping")` | `work/evidence/decoded/server__websocket__websocket3.js#L113`；`server__websocket__websocket.js#L144` |
| 状态回调 | `setStatusCallback(cb)` → 主窗口 `controller/server/statusChange` | `index.js#L150-L153`、`#L120-L131` |

### 1.3 两个 WebSocket 实现（为什么有两个）

| 文件 | 依赖 | 是否被启用 |
|---|---|---|
| `server/websocket/websocket.js` | 本地 `./reconnectingWebSocket`（自实现）+ npm `ws` | **是** —— `index.js#L78` `require("./websocket")` |
| `server/websocket/websocket3.js` | npm `reconnecting-websocket` + npm `ws` | 否（未被 `index.js` 引用；作为替代实现保留） |
| `server/websocket/reconnectingWebSocket.js` | `websocket.js` 专用的重连封装 | 是（被 `websocket.js` 依赖） |

两者导出**同名类 `WebsocketClient`**、**同一套接口**（`_onActions` / `onAction` / `sendAction` / `sendActionSync` / `destroy` / `connect`），
因此可互换。差异仅在底层重连库：`websocket3.js` 直接用 npm `reconnecting-websocket`（`websocket3.js#L107-L108` 传 `WebSocket: Websocket3`），
`websocket.js` 用自实现的 `./reconnectingWebSocket`（`websocket.js#L27`）。**结论：属实现冗余，不是两条协议。**

---

## 2. 消息信封（双向同一形状）

### 2.1 下行（服务端 → 客户端）

```json
{ "action": "<string>", "data": <any>, "_msgId": "<optional request id>" }
```

| 事实 | 证据 |
|---|---|
| 收到消息后：`msg.action` 是字符串 → `logger.debug("on message action", action)` → `_onActions[action](msg.data)`；若存在 `msg._msgId` → `_onActions[_msgId](msg.data)` | `work/evidence/decoded/server__websocket__websocket.js#L156`（`websocket3.js#L124` 同构） |
| `_msgId` 通道用于「同步请求→响应」配对：`sendActionSync` 发出去时带 `_msgId`，并把等待回调注册进 `_onActions[_msgId]`，超时抛 `发送等待响应超时` 并清理 | `websocket.js#L211-L241`（`#L218` 组装、`#L224` 超时、`#L227` 注册、`#L241` 清理） |

### 2.2 上行（客户端 → 服务端）

```json
{ "action": "<string>", "data": <any>, "_msgId": "<仅 sendActionSync 携带>" }
```

| 方法 | 语义 | 证据 |
|---|---|---|
| `sendAction(action, data)` | 单向发送 | `websocket.js#L195-L200` |
| `sendActionSync(action, data, timeout)` | 发送并等待同名 `_msgId` 的响应；超时 `发送等待响应超时` | `websocket.js#L202-L245` |
| `onAction(name, handler)` | 注册（返回 this，可链式） | `websocket.js#L188-L193` |

---

## 3. Action 路由表（客户端注册的完整集合）

**机制**：客户端在连接建立后，把 `WebsocketActionHandler` 的**全部静态方法**注册为 WS action。

| 事实 | 证据 |
|---|---|
| `getAllStaticMethods(WebsocketActionHandler).forEach(name => client.onAction(name, data => WebsocketActionHandler[name](data)))`，并打日志 `WebsocketHandler register <name>` | `work/evidence/decoded/server__websocket__index.js#L181-L197` |
| `getAllStaticMethods` 实现 = 取对象上的静态方法名 | `work/evidence/decoded/utils__cls.js#L19` |
| `WebsocketActionHandler` = `server/websocket/handle.js` 的导出类 | `work/evidence/decoded/server__websocket__handle.js` |

静态方法即 action 全集（**4 个**，另有独立注册的 `login`）：

| action | 语义 | 关键实现 | 证据 |
|---|---|---|---|
| `login` | 连接后服务端下发的登录握手；`data.code !== 0` → 调 `service/auth.logout(data.msg)` 并 reject；`=== 0` → 置状态 `connected` 并打 `login success` | 单独 `onAction("login", …)`，**不**来自 static methods 扫描 | `index.js#L166-L179`；日志 `login success { code: 0 }`（`logs:app-20260729.log`） |
| `execFeature` | **核心**：执行一个「功能」（即一个 task） | `handle.js#L115-L147` | 见 §4 |
| `openBrowser` | 打开受控浏览器（puppeteer），注入 cookie（`cookie` / `chinaSiteCookie` 解析后 `setCookie`） | `handle.js#L46-L70` | `PuppeteerService.openBrowser(proxy, profileName)`、`parseCookieString(..., "seller.kuajingmaihuo.com")` |
| `temuLogin` | 走浏览器完成 Temu 网页登录，成功后 `AccountApi.reportCookie(...)` 回传 cookie（重试 3 次） | `handle.js#L71-L114` | `logs`：`登录国际站 success cookie`、`上报cookie success` |
| `stopTask` | 停止任务：`TaskStatusService.removeTask(payload)` | `handle.js#L148-L157` | 对应日志 `WebsocketHandler start stopTask` |

**日志正向印证**（source:log）—— 注册日志恰好是这 4 个：
```
WebsocketHandler register execFeature
WebsocketHandler register openBrowser
WebsocketHandler register stopTask
WebsocketHandler register temuLogin
```
（`logs:app-20260729.log`、`logs:app-20260730.log` 等多文件重复出现；与 `handle.js` 的 4 个 static 方法**完全一致**）

---

## 4. `execFeature` 契约（L2 的核心）

```jsonc
// 服务端 → 客户端
{
  "action": "execFeature",
  "data": {
    "type":      "<task 入口名>",   // 必须命中 service/task.js 的 static 方法名
    "taskId":    <number>,          // 服务端任务 id，用于回传
    "accountId": <number>,          // 账号 id（AccountExpireError 时用于 reportAccountExpire）
    "mallId":    <number>,          // 店铺 id
    "mallThirdId": "<string>",      // 店铺三方 id
    "mallType":  <number>,
    "cookie":    "<Temu 卖家会话 cookie 串>",
    "proxy":     <object|null>,
    "data":      <task 专属载荷>     // 例如 adsCreate 内含 adsCookie
  }
}
```

| 步骤 | 行为 | 证据 |
|---|---|---|
| 1 | 注册 `before-quit` 钩子：进程退出前 `TaskApi.reportStatus(taskId, <20>, "程序关闭")` | `handle.js#L123-L127` |
| 2 | 校验类型：`if (TaskService[type]) { … } else throw new Error("不存在功能类型：" + type)` | `handle.js#L129`、`#L137` |
| 3 | 执行：`await TaskService.doTask(payload)` | `handle.js#L130` |
| 4 | 成功回传：`TaskApi.reportStatus(taskId, <10>, message \|\| "执行成功", data)`，message/data 来自 doTask 返回值，默认 `{message:"执行成功"}` | `handle.js#L130-L134` |
| 5 | 失败回传：`logger.error("执行功能失败", type, taskId, err)` → `reportStatus(taskId, <20>, err.message)` | `handle.js#L139-L141` |
| 6 | 兜底：finally 注销 `before-quit` 钩子 | `handle.js#L143-L145` |
| 7 | 任务分发：`TaskService.doTask` → `TaskService[type](payload)`，catch 中 `AccountExpireError` → `AccountApi.reportAccountExpire(accountId)`，finally `TaskStatusService.removeTask` | `work/evidence/decoded/service__task.js#L88-L94` |

**状态码语义（静态可算）**：成功 `10`、失败 `20`、进程退出 `20`
（`0xea1*1+0x1c76+-0xdcb = 10`；`0x1f2d+-0xdd6+-0x1143 = 20`；`0x183+0x5f6+-0x765 = 20`）。

**客户端支持的 `type` 全集 = `service/task.js` 的 30 个 static 入口**（含 `doTask`），
逐条指针见 `outputs/findings.json.task_dispatch`，摘要见 `docs/contracts/task-services.md`。
**日志实测出现的 `type` 只有 10 种**（见 `docs/contracts/logs-evidence.md`）。

### 4.1 execFeature 实测样例（source:log）

```
WebsocketHandler start execFeature {"mallId":9282,"taskId":17457494,"mallThirdId":"634418231468795",
 "mallType":0,"type":"adsCreate","accountId":7009,
 "cookie":"seller_temp=<redacted>; mallid=634418231468795;",
 "proxy":null,
 "data":{"area":2,"batch_params":{...,"roasRule":{"op":"eq","base":"fixed","value":9},...},
         "adsCookie":"auth_token=<redacted>; ad_uin=<redacted>; ad_site=\"\"; MALL_ID=634418231468795; ..."}}
```
`logs:app-20260803.log#L9513`（凭证值已在上文截断；原始日志含真实凭证 —— 见 `outputs/risk-matrix.json` R-05）

---

## 5. 上行回传接口（L2 的 REST 侧）

`execFeature` 的进度/结果回传与 cookie 上报走**服务端 HTTP API**（`api/server/*`，base = `config.prod.apiUrl` = `https://taojinchuhai.com/api`，`config__config.prod.js#L78`）：

| 方法 | path | 用途 | 证据 |
|---|---|---|---|
| `TaskApi.startTask` | `/temu/task/start_task` | 开始任务 | `api__server__task.js#L88` |
| `TaskApi.addSubTask` | `/temu/task/add_sub_task` | 增加子任务 | `#L101` |
| `TaskApi.addSubTasks` | `/temu/task/add_sub_tasks` | 批量增加子任务 | `#L114` |
| `TaskApi.reportStatus` | `/temu/task/report_status` | **状态/进度回传（execFeature 主通道）** | `#L129` |
| `TaskApi.reportSubTaskStatus` | `/temu/task/report_sub_task_status` | 子任务状态回传 | `#L146` |
| `TaskApi.generateTaotuTitle` | `/temu/task/generate_taotu_title` | 套图标题生成（服务端） | `#L159` |
| `TaskAiApi.generateImage` | `/temu/task_ai/generate_image` | AI 生图（服务端） | `api__server__taskAi.js#L77` |
| `TaskAiApi.generateText` | `/temu/task_ai/generate_text` | AI 生文（服务端） | `#L90` |
| `TaskAiApi.checkPoint` | `/temu/task_ai/check_point` | AI 检查点 | `#L103` |
| `AccountApi.reportCookie` | `/temu/account/report_cookie` | 上报登录 cookie | `api__server__account.js#L80` |
| `AccountApi.reportAccountExpire` | `/temu/account/report_account_expire` | 上报账号过期 | `#L93` |
| `AuthApi.login` / `userinfo` | `/auth/login`、`/auth/userinfo` | 客户端鉴权 | `api__server__auth.js#L88`、`#L98` |
| `MallApi.getCookie` | `/temu/mall/get_cookie` | 取店铺 cookie | `api__server__mall.js#L88` |
| `MallApi.runSelfAutoFeatureMalls` | `/temu/mall/run_self_auto_feature_malls` | 自助批量功能 | `#L101` |
| `FileApi.getUploadParams` | `/upload/get_upload_params` | 申请上传参数 | `api__server__file.js#L91` |

---

## 6. 未解出 / 不可达声明（必须有依据，不得猜测）

| 项 | 状态 | 依据 |
|---|---|---|
| 服务端**会下发**的 action 全集 | **不可达** | action 由服务端定义；asar 只能证明客户端注册了 5 个（`login` + 4 个 static）。要闭合需服务端代码或全量抓包。 |
| 服务端**会下发**的 `type` 全集 | **不可达** | 同上。客户端支持 30 个入口（`service__task.js`），日志实测 10 种；服务端全集未知。 |
| `execFeature.data` 内每个 task 的**完整字段 schema** | **部分不可达** | 字段由服务端按 task 组装；客户端只读取它用到的键。已解出的按 task 记录在 `task-services.md`，其余按「服务端组装、客户端未全量读取」记录。 |
| `login` 的完整响应字段 | **未解出** | 客户端只读 `data.code` 与 `data.msg`（`index.js#L168-L176`），其余字段不可达。 |
| WS 是否有除 `ping` 外的保活/ACK 动作 | **未解出（倾向无）** | 静态只见 `sendAction("ping")`；未见其它保活动作，但服务端可能对 `ping` 有响应形状要求，静态不可见。 |
| `websocket.js` 与 `websocket3.js` 的运行时取舍开关 | **未解出** | `index.js#L78` 硬编码 `require("./websocket")`，未见环境变量/配置选择；`websocket3.js` 无引用点。倾向「历史替代实现」，但不可断言。 |

---

## 7. 与 L1 的边界（避免混淆）

| | L1 客户端→Temu | L2 服务端→客户端 |
|---|---|---|
| 载体 | `https://<temu-host>` + 十余个路径前缀族 | `wss://taojinchuhai.com/ws/client.ws` + `execFeature` |
| 触发者 | 客户端主动 | 服务端下发 |
| 凭证 | Temu 卖家 cookie（`seller_temp`+`mallid`）、广告 `auth_token` | WS `token`（客户端鉴权）+ 下发 payload 里的 Temu cookie |
| 客户端角色 | 调用方 | 执行方 |
| 文档 | `docs/contracts/endpoints.md` 表 A | 本文 |

**关键点**：L2 的 `execFeature.data.cookie` 正是 L1 所需的 Temu 卖家 cookie —— 即**服务端把 L1 的凭证在 L2 里下发**。
这解释了为什么三大卡死项（尤其广告推广的 `adsCookie`）在客户端无法独立实现（见 `docs/contracts/stuck-items.md`）。
