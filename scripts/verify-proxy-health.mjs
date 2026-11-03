#!/usr/bin/env node
/**
 * 代理健康巡检（健康写回）与归属维度（ASN）的集成验证。
 *
 * 为什么必须起真服务：health 是**路由级**行为 —— 挑目标 → 经代理探测 → 写回池子 → 列表透出。
 * 纯函数断言覆盖不到这几个接缝：
 *   · 路由有没有登记、鉴权链是否照旧
 *   · `proxyUrlOf()` 必须喂**原始行**（mapRow 故意不带 password）—— 喂错就变成「密码丢了」
 *   · 占位/未启用的记录不该被拿去测（测了必然失败，徒增噪声）
 *
 * 全程只回环、不联网：本地 mock 回显源站 + 本地 mock SOCKS5 上游充当代理。
 * 库隔离：`TEMU_PROXY_DB_PATH` 与 `TEMU_DB_PATH` 都指向临时目录，真实 data/*.db 不受影响。
 *
 * 令牌：按仓库既有约定用 `GET /api/handshake` 取（同 scripts/verify-security-boundary.mjs），
 * 只用于发请求，**不写进产物、不打印**。
 *
 * 产物：data/evidence/proxy-health.json（键排序、2 空格缩进、无时间戳、无端口、无凭证）。
 * 运行：node scripts/verify-proxy-health.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'proxy-health.json');

const checks = [];
function check(name, ok, actual, expected) {
  checks.push({ actual, expected, name, ok: !!ok });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MOCK = {
  ip: '198.51.100.44',
  country: 'DE',            // 故意与记录里的 US 不同 —— 用来证明「不覆盖用户显式国家」
  region: 'Berlin',
  city: 'Berlin',
  org: 'AS64500 Mock Hosting GmbH',
};

/** mock SOCKS5 上游：握手通过后**自己当源站**回 JSON。
 * 必须等 HTTP 请求到达再回 —— 提前回并 end() 会被 undici 判成 socket hang up（实测踩到）。
 * 它忽略目标地址（回声 URL 用一个**不可能解析**的域名），所以能顺带证明一件事：
 * 目标是域名时 undici 发的是 ATYP=DOMAIN，**不在本地做 DNS 查询**。
 */
function startSocks5(payload) {
  const seen = { atyp: null, host: null, requests: 0 };
  const srv = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let phase = 'g';
    sock.on('error', () => {});
    sock.on('data', (c) => {
      if (phase === 'served') return;
      buf = Buffer.concat([buf, c]);

      if (phase === 'g') {
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;          // 等够整个 greeting，否则后面解析错位
        buf = buf.subarray(2 + n);
        sock.write(Buffer.from([5, 0]));
        phase = 'r';
      }
      if (phase === 'r') {
        if (buf.length < 10) return;
        const atyp = buf[3];
        seen.atyp = atyp;
        let off;
        if (atyp === 3) {
          const l = buf[4];
          if (buf.length < 5 + l + 2) return;
          seen.host = buf.subarray(5, 5 + l).toString();
          off = 5 + l;
        } else { seen.host = null; off = 8; }
        buf = buf.subarray(off + 2);
        sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        phase = 'h';
      }
      if (phase === 'h') {
        if (!buf.includes('\r\n\r\n')) return;
        phase = 'served';
        seen.requests += 1;
        const body = JSON.stringify(payload);
        sock.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
          + 'Content-Length: ' + Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n' + body);
        sock.end();
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ port: srv.address().port, seen, srv })));
}

