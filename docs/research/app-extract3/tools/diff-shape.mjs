import fs from 'node:fs';
import path from 'node:path';
const OLD = 'docs/research/app-extract2', NEW = 'docs/research/app-extract3/clean';
const MAP = [
  ['tools/out/api_server_file.js.clean.js', 'api/server/file.clean.js'],
  ['tools/out/api_server_request.js.clean.js', 'api/server/request.clean.js'],
  ['tools/out/api_server_task.js.clean.js', 'api/server/task.clean.js'],
  ['tools/out/taskAi.clean.js', 'api/server/taskAi.clean.js'],
  ['tools/out/utils_taskAi.js.clean.js', 'utils/taskAi.clean.js'],
  ['tools/out/service_taotu.js.clean.js', 'service/taotu.clean.js'],
  ['tools/out/service_temu_task_adsFastStart.js.clean.js', 'service/temu/task/adsFastStart.clean.js'],
  ['tools/out/service_temu_task_aiGenerateTaotuTitle.js.clean.js', 'service/temu/task/aiGenerateTaotuTitle.clean.js'],
  ['tools/out/aiDraw.clean.js', 'service/temu/task/aiDraw.clean.js'],
  ['tools/out/aiDrawText.clean.js', 'service/temu/task/aiDrawText.clean.js'],
  ['deob/orderCutout.pretty.js', 'service/temu/task/orderCutout.clean.js'],
  ['deob/photoshop.pretty.js', 'service/lib/photoshop.clean.js'],
  ['deob/puppeteer_taojin.pretty.js', 'service/lib/puppeteer-taojin.clean.js'],
];
function stripPrelude(src) {
  const re = /\}\(_0x[0-9a-f]+,\s*0x[0-9a-f]+\s*\)\);/gi;
  let last = -1, m; while ((m = re.exec(src))) last = m.index + m[0].length;
  return (last > 0 && last < src.length * 0.5) ? src.slice(last) : src;
}
// 结构指纹：统计各类语法构件数量（与标识符命名无关）
function shape(src) {
  const c = (re) => (src.match(re) ?? []).length;
  return {
    func: c(/\bfunction\b/g), arrow: c(/=>/g), if: c(/\bif\s*\(/g), for: c(/\bfor\s*\(/g),
    await: c(/\bawait\b/g), tryC: c(/\btry\b/g), num: c(/(?<![\w.])\d{1,6}(?![\w.])/g),
    member: c(/\)\s*\.\s*[A-Za-z_$]/g), len: src.length,
  };
}
console.log('文件'.padEnd(46) + '剥离后长度(旧/新)'.padEnd(22) + '结构差异');
console.log('-'.repeat(104));
for (const [o, n] of MAP) {
  const op = path.join(OLD, o), np = path.join(NEW, n);
  if (!fs.existsSync(op) || !fs.existsSync(np)) { console.log('⚠ 缺 ' + o); continue; }
  const so = stripPrelude(fs.readFileSync(op, 'utf8')), sn = stripPrelude(fs.readFileSync(np, 'utf8'));
  const a = shape(so), b = shape(sn);
  const diffs = Object.keys(a).filter((k) => k !== 'len' && a[k] !== b[k]).map((k) => k + ' ' + a[k] + '→' + b[k]);
  console.log(o.split('/').pop().padEnd(46) + (a.len + '/' + b.len).padEnd(22) + (diffs.length ? diffs.join('  ') : '—'));
}
