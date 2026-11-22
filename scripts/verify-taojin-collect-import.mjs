#!/usr/bin/env node
/**
 * 淘金出海采集箱迁移 · 确定性验证（不联网、不连 CDP、不碰真实库）
 *
 *   node scripts/verify-taojin-collect-import.mjs
 *
 * 覆盖（纯逻辑层，IO 由真实跑迁移时承担）：
 *   T1 页签白名单：parseTabs 认合法值、拒未知值、去重、拒空
 *   T2 请求体：只注入该页签的筛选键，其余 search 键一律 null（不多传）
 *   T3 抓取闭合（反静默截断）：四条断言各自的触发与放行条件
 *   T4 去重：新增/跳过分流、跨页签重复单独统计、闭环算术
 *   T5 行映射：price 恒 null、mall_id 恒空、keyword 固定、temuProductId 恒 null
 *   T6 firstPic 三态 + sanitizeNote（控制字符/截断/空→null）
 *   T7 源码级契约：CLI 仍保留默认 dry-run 与反静默截断（防回退）
 *
 * 环境隔离：TEMU_DB_PATH 指向临时目录，真实 data/temu.db 只读不被碰。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-taojin-import-'));
process.env.TEMU_DB_PATH = path.join(TMP, 'verify.db');

let bad = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) bad += 1;
  console.log(`  ${cond ? '✅' : '❌'} ${label}${extra ? `  ${extra}` : ''}`);
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const {
  TAB_FILTER, TAB_STATE, IMPORT_KEYWORD, IMPORT_SOURCE, DETAIL_SOURCE, MAX_NOTE_CHARS,
  parseTabs, bodyFor, assertFetchClosed, planImport, closureOf,
  productIdOf, firstPic, sanitizeNote, stateNote, toItem, toDetail, toPublishState, sampleOf,
  normalizeProductUrl,
} = await import('../server/taojin-collect-import.mjs');

/* ── T1 页签白名单 ─────────────────────────────────────────────────────── */
console.log('\n=== T1 页签白名单 ===');
ok('合法页签原样解析', JSON.stringify(parseTabs('published,failed')) === '["published","failed"]');
ok('容错空白与重复', JSON.stringify(parseTabs(' published , failed , published ')) === '["published","failed"]');
ok('单页签可用', JSON.stringify(parseTabs('published')) === '["published"]');
ok('未知页签 → 抛错（不静默跳过，少搬一个页签最难发现）', throws(() => parseTabs('pending')));
ok('空串 → 抛错', throws(() => parseTabs('')));
ok('白名单恰为 published / failed', JSON.stringify(Object.keys(TAB_FILTER)) === '["published","failed"]');
ok('状态映射一一对应', TAB_STATE.published === 'published' && TAB_STATE.failed === 'failed');

/* ── T2 请求体 ─────────────────────────────────────────────────────────── */
console.log('\n=== T2 分页请求体 ===');
const bPub = bodyFor('published', 3, 500);
ok('游标翻页三件套', bPub.page === 3 && bPub.limit === 500 && bPub.pageSize === 500 && bPub.cursorId === null && bPub.direction === 'next');
ok('published 只注入 is_publish=1', bPub.search.is_publish === 1);
ok('failed 只注入 mall_publish_status=20', bodyFor('failed', 1, 500).search.mall_publish_status === 20);
ok('published 不带 failed 的键（不串味）', bPub.search.mall_publish_status === undefined);
ok('failed 不带 published 的键', bodyFor('failed', 1, 500).search.is_publish === undefined);
ok('其余 search 键一律 null（不多传）',
  ['id', 'product_name', 'product_id', 'extcode', 'group_id', 'create_by', 'infringement_status', 'create_time']
    .every((k) => bPub.search[k] === null));
ok('未知页签 → 抛错', throws(() => bodyFor('nope', 1, 10)));

/* ── T3 抓取闭合 ───────────────────────────────────────────────────────── */
console.log('\n=== T3 抓取闭合（反静默截断）===');
ok('count 缺失且无 has_more → 抛错（两者都拿不到，不猜）', throws(() => assertFetchClosed({ tab: 'published', count: null, unique: 10, dupInFetch: 0 })));
ok('页间重复 → 抛错（翻页期间数据挪动，快照不自洽）',
  throws(() => assertFetchClosed({ tab: 'published', count: 10, unique: 10, dupInFetch: 2 })));
ok('唯一数 < count → 抛错（典型静默截断）',
  throws(() => assertFetchClosed({ tab: 'published', count: 100, unique: 80, dupInFetch: 0 })));
