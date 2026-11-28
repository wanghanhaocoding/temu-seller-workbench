/**
 * L3 —— UI 三态/五态 + 发布状态路由（静态 + DOM 级 + **活体 HTTP 探针**）
 *
 * 三段证据：
 *   ① 前端接线（静态/DOM 级）：`src/api/temu.js` 的状态路由 + `src/views/collect/index.vue`
 *      的状态页签/五态标签/演练与真执行闸门（文本级 + 结构级断言，不引入新依赖）。
 *   ② 活体 HTTP 探针：在**隔离端口 + 隔离库**（TEMU_DB_PATH=tmp，预置 task_log 行）spawn
 *      `server/api-server.mjs`，真发 `GET /api/collect/publish-status`，断言折叠结果、白名单 400、缺令牌 401。
 *      —— 不碰常驻 api-server（8787），不碰真库，不联网。
 *   ③ 前后端口径一致性：后端 `PUBLISH_STATES` 与 UI `PUBLISH_TAG` 键集合必须相同。
 *
 * 规格变更对齐（用户裁定重做采集页 → 断言改为描述新规格，非产品缺陷）：
 *   · 发布状态改「页签」（全部 / 待发布 / 已发布 / 已建草稿 / 发布失败）⇒ 人工确认态「已发布」成为
 *     **合法交付状态**（D3 口径修订，见下）。
 *   · **D3 口径修订（W5 用户裁定）**：**旧口径** = `index.vue` 全文件不得出现成功态字面
 *     （`vue.includes(<字面>) === false`，连注释都算违规）；**新口径** = **有界白名单** ——
 *     自动/草稿路径**仍禁写**（行内草稿成功态逐字「已建草稿（draft，待人类授权真发布）」），
 *     而**人工确认**（人在平台真发布后回工具标记）与 W3 竞品导入种子**可以**把它用作**已发布态**
 *     （D3 本意是「不得谎报」，人工确认是如实的）。
 *     **为何不是放开**：判据不是子串真值，而是「逐处枚举必须全部落进由锚点算出的可枚举白名单区域，
 *     白名单外 1 处即失败」—— 实现见 harness.mjs 的 `assessPublishedLiteralD3`，
 *     与自带门禁 `scripts/check-collect-publish-e2e.mjs` 的 status 段**共用同一份实现**（防两处口径漂移）。
 *   · 「发布状态」列取消、不再有全局「模板商品 SPU」必填、模板改**逐项**
 *     `item.payload.templateProductId` ⇒ AT-L3-07 断言新形态，并**显式否证**
 *     已移除的 `options.templateProductId` 与全局 SPU 必填。
 *
 * 运行：node scripts/autotest/collect-publish/l3-ui-api.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  collector, isolateDb, load, readText, require_, ROOT, sleep,
  // D3「有界白名单」判据的唯一实现（与 scripts/check-collect-publish-e2e.mjs 的 status 段共用）
  PUBLISHED_SUCCESS_LITERAL, DRAFT_APPROVED_PHRASE,
  assessPublishedLiteralD3, describePublishedLiteralD3,
} from './harness.mjs';

const c = collector('L3');
// 变异体/回归可能让某个断言抛异常；此时必须**仍然**产出可解析的 AUTOTEST-RESULT（把已记录的断言
// 与终止原因一起交出来），否则「套件崩溃」会被误读成「本层通过」。
process.on('uncaughtException', (e) => { c.check('AT-L3-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });
process.on('unhandledRejection', (e) => { c.check('AT-L3-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });

const PORT = Number(process.env.AUTOTEST_L3_PORT ?? 8802);

const vue = readText('src/views/collect/index.vue');
const api = readText('src/api/temu.js');

// ── AT-L3-01 前端状态接线（W2/W4：合并态读出口，含「已发布」）──────────────
{
  // 口径同步：W4 把页签/行内标签的取数从「task_log 派生态」单出口改为**合并态**出口
  //   （GET /api/collect/publish-states，W2 新增；published 只可能来自人工确认 / W3 导入种子）。
  //   判据换成新出口，但**不削弱**：仍要求 api 导出 + 路由字面 + 页面真实调用 + import 接线
  //   + taskType 常量 + 挂载期「先读合并态再取数」+ 合并优先级**逐字消费后端**（前端不自造优先级）。
  const apiExport = /export function fetchCollectPublishStates\(params = \{\}\)/.test(api);
  const apiPath = /http\.get\('\/api\/collect\/publish-states'/.test(api);
  const pageCall = /await fetchCollectPublishStates\(\{\}\)/.test(vue);
  const pageImport = /fetchCollectPublishStates,/.test(vue);
  const taskTypeConst = /const PUBLISH_TASK_TYPE = 'publishFromCollect'/.test(vue);
  const mountedFirst = /onMounted\(async \(\) => \{[\s\S]{0,700}await loadPublishStates\(\);[\s\S]{0,120}await loadData\(\);/.test(vue);
  const priorityFromServer = /publishPriority\.value = r\?\.priority \?\? \[\];/.test(vue);
  c.check('AT-L3-01',
    'src/api/temu.js 暴露 fetchCollectPublishStates → GET /api/collect/publish-states（合并态读出口，含 published）；'
    + '采集页 import 并在 onMounted 先读合并态再取数；priority 逐字消费后端返回（前端不自造优先级）',
    apiExport && apiPath && pageCall && pageImport && taskTypeConst && mountedFirst && priorityFromServer,
    `api导出=${apiExport} 路径=${apiPath} 页面调用=${pageCall} import=${pageImport} taskType常量=${taskTypeConst} 挂载期顺序=${mountedFirst} 消费后端priority=${priorityFromServer}`,
    'TASK-009 / W2 合并态读出口（五态 + published）');
}

// ── AT-L3-05/06 五态标签口径（draft-only 文案）+「已发布」分位置判定 ────────
{
  const tags = (vue.match(/const PUBLISH_TAG = \{[\s\S]*?\n\};/) ?? [''])[0];
  const tabs = (vue.match(/const STATUS_TABS = \[[\s\S]*?\n\];/) ?? [''])[0];
  const exact = tags.includes("drafted: { color: 'green', text: '已建草稿（draft，待人类授权真发布）' }")
    && tags.includes("failed: { color: 'red', text: '发布失败' }")
    && tags.includes("dry_run: { color: 'blue', text: '已演练' }")
    && tags.includes("skipped: { color: 'orange', text: '已跳过' }")
    && tags.includes("pending: { color: 'default', text: '待发布' }");
  c.check('AT-L3-05',
    'UI 五态标签文案逐字正确（drafted=已建草稿（draft，待人类授权真发布）/ failed=发布失败 / dry_run=已演练 / skipped=已跳过 / pending=待发布）',
    exact,
    tags.replace(/\s+/g, ' ').slice(0, 220),
    '五态口径（draft-only）');

  /* AT-L3-06 —— 成功态字面：**有界白名单**（D3 口径修订，用户 W5 裁定）
   *
   * **旧口径**（已废止）：`vue.includes('已发布') === false` —— **全文件**禁写该字面，连注释都算违规；
   *   本仓自带门禁 `check-collect-publish-e2e.mjs` 原先就是对整个 `index.vue` 做子串检查。
   * **新口径**（本次修订）：**自动/草稿路径仍禁写** —— 行内草稿成功态必须逐字
   *   「已建草稿（draft，待人类授权真发布）」；而**人工确认**（人在平台真发布后回工具标记，W2 写路由）
   *   与 W3 从竞品「已发布」页签迁移的导入种子，**可以**把它用作**已发布态**。
   *   理由：D3 的本意是「不得谎报」，人工确认是**如实**的（人确实在平台上发布了）。
   * **为何不是放开**：判据不是子串真值，而是 harness.mjs 的 `assessPublishedLiteralD3` ——
   *   ① 逐处枚举（行/列/归类，且总数必须 > 0）；② 每处必须落进**由锚点算出的可枚举白名单区域**
   *   （锚点缺失即失败）；③ 白名单外 1 处即失败；④ PUBLISH_TAG / STATUS_TABS 里只允许 published 那一条
   *   含该字面（自动/草稿态条目里出现即红）。负向复算（已实测）：把 drafted/dry_run 标签或发布弹窗、
   *   工具栏文案改成该字面 ⇒ 转红；删掉 published 页签 label 或人工确认弹窗 ⇒ 锚点缺失转红；
   *   仅「非渲染注释」不受限（注释不进渲染面，不可能对用户谎报）。
   */
  const d3 = assessPublishedLiteralD3(vue);
  const draftPhrase = (vue.match(/已建草稿（draft，待人类授权真发布）/g) ?? []).length;
  if (!d3.ok) console.log('  ↳ D3 定位（白名单 + 逐处位置）：' + describePublishedLiteralD3(d3));
  c.check('AT-L3-06',
    '成功态字面「' + PUBLISHED_SUCCESS_LITERAL + '」**有界**白名单（D3 新口径：自动/草稿路径仍禁写，'
    + '人工确认/导入种子可用作已发布态）——①逐处枚举全部落进白名单（' + d3.whitelist.length + ' 区：published 页签 label/tip、'
    + '人工确认行内入口/弹窗/处理函数、PUBLISH_TAG.published、来源说明 tooltip、非渲染注释）；②白名单外 0 处；'
    + '③草稿成功态逐字「' + DRAFT_APPROVED_PHRASE + '」且自动/草稿路径文案 0 命中；④行内单元格逐字渲染该草稿态',
    d3.ok && draftPhrase === 1,
    `白名单外=${d3.unclassified.length} 逐处枚举=${d3.total} 归类=${JSON.stringify(d3.byRule)} 草稿短语处数=${draftPhrase} `
    + `行内渲染=${d3.rowRendersDraftPhrase} published标签=${JSON.stringify(d3.tagPublishedText)} 页签label=${JSON.stringify(d3.publishedTabLabel)} `
    + `自动路径残留=${d3.autoPathLeftovers.length}`,
    'COLLECT-PUBLISH-VERDICT §7 D3 修订口径（与 check-collect-publish-e2e status 段共用 harness 同一实现）');
}

