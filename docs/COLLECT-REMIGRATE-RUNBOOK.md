# 采集箱「删库 → 重迁移」Runbook

> **状态：待执行。** 本文只交付步骤与验收口径，**一行数据都还没动**。
> 用户 2026-11-22 裁定：「就这几天，等我发话」—— 看到这句之前不要执行任何 `--yes-write` / `DELETE`。
>
> **为什么要重迁移**：迁移链路曾原样拷贝竞品的 `origin_product_url`，而竞品插件的
> `product_url = location.origin + location.pathname` 会丢掉 `?goods_id=` 查询串
> （根因分析见 [`research/knowledge-base.md`](research/knowledge-base.md) §3.7）。
> 现该缺陷已在**导入侧**修好（`normalizeProductUrl`），但**存量 24455 行里只有修好的那 130 行
> 是新形态**，其余行是迁移时落的旧值。重迁移 = 用修好的链路整体重落一遍，让全库 URL 口径一致。
>
> **去重不需要靠重迁移来「对齐」**：去重键自始至终是本库 `goods_id` 主键，与竞品服务端是否还在无关
> （见 `FEATURES-OUR-TOOL.md` §10.1）。重迁移解决的是 URL 形态，不是去重。

---

## 0. 执行前必须确认的三件事

| # | 确认项 | 不满足时 |
|---|---|---|
| 1 | 淘金专用窗口开着、停在 `taojinchuhai.com` 页面（CDP 端口 9226） | `npm run cli -- taojin open`，或页面「打开淘金出海窗口登录一次」 |
| 2 | 后端跑的是**当前代码**（`node scripts/verify-server-fresh.mjs` 绿） | `npm run stop:app && npm run start:app` |
| 3 | `collect_publish_state` 里**没有** `source != 'imported'` 的行（即没有人工确认记录） | **停止**，先决定那些记录怎么保留——删了不可恢复 |

第 3 项的检查命令见 §2 步骤 1。**人工确认过的「已发布」记录删掉就没了**，这是本 runbook 唯一的不可逆风险点。

---

## 1. 前置：备份与基线固化

```bash
# 1.1 三件套备份（db + wal + shm，缺一件即 exit 1 —— WAL 里可能躺着已提交数据）
node scripts/backup-temu-db.mjs --out=data/.backups/pre-remigrate
```

记下末行打印的三个 sha256。**这是唯一回滚点。**

```bash
# 1.2 固化删除前基线（供 §4 逐项对比）
node scripts/remigrate-baseline.mjs
#   → 打印全量基线并写入 .pi-tmp/remigrate/baseline.json
#   → 只读打开 data/temu.db，绝不写库
```

**2026-11-22 实测基线**（重迁移前应仍是这组数；若已变，以你跑出来的为准）：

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

> `bare_goods_html = 0` 是因为存量 130 行已在 2026-11-22 被
> `scripts/backfill-collect-url.mjs` 修过。重迁移后它应**仍然是 0**（导入侧已修）。
>
> `non_collect_tables` 是**非采集表**的计数，纳入基线是为了举证「重迁移没碰账号/代理/钱包」。

---

## 2. 删除（精确到表，别整库删）

⚠ `data/temu.db` 里**采集箱表与账号/代理/钱包表混在一起**，`DROP DATABASE` 或删文件会一起毁掉。
只删下面四张采集表，且**必须保留 `collect_templates`**（那是你自己建的 15 个商品模板，不是迁移数据）。

```sql
-- 在 data/temu.db 上执行（建议先 .backup 再操作）
BEGIN;
DELETE FROM collect_publish_state;   -- 24156 行，全部 source='imported' 的迁移种子
DELETE FROM collected_goods;         -- 24455 行
DELETE FROM collect_log;             -- 0 行（留着无害，一并清干净）
DELETE FROM collect_groups;          -- 0 行（同上）
COMMIT;
-- collect_templates  ★不动★
```

删除后自检（应全为 0，且模板表仍 15 行）：

```bash
node scripts/remigrate-baseline.mjs
#   collected_goods / collect_publish_state / collect_log / collect_groups 必须全为 0
#   collect_templates 必须仍是 15（★这张表不在删除范围★）
```

---

## 3. 重迁移

```bash
# 3.1 先 dry-run（不写库）—— 看闭合断言与去重计划是否符合预期
node scripts/import-taojin-collect.mjs

# 3.2 真写（全量；page-size 用接口硬上限 100）
node scripts/import-taojin-collect.mjs --yes-write
```

脚本自己会做这些，**失败即中止**（exit 1），不会留半截数据：

- 反静默截断：HTTP 非 2xx / `code!==0` / 分页总量不闭合 / 页尾异常 → throw
- `[write-manifest]` 逐条 goods_id + 标题
- 写前/写后全表快照，举证「既有行一个字节都没动」
- 闭环算术：唯一 = 新增 + 跳过；收到 = 唯一 + 页内重复 + 无 product_id

### 3.3 如果服务端数据在抓取期间变大了

