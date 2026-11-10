/**
 * 浏览器动作 —— 对应老客户端首页的两个按钮
 *
 *   登录     → 起 Chromium 走中国站登录（auto-login.mjs），跑完自动换票
 *   打开店铺 → 复用同一个 Chromium profile，注入国际站 cookie 后打开卖家后台
 *
 * 两个动作共用同一个 profile 与 CDP 端口，所以「登录」留下的窗口会被「打开店铺」直接复用。
 *
 * ── IP 隔离（一店一 profile 一 IP）──────────────────────────────
 * 此前 profile 硬编码 userData/7009、浏览器直连本机出口，多店铺会同时出现
 * 「同一 profile 抢锁」与「同一 IP 登录多店」两个关联信号。现补齐：
 *   · profile 目录按 mallId 分（`userData/<mallId>`）
 *   · 浏览器流量走本地中转 → 上游 SOCKS5（见 server/proxy-relay.mjs）
 * 为什么必须先中转：Chromium 的 `--proxy-server` **不支持带认证的 SOCKS5**，
 *   而代理服务商几乎都要认证。竞品的做法就是本地中转代填凭据
 *   （docs/research/app-extract2/deob/puppeteer_taojin.pretty.js#L131-L151），
 *   本文件是同一思路的零依赖实现。
 */

import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveTemuBase } from './temu-base-url.mjs';
import { startRelay } from './proxy-relay.mjs';
import { proxyForMall, proxyAssignment, proxyUrlOf } from './proxy-db.mjs';
import { deriveFingerprint, buildInjectScript, countryFromProxy, DEFAULT_COUNTRY } from './fingerprint.mjs';
import {
  cdpAlive,
  clearInstanceLedger,
  closeBrowserViaCdp,
  isInstanceCongruent,
  readInstanceLedger,
  writeInstanceLedger,
} from './browser-instance.mjs';
import { probeExitIp, compareExitIp } from './proxy-exit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 仓库 data/ 目录（与 session-manager / db 模块同一约定） */
const DATA_DIR = path.join(ROOT, 'data');

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
/** profile 根目录（每个店铺在它下面有自己的子目录） */
const PROFILE_ROOT = process.env.TEMU_PROFILE_ROOT
  ?? 'C:/Users/wanghanhao/.temu-manager/userData';
/** 向后兼容：显式指定完整 profile 目录时优先用它（单店铺老配置） */
const PROFILE_OVERRIDE = process.env.TEMU_PROFILE ?? null;
/** 改造前的固定 profile 目录名（账号 id），仅用于一次性迁移 */
const LEGACY_PROFILE_NAME = process.env.TEMU_LEGACY_PROFILE ?? '7009';
/** 一次性迁移的闸门：失败后不再反复重试（避免每次调用都刷 EPERM 日志） */
let legacyMigrationTried = false;
const PORT = Number(process.env.CDP_PORT ?? 9224);

/**
 * 店铺 → profile 目录。
 *
 * 一店一目录是 IP 隔离的前提：同一 userDataDir 被两个实例打开会报
 * "browser is already running"，且登录态/缓存/Cookie 会互相覆盖。
 *
 * 兼容旧布局：改造前 profile 硬编码为 `userData/7009`（账号 id）。
 * 若新目录不存在、而旧目录有内容，则**自动整体迁移**（rename，不是复制，
 * 避免 448MB 双份 + 登录态分叉）。迁移失败（如浏览器占用）时回退用旧目录，
 * 保证「升级不丢登录态」——这比"目录规范"更重要。
 */
export function profileDirFor(mallId) {
  if (PROFILE_OVERRIDE) return PROFILE_OVERRIDE;
  const id = mallId == null || String(mallId).trim() === '' ? 'default' : String(mallId).trim();
  // 防目录穿越：mallId 来自接口/环境变量，不应含路径分隔符
  const safe = id.replace(/[^\w.-]/g, '_');
  const target = path.join(PROFILE_ROOT, safe);

  const LEGACY = path.join(PROFILE_ROOT, LEGACY_PROFILE_NAME);
  if (safe !== LEGACY_PROFILE_NAME && !fs.existsSync(target) && fs.existsSync(LEGACY)) {
    // 只尝试一次：目录被运行中的 Chromium 占用时 rename 必然 EPERM，
    // 每次调用都重试只会刷屏日志（而占用通常要等用户主动关浏览器才解除）。
    if (!legacyMigrationTried) {
      legacyMigrationTried = true;
      try {
        fs.renameSync(LEGACY, target);
        console.log(`[profile] 旧目录 ${LEGACY_PROFILE_NAME} → ${safe}（已迁移登录态）`);
      } catch (e) {
        console.warn(
          `[profile] 迁移 ${LEGACY_PROFILE_NAME} → ${safe} 失败（${e.code || e.message}）`
          + '，继续使用旧目录。关闭所有 Temu 浏览器窗口后重启即可完成迁移。'
        );
        return LEGACY;
      }
    } else {
      return LEGACY;
    }
  }
  return target;
}

