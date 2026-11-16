/**
 * 豆包网页版 —— POD 出图的「出图」通道
 *
 * 为什么走浏览器：豆包没有对外接口（火山方舟那条 API 要按张付费，使用者明确不走），
 * 免费额度只在网页版。这里复用 server/temu-browser.mjs 的裸 CDP 手法（Node 22 内置
 * WebSocket + fetch，无 Playwright/Puppeteer 依赖），但**独立 profile + 独立调试端口**：
 *   · Temu 窗口可能正开着（同机 9224 端口），两个 Chromium 实例互不干扰
 *   · 豆包 cookie 与 Temu 店铺会话彻底隔离 —— 豆包那边出问题不会连累店铺登录态
 *
 * 三个刻意的取舍：
 *   · **不自动关窗口**：你随时能看到它到底在干什么；登录态留在 profile 里，下次直接复用
 *   · **登录由人来做**：豆包要扫码/短信，也只该由本人操作一次；这里只负责检测「登没登」
 *   · **不隐藏自动化痕迹**：只加常规的 AutomationControlled 关闭项，不做指纹伪装
 *     （伪装既不可靠又更像作弊，不如老实跑；真被风控了就如实告诉你）
 *
 * ⚠ 能力边界：这是消费级网页 UI 的自动化，DOM 一变就会失效，且网页版图片生成有每日额度。
 * 详见 docs/FEATURES-OUR-TOOL.md 的「POD 出图」一行。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';
/** 独立 profile：绝不与 Temu 共用（9224 那套在 userData/7009） */
export const DOUBAO_PROFILE = process.env.DOUBAO_PROFILE
  ?? 'C:/Users/wanghanhao/.temu-manager/userData/doubao';
export const DOUBAO_PORT = Number(process.env.DOUBAO_CDP_PORT ?? 9225);

/** 豆包对话页（新对话） */
export const DOUBAO_CHAT_URL = process.env.DOUBAO_URL ?? 'https://www.doubao.com/chat/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function cdpAlive() {
  try {
    await fetch(`http://127.0.0.1:${DOUBAO_PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

/**
 * 起豆包专用 Chromium（已有实例则复用）。
 * @returns {Promise<'reused'|'started'>}
 */
export async function ensureDoubaoBrowser() {
  if (await cdpAlive()) return 'reused';
  if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chromium：${CHROME}`);
  fs.mkdirSync(DOUBAO_PROFILE, { recursive: true });

  spawn(CHROME, [
    `--user-data-dir=${DOUBAO_PROFILE}`,
    `--remote-debugging-port=${DOUBAO_PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1400,1000',
    `--window-position=200,80`,
    'about:blank',
  ], { detached: true, stdio: 'ignore' }).unref();

  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    if (await cdpAlive()) return 'started';
  }
  throw new Error('豆包浏览器启动失败（40 秒内未就绪）');
}

/**
 * 从 target 列表里挑出应该操作的那个页面。
 *
 * 为什么不能直接取 pages[0]：这个 Chromium 里会攒出 about:blank 标签（启动参数带的、
 * 或登录流程弹出的），而 /json/list 的顺序不保证。取第一个就会连到空白页 ——
 * 实测遇到过：状态接口误报「未登录」，出图也会跑在错的标签上。
 * 所以：优先豆包页面，其次空白页（可以拿来开新对话），最后才退而取第一个。
 */
async function pickTarget() {
  const list = await (await fetch(`http://127.0.0.1:${DOUBAO_PORT}/json/list`)).json();
  const pages = list.filter((t) => t.type === 'page');
  const chosen = pages.find((t) => String(t.url).includes('doubao.com'))
    ?? pages.find((t) => t.url === 'about:blank')
    ?? pages[0];
  if (!chosen) throw new Error('豆包窗口里没有可用页面');
  return chosen;
}

/** 关掉攒下来的空白标签（只关 about:blank，不碰豆包页面） */
export async function closeBlankTabs() {
  if (!(await cdpAlive())) return { closed: 0 };
  const list = await (await fetch(`http://127.0.0.1:${DOUBAO_PORT}/json/list`)).json();
  const blanks = list.filter((t) => t.type === 'page' && t.url === 'about:blank');
  for (const t of blanks) {
    await fetch(`http://127.0.0.1:${DOUBAO_PORT}/json/close/${t.id}`);
  }
  return { closed: blanks.length };
}

/**
 * 连到**豆包页面**，返回最小 CDP 句柄。
 * evaluate 支持 awaitPromise —— 页面里 fetch 取值要靠它。
 */
export async function connect() {
  const target = await pickTarget();

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let msgId = 0;
  const pending = new Map();
  // 连接断了要把在途请求当场失败：响应永远不会来了，默默挂着会让整个任务卡死
  // （实测踩过：undici 收到超限消息后以 1006 关连接，之后每个 await 都变成永久等待）
  const failAll = (why) => {
    for (const [id, res] of pending) res({ id, error: { message: why } });
    pending.clear();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    pending.get(m.id)(m);
    pending.delete(m.id);
  };
  ws.onerror = () => failAll('CDP 连接出错（豆包窗口被关掉或调试端口断了）');
  ws.onclose = () => failAll('CDP 连接已关闭（豆包窗口被关掉或调试端口断了）');

  const send = (method, params = {}) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { pending.delete(id); res({ id, error: { message: `发送失败：${e.message}` } }); }
  });

  const evaluate = async (expression, { awaitPromise = false } = {}) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.error) throw new Error(`CDP 调用失败：${r.error.message}`);
    if (r.result?.exceptionDetails) {
      throw new Error(`页面脚本报错：${r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails).slice(0, 200)}`);
    }
    return r.result?.result?.value;
  };

  return {
    send,
    evaluate,
    close: () => { try { ws.close(); } catch { /* 已关闭 */ } },
  };
}

