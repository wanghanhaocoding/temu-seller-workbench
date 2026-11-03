# IP 隔离（代理池）实现说明

> 对标竞品「IP隔离」弹窗。本文回答三件事：竞品怎么做的、我方做成什么样、哪些没做以及为什么。

> ## ⚠ 入口纠偏（易混两件事）
>
> 竞品顶栏的**「代理中心」不是 IP 隔离**。它指向 `taojinchuhai.com/agent/center`，
> 是**分销返佣**页：邀请链接/邀请码、邀请人数、10% 分成比例、累计分成、累计提现、可提现、提现申请。
> IP 隔离是**店铺页操作列**里的「IP管理」弹窗（本文描述的那个）。
>
> | | 竞品「代理中心」 | 本文的「IP隔离 / IP管理」 |
> |---|---|---|
> | 位置 | 顶栏 → `/agent/center` | 店铺页操作列 → 弹窗 |
> | 本质 | 邀请注册返佣 | 一店一 IP 的代理绑定 |
> | 涉及钱 | 是（分成、提现） | 否 |
> | 本工具 | **不做**（自用单店工具，无支付/分账体系）；顶栏该项置灰并注明原因 | 已实现 |
>
> 初次实现时误把 IP 隔离弹窗挂在顶栏「代理中心」上，已纠正为店铺页「IP管理」。
> 相关：功能手册 → [`../FEATURES-OUR-TOOL.md`](../FEATURES-OUR-TOOL.md)；竞品拆解 → [`../FEATURES-COMPETITOR.md`](../FEATURES-COMPETITOR.md)。

---

## 1. 竞品是怎么做的

竞品把这件事拆成两层，**不能混为一谈**。

### 层 1：代理池管理（web 后台，截图那个弹窗）

从界面反推出的数据模型：

| 字段 | 含义 |
|---|---|
| `ID` / `IP` | 代理资源主键 / 出口地址 |
| `已分配账号` | 与 Temu 账号 1:1 绑定 |
| `过期时间` / `代理状态(正常/已过期)` | 代理是租来的，有生命周期 |
| `代理类型` | 协议/线路类型 |
| `淘金IP` / `比特IP` 两个 tab | 两条供应商渠道：自营池 + 比特浏览器代理 |
| `购买IP` / `一键分配` / `一键续费` / `移入到` | 采购 → 分配 → 续期 → 迁移 |

**关键**：客户端不参与分配。反混淆的 `api/server/*` 七个模块里**没有**任何代理相关接口；
代理是服务端通过 WS `execFeature` 的 payload 直接下发的（`docs/contracts/ws-protocol.md#4`）。

### 层 2：客户端拿到 `proxy` 后怎么用（源码级证据）

**① HTTP 直连请求层 —— SOCKS5 带认证**

```
SocksProxyAgent("socks5h://<user>:<pass>@<ip>:<port>")
```
证据：`docs/contracts/api-modules.md#60`，原始指针 `api__temu__request.js#L232-L233`。
`socks5h` 的 `h` = **DNS 也在远端解析**（防 DNS 泄漏）。

**② 浏览器层 —— 必须套本地中转，不能直传 `--proxy-server`**

证据：`app-extract2/deob/puppeteer_taojin.pretty.js#L131-L151`

```js
new ProxyChain.Server({
  port: await getAvailablePort(...),
  prepareRequestFunction: () => ({
    upstreamProxyUrl: `socks5h://${user}:${pass}@${ip}:${port}`
  })
}).listen();
args.push(`--proxy-server=http://127.0.0.1:${localPort}`);
```

原因：**Chromium 的 `--proxy-server` 不支持带用户名密码的 SOCKS5 认证**，必须本地中转代填凭据。

**③ profile 隔离**：一店铺一 `userDataDir` + 独立指纹 + `puppeteer-extra-plugin-stealth`
+ `ignoreDefaultArgs: ['--enable-automation']`（`#L40-L43`）。

**④ 调试旁路**：`isDev()` 时强制走 `HttpsProxyAgent("http://127.0.0.1:8000")`，与业务代理互斥。

---

## 2. 我方做成什么样

### 2.1 改了什么（本文件对应的提交）

| 文件 | 作用 |
|---|---|
| `server/proxy-db.mjs` | **新增**。代理池持久层：表、CRUD、分配/续费、网段校验 |
| `server/proxy-relay.mjs` | **新增**。本地 HTTP 中转 → 上游 SOCKS5（Chromium 不支持带认证的 SOCKS5，必须有这层） |
| `server/temu-client.mjs` | **修改**。`#req` 真正接上 undici `ProxyAgent`（此前 `proxy` 字段从不生效） |
| `server/api-server.mjs` | **修改**。10 条 REST 路由 + `buildClient` 把店铺代理传下去 + 登录/开店铺带 mallId |
| `server/temu-browser.mjs` | **修改**。profile 按 mallId 分 + 浏览器流量走本地中转 + 登录也走代理 |
| `auto-login.mjs` | **修改**。接收 `TEMU_PROXY_SERVER`，Chromium 启动参数注入代理与 WebRTC 防漏；复用前同样校验实例一致性 |
| `server/browser-instance.mjs` | **新增**。Chromium 实例台账：复用前必须比对 (profile, 代理)，不一致就关掉重开（见 §2.6） |
| `server/fingerprint.mjs` | **新增**。指纹隔离（确定性 / 互异 / 地理自洽），见文末附；国家码推导见 §2.6 |
| `server/wallet.mjs` | **新增**。积分与购买（见文末附） |
| `src/components/ProxyPurchaseModal.vue` | **新增**。购买IP 弹窗（积分制，见文末附） |
| `scripts/check-proxy-quality.mjs` | **新增**。代理 IP 质量自检（见文末附） |
| `scripts/verify-proxy-isolation.mjs` | **新增**。本特性的回归门禁（51 项，`npm test` 自动纳入） |
| `src/api/proxy.js` | **新增**。前端 API 层 |
| `src/components/ProxyIsolationModal.vue` | **新增**。弹窗（双 tab、筛选、分配/续费/解绑/删除） |
| `src/views/temu/mall/index.vue` | **修改**。店铺页加「IP管理」入口 + 当前代理摘要（可见「有没有走代理」） |
| `src/App.vue` | **修改**。顶栏「代理中心」置灰（竞品此处是分销返佣页，本工具不做） |

