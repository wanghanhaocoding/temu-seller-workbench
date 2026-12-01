#!/usr/bin/env node
/**
 * 「采集本页 SPU」的确定性门禁
 *
 * 守的是什么：
 *   · 表格列位：不按固定下标取，要先找到含 `SPU:` 的那一格再按偏移取其余列 ——
 *     有/无勾选列、列宽变了都不能错位（错位就是把 A 品的失败原因挂到 B 品上）；
 *   · 认不出就返回 null / unknown，**不编造**（空状态比假数据安全）；
 *   · CSV 导出：带 BOM（Excel 不乱码）、引号要转义；
 *   · 只读：脚本里不得出现「点提交」之类的动作；
 *   · 清单一致性：三个脚本都真的在、`paste.js` 仍在 MAIN world、已删的
 *     SKU 回填脚本不得残留引用。
 *
 * 被守的对象是**浏览器里真正跑的那份文件**（vm 加载，不搞平行实现）。
 * 全程零依赖、不联网、不碰数据库。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('  ✅', name, extra); }
  else { fail += 1; console.log('  ❌', name, extra); }
};

const EXT_DIR = path.resolve('extension/lang-uncheck');
const src = fs.readFileSync(path.join(EXT_DIR, 'spu-collect.js'), 'utf8');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(src, sandbox);
const api = sandbox.__spuCollect;

ok('spu-collect.js 在沙箱里挂出 __spuCollect', !!api && typeof api.parseCells === 'function');
ok('没有 document 时不挂 UI（vm 里不报错）', !sandbox.__spuCollectReady);

// ── 单行解析（含勾选列，2026-11-30 实测行形状）────────────────
console.log('— parseCells（含勾选列）—');
const ROW = [
  '',
  '货品分类: 门口地垫 SPU: 59773021753 货号:-',
  '英语',
  '否',
  '轮播图（货品SKC：593304947871）',
  '',
  '更新中 已持续528h，更新图片 可加快进度',
  '-',
  '2026-11-09 00:02:40',
  '操作记录',
];
const r = api.parseCells(ROW);
ok('取到 SPU', r && r.spu === '59773021753');
ok('取到分类', r && r.category === '门口地垫');
ok('货号 "-" 归一成 null', r && r.skuNo === null);
ok('素材语言', r && r.language === '英语');
ok('是否要模拍=否', r && r.needMockup === false);
ok('取到 SKC', r && r.skc === '593304947871');
ok('更新状态归一', r && r.status === '更新中', r && r.statusRaw);
ok('失败原因 "-" 归一成 null', r && r.failReason === null);
ok('任务生成时间', r && r.createdAt === '2026-11-09 00:02:40');

// ── 无勾选列（下标整体前移）+ 有素材问题 + 有失败原因 ──────────
console.log('— parseCells（无勾选列 / 有潜在问题）—');
const ROW2 = [
  '货品分类: 门口地垫 SPU: 57892729484 货号: A-1024',
  '英语',
  '是',
  '轮播图（货品SKC：495222429273）',
  '潜在问题 1. 轮播图重复',
  '待更新',
  '图片数量问题-图片重复，不允许单张图片反复截图',
  '2026-12-01 16:39',
  '更新 操作记录',
];
const r2 = api.parseCells(ROW2);
ok('无勾选列也能对上 SPU（不按固定下标）', r2 && r2.spu === '57892729484');
ok('货号保留', r2 && r2.skuNo === 'A-1024');
ok('是否要模拍=是', r2 && r2.needMockup === true);
ok('素材问题带出来', r2 && /轮播图重复/.test(r2.problem));
ok('状态=待更新', r2 && r2.status === '待更新');
ok('失败原因带出来', r2 && /图片重复/.test(r2.failReason));

// ── 脏数据：不编造 ─────────────────────────────────────────────
console.log('— 脏数据与退化路径 —');
ok('没有 SPU 的行 → null', api.parseCells(['', '货品分类: 门口地垫', '英语']) === null);
ok('空数组 → null', api.parseCells([]) === null && api.parseCells(null) === null);
ok('状态认不出 → unknown', api.normalizeStatus('莫名其妙') === 'unknown');
ok('空状态 → unknown', api.normalizeStatus('') === 'unknown');
ok('extractSpu 全角冒号也认', api.extractSpu('SPU：123456') === '123456');
ok('extractSpu 没有就 null', api.extractSpu('没有这个字段') === null);
const rf = api.parseRowText('货品分类: 门口地垫 SPU: 555 货号:- 待更新');
ok('退化路径：整行文本也能抠出 SPU', rf && rf.spu === '555');
ok('退化路径：状态也能认', rf && rf.status === '待更新');
ok('退化路径：没有 SPU → null', api.parseRowText('随便一段文字') === null);

// ── 批量 + 去重 ───────────────────────────────────────────────
console.log('— parseRows —');
const rows = api.parseRows([{ cells: ROW }, { cells: ROW2 }, { cells: ROW }, { text: 'SPU: 999 待更新' }]);
ok('按 SPU 去重', rows.length === 3, `实际 ${rows.length}`);
ok('保留首次出现顺序', rows[0].spu === '59773021753' && rows[1].spu === '57892729484');
ok('退化行也能混进来', rows[2].spu === '999');
ok('空输入不崩', api.parseRows([]).length === 0 && api.parseRows(null).length === 0);

// ── CSV 导出 ──────────────────────────────────────────────────
console.log('— toCsv —');
const csv = api.toCsv([r2]);
ok('带 BOM（Excel 不乱码）', csv.charCodeAt(0) === 0xFEFF);
ok('表头齐', csv.includes('"SPU","分类","货号","SKC","素材问题","更新状态","失败原因","任务生成时间"'));
ok('值被引号包裹', csv.includes('"57892729484"'));
const csv2 = api.toCsv([{ spu: '1', problem: '带"引号"的值' }]);
ok('引号转义成两个', csv2.includes('带""引号""的值'));

// ── 清单与只读约束 ────────────────────────────────────────────
console.log('— manifest / 文件一致性 —');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
const allJs = (manifest.content_scripts || []).flatMap((s) => s.js || []);
for (const f of ['content.js', 'paste.js', 'sku-snapshot.js', 'spu-collect.js']) {
  ok(`${f} 已注册且文件存在`, allJs.includes(f) && fs.existsSync(path.join(EXT_DIR, f)));
}
ok('已删除的 SKU 回填脚本不残留', !allJs.includes('sku-fill.js') && !allJs.includes('sku-map.js')
  && !fs.existsSync(path.join(EXT_DIR, 'sku-fill.js')) && !fs.existsSync(path.join(EXT_DIR, 'sku-map.js')));

const pasteSrc = fs.readFileSync(path.join(EXT_DIR, 'paste.js'), 'utf8');
ok('paste.js 仍在 MAIN world', (manifest.content_scripts || [])
  .some((s) => s.world === 'MAIN' && (s.js || []).includes('paste.js')));
ok('paste.js 里不再暴露 SKU 回填 API', !/__temuPasteApi/.test(pasteSrc));
ok('粘贴上传入口保持不变（isTrusted 门禁还在）', /!e\.isTrusted/.test(pasteSrc) && /const TRIGGER = '素材中心'/.test(pasteSrc));

console.log('— 只读约束 —');
const dangerous = [/click\(\)[^\n]*提交/, /提交['"\s]*\)\s*\.click/];
ok('SPU 采集脚本没有「点提交」动作', !dangerous.some((re) => re.test(src)));
ok('SPU 采集不点页面上的业务按钮（只操作自己浮层）', !/querySelector\('button'\)\s*&&\s*[^\n]*\.click/.test(src));

const snapSrc = fs.readFileSync(path.join(EXT_DIR, 'sku-snapshot.js'), 'utf8');
ok('快照脚本仍含结构轮廓（collectOutline）', /collectOutline/.test(snapSrc));

console.log(`\n${fail ? `验证失败：${fail} 项不通过（通过 ${pass}）` : `全部验证通过：${pass}/${pass}`}`);
process.exit(fail ? 1 : 0);
