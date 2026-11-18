/**
 * 文档一致性校验：文档里写的 API / 任务 / 文件路径 / 关键常量 必须与代码一致
 * 只读，不改任何东西。
 *
 * 解析说明（这些细节都踩过）：
 *   · 文档 API 表里方法写在第一列，路径在后面的单元格 → 必须按“行”解析，不能只抓反引号
 *   · 同行里可能有相对路径（如 `/stats`）→ 继承本行第一个绝对路径的 base
 *   · 支持 `{a,b}` 花括号缩写与 `GET/POST` 多方法
 *   · 文档之间的相对链接要按“文档自己所在目录”解析，不是仓库根
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const docs = ['docs/FEATURES-OUR-TOOL.md', 'docs/FEATURES-COMPETITOR.md', 'docs/THIRD-PARTY-TOOLS.md', 'README.md'];
const docText = Object.fromEntries(docs.map((d) => [d, fs.readFileSync(d, 'utf8')]));
const doc1 = docText['docs/FEATURES-OUR-TOOL.md'];
const doc2 = docText['docs/FEATURES-COMPETITOR.md'];
const apiSrc = fs.readFileSync('server/api-server.mjs', 'utf8');
const catalogSrc = fs.readFileSync('server/task-catalog.mjs', 'utf8');

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`);
};

const norm = (r) => r.replace(/:[a-zA-Z]+/g, ':x').replace(/\/+/g, '/').trim();

// ── 1) 代码里的路由 ──────────────────────────────────────
const codeSet = new Set([...apiSrc.matchAll(/'(GET|POST) (\/api\/[^']+)'/g)].map((m) => norm(`${m[1]} ${m[2]}`)));
// 有些路由是内联处理的（不在 routes 表里），例如 /api/handshake
for (const m of apiSrc.matchAll(/url\.pathname === '(\/api\/[^']+)'/g)) codeSet.add(norm(`GET ${m[1]}`));

// ── 2) 文档 API 表里声明的路由（按行解析） ────────────────
function parseDocRoutes(text) {
  const set = new Set();
  for (const line of text.split('\n')) {
    if (!/^\|\s*(GET|POST)/.test(line)) continue;
    const cells = line.split('|').map((c) => c.trim());
    const methodCell = cells[1] ?? '';
    const methods = methodCell.split('/').map((m) => m.trim()).filter(Boolean);
    const paths = [];
    for (const cell of cells.slice(2)) {
      // 支持「行内方法前缀」写法：GET `/api/x`、POST `/api/y`
      for (const m of cell.matchAll(/(?:(GET|POST)\s*)?`(\/[^`]+)`/g)) {
        paths.push({ p: m[2], method: m[1] ?? null });
      }
    }
    if (!paths.length) continue;
    let currentBase = (paths.find((x) => x.p.startsWith('/api/')) ?? paths[0]).p;
    for (const raw of paths) {
      const p0 = raw.p;
      let full = p0.startsWith('/api/') ? p0 : currentBase.replace(/\/[^/]*$/, '') + p0;
      if (p0.startsWith('/api/')) currentBase = p0;
      const useMethods = raw.method ? [raw.method] : methods;
      const brace = full.match(/^(.*)\{([^}]+)\}(.*)$/);
      const expanded = brace ? brace[2].split(',').map((p) => `${brace[1]}${p.trim()}${brace[3]}`) : [full];
      for (const p of expanded) for (const mm of useMethods) set.add(norm(`${mm} ${p}`));
    }
  }
  return set;
}

const docSet = parseDocRoutes(doc1);
const missingInDoc = [...codeSet].filter((r) => !docSet.has(r));
const extraInDoc = [...docSet].filter((r) => !codeSet.has(r));
ok(`API 路由：代码 ${codeSet.size} 条，文档全部覆盖`, missingInDoc.length === 0, missingInDoc.length ? '文档缺: ' + missingInDoc.join(', ') : '');
if (extraInDoc.length) console.log(`     文档里未被代码确认的: ${extraInDoc.join(', ')}`);

// ── 3) 任务类型：注册表（真实总数）vs 文档 ───────────────
// catalog 只放未接入的占位；已接入的任务由各自模块 registerTask 注册。
// 这里导入注册表取真实总数。注意：注册会经 product-db 打开 SQLite 并执行
// CREATE TABLE IF NOT EXISTS，所以先把它指向临时库，保住本脚本「只读、不改真库」的契约。
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), `verify-docs-${process.pid}.db`);
const { listTaskTypes } = await import('../server/task-runner.mjs');
await import('../server/tasks-all.mjs');
const liveTasks = listTaskTypes();
const catLabels = [...catalogSrc.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
// 任务总数派生式（2026-11-15 更新）：
//   22 = 全部 ready、零占位（+2 新增 ready：suitImage 商品套图）
//   历史演进：21 = cutout「自动抠图」；20 = publishFromCollect「采集商品发布」（draft-only）；
//   publish 由占位转为真任务（克隆发布）；adsCreate / taotu 从任务中心下线（见 task-catalog.mjs 注释）。
ok(`任务总数 ${liveTasks.length}（占位 ${catLabels.length} + 已接入 ${liveTasks.length - catLabels.length}）`, liveTasks.length === 22, `实际 ${liveTasks.length}`);
const missingLabels = liveTasks.map((t) => t.label).filter((l) => !doc1.includes(l));
ok('任务中心文档覆盖全部任务类型', missingLabels.length === 0, missingLabels.length ? '文档缺: ' + missingLabels.join(', ') : '');
ok('文档标「下架商品」为可用', /下架商品 \| ✅ \*\*可用\*\*/.test(doc1));