### 2.2 数据模型

表 `proxy`（在 `data/temu.db`，独立模块独立句柄，与采集库无耦合）：

```
id / source / protocol / host / port / username / password / bit_profile_id /
assigned_mall_id / enabled / expire_at / note / created_by / created_at / updated_at
```

三个设计决定：

1. **`status` 不入库**，由 `expire_at` 实时算（`normal` / `expired` / `disabled`）。
   入库会造出「定时任务没跑 → 库里说正常 → 实际已过期」的假绿。
   存库的只有人能干预的 `enabled`。
2. **`source` 区分两个 tab**：`manual`（自带代理，手工录入）/ `bit`（比特IP，多一个 `bit_profile_id`）。
3. **密码只进不出**：读出口只返回 `hasAuth: true/false`，不回传明文。

### 2.3 代理来源：选 B+预留 C，而不是二选一

三种可选模型：

| | A. 自持代理池（自营） | B. 自带代理（用户买好填进来） | C. 接比特浏览器 |
|---|---|---|---|
| "购买IP"按钮 | 要钱包+计费+支付 | 变「添加IP」 | 变「从比特同步」 |
| 浏览器层代理 | 自己做 | 自己做 | **比特包了** |
| 指纹隔离 | 自己做（成本极高） | 自己做 | **比特包了** |
| 前置依赖 | 支付体系（**本仓零基础**） | 无 | 需装比特 + license |

**决定：表结构按 B 做，并为 C 预留 `bit_profile_id`。** 理由：表结构对 B/C 完全兼容，
先按 B 打通链路，日后装比特只换执行层（浏览器侧），表与弹窗不用改。
「购买IP」改为**「添加IP」** —— 本工具自用（`knowledge-base.md` 明确「不做多租户」），
没有支付体系的必要。

### 2.4 分配策略：按网段去重，不是按 IP 去重

这是**唯一一处不做在 UI 上的规则** —— 写在 `assignProxies` / `listProxies` 里，任何调用方绕不过去：

- **规则 1**：一个店铺只保留 1 个活跃代理（分配时自动解绑该店铺旧的）。
  否则「哪条 IP 在跑」不可判定，且平台会看到同店多 IP 快速切换。
- **规则 2**：同一 **/24 网段**内活跃代理数 ≤ `MAX_PER_SUBNET`（默认 3）。
  `1.2.3.4` 与 `1.2.3.5` 算**同段**，按字符串去重会放过这种情况。

超限返回 **409 `SUBNET_OVERFLOW`**，前端弹二次确认（`allowSubnetOverflow:true` 显式绕过），
**不静默降级**。

### 2.5 传输层：undici 而非 socks-proxy-agent

零新增依赖 —— Node 22 内置 undici，其 `ProxyAgent` 支持 `http/https/socks5`。

**关键适配（实测 undici 7.30.1 / Node v22.22.2）**：

| scheme | ProxyAgent |
|---|---|
| `http://` `https://` `socks5://` | ✅ 接受 |
| `socks5h://` `socks4://` | ❌ `Invalid URL protocol` |

因此 `socks5h` 映射为 `socks5://`。**这不是降级**，依据是源码：
`node_modules/undici/lib/core/socks5-utils.js#L30-L37` 对任何非 IPv4/IPv6 地址一律按
**DOMAIN (0x03)** 发送，由代理服务器解析 DNS —— 正是 socks5h 的语义。undici 没有
「本地解析」的 socks 模式，两者在 undici 下等价，隔离强度不变。

> ⚠ 反直觉之处：curl 里 `socks5://` 是**本地**解析、`socks5h://` 才是远端解析。
> 但本项目存的 `socks5` 在 undici 下**同样远端解析**。别照 curl 的语义理解这里的字段值。

**安全约束**：
- 代理失效**不静默回退直连**（静默回退 = 以为隔离了其实没隔离，比直接报错危险得多）
- 日志只打脱敏的 `scheme//host:port`，绝不把 `user:pass` 写进日志
- 不支持的 scheme（如 `socks4`）明确抛错，不回退

### 2.6 回归修正：三个「不报错但错」的静默缺陷

下面三处共同点是**静默** —— 不抛异常、不报错、日志里也看不出来，只是结果不对。
这类缺陷最难发现，所以每处都在 `scripts/verify-proxy-isolation.mjs` 里留了断言
（`npm test` 自动纳入，无需改清单）。

