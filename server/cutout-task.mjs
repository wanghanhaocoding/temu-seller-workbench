/**
 * 自动抠图任务
 *
 * 把「发货前把商品原图抠成商品图」这条链路搬进工具：
 *   收件目录里的商品原图 → Codex 看图反推商品主体描述 → 拼进正向抠图模板
 *     → 豆包网页版图生图（免费通道）→ 透明底/白底 PNG 落盘
 *
 * 为什么挂在通用任务引擎下：进度/停止/续跑/日志/失败清单/上限护栏这套东西引擎已经全有了
 * （见 server/task-runner.mjs 顶部契约），这里只需要写三件事 —— 注册定义、列候选、runItem。
 *
 * 与 POD 出图的相同点与不同点：
 *   · 同样 `needsTemu: false`（不碰 Temu，没登录态也能跑）
 *   · 「演练」（dryRun）= 只出提示词、不出图，并把提示词写进 promptDir 留档。
 *     **页面已不再走「先演练再真执行」那两步**：手动点一次就直接出图，
 *     codex 模式本身串行做「看图反推 → 出图 → 落档」，多跑一遍演练只是把同一件事做两次。
 *     演练保留为底层能力（接口/自检用）。
 *   · promptMode='reuse' 仍在：给「想用上次那段提示词重抠」和自检（避开 Codex 非确定性）用
 *   · promptMode='preset'：用监控页开关里那份预设提示词（server/cutout-preset.mjs），
 *     整链路不调 Codex —— 提示词已经调稳、或这批图是同一种商品时用它
 *   · 默认通道走豆包网页版（免费）；ark 是按张付费的备选，默认不用
 *
 * ⚠ 抠图模板是**正向**的（保留商品主体、去掉背景），与 taojin-pull.mjs 里那段
 *   「抠印刷图案」的模板语义相反（那句会把商品实物去掉），不要照抄那边。
 *
 * ⚠ 背景口径的来源：`data/evidence/cutout-probe.json`（TASK-001 免费探针的实测结论）。
 *   有证据 → 按证据定 transparent/white；**没有证据 → 默认 white**（不在无证据时对外宣称透明底）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerTask } from './task-runner.mjs';
import { askCodex } from './pod-image/prompt.mjs';
import { categoryForImage, categoryAskSuffix, loadCategories } from './cutout-categories.mjs';
import { categoryFor } from './cutout-category-override.mjs';
import { loadPreset, applyPresetSubject } from './cutout-preset.mjs';
import { generateOne, DEFAULT_DOUBAO_RATIO, DOUBAO_RATIOS } from './doubao-web.mjs';

export const CUTOUT_TASK_ID = 'cutout';

/** 真执行单次硬上限（挡住「一次点掉几百张」；演练不限） */
export const REAL_MAX = 200;

export const DEFAULT_IN_DIR = 'data/cutout/in';
export const DEFAULT_OUT_DIR = 'data/cutout/out';
export const DEFAULT_PROMPT_DIR = 'data/cutout/prompts';

/** 收件目录认的图片扩展名（任务侧唯一来源；api-server 从这里导入，避免两处手抄漂移） */
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

/** TASK-001 免费探针的证据文件（背景口径的唯一依据） */
export const PROBE_EVIDENCE = 'data/evidence/cutout-probe.json';

/** 正向抠图模板（与任务同目录的 txt，改文案不用改代码） */
export const TEMPLATE_FILE = fileURLToPath(new URL('./cutout/prompt-template.txt', import.meta.url));

/**
 * 「给 GPT 的反推指令」默认文案（同目录 txt，改文案不用改代码）。
 * askPrompt 是**任务选项**（CLI / API / 任务面板可传），抠图页面不暴露这个字段：
 * 留空 = 用本文件默认；按品类另写的要求走 cutout-categories.mjs，拼在本默认值后面。
 */
