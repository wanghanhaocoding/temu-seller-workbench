/**
 * 日日新生图页面这条链路的验证 —— 起真的 api-server，只把「到上游那一跳」指向本地假上游
 *
 * 和前一份（verify-sensenova-image.mjs）的分工：
 *   那一份测库与命令行；这一份测 **HTTP 边界** —— 路由、鉴权、原始二进制上传、
 *   二进制预览、错误状态码透传、路径穿越防护。
 *
 * 重点守的两条跨层契约（单测覆盖不到，坏了只有用的人会发现）：
 *   1. 上游 401 必须变成 400，不能是 401 —— 前端 src/api/http.js 见到 401 会当成
 *      「本机后端没授权」去清令牌重新握手，那是另一件事。
 *   2. 全局 MAX_BODY_BYTES=1MB 不能把参考图上传卡死 —— 所以上传走原始二进制，
 *      这里用一张 >1MB 的图实际打一遍。
 *
 * 不联网、不花配额、不碰真实图库与数据库（TEMU_DB_PATH 指向临时目录）。
 *
 *   node scripts/verify-sensenova-api.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${extra ? ` — ${extra}` : ''}`);
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-api-'));
const OUT = path.join(TMP, 'out');
const REFS = path.join(TMP, 'refs');

// ── 假上游（形状照官方文档）────────────────────────────
let upstreamMode = 'ok';
const upstreamSeen = [];
const upstream = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/img/')) {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
    return;
  }
  let raw = '';
  for await (const c of req) raw += c;
  let body = null;
  try { body = JSON.parse(raw); } catch { /* 留给断言暴露 */ }
  upstreamSeen.push({ url: req.url, auth: req.headers.authorization, body });

  if (upstreamMode === 'unauthorized') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 16, message: 'Forbidden' } }));
    return;
  }
  const n = Number(body?.n) || 1;
  const data = Array.from({ length: n }, () => ({ url: `http://127.0.0.1:${upstreamPort}/img/x.png`, size: body?.size }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ created: 1713167890, data }));
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamPort = upstream.address().port;

// ── 起 api-server ──────────────────────────────────────
const PORT = await new Promise((r) => {
  const probe = http.createServer();
  probe.listen(0, '127.0.0.1', () => {
    const p = probe.address().port;
    probe.close(() => r(p));
  });
});

const serverLog = [];
const child = spawn(process.execPath, ['server/api-server.mjs'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    PORT: String(PORT),
    TEMU_DB_PATH: path.join(TMP, 'db.sqlite'),
    SENSENOVA_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
    SENSENOVA_API_KEY: 'sk-api-verify-1234',
    SENSENOVA_OUT_DIR: OUT,
    SENSENOVA_REF_DIR: REFS,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => serverLog.push(String(d)));
child.stderr.on('data', (d) => serverLog.push(String(d)));

const BASE_URL = `http://127.0.0.1:${PORT}`;
let token = '';

/** 等 api-server 起来（轮询握手端点，最多 20s） */
async function waitReady(maxMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (child.exitCode !== null) throw new Error(`api-server 提前退出（code=${child.exitCode}）：${serverLog.join('').slice(-500)}`);
    try {
      const r = await fetch(`${BASE_URL}/api/handshake`, { signal: AbortSignal.timeout(800) });
      if (r.ok) {
        token = (await r.json()).token;
        return;
      }
    } catch { /* 还没起来，继续等 */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`api-server 20s 内没起来：${serverLog.join('').slice(-500)}`);
}

/** 调一个 JSON 接口。withToken=false 用于验证鉴权本身 */
async function api(pathname, { method = 'GET', body, withToken = true, raw, rawName } = {}) {
  const headers = {};
  if (withToken) headers['X-API-Token'] = token;
  let payload;
  if (raw) {
    headers['Content-Type'] = 'application/octet-stream';
    payload = raw;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const url = rawName ? `${BASE_URL}${pathname}?name=${encodeURIComponent(rawName)}` : `${BASE_URL}${pathname}`;
  const res = await fetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(20000) });
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') ?? '';
  return {
    status: res.status,
    contentType: ct,
    json: ct.includes('application/json') ? JSON.parse(buf.toString('utf8')) : null,
    buf,
  };
}