ok('唯一数 > count → 默认抛错（抓取期间服务端新增）',
  throws(() => assertFetchClosed({ tab: 'published', count: 100, unique: 105, dupInFetch: 0 })));
ok('唯一数 > count + --tolerate-drift → 放行且说明原因',
  (() => { const r = assertFetchClosed({ tab: 'published', count: 100, unique: 105, dupInFetch: 0, tolerateDrift: true }); return r.tolerated === true && /运行中新增/.test(r.message); })());
ok('唯一数 = count → 通过', assertFetchClosed({ tab: 'published', count: 100, unique: 100, dupInFetch: 0 }).checked === true);
ok('limit>0（冒烟）跳过闭合', assertFetchClosed({ tab: 'published', count: 9999, unique: 3, dupInFetch: 5, limit: 300 }).checked === false);

// 2026-11-19 起接口不再回 count，改回 has_more —— 以它为主口径
ok('has_more=true 却停了翻页 → 抛错（静默截断）',
  throws(() => assertFetchClosed({ tab: 'published', count: null, unique: 28807, dupInFetch: 0, hasMore: true })));
ok('has_more=false → 通过且标注走 has_more 口径',
  (() => { const r = assertFetchClosed({ tab: 'published', count: null, unique: 28807, dupInFetch: 0, hasMore: false }); return r.checked === true && r.via === 'has_more'; })());
ok('has_more=false 时不需要 count（接口已不回）',
  assertFetchClosed({ tab: 'published', count: null, unique: 5, dupInFetch: 0, hasMore: false }).checked === true);
ok('分页不稳定优先于 has_more=false（先挡挪动）',
  throws(() => assertFetchClosed({ tab: 'published', count: null, unique: 5, dupInFetch: 1, hasMore: false })));
ok('has_more 缺省时仍走 count 口径（向后兼容旧接口）',
  assertFetchClosed({ tab: 'published', count: 5, unique: 5, dupInFetch: 0 }).via === 'count');

/* ── T4 去重与闭环 ─────────────────────────────────────────────────────── */
console.log('\n=== T4 去重与闭环算术 ===');
// 本库已有 A/B/C；published 抓到 A..F（A/B 已存在），failed 抓到 C/G/H（C 已存在）
const localIds = new Set(['A', 'B', 'C']);
const fetched = { published: new Set(['A', 'B', 'C', 'D', 'E', 'F']), failed: new Set(['C', 'G', 'H']) };
const plan = planImport({ tabs: ['published', 'failed'], fetched, localIds });
ok('新增 = 并集减本库', JSON.stringify([...plan.newIds].sort()) === '["D","E","F","G","H"]');
ok('跳过 = 并集交本库', JSON.stringify([...plan.dupIds].sort()) === '["A","B","C"]');
ok('并集大小闭合（新增+跳过=并集）', plan.allIds.size === plan.newIds.size + plan.dupIds.size);
ok('跨页签重复单独统计（C 两处都出现）', plan.crossTabDup.length === 1 && plan.crossTabDup[0].id === 'C'
  && plan.crossTabDup[0].a === 'published' && plan.crossTabDup[0].b === 'failed');
ok('perTab.willAdd / skipExisting 分流正确',
  plan.perTab.published.willAdd === 3 && plan.perTab.published.skipExisting === 3
  && plan.perTab.failed.willAdd === 2 && plan.perTab.failed.skipExisting === 1);
const statPub = { rows: 6, rawRows: 7, dupInFetch: 1, noId: 0 };
const cP = closureOf('published', statPub, plan);
ok('closedA：唯一 = 新增 + 跳过', cP.closedA);
ok('closedB：收到 = 唯一 + 页内重复 + 无ID', cP.closedB);
ok('闭环不成立时 closedA 为假（能抓出不闭合）',
  closureOf('published', { rows: 5, rawRows: 6, dupInFetch: 0, noId: 0 }, plan).closedA === false);
ok('闭环不成立时 closedB 为假（能抓出不闭合）',
  closureOf('published', { rows: 6, rawRows: 7, dupInFetch: 0, noId: 0 }, plan).closedB === false);
ok('无 product_id 计入 closedB 右侧', closureOf('published', { rows: 6, rawRows: 9, dupInFetch: 1, noId: 2 }, plan).closedB);
ok('空输入不炸', (() => { const p = planImport({ tabs: ['published'], fetched: { published: new Set() }, localIds: new Set() }); return p.newIds.size === 0 && p.allIds.size === 0; })());
ok('localIds 传数组也认', planImport({ tabs: ['published'], fetched: { published: new Set(['X']) }, localIds: ['X'] }).dupIds.has('X'));

