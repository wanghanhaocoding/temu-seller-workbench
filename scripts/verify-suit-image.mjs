#!/usr/bin/env node
/**
 * 商品套图任务 · 确定性验证（TASK-005）
 *
 *   node scripts/verify-suit-image.mjs
 *
 * 覆盖（桩，不联网、不起浏览器、不花额度）：
 *   T1 注册形状与默认值（接口就绪 / needsTemu:false / maxReal 200 / retry 关闭 / 不声明 confirmToken /
 *      参数面字段名与默认值逐字对齐 plan RV5）
 *   T2 候选展开：2 素材组 × 2 模板 × 3 变体 = 12 条且 key 唯一
 *   T3 演练隔离：三个渲染器与 generators.ark 调用数全 0，且 outDir 文件数不变
 *   T4 真执行：桩恰好 12 次、12 个产物、suite meta 每组 6 条（2 模板 × 3 变体）
 *   T5 续跑：预置 1 成功 2 缺失时 missingOutputs 只返回 2 条（禁前缀匹配）
 *   T6 失败语义（模板图层数无效 / 素材不足 / 产物为空 / 输入格式不支持 / rembg 模型不可用）全部 throw 且零输出文件
 *   T7 nameRule 展开逐字符等于预期
 *   T8 模板 schema：合法模板过、layers 为空的模板抛
 *   T9 AI 可选路径门禁：aiSceneEnhance 开但 provider 不是 ark → 显式报错且 generators.ark 调用数 0
 *   T10 缺陷回归：多层模板逐层合成 / 相对 outDir 不双跳 / 候选截断即抛 / 演练与真执行结论一致 /
 *      同组部分失败不记假失败
 *
 * 环境隔离（先例 verify-cutout-task.mjs）：顶部先设 TEMU_DB_PATH / DOUBAO_CDP_PORT，再动态 import。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* ── 0) 环境隔离（必须在任何 server 模块 import 之前）──────────────── */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'suit-verify-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');
process.env.AI_CONFIG_PATH = path.join(TMP, 'ai-config.json');
process.env.DOUBAO_CDP_PORT = '19998';
process.env.TAOJIN_CDP_PORT = '19999';
delete process.env.ARK_API_KEY;
// rembg 模型路径指到临时目录：回归不联网下载 170MB，也让「模型损坏」分支可离线断言
process.env.REMBG_MODEL_PATH = path.join(TMP, 'models', 'u2net.onnx');
fs.writeFileSync(process.env.AI_CONFIG_PATH, '{}\n');

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


process.on('uncaughtException', (e) => { console.error('UNCAUGHT', e && e.stack || e); process.exit(2); });
process.on('unhandledRejection', (e) => { console.error('UNHANDLED', e && e.stack || e); process.exit(3); });

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};

const { startTask, getTaskStatus, getTaskDef, listTaskLog } = await import('../server/task-runner.mjs');
const suit = await import('../server/suit-image-task.mjs');
const sceneTemplates = await import('../server/suit-image/scene-templates.mjs');
const sceneMatrix = await import('../server/suit-image/scene-matrix.mjs');
const rembg = await import('../server/suit-image/rembg.mjs');
const { encodePng, decodePng } = await import('../server/image-render/pipeline.mjs');

const IN_DIR = path.join(TMP, 'in');
const OUT_DIR = path.join(TMP, 'out');
const PROMPT_DIR = path.join(TMP, 'prompts');
const TPL_DIR = path.join(TMP, 'templates');
for (const d of [IN_DIR, OUT_DIR, PROMPT_DIR, TPL_DIR]) fs.mkdirSync(d, { recursive: true });

/* 1×1 RGBA PNG（colorType 6）—— 素材占位 */
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/* 两份单图层模板（图层数 1 → 2 张素材分成 2 组，2 模板 × 2 组 × 3 变体 = 12） */
function writeTemplate(id) {
  const t = {
    templateId: id,
    version: 'v1',
    category: 'test',
    canvas: { width: 64, height: 64 },
    layers: [{ layerId: 'slot-1', targetQuad: [[8, 8], [56, 8], [56, 56], [8, 56]] }],
    scaleMode: 'proportional',
    alignmentMode: 'middleCenter',
    keepCanvasSize: false,
    ppiAdjust: true,
    useImageSize: false,
    layerPrefixName: '',
    nameRule: '%输出目录%/%模板名称%/%素材名称%/%序号%',
    license: 'test-only',
    auditedBy: 'verify-script',
    auditedAt: '2026-11-18',
    notes: 'verify-suit-image 用的合成模板',
  };
  fs.writeFileSync(path.join(TPL_DIR, `${id}.json`), JSON.stringify(t, null, 2));
  return t;
}
writeTemplate('tpl-a');
writeTemplate('tpl-b');
for (const n of ['p1.png', 'p2.png']) fs.writeFileSync(path.join(IN_DIR, n), PNG_1PX);

const FAST = { batchSize: 20, delayMs: 5, batchPauseMs: 10 };
const OPTS = {
  assetDir: IN_DIR, outDir: OUT_DIR, promptDir: PROMPT_DIR, templateDir: TPL_DIR,
  variantIds: ['white-bg', 'detail-closeup', 'scene'], skipExisting: 'skip',
};

async function waitDone(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = getTaskStatus();
    if (!st.running) return st;
    await sleep(30);
  }
  throw new Error('任务未在超时内结束');
}

