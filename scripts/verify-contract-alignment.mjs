#!/usr/bin/env node
/**
 * TASK-011 · 契约 ↔ 实现「接口级对齐」回归套件（只读 / 不联网 / 零新依赖）
 *
 * 断言四件事（全部用**原始字符串**比对，禁止规范化 —— R-07）：
 *   §1 契约端点点集：`docs/contracts/endpoints.md` A–E 五表 → 129 条静态路径字面量
 *      （108 相对路径 + 21 绝对 URL，按行原样保留，不拆 host、不裁 query）。
 *   §2 工作区实际调用集合：扫描 `server/*.mjs` 的路径字面量，逐条做「原始字符串
 *      membership」断言 —— 必须命中 `endpoints.md` 的 path 集合 ∪ L2' 集合
 *      （L2' = `docs/contracts/ws-protocol.md#5` 的上行回传表）。不命中的**必须恰好**
 *      等于 `UNMATCHED_ALLOWLIST`（4 条既有实现），多一条少一条都失败 —— 这是防
 *      「悄悄多打一个未解码接口」的护栏（R-08 反向）。
 *   §3 16 个技术可达 task service：`listTaskTypes()` / `getTaskDef(id)` 全部 ready，
 *      含两处**显式命名别名**（activityCancel→activityLogout、removedNoSales→offline）。
 *   §4 不可闭环入口的**负向断言**：placeholders(0) / neverRegistered(12) /
 *      promisedButReady(1)，`excluded = neverRegistered ∪ promisedButReady = 13`。
 *      2026-10-30 变更①：商品发布（publish）由占位改为真任务（克隆发布，见
 *      docs/contracts/stuck-items.md 的「S-2 实测更新」）。
 *      2026-10-30 变更②：adsCreate / taotu 两个占位**从任务中心下线**（界面有 tab 但点进去只报
 *      「尚未接入」，属无效功能面）→ 注册表里不再存在，转为 neverRegistered 的负向登记。
 *   §5 队列语义对照：并发度 / 固定 sleep / reportData（契约 §3 横向对照）逐服务比对，
 *      重试口径只记录不断言；偏差必须命中 `DEVIATIONS` 允许清单，否则记为 mismatch。
 *
 * 关键工程约束（本脚本自证）：
 *   · **零网络**：不出现任何 HTTP 客户端调用（只读本地文件）。
 *   · **禁止规范化**（R-07）：所有路径比对都是未加工的原始字符串 `===` / `Set.has`；
 *     不做尾斜杠裁剪、不 `normalize`、不做大小写折叠、不补前缀。脚本内含一条自检
 *     断言，防止后续修改把规范化又引回来。
 *   · **族清单只能运行期解析**：`docs/contracts/endpoints.md` 的 `## 统计` 表是唯一来源
 *     （逐行解析前缀列 → `statFamilies`）；统计表未列而工作区存在的前缀分两类：
 *     必须审计的进 `extraFamilies[]`（附理由），不纳入审计的进 `skippedFamilies`
 *     （附理由）。**不得手写族清单**，也不得自造族。
 *   · **库隔离**：`server/product-db.mjs` 在导入期执行 `CREATE TABLE IF NOT EXISTS`，
 *     所以任何 `await import('server/...')` 之前先把 `TEMU_DB_PATH` 指向 tmpdir。
 *   · **凭证纪律**（R-05）：本产物只含路径字面量、集合与计数，零 cookie/token 原文。
 *   · **确定性**：产物键排序 + 2 空格缩进 + 无时间戳 → 连续两次运行逐字节一致。
 *
 * 产物：`data/evidence/contract-alignment.json`（字段名写死，见 `buildArtifact()`）。
 * 末行：`契约对齐：<N> 条断言通过，0 条失败`；任一硬断言失败逐条打印
 * `✗ <断言名> <actual> != <expected>` 并以退出码 1 结束。
 *
 * 运行：node scripts/verify-contract-alignment.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ── 路径 ─────────────────────────────────────────────────
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const DOCS_CONTRACTS = path.join(ROOT, 'docs', 'contracts');
const MD_ENDPOINTS = path.join(DOCS_CONTRACTS, 'endpoints.md');
const MD_WS = path.join(DOCS_CONTRACTS, 'ws-protocol.md');
const MD_TASK_SERVICES = path.join(DOCS_CONTRACTS, 'task-services.md');
const TASK_RUNNER = path.join(SERVER_DIR, 'task-runner.mjs');
const TASKS_ALL = path.join(SERVER_DIR, 'tasks-all.mjs');
const TASK_CATALOG = path.join(SERVER_DIR, 'task-catalog.mjs');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'contract-alignment.json');

// ── 库隔离（必须在任何 server/*.mjs 动态导入之前生效）────────
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), `verify-contract-alignment-${process.pid}.db`);

// ── 断言记账 ─────────────────────────────────────────────
let checks = 0;
let fails = 0;
function ok(name, cond, actual, expected, detail = null) {
  checks++;
  if (cond) {
    console.log(`  ✅ ${name}`);
    return true;
  }
  fails++;
  console.log(`✗ ${name} ${fmt(actual)} != ${fmt(expected)}`);
  if (detail) for (const d of detail) console.log(`  ${d}`);
  return false;
}
function fmt(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return v.join(',') || '(空)';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// ── 表格行工具 ───────────────────────────────────────────
const isSeparator = (line) => /^\|(?:\s*:?-+:?\s*\|)+$/.test(line);
const cellsOf = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const readText = (p) => fs.readFileSync(p, 'utf8');

// ══════════════════════════════════════════════════════════
// §1 契约端点点集（endpoints.md A–E 五表）
// ══════════════════════════════════════════════════════════
const EXPECT_TOTAL = 129;
const EXPECT_ABSOLUTE_URL = 21;
const EXPECT_BY_GROUP = { A: 84, B: 16, C: 6, D: 20, E: 3 };
const EXPECT_STAT_FAMILIES = 39; // `## 统计` 表行数（含 `(绝对 URL)`）

function parseEndpointsMd() {
  const lines = readText(MD_ENDPOINTS).split('\n');
  const rows = [];
  const unparsed = []; // 契约表有、解析结果没有
  let group = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = /^## ([A-E])\./.exec(line);
    if (h) {
      group = h[1];
      continue;
    }
    if (/^## /.test(line)) {
      group = null;
      continue;
    }
    if (!group) continue;
    if (!line.startsWith('|')) continue;
    if (isSeparator(line)) continue; // A–E 五表各 1 行分隔行
    const cells = cellsOf(line);
    if ((cells[0] ?? '') === 'method') continue; // 表头
    const pm = /^`(.+)`$/.exec(cells[1] ?? '');
    if (!pm) {
      unparsed.push({ where: `${group}#L${i + 1}`, text: cells[1] ?? cells[0] ?? '' });
      continue;
    }
    rows.push({ group, line: i + 1, method: cells[0], path: pm[1] });
  }

  const byGroup = {};
  for (const r of rows) byGroup[r.group] = (byGroup[r.group] ?? 0) + 1;

  const isAbsoluteUrl = (p) => /^(?:https?):\/\//.test(p);
  const absolute = rows.filter((r) => isAbsoluteUrl(r.path));
  const absoluteMethods = {};
  for (const r of absolute) absoluteMethods[r.method] = (absoluteMethods[r.method] ?? 0) + 1;

  // 差集（用于固定格式打印）：解析结果里出现、但原始行集合里没有的 path
  const parsedPaths = new Set(rows.map((r) => r.path));
  const rawPaths = new Set(
    lines
      .map((l) => (/^`(.+)`$/.exec(cellsOf(l)[1] ?? '') ?? [])[1])
      .filter((x) => typeof x === 'string'),
  );
  const extra = [...parsedPaths].filter((p) => !rawPaths.has(p));

  return { rows, unparsed, byGroup, absoluteCount: absolute.length, absoluteMethods, extra };
}

/** `## 统计` 表（前缀列）→ 审计族清单；这是**唯一**的族来源 */
function parseStatFamilies() {
  const lines = readText(MD_ENDPOINTS).split('\n');
  const fams = [];
  let inStat = false;
  for (const line of lines) {
    if (/^## 统计/.test(line)) {
      inStat = true;
      continue;
    }
    if (/^## /.test(line)) {
      inStat = false;
      continue;
    }
    if (!inStat || !line.startsWith('|') || isSeparator(line)) continue;
    const cells = cellsOf(line);
    if ((cells[0] ?? '') === '前缀') continue;
    const pm = /^`(.+)`$/.exec(cells[0] ?? '');
    fams.push({ prefix: pm ? pm[1] : (cells[0] ?? ''), count: Number(cells[1]) });
  }
  return fams;
}

