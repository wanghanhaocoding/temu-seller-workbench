/**
 * 日日新生图 **页面** 冒烟 —— 真 Chromium 加载真页面，走完一次出图
 *
 *       npm run smoke:sensenova
 *
 * 三个关键做法：
 *   1. **前端必须落在 CORS 白名单里的端口**（5173/4173，见 api-server 的 ALLOWED_ORIGINS）。
 *      不肯改这个白名单是有理由的：它挡的是「浏览器里打开的恶意页面驱动本机后端」。
 *      POST 请求浏览器一定会带 Origin，换成别的端口就会被 403「来源不允许」——
 *      GET 不带 Origin 所以能过，于是这个坑只在写操作上炸，很容易排查半天。
 *   2. **后端端口可以任意**：页面走同源（VITE_API_BASE 指到 vite 自己），由 vite 的
 *      /api 代理转到本次起的后端。所以不必占用你本机 dev:all 在用的 8787。
 *   3. 到上游那一跳指向本地假上游（SENSENOVA_BASE_URL），不联网、不花配额；
 *      数据库与产物目录都指到临时目录，不碰真实库与真实图库。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.once('listening', () => s.close(() => resolve(true)));
  s.listen(port, '127.0.0.1');
});

if (!fs.existsSync(CHROME)) {
  console.error(`✗ 找不到 Chromium：${CHROME}（可用 CHROME_PATH 指定）`);
  process.exit(2);
}

// 前端端口必须落在 ALLOWED_ORIGINS 里，否则 POST 会被 403
const UI_CANDIDATES = [];
for (const p of [5173, 4173]) if (await portFree(p)) UI_CANDIDATES.push(p);
if (!UI_CANDIDATES.length) {
  console.error('✗ 5173 与 4173 都被占用了 —— 前端的来源必须在 api-server 的 CORS 白名单里。');
  console.error('  请先关掉正在跑的 npm run dev / dev:all 再重跑。');
  process.exit(2);
}
const UI_PORT = UI_CANDIDATES[0];
const API_PORT = await freePort();
const CDP_PORT = await freePort();

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${extra ? ` — ${extra}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-page-'));
const children = [];
const killAll = () => {
  for (const c of children) { try { c.kill(); } catch { /* 已退出 */ } }
};

// ── 假上游 ─────────────────────────────────────────────
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const upstream = http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    return res.end(PNG);
  }
  let raw = '';
  for await (const c of req) raw += c;
  let body = {};
  try { body = JSON.parse(raw); } catch { /* 交给断言暴露 */ }
  const n = Number(body?.n) || 1;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    created: 1713167890,
    data: Array.from({ length: n }, () => ({ url: `http://127.0.0.1:${upstreamPort}/img/x.png`, size: body.size })),
  }));
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamPort = upstream.address().port;

const cdpPort = CDP_PORT;

const logs = [];
const spawnLogged = (name, cmd, args, env) => {
  const c = spawn(cmd, args, { cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', (d) => logs.push(`[${name}] ${d}`));
  c.stderr.on('data', (d) => logs.push(`[${name}] ${d}`));
  children.push(c);
  return c;
};

async function waitHttp(url, maxMs, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (r.status < 500) return;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  throw new Error(`${label} 在 ${maxMs / 1000}s 内没起来`);
}

// ── CDP ────────────────────────────────────────────────
async function cdpConnect(port) {
  let list = [];
  for (let i = 0; i < 60; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      if (list.some((t) => t.type === 'page')) break;
    } catch { /* 还没起来 */ }
    await sleep(300);
  }
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('Chromium 里没有可用页面');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')); });

  let id = 0;
  const pending = new Map();
  const errors = [];
  const net = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'unknown');
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
      errors.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' '));
    }
    // 接口没成功时，光看页面是「什么都没发生」——把网络层记下来才看得到真正的原因
    if (m.method === 'Network.requestWillBeSent') {
      net.push(`-> ${m.params.request.method} ${m.params.request.url.replace(/^http:\/\/[^/]+/, '')}`);
    }
    if (m.method === 'Network.responseReceived') {
      net.push(`<- ${m.params.response.status} ${m.params.response.url.replace(/^http:\/\/[^/]+/, '')}`);
    }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    const ex = r.result?.exceptionDetails;
    if (ex) throw new Error(`页面里执行出错：${ex.exception?.description ?? ex.text}`);
    return r.result?.result?.value;
  };
  return { send, evaluate, errors, net, close: () => { try { ws.close(); } catch { /* 已关 */ } } };
}

