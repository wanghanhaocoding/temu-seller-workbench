/**
 * 「采集商品 → 发布到草稿」业务测试（Maestro step `5-business-test`，goal **G4**）的共享底座。
 *
 * 为什么放在 `scripts/autotest/collect-publish/` 而不是 `scripts/verify-*.mjs`：
 *   `scripts/verify-all.mjs`（= `npm test`）用 `readdirSync('scripts')` **自发现** `verify-*.mjs`
 *   （非递归），新增一个 verify- 脚本会把分母推高。本步硬约束：**不得新增 `scripts/verify-*.mjs`**、
 *   **不得修改 `scripts/verify-all.mjs`**（sha256 必须保持 48cd8151…7982）→ 本套件放在 scripts 的
 *   子目录里（子目录不在 readdirSync 的匹配面上），由单入口 `node scripts/autotest/collect-publish/run-all.mjs` 驱动。
 *
 * 本文件职责（只做底座，不做断言）：
 *   · 库隔离        `isolateDb()` → TEMU_DB_PATH 指向系统临时目录（**必须在 import 任何 server/*.mjs 之前调用**）
 *   · 真库只读副本  `copyRealCollectDb()` → better-sqlite3 的 backup API（能带上 WAL 里的最新行）→ 临时副本
 *   · 真库指纹      `realCollectFingerprint()` → 真库**当前全部行**逐行 sha256（写前/写后比对，举证本层未写真库；
 *                   行数不写死，见下方「通则」）
 *   · RED 探针入口  `load()` 支持 `AUTOTEST_SRC_DIR` 指向**被变异的 server/ 副本**（不碰生产源码）
 *   · stdout 捕获   `captureConsole()` → 断「真写前打印写入清单」的**顺序**（清单必须在 draft/add 之前）
 *   · 断言收集      `collector(layer)` → 末行 `AUTOTEST-RESULT <json>`，由 run-all.mjs 聚合
 *
 * 边界（不静默，逐条写清）：
 *   · 只到草稿：本套件任何路径都不得调用平台真上架端点（G4 硬约束）。
 *   · L1/L3 零外部网络（仅 127.0.0.1 隔离端口活体探针）；L2 是**真实**网络 + 真实 draft/save，
 *     其成败按实际执行结果记账（不得推断）。
 *   · 真库 `data/temu.db` 只被**只读**打开（副本用于一切写入路径）；`data/.backups/pre-migrate/` 不碰。
 *
 * 统则（适用于本底座与所有各层断言）：**环境固有量一律不得写死** —— 总行数 / 列数 / 页数 / 条数上限
 *   都不是不变量，写死它们必然随库增长/环境演变而必红（本项目已发生三次：COUNT(*)=138 → 列数 12/13 →
 *   l1 的总行数 312）。只允许断言不变量：快照子集逐字节不变（缺失=0/字段差=0/指纹===`EXPECTED_FP`）、
 *   COUNT(*) 只增不减、测前测后相等、集合包含关系。共用说明：`scripts/lib/pre-migrate-snapshot.mjs`
 *   的 `WHY_NOT_FIXED_TOTAL` / `WHY_NOT_FIXED_COLUMNS`。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

/** 仓库根（scripts/autotest/collect-publish/ → ../../..） */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/**
 * 真实采集库（只读）。**行数一律不写死**（统则：环境固有量 —— 总行数/列数/页数/条数上限 —— 不得写死）：
 *   只能断言不变量（快照子集逐字节不变 / COUNT(*) 只增不减 / 测前测后相等 / 集合包含关系）。
 */
export const REAL_COLLECT_DB = path.join(ROOT, 'data', 'temu.db');
/** RED 探针：被变异的 server/ 副本目录（不设 = 跑真实源码） */
export const SRC_OVERRIDE = process.env.AUTOTEST_SRC_DIR ? path.resolve(process.env.AUTOTEST_SRC_DIR) : null;

export const require_ = createRequire(path.join(ROOT, 'package.json'));

/**
 * 载入被测模块。`rel` 形如 `'server/publish-status.mjs'`（**仓库相对路径**）。
 * AUTOTEST_SRC_DIR 存在时从**变异副本**（镜像同一相对结构）载入 → 同一套断言可跑在变异体上（RED 证据）。
 */
export function load(rel) {
  return import(pathToFileURL(absOf(rel)).href);
}

export const absOf = (rel) => (SRC_OVERRIDE ? path.join(SRC_OVERRIDE, rel) : path.join(ROOT, rel));

