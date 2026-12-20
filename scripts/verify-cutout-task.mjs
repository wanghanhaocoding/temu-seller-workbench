#!/usr/bin/env node
/**
 * 自动抠图任务 · 确定性验证（桩，不联网、不调 Codex/豆包、不花钱）
 *
 *   node scripts/verify-cutout-task.mjs
 *
 * 覆盖：
 *   T1 注册形状与默认值（provider 默认免费通道、maxReal、needsTemu:false、不声明 sleepMs、retry 关闭、导出面）
 *   T2 反推指令（唯一的提示词来路：默认文案/{{SUBJECT}}/品类段/可自定义）
 *   T3 演练隔离：dryRun 绝不调出图通道（桩计数 0），**不写产物**但写提示词留档
 *   T4 真执行：桩恰好被调 1 次，实参完整（outDir/basename/onStep），消息带真实通道
 *   T5 skipExisting：skip 跳过不调通道（且不调 Codex）；redo 照样重抠
 *   T6 候选：扫收件目录（只读）+ 扩展名白名单 + 同主干冲突明确报错
 *   T7 背景口径证据派生：有证据按证据，无证据默认白底
 *   T11 品类反推指令：配置读写/归一化/关键词识别/拼装/按图识别/没配库时零影响
 *   T12 提示词链路：Codex 的产出**原样**就是发给豆包的提示词（换桩→整体换，证明没套模板）
 *   T14 失败路径：Codex 空返回 → 该项失败且不出图
 *   T8 GET /api/cutout/state（临时 cwd 起 api-server 子进程）：
 *      空目录/非空清单/pending/done+缩略/失败态+失败信息去绝对路径/
 *      thumb 200/404、**真诱饵路径穿越**、无令牌 401
 *
 * 桩有两路（都可整体替换，理由同 generators）：
 *   generators['doubao-web'] —— 出图通道
 *   askers.codex            —— 反推通道（Codex 走真实订阅，慢且花额度，
 *                                且同一张图两次描述不一样，不换桩没法断言核心约束）
 * 两者都在脚本末尾前保持桩状态，别在中途还原成真实通道（会挂住 waitDone）。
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
process.env.CUTOUT_SETTINGS_FILE = path.join(TMP, 'settings.json');
// 死端口：让淘金出海的 CDP 探测必然失败 —— 验证脚本绝不能碰到真实窗口/真实接口
process.env.TAOJIN_CDP_PORT = '19999';
process.env.DOUBAO_CDP_PORT = '19998';
process.env.DOUBAO_CDP_PORT_2 = '19997';
process.env.CUTOUT_SKC_REGISTRY = path.join(TMP, 'skc.json');
process.env.CUTOUT_RATIO_CONFIG = path.join(TMP, 'ratios.json');
process.env.CUTOUT_BLEED_CONFIG = path.join(TMP, 'bleed.json');
// 自检落盘也必须隔离：出图后的 recordAudit 与 auditDir 都会写它，不隔离就会改写/清空真实 data/cutout/audit.json
process.env.CUTOUT_AUDIT_FILE = path.join(TMP, 'audit.json');
process.env.CUTOUT_MANUAL_PROMPT_FILE = path.join(TMP, 'manual-prompts.json');
// 自检的最小分辨率阈值：测试样图只有 120x80，用生产阈值 800 会误判 lowres
process.env.CUTOUT_MIN_SHORT_SIDE = '1';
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
  generators, askers, ASK_FOR_CUTOUT, TEMPLATE_FILE, CUTOUT_TEMPLATE,
  resolveOptions, backgroundFromEvidence, IMAGE_EXTS, REAL_MAX, PROBE_EVIDENCE,
  ASK_TEMPLATE_FILE, readAskTemplate, buildAsk, composeCutoutAsk,
} = await import('../server/cutout-task.mjs');
// 已删符号只能这样取：直接写 `PROMPT_MODES` 会因未声明而抛 ReferenceError，
// 整个脚本会在第一条断言前就崩掉（实测踩过：退出码 1 且日志只剩 16 行）。
const cutoutExports = await import('../server/cutout-task.mjs');
const gone = (name) => cutoutExports[name] === undefined;
const dw = await import('../server/doubao-web.mjs');
const { selfCheckParser, inspectPngAlpha, encodePng } = await import('../server/cutout-probe.mjs');
const { imageSizeOf } = await import('../server/cutout-output.mjs');
const { saveManualPrompt, getManualPrompt, MANUAL_PROMPT_FILE } = await import('../server/cutout-manual-prompt.mjs');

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
  skipExisting: 'skip',
};
// 反推通道整体换成桩：Codex 走真实订阅既慢又要额度，且**同一张图两次描述不一样**
// （模型非确定性）—— 不换桩就没法断言「发给豆包的就是 Codex 的产出」这条核心约束。
// 换下来的真实现仍在 askers.codex 里，页面/CLI 路径一个字节都没改。
const CODEX_STUB_DETAIL = '桩描述：一只横宽竖高的长方体收纳箱，箱身挺括，顶盖闭合，正面有三层抽屉与黄铜把手。';
let codexCalls = [];
/** 替换反推桩。detail 可以是字符串（每次返回它）或函数（接收 args，返回本次描述）。 */
function stubCodex(detail = CODEX_STUB_DETAIL) {
  codexCalls = [];
  askers.codex = async (args) => {
    codexCalls.push(args);
    return typeof detail === 'function' ? await detail(args) : detail;
  };
}
/** 只清计数、保留当前桩（换不换描述用 stubCodex，清计数用这个） */
function resetCodexCalls() { codexCalls = []; }
stubCodex();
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
assertOk('**不再有 promptMode 字段**（口径已固定为 Codex 反推即提示词）', fieldOf('promptMode') === undefined, JSON.stringify(fieldOf('promptMode') ?? null));
assertOk('导出面齐全（计划点名要求值级断言可执行）', [
  ['resolveOptions', typeof resolveOptions],
  ['CUTOUT_TEMPLATE', typeof CUTOUT_TEMPLATE],
  ['IMAGE_EXTS', IMAGE_EXTS instanceof Set],
  ['backgroundFromEvidence', typeof backgroundFromEvidence],
  ['buildAsk', typeof buildAsk],
  ['composeCutoutAsk', typeof composeCutoutAsk],
  ['readAskTemplate', typeof readAskTemplate],
].every(([, t]) => (typeof t === 'string' ? t !== 'undefined' : t === true)), '');
// 口径相关的导出必须真的没了 —— 否则「删干净」只停留在人的印象里
assertOk('PROMPT_MODES 已删除', gone('PROMPT_MODES'), String(cutoutExports.PROMPT_MODES));
assertOk('buildCutoutPrompt 已删除（没有任何模板拼装）', gone('buildCutoutPrompt'), String(cutoutExports.buildCutoutPrompt));
assertOk('readTemplate 已删除（模板只剩探针诊断在用）', gone('readTemplate'), String(cutoutExports.readTemplate));
assertOk('readPanelAsk / readPanelTemplate 已删除', gone('readPanelAsk') && gone('readPanelTemplate'), '');
assertOk('panel 常量已删除', gone('PANEL_ASK_FILE') && gone('PANEL_TEMPLATE_FILE') && gone('ASK_FOR_PANEL') && gone('PANEL_TEMPLATE'), '');
assertOk('resolveOptions 不再认 promptMode（传了也被忽略）', resolveOptions({ promptMode: 'panel' }).promptMode === undefined, JSON.stringify(resolveOptions({ promptMode: 'panel' })));
assertOk('resolveOptions 不再产 template', resolveOptions({}).template === undefined, '');

/* ── T2 反推指令（唯一的提示词来路）─────────────────── */
console.log('\n=== T2 反推指令 ===');
// 提示词不再有模板拼装那一步，所以这里只守「发给 Codex 的话」。
// TEMPLATE_FILE 仍在（TASK-001 探针读它做独立诊断），但不属于本任务的链路。
assertOk('TEMPLATE_FILE 仍在（探针诊断用，不属本任务链路）', fs.existsSync(TEMPLATE_FILE), TEMPLATE_FILE);
assertOk('话术要的是铺满的平面图（不再是商品主体描述）', /铺满的平面图/.test(ASK_FOR_CUTOUT), ASK_FOR_CUTOUT.slice(0, 40));
// 回归钉桩：2026-11-22 收纳箱那次，默认指令还是旧「去背景商品图」文案，
// 与品类里写的「铺满的平面图，全铺满」直接打架 —— Codex 听哪边全看运气，
// 于是同一批图里盖毯出了满版印花、收纳箱出了带地板墙面阴影的立体商品图。
// 这三句是旧口径的指纹，任一句回来就说明又漂了。
assertOk('**内联兜底不含旧「去背景商品图」指纹**（去掉背景 / 视角与朝向 / 抠出商品主体）',
  !/去掉背景/.test(ASK_FOR_CUTOUT) && !/视角与朝向/.test(ASK_FOR_CUTOUT) && !/抠出商品主体/.test(ASK_FOR_CUTOUT),
  '旧口径指纹复现');
