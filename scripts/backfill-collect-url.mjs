#!/usr/bin/env node
/**
 * 存量修复：把竞品插件丢过查询串的 130 行商品 URL 补回可用形态
 *
 * 背景（缺陷来源，竞品源码实证）：
 *   淘金出海采集助手 1.0.3 的 content.js 里
 *     product_url: location.origin + location.pathname
 *   对 `https://www.temu.com/goods.html?goods_id=123` 这类**非 SEO 链接**，
 *   `location.pathname` 只剩 `/goods.html`，查询串里的 goods_id 被丢掉。
 *   迁移链路原样拷贝（toItem 曾写 `url: row.origin_product_url ?? ''`），
 *   于是本库有 130 行的 url 与 detail_json.originProductUrl 都是光秃秃的
 *   `https://www.temu.com/goods.html` —— 130 个不同商品共用一个 URL，
 *   且详情下发要靠 URL，这 130 行详情也采不了。
 *
 * 修法：复用 `server/taojin-collect-import.mjs` 的 `normalizeProductUrl`
 *   （与迁移链路**同一函数**，杜绝两边逻辑漂移），按 goods_id 补上 `?goods_id=`。
 *
 * 安全语义（一条都不能丢）：
 *   · 默认 dry-run，`--yes-write` 才真写
 *   · 写前全表快照 + 指纹，写后逐行举证「未受影响行一个字节都没动」
 *   · 只改 `url` 列与 detail_json 的顶层 `originProductUrl`；
 *     detail_json 里的 `raw`（竞品原始行）**逐字不动**
 *   · 目标行不是预期形态（裸 goods.html）就报错退出，不猜
 *
 * 用法：
 *   node scripts/backfill-collect-url.mjs                # dry-run
 *   node scripts/backfill-collect-url.mjs --yes-write    # 真写
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const Database = require('better-sqlite3');

const WRITE = process.argv.includes('--yes-write');
const DB_PATH = path.join(ROOT, 'data', 'temu.db');

/** 与迁移链路同一来源的归一化函数（不许在这里另写一套） */
const { normalizeProductUrl } = await import(pathToFileURL(
  path.join(ROOT, 'server', 'taojin-collect-import.mjs')).href);

/** 全列快照：用于「未受影响行逐字节未动」的举证 */
const COLS_ALL = ['goods_id', 'title', 'en_title', 'image', 'price', 'sales', 'mall_id', 'url', 'tags', 'keyword',
  'first_seen', 'last_seen', 'detail_json', 'ref_template_id', 'group_id', 'infringement_status'];

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function snapshot(db) {
  const rows = db.prepare(`SELECT ${COLS_ALL.join(',')} FROM collected_goods ORDER BY goods_id`).all();
  return new Map(rows.map((r) => [String(r.goods_id), JSON.stringify(r)]));
}

