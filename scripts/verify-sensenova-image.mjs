/**
 * 日日新生图（命令行程序 + 服务端库）的确定性验证 —— 不联网、不花配额
 *
 * 覆盖：纯函数（端点推导 / 尺寸校验 / 文件名主干）/ 请求体形状 / 鉴权头 /
 *       参考图转 data URI 后走 edits 端点 / url 与 b64_json 两条取图路径的落盘字节 /
 *       多张命名 / --out 单文件 / 上游报错的透出与状态码映射 / 参数校验先于密钥检查 /
 *       密钥优先级（env > 文件）、保存不动 arkApiKey、状态不回明文 /
 *       参考图落盘与路径穿越防护 / 图库列举与读取 / 留档 meta 跟着产物走
 *
 * 命令行与服务端用的是同一份 server/sensenova-image.mjs，所以这里直接对那份打断言，
 * 再从命令行进程走一遍端到端 —— 两处都覆盖到，但契约只有一份。
 *
 *   node scripts/verify-sensenova-image.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.join('data', 'sensenova', '_verify_');
const OUT = path.join(ROOT, 'out');
const REFS = path.join(ROOT, 'refs');

// ⚠ 下面三行必须在 import 被测模块**之前**执行：这些路径是模块级常量，导入时就定型了。
// 密钥文件指到临时目录（AI_CONFIG_PATH）—— 测试绝不能写到使用者真实的 data/ai-config.json，
// 写成「先备份再还原」不行：中途一抛异常就会把人的 arkApiKey 留在测试状态。
process.env.SENSENOVA_OUT_DIR = OUT;
process.env.SENSENOVA_REF_DIR = REFS;
process.env.AI_CONFIG_PATH = path.join(ROOT, 'cfg', 'ai-config.json');
delete process.env.SENSENOVA_API_KEY;
delete process.env.SENSENOVA_BASE_URL;

const {
  MAX_REFS, SENSENOVA_BASE, SENSENOVA_MODEL, SensenovaError,
  buildBody, endpointOf, generateImages, hintFor, listGallery, listRefs,
  outDir, readGalleryImage, readRef, refsDir, removeRef, resolveSensenovaKey,
  safeName, saveRef, saveSensenovaKey, sensenovaKeyStatus, slugify, validateSize,
} = await import('../server/sensenova-image.mjs');
const { AI_CONFIG_FILE } = await import('../server/pod-image/config.mjs');

const CLI = path.join(process.cwd(), 'sensenova-image.mjs');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${extra ? ` — ${extra}` : ''}`);
};

/** 抛错断言：拿回 {status, message} 而不是让脚本挂掉 */
const catchErr = async (fn) => {
  try {
    await fn();
    return null;
  } catch (e) {
    return { status: e.status ?? null, name: e.name, message: e.message };
  }
};

// ── 假服务端：形状照官方文档，只做字节搬运 ────────────────
let mode = 'ok';
const seen = [];
let port = 0;

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/img/')) {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(PNG);
    return;
  }
  let raw = '';
  for await (const c of req) raw += c;
  let body = null;
  try { body = JSON.parse(raw); } catch { /* 记 null，断言自会暴露 */ }
  seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, contentType: req.headers['content-type'], body });

  if (mode === 'unauthorized') {
    // 实测真实信封（无密钥打 https://token.sensenova.cn/v1/images/generations）
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 16, message: 'Forbidden' } }));
    return;
  }
  if (mode === 'ratelimited') {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 429, message: 'Too Many Requests' } }));
    return;
  }
  if (mode === 'fail') {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 400, message: 'size 参数不合法' } }));
    return;
  }
  if (mode === 'broken') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>gateway</html>');
    return;
  }
  const n = Number(body?.n) || 1;
  const data = Array.from({ length: n }, (_, i) => (body?.response_format === 'b64_json'
    ? { b64_json: PNG.toString('base64'), size: body.size }
    : { url: `http://127.0.0.1:${port}/img/${i}.png`, size: body.size }));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ created: 1713167890, data }));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
port = server.address().port;
const BASE = `http://127.0.0.1:${port}/v1`;

function runCli(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, SENSENOVA_API_KEY: 'sk-verify-fake', ...env },
      cwd: process.cwd(),
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

const last = () => seen[seen.length - 1];
const lsImages = (dir) => (fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp|bmp|gif)$/i.test(f)).sort()
  : []);

fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(path.join(ROOT, 'in'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'in', 'ref.png'), PNG);
fs.writeFileSync(path.join(ROOT, 'in', 'note.txt'), 'not an image');