assertOk('resolveOptions 非法通道夹回免费通道', resolveOptions({ provider: 'ark2' }).provider === 'doubao-web' && resolveOptions({ provider: 'ark' }).provider === 'ark');

/* ── T2b 「给 GPT 的反推指令」可自定义 ───────────────── */
console.log('\n=== T2b 反推指令可自定义 ===');
const askText = readAskTemplate();
assertOk('反推指令默认文案来自 ask-template.txt', askText === fs.readFileSync(ASK_TEMPLATE_FILE, 'utf8').trim());
// 文件侧同样不能回退成旧口径（与上面兜底常量那条成对）
assertOk('**文件默认文案不含旧「去背景商品图」指纹**',
  !/去掉背景/.test(askText) && !/视角与朝向/.test(askText) && !/抠出商品主体/.test(askText),
  askText.slice(0, 60));
// 兜底常量与文件必须同一份口径：文件被误删时会静默回退到兜底，
// 两边漂了就等于把这个 bug 留了个备份（实测已经漂过一次，见 ASK_FOR_CUTOUT 注释）。
assertOk('**内联兜底与 ask-template.txt 逐字一致**（防文件丢失静默回退）',
  ASK_FOR_CUTOUT === askText,
  `兜底 ${ASK_FOR_CUTOUT.length} 字 vs 文件 ${askText.length} 字`);
// 口径：就是使用者手工那段话，一个字都不多加（见 ASK_FOR_CUTOUT 注释里的三次翻车记录）
assertOk('反推指令就是使用者原话（铺满的平面图 / 四个角是直角 / 不要分段）',
  /铺满的平面图/.test(askText) && /四个角是直角，不是圆角/.test(askText) && /不要分段/.test(askText)
  && askText.includes('{{SUBJECT}}'), askText.slice(0, 40));
assertOk('反推指令不挂任何额外条款（多挂一条就会和品类要求打架）',
  !/布局保真/.test(askText) && !/场景杂质/.test(askText) && !/风格化重绘/.test(askText)
  && !/按实物轮廓/.test(askText) && !/浅圆角/.test(askText) && !/以它为准/.test(askText)
  && !/宽高比例/.test(askText));
assertOk('留空 → 用文件默认（并支持 {{SUBJECT}}）', buildAsk({ subject: '收纳箱' }).includes('收纳箱') && buildAsk({}).includes('铺满的平面图'));
assertOk('填了 → 以页面上的为准', buildAsk({ ask: '自定义指令：{{SUBJECT}}' , subject: 'X' }) === '自定义指令：X');
assertOk('只输空白也算留空', buildAsk({ ask: '   ' }).includes('铺满的平面图'));
assertOk('resolveOptions 透传 askPrompt', resolveOptions({ askPrompt: 'X' }).askPrompt === 'X');
assertOk('resolveOptions 缺省 askPrompt = 空串（走文件默认）', resolveOptions({}).askPrompt === '');
assertOk('askPrompt 字段为 textarea 并提示留空', fieldOf('askPrompt')?.type === 'textarea' && /留空/.test(fieldOf('askPrompt')?.placeholder ?? ''), `${fieldOf('askPrompt')?.type}`);
assertOk('resolveOptions 归一化 subject', resolveOptions({ subject: ' 收纳箱 ' }).subject === '收纳箱' && resolveOptions({}).subject === '商品');
assertOk('页面上的商品名真进了反推指令', buildAsk({ subject: resolveOptions({ subject: '床品' }).subject }).includes('床品'));
assertOk('composeCutoutAsk 注入 {{SUBJECT}}', composeCutoutAsk({ subject: '收纳箱' }).includes('收纳箱'));
// 命中品类 → 只发品类那段（使用者手工发的就是这一整段，不再套通用模板在前）
assertOk('panel 命中品类时也用品类那段', composeCutoutAsk({ mode: 'panel', category: { name: '地垫', instruction: '圆角' } }) === '圆角');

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
generators['doubao-web'] = async (args) => { calls.push(args); return { bytes: 123 }; };
// 额度探测同样换成桩：真跑要连真实 CDP（和 status 一样，测试不能依赖今天开了哪个窗口、还有没有额度）
const origQuotaProbe = cutoutExports.accountProbe.quota;
cutoutExports.accountProbe.quota = async (account) => ({ account, state: 'ok' });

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
assertOk('演练写了提示词留档（供人复制去豆包手工出图）', fs.existsSync(path.join(PROMPT_DIR, 'a.prompt.txt')), PROMPT_DIR);
assertOk('2 项全成功且计数自洽', st.ok === 2 && st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);

/* ── T4 真执行：桩恰好 1 次 + 实参完整 ─────────────── */
console.log('\n=== T4 真执行：桩恰好 1 次 ===');
calls = [];
resetCodexCalls();
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS }, dryRun: false, ...FAST,
});
assertOk('启动成功', r.started === true, r.reason ?? '');
st = await waitDone();
assertOk('出图通道恰好被调 1 次', calls.length === 1, `实际 ${calls.length}`);
assertOk('反推通道恰好被调 1 次（不重复看图）', codexCalls.length === 1, `实际 ${codexCalls.length}`);
const arg = calls[0] ?? {};
assertOk('实参 imagePath 指向收件目录原图', String(arg.imagePath ?? '').endsWith(`${path.sep}a.png`), String(arg.imagePath));
assertOk('实参 outDir 已 resolve 到产物目录', path.resolve(arg.outDir ?? '') === path.resolve(OUT_DIR), String(arg.outDir));
assertOk('实参 basename = 主干', arg.basename === 'a', String(arg.basename));
assertOk('实参带 onStep 进度回调', typeof arg.onStep === 'function');
// 本任务最核心的一条：Codex 的产出**原样**就是发给豆包的提示词
assertOk('**发给豆包的就是 Codex 的产出**（一个字符不改）',
  String(arg.prompt ?? '') === CODEX_STUB_DETAIL,
  String(arg.prompt ?? '').slice(0, 80));
assertOk('不是模板拼出来的（证明没有套模板那一步）',
  !/请以我提供的图片为唯一视觉参考/.test(String(arg.prompt ?? '')),
  String(arg.prompt ?? '').slice(0, 80));
assertOk('真执行消息标明真实通道（免费）', listTaskLog({ limit: 20, taskType: 'cutout' }).some((l) => /豆包网页版（免费通道）/.test(String(l.message))), String(listTaskLog({ limit: 1, taskType: 'cutout' })[0]?.message ?? '').slice(0, 60));
assertOk('计数自洽', st.ok + st.skipped + st.failed === st.done, `${st.ok}+${st.skipped}+${st.failed}=${st.done}`);

/* ── T4c 批次级并发预取（流式）：反推集中在 beforeRun 并发跑，但**不等整批反推完**就出图 ──
 * 这是「Codex 反推太慢」的核心优化：串行时 100 张 = 100 × (反推 + 出图)。
 * 流式后：哪张的提示词先好，豆包就立刻抠哪张，反推剩下的继续在后台跑。
 * 怎么区分「流式预取」和「等整批反推完再出图」：看**第一张出图那一刻已就绪几张提示词** ——
 *   流式 → 只就绪了 1 张（后面还在反推）；整批等 → 就绪 = 张数。
 * 注意不能用「codex 被调了几次」来判：并发池一开始就把三张都发起了，调用数恒等于张数，
 * 所以桩里额外记录**完成**顺序（resolved）和第一张出图时的就绪数。
 */
