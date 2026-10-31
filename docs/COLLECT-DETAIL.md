# 采集详情落地：`collected_goods.detail_json`

> 本文件是 **TASK-001（`detail_json` 可回滚迁移）** 的落地文档：envelope 契约、迁移方式、
> 迁移前备份、三档回滚、验收基线、指纹算法。
> 相关代码：`server/db.mjs`（`ensureDetailJsonColumn`）、`scripts/backup-temu-db.mjs`、
> `scripts/rollback-detail-json.mjs`。写入 `detail_json` 的路径**不在本任务**（归 TASK-003），
> 本任务只提供列容器 + 可回滚的迁移与验证。
>
> 硬约束（来自 Session DoD）：`collected_goods` 现有 **138 行不得丢失**；迁移后 12 列口径
> `sha256` 必须仍等于 `753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72`。

---

## 1. `detail_json` envelope

列定义：`collected_goods.detail_json TEXT`（**可空、无 DEFAULT、不建索引**）。
为什么是 TEXT 而不是 JSONB：SQLite 无原生 JSON 类型（3.53 有 json1 函数但类型仍是 TEXT）；
直接存 JSON 文本，读取时 `JSON.parse` + `_meta.schema` 版本分支，避免破坏既有 12 列口径。

顶层 envelope（逐字承接 analyze 步 `findings.json#detail_json_schema.envelope`）：

```json
{
  "_meta": { "kind": "collected-goods-detail", "schema": "collected-goods-detail/1.0" },
  "goodsId": "string（必填，冗余自 collected_goods.goods_id，便于单行自洽）",
  "url": "string（采集源 URL）",
  "fetchedAt": "ISO8601 string",
  "fetchStatus": "enum: ok | rate_limited | blocked | parse_error | partial",
  "fetchError": "object|null —— 命中 429 时必填 { errorCode:406008, errorMsg, httpStatus:429, source:'ssr'|'csr' }",
  "identity": {
    "title": "string|null（store.goods / pageAlt 优先）",
    "titleEn": "string|null（pageAltMap 优先）",
    "goodsId": "string",
    "mallId": "string|null",
    "brand": "string|null"
  },
  "carousel": {
    "bannerList": "[{ url, urlId, id, type, priority, width, height, video:{videoUrl,width,height}|null }] —— 来自 store.goods.bannerList，或按 type∈{1,13} 从 store.goods.gallery 拆分",
    "detailList": "[{ url, type:2, priority }]",
    "customImageList": "[{ url, type:17, priority }]",
    "rawGallery": "[…]（未拆分的 store.goods.gallery 原样，留作回归比对）",
    "video": "{ videoUrl, width, height }|null",
    "defaultGalleryIndex": "number|null",
    "bannerRatio": "number|null"
  },
  "skus": {
    "skuList": "[{ skuId, isOnsale, thumbUrl, galleryId, skuExt, specs:[{ specKey, specKeyId, specValue, specValueId, specKeyShowName }] }]",
    "skuList[].skuExt": "**对象**（真实形态；实测真库 4/4 条 SKU 均为 dict，形如 {salePrice,skuModel,isOnsale,limitQuantity,unitMainPrice}）—— **它不是货号**。发布体的 productSkuReqs[].extCode 要求 string，故 server/publish-template-merge.mjs 的 toExtCodeString 负责归一（对象内无已知货号键 → ''，与权威 collectProductPublish.js#L212 的 extcode || '' 同语义）；透传对象会让平台只回泛化的「参数错误」(errorCode 1000002)。",
    "skcList": "[{ skcId, specId, specValueId, gallery:[{ url, priority }] }]",
    "specDimensions": "[{ type, specKeyId, specKeyShowName, values:[string], valueIds:[string] }]（来自 store.formatSkuData.skuTypeValues）",
    "sku4Valid": "[…]",
    "defaultSku": "object|null",
    "specValueId2SpecValueMap": "object<string,string>",
    "specKeyId2SpecKeyMap": "object<string,string>"
  },
  "properties": {
    "goodsProperty": "[{ key, values:[string], iconV2:{url,pcWidth,pcHeight}|null, copyable:boolean, valueColor, showType, enhanceDisplay, enhanceIcon }]",
    "goodsEnhanceProperty": "[…同上]",
    "dimensionIllustration": "{ entrance:{ text } }|null",
    "mPids": "{ key, value: { [skuId]: string } }|null（疑似货号，语义待实测确认）"
  },
  "dimensionsWeight": {
    "_status": "not_available（消费者详情页无 typed 字段，实测 0 命中）",
    "volumeLen": "number|null",
    "volumeWidth": "number|null",
    "volumeHeight": "number|null",
    "volumeUnit": "enum: cm|mm|null（待成功采样实测）",
    "weightValue": "number|null",
    "netWeightValue": "number|null",
    "weightUnit": "enum: g|kg|null（待成功采样实测）",
    "source": "manual|seller_api|property_text_regex|null"
  },
  "extCode": {
    "value": "string|null",
    "level": "sku|skc|unknown|null",
    "source": "mPids|seller_api|manual|null"
  },
  "pricing": {
    "listPrice": "number|null（列表页 priceInfo.price，单位待实测确认）",
    "supplierPrice": "number|null",
    "suggestedPrice": "number|null"
  },
  "delivery": "object|null（store.delivery / store.skuInfoMap[skuId].delivery 摘要）",
  "provenance": {
    "readFrom": "enum: initial_props_store | rawData_store | api_intercept",
    "pathsUsed": "[string]（实际命中的字段路径，便于回归）",
    "notAvailable": "[string]（本次取不到的路径，必须显式登记，禁止静默）"
  }
}
```

