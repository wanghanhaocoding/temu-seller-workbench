import fs from 'node:fs';
import path from 'node:path';
import { upsertGoods, stats } from './server/db.mjs';

const dir = 'data';
const files = fs.readdirSync(dir).filter(f => f.startsWith('collected-') && f.endsWith('.json'));
if (!files.length) { console.log('没有采集文件'); process.exit(0); }

let totalInserted = 0, totalUpdated = 0;
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const r = upsertGoods(d.items ?? []);
  totalInserted += r.inserted;
  totalUpdated += r.updated;
  console.log(`${f}: 新增 ${r.inserted}, 更新 ${r.updated}`);
}

console.log(`\n合计: 新增 ${totalInserted}, 更新 ${totalUpdated}`);
console.log('库内统计:', JSON.stringify(stats()));
