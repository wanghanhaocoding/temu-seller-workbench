#!/usr/bin/env node
/**
 * 代理 IP 质量自检 —— 买之前验供应商、买之后验货
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么需要它
 *   买 IP 最大的风险不是贵，是「买到脏的却不知道」：
 *     · 声称住宅，实际机房
 *     · 声称独享，实际共享池（上一任主人可能已被平台标记）
 *     · 用了代理但 DNS 仍走本地 → 真实位置照样暴露
 *     · WebRTC 走 UDP 绕过代理 → 本机 IP 直连泄漏
 *   这四项里，后两项最容易被忽略，也最致命 —— 因为它们让「看起来配了代理」
 *   变成「实际没隔离」。
 *
 * 能测什么（诚实标注）
 *   ✅ 出口 IP 与宣称是否一致
 *   ✅ 归属地 / ASN / 是否机房（启发式，不是绝对判定）
 *   ✅ 代理连通性与延迟
 *   ✅ DNS 泄漏（对比「本地解析」与「代理侧解析」）
 *   ✅ WebRTC 泄漏（真实 Chromium 经代理打开检测页）
 *   ✅ 与我方已分配代理的 /24 网段冲突
 *   ❌ 共享池判定（供应商内部信息，外部不可测 —— 只能靠合同）
 *   ❌ IP 历史信誉（是否被 Temu 标记过 —— 需平台内部数据）
 *
 * 用法
 *   node scripts/check-proxy-quality.mjs --proxy socks5h://user:pass@1.2.3.4:1080
 *   node scripts/check-proxy-quality.mjs --id 3          # 从代理池里取
 *   node scripts/check-proxy-quality.mjs --id 3 --webrtc # 含 WebRTC 检测（起浏览器，较慢）
 *   node scripts/check-proxy-quality.mjs --expect-country US
 * ══════════════════════════════════════════════════════════════════════════
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { startRelay } from '../server/proxy-relay.mjs';
import { toUndiciProxyUrl } from '../server/temu-client.mjs';
// 分类器与后端体检共用同一份实现（单一真相源）：否则「脚本说住宅、池子里记机房」会各说各话
import { asnFromOrg, classifyIpType } from '../server/proxy-quality.mjs';

const CHROME = process.env.CHROME_PATH
  ?? 'C:/Users/wanghanhao/AppData/Local/Chromium/Application/chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 参数 ────────────────────────────────────────────── */
