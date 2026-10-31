/**
 * Electron 预加载脚本：只暴露一个**静态**值，不做任何能力转发。
 *
 * 【为什么这里写的是 CommonJS 的 require 而不是 ESM import】
 * 主进程用 `sandbox: true`（安全边界要求）。Electron 的沙箱渲染进程里，preload 是被
 * 当作 CommonJS 求值的（实测 Electron 45：`.mjs` 里写 `import` 会报
 * `Cannot use import statement outside a module`，走 preload-error；
 * 写 `require('electron')` 正常）。文件名保持 `preload.mjs`（任务约定），
 * 内容是 CJS 形态 —— 这是 Electron 的沙箱约束，不是风格选择。
 *
 * 【暴露面刻意极小】
 *   window.__DESKTOP__ = { shell: 'electron' }   // 常量，只用来让渲染层知道"我在桌面壳里"
 * 不暴露 process / fs / path / ipcRenderer / require / shell.openExternal 等任何东西：
 * 渲染层访问本地后端只有一条链路 —— HTTP + X-API-Token（src/api/http.js）。
 */

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('__DESKTOP__', { shell: 'electron' });
