/**
 * 扫描「上新生命周期管理」列表，找出带违规（punish）的行，并定位指定 SPU
 * 用法：node scripts/find-violations.mjs [目标SPU] [最大页数]
 */
import fs from 'node:fs';
import { createSessionClient } from '../server/session-manager.mjs';

const targetSpu = process.argv[2] ? String(process.argv[2]) : null;
const maxPages = Number(process.argv[3] ?? 5);
const PAGE = 100;

const client = await createSessionClient();
const LIST = '/api/kiana/mms/robin/searchForChainSupplier';

let found = [];
let target = null;
let total = null;

for (let page = 1; page <= maxPages; page++) {
  const r = await client.globalReq(LIST, { pageSize: PAGE, pageNum: page, removeStatus: 0 });
  const res = r?.result ?? r;
  total = res.total;
  const rows = res.dataList ?? [];
  if (!rows.length) break;

  for (const row of rows) {
    const hasPunish =
      (Array.isArray(row.punishInfoList) && row.punishInfoList.length) ||
      (Array.isArray(row.allPunishInfoList) && row.allPunishInfoList.length) ||
      (Array.isArray(row.skuPunishInfoList) && row.skuPunishInfoList.length);
    if (hasPunish) found.push(row);
    if (targetSpu && String(row.productId) === targetSpu) target = row;
  }
  console.log(`第 ${page} 页：${rows.length} 行，累计带违规 ${found.length} 行` + (target ? '（已找到目标 SPU）' : ''));
  if (target && found.length >= 3) break;
}

console.log(`\ntotal = ${total}`);
console.log('带违规行数 =', found.length);

if (found.length) {
  const r0 = found[0];
  console.log('\n=== 违规行字段（相关 key）===');
  console.log(Object.keys(r0).filter((k) => /punish|violat|reject|todo|appeal|rectif|reason|site/i.test(k)).join(', '));
  console.log('\n=== punishInfoList ===');
  console.log(JSON.stringify(r0.punishInfoList, null, 2).slice(0, 3000));
  console.log('\n=== allPunishInfoList ===');
  console.log(JSON.stringify(r0.allPunishInfoList, null, 2).slice(0, 3000));
  console.log('\n=== skuPunishInfoList ===');
  console.log(JSON.stringify(r0.skuPunishInfoList, null, 2).slice(0, 3000));
  console.log('\n=== 其它相关字段 ===');
  console.log(JSON.stringify({ productId: r0.productId, punishInfoType: r0.punishInfoType, isAllSitesPunished: r0.isAllSitesPunished, releasePunishInfoTime: r0.releasePunishInfoTime, isGoodsAuditReject: r0.isGoodsAuditReject }, null, 2));
}

if (target) {
  console.log('\n=== 目标 SPU 行（精简）===');
  console.log(JSON.stringify({ productId: target.productId, name: (target.productName ?? '').slice(0, 40), punishInfoList: target.punishInfoList, allPunishInfoList: target.allPunishInfoList, skuPunishInfoList: target.skuPunishInfoList, punishInfoType: target.punishInfoType, isAllSitesPunished: target.isAllSitesPunished }, null, 2).slice(0, 3000));
} else if (targetSpu) {
  console.log(`\n未在前 ${maxPages} 页找到 SPU ${targetSpu}`);
}

fs.writeFileSync('data/violation-scan.json', JSON.stringify({ total, found }, null, 2));
console.log('\n已存 data/violation-scan.json');
