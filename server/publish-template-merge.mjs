/**
 * 「模板骨架 × 采集肉」合并构造器 —— 权威 ProductPublishTemplateUtil 的等价实现
 *
 * 语义：骨架取**本店**模板商品的详情（类目链 / 商品属性 / spec 属性退化分支 / SKC-SKU 结构 /
 *   size 模板 / 视频 / 外包装 / 多语言），肉取采集库 `collected_goods.detail_json`
 *   （标题 / 英文名 / 轮播图 / SKU 图与规格值 / 供货价与建议价 / 体积与重量 / 货号）。
 *
 * 权威证据（只读引用，未修改）：
 *   .workflow/sessions/20261029-ralph-temu-client-clone/runs/run-8b8e1179cd70/work/evidence/decoded/utils__productPublishTemplate.js
 *     :75/:105  5 参入口 + 模板店 product().info(templateProductId)
 *     :121-127  类目链 → lastCatId
 *     :149-158  queryOrSaveSpec（memo key = parentSpecId + '_' + 值）
 *     :199      建议价 ×100   :205 体积 ×10   :208 重量 ×1000   :212 净重 ×1000   :227/:235 supplierPrice ×100
 *     :204-213  体积/重量的读点就在「肉」的 sku 行上
 *     :216-266  SKU 组装（含 mallType 分支）
 *     :229-238  whExtAttrReq：体积/重量/净重取自肉，barCodes/sensitiveAttr/sensitiveLimit 取自**模板** SKU
 *     :246      mainProductSkuSpecReqs ← 模板 productSkcSpecList 的 4 键投影
 *     :257-279  productSpecPropertyReqs 双分支（有 skuSpecs 走肉；否则模板 productSpecPropertyVOS）
 *     :281      previewImgUrls = isColorFlag ? 全部轮播图 : [materialImgUrl]
 *     :290-304  goodsLayerDecorationReqs 由肉轮播图重建
 *     :335-355  富化（本模块改正为脱离 size 模板循环、只调一次）
 *     :343-355  富化回填 pid/refPid/templatePid/vid/valueExtendInfo/valueGroupId/valueGroupName/valueUnit
 *     :401-413  mallType===1 三键（由 align 落地）
 *
 * 设计说明：
 *   · 本模块为**图书馆模块**：文件名不匹配 /-tasks?\.mjs$/，tasks-all 的目录扫描不会把它注册成任务。
 *   · 复用不重写：buildAddPayload 出骨架初值、alignToAuthoritativeSchema 出权威口径顶层 schema。
 *   · 本模块**不**做素材化（图片上传/裁剪归 TASK-008，由它调用既有素材实现），故此处不引入任何素材实现；
 *     也**不**引入客户端（零网络依赖，两个网络副作用以注入回调 resolveSpecId / enrich 承担）。
 *   · 本模块**不**在顶层 import './db.mjs'（改用 await import 懒加载）：否则任何 import 都会打开/创建
 *     真实采集库并执行建表与 WAL pragma，威胁采集库「逐字节不变」的验收。
 *   · 尺寸重量 not_available（OP-01 未闭合）策略：回退模板值（factor=1，source=template）→ 模板也缺则
 *     显式拒绝；绝不按 0/默认值伪造（R-04）。
 *   · ⚠ 有意偏离权威一处：goodsLayerDecorationReqs[].contentList[] 额外带 textModuleDetails
 *     （详情页装饰必须填颜色，否则平台报错；见 publish-builder 的实测注释）—— 已写进 manifest.warnings。
 *
 * 职责边界（ARCH-001，单一真相）：
 *   · `server/publish-builder.mjs` / `server/publish-align.mjs` 负责「模板 → 发布体**顶层**」：类目链、
 *     商品属性、多语言、视频、外包装、合规声明等键集与形状（align 已按权威 29(+3) 键收口）。
 *   · **本模块是 SKC/SKU 投影的唯一所有者**：`productSkcReqs[...]` 及其下 `productSkuReqs[...]` 的
 *     键集逐字对齐权威 `utils__productPublishTemplate.js` :198-249 的发布侧 Req 名。builder 产出的
 *     同名槽位在本层被**整体消费并覆盖**（builder 用的是详情侧 VO 名 —— productSkuThumbUrlI18nVOList /
 *     productSkcCarouselImageI18nVOList / productSkuSaleExtAttrReq —— 属**已被取代**的投影，不再是第二份真相）。
 *   · 门禁：`assertAuthoritativeSkcSkuShape` 在覆盖后断言 SKC/SKU 键集与权威一致（nested 键校验 ——
 *     `verifySchema` 只覆盖顶层，SKC/SKU 级的分歧原本无门禁）。builder 若改动 SKC/SKU 投影不影响本模块输出；
 *     本模块键集一旦漂移会被断言立刻拦下。
 */

import { buildAddPayload } from './publish-builder.mjs';
import { alignToAuthoritativeSchema } from './publish-align.mjs';
import { isTaojinDetail, meatFromTaojinDetail } from './publish-taojin-meat.mjs';

/**
 * 采集「肉」的**单位假设**（OP-01 未闭合，实测单样本校准）：采集侧拿到的数值默认处于什么单位。
 * 声明了单位（detail_json 的 volumeUnit / weightUnit）时以声明为准（factor=1，值已是发布域）。
 * 价格没有明细字段承载单位，由调用方以 priceUnit 传入（空串/未传 = 采用本假设）。
 */
export const MEAT_UNIT_ASSUMPTIONS = Object.freeze({ price: 'yuan', volume: 'cm', weight: 'kg' });

/**
 * 换算常量（R-05 / P-06，唯一来源，改动是单点的）：
 *   权威 :199 建议价 ×100   :205 体积 ×10   :208 重量 ×1000   :212 净重 ×1000   :227/:235 supplierPrice ×100
 */
export const CONVERSION_FACTORS = Object.freeze({ price: 100, volume: 10, weight: 1000 });

/**
 * 量级区间带（R-05 / C-04）。**按 docs/research/sample-product.json 实测发布域值校准**，不照抄风险矩阵示例：
 *   实测发布域样本 productSkuVolume{len:400,width:300,height:20} / productSkuWeight{value:140000} /
 *   建议价 2280；风险矩阵里的「重量 1~100000 g、体积 1~2000 mm」是**示例值**，
 *   直接用会把一个已被平台接受过的合法值（weight 140000）判越界（假红）。
 * 真正的量级护栏是 convertMeatValue 的**分支断言**（factor 必须等于声明单位对应的 1 或权威常量）；
 * 区间带只兜住明显的量级错位。OP-01 关闭后只需单点更新本常量。
 */
