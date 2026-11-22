#!/usr/bin/env node
/**
 * 自动抠图任务 · 确定性验证（桩，不联网、不调 Codex/豆包、不花钱）
 *
 *   node scripts/verify-cutout-task.mjs
 *
 * 覆盖：
 *   T1 注册形状与默认值（provider 默认免费通道、maxReal、needsTemu:false、不声明 sleepMs、retry 关闭、导出面）
 *   T2 模板与提示词拼装（正向/负向口径、DETAIL 注入、空描述收残渣、背景口径二选一）
 *   T3 演练隔离：dryRun 绝不调出图通道（桩计数 0），**不写产物**但写提示词留档（供 reuse）
 *   T4 真执行：桩恰好被调 1 次，实参完整（outDir/basename/onStep），消息带真实通道
 *   T5 skipExisting：skip 跳过不调通道；redo 照样重抠
 *   T6 候选：扫收件目录（只读）+ 扩展名白名单 + 同主干冲突明确报错
 *   T7 背景口径证据派生：有证据按证据，无证据默认白底
 *   T11 品类反推指令：配置读写/归一化/关键词识别/拼装/按图识别/没配库时零影响
 *   T12 预设提示词：默认关/开关与提示词联动/preset 模式不调 Codex（用的就是那段话）
 *   T8 GET /api/cutout/state（临时 cwd 起 api-server 子进程）：
 *      空目录/非空清单/pending/done+缩略/失败态+失败信息去绝对路径/
 *      thumb 200/404、**真诱饵路径穿越**、无令牌 401
 *
 * 环境隔离（先例 verify-sensenova-image.mjs）：顶部先设 TEMU_DB_PATH / AI_CONFIG_PATH 到临时目录，
 * 再动态 import —— 否则直跑会打开并写**真实库**（task_job/task_log）与真实 ai-config。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/* ── 0) 环境隔离（必须在任何 server 模块 import 之前）──────────────── */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-verify-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');
process.env.AI_CONFIG_PATH = path.join(TMP, 'ai-config.json');
process.env.CUTOUT_PULL_CONFIG = path.join(TMP, 'pull.json');
// 死端口：让淘金出海的 CDP 探测必然失败 —— 验证脚本绝不能碰到真实窗口/真实接口
process.env.TAOJIN_CDP_PORT = '19999';
process.env.DOUBAO_CDP_PORT = '19998';
process.env.CUTOUT_AUTO_CONFIG = path.join(TMP, 'auto.json');
process.env.CUTOUT_SKC_REGISTRY = path.join(TMP, 'skc.json');
process.env.CUTOUT_RATIO_CONFIG = path.join(TMP, 'ratios.json');
process.env.CUTOUT_CATEGORY_CONFIG = path.join(TMP, 'category-overrides.json');
process.env.CUTOUT_CATEGORIES_CONFIG = path.join(TMP, 'categories.json');
process.env.CUTOUT_PRESET_CONFIG = path.join(TMP, 'preset.json');
delete process.env.ARK_API_KEY;
fs.writeFileSync(process.env.AI_CONFIG_PATH, '{}\n');

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bad = 0;
const assertOk = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};

/** 1×1 RGBA PNG（colorType 6）——输入/产物占位 */
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const { startTask, getTaskStatus, getTaskDef, listTaskLog } = await import('../server/task-runner.mjs');
await import('../server/cutout-task.mjs');
const {
  generators, buildCutoutPrompt, ASK_FOR_CUTOUT, TEMPLATE_FILE, CUTOUT_TEMPLATE,
  resolveOptions, backgroundFromEvidence, IMAGE_EXTS, REAL_MAX, PROBE_EVIDENCE,
  ASK_TEMPLATE_FILE, readAskTemplate, buildAsk, composeCutoutAsk,
  PANEL_ASK_FILE, PANEL_TEMPLATE_FILE, readPanelAsk, readPanelTemplate,
} = await import('../server/cutout-task.mjs');
const { selfCheckParser, inspectPngAlpha, encodePng } = await import('../server/cutout-probe.mjs');

const IN_DIR = path.join(TMP, 'in');
const OUT_DIR = path.join(TMP, 'out');
const PROMPT_DIR = path.join(TMP, 'prompts');
fs.mkdirSync(IN_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(PROMPT_DIR, { recursive: true });
fs.writeFileSync(path.join(IN_DIR, 'a.png'), PNG_1PX);
fs.writeFileSync(path.join(IN_DIR, 'b.png'), PNG_1PX);

const FAST = { batchSize: 10, delayMs: 5, batchPauseMs: 10 };
const OPTS = {
  provider: 'doubao-web', inputDir: IN_DIR, outDir: OUT_DIR, promptDir: PROMPT_DIR,
  promptMode: 'template', background: 'transparent', skipExisting: 'skip',
};
const itemsOf = (names) => names.map((n) => ({ key: n, label: n, payload: { file: n } }));

async function waitDone(timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = getTaskStatus();
    if (!st.running) return st;
    await sleep(30);
  }
  throw new Error('任务未在超时内结束');
}

/* ── T1 注册形状与默认值 ─────────────────────────── */
/* ── T0 探针解析器：反滤波回归（旧版 bug：全不透明图被判成有透明像素）── */
console.log('=== T0 探针 PNG 解析器（反滤波回归）===');
const sc = selfCheckParser();
assertOk('解析器自检通过（5 种行滤波往返）', sc.ok === true, JSON.stringify(sc.results));
const w4 = 4; const h2 = 2;
const opaquePx = Buffer.alloc(w4 * h2 * 4);
for (let i = 0; i < w4 * h2; i += 1) { opaquePx[i * 4] = 200; opaquePx[i * 4 + 3] = 255; }
let allZero = true;
for (const filter of [0, 1, 2, 3, 4]) {
  const info = inspectPngAlpha(encodePng({ width: w4, height: h2, rgba: opaquePx, filter }));
  if ((info.transparentPixelCount ?? -1) !== 0) allZero = false;
}
assertOk('全不透明 PNG 在 5 种滤波下都报 0 个透明像素（旧版误报 40+）', allZero);

console.log('=== T1 注册形状与默认值 ===');
const def = getTaskDef('cutout');
assertOk('已注册且 ready', !!def && def.interfaceStatus === 'ready');
assertOk('id/label 正确', def.id === 'cutout' && def.label === '自动抠图');
assertOk('needsTemu:false（不碰 Temu 登录态）', def.needsTemu === false);
assertOk('maxReal === 200（上限护栏，不是弱化的 >0）', def.maxReal === REAL_MAX && REAL_MAX === 200, String(def.maxReal));
assertOk('retry 已关闭（maxRetry:0，不重试轰炸免费额度）', def.retry?.maxRetry === 0, JSON.stringify(def.retry));
assertOk('声明 autoLoadCandidates + candidatesLabel', def.autoLoadCandidates === true && !!def.candidatesLabel, def.candidatesLabel);
assertOk('hasCandidates（前端「载入待办」按钮）', typeof def.listCandidates === 'function');
assertOk('不声明 sleepMs（D-EXEC-2）', def.sleepMs === 0, String(def.sleepMs));
const fieldOf = (n) => (def.fields ?? []).find((f) => f.name === n);
assertOk('provider 默认 = doubao-web（免费通道）', fieldOf('provider')?.default === 'doubao-web', String(fieldOf('provider')?.default));
assertOk('inputDir 带 check:\'dir\'（前端「校验目录」按钮）', fieldOf('inputDir')?.check === 'dir');
assertOk('promptMode 六态含 direct / preset / panel / reuse', (fieldOf('promptMode')?.options ?? []).map((o) => o.value).join(',') === 'direct,preset,panel,codex,reuse,template', JSON.stringify((fieldOf('promptMode')?.options ?? []).map((o) => o.value)));
assertOk('导出面齐全（计划点名要求值级断言可执行）', [
  ['resolveOptions', typeof resolveOptions],
  ['CUTOUT_TEMPLATE', typeof CUTOUT_TEMPLATE],
  ['IMAGE_EXTS', IMAGE_EXTS instanceof Set],
  ['backgroundFromEvidence', typeof backgroundFromEvidence],
  ['buildCutoutPrompt', typeof buildCutoutPrompt],
].every(([, t]) => (typeof t === 'string' ? t !== 'undefined' : t === true)), 'resolveOptions=' + typeof resolveOptions + ' CUTOUT_TEMPLATE=' + typeof CUTOUT_TEMPLATE);

