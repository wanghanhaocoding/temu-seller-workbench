#!/usr/bin/env node
/**
 * 日日新（SenseNova）生图 · 独立命令行程序
 *
 * 接口契约不在这里 —— 在 server/sensenova-image.mjs。命令行的 --dry-run 展示的请求体
 * 与真正发出去的是同一个 buildBody()，不存在「预览和实际不一致」的空间。
 *
 * 密钥优先级：环境变量 SENSENOVA_API_KEY > data/ai-config.json 的 sensenovaApiKey。
 * 不接受命令行参数（会进 shell 历史），也不回显、不入日志、不进文件名。
 *
 * 零外部依赖，只用 Node 22 内置模块。
 *
 * 用法：
 *   node sensenova-image.mjs "一只海獭宝宝漂浮在海面上，柔和晨光，写实摄影" -s 4K
 *   node sensenova-image.mjs "把背景换成雪山，保持主体不变" -r ./src/product.png
 *   node sensenova-image.mjs                                        # 不带参数 → 交互模式
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

import {
  MAX_N, MAX_REFS, SENSENOVA_BASE, SENSENOVA_MODEL, SIZE_PRESETS,
  buildBody, generateImages, outDir as defaultOutDir, resolveSensenovaKey, validateSize,
} from './server/sensenova-image.mjs';

const DEFAULT_SIZE = '2K';

const EXIT_OK = 0;
const EXIT_ERR = 1;
const EXIT_USAGE = 2;

const HELP = `日日新（SenseNova）生图 · 独立命令行程序

用法:
  node sensenova-image.mjs <提示词> [选项]
  node sensenova-image.mjs                 # 不带参数 → 交互模式
  node sensenova-image.mjs --help

选项:
  -m, --model <id>     模型 id（默认 ${SENSENOVA_MODEL}）
  -s, --size <规格>    2K | 4K | auto | 宽x高（默认 ${DEFAULT_SIZE}）
                       宽高须为 32 的倍数、512–4096、比例不超过 3:1
                       常用档位: ${SIZE_PRESETS.map((s) => s.value).join(' / ')}
  -n, --n <数量>       出图张数 1–${MAX_N}（默认 1）
  -o, --out <路径>     输出目录；或写成 *.png/*.jpg 则视为完整文件路径（此时 -n 必须为 1）
                       默认 ${path.relative(process.cwd(), defaultOutDir()).replace(/\\/g, '/')}/
  -r, --ref <图片>     参考图（可重复，最多 ${MAX_REFS} 张）→ 改走 /images/edits 图生图
      --format <fmt>   png | jpeg（默认 png）
      --watermark      加水印（默认不加，印刷场景不要开）
      --no-extend      关闭提示词自动扩写（默认开启）
      --b64            让服务端回 base64（默认回 url 并当场下载）
      --base <url>     覆盖 Base URL（默认 ${SENSENOVA_BASE}，也可用 SENSENOVA_BASE_URL）
      --timeout <秒>   单次请求超时（默认 300）
      --dry-run        只打印将要发送的请求（密钥打码），不调用接口、不花配额

环境变量:
  SENSENOVA_API_KEY    密钥（以 sk- 开头）。不设则回落读 data/ai-config.json
  SENSENOVA_BASE_URL   可选，覆盖 Base URL

页面版: npm run dev:all 后打开「AI设计 → 日日新生图」（同一份接口实现）
`;

function failUsage(msg) {
  console.error(`用法错误：${msg}`);
  process.exit(EXIT_USAGE);
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(EXIT_ERR);
}

function parseArgs(argv) {
  const o = {
    prompt: null, model: SENSENOVA_MODEL, size: DEFAULT_SIZE, n: 1, out: null,
    refs: [], format: 'png', watermark: false, extend: true, b64: false,
    base: process.env.SENSENOVA_BASE_URL || SENSENOVA_BASE,
    timeoutMs: 300_000, dryRun: false, help: false,
  };
  const need = (i, name) => {
    if (i + 1 >= argv.length) failUsage(`选项 ${name} 后面缺少值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '-h': case '--help': o.help = true; break;
      case '-m': case '--model': o.model = need(i, a); i++; break;
      case '-s': case '--size': o.size = need(i, a); i++; break;
      case '-n': case '--n': o.n = Number(need(i, a)); i++; break;
      case '-o': case '--out': o.out = need(i, a); i++; break;
      case '-r': case '--ref': o.refs.push(need(i, a)); i++; break;
      case '--format': o.format = String(need(i, a)).toLowerCase(); i++; break;
      case '--watermark': o.watermark = true; break;
      case '--no-extend': o.extend = false; break;
      case '--b64': o.b64 = true; break;
      case '--base': o.base = need(i, a); i++; break;
      case '--timeout': o.timeoutMs = Number(need(i, a)) * 1000; i++; break;
      case '--dry-run': o.dryRun = true; break;
      default:
        if (a.startsWith('-') && a !== '-') failUsage(`不认识的选项：${a}（--help 看用法）`);
        if (o.prompt !== null) failUsage('提示词只能给一段；多段请用引号包起来');
        o.prompt = a;
    }
  }
  return o;
}

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif',
};

/** 本地图片 → data URI（官方：编辑接口接受公网 URL 或 data URI，不接受裸 base64） */
function toDataUri(file) {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) fail(`参考图不存在：${abs}`);
  const mime = MIME[path.extname(abs).toLowerCase()];
  if (!mime) fail(`参考图格式不支持：${path.extname(abs)}（支持 png/jpg/jpeg/webp/bmp/gif）`);
  const buf = fs.readFileSync(abs);
  console.log(`· 参考图 ${path.basename(abs)} → data URI（${(buf.length / 1048576).toFixed(2)}MB）`);
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function interactive(o) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('（直接回车用括号里的默认值；Ctrl+C 退出）\n');
    o.prompt = (await rl.question('提示词: ')).trim();
    if (!o.prompt) failUsage('提示词不能为空');

    const size = (await rl.question(`尺寸 (${o.size}): `)).trim();
    if (size) o.size = size;

    const n = (await rl.question(`出图张数 (${o.n}): `)).trim();
    if (n) o.n = Number(n);

    const ref = (await rl.question('参考图路径（留空 = 纯文生图）: ')).trim();
    if (ref) o.refs.push(ref);
  } finally {
    rl.close();
  }
  return o;
}

