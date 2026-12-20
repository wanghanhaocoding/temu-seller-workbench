/**
 * 本地后端服务
 *
 * 把 server/cli.mjs 里已验证的能力暴露成 HTTP，供前端调用。
 *
 * 启动：node server/api-server.mjs
 * 端口：8787
 */

// ⚠ 必须排第一个：本模块的 import 副作用会接管 console，排在业务模块之前
// 才能把它们的 import 期输出（建表/迁移提示）也一并落盘。
import { installLogger, createLogger, logConfig } from './logger.mjs';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { readProfileCookies, cookiesForHost } from './cookie-reader.mjs';
import { queryGoods, stats as goodsStats, keywords as goodsKeywords, upsertGoods, deleteGoods, getGoodsDetail, updateGoodsDetail, findGoodsUrlsByIds, findCollectedBaseByIds, goodsExists, listCollectGroups, createCollectGroup, renameCollectGroup, deleteCollectGroup, assignGoodsGroup, listCollectTemplates, createCollectTemplate, updateCollectTemplate, deleteCollectTemplates, collectTemplateNameMap, listCollectShops, listCollectProducts, bindGoodsMall, bindGoodsRefTemplate, setGoodsInfringementStatus, updateGoodsFields, getGoodsRowById, EDITABLE_GOODS_FIELDS, listCollectPublishStates, upsertCollectPublishState, deleteCollectPublishState, PUBLISH_RECORD_STATES, PUBLISH_RECORD_SOURCES } from './db.mjs';
import { readCarousel, writeCarousel, saveCarouselImage, readCarouselImage, carouselImageUrl, CAROUSEL_MAX, MAX_IMAGE_BYTES } from './collect-carousel.mjs';
import { EXTRACT_DETAIL, DETAIL_SCHEMA } from './detail-extract.mjs';
// 写库门禁按命名空间引用：detail-extract.mjs 的写库前自检是 detail_json 的唯一准入点
import * as detailExtract from './detail-extract.mjs';
import { checkThrottle, recordCollect, markBanned, throttleStatus, clearBan } from './throttle.mjs';
import { SOURCES, getSource, buildUrl, EXTRACT_ITEMS, isThrottled } from './sources.mjs';
import { parseSales, parsePrice } from './num.mjs';
import { fullAnalytics } from './analytics-api.mjs';
import { createSessionClient, readSession } from './session-manager.mjs';
import { startLogin, loginStatus, openShop, profileDirFor, verifyProxyExit } from './temu-browser.mjs';
import { queryProducts, categoryStats, productStats, exportProducts, setRemoveStatus, lookupProduct, mapLiveRow, distribution, SALE_STATUS_VALUES, queryViolations, violationStats, getSkuReviewMap, SKU_REVIEW_LABEL } from './product-db.mjs';
import { runSync } from './product-sync-core.mjs';
import { runViolationSync } from './violation-sync-core.mjs';
import {
  startOfflineTask, resumeOfflineTask, getOfflineStatus, stopOfflineTask,
  listOfflineLog, listOfflineJobs, OFFLINE_REASONS, REAL_DELIST_MAX, CONFIRM_TOKEN,
} from './offline-task.mjs';
import {
  listTaskTypes, startTask, resumeTask, getTaskStatus, stopTask, pauseTask, continueTask, requeueTask,
  listTaskJobs, listTaskLog, getTaskDef,
  saveTaskConfig, getTaskConfig, listTaskConfigs,
} from './task-runner.mjs';
import { publishStatesFromLog, PUBLISH_TASK_TYPE } from './publish-status.mjs';
import './tasks-all.mjs'; // 任务注册总入口（所有任务定义的唯一注册点）
import { IMAGE_EXTS as CUTOUT_IMAGE_EXTS } from './cutout-task.mjs';
import { cutoutDirs, loadCutoutSettings, saveCutoutSettings, SETTINGS_DEFAULTS, ASK_CONCURRENCY_MIN, ASK_CONCURRENCY_MAX } from './cutout-settings.mjs';
import { outputNameIn as cutoutOutputNameIn, outputCandidates as cutoutOutputCandidates, contentTypeOf as cutoutContentTypeOf } from './cutout-output.mjs';
import { DEFAULT_IN_DIR as SUIT_IN_DIR, DEFAULT_OUT_DIR as SUIT_OUT_DIR, DEFAULT_PROMPT_DIR as SUIT_PROMPT_DIR, DEFAULT_SCENE_TEMPLATE_DIR as SUIT_TEMPLATE_DIR, IMAGE_EXTS as SUIT_IMAGE_EXTS } from './suit-image-task.mjs';
import { sceneTemplateState } from './suit-image/scene-templates.mjs';
import { runCutoutProbe } from './cutout-probe.mjs';
import { pullState, runPull, savePullConfig, openTaojinOrders, startPullScheduler } from './cutout-pull.mjs';
import { cutoutAskConfigStatus, saveCutoutAskConfig, CUTOUT_ASK_CHANNELS, REASONING_EFFORTS } from './cutout-ask-vlm.mjs';
import { skcRegistrySummary } from './cutout-skc.mjs';
import { loadRatios, saveRatio, ratioFor } from './cutout-ratio.mjs';
import { loadBleed, setBleedFlag, setBleedMode, bleedModeOf, BLEED_MODES, DEFAULT_BLEED_MODE, applyBleed, removeBleed, orderDimsMap, nobleedFileFor, nobleedCandidates, BLEED_CM } from './cutout-bleed.mjs';
import { listRefs, saveRef, removeRef, clearRefs, MAX_REF_PER_IMAGE, MAX_REF_BYTES as MAX_CUTOUT_REF_BYTES } from './cutout-refs.mjs';
import { loadTimings as loadCutoutTimings } from './cutout-timing.mjs';
import {
  saveSwapInput, generateSwap, swapOutputPath, sendOutputsToCutout,
  listBasePresets, saveBasePresetFromInput, deleteBasePreset, presetImagePath, updatePresetMeta,
  renameBasePreset, moveBasePreset, SWAP_IN_DIR, exportToDesktop,
} from './pattern-swap.mjs';
import {
  listLedger as listSkcLedger, listSkus, ledgerStats, syncMissingAssets, setReplacedStatus, addSkcs, normalizeSkc,
} from './skc-ledger.mjs';
import { planBatch as planSkcBatch, runBatch as runSkcBatch } from './skc-batch.mjs';
import { loadAudit, auditDir } from './cutout-audit.mjs';
import { loadCategoryOverrides, saveCategory } from './cutout-category-override.mjs';
import { getManualPrompt, saveManualPrompt } from './cutout-manual-prompt.mjs';
import { DOUBAO_RATIOS, DEFAULT_DOUBAO_RATIO as CUTOUT_DEFAULT_RATIO } from './doubao-web.mjs';
import { ratioOf, readImageInfo as readCutoutImageInfo } from './pod-image/imageinfo.mjs';
import { pushState, savePushConfig, sweepPush, skcFromOutFile } from './cutout-upload-bridge.mjs';
import { startCompareInjector } from './taojin-compare.mjs';
import { loadCategories, saveCategories, categoryMapFor } from './cutout-categories.mjs';
import { taojinStatus, importAuth } from './taojin-web.mjs';
import { arkKeyStatus, saveArkKey, resolveOptions, DEFAULT_MODEL, SIZES } from './pod-image/config.mjs';
import { askCodex, buildPrompt } from './pod-image/prompt.mjs';
import { listItems as listWorkbenchItems, genPrompt as genWorkbenchPrompt, savePrompt as saveWorkbenchPrompt, attach as attachWorkbenchFile, unarchive as unarchiveWorkbenchFile, revealDir as revealWorkbenchDir, readWorkbenchImage, safeName, WorkbenchError } from './pod-workbench.mjs';
import { doubaoStatus, openChat as openDoubaoChat, listDoubaoAccounts } from './doubao-web.mjs';
import {
  MAX_N as SN_MAX_N, MAX_REFS as SN_MAX_REFS, MAX_REF_BYTES, SENSENOVA_MODEL, SIZE_PRESETS as SN_SIZE_PRESETS,
  SensenovaError,
  generateImages as snGenerate, listGallery as snGallery, listRefs as snListRefs,
  readGalleryImage as snReadGalleryImage, readRef as snReadRef, refsDir as snRefsDir,
  removeRef as snRemoveRef, safeName as snSafeName, saveRef as snSaveRef,
  saveSensenovaKey, sensenovaKeyStatus,
} from './sensenova-image.mjs';
import { listPriceComparing, tabCounts, orderDetail, appealReasons } from './price-compare.mjs';
import { TemuClient } from './temu-client.mjs';
import { GEO_PROFILES } from './fingerprint.mjs';
import {
  PROXY_SOURCES, PROXY_PROTOCOLS, MAX_PER_SUBNET, PENDING_HOST,
  listProxies, getProxy, createProxy, updateProxy, renewProxies,
  assignProxies, unassignProxies, deleteProxies, subnetUsage, proxyStats,
  proxyForMall, proxyAssignment, proxyUrlOf, createPendingProxies, fulfillProxy, isPending,
  getProxyRow, recordProxyHealth, listCheckableProxies, groupUsage, autoAssignProxies,
} from './proxy-db.mjs';
import { probeProxyQuality } from './proxy-quality.mjs';
import {
  ACCOUNT_ONLINE_STATES,
  listAccounts, getAccount, createAccount, updateAccount, deleteAccounts,
  bindMall, unbindMall, recordAccountCheck, getAccountCredential, accountIdForMall,
} from './account-db.mjs';
import {
  POINTS_PER_YUAN, POINTS_PER_IP_MONTH, PLAN_CYCLES, MAX_PURCHASE_QTY,
  getBalance, topUp, listLedger, quotePurchase, chargePurchase,
} from './wallet.mjs';

const log = installLogger({ name: 'app' });
/** HTTP 访问日志（TEMU_LOG_HTTP=0 可关） */
const httpLog = createLogger('http');
const LOG = logConfig();

const PORT = Number(process.env.PORT ?? 8787);
const MALL_ID = process.env.TEMU_MALL_ID ?? '634418231468795';
// profile 目录不再硬编码：与浏览器层共用同一个 profileDirFor(MALL_ID)，
// 否则「浏览器把 cookie 写进 userData/<mallId>、后端却去 userData/7009 读」——
// 三级回退的第 3 级（读 profile cookie）会永远读不到，且多店铺会互相串。
const PROFILE = profileDirFor(MALL_ID);

// ── 客户端池（复用登录态，避免频繁换票）──────────────
let clientPromise = null;
let clientExpiry = 0;
const CLIENT_TTL = 15 * 60 * 1000; // 15 分钟（短于 seller_temp 的 24h，留出安全边界）

/** 手动同步状态（同一时间只允许一个；并发拉取：在售档约 1 分钟、四档约 3 分钟，必须异步 + 轮询进度） */
const syncState = {
  running: false,
  startedAt: null,
  progress: null,
  lastResult: null,
  error: null,
};

const SESSION_FILE = path.join(process.cwd(), 'data', 'session.json');

/** 「违规待整改」同步状态（与商品同步互斥，两者都打 Temu 接口） */
const violationState = {
  running: false,
  startedAt: null,
  progress: null,
  lastResult: null,
  error: null,
};

/** 三级回退：保存的会话 → 续期 → profile cookie */
async function buildClient() {
  // 把「该店铺当前生效的代理」真正交给 TemuClient —— 此前 proxy 恒为 null，
  // 导致配了代理也不生效（出站请求全走本机直连，多店铺同 IP）。
  // 三态：未分配 = 直连是预期；分配过但失效（过期/停用/占位）= 必须报错，
  // 不得静默直连 —— 那会让界面显示「已配置代理」而请求从本机 IP 出去。
  const a = proxyAssignment(MALL_ID);
  if (a.state === 'unavailable') throw new Error('[proxy] ' + a.reason);
  const row = a.row;
  return createSessionClient({
    profileDir: PROFILE,
    mallId: MALL_ID,
    ...(row ? { proxy: proxyUrlOf(row) } : {}),
  });
}

async function getClient({ force = false } = {}) {
  if (!force && clientPromise && Date.now() < clientExpiry) {
    try {
      return await clientPromise;
    } catch {
      // 缓存里是 rejected promise，重建
      clientPromise = null;
    }
  }
  if (!clientPromise || force) {
    // 登录态问题是本工具最高频的故障源，重建时机必须留痕
    log.info(`重建 Temu 客户端${force ? '（force：会话失效换票 / 显式要求）' : '（缓存为空或已过期）'} · mallId=${MALL_ID}`);
    clientPromise = buildClient().catch((e) => {
      clientPromise = null;
      clientExpiry = 0;
      throw e;
    });
    clientExpiry = Date.now() + CLIENT_TTL;
  }
  return clientPromise;
}

/**
 * 带自动重登的调用。
 * 遇到 Invalid Login State 时强制重建客户端并重试一次。
 */
async function withAuth(fn) {
  try {
    return await fn(await getClient());
  } catch (e) {
    const expired = /Invalid Login State|40001|登录已失效/i.test(e.message ?? '');
    if (!expired) throw e;
    console.log('[auth] 会话失效，重新换票…');
    const client = await getClient({ force: true });
    return fn(client);
  }
}

// ── 访问控制（本机自用工具的加固）──────────────────────
// 该服务能触发对真实商品的不可逆下架，所以：
//   1. 只绑本机（listen host 见文件末尾）
//   2. CORS 只放行本机前端，绝不用 *
//   3. 除 /api/handshake 外都要求 X-API-Token（令牌存 data/api-token.txt，0o600）
const HOST = process.env.HOST ?? '127.0.0.1';
/**
 * 本进程的启动时刻（模块求值期定格，之后不变）。
 *
 * 为什么需要它：改完 `server/` 下的代码必须重启后端才生效，而自检脚本是**自起子进程**跑新代码的 ——
 * 所以「自检全绿」和「你在跑的服务是旧代码」可以同时成立。本次开发里这个坑咬了两次
 * （改完 panel 口径去实测，跑出来的还是旧口径）。
 * `scripts/check-server-fresh.mjs` 拿它和 server/ 下最新文件 mtime 比对，mtime 更新就报警。
 */
const SERVER_STARTED_AT = new Date().toISOString();
// 自有采集扩展（FEAT-direct-connect）的固定来源。扩展 ID 由 manifest.json 的 `key`
// （RSA2048 公钥 SPKI DER 的 base64）按 Chrome 规则算出：ID = sha256(DER) 前 16 字节，
// 每个 nibble(0-15) 映射 'a'+n（0→a … 15→p）。本仓库实测：
//   sha256(base64decode(key)) = 781dbaa51d5cf5d3e6a76b2101c487d9823a6213eb7fa278054c9ca02310635d
//   → 'chrome-extension://hibnlkkfbnfmpfndogkhglcbabmeihnj'
// 复现命令见 extension/collect-assistant/README.md「固定扩展 ID（可复现）」。
// 只精确放行这一个来源：不用通配、不删原 4 个 localhost origin、不给任何路由加免鉴权旁路。
const EXTENSION_ORIGIN = 'chrome-extension://hibnlkkfbnfmpfndogkhglcbabmeihnj';
const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173', 'http://127.0.0.1:5173',
  'http://localhost:4173', 'http://127.0.0.1:4173',
  EXTENSION_ORIGIN,
]);

const TOKEN_FILE = path.join(process.cwd(), 'data', 'api-token.txt');
function loadApiToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t.length >= 16) return t;
  } catch { /* 首次运行，下面生成 */ }
  const t = crypto.randomBytes(24).toString('hex');
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  } catch (e) {
    console.error('[auth] 令牌写入失败:', e.message);
  }
  return t;
}
/** 批量套图的进程内状态（单任务；服务重启即清空，不做断点续跑） */
let skcBatchJob = {
  running: false, skcId: null, total: 0, done: 0, failed: 0, skipped: 0,
  current: null, lastError: null, errors: [], startedAt: null, finishedAt: null,
};

const API_TOKEN = loadApiToken();

/** 只给白名单来源发 CORS 头；其他来源一个都不发（浏览器会拦下读取与预检） */
function corsHeaders(origin) {
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type, X-API-Token',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  };
}

// ── 工具 ──────────────────────────────────────────────
function json(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

/** /api/session 与 /api/session/refresh 共用的返回结构 */
function sessionPayload(info) {
  return {
    accountId: info.accountId,
    malls: (info.mallList ?? []).map((m) => ({
      mallId: m.mallId,
      mallName: m.mallName,
      mallStatus: m.mallStatus,
      // 托管类型：0=全托管 / 1=半托管（用实测字段名 managedType；契约里叫 mallType）——
      // 「绑定店铺」弹窗那个绿标签靠它。拿不到就 null，不猜。
      managedType: m.managedType ?? null,
    })),
  };
}

const MAX_BODY_BYTES = 1024 * 1024; // 1MB，够用且不会有内存耗尽风险

/**
 * 图片扩展名白名单。与 server/infringement-detect-task.mjs 的 `IMAGE_EXTS` 同口径
 * （两处都写死同一集合：一处是「载入待办」枚举，一处是目录校验计数，口径必须一致）。
 */
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
/** 目录校验单目录最多统计的条数：超大目录也不会把只读诊断拖垮 */
const SCAN_MAX = 5000;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, `请求体过大（上限 ${MAX_BODY_BYTES} 字节）`);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {}; // 无 body 与空 body 同义（保持既有语义）
  try {
    return JSON.parse(text);
  } catch (e) {
    // 不许静默降级成 {}：本仓有多条路由把「字段缺省/null」当**解绑/清空**
    // （mall / ref-template / group / infringement），把畸形 body 当空对象等于
    // **静默破坏性写入并回 ok:true** —— 与本文件自述的「非法入参一律显式 throw」相反。
    throw new ApiError(400, `请求体不是合法 JSON（${e.message}）；原文前 120 字符：${text.slice(0, 120)}`);
  }
}

/**
 * 采集写入共用内部分函数（POST /api/collect/import 与 POST /api/collect/import-raw 两条路由共用）。
 *
 * 为什么抽出来：详情门禁（只放行 fetchStatus==='ok'）+ 写入清单打印 + 写库这三步
 *   必须**只有一份**——复制两份门禁会出现「一条路由收紧了、另一条忘了」的静默风险。
 * 顺序固定：门禁 → 写入清单打印 → upsert → detail 写；不合格即整批 throw（throw 在 upsertGoods
 *   之前 ⇒ 零行级副作用、无部分写）。
 * @param {object[]} items 每项 {goodsId, detail?, ...12 列字段}
 */
function commitCollectItems(items) {
  // ── 详情完备性门禁（在任何写之前，整批 fail-closed）──────────────
  // 只放行 fetchStatus==='ok'（partial/parse_error/rate_limited 一律不落库）；
  // 不合格即整批 throw ⇒ 不写 detail_json、也不写 items（无部分写、不污染下游 draft）。
  const detailItems = items.filter((it) => it && it.detail != null);
  const rejects = [];
  for (const it of detailItems) {
    const v = detailExtract.validateDetailForWrite(it.detail, it.goodsId);
    if (!v.ok) {
      const fs = (it.detail && typeof it.detail === 'object' && it.detail.fetchStatus != null) ? it.detail.fetchStatus : 'undefined';
      rejects.push({ goodsId: String(it.goodsId), code: v.code, fetchStatus: fs, message: v.message });
    }
  }
  if (rejects.length) {
    const r0 = rejects[0];
    throw new ApiError(400, '拒绝写入 detail_json（仅 fetchStatus===\'ok\' 才允许）：' + rejects.length + ' 条不合格，整批不写；'
      + '首条 goodsId=' + r0.goodsId + ' code=' + r0.code + ' fetchStatus=' + r0.fetchStatus + '：' + r0.message);
  }

  // ── 写入清单（每次真写前逐条打印 + 原样进返回体）────────────────
  const detailManifest = detailItems.map((it) => {
    const na = (it.detail.provenance && Array.isArray(it.detail.provenance.notAvailable)) ? it.detail.provenance.notAvailable : [];
    return {
      table: 'collected_goods',
      column: 'detail_json',
      goodsId: String(it.goodsId),
      fetchStatus: it.detail.fetchStatus,
      schema: (it.detail._meta && it.detail._meta.schema) || null,
      bytes: JSON.stringify(it.detail).length,
      notAvailable: na,
    };
  });
  for (const m of detailManifest) {
    console.log('[write-manifest] UPDATE ' + m.table + '.' + m.column
      + ' WHERE goods_id=' + m.goodsId
      + ' (fetchStatus=' + m.fetchStatus + ', schema=' + m.schema
      + ', bytes=' + m.bytes + ', notAvailable=' + m.notAvailable.length + ')');
  }

  const r = upsertGoods(items);
  let detailWritten = 0;
  for (const it of detailItems) {
    const w = updateGoodsDetail(it.goodsId, it.detail);
    if (w.updated === 1) detailWritten++;
    else console.error('[detail-write] 警告：detail_json 未按预期更新 goods_id=' + it.goodsId + ' updated=' + w.updated);
  }
  recordCollect();
  return { ...r, received: items.length, detailWritten, detailManifest, total: goodsStats().total };
}

/**
 * 把库内 tags（TEXT / JSON 字符串）解析成数组再交给 upsertGoods（它会重新 stringify）。
 * NULL -> []（空语义）；解析失败或结果非数组 -> console.warn 后安全退回 []，**绝不静默吞掉**。
 * @param {string|null} raw 库内原始 tags 列值
 * @param {string} goodsId
 * @returns {Array}
 */
function parseExistingTags(raw, goodsId) {
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw;
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (e) {
    console.warn('[import-raw] tags 解析失败，安全退回 [] goodsId=' + goodsId + ' raw=' + JSON.stringify(String(raw).slice(0, 200)) + ' err=' + e.message);
    return [];
  }
  if (!Array.isArray(parsed)) {
    console.warn('[import-raw] tags 非数组，安全退回 [] goodsId=' + goodsId + ' type=' + (parsed === null ? 'null' : typeof parsed));
    return [];
  }
  return parsed;
}

/**
 * import-raw 的既有行逐字段合并（数据丢失修复）。
 *
 * 规则（本路由**只供详情回传**，不产出 price/sales/tags/keyword）：
 *   · title/en_title/image/mall_id/url：新值非空 -> 新值；空/undefined -> 保留既有旧值
 *   · price/sales/tags/keyword：既有行一律保留旧值；新行落 null/0/[]/''（与 upsertGoods 默认口径一致）
 *   · detail：原样透传，由 commitCollectItems 写 detail_json
 * 可观测性：对「保留了旧值」的字段逐行打印 [import-raw] 保留既有字段，不得静默。
 * 为什么放在路由层而不是改 upsertGoods：upsertGoods 是两条采集路由（频道采集 import + 详情回传
 *   import-raw）共用的无条件覆盖写入，改它会波及频道采集；本次修复只收敛在 import-raw。
 * @param {{goodsId:string,url:?string,newTitle:string,newEnTitle:string,newImage:string,newMallId:string,detail:object}} p import-raw 从 envelope 派生的新值
 * @param {object|undefined} existing findCollectedBaseByIds 的条目（snake_case 原始列）；undefined=新行
 * @returns {object} 供 upsertGoods 消费的 item
 */
function mergeImportRawItem(p, existing) {
  if (!existing) {
    // 新行：price/sales/tags/keyword 落 upsertGoods 的默认空值口径
    return {
      goodsId: p.goodsId,
      url: p.url ?? '',
      title: p.newTitle || '',
      enTitle: p.newEnTitle || '',
      image: p.newImage || '',
      mallId: p.newMallId || '',
      price: null,
      sales: 0,
      tags: [],
      keyword: '',
      detail: p.detail,
    };
  }
  const hasNew = (v) => v != null && v !== '';
  const preserved = [];
  // price/sales/tags/keyword 本路由不产出，既有行恒定保留（先列出，保证日志含固定子串 fields=price,sales,tags,keyword）
  preserved.push('price', 'sales', 'tags', 'keyword');
  const title = hasNew(p.newTitle) ? p.newTitle : (existing.title ?? '');
  if (!hasNew(p.newTitle)) preserved.push('title');
  const enTitle = hasNew(p.newEnTitle) ? p.newEnTitle : (existing.en_title ?? '');
  if (!hasNew(p.newEnTitle)) preserved.push('en_title');
  const image = hasNew(p.newImage) ? p.newImage : (existing.image ?? '');
  if (!hasNew(p.newImage)) preserved.push('image');
  const mallId = hasNew(p.newMallId) ? p.newMallId : (existing.mall_id ?? '');
  if (!hasNew(p.newMallId)) preserved.push('mall_id');
  const targetUrl = hasNew(p.url) ? p.url : (existing.url ?? '');
  if (!hasNew(p.url)) preserved.push('url');
  console.log('[import-raw] 保留既有字段 goodsId=' + p.goodsId + ' fields=' + preserved.join(','));
  return {
    goodsId: p.goodsId,
    url: targetUrl,
    title,
    enTitle,
    image,
    mallId,
    // price 直接透传旧值：upsertGoods 对非 number 落 null（旧值本就是 number|null，语义保持）
    price: existing.price,
    sales: existing.sales,
    tags: parseExistingTags(existing.tags, p.goodsId),
    keyword: existing.keyword ?? '',
    detail: p.detail,
  };
}