**兼容规则**：除 `_meta` / `goodsId` / `fetchStatus` 外全部字段可为 `null`；读取方按
`fetchStatus` + `provenance.notAvailable` 决定降级策略；未来升版**只加字段不删字段**。
size 预算 8~40 KB/商品。

**未闭合项（不得写死）**：`OP-01` —— 详情页「主体非空」样本尚未取得（本机出口 IP 持续
429）。因此 `dimensionsWeight` 恒为 `_status:"not_available"`、`volumeUnit`/`weightUnit` 的
枚举值、`mPids` 的货号语义、`bannerList` 每项完整键集合都**保持待实测**。任何实现都不许
把猜测值写成确定值（R-04）。

---

## 2. 迁移

### 2.1 DDL（唯一一处）

```sql
ALTER TABLE collected_goods ADD COLUMN detail_json TEXT
```

**为什么必须走 ALTER，而不是只改建表文本**：`server/db.mjs` 用的是
`CREATE TABLE IF NOT EXISTS`，对**已存在**的表是 no-op ⇒ 只改 DDL 文本不会给现存 138 行的
库加列。新建库靠 DDL 文本（已把 `detail_json  TEXT` 追加为最后一列），现存库靠这条 ADD COLUMN。

**为什么安全（findings U5 的 6 条论证）**：

1. 可空 + 无 DEFAULT ⇒ 只改 `sqlite_schema` 文本，不重写表内容、不扫描既有行，既有行读回 `NULL`。
2. 无 NOT NULL ⇒ 既有 138 行不可能违反新 schema。
3. 无 DEFAULT ⇒ 不伪造任何值。
4. 不牵连索引 / 约束 / 视图 / 外键（`index_list` 5 条均无关；全库 0 触发器 0 视图；DDL 无 `REFERENCES`）。
5. 所有读路径忽略新列（`server/db.mjs` 的 `SELECT *` 只映射具名字段；`analytics*.mjs` 全用显式列清单）。
6. 所有写路径仍合法（`collected_goods` 的唯一写者 `server/db.mjs` 的 INSERT 显式列 12 列、
   UPDATE 具名列、DELETE），**本任务不改 `upsertGoods` 的 12 列 INSERT**。

**追加在最后一列**：`ALTER ... ADD COLUMN` 只能尾追，把 `detail_json` 也放在建表文本末尾，
可以让「新建库」与「迁移库」的 `cid` 顺序一致。

### 2.2 幂等骨架与插入点

实现：`server/db.mjs` 的 `export function ensureDetailJsonColumn(handle = db)`，模块作用域调用一次。

插入点：`collected_goods` / `collect_log` 建表 DDL 块**之后**、`export function upsertGoods`
**之前** —— 保证任何 `SELECT *` 读路径之前列已存在；`import` 期建库即完成补列。

流程（失败即 `throw`，绝不静默吞异常）：

```
before  = SELECT COUNT(*) FROM collected_goods
has     = SELECT COUNT(*) FROM pragma_table_info('collected_goods') WHERE name='detail_json'
if has  → 跳过（rows>0 时打印一行跳过提示；空库不打：新建库的建表 DDL 已含该列）
[write-manifest] 打印将执行的 DDL + 目标库 + 预期行数      ← Session 硬约束：真写前打印写入清单
busy_timeout = 8000                                        ← 常驻 api-server 持连接，避免 SQLITE_BUSY
事务内 ALTER TABLE ... ADD COLUMN
[migrate] 打印 rows: before -> after, column_added=<bool>
if !column_added || after !== before → throw
```

`handle` 参数是为了让副本验证（`scripts/rollback-detail-json.mjs`）能在**不变**模块单例的情况下
对任意库执行同一份逻辑。

### 2.3 `TEMU_DB_PATH` 隔离（加法式修正）

`server/db.mjs` 的库路径改为：

```js
const DB_PATH = process.env.TEMU_DB_PATH ? path.resolve(process.env.TEMU_DB_PATH) : path.join(DATA_DIR, 'temu.db');
```

