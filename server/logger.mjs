/**
 * 运行日志：控制台 + 落盘（后端 API / 任务引擎 / 启动器共用）
 *
 * 这个模块干什么：给进程装一套「带时间戳/级别/pid/tag」的日志，同时写控制台与文件。
 * 为什么这么干：
 *   · 后端原本只有 console.*（181 处）且**只有控制台** —— 服务窗口一关、一滚动，线索就没了，
 *     排查只能靠重跑复现。现在同一份输出自动落盘，出事后直接读文件。
 *   · 用「接管 console」而不是逐个改调用点：既有 181 处调用一字不动就全部落盘，
 *     且**控制台输出格式一字未改**（脚本/文档里的既有输出口径与断言不受影响）。
 *
 * 行格式（对齐竞品 Electron 客户端实测口径，方便两边互相参照）：
 *   YYYY-MM-DD HH:mm:ss,mmm LEVEL pid [tag] message
 *   多行内容（堆栈等）续行统一缩进 4 空格 —— 保证「按行 grep 前缀」永远可用。
 *
 * 文件（默认 <仓库根>/logs，`*.log` 与 `logs/` 已在 .gitignore 里）：
 *   logs/app-YYYYMMDD.log        当前级别及以上的全量日志
 *   logs/app-error-YYYYMMDD.log  仅 WARN/ERROR（含堆栈）—— 排查先看这个
 *
 * 环境变量（都有默认值，日常不用设）：
 *   TEMU_LOG_LEVEL      debug|info|warn|error  默认 debug（排查优先；嫌吵就设 info）
 *   TEMU_LOG_DIR        日志目录               默认 <仓库根>/logs
 *   TEMU_LOG_CONSOLE    0 = 不往控制台打       默认 1
 *   TEMU_LOG_HTTP       0 = 不记 HTTP 访问日志 默认 1
 *   TEMU_LOG_MAX_MB     单文件上限 MB          默认 64（超了停止写该文件并留一行提示）
 *   TEMU_LOG_KEEP_DAYS  保留天数               默认 7（0 = 不清理）
 *
 * ⚠ 敏感性（硬约束）：令牌/cookie/Authorization 一律不进日志 —— 落盘前统一过 redact()。
 *   口径见 coding-conventions「敏感性」与 api-server 的 API_TOKEN 注释。
 * ⚠ 日志写失败绝不能让主流程挂掉：所有 fs 操作都被包住，但**失败会提示一次**，不静默吞掉。
 */

import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';

/** 仓库根：本文件在 <root>/server/ 下 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
/** 级别 → 对应的原始 console 方法（控制台走原方法，保持既有行为与颜色通道） */
const CONSOLE_METHOD = { debug: 'debug', info: 'log', warn: 'warn', error: 'error' };

/** 原始 console：一旦被接管，内部仍要靠这几个把内容打到控制台 */
const originals = {
  log: console.log.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: console.debug.bind(console),
};

function readBool(name, dflt) {
  const raw = process.env[name];
  if (raw == null || raw === '') return dflt;
  return !/^(0|false|no|off)$/i.test(String(raw).trim());
}

function readNum(name, dflt) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : dflt;
}

function readLevel() {
  const raw = String(process.env.TEMU_LOG_LEVEL ?? 'debug').trim().toLowerCase();
  // 写错就退回默认，不因为一个环境变量的笔误让日志整体消失
  return LEVELS[raw] ?? LEVELS.debug;
}

const state = {
  installed: false,
  level: readLevel(),
  dir: path.resolve(process.env.TEMU_LOG_DIR || path.join(ROOT, 'logs')),
  name: 'app',
  console: readBool('TEMU_LOG_CONSOLE', true),
  http: readBool('TEMU_LOG_HTTP', true),
  maxBytes: readNum('TEMU_LOG_MAX_MB', 64) * 1024 * 1024,
  keepDays: readNum('TEMU_LOG_KEEP_DAYS', 7),
  /** 文件 → 已写字节数（首写时 statSync 取初值，避免与别的进程各写一半时判断失真） */
  written: new Map(),
  overflowed: new Set(),
  fileErrorReported: false,
};

// ── 时间与格式化 ────────────────────────────────────────
const pad = (n, w = 2) => String(n).padStart(w, '0');

/** 本地时区 `YYYY-MM-DD HH:mm:ss,mmm`（与竞品日志口径一致） */
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())},${pad(d.getMilliseconds(), 3)}`;
}

const dayKey = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

/** 控制台表头：比文件短，省掉日期（同一天同一个窗口，日期是噪音） */
const consoleStamp = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())},${pad(d.getMilliseconds(), 3)}`;