export const RANGE_GUARD = Object.freeze({
  volume: [1, 100000],
  weight: [1, 10000000],
  price: [1, 100000000],
});

/**
 * 唯一换算入口（R-05）：把「肉」的数值换算到发布域。
 * 声明优先：明细里声明 mm / g 说明该值已是发布域 → factor=1；未声明 → 采用 MEAT_UNIT_ASSUMPTIONS 的权威常量。
 * 缺数值直接抛（不得用默认值伪造，R-04）。
 *
 * @param {'price'|'volume'|'weight'} kind
 * @param {number|string} value
 * @param {string|null|undefined} declaredUnit
 * @returns {{value:number,factor:number,assumed:boolean,declaredUnit:string|null,presumedUnit:string}}
 */
export function convertMeatValue(kind, value, declaredUnit) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) {
    throw new Error('换算缺少数值：' + kind + '（不得用默认值伪造）');
  }
  const presumed = MEAT_UNIT_ASSUMPTIONS[kind];
  const declared = declaredUnit ? String(declaredUnit) : null;
  const assumed = declared === null;
  const factor = (assumed || declared === presumed) ? CONVERSION_FACTORS[kind] : 1;
  // 浮点收敛：0.14×1000=140.00000000000003 / 11.48×100=1148.0000000000002
  const out = Number((Number(value) * factor).toFixed(6));
  return { value: out, factor, assumed, declaredUnit: declared, presumedUnit: presumed };
}

/**
 * 区间断言（R-05/C-04）：换算结果（含模板回退值）都要过这一道 —— 它同样可能被人手填错。
 * @param {'price'|'volume'|'weight'} kind
 * @param {number} value 已换算到发布域的值
 * @param {string} label  字段名（错误消息里可见）
 */
export function assertRange(kind, value, label) {
  const [lo, hi] = RANGE_GUARD[kind];
  if (!(Number(value) >= lo && Number(value) <= hi)) {
    throw new Error('量级越界（' + kind + '）：' + label + '=' + value + ' 不在 [' + lo + ',' + hi + '] —— 疑似单位错位（R-05）');
  }
}

/** 非抛出式严格匹配：配不上返回 null（骨架行重建时用来判断该模板行能否直接复用） */
function tryMatchMeatRow(sku, meatRows, skuSpecs, idx = 0) {
  try { return matchMeatRowForSku(sku, meatRows, skuSpecs, { skcIndex: 0, skuIndex: idx }); }
  catch { return null; }
}

/** 骨架行重建时的主销售规格：取**采集肉**第一条行的各规格维（specId 走 queryOrSaveSpec 解析） */
async function mainSpecFromMeat(meatRow, skuSpecs, getSpecId) {
  const dims = Array.isArray(skuSpecs) ? skuSpecs : [];
  const out = [];
  for (const d of dims) {
    const specName = meatRow?.specs?.[d.parentSpecId];
    if (specName === null || specName === undefined || String(specName).trim() === '') continue;
    out.push({
      parentSpecId: d.parentSpecId,
      parentSpecName: d.parentSpecName,
      specId: await getSpecId(d.parentSpecId, specName),
      specName,
    });
  }
  return out;
}

/**
 * 主销售规格：取**模板** productSkcSpecList 的 4 键投影（R-08，权威 :246）。
 * 列表缺失 → 显式拒绝（平台会报 Main Sales Specification List cannot be empty）；parentSpecId 为 0 的条目原样透传。
 * @param {object} templateSkc 模板 SKC
 * @returns {{parentSpecId:number,parentSpecName:string,specId:number,specName:string}[]}
 */
export function mainProductSkuSpecReqsFromTemplate(templateSkc) {
  const list = templateSkc?.productSkcSpecList ?? [];
  const out = list.filter(Boolean).map((s) => ({
    parentSpecId: s.parentSpecId,
    parentSpecName: s.parentSpecName,
    specId: s.specId,
    specName: s.specName,
  }));
  if (out.length === 0) {
    throw new Error('主销售规格为空：模板商品 productSkcSpecList 缺失（R-08）');
  }
  // parentSpecId 为 0 的条目**原样透传**，与权威 :246 一致（权威只做 4 键投影，不检查非 0）。
  // 此前这里把「全 0」当成空而拒绝，属误拦：本店模板的 SKC 规格就是全 0 形态，而竞品正是用这些模板
  // 发布成功的（迁移数据里已发布 24131 条）。平台对全 0 条目的接受情况尚未真机复核。
  return out;
}

/**
 * 类目模板属性富化（权威 :343-355）：原地回填 pid/refPid/templatePid；父规格命中且值命中时再回填
 * vid/valueExtendInfo/valueGroupId/valueGroupName 并把 valueUnit 清空。
 * 父规格命中但值未命中 → 仍回填前 3 键（权威语义）。
 * @param {object[]} reqs
 * @param {object[]} properties
 */
export function enrichSpecPropertyReqs(reqs, properties) {
  const props = Array.isArray(properties) ? properties : [];
  for (const r of reqs) {
    const p = props.find((x) => x?.parentSpecId === r.parentSpecId);
    if (!p) continue;
    r.pid = p.pid;
    r.refPid = p.refPid;
    r.templatePid = p.templatePid;
    const v = (p.values ?? []).find((x) => x?.specId === r.specId);
    if (v) {
      r.vid = v.vid;
      r.valueExtendInfo = v.extendInfo;
      r.valueGroupId = v.group?.id;
      r.valueGroupName = v.group?.name;
      r.valueUnit = '';
    }
  }
  return reqs;
}

/**
 * envelope（collected-goods-detail/1.0）→ 「肉」对象（buildMergedPayload 的输入形态）。
 * R-03 第一道闸门：fetchStatus !== 'ok' 直接抛，绝不把 rate_limited/partial/parse_error 详情当肉用。
 * @param {object} envelope
 * @param {object} [row] collected_goods 行（回退标题用）
 */
