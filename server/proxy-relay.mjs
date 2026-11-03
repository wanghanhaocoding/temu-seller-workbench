/**
 * 本地 HTTP 代理中转（Chromium → 本机 → 上游 SOCKS5）
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么必须有这一层
 *   Chromium 的 `--proxy-server` **不支持带用户名密码的 SOCKS5 认证**
 *   （`socks5://host:port` 只能免认证）。而代理服务商几乎都要求认证。
 *   竞品的做法就是本地起一个中转：proxy-chain 起 HTTP 代理，再由它转发到
 *   `socks5h://user:pass@ip:port`，最后把本地端口塞给 Chromium。
 *   证据：docs/research/app-extract2/deob/puppeteer_taojin.pretty.js#L131-L151
 *
 *   本文件是那层中转的**零依赖实现**（不引 proxy-chain）：Node 自带 net/http，
 *   SOCKS5 协议本身很短（RFC 1928 + RFC 1929 认证），自己写 120 行比多一个
 *   依赖更可控 —— 且能精确控制「不允许绕过」。
 *
 * 支持范围（够 Chromium 用）
 *   · CONNECT 隧道   —— 所有 https:// 请求都走这条
 *   · 普通 HTTP 转发 —— http:// 绝对 URI 形式的请求
 *
 * 普通 HTTP 转发为什么交给 `http.request` + 自定义 Agent，而不是原始字节直搬
 *   初版把上游原始报文 `sock.pipe(res)` 灌进 `http.ServerResponse`，并 `req.pipe(sock)`
 *   转发请求体。两个缺陷实测都能复现（scripts/verify-proxy-isolation.mjs 守这两条）：
 *     ① GET 无 body 时 `req.pipe(sock)` 立刻 `sock.end()`，隧道在上游响应回来前就 EOF，
 *        客户端拿到一个**假的空 200**（比报错更危险：静默丢响应）。
 *     ② 原始报文灌进 ServerResponse 会被**再包一层帧**，客户端收到的是嵌套 HTTP 报文。
 *   交给 Node 的 HTTP 客户端解析/分帧后，这两个问题都不存在，也不需要自己重组响应头。
 *   · SOCKS5 上游    —— 免认证 / 用户名密码认证（RFC 1929）
 *   · 目标域名远端解析（发 ATYP=0x03 DOMAIN），防 DNS 泄漏
 *
 * 为什么远端解析 DNS 很重要
 *   如果本地先解析域名再连 IP，DNS 查询会暴露给本地网络/运营商，
 *   且平台可能通过 DNS 时间差识别真实位置。竞品用 `socks5h` 正是为此。
 *   这里一律发 DOMAIN 类型，由代理服务器解析。
 * ══════════════════════════════════════════════════════════════════════════
 */

import net from 'node:net';
import http from 'node:http';

const SOCKS_VERSION = 0x05;
const AUTH_NONE = 0x00;
const AUTH_USERPASS = 0x02;
const AUTH_NO_ACCEPTABLE = 0xff;
const CMD_CONNECT = 0x01;
const ATYP_IPV4 = 0x01;
const ATYP_DOMAIN = 0x03;
const ATYP_IPV6 = 0x04;

/** 解析上游代理 URL（socks5:// 或 socks5h://，两者在本实现下行为一致：都远端解析） */
export function parseUpstream(url) {
  const u = new URL(url);
  const scheme = u.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'socks5' && scheme !== 'socks5h') {
    throw new Error('[relay] 上游只支持 socks5 / socks5h，收到：' + scheme);
  }
  return {
    host: u.hostname,
    port: Number(u.port || 1080),
    username: u.username ? decodeURIComponent(u.username) : null,
    password: u.password ? decodeURIComponent(u.password) : null,
  };
}

/**
 * 建一条到目标 host:port 的 SOCKS5 隧道（含认证握手）。
 *
 * @param {object} upstream   parseUpstream() 的结果
 * @param {string} dstHost    目标主机（可为域名 —— 会以 DOMAIN 类型发送，由代理端解析）
 * @param {number} dstPort
 * @returns {Promise<net.Socket>} 已建立好的隧道 socket
 */
