/**
 * 套图场景模板：加载 / 校验 / 分组 / 交叉 / 命名（竞品 whole 模式的确定性等价物）
 *
 * 这个模块干什么：
 *   套图的产品形态对齐竞品 whole 模式 —— **模板定义版式**（图层数 = 每组素材数），素材组 × 模板交叉产出，
 *   nameRule 控制输出结构。这里就是那条链路的确定性实现：
 *     loadSceneTemplates      扫 data/suit/templates/*.json，同 id 取 version 最大者并记冲突
 *     validateSceneTemplate   必备键 + 三条校验规则（竞品 #L317 的「模板图层数无效」在这里显式抛）
 *     getTemplateLayerCount   = 竞品 GetSmartObjectLayerCount 的确定性等价物（返回 layers.length）
 *     groupAssetsByLayerCount 照竞品 getValidImageGroups：按 layerCount 顺序分组，最后一组不足即抛
 *                             （竞品 #L388 的「最后一组图片素材数量不足，需要N实际M张」逐字一致）
 *     buildSubTasks           素材组 × 模板交叉；templateSelectMode==='random' 时每组素材随机选一个模板
 *     renderName               替换 nameRule 的四个占位符
 *     sceneTemplateState       只读快照（给 /api/suit/state 的模板登记用）
 *
 * ⚠ 与样机模板 schema 的关系（plan RV4）：data/suit/templates 用**多图层版式**（图层数 = 每组素材数），
 *   data/mockup/templates 用**单目标四边形**（照 TASK-004 的 _schema.json，12 必备键）。两套是不同域、
 *   不同必备键集合，不得互相覆盖或合并，也不得把对方的模板文件放进自己的目录。
 *
 * ⚠ 失败语义（plan RV6，竞品对齐）：不得静默失败。模板图层数无效 / 素材不足都显式 throw，
 *   文案与竞品逐字一致，让 verify 脚本能逐字符断言。
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SCENE_TEMPLATE_DIR = 'data/suit/templates';
export const SCENE_TEMPLATE_EXTS = new Set(['.json']);

/** 图层数合法区间（竞品 #L317 的 1..9） */
export const MIN_LAYERS = 1;
export const MAX_LAYERS = 9;

/** nameRule 四个占位符（少一个即 throw，竞品 whole 模式的输出命名结构） */
export const NAME_RULE_PLACEHOLDERS = ['%输出目录%', '%模板名称%', '%素材名称%', '%序号%'];

/** scaleMode 枚举（竞品 sendPsTaotu 实拍参数） */
export const SCALE_MODES = ['proportional', 'stretch', 'fitInside'];
/** alignmentMode 枚举（竞品实拍：对齐左/中/右 × 上/中/下，共九值） */
export const ALIGNMENT_MODES = [
  'topLeft', 'topCenter', 'topRight',
  'middleLeft', 'middleCenter', 'middleRight',
  'bottomLeft', 'bottomCenter', 'bottomRight',
];

/**
 * 必备键清单。
 * plan 正文写「14 个」但逐条枚举出 16 个（templateId/version/category/canvas/layers/scaleMode/
 * alignmentMode/keepCanvasSize/ppiAdjust/useImageSize/layerPrefixName/nameRule/license/auditedBy/
 * auditedAt/notes）—— 与 TASK-004 的 _schema.json 同一种「正文数字与枚举不一致」的情况，
 * 按枚举实现（不为了凑数丢掉 notes/auditedAt 这类审计字段）。
 */
export const SCENE_TEMPLATE_REQUIRED_KEYS = [
  'templateId', 'version', 'category', 'canvas', 'layers', 'scaleMode', 'alignmentMode',
  'keepCanvasSize', 'ppiAdjust', 'useImageSize', 'layerPrefixName', 'nameRule',
  'license', 'auditedBy', 'auditedAt', 'notes',
];

const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VERSION_RE = /^v\d+$/;
const AUDITED_AT_RE = /^\d{4}-\d{2}-\d{2}/;

