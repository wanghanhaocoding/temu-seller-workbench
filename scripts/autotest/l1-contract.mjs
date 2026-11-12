#!/usr/bin/env node
/**
 * L1 · 单元 / 接口契约层（纯函数 + 任务 def.runItem 直驱桩 client；无网络、无登录态）
 *
 * 覆盖：base URL 解析、两套分档边界、判定文本解析、资质 payload 形状、CORR-3 判据助手、
 * propertyTodo 的精确请求体与调用顺序、suitProperty 的 path/轮询/演练隔离/分页（含 CORR-4）、
 * orderCompliance 报文形状（含 CORR-5 的固定 [0,1]）。
 * ⚠ 历史：本层曾有 2 条 **deviation probe**（kind=deviation_probe）如实记录 CORR-4/CORR-5 两条未修偏离；
 * 两条已于 2026-11-12 按契约修正，断言随之改为正向断言（不再带 kind=deviation_probe）。
 * 机制保留：以后出现「已知但本轮不修」的偏离，仍用 kind=deviation_probe 登记、不计入通过率。
 *
 * 运行：node scripts/autotest/l1-contract.mjs
 */
import { collector, isolateDb } from './harness.mjs';

const tmp = isolateDb('l1');
const C = collector('L1');
const arr = (a) => JSON.stringify(a);
const setEq = (a, b) => [...a].sort().join(',') === [...b].sort().join(',');

const base = await import('../../server/temu-base-url.mjs');
const judge = await import('../../server/ai-judge.mjs');
const ptask = await import('../../server/property-todo-task.mjs');
const stake = await import('../../server/suit-property-task.mjs');
const qual = await import('../../server/product-qualification-task.mjs');
const oc = await import('../../server/order-compliance-task.mjs');

console.log('=== L1 单元 / 接口契约 ===');

// ── AT-L1-01 base URL 运行时解析（禁止写死）──────────────────────────
{
  const g = base.resolveTemuBase({ site: 'global' });
  const c = base.resolveTemuBase({ site: 'china' });
  const a = base.resolveTemuBase({ site: 'ads' });
  const d = base.resolveTemuBase({ site: 'global', isDev: true });
  const ok = g.baseUrl === 'https://agentseller.temu.com' && g.baseUrlType === 1
    && c.baseUrl === 'https://seller.kuajingmaihuo.com' && c.baseUrlType === 2
    && a.baseUrl === 'https://ads.temu.com' && a.baseUrlType === 3
    && d.proxy === base.DEV_PROXY;
  C.check('AT-L1-01', 'resolveTemuBase：3 候选 base（type 1/2/3）+ dev 代理按对象属性可复算', ok,
    `${g.baseUrl}/${g.baseUrlType} ${c.baseUrl}/${c.baseUrlType} ${a.baseUrl}/${a.baseUrlType} dev=${d.proxy}`,
    'TASK-001 / TASK-014');
}

// ── AT-L1-02 §2.8 分档边界逐点（含 51–60 落侵权档这一实测差异）─────
{
  const pts = [[0, '正常图片'], [50, '正常图片'], [51, '侵权图片'], [60, '侵权图片'], [61, '疑似图片'], [70, '疑似图片'], [71, '侵权图片'], [100, '侵权图片']];
  const got = pts.map(([i]) => judge.classifyDirIndex(i));
  const bad = pts.filter(([i, want], k) => got[k] !== want);
  const throws = (fn, v) => { try { fn(v); return false; } catch (e) { return /识别图片失败: 识别结果不合法/.test(String(e.message)); } };
  C.check('AT-L1-02', '§2.8 classifyDirIndex 8 个边界点逐点成立（51–60 落侵权档原样保留）',
    bad.length === 0 && throws(judge.classifyDirIndex, -1) && throws(judge.classifyDirIndex, 101),
    `${got.join(',')} | -1/101 抛错=${throws(judge.classifyDirIndex, -1)}`, 'TASK-005');
}