/** 等到页面上某个表达式返回真（用于等 Vue 渲染完 / 等出图结果） */
async function waitFor(cdp, expr, maxMs, label) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < maxMs) {
    // evaluate 里抛错说明页面还没准备好（比如上下文还没建），继续等
    try {
      if (await cdp.evaluate(expr)) return true;
      lastErr = null;
    } catch (e) { lastErr = e.message; }
    await sleep(300);
  }
  // 超时几乎总是「页面本身就错了」，光说等不到没用 —— 把现场抓出来
  let diag = '（拿不到页面状态）';
  try {
    diag = JSON.stringify(await cdp.evaluate(`(() => ({
      url: location.href,
      ready: document.readyState,
      title: document.title,
      bodyLen: document.body ? document.body.innerText.length : -1,
      head: document.body ? document.body.innerText.slice(0, 160) : '',
      html: document.body ? document.body.innerHTML.slice(0, 200) : '',
    }))()`));
  } catch (e) { diag = `（页面已不可访问：${e.message}）`; }
  throw new Error(`等待超时：${label}（${maxMs / 1000}s）\n  页面诊断: ${diag}\n  求值报错: ${lastErr}\n  页面异常: ${cdp.errors.slice(0, 3).join(' | ') || '（无）'}\n  网络: ${cdp.net.join('\n        ') || '（无）'}`);
}