// ── 1. 纯函数 ────────────────────────────────────────────
console.log('=== 纯函数 ===');
assertOk('裸根地址补 /v1', endpointOf('https://token.sensenova.cn', 'generations') === 'https://token.sensenova.cn/v1/images/generations');
assertOk('已带 /v1 不重复补', endpointOf('https://token.sensenova.cn/v1', 'edits') === 'https://token.sensenova.cn/v1/images/edits');
assertOk('尾部斜杠不影响', endpointOf('https://token.sensenova.cn/v1/', 'generations') === 'https://token.sensenova.cn/v1/images/generations');
assertOk('已到端点则只换尾段', endpointOf('https://x/v1/images/generations', 'edits') === 'https://x/v1/images/edits');
assertOk('默认 Base 就是官方那个', SENSENOVA_BASE === 'https://token.sensenova.cn/v1', SENSENOVA_BASE);

assertOk('尺寸 2K / 4K 走常量', validateSize('2k').value === '2K' && validateSize('4K').value === '4K');
assertOk('尺寸 宽x高 归一化', validateSize('3072x1024').value === '3072x1024');
assertOk('尺寸 非 32 倍数被拒', validateSize('1000x1000').ok === false, validateSize('1000x1000').msg);
assertOk('尺寸 超出 512–4096 被拒', validateSize('4992x1024').ok === false, validateSize('4992x1024').msg);
assertOk('尺寸 比例超 3:1 被拒', validateSize('4096x1024').ok === false, validateSize('4096x1024').msg);
assertOk('尺寸 正好 3:1 放行', validateSize('3072x1024').ok === true);
assertOk('尺寸 auto 放行', validateSize('auto').value === 'auto');

assertOk('纯中文提示词回落到 sensenova', slugify('一只海獭宝宝') === 'sensenova');
assertOk('英文提示词取语义片段（截到 24 字符）', slugify('A Cute Sea Otter, floating!') === 'a-cute-sea-otter-floatin', slugify('A Cute Sea Otter, floating!'));

assertOk('401 给出可执行的下一步（而不是只丢状态码）', /密钥无效/.test(hintFor(401)));
assertOk('429 提示额度而非「未知错误」', /配额|限流/.test(hintFor(429)));

assertOk('非法文件名（路径穿越）被拒', catchErr(() => safeName('../../evil.png')) !== null);
assertOk('带目录分隔符的文件名被拒', catchErr(() => safeName('a/b.png')) !== null);
assertOk('普通文件名放行', safeName('ok.png') === 'ok.png');

// ── 2. 请求体形状（buildBody 就是 --dry-run 展示的那一份）──
console.log('\n=== 请求体形状 ===');
const bodyGen = buildBody({
  model: SENSENOVA_MODEL, prompt: 'p', n: 1, size: '2K', watermark: false,
  promptExtend: true, outputFormat: 'png', b64: false,
}, []);
assertOk('文生图带 output_format、不带 images', bodyGen.output_format === 'png' && !('images' in bodyGen));
assertOk('默认不发水印（印刷场景禁水印）', bodyGen.watermark === false);
assertOk('prompt_extend 默认开', bodyGen.prompt_extend === true);
const bodyEdit = buildBody({
  model: SENSENOVA_MODEL, prompt: 'p', n: 1, size: '2K', watermark: false,
  promptExtend: true, outputFormat: 'png', b64: false,
}, ['data:image/png;base64,AAA']);
assertOk('参考图走 images[{image_url}]', bodyEdit.images[0].image_url === 'data:image/png;base64,AAA');
assertOk('编辑接口不发 output_format', !('output_format' in bodyEdit));

