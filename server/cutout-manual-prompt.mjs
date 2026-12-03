/**
 * 手工提示词 · 逐张覆盖（跳过 Codex 反推）
 *
 * 为什么需要：Codex 反推一张 40~90s 还要花额度。想验一段提示词到底行不行（或者工厂退回来
 * 要求改话术）时，「反推」这一步纯属浪费 —— 所以允许把一个商品**这一行**的提示词换成人手写的那段，
 * 出图直接用它，Codex 一次都不调。
 *
 * 存 `data/cutout/manual-prompts.json`（键 = 收件目录里的文件名，与 ratios.json /
 * category-overrides.json 同一口径），**不写进 in/index.json** —— 那个文件每次拉取都重写。
 * 空串 = 清除该张的手工提示词，回到 Codex 反推。
 *
 * 生效范围：只在出图那条消费口生效（server/cutout-task.mjs 的 runItem 优先读它，beforeRun
 * 见到它就跳过预取），演练（dryRun）同样用它 —— 演练的意义就是看这段提示词。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 覆盖表文件。CUTOUT_MANUAL_PROMPT_FILE 可覆盖路径（验证脚本隔离用，同 CUTOUT_RATIO_CONFIG） */
export const MANUAL_PROMPT_FILE = process.env.CUTOUT_MANUAL_PROMPT_FILE
  ? path.resolve(process.env.CUTOUT_MANUAL_PROMPT_FILE)
  : path.join(process.cwd(), 'data', 'cutout', 'manual-prompts.json');

/** 提示词长度上限：留档的 Codex 产出一般 1~3k，手写的通常更短；4 万只是兜住误粘整页 */
export const MAX_MANUAL_PROMPT = 40000;

/** 读覆盖表。文件缺失/损坏一律回空表（不该让抠图链路崩） */
export function loadManualPrompts() {
  try {
    const j = JSON.parse(fs.readFileSync(MANUAL_PROMPT_FILE, 'utf8'));
    const prompts = j?.prompts && typeof j.prompts === 'object' ? j.prompts : {};
    return { updatedAt: j?.updatedAt ?? null, prompts };
  } catch {
    return { updatedAt: null, prompts: {} };
  }
}

/** 某张图的手工提示词；没有 → null（调用方回落到 Codex 反推） */
export function getManualPrompt(name) {
  const key = path.basename(String(name ?? ''));
  if (!key) return null;
  const p = loadManualPrompts().prompts[key];
  return typeof p === 'string' && p.trim() ? p : null;
}

function persist(reg) {
  fs.mkdirSync(path.dirname(MANUAL_PROMPT_FILE), { recursive: true });
  const tmp = `${MANUAL_PROMPT_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ updatedAt: new Date().toISOString(), prompts: reg }, null, 2)}\n`);
  fs.renameSync(tmp, MANUAL_PROMPT_FILE);
}

/**
 * 保存 / 清除某张图的手工提示词。
 * @param {{name:string, prompt?:string}} o
 * @returns {{name:string, cleared:boolean, chars:number}}
 */
export function saveManualPrompt({ name, prompt } = {}) {
  const key = path.basename(String(name ?? ''));
  if (!key) throw new Error('图片名不能为空');
  const text = String(prompt ?? '').trim();
  if (text.length > MAX_MANUAL_PROMPT) {
    throw new Error(`提示词太长（${text.length} 字，上限 ${MAX_MANUAL_PROMPT}）`);
  }
  const { prompts } = loadManualPrompts();
  const next = { ...prompts };
  if (text) next[key] = text;
  else delete next[key];
  persist(next);
  return { name: key, cleared: !text, chars: text.length };
}
