/**
 * 淘金出海「推送前核对」—— 把 extension/taojin-compare/panel.js 注入淘金专用窗口
 *
 * 面板源码只有一份（就在浏览器扩展目录里）：日常浏览器装扩展用它，专用窗口由本模块注入同一份。
 *
 * 做法：每 5 秒看一眼专用窗口（CDP 9226）里的淘金页面，没注入（或注入的是旧版本）就注入一次。
 * 整页刷新后 window 会清空，下一轮自动补注；单页路由切换不受影响。
 * 窗口没开 → 什么都不做（不替用户开窗口）。
 *
 * 安全边界：面板只调只读接口（订单列表 / 换图片地址），标记存页面 localStorage，不写淘金数据。
 * 环境变量 TAOJIN_COMPARE=off 可整体关掉。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { TAOJIN_PORT, cdpAlive } from './taojin-web.mjs';

const PANEL_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'taojin-compare', 'panel.js');
export const INJECT_INTERVAL_MS = 5_000;

const state = {
  enabled: process.env.TAOJIN_COMPARE !== 'off',
  pages: 0, injected: 0, lastInjectAt: null, lastError: null,
};

/** 面板源码 + 内容哈希（改了 panel.js，哈希变了，页面里的旧版会被替换） */
function panelSource() {
  const src = fs.readFileSync(PANEL_FILE, 'utf8');
  return { src, hash: crypto.createHash('sha1').update(src).digest('hex').slice(0, 12) };
}

export function buildInjectExpression({ src, hash } = panelSource()) {
  return `(() => {
  const h = ${JSON.stringify(hash)};
  const cur = window.__qwPushCompare;
  if (cur && cur.hash === h) return 'present';
  try { cur && cur.destroy && cur.destroy(); } catch (e) {}
  window.__qwPushCompare = undefined;
${src}
  ;if (window.__qwPushCompare) window.__qwPushCompare.hash = h;
  return 'injected';
})()`;
}

/** 对单个页面跑一段表达式（短连接，跑完就关） */
async function evalOnTarget(wsUrl, expression, timeoutMs = 8000) {
  const ws = new WebSocket(wsUrl);
  try {
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('连不上淘金页面（CDP）')); });
    return await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('淘金页面响应超时（CDP）')), timeoutMs);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== 1) return;
        clearTimeout(t);
        const ex = m.result?.exceptionDetails;
        if (ex) rej(new Error(`面板脚本报错：${ex.exception?.description ?? ex.text ?? '未知'}`.slice(0, 300)));
        else res(m.result?.result?.value);
      };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
  } finally {
    try { ws.close(); } catch { /* 已关闭 */ }
  }
}

let busy = false;

/** 扫一遍专用窗口里的淘金页面，缺面板的补注入 */
export async function injectOnce() {
  if (busy) return { skipped: true };
  busy = true;
  try {
    if (!(await cdpAlive())) { state.pages = 0; return { alive: false }; }
    const list = await (await fetch(`http://127.0.0.1:${TAOJIN_PORT}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
    const pages = list.filter((t) => t.type === 'page' && /taojinchuhai\.cn/.test(String(t.url)) && t.webSocketDebuggerUrl);
    state.pages = pages.length;
    const panel = panelSource();
    let injected = 0;
    for (const p of pages) {
      // 先用一句很短的表达式探一下，已是当前版本就不重发整段源码
      const cur = await evalOnTarget(p.webSocketDebuggerUrl, '(window.__qwPushCompare && window.__qwPushCompare.hash) || null');
      if (cur === panel.hash) continue;
      await evalOnTarget(p.webSocketDebuggerUrl, buildInjectExpression(panel));
      injected += 1;
    }
    if (injected) { state.injected += injected; state.lastInjectAt = new Date().toISOString(); }
    state.lastError = null;
    return { alive: true, pages: pages.length, injected, hash: panel.hash };
  } catch (e) {
    state.lastError = String(e?.message ?? e);
    return { error: state.lastError };
  } finally {
    busy = false;
  }
}

let timer = null;
export function startCompareInjector() {
  if (timer || !state.enabled) return;
  timer = setInterval(() => { injectOnce().catch(() => { /* 已记录 */ }); }, INJECT_INTERVAL_MS);
  timer.unref?.();
  injectOnce().catch(() => { /* 已记录 */ });
}

export function stopCompareInjector() {
  if (timer) clearInterval(timer);
  timer = null;
}

export function compareState() {
  return { ...state, running: !!timer };
}
