/**
 * 下架商品任务（批量下架）
 *
 * 这里只保留「下架」这件事本身；进度/演练/限速/限流退避/停/续跑/日志全部由
 * server/task-runner.mjs 通用引擎负责。
 *
 * 同时保留原有的那套导出函数（startOfflineTask / resumeOfflineTask / getOfflineStatus /
 * stopOfflineTask / listOfflineLog / listOfflineJobs），把入参和返回映射到通用引擎，
 * 这样 api-server、前端弹窗和 scripts/verify-offline-task.mjs 都不用改。
 *
 * 安全约束（实测教训）：
 *   · 默认演练（dryRun=true），演练路径绝不调下架接口
 *   · 真下架必须带 confirm="DELIST"，且单次最多 REAL_DELIST_MAX 个
 *   · 后台弹窗明确警告：下架后再次上架成功率随时间下降，即便立即尝试部分地区也不足 70%
 */

import { db, queryProducts } from './product-db.mjs';
import {
  registerTask, startTask, resumeTask, getTaskStatus, stopTask, listTaskLog, listTaskJobs,
} from './task-runner.mjs';

export const OFFLINE_REASONS = [
  { value: 2001, label: '亏损下架' },
  { value: 2002, label: '业务调整下架' },
  { value: 2003, label: '经营、库存策略下架' },
  { value: 2004, label: '节假日原因下架' },
  { value: 2005, label: '物流问题下架' },
  { value: 2006, label: '测款失败下架' },
];

/** 真下架单次硬上限（演练不限） */
export const REAL_DELIST_MAX = 500;
/** 真下架必须带的确认令牌 */
export const CONFIRM_TOKEN = 'DELIST';

export const OFFLINE_TASK_ID = 'offline';