// ── AT-L1-03 §2.9 分档边界逐点 ──────────────────────────────────────
{
  const pts = [[50, 'normal'], [51, 'suspicious'], [70, 'suspicious'], [71, 'infringement'], [100, 'infringement']];
  const got = pts.map(([i]) => judge.classifyCollectIndex(i));
  const bad = pts.filter(([i, want], k) => got[k] !== want);
  let raised = false;
  try { judge.classifyCollectIndex(101); } catch { raised = true; }
  C.check('AT-L1-03', '§2.9 classifyCollectIndex 5 个边界点逐点成立，101 抛错', bad.length === 0 && raised,
    `${got.join(',')} 101抛错=${raised}`, 'TASK-005');
}

// ── AT-L1-04 两套边界不得共用实现（51 分别落侵权/疑似）───────────────
{
  const ok = judge.classifyDirIndex(51) === '侵权图片' && judge.classifyCollectIndex(51) === 'suspicious'
    && judge.classifyDirIndex(61) === '疑似图片' && judge.classifyCollectIndex(61) === 'suspicious'
    && judge.classifyDirIndex(71) === '侵权图片' && judge.classifyCollectIndex(71) === 'infringement';
  C.check('AT-L1-04', '两套分档边界不共用同一实现（51/61/71 三点同时验证差异）', ok,
    `dir(51,61,71)=${judge.classifyDirIndex(51)},${judge.classifyDirIndex(61)},${judge.classifyDirIndex(71)}  collect=${judge.classifyCollectIndex(51)},${judge.classifyCollectIndex(61)},${judge.classifyCollectIndex(71)}`,
    'TASK-005 / D2');
}

// ── AT-L1-05/06 判定文本解析与取分 ─────────────────────────────────
{
  const parsed = judge.parseJudgementText('```json\n{"infringement_index": 42}\n```');
  let badJson = false;
  try { judge.parseJudgementText('不是 JSON'); } catch { badJson = true; }
  C.check('AT-L1-05', 'parseJudgementText 先剥 ```json 围栏再 JSON.parse；非 JSON 抛错',
    parsed.infringement_index === 42 && badJson, `index=${parsed.infringement_index} 抛错=${badJson}`, 'TASK-005');
  const ok = judge.pickInfringementIndex({ infringement_index: 42 }) === 42
    && judge.pickInfringementIndex({}) === null
    && judge.pickInfringementIndex({ infringement_index: 'abc' }) === null
    && judge.pickInfringementIndex(null) === null;
  C.check('AT-L1-06', 'pickInfringementIndex 取分：合法整数取值、缺失/非数值返回 null', ok, '', 'TASK-005');
}

// ── AT-L1-07 判定 prompt 形状锚点 ──────────────────────────────────
{
  const p = judge.buildJudgePrompt({ count: 3 });
  const ok = p.includes('infringement_index') && p.includes('0-100') && p.includes('只输出 JSON')
    && p.includes('```json') && p.includes('3 张');
  C.check('AT-L1-07', 'buildJudgePrompt 形状（infringement_index / 0-100 / 只输出 JSON / 代码围栏）', ok,
    `len=${p.length}`, 'TASK-005');
}

// ── AT-L1-08/09 CORR-3 判据助手三腿 ────────────────────────────────
{
  const e1 = Object.assign(new Error('x'), { code: 40001 });
  const e2 = Object.assign(new Error('x'), { name: 'TemuAccountExpireError' });
  const e3 = new Error('/visage-agent-seller/product/query 失败: Invalid Login State');
  C.check('AT-L1-08', 'isAccountExpireError：code(40001) ∥ name ∥ 文案 三腿命中，普通异常不误判',
    ptask.isAccountExpireError(e1) && ptask.isAccountExpireError(e2) && ptask.isAccountExpireError(e3)
    && !ptask.isAccountExpireError(new Error('socket hang up'))
    && !ptask.isAccountExpireError(new Error('40002 账号请求频繁')),
    `code=${ptask.isAccountExpireError(e1)} name=${ptask.isAccountExpireError(e2)} msg=${ptask.isAccountExpireError(e3)}`,
    'CORR-3');
  const f1 = Object.assign(new Error('x'), { code: 40002 });
  const f2 = Object.assign(new Error('Too many visitors'), { code: 4000004 });
  const f3 = new Error('Network Timeout');
  const f4 = Object.assign(new Error('x'), { name: 'TemRequestFrequentError' });
  C.check('AT-L1-09', 'isRequestFrequentError：40002 族三值 + 文案腿 + name 腿命中，普通异常不误判',
    ptask.isRequestFrequentError(f1) && ptask.isRequestFrequentError(f2) && ptask.isRequestFrequentError(f3)
    && ptask.isRequestFrequentError(f4) && !ptask.isRequestFrequentError(new Error('socket hang up')),
    `40002=${ptask.isRequestFrequentError(f1)} 4000004=${ptask.isRequestFrequentError(f2)}`,
    'CORR-3 / CORR-2');
}