export function meatFromDetailJson(envelope, row = {}) {
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('detail_json 为空/非对象');
  }
  if (envelope.fetchStatus !== 'ok') {
    throw new Error('采集详情 fetchStatus=' + envelope.fetchStatus + ' 不是 ok，拒绝构造发布体（R-03）'
      + (envelope.fetchError
        ? '（errorCode=' + envelope.fetchError.errorCode + '，httpStatus=' + envelope.fetchError.httpStatus + '）'
        : ''));
  }
  const banner = envelope.carousel?.bannerList ?? [];
  const dw = envelope.dimensionsWeight ?? {};
  const pricing = envelope.pricing ?? {};
  const carouselImageUrls = banner.map((x) => x?.url).filter(Boolean);
  const images = banner
    .filter((x) => x && x.url && x.width && x.height)
    .map((x) => ({ url: x.url, width: x.width, height: x.height }));
  const skuRows = (envelope.skus?.skuList ?? []).map((s, i) => ({
    index: i,
    // CORR-002：带上采集侧 SKU 主键，供与模板 SKU 的**显式 id 匹配**（前端真实页面对应字段名以实测为准，取候选）
    productSkuId: s?.productSkuId ?? s?.skuId ?? null,
    skuImage: s?.thumbUrl ?? null,
    specs: Object.fromEntries((s?.specs ?? []).map((sp) => [sp.specKeyId, sp.specValue])),
    supplierPrice: pricing.supplierPrice ?? null,
    suggestedPrice: pricing.suggestedPrice ?? null,
    volumeLen: dw.volumeLen ?? null,
    volumeWidth: dw.volumeWidth ?? null,
    volumeHeight: dw.volumeHeight ?? null,
    weightValue: dw.weightValue ?? null,
    netWeightValue: dw.netWeightValue ?? null,
    extCode: s?.skuExt == null ? null : toExtCodeString(s.skuExt),
    declaredVolumeUnit: dw.volumeUnit ?? null,
    declaredWeightUnit: dw.weightUnit ?? null,
  }));
  return {
    goodsId: String(envelope.goodsId ?? row.goods_id ?? ''),
    productName: String(envelope.identity?.title ?? row.title ?? ''),
    productNameEn: String(envelope.identity?.titleEn ?? row.en_title ?? ''),
    // CORR-001：显式捕获采集列表价。**已知不被消费**（见 buildMergedPayload 的 listPrice 告警）：
    //   消费者列表价 ≠ 卖家供货价，权威发布体没有 listPrice 槽，价格取自模板商品；此处显式承载并在
    //   manifest.sources.listPrice + warnings 里登记，避免「看起来取了实际没用的死字段」。
    listPrice: pricing.listPrice ?? null,
    carouselImageUrls,
    images,
    skuRows,
    skuSpecs: (envelope.skus?.specDimensions ?? []).map((d) => ({
      parentSpecId: d.specKeyId,
      parentSpecName: d.specKeyShowName,
      valueGroupId: 0,
    })),
    extCode: { value: envelope.extCode?.value ?? null, source: envelope.extCode?.source ?? null },
    dimensionsStatus: dw._status ?? null,
    // 真实 fetchStatus 必须**带出来**：任务模块的第 2 道闸门（R-03 纵深防御，防注入实现绕过）
    // 与写入清单的 manifest.fetchStatus 都读它。此前没带，于是那个字段在生产路径上恒为 null，
    // 第 2 道闸门从不生效，而审计物（写入清单，每次真写前的唯一凭据）展示一个恒 null 的假值。
    // 注意：envelope.provenance 的形状是 {readFrom, pathsUsed, notAvailable}，**不含** fetchStatus ——
    // 不能拿它顶替。
    fetchStatus: envelope.fetchStatus ?? null,
    provenance: envelope.provenance ?? {},
  };
}

/**
 * 从采集库懒加载「肉」（R-03 第一道闸门）。
 * **不**在模块顶层 import './db.mjs'（避免 import 触发真实采集库的建表/WAL）；默认句柄此处才动态加载。
 * ARCH-003：collected_goods 的读取收敛到 server/db.mjs 的唯一导出（getCollectedGoodsRow），
 *   本模块不再持有列名/SQL 文本（加列或改名只需改 db.mjs 一处）。
 * 四个显式失败分支（原样上抛，不吞）：
 *   无此商品 / detail_json 为空 / detail_json 解析失败 / fetchStatus !== 'ok'。
 * @param {string|number} goodsId
 */
export async function loadCollectedMeat(goodsId) {
  const { getCollectedGoodsRow } = await import('./db.mjs');
  const row = getCollectedGoodsRow(goodsId);
  if (!row) throw new Error('采集库无此商品：' + goodsId);
  if (row.detail_json === null || row.detail_json === undefined || row.detail_json === '') {
    throw new Error('detail_json 为空：' + goodsId + '（该商品尚未采集详情，先跑详情提取并回传）');
  }
  let env;
  try {
    env = JSON.parse(row.detail_json);
  } catch (e) {
    throw new Error('detail_json 解析失败：' + goodsId + '（' + e.message + '）');
  }
  // 淘金迁移来的商品是另一种格式（轮播图 / SKU 表 / 引用模板都在里面），按竞品口径适配
  if (isTaojinDetail(env)) return meatFromTaojinDetail(env, row);
  return meatFromDetailJson(env, row);
}

/** 内部：把「单价」解析到发布域（缺 → 回退模板 → 都缺按 0，对齐权威 `|| 0` 语义，不静默）。 */
function resolvePrice(value, declaredUnit, templateValue, label, manifest) {
  const usable = (x) => !(x === null || x === undefined || x === '');
  if (usable(value)) {
    const c = convertMeatValue('price', value, declaredUnit);
    assertRange('price', c.value, label);
    manifest.sources.price = 'meat';
    manifest.conversions.push({ field: label, input: value, output: c.value, factor: c.factor, declaredUnit: c.declaredUnit, assumed: c.assumed });
    return c.value;
  }
  if (usable(templateValue)) {
    assertRange('price', templateValue, label);
    manifest.sources.price = 'template';
    manifest.warnings.push('⚠ 采集侧 ' + label + ' 缺失，取自模板商品（source=template，factor=1，未做换算）：' + templateValue);
    return templateValue;
  }
  manifest.warnings.push('⚠ 采集侧 ' + label + ' 缺失且模板也缺，按 0 写入（对齐权威 `|| 0` 语义）');
  return 0;
}

/**
 * 权威 SKC/SKU 键集（utils__productPublishTemplate.js :198-249，发布侧 Req 名）—— ARCH-001 单一真相。
 * 供 assertAuthoritativeSkcSkuShape 做 nested 键校验（verifySchema 只覆盖顶层）。
 */
const AUTHORITATIVE_SKC_KEYS = ['previewImgUrls', 'productSkcCarouselImageI18nReqs', 'extCode',
  'mainProductSkuSpecReqs', 'productSkuReqs', 'productSkcId', 'isBasePlate', 'colorImageUrl'];
