
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';

const ctx = vm.createContext({console, Buffer, process, JSON, Math, Date, String, Number, Object, Array, RegExp, Error, decodeURIComponent, encodeURIComponent, parseInt, parseFloat, isNaN, setTimeout, clearTimeout, setInterval, clearInterval});

function grab(source){
  // array functions
  const arrays=[...source.matchAll(/function\s+(_0x[0-9a-fA-F]+)\s*\(\s*\)\s*\{\s*const\s+(_0x[0-9a-fA-F]+)\s*=\s*\[/g)].map(m=>m[1]);
  const decoders=[...source.matchAll(/function\s+(_0x[0-9a-fA-F]+)\s*\(\s*(_0x[0-9a-fA-F]+)\s*,\s*(_0x[0-9a-fA-F]+)\s*\)\s*\{/g)].map(m=>m[1]);
  return {arrays:[...new Set(arrays)], decoders:[...new Set(decoders)]};
}

function findPrefixEnd(source, arrName){
  const marker='}('+arrName+',';
  const i=source.indexOf(marker);
  if(i<0) return -1;
  const j=source.indexOf('));',i);
  if(j<0) return -1;
  return j+3;
}

const file=process.argv[2];
const outFile=process.argv[3];
let src=fs.readFileSync(file,'utf8');
let {arrays,decoders}=grab(src);
if(!decoders.length){ console.error('NO DECODER'); process.exit(2); }

// pick the decoder that is bound via const alias
let decName=null;
for(const d of decoders){
  const re=new RegExp('const\\s+(_0x[0-9a-fA-F]+)\\s*=\\s*'+d+'\\s*;');
  if(re.test(src)){ decName=d; break; }
}
if(!decName) decName=decoders[0];

// find its array function (the one called in the matching IIFE)
let arrName=null;
for(const a of arrays){
  const end=findPrefixEnd(src,a);
  if(end>0){ arrName=a; break; }
}
if(!arrName) arrName=arrays[0];

const end=findPrefixEnd(src,arrName);
if(end<0){ console.error('NO PREFIX'); process.exit(3); }
const prefix=src.slice(0,end);

// collect decoder aliases
const aliases=new Set([decName]);
let changed=true;
while(changed){
  changed=false;
  for(const m of src.matchAll(/const\s+(_0x[0-9a-fA-F]+)\s*=\s*(_0x[0-9a-fA-F]+)\s*[;,]/g)){
    if(aliases.has(m[2]) && !aliases.has(m[1])){ aliases.add(m[1]); changed=true; }
  }
  for(const m of src.matchAll(/(_0x[0-9a-fA-F]+)\s*=\s*(_0x[0-9a-fA-F]+)\s*,\s*/g)){
    if(false) {}
  }
}
// also catch 'const X=Y,Z=Y' style handled above via second loop
for(const m of src.matchAll(/(_0x[0-9a-fA-F]+)\s*=\s*(_0x[0-9a-fA-F]+)/g)){
  if(aliases.has(m[2])) aliases.add(m[1]);
}

let dec;
try{
  vm.runInContext(prefix+'\n;globalThis.__dec='+decName+';', ctx, {timeout:20000});
  dec=ctx.__dec;
}catch(e){ console.error('PREFIX EVAL FAIL: '+e.message); process.exit(4); }
if(typeof dec!=='function'){ console.error('DEC NOT FN'); process.exit(5); }

function evNum(expr){
  try{ return vm.runInContext('('+expr+')', ctx, {timeout:2000}); }catch(e){ return undefined; }
}

// Pass A: resolve object-literal constant maps
function resolveObjects(){
  let n=0;
  for(const m of src.matchAll(/(_0x[0-9a-fA-F]+)\s*=\s*\{([^{}]*)\}/g)){
    const objName=m[1], body=m[2];
    const props={};
    let ok=true;
    for(const part of body.split(',')){
      const pm=part.match(/^\s*(_0x[0-9a-fA-F]+)\s*:\s*(.+?)\s*$/);
      if(!pm){ ok=false; break; }
      const v=evNum(pm[2]);
      if(v===undefined){ ok=false; break; }
      props[pm[1]]=v;
    }
    if(!ok) continue;
    for(const [k,v] of Object.entries(props)){
      const before=src;
      src=src.split(objName+'.'+k).join(typeof v==='string'?JSON.stringify(v):String(v));
      src=src.split(objName+"['"+k+"']").join(typeof v==='string'?JSON.stringify(v):String(v));
      if(before!==src) n++;
    }
  }
  return n;
}

// Pass B: resolve decoder calls decName(arg1,arg2)
function decodeCalls(){
  let n=0;
  const names=[...aliases].join('|');
  const re=new RegExp('(?:' + names + ')\\(\\s*([^(),\\[\\]]+?)\\s*,\\s*([^(),\\[\\]]+?)\\s*\\)','g');
  src=src.replace(re,(full,a1,a2)=>{
    const i=evNum(a1);
    let k;
    if(/^'.*'$/.test(a2)||/^".*"$/.test(a2)) k=evNum(a2);
    else k=evNum(a2);
    if(typeof i!=='number'||typeof k!=='string') return full;
    try{
      const v=dec(i,k);
      if(typeof v!=='string') return full;
      n++;
      return JSON.stringify(v);
    }catch(e){ return full; }
  });
  return n;
}

let total=0;
for(let round=0;round<6;round++){
  const a=resolveObjects();
  const b=decodeCalls();
  total+=a+b;
  if(a+b===0) break;
}
fs.mkdirSync(path.dirname(outFile),{recursive:true});
fs.writeFileSync(outFile,src);
console.error('decoder='+decName+' arr='+arrName+' aliases='+aliases.size+' replaced='+total+' size='+src.length);
