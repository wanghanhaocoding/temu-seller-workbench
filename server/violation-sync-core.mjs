/**
 * 「违规待整改」同步核心 —— 供 CLI 脚本和后端接口复用
 *
 * Temu 页面：卖家后台 → 商品管理 → 上新生命周期管理（/newon/product-select）
 * 列表行的「待办」会把这些商品标成「违规待整改」，点开是弹窗表格
 * （违规维度 / 违规站点 / 违规详情 / 整改意见 / 状态）。
 *
 * 为什么是「本地 SPU 分批」而不是「翻页扫全量」：
 *   列表接口 POST /api/kiana/mms/robin/searchForChainSupplier 有深度翻页限制 ——
 *   第 60 页报「不允许深度翻页，请添加查询条件、减少数据范围后重试」，
 *   第 200 页报「Exceeds 100 pages」。所以翻不到 2.3 万条。
 *   它支持 productSpuIdList 条件（≤500 个），加上条件后每个请求只有第 1 页，
 *   于是用本地商品库的 SPU 分批查（每批 100 = pageSize 上限，一批一页）。
 *
 * 两步：
 *   1) searchForChainSupplier { productSpuIdList: 一批SPU } → 行里的 punishInfoList
 *      标出「哪些 SPU 有违规」，但这里的 details / suggestion 是 null（精简版）。
 *   2) queryPunishInfo { productId }（必填）→ 该 SPU 完整违规明细，就是弹窗那张表。
 *      违规 SPU 占比很低（实测 2.3 万条里约 0.4%），所以第 2 步只为命中的 SPU 调用。
 */

import {
  replaceViolations, pruneViolations, setSyncState, violationStats, listProductIds,
} from './product-db.mjs';

const LIST = '/api/kiana/mms/robin/searchForChainSupplier';
const PUNISH = '/api/kiana/mms/robin/queryPunishInfo';

/** 接口硬限制 */
const PAGE_SIZE_MAX = 100;
const SPU_LIST_MAX = 500;

/** 行上是否带违规（punishInfoList / allPunishInfoList / skuPunishInfoList 任一非空） */
function hasPunish(row) {
  return (Array.isArray(row.punishInfoList) && row.punishInfoList.length > 0)
    || (Array.isArray(row.allPunishInfoList) && row.allPunishInfoList.length > 0)
    || (Array.isArray(row.skuPunishInfoList) && row.skuPunishInfoList.length > 0);
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * @param {object} o
 * @param {import('./temu-client.mjs').TemuClient} o.client
 * @param {number}   [o.batchSize=100]   每批查询多少个 SPU（≤500，且不超过 pageSize 上限）
 * @param {number}   [o.concurrency=6]   并发批数
 * @param {number}   [o.maxBatches]      最多查多少批（自测用，会跳过残留清理）
 * @param {(p: object) => void} [o.onProgress] 进度回调
 */
export async function runViolationSync({
  client,
  batchSize = PAGE_SIZE_MAX,
  concurrency = 6,
  maxBatches = null,
  onProgress = () => {},
} = {}) {
  if (batchSize > SPU_LIST_MAX) throw new Error(`batchSize 不能超过 ${SPU_LIST_MAX}（productSpuIdList 上限）`);
  if (batchSize > PAGE_SIZE_MAX) throw new Error(`batchSize 不能超过 ${PAGE_SIZE_MAX}（pageSize 上限）`);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const runStartedAt = new Date().toISOString();

  // 扫描范围＝本地商品库的全部 SPU（生命周期列表与商品列表是同一批商品）
  const spuIds = listProductIds();
  if (!spuIds.length) {
    throw new Error('本地商品库为空，无法确定扫描范围：请先同步商品（node server/product-sync.mjs），再同步违规');
  }

  const batches = chunk(spuIds, batchSize);
  const endBatch = maxBatches ? Math.min(batches.length, maxBatches) : batches.length;

  const failedBatches = [];
  const failedDetails = [];
  const violating = new Set();
  let scanned = 0;
  let writtenRows = 0;
  let writtenProducts = 0;

  /** 带重试的请求（超时/限流重试 3 次） */
  async function req(path, body, tag) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await client.globalReq(path, body);
      } catch (e) {
        if (attempt >= 3) throw e;
        onProgress({ phase: 'retry', tag, attempt });
        await sleep(800 * attempt);
      }
    }
  }

  // ── 第 1 步：按批找有违规的 SPU ───────────────────────
  onProgress({ phase: 'scan-start', spuTotal: spuIds.length, batches: endBatch });

  const queue = [];
  for (let i = 0; i < endBatch; i++) queue.push(i);
  let batchesDone = 0;
  async function scanWorker() {
    while (queue.length) {
      const i = queue.shift();
      const ids = batches[i];
      try {
        const r = await req(LIST, { pageSize: batchSize, pageNum: 1, removeStatus: 0, productSpuIdList: ids }, `list:${i + 1}`);
        const rows = r?.dataList ?? [];
        scanned += rows.length;
        for (const row of rows) if (hasPunish(row)) violating.add(Number(row.productId));
      } catch (e) {
        failedBatches.push({ batch: i + 1, error: String(e.message).slice(0, 80) });
      } finally {
        batchesDone += 1;
        onProgress({ phase: 'scan', done: batchesDone, total: endBatch, scanned, found: violating.size });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, scanWorker));

  // ── 第 2 步：逐个 SPU 拉完整违规明细 ───────────────────
  const ids = [...violating];
  onProgress({ phase: 'detail-start', found: ids.length });

  let done = 0;
  const detailQueue = ids.slice();
  async function detailWorker() {
    while (detailQueue.length) {
      const id = detailQueue.shift();
      try {
        const r = await req(PUNISH, { productId: id }, `punish:${id}`);
        const list = r?.punishInfoList ?? [];
        writtenRows += replaceViolations(id, list, runStartedAt);
        if (list.length) writtenProducts += 1;
      } catch (e) {
        failedDetails.push({ productId: id, error: String(e.message).slice(0, 80) });
      } finally {
        done += 1;
        onProgress({ phase: 'detail', done, total: ids.length, writtenProducts });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, detailQueue.length)) }, detailWorker));

  setSyncState('last_violation_sync', new Date().toISOString());

  // 整轮跑完（没截批、没有失败）时，清掉本次没写到的残留违规行
  const full = !maxBatches && !failedBatches.length && !failedDetails.length;
  const pruned = full ? pruneViolations(runStartedAt) : 0;

  return {
    spuTotal: spuIds.length,
    scanned,
    violatingProducts: ids.length,
    writtenProducts,
    writtenRows,
    pruned,
    failedBatches,
    failedDetails,
    stats: violationStats(),
    elapsedMs: Date.now() - t0,
  };
}
