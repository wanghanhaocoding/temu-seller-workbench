#!/usr/bin/env node
/**
 * 采集详情轨验收脚本（TASK-004）—— 6 个断言组固化为可复算脚本
 *
 * **本脚本刻意命名为 check-*.mjs**：`scripts/verify-all.mjs` 自发现 `/^verify-.*\.mjs$/`，
 * 用 check- 前缀可让本脚本**不改变 `npm test` 的分母（恒为 9）**，同时由
 * `scripts/verify-new-tasks.mjs` 末尾的 `spawnSync` 调用把它纳入 `npm test` 的执行路径。
 *
 * ⚠️ 环境更新（2026-10-31，非本任务所为）：本 Session 执行窗口内外工作流新增了
 *    `scripts/verify-sensenova-image.mjs`，`verify-all` 自发现分母由 9 变为 10。
 *    上面那句「恒为 9」是**计划时基线**；等价的运行时不变式是「分母不因本脚本 +1」
 *    （现为 10，本脚本不使其变 11）。见 `docs/COLLECT-DETAIL.md` §7。
 *
 * 完全离线的验收（0 次联网、0 次真实采集、0 次写 data/temu.db）：
 *   · 第 1 行可执行语句就把 `TEMU_DB_PATH` 指向系统临时目录，再动态 import `server/db.mjs`；
 *   · 所有页面结构用**内联 JSON fixture** 表达 —— OP-01 未取到成功采样，故 fixture 是
 *     「按 bundle 实测路径构造的**形状样本**」，**不是**实测真实页面（禁止声称已实测）；
 *   · 迁移指纹组在 `data/temu.db` 的 **online-backup 临时副本**上真跑一次
 *     `ensureDetailJsonColumn`，断言「快照 `data/.backups/pre-migrate/temu.db` 的 138 行在当前库逐行 12 列逐字节不变
 *     （缺失=0 / 字段差=0）+ 快照子集 12 列 sha256 逐字节等于 DoD 常量」；**COUNT(*) 不写死**
 *     （采集库会持续增长，实测已 312 行；**新增行总是允许**），**列数也不写死**
 *     （活库已从 12 列合法扩展到 16 列；真不变量 = 「基线 12 列必须全部存在」+「detail_json 的 ADD 相对当时
 *     真实列数 ±1」+「额外列一律容忍、总数不作判据」—— 与上一轮行数写死是同一类 bug，见 lib 的 WHY_NOT_FIXED_COLUMNS）
 *     （把 R-13/OP-04 的「不重写行」从文档推断变成可执行判据，且永不碰生产库）。
 *     共用不变量实现：`scripts/lib/pre-migrate-snapshot.mjs`。
 *
 * 6 个断言组（新增断言组，不计入 verify-all 分母）：
 *   429-empty-shell      R-01  429 空壳不得当作「空详情」成功落库
 *   rawdata-snapshot     R-02  只读 rawData（SSR 快照）且主体为空必须判 parse_error
 *   normal-sample        G2    正常样本 → fetchStatus=ok 且 envelope 15 键定序
 *   not-available        R-04  尺寸重量/货号无 typed 字段 → not_available，禁止伪造
 *   migration-fingerprint R-13/OP-04  副本 DDL 后：快照 138 行逐字节不变（缺失=0/字段差=0）+ 快照子集指纹不变
 *   server-gate          R-03/R-11    写库门禁只放行 fetchStatus=ok，拒绝语义带 fetchStatus=<值>
 *
 * 退出方式：`process.exitCode = 0|1` —— 不调用 `process.exit()`，避免 stdout 走管道时末行被截断。
 * 全绿末行：`OK collect-detail 6/6`；任一失败打印 `❌ <组名> <原因>`。
 *
 * 运行：node scripts/check-collect-detail.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  COLS12 as COLS, SNAPSHOT_ROWS,
  assertPreservedRows, summarizePreservedRows, snapshotInfo,
  assertBaselineColumnsPresent, columnCount as colCount, hasColumn,
  expectedAfterAdd, WHY_NOT_FIXED_COLUMNS,
} from './lib/pre-migrate-snapshot.mjs';

// ── 第 1 行可执行语句：先把采集库隔离到 tmpdir，再动态 import 任何会打开 db 的模块 ──
process.env.TEMU_DB_PATH = path.join(os.tmpdir(), 'check-collect-detail-' + process.pid + '.db');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQ = createRequire(path.join(ROOT, 'package.json'));
const Database = REQ('better-sqlite3');

/** 12 列口径（顺序即指纹里的键序，不得改；不含 detail_json）—— 与 scripts/lib/pre-migrate-snapshot.mjs 同源（COLS12） */
/** DoD 硬约束指纹 / 快照行数不变量由 scripts/lib/pre-migrate-snapshot.mjs 提供（三个脚本共用） */
/** envelope 15 个顶层键的固定顺序（与 detail-extract.mjs 的 makeEnvelope 同源） */
const ENVELOPE_KEYS = ['_meta', 'goodsId', 'url', 'fetchedAt', 'fetchStatus', 'fetchError', 'identity', 'carousel', 'skus', 'properties', 'dimensionsWeight', 'extCode', 'pricing', 'delivery', 'provenance'];
/** R-04：消费者详情页无 typed 字段，这 7 条尺寸重量路径恒登记 not_available */
const DIMENSION_PATHS = [
  'dimensionsWeight.volumeLen',
  'dimensionsWeight.volumeWidth',
  'dimensionsWeight.volumeHeight',
  'dimensionsWeight.weightValue',
  'dimensionsWeight.netWeightValue',
  'dimensionsWeight.volumeUnit',
  'dimensionsWeight.weightUnit',
];
const PRICING_PATHS = ['pricing.supplierPrice', 'pricing.suggestedPrice'];

