# 采集 → 发布（draft-only）验收结论

> 本页是 Session `20261030-ralph-collect-publish`（执行 run `run-d4f67591f059`）**TASK-011** 的验收结论文档，
> 与同目录的 [`ALIGNMENT-VERDICT.md`](ALIGNMENT-VERDICT.md)（接口级对齐结论）同构：**只汇总引用、不重复造数**，
> 本页出现的每一个数字都能在下表产物里复算或由只读查询得到。
>
> **口径纪律（本页红线）**：本 Session 的交付终态是「**建草稿（draft / `draft/add` + `draft/save`）**」，
> **不是** DoD 字面写的「已发布」。真发布（平台 `product/add` 上架端点）属**未授权**、不在本 Session 范围，
> 详见 §7「口径差登记」与 §8「已知边界」。
>
> **W5 修订补充（不改变本 Session 的交付事实）**：「已发布」**不是**被全面禁止的字面 ——
> **自动/草稿路径**仍禁写（行内草稿成功态必须逐字「已建草稿（draft，待人类授权真发布）」）；
> **人工确认**（人在平台真发布后回工具标记，`source='confirm'`）与 **竞品导入种子**（W3 迁移，`source='imported'`）
> **可以**把它用作**已发布态** —— D3 的本意是「不得**谎报**」，人工确认是**如实**的。
> 判据实现与逐条口径见 §5「UI 三态与文案口径」与 §7「口径差登记」的 D3 行。
>
> | 引用编号 | 产物路径 | 产生者 |
> |---|---|---|
> | A | `data/evidence/collect-publish-e2e.json` | `scripts/check-collect-publish-e2e.mjs`（TASK-010） |
> | B | `data/evidence/verify-report.json` | `scripts/verify-all.mjs`（`npm test` 入口，TASK-001/004/008 链） |
> | C | `data/temu.db`（只读） | 采集库本体（`collected_goods` / `collect_log`） |
> | D | `data/evidence/contract-alignment.json` + `data/evidence/logs-comparison.json` + `data/evidence/security-boundary.json` | 既有 verify 脚本（TASK-010 执行窗口内实测） |

---

## 1. 结论摘要

**判定：采集 → 发布（draft-only）链路在「可离线复算的 fixture 范围」内成立；本 Session 的交付终态是「已建草稿（draft）」，不是「已发布」。**

两条独立证据链：

1. **链路链（A）**：`node scripts/check-collect-publish-e2e.mjs` → 末行 **`OK collect-publish-e2e 8/8`**、exit 0；
   产物 `stages.length = 8`、`failed = 0`、`networkCalls = 0`、`realClientConstructed = 0`、`productAddCalls = 0`
   （8 段 = migrate / rollback / extract / gate / merge / materialize / dryrun / status）。
2. **回归链（B）**：`data/evidence/verify-report.json` = `passed = 9` / `total = 10` / `failed = 1`，
   唯一失败是 `verify-logs-evidence.mjs` 的**开工前既存**环境漂移（见 Deviations D1/D2），**非本 Session 新增失败**。

**已达成**：采集详情落地（`collected_goods.detail_json`，138 行零丢失 + 12 列指纹逐字节不变）、服务端详情门禁 fail-closed、
模板骨架 × 采集肉合并、规格富化、图片素材化接入、draft-only 发布执行器、五态状态 API/UI、全链离线验收链、文档收口。

**未达成 / 未闭合**（逐条列在 §8 / §9 / §10，**不得**读成「已完成」）：真实一次 `draft/save` 未执行（需人类单独授权）、
真实素材化出网下载/上传未执行（注入桩等价演练）、`colorImageUrl` / `sizeTemplateIds` / 列表页全键集合等 deferred 项、
`verify-logs-evidence.mjs` 的环境性失败（计划侧要求「`npm test` 9/9」，实际分母被外部写入推为 10、保留 1 条既存失败）。

**覆盖结论**：G1..G5 五个目标均有对应任务产物与可复算证据（§2）；计划侧的 15 条风险 `R-01..R-15` 逐条处置见 §3，
其中 1 条（`R-14`）显式 deferred、其余 14 条已落地或以「有界 + 登记」方式闭合。

---

## 2. 覆盖矩阵（G1..G5 × TASK-001..TASK-011）

目标口径（`PLAN-CTX.md#14`，本 Run 的 `objective`）：

- **G1**：完成 plan —— 产出可执行、可复算、无碰撞、覆盖 G1..G5 的任务 DAG（`run-0c4ac3fb75b3/outputs/plan.json` + tasks + waves + collision + plan-check）。
- **G2**：采集详情落地（`detail_json` 迁移 + 提取脚本 + 服务端校验/读取）。
- **G3**：发布侧富化与骨架×肉合并（两接口接线 + align 权威口径 + 合并构造器 + `mainProductSkuSpecReqs` + 单位断言）。
- **G4**：素材化接入 + draft-only 发布执行 + 三态（五态折叠）状态 API/UI。
- **G5**：回归与验收收口（`npm test` 留证、fixture 化验收、文档/verdict、回滚可执行性）。