#### ① 普通 HTTP 转发：假的空 200 + 二次包装帧

| | |
|---|---|
| **现象** | 走代理的 `http://` 请求返回 `200` 但 body 为空；修掉半关闭后又变成**嵌套一层完整 HTTP 报文** |
| **根因** | `req.pipe(sock)` 对 GET 这类无 body 请求会**立刻 `sock.end()`**，隧道在上游响应回来之前就半关闭 → 立刻 EOF（0 字节）；同时把上游原始报文 `sock.pipe(res)` 灌进 `http.ServerResponse` 会**再包一层帧** |
| **为什么危险** | 空 200 **不是报错**，调用方会以为成功。连真客户端 curl 也看不出来，只有断到字节层才知道 |
| **修法** | 交给 Node 的 HTTP 客户端分帧：`http.request` + 自定义 `http.Agent`（`createConnection` 里建 SOCKS5 隧道），响应 `upstreamRes.pipe(res)`。**不要再改回原始字节直搬** |
| **守住它的断言** | `relay.plainForwardBodyOk` / `relay.plainForwardNoNestedFraming` / `relay.plainForwardStatusOk` |

#### ② 浏览器实例盲复用：报告已隔离，实际直连

| | |
|---|---|
| **现象** | 「先在无代理状态下打开过店铺 → 之后才配好代理 → 再打开店铺」→ 浏览器**直连本机 IP**，而接口返回 `proxy: { enabled: true }` |
| **根因** | CDP 端口固定（`CDP_PORT`，默认 9224），一个进程只有一个 Chromium；而 `--user-data-dir` / `--proxy-server` 是**启动参数，进程内不可变**。原实现只判断「端口是否活着」就 `return 'reused'` |
| **为什么危险** | 这是**假阳性隔离**：用户以为在隔离，实际已暴露本机 IP —— 比直接失败危险得多 |
| **修法** | 新增 `server/browser-instance.mjs` 实例台账（按**端口**记账，落在 `<profile 根>/cdp-<port>.instance.json`）。复用前必须 `isInstanceCongruent(ledger, profileDir, proxyServer)`；不一致 → `closeBrowserViaCdp()`（CDP 的 `Browser.close`，跨平台且不需要 pid，因为实例可能是别的进程起的）后重开；**关不掉就抛错**，绝不返回 `'reused'`。读不到台账 = 不知道它是谁 = 视为不一致 |
| **顺带修复** | 后端重启后本地中转换了端口 → 旧窗口指向死端口，现在会被判为不一致并重开。`auto-login.mjs` 登录路径同样处理：在无代理窗口里登录 = 「本机 IP 登录、代理 IP 操作」，这是最敏感的矛盾信号 |
| **守住它的断言** | `browser.reuseGuardedByCongruence` / `browser.reusedOnlyAfterCongruence` / `browser.mismatchClosesBeforeRelaunch` / `browser.mismatchFailureIsExplicit` / `login.reuseGuardedByCongruence` / `login.noBlindReuse` + 9 条 `instance.*` 纯函数断言 |

#### ③ 指纹国家码静默回落：境外代理配出中文时区

| | |
|---|---|
| **现象** | 代理是境外 IP、记录里没标国家 → 指纹时区 `Asia/Shanghai`、语言 `zh-CN` |
| **根因** | `countryFromProxy()` 推不出国家时 `return DEFAULT_COUNTRY`（CN）；`deriveFingerprint()` 对未知国家码也静默改成默认 |
| **为什么危险** | 「出口在美国、时区语言在中国」是平台最容易识别的**强关联信号**，IP 隔离做得再对也会被串。而且现象看着「一切正常」 |
| **修法** | 有代理但国家推不出来 → 抛 `COUNTRY_UNRESOLVED`（映射 HTTP 400，把可操作文案透到 UI），**不猜**。`DEFAULT_COUNTRY` 只用于「无代理 = 直连 = 平台看到的就是本机 IP」这一种自洽场景，并可用 `TEMU_LOCAL_COUNTRY` 覆盖。同时给弹窗补了「国家」选择器 —— 后端报错而 UI 无处可补就是死路 |
| **守住它的断言** | `country.unresolvedIpThrows` / `country.noSilentCnFallback` / `country.invalidMarkedThrows` / `fingerprint.rejectsUnknownCountry` / `country.directUsesLocalDefault` / `ui.countrySelectableInForm` / `api.countryUnresolvedMapped400` |

**三处共用一条线：宁可不给，也不静默给错。**
反向验证方式也统一 —— 把代码改回旧逻辑，断言必须变红。例如把 ③ 改回静默回落，
门禁会报 `country.unresolvedIpThrows  "returned=\"CN\"" != "threw=COUNTRY_UNRESOLVED"`，
而不是含糊的失败。

---

## 3. 验证证据（实测，非推断）

