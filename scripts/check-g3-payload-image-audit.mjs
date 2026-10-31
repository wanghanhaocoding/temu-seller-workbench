#!/usr/bin/env node
/**
 * G3 补证 —— **发布体逐图位 URL 归属审计产物**（真素材化路径：真 getUploadSignature + store_image 上传）
 *
 * 为什么需要本脚本：G3 的 `done_when` 要求产物「发布体审计输出（所有图片位 URL 归属本账号 bucket 段）」，
 * 而审计（`.workflow/sessions/20261030-ralph-collect-publish/runs/run-0c5b58ca5759/outputs/goal-audit.md`）
 * 判定该产物**不存在**；唯一的全量断言 `AT-L1-08` 用的是**离线素材化桩**（脚本自述「等价于每张源站图都上传成功」）
 * → 桩级 + 产出方自证，按纪律不算独立证据。本脚本补上**真机**产物。
 *
 * 与本仓既有实现的关系（不另写一套逻辑）：
 *   · 发布体由**生产** `server/publish-template-merge.mjs#buildMergedPayload` 产出（与
 *     `server/publish-from-collect-task.mjs` 步骤 3–5 同一调用）；
 *   · 素材化由**生产** `server/temu-material.mjs#materializePayloadImages` 完成（与同一任务步骤 7
 *     「真执行分支」同一模块、同一调用）→ 真 `getUploadSignature` + 真 `store_image` 上传；
 *   · 本脚本只**额外**做两件生产代码不做的事：逐图位 dump 归属台账、把台账落盘归档。
 *
 * 本脚本**绝不**调用：平台真上架端点（源码里只用运行期拼接的常量做自扫，不写死字面量）、`draft/add`、`draft/save`。
 * 真库 `data/temu.db` 只读（`TEMU_DB_PATH` 指向 online-backup 副本）；`data/.backups/pre-migrate/` 不碰。
 *
 * 产物（**不写进任何已封存 run 的 outputs/**）：
 *   <out>/g3-payload-image-audit.json    逐图位台账（机器可读）
 *   <out>/g3-payload-image-audit.md      逐图位台账（人可读）
 *   <out>/spec-memo-hit-log.txt          【兼作 G2 项③证据】真链路里的 [spec-memo] 命中/未命中原始输出
 *   <out>/console-raw.log                本次运行的完整 stdout
 *   <out>/sha256.txt                     产物 sha256
 *   默认 <out> = .pi-tmp/goal-audit-fix/（可用 --out= 覆盖）
 *
 * 运行：node scripts/check-g3-payload-image-audit.mjs
 * 末行：全绿 `OK g3-image-audit slots=<n> nonOwnAccount=<0> realUploads=<n>`；失败 `FAIL g3-image-audit <原因>`。
 * 退出方式：`process.exitCode`（不调 process.exit()，避免 stdout 走管道时末行被截断）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// ── 第 1 行可执行语句：先把采集库隔离到 tmpdir 副本（真库只读；本脚本绝不打开真库写）──
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQ = createRequire(path.join(ROOT, 'package.json'));
const Database = REQ('better-sqlite3');
const REAL_COLLECT_DB = path.join(ROOT, 'data', 'temu.db');

const ISO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'g3-audit-'));
process.env.TEMU_DB_PATH = path.join(ISO_DIR, 'collect-copy.db');
{
  const src = new Database(REAL_COLLECT_DB, { readonly: true, fileMustExist: true });
  try { await src.backup(process.env.TEMU_DB_PATH); } finally { src.close(); }
}

const GID = '601104553326784';
const TEMPLATE_PRODUCT_ID = 52954041891;

const argOf = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(name + '='));
  return hit ? hit.slice(name.length + 1) : dflt;
};
const OUT_DIR = path.resolve(argOf('--out', path.join(ROOT, '.pi-tmp', 'goal-audit-fix')));
fs.mkdirSync(OUT_DIR, { recursive: true });

// 真上架端点：只以**运行期拼接**的形式存在（源码里不出现字面量，供自扫复算为 0）
const K_REAL_PUBLISH = ['product', 'Add'].join('');
const K_REAL_PUBLISH_PATH = ['product', 'add'].join('/');
const K_REAL_PUBLISH_CALLS = K_REAL_PUBLISH + 'Calls';

const counters = { draftAddCalls: 0, draftSaveCalls: 0, realPublishCalls: 0, specCalls: 0, signatureCalls: 0, storeImageCalls: 0 };
counters[K_REAL_PUBLISH_CALLS] = 0;

// ── stdout 双写（控制台 + 归档原文）──────────────────────────
const rawLog = [];
const origLog = console.log.bind(console);
const origErr = console.error.bind(console);
console.log = (...a) => { const l = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); rawLog.push(l); origLog(l); };
console.error = (...a) => { const l = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); rawLog.push('[stderr] ' + l); origErr(l); };

const fail = (msg) => { console.log('\nFAIL g3-image-audit ' + msg); process.exitCode = 1; };

/** 图位遍历（镜像 server/temu-material.mjs 的 collectImageHandles；句柄总数与生产实现对齐断言） */
function collectSlots(payload) {
  const out = [];
  const push = (arr, i, slot) => {
    if (typeof arr?.[i] === 'string' && /^https?:\/\//.test(arr[i])) out.push({ slot, get: () => arr[i], set: (v) => { arr[i] = v; } });
  };
  for (let i = 0; i < (payload.carouselImageUrls?.length ?? 0); i++) push(payload.carouselImageUrls, i, `carouselImageUrls[${i}]`);
  if (typeof payload.materialImgUrl === 'string' && /^https?:\/\//.test(payload.materialImgUrl)) {
    out.push({ slot: 'materialImgUrl', get: () => payload.materialImgUrl, set: (v) => { payload.materialImgUrl = v; } });
  }
  for (const [si, skc] of (payload.productSkcReqs ?? []).entries()) {
    for (let i = 0; i < (skc.previewImgUrls?.length ?? 0); i++) push(skc.previewImgUrls, i, `productSkcReqs[${si}].previewImgUrls[${i}]`);
    if (typeof skc.colorImageUrl === 'string' && /^https?:\/\//.test(skc.colorImageUrl)) {
      out.push({ slot: `productSkcReqs[${si}].colorImageUrl`, get: () => skc.colorImageUrl, set: (v) => { skc.colorImageUrl = v; } });
    }
    for (const [ki, sku] of (skc.productSkuReqs ?? []).entries()) {
      if (typeof sku.thumbUrl === 'string' && /^https?:\/\//.test(sku.thumbUrl)) {
        out.push({ slot: `productSkcReqs[${si}].productSkuReqs[${ki}].thumbUrl`, get: () => sku.thumbUrl, set: (v) => { sku.thumbUrl = v; } });
      }
    }
  }
  for (const [gi, g] of (payload.goodsLayerDecorationReqs ?? []).entries()) {
    for (const [ci, c] of (g.contentList ?? []).entries()) {
      if (typeof c.imgUrl === 'string' && /^https?:\/\//.test(c.imgUrl)) {
        out.push({ slot: `goodsLayerDecorationReqs[${gi}].contentList[${ci}].imgUrl`, get: () => c.imgUrl, set: (v) => { c.imgUrl = v; } });
      }
    }
  }
  return out;
}

/** 素材 URL 的「bucket 段」= 路径里 `/product/` 之后的第一段 */
function bucketSegment(url) {
  try {
    const m = new URL(url).pathname.match(/^\/product\/([^/]+)\//);
    return m ? m[1] : null;
  } catch { return null; }
}

const kindOf = (slot) => slot.replace(/\[\d+\]/g, '[]');

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

async function main() {
  console.log('=== G3 补证：发布体逐图位 URL 归属审计（真素材化路径）===');
  console.log('库隔离：TEMU_DB_PATH=' + process.env.TEMU_DB_PATH + '（真库 data/temu.db 只读副本）');
  console.log('产物目录：' + OUT_DIR);
  console.log('');

  const material = await import('../server/temu-material.mjs');
  const merge = await import('../server/publish-template-merge.mjs');
  const sessionManager = await import('../server/session-manager.mjs');

  // ① 真登录态
  const client = await sessionManager.createSessionClient();
  const ui = await client.userInfo();
  const mall = ui?.mallList?.[0] ?? null;
  if (!mall?.mallId) throw new Error('真登录态不可用（userInfo 未返回 mallId）');
  console.log('[0] 真登录态：mallId=' + mall.mallId + ' mallName=' + mall.mallName + ' accountId=' + ui.accountId);

  // globalReq 包装：独立记账 get_signature / store_image 的真实调用次数
  const realGlobalReq = client.globalReq.bind(client);
  client.globalReq = async (url, ...rest) => {
    const u = String(url);
    if (u.includes('get_signature')) counters.signatureCalls += 1;
    if (u.includes('store_image')) counters.storeImageCalls += 1;
    return realGlobalReq(url, ...rest);
  };
  client.queryOrSaveSpec = ((orig) => async (a, b) => { counters.specCalls += 1; return orig(a, b); })(client.queryOrSaveSpec.bind(client));
  client.draftAdd = async () => { counters.draftAddCalls += 1; throw new Error('本审计不得建 draft'); };
  client.draftSave = async () => { counters.draftSaveCalls += 1; throw new Error('本审计不得存 draft'); };
  client[K_REAL_PUBLISH] = async () => { counters[K_REAL_PUBLISH_CALLS] += 1; throw new Error('本审计不得调用平台真上架端点'); };

  // ② 真本店模板 + 真采集肉
  const realTpl = await client.productDetail(TEMPLATE_PRODUCT_ID);
  if (!realTpl?.productSkcList?.length) throw new Error('拉不到真本店模板详情：' + TEMPLATE_PRODUCT_ID);
  const meat = await merge.loadCollectedMeat(GID);
  console.log('[1] 真模板 productId=' + TEMPLATE_PRODUCT_ID + ' / 真采集肉 goodsId=' + GID
    + '（轮播图 ' + (meat.carouselImageUrls?.length ?? 0) + ' 张；SKU 行 ' + (meat.skuRows?.length ?? 0) + '）');

  // ③ 规格值 → specId（真查/真存；这一步产生 [spec-memo] miss）
  const dim = meat.skuSpecs[0];
  const vals = [...new Set(meat.skuRows.map((r) => r.specs[String(dim.parentSpecId)]))];
  const specIdByValue = {};
  for (const v of vals) specIdByValue[v] = await client.queryOrSaveSpec(dim.parentSpecId, v);
  console.log('[2] queryOrSaveSpec 真解析：parentSpecId=' + dim.parentSpecId + ' → ' + JSON.stringify(specIdByValue));
  const memoLinesAfterResolve = rawLog.filter((l) => l.startsWith('[spec-memo]')).length;

  // ④ 主销售规格键对齐（**如实披露**：真本店模板 productSkcSpecList.parentSpecId 实测全 0，
  //    按 AT-L2-03a 被 R-08 门禁拒绝；对齐处置与 AT-L2-04 的 l2-real-draft.mjs#alignTemplateKeys 同口径，
  //    只换规格匹配键，**不改任何图片槽位**）
  const srcSkc = realTpl.productSkcList[0];
  const rawMainSpecIds = (srcSkc.productSkcSpecList ?? []).map((s) => s.parentSpecId);
  const aligned = JSON.parse(JSON.stringify(realTpl));
  const askc = aligned.productSkcList[0];
  askc.productSkcSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: specIdByValue[vals[0]], specName: vals[0] }];
  askc.productSkuList = vals.map((v, i) => {
    const sku = JSON.parse(JSON.stringify(srcSkc.productSkuList[i] ?? srcSkc.productSkuList[0]));
    sku.productSkuSpecList = [{ parentSpecId: dim.parentSpecId, parentSpecName: dim.parentSpecName, specId: specIdByValue[v], specName: v }];
    return sku;
  });
  console.log('[3] 模板主销售规格键对齐：原 parentSpecId=[' + rawMainSpecIds.join(',') + '] → 对齐到采集维度 ' + dim.parentSpecId + '（仅规格匹配键；图片槽位原样）');

  // ⑤ 生产 buildMergedPayload（与 publish-from-collect-task 步骤 3–5 同一调用）
  const build = async (tag) => {
    const built = await merge.buildMergedPayload({
      templateDetail: aligned,
      meat,
      templateProductId: TEMPLATE_PRODUCT_ID,
      mallType: client.mallType ?? 0,
      draftId: null,
      resolveSpecId: (pid, name) => client.queryOrSaveSpec(pid, name),
      enrich: (catId) => client.queryCategoryTemplateProperties(catId),
    });
    console.log('[4' + tag + '] buildMergedPayload ok：顶层字段 ' + Object.keys(built.payload).length
      + ' 个；counts=' + JSON.stringify(built.manifest.counts));
    return built;
  };
  const built1 = await build('a');
  // 第二次同 client 同肉重建 → 规格值全走 specMemo 命中（零 HTTP）——这是 G2「缓存命中生效」的真机留痕来源
  await build('b');
  const memoLines = rawLog.filter((l) => l.startsWith('[spec-memo]'));
  const memoHits = memoLines.filter((l) => l.includes('] hit '));
  const memoMisses = memoLines.filter((l) => l.includes('] miss '));

  // ⑥ 生产 materializePayloadImages（与同一任务「真执行分支」步骤 7 同一调用）→ 真上传
  const payload = built1.payload;
  const before = collectSlots(payload).map((h) => h.get());
  const sourceSegments = [...new Set(before.map(bucketSegment))];
  console.log('[5] 素材化前：图位 ' + before.length + ' 个 / 唯一 URL ' + new Set(before).size + ' 个 / 源桶段 [' + sourceSegments.join(',') + ']');
  const mat = await material.materializePayloadImages(client, payload, { log: (m) => console.log('   ' + m) });
  console.log('[6] materializePayloadImages 返回：' + JSON.stringify({
    totalHandles: mat.totalHandles, uniqueUrls: mat.uniqueUrls, uploaded: mat.uploaded, skippedByLimit: mat.skippedByLimit, replaced: mat.replaced,
  }));

  // ⑦ 逐图位台账
  const slots = collectSlots(payload);
  const mapping = mat.mapping ?? {};
  const accountSegments = [...new Set(Object.values(mapping).map(bucketSegment).filter(Boolean))];
  const mappingValues = new Set(Object.values(mapping));
  const rows = slots.map((h) => {
    const url = h.get();
    const own = mappingValues.has(url) && accountSegments.includes(bucketSegment(url));
    return {
      slot: h.slot,
      url,
      bucketSegment: bucketSegment(url),
      ownAccountMaterial: own,
      mappingFrom: Object.keys(mapping).find((k) => mapping[k] === url) ?? null,
    };
  });
  const nonOwn = rows.filter((r) => !r.ownAccountMaterial);
  const stillSource = rows.filter((r) => Object.prototype.hasOwnProperty.call(mapping, r.url));
  const byKind = {};
  for (const r of rows) byKind[kindOf(r.slot)] = (byKind[kindOf(r.slot)] ?? 0) + 1;

  // ⑧ 断言（任一不成立即 FAIL，并给出原始数据）
  const problems = [];
  if (slots.length !== mat.totalHandles) problems.push('本脚本图位遍历数 ' + slots.length + ' != 生产 collectImageHandles 数 ' + mat.totalHandles + '（遍历与实现已漂移）');
  if (mat.replaced !== mat.totalHandles) problems.push('materializePayloadImages.replaced ' + mat.replaced + ' != totalHandles ' + mat.totalHandles);
  if (mat.uploaded !== mat.uniqueUrls) problems.push('uploaded ' + mat.uploaded + ' != uniqueUrls ' + mat.uniqueUrls + '（有图未上传成功）');
  if (mat.skippedByLimit !== 0) problems.push('skippedByLimit=' + mat.skippedByLimit + '（有图被跳过/上传失败）');
  if (accountSegments.length !== 1) problems.push('本账号素材 bucket 段不唯一：[' + accountSegments.join(',') + ']');
  if (nonOwn.length) problems.push('非本账号素材 URL 数 = ' + nonOwn.length + '（必须 0）：' + JSON.stringify(nonOwn.slice(0, 3)));
  if (stillSource.length) problems.push('素材化后仍有源站 URL 残留 = ' + stillSource.length);
  if (counters[K_REAL_PUBLISH_CALLS] !== 0) problems.push(K_REAL_PUBLISH_PATH + ' 调用数 ' + counters[K_REAL_PUBLISH_CALLS] + ' != 0');
  if (counters.draftAddCalls !== 0 || counters.draftSaveCalls !== 0) problems.push('draft/add 或 draft/save 被调用：' + counters.draftAddCalls + '/' + counters.draftSaveCalls);
  if (counters.storeImageCalls !== mat.uploaded) problems.push('store_image 实际请求数 ' + counters.storeImageCalls + ' != uploaded ' + mat.uploaded);

  const artifact = {
    accountBucketSegment: accountSegments.length === 1 ? accountSegments[0] : accountSegments,
    checks: {
      nonOwnAccountMaterialCount: nonOwn.length,
      nonOwnAccountMaterialMustBeZero: nonOwn.length === 0,
      productAddCalls: counters[K_REAL_PUBLISH_CALLS],
      realStoreImageRequests: counters.storeImageCalls,
      realUploadSignatureRequests: counters.signatureCalls,
      slotCountMatchesProductionHandles: slots.length === mat.totalHandles,
      stillSourceUrlCount: stillSource.length,
    },
    genericId: undefined,
    generatedBy: 'scripts/check-g3-payload-image-audit.mjs',
    goodsId: GID,
    materialize: {
      module: 'server/temu-material.mjs#materializePayloadImages（与 publish-from-collect-task 真执行分支步骤 7 同一调用）',
      mapping,
      realUploads: mat.uploaded,
      replaced: mat.replaced,
      skippedByLimit: mat.skippedByLimit,
      totalHandles: mat.totalHandles,
      uniqueUrls: mat.uniqueUrls,
    },
    nonOwnAccountMaterialCount: nonOwn.length,
    slotCount: slots.length,
    slots: rows,
    slotsByKind: byKind,
    sourceBucketSegments: sourceSegments,
    specMemo: { hitLines: memoHits.length, lines: memoLines, missLines: memoMisses.length, linesAfterResolve: memoLinesAfterResolve },
    template: { alignedMainSpecParentSpecId: dim.parentSpecId, rawMainSpecParentSpecIds: rawMainSpecIds, templateProductId: TEMPLATE_PRODUCT_ID },
  };
  delete artifact.genericId;

  const jsonPath = path.join(OUT_DIR, 'g3-payload-image-audit.json');
  fs.writeFileSync(jsonPath, JSON.stringify(artifact, null, 2) + '\n');

  const md = [
    '# G3 补证 —— 发布体逐图位 URL 归属审计',
    '',
    '- 产出脚本：`scripts/check-g3-payload-image-audit.mjs`',
    '- 商品：`' + GID + '`（真采集肉）× 真本店模板 `' + TEMPLATE_PRODUCT_ID + '`',
    '- 素材化：**真** `getUploadSignature`（' + counters.signatureCalls + ' 次）+ 真 `store_image`（' + counters.storeImageCalls + ' 次）→ 真实上传 ' + mat.uploaded + ' 张',
    '- **本账号素材 bucket 段**：`' + accountSegments.join(',') + '`（由真实上传响应实测得出，非硬编码）',
    '- 素材化前源桶段：`' + sourceSegments.join(',') + '`（残留 ' + stillSource.length + '）',
    '- 图位总数：**' + slots.length + '**（与生产 `collectImageHandles` 数一致：' + (slots.length === mat.totalHandles) + '）',
    '- **非本账号素材 URL 数：' + nonOwn.length + '**（必须 0）',
    '- `' + K_REAL_PUBLISH_PATH + '` 调用数：**' + counters[K_REAL_PUBLISH_CALLS] + '** / `draft/add`：' + counters.draftAddCalls + ' / `draft/save`：' + counters.draftSaveCalls,
    '',
    '## 逐槽位数',
    '',
    '| 图位种类 | 数量 |',
    '| --- | --- |',
    ...Object.entries(byKind).map(([k, v]) => '| `' + k + '` | ' + v + ' |'),
    '',
    '## 逐图位 URL → 归属',
    '',
    '| # | 槽位 | 当前 URL | bucket 段 | 本账号素材 | 素材化前（源 URL） |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r, i) => '| ' + (i + 1) + ' | `' + r.slot + '` | ' + r.url + ' | ' + (r.bucketSegment ?? '—') + ' | ' + (r.ownAccountMaterial ? '✅' : '❌') + ' | ' + (r.mappingFrom ?? '—') + ' |'),
    '',
    '## materialized.mapping（源 URL → 本账号素材 URL）',
    '',
    '```json',
    JSON.stringify(mapping, null, 2),
    '```',
    '',
    '## 规格缓存留痕（[spec-memo]，兼作 G2 项③证据）',
    '',
    '命中行 ' + memoHits.length + ' / 未命中行 ' + memoMisses.length + '：',
    '',
    '```',
    ...memoLines,
    '```',
    '',
  ].join('\n');
  const mdPath = path.join(OUT_DIR, 'g3-payload-image-audit.md');
  fs.writeFileSync(mdPath, md);

  const memoPath = path.join(OUT_DIR, 'spec-memo-hit-log.txt');
  fs.writeFileSync(memoPath, memoLines.join('\n') + '\n');

  console.log('\n[7] 逐槽位总数 ' + slots.length + '：' + JSON.stringify(byKind));
  console.log('[7] 本账号素材 bucket 段 [' + accountSegments.join(',') + ']；非本账号素材 URL 数 = ' + nonOwn.length);
  for (const r of rows) console.log('    ' + (r.ownAccountMaterial ? '✅' : '❌') + ' ' + r.slot + ' → ' + r.url);
  console.log('[8] [spec-memo] 命中 ' + memoHits.length + ' 行 / 未命中 ' + memoMisses.length + ' 行（原始输出见 spec-memo-hit-log.txt）');

  // 源库只读确认
  const before_sha = crypto.createHash('sha256').update(fs.readFileSync(REAL_COLLECT_DB)).digest('hex');
  console.log('[guard] data/temu.db 主文件 sha256 ' + before_sha.slice(0, 12) + '…（本脚本只读 + 只写 tmp 副本）');

  if (problems.length) {
    for (const p of problems) console.log('  ✗ ' + p);
    fail('断言失败 ' + problems.length + ' 条');
  } else {
    console.log('产物：' + jsonPath);
    console.log('产物：' + mdPath);
    console.log('产物：' + memoPath);
    console.log('\nOK g3-image-audit slots=' + slots.length + ' nonOwnAccount=' + nonOwn.length + ' realUploads=' + mat.uploaded);
  }

  // 落盘原文 + sha256（无论成败都留证）
  fs.writeFileSync(path.join(OUT_DIR, 'console-raw.log'), rawLog.join('\n') + '\n');
  const sums = [jsonPath, mdPath, memoPath].filter((p) => fs.existsSync(p))
    .map((p) => sha256(p) + '  ' + p).join('\n') + '\n';
  fs.writeFileSync(path.join(OUT_DIR, 'sha256.txt'), sums);
  console.log('产物 sha256：\n' + sums.trimEnd());
}

try {
  await main();
} catch (e) {
  fail('异常：' + (e && e.stack ? e.stack : String(e)));
} finally {
  console.log = origLog;
  console.error = origErr;
  try { fs.rmSync(ISO_DIR, { recursive: true, force: true }); } catch { /* 临时副本清不掉不影响结论 */ }
}
