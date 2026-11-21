/**
 * POD 出图任务
 *
 * 把使用者手工在做的那条链路搬进工具：
 *   实拍图（输入目录）→ Codex 看图写图案描述 → 拼进提示词骨架 → 火山方舟出平面图 → 落盘
 *
 * 为什么挂在通用任务引擎下：进度/停止/续跑/日志/失败清单/上限护栏这套东西引擎已经全有了
 * （见 server/task-runner.mjs 顶部契约），这里只需要写三件事 —— 注册定义、列候选、runItem。
 *
 * 与平台任务的两点不同：
 *   · `needsTemu: false` —— 它不碰 Temu，没登录态也要能跑（引擎据此跳过取客户端）
 *   · 「演练」的语义是**只出提示词、不花钱出图**；提示词由 Codex 产出（走已有订阅，不额外花钱），
 *     所以演练正好用来在做图前审阅每一项的提示词，且绝不调用出图接口
 *
 * ⚠ 真执行会**花钱**（Seedream 5.0 Flash 约 0.12 元/张），所以保留 maxReal 单次上限。
 */

import fs from 'node:fs';
import path from 'node:path';

import { registerTask } from './task-runner.mjs';
import {
  MODELS, SIZES, PROVIDERS, DEFAULT_INPUT_DIR, DEFAULT_OUT_DIR, listImagesInDir, resolveOptions,
} from './pod-image/config.mjs';
import { DEFAULT_PROMPT_TEMPLATE, askCodex, buildPrompt } from './pod-image/prompt.mjs';
import { generateAndSave } from './pod-image/ark.mjs';
import { generateOne } from './doubao-web.mjs';

export const POD_IMAGE_TASK_ID = 'podImage';

/** 真执行单次硬上限（挡住「一次点掉几百块」；演练不限） */
export const REAL_MAX = 200;

const rel = (abs) => path.relative(process.cwd(), abs).replace(/\\/g, '/');

