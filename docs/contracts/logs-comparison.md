# 日志对照证据（三序列运行日志 × 契约 static × 工作区实际调用）

> **本文件由 `node scripts/verify-logs-evidence.mjs` 生成，禁止手写。**
> 任务：TASK-012（session `20261029-ralph-temu-client-clone`）。
> 机器可读同源产物：`data/evidence/logs-comparison.json`（sha1 = `c6f2309ad66ed3525d723091a9af8bc97cb7b1bf`）。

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
| app | `app-YYYYMMDD.log` | 100 | 9224545 | app-20260729.log | app-20261109.log |
| core | `app-core-YYYYMMDD.log` | 100 | 314 | app-core-20260729.log | app-core-20261109.log |
| error | `app-error-YYYYMMDD.log` | 100 | 81474 | app-error-20260729.log | app-error-20261109.log |
| other | 其他 .log | 0 | 0 | - | - |

- 日志目录：`C:\Users\wanghanhao\.temu-manage-client\logs`
- 三序列合计：**300** 个 `.log`（app=100 / core=100 / error=100 / other=0）
- 契约声明文件数（`docDeclaredFiles`）：**279**（logs-evidence.md §1.1 把 app-core 归入 `app-*.log`，与实测三序列拆分不同 → 见 §9 discrepancies，**不静默对齐、也不据此判失败**）
- 采样区间（取文件名日期）：`20260729` → `20261109`
- 解析到的日志行数合计：**9306333**（严格匹配 `logs-evidence.md#1` 的行首格式）

区间说明（R-03/R-04）：文件名日期是**采样快照**，日志目录在本轮采样后仍会继续增长；因此「本次采样没有某条记录」不构成任何否定证据。

## 2. `execFeature` 的 `type` 直方图（log 侧，全样本）

| type | log 计数 | 契约声明 | Δ | 口径 |
| --- | --- | --- | --- | --- |
| adsCreate | 2876 | 2773 | 103 | 容差项 ±5 |
| appealProductRemoved | 76 | 76 | 0 | 容差项 ±5 |
| collectProductInfringementDetection | 145 | 145 | 0 | 容差项 ±5 |
| collectProductPublish | 889 | 852 | 37 | 容差项 ±5 |
| compliance | 2052 | 1926 | 126 | 容差项 ±5 |
| editExpectDelivery | 42 | 41 | 1 | 容差项 ±5 |
| nuclearPrice | 2743 | 2594 | 149 | 容差项 ±5 |
| openJit | 2937 | 2806 | 131 | 容差项 ±5 |
| productConfirm | 2901 | 2831 | 70 | 硬锚点 ±5 |
| propertyConfirm | 1 | 1 | 0 | 容差项 ±5 |

- 成员数：**10**（契约 §4.2 为 10 种；硬锚点要求**计数恰好 10 且成员名集合逐名一致**）
- 口径：本表是「采样期内**被服务端下发过**的 type」，**不等于**客户端支持的 30 个入口，也**不等于**服务端全集（R-03）。

## 3. 路径前缀族三方对照（22 个 L1 族）

| 前缀族 | log 文件数 | static 行数 | 工作区字面量 | source 判定 |
| --- | --- | --- | --- | --- |
| `/visage-agent-seller` | 172 | 11 | 11 | `static+log` |
| `/mms/` | 139 | 6 | 6 | `static+log` |
| `/api/kiana` | 116 | 18 | 14 | `static+log` |
| `/darwin-mms` | 92 | 1 | 1 | `static+log` |
| `/ms/bg-flux-ms` | 90 | 3 | 3 | `static+log` |
| `/mms/arbok` | 70 | 2 | 3 | `static+log` |
| `/bg/quiet` | 61 | 5 | 2 | `static+log` |
| `/api/flash` | 39 | 2 | 2 | `static+log` |
| `/phoenix-mms` | 16 | 3 | 2 | `static+log` |
| `/mms/turbo` | 13 | 2 | 2 | `static+log` |
| `/api/galerie` | 18 | 0 | 1 | `log only` |
| `/bg-brando-mms` | 12 | 1 | 1 | `static+log` |
| `/anniston-agent-seller` | 9 | 8 | 2 | `static+log` |
| `/temu-avi` | 1 | 1 | 0 | `static+log` |
| `/themis/seller` | 0 | 10 | 8 | `static only` |
| `/api/v1/coconut` | 2 | 7 | 0 | `static+log` |
| `/api/seller` | 3 | 3 | 2 | `static+log` |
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
| `/temu/task_ai/` | 20 | 3 | 0 | `static+log` |
| `/temu/task/report_status` | 14 | 1 | 0 | `static+log` |
| `/temu/task/start_task` | 2 | 1 | 0 | `static+log` |
| `/temu/mall/run_self_auto_feature_malls` | 108 | 1 | 0 | `static+log` |

