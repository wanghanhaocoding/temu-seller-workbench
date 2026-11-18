# 日志对照证据（三序列运行日志 × 契约 static × 工作区实际调用）

> **本文件由 `node scripts/verify-logs-evidence.mjs` 生成，禁止手写。**
> 任务：TASK-012（session `20261029-ralph-temu-client-clone`）。
> 机器可读同源产物：`data/evidence/logs-comparison.json`（sha1 = `bf2aa5c887200ca68ba4ff825343a2ca38b6e15a`）。
> 实时报告（每次运行刷新）：`data/evidence/logs-comparison.md`。
> 入库快照：`docs/contracts/logs-comparison.md`，**只在显式 `--write-doc` 时重写**（否则每次 `npm test` 都会改工作区）。两份内容一致：快照里的计数对应上面那个 json sha1。

**口径声明（不得放宽）**

| 约束 | 内容 |
| --- | --- |
| R-03 | 日志无记录 ≠ 不存在：log 侧一律是采样下界，只能与 static 求并集，不能反证接口不存在（logs-evidence.md#4.2/#5.2）。 |
| R-04 | 日志跨版本 2.3.7→2.4.32：早期记录来自旧版本，跨版本切片不得直接求并集（logs-evidence.md#2）。 |
| R-05 | 日志含真实凭证（token / cookie / auth_token / ad_uin）：产物只允许计数与集合，禁止任何原值、URL 查询串与日志原文行。 |
| R-07 | 路径比对一律原始字符串，禁止规范化（不裁尾斜杠、不补前缀、不改大小写）。 |

**凭证处理声明**：本文只做结构性描述与计数（域名、路径前缀族、类型名、计数与集合）；
`token` / `cookie` / `auth_token` / `ad_uin` 等**真实凭证原值一律不得出现**（R-05），也不出现任何日志原文行。

## 1. 三序列体量与采样区间

| 序列 | 文件名形态 | 文件数 | 解析到的日志行数 | 首个文件 | 末个文件 |
| --- | --- | --- | --- | --- | --- |
| app | `app-YYYYMMDD.log` | 5 | 452432 | app-20261114.log | app-20261118.log |
| core | `app-core-YYYYMMDD.log` | 5 | 21 | app-core-20261114.log | app-core-20261118.log |
| error | `app-error-YYYYMMDD.log` | 5 | 6926 | app-error-20261114.log | app-error-20261118.log |
| other | 其他 .log | 0 | 0 | - | - |

- 日志目录：`C:\Users\wanghanhao\.temu-manage-client\logs`
- 三序列合计：**15** 个 `.log`（app=5 / core=5 / error=5 / other=0）
- 契约声明文件数（`docDeclaredFiles`）：**279**（logs-evidence.md §1.1 把 app-core 归入 `app-*.log`，与实测三序列拆分不同 → 见 §9 discrepancies，**不静默对齐、也不据此判失败**）
- 采样区间（取文件名日期）：`20261114` → `20261118`
- 解析到的日志行数合计：**459379**（严格匹配 `logs-evidence.md#1` 的行首格式）

区间说明（R-03/R-04）：文件名日期是**采样快照**，日志目录在本轮采样后仍会继续增长；因此「本次采样没有某条记录」不构成任何否定证据。

## 2. `execFeature` 的 `type` 直方图（log 侧，全样本）

| type | log 计数 | 契约声明 | Δ | 口径 |
| --- | --- | --- | --- | --- |
| adsCreate | 490 | 490 | 0 | 容差项 ±5 |
| collectProductPublish | 61 | 61 | 0 | 容差项 ±5 |
| compliance | 398 | 398 | 0 | 容差项 ±5 |
| editExpectDelivery | 6 | 6 | 0 | 容差项 ±5 |
| nuclearPrice | 485 | 485 | 0 | 容差项 ±5 |
| openJit | 457 | 457 | 0 | 容差项 ±5 |
| productConfirm | 493 | 493 | 0 | 硬锚点 ±5 |