let exitCode = 0;
try {
  await waitReady();

  console.log('=== 鉴权边界 ===');
  assertOk('无令牌 → 401', (await api('/api/sensenova/settings', { withToken: false })).status === 401);
  assertOk('错令牌 → 401', (await api('/api/sensenova/settings', { withToken: false, body: undefined })).status === 401);
  const crossOrigin = await fetch(`${BASE_URL}/api/sensenova/settings`, { headers: { Origin: 'https://evil.example' } });
  assertOk('非白名单来源 → 403（不给恶意页面读响应）', crossOrigin.status === 403, String(crossOrigin.status));

  console.log('\n=== 设置与密钥 ===');
  let r = await api('/api/sensenova/settings');
  assertOk('设置可读', r.status === 200 && r.json?.key?.configured === true, JSON.stringify(r.json?.key));
  assertOk('设置带回模型与尺寸档位（页面下拉用）', r.json.model === 'sensenova-u1.5-lite' && Array.isArray(r.json.sizes) && r.json.sizes.length > 0);
  assertOk('设置带回张数/参考图上限', r.json.maxN === 4 && r.json.maxRefs === 4);
  assertOk('设置不回密钥明文', !r.buf.toString('utf8').includes('sk-api-verify-1234'));
  assertOk('设置来源标为 env', r.json.key.source === 'env');
  r = await api('/api/sensenova/settings', { method: 'POST', body: {} });
  assertOk('保存密钥缺 apiKey → 400', r.status === 400 && /apiKey/.test(r.json.error), r.json?.error);

  console.log('\n=== 参考图：原始二进制上传（>1MB，JSON 通道必被 413）===');
  const big = Buffer.concat([PNG, Buffer.alloc(1_200_000, 7)]); // 约 1.2MB
  assertOk('测试图确实超过全局 JSON 上限 1MB', big.length > 1024 * 1024, `${(big.length / 1048576).toFixed(2)}MB`);
  r = await api('/api/sensenova/ref', { method: 'POST', raw: big, rawName: 'big.png' });
  assertOk('>1MB 参考图上传成功（没被 1MB 的 JSON 上限打回）', r.status === 200, JSON.stringify(r.json));
  assertOk('落盘字节与上传一致', fs.existsSync(path.join(REFS, 'big.png')) && fs.readFileSync(path.join(REFS, 'big.png')).equals(big));
  r = await api('/api/sensenova/ref', { rawName: 'big.png' });
  assertOk('参考图预览回二进制与 image/png', r.status === 200 && r.contentType === 'image/png' && r.buf.equals(big));
  r = await api('/api/sensenova/refs');
  assertOk('参考图列表能列出', r.json.files.some((f) => f.name === 'big.png'));
  r = await api('/api/sensenova/ref', { method: 'POST', raw: PNG, rawName: '../escape.png' });
  assertOk('参考图上传挡住路径穿越 → 400', r.status === 400, JSON.stringify(r.json));
  assertOk('穿越的文件没被写到上级目录', !fs.existsSync(path.join(TMP, 'escape.png')));
  r = await api('/api/sensenova/ref', { method: 'POST', raw: PNG, rawName: 'notimage.txt' });
  assertOk('参考图非图片扩展名 → 400', r.status === 400);

  console.log('\n=== 出图 ===');
  r = await api('/api/sensenova/generate', { method: 'POST', body: { prompt: '页面链路验证', size: '2K', n: 1, refs: ['big.png'] } });
  assertOk('出图成功', r.status === 200 && r.json.files?.length === 1, r.json?.error ?? '');
  assertOk('带参考图时打到 /images/edits', upstreamSeen.at(-1).url === '/v1/images/edits', upstreamSeen.at(-1).url);
  assertOk('到上游带上了密钥', upstreamSeen.at(-1).auth === 'Bearer sk-api-verify-1234');
  assertOk('参考图转成 data URI 后才发给上游', upstreamSeen.at(-1).body.images[0].image_url.startsWith('data:image/png;base64,'));
  assertOk('产物落在测试目录（没污染真图库）', r.json.files[0].file.startsWith(path.resolve(OUT)), r.json.files[0].file);
  assertOk('产物字节与上游一致', fs.readFileSync(r.json.files[0].file).equals(PNG));

  const imgName = r.json.files[0].name;
  r = await api('/api/sensenova/image', { rawName: imgName });
  assertOk('产物预览回二进制', r.status === 200 && r.buf.equals(PNG));
  r = await api('/api/sensenova/image', { rawName: '../../package.json' });
  assertOk('产物预览挡住路径穿越 → 400', r.status === 400, String(r.status));
  assertOk('穿越时没有把 package.json 吐出来', !r.buf.toString('utf8').includes('temu-seller-workbench'));

  r = await api('/api/sensenova/gallery');
  assertOk('图库能看到产物', r.json.files.some((f) => f.name === imgName));
  assertOk('图库带回提示词（供复用参数）', r.json.files.find((f) => f.name === imgName)?.prompt === '页面链路验证');

  console.log('\n=== 入参边界（都是 400，不是 500「内部错误」）===');
  r = await api('/api/sensenova/generate', { method: 'POST', body: {} });
  assertOk('空提示词 → 400 且提示可读', r.status === 400 && /提示词/.test(r.json.error), `${r.status} ${r.json?.error}`);
  r = await api('/api/sensenova/generate', { method: 'POST', body: { prompt: 'x', size: '1000x1000' } });
  assertOk('非法尺寸 → 400 且说出为什么', r.status === 400 && /32 的倍数/.test(r.json.error), r.json?.error);
  r = await api('/api/sensenova/generate', { method: 'POST', body: { prompt: 'x', n: 99 } });
  assertOk('张数超限 → 400', r.status === 400 && /1–4/.test(r.json.error), r.json?.error);
  r = await api('/api/sensenova/generate', { method: 'POST', body: { prompt: 'x', refs: ['nope.png'] } });
  assertOk('参考图不存在 → 404', r.status === 404, `${r.status} ${r.json?.error}`);

  console.log('\n=== 跨层契约：上游 401 不能被透传成 401 ===');
  upstreamMode = 'unauthorized';
  r = await api('/api/sensenova/generate', { method: 'POST', body: { prompt: 'x' } });
  assertOk('上游 401 → 本服务 400（不是 401）', r.status === 400, `status=${r.status}`);
  assertOk('原因与可执行提示原样传到前端', /Forbidden/.test(r.json.error) && /密钥无效/.test(r.json.error), r.json?.error);
  upstreamMode = 'ok';

  console.log('\n=== 未知路由 ===');
  assertOk('不存在的 /api/sensenova/xxx → 404', (await api('/api/sensenova/xxx')).status === 404);
  assertOk('删参考图', (await api('/api/sensenova/ref/remove', { method: 'POST', body: { name: 'big.png' } })).json.removed === true);
} catch (e) {
  console.error(`\n✗ 验证过程出错：${e.message}`);
  console.error(serverLog.join('').slice(-1500));
  exitCode = 1;
} finally {
  child.kill();
  upstream.close();
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n=== 收尾 ===');
  assertOk('临时目录已清理', !fs.existsSync(TMP));
  assertOk('api-server 已退出', child.exitCode !== null || child.killed);
}

const failed = bad > 0 || exitCode !== 0;
console.log(`\n${failed ? `⚠️ ${bad} 条断言失败` : '🎉 全部断言通过'}`);
process.exit(failed ? 1 : 0);
