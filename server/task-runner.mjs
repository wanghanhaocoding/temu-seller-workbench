/**
 * 通用任务引擎
 *
 * 目标：让「加一个新任务」只写三件事 —— 注册任务定义、实现 runItem、前端加个 tab。
 * 引擎负责今天已经实战验证过的这些东西（批量下架就是靠它跑通的）：
 *   · 单任务互斥（同一时间只跑一个任务）
 *   · 演练模式（dryRun，默认开；只读校验，绝不写）
 *   · 「真执行」护栏：confirm 令牌 + 单次上限（按任务定义）
 *   · 限速：逐项间隔（调用方 delayMs > 任务声明的 def.sleepMs（仅真执行）> 引擎默认 1.5s/项）
 *     + 每批暂停（演练也暂停）；任务声明的固定 sleep 语义见 registerTask 注释与 runQueue 上方说明
 *   · 限流自适应退避：识别 Temu 40002/Network Timeout 类错误，自动 3s→6s… 最多 30s，
 *     连续 5 次就暂停 60 秒（实测不限速会被打到 40002）
 *   · 失败重试（含超时/连接类 + 上游渠道瞬断 5xx），失败不中断、记入失败清单
 *   · 停止 / **暂停**（当前项跑完即停，项间等待立即惊醒）/ **续跑** / **运行中插队**（不必等整批）
 *     / 进度 / 逐条日志
 *
 * 任务定义契约：
 *   registerTask({
 *     id: 'offline',                  // 唯一 id，也是 URL 里的 :type
 *     label: '下架商品',
 *     dryRunSupported: true,
 *     confirmToken: 'DELIST',         // 真执行必填（不设则不需要）
 *     maxReal: 500,                   // 真执行单次上限
 *     interfaceStatus: 'ready',       // ready | todo | needs-capture（前端画 tab 用）
 *     needsTemu: false,               // 声明后：取不到 Temu 客户端也照跑（不碰平台的本地任务用）
 *     note: '说明文字（可空）',
 *     fields: [ ... ],                // 前端表单字段描述（纯展示用）
 *     concurrency: 3,                 // 并发上限（= 竞品 pLimit(n)）；默认 1 = 严格串行（既有任务不动）
 *     sleepMs: 5000,                  // 固定项间等待（= 竞品 sleep(5000)）；0/不声明 = 用调用方 delayMs（既有加固）
 *     reportData: { okCount: 0 },     // 初始计数对象（浅拷贝进 state）；runItem 内用 engine.count(name, delta) 累加
 *     retry: { maxRetry: 2, intervalMs: null },  // 未声明 = 引擎既有加固（3 次尝试 / 3s·6s）
 *     async beforeRun({ client, items, options, dryRun, engine }) -> any   // 可选：批次级只读预处理，整批只调一次
 *     async runItem({ client, item, options, dryRun, preloaded, engine }) -> { ok, skipped, message }
 *   })
 *
 * 注入给任务的 engine（契约 docs/contracts/task-services.md §0.1 / §3）：
 *   engine.note(text)            进度/提示文案（写 state.note）
 *   engine.count(name, delta=1)  累加 reportData[name]（只在任务声明了统计口径时才有意义）
 *   engine.isRunning()           唯一停止点：stopTask() 之后为 false，任务循环据此 return
 */

import { db } from './product-db.mjs';
import { createLogger } from './logger.mjs';

/** 任务引擎的运行诊断日志（与下面写进 task_log 表的 `log(row)` 互补：那个喂 UI，这个排查用） */
const diag = createLogger('task');

const registry = new Map();
const MAX_TRACKED_FAILURES = 500;

db.exec(`
CREATE TABLE IF NOT EXISTS task_job (
  batch_id     TEXT PRIMARY KEY,
  task_type    TEXT NOT NULL,
  dry_run      INTEGER NOT NULL,
  options      TEXT,
  items        TEXT NOT NULL,
  status       TEXT NOT NULL,
  total        INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_job_type ON task_job(task_type);

CREATE TABLE IF NOT EXISTS task_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id   TEXT,
  task_type  TEXT,
  item_key   TEXT,
  item_label TEXT,
  ok         INTEGER,
  skipped    INTEGER,
  message    TEXT,
  dry_run    INTEGER,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_log_batch ON task_log(batch_id);
CREATE INDEX IF NOT EXISTS idx_task_log_type ON task_log(task_type);
-- PERF-001：让 WHERE task_type = ? ORDER BY id DESC LIMIT ? 走索引有序（消除排序/全表扫），
-- 并与按 item_key 取最新一行的折叠查询（listTaskLog latestPerItem）配套。
CREATE INDEX IF NOT EXISTS idx_task_log_type_id ON task_log(task_type, id DESC);

-- 任务配置（按店铺 + 任务类型持久化）：对齐竞品每个 tab 的「保存配置」
CREATE TABLE IF NOT EXISTS task_config (
  mall_id    TEXT NOT NULL,
  task_type  TEXT NOT NULL,
  options    TEXT,
  scope      TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (mall_id, task_type)
);
`);

// 旧库补列：SQLite 没有 ADD COLUMN IF NOT EXISTS，先查 table_info 再补
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
// 记住的真执行令牌（免得每次手输）；空 = 没记住
ensureColumn('task_config', 'confirm_token', 'confirm_token TEXT');

