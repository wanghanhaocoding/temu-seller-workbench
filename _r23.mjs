/**
 * 一次性实验：同一段提示词，只改末尾比例 → 2:3，看豆包实际出什么尺寸。
 * 只为确认「末尾比例」这条链路现在还有没有效，产物丢 data/tmp。
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
const { generateOne, withRatioTail } = await import('./server/doubao-web.mjs');
const stem = '562128570235';
const src = path.resolve(`data/cutout/in/${stem}.jpg`);
const prompt = fs.readFileSync(`data/cutout/prompts/${stem}.prompt.txt`, 'utf8').trim();
console.log('提示词结尾:', JSON.stringify(prompt.slice(-40)));
console.log('拼 2:3 之后结尾:', JSON.stringify(withRatioTail(prompt, '2:3').slice(-40)));
const r = await generateOne({
  imagePath: src, imagePaths: [src], prompt, outDir: path.resolve('data/tmp'), basename: 'ratio23',
  ratio: '2:3', account: 'acc1', onStep: (s) => console.log('  ·', s),
});
const m = await sharp(r.file).metadata();
console.log(`\n结果：${m.width}x${m.height}  ${(m.width / m.height).toFixed(3)}`);
console.log(`期望 2:3 = 0.667 → ${Math.abs(m.width / m.height - 2 / 3) < 0.02 ? '✅ 对上了' : '❌ 又出成 ' + (m.width / m.height).toFixed(2)}`);