let exitCode = 0;
try {
  // 后端：临时库 + 临时产物目录 + 临时密钥文件 + 假上游。
  // 刻意**不**设 SENSENOVA_API_KEY，好让「保存密钥」这条路径在冒烟里真的被走到 ——
  // 上一版的洞就是它：按钮点下去报 keyInput is not defined，而冒烟全绿。
  spawnLogged('api', process.execPath, ['server/api-server.mjs'], {
    PORT: String(API_PORT),
    TEMU_DB_PATH: path.join(TMP, 'db.sqlite'),
    AI_CONFIG_PATH: path.join(TMP, 'ai-config.json'),
    SENSENOVA_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    SENSENOVA_API_KEY: '',
    SENSENOVA_OUT_DIR: path.join(TMP, 'out'),
    SENSENOVA_REF_DIR: path.join(TMP, 'refs'),
  });
  await waitHttp(`http://127.0.0.1:${API_PORT}/api/handshake`, 25000, 'api-server');

  // 前端 dev server。
  // VITE_API_BASE 指到 vite 自己的地址（同源，不触发 CORS），由 vite 的 /api 代理
  // 转到本次起的后端 —— 后端因此可以用任意空闲端口。
  // 注意：代理会把浏览器的 Origin 原样转给后端，所以 vite 端口必须在白名单里（上面已保证）。
  spawnLogged('web', process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(UI_PORT), '--strictPort'], {
    VITE_API_BASE: `http://127.0.0.1:${UI_PORT}`,
    VITE_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}`,
  });
  await waitHttp(`http://127.0.0.1:${UI_PORT}/`, 40000, 'vite dev server');

  // 浏览器（独立临时 profile，绝不碰你日常那个）
  spawnLogged('chrome', CHROME, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${path.join(TMP, 'chrome')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1600,1000',
    'about:blank',
  ], {});
  const cdp = await cdpConnect(cdpPort);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');

  const PAGE = `http://127.0.0.1:${UI_PORT}/pod/sensenova`;
  await cdp.send('Page.navigate', { url: PAGE });

  console.log('=== 页面加载 ===');
  await waitFor(cdp, "!!document.querySelector('.sn-page')", 90000, '页面根节点渲染');
  assertOk('路由 /pod/sensenova 能打开并渲染出页面', true);

  await waitFor(cdp, "document.body.innerText.includes('开始出图')", 15000, '出图按钮出现');
  assertOk('出图卡片渲染出「开始出图」按钮', true);
  // 设置是异步拉的，得等它回来再断言标题栏内容
  await waitFor(cdp, "document.body.innerText.includes('sensenova-u1.5-lite')", 20000, '设置加载完');
  assertOk('标题栏显示模型', (await cdp.evaluate("document.body.innerText.includes('sensenova-u1.5-lite')")) === true);
  assertOk('未配置密钥时显示提醒（本用例刻意不设 env key）',
    (await cdp.evaluate("document.body.innerText.includes('未配置密钥') || document.body.innerText.includes('未配置')")) === true);
  assertOk('图库卡片渲染出来了', (await cdp.evaluate("document.body.innerText.includes('图库')")) === true);
  assertOk('参考图区渲染出来了', (await cdp.evaluate("document.body.innerText.includes('参考图')")) === true);

  console.log('\n=== 侧栏导航 ===');
  const navOk = await cdp.evaluate(`(() => {
    const items = [...document.querySelectorAll('.app-side-menu .ant-menu-item, .ant-menu-item')];
    const hit = items.find((i) => (i.textContent || '').includes('日日新生图'));
    if (!hit) return false;
    hit.click();
    return true;
  })()`);
  assertOk('「AI设计」侧栏里有「日日新生图」入口', navOk === true);
  await sleep(800);
  assertOk('点它之后仍停在日日新页面（不是跳去别处）',
    (await cdp.evaluate("location.pathname")) === '/pod/sensenova', await cdp.evaluate('location.pathname'));

  console.log('\n=== 密钥卡片（这节必须存在：上一版就是它捧着 bug 而冒烟全绿）===');
  const errorToast = () => cdp.evaluate("(() => { const m = document.querySelector('.ant-message-error'); return m ? m.innerText.trim() : ''; })()");
  assertOk('未配置时「开始出图」不可用',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始出图')); return b ? b.disabled : null; })()`)) === true);

  assertOk('能往密钥框里输入',
    (await cdp.evaluate(`(() => {
      const i = document.querySelector('input[type=password]');
      if (!i) return false;
      i.value = 'sk-page-smoke-0001';
      i.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)) === true);
  await sleep(300);
  assertOk('点「保存」', (await cdp.evaluate(`(() => {
    // ant-design-vue 会在两个汉字的按钮里自动插空格（「保存」渲染成「保 存」），所以按去空白后比
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.replace(/\\s/g, '') === '保存');
    if (!b) return false; b.click(); return true;
  })()`)) === true);

  await waitFor(cdp, "(document.body.innerText.includes('密钥来自配置文件'))", 20000, '密钥保存生效');
  assertOk('保存后状态变为已配置且来源标为配置文件',
    (await cdp.evaluate("document.body.innerText.includes('密钥来自配置文件')")) === true);
  assertOk('保存过程没有报错提示', (await errorToast()) === '', await errorToast());

  console.log('\n=== 提示词与出图 ===');
  assertOk('提示词为空时「开始出图」是禁用的',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始出图')); return b ? b.disabled : null; })()`)) === true);

  await cdp.evaluate(`(() => {
    const ta = document.querySelector('textarea');
    ta.value = '页面冒烟：一只海獭宝宝漂浮在平静海面上';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(400);
  assertOk('填了提示词后按钮变为可用',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始出图')); return b && !b.disabled; })()`)) === true);

  assertOk('点击「开始出图」',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始出图')); b.click(); return true; })()`)) === true);

  // 立刻确认请求真的成功 —— 否则只能等 60s 超时才发现是 403「来源不允许」。
  // 用轮询而不是固定 sleep：CDP 事件到达时刻不稳定，固定等待会间歇性假红。
  const waitNet = async (re, maxMs) => {
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const hit = cdp.net.find(re);
      if (hit) return hit;
      await sleep(200);
    }
    return null;
  };
  const genReq = await waitNet((l) => l.includes('POST /api/sensenova/generate'), 15000);
  assertOk('确实发出了出图请求', !!genReq, genReq ?? '没有 POST');
  const genRes = await waitNet((l) => /^<- \d+ \/api\/sensenova\/generate$/.test(l), 40000);
  assertOk('出图请求返回 200', genRes?.startsWith('<- 200') === true, genRes ?? '没有响应');

  await waitFor(cdp, "document.querySelectorAll('img[src^=\"blob:\"]').length > 0", 60000, '出图结果出现');
  const imgCount = await cdp.evaluate("document.querySelectorAll('img[src^=\"blob:\"]').length");
  assertOk('结果图渲染到页面上（blob 预览）', imgCount > 0, `${imgCount} 张`);
  assertOk('出图过程没有报错提示', (await errorToast()) === '', await errorToast());
  assertOk('页面提示出图成功', (await cdp.evaluate("document.body.innerText.includes('本次结果')")) === true);

  // 图库会跟着刷新，产物也应出现在图库里
  await sleep(1200);
  assertOk('新出的图同时进了图库', (await cdp.evaluate("document.querySelectorAll('.gal-item').length")) > 0,
    `${await cdp.evaluate("document.querySelectorAll('.gal-item').length")} 项`);

  console.log('\n=== 复用参数（图库 → 表单）===');
  const reuseOk = await cdp.evaluate(`(() => {
    const a = [...document.querySelectorAll('.gal-item a')].find(x => x.textContent.includes('复用'));
    if (!a) return false; a.click(); return true;
  })()`);
  assertOk('图库每项都有「复用」入口', reuseOk === true);
  await sleep(400);
  assertOk('复用把提示词填回了表单',
    (await cdp.evaluate("document.querySelector('textarea').value")).includes('页面冒烟'),
    await cdp.evaluate("document.querySelector('textarea').value"));

  console.log('\n=== 参考图拖拽（新增路径，必须真投一次）===');
  const fileArrs = `const b64 = '${PNG.toString('base64')}';
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);`;
  const dropExpr = (names) => `(() => {
    const zone = document.querySelector('.ref-drop');
    if (!zone) return false;
    ${fileArrs}
    const dt = new DataTransfer();
    for (const n of ${JSON.stringify(names)}) dt.items.add(new File([arr], n, { type: 'image/png' }));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return true;
  })()`;

  assertOk('参考图区是可投放区且给了拖拽提示',
    (await cdp.evaluate("(() => { const z = document.querySelector('.ref-drop'); return !!z && z.innerText.includes('拖到这里'); })()")) === true);

  assertOk('拖入时投放区高亮（dragenter 生效）',
    (await cdp.evaluate(`(() => {
      const zone = document.querySelector('.ref-drop');
      ${fileArrs}
      const dt = new DataTransfer();
      dt.items.add(new File([arr], 'hover.png', { type: 'image/png' }));
      zone.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`)) === true);
  await sleep(300);
  assertOk('高亮 class 已加上', (await cdp.evaluate("!!document.querySelector('.ref-drop.dragging')")) === true);
  assertOk('拖离后高亮消失',
    (await cdp.evaluate(`(() => { document.querySelector('.ref-drop').dispatchEvent(new DragEvent('dragleave', { bubbles: true })); return true; })()`)) === true);
  await sleep(300);
  assertOk('高亮 class 已移除', (await cdp.evaluate("!!document.querySelector('.ref-drop.dragging')")) === false);

  const refBefore = await cdp.evaluate("document.querySelectorAll('.ref-item').length");
  assertOk('投一张图进去', (await cdp.evaluate(dropExpr(['dropped.png']))) === true);
  await waitFor(cdp, "document.querySelectorAll('.ref-item').length > 0", 25000, '拖入的参考图出现');
  assertOk('图片进入了参考图列表', (await cdp.evaluate("document.querySelectorAll('.ref-item').length")) === refBefore + 1);
  assertOk('拖入的参考图自动选中',
    (await cdp.evaluate("(() => { const i = [...document.querySelectorAll('.ref-item')].find(x => x.title.includes('dropped.png')); return !!i && i.classList.contains('on'); })()")) === true);
  const refRes = await waitNet((l) => /^<- \d+ \/api\/sensenova\/ref\?/.test(l), 20000);
  assertOk('上传请求返回 200', refRes?.startsWith('<- 200') === true, refRes ?? '没有响应');
  assertOk('拖拽上传没有报错提示', (await errorToast()) === '', await errorToast());

  // 名额超出时要被卡住，而不是把服务端写到 4 张以上
  const maxRefs = await cdp.evaluate("(() => { const m = document.body.innerText.match(/最多 (\\d+) 张/); return m ? Number(m[1]) : 4; })()");
  await cdp.evaluate(dropExpr(['x1.png', 'x2.png', 'x3.png', 'x4.png', 'x5.png', 'x6.png']));
  await sleep(2500);
  const refAfter = await cdp.evaluate("document.querySelectorAll('.ref-item').length");
  assertOk(`一次投 6 张会被卡到上限 ${maxRefs} 张内`, refAfter <= maxRefs, `实际 ${refAfter} 张`);

  console.log('\n=== 展平提取（透视校正）===');
  assertOk('展平提取卡片渲染出来了',
    (await cdp.evaluate("document.body.innerText.includes('展平提取')")) === true);
  assertOk('未选图时是投放区，给了拖拽提示',
    (await cdp.evaluate("(() => { const z = document.querySelector('.we-drop'); return !!z && z.innerText.includes('拖到这里'); })()")) === true);
  assertOk('页面上写清了「为什么不用出图来做提取」',
    (await cdp.evaluate("document.body.innerText.includes('为什么不用出图来做提取')")) === true);

  // 在页面里现造一张「斜拍的商品图」：平行四边形内画左半红 / 右半蓝 / 中间绿带。
  // 这样不用在 node 里写 PNG 编码器，而且对页面来说就是一张真正从 File 来的图。
  const made = await cdp.evaluate(`(async () => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 440;
    const g = c.getContext('2d');
    g.fillStyle = '#f0e0d0'; g.fillRect(0, 0, 640, 440);          // 「地板」
    const P = [{ x: 120, y: 90 }, { x: 560, y: 40 }, { x: 600, y: 340 }, { x: 160, y: 390 }];
    const W = 200; const H = 120;
    g.save();
    g.beginPath();
    g.moveTo(P[0].x, P[0].y); g.lineTo(P[1].x, P[1].y); g.lineTo(P[2].x, P[2].y); g.lineTo(P[3].x, P[3].y);
    g.closePath(); g.clip();
    g.setTransform((P[1].x - P[0].x) / W, (P[1].y - P[0].y) / W, (P[3].x - P[0].x) / H, (P[3].y - P[0].y) / H, P[0].x, P[0].y);
    g.fillStyle = '#ff0000'; g.fillRect(0, 0, W / 2, H);
    g.fillStyle = '#0000ff'; g.fillRect(W / 2, 0, W / 2, H);
    g.fillStyle = '#00c000'; g.fillRect(0, H * 0.42, W, H * 0.16);
    g.restore();
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], 'shop-photo.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const zone = document.querySelector('.we-drop');
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return { w: c.width, h: c.height, P };
  })()`);
  assertOk('把一张商品图拖进投放区', made && made.w === 640, JSON.stringify(made?.P?.[0]));

  await waitFor(cdp, "!!document.querySelector('.we-stage')", 20000, '取景台出现');
  await sleep(500);
  assertOk('图片已载入并显示原图尺寸 640×440',
    (await cdp.evaluate("document.body.innerText.includes('640×440')")) === true);

  // 用真的 CDP 鼠标事件去点四个角（走完整 PointerEvent 路径，含 setPointerCapture）
  const geom = await cdp.evaluate("(() => { const r = document.querySelector('.we-stage').getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; })()");
  const natural = [[120, 90], [560, 40], [600, 340], [160, 390]];
  for (const [nx, ny] of natural) {
    const cx = geom.l + (nx / 640) * geom.w;
    const cy = geom.t + (ny / 440) * geom.h;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1, pointerType: 'mouse' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1, pointerType: 'mouse' });
    await sleep(250);
  }
  assertOk('四个角都点上了（4/4）',
    (await cdp.evaluate("document.body.innerText.includes('已点 4/4')")) === true);
  assertOk('画出了四边形的预览轮廓',
    (await cdp.evaluate("!!document.querySelector('.we-poly')")) === true);

  const outSize = await cdp.evaluate("(() => { const v = [...document.querySelectorAll('.we-out input')].map(i => Number(i.value)); return v; })()");
  assertOk('自动估了输出尺寸（不凭空放大：接近角点四边形的真实边长）',
    outSize[0] >= 400 && outSize[0] <= 520 && outSize[1] >= 240 && outSize[1] <= 340, `估算 ${outSize.join('×')}`);

  assertOk('点「展平」',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.replace(/\\s/g, '') === '展平'); if (!b) return false; b.click(); return true; })()`)) === true);
  await waitFor(cdp, "!!document.querySelector('.we-result-box img')", 40000, '展平结果出现');
  await sleep(600);

  // 看结果图**里面的像素**：只断言「出现了图」等于没测
  const got = await cdp.evaluate(`(() => {
    const img = document.querySelector('.we-result-box img');
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const px = (fx, fy) => { const x = Math.floor(fx * c.width); const y = Math.floor(fy * c.height); const i = (y * c.width + x) * 4; return [d[i], d[i+1], d[i+2]]; };
    return { w: c.width, h: c.height, left: px(0.25, 0.25), right: px(0.75, 0.25), mid: px(0.5, 0.5), corner: px(0.02, 0.02) };
  })()`);
  const isNear = (c, t, tol = 60) => c.every((v, i) => Math.abs(v - t[i]) < tol);
  assertOk('展平结果尺寸与估算一致', got.w === outSize[0] && got.h === outSize[1], `${got.w}×${got.h}`);
  assertOk('结果左半是红的（原来那块被斜拍压变形了）', isNear(got.left, [255, 0, 0]), got.left.join(','));
  assertOk('结果右半是蓝的', isNear(got.right, [0, 0, 255]), got.right.join(','));
  assertOk('结果中间的绿带回到了水平正中', isNear(got.mid, [0, 192, 0]), got.mid.join(','));
  assertOk('结果图上没有残留「地板」背景色', !isNear(got.corner, [240, 224, 208], 20), got.corner.join(','));
  assertOk('展平过程没有报错提示', (await errorToast()) === '', await errorToast());

  assertOk('「设为参考图」把展平结果送进了参考图库',
    (await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.we-result-head button')].find(x => x.textContent.includes('设为参考图')); if (!b) return false; b.click(); return true; })()`)) === true);
  const refUp = await waitNet((l) => /^<- \d+ \/api\/sensenova\/ref\?name=flat-/.test(l), 20000);
  assertOk('设为参考图的请求返回 200', refUp?.startsWith('<- 200') === true, refUp ?? '没有响应');

  console.log('\n=== 页面无 JS 异常 ===');
  // 过滤掉与 Temu 登录态相关的（本脚本没登录 Temu，/api/session 会失败，属预期）
  const real = cdp.errors.filter((e) => !/api\/session|读取进度|Network Error|Failed to load resource/i.test(e));
  assertOk('控制台无未预期异常', real.length === 0, real.slice(0, 3).join(' | '));

  cdp.close();
} catch (e) {
  console.error(`\n✗ 冒烟失败：${e.message}`);
  console.error(logs.join('').slice(-2000));
  exitCode = 1;
} finally {
  killAll();
  upstream.close();
  await sleep(500);
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n=== 收尾 ===');
  console.log(`  临时目录已清理：${!fs.existsSync(TMP)}`);
}

console.log(`\n${bad === 0 && exitCode === 0 ? '🎉 页面冒烟通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 && exitCode === 0 ? 0 : 1);