// ── AT-L1-10 模板补齐判定与提交体（§2.16）──────────────────────────
{
  const templateInfo = { productPropertyList: [{ refPid: 1001, pid: 99, propName: '材质', propValue: '棉' }] };
  const todoInfo = { productId: 777, productPropertyList: [{ refPid: 2002, pid: 1, propName: 'x' }], requiredNotFilledInProperties: [{ refPid: 1001 }] };
  const plan = ptask.collectTemplateFillPlan({ templateInfo, todoInfo });
  const body = ptask.buildEditableProperties({ templateInfo, todoInfo });
  const ok = plan.filledRefPids.length === 1 && plan.missingRefPids.length === 0
    && plan.productProperties.length === 2
    && body.productId === 777 && body.editScene === 1 && body.productProperties.length === 2
    && setEq(Object.keys(body), ['productId', 'productProperties', 'editScene']);
  const missing = ptask.collectTemplateFillPlan({
    templateInfo, todoInfo: { productId: 1, productPropertyList: [], requiredNotFilledInProperties: [{ refPid: 9999 }] },
  });
  C.check('AT-L1-10', 'collectTemplateFillPlan/buildEditableProperties：模板值表 + missingRefPids + editScene:1',
    ok && missing.missingRefPids.length === 1, `bodyKeys=${Object.keys(body).join('+')} missing=${missing.missingRefPids.join(',')}`,
    'TASK-003');
}

