#!/usr/bin/env node
/**
 * 抠图产物回填淘金出海「生产图」命令行入口
 *
 * 用法：
 *   node scripts/push-cutout-to-taojin.mjs <抠图产物路径> [--write]
 *
 * 说明：
 *   - 默认 dryRun（演练模式）：仅计算并打印将回填的订单，不上传也不绑定
 *   - 追加 --write：真实上传图库并逐单绑定生产图，逐单打印成功／失败结果
 *   - 要求：Node.js 18+（ESM，零第三方依赖）；异常或存在失败单时以退出码 1 退出
 */

import { pushCutoutToTaojin, summarize } from '../server/cutout-upload-bridge.mjs';

const USAGE = '用法：node scripts/push-cutout-to-taojin.mjs <抠图产物路径> [--write]';

function parseArgs(argv) {
  let outFile = null;
  let write = false;

  for (const arg of argv) {
    if (arg === '--write') {
      write = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}\n${USAGE}`);
    } else if (!outFile) {
      outFile = arg;
    } else {
      throw new Error(`多余的位置参数：${arg}\n${USAGE}`);
    }
  }

  if (!outFile) {
    throw new Error(`缺少 <抠图产物路径> 参数\n${USAGE}`);
  }

  return { outFile, dryRun: !write };
}

/** 格式化单条订单标识，方便逐单核对 */
function formatOrder(item) {
  const no = item.orderNo ? `订单号 ${item.orderNo}` : '无订单号';
  return `${no}（orderId=${item.orderId}, productSkuId=${item.productSkuId}）`;
}

async function main() {
  const { outFile, dryRun } = parseArgs(process.argv.slice(2));
  const res = await pushCutoutToTaojin({ outFile, dryRun });

  console.log(summarize(res));

  if (res.skipped) return;

  if (dryRun) {
    console.log('演练模式（未写入线上数据，追加 --write 才会实际执行），将回填以下订单：');
    for (const [idx, target] of res.targets.entries()) {
      console.log(`  [${idx + 1}/${res.targets.length}] ${formatOrder(target)}`);
    }
    return;
  }

  let failCount = 0;
  for (const [idx, item] of res.results.entries()) {
    const prefix = `  [${idx + 1}/${res.results.length}] ${formatOrder(item)}`;
    if (item.ok) {
      const urlPart = item.fileUrl ? `  ${item.fileUrl}` : '';
      console.log(`${prefix}  ✅ 成功${urlPart}`);
    } else {
      failCount += 1;
      console.error(`${prefix}  ❌ 失败：${item.error}`);
    }
  }

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`错误：${err?.message ?? String(err)}`);
  process.exit(1);
});