export const ASK_TEMPLATE_FILE = fileURLToPath(new URL('./cutout/ask-template.txt', import.meta.url));

/** 模板缺文件时的内联兜底（TASK-001 探针也用它，保证探针不依赖本模块） */
export const CUTOUT_TEMPLATE = "生成图片：请以我提供的图片为唯一视觉参考，把画面中的{{SUBJECT}}本体完整抠出来，只保留{{SUBJECT}}本身，去掉背景、床品、家具、墙面、地板、灯光、道具、手、模特等一切非商品元素，以及投影与拍摄环境。这幅图的主题是{{SUBJECT}}。{{DETAIL}}。要求：完整保留{{SUBJECT}}的造型、比例、结构、缝线、拉链、提手、纹理与材质观感，不改变商品形状、不长高不压扁、不拉伸变形；商品表面印制的图案、文字、配色、明暗层次必须与参考图完全一致，不改字、不改色、不美化、不新增或减少任何印花元素，不做风格化重绘。把因拍摄角度或织物褶皱而变形、斜置的部分校正为正视、平整、完整的商品形态，同时按商品本身的宽高比例保留构图，不裁切商品边缘或任何细节。商品居中、完整、四边留出少量干净留白，便于后续使用。最终只输出一张去背后的商品图：背景为纯色（优先纯白，除非参考图明确是其他纯色底）、干净无杂色、无渐变、无阴影、无环境反光；画面中不出现商品之外的任何物体、道具、场景、人物、边框、水印或文字标注；不出现多视图、拼图、模糊或半透明边缘，商品轮廓干净锐利。";

/** 背景口径文案：仅 TASK-001 探针还在用（抠图任务已不再有背景参数） */

/**
 * 满版印刷面板口径（promptMode = 'panel'）的两份文件。
 *
 * 与上面的「去背景商品图」口径是**两个不同的产物**，不是同一个任务的松紧差别：
 *   · codex 口径 → 一张**去背景的商品图**（商品居中、四边留干净留白、纯白底）
 *   · panel 口径 → 一张**满版印刷平面图**（只取印字那块面板、透视矫正、
 *     相邻底色铺满四边四角、无白边）
 * 前者用于「商品主图」，后者用于「印花印刷稿」。选错口径不是「做得不准」，
 * 而是拿到的根本不是自己要的那张图 —— 所以两个口径各自一套 ask + 模板，不共用。
 */
export const PANEL_ASK_FILE = fileURLToPath(new URL('./cutout/ask-panel.txt', import.meta.url));
export const PANEL_TEMPLATE_FILE = fileURLToPath(new URL('./cutout/prompt-panel.txt', import.meta.url));

/** panel 口径问 Codex 的话（缺 ask-panel.txt 时的内联兜底） */
export const ASK_FOR_PANEL = [
  '这是一张商品实拍图：{{SUBJECT}}。我要从它上面提取一块用于 POD 印刷的满版平面图：只取{{SUBJECT}}上印着图案或文字的那一块面板，把拍摄带来的透视、倾斜与褶皱矫正成方正平整的矩形，并用相邻底色把画布四边四角全部铺满，做成无白边、可直接印刷的平面图。',
  '请你只输出【这块印花面板的超详细中文描述】这一段，它会被拼进抠图提示词里，因此必须满足：',
  '1) 一段话连续输出，不要分段、不要标题、不要编号、不要任何解释或前后缀；',
  '2) 覆盖：这是什么商品、取的是哪一块面板（它在画面中的位置、占画面的比例、以及为什么是这一块）、面板上图案的整体主题与风格、构图与各主要元素的相对位置、关键元素及其细节、画面上的文字（按原图准确拼写、字体风格、大小层级、占面板宽度的比例、行与行的相对位置）、配色与色调、明暗层次；',
  '3) 只描述这块面板上真实存在的内容，绝不新增原图没有的物体、文字、标志或装饰；',
  '4) 用于指导「忠实还原」：明确指出哪些元素、文字与布局必须保持原样。',
].join(String.fromCharCode(10));

