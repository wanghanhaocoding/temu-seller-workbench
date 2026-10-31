/**
 * 任务注册总入口 —— 所有任务定义的唯一注册点
 *
 * 为什么要有这个文件：注册是**导入副作用**。如果让 api-server 与校验脚本各自
 * 维护一份导入清单，新增任务时漏掉任何一处就会出现「后端有、校验没有」的偏差
 * （实际踩过：新增 closeJit 后 verify-docs 的任务总数少 1）。
 *
 * 约定（G34-D6 结构性收口）：新增任务 = 新增一个 `server/<name>-task.mjs`
 * （或 `server/<name>-tasks.mjs`）文件，**不需要改本文件**。
 * 这里按文件名排序做目录扫描并逐个 `await import()`，因此多个任务并发新增时
 * 不会再对同一个注册文件产生写冲突。唯一例外是 `task-catalog.mjs`（占位任务），
 * 它必须**最后**加载 —— 已接入的任务模块先注册，占位才不会被误覆盖。
 */

import fs from 'node:fs';

const DIR = new URL('.', import.meta.url);
// 匹配 `*-task.mjs` / `*-tasks.mjs`（如 offline-task.mjs、price-tasks.mjs），
// 排除本文件自身；排序保证注册顺序确定（不依赖 readdir 的返回顺序）。
const taskModules = fs.readdirSync(DIR)
  .filter((f) => /-tasks?\.mjs$/.test(f) && f !== 'tasks-all.mjs')
  .sort();

for (const f of taskModules) {
  await import(new URL(f, DIR).href);
}

// 未接入任务的占位（必须在最后）
await import('./task-catalog.mjs');