registerTask({
  id: POD_IMAGE_TASK_ID,
  label: 'POD 出图',
  dryRunSupported: true,
  needsTemu: false,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  note: '实拍图 → 平面印刷图案。演练只生成提示词（不花钱、不落盘），真执行默认走豆包网页版（免费，需先在页面里登录一次豆包）。不依赖 Temu 登录态。',
  // 逐项要等 Codex 看图，比调接口慢，所以批次小、批间隔短
  batchSize: 3,
  delayMs: 2000,
  batchPauseMs: 5000,
  item: { key: 'file', label: '图片文件名', hint: '留空则自动载入输入目录里的全部图片' },
  autoLoadCandidates: true,
  candidatesLabel: '载入输入目录的图片',
  fields: [
    {
      name: 'provider', label: '出图通道', type: 'select', required: true, default: 'doubao-web', options: PROVIDERS,
    },
    { name: 'inputDir', label: '输入图片目录', type: 'text', required: true, default: DEFAULT_INPUT_DIR },
    { name: 'outDir', label: '输出目录', type: 'text', required: true, default: DEFAULT_OUT_DIR },
    {
      name: 'promptMode', label: '提示词来源', type: 'select', default: 'codex',
      options: [
        { value: 'codex', label: 'Codex 看图生成描述（推荐，走已有订阅）' },
        { value: 'template', label: '只用模板骨架（不出描述，最省事）' },
      ],
    },
    { name: 'subject', label: '商品名（填进提示词）', type: 'text', default: '商品', maxlength: 20 },
    {
      name: 'ratio', label: '宽高比（必须按商品实际比例填）', type: 'text', required: true, default: '3:2', maxlength: 10,
    },
    { name: 'promptTemplate', label: '提示词骨架', type: 'textarea', default: DEFAULT_PROMPT_TEMPLATE },
    {
      name: 'skipExisting', label: '输出目录已有同名结果时', type: 'select', default: 'skip',
      options: [
        { value: 'skip', label: '跳过（不重复花钱）' },
        { value: 'redo', label: '照样重出' },
      ],
    },
    { name: 'model', label: '出图模型', type: 'select', default: MODELS[0].id, options: MODELS.map((m) => ({ value: m.id, label: m.label })) },
    { name: 'size', label: '出图分辨率', type: 'select', default: '2K', options: SIZES.map((s) => ({ value: s, label: s })) },
    {
      name: 'outputFormat', label: '输出格式', type: 'select', default: 'png',
      options: [{ value: 'png', label: 'PNG（无损，适合印刷）' }, { value: 'jpeg', label: 'JPEG（体积小）' }],
    },
    { name: 'count', label: '每项出图张数', type: 'number', default: 1, min: 1, max: 4 },
    { name: 'maxCandidates', label: '候选上限', type: 'number', default: 100, min: 1, max: 500 },
  ],

  /** 只读候选：扫输入目录里的图片（不发任何外部请求、不花钱） */
  async listCandidates({ limit, options }) {
    const cfg = resolveOptions(options);
    const { dir, exists, files } = listImagesInDir(cfg.inputDir);
    if (!exists) {
      throw new Error(`输入目录不存在：${rel(dir)}（先建目录并放几张实拍图）`);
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

    // 1) 提示词。演练也做这一步 —— Codex 走的是已有订阅，不额外花钱，
    //    正好让「演练」变成「出图前审阅每项的提示词」。
    let detail = '';
    if (cfg.promptMode === 'codex') {
      engine?.note?.(`Codex 正在看图：${item.label}`);
      detail = await askCodex({ imagePath: src });
      engine?.note?.(null);
    }
    const prompt = buildPrompt({
      template: cfg.promptTemplate, subject: cfg.subject, ratio: cfg.ratio, detail,
    });

    if (dryRun) {
      const preview = prompt.length > 180 ? `${prompt.slice(0, 180)}…` : prompt;
      return { ok: true, message: `演练：提示词 ${prompt.length} 字｜${preview}` };
    }

    // 2) 已有结果就不重复花钱
    const absOut = path.resolve(cfg.outDir);
    const exist = fs.existsSync(absOut)
      ? fs.readdirSync(absOut).filter((f) => f.startsWith(`${basename}.`) || f.startsWith(`${basename}-`))
      : [];
    if (cfg.skipExisting !== 'redo' && exist.length) {
      return { skipped: true, message: `输出目录已有 ${exist.length} 个同名结果，跳过（要重出请把「已有同名结果时」改成「照样重出」）` };
    }

    // 3) 出图 + 当场落盘
    //    默认走豆包网页版（免费）；ark 是按张付费的备选。默认值都在配置里。
    let msg;
    if (cfg.provider === 'ark') {
      const r = await generateAndSave({
        imagePath: src, prompt, model: cfg.model, size: cfg.size,
        outputFormat: cfg.outputFormat, outDir: absOut, basename, count: cfg.count,
      });
      const sizes = r.files.map((f) => f.size).filter(Boolean).join(' / ');
      msg = `已出图 ${r.files.length} 张${sizes ? `（${sizes}）` : ''}，约 ${r.cost} 元，${Math.round(r.ms / 1000)}s → ${rel(absOut)}/${basename}.*`;
    } else {
      const r = await generateOne({
        imagePath: src, prompt, outDir: absOut, basename,
        // 宽高比：任务配置里那个 ratio 同时要喂给豆包的比例选择器 ——
        // 只在提示词尾巴上写「，3:2」豆包并不理会（实测出来的是方图）。
        ratio: cfg.ratio,
        onStep: (s) => engine?.note?.(`豆包：${s}`),
      });
      msg = `已出图（豆包网页版）${(r.bytes / 1048576).toFixed(1)}MB，${Math.round(r.ms / 1000)}s → ${rel(absOut)}/${path.basename(r.file ?? `${basename}.png`)}`;
    }

    // 提示词留档：出了什么问题，至少能查到当时用的是哪段提示词
    try {
      fs.writeFileSync(path.join(absOut, `${basename}.prompt.txt`), prompt);
    } catch { /* 留档失败不该让出图算失败 */ }

    return { ok: true, message: msg };
  },
});