// ── 3. 命令行往返 ────────────────────────────────────────
console.log('\n=== 命令行：文生图（response_format=url，当场下载）===');
const out1 = path.join(ROOT, 'out1');
let r = await runCli(['一只海獭宝宝漂浮在平静海面上', '--base', BASE, '-s', '3072x1024', '-o', out1]);
assertOk('退出码 0', r.code === 0, r.err.trim());
assertOk('打到 /images/generations', last().url === '/v1/images/generations', last().url);
assertOk('鉴权头用 Bearer', last().auth === 'Bearer sk-verify-fake');
assertOk('Content-Type 是 JSON', last().contentType === 'application/json');
assertOk('模型为 sensenova-u1.5-lite', last().body.model === SENSENOVA_MODEL);
assertOk('size 原样透传', last().body.size === '3072x1024');
assertOk('落盘 1 张图', lsImages(out1).length === 1, lsImages(out1).join(','));
assertOk('落盘字节与服务端一致（url 已下载）', fs.readFileSync(path.join(out1, lsImages(out1)[0])).equals(PNG));
assertOk('留档 meta 跟着产物一起落盘', fs.existsSync(path.join(out1, 'sensenova-'.concat(lsImages(out1)[0].slice('sensenova-'.length).replace(/\.png$/, '.json')))), lsImages(out1).join(','));
assertOk('输出路径已回显给用户', r.out.includes('out1'));
assertOk('密钥不出现在任何输出里', !r.out.includes('sk-verify-fake') && !r.err.includes('sk-verify-fake'));

console.log('\n=== 命令行：b64_json 取图路径 ===');
const out2 = path.join(ROOT, 'out2');
r = await runCli(['赛博朋克城市夜景，霓虹灯，雨后街道', '--base', BASE, '--b64', '-s', '2048x2048', '-o', out2]);
assertOk('退出码 0', r.code === 0, r.err.trim());
assertOk('请求 response_format=b64_json', last().body.response_format === 'b64_json');
assertOk('b64 解码后字节一致', lsImages(out2).length === 1 && fs.readFileSync(path.join(out2, lsImages(out2)[0])).equals(PNG));

console.log('\n=== 命令行：参考图编辑（/images/edits）===');
const out3 = path.join(ROOT, 'out3');
r = await runCli(['把背景换成雪山，保持主体不变', '--base', BASE, '-r', path.join(ROOT, 'in', 'ref.png'), '-o', out3]);
assertOk('退出码 0', r.code === 0, r.err.trim());
assertOk('改走 /images/edits', last().url === '/v1/images/edits', last().url);
assertOk('本地图转成 data URI（官方不接受裸 base64）', last().body.images[0].image_url.startsWith('data:image/png;base64,'));
assertOk('data URI 解出来就是原图字节', last().body.images[0].image_url.split(',')[1] === PNG.toString('base64'));
assertOk('编辑结果同样落盘', lsImages(out3).length === 1);

console.log('\n=== 命令行：多张命名 / --out 单文件 ===');
const out4 = path.join(ROOT, 'out4');
r = await runCli(['三张候选', '--base', BASE, '-n', '3', '-o', out4]);
assertOk('n=3 全部落盘', lsImages(out4).length === 3, lsImages(out4).join(','));
assertOk('多张按 -1/-2/-3 命名', lsImages(out4).every((f, i) => f.endsWith(`-${i + 1}.png`)), lsImages(out4).join(','));

const singleDir = path.join(ROOT, 'exact');
const single = path.join(singleDir, 'exact-name.jpg');
r = await runCli(['单文件命名', '--base', BASE, '-o', single, '--format', 'jpeg']);
assertOk('--out 写成图片名时用整文件路径', fs.existsSync(single));
assertOk('jpeg 扩展名按 --format 走', path.basename(single).endsWith('.jpg'));
assertOk('--out 单文件时 meta 跟到同一个目录（不留孤儿）', fs.existsSync(path.join(singleDir, 'exact-name.json')), fs.readdirSync(singleDir).join(','));

// ── 4. 失败路径与校验顺序 ────────────────────────────────
console.log('\n=== 失败路径（命令行）===');
mode = 'fail';
r = await runCli(['触发服务端报错', '--base', BASE, '-o', path.join(ROOT, 'out5')]);
assertOk('上游 400 → 退出码 1', r.code === 1);
assertOk('上游错误正文透出', r.err.includes('size 参数不合法'));
assertOk('失败时不留下半张残图', lsImages(path.join(ROOT, 'out5')).length === 0);

mode = 'unauthorized';
r = await runCli(['触发 401', '--base', BASE, '-o', path.join(ROOT, 'out6')]);
assertOk('上游 401 → 退出码 1', r.code === 1);
assertOk('真实信封原样透出（16 Forbidden）', r.err.includes('HTTP 401') && r.err.includes('Forbidden'), r.err.trim());
assertOk('401 给出可执行的下一步', r.err.includes('密钥无效或未授权'));
mode = 'ok';

r = await runCli(['x', '-s', '1000x1000', '--base', BASE]);
assertOk('参数错先于密钥检查：报的是尺寸而不是缺密钥', r.err.includes('32 的倍数') && !r.err.includes('SENSENOVA_API_KEY'), r.err.trim());
assertOk('用法错误退出码 2', r.code === 2);

