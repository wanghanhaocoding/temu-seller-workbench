# 采集箱「删库 → 重迁移」Runbook

> **状态：待执行，需要老板重新决定还做不做。** 本文只交付步骤与验收口径，**一行数据都还没动**。
> 用户 2026-11-22 裁定：「就这几天，等我发话」—— 看到这句之前不要执行任何 `--yes-write` / `DELETE`。
>
> **2026-11-28 复核改了两件大事**（详见 §0.1）：
> 1. **URL 这个理由已经不成立**：全库已没有缺 `goods_id` 的链接，重迁移不会让任何一行的 URL 变样。
> 2. **原来的删除范围会毁掉 299 行重迁移补不回来的数据**（自采行 + 早期导入行），已改成**精确到行**。
>
> **去重不需要靠重迁移来「对齐」**：去重键自始至终是本库 `goods_id` 主键，与竞品服务端是否还在无关
> （见 `FEATURES-OUR-TOOL.md` §10.1）。

---

## 0. 为什么当初要重迁移（2026-11-22 的理由）

迁移链路曾原样拷贝竞品的 `origin_product_url`，而竞品插件的
`product_url = location.origin + location.pathname` 会丢掉 `?goods_id=` 查询串
（根因分析见 [`research/knowledge-base.md`](research/knowledge-base.md) §3.7）。
该缺陷已在**导入侧**修好（`normalizeProductUrl`），存量的 130 行光秃秃 `goods.html`
也已在 2026-11-22 由 `scripts/backfill-collect-url.mjs` 补好。当时的设想是：用修好的链路整体重落一遍，让全库 URL 口径一致。

### 0.1 2026-11-28 复核（只读查 `data/temu.db`）

**① URL 口径其实已经一致，重迁移不会改变任何 URL。**

| URL 形态 | 行数 | 说明 |
|---|---|---|
| 光秃秃 `goods.html`（缺 `goods_id`） | **0** | 11-22 已回填 |
| `goods.html?goods_id=…` | 130 | 就是回填好的那 130 行 |
| SEO 链接 `…-g-<id>.html` | 24184 | **24184/24184 条链接里的 ID 与本行 `goods_id` 完全一致**，可直接用 |
| 其他 / 空 | 141 | **全部是自采行**（带 `?_oak…` 查询串的 SEO 链接等），与迁移无关 |

`normalizeProductUrl` 只改「`/goods.html` 且没带 `goods_id`」这一种形态，其余原样返回；
所以重迁移后这四个数应当**完全不变**（§4 的 A3/A4 本来就这么写）。
**结论：按 URL 这条理由，现在已经没有必要重迁移。** 还要不要做，请老板定；如果另有理由（比如想刷新竞品侧的新数据），按下文执行。

**② 采集箱里不全是迁移数据，原删除范围（整表 `DELETE`）会误删。**

| 分组 | 判定条件 | 行数 | 带发布状态 | 重迁移能补回来吗 |
|---|---|---|---|---|
| 迁移·页签行 | `keyword='taojin-import'` 且 `detail_json.taojinTab` 非空 | **24142** | 24142（published 24131 / failed 11） | **能**（来自「已发布」「发布失败」两个页签） |
| 迁移·早期行 | `keyword='taojin-import'` 且 `detail_json.taojinTab` 为空 | 172 | 0 | **不能**：2026-10-31 的早期导入，`is_publish=0`，不在这两个页签里 |
| 自采行 | `keyword<>'taojin-import'` | 141 | 14（`imported/published`，W3 迁移时打上的） | **不能**：是自己用扩展采的；其中 3 行已采到详情（`fetchStatus=ok`） |
| 合计 | | 24455 | 24156 | |

整表删再重迁移，会净丢 **141 + 172 − 14 = 299** 行，另外 14 行自采商品会被改写成迁移行。
所以 §2 改成**只删「迁移·页签行」及其发布状态**，其余 313 行原样保留。

**③ 其他现状**

- `collect_publish_state` 里 `source` **全部**是 `imported`，没有人工确认记录（§1 第 3 项满足）。
- `collect_log` / `collect_groups` 都是 0 行；它们不是迁移数据，**不再列入删除范围**（以后有了分组，删了就没了）。
- `products` 表没有引用任何采集行；`collect_templates` 仍是 15 行。
- 后端**不是**当前代码：`node scripts/verify-server-fresh.mjs` 退出码 1（§1 第 2 项**当前不满足**，执行前要重启）。

