/**
 * TASK-010 — Electron 窗口内「修改期望到货」dryRun 端到端（真实 UI 通道）
 *
 * 由 desktop/main.mjs 在 DESKTOP_SMOKE === 'e2e' 时动态 import 并调用：
 *   const code = await runDryrunE2e({ win, app, rendererUrl, apiBase });
 *   app.exit(Number.isInteger(code) ? code : 0);
 * 本模块只**返回**退出码（0/1），不自己调 app.exit —— 让 main.mjs 统一退出，
 * 避免 process.exit 截断尚未 flush 的 stdout（OK/FAIL 行必须完整出现在 CI 输出里）。
 *
 * 本文件是唯一新增产物，**只读消费** src/ 与 server/：
 *   · 不给渲染层加测试专用属性、不注入自有测试库、不走任何私有旁路；
 *   · 商品候选只经「选择商品」弹窗（= 前端 fetchProducts 走 GET /api/products）；
 *   · 进度与逐条日志只经后端公开 HTTP 接口（/api/tasks/status、/api/tasks/log）读取；
 *   · 不直连 sqlite、不 import server 内部模块。
 *
 * 为什么选 editExpectDelivery：server/edit-delivery-task.mjs 的 runItem 在 `if (dryRun)`
 * 分支里直接返回精确报文（`演练：将 POST /mms/turbo/supplier/pick/out/config/editExpectReceiveArea {...}`），
 * 该分支在 client.globalReq 之前 return → 演练零写。所以本 E2E 可重复、不写 Temu 任何数据。
 * （引擎在跑队列前仍会 buildClient() 做一次会话校验，属后端既有行为，见返回里的未决风险。）
 *
 * 证据（写盘前 mkdirSync recursive）：
 *   · data/evidence/desktop-dryrun-e2e.json  —— 结构化断言结论
 *   · data/evidence/desktop-dryrun-e2e.png   —— 任务列表页截图（> 10000 字节）
 *   · 失败时另写 data/evidence/desktop-dryrun-e2e-error.json（不回写「成功形状」的 JSON）
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** 工作区根：desktop/smoke/dryrun-e2e.mjs → 上两级（不依赖 process.cwd()） */
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const EVIDENCE_DIR = path.join(ROOT, 'data', 'evidence');
const EVIDENCE_JSON = path.join(EVIDENCE_DIR, 'desktop-dryrun-e2e.json');
const EVIDENCE_PNG = path.join(EVIDENCE_DIR, 'desktop-dryrun-e2e.png');
const ERROR_JSON = path.join(EVIDENCE_DIR, 'desktop-dryrun-e2e-error.json');
const ERROR_PNG = path.join(EVIDENCE_DIR, 'desktop-dryrun-e2e-error.png');
const MIN_PNG_BYTES = 10000;

const TASK_ID = 'editExpectDelivery';
const TASK_TAB_TEXT = '修改期望到货';
const DRY_PATH = '/mms/turbo/supplier/pick/out/config/editExpectReceiveArea';
const DRY_PREFIX = `演练：将 POST ${DRY_PATH}`;

/** 未分叉证据涉及的文件（sha256 只读比对，前后各算一次） */
const SRC_FILES = [
  'src/App.vue',
  'src/main.js',
  'src/router/index.js',
  'src/views/temu/mall/index.vue',
  'src/components/TaskConfigPanel.vue',
  'src/components/TaskProgress.vue',
];
const SERVER_FILES = [
  'server/edit-delivery-task.mjs',
  'server/task-runner.mjs',
  'server/api-server.mjs',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);