export function readText(rel) {
  return fs.readFileSync(absOf(rel), 'utf8');
}

export const countMatches = (text, re) => (text.match(re) ?? []).length;

/** 库隔离：TEMU_DB_PATH → 系统临时目录。**必须在 import server/*.mjs 之前调用。** */
export function isolateDb(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `autotest-collect-publish-${tag}-`));
  const dbPath = path.join(dir, 'autotest.db');
  process.env.TEMU_DB_PATH = dbPath;
  return { dir, dbPath };
}

/**
 * 真实采集库 → 临时副本（只读源；用 backup API 以便把 WAL 里的最新行一起带过去）。
 * 为什么不用 fs.copyFileSync：真库处于 WAL 模式，最新写入在 `-wal` 里，只拷 `.db` 会漏行。
 * @returns {Promise<string>} 副本路径
 */
export async function copyRealCollectDb(destPath) {
  const Database = require_('better-sqlite3');
  const src = new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
  try {
    await src.backup(destPath);
  } finally {
    src.close();
  }
  return destPath;
}

/**
 * 真库行级指纹：`collected_goods` 全部行的 13 列逐行 sha256（detail_json 先单独取 sha256 再入指纹）。
 * 只读；用于「写前写后比对，举证原有行未变」。
 */
export function realCollectFingerprint() {
  const Database = require_('better-sqlite3');
  const db = new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare('SELECT * FROM collected_goods ORDER BY goods_id').all();
    const h = crypto.createHash('sha256');
    for (const r of rows) {
      const detail = r.detail_json == null ? null : crypto.createHash('sha256').update(String(r.detail_json)).digest('hex');
      h.update(JSON.stringify([
        r.goods_id, r.title, r.en_title, r.image, r.price, r.sales, r.mall_id, r.url, r.tags,
        r.keyword, r.first_seen, r.last_seen, detail,
      ]));
      h.update('\n');
    }
    return { rows: rows.length, sha256: h.digest('hex'), realGoodsIds: rows.filter((r) => r.detail_json).map((r) => r.goods_id) };
  } finally {
    db.close();
  }
}

/** 只读打开真库（供只读查询断言，例如「两条实机行仍在真库里」） */
export function openRealCollectDbReadonly() {
  const Database = require_('better-sqlite3');
  return new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
}

/** 捕获 stdout（只拦 console.log；断言「写入清单打印在真写之前」的顺序）
 *  @param {string[]} [sink] 复用调用方的时间线数组（与被测代码的事件混排，才能断言顺序） */
export function captureConsole(sink) {
  const events = sink ?? [];
  const orig = console.log;
  console.log = (...a) => {
    events.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  };
  return { events, restore() { console.log = orig; } };
}

/** 只读小工具：等任务/子进程之类 */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 断言收集器（与仓库既有验证风格一致，见 scripts/check-collect-publish-e2e.mjs 的 expect/段约定）：
 * 每层末行输出 `AUTOTEST-RESULT <json>`，run-all.mjs 据此聚合；skipped 既不计通过也不冒充自动通过。
 */
export function collector(layer) {
  const checks = [];
  const api = {
    layer,
    checks,
    /** @returns {boolean} 断言是否通过 */
    check(id, name, cond, detail = '', reqRef = null) {
      const ok = !!cond;
      checks.push({
        id, name, status: ok ? 'pass' : 'fail', detail: String(detail ?? '').slice(0, 800), req_ref: reqRef,
      });
      console.log(`  ${ok ? '✅' : '❌'} [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}`);
      return ok;
    },
    /** 显式跳过（前置资源不存在等）：单列 status=blocked，不计入通过率，也不冒充通过 */
    blocked(id, name, detail = '', reqRef = null) {
      checks.push({ id, name, status: 'blocked', detail: String(detail ?? '').slice(0, 1500), req_ref: reqRef });
      console.log(`  ⛔ [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}（blocked）`);
      return false;
    },
    skip(id, name, detail = '', reqRef = null) {
      checks.push({ id, name, status: 'skipped', detail: String(detail ?? '').slice(0, 800), req_ref: reqRef });
      console.log(`  ⏭️  [${id}] ${name}${detail ? '  — ' + String(detail).slice(0, 240) : ''}（skipped）`);
      return false;
    },
    /** 打印聚合行并设置退出码 */
    emit(extra = {}) {
      const failed = checks.filter((c) => c.status === 'fail').length;
      const passed = checks.filter((c) => c.status === 'pass').length;
      const blocked = checks.filter((c) => c.status === 'blocked').length;
      const skipped = checks.filter((c) => c.status === 'skipped').length;
      const payload = { layer, total: checks.length, passed, failed, blocked, skipped, checks, ...extra };
      console.log(`  ── ${layer}：passed=${passed} failed=${failed} blocked=${blocked} skipped=${skipped}（共 ${checks.length}）`);
      console.log('AUTOTEST-RESULT ' + JSON.stringify(payload));
      process.exitCode = failed ? 1 : 0;
      return payload;
    },
  };
  return api;
}

