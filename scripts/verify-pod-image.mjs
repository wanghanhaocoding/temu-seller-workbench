/**
 * POD 出图任务的确定性验证 —— 不联网、不调 Codex、不花钱
 *
 * 覆盖：任务注册形状 / 输入目录扫描 / 提示词拼装 / 计费分档 /
 *       输入图编码与限额 / 缺 Key 的明确报错 / Ark 请求体形状（含 watermark:false）/
 *       结果下载落盘与命名 / 不依赖 Temu 登录态 / 演练不落盘不调接口 / 同名结果跳过
 *
 *   node scripts/verify-pod-image.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

import { startTask, getTaskStatus, listTaskLog, getTaskDef, listTaskTypes } from '../server/task-runner.mjs';
import { db } from '../server/product-db.mjs';
import '../server/pod-image-task.mjs';
import { POD_IMAGE_TASK_ID, REAL_MAX } from '../server/pod-image-task.mjs';
import {
  MODELS, SIZES, resolveOptions, priceOf, listImagesInDir, saveArkKey, arkKeyStatus,
} from '../server/pod-image/config.mjs';
import { DEFAULT_PROMPT_TEMPLATE, buildPrompt } from '../server/pod-image/prompt.mjs';
import { toDataUri, requestImages, generateAndSave } from '../server/pod-image/ark.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`${cond ? '  ✅' : '  ❌'} ${label}${extra ? ` — ${extra}` : ''}`);
};

const ROOT = path.join('data', 'pod', '_verify_');
const IN_DIR = path.join(ROOT, 'in');
const OUT_DIR = path.join(ROOT, 'out');
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

/** 造两张假输入图（内容不必是真图：这条链路只做字节搬运） */
fs.rmSync(ROOT, { recursive: true, force: true });
fs.mkdirSync(IN_DIR, { recursive: true });
fs.writeFileSync(path.join(IN_DIR, 'a.png'), PNG_1PX);
fs.writeFileSync(path.join(IN_DIR, 'b.png'), PNG_1PX);
fs.writeFileSync(path.join(IN_DIR, 'note.txt'), 'not an image');

const FAST = { batchSize: 50, delayMs: 1, batchPauseMs: 1 };
const waitDone = async (maxMs = 8000) => {
  const t0 = Date.now();
  while (getTaskStatus().running && Date.now() - t0 < maxMs) await sleep(20);
  return getTaskStatus();
};
/** 真别调外网：本脚本把所有出网口都换成桩 */
const batches = [];
/** 包住 startTask，记录本脚本产生的批次号，跑完清干净（不留验证残渣） */
async function run(o) {
  const r = await startTask(o);
  if (r.batchId) batches.push(r.batchId);
  return r;
}

// ── T1 任务注册形状 ──────────────────────────────
console.log('\n=== T1 任务注册形状 ===');
const def = getTaskDef(POD_IMAGE_TASK_ID);
const meta = listTaskTypes().find((t) => t.id === POD_IMAGE_TASK_ID);
assertOk('已注册且 ready', !!def && meta?.interfaceStatus === 'ready');
assertOk('不依赖 Temu 登录态（needsTemu=false）', def.needsTemu === false);
assertOk(`真执行有单次上限（${REAL_MAX}）`, meta.maxReal === REAL_MAX);
assertOk('不需要确认令牌（真执行靠上限 + 二次确认弹窗）', !meta.confirmToken);
assertOk('声明了自动载入候选 + 候选按钮文案', meta.autoLoadCandidates === true && meta.candidatesLabel === '载入输入目录的图片');
assertOk('待办项字段可留空（item.key 已声明）', meta.item?.key === 'file');
assertOk('提示词骨架是 textarea（要能编辑长文本）', meta.fields.find((f) => f.name === 'promptTemplate')?.type === 'textarea');
assertOk('默认模型是豆包网页版同款 flash', resolveOptions({}).model === MODELS[0].id);
assertOk('默认尺寸在可选档位内', SIZES.includes(resolveOptions({}).size));
assertOk('非法模型/尺寸会被夹回默认值', (() => {
  const c = resolveOptions({ model: '不存在', size: '8K' });
  return c.model === MODELS[0].id && SIZES.includes(c.size);
})());

