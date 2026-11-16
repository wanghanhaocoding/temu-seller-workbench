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
 *   · 同样「演练」= 只出提示词、不出图（Codex 走已有订阅，不额外花钱）；但本任务**演练会把提示词
 *     写进 promptDir 留档**，好让随后的真执行用 promptMode='reuse' 复用同一段提示词
 *     （Codex 是非确定性的，不落档就会出现「演练看到的提示词 ≠ 真执行用的」）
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
import { generateOne } from './doubao-web.mjs';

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
 * 页面上的「给 GPT 的反推指令」留空时就用它；填了就以页面上的为准。
 */
export const ASK_TEMPLATE_FILE = fileURLToPath(new URL('./cutout/ask-template.txt', import.meta.url));

/** 模板缺文件时的内联兜底（TASK-001 探针也用它，保证探针不依赖本模块） */
export const CUTOUT_TEMPLATE = '生成图片：请以我提供的图片为唯一视觉参考，只保留画面中的{{SUBJECT}}主体，去掉全部背景与拍摄环境，保持商品主体的外形、比例、颜色、材质、纹理、结构与视角不变，不新增、不改动、不美化商品本体。输出为单张商品图：主体完整居中、不裁切、不拉伸变形，边缘干净平顺、主体外无白色描边、无残留背景色块与光晕，四周留少量安全边距。背景要求：{{BACKGROUND}}。最终只输出这一件商品的成品图，不出现原拍摄背景、多视图、拼图或任何文字说明。';

/** 背景口径：透明底 / 纯白底（TASK-001 探针反证后的回退分支） */
export const BACKGROUNDS = [
  { value: 'transparent', label: '透明底（需 TASK-001 实测确认）' },
  { value: 'white', label: '纯白底 #FFFFFF（回退/默认）' },
];

/** 出图通道：豆包网页版（免费，默认）| ark（按张付费备选，默认不用） */
export const PROVIDERS = [
  { value: 'doubao-web', label: '豆包网页版（免费，需先登录一次）' },
  { value: 'ark', label: '火山方舟 API（按张付费，需 Ark Key；用默认模型/尺寸）' },
];

