/**
 * 商品套图任务（suitImage）—— 模板驱动的确定性变体管线
 *
 * 这个模块干什么：
 *   把「一个商品出一套多风格场景图」接进通用任务引擎。产品形态对齐竞品 whole 模式：
 *   模板定义版式（图层数 = 每组素材数），素材组 × 模板交叉产出，nameRule 控制输出结构。
 *
 * 三条变体（plan RV1，默认路径**零 AI 调用零额度消耗**）：
 *   · white-bg        rembg 本地抠图垫白底（server/suit-image/rembg.mjs）
 *   · detail-closeup  纯代码裁剪放大（零通道调用）
 *   · scene           模板透视合成，走共享底座 server/image-render/pipeline.mjs 的 renderIntoQuad
 *
 * AI 场景增强（可选开关，**默认关闭**）：仅当 aiSceneEnhance===true 且 provider==='ark' 时，
 *   scene 变体改走 generators.ark（付费），保留 maxReal=200 护栏。dryRun 与默认路径下
 *   generators 各分支调用数恒为 0（判据硬卡）。
 *
 * ⚠ 不声明 confirmToken（口径同 cutout）：一旦声明，scripts/verify-docs.mjs:99-103 的
 *   手册令牌一致性断言会要求手册出现该令牌串而导致 npm test 红。AI 增强的显式确认改由
 *   aiSceneEnhance + provider==='ark' 双开关 + note 文案 + 前端付费警示实现。
 *
 * ⚠ 续跑语义（plan brief §1-8）：不得照搬 podImage 的前缀匹配。逐张记 suite meta，
 *   一张成功两张失败不得判整套完成。
 *
 * ⚠ 输入像素格式：共享底座 decodePng 只支持 PNG，故白底/细节/场景三个变体都要求素材是 PNG；
 *   非 PNG 在**演练与真执行前同一处**显式返回失败（不再出现「演练全绿、真执行全红」）。
 *   目录白名单仍按仓库惯例含 jpg/jpeg/webp/bmp（供人工查看与后续接解码器），listCandidates
 *   会把非 PNG 的候选标成 needsConvert。
 *
 * ⚠ 参数字面（plan RV5）：scaleMode / alignmentMode / keepCanvasSize / ppiAdjust / useImageSize /
 *   layerPrefixName 是竞品实拍参数的 1:1 接口留存，**当前版本不接入渲染**（几何口径以 POC 实测的
 *   整幅映射为准，改默认几何会让既有证据失效）—— 字段 label 已标注「未接入」，避免按无效参数做决策。
 */

import fs from 'node:fs';
import path from 'node:path';

import { registerTask } from './task-runner.mjs';
import {
  SUIT_VARIANT_IDS, VARIANTS, planSuite, readSuiteMeta, writeSuiteMeta, missingOutputs, suiteEntryOk,
} from './suit-image/scene-matrix.mjs';
import {
  DEFAULT_SCENE_TEMPLATE_DIR, loadSceneTemplates, validateSceneTemplate, assertCanvasMatchesBase,
  getTemplateLayerCount, groupAssetsByLayerCount, buildSubTasks, renderName, sceneTemplateState,
  assetGroupKeyOf,
} from './suit-image/scene-templates.mjs';
import { cutoutToWhiteBg } from './suit-image/rembg.mjs';
import { cropDetail, fullBox, renderDetail } from './suit-image/detail.mjs';
import { renderLayersIntoQuad, encodePng } from './image-render/pipeline.mjs';

export const SUIT_TASK_ID = 'suitImage';

/** 真执行单次硬上限（挡住「一次点掉几百张」；演练不限） */
export const REAL_MAX = 200;

/** 单张素材的字节上限（与付费链路 server/pod-image/ark.mjs 的 MAX_INPUT_BYTES 对齐） */
const MAX_INPUT_BYTES = 30 * 1024 * 1024;

export const DEFAULT_IN_DIR = 'data/suit/in';
export const DEFAULT_OUT_DIR = 'data/suit/out';
export const DEFAULT_PROMPT_DIR = 'data/suit/prompts';
/** 场景模板目录常量（单真相源在 server/suit-image/scene-templates.mjs，这里转供 api-server 别名导入） */
export { DEFAULT_SCENE_TEMPLATE_DIR } from './suit-image/scene-templates.mjs';