const AUTHORITATIVE_SKU_KEYS = ['thumbUrl', 'productSkuThumbUrlI18nReqs', 'extCode', 'currencyType',
  'productSkuSpecReqs', 'productSkuId', 'productSkuSuggestedPriceReq', 'productSkuWhExtAttrReq',
  'productSkuMultiPackReq', 'productSkuNonAuditExtAttrReq'];
const AUTHORITATIVE_SKU_KEYS_M0_EXTRA = ['supplierPrice'];
const AUTHORITATIVE_SKU_KEYS_M1_EXTRA = ['siteSupplierPrices', 'productSkuStockQuantityReq'];

/**
 * 断言 SKC/SKU 投影的键集与权威一致（ARCH-001，nested 门禁）。
 * @param {object[]} skcReqs
 * @param {{mallType?: number}} [opts]
 */
export function assertAuthoritativeSkcSkuShape(skcReqs, { mallType = 0 } = {}) {
  const skuAllowed = new Set([...AUTHORITATIVE_SKU_KEYS,
    ...(Number(mallType) === 1 ? AUTHORITATIVE_SKU_KEYS_M1_EXTRA : AUTHORITATIVE_SKU_KEYS_M0_EXTRA)]);
  const skcAllowed = new Set(AUTHORITATIVE_SKC_KEYS);
  (skcReqs ?? []).forEach((skc, si) => {
    const skcExtra = Object.keys(skc).filter((k) => !skcAllowed.has(k));
    if (skcExtra.length) throw new Error('SKC[' + si + '] 键集偏离权威（ARCH-001）：多[' + skcExtra.join(',') + ']');
    const skcMissing = AUTHORITATIVE_SKC_KEYS.filter((k) => !(k in skc));
    if (skcMissing.length) throw new Error('SKC[' + si + '] 键集偏离权威（ARCH-001）：缺[' + skcMissing.join(',') + ']');
    (skc.productSkuReqs ?? []).forEach((sku, ki) => {
      const extra = Object.keys(sku).filter((k) => !skuAllowed.has(k));
      if (extra.length) throw new Error('SKC[' + si + '].SKU[' + ki + '] 键集偏离权威（ARCH-001）：多[' + extra.join(',') + ']');
      const miss = AUTHORITATIVE_SKU_KEYS.filter((k) => !(k in sku));
      if (miss.length) throw new Error('SKC[' + si + '].SKU[' + ki + '] 键集偏离权威（ARCH-001）：缺[' + miss.join(',') + ']');
      // 值类型门禁（阻塞 D）：平台 productSkuReqs[].extCode 要求 String；传对象会在平台反序列化失败并只回
      // 泛化的「参数错误」(errorCode 1000002)，不指名字段。键集门禁只看键名，所以值类型必须单独补一道，
      // 否则同类偏差会一路走到真实 draft/save 才暴露（真机单变量 A/B 已证实充分性 + 必要性）。
      if (typeof sku.extCode !== 'string') {
        const actual = sku.extCode === null ? 'null' : Array.isArray(sku.extCode) ? 'array' : typeof sku.extCode;
        throw new Error('SKC[' + si + '].SKU[' + ki + '] extCode 值类型偏离权威（ARCH-001）：期望 string，实为 ' + actual
          + '（平台只回泛化的「参数错误」，见阻塞 D）');
      }
    });
  });
}

/**
 * 把「货号」归一为字符串 —— 权威口径 collectProductPublish.js#L212 `skuExtCode = extcode || ''`。
 *
 * 为什么必须归一：真实采集数据的 `detail_json.skus.skuList[].skuExt` 是**对象**
 * （真库实测 4/4 条 SKU 全为 dict，形如 {salePrice,skuModel,isOnsale,limitQuantity,unitMainPrice}），
 * **它不是货号**。而平台的 `productSkuReqs[].extCode` 要求 String：传对象 → 平台反序列化失败 →
 * 只回泛化 `参数错误`(errorCode 1000002) → 真实 draft/save 必红（阻塞 D）。
 * 对象里若确实带已知货号键则取其字符串值，否则安全退化为 ''（与权威 `|| ''` 同语义）。
 * @param {unknown} v
 * @returns {string}
 */
export function toExtCodeString(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    for (const k of ['extCode', 'extcode', 'skuExtCode', 'outerCode', 'itemNo']) {
      if (typeof v[k] === 'string' && v[k] !== '') return v[k];
    }
    return '';
  }
  return String(v);
}

/**
 * 显式匹配「模板 SKU ↔ 采集肉行」（CORR-002）。
 * 优先 productSkuId 相等；否则按「规格值元组全等」（模板 SKU 的 productSkuSpecList ↔ 肉行 specs，
 * 以 skuSpecs 的 parentSpecId 维度比较）。**匹配不上 / 歧义一律显式失败**，绝不回退「按下标取」。
 */
function matchMeatRowForSku(sku, meatRows, skuSpecs, ctx) {
  const where = '模板 SKC[' + ctx.skcIndex + '] SKU[' + ctx.skuIndex + ']'
    + (sku?.productSkuId != null ? '（productSkuId=' + sku.productSkuId + '）' : '');
  if (!Array.isArray(meatRows) || meatRows.length === 0) {
    throw new Error('采集侧无 SKU 行，无法与 ' + where + ' 建立对应（拒绝按下标臆测，CORR-002）');
  }
  // ① 按 productSkuId 显式匹配
  if (sku?.productSkuId != null) {
    const byId = meatRows.filter((r) => r.productSkuId != null && String(r.productSkuId) === String(sku.productSkuId));
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) throw new Error('采集侧有 ' + byId.length + ' 行 productSkuId=' + sku.productSkuId + ' 重复，无法唯一对应 ' + where + '（CORR-002）');
  }
  // ② 按规格值元组全等匹配（模板 SKU 的 productSkuSpecList ↔ 肉行 specs，以采集规格维度为准）
  const tSpec = new Map((sku?.productSkuSpecList ?? []).map((x) => [String(x.parentSpecId), String(x.specName)]));
  const dims = Array.isArray(skuSpecs) ? skuSpecs : [];
  const tuple = dims.map((d) => ({ k: String(d.parentSpecId), v: tSpec.get(String(d.parentSpecId)) }));
  if (tuple.length > 0 && tuple.every((x) => x.v !== undefined)) {
    const desc = tuple.map((x) => x.k + '=' + x.v).join(',');
    const byTuple = meatRows.filter((r) => tuple.every((x) => String(r?.specs?.[x.k]) === x.v));
    if (byTuple.length === 1) return byTuple[0];
    if (byTuple.length > 1) throw new Error('采集侧有多行规格值元组与 ' + where + ' 相同（规格：' + desc + '），无法唯一对应（CORR-002）');
    throw new Error('采集侧找不到与 ' + where + ' 规格值元组匹配的行（规格：' + desc + '；肉行数=' + meatRows.length + '）—— 拒绝按下标映射，CORR-002');
  }
  // ③ 无任何可匹配键 → 显式失败（不猜位置）
  throw new Error(where + ' 既无 productSkuId 可匹配，规格值元组也不可比（模板缺 productSkuSpecList 或采集缺规格维度）—— 拒绝按下标映射，CORR-002');
}