/** 提示词来源：codex 反推 / reuse 复用留档 / 只用模板骨架 */
export const PROMPT_MODES = [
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
 * 明确禁止描述背景/桌面/道具，否则描述里会带上要丢掉的背景内容。
 */
export const ASK_FOR_CUTOUT = [
  '我要做商品图抠图：把这张商品照片里的商品主体抠出来、去掉背景。',
  '请你只输出【商品主体本身的超详细中文描述】这一段，它会被拼进抠图提示词里，因此必须满足：',
  '1) 一段话连续输出，不要分段、不要标题、不要编号、不要任何解释或前后缀；',
  '2) 覆盖：这是什么商品、外形与轮廓、材质与纹理、颜色与配色、关键细节与结构、表面的文字或图案、视角与朝向；',
  '3) 只描述这件商品主体本身，绝对不要描述背景、桌面、地板、墙面、场景、道具、手、人物、包装或拍摄环境；',
  '4) 这段描述用于「抠图后忠实还原商品」，请明确指出哪些外观特征必须保持原样。',
].join('\n');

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

/**
 * 拼出**实际发给 Codex 的反推指令**：优先用传入的（页面里填的），空则用文件默认。
 * 支持 {{SUBJECT}} 占位，让「商品名」也能进这句指令里。
 */
export function buildAsk({ ask, subject = '商品' } = {}) {
  const raw = String(ask ?? '').trim() || readAskTemplate();
  return raw.replaceAll('{{SUBJECT}}', subject);
}

/** 用「模板 + 主体描述 + 背景口径」拼出最终提示词（连续一段，无换行） */
export function buildCutoutPrompt({ template, detail = '', subject = '商品', background = 'transparent' } = {}) {
  const bg = BG_TEXT[background] ?? BG_TEXT.transparent;
  const text = String(template ?? readTemplate())
    .replaceAll('{{SUBJECT}}', subject)
    .replaceAll('{{DETAIL}}', String(detail).trim())
    .replaceAll('{{BACKGROUND}}', bg)
    .replace(/\s+/g, ' ')
    .trim();
  // 没有主体描述时把「…本身：；…」这种空占位残渣收掉（Codex 失败/只用模板时会出现）
  return String(detail).trim() ? text : text.replace(/：\s*([；。])/g, '$1');
}

/** 解析任务选项（导出以便值级断言） */
export function resolveOptions(options = {}) {
  const o = options ?? {};
  const provider = o.provider === 'ark' ? 'ark' : 'doubao-web';
  const mode = ['codex', 'reuse', 'template'].includes(o.promptMode) ? o.promptMode : 'codex';
  const background = o.background === 'transparent' || o.background === 'white'
    ? o.background
    : backgroundFromEvidence().background;   // 未指定时取证据派生值（现读，无证据→white）
  return {
    provider,
    inputDir: o.inputDir || DEFAULT_IN_DIR,
    outDir: o.outDir || DEFAULT_OUT_DIR,
    promptDir: o.promptDir || DEFAULT_PROMPT_DIR,
    promptMode: mode,
    background,
    skipExisting: o.skipExisting === 'redo' ? 'redo' : 'skip',
    template: o.promptTemplate || readTemplate(),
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

const backgroundInfo = backgroundFromEvidence();

/** 给页面/接口用的当前口径快照（现读证据，不被启动时的快照限制） */
export function currentBackground() {
  const info = backgroundFromEvidence();
  return {
    background: info.background,
    source: info.source,
    verified: info.source === 'probe-ok' || info.source === 'probe-fallback',
    probedAt: info.evidence?.finishedAt ?? null,
    probeOk: info.evidence?.ok ?? null,
    probeError: info.evidence?.error ?? null,
  };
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
  note: `商品原图 → 去背景商品图（发货场景）。真执行默认走豆包网页版（免费，需先在页面里登录一次），自动驱动网页版出图并把结果图取回落盘；不依赖 Temu 登录态。也可以只用「演练」：只生成提示词并写进留档目录（不出图、不调豆包），把提示词复制到豆包网页版手工出图后保存。服务端自动抠图默认关闭（需要时在页面显式打开）。背景口径：${backgroundInfo.background}（来源 ${backgroundInfo.source}；由 data/evidence/cutout-probe.json 决定，无证据时默认白底）。`,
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
      name: 'askPrompt',
      label: '给 GPT 的反推指令（留空用默认）',
      type: 'textarea',
      placeholder: '留空 = 用默认指令（server/cutout/ask-template.txt）。可用 {{SUBJECT}} 占位。',
    },
    {
      name: 'background', label: '背景口径', type: 'select', required: true, default: backgroundInfo.background, options: BACKGROUNDS,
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
    if (!fs.existsSync(src)) return { ok: false, message: `输入图不存在：${rel(src)}` };

    const basename = path.basename(src, path.extname(src));
    const absOut = path.resolve(cfg.outDir);
    const absPromptDir = path.resolve(cfg.promptDir);
    const savedPrompt = path.join(absPromptDir, `${basename}.prompt.txt`);

    // 1) 提示词
    //    · codex  ：Codex 看图反推（演练也做 —— 走已有订阅，不额外花钱，正好出图前审阅）
    //    · reuse  ：复用留档提示词（缺失才回退 codex）—— 让「先演练后真执行」用同一段提示词
    //    · template：只用骨架，不调 Codex
    let detail = '';
    let prompt = '';
    if (cfg.promptMode === 'reuse' && fs.existsSync(savedPrompt)) {
      prompt = fs.readFileSync(savedPrompt, 'utf8').trim();
      engine?.note?.(`复用留档提示词：${basename}.prompt.txt`);
    } else {
      if (cfg.promptMode !== 'template') {
        engine?.note?.(`Codex 正在看图：${item.label}`);
        detail = await askCodex({
          imagePath: src,
          ask: buildAsk({ ask: cfg.askPrompt, subject: cfg.subject }),
        });
        engine?.note?.(null);
      }
      prompt = buildCutoutPrompt({
        template: cfg.template, detail, subject: cfg.subject, background: cfg.background,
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
      onStep: (s) => engine?.note?.(`豆包：${s}`),
    });
    const ms = r?.ms ?? (Date.now() - t0);

    savePrompt(absOut, absPromptDir, basename, prompt);

    const outFile = r?.file ? path.resolve(r.file) : path.join(absOut, `${basename}.png`);
    const bytes = r?.bytes ?? (fs.existsSync(outFile) ? fs.statSync(outFile).size : null);
    const size = bytes ? `${(bytes / 1048576).toFixed(1)}MB，` : '';
    const channel = cfg.provider === 'ark' ? `火山方舟 API（付费${r?.cost ? ` ${r.cost} 元` : ''}）` : '豆包网页版（免费通道）';
    return { ok: true, message: `已抠图（${channel}，${cfg.background === 'white' ? '白底' : '透明底'}）${size}${Math.round(ms / 1000)}s → ${rel(outFile)}` };
  },
});
