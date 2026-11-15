# 自动抠图方案（发货场景 · 免费通道版）

> 修订版（2026-11-15）：用户硬约束 **免费**——默认通道改为豆包网页版（doubao-web，免费），新增前台监控页（定时拉取待整理图片）。
> 基线 = Session `20261114-plan-auto-cutout` 的 plan 工件；修订 = Session `20261115-plan-cutout-free-page` / Run `run-b601e001ffec`（复检 PASS，置信度 0.85）。
> 结构化工件：`.workflow/sessions/20261115-plan-cutout-free-page/runs/run-b601e001ffec/outputs/`（plan.json + tasks/TASK-001..005.json + waves.json + dependency-graph.json）。
> 本文档是人类可读交付物；执行以 plan.json 任务分解为准。

## 1. 背景与目标

用户每天早晚两次发货，需要从商品原图快速抠出商品图（去背景的商品主体图）。**免费是硬约束**：不花一分钱 API 费用。

**交付形态**：
- 任务中心新增「自动抠图」任务（批量抠图，dryRun/真执行/失败回退照抄任务引擎语义）
- **前台监控页 `/pod/cutout`**（**侧栏有独立菜单入口**）：定时（5 分钟，间隔可配置）拉取本地收件目录的待整理图片，新图到达自动处理，列表展示待处理/处理中/已完成/失败 + 结果缩略预览；「立即检查」按钮可手动触发一轮完整轮询

## 2. 技术路线（免费，已核实可行性）

```
商品原图（丢进 data/cutout/in 收件目录）
  └─ 前台页 5 分钟轮询发现新图
      └─① askCodex 反推提示词（本机 Codex CLI，走 ~/.codex/config.toml 里已配好的 provider，不新增凭据）
          └─② 豆包网页版 generateOne（doubao-web 通道，CDP 驱动，免费，人工登录一次）
              └─ 透明底商品 PNG → data/cutout/out/
```

**① 反推提示词（0 新增计费）**：`askCodex`（`server/pod-image/prompt.mjs:88`，本机 Codex CLI —— 复用 `~/.codex/config.toml` 里既有的 provider/令牌，不新增密钥）——项目现成的「看图反推」入口。需新写**正向抠图模板**（`server/cutout/prompt-template.txt`：保留商品主体、去掉背景）。
⚠️ 命名陷阱：`taojin-pull.mjs` 的 `CUTOUT_TEMPLATE` 是「抠印刷图案」（逐字含「只保留图案本身，去掉商品实物」），语义相反；判据含正向 grep「商品主体」+ 负向值级断言（不含「只保留图案本身」）。

**② 豆包图生图（免费）**：`doubao-web` 通道——`server/doubao-web.mjs` CDP 驱动独立 Chromium 窗口（端口 9225）跑豆包网页版，`generateOne(prompt, 原图)`（:276）上传参考图+提示词生成。免费、不需 arkApiKey，**用户只需在弹窗里人工登录豆包一次**。
- **Ark API 通道（约 0.12 元/张）降级为付费备选，默认不用**；`provider` 字段保留可切换，判据把 provider 钉回 `'doubao-web'`。
- SenseNova 通道（已配 key）同样为付费备选。
- **透明底能力**：外部确认 Seedream 5.5 支持原生 RGBA 透明；免费网页通道能否出透明底由 TASK-001 免费 POC 实测（结论二值化：可用 / 回退白底 #FFFFFF）。

## 3. 方案总览：5 任务 / 3 波次

```
W1 串行闸门  TASK-001  免费 POC：askCodex 反推 + 豆包网页版生成实测（0 扣费）
W2 纵向切片  TASK-002  抠图任务（server/cutout-task.mjs + 正向模板）
            ‖ TASK-005  前台监控页（/pod/cutout + /api/cutout/state + 5 分钟轮询）
W3 并行两路  TASK-003  验证固化 ‖ TASK-004（可选二期）订单图源 CLI
```

依赖：`TASK-001 → TASK-002 → TASK-003 / TASK-004`；`TASK-002 → TASK-005`（同波内顺序 002→005）。
写集互斥：TASK-002={server/cutout-task.mjs, server/cutout/prompt-template.txt} ∩ TASK-005={src/views/pod/cutout.vue, src/router/index.js, src/api/temu.js, src/App.vue, api-server.mjs 路由段}=∅。

## 4. 任务详情

### TASK-001 前置实证：免费 POC（0 扣费）
- **类型**：probe，30–45m。**不需要任何 API key、不扣费**。
- **做什么**：`scripts/probe-cutout-free.mjs`——1 张样图 → askCodex 反推提示词（自定义 ask 只描述商品主体）→ 豆包网页版 `generateOne` 免费生成 → 解析 PNG IHDR colorType + zlib 统计全透明像素。
- **前置**：用户在弹出的豆包窗口里登录一次（人工操作）。
- **产出**：`data/evidence/` 下的 cutout-probe.json（provider/free/costApproxCny=0/ok/fallback/ms 等 12 键），结论二值化：`ok=true`（透明底可用）或 `ok=false + fallback='white-bg'`（回退白底）。
- **判据**：无 `images/generations`/`ARK_API_KEY`/ark.mjs import；`costApproxCny===0`。