与 `server/product-db.mjs:15` 同构；**不设该环境变量时行为不变**。为什么必须支持：
`scripts/verify-all.mjs` 给每个子脚本注入 `TEMU_DB_PATH`，但路径硬编码时该隔离对 `db.mjs`
完全无效 —— 任何 `import './server/db.mjs'`（含副本验证、任何校验脚本）都会直接打开真库并补列。
有了它，副本验证才可能「DDL 只跑在临时副本上」。

### 2.4 落地顺序（不可颠倒）

```bash
node scripts/backup-temu-db.mjs                    # ① 先备三件套（见 §3）
node scripts/rollback-detail-json.mjs --verify-ddl  # ② 副本 / :memory: 上验完 DDL
node --input-type=module -e "await import('./server/db.mjs')"   # ③ 才触发真库迁移
```

---

## 3. 迁移前必做：备份三件套（R-10）

实测（迁移前）：

| 文件 | 字节 | 说明 |
|---|---|---|
| `data/temu.db` | **98304** | 主文件 = 24 页 |
| `data/temu.db-wal` | **531512** | 129 帧 |
| `data/temu.db-shm` | **32768** | WAL 索引 |

而逻辑 `PRAGMA page_count` = **57**（57 × 4096 = 233472 B）⇒ **至少 33 页已提交数据只活在 `-wal` 里**。
**只 cp 一个 `.db` 的迁移前快照会丢数据**：把 `data/temu.db` 单独拷到临时目录后用只读连接读，
`SELECT COUNT(*)` 只有 **40** 行（应 138）—— 本仓库的 `--verify-ddl` 会把这个负面对照实测出来。

```bash
node scripts/backup-temu-db.mjs                                    # → data/.backups/<ISO 时间戳>/
node scripts/backup-temu-db.mjs --out=data/.backups/pre-migrate    # 迁移前固定落点（推荐）
```

脚本行为：逐个文件打印 `bytes` + `sha256` 并复算拷贝后的 sha256 比对；**三件缺一或 wal 字节
为 0 即 `FAIL backup ...` + exit 1**；末行 `OK backup files=3 dir=<dir> db=<n> wal=<n> shm=<n>`。
本脚本**只读源文件**：绝不 checkpoint / DROP / DELETE / 写源库。
（注意：checkpoint 之后 `-wal` 可能被截断为 0 字节 —— 那时脚本会 FAIL，这是刻意的：它只用于
**迁移前**快照。）

备份落点默认 `data/.backups/`；`.gitignore` 只忽略 `data/*.db`，**不**覆盖子目录 ⇒ 备份目录
不要提交进版本库。

---

## 4. 回滚三方案

| 方案 | 丢数据？ | 需要 DDL？ | 前置条件 | 命令 |
|---|---|---|---|---|
| **preferred / functional** | 否（数据全留） | 否 | 无 | `node scripts/rollback-detail-json.mjs` |
| **structural** | **是（`detail_json` 全部数据永久丢失）** | 是（`DROP COLUMN`） | 必须先备 db+wal；列未被索引/视图/触发器引用 | `node scripts/rollback-detail-json.mjs --mode=structural --confirm` |
| **fallback** | 否（重建 12 列，`detail_json` 一并消失） | 是（表重建） | 仅当 `DROP COLUMN` 不可用 | `node scripts/rollback-detail-json.mjs --mode=fallback` |

1. **preferred —— 功能回滚（零风险零丢数据）**：发一版不读取 `detail_json` 的代码。列留在库里、
   数据全保留、无 DDL、无锁冲突。**任何**「新功能出问题想下线」都应先选这一档。
   末行（精确）：`OK functional rollback: 无需 DDL，代码停止读取 detail_json`。
2. **structural —— `DROP COLUMN`**：SQLite ≥ 3.35.0 支持，本机实测 3.53.4。
   ⚠️ **永久丢失 `detail_json` 全部数据**（只恢复 schema，不恢复数据）；执行前必须先
   `node scripts/backup-temu-db.mjs`。不带 `--confirm` 时脚本只打印计划并以 exit 1 拒绝：
   `拒绝执行：structural 回滚会永久丢失 detail_json 数据，需 --confirm 且先备份`。
   约束：该列不得被索引 / 唯一 / 主键 / 外键 / 视图 / 触发器引用（设计上就不建索引）。
3. **fallback —— 表重建**（仅当 `DROP COLUMN` 不可用）：`BEGIN IMMEDIATE` → 建
   `collected_goods_new`（逐字复制 12 列，含两个 NOT NULL）→ `INSERT ... SELECT` 12 列 →
   断言 `COUNT=138` 否则 `ROLLBACK` → `DROP` 旧表 → `RENAME` → 手工重建 4 个索引
   （`sqlite_autoindex_collected_goods_1` 随 PK 自动重建）→ `COMMIT` → 重放 12 列指纹。

**安全边界（关键）**：`scripts/rollback-detail-json.mjs` **永不直改源库** ——
所有 DDL 只跑在 `fs.mkdtempSync` 出来的 db+wal+shm 副本上（或 `:memory:`）。脚本在开头 / 结尾
各算一次源库三件套 sha256 并打印 `[guard] ... unchanged=true/false`，且只以可写方式打开副本。

