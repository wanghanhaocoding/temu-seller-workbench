#!/usr/bin/env node
/**
 * 回填收件目录 index.json 里缺失的订单商品名（title）。
 *
 * 为什么需要：品类识别原先只匹配订单规格（`spec`），而淘金的规格常常是纯尺寸
 * （「40cmX60cm」），品类词其实在**商品名**里（「长方形法兰绒地垫…」）——
 * 结果是大量图被识别成「未分类」。taojin-pull 现已把 title 一起写进账本，
 * 但**改动之前拉取的旧账本没有这个字段**，本脚本负责补上，不用重拉图片。
 *
 * 前提：淘金出海专用窗口开着且已登录（callApi 走页面内 fetch，token 不离开浏览器）。
 *
 * 只做一件事：给 `images[].orders[]` 补 `title`。已 decided 的字段一律不碰，
 * 图片不重新下载，产物不动。写入用「临时文件 + rename」保证原子性。
 *
 * 用法：
 *   node scripts/backfill-cutout-titles.mjs            # 实际写回
 *   node scripts/backfill-cutout-titles.mjs --dry-run  # 只报会补什么，不写
 */

import fs from 'node:fs';
import path from 'node:path';

import { fetchOrderPage } from '../server/taojin-client.mjs';

const INDEX = path.resolve('data', 'cutout', 'in', 'index.json');
const dryRun = process.argv.includes('--dry-run');

/** 轮询哪些状态：待整理/待推送/生产中/已打包 + 已发货（订单可能已流到后面几个态） */
const ORDER_STATUSES = [0, 1, 4, 5, 6];

async function main() {
  if (!fs.existsSync(INDEX)) {
    console.error('账本不存在：' + INDEX);
    process.exitCode = 1;
    return;
  }
  const idx = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
  const images = Array.isArray(idx.images) ? idx.images : [];

  // 收集缺失 title 的订单号
  const missing = new Set();
  for (const im of images) {
    for (const o of im.orders ?? []) {
      if (!o?.title && o?.orderNo) missing.add(String(o.orderNo));
    }
  }
  if (!missing.size) {
    console.log('账本里所有订单都已有 title，无需回填。');
    return;
  }
  console.log(`待回填 ${missing.size} 个订单的商品名…`);

  // 拉订单建 orderNo → title 映射（分页扫几个状态；淘金一页最多 200）
  const titleByOrder = new Map();
  for (const st of ORDER_STATUSES) {
    for (let pageNo = 1; pageNo <= 50; pageNo++) {
      const p = await fetchOrderPage({ orderStatus: st, pageNo, pageSize: 200 });
      const list = p?.list ?? [];
      for (const o of list) {
        const no = o?.originalPurchaseOrderSn ?? o?.orderNo;
        if (no && o?.productName) titleByOrder.set(String(no), String(o.productName));
      }
      if (!list.length || list.length < 200) break;
    }
    // 这个状态扫完就已经全覆盖 → 不用再扫后面的状态
    if ([...missing].every((n) => titleByOrder.has(n))) break;
  }

  let filled = 0;
  const stillMissing = [];
  for (const im of images) {
    for (const o of im.orders ?? []) {
      if (o?.title || !o?.orderNo) continue;
      const t = titleByOrder.get(String(o.orderNo));
      if (t) { o.title = t; filled++; } else { stillMissing.push(String(o.orderNo)); }
    }
  }

  console.log(`\n匹配到商品名 ${filled} 条；仍未找到 ${stillMissing.length} 条`
    + (stillMissing.length ? `（可能订单已超出扫描的状态范围）：${stillMissing.slice(0, 5).join(', ')}` : ''));

  if (dryRun) {
    console.log('\n[dry-run] 未写回。示范前 3 条：');
    let n = 0;
    for (const im of images) {
      for (const o of im.orders ?? []) {
        if (o?.title && n < 3) { console.log(`  ${o.orderNo} → ${String(o.title).slice(0, 50)}`); n++; }
      }
    }
    return;
  }

  // 原子写：先写同目录临时文件，再 rename（避免写一半崩掉留下坏账本）
  const tmp = INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(idx, null, 2));
  fs.renameSync(tmp, INDEX);
  console.log(`\n已写回 ${INDEX}`);
}

main().catch((e) => {
  console.error('回填失败：', e?.message ?? e);
  process.exitCode = 1;
});