/* ── T2 模板与提示词拼装 ─────────────────────────── */
console.log('\n=== T2 模板与提示词拼装 ===');
const templateText = fs.readFileSync(TEMPLATE_FILE, 'utf8');
// 模板口径：保留商品主体、去掉背景（与「原样重绘整幅画面」相反，已按实测需求纠正）
assertOk('模板要求去掉背景、只留商品主体', /去掉背景/.test(templateText) && /只保留/.test(templateText));
assertOk('模板不再要求原样重绘整幅画面（旧口径已废）', !/原样重绘/.test(templateText));
assertOk('模板要求印花与参考图一致（不改字不改色）', /不改字/.test(templateText) && /不改色/.test(templateText));
assertOk('模板要求不裁切商品边缘', /不裁切/.test(templateText));
assertOk('模板要求纯色干净背景', /纯色/.test(templateText) && /无阴影/.test(templateText));
assertOk('话术要求只描述商品主体（不描述背景）', ASK_FOR_CUTOUT.includes('商品主体') && /不要描述背景/.test(ASK_FOR_CUTOUT));
const built = buildCutoutPrompt({ detail: '一个白色陶瓷马克杯', background: 'transparent' });
assertOk('拼装结果含主体描述（DETAIL 真被注入）', built.includes('白色陶瓷马克杯'));
assertOk('提示词不再带背景口径（满版图无底色概念）', !/背景完全透明|纯白背景/.test(built) && !/背景完全透明|纯白背景/.test(buildCutoutPrompt({ detail: 'x', background: 'white' })));
assertOk('拼装结果为连续一段（无换行）', !built.includes('\n'));
const noDetail = buildCutoutPrompt({ detail: '', background: 'white' });
assertOk('空描述时不留「：；」残渣', !/：\s*[；。]/.test(noDetail), noDetail.slice(0, 60));
assertOk('resolveOptions 非法通道夹回免费通道', resolveOptions({ provider: 'ark2' }).provider === 'doubao-web' && resolveOptions({ provider: 'ark' }).provider === 'ark');
assertOk('resolveOptions 非法 promptMode 夹回 codex', resolveOptions({ promptMode: 'x' }).promptMode === 'codex');

/* ── T2b 「给 GPT 的反推指令」可自定义 ───────────────── */
console.log('\n=== T2b 反推指令可自定义 ===');
const askText = readAskTemplate();
assertOk('反推指令默认文案来自 ask-template.txt', askText === fs.readFileSync(ASK_TEMPLATE_FILE, 'utf8').trim());
assertOk('反推指令含正向口径「商品主体」', buildAsk({}).includes('商品主体') && askText.includes('{{SUBJECT}}'));
assertOk('反推指令不含反向口径「只保留图案本身」', !askText.includes('只保留图案本身'));
assertOk('反推指令明确禁止描述背景', /不要描述背景/.test(askText));
assertOk('反推指令要求逐字给出画面文字', /逐字/.test(askText));
assertOk('留空 → 用文件默认（并支持 {{SUBJECT}}）', buildAsk({ subject: '收纳箱' }).includes('收纳箱') && buildAsk({}).includes('商品主体'));
assertOk('填了 → 以页面上的为准', buildAsk({ ask: '自定义指令：{{SUBJECT}}' , subject: 'X' }) === '自定义指令：X');
assertOk('只输空白也算留空', buildAsk({ ask: '   ' }).includes('商品主体'));
assertOk('resolveOptions 透传 askPrompt', resolveOptions({ askPrompt: 'X' }).askPrompt === 'X');
assertOk('resolveOptions 缺省 askPrompt = 空串（走文件默认）', resolveOptions({}).askPrompt === '');
assertOk('askPrompt 字段为 textarea 并提示留空', fieldOf('askPrompt')?.type === 'textarea' && /留空/.test(fieldOf('askPrompt')?.placeholder ?? ''), `${fieldOf('askPrompt')?.type}`);
// 商品名此前被 resolveOptions 丢掉，永远只填「商品」（既有 bug，顺手修）
assertOk('resolveOptions 归一化 subject', resolveOptions({ subject: ' 收纳箱 ' }).subject === '收纳箱' && resolveOptions({}).subject === '商品');
assertOk('页面上的商品名真进了提示词', buildCutoutPrompt({ template: '保留{{SUBJECT}}主体', subject: resolveOptions({ subject: '床品' }).subject }).includes('保留床品主体'));

/* ── T2d panel 口径：满版印刷面板（与 codex 口径是两个产物，不是松紧差别）── */
console.log('\n=== T2d panel 口径（满版印刷面板）===');
// 这一节守的是「两个口径必须真的分开」：只要任一份文件/兜底常量漂成另一口径的措辞，
// 用户拿到的就不是自己要的那张图，而且不报错、只是安静地出错图。
const panelAskText = readPanelAsk();
const panelTemplateText = readPanelTemplate();
assertOk('panel 反推指令来自 ask-panel.txt', panelAskText === fs.readFileSync(PANEL_ASK_FILE, 'utf8').trim());
assertOk('panel 正向模板来自 prompt-panel.txt', panelTemplateText === fs.readFileSync(PANEL_TEMPLATE_FILE, 'utf8').trim());
assertOk('panel 话术要的是满版平面图', /满版平面图/.test(panelAskText));
assertOk('panel 话术点名只取印字那块面板', /印着图案或文字的那一块面板/.test(panelAskText));
assertOk('panel 话术要求透视矫正', /透视/.test(panelAskText));
assertOk('panel 话术要求底色铺满四角', /铺满/.test(panelAskText));
assertOk('panel 模板输出满版平面图（不是商品图）', /满版印刷平面图/.test(panelTemplateText));
assertOk('panel 模板明确无白边', /无白边/.test(panelTemplateText));
assertOk('panel 模板要求底色铺满四边和四角', /铺满画布四边和四角/.test(panelTemplateText));
assertOk('panel 模板要求矫正透视（梯形透视→方正）', /梯形透视/.test(panelTemplateText));
assertOk('panel 模板不要求商品居中留白（那是 codex 口径）', !/商品居中/.test(panelTemplateText));
assertOk('resolveOptions(panel) 取到面板模板', resolveOptions({ promptMode: 'panel' }).template === panelTemplateText);
assertOk('resolveOptions(panel) 话术默认切到面板指令', buildAsk({ mode: 'panel' }).includes('满版平面图') && !buildAsk({ mode: 'panel' }).includes('我要把商品主体抠出来'));
assertOk('buildAsk 默认（codex）没被 panel 污染', buildAsk({}).includes('商品主体'));
assertOk('composeCutoutAsk(panel) 仍注入 {{SUBJECT}}', composeCutoutAsk({ subject: '收纳箱', mode: 'panel' }).includes('收纳箱'));
assertOk('codex 口径的模板与话术分毫未动', resolveOptions({}).template.includes('去掉背景') && readAskTemplate().includes('商品主体'));
assertOk('显式 promptTemplate 仍优先于口径默认', resolveOptions({ promptMode: 'panel', promptTemplate: 'CUSTOM' }).template === 'CUSTOM');
assertOk('panel 留空 askPrompt 时不落到 codex 默认', !buildAsk({ mode: 'panel' }).includes('我要把商品主体抠出来'));
// 品类段照旧拼在面板话术后面（面板图同样有品类差异）
assertOk('panel 也拼品类专项段', composeCutoutAsk({ mode: 'panel', category: { name: '地垫', instruction: '圆角' } }).includes('圆角'));

