/**
 * 淘金出海采集箱 → 本工具采集箱（迁移）
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 为什么要有
 *   采集记录原先存在竞品服务端，而竞品「采集记录保留 180 天」—— 超期即清。
 *   本工具把记录搬到**本机** `data/temu.db` 之后就不受那条策略影响（本库无任何
 *   过期逻辑），所以迁移的价值是「趁还够得着，先把数据搬到自己的盘上」。
 *   注意：搬完之后**去重仍然只依赖本库**（`goods_id` 主键 + upsert），
 *   与竞品服务端是否还在、是否已清，毫无关系。
 *
 * 为什么从 .pi-tmp 扶正
 *   原来是一次性脚本（`.pi-tmp/` 被 .gitignore，清临时目录就连功能一起没了）。
 *   既然「180 天超期」是个周期性需求，它就得是产品能力：入 git、有验证、有文档。
 *
 * 数据源与鉴权
 *   POST https://taojinchuhai.com/api/collect/product/page
 *   鉴权头**只在页面里**取、只在页面里用（同源 fetch），Node 侧只拿响应体 ——
 *   token 永远不进 Node 内存、不进日志、不落盘。两条路：
 *     · 主：捕获该页 SPA 自己发出的 Authorization 头（值不读出浏览器）
 *     · 备：页面内读 localStorage['access_token'] **原样**用作该头
 *           （.com 域带 `Bearer ` 前缀实测 401；原样 200）
 *
 * 安全语义（一条都不能丢）
 *   · 默认 dry-run，`--yes-write` 才真写
 *   · 反静默截断：HTTP 非 2xx / code!==0 / 分页总量不闭合 / 页尾异常 → 一律 throw
 *   · 写前打印 [write-manifest]（逐条 goods_id + 标题）
 *   · 写前/写后全表快照，举证「既有行一个字节都没动」
 *   · 闭环算术：唯一 = 新增 + 跳过；收到 = 唯一 + 页内重复 + 无 product_id
 *
 * 本文件的取舍：纯逻辑与 IO 分离
 *   纯函数（页签白名单 / 请求体 / 去重 / 闭环 / 行映射）全部导出，可离线断言；
 *   CDP、HTTP、SQLite 由调用方注入。这样 `scripts/verify-taojin-collect-import.mjs`
 *   能用死端口 + 临时库把关键判定全覆盖，不需要真连竞品。
 * ══════════════════════════════════════════════════════════════════════════
 */

/* ── 常量 ──────────────────────────────────────────────────────────────── */

/** 页签 → 注入 search 的筛选键（与竞品前端 bundle 的 transform 一一对应；除这些键外一律不传） */
export const TAB_FILTER = {
  published: { is_publish: 1 },
  failed: { mall_publish_status: 20 },
};

/** 页签 → collect_publish_state.state */
export const TAB_STATE = { published: 'published', failed: 'failed' };

/** 迁移行的 keyword 标识（写后核证按它筛） */
export const IMPORT_KEYWORD = 'taojin-import';
/** 迁移行的发布状态来源标识 */
export const IMPORT_SOURCE = 'imported';
/** detail_json 里的来源标识 */
export const DETAIL_SOURCE = 'taojin-collect-import';

/** note 上限（拼进发布状态的说明，超长截断） */
export const MAX_NOTE_CHARS = 400;

/* ── 页签 ──────────────────────────────────────────────────────────────── */

/** 解析 --tabs。未知页签显式抛错（不静默跳过 —— 少搬一个页签是最难发现的错） */
export function parseTabs(raw) {
  const tabs = String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!tabs.length) throw new Error('tabs 不能为空');
  for (const t of tabs) {
    if (!TAB_FILTER[t]) {
      throw new Error(`未知页签：${t}（只支持 ${Object.keys(TAB_FILTER).join(' / ')}）`);
    }
  }
  return [...new Set(tabs)];
}

/** 竞品分页接口的请求体（游标翻页：cursorId=null + direction=next） */
export function bodyFor(tab, page, pageSize) {
  if (!TAB_FILTER[tab]) throw new Error(`未知页签：${tab}`);
  return {
    page, limit: pageSize, cursorId: null, direction: 'next', pageSize,
    search: {
      id: null, product_name: null, product_id: null, extcode: null, group_id: null,
      create_by: null, infringement_status: null, create_time: null,
      ...TAB_FILTER[tab],
    },
  };
}