---

## 5. 验收基线

| 项 | 基线值 |
|---|---|
| `collected_goods` 行数 | **138** |
| 12 列口径指纹 | `sha256=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` |
| 列数（迁移后） | **13**（12 原有列 + `detail_json`） |
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA index_list(collected_goods)` | **5** 条：`idx_mall` / `idx_keyword` / `idx_sales` / `idx_price` / `sqlite_autoindex_collected_goods_1`(pk) |
| `detail_json` 是否建索引 | **否**（否则 structural 回滚的 `DROP COLUMN` 会被拒绝） |
| SQLite / better-sqlite3 | 3.53.4 / 13.0.3 |

回归口径：本任务**不新增、不修改任何 `scripts/verify-*.mjs`**，`scripts/verify-all.mjs` 的
分母恒为 **9**（`node scripts/verify-all.mjs --list | wc -l` → `9`）。目标 `9/9`；
本 Session 开工实测为 **8/9**，唯一失败项 `verify-logs-evidence.mjs` 是竞品客户端持续写日志
导致的计数漂移（容差 5、实测漂移 8）——**环境性既存失败，与本迁移无关**
（见 `.workflow/sessions/20261030-ralph-collect-publish/runs/run-d4f67591f059/work/evidence/BASELINE.md`）。

迁移后复算（只读，最强断言）：

```bash
node --input-type=module -e "import {createRequire} from 'node:module'; import crypto from 'node:crypto'; const req=createRequire(process.cwd()+'/package.json'); const D=req('better-sqlite3'); const db=new D('data/temu.db',{readonly:true,fileMustExist:true}); const cols=['goods_id','title','en_title','image','price','sales','mall_id','url','tags','keyword','first_seen','last_seen']; const rows=db.prepare('SELECT '+cols.join(',')+' FROM collected_goods ORDER BY goods_id').all(); const h=crypto.createHash('sha256'); for(const r of rows) h.update(JSON.stringify(r)); console.log('rows='+rows.length,'fingerprint='+h.digest('hex'),'detail_json='+(db.prepare(\"SELECT COUNT(*) n FROM pragma_table_info('collected_goods') WHERE name='detail_json'\").get().n?'present':'absent'));"
```

期望输出：

```
rows=138 fingerprint=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72 detail_json=present
```

---

## 6. 12 列口径指纹的精确算法

口径必须**逐字**如下，任何变体都不命中（planner 实测过 7 种候选拼接，只有这一种命中）：

* 列顺序固定：`goods_id, title, en_title, image, price, sales, mall_id, url, tags, keyword, first_seen, last_seen`
  （**不含** `detail_json`）。
* `ORDER BY goods_id`。
* 逐行 `JSON.stringify(row)` 依次喂入**同一个** `crypto.createHash('sha256')`，
  **无任何分隔符**（不拼 `\n`、不拼 `,`、不拼 `|`）。
* `digest('hex')`。

```bash
node -e "const req=require('module').createRequire(process.cwd()+'/package.json'); const D=req('better-sqlite3'); const crypto=require('node:crypto'); const db=new D('data/temu.db',{readonly:true,fileMustExist:true}); const cols=['goods_id','title','en_title','image','price','sales','mall_id','url','tags','keyword','first_seen','last_seen']; const rows=db.prepare('SELECT '+cols.join(',')+' FROM collected_goods ORDER BY goods_id').all(); const h=crypto.createHash('sha256'); for(const r of rows) h.update(JSON.stringify(r)); console.log('rows='+rows.length,'fingerprint='+h.digest('hex'));"
```

脚本内部（`scripts/rollback-detail-json.mjs` 的 `fingerprint(handle)`）用同一口径实现，
并在副本 / 重建后的表上把它与常量
`753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` 逐字节比对。

---

## 7. 验证基线（采集详情轨）

> 本节交代采集详情轨验收脚本**为什么命名为 `check-*.mjs`**、**为什么 `npm test` 的分母不因它而变化**，
> 以及 6 个断言组与 R-id 的对应关系与复跑命令。**只追加，不删改第 1-6 节。**

### 7.1 分母不因本脚本而变（代替「新增一个 verify 脚本」）

`scripts/verify-all.mjs`（= `npm test` 入口）用 `readdirSync('scripts')` + `/^verify-.*\.mjs$/`
**自发现**验证脚本，并以 `found.length` 作为分母。若本轨验收脚本命名为
`scripts/verify-collect-detail.mjs`，分母会被 +1，与 Session DoD 硬约束「`npm test` 基线保持不动」冲突。

因此本轨验收脚本命名为 **`scripts/check-collect-detail.mjs`**：`check-` 前缀**不匹配** `^verify-.*\.mjs$`
⇒ **不被 `verify-all` 自发现** ⇒ 分母不因它变化；同时由既有 `scripts/verify-new-tasks.mjs` **末尾新增的
一段 `spawnSync` 调用**（T23 段）把它纳入 `npm test` 的执行路径。于是「新增断言组」与「分母不动」同时成立：

- `scripts/verify-all.mjs` **逐字节未改**，sha256 仍 = `48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982`；
- `REQUIRED_MANIFEST` **不增条目**；
- `verify-new-tasks.mjs` 之外，`verify-all` 自发现到的其余 9 个 verify 脚本**零改动**；
  `verify-new-tasks.mjs` 只在末尾**新增** 1 条 `assertOk` + 顶部新增 1 行 `node:url` import，T1..T22 断言**一字不改**。

> ⚠️ 计划时（2026-10-30）分母 = **9**；本 Session 执行窗口内另一个工作流新增了
> `scripts/verify-sensenova-image.mjs`（与本轨无关），使 `verify-all` 自发现分母变为 **10**。
> 即「分母保持 9」的**运行时不变式**是「**分母不因本脚本 +1**」（现基线 10，本脚本不使其变 11）；
> 该外部文件不由本轨控制，也未被本轨修改。

### 7.2 6 个断言组 ↔ R-id

| 断言组 | R-id | 断言要点 |
|---|---|---|
| `429-empty-shell` | R-01 | `detectRateLimit` 命中 `{errorCode:406008, httpStatus:429}`（ssr / csr 两分支）；空壳判 `fetchStatus=rate_limited`、`ok=false`，**不得**下探成空详情；写库门禁拒绝且消息含 `fetchStatus=rate_limited` |
| `rawdata-snapshot` | R-02 | 只读 `rawData`（SSR 快照）且主体为空 ⇒ `readFrom=rawData_store` + `fetchStatus=parse_error`（≠ ok）；门禁拒绝且消息含 `fetchStatus=parse_error` |
| `normal-sample` | G2 | 主体齐备样本 ⇒ `fetchStatus=ok` / `ok=true`；envelope 15 顶层键**定序**、`_meta`、identity / carousel / skus / extCode / pricing 逐字段、`validateDetailForWrite` 放行、JSON 往返等价 |
| `not-available` | R-04 | 尺寸重量 7 条路径 + 价格 2 条 + `extCode.*` 恒登记 `not_available`；即使 store 里塞「疑似重量」诱饵也**不伪造**数值 |
| `migration-fingerprint` | R-13 / OP-04 | 在 `data/temu.db` 的 **online-backup 临时副本**上真跑一次 `ensureDetailJsonColumn`：`rows=138`、12 列口径 sha256 逐字节 = DoD 常量、既有行逐列不变、既有行 `detail_json` 仍为 NULL；含 data-guard（`DB_PATH` 非 `data/temu.db`） |
| `server-gate` | R-03 / R-11 | `validateDetailForWrite` 全拒绝码（`not_object` / `schema_mismatch` / `goods_id_mismatch` / `fetch_status_not_ok`）与唯一放行路径（`fetchStatus=ok`）；源码级顺序 `门禁 < [write-manifest] < upsertGoods < updateGoodsDetail` |

### 7.3 复跑命令（全部离线、库隔离）

```bash
node scripts/check-collect-detail.mjs         # 期望末行 OK collect-detail 6/6（exit 0）
node scripts/verify-new-tasks.mjs            # 期望末行 🎉 全部断言通过（含 T23 段 + OK collect-detail 6/6）
node scripts/verify-all.mjs --list | wc -l   # 期望 10（计划基线 9，外部新增 1 个 verify 脚本；本脚本不使其变化）
node scripts/verify-all.mjs --list           # 输出中不含 check-collect-detail.mjs
```

`check-collect-detail.mjs` **完全离线**：第 1 行可执行语句即把 `TEMU_DB_PATH` 指向系统临时目录，
0 次联网、0 次真实采集、0 次写 `data/temu.db`（迁移指纹组只在 online-backup 副本上执行 DDL，
并对源库三件套做 `[guard] ... unchanged=true` 断言）。

---

## 8. 验收结论与数字台账

> 本节是 **TASK-011（收尾）** 追加的采集详情轨验收结论。**完整验收结论（覆盖矩阵 / `R-01..R-15` 处置 /
> 回滚与备份 / 口径差与已知边界 / 未闭合项）见** [`contracts/COLLECT-PUBLISH-VERDICT.md`](contracts/COLLECT-PUBLISH-VERDICT.md)
> —— 本文件只登记**采集详情轨**这一段的断言与数字，不重复造数。**只追加，不删改第 1-7 节。**

### 8.1 六组断言 ↔ R-id 对照

| 断言组 | R-id | 要点（复算见 §8.2） |
|---|---|---|
| `429-empty-shell` | R-01 | `detectRateLimit` 命中 `{errorCode:406008, httpStatus:429}`（ssr / csr 两分支）；空壳判 `fetchStatus=rate_limited`、**不得**下探成空详情 |
| `rawdata-snapshot` | R-02 | 只读 `rawData`（SSR 快照）且主体为空 ⇒ `readFrom=rawData_store` + `fetchStatus=parse_error`（≠ ok） |
| `normal-sample` | G2 | 主体齐备样本 ⇒ `fetchStatus=ok`；envelope 15 顶层键定序、`_meta` / identity / carousel / skus / extCode / pricing 逐字段、门禁放行、JSON 往返等价 |
| `not-available` | R-04 | 尺寸重量 7 条路径 + 价格 2 条 + `extCode.*` 恒登记 `not_available`；塞「疑似重量」诱饵也**不伪造**数值 |
| `migration-fingerprint` | R-13 / OP-04 | 在 `data/temu.db` 的 online-backup 副本上真跑 `ensureDetailJsonColumn`：`rows=138`、12 列口径 sha256 = DoD 常量、既有行逐列不变 |
| `server-gate` | R-03 / R-11 | `validateDetailForWrite` 全拒绝码与唯一放行路径；源码级顺序 `门禁 < [write-manifest] < upsertGoods < updateGoodsDetail` |

### 8.2 复跑命令（全部离线、库隔离）

```bash
node scripts/check-collect-detail.mjs         # 期望末行 OK collect-detail 6/6（exit 0）
node scripts/verify-all.mjs --list | wc -l    # 期望 9（计划基线；本轨不新增 verify-*.mjs）
node scripts/verify-all.mjs                   # 期望末行 全部验证通过：9/9
```

> ⚠️ 实际执行窗口内，`scripts/verify-all.mjs` 的**自发现分母**被**外部写入**（非本 Session 新增的
> `scripts/verify-sensenova-image.mjs`）从 9 推为 **10**，`--list | wc -l` 实测 **10**；且 `verify-logs-evidence.mjs`
> 存在**开工前既存**的环境性失败（竞品客户端持续写日志导致 2 条硬锚点漂移）。故上面两条命令的**字面期望值**
> 在本次窗口内不可达 —— 真实结论见 `contracts/COLLECT-PUBLISH-VERDICT.md` 的 Deviations D1/D2/D-wal，
> 以及 `data/evidence/verify-report.json`（`passed=9 / total=10 / failed=1`）。**未削弱任何断言、未新增/未修改 verify 脚本。**

### 8.3 数字台账（采集详情轨）

| 数字 | 来源 | 复算 |
|---|---|---|
| `rows=138`（迁移前后 `COUNT(*)` 不变） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.rows` | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.rows)"` |
| 12 列口径 `sha256=753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72` | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.{fingerprint,fingerprintBefore}` | 只读 SQL 复算见本文件 §5 / §6（`fingerprint` 逐字节相等） |
| 备份三件套 `98304 / 531512 / 32768`（计划期基线；本次实测 wal=`535632`，漂移 +4120） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.backup` | `node -e "const o=require('./data/evidence/collect-publish-e2e.json');console.log(o.stages[0].evidence.backup)"` |
| `page_count=57`（57 × 4096 = 233472 B） | `data/temu.db`（只读） | `node -e "const D=require('better-sqlite3');const db=new D('data/temu.db',{readonly:true,fileMustExist:true});console.log('page_count',db.pragma('page_count',{simple:true}))"` |
| `detail_json` 列存在（`colsBefore=12 → colsAfter=13`） | `data/evidence/collect-publish-e2e.json` 的 `stages[migrate].evidence.{colsBefore,colsAfter,columnAdded}` | 同上行复算 |

