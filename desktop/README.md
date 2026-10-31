# desktop/ —— Electron 桌面壳

把已经跑通的 Web 版（同一个 vite 渲染层 + 同一个本地后端）套一层桌面窗口。
**这是壳，不是第二份 UI**：桌面壳不复制任何 `src/` 文件。

---

## 1. 启动方式

```bash
npm install                 # 首次（含 devDependency electron@^45.1.0）

# 一条命令起全套：后端 8787 + vite 5173 + 可见桌面窗口
npm run desktop:dev

# 或者分开起：先 npm run dev:all，再只开壳
npm run desktop
```

| 脚本 | 作用 |
|---|---|
| `npm run desktop:dev` | `concurrently` 同时起 api + vite + 可见 Electron 窗口（日常开发用这个） |
| `npm run desktop` | 只起 Electron 壳（前置条件：api 8787 与 vite 5173 已在跑） |
| `npm run desktop:smoke` | 非交互冒烟：等端口就绪 → 起隐藏窗口 → 内置断言 → 退出码 + 单行输出 + 截图 |
| `npm run desktop:e2e` | 同上，但把控制权交给 `desktop/smoke/dryrun-e2e.mjs`（由 TASK-010 提供）。模块缺失时打印 `[desktop-smoke] SKIP e2e 模块缺失（TASK-010 未落地）` 并以 `app.exit(2)` 退出；因为外层是 `concurrently -s first`，整个 npm 脚本会以非 0 码结束 |

渲染层地址在运行时解析，默认 `http://localhost:5173`：

```bash
DESKTOP_RENDERER_URL=http://127.0.0.1:4173 npm run desktop   # 配合 npm run build && npm run preview
```

`npm run desktop:smoke` 成功时 stdout 里会有这么一行（token 不回显原文，只有 ok 位）：

```
[desktop-smoke] OK renderer=http://localhost:5173 title=… logo=Temu Seller Workbench tasks=17 token=ok electron=45.1.0
```

截图落在 `data/evidence/desktop-smoke.png`（写盘前 `fs.mkdirSync(..., { recursive: true })`）。

---

## 2. 渲染层复用（同一份 src/，没有 fork）

| 复用对象 | 说明 |
|---|---|
| `index.html` | 壳加载的就是工作区根目录这一个入口 HTML，没有 `desktop/index.html` |
| `src/` | 没有 `desktop/src/`；`.app-logo` 文案来自 `src/App.vue`，任务 tab 来自 `src/views/temu/mall/index.vue` |
| 路由 | 仍是 `src/router/index.js` 的 `createWebHistory()`，所以必须由 HTTP 服务承载 |
| 接口层 | 仍是 `src/api/http.js`：`GET /api/handshake` 换 token → 请求头带 `X-API-Token`，401 清缓存重握手 |

**为什么不用 `file://` 加载 `index.html`**：`createWebHistory` 在 `file://` 下没有可用的 history/base，浏览器发出的 Origin 是 `null`，会同时撞上后端 CORS 白名单 —— 要么给 `ALLOWED_ORIGINS` 加一项，要么前端关 `webSecurity`，两条都被安全边界禁止。所以壳加载的必须是一个 HTTP origin。

`desktop/preload.mjs` 是**沙箱内的 CommonJS 形态**（文件扩展名保持 `.mjs`）：Electron 在 `sandbox: true` 时把 preload 当 CommonJS 求值，写 `import` 会报 `Cannot use import statement outside a module`。它只暴露一个常量 `window.__DESKTOP__ = { shell: 'electron' }`，不暴露 `process` / `fs` / `ipcRenderer` / `require`。

---

## 3. 安全边界（一条都没放宽）

| 边界 | 现状 |
|---|---|
| 后端绑定 | 仍是 `server/api-server.mjs` 的 `HOST ?? '127.0.0.1'`，**未改**为 `0.0.0.0` |
| 鉴权 | 仍是 `X-API-Token`（`data/api-token.txt`，0o600），壳没有旁路 |
| CORS 白名单 | 仍是**恰四条**：`localhost:5173` / `127.0.0.1:5173` / `localhost:4173` / `127.0.0.1:4173` |
| 新增白名单项 | **0 项**。壳的默认渲染地址 `http://localhost:5173` 与备用 `http://127.0.0.1:4173` 本来就在上面四条之内，所以不需要动 `ALLOWED_ORIGINS` |
| BrowserWindow | `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；**没有** `webSecurity: false`（那会直接抹掉 CORS 白名单保护） |
| 渲染层↔壳通道 | 只有 `window.__DESKTOP__`（常量）；数据一律走 HTTP + token |

`server/api-server.mjs` 里对本壳的引用数为 0（`grep -c desktop server/api-server.mjs` = 0）——桌面壳是纯新增的旁挂层，不改协议、不改后端。

---

## 4. 打包 / 分发边界（本次明确不做）

**本次做到**：Electron 能加载同一份 vite 渲染层、能跑冒烟、有截图与退出码证据。

**本次明确不做**：

- 不引入 `electron-builder` / `@electron-forge`，不产出 `.exe` / `.dmg` / `.AppImage` 安装包；
- 不做代码签名（codesign / signtool）、不做公证（notarize）、不做自动更新（electron-updater）；
- 不把渲染层内联进包（仍依赖外部 HTTP 服务提供 `index.html`），因此**当前形态是"开发/自用壳"，不是可分发安装包**。

日后若要真正打包分发，需要额外做的两步（本次不做的确切理由在此）：

1. 渲染层要脱离 vite 服务：打进 `asar` 后用自定义协议（如 `app://`）或 `file://` 提供，此时 `src/router/index.js` 的 `createWebHistory` 必须换成 `createWebHashHistory`（或自建协议 handler）。
2. 后端 `ALLOWED_ORIGINS` 需要**新增恰好一个确切值**（例如 `app://temu-admin`），并同步更新 `docs/FEATURES-OUR-TOOL.md` 的访问控制段落与对应验证脚本 —— 白名单从四条变五条是一次安全边界变更，必须显式登记理由，不能顺手加。

---

## 5. 文件清单

```
desktop/
├── main.mjs            主进程：RENDERER_URL 解析 / createWindow / 加载重试 / 冒烟分发
├── preload.mjs         contextBridge 静态暴露 window.__DESKTOP__（沙箱 CJS 形态）
├── smoke/
│   └── run.mjs         等端口 → spawn electron → 透传退出码（--e2e 时 DESKTOP_SMOKE=e2e）
└── README.md           本文件
```

`desktop/smoke/dryrun-e2e.mjs`（`npm run desktop:e2e` 的执行体）由 TASK-010 提供，本目录留了分发点：模块缺失时 `main.mjs` 打印 `[desktop-smoke] SKIP e2e 模块缺失（TASK-010 未落地）` 并 `app.exit(2)`。
