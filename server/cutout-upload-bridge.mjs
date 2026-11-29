/**
 * 抠图产物 → 淘金出海「生产图」的回填桥
 *
 * 链路：抠图出的 `data/cutout/out/<SKC>.png`  ← 主干 = 拉取时的 SKC ID（taojin-pull 的命名约定）
 *       → 从拉取快照 orders.json（默认收件目录 `data/cutout/in/`，兼容旧的 `data/taojin/last/`）
 *         找出同一 SKC、仍在「待整理」的订单（内部 orderId + Temu SKU）
 *       → 实时查淘金，只保留「此刻仍在待整理」的单
 *       → 上传图库（taojin-upload.uploadImage，同一张产物只传一次）→ 逐单绑生产图
 *
 * 触发点（都不阻塞抠图队列）：
 *   1. 出图后 scheduleSweep()：几秒后在后台补回填（合并连续出图，一次实时查询）
 *   2. 拉单后 + 自动抠图定时器每分钟：sweepPush()（同 SKC 复用产物的新订单靠这里补）
 *   3. 页面「立即补回填」：先演练给人确认，再只绑确认过的那几单（only）
 *
 * 台账 data/cutout/taojin-push.json：
 *   · bound   已绑定（orderId:productSkuId），同一单绝不绑第二次
 *   · left    实时查询时已离开待整理的单：不再重试；直到有更新的拉单快照又看到它在待整理
 *   · failed  失败退避：10 分钟内不重试，累计 5 次后放弃（页面单独显示「已放弃」）
 *   · uploads 每个 SKC 已上传的图库图片：重试时复用，只有上游明确说图片不可用才重新上传
 *   台账损坏 → 拒绝一切写入（避免重复绑）。写操作在本进程内串行。
 *
 * 重要语义：**一张设计图常被多条订单共用**，一个 SKC 可能对应多条订单，要逐单绑。
 */

import fs from 'node:fs';
import path from 'node:path';
import { LAST_PULL_DIR } from './taojin-pull.mjs';
import { PENDING_STATUS, fetchAllOrders } from './taojin-client.mjs';
import { uploadImage, bindProductionImages } from './taojin-upload.mjs';
import { taojinStatus } from './taojin-web.mjs';
import { DEFAULT_IN_DIR, DEFAULT_OUT_DIR } from './cutout-task.mjs';
import { cutoutDirs } from './cutout-settings.mjs';
import { outputFileFor } from './cutout-output.mjs';

/** 单个 SKC 一次最多回填多少单 —— 防止一次误触把几十单都改了 */
export const MAX_ORDERS_PER_SKC = 20;
/** 一轮补回填最多处理多少个 SKC（剩下的下一轮再补） */
export const SWEEP_MAX_SKC = 30;
/** 失败后多久才允许再试 */
export const RETRY_AFTER_MS = 10 * 60_000;
/** 累计失败多少次后放弃自动重试 */
export const MAX_ATTEMPTS = 5;
/** 出图后延迟多久补回填（合并连续出图） */
export const SWEEP_DEBOUNCE_MS = 5_000;
/** 上游明确表示图库图片不能用了 —— 只有这种错误才丢弃已上传的图、下次重新上传 */
export const GALLERY_GONE_RE = /图库图片已删除或不可用/;
/** 台账里已绑定记录的保留上限（按时间裁最旧的） */
const MAX_BOUND_RECORDS = 5000;

/** 开关 + 台账文件。CUTOUT_TAOJIN_PUSH 可覆盖路径（验证脚本隔离用） */
export const PUSH_FILE = process.env.CUTOUT_TAOJIN_PUSH
  ? path.resolve(process.env.CUTOUT_TAOJIN_PUSH)
  : path.join(process.cwd(), 'data', 'cutout', 'taojin-push.json');

const CORRUPT_MSG = '回填台账 taojin-push.json 损坏：为避免重复绑定已暂停回填（修复或删除该文件后再开）';

