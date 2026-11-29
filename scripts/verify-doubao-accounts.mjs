#!/usr/bin/env node
/**
 * 豆包多账号（server/doubao-web.mjs 的账号层）· 确定性验证
 *
 *   node scripts/verify-doubao-accounts.mjs
 *
 * 为什么单独守：多账号改造把一个「全局单例」拆成了「每账号一份」，最容易出的两类错——
 *   ① 向后兼容断了：旧调用（不传 account）不再落到第一个账号 → cutout/pattern-swap 全挂；
 *   ② 两个账号共用同一 profile/端口 → 第二个 Chromium 复用第一个的进程，
 *      「看着开了两个窗口其实是一个」，并发收益直接归零且极难察觉。
 * 这两类运行时都是「看起来正常」，所以用确定性断言钉住。
 *
 * 全程不碰真实窗口、不读写真实配置（CUTOUT_DOUBAO_ACCOUNTS 指到临时文件）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-accounts-verify-'));
const ACC_FILE = path.join(TMP, 'accounts.json');
process.env.CUTOUT_DOUBAO_ACCOUNTS = ACC_FILE;
// 本脚本只验证账号解析与锁的时序，**不发任何 CDP 请求**，所以不设端口覆盖 ——
// 设了会把默认值（9225/9226）一起改掉，断言默认值就失去意义。
delete process.env.DOUBAO_CDP_PORT;
delete process.env.DOUBAO_CDP_PORT_2;

const dw = await import('../server/doubao-web.mjs');

let bad = 0;
function assertOk(label, cond, extra = '') {
  const ok = !!cond;
  if (!ok) bad++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !extra ? '' : '  → ' + extra}`);
}

/* ── T1 默认两个账号，且 profile/端口都不同 ────────────────────── */
console.log('\n=== T1 默认账号 ===');
{
  dw.resetDoubaoAccounts();
  const list = dw.listDoubaoAccounts();
  assertOk('默认两个账号', list.length === 2, JSON.stringify(list.map((a) => a.id)));
  assertOk('acc1 端口 9225（保持原值）', list[0].port === 9225, String(list[0].port));
  assertOk('acc2 端口 9226', list[1].port === 9226, String(list[1].port));
  assertOk('acc1 profile 以 doubao 结尾', /doubao$/.test(list[0].profile), list[0].profile);
  assertOk('acc2 profile 以 doubao2 结尾', /doubao2$/.test(list[1].profile), list[1].profile);
  // 这条是并发的命门：共用 profile 时第二个 Chrome 会复用第一个进程
  assertOk('两个账号 profile 不同（否则第二个窗口只是个空想）', list[0].profile !== list[1].profile);
  assertOk('两个账号端口不同', list[0].port !== list[1].port);
}

/* ── T2 向后兼容：不传 account 落到第一个 ──────────────────────── */
console.log('\n=== T2 向后兼容（旧调用零改动） ===');
{
  assertOk('resolveDoubaoAccount() → acc1', dw.resolveDoubaoAccount().id === 'acc1');
  assertOk('resolveDoubaoAccount(null) → acc1', dw.resolveDoubaoAccount(null).id === 'acc1');
  assertOk('resolveDoubaoAccount("") → acc1', dw.resolveDoubaoAccount('').id === 'acc1');
  assertOk('resolveDoubaoAccount("acc2") → acc2', dw.resolveDoubaoAccount('acc2').id === 'acc2');
  assertOk('按端口解析 "9226" → acc2', dw.resolveDoubaoAccount('9226').id === 'acc2');
  // 未知账号不能静默落到第一个：那会让「指定了账号2」的任务悄悄跑在账号1上
  let threw = false;
  try { dw.resolveDoubaoAccount('nonexistent'); } catch { threw = true; }
  assertOk('未知账号 → 抛错（不静默落到 acc1）', threw);
  // 旧导出还在，老引用不会 import 失败
  assertOk('DOUBAO_PORT 仍是 acc1 的端口', dw.DOUBAO_PORT === 9225, String(dw.DOUBAO_PORT));
  assertOk('DOUBAO_PROFILE 仍是 acc1 的 profile', /doubao$/.test(dw.DOUBAO_PROFILE), dw.DOUBAO_PROFILE);
}

