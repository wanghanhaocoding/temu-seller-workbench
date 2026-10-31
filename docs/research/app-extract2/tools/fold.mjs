
import fs from 'node:fs';
const IN = process.argv[2], OUT = process.argv[3];
let src = fs.readFileSync(IN, 'utf8');
const isNumChar = c => (c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F')||c==='x'||c==='X'||c==='+'||c==='-'||c==='*'||c==='/'||c==='('||c===')'||c==='.'||c===' '||c==='\t'||c==='\n'||c==='\r';
const isIdStart = c => (c>='a'&&c<='z')||(c>='A'&&c<='Z')||c==='_'||c==='$';

function foldPass(s) {
  let out = '', i = 0, n = 0;
  while (i < s.length) {
    const c = s[i];
    // candidate start: '(' or hex-digit or '-'
    const prev = i > 0 ? s[i-1] : '';
    const okStart = (c === '(' || c === '-' || (c >= '0' && c <= '9')) && !(prev && (isIdStart(prev) || (prev >= '0' && prev <= '9') || prev === '.'));
    if (!okStart) { out += c; i++; continue; }
    // scan maximal numeric-expression run
    let j = i;
    while (j < s.length && isNumChar(s[j])) j++;
    let cand = s.slice(i, j);
    // trim trailing whitespace and unbalanced trailing ')' handled by eval attempt
    let trimmed = cand.replace(/\s+$/,'');
    if (!/[0-9]/.test(trimmed)) { out += c; i++; continue; }
    // must contain an operator or hex literal to be worth folding
    let val;
    try {
      if (!/^[0-9a-fA-FxX+\-*/(). \t\n\r]+$/.test(trimmed)) throw new Error('bad');
      val = Function('"use strict";return (' + trimmed + ')')();
    } catch (e) {
      // shrink: try progressively shorter prefixes ending at an operator boundary
      let done = false;
      for (let k = trimmed.length - 1; k > 0; k--) {
        const sub = trimmed.slice(0, k);
        if (!/^[0-9a-fA-FxX+\-*/(). \t\n\r]+$/.test(sub)) continue;
        try {
          const v = Function('"use strict";return (' + sub + ')')();
          if (typeof v === 'number' && isFinite(v)) { val = v; trimmed = sub; done = true; break; }
        } catch (e2) {}
      }
      if (!done) { out += c; i++; continue; }
    }
    if (typeof val !== 'number' || !isFinite(val)) { out += c; i++; continue; }
    // only fold if the expression actually had an operator or was hex
    if (!/[+\-*/]/.test(trimmed) && !/0x/i.test(trimmed)) { out += c; i++; continue; }
    out += String(val);
    i += trimmed.length;
    n++;
  }
  return { out, n };
}

let total = 0;
for (let r = 0; r < 40; r++) {
  const { out, n } = foldPass(src);
  total += n;
  if (n === 0) break;
  src = out;
}
console.error('folded=' + total + ' bytes=' + src.length);
fs.writeFileSync(OUT, src, 'utf8');
