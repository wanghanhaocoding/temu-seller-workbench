/**
 * Chromium 实例台账 —— 让「复用已有浏览器」不再盲复。
 *
 * 为什么必须有：CDP 端口是固定的（`CDP_PORT`，默认 9224），一个进程只有一个 Chromium。
 * 而 `--user-data-dir` 与 `--proxy-server` 都是**启动参数，进程内不可变**。
 * 因此「端口活着」推不出「这个实例就是我要的那一个」，盲复用会产生两种都不报错的后果：
 *
 *   ① 先在**无代理**状态下开过店铺、之后才配好代理 → 复用后浏览器实际**直连本机 IP**，
 *      而调用方只看 upstream 非空就报告「已走代理」= **假阳性隔离**（比明确失败危险得多）。
 *   ② **换了代理**，或后端重启导致本地中转换了端口 → 旧窗口的 `--proxy-server` 指向已关闭的
 *      本地端口 → 该店铺全部请求失败。
 *
 * 台账按「端口」记账（不是按 profile）：一个端口只可能有一个活实例，所以
 * `<profileDir 的父目录>/cdp-<port>.instance.json` 就是对「这个端口现在归谁」的权威记录。
 * 读不到台账 = 不知道它是谁 = **视为不一致**（偏严不偏松 —— 不一致的代价是静默直连）。
 *
 * 关闭实例走 CDP 的 `Browser.close`：跨平台，且不需要 pid —— 实例可能是**别的进程**
 * （如 auto-login.mjs 子进程）起的，本进程拿不到它的 pid。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 台账路径。由 `(profileDir, port)` 确定性推出，所以调用方之间不需要共享配置：
 * 后端与 auto-login 子进程各自算出的都是同一个文件。
 *
 * 放在 profileDir 的**父目录**（= profile 根）而不是 profileDir 里面，
 * 避免往 Chromium 的 user-data-dir 里塞自有文件。
 */
export function instanceLedgerPath(profileDir, port) {
  const dir = path.dirname(path.resolve(String(profileDir)));
  return path.join(dir, 'cdp-' + Number(port) + '.instance.json');
}

/** 读台账；读不到 / 解析失败一律返回 null（= 不知道它是谁）。 */
export function readInstanceLedger(profileDir, port) {
  try {
    const m = JSON.parse(fs.readFileSync(instanceLedgerPath(profileDir, port), 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null;
  }
}

/**
 * 写台账。**在 spawn 之后立刻写**（记录意图），而不是等端口就绪才写 ——
 * 若启动中途失败，台账指向一个不存在的实例，而调用方只在端口活着时才读它，所以无害。
 */
export function writeInstanceLedger(profileDir, { port, proxyServer = null, startedBy = 'unknown' } = {}) {
  const payload = {
    cdpPort: Number(port),
    profileDir: path.resolve(String(profileDir)),
    // null 与 null 视为相同（都是「直连」），所以统一归一成 null
    proxyServer: proxyServer ?? null,
    startedAt: new Date().toISOString(),
    startedBy,
  };
  const file = instanceLedgerPath(profileDir, port);
  // profile 根目录在**首次运行**时还不存在（Chromium 才会去创建它），而台账是
  // spawn 之后立刻写的 —— 不先建目录会 ENOENT，把整个启动路径带崩。
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n');
  return payload;
}

/** 清台账（确认实例已被关掉后调用，避免留下指向死实例的记录） */
export function clearInstanceLedger(profileDir, port) {
  try {
    fs.unlinkSync(instanceLedgerPath(profileDir, port));
  } catch {
    /* 文件不存在是正常情况 */
  }
}

/**
 * 运行中的实例是否**就是**我要的那一个。
 *
 * 三个条件必须同时成立，缺一即不一致：
 *   · 台账存在（读不到 = 不知道它是谁 = 不一致）
 *   · profileDir 相同（否则登录态/缓存/Cookie 会串店）
 *   · proxyServer 相同（否则实际出口与本次要求不符）
 *
 * 注意比较的是**本地中转 URL**而不是上游代理地址：Chromium 绑定的是中转端口，
 * 后端重启会让中转换端口（旧端口已成死端口），此时必须视为不一致并重开。
 */
export function isInstanceCongruent(ledger, profileDir, proxyServer = null) {
  if (!ledger) return false;
  if (ledger.profileDir !== path.resolve(String(profileDir))) return false;
  return (ledger.proxyServer ?? null) === (proxyServer ?? null);
}

/** 端口上是否有活的 DevTools 端点 */
export async function cdpAlive(port, timeoutMs = 1500) {
  try {
    await fetch(`http://127.0.0.1:${Number(port)}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return true;
  } catch {
    return false;
  }
}

/**
 * 用 CDP 的 `Browser.close` 关掉端口上的实例，并等到端口真的消失。
 *
 * @returns {Promise<boolean>} true = 已确认关闭；false = 关不掉（调用方必须据此明确失败）
 */
export async function closeBrowserViaCdp(port, { timeoutMs = 12000 } = {}) {
  if (!(await cdpAlive(port))) return true;

  try {
    const v = await (await fetch(`http://127.0.0.1:${Number(port)}/json/version`,
      { signal: AbortSignal.timeout(1500) })).json();
    if (v?.webSocketDebuggerUrl) {
      const ws = new WebSocket(v.webSocketDebuggerUrl);
      await new Promise((res, rej) => {
        ws.onopen = res;
        ws.onerror = () => rej(new Error('CDP 连接失败'));
      });
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      await sleep(200);
      try { ws.close(); } catch { /* 连接已在关闭中 */ }
    }
  } catch {
    /* 命令没发出去也没关系：下面用「端口是否消失」做权威判定 */
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await cdpAlive(port, 800))) return true;
    await sleep(300);
  }
  return !(await cdpAlive(port, 800));
}