/** 规格值缺失守卫（CORR-003）：缺值即显式失败，不得静默产出 specId:0 / 空 specName。 */
function assertSpecValuePresent(specName, dim, meatRow, ctx) {
  if (specName === null || specName === undefined || String(specName).trim() === '') {
    throw new Error('采集规格值缺失（CORR-003）：' + ctx.where
      + ' 的规格 parentSpecId=' + dim.parentSpecId + '（' + (dim.parentSpecName ?? '?') + '）'
      + ' 在采集肉行 index=' + (meatRow?.index ?? '?') + ' 上无对应值 —— 拒绝产出 specId:0/空 specName（P-04/R-08）');
  }
}

/**
 * 内部：SKU 仓储属性（权威 :229-238）。
 * 体积/重量/净重取自**肉**（走 convertMeatValue + assertRange）；模板回退 factor=1；
 * barCodes/sensitiveAttr/sensitiveLimit 取自**模板** SKU；不得产出权威之外的多余键。
 */
function buildSkuWhExtAttrReq(sku, meatRow, dimStatus, manifest) {
  const notAvailable = dimStatus === 'not_available';
  const usable = (v) => !(v === null || v === undefined || v === '');
  const twh = sku?.productSkuWhExtAttr ?? {};

  // 体积：三项同源（不混拼来源）
  let volumeReq;
  if (!notAvailable && usable(meatRow?.volumeLen) && usable(meatRow?.volumeWidth) && usable(meatRow?.volumeHeight)) {
    const len = convertMeatValue('volume', meatRow.volumeLen, meatRow.declaredVolumeUnit);
    const width = convertMeatValue('volume', meatRow.volumeWidth, meatRow.declaredVolumeUnit);
    const height = convertMeatValue('volume', meatRow.volumeHeight, meatRow.declaredVolumeUnit);
    assertRange('volume', len.value, 'volumeLen');
    assertRange('volume', width.value, 'volumeWidth');
    assertRange('volume', height.value, 'volumeHeight');
    volumeReq = { len: len.value, width: width.value, height: height.value };
    manifest.sources.volume = 'meat';
    manifest.conversions.push({ field: 'volumeLen', input: meatRow.volumeLen, output: len.value, factor: len.factor, declaredUnit: len.declaredUnit, assumed: len.assumed });
    manifest.conversions.push({ field: 'volumeWidth', input: meatRow.volumeWidth, output: width.value, factor: width.factor, declaredUnit: width.declaredUnit, assumed: width.assumed });
    manifest.conversions.push({ field: 'volumeHeight', input: meatRow.volumeHeight, output: height.value, factor: height.factor, declaredUnit: height.declaredUnit, assumed: height.assumed });
  } else {
    const tv = twh.productSkuVolume;
    if (!tv || !usable(tv.len) || !usable(tv.width) || !usable(tv.height)) {
      throw new Error('尺寸重量缺失：采集侧 ' + (dimStatus ?? 'null') + ' 且模板 SKU 无 productSkuVolume，拒绝建 draft（不得用 0/默认值伪造，R-04）');
    }
    assertRange('volume', tv.len, 'templateVolume');
    assertRange('volume', tv.width, 'templateWidth');
    assertRange('volume', tv.height, 'templateHeight');
    volumeReq = { len: tv.len, width: tv.width, height: tv.height };
    manifest.sources.volume = 'template';
    manifest.warnings.push('⚠ 采集侧体积不可用（dimensionsStatus=' + (dimStatus ?? 'null') + '），取自模板商品（source=template，factor=1，未做换算）：' + JSON.stringify(volumeReq));
  }

  // 重量
  let weightReq;
  if (!notAvailable && usable(meatRow?.weightValue)) {
    const w = convertMeatValue('weight', meatRow.weightValue, meatRow.declaredWeightUnit);
    assertRange('weight', w.value, 'weightValue');
    weightReq = { value: w.value };
    manifest.sources.weight = 'meat';
    manifest.conversions.push({ field: 'weightValue', input: meatRow.weightValue, output: w.value, factor: w.factor, declaredUnit: w.declaredUnit, assumed: w.assumed });
  } else {
    const tw = twh.productSkuWeight;
    if (!tw || !usable(tw.value)) {
      throw new Error('尺寸重量缺失：采集侧 ' + (dimStatus ?? 'null') + ' 且模板 SKU 无 productSkuWeight，拒绝建 draft（不得用 0/默认值伪造，R-04）');
    }
    assertRange('weight', tw.value, 'templateWeight');
    weightReq = { value: tw.value };
    manifest.sources.weight = 'template';
    manifest.warnings.push('⚠ 采集侧重量不可用（dimensionsStatus=' + (dimStatus ?? 'null') + '），取自模板商品（source=template，factor=1，未做换算）：value=' + tw.value);
  }

  const out = {
    productSkuVolumeReq: volumeReq,
    productSkuWeightReq: weightReq,
  };

  // 净重（权威 :213-219：肉侧显式非空才产出；模板回退同样显式登记）
  if (usable(meatRow?.netWeightValue)) {
    const n = convertMeatValue('weight', meatRow.netWeightValue, meatRow.declaredWeightUnit);
    assertRange('weight', n.value, 'netWeightValue');
    out.productSkuNetWeightReq = { value: n.value };
    manifest.sources.netWeight = 'meat';
    manifest.conversions.push({ field: 'netWeightValue', input: meatRow.netWeightValue, output: n.value, factor: n.factor, declaredUnit: n.declaredUnit, assumed: n.assumed });
  } else if (usable(twh.productSkuNetWeight?.value)) {
    out.productSkuNetWeightReq = { value: twh.productSkuNetWeight.value };
    manifest.sources.netWeight = 'template';
  }

  // 这三个取自**模板** SKU（权威 :229-231）
  out.productSkuBarCodeReqs = twh.productSkuBarCodes ?? [];
  out.productSkuSensitiveAttrReq = twh.productSkuSensitiveAttr ?? {};
  out.productSkuSensitiveLimitReq = twh.productSkuSensitiveLimit ?? {};
  return out;
}