---

## 1. 执行前必须确认的四件事

| # | 确认项 | 不满足时 |
|---|---|---|
| 1 | 淘金专用窗口开着、停在 `taojinchuhai.com` 页面（CDP 端口 9226） | `npm run cli -- taojin open`，或页面「打开淘金出海窗口登录一次」 |
| 2 | 后端跑的是**当前代码**（`node scripts/verify-server-fresh.mjs` 绿） | `npm run stop:app && npm run start:app`（会打断自动拉单 / 自动抠图，挑空闲时做） |
| 3 | `collect_publish_state` 里**没有** `source != 'imported'` 的行（即没有人工确认记录） | **停止**，先决定那些记录怎么保留——删了不可恢复 |
| 4 | 三个分组的行数与 §0.1 ② 一致（或你清楚差在哪） | 停下来先查新增行是哪来的，别带着不明数据删 |

第 3、4 项的检查命令见 §2 步骤 2.1。执行期间**别用浏览器扩展采集、别在采集箱里操作**，免得新行混进来。

---

## 2. 前置：备份与基线固化

```bash
# 2.0 三件套备份（db + wal + shm，缺一件即 exit 1 —— WAL 里可能躺着已提交数据）
node scripts/backup-temu-db.mjs --out=data/.backups/pre-remigrate
```

记下末行打印的三个 sha256。**这是唯一回滚点。**

```bash
# 2.1 固化删除前基线（供 §5 逐项对比）
node scripts/remigrate-baseline.mjs
#   → 打印全量基线并写入 .pi-tmp/remigrate/baseline.json
#   → 只读打开 data/temu.db，绝不写库
```

**2026-11-28 实测基线**（与 11-22 逐项相同；执行时若已变，以你跑出来的为准）：

```json
{
  "collected_goods": 24455,
  "collect_publish_state": 24156,
  "collect_templates": 15,
  "collect_log": 0,
  "collect_groups": 0,
  "publish_state_by_source": [
    { "source": "imported", "state": "failed",    "n": 11 },
    { "source": "imported", "state": "published", "n": 24145 }
  ],
  "url_shapes": {
    "bare_goods_html": 0,
    "goods_html_with_id": 130,
    "seo_g": 24184,
    "other_or_empty": 141
  },
  "fetch_status": [ { "fs": "(null)", "n": 24314 }, { "fs": "ok", "n": 3 } ],
  "detail_origin_bare": 0,
  "ref_template_bound": 0,
  "non_collect_tables": { "accounts": 1, "account_mall": 1, "proxy": 2, "wallet": 1 }
}
```

> `non_collect_tables` 是**非采集表**的计数，纳入基线是为了举证「重迁移没碰账号/代理/钱包」。
> `fetch_status` 里那 3 个 `ok` 是**自采行**采到的详情，删除后、重迁移后都必须仍是 3。

分组行数核对（对应 §1 第 3、4 项，只读）：

```sql
-- 三个分组
SELECT CASE
         WHEN keyword <> 'taojin-import' THEN '自采行'
         WHEN json_extract(detail_json, '$.taojinTab') IS NULL THEN '迁移·早期行'
         ELSE '迁移·页签行' END AS grp,
       COUNT(*) AS n
FROM collected_goods GROUP BY grp;
-- 期望（11-28）：迁移·页签行 24142 / 迁移·早期行 172 / 自采行 141

-- 人工确认记录（必须为 0）
SELECT COUNT(*) FROM collect_publish_state WHERE source <> 'imported';
```

---

## 3. 删除（精确到行，别整表删、更别整库删）

⚠ `data/temu.db` 里**采集箱表与账号/代理/钱包表混在一起**，删文件会一起毁掉。
只删「迁移·页签行」和它们的发布状态；**自采行、早期导入行、`collect_templates`、`collect_log`、`collect_groups` 一律不动**。

```sql
-- 在 data/temu.db 上执行（§2.0 备份之后）
BEGIN;

-- ① 先删发布状态（子查询依赖 collected_goods，所以必须先删这张）
DELETE FROM collect_publish_state
WHERE source = 'imported'
  AND goods_id IN (
    SELECT goods_id FROM collected_goods
    WHERE keyword = 'taojin-import'
      AND json_extract(detail_json, '$.taojinTab') IS NOT NULL
  );
-- 期望影响 24142 行（= §2.1 的「迁移·页签行」数）

-- ② 再删商品行
DELETE FROM collected_goods
WHERE keyword = 'taojin-import'
  AND json_extract(detail_json, '$.taojinTab') IS NOT NULL;
-- 期望影响 24142 行

-- 两条的影响行数任何一条对不上 → ROLLBACK，不要 COMMIT
COMMIT;
```

