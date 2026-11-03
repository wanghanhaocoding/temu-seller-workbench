/**
 * 出口 IP 实测 —— 「配置了代理」≠「真的在走代理」。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么必须有这一层
 *   `proxy-db.proxyForMall()` 只回答「这个店铺**配了**哪条代理」，
 *   它证明不了一件事：浏览器现在发出的请求到底从哪个 IP 出去。
 *   于是「先无代理开过店铺 → 之后才配代理 → 再打开店铺」这类缺陷
 *   （--proxy-server 是启动参数、进程内不可变，盲复用会让浏览器继续直连）
 *   会照常显示成一张绿色「IP: socks5h://host:port」标签 —— UI 在替一个
 *   从未被验证的事实背书。
 *
 *   竞品把这件事写进了官方使用教程：打开店铺后，自己在浏览器里访问 IP 查询页，
 *   「这里会显示你刚刚购买的 IP」。**这就是它唯一的验收手段。**
 *   本模块把那一步产品化：在店铺浏览器**内部**真发一次请求，把出口 IP 拿回来比对。
 *
 * 为什么必须在浏览器里测、而不是在 Node 里测
 *   Node 侧（undici ProxyAgent）走的是 HTTP 请求层，与浏览器的 `--proxy-server`
 *   是两条独立链路。Node 测通不能推出浏览器走了代理 —— 那正是上面那个缺陷的场景。
 *   所以探针必须由**同一个 Chromium 实例**发出。
 *
 * 怎么绕开 CORS
 *   用 DevTools HTTP API 开一个**独立标签页**（PUT /json/new?<url>）。
 *   顶层导航不受 CORS 约束，直接读 `document.body.innerText` 就是响应体。
 *   该标签页由同一个浏览器创建，因此继承同一个 `--proxy-server`。
 * ══════════════════════════════════════════════════════════════════════════
 */

import { isIpLiteral } from './fingerprint.mjs';

/** 默认 IP 回显服务（返回 { ip, country, region, org }）。可用环境变量覆盖。 */
export const DEFAULT_IP_ECHO_URL = 'https://ipinfo.io/json';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 探针 URL。为什么允许覆盖：
 *   · 离线/回归测试要指向本地 mock（否则门禁就得联网）
 *   · 默认服务在国内网络可能不可达，用户可换成自己可达的同类接口
 */
export function ipEchoUrl() {
  return process.env.TEMU_IP_ECHO_URL || DEFAULT_IP_ECHO_URL;
}

/**
 * 解析回显服务响应体。
 *
 * 只认「有 ip 字段且 ip 长得像 IP」的 JSON —— 拿不到 IP 一律抛错。
 * 绝不返回 `{ ip: null }` 让调用方以为「测过了但没拿到」：那会变成新的静默假绿。
 *
 * @param {string} text 响应体原文
 * @returns {{ip:string, country:string|null, region:string|null, org:string|null}}
 */
export function parseIpEcho(text) {
  const raw = String(text ?? '').trim();
  if (!raw) throw new Error('回显服务返回空内容');
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    // 常见于：导航失败落在 Chromium 错误页，body 是错误描述
    throw new Error('回显服务未返回 JSON：' + raw.replace(/\s+/g, ' ').slice(0, 120));
  }
  const ip = String(j?.ip ?? '').trim();
  if (!ip) throw new Error('回显服务响应里没有 ip 字段');
  if (!isIpLiteral(ip)) throw new Error('回显服务返回的 ip 不像地址：' + ip.slice(0, 60));
  const cc = j?.country == null ? null : String(j.country).trim().toUpperCase();
  return {
    ip,
    country: cc && cc.length <= 3 ? cc : null,
    region: j?.region == null ? null : String(j.region).trim().slice(0, 60),
    org: j?.org == null ? null : String(j.org).trim().slice(0, 120),
  };
}

/**
 * 比对「实测出口」与「配置的代理」。纯函数 —— 判定语义全部在这里，便于离线断言。
 *
 * @param {object} input
 * @param {object|null} input.configured proxy-db 的代理行（null = 该店铺没配代理）
 * @param {object|null} input.exit       探针结果（probeExitIp 的返回值）
 * @param {string|null} [input.error]    探针失败原因（给了就一律判 error，**不当作通过**）
 * @returns {{verdict:'error'|'direct'|'match'|'ip-mismatch'|'country-mismatch'|'unverifiable', ok:boolean, reasons:string[]}}
 */
