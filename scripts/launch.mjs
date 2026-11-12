#!/usr/bin/env node
/**
 * 统一启动入口（Windows 双击「启动.cmd」或命令行 `npm run start:app`）
 *
 * 只做「编排」，不改动任何既有代码路径与安全边界：
 *   1) 探测后端 8787 与前端 5173 是否已在监听
 *   2) 缺哪个就在新的控制台窗口里起哪个（两个都缺 → `npm run dev:all` 一条命令）
 *   3) 轮询到前后端都就绪后，用默认浏览器打开 http://localhost:5173
 *
 * 端口口径（实测，勿想当然）：
 *   · 后端只绑 `127.0.0.1`（安全边界，`server/api-server.mjs`）
 *   · 前端 Vite 只监听 IPv6 `[::1]` —— 用 `127.0.0.1:5173` 连不上，
 *     所以前端按 `::1` → `127.0.0.1` → `localhost` 顺序探测
 *
 * 用法：
 *   node scripts/launch.mjs             检查 → 启动 → 等待 → 开浏览器
 *   node scripts/launch.mjs --no-open   同上，但不自动开浏览器
 *   node scripts/launch.mjs --dry-run   只打印将要执行的命令，不启动、不等待
 *   node scripts/launch.mjs --check     只报告状态；退出码 0 = 两个都已就绪
 *
 * 环境变量（仅用于自检/换端口，日常不用设）：
 *   LAUNCH_API_PORT / LAUNCH_WEB_PORT
 */

import net from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 启动器日志单独一个前缀（launcher-*.log），否则会与后端进程写进同一个 app-*.log。
import { installLogger, logConfig, currentLogFile } from '../server/logger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const log = installLogger({ name: 'launcher' });

const API_PORT = Number(process.env.LAUNCH_API_PORT ?? 8787);
const WEB_PORT = Number(process.env.LAUNCH_WEB_PORT ?? 5173);
const API_HOSTS = ['127.0.0.1'];
/** Vite 实测只监听 [::1]，但顺序兜住 127.0.0.1 与 localhost 两种情形 */
const WEB_HOSTS = ['::1', '127.0.0.1', 'localhost'];
const WEB_URL = `http://localhost:${WEB_PORT}`;

const WAIT_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1000;
const PROBE_TIMEOUT_MS = 700;

const flags = new Set(process.argv.slice(2));
const noOpen = flags.has('--no-open');
const dryRun = flags.has('--dry-run');
const checkOnly = flags.has('--check');

