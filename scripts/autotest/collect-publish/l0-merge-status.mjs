/**
 * L0 —— 纯函数 / 单元层（零 IO、零网络、不 import 任何会开库的模块）
 *
 * 被测：`server/publish-template-merge.mjs`（骨架×肉合并、CORR-002 匹配、键集门禁、换算/区间）、
 *       `server/publish-status.mjs`（五态折叠、失败优先 CORR-004）。
 *
 * 断言口径：每条 check 失败即层失败（run-all 在该层 fail-fast）。禁止恒真断言 —— 每条断言都带
 * 「能区分实现与**变异体**」的判别力（见 scripts/autotest/collect-publish/red-green.mjs 的变异击杀矩阵）。
 *
 * 运行：node scripts/autotest/collect-publish/l0-merge-status.mjs
 */

import { collector, load, ROOT } from './harness.mjs';

const c = collector('L0');
// 变异体/回归可能让某个断言抛异常；此时必须**仍然**产出可解析的 AUTOTEST-RESULT（把已记录的断言
// 与终止原因一起交出来），否则「套件崩溃」会被误读成「本层通过」。
process.on('uncaughtException', (e) => { c.check('AT-L0-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });
process.on('unhandledRejection', (e) => { c.check('AT-L0-ABORT', '套件在断言执行中异常终止（用例/变异体触发）', false, String(e?.stack ?? e).slice(0, 600)); c.emit({ aborted: true }); process.exit(1); });

const merge = await load('server/publish-template-merge.mjs');
const status = await load('server/publish-status.mjs');

// ── 夹具（fixture）───────────────────────────────────────────────────────────
/** 采集肉（envelope）正常样本：有尺寸重量、有规格值、有货号 */
const MEAT_OK = {
  fetchStatus: 'ok',
  goodsId: '9001',
  identity: { title: '采集标题A', titleEn: 'Collected A' },
  carousel: {
    bannerList: [
      { url: 'https://img.kwcdn.com/src/a1.jpg', width: 800, height: 800 },
      { url: 'https://img.kwcdn.com/src/a2.jpg', width: 800, height: 600 },
    ],
  },
  skus: {
    skuList: [
      { skuId: 111, thumbUrl: 'https://img.kwcdn.com/src/s1.jpg', skuExt: 'EXT-1', specs: [{ specKeyId: 3001, specValue: '80*120cm' }] },
      { skuId: 222, thumbUrl: 'https://img.kwcdn.com/src/s2.jpg', skuExt: 'EXT-2', specs: [{ specKeyId: 3001, specValue: '100*150cm' }] },
    ],
    specDimensions: [{ specKeyId: 3001, specKeyShowName: '尺码', values: ['80*120cm', '100*150cm'] }],
  },
  dimensionsWeight: {
    _status: 'ok', volumeLen: 40, volumeWidth: 30, volumeHeight: 2, volumeUnit: null,
    weightValue: 0.14, netWeightValue: 0.12, weightUnit: null,
  },
  extCode: { value: 'EXT-1', source: 'mPids' },
  pricing: { listPrice: 25.95, supplierPrice: 8.64, suggestedPrice: 22.8 },
  provenance: { fetchStatus: 'ok', notAvailable: [] },
};

/** 本店模板骨架样本（`productSkcSpecList` 非全 0；SKU 规格键与肉可比） */
function tplFixture(over = {}) {
  const sku = (id, specName, price, suggested, vol, weight) => ({
    productSkuId: id,
    thumbUrl: 'https://img.kwcdn.com/tpl/s' + id + '.jpg',
    extCode: 'TPL-EXT-' + id,
    currencyType: 'CNY',
    productSkuSpecList: [{ parentSpecId: 3001, parentSpecName: '尺码', specId: 1546000, specName }],
    supplierPrice: price,
    productSkuSuggestedPrice: { suggestedPrice: suggested, suggestedPriceCurrencyType: 'CNY' },
    productSkuMultiPack: {},
    productSkuWhExtAttr: {
      productSkuVolume: { len: vol[0], width: vol[1], height: vol[2] },
      productSkuWeight: { value: weight },
      productSkuBarCodes: [{ barCode: 'BC-' + id }],
      productSkuSensitiveAttr: { isSensitive: 0 },
      productSkuSensitiveLimit: { maxBatteryCapacity: null },
    },
  });
  return {
    productName: '模板商品（fixture）',
    categories: {
      cat1: { catId: 9711, catName: '家居、厨房用品' },
      cat2: { catId: 12015, catName: '家居装饰' },
      cat3: { catId: 12253, catName: '门口地垫' },
      catType: { catId: 0 },
    },
    sizeTemplateId: 21,
    sizeTemplateIds: [21, 22],
    materialImgUrl: 'https://img.kwcdn.com/tpl/material.jpg',
    carouselImageUrls: ['https://img.kwcdn.com/tpl/c1.jpg'],
    productPropertyList: [{ templatePid: 1, pid: 4, refPid: 20, propName: '护理说明', vid: 2211, propValue: '机洗' }],
    productSpecPropertyVOS: [],
    productWhExtAttr: {},
    productSaleExtAttr: {},
    productLocalExtAttr: {},
    productSkcList: [{
      extCode: 'SKC-TPL',
      previewImgUrls: [],
      colorImageUrl: null,
      productSkcSpecList: [{ parentSpecId: 3001, parentSpecName: '尺码', specId: 1546000, specName: '80*120cm' }],
      productSkcWhExtAttr: { isBasePlate: 0 },
      productSkuList: [
        sku(90001, '80*120cm', 864, 2280, [400, 300, 20], 140000),
        sku(90002, '100*150cm', 1350, 3800, [500, 400, 20], 200000),
      ],
    }],
    ...over,
  };
}

const meatOf = (env, row = {}) => merge.meatFromDetailJson(env, row);

// ── AT-L0-01 常量表（唯一来源，冻结）────────────────────────────────────────
{
  const f = merge.CONVERSION_FACTORS;
  const u = merge.MEAT_UNIT_ASSUMPTIONS;
  const r = merge.RANGE_GUARD;
  c.check('AT-L0-01',
    '换算常量/单位假设/区间带 是冻结常量且取值为权威口径（100/10/1000）',
    f.price === 100 && f.volume === 10 && f.weight === 1000
      && u.price === 'yuan' && u.volume === 'cm' && u.weight === 'kg'
      && Array.isArray(r.volume) && Array.isArray(r.weight) && Array.isArray(r.price)
      && Object.isFrozen(f) && Object.isFrozen(u),
    `factors=${f.price}/${f.volume}/${f.weight} units=${u.price}/${u.volume}/${u.weight} frozen=${Object.isFrozen(f)}`,
    'R-05 / CONVERSION_FACTORS');
}

// ── AT-L0-02 换算：假设单位用权威常量；声明单位 factor=1；浮点收敛 ──────────
{
  const assumedPrice = merge.convertMeatValue('price', 11.48, null);
  const assumedVol = merge.convertMeatValue('volume', 40, null);
  const assumedWt = merge.convertMeatValue('weight', 0.14, null);
  const declaredMm = merge.convertMeatValue('volume', 400, 'mm');
  const declaredG = merge.convertMeatValue('weight', 140000, 'g');
  c.check('AT-L0-02',
    'convertMeatValue：未声明单位按权威常量换算，声明单位 factor=1，浮点已收敛',
    assumedPrice.factor === 100 && assumedPrice.value === 1148
      && assumedVol.factor === 10 && assumedVol.value === 400
      && assumedWt.factor === 1000 && assumedWt.value === 140
      && declaredMm.factor === 1 && declaredMm.value === 400 && declaredMm.assumed === false
      && declaredG.factor === 1 && declaredG.value === 140000
      && String(assumedWt.value) === '140',
    `price=${assumedPrice.value}(${assumedPrice.factor}) vol=${assumedVol.value}(${assumedVol.factor}) weight=${assumedWt.value}(${assumedWt.factor}) mm=${declaredMm.value}(${declaredMm.factor}) g=${declaredG.value}(${declaredG.factor})`,
    'R-05 / P-06');
}

// ── AT-L0-03 换算缺数值 → 显式抛（不得用默认值伪造，R-04）──────────────────
{
  const cases = [null, undefined, '', 'abc'];
  const thrown = cases.map((v) => { try { merge.convertMeatValue('price', v, null); return 'NO-THROW'; } catch (e) { return /不得用默认值伪造/.test(e.message) ? 'throw' : 'other:' + e.message; } });
  c.check('AT-L0-03',
    'convertMeatValue：缺数值/非数一律显式抛（拒绝 0/默认值伪造）',
    thrown.every((x) => x === 'throw'),
    'cases=' + JSON.stringify(cases) + ' → ' + thrown.join(','),
    'R-04');
}

// ── AT-L0-04 区间断言：越界抛 / 带内过（含边界值）──────────────────────────
{
  let outOfRangeMsg = '';
  try { merge.assertRange('volume', 100001, 'volumeLen'); } catch (e) { outOfRangeMsg = e.message; }
  let inRangeOk = true;
  try { merge.assertRange('volume', 100000, 'volumeLen'); merge.assertRange('weight', 140000, 'weightValue'); merge.assertRange('price', 2280, 'suggestedPrice'); } catch { inRangeOk = false; }
  c.check('AT-L0-04',
    'assertRange：越界显式抛（含字段名与区间），带内与边界值通过',
    /量级越界/.test(outOfRangeMsg) && /volumeLen=100001/.test(outOfRangeMsg) && inRangeOk,
    `越界消息=${outOfRangeMsg.slice(0, 120)} | 带内通过=${inRangeOk}`,
    'R-05 / C-04');
}

// ── AT-L0-05 主销售规格 4 键投影（取自**模板**）─────────────────────────────
{
  const tpl = tplFixture();
  const tplSkc = tpl.productSkcList[0];
  tplSkc.productSkcSpecList = [
    { parentSpecId: 3001, parentSpecName: '尺码', specId: 1546000, specName: '80*120cm', extraIgnored: 'x' },
    { parentSpecId: 3002, parentSpecName: '颜色', specId: 77, specName: '红' },
  ];
  const out = merge.mainProductSkuSpecReqsFromTemplate(tplSkc);
  const keys = [...new Set(out.flatMap((x) => Object.keys(x)))].sort().join(',');
  c.check('AT-L0-05',
    'mainProductSkuSpecReqsFromTemplate：恰 4 键投影（parentSpecId/parentSpecName/specId/specName），多键不带出',
    out.length === 2 && keys === 'parentSpecId,parentSpecName,specId,specName'
      && out[0].specName === '80*120cm' && out[1].parentSpecName === '颜色' && !('extraIgnored' in out[0]),
    `n=${out.length} keys=${keys}`,
    'R-08 / 权威 :246');
}

// ── AT-L0-06 主销售规格：列表缺失→显式拒绝；全 0 占位→原样透传（不静默也不误拦）────
{
  const empty = (() => { try { merge.mainProductSkuSpecReqsFromTemplate({ productSkcSpecList: [] }); return 'NO-THROW'; } catch (e) { return e.message; } })();
  let zero = null;
  try {
    zero = merge.mainProductSkuSpecReqsFromTemplate({
      productSkcSpecList: [{ parentSpecId: 0, parentSpecName: '', specId: 0, specName: '', unitSpecName: null }],
    });
  } catch (e) { zero = 'THROW:' + e.message; }
  c.check('AT-L0-06',
    '主销售规格：列表缺失 → 显式拒绝（消息含原因，不产出空数组）；全 0 占位 → 按权威 :246 原样透传 4 键',
    /主销售规格为空/.test(empty) && /R-08/.test(empty)
      && Array.isArray(zero) && zero.length === 1
      && zero[0].parentSpecId === 0 && zero[0].specId === 0
      && Object.keys(zero[0]).join(',') === 'parentSpecId,parentSpecName,specId,specName',
    `empty=${empty.slice(0, 60)} | zero=${JSON.stringify(zero).slice(0, 110)}`,
    'R-08 / 8ba4917');
}

// ── AT-L0-07 类目模板属性富化（父命中+值命中 → 回填 6 键并清空 valueUnit）───
{
  const reqs = [{ parentSpecId: 7, specId: 9, valueUnit: 'cm', pid: 0, refPid: 0, templatePid: 0 }];
  merge.enrichSpecPropertyReqs(reqs, [{
    parentSpecId: 7, pid: 1, refPid: 2, templatePid: 4,
    values: [{ specId: 9, vid: 3, extendInfo: 'ext', group: { id: 5, name: '棉组' } }],
  }]);
  const hit = reqs[0];
  const reqs2 = [{ parentSpecId: 8, specId: 10, valueUnit: 'cm', pid: 0, refPid: 0, templatePid: 0 }];
  merge.enrichSpecPropertyReqs(reqs2, [{ parentSpecId: 8, pid: 11, refPid: 12, templatePid: 14, values: [] }]);
  c.check('AT-L0-07',
    'enrichSpecPropertyReqs：父+值命中回填 pid/refPid/templatePid/vid/valueExtendInfo/valueGroup*，值未命中只回填前 3 键',
    hit.pid === 1 && hit.refPid === 2 && hit.templatePid === 4 && hit.vid === 3 && hit.valueExtendInfo === 'ext'
      && hit.valueGroupId === 5 && hit.valueGroupName === '棉组' && hit.valueUnit === ''
      && reqs2[0].pid === 11 && reqs2[0].refPid === 12 && reqs2[0].templatePid === 14 && reqs2[0].vid === undefined,
    `hit=${JSON.stringify(hit)} | miss=${JSON.stringify(reqs2[0])}`,
    'R-07 / 权威 :343-355');
}

// ── AT-L0-08 肉闸门：fetchStatus !== ok 直接抛（带真实取值与 errorCode）────
{
  const bad = { ...MEAT_OK, fetchStatus: 'rate_limited', fetchError: { errorCode: 406008, httpStatus: 429 } };
  let msg = '';
  try { meatOf(bad); } catch (e) { msg = e.message; }
  let msg2 = '';
  try { meatOf({ ...MEAT_OK, fetchStatus: 'parse_error' }); } catch (e) { msg2 = e.message; }
  c.check('AT-L0-08',
    'meatFromDetailJson：fetchStatus!==ok 一律拒绝（消息带真实 fetchStatus 与 errorCode）',
    /fetchStatus=rate_limited/.test(msg) && /406008/.test(msg) && /429/.test(msg) && /fetchStatus=parse_error/.test(msg2),
    `rate_limited → ${msg.slice(0, 140)}`,
    'R-03');
}

// ── AT-L0-09 肉字段抽取（标题/轮播/SKU/规格维度/尺寸状态/货号/列表价）─────
{
  const m = meatOf(MEAT_OK, { goods_id: '9001', title: 'row 标题' });
  const okAll = m.goodsId === '9001' && m.productName === '采集标题A' && m.productNameEn === 'Collected A'
    && m.carouselImageUrls.length === 2 && m.carouselImageUrls[0] === 'https://img.kwcdn.com/src/a1.jpg'
    && m.images.length === 2 && m.images[0].width === 800 && m.images[0].height === 800
    && m.skuRows.length === 2 && m.skuRows[0].productSkuId === 111 && m.skuRows[1].skuImage === 'https://img.kwcdn.com/src/s2.jpg'
    && m.skuRows[0].specs['3001'] === '80*120cm' && m.skuRows[0].extCode === 'EXT-1'
    && m.skuRows[0].supplierPrice === 8.64 && m.skuRows[0].suggestedPrice === 22.8
    && m.skuRows[0].volumeLen === 40 && m.skuRows[0].weightValue === 0.14 && m.skuRows[0].netWeightValue === 0.12
    && m.skuSpecs.length === 1 && m.skuSpecs[0].parentSpecId === 3001 && m.skuSpecs[0].parentSpecName === '尺码'
    && m.dimensionsStatus === 'ok' && m.extCode.value === 'EXT-1' && m.listPrice === 25.95;
  const fallbackTitle = meatOf({ ...MEAT_OK, identity: undefined, goodsId: undefined }, { goods_id: 'X', title: 'row 兜底标题' }).productName;
  c.check('AT-L0-09',
    'meatFromDetailJson：肉字段逐项来自采集（标题/英文名/轮播+宽高/SKU 图与规格值/货号/价/尺寸重量/维度/列表价），标题可回退行',
    okAll && fallbackTitle === 'row 兜底标题',
    `skuRows[0]=${JSON.stringify(m.skuRows[0]).slice(0, 200)} | 兜底标题=${fallbackTitle}`,
    'G4 肉来源');
}

// ── AT-L0-10 SKC/SKU 键集门禁（多键/缺键/半托分支）─────────────────────────
{
  const good = [{ previewImgUrls: [], productSkcCarouselImageI18nReqs: [], extCode: '', mainProductSkuSpecReqs: [], productSkuReqs: [], productSkcId: 0, isBasePlate: 0, colorImageUrl: null }];
  let okMsg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(good); } catch (e) { okMsg = e.message; }
  const extra = JSON.parse(JSON.stringify(good)); extra[0].unexpectedKey = 1;
  let extraMsg = '';
  try { merge.assertAuthoritativeSkcSkuShape(extra); } catch (e) { extraMsg = e.message; }
  const missing = JSON.parse(JSON.stringify(good)); delete missing[0].colorImageUrl;
  let missingMsg = '';
  try { merge.assertAuthoritativeSkcSkuShape(missing); } catch (e) { missingMsg = e.message; }
  const skuBase = {
    thumbUrl: '', productSkuThumbUrlI18nReqs: [], extCode: '', currencyType: 'CNY', productSkuSpecReqs: [],
    productSkuId: 0, productSkuSuggestedPriceReq: {}, productSkuWhExtAttrReq: {}, productSkuMultiPackReq: {},
    productSkuNonAuditExtAttrReq: {},
  };
  const m0 = JSON.parse(JSON.stringify(good)); m0[0].productSkuReqs = [{ ...skuBase, supplierPrice: 1 }];
  let m0msg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(m0, { mallType: 0 }); } catch (e) { m0msg = e.message; }
  const m1 = JSON.parse(JSON.stringify(good));
  m1[0].productSkuReqs = [{ ...skuBase, siteSupplierPrices: [], productSkuStockQuantityReq: {} }];
  let m1msg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(m1, { mallType: 1 }); } catch (e) { m1msg = e.message; }
  let m1Wrong = '';
  try { merge.assertAuthoritativeSkcSkuShape(m1, { mallType: 0 }); } catch (e) { m1Wrong = e.message; }
  c.check('AT-L0-10',
    'assertAuthoritativeSkcSkuShape：合法键集通过；多键/缺键即抛；半托(mallType=1)专属键只在 1 下合法',
    okMsg === 'pass' && /多\[unexpectedKey\]/.test(extraMsg) && /缺\[colorImageUrl\]/.test(missingMsg)
      && m0msg === 'pass' && m1msg === 'pass' && /多\[siteSupplierPrices/.test(m1Wrong),
    `ok=${okMsg} extra=${extraMsg.slice(0, 60)} missing=${missingMsg.slice(0, 60)} m1@0=${m1Wrong.slice(0, 70)}`,
    'ARCH-001');
}

// ── AT-L0-20/21 货号值类型（阻塞 D）：真实 skuExt 是“对象”而不是货号 ─────
// 夹具直接取**真库的真实形态**（真库 4/4 条 SKU 全为 dict），**不再手写字符串假形态** ——
// 上一轮就是因为夹具写成 'EXT-1'（字符串）而真数据是对象，L0/L1 全绿、真 draft/save 必红。
{
  const REAL_SKU_EXT = { salePrice: '2595', skuModel: 'CPv%2Br5LWgAQz', isOnsale: '1', limitQuantity: '5', unitMainPrice: '0' };
  const skcBase = [{ previewImgUrls: [], productSkcCarouselImageI18nReqs: [], extCode: '', mainProductSkuSpecReqs: [], productSkuReqs: [], productSkcId: 0, isBasePlate: 0, colorImageUrl: null }];
  const skuBase = { thumbUrl: '', productSkuThumbUrlI18nReqs: [], extCode: '', currencyType: 'CNY', productSkuSpecReqs: [], productSkuId: 0, productSkuSuggestedPriceReq: {}, productSkuWhExtAttrReq: {}, productSkuMultiPackReq: {}, productSkuNonAuditExtAttrReq: {} };

  const gateOk = JSON.parse(JSON.stringify(skcBase));
  gateOk[0].productSkuReqs = [{ ...skuBase }];
  let gateOkMsg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(gateOk); } catch (e) { gateOkMsg = e.message; }
  const gateObj = JSON.parse(JSON.stringify(skcBase));
  gateObj[0].productSkuReqs = [{ ...skuBase, extCode: REAL_SKU_EXT }];
  let gateObjMsg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(gateObj); } catch (e) { gateObjMsg = e.message; }
  const gateNull = JSON.parse(JSON.stringify(skcBase));
  gateNull[0].productSkuReqs = [{ ...skuBase, extCode: null }];
  let gateNullMsg = 'pass';
  try { merge.assertAuthoritativeSkcSkuShape(gateNull); } catch (e) { gateNullMsg = e.message; }

  // 肉投影必须把对象归一为 string
  const skuListObj = JSON.parse(JSON.stringify(MEAT_OK.skus.skuList));
  skuListObj[0].skuExt = REAL_SKU_EXT;
  const meatObj = meatOf({ ...MEAT_OK, skus: { ...MEAT_OK.skus, skuList: skuListObj } });
  const meatStr = meatOf(MEAT_OK);
  const objType = typeof meatObj.skuRows[0].extCode;

  c.check('AT-L0-20',
    '门禁：assertAuthoritativeSkcSkuShape 在 extCode 为【对象】（真库真实形态）/null 时抛「值类型」错，字符串（含空串）通过',
    gateOkMsg === 'pass' && /值类型/.test(gateObjMsg) && /实为 object/.test(gateObjMsg) && /值类型/.test(gateNullMsg),
    `ok=${gateOkMsg} obj=${gateObjMsg.slice(0, 90)} null=${gateNullMsg.slice(0, 60)}`,
    'ARCH-001 / 阻塞 D');

  c.check('AT-L0-21',
    '归一：meatFromDetailJson 把对象型 skuExt 投影为 string（真库形态不再透传对象）；toExtCodeString 覆盖对象/字符串/null/带货号键对象',
    objType === 'string' && meatObj.skuRows[0].extCode === '' && meatStr.skuRows[0].extCode === 'EXT-1'
      && merge.toExtCodeString(REAL_SKU_EXT) === '' && merge.toExtCodeString('A-1') === 'A-1'
      && merge.toExtCodeString(null) === '' && merge.toExtCodeString({ extCode: 'B-2' }) === 'B-2'
      && merge.toExtCodeString(12345) === '12345',
    `对象型肉行 extCode=${JSON.stringify(meatObj.skuRows[0].extCode)}(typeof=${objType}) 字符串型=${meatStr.skuRows[0].extCode} toExtCodeString(对象)=${JSON.stringify(merge.toExtCodeString(REAL_SKU_EXT))}`,
    '阻塞 D / 权威 collectProductPublish.js#L212');
}

