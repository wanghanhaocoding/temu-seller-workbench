// server/carousel-order.mjs

const VALID_TYPES = new Set(['scene', 'detail', 'size_chart', 'with_dim']);
const VALID_SIZE_CLASSES = new Set(['large', 'medium', 'small', 'unknown']);
const SEGMENT_SPLIT_RE = /[\/、,，+＋]/;
const INCH_RE = /英寸|\binch(?:es)?\b|(?<![a-z])in(?![a-z])/i;
const NUMBER_WITH_UNIT_RE = /(\d+(?:\.\d+)?)\s*(cm|厘米|英寸|inch(?:es)?|in)?/gi;

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * 提取文本中的 [长边, 短边]（单位 cm），供单边容差与长宽比校验复用。
 * 段内同时混排 cm 与 in（如 "47.2in × 80cm"）时，显式带 cm 的数字不重复换算，避免把厘米误乘 2.54。
 */
function parseDimsCm(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return null;
  }

  const segments = text.split(SEGMENT_SPLIT_RE);
  let bestPair = null;
  let maxSingle = null;

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) {
      continue;
    }

    const segHasInch = INCH_RE.test(trimmed);
    const nums = [];
    let match;
    NUMBER_WITH_UNIT_RE.lastIndex = 0;

    while ((match = NUMBER_WITH_UNIT_RE.exec(trimmed)) !== null) {
      const raw = Number(match[1]);
      if (!Number.isFinite(raw) || raw <= 0) {
        continue;
      }
      const unit = (match[2] || '').toLowerCase();
      const isCm = unit === 'cm' || unit === '厘米';
      const isInch = !isCm && (Boolean(unit) || segHasInch);
      const val = round1(isInch ? raw * 2.54 : raw);
      nums.push(val);
      if (maxSingle === null || val > maxSingle) {
        maxSingle = val;
      }
    }

    if (nums.length >= 2) {
      nums.sort((a, b) => b - a);
      const pair = [nums[0], nums[1]];
      if (!bestPair || pair[0] > bestPair[0]) {
        bestPair = pair;
      }
    }
  }

  if (bestPair) {
    return { long: bestPair[0], short: bestPair[1] };
  }
  if (maxSingle !== null) {
    return { long: maxSingle, short: null };
  }
  return null;
}

