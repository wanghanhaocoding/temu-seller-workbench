/**
 * SKC 登记表 —— 一个 SKC 一张图，全程只抠一次
 *
 * 为什么需要：拉取侧原本只做「单次拉取内」的 SKC 去重（groupSourcesBySkc），
 * **跨次不去重** —— 同一个 SKC 每轮拉取都会被重新下一遍，而它的产物早在盘上。
 * 印刷生产图按 SKC 一商品一值（同 SKC 重复上传的不同 objectKey 字节完全相同），
 * 所以第二次下载纯属浪费：白下一遍图，还可能把已抠好的产物覆盖掉输入、让人重抠。
 *
 * 本模块记「这个 SKC 见过、输入叫啥、关联哪些订单」。产物在不在**不存**，
 * 每次现查磁盘（`out/SKC<id>.png`）—— 存了就会和「用户手动删了产物」打架，
 * 出现「表里说抠过了但其实没有」的假绿。
 *
 * 落盘 data/cutout/skc.json（与 pull/auto/preset/categories 同一套 JSON 配置套路）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { isOutputName, outputNameIn } from './cutout-output.mjs';

/** 登记表文件。CUTOUT_SKC_REGISTRY 可覆盖路径（验证脚本隔离用，同 CUTOUT_PULL_CONFIG 的理由） */
export const SKC_REGISTRY_FILE = process.env.CUTOUT_SKC_REGISTRY
  ? path.resolve(process.env.CUTOUT_SKC_REGISTRY)
  : path.join(process.cwd(), 'data', 'cutout', 'skc.json');

function registryPath() { return SKC_REGISTRY_FILE; }

/** 读登记表。文件缺失/损坏一律回空表（登记表是缓存性质的，不该让拉取链路崩） */
export function loadSkcRegistry() {
  try {
    const j = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    const skcs = j?.skcs && typeof j.skcs === 'object' ? j.skcs : {};
    return { version: 1, updatedAt: j?.updatedAt ?? null, skcs };
  } catch {
    return { version: 1, updatedAt: null, skcs: {} };
  }
}

function persist(reg) {
  const p = registryPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  reg.updatedAt = new Date().toISOString();
  fs.writeFileSync(p, `${JSON.stringify(reg, null, 2)}\n`);
}

/**
 * 登记一批拉到的 SKC（已存在则刷新 lastSeenAt / 订单数，不动 firstSeenAt）。
 * @param {Array<{skcId:string|number, sourceFile:string, orderNos?:(string|number)[]}>} items
 * @returns {{recorded:number, total:number}}
 */
export function recordSkcPulled(items = []) {
  const reg = loadSkcRegistry();
  let recorded = 0;
  for (const it of items) {
    const id = String(it?.skcId ?? '').trim();
    if (!id) continue;
    const prev = reg.skcs[id];
    const orderNos = [...new Set((it?.orderNos ?? []).map((o) => String(o)).filter(Boolean))];
    reg.skcs[id] = {
      skcId: id,
      sourceFile: it?.sourceFile ?? prev?.sourceFile ?? null,
      firstSeenAt: prev?.firstSeenAt ?? new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      orderCount: (prev?.orderCount ?? 0) + orderNos.length,
      orderNos: [...new Set([...(prev?.orderNos ?? []), ...orderNos])].slice(-200),
    };
    recorded += 1;
  }
  if (recorded) persist(reg);
  return { recorded, total: Object.keys(reg.skcs).length };
}

/**
 * 登记表摘要 + 产物就位情况（**现查磁盘**，不信任表里存的状态）。
 * @param {string} outDir 产物目录（抠图 out/）
 * @returns {{total:number, cut:number, pending:number, updatedAt:string|null}}
 */
export function skcRegistrySummary(outDir) {
  const reg = loadSkcRegistry();
  const abs = path.resolve(outDir);
  let readdir = [];
  try { readdir = fs.existsSync(abs) ? fs.readdirSync(abs) : []; } catch { /* 目录不在就当空 */ }
  const products = new Set(readdir.filter(isOutputName));
  let cut = 0;
  for (const rec of Object.values(reg.skcs)) {
    if (outputNameIn(products, rec.sourceFile ? path.basename(rec.sourceFile, path.extname(rec.sourceFile)) : `SKC${rec.skcId}`)) cut += 1;
  }
  return {
    total: Object.keys(reg.skcs).length,
    cut,
    pending: Object.keys(reg.skcs).length - cut,
    updatedAt: reg.updatedAt,
  };
}