export function connectViaSocks5(upstream, dstHost, dstPort) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: upstream.host, port: upstream.port });
    let phase = 'greeting';
    let buf = Buffer.alloc(0);
    let settled = false;

    const fail = (msg) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error('[relay] ' + msg));
    };

    sock.setTimeout(20000, () => fail('SOCKS5 握手超时'));
    sock.on('error', (e) => fail('SOCKS5 连接失败：' + e.message));
    sock.on('close', () => { if (!settled) fail('SOCKS5 连接被关闭'); });

    sock.on('connect', () => {
      // 1) 打招呼：声明支持「免认证」和「用户名密码」两种
      const methods = upstream.username ? [AUTH_NONE, AUTH_USERPASS] : [AUTH_NONE];
      sock.write(Buffer.from([SOCKS_VERSION, methods.length, ...methods]));
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);

      if (phase === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== SOCKS_VERSION) return fail('SOCKS5 版本不符');
        const method = buf[1];
        buf = buf.subarray(2);
        if (method === AUTH_NO_ACCEPTABLE) return fail('上游不接受任何认证方式');
        if (method === AUTH_USERPASS) {
          if (!upstream.username) return fail('上游要求认证，但未配置用户名密码');
          phase = 'auth';
          const u = Buffer.from(upstream.username, 'utf8');
          const p = Buffer.from(upstream.password ?? '', 'utf8');
          if (u.length > 255 || p.length > 255) return fail('用户名或密码超过 255 字节');
          sock.write(Buffer.concat([
            Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p,
          ]));
          return;
        }
        if (method === AUTH_NONE) { phase = 'connect'; return sendConnect(); }
        return fail('上游返回了不支持的认证方式：' + method);
      }

      if (phase === 'auth') {
        if (buf.length < 2) return;
        const ok = buf[1] === 0x00;
        buf = buf.subarray(2);
        if (!ok) return fail('SOCKS5 认证失败（用户名或密码错误）');
        phase = 'connect';
        return sendConnect();
      }

      if (phase === 'reply') {
        if (buf.length < 4) return;
        if (buf[0] !== SOCKS_VERSION) return fail('SOCKS5 应答版本不符');
        const rep = buf[1];
        const atyp = buf[3];
        // 计算剩余长度：地址 + 2 字节端口
        let addrLen;
        if (atyp === ATYP_IPV4) addrLen = 4;
        else if (atyp === ATYP_IPV6) addrLen = 16;
        else if (atyp === ATYP_DOMAIN) {
          if (buf.length < 5) return;
          addrLen = buf[4];
          if (buf.length < 5 + addrLen + 2) return;
        } else return fail('SOCKS5 应答地址类型未知：' + atyp);

        const need = (atyp === ATYP_DOMAIN ? 5 : 4) + addrLen + 2;
        if (buf.length < need) return;

        const rest = buf.subarray(need);
        if (rep !== 0x00) {
          const REASONS = {
            0x01: '服务器一般故障', 0x02: '连接不被允许', 0x03: '网络不可达',
            0x04: '主机不可达', 0x05: '连接被拒绝', 0x06: 'TTL 过期',
            0x07: '不支持的命令', 0x08: '不支持的地址类型',
          };
          return fail('SOCKS5 建立隧道失败：' + (REASONS[rep] ?? 'rep=' + rep));
        }

        // 成功：把隧道里可能已到达的剩余字节推回流
        settled = true;
        sock.setTimeout(0);
        sock.removeAllListeners('data');
        sock.removeAllListeners('close');
        sock.on('error', () => {});
        if (rest.length) sock.unshift(rest);
        resolve(sock);
      }
    });

    function sendConnect() {
      phase = 'reply';
      // 目标地址编码：IP 字面量走 IPV4/IPV6，其余一律 DOMAIN（由代理端解析 DNS）
      let addrBuf;
      if (net.isIPv4(dstHost)) {
        addrBuf = Buffer.concat([Buffer.from([ATYP_IPV4]), Buffer.from(dstHost.split('.').map(Number))]);
      } else if (net.isIPv6(dstHost)) {
        // 简化处理：IPv6 目标极少出现在卖家后台场景，转成 DOMAIN 交给代理端解析也可行，
        // 但为正确性这里仍走 IPV6 类型
        const parts = expandIPv6(dstHost);
        addrBuf = Buffer.concat([Buffer.from([ATYP_IPV6]), parts]);
      } else {
        const d = Buffer.from(dstHost, 'utf8');
        if (d.length > 255) return fail('目标域名过长');
        addrBuf = Buffer.concat([Buffer.from([ATYP_DOMAIN, d.length]), d]);
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(dstPort);
      sock.write(Buffer.concat([Buffer.from([SOCKS_VERSION, CMD_CONNECT, 0x00]), addrBuf, portBuf]));
    }
  });
}

/** IPv6 字符串 → 16 字节（含 :: 展开与内嵌 IPv4） */
function expandIPv6(addr) {
  let s = addr.replace(/^\[|\]$/g, '');
  // 内嵌 IPv4 尾段：a:b:c:d:e:f:1.2.3.4
  let tailV4 = null;
  if (s.includes('.')) {
    const i = s.lastIndexOf(':');
    tailV4 = s.slice(i + 1).split('.').map(Number);
    s = s.slice(0, i) + ':0:0';
  }
  const [head, tail] = s.split('::');
  const h = head ? head.split(':').filter(Boolean) : [];
  const t = tail ? tail.split(':').filter(Boolean) : [];
  const fill = 8 - h.length - t.length;
  const groups = [...h, ...Array(Math.max(0, fill)).fill('0'), ...t].map((x) => parseInt(x || '0', 16));
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) buf.writeUInt16BE(groups[i] ?? 0, i * 2);
  if (tailV4) {
    buf[12] = tailV4[0]; buf[13] = tailV4[1]; buf[14] = tailV4[2]; buf[15] = tailV4[3];
  }
  return buf;
}

