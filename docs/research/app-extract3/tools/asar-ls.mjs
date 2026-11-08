import { openAsar } from './asar-read.mjs';
const a = openAsar(process.argv[2]);
const prefix = process.argv[3] ?? '';
const rows = a.list().filter((f) => f.path.startsWith(prefix));
console.log(prefix + ' 下 ' + rows.length + ' 个文件：');
for (const f of rows.sort((x, y) => x.path.localeCompare(y.path))) {
  console.log('  ' + String(f.size).padStart(8) + '  ' + f.path.replace(prefix, ''));
}
a.close();