| TASK | 波次 | 主目标 | 交付物（主） | 状态 | 证据指针 |
|---|---|---|---|---|---|
| TASK-001 | w1 | G2 | `server/db.mjs` 幂等补列 + `scripts/backup-temu-db.mjs` + `scripts/rollback-detail-json.mjs` + `docs/COLLECT-DETAIL.md` | completed | A·`stages[migrate]`、A·`stages[rollback]`、A·`safetyArgument`、A·`rollbackSteps` |
| TASK-002 | w2 | G2 | `server/detail-extract.mjs` | completed | A·`stages[extract]` |
| TASK-003 | w3 | G2 | `server/api-server.mjs` 详情门禁 + 两条只读/写入路由 + `server/db.mjs` 读写函数 | completed | A·`stages[gate]`、`docs/FEATURES-OUR-TOOL.md#3.4` |
| TASK-004 | w4 | G5 | `scripts/check-collect-detail.mjs` + `scripts/verify-new-tasks.mjs` 追加 T23 段 + `docs/COLLECT-DETAIL.md#7` | completed | §4 台账行 17、`docs/COLLECT-DETAIL.md#7` |
| TASK-005 | w1 | G3 | `server/temu-client.mjs` 两个 anniston 富化端点（`queryOrSaveSpec` / `queryCategoryTemplateProperties`） | completed | A·`stages[merge].evidence.enrichCalls = 1` |
| TASK-006 | w1 | G3 | `server/publish-align.mjs` + `server/publish-builder.mjs` 顶层权威口径修正（29+3 键、无顶层 `extCode`） | completed | A·`stages[merge]`、`data/evidence/collect-publish-e2e.json` |
| TASK-007 | w3 | G3 | `server/publish-template-merge.mjs` 骨架×肉合并构造器（换算 + 区间断言 + not_available 回退） | completed | A·`stages[merge]`（factors 100/10/1000） |
| TASK-008 | w4 | G4 | `server/publish-from-collect-task.mjs`（draft-only 执行器） | completed | A·`stages[dryrun]`、A·`stages[materialize]` |
| TASK-009 | w5 | G4 | `server/publish-status.mjs` + `GET /api/collect/publish-status` 只读路由 + `src/views/collect/index.vue` 五态垂直切片 | completed | A·`stages[status]` |
| TASK-010 | w6 | G5 | `scripts/check-collect-publish-e2e.mjs` + `data/evidence/collect-publish-e2e.json` | completed_with_deviations | A（全量） |
| TASK-011 | w7 | G5 | `docs/contracts/COLLECT-PUBLISH-VERDICT.md`（本页）+ `docs/COLLECT-DETAIL.md#8` + `docs/FEATURES-OUR-TOOL.md` 验收小节 | completed_with_deviations | 本页 |

**G1（plan 自身）**：产物 `run-0c4ac3fb75b3/outputs/plan.json`、`dependency-graph.json`、`collision-report.json`、`waves.json`、`tasks/TASK-001..011.json`（11 个任务，7 个波次，`task_ids` 顺序见 `plan.json`）。

---

## 3. R-01..R-15 逐条处置（severity 取自 `risk-matrix.json`）