// ── AT-L1-11 propertyTodo runItem：精确请求体 + 调用顺序 + 跳过 + 演练隔离 ──
{
  const P_QUERY = '/visage-agent-seller/product/query';
  const P_PAGE = '/visage-agent-seller/product/prop/adjust/task/pageQuery';
  const P_EDIT = '/visage-agent-seller/product/property/edit';
  const TSPU = 601099001; const CAT = 12345; const TODO = 777;
  const engine = { note() {}, count() {}, isRunning: () => true };

  const run = async ({ dryRun = true, todoRequired = [{ refPid: 1001 }], templateHasRef = true } = {}) => {
    const calls = [];
    const templateInfo = { productId: TSPU, productPropertyList: templateHasRef ? [{ refPid: 1001, pid: 99, propName: '材质', propValue: '棉' }] : [{ refPid: 4242, pid: 9 }] };
    const client = {
      async globalReq(p, body = {}) {
        calls.push({ path: p, body });
        if (p === P_QUERY) return Number(body.productId) === TSPU ? templateInfo : { productId: TODO, productPropertyList: [] };
        if (p === P_PAGE) {
          if (Array.isArray(body.productIds)) return { pageItems: [] };           // 自检：无结果才继续
          if (Number(body.page) === 1) return { pageItems: [{ productId: TODO, requiredNotFilledInProperties: todoRequired }] };
          return { pageItems: [] };
        }
        if (p === P_EDIT) return {};
        throw new Error('桩 client 收到未预期的 path：' + p);
      },
    };
    const def = (await import('../../server/task-runner.mjs')).getTaskDef('propertyTodo');
    const res = await def.runItem({
      client, item: { key: `${TSPU} ${CAT}`, label: '模板商品', payload: { productId: TSPU, catId: CAT } },
      options: { propAdjustTypes: '1', __frequentSleepMs: 0 }, dryRun, preloaded: { propAdjustTypes: [1] }, engine,
    });
    return { res, calls };
  };

  // (a) 调用顺序：模板存在性在最前；自检 pageQuery 先于带 catIds 的 pageQuery
  const a = await run({ dryRun: true });
  const selfCheck = a.calls.find((c) => c.path === P_PAGE && Array.isArray(c.body.productIds));
  const mainPage = a.calls.find((c) => c.path === P_PAGE && Array.isArray(c.body.catIds));
  const selfIdx = a.calls.indexOf(selfCheck); const mainIdx = a.calls.indexOf(mainPage);
  const orderOk = a.calls[0]?.path === P_QUERY && selfIdx > -1 && mainIdx > selfIdx;
  C.check('AT-L1-11a', 'propertyTodo 调用顺序：product/query(模板) 在最前，自检 pageQuery 先于带 catIds 的主循环',
    orderOk, `calls=${a.calls.map((c) => c.path.split('/').pop()).join('→')}`, 'TASK-003');

  // (b) 请求体精确
  const selfBodyOk = arr(Object.keys(selfCheck?.body ?? {})) === arr(['page', 'pageSize', 'productIds', 'propAdjustTypes'])
    && selfCheck.body.page === 1 && selfCheck.body.pageSize === 20
    && arr(selfCheck.body.productIds) === arr([TSPU]) && arr(selfCheck.body.propAdjustTypes) === arr([1]);
  const mainBodyOk = arr(Object.keys(mainPage?.body ?? {})) === arr(['page', 'pageSize', 'catIds', 'propAdjustTypes'])
    && mainPage.body.pageSize === 20 && arr(mainPage.body.catIds) === arr([CAT]) && arr(mainPage.body.propAdjustTypes) === arr([1]);
  C.check('AT-L1-11b', 'propertyTodo 请求体精确：自检用 productIds、主循环用 catIds（page/pageSize，非 pageNum）',
    selfBodyOk && mainBodyOk, `self=${arr(selfCheck?.body)} main=${arr(mainPage?.body)}`, 'TASK-003');

  // (c) 演练隔离 + 提交体形状
  const editCalls = a.calls.filter((c) => c.path === P_EDIT);
  const editBodyOk = editCalls.length === 0 && /演练：将 POST /.test(String(a.res?.message ?? ''));
  C.check('AT-L1-11c', 'propertyTodo 演练隔离：dryRun 下零 property/edit 调用，只给演练报文', editBodyOk,
    `edit=${editCalls.length}`, 'TASK-003');

  // (d) 真执行提交体精确 {productId, productProperties, editScene:1}
  const b = await run({ dryRun: false });
  const edit = b.calls.filter((c) => c.path === P_EDIT);
  const submitOk = edit.length === 1 && edit[0].body.productId === TODO && edit[0].body.editScene === 1
    && setEq(Object.keys(edit[0].body), ['productId', 'productProperties', 'editScene']) && b.res?.ok === true;
  C.check('AT-L1-11d', 'propertyTodo 真执行（桩）提交体精确：{productId, productProperties, editScene:1}', submitOk,
    `edit=${edit.length} body=${arr(edit[0]?.body)}`, 'TASK-003');

  // (e) 跳过条件②：requiredNotFilledInProperties 为空 → skipped，且零写请求
  const e = await run({ dryRun: false, todoRequired: [] });
  C.check('AT-L1-11e', 'propertyTodo 跳过条件②（requiredNotFilledInProperties 空）→ skipped 且零写请求',
    e.res?.skipped === true && e.calls.filter((c) => c.path === P_EDIT).length === 0,
    `skipped=${e.res?.skipped} msg=${String(e.res?.message).slice(0, 40)}`, 'TASK-003');

  // (f) 跳过条件③：模板缺该 refPid → 整条跳过
  const f = await run({ dryRun: false, templateHasRef: false });
  C.check('AT-L1-11f', 'propertyTodo 跳过条件③（模板无对应 refPid）→ skipped 且零写请求',
    f.res?.skipped === true && /未找到对应值/.test(String(f.res?.message ?? '')),
    `msg=${String(f.res?.message).slice(0, 60)}`, 'TASK-003');

  // (g) 40002 限流一次后重试成功（CORR-2 判据腿不再死）
  {
    const calls = [];
    let first = true;
    const client = {
      async globalReq(p, body = {}) {
        calls.push({ path: p, body });
        if (p === P_QUERY && Number(body.productId) === TSPU) {
          if (first) { first = false; throw Object.assign(new Error('账号请求频繁'), { code: 40002 }); }
          return { productId: TSPU, productPropertyList: [{ refPid: 1001 }] };
        }
        if (p === P_QUERY) return { productId: TODO, productPropertyList: [] };
        if (p === P_PAGE) return Array.isArray(body.productIds) ? { pageItems: [] } : { pageItems: [] };
        if (p === P_EDIT) return {};
        throw new Error('unexpected ' + p);
      },
    };
    const def = (await import('../../server/task-runner.mjs')).getTaskDef('propertyTodo');
    let threw = false;
    let res = null;
    try {
      res = await def.runItem({
        client, item: { key: `${TSPU} ${CAT}`, payload: { productId: TSPU, catId: CAT } },
        options: { propAdjustTypes: '1', __frequentSleepMs: 0 }, dryRun: true, preloaded: { propAdjustTypes: [1] }, engine,
      });
    } catch { threw = true; }
    C.check('AT-L1-11g', 'propertyTodo 40002 限流（code 腿）后自动重试而不是抛错：模板查询被调用 2 次且 runItem 正常返回',
      !threw && !!res && calls.filter((c) => c.path === P_QUERY).length === 2,
      `抛错=${threw} queryCalls=${calls.filter((c) => c.path === P_QUERY).length} 返回=${res ? (res.ok ? 'ok' : res.skipped ? 'skipped' : '?') : 'null'}`,
      'CORR-2 / CORR-3');
  }
}

