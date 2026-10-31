/**
 * 商品详情提取模块（消费者详情页 → collected-goods-detail/1.0 envelope）
 *
 * 为什么单独一个模块（载体决定）：server/sources.mjs 自述为「采集源配置」，其
 *   export 的列表页提取串只是 **列表页** rawData.store.goodsList 的 10 键投影；详情侧需要的是
 *   ① 一段浏览器侧采集串（读 mobx-state-tree 实例并轮询等待 CSR 主体）
 *   ② 一个 15 顶层键的纯函数归一化器（store → envelope，含 type 拆分 / not_available 登记）
 *   ③ 一个写库前置自检
 *   三者与「源配置」零复用，故新建本模块；这样验收脚本也能直接 import 纯函数吃 fixture，
 *   不把 SOURCES / buildUrl / throttle 依赖拉进来。
 *
 * 数据来源与读取优先级（实测，见 findings U1 / P-01 / P-02 / P-03）：
 *   - 读取优先级：window.__INITIAL_PROPS__.store（mobx-state-tree 实例，需 toJSON()，
 *     含 CSR 回填）> window.rawData.store（仅 SSR 快照，someApiCsr=true 时不回写）。
 *   - 商品主体数据源：POST /api/oak/integration/render（首屏）与
 *     POST /api/oak/integration/refresh（刷新），统一 format:A5（路径仅出现在本注释里）。
 *   - 字段真名：轮播图 store.goods.bannerList[]（原始 store.goods.gallery[]，按
 *     type∈{Carousel=1,NewCarousel=13} 拆分）；SKU 列表 store.sku[]；规格维度
 *     store.formatSkuData.skuTypeValues[]；SKC store.goods.skc[]；货号唯一候选
 *     store.moduleMap.productDetailExtensionModule.data.mPids。
 *
 * 三条禁令（红线）：
 *   - R-01：不得把 429 空壳当详情 —— store.error.errorCode===406008 或
 *     webLayoutError.status===429 命中即 fetchStatus=rate_limited + ok:false。
 *   - R-02：不得只读 rawData（SSR 快照）—— 只给 rawData 且主体为空必须判 parse_error。
 *   - R-04：不得伪造尺寸重量/货号 —— 消费者页无 typed 字段，一律登记 not_available。
 *
 * 注意：本文件**不得**出现任何以「/」开头的字符串/模板字面量（接口路径只写注释）。
 *   scripts/verify-contract-alignment.mjs 与 scripts/verify-logs-evidence.mjs 会扫
 *   server/*.mjs 的「引号后紧跟 /」字面量，新增文件必须贡献 0 条。
 */

export const DETAIL_SCHEMA = 'collected-goods-detail/1.0';

const DETAIL_KIND = 'collected-goods-detail';

// 429 实测特征值（evidence/ssr/rawdata.json 与 detail-v2-warm-dburl.json 两处实测出现）
const RATE_LIMIT_ERROR_CODE = 406008;

// 尺寸重量 7 条路径 + 价格 2 条路径：消费者详情页实测 0 命中，恒登记为 not_available
const DIMENSION_PATHS = [
  'dimensionsWeight.volumeLen',
  'dimensionsWeight.volumeWidth',
  'dimensionsWeight.volumeHeight',
  'dimensionsWeight.weightValue',
  'dimensionsWeight.netWeightValue',
  'dimensionsWeight.volumeUnit',
  'dimensionsWeight.weightUnit',
];
const PRICING_PATHS = ['pricing.supplierPrice', 'pricing.suggestedPrice'];

// identity 字段候选表（OP-01：不写死单一真名，命中即记账；候选名待成功采样确认）
const IDENTITY_CANDIDATES = {
  title: ['store.goods.title', 'store.goods.goodsName', 'store.title', 'store.pageAlt'],
  titleEn: ['store.pageAltMap.title', 'store.goods.titleEn', 'store.pageAlt'],
  brand: ['store.goods.brand'],
  mallId: ['store.mall.mallId', 'store.goods.mallId'],
};

