/**
 * 限流状态文件的健壮性验证（server/throttle.mjs）
 *
 * 为什么要有：这个模块唯一的目的就是避免触发 Temu 风控（pageSn 10009）；而它原先的状态读写
 * 在两处会**静默失效**（审查 RV-004/RV-006）：
 *   ① 文件损坏 → `catch {}` → 返回空状态：30 分钟冷却 + 6 次/小时配额**一起清零且零告警**；
 *   ② 直接覆盖写 → 崩在半路留下半截 JSON，下一次读正好撞上 ①。
 * 另外「最近一次采集」原先取 `history[history.length - 1]`，时钟回拨/手改文件后末位不是最大值。
 *
 * 手法：在**独立临时 cwd** 里跑（throttle 的 DATA_DIR = `path.resolve('data')`，相对 cwd），
 * 因此**不碰**仓库里的真实 `data/collect-throttle.json`；无需起服务、不联网。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const MOD = path.join(ROOT, 'server', 'throttle.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'throttle-verify-'));
process.chdir(tmp);

const checks = [];
const check = (name, actual, expected) => {
  checks.push({ name, actual, expected, ok: JSON.stringify(actual) === JSON.stringify(expected) });
};
const checkTrue = (name, ok, note) => {
  checks.push({ name, actual: ok ? 'ok' : `不成立${note ? '(' + note + ')' : ''}`, expected: 'ok', ok: !!ok });
};
const fmt = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

try {
  const t = await import('file://' + MOD.replace(/\\/g, '/'));
  const STATE = path.join(tmp, 'data', 'collect-throttle.json');
  const readState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
  const writeState = (o) => {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify(o));
  };
  const throwsWith = (fn) => {
    try { fn(); return null; } catch (e) { return e; }
  };

  // ── ① 无文件 = 空状态，允许采集 ───────────────────────────────
  check('empty.allowed', t.checkThrottle().allowed, true);

  // ── ② 记账写成合法 JSON（原子写的产物）且无 .tmp 残留 ──────────
  t.recordCollect();
  check('record.fileExists', fs.existsSync(STATE), true);
  checkTrue('record.validJson', !!throwsWith(() => readState()) === false, 'JSON.parse 失败');
  check('atomic.noTmpLeft', fs.existsSync(STATE + '.tmp'), false);

  // ── ③ 最小间隔真的生效（3 分钟）────────────────────────────────
  const c3 = t.checkThrottle();
  check('minInterval.blocked', c3.allowed, false);
  checkTrue('minInterval.reason', /3 分钟/.test(c3.reason ?? ''), c3.reason);

  // ── ④ 文件损坏 → **显式报错**（不再静默重置成空状态）────────────
  fs.writeFileSync(STATE, '{半截 JSON');
  const e1 = throwsWith(() => t.checkThrottle());
  check('corrupt.throws', !!e1, true);
  check('corrupt.code', e1?.code, 'THROTTLE_STATE_CORRUPT');
  checkTrue('corrupt.saysWhichFile', /collect-throttle\.json/.test(e1?.message ?? ''), e1?.message?.slice(0, 80));
  checkTrue('corrupt.saysHowToReset', /删掉/.test(e1?.message ?? ''), e1?.message?.slice(0, 120));
  checkTrue('corrupt.notSilentlyReset', readState !== undefined && fs.readFileSync(STATE, 'utf8') === '{半截 JSON', '损坏文件被改写');

  // ── ⑤ 结构不对也要报错（history 必须是数组）────────────────────
  writeState({ history: 'not-array' });
  check('badShape.code', throwsWith(() => t.checkThrottle())?.code, 'THROTTLE_STATE_CORRUPT');

  // ── ⑥ 脏元素被丢掉：非数字不飘进时间运算 ────────────────────────
  const now = Date.now();
  writeState({ history: [now - 60_000, 'x', null, 1e999, {}], bannedUntil: 'oops' });
  const st6 = t.throttleStatus();
  check('dirty.counted', [st6.lastHour, st6.lastDay], [1, 1]);
  check('dirty.bannedUntil', st6.bannedUntil, null);

  // ── ⑦ 末位不是最大值时，「最近一次」按**最大值**判 ──────────────
  //    末位 4 分钟前（若按末位会放行），首位 10 秒前（按最大值应拦）
  writeState({ history: [now - 10_000, now - 4 * 60_000], bannedUntil: 0 });
  const c7 = t.checkThrottle();
  check('maxNotLast.blocked', c7.allowed, false);
  checkTrue('maxNotLast.waitFromMax', c7.waitMs > 2 * 60_000, String(c7.waitMs));

  // ── ⑧ 冷却与手动解锁 ─────────────────────────────────────────
  t.markBanned();
  check('ban.blocked', t.checkThrottle().allowed, false);
  checkTrue('ban.untilSet', !!t.throttleStatus().bannedUntil, 'bannedUntil 应为 ISO 串');
  t.clearBan();
  check('ban.cleared', t.throttleStatus().bannedUntil, null);

  // ── ⑨ 每小时的等待时长按窗口内**最早**那次算（同口径）──────────
  const hour = 60 * 60 * 1000;
  // 造 6 次、全部在一小时内：最早上一次是 50 分钟前 → 还需约 10 分钟
  writeState({
    history: [now - 50 * 60_000, now - 40 * 60_000, now - 30 * 60_000, now - 20 * 60_000, now - 10 * 60_000, now - 5 * 60_000],
    bannedUntil: 0,
  });
  const c9 = t.checkThrottle();
  check('perHour.blocked', c9.allowed, false);
  checkTrue('perHour.waitFromEarliest', c9.waitMs > 9 * 60_000 && c9.waitMs <= 10 * 60_000 + 1000, String(c9.waitMs));
} finally {
  process.chdir(ROOT);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录清不掉不致命 */ }
}

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ` ${fmt(c.actual)} != ${fmt(c.expected)}`}`);
console.log(failed.length === 0
  ? `限流状态：${checks.length}/${checks.length} 一致`
  : `限流状态：${checks.length - failed.length}/${checks.length} 不一致`);
process.exitCode = failed.length === 0 ? 0 : 1;