export function fileKeyOf(url) {
  if (typeof url !== 'string' || !url.trim()) {
    return null;
  }

  // 去掉查询串与锚点，避免 CDN 签名参数或版本哈希干扰同名文件匹配
  const clean = url.trim().split(/[?#]/)[0];
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const last = segments[segments.length - 1].trim().toLowerCase();
  return last || null;
}

/** 文本里的 [长边, 短边]（cm）；只认出一个数时 short=null；认不出 → null（抠图「加宽 1cm」按订单规格换算像素用） */
export function dimsCm(text) {
  return parseDimsCm(text);
}

export function sizeCm(text) {
  const dims = parseDimsCm(text);
  return dims ? dims.long : null;
}

export function matchByFilename(skus, banners) {
  const result = new Map();
  if (!Array.isArray(skus) || !Array.isArray(banners)) {
    return result;
  }

  const skuByKey = new Map();
  for (const sku of skus) {
    const key = fileKeyOf(sku?.thumbUrl);
    if (!key) {
      continue;
    }

    const specValues = Array.isArray(sku?.specs)
      ? sku.specs.map((s) => s?.specValue).filter((v) => typeof v === 'string' && v.trim())
      : [];

    // 优先取能解析出尺寸的规格项，避免颜色/材质等非尺码字段混入干扰
    let sizeText = specValues.find((v) => sizeCm(v) !== null) || specValues.join(' / ');
    const cm = sizeCm(sizeText);
    if (cm === null) {
      continue;
    }

    if (!skuByKey.has(key)) {
      skuByKey.set(key, { sizeText, cm });
    }
  }

  banners.forEach((banner, idx) => {
    const key = fileKeyOf(banner?.url);
    if (key && skuByKey.has(key)) {
      result.set(idx, skuByKey.get(key));
    }
  });

  return result;
}

/**
 * 门宽对照表（使用者提供的类目规则）：看地垫相对「门」的宽度判断尺码档。
 * 为什么要它：同一个商品常常没有尺码文字标注，买家实际是靠「铺在门口多宽」判断大小的，
 * 所以视觉判定要按这个行业口径走，而不是凭画面里地垫占屏比例瞎猜。
 */
export const DOOR_RELATION_SIZES = Object.freeze({
  full_cover: { label: '玄关满铺 / 双开门铺满', hints: ['80*120', '90*150'] },
  double_door: { label: '双开门（门宽 120cm 及以上）', hints: ['80*120', '90*150'] },
  same_as_door: { label: '和门一样宽', hints: ['50*80', '60*90'] },
  narrower: { label: '比门窄一截', hints: ['40*60', '45*75'] },
  no_door: { label: '画面里没有门、看着不大', hints: ['40*60', '45*75'] },
  unknown: { label: '看不到门也无法判断', hints: [] },
});

/** 尺码档文字 → 厘米刻度（取长边），用于和 SKU 归一化后比较 */
export function sizeHintToCm(hint) {
  const m = String(hint ?? '').match(/(\d+(?:\.\d+)?)\s*[*x×]\s*(\d+(?:\.\d+)?)/i);
  if (!m) return null;
  return Math.max(Number(m[1]), Number(m[2]));
}

export function buildClassifyPrompt() {
  return [
    '请分析这张电商地垫商品图，并仅输出一个严格合法的 JSON 对象，不要包含任何 Markdown 代码块或额外解释文字。',
    '字段要求如下：',
    '1. type：图片类型，必须是 "scene"（纯场景图）、"detail"（材质/防滑底/厚度细节图）、"size_chart"（尺寸对照表/多规格对比图）、"with_dim"（带尺寸线或尺寸数字标注的单品图）之一。',
    '2. dim_text：若图上印有尺寸文字或红线标注，请原样提取（例如 "126cm/47.2in × 80cm/31.5in"）；若无标注，必须为 null。',
    '3. door_relation：若是场景图，请横向比较「地垫宽度」与「画面中门/门洞的宽度」，取 "full_cover"（玄关满铺或双开门被铺满）、"double_door"（双开门、门宽约 120cm 及以上）、"same_as_door"（和门一样宽）、"narrower"（比门窄一截）、"no_door"（画面里没有门、看着不大）、"unknown" 之一。',
    '4. door_type：看画面里的门 —— "double"（双开门）、"single_wide"（单开门但门很宽）、"single"（普通单开门）、"none"（没有门）四选一。',
    '5. size_hint：按门宽对照口径给出尺码候选，规则是：full_cover 或 double_door → "80*120" 及以上；same_as_door → "50*80" 或 "60*90"；narrower 或 no_door → "40*60" 或 "45*75"；判断不了给 null。单选一个最贴近的，写成 "长*宽" 的厘米形式（如 "60*90"）。',
    '6. size_class：large / medium / small / unknown 之一。',
    '7. confidence：0 到 1 之间的小数。',
    '输出格式示例：{"type":"scene","dim_text":null,"door_relation":"same_as_door","door_type":"single_wide","size_hint":"60*90","size_class":"medium","confidence":0.8}'
  ].join('\n');
}

export function parseClassifyReply(text) {
  if (typeof text !== 'string') {
    return null;
  }

  // 用括号深度扫描而非贪婪正则，防止回复前后夹杂解释文本或多个 JSON 时截断错误
  const start = text.indexOf('{');
  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
  }

  if (end === -1) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const { type, dim_text: dimText, size_class: sizeClass, confidence } = parsed;
  if (!VALID_TYPES.has(type)) {
    return null;
  }
  if (dimText !== null && typeof dimText !== 'string') {
    return null;
  }
  if (!VALID_SIZE_CLASSES.has(sizeClass)) {
    return null;
  }
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return null;
  }

  // 门宽对照是后加的可选字段：老回复没有时就是 null，不影响既有校验，
  // 但**不能因为模型给了就丢掉** —— 没有尺寸标注的场景图只能靠它判大小
  const doorRelation = typeof parsed.door_relation === 'string' && parsed.door_relation in DOOR_RELATION_SIZES
    ? parsed.door_relation
    : null;
  const sizeHint = typeof parsed.size_hint === 'string' && sizeHintToCm(parsed.size_hint) != null
    ? parsed.size_hint
    : null;

  // 门型用于决定主图优先级：双开门场景最宽、最适合当第一张
  const doorType = ['double', 'single_wide', 'single', 'none'].includes(parsed.door_type)
    ? parsed.door_type
    : null;

  return {
    type,
    dim_text: dimText,
    size_class: sizeClass,
    confidence,
    door_relation: doorRelation,
    size_hint: sizeHint,
    door_type: doorType
  };
}