async function main() {
  let o = parseArgs(process.argv.slice(2));
  if (o.help) {
    process.stdout.write(HELP);
    return EXIT_OK;
  }

  const interactiveMode = o.prompt === null && process.stdin.isTTY;
  if (o.prompt === null && !interactiveMode) failUsage('缺少提示词（--help 看用法）');

  if (interactiveMode) o = await interactive(o);

  // 入参校验（都在发请求之前，别浪费配额）
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > MAX_N) failUsage(`-n 必须是 1–${MAX_N} 的整数，收到 ${o.n}`);
  if (!['png', 'jpeg'].includes(o.format)) failUsage(`--format 只支持 png / jpeg，收到 ${o.format}`);
  if (o.refs.length > MAX_REFS) failUsage(`参考图最多 ${MAX_REFS} 张，收到 ${o.refs.length} 张`);
  if (!Number.isFinite(o.timeoutMs) || o.timeoutMs <= 0) failUsage('--timeout 必须是正数秒');
  const size = validateSize(o.size);
  if (!size.ok) failUsage(size.msg);
  o.size = size.value;

  const refs = o.refs.map(toDataUri);
  const isEdit = refs.length > 0;

  // 输出路径：--out 是图片文件名 → 当作整文件；否则当目录
  const outFile = o.out && /\.(png|jpe?g|webp)$/i.test(o.out) ? path.resolve(o.out) : null;
  if (outFile && o.n > 1) failUsage(`--out 指定了单个文件 ${path.basename(outFile)}，此时 -n 必须为 1`);
  const outDir = path.resolve(o.out && !outFile ? o.out : defaultOutDir());

  console.log(`\n模型    : ${o.model}`);
  console.log(`接口    : POST ${isEdit ? 'edits' : 'generations'} @ ${o.base}${isEdit ? `（参考图 ${refs.length} 张）` : ''}`);
  console.log(`尺寸    : ${o.size}　张数: ${o.n}　格式: ${o.format}${isEdit ? '（编辑接口按原图决定，output_format 不生效）' : ''}`);
  console.log(`水印    : ${o.watermark ? '开' : '关'}　提示词扩写: ${o.extend ? '开' : '关'}　返回: ${o.b64 ? 'b64_json' : 'url'}`);
  console.log(`落盘到  : ${outFile ?? outDir}`);

  if (o.dryRun) {
    console.log('\n--dry-run：只打印请求，未调用接口。');
    console.log(`Authorization: Bearer ${resolveSensenovaKey().key ? 'sk-***' : '（未配置密钥）'}`);
    const body = buildBody({
      model: o.model, prompt: o.prompt, n: o.n, size: o.size, watermark: o.watermark,
      promptExtend: o.extend, outputFormat: o.format, b64: o.b64,
    }, refs);
    const shown = { ...body };
    if (shown.prompt.length > 200) shown.prompt = `${shown.prompt.slice(0, 200)}…(${shown.prompt.length} 字)`;
    if (Array.isArray(shown.images)) shown.images = shown.images.map(() => ({ image_url: 'data:image/png;base64,<省略>' }));
    console.log(JSON.stringify(shown, null, 2));
    return EXIT_OK;
  }

  if (!resolveSensenovaKey().key) {
    fail('未配置密钥。\n'
      + '  到 https://platform.sensenova.cn 控制台创建以 sk- 开头的密钥，然后二选一：\n'
      + '    Git Bash:   export SENSENOVA_API_KEY="sk-..."\n'
      + '    PowerShell: $env:SENSENOVA_API_KEY="sk-..."\n'
      + '  或写进 data/ai-config.json： { "sensenovaApiKey": "sk-..." }');
  }

  let r;
  try {
    r = await generateImages({
      prompt: o.prompt, size: o.size, n: o.n, watermark: o.watermark, promptExtend: o.extend,
      outputFormat: o.format, refs, outDir, outFile, model: o.model, b64: o.b64,
      timeoutMs: o.timeoutMs, base: o.base,
    });
  } catch (e) {
    fail(e.message);
  }

  console.log(`\n✓ 出图 ${r.files.length} 张，用时 ${Math.round(r.ms / 1000)}s`);
  for (const f of r.files) {
    console.log(`  ${path.relative(process.cwd(), f.file).replace(/\\/g, '/')}  ${(f.bytes / 1048576).toFixed(2)}MB${f.size ? `  ${f.size}` : ''}`);
  }
  return EXIT_OK;
}

// 被 import 时不执行（便于单测纯函数）；直接运行才跑 main
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code)).catch((e) => fail(e?.stack ?? String(e)));
}
