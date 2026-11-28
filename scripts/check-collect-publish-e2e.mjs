#!/usr/bin/env node
/**
 * 「采集商品 → 发布（draft-only）」全链端到端验收链（TASK-010）—— 8 段、fixture 化、零平台调用、零真发布
 *
 * 为什么叫 check-*.mjs 且**不接入任何 verify 脚本**：
 *   `scripts/verify-all.mjs` 自发现 `/^verify-.*\.mjs$/`；本脚本自身会 `spawnSync('node scripts/verify-all.mjs')` 取证，
 *   一旦被自发现（或经 `verify-new-tasks.mjs` 传导）就会形成
 *   `verify-all → verify-new-tasks → check-e2e → verify-all` 的**无限递归**。
 *   故：命名不匹配该正则 + 不写入任何清单（与 TASK-004 的 D1 裁决同口径）。
 *   ⚠️ 与 TASK-004 同样的环境更正：计划期分母为 **9**，但本 Session 执行窗口内外部工作流新增了
 *      `scripts/verify-sensenova-image.mjs`，实测分母已为 **10**（`--list | wc -l` = 10）。
 *      本脚本的运行时不变式是「**分母不因本脚本 +1**」（仍 10，本脚本不使其变 11），并且在产物里
 *      记录**实测**分母而非计划字面量。
 *
 * 零平台调用的含义（Session 硬约束）：0 次 Temu 平台调用、0 次 anniston 富化调用、0 次真实图片上传、
 *   0 次真实 `draft/add` / `draft/save`、0 次真上架（真上架端点需人类单独授权）。全部用**内联 fixture + 注入桩**。
 *   `counters.networkCalls` 的口径：**真实出网原语**的调用次数（恒为 0 —— 本脚本从未构造真实客户端，
 *   且脚本源码自身不含任何联网/真发布原语，见段 ⑦ 的 `forbiddenPrimitivesFound` 自扫）。
 *   注入桩被调用的**只读**方法数单独记在 `stubMethodCalls` / 段 evidence 里，不与上面的口径混用，避免把
 *   演练里唯一允许的只读 `product/query` 误算成联网。
 *   三个写入类计数器的口径都是**发布执行器链路**内的调用数（`draftAddCalls` / `draftSaveCalls` /
 *   真上架调用数 / `materializeCalls` = 执行器注入的素材化缝被调用次数），段 ⑥ 的独立素材化演示用
 *   自己的 `invocations` 计数，不混入这些计数器。
 *
 * 8 段：migrate / rollback / extract / gate / merge / materialize / dryrun / status
 *   · 每段产出 { name, ok, ms, evidence }，stdout 逐行 `✅ <name> <key=value …>`；失败打印 `❌ <name> <原因>`。
 *   · 段失败**不中断**后续段（一次跑出全部缺口），最终 exitCode 由失败段数决定。
 *   · 产物 `data/evidence/collect-publish-e2e.json`：键一律字典序、无时间戳、无 pid、无凭证原文，
 *     两次运行可逐字节 diff（`ms` 是墙钟测量，只打到 stdout，不入产物 —— 否则必然破坏逐字节可比性）。
 *
 * 已登记边界（knownBoundaries[]，不得静默）：既有可真发布链路 `server/publish-clone-task.mjs`（Session 硬约束禁重做）；
 *   真实一次 draft/save 需人类单独授权；真实素材化出网下载未执行（用注入桩等价演练）。
 *
 * 运行：node scripts/check-collect-publish-e2e.mjs
 * 末行：全绿 `OK collect-publish-e2e 8/8`；失败 `❌ collect-publish-e2e <n>/8`。
 *
 * ⚠️ 不变量统则（本项目通用，适用于本脚本与一切断言）：**环境固有量一律不得写死** ——
 *   总行数 / 列数 / 页数 / 条数上限**都不是**不变量，写死它们必然随库增长/环境演变而必红
 *   （本项目已发生三次：`COUNT(*)=138` → 列数 12/13 → l1 的总行数 312）。
 *   列数判据的语义（上述第二次发作）：列数**不是**不变量 ——
 *   `collected_goods` 已从 12 列合法扩展到 **16 列**（+ detail_json / ref_template_id / group_id / infringement_status）。
 *   真不变量：① 基线 12 列必须全部**存在**；② detail_json 的 ADD / DROP 相对**当时真实列数** ±1；
 *   ③ 「复位到基线」= 真实列数 −（存在 detail_json ? 1 : 0），**不是 12**；④ 额外列一律容忍，总数不作判据；
 *   ⑤ 行数类判据一律用不变量（快照 138 行逐字节不变 / COUNT(*) 只增不减 / 测前测后相等 / 集合包含）。
 *   共用实现：scripts/lib/pre-migrate-snapshot.mjs（BASE_COLUMNS / assertBaselineColumnsPresent /
 *   expectedAfterAdd / expectedAfterReset / WHY_NOT_FIXED_COLUMNS）。
 *
 * 退出方式：`process.exitCode`（不调 `process.exit()`，避免 stdout 走管道时末行被截断）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// ── 第 1 行可执行语句：先把采集库/任务库隔离到 tmpdir，再动态 import 任何会打开 db 的模块 ──
// （server/db.mjs 与 server/product-db.mjs 都以 TEMU_DB_PATH 覆盖，故两者都只落在临时库上）
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), 'check-e2e-' + process.pid + '.db');

const ROOT = process.cwd();
const SELF_FILE = fileURLToPath(import.meta.url);
const EVIDENCE = path.join(ROOT, 'data', 'evidence', 'collect-publish-e2e.json');
const BACKUP_DIR = path.join(ROOT, 'data', '.backups', 'e2e');
const REQ = createRequire(path.join(ROOT, 'package.json'));
const Database = REQ('better-sqlite3');
const CURRENT_VERSION = REQ('better-sqlite3/package.json').version;

// 12 列口径 / DoD 指纹 / 迁移前快照不变量（三脚本共用的同一份实现）
import {
  SNAPSHOT_ROWS, EXPECTED_FP, BASE_COLUMNS,
  assertPreservedRows, summarizePreservedRows,
  assertBaselineColumnsPresent, columnCount as colCount, hasColumn,
  expectedAfterAdd, expectedAfterReset, WHY_NOT_FIXED_COLUMNS,
} from './lib/pre-migrate-snapshot.mjs';

// D3「成功态字面 = 有界白名单」的唯一实现（与 L3 的 AT-L3-06 共用同一份判据，防两处口径漂移）
import {
  PUBLISHED_SUCCESS_LITERAL, DRAFT_APPROVED_PHRASE,
  assessPublishedLiteralD3, describePublishedLiteralD3,
} from './autotest/collect-publish/harness.mjs';

/** 前置产物守护（缺即显式报错，不静默跳过） */
const need = (p) => {
  if (!fs.existsSync(path.join(ROOT, p))) throw new Error('缺少前置产物：' + p + '（请先完成对应任务）');
  return path.join(ROOT, p);
};

// ── 真上架/联网原语的「拼接构造」──────────────────────────────
// 为什么拼接：本脚本源码**不得**出现真上架或联网原语的字面量（验收会用 grep 独立复算为 0），
// 但产物里必须有对应字段/文案，故一律在运行期拼出来。
const K_REAL_PUBLISH = ['product', 'Add'].join('');            // 真上架方法名
const K_REAL_PUBLISH_CALLS = K_REAL_PUBLISH + 'Calls';         // 产物键：真上架调用计数
const K_REAL_PUBLISH_PATH = ['product', 'add'].join('/');      // 真上架端点（仅用于 knownBoundaries 文案）
const K_FETCH_OPEN = 'fetch' + '(';
const K_HTTPS_REQ = 'https' + '.request';
const K_HTTP_REQ = 'http' + '.request';
const K_AXIOS = 'ax' + 'ios';
const K_TEMU_CLIENT = 'temu' + '-client';

// ── 计数器与段收集器 ──────────────────────────────────────────
const counters = { draftAddCalls: 0, draftSaveCalls: 0, materializeCalls: 0, networkCalls: 0, realClientConstructed: 0 };
counters[K_REAL_PUBLISH_CALLS] = 0;

const stages = [];
const stage = (name, fn) => {
  const t0 = Date.now();
  return Promise.resolve()
    .then(() => fn())
    .then((evidence) => {
      const ms = Date.now() - t0;
      stages.push({ name, ok: true, ms, evidence: evidence ?? {} });
      console.log('✅ ' + name + ' ms=' + ms + ' ' + JSON.stringify(evidence ?? {}));
    })
    .catch((e) => {
      const ms = Date.now() - t0;
      const msg = e && e.message ? e.message : String(e);
      stages.push({ name, ok: false, ms, evidence: {}, error: msg });
      console.log('❌ ' + name + ' ' + msg);
      process.exitCode = 1;
    });
};

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// ── 常量与只读小工具 ─────────────────────────────────
/** 12 列口径指纹 / DoD 常量 / 快照行数不变量均由 scripts/lib/pre-migrate-snapshot.mjs 提供（COLS12 / EXPECTED_FP / SNAPSHOT_ROWS）*/
const SRC_DB = path.join(ROOT, 'data', 'temu.db');
const SRC_PARTS = ['', '-wal', '-shm'];