const tmpDirs = [];
const cleanup = () => {
  for (const d of tmpDirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响结论 */ }
  }
  // 隔离库单例（server/db.mjs 在 TEMU_DB_PATH 上建的）也一并清理
  for (const suf of ['', '-wal', '-shm']) {
    try { fs.rmSync(process.env.TEMU_DB_PATH + suf, { force: true }); } catch { /* 已被占用/不存在都不影响结论 */ }
  }
};
process.on('exit', cleanup);

// ── 只读小工具 ─────────────────────────────────────────────
const count = (h) => h.prepare('SELECT COUNT(*) AS n FROM collected_goods').get().n;
/** 列数 / detail_json 在不在，一律走 lib 的单一实现（`columnCount` / `hasColumn`）—— 不在本脚本里另写一份 SQL */
const hasDetailJson = (h) => hasColumn(h, 'detail_json');

/** 12 列口径指纹改由 scripts/lib/pre-migrate-snapshot.mjs 提供（同一份实现，三个脚本共用） */

/** 源库三件套 sha256（只读证据：证明本脚本从不写 data/temu.db） */
function sourceSnapshot(srcPath) {
  const snap = {};
  for (const suf of ['', '-wal', '-shm']) {
    const p = srcPath + suf;
    if (fs.existsSync(p)) snap['temu.db' + suf] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  }
  return snap;
}

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// ─────────────────────────────────────────────────────────
// 内联 fixture（形状样本，非实测页面；按 detail-extract.mjs 实测路径构造）
// ─────────────────────────────────────────────────────────