// 使用手册（docs/USER-MANUAL.md）也要盖全任务类型。
// 为什么单独守：这本是「我要做 X 该点哪里」的手册，任务清单漂了就等于手册在说谎——
// 而它不像 API 那样有代码可自动对照，因此必须专门盯。
const MANUAL = 'docs/USER-MANUAL.md';
const manualText = fs.existsSync(MANUAL) ? fs.readFileSync(MANUAL, 'utf8') : '';
ok(`使用手册存在（${MANUAL}）`, !!manualText, manualText ? '' : '文件缺失');
const manualMissing = manualText ? liveTasks.map((t) => t.label).filter((l) => !manualText.includes(l)) : [];
ok('使用手册覆盖全部任务类型', !!manualText && manualMissing.length === 0,
  manualMissing.length ? '手册缺: ' + manualMissing.join(', ') : '');
// 手册里写的确认令牌必须与任务定义一致（写错了会让人真执行时卡在“令牌不对”）
const tokenMismatch = liveTasks
  .filter((t) => t.confirmToken && manualText.includes(`\`${t.label}\``))
  .filter((t) => !manualText.includes(t.confirmToken));
ok('使用手册里的确认令牌与代码一致', tokenMismatch.length === 0,
  tokenMismatch.length ? '手册缺令牌: ' + tokenMismatch.map((t) => `${t.label}=${t.confirmToken}`).join(', ') : '');

// 竞品对照表的「我方状态」列防漂移：15 个 tab 行里未接入必须恰好 2 个并写明原因，
// 且不允许再出现裸的「待接入/待抓包」（那些词已过时，会让人误以为还没动）。
//
// 2026-10-30 变更：商品发布由「❌ 未接入」→「⚠️ 克隆路径已实测可建草稿」→ **「✅ 已接入」**
// （克隆路径已在真实平台验证，并已注册为真任务 server/publish-clone-task.mjs）。
// 因此未接入数 3 → 2（ads 推广 / 套图 AI 出图），已接入数 11 → 12，部分实现标记归 0。
const doneCount = (doc2.match(/✅ \*\*已接入\*\*/g) ?? []).length;
const missCount = (doc2.match(/❌ \*\*未接入\*\*/g) ?? []).length;
const partialCount = (doc2.match(/⚠️ \*\*克隆路径已实测可建草稿\*\*/g) ?? []).length;
ok('竞品表：已接入行数 = 12（11 个 tab + 订单合规）', doneCount === 12, `实际 ${doneCount}`);
ok('竞品表：未接入恰好 2 个且都带原因', missCount === 2 && !/\| 待接入 \||\| 待抓包 \|/.test(doc2), `未接入 ${missCount}`);
ok('竞品表：商品发布已升为「已接入」（不再残留部分实现标记）', partialCount === 0, `实际 ${partialCount}`);
const readyNotDoc = liveTasks.filter((t) => t.interfaceStatus === 'ready'
  && !new RegExp(`${t.label} \\| ✅ \\*\\*可用\\*\\*`).test(doc1)).map((t) => t.label);
