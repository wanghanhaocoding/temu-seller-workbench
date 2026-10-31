/**
 * 试探违规相关接口的请求体（只读）
 * 用法：node scripts/probe-violation-api.mjs [productId]
 */
import { createSessionClient } from '../server/session-manager.mjs';

const pid = Number(process.argv[2] ?? 56969461702);
const client = await createSessionClient();
console.log('已登录 | productId =', pid, '\n');

const ENDPOINTS = [
  '/api/kiana/mms/robin/queryPunishInfo',
  '/api/kiana/mms/robin/queryViolationInfo',
  '/api/kiana/mms/robin/queryViolationMaterialInfo',
  '/api/kiana/mms/robin/queryGoodsSkuOffSaleReason',
];

const BODIES = [
  {},
  { productId: pid },
  { productIdList: [pid] },
  { typeId: pid },
  { productId: pid, pageSize: 10, pageNum: 1 },
  { productIdList: [pid], pageSize: 10, pageNum: 1 },
];

for (const path of ENDPOINTS) {
  console.log('######## ' + path);
  for (const body of BODIES) {
    try {
      const r = await client.globalReq(path, body);
      const s = JSON.stringify(r);
      console.log('  OK  ' + JSON.stringify(body) + '  →  ' + s.slice(0, 500));
    } catch (e) {
      console.log('  ERR ' + JSON.stringify(body) + '  →  ' + String(e.message).slice(0, 160));
    }
  }
  console.log();
}