/** 正常样本：主体齐备（bannerList + sku + specDimensions），带 mPids（货号唯一候选） */
const NORMAL_STORE = {
  goods: {
    goodsId: '601099512345678',
    title: '样品标题（fixture）',
    mallId: 'MALL-1',
    brand: 'SampleBrand',
    bannerList: [
      { url: 'https://img.example/a.jpg', urlId: 'A', id: 1, type: 1, priority: 1, width: 800, height: 800, video: null },
      { url: 'https://img.example/b.jpg', urlId: 'B', id: 2, type: 13, priority: 2, width: 800, height: 800, video: null },
    ],
    gallery: [
      { url: 'https://img.example/a.jpg', type: 1, priority: 1, width: 800, height: 800 },
      { url: 'https://img.example/d.jpg', type: 2, priority: 3 },
      { url: 'https://img.example/c.jpg', type: 17, priority: 4 },
    ],
    skc: [{ skcId: 'SKC-1', specId: 'SP-1', specValueId: 'SV-1', gallery: [{ url: 'https://img.example/a.jpg', priority: 1 }] }],
    video: null,
    defaultGalleryIndex: 0,
  },
  sku: [{
    skuId: 'SKU-1', isOnsale: true, thumbUrl: 'https://img.example/a.jpg', galleryId: 'A', skuExt: { extCode: 'X-1' },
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

/** 429 空壳（SSR 特征：rawData.store.error.errorCode===406008 / webLayoutError.status===429） */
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

/** 429 空壳（CSR 特征：store.webLayoutError.status===429） */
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

// ── 组 1：429 空壳（R-01）──────────────────────────────────
function group429EmptyShell(extract) {
  for (const [tag, fixture, wantSource] of [['ssr', SHELL_429_SSR, 'ssr'], ['csr', SHELL_429_CSR, 'csr']]) {
    const rl = extract.detectRateLimit(fixture.store, fixture.rawStore);
    expect(rl != null, tag + ' 未识别 429 风控');
    expect(rl.errorCode === 406008, tag + ' errorCode=' + rl.errorCode + ' != 406008');
    expect(rl.httpStatus === 429, tag + ' httpStatus=' + rl.httpStatus + ' != 429');
    expect(rl.source === wantSource, tag + ' source=' + rl.source + ' != ' + wantSource);

    const d = extract.buildDetail(fixture, { goodsId: GOODS_ID, url: fixture.url });
    expect(d.ok === false, tag + ' 空壳被判 ok=true（R-01 违规）');
    expect(d.fetchStatus === 'rate_limited', tag + ' fetchStatus=' + d.fetchStatus + ' != rate_limited');
    expect(typeof d.error === 'string' && d.error.length > 0, tag + ' 未给出可读 error');
    const e = d.envelope;
    expect(e._meta.schema === 'collected-goods-detail/1.0', tag + ' schema 不匹配');
    expect(e.goodsId === GOODS_ID, tag + ' goodsId=' + e.goodsId);
    expect(e.fetchError && e.fetchError.httpStatus === 429 && e.fetchError.errorCode === 406008, tag + ' fetchError 形状不对：' + JSON.stringify(e.fetchError));
    // 空壳绝不能被下探成「有内容」的假成功
    expect(e.identity === null && e.carousel === null && e.skus === null && e.pricing === null && e.delivery === null, tag + ' 空壳被填了非空内容');
    expect(e.dimensionsWeight && e.dimensionsWeight._status === 'not_available', tag + ' dimensionsWeight 未登记 not_available');
    // 写库门禁必须拒绝（拒绝语义带 fetchStatus 字面值）
    const v = extract.validateDetailForWrite(e, GOODS_ID);
    expect(v.ok === false && v.code === 'fetch_status_not_ok', tag + ' 门禁未拒绝：' + JSON.stringify(v));
    expect(/fetchStatus=rate_limited/.test(v.message), tag + ' 拒绝消息缺 fetchStatus=rate_limited：' + v.message);
  }
}

// ── 组 2：rawData 快照（R-02）──────────────────────────────
function groupRawdataSnapshot(extract) {
  const d = extract.buildDetail(RAWDATA_EMPTY, { goodsId: GOODS_ID, url: RAWDATA_EMPTY.url });
  expect(d.ok === false, 'rawData 空主体被判 ok=true（R-02 违规）');
  expect(d.fetchStatus === 'parse_error', 'fetchStatus=' + d.fetchStatus + ' != parse_error');
  expect(d.envelope.provenance.readFrom === 'rawData_store', 'readFrom=' + d.envelope.provenance.readFrom + ' != rawData_store');
  const v = extract.validateDetailForWrite(d.envelope, GOODS_ID);
  expect(v.ok === false && v.code === 'fetch_status_not_ok', '门禁未拒绝 rawData 空主体：' + JSON.stringify(v));
  expect(/fetchStatus=parse_error/.test(v.message), '拒绝消息缺 fetchStatus=parse_error：' + v.message);
}

// ── 组 3：正常样本（G2）───────────────────────────────────
function groupNormalSample(extract) {
  const d = extract.buildDetail({ readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, waitedMs: 300, url: 'https://www.temu.com/sample-goods.html?goods_id=' + GOODS_ID, title: '样品标题（fixture）' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/sample-goods.html?goods_id=' + GOODS_ID, now: '2026-10-31T00:00:00.000Z', listPrice: 1999 });
  expect(d.ok === true, '正常样本被判 ok=false：' + d.fetchStatus);
  expect(d.fetchStatus === 'ok', 'fetchStatus=' + d.fetchStatus + ' != ok');
  const e = d.envelope;
  // 15 顶层键且定序
  expect(JSON.stringify(Object.keys(e)) === JSON.stringify(ENVELOPE_KEYS), 'envelope 顶层键/顺序不匹配：' + Object.keys(e).join(','));
  expect(e._meta.kind === 'collected-goods-detail' && e._meta.schema === 'collected-goods-detail/1.0', '_meta 不匹配');
  expect(e.goodsId === GOODS_ID, 'goodsId=' + e.goodsId);
  expect(e.fetchedAt === '2026-10-31T00:00:00.000Z', 'fetchedAt=' + e.fetchedAt);
  // identity
  expect(e.identity.title === '样品标题（fixture）', 'identity.title=' + e.identity.title);
  expect(e.identity.mallId === 'MALL-1' && e.identity.brand === 'SampleBrand' && e.identity.goodsId === GOODS_ID, 'identity 其余字段不对：' + JSON.stringify(e.identity));
  // carousel：bannerList 优先（成品字段），type 拆分 detail/custom
  expect(e.carousel.bannerList.length === 2, 'bannerList 数量=' + e.carousel.bannerList.length);
  expect(e.carousel.detailList.length === 1 && e.carousel.detailList[0].type === 2, 'detailList 不对：' + JSON.stringify(e.carousel.detailList));
  expect(e.carousel.customImageList.length === 1 && e.carousel.customImageList[0].type === 17, 'customImageList 不对：' + JSON.stringify(e.carousel.customImageList));
  expect(e.carousel.bannerRatio === 1, 'bannerRatio=' + e.carousel.bannerRatio);
  expect(Array.isArray(e.carousel.rawGallery) && e.carousel.rawGallery.length === 3, 'rawGallery 应保留原始 gallery');
  // skus
  expect(e.skus.skuList.length === 1 && e.skus.skuList[0].skuId === 'SKU-1', 'skuList 不对');
  expect(e.skus.skcList.length === 1 && e.skus.skcList[0].skcId === 'SKC-1', 'skcList 不对');
  expect(e.skus.specDimensions.length === 1 && e.skus.specDimensions[0].specKeyId === 'K1', 'specDimensions 不对');
  // extCode 来自 mPids
  expect(e.extCode.value === 'EXT-001' && e.extCode.level === 'sku' && e.extCode.source === 'mPids', 'extCode 不对：' + JSON.stringify(e.extCode));
  // pricing.listPrice 由 ctx 透传；supplier/suggested 恒 null
  expect(e.pricing.listPrice === 1999 && e.pricing.supplierPrice === null && e.pricing.suggestedPrice === null, 'pricing 不对：' + JSON.stringify(e.pricing));
  // R-04：尺寸重量恒 not_available（不伪造）
  expect(e.dimensionsWeight._status === 'not_available', 'dimensionsWeight._status=' + e.dimensionsWeight._status);
  // provenance 记账
  expect(e.provenance.pathsUsed.includes('store.goods.bannerList'), 'pathsUsed 缺 store.goods.bannerList：' + e.provenance.pathsUsed.join(','));
  expect(e.provenance.pathsUsed.includes('store.sku') && e.provenance.pathsUsed.includes('store.formatSkuData.skuTypeValues'), 'pathsUsed 缺 sku/spec 路径');
  // 门禁放行 + 可 JSON 往返（落库前的可序列化前提）
  const v = extract.validateDetailForWrite(e, GOODS_ID);
  expect(v.ok === true && v.code === 'ok', '门禁未放行正常样本：' + JSON.stringify(v));
  expect(JSON.stringify(JSON.parse(JSON.stringify(e))) === JSON.stringify(e), 'envelope JSON 往返不等价');
}

// ── 组 4：not_available（R-04）────────────────────────────
function groupNotAvailable(extract) {
  // 在 store 里放一个「疑似重量」诱饵，验证实现绝不从非 typed 字段猜测数值
  const store = JSON.parse(JSON.stringify(NORMAL_STORE));
  delete store.moduleMap; // 无 mPids ⇒ 货号 not_available
  store.goods.weightValue = 500;
  store.goods.volumeLen = 12;
  store.goods.volumeUnit = 'cm';

  const d = extract.buildDetail({ readFrom: 'initial_props_store', store, rawStore: null, waitedMs: 300, url: 'https://www.temu.com/x', title: 't' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/x' });
  expect(d.ok === true, '该样本主体齐备，应 ok=true（fetchStatus=' + d.fetchStatus + '）');
  const e = d.envelope;
  expect(e.dimensionsWeight._status === 'not_available', 'dimensionsWeight._status=' + e.dimensionsWeight._status);
  for (const k of ['volumeLen', 'volumeWidth', 'volumeHeight', 'volumeUnit', 'weightValue', 'netWeightValue', 'weightUnit', 'source']) {
    expect(e.dimensionsWeight[k] === null, 'dimensionsWeight.' + k + '=' + JSON.stringify(e.dimensionsWeight[k]) + ' 应为 null（禁止伪造）');
  }
  expect(e.extCode.value === null && e.extCode.level === null && e.extCode.source === 'mPids', 'extCode 无 mPids 时应为 {null,null,mPids}：' + JSON.stringify(e.extCode));
  const na = e.provenance.notAvailable;
  for (const p of DIMENSION_PATHS) expect(na.includes(p), 'notAvailable 缺 ' + p + '：' + na.join(','));
  for (const p of PRICING_PATHS) expect(na.includes(p), 'notAvailable 缺 ' + p + '：' + na.join(','));
  expect(na.includes('extCode.value') && na.includes('extCode.level'), 'notAvailable 缺 extCode.*：' + na.join(','));
}

// ── 组 5：迁移指纹（R-13/OP-04）+ data-guard ───────────────
async function groupMigrationFingerprint(deps) {
  const { ensureDetailJsonColumn, DB_PATH } = deps.dbmod;
  const srcPath = path.join(ROOT, 'data', 'temu.db');
  expect(fs.existsSync(srcPath), '源库不存在：' + srcPath);

  // data-guard：本脚本的模块单例库绝不能是生产采集库
  const dbPath = path.resolve(DB_PATH);
  expect(dbPath !== path.resolve(srcPath), 'data-guard 失败：DB_PATH 指向 data/temu.db（' + dbPath + '）');
  expect(!dbPath.startsWith(path.resolve(ROOT, 'data') + path.sep), 'data-guard 失败：DB_PATH 落在 data/ 下（' + dbPath + '）');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-mig-'));
  tmpDirs.push(dir);
  const copyPath = path.join(dir, 'temu.db');

  // online backup 得到含 WAL 内容的一致副本；源库 readonly 打开 ⇒ 本脚本 0 次写源库
  const srcDb = new Database(srcPath, { readonly: true, fileMustExist: true });
  try {
    srcDb.pragma('busy_timeout = 8000');
    await srcDb.backup(copyPath);
  } finally {
    srcDb.close();
  }

  const h = new Database(copyPath);
  try {
    const colsBefore = colCount(h);
    const hadDetailJson = hasDetailJson(h);
    // 为何列数不能写死 12/13：见 WHY_NOT_FIXED_COLUMNS —— 活库已合法扩展到 16 列；
    // 列相关的**真不变量**是「基线 12 列必须全部存在」（存在性集合断言），额外列一律容忍、总数不作判据。
    assertBaselineColumnsPresent(h, { tag: 'migration-fingerprint 迁移前' });
    const rowsBefore = count(h);
    // 不变量（**不是**写死 COUNT(*)=138）：
    //   ① 迁移前真快照（data/.backups/pre-migrate/temu.db，138 行）的每一行在本副本里仍存在；
    //   ② 这些行的 12 列逐字节不变（缺失=0 / 字段差=0）；
    //   ③ 快照 138 行子集 12 列指纹 === DoD 常量；
    //   ④ COUNT(*) 只增不减（新增行总是允许 —— 采集箱会持续增长，实测已 312 行）。
    const guardBefore = assertPreservedRows(h, { tag: 'migration-fingerprint 迁移前' });
    expect(rowsBefore === guardBefore.currentRows, '行数自洽性失败：' + rowsBefore + ' != ' + guardBefore.currentRows);
    expect(guardBefore.added >= 0, '新增行数 ' + guardBefore.added + ' < 0（行被删了）');
    console.log('   [migration-fingerprint] 迁移前 ' + summarizePreservedRows(guardBefore));

    // 样本行取「快照里最小的 goods_id」—— 保证样本必属迁移前那 138 行（不依赖当前库的排序）
    const sampleId = snapshotInfo().rows[0].goods_id;
    const sampleBefore = h.prepare('SELECT * FROM collected_goods WHERE goods_id = ?').get(sampleId);
    expect(!!sampleBefore, '快照样本行 ' + sampleId + ' 在副本里不存在');

    const r = ensureDetailJsonColumn(h); // 真跑一次迁移骨架（仅落在副本上）

    const colsAfter = colCount(h);
    const rowsAfter = count(h);
    const guardAfter = assertPreservedRows(h, { tag: 'migration-fingerprint 迁移后' });
    console.log('   [migration-fingerprint] 迁移后 ' + summarizePreservedRows(guardAfter));
    // 为何列数不能写死 13：ADD COLUMN 的效果是相对**当时真实列数** ±1（副本已有该列则幂等跳过 = 不变），见 WHY_NOT_FIXED_COLUMNS。
    const colsAfterWant = expectedAfterAdd(colsBefore, { skipped: r.skipped });
    expect(colsAfter === colsAfterWant, '迁移后列数 ' + colsAfter + ' != ' + colsAfterWant + '（迁移前 ' + colsBefore + '，skipped=' + r.skipped + '）');
    assertBaselineColumnsPresent(h, { tag: 'migration-fingerprint 迁移后' });
    expect(rowsAfter === rowsBefore, '迁移后行数 ' + rowsAfter + ' != ' + rowsBefore + '（迁移不得增删行）');
    expect(guardAfter.subsetFingerprint === guardBefore.subsetFingerprint, '迁移改变了快照 138 行子集指纹（有行被重写）');
    expect(r.before === rowsBefore && r.after === rowsBefore, 'ensureDetailJsonColumn 返回 ' + JSON.stringify(r) + ' 期望 before/after=' + rowsBefore);
    // skipped 的判据是「副本当时是否已有 detail_json」（直查该列的存在），**不是**用列数 12/13 反推
    if (!hadDetailJson) expect(r.skipped === false, '无 detail_json 的副本应 skipped=false，实为 ' + JSON.stringify(r));
    else expect(r.skipped === true, '已有 detail_json 的副本应 skipped=true，实为 ' + JSON.stringify(r));
    const sampleAfter = h.prepare('SELECT * FROM collected_goods WHERE goods_id = ?').get(sampleId);
    for (const k of Object.keys(sampleBefore)) {
      expect(JSON.stringify(sampleBefore[k]) === JSON.stringify(sampleAfter[k]), '行被重写：列 ' + k + ' 变化（' + JSON.stringify(sampleBefore[k]) + ' -> ' + JSON.stringify(sampleAfter[k]) + '）');
    }
    // 迁移不得改写既有行：该列原本不存在 ⇒ 新值为 NULL；原本已存在 ⇒ 既有值原样不变（旧版写死 NULL，是同一类对副本状态的假设）
    const detailWant = hadDetailJson ? sampleBefore.detail_json : null;
    expect(JSON.stringify(sampleAfter.detail_json) === JSON.stringify(detailWant), '既有行的 detail_json 应为 ' + JSON.stringify(detailWant) + '，实为 ' + JSON.stringify(sampleAfter.detail_json));
  } finally {
    h.close();
  }
}

// ── 组 6：服务端门禁（R-03/R-11）──────────────────────────
function groupServerGate(extract) {
  const okEnv = extract.buildDetail({ readFrom: 'initial_props_store', store: NORMAL_STORE, rawStore: null, url: 'https://www.temu.com/x' }, { goodsId: GOODS_ID, url: 'https://www.temu.com/x' }).envelope;

  // ① 拒绝语义逐条（detail-extract.validateDetailForWrite 是唯一准入点）
  const cases = [
    ['not_object', null, GOODS_ID, 'not_object'],
    ['schema_mismatch', { _meta: { kind: 'other', schema: 'x/0' }, goodsId: GOODS_ID, fetchStatus: 'ok' }, GOODS_ID, 'schema_mismatch'],
    ['goods_id_mismatch', okEnv, '999', 'goods_id_mismatch'],
    ['fetch_status_partial', { ...okEnv, fetchStatus: 'partial' }, GOODS_ID, 'fetch_status_not_ok'],
    ['fetch_status_parse_error', { ...okEnv, fetchStatus: 'parse_error' }, GOODS_ID, 'fetch_status_not_ok'],
    ['fetch_status_rate_limited', { ...okEnv, fetchStatus: 'rate_limited' }, GOODS_ID, 'fetch_status_not_ok'],
  ];
  for (const [tag, detail, gid, code] of cases) {
    const v = extract.validateDetailForWrite(detail, gid);
    expect(v.ok === false && v.code === code, tag + ' 期望 code=' + code + '，实得 ' + JSON.stringify(v));
  }
  // 拒绝消息必须带 fetchStatus=<值> 字面值（R-03 可读性）
  for (const st of ['partial', 'parse_error', 'rate_limited']) {
    const v = extract.validateDetailForWrite({ ...okEnv, fetchStatus: st }, GOODS_ID);
    expect(/fetchStatus=/.test(v.message) && v.message.includes('fetchStatus=' + st), st + ' 拒绝消息缺 fetchStatus 字面值：' + v.message);
  }
  // ② 唯一放行路径：fetchStatus==='ok'
  const okv = extract.validateDetailForWrite(okEnv, GOODS_ID);
  expect(okv.ok === true && okv.code === 'ok', '正常样本应放行：' + JSON.stringify(okv));

  // ③ 源码级顺序（只读）：门禁 → 写入清单 → upsert → detail 写
  const apiSrc = fs.readFileSync(path.join(ROOT, 'server', 'api-server.mjs'), 'utf8');
  const iGate = apiSrc.indexOf('validateDetailForWrite(');
  const iManifest = apiSrc.indexOf('[write-manifest]');
  const iUpsert = apiSrc.indexOf('upsertGoods(items)');
  const iDetailWrite = apiSrc.indexOf('updateGoodsDetail(');
  expect(iGate >= 0, 'api-server.mjs 未找到 validateDetailForWrite( 调用点');
  expect(iManifest >= 0 && iUpsert >= 0 && iDetailWrite >= 0, 'api-server.mjs 缺 [write-manifest]/upsertGoods/updateGoodsDetail');
  expect(iGate < iManifest && iManifest < iUpsert && iUpsert < iDetailWrite, '顺序不对：gate=' + iGate + ' manifest=' + iManifest + ' upsert=' + iUpsert + ' detailWrite=' + iDetailWrite);
  expect(apiSrc.includes('拒绝写入 detail_json'), 'api-server.mjs 缺整批拒绝文案「拒绝写入 detail_json」');
}

// ── 入口 ───────────────────────────────────────────────────
async function main() {
  console.log('=== 采集详情轨验收（fixture 化，离线；6 个断言组）===');
  console.log('库隔离：TEMU_DB_PATH=' + process.env.TEMU_DB_PATH);
  console.log('⚠️ fixture 为「按 bundle 实测路径构造的形状样本」，非实测真实页面（OP-01 未取到成功采样）\n');

  // 先设 env 后再动态 import：db.mjs 的 import 期补列只落在隔离的 tmp 库上
  const extract = await import('../server/detail-extract.mjs');
  const dbmod = await import('../server/db.mjs');

  const groups = [
    ['429-empty-shell', async () => group429EmptyShell(extract)],
    ['rawdata-snapshot', async () => groupRawdataSnapshot(extract)],
    ['normal-sample', async () => groupNormalSample(extract)],
    ['not-available', async () => groupNotAvailable(extract)],
    ['migration-fingerprint', async () => groupMigrationFingerprint({ dbmod })],
    ['server-gate', async () => groupServerGate(extract)],
    ['extension-sync', async () => {
      // 扩展 inject.js 里那份 EXTRACT_DETAIL 是「浏览器侧拷贝」，README 声称与后端**逐字一致**，
      // 但以前没有任何脚本在盯 —— 漂移了会静默坏掉（详情形状对不上写库门禁）。
      //
      // ⚠ 必须**归一化换行**再比：两边的 working-tree 换行不一定一致
      // （本机实测：inject.js 是 w/crlf、detail-extract.mjs 是 w/lf —— 取决于谁被 git 检出、
      //  谁被编辑工具写过；索引里都是 LF）。换行在 JS 里无语义，拿原始字节比会在 Windows 上误报。
      const norm = (s) => String(s ?? '').replace(/\r\n/g, '\n').trimEnd();
      const src = fs.readFileSync(path.join(ROOT, 'extension', 'collect-assistant', 'inject.js'), 'utf8');
      const m = src.match(/const EXTRACT_DETAIL = `([\s\S]*?)`;/);
      expect(m, 'inject.js 里没找到 `const EXTRACT_DETAIL = `...`;`（拷贝被删或改了写法？）');
      const injectSide = norm(m[1]);
      const serverSide = norm(extract.EXTRACT_DETAIL);
      expect(serverSide.length > 100, '后端 EXTRACT_DETAIL 看起来没拿到（长度 ' + serverSide.length + '）');
      expect(serverSide === injectSide,
        'inject.js 的 EXTRACT_DETAIL 与 server/detail-extract.mjs 不一致（漂移了，详情形状会对不上写库门禁）：'
        + `长度 ${serverSide.length} vs ${injectSide.length}`);
      console.log('  ✅ inject.js 的 EXTRACT_DETAIL 与后端逐字一致（归一化换行后 ' + serverSide.length + ' 字符）');
    }],
  ];

  const srcPath = path.join(ROOT, 'data', 'temu.db');
  const before = sourceSnapshot(srcPath);

  let pass = 0;
  const fails = [];
  for (const [name, fn] of groups) {
    try {
      await fn();
      pass++;
      console.log('✅ ' + name);
    } catch (e) {
      fails.push(name);
      console.log('❌ ' + name + ' ' + (e && e.message ? e.message : String(e)));
    }
  }

  // 源库未被本脚本写入（只读证据；若变化可能是常驻 api-server 在写，仅告警）
  const after = sourceSnapshot(srcPath);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    console.log('⚠️ data/temu.db 三件套 sha256 发生变化 —— 本脚本以 readonly 打开、不可能写源库；可能是常驻 api-server 在写，非本脚本所为');
  } else {
    console.log('[guard] data/temu.db{,-wal,-shm} sha256 unchanged=true（本脚本只打开副本）');
  }

  // 关闭隔离库单例，便于 exit 钩子在 Windows 上清理临时文件
  try { dbmod.db.close(); } catch { /* 已关或不可关都不影响结论 */ }

  if (fails.length === 0) {
    console.log('\nOK collect-detail ' + pass + '/7');
    process.exitCode = 0;
  } else {
    console.log('\nFAIL collect-detail ' + pass + '/7（失败：' + fails.join(',') + '）');
    process.exitCode = 1;
  }
}

await main();