function normalizeIds(productIds) {
  return [...new Set((productIds ?? []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
}

// ── 注册任务定义 ─────────────────────────────────────────
registerTask({
  id: OFFLINE_TASK_ID,
  label: '下架商品',
  dryRunSupported: true,
  confirmToken: CONFIRM_TOKEN,
  maxReal: REAL_DELIST_MAX,
  interfaceStatus: 'ready',
  // 队列语义（docs/contracts/task-services.md#3 removedNoSales 行）：项间固定等待 5000ms
  // （全托口径）；半托的 data.sleepTime||10s 由 options.sleepTime 覆盖（引擎内优先）。
  sleepMs: 5000,
  note: '按 SPU 下架其全部在售 SKC。下架接近不可逆（后台提示再次上架成功率随时间下降，部分地区不足 70%），请先用演练确认清单。',
  fields: [
    { name: 'offSaleType', label: '下架原因类型', type: 'select', required: true, options: OFFLINE_REASONS, default: 2001 },
    { name: 'reason', label: '下架原因文本', type: 'text', required: true, maxlength: 100, default: '长期零动销，清理库存' },
    // 下面是「筛候选」用的条件：点「载入待办」时按这些条件从本地库挑商品
    { name: 'catId', label: '类目', type: 'select', optionsFrom: 'categories' },
    { name: 'priceMax', label: '申报价上限（¥）', type: 'number', min: 0 },
    { name: 'salesMax', label: '销量上限（填 0 = 只看零动销）', type: 'number', min: 0, default: 0 },
    { name: 'maxCandidates', label: '候选上限', type: 'number', min: 1, max: 500, default: 500 },
    { name: 'batchSize', label: '每批数量', type: 'number', default: 20, min: 1, max: 200 },
  ],
  item: { key: 'productId', label: 'SPU（productId）', hint: '点「按条件载入候选」按下面的筛选条件从本地库挑商品；也可用「选择商品」勾选或手输' },
  candidatesLabel: '按条件载入候选',
  /** 只读候选：复用本地库筛选（等价于原「预览候选」） */
  async listCandidates({ limit = 500, options = {} } = {}) {
    const r = queryProducts({
      page: 1,
      size: Math.min(500, Number(options?.maxCandidates) || limit),
      catId: options?.catId ?? undefined,
      salesMax: options?.salesMax ?? undefined,
      priceMax: Number.isFinite(Number(options?.priceMax)) && options?.priceMax !== '' && options?.priceMax !== null
        ? Math.round(Number(options.priceMax) * 100)   // 元 → 分
        : undefined,
      sort: 'default',
    });
    return (r.items ?? []).map((p) => ({
      key: p.productId,
      label: p.name ? String(p.name).slice(0, 40) : `SPU ${p.productId}`,
      detail: `销量 ${p.salesTotal ?? '-'} ｜ 申报价 ${p.priceMin != null ? (p.priceMin / 100).toFixed(2) : '-'}`,
    }));
  },
  async runItem({ client, item, options, dryRun }) {
    const productId = Number(item.payload?.productId ?? item.key);
    const rows = await client.skcsByProductId(productId);
    const onSaleSkcs = rows.filter((r) => r.skcTopStatus === 100).map((r) => Number(r.productSkcId));
    const skcs = onSaleSkcs.length ? onSaleSkcs : rows.map((r) => Number(r.productSkcId));

    if (!skcs.length) return { skipped: true, message: '未找到 SKC' };
    if (!onSaleSkcs.length) return { skipped: true, message: '当前不在售，跳过' };
    if (dryRun) return { ok: true, message: `演练：将下架 ${skcs.length} 个 SKC` };

    const res = await client.offlineProducts({
      productId,
      skcIds: skcs,
      offSaleType: options?.offSaleType ?? OFFLINE_REASONS[0].value,
      reason: options?.reason ?? '',
    });
    if (res.allOk) {
      const detail = res.results.map((x) => x.message).filter(Boolean).join('；');
      return { ok: true, message: `下架 ${skcs.length} 个 SKC：${detail || '操作成功'}` };
    }
    const msg = res.results.filter((x) => !x.ok).map((x) => x.message).filter(Boolean).join('；') || '部分 SKC 未下架';
    return { ok: false, message: msg };
  },
});

// ── 向后兼容：旧接口（api-server / 前端弹窗 / 桩测试都用这套） ──────────

/**
 * @param {object} o
 * @param {() => Promise<any>} o.getClient
 * @param {number[]} o.productIds
 * @param {number} [o.offSaleType=2001]
 * @param {string} [o.reason='']
 * @param {number} [o.batchSize=20]
 * @param {boolean} [o.dryRun=true]
 * @param {string} [o.confirm]  真下架必须等于 CONFIRM_TOKEN
 */
export async function startOfflineTask({
  getClient, productIds, offSaleType = 2001, reason = '', batchSize = 20,
  dryRun = true, confirm = '', delayMs = 1500, batchPauseMs = 15000,
} = {}) {
  const ids = normalizeIds(productIds);
  if (!ids.length) return { started: false, reason: 'productIds 为空' };
  if (!OFFLINE_REASONS.some((r) => r.value === Number(offSaleType))) {
    return { started: false, reason: `下架原因类型不合法，可选：${OFFLINE_REASONS.map((r) => r.value).join('/')}` };
  }
  const r = await startTask({
    taskId: OFFLINE_TASK_ID,
    getClient,
    items: ids.map((id) => ({ key: id, label: String(id), payload: { productId: id } })),
    options: { offSaleType: Number(offSaleType), reason: String(reason ?? '') },
    dryRun,
    confirm,
    batchSize,
    delayMs,
    batchPauseMs,
  });
  return r.started
    ? { ...r, realDelistMax: REAL_DELIST_MAX }
    : r;
}

export async function resumeOfflineTask({ getClient, batchId, mode = 'failed', confirm = '' } = {}) {
  const r = await resumeTask({ batchId, mode, confirm, getClient });
  return r.started ? { ...r, realDelistMax: REAL_DELIST_MAX } : r;
}

export function stopOfflineTask() {
  return stopTask();
}

/** 状态（失败清单字段名映射回 productId，兼容旧前端） */
export function getOfflineStatus() {
  const s = getTaskStatus();
  return {
    ...s,
    taskType: s.taskType ?? OFFLINE_TASK_ID,
    failures: (s.failures ?? []).map((f) => ({ productId: Number(f.key), message: f.message })),
  };
}

/** 日志（列名映射回旧格式：product_id / skc_count / off_sale_type / reason） */
export function listOfflineLog({ limit = 200, onlyFailed = false, batchId = null } = {}) {
  const rows = listTaskLog({ limit, onlyFailed, batchId, taskType: OFFLINE_TASK_ID });
  const job = batchId ? db.prepare('SELECT options FROM task_job WHERE batch_id = ?').get(batchId) : null;
  let opt = {};
  try { opt = job ? JSON.parse(job.options) : {}; } catch { /* 忽略 */ }
  return rows.map((r) => ({
    id: r.id,
    batch_id: r.batch_id,
    product_id: Number(r.item_key),
    skc_count: null,
    off_sale_type: opt.offSaleType ?? null,
    reason: opt.reason ?? null,
    ok: r.ok,
    skipped: r.skipped,
    message: r.message,
    dry_run: r.dry_run,
    at: r.at,
  }));
}

/** 任务列表（字段名映射回旧格式：offSaleType / reason） */
export function listOfflineJobs({ limit = 20 } = {}) {
  return listTaskJobs({ limit, taskType: OFFLINE_TASK_ID }).map((j) => ({
    ...j,
    offSaleType: j.options?.offSaleType ?? null,
    reason: j.options?.reason ?? null,
  }));
}

// ── 一次性把历史上 offline_job / offline_log 里的记录迁到通用表（幂等） ──
//
// 根因（2026-10-31 定位）：`offline_job` / `offline_log` 是**历史遗留表**，当前代码**建表处已不存在**
//   （全仓 grep `CREATE TABLE ... offline_job` 无命中；当前引擎用 task-runner.mjs 建的通用表 task_job / task_log）。
//   这两张表只残留在**老的生产库** `data/my-products.db` 里（实测存在，offline_job 3 行），
//   而任何用 `TEMU_DB_PATH` 指向**全新库**的校验脚本（check-collect-publish-e2e 的 `import('server/tasks-all.mjs')`
//   等）里根本没有这两张表 ⇒ 旧的 `SELECT * FROM offline_job` 必抛 `no such table: offline_job`，
//   被 catch 吞成一行 stderr「[task] 历史任务迁移失败」——那是**假失败**，不是真断裂。
//   处置：查询前先用 sqlite_master 探测建表侧存在性；无遗留表 = 没什么可迁，直接返回。
const tableExists = (name) => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(name).n === 1;

(function migrateLegacyRuns() {
  try {
    if (!tableExists('offline_job') || !tableExists('offline_log')) return; // 无遗留表 → 无可迁（不是错误）
    const legacyJobs = db.prepare('SELECT * FROM offline_job').all();
    if (!legacyJobs.length) return;
    const exists = db.prepare('SELECT 1 FROM task_job WHERE batch_id = ?');
    const insJob = db.prepare(`INSERT INTO task_job (batch_id, task_type, dry_run, options, items, status, total, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insLog = db.prepare(`INSERT INTO task_log (batch_id, task_type, item_key, item_label, ok, skipped, message, dry_run, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let jobs = 0;
    let logs = 0;
    for (const j of legacyJobs) {
      if (exists.get(j.batch_id)) continue;
      const ids = (() => { try { return JSON.parse(j.product_ids); } catch { return []; } })();
      insJob.run(
        j.batch_id, OFFLINE_TASK_ID, j.dry_run,
        JSON.stringify({ offSaleType: j.off_sale_type, reason: j.reason ?? '' }),
        JSON.stringify(ids.map((id) => ({ key: id, label: String(id), payload: { productId: id } }))),
        j.status, ids.length, j.created_at, j.updated_at,
      );
      jobs++;
      const rows = db.prepare('SELECT * FROM offline_log WHERE batch_id = ? ORDER BY id').all(j.batch_id);
      for (const r of rows) {
        insLog.run(r.batch_id, OFFLINE_TASK_ID, String(r.product_id), String(r.product_id), r.ok, r.skipped, r.message, r.dry_run, r.at);
        logs++;
      }
    }
    if (jobs || logs) console.log(`[task] 已迁移历史任务记录：${jobs} 个任务 / ${logs} 条日志`);
  } catch (e) {
    console.error('[task] 历史任务迁移失败:', e.message);
  }
})();