function calcSideError(measured, target) {
  const absDiff = Math.abs(measured - target);
  const relDiff = target > 0 ? absDiff / target : Infinity;
  return { absDiff, relDiff };
}

function calcRatioError(dimsA, dimsB) {
  if (!dimsA.short || !dimsB.short) {
    return 0;
  }
  const ratioA = dimsA.long / dimsA.short;
  const ratioB = dimsB.long / dimsB.short;
  return Math.abs(ratioA - ratioB) / ratioB;
}

export function decideOrder(input) {
  const {
    skus = [],
    banners = [],
    classifications = [],
    sizeChartIndex = null,
    filenameMatches = new Map(),
    opts = {}
  } = input || {};

  const minSizes = typeof opts.minSizes === 'number' ? opts.minSizes : 4;
  const reasons = [];

  // 按归一化厘米去重 SKU 尺码，避免同尺码不同花色重复计数导致误判尺码数量
  const sizeCatalogMap = new Map();
  for (const sku of skus) {
    const specValues = Array.isArray(sku?.specs)
      ? sku.specs.map((s) => s?.specValue).filter((v) => typeof v === 'string' && v.trim())
      : [];
    const sizeText = specValues.find((v) => sizeCm(v) !== null) || specValues.join(' / ');
    const dims = parseDimsCm(sizeText);
    if (!dims) {
      continue;
    }
    const key = `${dims.long}x${dims.short ?? ''}`;
    if (!sizeCatalogMap.has(key)) {
      sizeCatalogMap.set(key, {
        sizeText,
        cm: dims.long,
        dims
      });
    }
  }

  const sizeCatalog = Array.from(sizeCatalogMap.values()).sort((a, b) => b.cm - a.cm);
  if (sizeCatalog.length < minSizes) {
    reasons.push(`可用尺码数不足：仅 ${sizeCatalog.length} 个，低于阈值 ${minSizes}`);
  }

  const hasFilenameMatches = filenameMatches instanceof Map && filenameMatches.size > 0;
  const dimCandidates = [];
  const sizeChartCandidates = [];
  let hasAnyDimAnnotation = false;

  banners.forEach((_, idx) => {
    const cls = classifications[idx] || null;
    const fnMatch = filenameMatches instanceof Map ? filenameMatches.get(idx) : null;

    if (cls && cls.type === 'size_chart') {
      sizeChartCandidates.push(idx);
    }

    if (fnMatch && typeof fnMatch.cm === 'number') {
      if (cls && cls.confidence < 0.75) {
        reasons.push(`第 ${idx + 1} 张候选图置信度过低（${cls.confidence} < 0.75）`);
      }
      dimCandidates.push({
        originIndex: idx,
        sizeText: fnMatch.sizeText,
        cm: fnMatch.cm,
        source: 'filename'
      });
      return;
    }

    if (cls && cls.dim_text) {
      hasAnyDimAnnotation = true;
      if (cls.confidence < 0.75) {
        reasons.push(`第 ${idx + 1} 张带标注候选图置信度过低（${cls.confidence} < 0.75）`);
      }

      const dims = parseDimsCm(cls.dim_text);
      if (!dims) {
        return;
      }

      let bestSku = null;
      let bestScore = Infinity;
      let minSideRelErr = Infinity;
      let minRatioErr = Infinity;

      for (const skuSize of sizeCatalog) {
        const longErr = calcSideError(dims.long, skuSize.dims.long);
        const shortErr = dims.short && skuSize.dims.short
          ? calcSideError(dims.short, skuSize.dims.short)
          : { absDiff: 0, relDiff: 0 };

        const maxRelErr = Math.max(longErr.relDiff, shortErr.relDiff);
        const ratioErr = calcRatioError(dims, skuSize.dims);

        if (maxRelErr < minSideRelErr) {
          minSideRelErr = maxRelErr;
        }
        if (ratioErr < minRatioErr) {
          minRatioErr = ratioErr;
        }

        // 单边容差 ±10% 或绝对差 ≤8cm（取宽松者），且长宽比偏差 ≤8% 才视为有效匹配
        const longOk = longErr.relDiff <= 0.1 || longErr.absDiff <= 8;
        const shortOk = !dims.short || !skuSize.dims.short || shortErr.relDiff <= 0.1 || shortErr.absDiff <= 8;
        const ratioOk = ratioErr <= 0.08;

        if (longOk && shortOk && ratioOk && maxRelErr < bestScore) {
          bestScore = maxRelErr;
          bestSku = skuSize;
        }
      }

      if (sizeCatalog.length > 0 && minSideRelErr > 0.15) {
        reasons.push(`第 ${idx + 1} 张图标注（${cls.dim_text}）与所有 SKU 单边误差均超过 15%`);
      }
      if (sizeCatalog.length > 0 && minRatioErr > 0.12) {
        reasons.push(`第 ${idx + 1} 张图标注（${cls.dim_text}）与所有 SKU 长宽比偏差均超过 12%`);
      }

      if (bestSku) {
        dimCandidates.push({
          originIndex: idx,
          sizeText: bestSku.sizeText,
          cm: bestSku.cm,
          source: 'vlm_dim'
        });
      }
    }
  });

  // 确定第 3 槽尺寸对照图
  let chosenSizeChart = null;
  if (
    typeof sizeChartIndex === 'number' &&
    Number.isInteger(sizeChartIndex) &&
    sizeChartIndex >= 0 &&
    sizeChartIndex < banners.length
  ) {
    chosenSizeChart = sizeChartIndex;
  } else if (sizeChartCandidates.length === 1) {
    chosenSizeChart = sizeChartCandidates[0];
    const cls = classifications[chosenSizeChart];
    if (cls && cls.confidence < 0.75) {
      reasons.push(`第 ${chosenSizeChart + 1} 张尺寸对照图置信度过低（${cls.confidence} < 0.75）`);
    }
  } else if (sizeChartCandidates.length > 1) {
    reasons.push(`存在多张尺寸对照图（原序号 ${sizeChartCandidates.join(', ')}），第 3 槽无法唯一区分`);
  }

  if (!hasFilenameMatches && !hasAnyDimAnnotation && chosenSizeChart === null) {
    reasons.push('既无文件名匹配也无尺寸标注图，且缺少尺寸对照图');
  }

  // 排除已被第 3 槽占用的尺寸对照图，再按尺码从大到小挑前 1、2、4 槽
  const sizePool = dimCandidates
    .filter((c) => c.originIndex !== chosenSizeChart)
    .sort((a, b) => b.cm - a.cm);

  let largest = null;
  let secondLargest = null;
  let smallest = null;

  if (sizePool.length > 0) {
    const maxCm = sizePool[0].cm;
    const maxTies = sizePool.filter((c) => c.cm === maxCm);
    if (maxTies.length > 1) {
      reasons.push(`第 1 槽最大尺码（${maxCm}cm）存在并列候选图，无法唯一区分`);
    } else {
      largest = maxTies[0];
    }

    const remainingAfterMax = sizePool.filter((c) => c.cm < maxCm);
    if (remainingAfterMax.length > 0) {
      const secondCm = remainingAfterMax[0].cm;
      const secondTies = remainingAfterMax.filter((c) => c.cm === secondCm);
      if (secondTies.length > 1) {
        reasons.push(`第 2 槽次大尺码（${secondCm}cm）存在并列候选图，无法唯一区分`);
      } else {
        secondLargest = secondTies[0];
      }
    }

    const minCm = sizePool[sizePool.length - 1].cm;
    const minTies = sizePool.filter((c) => c.cm === minCm);
    if (minTies.length > 1) {
      reasons.push(`第 4 槽最小尺码（${minCm}cm）存在并列候选图，无法唯一区分`);
    } else {
      smallest = minTies[0];
    }
  }

  if (reasons.length > 0) {
    return {
      plan: [],
      needsHuman: reasons
    };
  }

  const used = new Set();
  const plan = [];

  const pushSlot = (slot, role, item) => {
    if (!item || used.has(item.originIndex)) {
      return;
    }
    used.add(item.originIndex);
    plan.push({
      slot,
      role,
      originIndex: item.originIndex,
      sizeText: item.sizeText ?? null,
      cm: item.cm ?? null
    });
  };

  // 槽位按「实际存在的项」顺序编号：最大 → 次大 → 尺寸对照图 → 最小 → 其余
  // 为什么不写死 1/2/4：尺码只有 2 个时「次大」和「最小」是同一张图，写死会把它塞两次，
  // 还会把无关图误标成「尺寸图 / 最小」—— 使用者照标签填模板序号就会填错。
  const slotOrder = [];
  if (largest) slotOrder.push(['largest', largest]);
  if (secondLargest && secondLargest.originIndex !== largest?.originIndex) {
    slotOrder.push(['second_largest', secondLargest]);
  }
  if (chosenSizeChart !== null) {
    slotOrder.push(['size_chart', { originIndex: chosenSizeChart, sizeText: null, cm: null }]);
  }
  if (smallest && ![largest?.originIndex, secondLargest?.originIndex].includes(smallest.originIndex)) {
    slotOrder.push(['smallest', smallest]);
  }
  slotOrder.forEach(([role, item], i) => pushSlot(i + 1, role, item));

  banners.forEach((_, idx) => {
    if (!used.has(idx)) {
      const fnMatch = filenameMatches instanceof Map ? filenameMatches.get(idx) : null;
      plan.push({
        slot: plan.length + 1,
        role: 'rest',
        originIndex: idx,
        sizeText: fnMatch ? fnMatch.sizeText : null,
        cm: fnMatch ? fnMatch.cm : null
      });
    }
  });

  return {
    plan,
    needsHuman: []
  };
}

