/**
 * 自动抠图任务
 *
 * 把「发货前把商品原图抠成成品图」这条链路搬进工具：
 *   收件目录里的商品原图 → Codex 按你给的话反推提示词 → 原样发给豆包出图 → PNG 落盘
 *
 * 为什么挂在通用任务引擎下：进度/停止/续跑/日志/失败清单/上限护栏这套东西引擎已经全有了
 * （见 server/task-runner.mjs 顶部契约），这里只需要写三件事 —— 注册定义、列候选、runItem。
 *
 * 提示词只有一种来路：**Codex 反推即提示词**。Codex 的返回值原样发给豆包，
 * 不套任何模板 —— 这是使用者手工流程的复刻（他给 Codex 的那段话里已写全要求）。
 * 历史上还有 preset / panel / codex / reuse / template 五种来源，全部删掉了：
 *   · 前四种都会把 Codex 的描述再加工一遍，而模板里写死的「商品居中/四边留白/纯白背景」
 *     会冲掉 ask 里要求的「铺满/全铺满/只要正面」（实测：同一张收纳箱，套模板出白底商品图）
 *   · template 不调 Codex，只在自检里用过；自检改用桩替换 askers.codex（见下面的
 *     反推通道注册表）之后， template 作为「离线确定性」的理由就不再成立了，所以一并删掉
 * 想自己写要求 → 填任务配置的「给 GPT 的反推指令」（留空才用 ask-template.txt 默认），
 * 按品类另写的要求走 cutout-categories.mjs，拼在默认值后面。
 *
 * 与 POD 出图的相同点与不同点：
 *   · 同样 `needsTemu: false`（不碰 Temu，没登录态也能跑）
 *   · 「演练」（dryRun）= 只出提示词、不出图，并把提示词写进 promptDir 留档。
 *     **页面已不再走「先演练再真执行」那两步**：手动点一次就直接出图。
 *     演练保留为底层能力（接口/自检用）。
 *   · 默认通道走豆包网页版（免费）；ark 是按张付费的备选，默认不用
 *
 * ⚠ 背景口径的来源：`data/evidence/cutout-probe.json`（TASK-001 免费探针的实测结论）。
 *   有证据 → 按证据定 transparent/white；**没有证据 → 默认 white**（不在无证据时对外宣称透明底）。
 *   抠图任务本身已不再有 background 参数（豆包网页版实测给不出透明底，且满版图案本无背景可去）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerTask } from './task-runner.mjs';
import { askCodex } from './pod-image/prompt.mjs';
import { askVlm, CUTOUT_ASK_CHANNELS, DEFAULT_CUTOUT_ASK_CHANNEL } from './cutout-ask-vlm.mjs';
import { categoryForImage, categoryAskSuffix, loadCategories } from './cutout-categories.mjs';
import { refPaths } from './cutout-refs.mjs';
import { auditOutput, recordAudit, parseRatio, RATIO_TOL } from './cutout-audit.mjs';
import { listDoubaoAccounts, doubaoStatus, probeQuota } from './doubao-web.mjs';
import { finalizeOutput, outputFileFor, outputNameIn, imageSizeOf } from './cutout-output.mjs';
import { applyBleed, dropNobleed, isBleedOn } from './cutout-bleed.mjs';
import { squareCorners, dropCornerBak, isSquareOn } from './cutout-square.mjs';
import { categoryFor } from './cutout-category-override.mjs';
import { getManualPrompt } from './cutout-manual-prompt.mjs';
import { recordTiming, nowIso } from './cutout-timing.mjs';
import { generateOne, DEFAULT_DOUBAO_RATIO, SUPPORTED_RATIOS } from './doubao-web.mjs';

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
 * 满版印刷面板口径的两份文件 —— **已删除**（随 promptMode 一起下线）。
 *
 * 保留这段说明是为了记录「为什么删」：panel 与 codex 曾是两个不同的产物
 * （印刷稿 vs 商品图），但实测从没被真正用过（data/cutout/prompts 里零份 panel 留档），
 * 而它和 codex 一样会把 Codex 的描述套进写死「商品居中/纯白背景」的模板骨架，
 * 与使用者在 ask 里写的「铺满/只要正面」矛盾。要满版印刷图，现在的做法是
 * 在「给 GPT 的反推指令」里写清楚，Codex 的产出原样发豆包。
 */

/** 出图通道：豆包网页版（免费，默认）| ark（按张付费备选，默认不用） */
export const PROVIDERS = [
  { value: 'doubao-web', label: '豆包网页版（免费，需先登录一次）' },
  { value: 'ark', label: '火山方舟 API（按张付费，需 Ark Key；用默认模型/尺寸）' },
];