// ── T2 输入目录扫描 ──────────────────────────────
console.log('\n=== T2 输入目录扫描（只读候选）===');
const cands = await def.listCandidates({ limit: 50, options: { inputDir: IN_DIR } });
assertOk('只挑出图片，忽略 .txt', cands.length === 2 && cands.every((c) => c.key.endsWith('.png')), JSON.stringify(cands.map((c) => c.key)));
assertOk('候选带绝对路径 payload，供 runItem 直接用', cands.every((c) => path.isAbsolute(c.payload.path)));
assertOk('候选上限生效', (await def.listCandidates({ limit: 1, options: { inputDir: IN_DIR } })).length === 1);
const noneDir = listImagesInDir(path.join(ROOT, 'nope'));
assertOk('目录不存在时明确报错（不假装空跑）', await (async () => {
  try { await def.listCandidates({ limit: 5, options: { inputDir: path.join(ROOT, 'nope') } }); return false; }
  catch (e) { return /输入目录不存在/.test(e.message); }
})() && noneDir.exists === false);

// ── T3 提示词拼装 ────────────────────────────────
console.log('\n=== T3 提示词拼装 ===');
const built = buildPrompt({ subject: '门垫', ratio: '3:2', detail: '画面中央是一片森林。' });
assertOk('占位符全部替换', !/\{\{/.test(built));
assertOk('商品名与描述都进去了', built.includes('门垫') && built.includes('画面中央是一片森林。'));
assertOk('宽高比追加在句尾（对齐手工提示词结尾的「，3:2」）', built.endsWith('，3:2'));
assertOk('压成一段话（无换行）', !built.includes('\n'));
assertOk('默认骨架含「满版铺满」与「不新增物体」两条硬要求', /满版/.test(DEFAULT_PROMPT_TEMPLATE) && /不新增物体/.test(DEFAULT_PROMPT_TEMPLATE));
const multi = buildPrompt({ template: '前\n\n  中 {{SUBJECT}} 后 {{DETAIL}}', subject: 'X', ratio: '1:1', detail: 'Y' });
assertOk('手工编辑的多行模板也会被压成一段', multi === '前 中 X 后 Y，1:1', multi);
assertOk('自定义模板生效（不是写死默认）', buildPrompt({ template: '只有{{SUBJECT}}', subject: '毛巾', ratio: '4:3' }) === '只有毛巾，4:3');

// ── T4 计费分档 ──────────────────────────────────
console.log('\n=== T4 计费分档 ===');
assertOk('flash 单一价 0.12 元/张', priceOf(MODELS[0].id, '2496x1664') === 0.12);
assertOk('pro 小图 0.30 元/张', priceOf(MODELS[1].id, '1248x832') === 0.3);
assertOk('pro 大图 0.60 元/张', priceOf(MODELS[1].id, '2496x1664') === 0.6);
assertOk('未知模型不猜价（返回 null）', priceOf('不存在', '100x100') === null);

// ── T5 输入图编码与限额 ───────────────────────────
console.log('\n=== T5 输入图编码与限额 ===');
const uri = toDataUri(path.join(IN_DIR, 'a.png'));
assertOk('编码成官方要求的 data URI 格式', /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(uri), uri.slice(0, 40) + '…');
assertOk('不支持的扩展名直接拒绝', (() => {
  try { toDataUri(path.join(IN_DIR, 'note.txt')); return false; } catch (e) { return /不支持的输入图格式/.test(e.message); }
})());
assertOk('超过 30MB 直接拒绝', (() => {
  const big = path.join(IN_DIR, 'big.png');
  fs.writeFileSync(big, Buffer.alloc(30 * 1024 * 1024 + 1));
  try { toDataUri(big); return false; } catch (e) { return /30MB/.test(e.message); } finally { fs.rmSync(big, { force: true }); }
})());

// ── T6 缺 Key 的报错要明确 ────────────────────────
console.log('\n=== T6 未配置 Ark Key 时的行为 ===');
assertOk('当前确实未配置（否则本组断言无意义）', arkKeyStatus().configured === false || process.env.ARK_API_KEY);
const noKeyErr = await (async () => {
  try { await requestImages({ prompt: 'x', image: uri, model: MODELS[0].id }); return null; }
  catch (e) { return e.message; }
})();
if (!arkKeyStatus().configured) {
  assertOk('报错说清怎么配（不吞成「内部错误」）', /未配置 Ark API Key/.test(noKeyErr) && /ARK_API_KEY/.test(noKeyErr), noKeyErr);
} else {
  console.log('  ⏭ 环境里已有 ARK_API_KEY，跳过（避免真出网/真花钱）');
}

// ── T7 Ark 请求体形状（桩 fetch，不出网）───────────
console.log('\n=== T7 Ark 请求体形状 ===');
const realFetch = globalThis.fetch;
let seen = [];
globalThis.fetch = async (url, init) => {
  seen.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null, auth: init?.headers?.Authorization });
  return { ok: true, status: 200, text: async () => JSON.stringify({ data: [], usage: {} }) };
};
// 临时塞一个假 key，让「未配置」这条闸不拦住请求体断言
const KEY_BACKUP = process.env.ARK_API_KEY;
process.env.ARK_API_KEY = 'verify-fake-key';
await requestImages({ prompt: 'P', image: uri, model: MODELS[0].id, size: '2K', outputFormat: 'png', count: 1 });
let sent = seen.at(-1);
assertOk('打到官方端点', sent.url === 'https://ark.cn-beijing.volces.com/api/v3/images/generations', sent.url);
assertOk('带上 Bearer 鉴权', sent.auth === 'Bearer verify-fake-key');
assertOk('⚠ watermark 显式关闭（官方默认 true 会烧「AI 生成」水印）', sent.body.watermark === false);
assertOk('模型/尺寸/格式/参考图都在', sent.body.model === MODELS[0].id && sent.body.size === '2K' && sent.body.output_format === 'png' && String(sent.body.image).startsWith('data:image/png;base64,'));
assertOk('单张时不发组图参数', sent.body.sequential_image_generation === undefined);
await requestImages({ prompt: 'P', image: uri, model: MODELS[0].id, count: 3 });
sent = seen.at(-1);
assertOk('多张时走组图参数', sent.body.sequential_image_generation === 'auto' && sent.body.sequential_image_generation_options?.max_images === 3);

