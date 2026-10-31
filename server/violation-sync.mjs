/**
 * 「违规待整改」同步（命令行）—— 把 Temu 上新生命周期管理页里的违规明细拉到本地库
 *
 * 用法：
 *   node server/violation-sync.mjs              # 全量（本地 2.3 万个 SPU 分批查，约 1 分钟）
 *   node server/violation-sync.mjs --batches=3  # 只查前 3 批（自测用，不做残留清理）
 *
 * 前提：先跑过商品同步（违规扫描用本地商品库的 SPU 作扫描范围）
 *
 * 界面上也有「同步违规」按钮，走的是同一套核心（server/violation-sync-core.mjs）。
 */

import { createSessionClient } from './session-manager.mjs';
import { runViolationSync } from './violation-sync-core.mjs';

const args = process.argv.slice(2);
const argNum = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split('=')[1]) : null;
};

const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
};

console.log('=== 违规待整改同步 ===');
const client = await createSessionClient();
console.log('已登录\n');

let lastLen = 0;
const summary = await runViolationSync({
  client,
  maxBatches: argNum('batches'),
  onProgress: (p) => {
    let line = '';
    if (p.phase === 'scan-start') {
      line = `扫描：本地 ${p.spuTotal} 个 SPU，分 ${p.batches} 批`;
    } else if (p.phase === 'scan') {
      line = `  [${p.done}/${p.total} 批] 已扫 ${p.scanned} 个商品，命中违规 SPU ${p.found}`;
    } else if (p.phase === 'detail-start') {
      line = `拉违规明细：${p.found} 个 SPU`;
    } else if (p.phase === 'detail') {
      line = `  [${p.done}/${p.total}] 入库 SPU ${p.writtenProducts}`;
    } else if (p.phase === 'retry') {
      line = `  重试 ${p.tag}（第 ${p.attempt} 次）`;
    }
    if (!line) return;
    process.stdout.write('\r' + ' '.repeat(lastLen) + '\r' + line);
    lastLen = line.length;
  },
});

process.stdout.write('\r' + ' '.repeat(lastLen) + '\r');
console.log('✅ 同步完成');
console.log(`   扫描 ${summary.scanned} 个商品 / 命中违规 SPU ${summary.violatingProducts} 个`);
console.log(`   入库 ${summary.writtenRows} 条违规明细（涉及 ${summary.writtenProducts} 个 SPU）`);
if (summary.pruned) console.log(`   清理本地残留 ${summary.pruned} 条（Temu 已不再返回）`);
if (summary.failedBatches.length) console.log(`   ⚠ 列表失败批 ${summary.failedBatches.length} 个（未做残留清理）`);
if (summary.failedDetails.length) console.log(`   ⚠ 明细失败 ${summary.failedDetails.length} 个（未做残留清理）`);
console.log(`   耗时 ${fmtTime(summary.elapsedMs)}`);
console.log(`   本地合计：${summary.stats.total} 条 / ${summary.stats.productCount} 个 SPU\n`);