/**
 * 合并构造：模板骨架 × 采集肉 → 发布体（供 draft/保存；本模块不提交）。
 *
 * @param {object} o
 * @param {object} o.templateDetail  本店模板商品详情（/product/query 单数端点返回）
 * @param {object} o.meat            采集肉（loadCollectedMeat 的产物）
 * @param {number} [o.templateProductId]
 * @param {number} [o.mallType=0]
 * @param {number|null} [o.draftId=null]
 * @param {(parentSpecId:number|string, specName:string)=>Promise<number|string>} [o.resolveSpecId]
 *        注入的 queryOrSaveSpec 回调（按唯一 (parentSpecId,规格值) 去重后调用）
 * @param {(catId:number|string)=>Promise<object[]>} [o.enrich]
 *        注入的类目模板属性回调（**只对 lastCatId 调一次**，不放在 size 模板循环里）
 * @param {string} [o.priceUnit]     价格单位声明（空串 = 采用权威假设 yuan）
 * @returns {Promise<{payload:object, manifest:object}>}
 */
export async function buildMergedPayload({
  templateDetail,
  meat,
  templateProductId = null,
  mallType = 0,
  draftId = null,
  resolveSpecId,
  enrich,
  priceUnit,
} = {}) {
  if (!templateDetail || typeof templateDetail !== 'object') {
    throw new Error('buildMergedPayload: templateDetail 必填（本店模板商品详情）');
  }
  if (!meat || typeof meat !== 'object') {
    throw new Error('buildMergedPayload: meat 必填（采集肉）');
  }

  const manifest = {
    goodsId: meat.goodsId ?? null,
    templateProductId: templateProductId ?? null,
    fetchStatus: meat.fetchStatus ?? meat.provenance?.fetchStatus ?? null,
    lastCatId: null,
    mallType: Number(mallType) || 0,
    skeletonSource: 'template',
    counts: { catKeys: 0, skc: 0, sku: 0, carouselImages: 0, skuSpecs: 0, specProperties: 0, decodedImages: 0 },
    sources: { price: 'none', volume: 'none', weight: 'none', netWeight: 'none', extCode: 'template', sizeTemplateIds: 'template', listPrice: 'none' },
    // CORR-001：采集列表价显式承载 + 登记（已知不消费），不得当死字段。
    collectedListPrice: meat.listPrice ?? null,
    conversions: [],
    warnings: [],
    provenance: meat.provenance ?? {},
    enrich: { called: 0, catId: null, properties: 0, resolvedSpecIds: 0 },
  };
  // CORR-001：采集价 listPrice 在权威发布体里**没有消费者**（价格取自模板 supplierPrice/suggestedPrice），
  //   故这里不把它接线进价格槽，而是显式登记为「已知不消费」并说明原因，避免看起来用了实际没用。
  if (meat.listPrice !== null && meat.listPrice !== undefined && meat.listPrice !== '') {
    manifest.sources.listPrice = 'meat';
    manifest.warnings.push('ℹ 采集列表价 pricing.listPrice=' + meat.listPrice + ' 已知**不被消费**：'
      + '发布体价格取自模板商品的 supplierPrice/suggestedPrice（消费者列表价 ≠ 卖家供货价，权威发布体无 listPrice 槽）—— '
      + '本项显式承载并登记，非死字段；如需采用采集价需另外接线（未授权）。');
  }

  // ① 骨架初值：复用 builder（类目链/属性/SKC-SKU/视频/外包装）+ align（权威口径顶层 schema）
  const payload = alignToAuthoritativeSchema(
    buildAddPayload(templateDetail, { productName: meat.productName ?? '' }),
    templateDetail,
    draftId,
    { mallType: manifest.mallType, productNameEn: meat.productNameEn ?? '' },
  );

  const categories = templateDetail.categories ?? {};
  manifest.counts.catKeys = Object.keys(categories).length;
  const lastCatId = Number(payload.lastCatId) || 0;
  manifest.lastCatId = lastCatId || null;

  // ② 肉覆盖骨架槽位
  payload.productName = String(meat.productName ?? '');
  // productI18nReqs 由 align 的第 4 参 productNameEn 落地（肉 → en 槽，空串 = 明确无英文标题），此处不重复计算。
  payload.carouselImageUrls = Array.isArray(meat.carouselImageUrls) ? meat.carouselImageUrls.slice() : [];
  const meatImages = Array.isArray(meat.images) ? meat.images : [];
  payload.materialImgUrl = payload.carouselImageUrls[0] ?? templateDetail.materialImgUrl ?? null;

  // ③ 详情页装饰（权威 :290-304）：由**肉的轮播图**重建
  const deco = [];
  let priority = 0;
  for (const imgUrl of payload.carouselImageUrls) {
    const meta = meatImages.find((x) => x?.url === imgUrl);
    if (!meta) continue;
    deco.push({
      floorId: null,
      key: 'DecImage',
      lang: 'zh',
      priority: priority++,
      type: 'image',
      contentList: [{
        imgUrl,
        width: meta.width,
        height: meta.height,
        text: null,
        // ⚠ 有意偏离权威：工作区实测平台要求详情页装饰填颜色，否则服务端报错
        textModuleDetails: { fontSize: 0, fontColor: '#000000', fontFamily: '', align: 0, backgroundColor: '#FFFFFF' },
      }],
    });
  }
  payload.goodsLayerDecorationReqs = deco;
  manifest.warnings.push('⚠ 有意偏离权威：goodsLayerDecorationReqs[].contentList[] 额外带 textModuleDetails（工作区实测平台必填颜色，否则报错）');

  const meatRows = Array.isArray(meat.skuRows) ? meat.skuRows : [];
  const skuSpecs = Array.isArray(meat.skuSpecs) ? meat.skuSpecs : [];
  const dimStatus = meat.dimensionsStatus ?? null;
  manifest.counts.skuSpecs = skuSpecs.length;
  manifest.counts.carouselImages = payload.carouselImageUrls.length;
  manifest.counts.decodedImages = meatImages.length;
  manifest.sources.extCode = meat.extCode?.value ? 'meat' : 'template';

  // ④ resolveSpecId 去重（P-04 memo）：同一 getSpecId 被 productSkuSpecReqs 与 productSpecPropertyReqs 共用
  //    （本 memo 是**单次 buildMergedPayload 内**的去重；跨调用的真缓存是 client 的 specMemo，两处都有结构化日志）
  const specIdMemo = new Map();
  const getSpecId = async (parentSpecId, specName) => {
    const k = String(parentSpecId) + '|' + String(specName);
    if (specIdMemo.has(k)) {
      const cached = specIdMemo.get(k);
      console.log('[spec-memo-merge] hit key=' + k + ' specValueId=' + cached + ' memoSize=' + specIdMemo.size);
      return cached;
    }
    const v = await resolveSpecId(parentSpecId, specName);
    if (v === null || v === undefined) {
      throw new Error('queryOrSaveSpec 未返回 specId（parentSpecId=' + parentSpecId + '，specName=' + specName + '）');
    }
    specIdMemo.set(k, v);
    console.log('[spec-memo-merge] miss key=' + k + ' specValueId=' + v + ' memoSize=' + specIdMemo.size);
    return v;
  };
  if (skuSpecs.length > 0 && typeof resolveSpecId !== 'function') {
    throw new Error('存在采集规格维度（' + skuSpecs.length + ' 个）但未注入 resolveSpecId（queryOrSaveSpec 回调），拒绝静默产出 specId:0（P-04/R-08）');
  }

  // ⑤ productSpecPropertyReqs（权威 :257-279 双分支）
  let specPropertyReqs;
  if (skuSpecs.length > 0) {
    const seen = new Set();
    specPropertyReqs = [];
    for (const d of skuSpecs) {
      for (const row of meatRows) {
        const specName = row?.specs?.[d.parentSpecId];
        // CORR-003：缺规格值即显式失败（不得静默产出 specId:0 / 空 specName）
        assertSpecValuePresent(specName, d, row, { where: 'productSpecPropertyReqs（SKC 级规格属性）' });
        const key = String(d.parentSpecId) + '|' + String(specName);
        if (seen.has(key)) continue;
        seen.add(key);
        specPropertyReqs.push({
          parentSpecId: d.parentSpecId,
          parentSpecName: d.parentSpecName,
          specId: await getSpecId(d.parentSpecId, specName),
          specName,
          propName: d.parentSpecName,
          propValue: specName,
          vid: 0,
          specLangSimpleList: [],
          refPid: 0,
          pid: 0,
          templatePid: 0,
          valueUnit: '',
          valueGroupId: d.valueGroupId ?? 0,
          valueGroupName: '',
          valueExtendInfo: '',
          groupId: d.valueGroupId ?? 0,
        });
      }
    }
  } else {
    // 退化分支（权威 :272-279）：模板 productSpecPropertyVOS 映射，且零 resolveSpecId 调用
    specPropertyReqs = (templateDetail.productSpecPropertyVOS ?? []).map((d) => ({
      ...d,
      parentSpecId: d.parentSpecId,
      parentSpecName: d.propName,
      specId: d.specId,
      specName: d.propValue,
      propName: d.propName,
      propValue: d.propValue,
      groupId: d.valueGroupId,
      pid: d.pid,
      refPid: d.refPid,
      vid: d.vid,
      templatePid: d.templatePid,
      valueGroupName: d.valueGroupName,
      valueGroupId: d.valueGroupId,
    }));
  }

  // ⑥ 富化（C-05/RP-04/R-07）：**只对 lastCatId 调一次**，不放在 size 模板循环里。
  //     仅在走「肉」分支（skuSpecs 非空）时调用 —— 退化分支的条目由模板 productSpecPropertyVOS 直接给出，
  //     已自带 pid/refPid/templatePid/vid，无待回填项，无需触发网络副作用。
  if (typeof enrich === 'function' && lastCatId && skuSpecs.length > 0) {
    const props = await enrich(lastCatId);
    manifest.enrich.called += 1;
    manifest.enrich.catId = lastCatId;
    if (Array.isArray(props)) {
      manifest.enrich.properties = props.length;
      enrichSpecPropertyReqs(specPropertyReqs, props);
    }
  }
  payload.productSpecPropertyReqs = specPropertyReqs;
  manifest.enrich.resolvedSpecIds = specIdMemo.size;
  manifest.counts.specProperties = specPropertyReqs.length;

  // ⑦ SKC / SKU（权威 :281-288 / :216-266）
  const templateSkcs = Array.isArray(templateDetail.productSkcList) ? templateDetail.productSkcList : [];
  if (templateSkcs.length === 0) {
    throw new Error('模板商品无 SKC，无骨架可用（productSkcList 为空）');
  }
  // isColorFlag 逐字复刻权威 :110 —— 字面量是 `colorImageUrl":"`（含值的起始引号）：只有模板里存在非空字符串的
  // colorImageUrl 才算带色块图，`"colorImageUrl":null` 不算。此前少抄了末尾引号，null 也被判成 true，
  // 于是 previewImgUrls 会放进全部轮播图（权威在该情形只放主图一张）。
  const isColorFlag = JSON.stringify(templateDetail).includes('colorImageUrl":"');

  // ARCH-001：消费 builder 已产出的 SKC/SKU 骨架（顺序/数量与模板同构），只覆盖「肉」派生的值，
  // 不再从零重组第二套键集；builder 的详情侧 VO 键被本层整体替换（键集归一到发布侧 Req 名）。
  const builderSkcReqs = Array.isArray(payload.productSkcReqs) ? payload.productSkcReqs : null;
  if (!builderSkcReqs || builderSkcReqs.length !== templateSkcs.length) {
    throw new Error('SKC 骨架数不一致：builder=' + (builderSkcReqs ? builderSkcReqs.length : 'null')
      + '，模板 productSkcList=' + templateSkcs.length + '（拒绝在错配骨架上继续，ARCH-001）');
  }

  // 骨架行口径（2026-11-19 真机取证，草稿 45707147291）：模板只提供骨架——类目/属性/尺寸模板/WH 属性；
  // SKU 行集合由**采集肉**决定。理由：模板 SKU 的规格值是卖家侧（40cmX60cm），采集肉是买家侧渲染串
  // （"31.49*47.24 英寸 / 80*120 厘米"），值域天然不同；旧的逐字全等（CORR-002）会把真商品全部拒掉。
  // 仅在「单 SKC + 采集有 SKU 行」时重建；多 SKC 模板仍走严格匹配（配不上即显式失败）。
  const rebuildFromMeat = templateSkcs.length === 1 && meatRows.length > 0;

  let skuCount = 0;
  const skcReqs = builderSkcReqs;
  for (let si = 0; si < templateSkcs.length; si++) {
    const tSkc = templateSkcs[si];
    const skcReq = skcReqs[si];
    const mainSpec = rebuildFromMeat && si === 0
      ? await mainSpecFromMeat(meatRows[0], skuSpecs, getSpecId)
      : mainProductSkuSpecReqsFromTemplate(tSkc);
    const previewImgUrls = isColorFlag
      ? payload.carouselImageUrls.slice()
      : [payload.materialImgUrl].filter(Boolean);
    const skuList = Array.isArray(tSkc.productSkuList) ? tSkc.productSkuList : [];
    const productSkuReqs = [];
    // 骨架行计划：单 SKC 且采集有 SKU 行时，**行集合由采集肉决定**（真机取证：见函数上方 rebuildFromMeat）。
    const skuPlan = rebuildFromMeat && si === 0
      ? meatRows.map((meatRow, i) => {
        const strict = skuList.find((x) => tryMatchMeatRow(x, [meatRow], skuSpecs, i) === meatRow);
        const picked = strict ?? skuList[i] ?? skuList[0] ?? null;
        if (!strict && skuList.length) {
          const src = skuList[i] ? 'SKU[' + i + ']' : 'SKU[0]';
          manifest.warnings.push('⚠ SKU[' + i + '] 规格值与模板不一致（卖/买家侧值域不同），骨架属性回退模板 ' + src
            + '；规格值仍取采集肉（specId 走 queryOrSaveSpec）');
        }
        return { meatRow, sku: picked ?? {} };
      })
      : skuList.map((sku, i) => ({ sku, meatRow: matchMeatRowForSku(sku, meatRows, skuSpecs, { skcIndex: si, skuIndex: i }) }));
    for (const planRow of skuPlan) {
      const { sku, meatRow } = planRow;

      let productSkuSpecReqs;
      if (skuSpecs.length > 0) {
        productSkuSpecReqs = [];
        for (const d of skuSpecs) {
          const specName = meatRow?.specs?.[d.parentSpecId];
          // CORR-003：缺规格值即显式失败（不得静默产出 specId:0 / 空 specName）
          assertSpecValuePresent(specName, d, meatRow, { where: 'SKU 级规格（productSkuSpecReqs）' });
          productSkuSpecReqs.push({
            parentSpecId: d.parentSpecId,
            parentSpecName: d.parentSpecName,
            specId: await getSpecId(d.parentSpecId, specName),
            specName,
            specLangSimpleList: [],
          });
        }
      } else {
        productSkuSpecReqs = (sku.productSkuSpecList ?? []).map((x) => ({
          parentSpecId: x.parentSpecId,
          parentSpecName: x.parentSpecName,
          specId: x.specId,
          specName: x.specName,
          groupId: x.groupId,
          vid: x.vid,
          specLangSimpleList: [],
        }));
        enrichSpecPropertyReqs(productSkuSpecReqs, templateDetail.productSpecPropertyVOS ?? []);
      }

      const supplierPriceValue = resolvePrice(meatRow?.supplierPrice, priceUnit, sku.supplierPrice, 'supplierPrice', manifest) || 0;
      const skuReq = {
        thumbUrl: meatRow?.skuImage ?? sku.thumbUrl,
        productSkuThumbUrlI18nReqs: [],
        extCode: toExtCodeString(meatRow?.extCode ?? sku.extCode),
        currencyType: sku.currencyType ?? 'CNY',
        productSkuSpecReqs,
        productSkuId: 0,
        productSkuSuggestedPriceReq: {
          suggestedPrice: resolvePrice(meatRow?.suggestedPrice, priceUnit, sku.productSkuSuggestedPrice?.suggestedPrice, 'suggestedPrice', manifest),
          suggestedPriceCurrencyType: sku.productSkuSuggestedPrice?.suggestedPriceCurrencyType ?? 'CNY',
        },
        productSkuWhExtAttrReq: buildSkuWhExtAttrReq(sku, meatRow, dimStatus, manifest),
        productSkuMultiPackReq: sku.productSkuMultiPack ?? {},
        productSkuNonAuditExtAttrReq: {},
      };
      if (manifest.mallType === 1) {
        // 权威 :253-265：mallType===1 走 site 列表 + 库存；否则走标量 supplierPrice（互斥）
        skuReq.siteSupplierPrices = (Array.isArray(sku.siteSupplierPrices) ? sku.siteSupplierPrices : [])
          .map((x) => ({ supplierPrice: supplierPriceValue, siteId: x.siteId }));
        skuReq.productSkuStockQuantityReq = {
          warehouseStockQuantityReqs: (Array.isArray(sku.productSkuQuantity?.warehouseStockQuantities)
            ? sku.productSkuQuantity.warehouseStockQuantities
            : [])
            .map((w) => ({ warehouseId: w.warehouseInfo?.warehouseId, targetStockAvailable: w.stockAvailable })),
        };
      } else {
        skuReq.supplierPrice = supplierPriceValue;
      }
      productSkuReqs.push(skuReq);
    }
    skuCount += productSkuReqs.length;
    // 覆盖 builder 的 SKC 条目：删除其详情侧 VO 键，写入权威键集（单一真相）
    for (const k of Object.keys(skcReq)) delete skcReq[k];
    Object.assign(skcReq, {
      previewImgUrls,
      productSkcCarouselImageI18nReqs: [],
      extCode: meat.extCode?.value ?? '',
      mainProductSkuSpecReqs: mainSpec,
      productSkuReqs,
      productSkcId: 0,
      isBasePlate: tSkc.productSkcWhExtAttr?.isBasePlate ?? 0,
      // querySuggestSkcColorImage（权威 :242，第 4 个网络端点）本 Session 刻意不做 → 显式登记为 deferred
      colorImageUrl: null,
    });
  }
  payload.productSkcReqs = skcReqs;
  // ARCH-001 门禁：SKC/SKU 键集必须与权威一致（nested 键校验 —— verifySchema 只覆盖顶层）
  assertAuthoritativeSkcSkuShape(skcReqs, { mallType: manifest.mallType });
  manifest.counts.skc = skcReqs.length;
  manifest.counts.sku = skuCount;

  // ⑧ 本 Session 刻意不做的两个端点，显式登记（不静默）
  manifest.warnings.push('ℹ sizeTemplateIds 沿用模板商品（未做 sizespec→createSizeSpec 克隆）：单店场景下模板 id 在本 mall 直接可用；跨店模板需补克隆（登记为 deferred）');
  manifest.warnings.push('ℹ colorImageUrl 未生成（跳过 querySuggestSkcColorImage 第 4 个网络端点，登记为 deferred）：isColorFlag=' + isColorFlag);

  return { payload, manifest };
}
