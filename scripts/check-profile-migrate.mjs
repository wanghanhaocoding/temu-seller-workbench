#!/usr/bin/env node
/**
 * 登录态 profile 解耦迁移（FIX-PROFILE-DECOUPLE）—— 一次性 / 幂等 / **非破坏性**
 *
 * 背景：本工具历史上把 Chromium 登录态 profile 的默认路径指向**竞品数据目录**
 *   `C:/Users/wanghanhao/.temu-manage-client/userData/{7009,taojin,doubao}`。
 *   FIX-PROFILE-DECOUPLE 把这 7 处默认值改到本工具自己的根目录
 *   `C:/Users/wanghanhao/.temu-manager/userData/`，本脚本负责把**现有**登录态
 *   从旧目录**拷贝**（不是移动）到新目录，让新默认值仍能读到有效登录态。
 *
 * 为什么叫 check-*.mjs（不叫 verify-*.mjs）：
 *   `scripts/verify-all.mjs` 自发现 `/^verify-.*\.mjs$/`；用 `check-` 前缀可让本脚本
 *   **不改变 `npm test` 的分母**（现为 12，本脚本不使其变 13），符合 Session 硬约束
 *   「不得新增 `scripts/verify-*.mjs`」。
 *
 * 契约（四条，逐条可复算）：
 *   1. **幂等**：目标子目录不存在或为空 → 从旧目录整目录拷贝；已存在且非空 → 跳过并报告。
 *      重复运行不会重复拷贝，也不会覆盖已有内容（不传 force 语义）。
 *   2. **非破坏性**：**绝不删除/移动/修改源目录任何内容**。本脚本对源目录只做
 *      `readdir/stat/readFile`，全部写操作只落在目标根目录下。
 *   3. **写前清单**：每次真写前打印 `[write-manifest]`（文件数 / 字节数 / 目标路径 / 源路径）。
 *      传 `--dry-run` 时只打印清单不落盘。
 *   4. **可读性验证**：拷贝后用 `server/cookie-reader.mjs` 读**新目录**，报告能否解出
 *      非空的 Temu 域（agentseller.temu.com / seller.kuajingmaihuo.com / ads.temu.com）cookie。
 *      **只报告域名 / 条数**，绝不打印任何 cookie 明文，也绝不打印 Chromium masterKey。
 *
 * 失败口径：任何一步失败都显式 `ok:false` + 明确 reason（源缺失 / 关键文件未拷贝 /
 *   cookie 解不出来 / cookie 无 Temu 域），**不得静默**。
 *
 * 退出方式：`process.exitCode = 0|1`（不调 `process.exit()`，避免 stdout 走管道时末行被截断）。
 *   末行：全绿 `OK profile-migrate <n>/<m>`；否则 `❌ profile-migrate <n>/<m>`。
 *
 * 运行：node scripts/check-profile-migrate.mjs
 *       node scripts/check-profile-migrate.mjs --dry-run   # 只看写入清单，不落盘
 */

import fs from 'node:fs';
import path from 'node:path';
import { readProfileCookies, cookiesForHost } from '../server/cookie-reader.mjs';
import { COOKIE_HOSTS } from '../server/temu-base-url.mjs';

const DRY_RUN = process.argv.includes('--dry-run');

/** 旧（竞品）profile 根目录 —— 只读拷贝源；可用 env 覆盖便于异地复算 */
const OLD_ROOT = process.env.TEMU_OLD_PROFILE_ROOT
  ?? 'C:/Users/wanghanhao/.temu-manage-client/userData';
/** 新（本工具）profile 根目录 —— 与 7 处默认值的新取值同源 */
const NEW_ROOT = process.env.TEMU_NEW_PROFILE_ROOT
  ?? 'C:/Users/wanghanhao/.temu-manager/userData';

/** 要迁移的 profile 子目录（子目录名沿用旧名，不改其他逻辑） */
const PROFILES = [
  { id: '7009', checkTemuCookies: true },   // Temu 店铺登录态（cookie-reader 直接受益）
  { id: 'taojin', checkTemuCookies: false }, // 淘金出海：登录态在 localStorage，不走 cookie-reader
  { id: 'doubao', checkTemuCookies: false }, // 豆包：同上
];

/** 迁移后登录态可用的**关键文件**（相对 profile 根；存在则必须成功拷贝） */
const CRITICAL_REL = ['Local State', path.join('Default', 'Network', 'Cookies')];

