/**
 * 预设提示词（跳过 Codex 反推）
 *
 * 为什么要有：抠图提示词原来是「Codex 看图反推 → 拼进正向模板」两步。反推是不可控的
 * （同一张图两次描述不完全一样），而且要等一次模型调用。当提示词已经调稳、
 * 或者这批图本来就是同一种商品时，用户想直接用自己的那段话，让豆包照着抠。
 * 这里放一份全局预设提示词 + 一个开关：
 *   · 开关关（默认）＝ 一切照旧，走 Codex 反推
 *   · 开关开 ＝ 直接用这段预设提示词，**整链路不调 Codex**
 *
 * 存储：data/cutout/preset.json（与 pull / auto / categories 同一套 JSON 配置套路；
 *      CUTOUT_PRESET_CONFIG 可覆盖路径，供验证脚本隔离，理由同 TEMU_DB_PATH）
 * 生效点：cutout-task.mjs 的 runItem —— 页面抠图与服务端自动抠图两条路都走它，
 *         所以开关对两条路同时生效（不会出现「页面用预设、服务端还在调 Codex」）
 *
 * 与品类的分工：品类（cutout-categories.mjs）改的是「给 Codex 的反推指令」，
 * 本模块是整段替掉提示词本身。开关开着时品类那段根本不参与（没有 Codex 可拼）。
 *
 * 本模块刻意不 import 任何 server 模块：cutout-task.mjs 要反过来用它，互相 import 会成环。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 配置文件路径（环境变量可覆盖：测试隔离用） */
export const PRESET_CONFIG_FILE = process.env.CUTOUT_PRESET_CONFIG
  ? path.resolve(process.env.CUTOUT_PRESET_CONFIG)
  : path.join(process.cwd(), 'data', 'cutout', 'preset.json');

/**
 * 提示词长度上限。豆包网页版的输入框装不下无限长，而且太长的描述只会稀释注意力
 * （同一个理由见 cutout-categories.mjs 的 MAX_INSTRUCTION_CHARS）。
 */
export const MAX_PROMPT_CHARS = 20000;

/** 默认关闭：直接用一段固定话术替掉「按图反推」，是有损的，要用户显式选择 */
const DEFAULTS = { enabled: false, prompt: '' };

/** 读预设。文件缺失/损坏 → 默认（关 + 空），等于「没有这个功能」，与加它之前完全一致 */
export function loadPreset() {
  try {
    const j = JSON.parse(fs.readFileSync(PRESET_CONFIG_FILE, 'utf8'));
    return {
      enabled: j?.enabled === true,
      prompt: String(j?.prompt ?? ''),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * 保存（页面开关 + 编辑器提交）。未传的字段保持原值 —— 开关可以单独拨，
 * 不用每次连提示词一起提交。
 *
 * 提示词不允许存空：开关打开时它就是唯一的话术来源，空串会让每一张都失败，
 * 而且失败点在跑的时候才暴露。在这里挡住，比让人跑到最后看到一片失败好。
 */
export function savePreset({ enabled, prompt } = {}) {
  const cur = loadPreset();
  const nextEnabled = enabled === undefined ? cur.enabled : !!enabled;
  const raw = prompt === undefined ? cur.prompt : String(prompt);
  const text = raw.trim();
  if (!text) throw new Error('预设提示词不能为空（开关开着时直接用这段话，不经过 Codex）');
  if (text.length > MAX_PROMPT_CHARS) throw new Error(`预设提示词最长 ${MAX_PROMPT_CHARS} 字（当前 ${text.length}）`);
  const next = { enabled: nextEnabled, prompt: text };
  fs.mkdirSync(path.dirname(PRESET_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(PRESET_CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** 替换 {{SUBJECT}} 占位（与模板/反推指令同一套占位口径，见 buildAsk / buildCutoutPrompt） */
export function applyPresetSubject(text, subject = '商品') {
  return String(text ?? '').replaceAll('{{SUBJECT}}', subject);
}