/* ══════════════════════════════════════════════════════════════════════════════
 * D3：成功态字面的**有界**白名单分析器（唯一实现；check-collect-publish-e2e 与 l3-ui-api 共用）
 *
 * 口径沿革（用户 W5 裁定；两处断言必须同源，故抽到本底座）：
 *   · **旧口径**：`src/views/collect/index.vue` **全文件**不得出现成功态字面（连注释都禁）——
 *     断言实现为 `vue.includes(<字面>) === false`；该口径已被用户裁定**废止**。
 *   · **新口径**：**自动/草稿路径仍禁写**该字面（行内草稿成功态必须逐字 DRAFT_APPROVED_PHRASE）；
 *     **人工确认**（人在平台真发布后回工具标记，W2 写路由）与 W3 从竞品迁移的导入种子，
 *     **可以**把它用作**已发布态**。理由：D3 的本意是「不得谎报」，人工确认是**如实**的。
 *
 * 为什么新口径**不是放开**（本分析器不是 `includes` 真值判断）：
 *   ① 逐处枚举载荷：每处出现都带 {行, 列, 归类}，且 `total > 0`（白名单不允许被清空后假装通过）；
 *   ② 每处必须落进**可枚举的白名单区域**，区域由源码锚点算出（锚点缺失 ⇒ 失败，绝不静默放过）；
 *      PUBLISH_TAG / STATUS_TABS 两区还额外要求「只有 published 条目可以含该字面」——
 *      自动/草稿态条目里出现即判白名单外；
 *   ③ 白名单外出现 **1 处即失败**，失败信息里带完整白名单 + 逐处位置；
 *   ④ 另有独立判据：草稿成功态逐字文案、已发布态标签逐字、published 页签 label 逐字、
 *      自动/草稿路径文案零命中、行内单元格逐字渲染草稿成功态。
 *   ⇒ 「只要出现就算对」不可能成立：把字面写进任何自动/草稿态文案都会命中 ③。
 */

/** D3 成功态字面（拆开拼出：避免本文件自身成为「全文件禁写」类自扫的命中源） */
export const PUBLISHED_SUCCESS_LITERAL = ['已', '发', '布'].join('');
/** D3 自动/草稿路径的成功态**逐字**文案（唯一合法成功态；本工具只到 draft） */
export const DRAFT_APPROVED_PHRASE = '已建草稿（draft，待人类授权真发布）';

/** 非渲染载体：源码注释行（行首 `*` / `//` / `/*` / `<!--`）—— 不进任何渲染面，不可能对用户谎报 */
const D3_COMMENT_PREFIXES = ['*', '//', '/*', '<!--'];
const d3IsCommentLine = (line) => D3_COMMENT_PREFIXES.some((p) => String(line).trim().startsWith(p));

/**
 * 白名单区域定义：每区 = 一段由**源码锚点**界定的行区间（锚点缺失即失败）。
 * `entryOnly`：该区内**只有**匹配此正则的条目允许含该字面；其余条目 = 自动/草稿态文案 ⇒ 白名单外。
 */