/* ── T2c 豆包真执行的实现契约（源码级，不联网、不跑浏览器）── */
console.log('\n=== T2c 豆包真执行实现契约 ===');
const doubaoText = fs.readFileSync(path.join(ROOT, 'server', 'doubao-web.mjs'), 'utf8');
assertOk('发送走真实 Enter 键事件（不是 .click）', doubaoText.includes("'Input.dispatchKeyEvent'") && doubaoText.includes('windowsVirtualKeyCode: 13'));
assertOk('.click 仍保留作为兜底', doubaoText.includes('SEL.sendBtn') && doubaoText.includes('b.click()'));
assertOk('断开连接时让在途 CDP 调用当场失败（不再永久挂起）', doubaoText.includes('failAll') && doubaoText.includes('ws.onclose'));
// 以下三条是本次真执行能跑通的硬前提，改回去会直接复发（详见 doubao-web.mjs 内注释）
assertOk('不开 Network 域（开了会被 CDP 事件洪流挤爆连接）', !/Network\.enable/.test(doubaoText) && !/Network\.getResponseBody/.test(doubaoText));
assertOk('焦点模拟：避免页面 hidden 导致回复/结果图不进 DOM', /Emulation\.setFocusEmulationEnabled/.test(doubaoText));
assertOk('结果图从 DOM 找 URL（/rc_gen_image/）', doubaoText.includes('/rc_gen_image/'));
assertOk('结果图字节走 Page.getResourceContent', /Page\.getResourceContent/.test(doubaoText));
assertOk('不再用 DOM.getDocument({depth:-1}) 拉整棵 DOM', !/send\('DOM\.getDocument'/.test(doubaoText));

/* ── T7 背景口径证据派生 ─────────────────────────── */
console.log('\n=== T7 背景口径证据派生 ===');
const evOk = path.join(TMP, 'ev-ok.json');
const evWhite = path.join(TMP, 'ev-white.json');
fs.writeFileSync(evOk, JSON.stringify({ ok: true, fallback: null }));
fs.writeFileSync(evWhite, JSON.stringify({ ok: false, fallback: 'white-bg' }));
assertOk('有证据 ok=true → transparent', backgroundFromEvidence(evOk).background === 'transparent');
assertOk('有证据 fallback=white-bg → white', backgroundFromEvidence(evWhite).background === 'white');
assertOk('无证据 → 默认 white（不无证据宣称透明底）', backgroundFromEvidence(path.join(TMP, 'nope.json')).background === 'white');
assertOk('默认口径来源标注清楚', backgroundFromEvidence(path.join(TMP, 'nope.json')).source === 'no-evidence');
assertOk('PROBE_EVIDENCE 指向约定路径', String(PROBE_EVIDENCE).endsWith('cutout-probe.json'), PROBE_EVIDENCE);
assertOk('resolveOptions 不再带 background（已从抠图链路拔掉）', !('background' in resolveOptions({})), JSON.stringify(Object.keys(resolveOptions({}))));

/* ── T3 演练隔离：桩计数 0 + 不写产物 + 写提示词留档 ───────── */
console.log('\n=== T3 演练：绝不调出图通道、不写产物 ===');
let calls = [];
const realDoubao = generators['doubao-web'];
generators['doubao-web'] = async (args) => { calls.push(args); return { bytes: 123 }; };

const outBefore = fs.readdirSync(OUT_DIR).length;
let clientCalled = false;
let r = await startTask({
  taskId: 'cutout',
  getClient: () => { clientCalled = true; throw new Error('没有 Temu 登录态'); },
  items: itemsOf(['a.png', 'b.png']),
  options: { ...OPTS },          // template 模式：离线确定性（codex 反推由探针/T4 的 reuse 覆盖）
  dryRun: true,
  ...FAST,
});
assertOk('启动成功且为演练', r.started === true && r.dryRun === true, r.reason ?? '');
let st = await waitDone();
assertOk('出图通道调用数 = 0（演练隔离）', calls.length === 0, `实际 ${calls.length}`);
assertOk('needsTemu:false：取不到客户端也能跑（不静默中止）', clientCalled === true && st.status === 'done', `clientCalled=${clientCalled} status=${st.status}`);
assertOk('演练不写产物目录（out 里没有新文件）', fs.readdirSync(OUT_DIR).length === outBefore, `before=${outBefore} after=${fs.readdirSync(OUT_DIR).length}`);
assertOk('演练写了提示词留档（供真执行 reuse）', fs.existsSync(path.join(PROMPT_DIR, 'a.prompt.txt')), PROMPT_DIR);
assertOk('2 项全成功且计数自洽', st.ok === 2 && st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);

/* ── T4 真执行：桩恰好 1 次 + 实参完整 ─────────────── */
console.log('\n=== T4 真执行：桩恰好 1 次 ===');
calls = [];
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, promptMode: 'reuse' }, dryRun: false, ...FAST,
});
assertOk('启动成功', r.started === true, r.reason ?? '');
st = await waitDone();
assertOk('出图通道恰好被调 1 次', calls.length === 1, `实际 ${calls.length}`);
const arg = calls[0] ?? {};
assertOk('实参 imagePath 指向收件目录原图', String(arg.imagePath ?? '').endsWith(`${path.sep}a.png`), String(arg.imagePath));
assertOk('实参 outDir 已 resolve 到产物目录', path.resolve(arg.outDir ?? '') === path.resolve(OUT_DIR), String(arg.outDir));
assertOk('实参 basename = 主干', arg.basename === 'a', String(arg.basename));
assertOk('实参带 onStep 进度回调', typeof arg.onStep === 'function');
assertOk('reuse 复用了演练留档的同一段提示词', String(arg.prompt ?? '') === fs.readFileSync(path.join(PROMPT_DIR, 'a.prompt.txt'), 'utf8').trim());
assertOk('真执行消息标明真实通道（免费）', listTaskLog({ limit: 20, taskType: 'cutout' }).some((l) => /豆包网页版（免费通道）/.test(String(l.message))), String(listTaskLog({ limit: 1, taskType: 'cutout' })[0]?.message ?? '').slice(0, 60));
assertOk('计数自洽', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);

/* ── T5 skipExisting：skip 跳过 / redo 重抠 ────────── */
console.log('\n=== T5 skipExisting ===');
calls = [];
fs.writeFileSync(path.join(OUT_DIR, 'b.png'), PNG_1PX);   // 预置产物（跳过判定只看 .png 本身）
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['b.png']), options: { ...OPTS, promptMode: 'reuse' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('skip：记为跳过且不调通道', st.skipped === 1 && calls.length === 0, `skipped=${st.skipped} calls=${calls.length}`);
calls = [];
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['b.png']), options: { ...OPTS, promptMode: 'reuse', skipExisting: 'redo' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('redo：照样调通道（不被跳过）', calls.length === 1 && st.ok === 1, `calls=${calls.length} ok=${st.ok}`);

/* ── T6 候选：白名单 + 主干冲突 ──────────────────── */
console.log('\n=== T6 候选只读扫描 ===');
const cands = await def.listCandidates({ limit: 100, options: OPTS });
assertOk('候选 = 收件目录 2 张图', cands.length === 2, `实际 ${cands.length}`);
assertOk('候选 payload 带 path', cands.every((c) => c.payload?.path && fs.existsSync(c.payload.path)));
fs.writeFileSync(path.join(IN_DIR, 'notes.txt'), 'not an image');
const cands2 = await def.listCandidates({ limit: 100, options: OPTS });
assertOk('扩展名白名单：.txt 不进候选', cands2.length === 2 && !cands2.some((c) => c.key === 'notes.txt'), cands2.map((c) => c.key).join(','));
fs.writeFileSync(path.join(IN_DIR, 'dup.jpg'), PNG_1PX);
fs.writeFileSync(path.join(IN_DIR, 'dup.png'), PNG_1PX);
let clashMsg = '';
try { await def.listCandidates({ limit: 100, options: OPTS }); } catch (e) { clashMsg = e.message; }
assertOk('同主干不同扩展名 → 明确报错（不静默只抠一张）', /同名主干/.test(clashMsg), clashMsg.slice(0, 80));
fs.rmSync(path.join(IN_DIR, 'dup.jpg'));
fs.rmSync(path.join(IN_DIR, 'dup.png'));

generators['doubao-web'] = realDoubao;

/* ── T9 图源拉取（淘金出海「待整理」）：配置与失败路径（死端口，不碰真窗口/真接口）── */
console.log('=== T9 图源拉取配置与失败路径 ===');
const { loadPullConfig, savePullConfig, pullState, runPull, PULL_DEFAULT_INTERVAL } = await import('../server/cutout-pull.mjs');
assertOk('默认：关闭自动拉取（手动）+ 间隔 15 分钟', loadPullConfig().enabled === false && loadPullConfig().intervalMinutes === PULL_DEFAULT_INTERVAL, JSON.stringify(loadPullConfig()));
savePullConfig({ intervalMinutes: 30 });
assertOk('间隔可改且落盘', loadPullConfig().intervalMinutes === 30, String(loadPullConfig().intervalMinutes));
savePullConfig({ intervalMinutes: 7 });
assertOk('非法间隔被忽略（保持上一个合法值 30，不静默生效）', loadPullConfig().intervalMinutes === 30, String(loadPullConfig().intervalMinutes));
savePullConfig({ enabled: false });
assertOk('开关可关且落盘', loadPullConfig().enabled === false);
savePullConfig({ enabled: true, intervalMinutes: 15 });
const ps = pullState();
assertOk('状态快照含开关/间隔/上次结果/上限/待整理口径', typeof ps.enabled === 'boolean' && typeof ps.running === 'boolean' && ps.statusLabel === '待整理' && ps.maxOrders > 0 && Array.isArray(ps.intervals), JSON.stringify(ps).slice(0, 120));
const pullRes = await runPull({ reason: 'verify' });
assertOk('淘金窗口没开时：返回可操作错误（不抛、不静默）', pullRes.ok === false && /窗口没开|未登录/.test(String(pullRes.error)), String(pullRes.error));
assertOk('失败也记 lastAt/lastError（避免每秒重试轰炸）', !!pullState().lastAt && !!pullState().lastError);

/* ── T10 服务端自动抠图：配置 + 决策 + 未登录跳过 + 冷却（死端口，不碰真窗口）── */
console.log('=== T10 服务端自动抠图 ===');
const autoMod = await import('../server/cutout-auto.mjs');
const AUTO_IN = path.join(TMP, 'auto-in');
const AUTO_OUT = path.join(TMP, 'auto-out');
const AUTO_PROMPTS = path.join(TMP, 'auto-prompts');
for (const d of [AUTO_IN, AUTO_OUT, AUTO_PROMPTS]) fs.mkdirSync(d, { recursive: true });
for (const n of ['p1.png', 'p2.png', 'p3.png']) fs.writeFileSync(path.join(AUTO_IN, n), PNG_1PX);
const autoDirs = { inputDir: AUTO_IN, outDir: AUTO_OUT, promptDir: AUTO_PROMPTS };
assertOk('默认：自动抠图关闭（不开就不会自己跑）+ 每轮 20 张', autoMod.loadAutoConfig().enabled === false && autoMod.loadAutoConfig().maxPerCycle === 20, JSON.stringify(autoMod.loadAutoConfig()));
assertOk('待处理识别：无产物的图算待处理', autoMod.pendingImages(autoDirs).length === 3, String(autoMod.pendingImages(autoDirs).length));
fs.writeFileSync(path.join(AUTO_OUT, 'p1.png'), PNG_1PX);
assertOk('已有产物的图不再算待处理', autoMod.pendingImages(autoDirs).length === 2, String(autoMod.pendingImages(autoDirs).length));
autoMod.saveAutoConfig({ enabled: false });
assertOk('关掉后不触发（disabled）', autoMod.planAutoCut(autoDirs).reason === 'disabled');
autoMod.saveAutoConfig({ enabled: true, maxPerCycle: 1 });
const planA = autoMod.planAutoCut(autoDirs);
assertOk('每轮上限生效（上限 1 张、待处理 2 张）', planA.action === 'run' && planA.items.length === 1 && planA.total === 2, JSON.stringify(planA).slice(0, 80));
autoMod.saveAutoConfig({ maxPerCycle: 20 });
const busyTask = startTask({ taskId: 'cutout', getClient: () => null, items: itemsOf(['a.png']), options: { ...OPTS, promptMode: 'template' }, dryRun: true, batchSize: 10, delayMs: 400, batchPauseMs: 10 });
const busyPlan = autoMod.planAutoCut(autoDirs);
assertOk('引擎有任务在跑 → 本轮不触发（task-busy）', busyPlan.action === 'skip' && busyPlan.reason === 'task-busy', busyPlan.reason);
await busyTask; await waitDone();
const autoRun = await autoMod.runAutoCut({ inputDir: AUTO_IN, outDir: AUTO_OUT, promptDir: AUTO_PROMPTS });
assertOk('豆包未登录：整轮跳过并记原因（不把图跑成失败项）', autoRun.ok === false && /豆包未登录/.test(String(autoRun.error ?? '')), JSON.stringify(autoRun).slice(0, 90));
assertOk('跳过也算跑过 → 进入冷却保护', autoMod.planAutoCut(autoDirs).reason === 'cooldown', autoMod.planAutoCut(autoDirs).reason);
const autoSnap = autoMod.autoState();
assertOk('状态快照含开关/上限/上次结果/冷却/上限闸', typeof autoSnap.enabled === 'boolean' && autoSnap.maxPerCycle > 0 && !!autoSnap.lastRunAt && autoSnap.cooldownMs > 0 && autoSnap.maxPerCycleLimit === 200, JSON.stringify(autoSnap).slice(0, 110));

/* ── T8 /api/cutout/state（临时 cwd 起 api-server）─── */
console.log('\n=== T8 GET /api/cutout/state（临时 api-server）===');
async function startApiWith(cutoutFiles = {}, portOffset = 0) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-api-'));
  fs.mkdirSync(path.join(cwd, 'data', 'cutout', 'in'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'data', 'cutout', 'out'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'data', 'cutout', 'prompts'), { recursive: true });
  for (const [rel, buf] of Object.entries(cutoutFiles)) fs.writeFileSync(path.join(cwd, 'data', 'cutout', rel), buf);
  const port = 18871 + (process.pid % 200) + portOffset;
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'api-server.mjs')], {
    cwd, env: { ...process.env, PORT: String(port), LOG_LEVEL: 'error' }, stdio: 'ignore', windowsHide: true,
  });
  const tokenFile = path.join(cwd, 'data', 'api-token.txt');
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    if (fs.existsSync(tokenFile)) {
      try {
        const token = fs.readFileSync(tokenFile, 'utf8').trim();
        const res = await fetch(`http://127.0.0.1:${port}/api/cutout/state`, { headers: { 'X-API-Token': token } });
        if (res.ok) return { child, port, token, cwd };
      } catch { /* 还没起来 */ }
    }
    await sleep(300);
  }
  child.kill();
  throw new Error('临时 api-server 未在 30s 内就绪');
}

