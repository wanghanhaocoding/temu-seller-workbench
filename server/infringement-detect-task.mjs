/**
 * 「侵权检测」两个任务（竞品模块: aiInfringementDetection / collectProductInfringementDetection）
 *
 * 竞品里这两个任务的判定文本来自**它自家服务端**的 AI 文本生成接口
 * （`temu/task_ai/generate_text`，L2'：客户端无模型无算力），因此本地实现走
 * server/ai-judge.mjs 的本地判定通道（provider: vlm / doubao-web / ark / fixture）。
 * **这是 plan.deviations D1（AI 提供方替换）**：只替换提供方，prompt 形状、返回 JSON 形状
 * （`infringement_index`）、分档边界、统计字段、队列语义全部与契约一致；提供方本身不等价。
 * 判定通道的可用性口径与「绝不伪造 index」的硬约束见 server/ai-judge.mjs 头部注释。
 *
 * 契约 §2.8 `infringementDetection`（本地目录 → 落盘 4 目录）：
 *   · params.data：`inputDir`（必填）、`outputDir`（必填）；4 个产出目录固定
 *     `正常图片/疑似图片/侵权图片/失败图片`
 *   · `params.reportData = {normalNum:0,suspiciousNum:0,infringementNum:0}`；`pLimit(30)`；
 *     失败图 `copyFileSync` 到「失败图片」；`isRunning` 为假 → 子任务 return
 *   · 分档（含 51–60 落侵权档这一实测差异）见 ai-judge.mjs 的 classifyDirIndex
 * 契约 §2.9 `collectProductInfringementDetection`（云端商品图片 URL → 不落盘）：
 *   · `products[]`（元素 `{id, product_name, urls}`）；urls 直接作为判定输入；
 *     **不落盘、不复制文件、不碰 Temu**；分档见 ai-judge.mjs 的 classifyCollectIndex
 *
 * 契约 §3 横向对照：两个服务都是 `pLimit(30)`、无固定 sleep、reportData 三项
 * （本引擎的等价物是 `concurrency: 30` + 不声明 `sleepMs` + `engine.count`）。
 *
 * 关于契约里的 `withTimeout(new Mutex(), 30000)`：它只是为了让「判定完成后自增计数」这一步
 * 串行（`#L148`）。Node 是单线程、`engine.count` 是同步的读-改-写，中间没有 await，
 * 因此天然原子 —— 用一个 30s 超时锁去包裹它没有额外语义，这里不引入多余锁（等价性说明）。
 *
 * 证据行号：`service__temu__task__aiInfringementDetection.js#L95-L250`、
 * `service__temu__task__collectProductInfringementDetection.js#L41-L147`。
 */

import fs from 'node:fs';
import path from 'node:path';

import { registerTask } from './task-runner.mjs';
import {
  DEFAULT_JUDGE_PROVIDER,
  JUDGE_PROVIDERS,
  PROVIDER_FIXTURE,
  classifyCollectIndex,
  classifyDirIndex,
  judgeImages,
  judgeProviderBlocker,
  resolveJudgeProvider,
} from './ai-judge.mjs';

export const INFRINGE_TASK_ID = 'infringementDetection';
export const COLLECT_INFRINGE_TASK_ID = 'collectProductInfringementDetection';

/** 真执行确认令牌（两个任务各自一枚） */
export const INFRINGE_CONFIRM_TOKEN = 'INFRINGE_DETECT';
export const COLLECT_INFRINGE_CONFIRM_TOKEN = 'COLLECT_INFRINGE';

/** 真执行单次上限（契约 §3 的 pLimit(30) 是并发，不是上限；上限是本工具的护栏） */
export const REAL_MAX = 2000;

/** 并发上限 = 竞品 `pLimit(30)` */
export const CONCURRENCY = 30;