// ── 脱敏 ────────────────────────────────────────────────
/**
 * `key: value` / `key=value` 形式的凭据。两个坑：
 *   1. `x-api-token` 这类长名字必须排在前面的分支，否则 `token` 先命中、只掩掉后半截；
 *   2. 值可能是 `Bearer <token>`（带空格），所以先试“Bearer + 串”，再退回无空白串。
 */
const SECRET_KV = /((?:x-api-token|api[_-]?token|access[_-]?token|refresh[_-]?token|confirm[_-]?token|api[_-]?key|apikey|ark[_-]?key|secret[_-]?key|access[_-]?key|client[_-]?secret|token|password|passwd|pwd|secret|authorization|cookie|set-cookie|session[_-]?id)["']?\s*[:=]\s*["']?)(?:Bearer\s+\S{4,}|Bearer|[^\s"',;}\]]{1,})/gi;

/** cookie 头：值里可能带 `;`，所以要一直掩到行尾（只掩 cookie 这一行，不影响其它内容） */
const COOKIE_LINE = /^([^\n]*?\b(?:cookie|set-cookie)\b["']?\s*[:=]\s*)[^\n]*$/gim;

/** 独立的 Bearer 串（不一定带 `key=` 前缀） */
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi;

export function redact(text) {
  return String(text)
    .replace(COOKIE_LINE, '$1***')
    .replace(SECRET_KV, '$1***')
    .replace(BEARER, 'Bearer ***');
}

/** 深度足够（4 层）+ 保留堆栈；同时兼容 printf 占位符（%s/%d/%j） */
function formatArgs(args) {
  return util.formatWithOptions(
    { depth: 4, breakLength: 120, maxArrayLength: 50, maxStringLength: 4000 },
    ...args,
  );
}

// ── 落盘 ────────────────────────────────────────────────
function reportFileError(e) {
  if (state.fileErrorReported) return;
  state.fileErrorReported = true;
  originals.error(`[logger] 日志落盘失败（仅提示一次）：${e?.message ?? e}；目录=${state.dir}`);
}

function appendTo(file, line) {
  if (state.overflowed.has(file)) return;
  if (!state.written.has(file)) {
    try { state.written.set(file, fs.statSync(file).size); } catch { state.written.set(file, 0); }
  }
  const size = state.written.get(file) + Buffer.byteLength(line) + 1;
  if (state.maxBytes && size > state.maxBytes) {
    state.overflowed.add(file);
    try {
      fs.appendFileSync(file, `${stamp()} WARN ${process.pid} [logger] ${path.basename(file)} 已达 ${Math.round(state.maxBytes / 1048576)}MB 上限，本文件本次运行不再写入（TEMU_LOG_MAX_MB 可调）\n`);
    } catch (e) { reportFileError(e); }
    return;
  }
  try {
    fs.mkdirSync(state.dir, { recursive: true });
    fs.appendFileSync(file, line + '\n');
    state.written.set(file, size);
  } catch (e) {
    reportFileError(e);
  }
}

/** 一行落盘：全量文件 + （WARN/ERROR 时）错误专档 */
function appendLine(level, line) {
  const day = dayKey();
  appendTo(path.join(state.dir, `${state.name}-${day}.log`), line);
  if (level === 'warn' || level === 'error') {
    appendTo(path.join(state.dir, `${state.name}-error-${day}.log`), line);
  }
}

function fileLine(level, tag, text) {
  // 先去掉尾部空白/换行（既有代码常写 `console.log(\`…\\n\`)`），否则会多出一行缩进空行
  const body = redact(text).replace(/\s+$/, '');
  return `${stamp()} ${level.toUpperCase()} ${process.pid} [${tag}] ${body.replace(/\r?\n/g, '\n    ')}`;
}

/** 按 mtime 清理本模块自己生成的日志（严格白名单命名，绝不误删别的文件） */
const OUR_LOG_NAME = /^[a-z][a-z0-9-]*(?:-error)?-\d{8}\.log$/;

function cleanupOldLogs() {
  if (!state.keepDays) return;
  const cutoff = Date.now() - state.keepDays * 86400000;
  let names;
  try { names = fs.readdirSync(state.dir); } catch { return; }   // 目录还不存在 = 首次运行
  for (const name of names) {
    if (!OUR_LOG_NAME.test(name)) continue;
    const file = path.join(state.dir, name);
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
    } catch { /* 被别的进程占着就下次再说，不影响主流程 */ }
  }
}

// ── 既有 console.* 的自动落盘 ────────────────────────────
const LEADING_TAG = /^\[([^\]\s]{1,24})\]/;

/** 从既有输出里借 tag：`[auth] 会话失效…` → `auth`（借不到就用本进程的文件前缀，启动器就是 launcher） */
function inferTag(args) {
  const first = args.find((a) => typeof a === 'string');
  const m = first ? LEADING_TAG.exec(first.trimStart()) : null;
  return m ? m[1] : state.name;
}

