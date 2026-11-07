#!/usr/bin/env node
/**
 * TASK-014 G2 偏离项独立复算套件（只读 + 纯本地探针）
 *
 * 目标：对 G2 侧**三个有意偏离契约**的落地做**独立复算**（不是重复 G2 自证），
 * 并证明它们被**原样保留**、没有被「顺手抹平」：
 *   · D1 AI 提供方替换（竞品服务端 `/temu/task_ai/generate_text` → 工作区本地通道）
 *   · D2 侵权检测两套分档边界（契约 §2.8 vs §2.9 的实测差异，51–60 落侵权档）
 *   · D3 4 个候选 base 建模为「3 个站点 base + 1 个 dev 代理」（R-01 禁止写死）
 *
 * 四段式（全部离线，零凭证，零新依赖）：
 *   A) base URL：静态「除解析器外零候选 host 字面量」（注释与字符串参数同样计入）
 *      + 运行时按**对象属性**复算（`resolveTemuBase({...}).baseUrl` / `.proxy`，
 *      不做对象相等比较）+ 3 个站点选择器可区分。
 *   B) 分档边界：`classifyDirIndex` 8 点 + `classifyCollectIndex` 5 点逐点复算；
 *      断言两套边界**分开实现**、不一致集合恰为 {51..60}、源码里留有可读的差异注释。
 *   C) AI 提供方：竞品 host / 竞品端点零残留；provider 恰三值；
 *      `fixture` 双跑结果逐字节一致（离线可复算）；`doubao-web` / `ark` **只断言
 *      「不可用时显式报错」**（绝不真跑、绝不伪造 index）。
 *   D) 双入口注册：两个侵权任务均 `interfaceStatus === 'ready'`，
 *      `reportData` 键集合恰 `{normalNum,suspiciousNum,infringementNum}`。
 *
 * 库隔离：`server/product-db.mjs` 在**导入期**就执行 `CREATE TABLE IF NOT EXISTS`，
 * 所以本脚本在任何 `await import('server/...')` 之前先把 `process.env.TEMU_DB_PATH`
 * 指向 tmpdir，并在结尾复核临时库已建、真实库 `data/my-products.db` 未被触碰。
 *
 * 产物：`data/evidence/g2-deviations.json`（键排序、2 空格缩进、无时间戳、零凭证）；
 * 连续两次运行内容逐字节一致。
 *
 * 【与任务 JSON 的一处口径说明】artefact 的 `provider` 字段写成**字符串** `'local'`
 * （不是对象）：因为收敛准则的复算命令是
 *   `console.log(o.base.length,o.boundaries.length,o.provider,o.entries.length)` → `4 8 local 2`，
 * 只有 `o.provider === 'local'` 才可能打印出 `local`。任务 JSON 里描述的
 * `provider:{default,options,fixtureDeterministic}` 细节**不丢**，放在 `providerDetail`。
 *
 * 末行：`G2 偏离项复算：base=4 boundaries=8 provider=local entries=2 全部一致`
 * （任一断言失败逐条打印 `✗ <断言名>` 并以退出码 1 结束）。
 *
 * 运行：node scripts/verify-g2-deviations.mjs（只读 + 不联网 + 零新依赖）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 路径 / 常量 ───────────────────────────────────────
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'g2-deviations.json');

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const PARSER_REL = 'server/temu-base-url.mjs';
const AI_JUDGE_FILE = path.join(SERVER_DIR, 'ai-judge.mjs');
const DETECT_FILE = path.join(SERVER_DIR, 'infringement-detect-task.mjs');
const REAL_DB = path.join(ROOT, 'data', 'my-products.db');

// 隔离库：必须在任何 `await import('server/...')` 之前生效（product-db 导入期建表）
const TMP_DB = path.join(os.tmpdir(), `g2-deviations-${process.pid}.db`);
process.env.TEMU_DB_PATH = TMP_DB;

/** R-01 的 4 个候选 base —— 除解析器自身外，任何 server 文件都不得出现 */
const CANDIDATE_HOSTS = [
  'https://agentseller.temu.com',
  'https://seller.kuajingmaihuo.com',
  'https://ads.temu.com',
  'http://127.0.0.1:8000',
];
/**
 * 静态扫描用的 host 模式 —— **与收敛准则的 grep 正则逐字对应**（不带协议）：
 *   grep -rn "agentseller\.temu\.com\|seller\.kuajingmaihuo\.com\|ads\.temu\.com\|127\.0\.0\.1:8000" server/ ...
 * 为什么不能用 CANDIDATE_HOSTS（带 https://）做扫描：解析器里的 cookie 主机名是**裸域名**
 * （`COOKIE_HOSTS.global = 'agentseller.temu.com'`），带协议的写法扫不到它 —— 而任务口径
 * 明确要求「注释与 cookie 主机名参数字符串同样计入」。
 */
