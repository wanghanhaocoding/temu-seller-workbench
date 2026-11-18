#!/usr/bin/env node
/**
 * 豆包取图截断缺陷修复 · 确定性回归（TASK-000）
 *
 *   node scripts/verify-doubao-fetch.mjs
 *
 * 覆盖五条桩场景（纯离线：不起浏览器、不连 CDP、不联网、不花额度）：
 *   S1 截断 PNG 经 getResourceContent 路径不得判成功（且最终 throw 含「两条路都试过」）
 *   S2 截断 PNG 经直连 fetch 路径不得判成功
 *   S3 完整 PNG 可返回（via 非空且能过 assertPngComplete）
 *   S4 两条路都失败 → throw message 同时含「直连：」与「getResourceContent：」（双路上报未丢）
 *   S5 落盘分支对同一张截断图 throw 且目标文件不存在（调用侧第二闸门生效）
 *
 * 另补源码级断言，钉住「只修一处不够」的那个漏修点与两条路径的优先级：
 *   · okBuf 不再是只校长度的形态
 *   · 落盘前闸门确实调了 assertPngComplete(got.buf)
 *   · 直连已提前为路径①（Referer 行号 < getResourceContent 行号）
 *
 * 环境隔离（先例 verify-cutout-task.mjs）：顶部先设 TEMU_DB_PATH 到临时目录，再动态 import
 * server 模块 —— 否则直跑会打开并写真实库。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-fetch-verify-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');
process.env.DOUBAO_CDP_PORT = '19998';
delete process.env.ARK_API_KEY;

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
/** getResourceContent 轮询兜底路的等待上限：回归用例里只转一圈就收尾，别把 npm test 拖慢 */
const SHORT_TIMEOUT = 1200;
const URL_IMG = 'https://cdn.example.com/rc_gen_image/x.png';

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};

/* ── 造图 ─────────────────────────────────────────────────── */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** IHDR：2048×2048、8-bit、colorType 6（RGBA） */
function ihdrBuf() {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(2048, 0);
  b.writeUInt32BE(2048, 4);
  b[8] = 8;
  b[9] = 6;
  return b;
}

/** 截断 PNG：合法签名 + IHDR + 声明 8192 字节 IDAT，但只给 1024 字节体、无 CRC、无 IEND */
function makeTruncatedPng() {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(8192);
  return Buffer.concat([PNG_SIG, lenBuf, Buffer.from('IDAT', 'ascii'), Buffer.alloc(1024, 0x5a)]);
}

/** 完整 PNG：签名 + IHDR + 满声明长度的 IDAT + IEND（>1024 字节，能过完整性校验） */
function makeCompletePng() {
  const chunk = (type, data) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(data.length);
    return Buffer.concat([l, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdrBuf()),
    chunk('IDAT', Buffer.alloc(8192, 0x5a)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const TRUNCATED = makeTruncatedPng();
const COMPLETE_PNG = makeCompletePng();

/* ── 桩：CDP send + 全局 fetch ─────────────────────────────── */

/** 桩 send：getResourceTree 给一个 frameId，getResourceContent 回指定的字节 */
function makeSend(resourceContent) {
  return async (method) => {
    if (method === 'Page.getResourceTree') return { result: { frameTree: { frame: { id: 'FRAME-1' } } } };
    if (method === 'Page.getResourceContent') {
      return { result: { base64Encoded: true, content: Buffer.from(resourceContent).toString('base64') } };
    }
    return { error: { message: `未预期的 CDP 方法：${method}` } };
  };
}

/** 把 globalThis.fetch 换成桩，返回还原函数 */
function stubFetch(fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  return () => { globalThis.fetch = real; };
}

const { assertPngComplete, fetchAndSaveResult, isProbablyImage, imageExtOf } = await import('../server/doubao-web.mjs');

/* ── S0b isProbablyImage / imageExtOf 功能覆盖 ───────────────── */
/* 为什么必须有这一节：S1–S5 全用 PNG 样本，对「魔数门被削弱」零覆盖 —— 有人把
 * isProbablyImage 改成 return true、或删掉 JPEG/RIFF 分支，30 条断言仍全绿，
 * 而「~82 字节占位/错误页 HTML 被当成功」正是本次要挡的缺陷族。 */
console.log('\n=== S0b isProbablyImage 魔数矩阵 ===');
assertOk('完整 PNG → true', isProbablyImage(COMPLETE_PNG) === true);
assertOk('截断 PNG → true（魔数只认头，深度校验归 assertPngComplete）', isProbablyImage(TRUNCATED) === true);
assertOk('>1024 字节 HTML 错误页 → false', isProbablyImage(Buffer.alloc(4096, '<html>403</html>'.repeat(300))) === false);
assertOk('短 Buffer（<12 字节）→ false', isProbablyImage(Buffer.alloc(8, 0x41)) === false);
assertOk('JPEG（SOI…EOI）→ true', isProbablyImage(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2048, 0x11), Buffer.from([0xff, 0xd9])])) === true);
assertOk('JPEG 缺 EOI → false', isProbablyImage(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2048, 0x11)])) === false);
{
  // 完整 WebP：RIFF 尺寸字段与实收字节吻合
  const payload = Buffer.alloc(2048, 0x22);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length, 0);
  const webp = Buffer.concat([Buffer.from('RIFF', 'ascii'), size, Buffer.from('WEBP', 'ascii'), payload]);
  assertOk('完整 WebP（RIFF 尺寸吻合）→ true', isProbablyImage(webp) === true);
  assertOk('完整 WebP → 扩展名 .webp', imageExtOf(webp) === '.webp');
  // 截断 WebP：头完好但声明尺寸远大于实收（TASK-000 同族截断样本的 WebP 版）
  const big = Buffer.alloc(4);
  big.writeUInt32LE(900 * 1024, 0);
  const truncatedWebp = Buffer.concat([Buffer.from('RIFF', 'ascii'), big, Buffer.from('WEBP', 'ascii'), Buffer.alloc(2048, 0x22)]);
  assertOk('截断 WebP（RIFF 尺寸 > 实收）→ false', isProbablyImage(truncatedWebp) === false);
  // 别的 RIFF 容器（AVI/WAVE）不得被当图片
  const riffAvi = Buffer.concat([Buffer.from('RIFF', 'ascii'), size, Buffer.from('AVI ', 'ascii'), payload]);
  assertOk('RIFF+AVI（非 WEBP）→ false', isProbablyImage(riffAvi) === false);
}
assertOk('PNG 字节 → 扩展名 .png', imageExtOf(COMPLETE_PNG) === '.png');
assertOk('JPEG 字节 → 扩展名 .jpg', imageExtOf(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(2048, 0x11), Buffer.from([0xff, 0xd9])])) === '.jpg');