// ── AT-L0-11/12/13 合并：骨架来自模板、肉覆盖、规格 memo + 富化恰 1 次 ──────
{
  const tpl = tplFixture();
  const meat = meatOf(MEAT_OK);
  const enrichCalls = [];
  const specCalls = [];
  const built = await merge.buildMergedPayload({
    templateDetail: tpl,
    meat,
    templateProductId: 52954041891,
    mallType: 0,
    draftId: null,
    resolveSpecId: async (pid, name) => { specCalls.push(pid + '|' + name); return 5000 + specCalls.length; },
    enrich: async (catId) => { enrichCalls.push(catId); return [{ parentSpecId: 3001, pid: 61, refPid: 62, templatePid: 63, values: [{ specId: 5001, vid: 64, extendInfo: 'e', group: { id: 65, name: 'G' } }] }]; },
  });
  const { payload, manifest } = built;
  const cats = Object.keys(tpl.categories).length;
  const specKeys = Object.keys(payload.productSpecPropertyReqs[0] ?? {}).sort().join(',');
  // 骨架属性经 builder 的 normalizeProps 投影为提交侧 productPropertyReqs（详情 productPropertyList → 提交 Req）
  const prop0 = payload.productPropertyReqs?.[0] ?? {};
  c.check('AT-L0-11',
    'buildMergedPayload：骨架取自模板（lastCatId=模板最深类目 / sizeTemplateIds / productPropertyReqs 投影模板属性 / manifest.skeletonSource=template）',
    Number(payload.lastCatId) === 12253
      && JSON.stringify(payload.sizeTemplateIds) === JSON.stringify(tpl.sizeTemplateIds)
      && payload.productPropertyReqs.length === tpl.productPropertyList.length
      && prop0.propName === '护理说明' && prop0.propValue === '机洗' && prop0.templatePid === 1 && prop0.pid === 4
      && manifest.counts.catKeys === cats && manifest.skeletonSource === 'template'
      && manifest.templateProductId === 52954041891,
    `lastCatId=${payload.lastCatId} sizeTemplateIds=${JSON.stringify(payload.sizeTemplateIds)} productPropertyReqs=${payload.productPropertyReqs.length}件/${prop0.propName}=${prop0.propValue} catKeys=${manifest.counts.catKeys} skeletonSource=${manifest.skeletonSource}`,
    'G4 骨架来源');
  c.check('AT-L0-12',
    'buildMergedPayload：肉覆盖（productName/carouselImageUrls/materialImgUrl/SKU thumbUrl/SKC extCode）+ 详情页装饰由肉轮播重建',
    payload.productName === '采集标题A'
      && JSON.stringify(payload.carouselImageUrls) === JSON.stringify(meat.carouselImageUrls)
      && payload.materialImgUrl === 'https://img.kwcdn.com/src/a1.jpg'
      && payload.productSkcReqs[0].productSkuReqs[0].thumbUrl === 'https://img.kwcdn.com/src/s1.jpg'
      && payload.productSkcReqs[0].extCode === 'EXT-1'
      && payload.goodsLayerDecorationReqs.length === 2
      && payload.goodsLayerDecorationReqs[0].contentList[0].imgUrl === 'https://img.kwcdn.com/src/a1.jpg'
      && payload.goodsLayerDecorationReqs[0].contentList[0].textModuleDetails.fontColor === '#000000'
      && manifest.warnings.some((w) => /textModuleDetails/.test(w))
      && manifest.counts.skc === 1 && manifest.counts.sku === 2,
    `name=${payload.productName} 装饰层=${payload.goodsLayerDecorationReqs.length} counts=${JSON.stringify(manifest.counts)}`,
    'G4 肉来源 / 权威 :290-304');
  c.check('AT-L0-13',
    'buildMergedPayload：规格值走注入回调 + 同 (parentSpecId,值) 去重 memo + 富化恰 1 次且 catId=lastCatId',
    payload.productSpecPropertyReqs.length === 2
      && specKeys === 'groupId,parentSpecId,parentSpecName,pid,propName,propValue,refPid,specId,specLangSimpleList,specName,templatePid,valueExtendInfo,valueGroupId,valueGroupName,valueUnit,vid'
      && specCalls.length === 2 && new Set(specCalls).size === 2
      && payload.productSkcReqs[0].productSkuReqs.every((s) => s.productSkuSpecReqs.length === 1)
      && enrichCalls.length === 1 && enrichCalls[0] === 12253
      && manifest.enrich.called === 1 && manifest.enrich.resolvedSpecIds === 2
      && payload.productSpecPropertyReqs[0].pid === 61 && payload.productSpecPropertyReqs[0].vid === 64,
    `specCalls=${specCalls.length} enrichCalls=${enrichCalls.length}(${enrichCalls}) resolvedMemo=${manifest.enrich.resolvedSpecIds}`,
    'P-04 / R-07 / C-05');
}