/** panel 口径的正向模板（缺 prompt-panel.txt 时的内联兜底） */
export const PANEL_TEMPLATE = '生成图片：请以我提供的图片为唯一视觉参考，从{{SUBJECT}}上只提取印着图案或文字的那一块面板，制作一张用于 POD 印刷的矩形平面图。沿这块面板的四边定位取值范围，去除拍摄造成的梯形透视、倾斜与布面弯曲，将面板矫正为四角方正、边缘水平垂直的平视矩形，画布宽高比以矫正后的面板为准。剔除{{SUBJECT}}的其它面、拉链、提手、包边、接缝等部件，以及整个拍摄环境（房间、家具、墙面、地板、灯光、道具、手、人物）。{{DETAIL}}。要求：以原图校正后的相对位置、字形比例和行为准，将面板上的文字与图案作为一个整体放在面板中部，保持基线水平、笔画完整、字缘清晰。面板底色从受光均匀的位置取样，消除环境光色偏、阴影、反光、褶皱与角部暗部，并将同一底色连续铺满画布四边和四角，成为全幅不透明底，无白边、无透明边、无装饰边框。完整保留面板上图案与文字的配色与明暗层次，不改字、不改色、不美化、不新增或减少任何印花元素，不做风格化重绘。最终只输出一张满版印刷平面图，不出现{{SUBJECT}}实物全貌、拍摄环境、多视图、拼图、横幅、水印或文字标注。';

/** 出图通道：豆包网页版（免费，默认）| ark（按张付费备选，默认不用） */
export const PROVIDERS = [
  { value: 'doubao-web', label: '豆包网页版（免费，需先登录一次）' },
  { value: 'ark', label: '火山方舟 API（按张付费，需 Ark Key；用默认模型/尺寸）' },
];

/** 提示词来源：preset 预设 / panel 满版印刷面板 / codex 反推 / reuse 复用留档 / 只用模板骨架 */
export const PROMPT_MODES = [
  { value: 'direct', label: 'Codex 反推即提示词（产出直接用，不套模板 —— 复刻手工流程）' },
  { value: 'preset', label: '用预设提示词（监控页开关打开时生效，不调 Codex）' },
  { value: 'panel', label: '满版印刷面板：只取印字那块面板，矫正透视 + 底色铺满四角，无白边（出印刷稿用）' },
  { value: 'codex', label: 'Codex 看图反推商品描述（走已有订阅）' },
  { value: 'reuse', label: '复用留档提示词（prompts/<图名>.prompt.txt，缺失才回退 Codex）' },
  { value: 'template', label: '只用模板骨架（不反推，最省事）' },
];

/**
 * 可替换的出图通道注册表。
 * 抽出来是为了「演练/验证」能整体替换掉真实通道（桩计数），
 * 从而断言「演练绝不调 generateOne」这类硬约束。
 * ark 是付费备选，惰性导入 + 用默认模型/尺寸，避免免费主路径背上它的依赖。
 */
export const generators = {
  'doubao-web': (args) => generateOne(args),
  ark: async (args) => {
    const [{ generateAndSave }, { MODELS }] = await Promise.all([
      import('./pod-image/ark.mjs'),
      import('./pod-image/config.mjs'),
    ]);
    return generateAndSave({
      imagePath: args.imagePath, prompt: args.prompt, model: MODELS[0].id,
      size: '2K', outputFormat: 'png', outDir: args.outDir, basename: args.basename, count: 1,
    });
  },
};

export const BG_TEXT = {
  transparent: '背景完全透明（生成带透明通道的 PNG，无任何底色、无阴影残留）',
  white: '纯白背景（#FFFFFF，主体外全部为纯白，无渐变、无网格、无阴影残留）',
};

const rel = (abs) => path.relative(process.cwd(), abs).replace(/\\/g, '/');