/** 收件目录认的图片扩展名（任务侧唯一来源；api-server 从这里导入，避免两处手抄漂移）。
 *  形态照 server/cutout-task.mjs:45 的 Set 导出；成员与 server/pod-image/config.mjs:44 的数组完全一致。 */
export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);

/**
 * 可替换的出图通道注册表（抽出来是为了「演练/验证」能整体替换掉真实通道做桩计数）。
 *   none: 显式为 null —— 默认路径不调任何通道（AI 场景增强关闭时连这个字段都不该被碰到）
 *   ark:  付费备选，惰性导入，避免免费主路径背上它的依赖
 */
export const generators = {
  none: null,
  ark: async (args) => {
    const [{ generateAndSave }, { MODELS }] = await Promise.all([
      import('../pod-image/ark.mjs'),
      import('../pod-image/config.mjs'),
    ]);
    return generateAndSave({
      imagePath: args.imagePath, prompt: args.prompt, model: MODELS[0].id,
      size: '2K', outputFormat: 'png', outDir: args.outDir, basename: args.basename, count: 1,
    });
  },
};

/**
 * 可替换的本地渲染器注册表。三条确定性变体各一个入口，形态一致（读 → 算 → 写盘），
 * 于是验证脚本能整体桩替换，从而断言「演练绝不调渲染器」「真执行恰好被调 N 次」。
 *   local    场景变体：共享底座 renderIntoQuad（透视合成）
 *   whiteBg  白底变体：rembg 本地抠图
 *   detail   细节变体：纯代码裁剪放大
 */
export const renderers = { local: renderLayersIntoQuad, whiteBg: cutoutToWhiteBg, detail: renderDetail };

const rel = (abs) => path.relative(process.cwd(), abs).replace(/\\/g, '/');

/**
 * 产物路径收口：nameRule/payload 出来的名字必须落在产物目录内。
 *
 * ⚠ 两个坑都踩过：① p.file 可由 POST /api/tasks/suitImage/start 的 body.items 任意提供
 *   （含绝对路径与 ../），直接采信等于可写到 outDir 之外；② nameRule 的 %输出目录% 展开后
 *   自带 outDir 前缀（默认是相对路径 'data/suit/out'），此时必须**相对 cwd** 解析 ——
   相对 absOut 解析会双重拼接成 data/suit/out/data/suit/out/…（默认配置下产物落错目录）。
 */
function resolveOutFile(absOut, outName) {
  // path.resolve 一并处理两种输入并**规范化分隔符**：绝对名原样归一（Windows 上 nameRule 展开出来
  // 常是 D:\dir/sub 混合分隔符，直接 startsWith 会因 \ 与 / 不同而误判越界），相对名相对 cwd 解析。
  const root = path.resolve(absOut);
  const abs = path.resolve(process.cwd(), String(outName ?? ''));
  const withSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (abs !== root && !abs.startsWith(withSep)) {
    throw new Error(`产物路径越出产物目录：${outName}（必须落在 ${rel(root)} 内）`);
  }
  return abs;
}

/**
 * 批次内「素材组 × 模板」完成度账本。
 *
 * 为什么取代 isLastVariant：引擎 concurrency=3 会并发放飞同组多个变体，完成顺序不固定 ——
 * scene 先失败时 white-bg/detail 还在飞，旧代码在单项 catch 里即时断言「整套有没有成功产物」，
 * 读到零条 ok 就记一条**假失败**（随后同伴成功落盘，套图其实有产物）。现在按组计数，
 * 最后一个落地的变体才做整套完成度断言；beforeRun 开批时清空，避免跨批次脏状态。
 */
const _suiteLedger = new Map();
const ledgerKeyOf = (assetGroupKey, templateId) => `${assetGroupKey}::${templateId}`;