// ── AT-L0-14 骨架行集合由采集肉决定（CORR-002 修订）────────────────────────
{
  // 真机取证：模板 SKU 规格值是卖家侧（40cmX60cm），采集肉是买家侧渲染串（31.49*47.24 英寸 / 80*120 厘米），
  // 值域天然不同。旧口径「逐字全等否则拒绝」会把真商品全部拒掉；新口径：行集合由肉决定，模板只供骨架属性。
  const tpl = tplFixture();
  tpl.productSkcList[0].productSkuList = [tpl.productSkcList[0].productSkuList[0]];
  tpl.productSkcList[0].productSkuList[0].productSkuSpecList = [{ parentSpecId: 3001, parentSpecName: '尺码', specId: 1, specName: '40cmX60cm' }];
  let msg = '';
  let built = null;
  try {
    built = await merge.buildMergedPayload({
      templateDetail: tpl, meat: meatOf(MEAT_OK), resolveSpecId: async () => 1, enrich: async () => [],
    });
  } catch (e) { msg = e.message; }
  const skus = built?.payload?.productSkcReqs?.[0]?.productSkuReqs ?? [];
  const names = skus.map((x) => x.productSkuSpecReqs?.[0]?.specName);
  const main = built?.payload?.productSkcReqs?.[0]?.mainProductSkuSpecReqs ?? [];

  // 负向：模板 SKU 规格表为空（无可比键）同样不得以「按下标映射」为由拒绝
  let msg2 = '';
  let built2 = null;
  try {
    const tpl2 = tplFixture();
    tpl2.productSkcList[0].productSkuList = tpl2.productSkcList[0].productSkuList.slice(0, 2);
    tpl2.productSkcList[0].productSkuList.forEach((x) => { x.productSkuSpecList = []; });
    built2 = await merge.buildMergedPayload({ templateDetail: tpl2, meat: meatOf(MEAT_OK), resolveSpecId: async () => 1, enrich: async () => [] });
  } catch (e) { msg2 = e.message; }
  c.check('AT-L0-14',
    '骨架行集合由采集肉决定：模板规格值与肉值域不同（或无可比键）→ 不再拒绝；SKU 行数=肉行数、规格值取肉、'
      + '主销售规格取肉首行，并逐行登记「骨架属性回退模板」告警（不静默）',
    !msg && !msg2 && skus.length === 2 && names.join(',') === '80*120cm,100*150cm'
      && main.length === 1 && main[0].parentSpecId === 3001 && main[0].specName === '80*120cm'
      && (built?.manifest?.warnings ?? []).some((w) => /回退模板/.test(w)),
    `规格不等 → skus=${JSON.stringify(names)} main=${JSON.stringify(main)} 告警=${(built?.manifest?.warnings ?? []).length} 项`
      + ` || 无可比键 → skus2=${built2?.payload?.productSkcReqs?.[0]?.productSkuReqs?.length ?? 'ERR'} ${msg2.slice(0, 60)}`,
    'CORR-002 修订 / 2026-11-19 真机取证（草稿 45707147291）');
}