`report_status` / `start_task` 等 log 文件数偏低是因为客户端**只打业务文案、不打 HTTP path**，故 log 侧是**下界**（R-03）。

## 5. 域名计数（log 侧）

| 域名 | 出现次数 |
| --- | --- |
| `0.0.0.0` | 35 |
| `127.0.0.1` | 6 |
| `ads.temu.com` | 2 |
| `agentseller.temu.com` | 2020 |
| `img.kwcdn.com` | 301144 |
| `seller.kuajingmaihuo.com` | 74 |
| `taojinchuhai.com` | 1010 |
| `tj.taojinchuhai.com` | 20752 |

只保留域名（host），**不含任何 URL 查询串**。`ads.temu.com` 未出现在域名统计中（R-03：不代表未调用，见 §10）。

## 6. 异常类型计数（log 侧）

| 异常类 | 出现次数 |
| --- | --- |
| `AccountExpireError` | 2056 |
| `TaskManualStopError` | 134 |
| `TaskStopError` | 4112 |
| `UnRetryError` | 17592 |

`AccountExpireError` 是 L1/L2 的关键耦合点（L1 判定账号过期 → L2 `execFeature` catch → `reportAccountExpire`）。

## 7. 版本序列（R-04）与 WS action 注册集

| # | 版本 | 出现次数 |
| --- | --- | --- |
| 1 | `2.3.7` | 1 |
| 2 | `2.3.30` | 1 |
| 3 | `2.3.33` | 2 |
| 4 | `2.4.1` | 2 |
| 5 | `2.4.4` | 1 |
| 6 | `2.4.9` | 3 |
| 7 | `2.4.10` | 6 |
| 8 | `2.4.15` | 2 |
| 9 | `2.4.21` | 1 |
| 10 | `2.4.22` | 1 |
| 11 | `2.4.26` | 3 |
| 12 | `2.4.27` | 6 |
| 13 | `2.4.32` | 5 |
| 14 | `2.4.34` | 1 |

- 序列长度：**14**（硬锚点：≥ 13）；末项：`2.4.34`（硬锚点：属 `2.4.x`）
- WS action 注册集（`WebsocketHandler register <name>`）：`execFeature`, `openBrowser`, `stopTask`, `temuLogin`
- `login success` 命中文件数：**94**（present = true）

## 8. 硬锚点明细（14 = 4 结构不变量 + 10 计数值）

| # | 锚点 | 类别 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1 | `structural.actionRegistered` | 结构不变量（严格相等） | `execFeature,openBrowser,stopTask,temuLogin` | `execFeature,openBrowser,stopTask,temuLogin` | 一致 |
| 2 | `structural.typesMembers` | 结构不变量（严格相等） | `10 = {adsCreate,appealProductRemoved,collectProductInfringementDetection,collectProductPublish,compliance,editExpectDelivery,nuclearPrice,openJit,productConfirm,propertyConfirm}` | `10 = {adsCreate,appealProductRemoved,collectProductInfringementDetection,collectProductPublish,compliance,editExpectDelivery,nuclearPrice,openJit,productConfirm,propertyConfirm}` | 一致 |
| 3 | `structural.versionsLastPrefix` | 结构不变量（严格相等） | `2.4.` | `2.4.34` | 一致 |
| 4 | `structural.versionsMinLength` | 结构不变量（严格相等） | `>= 13` | `14` | 一致 |
| 5 | `domains.0.0.0.0` | 计数值（±5） | 33 | 35 | 一致 |
| 6 | `domains.agentseller.temu.com` | 计数值（±5） | 873 | 2020 | ✗ 超差（Δ=1147） |
| 7 | `domains.img.kwcdn.com` | 计数值（±5） | 291719 | 301144 | ✗ 超差（Δ=9425） |
| 8 | `domains.seller.kuajingmaihuo.com` | 计数值（±5） | 70 | 74 | 一致 |
| 9 | `domains.taojinchuhai.com` | 计数值（±5） | 986 | 1010 | ✗ 超差（Δ=24） |
| 10 | `exceptions.AccountExpireError` | 计数值（±5） | 2018 | 2056 | ✗ 超差（Δ=38） |
| 11 | `exceptions.TaskManualStopError` | 计数值（±5） | 132 | 134 | 一致 |
| 12 | `exceptions.TaskStopError` | 计数值（±5） | 4054 | 4112 | ✗ 超差（Δ=58） |
| 13 | `exceptions.UnRetryError` | 计数值（±5） | 17474 | 17592 | ✗ 超差（Δ=118） |
| 14 | `types.productConfirm` | 计数值（±5） | 2831 | 2901 | ✗ 超差（Δ=70） |