const state = {
  running: false,
  // 启动中的同步占位：startTask 的 running 守卫在 await getClient()/listCandidates 之前判定，
  // 双开（连点/两个标签页）会都穿过守卫 → 撞同一个 batch_id 主键或互相踩状态。
  starting: false,
  stopRequested: false,
  // 暂停：不打断正在跑的那一项（豆包/Codex 中途强杀会留脏状态），只是项间不再起新项，
  // 并且把项间等待、批间暂停、限流退避全部立即唤醒 —— 所以「按了就有反应」。
  pauseRequested: false,
  batchId: null,
  taskType: null,
  taskLabel: null,
  dryRun: true,
  options: {},
  batchSize: 20,
  total: 0,
  done: 0,
  ok: 0,
  skipped: 0,
  failed: 0,
  current: null,
  startedAt: null,
  finishedAt: null,
  status: 'idle', // idle | running | done | stopped | error
  note: null,
  error: null,
  failures: [],
  reportData: null,   // 任务自定义统计（def.reportData 的浅拷贝；engine.count 累加）
  reportDataAt: null, // 最后一次统计更新的时间
};

/**
 * 可被暂停/停止/插队立即打断的等待。
 *
 * ms > 0 = 等这么久（或提前被唤醒）；ms <= 0 = 只等唤醒（暂停中的循环挂起用它）。
 * 为什么不用 AbortSignal：等待散落在项间间隔、批间暂停、限流退避三处，
 * 一个 wakeAll 就能让它们全部提前返回，不必给每条路径都穿信号。
 */
const wakeSet = new Set();
function wakeAll() {
  for (const fn of [...wakeSet]) {
    try { fn(); } catch { /* 单个唤醒失败不影响其他 */ }
  }
}
const sleep = (ms) => new Promise((resolve) => {
  let timer = null;
  const done = () => { if (timer) clearTimeout(timer); wakeSet.delete(done); resolve(); };
  if (ms > 0) timer = setTimeout(done, ms);
  wakeSet.add(done);
});

/**
 * 运行中批次的可变队列接口（requeueTask 用）。
 * 生命周期就在一次 runQueue 之内，批次结束后清空。
 */
const runtime = {
  queue: null,       // 活队列（和驱驶循环里的 cursor 配套）
  outcomes: null,    // key -> 'ok'|'skipped'|'fail'，插队重跑时要据此回退计数
  knownKeys: null,   // 批次已登记的 key（批次外新增项要相应加 total）
  insert: null,      // (list, front) => 插入到队首/队尾
  removePending: null, // (keys) => 移掉尚未开始的重复项
  pending: null,     // () => 还剩多少项没开始
};

function clearRuntime() {
  runtime.queue = null;
  runtime.outcomes = null;
  runtime.knownKeys = null;
  runtime.insert = null;
  runtime.removePending = null;
  runtime.pending = null;
}

/** 暂停中挂起：只在「继续 / 停止 / 插队」时被唤醒重新判断 */
async function waitWhilePaused() {
  while (state.pauseRequested && !state.stopRequested && state.status === 'running') {
    await sleep(0);
  }
}

export function registerTask(def) {
  if (!def?.id || typeof def.runItem !== 'function') {
    throw new Error('任务定义必须包含 id 与 runItem');
  }
  registry.set(def.id, {
    dryRunSupported: true,
    batchSize: 20,
    delayMs: 1500,
    batchPauseMs: 15000,
    interfaceStatus: 'ready',
    // 队列语义声明（契约 §3 横向对照）：默认值必须向后兼容 ——
    // concurrency 默认 1（严格串行）、sleepMs 默认 0（= 未声明，不改变既有 delayMs 限速）、
    // reportData 默认 null（只有声明了统计口径的任务才有）、retry 默认 null（用引擎既有加固）。
    concurrency: 1,
    sleepMs: 0,
    reportData: null,
    retry: null,
    note: '',
    fields: [],
    // 声明「一条待办长什么样」，供任务中心通用表单使用：
    // { key: 'productSkcId', label: 'SKC ID', hint: '每行一个' } → 前端映射成 item.payload[key]
    item: null,
    // 可选的批次级只读预处理（整个批次只调一次，返回值作为 preloaded 传给每个 runItem）
    beforeRun: null,
    ...def,
  });
}

/** 注册占位任务：接口还没接入，但要在任务中心显示 tab 与状态 */
export function registerPlaceholder({ id, label, interfaceStatus = 'todo', note = '' }) {
  registerTask({
    id,
    label,
    interfaceStatus,
    note,
    runItem: async () => {
      throw new Error(`任务「${label}」尚未接入（interfaceStatus=${interfaceStatus}）`);
    },
  });
}

/** 给前端画 tab 用的清单（含接口状态与字段描述） */
/** 取任务定义（供接口侧判断任务是否提供了只读候选） */
export function getTaskDef(id) {
  return registry.get(id) ?? null;
}

// ── 任务配置（对齐竞品的「保存配置」）──────────────────
const parseJson = (s, fallback) => {
  try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
};

/**
 * 保存/覆盖某店铺某任务的配置（options + scope + 记住的确认令牌）
 * confirmToken 传 undefined = 不动已记住的令牌；传空字符串 = 删掉它（「忘记」）
 */