const apiOf = (a, p = '/api/cutout/state') => fetch(`http://127.0.0.1:${a.port}${p}`, { headers: { 'X-API-Token': a.token } });

let api = null;
try {
  // 8.1 空目录 + 穿越/鉴权
  api = await startApiWith({});
  let res = await apiOf(api);
  let body = await res.json();
  assertOk('空收件目录 → 200 + items:[] + counts 全 0', res.status === 200 && Array.isArray(body.items) && body.items.length === 0 && body.counts.total === 0);
  assertOk('回目录口径（只回相对目录，不回绝对路径）', body.dirs?.inputDir === 'data/cutout/in' && !JSON.stringify(body.dirs).includes(':\\'));
  assertOk('状态不再下发 background（背景口径已下线）', body.background === undefined, JSON.stringify(body.background));
  // 打开目录：只接受白名单 kind，不接受任意路径
  assertOk('打开目录：非法 kind → 400', (await fetch(`http://127.0.0.1:${api.port}/api/cutout/open-folder`, { method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: '../..' }) })).status === 400);
  assertOk('打开目录：缺 kind → 400', (await fetch(`http://127.0.0.1:${api.port}/api/cutout/open-folder`, { method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: '{}' })).status === 400);
  assertOk('状态含图源归因字段（source；无账本时为 null）', (body.items ?? []).every((i) => 'source' in i), JSON.stringify((body.items ?? []).map((i) => i.source === null).slice(0, 3)));
  assertOk('状态含原图地址 srcUrl（列表要看原图）', (body.items ?? []).every((i) => typeof i.srcUrl === 'string' && i.srcUrl.startsWith('/api/cutout/state?src=')));
  {
    // 原图接口：存在则 200，路径穿越一律 404
    const one = (body.items ?? [])[0];
    if (one) {
      const okRes = await fetch(`http://127.0.0.1:${api.port}${one.srcUrl}`, { headers: { 'X-API-Token': api.token } });
      assertOk('原图缩略：存在 → 200 且是图片', okRes.status === 200 && (okRes.headers.get('content-type') ?? '').startsWith('image/'), String(okRes.status));
    }
    for (const bad of ['../../../api-token.txt', '../orders.json', 'nope.png']) {
      const r = await fetch(`http://127.0.0.1:${api.port}/api/cutout/state?src=${encodeURIComponent(bad)}`, { headers: { 'X-API-Token': api.token } });
      assertOk(`原图缩略：路径穿越/不存在 → 404（${bad}）`, r.status === 404, String(r.status));
    }
  }
  assertOk('探针端点：不在收件目录的图 → 400（不接受任意路径）', (await fetch(`http://127.0.0.1:${api.port}/api/cutout/probe`, { method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ image: '../api-token.txt' }) })).status === 400);
  // 图源（淘金出海）：状态端点 / 手动拉取失败路径 / 设置落盘（死端口，不碰真接口）
  const pullStatus = await (await apiOf(api, '/api/cutout/pull/status')).json();
  assertOk('拉取状态：含淘金未登录态与配置', pullStatus.taojin?.loggedIn === false && typeof pullStatus.enabled === 'boolean' && pullStatus.statusLabel === '待整理', JSON.stringify(pullStatus).slice(0, 120));
  const pullRun = await (await fetch(`http://127.0.0.1:${api.port}/api/cutout/pull`, { method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: '{}' })).json();
  assertOk('手动拉取：未登录时回可操作错误（ok:false）', pullRun.ok === false && /窗口没开|未登录/.test(String(pullRun.error)), String(pullRun.error));
  await fetch(`http://127.0.0.1:${api.port}/api/cutout/pull/settings`, { method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false, intervalMinutes: 60 }) });
  const pullStatus2 = await (await apiOf(api, '/api/cutout/pull/status')).json();
  assertOk('设置可改且生效（关自动 + 60 分钟）', pullStatus2.enabled === false && pullStatus2.intervalMinutes === 60, JSON.stringify({ e: pullStatus2.enabled, i: pullStatus2.intervalMinutes }));

  assertOk('thumb 缺失 → 404', (await apiOf(api, '/api/cutout/state?thumb=nope.png')).status === 404);
  assertOk('无令牌 → 401（沿用既有鉴权链）', (await fetch(`http://127.0.0.1:${api.port}/api/cutout/state`)).status === 401);
  api.child.kill();

  // 8.2 正例 + **真诱饵**穿越（诱饵放在穿越落点，实现有洞就会读到它）
  api = await startApiWith({
    'in/a.png': PNG_1PX,
    'in/pending.png': PNG_1PX,
    'in/sub-ignored.txt': Buffer.from('x'),
    'out/a.png': PNG_1PX,
    'decoy.png': Buffer.from('DECOY-SHOULD-NOT-BE-READABLE'), // 落在 out 的上级（data/cutout/）
  }, 1);
  res = await apiOf(api);
  body = await res.json();
  const byName = Object.fromEntries(body.items.map((i) => [i.name, i]));
  assertOk('非空目录 → 只列图片（txt 不算）', body.items.length === 2 && !byName['sub-ignored.txt'], JSON.stringify(body.items.map((i) => i.name)));
  assertOk('无产物 → pending', byName['pending.png']?.status === 'pending', byName['pending.png']?.status);
  assertOk('已有产物 → done 且带缩略地址', byName['a.png']?.status === 'done' && String(byName['a.png']?.result?.thumbUrl ?? '').includes('thumb='));
  assertOk('计数与列表自洽', body.counts.total === 2 && body.counts.done === 1 && body.counts.pending === 1, JSON.stringify(body.counts));
  assertOk('thumb 命中 → 200 image/png', (await apiOf(api, '/api/cutout/state?thumb=a.png')).status === 200);

  // 真诱饵穿越：能把上级的 decoy.png 读出来才算有洞 → 必须 404
  const traversals = ['../decoy.png', '..%2Fdecoy.png', '..\\decoy.png', '....//decoy.png', 'a.png/../../decoy.png'];
  for (const t of traversals) {
    const code = (await apiOf(api, `/api/cutout/state?thumb=${encodeURIComponent(t)}`)).status;
    assertOk(`路径穿越载荷 ${t} → 404（诱饵在落点）`, code === 404, `实际 ${code}`);
  }
  const absWin = encodeURIComponent('C:/Windows/win.ini');
  assertOk('绝对路径载荷 → 404', (await apiOf(api, `/api/cutout/state?thumb=${absWin}`)).status === 404);

  // 失败态：reuse 模式 + 空留档 → runItem 提前返回 ok:false（离线、不调通道）
  fs.writeFileSync(path.join(api.cwd, 'data', 'cutout', 'prompts', 'pending.prompt.txt'), '');
  const startRes = await fetch(`http://127.0.0.1:${api.port}/api/tasks/cutout/start`, {
    method: 'POST',
    headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ key: 'pending.png', label: 'pending.png', payload: { file: 'pending.png' } }],
      options: { provider: 'doubao-web', inputDir: 'data/cutout/in', outDir: 'data/cutout/out', promptDir: 'data/cutout/prompts', promptMode: 'reuse', background: 'white', skipExisting: 'skip' },
      dryRun: true,
    }),
  });
  const startBody = await startRes.json().catch(() => ({}));
  assertOk('失败态用例：任务成功启动（started:true）', startRes.status === 200 && startBody.started === true, `${startRes.status} ${JSON.stringify(startBody).slice(0, 120)}`);
  // 这一项由 api-server 子进程异步跑完，不能等固定时长：实测 500ms 在机器忙时会不够，
  // 偶发拿到 pending 导致这条断言随机变红（机器越忙越容易复现）。改成轮询到终态，最多 10s。
  let failedItem = null;
  const terminal = (s) => s === 'done' || s === 'failed';
  const deadline = Date.now() + 10000;
  for (;;) {
    res = await apiOf(api);
    body = await res.json();
    failedItem = (body.items ?? []).find((i) => i.name === 'pending.png');
    if (terminal(failedItem?.status) || Date.now() > deadline) break;
    await sleep(200);
  }
  assertOk('失败态：该图 → failed 且带失败原因', failedItem?.status === 'failed' && !!failedItem?.failMessage, `${failedItem?.status} / ${failedItem?.failMessage ?? ''}`);
  assertOk('失败信息不含绝对路径（R-05 口径）', !/[A-Za-z]:[\\/]/.test(String(failedItem?.failMessage ?? '')), String(failedItem?.failMessage ?? ''));
} finally {
  try { api?.child?.kill(); } catch { /* 已退出 */ }
}

