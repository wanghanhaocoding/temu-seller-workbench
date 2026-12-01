#!/usr/bin/env node
/**
 * SKU 图回填模块的确定性门禁
 *
 * 被守的对象就是**真正跑在浏览器里的那份文件**：`extension/lang-uncheck/sku-map.js`。
 * 为什么用 vm 而不是再写一份 server 版：逻辑只有一份，改了就没法漂移——如果这里 import
 * 一个平行实现，测的就不是线上跑的东西了。
 *
 * 守的是什么：
 *   · 尺码归一化/升序：`40cmX60cm` 与 `60cm X 40cm` 必须归到同一档，否则整体错位一格；
 *   · 顺序映射：第 1 张图 → 最小尺码；图不够时**循环复用**并打 reused（面板据此标 ⚠️）；
 *   · `fill='strict'` 的保守模式不能被悄悄改掉（宁可留空也不复用）；
 *   · 扩展清单一致性：三个脚本都真的存在、`sku-fill.js` 真的跑在 MAIN world 且排在
 *     `paste.js` 之后（否则拿不到 `__temuPasteApi`，回填会静默不可用）；
 *   · **禁止点提交**：面板源码里不得出现"点提交"的动作（提交不可回退，必须由人做）。
 *
 * 全程零依赖、不联网、不碰数据库、不调模型。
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

// ── 加载扩展里真正在跑的那份逻辑 ────────────────────────────────
const mapSrc = fs.readFileSync(path.join(EXT_DIR, 'sku-map.js'), 'utf8');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(mapSrc, sandbox);
const map = sandbox.__skuMap;

ok('sku-map.js 在浏览器上下文里挂出了 window.__skuMap', !!map && typeof map.mapInOrder === 'function');

console.log('— normalizeSize —');
ok('后台写法 40cmX60cm → 40x60', map.normalizeSize('40cmX60cm') === '40x60');
ok('空格/大写/× 都能认', map.normalizeSize(' 40 CM × 60 CM ') === '40x60');
ok('倒序 60cmX40cm → 40x60（短边在前）', map.normalizeSize('60cmX40cm') === '40x60');
ok('单个数字 → null（不是一档尺码）', map.normalizeSize('120cm') === null);
ok('正方形 → null', map.normalizeSize('40cmX40cm') === null);
ok('非尺码文本 → null', map.normalizeSize('门口地垫') === null && map.normalizeSize('') === null && map.normalizeSize(null) === null);
// 幂等：面板里行的 size 已经是 '40x60'，算映射时会再归一化一次 → 必须认得住，
// 否则整批映射会变成「尺码 0 档」（2026-12-01 实测踩到）
ok('已归一化的 40x60 不会被丢掉（幂等）', map.normalizeSize('40x60') === '40x60');
ok('幂等性：两次归一化结果相同', map.normalizeSize(map.normalizeSize('40cmX60cm')) === map.normalizeSize('40cmX60cm'));
ok('无单位但带大写 X 也认', map.normalizeSize('60X40') === '40x60');
// 有意为之：面板只读后台尺码行的 cm 写法；英寸只出现在「尺寸表图片」里，
// 换算归服务端 carousel-order.mjs，这里不实现第二套单位换算（必然漂移）。
ok('不做英寸换算（面板不需要，也不该有第二套实现）', map.normalizeSize('15.7in × 23.6in') === null);

console.log('— sortSizes —');
ok('按短边升序', JSON.stringify(map.sortSizes(['80cmX120cm', '40cmX60cm', '60cmX90cm'])) === JSON.stringify(['40x60', '60x90', '80x120']));
ok('去重', map.sortSizes(['40cmX60cm', '60cmX40cm']).length === 1);
ok('脏值被丢弃', JSON.stringify(map.sortSizes(['40cmX60cm', 'abc', null])) === JSON.stringify(['40x60']));

console.log('— mapInOrder —');
const SIZES = ['80cmX120cm', '40cmX60cm', '60cmX90cm', '50cmX80cm'];
const IMGS = ['https://cdn/1.jpg', 'https://cdn/2.jpg', 'https://cdn/3.jpg', 'https://cdn/4.jpg'];

let m = map.mapInOrder({ sizes: SIZES, images: IMGS });
ok('尺码先归一化并升序', JSON.stringify(m.sizes) === JSON.stringify(['40x60', '50x80', '60x90', '80x120']), m.sizes.join(','));
ok('第 1 张图 → 最小尺码（顺序即对应）', m.mapping[0].size === '40x60' && m.mapping[0].url === 'https://cdn/1.jpg');
ok('第 4 张图 → 最大尺码', m.mapping[3].size === '80x120' && m.mapping[3].url === 'https://cdn/4.jpg');
ok('四档都有图 → complete 且无复用', m.complete === true && m.reusedCount === 0 && m.missing.length === 0 && m.unused.length === 0);
ok('一一对应时不标 reused', m.mapping.every((x) => x.reused === false));

// 产品口径：提交要求每档尺码都有图 → 图不够时循环复用（但要能看见哪几格是复用的）
m = map.mapInOrder({ sizes: SIZES, images: ['https://cdn/1.jpg', 'https://cdn/2.jpg'] });
ok('图不够：默认循环复用填满 4 档', m.mapping.length === 4 && m.complete === true);
ok('图不够：不留空', m.missing.length === 0);
ok('图不够：后两档标 reused', m.mapping[2].reused === true && m.mapping[3].reused === true, `reusedCount=${m.reusedCount}`);
ok('复用按顺序循环（60x90 回到图1）', m.mapping[2].url === 'https://cdn/1.jpg' && m.mapping[3].url === 'https://cdn/2.jpg');
ok('reusedCount 统计正确', m.reusedCount === 2);

m = map.mapInOrder({ sizes: SIZES, images: ['https://cdn/1.jpg', 'https://cdn/2.jpg'], fill: 'strict' });
ok('strict 模式：只填前两档', m.mapping.length === 2 && m.reusedCount === 0);
ok('strict 模式：剩余尺码留空', JSON.stringify(m.missing) === JSON.stringify(['60x90', '80x120']), m.missing.join(','));
ok('strict 模式：complete=false', m.complete === false);

m = map.mapInOrder({ sizes: ['40cmX60cm'], images: IMGS });
ok('图多出来：只填首张，其余 unused', m.mapping.length === 1 && m.unused.length === 3, String(m.unused.length));

m = map.mapInOrder({ sizes: [], images: IMGS });
ok('没有尺码行 → 不产生映射', m.mapping.length === 0 && m.complete === false);

m = map.mapInOrder({ sizes: SIZES, images: [] });
ok('一张图都没有 → 全留空（复用也无从谈起）', m.mapping.length === 0 && m.missing.length === 4 && m.complete === false);

m = map.mapInOrder({ sizes: SIZES, images: ['https://cdn/1.jpg', '', null] });
ok('空图位被丢掉，不会占掉一个尺码', m.mapping[0].url === 'https://cdn/1.jpg' && m.reusedCount === 3);

m = map.mapInOrder({ sizes: SIZES });
ok('没传 images 不崩', m.mapping.length === 0 && m.missing.length === 4);

console.log('— buildFillSteps —');
const steps = map.buildFillSteps(map.mapInOrder({ sizes: SIZES, images: IMGS }));
ok('回填步骤按顺序编号', steps.length === 4 && steps[0].order === 1 && steps[3].order === 4);
ok('回填步骤带尺码与图', steps[0].size === '40x60' && steps[0].url === 'https://cdn/1.jpg' && steps[0].action === 'fill-size-row');
ok('复用标记透传给面板', map.buildFillSteps(map.mapInOrder({ sizes: SIZES, images: ['https://cdn/1.jpg'] })).filter((s) => s.reused).length === 3);
ok('空/非法计划 → 无步骤', map.buildFillSteps(null).length === 0 && map.buildFillSteps({}).length === 0);

// ── 扩展清单一致性 ──────────────────────────────────────────────
console.log('— manifest 与文件一致性 —');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));const scripts = manifest.content_scripts || [];
const allJs = scripts.flatMap((s) => s.js || []);

for (const f of ['content.js', 'paste.js', 'sku-snapshot.js', 'sku-map.js', 'sku-fill.js']) {
  ok(`${f} 在清单里注册`, allJs.includes(f));
  ok(`${f} 文件真实存在`, fs.existsSync(path.join(EXT_DIR, f)));
}

const mainWorld = scripts.filter((s) => (s.js || []).some((f) => ['paste.js', 'sku-fill.js', 'sku-map.js'].includes(f)));
ok('回填相关脚本只有一个 MAIN world 条目（避免加载两次）', mainWorld.length === 1, `实际 ${mainWorld.length}`);
const mainJs = mainWorld[0]?.js || [];
ok('sku-fill.js 与 paste.js 同一 MAIN world', mainJs.includes('sku-fill.js') && mainJs.includes('paste.js'));
ok('sku-map.js 先于 sku-fill.js 加载', mainJs.indexOf('sku-map.js') < mainJs.indexOf('sku-fill.js'));
ok('paste.js 先于 sku-fill.js 加载（否则拿不到 __temuPasteApi）', mainJs.indexOf('paste.js') < mainJs.indexOf('sku-fill.js'));

// ── 硬约束：面板不得自己点提交 ──────────────────────────────────
console.log('— 安全约束：不点提交 —');
const fillSrc = fs.readFileSync(path.join(EXT_DIR, 'sku-fill.js'), 'utf8');
const dangerous = [
  /click\(\)[^\n]*提交/, // 直接对"提交"调用 click
  /提交['"\s]*\)\s*\.click/, // ('提交').click
  /\.click\(\)[\s\S]{0,40}?提交/, // click 之后紧跟提交（40 字符内）
];
ok('面板源码里没有"点提交"的动作', !dangerous.some((re) => re.test(fillSrc)));
ok('面板里明确说明了不点提交', /不点「提交」/.test(fillSrc));

// ── 结构学习：扫描成功后要能自动记住，且不再依赖「文字完全相等」 ──
console.log('— 结构学习与容错识别 —');
ok('学习结果用带版本号的 key 持久化', fillSrc.includes('sku-fill:learned:v1'));
ok('tab 识别不再用「文字完全等于」（那正是认不出的原因）', !/norm\(el\.textContent\) !== label/.test(fillSrc));
ok('tab 识别改成了「包含」匹配', /includes\(label\)/.test(fillSrc));
ok('尺码行两条策略都保留：格子反推 + 文字匹配', /rowsFromTriggers/.test(fillSrc) && /文字匹配/.test(fillSrc));
ok('示范点击能记录元素与祖先链', /describeEl/.test(fillSrc) && /captures:/.test(fillSrc));
ok('诊断会导出示范点击与学到的结构', /captures: state\.captures/.test(fillSrc) && /learned: state\.learn/.test(fillSrc));

// ── 图源：不能只靠 <img>（格子里的图可能没渲染成 img）──────
console.log('— 图源多来源（图不显示也要能扫到）—');
ok('扫属性里的 URL（src/srcset/style/poster/data-*）', /srcset/.test(fillSrc) && /data-\.\*/.test(fillSrc));
ok('扫 CSS background-image', /backgroundImage/.test(fillSrc));
ok('扫页面内嵌初始数据', /__INITIAL_PROPS__/.test(fillSrc));
ok('扫 Performance 资源记录（节点没了也还在）', /getEntriesByType\('resource'\)/.test(fillSrc));
ok('四路候选合并 + 分开计数', /collectCandidates/.test(fillSrc) && /counts:/.test(fillSrc));
ok('有手动填 URL 的出口（最后一道保障）', /手动填图片 URL/.test(fillSrc) && /applyManual/.test(fillSrc));
ok('扫描前会滚一遍触发懒加载', /scrollThrough/.test(fillSrc));
ok('只认 img.kwcdn.com（界面图标在 bstatic）', /img\\.kwcdn\\.com/.test(fillSrc) && !/bstatic[^\n]*PRODUCT_IMG_RE/.test(fillSrc));