/** 目录型任务的默认输入/输出目录（只作默认值；演练绝不创建） */
export const DEFAULT_INPUT_DIR = 'data/infringe/in';
export const DEFAULT_OUTPUT_DIR = 'data/infringe/out';

/** 契约 §2.8 固定的 4 个落盘目录名（不得改名、不得合并） */
export const BUCKET_NORMAL = '正常图片';
export const BUCKET_SUSPICIOUS = '疑似图片';
export const BUCKET_INFRINGEMENT = '侵权图片';
export const BUCKET_FAILED = '失败图片';
export const BUCKETS = [BUCKET_NORMAL, BUCKET_SUSPICIOUS, BUCKET_INFRINGEMENT, BUCKET_FAILED];

/** 只枚举图片（大小写不敏感），与 pod-image/config.mjs 的 IMAGE_EXTS 同口径 */
export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];

/** 两个任务的统计初值（契约 §2.8 #L130-L132 / §2.9 #L53-L55） */
const REPORT_DATA_TEMPLATE = { normalNum: 0, suspiciousNum: 0, infringementNum: 0 };

/** 复用的 provider 字段描述（两个任务各声明一份，前端按 fields 渲染） */
const providerField = () => ({
  name: 'provider',
  label: 'AI 判定通道',
  type: 'select',
  required: true,
  options: JUDGE_PROVIDERS.map((p) => ({ value: p.value, label: p.label })),
  default: DEFAULT_JUDGE_PROVIDER,
});

function resolveDirOptions(options) {
  const o = options ?? {};
  return {
    inputDir: String(o.inputDir ?? DEFAULT_INPUT_DIR),
    outputDir: String(o.outputDir ?? DEFAULT_OUTPUT_DIR),
    provider: o.provider ?? DEFAULT_JUDGE_PROVIDER,
  };
}

function resolveCollectOptions(options) {
  const o = options ?? {};
  return {
    productsJson: o.productsJson ?? '',
    provider: o.provider ?? DEFAULT_JUDGE_PROVIDER,
  };
}

/** fixture 的判定分不是真实 AI 判定，落日志时必须标明来源，免得被当成真结论 */
function providerTag(provider) {
  return provider === PROVIDER_FIXTURE ? '【fixture 判定：分数来自稳定哈希，非真实 AI 结论】' : '';
}

/**
 * 自检模式的显式 opt-in 开关名（裁定A：「fixture 禁止进真执行」被重新定性为
 * 「自检模式 + 显式 opt-in」——真执行下只有 `options[ALLOW_FIXTURE_REAL_WRITE] === true`
 * 才放行 fixture；默认整批拒绝）。
 */
export const ALLOW_FIXTURE_REAL_WRITE = 'allowFixtureRealWrite';
/** 自检落盘时写在 outputDir 根目录的显眼说明文件名（
 * 目的：让这棵由哈希决定的产物树**不可能**被误读为「真实 AI 判定链路已验证」） */
export const FIXTURE_NOTICE_FILE = 'FIXTURE-非真实AI判定-说明.txt';

/**
 * 自检落盘（显式 opt-in）时写一份显眼的 FIXTURE 说明文件到 outputDir 根目录。
 * 幂等：内容不含时间戳/随机值，重复写同一份字节（自检产物仍可复算）。
 */