// ── 路由 ──────────────────────────────────────────────

/* ── 采集箱（T2）：db 错误分型 / 筛选参数解析 / 调用包装 ───────────────── */

/**
 * db.mjs 抛出的**可预期错误** → HTTP 状态；这是唯一的错误分型点。
 *
 * 为什么必须分型：`server/db.mjs` 的校验错误带 `code`（INVALID_INPUT / INVALID_FILTER /
 *   GROUP_NAME_TAKEN / GROUP_NOT_FOUND），路由据此回 400 / 409 / 404 并**原样带上 message**（
 *   用户能看到到底哪个值不合法）；其余异常一律原样上抛，走 createServer 末端的 500 分支 ——
 *   绝不把数据库故障伪装成 400，也绝不静默吞掉。
 */
function mapDbError(e) {
  if (!e) return e;
  if (e.code === 'GROUP_NAME_TAKEN') return new ApiError(409, e.message);
  if (e.code === 'TEMPLATE_ID_TAKEN') return new ApiError(409, e.message);
  if (e.code === 'INVALID_INPUT' || e.code === 'INVALID_FILTER') return new ApiError(400, e.message);
  if (e.code === 'GROUP_NOT_FOUND') return new ApiError(404, e.message);
  // 采集库里没有该 goodsId（写发布状态时拒绝悬空记录）→ 404
  if (e.code === 'GOODS_NOT_FOUND') return new ApiError(404, e.message);
  return e;
}

/** 同步 db 调用包装：只做错误分型，不吞异常、不改返回值 */
function withDbErrors(fn) {
  try {
    return fn();
  } catch (e) {
    throw mapDbError(e);
  }
}

/**
 * 当前会话属于哪个账号（手机号）。
 *
 * 来源优先级：登录时写进 `session.profile.loginName` 的实测值 → 旧会话回退读全局凭据文件的 loginName。
 * 两者都没有 = **未知**（此时不能断言会话属于谁）。
 */
function currentSessionLoginName() {
  try {
    const s = readSession();
    if (s?.profile?.loginName) return String(s.profile.loginName);
  } catch { /* 会话读不到就当未知 */ }
  try {
    const cred = JSON.parse(fs.readFileSync(path.join('data', 'credentials.json'), 'utf8'));
    return cred?.loginName ? String(cred.loginName) : null;
  } catch {
    return null;
  }
}

/** `GET /api/accounts` 的筛选解析（列表一份口径；缺省一律 undefined，交给库层的默认值） */
function accountsFilterFromQuery(sp) {
  return {
    id: sp.get('id') || undefined,
    account: sp.get('account') || undefined,
    note: sp.get('note') || undefined,
    online: sp.get('online') || undefined,
    enabled: sp.get('enabled') || undefined,
    createdBy: sp.get('createdBy') || undefined,
    createdFrom: sp.get('createdFrom') || undefined,
    createdTo: sp.get('createdTo') || undefined,
    page: sp.get('page') || undefined,
    size: sp.get('size') || undefined,
  };
}

/**
 * `GET /api/collect`（列表）与 `GET /api/collect/export`（导出）**共用**的筛选解析。
 *
 * 为什么必须共用一份：两条路由的筛选项曾漂移过（导出只转发其中几个 → 导出的行与页面看到的不一致）。
 * 参数口径：
 *   · 既有：page / size / q / keyword / minPrice / maxPrice / minSales / sort
 *   · `goodsId` + `goodsIdMode`：ID 与「来源ID」两格**共用**（用户裁定：ID 直接用 goods_id），
 *     mode=both(默认，精确或子串) / exact（走主键索引）/ fuzzy（子串，全表扫）
 *   · `goodsIds`（逗号分隔，W2 新增）：goods_id 白名单（≤500）——「已发布 / 发布失败」页签
 *     先由 `GET /api/collect/publish-states` 取 id 集，再用本筛选取这些行的完整数据
 *   · `extcode` + `extcodeMode`：货号（不在任何列里，从 detail_json JSON 提取；代价见 db.mjs）
 *   · `groupId`：本地分组；`infringementStatus`：整数或字符串 `unset`（未检测）
 *   · `firstSeenStart` / `firstSeenEnd`（别名 `start` / `end`）：采集时间范围
 */
/**
 * 解析整数查询参数。
 *
 * 为什么必须有：`Number('abc')` = NaN，NaN 飘到 better-sqlite3 的 `LIMIT @limit` 会抛
 * `datatype mismatch`，而那个错误不含可操作提示 → 被末端 catch 掩成 500「内部错误」。
 * 非法入参应当 400 并说清哪个参数，而不是给用户一个定位不了的 500。
 * 越界仍按既有语义**钳制**（不引入新的 400 面，避免改坏现有调用方）。
 */
function intParam(p, name, { def, min = 1, max } = {}) {
  const raw = p.get(name);
  if (raw == null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new ApiError(400, `${name} 必须是整数，收到：${JSON.stringify(raw)}`);
  }
  return Math.max(min, max != null ? Math.min(max, n) : n);
}

function collectFiltersFromQuery(p) {
  const str = (k) => { const v = p.get(k); return v == null || v === '' ? undefined : v; };
  const num = (k) => (p.has(k) ? Number(p.get(k)) : undefined);
  const groupRaw = p.get('groupId');
  return {
    page: intParam(p, 'page', { def: 1 }),
    size: intParam(p, 'size', { def: 20, max: 100 }),
    q: str('q'),
    keyword: str('keyword'),
    minPrice: num('minPrice'),
    maxPrice: num('maxPrice'),
    minSales: num('minSales'),
    sort: p.get('sort') || 'newest',
    goodsId: str('goodsId'),
    goodsIdMode: str('goodsIdMode') ?? 'both',
    goodsIds: (() => {
      const raw = str('goodsIds');
      return raw == null ? undefined : raw.split(',').map((s) => s.trim()).filter(Boolean);
    })(),
    extcode: str('extcode'),
    extcodeMode: str('extcodeMode') ?? 'both',
    groupId: groupRaw == null || groupRaw === '' ? undefined : groupRaw,
    infringementStatus: str('infringementStatus'),
    firstSeenStart: str('firstSeenStart') ?? str('start'),
    firstSeenEnd: str('firstSeenEnd') ?? str('end'),
  };
}

/** queryGoods 的筛选校验失败（INVALID_FILTER → 400）；其余异常原样上抛（500） */
function runQueryGoods(opts) {
  return withDbErrors(() => queryGoods(opts));
}

/* ── 「已发布」人工确认（W2）：状态合并优先级（**本任务的核心语义**）─────────
 *
 * 优先级（高 → 低，逐字对应响应里的 `priority` 字段）：
 *   ① `confirm`    人工确认态（`collect_publish_state` 里 `source='confirm'` 的记录）—— 人会去平台上
 *                  真发布后回工具确认。**一旦确认，不被 task_log 派生态覆盖**：要回到下层只能由人
 *                  显式调 `POST …/unconfirm-published` 撤销。
 *   ② `task_log`   task_log 派生态（`publishStatesFromLog`：dry_run / drafted / skipped / failed）——
 *                  自动路径的逐条事实（发布任务每次重试都写日志）。
 *   ③ `imported`   导入种子态（`source='imported'`，W3 从竞品「已发布 / 发布失败」两页签迁移的种子）——
 *                  **只在 task_log 无该 goodsId 记录时才生效**（历史快照的证据强度弱于新日志）。
 *   ④ `pending`    三者皆无 ⇒ 待发布。
 *
 * 为什么是这个优先级（而不是让日志压过一切）：
 *   · D3 口径已由用户修订为「自动路径禁写『已发布』」—— 工具只能建草稿，**是否真发布只有人知道**；
 *     若让 task_log 压过人工确认，一次「重试失败」就会把已真上架的记录打回「发布失败」，人无从表达真相。
 *   · 反向的静默风险同样要堵：自动路径**永远不会**写 `published`（本文件只有 confirm 路由会写），
 *     所以「已发布」只可能来自人工确认或 W3 的种子迁移。
 *
 * 该优先级只有这一份实现（`collectPublishStatesFor` / `mergePublishStateEntry`）：
 *   `GET /api/collect` 的逐行 `publishState`、`GET /api/collect/publish-states` 的批量读、
 *   两条写路由的返回值全部走同一函数，不存在第二份会漂移的合并逻辑。
 */

/** 合并优先级的字面表达（随响应返回，供前端/文档/测试逐字对齐，避免口径只活在注释里） */
const PUBLISH_MERGE_PRIORITY = Object.freeze(['confirm', 'task_log', 'imported', 'pending']);

/** 合并后的展示态枚举 = 既有五态 + `published`（`pending` 仍保留：合并出口会显式产出它） */
const MERGED_PUBLISH_STATES = Object.freeze(['pending', 'published', 'dry_run', 'drafted', 'failed', 'skipped']);

/**
 * 「该商品已在采集箱」的原因文案（import-raw 幂等早退的 error 字段）。
 * 竞品的确切 error 文案未确认（其服务端返回，插件只透传），故用我们自己的可读文案；
 * 对齐的是**形状与呈现口径**（failProducts + 红 error 不自动消失），不是逐字复刻。
 */
const ALREADY_IN_BOX_ERROR = '已在采集箱（重复采集）';

/**
 * task_log 派生态（只认 `publishFromCollect`；**复用既有纯函数，不改其任何语义**）。
 * 与既有只读路由 `GET /api/collect/publish-status` 同一取数口径（PERF-001 折叠下推到 SQL）。
 * @param {number} limit
 */
function derivedPublishStates(limit = 2000) {
  const rows = listTaskLog({ taskType: PUBLISH_TASK_TYPE, limit, latestPerItem: true });
  return publishStatesFromLog(rows, { taskType: PUBLISH_TASK_TYPE });
}

/**
 * 单个 goodsId 的合并（**优先级规则的唯一落点**）。
 * @param {string} goodsId
 * @param {object|null} record collect_publish_state 记录（camelCase 形状）
 * @param {object|null} log publishStatesFromLog 的该 goodsId 条目
 */
function mergePublishStateEntry(goodsId, record, log) {
  const entry = {
    goodsId,
    state: 'pending',
    origin: 'none',
    at: null,
    source: record ? record.source : null,
    confirmed: false,
    canUnconfirm: false,
    // task_log 派生态原样带出（即使被人工确认覆盖也保留）：UI 可提示「日志说 X，但人已确认为已发布」
    logState: log ? log.state : null,
    logAt: log ? (log.at ?? null) : null,
    batchId: log ? (log.batchId ?? null) : null,
    message: log ? (log.message ?? '') : '',
    dryRun: log ? !!log.dryRun : false,
    ok: log ? !!log.ok : false,
    skipped: log ? !!log.skipped : false,
    // 记录侧附注字段（人工确认时填的 Temu 商品 ID / 店铺 / 备注；无记录即 null）
    recordAt: record ? record.updatedAt : null,
    mallId: record ? record.mallId : null,
    temuProductId: record ? record.temuProductId : null,
    note: record ? record.note : null,
  };
  // ① 人工确认态：最高优先，不被 task_log 覆盖（只能人工显式撤销）
  if (record && record.source === 'confirm') {
    return { ...entry, state: record.state, origin: 'confirm', at: record.updatedAt, confirmed: true, canUnconfirm: true };
  }
  // ② task_log 派生态：自动路径的事实
  if (log) return { ...entry, state: log.state, origin: 'task_log', at: log.at ?? null };
  // ③ 导入种子态（W3 迁移）：只在 task_log 无记录时生效
  if (record && record.source === 'imported') {
    return { ...entry, state: record.state, origin: 'imported', at: record.updatedAt };
  }
  // ④ 皆无 ⇒ 待发布
  return entry;
}

/** 按合并态计数（键集固定为 `counts` 的既有键；只统计出现过的键，缺失即不出现） */
function countMergedStates(states) {
  const counts = { published: 0, pending: 0, dry_run: 0, drafted: 0, failed: 0, skipped: 0 };
  for (const e of Object.values(states)) counts[e.state] = (counts[e.state] ?? 0) + 1;
  return counts;
}

/**
 * 为一批 goodsId 组装「合并后的发布状态」（列表路由 / 批量路由 / 写路由返回值共用）。
 * @param {(string|number)[]|null} goodsIds `null` 或空数组 ⇒ 覆盖「任何有记录或有日志的 goodsId」全集
 * @param {{limit?:number}} [opts]
 * @returns {{states:Record<string,object>, counts:Record<string,number>, total:number}}
 */
function collectPublishStatesFor(goodsIds, { limit = 2000 } = {}) {
  const explicit = Array.isArray(goodsIds) && goodsIds.length > 0;
  const ids = explicit ? [...new Set(goodsIds.map((x) => (x == null ? '' : String(x))).filter(Boolean))] : null;
  const records = withDbErrors(() => listCollectPublishStates(ids ? { goodsIds: ids } : {}));
  const log = derivedPublishStates(limit);
  const keys = ids ?? [...new Set([...records.map((r) => r.goodsId), ...Object.keys(log.states)])];
  const byId = new Map(records.map((r) => [r.goodsId, r]));
  const states = {};
  for (const id of keys) {
    states[id] = mergePublishStateEntry(id, byId.get(id) ?? null, log.states[id] ?? null);
  }
  return { states, counts: countMergedStates(states), total: keys.length };
}

/** 单行合并状态（写路由回体用；缺失即 null，不抛异常） */
function mergedPublishStateOf(goodsId) {
  const id = goodsId == null ? '' : String(goodsId);
  return id ? (collectPublishStatesFor([id]).states[id] ?? null) : null;
}

/** 人工确认路由允许的 body 字段（**白名单**：state/source 由服务端固定，不接受外部传入） */
const CONFIRM_PUBLISHED_FIELDS = Object.freeze(['temuProductId', 'mallId', 'note']);

