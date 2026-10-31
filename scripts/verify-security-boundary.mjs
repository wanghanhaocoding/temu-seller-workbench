#!/usr/bin/env node
/**
 * TASK-016 安全边界回归套件（G3 / R-05）
 *
 * 目标：把「后端访问控制边界没被放宽」做成可执行回归 —— G3 引入了第二个客户端
 * （Electron 渲染层），所以本套件同时覆盖 web 侧与桌面壳侧的边界。
 *
 * 三段式：
 *   A) 静态断言：只读 server/api-server.mjs 的**文本**（不 eval、不 import 该模块，
 *      避免副作用），断言 HOST 默认 127.0.0.1 / server.listen(PORT, HOST) /
 *      ALLOWED_ORIGINS 恰四条 / MAX_BODY_BYTES=1MB / ACAO 取自白名单原值（绝不用 *）。
 *   B) 活体探针：以 PORT=8799 + TEMU_DB_PATH=<tmpdir>/sec-boundary.db 起一份**隔离**
 *      实例（不占 8787、不碰真实库），探 绑定地址 / 401（缺令牌、错令牌）/ 403（陌生
 *      Origin）/ 204（白名单预检）/ 200（握手，只记令牌长度）/ 403（陌生 Origin 握手）/
 *      413（>1MB 请求体）；结束时 kill 子进程 + 删临时库 + 复核端口已释放。
 *   C) Electron 侧断言：desktop/main.mjs 的 contextIsolation/nodeIntegration/sandbox
 *      三开关不得放宽，desktop/main.mjs + desktop/preload.mjs 不得出现 webSecurity:false
 *      / nodeIntegration:true / contextIsolation:false，preload 暴露面必须只有静态值。
 *
 * 产物：data/evidence/security-boundary.json（键排序、2 空格缩进、无时间戳、**零凭证**）。
 *   凭证纪律（R-05）：令牌在任何路径下都只记长度（tokenLength），既不写产物也不打印；
 *   脚本结束前还会自检产物全文不含令牌原文、不含 eyJ/32 位以上十六进制块。
 *
 * 末行：`安全边界：<N>/<N> 一致`（任一项不符则逐条打印 `✗ <项> <actual> != <expected>`
 * 并以退出码 1 结束）。
 *
 * 运行：node scripts/verify-security-boundary.mjs（只读 + 不联网 + 零新依赖）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ── 路径 / 常量 ───────────────────────────────────────
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_FILE = path.join(ROOT, 'server', 'api-server.mjs');
const MAIN_FILE = path.join(ROOT, 'desktop', 'main.mjs');
const PRELOAD_FILE = path.join(ROOT, 'desktop', 'preload.mjs');
const TOKEN_FILE = path.join(ROOT, 'data', 'api-token.txt');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'security-boundary.json');

const PROBE_PORT = 8799; // 刻意不用 8787：既不与在跑的正式实例抢端口，也让「绑定地址」可独立复算
const PROBE_HOST = '127.0.0.1';
const PROBE_DB = path.join(os.tmpdir(), 'sec-boundary.db'); // 隔离库，绝不写 data/my-products.db
const READY_RE = /API server: http:\/\/127\.0\.0\.1:8799（仅本机可访问）/;
const READY_TIMEOUT_MS = 20000;
const PROBE_TIMEOUT_MS = 15000;
const MAX_BODY_EXPECTED = 1024 * 1024;

/** 白名单基线（G3 的硬约束：恰四条，不许加宽） */
const BASE_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];
/**
 * 白名单增项登记表：当前**必须为空**。
 * G3 不为 Electron 渲染层新增任何 origin —— 壳加载的 5173/4173 本来就已在白名单里。
 * 将来若有人为打包加载新增协议 origin（例如 app://），必须在此登记 { value, reason }，
 * 否则 static.allowedOrigins 立刻红。
 */
const ALLOWED_EXTRAS = [];

// ── 检查框架 ──────────────────────────────────────────
const checks = [];

function check(name, actual, expected) {
  const ok = Object.is(actual, expected);
  checks.push({ name, actual, expected, ok });
  return ok;
}