- 通过：**7/14**；失败：**13**。
- 结构不变量**不可重写**；计数值超差时默认 exit 1，仅 `TEMU_ANCHOR_REBASELINE=1` 才允许重写基线。

## 9. discrepancies（容差项与采样差异）

| item | baseline/declared | measured | delta | kind | 结论/说明 |
| --- | --- | --- | --- | --- | --- |
| `domains.agentseller.temu.com` | 873 | 2020 | 1147 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `domains.img.kwcdn.com` | 291719 | 301144 | 9425 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `domains.taojinchuhai.com` | 986 | 1010 | 24 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `exceptions.AccountExpireError` | 2018 | 2056 | 38 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `exceptions.TaskStopError` | 4054 | 4112 | 58 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `exceptions.UnRetryError` | 17474 | 17592 | 118 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `logFileCount` | 279 | 300 | - | sampling | 契约 logs-evidence.md §1.1 写「282 个文件 = 279 个 app-*.log + app-error-*.log」；实测三序列为 app=100 / core=100 / error=100（合计 300）。按 R-03/R-04 记为采样快照差异：不静默对齐、也不据此判失败。 |
| `tolerance.domains.tj.taojinchuhai.com` | 19717 | 20752 | 1035 | tolerance | 契约声明值超差（|Δ|/declared <= 0.01，实际 |Δ|/declared=0.052493）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.adsCreate` | 2773 | 2876 | 103 | tolerance | 契约声明值超差（5）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.appealProductRemoved` | 76 | 76 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.collectProductInfringementDetection` | 145 | 145 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.collectProductPublish` | 852 | 889 | 37 | tolerance | 契约声明值超差（5）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.compliance` | 1926 | 2052 | 126 | tolerance | 契约声明值超差（5）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.editExpectDelivery` | 41 | 42 | 1 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `tolerance.types.nuclearPrice` | 2594 | 2743 | 149 | tolerance | 契约声明值超差（5）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.openJit` | 2806 | 2937 | 131 | tolerance | 契约声明值超差（5）：按「不得为让数字好看而放宽硬锚点」判失败 |
| `tolerance.types.propertyConfirm` | 1 | 1 | 0 | tolerance | 契约声明值容差内（5）：不算失败，仅记录口径差异 |
| `types.productConfirm` | 2831 | 2901 | 70 | anchor | 计数值硬锚点超差 ±5：默认 exit 1；仅 TEMU_ANCHOR_REBASELINE=1 可重写基线（enabled=false） |
| `versionTimeSampling` | 13 | 14 | 1 | sampling | 版本/时间采样说明（R-04）：文件名日期区间 20260729 → 20261109，版本序列 2.3.7 → 2.4.34（14 项，契约 baseline 13 项）。版本升级后序列更长属预期，故只锁「末项属 2.4.x 且长度 ≥ 13」，不锁绝对值（R-03/R-04）。 |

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
| JSON sha1 | `c6f2309ad66ed3525d723091a9af8bc97cb7b1bf` |
| 确定性 | 键排序 + 2 空格缩进 + 无时间戳 → 连续两次运行 sha1 相同 |
| 复算命令 | `node scripts/verify-logs-evidence.mjs` |

末行：`日志对照：硬锚点 7/14 一致，13 条失败`