/* ── S0c >1024 字节 HTML 错误页端到端（两条路都只回它） ──────── */
console.log('\n=== S0c HTML 错误页端到端 ===');
{
  const html = Buffer.alloc(4096, '<html>403 Forbidden</html>'.repeat(300));
  const restore = stubFetch(async () => ({ ok: true, arrayBuffer: async () => html.buffer.slice(html.byteOffset, html.byteOffset + html.byteLength) }));
  try {
    const send = makeSend(html);
    let err = null;
    try { await fetchAndSaveResult({ send, url: URL_IMG, name: 's0c', absOut: TMP, timeoutMs: SHORT_TIMEOUT }); } catch (e) { err = e; }
    assertOk('两条路都只回 >1024 字节 HTML → 最终抛错', !!err, err ? err.message.slice(0, 110) : '没抛错');
    assertOk('HTML 不落盘（任何扩展名都不存在）', !fs.readdirSync(TMP).some((f) => f.startsWith('s0c.')));
  } finally { restore(); }
}

/* ── S0 assertPngComplete 本身的行为 ─────────────────────────── */
console.log('=== S0 assertPngComplete 基本行为 ===');
assertOk('完整 PNG → 不抛', (() => { try { assertPngComplete(COMPLETE_PNG); return true; } catch { return false; } })());
assertOk('截断 PNG → 抛「PNG 不完整」', (() => {
  try { assertPngComplete(TRUNCATED); return false; } catch (e) { return /PNG 不完整/.test(String(e.message)); }
})(), (() => { try { assertPngComplete(TRUNCATED); return ''; } catch (e) { return e.message; } })());
assertOk('非图片字节（HTML 错误页）→ 不抛（本函数只深校验 PNG，非 PNG 交魔数+长度把关）', (() => {
  try { assertPngComplete(Buffer.from('<html>403 Forbidden</html>')); return true; } catch { return false; }
})());
assertOk('PNG 签名但无 IDAT → 抛', (() => {
  const onlyIhdr = Buffer.concat([PNG_SIG, ihdrBuf()]);
  try { assertPngComplete(onlyIhdr); return false; } catch { return true; }
})());

