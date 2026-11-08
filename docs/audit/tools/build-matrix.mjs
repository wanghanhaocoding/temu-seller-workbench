// 建「竞品端点 ↔ 我方实现」对照矩阵
// 输入：契约的 _endpoints.json（129 条）+ 我方 server/*.mjs 与 auto-login.mjs 的路径字面量
// 输出：机器可读的对照结果，供审计文档引用
import fs from 'node:fs';
import path from 'node:path';

const W = '.workflow/sessions/20261029-ralph-temu-client-clone/runs/run-8b8e1179cd70/work/clean';
const comp = JSON.parse(fs.readFileSync(`${W}/_endpoints.json`, 'utf8'));

// ── 我方路径抽提：带 file:line ────────────────────────────────
const files = [
  ...fs.readdirSync('server').filter((f) => f.endsWith('.mjs')).map((f) => `server/${f}`),
  'auto-login.mjs',
];
const ours = [];
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((ln, i) => {
    // 先取出行内所有字符串/模板字面量，再从里面抽路径 ——
    // 这样 `${CN}/bg/quiet/...` 这类「变量前缀」的路径也能抓到（漏了会造成假阴性）
    for (const s of ln.matchAll(/(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) {
      for (const p of s[2].matchAll(/(?:^|[^A-Za-z0-9_])(\/(?:api|visage|bg|mms|themis|kiana|flash|darwin|anniston|phoenix|ms|main|temu)[A-Za-z0-9_/.\-${}]*)/g)) {
        ours.push({ path: p[1], file: f, line: i + 1 });
      }
    }
  });
}

/** 归一化：去掉 ${...} 动态段 → *，去尾斜杠 */
const norm = (p) => String(p).replace(/\$\{[^}]*\}/g, '*').replace(/\/+$/, '');
const oursByPath = new Map();
for (const o of ours) {
  const k = norm(o.path);
  if (!oursByPath.has(k)) oursByPath.set(k, []);
  oursByPath.get(k).push(o);
}

// ── 匹配 ────────────────────────────────────────────────
const rows = comp.map((e) => {
  const target = norm(e.path);
  const exact = oursByPath.get(target) ?? [];
  return { ...e, ours: exact };
});

const hit = rows.filter((r) => r.ours.length);
const miss = rows.filter((r) => !r.ours.length);

// ── 按竞品模块聚合 ──────────────────────────────────────
const byModule = new Map();
for (const r of rows) {
  if (!byModule.has(r.module)) byModule.set(r.module, { total: 0, hit: 0, rows: [] });
  const m = byModule.get(r.module);
  m.total++;
  if (r.ours.length) m.hit++;
  m.rows.push(r);
}

console.log('=== 总览 ===');
console.log(`  契约静态端点 ${comp.length} 条 / 我方代码路径字面量 ${ours.length} 条（去重 ${oursByPath.size} 条）`);
console.log(`  精确命中 ${hit.length} 条（${(hit.length / comp.length * 100).toFixed(1)}%），未命中 ${miss.length} 条`);
console.log('');
console.log('=== 按竞品模块（只列有命中的）===');
for (const [mod, m] of [...byModule].filter(([, m]) => m.hit > 0).sort((a, b) => b[1].hit - a[1].hit)) {
  console.log(`  ${mod.padEnd(42)} ${String(m.hit).padStart(3)}/${String(m.total).padStart(3)}`);
}
console.log('');
console.log('=== 未命中的端点（按模块分组，前 40 条）===');
const missByModule = new Map();
for (const r of miss) {
  if (!missByModule.has(r.module)) missByModule.set(r.module, []);
  missByModule.get(r.module).push(r);
}
for (const [mod, list] of [...missByModule].sort((a, b) => b[1].length - a[1].length).slice(0, 14)) {
  console.log(`  ${mod}  (${list.length})`);
  for (const r of list.slice(0, 3)) console.log(`      ${r.verb} ${r.path}`);
}

fs.mkdirSync('docs/audit/out', { recursive: true });
fs.writeFileSync('docs/audit/out/endpoint-matrix.json', JSON.stringify({
  summary: { competitor: comp.length, oursLiterals: ours.length, oursUnique: oursByPath.size, hit: hit.length, miss: miss.length },
  byModule: [...byModule].map(([mod, m]) => ({ module: mod, total: m.total, hit: m.hit })),
  rows,
}, null, 2) + '\n');
console.log('\n矩阵已写 docs/audit/out/endpoint-matrix.json');