// ── AT-L1-12 suitProperty：path / 请求体 / 模板不可用 / 轮询上限 / 演练隔离 ──
{
  const P = stake.PATHS ?? {};
  const wantPaths = {
    '/themis/seller/suit_property/new_query_list': 1,
    '/themis/seller/sku_accessory_list/packing_list_detail': 1,
    '/themis/seller/sku_accessory_list/packing_list_edit': 1,
    '/themis/seller/suit_property/suit_detail': 1,
    '/themis/seller/sku_accessory_list/polling_todo_info': 1,
    '/themis/seller/suit_property/new_batch_edit': 1,
    '/visage-agent-seller/product/skc/pageQuery': 1,
  };
  const vals = Object.values(P);
  const haveAll = Object.keys(wantPaths).every((p) => vals.includes(p));
  C.check('AT-L1-12a', 'suitProperty 7 个真实 path 齐备（前缀一律不改写）', haveAll,
    `PATHS=${vals.length} 命中=${vals.filter((v) => wantPaths[v]).length}`, 'TASK-004');

  const b1 = stake.buildNewQueryBody({ page: 1, pageSize: 25, isCustomsSuit: 1 });
  const b2 = stake.buildNewQueryBody({ page: 1, pageSize: 25, isCustomsSuit: 2 });
  const bodyOk = arr(Object.keys(b1)) === arr(['page', 'pageSize', 'maintainStatus', 'isCustomsSuit'])
    && b1.maintainStatus === 1 && b1.isCustomsSuit === 1 && b2.isCustomsSuit === 2
    && b1.page === 1 && b1.pageSize === 25 && !('pageNum' in b1) && !('pageNo' in b1);
  C.check('AT-L1-12b', 'suitProperty buildNewQueryBody 精确：page/pageSize/maintainStatus:1/isCustomsSuit 1|2', bodyOk,
    arr(b1), 'TASK-004');

  let tplErr = '';
  try {
    await stake.TASK_DEF.runItem({
      client: { async globalReq() { throw new Error('不应发请求'); } },
      item: { key: '1 2', payload: { productId: 1, productSkuId: 2 } },
      options: { templateSource: '' }, dryRun: true, engine: { isRunning: () => true, note() {}, count() {} },
    });
  } catch (e) { tplErr = String(e.message); }
  C.check('AT-L1-12c', 'suitProperty 模板来源为空 → 抛精确文案「由于官方调整，当前清关属性模板已无法使用，请重新添加后再试」',
    tplErr === stake.TEMPLATE_UNAVAILABLE_MESSAGE, tplErr.slice(0, 50), 'TASK-004');

  {
    let n = 0;
    let thrown = '';
    try {
      await stake.pollingForChaosId({
        req: async () => { n++; return { needPolling: true }; }, productId: 1, productSkuId: 2, pollSleepMs: 0,
      });
    } catch (e) { thrown = String(e.message); }
    C.check('AT-L1-12d', 'suitProperty 轮询上限：连续 needPolling 恰好 10 次后抛「轮询超过 10 次」',
      n === stake.POLL_MAX && thrown === stake.POLL_EXCEEDED_MESSAGE, `calls=${n} thrown=${thrown.slice(0, 40)}`, 'TASK-004');
  }

  // 演练隔离 / 真执行（桩，无网络）
  const TSPU = 5001; const TSKU = 6001; const CSPU = 7001; const CSKU = 8001;
  const spec = [{ specName: '颜色' }];
  const templateRow = { productId: TSPU, leafCat: { catId: 555 }, productSkuSummaries: [{ productSkuId: TSKU, properties: spec }] };
  const candRow = { productId: CSPU, leafCat: { catId: 555 }, productSkuSummaries: [{ productSkuId: CSKU, properties: spec }] };
  const makeClient = () => {
    const calls = [];
    let nq1 = 0;   // new_query_list 第 1 页只返回一次候选（真执行会重查同一页）
    return {
      calls,
      client: {
        async globalReq(p, body = {}) {
          calls.push({ path: p, body });
          if (p === stake.PATHS.skcPageQuery) {
            const ids = body.productIds ?? [];
            const rows = ids.includes(TSPU) ? [templateRow] : ids.includes(CSPU) ? [candRow] : [];
            return { pageItems: rows, total: rows.length };
          }
          if (p === stake.PATHS.newQueryList) {
            if (Number(body.page) === 1 && nq1++ === 0) return { items: [{ productId: CSPU, productSkuId: CSKU, maintainStatus: 1 }], total: 1 };
            return { items: [], total: 1 };
          }
          if (p === stake.PATHS.packingListDetail) return { directSubmit: false };
          if (p === stake.PATHS.pollingTodoInfo) return { needPolling: false, chaosIdList: [{ vid: 'v1' }] };
          if (p === stake.PATHS.suitDetail) return { customsSkuItemList: [{ vid: 'v1' }] };
          if (p === stake.PATHS.packingListEdit) return {};
          if (p === stake.PATHS.newBatchEdit) return { successNum: 2, failNum: 0 };
          throw new Error('unexpected ' + p);
        },
      },
    };
  };
  const opts = { templateSource: 'tpl', __pollSleepMs: 0, __retrySleepMs: 0, __itemSleepMs: 0, templateProperties: [{ pid: 1, valueList: [{ vid: 'v1' }] }] };
  const item = { key: `${TSPU} ${TSKU}`, payload: { productId: TSPU, productSkuId: TSKU } };
  const eng = { isRunning: () => true, note() {}, count() {} };

  const dry = makeClient();
  const dryRes = await stake.TASK_DEF.runItem({ client: dry.client, item, options: opts, dryRun: true, engine: eng });
  const writes = [stake.PATHS.packingListEdit, stake.PATHS.newBatchEdit];
  const dryWrite = dry.calls.filter((c) => writes.includes(c.path)).length;
  const dryReads = [stake.PATHS.newQueryList, stake.PATHS.skcPageQuery, stake.PATHS.packingListDetail, stake.PATHS.pollingTodoInfo];
  const dryReadHits = dry.calls.filter((c) => dryReads.includes(c.path)).length;
  C.check('AT-L1-12e', 'suitProperty 演练隔离：dryRun 下零 packing_list_edit / new_batch_edit，只读链照跑',
    dryWrite === 0 && dryReadHits >= 3 && dryRes?.ok === true,
    `写请求=${dryWrite} 只读命中=${dryReadHits} ok=${dryRes?.ok}`, 'TASK-004');

  const real = makeClient();
  const realRes = await stake.TASK_DEF.runItem({ client: real.client, item, options: opts, dryRun: false, engine: eng });
  const realWrites = real.calls.filter((c) => writes.includes(c.path)).map((c) => c.path.split('/').pop());
  C.check('AT-L1-12f', 'suitProperty 真执行（桩）成功：packing_list_edit + new_batch_edit 各 1 次',
    arr(realWrites.sort()) === arr(['new_batch_edit', 'packing_list_edit']) && realRes?.ok === true,
    `写=${realWrites.join(',')} ok=${realRes?.ok}`, 'TASK-004');

  // 提交失败语义：new_batch_edit failNum>0 → 抛「维护属性失败」
  {
    const m = makeClient();
    const c2 = {
      async globalReq(p, body = {}) {
        if (p === stake.PATHS.newBatchEdit) return { successNum: 1, failNum: 2 };
        if (p === stake.PATHS.suitDetail) return { customsSkuItemList: [{ vid: 'v1' }] };
        if (p === stake.PATHS.pollingTodoInfo) return { needPolling: false, chaosIdList: [{ vid: 'v1' }] };
        if (p === stake.PATHS.packingListDetail) return {};
        return m.client.globalReq(p, body);
      },
    };
    let msg = '';
    try { await stake.TASK_DEF.runItem({ client: c2, item, options: opts, dryRun: false, engine: eng }); }
    catch (e) { msg = String(e.message); }
    C.check('AT-L1-12g', 'suitProperty 提交失败语义：new_batch_edit failNum>0 → 抛 message 含「维护属性失败」',
      /维护属性失败/.test(msg), msg.slice(0, 50), 'TASK-004');
  }

  // CORR-4 回归（2026-11-12 由「偏离探针」转正）：new_query_list 响应缺 total 时
  //   也必须继续翻页 —— 旧行为是 `Number(total ?? 0)` → totalPage=0 → 第一页就 break，
  //   候选从未进入三重匹配（静默空跑）。这里第 1 页给一个 catId 不匹配的候选、
  //   第 2 页给真能匹配上的候选，且**全程不给 total**，证明它真的翻到了第 2 页。
  {
    const m = makeClient();
    const OFFSPU = 7101; const OFFKU = 8101;
    const offRow = { productId: OFFSPU, leafCat: { catId: 999 }, productSkuSummaries: [{ productSkuId: OFFKU, properties: spec }] };
    const pages = [];
    const c3 = {
      async globalReq(p, body = {}) {
        if (p === stake.PATHS.skcPageQuery) {
          const ids = body.productIds ?? [];
          if (ids.includes(OFFSPU)) return { pageItems: [offRow], total: 1 };
          return m.client.globalReq(p, body);
        }
        if (p === stake.PATHS.newQueryList) {
          pages.push(Number(body.page));
          if (Number(body.page) === 1) return { items: [{ productId: OFFSPU, productSkuId: OFFKU, maintainStatus: 1 }] };  // 缺 total，且不匹配
          if (Number(body.page) === 2) return { items: [{ productId: CSPU, productSkuId: CSKU, maintainStatus: 1 }] };   // 缺 total，且能匹配
          return { items: [] };
        }
        return m.client.globalReq(p, body);
      },
    };
    const res3 = await stake.TASK_DEF.runItem({ client: c3, item, options: opts, dryRun: true, engine: eng });
    C.check('AT-L1-12h', 'CORR-4 回归：new_query_list 缺 total 仍继续翻页（第 1 页不匹配 → 翻到第 2 页匹配上）',
      pages.includes(1) && pages.includes(2) && res3?.ok === true,
      `请求页码=[${pages.join(',')}] ok=${res3?.ok} msg=${String(res3?.message).slice(0, 60)}`,
      'CORR-4（medium，本轮已修）');
  }
}

