/**
 * POD 出图工作台 · 专项验证
 *
 * 只测工作台（手工出图这条主线）。要点：
 *   · **不调 Codex** —— 一次 60s，验证脚本不能这么慢。提示词缓存/换比例都靠预置缓存文件测。
 *   · 全部在 data/pod/_verify_ 下的临时目录里跑，末尾清干净。
 *   · 路径穿越必须测：收件箱里的文件名来自浏览器下载，是不可信输入。
 */

import fs from 'node:fs';
import path from 'node:path';

const TMP = path.resolve('data/pod/_verify_');
const DIRS = {
  inputDir: path.join(TMP, 'in'),
  outDir: path.join(TMP, 'out'),
  receivedDir: path.join(TMP, 'received'),
  promptDir: path.join(TMP, 'prompts'),
};

const wb = await import('../server/pod-workbench.mjs');
const { parseImageInfo, ratioOf, readImageInfo } = await import('../server/pod-image/imageinfo.mjs');
const { buildPrompt, replaceRatio, DEFAULT_PROMPT_TEMPLATE } = await import('../server/pod-image/prompt.mjs');

let total = 0;
let bad = 0;
function assertOk(name, cond, extra = '') {
  total += 1;
  if (cond) {
    console.log(`  ✅ ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    bad += 1;
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

/** 造一个最小但结构正确的 JPEG 头（SOI + APP0 + SOF0），用来验解析器不需要真图 */
function fakeJpeg(w, h) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'),
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 0x03, 0, 0, 0, 0]),
    Buffer.from([0xff, 0xd9]),
  ]);
}
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
function fakeGif(w, h) {
  const b = Buffer.alloc(14);
  b.write('GIF89a', 0, 'latin1');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
}

// ── 准备临时目录 ──────────────────────────────────
fs.rmSync(TMP, { recursive: true, force: true });
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

try {
  // ── T1 图片头解析 ────────────────────────────
  console.log('\n=== T1 图片头解析（不装依赖，直读文件头）===');
  assertOk('PNG 1×1', (() => { const r = parseImageInfo(PNG_1X1); return r?.width === 1 && r?.height === 1 && r.format === 'png'; })());
  assertOk('JPEG 1920×1280（按长度跳段找到 SOF0）', (() => { const r = parseImageInfo(fakeJpeg(1920, 1280)); return r?.width === 1920 && r?.height === 1280 && r.format === 'jpeg'; })());
  assertOk('GIF 320×240', (() => { const r = parseImageInfo(fakeGif(320, 240)); return r?.width === 320 && r?.height === 240 && r.format === 'gif'; })());
  assertOk('垃圾输入 → null（不猜）', parseImageInfo(Buffer.from('这不是图片，只是一段文字')) === null);
  assertOk('空 Buffer → null', parseImageInfo(Buffer.alloc(0)) === null);

  // ── T2 宽高比 ────────────────────────────────
  console.log('\n=== T2 宽高比 ===');
  assertOk('1920×1280 → 3:2', ratioOf(1920, 1280) === '3:2', ratioOf(1920, 1280));
  assertOk('1340×1785 → 3:4', ratioOf(1340, 1785) === '3:4', ratioOf(1340, 1785));
  assertOk('4032×3024 → 4:3（手机实拍常见）', ratioOf(4032, 3024) === '4:3', ratioOf(4032, 3024));
  assertOk('1080×1439 → 3:4（GCD 化不开时回退常见比例，而不是回 1080:1439）', ratioOf(1080, 1439) === '3:4', ratioOf(1080, 1439));
  assertOk('非法尺寸 → null', ratioOf(0, 5) === null && ratioOf(NaN, 5) === null);

  // ── T3 提示词拼接 ────────────────────────────
  console.log('\n=== T3 提示词拼接与换比例 ===');
  const built = buildPrompt({ subject: '沙滩巾', ratio: '3:4', detail: '水彩玫瑰满版图案。' });
  assertOk('以比例结尾', /，3:4$/.test(built));
  // 骨架结尾是「…高分辨率成品。」，直接接比例会拼出「成品。，3:4」这种明显的痕迹
  assertOk('没有「。，」拼接痕迹', !/[。．.，,；;、：:]，/.test(built), built.slice(-18));
  // 设计的核心不变量：骨架措辞必须逐字不变，只替换两个占位符、句尾接比例。
  // （措辞一漂，出图结果就跟着漂 —— 所以这条要按「全等」来守，不是「包含」）
  const expectedBody = DEFAULT_PROMPT_TEMPLATE
    .replaceAll('{{SUBJECT}}', '沙滩巾')
    .replaceAll('{{DETAIL}}', '水彩玫瑰满版图案。')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。．.，,；;、：:]+$/, '');
  assertOk('骨架逐字不变（只换两个占位符 + 句尾接比例）', built === `${expectedBody}，3:4`);
  const swapped = replaceRatio(built, '1:1');
  assertOk('换比例只改结尾，正文逐字不动', swapped.endsWith('，1:1') && swapped.slice(0, swapped.lastIndexOf('，')) === built.slice(0, built.lastIndexOf('，')));
  assertOk('结尾不是比例时原样返回（不硬改）', replaceRatio(built.replace(/，3:4$/, '，谢谢'), '1:1').endsWith('，谢谢'));
  assertOk('空比例不动', replaceRatio(built, '') === built);

  // ── T4 项推导 ────────────────────────────────
  console.log('\n=== T4 项推导（文件系统即状态）===');
  fs.writeFileSync(path.join(DIRS.inputDir, '门垫.jpg'), fakeJpeg(1920, 1280));
  fs.writeFileSync(path.join(DIRS.inputDir, '沙滩巾.png'), PNG_1X1);
  fs.writeFileSync(path.join(DIRS.inputDir, '忽略我.txt'), 'not an image');
  let st = wb.listItems(DIRS);
  assertOk('只认图片后缀（.txt 不进列表）', st.items.length === 2, st.items.map((i) => i.srcFile).join(', '));
  assertOk('尺寸/比例都解析出来了', st.items.find((i) => i.base === '门垫')?.ratio === '3:2');
  const towel = st.items.find((i) => i.base === '沙滩巾');
  assertOk('提示词未生成时 promptFrom=none', towel?.promptFrom === 'none' && towel?.prompt === null);
  assertOk('未归档时 done=false', towel?.done === false);
  assertOk('目录都自动建出来了', Object.values(st.dirs).every((d) => fs.existsSync(d)));

  // ── T5 提示词缓存与换比例 ────────────────────
  console.log('\n=== T5 提示词缓存 / 换比例不重跑 Codex ===');
  const cachedText = buildPrompt({ subject: '沙滩巾', ratio: '1:1', detail: '预置的描述。' });
  fs.writeFileSync(path.join(DIRS.promptDir, '沙滩巾.txt'), cachedText);
  const hit = await wb.genPrompt('沙滩巾', { options: DIRS });
  assertOk('命中缓存直接返回', hit.from === 'cache' && hit.prompt === cachedText);
  const ratioOnly = await wb.genPrompt('沙滩巾', { ratio: '3:4', options: DIRS });
  assertOk('只换比例 → from=cache-ratio 且 0ms（没重跑 Codex）', ratioOnly.from === 'cache-ratio' && ratioOnly.ms === 0);
  assertOk('比例真的换结尾了', ratioOnly.prompt.endsWith('，3:4'), ratioOnly.prompt.slice(-10));
  assertOk('正文没被动过', ratioOnly.prompt.slice(0, ratioOnly.prompt.lastIndexOf('，')) === cachedText.slice(0, cachedText.lastIndexOf('，')));
  assertOk('换比例已落盘（下次不用再换）', fs.readFileSync(path.join(DIRS.promptDir, '沙滩巾.txt'), 'utf8').endsWith('，3:4'));
  const sameRatio = await wb.genPrompt('沙滩巾', { ratio: '3:4', options: DIRS });
  assertOk('比例没变 → 普通缓存命中（不是 cache-ratio）', sameRatio.from === 'cache');
  assertOk('找不到图 → WorkbenchError 404', await (async () => {
    try { await wb.genPrompt('不存在的图', { options: DIRS }); return false; } catch (e) { return e.name === 'WorkbenchError' && e.status === 404; }
  })());

  // ── T6 归档 ──────────────────────────────────
  console.log('\n=== T6 归档（move 语义 + 提示词留档）===');
  fs.writeFileSync(path.join(DIRS.receivedDir, '豆包结果.jpg'), fakeJpeg(1300, 1300));
  const rec1 = wb.listReceived(DIRS);
  assertOk('收件箱列出 1 张', rec1.files.length === 1, rec1.files[0]?.file);
  const att = wb.attach('沙滩巾', '豆包结果.jpg', DIRS);
  assertOk('产物落到 out/<名>.jpg', att.outFile === '沙滩巾.jpg' && fs.existsSync(path.join(DIRS.outDir, '沙滩巾.jpg')));
  assertOk('归完档尺寸也解析出来了', att.width === 1300 && att.height === 1300);
  assertOk('提示词留档 .prompt.txt 写在产物旁边', att.promptSaved === true && fs.existsSync(path.join(DIRS.outDir, '沙滩巾.prompt.txt')));
  assertOk('收件箱里的源文件已移走（move 不是 copy）', !fs.existsSync(path.join(DIRS.receivedDir, '豆包结果.jpg')));
  st = wb.listItems(DIRS);
  assertOk('项状态变成已归档', st.items.find((i) => i.base === '沙滩巾')?.done === true);
  assertOk('outFile 与尺寸都回填了', (() => { const it = st.items.find((i) => i.base === '沙滩巾'); return it.outFile === '沙滩巾.jpg' && it.outWidth === 1300; })());

  // ── T7 防覆盖 ────────────────────────────────
  console.log('\n=== T7 同名不覆盖 ===');
  fs.writeFileSync(path.join(DIRS.receivedDir, '第二张.jpg'), fakeJpeg(1000, 1000));
  assertOk('已有产物时再归档 → 409 而不是静默覆盖', (() => {
    try { wb.attach('沙滩巾', '第二张.jpg', DIRS); return false; } catch (e) { return e.name === 'WorkbenchError' && e.status === 409 && /已经有产物/.test(e.message); }
  })());
  assertOk('被拒后产物仍是原来那张（1000×1000 没盖掉 1300×1300）', readImageInfo(path.join(DIRS.outDir, '沙滩巾.jpg')).width === 1300);
  assertOk('被拒后源文件还留在收件箱（没被吞掉）', fs.existsSync(path.join(DIRS.receivedDir, '第二张.jpg')));

  // ── T8 撤销归档 ──────────────────────────────
  console.log('\n=== T8 撤销归档往返 ===');
  const un = wb.unarchive('沙滩巾', DIRS);
  assertOk('产物回到收件箱', fs.existsSync(path.join(DIRS.receivedDir, un.movedTo)) && !fs.existsSync(path.join(DIRS.outDir, '沙滩巾.jpg')));
  assertOk('连带删掉 .prompt.txt', !fs.existsSync(path.join(DIRS.outDir, '沙滩巾.prompt.txt')));
  assertOk('提示词缓存仍在（重挂不用重跑 Codex）', fs.existsSync(path.join(DIRS.promptDir, '沙滩巾.txt')));
  assertOk('没有产物的项撤销 → 404', (() => {
    try { wb.unarchive('门垫', DIRS); return false; } catch (e) { return e.status === 404; }
  })());

  // ── T9 不可信文件名 ──────────────────────────
  console.log('\n=== T9 路径穿越 / 非法文件名（收件箱文件名来自浏览器下载）===');
  for (const bad of ['..\\..\\evil.png', '../../evil.png', 'C:\\Windows\\win.ini', 'a/b.png', '', '..']) {
    assertOk(`拒绝 ${JSON.stringify(bad)}`, (() => {
      try { wb.safeName(bad); return false; } catch (e) { return e.name === 'WorkbenchError' && e.status === 400; }
    })());
  }
  assertOk('readWorkbenchImage 只认 in/out/received（prompts 不给读）', (() => {
    try { wb.readWorkbenchImage('prompts', '沙滩巾.txt', DIRS); return false; } catch (e) { return e.status === 400; }
  })());
  assertOk('未知目录 → 400', (() => {
    try { wb.readWorkbenchImage('etc', 'x.png', DIRS); return false; } catch (e) { return e.status === 400; }
  })());
  assertOk('非图片后缀 → 400（不把 .txt 当图吐出去）', (() => {
    fs.writeFileSync(path.join(DIRS.outDir, 'secret.txt'), 'x');
    try { wb.readWorkbenchImage('out', 'secret.txt', DIRS); return false; } catch (e) { return e.status === 400; }
  })());
  assertOk('正常取图回 Buffer + mime', (() => {
    const r = wb.readWorkbenchImage('in', '门垫.jpg', DIRS);
    return Buffer.isBuffer(r.content) && r.mime === 'image/jpeg' && r.bytes === r.content.length;
  })());

  // ── T10 汇总一致性 ───────────────────────────
  console.log('\n=== T10 汇总计数 ===');
  st = wb.listItems(DIRS);
  assertOk('counts.total 与项数一致', st.counts.total === st.items.length, `total=${st.counts.total}`);
  assertOk('counts.prompted 数得对', st.counts.prompted === st.items.filter((i) => i.prompt).length, `prompted=${st.counts.prompted}`);
  assertOk('counts.received 与收件箱一致', st.counts.received === st.received.length, `received=${st.counts.received}`);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n  临时目录已清理：${!fs.existsSync(TMP)}`);
}

console.log(`\n${bad === 0 ? '🎉 全部断言通过' : `⚠️ ${bad} 条断言失败`}（共 ${total} 条）`);
process.exit(bad === 0 ? 0 : 1);