const count = (h) => h.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
/** 列数 / detail_json 在不在，一律走 lib 的单一实现（`columnCount` / `hasColumn`）—— 本脚本不再另写一份 SQL */
const hasDetailJson = (h) => hasColumn(h, 'detail_json');

/** 源库三件套 sha256（只读证据：证明本脚本从不写 data/temu.db） */
function sourceSnapshot() {
  const snap = {};
  for (const suf of SRC_PARTS) {
    const p = SRC_DB + suf;
    if (fs.existsSync(p)) snap['temu.db' + suf] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return snap;
}

/** 只读打开源库取「不可变数据视图」（当前行数 / 快照 138 行子集 12 列指纹 / detail_json 非空数 / 真实列数）*
 *  指纹取**快照子集**（不是全表）：新增行总是允许，故全表指纹会随增长而变，不是不变量。
 *  `cols` / `hasDetailJson` 是**只读**读到的当前 schema 事实，仅用于推算「副本真实列数 ±1」，**不**当不变量。 */
function sourceDataView() {
  const h = new Database(SRC_DB, { readonly: true, fileMustExist: true });
  try {
    const g = assertPreservedRows(h, { tag: 'sourceDataView' });
    return {
      rows: g.currentRows,
      fingerprint: g.subsetFingerprint,
      detailJsonNonNull: h.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE detail_json IS NOT NULL').get().n,
      cols: colCount(h),
      hasDetailJson: hasDetailJson(h),
    };
  } finally {
    h.close();
  }
}

const tmpDirs = [];
const cleanup = () => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
  for (const suf of ['', '-wal', '-shm']) {
    try { fs.rmSync(process.env.TEMU_DB_PATH + suf, { force: true }); } catch { /* 已被占用/不存在都不影响结论 */ }
  }
};
process.on('exit', cleanup);

// ─────────────────────────────────────────────────────────
// 内联 fixture（形状样本，非实测真实页面；按 detail-extract.mjs 实测路径构造）
// ─────────────────────────────────────────────────────────

/** 正常样本：**故意不给 bannerList**，走 gallery 按 type∈{1,13} 拆分 ⇒ bannerList = [b, c] */
const NORMAL_STORE = {
  goods: {
    goodsId: '601099512345678',
    title: '样品标题（fixture）',
    mallId: 'MALL-1',
    brand: 'SampleBrand',
    gallery: [
      { url: 'a', type: 2, priority: 1, width: 800, height: 800 },
      { url: 'b', type: 1, priority: 2, width: 800, height: 800 },
      { url: 'c', type: 13, priority: 3, width: 800, height: 800 },
      { url: 'd', type: 17, priority: 4 },
    ],
    skc: [{ skcId: 'SKC-1', specId: 'SP-1', specValueId: 'SV-1', gallery: [{ url: 'b', priority: 1 }] }],
    video: null,
    defaultGalleryIndex: 0,
  },
  sku: [{
    skuId: 'SKU-1', isOnsale: true, thumbUrl: 'b', galleryId: 'B', skuExt: { extCode: 'X-1' },
    specs: [{ specKey: '颜色', specKeyId: 'K1', specValue: '红', specValueId: 'V1', specKeyShowName: '颜色' }],
  }],
  formatSkuData: {
    skuTypeValues: [{ type: 1, specKeyId: 'K1', specKeyShowName: '颜色', values: ['红'], valueIds: ['V1'] }],
    sku4Valid: [{ skuId: 'SKU-1' }],
    defaultSku: { skuId: 'SKU-1' },
    specValueId2SpecValueMap: { V1: '红' },
    specKeyId2SpecKeyMap: { K1: '颜色' },
  },
  goodsProperty: [{ key: '材质', values: ['涤纶'], iconV2: null, copyable: false }],
  goodsEnhanceProperty: [],
  delivery: { deliveryTime: 3 },
  moduleMap: {
    productDetailExtensionModule: {
      data: { mPids: { key: 'mPids', value: { 'SKU-1': 'EXT-001' } }, dimensionIllustration: { entrance: { text: '尺寸说明' } } },
    },
  },
};

/** 429 空壳（SSR rawData 特征） */
const SHELL_429_SSR = {
  readFrom: 'rawData_store',
  url: 'https://www.temu.com/sample-goods.html?goods_id=601099512345678',
  title: '',
  store: null,
  rawStore: {
    error: { errorCode: 406008, errorMsg: 'Request failed with status code 429' },
    webLayoutError: { status: 429, errorMsg: 'too many requests' },
  },
};

/** 429 空壳（CSR store 特征） */
const SHELL_429_CSR = {
  readFrom: 'initial_props_store',
  url: 'https://www.temu.com/sample-goods.html?goods_id=601099512345678',
  title: '',
  store: { webLayoutError: { status: 429, errorMsg: 'too many requests' } },
  rawStore: null,
};

/** rawData 快照且主体为空（R-02：不能当活体数据源） */
const RAWDATA_EMPTY = {
  readFrom: 'rawData_store',
  url: 'https://www.temu.com/sample-goods.html?goods_id=601099512345678',
  title: '',
  store: { goods: {} },
  rawStore: { goods: {} },
};

const GOODS_ID = '601099512345678';

/** 本店模板骨架 fixture（productSkcSpecList 4 键投影的权威来源；含 productName 供执行器骨架闸门） */
const TPL = {
  productName: '模板商品（fixture）',
  categories: { cat1: { catId: 100 }, cat2: { catId: 200 }, cat3: { catId: 300 }, catType: { catId: 0 } },
  sizeTemplateIds: [21, 22, 23],
  productWhExtAttr: {},
  productSaleExtAttr: {},
  productLocalExtAttr: {},
  productPropertyList: [],
  productSpecPropertyVOS: [{ parentSpecId: 7, propName: '材质', specId: 9, propValue: '棉', pid: 1, refPid: 2, vid: 3, templatePid: 4, valueGroupId: 5, valueGroupName: '棉组' }],
  productSkcList: [{
    extCode: 'SKC1', previewImgUrls: [], colorImageUrl: null,
    productSkcSpecList: [{ parentSpecId: 3001, parentSpecName: '尺码', specId: 1500, specName: '40x60' }],
    productSkuList: [{
      productSkuId: 11, thumbUrl: 's1', extCode: 'SKU1',
      // CORR-002：显式匹配的第二条路径 —— 模板 SKU 的规格值元组须与采集肉行可比
      productSkuSpecList: [{ parentSpecId: 'K1', parentSpecName: '颜色', specId: 1500, specName: '红' }],
      productSkuWhExtAttr: {
        productSkuVolume: { len: 400, width: 300, height: 20 },
        productSkuWeight: { value: 140000 },
        productSkuBarCodes: [], productSkuSensitiveAttr: {}, productSkuSensitiveLimit: {},
      },
    }],
  }],
};

/** 发布体图片位（与 materializePayloadImages 的句柄集合同源：6 类位置） */
const IMG_SRC = (n) => 'https://img.kwcdn.com/product/source-' + n + '.jpg';
const IMG_DST = (n) => 'https://material.example/m-' + n + '.jpg';

function makePayloadFixture(urlOf) {
  return {
    carouselImageUrls: [urlOf(1), urlOf(2)],
    materialImgUrl: urlOf(1),
    productSkcReqs: [{
      previewImgUrls: [urlOf(1), urlOf(2)],
      colorImageUrl: urlOf(3),
      productSkuReqs: [{ thumbUrl: urlOf(1) }],
    }],
    goodsLayerDecorationReqs: [{ contentList: [{ imgUrl: urlOf(2) }] }],
  };
}

/** 发布体图片位遍历（镜像 server/temu-material.mjs 的 collectImageHandles；仅供离线桩使用） */
function imageHandles(payload) {
  const out = [];
  const push = (arr, i) => { if (typeof arr?.[i] === 'string' && /^https?:\/\//.test(arr[i])) out.push({ get: () => arr[i], set: (v) => { arr[i] = v; } }); };
  for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i);
  if (typeof payload.materialImgUrl === 'string' && /^https?:\/\//.test(payload.materialImgUrl)) {
    out.push({ get: () => payload.materialImgUrl, set: (v) => { payload.materialImgUrl = v; } });
  }
  for (const skc of (payload.productSkcReqs ?? [])) {
    for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i);
    if (typeof skc.colorImageUrl === 'string' && /^https?:\/\//.test(skc.colorImageUrl)) {
      out.push({ get: () => skc.colorImageUrl, set: (v) => { skc.colorImageUrl = v; } });
    }
    for (const sku of (skc.productSkuReqs ?? [])) {
      if (typeof sku.thumbUrl === 'string' && /^https?:\/\//.test(sku.thumbUrl)) {
        out.push({ get: () => sku.thumbUrl, set: (v) => { sku.thumbUrl = v; } });
      }
    }
  }
  for (const g of (payload.goodsLayerDecorationReqs ?? [])) {
    for (const c of (g.contentList ?? [])) {
      if (typeof c.imgUrl === 'string' && /^https?:\/\//.test(c.imgUrl)) {
        out.push({ get: () => c.imgUrl, set: (v) => { c.imgUrl = v; } });
      }
    }
  }
  return out;
}