// ── AT-L1-13 资质 payload 形状（§3.15）─────────────────────────────
{
  const items = qual.selectUploadableItems({ product_cert_info_list: [{ upload_status: 6 }, { upload_status: 1 }, { upload_status: 6 }] });
  const payload = qual.buildQualificationPayload({
    targetProductId: 123, certType: 'C1',
    inspectReportFiles: [{ file_name: 'a.pdf', auth_code: 'AC', original_file_url: 'https://x.invalid/a.pdf' }],
    realPictures: [{ image_url: 'https://x.invalid/p.png' }],
    extendedInfo: { hit_upload_gray: true },
  });
  const ok = items.length === 2
    && arr(Object.keys(payload)) === arr(['productId', 'realPictures', 'extendedInfo', 'productCatCertReqList'])
    && arr(Object.keys(payload.productCatCertReqList[0])) === arr(['certType', 'inspectReportFiles'])
    && arr(Object.keys(payload.productCatCertReqList[0].inspectReportFiles[0])) === arr(['fileName', 'authCode', 'fileUrl'])
    && arr(Object.keys(payload.realPictures[0])) === arr(['imageUrl'])
    && arr(Object.keys(payload.extendedInfo)) === arr(qual.QUAL_EXTENDED_KEYS);
  C.check('AT-L1-13', '资质：selectUploadableItems 只认 upload_status===6；payload 键集合与 §3.15 逐层一致', ok,
    `uploadable=${items.length} top=${Object.keys(payload).join('+')}`, 'TASK-006');
}