const routes = {
  /** 登录状态 + 店铺信息 */
  async 'GET /api/session'() {
    return withAuth(async (client) => sessionPayload(await client.userInfo()));
  },

  /** 登录：弹出浏览器走中国站登录，跑完自动换票 */
  async 'POST /api/login'() {
    // 登录也按店铺走对应 profile 与代理（否则「登录本机 IP + 操作代理 IP」本身就是关联信号）
    return startLogin({ mallId: MALL_ID });
  },

  /** 登录进度（前端轮询） */
  async 'GET /api/login/status'() {
    return loginStatus();
  },

  /** 强制刷新会话：登录完成后让后端丢掉旧客户端 */
  async 'POST /api/session/refresh'() {
    const client = await getClient({ force: true });
    const info = await client.userInfo();
    // 登录刚成功 = 手里有平台证据（这份会话能看到哪些店铺）。此刻把绑定当前店铺的账号行的
    // 「是否在线」一起写回：否则登完仍显示上一次的结论（可能是很久以前的「离线」），
    // 界面与事实相反。一店只属一个账号（bindMall 的排他性），所以至多写一行。
    const owner = accountIdForMall(MALL_ID);
    if (owner != null) {
      const mine = (info?.mallList ?? []).some((m) => String(m.mallId) === String(MALL_ID));
      recordAccountCheck(owner, mine
        ? { online: true }
        : { online: false, error: '平台返回的店铺列表里没有当前店铺：这份会话可能属于另一个账号' });
    }
    return sessionPayload(info);
  },

  /** 打开店铺：把当前有效会话注入浏览器并打开卖家后台 */
  async 'POST /api/open-shop'() {
    const client = await getClient();
    return openShop({ cookie: client.globalCookie, mallId: MALL_ID });
  },

  /** 商品列表（本地库，支持完整筛选） */
  async 'GET /api/products'(url) {
    const p = url.searchParams;
    return queryProducts({
      page: intParam(p, 'page', { def: 1 }),
      size: intParam(p, 'size', { def: 20, max: 200 }),
      q: p.get('q') || undefined,
      catId: p.get('catId') || undefined,
      cat: p.get('cat') || undefined,
      status: p.has('status') && p.get('status') !== '' ? Number(p.get('status')) : undefined,
      onSale: p.has('onSale') && p.get('onSale') !== '' ? Number(p.get('onSale')) : undefined,
      saleStatus: p.has('saleStatus') && p.get('saleStatus') !== '' ? Number(p.get('saleStatus')) : undefined,
      priceMin: p.has('priceMin') && p.get('priceMin') !== '' ? Number(p.get('priceMin')) : undefined,
      priceMax: p.has('priceMax') && p.get('priceMax') !== '' ? Number(p.get('priceMax')) : undefined,
      salesMax: p.has('salesMax') && p.get('salesMax') !== '' ? Number(p.get('salesMax')) : undefined,
      hasInvalidSku: p.get('hasInvalidSku') || undefined,
      violationOnly: p.get('violationOnly') === '1',
      sort: p.get('sort') || 'default',
    });
  },

  /** 「违规待整改」明细（本地库；数据源见 server/violation-sync-core.mjs） */
  async 'GET /api/violations'(url) {
    const p = url.searchParams;
    return {
      ...queryViolations({
        page: intParam(p, 'page', { def: 1 }),
        size: intParam(p, 'size', { def: 50, max: 200 }),
        productId: p.get('productId') || undefined,
        q: p.get('q') || undefined,
      }),
      stats: violationStats(),
    };
  },

  /** 手动同步违规明细（异步跑，用 GET /api/violations/sync/status 轮询） */
  async 'POST /api/violations/sync'() {
    if (getTaskStatus().running) {
      throw new ApiError(409, `有任务在跑（${getTaskStatus().taskLabel ?? ''}），请等它结束再同步：两者同时请求 Temu 容易触发限流`);
    }
    if (syncState.running) throw new ApiError(409, '正在同步商品，请等它结束再同步违规');
    if (violationState.running) {
      const p = violationState.progress;
      throw new ApiError(409, `违规同步已在运行${p ? `（${p.done ?? 0}/${p.total ?? '?'}）` : ''}，请等它跑完`);
    }

    violationState.running = true;
    violationState.startedAt = new Date().toISOString();
    violationState.progress = null;
    violationState.lastResult = null;
    violationState.error = null;

    (async () => {
      try {
        const client = await buildClient();
        const summary = await runViolationSync({
          client,
          onProgress: (p) => { violationState.progress = { ...p, at: Date.now() }; },
        });
        violationState.lastResult = {
          scanned: summary.scanned,
          violatingProducts: summary.violatingProducts,
          writtenRows: summary.writtenRows,
          pruned: summary.pruned,
          failedBatches: summary.failedBatches.length,
          failedDetails: summary.failedDetails.length,
          elapsedMs: summary.elapsedMs,
          finishedAt: new Date().toISOString(),
        };
      } catch (e) {
        violationState.error = e.message;
        console.error('[violation-sync] 失败:', e.message);
      } finally {
        violationState.running = false;
        violationState.progress = null;
      }
    })();

    return { started: true, note: '已开始同步违规明细（约 1-3 分钟）；用 GET /api/violations/sync/status 查进度' };
  },

  /** 违规同步进度 */
  async 'GET /api/violations/sync/status'() {
    return {
      running: violationState.running,
      startedAt: violationState.startedAt,
      progress: violationState.progress,
      lastResult: violationState.lastResult,
      error: violationState.error,
      lastSync: violationStats().lastSync,
    };
  },

  /** 分布看板：价格带 / 类目 / 类目×价格带矩阵 */
  async 'GET /api/products/distribution'(url) {
    return distribution({ onSale: url.searchParams.get('onSale') === '1' });
  },

  /** 商品统计 + 类目分布 */
  async 'GET /api/products/meta'() {
    // skuReviewLabels：SKU 申报状态的枚举与文案（前端不重复写一份，避免清单漂移）
    return { stats: productStats(), categories: categoryStats(), skuReviewLabels: SKU_REVIEW_LABEL };
  },

  /** 商品导出 CSV */
  async 'GET /api/products/export'(url) {
    const p = url.searchParams;
    const rows = exportProducts({
      q: p.get('q') || undefined,
      catId: p.get('catId') || undefined,
      cat: p.get('cat') || undefined,
      status: p.has('status') && p.get('status') !== '' ? Number(p.get('status')) : undefined,
      onSale: p.has('onSale') && p.get('onSale') !== '' ? Number(p.get('onSale')) : undefined,
      saleStatus: p.has('saleStatus') && p.get('saleStatus') !== '' ? Number(p.get('saleStatus')) : undefined,
      priceMin: p.has('priceMin') && p.get('priceMin') !== '' ? Number(p.get('priceMin')) : undefined,
      priceMax: p.has('priceMax') && p.get('priceMax') !== '' ? Number(p.get('priceMax')) : undefined,
      salesMax: p.has('salesMax') && p.get('salesMax') !== '' ? Number(p.get('salesMax')) : undefined,
      hasInvalidSku: p.get('hasInvalidSku') || undefined,
      sort: p.get('sort') || 'default',
    });

    const Q = String.fromCharCode(34);
    const NL = String.fromCharCode(10);
    // CSV 公式注入防护：Excel/表格软件会把 = + - @ 开头的单元格当公式执行
    const neutralize = (str) => (/^[=+\-@\t\r]/.test(str) ? `'${str}` : str);
    const esc = (v) => {
      if (v == null) return '';
      const str = neutralize(String(v));
      const needsQuote = str.indexOf(Q) >= 0 || str.indexOf(NL) >= 0 || str.indexOf(",") >= 0;
      return needsQuote ? Q + str.split(Q).join(Q + Q) + Q : str;
    };
    const yuan = (fen) => (fen == null ? '' : (fen / 100).toFixed(2));
    const SALE_LABEL = { 100: '在售', 0: '不在售', 200: '已下架/终止', 300: '已删除', '-1': '本地残留' };
    const header = ['SPU(productId)','goodsId','SKC(skcId)','SKU(skuIds)','商品名称','叶子类目','类目路径','在售状态','累计销量','近7天销量','申报价下限CNY','申报价上限CNY','SKU数','主图','图片链接','已作废规格数'];
    const lines = [header.join(',')];
    for (const r of rows) {
      // 申报价与列表同一个口径：已作废规格不计入；未重新同步的行回退旧区间（不会是空白）
      const pMin = r.priceMinValid ?? r.priceMin;
      const pMax = r.priceMaxValid ?? r.priceMax;
      lines.push([
        esc(r.productId), esc(r.goodsId), esc(r.skcId), esc((r.skuIds ?? []).join(' ')),
        esc(r.name), esc(r.category), esc(r.categoryPath), esc(SALE_LABEL[r.saleStatus] ?? ''),
        esc(r.salesTotal ?? 0), esc(r.sales7d ?? ''),
        esc(yuan(pMin)), esc(yuan(pMax)), esc(r.skuCount),
        esc(r.imageUrl), esc(r.imageUrl),
        esc(r.skuInvalidCount ?? ''),
      ].join(','));
    }
    return { csv: lines.join('\n'), count: rows.length };
  },

  /** ── 核价 / 竞价 ─────────────────── */

  /** 核价列表 */
  async 'GET /api/price-compare'(url) {
    const p = url.searchParams;
    return withAuth((client) =>
      listPriceComparing(client, {
        tab: Number(p.get('tab') ?? 4),
        page: intParam(p, 'page', { def: 1 }),
        size: intParam(p, 'size', { def: 20, max: 100 }),
      }),
    );
  },

  /** 核价各标签统计 */
  async 'GET /api/price-compare/tabs'() {
    return withAuth((client) => tabCounts(client));
  },

  /** 核价订单详情 */
  async 'GET /api/price-compare/:id'(url, params) {
    return withAuth((client) => orderDetail(client, params.id));
  },

  /** 申诉原因 */
  async 'GET /api/price-compare/:id/reasons'(url, params) {
    return withAuth((client) => appealReasons(client, params.id));
  },

  /** 按 SPU / SKC / SKU 精确查询（本地优先，未命中转实时接口） */
  async 'GET /api/products/lookup'(url) {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) throw new ApiError(400, 'q 必填');

    // 1) 本地库精确命中（SPU / 代表 SKC / goodsId）
    const local = lookupProduct(q);
    if (local.length) return { source: 'local', matchedBy: local[0].matchedBy ?? '本地库', items: local };

    // 2) 非纯数字（商品名）→ 交回列表模糊查询
    if (!/^\d+$/.test(q)) return { source: 'none', reason: '非数字，请用列表模糊搜索', items: [] };

    // 3) 实时依次试 SPU → SKC → SKU（参数名必须复数 + 数组，实测单数会被忽略）
    const id = Number(q);
    for (const [kind, param] of [['SPU', 'productIds'], ['SKC', 'productSkcIds'], ['SKU', 'productSkuIds']]) {
      const r = await withAuth((client) =>
        client.globalReq('/visage-agent-seller/product/skc/pageQuery', {
          page: 1, pageSize: 5, [param]: [id],
        }),
      );
      const items = (r?.pageItems ?? []).map(mapLiveRow);
      if (items.length) return { source: 'live', matchedBy: kind, items };
    }

    return { source: 'none', reason: '实时接口也没有命中（前台 goodsId 不支持在此搜索）', items: [] };
  },

  /** ── 通用任务中心 ─────────────────────────────── */

  /** 任务类型清单（前端据此画 tab；interfaceStatus: ready/todo/needs-capture） */
  async 'GET /api/tasks'() {
    return { items: listTaskTypes(), running: getTaskStatus().running };
  },

  /** 当前任务状态 */
  async 'GET /api/tasks/status'() {
    return { status: getTaskStatus() };
  },

  /**
   * 合规总览：把后台「消息中心 / 合规提醒」那几个数字一次聚合起来（均为只读）。
   * 接口已逐个实测：实拍图待办 totalCount、未读消息 unreadMsgNum、通知明细 unreadPopMsg、规则未读 ruleNum、合规信息 total。
   * 用 allSettled：单个源失败不拖垮整个面板，每个源各自带 error。
   */
  async 'GET /api/compliance-overview'() {
    return withAuth(async (client) => {
      const post = (path, body) => client.globalReq(path, body, { method: 'POST' });
      const tasks = [
        {
          key: 'livePhoto', label: '商品实拍图待上传或有异常', jump: '/temu/tasks?task=orderCompliance',
          run: async () => {
            const r = await post('/visage-agent-seller/compliance/realPicture/todoList/query', {});
            const res = r?.result ?? r;
            return { count: Number(res?.totalCount ?? 0), jumpUrl: res?.jumpUrl ?? null };
          },
        },
        {
          key: 'compliance', label: '商品合规信息待补充', jump: '/temu/tasks?task=compliance',
          run: async () => {
            const r = await post('/ms/bg-flux-ms/compliance_property/page_query', { page_num: 1, page_size: 1, type: 2 });
            const res = r?.result ?? r;
            return { count: Number(res?.total ?? res?.totalCount ?? 0) };
          },
        },
        {
          key: 'qualification', label: '商品资质待上传或上传失败', jump: '/temu/tasks?task=compliance',
          run: async () => {
            const r = await post('/mms/arbok/product_cert/query/list', { page: 1, pageSize: 1 });
            const res = r?.result ?? r;
            return { count: Number(res?.total ?? res?.totalCount ?? 0) };
          },
        },
        {
          key: 'propAdjust', label: '商品类目/属性待处理', jump: '/temu/tasks?task=propertyConfirm',
          run: async () => {
            const r = await post('/visage-agent-seller/product/prop/adjust/task/pageQuery', { page: 1, pageSize: 1 });
            const res = r?.result ?? r;
            return { count: Number(res?.total ?? res?.totalCount ?? 0) };
          },
        },
        {
          key: 'unread', label: '未读消息', jump: null,
          run: async () => {
            const [num, detail, rule] = await Promise.all([
              post('/bg/quick/api/merchant/msgBox/totalUnreadMsgNum', { queryGroup: 1 }),
              post('/bg/quick/api/merchant/msgBox/unreadMsgDetail', { queryGroup: 1 }),
              post('/bg/quick/api/merchant/rule/unreadNum', {}),
            ]);
            return {
              count: Number((num?.result ?? num)?.unreadMsgNum ?? 0),
              ruleUnread: Number((rule?.result ?? rule)?.ruleNum ?? 0),
              messages: ((detail?.result ?? detail)?.unreadPopMsg ?? []).map((m) => ({
                id: m?.id, title: m?.title ?? '', content: String(m?.content ?? '').replace(/<[^>]+>/g, '').slice(0, 200),
              })),
            };
          },
        },
      ];

      const settled = await Promise.allSettled(tasks.map((t) => t.run()));
      const items = tasks.map((t, i) => {
        const s = settled[i];
        if (s.status === 'fulfilled') return { key: t.key, label: t.label, jump: t.jump, ...s.value };
        return { key: t.key, label: t.label, jump: t.jump, count: null, error: String(s.reason?.message ?? s.reason).slice(0, 160) };
      });
      return { items, at: new Date().toISOString() };
    });
  },

  /** 某店铺的全部任务配置（对齐竞品每个 tab 的已保存配置） */
  async 'GET /api/task-config'(url) {
    const mallId = url.searchParams.get('mallId');
    return { items: listTaskConfigs({ mallId }) };
  },

  /** 某个任务的配置 */
  async 'GET /api/task-config/:type'(url, params) {
    const mallId = url.searchParams.get('mallId');
    return { config: getTaskConfig({ mallId, taskType: params.type }) };
  },

  /** 保存某个任务的配置（不依赖登录态，按 mallId 存） */
  async 'POST /api/task-config/:type'(url, params, body) {
    const def = getTaskDef(params.type);
    if (!def) throw new ApiError(404, `未注册的任务类型：${params.type}`);
    const mallId = body?.mallId ?? url.searchParams.get('mallId');
    if (!mallId) throw new ApiError(400, 'mallId 必填（按店铺保存配置）');
    const options = body?.options ?? {};
    const scope = body?.scope ?? {};
    if (typeof options !== 'object' || typeof scope !== 'object') {
      throw new ApiError(400, 'options/scope 必须是对象');
    }
    // 记住的真执行令牌：不传 = 不动已记住的；传空字符串 = 忘掉它
    const confirmToken = body?.confirmToken;
    if (confirmToken !== undefined && typeof confirmToken !== 'string') {
      throw new ApiError(400, 'confirmToken 必须是字符串');
    }
    return { config: saveTaskConfig({ mallId, taskType: params.type, options, scope, confirmToken }) };
  },

  /** 任务的只读候选待办（用于前端「载入待办」；不发任何写请求） */
  async 'GET /api/tasks/:type/candidates'(url, params) {
    const def = getTaskDef(params.type);
    if (!def) throw new ApiError(404, `未注册的任务类型：${params.type}`);
    if (typeof def.listCandidates !== 'function') {
      throw new ApiError(400, `${def.label} 未提供待办列表`);
    }
    const limit = Math.min(500, Number(url.searchParams.get('limit') ?? 200));
    // 候选可以带筛选项（如「下架商品」要按类目/价格/销量筛候选），从 query 里解 JSON
    let options = {};
    const rawOpt = url.searchParams.get('options');
    if (rawOpt) {
      try { options = JSON.parse(rawOpt) ?? {}; } catch { throw new ApiError(400, 'options 不是合法 JSON'); }
    }
    const items = await (async () => {
      // 候选分两类：本地库型（如「下架商品」按类目/价格/销量筛）不需要登录，
      // 网络型（价格单/报名记录/JIT 商品）需要。所以不强制 withAuth：
      // 拿不到客户端时给个「一用就抛可操作错误」的桩，本地库型不受影响。
      let client = null;
      let clientErr = null;
      try { client = await getClient(); } catch (e) { clientErr = e; }
      if (!client) {
        const boom = async () => { throw clientErr ?? new Error('未登录'); };
        client = { globalReq: boom, skcPage: boom };
      }
      return def.listCandidates({ client, limit, options });
    })();
    const list = (items ?? []).slice(0, limit);
    return { total: (items ?? []).length, returned: list.length, items: list };
  },

  /**
   * 目录校验（只读诊断）：按任务字段声明校验输入/输出目录，回图片数量与 5 个样本文件名。
   *
   * 边界：① 在既有鉴权链内（X-API-Token + 127.0.0.1 绑定 + CORS 白名单），不新增免鉴权旁路；
   * ② 只 readdir 计数，不递归、不跟随符号链接（Dirent.isFile()）、不写盘、不碰 Temu；
   * ③ 只回计数与 basename 样本，不回完整路径列表（R-05）；
   * ④ 目录不存在/不可读一律 HTTP 200 + {ok:false,error} —— 这是诊断，不是错误，前端据此渲染标签。
   * 注：本路由的文档覆盖由 TASK-008 收口。
   */
  async 'POST /api/tasks/:type/scan-input'(url, params, body) {
    const def = getTaskDef(params.type);
    if (!def) throw new ApiError(404, `未注册的任务类型：${params.type}`);
    const field = String(body?.field ?? '');
    const f = (def.fields ?? []).find((x) => x.name === field && x.check === 'dir');
    if (!f) throw new ApiError(400, '该字段不可校验');
    const dir = String(body?.dir ?? body?.options?.[field] ?? '').trim();
    const fail = (error) => ({ ok: false, dir, imageCount: 0, samples: [], error });
    if (!dir) return fail('目录为空');
    try {
      if (!fs.existsSync(dir)) return fail('目录不存在');
      const files = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && IMAGE_EXT.has(path.extname(e.name).toLowerCase()));
      const list = files.length > SCAN_MAX ? files.slice(0, SCAN_MAX) : files;
      return {
        ok: true,
        dir,
        imageCount: list.length,
        samples: list.slice(0, 5).map((e) => path.basename(e.name)),
        error: null,
      };
    } catch (e) {
      return fail(String(e?.message ?? '目录不可读').slice(0, 200));
    }
  },

  /**
   * POD 出图·Ark 密钥状态。
   * 只回「配没配、从哪来」，**绝不回显明文**（它存在 data/ai-config.json 或环境变量里）。
   */
  async 'GET /api/pod-image/settings'() {
    return { ark: arkKeyStatus(), defaultModel: DEFAULT_MODEL, sizes: SIZES };
  },

  /** 保存/清空 Ark 密钥（传空字符串 = 清掉）。只写 data/ai-config.json，不进数据库、不进日志 */
  async 'POST /api/pod-image/settings'(url, params, body) {
    if (typeof body?.arkApiKey !== 'string') {
      throw new ApiError(400, 'arkApiKey 必须是字符串（传空字符串可清空）');
    }
    return { ark: saveArkKey(body.arkApiKey) };
  },

  /** 豆包窗口状态（只读：开没开 / 登没登） */
  async 'GET /api/pod-image/doubao/status'() {
    return doubaoStatus();
  },

  /** 打开/复用豆包窗口（首次登录用）。body.account 不传 = 第一个账号 */
  async 'POST /api/pod-image/doubao/open'(url, params, body = {}) {
    return openDoubaoChat({ account: body?.account });
  },

  /**
   * 豆包多账号：列出全部账号 + 各自的窗口/登录态。
   * 每个账号独自探测一次 CDP（不并发太久：每个 1.5s 超时），窗口没开也 200 回 `open:false`。
   */
  async 'GET /api/pod-image/doubao/accounts'() {
    const accounts = listDoubaoAccounts();
    const items = await Promise.all(accounts.map(async (a) => {
      try {
        const st = await doubaoStatus(a.id);
        return { ...a, ...st, id: a.id, label: a.label };
      } catch (e) {
        return { ...a, open: false, loggedIn: false, error: String(e?.message ?? e).slice(0, 200) };
      }
    }));
    return { accounts: items };
  },

  /* ── POD 出图工作台（手工出图这条主线）────────── */

  /**
   * 工作台全量状态：项列表 + 收件箱 + 四个目录的绝对路径。
   * 刻意一次返回：前端刷新一下就能拿到全部，不用多次往返对不上号。
   * 每次现算不缓存 —— 他可能刚手工拖了张图进去、或删了个文件。
   */
  async 'GET /api/pod-workbench/state'() {
    return listWorkbenchItems();
  },

  /** 生成/取回某张图的提示词。默认命中缓存就直接回；Codex 看图约 60s，故给足超时 */
  async 'POST /api/pod-workbench/prompt'(url, params, body) {
    return genWorkbenchPrompt(body.base, {
      regenerate: !!body.regenerate,
      ratio: body.ratio,
      subject: body.subject,
    });
  },

  /** 手工改过的提示词存回缓存（改完能复制，也能被归档带上） */
  async 'POST /api/pod-workbench/prompt/save'(url, params, body) {
    return saveWorkbenchPrompt(body.base, body.text);
  },

  /** 归档：把收件箱里的图 move 成 out/<名>.<后缀>，并写 .prompt.txt 留档 */
  async 'POST /api/pod-workbench/attach'(url, params, body) {
    return attachWorkbenchFile(body.base, body.file);
  },

  /** 撤销归档：挂错了靠它回头（产物移回收件箱） */
  async 'POST /api/pod-workbench/unarchive'(url, params, body) {
    return unarchiveWorkbenchFile(body.base);
  },

  /** 在资源管理器里打开工作台目录（把下载的图拖进去用） */
  async 'POST /api/pod-workbench/reveal'(url, params, body) {
    return revealWorkbenchDir(body.which);
  },

  /**
   * 手动拉一次淘金出海「待整理」订单图进收件目录（页面按钮）。
   * 需要专用窗口已登录；未登录时回可操作错误（不静默）。
   */
  async 'POST /api/cutout/pull'() {
    return runPull({ reason: 'manual' });
  },

  /** 拉取状态 + 淘金出海登录态（含 CDP 探测；单独一个端点，不拖慢常规巡检） */
  async 'GET /api/cutout/pull/status'() {
    // skc：SKC 登记表摘要（收录多少 / 其中多少个已出图）。现查磁盘，不信任表里存的状态。
    return { ...pullState(), taojin: await taojinStatus(), skc: skcRegistrySummary(cutoutDirs().outDir) };
  },

  /** 拉取设置：自动拉取开关 + 间隔（5/15/30/60 分钟） */
  async 'POST /api/cutout/pull/settings'(url, params, body = {}) {
    return { config: savePullConfig({ enabled: body?.enabled, intervalMinutes: body?.intervalMinutes, orderStatus: body?.orderStatus }) };
  },

  /** 导入登录态：把日常浏览器里的 taojin_auth 写进专用窗口（token 只进浏览器，不回显） */
  async 'POST /api/cutout/pull/import-login'(url, params, body = {}) {
    const auth = body?.auth;
    if (typeof auth !== 'string' || !auth.trim()) {
      throw new ApiError(400, '需要 body.auth（taojin_auth 的 JSON 字符串）');
    }
    return importAuth(auth);
  },

  /** 打开淘金出海窗口并停在订单页（登录一次用） */
  async 'POST /api/cutout/pull/open-login'() {
    return openTaojinOrders();
  },

  /** 自动回填淘金开关：打开后出图即回填 + 拉单后/每分钟补回填（同一单只绑一次，台账去重） */
  async 'POST /api/cutout/push/settings'(url, params, body = {}) {
    return { config: savePushConfig({ enabled: body?.enabled }), state: pushState() };
  },

  /** 立即补回填：body.dryRun=true 只算会绑哪些单；默认真写入（不看开关，属于用户手动操作） */
  async 'POST /api/cutout/push/run'(url, params, body = {}) {
    // only：页面确认框里列出的那几单（orderId:productSkuId）。真写时只绑它们，确认后新冒出来的单不会被顺带绑上
    const only = Array.isArray(body?.only) ? body.only.slice(0, 500).map(String) : undefined;
    // skcs：页面表格里勾选的那几张图（文件名 → SKC 主干，与后端 skcFromOutFile 同口径）。不传 = 全部
    const onlySkcs = Array.isArray(body?.skcs)
      ? [...new Set(body.skcs.slice(0, 500).map((s) => skcFromOutFile(String(s))))].filter(Boolean)
      : undefined;
    if (body?.dryRun !== true && only && !only.length) throw new ApiError(400, '确认清单为空');
    if (body?.dryRun !== true && onlySkcs && !onlySkcs.length) throw new ApiError(400, '勾选的图没有对应产物');
    const r = await sweepPush({ dryRun: body?.dryRun === true, reason: 'manual', only, onlySkcs });
    return { ...r, state: pushState() };
  },

  /* ── 自动抠图监控（本地收件目录，只读；不碰 Temu，没登录态也能看）─────── */

  /**
   * 抠图监控状态：收件目录待抠图列表 + 各图四态 + 计数 + 当前任务进度。
   * 每次现算不缓存 —— 他可能刚把图拖进收件目录、或删了个文件。
   * 只回计数与 basename，绝不回绝对路径（沿用既有 R-05 口径）。
   */
  /**
   * 抠图配置（目录 + 反推并发数）。改完立即对所有入口生效：
   * 状态列表、拉取、缩略图、ref、自检、加宽、抠图任务都读这一份。
   *
   * 为什么不放前端 localStorage：目录得服务端也用（扫目录、开文件夹、读缩略图），
   * 只存浏览器里就会出现「页面改了、列表还是旧目录」的割裂。
   */
  async 'GET /api/cutout/settings'() {
    const s = loadCutoutSettings();
    return {
      settings: s,
      // 已 resolve 的绝对路径：页面要展示「实际生效在哪」，也要能用「打开文件夹」直接去
      resolved: cutoutDirs(),
      defaults: SETTINGS_DEFAULTS,
      limits: { askConcurrencyMin: ASK_CONCURRENCY_MIN, askConcurrencyMax: ASK_CONCURRENCY_MAX },
    };
  },

  /**
   * 保存抠图配置（局部更新）。body: { inputDir?, outDir?, promptDir?, askConcurrency? }
   * 只改传进来的字段；空串/非法值由 saveCutoutSettings 回退到当前值（不写坏配置）。
   */
  async 'POST /api/cutout/settings'(url, params, body = {}) {
    const before = loadCutoutSettings();
    const after = saveCutoutSettings({
      inputDir: body?.inputDir,
      outDir: body?.outDir,
      promptDir: body?.promptDir,
      askConcurrency: body?.askConcurrency,
    });
    // 目录变了就把新旧都回给页面：旧目录里的数据不会自动搬，得让人知道
    const moved = ['inputDir', 'outDir', 'promptDir'].filter((k) => before[k] !== after[k]);
    return {
      settings: after,
      resolved: cutoutDirs(),
      moved: moved.map((k) => ({ key: k, from: before[k], to: after[k] })),
    };
  },

  /**
   * 反推（看图写提示词）配置状态：通道 + 外部 VLM 的地址/模型/推理强度/Key 配没配。
   * 与 `/api/cutout/settings`（目录/并发度）是两个独立配置面：那个进 data/cutout/settings.json，
   * 这个跟 Ark Key 同一个文件（data/ai-config.json，0o600）—— 因为都是「AI 密钥」。
   * 绝不回显 key 明文，只回「配没配、从哪来」。
   */
  async 'GET /api/cutout/ask-config'() {
    return { ...cutoutAskConfigStatus(), channels: CUTOUT_ASK_CHANNELS, reasoningEfforts: REASONING_EFFORTS };
  },

  /**
   * 保存/清空反推配置（局部更新）。body: { channel?, baseUrl?, model?, reasoningEffort?, apiKey? }
   * apiKey 传空字符串 = 清空，不传 = 不动（同 saveArkKey 同一套语义）。
   */
  async 'POST /api/cutout/ask-config'(url, params, body = {}) {
    return saveCutoutAskConfig(body);
  },

  async 'GET /api/cutout/state'() {
    return cutoutState();
  },

  /**
   * 设/清某张图的出图比例（页面上逐张改的那个）。
   * body { name, ratio }；ratio 传 null / 空串 = 清除覆盖，回到跟随任务配置的全局档。
   * 只认豆包那 8 档 —— 传别的进去既选不中也不会报错，出图比例就 silently 保持原样。
   */
  /**
   * 产物自检全量复查：把 out 目录里所有产物（.jpg / .png）按「该图设定的比例」重算一遍。
   * 纯本地解码，不出网不花钱；产物多的时候会有一两秒卡顿，可接受（一次性动作）。
   */
  async 'POST /api/cutout/audit'() {
    // 产物主干 → 收件目录里的原文件名（ratios.json 按**完整文件名**存）
    const inAbs = cutoutDirs().inputDir;
    const byStem = new Map();
    if (fs.existsSync(inAbs)) {
      for (const f of fs.readdirSync(inAbs)) {
        if (!CUTOUT_IMAGE_EXTS.has(path.extname(f).toLowerCase())) continue;
        byStem.set(path.basename(f, path.extname(f)), f);
      }
    }
    const r = await auditDir(cutoutDirs().outDir, (stem) => {
      const name = byStem.get(stem);
      return name ? ratioFor(name, CUTOUT_DEFAULT_RATIO) : CUTOUT_DEFAULT_RATIO;
    });
    return { ok: true, checked: r.checked, failed: r.failed };
  },

  /**
   * 逐张「加宽 2cm」开关（工厂对带边框地垫的要求）。勾上：已有产物立刻加宽（不用重抠），之后重抠也自动加；
   * 取消：还原成加宽前的原图。body: { name: 收件目录文件名, on: boolean, mode?: 'mirror'|'solid' }
   * mode 不传 → 用这张图存的设置（默认 mirror）。
   */
  async 'POST /api/cutout/bleed'(url, params, body) {
    const name = path.basename(String(body?.name ?? ''));
    if (!name) throw new ApiError(400, '图片名不能为空');
    const on = body?.on === true;
    const mode = typeof body?.mode === 'string' ? body.mode : undefined;
    if (mode !== undefined && !BLEED_MODES.includes(mode)) throw new ApiError(400, `补边方式只支持 ${BLEED_MODES.join(' / ')}`);
    setBleedFlag(name, on);
    // 这次一并选了方式 → 存下来（勾选时才能存，否则 setBleedMode 会拒）
    if (on && mode) setBleedMode(name, mode);
    const r = on
      ? await applyBleed({ outDir: cutoutDirs().outDir, inDir: cutoutDirs().inputDir, name, mode })
      : removeBleed({ outDir: cutoutDirs().outDir, name });
    // 产物没出来时开关照样记下（抠完自动加），不算失败
    return { ok: true, name, on, applied: !!r.ok, mode: on ? (r.mode ?? mode ?? DEFAULT_BLEED_MODE) : null, message: r.message };
  },

  /**
   * 只改补边方式（不动勾选）：改完立刻按新方式重算已有产物。
   * 为什么单独一支：不分开的话，用户换个方式得先取消勾选再重新勾上（会白跑一次还原）。
   * body: { name, mode: 'mirror'|'solid' }
   */
  async 'POST /api/cutout/bleed-mode'(url, params, body) {
    const name = path.basename(String(body?.name ?? ''));
    if (!name) throw new ApiError(400, '图片名不能为空');
    const mode = String(body?.mode ?? '');
    try {
      setBleedMode(name, mode);
    } catch (e) {
      throw new ApiError(400, String(e?.message ?? e));
    }
    const r = await applyBleed({ outDir: cutoutDirs().outDir, inDir: cutoutDirs().inputDir, name, mode });
    return { ok: true, name, mode, applied: !!r.ok, message: r.message };
  },

  async 'POST /api/cutout/ratio'(url, params, body) {
    try {
      return { ok: true, ...saveRatio(body?.name, body?.ratio ?? null) };
    } catch (e) {
      throw new ApiError(400, String(e?.message ?? e));
    }
  },

  /**
   * 逐张「手填提示词」：存了就用它出图，Codex 反推一步不跑。
   * 空串 = 清除，回到 Codex 反推。文字超上限/空图片名 → 400（不半保存）。
   */
  async 'POST /api/cutout/manual-prompt'(url, params, body) {
    try {
      return { ok: true, ...saveManualPrompt({ name: body?.name, prompt: body?.prompt }) };
    } catch (e) {
      throw new ApiError(400, String(e?.message ?? e));
    }
  },

  /**
   * 品类反推指令库（页面「品类提示词」编辑器用）。
   * GET 回列表；POST 整份替换（编辑器提交整个列表，后端统一归一化校验）。
   * 校验失败 → 400 带原因（半保存比报错更难排查，所以 saveCategories 要么全写要么不写）。
   */
  async 'GET /api/cutout/categories'() {
    return { ok: true, categories: loadCategories() };
  },

  /**
   * 套图：两张图 → 豆包出图。同步等结果（一次 1~4 分钟），前端要给大超时。
   * 只读本模块自己的 data/pattern-swap/in，不碰采集库/平台，天然在既有鉴权链内。
   */
  async 'POST /api/pattern-swap/generate'(url, params, body = {}) {
    const baseName = body?.baseName;
    const patternName = body?.patternName;
    if (!baseName || !patternName) throw new ApiError(400, '缺少 baseName / patternName');
    const r = await generateSwap({
      baseName,
      patternName,
      prompt: body?.prompt,
      ratio: String(body?.ratio ?? '自动'),
    });
    return { ...r, url: '/api/pattern-swap/image?file=' + encodeURIComponent(r.file) };
  },

  /* ── SKC 批量套图（单任务，异步 + 轮询）────────────── */
  /** 启动一个 SKC 的批量套图；同一时刻只允许一个（豆包只有一个窗口） */
  async 'POST /api/skc-ledger/batch/start'(_url, _params, body = {}) {
    if (skcBatchJob.running) throw new ApiError(409, '已有批量套图在跑，等它跑完再启动');
    const skcId = String(body.skcId || '').trim();
    if (!skcId) throw new ApiError(400, '缺少 skcId');
    if (!body.presetFile) throw new ApiError(400, '缺少底图（presetFile）');
    const rawPatterns = Array.isArray(body.patterns) ? body.patterns.filter(Boolean) : [];
    if (!rawPatterns.length) throw new ApiError(400, '缺少图案（patterns 为空）');

    // 前端传的是 uploadSwapImage 返回的文件名（落在 SWAP_IN_DIR 里），
    // 而 planBatch 要的是**可读的本地路径** —— 不转换的话每一条都会被判「图案文件不存在」。
    const patterns = rawPatterns.map((item) => {
      if (typeof item !== 'string') return item;
      if (path.isAbsolute(item) && fs.existsSync(item)) return item;
      const inDir = path.join(SWAP_IN_DIR, path.basename(item));
      return fs.existsSync(inDir) ? inDir : item; // 找不到就原样交给下游报错，不静默兜底
    });

    const { tasks = [], skipped = [] } = planSkcBatch({ skcId, presetFile: body.presetFile, patterns });
    if (!tasks.length) {
      return { started: false, total: 0, skipped: skipped.length, note: '没有需要出图的 SKU（可能都已替换且产物仍新鲜）' };
    }

    skcBatchJob = {
      running: true, skcId, total: tasks.length, done: 0, failed: 0, skipped: skipped.length,
      current: null, lastError: null, errors: [], startedAt: Date.now(), finishedAt: null,
    };
    // 后台跑：单张 1~4 分钟，HTTP 不能同步等
    runSkcBatch({
      tasks,
      prompt: body.prompt || '',
      ratio: body.ratio || '自动',
      // runBatch 上报的是 { type: 'start'|'step'|'done'|'error'|'stopped', ... }，
      // 没有 done/failed 计数字段 —— 直接读 p.done 会让进度条永远停在 0，必须按 type 累加。
      onProgress: (p) => {
        if (p?.type === 'done') skcBatchJob.done += 1;
        else if (p?.type === 'error' || p?.type === 'failed') skcBatchJob.failed += 1;
        if (p?.task?.skuId) skcBatchJob.current = p.task.skuId;
      },
    })
      .then((summary) => {
        skcBatchJob.done = summary.done;
        skcBatchJob.failed = summary.failed;
        skcBatchJob.errors = summary.errors ?? [];
      })
      .catch((e) => { skcBatchJob.lastError = String(e?.message ?? e); })
      .finally(() => { skcBatchJob.running = false; skcBatchJob.current = null; skcBatchJob.finishedAt = Date.now(); });

    return { started: true, total: tasks.length, skipped: skipped.length };
  },

  /** 批量套图进度（前端 5 秒轮一次） */
  async 'GET /api/skc-ledger/batch/status'() {
    return skcBatchJob;
  },

  /* ── SKC 备图台账 ─────────────────────────────── */
  /** 台账列表：filter = all|unreplaced|verified|missing，q = SKC 模糊搜索 */
  async 'GET /api/skc-ledger'(url) {
    return {
      items: listSkcLedger({ filter: url.searchParams.get('filter') || 'all', q: url.searchParams.get('q') || '' }),
      stats: ledgerStats(),
    };
  },

  /**
   * 手动登记 SKC（支持一次粘贴多个）。
   * 返回里直接区分「新增待处理 / 之前处理过可跳过 / 存过但没处理完」三类。
   */
  async 'POST /api/skc-ledger/add'(_url, _params, body = {}) {
    const raw = Array.isArray(body.skcIds) ? body.skcIds : String(body.skcIds ?? '').split(/[\s,，;；]+/);
    // 必须按规范化结果去重：带零宽字符/全角的编号肉眼一样但字符串不等，
    // 不去重就会把同一个 SKC 当两个登记进去
    const ids = [...new Set(raw.map((x) => normalizeSkc(x)).filter(Boolean))];
    if (!ids.length) throw new ApiError(400, '没有有效的 SKC');
    const r = addSkcs(ids);
    return {
      ok: true,
      added: r.added,
      skipHandled: r.existed.filter((x) => x.handled),
      pending: r.existed.filter((x) => !x.handled),
      stats: ledgerStats(),
    };
  },

  /** 某个 SKC 下的 SKU 明细 */
  async 'GET /api/skc-ledger/skus'(url) {
    const skc = url.searchParams.get('skc');
    if (!skc) throw new ApiError(400, '缺少 skc');
    return { items: listSkus(skc) };
  },

  /** 巡检：本地图被删了就软失效（不删记录） */
  async 'POST /api/skc-ledger/sync'() {
    return syncMissingAssets();
  },

  /** 标记是否已替换（会做产物校验，不满足则降级为 unverified） */
  async 'POST /api/skc-ledger/status'(_url, _params, body = {}) {
    return setReplacedStatus(body.skcId, body.status || 'unreplaced');
  },

  /** 默认底图列表（套图页的预设条） */
  async 'GET /api/pattern-swap/presets'() {
    return { items: listBasePresets() };
  },

  /** 把当前这张底图收为默认底图（复制，不动这次要用的那张） */
  async 'POST /api/pattern-swap/presets/from-base'(_url, _params, body = {}) {
    return saveBasePresetFromInput(body.baseName, body.name);
  },

  /** 左右移动默认底图（同组内） */
  async 'POST /api/pattern-swap/presets/move'(_url, _params, body = {}) {
    return moveBasePreset(body.file, Number(body.dir) < 0 ? -1 : 1);
  },

  /** 重命名默认底图 */
  async 'POST /api/pattern-swap/presets/rename'(_url, _params, body = {}) {
    return renameBasePreset(body.file, body.name);
  },

  /** 更新默认底图的星标 / 场景标签 / 使用计数 */
  async 'POST /api/pattern-swap/presets/meta'(_url, _params, body = {}) {
    return updatePresetMeta(body.file, { tag: body.tag, starred: body.starred, touch: body.touch });
  },

  /** 删除默认底图（只认 preset- 前缀） */
  async 'POST /api/pattern-swap/presets/delete'(_url, _params, body = {}) {
    return deleteBasePreset(body.file);
  },

  /** 把套图产物导出到桌面（由服务端写文件，绕开浏览器不能指定下载路径的限制） */
  async 'POST /api/pattern-swap/export-desktop'(_url, _params, body = {}) {
    const files = Array.isArray(body.files) ? body.files : [];
    const r = exportToDesktop(files);
    return { ok: true, ...r, count: r.saved.length };
  },

  /** 套图产物复制进抠图收件目录（「套完直接抠」，不用手动搬文件） */
  async 'POST /api/pattern-swap/send-to-cutout'(url, params, body = {}) {
    return sendOutputsToCutout(body?.files ?? []);
  },

  async 'POST /api/cutout/ref/remove'(url, params, body = {}) {
    const stem = body.stem ?? params.stem;
    const file = body.file ?? params.file;
    if (!stem || !file) throw new ApiError(400, '缺少 stem / file');
    return removeRef(stem, file);
  },

  async 'POST /api/cutout/categories'(url, params, body = {}) {
    try {
      return { ok: true, categories: saveCategories(body?.categories) };
    } catch (e) {
      throw new ApiError(400, String(e?.message ?? e));
    }
  },

  /**
   * 套图监控状态：素材清单 + 按素材组聚合的「一套」进度 + 模板登记 + 当前任务进度。
   * 每次现算不缓存；目录不存在一律 200 + 空数组（空目录是常态，不该报错）。
   * 只回计数与 basename，绝不回绝对路径（沿用既有 R-05 口径）。
   */
  async 'GET /api/suit/state'() {
    return suitState();
  },

  /**
   * 在系统文件管理器里打开一个目录（页面「目录」那三个链接用）。
   * 只允许白名单里的三个抠图目录：body.kind ∈ input|out|prompt。
   * 不接受任意路径，否则等于给了个「帮我打开任意文件」的口子。
   * 目录不存在时先建（空产物目录是常态，不该报错）。
   */
  async 'POST /api/cutout/open-folder'(url, params, body = {}) {
    const kind = String(body?.kind ?? '');
    const target = {
      input: cutoutDirs().inputDir,
      out: cutoutDirs().outDir,
      prompt: cutoutDirs().promptDir,
    }[kind];
    if (!target) throw new ApiError(400, 'kind 只接受 input / out / prompt');
    return openFolderInExplorer(target);
  },

  /**
   * 从待抠图列表删除一项：删磁盘上属于这个 stem 的三类文件（原图 / 产物 / 提示词留档）。
   * 列表本身是扫目录得来的，不删文件就删不掉这一行。
   * body.names 只接受收件目录里已存在的文件名（basename 收口，不接受任意路径）。
   */
  async 'POST /api/cutout/remove'(url, params, body = {}) {
    const names = Array.isArray(body?.names) ? body.names.map((n) => path.basename(String(n))) : [];
    if (!names.length) throw new ApiError(400, '缺少 names');
    const r = removeCutoutItems(names);
    // 首图删了，挂在它主干上的自定义参考图也一并清掉（否则 refs 目录留孤儿，肉眼看不见却一直占盘）
    for (const n of names) clearRefs(path.basename(n, path.extname(n)));
    return r;
  },

  /**
   * 免费探针（页面按钮入口）：拿收件目录里的一张图跑一次，写证据并回结论。
   * 会调 Codex 反推 + 豆包网页版出图（免费、约 1~4 分钟），所以前端要配大超时。
   * body.image 只接受收件目录里已存在的文件名（不接受任意路径）。
   */
  async 'POST /api/cutout/probe'(url, params, body = {}) {
    let imagePath;
    if (body?.image) {
      const name = path.basename(String(body.image));
      const inAbs = cutoutDirs().inputDir;
      const listed = fs.existsSync(inAbs) ? fs.readdirSync(inAbs) : [];
      if (!listed.includes(name) || !CUTOUT_IMAGE_EXTS.has(path.extname(name).toLowerCase())) {
        throw new ApiError(400, `收件目录里没有这张图：${name}`);
      }
      imagePath = path.join(inAbs, name);
    }
    return runCutoutProbe({ imagePath });
  },

  /* ── 日日新生图（独立页，不碰 Temu，没登录态也能用）────────
     接口契约与坑位都在 server/sensenova-image.mjs，这里只做「参数搬运 + 状态码」。 */

  /** 密钥状态 + 页面下拉要用的档位。只回「有没有、从哪来」，绝不回明文 */
  async 'GET /api/sensenova/settings'() {
    return {
      key: sensenovaKeyStatus(),
      model: SENSENOVA_MODEL,
      sizes: SN_SIZE_PRESETS,
      maxN: SN_MAX_N,
      maxRefs: SN_MAX_REFS,
    };
  },

  /** 保存/清空密钥（空串 = 清空）；存 data/ai-config.json（0o600），不入库不入日志 */
  async 'POST /api/sensenova/settings'(url, params, body) {
    if (typeof body?.apiKey !== 'string') throw new ApiError(400, '缺少 apiKey（传空字符串表示清空）');
    return { key: saveSensenovaKey(body.apiKey) };
  },

  /** 出图。一次 10–60s（上游要推理），前端需给足超时。refs 是参考图文件名数组 */
  async 'POST /api/sensenova/generate'(url, params, body) {
    return snGenerate({
      prompt: body?.prompt,
      size: body?.size,
      n: body?.n,
      watermark: body?.watermark === true,
      promptExtend: body?.promptExtend !== false,
      outputFormat: body?.outputFormat === 'jpeg' ? 'jpeg' : 'png',
      refs: body?.refs,
    });
  },

  /** 图库（最新在前，带留档的提示词，供「复用参数」） */
  async 'GET /api/sensenova/gallery'(url) {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 60) || 60));
    return snGallery(limit);
  },

  /** 参考图列表 */
  async 'GET /api/sensenova/refs'() {
    return { dir: snRefsDir(), files: snListRefs() };
  },

  /** 删一张参考图 */
  async 'POST /api/sensenova/ref/remove'(url, params, body) {
    return snRemoveRef(body?.name);
  },

  /** 预览单张图的提示词：只读、不落盘。
   *  注：Codex 走已有订阅也**会消耗 token/额度**，所以这是**用户主动点击**才调用的接口，
   *  任何轮询/定时/自动流程都不应该调它（调试别浪费 GPT 额度）。
   *  供「真执行前先看一眼到底会拿什么提示词去出图」。
   */
  async 'POST /api/pod-image/prompt'(url, params, body) {
    const cfg = resolveOptions(body?.options ?? {});
    const file = String(body?.image ?? '').trim();
    if (!file) throw new ApiError(400, '缺少 image（图片文件名）');
    // 口径与仓内其余三处（pod-workbench / sensenova / collect-carousel）一致：
    // 文件名必须是**纯文件名**。此前这里是 path.join(目录, 原始输入) —— 本仓唯一的例外，
    // 而 image 来自请求体，`..\\..\\x.png` 能穿出输入目录。
    // 注：目录本身（options.inputDir）是调用方可配的 —— 那是本工具的设计（用户指向自己的图目录），
    // 此处只收窄「文件名」这一半，不改设计。
    const src = path.join(path.resolve(cfg.inputDir), safeName(file));
    if (!fs.existsSync(src)) throw new ApiError(404, `输入图不存在：${file}`);
    const detail = cfg.promptMode === 'codex' ? await askCodex({ imagePath: src }) : '';
    return {
      image: file,
      detail,
      prompt: buildPrompt({ template: cfg.promptTemplate, subject: cfg.subject, ratio: cfg.ratio, detail }),
    };
  },

  /** 停止当前任务（当前项处理完后退出，可用 resume 续跑） */
  async 'POST /api/tasks/stop'() {
    return stopTask();
  },

  /** 暂停当前任务：当前这一项跑完就停，不打断豆包/Codex 中途；再点「继续」恢复 */
  async 'POST /api/tasks/pause'() {
    return pauseTask();
  },

  /** 从暂停恢复 */
  async 'POST /api/tasks/continue'() {
    return continueTask();
  },

  /**
   * 运行中插队：批次还没跑完时，把指定项排到「下一张」（不必等整批结束）。
   * 没有运行中的任务时返回 queued:false，调用方降级为正常 startTask / resume。
   */
  async 'POST /api/tasks/requeue'(url, params, body) {
    const items = Array.isArray(body.items) ? body.items : [];
    const r = requeueTask({ items, options: body.options ?? null, front: body.front !== false });
    return r;
  },

  /** 最近任务（含 failed/remaining，供前端判断能否续跑） */
  async 'GET /api/tasks/jobs'(url) {
    return {
      items: listTaskJobs({
        limit: url.searchParams.get('limit') ?? 20,
        taskType: url.searchParams.get('taskType') || null,
      }),
    };
  },

  /** 任务日志 / 失败清单（可按 batchId 或 taskType 过滤） */
  async 'GET /api/tasks/log'(url) {
    const p = url.searchParams;
    return {
      items: listTaskLog({
        limit: p.get('limit') ?? 200,
        onlyFailed: p.get('onlyFailed') === '1',
        batchId: p.get('batchId') || null,
        taskType: p.get('taskType') || null,
      }),
    };
  },

  /** 启动任意已注册任务；items 支持 [{key,label,payload}]，也支持 {productIds:[...]} 简化写法 */
  async 'POST /api/tasks/:type/start'(url, params, body) {
    if (syncState.running) {
      throw new ApiError(409, '正在同步 Temu，请等同步结束再启动任务：两者同时请求 Temu 容易触发限流');
    }
    const items = Array.isArray(body.items) && body.items.length
      ? body.items
      : (Array.isArray(body.productIds) ? body.productIds.map((id) => ({ key: id, label: String(id), payload: { productId: Number(id) } })) : []);
    const r = await startTask({
      taskId: params.type,
      getClient: () => buildClient(),
      items,
      options: body.options ?? {},
      dryRun: body.dryRun !== false,
      confirm: body.confirm,
      batchSize: body.batchSize,
    });
    if (!r.started) throw new ApiError(409, r.reason);
    return r;
  },

  /** 续跑任意任务 */
  async 'POST /api/tasks/resume'(url, params, body) {
    if (!body.batchId) throw new ApiError(400, 'batchId 必填');
    const r = await resumeTask({
      batchId: body.batchId,
      mode: body.mode === 'remaining' ? 'remaining' : 'failed',
      confirm: body.confirm,
      getClient: () => buildClient(),
    });
    if (!r.started) throw new ApiError(409, r.reason);
    return r;
  },

  /** 批量下架：可选演练（默认 dryRun=true，绝不真下架） */
  async 'POST /api/products/offline/batch'(url, params, body) {
    const r = await startOfflineTask({
      getClient: () => buildClient(),
      productIds: body.productIds,
      offSaleType: body.offSaleType ?? OFFLINE_REASONS[0].value,
      reason: body.reason ?? '',
      batchSize: body.batchSize ?? 20,
      dryRun: body.dryRun !== false, // 只有显式 false 才是真下架
      confirm: body.confirm,
    });
    if (!r.started) throw new ApiError(409, r.reason);
    return { ...r, realDelistMax: REAL_DELIST_MAX };
  },

  /** 最近任务（判断能否续跑） */
  async 'GET /api/products/offline/jobs'(url) {
    return { items: listOfflineJobs({ limit: url.searchParams.get('limit') ?? 20 }) };
  },

  /** 续跑：mode=failed 只重试失败项，mode=remaining 继续整个未完成任务 */
  async 'POST /api/products/offline/resume'(url, params, body) {
    if (!body.batchId) throw new ApiError(400, 'batchId 必填');
    const r = await resumeOfflineTask({
      getClient: () => buildClient(),
      batchId: body.batchId,
      mode: body.mode === 'remaining' ? 'remaining' : 'failed',
      confirm: body.confirm,
    });
    if (!r.started) throw new ApiError(409, r.reason);
    return r;
  },

  /** 批量下架进度 */
  async 'GET /api/products/offline/status'() {
    return {
      status: getOfflineStatus(),
      reasons: OFFLINE_REASONS,
      confirmToken: CONFIRM_TOKEN,
      realDelistMax: REAL_DELIST_MAX,
    };
  },

  /** 停止批量下架（当前商品处理完后退出） */
  async 'POST /api/products/offline/stop'() {
    return stopOfflineTask();
  },

  /** 批量下架日志 / 失败清单 */
  async 'GET /api/products/offline/log'(url) {
    return {
      items: listOfflineLog({
        limit: url.searchParams.get('limit') ?? 200,
        onlyFailed: url.searchParams.get('onlyFailed') === '1',
      }),
    };
  },

  /** 手动同步 Temu 商品（在售状态四档 + 图 + 申报价 + 类目） */
  async 'POST /api/products/sync'(url, params, body) {
    // 同步与批量任务都打 Temu 接口，同时跑很容易触发限流（40002），所以互斥
    if (getTaskStatus().running) {
      throw new ApiError(409, `有任务在跑（${getTaskStatus().taskLabel ?? ''}），请等它结束再同步：两者同时请求 Temu 容易触发限流`);
    }
    if (syncState.running) {
      const p = syncState.progress;
      throw new ApiError(409, `同步已在运行${p ? `（${p.label} ${p.done}/${p.total}）` : ''}，请等它跑完`);
    }

    const buckets = Array.isArray(body.buckets) && body.buckets.length
      ? body.buckets.map(Number)
      : SALE_STATUS_VALUES;
    const bad = buckets.filter((b) => !SALE_STATUS_VALUES.includes(b));
    if (bad.length) throw new ApiError(400, `非法档位: ${bad.join(', ')}（只能是 ${SALE_STATUS_VALUES.join('/')}）`);

    syncState.running = true;
    syncState.startedAt = new Date().toISOString();
    syncState.progress = null;
    syncState.lastResult = null;
    syncState.error = null;

    // 后台跑：长任务不能挂在 HTTP 请求上。用独立客户端，不干扰列表页共用的会话缓存。
    (async () => {
      try {
        const client = await buildClient();
        const summary = await runSync({
          client,
          buckets,
          onProgress: (p) => { syncState.progress = { ...p, at: Date.now() }; },
        });
        syncState.lastResult = {
          counts: summary.counts,
          received: summary.received,
          written: summary.written,
          staleMarked: summary.staleMarked,
          elapsedMs: summary.elapsedMs,
          finishedAt: new Date().toISOString(),
        };
      } catch (e) {
        syncState.error = e.message;
        console.error('[sync] 失败:', e.message);
      } finally {
        syncState.running = false;
        syncState.progress = null;
      }
    })();

    return { started: true, buckets, note: `已开始同步 ${buckets.length} 个档位（在售档约 1 分钟，四档约 3 分钟）；用 GET /api/products/sync/status 查进度` };
  },

  /** 手动同步进度 */
  async 'GET /api/products/sync/status'() {
    return {
      running: syncState.running,
      startedAt: syncState.startedAt,
      progress: syncState.progress,
      lastResult: syncState.lastResult,
      error: syncState.error,
      lastSync: productStats().lastSync,
    };
  },

  /** 商品详情 */
  async 'GET /api/products/:id'(url, params) {
    const detail = await withAuth((client) =>
      client.globalReq('/visage-agent-seller/product/query', {
        productId: Number(params.id),
      }),
    );
    // 逐 SKU 的「已生效/已作废」：平台详情接口**不返回** priceReviewStatus，只能由本地同步成果按 skuId 补上。
    // 空对象 = 该 SPU 还没同步过状态（前端显「未同步」，不猜）；旧客户端忽略这个新字段即可。
    return { ...detail, skuReview: getSkuReviewMap(params.id) };
  },

  /** 商品下架（按 SPU/productId） ⭐ */
  async 'POST /api/products/:id/offline'(url, params, body) {
    const productId = Number(params.id);
    if (!Number.isFinite(productId) || productId <= 0) throw new ApiError(400, 'productId 无效');

    const reason = body.reason ? String(body.reason) : '无';

    return withAuth(async (client) => {
      // 不传 skcIds 时，自动把该 SPU 下的全部 SKC 一起下架
      const skcRows = await client.skcsByProductId(productId);
      if (!skcRows.length) throw new ApiError(404, `未找到 SPU ${productId} 下的 SKC`);

      const skcIds = Array.isArray(body.skcIds) && body.skcIds.length
        ? body.skcIds.map(Number)
        : skcRows.map((r) => Number(r.productSkcId));

      const foreign = skcIds.filter((id) => !skcRows.some((r) => Number(r.productSkcId) === id));
      if (foreign.length) throw new ApiError(400, `SKC 不属于该 SPU: ${foreign.join(', ')}`);

      const { results, allOk } = await client.offlineProducts({ productId, skcIds, reason });

      // 下架后用 Temu 的权威值回写本地状态，刷新「在售/已下架」筛选
      let removeStatus = null;
      if (allOk) {
        const fresh = await client.skcsByProductId(productId);
        const v = fresh.map((r) => r.removeStatus).find((x) => x != null);
        if (v != null && setRemoveStatus(productId, v)) removeStatus = v;
      }

      return { productId, skcIds, allOk, results, removeStatus };
    });
  },

  /** 类目模板 */
  async 'GET /api/categories/:catId'(url, params) {
    return withAuth(async (client) => {
      const t = await client.globalReq('/anniston-agent-seller/category/template/query', {
        catId: Number(params.catId),
      });
      return {
        templateId: t.templateId,
        properties: (t.properties ?? []).map((p) => ({
          pid: p.pid,
          name: p.name,
          values: (p.values ?? []).map((v) => ({ vid: v.vid, value: v.value })),
        })),
      };
    });
  },

  /** 创建草稿 */
  async 'POST /api/drafts'(url, params, body) {
    const catId = Number(body.catId);
    if (!catId) throw new ApiError(400, 'catId 必填');
    return withAuth(async (client) => {
      const draftId = await client.draftAdd(catId);
      return { productDraftId: draftId };
    });
  },

  /** ── 采集商品库 ─────────────────────────── */

  /**
   * 采集库列表。
   * 筛选解析收敛到 collectFiltersFromQuery（与导出一份口径）；T2 新增 goodsId / extcode /
   *   groupId / infringementStatus / firstSeenStart|firstSeenEnd；校验失败 → 400 + 具体原因。
   */
  async 'GET /api/collect'(url) {
    const page = runQueryGoods(collectFiltersFromQuery(url.searchParams));
    // W2 加法：每个 item 多带一个**新字段** `publishState`（合并后的发布状态，规则见上方优先级注释）。
    //   既有字段一个不改、语义一字不动（老调用方不受影响）；`withPublishState=0` 可显式关掉。
    if (url.searchParams.get('withPublishState') === '0') return page;
    const { states } = collectPublishStatesFor(page.items.map((it) => it.goodsId));
    // 模板名：ID → 名字那一跳（mapCollectedRow 早就有 refTemplateId，但 UI 显示不了名字）。
    // 映射来自 collect_templates 表（十几行、走主键），比扫 detail_json 便宜几个数量级。
    // 取不到名字就留 null，前端回落显示裸 ID —— 不显示一个空标签，也不编一个名字。
    const tplNames = collectTemplateNameMap();
    return {
      ...page,
      items: page.items.map((it) => ({
        ...it,
        publishState: states[String(it.goodsId)] ?? null,
        refTemplateName: it.refTemplateId ? (tplNames[String(it.refTemplateId)] ?? null) : null,
      })),
    };
  },

  /**
   * 商品模板列表（采集页「商品模板管理」；对齐竞品：ID / 名称 / 类目筛选）。
   *
   * 真相源是 `collect_templates` 表（可 CRUD），**不是**从采集数据聚合 ——
   * 竞品那张表有新增/编辑/删除/创建时间，聚合做不出这些。首次建表时会一次性把
   * 采集数据里已存在的模板灌进去（db.mjs 的 seedCollectTemplates），此后与采集数据无关。
   *
   * 每项带两个计数，语义不同，别混：
   *   `goodsCount` 采集数据里引用该模板的项数（模板有多常用）
   *   `boundCount` `ref_template_id` 绑成它的项数（人改绑后变）
   */
  async 'GET /api/collect/templates'(url) {
    const p = url.searchParams;
    return {
      ok: true,
      templates: listCollectTemplates({
        id: p.get('id') || undefined,
        name: p.get('name') || undefined,
        catName: p.get('catName') || undefined,
      }),
      nameMap: collectTemplateNameMap(),
    };
  },

  /**
   * 新增商品模板。
   *
   * `id` **可缺省**（竞品创建表单没有 ID 输入栏）：缺省时后端分配 `MAX(id)+1`。
   * 显式传 id 仍可用（导入 / 修数据），重复 → 409 `TEMPLATE_ID_TAKEN`；
   * 名称空 / 超 64 → 400 且整条拒绝。
   *
   * 「引用商品」两栏（shopMallId / shopProductId）可选：竞品创建时要选店铺+商品，
   * 我们只把它作为**快照**存下来（shopProductId 进 shop_product_id 列，发布时要用它查商品详情），
   * 不做存在性校验（那要连 Temu）。
   */
  async 'POST /api/collect/templates/create'(_url, _params, body) {
    return withDbErrors(() => ({ ok: true, template: createCollectTemplate(body ?? {}) }));
  },

  /**
   * 创建商品模板弹窗的下拉数据源：店铺列表 + 商品列表。
   * 两者都来自本地库（account_mall / 采集数据里的 product_template.data.products），**不联网**。
   */
  async 'GET /api/collect/template-options'() {
    return withDbErrors(() => ({
      ok: true,
      shops: listCollectShops(),
      products: listCollectProducts(),
    }));
  },

  /**
   * 改商品模板。**ID 不可改**（它是 ref_template_id 的绑定键，改了会让引用全变悬空）。
   * id 不存在 → 404；没有可改字段 → 400。
   */
  async 'POST /api/collect/templates/update'(_url, _params, body) {
    return withDbErrors(() => {
      const r = updateCollectTemplate(body?.id, body ?? {});
      if (r.updated === 0) throw new ApiError(404, '商品模板不存在：' + JSON.stringify(body?.id));
      return { ok: true, ...r };
    });
  },

  /**
   * 批量删除商品模板，并把仍引用它的采集项解绑（ref_template_id = NULL，同一事务）。
   *
   * `deleted === 0` → 404（与 groups/delete 同口径）：删不存在的 ID 是 no-op，
   * 报成功会让人以为删掉了。批量传多个 id 时把 deleted / unbound 如实回给前端，
   * 文案用真实值而不是「已删除 N 个」。
   */
  async 'POST /api/collect/templates/delete'(_url, _params, body) {
    const r = withDbErrors(() => deleteCollectTemplates(body?.ids));
    if (r.deleted === 0) throw new ApiError(404, '商品模板不存在：' + JSON.stringify(body?.ids));
    return { ok: true, ...r };
  },

  /**
   * 设/清某张图的反推品类（页面行内下拉）。
   * body `{name, category}`；`category` 传 null / '' / '自动' = 清除覆盖，回到自动识别。
   * 只认「品类反推提示词」里已配的品类 —— 手输新名字会造出没有 instruction 的空品类。
   */
  async 'POST /api/cutout/category'(url, params, body) {
    try {
      return { ok: true, ...saveCategory(body?.name, body?.category ?? null) };
    } catch (e) {
      throw new ApiError(400, String(e?.message ?? e));
    }
  },

  /** 采集库统计 */
  async 'GET /api/collect/stats'() {
    return { stats: goodsStats(), keywords: goodsKeywords() };
  },

  /* ── 采集箱：分组 CRUD（T2）────────────────────── */

  /** 分组列表（只读；带每组商品数，UI 直接画下拉，不必遍历全表） */
  async 'GET /api/collect/groups'() {
    return withDbErrors(() => ({ ok: true, groups: listCollectGroups() }));
  },

  /** 新建分组。重名 → 409（GROUP_NAME_TAKEN）；空名/超长 → 400；绝不静默返回旧行 */
  async 'POST /api/collect/groups'(_url, _params, body) {
    return withDbErrors(() => ({ ok: true, group: createCollectGroup(body.name) }));
  },

  /** 重命名分组（不改 create_time）。id 不存在 → 404；重名 → 409 */
  async 'POST /api/collect/groups/rename'(_url, _params, body) {
    return withDbErrors(() => {
      const r = renameCollectGroup(body.id, body.name);
      if (r.updated === 0) throw new ApiError(404, '分组不存在：' + JSON.stringify(body.id));
      return { ok: true, ...r };
    });
  },

  /**
   * 删除分组（**引用处理策略 = 级联解绑**）。
   *
   * 同一事务里先把仍挂在该组的行的 `group_id` 置 NULL，再删分组行；返回值 `unbound` 显式记账。
   * 为什么不选「阻断式删除」：`group_id` 无外键（保持可空列 / 无 FK 的轻量口径），
   *   阻断会把「删组」变成 UI 上必须两步走的交互；而解绑并不丢商品数据（只丢“属于哪组”这一项），
   *   且删除与解绑都发生在同一个事务里（要么都成、要么都不成）。
   * **绝不静默丢数据**：`unbound` 计数随响应返回，前端可提示「已解绑 N 个商品」；
   *   商品行本身、其它列、detail_json 一字不动。id 不存在 → 404。
   */
  async 'POST /api/collect/groups/delete'(_url, _params, body) {
    return withDbErrors(() => {
      const r = deleteCollectGroup(body.id);
      if (r.deleted === 0) throw new ApiError(404, '分组不存在：' + JSON.stringify(body.id));
      return { ok: true, ...r };
    });
  },

  /** 批量设置/清除分组（`groupId: null` ⇒ 解绑）。悬空 groupId → 404；`missing` = 传了但不存在的行数 */
  async 'POST /api/collect/groups/assign'(_url, _params, body) {
    const goodsIds = Array.isArray(body.goodsIds) ? body.goodsIds.map(String).filter(Boolean) : [];
    if (!goodsIds.length) throw new ApiError(400, 'goodsIds 不能为空');
    return withDbErrors(() => {
      const r = assignGoodsGroup(goodsIds, body.groupId ?? null);
      return { ok: true, ...r, missing: r.goodsIds.length - r.updated };
    });
  },

  /**
   * 发布状态（只读聚合 task_log）。
   * 白名单 taskType（默认 publishFromCollect，其他值 400）→ `listTaskLog` 取行 → `publishStatesFromLog` 折叠。
   * 只回「有日志记录的 goodsId」；缺失即「待发布」（由前端本地计算，不 join 采集库全表）。
   * 不碰 Temu、不写库，天然落在既有 `X-API-Token + 127.0.0.1 + CORS 白名单` 链内。
   */
  async 'GET /api/collect/publish-status'(url) {
    const taskType = url.searchParams.get('taskType') ?? PUBLISH_TASK_TYPE;
    if (taskType !== PUBLISH_TASK_TYPE) throw new ApiError(400, '未支持的 taskType：' + taskType);
    const limit = Math.min(2000, Number(url.searchParams.get('limit') ?? 2000));
    // PERF-001：折叠下推到 SQL（每 item_key 只取最新一行、只选必要列），不再 SELECT * 全量读 2000 行 + JS 折叠。
    const rows = listTaskLog({ taskType, limit, latestPerItem: true });
    return publishStatesFromLog(rows, { taskType });
  },

  /* ── 「已发布」人工确认（W2）──────────────────────────────────────
   * 背景：竞品的模型是「工具只建草稿 → 人在平台点发布 → 回工具人工确认（带可选 Temu 商品 ID）」。
   *   D3 口径修订后：**自动路径禁写「已发布」**（行内成功态仍逐字「已建草稿（draft，待人类授权真发布）」），
   *   只有本组路由（人工动作）能把一行标成「已发布」。
   * 共性：① 全部落在既有 `X-API-Token + 127.0.0.1 + CORS 白名单` 链内（不新增免鉴权旁路）；
   *       ② 写只发生在 `collect_publish_state`（**新表**，collected_goods 一个字节都不动）；
   *       ③ 非法入参显式报错（400/404 + 具体原因），绝不静默；④ 真写前由 db.mjs 打 `[write-manifest]`；
   *       ⑤ 返回体带**合并后**的 `publishState`，UI 无需二次拉列表。
   */

  /**
   * 标记「已发布」（**人工确认**；本工具唯一的「已发布」写入口）。
   *
   * body（全部可选，白名单）：`{temuProductId, mallId, note}` —— state 固定 `published`、source 固定 `confirm`，
   *   不接受外部传入（传了就 400，不静默忽略）；多余字段一律 400 并列出允许的字段名。
   * 幂等：同一 goodsId 重复确认是**更新同一条**（PRIMARY KEY upsert），不堆行。
   * 失败路径：goodsId 在采集库不存在 → 404（不写悬空记录）；空 goodsId / 类型或长度非法 → 400 + 具体原因。
   */
  async 'POST /api/collect/goods/:goodsId/confirm-published'(_url, params, body) {
    const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const extra = Object.keys(payload).filter((k) => !CONFIRM_PUBLISHED_FIELDS.includes(k));
    if (extra.length) {
      throw new ApiError(400, '不支持的字段：' + extra.join(',') + '（只接受 ' + CONFIRM_PUBLISHED_FIELDS.join(' / ')
        + '）；state / source 由服务端固定为 published / confirm，不接受外部传入');
    }
    const record = withDbErrors(() => upsertCollectPublishState({
      goodsId: params.goodsId,
      state: 'published',
      source: 'confirm',
      mallId: payload.mallId ?? null,
      temuProductId: payload.temuProductId ?? null,
      note: payload.note ?? null,
    }));
    return { ok: true, record, publishState: mergedPublishStateOf(record.goodsId) };
  },

  /**
   * 撤销「已发布」（人工确认的反向动作）。
   *
   * **只删 `source='confirm'` 的那一条**：W3 从竞品迁移的 `source='imported'` 种子不受影响
   *   （撤销人工确认后，合并状态自然回落到 task_log 派生态 / 导入种子 / 待发布）。
   * 无可撤销记录 → 404（不静默返回成功）；空 goodsId → 400。
   */
  async 'POST /api/collect/goods/:goodsId/unconfirm-published'(_url, params) {
    const r = withDbErrors(() => deleteCollectPublishState(params.goodsId, { source: 'confirm' }));
    if (r.deleted === 0) throw new ApiError(404, '该商品没有人工确认的「已发布」记录（无可撤销）：' + r.goodsId);
    return { ok: true, ...r, publishState: mergedPublishStateOf(r.goodsId) };
  },

  /**
   * 批量读「合并后的发布状态」（W4 前端列 / 「已发布」页签的读出口）。
   *
   * query：`goodsIds`（逗号分隔；**省略 ⇒ 任何有记录或有日志的 goodsId 全集**）、
   *   `taskType`（白名单，仅 `publishFromCollect`）、`state`（按**合并后**的态过滤，非法 → 400）、
   *   `limit`（≤2000）。
   * 返回 `{ok, taskType, priority, states:{goodsId:{state,origin,…}}, counts, total}`：
   *   · `state` ∈ `MERGED_PUBLISH_STATES`（`pending/published/dry_run/drafted/failed/skipped`）
   *   · `origin` ∈ `priority`（该行状态来自哪一层，便于 UI 解释「为何人工态压住了日志失败态」）
   * 只读路由：不写库、不碰 Temu，天然落在既有鉴权链内。
   */
  async 'GET /api/collect/publish-states'(url) {
    const p = url.searchParams;
    const taskType = p.get('taskType') ?? PUBLISH_TASK_TYPE;
    if (taskType !== PUBLISH_TASK_TYPE) throw new ApiError(400, '未支持的 taskType：' + taskType);
    const raw = p.get('goodsIds');
    // 显式给了非空串但解析后为空（如 `goodsIds=,`）⇒ 400：不能静默当成「全集」（那会把一个调用方 bug 变成大响应）
    let goodsIds = null;
    if (raw != null && raw.trim() !== '') {
      goodsIds = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (!goodsIds.length) throw new ApiError(400, 'goodsIds 为空（要么不传该参数，要么给至少 1 个 id）：' + JSON.stringify(raw));
    }
    const limit = Math.min(2000, Number(p.get('limit') ?? 2000) || 2000);
    const stateFilter = p.get('state');
    if (stateFilter != null && stateFilter !== '' && !MERGED_PUBLISH_STATES.includes(stateFilter)) {
      throw new ApiError(400, '未支持的 state：' + stateFilter + '（需 ' + MERGED_PUBLISH_STATES.join(' / ') + '）');
    }
    let merged = collectPublishStatesFor(goodsIds, { limit });
    // `state` 过滤（W2）：按**合并后**的态筛 id 集 —— 「已发布 / 发布失败」页签就是 `?state=published|failed`。
    // 过滤后 counts/total 一并重算（不允许出现「states 里没有但 counts 里有」的不一致读数）。
    if (stateFilter) {
      const states = {};
      for (const [id, e] of Object.entries(merged.states)) if (e.state === stateFilter) states[id] = e;
      merged = { states, counts: countMergedStates(states), total: Object.keys(states).length };
    }
    return {
      ok: true,
      taskType,
      priority: PUBLISH_MERGE_PRIORITY,
      mergedStates: MERGED_PUBLISH_STATES,
      recordStates: PUBLISH_RECORD_STATES,
      recordSources: PUBLISH_RECORD_SOURCES,
      states: merged.states,
      counts: merged.counts,
      total: merged.total,
    };
  },

  /** 导入采集结果（从浏览器桥直接推送）
   *  详情门禁（R-03/R-11）：只有通过写库前自检的 detail 才允许写 detail_json；
   *  任何一条不合格即整批 400 —— throw 发生在 upsertGoods 之前，故不产生任何行级写入。
   *  写入清单（Session 硬约束）：每次真写 detail_json 前把将写入的每条逐条打印，不静默。
   *  实现：门禁 / 打印 / 写库收敛到内部分函数 commitCollectItems（与本文件下方 import-raw 共用）。 */
  async 'POST /api/collect/import'(url, params, body) {
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) {
      // 空结果 → 可能是风控
      if (body.banned || body.pageSn === 10009) markBanned();
      throw new ApiError(400, 'items 不能为空（可能是页码异常或被风控）');
    }
    return commitCollectItems(items);
  },

  /**
   * 导入扩展桥回传的「原始页面数据」（自有采集插件 → 本机前端 → 本路由）。
   *
   * 为什么新路由：扩展**不持令牌、不直连后端**（后端只放行 5173/4173 且写路由要 X-API-Token），
   *   所以由前端采集页把扩展回传的原始 store 原样 POST 到这里，由服务端 buildDetail() 规范化。
   * 入参 {items:[{goodsId, store|rawStore, readFrom, waitedMs, url}]}。
   * 逐条：① detailExtract.buildDetail(collected, {goodsId, url}) 规范化成 envelope
   *       ② 取回既有行，按 mergeImportRawItem 逐字段合并
   *       ③ 复用 commitCollectItems 的「门禁 → [write-manifest] → 写库」（与 import 同一份门禁）
   * 失败路径：显式 ApiError + message 带 fetchStatus=<值>，绝不静默；空壳（429/parse_error/partial）
   *   一律被门禁拒绝，不会把空壳当真详情落库。
   * 安全：本路由天然落在既有 `X-API-Token + 127.0.0.1 + CORS 白名单` 链内，不新增免鉴权旁路。
   *
   * ⚠️ 本路由**只供详情回传**：基础 12 列字段对**已有行**采用「只补空、不清空」语义 ——
   *   title/en_title/image/mall_id/url 仅在回传值非空时才覆盖，空值保留库内旧值；
   *   price/sales/tags/keyword 本路由**不产出**，已有行一律原样保留（新行才落 null/0/[]/''）。
   *   背景：扩展重采只回传详情 envelope，若按 upsertGoods 的无条件覆盖语义原样透传，
   *   会把既有行的 price/sales/tags/keyword 静默清成 null/0/[]/''（数据丢失 bug）。
   */
  async 'POST /api/collect/import-raw'(url, params, body) {
    const raws = Array.isArray(body.items) ? body.items : [];
    if (!raws.length) throw new ApiError(400, 'items 不能为空');
    // ── 幂等预检（在 buildDetail 之前）────────────────────────────
    // 「已在采集箱的就不再采」：全部 goodsId 都已存在 → 直接早退，**不写清单、不写库**，
    // 回 200 { ok:true, skipped:true, reason:'already_exists', failProducts:[…] }。
    // 两层语义分离（2026-11-22 竞品对齐后）：
    //   · HTTP 层 = 成功（200，非 4xx，也**不记进失败列表**）—— 这条没变；
    //   · 呈现层 = 失败态（红 error、不自动消失、带商品标识）—— 按用户要求对齐竞品。
    // 既省掉一次无意义的 buildDetail，又兼底并发竞态（预检说不存在、但 import-raw 时已被别的
    // 入口写入）；因早退在 merge / upsert / updateGoodsDetail 之前，行数与 detail_json 均不变。
    // 注：既有行的 mergeImportRawItem「只补空、不清空」逻辑**保留**（下方仍用），作兼容与兼底。
    const existingIds = [...new Set(raws
      .map((it) => String(it && it.goodsId != null ? it.goodsId : ''))
      .filter((id) => id && goodsExists(id)))];
    if (existingIds.length && existingIds.length === raws.length) {
      // 竞品对齐（用户 2026-11-22 要求）：重复项以 failProducts 形状回报，逐条带
      // product_name + error；HTTP 层仍是 200 成功语义（不是 4xx），但**呈现层按失败态**
      // （红 error、不自动消失）—— 竞品 content.js 即
      //   failProducts.map(e => e.product_name + ': ' + e.error) → s(msg,'error',0)
      // 只做加法：既有 ok/skipped/reason/goodsId/skippedCount 全部保留，不破坏现有消费者。
      const baseMap = findCollectedBaseByIds(existingIds);
      const failProducts = existingIds.map((id) => ({
        product_name: baseMap.get(id)?.title || id,
        error: ALREADY_IN_BOX_ERROR,
        goodsId: id,
      }));
      console.log('[import-raw] 已存在，跳过（幂等；不写清单、不写库）goodsId=' + existingIds.join(',') + ' count=' + existingIds.length);
      return {
        ok: true, skipped: true, reason: 'already_exists',
        goodsId: existingIds[0], skippedCount: existingIds.length,
        product_title: failProducts[0].product_name,
        error: ALREADY_IN_BOX_ERROR,
        failProducts,
      };
    }
    const missing = [];
    const prepared = [];
    for (const it of raws) {
      const goodsId = String(it && it.goodsId != null ? it.goodsId : '');
      if (!goodsId) { missing.push('(缺 goodsId)'); continue; }
      const targetUrl = (it && it.url) || null;
      const collected = {
        store: (it && it.store) || null,
        rawStore: (it && it.rawStore) || null,
        readFrom: (it && it.readFrom) || 'initial_props_store',
        waitedMs: it && it.waitedMs,
        url: targetUrl,
      };
      const env = detailExtract.buildDetail(collected, { goodsId, url: targetUrl }).envelope;
      const firstBanner = (env.carousel && Array.isArray(env.carousel.bannerList) && env.carousel.bannerList[0]) || null;
      prepared.push({
        goodsId,
        url: targetUrl,
        // 12 列基础字段从 envelope 派生；是否覆盖既有行由 mergeImportRawItem 决定（只补空、不清空）
        newTitle: (env.identity && env.identity.title) || (it && it.title) || '',
        newEnTitle: (env.identity && env.identity.titleEn) || '',
        newImage: (firstBanner && firstBanner.url) || '',
        newMallId: (env.identity && env.identity.mallId) || '',
        detail: env,
      });
    }
    if (missing.length) {
      throw new ApiError(400, '拒绝写入：' + missing.length + ' 条缺少 goodsId');
    }
    // 单次主键 IN 批量取回既有行（ARCH-003：读入口收敛到 db.mjs），再逐字段合并
    const baseMap = findCollectedBaseByIds(prepared.map((p) => p.goodsId));
    const items = prepared.map((p) => mergeImportRawItem(p, baseMap.get(p.goodsId)));
    return commitCollectItems(items);
  },

  /** 详情下发：按 goodsIds 取 url + 下发详情提取脚本（服务端只下发代码字符串，人工在浏览器执行后回传 import） */
  async 'POST /api/collect/detail/prepare'(url, params, body) {
    const goodsIds = Array.isArray(body.goodsIds) ? body.goodsIds.map(String).filter(Boolean) : [];
    if (!goodsIds.length) throw new ApiError(400, 'goodsIds 不能为空');
    // PERF-002：单次主键 IN 批量查询建 goods_id→url Map（取代 N 次 queryGoods 全表扫 + 最多 N×500 行物化）
    const urlMap = findGoodsUrlsByIds(goodsIds);
    const found = goodsIds.map((goodsId) => ({
      goodsId,
      url: urlMap.get(goodsId) ?? null,
      found: urlMap.has(goodsId),
    }));
    const targets = found.filter((x) => x.found).map((x) => ({ goodsId: x.goodsId, url: x.url }));
    const missing = found.filter((x) => !x.found).map((x) => x.goodsId);
    console.log('[detail-prepare] 下发详情提取脚本 goodsIds=' + goodsIds.join(',') + ' count=' + goodsIds.length + ' missing=' + missing.length);
    return { ok: missing.length === 0, goodsIds, targets, missing, schema: DETAIL_SCHEMA, extractCode: EXTRACT_DETAIL };
  },

  /**
   * 采集箱存在性查询（只读、幂等）：扩展点击「采集」前的**先判后采**预检。
   *
   * 语义：**已存在也是成功**——命中即在**页面提取之前**跳过采集（不注入提取脚本、不发采集请求、
   *   不写库），省掉 inject + 最多 15s 轮询 + 一次无意义的平台请求；HTTP 200 { exists:true }，
   *   **不是** 400、**不是**失败（扩展据此走中性提示，而非红色失败）。
   * 为什么收敛成独立只读路由：把「已存在→跳过」的判定前移到扩展侧；判定只读 collected_goods
   *   主键（db.mjs 的 goodsExists，ARCH-003），不碰 Temu、不写库。
   * 安全：天然落在既有 `X-API-Token + 127.0.0.1 + CORS 白名单` 链内，不新增免鉴权旁路。
   */
  async 'GET /api/collect/goods/:goodsId/exists'(url, params) {
    const goodsId = String(params.goodsId ?? '').trim();
    if (!goodsId) throw new ApiError(400, 'goodsId 不能为空');
    return { goodsId, exists: goodsExists(goodsId) };
  },

  /** 采集商品详情（只读；detail_json 只在 import 门禁（fetchStatus==='ok'）通过时才有值） */
  async 'GET /api/collect/goods/:goodsId/detail'(url, params) {
    const goodsId = String(params.goodsId);
    const row = getGoodsDetail(goodsId);
    if (row === null) throw new ApiError(404, '采集库没有该商品：' + goodsId);
    if (row.detail == null) throw new ApiError(404, '该商品未采集详情（detail_json 为空）：' + goodsId);
    return {
      goodsId: row.goodsId,
      fetchStatus: row.detail.fetchStatus ?? null,
      detailBytes: row.detailBytes,
      detail: row.detail,
    };
  },

  /* ── 采集箱：轮播图编辑（批量编辑 → 轮播图页签）───────────────
   * 读/写都是 detail_json.carousel 里的东西，不走行级列白名单（那是给 title/price 那套用的）——
   * 校验、留底、上限全在 server/collect-carousel.mjs 里，这里只做转发。
   * 写入口只有这一条，且它**只能改 carousel.bannerList + 三个自述键**（模块里写死了）。 */

  /** 轮播图读出口（面板数据源；含「是否人工编辑过 / 原始还剩几张」） */
  async 'GET /api/collect/goods/:goodsId/carousel'(url, params) {
    return readCarousel(params.goodsId);
  },

  /** 轮播图写回（整表覆盖：提交的就是编辑后的完整顺序；第一张 = 平台主图） */
  async 'POST /api/collect/goods/:goodsId/carousel'(url, params, body) {
    return { ok: true, ...writeCarousel(params.goodsId, body?.bannerList) };
  },

  /* ── 采集箱：行级写入（T2）────────────────────────
   * 共性：① 全部只改目标行（单行 UPDATE，WHERE goods_id = ?）；
   *       ② 写前由 db.mjs 打 [write-manifest]（可审计、不静默）；
   *       ③ 行不存在 → 404（updated === 0）；④ 成功后回最新整行 `row`（UI 无需二次拉列表）；
   *       ⑤ 自然落在既有 `X-API-Token + 127.0.0.1 + CORS 白名单` 链内（未新增免鉴权旁路）。
   */

  /** 行级绑定预发布店铺（写既有 `mall_id` 列；空串/null ⇒ 解绑） */
  async 'POST /api/collect/goods/:goodsId/mall'(_url, params, body) {
    return withDbErrors(() => {
      const r = bindGoodsMall(params.goodsId, body.mallId ?? null);
      if (r.updated === 0) throw new ApiError(404, '采集库没有该商品：' + r.goodsId);
      return { ok: true, ...r, row: getGoodsRowById(r.goodsId) };
    });
  },

  /**
   * 行级绑定商品模板（写 `ref_template_id`；空串/null ⇒ 解绑）。
   *
   * 返回体带回最新整行 + `refTemplateName`，与 mall / group 两条行级写路由同构 ——
   * 前端 `patchRow(r?.row)` 靠它就地刷新列表列；少了 row 绑定成功后列上还是旧值。
   * `refTemplateName` 也要一起给：`mapCollectedRow` 只有 refTemplateId，没有名字。
   */
  async 'POST /api/collect/goods/:goodsId/ref-template'(_url, params, body) {
    const out = withDbErrors(() => {
      const r = bindGoodsRefTemplate(params.goodsId, body.refTemplateId ?? null);
      if (r.updated === 0) throw new ApiError(404, '采集库没有该商品：' + r.goodsId);
      return r;
    });
    const row = getGoodsRowById(out.goodsId);
    const names = collectTemplateNameMap();
    return {
      ok: true,
      ...out,
      row: row ? { ...row, refTemplateName: row.refTemplateId ? (names[String(row.refTemplateId)] ?? null) : null } : null,
    };
  },

  /** 行级设置本地分组（`groupId: null` ⇒ 解绑；悬空 id → 404 GROUP_NOT_FOUND） */
  async 'POST /api/collect/goods/:goodsId/group'(_url, params, body) {
    return withDbErrors(() => {
      const r = assignGoodsGroup([params.goodsId], body.groupId ?? null);
      if (r.updated === 0) throw new ApiError(404, '采集库没有该商品：' + String(params.goodsId));
      return { ok: true, ...r, row: getGoodsRowById(String(params.goodsId)) };
    });
  },

  /**
   * 行级编辑（**白名单**：title / en_title / price / sales / tags / keyword）。
   *
   * body `{fields: {...}}`。白名单外的名字一律 400 且**带原因**：
   *   · `goods_id` / `first_seen` → 「主键不可改」/「首次采集时间不可改」
   *   · `mall_id` / `group_id` / `ref_template_id` / `infringement_status` → 指向各自专用路由
   *   · 其它未知名字 → 「未知字段」
   * 任何字段非法（类型/范围/长度）都是**整条请求 400**，不做「跳过坏字段写其余」（那就是静默部分写）。
   * 行不存在 → 404。`price` 以**分**为单位（整数）。
   */
  async 'POST /api/collect/goods/:goodsId/edit'(_url, params, body) {
    const fields = body && typeof body === 'object' ? (body.fields ?? null) : null;
    if (fields == null || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new ApiError(400, 'fields 必须是 JSON 对象（body 形如 {"fields":{"title":"…"}}）');
    }
    return withDbErrors(() => {
      const r = updateGoodsFields(params.goodsId, fields);
      if (r.updated === 0) throw new ApiError(404, '采集库没有该商品：' + r.goodsId);
      return { ok: true, ...r, editableFields: Object.keys(EDITABLE_GOODS_FIELDS) };
    });
  },

  /** 行级写侵权状态（写 `infringement_status`；null/空串 ⇒ 清空；非整数 → 400） */
  async 'POST /api/collect/goods/:goodsId/infringement'(_url, params, body) {
    return withDbErrors(() => {
      const r = setGoodsInfringementStatus(params.goodsId, body.status ?? null);
      if (r.updated === 0) throw new ApiError(404, '采集库没有该商品：' + r.goodsId);
      return { ok: true, ...r, row: getGoodsRowById(r.goodsId) };
    });
  },

  /** 采集：返回页面提取脚本（由调用方在浏览器执行后回传） */
  async 'POST /api/collect/prepare'(url, params, body) {
    const kws = Array.isArray(body.keywords) ? body.keywords.filter(Boolean) : [];
    if (!kws.length) throw new ApiError(400, 'keywords 不能为空');

    const t = checkThrottle();
    if (!t.allowed) {
      throw new ApiError(429, `采集受限：${t.reason}，请等待 ${Math.ceil((t.waitMs ?? 0) / 1000)} 秒`);
    }

    return {
      keywords: kws,
      urls: kws.map(k => `https://www.temu.com/search_result.html?search_key=${encodeURIComponent(k)}`),
      extractCode: `(() => {
  const rd = window.rawData;
  if (!rd || !rd.store) return { ok: false, error: 'rawData unavailable' };
  const s = rd.store;
  return {
    ok: true,
    searchKey: s.searchKey || '',
    items: (s.goodsList || []).map(({ data: g }) => ({
      goodsId: String(g.goodsId || ''),
      title: (g.title || '').replace(/\s+/g, ' ').trim(),
      enTitle: (g.pageAlt || '').replace(/\s+/g, ' ').trim(),
      image: g.thumbUrl || '',
      price: g.priceInfo && g.priceInfo.price != null ? g.priceInfo.price : null,
      sales: parseInt(g.salesNum || '0', 10) || 0,
      mallId: String(g.mallId || ''),
      url: g.seoLinkUrl ? 'https://www.temu.com' + g.seoLinkUrl : '',
      tags: (g.goodsTags || []).map(t => t.text).filter(Boolean),
    })).filter(x => x.goodsId),
  };
})()`,
    };
  },

  /** 导出 CSV（筛选项与列表**同一份解析**：collectFiltersFromQuery，避免导出结果与页面不一致） */
  async 'GET /api/collect/export'(url) {
    const p = url.searchParams;
    const base = collectFiltersFromQuery(p);
    const rows = [];
    let page = 1;
    while (true) {
      const r = runQueryGoods({
        ...base,
        page,
        size: 500, // 导出走大页，与列表的 100 上限无关
        sort: p.get('sort') || 'sales_desc', // 导出默认按销量降序（既有口径，未改）
      });
      rows.push(...r.items);
      if (rows.length >= r.total || !r.items.length || page > 100) break;
      page++;
    }

    const esc = (v) => {
      if (v == null) return '';
      let str = String(v);
      if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`; // 公式注入防护
      return /[",\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    };
    const priceStr = (c) => (c == null ? '' : (Number(c) / 100).toFixed(2));

    const header = ['goodsId','标题','英文标题','价格USD','销量','店铺ID','采集源','标签','链接'];
    const lines = [header.join(',')];
    for (const it of rows) {
      lines.push([
        esc(it.goodsId), esc(it.title), esc(it.enTitle), esc(priceStr(it.price)),
        esc(it.sales), esc(it.mallId), esc(it.keyword),
        esc((it.tags || []).join('|')), esc(it.url),
      ].join(','));
    }
    return { csv: lines.join('\n'), count: rows.length };
  },

  /** 采集库分析 */
  async 'GET /api/collect/analytics'() {
    return fullAnalytics();
  },

  /** 采集源列表 */
  async 'GET /api/collect/sources'() {
    return { sources: SOURCES.map(s => ({ id: s.id, name: s.name, type: s.type, url: s.url, expect: s.expect })) };
  },

  /** 取某个源的提取脚本 */
  async 'GET /api/collect/sources/:id/extract'(url, params) {
    const src = getSource(params.id);
    if (!src) throw new ApiError(404, '源不存在');
    return {
      id: src.id,
      name: src.name,
      url: buildUrl(src, url.searchParams.get('kw') ?? undefined),
      code: EXTRACT_ITEMS,
      expect: src.expect,
    };
  },

  /** 批量删除采集商品（只删本地库，不动 Temu） */
  async 'POST /api/collect/delete'(url, params, body) {
    if (!Array.isArray(body.goodsIds) || !body.goodsIds.length) {
      throw new ApiError(400, '缺少 goodsIds');
    }
    return deleteGoods(body.goodsIds);
  },

  /** 采集限流状态 */
  async 'GET /api/collect/throttle'() {
    return throttleStatus();
  },

  /** 手动解除冷却 */
  async 'POST /api/collect/throttle/clear'() {
    clearBan();
    return { ok: true };
  },

  /** 资质列表 */
  async 'GET /api/certificates'() {
    return withAuth((client) => client.globalReq('/mms/arbok/product_cert/query/list', {}));
  },

  // ── 代理 IP 池（IP 隔离）───────────────────────────────
  // 对应竞品「IP隔离」弹窗。双 tab：source=manual（自带代理）/ source=bit（比特IP）。
  // 设计说明与数据模型见 docs/research/PROXY-ISOLATION.md。

  /** 枚举与阈值（前端下拉/上限提示的唯一来源，不在前端再写一份） */
  async 'GET /api/proxy/meta'() {
    return {
      sources: PROXY_SOURCES,
      protocols: PROXY_PROTOCOLS,
      maxPerSubnet: MAX_PER_SUBNET,
      statuses: ['normal', 'expired', 'disabled'],
      // 待回填占位值下发给前端 —— 「回填」链接的可见性靠它判断，前端不重复写一份常量
      pendingHost: PENDING_HOST,
      // 国家选项由指纹模块提供 —— 时区/语言跟着它派生，前端不重复写一份
      countries: Object.entries(GEO_PROFILES).map(([code, g]) => ({ value: code, label: g.label })),
    };
  },

  /** 列表 + 统计 + 网段占用（一次拿全，避免前端连发三个请求） */
  async 'GET /api/proxy/list'(url) {
    const p = url.searchParams;
    const filters = {
      source: p.get('source') || undefined,
      status: p.get('status') || undefined,
      keyword: p.get('keyword') || undefined,
      mallId: p.get('mallId') || undefined,
      createdBy: p.get('createdBy') || undefined,
      country: p.get('country') || undefined,
      expireFrom: p.get('expireFrom') || undefined,
      expireTo: p.get('expireTo') || undefined,
      createdFrom: p.get('createdFrom') || undefined,
      createdTo: p.get('createdTo') || undefined,
    };
    return {
      ...listProxies({ ...filters, page: intParam(p, 'page', { def: 1 }), size: intParam(p, 'size', { def: 20 }) }),
      // stats 与列表**同一套筛选**（否则筛出空列表时标签还显示全池数字，看着像坏了）；
      // subnet / groups 保持全池 —— 它们表达的是分配上限与归属维度，本就该跨筛选成立。
      stats: proxyStats(filters),
      subnet: subnetUsage(),
      groups: groupUsage(),
    };
  },

  /** 单条 */
  async 'GET /api/proxy/:id'(url, params) {
    return getProxy(params.id);
  },

  /** 新增（截图的「添加IP」） */
  async 'POST /api/proxy/create'(url, params, body) {
    return createProxy({ ...body, createdBy: body.createdBy ?? 'local' });
  },

  /** 修改 */
  async 'POST /api/proxy/:id/update'(url, params, body) {
    return updateProxy(params.id, body);
  },

  /** 一键分配（自动解绑该店铺旧代理 + /24 网段防超限） */
  async 'POST /api/proxy/assign'(url, params, body) {
    if (!Array.isArray(body.ids) || !body.ids.length) throw new ApiError(400, '缺少 ids');
    if (!body.mallId) throw new ApiError(400, '缺少 mallId');
    return assignProxies(body.ids, body.mallId, { allowSubnetOverflow: !!body.allowSubnetOverflow });
  },

  /** 解绑 / 移回池 */
  async 'POST /api/proxy/unassign'(url, params, body) {
    if (!Array.isArray(body.ids) || !body.ids.length) throw new ApiError(400, '缺少 ids');
    return unassignProxies(body.ids);
  },

  /**
   * 一键分配店铺IP：给每个还没有可用代理的店铺从池里挑一条空闲代理绑上。
   * 逐店结果分开回（`assigned` / `skipped`）—— 有的成有的不成是常态（常见原因：池里没空闲了），
   * 不能因为一个店失败就把整批回 500。
   */
  async 'POST /api/proxy/auto-assign'(url, params, body) {
    return autoAssignProxies(body?.mallIds);
  },

  /** 一键续费 */
  async 'POST /api/proxy/renew'(url, params, body) {
    if (!Array.isArray(body.ids) || !body.ids.length) throw new ApiError(400, '缺少 ids');
    return renewProxies(body.ids, body.days);
  },

  /** 删除 */
  async 'POST /api/proxy/delete'(url, params, body) {
    if (!Array.isArray(body.ids) || !body.ids.length) throw new ApiError(400, '缺少 ids');
    return deleteProxies(body.ids);
  },

  /**
   * 健康巡检：逐条经代理请求出口检测，把结果写回池子（`server/proxy-quality.mjs`）。
   *
   * 为什么是**手动触发**而不是后台定时：探测会发起真实外网请求，
   * 频率是使用者的决定 —— 这里不替他定一个数字，也不在后台悄悄跑（那会变成看不见的网络活动）。
   *
   * body：`{ ids?: number[], timeoutMs?: number }`。
   * 不传 ids = 测所有「可体检」的（enabled 且已回填）；占位/未启用的一律不测 ——
   * 它们本来就不可用，测了只会得到一个必然的失败，徒增噪声。
   */
  async 'POST /api/proxy/health'(url, params, body) {
    const ids = Array.isArray(body?.ids) ? body.ids : null;
    // ids 无上限 + 串行探测（每个最长 30s）+ 本路由没有中途取消的通道 ⇒ 一个请求可占几小时。
    // 卡一个上限：与前端「选中的行」量级相当，正常用不到；超了就显式拒。
    if (ids && ids.length > HEALTH_MAX_IDS) {
      throw new ApiError(400, `ids 一次最多 ${HEALTH_MAX_IDS} 个（收到 ${ids.length} 个）：请分批体检`);
    }
    const timeoutMs = Number.isFinite(body?.timeoutMs)
      ? Math.min(Math.max(Number(body.timeoutMs), 2000), 30000)
      : 15000;

    // proxyUrlOf 需要原始行（含 password），不能用 mapRow 后的形状
    const targets = (ids && ids.length
      ? ids.map((id) => getProxyRow(id))
      : listCheckableProxies()
    ).filter(Boolean).filter((row) => !isPending(row) && row.enabled);

    const results = [];
    let skippedByBudget = 0;
    const startedAt = Date.now();
    // 串行：并发打多个代理容易被供应商当成滥用，且失败原因会互相干扰
    for (const row of targets) {
      // 总预算：宁可**如实**少测几项，也不要一个请求挂在后台几小时。
      // 截断不静默 —— 回在 skippedByBudget 里，前端能看出这是没测完而不是全绿。
      if (Date.now() - startedAt > HEALTH_BUDGET_MS) {
        skippedByBudget = targets.length - results.length;
        console.log(`[proxy/health] 总预算 ${HEALTH_BUDGET_MS}ms 用尽：已测 ${results.length} 项，跳过 ${skippedByBudget} 项`);
        break;
      }
      const probe = await probeProxyQuality(proxyUrlOf(row), { timeoutMs });
      const saved = recordProxyHealth(row.id, probe);
      results.push({
        id: row.id,
        ok: probe.ok,
        error: probe.error,
        ip: probe.ip,
        country: probe.country,
        asn: probe.asn,
        ipType: probe.ipType,
        latencyMs: probe.latencyMs,
        // 落库后的实际值：country 可能被回填（原本为空时），前端要看真值
        countryAfter: saved.country,
      });
    }

    return {
      checked: results.length,
      ok: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      // >0 表示「总预算用尽、剩下这些没测」—— 不是「都测过了且都没问题」
      skippedByBudget,
      budgetMs: HEALTH_BUDGET_MS,
      results,
    };
  },

  /**
   * 实测出口 IP：「配置了代理」≠「真的在走代理」。
   * 在店铺浏览器（同一个 Chromium 实例）内部真发一次请求，把出口 IP 拿回来与配置比对。
   * 返回 verdict 而不是布尔值 —— 失败/直连/不一致/无法验证是四种不同的事，前端可分开展示。
   */
  async 'POST /api/proxy/verify-exit'(url, params, body) {
    const mallId = body?.mallId ?? MALL_ID;
    if (mallId == null || String(mallId).trim() === '') throw new ApiError(400, '缺少 mallId');
    return verifyProxyExit({ mallId });
  },

  // ── 积分与购买（对标竞品「购买IP」弹窗）──────────────
  // 竞品用**积分**而不是直连支付：购买 IP 只是「扣积分」这个内部动作，
  // 支付只发生在「充值积分」一处，不必为每次购买接支付网关。

  /** 定价 + 周期 + 当前余额（前端弹窗一次拿全） */
  async 'GET /api/wallet/meta'() {
    return {
      balance: getBalance().balance,
      pointsPerYuan: POINTS_PER_YUAN,
      pointsPerIpMonth: POINTS_PER_IP_MONTH,
      cycles: PLAN_CYCLES,
      maxQty: MAX_PURCHASE_QTY,
      yuanPerIpMonth: POINTS_PER_IP_MONTH / POINTS_PER_YUAN,
      // 购买时选国家 → 决定该批 IP 的时区/语言（指纹按国家派生）
      countries: Object.entries(GEO_PROFILES).map(([code, g]) => ({ value: code, label: g.label })),
    };
  },

  /** 报价（对标截图那个 `9000 * 1 = 9000` 的算式） */
  async 'GET /api/wallet/quote'(url) {
    const p = url.searchParams;
    return quotePurchase(Number(p.get('qty') ?? 1), p.get('cycle') || 'month');
  },

  /** 流水 */
  async 'GET /api/wallet/ledger'(url) {
    return { records: listLedger(Number(url.searchParams.get('limit') ?? 50)) };
  },

  /** 充值（手工录入；本工具无支付网关，也不应有 —— 需商户资质与资金合规） */
  async 'POST /api/wallet/topup'(url, params, body) {
    return topUp(body.points, { note: body.note });
  },

  /**
   * 购买 IP（两步合一的对外接口）：
   *   1. 建 N 条待生效占位记录
   *   2. 扣积分并在**同一事务**里写过期时间
   * 任一步失败整单回滚 —— 不能出现「钱扣了没 IP」或「有 IP 没扣钱」。
   *
   * 本工具没有真实供应商，所以返回的 ids 是待回填状态：
   * 需用 `POST /api/proxy/:id/fulfill` 填入供应商下发的真实 host/port 后才可用。
   */
  async 'POST /api/proxy/purchase'(url, params, body) {
    const qty = Number(body.qty ?? 1);
    const cycle = body.cycle || 'month';
    const country = body.country || null;

    // 先报价（任何参数非法都在建记录之前拒绝，避免留下垃圾占位）
    const quote = quotePurchase(qty, cycle);

    const created = createPendingProxies({ qty, country, note: body.note });
    try {
      const charged = chargePurchase({ ids: created.ids, cycle, note: body.note });
      return {
        ok: true,
        ids: created.ids,
        qty: created.qty,
        country: created.country,
        quote,
        charged: charged.total,
        balance: charged.balance,
        expireAt: charged.expireAt,
        pending: true,
        hint: `已扣 ${charged.total} 积分。这些代理还是待生效状态（host=${PENDING_HOST}），`
          + '拿到供应商下发的 host/port 后用「回填」填入才会启用。',
      };
    } catch (e) {
      // 扣费失败 → 删除刚建的占位，保持「要么都成，要么都不成」
      try { deleteProxies(created.ids); } catch { /* 尽力而为 */ }
      throw e;
    }
  },

  /** 回填真实代理信息（供应商下发后）；回填成功才 enabled=1 */
  async 'POST /api/proxy/:id/fulfill'(url, params, body) {
    return fulfillProxy(params.id, body);
  },

  /**
   * 从比特浏览器同步代理。
   *
   * 诚实实现：一个没装比特（或没告诉接口地址）的环境里，**没有**可导入的数据。
   * 这里不编一个空的「同步成功」，而是明确 501 + 怎么做才能打开——
   * 假成功会让用户以为「比特IP tab 里已经有东西了」，比报错危险得多。
   * 真正的实现需要在 server/bit-browser.mjs 里对接比特本地 API（默认 54345）。
   */
  async 'POST /api/proxy/sync-bit'() {
    if (!process.env.BIT_API_URL) {
      throw new ApiError(
        501,
        '未配置比特浏览器本地 API。请在比特客户端「系统设置」里取到本地接口地址，'
        + '设为环境变量 BIT_API_URL（如 http://127.0.0.1:54345）后重启后端。',
      );
    }
    // 配置了却仍没实现：明确说清楚，不留含糊的假成功
    throw new ApiError(
      501,
      '比特同步尚未实现：需按 https://doc.bitbrowser.cn 的 /browser/list 接口拉 “代理” 字段，'
      + '映射到 proxy 表（source=bit, bitProfileId=窗口 id）。当前可用「添加IP」手工录入。',
    );
  },
  // ── 账号池（账号管理）──────────────────────────────
  //
  // 期 1 边界：只做「账号这条记录」的增删改查与在线检测写回。
  // **不存 cookie、不改 data/session.json、不接管 MALL_ID** —— 多会话与运行时选店是期 2，
  // 在那之前，建了账号不等于它能登录（见 server/account-db.mjs 顶部注释）。
  //
  // 路由顺序要紧：matchRoute 返回**第一个**匹配项，所以 `meta` 必须排在 `:id` 之前。

  /** 枚举与当前活跃店铺（前端不重复写枚举） */
  async 'GET /api/accounts/meta'() {
    return {
      onlineStates: ACCOUNT_ONLINE_STATES,
      activeMallId: MALL_ID,
    };
  },

  async 'GET /api/accounts'(url) {
    return listAccounts(accountsFilterFromQuery(url.searchParams));
  },

  async 'GET /api/accounts/:id'(url, params) {
    const a = getAccount(params.id);
    if (!a) throw new ApiError(404, `账号不存在：${params.id}`);
    return a;
  },

  async 'POST /api/accounts/create'(url, params, body) {
    // createdBy 默认值跟 createProxy 同一口径（本工具无本地登录用户体系）
    return createAccount({ ...(body ?? {}), createdBy: body?.createdBy ?? 'local' });
  },

  async 'POST /api/accounts/:id/update'(url, params, body) {
    // 凭据「空串 = 不改」的规则在库层（account-db.credentialValue），路由不重复一份
    return updateAccount(params.id, body ?? {});
  },

  async 'POST /api/accounts/delete'(url, params, body) {
    return deleteAccounts(body?.ids);
  },

  /**
   * 在线检测。
   * 口径：**online=true 必须有平台证据**。只凭本地文件（profile 目录在、cookie 库在）不能置绿 ——
   * 那是「就绪」不是「在线」，混在一起就是又一次假绿。拿不到证据时写 null（未判定）+ 原因，
   * 绝不写成 false（那会让 UI 把「查不了」显示成「离线」）。
   */
  async 'POST /api/accounts/:id/check'(url, params) {
    const acc = getAccount(params.id);
    if (!acc) throw new ApiError(404, `账号不存在：${params.id}`);

    const bound = acc.malls ?? [];
    if (!bound.length) {
      return recordAccountCheck(acc.id, { online: null, error: '该账号还没有绑定店铺，无法判定在线状态' });
    }
    if (!bound.some((m) => String(m.mallId) === String(MALL_ID))) {
      return recordAccountCheck(acc.id, {
        online: null,
        error: `当前版本只能探测正在使用的店铺（${MALL_ID}），该账号绑定的都不是它`,
      });
    }

    try {
      const client = await getClient();
      const info = await client.userInfo();
      const mine = (info?.mallList ?? []).some((m) => String(m.mallId) === String(MALL_ID));
      return recordAccountCheck(acc.id, mine
        ? { online: true }
        : { online: false, error: '平台返回的店铺列表里没有当前店铺：这份会话可能属于另一个账号' });
    } catch (e) {
      // 探测**没跑通**（建不起客户端 / 换票失败 / 网络错）= 没拿到平台证据。
      // 按本路由的口径只能写 null（未判定）+ 原因；写成 false 就是把「查不了」
      // 显示成「离线」—— 上面注释点名禁止的那种假阴性。
      return recordAccountCheck(acc.id, { online: null, error: String(e?.message ?? e) });
    }
  },

  async 'POST /api/accounts/:id/bind-mall'(url, params, body) {
    return bindMall(params.id, { mallId: body?.mallId, mallName: body?.mallName });
  },

  /**
   * 用**该账号自己的账号/密码**登录。
   *
   * ⚠ 期 1 的边界（刻意 fail-closed）：后端只服务一个店铺（MALL_ID），登录用的浏览器 profile
   * 也是按那个**店铺**分的（`userData/<mallId>`）。如果拿**另一个账号**的凭据登进去，会出现
   * 「B 的登录态写进 A 的 profile，请求带着 B 的身份走 A 的代理与指纹」—— 正是防关联设计最怕的
   * 串店。所以登录前先校验「这一行就是当前会话的账号」，不匹配直接拒绝并把原因说清楚。
   * 跨账号切换属于期 2（会话按账号存 + 解除 MALL_ID 硬编码）。
   */
  async 'POST /api/accounts/:id/login'(url, params) {
    const acc = getAccount(params.id);
    if (!acc) throw new ApiError(404, `账号不存在：${params.id}`);
    if (!acc.hasPassword) {
      throw new ApiError(400, `账号 #${acc.id} 还没存密码，无法用它登录。请先「修改」把密码填上。`);
    }

    const current = currentSessionLoginName();
    if (current && String(current) !== String(acc.account)) {
      throw new ApiError(409,
        `当前会话的账号是 ${current}，而这一行是 ${acc.account}。期 1 的后端只服务一个店铺，`
        + '用另一个账号登录会把它的登录态写进本店铺的 profile，并让请求带着它的身份走本店铺的代理与指纹'
        + '（这就是串店）。已阻止 —— 跨账号登录需要期 2（会话按账号存 + 解除 MALL_ID 硬编码）。');
    }

    const cred = getAccountCredential(acc.id);
    if (!cred.password) throw new ApiError(400, `账号 #${acc.id} 的密码为空，无法用它登录`);

    const r = await startLogin({
      mallId: MALL_ID,
      credentials: { loginName: cred.account, password: cred.password },
    });
    // 不回显任何凭据；只告诉调用方“用的哪个账号”与“登录前会话属于谁”（null = 未知）
    return { ...r, loginAs: cred.account, sessionAccountBefore: current };
  },

  async 'POST /api/accounts/unbind-mall'(url, params, body) {
    return unbindMall(body?.accountId, body?.mallId);
  },
};
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function matchRoute(method, pathname) {
  for (const [key, handler] of Object.entries(routes)) {
    const [m, pattern] = key.split(' ');
    if (m !== method) continue;

    const patParts = pattern.split('/');
    const urlParts = pathname.split('/');
    if (patParts.length !== urlParts.length) continue;

    const params = {};
    let ok = true;
    for (let i = 0; i < patParts.length; i++) {
      const p = patParts[i];
      if (p.startsWith(':')) {
        // 畸形百分号编码（如 %E0%A4%A）会让 decodeURIComponent 抛 URIError。
        // 这里当成「本条路由不匹配」处理，绝不能把异常抛到请求处理之外。
        let decoded;
        try { decoded = decodeURIComponent(urlParts[i]); } catch { ok = false; break; }
        params[p.slice(1)] = decoded;
      } else if (p !== urlParts[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

// ── 服务 ──────────────────────────────────────────────

/**
 * 图片预览要回二进制，所以像 /api/handshake 一样在统一 JSON 分发之前特判掉
 * （否则会被 JSON.stringify 毁成一堆数字）。只认已知目录里的单个文件名，
 * 路径穿越在 readWorkbenchImage 里挡。
 */
function streamWorkbenchImage(res, url, cors) {
  try {
    const { content, mime, bytes } = readWorkbenchImage(url.searchParams.get('dir'), url.searchParams.get('name'));
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    json(res, 404, { ok: false, error: e.message, message: e.message }, cors);
  }
}

/* ── 自动抠图：监控状态与产物缩略（目录/扩展名常量从 cutout-task.mjs 导入，单一来源）────── */

/** 去掉错误文案里的绝对路径（本接口自述口径：不回绝对路径；底层错误可能带盘符路径） */
function stripAbsPaths(msg) {
  return String(msg ?? '')
    .replace(/[A-Za-z]:[\\/][^\s，。；,;"']*/g, (m) => path.basename(m))
    .replace(/(^|[\s（(])\/(?:[^\s，。；,;"'/]+\/)+[^\s，。；,;"')]*/g, (_m, p1) => `${p1}${path.basename(_m)}`);
}

/**
 * 在系统文件管理器里打开目录。Windows 用 explorer，macOS 用 open，Linux 用 xdg-open。
 * 用 spawn + detached 并不等它退出：explorer.exe 会在后台常驻，等它会让请求卡住。
 * 只接受本项目内的相对路径（调用方已限定白名单，这里再做一道兜底）。
 */
function openFolderInExplorer(relOrAbs) {
  const abs = path.resolve(relOrAbs);
  const root = process.cwd();
  if (!abs.startsWith(root)) throw new ApiError(400, '拒绝打开项目目录之外的路径');
  fs.mkdirSync(abs, { recursive: true });
  const cmd = process.platform === 'win32' ? 'explorer' : (process.platform === 'darwin' ? 'open' : 'xdg-open');
  try {
    // Windows 的 explorer 正常打开也返回非 0，所以不能检查退出码；能启动就算成功
    const child = spawn(cmd, [abs], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});   // 打不开就算了，不让进程崩
    child.unref();
  } catch (e) {
    throw new ApiError(500, `打开目录失败：${stripAbsPaths(e.message ?? '未知错误')}`);
  }
  return { ok: true, dir: path.relative(root, abs).replace(/\\/g, '/') };
}

/**
 * 收件目录对应的图源账本：file → { 店铺/SKU/SKC/规格/订单号… }
 * 图源拉取把这份信息写进 in/index.json，但以前只给下载用、页面看不到；
 * 这里按文件名回查，供列表展示。账本缺失/损坏 → 空 Map（不影响列表本身）。
 */
function cutoutOrderMeta(inAbs) {
  const map = new Map();
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(inAbs, 'index.json'), 'utf8'));
    // 订单快照在独立的 orders.json，不在 index.json 里（以前只存 index 就查不到店铺/SKC）
    let ordersArr = [];
    try {
      const o = JSON.parse(fs.readFileSync(path.join(inAbs, 'orders.json'), 'utf8'));
      if (Array.isArray(o)) ordersArr = o;
      else if (Array.isArray(o?.orders)) ordersArr = o.orders;
    } catch { /* 没有 orders.json 就只靠 index 里的精简字段 */ }
    const ordersByNo = new Map();
    for (const o of ordersArr) {
      const k = o?.orderNo ?? o?.id;
      if (k != null) ordersByNo.set(k, o);
    }
    for (const im of idx?.images ?? []) {
      if (!im?.file) continue;
      map.set(im.file, {
        kind: im.kind ?? null,
        size: im.width && im.height ? `${im.width}×${im.height}` : null,
        // orders 里只有精简字段（下单时的快照），店铺/SKC 从 orders.json 补
        items: (im.orders ?? []).map((o) => {
          const full = ordersByNo.get(o.orderNo) ?? {};
          return {
            orderNo: o.orderNo ?? full.orderNo ?? null,
            shopName: full.shopName ?? null,
            skuId: o.skuId ?? full.skuId ?? null,
            skcId: full.skcId ?? null,
            spec: o.spec ?? null,
            quantity: full.quantity ?? null,
            title: full.title ?? null,
            platformName: full.platformName ?? null,
            // 这一单在盘上对应哪几个文件（旧账本没这个字段，为 undefined）
            imageFiles: Array.isArray(full.imageFiles) ? full.imageFiles : null,
          };
        }),
      });
    }
  } catch { /* 账本缺失或坏了：列表照常，只是没有订单信息 */ }
  return map;
}

/**
 * 在读提示词留档：每张图一份（按 stem 对应），一个商品 = 一段单独的提示词。
 * 只读、限长度（前端要展示，不可能把几万字全塞进列表）。
 * 缺失 → null（还没跑过抠图/演练）。
 */
function cutoutPromptOf(promptAbs, stem) {
  const p = path.join(promptAbs, `${stem}.prompt.txt`);
  try {
    const s = fs.statSync(p);
    const text = fs.readFileSync(p, 'utf8');
    const MAX = 4000;                       // 留档全文一般 1~3k，截到 4k 足够展示
    return {
      chars: text.length,
      text: text.length > MAX ? `${text.slice(0, MAX)}…` : text,
      truncated: text.length > MAX,
      mtimeMs: s.mtimeMs,
    };
  } catch { return null; }
}

/** 收件目录列表 + 四态 + 计数 + 任务进度。空目录/目录不存在一律 200 + 空列表 */
function cutoutState() {
  const { inputDir: inAbs, outDir: outAbs, promptDir: promptAbs } = cutoutDirs();
  const entries = fs.existsSync(inAbs)
    ? fs.readdirSync(inAbs, { withFileTypes: true })
      .filter((e) => e.isFile() && CUTOUT_IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    : [];
  // 图源账本：哪张图属于哪个店铺/订单/SKU/SKC（拉取时落的，页面以前没展示）
  const metaOf = cutoutOrderMeta(inAbs);
  // 品类识别（订单规格 + 商品名命中关键词）：页面显示用，也让用户直接看到
  // 「我写的品类指令对哪张图生效、哪张图还没归类」
  const catOf = categoryMapFor(inAbs);
  // 逐张品类覆盖表（一次读完整轮，别在 map 里逐张读文件）
  const overrides = loadCategoryOverrides().categories;
  const outFiles = fs.existsSync(outAbs) ? fs.readdirSync(outAbs) : [];
  // 逐张比例覆盖表（一次读完整轮，别在 map 里逐张读文件）
  const ratioOverrides = loadRatios().ratios;
  // 逐张「加宽 2cm」开关表 / 补边方式表（一次读完整轮）
  const bleedReg = loadBleed();
  const bleedFlags = bleedReg.items;
  const bleedModes = bleedReg.modes;
  const bleedDims = orderDimsMap(inAbs);
  // 产物自检结果（生成时写入；历史产物靠「一键复查」重扫）
  const audits = loadAudit().items;
  const timings = loadCutoutTimings();
  const st = getTaskStatus();
  const isCutout = st.taskType === 'cutout';
  const runningThis = !!st.running && isCutout;
  // 只认本任务的当前项与失败清单：跨任务时 runItem 报的是别人的 key，会误标 failed
  const currentName = runningThis ? String(st.current ?? '') : '';
  const failures = isCutout ? (st.failures ?? []) : [];
  const failOf = (name, stem) => failures.find((f) => String(f.key) === String(name) || String(f.key) === stem) ?? null;

  const items = entries.map((e) => {
    const stem = path.basename(e.name, path.extname(e.name));
    const cat = catOf.get(e.name) ?? null;
    // 原图自然比例：从拉取时记在 index.json 的宽高算（没有宽高才去读图片头，读一次不缓存）。
    // 为什么只显示、不当默认：实测拉回来的商品图有 2400×2400 方的，而使用者要的大部分是 3:2，
    // 所以「原图比例」只是参考，生效比例默认仍走全局 3:2，个别不对的由人单独改。
    const meta = metaOf.get(e.name) ?? null;
    const autoCat = catOf.get(e.name) ?? null;   // 自动识别的品类（未被人改过的原始结论）
    const dims = /\(^(\d+)×(\d+)$\)/.exec(meta?.size ?? '') ?? null;
    let srcRatio = dims ? ratioOf(Number(dims[1]), Number(dims[2])) : null;
    if (!srcRatio && !dims) {
      try {
        const info = readCutoutImageInfo(path.join(inAbs, e.name));
        if (info?.width && info?.height) srcRatio = ratioOf(info.width, info.height);
      } catch { /* 读不出就没这个参考值，前端会显「未知」 */ }
    }
    // 生效比例：逐张覆盖 > 全局默认。豆包只认固定 8 档，所以两边都夹到白名单里。
    const ratio = ratioFor(e.name, CUTOUT_DEFAULT_RATIO);
    let bytes = null;
    let mtimeMs = null;
    try {
      const s = fs.statSync(path.join(inAbs, e.name));
      bytes = s.size;
      mtimeMs = s.mtimeMs;
    } catch { /* 扫描与 stat 之间被删：保持 null，前端会显尺寸未知 */ }
    const outName = cutoutOutputNameIn(outFiles, stem);
    const done = !!outName;
    // 产物版本戳（字节数 + mtime）：重抠/加宽/复查都是**原地覆盖同名产物**，文件名不变，
    // 前端只靠文件名判断不出「图换了」，于是预览一直停在上一版。这里把戳给出去，
    // 页面据此丢掉旧 blob 重新拉（见 cutout.vue 的 syncProductThumbs）。
    let outBytes = null;
    let outMtimeMs = null;
    if (outName) {
      try {
        const s = fs.statSync(path.join(outAbs, outName));
        outBytes = s.size;
        outMtimeMs = s.mtimeMs;
      } catch { /* 扫描与 stat 之间被删/被覆盖：本轮不给戳，下一轮再对 */ }
    }
    const fail = failOf(e.name, stem);
    // processing 用引擎给的「当前项」精确标注：任务在跑时不能把整目录都当成处理中，
    // 否则页面分不出「待处理/处理中」，前端也无法可靠判断哪些是新图。
    const processing = runningThis && currentName && (currentName === e.name || currentName === stem);
    return {
      name: e.name,
      stem,
      bytes,
      mtimeMs,
      status: done ? 'done' : (fail ? 'failed' : (processing ? 'processing' : 'pending')),
      result: done
        ? { file: outName, bytes: outBytes, mtimeMs: outMtimeMs, thumbUrl: `/api/cutout/state?thumb=${encodeURIComponent(e.name)}` }
        : null,
      // 原图缩略：待抠的就是这张（产物预览只能看结果，看不到输入）
      srcUrl: `/api/cutout/state?src=${encodeURIComponent(e.name)}`,
      // 品类（自动识别 + 逐张人工覆盖）。
      //   category       当前生效的（覆盖优先），反推真用的是这个
      //   categoryAuto   自动识别的结果，用于让人看出「这张是被改过的」
      //   categoryOverridden 人工是否覆盖过
      // 三者都出：前端下拉要显示当前值，也要能「改回自动」。
      category: (() => {
        const over = overrides[e.name];           // 人工指定的品类名（可能覆盖掉自动识别的）
        const hit = over ? loadCategories().find((c) => c.name === over) ?? null : autoCat;
        return hit ? { name: hit.name } : null;
      })(),
      categoryAuto: autoCat ? { name: autoCat.name } : null,
      categoryOverridden: !!overrides[e.name],
      failMessage: fail ? stripAbsPaths(fail.message ?? '失败') : null,
      // 图源归因：店铺/SKU/SKC/规格/订单号（来自 in/index.json；没拉取过就是 null）
      source: metaOf.get(e.name) ?? null,
      // 这个商品自己的提示词（每商品一份，不是全局共用一段）
      prompt: cutoutPromptOf(promptAbs, stem),
      // 这行被手填的提示词（有它就用它出图，跳过 Codex 反推）；null = 没填过
      manualPrompt: (() => { const m = getManualPrompt(e.name); return m ? { chars: m.length, text: m.length > 4000 ? `${m.slice(0, 4000)}…` : m } : null; })(),
      // 原图自然比例（参考）+ 生效比例（重抠时真正用的，可逐张改）
      srcRatio,
      ratio,
      ratioOverridden: !!ratioOverrides[e.name],
      // 加宽 2cm：开关 / 补边方式 / 产物是否已是加宽版 / 订单尺寸（读不出尺寸时页面提示没法加）
      bleed: {
        on: bleedFlags[e.name] === true,
        mode: bleedModes[e.name] === 'mirror' ? 'mirror' : DEFAULT_BLEED_MODE,
        defaultMode: DEFAULT_BLEED_MODE,
        modes: BLEED_MODES,
        applied: !!nobleedFileFor(cutoutDirs().outDir, stem),
        cm: BLEED_CM,
        dims: (() => { const d = bleedDims.get(e.name); return d ? { long: d.long, short: d.short } : null; })(),
      },
      // 自定义参考图（额外角度）：反推与出图都会一起喂给模型
      refs: listRefs(stem).map((r) => ({ file: r.file, url: r.url })),
      maxRefs: MAX_REF_PER_IMAGE,
      // 产物自检：null = 还没体检过（历史产物或刚生成未跑），见 /api/cutout/audit
      audit: audits[stem] ?? null,
      // 提示词就绪 / 开始出图 / 图片出来的时间（cutout-timing）；历史产物没记过 = null
      timing: timings[stem] ?? null,
    };
  });

  return {
    items,
    counts: {
      total: items.length,
      pending: items.filter((i) => i.status === 'pending').length,
      processing: items.filter((i) => i.status === 'processing').length,
      done: items.filter((i) => i.status === 'done').length,
      failed: items.filter((i) => i.status === 'failed').length,
    },
    dirs: loadCutoutSettings(),
    pull: pullState(),                 // 图源：淘金出海「待整理」拉取开关/间隔/上次结果
    push: pushState(),                 // 回填淘金出海生产图：开关/已回填单数/上次结果
    task: st.taskType === 'cutout' ? {
      running: st.running, status: st.status, batchId: st.batchId, dryRun: st.dryRun,
      total: st.total, done: st.done, ok: st.ok, skipped: st.skipped, failed: st.failed,
      startedAt: st.startedAt, finishedAt: st.finishedAt,
      pauseRequested: st.pauseRequested, current: st.current, note: st.note,
    } : null,
    checkedAt: new Date().toISOString(),
  };
}

/* ── 套图监控（本地素材/产物/模板目录，只读；不碰 Temu，没登录态也能看）────── */

/**
 * 递归列出套图产物目录的全部文件（相对路径，正斜杠）。
 *
 * 为什么要缓存：产物按 nameRule 落在 <模板>/<素材组>--<变体>/ 子目录里，而缩略图是一个文件
 * 一个请求 —— 不缓存时页面列 50 张缩略图 = 50 次全盘递归枚举（O(N·files) 次系统调用）。
 * TTL 2s：轮询间隔远大于此，停止落盘后最多 2s 看到最新状态。
 */
let _suitOutWalk = { root: '', at: 0, files: [] };
const SUIT_OUT_WALK_TTL_MS = 2000;
function walkSuitOut(outAbs) {
  const now = Date.now();
  if (_suitOutWalk.root === outAbs && now - _suitOutWalk.at < SUIT_OUT_WALK_TTL_MS) return _suitOutWalk.files;
  const walk = (dir) => {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walk(p));
      else out.push(path.relative(outAbs, p).replace(/\\/g, '/'));
    }
    return out;
  };
  const files = walk(outAbs);
  _suitOutWalk = { root: outAbs, at: now, files };
  return files;
}

/**
 * 套图状态：素材清单 + 按素材组聚合的一套进度 + 模板登记 + 当前任务进度。
 * 与 cutoutState 同构（existsSync 兜底空目录 / taskType 隔离 / stripAbsPaths 复用），
 * 但多两层：groups（按素材组把「一套」聚合出来）与 templates（场景模板登记只读投影）。
 *
 * ⚠ 产物布局：nameRule 默认把产物落到 <outDir>/<模板>/<素材组>--<变体>/<序号>.png **子目录**里，
 *   所以「出没出图」必须**递归**枚举 out/ 并按素材组归属匹配（旧实现只列顶层 + 精确匹配
 *   `${stem}.png` / `${stem}--`，导致真执行跑完也永远显示 pending、失败原因永远不显示）。
 */
function suitState() {
  const inAbs = path.resolve(SUIT_IN_DIR);
  const outAbs = path.resolve(SUIT_OUT_DIR);
  const promptAbs = path.resolve(SUIT_PROMPT_DIR);
  const tplAbs = path.resolve(SUIT_TEMPLATE_DIR);
  const listDir = (abs, exts) => (fs.existsSync(abs)
    ? fs.readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isFile() && (!exts || exts.has(path.extname(e.name).toLowerCase())))
      .map((e) => e.name)
      .sort()
    : []);
  const assetFiles = listDir(inAbs, SUIT_IMAGE_EXTS);
  // 产物按 nameRule 落到子目录，递归列出全部产物相对路径（带 2s TTL 缓存，缩略图轮询不重复全盘枚举）
  const productRels = walkSuitOut(outAbs);

  const st = getTaskStatus();
  const isSuit = st.taskType === 'suitImage';
  const runningThis = !!st.running && isSuit;
  const currentName = runningThis ? String(st.current ?? '') : '';
  // 只认本任务的当前项与失败清单：跨任务时 runItem 报的是别人的 key，会误标 failed
  const failures = isSuit ? (st.failures ?? []) : [];
  // item key 形态是 <素材组>--<模板>--<变体>；素材组可能是 a+b（多文件一组），
  // 所以按「组部件 split('+') 含本 stem」匹配，而不是拿 stem 精确相等。
  const failOf = (stem) => failures.find((f) => {
    const k = String(f.key ?? '');
    const groupPart = k.split('--')[0] ?? '';
    return k === stem || groupPart === stem || groupPart.split('+').includes(stem);
  }) ?? null;
  /** 产物相对路径是否属于某个素材文件（素材名称部件 = <素材组>--<变体>，组内多文件用 + 拼接） */
  const productOf = (stem) => productRels.filter((rel) => rel.split('/').some((seg) => {
    const i = seg.lastIndexOf('--');
    if (i < 0) return false;
    const groupPart = seg.slice(0, i);
    return groupPart === stem || groupPart.split('+').includes(stem);
  }));

  const items = assetFiles.map((name) => {
    const stem = path.basename(name, path.extname(name));
    const mine = productOf(stem);
    const fail = failOf(stem);
    const processing = runningThis && currentName && (currentName === name || currentName.startsWith(`${stem}--`)
      || (currentName.split('--')[0] ?? '').split('+').includes(stem));
    return {
      name,
      stem,
      status: mine.length ? 'done' : (fail ? 'failed' : (processing ? 'processing' : 'pending')),
      outputs: mine,
      result: mine.length ? { file: mine[0], thumbUrl: `/api/suit/state?thumb=${encodeURIComponent(mine[0])}` } : null,
      srcUrl: `/api/suit/state?src=${encodeURIComponent(name)}`,
      failMessage: fail ? stripAbsPaths(fail.message ?? '失败') : null,
    };
  });

  // 按素材组聚合（从产物路径与失败键反推组维度；total = 该组**已观测到**的模板×变体组合数，
  // 未开始的组合在本端点视角下不可知，故不虚报 total）。
  const groupMap = new Map();
  const bump = (groupKey, field) => {
    if (!groupKey) return;
    const g = groupMap.get(groupKey) ?? { assetGroupKey: groupKey, done: 0, failed: 0, processing: 0, total: 0 };
    g[field] += 1;
    g.total += 1;
    groupMap.set(groupKey, g);
  };
  for (const rel of productRels) {
    const seg = rel.split('/').find((s) => s.includes('--')) ?? '';
    bump(seg.slice(0, seg.lastIndexOf('--')), 'done');
  }
  for (const f of failures) {
    bump(String(f.key ?? '').split('--')[0], 'failed');
  }
  const groups = [...groupMap.values()].sort((a, b) => (a.assetGroupKey < b.assetGroupKey ? -1 : 1));

  let templates = [];
  let templateErrors = [];
  try {
    const snap = sceneTemplateState(SUIT_TEMPLATE_DIR);
    templates = snap.templates;
    templateErrors = snap.conflicts ?? [];
  } catch (e) {
    // 模板目录坏掉不该让整个状态端点 500：回空清单 + 一条可读原因
    templateErrors = [{ reason: stripAbsPaths(e?.message ?? '模板目录读取失败') }];
  }

  return {
    items,
    groups,
    templates,
    templateErrors,
    counts: {
      total: items.length,
      pending: items.filter((i) => i.status === 'pending').length,
      processing: items.filter((i) => i.status === 'processing').length,
      done: items.filter((i) => i.status === 'done').length,
      failed: items.filter((i) => i.status === 'failed').length,
    },
    dirs: { inputDir: SUIT_IN_DIR, outDir: SUIT_OUT_DIR, promptDir: SUIT_PROMPT_DIR, templateDir: SUIT_TEMPLATE_DIR },
    task: isSuit ? {
      running: st.running, status: st.status, batchId: st.batchId, dryRun: st.dryRun,
      total: st.total, done: st.done, ok: st.ok, skipped: st.skipped, failed: st.failed,
      startedAt: st.startedAt, finishedAt: st.finishedAt,
    } : null,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * 从待抠图列表删除一项：删磁盘上属于这个 stem 的三类文件（原图 / 产物 / 提示词留档）。
 * 列表是扫目录得来的，不删文件就删不掉那一行。
 * 只删白名单里真实存在的文件；basename 收口，防路径穿越。
 * 删完同步剔掉 index.json 里的对应条目，否则图源账本会和收件目录对不上。
 */
function removeCutoutItems(names) {
  const { inputDir: inAbs, outDir: outAbs, promptDir: promptAbs } = cutoutDirs();
  const inList = fs.existsSync(inAbs) ? fs.readdirSync(inAbs) : [];
  const outList = fs.existsSync(outAbs) ? fs.readdirSync(outAbs) : [];
  const promptList = fs.existsSync(promptAbs) ? fs.readdirSync(promptAbs) : [];

  const removed = [];
  const skipped = [];
  const goneStems = new Set();

  for (const name of names) {
    if (!inList.includes(name) || !CUTOUT_IMAGE_EXTS.has(path.extname(name).toLowerCase())) {
      skipped.push({ name, reason: '收件目录里没有这张图' });
      continue;
    }
    const stem = path.basename(name, path.extname(name));
    const targets = [
      path.join(inAbs, name),
      ...cutoutOutputCandidates(outAbs, stem),
      ...nobleedCandidates(outAbs, stem),
      path.join(outAbs, `${stem}.prompt.txt`),
      path.join(promptAbs, `${stem}.prompt.txt`),
    ];
    const existed = targets.filter((p) => fs.existsSync(p));
    const deleted = [];
    try {
      for (const p of existed) { fs.unlinkSync(p); deleted.push(path.relative(process.cwd(), p).replace(/\\/g, '/')); }
    } catch (e) {
      skipped.push({ name, reason: `删除失败：${stripAbsPaths(e.message ?? '未知错误')}` });
      continue;
    }
    if (deleted.length) { removed.push({ name, files: deleted }); goneStems.add(name); }
  }

  // 图源账本同步：被删的图不能还挂在 index.json 里，否则「待推送」计数与磁盘对不上
  const droppedFromIndex = prunePullIndex(goneStems);

  return { ok: true, removed, skipped, droppedFromIndex };
}

/** 从 data/cutout/in/index.json 的 images 里剔掉已删除的图；文件不存在/解析失败就不动 */
function prunePullIndex(goneNames) {
  if (!goneNames || !goneNames.size) return 0;
  const idxFile = path.join(cutoutDirs().inputDir, 'index.json');
  try {
    if (!fs.existsSync(idxFile)) return 0;
    const raw = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    if (!Array.isArray(raw?.images)) return 0;
    const before = raw.images.length;
    raw.images = raw.images.filter((x) => !goneNames.has(String(x?.file ?? '')));
    const dropped = before - raw.images.length;
    if (dropped > 0) {
      raw.imageCount = raw.images.length;
      fs.writeFileSync(idxFile, JSON.stringify(raw, null, 2));
    }
    return dropped;
  } catch { return 0; /* 账本坏了不影响删文件本身 */ }
}

/** 抠图**原图**缩略：只认收件目录 in/ 里实际存在的文件（basename 收口挡路径穿越）。
 *  产物预览只能看结果，看不到「拿什么图抠的」；这里让列表直接显示原图。 */
function streamCutoutSource(res, url, cors) {
  try {
    const name = path.basename(url.searchParams.get('src') ?? '');
    const inAbs = cutoutDirs().inputDir;
    const whitelist = fs.existsSync(inAbs) ? fs.readdirSync(inAbs) : [];
    if (!whitelist.includes(name)) throw new Error(`原图不存在：${name}`);
    if (!CUTOUT_IMAGE_EXTS.has(path.extname(name).toLowerCase())) throw new Error('不是图片');
    const content = fs.readFileSync(path.join(inAbs, name));
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp' }[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    json(res, 404, { ok: false, error: '原图不存在', message: '原图不存在' }, cors);
  }
}

/** 抠图产物缩略：只认 out/<stem>.jpg|.png 且必须在 readdir 白名单里（basename 收口挡路径穿越） */
function streamCutoutThumb(res, url, cors) {
  try {
    const name = path.basename(url.searchParams.get('thumb') ?? '');
    const stem = path.basename(name, path.extname(name));
    const outAbs = cutoutDirs().outDir;
    const whitelist = fs.existsSync(outAbs) ? fs.readdirSync(outAbs) : [];
    const file = cutoutOutputNameIn(whitelist, stem);
    if (!file) throw new Error(`产物不存在：${stem}.jpg / ${stem}.png`);
    const content = fs.readFileSync(path.join(outAbs, file));
    res.writeHead(200, { 'Content-Type': cutoutContentTypeOf(file), 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    json(res, 404, { ok: false, error: e.message, message: e.message }, cors);
  }
}

/** 套图**原图**缩略：只认 in/ 里实际存在的文件（basename 收口挡路径穿越） */
function streamSuitSource(res, url, cors) {
  try {
    const name = path.basename(url.searchParams.get('src') ?? '');
    const inAbs = path.resolve(SUIT_IN_DIR);
    const whitelist = fs.existsSync(inAbs) ? fs.readdirSync(inAbs) : [];
    if (!whitelist.includes(name)) throw new Error(`原图不存在：${name}`);
    if (!SUIT_IMAGE_EXTS.has(path.extname(name).toLowerCase())) throw new Error('不是图片');
    const content = fs.readFileSync(path.join(inAbs, name));
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp' }[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    // 不回 e.message：fs 的 ENOENT/EACCES 文案带服务器绝对路径（R-05 口径），只回固定文案
    json(res, 404, { ok: false, error: '原图不存在', message: '原图不存在' }, cors);
  }
}

/**
 * 套图产物缩略：只认 out/ 里实际存在的文件（双层收口挡路径穿越）。
 * 产物按 nameRule 落到子目录（<模板>/<素材组>--<变体>/<序号>.png），所以按**相对路径**匹配
 * （复用 walkSuitOut 的 TTL 缓存，不为每个缩略请求全盘枚举）。
 */
function streamSuitThumb(res, url, cors) {
  try {
    const raw = String(url.searchParams.get('thumb') ?? '');
    const relPath = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    const outAbs = path.resolve(SUIT_OUT_DIR);
    const abs = path.resolve(outAbs, relPath);
    // 双层收口：① 必须仍在 out/ 内（挡住 ../ 穿越）② 必须是枚举白名单里的真实文件
    if (!abs.startsWith(`${outAbs}${path.sep}`)) throw new Error('产物不存在');
    const relFromOut = path.relative(outAbs, abs).replace(/\\/g, '/');
    if (!walkSuitOut(outAbs).includes(relFromOut)) throw new Error('产物不存在');
    const content = fs.readFileSync(abs);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    // 不回 e.message：fs 的 ENOENT/EACCES 文案带服务器绝对路径（R-05 口径），只回固定文案
    json(res, 404, { ok: false, error: '产物不存在', message: '产物不存在' }, cors);
  }
}

/** 回一张二进制图。reader(name) → {content, mime, bytes}，异常带自己的状态码 */
function streamImage(res, url, cors, reader) {
  try {
    const { content, mime, bytes } = reader(url.searchParams.get('name'));
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    const st = e instanceof SensenovaError ? e.status : 500;
    json(res, st, { ok: false, error: e.message, message: e.message }, cors);
  }
}

/** collect-carousel 的错误码 → 状态；二进制通道不能只认 SensenovaError，否则 400/404 全被掩成 500 */
const CAROUSEL_ERR_STATUS = { CAROUSEL_INVALID: 400, CAROUSEL_NOT_FOUND: 404, IMAGE_TOO_LARGE: 413 };
const binaryErrStatus = (e) => (e instanceof SensenovaError ? e.status : (CAROUSEL_ERR_STATUS[e?.code] ?? 500));

/** 轮播图下发（与 streamImage 同形，只多认一套错误码） */
function streamCarouselImage(res, url, cors) {
  try {
    const { content, mime, bytes } = readCarouselImage(url.searchParams.get('name'));
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    const msg = e?.message ?? '读取图片失败';
    json(res, binaryErrStatus(e), { ok: false, error: msg, message: msg }, cors);
  }
}

/**
 * 参考图上传走**原始二进制**，不走 JSON。
 * 全局 MAX_BODY_BYTES 是 1MB，而实拍图动辄几 MB，base64 还要再涨 1/3 —— 塞进 JSON 必被 413。
 * 文件名走查询串（前端从 File.name 传），RequestBody 就是图片字节本身，没有转码开销。
 * 上限仍按 MAX_REF_BYTES（30MB）卡住，不会因为放宽就无限吃内存。
 */
async function readRawBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > maxBytes) throw new SensenovaError(`参考图超过 ${Math.round(maxBytes / 1048576)}MB 上限`, 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function uploadRef(req, res, url, cors) {
  try {
    const name = snSafeName(url.searchParams.get('name'));
    const buf = await readRawBody(req, MAX_REF_BYTES + 1);
    return json(res, 200, snSaveRef(name, buf), cors);
  } catch (e) {
    return json(res, e instanceof SensenovaError ? e.status : 500, { error: e.message }, cors);
  }
}

/**
 * 轮播图上传（用户在批量编辑里选的本地图）。
 * 与参考图上传同口径：raw 二进制 body + 文件名走查询串，上限由 readRawBody 卡住（超了自抛 413）。
 * 落盘名由**服务端生成**（不让客户端决定文件名）—— 所以客户端那个 name 只用来取扩展名，
 * 就算带 `../` 也构不成路径穿越（扩展名不过白名单就 400）。
 */
/**
 * 抠图的**额外参考图**（用户在页面上给某张首图补的角度图）。
 * 与「参考图上传」同口径：raw 二进制 body + 文件名走查询串，避免 base64 撑爆 1MB 限制。
 * 落盘名由服务端生成（序号 + 安全化名字），客户端的 name 只用来取扩展名。
 */
async function uploadCutoutRef(req, res, url, cors) {
  try {
    const stem = url.searchParams.get('stem');
    if (!stem) return json(res, 400, { ok: false, error: '缺少 stem（首图主干名）' }, cors);
    const buf = await readRawBody(req, MAX_CUTOUT_REF_BYTES + 1);
    const saved = saveRef(stem, url.searchParams.get('name'), buf);
    return json(res, 200, saved, cors);
  } catch (e) {
    const msg = e?.message ?? '上传失败';
    return json(res, /上限/.test(msg) ? 413 : 400, { ok: false, error: msg, message: msg }, cors);
  }
}

function streamCutoutRef(res, url, cors) {
  try {
    const stem = url.searchParams.get('stem');
    const file = url.searchParams.get('file');
    const hit = listRefs(stem).find((r) => r.file === path.basename(String(file ?? '')));
    if (!hit) return json(res, 404, { ok: false, error: '参考图不存在' }, cors);
    const content = fs.readFileSync(hit.path);
    const ext = path.extname(hit.path).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.bmp' ? 'image/bmp' : 'image/jpeg';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    const msg = e?.message ?? '读取参考图失败';
    json(res, 500, { ok: false, error: msg, message: msg }, cors);
  }
}

/** 套图输入图上传（base / pattern）：同参考图口径，raw 二进制 + 文件名走查询串 */
async function uploadSwapImage(req, res, url, cors) {
  try {
    const buf = await readRawBody(req, 30 * 1024 * 1024 + 1);
    return json(res, 200, saveSwapInput(url.searchParams.get('role'), url.searchParams.get('name'), buf), cors);
  } catch (e) {
    const msg = e?.message ?? '上传失败';
    return json(res, /上限/.test(msg) ? 413 : 400, { ok: false, error: msg, message: msg }, cors);
  }
}

function streamSwapImage(res, url, cors) {
  try {
    const abs = swapOutputPath(url.searchParams.get('file'));
    const content = fs.readFileSync(abs);
    // 套图产物现在可能是 JPEG（压缩后），Content-Type 必须按扩展名给，
    // 否则浏览器/下游会把它当 PNG 解析，个别场景直接显示裂图
    const ext = String(abs).slice(String(abs).lastIndexOf('.')).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
      : ext === '.webp' ? 'image/webp' : 'image/png';
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length, 'Cache-Control': 'no-store', ...cors });
    res.end(content);
  } catch (e) {
    json(res, 404, { ok: false, error: e?.message ?? '读取失败' }, cors);
  }
}

async function uploadCarouselImage(req, res, url, cors) {
  try {
    const buf = await readRawBody(req, MAX_IMAGE_BYTES + 1);
    const saved = saveCarouselImage(url.searchParams.get('name'), buf);
    return json(res, 200, {
      ok: true, name: saved.name, bytes: saved.bytes, mime: saved.mime,
      url: carouselImageUrl(saved.name, PORT),
    }, cors);
  } catch (e) {
    const msg = e?.message ?? '上传失败';
    return json(res, binaryErrStatus(e), { ok: false, error: msg, message: msg }, cors);
  }
}

/** 一次体检最多测几个代理（防「一个请求串行打几小时」）+ 总预算；超预算的如实报进 skippedByBudget */
const HEALTH_MAX_IDS = 100;
const HEALTH_BUDGET_MS = 5 * 60 * 1000;

const server = http.createServer(async (req, res) => {
  // 访问日志：所有出口（200 / 401 / 403 / 404 / 500、以及流式图片响应）最后都会触发 res 的
  // finish 事件，所以只在这里挂一次即可，不必在每个 return 前手写 —— 也就不可能漏掉某个分支。
  if (LOG.http) {
    const startedAt = Date.now();
    res.on('finish', () => {
      const line = `${req.method} ${req.url ?? '/'} → ${res.statusCode} ${Date.now() - startedAt}ms`;
      if (res.statusCode >= 500) httpLog.error(line);
      else if (res.statusCode >= 400) httpLog.warn(line);
      else httpLog.debug(line);
    });
  }
  // 整个处理体都在 try 内：任何未预期异常都不能让进程退出（曾因畸形 URL 崩溃过）
  //
  // `cors` 提到 try 外：**错误分支也要带上白名单里的 ACAO**。否则浏览器把 500 当成 CORS 失败，
  // 前端只能显示「Network Error」，用户看不到真正的原因（登录过期 / 代理不可用这类可操作信号）。
  // 对非白名单来源 corsHeaders 仍返回空 —— 403 的响应头行为一字未改。
  let cors = corsHeaders(req.headers.origin);
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const origin = req.headers.origin;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }

    // 来源存在但不在白名单 → 直接拒绝（防止「简单请求」绕过预检产生副作用）
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      // 诊断（安全网）：扩展来源被拒时给出一行可定位日志 ——
      // 若扩展 ID 与后端白名单不一致，这条会立刻指出到底收到的是哪个来源。
      if (origin.startsWith('chrome-extension://')) {
        console.warn('[cors] 拒绝未授权扩展来源 ' + origin + '（如为你的采集扩展，把它加到 ALLOWED_ORIGINS）');
      }
      return json(res, 403, { ok: false, error: '来源不允许', message: '来源不允许' }, cors);
    }

    // 握手：前端用它换取访问令牌（只放行本机前端来源；恶意页面读不到响应）
    if (url.pathname === '/api/handshake') {
      return json(res, 200, { token: API_TOKEN }, cors);
    }

    // 健康探针（免鉴权）：给 scripts/check-server-fresh.mjs 判断「跑着的服务是不是旧代码」。
    // 只回启动时刻这类非敏感信息，不回令牌、不回配置。
    if (url.pathname === '/api/health') {
      return json(res, 200, { ok: true, startedAt: SERVER_STARTED_AT, pid: process.pid }, cors);
    }

    // 其余接口一律要求令牌
    if (req.headers['x-api-token'] !== API_TOKEN) {
      return json(res, 401, { ok: false, error: '缺少或错误的 X-API-Token', message: '缺少或错误的 X-API-Token' }, cors);
    }

    // 二进制接口（图片预览 / 参考图上传）要在统一 JSON 序列化之前处理掉
    if (url.pathname === '/api/pod-workbench/image') {
      return streamWorkbenchImage(res, url, cors);
    }
    // 抠图产物缩略：同样是二进制，不能走 JSON 通道
    if (url.pathname === '/api/cutout/state' && url.searchParams.get('thumb')) {
      return streamCutoutThumb(res, url, cors);
    }
    // 抠图原图缩略（待抠的就是这张）
    if (url.pathname === '/api/cutout/state' && url.searchParams.get('src')) {
      return streamCutoutSource(res, url, cors);
    }
    // 套图产物/原图缩略：同样是二进制，不能走 JSON 通道（必须在 matchRoute 之前）
    if (url.pathname === '/api/pattern-swap/upload' && req.method === 'POST') {
      return uploadSwapImage(req, res, url, cors);
    }
    if (url.pathname === '/api/pattern-swap/image') {
      return streamSwapImage(res, url, cors);
    }
    if (url.pathname === '/api/pattern-swap/preset-image') {
      try {
        const abs = presetImagePath(url.searchParams.get('file'));
        const buf = fs.readFileSync(abs);
        const ext = String(abs).slice(String(abs).lastIndexOf('.')).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.bmp' ? 'image/bmp' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...cors });
        return res.end(buf);
      } catch (e) {
        return json(res, 404, { ok: false, error: e?.message ?? '读取失败' }, cors);
      }
    }
    if (url.pathname === '/api/cutout/ref') {
      return req.method === 'POST' ? uploadCutoutRef(req, res, url, cors) : streamCutoutRef(res, url, cors);
    }
    if (url.pathname === '/api/suit/state' && url.searchParams.get('thumb')) {
      return streamSuitThumb(res, url, cors);
    }
    if (url.pathname === '/api/suit/state' && url.searchParams.get('src')) {
      return streamSuitSource(res, url, cors);
    }
    if (url.pathname === '/api/sensenova/image') {
      return streamImage(res, url, cors, snReadGalleryImage);
    }
    if (url.pathname === '/api/sensenova/ref') {
      return req.method === 'POST' ? uploadRef(req, res, url, cors) : streamImage(res, url, cors, snReadRef);
    }
    // 轮播图（用户在批量编辑里上传的图）：同样是二进制，不能走 JSON 通道 ——
    // base64 要涨 1/3，而全局 MAX_BODY_BYTES 是 1MB，几张几 MB 的图必被 413。
    if (url.pathname === '/api/collect/carousel-image') {
      return req.method === 'POST' ? uploadCarouselImage(req, res, url, cors) : streamCarouselImage(res, url, cors);
    }

    const hit = matchRoute(req.method, url.pathname);
    if (!hit) return json(res, 404, { ok: false, error: 'Not Found', message: 'Not Found' }, cors);

    const body = req.method === 'POST' ? await readBody(req) : {};
    const result = await hit.handler(url, hit.params, body);
    json(res, 200, result, cors);
  } catch (e) {
    // proxy-db.mjs 抛带 code 的业务错误（INVALID_INPUT / NOT_FOUND / SUBNET_OVERFLOW）——
    // 映射成 4xx 并把原文透出，否则用户只会看到「内部错误」，不知道该改什么。
    // 持久层抛的带 code 业务错误 → HTTP 状态；映射在这里，并把原文透出，
    // 否则用户只会看到「内部错误」，不知道该改什么。
    // 覆盖两个模块：proxy-db（INVALID_INPUT / NOT_FOUND / SUBNET_OVERFLOW / INSUFFICIENT_POINTS / COUNTRY_UNRESOLVED）
    // 与 account-db（ACCOUNT_NOT_FOUND / ACCOUNT_ID_TAKEN）。
    const DB_ERROR_STATUS = {
      INVALID_INPUT: 400, NOT_FOUND: 404, SUBNET_OVERFLOW: 409,
      INSUFFICIENT_POINTS: 402, COUNTRY_UNRESOLVED: 400,
      ACCOUNT_NOT_FOUND: 404, ACCOUNT_ID_TAKEN: 409,
      // collect-carousel（轮播图编辑）：商品/详情缺失 404，入参不合法 400，图片过大 413
      CAROUSEL_NOT_FOUND: 404, CAROUSEL_INVALID: 400, IMAGE_TOO_LARGE: 413,
      // throttle：限流状态文件损坏/结构不对 —— 409（自己的状态需要人来处理，不是服务端 bug），
      // 映射成非 500 才能把「该删哪个文件」的原文透出（500 会被掩成「内部错误」）
      THROTTLE_STATE_CORRUPT: 409,
    };
    const status = (e instanceof ApiError || e instanceof WorkbenchError || e instanceof SensenovaError)
      ? e.status
      : (DB_ERROR_STATUS[e?.code] ?? 500);
    console.error(`[unhandled ${req.method} ${req.url}]`, e);
    // 默认不回内部原文（避免泄漏路径/SQL/接口细节）；但「可操作的业务信号」必须透出，
    // 否则前端只剩「内部错误」，用户不知道该去重新登录还是等限流恢复。
    const ACTIONABLE = /登录过期|请重新登录|Invalid Login State|登录已失效|请求频繁|频率|frequent|Try Again Later|未登录|没有店铺|Cookies|数据库被占用|无法读取 Temu/i;
    const text = e.message ?? '';
    const msg = status !== 500 ? text : (ACTIONABLE.test(text) ? text.slice(0, 200) : '内部错误');
    try {
      // 失败响应统一带 `ok:false + message`（message 与 error 同值）：
      //   · error  —— 既有前端拦截器（src/api/http.js 读 data.error）与既有断言仍在用，一字未改
      //   · ok/message —— 统一“成败判别 + 可展示文案”口径，调用方不必分辨 4xx/5xx 就能提示用户
      if (!res.headersSent) json(res, status, { ok: false, error: msg, message: msg }, cors);
      else res.end();
    } catch { /* 响应已不可写，忽略 */ }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`API server: http://${HOST}:${PORT}（仅本机可访问）`);
  console.log(`profile: ${PROFILE}`);
  console.log(`mallId: ${MALL_ID}`);
  // 上面三行是既有对外口径（文档/自检都在用），一字未改；下面只补排查用的环境信息
  log.info(`启动完成 · node ${process.version} pid=${process.pid}`);
  log.info(`cwd=${process.cwd()} db=${process.env.TEMU_DB_PATH ?? '(默认 data/temu.db)'}`);
  log.info(`日志：${LOG.dir} 级别=${LOG.level} HTTP访问日志=${LOG.http ? '开' : '关'} 保留=${LOG.keepDays}天`);
  // 自动抠图图源：服务端定时从淘金出海拉「待整理」订单图（关掉页面也在拉）
  startPullScheduler();
  // 每分钟补一次回填：同 SKC 复用产物的新订单不会再抠，出图时回填覆盖不到，靠这里补。
  // 只看「自动回填」开关（requireEnabled），没待补的单时不发任何请求。
  // 原先这活挂在「服务端自动抠图」的定时器里；那个功能已下线（无 UI 入口、默认关、永远 skip），
  // 但它兼着的回填补漏必须留着，所以搬到这里。
  setInterval(() => {
    sweepPush({ dryRun: false, requireEnabled: true, reason: 'schedule' }).catch(() => { /* 台账里已记录 */ });
  }, 60 * 1000).unref?.();
  startCompareInjector();   // 淘金专用窗口：注入「推送前核对」面板（只读，不写淘金数据）
});