export function compareExitIp({ configured = null, exit = null, error = null } = {}) {
  const reasons = [];

  // 探针失败绝不等于「没问题」—— 这是本项目反复守的一条线
  if (error) return { verdict: 'error', ok: false, reasons: ['探针失败：' + error] };
  if (!exit || !exit.ip) return { verdict: 'error', ok: false, reasons: ['探针未返回出口 IP'] };

  // 没配代理时直连是**预期行为**，不是失败：此 IP 就是本机出口
  if (!configured || !configured.enabled) {
    return {
      verdict: 'direct',
      ok: true,
      reasons: ['该店铺未配置代理：浏览器直连，实测到的就是本机出口 IP'],
    };
  }

  const host = String(configured.host ?? '');
  const want = configured.country ? String(configured.country).trim().toUpperCase() : null;
  const got = exit.country ? String(exit.country).trim().toUpperCase() : null;

  // 国家不符优先报：即使 IP 对不上也要先把这条强关联信号说出来
  if (want && got && want !== got) {
    reasons.push(`国家不符：记录里是 ${want}，实测出口是 ${got}`
      + '（出口地与时区语言不一致是平台最容易识别的关联信号）');
    return { verdict: 'country-mismatch', ok: false, reasons };
  }

  if (isIpLiteral(host)) {
    if (host !== exit.ip) {
      reasons.push(`代理 host（${host}）与实测出口 IP（${exit.ip}）不同`
        + '。两种读法：① 请求没从这个代理出去（代理已失效，或浏览器没吃到 --proxy-server）'
        + '—— 这是要立刻查的；② 该供应商是网关/轮换出口，出口 IP 本来就不等于你填的 host'
        + '—— 这属正常，按国家比对即可（给这条代理补上「国家」）');
      return { verdict: 'ip-mismatch', ok: false, reasons };
    }
    reasons.push(`代理 host 与实测出口 IP 一致（${exit.ip}）`);
    return { verdict: 'match', ok: true, reasons };
  }

  // host 是域名：不能逐字比对，只能靠国家
  if (want && got) {
    reasons.push(`代理 host 是域名（${host}），无法逐字比对；按国家比对一致（${got}）`);
    return { verdict: 'match', ok: true, reasons };
  }
  reasons.push(`代理 host 是域名（${host}）且记录里没标国家：无法验证出口是否与配置一致`
    + '（给这条代理补上「国家」后即可比对）');
  return { verdict: 'unverifiable', ok: false, reasons };
}

/** 连标签页的 ws，轮询读出文档正文（顶层导航，不受 CORS 影响） */
async function readDocumentText(wsUrl, timeoutMs) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('探针标签页 CDP 连接失败'));
  });

  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const evaluate = (expression) => new Promise((res) => {
    const id = ++msgId;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  });

  const deadline = Date.now() + timeoutMs;
  let sawText = '';
  let lastTitle = '';
  try {
    while (Date.now() < deadline) {
      const r = await evaluate('document.body ? document.body.innerText : ""');
      const text = r?.result?.result?.value ?? '';
      if (text.trim()) {
        sawText = text;
        try {
          parseIpEcho(text);
          return text;              // 已经是可解析的回显内容
        } catch { /* 还没加载完，继续等 */ }
      }
      const t = await evaluate('document.title');
      lastTitle = t?.result?.result?.value ?? lastTitle;
      await sleep(400);
    }
  } finally {
    try { ws.close(); } catch { /* 已关闭 */ }
  }

  // 超时：把「实际看到了什么」带出来，便于判断是代理不通还是服务不可达
  const hint = sawText
    ? '最后拿到：' + sawText.replace(/\s+/g, ' ').slice(0, 120)
    : (lastTitle ? '页面标题：' + String(lastTitle).slice(0, 120) + '（多半是代理不通或页面未加载）' : '页面无内容');
  throw new Error('探针超时（' + Math.round(timeoutMs / 1000) + 's）：' + hint);
}

/**
 * 在指定 Chromium 实例内部实测出口 IP。
 *
 * @param {object} opts
 * @param {number} opts.port      该实例的 CDP 端口
 * @param {string} [opts.url]     回显服务地址（默认 ipEchoUrl()）
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:boolean, ip:string|null, country:string|null, region:string|null, org:string|null, url:string, error:string|null}>}
 *          失败时 `ok:false` 且 `error` 非空；**不会**返回「未知但算通过」的结果
 */
export async function probeExitIp({ port, url = ipEchoUrl(), timeoutMs = 20000 } = {}) {
  const base = `http://127.0.0.1:${Number(port)}`;
  const fail = (error) => ({ ok: false, ip: null, country: null, region: null, org: null, url, error });
  let target = null;

  try {
    // PUT 是 Chrome 对该端点的要求（GET 返回 405）
    const res = await fetch(`${base}/json/new?${encodeURIComponent(url)}`,
      { method: 'PUT', signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('开标签页失败：/json/new ' + res.status);
    target = await res.json();
    if (!target?.webSocketDebuggerUrl) throw new Error('/json/new 未返回调试地址');

    const text = await readDocumentText(target.webSocketDebuggerUrl, timeoutMs);
    return { ok: true, ...parseIpEcho(text), url, error: null };
  } catch (e) {
    return fail(e.message);
  } finally {
    // 探针标签页必须关掉：它是一个真实的额外页面，留着会干扰「打开店铺」的页面选择
    if (target?.id) {
      try {
        await fetch(`${base}/json/close/${target.id}`, { signal: AbortSignal.timeout(3000) });
      } catch { /* 关不掉不致命：下次连接会取第一个 page target */ }
    }
  }
}