| R-id | severity | 处置 | 证据或复算命令 | 未闭合 |
|---|---|---|---|---|
| R-01 | critical | 已实现：提取脚本把 `store.error.errorCode===406008` / `webLayoutError.status===429` 视为**硬失败**，输出 `fetchStatus='rate_limited'` + `fetchError`，**绝不落空详情**；UI 显式展示失败态 | A·`stages[extract].evidence.{rateLimited:"rate_limited",rateLimitedErrorCode:406008,rateLimitedHttpStatus:429}`；`node scripts/check-collect-detail.mjs` 的 `429-empty-shell` 组（R-01） | OP-01（限流窗口内无「主体非空」真实页面成功样本） |
| R-02 | critical | 已实现：读取优先级 `window.__INITIAL_PROPS__.store`（先）> `window.rawData.store`（SSR 快照）；只读 `rawData` 且主体为空 ⇒ `readFrom='rawData_store'` + `fetchStatus='parse_error'`（≠ ok） | A·`stages[extract].evidence.rawDataSnapshot="parse_error"`；`check-collect-detail.mjs` 的 `rawdata-snapshot` 组（R-02） | OP-01（同上，CSR 主体出现时机未在真实页面复核） |
| R-03 | critical | 已实现（三层 fail-closed）：detail envelope 引入 `fetchStatus` 枚举 + `provenance.notAvailable[]`；服务端 `validateDetailForWrite` 全拒绝码；发布执行器 `fetchStatus!=='ok'` 时**直接拒绝建草稿**且 `draftAddCalls=draftSaveCalls=0` | A·`stages[gate].evidence.{rejectsNonOk:true,detailJsonWritesOnReject:0,apiOrderOk:true}`；A·`stages[dryrun]`；`check-collect-detail.mjs` 的 `server-gate` 组（R-03/R-11） | 本 Session 内闭合（无） |
| R-04 | high | 已实现：`dimensionsWeight._status='not_available'` 恒登记、7 数值字段全 `null`、`extCode.source='mPids'`；尺寸重量/货号改由卖家侧 `/product/query` 模板回退，回退来源标注 `source=template` | A·`stages[merge].evidence.dimensionsSource="template"`；`check-collect-detail.mjs` 的 `not-available` 组（R-04，`n=9`、`extCodeSource=mPids`） | OP-01（尺寸/重量的单位语义未实测，`volumeUnit`/`weightUnit` 保持待实测） |
| R-05 | high | 已实现：换算常量集中在单一模块（`CONVERSION_FACTORS`）+ `convertMeatValue` 的**分支断言**（`factor` 必须等于声明单位对应的 `1` 或权威常量）+ 按 `docs/research/sample-product.json` **实测发布域校准**的区间带（`RANGE_GUARD`）。**不照抄**风险矩阵的示例值（重量 1~100000 g / 体积 1~2000 mm）—— 实测发布域样本 `productSkuWeight.value=140000` 会被那个示例上限直接判越界 | A·`stages[merge].evidence.factors=[100,10,1000]`；`server/publish-template-merge.mjs:52`（`CONVERSION_FACTORS`）、`:62`（`RANGE_GUARD = volume:[1,100000] / weight:[1,10000000] / price:[1,100000000]`）、`:84/:95`（分支断言与 `assertRange`） | OP-01（单位语义仍待真实采样；区间带是兜底、不是最终定稿） |
| R-06 | high | 已实现：`publish-align.mjs` 白名单收敛到权威 29(+3) 键、**删除顶层 `extCode`**（`extCode` 只留 SKC 级）、修 `productCarouseVideoReqList` 读点、`productI18nReqs` 无英文标题时为 `[]` | 计划 `AC-G3-01`（`missing=[] / extra=[] / 顶层无 extCode / productI18nReqs=[]`）；`server/publish-align.mjs`、`server/publish-builder.mjs` | 本 Session 内闭合（无） |
| R-07 | high | 已实现：`queryCategoryTemplateProperties(lastCatId)` 富化接线，且**脱离**竞品的 `sizeTemplateIds` 循环（按 `lastCatId` 只调 1 次 + 缓存） | A·`stages[merge].evidence.enrichCalls = 1`（不随 `sizeTemplateIds`（3 个）重复） | OP-05（anniston 端点是否需 `anti-content` 未实测）、OP-02（`properties[]` 完整 schema 无真实样本） |
| R-08 | high | 已实现：`mainProductSkuSpecReqs` 取**模板** `productSkcSpecList` 的 4 键投影（`parentSpecId/parentSpecName/specId/specName`），全 0 时**显式拒绝**（不静默） | A·`stages[merge].evidence.mainSpecKeys=["parentSpecId","parentSpecName","specId","specName"]`；TASK-007 的 C1 | 模板商品该字段本身为空时仍需人工/类目模板补齐（有显式失败路径） |
| R-09 | high | 已实现：`server/publish-from-collect-task.mjs` 在构造与 `draft/save` 之间调用既有 `materializePayloadImages`（未重写素材链路）；素材化后源站图残留 = 0 | A·`stages[materialize].evidence.{kwcdnRemaining:0,uploaded:3,replaced:8,uniqueUrls:3}`；TASK-008 `server/publish-from-collect-task.mjs` | 真实素材化出网下载/上传未执行（本 Session 禁联网，用**注入桩**行为等价演练，已登记 `knownBoundaries[4]`） |
| R-10 | high | 已实现：迁移前备份 **db + wal + shm 三件套**；三档回滚脚本**永不直改源库**（DDL 只在 `mkdtempSync` 副本上） | A·`stages[migrate].evidence.backup.{files:3,dbBytes:98304,walBytes:535632,shmBytes:32768}`；A·`stages[rollback].evidence.sourceDbUntouched=true` | 备份三件套的 `walBytes` 随竞品客户端持续写入而变化（计划期基线 531512 → 实测 535632，见 §4 台账行 6 与 D-wal） |
| R-11 | medium | 已实现：提取脚本自带等待 + 自检 + 明确错误码，回传体带 `fetchStatus`；服务端 `POST /api/collect/import` 增加详情完备性门禁（`fetchStatus!=='ok'` 拒绝写 `detail_json`） | A·`stages[gate].evidence.apiOrderOk=true`；计划 `AC-G2-02`（`gate < [write-manifest] < upsertGoods` 源码顺序） | OP-01（人工链路的 429 失败面仍在，属环境性） |
| R-12 | medium | 处置：**不削弱任何断言** —— `scripts/verify-all.mjs` 逐字节未改（sha256=48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982，见 §4 台账行 16）、**未新增任何 `scripts/verify-*.mjs`**；为同步新增任务的期望值，定向修改了 `scripts/verify-contract-alignment.mjs` 与 `scripts/verify-docs.mjs` 两处**期望值**（另 `scripts/verify-new-tasks.mjs` 由 TASK-004 追加 T23 段），**未删改或削弱任何断言**；别名白名单变更是「修正到权威口径」并逐条说明，禁止以删断言换绿 | B（`verify-report.json`）；`ls scripts/verify-*.mjs` 计数（`wc -l`）；sha256 复算见 §4 台账行 16 | 环境性既存失败未消除（`verify-logs-evidence.mjs`，见 D1/D2） |
| R-13 | medium | 已实现：迁移前在 `:memory:` 库 + `data/temu.db` 的 online-backup 副本上先跑 ADD/DROP，断言 `rows=138` 且 12 列口径 sha256 逐字节不变，再对真库执行 | A·`stages[migrate].evidence.{rows:138,fingerprintBefore===fingerprint:"753b125e…33ba72",idempotent:true}`；`check-collect-detail.mjs` 的 `migration-fingerprint` 组（R-13/OP-04） | 本 Session 内闭合（OP-04 关闭：副本/内存库上已实测） |
| R-14 | medium | **显式 deferred**：列表页 `goodsList[].data` 全键集合从未 dump（`curl` 抓搜索/频道页 SSR 200 但 `goodsList` 长度为 0），未证伪「列表页本来就有更多富字段」；不阻塞本 Session | `risk-matrix.json#R-14`；`server/sources.mjs` 的 `EXTRACT_ITEMS` 只投影 10 键 | OP-03（拿到一次成功列表页 `rawData` 后 dump 全键） |
| R-15 | medium | 已实现：两个 anniston 端点按签名用 `client.globalReq` 实现；首次调用留日志观测是否 4xx/风控 | A·`stages[merge].evidence.enrichCalls = 1`；`server/temu-client.mjs` | OP-02 / OP-05（`anti-content` 需求与 `properties[]` schema 未实测） |

---

## 4. 数字台账

> 每行 = 一个数字 + 一个**真实存在**的来源产物 + 一条可复算命令。第 2 列路径全部真实存在（`fs.existsSync` 为真）。
> 口径：来源为 `data/evidence/*.json` 或工作区文件；`data/temu.db` 的只读查询见 §6。

