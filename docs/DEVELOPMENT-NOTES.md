# 开发笔记

> 记录关键技术决策和踩过的坑，供后续维护参考。

---

## 一、为什么不用第三方采集插件

原方案：淘金出海采集助手（Chrome 扩展）

**问题**：
1. 必须逐个点进商品详情页才能采集（列表页不注入按钮）
2. 数据上报到 `taojinchuhai.com`，需要会员
3. 会员到期即失效

**我们的方案**：直接读 Temu 商城页面的 `window.rawData.store.goodsList`，一次拿 40 条。

---

## 二、登录为什么不用密码

Temu 卖家后台是**双站换票**机制：

```
中国站 seller.kuajingmaihuo.com  （需账号密码登录）
  ↓ obtainCode → code
国际站 agentseller.temu.com
  ↓ loginByCode(code, targetUniqueId)
  → seller_temp cookie（24小时）
```

**只要有中国站登录态，就能反复换出国际站 cookie，全程不需要密码。**

中国站登录态存在 Chromium profile 的 cookie 里，从磁盘解密即可。

### 坑 1：换票请求不能带国际站 cookie

第一次试的时候带了 `seller_temp`，返回：

```
{"success":false,"errorCode":3000000,"errorMsg":"Authorization login exception, please retry"}
```

**必须用干净的请求**（源码里的 `withNoLogin()`）。

### 坑 2：obtainCode 需要 redirectUrl

不带参数报「参数不能为空」，实际需要：

```js
{ redirectUrl: 'https://agentseller.temu.com/main/authentication' }
```

### 坑 3：Chrome 130+ cookie 明文前有 32 字节

解密后的明文前 32 字节是 `SHA256(host_key)`，必须剥离：

```js
if (plain.length > 32) plain = plain.subarray(32);
```

### 坑 4：中国站 IPv6 会超时

```js
dns.setDefaultResultOrder('ipv4first');
```

---

## 三、反混淆方法

`app.asar` 里的 JS 是 obfuscator.io 混淆的（RC4 + 数组轮转）。

**解出来的关键结构**：

```js
function _0x5d84() { const _0x5e292a = [...]; _0x5d84 = function(){return _0x5e292a;}; return _0x5d84(); }
function _0xcff4(idx, key) { ... }              // 解码函数
(function(_0x...,_0x...){ ... }(_0x5d84, 0x...))  // 数组旋转 IIFE
```

**提取步骤**：

1. 抓 `function _0x5d84(` 到 `_0x5d84=function(){return _0x5e292a;};` 再补 `;return _0x5d84();}`
2. 抓 `function _0xcff4(` 到匹配的 `}`（字符串感知的括号匹配）
3. 抓 IIFE：从 `(function(_0x` 开始做括号平衡
4. 在 vm 沙箱里执行这三段
5. 批量替换 `_0xXXXX(0xNNN, 'key')` 调用为解码结果

**关键点**：
- 数组函数末尾必须有 `return _0x5d84();`
- 括号匹配必须跳过字符串内的括号
- 别名可能多层（`_0x2db86c` → `_0x486e72` → `_0x5e6d`）

完整实现见 `docs/research/app-extract/`（已生成 `.full.js`）。

---

## 四、发布为什么卡住

### 校验器是单层递进的

每修一个就暴露下一个，共 11 层：

```
① Level 10 Category ID              → cat1Id..cat10Id + lastCatId
② Warehouse & Supply Chain Ext Attr → productWhExtAttrReq
③ Product Attribute                 → productPropertyReqs（不是 productPropertyList）
④ Background Color                  → textModuleDetails.backgroundColor
⑤ Font Color / Font Size            → 同上
⑥ Product SKU barcode               → productSkuWhExtAttrReq.productSkuBarCodeReqs
⑦ Commodity SKU WH Ext Attr         → 字段名必须是 productSkuWhExtAttrReq
⑧ Main Sales Specification List     → mainProductSkuSpecReqs
⑨ 商品名必须英文
⑩ 主销售属性不合法                   ← 卡在这
```

### 根因：类目没有销售规格

```
catId 12253（门口地垫）
17 个属性，全部 isSale=false, isSku=false
→ 没有任何属性可以作销售规格
```