/** 四点是否退化：重合（任两点距离 <1e-6）或共线（任三点叉积相对量 <1e-9）。纯几何判定，不依赖求解器 */
function quadDegenerate(quad) {
  if (!Array.isArray(quad) || quad.length !== 4) return true;
  const pts = quad.map((p) => (Array.isArray(p) ? { x: Number(p[0]), y: Number(p[1]) } : { x: Number(p?.x), y: Number(p?.y) }));
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return true;
  for (let i = 0; i < 4; i += 1) {
    for (let j = i + 1; j < 4; j += 1) {
      if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < 1e-6) return true;
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const scale = Math.max(1e-9, Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - a.x, c.y - a.y));
    if (Math.abs(cross) / scale < 1e-9) return true;
  }
  return false;
}

/**
 * 校验一个套图场景模板。非法即 throw（竞品对齐：不得静默失败）。
 *
 * ⚠ 图层数放在最前面判：竞品 #L317 的「模板图层数量无效」是模板级第一道闸门，
 *   一个 layers 为空的模板应当先报图层数，而不是先报「缺 category」。
 *
 * @returns {true}
 */
export function validateSceneTemplate(t) {
  if (!t || typeof t !== 'object') throw new Error('模板不是合法对象');
  const declared = Array.isArray(t.layers) ? t.layers.length : 0;
  if (!Array.isArray(t.layers) || declared < MIN_LAYERS || declared > MAX_LAYERS) {
    throw new Error(`模板图层数量无效：${t.templateId ?? '(未填 templateId)'} 声明 ${declared} 层，允许 ${MIN_LAYERS}..${MAX_LAYERS}`);
  }
  for (const k of SCENE_TEMPLATE_REQUIRED_KEYS) {
    if (t[k] === undefined || t[k] === null) throw new Error(`模板缺少必备键：${k}`);
  }
  if (!TEMPLATE_ID_RE.test(String(t.templateId))) {
    throw new Error(`模板 templateId 非法：${t.templateId}（需匹配 ${TEMPLATE_ID_RE}）`);
  }
  if (!VERSION_RE.test(String(t.version))) throw new Error(`模板 version 非法：${t.version}（需匹配 /^v\\d+$/）`);
  const cw = Number(t.canvas?.width);
  const ch = Number(t.canvas?.height);
  if (!Number.isInteger(cw) || !Number.isInteger(ch) || cw < 1 || ch < 1) throw new Error(`模板 canvas 非法：需 integer ≥1 的 width/height`);
  t.layers.forEach((l, i) => {
    if (!l || typeof l !== 'object') throw new Error(`模板第 ${i + 1} 层不是对象`);
    if (l.layerId === undefined || l.layerId === null || String(l.layerId) === '') throw new Error(`模板第 ${i + 1} 层缺少 layerId`);
    if (quadDegenerate(l.targetQuad)) {
      throw new Error(`模板第 ${i + 1} 层 targetQuad 四点重合或共线（${t.templateId}）`);
    }
    if (l.crop) {
      for (const k of ['x', 'y', 'w', 'h']) if (!Number.isFinite(Number(l.crop[k]))) throw new Error(`模板第 ${i + 1} 层 crop.${k} 非法`);
      if (Number(l.crop.w) < 1 || Number(l.crop.h) < 1) throw new Error(`模板第 ${i + 1} 层 crop 宽高需 ≥1`);
    }
  });
  if (!SCALE_MODES.includes(t.scaleMode)) throw new Error(`模板 scaleMode 非法：${t.scaleMode}（枚举 ${SCALE_MODES.join('|')}）`);
  if (!ALIGNMENT_MODES.includes(t.alignmentMode)) throw new Error(`模板 alignmentMode 非法：${t.alignmentMode}（枚举九值）`);
  for (const k of ['keepCanvasSize', 'ppiAdjust', 'useImageSize']) {
    if (typeof t[k] !== 'boolean') throw new Error(`模板 ${k} 需为 boolean，收到 ${typeof t[k]}`);
  }
  if (typeof t.layerPrefixName !== 'string') throw new Error('模板 layerPrefixName 需为 string（可空串）');
  // 规则③：nameRule 必须含四个占位符（少一个即 throw）
  const missing = NAME_RULE_PLACEHOLDERS.filter((p) => !String(t.nameRule).includes(p));
  if (missing.length) throw new Error(`模板 nameRule 缺少占位符：${missing.join('、')}`);
  for (const k of ['license', 'auditedBy']) {
    if (typeof t[k] !== 'string' || t[k].trim() === '') throw new Error(`模板 ${k} 需为非空字符串（授权与审核留名）`);
  }
  if (!AUDITED_AT_RE.test(String(t.auditedAt))) throw new Error(`模板 auditedAt 非法：${t.auditedAt}（需 YYYY-MM-DD 起头）`);
  return true;
}