/** 错误文案去掉绝对路径（会进台账、上页面；项目口径是不回绝对路径） */
function cleanErr(e) {
  return String(e?.message ?? e ?? '')
    .replace(/[A-Za-z]:[\\/][^\s，。；,;"')）]*/g, (m) => path.basename(m))
    .replace(/(^|[\s（(:：])\/(?:[^\s，。；,;"'/]+\/)+([^\s，。；,;"')）]*)/g, (_m, p1, p2) => `${p1}${p2}`);
}

/* ── 台账 ─────────────────────────────────────────── */

function emptyLedger() {
  return { enabled: false, bound: {}, failed: {}, left: {}, uploads: {}, lastAt: null, lastSummary: null, lastError: null };
}

/** 读台账。文件不存在 = 空台账；存在但解析失败 = corrupt（此时拒绝一切写入） */
function loadLedger() {
  if (!fs.existsSync(PUSH_FILE)) return emptyLedger();
  try {
    const j = JSON.parse(fs.readFileSync(PUSH_FILE, 'utf8'));
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    return {
      enabled: j?.enabled === true,
      bound: obj(j?.bound),
      failed: obj(j?.failed),
      left: obj(j?.left),
      uploads: obj(j?.uploads),
      lastAt: j?.lastAt ?? null,
      lastSummary: j?.lastSummary ?? null,
      lastError: j?.lastError ?? null,
    };
  } catch {
    return { ...emptyLedger(), corrupt: true };
  }
}

/** 读-改-写（同步，期间不会被别的回调插队）。先写临时文件再改名，避免写一半留下坏文件 */
function updateLedger(fn) {
  const l = loadLedger();
  if (l.corrupt) throw new Error(CORRUPT_MSG);
  fn(l);
  const keys = Object.keys(l.bound);
  if (keys.length > MAX_BOUND_RECORDS) {
    keys.sort((a, b) => String(l.bound[a]?.at ?? '').localeCompare(String(l.bound[b]?.at ?? '')));
    for (const k of keys.slice(0, keys.length - MAX_BOUND_RECORDS)) delete l.bound[k];
  }
  fs.mkdirSync(path.dirname(PUSH_FILE), { recursive: true });
  const tmp = `${PUSH_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(l, null, 2)}\n`);
  fs.renameSync(tmp, PUSH_FILE);
  return l;
}

export function isPushEnabled() {
  const l = loadLedger();
  return l.enabled && !l.corrupt;
}

export function savePushConfig({ enabled } = {}) {
  const l = updateLedger((x) => { if (enabled !== undefined) x.enabled = !!enabled; });
  return { enabled: l.enabled };
}

/** 写操作串行 + 进行中计数（页面显示「回填中」用） */
let chain = Promise.resolve();
let active = 0;
let sweeping = false;
function exclusive(fn) {
  active += 1;
  const run = chain.then(fn, fn).finally(() => { active -= 1; });
  chain = run.catch(() => {});
  return run;
}

export function pushState() {
  const l = loadLedger();
  const failed = Object.values(l.failed);
  const gaveUp = failed.filter((f) => (f?.attempts ?? 0) >= MAX_ATTEMPTS).length;
  return {
    enabled: l.enabled,
    corrupt: !!l.corrupt,
    running: active > 0 || sweeping || !!sweepTimer,
    boundCount: Object.keys(l.bound).length,
    failedCount: failed.length - gaveUp,      // 还会自动重试的
    gaveUpCount: gaveUp,                       // 失败满 MAX_ATTEMPTS 次、不再自动重试的
    leftCount: Object.keys(l.left).length,
    lastAt: l.lastAt,
    lastSummary: l.lastSummary,
    lastError: l.corrupt ? CORRUPT_MSG : l.lastError,
  };
}

/* ── 订单查找 ─────────────────────────────────────── */

const orderKey = (t) => `${t.orderId}:${t.productSkuId}`;
const isPending = (o) => o?.orderStatus != null && Number(o.orderStatus) === PENDING_STATUS;
const toSet = (v) => (v instanceof Set ? v : Array.isArray(v) ? new Set(v.map(String)) : null);

/** 从产物文件名取 SKC 主干（`521299768929.png` / `SKC521299768929.png` → `521299768929`） */
export function skcFromOutFile(outFile) {
  return path.basename(String(outFile ?? '')).replace(/\.[^.]+$/, '').replace(/^SKC/i, '').trim();
}

/** 读某个拉取目录的 orders.json；不存在/损坏 → null */
function readOrders(pullDir) {
  const file = path.join(path.resolve(pullDir), 'orders.json');
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(j)) return j;
    if (Array.isArray(j?.orders)) return j.orders;
    return null;
  } catch {
    return null;
  }
}

/** 拉取快照的时间（index.json 的 pulledAt，毫秒）；读不到 → null */
function snapshotPulledAt(pullDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(path.resolve(pullDir), 'index.json'), 'utf8'));
    const ms = Date.parse(j?.pulledAt ?? '');
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

/** 没指定拉取目录时：先**当前配置的**收件目录（cutout-pull 的落点），再兼容旧的 data/taojin/last。
 *  必须读配置而不是常量：否则改了收件目录后，回填会去旧目录找 orders.json，找不到就静默不回填。 */
function resolvePullDir(pullDir) {
  if (pullDir) return pullDir;
  const configured = cutoutDirs().inputDir;
  for (const d of [configured, LAST_PULL_DIR, DEFAULT_IN_DIR]) {
    if (fs.existsSync(path.join(path.resolve(d), 'orders.json'))) return d;
  }
  return configured;
}

/**
 * 找出该 SKC 对应、快照里在「待整理」的订单。
 * @returns {{ orderId: any, productSkuId: any, orderNo: string|null }[]}
 */
export function ordersForSkc(skcId, { pullDir, orders, onlyPending = true } = {}) {
  const want = String(skcId ?? '').trim();
  if (!want) return [];
  const list = orders ?? readOrders(resolvePullDir(pullDir)) ?? [];
  const hit = list.filter((o) => String(o?.skcId ?? '').trim() === want && (!onlyPending || isPending(o)));
  const seen = new Set();
  const out = [];
  for (const o of hit) {
    const key = `${o.id}:${o.skuId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ orderId: o.id, productSkuId: o.skuId, orderNo: o.orderNo ?? null });
  }
  return out;
}

/**
 * 实时查淘金「待整理」订单，回 Set<`orderId:productSkuId`>。
 * orders.json 是拉单那一刻的快照，订单随时会离开待整理；照旧快照去绑会被上游拒（实测已发货单 → code=1）。
 * 查不到直接抛错 —— 宁可不绑，也不拿旧快照硬写。
 */
export async function livePendingKeys() {
  const r = await fetchAllOrders({ orderStatus: PENDING_STATUS, pageSize: 50, maxPages: 20 });
  const arr = Array.isArray(r) ? r : (r?.list ?? r?.records ?? r?.orders ?? null);
  if (!Array.isArray(arr)) throw new Error('实时查询待整理订单失败：返回结构认不出');
  return new Set(arr.map((o) => `${o.id}:${o.productSkuId}`));
}

/** 失败退避中（含已放弃）？ */
function cooling(ledger, t, now = Date.now()) {
  const f = ledger.failed[orderKey(t)];
  if (!f) return false;
  if ((f.attempts ?? 0) >= MAX_ATTEMPTS) return true;
  const last = Date.parse(f.lastTryAt ?? '');
  return Number.isFinite(last) && now - last < RETRY_AFTER_MS;
}

/** 已记为「离开待整理」？—— 有更新的拉单快照（晚于记录时间）又看到它在待整理，就再给一次机会 */
function isLeft(ledger, t, pulledAtMs) {
  const x = ledger.left[orderKey(t)];
  if (!x) return false;
  const at = Date.parse(x.at ?? '');
  if (pulledAtMs != null && Number.isFinite(at) && pulledAtMs > at) return false;
  return true;
}

/* ── 单个产物回填 ─────────────────────────────────── */

/**
 * 把一个抠图产物回填到淘金。
 *
 * @param {object} opts
 * @param {string} opts.outFile   抠图产物路径（如 data/cutout/out/521299768929.png）
 * @param {string} [opts.pullDir] 拉取目录（默认先收件目录 data/cutout/in，再 data/taojin/last）
 * @param {object[]} [opts.orders] 直接给订单快照（sweep 用）
 * @param {Set<string>} [opts.livePending] 实时待整理集合（sweep 已查过就传进来，避免重复查）
 * @param {number|null} [opts.pulledAtMs] 快照时间（判 left 是否过期）
 * @param {Set<string>|string[]} [opts.only] 只处理这些 orderId:productSkuId（页面确认过的清单）
 * @param {boolean} [opts.dryRun] 默认 true —— 只算目标，不上传也不绑定
 * @param {number} [opts.maxOrders]
 */
export async function pushCutoutToTaojin({
  outFile, pullDir, orders, livePending, pulledAtMs, only, dryRun = true, maxOrders = MAX_ORDERS_PER_SKC,
} = {}) {
  const abs = path.resolve(String(outFile ?? ''));
  if (!fs.existsSync(abs)) throw new Error(`抠图产物不存在：${path.basename(abs)}`);
  const skc = skcFromOutFile(abs);
  const ledger = loadLedger();
  const dir = resolvePullDir(pullDir);
  const snapAt = pulledAtMs !== undefined ? pulledAtMs : snapshotPulledAt(dir);
  const onlySet = toSet(only);

  const all = ordersForSkc(skc, { pullDir: dir, orders });
  const valid = all
    .filter((t) => t.orderId != null && t.productSkuId != null)
    .filter((t) => !onlySet || onlySet.has(orderKey(t)));
  const fresh = valid.filter((t) => !ledger.bound[orderKey(t)] && !isLeft(ledger, t, snapAt));
  const alreadyBound = valid.filter((t) => ledger.bound[orderKey(t)]).length;
  const coolingCount = fresh.filter((t) => cooling(ledger, t)).length;
  const targets = fresh.filter((t) => !cooling(ledger, t)).slice(0, maxOrders);

  let skipped = null;
  if (ledger.corrupt) skipped = CORRUPT_MSG;
  else if (!all.length) skipped = `拉取快照里没有 SKC ${skc} 的待整理订单（可能不是从淘金拉的图，或订单已离开待整理）`;
  else if (!valid.length) skipped = onlySet ? '确认清单里没有这个 SKC 的订单' : `SKC ${skc} 的订单缺 orderId／Temu SKU，无法绑定`;
  else if (!targets.length) {
    skipped = coolingCount
      ? `${coolingCount} 单最近回填失败、退避中${alreadyBound ? `（另 ${alreadyBound} 单已回填过）` : ''}`
      : (alreadyBound ? `${alreadyBound} 单都已回填过，无新订单` : '订单已离开待整理，不再回填');
  }

  if (dryRun || skipped) return { skc, targets, skipped, results: [], alreadyBound };

  return exclusive(async () => {
    const cur = loadLedger();
    if (cur.corrupt) return { skc, targets, skipped: CORRUPT_MSG, results: [], alreadyBound };
    // 排队期间别的回填可能已经处理过：进锁后用最新台账再筛一遍
    const queued = targets.filter((t) => !cur.bound[orderKey(t)] && !isLeft(cur, t, snapAt));
    if (!queued.length) return { skc, targets, skipped: '排队期间已被处理', results: [], alreadyBound };

    // 真写之前以淘金实时状态为准
    let live = livePending;
    if (!live) {
      try { live = await livePendingKeys(); } catch (e) {
        return { skc, targets, skipped: `${cleanErr(e)}（未回填，下次再试）`, results: [], alreadyBound };
      }
    }
    const now = () => new Date().toISOString();
    const gone = queued.filter((t) => !live.has(orderKey(t)));
    const todo = queued.filter((t) => live.has(orderKey(t)));
    if (gone.length) {
      // 记下「已离开」：以后不再排进计划、不再为它实时查询（修：旧快照里的单每分钟被重查）
      updateLedger((l) => {
        for (const t of gone) {
          const k = orderKey(t);
          l.left[k] = { skc, orderNo: t.orderNo, at: now() };
          delete l.failed[k];
        }
      });
    }
    if (!todo.length) {
      return { skc, targets, skipped: `${gone.length} 单在淘金已不在待整理（已推送/发货），已记下不再重试`, results: [], alreadyBound, leftPending: gone.length };
    }

    const mtimeMs = fs.statSync(abs).mtimeMs;
    const fail = (t, error) => updateLedger((l) => {
      const k = orderKey(t);
      l.failed[k] = { skc, orderNo: t.orderNo, attempts: (l.failed[k]?.attempts ?? 0) + 1, lastTryAt: now(), error };
    });

    // 同一张产物只上传一次：传过且文件没变（mtime 相同）就复用图库图片
    const prev = cur.uploads[skc];
    let galleryImageId = prev?.outMtimeMs === mtimeMs ? (prev.galleryImageId ?? prev.fileId ?? null) : null;
    if (galleryImageId == null) {
      try {
        const u = await uploadImage(abs);
        galleryImageId = u.galleryImageId ?? u.fileId;
        updateLedger((l) => {
          l.uploads[skc] = {
            galleryImageId, outMtimeMs: mtimeMs, at: now(),
            // 记下实际传了什么，方便核对图库占用（转 JPG 前后体积）
            contentType: u.contentType ?? null, bytes: u.fileSize ?? null, originalBytes: u.originalSize ?? null,
            converted: !!u.converted, note: u.convertNote ?? null,
          };
        });
      } catch (e) {
        const error = `上传图库失败：${cleanErr(e)}`;
        for (const t of todo) fail(t, error);
        const res = { skc, targets: todo, skipped: null, results: todo.map((t) => ({ ...t, ok: false, error })), alreadyBound, leftPending: gone.length };
        updateLedger((l) => { l.lastAt = now(); l.lastSummary = summarize(res); });
        return res;
      }
    }

    const results = [];
    for (const t of todo) {
      try {
        const bind = await bindProductionImages({
          orderId: t.orderId, productSkuId: t.productSkuId, galleryImageIds: [galleryImageId],
        });
        if ((bind?.successCount ?? 0) > 0) {
          updateLedger((l) => {
            const k = orderKey(t);
            l.bound[k] = { skc, orderNo: t.orderNo, galleryImageId, outFile: path.basename(abs), at: now() };
            delete l.failed[k];
          });
          results.push({ ...t, ok: true, galleryImageId });
        } else {
          const error = cleanErr(bind?.items?.find((i) => !i?.success)?.errorMessage ?? '绑定接口未报成功');
          fail(t, error);
          results.push({ ...t, ok: false, error });
        }
      } catch (e) {
        const error = cleanErr(e);
        fail(t, error);
        results.push({ ...t, ok: false, error });
      }
    }
    // 只有上游明确说图库图片不能用了才丢掉、下次重传（修：任何失败都重传 → 图库堆重复图）
    if (results.some((r) => !r.ok && GALLERY_GONE_RE.test(r.error))) {
      updateLedger((l) => { delete l.uploads[skc]; });
    }

    const res = { skc, targets: todo, skipped: null, results, alreadyBound, leftPending: gone.length };
    updateLedger((l) => { l.lastAt = now(); l.lastSummary = summarize(res); });
    return res;
  });
}

/** 给人看的一行摘要 */
export function summarize(result) {
  const { skc, targets, skipped, results, leftPending } = result;
  if (skipped) return `SKC ${skc}：跳过 —— ${skipped}`;
  if (!results.length) return `SKC ${skc}：演练，将回填 ${targets.length} 单（${targets.map((t) => t.orderNo ?? t.orderId).join('、')}）`;
  const ok = results.filter((r) => r.ok).length;
  const fail = results.length - ok;
  return `SKC ${skc}：回填 ${results.length} 单，成功 ${ok}${fail ? `，失败 ${fail}（${results.find((r) => !r.ok)?.error ?? ''}）` : ''}${leftPending ? `；${leftPending} 单已离开待整理` : ''}`;
}

/* ── 补回填 sweep ─────────────────────────────────── */

/** 产物路径：`<skc>.jpg` / `<skc>.png`，兼容 `SKC<skc>.*`（扩展名优先级见 cutout-output.mjs） */
function outFileFor(outAbs, skc) {
  return outputFileFor(outAbs, skc) ?? outputFileFor(outAbs, `SKC${skc}`);
}

/**
 * 只算不写：哪些 SKC 已有产物、且有还没回填的待整理订单。
 * @param {Set<string>|string[]} [opts.only] 只算这些 orderId:productSkuId
 */
export function planSweep({ inputDir = cutoutDirs().inputDir, outDir = cutoutDirs().outDir, maxSkc = SWEEP_MAX_SKC, only, onlySkcs } = {}) {
  const orders = readOrders(inputDir) ?? [];
  const pulledAtMs = snapshotPulledAt(inputDir);
  const ledger = loadLedger();
  const onlySet = toSet(only);
  const skcSet = toSet(onlySkcs);
  const outAbs = path.resolve(outDir);
  const skcs = [...new Set(orders.filter(isPending).map((o) => String(o?.skcId ?? '').trim()).filter(Boolean))];
  const plan = [];
  for (const skc of skcs) {
    // 只回填页面勾选的那几张图（onlySkcs 为空 = 不过滤，维持原行为）
    if (skcSet && !skcSet.has(skc)) continue;
    const outFile = outFileFor(outAbs, skc);
    if (!outFile) continue;
    const targets = ordersForSkc(skc, { orders })
      .filter((t) => t.orderId != null && t.productSkuId != null)
      .filter((t) => !onlySet || onlySet.has(orderKey(t)))
      .filter((t) => !ledger.bound[orderKey(t)] && !isLeft(ledger, t, pulledAtMs) && !cooling(ledger, t));
    if (targets.length) plan.push({ skc, outFile, targets });
    if (plan.length >= maxSkc) break;
  }
  return { orders, plan, pulledAtMs };
}

/**
 * 清理台账里已经无关的失败 / 已离开记录：订单不在当前快照的「待整理」里了，就没必要再挂着。
 * 只动本地台账，不发请求。快照读不到时什么都不删。
 */
export function pruneLedger({ inputDir = cutoutDirs().inputDir } = {}) {
  const orders = readOrders(inputDir);
  if (!orders) return { pruned: 0 };
  const keep = new Set(orders.filter(isPending).map((o) => `${o.id}:${o.skuId}`));
  const l = loadLedger();
  if (l.corrupt) return { pruned: 0 };
  const stale = [
    ...Object.keys(l.failed).filter((k) => !keep.has(k)).map((k) => ['failed', k]),
    ...Object.keys(l.left).filter((k) => !keep.has(k)).map((k) => ['left', k]),
  ];
  if (!stale.length) return { pruned: 0 };
  updateLedger((x) => { for (const [bucket, k] of stale) delete x[bucket][k]; });
  return { pruned: stale.length };
}

/**
 * 补回填：把「产物已有、订单还没绑生产图」的一次性补上。
 * @param {object} opts
 * @param {boolean} [opts.dryRun=true]
 * @param {boolean} [opts.requireEnabled=false] 定时/拉单后触发时为 true：开关关着就不动
 * @param {string[]} [opts.only] 只绑这些 orderId:productSkuId（页面确认过的清单）
 * @param {string[]} [opts.onlySkcs] 只回填这些 SKC（页面勾选的那几张图；不传 = 全部）
 */
export async function sweepPush({
  inputDir = cutoutDirs().inputDir, outDir = cutoutDirs().outDir, dryRun = true, reason = 'manual', requireEnabled = false, only, onlySkcs,
} = {}) {
  if (requireEnabled && !isPushEnabled()) return { ok: false, skipped: true, reason: 'disabled' };
  if (loadLedger().corrupt) return { ok: false, error: CORRUPT_MSG };
  if (!dryRun) { try { pruneLedger({ inputDir }); } catch { /* 清理失败不影响回填 */ } }
  const onlySet = toSet(only);
  const { orders, plan, pulledAtMs } = planSweep({ inputDir, outDir, only: onlySet, onlySkcs });
  const orderCount = plan.reduce((n, p) => n + p.targets.length, 0);
  const brief = plan.map((p) => ({
    skc: p.skc,
    orders: p.targets.map((t) => t.orderNo ?? t.orderId),
    keys: p.targets.map(orderKey),
  }));
  if (dryRun || !plan.length) {
    return { ok: true, dryRun, reason, skcCount: plan.length, orders: orderCount, plan: brief, results: [] };
  }
  if (sweeping) return { ok: false, skipped: true, reason: 'busy', error: '已有回填在进行中' };
  sweeping = true;
  try {
    const st = await taojinStatus().catch(() => null);
    if (!st?.loggedIn) {
      const error = '淘金出海未登录：回填跳过（先在页面点「打开淘金出海窗口登录一次」）';
      updateLedger((l) => { l.lastAt = new Date().toISOString(); l.lastError = error; });
      return { ok: false, reason, error };
    }
    let livePending;
    try { livePending = await livePendingKeys(); } catch (e) {
      const error = cleanErr(e);
      updateLedger((l) => { l.lastAt = new Date().toISOString(); l.lastError = error; });
      return { ok: false, reason, error };
    }
    const results = [];
    for (const p of plan) {
      try {
        results.push(await pushCutoutToTaojin({
          outFile: p.outFile, orders, livePending, pulledAtMs, only: onlySet, dryRun: false,
        }));
      } catch (e) {
        const error = cleanErr(e);
        results.push({ skc: p.skc, targets: p.targets, skipped: null, results: p.targets.map((t) => ({ ...t, ok: false, error })) });
      }
    }
    const flat = results.flatMap((r) => r.results ?? []);
    const okCount = flat.filter((r) => r.ok).length;
    const failCount = flat.length - okCount;
    const firstError = flat.find((r) => !r.ok)?.error ?? null;
    const leftCount = results.reduce((n, r) => n + (r.leftPending ?? 0), 0);
    const summary = `补回填 ${plan.length} 个 SKC / ${flat.length} 单：成功 ${okCount}${failCount ? `，失败 ${failCount}（${firstError}）` : ''}${leftCount ? `；${leftCount} 单已离开待整理，已记下不再重试` : ''}`;
    if (flat.length || leftCount) {
      updateLedger((l) => {
        l.lastAt = new Date().toISOString();
        l.lastSummary = summary;
        l.lastError = failCount && !okCount ? firstError : null;
      });
    }
    return {
      ok: failCount === 0, reason, skcCount: plan.length, orders: flat.length, okCount, failCount, leftCount,
      error: failCount ? firstError : undefined, summary, plan: brief,
      results: results.map((r) => ({ skc: r.skc, summary: summarize(r) })),
    };
  } finally {
    sweeping = false;
  }
}

/* ── 出图后排队补回填（不阻塞抠图队列）───────────────── */

let sweepTimer = null;
let pendingForce = false;
let pendingDirs = null;

/**
 * 出图后调用：几秒后在后台跑一次 sweepPush。连续出图会合并成一次（一次实时查询）。
 * @param {boolean} [opts.force] 任务选项 pushToTaojin=on 时为 true：不看总开关
 */
export function scheduleSweep({ force = false, inputDir = cutoutDirs().inputDir, outDir = cutoutDirs().outDir, delayMs = SWEEP_DEBOUNCE_MS } = {}) {
  pendingForce = pendingForce || !!force;
  pendingDirs = { inputDir, outDir };
  if (sweepTimer) return;
  sweepTimer = setTimeout(async () => {
    sweepTimer = null;
    if (sweeping) { scheduleSweep({ ...pendingDirs, delayMs: 10_000 }); return; }   // 正在跑：稍后再来（force 保留）
    const force2 = pendingForce;
    const dirs = pendingDirs;
    pendingForce = false;
    try {
      await sweepPush({ ...dirs, dryRun: false, requireEnabled: !force2, reason: 'cutout' });
    } catch { /* 台账里已记录 */ }
  }, delayMs);
  sweepTimer.unref?.();
}
