# 运行日志实证（source:log）与 log / static 并集对照

> run-8b8e1179cd70 / step 1-analyze。
> 日志目录：`C:/Users/wanghanhao/.temu-manage-client/logs`（**282** 个文件 = 279 个 `app-*.log` 运行日志 + `app-error-*.log`）。
> 采样区间：`app-20260729.log` → `app-error-20261030.log`（约 2026-07-29 至 2026-10-30）。
> 本文件是「端点口径 = log ∪ static」中 **log 侧** 的实证记录与并集对照表。

---

## 1. 日志行格式

```
YYYY-MM-DD HH:mm:ss,mmm LEVEL pid [tag] message
```

样例：
```
2026-07-29 23:15:48,095 INFO 36464 [lifecycle] ready
2026-08-03 20:18:09,868 INFO 13612 WebsocketHandler start execFeature {...}
```

| 字段 | 说明 |
|---|---|
| 时间戳 | 本地时区（`Asia/Shanghai`，见 ads 侧 `mall_ad_timezone=Asia%2FShanghai`） |
| LEVEL | 实测仅 `INFO` / `ERROR` / `WARN` 三档 |
| pid | Electron 主进程 pid（同一文件内稳定，跨文件变化 → 每次启动一个新 pid） |
| tag | logger 命名空间，如 `[lifecycle]`、`[autoUpdater]`、`WebsocketHandler`、`TemRequest` 等 |
| message | 自由文本；JSON 载荷以 `{...}` 内联（**注意：含真实凭证**） |

### 1.1 体量（实测）

| 项 | 值 | 来源 |
|---|---|---|
| `INFO` 行 | 9,048,050 | `grep -hoE '^\S+ \S+ (INFO\|WARN\|ERROR\|DEBUG)' *.log \| awk '{print $3}' \| sort \| uniq -c` |
| `ERROR` 行 | 156,506 | 同上 |
| `WARN` 行 | 198 | 同上 |

---

## 2. 版本事实（**重要修正**）

我之前按「asar 2.4.32 vs 日志 2.3.7」记录为矛盾；实测日志跨越 **一次完整的自动更新序列**，且**终值恰好等于 asar 版本**：

```
2.3.7 → 2.3.30 → 2.3.33 → 2.4.1 → 2.4.4 → 2.4.9 → 2.4.10 → 2.4.15
      → 2.4.21 → 2.4.22 → 2.4.26 → 2.4.27 → 2.4.32
```

| 事实 | 证据 |
|---|---|
| 版本由 `[autoUpdater] current version: <v>` 打印，随自动更新单调递增 | `grep -h 'current version' *.log \| sort -u -V` |
| 最早 `2.3.7`（2026-07-29 23:15:48）、随后 `2.3.30`（同日 23:19:02）、`2.3.33`、… | `logs:app-20260729.log` |
| **最新版本 `2.4.32` 与 `app.asar/package.json` 完全一致** | `grep -h 'current version' *.log \| sort -u -V` 末项；`work/asar/package.json` |

**结论（修正后）**：日志与 asar **同版本可达**，因此「static 集合」与「log 集合」在**采样末期是同版本的**，并集口径成立性比初判更强。
**残留风险（已降级）**：早期日志记录（2.3.7–2.4.27）来自旧版本，若某条 log 证据只在 2.3.x 出现、
而 static 里已不存在，则属于**同一端点的版本演进**，不能直接求并集 —— 需按版本切片核对。
（原风险 `R-04` 已据此下调，见 `outputs/risk-matrix.json`。）

---

## 3. 可见域名（source:log，含出现文件数）

| 域名 | 出现文件数 | 归类 |
|---|---|---|
| `https://img.kwcdn.com` | 291,719 次（图片 CDN，非接口） | L1 资源 |
| `http://tj.taojinchuhai.com` | 10,789 次 | 自有：更新/静态资源 |
| `https://tj.taojinchuhai.com` | 8,928 次 | 自有：更新/静态资源 |
| `https://taojinchuhai.com` | 986 次 | **自有：L2 主站（WS + REST）** |
| `https://agentseller.temu.com` | 873 次 | **L1 Temu 卖家站** |
| `https://seller.kuajingmaihuo.com` | 70 次 | **L1 Temu 中国站** |
| `http://0.0.0.0` | 33 次 | 本地监听 |

复现：`grep -hoE 'https?://[a-z0-9.-]+' *.log | sort | uniq -c | sort -rn | head`

> 注意：`https://ads.temu.com` **未在日志域名统计中出现**（因为 ads 请求是 POST 到该 host 的 path，
> 而 host 是运行时拼装的 base，日志只打了 path/业务文案）。这与 `stuck-items.md` S-1 的结论一致：
> ads 链路的凭证与 base 都由 `execFeature` 下发，客户端本地方并无痕。

---

## 4. L2 实证：`execFeature` 与 action 注册

### 4.1 连接与握手（source:log）