/**
 * 解析 CONNECT 的目标地址。
 *
 * 为什么单独一个函数并导出：原先是 `req.url.split(':')` —— 碰到 IPv6 字面量
 * （`[2001:db8::1]:443`）会被切成 `h='['`，得到一个永远连不上的目标。
 * 而且这种失败只在「目标恰好是 IPv6 字面量」时才出现，很难碰到也就很难被测到，
 * 所以把解析拆出来单独守。
 *
 * 规则：IPv6 字面量按 RFC 3986 必须带方括号，先处理这一种；
 * 其余按**最后一个**冒号切 host/port（域名与 IPv4 都不会含裸冒号）。
 *
 * @param {string} raw 如 `example.com:443` / `[2001:db8::1]:8443` / `example.com`
 * @returns {{host:string, port:number}}
 */
export function parseConnectTarget(raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error('CONNECT 目标为空');

  const bad = (p) => {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('CONNECT 端口非法：' + p);
    return n;
  };

  const brackets = /^\[([^\]]+)\](?::(.+))?$/.exec(s);
  if (brackets) {
    if (!brackets[1]) throw new Error('CONNECT IPv6 字面量为空');
    return { host: brackets[1], port: brackets[2] == null ? 443 : bad(brackets[2]) };
  }

  const i = s.lastIndexOf(':');
  if (i === -1) return { host: s, port: 443 };          // 只有主机名，默认 443
  const host = s.slice(0, i);
  if (!host) throw new Error('CONNECT 主机名为空：' + s);
  return { host, port: bad(s.slice(i + 1)) };
}

/**
 * 启动本地中转，返回 `{ port, url, close }`。
 *
 * 监听 127.0.0.1 的随机空闲端口（让系统分配，避免固定端口冲突）。
 *
 * @param {string} upstreamUrl  如 `socks5h://user:pass@1.2.3.4:1080`
 * @returns {Promise<{port:number, url:string, upstream:string, close:()=>Promise<void>}>}
 */
export function startRelay(upstreamUrl) {
  const upstream = parseUpstream(upstreamUrl);
  /** 每个来源连接的服务端 socket → 已建立的隧道（用于互相关闭） */
  const tunnels = new Set();

  const server = http.createServer((req, res) => {
    // 普通 HTTP 转发：请求行是绝对 URI（http://host/path）
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80));

    // 每个请求一个 Agent：连接由 connectViaSocks5 建，之后完全交给 http 客户端分帧。
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = (_opts, cb) => {
      connectViaSocks5(upstream, target.hostname, port).then((sock) => {
        tunnels.add(sock);
        sock.on('close', () => tunnels.delete(sock));
        cb(null, sock);
      }, (e) => cb(e));
    };

    // 去掉 proxy-* 跳接头后再转发（绝对 URI 由 path 参数重建）
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];

    const upstreamReq = http.request({
      host: target.hostname,
      port,
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      agent,
    });

    upstreamReq.on('response', (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstreamReq.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('upstream: ' + e.message);
    });
    req.on('error', () => upstreamReq.destroy());
    req.pipe(upstreamReq);
  });

  // CONNECT 隧道：https:// 全走这里
  server.on('connect', (req, clientSock, head) => {
    let target;
    try {
      target = parseConnectTarget(req.url);
    } catch (e) {
      // 明确了 400（而不是默默断掉）：否则客户端只能看到一个“什么都没发生”
      try { clientSock.write('HTTP/1.1 400 Bad Request\r\n\r\n' + e.message); } catch { /* 已断 */ }
      clientSock.destroy();
      return;
    }
    connectViaSocks5(upstream, target.host, target.port).then((sock) => {
      tunnels.add(sock);
      sock.on('close', () => tunnels.delete(sock));
      clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) sock.write(head);
      clientSock.pipe(sock);
      sock.pipe(clientSock);
      const kill = () => { sock.destroy(); clientSock.destroy(); };
      sock.on('error', kill);
      clientSock.on('error', kill);
    }).catch((e) => {
      try {
        clientSock.write('HTTP/1.1 502 Bad Gateway\r\n\r\n' + e.message);
      } catch { /* ignore */ }
      clientSock.destroy();
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    // port 0 = 让系统分配空闲端口
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        upstream: `${upstream.host}:${upstream.port}`,
        close: () => new Promise((r) => {
          for (const s of tunnels) { try { s.destroy(); } catch { /* ignore */ } }
          tunnels.clear();
          // keep-alive 连接会让 server.close() 一直等；先强制断开所有现存连接，
          // 否则调用方（换店铺 / 进程退出）会卡在这里。给一个兜底超时更稳。
          try { server.closeAllConnections?.(); } catch { /* 老版本 Node 无此 API */ }
          let done = false;
          const finish = () => { if (!done) { done = true; r(); } };
          server.close(finish);
          setTimeout(finish, 3000).unref?.();
        }),
      });
    });
  });
}