/* ── S1 截断 PNG 经 getResourceContent 不得判成功 ───────────── */
console.log('\n=== S1 截断 PNG 经 getResourceContent 路径 ===');
{
  const restore = stubFetch(async () => { throw new Error('直连被禁用（本场景只测 getResourceContent）'); });
  try {
    const send = makeSend(TRUNCATED);
    let err = null;
    try { await fetchAndSaveResult({ send, url: URL_IMG, name: 's1', absOut: TMP, timeoutMs: SHORT_TIMEOUT }); } catch (e) { err = e; }
    assertOk('最终抛错（没有把截断图当成成功）', !!err, err ? err.message.slice(0, 110) : '没抛错');
    assertOk('抛错信息含「取回结果图失败（两条路都试过）」', !!err && err.message.includes('取回结果图失败（两条路都试过）'));
    assertOk('截断图不落盘（目标文件不存在）', !fs.existsSync(path.join(TMP, 's1.png')));
  } finally { restore(); }
}

/* ── S2 截断 PNG 经直连 fetch 不得判成功 ───────────────────── */
console.log('\n=== S2 截断 PNG 经直连 fetch 路径 ===');
{
  const restore = stubFetch(async () => new Response(TRUNCATED, { status: 200, headers: { 'Content-Type': 'image/png' } }));
  try {
    // 直连是路径①：截断图应在这里就被否掉，然后落到 getResourceContent（桩给同一张截断图）
    const send = makeSend(TRUNCATED);
    let err = null;
    try { await fetchAndSaveResult({ send, url: URL_IMG, name: 's2', absOut: TMP, timeoutMs: SHORT_TIMEOUT }); } catch (e) { err = e; }
    assertOk('直连拿到截断图 → 最终抛错（不当成功）', !!err, err ? err.message.slice(0, 90) : '没抛错');
    assertOk('错误信息同时含「直连：」与「getResourceContent：」', !!err && /直连：/.test(err.message) && /getResourceContent：/.test(err.message), err ? err.message.slice(0, 150) : '');
    assertOk('目标文件不存在（没落盘）', !fs.existsSync(path.join(TMP, 's2.png')));
  } finally { restore(); }
}

/* ── S3 完整 PNG 可返回 ─────────────────────────────────────── */
console.log('\n=== S3 完整 PNG 可返回 ===');
{
  const restore = stubFetch(async () => new Response(COMPLETE_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }));
  try {
    const send = makeSend(TRUNCATED); // getResourceContent 仍给截断图：证明走的是直连那条
    let r = null;
    let err = null;
    try { r = await fetchAndSaveResult({ send, url: URL_IMG, name: 's3', absOut: TMP, timeoutMs: SHORT_TIMEOUT }); } catch (e) { err = e; }
    assertOk('完整图 → 不抛错', !err, err ? err.message.slice(0, 90) : '');
    assertOk('via 非空（走了直连路径①）', !!r?.via, String(r?.via));
    assertOk('落盘的 buf 能过 assertPngComplete', (() => {
      try { assertPngComplete(fs.readFileSync(path.join(TMP, 's3.png'))); return true; } catch { return false; }
    })());
    assertOk('产物文件真的写出来了', fs.existsSync(path.join(TMP, 's3.png')));
  } finally { restore(); }
}

/* ── S4 两条路都失败 → 双路原因齐全 ─────────────────────────── */
console.log('\n=== S4 双路失败原因上报 ===');
{
  const restore = stubFetch(async () => { throw new Error('ECONNREFUSED 直连不通'); });
  try {
    const send = async (method) => {
      if (method === 'Page.getResourceTree') return { result: { frameTree: { frame: { id: 'F' } } } };
      if (method === 'Page.getResourceContent') return { error: { message: 'No resource with given URL found' } };
      return { error: { message: 'unexpected' } };
    };
    let err = null;
    try { await fetchAndSaveResult({ send, url: URL_IMG, name: 's4', absOut: TMP, timeoutMs: SHORT_TIMEOUT }); } catch (e) { err = e; }
    assertOk('两条路都失败 → throw', !!err);
    assertOk('message 含「取回结果图失败（两条路都试过）」', !!err && err.message.includes('取回结果图失败（两条路都试过）'), err ? err.message.slice(0, 140) : '');
    assertOk('message 同时含「直连：」与「getResourceContent：」', !!err && err.message.includes('直连：') && err.message.includes('getResourceContent：'), err ? err.message.slice(0, 170) : '');
    assertOk('没有落盘', !fs.existsSync(path.join(TMP, 's4.png')));
  } finally { restore(); }
}

