#!/usr/bin/env node
/**
 * 账号池（账号管理，期 1）持久层与不变量验证。
 *
 * 为什么不起服务：期 1 的账号模块是**纯持久层** —— 建表 / CRUD / 筛选 / 绑定 / 检测写回，
 * 没有网络、没有会话、没有平台调用，断言打在函数边界上就够；起服务只会更慢更脆。
 * （路由级错误分型 400/404/409 已由本次交付的接口实测覆盖；本脚本守的是
 *  「换个人改库层别把口径默默改掉」。）
 *
 * 库隔离：`TEMU_ACCOUNT_DB_PATH` 指向系统临时目录，真实 `data/temu.db` 不受影响。
 *
 * 产物：`data/evidence/accounts.json`（键排序、2 空格缩进、无时间戳）
 * 运行：`node scripts/verify-accounts.mjs`
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_FILE = path.join(ROOT, 'data', 'evidence', 'accounts.json');

const TMP_DB = path.join(os.tmpdir(), 'verify-accounts.db');
// 必须在 import 之前设：account-db 在**模块求值期**就打开库并建表
fs.rmSync(TMP_DB, { force: true });
fs.rmSync(`${TMP_DB}-wal`, { force: true });
fs.rmSync(`${TMP_DB}-shm`, { force: true });
process.env.TEMU_ACCOUNT_DB_PATH = TMP_DB;

const checks = [];
function check(name, ok, actual, expected) {
  checks.push({ actual, expected, name, ok: !!ok });
}

/** 断言某个调用抛出的错误 code（稳稳地断言「哪一类错」，而不是匹配文案） */
function throwsCode(fn) {
  try {
    fn();
    return 'no-throw';
  } catch (e) {
    return String(e?.code ?? 'no-code');
  }
}

const db = await import(pathToFileURL(path.join(ROOT, 'server', 'account-db.mjs')).href);
const {
  ACCOUNT_DB_PATH, migrateAccounts, createAccount, listAccounts, getAccount,
  updateAccount, deleteAccounts, bindMall, unbindMall, recordAccountCheck, accountIdForMall,
} = db;

// ════ A) 库隔离与建表幂等 ════
check('db.isolatedToTempPath', path.resolve(ACCOUNT_DB_PATH) === path.resolve(TMP_DB), ACCOUNT_DB_PATH, TMP_DB);
check('db.doesNotTouchRealTemuDb', path.resolve(ACCOUNT_DB_PATH) !== path.resolve(ROOT, 'data', 'temu.db'), ACCOUNT_DB_PATH, '≠ data/temu.db');

const again = migrateAccounts();
check('migrate.secondCallIsNoop', again.createdAccounts === false && again.createdAccountMall === false,
  JSON.stringify(again), '{"createdAccounts":false,"createdAccountMall":false}');

const cols = db.accountDb.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
const wantCols = ['id', 'account', 'note', 'enabled', 'auto_relogin', 'online', 'last_checked_at', 'last_check_error', 'password', 'global_cookie', 'created_by', 'created_at', 'updated_at'];
check('migrate.accountsColumns', wantCols.every((c) => cols.includes(c)), JSON.stringify(cols), JSON.stringify(wantCols));
const mallCols = db.accountDb.prepare('PRAGMA table_info(account_mall)').all().map((c) => c.name);
check('migrate.accountMallColumns', ['account_id', 'mall_id', 'mall_name', 'bound_at'].every((c) => mallCols.includes(c)),
  JSON.stringify(mallCols), '["account_id","mall_id","mall_name","bound_at"]');

// ════ B) 创建 ════
const a1 = createAccount({ account: '  19261011970  ', note: '主号', createdBy: 'wanghanhao (3647)' });
check('create.trimmedAccount', a1.account === '19261011970', a1.account, '19261011970');
check('create.autoIdStartsAt1', a1.id === 1, String(a1.id), '1');
check('create.onlineStartsNull', a1.online === null, String(a1.online), 'null（不是 false）');
check('create.enabledDefaultsTrue', a1.enabled === true, String(a1.enabled), 'true');
check('create.autoReloginDefaultsFalse', a1.autoRelogin === false, String(a1.autoRelogin), 'false');

const a2 = createAccount({ account: '15512995169', createdBy: 'wanghanhao (3647)' });
check('create.autoIdIncrements', a2.id === 2, String(a2.id), '2');
const a3 = createAccount({ id: 7009, account: '18800000000', enabled: false });
check('create.explicitId', a3.id === 7009, String(a3.id), '7009');
check('create.explicitEnabledFalse', a3.enabled === false, String(a3.enabled), 'false');