| 项 | 方法 | 结果 |
|---|---|---|
| 直连不受影响 | 默认 `proxy=false` 请求 `agentseller.temu.com` | 200 / 1640ms |
| **代理真的生效** | 配 `socks5h://127.0.0.1:9`（死端口） | `ECONNREFUSED` —— 证明走了代理且被适配 |
| **端到端链路** | `proxyForMall` → `proxyUrlOf` → `TemuClient` → 真实出站（代理填 `203.0.113.9`，TEST-NET-3 保留段） | `UND_ERR_CONNECT_TIMEOUT` 10.7s —— **请求真的被送往该代理，没有回退直连** |
| `socks5h` → `socks5` 适配 | 单元 | `adapted: true`，日志明示「均为远端解析 DNS」 |
| `socks4` 拒绝 | 单元 | 正确抛错 |
| 网段校验 | 同 `/24` 分配到第 4 条 | **409** + 指明 `1.2.3.0/24（已用 3，本次 +1，上限 3）` |
| 不同 `/24` | 分配 | 成功 |
| 一店一 IP | 给同店铺再分配 | 自动解绑旧的（`unassigned` 随响应返回） |
| 续费边界 | 2027-01-01 + 30 天 | 2027-01-31（以较晚者为基准） |
| 过期状态 | `expireAt=2020-01-01` | `status=expired, expired=true`，且被 `proxyForMall` 排除 |
| 入参校验 | 7 类非法输入 | 全部 400 且文案指明怎么改 |
| 密码不外传 | 列表响应字段 | 无 `password` 键，只有 `hasAuth` |
| 中文编码 | 409 响应字节比对 | UTF-8 正确（`e7bd91e6aeb5...` = 「网段超限」） |
| 前端构建 | `npx vite build` | 通过 |
| 既有回归 | `node scripts/verify-all.mjs` | 仅 1 项既有失败（`verify-logs-evidence` 日志基线漂移，与本次无关，基线复现） |
| **IP 隔离回归门禁** | `node scripts/verify-proxy-isolation.mjs` | **51/51 一致**（relay 转发面活体回环 + 指纹面 + 约束面 + 实例台账面 + 静态面），`npm test` 自动纳入；反向验证见 §2.6 |

---

## 4. 浏览器层（已补齐）

### 4.1 为什么必须有本地中转

Chromium 的 `--proxy-server` **不支持带用户名密码的 SOCKS5**（只能免认证）。而代理服务商
几乎都要认证。竞品的解法就是本地中转：`proxy-chain` 起 HTTP 代理 → 转发到
`socks5h://user:pass@ip:port` → 把本地端口给 Chromium
（`app-extract2/deob/puppeteer_taojin.pretty.js#L131-L151`）。

`server/proxy-relay.mjs` 是同一思路的**零依赖实现**（不引 proxy-chain），支持
CONNECT 隧道 + 普通 HTTP 转发 + SOCKS5 认证（RFC 1928 / RFC 1929）。
自己写而非引依赖的理由：协议本身很短，且能精确控制「不允许绕过」。

### 4.2 三个关键细节

1. **目标域名远端解析**：一律以 `ATYP=0x03 DOMAIN` 发给上游，由代理服务器解析 DNS。
   若本地先解析再连 IP，DNS 查询会暴露给本地网络/运营商 —— 竞品用 `socks5h` 正是为此。
2. **WebRTC 必须关**：加 `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`。
   WebRTC 走 UDP 会绕过 HTTP 代理直接暴露本机 IP，这是最典型的翻车点。
3. **登录也要走代理**：`startLogin({mallId})` 会把 profile 与中转地址经 env 传给
   `auto-login.mjs`。否则「登录时本机 IP、操作时代理 IP」本身就是关联信号。

### 4.3 资源释放：`close()` 不能挂住

中转的 `close()` 最初只 `server.close()`，但浏览器 keep-alive 连接会让它一直等 ——
换店铺或进程退出时调用方会卡死（实测：CDP 关掉浏览器后 `await relay.close()` 挂住不返回）。
已改为先 `destroy` 所有隧道 + `server.closeAllConnections()`，并加 3 秒兜底超时。

### 4.4 实测证据（真实 Chromium，非模拟）

判定标准 = SOCKS5 测试服务端是否收到 Chromium 发出的 CONNECT：

```
[1] 中转就绪: http://127.0.0.1:18543 -> 上游 127.0.0.1:18443
[2] Chromium 已启动，等待 CDP…
[3] CDP 就绪
[4] 页面 title: TEMU Agent Center          ← 页面真的打开了
[5] SOCKS5 端收到的 CONNECT: 5 条
     DOMAIN|agentseller.temu.com|443
     DOMAIN|bstatic.kwcdn.com|443
     DOMAIN|us.pftk.temu.com|443
✅ 浏览器流量确实经过代理（且是域名形式 = 远端解析 DNS）
```

> 注意：Temu 的页面会去多个域（`bstatic.kwcdn.com` 静态资源、`us.pftk.temu.com` 埋点）。
> 这些**全部**走代理，说明不是只劫持了主域 —— 部分劫持等于没隔离。

### 4.5 profile 隔离

`profileDirFor(mallId)` → `userData/<mallId>`；同一 `userDataDir` 被两个实例打开会报
"browser is already running"，且登录态/缓存会互相覆盖。目录名做清洗防穿越：

| 输入 | 结果 |
|---|---|
| `634418231468795` | `userData/634418231468795` |
| `''` / `null` | `userData/default` |
| `../../etc/passwd` | `userData/.._.._etc_passwd`（仍在 ROOT 内，实测 `path.relative` 校验通过） |

兼容：`TEMU_PROFILE` 显式指定完整目录时优先用它（单店铺老配置不破坏）。