`唯一数 > count` 默认直接抛错（抓取期间有人新增）。确认是自己或同事正在采集导致，
加 `--tolerate-drift` 放行（会明确打印「运行中新增」及条数）。**别默认加这个 flag。**

### 3.4 断点续跑

重迁移是幂等的（`goods_id` 主键 upsert）：中途失败可以**原样重跑**，
已落库的行会被识别为「已存在跳过」，不会重复插入。
⚠ 前提是 URL 归一化已生效 —— 已带 `?goods_id=` 的 URL 会被原样返回，
不会二次改写 `url` 列（否则写后核证会因 url 变化而误中止）。

---

## 4. 验收口径（逐项对，全过才算完成）

| # | 检查项 | 期望 | 命令 / 依据 |
|---|---|---|---|
| A1 | `collected_goods` 行数 | = 竞品服务端 `published` + `failed` 计数（2026-11-22 为 **24156**） | `node scripts/remigrate-baseline.mjs` |
| A2 | `collect_publish_state` 分布 | `imported/published = 24145`、`imported/failed = 11`，**无其他 source** | 同上 |
| A3 | `url_shapes.bare_goods_html` | **0** | 同上 |
| A4 | `url_shapes.goods_html_with_id` | = 重迁移前竞品侧那群非 SEO 链接商品数（基线 130，可能变） | 同上 |
| A5 | `url_shapes.seo_g` + `other_or_empty` | 两者之和 = 总行 − A4 | 同上 |
| A6 | `detail_origin_bare` | **0** | 同上 |
| A7 | `collect_templates` | 仍 **15** 行、逐行未变 | 同上 |
| A8 | `non_collect_tables` | `accounts=1 / account_mall=1 / proxy=2 / wallet=1`，与基线逐一相等 | 同上 |
| A9 | 去重闭环算术 | 脚本末行 `唯一 = 新增 + 跳过` 成立 | 迁移脚本自身断言 |
| A10 | 幂等复跑 | 原样再跑一次 dry-run，`新增 = 0`、`跳过 = 全部` | §3.1 |

**一键对比**（把 §1.2 固化的基线当期望值，逐键 diff，退出码 0=一致）：

```bash
node scripts/remigrate-baseline.mjs --expect=.pi-tmp/remigrate/baseline.json
```

> A1–A8 全部可由这一条命令判定；A3/A6/A7/A8 是与基线**必须相等**的项，
> A1/A2/A4/A5 允许因竞品服务端数据增长而变化（变了要在报告里写清新值与原因）。

### 4.1 回归（复用既有门禁，别重跑全仓套件）

```bash
node scripts/verify-taojin-collect-import.mjs   # 迁移纯逻辑（含 normalizeProductUrl）
node scripts/verify-collect-dedup.mjs           # 去重口径守卫
node scripts/check-collect-detail.mjs           # 采集详情轨（含迁移指纹）
node scripts/check-collect-publish-e2e.mjs      # 采集→发布 e2e（只在副本上跑，不动真库）
node scripts/verify-docs.mjs                    # 文档与代码一致
```

`fetchStatus` 分布**不在验收项里**：迁移链路不回传详情（那是采集扩展的活），
所以 `(null)` 占绝大多数是**预期**，不是缺陷。基线是 3 ok / 24314 null。

---

## 5. 回滚与失败止损

| 情况 | 处置 |
|---|---|
| §2 删完后发现 §0 第 3 项没查（有人工确认记录） | 停。从 §1.1 的备份三件套恢复 `data/temu.db`，把 `collect_publish_state` 单独导出来合并 |
| §3 真写中途失败 | 脚本已中止且未留半截数据；确认 §2 自检仍是 0 行后原样重跑（§3.4） |
| §3 写后核证报「既有行被改动」 | **不要重跑**。先看是哪几行：很可能是 URL 归一化与存量不一致 → 先跑 `node scripts/backfill-collect-url.mjs` 再重跑迁移 |
| §4 任一项不过 | 停在该项，把实测值与期望值一并记下来；不要「差不多就过」 |
| 一切不对 | 停掉后端（`npm run stop:app`），用 §1.1 备份三件套恢复，恢复后跑 §4.1 全套回归确认回到基线 |

**恢复方式**（三件套必须一起，缺 wal 会丢已提交数据）：

```bash
npm run stop:app
cp data/.backups/pre-remigrate/temu.db      data/temu.db
cp data/.backups/pre-remigrate/temu.db-wal  data/temu.db-wal
cp data/.backups/pre-remigrate/temu.db-shm  data/temu.db-shm
npm run start:app
```

---

## 6. 与「采集箱发布」的关系

重迁移**不解决**发布链的阻塞项。那些是另一条线，与本文无关：

- 采集箱发布的真执行阻塞在「本店模板商品 `parentSpecId=0`」（实测 14/14）与
  `alignTemplateKeys` 未下沉 `server/`，详见 `docs/contracts/COLLECT-PUBLISH-VERDICT.md` §8。
- 重迁移只会让「待发布」池子的 URL 变可用，**不会**让任何一行变成可发布状态。