> **2026-11-28 已在临时副本上演练过这两条 SQL**（`VACUUM INTO` 出的副本，源库 sha256 前后不变）：
> 删发布状态 24142、删商品 24142；剩 313 行商品、14 条状态（全是 `imported/published`）、模板 15；
> URL `bare=0 / with_id=0 / seo=172 / other=141`；`fetchStatus=ok` 仍是 3。与下表逐项一致。

删除后自检：

```bash
node scripts/remigrate-baseline.mjs --out=.pi-tmp/remigrate/after-delete.json
```

| 项 | 期望（按 11-28 基线） |
|---|---|
| `collected_goods` | **313**（= 172 早期行 + 141 自采行） |
| `collect_publish_state` | **14**（自采行身上那 14 条，全是 `imported/published`） |
| `collect_templates` | **15** |
| `collect_log` / `collect_groups` | 0 / 0（本来就是 0，没删） |
| `url_shapes` | `bare_goods_html=0`、`goods_html_with_id=0`、`seo_g=172`、`other_or_empty=141` |
| `fetch_status` | 仍含 `ok = 3` |
| `non_collect_tables` | 与基线逐一相等 |

---

## 4. 重迁移

```bash
# 4.1 先 dry-run（不写库）—— 看闭合断言与去重计划是否符合预期
node scripts/import-taojin-collect.mjs

# 4.2 真写（全量；page-size 用接口硬上限 100）
node scripts/import-taojin-collect.mjs --yes-write
```

**dry-run 预期**（竞品服务端数据没变的前提下）：两个页签合计唯一约 24156 个，
「将新增」约 **24142**，「已存在跳过」约 **14**（就是那 14 行自采商品，它们本来就在「已发布」页签里）。
早期导入的 172 行若出现在页签里，也会被计入「已存在跳过」。偏差要能说清来源再真写。

迁移脚本只给**新增**的行写发布状态，所以保留下来的 14 条状态不会被覆盖或重复。

脚本自己会做这些，**失败即中止**（exit 1），不会留半截数据：

- 反静默截断：HTTP 非 2xx / `code!==0` / 分页总量不闭合 / 页尾异常 → throw
- `[write-manifest]` 逐条 goods_id + 标题
- 写前/写后全表快照，举证「既有行一个字节都没动」（这一步同时证明保留的 313 行没被改）
- 闭环算术：唯一 = 新增 + 跳过；收到 = 唯一 + 页内重复 + 无 product_id

### 4.3 如果服务端数据在抓取期间变大了

`唯一数 > count` 默认直接抛错（抓取期间有人新增）。确认是自己或同事正在采集导致，
加 `--tolerate-drift` 放行（会明确打印「运行中新增」及条数）。**别默认加这个 flag。**

### 4.4 断点续跑

重迁移是幂等的（`goods_id` 主键 upsert）：中途失败可以**原样重跑**，
已落库的行会被识别为「已存在跳过」，不会重复插入。
⚠ 前提是 URL 归一化已生效 —— 已带 `?goods_id=` 的 URL 会被原样返回，
不会二次改写 `url` 列（否则写后核证会因 url 变化而误中止）。

---

## 5. 验收口径（逐项对，全过才算完成）

| # | 检查项 | 期望 | 命令 / 依据 |
|---|---|---|---|
| A1 | `collected_goods` 行数 | = 313 + 本次新增数（11-28 预计 313 + 24142 = **24455**） | `node scripts/remigrate-baseline.mjs` |
| A2 | `collect_publish_state` 分布 | `imported/published = 24145`、`imported/failed = 11`，**无其他 source** | 同上 |
| A3 | `url_shapes.bare_goods_html` | **0** | 同上 |
| A4 | `url_shapes.goods_html_with_id` | = 竞品侧非 SEO 链接商品数（基线 130，可能变） | 同上 |
| A5 | `url_shapes.seo_g` + `other_or_empty` | 两者之和 = 总行 − A4；`other_or_empty` 仍是 **141**（全是自采行） | 同上 |
| A6 | `detail_origin_bare` | **0** | 同上 |
| A7 | `collect_templates` | 仍 **15** 行、逐行未变 | 同上 |
| A8 | `non_collect_tables` | `accounts=1 / account_mall=1 / proxy=2 / wallet=1`，与基线逐一相等 | 同上 |
| A9 | 去重闭环算术 | 脚本末行 `唯一 = 新增 + 跳过` 成立 | 迁移脚本自身断言 |
| A10 | 幂等复跑 | 原样再跑一次 dry-run，`新增 = 0`、`跳过 = 全部` | §4.1 |
| A11 | 保留行未被改 | 自采行仍 141、早期导入行仍 172（§2.1 分组 SQL）；`fetch_status` 仍含 `ok = 3` | §2.1 + 迁移脚本写后快照 |