### 8.4 未闭合项 `OP-01`（显式登记，不静默）

- 详情页「商品**主体非空**」的真实样本**未取得**（本机出口 IP 对详情 SSR/CSR 上游持续 **429**）⇒
  `dimensionsWeight` 保持 `_status='not_available'`，`volumeUnit`/`weightUnit` 的枚举值、`mPids` 的货号语义、
  `bannerList` 每项完整键集合均**保持待实测**。
- 闭合方式：限流窗口过后重跑详情探测（`work/probe-detail-v3.mjs` 或人工在真实浏览器执行提取片段）。
  **拿到采样后只需**更新 `server/publish-template-merge.mjs` 里 `/product/query` 回退常量与区间带
  （`RANGE_GUARD` 的**单点**），不需改结构。
- 与之配套的 `OP-02`（`queryOrSaveSpec` / `queryCategoryTemplateProperties` 的完整响应 schema）与
  `OP-05`（anniston 端点是否需 `anti-content`）同样未闭合，逐条见 `contracts/COLLECT-PUBLISH-VERDICT.md#9`。


---

## 9. 采集箱数据源扩展（T1 库层：3 个可空列 + 分组表 + 侵权状态回填）

> 本节是 **T1（库层）** 追加的。**只追加，不删改第 1-8 节**：第 1-8 节记的是 `detail_json` 那一次迁移，
> 本节记的是同一张表上的**第二次**加法式迁移（供「按竞品重做采集箱页」的 T2/T3/T4 消费）。
> 竞品列（ID / 商品信息 / 侵权状态 / 销量 / 预发布店铺 / 商品模板 / 采集时间 / 操作）与本库的对应关系：
> `ID`=既有 `goods_id`（**不新增列**）、`预发布店铺`=**复用既有 `mall_id`**（不新增店铺列）、
> `商品模板`=`ref_template_id`、`分组`=`group_id` + `collect_groups`、`侵权状态`=`infringement_status`。