### TASK-002 自动抠图任务（核心）
- **类型**：feature，60–90m。**写集仅 2 文件**：`server/cutout-task.mjs` + `server/cutout/prompt-template.txt`（不碰 ark.mjs / TaskConfigPanel / api-server，与 TASK-005 零碰撞）。
- **registerTask 形状**（照抄 pod-image-task.mjs）：`id:'cutout'`、`label:'自动抠图'`、`dryRunSupported:true`、`needsTemu:false`、`maxReal:200`、`interfaceStatus:'ready'`、fields（provider/inputDir/outDir/promptMode/background/skipExisting/maxCandidates）、`listCandidates`（只读扫 `data/cutout/in`）、`runItem`；不声明 sleepMs（D-EXEC-2）。
- **runItem 流程**：读原图 → askCodex 反推提示词（`promptMode:'codex'` + 正向模板；background 按 TASK-001 证据二选一）→ `generators['doubao-web']`（可替换注册表，支撑演练桩计数）→ `generateOne(prompt, 原图)` → 落盘 `<outDir>/<主干>.png` + `<主干>.prompt.txt`（照抄 pod 命名与 skipExisting）。
- **判据**：provider 夹回 `'doubao-web'`；dryRun 零调用 generateOne（桩计数）；请求体字段形状；模板正向/负向值级断言。

### TASK-005 前台监控页（用户要求的页面）
- **类型**：feature（纵向切片），60–90m，**4 条 [UI-observable] 判据**（修订后共 16 条判据）。**写集 5 文件**。
- **侧栏入口**：`src/App.vue` 侧边栏「AI设计」分组在既有菜单项（出图工作台 / 日日新生图）之后新增「**自动抠图**」项，点击 `router.push('/pod/cutout')`——逐字照抄既有菜单项形状（key/label/路由字段同构），不自创字段。
- **后端**：`server/api-server.mjs` 只新增 `GET /api/cutout/state` 路由段（照抄 pod-workbench 只读路由模式与鉴权链）——扫描 `data/cutout/in` 返回 `{items, counts, dirs, task, checkedAt}`：每图 `{name, stem, bytes, mtimeMs, status, result, failMessage}`，status=pending/processing/done/failed；空目录 200+空列表；只回计数与 basename 不回绝对路径（R-05 口径）。另有 `?thumb=<name>` 二进制下发（basename 收口防路径穿越，白名单校验，200/404）。
- **前端**：`src/views/pod/cutout.vue`（照抄 workbench.vue 结构与 blob 预览生命周期）+ 路由 `/pod/cutout` + `fetchCutoutState()/fetchCutoutThumb()`。
  - **定时轮询（间隔可配置 + 手动触发）**：
    - 页头间隔选择器：选项 1/5/10/30 分钟 + 自定义分钟输入（a-input-number，min 1，max 120）
    - 存 localStorage（键 `cutout_poll_minutes`，默认 '5'）；改间隔立即重置计时器（clearInterval 旧值 + setInterval 新值）；onMounted 读初值，onUnmounted 清理
    - **「立即检查」按钮**：点击立即执行一轮完整 poll（重扫收件目录 + 发现新图 + 走自动处理分支），与定时轮询共用同一个 poll() 函数，不等间隔
  - **新图到达自动处理**：`seenNames` 比对，首轮只登记；新图出现 → 先演练（dryRun）再真执行（`arming` 防重入）；未登录豆包只登记并提示
  - **列表四态**：待处理/处理中/已完成/失败 + 结果缩略图（blob URL）+ 失败原因；另有「演练」「开始抠图」手动按钮（手动触发抠图）
  - 豆包登录状态条：复用 `fetchDoubaoStatus()`/`openDoubaoWindow()`（temu.js:440），未登录时引导登录一次
- **判据**：POLL_MS 常量钉 5 分钟（已可配置）；四态计数；缩略 blob；手动触发调用 startTask；未登录阻止真执行；**侧栏入口**（App.vue 含「自动抠图」文案且路由指向 /pod/cutout；[UI-observable] 侧栏可见入口、点击导航到页面）。

### TASK-003 回归固化：验证脚本
- **类型**：test，45–60m。`scripts/verify-cutout-task.mjs` + `verify-all.mjs` 登记。
- **断言**：桩替换 `generators['doubao-web']` 的演练零调用/真执行恰 1 次；起临时 api-server 子进程断言 `/api/cutout/state`（空目录空列表/非空清单/缩略 200/404/`../` 穿越 404）；缺 Key 可操作报错（动态 import + 临时 AI_CONFIG_PATH）；模板正向/负向；skipExisting。