```
2026-07-29 23:19:23,543 INFO 21296 websocket url wss://taojinchuhai.com/ws/client.ws?token=<redacted>
2026-07-29 23:19:23,670 INFO 21296 WebsocketHandler register execFeature
2026-07-29 23:19:23,670 INFO 21296 WebsocketHandler register openBrowser
2026-07-29 23:19:23,670 INFO 21296 WebsocketHandler register stopTask
2026-07-29 23:19:23,670 INFO 21296 WebsocketHandler register temuLogin
2026-07-29 23:19:23,670 INFO 21296 login success { code: 0 }
```
（`logs:app-20260729.log`；`clientInstanceId` 从 2026-08-01 起出现在 URL 中）

**与静态实现完全一致**：`index.js#L181` 注册 `handle.js` 的 4 个 static 方法 + 单独注册 `login`（`index.js#L166`）。
→ **static+log 双向印证**，详见 `docs/contracts/ws-protocol.md` §3。

### 4.2 `execFeature` 的 `type` 直方图（source:log，全样本）

```bash
cd ~/.temu-manage-client/logs && grep -ho '"type":"[a-zA-Z]*"' *.log | sort | uniq -c | sort -rn
```

| type | 次数 | 在 27 个 task service 中 | 备注 |
|---|---|---|---|
| productConfirm | 2831 | ✅ | |
| openJit | 2800 | ✅ | 本 Run 6 个重点模块之一 |
| adsCreate | 2767 | ✅ | **卡死 S-1** |
| nuclearPrice | 2588 | ✅ | 本 Run 6 个重点模块之一 |
| compliance | 1920 | ✅ | |
| collectProductPublish | 852 | ✅ | **卡死 S-2** |
| collectProductInfringementDetection | 145 | ✅ | |
| appealProductRemoved | 76 | ✅ | |
| editExpectDelivery | 41 | ✅ | |
| propertyConfirm | 1 | ✅ | |
| **合计 10 种** | | **客户端支持 30 个入口** | 差集见 §5 |

**必须写清的口径**：本表是「采样期内**被服务端下发过**的 type」，**不等于**客户端支持的 30 个入口
（`service/task.js`），也**不等于**服务端可能下发的全集。「未出现」≠「不存在」。

---

## 5. 并集对照表（本 Run 强制口径）

### 5.1 L1 client→Temu 路径前缀族

| 前缀族 | static（asar） | log（文件数） | source 判定 |
|---|---|---|---|
| `/visage-agent-seller/...` | ✅ | **166** | `static+log` |
| `/mms/...` | ✅ | **132** | `static+log` |
| `/api/kiana/...` | ✅ | **110** | `static+log` |
| `/darwin-mms/...` | ✅ | **86** | `static+log` |
| `/ms/bg-flux-ms/...` | ✅ | **84** | `static+log` |
| `/mms/arbok/...` | ✅ | **70** | `static+log` |
| `/bg/quiet/...` | ✅ | **54** | `static+log` |
| `/api/flash/...` | ✅ | **36** | `static+log` |
| `/phoenix-mms/...` | ✅ | **12** | `static+log` |
| `/mms/turbo/...` | ✅ | **12** | `static+log` |
| `/api/galerie/...` | ✅ | **12** | `static+log` |
| `/bg-brando-mms/...` | ✅ | **10** | `static+log` |
| `/anniston-agent-seller/...` | ✅ | **4** | `static+log` |
| `/temu-avi/...` | ✅ | **1** | `static+log` |
| `/themis/seller/...` | ✅ | **0** | **static only**（suitProperty 族；采样期内未被调用） |
| `/api/v1/coconut/...` | ✅ | **0** | **static only**（ads 族；见 S-1） |
| `/api/seller/...` | ✅ | **0** | **static only**（account 登录族） |
| `/bg/cute/...` | ✅ | **0** | **static only**（appeal 聊天族） |
| `/bg-lich-mms/...` | ✅ | **0** | **static only**（productQualification 证书上传） |
| `/mms/venom/...`、`/mms/scp/...` | ✅ | **0** | **static only** |
| `/api/flow/...`、`/api/kiana/gamblers/...` | ✅ | **0** | **static only** |

复现：`for p in '/visage-agent-seller' '/themis/seller' ...; do echo "$p -> $(grep -l -- "$p" *.log | wc -l)"; done`

### 5.2 L2 server→client（自有站）接口

