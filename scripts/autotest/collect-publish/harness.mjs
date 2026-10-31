/**
 * 「采集商品 → 发布到草稿」业务测试（Maestro step `5-business-test`，goal **G4**）的共享底座。
 *
 * 为什么放在 `scripts/autotest/collect-publish/` 而不是 `scripts/verify-*.mjs`：
 *   `scripts/verify-all.mjs`（= `npm test`）用 `readdirSync('scripts')` **自发现** `verify-*.mjs`
 *   （非递归），新增一个 verify- 脚本会把分母推高。本步硬约束：**不得新增 `scripts/verify-*.mjs`**、
 *   **不得修改 `scripts/verify-all.mjs`**（sha256 必须保持 48cd8151…7982）→ 本套件放在 scripts 的
 *   子目录里（子目录不在 readdirSync 的匹配面上），由单入口 `node scripts/autotest/collect-publish/run-all.mjs` 驱动。
 *
 * 本文件职责（只做底座，不做断言）：
 *   · 库隔离        `isolateDb()` → TEMU_DB_PATH 指向系统临时目录（**必须在 import 任何 server/*.mjs 之前调用**）
 *   · 真库只读副本  `copyRealCollectDb()` → better-sqlite3 的 backup API（能带上 WAL 里的最新行）→ 临时副本
 *   · 真库指纹      `realCollectFingerprint()` → 312 行逐行 sha256（写前/写后比对，举证原有行未变）
 *   · RED 探针入口  `load()` 支持 `AUTOTEST_SRC_DIR` 指向**被变异的 server/ 副本**（不碰生产源码）
 *   · stdout 捕获   `captureConsole()` → 断「真写前打印写入清单」的**顺序**（清单必须在 draft/add 之前）
 *   · 断言收集      `collector(layer)` → 末行 `AUTOTEST-RESULT <json>`，由 run-all.mjs 聚合
 *
 * 边界（不静默，逐条写清）：
 *   · 只到草稿：本套件任何路径都不得调用平台真上架端点（G4 硬约束）。
 *   · L1/L3 零外部网络（仅 127.0.0.1 隔离端口活体探针）；L2 是**真实**网络 + 真实 draft/save，
 *     其成败按实际执行结果记账（不得推断）。
 *   · 真库 `data/temu.db` 只被**只读**打开（副本用于一切写入路径）；`data/.backups/pre-migrate/` 不碰。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

/** 仓库根（scripts/autotest/collect-publish/ → ../../..） */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** 真实采集库（只读；312 行） */
export const REAL_COLLECT_DB = path.join(ROOT, 'data', 'temu.db');
/** RED 探针：被变异的 server/ 副本目录（不设 = 跑真实源码） */
export const SRC_OVERRIDE = process.env.AUTOTEST_SRC_DIR ? path.resolve(process.env.AUTOTEST_SRC_DIR) : null;

export const require_ = createRequire(path.join(ROOT, 'package.json'));

/**
 * 载入被测模块。`rel` 形如 `'server/publish-status.mjs'`（仓库相对路径）。
 * AUTOTEST_SRC_DIR 存在时从变异副本载入（文件名相同）→ 同一套断言可跑在变异体上（RED 证据）。
 */
export function load(rel) {
  const base = path.basename(rel);
  const abs = SRC_OVERRIDE ? path.join(SRC_OVERRIDE, base) : path.join(ROOT, rel);
  return import(pathToFileURL(abs).href);
}

export const absOf = (rel) => (SRC_OVERRIDE ? path.join(SRC_OVERRIDE, path.basename(rel)) : path.join(ROOT, rel));

export function readText(rel) {
  return fs.readFileSync(absOf(rel), 'utf8');
}

export const countMatches = (text, re) => (text.match(re) ?? []).length;

/** 库隔离：TEMU_DB_PATH → 系统临时目录。**必须在 import server/*.mjs 之前调用。** */
export function isolateDb(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `autotest-collect-publish-${tag}-`));
  const dbPath = path.join(dir, 'autotest.db');
  process.env.TEMU_DB_PATH = dbPath;
  return { dir, dbPath };
}