/* ── T5 行映射 ─────────────────────────────────────────────────────────── */
console.log('\n=== T5 行映射（三处刻意留空）===');
const row = {
  product_id: 123456789012345, product_name: '软体布艺收纳箱', en_product_name: 'Box',
  carousel_pic_urls: ['http://img/1.jpg', 'http://img/2.jpg'], sale_count: 7,
  origin_product_url: 'http://goods/1', group: { name: 'g1' },
  malls: [{ mall_id: 'M1', mall: { name: '店A' }, publish_product_id: '998877665', publish_fail_reason: '类目不符' }],
};
const item = toItem(row);
ok('goodsId 转字符串', item.goodsId === '123456789012345');
ok('price 恒 null（竞品这两页签没有价格字段，不猜）', item.price === null);
ok('mall_id 恒空串（竞品 mall_id 非 Temu 口径，不污染）', item.mall_id === '');
ok('keyword 固定为 taojin-import', item.keyword === IMPORT_KEYWORD && IMPORT_KEYWORD === 'taojin-import');
ok('sales 取 sale_count 且非数回落 0', item.sales === 7 && toItem({ ...row, sale_count: 'x' }).sales === 0);
ok('image 取轮播第一张', item.image === 'http://img/1.jpg');
ok('tags 取分组名', JSON.stringify(item.tags) === '["g1"]');
ok('无分组 → tags 空数组', JSON.stringify(toItem({ ...row, group: null }).tags) === '[]');
ok('正常 URL 原样透传', toItem({ ...row, origin_product_url: 'https://www.temu.com/us-zh-Hans/x-g-605746901141151.html' }).url
  === 'https://www.temu.com/us-zh-Hans/x-g-605746901141151.html');
ok('裸 goods.html 按 goods_id 补查询串（竞品丢查询串缺陷的修法）',
  toItem({ ...row, product_id: 601102473782990, origin_product_url: 'https://www.temu.com/goods.html' }).url
  === 'https://www.temu.com/goods.html?goods_id=601102473782990');
ok('detail.originProductUrl 同样归一化，raw 里保留竞品原值',
  toDetail('published', { ...row, product_id: 601102473782990, origin_product_url: 'https://www.temu.com/goods.html' }).originProductUrl
  === 'https://www.temu.com/goods.html?goods_id=601102473782990'
  && toDetail('published', { ...row, product_id: 601102473782990, origin_product_url: 'https://www.temu.com/goods.html' }).raw.origin_product_url
  === 'https://www.temu.com/goods.html');
ok('无 URL → 空串（不猜）', toItem({ ...row, origin_product_url: null }).url === '');

const det = toDetail('failed', row);
ok('detail.source 固定', det.source === DETAIL_SOURCE);
ok('detail 保留竞品原始行（迁移的本质就是别丢原始数据）', det.raw && det.raw.product_id === row.product_id);
ok('detail 记页签与导入时间', det.taojinTab === 'failed' && /^\d{4}-\d{2}-\d{2}T/.test(det.importedAt));
ok('detail 带竞品侧关键字段', det.taojinMallId === 'M1' && det.taojinMallName === '店A' && det.taojinPublishFailReason === '类目不符');

const ps = toPublishState('failed', row);
ok('state 按页签映射', ps.state === 'failed');
ok('source 固定 imported', ps.source === IMPORT_SOURCE);
ok('mallId 恒 null（同上，非 Temu 口径）', ps.mallId === null);
ok('temuProductId 恒 null（实证不是 Temu 商品 ID，不造假关联）', ps.temuProductId === null);
ok('note 非空且含失败原因', typeof ps.note === 'string' && ps.note.includes('类目不符'));
ok('published 的 note 走另一套文案', /已发布/.test(toPublishState('published', row).note));

const s = sampleOf('published', row);
ok('样本带关键摘要', s.goodsId === '123456789012012345'.slice(0, 15) || s.goodsId === '123456789012345');
ok('样本统计轮播/SKU 数', s.carousel === 2 && s.sku === 0);
ok('样本记 jsonBytes', typeof s.jsonBytes === 'number' && s.jsonBytes > 0);