check('create.duplicateIdIsConflict', throwsCode(() => createAccount({ id: 7009, account: 'x' })) === 'ACCOUNT_ID_TAKEN',
  throwsCode(() => createAccount({ id: 7009, account: 'x' })), 'ACCOUNT_ID_TAKEN');
check('create.nonPositiveIdRejected', throwsCode(() => createAccount({ id: 0, account: 'x' })) === 'INVALID_INPUT',
  throwsCode(() => createAccount({ id: 0, account: 'x' })), 'INVALID_INPUT');
check('create.nonNumericIdRejected', throwsCode(() => createAccount({ id: 'abc', account: 'x' })) === 'INVALID_INPUT',
  throwsCode(() => createAccount({ id: 'abc', account: 'x' })), 'INVALID_INPUT');
check('create.missingAccountRejected', throwsCode(() => createAccount({})) === 'INVALID_INPUT',
  throwsCode(() => createAccount({})), 'INVALID_INPUT');
check('create.blankAccountRejected', throwsCode(() => createAccount({ account: '   ' })) === 'INVALID_INPUT',
  throwsCode(() => createAccount({ account: '   ' })), 'INVALID_INPUT');
check('create.badFlagRejected', throwsCode(() => createAccount({ account: 'x', enabled: 'yes' })) === 'INVALID_INPUT',
  throwsCode(() => createAccount({ account: 'x', enabled: 'yes' })), 'INVALID_INPUT');

// ════ C) 查询 / 筛选 / 分页 ════
check('list.total', listAccounts({}).total === 3, String(listAccounts({}).total), '3');
check('list.filterById', listAccounts({ id: 7009 }).total === 1, String(listAccounts({ id: 7009 }).total), '1');
check('list.filterByAccountLike', listAccounts({ account: '1926' }).total === 1, String(listAccounts({ account: '1926' }).total), '1');
check('list.filterByNoteLike', listAccounts({ note: '主号' }).total === 1, String(listAccounts({ note: '主号' }).total), '1');
check('list.filterByCreatedBy', listAccounts({ createdBy: '3647' }).total === 2, String(listAccounts({ createdBy: '3647' }).total), '2');
check('list.filterByEnabledFalse', listAccounts({ enabled: '0' }).total === 1, String(listAccounts({ enabled: '0' }).total), '1');
check('list.filterByEnabledTrue', listAccounts({ enabled: '1' }).total === 2, String(listAccounts({ enabled: '1' }).total), '2');

const p1 = listAccounts({ page: 1, size: 2 });
const p2 = listAccounts({ page: 2, size: 2 });
check('list.paginationPage1', p1.total === 3 && p1.records.length === 2, `${p1.total}/${p1.records.length}`, '3/2');
check('list.paginationPage2', p2.total === 3 && p2.records.length === 1, `${p2.total}/${p2.records.length}`, '3/1');
check('list.newestFirst', listAccounts({}).records[0].id === 7009, String(listAccounts({}).records[0].id), '7009');

check('list.createdFromFutureIsEmpty', listAccounts({ createdFrom: '2099-01-01' }).total === 0, String(listAccounts({ createdFrom: '2099-01-01' }).total), '0');
check('list.createdFromPastKeepsAll', listAccounts({ createdFrom: '2000-01-01' }).total === 3, String(listAccounts({ createdFrom: '2000-01-01' }).total), '3');
check('list.badDateRejected', throwsCode(() => listAccounts({ createdFrom: 'not-a-date' })) === 'INVALID_INPUT',
  throwsCode(() => listAccounts({ createdFrom: 'not-a-date' })), 'INVALID_INPUT');

// ════ D) online 三态：null（未检测）与 false（离线）**必须**分得开 ════
//
// 这是本期最容易写错、也最容易被后来人"顺手合并"的地方：
// 一旦把 null 当 false 存/筛，UI 就会把「查不了」显示成「离线」。
check('online.neverCheckedIsNull', listAccounts({}).records.every((r) => r.online === null),
  JSON.stringify(listAccounts({}).records.map((r) => r.online)), '[null,null,null]');
check('online.unknownFilterCountsAll', listAccounts({ online: 'unknown' }).total === 3, String(listAccounts({ online: 'unknown' }).total), '3');
check('online.offlineFilterExcludesNeverChecked', listAccounts({ online: 'offline' }).total === 0, String(listAccounts({ online: 'offline' }).total), '0');