/**
 * 背景口径：读 TASK-001 探针证据决定；无证据时**默认 white**（不无证据宣称透明底）。
 * 每次调用现读文件（探针刚跑完即生效，无需重启），返回 { background, source, evidence }。
 */
export function backgroundFromEvidence(evidenceFile = PROBE_EVIDENCE) {
  try {
    const j = JSON.parse(fs.readFileSync(path.resolve(evidenceFile), 'utf8'));
    if (j?.ok === true) return { background: 'transparent', source: 'probe-ok', evidence: j };
    return { background: 'white', source: j?.fallback === 'white-bg' ? 'probe-fallback' : 'probe-not-ok', evidence: j };
  } catch {
    return { background: 'white', source: 'no-evidence', evidence: null };
  }
}

/**
 * 给 Codex 的话术：只要「商品主体描述」这一段。
 * 与抠图模板口径一致：只要主体，背景一律不描述（背景会被去掉）。
 */
export const ASK_FOR_CUTOUT = [
  "这是一张商品实拍图：{{SUBJECT}}。我要把商品主体抠出来、去掉背景，做成一张干净的商品图。",
  "请你只输出【{{SUBJECT}}主体本身的超详细中文描述】这一段，它会被拼进抠图提示词里，因此必须满足：",
  "1) 一段话连续输出，不要分段、不要标题、不要编号、不要任何解释或前后缀；",
  "2) 覆盖：这是什么商品、外形与轮廓、结构与部件（拉链/提手/缝线/包边等）、材质与纹理、颜色与配色、表面印制的图案与文字（逐字给出原文、字体风格、大小层级与位置）、以及视角与朝向；",
  "3) 只描述这件{{SUBJECT}}主体本身，绝对不要描述背景、床品、家具、墙面、地板、灯光、道具、手、人物或拍摄环境；",
  "4) 这段描述用于「抠出商品主体后忠实还原」，请明确指出哪些外观特征必须保持原样（尤其是印字的原文与位置）。",
].join(String.fromCharCode(10));

/** 兼容别名（计划里叫 CUTOUT_ASK_FOR_DETAIL） */
export const CUTOUT_ASK_FOR_DETAIL = ASK_FOR_CUTOUT;

