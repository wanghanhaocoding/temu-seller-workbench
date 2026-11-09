/**
 * Temu 卖家后台命令行工具
 *
 * 用法：
 *   node server/cli.mjs login                      登录并显示店铺信息
 *   node server/cli.mjs list [页数]                列出商品
 *   node server/cli.mjs detail <productId>         商品详情
 *   node server/cli.mjs template <catId>           类目模板
 *   node server/cli.mjs draft <catId>              创建草稿
 *   node server/cli.mjs cert                       资质列表
 *   node server/cli.mjs export [页数]              导出商品到 JSON
 */

import fs from 'node:fs';
import path from 'node:path';
import { readProfileCookies, cookiesForHost } from './cookie-reader.mjs';
import { TemuClient } from './temu-client.mjs';
import { COOKIE_HOSTS } from './temu-base-url.mjs';
import { profileDirFor } from './temu-browser.mjs';

const MALL_ID = process.env.TEMU_MALL_ID ?? '634418231468795';
// 与浏览器层同一真相源（此前硬编码 userData/7009，那个目录早已被 profileDirFor 迁走 → 裸 ENOENT）
const PROFILE = profileDirFor(MALL_ID);
const DATA_DIR = path.resolve('data');

async function makeClient() {
  const all = readProfileCookies(PROFILE);
  const client = new TemuClient({
    chinaCookies: cookiesForHost(all, COOKIE_HOSTS.china),
    mallId: MALL_ID,
  });
  await client.login();
  return client;
}

const [cmd, ...args] = process.argv.slice(2);

const commands = {
  async login() {
    const client = await makeClient();
    const info = await client.userInfo();
    console.log('账号:', info.accountId);
    for (const m of info.mallList ?? []) {
      console.log(`店铺: ${m.mallName} (mallId=${m.mallId}) 状态=${m.mallStatus}`);
    }
  },

  async list(pages = '1') {
    const client = await makeClient();
    const n = Math.max(1, parseInt(pages, 10) || 1);
    let total = null;
    for (let p = 1; p <= n; p++) {
      const r = await client.skcPage({ page: p, size: 50 });
      total = r.total;
      for (const it of r.pageItems ?? []) {
        console.log(`${it.productId}\t${it.goodsId}\t${it.productName.slice(0, 40)}\t${it.leafCat?.catName ?? ''}`);
      }
    }
    console.log(`\n共 ${total} 个商品`);
  },

  async detail(productId) {
    if (!productId) throw new Error('用法: detail <productId>');
    const client = await makeClient();
    const d = await client.globalReq('/visage-agent-seller/product/query', { productId: Number(productId) });
    console.log(JSON.stringify(d, null, 2));
  },

  async template(catId) {
    if (!catId) throw new Error('用法: template <catId>');
    const client = await makeClient();
    const t = await client.globalReq('/anniston-agent-seller/category/template/query', { catId: Number(catId) });
    console.log('templateId:', t.templateId);
    console.log('属性:');
    for (const p of t.properties ?? []) {
      console.log(`  pid=${p.pid} ${p.name} (${p.values?.length ?? 0} 个可选值)`);
    }
  },

  async draft(catId) {
    if (!catId) throw new Error('用法: draft <catId>');
    const client = await makeClient();
    const r = await client.draftAdd(Number(catId));
    console.log('草稿 ID:', r);
  },

  async cert() {
    const client = await makeClient();
    const r = await client.globalReq('/mms/arbok/product_cert/query/list', {});
    console.log(JSON.stringify(r, null, 2).slice(0, 2000));
  },

  async export(pages = '999') {
    const client = await makeClient();
    const n = Math.max(1, parseInt(pages, 10) || 999);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const all = [];
    let total = null;
    for (let p = 1; p <= n; p++) {
      const r = await client.skcPage({ page: p, size: 50 });
      total = r.total;
      const items = r.pageItems ?? [];
      if (!items.length) break;
      all.push(...items);
      process.stdout.write(`\r拉取 ${all.length}/${total}`);
      if (all.length >= total) break;
    }
    console.log();
    const file = path.join(DATA_DIR, `products-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(all, null, 2));
    console.log(`已导出 ${all.length} 个商品到 ${file}`);
  },
};

if (!cmd || !commands[cmd]) {
  console.log('用法:');
  console.log('  node server/cli.mjs login');
  console.log('  node server/cli.mjs list [页数]');
  console.log('  node server/cli.mjs detail <productId>');
  console.log('  node server/cli.mjs template <catId>');
  console.log('  node server/cli.mjs draft <catId>');
  console.log('  node server/cli.mjs cert');
  console.log('  node server/cli.mjs export [页数]');
  process.exit(1);
}

try {
  await commands[cmd](...args);
} catch (e) {
  console.error('❌', e.message);
  process.exit(1);
}