/**
 * 规则②：canvas 与 baseImage 实际尺寸一致（不靠声明自证）。
 * baseImage 为可选项：缺省时用 canvas 生成纯色底（见 suit-image-task.mjs 的 renderBaseFor）。
 * @returns {{width:number,height:number,hasBaseImage:boolean}}
 */
export function assertCanvasMatchesBase(t, absDir) {
  const file = t.baseImage ? String(t.baseImage) : null;
  if (!file) return { width: Number(t.canvas.width), height: Number(t.canvas.height), hasBaseImage: false };
  const abs = path.join(absDir, path.basename(file)); // basename 收口：模板不许引用目录外的底图
  if (!fs.existsSync(abs)) throw new Error(`模板底图不存在：${file}（${path.relative(process.cwd(), abs)}）`);
  const buf = fs.readFileSync(abs);
  if (buf.length < 24 || buf.readUInt32BE(16) !== 0x49484452) throw new Error(`模板底图不是 PNG：${file}`);
  const width = buf.readUInt32BE(20);
  const height = buf.readUInt32BE(24);
  if (width !== Number(t.canvas.width) || height !== Number(t.canvas.height)) {
    throw new Error(`模板 canvas 与底图实际尺寸不一致：声明 ${t.canvas.width}×${t.canvas.height}，底图 ${width}×${height}`);
  }
  return { width, height, hasBaseImage: true };
}

/** 图层数 = 竞品 GetSmartObjectLayerCount 的确定性等价物 */
export function getTemplateLayerCount(t) {
  if (!Array.isArray(t?.layers)) throw new Error(`模板 layers 不是数组：${t?.templateId ?? '(未知)'}`);
  return t.layers.length;
}

/**
 * 按 layerCount 顺序分组（照竞品 getValidImageGroups）。
 * 最后一组不足 → 抛竞品 #L388 同款文案（逐字一致，verify 脚本逐字符断言）。
 * @param {string[]} assets 素材文件名（顺序即竞品的「素材顺序」）
 * @param {number} layerCount 模板图层数
 */
export function groupAssetsByLayerCount(assets, layerCount) {
  const n = Number(layerCount);
  if (!Number.isInteger(n) || n < 1) throw new Error(`layerCount 需为正整数，收到 ${layerCount}`);
  const list = [...(assets ?? [])];
  if (!list.length) return [];
  const groups = [];
  for (let i = 0; i < list.length; i += n) groups.push(list.slice(i, i + n));
  const last = groups[groups.length - 1];
  if (last.length !== n) {
    throw new Error(`最后一组图片素材数量不足，需要${n}实际${last.length}张`);
  }
  return groups;
}

/** 素材组的稳定 key：用各文件主干按顺序拼接（同集合同顺序 → 同 key，续跑元数据才对得上） */
export function assetGroupKeyOf(assets) {
  return (assets ?? []).map((f) => path.basename(String(f), path.extname(String(f)))).join('+');
}

/**
 * 从一组模板里选一个（templateSelectMode==='random'，照竞品 #L100）。
 * ⚠ 用**内容哈希**而不是 Math.random：随机选择不可复现 —— 中途停止后续跑会随机到另一份
 *   模板，前一批 suite meta（按 templateId 记账）对不上，出现「明明跑过又重跑」的对账困惑。
 */
function pickOne(list, seedKey) {
  const seed = String(seedKey ?? '');
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return list[Math.abs(h) % list.length];
}

/**
 * 素材组 × 模板交叉。
 * @param {string[]} assets 素材文件名清单
 * @param {Map<string,object>|object[]} templates loadSceneTemplates 的返回值或模板数组
 * @param {{templateSelectMode?:'all'|'random'}} opts
 * @returns {Array<{assetGroupKey:string, templateId:string, template:object, assets:string[], groupIndex:number}>}
 */
export function buildSubTasks(assets, templates, { templateSelectMode = 'all' } = {}) {
  const list = templates instanceof Map ? [...templates.values()] : [...(templates ?? [])];
  if (!list.length) return [];
  // 随机模式的种子用素材清单：同素材组在多次 listCandidates / 续跑之间恒选同一模板
  const used = templateSelectMode === 'random' ? [pickOne(list, (assets ?? []).join('|'))] : list;
  const out = [];
  for (const t of used) {
    const n = getTemplateLayerCount(t);
    const groups = groupAssetsByLayerCount(assets, n);
    groups.forEach((g, i) => {
      out.push({
        assetGroupKey: assetGroupKeyOf(g),
        templateId: t.templateId,
        template: t,
        assets: g,
        groupIndex: i,
      });
    });
  }
  return out;
}