/**
 * 浏览器侧采集串（自执行 async IIFE 字符串，把 EXTRACT_DETAIL 原样 eval 即可）。
 * 轮询等待商品主体出现（MAX_WAIT_MS=15000 / STEP_MS=300），读 window.__INITIAL_PROPS__.store
 * 并 toJSON() 优先、window.rawData.store 兜底，返回 { ok, readFrom, waitedMs, store, rawStore, url, title }。
 * readFrom / waitedMs 必须回传（[UI-observable]：DevTools 里肉眼可判「按时取到还是等超时」）。
 *
 * ⚠️ rawStore 必须裁剪（用户实测 bug）：window.rawData.store 是**页面活对象**，可达 DOM 节点
 *   （HTMLDivElement → React __reactFiber$… → stateNode 回指）⇒ 环形引用，直接 JSON.stringify 必抛
 *   「Converting circular structure to JSON」。`store` 走 mobx-state-tree 的 toJSON() 会被剥成纯数据，
 *   但 rawStore 不会。detectRateLimit(store, rawStore) 总共只读 rawStore.webLayoutError.{status,errorMsg}
 *   与 rawStore.error.{errorCode,errorMsg}，**因此裁到这两个子对象不可能改变 429 判据**，却能去掉环形引用。
 *   （本常量与 extension/collect-assistant/inject.js 的浏览器副本**逐字同步**，改一处必须改另一处。）
 */
export const EXTRACT_DETAIL = `(async () => {
  const t0 = Date.now();
  const MAX_WAIT_MS = 15000;
  const STEP_MS = 300;
  function pick() {
    const ip = window.__INITIAL_PROPS__ && window.__INITIAL_PROPS__.store;
    let store = null;
    if (ip) {
      try { store = (typeof ip.toJSON === 'function') ? ip.toJSON() : ip; } catch (e) { store = null; }
    }
    const rdRaw = (window.rawData && window.rawData.store) || null;
    const rd = rdRaw ? { webLayoutError: rdRaw.webLayoutError || null, error: rdRaw.error || null } : null;
    return { store: store, rd: rd };
  }
  function filled() {
    return !!cur.store && !!cur.store.goods && Object.keys(cur.store.goods).length > 0;
  }
  let cur = pick();
  while (!filled() && Date.now() - t0 < MAX_WAIT_MS) {
    await new Promise(function (r) { setTimeout(r, STEP_MS); });
    cur = pick();
  }
  return {
    ok: true,
    readFrom: cur.store ? 'initial_props_store' : 'rawData_store',
    waitedMs: Date.now() - t0,
    store: cur.store,
    rawStore: cur.rd,
    url: String(location.href),
    title: String(document.title || '')
  };
})()`;

/** safeStringify:start **（与 extension/collect-assistant/inject.js 的 emit() 内部副本逐字同步）
 * 带 replacer 的「永不再抛」JSON 序列化：把三类非 JSON 值替换掉并**计数**，绝不静默。
 *   函数         → '[fn]'
 *   DOM 节点      → '[dom]'（typeof Node 守卫：Node 环境 / 测试影子类均适用）
 *   已访问引用/环  → '[circular]'（WeakSet 去重）
 * 命中任意一项时，把替换次数写回根对象的 droppedNonJson（随回传对象一起回去，便于定位）。
 * 为什么单独抽成函数：inject.js 的 emit() 用它兜底，验收脚本也能直接 import 断言「不抛 + 有计数」。
 */
export function safeStringify(root) {
  const seen = new WeakSet();
  let dropped = 0;
  const json = JSON.stringify(root, function (key, value) {
    if (typeof value === 'function') { dropped++; return '[fn]'; }
    if (typeof Node !== 'undefined' && value instanceof Node) { dropped++; return '[dom]'; }
    if (value && typeof value === 'object') {
      if (seen.has(value)) { dropped++; return '[circular]'; }
      seen.add(value);
    }
    return value;
  });
  if (dropped > 0 && root && typeof root === 'object') {
    const plain = JSON.parse(json);
    plain.droppedNonJson = dropped;
    return JSON.stringify(plain);
  }
  return json;
}
/** safeStringify:end **/

/**
 * 显式检测 429 风控（R-01）。按序返回第一个命中的特征，否则 null。
 * @param {object|null} store    优先读取点（__INITIAL_PROPS__.store.toJSON()）
 * @param {object|null} rawStore SSR 快照（window.rawData.store）
 * @returns {{errorCode:number,errorMsg:string,httpStatus:number,source:'ssr'|'csr'}|null}
 */