**一键对比**（把 §2.1 固化的基线当期望值，逐键 diff，退出码 0=一致）：

```bash
node scripts/remigrate-baseline.mjs --expect=.pi-tmp/remigrate/baseline.json
```

> A1–A8 全部可由这一条命令判定；A3/A6/A7/A8 是与基线**必须相等**的项，
> A1/A2/A4/A5 允许因竞品服务端数据增长而变化（变了要在报告里写清新值与原因）。
> 竞品数据没变时，重迁移后的基线应与删除前**逐键相同**——这正是 §0.1 说「URL 不会变」的直接证据。

### 5.1 回归（复用既有门禁，别重跑全仓套件）

```bash
node scripts/verify-taojin-collect-import.mjs   # 迁移纯逻辑（含 normalizeProductUrl）
node scripts/verify-collect-dedup.mjs           # 去重口径守卫
node scripts/check-collect-detail.mjs           # 采集详情轨（含迁移指纹）
node scripts/check-collect-publish-e2e.mjs      # 采集→发布 e2e（只在副本上跑，不动真库）
node scripts/verify-docs.mjs                    # 文档与代码一致
```

> 2026-11-28 `verify-docs.mjs` 已经是红的（API 文档漏了 17 条路由：抠图推送 / SKC 台账 / 换图案预设），
> 与本 runbook 无关；对比时看「不一致处数有没有变多」，别把旧红算到重迁移头上。

`fetchStatus` 分布**不在验收项里**（除了 A11 的那 3 个 `ok`）：迁移链路不回传详情（那是采集扩展的活），
所以 `(null)` 占绝大多数是**预期**，不是缺陷。基线是 3 ok / 24314 null。

---

## 6. 回滚与失败止损

| 情况 | 处置 |
|---|---|
| §3 删完后发现 §1 第 3/4 项没查（有人工确认记录 / 分组行数不对） | 停。从 §2.0 的备份三件套恢复 `data/temu.db`，查清后再来 |
| §3 某条 `DELETE` 影响行数与期望不符 | `ROLLBACK`，不要 `COMMIT`；回 §2.1 重新核分组 |
| §4 真写中途失败 | 脚本已中止且未留半截数据；确认 §3 自检仍成立后原样重跑（§4.4） |
| §4 写后核证报「既有行被改动」 | **不要重跑**。先看是哪几行：很可能是 URL 归一化与存量不一致 → 先跑 `node scripts/backfill-collect-url.mjs` 再重跑迁移 |
| §5 任一项不过 | 停在该项，把实测值与期望值一并记下来；不要「差不多就过」 |
| 一切不对 | 停掉后端（`npm run stop:app`），用 §2.0 备份三件套恢复，恢复后跑 §5.1 全套回归确认回到基线 |

**恢复方式**（三件套必须一起，缺 wal 会丢已提交数据）：

```bash
npm run stop:app
cp data/.backups/pre-remigrate/temu.db      data/temu.db
cp data/.backups/pre-remigrate/temu.db-wal  data/temu.db-wal
cp data/.backups/pre-remigrate/temu.db-shm  data/temu.db-shm
npm run start:app
```

---

## 7. 与「采集箱发布」的关系

重迁移**不解决**发布链的任何问题，两条线互不相干：

- 重迁移只会重落「迁移·页签行」，**不会**让任何一行变成可发布状态。
- 2026-11-27 发布弹窗新增了「发布方式」（只存草稿 / 正式发布），但**还没在平台上真发布过一个商品**。
  11-22 记录的阻塞项（本店模板商品 `parentSpecId=0`、`alignTemplateKeys` 未下沉 `server/`，
  见 `docs/contracts/COLLECT-PUBLISH-VERDICT.md` §8）11-28 没有重新核实，以该文档和实测为准。