/* ── T6 firstPic / sanitizeNote / productIdOf ──────────────────────────── */
console.log('\n=== T6 firstPic / sanitizeNote / productIdOf ===');
ok('数组 → 第一个', firstPic(['a', 'b']) === 'a');
ok('空数组 → 空串', firstPic([]) === '');
ok('裸 URL 字符串 → 原样', firstPic('http://x/1.jpg') === 'http://x/1.jpg');
ok('JSON 字符串 → 解析取第一个', firstPic('["a","b"]') === 'a');
ok('坏 JSON 字符串 → 原样返回（不猜）', firstPic('[bad') === '[bad');
ok('null/undefined → 空串', firstPic(null) === '' && firstPic(undefined) === '');
ok('数字 → 空串（不是字符串形态）', firstPic(123) === '');
ok('sanitizeNote 去控制字符', sanitizeNote('a\u0007b') === 'a b');
ok('sanitizeNote 压空白', sanitizeNote('  a   b  ') === 'a b');
ok('sanitizeNote 超长截断到上限', sanitizeNote('x'.repeat(MAX_NOTE_CHARS + 50)).length === MAX_NOTE_CHARS);
ok('sanitizeNote 空 → null（不写空串）', sanitizeNote('   ') === null && sanitizeNote(null) === null);
ok('productIdOf 转字符串', productIdOf({ product_id: 99 }) === '99');
ok('productIdOf 缺失 → 空串（脏行单独计数）', productIdOf({}) === '' && productIdOf({ product_id: null }) === '' && productIdOf(null) === '');

/* ── T6b normalizeProductUrl（竞品 product_url 丢查询串缺陷的修法）────────── */
console.log('\n=== T6b normalizeProductUrl ===');
const G = '601102473782990';
ok('裸 goods.html → 补 goods_id', normalizeProductUrl('https://www.temu.com/goods.html', G) === 'https://www.temu.com/goods.html?goods_id=' + G);
ok('http 形态也补', normalizeProductUrl('http://www.temu.com/goods.html', G) === 'http://www.temu.com/goods.html?goods_id=' + G);
ok('pathname 带前缀的 goods.html 也补', normalizeProductUrl('https://www.temu.com/us-zh-Hans/goods.html', G) === 'https://www.temu.com/us-zh-Hans/goods.html?goods_id=' + G);
ok('已带 goods_id → 原样（幂等，不二次改写）', normalizeProductUrl('https://www.temu.com/goods.html?goods_id=' + G, G) === 'https://www.temu.com/goods.html?goods_id=' + G);
ok('SEO 链接（-g-<id>.html）原样', normalizeProductUrl('https://www.temu.com/us-zh-Hans/x-g-605746901141151.html', '605746901141151') === 'https://www.temu.com/us-zh-Hans/x-g-605746901141151.html');
ok('其他查询串保留', normalizeProductUrl('https://www.temu.com/goods.html?from=abc', G) === 'https://www.temu.com/goods.html?from=abc&goods_id=' + G);
ok('goods_id 非正整数 → 原样（不编 id）', normalizeProductUrl('https://www.temu.com/goods.html', '') === 'https://www.temu.com/goods.html'
  && normalizeProductUrl('https://www.temu.com/goods.html', null) === 'https://www.temu.com/goods.html'
  && normalizeProductUrl('https://www.temu.com/goods.html', '12x') === 'https://www.temu.com/goods.html');
ok('空/非字符串 URL → 空串', normalizeProductUrl(null, G) === '' && normalizeProductUrl(undefined, G) === '' && normalizeProductUrl('  ', G) === '' && normalizeProductUrl(123, G) === '');
ok('非法 URL → 原样（不抛）', normalizeProductUrl('not a url', G) === 'not a url');
ok('前后空白被修剪', normalizeProductUrl('  https://www.temu.com/goods.html  ', G) === 'https://www.temu.com/goods.html?goods_id=' + G);

/* ── T7 源码级契约（防回退） ───────────────────────────────────────────── */
console.log('\n=== T7 源码级契约 ===');
const cliSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'import-taojin-collect.mjs'), 'utf8');
ok('CLI 默认 dry-run（不给 --yes-write 就不写）', /if \(!WRITE\) \{[\s\S]*?dry-run 结束/.test(cliSrc));
ok('CLI 仍调用 assertFetchClosed（反静默截断没被绕开）', /assertFetchClosed\(\{/.test(cliSrc));
ok('CLI 保留 write-manifest 逐条清单', /\[write-manifest\] 清单共/.test(cliSrc));
ok('CLI 保留写后核证（既有行一个字节都没动）', /一个字节都没动/.test(cliSrc));
ok('CLI 的 token 只在页面内用（不落盘、不打印）', /window\.__cap\.auth/.test(cliSrc) && !/console\.log\([^)]*__cap\.auth/.test(cliSrc));
ok('CLI 返回 {status,text} 对象而非 JSON.stringify（防 4MB WS 上限）', /return \{status:r\.status,text:await r\.text\(\)\}/.test(cliSrc));

console.log(`\n${bad === 0 ? 'OK taojin-collect-import 全部断言通过' : `FAIL taojin-collect-import：${bad} 条断言未通过`}`);
process.exit(bad === 0 ? 0 : 1);