// ── 预检：先查「能不能填」，不盲点 ───────────────────────
console.log('— 回填前预检（只读）—');
ok('扫描后自动预检', /if \(state\.rows\.length\) await preflight\(\)/.test(fillSrc));
ok('逐行查「素材中心 / × / 行内按钮」', /function rowAffordance/.test(fillSrc) && /hasDelete/.test(fillSrc));
ok('收集页面上的小按钮文字（看有没有批量填写/上传）', /function pageAffordances/.test(fillSrc));
ok('没有上传入口时拒绝回填（不盲填）', /withTrigger === 0/.test(fillSrc));
ok('预检结果进诊断', /preflight: state\.preflight/.test(fillSrc));
// 预检不得带副作用：preflight 函数体里不应该出现 .click(
const preflightBody = (fillSrc.match(/async function preflight\(\)[\s\S]*?\n  \}/) || [''])[0];
ok('预检函数体里没有 .click( （只读）', !!preflightBody && !/\.click\(/.test(preflightBody));
ok('预检逐行 hover 唤醒入口（不只第一行）', /for \(const row of state\.rows\)/.test(preflightBody) && /mouseover/.test(preflightBody));
ok('预检会摊出每行「可点元素」（没有素材中心时靠它定位入口）', /clickables/.test(fillSrc) && /可点：/.test(fillSrc));

// ── 版本号：让人一眼确认「刷新扩展真的生效了」────────────────
console.log('— 版本一致性 —');
const panelVer = (fillSrc.match(/PANEL_VERSION = '([^']+)'/) || [])[1];
ok('面板显示版本号', !!panelVer, String(panelVer));
ok('面板版本 = manifest 版本（刷新旧版一眼能看出来）', panelVer === manifest.version, `面板 ${panelVer} / 清单 ${manifest.version}`);

// 快照器要能把「结构轮廓」导出（图片与表格拿不到按钮，靠它定位真实入口）
const snapSrc = fs.readFileSync(path.join(EXT_DIR, 'sku-snapshot.js'), 'utf8');
ok('快照包含结构轮廓（含按钮/class/尺寸）', /collectOutline/.test(snapSrc) && /outline: collectOutline\(\)/.test(snapSrc));

console.log(`\n${fail ? `验证失败：${fail} 项不通过（通过 ${pass}）` : `全部验证通过：${pass}/${pass}`}`);
process.exit(fail ? 1 : 0);