/** 打开店铺的目标地址（改成中国站就换这个 env；默认值从 server/temu-base-url.mjs 解析，不写 host 字面量） */
export const SELLER_URL = process.env.TEMU_SELLER_URL ?? resolveTemuBase({ site: 'global' }).baseUrl + '/';

const LOG_LIMIT = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 代理中转生命周期 ───────────────────────────────
// 一个进程内只维护**一组**（当前店铺）中转；换店铺时先关旧的再起新的。
// 为什么不缓存多组：CDP 端口也只有一个浏览器，多组无意义且容易泄漏端口。
let relay = null;
let relayFor = null; // 该中转对应的上游 URL

/**
 * 按店铺取/建本地中转。
 *
 * 返回 `{ proxyServer, upstream }`；没有可用代理时返回 `{ proxyServer: null }`
 * 表示直连（**不是**静默降级：只有「本来就没配」才直连；配了但不可用会在别处报错）。
 */
async function ensureRelay(mallId) {
  // 三态：未分配 = 直连是预期；有可用代理 = 用它；
  // 分配过但失效（过期/停用/占位）= **必须报错**，不得静默直连。
  // 不能拿 proxyForMall 的 null 直接当「没配」——那会把「绑了但过期」也变成静默直连。
  const a = mallId ? proxyAssignment(mallId) : { state: 'none', row: null, reason: null };
  if (a.state === 'unavailable') throw new Error('[proxy] ' + a.reason);
  const row = a.row;
  const upstream = row ? proxyUrlOf(row) : null;

  if (!upstream) {
    if (relay) { await relay.close().catch(() => {}); relay = null; relayFor = null; }
    return { proxyServer: null, upstream: null };
  }

  if (relay && relayFor === upstream) {
    return { proxyServer: relay.url, upstream };
  }

  if (relay) { await relay.close().catch(() => {}); relay = null; relayFor = null; }
  relay = await startRelay(upstream);
  relayFor = upstream;
  console.log('[browser] 本地中转 ' + relay.url + ' -> ' + relay.upstream);
  return { proxyServer: relay.url, upstream };
}

/** 关闭当前中转（进程退出/换店铺时用） */
export async function closeRelay() {
  if (relay) { await relay.close().catch(() => {}); relay = null; relayFor = null; }
}


// ── 登录：子进程 + 日志缓冲 ────────────────────────────
const login = { running: false, startedAt: 0, finishedAt: 0, exitCode: null, log: [] };

export function loginStatus() {
  return { ...login, log: login.log.slice(-LOG_LIMIT) };
}