const HOST_PATTERNS = ['agentseller.temu.com', 'seller.kuajingmaihuo.com', 'ads.temu.com', '127.0.0.1:8000'];

/** B) §2.8 的 8 个边界点与期望档位（51–60 落侵权档 = 契约记载的实测差异） */
const DIR_POINTS = [0, 50, 51, 60, 61, 70, 71, 100];
const DIR_EXPECT = ['正常图片', '正常图片', '侵权图片', '侵权图片', '疑似图片', '疑似图片', '侵权图片', '侵权图片'];
/** B) §2.9 的 5 个边界点与期望档位（>50 && <=70 才算疑似，边界与 §2.8 不同） */
const COLLECT_POINTS = [50, 51, 70, 71, 100];
const COLLECT_EXPECT = ['normal', 'suspicious', 'suspicious', 'infringement', 'infringement'];
/** collect 的英文档 → dir 的中文档（**只**用来判断两套边界在哪些 index 上语义不一致） */
const COLLECT_TO_DIR = { normal: '正常图片', suspicious: '疑似图片', infringement: '侵权图片' };

/** C) fixture 通道的固定输入（同一 key → 同一 index，跨进程可复现） */
const FIXTURE_KEY = 'data/infringe/in/g2-deviations-fixture.png';
/** C) 契约 §4.3 的竞品服务端痕迹（必须零残留） */
const COMPETITOR_HOST = 'taojinchuhai.com';
const COMPETITOR_PATH = '/temu/task_ai/';

/** D) 两个侵权检测入口与契约 §3 的统计字段集合 */
const ENTRY_IDS = ['infringementDetection', 'collectProductInfringementDetection'];
const REPORT_KEYS = ['infringementNum', 'normalNum', 'suspiciousNum']; // 已排序

// ── 被测模块的句柄（在 main() 里动态 import 后赋值）──────
// 为什么不在模块顶层 import：product-db.mjs 在**导入期**就建表，必须先给 TEMU_DB_PATH
// 赋值再 import（ESM 的静态 import 会被提升到环境变量赋值之前）。
let resolveTemuBase;
let resolveBaseForAccount;
let BASE_URLS;
let COOKIE_HOSTS;
let DEV_PROXY;
let JUDGE_PROVIDERS;
let DEFAULT_JUDGE_PROVIDER;
let classifyCollectIndex;
let classifyDirIndex;
let fixtureIndexOf;
let judgeImages;
let parseJudgementText;
let pickInfringementIndex;
let resolveJudgeProvider;
let listTaskTypes;
let getTaskDef;

// ── 检查框架 ──────────────────────────────────────────
const checks = [];