/** 关掉我们起的那个窗口（用浏览器级 Browser.close，不是杀进程） */
export async function closeDoubaoBrowser() {
  if (!(await cdpAlive())) return { closed: false, reason: '豆包窗口本来就没开' };
  const v = await (await fetch(`http://127.0.0.1:${DOUBAO_PORT}/json/version`)).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  await sleep(800);
  try { ws.close(); } catch { /* 无所谓 */ }
  return { closed: true };
}

/**
 * 打开（或复用）豆包对话页，并回报登录态。
 * @returns {Promise<{browser:string,url:string,title:string,loggedIn:boolean,hint:string}>}
 */
export async function openChat({ url = DOUBAO_CHAT_URL } = {}) {
  const browser = await ensureDoubaoBrowser();
  const { send, evaluate, close } = await connect();
  try {
    await send('Page.enable');
    await send('Page.navigate', { url });
    await sleep(4000);
    const info = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean);
      const txt = (document.body ? document.body.innerText : '').replace(/\\s+/g,' ');
      return {
        url: location.href,
        title: document.title,
        text: txt.slice(0, 300),
        // 「登录」按钮在 = 没登录（比看输入框可靠：未登录时输入框也在）
        hasLoginBtn: btns.includes('登录'),
        hasComposer: !!document.querySelector('[contenteditable="true"], textarea'),
        btnCount: btns.length,
      };
    })()`);
    return {
      browser,
      url: info?.url ?? url,
      title: info?.title ?? '',
      loggedIn: !!info?.hasComposer && info?.hasLoginBtn === false,
      hint: (info?.text ?? '').slice(0, 200),
    };
  } finally {
    close();
  }
}

/** 只读状态：窗口开没开、在哪一页。不开窗口、不导航 */
export async function doubaoStatus() {
  if (!(await cdpAlive())) {
    return { open: false, profile: DOUBAO_PROFILE, port: DOUBAO_PORT, hint: '豆包窗口未打开' };
  }
  const { evaluate, close } = await connect();
  try {
    const info = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean);
      return {
        url: location.href, title: document.title,
        text: (document.body ? document.body.innerText : '').replace(/\\s+/g,' ').slice(0, 200),
        loggedIn: !!document.querySelector('[contenteditable="true"], textarea') && !btns.includes('登录'),
      };
    })()`);
    return {
      open: true, profile: DOUBAO_PROFILE, port: DOUBAO_PORT,
      url: info?.url ?? '', title: info?.title ?? '', loggedIn: !!info?.loggedIn, hint: info?.text ?? '',
    };
  } catch (e) {
    return { open: true, profile: DOUBAO_PROFILE, port: DOUBAO_PORT, error: String(e.message).slice(0, 200) };
  } finally {
    close();
  }
}