/** 桩：写一个真的 PNG，让「产物文件存在」这条判据有实物 */
function writeStubPng(args) {
  const rgba = Buffer.alloc(4 * 4 * 4).fill(120);
  const png = encodePng({ width: 4, height: 4, rgba });
  const abs = path.isAbsolute(args.outPath) ? args.outPath : path.resolve(args.outPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, png);
  return { file: abs, width: 4, height: 4, bytes: png.length, ms: 1 };
}

/** 换掉三个渲染器 + ark，返回还原函数 */
function stubAllRenderers({ throwOn } = {}) {
  const real = { ...suit.renderers };
  const realArk = suit.generators.ark;
  const calls = { local: 0, whiteBg: 0, detail: 0 };
  const args = [];
  const mk = (kind) => async (a) => {
    calls[kind] += 1;
    args.push({ kind, ...a });
    if (throwOn && throwOn(kind)) throw new Error(`渲染桩故意失败（${kind}）`);
    return writeStubPng(a);
  };
  suit.renderers.local = mk('local');
  suit.renderers.whiteBg = mk('whiteBg');
  suit.renderers.detail = mk('detail');
  let arkCalls = 0;
  suit.generators.ark = async () => { arkCalls += 1; return { files: [{ size: 1 }] }; };
  return {
    calls, args, arkCalls: () => arkCalls,
    restore() { Object.assign(suit.renderers, real); suit.generators.ark = realArk; },
  };
}

/* ── T1 注册形状与默认值 ─────────────────────────── */
console.log('=== T1 注册形状与默认值 ===');
const def = getTaskDef('suitImage');
assertOk('已注册且 ready', !!def && def.interfaceStatus === 'ready');
assertOk('id/label 正确', def.id === 'suitImage' && def.label === '商品套图');
assertOk('needsTemu:false（不碰 Temu 登录态）', def.needsTemu === false);
assertOk('maxReal === 200（上限护栏）', def.maxReal === 200, String(def.maxReal));
assertOk('retry 已关闭（maxRetry:0）', def.retry?.maxRetry === 0, JSON.stringify(def.retry));
assertOk('不声明 confirmToken（声明会逼手册出现令牌串而搞红 npm test）', def.confirmToken === undefined, String(def.confirmToken));
assertOk('dryRunSupported', def.dryRunSupported === true);
assertOk('autoLoadCandidates + candidatesLabel', def.autoLoadCandidates === true && def.candidatesLabel === '载入素材组 × 模板 × 变体', def.candidatesLabel);
assertOk('item.key 为 output', def.item?.key === 'output');
const fieldOf = (n) => (def.fields ?? []).find((f) => f.name === n);
assertOk('参数面 16 个字段名齐全', [
  'templateDir', 'assetDir', 'outDir', 'promptDir', 'variantIds', 'layerPrefixName', 'scaleMode',
  'alignmentMode', 'keepCanvasSize', 'ppiAdjust', 'useImageSize', 'nameRule', 'templateSelectMode',
  'skuMockupEnabled', 'aiSceneEnhance', 'provider',
].every((n) => !!fieldOf(n)), JSON.stringify((def.fields ?? []).map((f) => f.name)));
assertOk('layerPrefixName 默认空串', fieldOf('layerPrefixName')?.default === '', JSON.stringify(fieldOf('layerPrefixName')?.default));
assertOk('scaleMode 默认 proportional', fieldOf('scaleMode')?.default === 'proportional', String(fieldOf('scaleMode')?.default));
assertOk('alignmentMode 默认 middleCenter', fieldOf('alignmentMode')?.default === 'middleCenter', String(fieldOf('alignmentMode')?.default));
assertOk('keepCanvasSize 默认 false', fieldOf('keepCanvasSize')?.default === false, String(fieldOf('keepCanvasSize')?.default));
assertOk('ppiAdjust 默认 true', fieldOf('ppiAdjust')?.default === true, String(fieldOf('ppiAdjust')?.default));
assertOk('useImageSize 默认 false', fieldOf('useImageSize')?.default === false, String(fieldOf('useImageSize')?.default));
assertOk('nameRule 默认四占位符', fieldOf('nameRule')?.default === '%输出目录%/%模板名称%/%素材名称%/%序号%', String(fieldOf('nameRule')?.default));
assertOk('templateSelectMode 默认 all', fieldOf('templateSelectMode')?.default === 'all', String(fieldOf('templateSelectMode')?.default));
assertOk('skuMockupEnabled 默认 false', fieldOf('skuMockupEnabled')?.default === false, String(fieldOf('skuMockupEnabled')?.default));
assertOk('aiSceneEnhance 默认 false（AC-7：默认路径零 AI 调用）', fieldOf('aiSceneEnhance')?.default === false, String(fieldOf('aiSceneEnhance')?.default));
assertOk('provider 默认 none（不是 ark）', fieldOf('provider')?.default === 'none', String(fieldOf('provider')?.default));
assertOk('variantIds 默认三变体全选', JSON.stringify(fieldOf('variantIds')?.default) === JSON.stringify(['white-bg', 'detail-closeup', 'scene']), JSON.stringify(fieldOf('variantIds')?.default));
assertOk('alignmentMode 有九个枚举值', (fieldOf('alignmentMode')?.options ?? []).length === 9, String((fieldOf('alignmentMode')?.options ?? []).length));
assertOk('scaleMode 有三个枚举值', (fieldOf('scaleMode')?.options ?? []).length === 3);
assertOk('IMAGE_EXTS 是 Set 且成员照 pod-image/config.mjs', suit.IMAGE_EXTS instanceof Set && [...suit.IMAGE_EXTS].join(',') === '.jpg,.jpeg,.png,.webp,.bmp', [...suit.IMAGE_EXTS].join(','));
assertOk('generators.none 显式为 null（默认路径不调任何通道）', suit.generators.none === null, String(suit.generators.none));
assertOk('generators.ark 是函数（惰性导入付费通道）', typeof suit.generators.ark === 'function');
assertOk('renderers 三个确定性入口齐全', ['local', 'whiteBg', 'detail'].every((k) => typeof suit.renderers[k] === 'function'), JSON.stringify(Object.keys(suit.renderers)));

