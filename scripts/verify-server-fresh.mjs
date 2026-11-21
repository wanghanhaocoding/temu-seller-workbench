#!/usr/bin/env node
/**
 * 后端新鲜度核对 —— 「跑着的服务是不是旧代码」
 *
 * 为什么需要：改完 `server/` 下的代码必须重启后端才生效（前端 Vite 有热更新，后端没有）。
 * 而 `scripts/verify-*.mjs` 大多是**自起子进程**跑新代码的，所以完全可能出现
 * 「自检全绿 + 你在跑的服务是旧代码」—— 本次开发里这个坑咬了两次：
 * 改完 panel 口径去实测，跑出来的还是旧口径，白白浪费一次真执行。
 *
 * 判据（就是人工核对的那两步，自动化）：
 *   1. 问在跑的服务要它的启动时刻（GET /api/health，免鉴权）
 *   2. 扫 server/ 下所有 .mjs 的最新 mtime
 *   3. mtime 比启动时刻新 → 代码改过但没重启 → 失败并给出重启命令
 *
 * 服务没在跑 → 跳过（没什么会过期，不算失败；CI 上本来就没有常驻服务）。
 *
 * 用法：node scripts/verify-server-fresh.mjs
 * 退出码：0 = 新鲜或没在跑；1 = 代码比进程新，需重启。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.LAUNCH_API_PORT ?? 8787);
const SERVER_DIR = path.join(ROOT, 'server');

/** 递归收集 .mjs 文件（server/ 下有子目录，如 pod-image/、cutout/） */
function walk(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

/** server/ 下最新的 .mjs mtime（不含 src/——那个 Vite 热更新，不需要重启） */
function newestServerFile() {
  let newest = null;
  for (const f of walk(SERVER_DIR)) {
    const m = fs.statSync(f).mtimeMs;
    if (newest === null || m > newest.ms) newest = { ms: m, file: path.relative(ROOT, f).replace(/\\/g, '/') };
  }
  return newest;
}

async function main() {
  let health = null;
  let reachable = false;
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(2000) });
    reachable = true;
    if (r.ok) health = await r.json();
  } catch { /* 没在跑 */ }

  const newest = newestServerFile();
  // 端口通但没有 /api/health → 跑着的是**旧到连这个端点都没有**的服务，那必然过期。
  // （该端点是随本检查一起加的；分不清「没起服务」和「起了旧服务」会把这情形漏掉。）
  if (reachable && !health?.startedAt) {
    console.error(`✗ 127.0.0.1:${PORT} 有服务在听，但它没有 /api/health —— 跑着的是**旧代码**：`);
    console.error(`    （该端点随本检查一起新增；server/ 最新文件：${newest ? newest.file : '无'}）`);
    console.error('');
    console.error('  重启：npm run stop:app && npm run start:app');
    process.exitCode = 1;
    return;
  }
  if (!health?.startedAt) {
    console.log(`后端新鲜度：没有在跑的后端（127.0.0.1:${PORT}），跳过`);
    console.log(`  （server/ 最新文件：${newest ? newest.file : '无'}）`);
    return;
  }
  if (!newest) {
    console.log('后端新鲜度：server/ 下没有 .mjs 文件？跳过');
    return;
  }

  const startedMs = Date.parse(health.startedAt);
  if (!Number.isFinite(startedMs)) {
    console.log(`后端新鲜度：服务回了无法解析的 startedAt（${JSON.stringify(health.startedAt)}），跳过`);
    return;
  }

  const diffSec = Math.round((newest.ms - startedMs) / 1000);
  if (diffSec <= 0) {
    console.log(`✓ 后端是新鲜的（启动于 ${health.startedAt}，最新代码 ${newest.file} 早于它 ${-diffSec}s）`);
    return;
  }

  console.error(`✗ 后端代码比进程新 ${diffSec}s —— 你在跑的服务是**旧代码**：`);
  console.error(`    最新改动：${newest.file}`);
  console.error(`    进程启动：${health.startedAt}（pid ${health.pid}）`);
  console.error('');
  console.error('  改完 server/ 必须重启才生效（前端 Vite 有热更新，后端没有）。自检脚本是自起');
  console.error('  子进程跑新代码的，所以「自检全绿」和「服务是旧的」可以同时成立 —— 这就是本检查存在的原因。');
  console.error('');
  console.error('  重启：npm run stop:app && npm run start:app');
  process.exitCode = 1;
}

main().catch((e) => {
  console.error('后端新鲜度检查异常：', e?.message ?? e);
  process.exitCode = 1;
});