/**
 * 交叉校验：文件名匹配得到的尺码 vs 视觉读出的图上尺寸。
 *
 * 为什么要这一层：两条路都可能对，也都可能错 ——
 *   · 文件名匹配是数据口径（SKU 自称的尺码），但可能这张图被用来展示另一个规格；
 *   · 图上标注是素材事实，但 126cm 常是印刷留边、并非 SKU 的 120cm。
 * 冲突**不静默二选一**：发布填的是 SKU 口径，填错序号等于卖错尺寸，
 * 所以把两边都报出来交人判，而不是替用户赌一把。
 *
 * @param {object} input
 * @param {Map<number, {sizeText:string, cm:number}>} [input.filenameMatches]
 * @param {Map<number, {type:string, dimText:string|null, confidence:number}>} [input.classifications]
 * @param {{long:number, short:number}} [input.tolerance] 见下方单边容差
 * @returns {{ conflicts: object[], vlmCmByIndex: Map<number, {long:number, short:number, area:number}> }}
 */
export function crossCheck({ filenameMatches, classifications, tolerance } = {}) {
  const tol = tolerance ?? { ratio: 0.1, absolute: 8 };
  const vlmCmByIndex = new Map();
  const conflicts = [];

  const parseDims = (dimText) => {
    const nums = [];
    for (const seg of String(dimText ?? '').toLowerCase().split(/[/、,，×x+＋]/)) {
      const isInch = /英寸|inch|\.?\d\s*in\b/.test(seg);
      for (const m of seg.matchAll(/\d+(?:\.\d+)?/g)) {
        let n = Number(m[0]);
        if (!Number.isFinite(n) || n <= 0) continue;
        if (isInch) n *= 2.54;
        nums.push(n);
      }
    }
    if (nums.length < 2) return null;
    const long = Math.max(...nums);
    const short = Math.min(...nums);
    return { long, short, area: long * short };
  };

  for (const [idx, c] of classifications ?? []) {
    const dims = parseDims(c?.dimText);
    if (!dims) continue;
    vlmCmByIndex.set(idx, dims);
    const viaFile = filenameMatches?.get(idx);
    if (!viaFile || !(viaFile.cm > 0)) continue;
    const skuCm = viaFile.cm;
    const diff = Math.abs(dims.long - skuCm);
    const within = diff <= Math.max(tol.absolute, skuCm * tol.ratio);
    if (!within) {
      conflicts.push({
        originIndex: idx,
        fromFile: `${viaFile.sizeText}（${skuCm}cm）`,
        fromVlm: `${c.dimText}（长边 ${Math.round(dims.long)}cm）`,
        diffCm: Math.round(diff * 10) / 10,
        reason: '图上标注与 SKU 尺码不一致，需人工确认以哪个为准',
      });
    }
  }
  return { conflicts, vlmCmByIndex };
}