/**
 * 展开 nameRule 的四个占位符。逐字符替换，不猜格式。
 * @param {string} nameRule
 * @param {{outputDir:string, templateName:string, assetName:string, index:number}} vars
 */
export function renderName(nameRule, { outputDir, templateName, assetName, index } = {}) {
  let s = String(nameRule ?? '');
  for (const p of NAME_RULE_PLACEHOLDERS) {
    if (!s.includes(p)) throw new Error(`nameRule 缺少占位符：${p}`);
  }
  s = s.split('%输出目录%').join(String(outputDir ?? ''));
  s = s.split('%模板名称%').join(String(templateName ?? ''));
  s = s.split('%素材名称%').join(String(assetName ?? ''));
  s = s.split('%序号%').join(String(index ?? ''));
  return s;
}

/**
 * 扫目录加载模板。同 templateId 取 version 数字最大者，其余记进 conflicts（不静默覆盖）。
 * 目录不存在 → 返回空 Map（空目录是常态，不该报错）。
 */
export function loadSceneTemplates(dir = DEFAULT_SCENE_TEMPLATE_DIR) {
  const abs = path.resolve(dir);
  const map = new Map();
  const conflicts = [];
  if (!fs.existsSync(abs)) {
    globalThis.__suitTemplateConflicts = conflicts;
    return map;
  }
  for (const f of fs.readdirSync(abs, { withFileTypes: true })) {
    if (!f.isFile()) continue;
    if (!SCENE_TEMPLATE_EXTS.has(path.extname(f.name).toLowerCase())) continue;
    const file = path.join(abs, f.name);
    let t = null;
    try {
      t = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      conflicts.push({ file: path.relative(process.cwd(), file).replace(/\\/g, '/'), reason: `JSON 解析失败：${e.message}` });
      continue;
    }
    try {
      validateSceneTemplate(t);
      assertCanvasMatchesBase(t, abs);
    } catch (e) {
      conflicts.push({ file: path.relative(process.cwd(), file).replace(/\\/g, '/'), templateId: t?.templateId ?? null, reason: String(e.message) });
      continue;
    }
    const prev = map.get(t.templateId);
    const v = Number(String(t.version).replace(/^v/, ''));
    if (!prev) {
      map.set(t.templateId, t);
    } else {
      const pv = Number(String(prev.version).replace(/^v/, ''));
      if (v > pv) {
        conflicts.push({ templateId: t.templateId, kept: `${t.templateId}@${t.version}`, dropped: `${prev.templateId}@${prev.version}`, reason: '同 id 取 version 最大者' });
        map.set(t.templateId, t);
      } else {
        conflicts.push({ templateId: t.templateId, kept: `${prev.templateId}@${prev.version}`, dropped: `${t.templateId}@${t.version}`, reason: '同 id 取 version 最大者' });
      }
    }
  }
  // 坏模板/版本冲突只记不清（一个坏模板不该让整条链路不可用），由只读快照暴露给人看
  globalThis.__suitTemplateConflicts = conflicts;
  return map;
}

/** 上一次 loadSceneTemplates 记下的冲突/坏模板（api-server 的模板登记投影用） */
export function sceneTemplateConflicts() {
  return globalThis.__suitTemplateConflicts ?? [];
}

/** 只读快照：数量 + 各模板 id/version/category/图层数（给 /api/suit/state 的模板登记） */
export function sceneTemplateState(dir = DEFAULT_SCENE_TEMPLATE_DIR) {
  const map = loadSceneTemplates(dir);
  return {
    dir,
    count: map.size,
    templates: [...map.values()].map((t) => ({
      templateId: t.templateId,
      version: t.version,
      category: t.category,
      layers: getTemplateLayerCount(t),
      canvas: { width: t.canvas.width, height: t.canvas.height },
      hasBaseImage: !!t.baseImage,
      auditedBy: t.auditedBy,
      auditedAt: t.auditedAt,
    })),
    conflicts: sceneTemplateConflicts(),
  };
}
