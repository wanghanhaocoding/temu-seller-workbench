#!/usr/bin/env node
/**
 * 免费抠图探针 · CLI（按钮入口是 POST /api/cutout/probe，两者共用 server/cutout-probe.mjs 同一实现）
 *
 * 用法：
 *   node scripts/probe-cutout-free.mjs                         # 用收件目录第一张图
 *   node scripts/probe-cutout-free.mjs --image <样图> --wait-login 300
 *   node scripts/probe-cutout-free.mjs --selfcheck             # 只自检 PNG alpha 解析器（离线、无副作用）
 *   node scripts/probe-cutout-free.mjs --help
 *
 * 退出码：0 = 真的跑出结论（透明底可用，或已被判定不可用）；1 = 没跑成（未登录/无样图/解析自检失败）
 * 产物：data/evidence/cutout-probe.json（ok=true 透明底可用 / ok=false + fallback='white-bg' 回退白底）
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const HELP = `免费抠图探针（自动抠图前置实证；与页面「检测透明底能力」按钮同一实现）

用法：
  node scripts/probe-cutout-free.mjs [--image <样图>] [--out data/cutout/probe] [--wait-login 300]
  node scripts/probe-cutout-free.mjs --selfcheck     # 只自检 PNG alpha 解析器（离线、无副作用）

参数：
  --image <路径>      样图（缺省时用收件目录 data/cutout/in 的第一张）
  --out <目录>        产物目录（默认 data/cutout/probe）
  --wait-login <秒>   豆包未登录时：弹出登录窗口并最多等这么久（默认 0=不等待）
  --selfcheck         只跑解析器自检（5 种 PNG 行滤波往返断言）
  --help              显示本帮助
`;

function parseArgs(argv) {
  const out = { image: null, outDir: 'data/cutout/probe', waitLogin: 0, help: false, selfcheck: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--selfcheck') out.selfcheck = true;
    else if (a === '--image') out.image = argv[++i];
    else if (a === '--out') out.outDir = argv[++i];
    else if (a === '--wait-login') out.waitLogin = Number(argv[++i]) || 0;
    else if (a.startsWith('--')) throw new Error(`未知参数：${a}`);
    else positional.push(a);
  }
  if (!out.image && positional.length) out.image = positional[0];
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }

  const { runCutoutProbe, selfCheckParser } = await import('../server/cutout-probe.mjs');

  if (args.selfcheck) {
    const r = selfCheckParser();
    for (const x of r.results) {
      console.log(`  filter=${x.filter} 全不透明→透明像素 ${x.opaqueTransparent}，半透明→${x.halfTransparent}（期望 ${r.expectedHalf}） ${x.pass ? '✅' : '❌'}`);
    }
    console.log(r.ok ? 'OK PNG alpha 解析器自检通过' : 'FAIL PNG alpha 解析器自检未通过');
    return r.ok ? 0 : 1;
  }

  // 可选：自助把登录窗口弹出来并等待（按钮入口不需要，页面有登录按钮）
  if (args.waitLogin > 0 && !args.selfcheck) {
    const { doubaoStatus, openChat } = await import('../server/doubao-web.mjs');
    let st = await doubaoStatus();
    if (!st?.loggedIn) {
      console.log('豆包未登录：正在弹出登录窗口，请在里面登录…');
      await openChat();
      const deadline = Date.now() + args.waitLogin * 1000;
      while (Date.now() < deadline) {
        await sleep(5000);
        st = await doubaoStatus();
        if (st?.loggedIn) break;
      }
    }
  }

  const evidence = await runCutoutProbe({
    imagePath: args.image ?? undefined,
    outDir: args.outDir,
    onStep: (s) => console.log(`  ${s}`),
  });

  console.log('');
  if (evidence.ok) {
    console.log(`✅ 透明底可用：colorType=${evidence.colorType}，全透明像素 ${evidence.transparentPixelCount}（background=transparent）`);
  } else {
    console.log(`⚠️ 透明底不可用：${evidence.error} → 回退白底（background=white）`);
  }
  console.log(`  证据：${path.relative(ROOT, path.resolve('data/evidence/cutout-probe.json')).replace(/\\/g, '/')}`);
  // 真跑出结论（有产物、被分析过）才算成功；未登录/无样图这类「没跑成」返回 1
  return evidence.outputFile ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((e) => {
  console.error(`❌ 探针失败：${e?.message ?? e}`);
  process.exit(1);
});