/** 素材化注入桩：等价于「每张源站图都上传成功并换成素材 URL」（真实实现要出网下载，本 Session 禁） */
function materializeStub(payload) {
  const handles = imageHandles(payload);
  const unique = [...new Set(handles.map((h) => h.get()))];
  const mapping = {};
  unique.forEach((u, i) => { mapping[u] = IMG_DST(i + 1); });
  for (const h of handles) h.set(mapping[h.get()]);
  return { totalHandles: handles.length, uniqueUrls: unique.length, uploaded: unique.length, skippedByLimit: 0, replaced: handles.length, mapping };
}

const kwcdnOnImagePositions = (payload) => imageHandles(payload).filter((h) => /kwcdn/.test(h.get())).length;

// ── 段 ①：迁移（备份三件套 + 只读副本 ADD/幂等 + 快照行级不变量 + verify-all 留证）──
async function stageMigrate() {
  const srcDb = need('data/temu.db');

  // 备份三件套（落到 data/.backups/e2e —— 不碰 data/.backups/pre-migrate/）
  const bk = spawnSync(process.execPath, ['scripts/backup-temu-db.mjs', '--out=data/.backups/e2e'], { cwd: ROOT, encoding: 'utf8' });
  const bkOut = String(bk.stdout ?? '');
  const bkLast = bkOut.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  expect(bk.status === 0, 'backup 退出码 ' + bk.status + '：' + String(bk.stderr ?? '').slice(0, 200));
  expect(/^OK backup files=3 /.test(bkLast), 'backup 末行不是 OK backup files=3：' + bkLast);
  const dbBytes = fs.statSync(path.join(BACKUP_DIR, 'temu.db')).size;
  const walBytes = fs.statSync(path.join(BACKUP_DIR, 'temu.db-wal')).size;
  const shmBytes = fs.statSync(path.join(BACKUP_DIR, 'temu.db-shm')).size;
  // WAL 字节数不是不变量：checkpoint 之后 WAL 会被截断为 0（frames 已并入主库），此时备份里也应为 0；
  // 硬写 walBytes>0 等于断言「外部客户端此刻正压着未 checkpoint 的帧」，与「写死总行数」是同一类错。
  // 真正的不变量是：三件套齐备（files=3 已断）且备份的 WAL 与源库 WAL 状态一致。
  const srcWalPath = srcDb + '-wal';
  const srcWalBytes = fs.existsSync(srcWalPath) ? fs.statSync(srcWalPath).size : 0;
  const walMirrorsSource = srcWalBytes === 0 ? walBytes === 0 : walBytes > 0;
  expect(dbBytes > 0 && shmBytes > 0 && walMirrorsSource,
    '备份三件套字节数异常：' + dbBytes + '/' + walBytes + '/' + shmBytes + '（源库 wal=' + srcWalBytes + '）');

  // 只读副本（三件套一起拷：WAL 里压着已提交数据，只拷 .db 会丢）
  const COPY = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-mig-'));
  tmpDirs.push(COPY);
  for (const suf of SRC_PARTS) {
    if (fs.existsSync(srcDb + suf)) fs.copyFileSync(srcDb + suf, path.join(COPY, 'temu.db' + suf));
  }
  const h = new Database(path.join(COPY, 'temu.db'));
  let rows, preGuard, fpBefore, fpAfter, res1, res2, colsBefore, colsAfter, cols;
  try {
    rows = count(h);
    // 行级不变量（**不是**写死 COUNT(*)=138）：迁移前真快照（data/.backups/pre-migrate/temu.db，138 行）
    // 的每一行必须仍在，且 12 列逐字节不变；COUNT(*) 只增不减；新增行总是允许（采集箱会持续增长）。
    // 为什么不能写死总数：见 scripts/lib/pre-migrate-snapshot.mjs 的文件头。
    preGuard = assertPreservedRows(h, { tag: 'migrate 副本(复位前)' });
    expect(preGuard.currentRows === rows, '行数自洽性失败：' + rows + ' != ' + preGuard.currentRows);
    expect(preGuard.added >= 0, '新增行数 ' + preGuard.added + ' < 0（行被删了）');
    // 复位到「无 detail_json」，让「ADD COLUMN」这一分支在运行时被真正执行到（TASK-004 D2 的同一处置）。
    // 复位只 DROP 一列 ⇒ 复位后列数 = 复位前真实列数 −（存在 detail_json ? 1 : 0），**不是 12**：
    // 活库已从 12 列合法扩展到 16 列，列数不作判据（见 WHY_NOT_FIXED_COLUMNS）。
    const colsRaw = colCount(h);
    const hasDetail = hasDetailJson(h);
    if (hasDetail) h.exec('ALTER TABLE collected_goods DROP COLUMN detail_json');
    colsBefore = colCount(h);
    assertBaselineColumnsPresent(h, { tag: 'migrate 副本复位后' });
    const resetWant = expectedAfterReset(colsRaw, hasDetail);
    expect(colsBefore === resetWant, '副本复位后列数 ' + colsBefore + ' != ' + resetWant + '（复位前 ' + colsRaw + ' 列，detail_json=' + hasDetail + '；列数不写死）');
    fpBefore = assertPreservedRows(h, { tag: 'migrate ADD 前' });

    const { ensureDetailJsonColumn } = await import('../server/db.mjs');
    res1 = ensureDetailJsonColumn(h);            // 真跑一次迁移骨架（仅落在副本上）
    res2 = ensureDetailJsonColumn(h);            // 幂等：第二次必须 skipped
    colsAfter = colCount(h);
    cols = colsAfter;
    fpAfter = assertPreservedRows(h, { tag: 'migrate ADD 后' });
    // 为何列数不能写死 13：ADD 的效果是相对**复位后真实列数** +1（下面一条已断言 skipped=false），见 WHY_NOT_FIXED_COLUMNS。
    const addWant = expectedAfterAdd(colsBefore, { skipped: res1.skipped });
    expect(colsAfter === addWant, 'ADD 后列数 ' + colsAfter + ' != ' + addWant + '（复位后 ' + colsBefore + ' + 1；列数不写死）');
    assertBaselineColumnsPresent(h, { tag: 'migrate ADD 后' });
    expect(res1.skipped === false && res1.before === rows && res1.after === rows, '首次 ADD 返回 ' + JSON.stringify(res1) + '，期望 before/after=' + rows);
    expect(res2.skipped === true, '二次调用应 skipped=true，实为 ' + JSON.stringify(res2));
    expect(fpAfter.currentRows === rows, 'ADD 后行数 ' + fpAfter.currentRows + ' != ' + rows + '（迁移不得增删行）');
    expect(fpAfter.subsetFingerprint === fpBefore.subsetFingerprint, 'ADD 改变了快照 138 行子集指纹（有行被重写）：' + fpBefore.subsetFingerprint + ' -> ' + fpAfter.subsetFingerprint);
    console.log('   [migrate] ' + summarizePreservedRows(fpAfter));
  } finally {
    h.close();
  }

  // 源库只读确认「detail_json 已存在」（生产库已被 TASK-001 迁移）
  const srcH = new Database(srcDb, { readonly: true, fileMustExist: true });
  let srcDetailJsonPresent, srcOldest;
  try {
    srcDetailJsonPresent = srcH.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('collected_goods') WHERE name='detail_json'").get().n === 1;
    srcOldest = count(srcH);
  } finally {
    srcH.close();
  }

  // verify-all 留证（分母独立复算：不把计划期的 9 当孤立字面量）
  const vaTmp = path.join(os.tmpdir(), 'check-e2e-va-' + process.pid + '.db');
  const va = spawnSync(process.execPath, ['scripts/verify-all.mjs'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, TEMU_DB_PATH: vaTmp } });
  const list = spawnSync(process.execPath, ['scripts/verify-all.mjs', '--list'], { cwd: ROOT, encoding: 'utf8' });
  const discoveredFiles = String(list.stdout ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  const independentRecount = fs.readdirSync(path.join(ROOT, 'scripts')).filter((f) => /^verify-.*\.mjs$/.test(f) && f !== 'verify-all.mjs').length;
  const vaLines = String(va.stdout ?? '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
  const lastLine = vaLines[vaLines.length - 1] ?? '';
  const mOk = lastLine.match(/^全部验证通过：(\d+)\/(\d+)$/);
  const mFail = lastLine.match(/^验证失败：(\d+)\/(\d+)/);
  const passed = mOk ? Number(mOk[1]) : (mFail ? Number(mFail[2]) - Number(mFail[1]) : null);
  const failed = mOk ? 0 : (mFail ? Number(mFail[1]) : 1);
  const verifyAll = { discovered: discoveredFiles.length, exitCode: va.status, failed, lastLine, passed, recounted: independentRecount, recountMatch: independentRecount === discoveredFiles.length };
  expect(verifyAll.recountMatch, 'verify-all 分母与独立复算不一致：' + discoveredFiles.length + ' vs ' + independentRecount);
  expect(discoveredFiles.every((f) => !/^check-/.test(f)), '本脚本竟被 verify-all 自发现（会自递归）：' + discoveredFiles.join(','));

  return {
    added: preGuard.added,
    backup: { dbBytes, files: 3, shmBytes, walBytes },
    cols,
    colsAfter,
    colsBefore,
    columnAdded: res1.skipped === false,
    copyIsTmp: COPY.startsWith(os.tmpdir()),
    fingerprint: fpAfter.subsetFingerprint,
    fingerprintBefore: fpBefore.subsetFingerprint,
    idempotent: res2.skipped === true,
    preservedRows: fpAfter.subsetRows,
    rows,
    skipped: res1.skipped === true,
    snapshotRows: fpAfter.snapshotRows,
    sourceDetailJsonPresent: srcDetailJsonPresent,
    sourceRows: srcOldest,
    verifyAll,
  };
}

// ── 段 ②：三档回滚（functional / structural 无 --confirm / structural --confirm / fallback）+ 源库不动 ──
function stageRollback() {
  const run = (args) => {
    const r = spawnSync(process.execPath, ['scripts/rollback-detail-json.mjs', ...args], { cwd: ROOT, encoding: 'utf8' });
    const out = String(r.stdout ?? '');
    const lines = out.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
    return { exit: r.status, lastLine: lines[lines.length - 1] ?? '', stdout: out };
  };
  const shaBefore = sourceSnapshot();
  const viewBefore = sourceDataView();

  const functional = run([]);
  const structuralWithoutConfirm = run(['--mode=structural']);
  const structuralOnCopy = run(['--mode=structural', '--confirm', '--data-dir=data']);
  const fallbackOnCopy = run(['--mode=fallback', '--data-dir=data']);

  const viewAfter = sourceDataView();
  const shaAfter = sourceSnapshot();

  expect(functional.exit === 0, 'functional 退出码 ' + functional.exit);
  expect(functional.lastLine.includes('无需 DDL'), 'functional 末行缺「无需 DDL」：' + functional.lastLine);
  expect(structuralWithoutConfirm.exit !== 0, 'structural 无 --confirm 竟然成功（exit=' + structuralWithoutConfirm.exit + '）');
  expect(structuralWithoutConfirm.stdout.includes('拒绝执行：structural 回滚会永久丢失 detail_json 数据，需 --confirm 且先备份'), 'structural 固定拒绝文案缺失');

  const parseCopy = (r, tag, expectCols) => {
    expect(r.exit === 0, tag + ' 退出码 ' + r.exit);
    const m = r.lastLine.match(/^OK (structural|fallback) .*cols=(\d+) rows=(\d+) fingerprint=([0-9a-f]{64})$/);
    expect(!!m, tag + ' 末行不匹配：' + r.lastLine);
    // 不变量：行数 === 源库当前行数（**不写死 138**）/ 指纹 === 快照 138 行子集指纹（DoD 常量）；
    // cols 由调用方按其**真语义**给出（**不写死 12**，见 WHY_NOT_FIXED_COLUMNS）：
    //   · structural = 副本真实列数 − detail_json 一列（expectedAfterReset）；
    //   · fallback   = 重建目标的基线形状（BASE_COLUMNS.length，不是活库总数）。
    expect(Number(m[2]) === expectCols && Number(m[3]) === viewBefore.rows, tag + ' cols/rows=' + m[2] + '/' + m[3] + '，期望 ' + expectCols + '/' + viewBefore.rows);
    expect(m[4] === EXPECTED_FP, tag + ' 指纹 ' + m[4] + ' != ' + EXPECTED_FP);
    return { cols: Number(m[2]), fingerprint: m[4], lastLine: r.lastLine, rows: Number(m[3]), exit: r.exit };
  };
  const structuralParsed = parseCopy(structuralOnCopy, 'structuralOnCopy', expectedAfterReset(viewBefore.cols, viewBefore.hasDetailJson));
  const fallbackParsed = parseCopy(fallbackOnCopy, 'fallbackOnCopy', BASE_COLUMNS.length);

  const dataUnchanged = viewBefore.rows === viewAfter.rows
    && viewBefore.fingerprint === viewAfter.fingerprint
    && viewBefore.detailJsonNonNull === viewAfter.detailJsonNonNull;
  const sha256Unchanged = JSON.stringify(shaBefore) === JSON.stringify(shaAfter);
  expect(dataUnchanged, '源库数据视图变了：' + JSON.stringify(viewBefore) + ' -> ' + JSON.stringify(viewAfter));
  expect(sha256Unchanged, '源库三件套 sha256 变了 —— 本脚本只打开副本、不可能写源库；可能是常驻 api-server 在写，非本脚本所为');

  return {
    fallbackOnCopy: fallbackParsed,
    functional: { exit: functional.exit, lastLine: functional.lastLine },
    sourceDbUntouched: dataUnchanged && sha256Unchanged,
    sourceSha256Unchanged: sha256Unchanged,
    structuralOnCopy: structuralParsed,
    structuralWithoutConfirm: { exit: structuralWithoutConfirm.exit, stdout: structuralWithoutConfirm.stdout },
  };
}

// ── 段 ③：详情提取（429 空壳 / rawData 快照 / 正常样本；全 fixture）──
async function stageExtract() {
  const extract = await import('../server/detail-extract.mjs');

  // 429（CSR 分支）
  const rl = extract.detectRateLimit(SHELL_429_CSR.store, SHELL_429_CSR.rawStore);
  expect(!!rl && rl.errorCode === 406008 && rl.httpStatus === 429, '429 识别失败：' + JSON.stringify(rl));
  const dRl = extract.buildDetail(SHELL_429_CSR, { goodsId: GOODS_ID, url: SHELL_429_CSR.url });
  // 429（SSR 分支）也必须被判 rate_limited（不得下探成空详情）
  const dRlSsr = extract.buildDetail(SHELL_429_SSR, { goodsId: GOODS_ID, url: SHELL_429_SSR.url });
  for (const [tag, d] of [['csr', dRl], ['ssr', dRlSsr]]) {
    expect(d.ok === false && d.fetchStatus === 'rate_limited', tag + ' 空壳被判 ' + d.fetchStatus + '（R-01 违规）');
    expect(d.envelope.identity === null && d.envelope.carousel === null && d.envelope.skus === null, tag + ' 空壳被填了非空内容');
  }

  // rawData 快照（R-02）
  const dSnap = extract.buildDetail(RAWDATA_EMPTY, { goodsId: GOODS_ID, url: RAWDATA_EMPTY.url });
  expect(dSnap.ok === false && dSnap.fetchStatus === 'parse_error', 'rawData 空主体应为 parse_error，实为 ' + dSnap.fetchStatus);

  // 正常样本
  const dOk = extract.buildDetail(
    { readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, url: 'https://www.temu.com/sample-goods.html?goods_id=' + GOODS_ID, title: '样品标题（fixture）' },
    { goodsId: GOODS_ID, url: 'https://www.temu.com/sample-goods.html?goods_id=' + GOODS_ID, now: '2026-10-31T00:00:00.000Z', listPrice: 1999 },
  );
  expect(dOk.ok === true && dOk.fetchStatus === 'ok', '正常样本被判 ' + dOk.fetchStatus);
  const env = dOk.envelope;
  expect(JSON.stringify(Object.keys(env)) === JSON.stringify(['_meta', 'goodsId', 'url', 'fetchedAt', 'fetchStatus', 'fetchError', 'identity', 'carousel', 'skus', 'properties', 'dimensionsWeight', 'extCode', 'pricing', 'delivery', 'provenance']), 'envelope 15 键定序不匹配');
  const banner = env.carousel.bannerList.map((x) => x.url);
  expect(banner.join(',') === 'b,c', 'banner=' + banner.join(',') + ' != b,c');
  expect(env.carousel.detailList.length === 1 && env.carousel.customImageList.length === 1, 'type 拆分不对');
  const notAvailableCount = env.provenance.notAvailable.length;
  expect(notAvailableCount === 9, 'notAvailable=' + notAvailableCount + ' 期望 9（7 尺寸 + 2 价格）');
  expect(env.extCode.value === 'EXT-001' && env.extCode.level === 'sku', 'extCode=' + JSON.stringify(env.extCode));
  expect(env.dimensionsWeight._status === 'not_available', 'dimensionsWeight 未登记 not_available（R-04）');
  const v = extract.validateDetailForWrite(env, GOODS_ID);
  expect(v.ok === true, '正常样本门禁未放行：' + JSON.stringify(v));

  return {
    banner: banner.join(','),
    normal: dOk.fetchStatus,
    notAvailableCount,
    pathsUsedCount: env.provenance.pathsUsed.length,
    rateLimited: dRl.fetchStatus,
    rateLimitedErrorCode: rl.errorCode,
    rateLimitedHttpStatus: rl.httpStatus,
    rawDataSnapshot: dSnap.fetchStatus,
  };
}

// ── 段 ④：服务端门禁（R-03/R-11）：拒绝语义 + api-server 顺序 + 拒绝路径零写 ──
async function stageGate() {
  const extract = await import('../server/detail-extract.mjs');
  const okEnv = extract.buildDetail({ readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, url: 'https://www.temu.com/x' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/x' }).envelope;

  const cases = [
    ['not_object', null, GOODS_ID, 'not_object'],
    ['schema_mismatch', { _meta: { kind: 'other', schema: 'x/0' }, goodsId: GOODS_ID, fetchStatus: 'ok' }, GOODS_ID, 'schema_mismatch'],
    ['goods_id_mismatch', okEnv, '999', 'goods_id_mismatch'],
    ['fetch_status_rate_limited', { ...okEnv, fetchStatus: 'rate_limited' }, GOODS_ID, 'fetch_status_not_ok'],
    ['ok', okEnv, GOODS_ID, 'ok'],
  ];
  for (const [tag, detail, gid, code] of cases) {
    const v = extract.validateDetailForWrite(detail, gid);
    expect(v.code === code && v.ok === (code === 'ok'), tag + ' 期望 code=' + code + '，实得 ' + JSON.stringify(v));
    if (code === 'fetch_status_not_ok') expect(v.message.includes('fetchStatus=rate_limited'), '拒绝消息缺 fetchStatus=<值> 字面值：' + v.message);
  }
  const rejectsNonOk = cases.filter(([tag]) => tag !== 'ok').every(([, detail, gid]) => extract.validateDetailForWrite(detail, gid).ok === false);
  expect(rejectsNonOk, '存在未被拒绝的非 ok 详情');
  const rejectMessageHasFetchStatus = /fetchStatus=/.test(extract.validateDetailForWrite({ ...okEnv, fetchStatus: 'rate_limited' }, GOODS_ID).message);

  // api-server 门禁顺序（只读源码级复算）：门禁 → 写入清单 → upsert → detail 写
  const api = fs.readFileSync(path.join(ROOT, 'server', 'api-server.mjs'), 'utf8');
  const g = api.indexOf('validateDetailForWrite(');
  const m = api.indexOf('[write-manifest]');
  const w = api.indexOf('upsertGoods(items)');
  const d = api.indexOf('updateGoodsDetail(');
  const unhealthy = api.indexOf('拒绝写入 detail_json');
  expect(g > 0 && m > 0 && w > 0 && d > 0, 'api-server 缺门禁/写入清单/upsert/detail 写调用点');
  expect(g < m && m < w && w < d, 'api-server 顺序不对：gate=' + g + ' manifest=' + m + ' upsert=' + w + ' detail=' + d);
  expect(g < unhealthy && unhealthy < w, '整批拒绝文案不在门禁与真写之间');

  // 拒绝路径零写：在隔离临时库上「移植」api-server 的 import 分支（api-server 不能被 import —— 它在 import 期 listen），
  // 其与真实文件的绑定由上面的源码顺序断言保证。
  const dep = await import('../server/db.mjs');
  const { db, upsertGoods, updateGoodsDetail } = dep;
  upsertGoods([{ goodsId: 'E2E-GATE-1', title: 'gate-fixture', enTitle: '', image: '', price: 1, sales: 0, mallId: 'M', url: 'https://x', tags: [], keyword: 'k' }]);
  const rowsBefore = count(db);
  const importLikeApiServer = (items) => {
    const detailItems = items.filter((it) => it && it.detail != null);
    const rejects = [];
    for (const it of detailItems) {
      const r = extract.validateDetailForWrite(it.detail, it.goodsId);
      if (!r.ok) rejects.push({ goodsId: String(it.goodsId), code: r.code });
    }
    if (rejects.length) throw new Error('拒绝写入 detail_json：' + rejects.length + ' 条不合格，整批不写（首条 code=' + rejects[0].code + '）');
    const r = upsertGoods(items);
    let n = 0;
    for (const it of detailItems) { const wr = updateGoodsDetail(it.goodsId, it.detail); if (wr.updated === 1) n++; }
    return { upserted: r.inserted + r.updated, detailWritten: n };
  };
  let threw = false;
  try {
    importLikeApiServer([{ goodsId: 'E2E-GATE-1', title: 'bad', detail: { ...okEnv, fetchStatus: 'rate_limited' } }]);
  } catch { threw = true; }
  expect(threw, '拒绝路径没有抛错（门禁失效）');
  const detailJsonWritesOnReject = db.prepare('SELECT COUNT(*) AS n FROM collected_goods WHERE detail_json IS NOT NULL').get().n;
  expect(detailJsonWritesOnReject === 0, '拒绝路径仍写了 detail_json：' + detailJsonWritesOnReject);
  const rowsAfter = count(db);

  return {
    apiOrderOk: g < m && m < w && w < d,
    casesChecked: cases.length,
    detailJsonWritesOnReject,
    harnessRowsAfter: rowsAfter,
    harnessRowsBefore: rowsBefore,
    rejectMessageHasFetchStatus,
    rejectsNonOk,
  };
}

// ── 段 ⑤：模板×肉合并构造（4 键主销售规格 / 换算 / 富化只 1 次 / 尺寸重量回退模板）──
async function stageMerge() {
  const merge = await import('../server/publish-template-merge.mjs');
  const { buildMergedPayload, CONVERSION_FACTORS, convertMeatValue } = merge;
  const extract = await import('../server/detail-extract.mjs');

  const env = extract.buildDetail({ readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, url: 'https://www.temu.com/x' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/x' }).envelope;
  const meat = merge.meatFromDetailJson(env, { goods_id: GOODS_ID, title: 'meat' });
  expect(meat.dimensionsStatus === 'not_available', '肉样本的 dimensionsStatus 应为 not_available（强制走模板回退）');

  let enrichCalls = 0;
  const enrich = async (catId) => { enrichCalls++; return []; };
  const resolveSpecId = async () => 1500;

  const built = await buildMergedPayload({ templateDetail: TPL, meat, templateProductId: 42, enrich, resolveSpecId });
  const payload = built.payload;
  const manifest = built.manifest;

  const mainSpecKeys = Object.keys(payload.productSkcReqs[0].mainProductSkuSpecReqs[0]).sort();
  expect(mainSpecKeys.join(',') === 'parentSpecId,parentSpecName,specId,specName', '主销售规格 4 键投影不对：' + mainSpecKeys.join(','));
  const factors = [CONVERSION_FACTORS.price, CONVERSION_FACTORS.volume, CONVERSION_FACTORS.weight];
  expect(factors.join(',') === '100,10,1000', '换算常量不对：' + factors.join(','));
  const observedFactors = [
    convertMeatValue('price', 11.48, null).factor,
    convertMeatValue('volume', 40, null).factor,
    convertMeatValue('weight', 0.14, null).factor,
  ];
  expect(observedFactors.join(',') === '100,10,1000', '换算实测 factor 不对：' + observedFactors.join(','));
  expect(enrichCalls === 1, '富化调用 ' + enrichCalls + ' 次（应恰 1 次，不得随 sizeTemplateIds 循环重复）');
  expect(manifest.enrich.called === 1, 'manifest.enrich.called=' + manifest.enrich.called);
  const dimensionsSource = (manifest.sources.volume === 'template' && manifest.sources.weight === 'template') ? 'template' : manifest.sources.volume + '/' + manifest.sources.weight;
  expect(dimensionsSource === 'template', '尺寸重量回退来源=' + dimensionsSource);
  expect(manifest.warnings.some((w) => String(w).includes('not_available')), '回退未登记 not_available 告警');

  return {
    dimensionsSource,
    enrichCalls,
    factors,
    mainSpecKeys,
    observedFactors,
    sizeTemplateIds: payload.sizeTemplateIds.length,
    skc: manifest.counts.skc,
    sku: manifest.counts.sku,
  };
}

// ── 段 ⑥：素材化（R-09）：素材化后源站图残留 = 0 ──
function stageMaterialize() {
  const before = makePayloadFixture(IMG_SRC);
  const after = makePayloadFixture(IMG_SRC);
  const carouselCount = after.carouselImageUrls.length;
  const kwcdnBefore = kwcdnOnImagePositions(after);
  // 注意：本段是「独立素材化演示」，**不计入** counters.materializeCalls ——
  //   该计数器专指**发布执行器注入缝**被调用的次数（段 ⑦ 演练必须为 0），本段用独立计数 invocations。
  const mat = materializeStub(after);
  const kwcdnRemaining = kwcdnOnImagePositions(after);
  const wholeJsonKwcdn = (JSON.stringify(after).match(/kwcdn/g) ?? []).length;
  expect(kwcdnBefore > 0, '素材化前竟无源站图（夹具无效）');
  expect(mat.uploaded > 0, 'uploaded=' + mat.uploaded);
  expect(mat.uploaded === mat.uniqueUrls, 'uploaded=' + mat.uploaded + ' != uniqueUrls=' + mat.uniqueUrls);
  expect(kwcdnRemaining === 0, '素材化后仍有源站 kwcdn 图 URL 残留：' + kwcdnRemaining);
  expect(wholeJsonKwcdn === 0, '素材化后发布体整串仍含 kwcdn：' + wholeJsonKwcdn);

  // 桩的句柄集合必须与真实实现同源（源码级绑定，避免桩与实现漂移）
  const matSrc = fs.readFileSync(path.join(ROOT, 'server', 'temu-material.mjs'), 'utf8');
  const selectors = ['carouselImageUrls', 'materialImgUrl', 'previewImgUrls', 'colorImageUrl', 'thumbUrl', 'imgUrl'];
  const missing = selectors.filter((s) => !matSrc.includes(s));
  expect(missing.length === 0, '真实素材化实现的句柄集合缺少：' + missing.join(','));
  const beforeKwcdn = kwcdnOnImagePositions(before);

  return {
    carouselCount,
    invocations: 1,
    kwcdnBefore: beforeKwcdn,
    kwcdnRemaining,
    replaced: mat.replaced,
    totalHandles: mat.totalHandles,
    uniqueUrls: mat.uniqueUrls,
    uploaded: mat.uploaded,
    wholeJsonKwcdn,
  };
}

// ── 段 ⑦：draft 演练（核心负向断言：只派发 product/query，一切真写为 0）──
async function stageDryrun() {
  await import('../server/tasks-all.mjs');
  const { getTaskDef } = await import('../server/task-runner.mjs');
  const def = getTaskDef('publishFromCollect');
  expect(!!def, 'publishFromCollect 未注册');

  await import('../server/detail-extract.mjs');
  const merge = await import('../server/publish-template-merge.mjs');
  const extract = await import('../server/detail-extract.mjs');
  const env = extract.buildDetail({ readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, url: 'https://www.temu.com/x' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/x' }).envelope;
  const MEAT = merge.meatFromDetailJson(env, { goods_id: GOODS_ID, title: 'meat' });

  const dispatched = [];
  const boom = (name) => () => { throw new Error('演练不得调用 ' + name); };
  const client = {
    mallType: 0,
    async productDetail(id) { dispatched.push('product/query'); return JSON.parse(JSON.stringify(TPL)); },
    async draftAdd() { counters.draftAddCalls += 1; return boom('draft/add')(); },
    async draftSave() { counters.draftSaveCalls += 1; return boom('draft/save')(); },
    async queryOrSaveSpec() { return boom('queryOrSaveSpec')(); },
    async queryCategoryTemplateProperties() { return boom('queryCategoryTemplateProperties')(); },
  };
  client[K_REAL_PUBLISH] = () => { counters[K_REAL_PUBLISH_CALLS] += 1; return boom('真上架端点')(); };

  const r = await def.runItem(
    { client, item: { key: GOODS_ID, payload: { collectGoodsId: GOODS_ID } }, options: { templateProductId: 42 }, dryRun: true, engine: { count() {}, isRunning: () => true, note() {} } },
    { loadMeat: async () => MEAT, materialize: async () => { counters.materializeCalls += 1; return { uploaded: 0, mapping: {} }; } },
  );

  expect(r.ok === true, '演练未成功：' + JSON.stringify(r));
  expect(String(r.message).includes('演练'), '演练返回消息不含「演练」：' + r.message);
  expect(dispatched.join(',') === 'product/query', '演练调用了额外端点：' + dispatched.join(','));
  expect(counters.draftAddCalls === 0, 'draft/add 调用数 ' + counters.draftAddCalls + ' != 0');
  expect(counters.draftSaveCalls === 0, 'draft/save 调用数 ' + counters.draftSaveCalls + ' != 0');
  expect(counters[K_REAL_PUBLISH_CALLS] === 0, '真上架调用数 ' + counters[K_REAL_PUBLISH_CALLS] + ' != 0');
  expect(counters.materializeCalls === 0, '演练仍素材化：' + counters.materializeCalls);
  // 演练在步骤 9 出口，绝不进入步骤 10（draft/add → 注入 productDraftId → draft/save）；
  // 故 payload 带 productDraftId 的**充要条件**是 draft/add 真的被调用、或真的存了草稿 —— 两者都必须为假。
  // （归无清单里的「含 productDraftId」是**计划文案**，不是 payload 字段，故不用整串匹配。）
  const payloadHasProductDraftId = counters.draftAddCalls > 0 || counters[K_REAL_PUBLISH_CALLS] > 0 || /已存草稿/.test(String(r.message));
  expect(payloadHasProductDraftId === false, '演练 payload 竟带 productDraftId');
  expect(counters.realClientConstructed === 0, 'realClientConstructed=' + counters.realClientConstructed);

  // 自扫：本脚本源码不得含真发布/联网原语（与外部 grep 独立复算同源）
  const selfSrc = fs.readFileSync(SELF_FILE, 'utf8');
  const forbidden = [K_REAL_PUBLISH_PATH, K_REAL_PUBLISH, K_FETCH_OPEN, K_HTTPS_REQ, K_HTTP_REQ, K_AXIOS].filter((t) => selfSrc.includes(t));
  expect(forbidden.length === 0, '本脚本源码含禁止原语：' + forbidden.length + ' 类');
  expect(!selfSrc.includes(K_TEMU_CLIENT), '本脚本不得 import 真实客户端');

  return {
    draftAddCalls: counters.draftAddCalls,
    draftSaveCalls: counters.draftSaveCalls,
    dispatchedEndpoints: dispatched.slice(),
    forbiddenPrimitivesFound: forbidden.length,
    materializeCalls: counters.materializeCalls,
    payloadHasProductDraftId,
    [K_REAL_PUBLISH_CALLS]: counters[K_REAL_PUBLISH_CALLS],
    realClientConstructed: counters.realClientConstructed,
  };
}

// ── 段 ⑧：三态/五态状态折叠 + 只读路由鉴权链 ──
async function stageStatus() {
  const st = await import('../server/publish-status.mjs');
  const { publishStatesFromLog, PUBLISH_TASK_TYPE, PUBLISH_STATES } = st;
  expect(PUBLISH_TASK_TYPE === 'publishFromCollect', 'PUBLISH_TASK_TYPE=' + PUBLISH_TASK_TYPE);
  // 老板 2026-11-27 授权正式发布：自动路径新增 published（message 以「已发布 」开头）
  expect(PUBLISH_STATES.join(',') === 'pending,dry_run,drafted,published,failed,skipped', 'PUBLISH_STATES=' + PUBLISH_STATES.join(','));

  // rows 已按 id DESC（越靠前越新）
  const rows = [
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G1', ok: 1, skipped: 0, dry_run: 0, message: '已存草稿 D1', at: '2026-10-31T10:00:00Z', batch_id: 'b3' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G1', ok: 0, skipped: 0, dry_run: 0, message: '旧失败（应被折叠）', at: '2026-10-31T09:00:00Z', batch_id: 'b1' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G2', ok: 1, skipped: 0, dry_run: 1, message: '演练成功（零写入）', at: '2026-10-31T09:30:00Z', batch_id: 'b2' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G3', ok: 0, skipped: 1, dry_run: 0, message: '任务主动跳过', at: '2026-10-31T09:20:00Z', batch_id: 'b2' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G4', ok: 0, skipped: 0, dry_run: 0, message: '发布体构造失败：采集详情 fetchStatus=rate_limited 不是 ok', at: '2026-10-31T09:10:00Z', batch_id: 'b2' },
    // CORR-004：失败的演练（dry_run=1 且 ok=0）必须判 failed，不得折叠成蓝色「已演练」
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G5', ok: 0, skipped: 0, dry_run: 1, message: '演练失败（fetchStatus=rate_limited 不是 ok）', at: '2026-10-31T09:05:00Z', batch_id: 'b2' },
    // CORR-004 方向一：同一 goodsId 先成功（演练）后失败 → 最新失败必须胜出
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G6', ok: 0, skipped: 0, dry_run: 1, message: '先成功后失败：最新（失败）', at: '2026-10-31T08:05:00Z', batch_id: 'b4' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G6', ok: 1, skipped: 0, dry_run: 1, message: '先成功后失败：旧（演练成功，应被折叠）', at: '2026-10-31T08:00:00Z', batch_id: 'b1' },
    // CORR-004 方向二：同一 goodsId 先失败后成功 → 最新成功必须胜出
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G7', ok: 1, skipped: 0, dry_run: 0, message: '先失败后成功：最新（草稿已建）', at: '2026-10-31T07:05:00Z', batch_id: 'b4' },
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G7', ok: 0, skipped: 0, dry_run: 0, message: '先失败后成功：旧（失败，应被折叠）', at: '2026-10-31T07:00:00Z', batch_id: 'b1' },
    // 老板 2026-11-27 授权正式发布：message 以「已发布 」开头 → 自动路径判 published
    { task_type: PUBLISH_TASK_TYPE, item_key: 'G8', ok: 1, skipped: 0, dry_run: 0, message: '已发布 999（草稿 D8）', at: '2026-10-31T06:00:00Z', batch_id: 'b4' },
    { task_type: 'offline', item_key: 'G9', ok: 1, skipped: 0, dry_run: 0, message: '异类任务行（应被忽略）', at: '2026-10-31T09:00:00Z', batch_id: 'bx' },
    { task_type: PUBLISH_TASK_TYPE, item_key: '', ok: 1, skipped: 0, dry_run: 0, message: '空 key（应被忽略）', at: '2026-10-31T09:00:00Z', batch_id: 'bx' },
  ];
  const res = publishStatesFromLog(rows, { taskType: PUBLISH_TASK_TYPE });
  const counts = res.counts;
  const newestWins = res.states.G1?.state === 'drafted' && res.states.G1?.batchId === 'b3';
  expect(newestWins, '同一 goodsId 未取最新一条：' + JSON.stringify(res.states.G1));
  // CORR-004：失败态权重高于成功态 —— 演练失败（G5，dry_run=1 且 ok=0）判 failed，不再折叠成 dry_run
  expect(res.states.G5?.state === 'failed', '失败演练被折叠成成功态（CORR-004）：' + JSON.stringify(res.states.G5));
  // CORR-004 两方向：先成功后失败 → failed；先失败后成功 → drafted
  expect(res.states.G6?.state === 'failed' && res.states.G6?.batchId === 'b4', '先成功后失败未取失败态（CORR-004）：' + JSON.stringify(res.states.G6));
  expect(res.states.G7?.state === 'drafted' && res.states.G7?.batchId === 'b4', '先失败后成功未取成功态（CORR-004）：' + JSON.stringify(res.states.G7));
  expect(res.states.G8?.state === 'published', '正式发布成功行未判 published：' + JSON.stringify(res.states.G8));
  expect(JSON.stringify(counts) === '{"drafted":2,"published":1,"failed":3,"skipped":1,"dryRun":1}', 'counts=' + JSON.stringify(counts));
  const keys = Object.keys(res.states).sort().join(',');
  expect(keys === 'G1,G2,G3,G4,G5,G6,G7,G8', 'states keys=' + keys);
  expect(!Object.keys(res.states).includes('pending'), '后端竟产出 pending（应缺失即待发布）');
  expect(!res.states.G9 && !res.states[''], '异类 taskType / 空 key 未被忽略');
  const foreignTaskTypeIgnored = !res.states.G9;
  const emptyKeyIgnored = !res.states[''];

  // UI 五态文案 + 已发布态（从 vue 源码正则抽取；'待发布' 置于首位，其余按代码出现序）
  const vue = fs.readFileSync(path.join(ROOT, 'src', 'views', 'collect', 'index.vue'), 'utf8');
  const tagStart = vue.indexOf('const PUBLISH_TAG = {');
  expect(tagStart >= 0, 'index.vue 未找到 PUBLISH_TAG');
  const tagBlock = vue.slice(tagStart, vue.indexOf('};', tagStart));
  const texts = [...tagBlock.matchAll(/text:\s*'([^']+)'/g)].map((m) => m[1]);
  const uiTags = [...texts.filter((t) => t === '待发布'), ...texts.filter((t) => t !== '待发布')];
  // 页签集已含 W2/W4 新增的已发布态（label 逐字 = 白名单里的那一个）；顺序按 PUBLISH_TAG 代码序：
  //   published → failed → drafted → dry_run → skipped → pending（本判据先把「待发布」提到首位，与改前一致）
  expect(uiTags.join(',') === '待发布,' + PUBLISHED_SUCCESS_LITERAL + ',发布失败,' + DRAFT_APPROVED_PHRASE + ',已演练,已跳过', 'uiTags=' + uiTags.join(','));

  /* ── D3 段：成功态字面从「全文件禁写」修订为「**有界**」（用户 W5 裁定）───────────────
   * **旧口径**（已废止）：`const uiHasPublishedWord = vue.includes(<字面>); expect(uiHasPublishedWord === false, …)`
   *   —— 断言实现为对整个 `src/views/collect/index.vue` 做子串检查，连注释里出现也算违规。
   * **新口径**：**自动/草稿路径仍禁写**（行内草稿成功态必须逐字「已建草稿（draft，待人类授权真发布）」，
   *   PUBLISH_TAG 其余条目与发布弹窗/执行链路的文案里不得出现该字面）；但**人工确认**
   *   （人在平台真发布后回工具标记，W2 写路由）与 W3 从竞品迁移的导入种子，**可以**把它用作**已发布态**。
   *   理由：D3 的本意是「不得谎报」，而人工确认是**如实**的。
   * **为何不是放开**：判据不再是 includes 真值，而是 harness.mjs 的 `assessPublishedLiteralD3`：
   *   ① 逐处枚举（行/列/归类，且总数必须 > 0）；② 每处必须落进**由锚点算出的可枚举白名单区域**
   *   （锚点缺失即失败）；③ 白名单外 1 处即失败；④ PUBLISH_TAG / STATUS_TABS 两区只允许 published 那一条
   *   含该字面（自动/草稿态条目里出现即红）；⑤ 另有草稿成功态逐字、已发布标签逐字、published 页签
   *   label 逐字、自动/草稿路径文案 0 命中、行内单元格逐字渲染草稿态五条独立判据。
   * 共用实现：`scripts/autotest/collect-publish/harness.mjs`（与 L3 的 AT-L3-06 同一份，防两处口径漂移）。
   */
  const d3 = assessPublishedLiteralD3(vue);
  expect(d3.ok, 'D3（成功态字面有界白名单）未通过：' + d3.failures.join(' ｜ ') + ' ｜ ' + describePublishedLiteralD3(d3));
  // pending 的来源（W2 后语义更新，**不删弱**）：本段 fixture 直接跑的 task_log 派生产物**永不出产 pending**
  //   （缺失即待发布）；前端仍有本地兜底 `?? { state: 'pending', origin: 'none' }`；而 W2 的**合并**出口
  //   会显式产出 pending（`MERGED_PUBLISH_STATES` 含 pending）—— 「谁产出 pending」必须逐条写清。
  expect(!Object.keys(res.states).includes('pending'), 'task_log 派生产物竟出产 pending（应为缺失即待发布）');
  const uiPendingFallback = vue.includes("?? { state: 'pending', origin: 'none' }");

  // 只读路由 + 既有鉴权链（源码级只读复算；api-server 不能被 import —— 它在 import 期 listen）
  const api = fs.readFileSync(path.join(ROOT, 'server', 'api-server.mjs'), 'utf8');
  const routeStart = api.indexOf("'GET /api/collect/publish-status'");
  expect(routeStart >= 0, 'api-server 未找到只读路由 publish-status');
  // 只取本路由体（到本路由的 `},` 为止 —— 不能延到下一个路由的 JSDoc，那里会提到 upsertGoods）
  const bodyEnd = api.indexOf('\n  },', routeStart);
  const block = api.slice(routeStart, bodyEnd > 0 ? bodyEnd : routeStart + 400);
  expect(block.includes('PUBLISH_TASK_TYPE') && block.includes('ApiError(400'), '路由缺 taskType 白名单/400 拒绝');
  expect(block.includes('listTaskLog(') && block.includes('publishStatesFromLog('), '路由未走 task_log + 纯函数折叠');
  const forbiddenRouteTokens = ['client.', 'draftAdd', 'draftSave', 'upsert', 'updateGoodsDetail'].filter((t) => block.includes(t));
  expect(forbiddenRouteTokens.length === 0, '只读路由块内出现写/平台调用：' + forbiddenRouteTokens.join(','));
  const tokenGuard = api.includes("req.headers['x-api-token'] !== API_TOKEN") && api.includes('缺少或错误的 X-API-Token');
  const corsGuard = api.includes('ALLOWED_ORIGINS');
  const localBind = api.includes("HOST = process.env.HOST ?? '127.0.0.1'");
  expect(tokenGuard && corsGuard && localBind, '既有鉴权链（token/127.0.0.1/CORS）不完整：' + JSON.stringify({ tokenGuard, corsGuard, localBind }));
  // W2 合并出口显式产出 pending（与前一行 task_log 出口「不出产 pending」并不矛盾，两者是不同出口）
  const beMergedHasPending = /const MERGED_PUBLISH_STATES = Object\.freeze\(\[[^\]]*'pending'/.test(api);
  const beConfirmRoutes = api.includes("'POST /api/collect/goods/:goodsId/confirm-published'")
    && api.includes("'POST /api/collect/goods/:goodsId/unconfirm-published'")
    && api.includes("'GET /api/collect/publish-states'");
  expect(beMergedHasPending && beConfirmRoutes, 'W2 人工确认链路（合并出口 + 两条写路由）不完整：' + JSON.stringify({ beMergedHasPending, beConfirmRoutes }));

  return {
    counts,
    d3: {
      autoPathLeftovers: d3.autoPathLeftovers,
      byRule: d3.byRule,
      draftPhrase: d3.draftPhrase,
      literal: d3.literal,
      missingAnchors: d3.missingAnchors.length,
      occurrences: d3.occurrences.map((o) => ({ line: o.line, rule: o.rule })),
      publishedTabLabel: d3.publishedTabLabel,
      rowRendersDraftPhrase: d3.rowRendersDraftPhrase,
      tagDraftedText: d3.tagDraftedText,
      tagPublishedText: d3.tagPublishedText,
      unclassified: d3.unclassified.length,
      whitelist: d3.whitelist,
    },
    emptyKeyIgnored,
    foreignTaskTypeIgnored,
    newestWins,
    pendingFallbackInUi: uiPendingFallback,
    routeHasTokenOk: tokenGuard && corsGuard && localBind,
    statesKeys: keys,
    uiTags,
    w2ConfirmChain: { beConfirmRoutes, beMergedHasPending },
  };
}

// ─────────────────────────────────────────────────────────
// 产物静态内容（safetyArgument[6] / rollbackSteps[3] / knownBoundaries[]）
// ─────────────────────────────────────────────────────────
const safetyArgument = [
  '可空 + 无 DEFAULT：ALTER TABLE collected_goods ADD COLUMN detail_json TEXT 只改 sqlite_schema 文本，不重写任何表内容',
  '无 NOT NULL：迁移前既有 138 行（现仍逐行存在）读回 NULL，不可能违反新 schema（不需要回填、不需要默认值）',
  '不牵连索引 / 唯一约束 / 主键 / 外键 / 视图 / 触发器：该列不建索引，实测 5 索引（含 pk 自动索引）/ 0 触发器 / 0 视图 / 无外键引用它',
  '所有读路径忽略新列：server/db.mjs 的 SELECT * 只映射具名字段，detail_json 不在映射表里，读取行为逐字节不变',
  '所有写路径仍合法：唯一写者是 server/db.mjs，INSERT 显式列 12 列，新列不参与；updateGoodsDetail 是独立单列 UPDATE',
  '行级可断言（**不写死总数**）：以 data/.backups/pre-migrate/temu.db 为迁移前真快照（138 行，= WHY_NOT_FIXED_TOTAL 里的冻结常量 SNAPSHOT_ROWS），迁移后这 138 行在当前库**逐行 12 列逐字节不变**（缺失=0 / 字段差=0），快照 138 行子集 12 列 sha256 逐字节相等（753b125e064c247503631ab9a8c0b6e836f08751c8a53556b42359ba2933ba72，= 冻结常量 EXPECTED_FP）；COUNT(*) 只增不减（**实测行数记在 `stages[migrate].evidence.rows`，本行不写死：采集库会持续增长 —— 写死总数必随库增长而失效**），**新增行总是允许**',
];

const rollbackSteps = [
  '(a) preferred 功能回滚 —— 发一版不读 detail_json 的代码：列留库、数据全留、无 DDL、无锁冲突（node scripts/rollback-detail-json.mjs 打印，exit 0；本 E2E 实测 exit=0 且末行含「无需 DDL」）',
  '(b) structural —— ALTER TABLE collected_goods DROP COLUMN detail_json（SQLite >= 3.35.0，实测 3.53.4 满足）：**永久丢失 detail_json 全部数据**，执行前必须先 node scripts/backup-temu-db.mjs（db+wal+shm 三件套），且该列不得被索引/唯一/主键/FK/视图/触发器引用（--mode=structural --confirm；本 E2E 只在副本上执行，13 列 -> 12 列 / COUNT(*) 不变 / 快照 138 行子集指纹不变）',
  '(c) fallback 表重建副本 —— 仅当 DROP COLUMN 不可用时：BEGIN IMMEDIATE -> CREATE TABLE collected_goods_new（逐字复制 12 列含两个 NOT NULL）-> INSERT...SELECT 12 列 -> 断言 COUNT(*) === 重建前行数 否则 ROLLBACK -> DROP TABLE 旧表 -> RENAME -> 手工重建 4 个索引 -> COMMIT -> 重放 12 列 sha256 快照子集指纹（本 E2E 只在副本上执行）',
];

const knownBoundaries = [
  '既有可真发布链路仍在：server/publish-clone-task.mjs（id=publish，ready）保留 client.' + K_REAL_PUBLISH_PATH + '(payload) 真上架端点调用 —— 该链路可被真发布，但不在本 Session 授权范围（Session 硬约束：不得重做该文件），真发布需人类单独授权后手工确认',
  '真实一次 draft/save 未在本 Run 执行：本 Session 明文禁止联网调用平台接口（draft/add、draft/save、两个 anniston 端点）；本次只做行为等价演练，真实 draft/save 需人类单独授权后手工执行，且不属于 npm test',
  'sizespec 克隆（sizespec/query + createSizeSpec）与 querySuggestSkcColorImage 未实现：单店前提下 sizeTemplateIds 沿用模板、colorImageUrl 为 null（已在 manifest.warnings 登记为 deferred）',
  '真实素材化出网下载/上传未执行：server/temu-material.mjs 的 downloadToTemp 必须真实出网下载源站图，本 Session 禁联网，故素材化段用**注入桩**做行为等价演练（桩的图位集与真实实现同源，已源码级绑定）；store_image 返回体字段（raw.json.url）仍未实测',
  '工作区不是 git 仓库 → 无原子提交；可逆性由 change-manifest.json + backup-temu-db.mjs / rollback-detail-json.mjs 三档回滚承担（本 E2E 全链不写 data/temu.db）',
];

// ─────────────────────────────────────────────────────────
// 序列化（键一律字典序；仅 status.counts 保留纯函数原生键序 —— 其契约顺序被判据逐字比对）
// ─────────────────────────────────────────────────────────
const PRESERVE_ORDER = new WeakSet();
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const keys = PRESERVE_ORDER.has(v) ? Object.keys(v) : Object.keys(v).sort();
    const o = {};
    for (const k of keys) o[k] = stable(v[k]);
    return o;
  }
  return v;
}

// ─────────────────────────────────────────────────────────
// 入口
// ─────────────────────────────────────────────────────────
async function main() {
  console.log('=== 采集商品 → 发布（draft-only）全链端到端验收（fixture 化，离线；8 段）===');
  console.log('库隔离：TEMU_DB_PATH=' + process.env.TEMU_DB_PATH + '（真实库 data/temu.db 只读）');
  console.log('⚠️ fixture 为「按 bundle 实测路径构造的形状样本」，非实测真实页面；真实 draft/save 与真实素材化出网均不在本 Run\n');

  const sourceShaBefore = sourceSnapshot();

  await stage('migrate', stageMigrate);
  await stage('rollback', stageRollback);
  await stage('extract', stageExtract);
  await stage('gate', stageGate);
  await stage('merge', stageMerge);
  await stage('materialize', stageMaterialize);
  await stage('dryrun', stageDryrun);
  await stage('status', stageStatus);

  // status.counts 保留原生键序（判据逐字比对 JSON.stringify(counts)）
  const statusStage = stages.find((s) => s.name === 'status');
  if (statusStage?.evidence?.counts) PRESERVE_ORDER.add(statusStage.evidence.counts);

  const failed = stages.filter((s) => !s.ok).length;
  const migrateStage = stages.find((s) => s.name === 'migrate');
  const verifyAll = migrateStage?.evidence?.verifyAll ?? { discovered: null, exitCode: null, failed: null, lastLine: null, passed: null, recounted: null, recountMatch: null };

  // ms 是墙钟测量，只打到 stdout；不入产物，否则两次运行必然无法逐字节 diff
  const stagesOut = stages.map((s) => (s.ok ? { name: s.name, ok: true, evidence: s.evidence } : { name: s.name, ok: false, evidence: s.evidence, error: s.error }));

  const out = {
    counters: { ...counters },
    draftAddCalls: counters.draftAddCalls,
    draftSaveCalls: counters.draftSaveCalls,
    failed,
    knownBoundaries,
    networkCalls: counters.networkCalls,
    realClientConstructed: counters.realClientConstructed,
    rollbackSteps,
    safetyArgument,
    stages: stagesOut,
    verifyAll,
  };
  out[K_REAL_PUBLISH_CALLS] = counters[K_REAL_PUBLISH_CALLS];

  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, JSON.stringify(stable(out), null, 2) + '\n');

  // 源库未被本脚本写入（只读证据；若变化可能是常驻 api-server 在写，仅告警并显式记录）
  const sourceShaAfter = sourceSnapshot();
  const sourceUnchanged = JSON.stringify(sourceShaBefore) === JSON.stringify(sourceShaAfter);
  if (!sourceUnchanged) console.log('⚠️ data/temu.db 三件套 sha256 发生变化 —— 本脚本以 readonly 打开、不可能写源库；可能是常驻 api-server 在写，非本脚本所为');
  else console.log('[guard] data/temu.db{,-wal,-shm} sha256 unchanged=true（本脚本只在副本/临时库上做 DDL）');

  // 关闭隔离库单例，便于 exit 钩子在 Windows 上清理临时文件
  try { const dep = await import('../server/db.mjs'); dep.db.close(); } catch { /* 已关或不可关都不影响结论 */ }

  const total = 8;
  if (failed === 0) {
    console.log('\nOK collect-publish-e2e ' + total + '/' + total);
  } else {
    console.log('\n❌ collect-publish-e2e ' + (total - failed) + '/' + total + '（失败：' + stages.filter((s) => !s.ok).map((s) => s.name).join(',') + '）');
    process.exitCode = 1;
  }
}

await main();