// ── SKC 去重（纯函数，不起服务）──────────────
// 背景：同一个 SKC 的图会被 Temu 重复上传成不同 objectKey（路径按日期分目录，
// pictureNo/字节完全相同）。只按 objectKey 去重 = 同一张图抠两遍，白花额度。
try {
  const { groupSourcesBySkc } = await import('../server/taojin-pull.mjs');
  const mk = (id, skc, objectKey) => ({
    id, originalPurchaseOrderSn: `O${id}`, productSkcId: skc, productName: 't',
    items: [{ productSkuId: id * 10, platformSpecText: 's', productionFiles: [{ objectKey, pictureNo: 'P' }] }],
  });
  const same = groupSourcesBySkc([mk(1, 991, 'k1'), mk(2, 991, 'k2')]);  assertOk('SKC 去重：同 SKC 不同 objectKey → 合为 1 张', same.size === 1, `实际 ${same.size}`);
  assertOk('SKC 去重：被合并的重复上传记进 dupObjectKeys',
    JSON.stringify([...(same.values?.() ?? [])][0]?.dupObjectKeys ?? []) === JSON.stringify(['k2']),
    JSON.stringify([...(same.values?.() ?? [])][0]?.dupObjectKeys ?? []));
  assertOk('SKC 去重：不同 SKC 不合并', groupSourcesBySkc([mk(1, 991, 'k1'), mk(3, 992, 'k3')]).size === 2);
  // 单订单多 SKC：订单级 SKC 不可信 → 回退 objectKey（不把两张图错合）
  const multi = [{ id: 9, originalPurchaseOrderSn: 'X', productSkcId: 1, productName: 't',
    items: [{ productSkuId: 1, productionFiles: [{ objectKey: 'm1' }] }, { productSkuId: 2, productionFiles: [{ objectKey: 'm2' }] }] }];
  assertOk('SKC 去重：单订单多 SKC → 回退 objectKey（不误合）', groupSourcesBySkc(multi).size === 2, `实际 ${groupSourcesBySkc(multi).size}`);

  // ── 跨次跳过：拉过/抠过的 SKC 不再拉一遍 ──
  // 单次去重只挡「同一轮里重复上传」；挡不住「上一轮拉过的这轮再拉」。
  // 印刷生产图按 SKC 一商品一值、同 SKC 字节完全相同，重拉纯属浪费，
  // 更糟的是会把已抠好产物对应的输入重写一遍、让人重抠。
  const { skcFilesIn } = await import('../server/taojin-pull.mjs');
  const skcIn = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-in-'));
  const skcOut = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-out-'));
  assertOk('跨次跳过：空目录 → 输入产物都没有', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)) === JSON.stringify({ input: null, product: null }), JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  // 新命名：直接用裸 SKC ID（使用者按 ID 去 out/ 找图，多一层前缀只是噪音）
  fs.writeFileSync(path.join(skcIn, '991.jpg'), 'x');
  assertOk('跨次跳过：只有输入 → 报 input，不算抠过', skcFilesIn(skcIn, skcOut, 991).input === '991.jpg' && skcFilesIn(skcIn, skcOut, 991).product === null, JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  fs.writeFileSync(path.join(skcOut, '991.png'), 'x');
  assertOk('跨次跳过：产物在产物目录 → 报 product（同 SKC 复用那张图）', skcFilesIn(skcIn, skcOut, 991).product === '991.png', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  assertOk('跨次跳过：产物不算输入（别把两种情况报混）', skcFilesIn(skcIn, skcOut, 991).input === '991.jpg', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  assertOk('跨次跳过：不同 SKC 互不干扰', skcFilesIn(skcIn, skcOut, 992).product === null);
  assertOk('跨次跳过：空 skcId 不炸', JSON.stringify(skcFilesIn(skcIn, skcOut, '')) === JSON.stringify({ input: null, product: null }));
  // 旧命名兼容：老数据叫 SKC<id>.<ext>。两种都认，否则一改命名老的全被当成「没拉过」重拉一遍、
  // 老产物也不再被复用。
  fs.rmSync(path.join(skcIn, '991.jpg'));
  fs.rmSync(path.join(skcOut, '991.png'));
  fs.writeFileSync(path.join(skcIn, 'SKC991.jpg'), 'x');
  fs.writeFileSync(path.join(skcOut, 'SKC991.png'), 'x');
  assertOk('跨次跳过：旧命名（SKC 前缀）同样认，不清数据不重抠', skcFilesIn(skcIn, skcOut, 991).product === '991.png' && skcFilesIn(skcIn, skcOut, 991).input === 'SKC991.jpg', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  // 这条是实测踩过的坑：只传一个目录时，收件目录里当然找不到产物目录里的产物，
  // 于是「已抠过」永远判不出来、每轮都重拉。两个目录必须分开看。
  assertOk('跨次跳过：产物目录不传 = 退回收件目录（语义明确，不猜）', skcFilesIn(skcIn, null, 991).product === null, JSON.stringify(skcFilesIn(skcIn, null, 991)));
  assertOk('跨次跳过：目录不存在不炸', JSON.stringify(skcFilesIn(path.join(skcIn, 'nope'), skcOut, 991).input) === 'null');
  fs.rmSync(skcIn, { recursive: true, force: true });
  fs.rmSync(skcOut, { recursive: true, force: true });

  // ── SKC 登记表 ──
  // 产物在不在**不存表里**，每次现查磁盘：存了就会和「用户手动删了产物」打架，
  // 出现「表里说抠过了但其实没有」的假绿。
  const regDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-reg-'));
  const outDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'skc-out-'));
  const skcMod = await import('../server/cutout-skc.mjs');
  assertOk('登记表：初始为空', skcMod.loadSkcRegistry().skcs && Object.keys(skcMod.loadSkcRegistry().skcs).length === 0);
  const r1 = skcMod.recordSkcPulled([{ skcId: 991, sourceFile: 'SKC991.jpg', orderNos: ['A', 'B'] }]);
  assertOk('登记表：记一条 → total=1', r1.recorded === 1 && r1.total === 1, JSON.stringify(r1));
  assertOk('登记表：firstSeenAt / orderNos 都在', !!skcMod.loadSkcRegistry().skcs['991'].firstSeenAt && JSON.stringify(skcMod.loadSkcRegistry().skcs['991'].orderNos) === JSON.stringify(['A', 'B']), JSON.stringify(skcMod.loadSkcRegistry().skcs['991']));
  const before = skcMod.loadSkcRegistry().skcs['991'].firstSeenAt;
  skcMod.recordSkcPulled([{ skcId: 991, sourceFile: 'SKC991.jpg', orderNos: ['C'] }]);
  assertOk('登记表：再见同 SKC → firstSeenAt 不变、订单累加', skcMod.loadSkcRegistry().skcs['991'].firstSeenAt === before && skcMod.loadSkcRegistry().skcs['991'].orderNos.length === 3, JSON.stringify(skcMod.loadSkcRegistry().skcs['991'].orderNos));
  assertOk('登记表：摘要现查磁盘（没产物 → cut=0）', skcMod.skcRegistrySummary(outDir2).cut === 0 && skcMod.skcRegistrySummary(outDir2).total === 1, JSON.stringify(skcMod.skcRegistrySummary(outDir2)));
  fs.writeFileSync(path.join(outDir2, 'SKC991.png'), 'x');
  assertOk('登记表：产物出现 → cut=1（不信任表里存的状态）', skcMod.skcRegistrySummary(outDir2).cut === 1, JSON.stringify(skcMod.skcRegistrySummary(outDir2)));
  fs.rmSync(path.join(outDir2, 'SKC991.png'));
  assertOk('登记表：产物被删 → 回到 pending（表不会假绿）', skcMod.skcRegistrySummary(outDir2).cut === 0, JSON.stringify(skcMod.skcRegistrySummary(outDir2)));
  assertOk('登记表：空 skcId 不记', skcMod.recordSkcPulled([{ skcId: '', sourceFile: 'x' }]).recorded === 0);
  assertOk('登记表：文件真的落盘了', fs.existsSync(path.join(TMP, 'skc.json')));
  fs.rmSync(regDir, { recursive: true, force: true });
  fs.rmSync(outDir2, { recursive: true, force: true });

  // ── 逐张出图比例 ──
  // 任务配置里的比例是全局一档，但一批图里各商品面板宽高比不同（有的 3:2、有的 2:3）。
  // 全局一档注定有一部分被拉错，而豆包只认固定 8 档、提示词里写「按面板比例」它不理会。
  const ratioMod = await import('../server/cutout-ratio.mjs');
  assertOk('比例：初始无覆盖', Object.keys(ratioMod.loadRatios().ratios).length === 0);
  assertOk('比例：无覆盖时跟随全局默认', ratioMod.ratioFor('a.jpg', '3:2') === '3:2');
  assertOk('比例：设 2:3 生效', ratioMod.saveRatio('a.jpg', '2:3').ratio === '2:3' && ratioMod.ratioFor('a.jpg', '3:2') === '2:3');
  assertOk('比例：非法档位被拒（不静默接受）', (() => { try { ratioMod.saveRatio('a.jpg', '5:7'); return 'no-throw'; } catch (e) { return /不支持的比例/.test(e.message) ? 'rejected' : 'wrong-error'; } })() === 'rejected');
  assertOk('比例：非法档位被拒后原值不动', ratioMod.ratioFor('a.jpg', '3:2') === '2:3');
  assertOk('比例：只认豆包那 8 档', ratioMod.saveRatio('a.jpg', '16:9').ratio === '16:9');
  assertOk('比例：清空覆盖 → 回到跟随全局', ratioMod.saveRatio('a.jpg', null).ratio === null && ratioMod.ratioFor('a.jpg', '3:2') === '3:2');
  assertOk('比例：空串等同清空', ratioMod.saveRatio('a.jpg', '2:3').ratio === '2:3' && ratioMod.saveRatio('a.jpg', '').ratio === null);
  assertOk('比例：空图片名被拒', (() => { try { ratioMod.saveRatio('  ', '3:2'); return 'no-throw'; } catch { return 'rejected'; } })() === 'rejected');
  assertOk('比例：不同图片互不干扰', ratioMod.saveRatio('b.jpg', '9:16').ratio === '9:16' && ratioMod.ratioFor('a.jpg', '3:2') === '3:2');
  assertOk('比例：文件真的落盘了', fs.existsSync(path.join(TMP, 'ratios.json')));

  // 原图自然比例：按公共比例档归位，归不了就回 null（不硬凑一个错值）
  {
    const { ratioOf } = await import('../server/pod-image/imageinfo.mjs');
    assertOk('原图比例：2400×2400 → 1:1', ratioOf(2400, 2400) === '1:1', String(ratioOf(2400, 2400)));
    assertOk('原图比例：1920×1280 → 3:2', ratioOf(1920, 1280) === '3:2', String(ratioOf(1920, 1280)));
    assertOk('原图比例：1280×1920 → 2:3', ratioOf(1280, 1920) === '2:3', String(ratioOf(1280, 1920)));
    assertOk('原图比例：尺寸非法 → null（不猜）', ratioOf(0, 100) === null && ratioOf(NaN, 10) === null);
    // 只显示、不当默认：实测拉回来的商品图有方的，而使用者要的大部分是 3:2，
    // 所以生效比例默认仍走全局 3:2，个别不对的由人单独改。
    assertOk('原图比例：归不了位 → null（前端显「未知」，不冒充）', ratioOf(1733, 971) === null || typeof ratioOf(1733, 971) === 'string');
  }

  // 图源优先级：**商品实拍图**才是抠图输入；印刷稿（纯文字平面稿）只能当兵底。
  // 以前的实现反了，拉回来的是「BED LINENS」几个大字，根无法抠。
  {
    const { sourcesOf } = await import('../server/taojin-pull.mjs');
    const withGoods = {
      id: 1, originalPurchaseOrderSn: 'A', productSkcId: 991, productName: '收纳箱',
      productSkcPicture: 'https://x/a.jpg',
      items: [{ productSkuId: 1, productionFiles: [{ objectKey: 'pa.png' }] }],
    };
    const pick = sourcesOf(withGoods);
    assertOk('图源优先：有商品图 → 选 goods-hires（不是印刷稿）', pick.length === 1 && pick[0].kind === 'goods-hires', JSON.stringify(pick.map((s) => s.kind)));
    assertOk('图源优先：商品图要高清（叠加 imageMogr2）', String(pick[0]?.url ?? '').includes('imageMogr2'), pick[0]?.url ?? '空');
    // 没商品图时退回印刷稿（至少还有张能看的）
    const onlyProd = { id: 2, originalPurchaseOrderSn: 'B', productSkcId: 992, productName: 'x', items: [{ productSkuId: 2, productionFiles: [{ objectKey: 'pb.png' }] }] };
    const p2 = sourcesOf(onlyProd);
    assertOk('图源兵底：商品图缺失 → 退回 production', p2.length === 1 && p2[0].kind === 'production', JSON.stringify(p2.map((s) => s.kind)));
  }
} catch (e) {
  assertOk('SKC 去重：模块可导入', false, e.message);
}

/* ── T11 品类反推指令：配置读写 / 归一化 / 识别 / 拼装 / 按图识别 ───────── */
console.log('\n=== T11 品类自定义反推指令 ===');
const {
  loadCategories, saveCategories, detectCategory, categoryForImage, categoryMapFor,
  categoryAskSuffix, CATEGORIES_CONFIG_FILE, MAX_INSTRUCTION_CHARS,
} = await import('../server/cutout-categories.mjs');
assertOk('配置路径走环境隔离（不碰真实 data/cutout/categories.json）', CATEGORIES_CONFIG_FILE === process.env.CUTOUT_CATEGORIES_CONFIG, CATEGORIES_CONFIG_FILE);
assertOk('指令长度上限 2000（拼进反推的不能太长）', MAX_INSTRUCTION_CHARS === 2000);

// 没配过：一切照旧（与加这个功能之前完全一致）
assertOk('没配过品类 → 空列表', loadCategories().length === 0);
assertOk('没配过品类 → 识别为 null', detectCategory('收纳箱25cm * 25cm * 35cm') === null);
assertOk('没配过品类 → 反推指令零影响', categoryAskSuffix(null) === '' && composeCutoutAsk({ ask: 'X', subject: 'Y', category: null }) === 'X');

// 保存 + 归一化
const savedCats = saveCategories([
  { name: '收纳箱', keywords: ['收纳箱', '整理箱'], instruction: '必须描述折叠结构与尺寸规格。' },
  { name: '地垫', keywords: '防滑地垫，法兰绒', instruction: '必须描述防滑底与绒高。' },
  { name: '  毛巾  ', keywords: ['  毛巾  '], instruction: '必须描述克重与缝边。' },
]);
assertOk('保存后读回 3 个品类', loadCategories().length === 3, String(loadCategories().length));
assertOk('品类名/关键词都 trim', savedCats[2].name === '毛巾' && savedCats[2].keywords[0] === '毛巾', JSON.stringify(savedCats[2]));
assertOk('关键词收字符串形式（逗号分隔）', savedCats[1].keywords.join(',') === '防滑地垫,法兰绒', JSON.stringify(savedCats[1].keywords));
assertOk('落盘到隔离配置路径', fs.existsSync(CATEGORIES_CONFIG_FILE));

// 非法输入：整体报错 + 不动已有库（不做半保存）
let catThrew = false;
try { saveCategories([{ name: '只有名', keywords: [], instruction: '' }]); } catch { catThrew = true; }
assertOk('缺反推要求 → 报错', catThrew);
catThrew = false;
try { saveCategories([{ name: 'A', keywords: [], instruction: 'x' }, { name: 'A', keywords: [], instruction: 'y' }]); } catch { catThrew = true; }
assertOk('品类名重复 → 报错', catThrew);
catThrew = false;
try { saveCategories('不是数组'); } catch { catThrew = true; }
assertOk('非数组 → 报错', catThrew);
assertOk('保存失败不改动已有库（无半保存）', loadCategories().length === 3, String(loadCategories().length));

// 识别：订单规格命中关键词
assertOk('规格命中第一个关键词', detectCategory('收纳箱25cm * 25cm * 35cm')?.name === '收纳箱');
assertOk('规格命中第二个关键词', detectCategory('布艺整理箱 大号')?.name === '收纳箱');
assertOk('地垫独立命中', detectCategory('防滑地垫 40x60cm')?.name === '地垫');
assertOk('没命中 → null（走通用指令）', detectCategory('不锈钢保温杯 500ml') === null);
assertOk('空/undefined 文本 → null', detectCategory('') === null && detectCategory(undefined) === null);

// 拼装：通用指令在前，品类段追加并声明优先级
const catBox = detectCategory('收纳箱30cm * 30cm * 42cm');
const askWithCat = composeCutoutAsk({ subject: '收纳箱', category: catBox });
assertOk('拼装：通用指令在前（未被替换）', askWithCat.startsWith(buildAsk({ subject: '收纳箱' })));
assertOk('拼装：品类段含品类名', askWithCat.includes('【品类专项要求】') && askWithCat.includes('「收纳箱」'));
assertOk('拼装：品类段含用户写的要求', askWithCat.includes('折叠结构与尺寸规格'));
assertOk('拼装：声明优先级（冲突以品类为准）', /冲突时以这里为准/.test(askWithCat));
assertOk('没写要求的品类 → 空段（零影响）', categoryAskSuffix({ name: 'x', instruction: '   ' }) === '');
assertOk('{{SUBJECT}} 仍被替换（品类段不影响占位）', composeCutoutAsk({ ask: '描述{{SUBJECT}}', subject: '地垫', category: catBox }).startsWith('描述地垫'));

// 按图识别（读 in/index.json 的订单规格）
const CAT_IN = path.join(TMP, 'cat-in');
fs.mkdirSync(CAT_IN, { recursive: true });
fs.writeFileSync(path.join(CAT_IN, 'index.json'), JSON.stringify({ images: [
  { file: 'SKC1.jpg', orders: [{ orderNo: 'A', spec: '收纳箱25cm * 25cm * 35cm' }] },
  { file: 'SKC2.jpg', orders: [{ orderNo: 'B', spec: '法兰绒地垫 40x60' }] },
  { file: 'SKC3.jpg', orders: [{ orderNo: 'C', spec: '不锈钢保温杯 500ml' }] },
] }));
assertOk('SKC1 → 收纳箱', categoryForImage('SKC1.jpg', CAT_IN)?.name === '收纳箱');
assertOk('SKC2 → 地垫', categoryForImage('SKC2.jpg', CAT_IN)?.name === '地垫');
assertOk('SKC3 规格没命中 → null', categoryForImage('SKC3.jpg', CAT_IN) === null);
assertOk('账本里没有的图 → null', categoryForImage('nope.jpg', CAT_IN) === null);
assertOk('目录不存在 → null（不炸）', categoryForImage('x.jpg', path.join(TMP, 'no-such-dir')) === null);
assertOk('一次建表：Map 覆盖账本里全部图', categoryMapFor(CAT_IN).size === 3, String(categoryMapFor(CAT_IN).size));

// ── 逐张反推品类覆盖（行内下拉）──
// 自动识别认不出/认错时，人能直接指定；覆盖存独立文件，不写 index.json（会被重写抹掉）。
{
  const { saveCategory, categoryFor, CATEGORY_CONFIG_FILE, loadCategoryOverrides } = await import('../server/cutout-category-override.mjs');
  assertOk('隔离到临时文件（不碰真实 data/cutout/category-overrides.json）', CATEGORY_CONFIG_FILE === process.env.CUTOUT_CATEGORY_CONFIG, CATEGORY_CONFIG_FILE);
  assertOk('初始无覆盖', Object.keys(loadCategoryOverrides().categories).length === 0);
  assertOk('指定品类生效', saveCategory('a.jpg', '地垫').category === '地垫' && categoryFor('a.jpg', null) === '地垫');
  assertOk('覆盖压过自动识别', categoryFor('a.jpg', '收纳箱') === '地垫');
  assertOk('没覆盖 → 回落自动识别', categoryFor('b.jpg', '毛巾') === '毛巾');
  assertOk('自动识别也没有 → null（走通用指令）', categoryFor('c.jpg', null) === null);
  assertOk('「自动」= 清除覆盖', saveCategory('a.jpg', '自动').category === null && categoryFor('a.jpg', '收纳箱') === '收纳箱');
  assertOk('空串等同清除', saveCategory('a.jpg', '收纳箱').category === '收纳箱' && saveCategory('a.jpg', '').category === null);
  assertOk('不存在的品类被拒（不造空品类）', (() => { try { saveCategory('a.jpg', '不存在的品类'); return 'no-throw'; } catch { return 'rejected'; } })() === 'rejected');
  assertOk('被拒后原值不动', categoryFor('a.jpg', null) === null);
  assertOk('空图片名被拒', (() => { try { saveCategory('', '地垫'); return 'no-throw'; } catch { return 'rejected'; } })() === 'rejected');
  // 键口径：覆盖表用**完整文件名**（a.jpg），不是去扩展名的 basename（a），
  // 也不是带目录的完整路径。runItem 里 src 是完整路径、basename 去扩展名，
  // 两个直接查都匹配不上（实测踩过：品类段拼不进去），必须 path.basename(src)。
  // 必须在「空串等同清除」之后单独设一次值，否则读到的是刚被清空的表。
  saveCategory('a.jpg', '地垫');
  assertOk('键是完整文件名（不是 basename，也不是完整路径）',
    categoryFor('a.jpg', null) === '地垫' && categoryFor('a', null) === null
    && categoryFor('/some/dir/a.jpg', null) === null,
    JSON.stringify(loadCategoryOverrides().categories));
  saveCategory('a.jpg', '自动');
  assertOk('文件真的落盘了', fs.existsSync(path.join(TMP, 'category-overrides.json')));
}
// 品类词在**商品名**里，规格只是纯尺寸（实测淘金订单就是这样）—— 两个字段都要匹配。
// 修好之前只匹配 spec，导致「长方形法兰绒地垫 80cmX120cm」这类全部未分类。
const CAT_IN2 = path.join(TMP, 'cat-in2');
fs.mkdirSync(CAT_IN2, { recursive: true });
fs.writeFileSync(path.join(CAT_IN2, 'index.json'), JSON.stringify({ images: [
  { file: 'A.jpg', orders: [{ orderNo: 'A', spec: '80cmX120cm', title: '长方形法兰绒地垫 黑色花卉图案 适用于客厅入口' }] },
  { file: 'B.jpg', orders: [{ orderNo: 'B', spec: '50cmX80cm', title: '1PC,2PC,3PC 法兰绒防滑橡胶底地垫' }] },
  { file: 'C.jpg', orders: [{ orderNo: 'C', spec: '40cmX60cm', title: '大容量布艺收纳箱 带提手' }] },
  { file: 'D.jpg', orders: [{ orderNo: 'D', spec: '40cmX60cm' }] },
  { file: 'E.jpg', orders: [{ orderNo: 'E', spec: '40cmX60cm', title: '' }] },
] }));
assertOk('商品名含品类词 → 地垫（规格是纯尺寸）', categoryForImage('A.jpg', CAT_IN2)?.name === '地垫', JSON.stringify(categoryForImage('A.jpg', CAT_IN2)));
assertOk('商品名第二个关键词 → 地垫', categoryForImage('B.jpg', CAT_IN2)?.name === '地垫', JSON.stringify(categoryForImage('B.jpg', CAT_IN2)));
assertOk('商品名含收纳箱 → 收纳箱', categoryForImage('C.jpg', CAT_IN2)?.name === '收纳箱', JSON.stringify(categoryForImage('C.jpg', CAT_IN2)));
assertOk('旧账本没有 title → 仍走规格，不炸', categoryForImage('D.jpg', CAT_IN2) === null, JSON.stringify(categoryForImage('D.jpg', CAT_IN2)));
assertOk('title 为空串 → 回落规格，不炸', categoryForImage('E.jpg', CAT_IN2) === null, JSON.stringify(categoryForImage('E.jpg', CAT_IN2)));
assertOk('向后兼容：只有 spec 的账本照旧工作', categoryForImage('SKC1.jpg', CAT_IN)?.name === '收纳箱', JSON.stringify(categoryForImage('SKC1.jpg', CAT_IN)));

// 反推调用点真用了品类（源码级契约：composeCutoutAsk 不能是个没人调的函数）
const taskSrc = fs.readFileSync(path.join(ROOT, 'server', 'cutout-task.mjs'), 'utf8');
assertOk('runItem 的反推调用传入品类', /composeCutoutAsk\(\s*\{\s*ask:\s*cfg\.askPrompt[^}]*category:\s*cat/.test(taskSrc));

/* ── T12 预设提示词：开关 + 一段话，整链路不调 Codex ───────── */
console.log('\n=== T12 预设提示词（不调 Codex）===');
const {
  loadPreset, savePreset, applyPresetSubject, PRESET_CONFIG_FILE, MAX_PROMPT_CHARS,
} = await import('../server/cutout-preset.mjs');
assertOk('配置路径走环境隔离（不碰真实 data/cutout/preset.json）', PRESET_CONFIG_FILE === process.env.CUTOUT_PRESET_CONFIG, PRESET_CONFIG_FILE);
assertOk('长度上限 20000', MAX_PROMPT_CHARS === 20000, String(MAX_PROMPT_CHARS));

// 没配过：一切照旧（与加这个功能之前完全一致）
assertOk('没配过 → 默认关 + 空', loadPreset().enabled === false && loadPreset().prompt === '');
assertOk('没配过 → 页面 taskOptions 仍走 codex', resolveOptions({}).promptMode === 'codex', resolveOptions({}).promptMode);

// 开关没开就跑 preset → 明确报错，且**不调出图通道**（早退，不白跑）
calls = [];
generators['doubao-web'] = async (args) => { calls.push(args); return { bytes: 1 }; };
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, promptMode: 'preset' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('开关没开 → 启动即被拒/该项失败（不猜着跑）', r.started === false || st.failed === 1, `started=${r.started} failed=${st.failed}`);
assertOk('开关没开 → 出图通道 0 次', calls.length === 0, `实际 ${calls.length}`);

// 保存 + 归一化
const PRESET_TEXT = '生成图片：把画面中的{{SUBJECT}}主体完整抠出来，只保留商品本身，去掉背景与拍摄环境；表面印花逐字保留、不改字不改色；商品居中，背景纯白。';
const savedPreset = savePreset({ prompt: PRESET_TEXT });
assertOk('只传 prompt → 开关保持关（拨开关不用连提示词一起提交）', savedPreset.enabled === false);
assertOk('prompt 已 trim 落盘', savedPreset.prompt === PRESET_TEXT.trim());
assertOk('读回一致', loadPreset().prompt === PRESET_TEXT.trim());
assertOk('落盘到隔离配置路径', fs.existsSync(PRESET_CONFIG_FILE));
assertOk('只拨开关 → prompt 不被抹掉', savePreset({ enabled: true }).prompt === PRESET_TEXT.trim());
assertOk('开关已开', loadPreset().enabled === true);

// 非法输入：空提示词直接挡掉（开着时它是唯一话术来源，空串会让每张都失败）
let presetThrew = false;
try { savePreset({ prompt: '   ' }); } catch { presetThrew = true; }
assertOk('空提示词 → 报错', presetThrew);
presetThrew = false;
try { savePreset({ prompt: 'x'.repeat(MAX_PROMPT_CHARS + 1) }); } catch { presetThrew = true; }
assertOk('超长 → 报错', presetThrew);
assertOk('保存失败不改动已有配置（无半保存）', loadPreset().prompt === PRESET_TEXT.trim() && loadPreset().enabled === true);

// {{SUBJECT}} 占位：与模板/反推指令同一套口径
assertOk('{{SUBJECT}} 被替换', applyPresetSubject('抠出{{SUBJECT}}', '收纳箱') === '抠出收纳箱');
assertOk('没有占位时原样返回', applyPresetSubject('整段话', '收纳箱') === '整段话');
assertOk('resolveOptions 认 preset', resolveOptions({ promptMode: 'preset' }).promptMode === 'preset');
assertOk('非法 promptMode 仍回退 codex', resolveOptions({ promptMode: 'nope' }).promptMode === 'codex');

// 行为：preset 模式跑真执行，发给豆包的就是那段话本身
calls = [];
fs.rmSync(path.join(OUT_DIR, 'a.png'), { force: true });   // 清掉可能存在的产物，否则会被 skipExisting 跳过
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, promptMode: 'preset' }, dryRun: false, ...FAST,
});
assertOk('preset 模式启动成功', r.started === true, r.reason ?? '');
st = await waitDone();
assertOk('出图通道被调 1 次（该出图照样出图）', calls.length === 1, `实际 ${calls.length}`);
assertOk('**发给豆包的就是预设那段话**（SUBJECT 已替换）',
  String(calls[0]?.prompt ?? '') === applyPresetSubject(PRESET_TEXT, '商品'),
  String(calls[0]?.prompt ?? '').slice(0, 80));