| 数字或值 | 来源产物相对路径 | 复算命令 |
|---|---|---|
| `OK collect-publish-e2e 8/8`（8 段全绿、failed=0） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages.length,o.failed)"` → `8 0` |
| `rows=138`（`collected_goods` 行数，迁移前后不变） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.rows)"` → `138` |
| `12 列口径 sha256=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const m=o.stages[0].evidence;console.log(m.fingerprint===m.fingerprintBefore)"` → `true` |
| `colsBefore=12 / colsAfter=13`（ADD COLUMN 只加 `detail_json` 一列） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const m=o.stages[0].evidence;console.log(m.colsBefore,m.colsAfter,m.columnAdded)"` → `12 13 true` |
| `backup dbBytes=98304`（`data/temu.db` 24 页） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.backup.dbBytes)"` → `98304` |
| `backup walBytes=535632`（计划期基线 `531512`，实测漂移 +4120 —— 竞品客户端持续写 WAL，见 D-wal） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.backup.walBytes)"` → `535632` |
| `backup shmBytes=32768`（WAL 索引） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.backup.shmBytes)"` → `32768` |
| 回滚三档退出码 `0 / 1 / 0`（functional / structural 无 `--confirm` / structural 与 fallback 副本） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const r=o.stages[1].evidence;console.log(r.functional.exit,r.structuralWithoutConfirm.exit,r.structuralOnCopy.exit,r.fallbackOnCopy.exit)"` → `0 1 0 0` |
| `sourceDbUntouched=true`（DDL 只在副本上） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[1].evidence.sourceDbUntouched)"` → `true` |
| `safetyArgument=6 / rollbackSteps=3 / knownBoundaries=5` | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.safetyArgument.length,o.rollbackSteps.length,o.knownBoundaries.length)"` → `6 3 5` |
| `networkCalls=0 / realClientConstructed=0 / productAddCalls=0 / draftAddCalls=0 / draftSaveCalls=0` | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.networkCalls,o.realClientConstructed,o.productAddCalls,o.draftAddCalls,o.draftSaveCalls)"` → `0 0 0 0 0` |
| `merge factors=100/10/1000 + enrichCalls=1 + dimensionsSource=template` | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const m=o.stages[4].evidence;console.log(m.factors.join('/'),m.enrichCalls,m.dimensionsSource)"` → `100/10/1000 1 template` |
| `materialize kwcdnRemaining=0 / uploaded=3 / uniqueUrls=3` | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const m=o.stages[5].evidence;console.log(m.kwcdnRemaining,m.uploaded,m.uniqueUrls)"` → `0 3 3` |
| `status counts={drafted:2,failed:3,skipped:1,dryRun:1} + uiTags=5`（CORR-004 修复后：失败的演练判 failed，仅 ok=1 的演练计 dryRun；statesKeys=G1..G7） | data/evidence/collect-publish-e2e.json | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');const s=o.stages[7].evidence;console.log(JSON.stringify(s.counts),s.uiTags.length)"` → `{"drafted":2,"failed":3,"skipped":1,"dryRun":1} 5` |
| `verify-report passed=9 / total=10 / failed=1`（分母被外部写入推为 10，见 D1/D2） | data/evidence/verify-report.json | `node -e "const r=require('./data/evidence/verify-report.json');console.log(r.passed,r.total,r.failed)"` → `9 10 1` |
| `verify-all.mjs sha256=48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982`（本 Session 未改动） | scripts/verify-all.mjs | `node -e "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha256').update(f.readFileSync('scripts/verify-all.mjs')).digest('hex'))"` |
| `collect-detail 6/6`（采集轨 6 个断言组） | scripts/check-collect-detail.mjs | `node scripts/check-collect-detail.mjs` → 末行 `OK collect-detail 6/6` |
| `GET /api/collect/publish-status` 只读路由存在 | server/api-server.mjs | `node -e "console.log(require('fs').readFileSync('server/api-server.mjs','utf8').includes('/api/collect/publish-status'))"` → `true` |
| `D3 成功态字面「已发布」= **有界**白名单（逐处 26 处全部落进 7 区，白名单外 0 处），且草稿成功态文案逐字 =「已建草稿（draft，待人类授权真发布）」` | src/views/collect/index.vue | `node -e "import('./scripts/autotest/collect-publish/harness.mjs').then(m=>{const fs=require('fs');const a=m.assessPublishedLiteralD3(fs.readFileSync('src/views/collect/index.vue','utf8'));console.log('ok='+a.ok,'逐处='+a.total,'白名单区='+a.whitelist.length,'白名单外='+a.unclassified.length,'草稿态逐字='+(a.tagDraftedText===m.DRAFT_APPROVED_PHRASE))})"` → `ok=true 逐处=26 白名单区=7 白名单外=0 草稿态逐字=true` |
| （已废止）旧自检 `u.includes('已发布') → false` | src/views/collect/index.vue | **W5 修订后该断言已废止**：同一条命令现在返回 `true`（因为人工确认态 / 竞品导入种子 / `已发布` 页签是**合法**的已发布态）。**新判据不是 `includes` 真值判断**，而是「有界白名单 + 逐处枚举」，见上一行与 §5 |

---

## 5. UI 三态与文案口径

> 竞品协议是三态（进行/完成/失败）；本工具的发布状态在 UI 上折叠为**五态**，成功态**显式标注为 draft**。

五态文案（`src/views/collect/index.vue`，与 `docs/FEATURES-OUR-TOOL.md` 新小节逐字一致）：

`待发布 / 已演练 / 已建草稿（draft，待人类授权真发布）/ 发布失败 / 已跳过`

| 槽位 | 文案 | 触发 | 实现位置 |
|---|---|---|---|
| pending | `待发布` | 无 `task_log` 记录（**由前端本地计算**，不由 API join 全表） | `src/views/collect/index.vue` 的 `publishState()` |
| dry_run | `已演练` | `dryRun` 演练成功 | 同上 |
| drafted | `已建草稿（draft，待人类授权真发布）` | `product/draft/save` 成功（草稿已建，**语义上不等于真发布**） | 同上 |
| failed | `发布失败` | `fetchStatus!=='ok'` 或执行失败（hover 显示 `task_log` 原文，含 `fetchStatus=`） | `src/views/collect/index.vue` |
| skipped | `已跳过` | 被显式跳过 | 同上 |