// ── AT-L0-15 尺寸重量：not_available 回退模板并登记；模板也没有 → 拒绝 ─────
{
  const tpl = tplFixture();
  const naEnv = { ...MEAT_OK, dimensionsWeight: { _status: 'not_available', volumeLen: null, volumeWidth: null, volumeHeight: null, volumeUnit: null, weightValue: null, netWeightValue: null, weightUnit: null } };
  const built = await merge.buildMergedPayload({ templateDetail: tpl, meat: meatOf(naEnv), resolveSpecId: async () => 1, enrich: async () => [] });
  const wh = built.payload.productSkcReqs[0].productSkuReqs[0].productSkuWhExtAttrReq;
  // 净重：真实模板 SKU 的 productSkuNetWeight 常为 null（本例）→ 不产出该 Req 键、sources 记为 none（不伪造）
  const netAbsent = !('productSkuNetWeightReq' in wh) && built.manifest.sources.netWeight === 'none';
  // 模板显式带净重时 → 回退模板并登记 source=template
  const tplNet = tplFixture();
  tplNet.productSkcList[0].productSkuList.forEach((s) => { s.productSkuWhExtAttr.productSkuNetWeight = { value: 120000 }; });
  const builtNet = await merge.buildMergedPayload({ templateDetail: tplNet, meat: meatOf(naEnv), resolveSpecId: async () => 1, enrich: async () => [] });
  const whNet = builtNet.payload.productSkcReqs[0].productSkuReqs[0].productSkuWhExtAttrReq;
  const tplNoDim = tplFixture();
  tplNoDim.productSkcList[0].productSkuList.forEach((s) => { s.productSkuWhExtAttr.productSkuVolume = null; s.productSkuWhExtAttr.productSkuWeight = null; });
  let msg = '';
  try { await merge.buildMergedPayload({ templateDetail: tplNoDim, meat: meatOf(naEnv), resolveSpecId: async () => 1, enrich: async () => [] }); } catch (e) { msg = e.message; }
  c.check('AT-L0-15',
    '尺寸重量 not_available：回退模板值（source=template + 告警登记）；模板也缺 → 显式拒绝（不用 0 伪造）；净重缺则既不产出也不伪造',
    wh.productSkuVolumeReq.len === 400 && wh.productSkuWeightReq.value === 140000
      && built.manifest.sources.volume === 'template' && built.manifest.sources.weight === 'template'
      && built.manifest.warnings.some((w) => /not_available/.test(w))
      && netAbsent && whNet.productSkuNetWeightReq.value === 120000 && builtNet.manifest.sources.netWeight === 'template'
      && /尺寸重量缺失/.test(msg) && /不得用 0\/默认值伪造/.test(msg),
    `vol=${wh.productSkuVolumeReq.len} weight=${wh.productSkuWeightReq.value} sources=${built.manifest.sources.volume}/${built.manifest.sources.weight}/${built.manifest.sources.netWeight} 模板净重回退=${whNet.productSkuNetWeightReq?.value} 拒因=${msg.slice(0, 70)}`,
    'R-04 / OP-01');
}