/* ── 抓取闭合（反静默截断） ────────────────────────────────────────────── */

/**
 * 抓取完毕后的闭合断言。limit>0（冒烟）时跳过 —— 冒烟本就只抓一部分。
 *
 * 2026-11-19 接口变更：响应从 `{list, count}` 变成 `{list, page, limit, has_more}`，
 * **不再回总数**。所以闭合改以 `has_more` 为主（服务端权威，比「自己数够不够」更强），
 * `count` 口径降级为回退（旧接口仍可用）。
 *
 * 各自对应一种真实的失败模式：
 *   ① has_more=true 却停了翻页        → 典型静默截断（中途抛异常被吞 / 分页错位）
 *   ② 页间出现重复 product_id          → 翻页期间服务端数据挪动了，快照不自洽
 *   ③ 唯一数 < count（仅旧接口）      → 同上，另一条检测路径
 *   ④ 唯一数 > count（仅旧接口）      → 抓取期间服务端新增了条目，需显式放行
 *   ⑤ 两者都拿不到                     → 无从证明抓全，拒绝继续（不猜）
 */
export function assertFetchClosed({
  tab, count = null, unique, dupInFetch, limit = 0,
  tolerateDrift = false, lastCountChanged = null, hasMore = null,
}) {
  if (limit > 0) return { checked: false };
  // 分页不稳定与用哪种闭合信号无关，放在最前面先挡
  if (dupInFetch > 0) {
    throw new Error(`[闭合失败·分页不稳定] ${tab} 页间出现 ${dupInFetch} 条重复 product_id（分页在抓取期间发生挪动），不写库，请重跑`);
  }
  // ① 新接口：has_more 是服务端原话，比「自己数」权威
  if (hasMore === true) {
    throw new Error(`[闭合失败·疑似静默截断] ${tab} 服务端 has_more=true 但我们已停止翻页（唯一 ${unique}），不写库，请重跑`);
  }
  if (hasMore === false) return { checked: true, via: 'has_more' };
  // ② 回退到旧接口的 count 口径
  if (count == null) {
    throw new Error(`[闭合失败] ${tab} 既未拿到 has_more 也未拿到服务端 count，无法证明已抓全（唯一 ${unique}），不写库`);
  }
  if (unique < count) {
    throw new Error(`[闭合失败·疑似静默截断] ${tab} 抓到唯一 ${unique} < 服务端 count ${count}，不写库，请重跑`);
  }
  if (unique !== count) {
    const msg = `${tab} 抓到唯一 ${unique} != 服务端 count ${count}（count 本次运行内变化：${lastCountChanged ?? '无记录'}；多抓到的是运行中新增的条目）`;
    if (!tolerateDrift) throw new Error('[闭合失败] ' + msg + '；如确认是运行中新增，可加 --tolerate-drift');
    return { checked: true, via: 'count', tolerated: true, message: msg };
  }
  return { checked: true, via: 'count' };
}

/* ── 去重 ──────────────────────────────────────────────────────────────── */

/**
 * 按 product_id 与本库 goods_id 比对，算出去重计划。
 *
 * @param {string[]} tabs            页签（顺序决定并入并集的优先序）
 * @param {Object<string,Set<string>>} fetched  tab → 该页签抓到的唯一 product_id 集合
 * @param {Set<string>} localIds     本库 collected_goods.goods_id 全集
 * @returns {{allIds:Map, crossTabDup:Array, newIds:Set, dupIds:Set, perTab:Object}}
 */
export function planImport({ tabs, fetched, localIds }) {
  const local = localIds instanceof Set ? localIds : new Set(localIds ?? []);
  const allIds = new Map();      // pid → 首次见到的页签
  const crossTabDup = [];
  for (const tab of tabs) {
    for (const id of fetched[tab] ?? []) {
      const pid = String(id);
      if (allIds.has(pid)) crossTabDup.push({ id: pid, a: allIds.get(pid), b: tab });
      else allIds.set(pid, tab);
    }
  }
  const newIds = new Set();
  const dupIds = new Set();
  for (const [id] of allIds) (local.has(id) ? dupIds : newIds).add(id);

  const perTab = {};
  for (const tab of tabs) {
    const ids = [...(fetched[tab] ?? [])].map(String);
    perTab[tab] = {
      ids,
      willAdd: ids.filter((x) => newIds.has(x)).length,
      skipExisting: ids.filter((x) => dupIds.has(x)).length,
    };
  }
  return { allIds, crossTabDup, newIds, dupIds, perTab };
}