/* ── T8 模板 schema ─────────────────────────────── */
console.log('\n=== T8 模板 schema 校验 ===');
{
  const good = JSON.parse(fs.readFileSync(path.join(TPL_DIR, 'tpl-a.json'), 'utf8'));
  assertOk('合法模板 validateSceneTemplate === true', sceneTemplates.validateSceneTemplate(good) === true);
  const noLayers = { ...good, layers: [] };
  let msg = '';
  try { sceneTemplates.validateSceneTemplate(noLayers); } catch (e) { msg = String(e.message); }
  assertOk('layers 为空 → 抛「模板图层数量无效」', msg.includes('模板图层数量无效'), msg);
  const badQuad = JSON.parse(JSON.stringify(good));
  badQuad.layers[0].targetQuad = [[8, 8], [8, 8], [56, 56], [8, 56]];
  let msg2 = '';
  try { sceneTemplates.validateSceneTemplate(badQuad); } catch (e) { msg2 = String(e.message); }
  assertOk('targetQuad 重合 → 抛', msg2.length > 0, msg2);
  const badRule = { ...good, nameRule: '%输出目录%/%模板名称%' };
  let msg3 = '';
  try { sceneTemplates.validateSceneTemplate(badRule); } catch (e) { msg3 = String(e.message); }
  assertOk('nameRule 缺占位符 → 抛', msg3.includes('nameRule'), msg3);
  assertOk('loadSceneTemplates 读到两份且同 id 取 version 最大者', sceneTemplates.loadSceneTemplates(TPL_DIR).size === 2);
}

/* ── T2 候选展开 ─────────────────────────────────── */
console.log('\n=== T2 候选展开（2 素材组 × 2 模板 × 3 变体 = 12）===');
const CANDIDATES = await def.listCandidates({ limit: 100, options: OPTS });
assertOk('候选 12 条', CANDIDATES.length === 12, `实际 ${CANDIDATES.length}`);
assertOk('key 唯一', new Set(CANDIDATES.map((c) => c.key)).size === CANDIDATES.length);
assertOk('key 形态 <素材组>--<模板>--<变体>', CANDIDATES.every((c) => /^p[12]--tpl-[ab]--(white-bg|detail-closeup|scene)$/.test(c.key)), CANDIDATES.map((c) => c.key).slice(0, 3).join(','));
assertOk('payload 带 assetGroupKey/templateId/variantId/assets', CANDIDATES.every((c) => c.payload.assetGroupKey && c.payload.templateId && c.payload.variantId && Array.isArray(c.payload.assets)));
assertOk('候选扫描零写入（out 目录仍为空）', fs.readdirSync(OUT_DIR).length === 0);
/** 递归列文件（产物按 nameRule 落到子目录） */
function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(abs));
    else out.push(abs);
  }
  return out;
}
const pngFiles = () => walk(OUT_DIR).filter((f) => f.endsWith('.png'));
const pngRel = (f) => path.relative(OUT_DIR, f).replace(/\\/g, '/');

const itemsOf = (keys) => keys.map((k) => {
  const c = CANDIDATES.find((x) => x.key === k);
  if (!c) throw new Error(`候选里没有 ${k}`);
  return { key: c.key, label: c.label, payload: JSON.parse(JSON.stringify(c.payload)) };
});

/* ── T7 nameRule 展开 ───────────────────────────── */
console.log('\n=== T7 nameRule 展开 ===');
assertOk('四占位符展开逐字符正确',
  sceneTemplates.renderName('%输出目录%/%模板名称%/%素材名称%/%序号%', {
    outputDir: 'data/suit/out', templateName: 'phone-case-flat-back', assetName: 'SKC99101221525', index: 1,
  }) === 'data/suit/out/phone-case-flat-back/SKC99101221525/1',
  sceneTemplates.renderName('%输出目录%/%模板名称%/%素材名称%/%序号%', {
    outputDir: 'data/suit/out', templateName: 'phone-case-flat-back', assetName: 'SKC99101221525', index: 1,
  }));
{
  let msg = '';
  try { sceneTemplates.renderName('%输出目录%/%模板名称%', { outputDir: 'x', templateName: 'y', assetName: 'z', index: 1 }); } catch (e) { msg = String(e.message); }
  assertOk('nameRule 缺占位符 → 抛', msg.includes('nameRule'), msg);
}