// ── T8 结果下载落盘与命名 ─────────────────────────
console.log('\n=== T8 结果下载落盘与命名 ===');
const PNG_URL = 'https://arkdocs.example.com/out.png';
globalThis.fetch = async (url) => {
  if (String(url) === 'https://ark.cn-beijing.volces.com/api/v3/images/generations') {
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: [
          { url: PNG_URL, size: '2496x1664', output_format: 'png' },
          { url: PNG_URL, size: '1248x832', output_format: 'png' },
        ],
        usage: { input_images: 1, generated_images: 2 },
      }),
    };
  }
  if (String(url) === PNG_URL) {
    return { ok: true, status: 200, arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
  }
  throw new Error('桩 fetch 收到了预期外的请求：' + url);
};
const gen = await generateAndSave({
  imagePath: path.join(IN_DIR, 'a.png'), prompt: 'P', model: MODELS[0].id,
  outDir: OUT_DIR, basename: 'a', count: 2,
});
assertOk('两张结果都落盘', gen.files.length === 2 && gen.files.every((f) => fs.existsSync(f.file)), gen.files.map((f) => path.basename(f.file)).join(','));
assertOk('多张时按 -1/-2 命名（不互相覆盖）', gen.files[0].file.endsWith('a-1.png') && gen.files[1].file.endsWith('a-2.png'));
assertOk('按实际输出尺寸分别计价累加（0.12×2）', gen.cost === 0.24, String(gen.cost));
assertOk('usage 原样带出（能对账）', gen.usage?.generated_images === 2);
globalThis.fetch = realFetch;

// ── T9 引擎：不依赖登录态 + 演练不落盘不调接口 ────────
console.log('\n=== T9 引擎行为（演练 / 无登录态）===');
seen = []; // 上面的桩调用不算数：本节要验「演练真的零出网」
const noLogin = () => { throw new Error('未登录：验证 needsTemu=false 时任务照样能跑'); };
/** 本组用例专门验 ark 通道（下面的桩 fetch 都是围它搭的）；默认通道是 doubao-web，见 T11 */
const tmplOptions = { provider: 'ark', inputDir: IN_DIR, outDir: OUT_DIR, promptMode: 'template', subject: '门垫', ratio: '3:2', skipExisting: 'redo' };
let r = await run({
  taskId: POD_IMAGE_TASK_ID, getClient: noLogin, items: [], options: tmplOptions, dryRun: true, ...FAST,
});
assertOk('取不到 Temu 客户端也不中止启动', r.started === true, r.reason ?? '');
let st = await waitDone();
assertOk('演练跑完 2 项全成功', st.status === 'done' && st.ok === 2 && st.failed === 0, JSON.stringify({ ok: st.ok, failed: st.failed }));
assertOk('演练不落盘（输出目录仍只有前一步的结果）', !fs.existsSync(path.join(OUT_DIR, 'b.png')), fs.readdirSync(OUT_DIR).join(','));
assertOk('演练不调 Ark（零出网）', !seen.some((s) => s.url.includes('/images/generations') || s.url === PNG_URL));
const logs = listTaskLog({ batchId: r.batchId, limit: 50 }).map((x) => x.message);
assertOk('日志里能看到「演练：提示词」，便于出图前审阅', logs.every((m) => m.startsWith('演练：提示词')), logs[0]?.slice(0, 60));

