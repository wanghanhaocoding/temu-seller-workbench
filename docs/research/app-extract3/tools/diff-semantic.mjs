import fs from 'node:fs';
import path from 'node:path';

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

/** 砍掉混淆前导码：字符串数组 + 解码器 + 那个旋转数组的 IIFE。 */
function stripPrelude(src) {
  // 找最后出现的 `}(<标识符>,\d+));` —— 那就是前导码 IIFE 的结尾
  const re = /\}\(_0x[0-9a-f]+,\s*0x[0-9a-f]+\s*\)\);/gi;
  let last = -1, m;
  while ((m = re.exec(src))) last = m.index + m[0].length;
  if (last > 0 && last < src.length * 0.5) return src.slice(last);
  // 退路：找第一个 `function _0x…(` 之后的大段数组块结束位置
  return src;
}

/** 只保留「语义字符串」：接口路径 / 导入路径 / URL / 中文文案 / 全小写标识符 */
const isSemantic = (s) => {
  if (s.length < 4 || s.length > 160) return false;
  if (/[\u4e00-\u9fa5]/.test(s)) return true;                       // 中文文案
  if (/^\.\.?\//.test(s)) return true;                              // 相对导入
  if (/^https?:\/\//.test(s)) return true;                          // URL
  if (/^\/[a-z0-9][a-z0-9_\-/.]*$/.test(s)) return true;            // 全小写接口路径
  if (/^\/[A-Za-z][A-Za-z0-9]*\//.test(s)) return true;             // 首段驼峰路径 /apiXxx/...
  return false;
};

function semantic(src) {
  const out = new Set();
  for (const m of src.matchAll(/["'`]([^"'`\\n]{4,160})["'`]/g)) if (isSemantic(m[1])) out.add(m[1]);
  return out;
}

const OLD = 'docs/research/app-extract2', NEW = 'docs/research/app-extract3/clean';
let changed = 0;

for (const [o, n] of MAP) {
  const op = path.join(OLD, o), np = path.join(NEW, n);
  if (!fs.existsSync(op) || !fs.existsSync(np)) { console.log('⚠ 缺文件: ' + o + ' → ' + n); continue; }
  const rawOld = fs.readFileSync(op, 'utf8'), rawNew = fs.readFileSync(np, 'utf8');
  const a = semantic(stripPrelude(rawOld)), b = semantic(stripPrelude(rawNew));
  const added = [...b].filter((x) => !a.has(x)).sort();
  const removed = [...a].filter((x) => !b.has(x)).sort();
  const name = o.split('/').pop();
  if (!added.length && !removed.length) {
    console.log('  ' + name.padEnd(46) + ' 语义字符串 ' + String(a.size).padStart(3) + ' 条，未见变化');
    continue;
  }
  changed++;
  console.log('● ' + name + '   （语义字符串 ' + a.size + ' → ' + b.size + '）');
  if (added.length) console.log('    新增 ' + added.length + ':\n' + added.slice(0, 14).map((s) => '      + ' + JSON.stringify(s)).join('\n'));
  if (removed.length) console.log('    移除 ' + removed.length + ':\n' + removed.slice(0, 14).map((s) => '      - ' + JSON.stringify(s)).join('\n'));
  console.log('');
}
console.log('有语义变化的文件：' + changed + '/' + MAP.length);