r = await runCli(['x', '--base', BASE], { SENSENOVA_API_KEY: '' });
assertOk('密钥缺失时明确给出设置方法', r.code === 1 && r.err.includes('SENSENOVA_API_KEY') && r.err.includes('export'), r.err.trim().split('\n')[0]);

r = await runCli(['x', '--base', BASE, '-r', path.join(ROOT, 'in', 'note.txt')]);
assertOk('参考图非图片被拒', r.code === 1 && r.err.includes('格式不支持'), r.err.trim());

r = await runCli(['x', '--base', BASE, '-n', '2', '-o', path.join(ROOT, 'one.png')]);
assertOk('--out 单文件 + n>1 被拒', r.code === 2 && r.err.includes('-n 必须为 1'), r.err.trim());

// ── 5. 服务端库（页面走的就是这条）──────────────────────
console.log('\n=== 服务端库：出图与图库 ===');
process.env.SENSENOVA_API_KEY = 'sk-verify-secret-98765';

const gen = await generateImages({ prompt: '库直调', size: '2K', base: BASE, outDir: OUT });
assertOk('generateImages 落盘 1 张', gen.files.length === 1 && fs.existsSync(gen.files[0].file), gen.files.map((f) => f.name).join(','));
assertOk('返回的是绝对路径与字节数', path.isAbsolute(gen.files[0].file) && gen.files[0].bytes === PNG.length);
assertOk('产物目录受 SENSENOVA_OUT_DIR 控制（测试没污染真图库）', gen.files[0].file.startsWith(path.resolve(OUT)));

const gallery = listGallery(60);
assertOk('图库能看到刚出的图', gallery.files.some((f) => f.name === gen.files[0].name));
assertOk('图库带回留档的提示词（无种子模型复现靠它）', gallery.files.find((f) => f.name === gen.files[0].name)?.prompt === '库直调');
assertOk('图库最新在前', gallery.files[0].mtime >= gallery.files[gallery.files.length - 1].mtime);

const img = readGalleryImage(gen.files[0].name);
assertOk('读图回二进制与 mime', img.content.equals(PNG) && img.mime === 'image/png');
assertOk('读不存在的图报 404 而不是崩', (await catchErr(() => readGalleryImage('nope.png')))?.status === 404);
assertOk('图库读图挡住路径穿越', (await catchErr(() => readGalleryImage('../../package.json')))?.status === 400);

console.log('\n=== 服务端库：参考图 ===');
const savedRef = saveRef('upload.png', PNG);
assertOk('参考图落盘', savedRef.name === 'upload.png' && fs.existsSync(path.join(REFS, 'upload.png')));
assertOk('参考图能在列表里看到', listRefs().some((f) => f.name === 'upload.png'));
assertOk('参考图可读回', readRef('upload.png').content.equals(PNG));
assertOk('参考图拒绝非图片扩展名', (await catchErr(() => saveRef('x.txt', PNG)))?.status === 400);
assertOk('参考图拒绝空内容', (await catchErr(() => saveRef('x.png', Buffer.alloc(0))))?.status === 400);
assertOk('参考图拒绝路径穿越文件名', (await catchErr(() => saveRef('../x.png', PNG)))?.status === 400);
assertOk('参考图挡掉超大文件（31MB，未落盘）', (await catchErr(() => saveRef('big.png', Buffer.alloc(30 * 1024 * 1024 + 1))))?.status === 413);

mode = 'ok';
const withRef = await generateImages({ prompt: '带参考图', refs: ['upload.png'], base: BASE, outDir: OUT });
assertOk('参考图按文件名进入 images[0].image_url', last().url === '/v1/images/edits' && last().body.images[0].image_url.startsWith('data:image/png;base64,'));
assertOk('带参考图也能出图落盘', withRef.mode === 'edits' && withRef.files.length === 1);
assertOk('参考图不存在时报 404', (await catchErr(() => generateImages({ prompt: 'x', refs: ['nope.png'], base: BASE })))?.status === 404);
assertOk('参考图超过 4 张被拒', (await catchErr(() => generateImages({ prompt: 'x', refs: Array(MAX_REFS + 1).fill('upload.png'), base: BASE })))?.status === 400);
assertOk('删参考图', removeRef('upload.png').removed === true && !fs.existsSync(path.join(REFS, 'upload.png')));