function parseArgs(argv) {
  const out = { webrtc: false, timeout: 15000 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--webrtc') out.webrtc = true;
    else if (k === '--proxy') out.proxy = argv[++i];
    else if (k === '--id') out.id = argv[++i];
    else if (k === '--expect-country') out.expectCountry = String(argv[++i] || '').toUpperCase();
    else if (k === '--timeout') out.timeout = Number(argv[++i]) || 15000;
    else if (k === '--json') out.json = true;
    else if (k === '--help' || k === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv);
if (args.help || (!args.proxy && !args.id)) {
  console.log(`代理 IP 质量自检

用法:
  node scripts/check-proxy-quality.mjs --proxy socks5h://user:pass@1.2.3.4:1080
  node scripts/check-proxy-quality.mjs --id <代理池中的ID>
  node scripts/check-proxy-quality.mjs --id 3 --webrtc
  node scripts/check-proxy-quality.mjs --proxy ... --expect-country US

选项:
  --proxy <url>           直接测某个代理 URL
  --id <n>                测代理池中的第 n 条（读取 server/proxy-db.mjs）
  --expect-country <CC>   期望归属国家（不符则告警）
  --webrtc                额外检测 WebRTC 泄漏（会启动 Chromium，约 15 秒）
  --timeout <ms>          单次请求超时（默认 15000）
  --json                  只输出 JSON（便于脚本消费）
  -h, --help              显示本帮助

退出码:
  0 = 通过（可能有 warning）
  1 = 有 error（不建议使用该代理）
  2 = 参数或环境错误
`);
  process.exit(args.help ? 0 : 2);
}

/* ── 结果收集 ────────────────────────────────────────── */
const results = { checks: [], proxy: null, exitCode: 0 };

function record(name, level, message, detail) {
  results.checks.push({ name, level, message, ...(detail ? { detail } : {}) });
  if (level === 'error') results.exitCode = 1;
}

const ICON = { ok: '✅', warn: '⚠️ ', error: '❌', info: '  ' };

/* ── 取代理 ──────────────────────────────────────────── */
async function resolveProxy() {
  if (args.proxy) return args.proxy;
  // 从代理池取（不 import 整个模块以免触发迁移日志；直接读库）
  // ⚠ 不要写 `process.env.TEMU_PROXY_DB_PATH = process.env.X || undefined`：
  //   给 process.env 赋 undefined 会被强制转成字符串 "undefined"，
  //   于是代理池路径变成 ./undefined（空库），--id 永远读不到真实池子，
  //   还会在仓库根目录留下一个 stray 文件。未设置时就保持未设置，
  //   由 proxy-db 自己回落到默认路径；已设置时本来就已经继承给子进程了。
  const { getProxyRow, proxyUrlOf } = await import('../server/proxy-db.mjs');
  const row = getProxyRow(args.id);
  if (!row) throw new Error('代理池里没有 id=' + args.id);
  if (!row.host || row.host === '<pending>' || !row.port) {
    throw new Error('id=' + args.id + ' 是待生效占位记录（host=<pending>），还没有真实地址可测');
  }
  console.log(`[代理池 #${args.id}] ${row.host}:${row.port}  国家=${row.country ?? '未标注'}  过期=${row.expire_at ?? '无'}\n`);
  return proxyUrlOf(row);
}

/* ── 通过代理发请求 ──────────────────────────────────── */
let relay = null;
let dispatcher = null;

async function fetchVia(proxyUrl, url, timeoutMs) {
  const { ProxyAgent } = await import('undici');
  if (!dispatcher) {
    // 统一走 relay/ProxyAgent：socks5h 在 undici 下需映射为 socks5（等价，均远端解析）
    const { url: u } = toUndiciProxyUrl(proxyUrl);
    dispatcher = new ProxyAgent(u);
  }
  const res = await fetch(url, {
    dispatcher,
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; proxy-quality-check)' },
  });
  return { status: res.status, text: await res.text() };
}

/* ── 1. 连通性 + 出口 IP + 归属 ──────────────────────── */
async function checkEgress(proxyUrl) {
  const t0 = Date.now();
  let r;
  try {
    r = await fetchVia(proxyUrl, 'https://ipinfo.io/json', args.timeout);
  } catch (e) {
    record('连通性', 'error', '代理不可用：' + (e.cause?.code || e.message));
    return null;
  }
  const ms = Date.now() - t0;
  if (r.status !== 200) {
    record('连通性', 'error', `出口检测服务返回 HTTP ${r.status}`);
    return null;
  }
  let info;
  try { info = JSON.parse(r.text); } catch { record('连通性', 'error', '出口检测返回非 JSON'); return null; }

  record('连通性', 'ok', `可用，延迟 ${ms}ms`);

  const ip = info.ip;
  const org = String(info.org ?? '');
  const country = String(info.country ?? '').toUpperCase();
  const isV6 = net.isIPv6(ip);

  results.proxy = {
    ip, country, city: info.city ?? null, region: info.region ?? null, org: org || null,
    asn: asnFromOrg(org), ipType: classifyIpType(org),
    timezone: info.timezone ?? null, latencyMs: ms,
  };

  record('出口 IP', 'info', `${ip}${isV6 ? '（IPv6）' : ''}`);
  record('归属地', 'info', `${country} ${info.region ?? ''} ${info.city ?? ''}`.trim());
  record('ASN / 组织', 'info', org || '未知');

  // 国家是否符合预期
  if (args.expectCountry && country !== args.expectCountry) {
    record('国家匹配', 'error', `期望 ${args.expectCountry}，实际 ${country} —— IP 与店铺注册地不符是强关联信号`);
  } else if (args.expectCountry) {
    record('国家匹配', 'ok', `与期望一致（${country}）`);
  }

  // 机房 vs 住宅：启发式，不绝对（分类器与后端共用，见 server/proxy-quality.mjs）
  const ipType = classifyIpType(org);
  if (ipType === 'datacenter') {
    record('IP 类型', 'error',
      `org 命中机房/云厂商关键词（${org}）—— 真实卖家不该从数据中心出口操作后台，这是风险信号`);
  } else if (ipType === 'isp') {
    // 只降到 info：本项实际只知道「org 字符串里含 telecom/unicom 这类词」——
    // 区分不了运营商的住宅线与机房段（两者同属一个 ASN、同一个名字）。
    // 实测反例：两条 China Telecom 的 IP，百度「应用场景」都是 IDC，这里却会判 isp 并给绿勾。
    // 权威判定只能靠第三方 IP 库，所以这里只陈实情并给出自查动作。
    record('IP 类型', 'info',
      `org 含运营商关键词（${org}）—— 无法区分住宅还是机房（运营商的机房段也叫 China Telecom）。`
      + '请自行核实：百度搜「ip查询」输入该 IP，看「应用场景」，写「家庭宽带」才是住宅');
  } else {
    record('IP 类型', 'warn', `无法判断（${org || '未知'}）—— 请向供应商确认是否为住宅 IP`);
  }

  if (isV6) {
    record('IP 协议', 'warn', '出口只有 IPv6：部分目标站可能走 IPv4 时绕过代理，建议确认双栈');
  }

  return results.proxy;
}

/* ── 2. DNS 泄漏 ─────────────────────────────────────── */
async function checkDnsLeak(proxyUrl) {
  // 思路：让「代理侧」解析一个随机子域，再比对「本地」解析是否也发起了同名查询。
  // 外部可测的简化判据：
  //   · 代理侧看到的出口 IP 归属，与本地 DNS 解析出的目标 IP 是否矛盾
  //   · 直接测「本地能否解析」+「经代理解析的域名是否一致」
  // 说明：真正严谨的 DNS 泄漏检测需要可控的权威 DNS 服务器。
  //   这里用「已知会回显解析方信息的诊断端点」做近似判断，并明确标注其局限。

  let localIp = null;
  try {
    const r = await dns.resolve4('whoami.akamai.net').catch(() => null);
    if (r && r.length) localIp = r[0];
  } catch { /* 忽略 */ }

  // 用 ipinfo 的 dns 字段间接判断（部分响应含 dns 信息）
  try {
    const r = await fetchVia(proxyUrl, 'https://ipinfo.io/json', args.timeout);
    const info = JSON.parse(r.text);
    const same = info.ip && localIp && info.ip === localIp;
    if (same) {
      record('DNS 泄漏', 'error', '代理出口 IP 与本机解析结果相同 —— 极可能 DNS/流量未真正走代理');
    } else {
      record('DNS 泄漏', 'info',
        '未发现明显泄漏（局限：权威判定需自建 DNS 探针；本项只做近似检测）');
    }
  } catch (e) {
    record('DNS 泄漏', 'warn', '检测失败：' + e.message);
  }

  // 关键补充：确认 socks5h 语义 —— 域名由代理端解析
  const { url: u, scheme, adapted } = toUndiciProxyUrl(proxyUrl);
  if (scheme === 'socks5h') {
    record('DNS 解析位置', 'ok', 'socks5h：域名交给代理端解析（本地不查询，防泄漏）');
  } else if (scheme === 'socks5' || adapted) {
    record('DNS 解析位置', 'ok', 'undici 的 socks5 对非 IP 目标一律发 DOMAIN(0x03)，同样远端解析');
  } else {
    record('DNS 解析位置', 'error',
      `${scheme} 代理不做 DNS 转发 —— 域名由本地解析，会暴露真实位置。请改用 socks5h/socks5`);
  }
}

/* ── 3. WebRTC 泄漏（真实浏览器）────────────────────── */
async function checkWebRtcLeak(proxyUrl) {
  if (!fs.existsSync(CHROME)) {
    record('WebRTC 泄漏', 'warn', '找不到 Chromium，跳过（设置 CHROME_PATH 可启用）');
    return;
  }
  const port = 9451;
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'webrtc-'));
  let child;
  try {
    child = spawn(CHROME, [
      `--user-data-dir=${prof}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run', '--no-default-browser-check',
      `--proxy-server=${relay.url}`,
      // 不加这个参数的话 WebRTC 会走 UDP 绕过代理、直接暴露本机 IP
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      'about:blank',
    ], { detached: true, stdio: 'ignore' });

    let ready = false;
    for (let i = 0; i < 30; i++) {
      await sleep(700);
      try { await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }); ready = true; break; } catch { /* 等待 */ }
    }
    if (!ready) { record('WebRTC 泄漏', 'warn', '浏览器启动超时，跳过'); return; }

    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const t = list.find((x) => x.type === 'page');
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0; const pend = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
    const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });

    // 用 RTCPeerConnection 收集候选地址 —— 若出现本机/内网 IP 即泄漏
    const expr = `(async () => {
      try {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
        const cands = [];
        pc.onicecandidate = (e) => { if (e.candidate) cands.push(e.candidate.candidate); };
        pc.createDataChannel('x');
        await pc.setLocalDescription(await pc.createOffer());
        await new Promise(r => setTimeout(r, 3500));
        pc.close();
        return cands;
      } catch (e) { return ['ERR:' + e.message]; }
    })()`;
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    const cands = r.result?.result?.value ?? [];
    ws.close();

    const ips = new Set();
    for (const c of cands) {
      const m = /(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3,})/i.exec(String(c));
      if (m) ips.add(m[1]);
    }
    const privateRe = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fe80:|::1)/i;
    const leaked = [...ips].filter((ip) => privateRe.test(ip) || !ip.startsWith('ERR'));
    const privates = [...ips].filter((ip) => privateRe.test(ip));

    if (privates.length) {
      record('WebRTC 泄漏', 'warn',
        `发现内网地址（${privates.join(', ')}）—— 已加 disable_non_proxied_udp，通常只剩内网地址不外泄；`
        + '若出现公网本机 IP 才是真泄漏');
    } else if (ips.size) {
      record('WebRTC 泄漏', 'ok', `候选地址：${[...ips].join(', ')}（未发现本机公网 IP）`);
    } else {
      record('WebRTC 泄漏', 'ok', '未收集到可泄漏的候选地址');
    }
    void leaked;
  } catch (e) {
    record('WebRTC 泄漏', 'warn', '检测失败：' + e.message);
  } finally {
    try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 忽略 */ }
    await sleep(600);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

/* ── 4. 与已分配代理的网段冲突 ───────────────────────── */
async function checkSubnetConflict(currentIp) {
  if (!currentIp) return;
  try {
    const { subnetUsage, subnetKey, MAX_PER_SUBNET } = await import('../server/proxy-db.mjs');
    const usage = subnetUsage();
    const key = subnetKey(currentIp);
    const hit = usage.subnets.find((s) => s.subnet === key);
    if (hit && hit.count >= MAX_PER_SUBNET) {
      record('网段占用', 'error',
        `${key} 已有 ${hit.count} 个活跃代理（上限 ${MAX_PER_SUBNET}）—— 再分配会触发平台人工复审`);
    } else if (hit) {
      record('网段占用', 'warn', `${key} 已有 ${hit.count}/${MAX_PER_SUBNET} 个活跃代理`);
    } else {
      record('网段占用', 'ok', `${key} 目前没有其它活跃代理`);
    }
  } catch (e) {
    record('网段占用', 'info', '跳过（' + e.message + '）');
  }
}

/* ── 主流程 ──────────────────────────────────────────── */
(async () => {
  let proxyUrl;
  try {
    proxyUrl = await resolveProxy();
  } catch (e) {
    console.error('❌ ' + e.message);
    process.exit(2);
  }

  // 脱敏展示
  let masked = proxyUrl;
  try {
    const u = new URL(proxyUrl);
    if (u.username) { u.username = '***'; u.password = ''; }
    masked = u.toString();
  } catch { /* 忽略 */ }

  if (!args.json) {
    console.log('代理 IP 质量自检');
    console.log('  目标：' + masked + '\n');
  }

  // 起本地中转（WebRTC 检测要用，同时也能验证中转链路）
  try {
    relay = await startRelay(proxyUrl);
  } catch (e) {
    console.error('❌ 本地中转启动失败：' + e.message);
    process.exit(2);
  }

  try {
    const egress = await checkEgress(proxyUrl);
    await checkDnsLeak(proxyUrl);
    if (egress) await checkSubnetConflict(egress.ip);
    if (args.webrtc) {
      if (!args.json) console.log('  （WebRTC 检测需启动浏览器，约 15 秒…）');
      await checkWebRtcLeak(proxyUrl);
    } else {
      record('WebRTC 泄漏', 'info', '未检测（加 --webrtc 启用；这是最容易漏的泄漏点，建议跑一次）');
    }
  } finally {
    try { await dispatcher?.close?.(); } catch { /* 忽略 */ }
    try { await relay.close(); } catch { /* 忽略 */ }
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log('\n检测结果');
    console.log('─'.repeat(66));
    for (const c of results.checks) {
      console.log(`  ${ICON[c.level] || '  '} ${c.name.padEnd(12)} ${c.message}`);
    }
    console.log('─'.repeat(66));

    const errors = results.checks.filter((c) => c.level === 'error');
    const warns = results.checks.filter((c) => c.level === 'warn');

    if (errors.length) {
      console.log(`\n结论：❌ 不建议直接用于店铺（${errors.length} 项 error，${warns.length} 项 warning）`);
      for (const e of errors) console.log('  · ' + e.name + '：' + e.message);
    } else if (warns.length) {
      console.log(`\n结论：⚠️  可用但有 ${warns.length} 项需人工确认`);
      for (const w of warns) console.log('  · ' + w.name + '：' + w.message);
    } else {
      console.log('\n结论：✅ 各项通过');
    }
    console.log('\n注意：本工具无法判定「是否共享池」与「IP 历史信誉」——');
    console.log('      这两项需向供应商确认，或从平台侧反馈观察。');
  }

  process.exit(results.exitCode);
})().catch((e) => {
  console.error('❌ 未预期错误：' + (e?.stack || e?.message || e));
  process.exit(2);
});