**口径（W5 修订，取代本页早先的「UI **绝不出现「已发布」**」旧口径）**：「已建草稿」= `product/draft/save` 成功，
**不是**平台真发布。**自动/草稿路径仍禁写**「已发布」（行内草稿成功态必须逐字「已建草稿（draft，待人类授权真发布）」）；
但 **人工确认**（人在平台真发布后回工具标记，`POST /api/collect/goods/:goodsId/confirm-published`，`source='confirm'`）
与 **竞品导入种子**（W3 迁移，`source='imported'`）**可以**把它用作**已发布态** ——
理由：D3 的本意是「不得**谎报**」，人工确认是**如实**的。（旧口径的实测依据是「`src/views/collect/index.vue` 的
`已发布` 词频 = 0」；该项现已**不再**成立，且**不再是**判据。）

**判据实现（唯一）**：`scripts/autotest/collect-publish/harness.mjs` 的 `assessPublishedLiteralD3()` ——
**7 区白名单 + 逐处枚举**（不是 `includes` 真值判断）：

- **白名单 7 区**（每区由**源码锚点**界定，锚点缺失即失败）：`PUBLISH_TAG.published`（行内已发布标签）、
  `STATUS_TABS` 的 `published` 页签（label + tip）、行内人工确认入口、人工确认弹窗、人工确认处理函数、
  合并态来源说明（`PUBLISH_ORIGIN_TEXT`）、行内 tooltip（`publishStateTip`）；另有第 8 类「非渲染注释」。
- **逐处枚举**：每个出现点都带 `{行, 列, 归类}`；**白名单外出现 1 处即失败**、**字面 0 次出现也失败**
  （不允许把白名单清空后假装通过）；`PUBLISH_TAG` / `STATUS_TABS` 两区还额外要求「**只有 `published` 条目**可以含该字面」，
  自动/草稿态条目里出现即判白名单外。
- 本轮实测：逐处 **26 处**全部落进白名单、白名单外 **0 处**、`PUBLISH_TAG.drafted.text` 逐字相等、
  `STATUS_TABS.published.label` 逐字 `已发布`。同一实现被 `check-collect-publish-e2e.mjs`（status 段）与
  `l3-ui-api.mjs`（AT-L3-06）共用，防两处口径漂移。

只读路由 `GET /api/collect/publish-status`（**只反映自动路径**，不含已发布态）落在既有
`X-API-Token + 127.0.0.1 + CORS 白名单` 链内（A·`stages[status].evidence.routeHasTokenOk=true`），
无新增免鉴权旁路。

---

## 6. 回滚三档 + 备份三件套 + 138 行安全论证

### 6.1 备份三件套（迁移前必做，R-10）

| 文件 | 字节 | 说明 |
|---|---|---|
| `data/temu.db` | **98304** | 主文件 = 24 页 |
| `data/temu.db-wal` | **535632**（计划期基线 `531512`） | WAL（帧数随竞品客户端写入变化，见 D-wal） |
| `data/temu.db-shm` | **32768** | WAL 索引 |

逻辑 `PRAGMA page_count` = **57**（`page_count=57`，57 × 4096 = 233472 B）⇒ 至少 33 页已提交数据只活在 `-wal` 里；
**只 `cp` 一个 `.db` 的迁移前快照会丢数据**。三件套命令：
`node scripts/backup-temu-db.mjs --out=data/.backups/pre-migrate`（本 E2E 实测备份落 `data/.backups/e2e`，
**未**写 `data/.backups/pre-migrate/`）。

### 6.2 三档回滚

| 档 | 丢数据？ | 需要 DDL？ | 命令 | 本 E2E 实测 |
|---|---|---|---|---|
| preferred / functional | 否 | 否 | `node scripts/rollback-detail-json.mjs` | exit `0`，末行「OK functional rollback: 无需 DDL，代码停止读取 detail_json」 |
| structural | **是**（`detail_json` 全部数据永久丢失） | 是（`ALTER TABLE collected_goods DROP COLUMN detail_json`，SQLite ≥ 3.35.0） | `node scripts/rollback-detail-json.mjs --mode=structural --confirm` | 无 `--confirm` 时 exit `1` + 固定拒绝文案；带 `--confirm` 时**只在副本**成功（`cols=12 rows=138` 指纹不变） |
| fallback | 否（重建 12 列） | 是（表重建） | `node scripts/rollback-detail-json.mjs --mode=fallback` | 只在副本上 exit `0`（`cols=12 rows=138` 指纹不变） |

**安全边界**：`scripts/rollback-detail-json.mjs` **永不直改源库**（所有 DDL 只跑在 `fs.mkdtempSync` 副本或 `:memory:`），
脚本开头/结尾各算一次源库三件套 sha256 并打印 `[guard] ... unchanged=true/false`。
A·`stages[rollback].evidence.sourceDbUntouched = true`。

### 6.3 138 行零丢失的安全论证（6 条，A·`safetyArgument`）

1. **可空 + 无 DEFAULT**：`ALTER TABLE collected_goods ADD COLUMN detail_json TEXT` 只改 `sqlite_schema` 文本，不重写任何表内容。
2. **无 NOT NULL**：既有 138 行读回 `NULL`，不可能违反新 schema（不需回填、不需默认值）。
3. **不牵连索引 / 唯一约束 / 主键 / 外键 / 视图 / 触发器**：该列不建索引；实测 5 索引（含 pk 自动索引）/ 0 触发器 / 0 视图 / 无外键引用它。
4. **所有读路径忽略新列**：`server/db.mjs` 的 `SELECT *` 只映射具名字段，`detail_json` 不在映射表里，读取行为逐字节不变。
5. **所有写路径仍合法**：唯一写者 `server/db.mjs` 的 INSERT 显式列 12 列；`updateGoodsDetail` 是独立单列 UPDATE。
6. **行数可断言**：迁移前后 `COUNT(*) = 138` 且 12 列口径 sha256 逐字节相等（`753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72`）。

真库只读复算（本次实测）：`node scripts/rollback-detail-json.mjs --verify-ddl` → `OK verify-ddl rows=138 added=1 fingerprint=753b125e…33ba72`。
未闭合专项：`脚本 sha256` 三档与源库 sha256 见 A·`stages[rollback]` 与 `[guard]` 输出。
**注意**：本工作区**不是 git 仓库**（无 `.git`），计划要求的「每任务原子提交」不可执行 —— 可逆性由
`change-manifest.json` + 备份/回滚脚本（TASK-001）承担（见 §8 与 D-git）。