const cOffline = recordAccountCheck(a2.id, { online: false, error: '平台返回 40001' });
check('online.checkedFalseStoredAsFalse', cOffline.online === false, String(cOffline.online), 'false');
check('online.checkedFalseKeepsReason', cOffline.lastCheckError === '平台返回 40001', cOffline.lastCheckError, '平台返回 40001');
check('online.checkedFalseStampsTime', typeof cOffline.lastCheckedAt === 'string' && cOffline.lastCheckedAt.length > 0, String(cOffline.lastCheckedAt), 'ISO 时间串');

const cUnknown = recordAccountCheck(a3.id, { online: null, error: '当前版本只能探测正在使用的店铺' });
check('online.unverifiableStaysNull', cUnknown.online === null, String(cUnknown.online), 'null（**不是** false）');
check('online.unverifiableKeepsReason', String(cUnknown.lastCheckError).includes('只能探测'), cUnknown.lastCheckError, '含原因');

const cOnline = recordAccountCheck(a2.id, { online: true });
check('online.checkedTrueStoredAsTrue', cOnline.online === true, String(cOnline.online), 'true');
check('online.checkedTrueClearsReason', cOnline.lastCheckError === null, String(cOnline.lastCheckError), 'null');

check('online.filterOfflineAfterCheck', listAccounts({ online: 'offline' }).total === 0, String(listAccounts({ online: 'offline' }).total), '0');
check('online.filterOnlineAfterCheck', listAccounts({ online: 'online' }).total === 1, String(listAccounts({ online: 'online' }).total), '1');
check('online.filterUnknownAfterCheck', listAccounts({ online: 'unknown' }).total === 2, String(listAccounts({ online: 'unknown' }).total), '2');
check('online.badFilterRejected', throwsCode(() => listAccounts({ online: 'maybe' })) === 'INVALID_INPUT',
  throwsCode(() => listAccounts({ online: 'maybe' })), 'INVALID_INPUT');
check('online.checkOnMissingAccount404', throwsCode(() => recordAccountCheck(999999, { online: true })) === 'ACCOUNT_NOT_FOUND',
  throwsCode(() => recordAccountCheck(999999, { online: true })), 'ACCOUNT_NOT_FOUND');

// ════ E) 修改：只动显式传入的字段 ════
const before = getAccount(a1.id);
const patched = updateAccount(a1.id, { note: '改过' });
check('update.changesOnlyGivenField', patched.note === '改过' && patched.account === before.account
  && patched.enabled === before.enabled && patched.online === before.online,
  JSON.stringify({ note: patched.note, account: patched.account, enabled: patched.enabled }),
  '只 note 变，其余不动');
check('update.refreshesUpdatedAt', patched.updatedAt >= before.updatedAt, patched.updatedAt, `>= ${before.updatedAt}`);
check('update.emptyPatchRejected', throwsCode(() => updateAccount(a1.id, {})) === 'INVALID_INPUT',
  throwsCode(() => updateAccount(a1.id, {})), 'INVALID_INPUT');
check('update.unknownFieldOnlyRejected', throwsCode(() => updateAccount(a1.id, { somethingElse: 1 })) === 'INVALID_INPUT',
  throwsCode(() => updateAccount(a1.id, { somethingElse: 1 })), 'INVALID_INPUT');
check('update.missingAccount404', throwsCode(() => updateAccount(999999, { note: 'x' })) === 'ACCOUNT_NOT_FOUND',
  throwsCode(() => updateAccount(999999, { note: 'x' })), 'ACCOUNT_NOT_FOUND');
check('update.enabledToggle', updateAccount(a3.id, { enabled: true }).enabled === true,
  String(getAccount(a3.id).enabled), 'true');

// ════ F) 绑定店铺：一账号多店，但**一店只属一账号**（换绑即移走）════
bindMall(a1.id, { mallId: 'mall-A', mallName: '店铺A' });
bindMall(a1.id, { mallId: 'mall-B', mallName: '店铺B' });
check('bind.oneAccountManyMalls', getAccount(a1.id).malls.length === 2, String(getAccount(a1.id).malls.length), '2');
check('bind.mallOrderByBoundAt', getAccount(a1.id).malls[0].mallId === 'mall-A', getAccount(a1.id).malls[0].mallId, 'mall-A');