// ── AT-L0-16 价格：肉缺 → 模板；都缺 → 0 + 告警（对齐权威 `|| 0`）──────────
{
  const tpl = tplFixture();
  const noPrice = { ...MEAT_OK, pricing: { listPrice: null, supplierPrice: null, suggestedPrice: null } };
  const b1 = await merge.buildMergedPayload({ templateDetail: tpl, meat: meatOf(noPrice), resolveSpecId: async () => 1, enrich: async () => [] });
  const sku1 = b1.payload.productSkcReqs[0].productSkuReqs[0];
  const tplNoPrice = tplFixture();
  tplNoPrice.productSkcList[0].productSkuList.forEach((s) => { s.supplierPrice = null; s.productSkuSuggestedPrice = null; });
  const b2 = await merge.buildMergedPayload({ templateDetail: tplNoPrice, meat: meatOf(noPrice), resolveSpecId: async () => 1, enrich: async () => [] });
  const sku2 = b2.payload.productSkcReqs[0].productSkuReqs[0];
  c.check('AT-L0-16',
    '价格：肉缺供应商价时取模板值（source=template + 告警）；模板也缺按 0 写入并告警（不静默）',
    sku1.supplierPrice === 864 && sku1.productSkuSuggestedPriceReq.suggestedPrice === 2280
      && b1.manifest.sources.price === 'template' && b1.manifest.warnings.some((w) => /取自模板商品/.test(w))
      && sku2.supplierPrice === 0 && sku2.productSkuSuggestedPriceReq.suggestedPrice === 0
      && b2.manifest.warnings.some((w) => /按 0 写入/.test(w)),
    `肉缺→模板: supplier=${sku1.supplierPrice} suggested=${sku1.productSkuSuggestedPriceReq.suggestedPrice} | 都缺→${sku2.supplierPrice}/${sku2.productSkuSuggestedPriceReq.suggestedPrice}`,
    'CORR-001 / 权威 || 0');
}