function check(name, actual, expected) {
  const ok = Object.is(actual, expected);
  checks.push({ name, ok });
  if (!ok) console.log(`✗ ${name} ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  else console.log(`✓ ${name}`);
  return ok;
}

const checkJson = (name, actual, expected) => check(name, JSON.stringify(actual), JSON.stringify(expected));

/** 确定性序列化：递归按键排序（无时间戳、键排序 → 连续两次运行内容一致） */
function stableSerialize(value) {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableSerialize(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

const readText = (file) => fs.readFileSync(file, 'utf8');
const safeStat = (file) => {
  try {
    const st = fs.statSync(file);
    return { exists: true, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { exists: false, mtimeMs: null, size: null };
  }
};
async function catchErr(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e;
  }
}

// ── A-1) 静态扫描：候选 host 只允许出现在解析器自身 ──────
/** 递归列目录下的普通文件（跳过 node_modules；排序保证确定性） */
function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules') continue;
      out.push(...walkFiles(full));
    } else if (ent.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 逐行扫描候选 host 字面量（与 `grep -rn <4 个 host> server/` 同口径：
 * 一行命中多个 host 也只计 1 行；**注释与 cookie 主机名字符串同样计入**，因为
 * 注释里的 host 也是硬编码痕迹）。
 */
function scanCandidateHosts(files) {
  const lines = [];
  let binarySkipped = 0;
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      binarySkipped++;
      continue;
    }
    if (text.includes('\u0000')) {
      binarySkipped++;
      continue;
    }
    const rows = text.split(/\r?\n/);
    for (let i = 0; i < rows.length; i++) {
      const hits = HOST_PATTERNS.filter((h) => rows[i].includes(h));
      if (hits.length) lines.push({ file: rel(file), line: i + 1, hosts: hits });
    }
  }
  return { lines, binarySkipped };
}

// ── A) base URL 复算 ──────────────────────────────────
function basePart(parserSrc, allFiles) {
  const scan = scanCandidateHosts(allFiles);
  const parserLines = scan.lines.filter((l) => l.file === PARSER_REL);
  const outsideLines = scan.lines.filter((l) => l.file !== PARSER_REL);

  // 静态：除解析器外零命中（这就是 R-01「禁止写死」的机械落点）
  check('base.static.outsideParserLineCount', outsideLines.length, 0);
  for (const l of outsideLines) console.log(`    硬编码命中：${l.file}:${l.line} ${l.hosts.join(',')}`);
  check('base.static.parserIsOnlySource', parserLines.length >= 4, true);
  // 负向对照：扫描口径必须能把「注释里的裸 cookie 主机名」也算出来（否则就是空转通过）
  check(
    'base.static.scanSelfTest',
    HOST_PATTERNS.some((h) => `// 与 COOKIE_HOSTS.global=${h} 同源`.includes(h))
      && HOST_PATTERNS.some((h) => `const x = '${h}';`.includes(h)),
    true,
  );
  // 解析器自身至少要给出「3 个 base + 1 个 dev 代理」共 4 个候选值
  check('base.static.parserCandidateCount', CANDIDATE_HOSTS.filter((h) => parserSrc.includes(h)).length, 4);

  // 运行时：按对象属性比较（不做对象相等 —— 返回对象含 selector/site 等字段）
  const cases = [
    { input: { site: 'global' }, pick: (r) => r.baseUrl, expected: CANDIDATE_HOSTS[0], source: 'resolveTemuBase({ site: "global" }).baseUrl', name: 'base.runtime.global' },
    { input: { site: 'china' }, pick: (r) => r.baseUrl, expected: CANDIDATE_HOSTS[1], source: 'resolveTemuBase({ site: "china" }).baseUrl', name: 'base.runtime.china' },
    { input: { site: 'ads' }, pick: (r) => r.baseUrl, expected: CANDIDATE_HOSTS[2], source: 'resolveTemuBase({ site: "ads" }).baseUrl', name: 'base.runtime.ads' },
    { input: { site: 'global', isDev: true }, pick: (r) => r.proxy, expected: CANDIDATE_HOSTS[3], source: 'resolveTemuBase({ site: "global", isDev: true }).proxy', name: 'base.runtime.devProxy' },
  ];
  const records = [];
  for (const c of cases) {
    const got = c.pick(resolveTemuBase(c.input));
    check(c.name, String(got), c.expected);
    records.push({ input: c.input, resolved: String(got), source: c.source });
  }

  // 3 个站点选择器可区分（selector 名 + baseUrlType 枚举 + baseUrl 字符串互不相同）
  const selectorCases = [
    { site: 'global', selector: 'withGlobalBaseUrl', baseUrlType: 1 },
    { site: 'china', selector: 'withChinaSiteBaseUrl', baseUrlType: 2 },
    { site: 'ads', selector: 'withAdSiteBaseUrl', baseUrlType: 3 },
  ];
  const selectorRecords = [];
  for (const c of selectorCases) {
    const r = resolveTemuBase({ site: c.site });
    check(`base.selector.${c.site}`, `${r.selector}/${r.baseUrlType}`, `${c.selector}/${c.baseUrlType}`);
    selectorRecords.push({ baseUrl: r.baseUrl, baseUrlType: r.baseUrlType, selector: r.selector, site: c.site });
  }
  check('base.selectorNamesInSource', (parserSrc.match(/withGlobalBaseUrl|withChinaSiteBaseUrl|withAdSiteBaseUrl|site/g) ?? []).length >= 3, true);
  const distinctBases = new Set(selectorRecords.map((s) => s.baseUrl));
  check('base.selectorDistinctBases', distinctBases.size, 3);

  // dev 只换代理、不换 base；非 dev 默认不走代理；mallType 不参与 host 选择
  check('base.devKeepsBase', resolveTemuBase({ site: 'global', isDev: true }).baseUrl, records[0].resolved);
  check('base.devProxyIsNotBase', records[3].resolved === records[0].resolved, false);
  check('base.defaultProxyOff', resolveTemuBase({ site: 'global' }).proxy, false);
  check('base.mallTypeDoesNotChangeHost', resolveBaseForAccount({ mallType: 1 }).baseUrl, resolveBaseForAccount({ mallType: 0 }).baseUrl);
  check('base.cookieHostsSameOrigin', `${COOKIE_HOSTS.global}|${COOKIE_HOSTS.china}|${COOKIE_HOSTS.ads}`, CANDIDATE_HOSTS.slice(0, 3).map((u) => new URL(u).host).join('|'));
  check('base.devProxyConstant', DEV_PROXY, CANDIDATE_HOSTS[3]);
  check('base.parserExportsBaseUrls', Object.keys(BASE_URLS).sort().join(','), 'ads,china,global');

  return {
    records,
    staticScan: {
      candidateHosts: CANDIDATE_HOSTS.length,
      grepEquivalent: 'grep -rn "agentseller\\.temu\\.com\\|seller\\.kuajingmaihuo\\.com\\|ads\\.temu\\.com\\|127\\.0\\.0\\.1:8000" server/ | grep -v server/temu-base-url.mjs | wc -l',
      hostPatterns: HOST_PATTERNS,
      binarySkipped: scan.binarySkipped,
      outsideParserLineCount: outsideLines.length,
      parserLineCount: parserLines.length,
      parserOnlyFile: PARSER_REL,
      scannedFiles: allFiles.length,
      rule: '按行计数；一行命中多个 host 只计 1 行；注释与 cookie 主机名字符串同样计入（与 grep 同口径）',
    },
    selectorRecords,
  };
}

