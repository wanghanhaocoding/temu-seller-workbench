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
// 2026-11-19：原 9 篇（功能手册 / 使用手册 / 手动验证 / 自动抠图操作+方案 / 采集详情 /
// 开发笔记 / 竞品拆解 / 第三方工具）已合并成单一核心文档，按「篇」组织。
// 因此这里只读两个文件：核心手册 + README。原先按文件分别断言的竞品表、
// 工具调研、使用手册，现在改为在核心手册内按「篇」定位后断言（强度不减）。
const CORE = 'docs/FEATURES-OUR-TOOL.md';
const docs = [CORE, 'README.md'];
const docText = Object.fromEntries(docs.map((d) => [d, fs.readFileSync(d, 'utf8')]));
const doc1 = docText[CORE];
const apiSrc = fs.readFileSync('server/api-server.mjs', 'utf8');
const catalogSrc = fs.readFileSync('server/task-catalog.mjs', 'utf8');

/** 取某一「篇」的正文（从 `## 第N篇 …` 到下一个 `## 第` 或文件尾）——合并后按篇定位用 */
function partOf(text, n) {
  const start = text.indexOf(`## 第${['一', '二', '三', '四', '五', '六', '七', '八'][n - 1]}篇`);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const next = rest.indexOf('\n## 第');
  return next < 0 ? rest : rest.slice(0, next);
}
// 合并前各自独立成篇的文档，现在对应核心手册里的这些篇
const docCompetitor = partOf(doc1, 7);   // 原 FEATURES-COMPETITOR.md
const docThirdParty = partOf(doc1, 8);   // 原 THIRD-PARTY-TOOLS.md
const docManual = partOf(doc1, 2);       // 原 USER-MANUAL.md

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad++;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? '  ' + extra : ''}`);
};

const norm = (r) => r.replace(/:[a-zA-Z]+/g, ':x').replace(/\/+/g, '/').trim();

// ── 1) 代码里的路由 ──────────────────────────────────────
const codeSet = new Set([...apiSrc.matchAll(/'(GET|POST) (\/api\/[^']+)'/g)].map((m) => norm(`${m[1]} ${m[2]}`)));
// 有些路由是内联处理的（不在 routes 表里），例如 /api/handshake
for (const m of apiSrc.matchAll(/url\.pathname === '(\/api\/[^']+)'([^\n]*)/g)) {
  // 同一行里的 req.method 守卫决定方法：上传类接口是 POST-only，一律记 GET 会误报「文档缺 GET」
  const guard = (m[2] || '').match(/req\.method === '(GET|POST)'/);
  codeSet.add(norm(`${guard ? guard[1] : 'GET'} ${m[1]}`));
}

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

// 使用手册（原 docs/USER-MANUAL.md，现为第二篇）也要盖全任务类型。
// 为什么单独守：这本是「我要做 X 该点哪里」的手册，任务清单漂了就等于手册在说谎——
// 而它不像 API 那样有代码可自动对照，因此必须专门盯。
const manualText = docManual;
ok('使用篇存在（第二篇）', !!manualText.trim(), manualText.trim() ? '' : '篇缺失');
const manualMissing = manualText ? liveTasks.map((t) => t.label).filter((l) => !manualText.includes(l)) : [];
ok('使用篇覆盖全部任务类型', !!manualText && manualMissing.length === 0,
  manualMissing.length ? '手册缺: ' + manualMissing.join(', ') : '');
// 手册里写的确认令牌必须与任务定义一致（写错了会让人真执行时卡在“令牌不对”）
const tokenMismatch = liveTasks
  .filter((t) => t.confirmToken && manualText.includes(`\`${t.label}\``))
  .filter((t) => !manualText.includes(t.confirmToken));
ok('使用篇里的确认令牌与代码一致', tokenMismatch.length === 0,
  tokenMismatch.length ? '手册缺令牌: ' + tokenMismatch.map((t) => `${t.label}=${t.confirmToken}`).join(', ') : '');

