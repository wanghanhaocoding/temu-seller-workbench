import fs from 'node:fs';
const M = JSON.parse(fs.readFileSync('docs/audit/out/endpoint-matrix.json', 'utf8'));
const miss = M.rows.filter((r) => !r.ours.length);

const BUCKET = (r) => {
  const mod = r.module ?? '';
  const file = r.file ?? '';
  const p = String(r.path ?? '');
  if (!p.startsWith('/')) return 'D 非端点（基础 URL / 外链 / 配置）';
  if (/^api__server__/.test(mod) || /^service__task|^service__taskStatus/.test(mod)) return 'A L2 服务端下发/回传（不复刻）';
  if (/^config__|^controller__|^preload__|^addon__|^exception__/.test(mod)) return 'D 非端点（基础 URL / 外链 / 配置）';
  if (/ads|Ads/.test(mod) || /adsCreate|adsUpdate|adsFastStart/.test(file)) return 'B 广告推广（S-1 卡死，不做）';
  if (/aiDraw|taotu|orderCutout|collectProductPublish|aiGenerateTaotuTitle/.test(file)) return 'B 套图/采集发布（S-3/S-2 卡死或只到草稿，不做）';
  if (/puppeteer-bite/.test(mod) || /browser\//.test(p)) return 'B 比特浏览器集成（不做）';
  return 'C 需逐条核对（可能是真缺口）';
};

const groups = new Map();
for (const r of miss) {
  const b = BUCKET(r);
  if (!groups.has(b)) groups.set(b, []);
  groups.get(b).push(r);
}
for (const [b, list] of [...groups].sort()) {
  console.log(`\n=== ${b} —— ${list.length} 条 ===`);
  if (b.startsWith('C')) {
    const byMod = new Map();
    for (const r of list) { if (!byMod.has(r.module)) byMod.set(r.module, []); byMod.get(r.module).push(r); }
    for (const [mod, l] of [...byMod].sort((a, b2) => b2[1].length - a[1].length)) {
      console.log(`  ${mod}  (${l.length})`);
      for (const r of l) console.log(`      ${r.verb} ${r.path}   [${r.file}#L${r.evidenceLine}]`);
    }
  } else {
    const byMod = new Map();
    for (const r of list) { if (!byMod.has(r.module)) byMod.set(r.module, []); byMod.get(r.module).push(r); }
    for (const [mod, l] of [...byMod].sort((a, b2) => b2[1].length - a[1].length).slice(0, 12)) {
      console.log(`  ${mod.padEnd(44)} ${l.length} 条`);
    }
  }
}
fs.writeFileSync('docs/audit/out/miss-buckets.json', JSON.stringify(
  [...groups].map(([b, list]) => ({ bucket: b, count: list.length, rows: list })), null, 2) + '\n');
