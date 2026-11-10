/**
 * 自动登录 —— 一条命令完成
 *
 * 用法：
 *   npm run login              # 完整登录
 *   npm run login -- --headless   # 无界面（可能被风控）
 *
 * 流程：
 *   1. 启动 Chromium（用已有 profile，降低风控概率）
 *   2. 打开登录页，切「手机号登录」
 *   3. 勾选协议、填账号密码
 *   4. 提交
 *   5. 等跳转成功
 *   6. 提取中国站 cookie → 换票 → 保存 data/session.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { obtainCode, chinaUserInfo, exchangeToGlobal } from './server/login.mjs';
import { deriveFingerprint, buildInjectScript, countryFromProxy, DEFAULT_COUNTRY } from './server/fingerprint.mjs';
import {
  cdpAlive,
  clearInstanceLedger,
  closeBrowserViaCdp,
  isInstanceCongruent,
  profileHolderPids,
  readInstanceLedger,
  writeInstanceLedger,
} from './server/browser-instance.mjs';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
// profile 由调用方按店铺下传（server/temu-browser.mjs#profileDirFor）；单跑时用默认
const PROFILE = process.env.TEMU_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/7009';
// 本地中转地址（server/proxy-relay.mjs 起的 HTTP 代理）。
// 为什么不能直接给 Chromium socks5://user:pass@… —— Chromium 不支持带认证的 SOCKS5。
const PROXY_SERVER = process.env.TEMU_PROXY_SERVER || null;

// 指纹（登录是最先接触平台的环节，必须与后续「打开店铺」用同一套，否则同店指纹漂移）
const FP_LEVEL = ['full', 'conservative', 'off'].includes(String(process.env.TEMU_FINGERPRINT_LEVEL || ''))
  ? String(process.env.TEMU_FINGERPRINT_LEVEL)
  : 'full';
const FP_COUNTRY = process.env.TEMU_PROXY_COUNTRY || DEFAULT_COUNTRY;
const FP = deriveFingerprint({ mallId: process.env.TEMU_MALL_ID || path.basename(PROFILE), country: FP_COUNTRY, level: FP_LEVEL });
const PORT = Number(process.env.CDP_PORT ?? 9224);
const LOGIN_URL = 'https://seller.kuajingmaihuo.com/login';

// 凭据来源：默认全局 data/credentials.json；调用方可以传一个**临时凭据文件**进来
// （TEMU_CRED_FILE）—— 这样就能“用某一行的账号密码登录”，而且**密码不进命令行**
// （命令行会出现在进程列表里，能被同机器其他进程看到）。
const CRED_FILE = process.env.TEMU_CRED_FILE
  ? path.resolve(process.env.TEMU_CRED_FILE)
  : path.resolve('data/credentials.json');
const SESSION_FILE = path.resolve('data/session.json');

const log = (s) => console.log(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 前置检查 ────────────────────────────────────────
if (!fs.existsSync(CRED_FILE)) {
  console.error('❌ 缺少凭据文件 data/credentials.json');
  console.error('   创建方式：');
  console.error('   echo \'{"loginName":"手机号","password":"密码"}\' > data/credentials.json');
  process.exit(1);
}
const cred = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'));
log(`账号: ${cred.loginName}`);

// ── 启动浏览器 ──────────────────────────────────────
log('\n[1/6] 启动浏览器');

const launch = () => {
  const args = [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
  ];
  if (FP.level !== 'off') {
    args.push(`--lang=${FP.launch.lang}`);
    args.push(`--window-size=${FP.launch.windowSize}`);
    args.push(`--accept-lang=${FP.launch.acceptLanguage}`);
    log(`  指纹: ${FP.countryLabel} tz=${FP.inject.timezone} lang=${FP.launch.lang} level=${FP.level}`);
  } else {
    args.push('--window-size=1400,1000');
  }
  if (PROXY_SERVER) {
    args.push(`--proxy-server=${PROXY_SERVER}`);
    // WebRTC 走 UDP 会绕过 HTTP 代理直接暴露本机 IP，必须禁用
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    log(`  使用代理中转: ${PROXY_SERVER}`);
  }
  args.push(LOGIN_URL);
  spawn(CHROME, args, { detached: true, stdio: 'ignore' }).unref();
  writeInstanceLedger(PROFILE, { port: PORT, proxyServer: PROXY_SERVER, startedBy: 'auto-login' });
};

// 端口上的实例必须与本次的 (profile, 代理) **完全一致**才能复用。
// 登录是最先接触平台的环节，复用错实例的后果最严重：可能在无代理的窗口里登录，
// 于是平台看到「本机 IP 登录、随后代理 IP 操作」——这正是最敏感的矛盾信号。
if (await cdpAlive(PORT)) {
  const ledger = readInstanceLedger(PROFILE, PORT);
  if (isInstanceCongruent(ledger, PROFILE, PROXY_SERVER)) {
    log(`  端口 ${PORT} 上的实例与本店铺一致，复用`);
  } else {
    log(`  端口 ${PORT} 上的实例与本店铺不一致`
      + `（要求 profile=${PROFILE} proxy=${PROXY_SERVER ?? 'direct'}`
      + `；实为 ${ledger ? `profile=${ledger.profileDir} proxy=${ledger.proxyServer ?? 'direct'}` : '无台账 / 非本工具启动'}）→ 关闭后重开`);
    if (!(await closeBrowserViaCdp(PORT))) {
      console.error('❌ 旧实例与本店铺不一致且无法关闭：拒绝复用（复用会让实际出口与报告不符）。请手动关闭该 Chromium 窗口后重试。');
      process.exit(1);
    }
    clearInstanceLedger(PROFILE, PORT);
    // 等 profile 的 SingletonLock 释放，否则新实例会以为自己「已在运行」而直接退出
    await sleep(300);
    launch();
  }
} else {
  // 端口空闲 ≠ profile 空闲：`--keep-open` 留下的窗口 / 崩溃残留可能还占着 `--user-data-dir`
  // 却没有调试端口。此时 Chromium 会把启动请求**交给已有实例后自己退出**，端口永远起不来，
  // 而调用方只能看到一句「浏览器启动失败」—— 真正原因完全不出现（实测踩到）。
  // 所以先把「谁占着这个 profile」查出来，让它失败在真正的原因上。
  const holders = profileHolderPids(PROFILE);
  if (holders.length) {
    console.error(`❌ 该店铺的浏览器已在运行（PID ${holders.join(', ')}）但没有调试端口，无法复用也无法接管。`);
    console.error(`   请手动关掉那个 Chromium 窗口（profile: ${PROFILE}），或直接结束这些进程后重试。`);
    process.exit(1);
  }
  launch();
}

// 等端口
let ready = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  try {
    await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) });
    ready = true; break;
  } catch {}
}
if (!ready) {
  // 启动后端口仍未就绪 —— 最常见的原因就是上面那种「已有实例接管了」；
  // 复查一次，把真正的原因说出来，而不是只丢一句“浏览器启动失败”。
  const holders = profileHolderPids(PROFILE);
  if (holders.length) {
    console.error(`❌ 浏览器启动失败：profile 已被另一个实例占用（PID ${holders.join(', ')}，没有调试端口）。`);
    console.error(`   请关掉那个 Chromium 窗口（profile: ${PROFILE}）后重试。`);
  } else {
    console.error('❌ 浏览器启动失败');
  }
  process.exit(1);
}
log('  就绪');

// ── CDP ─────────────────────────────────────────────
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let msgId = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const id = ++msgId; pending.set(id, res);
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
  return r.result?.result?.value;
};
const close = () => { try { ws.close(); } catch {} };

// ── 注入指纹（必须在任何导航之前）──────────────────
// Page.addScriptToEvaluateOnNewDocument 只对「之后创建的文档」生效，
// 所以必须早于首次 location.href 赋值；否则登录页已带真实指纹上报。
if (FP.level !== 'off') {
  const src = buildInjectScript(FP);
  await send('Page.enable');
  const r = await send('Page.addScriptToEvaluateOnNewDocument', { source: src });
  if (r.error) {
    console.error('❌ 指纹注入失败：' + (r.error.message || JSON.stringify(r.error)));
    process.exit(1);
  }
  log('  ✓ 指纹已注入（导航前）');
}

// ── 检查是否已登录 ──────────────────────────────────
log('\n[2/6] 检查登录状态');
await ev(`location.href = ${JSON.stringify(LOGIN_URL)}`);
await sleep(6000);

let url = await ev('location.href');
if (!/login/.test(url)) {
  log('  ✓ 已是登录状态，跳过');
} else {
  // 切到手机号登录
  log('\n[3/6] 填写表单');
  await ev(`(() => {
    const el = [...document.querySelectorAll('div,span,button,a')].find(e => (e.innerText||'').trim() === '手机号登录');
    if (el) el.click();
    return true;
  })()`);
  await sleep(2500);

  // 填表 + 勾选协议
  const filled = JSON.parse(await ev(`JSON.stringify((() => {
    function setVal(el, v) {
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    const ins = [...document.querySelectorAll('input')].filter(el => el.getBoundingClientRect().width > 0);
    const phone = ins.find(el => /手机号/.test(el.placeholder || ''));
    const pass = ins.find(el => el.type === 'password');
    if (!phone || !pass) return { ok: false, reason: '找不到输入框' };
    setVal(phone, ${JSON.stringify(cred.loginName)});
    setVal(pass, ${JSON.stringify(cred.password)});
    const cb = document.querySelector('input[type=checkbox]');
    if (cb && !cb.checked) cb.click();
    return { ok: true, phone: phone.value, passLen: pass.value.length, agreed: cb ? cb.checked : null };
  })())`));

  if (!filled.ok) { console.error('  ❌', filled.reason); close(); process.exit(1); }
  log(`  手机号 ${filled.phone} | 密码 ${filled.passLen} 位 | 协议 ${filled.agreed}`);

  await sleep(1200);

  // 提交
  log('\n[4/6] 提交登录');
  const clicked = await ev(`(() => {
    const btns = [...document.querySelectorAll('button,div[role=button]')].filter(e => {
      const t = (e.innerText||'').trim();
      const rc = e.getBoundingClientRect();
      return rc.width > 40 && rc.height > 25 && /登\\s*录/.test(t) && !/中/.test(t);
    });
    if (!btns.length) return null;
    btns[0].click();
    return btns[0].innerText.trim();
  })()`);
  if (!clicked) { console.error('  ❌ 找不到登录按钮'); close(); process.exit(1); }
  log(`  已点击「${clicked}」`);

  // 等待跳转
  log('\n[5/6] 等待登录结果');
  let ok = false;
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    url = await ev('location.href');
    if (!/login/.test(url)) { ok = true; break; }
    const txt = await ev('document.body.innerText.slice(0, 200)');
    if (/验证码|短信|滑动|安全验证|异常/.test(txt)) {
      log('  ⚠ 需要人工验证');
      log('  页面提示: ' + txt.split('\n').filter(Boolean).slice(0, 5).join(' | '));
      log('\n  请在浏览器窗口中完成验证，然后重新运行 npm run login');
      close();
      process.exit(2);
    }
  }

  if (!ok) {
    const txt = await ev('document.body.innerText.slice(0, 300)');
    console.error('  ❌ 登录未成功，页面仍是登录页');
    console.error('  提示: ' + txt.split('\n').filter(Boolean).slice(0, 8).join(' | '));
    close();
    process.exit(1);
  }
  log(`  ✓ 登录成功 → ${url.replace(/^https?:\/\/[^/]+/, '')}`);
}

// ── 提取并换票 ──────────────────────────────────────
log('\n[6/6] 建立国际站会话');
const ck = await send('Network.getCookies', { urls: ['https://seller.kuajingmaihuo.com/'] });
const cookies = ck.result?.cookies ?? [];
close();

if (!cookies.length) { console.error('  ❌ 未获取到 cookie'); process.exit(1); }
const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
log(`  中国站 cookie ${cookies.length} 个`);

// 下面三个换票请求也必须走代理（PROXY_SERVER 是本机中转地址）。
// 否则「浏览器登录走代理、换票走本机 IP」= 同账号短时间内跨地区，是平台最敏感的矛盾信号。
const info = await chinaUserInfo(cookieHeader, { proxy: PROXY_SERVER });
const mall = info.companyList?.[0]?.malInfoList?.[0];
if (!mall) { console.error('  ❌ 账号下没有店铺'); process.exit(1); }
log(`  账号 ${info.userId} | 店铺 ${mall.mallName}`);

const code = await obtainCode(cookieHeader, { proxy: PROXY_SERVER });
const gl = await exchangeToGlobal(code, mall.uniqueId, { proxy: PROXY_SERVER });

fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
fs.writeFileSync(SESSION_FILE, JSON.stringify({
  // loginName = 本次登录用的手机号。记下来是为了回答“当前会话属于哪个账号”——
  // 账号页的「登录」靠它做前置校验，避免拿 B 账号的凭据登进 A 店铺的 profile（串店）。
  profile: { userId: info.userId, mallId: mall.mallId, mallName: mall.mallName, loginName: cred.loginName },
  chinaCookie: cookieHeader,
  globalCookie: [...gl.cookies, `mallid=${mall.mallId}`].join('; '),
  savedAt: new Date().toISOString(),
}, null, 2), { mode: 0o600 });

log(`  国际站 cookie: ${gl.cookies.map((x) => x.split('=')[0]).join(', ')}`);
log(`\n✅ 全部完成`);
log(`   会话已保存: ${SESSION_FILE}`);
log(`   重启 API 服务即可使用: npm run dev:api`);

// ── 收尾：关闭浏览器 ──────────────────────────────────
if (!process.argv.includes('--keep-open')) {
  try {
    const tabs = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    for (const t of tabs) {
      if (t.type === 'page') {
        await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`, { method: 'PUT' }).catch(() => {});
      }
    }
    log('   浏览器已关闭（加 --keep-open 可保留）');
  } catch {}
}