/** 参数面 11 项 + subject/ratio/skipExisting/maxCandidates（plan RV5 权威来源，字段名与默认值逐字钉死） */
export const SUIT_FIELDS = [
  { name: 'templateDir', label: '场景模板目录', type: 'text', required: true, default: DEFAULT_SCENE_TEMPLATE_DIR },
  { name: 'assetDir', label: '素材目录（商品实拍图/主图）', type: 'text', required: true, default: DEFAULT_IN_DIR },
  { name: 'outDir', label: '产物目录', type: 'text', required: true, default: DEFAULT_OUT_DIR },
  { name: 'promptDir', label: '提示词留档目录', type: 'text', required: true, default: DEFAULT_PROMPT_DIR },
  {
    name: 'variantIds', label: '变体（多选）', type: 'select', multiple: true, default: [...SUIT_VARIANT_IDS],
    options: VARIANTS.map((v) => ({ value: v.variantId, label: v.label })),
  },
  { name: 'layerPrefixName', label: '图层前缀名（智能对象按此前缀匹配素材）· 接口留存未接入', type: 'text', default: '' },
  {
    name: 'scaleMode', label: '缩放方式 · 接口留存未接入', type: 'select', default: 'proportional',
    options: [{ value: 'proportional', label: '等比 proportional' }, { value: 'stretch', label: '拉伸 stretch' }, { value: 'fitInside', label: '适应 fitInside' }],
  },
  {
    name: 'alignmentMode', label: '对齐 · 接口留存未接入', type: 'select', default: 'middleCenter',
    options: [
      { value: 'topLeft', label: '上左' }, { value: 'topCenter', label: '上中' }, { value: 'topRight', label: '上右' },
      { value: 'middleLeft', label: '中左' }, { value: 'middleCenter', label: '中中' }, { value: 'middleRight', label: '中右' },
      { value: 'bottomLeft', label: '下左' }, { value: 'bottomCenter', label: '下中' }, { value: 'bottomRight', label: '下右' },
    ],
  },
  { name: 'keepCanvasSize', label: '保留画布尺寸 · 接口留存未接入', type: 'switch', default: false },
  { name: 'ppiAdjust', label: 'PPI 自适应 · 接口留存未接入', type: 'switch', default: true },
  { name: 'useImageSize', label: '使用图片尺寸 · 接口留存未接入', type: 'switch', default: false },
  { name: 'nameRule', label: '命名规则', type: 'text', required: true, default: '%输出目录%/%模板名称%/%素材名称%/%序号%' },
  {
    name: 'templateSelectMode', label: '模板选择模式', type: 'select', default: 'all',
    options: [{ value: 'all', label: '全部模板 all' }, { value: 'random', label: '每组随机一个 random' }],
  },
  { name: 'skuMockupEnabled', label: 'SKU 样机套图', type: 'switch', default: false },
  { name: 'aiSceneEnhance', label: 'AI 场景增强（默认关闭；开启走付费 Ark）', type: 'switch', default: false },
  {
    name: 'provider', label: '出图通道', type: 'select', default: 'none',
    options: [{ value: 'none', label: '无（默认路径零 AI 调用）' }, { value: 'ark', label: '火山方舟 API（按张付费）' }],
  },
  { name: 'subject', label: '商品名', type: 'text', default: '商品', maxlength: 20 },
  { name: 'ratio', label: '宽高比', type: 'text', default: '1:1', maxlength: 10 },
  {
    name: 'skipExisting', label: '产物目录已有结果时', type: 'select', default: 'skip',
    options: [{ value: 'skip', label: '跳过（不重复跑）' }, { value: 'redo', label: '照样重跑' }],
  },
  { name: 'maxCandidates', label: '候选上限', type: 'number', default: 100, min: 1, max: 500 },
];

/** 解析任务选项（导出以便值级断言；默认值逐字照 SUIT_FIELDS） */
export function resolveOptions(options = {}) {
  const o = options ?? {};
  const variantIds = Array.isArray(o.variantIds) && o.variantIds.length ? [...o.variantIds] : [...SUIT_VARIANT_IDS];
  return {
    templateDir: o.templateDir || DEFAULT_SCENE_TEMPLATE_DIR,
    assetDir: o.assetDir || DEFAULT_IN_DIR,
    outDir: o.outDir || DEFAULT_OUT_DIR,
    promptDir: o.promptDir || DEFAULT_PROMPT_DIR,
    variantIds,
    layerPrefixName: String(o.layerPrefixName ?? ''),
    scaleMode: ['proportional', 'stretch', 'fitInside'].includes(o.scaleMode) ? o.scaleMode : 'proportional',
    alignmentMode: String(o.alignmentMode ?? 'middleCenter'),
    keepCanvasSize: o.keepCanvasSize === true,
    ppiAdjust: o.ppiAdjust !== false,
    useImageSize: o.useImageSize === true,
    nameRule: o.nameRule || '%输出目录%/%模板名称%/%素材名称%/%序号%',
    templateSelectMode: o.templateSelectMode === 'random' ? 'random' : 'all',
    skuMockupEnabled: o.skuMockupEnabled === true,
    aiSceneEnhance: o.aiSceneEnhance === true,
    provider: o.provider === 'ark' ? 'ark' : 'none',
    subject: String(o.subject ?? '').trim() || '商品',
    ratio: String(o.ratio ?? '').trim() || '1:1',
    skipExisting: o.skipExisting === 'redo' ? 'redo' : 'skip',
    maxCandidates: Math.max(1, Math.min(500, Number(o.maxCandidates) || 100)),
  };
}

