/**
 * Electron 桌面壳主进程（Node22 ESM）
 *
 * 入口显式指定：`electron desktop/main.mjs`（刻意**不**在 package.json 里加 `main` 字段，
 * 那样会把 web 端的 vite 工程也变成"可以被 electron 跑"的形态，边界反而含糊）。
 *
 * 设计要点（与 docs/contracts/README.md 的 L1/L2 边界一致）：
 *   1. 桌面壳**复用**同一份渲染层（同一个 index.html + 同一个 src/ + 同一个 vite dev server），
 *      不复制、不分叉任何 UI 文件；壳只负责"开一个窗口去加载 http://localhost:5173"。
 *   2. 渲染层来源必须是 HTTP（Vite dev 5173 / vite preview 4173），**不能是 file://**：
 *      src/router/index.js 用 createWebHistory，file:// 下路由与 CORS（Origin: null）都不成立，
 *      而且 file:// 会迫使后端 ALLOWED_ORIGINS 新增一项，或者前端关掉浏览器同源安全策略 —— 两者都被安全边界禁止。
 *      （被禁用的那个开关的确切名称与理由写在 desktop/README.md 第 3 节；本文件刻意不出现该开关名，
 *        这样一条 grep 就能确认壳代码里没有放宽同源限制。）
 *      这两个默认/备用 origin 本来就已在 server/api-server.mjs 的 ALLOWED_ORIGINS 里，
 *      所以本任务**新增白名单项数 = 0**。
 *   3. 安全开关不放宽：contextIsolation:true + nodeIntegration:false + sandbox:true，
 *      且**绝不**关闭浏览器同源安全策略（那会把后端的 CORS 白名单保护整个抹掉）。
 *   4. 渲染层访问本地后端只有一条链路：同源 fetch/axios + X-API-Token（见 src/api/http.js），
 *      preload 不提供任何 fs/ipc/process 旁路。
 */

import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 渲染层地址：默认 Vite dev；生产预览用 DESKTOP_RENDERER_URL=http://127.0.0.1:4173 */
const RENDERER_URL = process.env.DESKTOP_RENDERER_URL ?? 'http://localhost:5173';

/** 后端地址（只用于冒烟断言；生产链路由渲染层自己走 src/api/http.js） */
const API_BASE = process.env.DESKTOP_API_BASE ?? 'http://127.0.0.1:8787';

const PRELOAD_PATH = fileURLToPath(new URL('./preload.mjs', import.meta.url));

/** 冒烟证据：`data/evidence/` 当前不存在，写盘前必须 mkdirSync(recursive) */
const EVIDENCE_DIR = path.join(process.cwd(), 'data', 'evidence');
const EVIDENCE_PNG = path.join(EVIDENCE_DIR, 'desktop-smoke.png');
const MIN_PNG_BYTES = 10000;

const MAX_LOAD_RETRIES = 40;
const RETRY_INTERVAL_MS = 500;

/** '' = 交互模式；'1' = 内置冒烟断言；'e2e' = 交给 desktop/smoke/dryrun-e2e.mjs（TASK-010） */
const SMOKE = process.env.DESKTOP_SMOKE ?? '';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createWindow() {
  return new BrowserWindow({
    width: 1440,
    height: 900,
    show: !SMOKE, // 冒烟不弹窗；desktop:dev 才是可见窗口
    title: 'Temu Seller Workbench',
    backgroundColor: '#f0f2f5',
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
}

/**
 * 加载渲染层，失败最多重试 40 次 × 500ms（dev server 还没起来时别把窗口打死）。
 * did-fail-load / ERR_CONNECTION_REFUSED 都会让 loadURL 的 promise reject。
 */
async function loadWithRetry(win, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_LOAD_RETRIES; attempt += 1) {
    try {
      await win.loadURL(url);
      return { ok: true, attempts: attempt };
    } catch (e) {
      lastError = e;
      if (attempt < MAX_LOAD_RETRIES) await delay(RETRY_INTERVAL_MS);
    }
  }
  return { ok: false, attempts: MAX_LOAD_RETRIES, error: String(lastError?.message ?? lastError) };
}

/** 等 Vue 首屏挂载（.app-logo 来自 src/App.vue），而不是只看 loadURL 返回 */
async function waitForFirstPaint(win, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const mounted = await win.webContents.executeJavaScript('!!document.querySelector(".app-logo")');
      if (mounted) return true;
    } catch {
      // 渲染进程还没起来，继续等
    }
    await delay(250);
  }
  return false;
}

/**
 * 冒烟断言脚本：在**渲染进程**里同源执行，用渲染层自己的 fetch 走同一条鉴权链路
 * （handshake 取 token → 带 X-API-Token 请求），不绕过后端校验。
 * 返回值**绝不**包含 token 原文，只回 tokenOk 布尔位。
 */
const SMOKE_SCRIPT = `(async () => {
  const title = document.title;
  const logo = (document.querySelector('.app-logo')?.textContent ?? '').trim();
  const shell = window.__DESKTOP__?.shell ?? null;
  if (shell !== 'electron') {
    return { ok: false, step: 'preload', reason: 'window.__DESKTOP__.shell=' + String(shell) };
  }
  if (!logo) return { ok: false, step: 'renderer', reason: '.app-logo 文案为空' };
  let step = 'handshake';
  try {
    const hs = await fetch(${JSON.stringify(`${API_BASE}/api/handshake`)});
    if (!hs.ok) return { ok: false, step, reason: 'handshake status ' + hs.status };
    const { token } = await hs.json();
    if (!token) return { ok: false, step, reason: 'handshake 未返回 token' };
    step = 'tasks';
    const res = await fetch(${JSON.stringify(`${API_BASE}/api/tasks`)}, { headers: { 'X-API-Token': token } });
    if (!res.ok) return { ok: false, step, reason: 'tasks status ' + res.status };
    const json = await res.json();
    // GET /api/tasks 返回 { items, running }（见 server/api-server.mjs），兼容数组形态
    const items = Array.isArray(json) ? json : (Array.isArray(json?.items) ? json.items : []);
    return { ok: true, step: 'done', title, logo, shell, tasks: items.length, tokenOk: true };
  } catch (e) {
    return { ok: false, step, reason: String(e?.message ?? e) };
  }
})()`;

