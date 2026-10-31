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

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch {}
  return { history: [], bannedUntil: 0 };
}

function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 只保留最近 2 天的记录
  const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1000;
  state.history = state.history.filter(t => t > cutoff);
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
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

  // 2. 最小间隔
  const last = history[history.length - 1];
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
      waitMs: lastHour[0] + 60 * 60 * 1000 - now,
    };
  }

  // 4. 每天限制
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const lastDay = history.filter(t => t > dayAgo);
  if (lastDay.length >= RULES.perDay) {
    return {
      allowed: false,
      reason: `最近 24 小时已采集 ${lastDay.length} 次（上限 ${RULES.perDay}）`,
      waitMs: lastDay[0] + 24 * 60 * 60 * 1000 - now,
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