ok('已接入（ready）的任务在文档里都标了 ✅ 可用', readyNotDoc.length === 0, readyNotDoc.length ? '文档仍是待接入: ' + readyNotDoc.join(', ') : '');
ok('竞品文档覆盖 15 个 tab', (doc2.match(/^\| \d+ \| /gm) ?? []).length === 15, `实际 ${(doc2.match(/^\| \d+ \| /gm) ?? []).length}`);
ok('两篇文档互相引用 + 引用既有研究文档', doc1.includes('FEATURES-COMPETITOR.md') && doc2.includes('FEATURES-OUR-TOOL.md'));
const doc3 = docText['docs/THIRD-PARTY-TOOLS.md'];
ok('工具调研文档：结论+组合建议+局限声明齐备',
  doc3.includes('一句话结论') && doc3.includes('推荐组合') && doc3.includes('局限声明'));
ok('工具调研文档已列入 README 知识库索引', docText['README.md'].includes('THIRD-PARTY-TOOLS.md'));
ok('工具调研文档已标注未实测（不得冒充已验证）', /均\*\*未安装实测\*\*|未安装实测/.test(doc3));

// ── 4) 文档提到的路径是否存在（按各自文档目录解析） ─────────
const missingFiles = [];
let checked = 0;
for (const d of docs) {
  const dir = path.dirname(d);
  const text = docText[d];
  const cands = new Set();
  for (const m of text.matchAll(/`((?:server|src|scripts|docs|data)\/[A-Za-z0-9_./-]+)`/g)) cands.add(m[1]);
  for (const m of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    if (/^(https?:|#|mailto:)/.test(m[1])) continue;
    cands.add(path.normalize(path.join(dir, m[1])));
  }
  for (const p of cands) {
    checked++;
    if (!fs.existsSync(path.join(ROOT, p))) missingFiles.push(`${d} → ${p}`);
  }
}
ok(`文档提到的路径 ${checked} 个全部存在`, missingFiles.length === 0, missingFiles.join('; '));

// ── 5) 关键事实与代码一致 ────────────────────────────────
const runner = fs.readFileSync('server/task-runner.mjs', 'utf8');
const offline = fs.readFileSync('server/offline-task.mjs', 'utf8');
const productDb = fs.readFileSync('server/product-db.mjs', 'utf8');
ok('四档常量与代码一致', /SALE_STATUS = \{ STALE: -1, OFF: 0, ON_SALE: 100, OFF_TERMINATED: 200, DELETED: 300 \}/.test(productDb));
ok('下架上限 500 / 令牌 DELIST 与代码一致', /REAL_DELIST_MAX = 500/.test(offline) && /CONFIRM_TOKEN = 'DELIST'/.test(offline));
ok('引擎默认节奏 1.5s/项 + 15s/批 与代码一致',
  /delayMs[:=]\s*1500/.test(runner) && /batchPauseMs[:=]\s*15000/.test(runner));
ok('限流退避阈值 30s / 60s 与文档一致', /30000/.test(runner) && /60000/.test(runner));
ok('请求体上限 1MB 与代码一致', /MAX_BODY_BYTES = 1024 \* 1024/.test(apiSrc));
ok('token + CORS 白名单机制与代码一致', /x-api-token/.test(apiSrc) && /ALLOWED_ORIGINS/.test(apiSrc) && /HOST \?\?/.test(apiSrc));
ok('回归测试脚本存在', fs.existsSync('scripts/verify-offline-task.mjs'));
ok('同步并发默认 8 与文档一致', /concurrency = 8/.test(fs.readFileSync('server/product-sync-core.mjs', 'utf8')) && /并发 8/.test(doc1));
ok('同步与任务互斥护栏存在', /有任务在跑/.test(apiSrc) && /正在同步 Temu，请等同步结束再启动任务/.test(apiSrc));
ok('拉取阶段会上报进度（防进度条卡住）', /phase: 'fetch'/.test(fs.readFileSync('server/product-sync-core.mjs', 'utf8')));
ok('类目计数同时返回全库与在售', /countOnSale/.test(fs.readFileSync('server/product-db.mjs', 'utf8')));
ok('筛选下拉计数跟随状态筛选', /const onlyOnSale = filters\.saleStatus === 100/.test(fs.readFileSync('src/views/temu/products.vue', 'utf8')));
ok('文档说明了「叶子类目 vs 展示类目」两套体系', /两套类目体系/.test(doc1) && /展示类目/.test(doc1));

// 账号页「自动检测」（FEATURES §3.8 / 手册 §4.11 已写明）必须真的在代码里，
// 且必须仍是「页面级轮询 + 只检测不登录」——不能惄惄变成后台常驻定时或自动重登。
const accountsView = fs.readFileSync('src/views/temu/accounts.vue', 'utf8');
const autoCheckBlock = accountsView.slice(
  accountsView.indexOf('const autoCheckIntervals'),
  accountsView.indexOf('onUnmounted(stopAutoCheck)'),
);
ok('账号页自动检测：页面级轮询（开关 + 间隔 + 卸载即停 + 不排队堆积）',
  autoCheckBlock.length > 0
  && /setInterval\(runAutoCheckRound/.test(autoCheckBlock)
  && /onUnmounted\(stopAutoCheck\)/.test(accountsView)
  && /if \(autoCheck\.running\) return/.test(autoCheckBlock));
ok('账号页自动检测：只写回在线状态，不自动登录',
  /checkAccount\(id\)/.test(autoCheckBlock) && !/loginAccount/.test(autoCheckBlock));

// ── 6) 竞品模块数（剥掉全部 .deob/.full/.test 后缀） ────────
const extractDir = 'docs/research/app-extract';
if (fs.existsSync(extractDir)) {
  const strip = (f, pre) => f.replace(pre, '').replace(/\.js$/, '').replace(/\.deob/g, '').replace(/\.full/g, '').replace(/\.test/g, '');
  const files = fs.readdirSync(extractDir);
  const taskMods = new Set(files.filter((f) => f.includes('service__temu__task__')).map((f) => strip(f, 'public__electron__service__temu__task__')));
  const apiMods = new Set(files.filter((f) => f.startsWith('public__electron__api__temu__')).map((f) => strip(f, 'public__electron__api__temu__')));
  ok('竞品 task 模块数 = 文档写的 27', taskMods.size === 27 && doc2.includes('27 个'), `实际 ${taskMods.size}`);
  ok('竞品 api 模块数 = 文档写的值', doc2.includes(`${apiMods.size} 个 API 模块`) || new RegExp(`（${apiMods.size} 个）`).test(doc2), `实际 ${apiMods.size}，文档: ${doc2.match(/(\d+) 个 API 模块/)?.[1] ?? '未标注'}`);
} else {
  console.log('  ⚠️ docs/research/app-extract 不存在，跳过竞品模块数核对');
}

console.log(`\n${bad === 0 ? '🎉 文档与代码一致' : `⚠️ ${bad} 处不一致需修正`}`);
process.exit(bad === 0 ? 0 : 1);
