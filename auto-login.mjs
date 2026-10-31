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

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
const PROFILE = process.env.TEMU_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/7009';
const PORT = Number(process.env.CDP_PORT ?? 9224);
const LOGIN_URL = 'https://seller.kuajingmaihuo.com/login';

const CRED_FILE = path.resolve('data/credentials.json');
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
// 先关掉同端口的旧实例
try {
  const old = await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) })).json();
  log('  已有实例在运行，复用');
} catch {
  const args = [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000',
    LOGIN_URL,
  ];
  spawn(CHROME, args, { detached: true, stdio: 'ignore' }).unref();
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
if (!ready) { console.error('❌ 浏览器启动失败'); process.exit(1); }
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

const info = await chinaUserInfo(cookieHeader);
const mall = info.companyList?.[0]?.malInfoList?.[0];
if (!mall) { console.error('  ❌ 账号下没有店铺'); process.exit(1); }
log(`  账号 ${info.userId} | 店铺 ${mall.mallName}`);

const code = await obtainCode(cookieHeader);
const gl = await exchangeToGlobal(code, mall.uniqueId);

fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
fs.writeFileSync(SESSION_FILE, JSON.stringify({
  profile: { userId: info.userId, mallId: mall.mallId, mallName: mall.mallName },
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