/* ── S5 落盘分支（调用侧第二道闸门）───────────────────────────── */
console.log('\n=== S5 generateOne 落盘前第二道闸门 ===');
{
  const restore = stubFetch(async () => new Response(TRUNCATED, { status: 200 }));
  try {
    const dst = path.join(TMP, 's5.png');
    if (fs.existsSync(dst)) fs.rmSync(dst);
    // 桩掉 fetchResultBytes：让它「成功」返回一张截断图。
    // 正常链路上 okBuf 已在取图处把截断图挡掉，摸不到落盘闸门；注入才能专测第二道闸门。
    const stubFetchBytes = async () => ({
      buf: TRUNCATED, via: 'cdp-getResourceContent', tried: ['getResourceContent：只 1024 字节'],
    });
    let err = null;
    try {
      await fetchAndSaveResult({
        send: makeSend(TRUNCATED), url: URL_IMG, name: 's5', absOut: TMP,
        timeoutMs: SHORT_TIMEOUT, _fetchResultBytes: stubFetchBytes,
      });
    } catch (e) { err = e; }
    assertOk('对截断图 throw', !!err, err ? err.message.slice(0, 110) : '没抛错');
    assertOk('throw 文案含「取回的结果图不完整」', !!err && err.message.includes('取回的结果图不完整'), err ? err.message.slice(0, 110) : '');
    assertOk('throw 文案带上 via 与双路原因（失败上报未丢）', !!err && err.message.includes('cdp-getResourceContent') && err.message.includes('getResourceContent：'), err ? err.message.slice(0, 130) : '');
    assertOk('目标文件不存在（落盘前被闸门挡下）', !fs.existsSync(dst));
    // 反证：闸门不是靠「文件名已存在」之类的偶因挡下的 —— 换个名字同样不落盘
    let err2 = null;
    try {
      await fetchAndSaveResult({
        send: makeSend(TRUNCATED), url: URL_IMG, name: 's5-other', absOut: TMP,
        timeoutMs: SHORT_TIMEOUT, _fetchResultBytes: stubFetchBytes,
      });
    } catch (e) { err2 = e; }
    assertOk('换名字同样被挡（不是偶因）', !!err2 && !fs.existsSync(path.join(TMP, 's5-other.png')));
    // 反证 2：同一张图只要完整，闸门就放行（证明拦的是「不完整」而不是「一切」）
    let r3 = null;
    let err3 = null;
    try {
      r3 = await fetchAndSaveResult({
        send: makeSend(TRUNCATED), url: URL_IMG, name: 's5-ok', absOut: TMP,
        timeoutMs: SHORT_TIMEOUT,
        _fetchResultBytes: async () => ({ buf: COMPLETE_PNG, via: 'direct-fetch', tried: [] }),
      });
    } catch (e) { err3 = e; }
    assertOk('完整图同一道闸门放行并落盘（拦的是不完整，不是一切）', !err3 && !!r3 && fs.existsSync(path.join(TMP, 's5-ok.png')), err3 ? err3.message.slice(0, 90) : '');
  } finally { restore(); }
}

/* ── S6 源码级断言（钉住漏修点与路径优先级）─────────────────── */
console.log('\n=== S6 源码级断言 ===');
{
  const src = fs.readFileSync(path.join(ROOT, 'server', 'doubao-web.mjs'), 'utf8');
  const lines = src.split('\n');
  const lineNo = (needle) => lines.findIndex((l) => l.includes(needle)) + 1;
  assertOk('旧 okBuf（只校长度）已移除', !src.includes('const okBuf = (b) => b && b.length > 1024;'));
  assertOk('okBuf 现含魔数 + 完整性校验', src.includes('isProbablyImage(b) && assertPngComplete(b)'));
  assertOk('落盘前闸门调了 assertPngComplete(got.buf)', src.includes('assertPngComplete(got.buf)'));
  assertOk('旧「got.buf.length < 1024」判据已移除', !src.includes('got.buf.length < 1024'));
  const referer = lineNo("Referer: 'https://www.doubao.com/'");
  //  needle 钉在**真实调用行**（send('Page.getResourceContent'），不是注释行 ——
  //  注释挪动不该让这条断言失去意义。
  const resContent = lineNo("send('Page.getResourceContent'");
  assertOk('直连已提前为路径①（Referer 行号 < getResourceContent 调用行号）', referer > 0 && resContent > 0 && referer < resContent, `Referer@${referer} < getResourceContent@${resContent}`);
  assertOk('双路失败文案保留', src.includes('取回结果图失败（两条路都试过）'));
  assertOk('tried[] 双路收集逻辑仍在（≥4 处 push）', (src.match(/tried\.push\(/g) ?? []).length >= 4, `${(src.match(/tried\.push\(/g) ?? []).length} 处`);
  assertOk('未引入 Network 域（开了会被 CDP 事件洪流挤爆连接）', !/Network\.enable/.test(src) && !/Network\.getResponseBody/.test(src));
}

console.log('');
if (bad === 0) {
  console.log('OK doubao-fetch 全部断言通过');
  process.exit(0);
} else {
  console.log(`FAIL doubao-fetch：${bad} 条断言未通过`);
  process.exit(1);
}