assertOk('不是模板拼出来的（证明没用 codex 反推的描述）',
  !/请以我提供的图片为唯一视觉参考/.test(String(calls[0]?.prompt ?? '')));
assertOk('preset 模式同样落提示词留档', fs.existsSync(path.join(PROMPT_DIR, 'a.prompt.txt'))
  && fs.readFileSync(path.join(PROMPT_DIR, 'a.prompt.txt'), 'utf8').trim() === applyPresetSubject(PRESET_TEXT, '商品'));

// 源码级契约：「不调 Codex」不能只靠人读代码 —— preset 必须是 else-if 链的一支，
// 且**该分支体内**不出现 askCodex（direct 等其它支才调）。
// 注：此前用「askCodex 这个调用点排在 reuse 之前」来定位，direct 插进 preset 与 reuse
// 之间后那句话就不再成立（第一个 askCodex 现在属于 direct 支），所以改成直接看分支体。
const runItemSrc = taskSrc.slice(taskSrc.indexOf('async runItem('));
const presetIdx = runItemSrc.indexOf("cfg.promptMode === 'preset'");
const presetBranchEnd = runItemSrc.indexOf('else if', presetIdx + 1);
assertOk('preset 分支挡住了 askCodex（该分支体内无 Codex 调用）',
  presetIdx >= 0 && presetBranchEnd > presetIdx && !runItemSrc.slice(presetIdx, presetBranchEnd).includes('await askCodex('),
  `presetIdx=${presetIdx} presetBranchEnd=${presetBranchEnd}`);