export function detectRateLimit(store, rawStore) {
  const fallbackMsg = 'Request failed with status code 429';
  if (rawStore && rawStore.webLayoutError && rawStore.webLayoutError.status === 429) {
    return {
      errorCode: RATE_LIMIT_ERROR_CODE,
      errorMsg: rawStore.webLayoutError.errorMsg || fallbackMsg,
      httpStatus: 429,
      source: 'ssr',
    };
  }
  if (rawStore && rawStore.error && rawStore.error.errorCode === RATE_LIMIT_ERROR_CODE) {
    return {
      errorCode: RATE_LIMIT_ERROR_CODE,
      errorMsg: rawStore.error.errorMsg || fallbackMsg,
      httpStatus: 429,
      source: 'ssr',
    };
  }
  if (store && store.webLayoutError && store.webLayoutError.status === 429) {
    return {
      errorCode: RATE_LIMIT_ERROR_CODE,
      errorMsg: store.webLayoutError.errorMsg || fallbackMsg,
      httpStatus: 429,
      source: 'csr',
    };
  }
  if (store && store.error && store.error.errorCode === RATE_LIMIT_ERROR_CODE) {
    return {
      errorCode: RATE_LIMIT_ERROR_CODE,
      errorMsg: store.error.errorMsg || fallbackMsg,
      httpStatus: 429,
      source: 'csr',
    };
  }
  return null;
}

/**
 * 轮播图拆分（R-02/§7-3）：优先用成品 store.goods.bannerList；为空则自行按
 * type∈{1,13} 从 store.goods.gallery 拆分（拦原始 render 响应时没有 bannerList）。
 * _bannerSource 只用于填 pathsUsed，不出现在 envelope 里。
 * @param {object|null} goods store.goods
 */
export function splitCarousel(goods) {
  const g = (goods && Array.isArray(goods.gallery))
    ? goods.gallery.slice().sort((a, b) => (Number(a && a.priority) || 0) - (Number(b && b.priority) || 0))
    : [];
  const fromGallery = g.filter((x) => x && (x.type === 1 || x.type === 13));
  const hasBanner = !!(goods && Array.isArray(goods.bannerList) && goods.bannerList.length);
  const bannerList = hasBanner ? goods.bannerList.slice() : fromGallery;
  const first = bannerList[0] || null;
  return {
    bannerList,
    detailList: g.filter((x) => x && x.type === 2),
    customImageList: g.filter((x) => x && x.type === 17),
    rawGallery: (goods && Array.isArray(goods.gallery)) ? goods.gallery : null,
    video: (goods && goods.video) || null,
    defaultGalleryIndex: (goods && goods.defaultGalleryIndex != null) ? goods.defaultGalleryIndex : null,
    bannerRatio: (first && first.width && first.height) ? Number((first.width / first.height).toFixed(4)) : null,
    _bannerSource: hasBanner ? 'store.goods.bannerList' : 'store.goods.gallery(type in 1,13)',
  };
}

/** 内部：按点分路径读 store 子树；命中非空值返回 value，否则 undefined。 */
function hitStore(store, dottedPath) {
  const parts = String(dottedPath).split('.');
  let i = 0;
  if (parts[0] === 'store') i = 1;
  let cur = store;
  for (; i < parts.length; i++) {
    if (cur == null) return undefined;
    cur = cur[parts[i]];
  }
  if (cur == null || cur === '') return undefined;
  return cur;
}

/** 内部：候选表遍历，命中即把路径 push 进 pathsUsed（OP-01 记账）。 */
function firstHit(store, candidates, pathsUsed) {
  for (const p of candidates) {
    const v = hitStore(store, p);
    if (v !== undefined) {
      pathsUsed.push(p);
      return v;
    }
  }
  return null;
}

/** 内部：去重且保持发现顺序。 */
function uniquePaths(list) {
  const out = [];
  for (const x of list) {
    if (x && out.indexOf(x) === -1) out.push(x);
  }
  return out;
}

/** 内部：dimensionsWeight 的 not_available 固定形态（R-04：不伪造数值）。 */
function makeNotAvailableDimensions() {
  return {
    _status: 'not_available',
    volumeLen: null,
    volumeWidth: null,
    volumeHeight: null,
    volumeUnit: null,
    weightValue: null,
    netWeightValue: null,
    weightUnit: null,
    source: null,
  };
}

/** 内部：按 §6 的 15 顶层键**固定顺序**装配 envelope。 */
function makeEnvelope(fields) {
  return {
    _meta: { kind: DETAIL_KIND, schema: DETAIL_SCHEMA },
    goodsId: fields.goodsId,
    url: fields.url,
    fetchedAt: fields.fetchedAt,
    fetchStatus: fields.fetchStatus,
    fetchError: fields.fetchError,
    identity: fields.identity,
    carousel: fields.carousel,
    skus: fields.skus,
    properties: fields.properties,
    dimensionsWeight: fields.dimensionsWeight,
    extCode: fields.extCode,
    pricing: fields.pricing,
    delivery: fields.delivery,
    provenance: fields.provenance,
  };
}