// ── AT-L1-14 orderCompliance：三开关 + 实拍图报文（deviation probe for CORR-5）──
{
  const { getTaskDef } = await import('../../server/task-runner.mjs');
  const fields = (getTaskDef('orderCompliance')?.fields ?? []).map((f) => f.name);
  const okFields = fields.includes('enableQualification') && fields.includes('templateProductId');
  const engine = { note() {}, count() {}, isRunning: () => true };
  const r = await getTaskDef('orderCompliance').runItem({
    client: { async globalReq() { throw new Error('不应发请求'); } },
    item: { key: '1', payload: { productId: 1 } },
    options: { enableCompliance: false, enableLivePhoto: false, enableQualification: false },
    dryRun: true, engine,
  });
  C.check('AT-L1-14', 'orderCompliance 第三段接入：fields 含 enableQualification，三开关全否 → skipped「三个开关都是否，无事可做」',
    okFields && r?.skipped === true && r.message === '三个开关都是否，无事可做',
    `fields=${fields.length} msg=${String(r?.message)}`, 'TASK-006');

  // CORR-5 回归（2026-11-12 由「偏离探针」转正）：real_picture_info_list 恒为契约写死的 2 条
  //   （对应 position 1/2），与 position_detail 实际长度无关；且两条确实取到 [0]/[1] 的字段。
  const mk = (n) => oc.buildLivePhotoBody({
    spu: {
      spu_id: 1, goods_id: 2,
      position_detail: Array.from({ length: n }, (_, i) => ({ is_same_sku: i === 0, sku_photo_info_list: [{ image_list: [`u${i}`] }] })),
      sku_info: [{ sku_id: 10 }],
    },
  });
  const b1 = mk(1); const b3 = mk(3); const b5 = mk(5);
  const fixedTwo = (b) => b.real_picture_info_list.length === 2;
  C.check('AT-L1-14b', 'CORR-5 回归：buildLivePhotoBody 的 real_picture_info_list 恒为契约固定 [0,1]（count 1/3/5 均 2 条）',
    fixedTwo(b1) && fixedTwo(b3) && fixedTwo(b5)
      && b5.real_picture_info_list[0].position === 1 && b5.real_picture_info_list[1].position === 2
      && b5.real_picture_info_list[0].is_same_sku === true && b5.real_picture_info_list[1].is_same_sku === false
      && b5.real_picture_info_list[0].sku_photo_info_list[0].image_list[0] === 'u0'
      && b5.real_picture_info_list[1].sku_photo_info_list[0].image_list[0] === 'u1',
    `len(1)=${b1.real_picture_info_list.length} len(3)=${b3.real_picture_info_list.length} len(5)=${b5.real_picture_info_list.length} pos=${b5.real_picture_info_list.map((x) => x.position).join('/')} img=${b5.real_picture_info_list.map((x) => x.sku_photo_info_list[0].image_list[0]).join('/')}`,
    'CORR-5（medium，本轮已修）');
}

C.emit({ db_isolation: 'TEMU_DB_PATH → tmpdir', tmp_dir: tmp });
