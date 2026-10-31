# 复刻成果汇报

> 日期：2026-10-24
> 状态：核心链路已跑通并实测验证

---

## 一、已完成

### 1.1 逆向分析（29 个源文件全部反混淆）

从 `Temu管理工具.exe`（Electron v2.4.32）的 `app.asar` 中提取并反混淆：

```
docs/research/app-extract/
├── *.js                    原始混淆代码（108 个文件）
└── *.deob.js               反混淆结果（29 个核心文件）
```

反混淆方法：定位字符串数组函数 + XOR/base64 解码函数 + 数组旋转 IIFE，在 vm 沙箱中求值后批量替换。

### 1.2 提取的接口清单

见 `docs/research/temu-seller-api.md`，含 40+ 个 Temu 官方接口。

### 1.3 登录机制还原并验证 ✅

见 `docs/research/login-mechanism.md`。

**核心发现：Temu 卖家后台是"双站换票"登录**

```
中国站 seller.kuajingmaihuo.com（需账号密码/扫码）
    ↓  POST /bg/quiet/api/auth/obtainCode
    ↓  body: { redirectUrl: "https://agentseller.temu.com/main/authentication" }
    ↓  返回 409 字节的 code
国际站 agentseller.temu.com
    ↓  POST /api/seller/auth/loginByCode
    ↓  body: { code, confirm: false, targetUniqueId }
    ↓  返回 Set-Cookie: seller_temp / sessionType / api_uid
完成，后续请求带这些 cookie
```

**关键约束**：换票请求**不能带任何国际站 cookie**，否则返回 `Authorization login exception`。

### 1.4 Cookie 解密实现 ✅

Windows Chromium cookie 解密链路：

```
Local State → os_crypt.encrypted_key (base64，前 5 字节 "DPAPI")
  → Windows DPAPI (当前用户)
  → AES-256 master key
Cookies 表 → encrypted_value (v10 前缀)
  → AES-256-GCM (nonce 12B | ciphertext | tag 16B)
  → 明文前 32 字节是 SHA256(host_key)，需剥离
  → 得到真实 cookie 值
```

### 1.5 端到端实测结果 ✅

```
[1/4] 读取 profile cookie
  ✅ 读取到 4 个域名
  ✅ 中国站 cookie 10 个

[2/4] 换票登录国际站
  ✅ 登录成功: Hearth Wares (634418231468795)

[3/4] 调用国际站 userInfo
  ✅ 返回账号信息 + 店铺列表

[4/4] 调用商品接口
  ✅ skc/pageQuery 返回 total: 23263 个商品
```

**真实返回样本：**

```json
{
  "total": 23263,
  "pageItems": [{
    "productId": 52752651513,
    "goodsId": 606726623485368,
    "productName": "【产品】圣诞节2D平面，开山器礼物铃铛世界充满欢乐图案门垫...",
    "productType": 1,
    "removeStatus": 0,
    "leafCat": { "catId": 12253, "catName": "门口地垫" },
    "categories": {
      "cat1": { "catName": "家居、厨房用品" },
      "cat2": { "catName": "家居装饰" },
      "cat3": { "catName": "门口地垫" }
    }
  }]
}
```

---

## 二、代码结构

```
server/
├── cookie-reader.mjs     cookie 解密（DPAPI + AES-256-GCM）
├── temu-client.mjs       Temu API 客户端（登录 + 业务接口）
├── test-e2e.mjs          端到端验证脚本
├── test-params.mjs       参数试探
└── test-skc.mjs          商品列表验证
```

### 可用接口

| 方法 | 说明 | 状态 |
|---|---|---|
| `login()` | 换票登录 | ✅ 已验证 |
| `chinaUserInfo()` | 中国站账号信息 | ✅ 已验证 |
| `userInfo()` | 国际站账号信息 | ✅ 已验证 |
| `productPage()` | 商品查询（需 productId） | ⚠️ 参数待补 |
| `skcPage()` | 商品列表 ⭐ | ✅ 已验证 |
| `draftAdd(catId)` | 创建草稿 | 未验证 |
| `draftSave(payload)` | 保存草稿 | 未验证 |
| `productAdd(payload)` | 发布商品 ⭐ | 未验证 |
| `compliancePage()` | 合规列表 | 未验证 |
| `complianceEdit()` | 修改合规 ⭐ | 未验证 |
| `updateStock()` | 修改库存 ⭐ | 未验证 |

---

## 三、踩坑记录

| 问题 | 原因 | 解法 |
|---|---|---|
| `obtainCode` 报"参数不能为空" | 缺 `redirectUrl` | 传 `https://agentseller.temu.com/main/authentication` |
| `loginByCode` 报 500 | 请求带了国际站旧 cookie | 换票前清空国际站 cookie |
| `loginByCode` 报 `Authorization login exception` | 同上，或带了 mallid header | 只带 Origin/Referer |
| cookie 解密出乱码 | 漏掉 32 字节 host_key 哈希前缀 | 解密后 `subarray(32)` |
| 中国站请求超时 | IPv6 优先解析 | `dns.setDefaultResultOrder('ipv4first')` |
| `product/query` 报 `Product ID cannot be empty` | 这个接口是按 ID 查详情 | 列表用 `skc/pageQuery` |
| cookie 文件 EBUSY | Chromium 正在使用 | 换未占用的 profile，或用 CDP 读 |

---

## 四、未完成 / 下一步

### 4.1 发布链路需要参数结构

`product/draft/add` → `draft/save` → `product/add` 三步已定位，但**每步的 body 结构还没拿到**。

下一步：反混淆 `product.deob.js` 里 `draftSave` / `productAdd` 的完整参数构造，或从真实发布请求中抓包。

### 4.2 合规 / 核价 / 库存的参数

同样需要每个接口的 body 结构。

### 4.3 采集模块（独立于登录）

Temu 前端列表页可直接读：

```js
window.rawData.store.goodsList    // 40 条/页，含 goodsId/title/pageAlt/thumbUrl/priceInfo/mallId
```

这部分**不需要登录卖家后台**，可以独立先做。

### 4.4 前端接管理界面

已搭好的 Vue 骨架（`src/views/temu/mall/`）需要接上真实 API。

---

## 五、风险提示

1. **Temu 接口是未公开 API**，批量调用可能触发风控，账号有被限制的风险
2. **cookie 有效期有限**（`seller_temp` 的 Max-Age 是 86400 秒 = 24 小时），需要自动刷新
3. **换票有频率限制风险**，不宜频繁调用
4. **接口可能随时变更**，需要长期维护

---

## 六、如何运行

```bash
cd "C:\Users\wanghanhao\Desktop\temu管理工具"
npm install better-sqlite3
node server/test-e2e.mjs
```

默认读取 `C:/Users/wanghanhao/.temu-manage-client/userData/7009`，可通过参数指定其他 profile：

```bash
node server/test-e2e.mjs "C:/path/to/profile" "634418231468795"
```