// ── AT-L3-07 状态页签 + 逐项模板启动体（规格变更后的新形态）────────────────
//   原断言（发布状态列 + options.templateProductId + 全局 SPU 必填）描述的是已交付新规格**移除**的旧形态，
//   故按用户裁定改为描述新规格；安全闸门（真执行二次确认 Modal / ≤5 项）仍然成立，继续留在本条内。
{
  // ① 五个页签存在且可切换（全部 / 待发布 / 已发布 / 已建草稿 / 发布失败）——
  //   「已发布」是 W2 人工确认态（人在平台真发布后回工具标记）+ W3 导入种子态的页签 label；
  //   自动/草稿路径仍逐字叫「已建草稿（draft，待人类授权真发布）」（见 AT-L3-06 的有界白名单）。
  const tabs = (vue.match(/const STATUS_TABS = \[[\s\S]*?\n\];/) ?? [''])[0];
  const tabKeys = (tabs.match(/key: '([a-z_]+)'/g) ?? []).map((s) => s.replace(/^key: '|'$/g, ''));
  const tabLabels = (tabs.match(/label: '([^']+)'/g) ?? []).map((s) => s.replace(/^label: '|'$/g, ''));
  const fiveTabs = tabKeys.join(',') === 'all,pending,published,drafted,failed'
    && tabLabels.join(',') === '全部,待发布,' + PUBLISHED_SUCCESS_LITERAL + ',已建草稿,发布失败';
  const switchable = /<a-tabs v-model:activeKey="activeTab" @change="onTabChange">/.test(vue)
    && /<a-tab-pane v-for="t in STATUS_TABS" :key="t\.key">/.test(vue)
    && /const activeTab = ref\('pending'\)/.test(vue)   // 用户裁定：默认页签 = 待发布（不是竞品那个默认「全部」）
    && /function onTabChange\(key\) \{[\s\S]{0,240}activeTab\.value = key;[\s\S]{0,240}loadPublishStates\(\)\.finally\(loadData\)/.test(vue);

  // ② 「发布状态」列已随重做取消 —— 显式断言其**不存在**（不再是要求项）
  const cols = (vue.match(/const columns = \[[\s\S]*?\n\];/) ?? [''])[0];
  const noPublishColumn = !/\{ title: '发布状态', key: 'publish'/.test(vue)
    && !/key: 'publish'/.test(cols) && !/发布状态/.test(cols)
    // 9 列：序号 / 行号(rowid) / ID / 商品信息 / 侵权状态 / 销量 / 预发布店铺 / 商品模板 / 采集时间（+ 操作列 title 写法不同）
    //   旧值 8 是加「行号」列之前的快照，HEAD 上即已为 9（与发布方式改动无关的既有红）
    && (cols.match(/\{ title: '/g) ?? []).length === 9;

  // ③ 发布启动体 = **逐项** item.payload.templateProductId（取自该行 ref_template_id）；
  //    并**显式否证**已移除的全局 options.templateProductId
  const perItem = /const tpl = Number\(r\.refTemplateId\)/.test(vue)
    && /payload: \{ collectGoodsId: goodsId, templateProductId: tpl \}/.test(vue);
  const startBody = (vue.match(/await startTask\(PUBLISH_TASK_TYPE, \{[\s\S]*?\n\s*\}\);/) ?? [''])[0];
  const startBodyClean = /items,/.test(startBody) && /dryRun,/.test(startBody)
    && /confirm: dryRun \? undefined : publishConfirm\.value\.trim\(\)/.test(startBody)
    // 老板 2026-11-27：启动体允许且只允许带 options.publishMode（发布方式）；仍禁止任何全局模板字段
    && /options: \{ publishMode: live \? 'publish' : 'draft' \}/.test(startBody)
    && !/options:\s*\{[^}]*templateProductId/.test(startBody) && !/templateProductId/.test(startBody);
  // 全文件逐行分类：`templateProductId` 除注释说明外，只允许出现在「逐项 payload 构造」这一处代码上
  //   ⇒ 任何 `options.templateProductId` / `options: { templateProductId: … }` 形态都会被这条抓住
  const tplLines = [...vue.matchAll(/^.*templateProductId.*$/gm)].map((m) => m[0].trim());
  const tplStray = tplLines.filter((l) => !(/^(\*|\/\/)/.test(l)
    || /payload: \{ collectGoodsId: goodsId, templateProductId: tpl \}/.test(l)));
  const noGlobalTpl = tplStray.length === 0 && !/options:\s*\{[^}]*templateProductId/.test(vue);

  // ④ 不再要求全局「模板商品 SPU」必填；发布前校验只剩「真执行令牌」一项
  const checkInputs = (vue.match(/function checkPublishInputs\(\) \{[\s\S]*?\n\}/) ?? [''])[0];
  const noSpuRequired = !/请先填模板商品 SPU/.test(vue)
    && !/Number\.isFinite\(spu\)/.test(vue)
    && !/v-model:value="spu"/.test(vue)
    && /publishConfirm\.value\.trim\(\)/.test(checkInputs) && !/spu/i.test(checkInputs);

  // 沿用原断言里仍然成立的真执行安全闸门
  const maxFive = /items\.length > 5/.test(vue) && /单次最多 5 项/.test(vue);
  const modal = /Modal\.confirm\(\{/.test(vue) && /onOk: run/.test(vue);

  c.check('AT-L3-07',
    'UI 新形态接线：①五页签（全部/待发布/已发布/已建草稿/发布失败）存在且可切换；②不再有「发布状态」列；'
    + '③启动体逐项 item.payload.templateProductId（取自行 ref_template_id）且显式无 options.templateProductId；'
    + '④不再要求全局模板商品 SPU 必填（发布前校验只剩令牌）；另：真执行二次确认 Modal + 真执行 ≤5 项仍成立',
    fiveTabs && switchable && noPublishColumn && perItem && startBodyClean && noGlobalTpl && noSpuRequired && maxFive && modal,
    `页签=[${tabLabels.join('|')}] 可切换=${switchable} 无发布状态列=${noPublishColumn} `
    + `逐项模板=${perItem} 启动体仅带publishMode=${startBodyClean} 全文件无全局模板=${noGlobalTpl} `
    + `无SPU必填=${noSpuRequired} ≤5=${maxFive} Modal=${modal}`,
    'TASK-009 / 规格变更（页签 + 逐项模板）');
}

// ── AT-L3-08 演练/真执行闸门与失败态可见性 ────────────────────────────────
{
  const defaultDry = /const publishDryRun = ref\(true\)/.test(vue);
  const tokenInput = /<a-input\s+v-if="!publishDryRun"[\s\S]{0,220}PUBLISH_FROM_COLLECT/.test(vue);
  const confirmRequired = /真执行必须填写确认令牌/.test(vue);
  // 失败态的真实 message 必须可见：W4 把状态标签移进「商品」单元格，tooltip = publishStateTip(record)，
  //   而 publishStateTip 把后端给的日志原文（e.message）逐字带出（不再是旧的独立 tooltip 形态，
  //   判据同步为「渲染面确实挂了 publishStateTip + 该函数确实带 e.message」，强度不变）。
  const failedMessageVisible = /function publishStateTip\(record\) \{[\s\S]{0,600}if \(e\.message\) lines\.push\(`日志原文：\$\{e\.message\}`\)/.test(vue)
    && /<a-tooltip :title="publishStateTip\(record\)" placement="topLeft">/.test(vue);
  // 启动后刷新：refreshStatusAfterTask → 重拉合并态 + 失效索引 + 重取数
  const refresh = /setTimeout\(refreshStatusAfterTask, 5000\)/.test(vue)
    && /async function refreshStatusAfterTask\(\) \{[\s\S]{0,200}await loadPublishStates\(\);[\s\S]{0,120}invalidateStatusIndex\(\);[\s\S]{0,120}await loadData\(\);/.test(vue);
  c.check('AT-L3-08',
    'UI 闸门：默认演练（publishDryRun=true）+ 仅真执行显示令牌输入框 + 令牌必填 + 行内 tooltip 逐字带出失败态真实 message'
    + '（publishStateTip 的「日志原文：${e.message}」）+ 启动后刷新合并态/索引/列表',
    defaultDry && tokenInput && confirmRequired && failedMessageVisible && refresh,
    `默认演练=${defaultDry} 令牌框=${tokenInput} 令牌必填=${confirmRequired} 失败态 message=${failedMessageVisible} 自动刷新=${refresh}`,
    '五态 UI 垂直切片');
}

// ── AT-L3-09 前后端态枚举一致（含 W2 新增的人工确认态 published）──────────
{
  const statusMod = await load('server/publish-status.mjs');
  const uiKeys = (vue.match(/const PUBLISH_TAG = \{([\s\S]*?)\n\};/) ?? ['', ''])[1]
    .split('\n').map((l) => (l.match(/^\s*([a-z_]+):/) ?? [])[1]).filter(Boolean).sort().join(',');
  const beLogKeys = [...statusMod.PUBLISH_STATES].sort().join(',');
  // 合并态枚举必须来自后端的**同一张表**（MERGED_PUBLISH_STATES = 自动路径五态 + published）
  const apiSrc = readText('server/api-server.mjs');
  const mergedBlock = (apiSrc.match(/const MERGED_PUBLISH_STATES = Object\.freeze\(\[([^\]]*)\]\)/) ?? ['', ''])[1];
  const beMergedKeys = [...mergedBlock.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort().join(',');
  const expectUi = [...new Set(['published', ...statusMod.PUBLISH_STATES])].sort().join(',');
  // 老板 2026-11-27 授权正式发布后，自动路径（task_log）也会产出 published（message 以「已发布 」开头）
  const autoPathHasPublished = statusMod.PUBLISH_STATES.includes('published');
  c.check('AT-L3-09',
    '前后端态枚举一致：UI PUBLISH_TAG 键集 === server/publish-status.mjs 的 PUBLISH_STATES（自动路径五态，**不含** published）'
    + ' ∪ {published}，且逐字等于 server/api-server.mjs 的 MERGED_PUBLISH_STATES（合并出口同一张表）',
    uiKeys === expectUi && beMergedKeys === uiKeys && beLogKeys === 'drafted,dry_run,failed,pending,published,skipped' && autoPathHasPublished,
    `UI=[${uiKeys}] BE自动路径态=[${beLogKeys}] BE合并态=[${beMergedKeys}] 自动路径含published=${autoPathHasPublished}`,
    '五态口径 + W2 人工确认态');
}

// ── AT-L3-02/03/04 活体 HTTP 探针（隔离端口 + 隔离库）──────────────────────
{
  const iso = isolateDb('l3');
  // 预置 task_log 行（与 task-runner 的建表 DDL 同构；行序即 id 序 = 越靠后越新）
  const D = require_('better-sqlite3');
  const seed = new D(iso.dbPath);
  seed.exec(`
    CREATE TABLE IF NOT EXISTS task_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT, task_type TEXT, item_key TEXT,
      item_label TEXT, ok INTEGER, skipped INTEGER, message TEXT, dry_run INTEGER, at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_job (
      batch_id TEXT PRIMARY KEY, task_type TEXT NOT NULL, dry_run INTEGER NOT NULL, options TEXT,
      items TEXT NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
  `);
  const ins = seed.prepare('INSERT INTO task_log (batch_id, task_type, item_key, item_label, ok, skipped, message, dry_run, at) VALUES (?,?,?,?,?,?,?,?,?)');
  // 先插「旧行」（id 最小 = 最老）→ 再插最新成功行遮蔽它；顺序即 id 序
  ins.run('b-0', 'publishFromCollect', 'G-DRAFTED', null, 0, 0, '旧失败', 0, '2026-10-31T00:00:00Z');
  ins.run('b-1', 'publishFromCollect', 'G-DRAFTED', null, 1, 0, '已存草稿 123', 0, '2026-10-31T01:00:00Z');
  ins.run('b-1', 'publishFromCollect', 'G-DRYFAIL', null, 0, 0, '采集详情 fetchStatus=rate_limited', 1, '2026-10-31T01:00:01Z');
  ins.run('b-1', 'publishFromCollect', 'G-DRYOK', null, 1, 0, '演练（零写入）', 1, '2026-10-31T01:00:02Z');
  ins.run('b-1', 'publishFromCollect', 'G-SKIP', null, 0, 1, '跳过', 0, '2026-10-31T01:00:03Z');
  ins.run('b-1', 'publishFromCollect', 'G-FAIL', null, 0, 0, 'draft/add 失败', 0, '2026-10-31T01:00:04Z');
  // 正式发布成功（message 以「已发布 」开头）→ 自动路径判 published
  ins.run('b-1', 'publishFromCollect', 'G-LIVE', null, 1, 0, '已发布 999（草稿 123）', 0, '2026-10-31T01:00:05Z');
  // 异类任务行（必须不混入）
  ins.run('b-9', 'publish', 'G-OTHER-TASK', null, 1, 0, '别的任务', 0, '2026-10-31T02:00:00Z');
  seed.close();

  const token = fs.readFileSync(path.join(ROOT, 'data', 'api-token.txt'), 'utf8').trim();
  const child = spawn(process.execPath, ['server/api-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', TEMU_DB_PATH: iso.dbPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  const base = `http://127.0.0.1:${PORT}`;
  const get = (p, withToken = true) => fetch(base + p, { headers: withToken ? { 'X-API-Token': token } : {} });

  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await get('/api/collect/publish-status?taskType=publishFromCollect'); if (r.status) { ready = true; break; } } catch { /* 未就绪 */ }
    await sleep(500);
  }

  let body = null;
  let status = 0;
  let rawText = '';
  try {
    const r = await get('/api/collect/publish-status?taskType=publishFromCollect&limit=100');
    status = r.status;
    rawText = await r.text();
    body = JSON.parse(rawText);
  } catch (e) { rawText = 'ERR ' + e.message; }

  c.check('AT-L3-02',
    '活体探针：隔离端口/隔离库起 api-server，GET /api/collect/publish-status 真发请求 → 五态折叠正确（含失败演练判 failed、同 goodsId 取最新、异类 taskType 不混入）',
    ready && status === 200 && body?.taskType === 'publishFromCollect'
      && body.states['G-DRAFTED']?.state === 'drafted' && body.states['G-DRAFTED']?.message === '已存草稿 123'
      && body.states['G-DRYFAIL']?.state === 'failed' && body.states['G-DRYFAIL']?.dryRun === true
      && body.states['G-DRYOK']?.state === 'dry_run' && body.states['G-SKIP']?.state === 'skipped'
      && body.states['G-FAIL']?.state === 'failed' && !('G-OTHER-TASK' in body.states)
      && body.states['G-LIVE']?.state === 'published'
      && JSON.stringify(body.counts) === JSON.stringify({ drafted: 1, published: 1, failed: 2, skipped: 1, dryRun: 1 }),
    `ready=${ready} status=${status} counts=${JSON.stringify(body?.counts)} stats=${JSON.stringify(Object.fromEntries(Object.entries(body?.states ?? {}).map(([k, v]) => [k, v.state])))}`,
    'TASK-009 / CORR-004');

  let s400 = 0;
  let msg400 = '';
  try {
    const r = await get('/api/collect/publish-status?taskType=publish');
    s400 = r.status;
    msg400 = (await r.json())?.error ?? '';
  } catch (e) { msg400 = 'ERR ' + e.message; }
  c.check('AT-L3-03',
    '活体探针：非白名单 taskType → 400（未支持的 taskType），不静默返回空结果',
    s400 === 400 && /未支持的 taskType/.test(msg400),
    `status=${s400} error=${String(msg400).slice(0, 90)}`,
    '白名单口径');

  let s401 = 0;
  try {
    const r = await get('/api/collect/publish-status?taskType=publishFromCollect', false);
    s401 = r.status;
  } catch { /* 连接失败 */ }
  c.check('AT-L3-04',
    '活体探针：缺 X-API-Token → 401（只读路由仍在既有鉴权链内）',
    s401 === 401,
    `无令牌 status=${s401}`,
    '安全边界 / 只读路由');

  try { child.kill(); } catch { /* 已退出 */ }
  await sleep(300);
  c.emit({
    suite: 'l3-ui-api',
    liveProbe: { port: PORT, ready, status, rawHead: String(rawText).slice(0, 400), serverLogTail: out.trim().split('\n').slice(-3) },
  });
}
