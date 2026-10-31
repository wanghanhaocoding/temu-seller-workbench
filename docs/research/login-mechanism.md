# 登录机制（反混淆实证）

> 来源：`public/electron/api/temu/account.js` 反混淆后
> 置信度：✅ 源码直接可读

---

## 完整登录流程

```js
static async login(api, proxy = false, onProgress = () => {}) {

  // ── 第 1 步：读中国站账号信息 ──────────────────────────
  const chinaApi = new TemuAccountChinaSiteApi(api, proxy);
  onProgress('正在读取账号信息');
  const userInfo = await chinaApi.userinfo();

  // 从返回里掏出店铺 uniqueId
  const mall = userInfo.companyList[0].malInfoList[0];
  const targetUniqueId = mall.uniqueId;          // ← 店铺唯一 ID

  // ── 第 2 步：中国站换取登录码 ──────────────────────────
  onProgress('正在获取国际站授权');
  const code = await chinaApi.obtainCode();      // ← 一次性授权码

  // ── 第 3 步：用码换国际站 cookie ───────────────────────
  const req = TemuRequest.withAccount({})
    .withGlobalBaseUrl()
    .withNoLogin()
    .withNeedCookie();
  if (proxy) req.withProxy(proxy);

  onProgress('正在获取国际站登录状态');
  const res = await req.executeValidResponse('/api/seller/auth/loginByCode', {
    method: 'POST',
    body: JSON.stringify({
      code,                 // 中国站给的授权码
      confirm: [],
      targetUniqueId,       // 目标店铺
    }),
  });

  if (!res?._cookie) throw new Error('国际站未返回登录凭据');
  return res._cookie;       // ← 拿到国际站 cookie，后续所有请求用它
}
```

## 关键洞察

**Temu 卖家后台的登录是"两个站点之间换票"，不是账号密码直登。**

```
seller.kuajingmaihuo.com （中国站，带账号密码/扫码登录）
        ↓  obtainCode()  拿一次性 code
agentseller.temu.com （国际站）
        ↓  POST /api/seller/auth/loginByCode { code, targetUniqueId }
        返回 _cookie
```

### 这意味着

| 环节 | 需要什么 |
|---|---|
| 中国站已登录 | 账号密码 或 扫码 |
| 中国站 → 国际站换票 | 只需 code，**不需要密码** |
| 后续所有操作 | 只用返回的 `_cookie` |

**所以：只要中国站登录态在，就能自动换出国际站 cookie，全程不需要再输密码。**

### 中国站的登录接口

```
POST /bg/quiet/api/mms/login        账号密码登录
POST /bg/quiet/api/mms/key/login    key 登录
GET  /bg/quiet/api/auth/obtainCode  获取授权码 ⭐
GET  /bg/quiet/api/mms/userInfo     用户信息（含店铺列表）
```

### 中国站返回的店铺结构

```js
userInfo.companyList[0].malInfoList[0].uniqueId
```

`uniqueId` 就是国际站需要的 `targetUniqueId`，也就是**店铺唯一标识**。

---

## 对自建系统的实现路径

### 路径 A：复用已有 cookie（最快）

```js
// 从 Chromium profile 里读 cookie
// 或者从 CDP 已登录页面取
// 直接用于 POST /visage-agent-seller/product/add
```

### 路径 B：自己实现换票（更稳）

```js
// 1. 用中国站 cookie 调 obtainCode
const code = await get('https://seller.kuajingmaihuo.com/bg/quiet/api/auth/obtainCode', { cookies: chinaSiteCookies });

// 2. 换国际站 cookie
const { _cookie } = await post('https://agentseller.temu.com/api/seller/auth/loginByCode', {
  code,
  confirm: [],
  targetUniqueId: '634418231468795',
});

// 3. 拿到 _cookie，所有后续请求用它
```

**路径 B 的好处**：只需要中国站登录态，就能反复刷新国际站 cookie，不会因为 cookie 过期而中断。

---

## 待验证

| 项 | 说明 |
|---|---|
| `obtainCode` 的返回格式 | 需要实测 |
| `_cookie` 的格式 | 是 Set-Cookie 还是字符串 |
| cookie 有效期 | 决定刷新频率 |
| 是否有频率限制 | 换票太频繁可能被限 |
