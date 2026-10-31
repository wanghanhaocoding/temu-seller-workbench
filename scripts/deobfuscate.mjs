#!/usr/bin/env node
/**
 * 反混淆解码器 —— 把 app.asar 里的 obfuscator.io 混淆模块还原成可读 JS
 *
 * 配方见 docs/DEVELOPMENT-NOTES.md §三：
 *   1) 抓字符串数组函数  function _0xNNNN() {...}      （补 return _0xNNNN();）
 *   2) 抓解码函数        function _0xXXXX(idx, key)   （字符串感知的括号匹配）
 *   3) 抓数组旋转 IIFE   (function(_0x,_0x){...}(ARR, 0xNN))
 *   4) 在 node:vm 沙箱里执行这三段（不联网、不落盘、不碰真实目标）
 *   5) 批量替换 _0xXXXX(0xNNN,'key') 调用为解码结果（含别名链）
 *
 * 用法：
 *   node scripts/deobfuscate.mjs <输入.js> [输出.js]
 *   node scripts/deobfuscate.mjs docs/research/app-extract/public__electron__service__temu__task__activityLogout.js
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/** 字符串感知的括号匹配：从 openIdx 处的 '{' 找到配对的 '}' */
function matchBrace(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) return null; i++; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return null;
}

/** 1) 字符串数组函数：function _0xNAME() {...} + NAME=function(){return ARR;}; → 补 return NAME(); */
function extractArrayFn(src) {
  const re = /function (_0x[0-9a-f]+)\(\)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    const start = m.index;
    const marker = new RegExp(
      name.replace(/[$]/g, '\\$') + '\\s*=\\s*function\\s*\\(\\)\\s*\\{\\s*return\\s+(_0x[0-9a-f]+)\\s*;?\\s*\\}\\s*;?',
    );
    const mm = marker.exec(src.slice(start));
    // 数组字面量可能很长（可达数万字符），自赋值标记就在它后面 —— 窗口不能卡太小
    if (!mm || mm.index > 400000) continue;
    const end = start + mm.index + mm[0].length;
    return { name, arrName: mm[1], code: `${src.slice(start, end)};return ${name}();}` };
  }
  return null;
}

/** 2) 解码函数：function _0xNAME(_0x a, _0x b) {...}，体内引用数组函数 */
function extractDecoder(src, arrayName) {
  const re = /function (_0x[0-9a-f]+)\s*\(\s*(_0x[0-9a-f]+)\s*,\s*(_0x[0-9a-f]+)\s*\)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const bodyStart = m.index + m[0].length - 1;
    const end = matchBrace(src, bodyStart);
    if (end == null) continue;
    const code = src.slice(m.index, end + 1);
    if (code.includes(arrayName)) return { name: m[1], code, params: [m[2], m[3]] };
  }
  return null;
}

/** 3) 数组旋转 IIFE：(function(_0x,_0x){...}(ARR, 0xNN)) */
function extractIife(src, arrayName) {
  const idx = src.indexOf('(function(_0x');
  const idx2 = idx >= 0 ? idx : src.indexOf('(function (_0x');
  const start = idx >= 0 ? idx : idx2;
  if (start < 0) return null;
  // 找到与起始 '(' 配对的 ')'
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) {
      const code = src.slice(start, i + 1);
      return code.includes(arrayName) ? code : null;
    } }
  }
  return null;
}

/** 别名链：const _0x5e83e0=_0x4ce5;  →  _0x5e83e0 也是解码函数 */
function collectAliases(src, decoderName) {
  const aliases = new Set([decoderName]);
  const re = /(?:const|var|let)?\s*(_0x[0-9a-f]+)\s*=\s*(_0x[0-9a-f]+)\s*[;,]/g;
  let m, changed = true;
  const pairs = [];
  while ((m = re.exec(src))) pairs.push([m[1], m[2]]);
  while (changed) {
    changed = false;
    for (const [a, b] of pairs) {
      if (!aliases.has(a) && aliases.has(b)) { aliases.add(a); changed = true; }
    }
  }
  return aliases;
}