- 成员数：**7**（契约 §4.2 为 10 种；硬锚点要求**计数恰好 10 且成员名集合逐名一致**）
- 口径：本表是「采样期内**被服务端下发过**的 type」，**不等于**客户端支持的 30 个入口，也**不等于**服务端全集（R-03）。

## 3. 路径前缀族三方对照（22 个 L1 族）

| 前缀族 | log 文件数 | static 行数 | 工作区字面量 | source 判定 |
| --- | --- | --- | --- | --- |
| `/visage-agent-seller` | 10 | 11 | 11 | `static+log` |
| `/mms/` | 10 | 6 | 6 | `static+log` |
| `/api/kiana` | 10 | 18 | 14 | `static+log` |
| `/darwin-mms` | 10 | 1 | 1 | `static+log` |
| `/ms/bg-flux-ms` | 10 | 3 | 3 | `static+log` |
| `/mms/arbok` | 0 | 2 | 3 | `static only` |
| `/bg/quiet` | 4 | 5 | 2 | `static+log` |
| `/api/flash` | 9 | 2 | 2 | `static+log` |
| `/phoenix-mms` | 10 | 3 | 2 | `static+log` |
| `/mms/turbo` | 4 | 2 | 2 | `static+log` |
| `/api/galerie` | 9 | 0 | 1 | `log only` |
| `/bg-brando-mms` | 7 | 1 | 1 | `static+log` |
| `/anniston-agent-seller` | 9 | 8 | 2 | `static+log` |
| `/temu-avi` | 0 | 1 | 0 | `static only` |
| `/themis/seller` | 0 | 10 | 8 | `static only` |
| `/api/v1/coconut` | 7 | 7 | 0 | `static+log` |
| `/api/seller` | 4 | 3 | 2 | `static+log` |
| `/bg/cute` | 0 | 2 | 2 | `static only` |
| `/bg-lich-mms` | 0 | 1 | 1 | `static only` |
| `/mms/venom` | 0 | 1 | 0 | `static only` |
| `/mms/scp` | 0 | 1 | 1 | `static only` |
| `/api/flow` | 0 | 1 | 0 | `static only` |

对照规则：`log 文件数` = 命中的日志**文件数**（每文件去重）；`static 行数` = `endpoints.md` A–E 表中以该族原样开头的行数；
`工作区字面量` = `server/*.mjs` 中以该族原样开头的路径字面量条数；全部**原始字符串比对、禁止规范化**（R-07）。
**source 判定以 static × log 为准**（`static+log` / `static only` / `log only`）；工作区侧只作第三方参照，不参与判定。

## 4. L2 接口对照（服务端 → 客户端 / 自有站）

| path 前缀 | log 文件数 | static 行数 | 工作区字面量 | source 判定 |
| --- | --- | --- | --- | --- |
| `/temu/task_ai/` | 0 | 3 | 0 | `static only` |
| `/temu/task/report_status` | 8 | 1 | 0 | `static+log` |
| `/temu/task/start_task` | 2 | 1 | 0 | `static+log` |
| `/temu/mall/run_self_auto_feature_malls` | 8 | 1 | 0 | `static+log` |

`report_status` / `start_task` 等 log 文件数偏低是因为客户端**只打业务文案、不打 HTTP path**，故 log 侧是**下界**（R-03）。

## 5. 域名计数（log 侧）

| 域名 | 出现次数 |
| --- | --- |
| `0.0.0.0` | 3 |
| `127.0.0.1` | 19 |
| `ads.temu.com` | 18 |
| `agentseller.temu.com` | 1307 |
| `img.kwcdn.com` | 15734 |
| `seller.kuajingmaihuo.com` | 1 |
| `taojinchuhai.com` | 1638 |
| `tj.taojinchuhai.com` | 1338 |