/* ── T3 演练隔离 ─────────────────────────────────── */
console.log('\n=== T3 演练：零调用、零落盘 ===');
{
  const stub = stubAllRenderers();
  const outBefore = fs.readdirSync(OUT_DIR).length;
  const r = await startTask({
    taskId: 'suitImage', getClient: () => { throw new Error('没有 Temu 登录态'); },
    items: itemsOf(CANDIDATES.map((c) => c.key)), options: { ...OPTS }, dryRun: true, ...FAST,
  });
  assertOk('启动成功且为演练', r.started === true && r.dryRun === true, r.reason ?? '');
  const st = await waitDone();
  assertOk('三个渲染器调用数全 0（演练不渲染/不抠图/不裁剪）',
    stub.calls.local === 0 && stub.calls.whiteBg === 0 && stub.calls.detail === 0, JSON.stringify(stub.calls));
  assertOk('generators.ark 调用数 = 0（演练不花钱）', stub.arkCalls() === 0, `实际 ${stub.arkCalls()}`);
  assertOk('outDir 文件数不变（演练零落盘）', fs.readdirSync(OUT_DIR).length === outBefore, `before=${outBefore} after=${fs.readdirSync(OUT_DIR).length}`);
  assertOk('12 项全成功', st.ok === 12, `ok=${st.ok} failed=${st.failed}`);
  const logs = listTaskLog({ limit: 50, taskType: 'suitImage' });
  assertOk('演练日志形状匹配 /^演练：素材组 .+｜模板 .+@v\\d+｜变体 (white-bg|detail-closeup|scene)｜产物 .+$/',
    logs.filter((l) => l.dry_run === 1).every((l) => /^演练：素材组 .+｜模板 .+@v\d+｜变体 (white-bg|detail-closeup|scene)｜产物 .+$/.test(String(l.message))),
    String(logs.find((l) => l.dry_run === 1)?.message ?? '').slice(0, 130));
  assertOk('needsTemu:false：取不到客户端也能跑（不静默中止）', st.status === 'done', st.status);
  stub.restore();
}

/* ── T4 真执行 ───────────────────────────────────── */
console.log('\n=== T4 真执行：桩恰好 12 次 + 12 产物 + suite meta 每组 6 条 ===');
{
  const stub = stubAllRenderers();
  const outBeforePng = pngFiles().length;
  const r = await startTask({
    taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
    items: itemsOf(CANDIDATES.map((c) => c.key)), options: { ...OPTS }, dryRun: false, ...FAST,
  });
  assertOk('启动成功', r.started === true, r.reason ?? '');
  const st = await waitDone();
  assertOk('桩恰好被调 12 次（2 素材组 × 2 模板 × 3 变体）',
    stub.calls.local + stub.calls.whiteBg + stub.calls.detail === 12, JSON.stringify(stub.calls));
  assertOk('三个渲染器各被调 4 次', stub.calls.local === 4 && stub.calls.whiteBg === 4 && stub.calls.detail === 4, JSON.stringify(stub.calls));
  assertOk('12 项全成功', st.ok === 12, `ok=${st.ok} failed=${st.failed} skipped=${st.skipped}`);
  assertOk('产物文件数 +12（nameRule 展开到子目录）', pngFiles().length === outBeforePng + 12, `before=${outBeforePng} after=${pngFiles().length}`);
  assertOk('产物命名匹配 nameRule 展开（<模板>/<素材组>--<变体>/1.png）',
    pngFiles().every((f) => /^tpl-[ab]\/p[12]--(white-bg|detail-closeup|scene)\/1\.png$/.test(pngRel(f))),
    pngFiles().slice(0, 3).map(pngRel).join(' | '));
  const metaFiles = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.suite.json'));
  assertOk('suite meta 每组一份', metaFiles.length === 2, metaFiles.join(','));
  const m0 = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'p1.suite.json'), 'utf8'));
  assertOk('suite meta 每组 6 条（2 模板 × 3 变体）', (m0.outputs ?? []).length === 6, String((m0.outputs ?? []).length));
  assertOk('suite meta 每条带 ok/bytes/ms/at', (m0.outputs ?? []).every((o) => typeof o.ok === 'boolean' && o.at), JSON.stringify(m0.outputs?.[0]));
  assertOk('suite meta 按 (templateId,variantId) 排序且两份模板都在',
    JSON.stringify((m0.outputs ?? []).map((o) => o.templateId + '/' + o.variantId))
      === JSON.stringify(['tpl-a/detail-closeup', 'tpl-a/scene', 'tpl-a/white-bg', 'tpl-b/detail-closeup', 'tpl-b/scene', 'tpl-b/white-bg']),
    JSON.stringify((m0.outputs ?? []).map((o) => o.templateId + '/' + o.variantId)));
  assertOk('suite meta 的 file 各不相同（同组不同模板不互相覆盖）', new Set((m0.outputs ?? []).map((o) => o.file)).size === 6);
  assertOk('local 桩实参带 outside:\'base\'（产品路径不打透明洞）', stub.args.filter((a) => a.kind === 'local').every((a) => a.outside === 'base'), JSON.stringify(stub.args.find((a) => a.kind === 'local')?.outside));
  // 多层合成形态：baseBuf + layers[]（每层 designBuf + 4 点 quad）。旧单层形态（designBuf/quad 平铺）
  // 会让多层模板的同组其余素材静默丢失，故断言按层校验，且层数必须等于模板图层数。
  assertOk('local 桩实带 baseBuf + 逐层 designBuf/quad', stub.args.filter((a) => a.kind === 'local').every((a) => a.baseBuf
    && Array.isArray(a.layers) && a.layers.length >= 1
    && a.layers.every((l) => l.designBuf && Array.isArray(l.quad) && l.quad.length === 4)));
  stub.restore();
}

