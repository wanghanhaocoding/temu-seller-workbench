#!/usr/bin/env node
/**
 * 停止由「启动.cmd / npm run start:app」起的服务（后端 8787、前端 5173），并关掉服务窗口。
 *
 * 安全设计（宁可少杀，不可错杀）：
 *   1) 按端口找到监听进程后，**先核对命令行身份**才结束：
 *        · 后端必须是 …api-server.mjs
 *        · 前端必须是 …vite…
 *      身份不符 → 拒绝结束该进程，并把它的真实命令行打印出来（让人自己判断）。
 *   2) 服务窗口只认启动器留下的**固定签名**：窗口命令行前缀 `chcp 65001>nul && `。
 *      因此不会误伤你在别的终端里自己起的进程。
 *   3) 先杀窗口进程（它们是父进程），再补杀端口监听者（兜住「不是启动器起的」那种）。
 *   4) `--dry-run` 只打印将要结束的进程，不真杀。
 *
 * 用法：
 *   node scripts/stop.mjs              停止后端 + 前端 + 服务窗口
 *   node scripts/stop.mjs --dry-run    只看会停哪些，不动手
 *
 * 环境变量：LAUNCH_API_PORT / LAUNCH_WEB_PORT（与 launch.mjs 保持一致，日常不用设）
 */

import { execFileSync } from 'node:child_process';
import net from 'node:net';

const API_PORT = Number(process.env.LAUNCH_API_PORT ?? 8787);
const WEB_PORT = Number(process.env.LAUNCH_WEB_PORT ?? 5173);
/** 启动器开服务窗口时写进命令行的固定前缀 —— 只认这个，避免误杀 */
const WINDOW_SIGNATURE = 'chcp 65001>nul && ';

/** 身份白名单：命令行必须命中才算「是我们自己的服务」 */
const IDENTITY = {
  api: { port: API_PORT, label: '后端', pattern: /api-server\.mjs/i },
  web: { port: WEB_PORT, label: '前端', pattern: /\bvite\b/i },
};