/** 等路由内容真正画出来（截图才有证据价值；vite 冷启动时首帧可能只有外壳） */
async function waitForContentPaint(win, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const painted = await win.webContents.executeJavaScript(
        '!!document.querySelector(".ant-layout-content .ant-card, .ant-layout-content .ant-table")',
      );
      if (painted) return true;
    } catch {
      // 继续等
    }
    await delay(250);
  }
  return false;
}

/** 截图存 data/evidence/desktop-smoke.png；隐藏窗口首帧可能拿到空图，做一次可见重试 */
async function captureEvidence(win) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  let bytes = 0;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const image = await win.webContents.capturePage();
    const buf = image.toPNG();
    bytes = buf.length;
    if (bytes > MIN_PNG_BYTES) {
      fs.writeFileSync(EVIDENCE_PNG, buf);
      return bytes;
    }
    if (attempt === 1) {
      console.log('[desktop-smoke] note: 隐藏窗口首帧截图偏小，改为 showInactive 后重试');
      win.showInactive();
    }
    await delay(600);
  }
  const image = await win.webContents.capturePage();
  const buf = image.toPNG();
  fs.writeFileSync(EVIDENCE_PNG, buf);
  return buf.length;
}

/** DESKTOP_SMOKE=1：内置断言，退出码 0/1 */
async function runBuiltinSmoke(win) {
  const fail = (step, reason) => {
    console.log(`[desktop-smoke] FAIL ${step} ${reason}`);
    app.exit(1);
  };

  const painted = await waitForFirstPaint(win);
  if (!painted) return fail('first-paint', 'renderer 未挂载 .app-logo（20s 超时）');

  if (!(await waitForContentPaint(win))) {
    console.log('[desktop-smoke] note: 路由内容 15s 内未画出，截图可能只有外壳（不影响断言）');
  }

  let result;
  try {
    result = await win.webContents.executeJavaScript(SMOKE_SCRIPT);
  } catch (e) {
    return fail('executeJavaScript', String(e?.message ?? e));
  }
  if (!result?.ok) return fail(result?.step ?? 'unknown', result?.reason ?? '未知原因');
  if (!Number.isInteger(result.tasks) || result.tasks < 15) {
    return fail('tasks', `任务 tab 数 ${result.tasks} < 15`);
  }

  let bytes;
  try {
    bytes = await captureEvidence(win);
  } catch (e) {
    return fail('capturePage', String(e?.message ?? e));
  }
  if (bytes <= MIN_PNG_BYTES) {
    return fail('capturePage', `${EVIDENCE_PNG} 仅 ${bytes} 字节（要求 > ${MIN_PNG_BYTES}）`);
  }

  // 单行机器可读输出；token 只出现 ok 位，不回显原文
  console.log(
    `[desktop-smoke] OK renderer=${RENDERER_URL} title=${result.title} logo=${result.logo}` +
      ` tasks=${result.tasks} token=ok electron=${process.versions.electron}`,
  );
  console.log(`[desktop-smoke] evidence=${EVIDENCE_PNG} bytes=${bytes}`);
  app.exit(0);
}

/** DESKTOP_SMOKE=e2e：交给 TASK-010 提供的 dryrun-e2e 模块（本任务只留分发点） */
async function runE2e(win) {
  let mod = null;
  try {
    mod = await import('./smoke/dryrun-e2e.mjs');
  } catch {
    mod = null;
  }
  if (!mod || typeof mod.runDryrunE2e !== 'function') {
    console.log('[desktop-smoke] SKIP e2e 模块缺失（TASK-010 未落地）');
    app.exit(2);
    return;
  }
  const code = await mod.runDryrunE2e({ win, app, rendererUrl: RENDERER_URL, apiBase: API_BASE });
  app.exit(Number.isInteger(code) ? code : 0);
}

app.whenReady().then(async () => {
  const win = createWindow();

  if (SMOKE === 'e2e') {
    const loaded = await loadWithRetry(win, RENDERER_URL);
    if (!loaded.ok) {
      console.log(`[desktop-smoke] FAIL load ${loaded.error}`);
      app.exit(1);
      return;
    }
    await runE2e(win);
    return;
  }

  if (SMOKE === '1') {
    const loaded = await loadWithRetry(win, RENDERER_URL);
    if (!loaded.ok) {
      console.log(`[desktop-smoke] FAIL load renderer=${RENDERER_URL} attempts=${loaded.attempts} ${loaded.error}`);
      app.exit(1);
      return;
    }
    await runBuiltinSmoke(win);
    return;
  }

  // 交互模式：重试耗尽也保留窗口（页面会显示 ERR_CONNECTION_REFUSED），便于排查
  const loaded = await loadWithRetry(win, RENDERER_URL);
  if (!loaded.ok) {
    console.error(`[desktop] 渲染层加载失败（重试 ${loaded.attempts} 次）：${loaded.error}`);
    console.error('[desktop] 先跑 `npm run dev:all`（或 `npm run desktop:dev`）再开窗口');
  }

  app.on('window-all-closed', () => app.quit());
});