function d3RegionSpecs() {
  return [
    { id: 'R1-PUBLISH_TAG.published', why: 'PUBLISH_TAG.published.text（已发布态的行内标签文案）',
      begin: 'const PUBLISH_TAG = {', endTrim: '};',
      entryOnly: /^published:\s*\{\s*color:\s*'[a-z]+',\s*text:\s*'[^']*'\s*\},$/ },
    { id: 'R2-STATUS_TABS.published', why: 'STATUS_TABS 的 published 页签（label + tip）',
      begin: "key: 'published',", endTrim: '},', back: 1,
      entryOnly: /^(label|tip):\s*'[^']*',$/ },
    { id: 'R3-row-confirm-actions', why: '行内人工确认入口（「标记已发布」/「撤销已发布」/ 导入种子 tooltip）',
      begin: '<!-- 人工确认', endNeedle: '无人工确认记录）</span>' },
    { id: 'R4-confirm-modal', why: '人工确认弹窗（标题 / ok 按钮 = 人工动作，唯一「已发布」写入口）',
      begin: '弹窗：人工确认', endTrim: '</a-modal>' },
    { id: 'R5-confirm-handlers', why: '人工确认处理函数（二次确认 title / 成功提示 / 撤销确认）',
      begin: '行内：人工确认', endNeedle: '删除（单行 / 批量' },
    { id: 'R6-PUBLISH_ORIGIN_TEXT', why: '合并态来源说明文案（含 W3 导入种子的来源 tooltip）',
      begin: 'const PUBLISH_ORIGIN_TEXT = {', endTrim: '};' },
    { id: 'R7-publishStateTip', why: '行内 tooltip（「已人工确认」/「只能由人显式撤销已发布」）',
      begin: 'function publishStateTip(record) {', endTrim: '}' },
  ];
}

/**
 * 逐处枚举该字面在 vue 源码里的出现位置，并把每处归入白名单区域（或落入 `unclassified`）。
 * @param {string} vueText `src/views/collect/index.vue` 全文
 */
export function analyzePublishedLiteral(vueText) {
  const LIT = PUBLISHED_SUCCESS_LITERAL;
  const src = String(vueText ?? '');
  const lines = src.split(/\r?\n/);
  const findLine = (needle, from = 0) => { for (let i = from; i < lines.length; i += 1) if (lines[i].includes(needle)) return i; return -1; };
  const findTrim = (value, from = 0) => { for (let i = from; i < lines.length; i += 1) if (lines[i].trim() === value) return i; return -1; };

  // ① 白名单区域（锚点缺失即记 missingAnchors）
  const missingAnchors = [];
  const regions = [];
  for (const s of d3RegionSpecs()) {
    const bi = findLine(s.begin);
    if (bi < 0) { missingAnchors.push({ id: s.id, anchor: s.begin }); continue; }
    const ei = s.endTrim ? findTrim(s.endTrim, bi + 1) : findLine(s.endNeedle, bi + 1);
    if (ei < 0) { missingAnchors.push({ id: s.id, anchor: s.endTrim ?? s.endNeedle }); continue; }
    regions.push({
      id: s.id, why: s.why, fromLine: bi + 1 - (Number(s.back) || 0), toLine: ei + 1,
      entryOnly: s.entryOnly ?? null,
    });
  }

  // ② 逐处枚举 + 归类
  const occurrences = [];
  const unclassified = [];
  const byRule = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (let col = line.indexOf(LIT); col >= 0; col = line.indexOf(LIT, col + LIT.length)) {
      const rec = { line: i + 1, col: col + 1, snippet: line.trim().slice(0, 140) };
      let rule = null;
      let why = '';
      for (const r of regions) {
        if (rec.line < r.fromLine || rec.line > r.toLine) continue;
        if (r.entryOnly && !r.entryOnly.test(line.trim())) {
          why = r.id + ' 区域内的**非**白名单条目（自动/草稿态文案）';
          break; // 落在该区里但不是允许的那一条 ⇒ 直接判白名单外
        }
        rule = r.id;
        break;
      }
      if (!rule && !why && d3IsCommentLine(line)) rule = 'R8-非渲染注释';
      if (rule) { occurrences.push({ ...rec, rule }); byRule[rule] = (byRule[rule] ?? 0) + 1; }
      else unclassified.push({ ...rec, why: why || '不在任何白名单区域（渲染面文案 / 模板 / 代码）' });
    }
  }

  // ③ PUBLISH_TAG / STATUS_TABS 结构化解析（自动/草稿路径文案的独立判据 + 证据）
  const tagBlock = (src.match(/const PUBLISH_TAG = \{[\s\S]*?\n\};/) ?? [''])[0];
  const tagEntries = {};
  for (const m of tagBlock.matchAll(/([a-z_]+):\s*\{\s*color:\s*'([a-z]+)',\s*text:\s*'([^']*)'\s*\}/g)) tagEntries[m[1]] = m[3];
  const tabBlock = (src.match(/const STATUS_TABS = \[[\s\S]*?\n\];/) ?? [''])[0];
  const tabEntries = [];
  for (const m of tabBlock.matchAll(/key:\s*'([a-z_]+)',\s*label:\s*'([^']*)',\s*tip:\s*'([^']*)'/g)) {
    tabEntries.push({ key: m[1], label: m[2], tip: m[3] });
  }
  const autoPathLeftovers = [];
  for (const [k, t] of Object.entries(tagEntries)) {
    if (k !== 'published' && t.includes(LIT)) autoPathLeftovers.push('PUBLISH_TAG.' + k + '.text=' + t);
  }
  for (const e of tabEntries) {
    if (e.key !== 'published' && (e.label.includes(LIT) || e.tip.includes(LIT))) autoPathLeftovers.push('STATUS_TABS.' + e.key + '.label/tip 含该字面');
  }
  // 行内单元格必须逐字渲染（草稿成功态在 UI 上可见，才可能与「已发布」区分）
  const rowRendersDraftPhrase = /:color="publishTagColor\(publishStateKey\(record\)\)"[\s\S]{0,200}\{\{ publishTagText\(publishStateKey\(record\)\) \}\}/.test(src);

  return {
    literal: LIT,
    draftPhrase: DRAFT_APPROVED_PHRASE,
    whitelist: regions.map((r) => ({ id: r.id, why: r.why, lines: r.fromLine + '-' + r.toLine })),
    missingAnchors,
    occurrences,
    unclassified,
    byRule,
    total: occurrences.length + unclassified.length,
    tagEntries,
    tagPublishedText: tagEntries.published ?? null,
    tagDraftedText: tagEntries.drafted ?? null,
    tabEntries,
    tabLabels: tabEntries.map((e) => e.label),
    publishedTabLabel: (tabEntries.find((e) => e.key === 'published') ?? {}).label ?? null,
    autoPathLeftovers,
    rowRendersDraftPhrase,
  };
}

/**
 * D3 判据（唯一真值来源）：`ok === true` 才允许两处断言同时变绿。
 * 返回 `failures[]` 让调用方把**具体原因**写进断言失败信息。
 */
export function assessPublishedLiteralD3(vueText) {
  const a = analyzePublishedLiteral(vueText);
  const LIT = PUBLISHED_SUCCESS_LITERAL;
  const failures = [];
  if (DRAFT_APPROVED_PHRASE.includes(LIT)) failures.push('常量自检失败：草稿成功态逐字文案本身含该字面');
  if (a.missingAnchors.length) failures.push('白名单锚点缺失（白名单必须可枚举且存在）：' + a.missingAnchors.map((x) => x.id + '@' + x.anchor).join(', '));
  if (a.total === 0) failures.push('成功态字面 0 次出现 —— 页签 label / 行内标签 / 人工确认入口全没了（白名单不允许被清空）');
  if (a.unclassified.length) failures.push('白名单外出现 ' + a.unclassified.length + ' 处；' + a.unclassified.map((x) => 'L' + x.line + ':' + x.col + '（' + x.why + '）「' + x.snippet + '」').join(' | '));
  if (a.tagDraftedText !== DRAFT_APPROVED_PHRASE) failures.push('PUBLISH_TAG.drafted.text 不是逐字「' + DRAFT_APPROVED_PHRASE + '」：' + JSON.stringify(a.tagDraftedText));
  if (a.tagPublishedText !== LIT) failures.push('PUBLISH_TAG.published.text 不是逐字「' + LIT + '」：' + JSON.stringify(a.tagPublishedText));
  if (a.publishedTabLabel !== LIT) failures.push('STATUS_TABS 的 published 页签 label 不是逐字「' + LIT + '」：' + JSON.stringify(a.publishedTabLabel));
  if (a.autoPathLeftovers.length) failures.push('自动/草稿路径文案含该字面：' + a.autoPathLeftovers.join(' | '));
  if (!a.rowRendersDraftPhrase) failures.push('行内单元格未逐字渲染草稿成功态（publishTagText(publishStateKey(record))）');
  return { ok: failures.length === 0, failures, ...a };
}

/** 断言失败信息用：白名单（区域 + 行区间 + 理由）与逐处位置一处不漏地枚举出来 */
export function describePublishedLiteralD3(a) {
  const wl = a.whitelist.map((r) => r.id + '[' + r.lines + '](' + r.why + ')').join('；');
  const occ = a.occurrences.map((x) => 'L' + x.line + ':' + x.col + '→' + x.rule).join(' ');
  const bad = a.unclassified.length ? ' ｜ 白名单外：' + a.unclassified.map((x) => 'L' + x.line + ':' + x.col).join(',') : '';
  return '白名单 ' + a.whitelist.length + ' 区：' + wl + ' ｜ 逐处位置 ' + a.occurrences.length + ' 处：' + occ + bad;
}