/**
 * 真实采集库 → 临时副本（只读源；用 backup API 以便把 WAL 里的最新行一起带过去）。
 * 为什么不用 fs.copyFileSync：真库处于 WAL 模式，最新写入在 `-wal` 里，只拷 `.db` 会漏行。
 * @returns {Promise<string>} 副本路径
 */
export async function copyRealCollectDb(destPath) {
  const Database = require_('better-sqlite3');
  const src = new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
  try {
    await src.backup(destPath);
  } finally {
    src.close();
  }
  return destPath;
}

/**
 * 真库行级指纹：`collected_goods` 全部行的 13 列逐行 sha256（detail_json 先单独取 sha256 再入指纹）。
 * 只读；用于「写前写后比对，举证原有行未变」。
 */
export function realCollectFingerprint() {
  const Database = require_('better-sqlite3');
  const db = new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT * FROM collected_goods ORDER BY goods_id').all();
    const h = crypto.createHash('sha256');
    for (const r of rows) {
      const detail = r.detail_json == null ? null : crypto.createHash('sha256').update(String(r.detail_json)).digest('hex');
      h.update(JSON.stringify([
        r.goods_id, r.title, r.en_title, r.image, r.price, r.sales, r.mall_id, r.url, r.tags,
        r.keyword, r.first_seen, r.last_seen, detail,
      ]));
      h.update('\n');
    }
    return { rows: rows.length, sha256: h.digest('hex'), realGoodsIds: rows.filter((r) => r.detail_json).map((r) => r.goods_id) };
  } finally {
    db.close();
  }
}

/** 只读打开真库（供只读查询断言，例如「两条实机行仍在真库里」） */
export function openRealCollectDbReadonly() {
  const Database = require_('better-sqlite3');
  return new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
}

/** 捕获 stdout（只拦 console.log；断言「写入清单打印在真写之前」的顺序） */
export function captureConsole() {
  const events = [];
  const orig = console.log;
  console.log = (...a) => {
    events.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  };
  return { events, restore() { console.log = orig; } };
}

/** 只读小工具：等任务/子进程之类 */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 断言收集器（与仓库既有验证风格一致，见 scripts/check-collect-publish-e2e.mjs 的 expect/段约定）：
 * 每层末行输出 `AUTOTEST-RESULT <json>`，run-all.mjs 据此聚合；skipped 既不计通过也不冒充自动通过。
 */
export function collector(layer) {
  const checks = [];
  const api = {
    layer,
    checks,
    /** @returns {boolean} 断言是否通过 */
    check(id, name, cond, detail = '', reqRef = null) {
      const ok = !!cond;
      checks.push({
        id, name, status: ok ? 'pass' : 'fail', detail: String(detail ?? '').slice(0, 800), req_ref: reqRef,
      });
      console.log(`  ${ok ? '✅' : '❌'} [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}`);
      return ok;
    },
    /** 显式跳过（前置资源不存在等）：单列 status=blocked，不计入通过率，也不冒充通过 */
    blocked(id, name, detail = '', reqRef = null) {
      checks.push({ id, name, status: 'blocked', detail: String(detail ?? '').slice(0, 1500), req_ref: reqRef });
      console.log(`  ⛔ [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}（blocked）`);
      return false;
    },
    skip(id, name, detail = '', reqRef = null) {
      checks.push({ id, name, status: 'skipped', detail: String(detail ?? '').slice(0, 800), req_ref: reqRef });
      console.log(`  ⏭️  [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}（skipped）`);
      return false;
    },
    /** 打印聚合行并设置退出码 */
    emit(extra = {}) {
      const failed = checks.filter((c) => c.status === 'fail').length;
      const passed = checks.filter((c) => c.status === 'pass').length;
      const blocked = checks.filter((c) => c.status === 'blocked').length;
      const skipped = checks.filter((c) => c.status === 'skipped').length;
      const payload = { layer, total: checks.length, passed, failed, blocked, skipped, checks, ...extra };
      console.log(`  ── ${layer}：passed=${passed} failed=${failed} blocked=${blocked} skipped=${skipped}（共 ${checks.length}）`);
      console.log('AUTOTEST-RESULT ' + JSON.stringify(payload));
      process.exitCode = failed ? 1 : 0;
      return payload;
    },
  };
  return api;
}