---

## 7. 口径差登记（DoD 字面 vs draft-only 实际终态）

| # | DoD / 计划字面 | 本 Session 实际终态 | 处置 |
|---|---|---|---|
| D3 | 「已发布」（DoD 字面把采集商品**发布**到平台） | **自动路径 = 「已建草稿（draft，待人类授权真发布）」** —— 只调 `product/draft/add`（建草稿壳）+ `product/draft/save`（存草稿），**不调 `product/add`**（平台真上架端点） | **W5 修订口径**（取代本行早先的「本页与 `docs/FEATURES-OUR-TOOL.md` 均**不写「已发布」作为交付终态**」）：①「已发布」**仍不得**由**自动/草稿路径**写出（行内草稿成功态逐字「已建草稿（draft，待人类授权真发布）」，且 `PUBLISH_TAG`/`STATUS_TABS` 里只有 `published` 条目可含该字面）；②**人工确认**（人在平台真发布后回工具标记，`source='confirm'`）与 ③ **竞品导入种子**（W3 迁移，`source='imported'`）**可以**把它用作**已发布态** —— D3 的本意是「不得谎报」，人工确认是如实的；④ 判据实现 = `scripts/autotest/collect-publish/harness.mjs#assessPublishedLiteralD3`（7 区白名单 + 逐处枚举，**不是** `includes` 真值）；⑤ 真发布 `product/add` 本身依旧**未授权、未实现**（见 §10 DEF-5，本条不变） |

**结论**：本 Session 的字面目标是「发布」，而**该 Session 的实际交付是 draft-only**。这不是实现未完成，而是**有意收窄**：
Session 硬约束禁止真发布（`product/add` 未授权），故**自动链路**止于草稿。
**W5 修订后的补充**：本工具**另有**一条**如实**的「已发布」承载路径（**人工确认** + **竞品导入种子**，见上行 D3 处置列），
因此「**自动路径**被读成『已发布完成』」**不成立**，但「人工确认过 / 竞品已发布页签里的商品 = 已发布态」是**如实**的；
真发布（平台 `product/add`）依旧未授权（见 §10 DEF-5）。

---

## 8. 已知边界（不静默）

> 完整 5 条见 A·`knownBoundaries`；下述为其要点，**不得**读成「已闭合」。

1. **既有可真发布链路仍在**：`server/publish-clone-task.mjs`（id=`publish`，`interfaceStatus='ready'`）保留
   `client.productAdd(payload)`（`server/publish-clone-task.mjs:121`）对平台 `product/add` 的**真上架端点**调用。
   该链路属上一 Session 的既有产物（Session 硬约束：不得重做该文件），**不在本 Session 授权范围**；真发布需人类单独授权后手工确认。
2. **真实一次 `draft/save` 未在本 Run 执行**：本 Session 明文禁止联网调用平台接口（`draft/add`、`draft/save`、两个 anniston 端点）；
   本次只做行为等价演练。**真实一次 draft/save 需人类单独授权后手工执行，且不属于 `npm test`**（回归面不覆盖真写）。
3. **`sizespec` 克隆与 `querySuggestSkcColorImage` 未实现**：单店前提下 `sizeTemplateIds` 沿用模板、`colorImageUrl` 为 `null`（见 §10）。
4. **真实素材化出网下载/上传未执行**：`server/temu-material.mjs` 的 `downloadToTemp` 必须真实出网下载源站图，本 Session 禁联网，
   故素材化段用**注入桩**做行为等价演练（桩的图位集与真实实现同源、源码级绑定）；`store_image` 返回体字段（`raw.json.url`）仍未实测。
5. **工作区不是 git 仓库**（无 `.git`）⇒ 无原子提交；可逆性由 `change-manifest.json` + 备份/回滚脚本三档回滚承担（本 E2E 全链不写 `data/temu.db`）。

---

## 9. 未闭合项（OP-01..OP-05）

| 编号 | 未闭合项 | 阻塞性 | 闭合方式 |
|---|---|---|---|
| OP-01 | 详情页「商品主体非空」真实样本未取得（本机出口 IP 对详情 SSR/CSR 上游持续 429）⇒ `gallery`/`bannerList` 每项完整键集合、`mPids` 语义、**尺寸重量单位语义**均未实测（`dimensionsWeight` 保持 `not_available`，`volumeUnit`/`weightUnit` 待实测） | 不阻塞实现骨架；阻塞 `dimensionsWeight`/单位语义最终定稿 | 限流窗口过后重跑 `work/probe-detail-v3.mjs`；拿到采样后只需单点更新 `/product/query` 回退常量与区间带（`RANGE_GUARD`） |
| OP-02 | `queryOrSaveSpec` 的 `result` 内除 `specId` 之外的字段、`queryCategoryTemplateProperties` 的 `properties[]` 完整 schema（是否含 `propName`/`valueUnit`/`controlType`）无真实响应样本 | 不阻塞实现（签名与消费点已逐字确认） | 用一条真实 draft 流程抓一次响应体（不真发布）即可闭合 |
| OP-03 | 列表页 `goodsList[].data` 全键集合从未 dump（`curl` 抓搜索/频道页 SSR 200 但 `goodsList` 长度 = 0），未证伪「列表页本来就有更多富字段」 | 不阻塞；属优化项（可能缩小详情页采集范围） | 拿到一次成功列表页 `rawData` 后 dump `goodsList[0].data` 全键 |
| OP-04 | `detail_json` 迁移「ADD COLUMN 不重写行」原为 SQLite 文档语义、未在库上执行验证 | 不阻塞 | **已闭合**：TASK-004/010 已在 `:memory:` + online-backup 副本上执行 ADD/DROP，断言 `rows=138` + 12 列 sha256 指纹不变（`check-collect-detail.mjs` 的 `migration-fingerprint` 组） |
| OP-05 | 两个 anniston 端点是否需 `anti-content` 头未实测；客户端内无可复用的 anticontent 实现 | 不阻塞 | 首次调用留日志观测；若被风控拒绝再另寻方案 |