/** 起一次登录；已在跑则拒绝，避免两个窗口抢同一个 profile */
export async function startLogin({ mallId = null, credentials = null } = {}) {
  if (login.running) return { started: false, reason: '登录正在进行中' };

  // 调用方给了凭据 → 写一个**临时凭据文件**供 auto-login 读，跑完即删。
  // 为什么不走命令行参数：命令行会出现在进程列表里，密码等同明文广播。
  let credFile = null;
  if (credentials?.loginName && credentials?.password) {
    credFile = path.join(DATA_DIR, `.cred-${process.pid}-${Date.now()}.json`);
    await fs.promises.mkdir(path.dirname(credFile), { recursive: true });
    await fs.promises.writeFile(credFile,
      JSON.stringify({ loginName: credentials.loginName, password: credentials.password }),
      { mode: 0o600 });
  }
  const dropCredFile = () => {
    if (!credFile) return;
    try { fs.unlinkSync(credFile); } catch { /* 已删/拿不到都不影响登录结果 */ }
    credFile = null;
  };

  const profileDir = profileDirFor(mallId);
  let proxyServer = null;
  let upstream = null;
  let country = DEFAULT_COUNTRY;
  if (mallId) {
    try {
      ({ proxyServer, upstream } = await ensureRelay(mallId));
      // 登录时的指纹国家必须与「打开店铺」一致，否则同一店铺登录/操作两套时区语言
      country = countryFromProxy(proxyServer ? proxyForMall(mallId) : null);
    } catch (e) {
      // 两种都明确拒绝，不默默继续：
      //   · 建不起中转 → 若直连，登录时就暴露了本机 IP
      //   · 代理国家推不出来 → 若默认按中国，会配出「美国 IP + 中文时区」的矛盾指纹
      return { started: false, reason: e.message };
    }
  }

  login.running = true;
  login.startedAt = Date.now();
  login.finishedAt = 0;
  login.exitCode = null;
  login.log = [];
  if (upstream) login.log.push(`使用代理：${upstream}`);

  // --keep-open：登录完把窗口留着，点「打开店铺」可以直接复用
  // 登录**也必须走代理**：否则「登录时本机 IP、操作时代理 IP」本身就是
  // 平台最敏感的信号（同账号短时间内跨地区登录）。profile 与中转地址经 env 下传。
  const child = spawn(process.execPath, ['auto-login.mjs', '--keep-open'], {
    cwd: ROOT,
    env: {
      ...process.env,
      TEMU_PROFILE: profileDir,
      TEMU_PROXY_COUNTRY: country,
      ...(mallId ? { TEMU_MALL_ID: String(mallId) } : {}),
      ...(proxyServer ? { TEMU_PROXY_SERVER: proxyServer } : {}),
      ...(credFile ? { TEMU_CRED_FILE: credFile } : {}),
    },
  });

  const push = (buf) => {
    for (const line of String(buf).split(/\r?\n/)) {
      if (line.trim()) login.log.push(line);
    }
    if (login.log.length > LOG_LIMIT * 2) login.log.splice(0, login.log.length - LOG_LIMIT);
  };

  child.stdout.on('data', push);
  child.stderr.on('data', push);
  child.on('error', (e) => {
    login.log.push(`启动失败: ${e.message}`);
    login.running = false;
    login.exitCode = -1;
  });
  child.on('close', (code) => {
    dropCredFile();
    login.running = false;
    login.exitCode = code;
    login.finishedAt = Date.now();
  });

  return { started: true };
}

// ── Chromium / CDP ────────────────────────────────────
// cdpAlive / 实例台账 / Browser.close 都在 server/browser-instance.mjs ——
// auto-login.mjs 子进程用的是同一份实现，两侧判定口径必须一致，所以不在这里另写一份。

/**
 * 用该店铺的 profile 起 Chromium。
 *
 * **只有端口上那个实例的 (profileDir, proxyServer) 与本次要求完全一致时才复用**；
 * 不一致就关掉重开（关不掉则明确抛错）。见 server/browser-instance.mjs 里为什么必须这样。
 *
 * 代理通过 `--proxy-server=http://127.0.0.1:<中转端口>` 注入：
 *   · 不能直传 `socks5://user:pass@…`——Chromium 不支持带认证的 SOCKS5
 *   · 本机中转会对上游做 SOCKS5 认证，并把**域名**（非本地解析后的 IP）交给上游
 *
 * 指纹通过**两层**落地（见 server/fingerprint.mjs）：
 *   1. 启动参数层（内核级，最稳）：--lang / --window-size
 *   2. CDP 注入层（JS 可见层）：时区/语言/硬件/Canvas/WebGL/Audio，在 connect() 之后注入
 *
 * @param {string} profileDir
 * @param {string|null} proxyServer 中转地址；null = 直连
 * @param {object|null} fp deriveFingerprint() 的结果；null/level=off 则不改指纹
 */