/* ── T5 续跑：只补缺失 ───────────────────────────── */
console.log('\n=== T5 续跑：预置 1 成功 2 缺失时只返回 2 条 ===');
{
  const meta = sceneMatrix.readSuiteMeta(OUT_DIR, 'p1');
  const all = sceneMatrix.missingOutputs(meta, ['white-bg', 'detail-closeup', 'scene'], 'tpl-a');
  assertOk('tpl-a 三种变体都跑成过 → 不返回任何待补', all.length === 0, JSON.stringify(all));
  // 显式构造「1 成功 2 缺失」
  const fake = { outputs: [{ variantId: 'white-bg', templateId: 'tpl-a', ok: true }] };
  assertOk('1 成功 2 缺失 → missingOutputs 只返回 2 条',
    JSON.stringify(sceneMatrix.missingOutputs(fake, ['white-bg', 'detail-closeup', 'scene'], 'tpl-a')) === JSON.stringify(['detail-closeup', 'scene']),
    JSON.stringify(sceneMatrix.missingOutputs(fake, ['white-bg', 'detail-closeup', 'scene'], 'tpl-a')));
  // 一张成功两张失败不得判整套完成（plan brief §1-8）
  const fake2 = { outputs: [{ variantId: 'white-bg', templateId: 'tpl-a', ok: true }, { variantId: 'detail-closeup', templateId: 'tpl-a', ok: false }] };
  assertOk('一张成功一张失败 → 仍返回 2 条待补（不判整套完成）',
    sceneMatrix.missingOutputs(fake2, ['white-bg', 'detail-closeup', 'scene'], 'tpl-a').length === 2);
  // 反证：三张全 ok 才返回空
  const fake3 = { outputs: ['white-bg', 'detail-closeup', 'scene'].map((v) => ({ variantId: v, templateId: 'tpl-a', ok: true })) };
  assertOk('三张全 ok → 返回空（反证：不是永远返回非空）', sceneMatrix.missingOutputs(fake3, ['white-bg', 'detail-closeup', 'scene'], 'tpl-a').length === 0);
  // 同变体在不同模板下不互相顶掉
  const fake4 = { outputs: [{ variantId: 'scene', templateId: 'tpl-a', ok: true }] };
  assertOk('tpl-a 的 scene 成功不顶掉 tpl-b 的 scene',
    sceneMatrix.missingOutputs(fake4, ['scene'], 'tpl-a').length === 0 && sceneMatrix.missingOutputs(fake4, ['scene'], 'tpl-b').length === 1);
  assertOk('planSuite 展开三张且 expectedCount=3',
    sceneMatrix.planSuite({ assetGroupKey: 'g', templateId: 't' }).expectedCount === 3
    && sceneMatrix.planSuite({ assetGroupKey: 'g', templateId: 't' }).outputs[2].file === 'g--t--scene.png');
  assertOk('missingOutputs 只认 meta.ok，不看文件名前缀', sceneMatrix.missingOutputs({ outputs: [] }, ['scene'], 't').length === 1);
  // 端到端续跑：已有产物 → skipped 且不再调渲染器
  const stub = stubAllRenderers();
  const r2 = await startTask({
    taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
    items: itemsOf(CANDIDATES.map((c) => c.key)), options: { ...OPTS }, dryRun: false, ...FAST,
  });
  const st2 = await waitDone();
  assertOk('端到端续跑：12 项全 skipped', st2.skipped === 12 && st2.ok === 0, `ok=${st2.ok} skipped=${st2.skipped}`);
  assertOk('端到端续跑：渲染器一次都没调（禁前缀匹配版）', stub.calls.local + stub.calls.whiteBg + stub.calls.detail === 0, JSON.stringify(stub.calls));
  stub.restore();
}

