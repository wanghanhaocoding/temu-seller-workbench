const _0x5531a8=_0x7259;
(function(_0x37e894,_0x53ece3){
const _0x28d27f={
_0x54a1cc:'cuL%',_0x70f662:0x1cc,_0x1fc5bf:'p#[q',_0x149522:0x189,_0x1a3dd3:'p*2L',_0x363ce7:0x1bc,_0x430f19:'dC&n',_0x37564a:0x15c,_0x427501:'5^4^',_0x2d54f3:0x274,_0x5230f1:'RCJx'
}
,_0x541466=_0x7259,_0x146d26=_0x37e894();
while(!![]){
try{
const _0x2faf7d=-parseInt("277157NGLKlb")/(0x18*0x13+0x5c8+-0x5*0x183)+-parseInt("761658DXUuhg")/(0x11ee+-0x3*-0x325+0x1b5b*-0x1)+-parseInt("361752RKDrls")/(0xc44+0x65d+-0x129e)*(-parseInt("16fKDKKo")/(0x270b+-0x7*-0x409+-0x4346))+-parseInt("62255NMuyZg")/(-0x8c8+-0x1*-0x1ec5+-0x15f8)*(-parseInt("276KKDaaV")/(-0x5a9*0x4+-0x1415+0x2abf))+parseInt("1984850jEanvf")/(0xb0e+-0x77c*-0x2+-0x19ff)+-parseInt("2560456jBDSxQ")/(-0x18b7+-0x1d4f+0x360e)+-parseInt("647289LaTpLy")/(0x2*0x104a+-0x24a9+-0x1*-0x41e);
if(_0x2faf7d===_0x53ece3)break;
else _0x146d26['push'](_0x146d26['shift']());
}
catch(_0x475b8d){
_0x146d26['push'](_0x146d26['shift']());
}
}
}
(_0x2cc5,-0x6ad1c+-0x647ee+0x115ca6));
const fs=require("node:fs"),path=require("path"),TaskApi=require("../../../api/server/task"),PhotoshopService=require("../../lib/photoshop"),{
logger
}
=require("../../../utils/logger"),os=require("node:os"),{
Mutex,withTimeout
}
=require("async-mutex"),locker=withTimeout(new Mutex(),(0xa17+-0x1ba7+0x11cc*0x1)*(0x371*-0x1+-0x21a7+-0x8*-0x520)),XLSX=require("xlsx"),{
retry
}
=require("../../../utils/retry"),{
getFolderImages,getFolderImagesAndChildren
}
=require("../../../utils/file"),pLimit=require("p-limit"),{
taotuConfig
}
=require("../../../utils/photoshop"),TaskStatusService=require("../../taskStatus"),TaskStopError=require("../../../exception/taskStopError"),FileApi=require("../../../api/server/file"),{
checkTaskAiPoint,ensureAiTitleGenerated
}
=require("../../../utils/taskAi");
function splitImages(_0x1ff0e8,_0x3eae2f){
const _0x4ff31e={
_0x450e3e:0x1a1,_0x239c69:'MKI1',_0x44e4c3:0x205
}
,_0xdcbbb5=_0x5531a8,_0x4b6d66=[];
for(let _0x3c820e=-0x111c+-0x22*-0x1a+0xda8;
_0x3c820e<_0x1ff0e8["length"];
_0x3c820e+=_0x3eae2f){
_0x4b6d66["push"](_0x1ff0e8["slice"](_0x3c820e,_0x3c820e+_0x3eae2f));
}
return _0x4b6d66;
}
class TaskTaotuService{
static async["doTask"](_0x1b114c){
const _0xf29e49={
_0x1651ce:'KBeS',_0x18f5d8:0x101,_0x9abfd:'Q90X',_0x4ca2c6:0x121
}
,_0x51990e=_0x5531a8,_0x5adf30=_0x1b114c["data"]||{
}
,_0x3aaa5d=_0x5adf30["taotuMode"]||"whole";
if(_0x3aaa5d==="free")return this["doFreeTask"](_0x1b114c);
return this["doWholeTask"](_0x1b114c);
}
static async["doWholeTask"](_0x48b0b2){
const _0x491617={
_0x2df276:0x16e,_0x20741e:0x123,_0xb67d83:0x21e,_0x9df068:'TRm%',_0xf44f26:0x193,_0x2b18c3:0x23b,_0x33c64a:'j@i%',_0x2a6df2:0x138,_0x249b05:0x264,_0x37fe7b:'iGKL',_0x46221f:0x1b9,_0x315bcb:'lmSw',_0x42341a:0x25e,_0x14637a:0x1bf,_0x153f35:0x19f,_0x523573:0x1a0,_0x6f49a3:0x17b,_0x27efd2:'4y$L',_0x4061f7:0x130,_0x46e7e5:'tH#R',_0xc92a01:0x120,_0x2389cc:'KBeS',_0x1f930d:0x2be,_0x3d3ac0:'axv*',_0x2f0ae2:0x1cb,_0x4ed9eb:0x115,_0x568638:0x2b1,_0x533fe6:'TRm%',_0x3a26a8:0x1ad,_0x48f90b:'MKI1',_0x1867d0:'eTON',_0x2e0edc:'GgsL',_0x2c566f:0x213,_0x3f127e:'%&Oh',_0x417a62:0x2c9,_0x2ad3ed:'Yucl',_0x340b56:'jJ4G',_0x5a7ec2:0x102,_0x19150a:'[!S3',_0x5eb385:0x1d0,_0x10219b:0x282,_0x3a3622:'z*40',_0x4221fe:0x2b1,_0x1173a1:0x2af,_0x38c5b0:0x28a,_0x2fd3fe:'MKI1',_0x4834c7:0x1bb,_0x19bc4f:'nFke',_0x1f5462:0x28d,_0x3b4afc:'Yucl',_0x47180f:0x25b,_0x4a9ad2:0x267,_0x45b0c2:'f4PP',_0x249933:0x277,_0xd51a67:'NLIZ',_0x577bcc:'2Gx!',_0xbfd1:'@9jS',_0x343e1d:'h%3J',_0x2907f9:0x1b2,_0x4d041e:'3ngO',_0x4b0b25:0x14a,_0x56cad2:0xcd,_0x1f7ace:0xec,_0x19cc16:'OJHK',_0x5dd7f6:'oCZQ',_0x22bedc:0x1dd,_0x7f669e:'%&Oh',_0x2bf57a:0x1d9,_0x3a4d00:0x1d6,_0x46064e:'cuL%',_0x21c728:0x1f7,_0xdeb48a:'GgsL',_0x1297c8:0x154,_0x125876:'#CpN',_0x16ae55:0x1e1,_0x4c8d76:'pR)m',_0x5de506:0xb2,_0x105ea9:0x1c6,_0x58a0e8:0x2a3,_0x5d590d:'4y$L',_0x3c92ac:0x208,_0x35668a:0x21c,_0x18ee9f:0x131,_0x5869a3:0x228,_0x2f926e:'GpMo',_0x3e76b2:0x206,_0x497739:0x222,_0x5c3232:0xfa
}
,_0x36d6c3={
_0x1ede3b:0x218,_0xa412da:0x1e8,_0x1155c2:0x2a1,_0x437642:0x2ac,_0x2330a4:'MKI1',_0x2e9a81:0x14e,_0x202622:'j@i%',_0x143602:'KYAF',_0x242052:0xf6,_0x5c0778:'KYAF',_0x2e82d2:'nFke',_0xd8babc:0x163,_0x3b660e:0x234,_0x14ce6f:'f4PP',_0x26fda4:0x1a4,_0x1dd573:'[ipx',_0x41650c:0x17d,_0x31f731:0x2a8,_0x22218e:'4y$L',_0x3d3bc4:0xbf,_0x138e1d:0xf9,_0x5a87d6:0xde,_0x4177b2:'GgsL',_0x6dc5b2:0x1cd,_0x49c2d8:'RCJx',_0x135380:0xfb,_0x366fa8:'pR)m',_0x275d84:'p*2L'
}
,_0x10aa36=_0x5531a8,_0x561070=_0x48b0b2["data"],_0x412d42=_0x561070["wholeTaotu"]||_0x561070;
if(!_0x412d42["imagePath"])throw new Error("图片目录不能为空");
if(!_0x412d42["templatePath"])throw new Error("套图模板目录不能为空");
if(!_0x412d42["outputPath"])throw new Error("套图输出目录不能为空");
if(!_0x412d42["nameRule"])throw new Error("套图输出名称规则不能为空");
const _0x29426e=_0x412d42["templateType"]||"random";
if(!fs["existsSync"](_0x412d42["imagePath"]))throw new Error("图片目录不存在: "+_0x412d42["imagePath"]);
if(!fs["existsSync"](_0x412d42["templatePath"]))throw new Error("套图模板目录不存在: "+_0x412d42["templatePath"]);
!fs["existsSync"](_0x412d42["outputPath"])&&fs["mkdirSync"](_0x412d42["outputPath"],{
'recursive':!![]
}
);
let _0x4965e5=[];
if(fs["lstatSync"](_0x412d42["imagePath"])["isDirectory"]()){
const _0x5592ff=fs["readdirSync"](_0x412d42["imagePath"]);
for(const _0x13e1ba of _0x5592ff){
if(!(_0x13e1ba["endsWith"](".jpg")||_0x13e1ba["endsWith"](".png")||_0x13e1ba["endsWith"](".jpeg")))continue;
const _0x5ac573=path["join"](_0x412d42["imagePath"],_0x13e1ba);
fs["lstatSync"](_0x5ac573)["isFile"]()&&_0x4965e5["push"](_0x5ac573);
}
}
else _0x4965e5["push"](_0x412d42["imagePath"]);
let _0x4ce0ed=[];
if(fs["lstatSync"](_0x412d42["templatePath"])["isDirectory"]()){
const _0x2a2942=fs["readdirSync"](_0x412d42["templatePath"]);
for(const _0xa9b0cf of _0x2a2942){
if(!(_0xa9b0cf["endsWith"](".psd")||_0xa9b0cf["endsWith"](".psb")))continue;
const _0x247f0d=path["join"](_0x412d42["templatePath"],_0xa9b0cf);
fs["lstatSync"](_0x247f0d)["isFile"]()&&_0x4ce0ed["push"](_0x247f0d);
}
}
else _0x4ce0ed["push"](_0x412d42["templatePath"]);
_0x29426e==="random"&&(_0x4ce0ed=[_0x4ce0ed[Math["floor"](Math["random"]()*_0x4ce0ed["length"])]]);
PhotoshopService["init"](taotuConfig["jsxPath"]);
try{
await PhotoshopService["connect"]();
}
catch(_0x368462){
throw new Error("链接ps失败：未启动photoshop / 未开启远程连接");
}
const _0x2599e8=await this["getTemplateTaskConfigs"](_0x4ce0ed,_0x4965e5),_0xb10d8d=this["buildSubTasks"](_0x561070,_0x412d42,_0x2599e8),_0x59fb79=_0xb10d8d["length"];
logger["info"]("预计算子任务数量",{
'taskId':_0x48b0b2["taskId"],'subTaskTotal':_0x59fb79,'templateNum':_0x4ce0ed["length"],'imageNum':_0x4965e5["length"]
}
);
if(_0x59fb79===0x61c*-0x2+0x971+0x2c7*0x1)throw new Error("没有图片需要发布");
await checkTaskAiPoint(_0x48b0b2["taskId"],_0x59fb79);
const _0x4914d6=(_0x412d42["outputPath"]+"/标题"+Date["now"]()+".xlsx")["replace"](/\\/g,'/'),_0x407fa1=_0x412d42["outputPath"]+"/任务执行中, 请勿操作该目录中文件_"+Math["floor"](Math["random"]()*(-0x19fe69+-0x1bd1*-0x10+0x278399))["toString"]()["padStart"](0x1614+0x1*-0x2c3+0x1c1*-0xb,'0')+".tmp";
this["initExcel"](_0x407fa1);
const _0x583682=pLimit(0x65*0x44+0x96d+-0x243e);
try{
const _0x16740b=_0xb10d8d["map"](_0x26de01=>_0x583682(async()=>{
const _0x5f2258=_0x10aa36;
if(!TaskStatusService["isRunning"](_0x48b0b2["taskId"]))return;
try{
logger["info"]("子任务信息",JSON["stringify"](_0x26de01)),_0x26de01['id']=await TaskApi["addSubTask"](_0x48b0b2["taskId"],{
'status':0x1,'message':"开始执行",'data':_0x26de01["data"]
}
),await this["doSubTask"](_0x48b0b2,_0x26de01);
try{
this["appendToExcel"](_0x407fa1,_0x26de01);
}
catch(_0x3a7238){
logger["error"]("写入 Excel 失败（文件可能被占用）",_0x407fa1,_0x3a7238);
}
}
catch(_0x28aa83){
if(_0x28aa83 instanceof TaskStopError)return;
_0x26de01["status"]=-0x6ec*-0x4+0x1d6c+-0x124*0x32,logger["error"]("套图失败",_0x26de01['id'],_0x28aa83);
try{
if(!_0x26de01['id'])return;
await TaskApi["reportSubTaskStatus"](_0x26de01['id'],-0x232d+0x13b+0x2206,{
'statusText':"套图失败",'message':"套图失败："+_0x28aa83["message"]
}
),_0x28aa83["message"]["includes"]("积分不足")&&TaskStatusService["removeTask"](_0x48b0b2);
}
catch(_0x569e83){
logger["error"]("上报子任务失败状态出错",_0x26de01['id'],_0x569e83);
}
}
}
));
await Promise["all"](_0x16740b);
}
finally{
fs["existsSync"](_0x407fa1)&&fs["renameSync"](_0x407fa1,_0x4914d6);
}
return{
'message':"执行成功",'data':{
'excelPath':_0x4914d6,'outputPath':_0x412d42["outputPath"]
}
}
;
}
static async["doFreeTask"](_0x26169c){
const _0x16682c={
_0x2c676c:'cuL%',_0x3dde7d:0x245,_0x20d430:'KYAF',_0x3fa3a:0x2a9,_0x4b4e62:'[ipx',_0x553774:0x2c7,_0x50fef9:0x11b,_0x194433:'TRm%',_0x2064ce:'TRm%',_0x3e0dfa:0x286,_0x57b38d:0x19b,_0x5e60e2:'jJ4G',_0x3ebbc3:0x255,_0x25a2b0:'Q90X',_0x745baa:'zK7r',_0x13d98c:'Sf62',_0x1ecd10:'lmSw',_0x975bc3:'WGd^',_0x349914:'iGKL',_0x5dae93:0x29b,_0x2d413d:'f*sA',_0x308212:'Yucl',_0x3f5afa:0x1ec,_0x1c9a41:'pR)m',_0x14fef7:0x2b1,_0x14b23e:0x22e,_0x4c9a1d:'TRm%',_0x52c4b5:0x1e1,_0x2b779e:'pR)m',_0x396aa9:0x12f,_0x13a746:'Yucl',_0x53a823:0x15f,_0x139252:0x194,_0x1bc583:'@9jS',_0xd2beec:'4y$L',_0x2b5c2a:0x127,_0x994a44:0x169,_0x400e5b:0x26e,_0x20e1d3:0x179,_0x5eba16:'#CpN',_0x572709:0x1d5,_0x1442e5:'Q90X',_0x18d87a:'yFv(',_0x118935:0xe4,_0x5251e1:0x2c1,_0x119a4a:'OJHK',_0x1ed020:'axv*',_0x11883:0x2c3,_0xe9ede7:0x20c,_0x3f03d5:'TRm%',_0x193d4d:0x114,_0x4a8fd6:0x219,_0x152f3f:'[!S3',_0x2cbc51:0x2c8,_0x43bded:'Q90X',_0x354cb6:'lmSw'
}
,_0x19df3b={
_0x5d6793:0x24a,_0x592a60:'dC&n',_0x103f86:0xe7,_0x256ed9:0xdd,_0x4b29e8:'PXy2',_0x15ce25:'JtsO',_0x459b61:'axv*',_0x1ee53e:0xcc,_0x437412:'KBeS',_0x125587:0x2cd,_0x9ce6:'8GAN',_0xf6657a:0x2bd,_0x4814ee:'pR)m',_0x3fcf5a:0x174,_0x5c944b:0x200,_0x16af64:0x2c4,_0x111530:0x1ef,_0x4a12db:0xd3,_0x303da3:'uCBn',_0x2b1c02:0x289,_0x30c699:0x129,_0x413d17:0x133,_0x385cf7:'p#[q',_0x2c1366:0x210,_0x3617ca:'3ngO',_0x3ced0e:0xbd,_0x1144c9:'h%3J'
}
,_0x545e6f=_0x5531a8,_0xe81319=_0x26169c["data"]||{
}
,_0x5c274f=_0xe81319["freeTaotu"]||{
}
;
if(!_0x5c274f["imagePath"])throw new Error("图片目录不能为空");
if(!_0x5c274f["outputPath"])throw new Error("套图输出目录不能为空");
if(!_0x5c274f["nameRule"])throw new Error("套图输出名称规则不能为空");
if(!Array["isArray"](_0x5c274f["mockupFiles"])||_0x5c274f["mockupFiles"]["length"]===0x1f54+-0x1ebd+-0x97*0x1)throw new Error("自由套图样机不能为空");
if(!fs["existsSync"](_0x5c274f["imagePath"]))throw new Error("图片目录不存在: "+_0x5c274f["imagePath"]);
!fs["existsSync"](_0x5c274f["outputPath"])&&fs["mkdirSync"](_0x5c274f["outputPath"],{
'recursive':!![]
}
);
const _0x24701b=this["getImageList"](_0x5c274f["imagePath"]),_0x2dcf79=this["buildFreeSubTasks"](_0xe81319,_0x5c274f,_0x24701b),_0x439eda=_0x2dcf79["length"];
logger["info"]("预计算自由套图子任务数量",{
'taskId':_0x26169c["taskId"],'subTaskTotal':_0x439eda,'imageNum':_0x24701b["length"],'mockupNum':_0x5c274f["mockupFiles"]["length"]
}
);
if(_0x439eda===-0x1466+-0x7dd+0x5*0x5a7)throw new Error("没有图片需要发布");
await checkTaskAiPoint(_0x26169c["taskId"],_0x439eda),PhotoshopService["init"](taotuConfig["jsxPath"]);
try{
await PhotoshopService["connect"]();
}
catch(_0x3024ee){
throw new Error("链接ps失败：未启动photoshop / 未开启远程连接");
}
const _0x3fde22=(_0x5c274f["outputPath"]+"/标题"+Date["now"]()+".xlsx")["replace"](/\\/g,'/'),_0x4f10fb=_0x5c274f["outputPath"]+"/任务执行中, 请勿操作该目录中文件_"+Math["floor"](Math["random"]()*(-0xbb*0xb7f+-0x1aa7a2+0x324fa7))["toString"]()["padStart"](-0x1a6*0x5+0x1*0x24e3+-0x1c9f,'0')+".tmp";
this["initExcel"](_0x4f10fb);
const _0x1fdf2b=pLimit(-0x8c8+-0xb*0x2c9+0x15c*0x1d);
try{
const _0x1bd4dd=_0x2dcf79["map"](_0x292edd=>_0x1fdf2b(async()=>{
const _0x1c606c=_0x545e6f;
if(!TaskStatusService["isRunning"](_0x26169c["taskId"]))return;
try{
logger["info"]("自由套图子任务信息",JSON["stringify"](_0x292edd)),_0x292edd['id']=await TaskApi["addSubTask"](_0x26169c["taskId"],{
'status':0x1,'message':"开始执行",'data':_0x292edd["data"]
}
),await this["doSubTask"](_0x26169c,_0x292edd);
try{
this["appendToExcel"](_0x4f10fb,_0x292edd);
}
catch(_0x41e841){
logger["error"]("写入 Excel 失败（文件可能被占用）",_0x4f10fb,_0x41e841);
}
}
catch(_0xc6d7fd){
if(_0xc6d7fd instanceof TaskStopError)return;
_0x292edd["status"]=-0x54a+-0x1c8a+0x21e8,logger["error"]("自由套图失败",_0x292edd['id'],_0xc6d7fd);
try{
if(!_0x292edd['id'])return;
await TaskApi["reportSubTaskStatus"](_0x292edd['id'],0x4*-0x130+-0x3*-0x9e5+-0x18db,{
'statusText':"套图失败",'message':"套图失败："+_0xc6d7fd["message"]
}
),_0xc6d7fd["message"]["includes"]("积分不足")&&TaskStatusService["removeTask"](_0x26169c);
}
catch(_0x45027c){
logger["error"]("上报子任务失败状态出错",_0x292edd['id'],_0x45027c);
}
}
}
));
await Promise["all"](_0x1bd4dd);
}
finally{
fs["existsSync"](_0x4f10fb)&&fs["renameSync"](_0x4f10fb,_0x3fde22);
}
return{
'message':"执行成功",'data':{
'excelPath':_0x3fde22,'outputPath':_0x5c274f["outputPath"]
}
}
;
}
static["getImageList"](_0x466971){
const _0x1b2e9c={
_0x302d0b:0x1cf,_0x577836:']sHD',_0xc2886f:'JtsO',_0x270214:'PXy2',_0x2488d6:0xd7,_0x156fe9:'OJHK',_0x3b91b2:'MKI1',_0x1ac77a:0xf7,_0x47470d:'tH#R',_0x334e1b:'[ipx',_0x3cf101:'Yucl',_0x55c27e:'nFke',_0x23b986:0x1e2,_0x2a0c99:'f*sA',_0x21406b:'MKI1',_0x2d3402:0x14d,_0x42407a:0x112,_0x382654:'eTON',_0x190703:0x128,_0x36a01b:0x270
}
,_0xbf5ef=_0x5531a8,_0x458f36=new Set([".jpg",".jpeg",".png"]),_0x2fac54=[];
if(fs["lstatSync"](_0x466971)["isDirectory"]()){
const _0x264302=fs["readdirSync"](_0x466971)["sort"]((_0x4077cd,_0x466943)=>_0x4077cd["localeCompare"](_0x466943,undefined,{
'numeric':!![],'sensitivity':"base"
}
));
for(const _0x4703c8 of _0x264302){
const _0x383e0f=path["join"](_0x466971,_0x4703c8);
if(!fs["lstatSync"](_0x383e0f)["isFile"]())continue;
if(!_0x458f36["has"](path["extname"](_0x4703c8)["toLowerCase"]()))continue;
_0x2fac54["push"](_0x383e0f);
}
}
else{
if(!_0x458f36["has"](path["extname"](_0x466971)["toLowerCase"]()))throw new Error("图片文件格式不支持: "+_0x466971);
_0x2fac54["push"](_0x466971);
}
return _0x2fac54;
}
static["getValidMockupFile"](_0xeb7c2c){
const _0x53c868={
_0x6ba519:'MKI1',_0x52c90f:0x11a,_0x50d03f:'jJ4G',_0x49440a:0x116,_0x3ea020:0x155,_0x300b58:'@9jS',_0x5cf9b5:'p*2L',_0x58e057:0xc2,_0x3a1fc:'tH#R',_0x2aefe0:0x15a,_0x32c2e2:0x27b,_0x4a6b6a:'GpMo',_0x535f66:0x241,_0x582a40:0x2a4,_0x4e9677:'GgsL',_0x29a9c4:'dC&n',_0x5c4ced:'[!S3',_0x1fab1c:0x2b8
}
,_0x3f29d0=_0x5531a8,_0x633fcc=new Set([".psd",".psb"]);
if(!_0xeb7c2c)throw new Error("自由套图样机不能为空");
if(!fs["existsSync"](_0xeb7c2c))throw new Error("自由套图样机不存在: "+_0xeb7c2c);
const _0x3c1213=fs["lstatSync"](_0xeb7c2c);
if(_0x3c1213["isFile"]()){
if(!_0x633fcc["has"](path["extname"](_0xeb7c2c)["toLowerCase"]()))throw new Error("自由套图样机格式不支持: "+_0xeb7c2c);
return _0xeb7c2c;
}
if(_0x3c1213["isDirectory"]()){
const _0x18182a=fs["readdirSync"](_0xeb7c2c)["sort"]((_0x356177,_0x27261d)=>_0x356177["localeCompare"](_0x27261d,undefined,{
'numeric':!![],'sensitivity':"base"
}
))["filter"](_0x26ce14=>_0x633fcc["has"](path["extname"](_0x26ce14)["toLowerCase"]()))["map"](_0x49d05c=>path["join"](_0xeb7c2c,_0x49d05c))["filter"](_0x24222d=>fs["lstatSync"](_0x24222d)["isFile"]());
if(_0x18182a["length"]===-0x1*-0x2309+0xa47+-0x2d50)throw new Error("自由套图样机目录没有PSD/PSB文件: "+_0xeb7c2c);
return _0x18182a[Math["floor"](Math["random"]()*_0x18182a["length"])];
}
throw new Error("自由套图样机不是文件或目录: "+_0xeb7c2c);
}
static["buildFreeSubTasks"](_0x3bf91b,_0x3125dc,_0x119300){
const _0x545536={
_0x53cf39:0x17a,_0x5214e2:0x203,_0x1fab62:'h%3J',_0x11bed5:'f4PP',_0x13a78e:'axv*'
}
,_0x18806a=_0x5531a8,_0xc601c7=[];
for(const _0x1811c1 of _0x119300){
const _0x49bc68=path["basename"](_0x1811c1)["replace"](/\.[^.]+$/,'');
_0xc601c7["push"]({
'data':{
'taotuMode':"free",'productId':_0x3bf91b["productId"],'imagePath':_0x1811c1,'imagePaths':[_0x1811c1],'imageName':_0x49bc68,'outputPath':_0x3125dc["outputPath"],'nameRule':_0x3125dc["nameRule"]
}
,'mockupFiles':_0x3125dc["mockupFiles"],'status':0x0,'statusText':'','message':''
}
);
}
return _0xc601c7;
}
static async["getTemplateTaskConfigs"](_0xfc65af,_0x33b676){
const _0x4312a3={
_0x35f5ba:'[!S3',_0x22e048:'3ngO',_0x182d3d:'dC&n',_0xa91c47:0x20d,_0xe1ed95:0x25a,_0x179db7:'GgsL'
}
,_0x4051df=_0x5531a8,_0xdc7001=[];
for(const _0x362e0f of _0xfc65af){
const _0x505751=await this["getTemplateImageNum"](_0x362e0f);
if(!_0x505751||_0x505751<=0x7*0x412+0x1*-0x3ad+-0x1*0x18d1){
logger["error"]("psd模板图层数量无效",{
'templatePath':_0x362e0f,'templateImageNum':_0x505751
}
);
throw new Error("模板图层数量无效");
}
const _0x4930f9=this["getValidImageGroups"](_0x33b676,_0x505751,_0x362e0f);
if(_0x4930f9["length"]===-0x1541*0x1+-0x1f0b+0xd13*0x4)continue;
_0xdc7001["push"]({
'templatePath':_0x362e0f,'templateImageNum':_0x505751,'imageGroups':_0x4930f9
}
);
}
return _0xdc7001;
}
static["buildSubTasks"](_0x38d2d6,_0x372a31,_0x22cd26){
const _0x17ab3c={
_0x4a322f:0x12b,_0x3fa2cd:'GgsL',_0x106d86:0x172,_0x5ee990:'OJHK',_0x470531:0x1b3,_0x1ea155:'p#[q',_0x1cad52:0xf1,_0x160746:'#CpN'
}
,_0x4b6619=_0x5531a8,_0x40a99d=[];
for(const _0x1ca305 of _0x22cd26){
for(const _0x172835 of _0x1ca305["imageGroups"]){
_0x40a99d["push"]({
'data':{
'taotuMode':"whole",'productId':_0x38d2d6["productId"],'templatePath':_0x1ca305["templatePath"],'templateImageNum':_0x1ca305["templateImageNum"],'imagePaths':_0x172835,'outputPath':_0x372a31["outputPath"],'nameRule':_0x372a31["nameRule"]
}
,'status':0x0,'statusText':'','message':''
}
);
}
}
return _0x40a99d;
}
static async["getTemplateImageNum"](_0x1948d9){
const _0x590b4b={
_0x1a07c6:0x27f,_0x52d709:'WGd^'
}
,_0x181bbf={
_0x25390b:'RCJx',_0x351bb9:0x253,_0x224705:'3ngO',_0x4cc1a0:'nFke',_0x56025f:0x25d,_0x5c1836:0x176,_0x350efe:'NLIZ'
}
,_0x2a8931=_0x5531a8,_0x154791=_0x1948d9["replace"](/\\/g,'/');
let _0x41fc36=await retry(()=>locker["runExclusive"](async()=>{
const _0x1f3de6=_0x2a8931,_0x3902df=Date["now"]();
try{
const _0x409c9e=await PhotoshopService["exec"]("GetSmartObjectLayerCount",{
'psdPath':_0x154791
}
);
return logger["info"]("获取psd模板图层数量-执行完成",{
'psdPath':_0x154791,'costMs':Date["now"]()-_0x3902df,'result':_0x409c9e
}
),_0x409c9e;
}
catch(_0x331523){
logger["error"]("获取psd模板图层数量-执行失败",{
'psdPath':_0x154791,'costMs':Date["now"]()-_0x3902df,'error':_0x331523
}
);
throw _0x331523;
}
}
));
return _0x41fc36=parseInt(_0x41fc36),_0x41fc36;
}
static["getValidImageGroups"](_0x54be5b,_0xc516a5,_0x2181ea){
const _0x53049f={
_0x504321:0x2b3,_0x1a0f02:']sHD',_0x2781be:0x153,_0x56c7ba:'3ngO',_0x383c56:'h%3J',_0x197854:0xb6,_0x45e6d8:0x282,_0x2ede44:'tH#R'
}
,_0x1bd1fb=_0x5531a8,_0x2aeca7=[],_0x52bb47=splitImages(_0x54be5b,_0xc516a5);
for(const _0x1ec69a of _0x52bb47){
if(_0x1ec69a["length"]===0x2597+-0xbb0+0x15d*-0x13||_0x1ec69a["length"]!==_0xc516a5){
logger["error"]("最后一组图片素材数量不足",{
'templatePath':_0x2181ea,'needNum':_0xc516a5,'returnNum':_0x1ec69a["length"]
}
);
throw new Error("最后一组图片素材数量不足，需要"+_0xc516a5+'实际'+_0x1ec69a["length"]+'张');
}
_0x2aeca7["push"](_0x1ec69a);
}
return _0x2aeca7;
}
static async["doSubTask"](_0x548c1e,_0x2662a2){
const _0x1d371b={
_0x1db2d6:'@9jS',_0x73210e:'NLIZ',_0x3cfaf9:0x18c,_0x2119f3:'3ngO'
}
,_0x119f20=_0x5531a8;
if(_0x2662a2["data"]["taotuMode"]==="free")return this["doFreeSubTask"](_0x548c1e,_0x2662a2);
return this["doWholeSubTask"](_0x548c1e,_0x2662a2);
}
static async["doWholeSubTask"](_0x50504a,_0x34c429){
const _0x196202={
_0x5d700f:0x16f,_0x18312d:'TRm%',_0x539f99:'f4PP',_0xd1cf23:0xf5,_0x1a1fec:0xe2,_0x266866:'p*2L',_0x2dd9f3:0x259,_0x4e0598:0x1eb,_0x583b04:'[!S3',_0x11f864:0x2ae,_0x56e0b6:0x2ce,_0x49eaee:'3ngO',_0x192317:0x18b,_0x20d98e:0x11f,_0x347c24:0x258,_0x58aa20:0x28c,_0x2a7987:'axv*',_0x103dc2:']sHD',_0x5817b1:'@WUw',_0x56d853:0x259,_0x31b831:0x2b7,_0x16ccba:0x2bb
}
,_0x45034e={
_0x347d59:'PXy2',_0x2c8470:0x181,_0x21f368:'DJb5',_0x79ee03:0x20e,_0x31ac4d:']sHD',_0x2b2460:'8GAN',_0x2cb02d:0x232,_0x43f2dc:0x182,_0x147c48:0x1ca,_0x51d43e:'axv*',_0x4d3a3d:0xc4,_0x870cb2:'[ipx',_0x3a2a1b:'oCZQ'
}
,_0x4b56b1=_0x5531a8;
if(!TaskStatusService["isRunning"](_0x50504a["taskId"]))throw new TaskStopError("任务已停止");
await TaskApi["reportSubTaskStatus"](_0x34c429['id'],0x6*0x50d+0xf5f*-0x1+-0xeee,{
'statusText':"正在执行",'message':"等待套图"
}
),logger["info"]("开始整套套图",_0x34c429["data"]);
const _0x54b52d=_0x34c429["data"]["imagePaths"]["map"](_0x5b0021=>path["basename"](_0x5b0021)["replace"](/\.[^.]+$/,'')),_0x2e28e9=_0x54b52d[-0x1bc3+0x12ab+0x918];
let _0x4f1b20=await retry(async()=>await locker["runExclusive"](async()=>{
const _0x64f857=_0x4b56b1;
return await TaskApi["reportSubTaskStatus"](_0x34c429['id'],0x1ce5+0x68b+0xc1*-0x2f,{
'statusText':"正在执行",'message':"正在套图"
}
),this["taotu"](_0x50504a["data"]["taotu"],_0x34c429["data"]["templatePath"],_0x34c429["data"]["imagePaths"],_0x2e28e9,_0x34c429["data"]["outputPath"],_0x34c429["data"]["nameRule"]);
}
),0x1*0x24de+-0x869+-0x1c72);
_0x34c429["data"]={
..._0x34c429["data"],'imageOutputPath':_0x4f1b20,'subFolderName':path["basename"](_0x34c429["data"]["templatePath"])["replace"](/\.[^.]+$/,'')
}
,await TaskApi["reportSubTaskStatus"](_0x34c429['id'],0xab5*-0x1+-0x1c4e+0x2704,{
'message':"正在生成标题",'data':_0x34c429["data"]
}
);
const _0x5045cd=getFolderImages(_0x4f1b20);
logger["info"]("获取生成后的图片列表",_0x5045cd);
const _0x3d9a0a=await this["generateTaotuTitle"](_0x34c429['id'],[_0x34c429["data"]["imagePaths"][-0xde8+-0x165f*0x1+-0x1*-0x2447]]);
_0x34c429["data"]={
..._0x34c429["data"],'productName':Array["from"](_0x3d9a0a)["slice"](0x1d02+0x1*0x1af+-0x1*0x1eb1,0xd64+0x1751+-0x22c1)["join"](''),'enProductName':'','extCode':_0x2e28e9
}
,await TaskApi["reportSubTaskStatus"](_0x34c429['id'],-0x1e90+-0x1e19+-0x3cb3*-0x1,{
'message':"套图成功",'data':_0x34c429["data"]
}
);
}
static async["doFreeSubTask"](_0x107e78,_0xddce27){
const _0x3df8b2={
_0xab5df5:0x13b,_0x2104df:0xb3,_0x5d6db8:0xd2,_0x2f69d7:0x178,_0x3d1a23:'[!S3',_0x41dd00:0x149,_0x1755ae:0x22b,_0x2cecdd:'RCJx',_0x3343c2:0x24d,_0x23b3a8:0x2bd,_0x36f768:'GpMo',_0x4dc3fe:'WGd^',_0x1c4167:0x1f2,_0x765032:0x1b4,_0x48f41e:0x272,_0x579cbc:'Yucl',_0x1eaca9:0x292,_0x19fc74:'h%3J',_0x3a1531:0xc7,_0x20950d:'tH#R',_0x1d7a17:0x20b,_0x3263f5:'#CpN',_0x41b1e5:'Yucl',_0x3b875e:0x145,_0x570226:0x23f,_0x388c59:']sHD',_0x4e3ccb:'RCJx',_0x53b807:0x21b,_0x38ed02:'lmSw',_0x5318ea:0x20f,_0xab4585:'pR)m',_0x22331c:0x1c2,_0x413b70:'h%3J',_0x252319:'DJb5',_0x3af8a9:0x16c,_0x594324:0x20a,_0x4f8717:'TRm%'
}
,_0x2c90eb={
_0x46e831:0x23d,_0x12ea87:'axv*',_0x3df4a6:0x217,_0x2cc2b6:'MKI1',_0x145329:0x242,_0x71d471:0x15d,_0x25af21:'@WUw',_0x56d19b:0xf4,_0x16d6e7:'z*40',_0x21890e:0xd6,_0x3f429d:'yFv(',_0x3602fe:0x259,_0x5e6494:'f4PP',_0x1431ac:0x1cb,_0x243ea6:'5^4^',_0x74b566:'GpMo',_0x4d7c34:'nFke'
}
,_0x1e0d77=_0x5531a8;
if(!TaskStatusService["isRunning"](_0x107e78["taskId"]))throw new TaskStopError("任务已停止");
const _0x216172=_0xddce27["data"]["imagePath"],_0x3aa179=path["basename"](_0x216172)["replace"](/\.[^.]+$/,''),_0x414777=[],_0x5a4460=_0xddce27["mockupFiles"]["map"](_0x42bed7=>this["getValidMockupFile"](_0x42bed7));
_0xddce27["data"]={
..._0xddce27["data"],'templatePaths':_0x5a4460
}
,await TaskApi["reportSubTaskStatus"](_0xddce27['id'],0x12*0x9e+-0x1b97*0x1+0x107c,{
'statusText':"正在执行",'message':"等待自由套图",'data':_0xddce27["data"]
}
),logger["info"]("开始自由套图",_0xddce27["data"]);
for(let _0x5d05ab=-0x23ea+0x1*-0xab3+-0x1*-0x2e9d;
_0x5d05ab<_0x5a4460["length"];
_0x5d05ab++){
if(!TaskStatusService["isRunning"](_0x107e78["taskId"]))throw new TaskStopError("任务已停止");
const _0x569f59=_0x5a4460[_0x5d05ab],_0x4e44be=_0x5d05ab+(0x1445*-0x1+0x1737+-0x2f1),_0x2ce8f9=await retry(async()=>await locker["runExclusive"](async()=>{
const _0x231ee0=_0x1e0d77;
return await TaskApi["reportSubTaskStatus"](_0xddce27['id'],-0x25*0xbb+-0x50f+0x2017,{
'statusText':"正在执行",'message':'['+_0x4e44be+'/'+_0x5a4460["length"]+"]正在自由套图",'data':_0xddce27["data"]
}
),this["taotu"](_0x107e78["data"]["taotu"],_0x569f59,[_0x216172],_0x3aa179,_0xddce27["data"]["outputPath"],_0xddce27["data"]["nameRule"],_0x4e44be);
}
),0xd4+0x50d+0x2*-0x2ef);
_0x414777["push"](_0x2ce8f9);
}
_0xddce27["data"]={
..._0xddce27["data"],'imageOutputPath':_0x414777[0x4d3+-0x18d6+0x1403],'templatePaths':_0x5a4460,'subFolderName':''
}
,await TaskApi["reportSubTaskStatus"](_0xddce27['id'],-0x1d4*-0xd+0x6*0x3bc+-0x2e2b,{
'message':"正在生成标题",'data':_0xddce27["data"]
}
);
const _0x58e34f=_0x414777[-0x1176+-0x13d1+-0x3*-0xc6d]?getFolderImages(_0x414777[-0x981*-0x2+0xa04+-0x1d06]):[];
logger["info"]("获取自由套图生成后的图片列表",_0x58e34f);
const _0x51858a=await this["generateTaotuTitle"](_0xddce27['id'],[_0x216172]);
_0xddce27["data"]={
..._0xddce27["data"],'productName':Array["from"](_0x51858a)["slice"](-0xaf2+0xe99+-0x3a7,0x725+-0xdf7+0x463*0x2)["join"](''),'enProductName':'','extCode':_0x3aa179
}
,await TaskApi["reportSubTaskStatus"](_0xddce27['id'],0xd88+-0x25a0+-0x1*-0x1822,{
'message':"套图成功",'data':_0xddce27["data"]
}
);
}
static["appendToCsv"](_0x3d0771,_0x505bf9){
const _0x3e1a7b={
_0x4d430c:0x10a,_0x65737a:'Sf62',_0x594e11:0x24b,_0xd75984:'KYAF',_0x34f540:0x177,_0x193779:'nFke',_0x142c4c:0x2cc,_0x1a6cd0:'2Gx!',_0x490cea:'NLIZ',_0x17e35e:'5^4^',_0x21181e:0xd0,_0x178f96:0x2a0
}
,_0x49122a=_0x5531a8,_0x1a7518=[_0x505bf9["data"]["extCode"],_0x505bf9["data"]["productName"],'',_0x505bf9["data"]["enProductName"],_0x505bf9["data"]["subFolderName"]]["map"](_0xf7379f=>'\x22'+String(_0xf7379f??'')["replace"](/"/g,'\x22\x22')+'\x22')["join"](',')+'\x0a';
fs["appendFileSync"](_0x3d0771,_0x1a7518,"utf8");
}
static["initExcel"](_0x3378af){
const _0x40db41={
_0x4f639a:0x171,_0xb217f9:'8GAN',_0x229d3c:'yFv(',_0x521e15:0x191,_0x4cbb24:'p#[q',_0x12b9d3:0x2ba,_0x225235:'[!S3',_0x26c1ec:0x13f,_0xaaf362:'4y$L',_0x449ebc:'h%3J',_0x52a4b5:0xb5,_0x58aab1:'%&Oh',_0x1f9d78:0x2ad,_0x2512f2:0xd1,_0x5152ee:'oCZQ',_0x5026ae:0x10f,_0x2b5578:']sHD',_0x9fed48:'PXy2'
}
,_0x2523f2=_0x5531a8,_0x5854ac=XLSX["utils"]["book_new"](),_0xad658e=XLSX["utils"]["aoa_to_sheet"]([['货号','标题',"商品ID","英文标题","子目录"]]);
XLSX["utils"]["book_append_sheet"](_0x5854ac,_0xad658e,"Sheet1");
const _0x490238=XLSX["write"](_0x5854ac,{
'bookType':"xlsx",'type':"buffer"
}
);
fs["writeFileSync"](_0x3378af,_0x490238);
}
static["appendToExcel"](_0x170847,_0xf72355){
const _0x51de5b={
_0x2aec53:'WGd^',_0x15dcbb:0x291,_0x1d145d:'GgsL',_0x155433:'5^4^',_0x4d30e8:0xca,_0x4468cd:'%&Oh',_0x116d04:0x215,_0x358e57:'DJb5',_0xe817d5:'z*40',_0x4ac38c:'PXy2',_0x107891:0x2cb,_0x11e0d2:0x256,_0x43b21a:'Yucl',_0x516b21:0x2b9,_0x3b2065:'Sf62',_0x55e204:0x199
}
,_0x27b41d=_0x5531a8,_0xfd581=fs["readFileSync"](_0x170847),_0x4c34f0=XLSX["read"](_0xfd581,{
'type':"buffer"
}
),_0x3eab61=_0x4c34f0["Sheets"]["Sheet1"];
XLSX["utils"]["sheet_add_aoa"](_0x3eab61,[[_0xf72355["data"]["extCode"],_0xf72355["data"]["productName"],'',_0xf72355["data"]["enProductName"],_0xf72355["data"]["subFolderName"]]],{
'origin':-(0x1*0xb19+0x6*0x5d1+0xcb*-0x3a)
}
);
const _0x5a1adb=XLSX["write"](_0x4c34f0,{
'bookType':"xlsx",'type':"buffer"
}
);
fs["writeFileSync"](_0x170847,_0x5a1adb);
}
static async["taotu"](_0x330000,_0x367e6a,_0x1d4c5c,_0x1d0857,_0x18846c,_0x130663,_0x447da8=null){
const _0x5294f9={
_0x50fe6f:'yFv(',_0x40f01f:0x225,_0x1ab727:0xc5,_0x4a28fe:0x1bd,_0x424d4d:'jJ4G',_0x280096:0x235,_0x4ebdda:0x1c8,_0x125636:0x2b5,_0xdf880c:'z*40',_0x37f2bd:'lmSw',_0x53c65b:0x160,_0x5efd7b:'[!S3',_0x49af4f:0xfd,_0x43be5b:0x1f3,_0x1afa1f:'pR)m',_0x432ac9:0x166,_0x2512ed:0x1fe,_0x27e632:0x1c0,_0x358a66:'f*sA',_0x423266:'axv*',_0x2860c2:0x1ea,_0x206dc3:'p*2L',_0x45fe3b:'NLIZ',_0x3261dc:'$aUn',_0x67c34b:'tH#R',_0x5f323e:0x17f,_0x593821:'JtsO',_0x533e4c:0x250,_0x3b05c2:0x237,_0x489a5d:0x1a8,_0xcb1cf7:'Q90X',_0x33340c:0x251,_0x381b0b:'KBeS',_0x32eb59:'[ipx',_0x3ebfc9:0x110,_0x5a67c5:'#CpN',_0x5d9c82:'4y$L',_0xeddf0b:0x236,_0x1b4a63:'eTON',_0x409751:0x266,_0x21a8c7:0x188,_0x37de57:'%&Oh',_0x343e74:0x204,_0x174fe4:'f4PP',_0x5ba2b2:'jJ4G',_0x52cf5a:'h%3J',_0x4ef281:0x18f,_0x4d988c:'zK7r',_0x24eec8:0x158,_0x38249a:0x1ed
}
,_0x3a773c=_0x5531a8;
let _0xed4f43=path["basename"](_0x367e6a);
_0xed4f43=_0xed4f43["replace"](/\.[^.]+$/,''),_0x1d0857=_0x1d0857["replace"](/\.[^.]+$/,'');
let _0x47dc8d=os["tmpdir"]()+"/taotu/"+_0xed4f43+'/'+_0x1d0857;
_0x47dc8d=_0x47dc8d["replace"](/\\/g,'/');
!fs["existsSync"](_0x47dc8d)?fs["mkdirSync"](_0x47dc8d,{
'recursive':!![]
}
):(fs["rmdirSync"](_0x47dc8d,{
'recursive':!![]
}
),fs["mkdirSync"](_0x47dc8d,{
'recursive':!![]
}
));
const _0x3ce2ff=[];
for(const _0x7caeb7 of _0x1d4c5c){
_0x3ce2ff["push"](_0x7caeb7["replace"](/\\/g,'/'));
}
_0x330000=_0x330000||{
}
;
const _0x31be51=await PhotoshopService["sendPsTaotu"]({
'psdPath':_0x367e6a["replace"](/\\/g,'/'),'imagePaths':_0x3ce2ff,'outputFolder':_0x47dc8d,'outputName':"img.jpg",'layerPrefixName':_0x330000["layerPrefixName"]||'','scaleMode':_0x330000["scaleMode"]||"proportional",'keepCanvasSize':_0x330000["keepCanvasSize"]||![],'alignmentMode':_0x330000["alignmentMode"]||"middleCenter",'ppiAdjust':_0x330000["ppiAdjust"]||!![],'useImageSize':_0x330000["useImageSize"]||![]
}
);
logger["info"]("sendPsTaotu result",_0x47dc8d,_0x31be51);
const _0x4814a0=[],_0x8bf1=getFolderImagesAndChildren(_0x47dc8d)["sort"]();
if(_0x8bf1["length"]===-0x25bc*-0x1+0x11b*0xa+-0x30ca)throw new Error("未找到套图成功的图片");
for(let _0x12da4f=0xf*-0x1+0x2515*-0x1+0x2524*0x1;
_0x12da4f<_0x8bf1["length"];
_0x12da4f++){
const _0x29c208=_0x8bf1[_0x12da4f],_0x146b53=_0x447da8||_0x12da4f+(0xb5*0x15+-0x1fbe+0xce*0x15);
let _0x2d238c=_0x130663["replaceAll"]("%输出目录%",_0x18846c)["replaceAll"]("%模板名称%",_0xed4f43)["replaceAll"]("%素材名称%",_0x1d0857)["replaceAll"]("%序号%",''+_0x146b53)+".jpg";
const _0x168d70=path["dirname"](_0x2d238c);
!fs["existsSync"](_0x168d70)&&fs["mkdirSync"](_0x168d70,{
'recursive':!![]
}
),fs["copyFileSync"](_0x29c208,_0x2d238c),fs["unlinkSync"](_0x29c208),_0x4814a0["push"](_0x2d238c);
}
fs["rmSync"](_0x47dc8d,{
'recursive':!![]
}
);
if(_0x4814a0["length"]===-0x2631*-0x1+-0x264d+0xe*0x2)throw new Error("图片处理失败");
return path["dirname"](_0x4814a0[-0x1289+-0x3*-0x511+0x356]);
}
static async["generateTaotuTitle"](_0x459e78,_0x5e0030){
const _0x547050={
_0x40bc47:0x1ba,_0xc14681:'%&Oh',_0x4b5e42:'GpMo',_0x405819:0xc6,_0x14c0c4:'TRm%',_0x29ba8a:0xc0,_0x1dc6d9:'NLIZ',_0x533911:0x1a2,_0x1b1a26:0x164,_0x10aa11:0x170,_0x43b7a6:0x287,_0x143b97:'lmSw'
}
,_0x594690=_0x5531a8,_0x17a1a7=[];
for(const _0x57e4c9 of _0x5e0030){
try{
const _0x579620=await FileApi["uploadS3"](_0x57e4c9,{
'width':0x12c,'height':0x12c,'fit':"inside"
}
);
_0x17a1a7["push"](_0x579620);
}
catch(_0x4a9738){
logger["error"]("处理图片失败",_0x57e4c9,_0x4a9738);
throw new Error("处理图片失败: "+_0x57e4c9+" - "+_0x4a9738["message"]);
}
}
const _0x807f49=await retry(()=>TaskApi["generateTaotuTitle"](_0x459e78,_0x17a1a7),-0x15ed+0x1206+0x3ec,-0x212b*0x1+-0x1*0x229d+0x838*0xd);
return logger["info"]("生成套图标题结果",_0x807f49),ensureAiTitleGenerated(_0x807f49["title"]);
}
}
module["exports"]=TaskTaotuService;
function _0x7259(_0x1eb706,_0x146233){
_0x1eb706=_0x1eb706-(0x25bb+0x2fb+0xc5*-0x34);
const _0x1b8531=_0x2cc5();
let _0x394bf9=_0x1b8531[_0x1eb706];
if(_0x7259['DRocpS']===undefined){
var _0x2dd2fa=function(_0xd92f36){
const _0x44fb3c='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
let _0x459910='',_0x4c60b0='';
for(let _0x2e1359=-0x452*0x3+-0xca*0x7+0x127c,_0x400881,_0x4c2595,_0x263bd8=-0x1*0xaa2+0x1466+0x1f4*-0x5;
_0x4c2595=_0xd92f36['charAt'](_0x263bd8++);
~_0x4c2595&&(_0x400881=_0x2e1359%(-0x17b2+0x1ecc+-0x38b*0x2)?_0x400881*(0xa9a+-0x14b8+0x2*0x52f)+_0x4c2595:_0x4c2595,_0x2e1359++%(0x119d*0x2+-0x165+-0x21d1*0x1))?_0x459910+=String['fromCharCode'](0x7a5+-0x1*0x14a9+0xe03&_0x400881>>(-(0x137*0x7+0x1*0x796+0xb3*-0x17)*_0x2e1359&0x5bc*-0x4+-0x29b*0x9+0x2e69)):0x1d22+-0x1*0x17dd+-0x545){
_0x4c2595=_0x44fb3c['indexOf'](_0x4c2595);
}
for(let _0x2a3e72=-0x1709+0x1f54+-0x84b,_0x13e259=_0x459910['length'];
_0x2a3e72<_0x13e259;
_0x2a3e72++){
_0x4c60b0+='%'+('00'+_0x459910['charCodeAt'](_0x2a3e72)['toString'](0xe21+-0x19a1+0xb90))['slice'](-(-0x17*0x189+0xf27+-0x1d*-0xb2));
}
return decodeURIComponent(_0x4c60b0);
}
;
const _0x31bea4=function(_0xa62c1e,_0xaf41d9){
let _0x356280=[],_0x18f320=-0x2329+0x7*-0x511+0x46a0,_0x4fcda2,_0x3333dc='';
_0xa62c1e=_0x2dd2fa(_0xa62c1e);
let _0x3d3fe5;
for(_0x3d3fe5=0x1f7c+0xa3+-0x201f;
_0x3d3fe5<-0x24fe+0x50*0x11+0x20ae;
_0x3d3fe5++){
_0x356280[_0x3d3fe5]=_0x3d3fe5;
}
for(_0x3d3fe5=-0x1c8a+-0x2022+0x3cac;
_0x3d3fe5<0x1daf*0x1+0x1bc7+-0x3876;
_0x3d3fe5++){
_0x18f320=(_0x18f320+_0x356280[_0x3d3fe5]+_0xaf41d9['charCodeAt'](_0x3d3fe5%_0xaf41d9['length']))%(-0x1*-0x2309+0xa47+-0x2c50),_0x4fcda2=_0x356280[_0x3d3fe5],_0x356280[_0x3d3fe5]=_0x356280[_0x18f320],_0x356280[_0x18f320]=_0x4fcda2;
}
_0x3d3fe5=0x7*0x412+0x1*-0x3ad+-0x1*0x18d1,_0x18f320=-0x1541*0x1+-0x1f0b+0xd13*0x4;
for(let _0xe03eca=0x2597+-0xbb0+0x15d*-0x13;
_0xe03eca<_0xa62c1e['length'];
_0xe03eca++){
_0x3d3fe5=(_0x3d3fe5+(0x6*0x50d+0xf5f*-0x1+-0xeee))%(-0x1bc3+0x12ab+0xa18),_0x18f320=(_0x18f320+_0x356280[_0x3d3fe5])%(0x1ce5+0x68b+0x98*-0x3a),_0x4fcda2=_0x356280[_0x3d3fe5],_0x356280[_0x3d3fe5]=_0x356280[_0x18f320],_0x356280[_0x18f320]=_0x4fcda2,_0x3333dc+=String['fromCharCode'](_0xa62c1e['charCodeAt'](_0xe03eca)^_0x356280[(_0x356280[_0x3d3fe5]+_0x356280[_0x18f320])%(0x1*0x24de+-0x869+-0x1b75)]);
}
return _0x3333dc;
}
;
_0x7259['PpzuNC']=_0x31bea4,_0x7259['WUGETI']={
}
,_0x7259['DRocpS']=!![];
}
const _0x4e09eb=_0x1b8531[0xab5*-0x1+-0x1c4e+0x2703],_0x29541a=_0x1eb706+_0x4e09eb,_0x5317b9=_0x7259['WUGETI'][_0x29541a];
return!_0x5317b9?(_0x7259['wfzQIF']===undefined&&(_0x7259['wfzQIF']=!![]),_0x394bf9=_0x7259['PpzuNC'](_0x394bf9,_0x146233),_0x7259['WUGETI'][_0x29541a]=_0x394bf9):_0x394bf9=_0x5317b9,_0x394bf9;
}
function _0x2cc5(){
const _0x278ad0=['WRryWRL5wGJdL8k7ctW','WO7cPcRcOW','W6WBW7W/gKtdG8kckchdMCka','WR9mWRLO','jCo7n1jdEG','umoJESo8vXWrENy','WPu3W7FcKXtcKq','jmoQjKPxASkHD8kAWR0','dCknWRHx','DfBdI1emWODTW6RcIgpdVq','umoJDCoN','WRhcGCoR','W4FdPqm6uI/cNXuk','6iAA55wu5AsL5zUo5QcI5P+n5lQo5A2b5zYeWQ8C','gWFcMhmKW5hcGmkO','6iEl55sB5AwT5zQU5Qc+5P+I5Qo65B+25lUu5PsY5O6WW6Wh','W5VdJSoMstb/cSoaW6jbk8oKumoFW6/cI3eoW70','6iEO55Es5AsP5zQR5Qoi5P2G5lUN6ioJ5lQ556QX','aSofWRfHdtr1y8oHWQS','lguPW6m','WRi2pCkIDmoqW4u','dmoAW5tcQIDZDConWO0fW7/dQmkNBbVdHSoRW6bc','u09kp3VcRmkvWOZcU0NdKmkLtdZcKXSIW5ZdOG','keFdGmkoW7hdH8obWQm9W5W','i13dSSkmW6hdLSofWQm6W58','WPyUW7JcKH/cJJ9HwJiWW5LI','WRrovCoOW6CGWRVcG8kxW6m','dWqvFIFdT8oOW5FdTMJdHCk/sXZdIbW/W4xdTa','W4yVW7CZcCop','oIWtAG','WRuGnSkbDmodW4G','5zQt54U35Pwc5lUN5Qge5B2p5lIO5PsT5O6uW7NcRq','W4tdJSoLvsnSpa','WRZcGSoctW','WRysgs5b','W5XcsCk3u8oXWOuoW6S','gqGtv3dcP8oIBuq','fmk/EMm','6AkG6k6T566g6iAt55Eg5AEr5zIb5AYP5lUT5yMM5PAi6yEU','rfjti33cQ8kvWOdcT34','dCktWRHvW4e','yrmolCk3W4/cI8kTW5O','W7JdJCknWRGTW5bCaW','faNcIh0/W4dcQ8kKW7LzDq','f8kJpmkMpeTCmtuBWR9cWOpdSSo8rKhcJSoNuW','W5DusCkcqSopWOWmW6LgbCo3WRhdUv8vW6LcWR0EA3y','fr0Bq2hcHmoqyeldTG','W5VdISo4qI1M','W7ddMLtdLdtdNSoiWRdcL8kNr1TMrW','vuTjo0dcVa','W7DHbCk0uIThWPGp','WPi6W6xcTH7cHZ8','WQjJWP/cGXfpBu50W64+W4ddJa','WQuvmdbbd8kfsr/cOG','6iQP5Pwm5QgN6Ak6','WRpdSehdRZ/dMCk2W7dcLaJcLG','WOBcOddcPCoRWPS','W7udW6iNavpcQCo0uIhdHCkoW7JdMbXlgYa/W6rvW5K7W7a','e8k/CgBcRsddTxhdHSkafW','A8kohZlcMGRcI2RdQW','WQSYpCk6xmot','5Rc/5PYB5zQP54Qg6zY86kEe5y+/5BU1','W6hdGwRdKcG','q8oaWQT2','W7BdLhddMtxdK8oaWOy','nmkUdKxdKmkq','5QYE5z6g55wh5OUY5QgC6AcA','hmovW5JdOgVcNIddHCkMsq','WRxcLCoZWQVdM8o9W6a','5B635As15OQW6kkl','lmkKle3dK8kDmx7dRCkufW','zvFdO00SWOTRW4e','g8kkWQrs','WQbjvmoQW6CxWQ4','5PYa5zce5lU657UD5zIR54Q357Et5PYr5PEX6ysK5lMj6lwt','W5Xuu8kXu8ok','W6ays8kiWP5YWP/cOwS','WPqoWQZdI8k5khhdRZ4PW43cUcWdWQD/CmofBW','A8o9urxcKCokexBdImkvhSoU','vMfcamkzW6u','kSkUee7dHCkBjNZdOmkl','d8oloCkgp8oRW47cM8kAhCoJ','WReoW5a0WOqPCuhdGSkqW5f7gYfMWQtcGSozsCoTW4SqW4hdKG','WQxcJdVcIgpcH8kDWONcP8kKFuXZ','W7VcISkbrSoZ','W5JcI8kJWRDXmSkoBSkPW4y','W6PZjmkQDse','EHSFjSkZW7ZcJW','lSogpCkhl8kZ','eGpcJMyjW5hcG8k7W7rpvxKeEG','5ysh5yw3D8kerczlWPPi5AAT6lwI77YO5Pws5lQS5y6u6icm6kg05y2K55sI776I','WRy9kmk+','fmoapSkn','WQ9hq8oHW7aKWQJcICkfW794WR7dQmk4ua','W4juxmkYq8olWO4ZW7fCaW','W5JdOGuYsbVcJX0q','WORdHCohW7HIW6pcQW','hSopW4/dU2VcMJBdJCk+rfC','W4xcN8k5WQnRkW','EHSFjCkGW6VcUCkSW5bXW680WRGiDfjFW7WQ','kG7cJNm+W4m','W6VcISkAuW','W7ztWQ1VW4rOnGhcIG','55E15OUv5Asj5zI85Qky6AgR57MU5P+u','bSouW4xdVg0','WPNdMmogW7jYW6pcQ8kpiW','W5pcKCkrWRvHi8knESk/W7RcTSk9WPm','wmo9y8oTFaaMCf8wWQHoWOm','W67cM8kEv8oOcG3cILFdQmkzvwal','emk/za','WRZcHCoEq3xcISkjWPH9Amk1','iwO7W60','WPW2W6GRoa','W5jqtSkZsCodWPef','lmkUdvldImkzn1JdNmkgbSo1','ttVcHSoY','n24/W6nnWR/dTx7dPCkwW5VcMmk0W4O2lmo/DmoB','6zgV5OYgWP7cP+wLQEI2KE+8O+ADMUwqGEwkHCoxtCo2W70vW4qVW5lcSmo6WRbw5PYA5BYw5zoE6l2a56Ue6lY45O6W','W5JdUquV','cmoiWRf/gs1a','5Q+w5z+05OIL6koL','mIFdTeaSamoEW4/dQwekW50','k8k/fh4','W5xcI8k+WQTGfCkRBCkjW4/cPmkLWOS','WQDhtSoL','CSkwdt0','5QYZ5z2R5OID6kgi','wow4OEwoR8oh','h2JdGmkMW4BdKmoZu8k8W7BdPq','u09umwtcVCkvWOdcT34','wZ/cGSo/WPldVCoB','WQJcMmo3vwxcJmkUWQn+uCkXCh4','W6BdGg3dUspdKCobWPBcKCkSzv8','tL9oihZcRmkwWPJcRxu','hSorW4ZcLsH0t8oqWQOl','56wX5yIu5lMA6lwY','W6TMpSkTtW','WQPixmoR','t0TxnvVcRCkQWPW','W6aouCkoWP5j','5A+L5lIN5yUJ5l2i5OcN','W74oxSkn','WONdVWpdSW','mCkLbK0','fCoCWRzP','lc3dSf4','5AA95zI76l+n5ys45zks56sd6kw55yMr5lUZ6ioR5lII56Qe','e8opnCkhcCo3W5dcRq','WQlcLSoCqLlcNmkrWRm','WRhcNSo+WQVdMCk9W6JdUu09FG','WQS2i8kHECowW5tcNmkShg3dUq','5Awv5zID5QMF5PYQ55Ir5BYp5lUN5A2g5z6RW7fs','W5FdUGpdVW','WOFcOc3cSCo+WPtdMa','6i+/5yY755s25OIu5zcf55QS5zMz54MX5yIR6kcp','5AAh5zIt5AA26lEG','W7hdJwRdJY/dGCo+WPRcJmkM','hqOrw2dcH8ofCeddSe8','lIpdQG','W54RW6O/nmod','eaJcGMipW4JcJSkOW7K','W4JdUGtdP2GHgwq/Fq','zr8F','W7WEtmkb','W47dOHhdShGfkheJ','xmo1DSoR','dSkXz2u','gCoplmkd','hmkVe0xcRZ9LrmklnqOvW48IWPrwpaGtW6irWO1+Aq','W5qIW6S3mG','ugL8cCkBW6FcIXXgWQBcJeK','56YI5B266is955sl5AEK5zMc','W4BcScVdII0','fHpcN2y/W4tcVCkSW6fu','BwVcIG','W5jqtSkZ','5zU854QK55Qq5BYa5lUY5AYc5z+cjmkJ','W49qW6/cISo2y07cTq','WQxcHmo1tNlcJmkEWQjZD8kP','W61KEmkAxSoZW4hcMmkQ','xXetx2hcGSkS','W6Gks8ki','z8kBfYBcIYNcUwFdRCkO','WQRdSwRdTIldJSkHW63cLbtcJG8','5AwP55k25zI754Mw5Awj6lwL','W47dJSo4qZbQlCoqW5r0jCoJtSoyW7lcNMKE','WRPDWR1SqrJdK8k1ocZdKSkcW7G','5zMe54MN55MT5B6W5lQA6io65lIN56U8','hGpcN0iVW53cNCkHW7riy1KtFI/dI8koc3K','BLBdSa','WO/cVtFcSCoRWOddRJhcKhu','WQ0+kSk4z8oKW5NcL8kF','WPmJW6xcLa','W7D/nSkMwrvpWOiaW68','W7VdGhFdJc7dHSo9WOlcLSkT','wmkjWPhdI3mTtSoIWOaAW7ldVa','56A05yUm5lMQ6lAL','W4VdNSoWqcD5','W5KOW6hcKG','WRNcNSobWQZdLSo1','W73cNSkaD8o+dsFcLKJdPmk8sq','d8ofWQX9hbnqymobWQldVLNdOa','DgVcIxlcNmku','fWFcHNmyW4xcGCkO','W507W7aOnCoFWOhdVCo1ia','WQDIWPRcJq','W4xcM8kNWQH2mSknESk/W7RcTSk9WPm8gmkqsWyP','mCkLcvy','kIFdT1C0cq','WQPTWOJcGW','BqWDjCkG','sgL/hSkdW64','6zkt5OYvWRvI5Awj6lwL77Y/5PYO5zk65yMRW71AW7ZcHaa/vv3dKmoTkItMNlRLV7BLKQlOVPpNQiNOV5xMJii','5AsN5zQB6l+H5yEk55U75B6I5lQo6ioK5lIw56UV','ttpcGmo9WPldS8oB','WP7dSq5Jf0VdHmoMWRldQa','W7nfWPf9W55U','WR/dU3hdQcZdKCkW','W5yHW5CTiSo/WRddR8oQ','WQPJWQ/cLX9+t1jY','5As65zMo6l2w5yER55Qw5BYv5lIO6io/5lQV56Q5','W43dISoIrW','W5yHW5mWl8ohWRtdImoGo8og','dqFcMh0dW5q','Aq4Fl8k8W7VcVSk2W7DDW60IWR8','rdpcLSo3WP/dU8o9q8kRW5JdPXK','Bb8BkW','W7HfWOTtW4DNoaRcOCkyW5jM','5zQh54IH5AEV55cq5Aw76lAv','W57cJCkwWRv2j8kN','6is155wI5Asz5zIV5AsK6lAs','gmkIDMG','W69uwwWkrCo/bKpcRhJdJbdcL8kLWRNcImo+fLOYW6ddGCkQW47cGKxdJ8oqW4CJhW','5QYi5z6x5OUh6kkW','W61fWO92W4TLoG','WQ8KmCkkEa5LWPK','WRfxgITja8kL','5OUv6kcc5OQu5yUh','6Agf6k+B56+H5AYs5lUF5yUl5PAH6yEN','W7K6W43dLeGsANLmW6S3W5u','WRRcGSoUWQS','W6BcMmkOw8oQcW','WP4SW7FcMG','WQPvAmoXW6WAWRpcGSke','h8oqW7pcIdr2CSoo','CCkahZNcMHFcHxRdPG','iIykA0RcHJ7dJbZcPaXoymo3W5ndEXCo','5yEC5ywUB8ojr8kOW4nNWQFLP7pOTP/VV6pMLzJKUA/LJQ3OGRdOOkdLJAhNLOdVV4a','pmkmrNb+','b8obW4pdPgS','gCkAWQDwW5ldN8kC','ncOiALNcNWG','nMCMW69A','WReBeHfqc8kJxa','tu9un33cSa','kSkUee7dHCkBjG','z8k5mg1YqSkpwq','5Awx5zU05OUQ5yQg','W5rqsCk3','q8oeWQHH','W4ZdSWmnrXdcJX8GtCkAWRivWQtdMW4+WOLE','5Q6I5z2s5AsH5zQ8','WQLiWR1MxqJdLmkVhWddKmkuW7/dUeDAbZO4','zxJcIhBcPW','W5VdPH4AqHBcKWGD','WQtcLSoc','fqSwq0lcNSo3Cq','bSkuWRntW4hdR8kaEHO','W5hcVtBdIa','juFdNCksW6ddTCoJWQCSW6FcOsJdQKmSW7Kv','W7RMR6ZLNzJOHB3NLkZLPilLMRC','p8o8bfnyz8kTwmkr','BqygoCkMW6ZcUCkGW5Xg','WRHcWR1WArxdQ8k/lI3dN8ke','zSkccJq','l+s7SEwjM+AjVUIIMEs7NCoFyEITTUwiLoAsIEs+VoIUNoEBT+w+KUs4IoAuQos4Jmo1','W5HbW7dcGmo5zNddOW','5As65zMo5QUK5P2U55Qw5BYv5lIO6io/5lQV56Q5','W4ZdSXK+vb3cKH49qCkuWQefWRFdGbuNWPW','WRmGoSkWyCoKW5NcL8kF','lmkxeYu','WRzmWR0','ChNcNUAOUoAEQUwyJUwYSEAuSEMfJUAuI+AuJa','W77dGmkgfJxdNSkZWPfqtSk8yq','u09kpgJcU8kJ','W7FdKCklWRe','WP3dHCoLW7LWW6xcRCkfjSklta','vM1/hCkyW6S','WQlcMmog','hqFcN3C','kCkVf3RcOZ1Y','WRJdTMpdOcJdJG','W4FcHmkgWRGPWQ/dSCoOAmknxCoOws7dVtT2n8o9vSow','d8ofWQX9hazxz8oWWPddUfddH8krhcDo','W55bW7FcHa','WQhcM8kDua','g8okW5pcLa','W4/dTWm6','FJmjzG','nteiA0O','WOhdVWDLe33dQCoPWQi','jEE0MEAFL+wqS+EMI8oh','5P+W5OU95yI15AEr5zQZ5OQS5yMk55Ia5zIf54I9','AreofCkMW7dcTCkQW5PaW6SZ','lhGjW6vtWQ4','mtddSeqLj8odW4BdNfmhW5SF','5AEI5zII6l+r5ywt5zgf56si6kEc5yUA5lQy6io15lMa56Ur','qcNcTmo6WP/dUW','5Q+95zY65OIW6kkn','aGaFx2pcKSoxEf/dVG','5lIm5yUJ5BwJ5ykP5QYt','5zMx54US55M45B2Z5lMp5A2t5z2XWO/cOa','W7LjWPnUW490','ruTomq','ESoAhJu+h8oPCxaSW7ddPa','lmkmxwu','WR1FWQHSEX3dQmkUca','mw4IW7XtWQRdKM7dL8kJW47cGW','6i2B5y2ce38f5QIp5P+V5zM55Bkd5PEZ6yEuW5FMIlFOOOhLPR3OTy0','WQNcHCodshi','WR3dPNhdJYddNCkYW6hcTXpcNbC','WRyGhmkKE8ozW4NcL8kB','WR5vWRLkqbJdOG','5Asp5zI15Awr6lsh776+','WRiYpG','WOmJW77cGqq','omkywMW','rt/cNmo0WOFdTG','nvFdHmksW6xdKmo0WOmLW5G','6iAI55EC5Aw+5zU65Qc85PYs5lQQ6iol5lIg56ID','AwtcNhy','c8kJDKtcTthdLh3dUCkmhMy','bSkqWRrrW4BdJmk/FrvSwa','v3LZp8kyW6RcMXXKWONcMuWU','WQhdHCobhmkOqt/cGKJdPSkzwg8Cm1K','serCpW','nciozq','WRepbsO','W5KYW6lcKq','pmkVe0dcOZj+vmkjoamBW5KMWP5EkqG','hbtcMxK4','WOxdUqjRbh7dSCoZWQK','W5NdTXK/sre','W7tdQxxdOq','kv3dGW','WRZcNSoZWQtdJSodW7ZdOLO','W4ldTXNdPgKMgNWLDG','gmowmCkrl8oXW6/cSCknea','eColnSkfl8oQ','W4xcM8kNWQTLjCk7tSkXW4i','W7tdJCkkWQCpW51nga','hmocna','W6BcHSkpvCoJpIRcL1pdVG','WR3dPNhdKIJdKCkLW6JcMG7cIIO2W75WW6ZdOmk7W4a','s3LLcCkcW7lcRXHIWQ8','jSo9oujdASkWEmkxWRWw','WQ02pSk9DmouW4u','WOJMOOJPO6G','W74ot8kfWOTcWOm','W7/cNSkDwG','W6GeAmkbWOvnWOpcM2Llxa','qg1Lga','lv3dNCkq','ACo/usBdTMSHwSkgeZmiW70','W69vWOXY','W6FdGghdUJtdNSojWOBcKmklCLDW','cSk1FN3cTdhdH33dUSkeegS','pIWEyqlcLb4','W6lcISkE','WQakbIDkdSkfrY/cUNy','dCowW4ZcIcnT','fmoak8klp8oN','W7JdKg3dMY/dMG','uK9unfNcQ8ksWPJcTMNdHmo2vqRcLa86W50','W5VdJSoMsInOpa','mG7cSxuWWQz+W4JcVW','galcJ0u/W5lcUCkSW6zx','uv9joa','yHegja','haaCv2hcNW','iIpdRve','W4FdISo7qXb+nCoq','DSkkcJNcMG','W5LFvmkIySoAWP8fW6q','5AEg5zMD5AEF6lEX','W5pdQH3dP3e0pwaBDgSe','W4jutCk6rSobWPK','hGpcHxm4W5hcMCkOW4fDAwqlsYhdMSkSgW','vMLWhCktW6/cJsPVWQNcMW','BCkwcIxcII7cUN/dT8kJ','5AsF5zIt5Asy6lsH77Yr','gSolnSkhkCoJW4JcRCk3eSoVf8kVW7xcSNFdG8km','WPiseYDqwW','aSkrWRfv','6is155wI5Asz5zIV5QcI5P6n55Mo5B6S5RgD5P20sCocW6ddRum9u+AwQos4Gt/cMa','eCobo8kdn8oNW7/cP8koa8oHeCk/','nJeFyq','iYZdIuiVbCoFW4NdJu4FW5Gz','ncFdQv8YfCo5W5/dM1qFW4yxW6FcR8k/W4b6hq','bmoDWQi/eJbc','WRX5WPlcPWvjqLrQW7CPW5C','dqpcHMyMW5hcMCkOW4vDCNG','WR/dU2ZdTtNdJ8kgW73cLrK','6iYh5y+NtCkLq+AQG+AEG+wANUwZIUAvGUMgR8ko5OQ36kog5A645OMg','f8k9CMRcVqddKMZdGSkw','5Q6Z5z+f55Ay5OUv5Qk96Aci','AdldT1C','W7RcN8kicG','C03dTvCvWOv2W4/cKa','gaqb','DSkZdfhdNa','WQ0FgcvqaG','CMVcLh3cUSkD','gCorWRz6msq','lItdLtFdU8oFW51VWQ7cNJdcIrvQW6HrW47cICobW43dNa','5Aw+5zQK5AEd6lA2','WRNcGmoMWQldN8oaW6tdUfe','WOxdVaC+qq','b8kAWRLDW4FdLa','W4BdQXtdHgG3hwq4FG','bmosW4xdPhS','q0TjnwFcUCkRWPW','rsNcHSoYWOFdJCohsmkM','5AAV55kq5zQj54IC5Asx6lwzW5XB','bmoDWQr2hrbeDSo9','6i+W5y+K6iwE55Ep5AEt5zMn55Ao5OUs5zgh55IW5zIQ54In5yQP6kgk','WPiWW6pcMGm','tCoSFmo8zYKDE38','o8oKmK9ewSk9wmkv','W7xOVB7LHB3NMkVLV6/cTq','W5tdOXNdThG','6isD55wZ5AEg5zIl5Qgg5P+z5lMx5PIG5PAP5lQj5OMj55Mt5B2sd8oa','WP3cTZFcTSo6','5zwo5zk/jG4','5Ash5zQ95OMQ5yQB','ktFdRua1fCo6W4VdJwG','W7TbWOT7','fa3cJ384W6pcLmkJW7y','W5hcSXBdIdVcKW','gSollmk2pSoVW4ZcPmkcb8oLn8k7W5lcSeddGmkhBuSbuW','WPVdI8ohW7jOW60','5lQw5yIr5Bs35ygn5QYA','W6hdGSkkWOCSW5vlba','W6ldL8kpWQaTW4C','p8kRe3C','mwO8W6D2WQ8','5zIW54Ml55Is5B635lMW6iox5lIu56MB','WRXPWPlcGXbpFvH3W70','u8oekmkhpa','oCkRfhm','d8oEW5tcNq','iguFW75qWQ/dK2JdS8kmW5VcHSk6','5B2Z5AwR5OUl6koC','zgVcJNG','5Ror5P2S5zQm54M36zYv6kw25y2s5BIA','W7dMOztPO5y','WQtcJmo0WQ7dS8o0','W61MEmoHiCkcWPBcK8k+ouRdQCo1','W6tdL8khWRGR','5P6W5zc/5lI957Is5zUz54UL57EC5PYW5PE46yE95lMT6lsq77+C6z6k6kA1','tx9xemkBW6m','omkFrMb+s8otF1G','m1pdM8kkW7hdVSo+WQyS','W5/cNSkEWQq/WRNcK8kNe8kizCo4','5lIJ5OU/5A6I5lMO5yMs5AAV6lAB54Qq5Ooe5yww6zAB','tMn4fW','5lMH5OMA5A6h5lUb5yIs5AAn6lEC54QI5Og45yEZ6zsY','pcyuy0ZcMG','W51utSkLrSofWPK','xSo9mW','W6Kfw8kAWR1iWPlcPW','WOZdKSoDW7HMW63cUG','gmoapmkrdmoRW4JcOa','WR/cMmoZWRxdJ8oKW5xdRu0W','gCoDWRv1eti','pSk4fxNcSa','5BYH5AEH6iEq55wH5AwE5zIM','jSo6ju4','twfWhSksW5BcNG1+','dSogpCkhl8oDW53cRmkhlmoHdmk7','WQ4paJjrhSkbsrJcOq','m1pdH8kvW43dLW','W4ddHCo/uG','WQ02l8k1u8oEW4ZcNmkVbhFdSG','WPxMQjdMNylLK5VNP5FcHW','WPOJW6e','WRTksCo8','5lQR5yUI5BAi5ygy5Q2A','W6pdHSkEWRSQW4bQbuX5W4zwW7ldMG7dLJpdImkZ','p8oIn0fttSk2wCkdWQea','WQjPWPlcHqLc','W45bW6ZcKCoI','WOxdMCoDW7DZW5pcPSkOja','WOJdTrDT','jSkcxG','WPxKU5VLIklMIOlOO5VKUkOXWQBORQVLI7NMKBdKVOZORQBNMPNLVP3KUkhMLP/KUzXa','kSkcrM9usCoxrLKjW7JdMxBdK8kzBYW','BHiajCkG','6iAS55wZ5AEo5zUo5AYq5lQA5yIl5l2l5Oow','WQGufs5rdSk0wW','tg1I','gSkXz2W','dmk1y2lcQItdOg3dImkXbxddR2FcJmoZC8kFW4q','5BYP5AAr5PAg5AEe5AAK5zMG','W5xdQHhdS3K8o1yYE3W','gmk8FglcQG','W7HGomkS','W6LNECoJlCkoW6ZcMmkOdvxdQa','W7VcISkDwCopcG','WQVcKSofCwhcHCkuWRjrASkZAgddP3NdR2pdJa','bCock8kA','WRNdMCoCb8kZiaBcLKldL8kT','W7RdMMFdMwhdNCoE','WOpdMCorW4zMW7tcTW','zgxcRxhcUSkCWPysW7tcIrdcGqPY','WQtcImoQWRxdLSoXW7hdQwK5CIm','qSkzWPtcPcBdN0ddJSkxqeRdPSkR','W68qbIu','W55qumkZDCoxWPaf','u8kaD8omDCkTWPldPSomeSoWcSo1W5lcVNhdMCkmEq0sqxlcNW','W6P3oSkXucrAWPmHW7eMr8kWfa7cNa','mSoUiKC','56YK5BY15AAs5zUV','W7P9bmk0xHfpWOud','uKvija','fqpcHxe+W5G','e8k1yh7cUtFdLG','5OMo6kcw5OUI5yIm','W7PsWO11W5G','iKRdHmkrW7BdH8oI','WPRdJ8ohW7jxW7pcI8kNkmkmxa','5QU+5PYS5zQW5Bkt5PwL6yw45Pwa5PAX','ebxcR384W5xcJSk5W7PoFW','W4pcM8k6WRDOj8kQASkjW5FcP8kR','W4uMW6S0jq','za0Bk8kMW4ZcK8k3W5e','W5pdOdZdUgOWo0yQzNO','W7SzvSkDWO9NWO/cO21RtLxcTq','cCorWRfW','W5HpW6ZcJSoiAxJdSq','5AY755Ir5B6c','dqNcUgi4W5NcG8kQ'];
_0x2cc5=function(){
return _0x278ad0;
}
;
return _0x2cc5();
}