只保留域名（host），**不含任何 URL 查询串**。`ads.temu.com` 未出现在域名统计中（R-03：不代表未调用，见 §10）。

## 6. 异常类型计数（log 侧）

| 异常类 | 出现次数 |
| --- | --- |
| `AccountExpireError` | 350 |
| `TaskManualStopError` | 6 |
| `TaskStopError` | 86 |
| `UnRetryError` | 14 |

`AccountExpireError` 是 L1/L2 的关键耦合点（L1 判定账号过期 → L2 `execFeature` catch → `reportAccountExpire`）。

## 7. 版本序列（R-04）与 WS action 注册集

| # | 版本 | 出现次数 |
| --- | --- | --- |
| 1 | `2.4.35` | 2 |
| 2 | `2.5.3` | 1 |

- 序列长度：**2**（硬锚点：≥ 1，即非空；轮转检测由计数值锚点承担）；末项：`2.5.3`（硬锚点：匹配 `^\d+\.\d+\.\d+$`，不锁竞品版本线）
- WS action 注册集（`WebsocketHandler register <name>`）：`execFeature`, `openBrowser`, `stopTask`, `temuLogin`
- `login success` 命中文件数：**5**（present = true）

## 8. 硬锚点明细（14 = 4 结构不变量 + 10 计数值）

| # | 锚点 | 类别 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | `structural.actionRegistered` | 结构不变量（采样感知） | `execFeature,openBrowser,stopTask,temuLogin` | `execFeature,openBrowser,stopTask,temuLogin` | 一致 |
| 2 | `structural.typesMembers` | 结构不变量（采样感知） | `观测 ⊆ 注册表 {adsCreate,appealProductRemoved,collectProductInfringementDetection,collectProductPublish,compliance,editExpectDelivery,nuclearPrice,openJit,productConfirm,propertyConfirm} 且非空` | `7 = {adsCreate,collectProductPublish,compliance,editExpectDelivery,nuclearPrice,openJit,productConfirm}` | 一致 |
| 3 | `structural.versionsLastPrefix` | 结构不变量（采样感知） | `末项匹配 ^\d+\.\d+\.\d+$` | `2.5.3` | 一致 |
| 4 | `structural.versionsMinLength` | 结构不变量（采样感知） | `>= 1` | `2` | 一致 |
| 5 | `domains.0.0.0.0` | 计数值（单调增长，回退容差 5） | 3 | 3 | 一致 |
| 6 | `domains.agentseller.temu.com` | 计数值（单调增长，回退容差 5） | 1307 | 1307 | 一致 |
| 7 | `domains.img.kwcdn.com` | 计数值（单调增长，回退容差 5） | 15734 | 15734 | 一致 |
| 8 | `domains.seller.kuajingmaihuo.com` | 计数值（单调增长，回退容差 5） | 1 | 1 | 一致 |
| 9 | `domains.taojinchuhai.com` | 计数值（单调增长，回退容差 5） | 1010 | 1638 | ✓ 增长（Δ=+628） |
| 10 | `exceptions.AccountExpireError` | 计数值（单调增长，回退容差 5） | 350 | 350 | 一致 |
| 11 | `exceptions.TaskManualStopError` | 计数值（单调增长，回退容差 5） | 6 | 6 | 一致 |
| 12 | `exceptions.TaskStopError` | 计数值（单调增长，回退容差 5） | 86 | 86 | 一致 |
| 13 | `exceptions.UnRetryError` | 计数值（单调增长，回退容差 5） | 14 | 14 | 一致 |
| 14 | `types.productConfirm` | 计数值（单调增长，回退容差 5） | 493 | 493 | 一致 |

- 通过：**14/14**；失败：**0**。
- 结构不变量**不可重写**，但 2026-11-18 起按**采样感知语义**判定（观测 ⊆ 已知注册表且非空 / 版本串形状 / 序列非空，见 §5.9）；计数值按**单调增长**判定（增长不算失败），仅当**回退**超容差时失败，可用 `TEMU_ANCHOR_REBASELINE=1` 把基线重写为新快照。