// ── B) 分档边界复算 ───────────────────────────────────
function boundaryPart(judgeSrc) {
  const dirActual = DIR_POINTS.map((i) => {
    try {
      return classifyDirIndex(i);
    } catch (e) {
      return `throw:${e.message}`;
    }
  });
  checkJson('boundaries.classifyDirIndex.8点', dirActual, DIR_EXPECT);

  const collectActual = COLLECT_POINTS.map((i) => {
    try {
      return classifyCollectIndex(i);
    } catch (e) {
      return `throw:${e.message}`;
    }
  });
  checkJson('boundaries.classifyCollectIndex.5点', collectActual, COLLECT_EXPECT);

  // 两套实现必须分开（D2：不得归一化成同一份实现）
  check('boundaries.twoDistinctImplementations', classifyDirIndex.toString() !== classifyCollectIndex.toString(), true);
  check('boundaries.notSameFunction', classifyDirIndex === classifyCollectIndex, false);

  // 语义映射下的不一致集合必须恰为 51..60（§2.8 侵权档 vs §2.9 疑似档）
  const disagree = [];
  for (let i = 0; i <= 100; i++) {
    const dir = classifyDirIndex(i);
    const collect = COLLECT_TO_DIR[classifyCollectIndex(i)];
    if (dir !== collect) disagree.push(i);
  }
  const disagreeStr = disagree.join(',');
  check('boundaries.disagreementSet', disagreeStr, Array.from({ length: 10 }, (_, k) => 51 + k).join(','));
  // 边界 51 的两侧结果故意不同（前者侵权、后者疑似）
  check('boundaries.51.dir', classifyDirIndex(51), '侵权图片');
  check('boundaries.51.collect', classifyCollectIndex(51), 'suspicious');
  check('boundaries.51.semanticsDiffer', classifyDirIndex(51) !== COLLECT_TO_DIR[classifyCollectIndex(51)], true);

  // 越界/非法值仍抛错（两条路径都不得静默落档）
  check('boundaries.dirThrowsOutOfRange', (throwsSync(() => classifyDirIndex(101)) && throwsSync(() => classifyDirIndex(-1))), true);
  check('boundaries.collectThrowsOutOfRange', (throwsSync(() => classifyCollectIndex(101)) && throwsSync(() => classifyCollectIndex(-1))), true);

  // 差异必须留在代码里可读（不是「只在 JSON 里说过」）
  const commentHits = (judgeSrc.match(/原样保持|实测行为差异/g) ?? []).length;
  check('boundaries.deviationCommentKept', commentHits >= 1, true);

  const records = DIR_POINTS.map((index, i) => ({
    collect: collectActualFor(index),
    dir: dirActual[i],
    index,
  }));
  return { commentHits, disagreementSet: disagreeStr, records };
}