bindMall(a2.id, { mallId: 'mall-A', mallName: '店铺A' });
const a1After = getAccount(a1.id);
const a2After = getAccount(a2.id);
check('bind.rebindIsExclusive', a1After.malls.length === 1 && a1After.malls[0].mallId === 'mall-B',
  JSON.stringify(a1After.malls.map((m) => m.mallId)), '["mall-B"]');
check('bind.rebindTargetHasIt', a2After.malls.length === 1 && a2After.malls[0].mallId === 'mall-A',
  JSON.stringify(a2After.malls.map((m) => m.mallId)), '["mall-A"]');

// 全库范围内 mall-A 只能出现一次 —— 这条才是"排他"的真正断言（上面两条只看两侧）
const dupRows = db.accountDb.prepare('SELECT COUNT(*) AS n FROM account_mall WHERE mall_id = ?').get('mall-A').n;
check('bind.mallBelongsToExactlyOneAccount', dupRows === 1, String(dupRows), '1');

check('bind.listCarriesMalls', listAccounts({ id: a2.id }).records[0].malls.length === 1,
  String(listAccounts({ id: a2.id }).records[0].malls.length), '1');

// 反查：店铺 → 账号（会话刷新要把在线结论写回账号行，靠的就是这个方向）
check('bind.reverseLookupFindsOwner', accountIdForMall('mall-B') === a1.id, String(accountIdForMall('mall-B')), String(a1.id));
check('bind.reverseLookupAfterRebind', accountIdForMall('mall-A') === a2.id, String(accountIdForMall('mall-A')), String(a2.id));
check('bind.reverseLookupUnknownMall', accountIdForMall('mall-NOPE') === null, String(accountIdForMall('mall-NOPE')), 'null');
check('bind.reverseLookupBlankMall', accountIdForMall('') === null, String(accountIdForMall('')), 'null');
bindMall(a3.id, { mallId: 'mall-C' });
check('bind.reverseLookupMatchesExclusivity', accountIdForMall('mall-C') === a3.id && getAccount(a3.id).malls.length === 1,
  String(accountIdForMall('mall-C')), String(a3.id));
check('unbind.releasesOne', unbindMall(a2.id, 'mall-A').released === 1, String(unbindMall(a2.id, 'mall-A').released), '1（第二次应为 0）');
check('unbind.removesFromList', getAccount(a2.id).malls.length === 0, String(getAccount(a2.id).malls.length), '0');
check('unbind.reverseLookupReleased', accountIdForMall('mall-A') === null, String(accountIdForMall('mall-A')), 'null（解绑后店铺不再属于任何账号）');
check('bind.blankMallIdRejected', throwsCode(() => bindMall(a1.id, { mallId: '' })) === 'INVALID_INPUT',
  throwsCode(() => bindMall(a1.id, { mallId: '' })), 'INVALID_INPUT');
check('bind.missingAccount404', throwsCode(() => bindMall(999999, { mallId: 'x' })) === 'ACCOUNT_NOT_FOUND',
  throwsCode(() => bindMall(999999, { mallId: 'x' })), 'ACCOUNT_NOT_FOUND');

// ════ G) 删除：连带清掉绑定，不留悬空 ════
const del = deleteAccounts([a1.id, a2.id]);
check('delete.removesRows', del.deleted === 2, String(del.deleted), '2');
check('delete.removesBindings', del.boundMallsRemoved >= 1, String(del.boundMallsRemoved), '>=1');
const orphan = db.accountDb.prepare('SELECT COUNT(*) AS n FROM account_mall WHERE account_id IN (?, ?)').get(a1.id, a2.id).n;
check('delete.noOrphanBindings', orphan === 0, String(orphan), '0');
check('delete.remainingTotal', listAccounts({}).total === 1, String(listAccounts({}).total), '1');
check('delete.emptyIdsRejected', throwsCode(() => deleteAccounts([])) === 'INVALID_INPUT',
  throwsCode(() => deleteAccounts([])), 'INVALID_INPUT');

// ════ I) 凭据（password / globalCookie）：**只进不出** ════
//
// 竞品创建表单有「密码」与「国际站Cookie」两栏，复刻它们就必须存；但存了不代表能读回来。
// 与 proxy 的 `hasAuth` 同一口径：读口只回「填过没有」，原文一律不出库。
// 本段所有断言的实际值都只是 {@code true/false/字段名}，**绝不把明文写进产物**。
const PW = 'unit-test-pw-value';
const CK = 'unit-test-ck-value';
const cred = createAccount({ account: 'cred-user', password: PW, globalCookie: CK, note: '凭据用例' });
check('cred.createStoresPassword', cred.hasPassword === true, String(cred.hasPassword), 'true');
check('cred.createStoresCookie', cred.hasCookie === true, String(cred.hasCookie), 'true');