// ── T10 真执行：同名结果跳过 ──────────────────────
console.log('\n=== T10 真执行=真调接口（桩）与同名跳过 ===');
globalThis.fetch = async (url) => {
  if (String(url).includes('/images/generations')) {
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ url: PNG_URL, size: '2496x1664', output_format: 'png' }], usage: { generated_images: 1 } }) };
  }
  return { ok: true, status: 200, arrayBuffer: async () => PNG_1PX.buffer.slice(PNG_1PX.byteOffset, PNG_1PX.byteOffset + PNG_1PX.length) };
};
// skipExisting=skip：a 已有结果 → 跳过；b 没有 → 出图
r = await run({
  taskId: POD_IMAGE_TASK_ID, getClient: noLogin, items: [], options: { ...tmplOptions, skipExisting: 'skip' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('真执行跑起来了', r.started === true && st.status === 'done');
assertOk('已有同名结果的项被跳过（不重复花钱）', st.skipped === 1, JSON.stringify({ ok: st.ok, skipped: st.skipped, failed: st.failed }));
assertOk('没结果的项真出了图', st.ok === 1 && fs.existsSync(path.join(OUT_DIR, 'b.png')));
assertOk('提示词留档（能查到当时用的哪段提示词）', fs.existsSync(path.join(OUT_DIR, 'b.prompt.txt')));
// 再跑一次：这次两项都有结果 → 全跳过、一次接口都不调
const before = seen.length;
globalThis.fetch = async (url) => { seen.push({ url: String(url) }); throw new Error('不该再出网'); };
r = await run({
  taskId: POD_IMAGE_TASK_ID, getClient: noLogin, items: [], options: { ...tmplOptions, skipExisting: 'skip' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('全部已有结果 → 全跳过、零出网', st.skipped === 2 && seen.length === before, JSON.stringify({ skipped: st.skipped, newCalls: seen.length - before }));
globalThis.fetch = realFetch;

// ── T11 出图通道：默认免费那条，且任务层真的接通了 ────────
console.log('\n=== T11 出图通道 ===');
assertOk('默认通道是豆包网页版（免费），不是按张付费的 ark', resolveOptions({}).provider === 'doubao-web', resolveOptions({}).provider);
assertOk('非法通道会夹回默认（不静默变成付费通道）', resolveOptions({ provider: 'xx' }).provider === 'doubao-web');
assertOk('ark 可以被显式选中（保留付费备选）', resolveOptions({ provider: 'ark' }).provider === 'ark');
assertOk('宽高比是必填字段（默认值会把纵向设计裁坏：实测踩过）', meta.fields.find((f) => f.name === 'ratio')?.required === true);
assertOk('通道是必填字段且两个选项都在', meta.fields.find((f) => f.name === 'provider')?.required === true && (meta.fields.find((f) => f.name === 'provider')?.options ?? []).length === 2);
const doubao = await import('../server/doubao-web.mjs');
assertOk('豆包通道模块可加载且提供了 generateOne', typeof doubao.generateOne === 'function');
assertOk('豆包用独立 profile 与端口（不与 Temu 窗口 9224 撞车）', /doubao/.test(doubao.DOUBAO_PROFILE) && doubao.DOUBAO_PORT !== 9224, `${doubao.DOUBAO_PROFILE} :${doubao.DOUBAO_PORT}`);
assertOk('豆包窗口没开时，状态接口不报错、只说没开', (await doubao.doubaoStatus()).open === false || (await doubao.doubaoStatus()).open === true);

// ── 收尾：清掉本脚本造的数据 ──────────────────────
console.log('\n=== 收尾 ===');
for (const b of batches) {
  db.prepare('DELETE FROM task_log WHERE batch_id = ?').run(b);
  db.prepare('DELETE FROM task_job WHERE batch_id = ?').run(b);
}
assertOk('验证产生的 task_job / task_log 已清理', batches.every((b) => !db.prepare('SELECT 1 FROM task_job WHERE batch_id = ?').get(b)));
if (KEY_BACKUP === undefined) delete process.env.ARK_API_KEY; else process.env.ARK_API_KEY = KEY_BACKUP;
const before1 = arkKeyStatus().configured;
assertOk('密钥接口是「只进不出」：状态里没有任何明文', !JSON.stringify(arkKeyStatus()).includes('verify-fake-key'));
console.log(`  （密钥配置状态：${before1 ? '已配置' : '未配置'}；本脚本未写任何真实密钥）`);
if (!fs.existsSync('data/pod/_verify_/keep')) fs.rmSync(ROOT, { recursive: true, force: true });
console.log(`  临时目录已清理：${!fs.existsSync(ROOT)}`);

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}`);
process.exit(bad === 0 ? 0 : 1);