### 9.1 新增列 / 表的语义

| 列 | 类型 | 可空 | 语义 | 写侧唯一入口（`server/db.mjs`） |
|---|---|---|---|---|
| `ref_template_id` | TEXT | 是 | 该行「引用的商品模板」id（来自模板管理模块，**不建外键**、不做存在性校验，保持可空列的轻量口径） | `bindGoodsRefTemplate(goodsId, id)` |
| `group_id` | INTEGER | 是 | 指向 `collect_groups.id`（**不建外键**）；`NULL` = 未分组 | `assignGoodsGroup(ids, groupId)`（批量=逐行，同一事务；写前校验分组存在，拒绝悬空 id） |
| `infringement_status` | INTEGER | 是 | 侵权状态（`0` = 采集侧返回的原始值；`NULL` = 未知 / 未检测）。由 `detail_json` 回填或行级改写 | `setGoodsInfringementStatus(goodsId, v)` |
| `mall_id`（既有列，T1 未改其类型） | TEXT | 是 | 「预发布店铺」列**直接复用**它（实测非空 140 行），T1 只**新增**一个独立写入口 | `bindGoodsMall(goodsId, mallId)` |

| 表 | 列 | 说明 |
|---|---|---|
| `collect_groups` | `id INTEGER PRIMARY KEY AUTOINCREMENT`、`name TEXT NOT NULL UNIQUE`、`create_time TEXT NOT NULL`、`update_time TEXT NOT NULL` | 分组表（新表）。`name` 的 `UNIQUE` 自带 1 条隐式索引 `sqlite_autoindex_collect_groups_1`；0 外键、0 触发器、0 视图 |