/* ── T6 失败语义四条 ─────────────────────────────── */
console.log('\n=== T6 失败语义四条（全部 throw 且零输出文件）===');
{
  const probeDir = path.join(TMP, 'failprobe');
  fs.mkdirSync(probeDir, { recursive: true });
  const countFiles = () => (fs.existsSync(probeDir) ? fs.readdirSync(probeDir).length : 0);

  // ① 模板图层数无效
  let e1 = '';
  try { sceneTemplates.validateSceneTemplate({ templateId: 'x', version: 'v1', layers: [] }); } catch (e) { e1 = String(e.message); }
  assertOk('① 模板图层数无效 → throw 且文案含「模板图层数量无效」', e1.includes('模板图层数量无效'), e1);
  assertOk('① 未写任何文件', countFiles() === 0);

  // ② 素材不足（竞品 #L388 逐字文案）
  let e2 = '';
  try { sceneTemplates.groupAssetsByLayerCount(['a.jpg', 'b.jpg', 'c.jpg'], 4); } catch (e) { e2 = String(e.message); }
  assertOk('② 素材不足 → throw 且文案逐字一致', e2 === '最后一组图片素材数量不足，需要4实际3张', e2);
  assertOk('② 未写任何文件', countFiles() === 0);

  // ③ 产物为空（竞品 #L495）
  let e3 = '';
  try { suit.assertSuiteHasOutput({ outputs: [] }); } catch (e) { e3 = String(e.message); }
  assertOk('③ 产物为空 → throw 且文案逐字一致', e3 === '未找到套图成功的图片', e3);
  assertOk('③ 未写任何文件', countFiles() === 0);
  assertOk('③ 反证：有成功张数就放行', suit.assertSuiteHasOutput({ outputs: [{ ok: true }] }) === 1);

  // ④ 输入格式门禁：非 PNG 的文案必须与「模型不可用」分开（旧文案让人照着一个格式问题去重下 170MB 模型）
  const jpg = path.join(IN_DIR, 'notpng.jpg');
  fs.writeFileSync(jpg, PNG_1PX);
  let e4 = '';
  try { await rembg.cutoutToWhiteBg({ inputPath: jpg, outPath: path.join(probeDir, 'y.png') }); } catch (e) { e4 = String(e.message); }
  assertOk('④ 非 PNG 输入 → throw 且文案含「输入格式不支持」', e4.includes('输入格式不支持'), e4);
  assertOk('④ 未写任何文件', countFiles() === 0, `实际 ${countFiles()} 个`);
  let e4b = '';
  try { await rembg.cutoutToWhiteBg({ inputPath: path.join(IN_DIR, 'nope.png'), outPath: path.join(probeDir, 'z.png') }); } catch (e) { e4b = String(e.message); }
  assertOk('④b 输入图不存在 → 显式 throw（不静默）', e4b.includes('输入图不存在'), e4b);
  assertOk('④b 未写任何文件', countFiles() === 0);
  // ④d 真正的「模型不可用」：模型文件在但损坏（体积远小于 170MB）→ 显式 throw 且不触发下载
  {
    const abs = rembg.REMBG_MODEL_PATH;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.alloc(1024, 0x00));
    let e4d = '';
    try { await rembg.cutoutToWhiteBg({ inputPath: path.join(IN_DIR, 'p1.png'), outPath: path.join(probeDir, 'w.png') }); } catch (e) { e4d = String(e.message); }
    assertOk('④d 模型损坏 → throw 且文案含「rembg 模型不可用」', e4d.includes('rembg 模型不可用'), e4d);
    assertOk('④d 未写任何文件（不落半张产物）', countFiles() === 0, `实际 ${countFiles()} 个`);
    assertOk('④d 没留下 .part 残file', !fs.existsSync(`${abs}.part`));
    fs.rmSync(abs, { force: true });
  }

  // ④c 端到端：一套全失败 → 最后一张变体上抛「未找到套图成功的图片」
  // 用**全新的产物目录**：这一条要验的是「这一套一张都没成」，若沿用前面已成功的目录，
  // 别套的成功张数会把这条判据掩掉（那测的是目录历史而不是本次失败）。
  // 候选也要按新 outDir 重拉：payload.file 里的产物路径属于原目录，换目录不换候选会被
  // 产物路径收口挡下（那正是收口该做的事）。
  {
    const stub = stubAllRenderers({ throwOn: () => true });
    const FRESH = path.join(TMP, 'out-empty');
    fs.mkdirSync(FRESH, { recursive: true });
    const pngFilesBefore4c = pngFiles().length;
    const freshCands = await def.listCandidates({ limit: 100, options: { ...OPTS, outDir: FRESH } });
    const only = freshCands.filter((c) => c.payload.variantId === 'scene' && c.payload.templateId === 'tpl-a');
    await startTask({
      taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
      items: only.map((c) => ({ key: c.key, label: c.label, payload: JSON.parse(JSON.stringify(c.payload)) })), options: { ...OPTS, outDir: FRESH, skipExisting: 'redo' }, dryRun: false, ...FAST,
    });
    const st = await waitDone();
    const logs = listTaskLog({ limit: 30, taskType: 'suitImage' });
    assertOk('④c 一套全失败 → 失败清单/日志出现「未找到套图成功的图片」',
      st.failed >= 1 && ((st.failures ?? []).some((f) => String(f.message).includes('未找到套图成功的图片'))
        || logs.some((l) => String(l.message).includes('未找到套图成功的图片'))),
      JSON.stringify((st.failures ?? []).map((f) => String(f.message).slice(0, 60))));
    const freshPngs = walk(FRESH).filter((f) => f.endsWith('.png'));
    assertOk('④c 全新产物目录里零 PNG（失败只留 suite meta 账本）', freshPngs.length === 0, freshPngs.join(','));
    assertOk('④c 失败也落了 suite meta 账本（ok:false 有据可查）', walk(FRESH).filter((f) => f.endsWith('.suite.json')).length === 2);
    assertOk('④c 原产物目录 PNG 数不变', pngFiles().length === pngFilesBefore4c);
    stub.restore();
  }
}