/** 读正向模板；缺文件时用内联兜底，保证任务仍可注册 */
export function readTemplate() {
  try {
    const t = fs.readFileSync(TEMPLATE_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* 缺文件走兜底 */ }
  return CUTOUT_TEMPLATE;
}

/** 读「给 GPT 的反推指令」默认文案；缺文件时用内联兜底 */
export function readAskTemplate() {
  try {
    const t = fs.readFileSync(ASK_TEMPLATE_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* 缺文件走兜底 */ }
  return ASK_FOR_CUTOUT;
}

/** 读 panel 口径的反推指令；缺文件时用内联兜底 */
export function readPanelAsk() {
  try {
    const t = fs.readFileSync(PANEL_ASK_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* 缺文件走兜底 */ }
  return ASK_FOR_PANEL;
}

/** 读 panel 口径的正向模板；缺文件时用内联兜底 */
export function readPanelTemplate() {
  try {
    const t = fs.readFileSync(PANEL_TEMPLATE_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* 缺文件走兜底 */ }
  return PANEL_TEMPLATE;
}

/**
 * 拼出**实际发给 Codex 的反推指令**：优先用传入的（页面里填的），空则用该口径的文件默认。
 * 支持 {{SUBJECT}} 占位，让「商品名」也能进这句指令里。
 * mode 决定「留空时用哪个默认」—— codex 与 panel 是两个口径，默认文案不同。
 */
export function buildAsk({ ask, subject = '商品', mode = 'codex' } = {}) {
  const raw = String(ask ?? '').trim() || (mode === 'panel' ? readPanelAsk() : readAskTemplate());
  return raw.replaceAll('{{SUBJECT}}', subject);
}

/**
 * 实际发给 Codex 的反推指令 = 该口径的通用指令（页面填的 / 文件默认）+ 品类专项段。
 * 拆成纯函数：品类要求按订单规格自动识别，拼装逻辑可离线断言，不依赖 Codex。
 */
export function composeCutoutAsk({ ask, subject = '商品', category, mode = 'codex' } = {}) {
  return buildAsk({ ask, subject, mode }) + categoryAskSuffix(category);
}

/** 用「模板 + 主体描述 + 背景口径」拼出最终提示词（连续一段，无换行） */
export function buildCutoutPrompt({ template, detail = '', subject = '商品' } = {}) {
  const text = String(template ?? readTemplate())
    .replaceAll('{{SUBJECT}}', subject)
    .replaceAll('{{DETAIL}}', String(detail).trim())
    .replace(/\s+/g, ' ')
    .trim();
  // 没有主体描述时把「…本身：；…」这种空占位残渣收掉（Codex 失败/只用模板时会出现）
  const out = String(detail).trim() ? text : text.replace(/：\s*([；。])/g, '$1');
  // 描述自带句末标点时避免「。。」叠句（模板里 {{DETAIL}} 后面本来就跟着句号）
  return out.replace(/([。；！？，、])\s*\1+/g, '$1');
}

/** 解析任务选项（导出以便值级断言） */
export function resolveOptions(options = {}) {
  const o = options ?? {};
  const provider = o.provider === 'ark' ? 'ark' : 'doubao-web';
  const mode = ['preset', 'panel', 'codex', 'reuse', 'template', 'direct'].includes(o.promptMode) ? o.promptMode : 'codex';
  return {
    provider,
    inputDir: o.inputDir || DEFAULT_IN_DIR,
    outDir: o.outDir || DEFAULT_OUT_DIR,
    promptDir: o.promptDir || DEFAULT_PROMPT_DIR,
    promptMode: mode,
    // 出图比例：豆包网页版只认固定档位（自动/1:1/9:16/2:3/3:4/4:3/3:2/16:9），
    // 提示词里写「按面板比例」它并不理会 —— 只能在这个选择器里设。默认 3:2。
    ratio: o.ratio || DEFAULT_DOUBAO_RATIO,
    skipExisting: o.skipExisting === 'redo' ? 'redo' : 'skip',
    // 显式传的模板优先；否则按口径取——panel 用面板模板，其余用去背景商品图模板
    template: o.promptTemplate || (mode === 'panel' ? readPanelTemplate() : readTemplate()),
    // 留空 = 用 server/cutout/ask-template.txt 的默认反推指令（见 buildAsk）
    askPrompt: String(o.askPrompt ?? '').trim(),
    subject: String(o.subject ?? '').trim() || '商品',
    maxCandidates: Math.max(1, Math.min(500, Number(o.maxCandidates) || 100)),
  };
}

/** 列出收件目录里的图片（只读，不递归、不跟随符号链接） */
export function listImagesInDir(dir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return { dir: abs, exists: false, files: [] };
  const files = fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .sort();
  return { dir: abs, exists: true, files };
}

/** 主干 → 文件列表（用于发现「同名主干不同扩展名」的产物撞名） */
function stemsOf(files) {
  const map = new Map();
  for (const f of files) {
    const stem = path.basename(f, path.extname(f));
    if (!map.has(stem)) map.set(stem, []);
    map.get(stem).push(f);
  }
  return map;
}

/** 写提示词留档；includeOut=false 时只写留档目录（演练用） */
function savePrompt(absOut, absPromptDir, basename, prompt, { includeOut = true } = {}) {
  try { fs.mkdirSync(absPromptDir, { recursive: true }); } catch { /* 建目录失败只影响留档目录那份 */ }
  const targets = [path.join(absPromptDir, `${basename}.prompt.txt`)];
  if (includeOut) targets.push(path.join(absOut, `${basename}.prompt.txt`));
  for (const target of targets) {
    try { fs.writeFileSync(target, prompt); } catch { /* 留档失败不该让抠图算失败 */ }
  }
}

registerTask({
  id: CUTOUT_TASK_ID,
  label: '自动抠图',
  dryRunSupported: true,
  needsTemu: false,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 豆包/ark 的失败多是「额度、限流、DOM 变更」这类不可自愈原因；重试会成倍烧额度，
  // 所以本任务关掉引擎重试（原样报错，让人看到并决定）。
  retry: { maxRetry: 0 },
  note: `商品原图 → 原样还原的成品图。真执行默认走豆包网页版（免费，需先在页面里登录一次），自动驱动网页版出图并把结果图取回落盘；不依赖 Temu 登录态。提示词来源四种：①「用预设提示词」——用你在监控页开关里填的那段话，不调 Codex（默认关）；②「Codex 看图反推」（默认）——看图产出商品描述再拼进正向模板；③「复用留档」；④「只用模板骨架」。也可以只用「演练」：只生成提示词并写进留档目录（不出图、不调豆包），把提示词复制到豆包网页版手工出图后保存。服务端自动抠图默认关闭（需要时在页面显式打开）。`,
  // 逐项要等 Codex 看图 + 豆包网页版出图，比调接口慢，所以批次小、批间隔短
  batchSize: 3,
  delayMs: 2000,
  batchPauseMs: 5000,
  item: { key: 'file', label: '图片文件名', hint: '留空则自动载入收件目录里的全部图片' },
  autoLoadCandidates: true,
  candidatesLabel: '载入收件目录的图片',
  fields: [
    {
      name: 'provider', label: '出图通道', type: 'select', required: true, default: 'doubao-web', options: PROVIDERS,
    },
    {
      name: 'inputDir', label: '收件目录（待抠的图放这里）', type: 'text', required: true, default: DEFAULT_IN_DIR, check: 'dir',
    },
    { name: 'outDir', label: '产物目录', type: 'text', required: true, default: DEFAULT_OUT_DIR },
    { name: 'promptDir', label: '提示词留档目录', type: 'text', required: true, default: DEFAULT_PROMPT_DIR },
    { name: 'promptMode', label: '提示词来源', type: 'select', default: 'codex', options: PROMPT_MODES },
    {
      name: 'ratio',
      label: '出图比例（豆包网页版档位）',
      type: 'select',
      default: DEFAULT_DOUBAO_RATIO,
      options: DOUBAO_RATIOS.map((r) => ({ value: r, label: r })),
    },
    {
      name: 'askPrompt',
      label: '给 GPT 的反推指令（留空用默认）',
      type: 'textarea',
      placeholder: '留空 = 用默认指令（server/cutout/ask-template.txt）。可用 {{SUBJECT}} 占位。',
    },
    { name: 'subject', label: '商品名（填进提示词）', type: 'text', default: '商品', maxlength: 20 },
    {
      name: 'skipExisting', label: '产物目录已有同名结果时', type: 'select', default: 'skip',
      options: [
        { value: 'skip', label: '跳过（不重复跑）' },
        { value: 'redo', label: '照样重抠' },
      ],
    },
    { name: 'maxCandidates', label: '候选上限', type: 'number', default: 100, min: 1, max: 500 },
  ],

  /** 只读候选：扫收件目录里的图片（不发任何外部请求） */
  async listCandidates({ limit, options }) {
    const cfg = resolveOptions(options);
    const { dir, exists, files } = listImagesInDir(cfg.inputDir);
    if (!exists) {
      throw new Error(`收件目录不存在：${rel(dir)}（先建目录并把要抠的商品原图放进去）`);
    }
    // 产物名由「主干」决定：同名主干不同扩展名（IMG_1.jpg 与 IMG_1.png）会互相覆盖，
    // 与其静默只抠出一张，不如在这里明确报错让人改名。
    const clash = [...stemsOf(files).entries()].filter(([, list]) => list.length > 1);
    if (clash.length) {
      const detail = clash.map(([stem, list]) => `${stem}：${list.join(' / ')}`).join('；');
      throw new Error(`收件目录里有同名主干不同扩展名的图片，抠图产物会互相覆盖：${detail}。请改名（例如加 -1/-2）后重试`);
    }
    return files.slice(0, Math.min(limit ?? cfg.maxCandidates, cfg.maxCandidates)).map((f) => ({
      key: f,
      label: f,
      payload: { file: f, path: path.join(dir, f) },
    }));
  },

  async runItem({ item, options, dryRun, engine }) {
    const cfg = resolveOptions(options);
    const src = item.payload?.path ?? path.join(path.resolve(cfg.inputDir), item.payload?.file ?? String(item.key));
    // 逐张出图比例：payload 里带了就用它的（页面上单独改过的那种），否则跟随任务配置的全局档。
    // 为什么值得逐张：一批图里各商品面板宽高比不同（有的 3:2、有的 2:3），全局一档注定有一部分被拉错。
    const ratio = item.payload?.ratio || cfg.ratio;
    if (!fs.existsSync(src)) return { ok: false, message: `输入图不存在：${rel(src)}` };

    const basename = path.basename(src, path.extname(src));
    const absOut = path.resolve(cfg.outDir);
    const absPromptDir = path.resolve(cfg.promptDir);
    const savedPrompt = path.join(absPromptDir, `${basename}.prompt.txt`);
    // 品类专项要求：按订单规格认出品类别（收纳箱/地垫/毛巾…），把用户为这个类别单独写的
    // 反推要求拼进去。不同品类的描述重点完全不同，通用指令只能给个平均水准。
    // 识别不到（没配库/账本没这张图/规格没命中）→ null，行为与加这个功能之前一致。
    // 人工逐张覆盖优先（页面下拉选的）—— 自动识别认不出或认错时，人能直接指定。
    // preset 模式整段不透 Codex，品类那段无处可拼，所以直接不认（顺带省一次 index.json 读）。
    const autoCat = cfg.promptMode === 'preset'
      ? null
      : categoryForImage(basename, path.resolve(cfg.inputDir));
    // ⚠ 覆盖表的键是**完整文件名**（如 SKC99101221525.jpg），与 ratios.json 同口径；
    // 而上面的 basename 是去掉扩展名的（prompt 留档命名用），src 是带目录的完整路径 ——
    // 三者都不同。拿 src 或 basename 去查覆盖表会永远匹配不上（实测踩过：品类段拼不进去）。
    const catName = categoryFor(path.basename(src), autoCat?.name ?? null);
    const cat = catName ? (autoCat?.name === catName ? autoCat : loadCategories().find((c) => c.name === catName) ?? null) : null;
    if (cat?.name) engine?.note?.(`品类：${cat.name}${catName === autoCat?.name ? '' : '（人工指定）'}`);

    // 1) 提示词
    //    · preset ：用监控页开关里那份预设提示词，整段不透 Codex（快、省，且每次措辞完全一致）
    //    · codex  ：Codex 看图反推（演练也做 —— 走已有订阅，不额外花钱，正好出图前审阅）
    //    · reuse  ：复用留档提示词（缺失才回退 codex）—— 让「先演练后真执行」用同一段提示词
    //    · panel  ：满版印刷面板（Codex 反推 + 面板模板，产物是印刷稿不是商品图）
    //    · template：只用骨架，不调 Codex
    let detail = '';
    let prompt = '';
    if (cfg.promptMode === 'preset') {
      const preset = loadPreset();
      if (!preset.enabled) {
        return { ok: false, message: '预设提示词开关没打开：到监控页控制条把「用预设提示词」拨开（或改用 Codex 反推）' };
      }
      if (!preset.prompt.trim()) {
        return { ok: false, message: '预设提示词是空的：到监控页控制条「编辑预设提示词」填一段' };
      }
      prompt = applyPresetSubject(preset.prompt, cfg.subject);
      engine?.note?.('用预设提示词（未调 Codex）');
    } else if (cfg.promptMode === 'direct') {
      // 纯反推：Codex 的产出**直接就是最终提示词**，不套任何模板。
      // 复刻使用者的手工流程 —— 他给 Codex 的那段话里已经写全了要求
      // （铺满/只要正面/不要分段…），再套一层模板只会把这些要求冲掉。
      // 比例不在这条链路上：由豆包那边的比例档位单独设。
      engine?.note?.(`Codex 正在看图：${item.label}`);
      detail = await askCodex({
        imagePath: src,
        ask: composeCutoutAsk({ ask: cfg.askPrompt, subject: cfg.subject, category: cat, mode: cfg.promptMode }),
      });
      prompt = detail;
      engine?.note?.(null);
    } else if (cfg.promptMode === 'reuse' && fs.existsSync(savedPrompt)) {
      prompt = fs.readFileSync(savedPrompt, 'utf8').trim();
      engine?.note?.(`复用留档提示词：${basename}.prompt.txt`);
    } else {
      if (cfg.promptMode !== 'template') {
        engine?.note?.(`Codex 正在看图：${item.label}`);
        detail = await askCodex({
          imagePath: src,
          ask: composeCutoutAsk({ ask: cfg.askPrompt, subject: cfg.subject, category: cat, mode: cfg.promptMode }),
        });
        engine?.note?.(null);
      }
      prompt = buildCutoutPrompt({
        template: cfg.template, detail, subject: cfg.subject,
      });
    }
    if (!prompt) return { ok: false, message: '提示词为空（留档文件是空的？删掉它或改用 codex 反推）' };

    if (dryRun) {
      // 演练只写提示词留档（供 reuse），**绝不碰产物目录**（一个文件也不写）
      savePrompt(absOut, absPromptDir, basename, prompt, { includeOut: false });
      const preview = prompt.length > 180 ? `${prompt.slice(0, 180)}…` : prompt;
      return { ok: true, message: `演练：提示词 ${prompt.length} 字｜${preview}` };
    }

    // 2) 已有结果就跳过（不重复跑）
    const exist = fs.existsSync(absOut)
      ? fs.readdirSync(absOut).filter((f) => f.startsWith(`${basename}.png`))
      : [];
    if (cfg.skipExisting !== 'redo' && exist.length) {
      return { skipped: true, message: `产物目录已有 ${exist[0]}，跳过（要重抠请把「已有同名结果时」改成「照样重抠」）` };
    }

    // 3) 出图 + 当场落盘
    const gen = generators[cfg.provider];
    if (typeof gen !== 'function') return { ok: false, message: `未注册的出图通道：${cfg.provider}` };

    fs.mkdirSync(absOut, { recursive: true });
    const t0 = Date.now();
    const r = await gen({
      imagePath: src, prompt, outDir: absOut, basename,
      ratio,
      onStep: (s) => engine?.note?.(`豆包：${s}`),
    });
    const ms = r?.ms ?? (Date.now() - t0);

    savePrompt(absOut, absPromptDir, basename, prompt);

    const outFile = r?.file ? path.resolve(r.file) : path.join(absOut, `${basename}.png`);
    const bytes = r?.bytes ?? (fs.existsSync(outFile) ? fs.statSync(outFile).size : null);
    const size = bytes ? `${(bytes / 1048576).toFixed(1)}MB，` : '';
    const channel = cfg.provider === 'ark' ? `火山方舟 API（付费${r?.cost ? ` ${r.cost} 元` : ''}）` : '豆包网页版（免费通道）';
    return { ok: true, message: `已出图（${channel}）${size}${Math.round(ms / 1000)}s → ${rel(outFile)}` };
  },
});
