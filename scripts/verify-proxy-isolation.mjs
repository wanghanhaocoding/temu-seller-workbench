#!/usr/bin/env node
/**
 * IP 隔离（代理池）回归套件
 *
 * 为什么要有它：`server/proxy-relay.mjs` 的普通 HTTP 转发曾经是**静默坏的** ——
 * `req.pipe(sock)` 对 GET 立刻半关闭隧道，上游响应回来前就 EOF，客户端拿到一个
 * **假的空 200**（不是报错，所以没人会发现）。同一段还把上游原始报文灌进
 * `http.ServerResponse`，二次包装帧。两条都由本套件守住。
 *
 * 四段式（全程只回环，不联网；零新依赖）：
 *   A) relay 转发面：本地 mock SOCKS5 上游 + 本地 mock 源站，活体验证
 *      · 普通 http:// 绝对 URI 转发能拿到上游 body，且**不出现嵌套 HTTP 报文**
 *      · 目标是域名时发 ATYP=DOMAIN（= 远端解析，DNS 不泄漏本地）
 *      · RFC1929 用户名密码认证真的走了
 *      · CONNECT 隧道（Chromium 的全部 https 走这条）
 *      · 上游认证失败 → 502，且**不降级为直连**（响应里不得出现源站标记）
 *      · 上游协议白名单：非 socks5/socks5h 必须被拒
 *   B) 指纹面（纯函数）：同店恒定（不漂移）/ 异店互异 / 时区语言跟随出口国 /
 *      **国家码推导不得静默回落**（有代理但国家未知必须报错，不得默认 CN）
 *   C) 约束面（临时库）：/24 网段上限硬拒绝 + 一店一代理
 *   D) 静态面：浏览器层代理与 WebRTC 防漏参数、指纹注入早于首次导航、
 *      **实例复用一致性**（复用前必须比对 profile/代理，不一致必须重启）、
 *      **国家可编辑且有入口**（后端报错若无 UI 修正路径就是死路）
 *   E) 实例台账面（纯函数 + 临时目录）：复用判定的四种不一致都必须判为不一致，
 *      台账读写往返、清空后读不到
 *   F) 出口实测面（纯函数）：回显响应解析、以及「实测出口 vs 配置代理」的六类结论
 *      与「探针失败绝不判通过」。探针本体需要真实浏览器，由 .pi-tmp/*.mjs 另跑
 *
 * 为什么会有 D/E：CDP 端口固定（一个进程一个 Chromium），而 `--user-data-dir` /
 *   `--proxy-server` 是启动参数、进程内不可变。曾经只看「端口活着」就复用，
 *   于是「先无代理开过店铺、之后才配代理」会**报告已走代理而实际直连本机 IP**
 *   （假阳性隔离）。D/E 守的就是这条。
 *
 * 库隔离：`TEMU_PROXY_DB_PATH` 指向系统临时目录，真实 `data/temu.db` 的 proxy 表不受影响。
 *
 * 产物：data/evidence/proxy-isolation.json（键排序、2 空格缩进、无时间戳、无端口、无凭证）。
 * 末行：`IP 隔离：<N>/<N> 一致`（任一项不符则逐条打印 `✗ <项> <actual> != <expected>`，退出码 1）。
 *
 * 运行：node scripts/verify-proxy-isolation.mjs
 */

import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'proxy-isolation.json');
const BROWSER_FILE = path.join(ROOT, 'server', 'temu-browser.mjs');
const INSTANCE_FILE = path.join(ROOT, 'server', 'browser-instance.mjs');
const LOGIN_FILE = path.join(ROOT, 'auto-login.mjs');
const MODAL_FILE = path.join(ROOT, 'src', 'components', 'ProxyIsolationModal.vue');
const MALL_FILE = path.join(ROOT, 'src', 'views', 'temu', 'mall', 'index.vue');
const EXIT_FILE = path.join(ROOT, 'server', 'proxy-exit.mjs');
const API_FILE = path.join(ROOT, 'server', 'api-server.mjs');
/** 隔离库：绝不写 data/temu.db。必须在 import proxy-db 之前设好。 */
const TMP_DB = path.join(os.tmpdir(), 'verify-proxy-isolation.db');

const checks = [];
function check(name, ok, actual, expected) {
  checks.push({ actual, expected, name, ok: !!ok });
}
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

// ── mock 源站 ─────────────────────────────────────────────
function startOrigin() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ORIGIN_MARKER:' + req.url);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, srv }));
  });
}

/**
 * mock SOCKS5 上游。
 * ⚠ 必须正确处理半关闭：曾经在调试里写过一个用 `pipe` 默认 `end:true` 传播 FIN 的 mock，
 * 它自己把上游响应丢了，导致误判 relay 有缺陷。这里的转发是显式的。
 */
function startSocks5({ user, pass } = {}) {
  const seen = { atyp: null, authUsed: false, targets: [] };
  const srv = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let phase = 'g';
    let up = null;
    sock.on('error', () => {});
    sock.on('end', () => { if (up) up.end(); });
    sock.on('data', (c) => {
      if (phase === 'p') { if (up) up.write(c); return; }
      buf = Buffer.concat([buf, c]);
      if (phase === 'g') {
        if (buf.length < 2) return;
        const n = buf[1];
        if (buf.length < 2 + n) return;
        const methods = [...buf.subarray(2, 2 + n)];
        buf = buf.subarray(2 + n);
        if (user && methods.includes(0x02)) { sock.write(Buffer.from([5, 0x02])); phase = 'a'; return; }
        if (!user && methods.includes(0x00)) { sock.write(Buffer.from([5, 0x00])); phase = 'r'; return; }
        sock.write(Buffer.from([5, 0xff]));
        sock.destroy();
      }
      if (phase === 'a') {
        if (buf.length < 2) return;
        const ul = buf[1];
        if (buf.length < 3 + ul) return;
        const u = buf.subarray(2, 2 + ul).toString();
        const pl = buf[2 + ul];
        if (buf.length < 3 + ul + pl) return;
        const p = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        if (u === user && p === pass) { seen.authUsed = true; sock.write(Buffer.from([1, 0])); phase = 'r'; }
        else { sock.write(Buffer.from([1, 1])); sock.destroy(); }
      }
      if (phase === 'r') {
        if (buf.length < 4) return;
        const atyp = buf[3];
        let host;
        let off;
        if (atyp === 3) {
          const l = buf[4];
          if (buf.length < 5 + l + 2) return;
          host = buf.subarray(5, 5 + l).toString();
          off = 5 + l;
        } else if (atyp === 1) {
          if (buf.length < 10) return;
          host = [...buf.subarray(4, 8)].join('.');
          off = 8;
        } else { sock.destroy(); return; }
        const port = buf.readUInt16BE(off);
        buf = buf.subarray(off + 2);
        seen.atyp = atyp;
        seen.targets.push(`${host}:${port}`);
        phase = 'p';
        up = net.connect({ host, port }, () => {
          sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (buf.length) { up.write(buf); buf = Buffer.alloc(0); }
        });
        up.on('data', (d) => sock.write(d));
        up.on('end', () => sock.end());
        up.on('error', () => sock.destroy());
      }
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, seen, srv })));
}