function writeFixtureNotice(outputDir) {
  const dir = path.resolve(outputDir);
  const file = path.join(dir, FIXTURE_NOTICE_FILE);
  const body = [
    '⚠ 本目录是一次 FIXTURE 自检落盘，不是真实 AI 侵权判定结果。',
    '',
    '· provider = fixture：判定分由 sha1(图片路径) % 101 这个稳定哈希算出（server/ai-judge.mjs 的',
    '  fixtureIndexOf），不联网、不调模型，因此「正常图片/疑似图片/侵权图片」三个目录的分布是',
    '  路径的函数，没有任何图片内容语义。',
    '· 用途：仅为离线自检/演练（不碰 Temu、不联网），用于验证分档边界、落盘顺序与失败图片分支。',
    '· 禁止：不得把本目录当作侵权检测真链路或 G2 验收证据（裁定A：fixture 禁止进真执行）。',
    `· 触发条件：dryRun=false + provider=fixture + options.${ALLOW_FIXTURE_REAL_WRITE}=true（显式 opt-in）。`,
    '  去掉该 opt-in 后，同样的调用会被批次预检整批拒绝（见 server/infringement-detect-task.mjs 的 probeProvider）。',
    '',
  ].join('\n');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

/** 判定分 → 统计键（契约 §2.8 的 reportData 三项） */
function dirCountKey(bucket) {
  if (bucket === BUCKET_NORMAL) return 'normalNum';
  if (bucket === BUCKET_SUSPICIOUS) return 'suspiciousNum';
  return 'infringementNum';
}

/** 分档结果 → 统计键（契约 §2.9 的 reportData 三项） */
function collectCountKey(bucket) {
  if (bucket === 'normal') return 'normalNum';
  if (bucket === 'suspicious') return 'suspiciousNum';
  return 'infringementNum';
}

/**
 * 失败图 `copyFileSync` 到「失败图片」（契约 §2.8 #L182、#L204-L212）。
 * 源文件不存在就不复制（拿不到原图时复制只会再抛一次）；复制本身失败由调用方吞掉，
 * 不能让它掩盖真正的判定失败原因。
 */
function copyFailedImage({ outputDir, src }) {
  if (!src || !fs.existsSync(src)) return null;
  const dir = path.resolve(outputDir, BUCKET_FAILED);
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, path.basename(src));
  fs.copyFileSync(src, dst);
  return dst;
}

/** 采集商品 JSON → 待办项（元素 `{id, product_name, urls}`） */
function parseProducts(productsJson) {
  const raw = String(productsJson ?? '').trim();
  if (!raw) throw new Error('采集商品 JSON 为空：请填写 products（元素 {id, product_name, urls}）');
  let arr;
  try {
    arr = JSON.parse(raw);
  } catch (e) {
    throw new Error(`采集商品 JSON 解析失败：${String(e?.message ?? e).slice(0, 120)}`);
  }
  if (!Array.isArray(arr) || !arr.length) {
    throw new Error('采集商品 JSON 必须是非空数组（元素 {id, product_name, urls}）');
  }
  return arr;
}