/**
 * 去重闭环算术。两条都必须成立，否则说明「抓到的」「去重算的」对不上 —— 那是真 bug，
 * 不是可以忽略的警告。
 *   closedA：该页签唯一数 = 将新增 + 已存在跳过
 *   closedB：该页签收到行数 = 唯一数 + 页内重复 + 无 product_id
 */
export function closureOf(tab, stat, plan) {
  const p = plan.perTab[tab] ?? { willAdd: 0, skipExisting: 0 };
  const closedA = stat.rows === p.willAdd + p.skipExisting;
  const closedB = stat.rawRows === stat.rows + stat.dupInFetch + stat.noId;
  return {
    closedA,
    closedB,
    detail: `${tab}: closedA(${stat.rows} = ${p.willAdd} + ${p.skipExisting}) closedB(${stat.rawRows} = ${stat.rows} + ${stat.dupInFetch} + ${stat.noId})`,
  };
}

/* ── 行映射 ────────────────────────────────────────────────────────────── */

/**
 * 轮播图取第一张。竞品该字段三种形态都见过：数组 / JSON 字符串 / 裸 URL 字符串。
 * JSON 解析失败时**原样返回**（与既有实现一致：宁可留个可疑值，也不猜）。
 */
export function firstPic(v) {
  if (Array.isArray(v)) return v[0] ?? '';
  if (typeof v === 'string') {
    if (!v.startsWith('[')) return v;
    try { return JSON.parse(v)[0] ?? v; } catch { return v; }
  }
  return '';
}