async function ensureBrowser(profileDir, proxyServer = null, fp = null) {
  if (await cdpAlive(PORT)) {
    const ledger = readInstanceLedger(profileDir, PORT);
    if (isInstanceCongruent(ledger, profileDir, proxyServer)) return 'reused';

    // 端口活着但实例不是「我要的」那一个。--user-data-dir / --proxy-server 都是启动参数、
    // 进程内不可变，复用它会直接击穿 IP 隔离（最坏情况：报告已隔离而实际直连本机 IP）。
    // 所以关掉重开；关不掉就明确失败 —— 绝不带着错实例往下走。
    console.log('[browser] 端口 ' + PORT + ' 上的实例与本次要求不一致'
      + '（要求 profile=' + profileDir + ' proxy=' + (proxyServer ?? 'direct')
      + '；实为 ' + (ledger
        ? 'profile=' + ledger.profileDir + ' proxy=' + (ledger.proxyServer ?? 'direct')
        : '无台账 / 非本工具启动') + '）→ 关闭后重开');
    if (!(await closeBrowserViaCdp(PORT))) {
      throw new Error('[browser] 端口 ' + PORT + ' 上的旧实例与本店铺不一致且无法关闭：'
        + '拒绝复用（复用会让实际出口与报告不符，即假阳性隔离）。'
        + '请手动关闭该 Chromium 窗口后重试。');
    }
    clearInstanceLedger(profileDir, PORT);
    // 等 profile 的 SingletonLock 释放，否则新实例会以为自己「已在运行」而直接退出
    await sleep(300);
  }
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chromium: ${CHROME}`);

  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
  ];
  if (fp && fp.level !== 'off') {
    // 启动参数层：这两项内核级生效，比 CDP 注入更不易被识破
    args.push(`--lang=${fp.launch.lang}`);
    args.push(`--window-size=${fp.launch.windowSize}`);
    args.push(`--accept-lang=${fp.launch.acceptLanguage}`);
  } else {
    args.push('--window-size=1400,1000');
  }
  if (proxyServer) {
    args.push(`--proxy-server=${proxyServer}`);
    // WebRTC 若走 UDP 会绕过 HTTP 代理、直接暴露本机 IP —— 必须禁用
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  }
  args.push('about:blank');

  spawn(CHROME, args, { detached: true, stdio: 'ignore' }).unref();
  // 立刻记账：从这一刻起「这个端口归本店铺的这个代理」，即使随后启动失败也无害
  // （调用方只在端口活着时才读台账）。
  writeInstanceLedger(profileDir, { port: PORT, proxyServer, startedBy: 'temu-browser' });

  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (await cdpAlive(PORT)) return 'started';
  }
  throw new Error('浏览器启动失败（40 秒内未就绪）');
}

/** 连到第一个 page target，返回最小 CDP 句柄 */
async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('浏览器里没有可用页面');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };

  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return r.result?.result?.value;
  };

  /**
   * 注入指纹脚本。
   *
   * 必须在**目标页面导航之前**调用：`Page.addScriptToEvaluateOnNewDocument`
   * 只对「之后创建的文档」生效。若先导航再注入，页面已用真实指纹跑完初始化，
   * 首屏的各种上报（包括平台的风控探针）已经带着真实值发出去了 —— 等于没做。
   * @returns {Promise<boolean>} 是否注入成功
   */
  const applyFingerprint = async (fp) => {
    if (!fp || fp.level === 'off') return false;
    const source = buildInjectScript(fp);
    if (!source) return false;
    await send('Page.enable');
    const r = await send('Page.addScriptToEvaluateOnNewDocument', { source });
    if (r.error) throw new Error('[fingerprint] 注入失败：' + (r.error.message || JSON.stringify(r.error)));
    return true;
  };

  return { send, evaluate, applyFingerprint, close: () => { try { ws.close(); } catch {} } };
}

/** 指纹强度档位（env 可覆盖；默认 full） */
function fingerprintLevel() {
  const lv = String(process.env.TEMU_FINGERPRINT_LEVEL || 'full').trim();
  return ['full', 'conservative', 'off'].includes(lv) ? lv : 'full';
}

/**
 * 取该店铺应有的指纹。
 * 国家由代理归属地决定（无代理则用本机所在国），保证时区/语言与出口 IP 一致。
 * 代理国家推不出来时 `countryFromProxy` 会抛 `COUNTRY_UNRESOLVED`，不静默给默认值。
 */
function fingerprintFor(mallId, proxyRow, level) {
  return deriveFingerprint({
    mallId,
    country: countryFromProxy(proxyRow),
    level,
  });
}

/**
 * 打开店铺：注入国际站 cookie → 导航到卖家后台
 * @param {{ cookie: string, url?: string, mallId?: string|number }} opts
 *        cookie 由调用方从当前有效会话取；mallId 决定 profile 目录与所用代理
 */
export async function openShop({ cookie, url = SELLER_URL, mallId = null } = {}) {
  if (!cookie) throw new Error('没有国际站会话，请先登录');

  const profileDir = profileDirFor(mallId);
  const { proxyServer, upstream } = await ensureRelay(mallId);
  const fp = fingerprintFor(mallId, proxyServer ? proxyForMall(mallId) : null, fingerprintLevel());
  const launched = await ensureBrowser(profileDir, proxyServer, fp);
  const { send, evaluate, applyFingerprint, close } = await connect();

  try {
    await send('Network.enable');
    await send('Page.enable');
    // 关键时序：注入必须在 Page.navigate 之前（只对之后创建的文档生效）
    const injected = await applyFingerprint(fp);
    if (fp.level !== 'off' && !injected) {
      throw new Error('[fingerprint] 指纹脚本未注入，拒绝继续（否则页面会带真实指纹上报）');
    }

    const host = new URL(url).hostname;
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    let cookieCount = 0;

    for (const part of cookie.split(';')) {
      const kv = part.trim();
      const i = kv.indexOf('=');
      if (i < 1) continue;
      const r = await send('Network.setCookie', {
        name: kv.slice(0, i),
        value: kv.slice(i + 1),
        domain: host,
        path: '/',
        secure: true,
        expires,
      });
      if (!r.error && r.result?.success !== false) cookieCount += 1;
    }

    if (!cookieCount) throw new Error('cookie 注入失败');

    await send('Page.navigate', { url });
    await sleep(5000);

    const finalUrl = await evaluate('location.href');
    const title = await evaluate('document.title');
    const text = await evaluate('document.body ? document.body.innerText.slice(0, 200) : ""');

    return {
      browser: launched,
      cookieCount,
      url: finalUrl ?? url,
      title: title ?? '',
      // 落在登录/授权页说明 cookie 没被接受
      loggedIn: !/login|authentication/i.test(finalUrl ?? ''),
      hint: (text ?? '').split('\n').filter(Boolean).slice(0, 3).join(' | '),
      // 让前端能看出这条窗口到底走没走代理（排障关键：以为隔离了其实直连是最危险的）
      proxy: upstream ? { enabled: true, upstream } : { enabled: false },
      profileDir,
    };
  } finally {
    close();
  }
}

/**
 * 实测该店铺浏览器的**真实出口 IP**，并与记录的代理比对。
 *
 * 为什么单独一个动作、不塞进 openShop：探针要经代理加载一个外部页面 ——
 * 正常 1~3 秒，代理不通时要等到超时（20s）。塞进「打开店铺」会让一个常用动作
 * 平白多等；而它本质是**按需验证**，所以做成显式动作。
 *
 * 为什么必须在浏览器里测：Node 侧（undici ProxyAgent）与浏览器的 `--proxy-server`
 * 是两条独立链路，Node 测通不能推出浏览器走了代理 —— 那正是「盲复用 → 报告已隔离
 * 而实际直连」那个缺陷的场景。探针必须由**同一个 Chromium 实例**发出。
 *
 * 国家推不出来时 `countryFromProxy` 会抛 `COUNTRY_UNRESOLVED`，这里**不绕过**：
 * 否则会用错误的指纹启动一个浏览器，而实例台账只记 (profile, 代理)，
 * 后续「打开店铺」会把它当作一致实例复用 —— 反而造出一个没指纹的窗口。
 *
 * @param {{mallId?: string|number|null}} [opts]
 * @returns {Promise<object>} { browser, configured, exit, verdict, ok, reasons }
 */
export async function verifyProxyExit({ mallId = null } = {}) {
  const profileDir = profileDirFor(mallId);
  const { proxyServer } = await ensureRelay(mallId);
  const row = proxyServer ? proxyForMall(mallId) : null;

  const fp = fingerprintFor(mallId, row, fingerprintLevel());
  const browser = await ensureBrowser(profileDir, proxyServer, fp);

  const probe = await probeExitIp({ port: PORT });
  const configured = row
    ? { enabled: !!row.enabled, host: row.host, country: row.country ?? null, protocol: row.protocol }
    : null;
  const cmp = compareExitIp({ configured, exit: probe, error: probe.error });

  return {
    browser,
    mallId: mallId == null ? null : String(mallId),
    configured,
    exit: probe,
    ...cmp,
  };
}