/**
 * 可替换的**反推**通道注册表。理由同下面的 generators：
 * 反推走 Codex 真实订阅，既慢（每张几十秒）又要花额度，且**同一张图两次描述不完全一样**
 * （模型非确定性）—— 自检若跑真的 Codex，就没法断言「发给豆包的就是 Codex 的产出」
 * 这种本任务最核心的约束。所以留一个可整体替换的口子。
 *
 * `vlm` 是第二条反推路：直接调一个可配置（地址/Key/模型/推理强度）的外部 VLM API，
 * 不依赖本机 Codex 订阅（见 server/cutout-ask-vlm.mjs）。两条路同形状（返回 Promise<string>），
 * 由任务选项 `asker` 选择，调用点统一写成 `askers[cfg.asker](...)`。
 */
export const askers = {
  codex: (args) => askCodex(args),
  vlm: (args) => askVlm(args),
};

/**
 * 可替换的出图通道注册表。
 * 抽出来是为了「演练/验证」能整体替换掉真实通道（桩计数），
 * 从而断言「演练绝不调 generateOne」这类硬约束。
 * ark 是付费备选，惰性导入 + 用默认模型/尺寸，避免免费主路径背上它的依赖。
 */
/**
 * 账号可用性探测（窗口开着 + 已登录 + 今天还有额度）。
 * 单独抽成可替换对象，理由同 generators/askers：验证脚本要能伪造「两个账号都可用」，
 * 否则只能连真实 CDP —— 那会让测试依赖使用者当天有没有开窗口、登没登录。
 */
export const accountProbe = {
  status: (account) => doubaoStatus(account),
  // 登录着 ≠ 能出图：额度用尽的账号被派到任务，每张要干等到出图超时（300s）才判失败
  quota: (account) => probeQuota(account),
};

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
 * 「给 GPT 的反推指令」的**内联兜底**（ask-template.txt 缺失时用），内容必须与该文件保持一致。
 *
 * 口径：**就是使用者手工做得住的那一段话，一个字都不多加**。
 *
 * 历史坑（连续三次都输在「多挂几条通用要求」上）：
 *   · 挂「去掉背景 / 抠出商品主体」→ 产出白底商品图，不是满版印刷稿（2026-11-22 收箱）；
 *   · 挂「描述图案内容 / 超详细中文描述」→ 模型照描述重画，图案与文字必漂（2026-12-02）；
 *   · 挂「沿用原图外轮廓 / 按实物轮廓保留」→ Codex 理解成「如实描述实物形状」，
 *     把「保留实际圆角形状」写进提示词，地垫又出成圆角（2026-12-03，两次）。
 * 而使用者只发自己那段话时，Codex 稳定写出「四个角全部做成清晰的 90° 直角」
 * 「把圆角区域用同色同纹理自然补齐为直角」——差别不在豆包，在这一段多不多。
 *
 * 所以：默认文案 = 使用者原话；品类差异交给 data/cutout/categories.json 里那段（命中品类
 * 就直接用它，不再在前面套通用模板，见 composeCutoutAsk）。
 *
 * ⚠ 改 ask-template.txt 时**必须同步改这里**，两边漂了就会「文件丢失 → 静默回退成旧口径」。
 */
export const ASK_FOR_CUTOUT = '我做 POD 项目的，我现在想要按照图片原比例去扣这张图完整的图案，用于商品印刷，请你给我生成超详细抠图中文提示词，一段话发给我不要分段。需要扣一件{{SUBJECT}}的，铺满的平面图，全铺满，全铺满的平面图，要求四个角是直角，不是圆角';

/** 兼容别名（计划里叫 CUTOUT_ASK_FOR_DETAIL） */
export const CUTOUT_ASK_FOR_DETAIL = ASK_FOR_CUTOUT;