/** 运行时痕迹：不拷贝（symlink/junction，copyFileSync 无法处理；Chromium 会自行重建） */
const SKIP_NAMES = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket']);

/**
 * 递归收集**普通文件**清单（跳过目录符号链接与运行时痕迹）。
 * @returns {{rel: string, size: number}[]}
 */
function walkFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_NAMES.has(e.name)) continue;
      const relPath = rel ? path.join(rel, e.name) : e.name;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;           // symlink/junction → 跳过（不可 copyFileSync）
      if (e.isDirectory()) walk(full, relPath);
      else if (e.isFile()) out.push({ rel: relPath, size: fs.statSync(full).size });
    }
  };
  walk(root, '');
  return out;
}

/** 目录是否存在且为空（不存在 → false） */
function isDirEmpty(dir) {
  return fs.existsSync(dir) && fs.readdirSync(dir).length === 0;
}

/**
 * 逐文件拷贝（保留目录结构）。单个文件失败**不中断**，记入 errors 由上层判定。
 * @returns {{rel: string, code: string}[]} 失败清单（不含敏感内容）
 */
function copyFiles(srcRoot, dstRoot, files) {
  const errors = [];
  fs.mkdirSync(dstRoot, { recursive: true });
  for (const f of files) {
    const dst = path.join(dstRoot, f.rel);
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(srcRoot, f.rel), dst);
    } catch (e) {
      errors.push({ rel: f.rel, code: e?.code ?? 'ERR' });
    }
  }
  return errors;
}

/**
 * 用 cookie-reader 读 profile，判定 Temu 域 cookie 是否非空。
 * **只统计域名与条数，绝不取值/打印明文。**
 */
function checkTemuCookies(profileDir) {
  const res = { ok: false, reason: null, hostCount: 0, cookieCount: 0, temuHosts: [], temuCookieCount: 0 };
  try {
    const all = readProfileCookies(profileDir); // host_key -> {name: value}
    const hosts = Object.keys(all);
    res.hostCount = hosts.length;
    res.cookieCount = hosts.reduce((n, h) => n + Object.keys(all[h]).length, 0);
    for (const name of Object.values(COOKIE_HOSTS)) {
      const n = Object.keys(cookiesForHost(all, name)).length;
      if (n > 0) { res.temuHosts.push({ host: name, count: n }); res.temuCookieCount += n; }
    }
    res.ok = res.temuCookieCount > 0;
    if (!res.ok) res.reason = '可解出 cookie，但不含任何 Temu 域（agentseller/seller.kuajingmaihuo/ads）cookie';
  } catch (e) {
    // 只透出可读原因；e.message 来自 cookie-reader，不含 cookie 明文 / masterKey。
    res.reason = String(e?.message ?? e);
  }
  return res;
}

const results = [];