console.log('\n=== 服务端库：上游状态码映射 ===');
// 关键：上游 401 不能原样透传，否则前端 http.js 会当成「本机后端没授权」去清令牌重握手
mode = 'unauthorized';
const e401 = await catchErr(() => generateImages({ prompt: 'x', base: BASE, outDir: OUT }));
assertOk('上游 401 → 本服务 400（不是 401）', e401?.status === 400, `status=${e401?.status}`);
assertOk('上游 401 的原文与提示都保留', e401.message.includes('Forbidden') && e401.message.includes('密钥无效'));
mode = 'ratelimited';
assertOk('上游 429 → 本服务 429', (await catchErr(() => generateImages({ prompt: 'x', base: BASE, outDir: OUT })))?.status === 429);
mode = 'broken';
assertOk('上游非 JSON → 本服务 502（不是崩）', (await catchErr(() => generateImages({ prompt: 'x', base: BASE, outDir: OUT })))?.status === 502);
mode = 'ok';
assertOk('空提示词被拒（不发请求）', (await catchErr(() => generateImages({ prompt: '   ', base: BASE })))?.status === 400);
assertOk('张数超上限被拒', (await catchErr(() => generateImages({ prompt: 'x', n: 99, base: BASE })))?.status === 400);
assertOk('尺寸非法被拒', (await catchErr(() => generateImages({ prompt: 'x', size: '1000x1000', base: BASE })))?.status === 400);

console.log('\n=== 服务端库：密钥优先级与「只进不出」===');
const SECRET = 'sk-verify-secret-98765';
const stEnv = sensenovaKeyStatus();
assertOk('环境变量优先', resolveSensenovaKey().source === 'env' && resolveSensenovaKey().key === SECRET);
assertOk('状态接口不回密钥明文', !JSON.stringify(stEnv).includes(SECRET), JSON.stringify(stEnv).slice(0, 90));
assertOk('状态接口说明模型与 Base', stEnv.model === SENSENOVA_MODEL && stEnv.base === SENSENOVA_BASE);

// 清掉 env → 应回落到 data/ai-config.json
delete process.env.SENSENOVA_API_KEY;
saveSensenovaKey('sk-from-file-1234');
const cfgAfter = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
assertOk('回落读文件', resolveSensenovaKey().source === 'file' && resolveSensenovaKey().key === 'sk-from-file-1234');
assertOk('写入用的是 sensenovaApiKey 字段', cfgAfter.sensenovaApiKey === 'sk-from-file-1234');

// 保存日日新密钥不能把 Ark 密钥挤掉（同一个文件）
fs.writeFileSync(AI_CONFIG_FILE, JSON.stringify({ arkApiKey: 'ark-keep-me' }), { mode: 0o600 });
saveSensenovaKey('sk-second');
const cfg2 = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
assertOk('保存日日新密钥不动 arkApiKey', cfg2.arkApiKey === 'ark-keep-me' && cfg2.sensenovaApiKey === 'sk-second');
saveSensenovaKey('');
const cfg3 = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, 'utf8'));
assertOk('传空串清掉密钥', !('sensenovaApiKey' in cfg3));
assertOk('空串也不动 arkApiKey', cfg3.arkApiKey === 'ark-keep-me');
assertOk('清掉后状态回到未配置', sensenovaKeyStatus().configured === false);
assertOk('未配置时仍不回明文且给出去哪填', !JSON.stringify(sensenovaKeyStatus()).includes('sk-second') && /SENSENOVA_API_KEY/.test(sensenovaKeyStatus().hint));

// ── 6. 环境隔离自检 ──────────────────────────────────────
console.log('\n=== 环境隔离 ===');
assertOk('测试用的产物目录不是真图库', path.resolve(outDir()) === path.resolve(OUT), outDir());
assertOk('测试用的参考图目录不是真目录', path.resolve(refsDir()) === path.resolve(REFS), refsDir());

// ── 收尾 ─────────────────────────────────────────────────
server.close();
if (!fs.existsSync(path.join(ROOT, 'keep'))) fs.rmSync(ROOT, { recursive: true, force: true });
console.log('\n=== 收尾 ===');
assertOk('测试用的密钥文件落在临时目录（真是你机器上那份）',
    path.resolve(AI_CONFIG_FILE).startsWith(path.resolve(ROOT)), AI_CONFIG_FILE);
assertOk('临时目录已清理', !fs.existsSync(ROOT));
assertOk('SensenovaError 是带状态码的错误类型', new SensenovaError('x', 418).status === 418);

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 ? 0 : 1);
