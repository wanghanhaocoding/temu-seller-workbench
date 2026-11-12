#!/usr/bin/env node
/**
 * L0 · 静态 / 不变量层（无引擎、无网络、无桩）
 *
 * 覆盖：注册表与目录计数、base URL 单一来源、AI 通道零残留、声明层队列语义（裁定B）、
 * fixture 闸门源码锚点（裁定A）、CORR-3 死判据清零、npm test 入口未被本套件改变、语法与安全边界。
 *
 * 运行：node scripts/autotest/l0-static.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ROOT, collector, grepCount, fileText, isolateDb } from './harness.mjs';

const tmp = isolateDb('l0');
const C = collector('L0');

// ── 注册表：import 副作用，必须在 TEMU_DB_PATH 之后 ──────────────────
const { listTaskTypes, getTaskDef } = await import('../../server/task-runner.mjs');
await import('../../server/tasks-all.mjs');

console.log('=== L0 静态 / 不变量 ===');

// AT-L0-01 注册表计数与状态分布（变更探测器）
//   2026-10-30 演进：publish 由占位转为真任务（克隆发布）；adsCreate / taotu 从任务中心下线。
//   2026-11-12 修正基线：实际是 20 个全 ready。旧值 19 是**写错的**（不是代码回归）——
//     tasks-all.mjs 是目录扫描（`*-task(s).mjs`），而初始提交 da08919 就已有
//     infringement-detect-task.mjs 同时注册 infringementDetection 与
//     collectProductInfringementDetection 两个，所以该断言自初始提交起一直红。
//   复核口径（任务集合变动时必须同步这一行）：
//     TEMU_DB_PATH=/tmp/x.db node -e "import('./server/tasks-all.mjs').then(async()=>console.log((await import('./server/task-runner.mjs')).listTaskTypes().length))"
{
  const t = listTaskTypes();
  const ready = t.filter((x) => x.interfaceStatus === 'ready');
  const todo = t.filter((x) => x.interfaceStatus !== 'ready');
  const ok = t.length === 20 && ready.length === 20 && todo.length === 0;
  C.check('AT-L0-01', '任务注册表：总数 20 = 20 ready + 0 占位', ok,
    `total=${t.length} ready=${ready.length} todo=${todo.map((x) => x.id).sort().join(',') || '(空)'}`,
    'TASK-008 / TASK-011');
}

// AT-L0-02 13 个不可闭环入口不在 ready 集；三桶可复算
//   2026-10-30：adsCreate / taotu 由占位下线→转入 neverRegistered（10→12），excluded 11→13。
{
  const ev = JSON.parse(fileText('data/evidence/contract-alignment.json'));
  const readyIds = new Set(listTaskTypes().filter((x) => x.interfaceStatus === 'ready').map((x) => x.id));
  const never = ev.neverRegistered.map((x) => x.id ?? x);
  const leaked = never.filter((id) => readyIds.has(id));
  const ok = ev.reachable.length === 16 && ev.excluded.length === 13
    && never.length === 12 && ev.placeholders.length === 0 && ev.promisedButReady.length === 1
    && leaked.length === 0;
  C.check('AT-L0-02', '13 个不可闭环入口（12 neverRegistered + 1 promisedButReady）均未进 ready 集',
    ok, `reachable=${ev.reachable.length} excluded=${ev.excluded.length} never=${never.length} placeholders=${ev.placeholders.length} leaked=${leaked.join(',') || 'none'}`,
    'TASK-011');
}

// AT-L0-03 base URL 单一来源：server/ 内除解析器外零 host 字面量（含注释）
{
  const cands = /agentseller\.temu\.com|seller\.kuajingmaihuo\.com|ads\.temu\.com|127\.0\.0\.1:8000/;
  const files = fs.readdirSync(path.join(ROOT, 'server')).filter((f) => f.endsWith('.mjs'));
  const hit = files.filter((f) => cands.test(fileText(`server/${f}`)));
  const ok = hit.length === 1 && hit[0] === 'temu-base-url.mjs';
  C.check('AT-L0-03', 'base URL 候选字面量只出现在 server/temu-base-url.mjs', ok,
    `命中文件=[${hit.join(',')}]`, 'TASK-001 / TASK-014');
}

// AT-L0-04 任务模块不含 base URL
{
  const files = fs.readdirSync(path.join(ROOT, 'server'))
    .filter((f) => /-task\.mjs$|-tasks\.mjs$/.test(f));
  const bad = files.filter((f) => /https:\/\//.test(fileText(`server/${f}`)));
  C.check('AT-L0-04', '任务模块（*-task.mjs / *-tasks.mjs）无 https:// 字面量', bad.length === 0,
    `违规=[${bad.join(',')}]`, 'TASK-001');
}

// AT-L0-05 AI 判定通道不照抄竞品服务端
//   2026-11-12 修正：原断言「ai-judge / infringement-detect 零 https:// 字面量」与 fbd7078
//   引入的**外部 VLM 判定通道**直接冲突 —— 该通道的设计就是「预置 stepfun / openai 的
//   baseUrl，可用 VLM_BASE_URL / data/ai-config.json 覆盖」（见 server/ai-judge.mjs 的
//   VLM_PRESETS 注释），把「出现 https://」当违规等于把正式特性判成 bug。
//   改成守它真正要守的两件事（比原 grep 更强，不是更松）：
//     ① 不许照抄竞品服务端：零 /temu/task_ai/ + 零竞品 host 字面量；
//     ② 预置 baseUrl 必须真的能被环境变量覆盖（行为断言，而不是数 https 个数）。
{
  const a = grepCount('server/ai-judge.mjs', /\/temu\/task_ai\//);
  const b = grepCount('server/infringement-detect-task.mjs', /\/temu\/task_ai\//);
  const rival = /taojinchuhai\.com|agentseller\.temu\.com|seller\.kuajingmaihuo\.com|ads\.temu\.com/;
  const c = grepCount('server/ai-judge.mjs', rival);
  const d = grepCount('server/infringement-detect-task.mjs', rival);

  let overrideOk = false;
  let overrideDetail = '';
  const oldBase = process.env.VLM_BASE_URL;
  try {
    process.env.VLM_BASE_URL = 'https://probe.invalid/v1';
    const { resolveVlmConfig } = await import('../../server/ai-judge.mjs');
    const cfg = resolveVlmConfig();
    overrideOk = cfg.baseUrl === 'https://probe.invalid/v1';
    overrideDetail = `VLM_BASE_URL 覆盖后 baseUrl=${cfg.baseUrl}`;
  } catch (e) {
    overrideDetail = '取配置异常：' + (e?.message ?? e);
  } finally {
    if (oldBase === undefined) delete process.env.VLM_BASE_URL; else process.env.VLM_BASE_URL = oldBase;
  }

  C.check('AT-L0-05', 'AI 判定通道：零 /temu/task_ai/ + 零竞品 host + 预置 baseUrl 可被 VLM_BASE_URL 覆盖',
    a + b + c + d === 0 && overrideOk,
    `task_ai=${a + b} 竞品host=${c + d} ${overrideDetail}`,
    'TASK-005');
}

// AT-L0-06 51–60 落侵权档这一实测差异被原样保留（可判别注释字面量）
{
  const ok = grepCount('server/ai-judge.mjs', /原样保持/) >= 1
    && grepCount('server/ai-judge.mjs', /实测行为差异/) >= 1;
  C.check('AT-L0-06', 'ai-judge 保留「原样保持 / 实测行为差异」注释（差异未被归一化）', ok,
    `原样保持=${grepCount('server/ai-judge.mjs', /原样保持/)} 实测行为差异=${grepCount('server/ai-judge.mjs', /实测行为差异/)}`,
    'TASK-005 / TASK-014');
}

// AT-L0-07 裁定B：**声明的**队列语义逐 def 对齐（只比声明值，不做生效层等价断言）
{
  const expect = {
    openJit: { c: 3, s: 5000, r: ['jitCount', 'jitFailCount', 'stockCount', 'stockFailCount'] },
    productPriceAdjust: { c: 3, s: 5000, r: ['confirmCount', 'confirmFailCount'] },
    nuclearPrice: { c: 1, s: 5000, r: ['acceptedCount', 'rejectCount', 'reductionCount', 'skipCount'] },
    closeJit: { c: 1, s: 5000, r: ['changePriceCount', 'changePriceFailCount', 'closeJitCount', 'closeJitFailCount'] },
    compliance: { c: 1, s: 5000, r: ['complianceTotal', 'livePhotoTotal', 'qualificationTotal'] },
    activityEnroll: { c: 1, s: 5000, r: null },
    activityLogout: { c: 1, s: 5000, r: null },
    appealProductRemoved: { c: 1, s: 5000, r: null },
    editExpectDelivery: { c: 1, s: 5000, r: null },
    propertyConfirm: { c: 1, s: 5000, r: null },
    offline: { c: 1, s: 5000, r: null },
    // 属性待办 / 套装属性：严格串行 + 固定 sleep 5000 + 契约无 reportData（不得自增）
    propertyTodo: { c: 1, s: 5000, r: null },
    suitProperty: { c: 1, s: 5000, r: null },
    // 两个侵权任务：concurrency 30（对齐 pLimit(30)）、不声明 sleepMs、reportData 三项
    infringementDetection: { c: 30, s: 0, r: ['normalNum', 'suspiciousNum', 'infringementNum'] },
    collectProductInfringementDetection: { c: 30, s: 0, r: ['normalNum', 'suspiciousNum', 'infringementNum'] },
  };
  const bad = [];
  for (const [id, exp] of Object.entries(expect)) {
    const d = getTaskDef(id);
    if (!d) { bad.push(`${id}:未注册`); continue; }
    const c = d.concurrency ?? 1;
    const s = d.sleepMs ?? 0;
    const r = d.reportData ? Object.keys(d.reportData).sort().join('+') : null;
    const wantR = exp.r ? [...exp.r].sort().join('+') : null;
    if (c !== exp.c) bad.push(`${id}:concurrency=${c}≠${exp.c}`);
    if (s !== exp.s) bad.push(`${id}:sleepMs=${s}≠${exp.s}`);
    if (r !== wantR) bad.push(`${id}:reportData=${r}≠${wantR}`);
  }
  // §5-C6 保真：productPriceAdjust 的统计字段只声明、不自增
  const ppaSelfInc = grepCount('server/price-tasks.mjs', /count\('confirm(Count|FailCount)'/);
  C.check('AT-L0-07', '声明的队列语义（concurrency/sleepMs/reportData）逐 def 与计划一致',
    bad.length === 0, bad.slice(0, 6).join(' | ') || '15 个 def 全一致', 'TASK-002 / 裁定B');
  C.check('AT-L0-07b', '§5-C6 保真：productPriceAdjust 统计字段只声明不自增', ppaSelfInc === 0,
    `自增调用=${ppaSelfInc}`, 'TASK-002 / TASK-014');
}

// AT-L0-08 裁定A 闸门源码锚点（共享 probeProvider + 两个 runItem 防御 + opt-in 常量 + 说明文件）
{
  const f = 'server/infringement-detect-task.mjs';
  const txt = fileText(f);
  const gateRe = /if \(!dryRun && provider === PROVIDER_FIXTURE && options\?\.\[ALLOW_FIXTURE_REAL_WRITE\] !== true\) \{/;
  const gates = (txt.match(/!dryRun && provider === PROVIDER_FIXTURE/g) ?? []).length;
  const beforeRuns = (txt.match(/async beforeRun\(\{ options, dryRun \}\)/g) ?? []).length;
  const ok = gates >= 3
    && beforeRuns === 2
    && gateRe.test(txt)
    && /export const ALLOW_FIXTURE_REAL_WRITE = 'allowFixtureRealWrite'/.test(txt)
    && /export const FIXTURE_NOTICE_FILE = 'FIXTURE-非真实AI判定-说明.txt'/.test(txt);
  C.check('AT-L0-08', '裁定A 闸门锚点：共享 probeProvider 判据 + 两个 runItem 防御判据 + opt-in/说明文件常量',
    ok, `闸门判据=${gates} beforeRun(dryRun)=${beforeRuns}`, '裁定A');
}

// AT-L0-09 两个侵权任务的 beforeRun 都**透传** dryRun（修掉 §2.9 原先 dryRun=undefined 的隐患）
{
  const txt = fileText('server/infringement-detect-task.mjs');
  const calls = (txt.match(/(?:const pre = await |return )probeProvider\(options, dryRun\)/g) ?? []).length;
  const noArg = /probeProvider\(options\)/.test(txt);
  C.check('AT-L0-09', '§2.8 与 §2.9 的 beforeRun 均以 probeProvider(options, dryRun) 传参（无漏传）',
    calls === 2 && !noArg, `实际调用=${calls} 漏传=${noArg}`, '裁定A / §2.9 修复');
}

// AT-L0-10 CORR-3：by-name 死判据清零 + 判据助手导出
{
  const f = 'server/property-todo-task.mjs';
  // 死判据的历史形态是可选链守卫 `e?.name !== ...`；helper 内的 `e.name === 'TemuAccountExpireError'` 是合法 name 腿
  const dead = grepCount(f, /e\?\.name/);
  const helpers = /export function isAccountExpireError/.test(fileText(f))
    && /export function isRequestFrequentError/.test(fileText(f));
  const nameLegs = grepCount(f, /e\.name === 'Tem[A-Za-z]*Error'/);
  C.check('AT-L0-10', 'CORR-3：propertyTodo 无 by-name 死判据，且有 name∥code∥message 三腿判据助手',
    dead === 0 && helpers && nameLegs === 2,
    `可选链死判据=${dead} helpers=${helpers} helper内name腿=${nameLegs}`, 'CORR-3');
}

// AT-L0-11 npm test 入口未被本套件改变
//   2026-11-12 修正：原断言把「自发现集合仍为 9 个」写成了魔数 —— 但 verify-all.mjs
//   自发现的是 scripts/verify-*.mjs **全集**（无需维护第二份清单），初始提交 da08919 时
//   磁盘上就已 12 个（现 19 个），所以那个 9 自建立起就不成立、断言从未绿过。
//   改回它真正的不变量（比魔数更能防回归）：
//     （a）--list 正常退出；（b）列出的集合与磁盘 verify-*.mjs 逐字相等；
//     （c）本套件目录里不得有任何文件命中 verify-*.mjs 命名（这套 business-test 不得
//         把自己塞进 npm test 的自发现集合）。
{
  const r = spawnSync(process.execPath, ['scripts/verify-all.mjs', '--list'], { cwd: ROOT, encoding: 'utf8' });
  const listed = (r.stdout ?? '').split('\n').map((s) => s.trim()).filter(Boolean).sort();
  const onDisk = fs.readdirSync(path.join(ROOT, 'scripts'))
    .filter((f) => /^verify-.*\.mjs$/.test(f) && f !== 'verify-all.mjs').sort();
  const mixedIn = fs.readdirSync(path.join(ROOT, 'scripts', 'autotest')).filter((f) => /^verify-.*\.mjs$/.test(f));
  C.check('AT-L0-11', 'npm test 自发现集合 = 磁盘 verify-*.mjs 全集，且本套件未混入其中',
    r.status === 0 && listed.length === onDisk.length && listed.join(',') === onDisk.join(',') && mixedIn.length === 0,
    `verify-all --list=${listed.length} on-disk=${onDisk.length} autotest混入=[${mixedIn.join(',')}] exit=${r.status}`,
    '硬约束：npm test 口径不被本套件改变');
}

// AT-L0-12 语法检查：本轮触及的源码 + 本套件
{
  const files = [
    'server/property-todo-task.mjs',
    'server/infringement-detect-task.mjs',
    'server/ai-judge.mjs',
    'server/task-runner.mjs',
    'scripts/autotest/harness.mjs',
    'scripts/autotest/l0-static.mjs',
    'scripts/autotest/l1-contract.mjs',
    'scripts/autotest/l2-business.mjs',
    'scripts/autotest/l3-flow.mjs',
    'scripts/autotest/run-all.mjs',
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));
  const bad = files.filter((f) => spawnSync(process.execPath, ['--check', f], { cwd: ROOT }).status !== 0);
  C.check('AT-L0-12', `node --check 通过（${files.length} 个文件）`, bad.length === 0,
    `失败=[${bad.join(',')}]`, 'TASK-013 风格');
}

// AT-L0-13 安全边界未因本步放宽
{
  const api = fileText('server/api-server.mjs');
  const allowed = (api.match(/ALLOWED_ORIGINS = new Set\(\[([\s\S]*?)\]\)/) ?? [])[1] ?? '';
  const origins = (allowed.match(/http:\/\//g) ?? []).length;
  const wildcard = /'Access-Control-Allow-Origin': '\*'/.test(api);
  const kinf = /nodeIntegration:\s*true|contextIsolation:\s*false|webSecurity:\s*false/.test(fileText('desktop/main.mjs'))
    || /nodeIntegration:\s*true|contextIsolation:\s*false|webSecurity:\s*false/.test(fileText('desktop/preload.mjs'));
  C.check('AT-L0-13', '安全边界未放宽：CORS 白名单 4 条 localhost、无通配符、Electron 未放宽',
    origins === 4 && !wildcard && !kinf, `origins=${origins} wildcard=${wildcard} electron放宽=${kinf}`,
    'TASK-016');
}

// tmp 目录不清（sqlite 句柄仍开着，Windows 上 unlink 会 EBUSY）；run-all 在子进程退出后自行清理
C.emit({ db_isolation: 'TEMU_DB_PATH → tmpdir', tmp_dir: tmp });
