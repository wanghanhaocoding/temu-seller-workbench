/**
 * step 5 business-test 的共享测试底座（只读 + 不联网 + 零新依赖）
 *
 * 为什么放在 `scripts/autotest/` 而不是 `scripts/verify-*.mjs`：
 *   `scripts/verify-all.mjs`（= `npm test`）会**自动发现** `scripts/verify-*.mjs`，
 *   新增一个 verify- 脚本会把 npm test 从 9/9 变成 10/10 —— 与本步最高优先级硬约束
 *   「npm test 必须仍 9/9 全绿」冲突。上一轮的 scripts/probe-fix-4b-high.mjs 出于同一
 *   理由使用了 `probe-` 前缀（见其文件头「为什么放在这里」），本套件沿用同一约定：
 *   子目录 `scripts/autotest/` 不在 `readdirSync('scripts')` 的匹配面上 → npm test 不变。
 *   业务验收套件由 `node scripts/autotest/run-all.mjs` 单入口驱动（一个入口，不是平行体系）。
 *
 * 约定（对齐仓库既有验证风格，见 scripts/verify-new-tasks.mjs）：
 *   · 每个 suite = 一个子进程，`run-all.mjs` 给每个 suite 独立的 TEMU_DB_PATH（临时库隔离，
 *     真实库 data/my-products.db 永不被写）；
 *   · 每个 suite 自包含 startTask/桩 client（本地、确定性、无需登录态、无需网络）；
 *   · suite 末行输出 `AUTOTEST-RESULT <json>`，run-all 据此聚合。
 *
 * 硬约束（本步）：不联网、不真实登录、不碰 Temu 平台、不写真实商品库、不改既有断言、不新增
 * verify- 脚本。
 *
 * ⚠️ 表述收窄（fix 步 5b-fix-test-evidence 修正，**取代**旧措辞「不设 options.allowFixtureRealWrite
 * 去跑真实写」）：L2 的 AT-L2-09（l2-business.mjs:175）与 AT-L2-10（l2-business.mjs:192）**确实**以
 * `dryRun:false` + `options[ALLOW_FIXTURE_REAL_WRITE]:true` 驱动真实引擎，并把 3 张图落到 tmpdir。
 * 这是裁定A 允许的**唯一**用途（显式 opt-in 自检模式），不写真实商品库、不发任何 Temu 请求。
 * 因此准确边界是：**零 Temu 网络请求 + 不写真实商品库 data/my-products.db**，而不是「零真实写入」。
 *
 * 另一条同口径的边界（原报告「不碰 data/」不严格成立）：L3 会 spawn server/api-server.mjs，其
 * import 期经 server/db.mjs:13-18 打开真实 data/temu.db（该文件**硬编码**、不认 TEMU_DB_PATH），
 * 并在令牌缺失/过短时写入 data/api-token.txt（server/api-server.mjs:122-135；本次未触发）。
 * data/my-products.db（真实商品库）不受影响：AT-L2-16 在 L2 时刻抽查，run-all.mjs 另在 L0–L3
 * 全部跑完后重新取样对比（见 run-all.mjs 的 real_db_integrity）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 仓库根（scripts/autotest/ → ../..） */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * 库隔离：把 TEMU_DB_PATH 指到系统临时目录。
 * **必须在 import server/*.mjs 之前调用**（server/product-db.mjs 在导入期就建表）。
 */
export function isolateDb(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `autotest-${tag}-`));
  process.env.TEMU_DB_PATH = path.join(dir, 'autotest.db');
  return dir;
}

export function fileText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** 命中该正则的**行数**（等价 `grep -c`；无命中返回 0） */
export function grepCount(rel, re) {
  return fileText(rel).split('\n').filter((l) => re.test(l)).length;
}

/** 命中该正则的**次数**（全局、每行可多次） */
export function matchCount(rel, re) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  return (fileText(rel).match(g) ?? []).length;
}

/** 只读检查收集器：把断言结果收成可聚合的结构 */
export function collector(layer) {
  const checks = [];
  const api = {
    layer,
    checks,
    /** @returns {boolean} 断言是否通过 */
    check(id, name, cond, detail = '', reqRef = null) {
      const ok = !!cond;
      checks.push({
        id,
        name,
        status: ok ? 'pass' : 'fail',
        detail: String(detail ?? '').slice(0, 500),
        req_ref: reqRef,
      });
      console.log(`  ${ok ? '✅' : '❌'} [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 220) : ''}`);
      return ok;
    },
    /**
     * 显式跳过（前置资源不存在 / 缺基准）——单列 status=skipped：
     * 既不计入 passed，也不冒充「自动通过」（替代旧的 `realSha === null ||` 真值短路写法）。
     * @returns {false} 永远返回 false，提醒调用方「这不是一次通过」
     */
    skip(id, name, detail = '', reqRef = null) {
      checks.push({ id, name, status: 'skipped', detail: String(detail ?? '').slice(0, 500), req_ref: reqRef });
      console.log(`  ⏭️  [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 220) : ''}（skipped）`);
      return false;
    },
    /** 打印聚合行并设置退出码 */
    emit(extra = {}) {
      const failed = checks.filter((c) => c.status === 'fail').length;
      const passed = checks.filter((c) => c.status === 'pass').length;
      const skipped = checks.filter((c) => c.status === 'skipped').length;
      const payload = {
        layer,
        total: checks.length,
        passed,
        failed,
        skipped,
        checks,
        ...extra,
      };
      console.log(`  ── ${layer}：${passed}/${checks.length - skipped} 通过${skipped ? `（${skipped} skipped，不计入通过率）` : ''}`);
      console.log('AUTOTEST-RESULT ' + JSON.stringify(payload));
      process.exitCode = failed ? 1 : 0;
      return payload;
    },
  };
  return api;
}

/** 等待引擎任务结束（引擎是单例 state，必须等 running=false 才能起下一个） */
export async function waitDone(getTaskStatus, timeoutMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    const st = getTaskStatus();
    if (!st.running) return st;
    if (Date.now() - t0 > timeoutMs) throw new Error('任务未在超时内结束');
    await new Promise((r) => setTimeout(r, 15));
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
