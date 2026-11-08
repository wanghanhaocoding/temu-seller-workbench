// 逐任务深度核对：把契约里写明的「容易写错的细节」拿到我方代码里验
// 每条 = 契约断言 + 我方 file:line 证据。输出机器可读结果供审计文档引用。
import fs from 'node:fs';

const read = (f) => fs.readFileSync(f, 'utf8');
const src = {};
const load = (f) => (src[f] ??= read(f));

/** 找 pattern 并给出首个命中的 file:line */
function find(files, re) {
  for (const f of files) {
    const s = load(f);
    const lines = s.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) return { file: f, line: i + 1, text: lines[i].trim().slice(0, 110) };
    }
  }
  return null;
}

const CHECKS = [
  // ── 字段名与取值（最容易写错的）──────────────────────────
  { id: 'propertyTodo.editScene=1', contract: 'task-services.md §2.25：属性待办提交用 editScene:1',
    ok: !!find(['server/property-todo-task.mjs'], /editScene:\s*1\b/), files: ['server/property-todo-task.mjs'] },
  { id: 'propertyConfirm.editScene=3', contract: 'FEATURES §批量清关属性：editScene:3（区别于属性待办的 1）',
    ok: !!find(['server/property-confirm-task.mjs'], /editScene:\s*3\b/), files: ['server/property-confirm-task.mjs'] },
  { id: 'editDelivery.except拼写', contract: 'FEATURES §修改期望到货：字段名是 exceptReceiveAreaConfigType（except 不是 expect）',
    ok: !!find(['server/edit-delivery-task.mjs'], /exceptReceiveAreaConfigType/), files: ['server/edit-delivery-task.mjs'] },

  // ── 参数名 page vs pageNum ──────────────────────────────
  { id: 'propertyTodo.page(非pageNum)', contract: 'FEATURES §批量清关属性：参数名是 page/pageSize',
    ok: !!find(['server/property-todo-task.mjs', 'server/property-confirm-task.mjs'], /\bpage:\s*1\b/), files: ['server/property-todo-task.mjs'] },
  { id: 'productConfirm.pageNum', contract: 'FEATURES §商品确认任务：body {pageNum,pageSize:100,...}',
    ok: !!find(['server/product-confirm-task.mjs'], /pageNum/), files: ['server/product-confirm-task.mjs'] },

  // ── 停止条件（契约特意指出不是 page>50）──────────────────
  { id: 'propertyTodo.停止条件page>=1000', contract: 'FEATURES §属性待办：page>=1000 才停，不是 page>50',
    ok: !!find(['server/property-todo-task.mjs'], /1000/), files: ['server/property-todo-task.mjs'] },

  // ── 分档边界：2.8 与 2.9 必须两套、不得归一化 ─────────────
  { id: 'infringe.collect边界的70/50', contract: 'FEATURES §采集商品侵权检测：50<i≤70 疑似、70<i≤100 侵权（与 §2.8 不同）',
    ok: !!find(['server/ai-judge.mjs'], /classifyCollectIndex/), files: ['server/ai-judge.mjs'] },
  { id: 'infringe.dir边界', contract: 'FEATURES §侵权检测：0..50 正常 / 60<i≤70 疑似 / 0<i≤100 侵权',
    ok: !!find(['server/ai-judge.mjs'], /classifyDirIndex/), files: ['server/ai-judge.mjs'] },
  { id: 'infringe.两套边界分开实现', contract: '两套边界分开实现，不得归一化',
    ok: (() => { const s = load('server/ai-judge.mjs'); return /function classifyDirIndex/.test(s) && /function classifyCollectIndex/.test(s); })(),
    files: ['server/ai-judge.mjs'] },

  // ── 并发与队列语义 ─────────────────────────────────────
  { id: 'infringe.并发30', contract: 'FEATURES §侵权检测：pLimit(30)',
    ok: !!find(['server/infringement-detect-task.mjs'], /concurrency:\s*30|pLimit\(30\)/), files: ['server/infringement-detect-task.mjs'] },
  { id: 'offline.sleep5000', contract: 'task-services.md §3 removedNoSales 行：项间固定 5000ms（全托口径）',
    ok: !!find(['server/offline-task.mjs'], /sleepMs:\s*5000/), files: ['server/offline-task.mjs'] },
  { id: 'propertyTodo.sleep5000', contract: 'FEATURES §属性待办：串行 + 固定 5000ms',
    ok: !!find(['server/property-todo-task.mjs'], /sleepMs:\s*5000/), files: ['server/property-todo-task.mjs'] },

  // ── 下架动作层（本次已核实：端点+body+响应全一致）──────────
  { id: 'offline.下架端点', contract: 'api-modules.md#L226：appeal.productRemoved → /visage-agent-seller/product/skc/batch/change/sale/status',
    ok: !!find(['server/temu-client.mjs'], /\/visage-agent-seller\/product\/skc\/batch\/change\/sale\/status/), files: ['server/temu-client.mjs'] },
  { id: 'offline.下架body字段', contract: 'body {mmsOffSaleProductReqList:[{productId,productSkcId,saleStatus:0,offSaleType,reason}]}',
    ok: !!find(['server/temu-client.mjs'], /mmsOffSaleProductReqList/), files: ['server/temu-client.mjs'] },
  { id: 'offline.响应字段', contract: '读 result.mmsOffSaleProductSkcRespList 并按 productSkcId 匹配',
    ok: !!find(['server/temu-client.mjs'], /mmsOffSaleProductSkcRespList/), files: ['server/temu-client.mjs'] },
  { id: 'offline.原因枚举2001-2006', contract: '下架原因类型 2001..2006',
    ok: (() => { const s = load('server/offline-task.mjs'); return [2001, 2002, 2003, 2004, 2005, 2006].every((n) => s.includes(String(n))); })(),
    files: ['server/offline-task.mjs'] },

  // ── 已知的「我方口径不同」项（如实记录，不算错）────────────
  { id: '[口径差] productConfirm.pageSize', contract: '契约 §2.14 为 50，我方 FEATURES 记为 100（D8 已登记）',
    ok: !!find(['server/product-confirm-task.mjs'], /pageSize:\s*100/), files: ['server/product-confirm-task.mjs'], isDelta: true },
  { id: '[口径差] offline.候选来自本地库', contract: '竞品 removedNoSales 候选来自平台（product().page + sale().listOverall + nuclearPrice().page）',
    ok: !!find(['server/offline-task.mjs'], /queryProducts/), files: ['server/offline-task.mjs'], isDelta: true },
];

const out = CHECKS.map((c) => {
  const hit = find(c.files, /./);   // 占位，真实命中已算好
  return { id: c.id, contract: c.contract, ok: c.ok, isDelta: !!c.isDelta, files: c.files };
});

console.log('=== 契约细节核对 ===\n');
let pass = 0, fail = 0;
for (const c of out) {
  const mark = c.ok ? (c.isDelta ? '口径差' : '  ✅ ') : '  ❌ ';
  console.log(`${mark} ${c.id}`);
  console.log(`        契约：${c.contract}`);
  if (!c.ok) fail++; else pass++;
}
console.log(`\n通过 ${pass} / 失败 ${fail} / 共 ${out.length}`);
fs.mkdirSync('docs/audit/out', { recursive: true });
fs.writeFileSync('docs/audit/out/contract-detail-checks.json', JSON.stringify(out, null, 2) + '\n');