// ── AT-L0-17 采集列表价：显式承载 + 登记为「已知不消费」（非死字段）────────
{
  const tpl = tplFixture();
  const b = await merge.buildMergedPayload({ templateDetail: tpl, meat: meatOf(MEAT_OK), resolveSpecId: async () => 1, enrich: async () => [] });
  c.check('AT-L0-17',
    '采集列表价 listPrice 显式承载 + 登记 sources.listPrice=meat + 明示「已知不消费」并说明价格真源',
    b.manifest.collectedListPrice === 25.95 && b.manifest.sources.listPrice === 'meat'
      && b.manifest.warnings.some((w) => /不被消费/.test(w) && /supplierPrice\/suggestedPrice/.test(w))
      && !('listPrice' in b.payload),
    `collectedListPrice=${b.manifest.collectedListPrice} sources.listPrice=${b.manifest.sources.listPrice} payloadHasListPrice=${'listPrice' in b.payload}`,
    'CORR-001');
}

// ── AT-L0-18 状态折叠五态 + CORR-004（失败优先）+ 最新优先 ─────────────────
{
  const rows = [
    { task_type: 'publishFromCollect', item_key: 'G1', ok: 1, skipped: 0, dry_run: 0, at: 't5', batch_id: 'b5', message: '已存草稿 55' },
    { task_type: 'publishFromCollect', item_key: 'G2', ok: 0, skipped: 0, dry_run: 1, at: 't4', batch_id: 'b4', message: 'fetchStatus=rate_limited' },
    { task_type: 'publishFromCollect', item_key: 'G3', ok: 1, skipped: 0, dry_run: 1, at: 't3', batch_id: 'b3', message: '演练' },
    { task_type: 'publishFromCollect', item_key: 'G4', ok: 0, skipped: 1, dry_run: 0, at: 't2', batch_id: 'b2', message: '跳过' },
    { task_type: 'publishFromCollect', item_key: 'G1', ok: 0, skipped: 0, dry_run: 0, at: 't1', batch_id: 'b1', message: '旧失败（应被最新遮蔽）' },
    { task_type: 'publishFromCollect', item_key: 'G5', ok: 0, skipped: 0, dry_run: 0, at: 't0', batch_id: 'b0', message: '失败' },
  ];
  const r = status.publishStatesFromLog(rows);
  const s = r.states;
  c.check('AT-L0-18',
    'publishStatesFromLog：五态折叠（drafted/dry_run/skipped/failed）+ CORR-004 失败演练判 failed + 同 goodsId 取最新一行',
    r.taskType === 'publishFromCollect'
      && s.G1.state === 'drafted' && s.G1.batchId === 'b5' && s.G1.message === '已存草稿 55'
      && s.G2.state === 'failed' && s.G2.dryRun === true && s.G2.ok === false
      && s.G3.state === 'dry_run' && s.G4.state === 'skipped' && s.G5.state === 'failed'
      && status.PUBLISH_STATES.join(',') === 'pending,dry_run,drafted,failed,skipped',
    `states=${JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.state])))}`,
    'CORR-004 / 五态口径');
}