### TASK-004（可选二期）订单生产图源 CLI
- **类型**：feature，45–60m。`scripts/` 下的 cutout-from-orders.mjs（二期）：`taojin-pull.mjs` 的 `pullOrders({maxOrders})` 拉订单生产图 → `genCutoutPrompts` → 接抠图任务（`options.provider='doubao-web'`，不再 import MODELS/不需 Ark 密钥）。形成订单抠图闭环（对标竞品 orderCutout）。不改 taojin-pull 与 verify 文件。

## 5. 集成点与目录约定

| 目录/路由 | 用途 |
|---|---|
| `data/cutout/in` | 收件目录：把商品原图丢这里（页面 5 分钟轮询扫描） |
| `data/cutout/out` | 产物：`<主干>.png`（透明底商品图）+ `<主干>.prompt.txt` |
| `data/cutout/prompts` | 提示词留档 |
| `/pod/cutout` | 前台监控页（侧栏「AI设计」分组有「自动抠图」菜单入口） |
| `/api/cutout/state` | 轮询状态 API（含 `?thumb=` 缩略图） |
| 豆包窗口（9225 端口独立 profile） | doubao-web 通道，人工登录一次 |

**发货工作流**：项目当前没有发货工作流（侧栏「订单处理」是禁用占位），一期不绑定；用户发货前把图丢进收件目录即可。

## 6. 成本与速度

- **成本**：豆包网页版**免费**；Codex 反推走本机已配好的模型通道（**不新增密钥/账号/计费**，消耗该通道既有额度）。Ark/SenseNova 为按张付费备选，默认不启用。
- 速度：askCodex 反推单张数秒–数十秒（本地 CLI）；豆包网页版生成单张数十秒（网页 UI 自动化）。
- 频率适配：早晚两次发货前丢一批图进收件目录，5 分钟内页面自动发现并处理。

## 7. 验收标准（摘要，全量见 plan.json acceptance_criteria，共 19 条）

1. 抠图任务注册：`/api/tasks` 含 `cutout`（ready）
2. dryRun 演练零调用（桩计数 generateOne=0）
3. 真执行经 doubao-web 通道（provider 钉值）
4. 输出 PNG：alpha 通道 + 全透明像素统计（白底回退时校验纯白像素）
5. 批量 + skipExisting + 失败计数
6. 缺前置（未登录豆包）可操作提示，不静默
7. UI×4+：监控页四态列表 / 间隔选择器（1/5/10/30+自定义，localStorage 记忆，默认 5 分钟）/ 「立即检查」手动触发 / 缩略预览 / 手动触发抠图
11. 侧栏入口：`src/App.vue` 侧边栏「AI设计」分组含「自动抠图」菜单项，点击导航到 `/pod/cutout`（照抄既有 pod 菜单项形状）
8. `/api/cutout/state`：空目录 200 空列表、清单字段、缩略 200/404、路径穿越 404
9. 既有回归不破：`npm test` 全绿
10. 密钥卫生：不新增付费密钥依赖；模板正向/负向断言

## 8. 风险与已知关注点

| # | 关注点 | 影响 | 处置 |
|---|---|---|---|
| R1 | 免费网页通道能否出透明底未实测 | 路线根基 | TASK-001 免费 POC 硬前置，二值化结论 |
| R2 | 豆包网页版 CDP 自动化对 UI 变更敏感 | 免费通道稳定性 | POC 先验证；失败可回退 Ark（付费）或人工 |
| R3 | 豆包需人工登录一次 | 首次使用门槛 | 页面登录状态条引导 |
| R4 | askCodex 依赖本地 Codex CLI 订阅可用性 | 反推通道 | POC 一并实测 |
| R5 | 子代理环境 bash 被路由 WSL 失败（主会话正常） | 验证脚本在子代理内不可跑 | 判据写 node 直跑形式，主会话执行 |
| R6 | C5（上一轮复检器发现、细节未落盘） | 执行前未知 | 修订后复检 PASS（0.85）已覆盖修订增量；执行 TASK-002 时顺带人工复核 |
| R7 | 复检为静态核对（checker bash 不可用），判据未实跑 | 置信度残余 | 执行阶段用真实验证脚本兜底 |

## 9. 下一步

- 执行顺序：TASK-001（免费 POC，你只需登录豆包一次 + 给 1 张样图）→ TASK-002+TASK-005（W2 纵向切片）→ TASK-003（验证）；TASK-004 按需。
- 你确认后 `/maestro-next` 路由 execute，消费本 plan（current-plan = 修订版 plan.json）。
- 本轮修订置信度 0.85（复检 PASS，静态核对）；最弱维度「免费通道透明底未实测」由 TASK-001 闭环。