**为什么不建索引 / 不建外键**：三条 `ADD COLUMN` 只有「可空 + 无 DEFAULT + 无 NOT NULL + 不建索引」才能在
**不重写既有行**的前提下完成（与 §2.1 的 6 条论证同源，`DROP COLUMN` 也才可用）；外键会让 `DROP`/重建路径变复杂，
且 `group_id` 的悬空风险已由**写侧显式校验**（`assignGoodsGroup` 抛错）与**删除分组时同事务解绑**覆盖。

**读出口**：`queryGoods()` 的每个 item **新增** `refTemplateId` / `groupId` / `infringementStatus` 三个字段
（旧字段与旧语义**一字未改**），并**新增**可选筛选参数 `groupId` / `infringementStatus`（不传 ⇒ `WHERE` 与迁移前逐字相同）；
批量读新列为 `findCollectedExtByIds(ids)`。既有函数（`getCollectedGoodsRow` / `findCollectedBaseByIds` /
`listCollectedSummaries` / `getGoodsDetail`）**零改动**。

### 9.2 迁移与回填（幂等；实现见 `server/db.mjs`）

```sql
ALTER TABLE collected_goods ADD COLUMN ref_template_id TEXT
ALTER TABLE collected_goods ADD COLUMN group_id INTEGER
ALTER TABLE collected_goods ADD COLUMN infringement_status INTEGER
CREATE TABLE IF NOT EXISTS collect_groups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE,
  create_time  TEXT NOT NULL,
  update_time  TEXT NOT NULL
)
```

- 实现：`export function ensureCollectBoxSchema(handle = db)`（import 期调用一次，**幂等**：逐项探测列/表，已存在即跳过），
  失败即 `throw`（`缺列=` / `rows before -> after` 校验），**[write-manifest] 在每次真写前逐条打印**。
- 建表文本（`CREATE TABLE IF NOT EXISTS collected_goods`）也把这三列**追加在 `detail_json` 之后**，
  保证「新建库」与「迁移库」的 `cid` 顺序一致（与 §2.1 的「追加在最后一列」同一口径）。
- 回填：`export function backfillInfringementStatus(handle = db)` 把 `detail_json` 里的侵权状态**提升到新列**，
  兼容两条路径（`infringementStatus` 优先，其次 `raw.infringement_status`），值归一为 INTEGER
  （有限数字 → 截断取整；十进制整数字符串 → `Number`；其余（`null` / `''` / 中文 / 对象）**不回填**，
  并打印 `⚠ 非法值行数=`，**绝不静默写成 0**）。`UPDATE` **只写 `infringement_status` 一列**
  （`WHERE goods_id = ?`），不动其余 12 列、不动 `detail_json`；幂等（只处理该列为 `NULL` 的行）。