/** 找一个空闲端口（先占后放，避免与 8787 撞车） */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function request({ port, pathname, method = 'GET', token, body }) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: {
      Origin: 'http://localhost:5173',
      ...(token ? { 'X-API-Token': token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(body ? { 'X-API-Nonce': String(Date.now()) + Math.random().toString(16).slice(2) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 就留 null */ }
  return { status: res.status, json, text };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ipiso-health-'));
// ⚠ 必须在 import proxy-db **之前**设好：它在导入期就会 ensureProxyTable()。
// 本脚本第一版漏了这一行（只设了子进程的 env），于是种子数据写进了真实 data/temu.db ——
// 所以在下面加了一道硬保护，宁可报错也不允许指向非临时目录。
const TMP_PROXY_DB = path.join(tmp, 'proxy.db');
process.env.TEMU_PROXY_DB_PATH = TMP_PROXY_DB;

let socks = null;
let server = null;
let serverLog = '';

try {
  socks = await startSocks5(MOCK);
  const port = await freePort();

  const env = {
    ...process.env,
    PORT: String(port),
    TEMU_PROXY_DB_PATH: TMP_PROXY_DB,
    TEMU_DB_PATH: path.join(tmp, 'products.db'),       // 绝不能碰真实 data/my-products.db
    // 故意用**不可能解析**的域名：mock 上游忽略目标直接回包。
    // 这样健康巡检能跑通，本身就证明 DNS 是代理端做的（本地若先解析就会失败）。
    TEMU_PROXY_QUALITY_URL: 'http://echo.invalid/json',
    TEMU_PROFILE_ROOT: path.join(tmp, 'profiles'),
  };

  // ── 先在库里放两条：一条可用（指向 mock SOCKS5）、一条占位 ──
  {
    const pdb = await import('../server/proxy-db.mjs');
    // 库隔离硬校验：指不到临时目录就立即停止，不继续写任何东西
    if (!String(pdb.PROXY_DB_PATH).startsWith(tmp)) {
      throw new Error('库隔离失败：proxy-db 实际指向 ' + pdb.PROXY_DB_PATH
        + '（不是临时目录）—— 拒绝继续，避免污染真实库');
    }
    pdb.createProxy({
      source: 'manual', protocol: 'socks5h', host: '127.0.0.1', port: socks.port,
      country: 'US', note: 'health-it',
    });
    pdb.createPendingProxies({ qty: 1, country: 'US' });   // host=<pending>，不该被拿去测
    try { pdb.proxyDb.close(); } catch { /* ignore */ }
  }

  // ── 起真服务 ──
  server = spawn(process.execPath, ['server/api-server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });

  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try {
      const r = await request({ port, pathname: '/api/handshake' });
      if (r.status === 200 && r.json?.token) { ready = true; break; }
    } catch { /* 还没起来 */ }
  }
  check('server.ready', ready, ready ? 'up' : 'down', 'up');

  if (ready) {
    const hs = await request({ port, pathname: '/api/handshake' });
    const token = hs.json.token;    // 只用于发请求，不入产物、不打印

    // ── 健康巡检：占位必须被排除 ──
    const health = await request({ port, pathname: '/api/proxy/health', method: 'POST', token, body: {} });
    check('health.status', health.status === 200, String(health.status), '200');
    check('health.checkedExcludesPending', health.json?.checked === 1, String(health.json?.checked), '1');
    const r0 = health.json?.results?.[0] ?? {};
    check('health.ok', r0.ok === true, String(r0.ok), 'true');
    check('health.seesMockExitIp', r0.ip === MOCK.ip, String(r0.ip), MOCK.ip);
    check('health.parsesAsn', r0.asn === 'AS64500', String(r0.asn), 'AS64500');
    check('health.classifiesDatacenter', r0.ipType === 'datacenter', String(r0.ipType), 'datacenter');
    // 关键：记录里的 US 不能被实测的 DE 覆盖（国家决定指纹时区/语言，不能替用户改）
    check('health.doesNotOverwriteCountry', r0.countryAfter === 'US', String(r0.countryAfter), 'US');
    check('health.upstreamWasUsed', socks.seen.requests > 0, 'requests=' + socks.seen.requests, '>0');
    // 目标域名以 DOMAIN 发出（未在本地解析）—— 防 DNS 泄漏
    const byDomain = socks.seen.atyp === 3 && socks.seen.host === 'echo.invalid';
    check('health.socksAtypDomainRemoteDns', byDomain,
      'atyp=' + socks.seen.atyp + ' host=' + socks.seen.host, 'atyp=3 host=echo.invalid');

    // ── 列表透出体检结果（含 ASN 维度占用）──
    const list = await request({ port, pathname: '/api/proxy/list?size=50', token });
    const rec = (list.json?.records ?? []).find((r) => r.exitIp === MOCK.ip);
    check('list.exposesAsn', rec?.asn === 'AS64500', String(rec?.asn), 'AS64500');
    check('list.exposesLastChecked', !!rec?.lastCheckedAt, rec?.lastCheckedAt ? 'present' : 'missing', 'present');
    check('list.lastCheckOkTrue', rec?.lastCheckOk === true, String(rec?.lastCheckOk), 'true');
    check('list.exposesLatency', Number.isFinite(rec?.latencyMs), String(rec?.latencyMs), 'number');

    // 占位记录：从未体检 → lastCheckOk 必须是 null（不是 false），否则分不清「没验过」与「验了不行」
    const pendingRec = (list.json?.records ?? []).find((r) => r.host === '<pending>');
    check('list.pendingNeverCheckedIsNull', pendingRec?.lastCheckOk === null, String(pendingRec?.lastCheckOk), 'null');

    // ── ASN 同源提示（不阻塞）──
    // 再建一条指向同一个 mock（因此同 ASN）的代理，体检后分别分配给两个店铺
    const created = await request({ port, pathname: '/api/proxy/create', method: 'POST', token, body: { source: 'manual', protocol: 'socks5h', host: '127.0.0.1', port: socks.port, country: 'US' } });
    const secondId = created.json?.id;
    check('asnSetup.secondProxyCreated', Number.isInteger(secondId), String(secondId), 'id');
    await request({ port, pathname: '/api/proxy/health', method: 'POST', token, body: { ids: [secondId] } });

    const firstId = rec?.id;
    const a1 = await request({ port, pathname: '/api/proxy/assign', method: 'POST', token, body: { ids: [firstId], mallId: 'MALL_A' } });
    check('asnSetup.firstAssigned', a1.status === 200, String(a1.status), '200');
    const a2 = await request({ port, pathname: '/api/proxy/assign', method: 'POST', token, body: { ids: [secondId], mallId: 'MALL_B' } });
    const warnText = (a2.json?.warnings ?? []).join(' | ');
    check('asn.sameAsnWarns', /ASN 同源/.test(warnText), warnText.includes('ASN 同源') ? 'warned' : (warnText || 'no-warning'), 'warned');
    check('asn.warningSaysNotBlocking', /不阻止分配/.test(warnText), /不阻止分配/.test(warnText) ? 'explicit' : 'missing', 'explicit');
    // 提示不能变成阻塞
    check('asn.assignNotBlocked', a2.status === 200, String(a2.status), '200');

    // ── 双维度占用：两条同 ASN、不同 /24 ──
    // 构造不同 /24：把第二条的 host 换到另一个网段（但要能体检，所以得指向同一 mock）。
    // 这里不比网段，只验证 ASN 维度真的把「同一 ASN 的多条」归到一起。
    const list2 = await request({ port, pathname: '/api/proxy/list?size=50', token });
    const g = list2.json?.groups ?? {};
    const asnGroup = (g.asns ?? []).find((e) => e.asn === 'AS64500');
    check('groups.asnAggregatesSameAsn', asnGroup?.count === 2, JSON.stringify(g.asns ?? []), '[{asn:AS64500,count:2}]');
    check('groups.unknownNotCountedAsSafe', g.asnUnknown === 0, String(g.asnUnknown), '0');
    check('groups.subnetDimensionKept', (g.subnets ?? []).length === 1, JSON.stringify((g.subnets ?? []).map((e) => e.subnet)), '1 subnet (同 host 同 /24)');
  }
} catch (e) {
  check('unexpected', false, e.message, 'no-error');
} finally {
  if (server) { try { server.kill(); } catch { /* 已退出 */ } }
  await sleep(300);
  if (socks) socks.srv.close();
  if (socks) socks.srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

checks.sort((a, b) => a.name.localeCompare(b.name));
const failed = checks.filter((c) => !c.ok);
const passed = checks.length - failed.length;
fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
fs.writeFileSync(EVIDENCE_FILE, JSON.stringify({
  checks: checks.map((c) => ({ actual: c.actual, expected: c.expected, name: c.name, ok: c.ok })),
  failed, passed, total: checks.length,
}, null, 2) + '\n', 'utf8');

for (const c of checks) {
  console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `  ${JSON.stringify(c.actual)} != ${JSON.stringify(c.expected)}`}`);
}
console.log(`evidence=${EVIDENCE_FILE}`);
console.log(`代理健康巡检：${passed}/${checks.length} 一致`);
if (failed.length && serverLog) console.log('--- 服务端日志尾部 ---\n' + serverLog.slice(-800));
process.exitCode = failed.length === 0 ? 0 : 1;
