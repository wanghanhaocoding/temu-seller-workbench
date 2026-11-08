import { openAsar } from './asar-read.mjs';
const a = openAsar(process.argv[2]);
const files = a.list();
const byDir = new Map();
for (const f of files) {
  const parts = f.path.split('/');
  const dir = parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
  if (!byDir.has(dir)) byDir.set(dir, { n: 0, bytes: 0, exts: new Map() });
  const e = byDir.get(dir);
  e.n++; e.bytes += f.size;
  const ext = (f.path.match(/\.[a-z0-9]+$/i) ?? ['(无)'])[0];
  e.exts.set(ext, (e.exts.get(ext) ?? 0) + 1);
}
console.log('总文件数 ' + files.length + '，共 ' + (files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(1) + ' MB\n');
for (const [dir, e] of [...byDir].sort((x, y) => y[1].bytes - x[1].bytes).slice(0, 20)) {
  const exts = [...e.exts].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([k, v]) => k + ':' + v).join(' ');
  console.log('  ' + dir.padEnd(28) + String(e.n).padStart(5) + ' 个  ' + (e.bytes / 1048576).toFixed(1).padStart(7) + ' MB   ' + exts);
}
a.close();
