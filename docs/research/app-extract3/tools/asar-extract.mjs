import { openAsar } from './asar-read.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [ASAR, OUT, PREFIX = '', ...EXCL] = process.argv.slice(2);
const a = openAsar(ASAR);
const all = a.list().filter((f) => f.path.startsWith(PREFIX));
const skip = all.filter((f) => EXCL.some((e) => f.path.endsWith(e)));
const files = all.filter((f) => !skip.some((s) => s.path === f.path));

let bytes = 0;
const manifest = [];
for (const f of files) {
  const buf = a.read(f.path);
  const rel = f.path.slice(PREFIX.length);
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  bytes += buf.length;
  manifest.push({ path: rel, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) });
}
fs.writeFileSync(path.join(OUT, '_manifest.json'), JSON.stringify({ prefix: PREFIX, count: files.length, bytes, skipped: skip.map((s) => s.path), files: manifest }, null, 2) + '\n');
console.log('清单 ' + all.length + ' 个 → 提取 ' + files.length + ' 个，' + (bytes / 1048576).toFixed(2) + ' MB');
for (const s of skip) console.log('  排除: ' + s.path + ' (' + (s.size / 1048576).toFixed(1) + ' MB)');
a.close();