/** 清洗 note：去控制字符、压空白、超长截断（空 → null，不写空串） */
export function sanitizeNote(s) {
  if (s == null) return null;
  let t = String(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return null;
  if (t.length > MAX_NOTE_CHARS) t = t.slice(0, MAX_NOTE_CHARS);
  return t;
}

/** 发布状态的说明文案（写进 collect_publish_state.note，也进 detail_json） */
export function stateNote(tab, row) {
  if (tab === 'published') return 'W3 迁移自竞品「已发布」页签';
  const malls = Array.isArray(row?.malls) ? row.malls : [];
  const m = malls.find((x) => x?.publish_fail_reason) ?? malls[0];
  return 'W3 迁移自竞品「发布失败」页签：' + (m?.publish_fail_reason ?? '（无失败原因字段）');
}

/**
 * 把竞品插件丢过查询串的商品 URL 修回可用形态。
 *
 * 缺陷来源（竞品源码实证，淘金出海采集助手 1.0.3 content.js）：
 *   product_url: location.origin + location.pathname
 * 对 `https://www.temu.com/goods.html?goods_id=123` 这类**非 SEO 链接**，
 * `location.pathname` 只剩 `/goods.html` → 查询串里的 goods_id 被丢掉，
 * 于是采集箱里 N 个不同商品共用同一个 `https://www.temu.com/goods.html`
 * （本库迁移存量实测 130 行如此；且详情下发要靠 URL，这 130 行详情也采不了）。
 *
 * 修法（保守，只补不猜）：URL 的 pathname 以 `/goods.html` 结尾、且查询串里没有
 * goods_id 时，用 goods_id 补上；其余形态一律原样返回。goods_id 不是正整数时
 * 无从补 → 原样返回（绝不编一个 id 进去）。
 *
 * 幂等性：对已带 goods_id 的 URL 原样返回，故补过一次再跑迁移不会二次改写
 * （否则 import-taojin-collect 的写后核证会因 url 列变化而中止）。
 */
export function normalizeProductUrl(url, goodsId) {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return '';
  const id = String(goodsId ?? '').trim();
  if (!/^\d+$/.test(id)) return raw;
  let u;
  try { u = new URL(raw); } catch { return raw; }
  if (!/\/goods\.html$/.test(u.pathname)) return raw;
  if (u.searchParams.get('goods_id')) return raw;
  u.searchParams.set('goods_id', id);
  return u.toString();
}

/**
 * 迁移行进 collected_goods 的映射。
 *
 * 三处**刻意留空/不写**，都是有实证依据的，别"顺手补全"：
 *   · price = null      竞品这两个页签没有价格字段 → 不猜
 *   · mall_id = ''      竞品 mall_id 是它自己的店铺 id，**不是** Temu mall id → 写进去会污染 Temu 口径
 *   · keyword           固定 IMPORT_KEYWORD，写后核证按它筛
 */
export function toItem(row) {
  return {
    goodsId: String(row.product_id),
    title: row.product_name ?? '',
    enTitle: row.en_product_name ?? '',
    image: firstPic(row.carousel_pic_urls),
    price: null,
    sales: Number(row.sale_count) || 0,
    mall_id: '',
    url: normalizeProductUrl(row.origin_product_url, row.product_id),
    tags: [row.group?.name].filter(Boolean),
    keyword: IMPORT_KEYWORD,
  };
}

/**
 * 迁移行写进 detail_json 的映射（envelope）。
 * `raw` 保留竞品原始行 —— 迁移的本质就是"别丢原始数据"，丢了就等于白迁。
 */
export function toDetail(tab, row) {
  const m0 = (Array.isArray(row?.malls) ? row.malls[0] : null) ?? null;
  return {
    source: DETAIL_SOURCE, taojinTab: tab, importedAt: new Date().toISOString(),
    taojinId: row.id ?? null, taojinCreateTime: row.create_time ?? null, taojinIsPublish: row.is_publish ?? null,
    taojinMallId: m0?.mall_id ?? null, taojinMallName: m0?.mall?.name ?? null,
    taojinPublishStatus: m0?.publish_status ?? null, taojinPublishProductId: m0?.publish_product_id ?? null,
    taojinPublishTime: m0?.publish_time ?? null, taojinPublishFailReason: m0?.publish_fail_reason ?? null,
    mappedState: TAB_STATE[tab] ?? null, mappedSource: IMPORT_SOURCE, mappedNote: stateNote(tab, row),
    carouselPicUrls: row.carousel_pic_urls ?? null, skuList: row.sku_list ?? null, skuSpecs: row.sku_specs ?? null,
    extcode: row.extcode ?? null, enProductName: row.en_product_name ?? null,
    // 顶层投影给**消费方**用（详情下发等），故用归一化后的可用 URL；竞品原值在下面 raw 里逐字保留
    originProductUrl: normalizeProductUrl(row.origin_product_url, row.product_id) || null,
    saleCount: row.sale_count ?? null, infringementStatus: row.infringement_status ?? null,
    raw: row,
  };
}

/**
 * 写进 collect_publish_state 的载荷。
 *
 * `temuProductId` 一律 null：竞品 `malls[].publish_product_id` 经实证**不是** Temu 商品 ID
 * （24145/24145 条全为 10~11 位，无一命中本库任何 15 位 Temu goodsId，也无 60x/61x 形状）。
 * 把来源不明的外部 id 写进「Temu 商品 ID」列 = 造一个查得出的假关联，比留空危险得多。
 * 原值保留在 detail_json.taojinPublishProductId，需要时能从那里取。
 */
export function toPublishState(tab, row) {
  return {
    goodsId: String(row.product_id),
    state: TAB_STATE[tab],
    source: IMPORT_SOURCE,
    mallId: null,
    temuProductId: null,
    note: sanitizeNote(stateNote(tab, row)),
  };
}

/** dry-run 报告里的样本行（把「将新增的到底是些什么」摊给人看） */
export function sampleOf(tab, row) {
  const m0 = (Array.isArray(row?.malls) ? row.malls[0] : null) ?? null;
  return {
    goodsId: String(row.product_id), tab, title: String(row.product_name ?? '').slice(0, 40),
    sales: row.sale_count ?? null,
    carousel: Array.isArray(row.carousel_pic_urls) ? row.carousel_pic_urls.length : 0,
    sku: Array.isArray(row.sku_list) ? row.sku_list.length : 0,
    taojinId: row.id ?? null, taojinMallId: m0?.mall_id ?? null, taojinMallName: m0?.mall?.name ?? null,
    publishProductId: m0?.publish_product_id ?? null, publishTime: m0?.publish_time ?? null,
    failReason: m0?.publish_fail_reason ?? null,
    mappedState: TAB_STATE[tab] ?? null, note: stateNote(tab, row).slice(0, 60),
    jsonBytes: JSON.stringify(row).length,
  };
}

/** 从一行原始数据里取 product_id（缺了就是脏行，单独计数、不当成有效数据） */
export function productIdOf(row) {
  return row?.product_id == null ? '' : String(row.product_id);
}