const SYS = process.env.SystemRoot || 'C:\\Windows';
const NETSTAT = `${SYS}\\System32\\netstat.exe`;
const TASKLIST = `${SYS}\\System32\\tasklist.exe`;
const TASKKILL = `${SYS}\\System32\\taskkill.exe`;
const POWERSHELL = `${SYS}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

const dryRun = process.argv.includes('--dry-run');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args) {
  // 显式接管 stderr：execFileSync 默认会把子进程 stderr 直接透到父进程，
  // taskkill 对「已不存在的 PID」会报错，那会污染我们自己的报告。
  return execFileSync(file, args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 端口 → 监听中的 PID 集合（IPv4/IPv6 都覆盖） */
function listeningPids(port) {
  let out;
  try {
    // 不能加 `-p TCP`：实测该参数会漏掉 IPv6 监听行，而前端 Vite 恰好只监听 [::1]
    out = run(NETSTAT, ['-ano']);
  } catch (e) {
    throw new Error(`netstat 执行失败：${e.message}`);
  }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    // "  TCP    127.0.0.1:8787    0.0.0.0:0    LISTENING    12516"
    const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
    if (m && Number(m[1]) === port) pids.add(Number(m[2]));
  }
  return [...pids];
}

/** 一次性取回全量进程（PID / 名称 / 命令行），避免逐个查 */
function allProcesses() {
  const script =
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
    'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress -Depth 3';
  let raw;
  try {
    raw = run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script]);
  } catch (e) {
    throw new Error(`PowerShell 查询进程失败：${e.message}`);
  }
  const parsed = JSON.parse(raw || '[]');
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((p) => ({
    pid: Number(p.ProcessId),
    name: String(p.Name ?? ''),
    cmd: String(p.CommandLine ?? ''),
  }));
}

/** 端口探活：确认停止后确实不在了 */
function probe(port, host, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const finish = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function portStillOpen(port) {
  if (await probe(port, '127.0.0.1')) return true;
  if (await probe(port, '::1')) return true;
  return false;
}

function shortCmd(cmd, max = 110) {
  const s = cmd.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 当前仍存活的 PID 集合（用于杀完复核：杀掉父进程树后，子进程本来就会一起没了） */
function survivingPids() {
  const out = run(TASKLIST, ['/NH', '/FO', 'CSV']);
  const set = new Set();
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^"[^"]*","(\d+)"/);
    if (m) set.add(Number(m[1]));
  }
  return set;
}

function killTree(pid) {
  try {
    run(TASKKILL, ['/PID', String(pid), '/T', '/F']);
    return true;
  } catch {
    // 对「已不存在的 PID」taskkill 会报错 —— 不算失败，最终以存活复核为准
    return false;
  }
}

async function main() {
  if (process.platform !== 'win32') {
    console.error('本脚本只支持 Windows（依赖 netstat / taskkill / PowerShell）。');
    process.exit(1);
  }
  console.log('Temu Seller Workbench · 停止器');
  console.log(`目标端口：后端 ${API_PORT}、前端 ${WEB_PORT}`);
  if (dryRun) console.log('模式：--dry-run（只看不做）');
  console.log('');

  const procs = allProcesses();
  const byPid = new Map(procs.map((p) => [p.pid, p]));

  // ── 1) 服务窗口：只认启动器签名 ──────────────────────────────
  const windows = procs.filter((p) => p.cmd.includes(WINDOW_SIGNATURE));

  // ── 2) 端口监听者：必须通过身份核对 ─────────────────────────
  const backends = [];
  const frontends = [];
  const refused = [];
  for (const [key, id] of Object.entries(IDENTITY)) {
    for (const pid of listeningPids(id.port)) {
      const p = byPid.get(pid);
      const cmd = p?.cmd ?? '';
      if (id.pattern.test(cmd)) {
        (key === 'api' ? backends : frontends).push({ pid, cmd });
      } else {
        refused.push({ port: id.port, label: id.label, pid, cmd });
      }
    }
  }

  // ── 3) 汇总（按 pid 去重；窗口优先）─────────────────────────
  const targets = [];
  const seen = new Set();
  const push = (pid, kind, cmd) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    targets.push({ pid, kind, cmd });
  };
  for (const w of windows) push(w.pid, '服务窗口', w.cmd);
  for (const b of backends) push(b.pid, '后端(占用端口)', b.cmd);
  for (const f of frontends) push(f.pid, '前端(占用端口)', f.cmd);

  if (!targets.length) {
    console.log('没有发现需要停止的进程。');
    console.log(`（端口 ${API_PORT} / ${WEB_PORT} 均无人监听，也没有带启动器签名的服务窗口）`);
  } else {
    console.log(`将结束 ${targets.length} 个进程${dryRun ? '（预演）' : ''}：`);
    for (const t of targets) {
      console.log(`  [${t.kind}] PID ${t.pid}`);
      console.log(`      ${shortCmd(t.cmd)}`);
    }
  }

  if (refused.length) {
    console.log('\n⚠️ 有进程占着端口但身份不符，**已跳过**（请自行判断）：');
    for (const r of refused) {
      console.log(`  ${r.label} 端口 ${r.port} 被 PID ${r.pid} 占用`);
      console.log(`      ${shortCmd(r.cmd) || '(拿不到命令行)'}`);
    }
    console.log('  若确认要停它，请手动：taskkill /PID <pid> /T /F');
  }

  if (dryRun) {
    console.log('\n[dry-run] 未执行任何结束操作。');
    return;
  }

  if (!targets.length) return;

  console.log('');
  for (const t of targets) killTree(t.pid);

  // ── 4) 杀完复核：按「是否还活着」下结论，而不是按 taskkill 返回码 ──
  await sleep(1000);
  const survivors = survivingPids();
  let stopped = 0;
  console.log('');
  for (const t of targets) {
    const alive = survivors.has(t.pid);
    if (!alive) stopped++;
    console.log(
      `  ${alive ? '✗' : '✓'} PID ${t.pid}（${t.kind}）${alive ? '仍在运行' : '已结束'}`,
    );
  }

  const [apiOpen, webOpen] = await Promise.all([portStillOpen(API_PORT), portStillOpen(WEB_PORT)]);

  console.log('');
  console.log(`  后端 ${API_PORT}：${apiOpen ? '⚠️ 仍在监听' : '✓ 已停止'}`);
  console.log(`  前端 ${WEB_PORT}：${webOpen ? '⚠️ 仍在监听' : '✓ 已停止'}`);
  console.log(`\n已结束 ${stopped}/${targets.length} 个进程。`);

  if (apiOpen || webOpen) {
    console.log('仍有端口在监听 —— 可能被上面「身份不符」的进程占用，请按提示手动处理。');
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('停止器异常：', e?.message ?? e);
  process.exit(1);
});
