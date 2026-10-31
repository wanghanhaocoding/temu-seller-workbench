/**
 * 商品同步（命令行）—— 把 Temu 卖家中心的商品（图 / 申报价 / 类目 / 在售状态）拉到本地库
 *
 * 用法：
 *   node server/product-sync.mjs                # 四档状态全量同步（并发拉取，约 3 分钟）
 *   node server/product-sync.mjs --bucket=100   # 只刷在售这一档（实测 74 秒；其他档细分保持旧值）
 *   node server/product-sync.mjs --pages=2      # 每档只拉 2 页（自测用）
 *
 * 界面上也有「同步 Temu」按钮，走的是同一套核心（server/product-sync-core.mjs）。
 */

import { createSessionClient } from './session-manager.mjs';
import { runSync, BUCKET_LABEL } from './product-sync-core.mjs';

const args = process.argv.slice(2);
const argNum = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split('=')[1]) : null;
};

const maxPages = argNum('pages');
const onlyBucket = argNum('bucket');
const buckets = onlyBucket != null ? [onlyBucket] : undefined;

const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
};

console.log('=== 商品同步（四档在售状态）===');
const client = await createSessionClient();
console.log('已登录\n');

let line = '';
const summary = await runSync({
  client,
  buckets,
  maxPages,
  onProgress: (p) => {
    const elapsed = '';
    if (p.phase === 'bucket-start') {
      console.log(`\n--- [${p.bucket}] ${p.label}：${p.total} 个，${p.totalPages} 页 ---`);
    } else if (p.phase === 'page') {
      line = `  [${p.page}/${p.totalPages}] ${p.done}/${p.total}  `;
      process.stdout.write('\r' + line);
    }
  },
});

console.log('\n\n✅ 同步完成');
console.log(`   拉取 ${summary.received} 条 SKC 行 / 入库 ${summary.written} 个 SPU`);
console.log(`   耗时 ${fmtTime(summary.elapsedMs)}\n`);
console.log('   在售状态分布（本地库 vs 接口）：');
for (const c of summary.counts) {
  const note = c.api == null ? '（本次未刷该档）' : c.api === c.db ? '✓ 一致' : `⚠ 接口 ${c.api}`;
  console.log(`     ${String(c.bucket).padStart(3)} ${c.label.padEnd(12)} ${String(c.db).padStart(5)}  ${note}`);
}
if (summary.staleMarked) {
  console.log(`      -1 ${BUCKET_LABEL[-1].padEnd(12)} ${String(summary.staleMarked).padStart(5)}  （Temu 已不返回的本地老数据）`);
}
console.log(`\n   库内合计 ${summary.stats.total} · 有图 ${summary.stats.withImage} · 有价 ${summary.stats.withPrice}`);
