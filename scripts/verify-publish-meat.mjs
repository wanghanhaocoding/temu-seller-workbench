/**
 * 采集肉（meat）的真值携带性验证 —— server/publish-template-merge.mjs 的 meatFromDetailJson
 *
 * 为什么要有：发布链声称有**两道** R-03 闸门：
 *   ① 合并模块的 meatFromDetailJson：`envelope.fetchStatus !== 'ok'` 直接 throw；
 *   ② 任务模块的显式复核（防注入实现绕过）：读 `meat.fetchStatus`。
 * 而原先 meat 的返回体**没有** `fetchStatus` 字段（只带了 `provenance`，其形状是
 * {readFrom, pathsUsed, notAvailable}）—— 于是 ② 的 `?? null` 在生产路径上恒为 null、从不生效，
 * 写入清单里的 manifest.fetchStatus 也恒 null（审计物有空洞）。
 *
 * 本套件只验证「供方」这一侧：meat 必须携带**真实** fetchStatus（查看现在的 `?? null` 才成立）。
 * 任务模块消费侧由同一字段驱动，无需 mock 整个 client。
 *
 * 纯函数级：不连库、不联网、不起服务（meatFromDetailJson 的第二个参数 row 可缺省）。
 */
import { meatFromDetailJson } from '../server/publish-template-merge.mjs';

const checks = [];
const check = (name, actual, expected) => {
  checks.push({ name, actual, expected, ok: JSON.stringify(actual) === JSON.stringify(expected) });
};
const checkTrue = (name, ok, note) => {
  checks.push({ name, actual: ok ? 'ok' : `不成立${note ? '(' + note + ')' : ''}`, expected: 'ok', ok: !!ok });
};
const fmt = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/** 造一个最小可用 envelope（只需 fetchStatus + 几个被读的字段） */
const envOf = (fetchStatus, extra = {}) => ({
  goodsId: '990000000000904',
  fetchStatus,
  identity: { title: '验证套件-商品' },
  carousel: { bannerList: [{ url: 'https://img.kwcdn.com/a.jpeg', width: 800, height: 800 }] },
  dimensionsWeight: {},
  pricing: {},
  skus: { skuList: [], specDimensions: [] },
  extCode: { value: 'X-1', source: 'page' },
  provenance: { readFrom: 'rawData.store', pathsUsed: ['p'], notAvailable: ['q'] },
  ...extra,
});

// ① ok → 带出真实 'ok'（这是本轮修的那一格）
const m1 = meatFromDetailJson(envOf('ok'), {});
check('meat.fetchStatusCarried', m1.fetchStatus, 'ok');
// ② 纵深防御的**供方**侧：原样保留 provenance（形状不含 fetchStatus，不得拿它顶替）
check('meat.provenanceUntouched', m1.provenance.readFrom, 'rawData.store');
check('meat.provenanceHasNoFetchStatus', 'fetchStatus' in m1.provenance, false);
// ③ 第 1 道闸门仍然有效：非 ok 一律 throw，且消息里带字面值（可定位）
const throwsWith = (fn) => {
  try { fn(); return null; } catch (e) { return e; }
};
for (const bad of ['partial', 'parse_error', 'rate_limited']) {
  const e = throwsWith(() => meatFromDetailJson(envOf(bad), {}));
  checkTrue(`gate1.throwsOn:${bad}`, !!e, '没有抛错');
  checkTrue(`gate1.messageCarriesValue:${bad}`, new RegExp('fetchStatus=' + bad).test(e?.message ?? ''), e?.message?.slice(0, 60));
}
// ④ 缺 fetchStatus（老数据/注入实现）→ 第 1 道闸门按「不是 ok」处理（undefined !== 'ok'）
checkTrue('gate1.throwsOnMissing', !!throwsWith(() => meatFromDetailJson(envOf(undefined), {})), '缺字段竟未抛错');
// ⑤ ok 时其余「肉」字段照常带出（不得因新增字段而破坏既有口径）
check('meat.carouselUrls', m1.carouselImageUrls, ['https://img.kwcdn.com/a.jpeg']);
check('meat.imagesKept', m1.images.length, 1);
check('meat.extCodeKept', m1.extCode, { value: 'X-1', source: 'page' });
check('meat.goodsId', m1.goodsId, '990000000000904');
check('meat.title', m1.productName, '验证套件-商品');

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ` ${fmt(c.actual)} != ${fmt(c.expected)}`}`);
console.log(failed.length === 0
  ? `采集肉真值：${checks.length}/${checks.length} 一致`
  : `采集肉真值：${checks.length - failed.length}/${checks.length} 不一致`);
process.exitCode = failed.length === 0 ? 0 : 1;