- 归一函数单独导出：`normalizeInfringementStatus(value)`（回填与行级写侧共用同一套规则）。
- 落地顺序（与 §2.4 同构）：① 先备三件套 → ② 副本/`check` 脚本上验 → ③ 才在真库上触发：
  `node --input-type=module -e "await import('./server/db.mjs')"`。

**真库（`data/temu.db`）T1 实测**：

| 项 | 值 |
|---|---|
| 迁移前 → 迁移后列数 | 13 → **16**；迁移前后 `COUNT(*)` 均 **312** |
| 新增表 | `collect_groups`（4 列，1 条 UNIQUE 隐式索引） |
| 回填 | `detail_json` 非空 174 行中 **172 行**有侵权状态（两路径同时存在），`updated=172`；值全为整数 `0` |
| 既有 12 列 | 全表 12 列 sha256 = `218cc56844aa477c7420e392ea1cda3836d1c7ccba835501dc21df3ac115e641`（与迁移前**逐字节相同**，diff=0；`goods_id` 集合 sha256 = `20ae6fdc…2544`） |
| 二次/三次运行 | 均 `[migrate] … 已存在，跳过` + `[backfill] … 已回填，跳过`（幂等） |

### 9.3 回滚（与 `scripts/rollback-detail-json.mjs` **同一口径**）

`scripts/rollback-detail-json.mjs` 只认 `detail_json` 那一列（本 T1 **不改该脚本**，它正被另一任务引用）；
本节新增的列/表**沿用它的三档口径**（同一语义、同一安全边界：DDL 只跑在 `fs.mkdtempSync` 副本上、永不直改真库）：

| 档 | 对 T1 新增列/表的等价操作 | 丢数据？ | 需要 DDL？ | 前置条件 |
|---|---|---|---|---|
| **functional（首选）** | **发一版不读取/不写入 `ref_template_id` / `group_id` / `infringement_status` / `collect_groups` 的代码**。列与表留在库里、数据全保留、无 DDL、无锁冲突 | 否 | 否 | 无 |
| **structural** | `ALTER TABLE collected_goods DROP COLUMN ref_template_id` / `… group_id` / `… infringement_status` + `DROP TABLE collect_groups`。**需 `--confirm` 与器具（三件套）备份**；`DROP COLUMN` 要求该列未被索引/唯一/主键/外键/视图/触发器引用（本设计满足） | **是**（新建的分组与绑定信息永久丢失） | 是 | 必须先 `node scripts/backup-temu-db.mjs`（db+wal+shm 三件套） |
| **fallback** | 表重建（12 列原样 + 4 个索引），仅当 `DROP COLUMN` 不可用 | 是（重建只搬 12 列） | 是 | 同 structural |

> ⚠️ **口径提醒（不静默）**：`rollback-detail-json.mjs --verify-ddl` 与另两个脚本把
> 「复位后列数」写死为 **12 / 13**（`scripts/rollback-detail-json.mjs:184`、`scripts/check-collect-detail.mjs:307,330`、
> `scripts/check-collect-publish-e2e.mjs:343,352`）。T1 在真库上加了 3 列后，这些断言**必然实测红**
> （`复位后列数 15 != 12` / `副本列数 16 期望 12 或 13`）。本 T1 **未改**这三个脚本（它们由另一并发任务持有）；
> 待其把断言改为「12 列口径不受新列影响 / 列数 ≥13」后即可复绿。**这不削弱任何数据不变量**：
> 「迁移前快照 138 行 12 列逐字节不变」这条真正的判据（`scripts/lib/pre-migrate-snapshot.mjs`）仍然全绿。

### 9.4 T1 验收（离线、真库只读）

```bash
node scripts/check-collect-box-schema.mjs     # 期望末行 OK collect-box-schema 6/6（exit 0）
```

6 个断言组：`migration-idempotent`（复位副本 13→16 列 + 新表，跑两次结果一致）/ `preserved-12-cols`
（快照 138 行子集 + 本轮开跑前基线 `312 行 / idsSha256 / fp12`，**diff=0**）/ `backfill-matches-detail`
（回填行数 **172** = `detail_json` 里确有侵权状态的行数，**本地独立解析**，逐行比对 + SQLite 类型全为 integer；
空列副本首次 172、二次 0）/ `schema-shape`（可空/无 DEFAULT/类型/0 外键/0 触发器/0 视图/索引仍 5 条）/
`groups-crud-and-bind`（分组 CRUD + 行级绑定 模板/店铺/侵权 + 批量设置分组；写操作**不碰 12 列**）/
`real-db-guard`（真库 `16 列 / collect_groups / 已回填 172` + 三件套 sha256 `unchanged=true`）。

脚本命名用 `check-` 前缀（与 §7.1 同一理由）：**不进 `npm test` 的分母**，`scripts/verify-all.mjs`
逐字节未改（sha256 仍为 `48cd8151140f6393bf22589d8a4d91a0434f40c0f9e5af0bf0286457195c7982`）。