/** 截图（排障用：卡住时把现场留下，比「失败了」三个字有用） */
export async function screenshot({ outFile } = {}) {
  const { send, close } = await connect();
  try {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    if (!r.result?.data) throw new Error('截图失败');
    const dst = outFile ?? path.join('data', 'pod', `doubao-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(path.resolve(dst)), { recursive: true });
    fs.writeFileSync(dst, Buffer.from(r.result.data, 'base64'));
    return { file: dst, bytes: fs.statSync(dst).size };
  } finally {
    close();
  }
}

// ── 生成一张图（实测跑通的步骤，全部基于 data-testid 锚点）──────
/** 页面上的固定锚点：豆包是 React 应用，data-testid 比 class 稳得多 */
const SEL = {
  skillImage: '[data-testid=skill_bar_button_3]',
  composer: '[data-testid=chat_input]',
  input: '[data-testid=chat_input_input]',
  fileInput: 'input[data-testid=upload-file-input]',
  uploadBtn: '[data-testid=upload_file_button]',
  sendBtn: '[data-testid=chat_input_send_button]',
};

/** 结果图的 CDN 路径特征（豆包把生成图放 /rc_gen_image/ 下，与界面图标 /rc/icon/ 区分开） */
const RESULT_PATH = '/rc_gen_image/';

/**
 * 页面上已经渲染出来的生成结果图 URL。DOM 是唯一真相：结果图的 src 就是那份签名 CDN 直链。
 * 靠 DOM 而不是 Network 域，是因为开了 Network 域会被它的 CDP 事件洪流挤爆连接（见 fetchResultBytes）。
 */
const RESULT_IMGS_EXPR = `(() => [...document.querySelectorAll('img')]
  .map((i) => i.currentSrc || i.src || '')
  .filter((u) => u.indexOf('${RESULT_PATH}') >= 0))()`;

/**
 * 等一个条件成立。
 *
 * 为什么不直接用 sleep：页面是 SPA，navigate 后要等水合；固定时长要么不够（找不到元素）、
 * 要么浪费。这里改成「轮询到条件成立为止」，超时了报出当时到底有什么。
 */
async function waitFor(evaluate, expr, { timeoutMs = 30000, intervalMs = 700, label = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await evaluate(expr); } catch (e) { last = `报错: ${e.message}`; }
    if (last === true) return true;
    await sleep(intervalMs);
  }
  throw new Error(`等待「${label}」超时（${Math.round(timeoutMs / 1000)}s），当前状态：${JSON.stringify(last)?.slice(0, 300)}`);
}

/** 当前页面有哪些 testid 锚点（差异化了就靠它重新对锚点） */
const listTestIds = `(() => [...document.querySelectorAll('[data-testid]')].map(e => e.getAttribute('data-testid')).filter((v,i,a) => a.indexOf(v) === i).join(','))()`;

/** CDP 的 send 不会 reject（连接断了就永远不 resolve），关键步骤套个超时兜底 */
const cdpWithTimeout = (p, ms = 8000) => Promise.race([
  p,
  new Promise((res) => setTimeout(() => res({ error: { message: `CDP 调用超时（${ms}ms）` } }), ms)),
]);

/** 派发一次真实 Enter 键事件（React 只认 CDP 键事件，页面里自己 dispatchEvent 造的不算） */
async function dispatchEnter(send) {
  const base = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await send('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r', ...base });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/**
 * 判断消息到底发出去没有，两个信号任一条成立即算发出：
 *   · 输入框被清空（发出后豆包会清掉编辑器内容）
 *   · 页面路径不再是裸的 /chat/（发出会建出新会话 /chat/<id>）
 * 为什么要判断：按钮兜底只能在这两条都还没成立时点，否则会把「生成中」的按钮点成「停止生成」。
 * 为什么读 textContent：标签页不在前台时 innerText 会返回空串（实测踩过）。
 */
async function waitSent({ evaluate, expr, timeoutMs = 6000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await evaluate(`({ t: ${expr}, p: location.pathname })`);
      if (!r?.t) return true;
      if (r.p && !/^\/chat\/?$/.test(r.p)) return true;
    } catch { /* 页面切走时 evaluate 会报错，继续轮询 */ }
    await sleep(700);
  }
  return false;
}

/**
 * 取回结果图的字节，返回 {buf, via, tried}。
 *
 * ⚠ 为什么**不开 Network 域**（不用那条看起来更直接的 getResponseBody 路）：
 *   豆包页面一旦被 Network 域监听，会持续吐出大量 CDP 事件（请求头、上传体、WebSocket 帧），
 *   实测会把 Node 内置 WebSocket（undici）的单条消息上限挤爆 —— 报
 *   「Max decompressed message size exceeded」并以 1006 关掉连接，
 *   之后**所有** CDP 调用都变成永久等待（踩过一次，排查很久）。
 *   所以全程不开 Network 域：结果图从 DOM 里找 URL，字节用 Page 域要过来。
 *
 * 两条路，逐条试；全失败时把每条的原因一起报出来（比「失败了」三个字有用）：
 *   ① Page.getResourceContent —— 页面已加载资源的原始内容（DevTools「来源」面板同一条路）；
 *      图可能还没加载完，所以带轮询重试
 *   ② 带 Referer 的直连 —— 防盗链只差个来源头时能救
 */
async function fetchResultBytes({ send, url, timeoutMs = 60000 }) {
  const tried = [];
  const okBuf = (b) => b && b.length > 1024;
  let frameId = null;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (frameId === null) {
      const tree = await cdpWithTimeout(send('Page.getResourceTree'));
      if (tree.error) tried.push(`getResourceTree：${tree.error.message}`);
      frameId = tree.result?.frameTree?.frame?.id ?? '';
    }
    if (frameId) {
      const g = await cdpWithTimeout(send('Page.getResourceContent', { frameId, url }), 20000);
      if (g.error) tried.push(`getResourceContent：${g.error.message}`);
      else {
        const buf = g.result.base64Encoded ? Buffer.from(g.result.content, 'base64') : Buffer.from(g.result.content, 'utf8');
        if (okBuf(buf)) return { buf, via: 'cdp-getResourceContent', tried };
        tried.push(`getResourceContent：只 ${buf.length} 字节`);
      }
    }
    await sleep(1500);
  }

  try {
    const res = await fetch(url, { headers: { Referer: 'https://www.doubao.com/' }, signal: AbortSignal.timeout(60000) });
    if (!res.ok) tried.push(`直连：HTTP ${res.status}`);
    else {
      const buf = Buffer.from(await res.arrayBuffer());
      if (okBuf(buf)) return { buf, via: 'direct-fetch', tried };
      tried.push(`直连：只 ${buf.length} 字节`);
    }
  } catch (e) {
    tried.push(`直连：${e.message ?? e}`);
  }

  throw new Error(`取回结果图失败（两条路都试过）：${[...new Set(tried)].join(' / ')}`);
}

/**
 * 跑一次「上传参考图 → 填提示词 → 发送 → 等结果 → 落盘」。
 *
 * 为什么每张图都新建对话：
 *   · 同一对话里连续发图，模型会带着上文（上一张的描述）理解新图，结果会串味
 *   · 新对话里「新出现的 /rc_gen_image/ 图」就是明确的完成信号，不会误拿上一张的结果
 *
 * 取图为什么不用「下载原图」按钮、也不直连 CDN：
 *   · 那个按钮只在鼠标悬停时才出现，多一层失效点
 *   · 结果图 CDN 是签名直链 + 防盗链（Node 直连只给 ~82 字节占位），页面内 fetch 被 CORS 挡
 *   所以结果图从 DOM 里找 URL，字节走 Page.getResourceContent（见 fetchResultBytes）。
 *
 * ⚠ 刻意**不开 Network 域**（原因见 fetchResultBytes 顶部：开了会被它的 CDP 事件洪流
 *   挤爆 Node 内置 WebSocket，连接以 1006 关闭后所有 CDP 调用永久挂起）。
 */
export async function generateOne({
  imagePath, prompt, outDir = 'data/pod/out', basename, timeoutMs = 300000, onStep,
} = {}) {
  if (!imagePath || !fs.existsSync(path.resolve(imagePath))) throw new Error(`参考图不存在：${imagePath}`);
  if (!String(prompt ?? '').trim()) throw new Error('提示词为空');

  const step = (s) => { try { onStep?.(s); } catch { /* 进度回调不该影响主流程 */ } };
  const startedAt = Date.now();
  const name = basename ?? path.basename(imagePath, path.extname(imagePath));

  await ensureDoubaoBrowser();
  const { send, evaluate, close } = await connect();
  try {
    await send('DOM.enable');
    await send('Page.enable');
    // 让页面保持「可见」。豆包窗口常常被别的窗口挡住，Chrome 的窗口遮挡检测会把标签页标成
    // hidden，从而挂起 rAF —— 豆包的 React 就不再提交渲染，回复（带结果图）压根不会进 DOM，
    // 等多久都等不到（实测：hidden 时结果图永不出现；翻成 visible 后 5s 内就出现）。
    // ⚠ bringToFront 只能短暂生效（窗口马上又被挡住），焦点模拟才是稳定的那条。
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });

    step('新建对话');
    await send('Page.navigate', { url: DOUBAO_CHAT_URL });
    // 等输入框出现 = 页面水合完成（navigate 后立刻找元素是找不到的，实测踩过）
    await waitFor(evaluate, `!!document.querySelector('${SEL.input}')`, { timeoutMs: 40000, label: '新对话输入框' });

    step('切换图像生成模式');
    // 最多点一次（在轮询里反复点会把模式点开又关掉）；先等技能栏出来，避免水合未完成时空点
    await waitFor(evaluate, `!!document.querySelector('${SEL.skillImage}') || (document.querySelector('${SEL.composer}')?.textContent || '').includes('图像生成')`, { timeoutMs: 25000, label: '图像生成入口' });
    const already = await evaluate(`(document.querySelector('${SEL.composer}')?.textContent || '').includes('图像生成')`);
    if (!already) {
      await evaluate(`(() => { const b = document.querySelector('${SEL.skillImage}'); if (b) b.click(); return !!b; })()`);
    }
    await waitFor(evaluate, `(document.querySelector('${SEL.composer}')?.textContent || '').includes('图像生成')`, { timeoutMs: 20000, label: '图像生成模式生效' });

    // 上传参考图：直接给隐藏的 file input 设文件（比拦文件选择框少一层不确定）。
    // 若 input 还没挂上，先点一下上传按钮把它催出来。
    step('上传参考图');
    await waitFor(evaluate, `(() => {
      if (document.querySelector('${SEL.fileInput}')) return true;
      const b = document.querySelector('${SEL.uploadBtn}');
      if (b) b.click();
      return false;
    })()`, { timeoutMs: 20000, label: '上传输入框（upload-file-input）' });

    // 拿 file input 的句柄：DOM.getDocument({depth:-1}) 会把整棵 DOM 拉过来（实测 400KB+），
    // 而这里只要一个元素，用 Runtime 拿 objectId 更省也更稳。
    // 附件就绪的判据不能用「composer 里有 img」：技能栏那排图标也是 composer 的子元素
    // （实测 11 张），所以拿上传前的张数当基线，比基线多才算附件到了。
    const composerImgs = (await evaluate(`document.querySelectorAll('${SEL.composer} img').length`)) ?? 0;
    const h = await send('Runtime.evaluate', { expression: `document.querySelector('${SEL.fileInput}')` });
    const objectId = h.result?.result?.objectId;
    if (!objectId) throw new Error('拿不到上传输入框的句柄；当前锚点：' + await evaluate(listTestIds));
    await send('DOM.setFileInputFiles', { files: [path.resolve(imagePath)], objectId });
    await waitFor(evaluate, `document.querySelectorAll('${SEL.composer} img').length > ${composerImgs}`, { timeoutMs: 30000, intervalMs: 1000, label: '参考图附件就绪' });

    step('填入提示词');
    await evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (!ed) return false; ed.focus(); return true; })()`);
    await send('Input.insertText', { text: String(prompt) });
    await sleep(1000);

    // 发送判据是「输入框被清空」，所以填词必须先真的填进去（填不进去就分不清
    // 「没发出去」和「根本没内容可发」，那会静默把空消息当成已发送）。
    // 用 textContent：标签页不在前台时 innerText 返回空串（实测踩过）。
    const inputText = `(document.querySelector('${SEL.input}')?.textContent || '').trim()`;
    if (!String(await evaluate(inputText) ?? '')) throw new Error(`提示词没填进输入框（当前锚点：${await evaluate(listTestIds)}`);
    step('发送');
    await waitFor(evaluate, `!!document.querySelector('${SEL.sendBtn}')`, { timeoutMs: 15000, label: '发送按钮' });
    // 实测：这个发送按钮的 JS .click() 与 CDP 指针点击都不生效，只有真实键盘 Enter 发得出去。
    // 但也出现过「Enter 后输入框没被清空、随后点按钮才发出」，所以两条都留着：
    // 先派发 Enter，只在「确认还没发出去」时才点按钮兜底——
    // 消息一旦发出去输入框会被清空/会话已建立，那时再点按钮就变成「停止生成」，会把正在出的图掐掉。
    await evaluate(`(() => { const ed = document.querySelector('${SEL.input}'); if (ed) ed.focus(); return !!ed; })()`);
    await dispatchEnter(send);
    if (!(await waitSent({ evaluate, expr: inputText }))) {
      step('发送（Enter 没反应，点按钮兜底）');
      await evaluate(`(() => { const b = document.querySelector('${SEL.sendBtn}'); if (b) b.click(); return !!b; })()`);
      if (!(await waitSent({ evaluate, expr: inputText }))) {
        let shot = null;
        try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-send-fail-${Date.now()}.png`) })).file; } catch { /* 截图失败不掩盖原错 */ }
        throw new Error(`没能把消息发出去${shot ? `，现场截图：${shot}` : ''}；当前锚点：${await evaluate(listTestIds)}`);
      }
    }

    // 等结果：以「DOM 里出现 /rc_gen_image/ 的图」为准
    step('等待生成');
    let pick = null;
    const genDeadline = Date.now() + timeoutMs;
    while (Date.now() < genDeadline) {
      await sleep(3000);
      const urls = (await evaluate(RESULT_IMGS_EXPR)) ?? [];
      // 优先拿非压缩变体（qvalue 是界面缩略图，几万字节；原图是 MB 级）
      const full = urls.filter((u) => u.indexOf('qvalue') < 0);
      pick = (full.length ? full : urls).at(-1) ?? null;
      if (pick && pick.indexOf('qvalue') < 0) break;
      if (pick && Date.now() - startedAt > timeoutMs * 0.6) break;
    }
    if (!pick) {
      let shot = null;
      try { shot = (await screenshot({ outFile: path.join('data', 'pod', `doubao-fail-${Date.now()}.png`) })).file; } catch { /* 截图失败不掩盖原错 */ }
      throw new Error(`等豆包生成结果超时（${Math.round(timeoutMs / 1000)}s）${shot ? `，现场截图：${shot}` : ''}`);
    }

    step('取回结果图');
    const absOut = path.resolve(outDir);
    fs.mkdirSync(absOut, { recursive: true });
    const dst = path.join(absOut, `${name}.png`);
    const got = await fetchResultBytes({ send, url: pick });
    if (got.buf.length < 1024) {
      throw new Error(`取回的结果图只有 ${got.buf.length} 字节（${got.via}），显然不对；试过的路径：${[...new Set(got.tried)].join(' / ')}`);
    }
    fs.writeFileSync(dst, got.buf);

    return { file: dst, url: pick, bytes: got.buf.length, via: got.via, ms: Date.now() - startedAt };
  } finally {
    close();
  }
}
