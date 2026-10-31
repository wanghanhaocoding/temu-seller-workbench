/**
 * 采集源配置
 *
 * 实测结论（2026-10-24）：
 *   - 不同区域（us/uk/au/ca）返回**相同**商品 → 多区域无效
 *   - 不同频道（best-sellers / full-star / local-warehouse）返回**不同**商品 → 有效
 *
 * 因此只保留 3 个频道源（用 us 区域）+ 1 个搜索源。
 *
 * 每个源约 40-60 条，合计约 140 条唯一商品。
 */

export const SOURCES = [
  {
    id: 'best-sellers',
    name: '热销榜',
    type: 'channel',
    url: 'https://www.temu.com/us-zh-Hans/channel/best-sellers.html',
    expect: 40,
    note: '畅销商品，销量最高',
  },
  {
    id: 'full-star',
    name: '五星好评',
    type: 'channel',
    url: 'https://www.temu.com/us-zh-Hans/channel/full-star.html',
    expect: 60,
    note: '高评分商品，条数最多',
  },
  {
    id: 'local-warehouse',
    name: '本地仓',
    type: 'channel',
    url: 'https://www.temu.com/us-zh-Hans/channel/local-warehouse.html',
    expect: 40,
    note: '本地仓发货，物流快',
  },
  {
    id: 'search',
    name: '搜索',
    type: 'search',
    url: 'https://www.temu.com/search_result.html?search_key={kw}',
    expect: 40,
    note: '按关键词搜索（易限流，需间隔 5 分钟以上）',
  },
];

/** 备用区域（内容与 us 相同，仅在 us 不可用时切换） */
export const FALLBACK_REGIONS = ['uk', 'au', 'ca'];

/** 按 id 找源 */
export function getSource(id) {
  return SOURCES.find(s => s.id === id);
}

/** 构造 URL */
export function buildUrl(source, keyword, region = 'us') {
  if (source.type === 'search') {
    return source.url.replace('{kw}', encodeURIComponent(keyword ?? ''));
  }
  return source.url.replace('/us-zh-Hans/', `/${region}-zh-Hans/`);
}

/**
 * 页面提取脚本
 * salesRaw 保留原值（如 "30K+"），由 Node 侧解析
 */
export const EXTRACT_ITEMS = `(() => {
  const rd = window.rawData;
  const s = rd && rd.store;
  if (!s) return { ok: false, error: 'rawData 不可用（页面未加载完或非商品页）' };
  const list = s.goodsList || [];
  return {
    ok: true,
    pageSn: s.pageSn ?? null,
    searchKey: s.searchKey ?? '',
    count: list.length,
    items: list.map(({ data: g }) => ({
      goodsId: String(g.goodsId || ''),
      title: (g.title || '').replace(/\\s+/g, ' ').trim(),
      enTitle: (g.pageAlt || '').replace(/\\s+/g, ' ').trim(),
      image: g.thumbUrl || '',
      price: g.priceInfo && g.priceInfo.price != null ? g.priceInfo.price : null,
      salesRaw: g.salesNum,
      mallId: String(g.mallId || ''),
      url: g.seoLinkUrl ? 'https://www.temu.com' + g.seoLinkUrl : '',
      tags: (g.goodsTags || []).map(t => t.text).filter(Boolean),
      adult: !!g.adultGoods,
    })).filter(x => x.goodsId),
  };
})()`;

/** 判断是否被限流 */
export function isThrottled(r) {
  return !r?.ok || r.pageSn === 10009 || (r.count ?? 0) === 0;
}