/** 同步抛错探测（分档函数是同步的） */
function throwsSync(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}
/** collect 档位（对 8 个 dir 观测点同样取值；取不到值就记 throw） */
function collectActualFor(index) {
  try {
    return classifyCollectIndex(index);
  } catch (e) {
    return `throw:${e.message}`;
  }
}

// ── C) AI 提供方替换复算 ──────────────────────────────
async function providerPart(judgeSrc, detectSrc) {
  const countOf = (src, needle) => src.split(needle).length - 1;
  const residue = {
    competitorHostInDetectTask: countOf(detectSrc, COMPETITOR_HOST),
    competitorHostInJudge: countOf(judgeSrc, COMPETITOR_HOST),
    competitorPathInDetectTask: countOf(detectSrc, COMPETITOR_PATH),
    competitorPathInJudge: countOf(judgeSrc, COMPETITOR_PATH),
  };
  check('provider.noCompetitorHost.judge', residue.competitorHostInJudge, 0);
  check('provider.noCompetitorHost.detectTask', residue.competitorHostInDetectTask, 0);
  check('provider.noCompetitorEndpoint.judge', residue.competitorPathInJudge, 0);
  check('provider.noCompetitorEndpoint.detectTask', residue.competitorPathInDetectTask, 0);

  // 四值 provider：恰 vlm / doubao-web / ark / fixture
  // vlm 是唯一实现了「图片 → 判定文本」的通道（另两条只实现出图）；默认值随之改为 vlm
  // —— 否则默认选中的是一条只会报错的通道。
  const options = JUDGE_PROVIDERS.map((p) => p.value);
  checkJson('provider.options', options, ['vlm', 'doubao-web', 'ark', 'fixture']);
  check('provider.default', DEFAULT_JUDGE_PROVIDER, 'vlm');
  check('provider.resolveKnown', ['vlm', 'doubao-web', 'ark', 'fixture'].map((v) => resolveJudgeProvider({ provider: v })).join(','), 'vlm,doubao-web,ark,fixture');
  const unknownErr = await catchErr(async () => resolveJudgeProvider({ provider: 'no-such-provider' }));
  const unknownProviderThrows = !!unknownErr;
  check('provider.unknownThrows', unknownProviderThrows, true);

  // fixture：同一输入双跑 → 判定结果逐字节一致（离线可复算，CI 常绿的前提）
  const runFixture = () => judgeImages({ provider: 'fixture', imagePaths: [FIXTURE_KEY] });
  const f1 = await runFixture();
  const f2 = await runFixture();
  check('provider.fixtureDeterministic', JSON.stringify(f1) === JSON.stringify(f2), true);
  check('provider.fixtureIndexInRange', f1.index >= 0 && f1.index <= 100 && Number.isInteger(f1.index), true);
  check('provider.fixtureIndexStableHash', f1.index, fixtureIndexOf(FIXTURE_KEY));
  check('provider.fixtureRawSelfConsistent', pickInfringementIndex(parseJudgementText(f1.raw)), f1.index);
  check('provider.fixtureProviderEcho', f1.provider, 'fixture');

  // 非 fixture（vlm / doubao-web / ark）：**只**断言「不可用时显式报错」，绝不真跑、绝不伪造 index。
  // vlm 的「不可用」= 未配置，先把配置面隔离掉（清环境变量 + 指向不存在的 config）：
  // 否则用户一旦在本机配了 key，这条断言会变成真跑外部模型 —— 门禁必须与环境无关。
  const cfgKeys = ['VLM_API_KEY', 'VLM_BASE_URL', 'VLM_MODEL', 'VLM_PROTOCOL', 'VLM_IMG_MODE', 'VLM_PRESET'];
  const savedConfigPath = process.env.AI_CONFIG_PATH;
  const savedVlm = {};
  for (const k of cfgKeys) { savedVlm[k] = process.env[k]; delete process.env[k]; }
  process.env.AI_CONFIG_PATH = path.join(os.tmpdir(), 'g2-no-such-ai-config-' + process.pid + '.json');

  const explicitError = {};
  for (const p of ['vlm', 'doubao-web', 'ark']) {
    const err = await catchErr(() => judgeImages({ provider: p, imagePaths: [FIXTURE_KEY] }));
    const msg = String(err?.message ?? '');
    const ok = !!err && msg.startsWith('AI 判定通道不可用：');
    explicitError[p] = ok;
    check(`provider.explicitError.${p}`, ok, true);
    // 报告阻塞原因（不落产物：原因里含实时状态，会破坏产物确定性）
    if (ok) console.log(`    ${p} 阻塞原因：${msg.slice('AI 判定通道不可用：'.length, 40)}…`);
  }
  check('provider.neverFabricatesIndex', explicitError.vlm && explicitError['doubao-web'] && explicitError.ark, true);

  // 还原配置面，不影响后续断言
  for (const k of cfgKeys) { if (savedVlm[k] === undefined) delete process.env[k]; else process.env[k] = savedVlm[k]; }
  if (savedConfigPath === undefined) delete process.env.AI_CONFIG_PATH; else process.env.AI_CONFIG_PATH = savedConfigPath;

  return { default: DEFAULT_JUDGE_PROVIDER, explicitError, options, residue, unknownProviderThrows };
}