---

## 10. 未纳入本次范围（deferred）

> 逐条点名，**避免被读成「已覆盖」**（R-14 的教训）。

| 编号 | 项 | 现状 | 关系 |
|---|---|---|---|
| DEF-1 | 列表页 `goodsList[].data` 全键集合未 dump | 未做（OP-03） | 承 R-14 / OP-03 |
| DEF-2 | 模板商品选择器（人工逐行指定模板 SPU/SKU） | 契约侧由 L2 下发 `templateProducts[]`，工作区无该通道（`docs/FEATURES-OUR-TOOL.md#4.1` 的 D7） | 单店前提下的替代方案 |
| DEF-3 | `sizespec` 克隆（`sizespec/query` + `createSizeSpec`） | 未实现：`sizeTemplateIds` 沿用模板 | 跨店模板需补；`knownBoundaries[2]` |
| DEF-4 | `querySuggestSkcColorImage` | 未实现：`colorImageUrl` 为 `null` | 同上 |
| DEF-5 | 真发布（平台 `product/add` 上架端点） | **未授权、未实现** | 见 §7 D3 与 §8 边界 1 |
| DEF-6 | `Excel 新建路径`（非克隆/非采集的「从零建商品」） | 未实现（`stuck-items.md` 的 S-2 实测更新） | 不在本 Session 范围 |
| DEF-7 | 「一次真跑绿」的 `verify-logs-evidence.mjs` | 环境性失败未消除 | 见 D1/D2，属外部写入所致 |
| DEF-8 | 打包 / 分发（`.exe`/`.dmg`）与桌面壳 | 未做（`ALIGNMENT-VERDICT.md#6.6`） | 另一 Session 范围 |

---

## 11. 既知偏差登记（本 Session 执行事实，逐条可回查）

> 本节是本 Session **主流程已逐条独立核实**的执行事实，**不得美化或省略**。
> 其中 D1/D2/D-wal/D-listcount 均属**环境性/外部写入**所致（与本 Session 代码改动无关），
> 但它们使计划里若干 **criteria 的字面值在本次执行窗口内不可达** —— 逐条在此声明，不伪造、不删减断言。