/**
 * 归一化：collected（EXTRACT_DETAIL 的返回值）+ ctx → 15 顶层键 envelope（与 §6 schema 同构）。
 * fetchStatus 判定顺序：rate_limited → parse_error → partial → ok。
 * @param {object} collected { readFrom, store, rawStore, waitedMs, url, title }
 * @param {object} ctx       { goodsId, url, now?, listPrice? }
 */
export function buildDetailEnvelope(collected, ctx) {
  const c = collected || {};
  const x = ctx || {};
  const now = x.now || new Date().toISOString();
  const store = c.store || null;
  const rawStore = c.rawStore || null;
  const readFrom = c.readFrom || 'initial_props_store';
  const goodsId = String(x.goodsId != null ? x.goodsId : ((store && store.goodsId) || ''));
  const url = x.url || c.url || null;

  // ① 429 硬失败：绝不下探成空详情（R-01）
  const rl = detectRateLimit(store, rawStore);
  if (rl) {
    return makeEnvelope({
      goodsId,
      url,
      fetchedAt: now,
      fetchStatus: 'rate_limited',
      fetchError: rl,
      identity: null,
      carousel: null,
      skus: null,
      properties: null,
      dimensionsWeight: makeNotAvailableDimensions(),
      extCode: { value: null, level: null, source: 'mPids' },
      pricing: null,
      delivery: null,
      provenance: {
        readFrom,
        pathsUsed: [],
        notAvailable: DIMENSION_PATHS.concat(PRICING_PATHS),
      },
    });
  }

  const pathsUsed = [];
  const notAvailable = DIMENSION_PATHS.slice();

  // identity：候选表命中即可（OP-01）
  const identity = {
    title: firstHit(store, IDENTITY_CANDIDATES.title, pathsUsed),
    titleEn: firstHit(store, IDENTITY_CANDIDATES.titleEn, pathsUsed),
    goodsId,
    mallId: firstHit(store, IDENTITY_CANDIDATES.mallId, pathsUsed),
    brand: firstHit(store, IDENTITY_CANDIDATES.brand, pathsUsed),
  };

  // carousel：bannerList 优先，否则按 type 从 gallery 拆分
  const car = splitCarousel(store && store.goods);
  pathsUsed.push(car._bannerSource);
  if (car.rawGallery) pathsUsed.push('store.goods.gallery(raw)');
  const carousel = {
    bannerList: car.bannerList,
    detailList: car.detailList,
    customImageList: car.customImageList,
    rawGallery: car.rawGallery,
    video: car.video,
    defaultGalleryIndex: car.defaultGalleryIndex,
    bannerRatio: car.bannerRatio,
  };

  // skus：真名以 bundle 实测为准，禁止引用被推翻的名字
  const fsd = (store && store.formatSkuData) || null;
  const skuList = (store && Array.isArray(store.sku)) ? store.sku : null;
  if (skuList) pathsUsed.push('store.sku');
  const skcList = (store && store.goods && Array.isArray(store.goods.skc)) ? store.goods.skc : null;
  if (skcList) pathsUsed.push('store.goods.skc');
  const specDimensions = (fsd && Array.isArray(fsd.skuTypeValues)) ? fsd.skuTypeValues : null;
  if (specDimensions) pathsUsed.push('store.formatSkuData.skuTypeValues');
  const skus = {
    skuList,
    skcList,
    specDimensions,
    sku4Valid: (fsd && Array.isArray(fsd.sku4Valid)) ? fsd.sku4Valid : null,
    defaultSku: (fsd && fsd.defaultSku) || null,
    specValueId2SpecValueMap: (fsd && fsd.specValueId2SpecValueMap) || null,
    specKeyId2SpecKeyMap: (fsd && fsd.specKeyId2SpecKeyMap) || null,
  };

  // properties（含 40 键白名单以外的 moduleMap 取值）
  const goodsProperty = (store && Array.isArray(store.goodsProperty)) ? store.goodsProperty : null;
  if (goodsProperty) pathsUsed.push('store.goodsProperty');
  const pdeData = (store && store.moduleMap && store.moduleMap.productDetailExtensionModule
    && store.moduleMap.productDetailExtensionModule.data) || null;
  const mPids = (pdeData && pdeData.mPids) || null;
  if (mPids) pathsUsed.push('store.moduleMap.productDetailExtensionModule.data.mPids');
  const properties = {
    goodsProperty,
    goodsEnhanceProperty: (store && Array.isArray(store.goodsEnhanceProperty)) ? store.goodsEnhanceProperty : null,
    dimensionIllustration: (pdeData && pdeData.dimensionIllustration) || null,
    mPids,
  };

  const dimensionsWeight = makeNotAvailableDimensions();

  // extCode：mPids 唯一候选（R-04）；source 恒为 mPids，不伪造
  let extCode;
  if (mPids && mPids.value && typeof mPids.value === 'object') {
    const vals = Object.keys(mPids.value)
      .map((k) => mPids.value[k])
      .filter((v) => typeof v === 'string' && v !== '');
    extCode = { value: vals.length ? vals[0] : null, level: 'sku', source: 'mPids' };
  } else {
    extCode = { value: null, level: null, source: 'mPids' };
    notAvailable.push('extCode.value', 'extCode.level');
  }

  // pricing：消费者页取不到卖家价，固定 not_available
  const pricing = {
    listPrice: (x.listPrice != null) ? x.listPrice : null,
    supplierPrice: null,
    suggestedPrice: null,
  };
  notAvailable.push(PRICING_PATHS[0], PRICING_PATHS[1]);

  const delivery = (store && store.delivery) || null;

  // fetchStatus：② parse_error（主体为空）③ partial（三节缺一）④ ok
  const hasBody = !!store && !!store.goods && Object.keys(store.goods).length > 0
    && ((Array.isArray(store.goods.gallery) && store.goods.gallery.length > 0)
      || (Array.isArray(store.goods.bannerList) && store.goods.bannerList.length > 0)
      || (Array.isArray(store.sku) && store.sku.length > 0));
  const bannerEmpty = !(Array.isArray(car.bannerList) && car.bannerList.length > 0);
  const skuEmpty = !(Array.isArray(store && store.sku) && store.sku.length > 0);
  const specEmpty = !(fsd && Array.isArray(fsd.skuTypeValues) && fsd.skuTypeValues.length > 0);
  let fetchStatus;
  if (!hasBody) fetchStatus = 'parse_error';
  else if (bannerEmpty || skuEmpty || specEmpty) fetchStatus = 'partial';
  else fetchStatus = 'ok';

  return makeEnvelope({
    goodsId,
    url,
    fetchedAt: now,
    fetchStatus,
    fetchError: null,
    identity,
    carousel,
    skus,
    properties,
    dimensionsWeight,
    extCode,
    pricing,
    delivery,
    provenance: {
      readFrom,
      pathsUsed: uniquePaths(pathsUsed),
      notAvailable,
    },
  });
}