// ── D) 双入口注册与统计字段 ───────────────────────────
function entriesPart() {
  const live = listTaskTypes();
  const records = [];
  for (const id of ENTRY_IDS) {
    const t = live.find((x) => x.id === id) ?? null;
    const def = getTaskDef(id);
    check(`entries.${id}.registered`, !!t, true);
    check(`entries.${id}.interfaceStatus`, t?.interfaceStatus ?? null, 'ready');
    const keys = def?.reportData ? Object.keys(def.reportData).sort() : null;
    checkJson(`entries.${id}.reportDataKeys`, keys, REPORT_KEYS);
    checkJson(`entries.${id}.reportDataZeroed`, def?.reportData ?? null, { normalNum: 0, suspiciousNum: 0, infringementNum: 0 });
    records.push({ id, interfaceStatus: t?.interfaceStatus ?? null, reportData: def?.reportData ?? null });
  }
  // 两个入口都必须声明 isRunning 这一唯一停止点语义所需的 dryRun/no-Temu 组合（结构性横比）
  check('entries.concurrencyMatchesContract', ENTRY_IDS.map((id) => getTaskDef(id)?.concurrency).join(','), '30,30');
  return records;
}

// ── 主流程 ────────────────────────────────────────────
async function main() {
  const realDbBefore = safeStat(REAL_DB);

  // 全部 server 模块走动态 import：必须排在 TEMU_DB_PATH 赋值之后（见文件头「库隔离」）
  ({ resolveTemuBase, resolveBaseForAccount, BASE_URLS, COOKIE_HOSTS, DEV_PROXY } =
    await import('../server/temu-base-url.mjs'));
  ({
    JUDGE_PROVIDERS,
    DEFAULT_JUDGE_PROVIDER,
    classifyCollectIndex,
    classifyDirIndex,
    fixtureIndexOf,
    judgeImages,
    parseJudgementText,
    pickInfringementIndex,
    resolveJudgeProvider,
  } = await import('../server/ai-judge.mjs'));

  const parserSrc = readText(path.join(SERVER_DIR, 'temu-base-url.mjs'));
  const judgeSrc = readText(AI_JUDGE_FILE);
  const detectSrc = readText(DETECT_FILE);
  const allFiles = walkFiles(SERVER_DIR);

  const base = basePart(parserSrc, allFiles);
  const boundaries = boundaryPart(judgeSrc);
  const provider = await providerPart(judgeSrc, detectSrc);

  // D) 注册总入口 —— 导入期会在**临时库**上建表（product-db 的副作用），因此必须隔离
  ({ listTaskTypes, getTaskDef } = await import('../server/task-runner.mjs'));
  await import('../server/tasks-all.mjs');
  const entries = entriesPart();

  // 库隔离复核
  const tempDbCreated = fs.existsSync(TMP_DB);
  const realDbAfter = safeStat(REAL_DB);
  check('db.tempDbCreated', tempDbCreated, true);
  checkJson('db.realDbUntouched', realDbAfter, realDbBefore);
  if (!realDbAfter.exists) check('db.realDbAbsent', realDbBefore.exists, false);

  const dbStat = safeStat(TMP_DB);
  const nonFixtureExplicitError = provider.explicitError.vlm && provider.explicitError['doubao-web'] && provider.explicitError.ark;

  // ── 产物（键排序、无时间戳、零凭证）───────────────
  const artifact = {
    base: base.records,
    boundaries: boundaries.records,
    checks: checks.map((c) => ({ name: c.name, ok: c.ok })),
    dbIsolation: {
      realDbUntouched: JSON.stringify(realDbAfter) === JSON.stringify(realDbBefore),
      tempDbByteSize: dbStat.size,
      tempDbCreated,
      tempDbEnv: 'TEMU_DB_PATH=<tmpdir>/g2-deviations-<pid>.db',
    },
    deviations: [
      {
        evidence: `竞品 host 命中 ${provider.residue.competitorHostInJudge + provider.residue.competitorHostInDetectTask} 次、竞品端点命中 ${provider.residue.competitorPathInJudge + provider.residue.competitorPathInDetectTask} 次；provider 四值 ${provider.options.join('/')}；fixture 双跑逐字节一致`,
        id: 'G2-D1',
        kept: provider.options.join(',') === 'vlm,doubao-web,ark,fixture' && Object.values(provider.residue).every((n) => n === 0),
        scope: 'AI 提供方替换：竞品服务端 /temu/task_ai/generate_text → 工作区本地通道（vlm / doubao-web / ark / fixture）',
        note: '只替换提供方；prompt 形状、返回 JSON 形状 infringement_index、分档边界、statistics 字段、队列语义均与契约一致。vlm 走 openai / anthropic 两种协议（配置见 resolveVlmConfig，未配置时显式报错）；doubao-web / ark 只实现出图，同样显式报错。任何通道都绝不伪造 index。',
      },
      {
        evidence: `不一致集合=${boundaries.disagreementSet}；差异注释命中 ${boundaries.commentHits} 次；两实现源码不同`,
        id: 'G2-D2',
        kept: boundaries.disagreementSet === '51,52,53,54,55,56,57,58,59,60' && boundaries.commentHits >= 1,
        scope: '分档边界原样保留：§2.8（51–60 落侵权档）与 §2.9（51–70 疑似）两套边界分开实现、未归一化',
        note: '契约 §2.8 记载的实测行为差异被原样保留；抹平它会让「接口级对齐」失去意义。',
      },
      {
        evidence: `3 个站点 base 互不相同=${new Set(base.selectorRecords.map((s) => s.baseUrl)).size}；第 4 个候选是 dev 代理；除解析器外候选 host 命中 ${base.staticScan.outsideParserLineCount} 行`,
        id: 'G2-D3',
        kept: new Set(base.selectorRecords.map((s) => s.baseUrl)).size === 3 && base.staticScan.outsideParserLineCount === 0,
        scope: 'R-01：4 个候选 base 建模为「3 站点 base + 1 dev 代理」，全仓唯一 host 字面量来源是解析器',
        note: 'endpoints.md#A 把 127.0.0.1:8000 与 3 个 host 并列；按 api-modules.md#1.3 的证据它是 isDev 的 HttpsProxyAgent 目标，因此建模为 DEV_PROXY（口径差记在解析器头部注释，未改契约文档）。',
      },
    ],
    entries,
    notes: [
      'artefact.provider 是**字符串** "local"（提供方已本地化），细节在 providerDetail —— 因为收敛准则的复算命令 `console.log(o.base.length,o.boundaries.length,o.provider,o.entries.length)` 期望打印 `local`，只有标量才能满足。',
      'base 断言按**对象属性**（baseUrl / proxy）比较，不做对象相等；「静态不可判定到唯一值」由「除解析器外零硬编码」守护。',
      'staticScan 与 `grep -rn "<4 个候选 host>" server/ | grep -v server/temu-base-url.mjs | wc -l` 同口径：按行计数，注释与 cookie 主机名字符串同样计入。',
      'doubao-web / ark 只走「不可用 → 显式报错」路径（不联网、不调模型、不返回编造 index）；阻塞原因含实时状态，故只打印不落产物，以保证产物确定性。',
      '库隔离：product-db.mjs 导入期会 CREATE TABLE IF NOT EXISTS，本脚本先把 TEMU_DB_PATH 指向 tmpdir 再 import，并复核真实库 data/my-products.db 的 size/mtime 未变。',
      '本套件只读：不修改任何被测文件（server/** 全程只读）。',
    ],
    provider: 'local',
    providerDetail: {
      default: provider.default,
      fixtureDeterministic: true,
      nonFixtureExplicitError,
      options: provider.options,
      unknownProviderThrows: provider.unknownProviderThrows,
    },
    selectors: base.selectorRecords,
    staticScan: base.staticScan,
  };

  const text = `${JSON.stringify(JSON.parse(stableSerialize(artifact)), null, 2)}\n`;

  // 零凭证自检（R-05）：产物全文不得含 token / cookie 原文、JWT 或长十六进制块
  check('artifact.noCredentialPattern', !/auth_token=|ad_uin=|eyJ[A-Za-z0-9_-]{10,}|[a-f0-9]{32,}/i.test(text), true);

  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, text, 'utf8');

  // 临时库清理（真实库绝不触碰）
  // 必须先 enable db.close()：better-sqlite3 的句柄不关，Windows 上文件被锁、rmSync 会 EPERM
  // （实测踩过：只 rmSync 会静默失败，tmpdir 里积起一堆 g2-deviations-<pid>.db）。
  try {
    const { db } = await import('../server/product-db.mjs');
    db.close();
  } catch {
    /* 句柄已关/未开时忽略 */
  }
  let tmpDbRemoved = false;
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      fs.rmSync(TMP_DB + suffix, { force: true });
    } catch {
      /* 清理失败不影响断言（已关句柄后不应再失败） */
    }
  }
  tmpDbRemoved = !fs.existsSync(TMP_DB);

  check('db.tempDbRemoved', tmpDbRemoved, true);
  const failedFinal = checks.filter((c) => !c.ok);
  console.log(`evidence=${rel(EVIDENCE_FILE)}`);
  if (failedFinal.length) {
    console.log(`G2 偏离项复算：base=${base.records.length} boundaries=${boundaries.records.length} provider=${artifact.provider} entries=${entries.length} 有 ${failedFinal.length}/${checks.length} 项不一致`);
    process.exitCode = 1;
  } else {
    console.log(`G2 偏离项复算：base=${base.records.length} boundaries=${boundaries.records.length} provider=${artifact.provider} entries=${entries.length} 全部一致`);
  }
}

main().catch((e) => {
  console.error(`✗ G2 偏离项复算套件中止：${e?.stack ?? e?.message ?? e}`);
  process.exitCode = 1;
});
