import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RAW = 'docs/research/app-extract3/raw';
const CLEAN = 'docs/research/app-extract3/clean';
const TOOLS = 'docs/research/app-extract2/tools';

const walk = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
};

const files = walk(RAW);
const report = [];
let ok = 0;

for (const f of files) {
  const rel = path.relative(RAW, f);
  const deob = path.join(CLEAN, rel.replace(/\.js$/, '.deob.js'));
  const clean = path.join(CLEAN, rel.replace(/\.js$/, '.clean.js'));
  fs.mkdirSync(path.dirname(deob), { recursive: true });
  let stage = 'deob2';
  try {
    execFileSync(process.execPath, [path.join(TOOLS, 'deob2.mjs'), f, deob], { stdio: 'pipe' });
    stage = 'fold';
    execFileSync(process.execPath, [path.join(TOOLS, 'fold.mjs'), deob, clean], { stdio: 'pipe' });
    const before = fs.statSync(f).size, after = fs.statSync(clean).size;
    report.push({ rel, status: 'ok', before, after });
    ok++;
  } catch (e) {
    const msg = String(e.stderr ?? e.message).split('\n').filter(Boolean).pop() ?? 'unknown';
    report.push({ rel, status: 'fail', stage, error: msg.slice(0, 120) });
  }
}

fs.writeFileSync(path.join(CLEAN, '_deob-report.json'), JSON.stringify(report, null, 2) + '\n');
const failed = report.filter((r) => r.status !== 'ok');
console.log('反混淆：' + ok + '/' + report.length + ' 成功');
if (failed.length) {
  console.log('\n失败的 ' + failed.length + ' 个：');
  for (const f of failed) console.log('  ' + f.rel.padEnd(52) + ' [' + f.stage + '] ' + f.error);
}