/** urls 归一化为数组：数组原样；字符串按逗号/空白切（契约 §2.9 的 urlList） */
function normalizeUrls(urls) {
  if (Array.isArray(urls)) return urls.map((u) => String(u ?? '').trim()).filter(Boolean);
  return String(urls ?? '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * 批次级 provider 预检：非 fixture 通道不可用 → 整批以可操作错误结束（不静默全跳过）。
 *
 * step 4-review CORR-6 新增闸门（用户计划级裁定A）：**`!dryRun && provider === fixture` 整批拒绝**。
 * fixture 的判定分是稳定哈希（ai-judge.mjs:154 `fixtureIndexOf`），不是真实 AI 结论；以前它能一路完成
 * 真执行，在 out/ 里落下一棵 `ok=1 / dry_run=0`、失败支连 provider 标记都没有的伪证据树。
 * 默认就是拒绝（白名单式：题目里写的就是这个条件）；唯一的放行方式是**显式 opt-in**
 * `options[ALLOW_FIXTURE_REAL_WRITE] === true` —— 即裁定A 的「自检模式」，且放行时必须在
 * outputDir 写显眼的 FIXTURE 说明文件（见 beforeRun / writeFixtureNotice）。
 *
 * 抛错而不是静默返回：引擎把 beforeRun 的异常落成 `state.error = '预处理失败：…'` + `status='error'`，
 * 且**一项都不会跑**（task-runner.mjs:458-470）—— 这就是「整批拒绝、报错不得静默」。
 */
async function probeProvider(options, dryRun) {
  const provider = resolveJudgeProvider({ provider: options?.provider });
  if (!dryRun && provider === PROVIDER_FIXTURE && options?.[ALLOW_FIXTURE_REAL_WRITE] !== true) {
    throw new Error(
      'fixture 判定通道禁止用于真执行：fixture 分数是稳定哈希、不是真实 AI 判定（裁定A）；'
      + '请改用 doubao-web / ark，或显式开启自检模式（options.' + ALLOW_FIXTURE_REAL_WRITE + ' = true）',
    );
  }
  const reason = await judgeProviderBlocker({ provider });
  if (reason) throw new Error(`AI 判定通道不可用：${reason}`);
  return {
    provider,
    // 自检落盘（fixture + 真执行 + 显式 opt-in）：用于在 outputDir 写 FIXTURE 说明文件
    fixtureRealWrite: !dryRun && provider === PROVIDER_FIXTURE,
  };
}

// ── 2.8 侵权检测（本地目录 → 落盘 4 目录）──────────────────────────

registerTask({
  id: INFRINGE_TASK_ID,
  label: '侵权检测',
  dryRunSupported: true,
  needsTemu: false,
  confirmToken: INFRINGE_CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  concurrency: CONCURRENCY,
  reportData: { ...REPORT_DATA_TEMPLATE },
  note: '按输入目录里的图片逐张做侵权判定，真执行按判定结果把图片复制进输出的 4 个目录：正常图片 / 疑似图片 / 侵权图片 / 失败图片（对齐竞品 §2.8）。判定文本来自本地 AI 判定通道（provider: doubao-web / ark / fixture），不是竞品服务端。⚠ 判定通道不可用时会显式报错、绝不伪造判定分；**fixture 禁止进真执行**（裁定A：仅自检模式 + 显式 opt-in 可落盘，且会在输出目录写 FIXTURE 说明文件），其分数在日志里会标明。本任务不碰 Temu。',
  // 逐项可能要走本地 AI 通道，批次别太大；不声明 sleepMs（契约 §3：两个服务都无固定 sleep）
  batchSize: 20,
  item: {
    key: 'imagePath',
    label: '图片路径',
    hint: '每行一个图片绝对路径；留空则自动载入「输入图片目录」里的全部图片',
  },
  autoLoadCandidates: true,
  candidatesLabel: '载入输入目录的图片',
  fields: [
    { name: 'inputDir', label: '输入图片目录', type: 'text', required: true, check: 'dir', default: DEFAULT_INPUT_DIR },
    { name: 'outputDir', label: '输出目录（真执行时按分档建 4 个子目录）', type: 'text', required: true, check: 'dir', default: DEFAULT_OUTPUT_DIR },
    providerField(),
  ],

  /** 只读候选：枚举输入目录里的图片；目录不存在直接抛（引擎会把预处理失败置为 error） */
  async listCandidates({ limit = REAL_MAX, options } = {}) {
    const cfg = resolveDirOptions(options);
    const abs = path.resolve(cfg.inputDir);
    if (!fs.existsSync(abs)) throw new Error(`输入目录不存在：${cfg.inputDir}`);
    const max = Math.max(1, Number(limit) || REAL_MAX);
    return fs.readdirSync(abs)
      .filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))
      .sort()
      .slice(0, max)
      .map((f) => {
        const full = path.join(abs, f);
        return { key: full, label: f, payload: { imagePath: full } };
      });
  },

  /** 批次级预检：判定通道不可用 → 整批报错（不伪装成「全部跳过」）；fixture 真执行默认整批拒绝 */
  async beforeRun({ options, dryRun }) {
    const pre = await probeProvider(options, dryRun);
    if (pre.fixtureRealWrite) {
      // 自检模式（显式 opt-in）：落盘前先把显眼的 FIXTURE 说明文件写进 outputDir
      pre.fixtureNotice = writeFixtureNotice(resolveDirOptions(options).outputDir);
    }
    return pre;
  },

  async runItem({ item, options, dryRun, engine, preloaded }) {
    // 契约 §2.8：`!isRunning` → 子任务 return（唯一停止点）
    if (!engine.isRunning()) return { skipped: true, message: '任务已停止' };

    const cfg = resolveDirOptions(options);
    const imagePath = String(item.payload?.imagePath ?? item.key);
    const provider = preloaded?.provider ?? resolveJudgeProvider({ provider: cfg.provider });
    // providerTag 前移（CORR-6 非冲突子集）：失败分支也必须带来源标记，否则失败图分档与
    // 「是真实判定还是 fixture 哈希」在日志里不可区分。
    const tag = providerTag(provider);

    // runItem 侧的同一道闸（防御性重复）：beforeRun 的整批拒绝是主闸，但 runItem 可能被
    // 单独驱动（探针/续跑），这里不让它在真执行下写出 fixture 分档
    if (!dryRun && provider === PROVIDER_FIXTURE && options?.[ALLOW_FIXTURE_REAL_WRITE] !== true) {
      return { ok: false, message: `fixture 判定通道禁止用于真执行（分数是稳定哈希，非真实 AI 判定）${tag}` };
    }

    // ① 判定（不可用/失败 → 失败图进「失败图片」，该项记失败）
    let index;
    try {
      const judged = await judgeImages({ provider, imagePaths: [imagePath], subTaskId: item.key });
      index = judged.index;
    } catch (e) {
      if (!dryRun) {
        try { copyFailedImage({ outputDir: cfg.outputDir, src: imagePath }); } catch { /* 复制失败不掩盖原错 */ }
      }
      return { ok: false, message: `${String(e?.message ?? e).slice(0, 200)}${tag}` };
    }

    // ② 分档（§2.8 的边界，含 51–60 落侵权档）
    let bucket;
    try {
      bucket = classifyDirIndex(index);
    } catch (e) {
      if (!dryRun) {
        try { copyFailedImage({ outputDir: cfg.outputDir, src: imagePath }); } catch { /* 同上 */ }
      }
      return { ok: false, message: `${String(e?.message ?? e).slice(0, 200)}${tag}` };
    }

    // ③ 演练：只报分档，绝不建目录、绝不复制文件
    if (dryRun) {
      engine.count(dirCountKey(bucket), 1);
      return { ok: true, message: `演练：${imagePath} → ${bucket}（index ${index}）${tag}` };
    }

    // ④ 真执行：建分档目录 → copyFileSync 落盘 → 计数（复制失败 → 失败图 + 该项失败）
    try {
      const dir = path.resolve(cfg.outputDir, bucket);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(imagePath, path.join(dir, path.basename(imagePath)));
    } catch (e) {
      try { copyFailedImage({ outputDir: cfg.outputDir, src: imagePath }); } catch { /* 同上 */ }
      return { ok: false, message: `复制到「${bucket}」失败：${String(e?.message ?? e).slice(0, 160)}` };
    }
    engine.count(dirCountKey(bucket), 1);
    return { ok: true, message: `${imagePath} → ${bucket}（index ${index}）${tag}` };
  },
});