/* ── T3 端口冲突自动错开 ───────────────────────────────────────── */
console.log('\n=== T3 端口冲突 ===');
{
  fs.writeFileSync(ACC_FILE, JSON.stringify([
    { id: 'a', label: 'A', profile: path.join(TMP, 'p1'), port: 9300 },
    { id: 'b', label: 'B', profile: path.join(TMP, 'p2'), port: 9300 },
  ]));
  dw.resetDoubaoAccounts();
  const list = dw.listDoubaoAccounts();
  assertOk('两个账号配同端口 → 自动错开', list[0].port !== list[1].port, JSON.stringify(list.map((a) => a.port)));
}

/* ── T4 坏配置回默认（不能把服务打挂） ─────────────────────────── */
console.log('\n=== T4 坏配置 ===');
{
  fs.writeFileSync(ACC_FILE, '{ this is not json');
  dw.resetDoubaoAccounts();
  assertOk('坏 JSON → 回默认两个账号', dw.listDoubaoAccounts().length === 2);
  fs.writeFileSync(ACC_FILE, '[]');
  dw.resetDoubaoAccounts();
  assertOk('空数组 → 回默认两个账号', dw.listDoubaoAccounts().length === 2);
  fs.writeFileSync(ACC_FILE, JSON.stringify([{ id: 'only', port: 'abc' }]));
  dw.resetDoubaoAccounts();
  const one = dw.listDoubaoAccounts();
  assertOk('单条 + 端口非法 → 退回默认端口', one.length === 1 && one[0].port === 9225, JSON.stringify(one));
}

/* ── T5 每账号状态隔离（锁与 host 缓存不串） ───────────────────── */
console.log('\n=== T5 每账号状态隔离 ===');
{
  // T4 把配置改成了只剩 only 账号，这里先恢复默认两个（删文件 + 清缓存）
  fs.rmSync(ACC_FILE, { force: true });
  dw.resetDoubaoAccounts();
  // 两个账号各跑一段任务，并发执行；若共用一条锁链，第二个会等第一个结束
  const order = [];
  await Promise.all([
    dw.withDoubaoLock(async () => { order.push('a-start'); await new Promise((r) => setTimeout(r, 200)); order.push('a-end'); }, { account: 'acc1' }),
    dw.withDoubaoLock(async () => { order.push('b-start'); await new Promise((r) => setTimeout(r, 10)); order.push('b-end'); }, { account: 'acc2' }),
  ]);
  // 独立锁：b 不必等 a 跑完 → b-start 出现在 a-end 之前
  assertOk('两账号的锁互相不阻塞（b 不等 a）',
    order.indexOf('b-start') < order.indexOf('a-end'), order.join(' → '));

  // 同账号内仍然串行：第二个必须等第一个结束
  const seq = [];
  await Promise.all([
    dw.withDoubaoLock(async () => { seq.push('x-start'); await new Promise((r) => setTimeout(r, 120)); seq.push('x-end'); }, { account: 'acc1' }),
    dw.withDoubaoLock(async () => { seq.push('y-start'); seq.push('y-end'); }, { account: 'acc1' }),
  ]);
  assertOk('同账号内仍然串行（y 在 x-end 之后）',
    seq.indexOf('y-start') > seq.indexOf('x-end'), seq.join(' → '));
}

/* ── 收尾 ──────────────────────────────────────────────────────── */
try {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录已清理）`);
} catch (e) {
  console.log(`\n${bad === 0 ? '全部验证通过' : '验证失败：' + bad + ' 项'}（临时目录有残留：${e.code || e.message}）`);
}
process.exit(bad === 0 ? 0 : 1);
