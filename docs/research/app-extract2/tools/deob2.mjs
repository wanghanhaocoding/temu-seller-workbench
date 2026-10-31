
import fs from 'node:fs';
import vm from 'node:vm';
const SRC = process.argv[2], OUT = process.argv[3];
let src = fs.readFileSync(SRC, 'utf8');
const log = (...a) => console.error(...a);
const isWS = c => c === ' ' || c === '\n' || c === '\r' || c === '\t';
const isId = c => (c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c==='_'||c==='$';
const isHex = c => (c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F');
const isDigit = c => c>='0'&&c<='9';
const B64 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
const BT = String.fromCharCode(96), BS = String.fromCharCode(92);
function scanStr(s,i){const q=s[i];i++;while(i<s.length){if(s[i]===BS){i+=2;continue;}if(s[i]===q)return i+1;i++;}return i;}
function matchBrace(s,o){let d=0;for(let i=o;i<s.length;i++){const c=s[i];if(c==='"'||c==="'"||c===BT){i=scanStr(s,i)-1;continue;}if(c==='{')d++;else if(c==='}'){d--;if(!d)return i;}}return -1;}
function matchParen(s,o){let d=0;for(let i=o;i<s.length;i++){const c=s[i];if(c==='"'||c==="'"||c===BT){i=scanStr(s,i)-1;continue;}if(c==='(')d++;else if(c===')'){d--;if(!d)return i;}}return -1;}

let arrName=null,arrSrc=null;
{let p=0;while(true){const i=src.indexOf('function _0x',p);if(i<0)break;p=i+9;let j=i+9;while(j<src.length&&isId(src[j]))j++;const name=src.slice(i+9,j);let k=j;while(k<src.length&&isWS(src[k]))k++;if(src[k]!=='(')continue;const pc=matchParen(src,k);if(src.slice(k+1,pc).trim()!=='')continue;const o=src.indexOf('{',pc);const c=matchBrace(src,o);const body=src.slice(o,c+1);if(body.indexOf('_0x')>=0&&body.indexOf('[')>=0&&body.length>400&&body.indexOf('push')<0){arrName=name;arrSrc=src.slice(i,c+1);break;}}}
let decName=null,decSrc=null;
{let p=0;while(true){const i=src.indexOf('function _0x',p);if(i<0)break;p=i+9;let j=i+9;while(j<src.length&&isId(src[j]))j++;const name=src.slice(i+9,j);if(name===arrName)continue;const o=src.indexOf('{',j);if(o<0)continue;const c=matchBrace(src,o);if(c<0)continue;const body=src.slice(o,c+1);if(body.indexOf(B64)>=0){decName=name;decSrc=src.slice(i,c+1);break;}}}
if(!arrName||!decName){log('DETECT FAIL');process.exit(2);}
let iifeSrc=null;
{let p=0;while(true){const i=src.indexOf('(function',p);if(i<0)break;p=i+9;const c=matchParen(src,i);if(c<0)continue;const chunk=src.slice(i,c+1);if(chunk.indexOf(arrName)>=0&&chunk.indexOf('push')>=0&&chunk.length<40000){iifeSrc=chunk;break;}}}
const ctx=vm.createContext({console,decodeURIComponent,encodeURIComponent,JSON,String,Number,Object,Array,Math,parseInt,parseFloat,RegExp,Error,isNaN});
vm.runInContext(arrSrc+'\n'+decSrc+'\n'+(iifeSrc||''),ctx,{timeout:30000});
const decodeFn=ctx[decName];
if(typeof decodeFn!=='function'){log('dec not fn');process.exit(3);}

// ---- transitive alias closure (handles ,-separated declarations) ----
const aliases=new Set([decName]);
{
  const re=/(_0x[0-9a-fA-F]+)\s*=\s*(_0x[0-9a-fA-F]+)(?![0-9A-Za-z_$])/g;
  let changed=true, guard=0;
  while(changed&&guard++<50){changed=false;re.lastIndex=0;let mm;
    while((mm=re.exec(src))){ if(aliases.has(mm[2])&&!aliases.has(mm[1])){aliases.add(mm[1]);changed=true;} } }
}
log('arr='+arrName+' dec='+decName+' aliases='+[...aliases].join(','));

// ---- object literal member map: any  _0xNAME = { ... }  ----
function resolveObjects(){
  const objMap=new Map();
  const re=/(_0x[0-9a-fA-F]+)\s*=\s*\{/g; let m2;
  while((m2=re.exec(src))){
    const name=m2[1];
    const o=src.indexOf('{',m2.index+name.length);
    if(o<0)continue;
    const cb=matchBrace(src,o); if(cb<0)continue;
    const body=src.slice(o+1,cb);
    if(body.length>20000)continue;
    let i=0;
    while(i<body.length){
      while(i<body.length&&(isWS(body[i])||body[i]===','))i++;
      if(body.substr(i,3)!=='_0x'){i++;continue;}
      let j=i;while(j<body.length&&isId(body[j]))j++;
      const key=body.slice(i,j);
      let t=j;while(t<body.length&&isWS(body[t]))t++;
      if(body[t]!==':'){i=j;continue;}
      t++;while(t<body.length&&isWS(body[t]))t++;
      let val=null,e=t;
      if(body.startsWith('0x',t)){e=t+2;while(e<body.length&&isHex(body[e]))e++;val=body.slice(t,e);}
      else if(body[t]==='"'||body[t]==="'"){e=scanStr(body,t);if(e-t<400)val=body.slice(t,e);}
      if(val!==null)objMap.set(name+'.'+key,val);
      i=(e>t?e:j);
    }
  }
  let n=0;
  for(const [ref,val] of objMap){
    const L=ref.length; let p=0,out='',changed=false;
    while(true){
      const idx=src.indexOf(ref,p); if(idx<0){out+=src.slice(p);break;}
      const b=idx>0?src[idx-1]:''; const a=src[idx+L];
      if((b&&isId(b))||(a&&(isId(a)||a==='.'))){out+=src.slice(p,idx+L);p=idx+L;continue;}
      out+=src.slice(p,idx)+val;p=idx+L;changed=true;n++;
    }
    if(changed)src=out;
  }
  return n;
}

const names=[...aliases].sort((a,b)=>b.length-a.length);
function tryLit(s,i){
  if(s[i]==='"'||s[i]==="'"){const e=scanStr(s,i);return{raw:s.slice(i,e),end:e};}
  let e=i;
  if(s.startsWith('0x',i)){e=i+2;while(e<s.length&&isHex(s[e]))e++;if(e===i+2)return null;return{raw:s.slice(i,e),end:e};}
  if(isDigit(s[i])){e=i;while(e<s.length&&isDigit(s[e]))e++;return{raw:s.slice(i,e),end:e};}
  return null;
}
function decodeCalls(){
  const s0=src; let out='',p=0,cnt=0,i=0;
  while(i<s0.length){
    let hit=null;
    for(const nm of names){ if(s0.startsWith(nm,i)){ const b=i>0?s0[i-1]:''; const a=s0[i+nm.length];
      if(b&&(isId(b)||b==='.'))break; if(a&&(isId(a)||a==='.'||a==='='))break; hit=nm; break; } }
    if(!hit){i++;continue;}
    let j=i+hit.length; while(j<s0.length&&isWS(s0[j]))j++;
    if(s0[j]!=='('){i++;continue;}
    j++; while(j<s0.length&&isWS(s0[j]))j++;
    const a1=tryLit(s0,j); if(!a1){i++;continue;}
    j=a1.end; while(j<s0.length&&isWS(s0[j]))j++;
    if(s0[j]!==','){i++;continue;}
    j++; while(j<s0.length&&isWS(s0[j]))j++;
    const a2=tryLit(s0,j); if(!a2){i++;continue;}
    j=a2.end; while(j<s0.length&&isWS(s0[j]))j++;
    if(s0[j]!==')'){i++;continue;}
    let idx,k,res;
    try{ idx=vm.runInContext('('+a1.raw+')',ctx); k=vm.runInContext('('+a2.raw+')',ctx); }catch(e){i++;continue;}
    if(typeof k!=='string'){i++;continue;}
    try{ res=decodeFn(idx,k); }catch(e){i++;continue;}
    if(typeof res!=='string'){i++;continue;}
    out+=s0.slice(p,i)+JSON.stringify(res); p=j+1; i=j+1; cnt++;
  }
  out+=s0.slice(p); src=out; return cnt;
}

let tot=0;
for(let r=0;r<4;r++){
  const a=resolveObjects();
  const b=decodeCalls();
  tot+=a+b;
  log('round '+r+' obj='+a+' calls='+b);
  if(a+b===0)break;
}
log('total='+tot+' bytes='+src.length);
const di=Math.max(OUT.lastIndexOf('/'),OUT.lastIndexOf(BS));
fs.mkdirSync(di<0?'.':OUT.slice(0,di),{recursive:true});
fs.writeFileSync(OUT,src,'utf8');