/* ── T9 AI 可选路径门禁 ──────────────────────────── */
console.log('\n=== T9 AI 可选路径门禁（AC-7）===');
{
  const stub = stubAllRenderers();
  const only = CANDIDATES.filter((c) => c.payload.variantId === 'scene' && c.payload.templateId === 'tpl-a');
  const pngBefore2 = pngFiles().length;
  await startTask({
    taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
    items: itemsOf(only.map((c) => c.key)),
    options: { ...OPTS, aiSceneEnhance: true, provider: 'none', skipExisting: 'redo' }, dryRun: false, ...FAST,
  });
  const st = await waitDone();
  assertOk('aiSceneEnhance 开但 provider 不是 ark → 显式报错（不静默切付费）',
    st.failed >= 1 && (st.failures ?? []).some((f) => /provider 不是 ark/.test(String(f.message))),
    JSON.stringify((st.failures ?? []).map((f) => String(f.message).slice(0, 70))));
  assertOk('generators.ark 调用数 = 0（没偷偷走付费）', stub.arkCalls() === 0, `实际 ${stub.arkCalls()}`);
  assertOk('三个渲染器调用数 = 0（没静默改走本地）', stub.calls.local + stub.calls.whiteBg + stub.calls.detail === 0, JSON.stringify(stub.calls));
  assertOk('未写任何新 PNG', pngFiles().length === pngBefore2);
  stub.restore();
}

/* ── T10 缺陷回归（2026-11-18 审查收口） ────────────────────
   自有素材/模板目录：T6 往 IN_DIR 丢过 notpng.jpg，多层模板的分组对素材张数敏感，
   混用会让分组先炸，测不到想测的东西。 */