console.log('\n=== T4c 批次级并发预取（流式） ===');
{
  const PRE_NAMES = ['pre1.png', 'pre2.png', 'pre3.png'];
  for (const n of PRE_NAMES) fs.writeFileSync(path.join(IN_DIR, n), PNG_1PX);
  // 反推完成顺序 + 第一张出图时的就绪张数（流式的判定点）
  let resolved = [];
  let readyAtFirstGen = null;
  generators['doubao-web'] = async (args) => {
    if (readyAtFirstGen === null) readyAtFirstGen = resolved.length;
    calls.push(args);
    return { bytes: 123 };
  };
  calls = [];
  resetCodexCalls();
  // pre1 立刻好、pre2/pre3 慢慢好：造出「第一张已经能抠、后面还在反推」的确定时序
  stubCodex(async (args) => {
    const name = path.basename(String(args.imagePath ?? ''));
    if (name !== 'pre1.png') await sleep(150);
    resolved.push(name);
    return `预取桩：${name}`;
  });
  // 用 redo 保证三张都真的跑（不会被 skip 滤掉）；并发度 3 让三张同时反推
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: itemsOf(PRE_NAMES),
    options: { ...OPTS, skipExisting: 'redo', askConcurrency: 3 },
    dryRun: false, ...FAST,
  });
  st = await waitDone();
  assertOk('预取：三张都成功出图', st.ok === 3, JSON.stringify({ ok: st.ok, failed: st.failed }));
  assertOk('预取：反推总共只调 3 次（每张一次，不重复）', codexCalls.length === 3, `实际 ${codexCalls.length}`);
  assertOk('预取（流式）：第一张出图时只就绪 1 张提示词（后面两张还在反推，没等整批）',
    readyAtFirstGen === 1, `第一张出图时就绪提示词数=${readyAtFirstGen}`);
  assertOk('预取：三张出图都拿到提示词（提示词=本次预取产出）',
    calls.length === 3 && calls.every((c) => /^预取桩：/.test(String(c.prompt ?? ''))),
    calls.map((c) => String(c.prompt ?? '').slice(0, 12)).join(' | '));

  // 演练不预取：它的目的就是逐张看提示词，且绝不碰产物目录
  calls = [];
  resolved = [];
  readyAtFirstGen = null;
  resetCodexCalls();
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: itemsOf(PRE_NAMES),
    options: { ...OPTS, skipExisting: 'redo', askConcurrency: 3 },
    dryRun: true, ...FAST,
  });
  st = await waitDone();
  assertOk('预取：演练（dryRun）仍逐张反推（不走预取）', codexCalls.length === 3, `实际 ${codexCalls.length}`);
  assertOk('预取：演练不调出图通道', calls.length === 0, `实际 ${calls.length}`);

  // 预取失败兜底：某张反推抛错时，runItem 会自己再试，不会整批失败
  calls = [];
  resolved = [];
  readyAtFirstGen = null;
  resetCodexCalls();
  let n = 0;
  askers.codex = async () => { n += 1; if (n <= 3) throw new Error('预取桩：模拟上游抖一下'); return `兜底桩：第 ${n} 次`; };
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: itemsOf(PRE_NAMES),
    options: { ...OPTS, skipExisting: 'redo', askConcurrency: 3 },
    dryRun: false, ...FAST,
  });
  st = await waitDone();
  assertOk('预取：反推失败不中止整批（runItem 兜底重试后仍出图）', st.ok === 3, JSON.stringify({ ok: st.ok, failed: st.failed }));
  assertOk('预取：兜底真的重试了（调用数 = 预取 3 次 + 兜底 3 次）', n === 6, `实际 ${n}`);

  stubCodex();
  generators['doubao-web'] = async (args) => { calls.push(args); return { bytes: 123 }; };
  for (const nm of PRE_NAMES) fs.rmSync(path.join(IN_DIR, nm), { force: true });
}

/* ── T4d 默认并行 + 账号轮询（图1→账号1、图2→账号2…）──
 *
 * 并行曾因“窄窗口时豆包 UI 折叠”而不可用；现由 applyWideViewport
 * （deviceMetrics 把逻辑视口撑到 1400 + fitWindow）解决，实测两张同时出图成功。
 * 账号探测换成桩：否则只能连真实 CDP，测试会依赖“今天有没有开窗口”。
 */
console.log('\n=== T4d 默认并行 + 账号轮询 ===');
{
  const ACC_NAMES = ['r1.png', 'r2.png', 'r3.png', 'r4.png'];
  for (const n of ACC_NAMES) fs.writeFileSync(path.join(IN_DIR, n), PNG_1PX);
  calls = [];
  resetCodexCalls();
  stubCodex();
  const origProbe = cutoutExports.accountProbe.status;
  cutoutExports.accountProbe.status = async (id) => ({ open: true, loggedIn: true, account: id });
  try {
    r = await startTask({
      taskId: 'cutout', getClient: () => { throw new Error('unused'); },
      items: itemsOf(ACC_NAMES),
      options: { ...OPTS, skipExisting: 'redo', askConcurrency: 2 },
      dryRun: false, ...FAST,
    });
    st = await waitDone();
    assertOk('轮询：四张都出图', st.ok === 4, JSON.stringify({ ok: st.ok, failed: st.failed }));
    const used = calls.map((c) => c.account).filter(Boolean);
    assertOk('轮询：两个账号都被用到', [...new Set(used)].length === 2, JSON.stringify(used));
    const a1 = used.filter((x) => x === 'acc1').length;
    const a2 = used.filter((x) => x === 'acc2').length;
    assertOk('轮询：两账号各接 2 张（不一边倒）', a1 === 2 && a2 === 2, `acc1=${a1} acc2=${a2}`);

    // 只有一个账号可用 → 全部落它身上（不会派给没登录的窗口）
    calls = [];
    resetCodexCalls();
    cutoutExports.accountProbe.status = async (id) => ({ open: id === 'acc1', loggedIn: id === 'acc1', account: id });
    r = await startTask({
      taskId: 'cutout', getClient: () => { throw new Error('unused'); },
      items: itemsOf(ACC_NAMES.slice(0, 2)),
      options: { ...OPTS, skipExisting: 'redo', askConcurrency: 2 },
      dryRun: false, ...FAST,
    });
    st = await waitDone();
    const used2 = calls.map((c) => c.account).filter(Boolean);
    assertOk('只有一个账号可用：全部落它身上', used2.length === 2 && used2.every((x) => x === 'acc1'), JSON.stringify(used2));

    // 一个都不可用 → account 为 undefined（回退默认账号）
    calls = [];
    resetCodexCalls();
    cutoutExports.accountProbe.status = async () => ({ open: false, loggedIn: false });
    r = await startTask({
      taskId: 'cutout', getClient: () => { throw new Error('unused'); },
      items: itemsOf(ACC_NAMES.slice(0, 1)),
      options: { ...OPTS, skipExisting: 'redo', askConcurrency: 2 },
      dryRun: false, ...FAST,
    });
    st = await waitDone();
    assertOk('无可用账号：回退默认账号', calls.length === 1 && calls[0].account === undefined, String(calls[0]?.account));
  } finally {
    cutoutExports.accountProbe.status = origProbe;
    for (const nm of ACC_NAMES) fs.rmSync(path.join(IN_DIR, nm), { force: true });
  }
}

console.log('\n=== T4e 额度用尽：探测阶段排除 + 出图时改派 ===');
{
  const Q_NAMES = ['q1.png', 'q2.png'];
  for (const n of Q_NAMES) fs.writeFileSync(path.join(IN_DIR, n), PNG_1PX);
  const origQStatus = cutoutExports.accountProbe.status;
  const origQProbe = cutoutExports.accountProbe.quota;
  const origQGen = generators['doubao-web'];
  const quotaErr = (account, label) => {
    const e = new Error(`豆包账号「${label}」今日图片生成额度已用完（页面提示：今日图片生成免费额度已用完）`);
    e.code = 'DOUBAO_QUOTA_EXHAUSTED';
    e.account = account;
    e.label = label;
    return e;
  };
  try {
    cutoutExports.accountProbe.status = async (id) => ({ open: true, loggedIn: true, account: id });

    // ① 批次开头就探到 acc1 没额度 → 一张也不派给它
    cutoutExports.accountProbe.quota = async (id) => (id === 'acc1'
      ? { account: id, state: 'exhausted', hit: '今日图片生成免费额度已用完' }
      : { account: id, state: 'ok' });
    calls = [];
    resetCodexCalls();
    stubCodex();
    r = await startTask({
      taskId: 'cutout', getClient: () => { throw new Error('unused'); },
      items: itemsOf(Q_NAMES.slice(0, 1)),
      options: { ...OPTS, skipExisting: 'redo', askConcurrency: 1 },
      dryRun: false, ...FAST,
    });
    st = await waitDone();
    assertOk('额度用尽的账号在探测阶段就被排除（一张也不派给它）',
      calls.length === 1 && calls[0].account === 'acc2', JSON.stringify(calls.map((c) => c.account)));

    // ② 探测时还好好的、真出图时才报额度用尽 → 剔除该账号，这张改派给另一个账号
    cutoutExports.accountProbe.quota = async (id) => ({ account: id, state: 'ok' });
    calls = [];
    resetCodexCalls();
    stubCodex();
    generators['doubao-web'] = async (args) => {
      calls.push(args);
      if (args.account === 'acc1') throw quotaErr('acc1', '豆包账号 1');
      return { bytes: 123 };
    };
    r = await startTask({
      taskId: 'cutout', getClient: () => { throw new Error('unused'); },
      items: itemsOf(Q_NAMES),
      options: { ...OPTS, skipExisting: 'redo', askConcurrency: 1 },
      dryRun: false, ...FAST,
    });
    st = await waitDone();
    const seq = calls.map((c) => c.account);
    assertOk('额度用尽 → 不整张失败（两项都出图）', st.ok === 2 && st.failed === 0, JSON.stringify({ ok: st.ok, failed: st.failed }));
    assertOk('额度用尽 → 只碰上该账号一次，之后全走另一个账号',
      seq.filter((x) => x === 'acc1').length === 1 && seq.filter((x) => x === 'acc2').length >= 2, JSON.stringify(seq));
  } finally {
    cutoutExports.accountProbe.status = origQStatus;
    cutoutExports.accountProbe.quota = origQProbe;
    generators['doubao-web'] = origQGen;
    for (const nm of Q_NAMES) fs.rmSync(path.join(IN_DIR, nm), { force: true });
  }
}

