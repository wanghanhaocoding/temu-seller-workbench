/**
 * 「采集商品发布」状态折叠（纯函数，零 IO）
 *
 * 为什么要有它：采集箱 UI 要展示每个采集商品的「发布状态」，但真源是 task_log（任务引擎的逐条日志）。
 * 一次发布任务会给同一个 goodsId 写多条日志（重试/续跑/多次发起），UI 只关心「最新一次结果」。
 * 本模块把 `listTaskLog()` 的原始行按「序首次出现」折叠成每个 goodsId 的状态，保持零依赖、零副作用，
 * 便于用夹具逐态断言（不碰 SQLite、不碰网络）。
 *
 * 五态口径（**draft-only**：本 Session 只到草稿，「已建草稿」≠ 真发布）：
 *   · pending   无日志记录 —— 由前端本地计算（本模块不会产出该态，缺失即待发布）
 *   · dry_run   dry_run===1 **且 ok===1** → 演练**成功**（未写平台）
 *   · drafted   ok===1（dry_run!==1） → draft/save 成功＝草稿已建（不是真发布）
 *   · published ok===1（dry_run!==1）且 message 以「已发布 」开头 → publishMode=publish 正式上架成功
 *               （前缀与 publish-from-collect-task.mjs 的 LIVE_OK_PREFIX 同步；草稿成功文案以「已存草稿」开头，不会误判）
 *   · skipped   skipped===1    → 任务主动跳过
 *   · failed    其余            → 显式失败（message 带真实原因，含 fetchStatus=… 之类）
 *
 * ⚠ CORR-004：`dry_run` 只在 **ok===1** 时成立。任务引擎对「失败的演练」也写 dry_run=1 且 ok=0
 *   （演练在 draft 之前就失败，例如 fetchStatus 不是 ok）；若把 dry_run 放在 ok 之前无条件判，
 *   失败演练会被折叠成蓝色「已演练」成功态、counts.failed 漏计 —— 故失败态的权重必须高于成功态。
 *
 * 入参约定：`rows` 为 `listTaskLog()` 的原始行，且**已按 `id DESC` 排序**（越靠前越新）。
 * 因此本函数对每个 item_key 只取「首次出现」的那一行作为最新结果，后续同 key 行忽略。
 */

/** 本状态折叠对应的任务类型（唯一消费者：采集商品发布任务 server/publish-from-collect-task.mjs） */
export const PUBLISH_TASK_TYPE = 'publishFromCollect';

/** 五态枚举（顺序即 UI 展示优先级；pending 由前端本地补，不在 logs 里出现） */
export const PUBLISH_STATES = ['pending', 'dry_run', 'drafted', 'published', 'failed', 'skipped'];

/** 正式发布成功的 message 前缀（= publish-from-collect-task.mjs 的 LIVE_OK_PREFIX；本模块零依赖，故复写一份） */
export const LIVE_OK_PREFIX = '已发布 ';

/**
 * 把 task_log 行折叠成「每个 goodsId 的最新一次发布结果」。
 *
 * @param {Array<object>} rows listTaskLog() 原始行（已按 id DESC）
 * @param {{ taskType?: string }} [opts]
 * @returns {{
 *   taskType: string,
 *   states: Record<string, { state: string, at: string|null, batchId: string|null,
 *                            dryRun: boolean, ok: boolean, skipped: boolean, message: string }>,
 *   counts: { drafted: number, published: number, failed: number, skipped: number, dryRun: number }
 * }}
 */
export function publishStatesFromLog(rows, { taskType = PUBLISH_TASK_TYPE } = {}) {
  const states = {};
  const counts = { drafted: 0, published: 0, failed: 0, skipped: 0, dryRun: 0 };
  const list = Array.isArray(rows) ? rows : [];

  for (const row of list) {
    if (!row) continue;
    // 防御：调用方已按 taskType 过滤；万一混入别的任务行也不污染（只认目标 taskType）
    if (row.task_type != null && row.task_type !== taskType) continue;

    const goodsId = row.item_key == null ? '' : String(row.item_key).trim();
    if (!goodsId) continue;
    // rows 已按 id DESC：首次出现 = 最新一次结果
    if (Object.prototype.hasOwnProperty.call(states, goodsId)) continue;

    const dryRun = row.dry_run === 1;
    const ok = row.ok === 1;
    const skipped = row.skipped === 1;
    // CORR-004：失败态优先于成功态 —— 失败的演练（dry_run=1 且 ok=0）必须判 failed，不得折叠成 dry_run。
    // 先按 ok 判成功与否，再按 dry_run 区分「演练成功 / 草稿成功」。
    const message = row.message ?? '';
    const state = dryRun
      ? (ok ? 'dry_run' : 'failed')
      : ok ? (String(message).startsWith(LIVE_OK_PREFIX) ? 'published' : 'drafted')
        : skipped ? 'skipped' : 'failed';

    states[goodsId] = {
      state,
      at: row.at ?? null,
      batchId: row.batch_id ?? null,
      dryRun,
      ok,
      skipped,
      message,
    };

    // counts 只统计「出现过的 goodsId」；pending 不存在于此（缺席即待发布）
    if (state === 'drafted') counts.drafted++;
    else if (state === 'published') counts.published++;
    else if (state === 'failed') counts.failed++;
    else if (state === 'skipped') counts.skipped++;
    else if (state === 'dry_run') counts.dryRun++;
  }

  return { taskType, states, counts };
}