export function saveTaskConfig({ mallId, taskType, options, scope, confirmToken }) {
  if (!mallId) throw new Error('mallId 必填');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO task_config (mall_id, task_type, options, scope, confirm_token, updated_at)
    VALUES (@mallId, @taskType, @options, @scope, @confirmToken, @now)
    ON CONFLICT(mall_id, task_type) DO UPDATE SET
      options = excluded.options,
      scope = excluded.scope,
      confirm_token = CASE WHEN @keepToken = 1 THEN task_config.confirm_token ELSE excluded.confirm_token END,
      updated_at = excluded.updated_at
  `).run({
    mallId: String(mallId),
    taskType: String(taskType),
    options: JSON.stringify(options ?? {}),
    scope: JSON.stringify(scope ?? {}),
    confirmToken: confirmToken ? String(confirmToken) : null,
    keepToken: confirmToken === undefined ? 1 : 0,
    now,
  });
  return getTaskConfig({ mallId, taskType });
}

/** 读某店铺某任务的配置；没有则返回 null */
export function getTaskConfig({ mallId, taskType }) {
  if (!mallId) return null;
  const r = db.prepare('SELECT * FROM task_config WHERE mall_id = ? AND task_type = ?').get(String(mallId), String(taskType));
  if (!r) return null;
  return {
    taskType: r.task_type,
    options: parseJson(r.options, {}),
    scope: parseJson(r.scope, {}),
    confirmToken: r.confirm_token ?? null,
    updatedAt: r.updated_at,
  };
}

/** 列某店铺的全部任务配置 */
export function listTaskConfigs({ mallId }) {
  if (!mallId) return [];
  return db.prepare('SELECT * FROM task_config WHERE mall_id = ? ORDER BY task_type').all(String(mallId))
    .map((r) => ({
      taskType: r.task_type,
      options: parseJson(r.options, {}),
      scope: parseJson(r.scope, {}),
      updatedAt: r.updated_at,
    }));
}

export function listTaskTypes() {
  return [...registry.values()].map((d) => ({
    id: d.id,
    label: d.label,
    dryRunSupported: d.dryRunSupported !== false,
    interfaceStatus: d.interfaceStatus ?? 'ready',
    note: d.note ?? '',
    fields: d.fields ?? [],
    item: d.item ?? null,
    // 是否提供了「载入待办」的只读候选（前端据此显示按钮）
    hasCandidates: typeof d.listCandidates === 'function',
    // 待办项留空时引擎是否自动载入候选（只对声明了它的任务生效）
    autoLoadCandidates: !!d.autoLoadCandidates,
    // 候选按钮的文案（例如「载入全部 JIT 商品」；不填则用「载入待办」）
    candidatesLabel: d.candidatesLabel ?? null,
    confirmToken: d.confirmToken ?? null,
    maxReal: d.maxReal ?? null,
    // ↓ 队列语义（只增字段，不动既有字段）：供前端与 TASK-011 的契约对照读取
    reportData: d.reportData ? { ...d.reportData } : null,
    concurrency: d.concurrency ?? 1,
    sleepMs: d.sleepMs ?? null,
  }));
}

export function getTaskStatus() {
  const { failures, ...rest } = state;
  return { ...rest, failures: failures.slice(0, 50) };
}

export function stopTask() {
  if (!state.running && !state.starting) return { stopped: false, reason: '当前没有正在跑的任务' };
  diag.warn(`收到停止请求 ${state.taskType} batch=${state.batchId} 已完成 ${state.done}/${state.total}`);
  state.stopRequested = true;
  state.pauseRequested = false;
  wakeAll();
  return { stopped: true, note: '已请求停止，当前项处理完后退出（可用 resume 续跑）' };
}

/**
 * 暂停（软暂停）：正在跑的那一项不被打断，只是不再开新项；
 * 项间等待/批间暂停/限流退避立即惊醒，所以不用干等几分钟。
 */
export function pauseTask() {
  if (!state.running) return { paused: false, reason: '当前没有正在跑的任务' };
  if (state.pauseRequested) return { paused: true, note: '已经在暂停中' };
  state.pauseRequested = true;
  state.note = '已暂停：当前这一项跑完就停（点「继续」恢复；点「插队重跑」可直接排到下一张）';
  diag.info(`暂停 ${state.taskType} batch=${state.batchId} 已完成 ${state.done}/${state.total}`);
  wakeAll();
  return { paused: true, note: '当前项跑完即停，点「继续」恢复' };
}

/** 继续（从暂停恢复） */
export function continueTask() {
  if (!state.running) return { paused: false, reason: '当前没有正在跑的任务' };
  if (!state.pauseRequested) return { paused: false, reason: '任务没在暂停中' };
  state.pauseRequested = false;
  state.note = null;
  diag.info(`继续 ${state.taskType} batch=${state.batchId}`);
  wakeAll();
  return { paused: false, note: '已继续' };
}

/**
 * 运行中插队（下面这个需求的正解）：批次还在跑的时候，把指定项排到「下一张」。
 *
 * 为什么不能简单地再调 startTask：引擎是单任务互斥（running 时一律拒绝），
 * 而失败项往往就差这几十秒等整批跑完 —— 插队就是把这几十秒省掉。
 * · 还没开始跑的同名项会被移掉（同一个 key 只跑一次）；
 * · 已经跑过的（失败项）会把完成的计数/失败清单回退，否则 done 会超过 total；
 * · 批次不在跑时返回 queued:false，调用方自行降级为 startTask / resume。
 */
export function requeueTask({ items, options = null, front = true } = {}) {
  if (!state.running || typeof runtime.insert !== 'function') {
    return { queued: false, reason: '当前没有运行中的任务（直接重抠或继续跑即可）' };
  }
  const list = (items ?? [])
    .filter((it) => it && it.key != null)
    .map((it) => (options && typeof options === 'object'
      ? { ...it, __options: { ...options } }   // 只作用于这次插队（例如 skipExisting:'redo'）
      : { ...it }));
  if (!list.length) return { queued: false, reason: '没有要重跑的项' };

  runtime.removePending(list.map((it) => String(it.key)));

  for (const it of list) {
    const k = String(it.key);
    const prev = runtime.outcomes.get(k);
    if (prev) {
      state.done = Math.max(0, state.done - 1);
      if (prev === 'ok') state.ok = Math.max(0, state.ok - 1);
      else if (prev === 'skipped') state.skipped = Math.max(0, state.skipped - 1);
      else {
        state.failed = Math.max(0, state.failed - 1);
        const at = state.failures.findIndex((f) => String(f.key) === k);
        if (at >= 0) state.failures.splice(at, 1);
      }
      runtime.outcomes.delete(k);
    }
    if (!runtime.knownKeys.has(k)) {
      runtime.knownKeys.add(k);
      state.total += 1;   // 批次外新增的项（运行中临时补一张）→ 分母跟着长
    }
  }

  runtime.insert(list, front !== false);
  state.note = `已插队 ${list.length} 项：当前这一项跑完就轮到它们`;
  diag.info(`运行中插队 ${state.taskType} batch=${state.batchId} 共${list.length}项 ${front !== false ? '队首' : '队尾'}`);
  wakeAll();
  return { queued: true, count: list.length, total: state.total, pending: runtime.pending() };
}

function parseItems(json) {
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function listTaskJobs({ limit = 20, taskType = null } = {}) {
  const rows = taskType
    ? db.prepare('SELECT * FROM task_job WHERE task_type = ? ORDER BY created_at DESC LIMIT ?').all(taskType, Math.min(100, Number(limit) || 20))
    : db.prepare('SELECT * FROM task_job ORDER BY created_at DESC LIMIT ?').all(Math.min(100, Number(limit) || 20));
  return rows.map((j) => {
    const { doneOk, failed } = handledItems(j.batch_id);
    const items = parseItems(j.items);
    return {
      batchId: j.batch_id,
      taskType: j.task_type,
      taskLabel: registry.get(j.task_type)?.label ?? j.task_type,
      dryRun: j.dry_run === 1,
      options: safeParse(j.options),
      status: j.status,
      total: items.length,
      doneOk: doneOk.size,
      failed: failed.size,
      remaining: items.filter((it) => !doneOk.has(String(it.key))).length,
      createdAt: j.created_at,
      updatedAt: j.updated_at,
    };
  });
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

export function listTaskLog({ limit = 200, onlyFailed = false, batchId = null, taskType = null, latestPerItem = false } = {}) {
  const cap = Math.min(2000, Number(limit) || 200);
  // PERF-001：折叠下推到 SQL —— 每个 item_key 只取最新一行（MAX(id)），且**不** SELECT *（避开 message 之外的全列）。
  //   仅当只按 task_type 过滤时启用；带 batchId / onlyFailed 的既有调用走原路径（契约不变）。
  if (latestPerItem && taskType && !batchId && !onlyFailed) {
    return db.prepare(`
      SELECT t.item_key, t.ok, t.skipped, t.dry_run, t.at, t.batch_id, t.message
      FROM task_log t
      JOIN (SELECT item_key AS k, MAX(id) AS mid FROM task_log WHERE task_type = ? GROUP BY item_key) m
        ON t.id = m.mid
      ORDER BY t.id DESC LIMIT ?
    `).all(taskType, cap);
  }
  const where = [];
  const params = [];
  if (onlyFailed) where.push('ok = 0 AND skipped = 0');
  if (batchId) { where.push('batch_id = ?'); params.push(batchId); }
  if (taskType) { where.push('task_type = ?'); params.push(taskType); }
  return db.prepare(`SELECT * FROM task_log ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`)
    .all(...params, cap);
}

function log(row) {
  db.prepare(`INSERT INTO task_log (batch_id, task_type, item_key, item_label, ok, skipped, message, dry_run, at)
    VALUES (@batch_id, @task_type, @item_key, @item_label, @ok, @skipped, @message, @dry_run, @at)`)
    .run(row);
}

function saveJob(job) {
  db.prepare(`INSERT INTO task_job (batch_id, task_type, dry_run, options, items, status, total, created_at, updated_at)
    VALUES (@batch_id, @task_type, @dry_run, @options, @items, @status, @total, @created_at, @updated_at)`)
    .run(job);
}

function updateJob(batchId, patch) {
  const cur = db.prepare('SELECT * FROM task_job WHERE batch_id = ?').get(batchId);
  if (!cur) return;
  db.prepare('UPDATE task_job SET status = ?, updated_at = ? WHERE batch_id = ?')
    .run(patch.status ?? cur.status, new Date().toISOString(), batchId);
}

/** 已处理项：ok/skipped 的不再处理；失败过且之后没成功的 = 续跑目标 */
function handledItems(batchId) {
  const rows = db.prepare('SELECT item_key, ok, skipped FROM task_log WHERE batch_id = ?').all(batchId);
  const doneOk = new Set();
  const failed = new Set();
  for (const r of rows) {
    if (r.ok === 1 || r.skipped === 1) doneOk.add(String(r.item_key));
    else failed.add(String(r.item_key));
  }
  for (const id of doneOk) failed.delete(id);
  return { doneOk, failed };
}

/** Temu 限流类错误（40002 Network Timeout / 请求频繁） */
const isThrottle = (msg) => /40002|Network Timeout|Try Again Later|频繁|频率|frequent/i.test(String(msg));

/** 可重试类错误（含超时/连接类 + 上游渠道瞬时不可用）
 *  末段 5xx/429/No available channel 是从 codex 链路实测补上的：上游抖一下
 *  （HTTP 503 / no available channel）原来会被当成终局失败，其实几秒后就恢复。
 */
const isRetryable = (msg) => /Invalid Login State|40002|Network Timeout|频率|frequent|Try Again Later|timeout|timed out|aborted|ECONNRESET|ETIMEDOUT|socket hang up|fetch failed|no available channel|upstream_status|overloaded|bad gateway|service unavailable|gateway timeout|\bHTTP\s*(?:429|5\d\d)\b/i
  .test(String(msg));

function pushFailure(key, label, message) {
  state.failed++;
  if (state.failures.length < MAX_TRACKED_FAILURES) {
    state.failures.push({ key, label, message });
  }
}

/**
 * 核心循环（新任务与续跑共用）
 *
 * 并发口径（契约 §3）：def.concurrency（默认 1）= 竞品 pLimit(n)。
 * concurrency === 1 时每次只启动一项并等它跑完 —— 与原来的严格串行逐项语义完全一致；
 * > 1 时用「在飞集合 + 游标」把同时在跑的项数压在上限内。
 *
 * 项间等待：options.sleepTime（秒，竞品 data.sleepTime||5s 口径）优先；否则按
 * 「调用方显式 delayMs > def.sleepMs（真实执行）> delayMs（既有加固）」取，具体见下方注释。
 */
async function runQueue({ def, getClient, items, batchId, dryRun, options, batchSize, delayMs, batchPauseMs, explicitDelayMs = null }) {
  const concurrency = Math.max(1, Number(def.concurrency) || 1);
  // def.sleepMs 默认 0 = 「未声明」：此时回落到调用方传入的 delayMs，
  // 不得因为默认值存在就把既有的 1.5s/项 限速吃掉（notes①「默认值必须向后兼容」）。
  // 项间等待优先级（从高到低）：
  //   1. options.sleepTime（秒）—— 契约 data.sleepTime||5s 的调用方覆盖口径；
  //   2. 调用方**显式传入的 delayMs** —— 引擎与既有验收脚本的快速通道（没它就守不住
  //      「不得放宽既有断言」：offline/activityLogout 等任务声明 sleepMs=5000 后，
  //      verify-offline-task / verify-new-tasks 里靠 delayMs 加速的用例会直接超时）；
  //   3. def.sleepMs —— 任务声明的固定 sleep（= 竞品每页 sleep 3s/5s/10s 的差异点）；
  //   4. delayMs（引擎默认 1.5s/项，既有加固）。
  // 演练例外：def.sleepMs 是「真实请求之间」的平台限速（竞品每页写请求后 sleep），
  // 演练不产生逐项写请求，所以演练完全沿用既有 delayMs 节奏 —— 这样「默认演练」的
  // 既有任务时序语义零变化（引擎本来就只在演练里把批间暂停压到 ≤1s）。
  const declaredSleepMs = Number(def.sleepMs) > 0 ? Number(def.sleepMs) : null;
  const perItemSleep = Number(options?.sleepTime) > 0
    ? Number(options.sleepTime) * 1000
    : (explicitDelayMs ?? (dryRun ? delayMs : (declaredSleepMs ?? delayMs)));
  // 重试口径（契约 §0.2）：def.retry = { maxRetry, intervalMs, retryIf }；attempt 上限 = 1 + maxRetry。
  // 未声明时沿用既有加固「3 次尝试 / 3s·6s」→ maxRetry=2（见 task notes① 与 plan.deviations G34-D3）；
  // intervalMs 为 null 时用既有的 3s·6s 递增退避。
  // retryIf(error) 是「只重试某类错误」的开关：返回 true = 只按它判，返回 false = 不重试，
  // 不声明则走既有 isRetryable(可重试) 口径。
  const { maxRetry, intervalMs, retryIf } = def.retry ?? { maxRetry: 2, intervalMs: null };
  const maxAttempts = 1 + Math.max(0, Number(maxRetry) || 0);

  Object.assign(state, {
    running: true,
    starting: false,
    status: 'running',
    stopRequested: false,
    pauseRequested: false,
    batchId,
    taskType: def.id,
    taskLabel: def.label,
    dryRun,
    options: options ?? {},
    batchSize,
    total: items.length,
    done: 0,
    ok: 0,
    skipped: 0,
    failed: 0,
    current: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    note: null,
    error: null,
    failures: [],
    reportData: def.reportData ? { ...def.reportData } : null,
    reportDataAt: null,
  });

  // 注入给任务的引擎能力：note（提示）/ count（统计累加）/ isRunning（唯一停止点，契约 §0.1）
  const engine = {
    note: (t) => { state.note = t; },
    count: (name, delta = 1) => {
      if (name == null) return;
      const d = Number(delta);
      if (!Number.isFinite(d)) return;
      if (!state.reportData) state.reportData = {};
      const key = String(name);
      state.reportData[key] = (Number(state.reportData[key]) || 0) + d;
      state.reportDataAt = new Date().toISOString();
    },
    isRunning: () => !state.stopRequested && state.status === 'running',
  };

  // 活队列：items 是启动快照，运行时不能改；插队/顺序调整都落到 queue 上。
  const queue = [...items];
  const outcomes = new Map();   // key -> 'ok'|'skipped'|'fail'（插队重跑时回退计数用）
  const knownKeys = new Set(queue.map((it) => String(it.key)));
  let cursor = 0;
  runtime.queue = queue;
  runtime.outcomes = outcomes;
  runtime.knownKeys = knownKeys;
  runtime.insert = (list, front) => {
    // 插到 cursor（= 下一项）而不是 0：< cursor 的都已经开始了，插进去会重跑一遍
    if (front) queue.splice(cursor, 0, ...list); else queue.push(...list);
  };
  runtime.removePending = (keys) => {
    const set = new Set(keys);
    for (let i = queue.length - 1; i >= cursor; i--) {
      if (set.has(String(queue[i].key))) queue.splice(i, 1);
    }
  };
  runtime.pending = () => queue.length - cursor;

  (async () => {
    let client = null;
    try {
      client = await getClient();
    } catch (e) {
      // 不碰 Temu 的本地任务（如 POD 出图）没登录态也要能跑；其余任务照旧中止，
      // 绝不在「取不到客户端」的情况下假装跑完。
      if (def.needsTemu === false) {
        client = null;
      } else {
        diag.error(`批次中止 ${def.id} batch=${batchId}：取客户端失败`);
        state.error = `取客户端失败：${e.message}`;
        state.status = 'error';
        state.running = false;
        state.starting = false;
        updateJob(batchId, { status: 'error' });
        return;
      }
    }

    let throttleStrikes = 0;
    async function backoffForThrottle() {
      throttleStrikes++;
      const wait = Math.min(30000, 3000 * throttleStrikes);
      diag.warn(`触发限流，已自动放慢：等待 ${Math.round(wait / 1000)} 秒（连续第 ${throttleStrikes} 次）batch=${batchId}`);
      state.note = `触发限流，已自动放慢：等待 ${Math.round(wait / 1000)} 秒（连续第 ${throttleStrikes} 次）`;
      await sleep(wait);
      if (throttleStrikes >= 5) {
        diag.warn(`限流严重，暂停 60 秒后继续 batch=${batchId}`);
        state.note = '限流严重，暂停 60 秒后继续';
        await sleep(60000);
        throttleStrikes = 0;
      }
    }

    // 批次级只读预处理：让任务在逐项执行前一次性把需要的索引建好
    // （例如分页拉全列表并建 Map），避免「每项查一次列表」的 O(N) 查询。
    let preloaded = null;
    if (typeof def.beforeRun === 'function') {
      state.note = '正在预载数据…';
      try {
        preloaded = await def.beforeRun({ client, items, options, dryRun, engine });
      } catch (e) {
        diag.error(`批次中止 ${def.id} batch=${batchId}：预处理（beforeRun）失败：${e.message}`);
        state.error = `预处理失败：${String(e.message).slice(0, 200)}`;
        state.status = 'error';
        state.running = false;
        state.starting = false;
        updateJob(batchId, { status: 'error' });
        return;
      }
      state.note = null;
    }

    let fatalStop = false;   // 「立刻中止整任务」信号（登录态失效；对齐既有 catch 里 break 的语义）

    /** 处理单项：重试 → 计数/日志 → 项间等待（并发闸门里的一格） */
    async function runOne(item) {
      state.current = item.label ?? item.key;
      let fatal = false;
      let outcome = 'fail';
      const itemTag = `${item.key}${item.label ? `(${item.label})` : ''}`;
      // 插队项可携带本次专用选项（例如重抠需要 skipExisting:'redo'），不污染整批 options
      const itemOptions = item.__options && typeof item.__options === 'object'
        ? { ...options, ...item.__options }
        : options;

      try {
        // runItem 内部对可重试错误自己重试；引擎负责计数与退避
        let res = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            diag.debug(`执行项 ${itemTag} 第 ${attempt}/${maxAttempts} 次 ${dryRun ? '[演练]' : '[真执行]'}`);
            res = await def.runItem({ client, item, options: itemOptions, dryRun, preloaded, engine });
            break;
          } catch (e) {
            lastErr = e;
            // 契约 §0.2：任何带 errorCode 的错误、以及 UnRetryError，都不重试直接抛；
            // 任务声明了 retryIf 就以它为准（例如「只重试上游瞬断」），不声明则走默认白名单
            if (e?.name === 'UnRetryError') break;
            const verdict = typeof retryIf === 'function' ? retryIf(e) : null;
            if (verdict === false) break;
            if (verdict !== true) {
              if (e?.errorCode != null) break;
              if (!isRetryable(e.message)) break;
            }
            diag.warn(`项 ${itemTag} 第 ${attempt} 次失败，将重试：${e.message}`);
            state.note = `第 ${attempt} 次重试中…`;
            await sleep(intervalMs != null ? Number(intervalMs) : 3000 * attempt);
          }
        }
        if (!res) throw lastErr;
        diag.debug(`项 ${itemTag} 结果 ${res.skipped ? 'skipped' : res.ok ? 'ok' : 'fail'}：${res.message ?? ''}`);
        if (res.skipped) {
          outcome = 'skipped';
          state.skipped++;
          log({ batch_id: batchId, task_type: def.id, item_key: String(item.key), item_label: item.label ?? '', ok: 0, skipped: 1, message: res.message ?? '跳过', dry_run: dryRun ? 1 : 0, at: new Date().toISOString() });
        } else if (res.ok) {
          outcome = 'ok';
          throttleStrikes = 0;
          state.note = null;
          state.ok++;
          log({ batch_id: batchId, task_type: def.id, item_key: String(item.key), item_label: item.label ?? '', ok: 1, skipped: 0, message: res.message ?? '操作成功', dry_run: dryRun ? 1 : 0, at: new Date().toISOString() });
        } else {
          pushFailure(item.key, item.label, res.message ?? '失败');
          log({ batch_id: batchId, task_type: def.id, item_key: String(item.key), item_label: item.label ?? '', ok: 0, skipped: 0, message: res.message ?? '失败', dry_run: dryRun ? 1 : 0, at: new Date().toISOString() });
          if (isThrottle(res.message)) await backoffForThrottle(); else throttleStrikes = 0;
        }
      } catch (e) {
        const raw = String(e.message).slice(0, 200);
        diag.warn(`项 ${itemTag} 失败：${raw}`);
        pushFailure(item.key, item.label, raw);
        log({ batch_id: batchId, task_type: def.id, item_key: String(item.key), item_label: item.label ?? '', ok: 0, skipped: 0, message: raw, dry_run: dryRun ? 1 : 0, at: new Date().toISOString() });
        if (isThrottle(raw)) await backoffForThrottle(); else throttleStrikes = 0;
        if (/Invalid Login State|登录已失效/i.test(raw)) {
          diag.error(`登录态失效，任务中止（可用 resume 续跑）batch=${batchId} 项=${itemTag}：${raw}`);
          state.error = '登录态失效，任务中止（可用 resume 续跑）';
          fatal = true;      // 此项收尾后不再等间隔
          fatalStop = true;  // 不再启动新项（在飞的跑完）
        }
      } finally {
        // 无论成功/失败/break 都算处理过，保证 ok+skipped+failed === done
        state.done++;
        outcomes.set(String(item.key), outcome);
      }

      // 登录态失效那一项不再等项间间隔（对齐既有「catch 里 break」的语义）
      if (fatal) return;

      await sleep(perItemSleep);
      if (state.done % batchSize === 0) {
        await sleep(dryRun ? Math.min(batchPauseMs, 1000) : batchPauseMs);
      }
    }

    // 并发闸门：在飞集合 + 游标。concurrency === 1 时退化为严格串行（项序与限速时序不变）。
    // queue 是活队列（不是 items 快照）：插队把项插到 cursor 位置，下一轮立即取到。
    const inflight = new Set();
    while (cursor < queue.length || inflight.size) {
      while (inflight.size < concurrency && cursor < queue.length
        && !state.stopRequested && !state.pauseRequested && !fatalStop) {
        const next = queue[cursor++];
        const p = runOne(next).finally(() => inflight.delete(p));
        inflight.add(p);
      }
      if (!inflight.size) {
        if (state.stopRequested || fatalStop) break;   // 不能再启动新项且没有在飞 → 收尾
        if (state.pauseRequested) {
          // 暂停：在飞的那几项跑完后挂在这里，等「继续 / 停止 / 插队」
          state.note = '已暂停：点「继续」恢复';
          state.current = null;
          await waitWhilePaused();
          continue;
        }
        break;
      }
      await Promise.race(inflight);
    }

    state.running = false;
    state.current = null;
    state.pauseRequested = false;
    state.finishedAt = new Date().toISOString();
    state.status = state.error ? 'error' : state.stopRequested ? 'stopped' : 'done';
    updateJob(batchId, { status: state.status });
    const done = Math.round((Date.now() - Date.parse(state.startedAt)) / 1000);
    diag.info(`批次结束 ${def.id} batch=${batchId} status=${state.status} 共${state.total}项 ok=${state.ok} skipped=${state.skipped} failed=${state.failed} 耗时${done}s${state.error ? ` 错误=${state.error}` : ''}`);
  })().finally(clearRuntime);
}

/**
 * 启动任务
 * @param {object} o
 * @param {string} o.taskId
 * @param {() => Promise<any>} o.getClient
 * @param {Array<{key:string|number, label?:string, payload?:any}>} o.items  留空的数组：若任务声明了 autoLoadCandidates，则改由 listCandidates 只读拉取
 * @param {object} [o.options]        任务自定义参数（如 offSaleType / reason）
 * @param {boolean} [o.dryRun=true]
 * @param {string} [o.confirm]
 */
export async function startTask({
  taskId, getClient, items, options = {}, dryRun = true, confirm = '',
  batchSize, delayMs, batchPauseMs,
} = {}) {
  if (state.running || state.starting) {
    diag.warn(`拒绝启动 ${taskId}：${state.running ? '已有任务在跑' : '已有任务正在启动'}（${state.batchId}）`);
    return { started: false, reason: state.running ? '已有任务在跑，请等它结束或先停止' : '正在启动中，请稍候再试' };
  }
  const def = registry.get(taskId);
  if (!def) {
    diag.warn(`拒绝启动：未注册的任务类型 ${taskId}`);
    return { started: false, reason: `未注册的任务类型：${taskId}` };
  }

  // 同步占位（在第一个 await 之前）：下面的 getClient()/listCandidates() 是真实异步窗口，
  // 不占位的话并发双开都通过上面的守卫，最后撞 task_job.batch_id 主键或互相踩状态。
  state.starting = true;
  const bail = (reason) => {
    state.starting = false;
    return { started: false, reason };
  };

  let list = (items ?? []).filter((it) => it && it.key != null);
  // 待办项留空 + 任务声明了 autoLoadCandidates → 先只读拉平台待办，再跑
  // （只读失败不静默：直接不启动，避免“看起来跑了其实什么都没做”）
  if (!list.length && def.autoLoadCandidates && typeof def.listCandidates === 'function') {
    try {
      // 不碰 Temu 的本地任务（如 POD 出图）的候选来自本地目录，取不到客户端也要能列；
      // 其余任务的候选取自平台，取不到客户端就是真失败，照旧中止。
      let client = null;
      try {
        client = await getClient();
      } catch (e) {
        if (def.needsTemu !== false) throw e;
      }
      // 候选通常由配置选项决定（如「POD 出图」的输入目录、「下架商品」的筛选条件），
      // 所以必须把 options 一并传下去，否则自动载入会退回默认值。
      const fetched = await def.listCandidates({ client, limit: def.maxReal ?? 500, options: options ?? {} });
      list = (fetched ?? []).filter((it) => it && it.key != null).slice(0, def.maxReal ?? 500);
    } catch (e) {
      diag.warn(`自动载入待办失败 ${def.id}：${e.message}`);
      return bail(`自动载入待办失败：${String(e.message).slice(0, 200)}`);
    }
    if (!list.length) {
      diag.warn(`未启动 ${def.id}：候选为空`);
      return bail(`${def.label}：没有可处理项（候选为空）`);
    }
  }
  if (!list.length) {
    diag.warn(`未启动 ${def.id}：待处理项为空`);
    return bail('待处理项为空');
  }

  const isDry = dryRun !== false;
  if (!isDry) {
    if (def.confirmToken && String(confirm ?? '') !== def.confirmToken) {
      diag.warn(`拒绝 ${def.id} 真执行：confirm 不符`);
      return bail(`${def.label}的真执行必须带 confirm="${def.confirmToken}"（防误触/被调用）`);
    }
    if (def.maxReal && list.length > def.maxReal) {
      diag.warn(`拒绝 ${def.id} 真执行：${list.length} 项超出上限 ${def.maxReal}`);
      return bail(`${def.label}单次最多 ${def.maxReal} 项，当前 ${list.length} 项，请分批`);
    }
  }

  const batchId = `${taskId}-${Date.now()}`;
  // 只记选项的键名，不记值：选项里可能有密钥类字段，排查时段名就够定位了
  diag.info(`批次开始 ${def.id} batch=${batchId} 共${list.length}项 ${isDry ? '演练' : `真执行(上限${def.maxReal ?? '无'})`} 并发=${def.concurrency ?? 1} 选项键=[${Object.keys(options ?? {}).join(',')}]`);
  const now = new Date().toISOString();
  saveJob({
    batch_id: batchId,
    task_type: def.id,
    dry_run: isDry ? 1 : 0,
    options: JSON.stringify(options ?? {}),
    items: JSON.stringify(list),
    status: 'running',
    total: list.length,
    created_at: now,
    updated_at: now,
  });

  // 交棒给 runQueue：它在本 tick 内同步置 running=true（首个 await 之前），
  // 所以 starting=false 与 running=true 之间没有 await 边界，双开窗口已闭合。
  state.starting = false;
  await runQueue({
    def,
    getClient,
    items: list,
    batchId,
    dryRun: isDry,
    options,
    batchSize: Math.max(1, Number(batchSize) || def.batchSize || 20),
    delayMs: Number(delayMs) || def.delayMs || 1500,
    batchPauseMs: Number(batchPauseMs) || def.batchPauseMs || 15000,
    // 显式传了 delayMs = 调用方明确指定节奏 → 优先级高于 def.sleepMs（见 runQueue 注释）
    explicitDelayMs: Number(delayMs) > 0 ? Number(delayMs) : null,
  });

  return {
    started: true,
    batchId,
    taskType: def.id,
    total: list.length,
    dryRun: isDry,
    note: isDry ? `演练模式：不会真的执行（${def.label}）` : `真执行模式（${def.label}，上限 ${def.maxReal ?? '无'}）`,
  };
}

/**
 * 续跑：mode='failed' 只重试失败项；mode='remaining' 继续未完成项
 */
export async function resumeTask({ batchId, mode = 'failed', confirm = '', getClient } = {}) {
  if (state.running) {
    diag.warn(`拒绝续跑 ${batchId}：已有任务在跑（${state.batchId}）`);
    return { started: false, reason: '已有任务在跑，请等它结束或先停止' };
  }
  const job = db.prepare('SELECT * FROM task_job WHERE batch_id = ?').get(batchId);
  if (!job) {
    diag.warn(`续跑失败：找不到批次 ${batchId}`);
    return { started: false, reason: '找不到该任务' };
  }
  const def = registry.get(job.task_type);
  if (!def) {
    diag.warn(`续跑失败：任务类型未注册 ${job.task_type}`);
    return { started: false, reason: `任务类型未注册：${job.task_type}` };
  }

  const items = parseItems(job.items);
  const { doneOk, failed } = handledItems(batchId);
  const target = mode === 'remaining'
    ? items.filter((it) => !doneOk.has(String(it.key)))
    : items.filter((it) => failed.has(String(it.key)));

  if (!target.length) {
    updateJob(batchId, { status: 'done' });
    diag.info(`续跑无待处理项 ${def.id} batch=${batchId} mode=${mode}`);
    return { started: false, reason: mode === 'remaining' ? '该任务没有待处理项' : '该任务没有失败项' };
  }

  const isDry = job.dry_run === 1;
  if (!isDry) {
    if (def.confirmToken && String(confirm ?? '') !== def.confirmToken) {
      diag.warn(`拒绝续跑真执行 ${def.id} batch=${batchId}：confirm 不符`);
      return { started: false, reason: `${def.label}的真执行必须带 confirm="${def.confirmToken}"` };
    }
    if (def.maxReal && target.length > def.maxReal) {
      diag.warn(`拒绝续跑真执行 ${def.id} batch=${batchId}：${target.length} 项超出上限 ${def.maxReal}`);
      return { started: false, reason: `真执行单次最多 ${def.maxReal} 项，本次待处理 ${target.length} 项，请分批` };
    }
  }

  diag.info(`续跑开始 ${def.id} batch=${batchId} mode=${mode} 共${target.length}项 ${isDry ? '演练' : '真执行'}`);
  updateJob(batchId, { status: 'running' });
  await runQueue({
    def,
    getClient,
    items: target,
    batchId,
    dryRun: isDry,
    options: safeParse(job.options) ?? {},
    batchSize: def.batchSize || 20,
    delayMs: def.delayMs || 1500,
    batchPauseMs: def.batchPauseMs || 15000,
    explicitDelayMs: null,
  });

  return { started: true, batchId, taskType: def.id, total: target.length, dryRun: isDry, mode, note: `续跑 ${target.length} 项` };
}