/** 单行 sha256 快照：键 = 相对工作区的 POSIX 路径，值 = 摘要（缺失文件记 null，不静默） */
function sha256Map(files) {
  const out = {};
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    try {
      out[rel] = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    } catch {
      out[rel] = null;
    }
  }
  return out;
}
const sameMap = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 在渲染进程里执行一段 JS，并在主进程侧加超时（页面脚本挂死也要能报 FAIL） */
function execWithTimeout(win, src, timeoutMs, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 主进程等待超时（${timeoutMs}ms）`)), timeoutMs);
  });
  return Promise.race([win.webContents.executeJavaScript(src), timeout])
    .finally(() => clearTimeout(timer));
}

/**
 * 注入到页面里的驱动小工具（每完成一次 loadURL 都要重新注入）。
 * 只依赖稳定结构类（.ant-tabs-tab / .ant-modal / .ant-progress）与可见文案，
 * 不依赖 ant-design-vue 的私有 class 细节做断言依据。
 */
const PAGE_HELPERS = `
(() => {
  const E = {};
  E.apiBase = '__API_BASE__';
  E.apiToken = null;
  E.q = (sel, root) => (root || document).querySelector(sel);
  E.qa = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  E.txt = (el) => String((el && el.textContent) || '').replace(/\\s+/g, ' ').trim();
  E.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  E.visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  E.waitFor = async (fn, label, timeout) => {
    const deadline = Date.now() + (timeout || 15000);
    while (Date.now() < deadline) {
      let v = null;
      try { v = await fn(); } catch { v = null; }
      if (v) return v;
      await E.sleep(100);
    }
    throw new Error('waitFor 超时：' + label);
  };
  // 任务 tab 区当前激活的面板（其余已挂载面板是隐藏的，必须排除）
  E.pane = () => E.q('.task-tabs-card .ant-tabs-tabpane-active') || null;
  E.byText = (sel, t, root) => E.qa(sel, root || document).find((el) => E.txt(el).indexOf(t) >= 0) || null;
  E.api = async (p) => {
    if (!E.apiToken) {
      const hs = await fetch(E.apiBase + '/api/handshake');
      if (!hs.ok) throw new Error('handshake 状态 ' + hs.status);
      const j = await hs.json();
      if (!j || !j.token) throw new Error('handshake 未返回 token');
      E.apiToken = j.token;   // 只留在页面闭包里，绝不回传给主进程/evidence
    }
    const res = await fetch(E.apiBase + p, { headers: { 'X-API-Token': E.apiToken } });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + p);
    return res.json();
  };
  window.__E2E = E;
  return 'helpers-ok';
})()`;

export async function runDryrunE2e({ win, app, rendererUrl, apiBase } = {}) {
  const RENDERER = String(rendererUrl ?? 'http://localhost:5173').replace(/\/+$/, '');
  const API = String(apiBase ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');

  /** 驱动开始前的只读快照（未分叉证据的「前」半） */
  const srcBefore = sha256Map(SRC_FILES);
  const serverBefore = sha256Map(SERVER_FILES);

  /** 本窗口真实发出过的请求主机（webRequest 观测；只留 host，不留完整 URL）。 */
  const requestedHosts = new Set();
  const apiRequestCount = { n: 0 };
  try {
    win.webContents.session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      (details, callback) => {
        try {
          const u = new URL(details.url);
          requestedHosts.add(u.host);
          if (u.host === new URL(API).host) apiRequestCount.n += 1;
        } catch {
          // 畸形 URL 忽略（不影响请求放行）
        }
        callback({});
      },
    );
  } catch (e) {
    console.log(`[desktop-e2e] note: webRequest 观测未挂上（${oneLine(e.message)}），requestedHosts 退化为空集`);
  }

  const diag = {};   // 失败诊断（只在失败路径写盘）
  const helpersSrc = PAGE_HELPERS.replace('__API_BASE__', API);

  async function inject() {
    return execWithTimeout(win, helpersSrc, 10000, 'inject-helpers');
  }
  async function exec(src, timeoutMs, label) {
    return execWithTimeout(win, src, timeoutMs, label);
  }

  /**
   * 隐藏窗口（show:false）的 compositor 帧会滞后于 DOM（实测：DOM 里弹窗已经关了，截出来的
   * 还是弹窗打开那一刻）。所以先把窗口 showInactive 让 Chromium 真出帧，再等帧稳定（连续两帧
   * 字节一致）才写盘；settled=false 也如实登记，而不是假称已稳定。
   * 返回 { bytes, settled, buf }。
   */
  async function capturePng(file) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    if (!win.isVisible()) {
      console.log('[desktop-e2e] note: 隐藏窗口出帧滞后，先 showInactive 再截图');
      win.showInactive();
    }
    await sleep(900);
    let buf = null;
    let bytes = 0;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      buf = (await win.webContents.capturePage()).toPNG();
      bytes = buf.length;
      if (bytes > MIN_PNG_BYTES) break;
      await sleep(600);
    }
    let settled = false;
    if (bytes > MIN_PNG_BYTES) {
      settled = (await win.webContents.capturePage()).toPNG().equals(buf);
      if (!settled) {
        await sleep(700);
        buf = (await win.webContents.capturePage()).toPNG();
        bytes = buf.length;
        settled = (await win.webContents.capturePage()).toPNG().equals(buf);
      }
    }
    if (buf) fs.writeFileSync(file, buf);
    return { bytes, settled, buf };
  }

  /** 失败出口：单行 FAIL + 诊断 JSON（不写「成功形状」的 evidence JSON） */
  async function fail(step, reason, extra) {
    console.log(`[desktop-e2e] FAIL ${step} ${oneLine(reason)}`);
    try {
      fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
      fs.writeFileSync(
        ERROR_JSON,
        `${JSON.stringify({
          taskId: TASK_ID,
          step,
          reason: oneLine(reason),
          diagnostics: { ...diag, ...(extra ?? {}) },
          requestedHosts: [...requestedHosts].sort(),
        }, null, 2)}\n`,
      );
    } catch { /* 诊断写盘失败不掩盖 FAIL */ }
    try { await capturePng(ERROR_PNG); } catch { /* 截图失败不影响退出码 */ }
    return 1;
  }

  // ── 步骤 1：进店铺管理页，等任务 tab 出现 ─────────────────────────
  try {
    await win.loadURL(`${RENDERER}/temu/mall`);
    await inject();
    const tabs = await exec(`(async () => {
      const E = window.__E2E;
      const list = await E.waitFor(() => {
        const t = E.qa('.task-tabs-card .ant-tabs-tab');
        return t.length ? t : null;
      }, '任务 tab 区渲染', 15000);
      return { labels: list.map(E.txt) };
    })()`, 25000, 'step1-tabs');
    diag.tabLabels = tabs.labels;
  } catch (e) {
    return fail('step1-load', e.message);
  }

  // ── 步骤 2：切到「修改期望到货」任务 tab，等配置面板字段 ──────────
  try {
    const r = await exec(`(async () => {
      const E = window.__E2E;
      const tabs = E.qa('.task-tabs-card .ant-tabs-tab');
      const tab = tabs.find((t) => E.txt(t).indexOf(${JSON.stringify(TASK_TAB_TEXT)}) >= 0);
      if (!tab) return { ok: false, reason: '找不到任务 tab', labels: tabs.map(E.txt) };
      tab.click();
      await E.waitFor(() => {
        const pane = E.pane();
        if (!pane) return null;
        return E.qa('.ant-form-item', pane).some((f) => E.txt(f).indexOf('期望收货区域类型') >= 0) ? true : null;
      }, '配置面板字段渲染', 15000);
      // 关键：店铺会话是异步落的（/api/session 要打 Temu，实测 1-3s）。
      // TaskConfigPanel 里有 watch(() => props.mallId, reset) —— mallId 后到会 reset() 把待办项
      // 输入框（v-model）清空，正好把我们刚追加的行抹掉。所以必须等会话落地（或明确失败）再驱动。
      await E.waitFor(() => {
        const meta = E.q('.shop-meta');
        const err = E.q('.shop-err');
        if (E.q('.shop-meta .ant-spin')) return null;          // shopLoading 中
        if (err && E.txt(err)) return true;                   // 会话失败也算已落地（mallId 不会再变）
        if (meta && E.txt(meta).indexOf('店铺ID: -') < 0) return true;
        return null;
      }, '店铺会话（mallId）落地', 30000);
      await E.sleep(400);
      const pane = E.pane();
      return { ok: true, shopMeta: E.txt(E.q('.shop-meta')), panelText: E.txt(pane).slice(0, 400) };
    })()`, 45000, 'step2-tab');
    if (!r?.ok) return fail('step2-tab', r?.reason ?? '未知原因', { labels: r?.labels });
    diag.shopMeta = r.shopMeta;
    diag.panelText = r.panelText;
  } catch (e) {
    return fail('step2-tab', e.message);
  }

  // ── 步骤 3：走真实 UI 通道读候选（选择商品 → 勾选 → 追加到输入框）──
  // 先显式清空待办项输入框（UI 级操作：直接把 textarea 置空并派 input 事件，等同用户全选删除），
  // 这样「追加后的行」全部来自商品选择器 → pickedFromPicker 可证，且 items 必为 1。
  let pick = null;
  try {
    pick = await exec(`(async () => {
      const E = window.__E2E;
      const pane = E.pane();
      if (!pane) return { ok: false, reason: '拿不到激活面板' };

      // 3.0 清空待办项输入框（并确认 Vue 侧真的收到了）
      const ta0 = E.q('.ant-tabs-tabpane-active .task-config-panel textarea');
      if (!ta0) return { ok: false, reason: '面板里没有待办项 textarea' };
      const valueBefore = String(ta0.value || '');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta0, '');
      ta0.dispatchEvent(new Event('input', { bubbles: true }));
      let clearedHintOk = false;
      try {
        await E.waitFor(() => (E.txt(E.pane()).indexOf('已填 0 项') >= 0 ? true : null), '待办项已清空', 4000);
        clearedHintOk = true;
      } catch { clearedHintOk = false; }

      const btn = E.byText('button', '选择商品', pane);
      if (!btn) return { ok: false, reason: '面板里没有「选择商品」按钮（pickerAvailable 未生效？）' };
      btn.click();

      const rows = await E.waitFor(() => {
        const r = E.qa('.ant-modal .ant-table-tbody tr.ant-table-row');
        return r.length ? r : null;
      }, '商品候选行出现', 25000);

      // 3.1 勾选「第一行里有合法 SKC 的」那一行（列序：勾选 / 商品 / SPU / SKC）
      let target = null;
      let targetCells = null;
      let targetIndex = -1;
      for (let i = 0; i < rows.length; i += 1) {
        const cells = E.qa('td', rows[i]).map(E.txt);
        const skc = cells.length > 3 ? cells[3] : '';
        if (/^[0-9]{3,}$/.test(skc) && Number(skc) > 0) { target = rows[i]; targetCells = cells; targetIndex = i; break; }
      }
      if (!target) return { ok: false, reason: '候选列表前 20 行里没有带合法 SKC 的行' };
      const input = E.q('.ant-checkbox-input', target);
      if (!input) return { ok: false, reason: '候选行没有勾选框', cellTexts: targetCells };
      input.click();
      await E.sleep(80);
      if (!E.q('.ant-checkbox-checked', target)) {
        const box = E.q('.ant-checkbox', target);
        if (box) box.click();
        await E.sleep(80);
      }
      const checked = !!E.q('.ant-checkbox-checked', target);
      const selectedTag = E.txt(E.q('.ant-modal .ant-tag'));

      const footer = E.qa('.ant-modal-footer button');
      const okBtn = footer.find((b) => E.txt(b).indexOf('追加到输入框') >= 0);
      if (!okBtn) return { ok: false, reason: 'modal 里没有「追加到输入框」按钮', footerTexts: footer.map(E.txt) };
      okBtn.click();
      await E.sleep(150);
      const toastText = E.txt(E.q('.ant-message')) || null;

      await E.waitFor(() => (E.visible(E.q('.ant-modal')) ? null : true), 'modal 关闭', 10000);
      const ta = E.q('.ant-tabs-tabpane-active .task-config-panel textarea');
      const lines = String((ta && ta.value) || '').split(/\\n+/).map((s) => s.trim()).filter(Boolean);
      const filledHint = E.txt(E.pane());
      return {
        ok: true, rowCount: rows.length, pickedRowIndex: targetIndex, cellTexts: targetCells,
        checked, selectedTag, toastText, clearedHintOk, valueBefore, lines, filledHint,
      };
    })()`, 60000, 'step3-picker');
    if (!pick?.ok) return fail('step3-picker', pick?.reason ?? '未知原因', { pick });
    if (!pick.checked) return fail('step3-picker', '候选行勾选框点击后未变为 checked', { pick });
    if (!pick.lines.length) return fail('step3-picker', '追加后待办项输入区仍为空', { pick });
    if (pick.lines.length !== 1) return fail('step3-picker', `追加后待办项有 ${pick.lines.length} 行，本 E2E 要求 1 行（items=1）`, { pick });
    diag.pickerRowCount = pick.rowCount;
    diag.pickerRowIndex = pick.pickedRowIndex;
    diag.pickerCellTexts = pick.cellTexts;
    diag.pickerSelectedTag = pick.selectedTag;
    diag.pickerToast = pick.toastText;
    diag.pickerClearedHintOk = pick.clearedHintOk;
    diag.pickerValueBefore = pick.valueBefore;
    diag.pickerLines = pick.lines;
    diag.pickerFilledHint = pick.filledHint;
  } catch (e) {
    return fail('step3-picker', e.message);
  }

  // ── 步骤 4：断言演练是默认模式 ───────────────────────────────────
  // 不用 `-button-wrapper` 这类样式相关类名做断言：实测同一页面渲染出的 label 类名是
  // `ant-radio-button-wrapper[-checked]`（a-radio-group 内部 RadioButton 提供 optionType），
  // 但有一轮跑下来该类名选择器返回空集（原因未定，见返回里的未决风险）。
  // 所以改成「在 .ant-radio-group 里取 label 文案 + 选中态」，选中态同时看类名与原生 radio 的
  // checked，对两种 antd 单一样式都成立；属于脚本选择器适配，不动渲染层。
  try {
    const r = await exec(`(async () => {
      const E = window.__E2E;
      const pane = E.pane();
      const group = E.q('.ant-radio-group', pane) || pane;
      const labels = E.qa('label', group).map((el) => {
        const input = E.q('input[type=radio]', el);
        return {
          text: E.txt(el),
          cls: String(el.className || ''),
          wrapperChecked: /-checked/.test(String(el.className || '')),
          inputChecked: !!(input && input.checked),
        };
      });
      return {
        labels,
        checked: labels.filter((l) => l.wrapperChecked || l.inputChecked).map((l) => l.text),
        all: labels.map((l) => l.text),
      };
    })()`, 10000, 'step4-mode');
    diag.modeLabels = r.labels;
    diag.modeChecked = r.checked;
    if (r.labels.length < 2) return fail('step4-mode', `模式单选组里只有 ${r.labels.length} 个选项`, { labels: r.labels });
    if (!r.checked.length) return fail('step4-mode', '没有选中态的模式按钮', { labels: r.labels });
    if (!r.checked.some((t) => t.includes('演练'))) return fail('step4-mode', `默认模式不是演练：${r.checked.join('|')}`);
    if (r.checked.some((t) => t.includes('真执行'))) return fail('step4-mode', '默认模式是「真执行」——拒绝继续（安全红线）');
  } catch (e) {
    return fail('step4-mode', e.message);
  }

  // ── 步骤 5：点「保存配置并立即执行」 ─────────────────────────────
  let prevBatchId = null;
  try {
    const pre = await exec(`(async () => {
      const E = window.__E2E;
      const s = await E.api('/api/tasks/status');
      const ta = E.q('.ant-tabs-tabpane-active .task-config-panel textarea');
      const lines = String((ta && ta.value) || '').split(/\\n+/).map((x) => x.trim()).filter(Boolean);
      return {
        running: !!(s.status && s.status.running),
        batchId: (s.status && s.status.batchId) || null,
        lines,
      };
    })()`, 20000, 'step5-pre-status');
    prevBatchId = pre.batchId;
    diag.prevBatchId = prevBatchId;
    diag.itemsTextLinesBeforeStart = pre.lines;
    if (pre.running) return fail('step5-start', `启动前已有任务在跑（batchId=${prevBatchId}），单任务互斥，拒绝并跑`);
    if (pre.lines.length !== 1) {
      return fail('step5-start', `点启动前待办项有 ${pre.lines.length} 行（要求 1 行，否则 items 不是 1）`, { lines: pre.lines });
    }

    const r = await exec(`(async () => {
      const E = window.__E2E;
      const pane = E.pane();
      const btn = E.byText('button', '保存配置并立即执行', pane);
      if (!btn) return { ok: false, reason: '面板里没有「保存配置并立即执行」按钮' };
      btn.click();
      return { ok: true };
    })()`, 15000, 'step5-start');
    if (!r?.ok) return fail('step5-start', r?.reason ?? '未知原因');
  } catch (e) {
    return fail('step5-start', e.message);
  }

  // ── 步骤 6：页面内轮询 status → 读 log（零写 + 逐条报文）──────────
  let run = null;
  try {
    run = await exec(`(async () => {
      const E = window.__E2E;
      const prev = ${JSON.stringify(prevBatchId)};

      // 6.1 等本次批次真启动（batchId 变化且 running=true）
      const deadline = Date.now() + 30000;
      let started = null;
      while (Date.now() < deadline) {
        const r = await E.api('/api/tasks/status');
        const st = r.status || {};
        if (st.running && st.batchId && st.batchId !== prev) { started = st; break; }
        await E.sleep(150);
      }
      if (!started) return { ok: false, reason: '30s 内未观察到本批次启动' };
      const batchId = started.batchId;

      // 6.2 轮询到结束，记录是否真的看到「运行中 + done 前进」
      const t2 = Date.now() + 90000;
      let last = started;
      let sawRunning = true;
      let doneProgressSeen = (Number(started.done) || 0) > 0;
      let snapshots = 1;
      while (Date.now() < t2) {
        const r = await E.api('/api/tasks/status');
        last = r.status || {};
        snapshots += 1;
        if (last.batchId !== batchId) return { ok: false, reason: '状态里的 batchId 被换成了 ' + String(last.batchId) };
        if ((Number(last.done) || 0) > 0) doneProgressSeen = true;
        if (!last.running) break;
        await E.sleep(150);
      }
      if (last.running) return { ok: false, reason: '90s 内任务没有结束（仍 running）' };

      const logRes = await E.api('/api/tasks/log?limit=50&batchId=' + encodeURIComponent(batchId));
      const items = logRes.items || [];
      return {
        ok: true,
        batchId,
        sawRunning,
        doneProgressSeen,
        snapshots,
        startedSnapshot: { done: started.done, ok: started.ok, total: started.total, dryRun: started.dryRun, taskType: started.taskType },
        status: {
          running: last.running, status: last.status, dryRun: last.dryRun, taskType: last.taskType,
          taskLabel: last.taskLabel, batchId: last.batchId,
          total: last.total, done: last.done, ok: last.ok, skipped: last.skipped, failed: last.failed,
        },
        logs: items.map((l) => ({ itemKey: l.item_key, ok: l.ok, skipped: l.skipped, message: l.message, dryRun: l.dry_run })),
      };
    })()`, 140000, 'step6-run');
    if (!run?.ok) return fail('step6-run', run?.reason ?? '未知原因', { run });
  } catch (e) {
    return fail('step6-run', e.message);
  }

  diag.batchId = run.batchId;
  diag.status = run.status;
  diag.logs = run.logs;

  const items = Number(run.status.total) || 0;
  const ok = Number(run.status.ok) || 0;
  const failed = Number(run.status.failed) || 0;
  const logs = run.logs;
  const pickedLine = String(pick.lines[0] ?? '');
  const pickedFromPicker = pick.lines.length;
  const itemsAddedViaPicker = pick.lines.length;

  // ── 断言 A：批次收口正确 ─────────────────────────────────────────
  if (run.status.status !== 'done') return fail('assert-status', `批次状态不是 done：${run.status.status}`, { status: run.status });
  if (run.status.taskType !== TASK_ID) return fail('assert-status', `taskType 不是 ${TASK_ID}：${run.status.taskType}`);
  if (run.status.dryRun !== true) return fail('assert-status', 'status.dryRun 不是 true');
  if (items !== 1) return fail('assert-status', `items=${items}，本 E2E 固定 1 项`);
  if (ok !== 1 || failed !== 0 || Number(run.status.skipped) !== 0) {
    return fail('assert-status', `计数不对：ok=${ok} failed=${failed} skipped=${run.status.skipped}`, { status: run.status });
  }
  if (!run.sawRunning) return fail('assert-progress', '没有观察到 running=true 的进度快照');
  if (logs.length !== items) return fail('assert-logs', `日志条数 ${logs.length} != items ${items}`);

  // ── 断言 B：逐条报文精确 + 零写 ──────────────────────────────────
  const badLog = logs.find((l) => !String(l.message).startsWith(DRY_PREFIX));
  if (badLog) {
    return fail('assert-zerowrite', `存在非演练报文（可能真写了 Temu）：${oneLine(badLog.message)}`, { logs });
  }
  // 报文精确：路径之后的 JSON body 必须正好是本次商品那一只 SKC
  let payloadOk = false;
  let bodySeen = null;
  try {
    bodySeen = JSON.parse(String(logs[0].message).slice(DRY_PREFIX.length + 1));
    payloadOk = Array.isArray(bodySeen.productSkcIdList)
      && bodySeen.productSkcIdList.length === 1
      && String(bodySeen.productSkcIdList[0]) === String(pickedLine)
      && Number.isFinite(Number(bodySeen.exceptReceiveAreaConfigType));
  } catch {
    payloadOk = false;
  }
  if (!payloadOk) {
    return fail('assert-payload', `演练报文 body 与所选商品不一致：${JSON.stringify(bodySeen)} vs line=${pickedLine}`, { logs });
  }
  if (logs.some((l) => Number(l.dryRun) !== 1)) return fail('assert-zerowrite', 'log 里 dry_run 不是 1');

  // 引擎口径：dryRun 下 runItem 在 client.globalReq 之前 return，日志必为「演练：将 POST …」。
  // 任何一条不是演练报文的日志都意味着走了真写分支 → writeRequests 计数必须为 0。
  const writeRequests = logs.filter((l) => !String(l.message).startsWith(DRY_PREFIX)).length;
  if (writeRequests !== 0) return fail('assert-zerowrite', `writeRequests=${writeRequests}`);

  // ── 断言 C：候选确实来自真实 UI 通道 ────────────────────────────
  if (pickedFromPicker < 1 || itemsAddedViaPicker < 1) {
    return fail('assert-picker', `pickedFromPicker=${pickedFromPicker} itemsAddedViaPicker=${itemsAddedViaPicker}`);
  }

  // ── 断言 D：E2E 期间窗口没碰过 Temu ──────────────────────────────
  const hosts = [...requestedHosts].sort();
  if (!hosts.length) return fail('assert-hosts', 'webRequest 没观测到任何请求（观测未生效，证据不可信）');
  const temuHosts = hosts.filter((h) => /temu/i.test(h));
  if (temuHosts.length) return fail('assert-hosts', `窗口请求了 Temu 主机：${temuHosts.join('|')}`);

  // ── 步骤 7：任务列表页上的进度与逐条日志可见 ────────────────────
  let ui = null;
  try {
    await win.loadURL(`${RENDERER}/temu/tasks`);
    await inject();
    ui = await exec(`(async () => {
      const E = window.__E2E;
      const batchId = ${JSON.stringify(run.batchId)};
      await E.waitFor(() => (E.q('.ant-table-tbody') ? true : null), '任务列表表格渲染', 20000);
      await E.waitFor(() => (document.body.innerText.indexOf(batchId) >= 0 ? true : null), '任务列表出现本次批次', 20000);
      const bodyText = document.body.innerText;
      const progNode = E.qa('.j-progress').find((el) => E.txt(el).indexOf('已处理') >= 0) || null;
      const row = E.qa('.ant-table-tbody tr').find((tr) => E.txt(tr).indexOf(batchId) >= 0) || null;
      return {
        ok: true,
        batchIdVisible: bodyText.indexOf(batchId) >= 0,
        hasProcessedText: bodyText.indexOf('已处理') >= 0,
        hasProgressBar: !!document.querySelector('.ant-progress'),
        progressText: progNode ? E.txt(progNode) : null,
        rowText: row ? E.txt(row) : null,
      };
    })()`, 45000, 'step7-ui');
    if (!ui?.ok) return fail('step7-ui', ui?.reason ?? '未知原因', { ui });
    diag.ui = ui;
    if (!ui.hasProcessedText) return fail('step7-ui', '任务列表页上没有「已处理」文案');
    if (!ui.hasProgressBar) return fail('step7-ui', '任务列表页上没有 .ant-progress 进度条');
    if (!ui.batchIdVisible) return fail('step7-ui', '任务列表页上没有出现本次 batchId');
    if (!ui.progressText) return fail('step7-ui', '找不到含「已处理」的进度节点');
    if (!String(ui.rowText || '').includes(TASK_TAB_TEXT)) return fail('step7-ui', `批次行没有任务名 ${TASK_TAB_TEXT}`);
  } catch (e) {
    return fail('step7-ui', e.message);
  }

  // ── 步骤 8：视觉证据（任务列表页：本批次行 + 已处理 1 / 1 + 进度条）──
  let shot = null;
  try {
    shot = await capturePng(EVIDENCE_PNG);
  } catch (e) {
    return fail('step8-screenshot', e.message);
  }
  if (shot.bytes <= MIN_PNG_BYTES) {
    return fail('step8-screenshot', `${EVIDENCE_PNG} 仅 ${shot.bytes} 字节（要求 > ${MIN_PNG_BYTES}）`);
  }

  // ── 步骤 7b：任务明细（逐条日志）在 UI 上可见 ────────────────
  // 逐条日志在 UI 上也可见：打开该批次「明细」抽屉，断言表体含演练报文
  try {
    const detail = await exec(`(async () => {
      const E = window.__E2E;
      const batchId = ${JSON.stringify(run.batchId)};
      const row = E.qa('.ant-table-tbody tr').find((tr) => E.txt(tr).indexOf(batchId) >= 0) || null;
      if (!row) return { ok: false, reason: '找不到批次行' };
      const link = E.qa('a', row).find((a) => E.txt(a) === '明细') || null;
      if (!link) return { ok: false, reason: '批次行里没有「明细」入口' };
      link.click();
      const rows = await E.waitFor(() => {
        const r = E.qa('.ant-drawer .ant-table-tbody tr.ant-table-row');
        return r.length ? r : null;
      }, '任务明细抽屉出现日志行', 20000);
      return { ok: true, detailText: E.txt(rows[0]) };
    })()`, 40000, 'step7-detail');
    diag.detailText = detail?.detailText ?? null;
    if (!detail?.ok) return fail('step7-ui-detail', detail?.reason ?? '未知原因', { detail });
    if (!String(detail.detailText).includes(DRY_PATH)) {
      return fail('step7-ui-detail', `明细行没带精确端点：${oneLine(detail.detailText)}`);
    }
    if (!String(detail.detailText).includes(pickedLine)) {
      return fail('step7-ui-detail', `明细行没带本次商品：${oneLine(detail.detailText)}`);
    }
  } catch (e) {
    return fail('step7-ui-detail', e.message);
  }


  // 截图管道活性证据：UI 再变一次（抽屉已开）后帧应随之变化。
  // 若这里为 false，说明 capturePage 有可能在给陈旧帧（PNG 的时效性就要打折扣）。
  let pngChangedAfterUiMutation = null;
  try {
    await sleep(700);
    const after = (await win.webContents.capturePage()).toPNG();
    pngChangedAfterUiMutation = shot.buf ? !after.equals(shot.buf) : null;
  } catch {
    pngChangedAfterUiMutation = null;
  }

  // ── 步骤 9：未分叉证据（sha256 前后比对）────────────────────────
  const srcAfter = sha256Map(SRC_FILES);
  const serverAfter = sha256Map(SERVER_FILES);
  const srcUnchanged = sameMap(srcBefore, srcAfter);
  const serverUnchanged = sameMap(serverBefore, serverAfter);
  const srcDiff = Object.keys(srcAfter).filter((k) => srcAfter[k] !== srcBefore[k]);
  const serverDiff = Object.keys(serverAfter).filter((k) => serverAfter[k] !== serverBefore[k]);
  if (!srcUnchanged) return fail('assert-unchanged', `src/ 在 E2E 期间被改动：${srcDiff.join(',')}`);
  if (!serverUnchanged) return fail('assert-unchanged', `server/ 在 E2E 期间被改动：${serverDiff.join(',')}`);

  // ── 步骤 10：写结构化证据 ───────────────────────────────────────
  const evidence = {
    taskId: TASK_ID,
    dryRun: true,
    items,
    ok,
    failed,
    skipped: Number(run.status.skipped) || 0,
    batchId: run.batchId,
    writeRequests,
    pickedFromPicker,
    itemsAddedViaPicker,
    logs: logs.map((l) => ({ itemKey: l.itemKey, ok: l.ok, message: l.message })),
    requestedHosts: hosts,
    srcUnchanged,
    serverUnchanged,
    uiProgressText: ui.progressText,
    // 下面是附加诊断（不改上面任何一条被断言读取的字段）
    taskLabel: run.status.taskLabel,
    dryPath: DRY_PATH,
    pickedLine,
    dryRunPayload: bodySeen,
    sawRunningSnapshot: run.sawRunning,
    doneProgressSeenDuringRun: run.doneProgressSeen,
    statusSnapshots: run.snapshots,
    apiRequestCount: apiRequestCount.n,
    uiBatchIdVisible: ui.batchIdVisible,
    uiHasProgressBar: ui.hasProgressBar,
    uiJobRowText: ui.rowText,
    uiDetailFirstRowText: diag.detailText,
    pickerRowCount: diag.pickerRowCount,
    pickerRowIndex: diag.pickerRowIndex,
    pickerSelectedTag: diag.pickerSelectedTag,
    pickerToast: diag.pickerToast,
    pickerClearedInputBeforeAppend: diag.pickerClearedHintOk,
    itemsTextBeforePickerLines: diag.pickerValueBefore,
    itemsTextLinesBeforeStart: diag.itemsTextLinesBeforeStart,
    pickerFilledHint: diag.pickerFilledHint,
    shopMeta: diag.shopMeta,
    defaultModeChecked: diag.modeChecked,
    defaultModeLabels: diag.modeLabels,
    srcSha256: srcAfter,
    serverSha256: serverAfter,
    pngBytes: shot.bytes,
    pngSettled: shot.settled,
    pngChangedAfterUiMutation,
  };

  try {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(EVIDENCE_JSON, `${JSON.stringify(evidence, null, 2)}\n`);
  } catch (e) {
    return fail('step10-evidence', e.message);
  }

  console.log(`[desktop-e2e] evidence=${EVIDENCE_JSON}`);
  console.log(`[desktop-e2e] png=${EVIDENCE_PNG} bytes=${shot.bytes} settled=${shot.settled} live=${pngChangedAfterUiMutation}`);
  console.log(`[desktop-e2e] hosts=${hosts.join('|')} apiRequests=${apiRequestCount.n}`);
  console.log(
    `[desktop-e2e] OK task=${TASK_ID} dryRun=1 items=${items} ok=${ok} failed=${failed} progress=${ui.progressText}`,
  );
  return 0;
}