// ── AT-L0-19 counts 口径 / 异类行与空 key 忽略 / 非法入参不抛 ───────────────
{
  const rows = [
    { task_type: 'publishFromCollect', item_key: 'Q1', ok: 1, skipped: 0, dry_run: 0, at: 'a', batch_id: 'x', message: '' },
    { task_type: 'publishFromCollect', item_key: 'Q2', ok: 0, skipped: 0, dry_run: 0, at: 'a', batch_id: 'x', message: '' },
    { task_type: 'publishFromCollect', item_key: 'Q3', ok: 0, skipped: 1, dry_run: 0, at: 'a', batch_id: 'x', message: '' },
    { task_type: 'publishFromCollect', item_key: 'Q4', ok: 1, skipped: 0, dry_run: 1, at: 'a', batch_id: 'x', message: '' },
    { task_type: 'publish', item_key: 'OTHER', ok: 1, skipped: 0, dry_run: 0, at: 'a', batch_id: 'x', message: '' },
    { task_type: 'publishFromCollect', item_key: '   ', ok: 1, skipped: 0, dry_run: 0, at: 'a', batch_id: 'x', message: '' },
    null,
  ];
  const r = status.publishStatesFromLog(rows);
  const empty = status.publishStatesFromLog(null);
  const keyed = status.publishStatesFromLog([{ task_type: 'publishFromCollect', item_key: ' 7011 ', ok: 1, skipped: 0, dry_run: 0, at: 'a', batch_id: 'x', message: '' }]);
  c.check('AT-L0-19',
    'publishStatesFromLog：counts 只统计目标 taskType 的 goodsId；异类任务/空 key/空行忽略；非数组入参退化为空结果；goodsId 去空格',
    JSON.stringify(r.counts) === JSON.stringify({ drafted: 1, failed: 1, skipped: 1, dryRun: 1 })
      && !('OTHER' in r.states) && !('' in r.states) && Object.keys(r.states).length === 4
      && empty.states && Object.keys(empty.states).length === 0
      && JSON.stringify(empty.counts) === JSON.stringify({ drafted: 0, failed: 0, skipped: 0, dryRun: 0 })
      && '7011' in keyed.states,
    `counts=${JSON.stringify(r.counts)} keys=${Object.keys(r.states).length} 非数组→${JSON.stringify(empty.counts)}`,
    '五态计数口径');
}

c.emit({ suite: 'l0-merge-status', root: ROOT });