**旧布局自动迁移**：改造前 profile 硬编码为 `userData/7009`（账号 id）。首次按新规则取目录时，
若旧目录存在而新目录不存在，则 `rename` 整体迁移（不复制，避免 448MB 双份 + 登录态分叉）。
**迁移失败时回退用旧目录**（绝不因为"目录名规范"丢掉登录态）：

- 触发条件：目录被运行中的 Chromium 占用 → `EPERM`
- 处理：`console.warn` 提示「关闭所有 Temu 浏览器窗口后重启即可完成迁移」，继续用旧目录
- 闸门：只尝试一次（`legacyMigrationTried`），否则每次调用都刷 EPERM 日志
- 实测：Chromium 占用时返回 `userData/7009`，登录态完好；连调 3 次只有 1 条告警

**后端必须与浏览器用同一个 `profileDirFor`**。改这一项时发现 `api-server.mjs` 的 `PROFILE`
仍是硬编码 `userData/7009`，而浏览器已写到 `userData/<mallId>` —— 这会让三级回退的
第 3 级（读 profile cookie）永远读不到，且多店铺互相串。已改为共用 `profileDirFor(MALL_ID)`
（注意 `PROFILE` 定义必须排在 `MALL_ID` 之后，否则 TDZ 崩溃）。

---

## 5. 没做的部分（诚实声明）

| 项 | 状态 | 说明 |
|---|---|---|
| **从比特同步** | ❌ 501 | 需要比特本地 API（默认 `54345`）+ `/browser/list` 响应里的「代理」字段形状。当前明确 501 并给出设置方法，**不返回假成功**。**为什么没有硬写**：手里既没有比特浏览器，也没有它的接口响应样本 —— 按文档猜字段名写出来的是「看着能跑、实际不知对不对」的集成，比 501 更危险。凑齐「比特装好 + `BIT_API_URL` 可达 + 一份 `/browser/list` 响应样本」后，映射本身约 30 行 |
| **购买IP / 计费** | ✅ 已做（积分制） | `server/wallet.mjs` + `ProxyPurchaseModal.vue`：充值 / 扣减 / 两段式（占位 → 回填），定价 9000 积分 = 9 元/月。**支付网关 ⛔ 不做**（需商户资质与资金合规），见文末附 |
| **代理中心（分销返佣）** | ⛔ 不做 | 竞品顶栏那个入口是邀请返佣（10% 分成/提现）。本工具无支付分账体系，顶栏置灰并注明 |
| **代理质量检测** | ✅ 已做 | `scripts/check-proxy-quality.mjs`（手动全量体检）+ `POST /api/proxy/health`（把结果写回池子）。分类器与后端共用 `server/proxy-quality.mjs`。见文末附，**局限也写在那里**（共享池与历史信誉不可测） |
| **`/24` 之外的去重维度** | ⚠️ 部分 | **ASN 已纳入**：体检解析 `ASN`，分配时做**同源提示**（只提示、不硬阻塞 —— ASN 没有可引用的行业阈值，且同供应商多个不同 `/24` 是常见采购方式）；归属地/城市维度仍未做 |
| **relay 的残留风险：本机其它进程可借用** | ⚠️ 已知，未修 | relay 绑 `127.0.0.1` + 随机端口，但**本身无鉴权**——因为 Chromium 无法在 `--proxy-server` 里带凭据（那正是必须有这层中转的原因）。真正的修法是走 CDP 的 `Fetch.authRequired` 代填代理凭据，但**未经实测**（本仓已有教训：从源码看到参数 ≠ 参数生效），且在 `auto-login.mjs` 子进程里要再实现一份。故现阶段保持并记录，不盲改 |
| **弹窗 UI 的自动化验收** | ❌ 未做 | 弹窗的**动作集在 API 层已被两个门禁覆盖**（`verify-proxy-isolation` 79 项 + `verify-proxy-health` 23 项：分配/解绑/续费/删除/回填/体检/双维度占用/实测出口）；**未覆盖的是 Vue 点击接线与渲染**。要补就扩 `desktop/smoke/dryrun-e2e.mjs`（已有 Electron E2E 基座），但它依赖 Electron + dev server，不能进 `npm test` |
| **浏览器指纹** | ✅ 已做（自建，够用非隐身） | `server/fingerprint.mjs` 两层落地（启动参数 + CDP 注入）；能力边界见文末附（TLS/JA3、深检测下的 GPU 驱动改不了） |

---

## 6. 下一期建议（按价值排序）

> 已完成项已从这里移除：「代理质量探测」→ 见文末附（`scripts/check-proxy-quality.mjs`）；
> 「浏览器指纹隔离」→ 见文末附（`server/fingerprint.mjs`）。

1. **比特同步**（`/browser/list` → `proxy` 表，`source=bit`）——
   当前是明确的 501 桩（配了 `BIT_API_URL` 也仍 501，**不返回假成功**）。需按官方
   `/browser/list` 的「代理」字段映射，并带上 `bitProfileId`（窗口 id）。
   **前置资源**：比特装好 + `BIT_API_URL` 可达 + 一份真实响应样本（见 §5）。
