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
 *   · 发布状态改「页签」（全部 / 待发布 / 已发布 / 发布失败）⇒ 「已发布」成为**合法页签标签**，
 *     故 AT-L3-06 由「全局禁止『已发布』字样」收窄为**分位置判定**（页签=可，行内成功态=仍不可）。
 *   · 「发布状态」列取消、不再有全局「模板商品 SPU」必填、模板改**逐项**
 *     `item.payload.templateProductId` ⇒ AT-L3-07 断言新形态，并**显式否证**
 *     已移除的 `options.templateProductId` 与全局 SPU 必填。
 *
 * 运行：node scripts/autotest/collect-publish/l3-ui-api.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { collector, isolateDb, load, readText, require_, ROOT, sleep } from './harness.mjs';

const c = collector('L3');
// 变异体/回归可能让某个断言抛异常；此时必须**仍然**产出可解析的 AUTOTEST-RESULT（把已记录的断言
// 与终止原因一起交出来），否则「套件崩溃」会被误读成「本层通过」。
process.on('uncaughtException', (e) => { c.check('AT-L3-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });
process.on('unhandledRejection', (e) => { c.check('AT-L3-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });

const PORT = Number(process.env.AUTOTEST_L3_PORT ?? 8802);

const vue = readText('src/views/collect/index.vue');
const api = readText('src/api/temu.js');

// ── AT-L3-01 前端状态路由接线 ──────────────────────────────────────────────
{
  const ok = /export function fetchPublishStatus\(/.test(api)
    && /http\.get\('\/api\/collect\/publish-status'/.test(api)
    && /fetchPublishStatus\(\{ taskType: PUBLISH_TASK_TYPE, limit: 2000 \}\)/.test(vue)
    && /const PUBLISH_TASK_TYPE = 'publishFromCollect'/.test(vue);
  c.check('AT-L3-01',
    'src/api/temu.js 暴露 fetchPublishStatus → GET /api/collect/publish-status；采集页以 taskType=publishFromCollect + limit=2000 调用',
    ok,
    `api 导出=${/export function fetchPublishStatus\(/.test(api)} 路径=${/\/api\/collect\/publish-status/.test(api)} 页面调用=${/fetchPublishStatus\(\{ taskType: PUBLISH_TASK_TYPE/.test(vue)}`,
    'TASK-009 / 五态状态路由');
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

  /* AT-L3-06 —— 规格变更（用户裁定：发布状态改「页签」）后，本条由「全局不得出现『已发布』字样」
   *   收窄为**分位置判定**（口径没放松，只是认了新位置）：
   *     ① 允许：页签标签「已发布」（竞品页签名）—— 但必须是全文件**唯一一处文案位置**，
   *        且该页签必须带 draft-only 提示（否则页签名会被读成「平台已发布」，即谎报）。
   *     ② 仍禁止：把它当**草稿行的成功态文案** —— 行内标签来源 `PUBLISH_TAG` 不得含「已发布」，
   *        `drafted.text` 必须逐字是「已建草稿（draft，待人类授权真发布）」，且确实由行内单元格渲染。
   *   证据口径：只扫**文案字段**（`label|text|title|placeholder: '…'`）与行内渲染点 —— 源码注释里的
   *     说明文字（「已发布」页签的口径解释）不算 UI 文案，不参与判定。 */
  const asField = vue.match(/(?:label|text|title|placeholder):\s*'[^']*已发布[^']*'/g) ?? [];
  const onlyTabLabel = asField.length === 1 && asField[0] === "label: '已发布'" && tabs.includes(asField[0])
    && !/已发布/.test(tags)
    && /label: '已发布',\s*\n\s*tip: '[^']*draft-only/.test(tabs);
  const draftPhrase = (vue.match(/已建草稿（draft，待人类授权真发布）/g) ?? []).length;
  const rowSuccessText = /drafted: \{ color: 'green', text: '已建草稿（draft，待人类授权真发布）' \}/.test(tags)
    && draftPhrase === 1;
  const rowRenders = /:color="publishTagColor\(publishState\(record\)\.state\)"[\s\S]{0,160}\{\{ publishTagText\(publishState\(record\)\.state\) \}\}/.test(vue);
  c.check('AT-L3-06',
    '「已发布」只允许作页签标签出现（全文件唯一一处文案位置，且该页签带 draft-only 提示）；'
    + '行内成功态仍禁止该字样 —— PUBLISH_TAG.drafted.text 逐字为「已建草稿（draft，待人类授权真发布）」并由行内单元格渲染',
    onlyTabLabel && rowSuccessText && rowRenders,
    `文案位置命中=${JSON.stringify(asField)} PUBLISH_TAG含「已发布」=${/已发布/.test(tags)} `
    + `页签带draft-only提示=${/label: '已发布',\s*\n\s*tip: '[^']*draft-only/.test(tabs)} `
    + `草稿短语处数=${draftPhrase} 行内渲染=${rowRenders}`,
    'COLLECT-PUBLISH-VERDICT §7 D3（分位置判定：页签=可，行内成功态=不可）');
}

// ── AT-L3-07 状态页签 + 逐项模板启动体（规格变更后的新形态）────────────────
//   原断言（发布状态列 + options.templateProductId + 全局 SPU 必填）描述的是已交付新规格**移除**的旧形态，
//   故按用户裁定改为描述新规格；安全闸门（真执行二次确认 Modal / ≤5 项）仍然成立，继续留在本条内。
{
  // ① 四个页签存在且可切换（全部 / 待发布 / 已发布 / 发布失败）
  const tabs = (vue.match(/const STATUS_TABS = \[[\s\S]*?\n\];/) ?? [''])[0];
  const tabKeys = (tabs.match(/key: '([a-z_]+)'/g) ?? []).map((s) => s.replace(/^key: '|'$/g, ''));
  const tabLabels = (tabs.match(/label: '([^']+)'/g) ?? []).map((s) => s.replace(/^label: '|'$/g, ''));
  const fourTabs = tabKeys.join(',') === 'all,pending,drafted,failed'
    && tabLabels.join(',') === '全部,待发布,已发布,发布失败';
  const switchable = /<a-tabs v-model:activeKey="activeTab" @change="onTabChange">/.test(vue)
    && /<a-tab-pane v-for="t in STATUS_TABS" :key="t\.key">/.test(vue)
    && /const activeTab = ref\('all'\)/.test(vue)
    && /function onTabChange\(key\) \{[\s\S]{0,240}activeTab\.value = key;[\s\S]{0,240}loadPublishStatus\(\)\.finally\(loadData\)/.test(vue);

  // ② 「发布状态」列已随重做取消 —— 显式断言其**不存在**（不再是要求项）
  const cols = (vue.match(/const columns = \[[\s\S]*?\n\];/) ?? [''])[0];
  const noPublishColumn = !/\{ title: '发布状态', key: 'publish'/.test(vue)
    && !/key: 'publish'/.test(cols) && !/发布状态/.test(cols)
    && (cols.match(/\{ title: '/g) ?? []).length === 8;

  // ③ 发布启动体 = **逐项** item.payload.templateProductId（取自该行 ref_template_id）；
  //    并**显式否证**已移除的全局 options.templateProductId
  const perItem = /const tpl = Number\(r\.refTemplateId\)/.test(vue)
    && /payload: \{ collectGoodsId: goodsId, templateProductId: tpl \}/.test(vue);
  const startBody = (vue.match(/await startTask\(PUBLISH_TASK_TYPE, \{[\s\S]*?\n\s*\}\);/) ?? [''])[0];
  const startBodyClean = /items,/.test(startBody) && /dryRun,/.test(startBody)
    && /confirm: dryRun \? undefined : publishConfirm\.value\.trim\(\)/.test(startBody)
    && !/options/.test(startBody) && !/templateProductId/.test(startBody);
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
    'UI 新形态接线：①四页签（全部/待发布/已发布/发布失败）存在且可切换；②不再有「发布状态」列；'
    + '③启动体逐项 item.payload.templateProductId（取自行 ref_template_id）且显式无 options.templateProductId；'
    + '④不再要求全局模板商品 SPU 必填（发布前校验只剩令牌）；另：真执行二次确认 Modal + 真执行 ≤5 项仍成立',
    fourTabs && switchable && noPublishColumn && perItem && startBodyClean && noGlobalTpl && noSpuRequired && maxFive && modal,
    `页签=[${tabLabels.join('|')}] 可切换=${switchable} 无发布状态列=${noPublishColumn} `
    + `逐项模板=${perItem} 启动体无options=${startBodyClean} 全文件无全局模板=${noGlobalTpl} `
    + `无SPU必填=${noSpuRequired} ≤5=${maxFive} Modal=${modal}`,
    'TASK-009 / 规格变更（页签 + 逐项模板）');
}

// ── AT-L3-08 演练/真执行闸门与失败态可见性 ────────────────────────────────
{
  const defaultDry = /const publishDryRun = ref\(true\)/.test(vue);
  const tokenInput = /<a-input\s+v-if="!publishDryRun"[\s\S]{0,220}PUBLISH_FROM_COLLECT/.test(vue);
  const confirmRequired = /真执行必须填写确认令牌/.test(vue);
  const failedTitle = /v-if="publishState\(record\)\.state === 'failed'"[\s\S]{0,120}:title="publishState\(record\)\.message \|\| '发布失败（无 message）'"/.test(vue);
  const refresh = /setTimeout\(loadPublishStatus, 5000\)/.test(vue);
  c.check('AT-L3-08',
    'UI 闸门：默认演练（publishDryRun=true）+ 仅真执行显示令牌输入框 + 令牌必填 + 失败态用 tooltip 展示真实 message + 启动后刷新状态',
    defaultDry && tokenInput && confirmRequired && failedTitle && refresh,
    `默认演练=${defaultDry} 令牌框=${tokenInput} 令牌必填=${confirmRequired} 失败态 message=${failedTitle} 自动刷新=${refresh}`,
    '五态 UI 垂直切片');
}

// ── AT-L3-09 前后端五态枚举一致 ──────────────────────────────────────────
{
  const statusMod = await load('server/publish-status.mjs');
  const uiKeys = (vue.match(/const PUBLISH_TAG = \{([\s\S]*?)\n\};/) ?? ['', ''])[1]
    .split('\n').map((l) => (l.match(/^\s*([a-z_]+):/) ?? [])[1]).filter(Boolean).sort().join(',');
  const beKeys = [...statusMod.PUBLISH_STATES].sort().join(',');
  c.check('AT-L3-09',
    '前后端五态枚举一致：server/publish-status.mjs 的 PUBLISH_STATES 与 UI PUBLISH_TAG 键集合相同',
    uiKeys === beKeys && beKeys === 'drafted,dry_run,failed,pending,skipped',
    `UI=[${uiKeys}] BE=[${beKeys}]`,
    '五态口径');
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
      && JSON.stringify(body.counts) === JSON.stringify({ drafted: 1, failed: 2, skipped: 1, dryRun: 1 }),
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