| path | static | log（文件数） | source 判定 |
|---|---|---|---|
| `/temu/mall/run_self_auto_feature_malls` | ✅ | **102** | `static+log` |
| `/temu/task_ai/*`（generate_image / generate_text / check_point） | ✅ | **20** | `static+log` |
| `/temu/task/report_status` | ✅ | **14** | `static+log` |
| `/temu/task/start_task` | ✅ | **2** | `static+log` |
| `/temu/account/report_cookie` | ✅ | **0** | static only |
| `/temu/account/report_account_expire` | ✅ | **0** | static only（仅 2018 次 `AccountExpireError` 文本，未见该 path 打印） |
| `/auth/login`、`/auth/userinfo` | ✅ | **0** | static only |
| `/upload/get_upload_params` | ✅ | **0** | static only |
| `/temu/task/add_sub_task(s)`、`report_sub_task_status` | ✅ | **0** | static only |
| `/temu/mall/get_cookie` | ✅ | **0** | static only |

> `report_status` / `start_task` 的日志文件数偏低是因为客户端**只打业务文案**（如 `开始批量创建广告商品任务`），
> 不打 HTTP path。因此「log 文件数」是**下界**，不是「该接口未被调用」的证据。

---

## 6. 异常类型实证（source:log）

| 异常类 | 出现次数 | 文案例子 | 静态对应 |
|---|---|---|---|
| `UnRetryError` | 17,474 | | `exception/unRetryError.js` |
| `TaskStopError` | 4,054 | | `exception/taskStopError.js` |
| `AccountExpireError` | 2,018 | `AccountExpireError: 账号cookie已过期` | `api/temu/error/accountExpireError.js` |
| `TaskManualStopError` | 132 | | `exception/taskManualStopError.js` |

复现：`grep -hoE 'AccountExpireError|TaskStopError|UnRetryError|TaskManualStopError' *.log | sort | uniq -c | sort -rn`

**`AccountExpireError` 是 L1/L2 的关键耦合点**：L1 请求判定账号过期 → L2 `execFeature` catch 分支
→ `AccountApi.reportAccountExpire(accountId)` 回传服务端（`handle.js`/`service/task.js#L88-L94`）。
静态与日志在此闭合。

---

## 7. 套图（taotu）与 Photoshop 的日志痕迹

| 现象 | 证据 |
|---|---|
| 启动即初始化本机 jsx：`初始化套图jsx文件：C:\Users\wanghanhao\.temu-manage-client\taotu.jsx` | 多个日志文件（`logs:app-20260729.log`、`app-20260730.log`、`app-20260801.log` …） |
| 套图任务运行时确实读 Excel 并可能因文件被占用失败（`写入 Excel 失败（文件可能被占用）`） | `work/evidence/decoded/service__temu__task__taotu.js`（静态文案常量） |
| 未在日志中捕获 `photoshop connect failed` / `photoshop exec timeout` 文案 | `grep -Hn 'photoshop connect failed\|photoshop exec timeout' *.log` → **无匹配** |

**解读**：日志证明「客户端假设本机装有 Photoshop 并开启了远程连接」（启动即铺 jsx），
但**未**证明「实际执行过 PS 出图」（无 PS 执行日志）。这与 `stuck-items.md` S-3 的结论一致：
PS 套图依赖外部桌面软件，本次采样期内未见成功执行痕迹。

---

## 8. 未解出 / 不可达声明（必须有依据）

| 项 | 状态 | 依据 |
|---|---|---|
| 服务端会下发的 action / type 全集 | **不可达** | 服务端私有；日志只反映采样期内实际下发的 10 种 type。 |
| `ads.temu.com` 的请求在日志中的直接证据 | **不可达** | 日志只打业务文案与 path 片段，未打 ads base host；ads 凭证来自 payload（`logs:app-20260803.log#L9513` 可见 `adsCookie`）。 |
| `report_cookie` / `report_account_expire` 等 L2 接口的实际调用日志 | **未解出** | 客户端未打印这些 path；只打印业务文案（如 `上报cookie success`）。 |
| 早期版本（2.3.7–2.4.27）与 asar(2.4.32) 的接口差集 | **未解出** | 需各版本 asar 或按版本切片比对；本次只完成「最末版本同源」的确认。 |
| 日志中的凭证是否会过期/被轮换 | **不可达** | 属运行时事实，不在本次静态分析范围。 |

---

## 9. 复现命令汇总

```bash
LOGS=~/.temu-manage-client/logs
cd "$LOGS"
grep -ho '"type":"[a-zA-Z]*"' *.log | sort | uniq -c | sort -rn     # execFeature type 直方图
grep -hoE 'https?://[a-z0-9.-]+' *.log | sort | uniq -c | sort -rn # 域名
grep -h 'current version' *.log | sort -u -V                       # 版本序列
grep -h 'WebsocketHandler register' *.log | sort -u                # action 注册集合
grep -h 'websocket url' *.log | head -2                            # WS URL 形态
grep -hoE 'AccountExpireError|TaskStopError|UnRetryError|TaskManualStopError' *.log | sort | uniq -c
```

**凭证处理声明**：日志中的 `token` / `cookie` / `auth_token` / `ad_uin` 均为**真实凭证**，
本文件一律截断为 `<redacted>`，只保留字段结构。相关风险登记为 `outputs/risk-matrix.json` 的 `R-05`。