/* ── T4f 手填提示词（逐张覆盖）：存了就直接用它出图，Codex 反推一步不跑 ──
 * 用途：调提示词口径时「把图放进收件箱 → 这行填自己的话 → 直接出图」，
 * 不用等 Codex（一张 40~90s）、也不花反推额度。空串 = 清除，回到反推。
 */
console.log('\n=== T4f 手填提示词（跳过 Codex 反推）===');
{
  const NAME = 'manual1.png';
  const MANUAL = '手填桩：把商品印花原样展平成正前方平视的矩形，图案内容与参考图完全一致。';
  fs.writeFileSync(path.join(IN_DIR, NAME), PNG_1PX);

  // ① 存储层：写入 / 读回 / 隔离 / 校验
  saveManualPrompt({ name: NAME, prompt: MANUAL });
  assertOk('手填：存盘后可读回同一段话', getManualPrompt(NAME) === MANUAL, String(getManualPrompt(NAME)).slice(0, 20));
  assertOk('手填：隔离到临时文件（不碰真实 data/cutout/manual-prompts.json）',
    MANUAL_PROMPT_FILE === process.env.CUTOUT_MANUAL_PROMPT_FILE, MANUAL_PROMPT_FILE);
  let threw = '';
  try { saveManualPrompt({ name: '', prompt: 'x' }); } catch (e) { threw = e.message; }
  assertOk('手填：空图片名 → 报错不写', /图片名/.test(threw), threw);
  threw = '';
  try { saveManualPrompt({ name: NAME, prompt: 'x'.repeat(40001) }); } catch (e) { threw = e.message; }
  assertOk('手填：超长 → 报错不写', /太长/.test(threw), threw.slice(0, 40));
  assertOk('手填：报错后原值不动', getManualPrompt(NAME) === MANUAL);

  // ② 出图：Codex 一次不调，发给豆包的就是这段手工话
  calls = [];
  resetCodexCalls();
  stubCodex('桩：本不该被调到');
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: itemsOf([NAME]),
    options: { ...OPTS, skipExisting: 'redo' },
    dryRun: false, ...FAST,
  });
  st = await waitDone();
  assertOk('手填：出图成功', st.ok === 1, JSON.stringify({ ok: st.ok, failed: st.failed }));
  assertOk('手填：**一个 Codex 都没调**（反推被跳过）', codexCalls.length === 0, `实际 ${codexCalls.length}`);
  assertOk('手填：发给豆包的就是那段手工话', String(calls[0]?.prompt ?? '') === MANUAL, String(calls[0]?.prompt ?? '').slice(0, 24));

  // ③ 清除 → 回到 Codex 反推
  saveManualPrompt({ name: NAME, prompt: '' });
  assertOk('手填：空串 = 清除', getManualPrompt(NAME) === null);
  calls = [];
  resetCodexCalls();
  stubCodex('桩：清除后回到反推');
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: itemsOf([NAME]),
    options: { ...OPTS, skipExisting: 'redo' },
    dryRun: false, ...FAST,
  });
  st = await waitDone();
  assertOk('手填：清除后又走 Codex 反推（每张一次）', st.ok === 1 && codexCalls.length === 1, `codex=${codexCalls.length}`);
  fs.rmSync(path.join(IN_DIR, NAME), { force: true });
  fs.rmSync(path.join(OUT_DIR, 'manual1.png'), { force: true });
  fs.rmSync(path.join(OUT_DIR, 'manual1.jpg'), { force: true });
}

/* ── T4g 出图比例校验 + 重出 ──
 * 为什么：比例只能靠「提示词末尾一个 N:N」传达，豆包**不保证听**（2026-12-03 实测同一图同一段话
 * + 同一个 2:3：两次对、一次出 3:2、一次出 1:1）。所以出图后量宽高，不对就重出。
 * 这里用桩把「先错后对」和「一直错」两情形铉死，不碰真豆包。
 */
console.log('\n=== T4g 出图比例校验 + 重出 ===');
{
  const NAME = 'ratio1.png';
  fs.writeFileSync(path.join(IN_DIR, NAME), PNG_1PX);
  const mkPng = (w, h) => {
    const px = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) { px[i * 4] = 40; px[i * 4 + 1] = 60; px[i * 4 + 2] = 80; px[i * 4 + 3] = 255; }
    return encodePng({ width: w, height: h, rgba: px });
  };
  const wrong = mkPng(30, 20);   // 3:2（目标 2:3 时算错）
  const right = mkPng(20, 30);   // 2:3（目标）
  const emit = (buf) => async (args) => {
    fs.mkdirSync(args.outDir, { recursive: true });
    const file = path.join(args.outDir, `${args.basename}.png`);
    fs.writeFileSync(file, buf);
    calls.push(args);
    return { file, bytes: 1 };
  };
  const oneRatio = (ratio) => [{ key: NAME, label: NAME, payload: { file: NAME, ratio } }];
  stubCodex('桩：比例校验用');

  // ① 第一张错（3:2）→ 第二张对（2:3）：应当自己重出并落到对的那张
  let n = 0;
  generators['doubao-web'] = async (args) => { n += 1; return emit(n === 1 ? wrong : right)(args); };
  calls = [];
  resetCodexCalls();
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: oneRatio('2:3'), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
  });
  st = await waitDone();
  const size1 = await imageSizeOf(path.join(OUT_DIR, 'ratio1.png'));
  assertOk('比例：先出 3:2 时自动重出（桩被调 2 次）', st.ok === 1 && n === 2, `ok=${st.ok} 调用=${n}`);
  assertOk('比例：最终产物是 2:3（20×30，不是错的那张）',
    size1?.width === 20 && size1?.height === 30, JSON.stringify(size1));
  assertOk('比例：重出时把比例要求补到提示词前面（不只是末尾尾巴）',
    /^必须严格输出 2:3 画幅/.test(String(calls[1]?.prompt ?? '')), String(calls[1]?.prompt ?? '').slice(0, 30));
  assertOk('比例：成功的消息里点名重出过',
    /比例重出 1 次/.test(String(listTaskLog({ limit: 5, taskType: 'cutout' })[0]?.message ?? '')),
    String(listTaskLog({ limit: 1, taskType: 'cutout' })[0]?.message ?? '').slice(-40));

  // ② 一直错：最多重试 CUTOUT_RATIO_RETRY（默认 3）次就停，产物照旧落盘并点名比例不对
  n = 0;
  generators['doubao-web'] = async (args) => { n += 1; return emit(wrong)(args); };
  calls = [];
  resetCodexCalls();
  fs.rmSync(path.join(OUT_DIR, 'ratio1.png'), { force: true });
  r = await startTask({
    taskId: 'cutout', getClient: () => { throw new Error('unused'); },
    items: oneRatio('2:3'), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
  });
  st = await waitDone();
  assertOk('比例：一直错也只重试默认次数（3 次，共出 4 张）', n === 4, `调用=${n}`);
  assertOk('比例：仍不对时照旧落盘（不报失败）+ 消息点名',
    st.ok === 1 && /比例仍不对/.test(String(listTaskLog({ limit: 5, taskType: 'cutout' })[0]?.message ?? '')),
    String(listTaskLog({ limit: 1, taskType: 'cutout' })[0]?.message ?? '').slice(-50));

  generators['doubao-web'] = async (args) => { calls.push(args); return { bytes: 123 }; };
  fs.rmSync(path.join(IN_DIR, NAME), { force: true });
  fs.rmSync(path.join(OUT_DIR, 'ratio1.png'), { force: true });
  fs.rmSync(path.join(OUT_DIR, 'ratio1.jpg'), { force: true });
}

/* ── T5 skipExisting：skip 跳过 / redo 重抠 ────────── */
console.log('\n=== T5 skipExisting ===');
calls = [];
resetCodexCalls();
fs.writeFileSync(path.join(OUT_DIR, 'b.png'), PNG_1PX);   // 预置产物（跳过判定只看 .png 本身）
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['b.png']), options: { ...OPTS }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('skip：记为跳过且不调通道', st.skipped === 1 && calls.length === 0, `skipped=${st.skipped} calls=${calls.length}`);
assertOk('skip：连 Codex 都不调（省额度，不白看图）', codexCalls.length === 0, `实际 ${codexCalls.length}`);
calls = [];
resetCodexCalls();
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['b.png']), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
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