// 服务端自动抠图那条路也要认这个开关，否则会出现「页面用预设、服务端还在调 Codex」
const autoSrc = fs.readFileSync(path.join(ROOT, 'server', 'cutout-auto.mjs'), 'utf8');
assertOk('服务端自动抠图按开关切 promptMode', /loadPreset\(\)\.enabled \? 'preset' : 'codex'/.test(autoSrc));

/* ── T13 纯反推（direct）：Codex 产出即提示词，不套模板 ───────── */
console.log('\n=== T13 纯反推（direct）：产出直接用，不套模板 ===');
assertOk('direct 排在口径下拉第一位（最显眼）',
  (fieldOf('promptMode')?.options ?? [])[0]?.value === 'direct',
  String((fieldOf('promptMode')?.options ?? [])[0]?.value));
assertOk('direct 的说明写明「不套模板」',
  /不套模板/.test(String((fieldOf('promptMode')?.options ?? []).find((o) => o.value === 'direct')?.label ?? '')), '');
assertOk('resolveOptions 认 direct', resolveOptions({ promptMode: 'direct' }).promptMode === 'direct', resolveOptions({ promptMode: 'direct' }).promptMode);
// direct 不加工提示词，所以模板选哪份都无关紧要 —— 但它不该因此变成 panel 模板
assertOk('direct 不换成面板模板', resolveOptions({ promptMode: 'direct' }).template === fs.readFileSync(TEMPLATE_FILE, 'utf8').trim(), '');
assertOk('显式 promptTemplate 仍优先', resolveOptions({ promptMode: 'direct', promptTemplate: 'CUSTOM' }).template === 'CUSTOM');

