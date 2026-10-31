const _0x1f82b8=_0xc32b;
(function(_0xb1d9f6,_0x53e794){
const _0x466b0e={
_0x73952a:0x1fa,_0x848284:0x20a,_0x4d0391:'mIhb',_0x33c838:0x224,_0x5a9af2:'2Pt0',_0x2375a5:'XNus',_0x251dbf:'X5qT',_0x366151:'Z7n1',_0x4963b9:'[f!b',_0x312f07:0x1e7,_0x1fc699:'OxrW'
}
,_0x9041d4=_0xc32b,_0x18d9ad=_0xb1d9f6();
while(!![]){
try{
const _0x46f604=parseInt("15KfcWUN")/(-0xa0*-0x16+-0x3*-0xce6+-0xf*0x37f)*(parseInt("166516ffOlAl")/(-0x14a3+0x1ea1+-0x9fc))+-parseInt("4995363yHFGUJ")/(0x239+0x164d*0x1+0xfb*-0x19)+-parseInt("26692eNVjpR")/(0x18e5*-0x1+0x5*-0x6ad+0x3a4a)*(parseInt("145lkBust")/(0x159b+0x71d*-0x1+-0x5*0x2e5))+-parseInt("6971640EBHzMn")/(0x1e94+0x1eae+0x4*-0xf4f)+parseInt("1520407yChUbo")/(0xd51+0x157a+0x64*-0x59)+-parseInt("13358328PdQgpt")/(0xbd+-0x2*0x805+-0x311*-0x5)+parseInt("1620OtSDul")/(0x1a0a+0x94*-0x3b+-0x1*-0x81b)*(parseInt("226410ytfMql")/(0x2*0x641+0x2*0x79a+0x2e*-0x9a));
if(_0x46f604===_0x53e794)break;
else _0x18d9ad['push'](_0x18d9ad['shift']());
}
catch(_0x38a1d2){
_0x18d9ad['push'](_0x18d9ad['shift']());
}
}
}
(_0x461f,0x436f6*0x1+-0x13f136+0x1cb6ca));
const findChrome=require("chrome-finder"),fs=require("node:fs"),path=require("path"),ps=require("ee-core/ps"),{
logger
}
=require("../../utils/logger"),ProxyChain=require("proxy-chain"),{
getAvailablePort
}
=require("../../utils/network"),os=require("node:os"),{
stopBrowserProcesses
}
=require("../../utils/browser-process"),{
launchWithDiagnostics
}
=require("../../utils/puppeteer-launch");
let chromeLaunchQueue=Promise["resolve"]();
function runChromeLaunchExclusive(_0x3a5e70){
const _0x1cf93f={
_0x5bf5e4:0x1cf,_0x147f08:'AEW%'
}
,_0x185200=_0x1f82b8,_0x32ab9d=chromeLaunchQueue;
let _0x332070;
return chromeLaunchQueue=new Promise(_0x3c4446=>{
_0x332070=_0x3c4446;
}
),_0x32ab9d["catch"](()=>{
}
)["then"](_0x3a5e70)["finally"](_0x332070);
}
const browsersByProfile=new Map(),browserPromisesByProfile=new Map();
function getUserDataDir(_0x40b8b2){
const _0x4f18e4={
_0x1a0853:0x1f0,_0x465d45:'mIhb',_0x1b94c5:'RBW!',_0x4a5e9b:0x1f1,_0x12235e:'KMPP'
}
,_0x45a081=_0x1f82b8;
return _0x40b8b2?path["resolve"](ps["getUserHomeHiddenAppDir"](),"./userData/"+_0x40b8b2):![];
}
function rememberBrowser(_0x2d573e,_0x2dfe55){
const _0x13aba7={
_0x3ac346:0x223,_0x179c79:'])G#'
}
,_0x4ae828={
_0x15fa13:'e^@c',_0xe18dce:0x1c9
}
,_0x34b7d9=_0x1f82b8;
if(!_0x2d573e)return _0x2dfe55;
return browsersByProfile["set"](_0x2d573e,_0x2dfe55),_0x2dfe55['on']("disconnected",()=>{
const _0x46db7d=_0x34b7d9;
browsersByProfile["get"](_0x2d573e)===_0x2dfe55&&browsersByProfile["delete"](_0x2d573e);
}
),_0x2dfe55;
}
function isProfileLockError(_0x929588){
const _0x691561=_0x1f82b8;
return/browser is already running for/i["test"](_0x929588?.["message"]||'');
}
async function launchTaojinBrowser(_0x414c24=![],_0x12c6e2=![]){
const _0x38722f={
_0xe31af0:0x1df,_0x33d789:'TjUU',_0x15b0c7:0x217,_0x571cfd:0x1ca,_0x1bde6d:'rIXO',_0x104d83:'KMPP',_0x30a9c3:0x218,_0xee1100:0x22d,_0x58492f:'TjUU',_0x590f55:'mIhb',_0x224bc8:0x22b,_0x42b976:'hzQb',_0x2c0583:0x1fc,_0x4e85bb:0x20c,_0xf78e97:'I[w$',_0x4f240f:0x21f,_0xdc8303:0x1f3,_0x49d024:'X5qT',_0x15d187:'8ZMH',_0x425132:0x229,_0xb14910:0x1eb,_0x3dd026:'y7IK',_0x4d3782:0x20c,_0x2915f4:'I[w$',_0x137a79:0x1ff,_0x222d13:0x1cb,_0x44f226:0x1ee,_0x5e351a:'CX3c',_0x2d235e:0x1ef
}
,_0x792d4f={
_0x56d790:0x1d6
}
,_0x23d5b3={
_0x38a216:'zIWp',_0x14d4d0:'Me4#',_0x38a8f6:'Me4#'
}
,_0x101542={
_0x2618f7:0x209
}
,_0x565d1d={
_0x136b12:0x1da,_0x55089e:0x22a
}
,_0x5ddefa={
_0x5df831:0x21b,_0x2ee3cc:'J0h2',_0x34a5bf:0x21a
}
,_0x5cff47=_0x1f82b8,_0x20e4d4=getUserDataDir(_0x12c6e2);
let _0x3fa540=![],_0x2d4e95=null;
const _0x331a4e=os["homedir"]();
let _0x340ea9=path["resolve"](_0x331a4e,".\\AppData\\Local\\Chromium\\Application\\chrome.exe");
logger["info"]("processChromePath",_0x340ea9);
if(fs["existsSync"](_0x340ea9))_0x2d4e95=_0x340ea9;
else{
_0x340ea9=![],_0x2d4e95=findChrome();
if(!_0x2d4e95){
const {
platform:_0x52d8f9
}
=process;
_0x52d8f9==="win32"&&(_0x2d4e95="C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
}
}
if(!_0x2d4e95)throw new Error("未安装chrome或者edge浏览器");
const _0x1658d4=require("puppeteer-extra"),_0x47dbd2=require("puppeteer-extra-plugin-stealth");
_0x1658d4["use"](_0x47dbd2());
const _0xbb7c1a=_0x20e4d4,_0x23fdc8=["--no-sandbox","--lang=zh-CN","--unsafely-disable-devtools-self-xss-warnings"];
_0x340ea9&&_0x12c6e2&&_0x23fdc8["push"]("--fingerprint="+_0x12c6e2);
let _0x9771c6=null;
const _0x232cdd=async()=>{
const _0x76a0ff=_0x5cff47;
if(!_0x9771c6)return;
const _0x4ba472=_0x9771c6;
_0x9771c6=null;
try{
await _0x4ba472["close"]();
}
catch(_0x46a96a){
logger["error"]("关闭puppeteer代理服务失败",_0x46a96a);
}
}
;
if(_0x414c24){
try{
await runChromeLaunchExclusive(async()=>{
const _0x448d2f=_0x5cff47;
_0x9771c6=new ProxyChain[("Server")]({
'port':await getAvailablePort(-0x3386+-0x54b3*0x2+-0x5f45*-0x4),'verbose':!![],'prepareRequestFunction':({
request:_0xf985ce
}
)=>{
const _0x551dcd=_0x448d2f;
return{
'upstreamProxyUrl':"socks5h://"+_0x414c24["user"]+':'+_0x414c24["pass"]+'@'+_0x414c24['ip']+':'+_0x414c24["port"]
}
;
}
}
),await _0x9771c6["listen"]();
}
);
}
catch(_0x41cdca){
await _0x232cdd();
throw _0x41cdca;
}
_0x23fdc8["push"]("--proxy-server=http://127.0.0.1:"+_0x9771c6["port"]),logger["info"]("puppeteer 开启代理","http://127.0.0.1:"+_0x9771c6["port"],'to',"socks5h://"+_0x414c24["user"]+':'+_0x414c24["pass"]+'@'+_0x414c24['ip']+':'+_0x414c24["port"]);
}
let _0x2f18b2;
try{
_0x2f18b2=await runChromeLaunchExclusive(async()=>{
const _0x14e720=_0x5cff47;
return logger["info"]("openBrowser launch",{
'executablePath':_0x2d4e95,'userDataDir':_0xbb7c1a,'transport':"pipe"
}
,ps["getDataDir"]()),launchWithDiagnostics(_0x1658d4,{
'executablePath':_0x2d4e95,'userDataDir':_0xbb7c1a,'headless':_0x3fa540,'args':_0x23fdc8,'pipe':!![],'ignoreDefaultArgs':["--enable-automation"],'defaultViewport':null
}
,logger);
}
);
}
catch(_0x186d98){
await _0x232cdd();
throw _0x186d98;
}
return _0x2f18b2['on']("disconnected",async()=>{
const _0x2b05ec=_0x5cff47;
logger["info"]("puppeteer 断开连接"),await _0x232cdd();
}
),logger["info"]("openBrowser connected",{
'userDataDir':_0x20e4d4,'pid':_0x2f18b2["process"]?.()?.["pid"]
}
),rememberBrowser(_0x20e4d4,_0x2f18b2);
}
class PuppeteerTaojinService{
static async["openBrowser"](_0x4e680a=![],_0x1bf4c4=![]){
const _0x4f9fc={
_0x50104c:0x1e6,_0x5b8304:0x22f,_0x209002:0x1d5,_0x592705:')tgY',_0x574a6b:'b#eg',_0x349d64:0x1d1
}
,_0x5b9402={
_0x1171b2:0x20b,_0x5dff39:0x232,_0x22282e:'brRt',_0x3074c6:0x235,_0x1b1f0c:0x211,_0x2c594b:'OCb9',_0x49000f:0x231,_0x1cc1a4:'ZFMf',_0x26b987:0x238,_0x3d949b:0x1fe,_0x69ad17:0x1f8,_0xa98739:'FCrs',_0x80f388:'TjUU'
}
,_0x1d317b=_0x1f82b8,_0x36b0be=getUserDataDir(_0x1bf4c4);
if(!_0x36b0be)return launchTaojinBrowser(_0x4e680a,_0x1bf4c4);
const _0x42af83=browsersByProfile["get"](_0x36b0be);
if(_0x42af83&&_0x42af83["connected"]!==![])return _0x42af83;
browsersByProfile["delete"](_0x36b0be);
const _0x164623=browserPromisesByProfile["get"](_0x36b0be);
if(_0x164623)return _0x164623;
const _0x1d7d2d=((async()=>{
const _0xf3d621=_0x1d317b,_0x18ad3f=Date["now"]();
try{
return await launchTaojinBrowser(_0x4e680a,_0x1bf4c4);
}
catch(_0x18745b){
if(!isProfileLockError(_0x18745b))throw _0x18745b;
if(process["platform"]!=="win32")throw _0x18745b;
let _0x2fef69;
try{
_0x2fef69=await stopBrowserProcesses(_0x36b0be,path["resolve"](ps["getUserHomeHiddenAppDir"](),"userData"),_0x18ad3f);
}
catch(_0x5c4284){
logger["error"]("清理占用用户目录的淘金浏览器失败",{
'userDataDir':_0x36b0be
}
,_0x5c4284,_0x18745b);
throw new Error("浏览器启动失败，自动恢复失败："+_0x5c4284["message"],{
'cause':_0x18745b
}
);
}
if(!_0x2fef69["length"]){
logger["error"]("浏览器启动失败，未发现启动前已存在的同目录进程",{
'userDataDir':_0x36b0be
}
,_0x18745b);
throw new Error("浏览器启动或自动化连接失败，未检测到占用该目录的旧浏览器进程",{
'cause':_0x18745b
}
);
}
return logger["info"]("已结束占用用户目录的淘金浏览器，重新启动",{
'userDataDir':_0x36b0be,'pids':_0x2fef69
}
),launchTaojinBrowser(_0x4e680a,_0x1bf4c4);
}
}
)());
browserPromisesByProfile["set"](_0x36b0be,_0x1d7d2d);
try{
return await _0x1d7d2d;
}
finally{
browserPromisesByProfile["get"](_0x36b0be)===_0x1d7d2d&&browserPromisesByProfile["delete"](_0x36b0be);
}
}
}
function _0x461f(){
const _0x243932=['uf5MWOuKW4FcQfdcVdGjWRNdUwhdTCkgWP0zy8khW5OfAgZcJmo5W7FcGCkOW63dGHZcPSo0W5FdQmkcW70pbmkSxCkuoCkkh1iLjfuedJ5uysvnW5e7W7W','WO7cKSkpmcWqW6yTFb4WD8oaW6BcKLJdHq','FSoXW7fYW5xdN2VdK2Ce','WRbrW5JcP1XTqgxcLMBcQ3fSwG','W5X/nmoIW4WiW4X7W4DAcbVdSSkZxW','yb/cT8kgW77dPae','DHXkWROKW5ZcVa','iHxcGexcIe7cSG','W4JdUuNcG8oDj8kWwmoQW5VcQuu','kwpcUCor','nNlcR8omnCo0nZbRwYtdGSk/W6vwWRhcL8oNewRcNW','W71rzSkQsfL9WOVcRuy','E1i8W7FcGSkpWQi','W43cNfiwAh7cT8krWOxcM8kj','mCkRuG','rKldISoemhizDw3dM0lcJa','zWJdLCoBW7hdGCkZW7xdJ14','W4JdUu3cHSkJzCkfESoqW5S','yr/cSa','aSoZWQXn','WQCKuryHFqFcMmo1WPNdPa','5Rw16kAM5zQ55zgc5yI95AAT6lEA77655PYf5y6c546E5zcL5yIo5yQ85BA75A2w5zY/55Mg5zgA55It5B+m6l6+56Iz','b8kHWPC2BCoVaG','xSoAaa','WOPfAWdcSYOK','DY3cV8oreSo0hczSx3K','c08inW','qvtdHb91W4RdTXldOmov5B+u5zcr5lUf55kD','pKLCWRW4W4/cQLdcRsDaWPhdPda','WPBcLmkuog8sWQP0l0bW','bWTyW70AW5RcQmojiaJdL8kWhCkPW5tcMSkrWQr4','WPFcHmkCWRRdNx0DAupdRHLJEa','5RwL6kEU5zMv5zk85yUt5OQU6isU5yIe5yYB6l635OYh5AE16lwx77+i5P6F5QcU5RAZ5yU75y2255Ez6k2B55UM5BY155M+5Pwz5Rwg6kwX5zIe6lY456Qa','hb8kWQjnWOZdTmoPtYhdMmkjha','pmkRW5L/W4xcVvBcPW','WOxcUrrfxmo7WO8G','wv3cJmkcBJOzlhJdS0hcLSknW5xdUWyRW4hcJmksW6DdW6VcSJxdTrBcJHNcVmkfzG','pmkOWQqSWPFdNgxcJWDhW65p','FWfuWRiIW4a','bfbZa8kqsSofWRGeWQaKba','q8owf0NcKmoJW6K','a8oOWQXr','bXJcG14MWORcOJldKmk9WQ5Zsa','W5hcHeSbDdtcJmkZWOBcH8kODX/cIKhdLSk0W5u','W5ysmmk/FG','WROXrXCpEq0','W5qIWOaqeSoG','pCoqW5xcISooWR/dPMO0WP/dU3S8lMNcLcOAWRy','W6RdIg1lW70bCcZcOuvFW4C','ssxdNCo1DCkU','bCkyWRFdUcvTtCkjoCoFW4xcRf8','pcBdHq','zLG9W7a','h8kpWQhdOZH0c8kegmo1W7hdLNCbW55mWRVdSSkzW63cISkHWPldL8kgWQqU','W5iupCoNp8kXzry0Ea','W6jjE8k0kqjBWRVcSuBdUmoFWPRcNWdcUJJdL2XzANtcNSkek8k6pLO','5Bw857MY5P2b5y2i55A655wh5OIP55QN5B6x55Q15REI6ywY5Rs46kwu5zQJ772B6yEa5PAo5zgd5yMJ','r8o3k0DDudvo','W7mhWPJdVqGOfW','za1uW6zK','mhrWWQ5SW4ZcLmo/WQ0zWRXzW4RdHSoBEcZdLmksW4/dRei7','WQddVv9yW6iRFZ3cO212W4WuW73cPWTovH7cPdrJW7xdRftdQMz/WPOHCtVcRSorWQtcMmomWOvjWPxdJtOHqWZcJ8kc','W6LABXxdG3mPiInJcMiq','WQKFpCoPC159WRBcTKK','W7VdKNS','Cf4HW6xcJ8keWR4','5ywj6zAdWQeyW6xdRmkAW4fknLZKU6NNKQdMN7ZLI6JLPl/OTli','suPsW6aE','p8kGqfK','W7xdNHG','aX7dM3BdIcbbvSksW5S4W5lcS1ldM8kHW5hcSG','W4NcTYJcLG','W4BcKtaumfFdVCkeFSkVbhpdSW','e8oLWQvAWQ7dHG','W61xAq','WOhdJx0','iSokW4/dImklW5ldPM0P','5RQP55cm5yYK55A655Ab5OMl55Mh5B2l55IX5RAV6yA85RsS6kwo5zQP5Asp6lAw','W5FdLCoiDs4mW7SKhK1pimkEWQi','W4jLimo3WPmtW5O','haFdJN0','WRG7rGW','xSoCfK4','W7VcQa7dUG','W5zDimkT','WQpcJhjjW7WiiZpcQHX5W60','pgFdP8obgmo0pwHOtq','W6inWOxdVae9bJJcOG','W7uhWPJdPG','vmotW7ZcOMq','sGlcSbNdS8oZWO3dMa','oGJcGKpcIvtcS2tdUqZcMmkck8kvoCkwjG','abtcHL8KWO7cPq7dKCkDWOfCsq','W6aIWOyZbmo3aLNcUXxdShPxW7ZdG8koWPpcSdpdPIeUWOe','DHziWROK','yhVcHmk0FY7cKmomWPKxo8kK','5RsJ6kAM5zUw5zc35yII5AwJ6lsl77YT6isl5yIw5OcO5AE/5AEU6lsw7760','W7W/W5SuvrW','5PY55A+T6ko/WRy+W5RcOe/cUoAjG+IaRmkAW7rQW7xMTRROPBxLMzK','hr7cMSkF','WO/dIXDC','kxFcUSoseSoYpsjQeZpcMSkOW7HzW7lcGSoOegJcKSoNwsvBW5zrg0aP','WP0+CCo+W4i+W5XTW4e','W5FdRsTavW','W4OwlLBdRtKpWR0MymoR','qINdMG','WPNcOtfmeSoFWRSaW487emoe','r8oDaLu','W5unBqhcRd0NWO4GACkuxSk7WOqCEHlcIMlcHcT7lCoNWPOlhNtcNaNdKSoVWQGuWRP0WRPtl1VcPXz4WOVdKG','qsNdGSoKzmkL','WRjzW5OTFMZdGmkzzZ7MLz7LV7xOVBBMJzi','FbxcOmkmWQJdTbC'];
_0x461f=function(){
return _0x243932;
}
;
return _0x461f();
}
function _0xc32b(_0x3ff102,_0x49e653){
_0x3ff102=_0x3ff102-(-0x337+0x656+-0x156);
const _0x19f0ed=_0x461f();
let _0x21fd48=_0x19f0ed[_0x3ff102];
if(_0xc32b['RKvbIc']===undefined){
var _0x5b44a7=function(_0x44d7fb){
const _0x1a3c7e='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=';
let _0x4c4cf9='',_0xa51199='';
for(let _0x4f787a=0xcd6+-0x1608+0x932,_0x60e21f,_0xfb4792,_0x35e49a=-0x649+-0x81*0x29+-0x1af2*-0x1;
_0xfb4792=_0x44d7fb['charAt'](_0x35e49a++);
~_0xfb4792&&(_0x60e21f=_0x4f787a%(0xe*0xa0+-0x1*-0x271+-0xb2d)?_0x60e21f*(-0x1f91+0xe6d+-0x2*-0x8b2)+_0xfb4792:_0xfb4792,_0x4f787a++%(0x2cc+-0x1ca*-0x2+-0x65c))?_0x4c4cf9+=String['fromCharCode'](-0x1f51+0x69*-0x19+-0x281*-0x11&_0x60e21f>>(-(-0x26*-0x64+0x29*-0x77+0x439)*_0x4f787a&-0xee9+0x12db*-0x1+0x361*0xa)):-0x2637+-0x471*0x1+0xa*0x444){
_0xfb4792=_0x1a3c7e['indexOf'](_0xfb4792);
}
for(let _0x4ba349=-0x1125+0xba1+0x584,_0x59d2c0=_0x4c4cf9['length'];
_0x4ba349<_0x59d2c0;
_0x4ba349++){
_0xa51199+='%'+('00'+_0x4c4cf9['charCodeAt'](_0x4ba349)['toString'](0x9*-0x449+0xb7f+0x1b22))['slice'](-(-0x218b*-0x1+0x1e5e+-0x85*0x7b));
}
return decodeURIComponent(_0xa51199);
}
;
const _0x1162f1=function(_0x2c0782,_0x3ef4b3){
let _0x423e86=[],_0x5ba849=0x178+0x1*-0x15fd+0x6d7*0x3,_0x44e212,_0x557eb4='';
_0x2c0782=_0x5b44a7(_0x2c0782);
let _0x33b5d4;
for(_0x33b5d4=0xe05*0x1+-0x20f2+0x12ed;
_0x33b5d4<0x19f7+-0x9*0x25b+-0x3c4;
_0x33b5d4++){
_0x423e86[_0x33b5d4]=_0x33b5d4;
}
for(_0x33b5d4=0xb*-0xe5+0x61f+-0x1c*-0x22;
_0x33b5d4<-0x1ea+-0x39d*-0x1+-0xb3;
_0x33b5d4++){
_0x5ba849=(_0x5ba849+_0x423e86[_0x33b5d4]+_0x3ef4b3['charCodeAt'](_0x33b5d4%_0x3ef4b3['length']))%(-0x78b*-0x3+-0x2230+0xc8f),_0x44e212=_0x423e86[_0x33b5d4],_0x423e86[_0x33b5d4]=_0x423e86[_0x5ba849],_0x423e86[_0x5ba849]=_0x44e212;
}
_0x33b5d4=0x2*0xac6+-0x93c+-0xc50,_0x5ba849=-0x1b3+-0x7*0x15d+0xb3e;
for(let _0x576e82=-0xa0*-0x16+-0x3*-0xce6+-0xe*0x3bf;
_0x576e82<_0x2c0782['length'];
_0x576e82++){
_0x33b5d4=(_0x33b5d4+(-0x14a3+0x1ea1+-0x9fd))%(0x239+0x164d*0x1+0xbc3*-0x2),_0x5ba849=(_0x5ba849+_0x423e86[_0x33b5d4])%(0x18e5*-0x1+0x5*-0x6ad+0x3b46),_0x44e212=_0x423e86[_0x33b5d4],_0x423e86[_0x33b5d4]=_0x423e86[_0x5ba849],_0x423e86[_0x5ba849]=_0x44e212,_0x557eb4+=String['fromCharCode'](_0x2c0782['charCodeAt'](_0x576e82)^_0x423e86[(_0x423e86[_0x33b5d4]+_0x423e86[_0x5ba849])%(0x159b+0x71d*-0x1+-0x2*0x6bf)]);
}
return _0x557eb4;
}
;
_0xc32b['ZxqOty']=_0x1162f1,_0xc32b['lPsMbl']={
}
,_0xc32b['RKvbIc']=!![];
}
const _0x49e8ff=_0x19f0ed[0x1e94+0x1eae+0x2*-0x1ea1],_0x3096a1=_0x3ff102+_0x49e8ff,_0x1c1d17=_0xc32b['lPsMbl'][_0x3096a1];
return!_0x1c1d17?(_0xc32b['sBaNup']===undefined&&(_0xc32b['sBaNup']=!![]),_0x21fd48=_0xc32b['ZxqOty'](_0x21fd48,_0x49e653),_0xc32b['lPsMbl'][_0x3096a1]=_0x21fd48):_0x21fd48=_0x1c1d17,_0x21fd48;
}
module["exports"]=PuppeteerTaojinService;