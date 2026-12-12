/**
 * 抠图 · 逐张时间记录
 *
 * 记什么（键 = 图片主干 stem，与提示词留档 / 自检台账同一个键）：
 *   promptAt      提示词就绪的时刻（Codex 反推返回 / 手填提示词被采用）
 *   promptSource  'codex' | 'manual'
 *   genStartedAt  开始向豆包出图的时刻
 *   imageAt       图片出来（落盘）的时刻；失败的图没有它
 *   genMs         这一次出图耗时（豆包一侧，含比例重出）
 *   account       出图用的豆包账号标签
 *
 * 为什么单独一个文件：产物目录里的 .prompt.txt 只有内容、文件时间会被重写覆盖，
 * 也分不清「提示词何时反推好」和「图何时出」。存 data/cutout/timings.json，
 * 不碰 in/index.json（每次拉取会重写）。
 * 读写失败一律吞掉：记时间是辅助信息，不能让抠图失败。
 */

import fs from 'node:fs';
import path from 'node:path';

/** CUTOUT_TIMING_FILE 可改路径（验证脚本隔离用） */
export const TIMING_FILE = process.env.CUTOUT_TIMING_FILE
  ? path.resolve(process.env.CUTOUT_TIMING_FILE)
  : path.join(process.cwd(), 'data', 'cutout', 'timings.json');

export function loadTimings() {
  try {
    const j = JSON.parse(fs.readFileSync(TIMING_FILE, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/**
 * 合并写入一张图的时间字段。
 * @param {string} stem 图片主干
 * @param {object} patch 要更新的字段（值为 undefined 的忽略）
 * @param {{reset?: boolean}} [opts] reset=true：丢掉这张图旧的记录（提示词重新产出 = 新一轮，
 *        旧的 imageAt 留着会让页面把上一轮的出图时间配到新提示词上）
 */
export function recordTiming(stem, patch, { reset = false } = {}) {
  if (!stem) return;
  try {
    const all = loadTimings();
    const base = reset ? {} : (all[stem] ?? {});
    const next = { ...base };
    for (const [k, v] of Object.entries(patch ?? {})) if (v !== undefined) next[k] = v;
    all[stem] = next;
    fs.mkdirSync(path.dirname(TIMING_FILE), { recursive: true });
    const tmp = `${TIMING_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, TIMING_FILE);
  } catch { /* 记时间失败不影响抠图 */ }
}

/** 统一用 UTC ISO 存，页面再转本地时间显示 */
export const nowIso = () => new Date().toISOString();