2. **弹窗 UI 的 Electron E2E**：扩 `desktop/smoke/dryrun-e2e.mjs`（不能进 `npm test`）。
3. 代理健康巡检的**定时/计划**：现在只有手动触发（发真实外网请求的频率应由使用者决定）；
   若要做自动，得先定频率与失败重试策略，并解决「后台静默发外网请求」的可见性问题。
4. 归属地/城市维度的去重（在 ASN 之上再细分）。


---

# 附：浏览器指纹隔离

> IP 隔离解决「网络身份」，指纹隔离解决「设备身份」。只做前者等于「换了网络但还在同一台机器上」。

## 竞品的指纹能力（实测，非推断）

竞品全部指纹相关手段，从反混淆产物穷举：

| 手段 | 证据 | 实际作用 |
|---|---|---|
| `puppeteer-extra-plugin-stealth` | `require("puppeteer-extra-plugin-stealth")` + `.use()` | ✅ 存在，但是**反自动化检测**，不是指纹隔离 |
| `ignoreDefaultArgs: ['--enable-automation']` | 启动参数 | ✅ 反检测，同上 |
| `--fingerprint=<profileName>` | `push("--fingerprint=" + profileName)` | ❌ **无效**（下方实测） |
| `--lang=zh-CN` | 启动参数 | ⚠️ **写死中文**，所有店铺一致 —— 本身就是关联信号 |
| 独立 `userDataDir` | `getUserDataDir(profileName)` | ✅ 缓存/Cookie 隔离（非指纹） |

**全仓零命中**：`addScriptToEvaluateOnNewDocument`、`evaluateOnNewDocument`、Canvas/WebGL/Audio 伪造、指纹配置界面、指纹类库依赖。

### `--fingerprint` 实测无效

A/B 对照（本机 Chromium 142，与竞品同一路径 `AppData\Local\Chromium\Application\chrome.exe`）：

裸启动 vs 竞品完整参数（`--no-sandbox --lang=zh-CN --fingerprint=7009`），7 项指纹**逐字节相同**：

```
ua       相同  Chrome/142.0.0.0
platform 相同  Win32
hc       相同  16
tz       相同  Asia/Shanghai
lang     相同  zh-CN
webgl    相同  ANGLE (NVIDIA GeForce RTX 3050 Laptop GPU ...)
canvas   相同  ...SURBVAMAVJ1jgz2nMsYAAAAASUVORK5CYII=
```

原因：官方 Chromium 静默忽略未知 `--xxx` 参数，竞品用的就是官方 Chromium，没有定制内核。

**结论：竞品没有真正的指纹隔离。** stealth 防的是「平台识别出你在自动化」，不是「识别出两个店是同一个人」。

## 我方实现（server/fingerprint.mjs）

### 三条原则

1. **确定性** — 指纹由 `mallId` 哈希派生，同店铺任何时刻同一套。
   指纹漂移比指纹不变更可疑（平台会记「这台设备变了」）。
2. **互异性** — 不同店铺派生值必须不同（哈希 + 池化取值）。
3. **地理自洽** — 时区/语言/UA 由该店铺**代理 IP 归属地**决定。
   美西代理配 `Asia/Shanghai + zh-CN` 是强关联信号。

### 两层落地

| 层 | 手段 | 覆盖项 | 特点 |
|---|---|---|---|
| 启动参数层 | `--lang` `--window-size` `--accept-lang` | 语言、窗口尺寸 | 内核级生效，最稳 |
| CDP 注入层 | `Page.addScriptToEvaluateOnNewDocument` | 时区、语言、UA、平台、Client Hints、`hardwareConcurrency`、`deviceMemory`、屏幕、WebGL vendor/renderer、Canvas 噪声、Audio 噪声、`toString` 伪装 | JS 可见层 |

### 关键实现细节

- **注入必须早于首次导航**：`addScriptToEvaluateOnNewDocument` 只对之后创建的文档生效。
  若先导航再注入，首屏风控探针已带真实指纹发出 —— 等于没做。
  代码里注释明确，且登录（`auto-login.mjs`）与开店铺（`openShop`）都在导航前注入。
- **确定性噪声**：Canvas/Audio 噪声来自 mallId 派生值，不是随机数。
  随机噪声会让同一家店两次访问指纹不同，比不伪装更可疑。
- **`toString` 伪装**：被替换的原生函数 `toString()` 会暴露「这个函数被改过」，
  统一改写为 `function () { [native code] }`。
- **全量 try/catch**：任一补丁抛错不污染页面 JS 环境 —— 宁可某项没改成，不能让页面白屏。
- **一致性**：`Date.getTimezoneOffset` 与 `Intl` 时区同步改，否则两处矛盾反而暴露。

### 档位（`TEMU_FINGERPRINT_LEVEL`）

| 档位 | 内容 | 适用 |
|---|---|---|
| `full`（默认） | 全部，含 Canvas/WebGL/Audio | 需要防关联 |
| `conservative` | 只改时区/语言/硬件/屏幕，不碰渲染层 | 担心渲染错乱时降级 |
| `off` | 不改 | 排障用 |

### 实测证据

真实 Chromium + 真实代码路径 `openShop`：