// 竞品对照表的「我方状态」列防漂移：15 个 tab 行里未接入必须恰好 2 个并写明原因，
// 且不允许再出现裸的「待接入/待抓包」（那些词已过时，会让人误以为还没动）。
//
// 2026-10-30 变更：商品发布由「❌ 未接入」→「⚠️ 克隆路径已实测可建草稿」→ **「✅ 已接入」**
// （克隆路径已在真实平台验证，并已注册为真任务 server/publish-clone-task.mjs）。
// 因此未接入数 3 → 2（ads 推广 / 套图 AI 出图），已接入数 11 → 12，部分实现标记归 0。
const doneCount = (docCompetitor.match(/✅ \*\*已接入\*\*/g) ?? []).length;
const missCount = (docCompetitor.match(/❌ \*\*未接入\*\*/g) ?? []).length;
const partialCount = (docCompetitor.match(/⚠️ \*\*克隆路径已实测可建草稿\*\*/g) ?? []).length;
ok('竞品表：已接入行数 = 12（11 个 tab + 订单合规）', doneCount === 12, `实际 ${doneCount}`);
ok('竞品表：未接入恰好 2 个且都带原因', missCount === 2 && !/\| 待接入 \||\| 待抓包 \|/.test(docCompetitor), `未接入 ${missCount}`);
ok('竞品表：商品发布已升为「已接入」（不再残留部分实现标记）', partialCount === 0, `实际 ${partialCount}`);
const readyNotDoc = liveTasks.filter((t) => t.interfaceStatus === 'ready'
  && !new RegExp(`${t.label} \\| ✅ \\*\\*可用\\*\\*`).test(doc1)).map((t) => t.label);
ok('已接入（ready）的任务在文档里都标了 ✅ 可用', readyNotDoc.length === 0, readyNotDoc.length ? '文档仍是待接入: ' + readyNotDoc.join(', ') : '');
ok('竞品文档覆盖 15 个 tab', (docCompetitor.match(/^\| \d+ \| /gm) ?? []).length === 15, `实际 ${(docCompetitor.match(/^\| \d+ \| /gm) ?? []).length}`);
// 合并前的「两篇文档互相引用」断言，等价替换为：八篇齐全（合并没丢篇）+ 仍指向 research/ 的既有研究
ok('核心手册八篇齐全（合并后无丢篇）',
  [1, 2, 3, 4, 5, 6, 7, 8].every((n) => partOf(doc1, n).trim().length > 200),
  [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => partOf(doc1, n).trim().length <= 200).map((n) => `第${n}篇过短`).join(', '));
ok('仍引用 research/ 下的既有研究文档',
  doc1.includes('research/temu-seller-api.md') && doc1.includes('research/login-mechanism.md'));
ok('工具调研（第八篇）：结论+组合建议+局限声明齐备',
  docThirdParty.includes('一句话结论') && docThirdParty.includes('推荐组合') && docThirdParty.includes('局限声明'));
ok('工具调研已并入核心手册、README 索引指向核心手册', docText['README.md'].includes('FEATURES-OUR-TOOL.md'));
ok('工具调研已标注未实测（不得冒充已验证）', /均\*\*未安装实测\*\*|未安装实测/.test(docThirdParty));

// ── 4) 文档提到的路径是否存在（按各自文档目录解析） ─────────
//
// 豁免名单：文档里合法提到、但**不该要求此刻存在**的路径。两类——
//   ① SQLite  sidecar（`-wal` / `-shm`）：只在数据库开着时存在，干净关闭后被 checkpoint
//      掉就消失。文档在「备份三件套」表里记它们的典型字节数/帧数，内容是对的。
//   ② 被**否决**的名字：正文解释「为什么不叫这个」时提到的方案名（如 verify-collect-detail.mjs
//      最终命名成 check- 前缀，理由写在原文里）。
// 加白名单而不是放宽规则：规则本身要一直能抓住「文档指向已移动/已删除的文件」。
const PATH_EXEMPT = new Set([
  'data/temu.db-wal',
  'data/temu.db-shm',
  'scripts/verify-collect-detail.mjs',
]);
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
    if (PATH_EXEMPT.has(p)) continue;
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

// ── 4.5) 抠图页「原图 vs 产物」对比 ─────────────────────
// 为什么值得钉：对比是**纯前端**能力（复用列表里已加载的两张 blob，不新增路由），
// 所以 verify-cutout-task 那套服务端断言覆盖不到它，而 vite build 只在打包时跑。
// 曾经在这里写属性三元时漏了一个单引号，build 报 "Unterminated string constant"
// 才发现的 —— 那种错静态看一眼很容易漏，所以把契约钉在这里。
const cutoutView = fs.readFileSync('src/views/pod/cutout.vue', 'utf8');
ok('抠图页有「对比」入口（操作列，且无产物时禁用）',
  /openCompare\(record\.name\)/.test(cutoutView) && /:disabled="!record\.result"/.test(cutoutView));
