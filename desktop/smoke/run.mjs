/**
 * 桌面冒烟启动器：等 dev server 就绪 → 起 electron → 透传退出码
 *
 * 用法：node desktop/smoke/run.mjs [--e2e]
 *   --e2e  → 给子进程传 DESKTOP_SMOKE=e2e（走 desktop/smoke/dryrun-e2e.mjs，TASK-010 提供）
 *   无参数 → DESKTOP_SMOKE=1（走 desktop/main.mjs 内置断言）
 *
 * 只负责"等待 + 起壳 + 透传退出码"，不做任何断言；断言全在 main.mjs（渲染进程内同源执行）。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** 工作区根：desktop/smoke/run.mjs → 上两级 */
const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const MAIN = path.join(ROOT, 'desktop', 'main.mjs');

const WEB_URL = 'http://localhost:5173';
const API_URL = 'http://127.0.0.1:8787';
const READY_TIMEOUT_MS = 30000;
const POLL_INTERVAL_MS = 200;
const REQUEST_TIMEOUT_MS = 3000;

const argv = process.argv.slice(2);
const isE2e = argv.includes('--e2e');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(reason, detail) {
  console.log(`[desktop-smoke] FAIL ${reason}${detail ? ` ${detail}` : ''}`);
  process.exit(1);
}

/** 轮询等待某个 URL 可用（各 ≤30s、200ms 间隔） */
async function waitReady(url) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastError = 'timeout';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (res.ok) return { ok: true };
      lastError = `status ${res.status}`;
    } catch (e) {
      lastError = String(e?.message ?? e);
    }
    await delay(POLL_INTERVAL_MS);
  }
  return { ok: false, error: lastError };
}

/** electron 可执行文件路径：由 electron npm 包导出（等价于 node_modules/electron/dist/electron.exe） */
function resolveElectronBin() {
  try {
    const bin = require('electron');
    if (typeof bin === 'string' && fs.existsSync(bin)) return bin;
  } catch (e) {
    fail('electron-missing', String(e?.message ?? e));
  }
  fail('electron-missing', '请先 `npm i -D electron@^45.1.0`');
}

const web = await waitReady(WEB_URL);
if (!web.ok) fail('dev-server-timeout', `web ${WEB_URL} ${web.error}`);

const api = await waitReady(`${API_URL}/api/handshake`);
if (!api.ok) fail('dev-server-timeout', `api ${API_URL}/api/handshake ${api.error}`);

const child = spawn(resolveElectronBin(), [MAIN], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, DESKTOP_SMOKE: isE2e ? 'e2e' : '1' },
});

child.on('error', (e) => fail('spawn-electron', String(e?.message ?? e)));
child.on('exit', (code, signal) => {
  if (signal) fail('electron-signal', String(signal));
  process.exit(code ?? 1);
});
