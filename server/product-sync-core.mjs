/**
 * 商品同步核心 —— 四档在售状态全量拉取，供 CLI 脚本和后端接口复用
 *
 * 在售状态以接口 skcTopStatus 筛选为准（合法值 0/100/200/300，四档不重叠且全覆盖）：
 *   100 在售 · 0 不在售（已下架）· 200 已下架/终止 · 300 已删除（行上有恢复倒计时）
 * 不带筛选时行上的 skcTopStatus 只是「代表状态」，与筛选结果不等价，所以必须按档拉。
 */

import {
  upsertProducts, setSyncState, productStats, markStaleProducts,
  SALE_STATUS, SALE_STATUS_VALUES,
} from './product-db.mjs';

const PRODUCT_PAGE = '/visage-agent-seller/product/skc/pageQuery';

export const BUCKET_LABEL = {
  [SALE_STATUS.ON_SALE]: '在售',
  [SALE_STATUS.OFF]: '不在售',
  [SALE_STATUS.OFF_TERMINATED]: '已下架/终止',
  [SALE_STATUS.DELETED]: '已删除',
  [SALE_STATUS.STALE]: '本地残留',
};

/**
 * @param {object} o
 * @param {import('./temu-client.mjs').TemuClient} o.client
 * @param {number[]} [o.buckets]      要拉的档位，默认四档全拉
 * @param {number}   [o.pageSize=500]  接口上限 1000；实测 1000 易触发 30s 超时，500 最稳
 * @param {number}   [o.concurrency=8] 并发页数（实测：在售全量约 9900 条约 56s；并发 6 约 65s，串行要 4.6 分钟）
 * @param {number}   [o.maxPages]      每档最多拉多少页（自测用）
 * @param {(p: object) => void} [o.onProgress] 进度回调
 */
export async function runSync({
  client,
  buckets = SALE_STATUS_VALUES,
  pageSize = 500,
  concurrency = 8,
  maxPages = null,
  onProgress = () => {},
} = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const runStartedAt = new Date().toISOString();

  const apiTotals = {};
  const failedPages = [];
  let received = 0;
  let written = 0;

  /** 单页拉取，超时/限流重试 3 次 */
  async function fetchPage(bucket, page) {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await client.globalReq(PRODUCT_PAGE, { page, pageSize, skcTopStatus: bucket });
        return r.pageItems ?? [];
      } catch (e) {
        if (attempt >= 3) throw e;
        onProgress({ phase: 'retry', bucket, page, attempt });
        await sleep(800 * attempt);
      }
    }
  }

  for (const bucket of buckets) {
    if (!SALE_STATUS_VALUES.includes(bucket)) throw new Error(`非法档位：${bucket}`);
    const label = BUCKET_LABEL[bucket] ?? String(bucket);

    const head = await client.globalReq(PRODUCT_PAGE, { page: 1, pageSize, skcTopStatus: bucket });
    const total = head.total;
    apiTotals[bucket] = total;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const endPage = maxPages ? Math.min(totalPages, maxPages) : totalPages;

    onProgress({ phase: 'bucket-start', bucket, label, total, totalPages: endPage });

    // 第 1 页已经在手
    const first = head.pageItems ?? [];
    let done = 0;
    const res1 = upsertProducts(first, { statusBucket: bucket });
    done += res1.received;
    received += res1.received;
    written += res1.written;
    onProgress({ phase: 'page', bucket, label, page: 1, totalPages: endPage, done, total });

    // 剩余页并发拉
    const queue = [];
    for (let p = 2; p <= endPage; p++) queue.push(p);
    const fetched = [];
    async function worker() {
      while (queue.length) {
        const p = queue.shift();
        try {
          const items = await fetchPage(bucket, p);
          fetched.push({ page: p, items });
          // 拉取阶段也报进度：并发抓取时若不报，进度条会长时间“卡”在第一页
          onProgress({
            phase: 'fetch', bucket, label, page: fetched.length, totalPages: endPage,
            done: Math.min(total, fetched.length * pageSize), total,
          });
        } catch (e) {
          failedPages.push({ bucket, page: p, error: String(e.message).slice(0, 80) });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));

    // 按页序写库（保持与串行一致的聚合顺序）
    fetched.sort((a, b) => a.page - b.page);
    for (const { page, items } of fetched) {
      const res = upsertProducts(items, { statusBucket: bucket });
      done += res.received;
      received += res.received;
      written += res.written;
      onProgress({ phase: 'page', bucket, label, page, totalPages: endPage, done, total });
    }
    await sleep(300);
  }

  setSyncState('last_sync', new Date().toISOString());

  // 四档完整跑完时，把 Temu 已不返回的本地残留行标出来，让四档计数能逐一对上
  const full = buckets.length === SALE_STATUS_VALUES.length && !maxPages && !failedPages.length;
  const staleMarked = full ? markStaleProducts(runStartedAt) : 0;

  const st = productStats();
  const counts = SALE_STATUS_VALUES.map((bucket) => ({
    bucket,
    label: BUCKET_LABEL[bucket] ?? String(bucket),
    db: st.bySaleStatus.find((x) => x.status === bucket)?.count ?? 0,
    api: apiTotals[bucket] ?? null,
  }));

  return {
    received,
    written,
    staleMarked,
    failedPages,
    apiTotals,
    counts,
    stats: st,
    elapsedMs: Date.now() - t0,
  };
}