/** 把别名链真的定义进沙箱（const 不能重复声明，统一降级为 var） */
function defineAliasBindings(src, ctx, aliases) {
  const re = /(?:const|var|let)\s+_0x[0-9a-f]+\s*=\s*_0x[0-9a-f]+\s*[;,\n]/g;
  const stmts = [];
  let m;
  while ((m = re.exec(src))) stmts.push(m[0].replace(/[,\n]\s*$/, ';').replace(/^(const|let)\s+/, 'var '));
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of stmts) {
      const mm = /^var\s+(_0x[0-9a-f]+)\s*=/.exec(s);
      if (!mm || aliases.has(mm[1])) continue;
      try { vm.runInContext(s, ctx); aliases.add(mm[1]); changed = true; } catch { /* 依赖未就绪，下轮再试 */ }
    }
  }
}

function deobfuscate(file) {
  const src = fs.readFileSync(file, 'utf8');
  const arr = extractArrayFn(src);
  if (!arr) throw new Error('没找到字符串数组函数（可能已解码或混淆形态不同）');
  const dec = extractDecoder(src, arr.name);
  if (!dec) throw new Error(`没找到引用 ${arr.name} 的解码函数`);
  const iife = extractIife(src, arr.name);

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    Buffer, TextDecoder, TextEncoder,
    window: {}, global: {}, self: {}, document: {}, navigator: { userAgent: 'node' },
    decodeURIComponent, encodeURIComponent, decodeURI, encodeURI, escape, unescape,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  vm.runInContext(arr.code, ctx, { filename: 'array.js', timeout: 5000 });
  vm.runInContext(dec.code, ctx, { filename: 'decoder.js', timeout: 5000 });

  // IIFE 与调用点都依赖别名链，必须先把别名定义进沙箱
  const decodersSet = collectAliases(src, dec.name);
  defineAliasBindings(src, ctx, decodersSet);

  if (iife) vm.runInContext(iife, ctx, { filename: 'iife.js', timeout: 5000 });

  const decoders = [...decodersSet];
  const decode = ctx[dec.name] || vm.runInContext(dec.name, ctx);

  // 先把「查表表达式」文本级展开成字面量：_0xTBL._0xKEY → 0x1a2 / 'str'
  // （调用点常用这种写法，展开后就能被下面的简单正则捕获）
  const litMap = buildLiteralMap(src);
  const expanded = src.replace(/(_0x[0-9a-f]+)\.(_0x[0-9a-f]+)/g, (whole, obj, key) => {
    const v = litMap.get(`${obj}.${key}`);
    return v === undefined ? whole : v;
  });

  const callRe = new RegExp(`(${decoders.join('|')})\\s*\\(\\s*(0x[0-9a-f]+|-?\\d+)\\s*,\\s*('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*")\\s*\\)`, 'g');
  let replaced = 0, failed = 0;
  const out = expanded.replace(callRe, (whole, _fn, idx, keyLit) => {
    try {
      const key = vm.runInContext(keyLit, ctx);
      const val = decode(Number(idx), key);
      if (typeof val !== 'string') return whole;
      replaced++;
      return JSON.stringify(val);
    } catch { failed++; return whole; }
  });

  return { out, stats: { arrayFn: arr.name, decoder: dec.name, aliases: decoders.length, iife: !!iife, literals: litMap.size, replaced, failed } };
}

/** const _0xTBL={_0xKEY:0x1a2, _0xK2:'str', ...} → Map('_0xTBL._0xKEY' → "0x1a2") */
function buildLiteralMap(src) {
  const map = new Map();
  // 表可能是逗号链式声明：let A={...},B={...},C={...} —— 只有首个带 const/var/let
  const objRe = /(?:const|var|let|,)\s*(_0x[0-9a-f]+)\s*=\s*\{([^{}]*)\}/g;
  let m;
  while ((m = objRe.exec(src))) {
    const entryRe = /(_0x[0-9a-f]+)\s*:\s*(0x[0-9a-f]+|-?\d+|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
    let e;
    while ((e = entryRe.exec(m[2]))) map.set(`${m[1]}.${e[1]}`, e[2]);
  }
  return map;
}

const [, , input, output] = process.argv;
if (!input) {
  console.error('用法: node scripts/deobfuscate.mjs <输入.js> [输出.js]');
  process.exit(2);
}
const r = deobfuscate(input);
const outPath = output ?? input.replace(/\.js$/, '.deob.new.js');
fs.writeFileSync(outPath, r.out);
console.log('输入 :', path.relative(process.cwd(), input));
console.log('输出 :', path.relative(process.cwd(), outPath));
console.log('stat :', JSON.stringify(r.stats));