/** 扫素材目录（只读，不递归、不跟随符号链接） */
export function listSuitAssets(dir) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) return { dir: abs, exists: false, files: [] };
  const files = fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map((e) => e.name)
    .sort();
  return { dir: abs, exists: true, files };
}

/** 模板缺 baseImage 时用 canvas 生成一张纯色底（validateSceneTemplate 规则②的兜底） */
function solidBasePng(t) {
  const w = Number(t.canvas.width);
  const h = Number(t.canvas.height);
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = 255; rgba[i * 4 + 1] = 255; rgba[i * 4 + 2] = 255; rgba[i * 4 + 3] = 255;
  }
  return encodePng({ width: w, height: h, rgba });
}

/** 取模板底图字节：有 baseImage 读文件，没有就按 canvas 生成纯色底 */
function baseBufOf(t, absTemplateDir) {
  if (t.baseImage) return fs.readFileSync(path.join(absTemplateDir, path.basename(String(t.baseImage))));
  return solidBasePng(t);
}

/**
 * nameRule 展开出来的是「目录/名字/序号」，没有扩展名（竞品 whole 模式由 Photoshop 补）。
 * 我们的产物必须是可解码的 PNG（AC-1），所以这里统一补 .png；已带 .png 的不重复补。
 */
export function withPngExt(name) {
  const s = String(name ?? '');
  return s.toLowerCase().endsWith('.png') ? s : `${s}.png`;
}

/** 素材是否 PNG（共享底座 decodePng 只覆盖 PNG） */
function isPng(name) {
  return path.extname(String(name)).toLowerCase() === '.png';
}

/**
 * 竞品 #L495 的失败语义：一套打完一张都没成 → 显式 throw（不得静默失败）。
 * 抽成导出函数是为了离线回归用例能直接驱动它（不必为跑一条断言去真渲染）。
 * @param {{outputs?:Array<{ok:boolean}>}} meta readSuiteMeta 的返回值
 * @returns {number} 成功的张数
 */
export function assertSuiteHasOutput(meta, templateId) {
  // 「一套」= 素材组 × 模板（plan AC-3 的统计粒度）。给了 templateId 就只数这一套的，
  // 否则数整个素材组（向后兼容单模板用法）。
  const all = (meta?.outputs ?? []).filter((o) => o && o.ok);
  const ok = templateId === undefined || templateId === null || templateId === ''
    ? all
    : all.filter((o) => String(o.templateId) === String(templateId));
  if (!ok.length) throw new Error('未找到套图成功的图片');
  return ok.length;
}