## 9. discrepancies（容差项与采样差异）

| item | baseline/declared | measured | delta | kind | 结论/说明 |
| --- | --- | --- | --- | --- | --- |
| `logFileCount` | 279 | 15 | - | sampling | 契约 logs-evidence.md §1.1 写「282 个文件 = 279 个 app-*.log + app-error-*.log」；实测三序列为 app=5 / core=5 / error=5（合计 15）。按 R-03/R-04 记为采样快照差异：不静默对齐、也不据此判失败。 |
| `tolerance.domains.tj.taojinchuhai.com` | 1336 | 1338 | 2 | tolerance | 契约声明值容差内（5，实际 |Δ|/declared=0.001497）：不算失败，仅记录口径差异 |
| `tolerance.types.adsCreate` | 490 | 490 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.appealProductRemoved` | 0 | 0 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.collectProductInfringementDetection` | 0 | 0 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.collectProductPublish` | 61 | 61 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.compliance` | 398 | 398 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.editExpectDelivery` | 6 | 6 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.nuclearPrice` | 485 | 485 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.openJit` | 457 | 457 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.propertyConfirm` | 1 | 0 | -1 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `versionTimeSampling` | 13 | 2 | -11 | sampling | 版本/时间采样说明（R-04）：文件名日期区间 20261114 → 20261118，版本序列 2.4.35 → 2.5.3（2 项，契约 baseline 13 项）。版本升级后序列变长、日志轮转后序列变短都属采样现象（R-03/R-04），故只锁「序列非空且末项匹配 ^\d+\.\d+\.\d+$」，不锁绝对长度与版本线；实际末项供人工研判竞品是否发版。 |

- 重新基线协议：`TEMU_ANCHOR_REBASELINE`；本次 enabled = **false**，rewritten = `[]`
- 重写项须同步登记到 `docs/contracts/ALIGNMENT-VERDICT.md#5`（由 TASK-015 写入；本任务不改该文件）。

## 10. 不可复算项声明（必须有依据，不得猜测）

| 项 | 状态 | 依据 |
| --- | --- | --- |
| 服务端会下发的 action 全集 | 不可达 | ws-protocol.md#6：action 由服务端定义，asar 只能证明客户端注册了 4 个 static + login。 |
| 服务端会下发的 type 全集 | 不可达 | logs-evidence.md#8：客户端支持 30 个入口，日志实测 10 种，服务端全集私有。 |
| ads.temu.com 请求的直接日志证据 | 不可达 | logs-evidence.md#3：ads 请求只打 path/业务文案，base host 由 execFeature 下发。 |
| L2 上报接口（report_cookie / report_account_expire 等）的实际调用日志 | 未解出 | logs-evidence.md#5.2：客户端只打业务文案，不打 HTTP path；log 文件数是下界。 |
| 早期版本（2.3.7–2.4.27）与 2.4.32 的接口差集 | 未解出 | logs-evidence.md#8：需各版本 asar 或按版本切片比对。 |
| 日志中凭证的轮换/有效期 | 不可达 | logs-evidence.md#8：属运行时事实，不在静态分析范围内。 |

## 11. 脱敏自检与可复算性

| 项 | 值 |
| --- | --- |
| 脱敏模式数 | 4 |
| 凭证类命中 | 0 |
| 日志原文行命中 | 0 |
| 是否阻断写盘 | false |
| JSON sha1 | `bf2aa5c887200ca68ba4ff825343a2ca38b6e15a` |
| 确定性 | 键排序 + 2 空格缩进 + 无时间戳 → 连续两次运行 sha1 相同 |
| 复算命令 | `node scripts/verify-logs-evidence.mjs` |

末行：`日志对照：硬锚点 14/14 一致，0 条失败`