| # | 偏差 | 事实 | 可回查证据 | 对 criteria 的影响 |
|---|---|---|---|---|
| D1 | **改前基线是 8/9，不是 9/9** | 开工前 `verify-logs-evidence.mjs` 已有 2 条硬锚点超差：`domains.taojinchuhai.com 986→994`（Δ=8）、`exceptions.UnRetryError 17474→17482`（Δ=8），容差 5。归因：**竞品客户端持续写日志**导致的计数漂移，与本 Run 改动无关，**也不是**本 Run 修复的 | `.workflow/sessions/20261030-ralph-collect-publish/runs/run-d4f67591f059/work/evidence/BASELINE.md`、`.../work/evidence/BASELINE-logs-comparison.json`、`.../work/evidence/BASELINE-verify-report.json` | C4/C7/C12 的「`npm test` 9/9」在本 Run **从未成立** |
| D2 | **`npm test` 分母被外部写入从 9 推到 10** | 12:26–12:29 有**非本 Session** 的外部写入：新增 `sensenova-image.mjs`、`scripts/verify-sensenova-image.mjs`，并在 `package.json` 新增 `image:sensenova`。`scripts/verify-all.mjs` 用 `readdirSync('scripts')` 自发现 `verify-*.mjs` ⇒ 分母 **10**。实测 **total 10 / passed 9 / failed 1**（唯一失败仍为 D1 的日志漂移） | `data/evidence/verify-report.json`（`passed=9/total=10/failed=1`）；`ls scripts/verify-*.mjs` 计数（`wc -l`）= **11**（9 个原 verify + `verify-all.mjs` 自身 + 外部新增 1） | DoD 字面「保持 9/9」**因外部改动不可达**；本 Run 的真实结论是**未新增失败**（sha256 不变 + 未新增/未改任何 `verify-*.mjs`） |
| D3 | **计划自身有 2 条坏 criteria** | ① TASK-007 **C2 数学上不可满足**：同时要求 `RANGE_GUARD.volume===[1,100000]` 与 `assertRange('volume',99990,…)` 抛错，而 99990 在带内；逐字跑 ⇒ `Error: range=null`，最小修正 `99990→100001` 后 exit 0。② TASK-007 **C5 命令括号笔误**：criteria 文本字面含 `[]}})}))}`；修正为 `[]}}))})}` 后 exit 0 | `.workflow/sessions/20261030-ralph-collect-publish/runs/run-0c4ac3fb75b3/outputs/tasks/TASK-007.json`（C2/C5 原文）；`.../run-d4f67591f059/evidence/TASK-007-verify.txt`（逐字复现 + 修正后 exit 0） | 这两条 criteria 不改文档即不可通过；修正是**计划侧笔误**，不是实现缺陷 |
| D4 | **一次封存产物越界事件（已闭环）** | TASK-006 曾把已封存的 `.../run-0c4ac3fb75b3/outputs/tasks/TASK-006.json` 的 `status` 由 `pending` 改为 `completed`，破坏封存哈希（`d818667de3b90ed11cf1cff784ed535de36ca5021ded0d4dba14db3d76ed372f` → `3e8bc145e400e1451efc731f59e4ff173e22a3c3ac5995def481f9107faab415`）；主流程做 **2 字节还原**后 sha256 复等于封存值（当前 `status='pending'`） | `.workflow/sessions/20261030-ralph-collect-publish/runs/run-d4f67591f059/work/evidence/VIOLATION-TASK-006-status-modified.json`（捕获的坏态，`status='completed'`，sha256=`3e8bc145…`）；`.../run-0c4ac3fb75b3/outputs/tasks/TASK-006.json`（还原后 sha256=`d818667d…`，`status='pending'`） | 教训（本页与 TASK-011 恪守）：**任务状态只能写本 Run 的 outputs，不得回写上游封存产物** |
| D5 | **发现的真实实现级缺陷（已修复）** | `publish-align` **无条件**写平台常量 `productComplianceStatementReq.protocolUrl`（取值 `COMPLIANCE_PROTOCOL_URL`，含 `dl.kwcdn.com`），使「payload 全串不含 kwcdn」类检查**对任何正确实现都无效**、会把真执行永远误拒；已收窄为「**只比图片位集合**」（`imageHandles` 的图位集合） | `server/publish-align.mjs` 的 `COMPLIANCE_PROTOCOL_URL` 与 L133、`scripts/check-collect-publish-e2e.mjs` 的 `kwcdnOnImagePositions`/`imageHandles` | 验收口径从「全串字符串」收紧为「图位集合」，避免假红（对应 A·`stages[materialize].evidence.kwcdnRemaining=0`） |
| D6 | **工作区不是 git 仓库** | 无 `.git` ⇒ 计划要求的「每任务原子提交」**不可执行**；本 Session **未执行任何 git 操作**。可逆性由 `change-manifest` + 备份/回滚脚本（TASK-001）承担 | `git rev-parse --is-inside-work-tree` → `fatal: not a git repository`（本页不依赖 git 断言，全部用文件系统证据） | 无 criteria 依赖 git；已在本节与 §6 显式声明 |
| D7 | **已登记 deferred 项（不得写成已完成）** | `colorImageUrl` 未生成（跳过 `querySuggestSkcColorImage`）、`sizeTemplateIds` 沿用模板（未做 `sizespec` 克隆，跨店模板需补）、真发布 `product/add` 未授权未实现；另 `OP-01` 环境性 429 使 `ok` 路径目前**只有 fixture 证据、无真实页面成功样本** | A·`knownBoundaries[2]`；§9 的 OP-01/OP-02/OP-05；§10 的 DEF-3/DEF-4/DEF-5 | 三条 deferred 与 OP-01 均**未完成**，不得读成已覆盖 |
| D8 | **已验证就绪的三块未被重写** | `server/publish-clone-task.mjs`、`server/temu-material.mjs`（`getUploadSignature`/`uploadProductImageFromUrl`/`editProductImage`/`createUploadTask`）、`materializePayloadImages`（发布体图位→素材 URL 回填）均为上一 Session 已就绪产物，本 Session **只接线、不重写** | §8 边界 1；A·`stages[materialize]`（调用既有实现，`kwcdnRemaining=0`） | 无（只消耗、不重写） |
| D-wal | **迁移备份三件套的 WAL 随外部写入漂移** | 计划把 `walBytes` 冻结为 `531512`，但本 Run 实测 `stages[migrate].evidence.backup.walBytes = 535632`（相对计划基线 Δ=+4120）—— 归因同 D1/D2：**常驻竞品客户端/常驻后端持续写 `data/temu.db-wal`**。本页**同时写下两个值**（计划基线 531512 / 实测 535632）并在此登记，**不伪造 531512** | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.backup`；`ls -l data/temu.db-wal` | criteria 6 的内联断言 `m.backup.walBytes !== 531512` 会抛错（实测 535632），故**该 criterion 的字面值在本次窗口内不可达** |

**汇总**：D1/D2/D-wal/D-listcount 是**外部写入**导致的环境性偏离（非本 Session 成果也未削弱）；D3 是**计划侧笔误**；D4 是**已闭环的越界事件**；D5 是**已修复的真实缺陷**；D6/D7/D8 是**边界声明**。
本页所有数字均可回查；`scripts/verify-all.mjs` 逐字节未改（sha256 见 §4 台账行 16），**未新增任何 `scripts/verify-*.mjs`** ——
为同步新增任务的期望值，定向修改了 `scripts/verify-contract-alignment.mjs` 与 `scripts/verify-docs.mjs` 两处**期望值**（另 `scripts/verify-new-tasks.mjs` 由 TASK-004 追加 T23 段），
均**未删改或削弱任何既有断言**（详见 R-12）。

---

## 附：本页自检（文档级，可直接粘）

```bash
grep -c '^## ' docs/contracts/COLLECT-PUBLISH-VERDICT.md                      # 期望 >= 10
grep -c '^## 4. 数字台账' docs/contracts/COLLECT-PUBLISH-VERDICT.md          # 期望 1
grep -cE '^\| *R-[0-9]{2} *\|' docs/contracts/COLLECT-PUBLISH-VERDICT.md      # 期望 15
grep -c '^| R-id | severity | 处置 | 证据或复算命令 | 未闭合 |' docs/contracts/COLLECT-PUBLISH-VERDICT.md   # 期望 1
for n in 001 002 003 004 005 006 007 008 009 010 011; do grep -q "TASK-$n" docs/contracts/COLLECT-PUBLISH-VERDICT.md || echo MISS TASK-$n; done   # 期望：无输出
for n in 01 02 03 04 05; do grep -q "OP-$n" docs/contracts/COLLECT-PUBLISH-VERDICT.md || echo MISS OP-$n; done                                    # 期望：无输出
grep -c '753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72' docs/contracts/COLLECT-PUBLISH-VERDICT.md   # 期望 >= 1
# D3 新口径（有界白名单 + 逐处枚举；不是 includes 真值判断）：期望 ok=true 白名单外=0
node -e "import('./scripts/autotest/collect-publish/harness.mjs').then(m=>{const fs=require('fs');const a=m.assessPublishedLiteralD3(fs.readFileSync('src/views/collect/index.vue','utf8'));console.log('ok='+a.ok,'逐处='+a.total,'白名单区='+a.whitelist.length,'白名单外='+a.unclassified.length)})"
```
