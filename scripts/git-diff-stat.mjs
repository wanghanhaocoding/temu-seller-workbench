// 统计当前 Git 仓库工作区改动（未暂存），输出每个文件的 +新增行 / -删除行
// 按改动总量降序打印自适应宽度表格，无改动时输出「工作区干净」
// 用法：node scripts/git-diff-stat.mjs
// 要求：Node.js 18+（ESM，零第三方依赖），需在 Git 仓库目录内执行

import { execFileSync } from 'node:child_process';

function getCharWidth(code) {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(text) {
  let width = 0;
  for (const ch of text) {
    width += getCharWidth(ch.codePointAt(0));
  }
  return width;
}

function padEndDisplay(text, targetWidth) {
  return text + ' '.repeat(Math.max(0, targetWidth - displayWidth(text)));
}

function padStartDisplay(text, targetWidth) {
  return ' '.repeat(Math.max(0, targetWidth - displayWidth(text))) + text;
}

function readDiffNumstat() {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', 'diff', '--numstat', '-z'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const message = err?.stderr?.toString().trim() || err?.message || '执行 git diff 失败';
    console.error(`错误：${message}`);
    process.exit(1);
  }
}

function parseNumstat(output) {
  const entries = [];
  const tokens = output.split('\0');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;

    const firstTab = token.indexOf('\t');
    const secondTab = token.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;

    const addedRaw = token.slice(0, firstTab);
    const deletedRaw = token.slice(firstTab + 1, secondTab);
    let filePath = token.slice(secondTab + 1);

    if (filePath === '') {
      const oldPath = tokens[++i] ?? '';
      const newPath = tokens[++i] ?? '';
      filePath = `${oldPath} -> ${newPath}`;
    }

    const isBinary = addedRaw === '-' || deletedRaw === '-';
    const added = isBinary ? 0 : Number.parseInt(addedRaw, 10) || 0;
    const deleted = isBinary ? 0 : Number.parseInt(deletedRaw, 10) || 0;

    entries.push({
      filePath,
      isBinary,
      added,
      deleted,
      total: added + deleted,
    });
  }

  return entries.sort((a, b) => b.total - a.total || a.filePath.localeCompare(b.filePath));
}

function formatTable(entries) {
  const headers = ['文件', '新增行', '删除行', '改动总量'];
  const rows = entries.map((item) => [
    item.filePath,
    item.isBinary ? '-' : `+${item.added}`,
    item.isBinary ? '-' : `-${item.deleted}`,
    item.isBinary ? '-' : String(item.total),
  ]);

  const sumAdded = entries.reduce((acc, item) => acc + item.added, 0);
  const sumDeleted = entries.reduce((acc, item) => acc + item.deleted, 0);
  const footer = [
    `合计 (${entries.length} 个文件)`,
    `+${sumAdded}`,
    `-${sumDeleted}`,
    String(sumAdded + sumDeleted),
  ];

  const allRows = [headers, ...rows, footer];
  const widths = headers.map((_, colIdx) =>
    Math.max(...allRows.map((row) => displayWidth(row[colIdx])))
  );

  const renderBorder = (left, mid, right) =>
    `${left}${widths.map((w) => '─'.repeat(w + 2)).join(mid)}${right}`;

  const renderRow = (row) =>
    `│ ${padEndDisplay(row[0], widths[0])} │ ${padStartDisplay(row[1], widths[1])} │ ${padStartDisplay(row[2], widths[2])} │ ${padStartDisplay(row[3], widths[3])} │`;

  const lines = [
    renderBorder('┌', '┬', '┐'),
    renderRow(headers),
    renderBorder('├', '┼', '┤'),
    ...rows.map(renderRow),
    renderBorder('├', '┼', '┤'),
    renderRow(footer),
    renderBorder('└', '┴', '┘'),
  ];

  return lines.join('\n');
}

const rawOutput = readDiffNumstat();
const entries = parseNumstat(rawOutput);

if (entries.length === 0) {
  console.log('工作区干净');
} else {
  console.log(formatTable(entries));
}