/** 能在 timeoutMs 内连上 → 认为在监听 */
function probe(port, host, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const finish = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function anyListening(port, hosts) {
  for (const host of hosts) {
    if (await probe(port, host)) return true;
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 在新的控制台窗口里执行命令。
 * 刻意用 `cmd /k`（跑完不关窗）：服务日志要留在那个窗口里，出问题才看得到。
 * `chcp 65001` 是为了中文输出不乱码（与启动器自身同一套码页）。
 */
function spawnWindow(title, commandLine) {
  const comspec = process.env.ComSpec || 'cmd.exe';
  const child = spawn(comspec, ['/c', 'start', title, comspec, '/k', `chcp 65001>nul && ${commandLine}`], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

/** 决定「要起哪个」；返回 { label, windowTitle, commandLine } 或 null（都已就绪） */
function planStart({ apiUp, webUp }) {
  if (!apiUp && !webUp) {
    return { label: '后端 + 前端', windowTitle: 'Temu 工作台 · 服务', commandLine: 'npm run dev:all' };
  }
  if (!apiUp) {
    return { label: '仅后端', windowTitle: 'Temu 工作台 · 后端', commandLine: 'node server/api-server.mjs' };
  }
  if (!webUp) {
    return { label: '仅前端', windowTitle: 'Temu 工作台 · 前端', commandLine: `npx vite --port ${WEB_PORT} --strictPort` };
  }
  return null;
}

function openBrowser() {
  const comspec = process.env.ComSpec || 'cmd.exe';
  // 带标题写法 `start "标题" URL`：避免把 URL 当成窗口标题
  spawn(comspec, ['/c', 'start', 'Temu 工作台', WEB_URL], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref();
}

async function main() {
  console.log('Temu 卖家工作台 · 启动器');
  console.log(`仓库根目录：${ROOT}\n`);
  log.info(`启动器开始 · node ${process.version} pid=${process.pid} 参数=${process.argv.slice(2).join(' ') || '(无)'}`);
  log.info(`端口：后端 ${API_PORT} · 前端 ${WEB_PORT} · 日志：${logConfig().dir}`);

  const [apiUp, webUp] = await Promise.all([
    anyListening(API_PORT, API_HOSTS),
    anyListening(WEB_PORT, WEB_HOSTS),
  ]);

  console.log(`后端 127.0.0.1:${API_PORT}   ${apiUp ? '✓ 已在运行' : '✗ 未启动'}`);
  console.log(`前端 localhost:${WEB_PORT}   ${webUp ? '✓ 已在运行' : '✗ 未启动'}\n`);
  log.info(`探测结果：后端(127.0.0.1:${API_PORT})=${apiUp ? '在运行' : '未启动'} 前端(localhost:${WEB_PORT})=${webUp ? '在运行' : '未启动'}`);

  if (checkOnly) {
    process.exit(apiUp && webUp ? 0 : 1);
  }

  const plan = planStart({ apiUp, webUp });

  if (dryRun) {
    if (plan) {
      console.log('[dry-run] 将新开窗口执行：');
      console.log(`          窗口标题：${plan.windowTitle}`);
      console.log(`          命令：    ${plan.commandLine}`);
    } else {
      console.log('[dry-run] 两个服务都已在运行，无需启动。');
    }
    console.log(`[dry-run] 就绪后打开：${WEB_URL}`);
    return;
  }

  if (plan) {
    console.log(`→ 启动${plan.label}（新窗口：${plan.windowTitle}）`);
    log.info(`执行：${plan.commandLine}（窗口：${plan.windowTitle}）`);
    spawnWindow(plan.windowTitle, plan.commandLine);
  } else {
    console.log('→ 两个服务都已就绪，无需启动。');
    log.info('两个服务都已就绪，无需启动');
  }

  let ready = apiUp && webUp;
  if (!ready) {
    process.stdout.write('  等待就绪（最多 90 秒）');
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const [a, w] = await Promise.all([
        anyListening(API_PORT, API_HOSTS),
        anyListening(WEB_PORT, WEB_HOSTS),
      ]);
      if (a && w) { ready = true; break; }
      process.stdout.write('.');
    }
    console.log('');
  }

  if (!ready) {
    console.error('\n✗ 等待超时：90 秒内前后端仍未同时就绪。');
    console.error('  请查看刚打开的服务窗口里的报错，常见原因：');
    console.error('    · 端口被别的进程占用（后端 8787 / 前端 5173）');
    console.error('    · 依赖没装：在仓库根目录执行 npm install');
    log.error(`等待超时（${WAIT_TIMEOUT_MS / 1000}s）：后端=${plan ? '本次由启动器拉起' : '本就运行中'} 仍不就绪，详见服务窗口与后端 app-*.log`);
    console.error(`  日志：${currentLogFile()}`);
    process.exit(1);
  }

  console.log(`\n✓ 服务已就绪：${WEB_URL}`);
  log.info(`服务已就绪：${WEB_URL}`);

  if (!noOpen) {
    openBrowser();
    console.log('  已用默认浏览器打开。');
  } else {
    console.log('  （--no-open：未自动打开浏览器）');
  }

  // 日志位置主动告知：出问题时用户不需要去猜文件在哪
  console.log(`\n日志：${logConfig().dir}`);
  console.log('  启动器  launcher-YYYYMMDD.log');
  console.log('  后端    app-YYYYMMDD.log（报错看 app-error-YYYYMMDD.log）');
  log.info('启动器完成');
}

main().catch((e) => {
  console.error('启动器异常：', e?.message ?? e);
  log.error(`启动器异常：${e?.stack ?? e}`);
  process.exit(1);
});