```
=== A. full 档（mallId=634418231468795, country=US）===
 tz=America/New_York lang=en-US hc=16 dm=16 screen=1600x900（与期望一致）
 canvasHash=3991385931  webglRenderer=ANGLE (NVIDIA GeForce RTX 3060 ...)
 getParamToString="function () { [native code] }"

=== B. 同店第二次 ===
两次指纹完全一致: PASS ✅

=== C. 不同店铺 ===
canvasHash  3991385931 | 1380944583  (不同)
webglRenderer  RTX 3060 | GTX 1660 SUPER  (不同)
hc  16 | 4   tz  America/New_York | America/Denver   screen  1600x900 | 1536x864
```

真实 Temu 页面验证（`agentseller.temu.com`）6 项全部与期望一致。

**时序验证**（最关键）：让页面自身的首屏脚本记录 `navigator` 值，
结果与注入值一致 → 证明注入早于页面脚本：

```
新文档里页面脚本看到: SELF|HC:16|TZ:Asia/Shanghai|LANG:zh-CN
期望:                HC=16  TZ=Asia/Shanghai  LANG=zh
注入对新文档生效（早于页面脚本）: PASS ✅
```

## 能力边界（诚实声明）

CDP 注入只能改 **JS 可见层**。改不了：

| 项 | 说明 |
|---|---|
| TLS/JA3 指纹 | 内核层，CDP 无法触及 |
| 部分深检测下的 GPU 驱动一致性 | 只改了 WebGL 字符串，真实驱动信息在某些检测路径仍可读 |
| 字体文件真实字节 | 只能改 `document.fonts` 与测量结果 |
| 时区对 `Date` 的深层影响 | `getTimezoneOffset` 与 `Intl` 已同步，但 `new Date().toLocaleString()` 的某些边缘路径仍走真实时区 |

要彻底隔离需上指纹浏览器（比特/AdsPower/紫鸟）—— 它们改渲染层与内核参数。
**本模块是「够用的自建方案」，目标是覆盖主流检测项，不是绝对隐身。**


---

# 附：购买IP（积分制）

> 对标竞品「购买IP」弹窗。核心不是「怎么接支付」，而是**为什么用积分**。

## 竞品的原型（截图实证）

```
数量：1        周期：○月 ○季 ○半年 ○年
所需积分：9000 * 1 = 9000
[取消] [确认购买]
```

界面直接给出了算式与四个周期单选项。用户实测口径：**9 元 / IP / 月**，即 **1000 积分 = 1 元**。

## 为什么是积分而不是直连支付

这是竞品设计里最值得复用的部分：

| | 直连支付 | 积分制 |
|---|---|---|
| 购买 IP | 每次走一次支付网关（下单/回调/对账/失败重试） | **只是一个内部扣减动作** |
| 支付发生次数 | 每次购买一次 | **只在「充值」一处** |
| 失败处理 | 支付成功但发 IP 失败 → 需退款流程 | 同一事务内回滚 |
| 对账 | 支付单 ↔ 订单 ↔ IP，三方核对 | 余额 + append-only 流水，两方核对 |

**结论：把「钱」和「货」解耦。** 充值是一次性的人工动作，购买是纯记账。

## 本工具的定价（`server/wallet.mjs`）

| 周期 | 单价（积分） | 折扣 | 实付 |
|---|---|---|---|
| 月 | 9000 | — | 9 元 |
| 季 | 25700 | 95 折 | 25.7 元 |
| 半年 | 48600 | 9 折 | 48.6 元 |
| 年 | 91800 | 85 折 | 91.8 元 |

月价与被截图的 `9000 × 1 = 9000` 完全一致。

## 一个必须说清的设计：占位 → 回填

本工具**不内置 IP 供应商**，所以购买流程是两段式：

```
① 购买（扣积分）→ 建 N 条占位记录：host=<pending>, port=0, enabled=0
② 回填（拿到供应商下发的 host/port 后）→ enabled=1，才有资格被分配
```

**为什么不做成「买完就可用」**：没有真实供应商的情况下，直接标记可用会产生
`proxyForMall` 返回一条连不上的记录 —— 然后浏览器/请求层**静默失败或回退直连**，
用户以为「配了代理」，实际本机 IP 已暴露。这是本项目反复守的一条线：
**宁可明确不可用，也不静默降级。**

代码里做了三重保证：
- `proxyForMall` 用 SQL 排除 `host=PENDING_HOST` 或 `port<=0` 的行
- `chargePurchase` 只续期**不无条件启用**（只对可用的置 `enabled=1`）
- 前端列表里待生效记录显示「回填」按钮，状态是 `disabled`

## 与指纹的联动

购买时选 `country` → 该批代理带国家标记 → `deriveFingerprint` 按国家派生时区/语言/UA。
所以「美国 IP + 中文时区」这种矛盾不会出现（前提是买的时候选对国家）。

## 没有做什么

| 项 | 状态 | 原因 |
|---|---|---|
| 支付网关 | ⛔ 不做 | 需商户资质与资金合规，与自用工具定位不符 |
| 自动对接供应商 API 下单 | ❌ 未做 | 各供应商 API 差异大；且未选定供应商 |
| 积分有效期 / 过期清零 | ❌ 未做 | 自用账户无必要 |

## 实测

| 项 | 结果 |
|---|---|
| 报价复刻截图算式 | `9000 × 1 = 9000` ✅ |
| 未充值购买 | 402 `INSUFFICIENT_POINTS`，提示差额 ✅ |
| 购买 2 条 | 扣 18000，余额正确 ✅ |
| 占位不可用 | `enabled=false`，`proxyForMall` 返回 null ✅ |
| 回填后可用 | `enabled=true`，`proxyForMall` 取到 ✅ |
| 事务原子性 | 一个 id 不存在 → 整单不扣钱 ✅ |
| 续期累加 | 已有过期时间往后叠，不重置 ✅ |
| 参数校验 | 数量 0/21、周期非法、充值负数/非整数 → 全部 400 ✅ |