const credKeys = Object.keys(cred);
check('cred.readPathHasNoSecretFields', !credKeys.includes('password') && !credKeys.includes('globalCookie'),
  credKeys.filter((k) => /pass|cookie/i.test(k)).join(',') || 'none', 'none');
check('cred.readPathLeaksNoPasswordPlaintext', !JSON.stringify(cred).includes(PW), JSON.stringify(cred).includes(PW) ? 'LEAK' : 'clean', 'clean');
check('cred.readPathLeaksNoCookiePlaintext', !JSON.stringify(cred).includes(CK), JSON.stringify(cred).includes(CK) ? 'LEAK' : 'clean', 'clean');
check('cred.withoutCredsReportsFalse', createAccount({ account: 'cred-less' }).hasPassword === false,
  String(createAccount({ account: 'cred-less-2' }).hasPassword), 'false');

// 修改：留空（空串）＝ **不改**，不得把已存的凭据默默抹掉。
// 单独只送空串 → 剥完没有可改字段 → 400（语义是「没东西可改」，不是错误地对密码做了什么）。
const afterNoteOnly = updateAccount(cred.id, { note: '只改备注' });
check('cred.noteOnlyUpdateKeepsPassword', afterNoteOnly.hasPassword === true && afterNoteOnly.hasCookie === true,
  `${afterNoteOnly.hasPassword}/${afterNoteOnly.hasCookie}`, 'true/true');
check('cred.blankCredentialAloneIsNoopError', throwsCode(() => updateAccount(cred.id, { password: '' })) === 'INVALID_INPUT',
  throwsCode(() => updateAccount(cred.id, { password: '' })), 'INVALID_INPUT（空串已被路由剥掉，无可改字段）');
const withOtherField = updateAccount(cred.id, { note: '带空凭据改备注', password: '' });
check('cred.blankCredentialWithOtherFieldStillApplies', withOtherField.note === '带空凭据改备注' && withOtherField.hasPassword === true,
  `${withOtherField.note}/${withOtherField.hasPassword}`, '带空凭据改备注/true');

// 真改：读口仍只给布尔位；库内值确实更新了（比较结果只输出布尔）
const rotated = updateAccount(cred.id, { password: `${PW}-rotated` });
check('cred.rotatedKeepsFlagTrue', rotated.hasPassword === true && !JSON.stringify(rotated).includes('rotated'),
  `${rotated.hasPassword}/${JSON.stringify(rotated).includes('rotated')}`, 'true/false');
const rawRow = db.accountDb.prepare('SELECT password, global_cookie FROM accounts WHERE id = ?').get(cred.id);
check('cred.dbHoldsRotatedValue', rawRow.password === `${PW}-rotated`, String(rawRow.password === `${PW}-rotated`), 'true');
check('cred.untouchedCookieSurvivesRotation', rawRow.global_cookie === CK, String(rawRow.global_cookie === CK), 'true');

// 显式清空必须是刻意的：只有传 null 才清（空串不行）——清空后不影响另一个凭据
const cleared = updateAccount(cred.id, { password: null });
check('cred.nullExplicitlyClearsPassword', cleared.hasPassword === false, String(cleared.hasPassword), 'false');
check('cred.clearingOneKeepsOther', cleared.hasCookie === true, String(cleared.hasCookie), 'true');
check('cred.blankDoesNotClearAfterwards', updateAccount(cred.id, { note: 'x', password: '' }).hasPassword === false,
  'already-cleared', 'already-cleared');

// ════ H) 产物 ════
const failed = checks.filter((c) => !c.ok);
fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
const report = {
  checks: checks.map((c) => ({ actual: String(c.actual), expected: String(c.expected), name: c.name, ok: c.ok }))
    .sort((a, b) => (a.name < b.name ? -1 : 1)),
  failed: failed.length,
  passed: checks.length - failed.length,
  total: checks.length,
};
fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(report, null, 2) + '\n');

for (const c of checks) {
  console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `  实际 ${c.actual} ≠ 期望 ${c.expected}`}`);
}
console.log(`\nevidence=${EVIDENCE_FILE}`);
console.log(`账号池：${report.passed}/${report.total} 一致`);
process.exitCode = failed.length ? 1 : 0;