for (const p of PROFILES) {
  const src = path.join(OLD_ROOT, p.id);
  const dst = path.join(NEW_ROOT, p.id);
  const r = {
    id: p.id, src, dst, action: null, ok: false, reason: null,
    srcFileCount: 0, srcBytes: 0, copiedFileCount: 0, copyErrors: [], dstFileCount: 0,
    criticalCopied: [], criticalMissing: [], cookies: null,
  };

  const srcExists = fs.existsSync(src);
  const dstExists = fs.existsSync(dst);
  const dstEmpty = isDirEmpty(dst);

  console.log(`\n── profile ${p.id} ─────────────────────────────`);
  console.log(`  源（只读）: ${src}${srcExists ? '' : '  [不存在]'}`);
  console.log(`  目标      : ${dst}${dstExists ? (dstEmpty ? '  [存在但为空]' : '  [已存在且非空]') : '  [不存在]'}`);

  if (srcExists && (dstEmpty || !dstExists)) {
    // ── 需要拷贝 ──
    r.action = DRY_RUN ? 'would-copy' : 'copy';
    const files = walkFiles(src);
    r.srcFileCount = files.length;
    r.srcBytes = files.reduce((a, b) => a + b.size, 0);

    console.log('[write-manifest] ────────────────────────────');
    console.log(`[write-manifest] 将拷贝 ${files.length} 个文件 / ${r.srcBytes} 字节`);
    console.log(`[write-manifest] 源(只读,绝不删除/修改) = ${src}`);
    console.log(`[write-manifest] 目标(写入)            = ${dst}`);
    console.log('[write-manifest] ────────────────────────────');

    if (DRY_RUN) {
      r.ok = true;
      r.copiedFileCount = 0;
      r.reason = 'dry-run：未落盘';
    } else {
      const errors = copyFiles(src, dst, files);
      r.copyErrors = errors;
      r.copiedFileCount = files.length - errors.length;

      // 关键文件校验
      for (const rel of CRITICAL_REL) {
        if (!fs.existsSync(path.join(src, rel))) continue; // 源本就无此文件 → 不要求
        if (fs.existsSync(path.join(dst, rel))) r.criticalCopied.push(rel);
        else r.criticalMissing.push(rel);
      }
      const copied = walkFiles(dst);
      r.dstFileCount = copied.length;
      r.ok = errors.length === 0 && r.criticalMissing.length === 0 && r.dstFileCount === r.srcFileCount;
      if (!r.ok) {
        r.reason = errors.length
          ? `${errors.length} 个文件拷贝失败（首个: ${errors[0].rel} / ${errors[0].code}）`
          : (r.criticalMissing.length
            ? `关键文件未拷贝成功: ${r.criticalMissing.join(', ')}`
            : `文件数不一致: 目标 ${r.dstFileCount} != 源 ${r.srcFileCount}`);
      } else {
        r.reason = '已拷贝';
      }
    }
  } else if (dstExists && !dstEmpty) {
    // ── 已存在 → 跳过（幂等） ──
    r.action = 'skip-existing';
    r.dstFileCount = walkFiles(dst).length;
    r.reason = '目标已存在且非空，跳过拷贝';
    r.ok = true;
    console.log(`  跳过：目标已存在且非空（${r.dstFileCount} 个文件），不覆盖、不重复拷贝。`);
  } else {
    // ── 源缺失且目标也不存在 → 显式失败 ──
    r.action = 'missing-both';
    r.reason = '源目录与目标目录都不存在，无可迁移内容';
    r.ok = false;
  }

  // ── 拷贝后/跳过后都做可读性验证（幂等重跑也能验证） ──
  if (p.checkTemuCookies && r.ok && !DRY_RUN && (r.copiedFileCount > 0 || r.action === 'skip-existing')) {
    r.cookies = checkTemuCookies(dst);
    if (!r.cookies.ok) { r.ok = false; r.reason = `登录态不可读: ${r.cookies.reason}`; }
  }

  // ── 报告 ──
  const c = r.cookies;
  if (r.action === 'skip-existing') {
    console.log(`  ${r.ok ? '✅' : '❌'} ${p.id} 复用现有目标 ${r.dstFileCount} 个文件${r.ok ? '' : ' — ' + r.reason}`);
  } else if (r.action === 'copy' && r.ok) {
    console.log(`  ✅ ${p.id} 拷贝完成：${r.copiedFileCount}/${r.srcFileCount} 个文件（${r.srcBytes} 字节）→ ${dst}`);
  } else if (r.action === 'would-copy') {
    console.log(`  ✅ ${p.id} dry-run 清单已打印（未落盘）`);
  } else {
    console.log(`  ❌ ${p.id} ${r.action} — ${r.reason}`);
  }
  if (c) {
    console.log(`     cookie 可读性：${c.ok ? '✅ 非空 Temu 域 cookie' : '❌ ' + c.reason}`);
    console.log(`       域名数=${c.hostCount} cookie 总数=${c.cookieCount} Temu 域 cookie=${c.temuCookieCount}`);
    for (const t of c.temuHosts) console.log(`       · ${t.host}  ${t.count} 条`);
  }

  results.push(r);
}

const okCount = results.filter((r) => r.ok).length;
const allOk = okCount === results.length;

console.log('\n=== 汇总 ===');
for (const r of results) {
  console.log(`  ${r.ok ? '✅' : '❌'} ${r.id.padEnd(6)} action=${r.action} ok=${r.ok}${r.reason ? '  ' + r.reason : ''}`);
}
console.log(`EVIDENCE_JSON=${JSON.stringify({ oldRoot: OLD_ROOT, newRoot: NEW_ROOT, dryRun: DRY_RUN, ok: allOk, okCount, total: results.length, profiles: results })}`);
console.log(`${allOk ? 'OK' : '❌'} profile-migrate ${okCount}/${results.length}`);
process.exitCode = allOk ? 0 : 1;