/** 借用成功时把消息里重复的 `[tag]` 前缀去掉，避免落盘成 `[auth] [auth] …` */
function stripTag(text, tag) {
  const t = text.trimStart();
  const m = LEADING_TAG.exec(t);
  return m && m[1] === tag ? t.slice(m[0].length).trimStart() : text;
}

function installConsoleTee() {
  for (const [method, level] of [['log', 'info'], ['warn', 'warn'], ['error', 'error'], ['debug', 'debug']]) {
    console[method] = (...args) => {
      originals[method](...args);   // 控制台行为一字未改
      const tag = inferTag(args);
      appendLine(level, fileLine(level, tag, stripTag(formatArgs(args), tag)));
    };
  }
}

function installProcessHandlers() {
  // 崩溃前也要留下原因 —— 这是「服务自己没了」类问题唯一的线索。
  // 注意：既有的「未捕获异常 = 进程退出」语义必须原样保留，所以记完照旧退出。
  const fatal = (what, err) => {
    appendLine('error', fileLine('error', 'process', `${what}，进程即将退出：${err?.stack ?? err}`));
    process.exit(1);
  };
  process.on('uncaughtException', (e) => fatal('未捕获异常', e));
  process.on('unhandledRejection', (r) => fatal('未处理的 Promise rejection', r));
  // exit 处理器里只能做同步操作 —— appendFileSync 正好满足
  process.on('exit', (code) => {
    appendLine('info', fileLine('info', 'process', `进程退出 code=${code}`));
  });
}

// ── 对外接口 ────────────────────────────────────────────
function ensureInstalled() {
  if (state.installed) return;
  state.installed = true;
  installConsoleTee();
  installProcessHandlers();
}

// 只要 import 本模块就立刻接管 console —— 这样「调用方还没执行到安装那行」时
// 别的模块 import 期的输出（如 db.mjs 的建表/迁移提示）也不会丢。静默：不落任何行。
ensureInstalled();

/**
 * 安装日志（可覆盖配置）。幂等：重复调用只更新配置，不会重复接管 console。
 * @param {{name?:string, dir?:string, level?:string}} [options]
 *   name  文件名前缀（默认 `app`；启动器用 `launcher`，避免与后端写进同一个文件）
 *   dir   日志目录（默认 <仓库根>/logs）
 *   level 最低级别（默认取 TEMU_LOG_LEVEL，再默认 debug）
 */
export function installLogger({ name, dir, level } = {}) {
  if (name) state.name = String(name);
  if (dir) state.dir = path.resolve(String(dir));
  if (level && LEVELS[String(level).toLowerCase()]) state.level = LEVELS[String(level).toLowerCase()];
  ensureInstalled();
  cleanupOldLogs();
  // 横幅特意走 appendLine 而不走 createLogger：它必须在「文件前缀已生效」之后才写，
  // 否则启动器那份会被写进 app-*.log。
  appendLine('info', fileLine('info', state.name, `日志就绪：目录=${state.dir} 级别=${logConfig().level} 文件前缀=${state.name} pid=${process.pid}`));
  return createLogger(state.name);
}

/**
 * 取一个带 tag 的 logger。新代码用它（控制台也带 `HH:mm:ss,mmm LEVEL [tag]` 表头，
 * 便于肉眼把控制台内容与文件里的行对上）。
 */
export function createLogger(tag = 'app') {
  ensureInstalled();
  const write = (level, args) => {
    if (LEVELS[level] < state.level) return;
    const text = formatArgs(args);
    if (state.console) originals[CONSOLE_METHOD[level]](`${consoleStamp()} ${level.toUpperCase()} [${tag}] ${text}`);
    appendLine(level, fileLine(level, tag, text));
  };
  return {
    tag,
    debug: (...a) => write('debug', a),
    info: (...a) => write('info', a),
    warn: (...a) => write('warn', a),
    error: (...a) => write('error', a),
    /** console.log 的同义写法，方便逐步把既有调用点换成 logger */
    log: (...a) => write('info', a),
  };
}

/** 当前生效配置 / 当日文件路径（启动横幅与「日志在哪」提示用） */
export function logConfig() {
  return {
    dir: state.dir,
    name: state.name,
    level: Object.keys(LEVELS).find((k) => LEVELS[k] === state.level),
    console: state.console,
    http: state.http,
    maxBytes: state.maxBytes,
    keepDays: state.keepDays,
  };
}

/** 当日全量日志文件绝对路径（即使还没写过也返回预期路径） */
export function currentLogFile() {
  return path.join(state.dir, `${state.name}-${dayKey()}.log`);
}

export const LOG_LEVELS = Object.keys(LEVELS);