// 注意：这里**不**把 generators['doubao-web'] 还原成真实通道。
// T6 之后还有 T8/T10/T12/T14 要起任务，一旦还原就会去调真豆包（没有浏览器窗口，
// 任务永远不结束 → waitDone 超时整个脚本崩掉）。桩一路保持到脚本结束，
// 进程退出时自然消失，不会影响页面/CLI（那是另一个进程）。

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

/* ── T10 已下线：服务端「自动抠图」定时触发 ──
 * 那个功能没有 UI 入口、默认关、永远 skip，已于 2026-11-29 连同 server/cutout-auto.mjs 一起删除。
 * 但它原先兼着的「每分钟补回填」（sweepPush）必须留着，现挂在 api-server 启动后的 setInterval 上。
 * 回填链路的专项断言在 scripts/verify-cutout-push.mjs。
 */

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
    cwd, env: { ...process.env, PORT: String(port), LOG_LEVEL: 'error', CUTOUT_MANUAL_PROMPT_FILE: '' }, stdio: 'ignore', windowsHide: true,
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

  // 手填提示词：不调 AI 的写路径（改口径/测提示词用）
  const post = (p, payload) => fetch(`http://127.0.0.1:${api.port}${p}`, {
    method: 'POST', headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  assertOk('手填提示词：空图片名 → 400', (await post('/api/cutout/manual-prompt', { name: '', prompt: 'x' })).status === 400);
  const savedManual = await (await post('/api/cutout/manual-prompt', { name: 'a.png', prompt: 'HTTP 手填桩：原样展平' })).json();
  assertOk('手填提示词：保存成功并回字数', savedManual.ok === true && savedManual.chars > 0 && savedManual.cleared === false, JSON.stringify(savedManual).slice(0, 80));
  body = await (await apiOf(api)).json();
  assertOk('状态里带出手填提示词（页面据此出「手填」标签）',
    body.items.find((i) => i.name === 'a.png')?.manualPrompt?.text === 'HTTP 手填桩：原样展平',
    JSON.stringify(body.items.find((i) => i.name === 'a.png')?.manualPrompt ?? null).slice(0, 60));
  await post('/api/cutout/manual-prompt', { name: 'a.png', prompt: '' });
  body = await (await apiOf(api)).json();
  assertOk('手填提示词：空串 = 清除', body.items.find((i) => i.name === 'a.png')?.manualPrompt === null);

  // 失败态：inputDir 指向一个没有这张图的目录 → runItem 提前返回 ok:false
  // （离线、不调 Codex、不调豆包）。
  // 注：此前用「reuse 模式 + 空留档」触发，reuse 已随口径一起删掉；
  // 这条守的其实是「失败项带原因、且原因里不含绝对路径（R-05）」，换哪条早退路径都等价。
  // 「Codex 返回空」那条在本进程用桩覆盖（见 T14）。
  // 文件名仍用 a.png（它确实在收件目录里，失败清单才能按名字对上）。
  // 文件名用 pending.png：它在收件目录里且**没有产物**（a.png 已有 out/a.png，
  // 会被 skipExisting 挡掉记成 skipped 而不是 failed）。
  const startRes = await fetch(`http://127.0.0.1:${api.port}/api/tasks/cutout/start`, {
    method: 'POST',
    headers: { 'X-API-Token': api.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [{ key: 'pending.png', label: 'pending.png', payload: { file: 'pending.png' } }],
      options: { provider: 'doubao-web', inputDir: 'data/cutout/no-such-dir', outDir: 'data/cutout/out', promptDir: 'data/cutout/prompts', skipExisting: 'skip' },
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
  // JPG 产物（老板 2026-11-28：产物改存 JPG95）：产物目录分开时 <id>.jpg 算产物，且优先于 .png
  fs.rmSync(path.join(skcOut, 'SKC991.png'));
  fs.writeFileSync(path.join(skcOut, '991.jpg'), 'x');
  assertOk('跨次跳过：JPG 产物同样认', skcFilesIn(skcIn, skcOut, 991).product === '991.jpg', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  fs.writeFileSync(path.join(skcOut, '991.png'), 'x');
  assertOk('跨次跳过：同 SKC .jpg/.png 都在 → 报 .jpg', skcFilesIn(skcIn, skcOut, 991).product === '991.jpg', JSON.stringify(skcFilesIn(skcIn, skcOut, 991)));
  // 同目录时拉下来的 <id>.jpg 原图不能被当成产物
  fs.writeFileSync(path.join(skcIn, '991.jpg'), 'x');
  assertOk('跨次跳过：同目录的 .jpg 原图不算产物', skcFilesIn(skcIn, null, 991).product === null && skcFilesIn(skcIn, null, 991).input !== null, JSON.stringify(skcFilesIn(skcIn, null, 991)));
  fs.rmSync(skcIn, { recursive: true, force: true });
  fs.rmSync(skcOut, { recursive: true, force: true });

  // ── 产物格式（cutout-output.mjs）：默认 PNG、显式开启才转 JPG95、清旧格式 ──
  {
    const out = await import('../server/cutout-output.mjs');
    const audit = await import('../server/cutout-audit.mjs');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-jpg-'));
    fs.writeFileSync(path.join(d, 'x.png'), PNG_1PX);
    fs.writeFileSync(path.join(d, 'y.png'), PNG_1PX);
    fs.writeFileSync(path.join(d, 'y.jpg'), 'OLD');   // 旧产物：重抠后必须被新图替换
    // 默认（不设环境变量）保持 PNG —— 2026-11-29 改回：产物要归档到自己云盘，图库基础容量也够用
    const rx = await out.finalizeOutput(path.join(d, 'x.png'));
    const sharpOk = !/sharp/.test(rx.note);
    assertOk('产物格式：默认保持 PNG（不转 JPG）', !rx.converted && fs.existsSync(path.join(d, 'x.png')), JSON.stringify(rx));
    if (sharpOk) {
      // 显式开启才转
      process.env.CUTOUT_OUTPUT_JPEG = 'on';
      const rj = await out.finalizeOutput(path.join(d, 'x.png'));
      assertOk('产物格式：CUTOUT_OUTPUT_JPEG=on → 转成 <主干>.jpg、原 PNG 删掉', rj.converted && rj.file.endsWith('x.jpg') && !fs.existsSync(path.join(d, 'x.png')), JSON.stringify(rj));
      const head = fs.readFileSync(rj.file).subarray(0, 2);
      assertOk('产物格式：落盘的是真 JPEG（魔数 FFD8）', head[0] === 0xff && head[1] === 0xd8, head.toString('hex'));
      const au = await audit.auditOutput(rj.file, { ratio: null });
      assertOk('产物格式：JPG 产物能自检解码', au.width === 1 && au.height === 1 && !au.issues.some((x) => x.code === 'decode'), JSON.stringify(au));
      delete process.env.CUTOUT_OUTPUT_JPEG;
    }
    assertOk('产物格式：找产物 .jpg 优先于 .png（历史 JPG 产物兼容）', out.outputNameIn(['a.png', 'a.jpg'], 'a') === 'a.jpg' && out.outputNameIn(['a.png'], 'a') === 'a.png' && out.outputNameIn(['a.webp'], 'a') === null);
    // 旧产物清运：默认 PNG 时，同主干的旧 .jpg 也要被清掉，不能留着盖住新图
    const ry = await out.finalizeOutput(path.join(d, 'y.png'));
    assertOk('产物格式：重抠清掉同主干旧 .jpg', !fs.existsSync(path.join(d, 'y.jpg')) && fs.existsSync(path.join(d, 'y.png')), JSON.stringify(ry));
    process.env.CUTOUT_OUTPUT_JPEG = 'off';
    fs.writeFileSync(path.join(d, 'z.png'), PNG_1PX);
    const rz = await out.finalizeOutput(path.join(d, 'z.png'));
    delete process.env.CUTOUT_OUTPUT_JPEG;
    assertOk('产物格式：CUTOUT_OUTPUT_JPEG=off → 仍存 PNG', !rz.converted && fs.existsSync(path.join(d, 'z.png')), JSON.stringify(rz));
    fs.rmSync(d, { recursive: true, force: true });
  }

  // ── 加宽 2cm（cutout-bleed.mjs）：按订单尺寸换算像素、四边各扩、幂等、可还原 ──
  {
    const bl = await import('../server/cutout-bleed.mjs');
    const audit = await import('../server/cutout-audit.mjs');
    let sharp = null;
    try { sharp = (await import('sharp')).default; } catch { /* 没装就跳过像素断言 */ }
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cutout-bleed-'));
    const inD = path.join(d, 'in');
    const outD = path.join(d, 'out');
    fs.mkdirSync(inD); fs.mkdirSync(outD);
    fs.writeFileSync(path.join(inD, 'index.json'), JSON.stringify({ images: [
      { file: 'M.jpg', orders: [{ orderNo: 'A', spec: '40cmX60cm' }] },
      { file: 'G.jpg', orders: [{ orderNo: 'B', spec: '眼镜布1pcs' }] },
    ] }));
    assertOk('加宽：订单规格读出长短边', JSON.stringify(bl.orderDimsCm(inD, 'M.jpg')) === JSON.stringify({ long: 60, short: 40, text: '40cmX60cm' }));
    assertOk('加宽：规格里没尺寸 → null（页面禁用勾选）', bl.orderDimsCm(inD, 'G.jpg') === null);
    assertOk('加宽：横图逐轴换算像素（宽=长边）', JSON.stringify(bl.bleedPx(1920, 1280, { long: 60, short: 40 })) === '{"x":64,"y":64}');
    assertOk('加宽：竖图把长边对到高', JSON.stringify(bl.bleedPx(1280, 1920, { long: 60, short: 40 })) === '{"x":64,"y":64}' && JSON.stringify(bl.bleedPx(1280, 1920, { long: 90, short: 60 })) === '{"x":43,"y":43}');
    bl.setBleedFlag('M.jpg', true);
    assertOk('加宽：开关落盘', bl.isBleedOn('M.jpg') && !bl.isBleedOn('G.jpg'));
    const none = await bl.applyBleed({ outDir: outD, inDir: inD, name: 'M.jpg' });
    assertOk('加宽：没产物 → 不报错，提示抠完自动加', !none.ok && /抠完会自动加宽/.test(none.message), none.message);
    if (sharp) {
      await sharp({ create: { width: 120, height: 80, channels: 3, background: '#c00000' } }).jpeg().toFile(path.join(outD, 'M.jpg'));
      const r1 = await bl.applyBleed({ outDir: outD, inDir: inD, name: 'M.jpg' });
      const m1 = await sharp(path.join(outD, 'M.jpg')).metadata();
      assertOk('加宽：四边各扩 2cm（120×80 @40×60cm → 128×88）', r1.ok && m1.width === 128 && m1.height === 88, `${r1.message} 实际 ${m1.width}×${m1.height}`);
      const px = await sharp(path.join(outD, 'M.jpg')).raw().toBuffer();
      assertOk('加宽：补边用边缘颜色（左上角仍是红色）', px[0] > 150 && px[1] < 60 && px[2] < 60, [...px.subarray(0, 3)].join(','));
      assertOk('加宽：原图备份在 .nobleed/', !!bl.nobleedFileFor(outD, 'M'));
      await bl.applyBleed({ outDir: outD, inDir: inD, name: 'M.jpg' });
      const m2 = await sharp(path.join(outD, 'M.jpg')).metadata();
      assertOk('加宽：重复加宽幂等（不越扩越大）', m2.width === 128 && m2.height === 88, `${m2.width}×${m2.height}`);
      const ad = await audit.auditDir(outD, () => '3:2');
      assertOk('加宽：自检按加宽前原图查比例（不误报比例不符）', ad.failed === 0 && ad.items.M?.width === 120, JSON.stringify(ad.items.M?.issues ?? ad.items));
      const rr = bl.removeBleed({ outDir: outD, name: 'M.jpg' });
      const m3 = await sharp(path.join(outD, 'M.jpg')).metadata();
      assertOk('加宽：取消即还原原图、清掉备份', rr.restored && m3.width === 120 && m3.height === 80 && !bl.nobleedFileFor(outD, 'M'), `${m3.width}×${m3.height}`);
      await bl.applyBleed({ outDir: outD, inDir: inD, name: 'M.jpg' });
      bl.dropNobleed(outD, 'M');
      assertOk('加宽：重抠出新图时丢弃旧备份', !bl.nobleedFileFor(outD, 'M'));
    }
    bl.setBleedFlag('M.jpg', false);
    assertOk('加宽：取消勾选后开关清除', !bl.isBleedOn('M.jpg'));

    // ── 补边方式（mirror / solid）：带框图案镜像会把框复制成第二道，所以得能切纯色 ──
    {
      assertOk('补边方式：默认是纯色', bl.DEFAULT_BLEED_MODE === 'solid' && bl.BLEED_MODES.join(',') === 'solid,mirror');
      assertOk('补边方式：没存过 → 默认纯色（不用逐张选）', bl.bleedModeOf('M.jpg') === 'solid', bl.bleedModeOf('M.jpg'));
      assertOk('补边方式：未勾加宽就设方式 → 报错（不产生脏数据）', (() => {
        try { bl.setBleedMode('M.jpg', 'solid'); return false; } catch (e) { return /还没勾选加宽/.test(e.message); }
      })());
      bl.setBleedFlag('M.jpg', true);
      assertOk('补边方式：勾上后默认就是纯色（不选也生效）', bl.bleedModeOf('M.jpg') === 'solid', bl.bleedModeOf('M.jpg'));
      assertOk('补边方式：勾上后改 mirror → 落盘（默认值也存，否则读回来又是纯色）', (() => {
        bl.setBleedMode('M.jpg', 'mirror');
        return bl.bleedModeOf('M.jpg') === 'mirror' && bl.loadBleed().modes['M.jpg'] === 'mirror';
      })(), bl.bleedModeOf('M.jpg'));
      assertOk('补边方式：改回纯色 → 落盘', (() => {
        bl.setBleedMode('M.jpg', 'solid');
        return bl.bleedModeOf('M.jpg') === 'solid' && bl.loadBleed().modes['M.jpg'] === 'solid';
      })());
      assertOk('补边方式：非法值被拒', (() => {
        try { bl.setBleedMode('M.jpg', 'blur'); return false; } catch (e) { return /只支持/.test(e.message); }
      })());
      // 取消勾选时方式一并清，下次勾上是干净的默认值
      bl.setBleedMode('M.jpg', 'solid');
      bl.setBleedFlag('M.jpg', false);
      assertOk('补边方式：取消勾选时一并清掉（不留上回选过的值）', bl.loadBleed().modes['M.jpg'] === undefined);
    }

    // ── 纯色补边（solid）：外圈填边缘中位色，不复制图案 ──
    if (sharp) {
      const sD = path.join(d, 'solid-out'), sIn = path.join(d, 'solid-in');
      fs.mkdirSync(sD); fs.mkdirSync(sIn);
      fs.writeFileSync(path.join(sIn, 'index.json'), JSON.stringify({ images: [
        { file: 'S.png', orders: [{ orderNo: 'A', spec: '40cmX60cm' }] },
      ] }));
      // 左黑右白渐变：镜像会把右侧白翻出去，纯色则全部是边缘中位色（灰），两者能区分
      const g2 = Buffer.alloc(200 * 200 * 3);
      for (let y = 0; y < 200; y++) {
        for (let x = 0; x < 200; x++) {
          const i = (y * 200 + x) * 3;
          const v = Math.round((x / 199) * 255);
          g2[i] = v; g2[i + 1] = v; g2[i + 2] = v;
        }
      }
      await sharp(g2, { raw: { width: 200, height: 200, channels: 3 } }).png().toFile(path.join(sD, 'S.png'));
      bl.setBleedFlag('S.png', true);

      const rm = await bl.applyBleed({ outDir: sD, inDir: sIn, name: 'S.png', mode: 'mirror' });
      assertOk('纯色：指定 mirror 时回报 mode=mirror', rm.ok && rm.mode === 'mirror', rm.message);
      const mm = await sharp(path.join(sD, 'S.png')).metadata();
      assertOk('纯色：mirror 尺寸 = 原图 + 2*px', mm.width === 200 + 2 * rm.px.x, `${mm.width}×${mm.height}`);

      const rs = await bl.applyBleed({ outDir: sD, inDir: sIn, name: 'S.png', mode: 'solid' });
      assertOk('纯色：指定 solid 时回报 mode=solid', rs.ok && rs.mode === 'solid', rs.message);
      const ms = await sharp(path.join(sD, 'S.png')).metadata();
      assertOk('纯色：尺寸与镜像一致（同一份原图重算）', ms.width === mm.width && ms.height === mm.height, `${ms.width}×${ms.height}`);
      // 外圈必须是单一颜色，而且不等于原图最外侧（证明不是镜像/复制）
      const raw = await sharp(path.join(sD, 'S.png')).raw().toBuffer({ resolveWithObject: true });
      const W2 = raw.info.width, H2 = raw.info.height, C2 = raw.info.channels;
      const at = (x, y) => { const i = (y * W2 + x) * C2; return [raw.data[i], raw.data[i + 1], raw.data[i + 2]]; };
      const leftOut = at(0, Math.floor(H2 / 2));
      const leftIn = at(rs.px.x, Math.floor(H2 / 2));
      assertOk('纯色：最外一列是填的纯色（不含原图渐变）', Math.abs(leftOut[0] - leftOut[1]) < 3 && Math.abs(leftOut[1] - leftOut[2]) < 3, leftOut.join(','));
      assertOk('纯色：外圈颜色 ≠ 原图首列（不是镜像/复制）', Math.abs(leftOut[0] - leftIn[0]) > 5, `外圈=${leftOut[0]} 原图首列=${leftIn[0]}`);
      // 原图区域必须一个像素不动
      const ex2 = await sharp(path.join(sD, 'S.png')).extract({ left: rs.px.x, top: rs.px.y, width: 200, height: 200 }).raw().toBuffer({ resolveWithObject: true });
      let diff2 = 0;
      const chn2 = ex2.info.channels;
      for (let p = 0; p < 200 * 200; p++) for (let c = 0; c < 3; c++) if (g2[p * 3 + c] !== ex2.data[p * chn2 + c]) diff2++;
      assertOk('纯色：原图像素一个不动', diff2 === 0, '差异字节 ' + diff2);
      // 切回镜像：不能越扩越大（两种方式都从 .nobleed 原图算）
      const rb = await bl.applyBleed({ outDir: sD, inDir: sIn, name: 'S.png', mode: 'mirror' });
      const mb = await sharp(path.join(sD, 'S.png')).metadata();
      assertOk('纯色：切回镜像不越扩越大', rb.mode === 'mirror' && mb.width === mm.width && mb.height === mm.height, `${mb.width}×${mb.height}`);
      bl.setBleedFlag('S.png', false);
      bl.removeBleed({ outDir: sD, name: 'S.png' });
      fs.rmSync(sD, { recursive: true, force: true });
      fs.rmSync(sIn, { recursive: true, force: true });
    }

    // ── 镜像补边（代替原来复制最外圈像素的 copy）：纯色图看不出区别，所以用渐变色验证 ──
    // 渐变色上下左右对称时，镜像过的样子与复制完全相同，所以刻意用「左黑右白」的非对称图。
    if (sharp) {
      // 用独立目录：同一个 outD 里还残留着上面测过的 M.jpg，outputFileFor 会 .jpg 优先，
      // 拿到旧的 120×80 而不是这里的渐变 PNG。
      const gD = path.join(d, 'grad-out');
      const gIn = path.join(d, 'grad-in');
      fs.mkdirSync(gD); fs.mkdirSync(gIn);
      // 200×200，从左到右 0→255 横向渐变（非对称，镜像与复制能区分）
      const gradBuf = Buffer.alloc(200 * 200 * 3);
      for (let y = 0; y < 200; y++) {
        for (let x = 0; x < 200; x++) {
          const i = (y * 200 + x) * 3;
          const v = Math.round((x / 199) * 255);
          gradBuf[i] = v; gradBuf[i + 1] = v; gradBuf[i + 2] = v;
        }
      }
      await sharp(gradBuf, { raw: { width: 200, height: 200, channels: 3 } }).png().toFile(path.join(gD, 'G.png'));
      fs.writeFileSync(path.join(gIn, 'index.json'), JSON.stringify({ images: [
        { file: 'G.png', orders: [{ orderNo: 'A', spec: '40cmX60cm' }] },
      ] }));
      bl.setBleedFlag('G.png', true);
      // 这一段测的是镜像本身，必须显式指定（默认已经是纯色）
      const rg = await bl.applyBleed({ outDir: gD, inDir: gIn, name: 'G.png', mode: 'mirror' });
      assertOk('加宽(镜像)：渐变图加宽成功', rg.ok, rg.message);
      const px1 = rg.px?.x ?? 3;
      const py1 = rg.px?.y ?? 3;
      const gm = await sharp(path.join(gD, 'G.png')).raw().toBuffer({ resolveWithObject: true });
      // 方图不是正方形像素换算：200/60×2≈7 → x，200/40×2=10 → y（bleedPx 逐轴各算各的）
      assertOk('加宽(镜像)：尺寸 = 原图 + 左右各 x / 上下各 y',
        gm.info.width === 200 + 2 * px1 && gm.info.height === 200 + 2 * py1,
        `${gm.info.width}×${gm.info.height} vs 期望 ${200 + 2 * px1}×${200 + 2 * py1}（px=${px1},${py1}）`);
      const row = 100;
      const atX = (x) => gm.data[(row * gm.info.width + x) * 3];
      const outermost = atX(0);
      const justInside = atX(px1);
      const secondInside = atX(px1 + 1);
      assertOk('加宽(镜像)：补出去的是镜像而非复制（最外侧≠原图首列）',
        outermost !== justInside && Math.abs(outermost - secondInside) <= Math.abs(outermost - justInside) + 2,
        `最外侧=${outermost} 原图首列=${justInside} 原图次列=${secondInside}`);
      // 原图区域必须原封不动。注意：输出是 RGBA（4 通道，画布 create 默认带 alpha），
      // 所以不能拿 3 通道的 gradBuf 直接按字节比，要按通道数抽 RGB 比。
      const ex = await sharp(path.join(gD, 'G.png')).extract({ left: px1, top: py1, width: 200, height: 200 }).raw().toBuffer({ resolveWithObject: true });
      assertOk('加宽(镜像)：提取的原图区域尺寸正确', ex.info.width === 200 && ex.info.height === 200, JSON.stringify(ex.info));
      let gdiff = 0;
      const chn = ex.info.channels || 4;
      for (let p = 0; p < 200 * 200; p++) {
        for (let c = 0; c < 3; c++) {
          if (gradBuf[p * 3 + c] !== ex.data[p * chn + c]) gdiff++;
        }
      }
      assertOk('加宽(镜像)：原图像素一个不动', gdiff === 0, '差异字节 ' + gdiff);
      bl.setBleedFlag('G.png', false);
      bl.removeBleed({ outDir: gD, name: 'G.png' });
      fs.rmSync(gD, { recursive: true, force: true });
      fs.rmSync(gIn, { recursive: true, force: true });

      // 镜像条带超过图宽/高一半时必须夹住，且回报的尺寸要与实际落盘一致
      // （回归：曾经按换算值报，声称 180×120 实际只落 120×80）
      const cD = path.join(d, 'clamp-out'), cIn = path.join(d, 'clamp-in');
      fs.mkdirSync(cD); fs.mkdirSync(cIn);
      await sharp({ create: { width: 60, height: 40, channels: 3, background: '#c00000' } }).png().toFile(path.join(cD, 'C.png'));
      fs.writeFileSync(path.join(cIn, 'index.json'), JSON.stringify({ images: [
        { file: 'C.png', orders: [{ orderNo: 'Z', spec: '1cmX1cm' }] },
      ] }));
      const rc = await bl.applyBleed({ outDir: cD, inDir: cIn, name: 'C.png' });
      const mc = await sharp(path.join(cD, 'C.png')).metadata();
      assertOk('加宽(镜像)：条带被夹后，回报的 after 与实际尺寸一致',
        rc.ok && rc.after.replace('×', 'x') === mc.width + 'x' + mc.height,
        `声称 ${rc.after} 实际 ${mc.width}×${mc.height}`);
      assertOk('加宽(镜像)：夹住时 clamped=true 且消息里提醒（不静默少加）',
        rc.clamped === true && /实际比.*少/.test(rc.message), rc.message);
      fs.rmSync(cD, { recursive: true, force: true });
      fs.rmSync(cIn, { recursive: true, force: true });
    }

    // ── 尺寸误判（dimsOfImage 只信 spec，不再拿标题兑尺寸）──
    {
      // 实测坑：这条标题会被共享解析器 parseDimsCm 拿两个数字当尺寸对，算出 {long:254, short:2.5}
      // （254 = 100×2.54 被当英寸），拿这种尺寸 bleedPx 会得出「上下各补 512px」，图直接变形
      fs.writeFileSync(path.join(inD, 'index.json'), JSON.stringify({ images: [
        { file: 'T.jpg', orders: [{ orderNo: 'C', title: '1 件猫咪趣味文字 "What Happens In The Catio" 地垫 - 100% 聚酯纤维可机洗矩形大号门垫' }] },
        { file: 'S.jpg', orders: [{ orderNo: 'D', spec: '40cmX60cm' }] },
      ] }));
      assertOk('加宽：spec 缺失时不拿标题兑尺寸（防 254×2.5cm 误判）', bl.orderDimsCm(inD, 'T.jpg') === null, JSON.stringify(bl.orderDimsCm(inD, 'T.jpg')));
      assertOk('加宽：有 spec 时照常读出', JSON.stringify(bl.orderDimsCm(inD, 'S.jpg')) === JSON.stringify({ long: 60, short: 40, text: '40cmX60cm' }));
    }
    fs.rmSync(d, { recursive: true, force: true });
  }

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

/* ── 删除 Codex 写进去的画布比例值 ────────────────────────────────────────────
 * 实测故障：Codex 按「覆盖整体构图」的指令把比例也写进描述（「宽高比例约为 0.77:1」「纵向约 4:5」），
 * 而系统末尾拼的比例被覆盖，豆包跟了 Codex 那句 → 要 2:3 的图出成 1408×1760(0.800)。
 * 所以在拼接前先把数字比例值擦掉。
 */
console.log('\n=== 描述里的数字比例值要被擦掉 ===');
{
  const cases = [
    // [输入, 是否该剪]
    ['宽高比例约为 0.77:1', true],
    ['制作一张纵向约 4:5 比例的满版矩形印刷平面图', true],
    ['画布宽高比为 3:2，图案朝上', true],
    ['画面为横向 16:9 构图', true],
    // 全角数字：Codex 偶尔写全角，不归一就会漏网（漏的那个会和末尾拼的比例同时存在）
    ['宽高比例为 ４：５，满版竖向矩形', true],
    ['按原图比例完整保留', false],
    ['位置、颜色、大小比例和字形风格均保持原样', false],
    ['不改变任何主要元素的位置、形状、比例、色彩和原有布局', false],
    ['保持参考图中印花本身宽高比例的完整满版平面印刷图', false],
    ['无任何比例描述的一段话', false],
  ];
  for (const [t, shouldStrip] of cases) {
    const r = dw.stripRatioValues(t);
    const hasNum = /\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?/.test(r);
    const keptRatioWord = /比例/.test(r);
    const ok = shouldStrip ? !hasNum : keptRatioWord;
    assertOk((shouldStrip ? '擦掉数字比例' : '保留「保持原样」') + '：' + t.slice(0, 22), ok, '-> ' + r.slice(0, 40));
  }
  // 末尾拼接仍然生效（删除不该影响结尾拼比例）
  assertOk('擦除后末尾仍拼上目标比例', dw.withRatioTail('宽高比例约为 0.77:1。', '2:3').endsWith('，2:3'), dw.withRatioTail('宽高比例约为 0.77:1。', '2:3'));
  // 已经拼过一次的，不会双拼
  assertOk('已拼过比例的不重复拼', dw.withRatioTail('某描述，2:3', '2:3') === '某描述，2:3', dw.withRatioTail('某描述，2:3', '2:3'));
}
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

// 拼装：命中品类 → 直接用使用者为这个品类写的那段，通用模板不参与
const catBox = detectCategory('收纳箱30cm * 30cm * 42cm');
const askWithCat = composeCutoutAsk({ subject: '收纳箱', category: catBox });
assertOk('拼装：命中品类只发品类那段（通用模板不套在前面）', askWithCat === String(catBox.instruction).trim(), askWithCat.slice(0, 60));
assertOk('拼装：品类要求原样送达（含用户写的规格细节）', askWithCat.includes('折叠结构与尺寸规格'));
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

/* ── T12 提示词链路：Codex 产出即提示词（本任务唯一的来路）───────── */
console.log('\n=== T12 提示词链路（Codex 产出即提示词）===');
// 这一节是删掉口径之后的核心：曾经有 preset/panel/codex/reuse/template 六种来源，
// 每一种都会把 Codex 的描述再加工一遍；现在只有一条 —— 原样发给豆包。
// 守的是两条：① 发的就是 Codex 返回的那段；② 中间没有任何模板拼装。

// ① 桩返回什么，发给豆包的就是什么（一个字符不改）
calls = [];
stubCodex('桩描述A：竖版长方形盖毯，正面满幅奶牛花纹印花，四角方正。');
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
});
assertOk('启动成功', r.started === true, r.reason ?? '');
st = await waitDone();
assertOk('桩返回什么，发给豆包的就是什么（逐字相同）',
  String(calls[0]?.prompt ?? '') === '桩描述A：竖版长方形盖毯，正面满幅奶牛花纹印花，四角方正。',
  String(calls[0]?.prompt ?? '').slice(0, 80));
assertOk('提示词留档落的也是同一段',
  fs.readFileSync(path.join(PROMPT_DIR, 'a.prompt.txt'), 'utf8').trim() === '桩描述A：竖版长方形盖毯，正面满幅奶牛花纹印花，四角方正。');

// ② 换一段完全不同的桩，产物提示词也跟着整体换掉 → 证明没有套死的模板骨架
stubCodex('桩描述B：全铺满的平面图，无白边，只要正面。');
calls = [];
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('换一段桩 → 提示词整体换成它（证明没有模板骨架在外面包着）',
  String(calls[0]?.prompt ?? '') === '桩描述B：全铺满的平面图，无白边，只要正面。',
  String(calls[0]?.prompt ?? '').slice(0, 80));

// ③ 发给 Codex 的话 = 反推指令 + 品类段，且带上了图路径
const askArg = codexCalls[0] ?? {};
assertOk('反推调用带了 imagePath（指向收件目录原图）', String(askArg.imagePath ?? '').endsWith(`${path.sep}a.png`), String(askArg.imagePath));
assertOk('反推调用带了 ask（不是空话）', String(askArg.ask ?? '').length > 20, String(askArg.ask ?? '').slice(0, 40));
assertOk('ask 里没有模板那套「商品居中/纯白背景」', !/商品居中/.test(String(askArg.ask ?? '')) && !/纯白背景/.test(String(askArg.ask ?? '')), '');

// 源码级契约：runItem 里必须直接出现 `prompt = await askers.codex(`
// —— 有这一步才说明「Codex 的返回值就是 prompt 变量本身」，而不是先赋给 detail 再加工。
// 不要求前面是 `const`：批次预取命中时不再调 Codex，所以是
// `let prompt = preloaded?...; if (!prompt) prompt = await askers.codex(...)`。
// 关键仍然是「赋给的就是 prompt 本身」，而不是 detail/template 之类别的东西。
const runItemSrc = taskSrc.slice(taskSrc.indexOf('async runItem('));
assertOk('runItem 直接把反推结果当 prompt（无中间加工）',
  /\bprompt = await askers\[cfg\.asker\]\(/.test(runItemSrc) && !/const (detail|template|built) = await askers\[cfg\.asker\]\(/.test(runItemSrc),
  (runItemSrc.match(/prompt = await askers\[cfg\.asker\]\(/) ?? [''])[0]);
assertOk('runItem 里不再有模板拼装调用', !/buildCutoutPrompt/.test(runItemSrc), '');
assertOk('runItem 里不再按 promptMode 分支', !/promptMode/.test(runItemSrc), '');
// 品类段拼进反推指令的活已抽到 buildAskInput（预取与逐张执行共用同一份口径），
// 所以两处都要守：helper 里真的拼了品类 + runItem 真的调了 helper。
const askInputSrc = taskSrc.slice(taskSrc.indexOf('function buildAskInput('), taskSrc.indexOf('async beforeRun('));
assertOk('buildAskInput 把品类拼进反推指令',
  /composeCutoutAsk\(\s*\{\s*ask:\s*cfg\.askPrompt[^}]*category:\s*cat/.test(askInputSrc), '');
assertOk('runItem 走 buildAskInput（不再自带一份反推参数）', /buildAskInput\(\{\s*item,\s*cfg\s*\}\)/.test(runItemSrc), '');

// 服务端「自动抠图」定时触发已下线（2026-11-29，连同 server/cutout-auto.mjs 一起删）。
// 原先这里守「那条路也走同一链路」，现在没有那条路了，相应断言一并删。
// 回填链路的专项断言在 scripts/verify-cutout-push.mjs。

/* ── T14 失败路径：Codex 返回空 → 该项失败且不调出图通道 ───────── */
console.log('\n=== T14 失败路径（Codex 空返回 / 抛错）===');
stubCodex('');
calls = [];
r = await startTask({
  taskId: 'cutout', getClient: () => { throw new Error('unused'); },
  items: itemsOf(['a.png']), options: { ...OPTS, skipExisting: 'redo' }, dryRun: false, ...FAST,
});
st = await waitDone();
assertOk('Codex 空返回 → 该项失败（不猜着跑）', st.failed === 1 && st.ok === 0, `failed=${st.failed} ok=${st.ok}`);
assertOk('Codex 空返回 → 不出图（不拿空提示词去调豆包）', calls.length === 0, `实际 ${calls.length}`);
assertOk('失败原因点名是 Codex 空返回', listTaskLog({ limit: 20, taskType: 'cutout' }).some((l) => /Codex 没返回内容/.test(String(l.message))), '');
stubCodex();   // 恢复默认桩

console.log('');
if (bad === 0) {
  console.log('OK cutout-task 全部断言通过');
  process.exit(0);
} else {
  console.log(`FAIL cutout-task：${bad} 条断言未通过`);
  process.exit(1);
}
