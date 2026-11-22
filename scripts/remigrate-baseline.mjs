#!/usr/bin/env node
/**
 * 重迁移基线快照 —— docs/COLLECT-REMIGRATE-RUNBOOK.md §1.2 / §4 的取数入口
 *
 * 为什么单独一个脚本：runbook 里的验收口径要能**一键复算**。把取数写成内联 node -e
 * 会让引号嵌套变成运维时的坑（尤其是 Windows/Git Bash），故扶正为脚本。
 *
 * 只读：以 readonly 打开 data/temu.db，绝不写库、绝不 checkpoint。
 *
 * 用法：
 *   node scripts/remigrate-baseline.mjs                  # 打印到 stdout
 *   node scripts/remigrate-baseline.mjs --out=<path>      # 同时落盘 JSON（默认 .pi-tmp/remigrate/baseline.json）
 *   node scripts/remigrate-baseline.mjs --expect=<路径>   # 与既有基线逐键对比，退出码 0=一致
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const Database = require('better-sqlite3');

const argv = process.argv.slice(2);
const outArg = argv.find((a) => a.startsWith('--out='));
const expectArg = argv.find((a) => a.startsWith('--expect='));
const DEFAULT_OUT = path.join(ROOT, '.pi-tmp', 'remigrate', 'baseline.json');
const OUT = outArg ? path.resolve(ROOT, outArg.slice('--out='.length)) : DEFAULT_OUT;

const BARE = 'https://www.temu.com/goods.html';

function snapshot(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const q = (s) => db.prepare(s).all();
    const n = (s) => db.prepare(s).get().n;
    return {
      collected_goods: n('SELECT COUNT(*) n FROM collected_goods'),
      collect_publish_state: n('SELECT COUNT(*) n FROM collect_publish_state'),
      collect_templates: n('SELECT COUNT(*) n FROM collect_templates'),
      collect_log: n('SELECT COUNT(*) n FROM collect_log'),
      collect_groups: n('SELECT COUNT(*) n FROM collect_groups'),
      publish_state_by_source: q('SELECT source, state, COUNT(*) n FROM collect_publish_state GROUP BY source, state ORDER BY source, state'),
      url_shapes: {
        bare_goods_html: n(`SELECT COUNT(*) n FROM collected_goods WHERE url = '${BARE}'`),
        goods_html_with_id: n(`SELECT COUNT(*) n FROM collected_goods WHERE url LIKE '${BARE}?goods_id=%'`),
        seo_g: n("SELECT COUNT(*) n FROM collected_goods WHERE url LIKE '%-g-%.html'"),
        other_or_empty: n("SELECT COUNT(*) n FROM collected_goods WHERE url IS NULL OR url = '' OR (url NOT LIKE '%-g-%.html' AND url NOT LIKE '" + BARE + "%')"),
      },
      fetch_status: q("SELECT COALESCE(json_extract(detail_json,'$.fetchStatus'),'(null)') fs, COUNT(*) n FROM collected_goods WHERE detail_json IS NOT NULL GROUP BY fs ORDER BY fs"),
      detail_origin_bare: n(`SELECT COUNT(*) n FROM collected_goods WHERE json_extract(detail_json,'$.originProductUrl') = '${BARE}'`),
      ref_template_bound: n('SELECT COUNT(*) n FROM collected_goods WHERE ref_template_id IS NOT NULL AND ref_template_id > 0'),
      // 非采集表：重迁移不该碰它们，纳入基线才能举证
      non_collect_tables: {
        accounts: n('SELECT COUNT(*) n FROM accounts'),
        account_mall: n('SELECT COUNT(*) n FROM account_mall'),
        proxy: n('SELECT COUNT(*) n FROM proxy'),
        wallet: n('SELECT COUNT(*) n FROM wallet'),
      },
    };
  } finally {
    db.close();
  }
}

const DB_PATH = process.env.TEMU_DB_PATH ?? path.join(ROOT, 'data', 'temu.db');
const cur = snapshot(DB_PATH);

if (expectArg) {
  const want = JSON.parse(fs.readFileSync(path.resolve(ROOT, expectArg.slice('--expect='.length)), 'utf8'));
  const diffs = [];
  const walk = (a, b, prefix) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], prefix ? prefix + '.' + k : k);
      return;
    }
    diffs.push(`${prefix || '(root)'}: 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`);
  };
  walk(cur, want, '');
  console.log(JSON.stringify(cur, null, 2));
  if (diffs.length) {
    console.error('\nFAIL remigrate-baseline：' + diffs.length + ' 项与基线不一致');
    for (const d of diffs) console.error('  ✗ ' + d);
    process.exit(1);
  }
  console.log('\nOK remigrate-baseline：与基线完全一致（' + Object.keys(want).length + ' 个顶层键）');
  process.exit(0);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(cur, null, 2) + '\n');
console.log(JSON.stringify(cur, null, 2));
console.log('\n[baseline] 已写入 ' + path.relative(ROOT, OUT));
