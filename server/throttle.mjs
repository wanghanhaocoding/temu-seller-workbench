/**
 * 采集限流保护
 *
 * 目的：避免因短时间高频请求触发 Temu 风控（pageSn: 10009）
 *
 * 规则：
 *   - 两次采集之间至少间隔 3 分钟
 *   - 每小时最多 6 次
 *   - 每天最多 30 次
 *   - 检测到 pageSn: 10009 时，冷却 30 分钟
 */

import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve('data');
const STATE_FILE = path.join(DATA_DIR, 'collect-throttle.json');

const RULES = {
  minIntervalMs: 3 * 60 * 1000,      // 两次采集最小间隔 3 分钟
  perHour: 6,                         // 每小时最多 6 次
  perDay: 30,                         // 每天最多 30 次
  banCooldownMs: 30 * 60 * 1000,      // 触发风控后冷却 30 分钟
};

/**
 * 状态文件不可用时的显式错误（路由映射 409，原文透出）。
 * 用 409 而不是 500：这是「自己的状态需要人来处理」的冲突，不是服务端 bug。
 */
function stateUnusable(msg) {
  const e = new Error(msg);
  e.code = 'THROTTLE_STATE_CORRUPT';
  return e;
}

const RESET_HINT = '确认要重置就删掉该文件（会丢失「风控冷却中」与「最近 1 小时 / 24 小时的采集次数」记录）';

/**
 * 读限流状态。
 *
 * ⚠ 文件损坏**不静默重置**。这个模块唯一的目的就是避免触发 Temu 风控（pageSn 10009），
 * 而一次半截写/损坏后悄悄返回「无历史、无冷却」等于把 30 分钟冷却 + 6 次/小时配额一起清零，
 * 全程零告警 —— 原先就是这么写的（`catch {}` → 空状态）。改成显式报错：
 * 宁可让采集停下来等人处理，也不要在不知情的前提下拿满配额去打平台。
 */
function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { history: [], bannedUntil: 0 };
  const raw = fs.readFileSync(STATE_FILE, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw stateUnusable(`限流状态文件损坏，拒绝继续采集：${STATE_FILE} — ${e.message}；${RESET_HINT}`);
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.history)) {
    throw stateUnusable(`限流状态文件结构不对（history 必须是数组）：${STATE_FILE}；${RESET_HINT}`);
  }
  // 脏元素一律丢掉（宁可少记一次，不可让非数字飘进时间运算）
  return {
    history: parsed.history.filter((t) => typeof t === 'number' && Number.isFinite(t)),
    bannedUntil: Number.isFinite(parsed.bannedUntil) ? parsed.bannedUntil : 0,
  };
}

/**
 * 写限流状态：**原子写**（同目录临时文件 + rename）。
 *
 * 直接覆盖写一旦中途崩掉就留下半截 JSON，下次读正好撞上面那条损坏分支 —— 现在不会静默了，
 * 但会把采集直接卡住。rename 在同一卷上是原子的，用它把「半截文件」这个可能性去掉。
 *
 * 已知残余（未处理，不静默）：跨进程的 read-modify-write 仍可能丢一次更新（常驻 api-server 与
 * `npm run collect:check` / capture 脚本并发时）。有原子写兜住后最坏是**少记一次**，不会损坏文件。
 */
function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 只保留最近 2 天的记录
  const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1000;
  state.history = state.history.filter(t => t > cutoff);
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

/**
 * 检查是否允许采集
 * @returns {{ allowed: boolean, reason?: string, waitMs?: number }}
 */
export function checkThrottle() {
  const now = Date.now();
  const state = loadState();

  // 1. 风控冷却
  if (state.bannedUntil && now < state.bannedUntil) {
    return {
      allowed: false,
      reason: '风控冷却中',
      waitMs: state.bannedUntil - now,
    };
  }

  const history = state.history.filter(t => t <= now);

  // 2. 最小间隔：取**最大值**当作「最近一次」。
  //    不能拿 history[history.length-1] 当最近一次 —— 系统时钟回拨或手改文件后末位不一定是最大值，
  //    冷却判断会因此用错基准（该拦的放行 / 该放的误拦）。同一函数下面两处都是按时间过滤统计，
  //    口径要一致（用 reduce 不用 Math.max(...arr)，避免大数组撑爆参数栈）。
  const maxOf = (arr) => arr.reduce((m, t) => (t > m ? t : m), 0);
  const minOf = (arr) => arr.reduce((m, t) => (t < m ? t : m), Infinity);
  const last = maxOf(history);
  if (last && now - last < RULES.minIntervalMs) {
    return {
      allowed: false,
      reason: '距离上次采集不足 3 分钟',
      waitMs: RULES.minIntervalMs - (now - last),
    };
  }

  // 3. 每小时限制
  const hourAgo = now - 60 * 60 * 1000;
  const lastHour = history.filter(t => t > hourAgo);
  if (lastHour.length >= RULES.perHour) {
    return {
      allowed: false,
      reason: `最近 1 小时已采集 ${lastHour.length} 次（上限 ${RULES.perHour}）`,
      waitMs: minOf(lastHour) + 60 * 60 * 1000 - now,
    };
  }

  // 4. 每天限制
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const lastDay = history.filter(t => t > dayAgo);
  if (lastDay.length >= RULES.perDay) {
    return {
      allowed: false,
      reason: `最近 24 小时已采集 ${lastDay.length} 次（上限 ${RULES.perDay}）`,
      waitMs: minOf(lastDay) + 24 * 60 * 60 * 1000 - now,
    };
  }

  return { allowed: true };
}

/** 记录一次采集 */
export function recordCollect() {
  const state = loadState();
  state.history.push(Date.now());
  saveState(state);
}

/** 标记触发风控 */
export function markBanned() {
  const state = loadState();
  state.bannedUntil = Date.now() + RULES.banCooldownMs;
  saveState(state);
}

/** 当前状态 */
export function throttleStatus() {
  const state = loadState();
  const now = Date.now();
  const history = state.history.filter(t => t <= now);
  const hourAgo = now - 60 * 60 * 1000;
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const check = checkThrottle();

  return {
    allowed: check.allowed,
    reason: check.reason,
    waitSeconds: check.waitMs ? Math.ceil(check.waitMs / 1000) : 0,
    bannedUntil: state.bannedUntil > now ? new Date(state.bannedUntil).toISOString() : null,
    lastHour: history.filter(t => t > hourAgo).length,
    lastDay: history.filter(t => t > dayAgo).length,
    limits: RULES,
  };
}

/** 清除冷却（手动解锁） */
export function clearBan() {
  const state = loadState();
  state.bannedUntil = 0;
  saveState(state);
}

export { RULES };