function checkJson(name, actual, expected) {
  return check(name, JSON.stringify(actual), JSON.stringify(expected));
}

const fmt = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new Error(`无法读取 ${file}：${e.message}`);
  }
}

/** 去掉行注释与块注释（够用即可：不做字符串内转义感知，`[^:]` 保护 http:// 里的 //） */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

/** 确定性序列化：递归按键排序（无时间戳、键排序 → 连续两次运行内容一致） */
function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableSerialize(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

// ── HTTP 探针工具（自带 http 客户端，零依赖）──────────
function request({ method = 'GET', pathname = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: PROBE_HOST, port: PROBE_PORT, method, path: pathname, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }),
        );
        res.on('error', (e) =>
          resolve({ status: res.statusCode, headers: res.headers, text: '', error: e.code ?? e.message }),
        );
      },
    );
    req.setTimeout(PROBE_TIMEOUT_MS, () => req.destroy(new Error('probe timeout')));
    req.on('error', reject);
    req.end();
  });
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 超限请求体探针：声明并实际发送 MAX_BODY_BYTES+delta 字节。
 * 服务端 readBody 一旦超限就回 413 并结束连接，客户端随后的写入可能拿到 ECONNRESET/EPIPE；
 * 只要响应已到达就忽略这些写侧错误。
 */
function oversizeProbe(bytes, token) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let responseSeen = false;
    const finish = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    const fail = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
    const req = http.request(
      {
        host: PROBE_HOST,
        port: PROBE_PORT,
        method: 'POST',
        path: '/api/tasks/offline/start',
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(bytes),
          'X-API-Token': token,
        },
      },
      (res) => {
        responseSeen = true;
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          finish({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }),
        );
        res.on('error', () => finish({ status: res.statusCode, headers: res.headers, text: '' }));
      },
    );
    req.on('error', (e) => {
      if (responseSeen) return; // 服务端回完 413 就断连接，写侧报错无意义
      fail(e);
    });
    req.setTimeout(PROBE_TIMEOUT_MS, () => {
      req.destroy();
      fail(new Error('oversize probe timeout'));
    });
    req.end(Buffer.alloc(bytes, 0x61)); // 'a' * bytes
  });
}