/** 原始 socket：普通 HTTP 绝对 URI 转发 */
function rawForward(relayPort, url) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const c = net.connect({ host: '127.0.0.1', port: relayPort }, () => {
      c.write(`GET ${url} HTTP/1.1\r\nHost: ${u.host}\r\nConnection: close\r\n\r\n`);
    });
    let out = '';
    let err = '';
    c.on('data', (d) => { out += d.toString(); });
    c.on('error', (e) => { err = e.message; });
    c.on('close', () => resolve(out + (err ? ` [ERR ${err}]` : '')));
    setTimeout(() => { c.destroy(); resolve(out + ' [TIMEOUT]'); }, 6000).unref?.();
  });
}

/** 原始 socket：CONNECT 隧道（Chromium 的 https 全走这条） */
function rawConnect(relayPort, host, port, reqPath) {
  return new Promise((resolve) => {
    const c = net.connect({ host: '127.0.0.1', port: relayPort }, () => {
      c.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
    });
    let out = '';
    let sent = false;
    c.on('data', (d) => {
      out += d.toString();
      if (!sent && out.includes('\r\n\r\n')) {
        sent = true;
        c.write(`GET ${reqPath} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      }
    });
    c.on('close', () => resolve(out));
    setTimeout(() => { c.destroy(); resolve(out + ' [TIMEOUT]'); }, 6000).unref?.();
  });
}

async function main() {
  process.env.TEMU_PROXY_DB_PATH = TMP_DB; // 隔离库：必须在 import proxy-db 之前
  const { startRelay, parseUpstream } = await load('server/proxy-relay.mjs');
  const { deriveFingerprint } = await load('server/fingerprint.mjs');
  const { countryFromProxy, DEFAULT_COUNTRY, GEO_PROFILES } = await load('server/fingerprint.mjs');

  // ════ A) relay 转发面 ════
  const origin = await startOrigin();
  const socks = await startSocks5({ pass: 'p1', user: 'u1' });
  const relay = await startRelay(`socks5h://u1:p1@127.0.0.1:${socks.port}`);
  try {
    const plain = await rawForward(relay.port, `http://localhost:${origin.port}/a`);
    check('relay.plainForwardBodyOk', /ORIGIN_MARKER:\/a/.test(plain), /ORIGIN_MARKER:\/a/.test(plain) ? 'has marker' : JSON.stringify(plain.slice(0, 80)), 'has marker');
    check('relay.plainForwardStatusOk', /^HTTP\/1\.1 200 /.test(plain), plain.split('\r\n')[0] || '', 'HTTP/1.1 200 ');
    // 二次包装帧的特征：body 里再出现一行 HTTP 状态行
    check('relay.plainForwardNoNestedFraming', !/ORIGIN_MARKER[\s\S]*HTTP\/1\.1/.test(plain) && !/\r\n\r\nHTTP\/1\.1/.test(plain), /\r\n\r\nHTTP\/1\.1/.test(plain) ? 'nested' : 'clean', 'clean');
    check('relay.domainAtypRemoteDns', socks.seen.atyp === 3, String(socks.seen.atyp), '3 (DOMAIN)');
    check('relay.rfc1929AuthUsed', socks.seen.authUsed === true, String(socks.seen.authUsed), 'true');

    const conn = await rawConnect(relay.port, 'localhost', origin.port, '/b');
    check('relay.connectTunnelOk', /ORIGIN_MARKER:\/b/.test(conn), /ORIGIN_MARKER:\/b/.test(conn) ? 'has marker' : JSON.stringify(conn.slice(0, 60)), 'has marker');

    const bad = await startRelay(`socks5h://u1:WRONG@127.0.0.1:${socks.port}`);
    const badResp = await rawForward(bad.port, `http://localhost:${origin.port}/c`);
    await bad.close();
    check('relay.authFailIs502', /^HTTP\/1\.1 502 /.test(badResp), badResp.split('\r\n')[0] || '', 'HTTP/1.1 502 ');
    check('relay.authFailNoDirectFallback', !badResp.includes('ORIGIN_MARKER'), badResp.includes('ORIGIN_MARKER') ? 'leaked' : 'blocked', 'blocked');
  } finally {
    await relay.close();
    socks.srv.close();
    origin.srv.close();
  }

  let upstreamGuard = '';
  try { parseUpstream('http://1.2.3.4:8080'); upstreamGuard = 'accepted'; } catch { upstreamGuard = 'rejected'; }
  check('relay.upstreamProtocolAllowlist', upstreamGuard === 'rejected', upstreamGuard, 'rejected');

  // ── CONNECT 目标解析：IPv6 字面量不能被冒号切坏 ──
  // 原先是 req.url.split(':')，`[2001:db8::1]:443` 会被切成 h='['（永远连不上），
  // 而这种失败只在目标恰好是 IPv6 时出现，很难碰到也就很难被测到 —— 所以单独守。
  {
    const { parseConnectTarget } = await load('server/proxy-relay.mjs');
    const parse = (raw) => {
      try { return parseConnectTarget(raw); } catch { return null; }
    };
    const shape = (v, host, port) => !!(v && v.host === host && v.port === port);
    // actual 直接给解析结果：失败时能一眼看出是哪一段被切坏了
    // （曾经的写法返回 'parsed'/'threw'，结果 IPv6 被切成 '[2001:db8::1]' 时
    //  报的是 "parsed" != "parsed"，完全看不出问题）
    const label = (v) => (v ? JSON.stringify(v) : 'threw');

    const v4 = parse('example.com:443');
    check('relay.connectTargetHostPort', shape(v4, 'example.com', 443), label(v4), 'parsed');
    const v6 = parse('[2001:db8::1]:8443');
    check('relay.connectTargetIpv6Bracketed', shape(v6, '2001:db8::1', 8443), label(v6), 'parsed');
    const v6d = parse('[::1]');
    check('relay.connectTargetIpv6DefaultPort', shape(v6d, '::1', 443), label(v6d), 'parsed');
    const noPort = parse('example.com');
    check('relay.connectTargetDefaultPort', shape(noPort, 'example.com', 443), label(noPort), 'parsed');
    // 非法输入必须明确报错，不能静默默认成 443
    const p0 = parse('[::1]:0');
    check('relay.connectTargetRejectsPortZero', p0 === null, label(p0), 'threw');
    const pBig = parse('example.com:99999');
    check('relay.connectTargetRejectsPortRange', pBig === null, label(pBig), 'threw');
    const pEmpty = parse('');
    check('relay.connectTargetRejectsEmpty', pEmpty === null, label(pEmpty), 'threw');
    const pColonOnly = parse(':443');
    check('relay.connectTargetRejectsEmptyHost', pColonOnly === null, label(pColonOnly), 'threw');
  }

  // ════ B) 指纹面 ════
  {
    const m = '634418231468795';
    const a1 = deriveFingerprint({ country: 'CN', mallId: m });
    const a2 = deriveFingerprint({ country: 'CN', mallId: m });
    const b = deriveFingerprint({ country: 'CN', mallId: '999999999999999' });
    const us = deriveFingerprint({ country: 'US', mallId: m });
    check('fingerprint.deterministicPerShop', JSON.stringify(a1) === JSON.stringify(a2), a1.seed, 'same seed for same mall');
    check('fingerprint.distinctAcrossShops', a1.inject.canvasNoise !== b.inject.canvasNoise && a1.inject.audioNoise !== b.inject.audioNoise, `${a1.inject.canvasNoise} vs ${b.inject.canvasNoise}`, 'differ');
    check('fingerprint.geoConsistentWithCountry', us.inject.timezone !== a1.inject.timezone && us.inject.locale !== a1.inject.locale, `CN=${a1.inject.timezone}/${a1.inject.locale} US=${us.inject.timezone}/${us.inject.locale}`, 'differ');
    check('fingerprint.timezoneNotLocalLeak', a1.inject.timezone === 'Asia/Shanghai', a1.inject.timezone, 'Asia/Shanghai');

    // ── 国家码推导：不得静默回落（F3）──
    // 曾经的缺陷：国家未知就返回 DEFAULT_COUNTRY，于是「美国 IP + Asia/Shanghai + zh-CN」
    // 这种强关联矛盾指纹会毫无提示地产生。下面守的是「宁可不给，也不静默给错」。
    const threw = (fn) => { try { fn(); return null; } catch (e) { return e; } };
    // 同时报告「抛了什么」与「返回了什么」—— 否则失败时只能看到无意义的 xxx != xxx
    const outcome = (fn) => {
      try { return 'returned=' + JSON.stringify(fn()); }
      catch (e) { return 'threw=' + (e.code ?? String(e.message).slice(0, 40)); }
    };

    check('country.defaultIsValid', !!GEO_PROFILES[DEFAULT_COUNTRY], DEFAULT_COUNTRY, 'in GEO_PROFILES');
    // 无代理 = 直连 = 平台看到的就是本机 IP，所以按本机所在国是自洽的
    check('country.directUsesLocalDefault', countryFromProxy(null) === DEFAULT_COUNTRY, countryFromProxy(null), DEFAULT_COUNTRY);
    // 记录里标了合法国家：大小写不敏感地采用
    check('country.markedUsed', countryFromProxy({ id: 1, country: 'us', host: '1.2.3.4' }) === 'US', countryFromProxy({ id: 1, country: 'us', host: '1.2.3.4' }), 'US');
    // 域名形式的代理仍可按**最后一段后缀**启发（如 gate.us / node.de）
    check('country.tldResolvedForDomain', countryFromProxy({ id: 2, host: 'gate.us' }) === 'US', countryFromProxy({ id: 2, host: 'gate.us' }), 'US');
    // 核心：有代理、host 是 IP、又没标国家 → 必须抛，不得返回任何国家（尤其不能是 CN）
    const outIp = outcome(() => countryFromProxy({ id: 3, host: '203.0.113.9', port: 1080 }));
    check('country.unresolvedIpThrows', outIp === 'threw=COUNTRY_UNRESOLVED', outIp, 'threw=COUNTRY_UNRESOLVED');
    // 若它“碰巧”返回了 CN，这里会直接显示 returned="CN"，而不是含糊的失败
    const outIp2 = outcome(() => countryFromProxy({ id: 4, host: '203.0.113.10', port: 1080 }));
    check('country.noSilentCnFallback', outIp2.startsWith('threw='), outIp2, 'threw=...');
    // 记录里写了非法国家 → 也报错，不静默改成 CN
    const eBad = threw(() => countryFromProxy({ id: 5, country: 'zz', host: 'proxy.example.com' }));
    check('country.invalidMarkedThrows', eBad?.code === 'COUNTRY_UNRESOLVED', eBad?.code ?? 'NO_THROW', 'COUNTRY_UNRESOLVED');
    // 同一类静默错值：指纹本身也不接受未知国家
    const outFp = outcome(() => deriveFingerprint({ country: 'ZZ', mallId: m }));
    check('fingerprint.rejectsUnknownCountry', outFp.startsWith('threw='), outFp, 'threw=...');

    // 硬件池必须落在真实浏览器可能报出的集合里，且组合空间要够大。
    // 实测依据（.pi-tmp/probe-hw.mjs，真实 Chromium 142 / HTTPS 安全上下文）：
    //   real deviceMemory = 8；Device Memory 规范把该值取 2 的幂并夹在 [0.25, 8]
    //   —— 旧池子里的 16 越界，报出去就是自曝被改。
    const LEGAL_MEM = new Set([0.25, 0.5, 1, 2, 4, 8]);
    const samples = [];
    for (let i = 0; i < 400; i++) samples.push(deriveFingerprint({ country: 'CN', mallId: 'pool-' + i, level: 'full' }).inject);

    const badMem = samples.map((s) => s.deviceMemory).filter((v) => !LEGAL_MEM.has(v));
    check('fingerprint.deviceMemoryWithinSpec', badMem.length === 0, badMem.slice(0, 3).join(',') || 'none', 'none');

    const badScreen = samples.filter((s) => s.screen.availWidth > s.screen.width || s.screen.availHeight > s.screen.height);
    check('fingerprint.screenGeometrySelfConsistent', badScreen.length === 0, badScreen.length ? JSON.stringify(badScreen[0].screen) : 'none', 'none');

    const badGpu = samples.filter((s) => {
      const brand = s.gpu.renderer.match(/ANGLE \((\w+)/)?.[1];
      return brand && !s.gpu.vendor.includes(brand);
    });
    check('fingerprint.gpuVendorMatchesRenderer', badGpu.length === 0, badGpu.length ? JSON.stringify(badGpu[0].gpu) : 'none', 'none');

    const uniq = (arr) => new Set(arr).size;
    const cpus = uniq(samples.map((s) => s.hardwareConcurrency));
    const mems = uniq(samples.map((s) => s.deviceMemory));
    const scrs = uniq(samples.map((s) => s.screen.width + 'x' + s.screen.height));
    const gpus = uniq(samples.map((s) => s.gpu.renderer));
    const cvs = uniq(samples.map((s) => s.userAgent.match(/Chrome\/[\d.]+/)[0]));
    const space = cpus * mems * scrs * gpus * cvs;
    // 旧池子是 4×3×4×4×3 = 576：5 个店时全指纹碰撞概率约 1.7%
    check('fingerprint.comboSpaceAdequate', space >= 10000, String(space), '>= 10000');

    // UA 版本不得远离实际引擎（引擎只有一份，UA 却按店不同 —— 拉开差距就是矛盾）
    const versions = [...new Set(samples.map((s) => Number(s.userAgent.match(/Chrome\/(\d+)/)[1])))].sort((a, b) => a - b);
    const spread = versions[versions.length - 1] - versions[0];
    check('fingerprint.chromeVersionSpreadBounded', spread <= 6, String(spread), '<= 6');
    check('fingerprint.chromePoolNotStale', versions[0] >= 138, String(versions[0]), '>= 138（引擎升级后需同步前移）');
  }

  // ════ C) 约束面（临时库）════
  {
    const pdb = await load('server/proxy-db.mjs');
    try {
      for (let i = 0; i < 4; i++) {
        pdb.createProxy({ host: `203.0.113.${i + 1}`, password: 'p', port: 1080, protocol: 'socks5h', source: 'manual', username: 'u' });
      }
      const ids = pdb.listProxies({ size: 50 }).records.map((r) => r.id);
      let overflowCode = '';
      try { pdb.assignProxies(ids, 'MALL_A'); overflowCode = 'NO_ERROR'; } catch (e) { overflowCode = String(e.code ?? e.message); }
      check('subnet.capEnforced', overflowCode === 'SUBNET_OVERFLOW', overflowCode, 'SUBNET_OVERFLOW');
      check('subnet.capValueIs3', pdb.MAX_PER_SUBNET === 3, String(pdb.MAX_PER_SUBNET), '3');

      try { pdb.assignProxies([ids[0]], 'MALL_A'); } catch { /* 已绑定 */ }
      try { pdb.assignProxies([ids[1]], 'MALL_A'); } catch { /* 网段溢出预期 */ }
      const bound = pdb.listProxies({ mallId: 'MALL_A', size: 50 }).records;
      check('binding.oneProxyPerShop', bound.length === 1, String(bound.length), '1');
      check('binding.unassignedOnRebind', pdb.listProxies({ size: 50 }).records.filter((r) => r.assignedMallId === 'MALL_A').length === 1, String(pdb.listProxies({ size: 50 }).records.filter((r) => r.assignedMallId === 'MALL_A').length), '1');
    } finally {
      try { pdb.proxyDb.close(); } catch { /* ignore */ }
    }
  }

  // ════ D) 静态面：浏览器层接线与注入时序 ════
  {
    const browser = fs.readFileSync(BROWSER_FILE, 'utf8');
    const api = fs.readFileSync(API_FILE, 'utf8');
    check('browser.proxyServerArg', browser.includes('--proxy-server='), browser.includes('--proxy-server=') ? 'present' : 'missing', 'present');
    const webrtc = browser.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    check('browser.webrtcUdpDisabled', webrtc, webrtc ? 'present' : 'missing', 'present');
    const relayWired = browser.includes("from './proxy-relay.mjs'") && browser.includes('ensureRelay');
    check('browser.relayWired', relayWired, relayWired ? 'present' : 'missing', 'present');
    const fpAt = browser.indexOf('applyFingerprint(fp)');
    const navAt = browser.indexOf("send('Page.navigate'");
    check('browser.fingerprintBeforeNavigate', fpAt > -1 && navAt > -1 && fpAt < navAt, `${fpAt} < ${navAt}`, 'inject index < navigate index');
    check('api.proxyPassedToClient', api.includes('proxyUrlOf('), api.includes('proxyUrlOf(') ? 'present' : 'missing', 'present');
    // 业务错误必须映射成 4xx 才能把可操作文案透到 UI（否则用户只看到「内部错误」）
    check('api.countryUnresolvedMapped400', api.includes('COUNTRY_UNRESOLVED: 400'), api.includes('COUNTRY_UNRESOLVED') ? 'present' : 'missing', 'present');

    // 国家必须能在 UI 里改：后端报「推不出国家」却无处可补 = 死路
    const modal = fs.readFileSync(MODAL_FILE, 'utf8');
    const hasCountrySelect = modal.includes('v-model:value="form.country"');
    check('ui.countrySelectableInForm', hasCountrySelect, hasCountrySelect ? 'select-bound' : 'missing', 'select-bound');

    // ── 出口实测：入口存在，且标签不能再暗示「已生效」──
    const mall = fs.readFileSync(MALL_FILE, 'utf8');
    const hasExitAction = mall.includes('验证出口') && mall.includes('verifyProxyExit');
    check('ui.exitVerifyEntry', hasExitAction, hasExitAction ? 'present' : 'missing', 'present');
    // 回归：从前是绿标签「IP: host:port」，在浏览器其实直连时也会变绿 —— UI 替未验证的事实背书
    const tagHonest = mall.includes('已配置：') && !mall.includes('IP: {{ proxySummary.upstream');
    check('ui.configuredTagDoesNotClaimActive', tagHonest, tagHonest ? 'honest' : 'claims-active', 'honest');
    // 六类结论必须分开展示（「不一致」与「探测失败」不能混成一个红点）
    const verdictsShown = ['match', 'direct', 'ip-mismatch', 'country-mismatch', 'unverifiable', 'error']
      .filter((v) => mall.includes("'" + v + "'")).length;    check('ui.allExitVerdictsDistinct', verdictsShown === 6, String(verdictsShown), '6');

    const exitMod = fs.readFileSync(EXIT_FILE, 'utf8');
    // 探针必须用**独立标签页**读正文（顶层导航不受 CORS 约束）；且关闭它有善后
    check('exit.probeUsesSeparateTab', exitMod.includes('/json/new?') && exitMod.includes('method: \'PUT\''), exitMod.includes('/json/new?') ? 'present' : 'missing', 'present');
    check('exit.probeClosesItsTab', exitMod.includes('/json/close/'), exitMod.includes('/json/close/') ? 'present' : 'missing', 'present');
    // 回显地址必须可覆盖：否则门禁/离线就得联网，国内网络也可能不可达
    check('exit.probeUrlConfigurable', exitMod.includes('TEMU_IP_ECHO_URL'), exitMod.includes('TEMU_IP_ECHO_URL') ? 'present' : 'missing', 'present');
    const hasVerifyRoute = api.includes('/api/proxy/verify-exit');
    check('api.verifyExitRoute', hasVerifyRoute, hasVerifyRoute ? 'present' : 'missing', 'present');
    const sentOnSave = (modal.match(/country: form\.country/g) ?? []).length;
    check('ui.countrySentOnBothSavePaths', sentOnSave === 2, String(sentOnSave), '2');

    // ── 实例复用必须经一致性判定（F1）：端口活着 ≠ 这个实例是「我要的」那一个 ──
    const aliveAt = browser.indexOf('await cdpAlive(PORT)');
    const congruentAt = browser.indexOf('isInstanceCongruent(ledger, profileDir, proxyServer)');
    const reusedAt = browser.indexOf("return 'reused'");
    check('browser.reuseGuardedByCongruence',
      aliveAt > -1 && congruentAt > aliveAt && reusedAt > congruentAt,
      `${aliveAt}<${congruentAt}<${reusedAt}`, 'alive < congruent < reused');
    // 'reused' 只允许出现一次 —— 任何「不判定就复用」的新分支都会让这条立刻变红
    const reusedCount = (browser.match(/'reused'/g) ?? []).length;
    check('browser.reusedOnlyAfterCongruence', reusedCount === 1, String(reusedCount), '1');

    // 不一致时必须关闭重开，关不掉必须明确失败（不得带着错实例继续）
    const closeAt = browser.indexOf('closeBrowserViaCdp(PORT)');
    check('browser.mismatchClosesBeforeRelaunch', closeAt > congruentAt, `${congruentAt}<${closeAt}`, 'congruent < close');
    check('browser.mismatchFailureIsExplicit', browser.includes('拒绝复用'), browser.includes('拒绝复用') ? 'present' : 'missing', 'present');
    check('browser.launchWritesLedger', browser.includes('writeInstanceLedger(profileDir, { port: PORT'), browser.includes('writeInstanceLedger(profileDir,') ? 'present' : 'missing', 'present');

    // 登录是最先接触平台的环节，同样不能盲复用（否则可能在本机 IP 的窗口里登录）
    const login = fs.readFileSync(LOGIN_FILE, 'utf8');
    check('login.reuseGuardedByCongruence', login.includes('isInstanceCongruent(ledger, PROFILE, PROXY_SERVER)'), login.includes('isInstanceCongruent(') ? 'present' : 'missing', 'present');
    check('login.launchWritesLedger', login.includes('writeInstanceLedger(PROFILE, { port: PORT'), login.includes('writeInstanceLedger(PROFILE,') ? 'present' : 'missing', 'present');
    check('login.noBlindReuse', !login.includes('已有实例在运行，复用'), login.includes('已有实例在运行，复用') ? 'blind-reuse' : 'guarded', 'guarded');

    // 关闭实例必须走 CDP（跨平台且不需要 pid —— 实例可能是别的进程起的）
    const instance = fs.readFileSync(INSTANCE_FILE, 'utf8');
    check('instance.closeUsesCdpBrowserClose', instance.includes("method: 'Browser.close'"), instance.includes('Browser.close') ? 'present' : 'missing', 'present');
  }

  // ════ E) 实例台账面（纯函数，临时目录；不碰真实 profile 根）════
  {
    const bi = await load('server/browser-instance.mjs');
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-ipiso-inst-'));
    const pA = path.join(tmpParent, 'mallA');
    const pB = path.join(tmpParent, 'mallB');
    const FAKE_PORT = 19224; // 只用来算台账文件名，不占端口
    const P1 = 'http://127.0.0.1:1';
    const P2 = 'http://127.0.0.1:2';
    try {
      bi.writeInstanceLedger(pA, { port: FAKE_PORT, proxyServer: P1, startedBy: 'verify' });
      const led = bi.readInstanceLedger(pA, FAKE_PORT);
      check('instance.ledgerRoundTrip',
        led?.profileDir === path.resolve(pA) && led?.proxyServer === P1,
        led ? 'read-back' : 'null', 'read-back');

      check('instance.congruentWhenSame', bi.isInstanceCongruent(led, pA, P1) === true, String(bi.isInstanceCongruent(led, pA, P1)), 'true');
      // F1 的核心场景：实例是「无代理」启动的，本次却要求走代理 → 必须判为不一致
      bi.writeInstanceLedger(pA, { port: FAKE_PORT, proxyServer: null, startedBy: 'verify' });
      const direct = bi.readInstanceLedger(pA, FAKE_PORT);
      check('instance.mismatchWhenProxyAdded', bi.isInstanceCongruent(direct, pA, P1) === false, String(bi.isInstanceCongruent(direct, pA, P1)), 'false');
      check('instance.directToDirectCongruent', bi.isInstanceCongruent(direct, pA, null) === true, String(bi.isInstanceCongruent(direct, pA, null)), 'true');
      // 换了代理（含后端重启导致中转换端口）也必须判为不一致，否则旧窗口指向死端口
      check('instance.mismatchOnDifferentProxy', bi.isInstanceCongruent(led, pA, P2) === false, String(bi.isInstanceCongruent(led, pA, P2)), 'false');
      check('instance.mismatchOnDifferentProfile', bi.isInstanceCongruent(led, pB, P1) === false, String(bi.isInstanceCongruent(led, pB, P1)), 'false');
      // 读不到台账 = 不知道它是谁 = 不一致（偏严不偏松）
      check('instance.missingLedgerNotCongruent', bi.isInstanceCongruent(null, pA, null) === false, String(bi.isInstanceCongruent(null, pA, null)), 'false');

      // 首次运行：profile 根目录还不存在（Chromium 才会创建它），台账必须能自建目录；
      // 否则 spawn 之后的写台账会 ENOENT，把整个启动路径带崩。
      const deep = path.join(tmpParent, 'not', 'yet', 'mallDeep');
      let deepOk = false;
      try {
        bi.writeInstanceLedger(deep, { port: FAKE_PORT, proxyServer: null, startedBy: 'verify' });
        deepOk = bi.readInstanceLedger(deep, FAKE_PORT) !== null;
      } catch { deepOk = false; }
      check('instance.writesIntoMissingParent', deepOk, deepOk ? 'written' : 'ENOENT', 'written');

      bi.clearInstanceLedger(pA, FAKE_PORT);
      check('instance.clearedLedgerGone', bi.readInstanceLedger(pA, FAKE_PORT) === null, bi.readInstanceLedger(pA, FAKE_PORT) === null ? 'gone' : 'still-there', 'gone');
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true });
    }
  }

  // ════ F) 出口实测面（纯函数）════
  // 探针本体要真实浏览器（见 .pi-tmp/exit-probe-test*.mjs）；能离线守的是
  // 「回显解析」与「实测 vs 配置」的判定语义 —— 这里出错就会变成新的假绿。
  {
    const { parseIpEcho, compareExitIp } = await load('server/proxy-exit.mjs');
    const outcome = (fn) => {
      try { return 'returned=' + JSON.stringify(fn()); }
      catch (e) { return 'threw=' + String(e.message).slice(0, 40); }
    };

    check('exit.parseReadsIpAndCountry', parseIpEcho('{"ip":"1.2.3.4","country":"us"}').country === 'US', 'US', 'US');
    const pNonJson = outcome(() => parseIpEcho('not json'));
    check('exit.parseRejectsNonJson', pNonJson.startsWith('threw='), pNonJson, 'threw=...');
    const pNoIp = outcome(() => parseIpEcho('{"country":"US"}'));
    check('exit.parseRejectsMissingIp', pNoIp.startsWith('threw='), pNoIp, 'threw=...');
    const pBadIp = outcome(() => parseIpEcho('{"ip":"not-an-ip"}'));
    check('exit.parseRejectsNonIpValue', pBadIp.startsWith('threw='), pBadIp, 'threw=...');

    const cfg = { enabled: true, host: '203.0.113.7', country: 'US' };
    const ex = (o) => ({ ip: '203.0.113.7', country: 'US', ...o });
    check('exit.compareMatch', compareExitIp({ configured: cfg, exit: ex() }).verdict === 'match', compareExitIp({ configured: cfg, exit: ex() }).verdict, 'match');
    check('exit.compareIpMismatch', compareExitIp({ configured: cfg, exit: ex({ ip: '198.51.100.9' }) }).verdict === 'ip-mismatch', compareExitIp({ configured: cfg, exit: ex({ ip: '198.51.100.9' }) }).verdict, 'ip-mismatch');
    check('exit.compareCountryMismatch', compareExitIp({ configured: { enabled: true, host: 'gate.example.com', country: 'US' }, exit: ex({ country: 'DE' }) }).verdict === 'country-mismatch', compareExitIp({ configured: { enabled: true, host: 'gate.example.com', country: 'US' }, exit: ex({ country: 'DE' }) }).verdict, 'country-mismatch');
    check('exit.compareDirectWhenNoProxy', compareExitIp({ configured: null, exit: ex() }).verdict === 'direct', compareExitIp({ configured: null, exit: ex() }).verdict, 'direct');
    check('exit.compareDirectIsNotFailure', compareExitIp({ configured: null, exit: ex() }).ok === true, String(compareExitIp({ configured: null, exit: ex() }).ok), 'true');
    check('exit.compareDomainWithCountryMatches', compareExitIp({ configured: { enabled: true, host: 'gate.us', country: 'US' }, exit: ex() }).verdict === 'match', compareExitIp({ configured: { enabled: true, host: 'gate.us', country: 'US' }, exit: ex() }).verdict, 'match');
    check('exit.compareDomainWithoutCountryUnverifiable', compareExitIp({ configured: { enabled: true, host: 'gate.example.com', country: null }, exit: ex() }).verdict === 'unverifiable', compareExitIp({ configured: { enabled: true, host: 'gate.example.com', country: null }, exit: ex() }).verdict, 'unverifiable');
    // 探针失败/没拿到 IP **绝不**判通过 —— 那就是新的静默假绿
    const eErr = compareExitIp({ configured: cfg, exit: null, error: 'boom' });
    check('exit.probeFailureNeverPasses', eErr.verdict === 'error' && eErr.ok === false, eErr.verdict + '/' + String(eErr.ok), 'error/false');
    const eNoIp = compareExitIp({ configured: cfg, exit: {} });
    check('exit.missingIpNeverPasses', eNoIp.ok === false, String(eNoIp.ok), 'false');
  }

  // ════ E) 语义修复面：三处「不报错但错」的回归闸门 ════
  // C 段已 close 过临时库句柄，这里用独立模块实例重开同一个库文件。
  {
    const fresh = (rel, tag) => import(pathToFileURL(path.join(ROOT, rel)).href + '?v=' + tag);
    const pdb = await fresh('server/proxy-db.mjs', 'semantics');
    const mk = (host, expireAt) => pdb.createProxy({
      source: 'manual', protocol: 'socks5', host, port: 1080, expireAt, note: 'verify',
    });

    // ① 纯日期按「当地当天结束」解析 — 不能落入 UTC 零点。
    //    ES 规范把「只有日期」的表单当 UTC 零点，于是供应商给的「到期时间 2026-11-07」
    //    录进来就已是过期（两条真实代理上都复现过）。改回 Date.parse 本项必红。
    const wantEnd = new Date(2099, 5, 15, 23, 59, 59, 999).toISOString();
    const dayOnly = mk('198.51.100.21', '2099-06-15');
    check('expire.dateOnlyIsEndOfLocalDay', dayOnly.expireAt === wantEnd, dayOnly.expireAt, wantEnd);
    const withZ = mk('198.51.100.22', '2099-06-15T00:00:00Z');
    check('expire.explicitOffsetRespected', withZ.expireAt === '2099-06-15T00:00:00.000Z', withZ.expireAt, '2099-06-15T00:00:00.000Z');
    const pastDay = mk('198.51.100.24', '2020-01-01');
    check('expire.pastDateStillExpired', pastDay.expired === true, String(pastDay.expired), 'true');

    // ② 已分配但失效 → unavailable，不得退化成静默直连。
    //    区分「从未分配（直连正确）」与「分配过但失效（必须报错）」——
    //    后者退成 null 就是静默泄漏：界面显示已配置，请求却从本机 IP 出去。
    const expired = mk('198.51.100.23', '2020-01-01');
    pdb.assignProxies([expired.id], 'MALL_EXPIRED');
    check('assignment.expiredIsUnavailable', pdb.proxyAssignment('MALL_EXPIRED').state === 'unavailable', pdb.proxyAssignment('MALL_EXPIRED').state, 'unavailable');
    check('assignment.expiredReasonIsActionable', /过期/.test(String(pdb.proxyAssignment('MALL_EXPIRED').reason)), String(pdb.proxyAssignment('MALL_EXPIRED').reason).slice(0, 24), '含「过期」');
    check('assignment.neverAssignedIsNone', pdb.proxyAssignment('MALL_NEVER').state === 'none', pdb.proxyAssignment('MALL_NEVER').state, 'none');

    const usable = mk('192.0.2.10', '2099-06-15');
    pdb.assignProxies([usable.id], 'MALL_OK');
    check('assignment.usableIsOk', pdb.proxyAssignment('MALL_OK').state === 'ok', pdb.proxyAssignment('MALL_OK').state, 'ok');
    // 旧读口语义必须不变：其他读口仍依赖它「只返回可用行」
    check('assignment.proxyForMallKeepsNullSemantics', pdb.proxyForMall('MALL_EXPIRED') === null, String(pdb.proxyForMall('MALL_EXPIRED')), 'null');

    // ②c) 体检未通过 → 也视为不可用。
    //    缺这一步时，「配了但连不上」的代理会一路通过判定（enabled/未过期都是“正常”），
    //    直到真实请求处才炸成裸 `fetch failed` / `ERR_TUNNEL_CONNECTION_FAILED`，错误完全指不到代理。
    //    从未体检（null）必须仍可用，否则新买的代理永远启用不了。
    const sick = mk('198.51.100.31', '2099-06-15');
    pdb.assignProxies([sick.id], 'MALL_SICK');
    check('assignment.neverCheckedIsOk', pdb.proxyAssignment('MALL_SICK').state === 'ok', pdb.proxyAssignment('MALL_SICK').state, 'ok');
    pdb.recordProxyHealth(sick.id, { ok: false, error: 'UND_ERR_SOCKS5_AUTH_FAILED' });
    const sickA = pdb.proxyAssignment('MALL_SICK');
    check('assignment.healthFailedIsUnavailable', sickA.state === 'unavailable', sickA.state, 'unavailable');
    check('assignment.healthFailedNamesCause', /UND_ERR_SOCKS5_AUTH_FAILED/.test(String(sickA.reason)), String(sickA.reason).slice(0, 40), '含错误原文');
    check('assignment.healthFailedReasonStillActionable', /解绑/.test(String(sickA.reason)) && /体检/.test(String(sickA.reason)), String(sickA.reason).slice(-30), '含「体检」「解绑」');
    check('assignment.healthFailedExcludedFromProxyForMall', pdb.proxyForMall('MALL_SICK') === null, String(pdb.proxyForMall('MALL_SICK')), 'null');
    // 重新体检通过就自愈 —— 不需要换记录、不需要重新绑定
    pdb.recordProxyHealth(sick.id, { ok: true, ip: '203.0.113.9', latencyMs: 12 });
    check('assignment.healthRecoveredIsOk', pdb.proxyAssignment('MALL_SICK').state === 'ok', pdb.proxyAssignment('MALL_SICK').state, 'ok');

    // ③ 续期/登录也必须走代理 — 静态接线 + 传输层行为
    const tc = await fresh('server/temu-client.mjs', 'semantics');
    check('proxy.dispatcherNullWhenNoProxy', tc.proxyDispatcher(null) === null, String(tc.proxyDispatcher(null)), 'null');
    const disp = tc.proxyDispatcher('socks5h://u:p@1.2.3.4:1080');
    check('proxy.dispatcherBuiltForSocks5h', !!disp && disp.constructor.name === 'ProxyAgent', disp?.constructor?.name ?? 'null', 'ProxyAgent');
    const socks4 = (() => { try { tc.proxyDispatcher('socks4://1.2.3.4:1080'); return 'no-throw'; } catch { return 'threw'; } })();
    check('proxy.dispatcherRejectsSocks4', socks4 === 'threw', socks4, 'threw');

    const loginSrc = fs.readFileSync(path.join(ROOT, 'server', 'login.mjs'), 'utf8');
    const sessionSrc = fs.readFileSync(path.join(ROOT, 'server', 'session-manager.mjs'), 'utf8');
    const autoSrc = fs.readFileSync(LOGIN_FILE, 'utf8');
    const browserSrc = fs.readFileSync(BROWSER_FILE, 'utf8');
    const apiSrc = fs.readFileSync(API_FILE, 'utf8');
    const wired = (src, needle) => src.includes(needle);
    check('login.postAcceptsProxy', /async function post\(url, body, \{[^}]*proxy/.test(loginSrc), /async function post\(url, body, \{[^}]*proxy/.test(loginSrc) ? 'present' : 'missing', 'present');
    check('login.postPassesDispatcher', wired(loginSrc, '...(dispatcher ? { dispatcher } : {})'), wired(loginSrc, '...(dispatcher ? { dispatcher } : {})') ? 'present' : 'missing', 'present');
    check('login.chinaUserInfoAcceptsProxy', wired(loginSrc, 'chinaUserInfo(chinaCookie, { proxy = null } = {})'), wired(loginSrc, 'chinaUserInfo(chinaCookie, { proxy = null } = {})') ? 'present' : 'missing', 'present');
    check('login.exchangeToGlobalAcceptsProxy', wired(loginSrc, 'exchangeToGlobal(code, targetUniqueId, { proxy = null } = {})'), wired(loginSrc, 'exchangeToGlobal(code, targetUniqueId, { proxy = null } = {})') ? 'present' : 'missing', 'present');
    check('session.refreshThreadsProxy', wired(sessionSrc, 'refreshByChinaCookie(session.chinaCookie, proxy)'), wired(sessionSrc, 'refreshByChinaCookie(session.chinaCookie, proxy)') ? 'present' : 'missing', 'present');
    check('autoLogin.threadsProxyServer', wired(autoSrc, '{ proxy: PROXY_SERVER }'), wired(autoSrc, '{ proxy: PROXY_SERVER }') ? 'present' : 'missing', 'present');
    // 三个入口共用的拦截核心（变量名各自不同，只断言共同子串）
    const guard = "'unavailable') throw new Error('[proxy] '";
    check('browser.rejectsUnavailableInsteadOfDirect', wired(browserSrc, guard), wired(browserSrc, guard) ? 'present' : 'missing', 'present');
    check('api.rejectsUnavailableInsteadOfDirect', wired(apiSrc, guard), wired(apiSrc, guard) ? 'present' : 'missing', 'present');
    check('session.rejectsUnavailableInsteadOfDirect', wired(sessionSrc, guard), wired(sessionSrc, guard) ? 'present' : 'missing', 'present');

    // `--id` 模式必须读真实池子。
    // 守它：`process.env.X = undefined` 会被强制转成字符串 "undefined"，
    // 代理池路径就变成 ./undefined（空库），--id 永远取不到行，
    // 还在仓库根目录留下一个 stray 文件。
    const cliSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'check-proxy-quality.mjs'), 'utf8');
    const envUndefined = /TEMU_PROXY_DB_PATH\s*=\s*process\.env\.TEMU_PROXY_DB_PATH\s*\|\|\s*undefined/.test(cliSrc);
    check('cli.proxyDbPathNotAssignedUndefined', !envUndefined, envUndefined ? 'present' : 'absent', 'absent');

    // 措辞守卫：ipType 只是对 org 跑关键词正则，同一个 ASN 下住宅线与机房段都叫
    // 「China Telecom」—— 写成「住宅」就是伪阳性。实测反例：两条 China Telecom 的 IP
    // 百度「应用场景」都是 IDC。把旧措辞或绿勾改回来，本段两项必红。
    check('quality.ispLabelDoesNotClaimResidential',
      !cliSrc.includes('疑似运营商/住宅宽带'),
      cliSrc.includes('疑似运营商/住宅宽带') ? 'present' : 'absent', 'absent');
    check('quality.ispVerdictIsNotGreenOk',
      cliSrc.includes("record('IP 类型', 'info'") && !cliSrc.includes("record('IP 类型', 'ok'"),
      cliSrc.includes("record('IP 类型', 'ok'") ? 'green-ok' : 'info', 'info');
    const modalSrc = fs.readFileSync(MODAL_FILE, 'utf8');
    // 只看 ipTypeLabel 那行的 isp 取值（注释里提到旧措辞不算）
    const labelLine = modalSrc.split('\n').find((l) => l.includes('const ipTypeLabel')) ?? '';
    const ispLabel = /isp:\s*'([^']*)'/.exec(labelLine)?.[1] ?? null;
    check('ui.ipTypeLabelDoesNotClaimResidential',
      ispLabel != null && !/疑似住宅|住宅宽带/.test(ispLabel), String(ispLabel), '不含「疑似住宅 / 住宅宽带」');
  }

  // ════ 产物 + 末行 ════
  checks.sort((a, b) => a.name.localeCompare(b.name));
  const failed = checks.filter((c) => !c.ok);
  const passed = checks.length - failed.length;
  const artifact = {
    checks: checks.map((c) => ({ actual: c.actual, expected: c.expected, name: c.name, ok: c.ok })),
    failed,
    passed,
    total: checks.length,
  };
  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(artifact, null, 2) + '\n', 'utf8');

  for (const c of checks) {
    console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `  ${JSON.stringify(c.actual)} != ${JSON.stringify(c.expected)}`}`);
  }
  console.log(`evidence=${EVIDENCE_FILE}`);
  console.log(`IP 隔离：${passed}/${checks.length} 一致`);
  try { fs.unlinkSync(TMP_DB); } catch { /* ignore */ }
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`✗ IP 隔离套件中止：${e.message}`);
  process.exitCode = 1;
});