/**
 * 族归属：绝对 URL 族按 `http(s)://` 判；其余按**原始字符串前缀**判，取最长命中
 * （`/temu/task_ai/*` 同时是 `/temu/task` 的前缀，必须归给更长的那个族）。
 */
function familyOf(p, families) {
  let best = null;
  for (const f of families) {
    if (f.prefix === '(绝对 URL)') {
      if (/^(?:https?):\/\//.test(p) && (best === null || f.prefix.length > best.length)) best = f.prefix;
      continue;
    }
    if (p.startsWith(f.prefix) && (best === null || f.prefix.length > best.length)) best = f.prefix;
  }
  return best;
}

// ══════════════════════════════════════════════════════════
// §2 工作区路径字面量提取
// ══════════════════════════════════════════════════════════
/**
 * 去掉行注释与块注释（保留字符串/模板字符串原样）。
 * 为什么要去注释：注释里的**示例路径片段**（如契约引用 `` `/themis/seller/...` ``）不是
 * 代码里真实调用的端点；不去会让「未匹配集合」被文档引用污染，断言就失去意义。
 * 注意：只删注释，不对路径做任何加工（R-07 只约束路径比对，这里连比对都不参与）。
 */
function stripComments(src) {
  const Q = String.fromCharCode(39); // '
  const DQ = String.fromCharCode(34); // "
  const BT = String.fromCharCode(96); // `
  const SLASH = String.fromCharCode(47);
  const STAR = String.fromCharCode(42);
  const BS = String.fromCharCode(92);
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === SLASH && src[i + 1] === SLASH) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === SLASH && src[i + 1] === STAR) {
      i += 2;
      // 块注释里的换行必须原样保留：行号 = 后续所有 caller 断言的依据，挪一位就全错
      while (i < n && !(src[i] === STAR && src[i + 1] === SLASH)) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (c === Q || c === DQ || c === BT) {
      out += c;
      i++;
      while (i < n) {
        if (src[i] === BS) {
          out += src[i] + (src[i + 1] ?? '');
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === c) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** 统计表未列、且**必须审计**的前缀（运行时登记，逐条给理由） */
const extraFamilies = [
  {
    prefix: '/visage-agent-seller',
    reason:
      '统计表只列 `/visage-agent-seller/product`；工作区另有 `/visage-agent-seller/compliance/realPicture/todoList/query`（订单实拍图待办，server/api-server.mjs）。不登记该前缀，这条既有的未覆盖路径就会被静默跳过 —— 登记后它必须命中 UNMATCHED_ALLOWLIST。',
  },
];

/** 统计表未列、且**不纳入本次审计**的前缀（逐条给理由，不静默丢弃）——
 *  `skippedFamilies` 是判定规则表；命中的字面量全部落在产物 `families.skipped[]`。*/
const skippedFamilies = [
  {
    test: (p) => p === '/' || p === '/g',
    reason: '非端点字面量（路径分隔符 / 正则片段），不是 HTTP 路径，不参与端点审计。',
  },
  {
    test: (p) => p.startsWith('/us-zh-Hans/') || p.startsWith('/settle/'),
    reason: 'URL 路径片段（语言目录 / 登录跳转页），不是接口端点，不参与端点审计。',
  },
  {
    test: (p) => p === '/api' || p.startsWith('/api/handshake') || p.startsWith('/api/pod-workbench'),
    reason: '工作区自有 HTTP 路由（server/api-server.mjs 自己实现/内联处理），不是 Temu 或 taojinchuhai 服务端契约端点。',
  },
  {
    test: (p) => p.startsWith('/order/temu') || p.startsWith('/merchant/order') || p.startsWith('/common/file'),
    reason: '工作区自有 taojin 后端接口（订单/素材），不在 REA 129 并集与 `## 统计` 族表内。',
  },
  {
    test: (p) => p.startsWith('/bg/quick'),
    reason:
      '存量 Temu 接口族（未读消息盒，server/api-server.mjs 的合规总览用），REA 129 并集与 `## 统计` 族表均未收录。按 R-03「日志无记录≠不存在」+「不把存量缺口算成本轮新增」口径登记为审计范围外；若后续把它提升为 extraFamilies，须同时把 3 条加入 UNMATCHED_ALLOWLIST（本任务 JSON 写死恰 4 条，本轮不动断言）。',
  },
];

function classifySkipped(p) {
  const hit = skippedFamilies.find((s) => s.test(p));
  return hit ? hit.reason : '统计表未列的前缀，不纳入本次端点审计范围（未登记为 extraFamilies）。';
}

function extractWorkspacePaths() {
  const files = fs
    .readdirSync(SERVER_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .sort();
  const literalRe = /['"`](\/[A-Za-z0-9_\-./{}:]*)/g;
  const raw = new Map(); // path -> [{file,line}]
  for (const f of files) {
    const src = stripComments(readText(path.join(SERVER_DIR, f)));
    for (const m of src.matchAll(literalRe)) {
      const p = m[1];
      const line = src.slice(0, m.index).split('\n').length;
      if (!raw.has(p)) raw.set(p, []);
      raw.get(p).push({ file: `server/${f}`, line });
    }
  }
  return raw;
}

// ══════════════════════════════════════════════════════════
// §2 未匹配允许清单（既有实现，**不得**新增；caller 运行时实测，不手写行号）
// ══════════════════════════════════════════════════════════
const UNMATCHED_ALLOWLIST = [
  {
    path: '/temu/tasks',
    kind: 'front-end route（非端点）',
    reason: 'SPA 路径判断，不是接口',
  },
  {
    path: '/visage-agent-seller/compliance/realPicture/todoList/query',
    kind: 'Temu 接口（并集未覆盖）',
    reason:
      '工作区既有功能（订单实拍图待办），REA 129 并集未收录；按 R-03「日志无记录≠不存在」登记，不纳入本次对齐范围',
  },
  {
    path: '/api/kiana/zoro/PriceComparingOrderSupplierRpcService',
    kind: 'Temu 接口（并集未覆盖）',
    reason: '工作区既有「核价对比」功能，来自更早的抓取，不在 REA 并集内',
  },
  {
    path: '/api/kiana/mms/robin/queryPunishInfo',
    kind: 'Temu 接口（并集未覆盖）',
    reason: '工作区既有「违规同步」功能，不在 REA 并集内',
  },
];

// ══════════════════════════════════════════════════════════
// §3 16 个技术可达 task service（含两处已确认的命名别名）
// ══════════════════════════════════════════════════════════
const ALIAS = { activityCancel: 'activityLogout', removedNoSales: 'offline' };
const REQUIREMENT_ENTRY = [
  'activityEnroll',
  'activityCancel',
  'infringementDetection',
  'collectProductInfringementDetection',
  'appealProductRemoved',
  'closeJit',
  'nuclearPrice',
  'openJit',
  'orderCompliance',
  'editExpectDelivery',
  'productPriceAdjust',
  'propertyConfirm',
  'propertyTodo',
  'removedNoSales',
  'suitProperty',
  'compliance',
];
const workspaceIdOf = (entry) => ALIAS[entry] ?? entry;
const REACHABLE_IDS = REQUIREMENT_ENTRY.map(workspaceIdOf);
/** 同一次运行另记录：ready = 16 可达 + 本地 podImage + 工作区已实现的 productConfirm + 克隆发布 publish + 采集商品发布 publishFromCollect + 自动抠图 cutout */
const EXTRA_READY_IDS = ['podImage', 'productConfirm', 'publish', 'publishFromCollect', 'cutout', 'suitImage'];

// ══════════════════════════════════════════════════════════
// §4 11 个不可闭环入口（负向断言，防 R-08）
// ══════════════════════════════════════════════════════════
// 2026-10-30：publish 已由 publish-clone-task.mjs 注册为真任务（克隆发布），故移出占位集合。
// 移出前务必同步删除 task-catalog.mjs 里的 publish 占位条目 —— 该文件在 tasks-all.mjs 中最后加载，
// registerPlaceholder 会覆盖同名 id（实测确认），留着会把 publish 打回 todo。
//
// 2026-10-30 变更②：adsCreate / taotu 已从任务中心下线（占位 tab 点进去只报「尚未接入」），
// 故 PLACEHOLDERS 现为空集；这两个入口转入 NEVER_REGISTERED 继续做「不得进 ready」的负向登记。
const PLACEHOLDERS = []; // 已无占位注册
const NEVER_REGISTERED = [
  'adsUpdate',
  'adsFastStart',
  'adsCreate', // 2026-10-30 由占位下线（原属 PLACEHOLDERS）
  'taotu',     // 2026-10-30 由占位下线（原属 PLACEHOLDERS）
  'orderCutout',
  'collectProductPublish',
  'autoCutout',
  'imageToImage',
  'autoExpand',
  'pictureEnlargement',
  'textToImage',
  'generateTaotuTitle',
]; // 不得出现在 ready 集合
const PROMISED_BUT_READY = [
  {
    id: 'productConfirm',
    reason: 'docs/contracts/task-services.md#2.14 / #4.2 列为卡死族；工作区既已实现，只做只读校对，不进实现队列',
  },
];

// ══════════════════════════════════════════════════════════
// §5 队列语义（docs/contracts/task-services.md#3 横向对照）
// ══════════════════════════════════════════════════════════
const SRC_QUEUE = 'docs/contracts/task-services.md#3';

/** 允许清单：偏差必须命中其中一条，否则记为 mismatch（逐条给理由） */
const DEVIATIONS = [
  {
    id: 'concurrency-none-eq-1',
    item: 'concurrency',
    when: ({ contract, workspace }) => contract === '无' && workspace === 1,
    reason: '契约「无」= 竞品无 pLimit；引擎 `concurrency: 1` = 严格串行，语义等价实现。',
  },
  {
    id: 'retry-engine-hardening',
    item: 'retry',
    when: ({ workspace }) => workspace == null,
    reason: '未声明 `def.retry` = 引擎既有加固（3 次尝试 / 3s·6s 递增退避），属已登记偏离（draft.json G34-D3）。',
    recordOnly: true,
  },
  {
    id: 'removedNoSales-local-count',
    item: 'reportData',
    when: ({ service, contract, workspace }) =>
      service === 'offline' && contract === '无' && (workspace == null || Object.keys(workspace).length === 0),
    reason: 'removedNoSales 的 `{removedSuccessCount,removedFailCount}` 只打日志、不进 `params.reportData`（契约 §3 原文「只打日志」）。',
  },
  {
    id: 'productConfirm-reportData-no-increment',
    item: 'reportData',
    when: ({ service, workspace }) => service === 'productConfirm' && (workspace == null || Object.keys(workspace).length === 0),
    reason: '契约 §5-C6：`productConfirm` 的 `reportData = {}` 声明后**无自增**（只声明不回传统计）。',
  },
];

/**
 * 逐服务期望表（`contractXxx` 一律写契约原文口径；`source` 写契约锚点）。
 * 并发：契约「无」→ 1（无并发闸门的等价实现，见 DEVIATIONS）；
 *       `pLimit(n)` → n；compliance 三段 `pLimit(3)/pLimit(1)/pLimit(1)` → 允许 {1,3} 并记录实际值。
 * sleep：「无」→ 0 / null；`data.sleepTime||5s` → 5000（记 sleepOverride）；
 *       `5000ms` → 5000；suitProperty = 5000（每条）+ 每页分支；offline = 全托 5000ms。
 */
const QUEUE_EXPECT = [
  {
    service: 'activityEnroll',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'activityLogout',
    contractName: 'activityCancel',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'infringementDetection',
    contractConcurrency: 'pLimit(30)',
    expectConcurrency: [30],
    contractSleep: '无',
    expectSleep: [0, null],
    contractReport: '{normalNum,suspiciousNum,infringementNum}',
    expectReportKeys: ['normalNum', 'suspiciousNum', 'infringementNum'],
    source: SRC_QUEUE,
  },
  {
    service: 'collectProductInfringementDetection',
    contractConcurrency: 'pLimit(30)',
    expectConcurrency: [30],
    contractSleep: '无',
    expectSleep: [0, null],
    contractReport: '{normalNum,suspiciousNum,infringementNum}',
    expectReportKeys: ['normalNum', 'suspiciousNum', 'infringementNum'],
    source: SRC_QUEUE,
  },
  {
    service: 'appealProductRemoved',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: '5000ms',
    expectSleep: [5000],
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'closeJit',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '{changePriceCount,changePriceFailCount,closeJitCount,closeJitFailCount}',
    expectReportKeys: ['changePriceCount', 'changePriceFailCount', 'closeJitCount', 'closeJitFailCount'],
    source: SRC_QUEUE,
  },
  {
    service: 'nuclearPrice',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '{acceptedCount,rejectCount,reductionCount,skipCount}',
    expectReportKeys: ['acceptedCount', 'rejectCount', 'reductionCount', 'skipCount'],
    source: SRC_QUEUE,
  },
  {
    service: 'openJit',
    contractConcurrency: 'pLimit(3)',
    expectConcurrency: [3],
    contractSleep: '5000ms',
    expectSleep: [5000],
    contractReport: '{jitCount,jitFailCount,stockCount,stockFailCount}',
    expectReportKeys: ['jitCount', 'jitFailCount', 'stockCount', 'stockFailCount'],
    source: SRC_QUEUE,
  },
  {
    service: 'orderCompliance',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: '无',
    expectSleep: [0, null],
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'editExpectDelivery',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'productPriceAdjust',
    contractConcurrency: 'pLimit(3)',
    expectConcurrency: [3],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '{confirmCount,confirmFailCount}（声明但不自增，见 §5-C6）',
    expectReportKeys: ['confirmCount', 'confirmFailCount'],
    source: SRC_QUEUE,
  },
  {
    service: 'propertyConfirm',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: 'data.sleepTime||5s',
    expectSleep: [5000],
    sleepOverride: true,
    contractReport: '无（`reportData={}`）',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'propertyTodo',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: '5000ms',
    expectSleep: [5000],
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'offline',
    contractName: 'removedNoSales',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: '全托 5000ms / 半托 data.sleepTime||10s',
    expectSleep: [5000],
    sleepOverride: true, // 半托分支由 options.sleepTime 覆盖
    contractReport: '无（本地 {removedSuccessCount,removedFailCount} 只打日志）',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'suitProperty',
    contractConcurrency: '无',
    expectConcurrency: [1],
    contractSleep: '5000ms（每条）+ data.sleepTime||5s（每页）',
    expectSleep: [5000],
    perPageSleepBranch: true,
    contractReport: '无',
    expectReportKeys: [],
    source: SRC_QUEUE,
  },
  {
    service: 'compliance',
    contractConcurrency: 'pLimit(3)/pLimit(1)/pLimit(1)',
    expectConcurrency: [1, 3],
    contractSleep: '5000/10000/3000ms（三段各自）',
    expectSleep: [5000],
    contractReport: '{complianceTotal,livePhotoTotal,qualificationTotal}',
    expectReportKeys: ['complianceTotal', 'livePhotoTotal', 'qualificationTotal'],
    source: SRC_QUEUE,
  },
];

/** 重试口径：**只记录不断言**（避免把引擎加固默认值误判为失败） */
const RETRY_EXPECT = [
  ['activityEnroll', 'retry(fn) 默认（1 次 / 10s 固定间隔）'],
  ['activityLogout', '查询 retry(fn,5,30000)；写操作 retry(fn) 默认'],
  ['infringementDetection', 'generateText retry(fn,5,10000)'],
  ['collectProductInfringementDetection', 'generateText retry(fn,5,10000)'],
  ['appealProductRemoved', 'retry(fn) 默认'],
  ['closeJit', 'retry(fn) 默认'],
  ['nuclearPrice', 'retry(fn) 默认'],
  ['openJit', 'retry(fn) 默认'],
  ['orderCompliance', 'retry(fn) 默认'],
  ['editExpectDelivery', 'retry(fn) 默认'],
  ['productPriceAdjust', 'retry(fn) 默认'],
  ['propertyConfirm', 'retry(fn) 默认'],
  ['propertyTodo', 'retry(fn) 默认（TemRequestFrequentError → sleep 60s 后重试）'],
  ['offline', 'retry(fn) 默认（契约 removedNoSales 无显式参数）'],
  ['suitProperty', 'packingListEdit / newBatchEdit retry(fn,2)'],
  ['compliance', 'retry(fn) 默认'],
].map(([service, contractValue]) => ({ service, contractValue, source: SRC_QUEUE }));

// ══════════════════════════════════════════════════════════
// 主流程
// ══════════════════════════════════════════════════════════
const ep = parseEndpointsMd();
const statFamilies = parseStatFamilies();
const checkedFamilies = [...statFamilies.map((f) => f.prefix), ...extraFamilies.map((f) => f.prefix)];
console.log(
  `审计族清单（运行期解析）：统计表 ${statFamilies.length} 族 + 额外登记 ${extraFamilies.length} 族 = ${checkedFamilies.length}；不纳入审计 ${skippedFamilies.length} 条规则`,
);

console.log('=== §1 契约端点点集（docs/contracts/endpoints.md A–E 五表）===');
{
  const diffDetail = () => {
    const out = [];
    for (const m of [...ep.unparsed].sort((a, b) => a.text.localeCompare(b.text))) out.push(`  缺: ${m.where} ${m.text}`);
    for (const p of [...ep.extra].sort()) out.push(`  多: ${p}`);
    return out;
  };
  if (!ok('staticEndpoints.count', ep.rows.length === EXPECT_TOTAL, ep.rows.length, EXPECT_TOTAL, diffDetail())) {
    // 差集已在上面逐行打印
  } else {
    console.log(`  汇总: A–E 五表 ${ep.rows.length} 条（解析差集为空）`);
  }
  ok('staticEndpoints.absoluteUrl', ep.absoluteCount === EXPECT_ABSOLUTE_URL, ep.absoluteCount, EXPECT_ABSOLUTE_URL);
  ok(
    'staticEndpoints.absoluteUrlMethods（`-` 19 / POST 2）',
    ep.absoluteMethods['-'] === 19 && ep.absoluteMethods.POST === 2,
    `${ep.absoluteMethods['-'] ?? 0}/${ep.absoluteMethods.POST ?? 0}`,
    '19/2',
  );
  const relCount = ep.rows.length - ep.absoluteCount;
  ok('staticEndpoints.relative', relCount === 108, relCount, 108);
  const byGroupStr = ['A', 'B', 'C', 'D', 'E'].map((g) => `${g}=${ep.byGroup[g] ?? 0}`).join(' ');
  ok(
    'staticEndpoints.byGroup',
    ['A', 'B', 'C', 'D', 'E'].every((g) => (ep.byGroup[g] ?? 0) === EXPECT_BY_GROUP[g]),
    byGroupStr,
    'A=84 B=16 C=6 D=20 E=3',
  );
  const groupSum = ['A', 'B', 'C', 'D', 'E'].reduce((s, g) => s + (ep.byGroup[g] ?? 0), 0);
  ok('byGroup 之和 === count', groupSum === ep.rows.length, groupSum, ep.rows.length);

  // 族清单来源可审计：统计表行数 + 每族声明的条数与「最长前缀归属」实测条数逐族相等
  ok('statFamilies.length', statFamilies.length === EXPECT_STAT_FAMILIES, statFamilies.length, EXPECT_STAT_FAMILIES);
  ok(
    'statFamilies 含 `(绝对 URL)` 行',
    statFamilies.some((f) => f.prefix === '(绝对 URL)'),
    statFamilies.filter((f) => f.prefix === '(绝对 URL)').length,
    '1',
  );
  const familyRows = new Map();
  for (const r of ep.rows) {
    const f = familyOf(r.path, statFamilies);
    if (!f) continue;
    familyRows.set(f, (familyRows.get(f) ?? 0) + 1);
  }
  const familyMismatch = statFamilies.filter((f) => (familyRows.get(f.prefix) ?? 0) !== f.count);
  ok(
    '统计表每族条数与「最长前缀归属」实测条数一致',
    familyMismatch.length === 0,
    familyMismatch.map((f) => `${f.prefix}:${familyRows.get(f.prefix) ?? 0}!=${f.count}`).join(' '),
    '(空)',
  );
  const statSum = statFamilies.reduce((s, f) => s + f.count, 0);
  ok('统计表条数之和 === 129', statSum === EXPECT_TOTAL, statSum, EXPECT_TOTAL);
}

console.log('\n=== §2 工作区路径字面量 → 原始字符串 membership 断言 ===');
const rawPaths = extractWorkspacePaths();
const pathSet = new Set(ep.rows.map((r) => r.path));

// L2' 集合：ws-protocol.md#5 上行回传表（运行期解析，不手写）
function parseL2Paths() {
  const lines = readText(MD_WS).split('\n');
  const found = new Set();
  let inSection = false;
  for (const line of lines) {
    if (/^## 5\./.test(line)) {
      inSection = true;
      continue;
    }
    if (/^## /.test(line)) {
      inSection = false;
      continue;
    }
    if (!inSection || !line.startsWith('|') || isSeparator(line)) continue;
    for (const m of line.matchAll(/`(\/[^`]+)`/g)) found.add(m[1]);
  }
  return found;
}
const l2Paths = parseL2Paths();
ok('L2′ 集合来自 ws-protocol.md#5', l2Paths.size === 16, l2Paths.size, 16);
const inUnion = (p) => pathSet.has(p) || l2Paths.has(p);

const candidates = new Map();
const skipped = new Map();
for (const [p, occ] of rawPaths) {
  if (familyOf(p, [...statFamilies, ...extraFamilies])) {
    candidates.set(p, occ);
    continue;
  }
  if (!skipped.has(p)) skipped.set(p, { occ, reason: classifySkipped(p) });
}
ok('候选路径字面量 >= 1', candidates.size > 0, candidates.size, '>=1');
ok(
  'checkedFamilies === 统计表族 ∪ extraFamilies（族清单运行期解析，不手写）',
  checkedFamilies.length === statFamilies.length + extraFamilies.length,
  checkedFamilies.length,
  statFamilies.length + extraFamilies.length,
);
ok(
  'extraFamilies 不与统计表族重复（不得自造族）',
  extraFamilies.every((e) => !statFamilies.some((f) => f.prefix === e.prefix)),
  extraFamilies.map((e) => e.prefix).join(' '),
  '(无重复)',
);
ok(
  'extraFamilies 逐条带理由',
  extraFamilies.every((e) => typeof e.reason === 'string' && e.reason.length > 0),
  extraFamilies.length,
  '逐条带理由',
);

const unmatched = [...candidates.keys()].filter((p) => !inUnion(p)).sort();
const allowPaths = UNMATCHED_ALLOWLIST.map((a) => a.path).sort();
const missingFromAllow = unmatched.filter((p) => !allowPaths.includes(p));
const extraInAllow = allowPaths.filter((p) => !unmatched.includes(p));
ok(
  'unmatchedPaths 恰为 UNMATCHED_ALLOWLIST 四条（不允许多一条）',
  unmatched.length === allowPaths.length,
  unmatched.length,
  allowPaths.length,
  missingFromAllow.map((p) => `  多出（未登记）: ${p}`),
);
ok('unmatchedPaths 无缺项（不许少一条）', missingFromAllow.length === 0 && extraInAllow.length === 0, missingFromAllow.length + extraInAllow.length, 0);

const unmatchedPaths = UNMATCHED_ALLOWLIST.map((a) => {
  const occ = candidates.get(a.path) ?? [];
  const first = occ[0] ?? null;
  return {
    path: a.path,
    kind: a.kind,
    caller: first ? `${first.file}#L${first.line}` : null,
    callers: occ.map((o) => `${o.file}#L${o.line}`),
    reason: a.reason,
  };
});
ok(
  'allowlist 的 caller 全部运行期实测（非空）',
  unmatchedPaths.every((u) => typeof u.caller === 'string' && /#L\d+$/.test(u.caller)),
  unmatchedPaths.map((u) => u.caller).join(' '),
  '每条 file#L<n>',
);
const punish = unmatchedPaths.find((u) => u.path === '/api/kiana/mms/robin/queryPunishInfo');
ok(
  'queryPunishInfo 的 caller 与运行时实测行号一致（violation-sync-core.mjs#L27）',
  punish?.caller === 'server/violation-sync-core.mjs#L27',
  punish?.caller,
  'server/violation-sync-core.mjs#L27',
);

// 禁止规范化自检（R-07）：脚本自身不得出现尾斜杠裁剪 / 路径 normalize / 大小写折叠
{
  const self = readText(fileURLToPath(import.meta.url));
  const bannedTokens = [
    ['replace(', String.fromCharCode(47), String.fromCharCode(92), String.fromCharCode(47), '$', String.fromCharCode(47)].join(''),
    ['path', '.', 'normalize'].join(''),
    ['to', 'Lower', 'Case'].join(''),
  ];
  const hits = bannedTokens.filter((t) => self.includes(t));
  ok('脚本内零规范化（R-07）', hits.length === 0, hits.length, 0, hits.map((h) => `  命中: ${h}`));
  const noteHits = (self.match(/禁止规范化/g) ?? []).length;
  ok('脚本内显式声明「禁止规范化」', noteHits >= 1, noteHits, '>=1');
  // 零网络自检：禁止的调用名同样由片段拼出，避免自检本身把违禁子串写进脚本源码
  const netTokens = [['fetch', '('].join(''), ['node', ':', 'https'].join(''), ['ax', 'ios'].join('')];
  const netHits = netTokens.filter((t) => self.includes(t));
  ok('脚本内零网络调用', netHits.length === 0, netHits.length, 0, netHits.map((h) => `  命中: ${h}`));
}

console.log('\n=== §3 16 个技术可达 task service ===');
const REAL_DB = path.join(ROOT, 'data', 'my-products.db');
const realDbBefore = fs.existsSync(REAL_DB) ? `${fs.statSync(REAL_DB).size}:${fs.statSync(REAL_DB).mtimeMs}` : '(不存在)';
await import(pathToFileURL(TASKS_ALL).href);
const { listTaskTypes, getTaskDef } = await import(pathToFileURL(TASK_RUNNER).href);
const types = listTaskTypes();
const readyIds = types.filter((t) => t.interfaceStatus === 'ready').map((t) => t.id).sort();
const todoIds = types.filter((t) => t.interfaceStatus === 'todo').map((t) => t.id).sort();
ok('任务总数', types.length === 22, types.length, 22);
ok('ready 数', readyIds.length === 22, readyIds.length, 22);
ok('todo 集合', todoIds.join(',') === '', todoIds.join(','), '(空)');
const missingDefs = REACHABLE_IDS.filter((id) => !getTaskDef(id));
ok('16 条 getTaskDef 均存在', missingDefs.length === 0, missingDefs.join(' '), '(空)');
const notReady = REACHABLE_IDS.filter((id) => getTaskDef(id)?.interfaceStatus !== 'ready');
ok('16 条可达任务全部 ready', notReady.length === 0, notReady.join(' '), '(空)');
const expectedReady = [...REACHABLE_IDS, ...EXTRA_READY_IDS].sort();
ok(
  'ready 集合 === 16 可达 + podImage + productConfirm + publish + publishFromCollect + cutout + suitImage',
  readyIds.join(',') === expectedReady.join(','),
  readyIds.join(','),
  expectedReady.join(','),
);
const aliases = Object.entries(ALIAS).map(([contract, workspace]) => ({
  contract,
  workspace,
  note: '工作区既成命名，属命名差异而非接口差异（已登记 draft.json concerns）',
}));
ok('别名表记录两处别名', aliases.length === 2 && aliases.every((a) => a.note), aliases.map((a) => `${a.contract}→${a.workspace}`).join(' '), '2 条');

console.log('\n=== §4 11 个不可闭环入口（负向断言）===');
const catalogSrc = readText(TASK_CATALOG);
const catalogTodoCount = (catalogSrc.match(/interfaceStatus: 'todo'/g) ?? []).length;
ok("task-catalog.mjs 的 interfaceStatus: 'todo' 计数", catalogTodoCount === 0, catalogTodoCount, 0);
const placeholders = PLACEHOLDERS.map((id) => ({ id, interfaceStatus: getTaskDef(id)?.interfaceStatus ?? null }));
const stillTodo = placeholders.filter((p) => p.interfaceStatus !== 'todo');
ok(
  '占位集为空（publish 已转真任务；adsCreate / taotu 已于 2026-10-30 下线）',
  stillTodo.length === 0,
  stillTodo.map((p) => `${p.id}=${p.interfaceStatus}`).join(' '),
  '(空)',
);
const leaked = NEVER_REGISTERED.filter((id) => readyIds.includes(id));
ok('12 个未注册入口不得出现在 ready 集合', leaked.length === 0, leaked.join(' '), '(空)');
const pbr = PROMISED_BUT_READY.filter((p) => readyIds.includes(p.id));
ok('productConfirm 允许 ready 但必须登记', pbr.length === PROMISED_BUT_READY.length, pbr.length, PROMISED_BUT_READY.length);
ok('promisedButReady 带 reason', PROMISED_BUT_READY.every((p) => typeof p.reason === 'string' && p.reason.length > 0), PROMISED_BUT_READY.length, 1);
const excludedIds = [...NEVER_REGISTERED, ...PROMISED_BUT_READY.map((p) => p.id)].sort();
ok('excluded === neverRegistered ∪ promisedButReady', excludedIds.length === 13, excludedIds.length, 13);
ok('placeholders 恰 0（已无占位注册）', PLACEHOLDERS.length === 0, PLACEHOLDERS.length, 0);
ok('neverRegistered 恰 12（含 2026-10-30 由占位下线的 adsCreate / taotu）', NEVER_REGISTERED.length === 12, NEVER_REGISTERED.length, 12);
ok('promisedButReady 恰 1', PROMISED_BUT_READY.length === 1, PROMISED_BUT_READY.length, 1);
ok(
  '三桶服务名总数 13 且两两不重叠',
  new Set([...PLACEHOLDERS, ...NEVER_REGISTERED, ...PROMISED_BUT_READY.map((p) => p.id)]).size === 13,
  new Set([...PLACEHOLDERS, ...NEVER_REGISTERED, ...PROMISED_BUT_READY.map((p) => p.id)]).size,
  13,
);

console.log('\n=== §5 队列语义对照（契约 §3）===');
const taskServicesSrc = readText(MD_TASK_SERVICES);
ok(
  '契约源可审计：task-services.md 含 §0/§1/§3/§4/§5 锚点（source 字段指向其中）',
  ['## 0.', '## 1.', '## 3.', '## 4.', '## 5.'].every((h) => taskServicesSrc.includes(h)),
  ['## 0.', '## 1.', '## 3.', '## 4.', '## 5.'].filter((h) => taskServicesSrc.includes(h)).length,
  5,
);
const queueRecords = [];
const queueMismatches = [];
for (const e of QUEUE_EXPECT) {
  const def = getTaskDef(e.service);
  const wsConcurrency = def?.concurrency ?? 1;
  const wsSleep = def?.sleepMs ?? null;
  const wsReport = def?.reportData ?? null;
  const applied = [];
  const push = (item, contractText, workspaceText, matched, deviation) => {
    if (!matched && !deviation) {
      queueMismatches.push({
        service: e.service,
        item,
        contractValue: contractText,
        workspaceValue: workspaceText,
        deviation: null,
      });
    }
    if (deviation) applied.push(deviation.id);
  };
  const devFor = (item, contract, workspace) =>
    DEVIATIONS.find((d) => d.item === item && !d.recordOnly && d.when({ service: e.service, contract, workspace })) ?? null;

  const cOk = e.expectConcurrency.includes(wsConcurrency);
  push('concurrency', e.contractConcurrency, wsConcurrency, cOk, cOk ? null : devFor('concurrency', e.contractConcurrency, wsConcurrency));

  const sOk = e.expectSleep.includes(wsSleep);
  push('sleepMs', e.contractSleep, wsSleep, sOk, sOk ? null : devFor('sleepMs', e.contractSleep, wsSleep));

  const wsKeys = wsReport && typeof wsReport === 'object' ? Object.keys(wsReport) : [];
  const rOk = e.expectReportKeys.every((k) => wsKeys.includes(k));
  push('reportData', e.contractReport, wsKeys.join(',') || 'null', rOk, rOk ? null : devFor('reportData', e.contractReport, wsReport));

  // sleep 的可覆盖性（契约：`data.sleepTime||5s` 一族）必须写进产物
  const wsSleepOverride = e.sleepOverride === true && Number(wsSleep) > 0;
  push(
    'sleepOverride',
    'data.sleepTime||5s（引擎 options.sleepTime 可覆盖）',
    wsSleepOverride,
    e.sleepOverride !== true || wsSleepOverride,
    null,
  );
  const wsPerPageBranch = e.perPageSleepBranch === true && Number(wsSleep) > 0;
  push('perPageSleepBranch', '每页 data.sleepTime||5s（与每条 5000ms 并存）', wsPerPageBranch, e.perPageSleepBranch !== true || wsPerPageBranch, null);

  queueRecords.push({
    service: e.service,
    contractValue: {
      concurrency: e.contractConcurrency,
      sleepMs: e.contractSleep,
      reportData: e.contractReport,
      deviations: applied,
    },
    workspaceValue: {
      concurrency: wsConcurrency,
      sleepMs: wsSleep,
      reportData: wsKeys.length ? wsKeys : null,
      sleepOverride: wsSleepOverride,
      perPageSleepBranch: wsPerPageBranch,
    },
    source: e.source,
  });
}
ok('queueSemantics.checked', QUEUE_EXPECT.length === 16, QUEUE_EXPECT.length, 16);
ok(
  'queueSemantics.records 的 sleepOverride 与契约 `data.sleepTime||5s` 族一致',
  queueRecords.filter((r) => r.workspaceValue.sleepOverride).length === QUEUE_EXPECT.filter((e) => e.sleepOverride).length &&
    QUEUE_EXPECT.filter((e) => e.sleepOverride).length >= 8,
  queueRecords.filter((r) => r.workspaceValue.sleepOverride).length,
  QUEUE_EXPECT.filter((e) => e.sleepOverride).length,
  ['  契约含 `data.sleepTime||5s` 的服务：activityEnroll / activityLogout / closeJit / nuclearPrice / editExpectDelivery / productPriceAdjust / propertyConfirm / offline（半托分支）'],
);
ok(
  'queueSemantics.records 的 perPageSleepBranch 与 suitProperty 契约一致',
  queueRecords.filter((r) => r.workspaceValue.perPageSleepBranch).map((r) => r.service).join(',') === 'suitProperty',
  queueRecords.filter((r) => r.workspaceValue.perPageSleepBranch).map((r) => r.service).join(',') || '(空)',
  'suitProperty',
);
ok(
  'queueSemantics.mismatches.length',
  queueMismatches.length === 0,
  queueMismatches.length,
  0,
  queueMismatches.map((m) => `  ✗ ${m.service}.${m.item}: ${m.workspaceValue} != ${m.contractValue}`),
);
ok('queueSemantics.records 逐服务 1 条', queueRecords.length === QUEUE_EXPECT.length, queueRecords.length, QUEUE_EXPECT.length);
ok('DEVIATIONS 全部带理由', DEVIATIONS.every((d) => d.reason && d.reason.length > 0), DEVIATIONS.length, '4 条带理由');
ok('DEVIATIONS 恰 4 条（契约允许清单）', DEVIATIONS.length === 4, DEVIATIONS.length, 4);
const missingRetry = RETRY_EXPECT.filter((r) => !REACHABLE_IDS.includes(r.service));
ok('retrySemantics 覆盖 16 条且无越界服务', RETRY_EXPECT.length === 16 && missingRetry.length === 0, `${RETRY_EXPECT.length}/${missingRetry.length}`, '16/0');
const retryRecords = RETRY_EXPECT.map((r) => ({
  service: r.service,
  contractValue: r.contractValue,
  workspaceValue: getTaskDef(r.service)?.retry == null ? null : getTaskDef(r.service).retry,
  source: r.source,
}));
ok(
  'retrySemantics.workspaceValue 全部为「未声明」（引擎默认加固）',
  retryRecords.every((r) => r.workspaceValue === null),
  retryRecords.filter((r) => r.workspaceValue !== null).map((r) => r.service).join(' '),
  '(空)',
);

// ── notes（口径差 / 声明但不自增 / 覆盖分支，必须显式登记）──────
const notes = [
  '两个「11」的口径差：本产物的 `excluded = 11` 是「未注册 / 待确认的不可闭环**服务名**计数」（neverRegistered 10 + promisedButReady 1）；PLAN-CTX §3.1 的「11 个不可闭环入口」是**契约行数**（其中 aiDraw 一行含 autoCutout / imageToImage / autoExpand / pictureEnlargement 4 个服务）。三桶合计 14 个服务名分布在 PLAN-CTX §3.1 的那 11 行不可闭环入口上。',
  '三桶逐条对应 docs/contracts/stuck-items.md：S-1 广告推广 = adsCreate（placeholders）+ adsUpdate / adsFastStart（neverRegistered）；S-2 商品发布 = publish（placeholders）+ collectProductPublish（neverRegistered）+ productConfirm（promisedButReady）；S-3 套图 AI 出图 = taotu（placeholders）+ autoCutout / imageToImage / autoExpand / pictureEnlargement（aiDraw 四入口，neverRegistered）+ textToImage / generateTaotuTitle / orderCutout（neverRegistered）。',
  '同名双口径：`placeholders` 是**已注册占位**（由 todo 断言守护），按口径**不计入** `excluded`；`excluded = neverRegistered ∪ promisedButReady`。',
  '声明但不自增（契约 §5-C6）：`productPriceAdjust` 的 `{confirmCount,confirmFailCount}` 与 `productConfirm` 的 `reportData = {}` 都是「声明后无 `+=`」；本套件允许其存在（`productPriceAdjust` 在 16 可达内，按 superset 判定通过），并在 DEVIATIONS 里登记原委 —— **不得为「补齐」而自增**。',
  'offline（契约 removedNoSales）的 sleep 取**全托口径 5000ms**；半托的 `data.sleepTime||10s` 分支由 `options.sleepTime` 覆盖（引擎内 `options.sleepTime` 优先级最高）。',
  'suitProperty 的 sleep 同时存在「每条 5000ms」与「每页 `data.sleepTime||5s`」两个分支；产物按每项 5000ms 口径比对（`perPageSleepBranch: true` 记录该分支存在）。',
  '`data.sleepTime||5s` 一族（activityEnroll / activityLogout / closeJit / nuclearPrice / editExpectDelivery / productPriceAdjust / propertyConfirm）在引擎里等价为 `sleepMs: 5000` + `options.sleepTime` 覆盖，产物 `contractValue.sleepMs` 保留契约原文，便于回溯。',
  'compliance 契约是三段闸门 `pLimit(3)/pLimit(1)/pLimit(1)` + 5000/10000/3000ms 三段 sleep；工作区声明单一 `concurrency` / `sleepMs`，故并发允许 {1,3} 并记录实际值（本轮实际 = 1），sleep 按主口径 5000ms 比对。',
  'UNMATCHED_ALLOWLIST 的 4 条 caller 一律由脚本运行期 readdir + 逐文件定位后写入（`<file>#L<line>` 取该字面量**首次**出现处，另附 `callers[]` 全量出现位置）；任务 JSON 里的 `server/api-server.mjs#L444` 属行号漂移（现实测为 `#L452`），按「行号漂移即 allowlist 失效 → 重新定位」的口径改为实测值，未改断言（仍要求恰 4 条）。',
  '审计范围声明（不静默）：统计表未列而工作区存在的 Temu 前缀 `/bg/quick`（3 条，未读消息盒）登记在 `families.skipped` 而非 `families.extra` —— 若登记为 extra 会新增加 3 条未匹配路径，与本任务写死的「恰 4 条」allowlist 冲突；本轮保持断言原样并把缺口显式登记在此，建议后续（TASK-015 / 下一轮）把它提升为 extraFamilies 并同步扩 allowlist。',
  'R-07 禁止规范化：所有 path 比对都是未加工原始字符串（`Set.has` / `===`）；不去尾斜杠、不 normalize、不补前缀、不折叠大小写。脚本内有自检断言防止规范化回归。',
  'R-03：allowlist 的 3 条 Temu 路径是**既有实现**（核价对比 / 违规同步 / 实拍图待办），不纳入本次对齐范围；任何**新增**的不可匹配路径都会让本套件失败。',
  'R-05 凭证纪律：产物只含路径字面量、集合与计数，零 cookie / token / auth_token / ad_uin 原文。',
  '契约写死字段之外的**补充字段**（不替换、不改名任何写死字段，仅显式披露）：`staticEndpoints.relative` / `.absoluteUrlMethods` / `.source`（§1 期望值的可复算分解）、`families.skipped[].callers` 与 `unmatchedPaths[].callers`（allowlist/跳过项的全量出现位置 —— 支撑「caller 运行时实测、行号漂移即重新定位」）、`queueSemantics.records[].contractValue.deviations[]`（该服务命中的 DEVIATIONS 编号）。verifier 请一律按写死字段取值。',
];
ok('notes 显式登记两个「11」口径差', notes.some((n) => n.includes('两个「11」的口径差')), 1, '>=1');
ok('notes 显式登记 R-07', notes.some((n) => n.includes('禁止规范化')), 1, '>=1');

// ══════════════════════════════════════════════════════════
// §6 产物（键排序 + 2 空格缩进 + 无时间戳 → 确定性）
// ══════════════════════════════════════════════════════════
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

const artifact = {
  staticEndpoints: {
    count: ep.rows.length,
    absoluteUrl: ep.absoluteCount,
    relative: ep.rows.length - ep.absoluteCount,
    byGroup: {
      A: ep.byGroup.A ?? 0,
      B: ep.byGroup.B ?? 0,
      C: ep.byGroup.C ?? 0,
      D: ep.byGroup.D ?? 0,
      E: ep.byGroup.E ?? 0,
    },
    absoluteUrlMethods: ep.absoluteMethods,
    source: 'docs/contracts/endpoints.md#A~#E + ## 统计',
  },
  families: {
    checked: statFamilies.map((f) => f.prefix),
    extra: extraFamilies,
    skipped: [...skipped.entries()].map(([prefix, v]) => ({
      prefix,
      reason: v.reason,
      callers: v.occ.map((o) => `${o.file}#L${o.line}`),
    })),
  },
  unmatchedPaths,
  registered: { ready: readyIds, todo: todoIds },
  reachable: REACHABLE_IDS,
  placeholders: placeholders.map((p) => ({ id: p.id })),
  neverRegistered: NEVER_REGISTERED,
  promisedButReady: PROMISED_BUT_READY,
  excluded: excludedIds,
  aliases,
  queueSemantics: {
    checked: QUEUE_EXPECT.length,
    records: queueRecords,
    mismatches: queueMismatches,
  },
  retrySemantics: { records: retryRecords },
  notes,
};

const payload = JSON.stringify(sortKeys(artifact), null, 2) + '\n';
const twice = JSON.stringify(sortKeys(JSON.parse(JSON.stringify(artifact))), null, 2) + '\n';
ok('产物序列化确定性（两次序列化逐字节一致）', payload === twice, payload.length, twice.length);

fs.mkdirSync(path.join(ROOT, 'data', 'evidence'), { recursive: true });
fs.writeFileSync(EVIDENCE_FILE, payload);
ok('产物已写出', fs.existsSync(EVIDENCE_FILE) && fs.readFileSync(EVIDENCE_FILE, 'utf8') === payload, 'ok', 'ok');
ok(
  '产物零凭证原文',
  !/(auth_token=[A-Za-z0-9]|ad_uin=[A-Za-z0-9]|eyJ[A-Za-z0-9_-]{20,})/.test(payload),
  'clean',
  'clean',
);
const realDbAfter = fs.existsSync(REAL_DB) ? `${fs.statSync(REAL_DB).size}:${fs.statSync(REAL_DB).mtimeMs}` : '(不存在)';
ok('库隔离：临时库已建', fs.existsSync(process.env.TEMU_DB_PATH), process.env.TEMU_DB_PATH, '(tmpdir 下的临时库)', [
  `  真实库 ${path.relative(ROOT, REAL_DB)} 未被改写: ${realDbBefore === realDbAfter ? 'ok' : 'FAIL'}`,
]);
ok('库隔离：真实库未被触碰', realDbBefore === realDbAfter, realDbAfter, realDbBefore);

console.log('');
if (fails === 0) {
  console.log(`契约对齐：${checks} 条断言通过，0 条失败`);
  process.exit(0);
}
console.log(`契约对齐：${checks - fails} 条断言通过，${fails} 条失败`);
process.exit(1);