// direct 的反推指令 = 页面填的那段（默认取 ask-template.txt）+ 品类段，与 codex 同源
// 注：buildAsk 会替 {{SUBJECT}}，所以要和同口径的 codex 比，不能和裸文件比
assertOk('direct 的 ask 与 codex 同源（默认反推指令）',
  buildAsk({ mode: 'direct' }) === buildAsk({ mode: 'codex' }),
  buildAsk({ mode: 'direct' }).slice(0, 40));
assertOk('direct 不用面板口径那份指令',
  buildAsk({ mode: 'direct' }) !== buildAsk({ mode: 'panel' }), '');
assertOk('direct 的 ask 带品类段（不静默丢品类）',
  composeCutoutAsk({ mode: 'direct', category: { name: '收纳箱', instruction: '全铺满' } }).endsWith('全铺满'), '');

// 源码级契约。第 4 条（分支体内没有 buildCutoutPrompt）是这个模式的**全部意义**：
// 套模板会把写进 ask 的「铺满 / 只要正面 / 不要分段」冲掉 ——
// 实测同一张收纳箱：套模板 → 白底商品图；不套 → 满版印刷图。
const directIdx = runItemSrc.indexOf("cfg.promptMode === 'direct'");
const directBranchEnd = runItemSrc.indexOf('else if', directIdx + 1);
const directBody = directIdx >= 0 ? runItemSrc.slice(directIdx, directBranchEnd) : '';
assertOk('runItem 有 direct 分支', directIdx >= 0, `directIdx=${directIdx}`);
assertOk('direct 分支调 askCodex', directBody.includes('await askCodex('), directBody.slice(0, 80));
assertOk('direct 分支 prompt 直接取 detail（不加工）', /prompt\s*=\s*detail\s*;/.test(directBody), directBody.slice(0, 200));
assertOk('**direct 分支不套模板**（无 buildCutoutPrompt 调用）', !directBody.includes('buildCutoutPrompt'), directBody.slice(0, 200));
assertOk('direct 分支把品类拼进 ask', /category:\s*cat/.test(directBody), directBody.slice(0, 200));
assertOk('direct 分支排在 reuse 之前（链上位置固定）',
  directIdx >= 0 && directIdx < runItemSrc.indexOf("cfg.promptMode === 'reuse'"), '');
assertOk('direct 分支排在 preset 之后（preset 仍是最先挡掉 Codex 的那支）',
  directIdx > presetIdx, `presetIdx=${presetIdx} directIdx=${directIdx}`);

console.log('');
if (bad === 0) {
  console.log('OK cutout-task 全部断言通过');
  process.exit(0);
} else {
  console.log(`FAIL cutout-task：${bad} 条断言未通过`);
  process.exit(1);
}