/**
 * 归一化 + 失败态（R-01 的机器可读落点：ok === (fetchStatus === 'ok')）。
 * @param {object} collected EXTRACT_DETAIL 的返回值
 * @param {object} ctx       同 buildDetailEnvelope
 * @returns {{ok:boolean,fetchStatus:string,error:string|null,envelope:object}}
 */
export function buildDetail(collected, ctx) {
  const envelope = buildDetailEnvelope(collected, ctx);
  return {
    ok: envelope.fetchStatus === 'ok',
    fetchStatus: envelope.fetchStatus,
    error: envelope.fetchError ? (envelope.fetchError.errorMsg || 'rate limited') : null,
    envelope,
  };
}

/**
 * 写库前置自检（R-03）：TASK-003 的服务端门禁与 TASK-004 的拒绝语义断言共用入口。
 * 错误消息必须带 fetchStatus=<值> 字面值。
 * @param {object} detail  envelope
 * @param {string} goodsId 请求的 goodsId
 * @returns {{ok:boolean,code:string,message:string}}
 */
export function validateDetailForWrite(detail, goodsId) {
  if (!detail || typeof detail !== 'object') {
    return { ok: false, code: 'not_object', message: '详情必须是对象' };
  }
  const meta = detail._meta || null;
  if (!meta || meta.kind !== DETAIL_KIND || meta.schema !== DETAIL_SCHEMA) {
    return { ok: false, code: 'schema_mismatch', message: '详情 _meta 不匹配：' + JSON.stringify(meta) };
  }
  if (String(detail.goodsId) !== String(goodsId)) {
    return { ok: false, code: 'goods_id_mismatch', message: 'goodsId 不匹配：详情=' + detail.goodsId + ' 请求=' + goodsId };
  }
  if (detail.fetchStatus !== 'ok') {
    return { ok: false, code: 'fetch_status_not_ok', message: '详情不合格：fetchStatus=' + detail.fetchStatus + '（仅 ok 才允许写入 detail_json）' };
  }
  return { ok: true, code: 'ok', message: 'OK' };
}