/** 读「给 GPT 的反推指令」默认文案；缺文件时用内联兜底 */
export function readAskTemplate() {
  try {
    const t = fs.readFileSync(ASK_TEMPLATE_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* 缺文件走兜底 */ }
  return ASK_FOR_CUTOUT;
}

/**
 * 拼出**实际发给 Codex 的反推指令**：优先用传入的（任务配置里填的），空则用文件默认。
 * 支持 {{SUBJECT}} 占位，让「商品名」也能进这句指令里。
 */
export function buildAsk({ ask, subject = '商品' } = {}) {
  const raw = String(ask ?? '').trim() || readAskTemplate();
  return raw.replaceAll('{{SUBJECT}}', subject);
}

/**
 * 实际发给 Codex 的反推指令。
 * 命中品类 → 直接就用使用者为该品类手写的那段（他手工就是这么发的，一个字不多加）。
 * 页面手填的指令优先于通用默认文案；两者都没有时才用 ask-template.txt。
 */
export function composeCutoutAsk({ ask, subject = '商品', category } = {}) {
  const custom = String(ask ?? '').trim();
  const instr = String(category?.instruction ?? '').trim();
  // 命中品类就只发品类那段：前面再套一层通用模板，就会和品类要求打架（实测地垫出圆角）
  if (!custom && instr) return instr.replaceAll('{{SUBJECT}}', subject);
  return buildAsk({ ask, subject }) + categoryAskSuffix(category);
}

/** 解析任务选项（导出以便值级断言） */
/** 反推通道字段校验：不在 CUTOUT_ASK_CHANNELS 里的值一律回默认（'codex'） */
function askerOf(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  return CUTOUT_ASK_CHANNELS.some((c) => c.value === v) ? v : DEFAULT_CUTOUT_ASK_CHANNEL;
}

export function resolveOptions(options = {}) {
  const o = options ?? {};
  const provider = o.provider === 'ark' ? 'ark' : 'doubao-web';
  return {
    provider,
    // 反推通道：'codex'（本机订阅，默认）| 'vlm'（外部 VLM API，见 cutout-ask-vlm.mjs 的「反推配置」）
    asker: askerOf(o.asker),
    inputDir: o.inputDir || DEFAULT_IN_DIR,
    outDir: o.outDir || DEFAULT_OUT_DIR,
    promptDir: o.promptDir || DEFAULT_PROMPT_DIR,
    // 出图比例：一律「选择器=自动 + 提示词末尾补『，比例』」—— 实测选择器点 2:3/9:16 都不生效（仍是 3:2），
    // 而提示词末尾的比例五档全对（2:3/9:16/3:2/1:1/1:2）。默认 3:2。
    ratio: o.ratio || DEFAULT_DOUBAO_RATIO,
    skipExisting: o.skipExisting === 'redo' ? 'redo' : 'skip',
    // 给 Codex 的反推指令：留空 = 用 server/cutout/ask-template.txt 的默认（见 buildAsk）
    askPrompt: String(o.askPrompt ?? '').trim(),
    subject: String(o.subject ?? '').trim() || '商品',
    maxCandidates: Math.max(1, Math.min(500, Number(o.maxCandidates) || 100)),
    // 回填淘金：默认关闭。打开后每出一张图就往「图库 + 对应订单生产图」写一次，
    // 所以必须是使用者显式选择（不能因为配置残留就偷偷开）
    pushToTaojin: o.pushToTaojin === 'on',
    // 批次级并发反推的并发度。Codex 反推 40~90s 是整条链路最大的一段，它本身按图独立，
    // 串行跑等于把 40~90s 乘上张数。并发后反推总耗时约 1/N，豆包出图（37s/张）成为唯一瓶颈。
    // 不能开太大：每个 codex 进程都要加载图片，且上游出现过 503，并发过高会加剧。
    askConcurrency: Math.max(1, Math.min(32, Number(o.askConcurrency) || ASK_CONCURRENCY)),
  };
}

/** 批次级并发反推的默认并发度。实测单次 codex 40~90s；8 路能把 100 张的反推从 ~100 分钟压到 ~13 分钟 */
export const ASK_CONCURRENCY = 8;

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

/**
 * 出图阶段的账号轮询游标。
 *
 * 分配口径：**严格轮询** —— 图1→账号1、图2→账号2、图3→账号1…
 * 这是使用者能直接预期的顺序（不像「空闲优先」那样每次跑出来都不一样）。
 * 只在本批次内有效，beforeRun 开头重置，所以每次点「开始抠图」都从账号1开始。
 *
 * 并发安全性：++ 是同步操作（JS 单线程），两个 runItem 几乎同时进来也不会拿到同一个号。
 */
let accountCursor = 0;

/**
 * 探测哪些豆包账号此刻真能用（窗口开着 + 已登录 + 今天还有图片额度）。
 * 不能只看账号列表：把任务派给没登录的窗口 = 那张图直接失败，还不如全给账号1。
 * 也不能只看登录：额度用尽的账号同样出不了图，而且它的失败形式是**整段超时**（不像没登录
 * 会立刻报错），代价是每张图白等一个出图超时。
 */
async function probeAccounts(engine) {
  const accounts = [];
  for (const a of listDoubaoAccounts()) {
    try {
      const st = await accountProbe.status(a.id);
      if (!(st.open && st.loggedIn)) continue;
      let q = null;
      try { q = await accountProbe.quota(a.id); } catch { q = null; }
      if (q?.state === 'exhausted') {
        engine?.note?.(`账号「${a.label}」今日图片生成额度已用完，已排除（页面提示：${q.hit}）`);
        continue;
      }
      accounts.push({ id: a.id, label: a.label });
    } catch { /* 探测失败当不可用 */ }
  }
  return accounts;
}

/** 按轮询取下一个账号 id；可用列表为空 → undefined（调用方自然落到默认账号 acc1） */
function pickAccountByRoundRobin(available) {
  if (!Array.isArray(available) || !available.length) return undefined;
  const a = available[accountCursor % available.length];
  accountCursor += 1;
  return a.id;
}

/**
 * 解析一张图的「反推输入」：源图、参考图组、发给 Codex 的指令、品类。
 *
 * 从 runItem 里抽出来，是为了让批次级预取（beforeRun）和逐张执行走**同一份口径** ——
 * 否则预取按一套参数反推、runItem 兜底又按另一套，同一张图会得到两种描述。
 */
function buildAskInput({ item, cfg }) {
  const src = item.payload?.path ?? path.join(path.resolve(cfg.inputDir), item.payload?.file ?? String(item.key));
  const basename = path.basename(src, path.extname(src));
  // 品类专项要求：按订单规格认出品类别（收纳箱/地垫/毛巾…），把用户为这个类别单独写的
  // 反推要求拼进去。不同品类的描述重点完全不同，通用指令只能给个平均水准。
  // 识别不到（没配库/账本没这张图/规格没命中）→ null，行为与加这个功能之前一致。
  // 人工逐张覆盖优先（页面下拉选的）—— 自动识别认不出或认错时，人能直接指定。
  const autoCat = categoryForImage(basename, path.resolve(cfg.inputDir));
  // ⚠ 覆盖表的键是**完整文件名**（如 SKC99101221525.jpg），与 ratios.json 同口径；
  // 而 basename 是去掉扩展名的（prompt 留档命名用），src 是带目录的完整路径 ——
  // 三者都不同。拿 src 或 basename 去查覆盖表会永远匹配不上（实测踩过：品类段拼不进去）。
  const catName = categoryFor(path.basename(src), autoCat?.name ?? null);
  const cat = catName ? (autoCat?.name === catName ? autoCat : loadCategories().find((c) => c.name === catName) ?? null) : null;
  // 额外参考图：用户在页面上给这张首图补的其它角度/局部。反推与出图**用同一组**，
  // 否则「反推时看得全、出图时又只有一张」，被遮挡的部分依旧补不回来。
  const extraRefs = refPaths(basename);
  const imagePaths = [src, ...extraRefs];
  const ask = composeCutoutAsk({ ask: cfg.askPrompt, subject: cfg.subject, category: cat });
  return { src, basename, cat, catName, autoCat, extraRefs, imagePaths, ask };
}

/**
 * 这张图本次会不会因为「产物已存在」被跳过（与 runItem 里的判定同口径）。
 * 预取靠它跳过那些根本不会跑的图，不然白白花 Codex 额度。
 * @returns {string|null} 命中的产物文件名；不会跳过 → null
 */
function existingOutputOf({ basename, cfg, dryRun }) {
  if (dryRun || cfg.skipExisting === 'redo') return null;
  const absOut = path.resolve(cfg.outDir);
  if (!fs.existsSync(absOut)) return null;
  return outputNameIn(fs.readdirSync(absOut), basename) ?? null;
}

registerTask({
  id: CUTOUT_TASK_ID,
  label: '自动抠图',
  dryRunSupported: true,
  needsTemu: false,
  // 默认并行（两个豆包窗口各跑一张）。只登录了 1 个账号时会退化成串行 ——
  // 两张都排到同一个账号的锁上（withDoubaoLock 按账号排队），不会出错。
  //
  // 之前卡住的「窄窗口 UI 折叠」已由 applyWideViewport 解决：物理窗口各占半屏保证可见，
  // 逻辑视口用 deviceMetrics 撑到 1400 保证豆包 UI 不折叠。实测两张同时出图成功。
  // 需要退回串行时设 DOUBAO_PARALLEL=0 再重启。
  concurrency: process.env.DOUBAO_PARALLEL === '0' ? 1 : 2,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 豆包/ark 的失败多是「额度、限流、DOM 变更」这类不可自愈原因；重试会成倍烧额度，
  // 所以本任务关掉**引擎层**重试（原样报错，让人看到并决定）。
  // 但 Codex 上游的 HTTP 503 / No available channel 属于上游抖一下（请求根本没到模型、
  // 不花额度），由 askCodex 自己在内部重试 3 次（5s/15s/30s）—— 不再让一张图因抖动白丢。
  retry: { maxRetry: 0 },
  note: `商品原图 → Codex 反推提示词 → 豆包网页版出图（免费，需先在页面里登录一次）→ PNG 落盘；不依赖 Temu 登录态。Codex 的产出**原样**发给豆包、不套模板（复刻手工流程）；想自己写要求就填「给 GPT 的反推指令」。也可以用「演练」：只生成提示词并写进留档目录（不出图、不调豆包），把提示词复制到豆包网页版手工出图后保存。服务端自动抠图默认关闭（需要时在页面显式打开）。`,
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
    {
      name: 'ratio',
      label: '出图比例（豆包网页版档位）',
      type: 'select',
      default: DEFAULT_DOUBAO_RATIO,
      options: SUPPORTED_RATIOS.map((r) => ({ value: r, label: r })),
    },
    {
      name: 'asker',
      label: '反推通道（看图写提示词）',
      type: 'select',
      default: DEFAULT_CUTOUT_ASK_CHANNEL,
      options: CUTOUT_ASK_CHANNELS,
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
    {
      name: 'pushToTaojin', label: '出图后回填淘金出海（生产图）', type: 'select', default: 'off',
      options: [
        { value: 'off', label: '不回填（默认）' },
        { value: 'on', label: '自动回填：上传图库并绑到同一 SKC 的订单' },
      ],
    },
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

  /**
   * 批次级预取（**流式**）：并发反推本批全部待处理图的提示词，但**不等整批反推完**就放行出图 ——
   * 哪张的提示词好了，豆包就立刻开始抠那张。
   *
   * 为什么值得：Codex 反推 40~90s（还会卡到 300s 超时）是整条链路最大的一段，而它按图独立、
   * 天然可并发。串行跑等于把 40~90s 乘上张数；并发 N 路后那段约缩到 1/N。
   *
   * 为什么必须流式（老板 2026-12-02：提示词出了就该让豆包抠图）：把「等整批反推完」串在出图前面，
   * 等于让豆包（37s/张）整批空转 —— 100 张要白等十几分钟才出第一张。
   * 实现上这里不 await 整批，返回 Map<item.key, Promise<提示词>>，runItem 只 await 自己那一张。
   *
   * 语义边界（重要）：这是**同一批次内**的预取，每次任务都会重新反推。
   * 不做「复用上次落盘的提示词」—— 重抠的原因常常就是上一版提示词不准。
   *
   * 失败容忍：单张反推失败只把那一张结算成 null，由 runItem 兜底重试；绝不让预处理失败中止整批
   * （引擎的 beforeRun 抛错会直接中止 batch）。
   * 停止容忍：worker 见到 stop 就退出，还没轮到的那些由 pool 收尾时统一结算成 null 并置 aborted；
   * runItem 看到 aborted 直接放弃 —— 既不会死等一个永远不来的提示词，也不会在停止后再花额度。
   */
  async beforeRun({ items, options, dryRun, engine }) {
    // 每批次从账号1开始，保证「图1→账号1、图2→账号2」这类顺序可预期
    accountCursor = 0;
    if (dryRun) return null;                    // 演练本身就是逐张看提示词
    const cfg = resolveOptions(options);
    const todo = [];
    const seen = new Set();
    for (const it of items) {
      if (seen.has(it.key)) continue;
      const input = buildAskInput({ item: it, cfg });
      if (!fs.existsSync(input.src)) continue;  // 交给 runItem 报「输入图不存在」
      if (existingOutputOf({ basename: input.basename, cfg, dryRun })) continue;  // 会被 skip，不白花额度
      if (getManualPrompt(path.basename(input.src))) continue;  // 这行有手填提示词 → 不调 Codex（不用预取）
      seen.add(it.key);
      todo.push({ item: it, input });
    }

    // 每张一个 deferred：反推一好就结算，正在等它的 runItem 立刻被唤醒（其余继续在后台反推）
    const prompts = new Map();
    const resolvers = new Map();
    for (const { item } of todo) {
      let resolve;
      prompts.set(item.key, new Promise((r) => { resolve = r; }));
      resolvers.set(item.key, resolve);
    }
    // 一张只能结算一次（成功 / 失败 / 中止收尾可能撞到一起）
    const settled = new Set();
    const settle = (key, value) => {
      if (settled.has(key)) return;
      settled.add(key);
      resolvers.get(key)?.(value);
    };

    // 批次上下文先建出来：pool 收尾时要往里写 aborted，runItem 也靠它判断「是不是被停了」
    const batch = { prompts, accounts: [], total: todo.length, failed: 0, aborted: false, pool: null };

    if (todo.length) {
      const concurrency = Math.max(1, Math.min(cfg.askConcurrency, todo.length));
      const label = () => `预取提示词 ${settled.size}/${todo.length}（并发 ${concurrency}）${batch.failed ? `，失败 ${batch.failed}` : ''}`;
      engine?.note?.(label());

      // 简单工作池：concurrency 个协程从同一个游标队列取任务
      let cursor = 0;
      const worker = async () => {
        while (true) {
          const i = cursor++;
          if (i >= todo.length) return;
          if (engine?.isRunning?.() === false) return;   // 停止：剩下的交给 pool 收尾统一结算
          const { item, input } = todo[i];
          let prompt = null;
          try {
            prompt = await askers[cfg.asker]({
              imagePath: input.src,
              imagePaths: input.imagePaths,
              ask: input.ask,
              shouldAbort: () => engine?.isRunning?.() === false,
            });
          } catch { prompt = null; }   // 单张失败不中止整批：结算 null，runItem 兜底重试
          if (prompt) recordTiming(input.basename, { promptAt: nowIso(), promptSource: cfg.asker }, { reset: true });
          if (!prompt) batch.failed++;
          settle(item.key, prompt || null);
          engine?.note?.(label());
        }
      };
      // worker 内部已各自兜住反推错误；.catch 只保证「收尾结算」一定执行（否则等提示词的 runItem 会挂住）
      batch.pool = Promise.all(Array.from({ length: concurrency }, worker)).catch(() => {}).then(() => {
        batch.aborted = engine?.isRunning?.() === false;
        // 停止（或提前收尾）导致没轮到的那些：必须结算，否则等它的 runItem 会永远挂着
        for (const { item } of todo) settle(item.key, null);
        engine?.note?.(batch.aborted
          ? `预取被中止（已反推 ${todo.length - batch.failed}/${todo.length}）`
          : `预取提示词已全部就绪 ${todo.length}/${todo.length}${batch.failed ? `（${batch.failed} 张失败，出图时逐张兜底）` : ''}`);
      });
    } else {
      batch.pool = Promise.resolve();
    }

    // 出图要按账号轮询，所以探测必须在本函数返回前完成；它跟反推并行跑，不额外占时间。
    batch.accounts = await probeAccounts(engine);
    engine?.note?.(`可用豆包账号 ${batch.accounts.length} 个`);
    return batch;
  },

  async runItem({ item, options, dryRun, preloaded, engine }) {
    const cfg = resolveOptions(options);
    const input = buildAskInput({ item, cfg });
    const { src, basename, cat, catName, autoCat, extraRefs, imagePaths, ask } = input;
    // 逐张出图比例：payload 里带了就用它的（页面上单独改过的那种），否则跟随任务配置的全局档。
    // 为什么值得逐张：一批图里各商品面板宽高比不同（有的 3:2、有的 2:3），全局一档注定有一部分被拉错。
    const ratio = item.payload?.ratio || cfg.ratio;
    if (!fs.existsSync(src)) return { ok: false, message: `输入图不存在：${rel(src)}` };

    const absOut = path.resolve(cfg.outDir);
    const absPromptDir = path.resolve(cfg.promptDir);
    if (cat?.name) engine?.note?.(`品类：${cat.name}${catName === autoCat?.name ? '' : '（人工指定）'}`);

    // 1) 已有结果就跳过（不重复跑）—— 放在调 Codex **之前**：
    //    反推走真实订阅，每张都要花额度。此前这一步排在 askCodex 后面，
    //    于是「批量重抠」里已出图的那些图虽然记成 skipped，Codex 却已经白调过一次。
    //    演练（dryRun）不走这里：它的目的正是看提示词，必须真的反推。
    const found = existingOutputOf({ basename, cfg, dryRun });
    if (found) {
      return { skipped: true, message: `产物目录已有 ${found}，跳过（要重抠请把「已有同名结果」改成「照样重抠」）` };
    }

    // 2) 提示词：Codex 按「反推指令 + 品类段」看图产出，**返回值即最终提示词**。
    //    不套模板 —— 模板里写死的「商品居中/四边留白/纯白背景」会冲掉指令里要求的
    //    「铺满/全铺满/只要正面」（实测：同一张收纳箱，套模板出白底商品图）。
    //    出图比例不在这条链路上，由豆包那边的固定档位单独设（见下面 gen 的 ratio）。
    // 优先用批次预取的结果（本次任务内刚并发反推的，不是跨次复用）；
    // 流式：这里只等**自己这一张**的提示词，不等整批 —— 前一张反推好了就出图，
    // 后面的继续在后台反推（见 beforeRun）。
    // 没命中（预取失败 / 演练 / 被跳过）就逐张反推兜底。
    const prefetch = preloaded?.prompts?.get(item.key) ?? null;
    // 手填提示词优先级最高（这一行在页面上被改过）→ 直接用它出图，Codex 一次都不调。
    const manualPrompt = getManualPrompt(path.basename(src));
    let prompt = manualPrompt || (typeof prefetch === 'string' ? prefetch : (prefetch ? await prefetch : null));
    if (manualPrompt) {
      engine?.note?.(`用手填提示词（跳过 Codex）：${item.label}`);
      recordTiming(basename, { promptAt: nowIso(), promptSource: 'manual' }, { reset: true });
    } else if (prompt) {
      engine?.note?.(`用预取提示词（跳过重复反推）：${item.label}`);
    } else if (prefetch && preloaded?.aborted) {
      // 停止任务时反推被中止、没轮到的结算成 null：这里直接放弃，
      // 不能再补一次 Codex（停止后还花额度，也不该继续起新图）
      return { ok: false, message: '已停止：提示词反推被中止' };
    } else {
      if (extraRefs.length) engine?.note?.(`参考图 ${imagePaths.length} 张（首图 + 自定义 ${extraRefs.length}）`);
      engine?.note?.(`${cfg.asker === 'vlm' ? '外部 VLM' : 'Codex'} 正在看图：${item.label}`);
      prompt = await askers[cfg.asker]({
        imagePath: src,
        imagePaths,
        ask,
        // 停止任务时不再继续上游重试（暂停不打断：当前这张按用户要求跑完）
        shouldAbort: () => engine?.isRunning?.() === false,
      });
      engine?.note?.(null);
      if (prompt) recordTiming(basename, { promptAt: nowIso(), promptSource: cfg.asker }, { reset: true });
    }
    if (!prompt) return { ok: false, message: '提示词为空（Codex 没返回内容，重试一次）' };

    if (dryRun) {
      // 演练只写提示词留档（供人复制去豆包手工出图），**绝不碰产物目录**（一个文件也不写）
      savePrompt(absOut, absPromptDir, basename, prompt, { includeOut: false });
      const preview = prompt.length > 180 ? `${prompt.slice(0, 180)}…` : prompt;
      return { ok: true, message: `演练：提示词 ${prompt.length} 字｜${preview}` };
    }

    // 3) 出图 + 当场落盘
    const gen = generators[cfg.provider];
    if (typeof gen !== 'function') return { ok: false, message: `未注册的出图通道：${cfg.provider}` };

    // 默认按轮询分给两个窗口：图1→账号1、图2→账号2、图3→账号1…
    // 设 DOUBAO_PARALLEL=0 可退回「全部走 acc1」。
    const parallel = process.env.DOUBAO_PARALLEL !== '0';

    fs.mkdirSync(absOut, { recursive: true });
    const t0 = Date.now();
    // 通道返回形状不一：豆包是 { file }，火山方舟是 { files: [{ file }] }。两种都取不到时才退回磁盘查找 ——
    // 且必须取**最新**那份：按 .jpg 优先找会拿到上一轮的旧 JPG，再把刚出的新 PNG 当旧文件删掉。
    const newest = () => ['.png', '.jpg', '.jpeg', '.webp']
      .map((e) => path.join(absOut, `${basename}${e}`))
      .filter((p) => fs.existsSync(p))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? null;
    const producedOf = (res) => {
      const f = res?.file ?? res?.files?.[0]?.file ?? null;
      // 只看通道**自己报的**文件：没报就是没出图（或通道形状又变了），
      // 拿磁盘上「最新的一份」当成这次的产物去比比例，会把上一轮的旧图算进来。
      return f ? path.resolve(f) : null;
    };
    // 额度用尽 → 立刻换号：该账号从本批可用池里剔除，这张图改派给下一个可用账号。
    // 原来只能整张失败（重试是关掉的），而池子又不知道谁没额度，后面的图会继续被派过去空等到超时。
    const genOnce = async (args) => {
      try {
        return await gen(args);
      } catch (e) {
        if (e?.code !== 'DOUBAO_QUOTA_EXHAUSTED') throw e;
        const id = e.account ?? args.account;
        const list = preloaded?.accounts;
        if (Array.isArray(list)) {
          const i = list.findIndex((x) => x.id === id);
          if (i >= 0) list.splice(i, 1);
        }
        engine?.note?.(`${item.label}：账号「${e.label ?? id ?? '默认账号'}」今日额度已用完，已移出本批可用账号（剩 ${list?.length ?? 0} 个）`);
        throw e;
      }
    };

    let genArgs = null;
    let r = null;
    let usedAccountLabel = null;
    recordTiming(basename, { genStartedAt: nowIso(), imageAt: null, genMs: null, account: null });
    for (;;) {
      const accountId = parallel ? pickAccountByRoundRobin(preloaded?.accounts) : undefined;
      const accountLabel = preloaded?.accounts?.find((a) => a.id === accountId)?.label ?? '默认账号';
      engine?.note?.(`${item.label} → ${accountLabel}`);
      usedAccountLabel = accountLabel;
      genArgs = {
        imagePath: src, imagePaths, prompt, outDir: absOut, basename,
        ratio,
        // 指定窗口：generateOne 的锁也是按账号分的，两个窗口互不阻塞
        account: accountId,
        onStep: (s) => engine?.note?.(`豆包（${accountLabel}）：${s}`),
      };
      try {
        r = await genOnce(genArgs);
        break;
      } catch (e) {
        // 本批还有别的可用账号 → 这张直接改派过去（免费通道，重来不额外花钱；原本是整张失败）
        if (e?.code === 'DOUBAO_QUOTA_EXHAUSTED' && (preloaded?.accounts?.length ?? 0) > 0) continue;
        throw e;
      }
    }

    // 出图比例只能靠「提示词末尾一个 N:N」传达，豆包**不保证听**：
    // 2026-12-03 实测同一图同一段提示词 + 同一个 2:3：两次对、一次出 3:2、一次出 1:1。
    // 所以出图后**量一下宽高**，不对就重出（免费通道，最多 CUTOUT_RATIO_RETRY 次，默认 2）。
    // 注意：这不是把图裁成目标比例（那会切掉图案），而是让豆包重新按目标画幅出一张。
    const wantRatio = parseRatio(ratio);
    // 实测「末尾比例」大约只命中七成（2026-12-03：不点选择器 3 张里 2 张对），所以默认再给 3 次机会。
    const maxRatioRetry = Math.max(0, Math.min(5, Number(process.env.CUTOUT_RATIO_RETRY ?? 3)));
    let ratioRetried = 0;
    let ratioNote = '';
    if (wantRatio) {
      for (;;) {
        const produced = producedOf(r);
        const size = produced ? await imageSizeOf(produced) : null;
        if (!size) break;                                    // 没报文件/量不到尺寸就不折腾
        const got = size.width / size.height;
        const okNow = Math.abs(got - wantRatio) / wantRatio <= RATIO_TOL;
        if (okNow) break;
        if (ratioRetried >= maxRatioRetry) {
          ratioNote = ` ｜ ⚠ 比例仍不对：要 ${ratio}，实际 ${size.width}×${size.height}`;
          break;
        }
        if (engine?.isRunning?.() === false) break;           // 停止后不再起新的出图
        ratioRetried += 1;
        engine?.note?.(`比例不对（${size.width}×${size.height} ≠ ${ratio}），按 ${ratio} 重出第 ${ratioRetried} 次`);
        r = await genOnce({
          ...genArgs,
          // 重出时把比例再说一遍，并放到最前面（模型对开头更敏感；末尾的比例尾巴依然在）
          prompt: `必须严格输出 ${ratio} 画幅（宽高比就是 ${ratio}，不得改成其它比例）。${prompt}`,
        });
      }
      if (ratioRetried) ratioNote = ratioNote || ` ｜ 比例重出 ${ratioRetried} 次后对上`;
    }
    const ms = r?.ms ?? (Date.now() - t0);
    recordTiming(basename, { imageAt: nowIso(), genMs: ms, account: usedAccountLabel });

    savePrompt(absOut, absPromptDir, basename, prompt);

    // 落盘后当场转 JPG95（老板 2026-11-28）：成功则产物是 <主干>.jpg、原 PNG 删掉；失败保留原图，不判失败
    const reported = r?.file ?? r?.files?.[0]?.file ?? null;
    const rawFile = reported ? path.resolve(reported) : (newest() ?? path.join(absOut, `${basename}.png`));
    const fin = await finalizeOutput(rawFile);
    const outFile = fin.file;
    // 新图出来了：上一张的补角备份作废（否则会从上一张的备份重算）
    dropCornerBak(absOut, basename);
    // 补直角：豆包不听「四个角必须是 90 度直角」，只能在这里把四角的背景色填成主体色
    let squareNote = '';
    if (isSquareOn()) {
      try {
        const sq = await squareCorners(outFile);
        squareNote = sq.changed ? ` ｜ ${sq.message}` : '';
      } catch (e) {
        squareNote = ` ｜ ⚠ 补角没跑成：${String(e?.message ?? e)}`;
      }
    }
    const bytes = fs.existsSync(outFile) ? fs.statSync(outFile).size : (fin.converted ? fin.bytesAfter : r?.bytes ?? null);
    const jpegNote = fin.converted || /失败/.test(fin.note) ? ` ｜ ${fin.note}` : '';
    // 新图出来了：上一张的加宽前原图作废（否则取消勾选会还原成旧图）
    dropNobleed(absOut, basename);
    const size = bytes ? `${(bytes / 1048576).toFixed(1)}MB，` : '';
    const channel = cfg.provider === 'ark' ? `火山方舟 API（付费${r?.cost ? ` ${r.cost} 元` : ''}）` : '豆包网页版（免费通道）';

    // 产物自检：比例 / 透明通道 / 贴边 / 底色。不合格**不判失败**（图已出，重跑要花额度），
    // 只在消息里点名，并落 audit.json 供页面标红 +「只重抠不合格的」筛。
    let auditNote = '';
    try {
      // 自检查的是**加宽前**的图：加宽后比例天然偏离设定档位（40×60 → 44×64 差 3.3%），会被误报「比例不符」
      const au = recordAudit(basename, await auditOutput(outFile, { ratio }));
      if (!au.ok) auditNote = ' ⚠ 自检不合格：' + au.issues.map((x) => x.message).join('；');
    } catch (e) {
      auditNote = ' ⚠ 自检没跑成：' + String(e?.message ?? e);
    }
    // 加宽 2cm（页面逐张勾选的才做；在回填排队之前，保证传到淘金的是加宽后的图）
    let bleedNote = '';
    let finalFile = outFile;
    if (isBleedOn(path.basename(src))) {
      try {
        const b = await applyBleed({ outDir: absOut, inDir: path.resolve(cfg.inputDir), name: path.basename(src) });
        bleedNote = b.ok ? ` ｜ ${b.message}` : ` ｜ ⚠ 没加宽：${b.message}`;
        if (b.ok) finalFile = b.file;
      } catch (e) {
        bleedNote = ' ｜ ⚠ 加宽失败（产物保留未加宽版）：' + String(e?.message ?? e);
      }
    }
    // 回填淘金：默认关闭（任务选项 pushToTaojin=on 或页面上的「自动回填淘金」总开关）。
    // **不在这里等回填**：实时查单 + 上传 + 绑定（最长 300s）会卡住整条抠图队列。
    // 只排队，几秒后由回填桥在后台补（连续出图合并成一次），结果看页面「回填订单」那一行。
    let pushNote = '';
    const bridge = await import('./cutout-upload-bridge.mjs').catch(() => null);
    if (bridge && (cfg.pushToTaojin || bridge.isPushEnabled())) {
      try {
        bridge.scheduleSweep({ force: cfg.pushToTaojin, inputDir: cfg.inputDir, outDir: cfg.outDir });
        pushNote = ' ｜ 淘金回填：已排队（几秒内后台回填）';
      } catch (e) {
        pushNote = ' ｜ ⚠ 淘金回填没跑成：' + String(e?.message ?? e);
      }
    }
    return { ok: true, message: `已出图（${channel}）${size}${Math.round(ms / 1000)}s → ${rel(finalFile)}${squareNote}${ratioNote}${jpegNote}${bleedNote}${auditNote}${pushNote}` };
  },
});