registerTask({
  id: SUIT_TASK_ID,
  label: '商品套图',
  dryRunSupported: true,
  needsTemu: false,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  // 豆包/ark 的失败多是「额度、限流、DOM 变更」这类不可自愈原因；重试会成倍烧额度，关掉引擎重试
  retry: { maxRetry: 0 },
  concurrency: 3,
  note: '实拍图 → 同商品多风格场景图（白底 rembg 本地抠图 / 细节特写纯代码裁剪 / 场景模板透视合成）。默认路径零 AI 调用零额度消耗；AI 场景增强为可选开关（默认关闭），启用时走付费 Ark 且需显式确认。不依赖 Temu 登录态。',
  batchSize: 3,
  delayMs: 2000,
  batchPauseMs: 5000,
  item: { key: 'output', label: '套图输出', hint: '留空则自动载入 素材组 × 模板 × 变体 的全部组合' },
  autoLoadCandidates: true,
  candidatesLabel: '载入素材组 × 模板 × 变体',
  fields: SUIT_FIELDS,

  /** 只读候选：素材 × 模板 × 变体（不发任何外部请求） */
  async listCandidates({ limit, options }) {
    const cfg = resolveOptions(options);
    const assets = listSuitAssets(cfg.assetDir);
    if (!assets.exists) {
      throw new Error(`素材目录不存在：${rel(assets.dir)}（先建目录并把商品实拍图放进去）`);
    }
    // 同 stem 不同扩展名（a.jpg + a.png）会拿到同一个 assetGroupKey、同一条候选 key、
    // 同一个产物路径：两条都跑时后者静默覆盖前者，suite meta 里也互相顶掉。显式抛，不猜。
    const byStem = new Map();
    for (const f of assets.files) {
      const stem = path.basename(f, path.extname(f));
      if (!byStem.has(stem)) byStem.set(stem, []);
      byStem.get(stem).push(f);
    }
    const clashes = [...byStem.entries()].filter(([, fs]) => fs.length > 1);
    if (clashes.length) {
      throw new Error(`素材目录里有同名不同扩展名的文件：${clashes.map(([stem, fs]) => `${stem}（${fs.join(' / ')}）`).join('、')} —— 同 stem 会共用一个产物路径互相覆盖，请每种格式只保留一个`);
    }
    const templates = loadSceneTemplates(cfg.templateDir);
    if (!templates.size) {
      throw new Error(`场景模板目录里没有可用模板：${rel(path.resolve(cfg.templateDir))}（套图的 scene 变体需要模板；白底/细节变体也按素材组 × 模板展开，故同样需要至少一份模板）`);
    }
    const subs = buildSubTasks(assets.files, templates, { templateSelectMode: cfg.templateSelectMode });
    const out = [];
    for (const s of subs) {
      // 共享底座只解 PNG：非 PNG 素材按文件头承诺标 needsConvert（人工查看可以，跑不行）
      const needsConvert = s.assets.filter((f) => !isPng(f));
      for (const variantId of cfg.variantIds) {
        const key = `${s.assetGroupKey}--${s.templateId}--${variantId}`;
        out.push({
          key,
          label: key,
          needsConvert: needsConvert.length > 0,
          payload: {
            // 变体维度进「素材名称」（plan 共享约定：nameRule 默认四占位符里没有变体，
            // 若不加这一层，白底/细节/场景三个变体会写到同一个路径互相覆盖）
            file: withPngExt(renderName(cfg.nameRule, {
              outputDir: cfg.outDir, templateName: s.templateId, assetName: `${s.assetGroupKey}--${variantId}`, index: 1,
            })),
            path: path.join(assets.dir, s.assets[0]),
            templateId: s.templateId,
            variantId,
            assetGroupKey: s.assetGroupKey,
            assets: s.assets,
          },
        });
      }
    }
    const cap = Math.min(limit ?? cfg.maxCandidates, cfg.maxCandidates);
    // 静默截断 = 用户以为全套跑完：超上限时显式抛，告诉人一共多少、上限多少、能怎么办
    if (out.length > cap) {
      throw new Error(`候选组合共 ${out.length} 个（素材 ${assets.files.length} 张 × 模板 ${templates.size} 份 × 变体 ${cfg.variantIds.length} 个），超过候选上限 ${cap} 个：请调大「候选上限」（≤500）、减少素材/模板/变体，或分批处理`);
    }
    return out;
  },

  /** 批次级预处理：模板只加载一次（逐项加载 = N 次目录扫描 + 全部模板 JSON 解析 + 全部底图读头）；
   *  并按本批实际项数seed完成度账本（用户手筛「只跑 scene」时，一套的期望张数就是 1 而不是 3）。 */
  async beforeRun({ options, items }) {
    _suiteLedger.clear();
    const cfg = resolveOptions(options);
    const templates = loadSceneTemplates(cfg.templateDir);
    for (const it of items ?? []) {
      const pl = it?.payload ?? {};
      const gk = String(pl.assetGroupKey ?? it?.key ?? '');
      const tid = String(pl.templateId ?? '');
      if (!gk) continue;
      const lk = ledgerKeyOf(gk, tid);
      const led = _suiteLedger.get(lk) ?? { expected: 0, settled: 0, ok: 0 };
      led.expected += 1;
      _suiteLedger.set(lk, led);
    }
    return { templates: [...templates.values()], dir: path.resolve(cfg.templateDir) };
  },

  async runItem({ item, options, dryRun, engine, preloaded }) {
    const cfg = resolveOptions(options);
    const p = item.payload ?? {};
    const variantId = String(p.variantId ?? '');
    const templateId = String(p.templateId ?? '');
    const assetGroupKey = String(p.assetGroupKey ?? item.key);
    const assets = Array.isArray(p.assets) && p.assets.length ? p.assets : [path.basename(String(p.path ?? ''))];

    const absOut = path.resolve(cfg.outDir);
    const absPromptDir = path.resolve(cfg.promptDir);
    const absAssetDir = path.resolve(cfg.assetDir);
    const absTemplateDir = path.resolve(cfg.templateDir);

    // 模板：scene 变体必须要；白底/细节不需要（VARIANTS.needsTemplate=false）。
    // beforeRun 已整批加载过就复用（逐项 loadSceneTemplates = 每项一次全目录扫描 + 全部 JSON 解析）。
    let template = null;
    if (variantId === 'scene' || cfg.skuMockupEnabled) {
      template = (preloaded?.templates ?? []).find((t) => t.templateId === templateId)
        ?? loadSceneTemplates(cfg.templateDir).get(templateId) ?? null;
      if (!template) return { ok: false, message: `模板不存在：${templateId}（${rel(absTemplateDir)}）` };
      try {
        validateSceneTemplate(template);
        assertCanvasMatchesBase(template, absTemplateDir);
      } catch (e) {
        return { ok: false, message: `模板校验失败：${e.message}` };
      }
    }

    const srcPath = path.join(absAssetDir, assets[0]);
    if (!fs.existsSync(srcPath)) return { ok: false, message: `输入图不存在：${rel(srcPath)}` };

    // 产物名（nameRule 展开）；suite meta 的 key 用稳定组合，不用 nameRule（续跑才对得上）
    const outName = withPngExt(p.file
      ? String(p.file)
      : renderName(cfg.nameRule, { outputDir: cfg.outDir, templateName: templateId, assetName: `${assetGroupKey}--${variantId}`, index: 1 }));
    let absOutFile;
    try {
      absOutFile = resolveOutFile(absOut, outName);
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }

    /* ── 真执行才会炸的门禁**前置**：演练结论必须与真执行一致 ──
       旧代码把 AI 门禁与 PNG 校验放在 dryRun return 之后，于是「演练 12 项全 ok、真执行 12 项
       全失败」。两者都是纯配置/文件名判断，前置不产生任何调用或写入，演练语义不变。 */
    if (cfg.aiSceneEnhance && cfg.provider !== 'ark') {
      return {
        ok: false,
        message: 'AI 场景增强已开启但 provider 不是 ark：默认路径零 AI 调用，请显式选择付费通道或关闭该开关',
      };
    }
    const nonPng = assets.filter((f) => !isPng(f));
    if (nonPng.length) {
      return { ok: false, message: `${variantId} 变体需要 PNG 素材（收到 ${path.extname(nonPng[0])}）：共享底座只解 PNG，请先转存` };
    }
    // 字节护栏：本地确定性链路没有付费链路的 MAX_INPUT_BYTES 闸门，一张超大图能把常驻 api-server 拖爆
    let srcBytes = 0;
    try { srcBytes = fs.statSync(srcPath).size; } catch { /* 上面 existsSync 已过，这里只兜竞态 */ }
    if (srcBytes > MAX_INPUT_BYTES) {
      return { ok: false, message: `素材超过单张上限：${(srcBytes / 1048576).toFixed(1)}MB > ${MAX_INPUT_BYTES / 1048576}MB（${rel(srcPath)}），请先缩放再跑` };
    }

    /* ── 演练：只写提示词留档，不调 generators、不调 renderers、不写 outDir ── */
    if (dryRun) {
      // 白底/细节变体不消费模板，但演练消息要带 @<version>（判据硬卡），所以这里也尽力取一次
      if (!template) {
        try {
          const t0 = (preloaded?.templates ?? []).find((t) => t.templateId === templateId)
            ?? loadSceneTemplates(cfg.templateDir).get(templateId) ?? null;
          if (t0) { validateSceneTemplate(t0); assertCanvasMatchesBase(t0, absTemplateDir); template = t0; }
        } catch { /* 模板不可用时演练消息退化成不带版本号，不因此判演练失败 */ }
      }
      let prompt = '';
      try {
        const { buildScenePrompt } = await import('./suit-image/scene-matrix.mjs');
        if (variantId === 'scene') {
          prompt = buildScenePrompt({ variantId, subject: cfg.subject, detail: '', ratio: cfg.ratio });
        } else {
          prompt = `${cfg.subject}｜${variantId}｜素材 ${assets.join('、')}`;
        }
      } catch { /* 留档失败不影响演练结论 */ }
      try {
        fs.mkdirSync(absPromptDir, { recursive: true });
        fs.writeFileSync(path.join(absPromptDir, `${assetGroupKey}--${templateId}--${variantId}.prompt.txt`), prompt);
      } catch { /* 留档失败不该让演练算失败 */ }
      const plan = planSuite({ assetGroupKey, templateId, variantIds: cfg.variantIds });
      return {
        ok: true,
        message: `演练：素材组 ${assetGroupKey}｜模板 ${template ? `${templateId}@${template.version}` : templateId}｜变体 ${variantId}｜产物 ${outName}`
          + `（本套共 ${plan.expectedCount} 张：${plan.outputs.map((o) => o.variantId).join('/')}）`,
      };
    }

    /* ── 真执行：完成度账本登记（此后每个 return 路径都必须 settle 一次） ── */
    const lk = ledgerKeyOf(assetGroupKey, templateId);
    let led = _suiteLedger.get(lk);
    if (!led) {
      // 直调 runItem（未经 beforeRun）时的兜底：按配置的变体数期望
      led = { expected: cfg.variantIds.length, settled: 0, ok: 0 };
      _suiteLedger.set(lk, led);
    }
    /** 记一项落地；同组最后落地的那一项负责整套完成度断言（一张成功两张失败不得判整套完成） */
    const settle = (ok) => {
      led.settled += 1;
      if (ok) led.ok += 1;
      if (led.settled < led.expected) return null;
      _suiteLedger.delete(lk);
      try {
        assertSuiteHasOutput(readSuiteMeta(absOut, assetGroupKey), templateId);
        return null;
      } catch (ge) {
        return String(ge.message);
      }
    };

    /* ── 续跑：该张文件在 且 suite meta 记 ok → 跳过（禁前缀匹配） ── */
    const meta = readSuiteMeta(absOut, assetGroupKey);
    if (meta.corrupt) {
      // 元数据损坏不静默降级成「没跑过」：让人看见原因，否则 AI 增强路径会重复付费
      engine?.note?.(`素材组 ${assetGroupKey} 的套图元数据损坏（${meta.corruptReason}），按未完成处理`);
    }
    if (cfg.skipExisting !== 'redo') {
      // 逐「模板 × 变体」判完成：同一素材组配多份模板时不能互相顶掉
      const entryOk = suiteEntryOk(meta, variantId, templateId);
      const fileOk = fs.existsSync(absOutFile);
      if (entryOk && fileOk) {
        const suiteErr = settle(true);
        return { skipped: true, message: `已有产物且元数据记 ok：${rel(absOutFile)}，跳过（要重跑请把「已有结果时」改成「照样重跑」）${suiteErr ? `｜${suiteErr}` : ''}` };
      }
    }

    const t0 = Date.now();
    let result = null;
    try {
      if (variantId === 'white-bg') {
        result = await renderers.whiteBg({
          inputPath: srcPath, outPath: absOutFile,
          onStep: (s) => engine?.note?.(s),
          // stopTask 后 in-flight 的 170MB 模型下载要能中断（引擎只拦新项，不拦在途请求）
          shouldStop: () => engine?.isRunning?.() === false,
        });
      } else if (variantId === 'detail-closeup') {
        const { decodePng } = await import('./image-render/pipeline.mjs');
        const img = decodePng(fs.readFileSync(srcPath));
        // 细节特写：默认整幅 + 1.5× 放大（纯代码双线性重采样，零通道调用）
        result = await renderers.detail({ source: img, outPath: absOutFile });
      } else if (variantId === 'scene') {
        if (cfg.aiSceneEnhance && cfg.provider === 'ark') {
          // 付费可选路径：走 generators.ark，单张产物 ${basename}.png
          const { buildScenePrompt } = await import('./suit-image/scene-matrix.mjs');
          const gen = generators.ark;
          const r = await gen({
            imagePath: srcPath,
            prompt: buildScenePrompt({ variantId, subject: cfg.subject, detail: '', ratio: cfg.ratio }),
            outDir: path.dirname(absOutFile),
            basename: path.basename(absOutFile, '.png'),
          });
          result = { file: absOutFile, width: null, height: null, bytes: r?.files?.[0]?.size ?? null, ms: Date.now() - t0 };
        } else {
          // 默认路径：本地透视合成（零 AI 调用）。多层模板**逐层**合成 ——
          // groupAssetsByLayerCount 按图层数分组，只合 layers[0] 会让同组其余素材静默丢失。
          if (assets.length !== template.layers.length) {
            throw new Error(`素材张数与模板图层数不符：模板 ${templateId} 声明 ${template.layers.length} 层，本组素材 ${assets.length} 张`);
          }
          const base = baseBufOf(template, absTemplateDir);
          const layers = template.layers.map((layer, i) => ({
            designBuf: fs.readFileSync(path.join(absAssetDir, assets[i])),
            quad: layer.targetQuad.map((pt) => ({ x: Number(pt[0]), y: Number(pt[1]) })),
          }));
          result = await renderers.local({
            baseBuf: base,
            layers,
            outW: Number(template.canvas.width),
            outH: Number(template.canvas.height),
            outPath: absOutFile,
            outside: 'base', // 产品路径：底图是不透明场景照，区域外必须还是那张照
          });
        }
      } else {
        return { ok: false, message: `未知变体：${variantId}` };
      }
    } catch (e) {
      await writeSuiteMeta(absOut, assetGroupKey, {
        variantId, templateId, file: rel(absOutFile), ok: false, error: String(e?.message ?? e), ms: Date.now() - t0,
      });
      // 整套完成度断言由账本上最后落地的那一项负责（替代旧的 isLastVariant：并发下完成顺序不固定，
      // 即时断言会把「同伴还在飞」误读成「整套零成功」）。走 { ok:false, message } 契约而不是让
      // throw 穿出引擎：穿出会被引擎的并发队列当成未处理拒绝（实测会把整个 node 进程带走）。
      const suiteErr = settle(false);
      if (suiteErr) return { ok: false, message: suiteErr };
      return { ok: false, message: `${variantId} 变体失败（素材组 ${assetGroupKey}｜模板 ${templateId}）：${e?.message ?? e}` };
    }

    await writeSuiteMeta(absOut, assetGroupKey, {
      variantId, templateId, file: rel(absOutFile), ok: true, bytes: result.bytes, ms: result.ms,
    });
    const suiteErr = settle(true);
    if (suiteErr) return { ok: false, message: suiteErr };

    // 提示词留档（AI 可选路径用；默认路径也留一份便于人工复盘）
    try {
      fs.mkdirSync(absPromptDir, { recursive: true });
      fs.writeFileSync(path.join(absPromptDir, `${assetGroupKey}--${templateId}--${variantId}.prompt.txt`),
        `${cfg.subject}｜${variantId}｜素材 ${assets.join('、')}｜模板 ${templateId}${template ? `@${template.version}` : ''}`);
    } catch { /* 留档失败不该让出图算失败 */ }

    const ms = result.ms ?? (Date.now() - t0);
    const size = result.bytes ? `${(result.bytes / 1048576).toFixed(1)}MB，` : '';
    const channel = variantId === 'scene' && cfg.aiSceneEnhance && cfg.provider === 'ark'
      ? '火山方舟 API（付费）'
      : (variantId === 'white-bg' ? 'rembg 本地模型' : (variantId === 'scene' ? '模板透视合成（本地）' : '纯代码裁剪（本地）'));
    return { ok: true, message: `已出图（${channel}）${size}${Math.round(ms / 1000)}s → ${rel(absOutFile)}` };
  },
});

export {
  SUIT_VARIANT_IDS, VARIANTS, planSuite, readSuiteMeta, writeSuiteMeta, missingOutputs,
  sceneTemplateState, assetGroupKeyOf,
};