---

# 附：代理 IP 质量自检（`scripts/check-proxy-quality.mjs`）

> 买之前验供应商、买之后验货。**没有这个脚本，买 IP 等于开盲盒。**

## 为什么必须有

买 IP 最大的风险不是贵，是「买到脏的却不知道」：

| 风险 | 能否外部检测 | 本脚本 |
|---|---|---|
| 声称住宅，实际机房 | ✅ 可（ASN 启发式） | 已实现 |
| 声称独享，实际共享池 | ❌ 不可（供应商内部信息） | 明确标注不可测 |
| IP 历史信誉（是否被平台标记） | ❌ 不可（需平台内部数据） | 明确标注不可测 |
| DNS 泄漏 | ✅ 可 | 已实现 |
| WebRTC 泄漏 | ✅ 可（真实浏览器） | 已实现（`--webrtc`） |
| 归属地与店铺注册地不符 | ✅ 可 | 已实现（`--expect-country`） |
| 同 `/24` 已有活跃代理 | ✅ 可（本地代理池） | 已实现 |

**后两项最容易漏，也最致命** —— 它们让「看起来配了代理」变成「实际没隔离」。

## 用法

```bash
# 验一个候选代理（买之前问供应商要一条试用的）
npm run check:proxy -- --proxy socks5h://user:pass@1.2.3.4:1080 --expect-country US

# 验代理池里已录入的
npm run check:proxy -- --id 3

# 含 WebRTC 泄漏检测（启动真实 Chromium，约 15 秒）
npm run check:proxy -- --id 3 --webrtc

# JSON 输出（便于脚本/批量消费）
npm run check:proxy -- --id 3 --json
```

**退出码**：`0` 通过 / `1` 有 error（不建议用）/ `2` 参数或环境错误。

## 检测项与判据

| 项 | 判据 | 局限 |
|---|---|---|
| 连通性 | 经代理请求 `ipinfo.io/json` | — |
| 出口 IP | 返回的 `ip`（区分 v4/v6） | — |
| 归属地 | `country` / `region` / `city` | 依赖 ipinfo 数据准确性 |
| ASN / 组织 | `org` 字段 | — |
| **IP 类型** | 组织名正则：机房关键词（aws/azure/digitalocean/vps/colo…）→ error；运营商关键词（unicom/comcast/verizon…）→ ok；都不匹配 → warn | **启发式，非绝对**。小型 ISP 可能误判，需向供应商确认 |
| 国家匹配 | `--expect-country` 与实际比对 | — |
| DNS 解析位置 | 看 scheme：`socks5h` → 远端解析 ✅；`http` → 本地解析 ❌ | — |
| DNS 泄漏 | 代理出口与本机解析比对 | **近似检测**；权威判定需自建 DNS 探针 |
| WebRTC 泄漏 | 真实 Chromium + `RTCPeerConnection` 收集 candidate，查内网/公网本机 IP | 需 `--webrtc` |
| 网段占用 | `subnetUsage()` 查当前 `/24` 已用数 | — |

## 实测（本机真实 SOCKS5 服务端）

```
✅ 连通性        可用，延迟 819ms
   出口 IP      111.194.203.137
   归属地       CN Beijing Beijing
   ASN / 组织   AS4808 China Unicom Beijing Province Network
❌ 国家匹配      期望 US，实际 CN —— IP 与店铺注册地不符是强关联信号
✅ IP 类型      疑似运营商/住宅宽带（AS4808 China Unicom Beijing Province Network）
   DNS 泄漏     未发现明显泄漏（局限：权威判定需自建 DNS 探针）
✅ DNS 解析位置   socks5h：域名交给代理端解析（本地不查询，防泄漏）
✅ 网段占用      111.194.203.0/24 目前没有其它活跃代理
✅ WebRTC 泄漏    未收集到可泄漏的候选地址
```

**IP 类型判定单元验证**（4/4 通过）：

```
AS16509 Amazon.com, Inc.              -> 机房  ✅
AS14061 DigitalOcean, LLC             -> 机房  ✅
AS4808 China Unicom Beijing           -> 住宅  ✅
AS7922 Comcast Cable Communications   -> 住宅  ✅
AS12345 Some Random LLC               -> 未知  ✅
```

**退出码验证**：占位记录 2 / 不存在 2 / 无参数 2 / help 0 / 国家匹配 0 / 国家不符 1 —— 全部符合预期。

## 已知局限（写在这里，避免过度信任）

1. **共享池无法检测** —— 只能在合同里要求「独享」，或从平台侧封店反馈反推
2. **IP 历史信誉无法检测** —— 需平台内部数据
3. **DNS 泄漏是近似判定** —— 权威做法是自建权威 DNS + 随机子域观察回连，成本高
4. **IP 类型是正则启发式** —— 小型 ISP 可能误判（会落到 `warn`，不会误报 `ok`）
5. **不检测代理稳定性** —— 单次检测通过不代表长期稳定，建议隔几小时再测一次