ok('对比弹窗并排两张且各带标签',
  /compare-grid/.test(cutoutView) && /tag-src">(原图|参考图)</.test(cutoutView) && /tag-out">产物（抠后）</.test(cutoutView));
ok('对比复用已加载的 blob（不新拉接口）',
  /compareSrcUrl = computed\(\(\) => srcThumbs\[compareName\.value\]/.test(cutoutView)
  && /compareOutUrl = computed\(\(\) => thumbs\[compareName\.value\]/.test(cutoutView));
ok('对比打开前确保两张都加载完，缺东西时说明缺什么而不是弹空框',
  /await Promise\.all\(\[\s*loadSrcThumb\(name\),\s*loadThumb\(name\)/.test(cutoutView)
  && /compareMissing\.value = `没加载出来/.test(cutoutView)
  && /return;\s*\/\/ 不弹空框/.test(cutoutView));
ok('对比用 computed 取图（刷新/重抠后弹窗不挂旧图）',
  /srcThumbs\[compareName\.value\] \?\? ''/.test(cutoutView));
// 宽高比不同（原图 1:1 / 产物 3:2）时必须等高 + contain，不能拉伸
ok('对比两张等高且 object-fit: contain（不因宽高比差异变形）',
  /\.compare-stage \{[^}]*flex: 1[^}]*\}/.test(cutoutView)
  && /object-fit: contain/.test(cutoutView));
// 全屏：antd Modal 没有内置 fullscreen，靠 wrapClassName + 内联 width + CSS。
// 关键是这些 CSS **必须在非 scoped 的 style 块里** —— antd 用 Teleport 把模态框渲染到
// document.body，那些元素拿不到 [data-v-xxx]，写在 scoped 块里会静默不生效
// （表现成「还是原来那么大」，甚至因为 width:auto 而比原来更小）。build 不报错，肉眼也难发现。
// 所以这里直接读源文件结构：全屏规则必须出现在 </style> 之后的第二个 style 块里。
const styleBlocks = cutoutView.match(/<style[^>]*>/g) ?? [];
// `<style>`（无属性）才是非 scoped 块；`<style scoped>` 不会被这个精确匹配命中
const globalStyleOpen = cutoutView.indexOf('<style>');
const firstStyleClose = cutoutView.indexOf('</style>');
ok('全屏规则在非 scoped 的 style 块里（Teleport 出去的模态框吃不到 scoped 属性）',
  styleBlocks.filter((t) => t === '<style>').length === 1
  && globalStyleOpen > firstStyleClose   // 必须是第二个块（scoped 块之后）
  && cutoutView.slice(globalStyleOpen).includes('.compare-fullscreen .ant-modal {'));
ok('对比弹窗铺满视口（内联 width=100vw + content 100vh + 贴边定位）',
  /width="100vw"/.test(cutoutView)
  && /wrap-class-name="compare-fullscreen"/.test(cutoutView)
  && /height: 100vh/.test(cutoutView)
  && /\.compare-fullscreen \.ant-modal \{[^}]*top: 0/.test(cutoutView));
ok('全屏后正文仍是不滚动的 flex 列（min-height:0，防长图撑出滚动条）',
  /\.compare-fullscreen \.ant-modal-body \{[^}]*min-height: 0/.test(cutoutView)
  && /\.compare-grid \{[^}]*min-height: 0/.test(cutoutView)
  && /\.compare-cell \{[^}]*min-height: 0/.test(cutoutView));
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
  ok('竞品 task 模块数 = 文档写的 27', taskMods.size === 27 && docCompetitor.includes('27 个'), `实际 ${taskMods.size}`);
  ok('竞品 api 模块数 = 文档写的值', docCompetitor.includes(`${apiMods.size} 个 API 模块`) || new RegExp(`（${apiMods.size} 个）`).test(docCompetitor), `实际 ${apiMods.size}，文档: ${docCompetitor.match(/(\d+) 个 API 模块/)?.[1] ?? '未标注'}`);
} else {
  console.log('  ⚠️ docs/research/app-extract 不存在，跳过竞品模块数核对');
}

console.log(`\n${bad === 0 ? '🎉 文档与代码一致' : `⚠️ ${bad} 处不一致需修正`}`);
process.exit(bad === 0 ? 0 : 1);