/**
 * 找出**正在使用该 profile 的浏览器主进程**（排除 `--type=*` 子进程）。
 *
 * 为什么需要它：**CDP 端口空闲 ≠ profile 空闲**。`--keep-open` 留下的窗口、或崩溃残留，
 * 都可能还占着 `--user-data-dir` 却没有调试端口。此时 Chromium 会把新的启动请求
 * **交给已有实例后自己退出** → 端口永远起不来 → 调用方只看到一句「启动失败」，
 * 真正原因完全不出现（实测踩到：10 个子进程占着 profile，报的却是「浏览器启动失败」）。
 *
 * 这种情况下没有端口可走 CDP，只能靠进程命令行认领 —— 这是本模块**唯一**按 pid 认领的场景。
 * 非 Windows 返回空数组（本工具目前只在 Windows 上用）。
 */
export function profileHolderPids(profileDir) {
  // 分隔符归一后再比：调用方可能传正斜杠（path.resolve 在 Windows 上是反斜杠），
  // 而命令行里是启动时传进去的那个形式 —— 不归一就会出现“明明占着却查不到”的假阴性。
  const norm = (s) => String(s ?? '').trim().replace(/\\/g, '/').toLowerCase();
  const needle = norm(profileDir);
  if (process.platform !== 'win32' || !needle) return [];
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\'"'
      + ' | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }',
    ], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });

    const pids = [];
    for (const line of out.split(/\r?\n/)) {
      const sep = line.indexOf('|');
      if (sep < 0) continue;
      const pid = Number(line.slice(0, sep));
      const cmd = line.slice(sep + 1).toLowerCase();
      if (cmd.includes('--type=')) continue;          // 渲染/工具子进程随主进程退出
      const m = cmd.match(/--user-data-dir=("[^"]*"|\S+)/);
      if (!m) continue;
      // **精确相等**，不用 includes：否则 `...\7009` 会错配 `...\70091`
      if (norm(m[1].replace(/^"/, '').replace(/"$/, '')) !== needle) continue;
      if (Number.isInteger(pid) && pid > 0) pids.push(pid);
    }
    return pids;
  } catch {
    return [];   // 查不到就不拦（但不能因此说“没事”，调用方只用它区分报错措辞）
  }
}