function main() {
  const db = new Database(DB_PATH);
  try {
    const pre = snapshot(db);
    const preFingerprint = sha256([...pre.values()].join('\n'));
    console.log(`[snap] 写前：collected_goods ${pre.size} 行（全 ${COLS_ALL.length} 列）指纹=${preFingerprint.slice(0, 16)}`);

    // ── 目标行：url 与 detail_json.originProductUrl 都是裸 goods.html ─────────
    const BARE = 'https://www.temu.com/goods.html';
    const targets = db.prepare(
      "SELECT goods_id, url, detail_json FROM collected_goods WHERE url = ?"
    ).all(BARE);
    console.log(`[scan] url = ${BARE} 的候选行：${targets.length}`);

    const plan = [];
    const reject = [];
    for (const r of targets) {
      const gid = String(r.goods_id);
      let det = null;
      try { det = r.detail_json ? JSON.parse(r.detail_json) : null; } catch (e) {
        reject.push(`${gid}: detail_json 解析失败（${e.message}）`);
        continue;
      }
      const opu = det?.originProductUrl ?? null;
      if (opu !== BARE) {
        reject.push(`${gid}: detail_json.originProductUrl=${JSON.stringify(opu)} 不是预期裸形态，跳过（不猜）`);
        continue;
      }
      const newUrl = normalizeProductUrl(BARE, gid);
      if (newUrl === BARE) {
        reject.push(`${gid}: normalizeProductUrl 未能补全（goods_id 非正整数？），跳过`);
        continue;
      }
      plan.push({ goodsId: gid, oldUrl: BARE, newUrl, detail: det });
    }

    if (reject.length) {
      console.log(`[scan] 非预期形态 ${reject.length} 行（不猜，逐条列出）：`);
      for (const x of reject) console.log('   - ' + x);
    }
    console.log(`[plan] 将修复 ${plan.length} 行`);

    if (!WRITE) {
      console.log('\n[dry-run] 未写库。加 --yes-write 才真写。样本：');
      for (const p of plan.slice(0, 3)) console.log(`   ${p.goodsId}: ${p.oldUrl}\n     → ${p.newUrl}`);
      return 0;
    }

    // ── 真写：只改 url 列 + detail_json 顶层 originProductUrl ────────────────
    const upd = db.prepare('UPDATE collected_goods SET url = ? WHERE goods_id = ?');
    const updDet = db.prepare('UPDATE collected_goods SET detail_json = ? WHERE goods_id = ?');
    const tx = db.transaction((rows) => {
      for (const p of rows) {
        // raw（竞品原始行）逐字不动，只改顶层投影
        p.detail.originProductUrl = p.newUrl;
        upd.run(p.newUrl, p.goodsId);
        updDet.run(JSON.stringify(p.detail), p.goodsId);
      }
    });
    tx(plan);
    console.log(`[write] 已更新 ${plan.length} 行（url 列 + detail_json.originProductUrl）`);

    // ── 写后核证 ─────────────────────────────────────────────────────────────
    const post = snapshot(db);
    const touched = new Set(plan.map((p) => p.goodsId));
    const changed = [...pre].filter(([k, v]) => post.get(k) !== v).map(([k]) => k);
    const missing = [...pre.keys()].filter((k) => !post.has(k));
    const unexpected = changed.filter((k) => !touched.has(k));
    const untouched = changed.filter((k) => touched.has(k));

    console.log('[verify] 写后核证');
    console.log(`    总行数：${post.size}（写前 ${pre.size}）`);
    console.log(`    缺失行：${missing.length}`);
    console.log(`    被改动行：${changed.length}（预期全部落在目标集内）`);
    console.log(`      · 目标集内（预期）：${untouched.length}`);
    console.log(`      · 目标集外（必须为 0）：${unexpected.length}`);

    let bad = 0;
    if (missing.length) { console.log('    ❌ 有行丢失：' + missing.slice(0, 5).join(',')); bad++; }
    if (unexpected.length) { console.log('    ❌ 有非目标行被改动：' + unexpected.slice(0, 5).join(',')); bad++; }
    if (untouched.length !== plan.length) { console.log(`    ❌ 目标行改动数 ${untouched.length} != 计划 ${plan.length}`); bad++; }

    // 逐行复核：url 已是补全形态、raw 未被碰、其余列未变
    const after = db.prepare(
      "SELECT goods_id, url, detail_json FROM collected_goods WHERE url LIKE '%goods.html?goods_id=%'"
    ).all();
    let rawOk = 0; let rawBad = 0; let otherColsOk = 0;
    for (const p of plan) {
      const now = post.get(p.goodsId);
      const before = pre.get(p.goodsId);
      const a = JSON.parse(now); const b = JSON.parse(before);
      if (a.url === p.newUrl && a.url !== b.url) otherColsOk++;
      const da = JSON.parse(a.detail_json); const db_ = JSON.parse(b.detail_json);
      if (JSON.stringify(da.raw) === JSON.stringify(db_.raw)) rawOk++; else rawBad++;
    }
    console.log(`    url 列已改为补全形态：${otherColsOk}/${plan.length}`);
    console.log(`    detail_json.raw 逐字未动：${rawOk}/${plan.length}（不一致 ${rawBad}）`);
    if (rawBad) bad++;
    if (otherColsOk !== plan.length) bad++;

    // 残留裸 URL（应为 0）
    const left = db.prepare('SELECT COUNT(*) n FROM collected_goods WHERE url = ?').get(BARE).n;
    console.log(`    残留裸 ${BARE}：${left} 行（预期 0）`);
    if (left !== 0) bad++;

    if (bad) {
      console.error(`\nFAIL backfill-collect-url：${bad} 项核证未过`);
      return 1;
    }
    console.log(`\nOK backfill-collect-url 修复 ${plan.length} 行｜未受影响行逐字节未动｜raw 未碰｜残留裸 URL 0`);
    return 0;
  } finally {
    db.close();
  }
}

process.exit(main());