// ── 2.9 采集商品侵权检测（云端商品图片 URL → 不落盘、不碰 Temu）──────

registerTask({
  id: COLLECT_INFRINGE_TASK_ID,
  label: '采集商品侵权检测',
  dryRunSupported: true,
  needsTemu: false,
  confirmToken: COLLECT_INFRINGE_CONFIRM_TOKEN,
  maxReal: REAL_MAX,
  interfaceStatus: 'ready',
  concurrency: CONCURRENCY,
  reportData: { ...REPORT_DATA_TEMPLATE },
  note: '按采集商品的图片链接逐个商品做侵权判定，只分类、**不落盘**、**不调 Temu**（对齐竞品 §2.9）。输入是采集商品 JSON（元素 {id, product_name, urls}）。判定文本来自本地 AI 判定通道（provider: doubao-web / ark / fixture）；通道不可用会显式报错、绝不伪造判定分。',
  batchSize: 20,
  item: {
    key: 'collectId',
    label: '采集商品 ID',
    hint: '每行一个采集商品 ID；留空则自动载入「采集商品 JSON」里的全部商品',
  },
  autoLoadCandidates: true,
  candidatesLabel: '载入采集商品 JSON',
  fields: [
    {
      name: 'productsJson',
      label: '采集商品 JSON',
      type: 'textarea',
      required: true,
      default: '',
      hint: 'JSON 数组，元素形如 {"id": 采集商品ID, "product_name": "商品名", "urls": ["图片链接1", "图片链接2"]}；urls 也可写成逗号分隔的字符串',
    },
    providerField(),
  ],

  /** 只读候选：解析采集商品 JSON（不发任何外部请求） */
  async listCandidates({ limit = REAL_MAX, options } = {}) {
    const cfg = resolveCollectOptions(options);
    const products = parseProducts(cfg.productsJson);
    const max = Math.max(1, Number(limit) || REAL_MAX);
    const items = products
      .filter((p) => p && p.id !== undefined && p.id !== null && String(p.id).trim() !== '')
      .map((p) => ({
        key: String(p.id),
        label: String(p.product_name ?? p.id),
        payload: { ...p },
      }));
    if (!items.length) {
      throw new Error('采集商品 JSON 里没有带 id 的元素（元素形状：{id, product_name, urls}）');
    }
    return items.slice(0, max);
  },

  /** 批次级预检：同 §2.8（共用 probeProvider）——fixture 真执行同样默认整批拒绝（裁定A 无例外） */
  async beforeRun({ options, dryRun }) {
    return probeProvider(options, dryRun);
  },

  async runItem({ item, options, dryRun, engine, preloaded }) {
    // 契约 §2.9：`!isRunning` → 子任务 return
    if (!engine.isRunning()) return { skipped: true, message: '任务已停止' };

    const cfg = resolveCollectOptions(options);
    const provider = preloaded?.provider ?? resolveJudgeProvider({ provider: cfg.provider });
    // runItem 侧的同一道闸（防御性重复，与 §2.8 对称）：即便有人绕过 beforeRun 直接驱动
    // runItem，也不让 fixture 分数以 ok=1 的真执行结果进入统计
    if (!dryRun && provider === PROVIDER_FIXTURE && options?.[ALLOW_FIXTURE_REAL_WRITE] !== true) {
      return { ok: false, message: `fixture 判定通道禁止用于真执行（分数是稳定哈希，非真实 AI 判定）${providerTag(provider)}` };
    }
    const label = String(item.payload?.product_name ?? item.label ?? item.key);
    const urls = normalizeUrls(item.payload?.urls);
    if (!urls.length) {
      return { skipped: true, message: '该采集商品没有可判定的 urls（用「载入采集商品 JSON」从商品 JSON 载入）' };
    }

    // ① 判定：urls 直接交给判定通道（不落盘、不下载、不调 Temu）
    let index;
    try {
      const judged = await judgeImages({ provider, imageUrls: urls, subTaskId: item.key });
      index = judged.index;
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e).slice(0, 200) };
    }

    // ② 分档（§2.9 的边界；与 §2.8 分开实现）
    let bucket;
    try {
      bucket = classifyCollectIndex(index);
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e).slice(0, 200) };
    }

    engine.count(collectCountKey(bucket), 1);
    const tag = providerTag(provider);
    const head = dryRun ? '演练：' : '';
    return { ok: true, message: `${head}${label} → ${bucket}（index ${index}，urls ${urls.length} 张，不落盘）${tag}` };
  },
});