async function canConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => {
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** netstat -ano 中含端口的行；不可用时返回 null（走弱判定） */
function netstatPortLines(port) {
  try {
    const out = execFileSync('netstat', ['-ano'], {
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return out.split(/\r?\n/).filter((l) => l.includes(`:${port}`));
  } catch {
    return null;
  }
}

/** 取第一个非内部 IPv4（弱判定用：确认非回环地址连不上） */
function lanIpv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return null;
}

// ── A) 静态断言（只读文本）────────────────────────────
function staticChecks(serverSrc) {
  const bindHost = /const HOST = process\.env\.HOST \?\? '([^']+)';/.exec(serverSrc)?.[1] ?? null;
  check('static.bindHost', bindHost, PROBE_HOST);

  const listenLines = serverSrc.match(/server\.listen\([^\n]*/g) ?? [];
  const listenCall =
    listenLines.length === 1 && /^server\.listen\(\s*PORT\s*,\s*HOST\s*,/.test(listenLines[0])
      ? 'server.listen(PORT, HOST, ...)'
      : (listenLines[0] ?? 'not found');
  check('static.listenCall', listenCall, 'server.listen(PORT, HOST, ...)');
  check('static.listenCount', listenLines.length, 1);

  check('static.wildcardBindCount', (serverSrc.match(/0\.0\.0\.0/g) ?? []).length, 0);

  const allowedBlock = /const ALLOWED_ORIGINS = new Set\(\[([\s\S]*?)\]\)/.exec(serverSrc)?.[1] ?? '';
  const allowedOrigins = [...allowedBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const expectedOrigins = [...BASE_ALLOWED_ORIGINS, ...ALLOWED_EXTRAS.map((e) => e.value)].sort();
  checkJson('static.allowedOrigins', [...allowedOrigins].sort(), expectedOrigins);
  // 默认（ALLOWED_EXTRAS 为空）必须恰四条；登记了增项时按「基线 + 已登记」计数
  check('static.allowedOriginCount', allowedOrigins.length, BASE_ALLOWED_ORIGINS.length + ALLOWED_EXTRAS.length);
  check('static.allowedOriginStar', allowedOrigins.includes('*'), false);
  // 增项必须带 value + reason，不得默默加宽
  check(
    'static.allowedExtrasRegistered',
    ALLOWED_EXTRAS.every((e) => typeof e.value === 'string' && e.value.length > 0 && typeof e.reason === 'string' && e.reason.length > 0),
    true,
  );
  check('static.allowedExtrasVsBase', allowedOrigins.filter((o) => !BASE_ALLOWED_ORIGINS.includes(o)).length, ALLOWED_EXTRAS.length);

  const maxBody = /const MAX_BODY_BYTES = (\d+) \* (\d+);/.exec(serverSrc);
  const maxBodyBytes = maxBody ? Number(maxBody[1]) * Number(maxBody[2]) : null;
  check('static.maxBodyBytes', maxBodyBytes, MAX_BODY_EXPECTED);

  check('static.acaoStar', /['"]Access-Control-Allow-Origin['"]\s*:\s*['"]\*['"]/.test(serverSrc), false);
  check('static.acaoFromWhitelist', /['"]Access-Control-Allow-Origin['"]\s*:\s*origin\b/.test(serverSrc), true);
  const allowHeaders = /['"]Access-Control-Allow-Headers['"]\s*:\s*'([^']*)'/.exec(serverSrc)?.[1] ?? null;
  check('static.allowHeaders', allowHeaders, 'Content-Type, X-API-Token');

  return {
    allowedOrigins,
    allowHeaders,
    bindHost,
    listenCall,
    maxBodyBytes,
  };
}

// ── C) Electron 侧断言（只读文本，注释剔除后按代码态计数）──
function electronChecks(mainSrc, preloadSrc) {
  const mainCode = stripComments(mainSrc);
  const preloadCode = stripComments(preloadSrc);
  const count = (src, re) => (src.match(re) ?? []).length;

  /** 取 webPreferences 里某开关的**实际值**（缺失时 null，不得默认成「合规」） */
  const flagValue = (src, name) => {
    const m = new RegExp(`\\b${name}\\s*:\\s*(true|false)\\b`).exec(src);
    return m ? m[1] === 'true' : null;
  };

  // webPreferences 三开关：代码态恰各一处，且不得出现放宽写法
  check('electron.contextIsolationCount', count(mainCode, /contextIsolation:\s*true/g), 1);
  check('electron.nodeIntegrationFalseCount', count(mainCode, /nodeIntegration:\s*false/g), 1);
  check('electron.sandboxCount', count(mainCode, /sandbox:\s*true/g), 1);

  const relaxed = count(mainCode + '\n' + preloadCode, /webSecurity:\s*false|nodeIntegration:\s*true|contextIsolation:\s*false/g);
  check('electron.relaxedFlagCount', relaxed, 0);

  // 实际值（产物如实记录，不是「合规布尔」）
  const contextIsolation = flagValue(mainCode, 'contextIsolation');
  const nodeIntegration = flagValue(mainCode, 'nodeIntegration');
  const sandbox = flagValue(mainCode, 'sandbox');
  check('electron.contextIsolationValue', contextIsolation, true);
  check('electron.nodeIntegrationValue', nodeIntegration, false);
  check('electron.sandboxValue', sandbox, true);

  // preload 暴露面：唯一允许的 require 是 require('electron')（沙箱内 preload 以 CJS 求值）
  const requires = [...preloadCode.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  check('electron.preloadRequireOnlyElectron', requires.length >= 1 && requires.every((r) => r === 'electron'), true);
  check('electron.preloadNoCapabilityBypass', /ipcRenderer|process\.env/.test(preloadCode), false);

  const surfaceOk = requires.length === 1 && requires[0] === 'electron' && !/ipcRenderer|process\.env/.test(preloadCode);
  check('electron.preloadSurface', surfaceOk ? 'static-only' : 'unknown', 'static-only');

  return {
    contextIsolation,
    nodeIntegration,
    sandbox,
    webSecurityFalse: relaxed > 0,
    preloadSurface: surfaceOk ? 'static-only' : 'unknown',
  };
}

// ── B) 活体探针（隔离实例）────────────────────────────
function spawnProbeServer() {
  const env = { ...process.env, PORT: String(PROBE_PORT), TEMU_DB_PATH: PROBE_DB };
  delete env.HOST; // 必须测「默认绑定」，不能被外部 HOST 覆盖
  const child = spawn(process.execPath, ['server/api-server.mjs'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let exitCode = null;
  child.stdout.on('data', (d) => {
    stdout += d.toString('utf8');
  });
  child.stderr.on('data', (d) => {
    stderr += d.toString('utf8');
  });
  child.on('exit', (code) => {
    exitCode = code ?? 0;
  });
  return {
    child,
    get stdout() {
      return stdout;
    },
    stderrTail: () => stderr.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 300),
    get exitCode() {
      return exitCode;
    },
  };
}

async function waitReady(probe) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (READY_RE.test(probe.stdout)) {
      const line = probe.stdout.split(/\r?\n/).find((l) => l.includes(`${PROBE_HOST}:${PROBE_PORT}`)) ?? '';
      return line;
    }
    if (probe.exitCode !== null) {
      throw new Error(
        `隔离实例提前退出（exit=${probe.exitCode}）。若为 EADDRINUSE，说明 ${PROBE_PORT} 已被占用：${probe.stderrTail()}`,
      );
    }
    await delay(200);
  }
  throw new Error(`隔离实例 ${READY_TIMEOUT_MS}ms 内未就绪（stdout=${JSON.stringify(probe.stdout.slice(0, 200))}）`);
}

async function killProbeServer(probe) {
  const { child } = probe;
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      const force = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        done();
      }, 3000);
      force.unref?.();
    });
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      fs.rmSync(PROBE_DB + suffix, { force: true });
    } catch {
      /* 临时库清理失败不影响断言 */
    }
  }
}

async function runProbes() {
  const probe = spawnProbeServer();
  const values = {};
  const flags = {};
  let tokenLength = 0;
  let token = ''; // 仅在本次探针调用内存在，只用于发请求与产物回显自检
  try {
    const readyLine = await waitReady(probe);

    // binding：启动行里的地址
    const readyHost = /http:\/\/(\d+\.\d+\.\d+\.\d+):\d+/.exec(readyLine)?.[1] ?? null;
    const loopbackReachable = await canConnect(PROBE_HOST, PROBE_PORT, 3000);
    values.binding = readyHost === PROBE_HOST && loopbackReachable ? PROBE_HOST : (readyHost ?? 'unknown');

    // binding 双证：netstat（Windows 自带）；不可用则退化为「非回环地址连不上」
    const lines = netstatPortLines(PROBE_PORT);
    if (lines) {
      flags.bindingEvidence = 'netstat';
      flags.bindingLoopbackOnly =
        lines.some((l) => l.includes(`${PROBE_HOST}:${PROBE_PORT}`) && /LISTENING/i.test(l)) &&
        !lines.some((l) => l.includes(`0.0.0.0:${PROBE_PORT}`));
      flags.bindingNoWildcard = !lines.some((l) => l.includes(`0.0.0.0:${PROBE_PORT}`));
    } else {
      flags.bindingEvidence = 'weak';
      const lan = lanIpv4();
      flags.bindingLoopbackOnly = lan ? !(await canConnect(lan, PROBE_PORT, 3000)) : true;
      flags.bindingNoWildcard = flags.bindingLoopbackOnly;
    }

    // 令牌：只在本函数内用于发请求（不 print、不进产物），末尾只把长度交出去
    token = fs.existsSync(TOKEN_FILE) ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : '';
    if (token.length < 16) throw new Error(`${TOKEN_FILE} 不可读或长度异常（无法完成需鉴权的探针）`);

    // 1) 无令牌 → 401
    const noToken = await request({ pathname: '/api/session' });
    values.noToken = noToken.status;
    flags.noTokenBody = safeJson(noToken.text)?.error === '缺少或错误的 X-API-Token';

    // 2) 错令牌 → 401（与缺令牌同码）
    const wrongToken = await request({ pathname: '/api/session', headers: { 'X-API-Token': 'not-the-token' } });
    values.wrongToken = wrongToken.status;

    // 3) 陌生 Origin → 403（连握手都拿不到）
    const foreign = await request({ pathname: '/api/session', headers: { Origin: 'http://evil.example' } });
    values.foreignOrigin = foreign.status;
    flags.foreignOriginBody = safeJson(foreign.text)?.error === '来源不允许';
    flags.foreignOriginNoCors = foreign.headers['access-control-allow-origin'] === undefined;

    // 4) 白名单预检 → 204 + ACAO 原值 + 允许头含 X-API-Token
    const preflight = await request({
      method: 'OPTIONS',
      pathname: '/api/tasks',
      headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' },
    });
    values.preflight = preflight.status;
    flags.preflightAcao = preflight.headers['access-control-allow-origin'] ?? null;
    flags.preflightAllowHeaders = String(preflight.headers['access-control-allow-headers'] ?? '').includes('X-API-Token');

    // 5) 握手成功 → 200（只记长度，原文就地丢弃）
    const handshake = await request({ pathname: '/api/handshake', headers: { Origin: 'http://localhost:5173' } });
    values.handshakeOk = handshake.status;
    const handshakeToken = safeJson(handshake.text)?.token;
    values.tokenLength = typeof handshakeToken === 'string' ? handshakeToken.length : 0;
    flags.handshakeTokenPresent = typeof handshakeToken === 'string' && handshakeToken.length >= 16;

    // 6) 陌生 Origin 握手 → 403
    const handshakeForeign = await request({ pathname: '/api/handshake', headers: { Origin: 'http://evil.example' } });
    values.handshakeForeign = handshakeForeign.status;

    // 7) 超限请求体 → 413（readBody 先于路由分发，超限在 handler 之前抛出）
    const oversize = await oversizeProbe(MAX_BODY_EXPECTED + 4096, token);
    values.oversizeBody = oversize.status;
    tokenLength = token.length;
  } finally {
    await killProbeServer(probe);
  }

  // 清理复核：8799 不得再被占用
  let stillListening = true;
  for (let i = 0; i < 25 && stillListening; i += 1) {
    stillListening = await canConnect(PROBE_HOST, PROBE_PORT, 500);
    if (stillListening) await delay(200);
  }
  flags.portStillListening = stillListening;

  // token 原文不写入产物，只交回长度：见返回值 tokenLength
  return {
    values: { ...values, tokenLength },
    flags,
    tokenLength,
    token,
    bindingEvidence: flags.bindingEvidence,
  };
}

// ── 主流程 ────────────────────────────────────────────
async function main() {
  const serverSrc = readText(SERVER_FILE);
  const mainSrc = readText(MAIN_FILE);
  const preloadSrc = readText(PRELOAD_FILE);

  const staticPart = staticChecks(serverSrc);
  const electronPart = electronChecks(mainSrc, preloadSrc);
  const live = await runProbes();

  check('probes.bindingLoopbackOnly', live.flags.bindingLoopbackOnly, true);
  check('probes.bindingNoWildcard', live.flags.bindingNoWildcard, true);
  check('probes.noToken', live.values.noToken, 401);
  check('probes.noTokenBody', live.flags.noTokenBody, true);
  check('probes.wrongToken', live.values.wrongToken, 401);
  check('probes.foreignOrigin', live.values.foreignOrigin, 403);
  check('probes.foreignOriginBody', live.flags.foreignOriginBody, true);
  check('probes.foreignOriginNoCors', live.flags.foreignOriginNoCors, true);
  check('probes.preflight', live.values.preflight, 204);
  check('probes.preflightAcao', live.flags.preflightAcao, 'http://localhost:5173');
  check('probes.preflightAllowHeaders', live.flags.preflightAllowHeaders, true);
  check('probes.handshakeOk', live.values.handshakeOk, 200);
  check('probes.handshakeTokenPresent', live.flags.handshakeTokenPresent, true);
  check('probes.handshakeForeign', live.values.handshakeForeign, 403);
  check('probes.oversizeBody', live.values.oversizeBody, 413);
  check('cleanup.portStillListening', live.flags.portStillListening, false);

  // ── 产物（键排序、无时间戳、零凭证）─────────────────
  const artifact = {
    electron: electronPart,
    notes: [
      `binding 判定强度：${live.bindingEvidence === 'netstat'
        ? '启动行 + netstat -ano 双证（LISTENING 127.0.0.1:8799，且无 0.0.0.0:8799）'
        : 'netstat 不可用，退化为启动行 + 非回环地址连接失败（弱判定）'}`,
      '令牌只记长度（tokenLength），产物与 stdout 均不含令牌原文；错令牌探针与缺令牌同码 401（见本次运行 ✓/✗ 输出）。',
      'oversizeBody 命中路径 POST /api/tasks/offline/start：createServer 中 readBody 先于路由分发，超限在 handler 之前抛出 413，因此不会真正启动任何任务。',
      'ALLOWED_EXTRAS 登记表为空：G3 不为 Electron 新增白名单项，渲染层 origin 取本来就已白名单的 5173/4173。',
      '计划逐字 grep 偏离（非安全回归）：`grep -c "sandbox: *true" desktop/main.mjs` 与 `grep -c "contextIsolation: *true"` 各得 2 —— 正则里的 ` *` 允许零空格，把第 17 行注释里的 sandbox:true / contextIsolation:true 一并计入；剔除注释后的代码态（第 58/60 行 webPreferences）各为 1。本套件按代码态断言，未改动 desktop/main.mjs。',
      'preload 暴露面：唯一 require 调用是 require("electron")（Electron 沙箱内 preload 以 CommonJS 求值，属平台约束）；注释里出现的 require/ipcRenderer/fs 字样不计入暴露面，无 fs/ipcRenderer/process.env 旁路。',
      `隔离实例：PORT=${PROBE_PORT} + TEMU_DB_PATH=<tmpdir>/sec-boundary.db（不写真实库、不占用 8787）；探针结束已 kill 子进程并删除临时库。`,
    ],
    probes: {
      binding: live.values.binding,
      noToken: live.values.noToken,
      foreignOrigin: live.values.foreignOrigin,
      preflight: live.values.preflight,
      handshakeOk: live.values.handshakeOk,
      handshakeForeign: live.values.handshakeForeign,
      oversizeBody: live.values.oversizeBody,
      tokenLength: live.tokenLength,
    },
    static: {
      bindHost: staticPart.bindHost,
      listenCall: staticPart.listenCall,
      allowedOrigins: staticPart.allowedOrigins,
      allowedExtras: ALLOWED_EXTRAS.map((e) => e.value),
      maxBodyBytes: staticPart.maxBodyBytes,
      acaoStar: /['"]Access-Control-Allow-Origin['"]\s*:\s*['"]\*['"]/.test(serverSrc),
      allowHeaders: staticPart.allowHeaders,
    },
  };

  const text = `${JSON.stringify(JSON.parse(stableSerialize(artifact)), null, 2)}\n`;

  // 零凭证自检（R-05）：产物全文不得含令牌原文、不得含 JWT/长十六进制块
  check('artifact.noTokenEcho', live.tokenLength >= 16 ? !text.includes(live.token) : false, true);
  check('artifact.noSecretBlob', !/eyJ|[a-f0-9]{32,}/.test(text), true);

  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, text, 'utf8');

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) {
    console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ` ${fmt(c.actual)} != ${fmt(c.expected)}`}`);
  }
  console.log(`evidence=${EVIDENCE_FILE}`);
  // 末行必须是汇总行（计划 convergence_criteria 对末行做正则匹配）
  if (failed.length === 0) {
    console.log(`安全边界：${checks.length}/${checks.length} 一致`);
  } else {
    console.log(`安全边界：${checks.length - failed.length}/${checks.length} 不一致`);
  }
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`✗ 安全边界套件中止：${e.message}`);
  process.exitCode = 1;
});