但接口强制要 `mainProductSkuSpecReqs` 非空。

**源商品自己也没有**：
```json
{
  "productSpecPropertyVOS": [],
  "mainParentSpecIds": [],
  "productSkcSpecList": [{ "parentSpecId": 0, "specId": 0, "specName": "" }],
  "sizeTemplateId": null
}
```

尺码只在 SKU 层（`productSkuSpecList`，parentSpecId=3001）。

**扫了 250 个商品，全部如此。**

### 官方软件为什么能发

它需要一个 `templateProductId` 指向**有非空 `productSkcSpecList` 的模板商品**。你的店铺里没有。

---

## 五、采集为什么不能翻页

### 试过的方法

| 方法 | 结果 |
|---|---|
| `window.scrollTo(0, document.body.scrollHeight)` | 无请求触发 |
| 分段滚动（每次 500px） | 无请求触发 |
| 点击「查看更多」 | 有请求，但 `goodsList` 不追加 |
| 直接 POST `/api/poppy/v1/search` | `{"intercepted": true}` |

### 根因

- 频道页**固定 40-60 条**，页面底部没有「加载更多」按钮
- `store.hasMore: true` 是遗留字段，不反映实际情况
- 搜索 API 需要签名（`anti-content` 类似机制）

### 结论

每个频道 40-60 条，3 个频道合计约 140 条唯一商品。**这是上限。**

---

## 六、限流的真实情况

### 触发条件

短时间内（几分钟）连续导航 5-7 个搜索页。

### 表现

```js
{
  pageSn: 10009,        // 异常值（正常是 10125 之类）
  goodsList: [],
  isRobot: false,       // 注意：不是机器人判定
  banned: false
}
```

**首页正常，只有搜索页失效。** 是搜索接口级别的限流。

### 恢复

等待 1-2 小时。无法绕过。

### 保护机制

`server/throttle.mjs`：

```js
minIntervalMs: 3 分钟
perHour: 6
perDay: 30
banCooldownMs: 30 分钟
```

---

## 七、销量字段的坑

Temu 返回的 `salesNum` 格式多样：

```
"184"     → 184
"30K+"    → 30000
"100K+"   → 100000
"1M+"     → 1000000
```

直接 `parseInt` 会得到 `30`、`100`，**差 1000 倍**。

`server/num.mjs` 的 `parseSales()` 处理这个。

### 价格单位

`priceInfo.price` 是整数，单位是**分**。

```
11344 → $113.44
```

---

## 八、状态与恢复

### 检查系统状态

```bash
# 后端
curl http://127.0.0.1:8787/api/collect/stats

# 卖家后台登录态
npm run cli login
```

### 常见故障

| 现象 | 原因 | 解决 |
|---|---|---|
| `Invalid Login State` | 国际站 cookie 过期 | 重启 API 服务（会自动换票） |
| `登录过期，请重新登录` | 中国站 cookie 过期 | 浏览器重新登录 `seller.kuajingmaihuo.com` |
| `pageSn: 10009` | 搜索限流 | 等 1-2 小时 |
| `采集受限：距离上次...` | 本地限流保护 | 等待或 `POST /api/collect/throttle/clear` |
| 前端页面空白 | 组件渲染错误 | 检查浏览器控制台，通常是 antd 组件属性问题 |

### 重启服务

```bash
# 后端
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'api-server' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
node server/api-server.mjs

# 前端
npx vite --port 5199
```

---

## 九、待突破清单

| # | 问题 | 建议方案 |
|---|---|---|
| 1 | 商品发布卡主销售属性 | 页面自动化（CDP 点按钮） |
| 2 | 库存字段名未知 | 抓真实请求 |
| 3 | 翻页需签名 | 放弃，接受 140 条上限 |
| 4 | 中国站登录态 7 天过期 | 需要手动重新登录（无解） |

### 抓真实请求的具体做法

```bash
# 1. 关闭 Temu 客户端
# 2. 用同一 profile 启动可调试 Chromium
chrome.exe \
  --user-data-dir="C:\Users\<user>\.temu-manage-client\userData\634418231468795" \
  --remote-debugging-port=9222

# 3. 页面上手工操作（发布/改库存）
# 4. 抓 Network 里对应请求的 payload
```