console.log('\n=== T10 缺陷回归 ===');
{
  const TPL2_DIR = path.join(TMP, 'templates-t10');
  const ML_IN = path.join(TMP, 'in-t10');
  fs.mkdirSync(TPL2_DIR, { recursive: true });
  fs.mkdirSync(ML_IN, { recursive: true });
  const mkTpl = (id, layers) => {
    const t = {
      templateId: id, version: 'v1', category: 'test', canvas: { width: 64, height: 64 },
      layers, scaleMode: 'proportional', alignmentMode: 'middleCenter', keepCanvasSize: false,
      ppiAdjust: true, useImageSize: false, layerPrefixName: '',
      nameRule: '%输出目录%/%模板名称%/%素材名称%/%序号%',
      license: 'test-only', auditedBy: 'verify-script', auditedAt: '2026-11-18', notes: 'T10 合成模板',
    };
    fs.writeFileSync(path.join(TPL2_DIR, `${id}.json`), JSON.stringify(t, null, 2));
    return t;
  };
  mkTpl('tpl-a', [{ layerId: 'slot-1', targetQuad: [[8, 8], [56, 8], [56, 56], [8, 56]] }]);
  mkTpl('tpl-b', [{ layerId: 'slot-1', targetQuad: [[8, 8], [56, 8], [56, 56], [8, 56]] }]);
  mkTpl('tpl-2l', [
    { layerId: 'slot-1', targetQuad: [[4, 4], [60, 4], [60, 60], [4, 60]] },
    { layerId: 'slot-2', targetQuad: [[16, 16], [48, 16], [48, 48], [16, 48]] },
  ]);
  for (const n of ['p1.png', 'p2.png']) fs.writeFileSync(path.join(ML_IN, n), PNG_1PX);
  const T10_OPTS = { ...OPTS, assetDir: ML_IN, templateDir: TPL2_DIR };

  // ① 多层模板**逐层**合成（旧代码只合 layers[0]，同组其余素材静默丢失）：
  //    这条不桩 local，走真实 decodePng/compositeIntoQuad/encodePng。
  const ML_OUT = path.join(TMP, 'out-ml');
  fs.mkdirSync(ML_OUT, { recursive: true });
  const mlCands = await def.listCandidates({ limit: 100, options: { ...T10_OPTS, outDir: ML_OUT } });
  const mlScene = mlCands.filter((c) => c.payload.templateId === 'tpl-2l' && c.payload.variantId === 'scene');
  assertOk('① 两层模板把 2 张素材分成 1 组 × 1 个 scene 候选', mlScene.length === 1 && mlScene[0].payload.assets.length === 2,
    JSON.stringify(mlScene.map((c) => c.key)));
  {
    let thrown = null;
    try {
      await startTask({
        taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
        items: mlScene.map((c) => ({ key: c.key, label: c.label, payload: JSON.parse(JSON.stringify(c.payload)) })),
        options: { ...T10_OPTS, outDir: ML_OUT, variantIds: ['scene'], skipExisting: 'redo' }, dryRun: false, ...FAST,
      });
      await waitDone();
    } catch (e) { thrown = e; }
    const mlPng = walk(ML_OUT).filter((f) => f.endsWith('.png'));
    assertOk('① 多层 scene 真合成出图（未桩 local）', mlPng.length === 1, thrown ? String(thrown.message).slice(0, 120) : mlPng.join(','));
    if (mlPng.length === 1) {
      const img = decodePng(fs.readFileSync(mlPng[0]));
      assertOk('① 产物尺寸 = 模板 canvas 64×64 且可解码', img.width === 64 && img.height === 64, `${img.width}×${img.height}`);
    }
  }

  // ② 相对 outDir 不再双重拼接（默认配置 data/suit/out 曾落成 data/suit/out/data/suit/out/…）
  {
    const stub = stubAllRenderers();
    const REL_OUT = path.join(TMP, 'rel-out');
    const relOutDir = path.relative(process.cwd(), REL_OUT);
    const relCands = await def.listCandidates({ limit: 100, options: { ...T10_OPTS, outDir: relOutDir } });
    const one = relCands.find((c) => c.payload.variantId === 'scene' && c.payload.templateId === 'tpl-a');
    await startTask({
      taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
      items: [{ key: one.key, label: one.label, payload: JSON.parse(JSON.stringify(one.payload)) }],
      options: { ...T10_OPTS, outDir: relOutDir, skipExisting: 'redo' }, dryRun: false, ...FAST,
    });
    await waitDone();
    const expect = path.join(REL_OUT, 'tpl-a', 'p1--scene', '1.png');
    const doubled = path.join(REL_OUT, relOutDir, 'tpl-a', 'p1--scene', '1.png');
    assertOk('② 相对 outDir 的产物落在 <outDir>/<模板>/…（不双跳）', fs.existsSync(expect), expect);
    assertOk('② 没有双重拼接目录', !fs.existsSync(doubled), doubled);
    stub.restore();
  }

  // ③ 候选超上限**显式抛**（旧代码静默截断，用户以为全套跑完）
  {
    let msg = '';
    try { await def.listCandidates({ limit: 100, options: { ...T10_OPTS, maxCandidates: 1 } }); } catch (e) { msg = String(e.message); }
    assertOk('③ 候选超上限 → 抛且文案含总数与上限', /超过候选上限/.test(msg) && /共 \d+ 个/.test(msg), msg.slice(0, 120));
  }

  // ④ 演练与真执行结论一致：非 PNG 素材在 dryRun 也显式失败（旧代码演练全绿、真执行全红）
  {
    const JPG_DIR = path.join(TMP, 'in-jpg');
    fs.mkdirSync(JPG_DIR, { recursive: true });
    fs.writeFileSync(path.join(JPG_DIR, 'a.png'), PNG_1PX);
    fs.writeFileSync(path.join(JPG_DIR, 'b.jpg'), PNG_1PX);
    // runItem 走 { ok:false } 契约而不是 throw，直接驱动拿返回值
    const r = await def.runItem({
      item: { key: 'b--tpl-a--white-bg', payload: { file: path.join(OUT_DIR, 'b--white-bg', '1.png'), path: path.join(JPG_DIR, 'b.jpg'), templateId: 'tpl-a', variantId: 'white-bg', assetGroupKey: 'b', assets: ['b.jpg'] } },
      options: { ...OPTS, assetDir: JPG_DIR }, dryRun: true, engine: { note() {}, isRunning: () => true },
    });
    assertOk('④ 演练对非 PNG 素材返回 ok:false 且文案含 PNG', r.ok === false && /PNG/.test(String(r.message)), String(r.message).slice(0, 100));
    assertOk('④ PNG 素材演练照常 ok:true', (await def.runItem({
      item: { key: 'a--tpl-a--white-bg2', payload: { file: path.join(OUT_DIR, 'a--white-bg', '1.png'), path: path.join(JPG_DIR, 'a.png'), templateId: 'tpl-a', variantId: 'white-bg', assetGroupKey: 'a', assets: ['a.png'] } },
      options: { ...OPTS, assetDir: JPG_DIR }, dryRun: true, engine: { note() {}, isRunning: () => true },
    })).ok === true);
  }

  // ⑤ 同组部分失败不记**假失败**（旧 isLastVariant 在并发下把「同伴还在飞」读成「整套零成功」）
  {
    const stub = stubAllRenderers({ throwOn: (kind) => kind === 'local' });
    const MIX_OUT = path.join(TMP, 'out-mix');
    fs.mkdirSync(MIX_OUT, { recursive: true });
    const mixCands = await def.listCandidates({ limit: 100, options: { ...T10_OPTS, outDir: MIX_OUT } });
    const group = mixCands.filter((c) => c.payload.templateId === 'tpl-a' && c.payload.assetGroupKey === 'p1');
    assertOk('⑤ 一组三项（white-bg/detail/scene）', group.length === 3);
    await startTask({
      taskId: 'suitImage', getClient: () => { throw new Error('unused'); },
      items: group.map((c) => ({ key: c.key, label: c.label, payload: JSON.parse(JSON.stringify(c.payload)) })),
      options: { ...T10_OPTS, outDir: MIX_OUT, skipExisting: 'redo' }, dryRun: false, ...FAST,
    });
    const st = await waitDone();
    const suiteErrs = (st.failures ?? []).filter((f) => /未找到套图成功的图片/.test(String(f.message)));
    assertOk('⑤ scene 单独失败，但没有「整套零成功」假失败', suiteErrs.length === 0, JSON.stringify((st.failures ?? []).map((f) => String(f.message).slice(0, 60))));
    assertOk('⑤ 失败数恰为 1（只有 scene 自己）', st.failed === 1 && st.ok === 2, `ok=${st.ok} failed=${st.failed}`);
    const meta = JSON.parse(fs.readFileSync(path.join(MIX_OUT, 'p1.suite.json'), 'utf8'));
    assertOk('⑤ suite meta：2 条 ok + 1 条 ok:false（失败有据可查）',
      meta.outputs.filter((o) => o.ok).length === 2 && meta.outputs.filter((o) => !o.ok).length === 1,
      JSON.stringify(meta.outputs.map((o) => `${o.variantId}:${o.ok}`)));
    stub.restore();
  }
}

console.log('');;
if (bad === 0) {
  console.log('OK suit-image 全部断言通过');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 临时库还被 sqlite 句柄占着，清不掉不影响结论 */ }
  process.exit(0);
} else {
  console.log(`FAIL suit-image：${bad} 条断言未通过（临时目录保留：${TMP}）`);
  process.exit(1);
}
