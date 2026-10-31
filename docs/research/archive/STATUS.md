# 项目状态

> 更新时间：2026-10-24

## 一、已完成（可正常使用）

### 1. 无密码登录机制

```
Chromium profile 里的中国站 cookie
  → DPAPI + AES-256-GCM 解密
  → POST /bg/quiet/api/auth/obtainCode  {redirectUrl}
  → POST /api/seller/auth/loginByCode   {code, confirm:false, targetUniqueId}
  → 拿到 seller_temp cookie（24小时）
```

已验证：连续 5 次请求 200。

**注意**：`SUB_PASS_ID` 会过期（约 7 天），过期后需在浏览器里重新登录一次。

### 2. 命令行工具

```bash
npm run cli login              # 登录
npm run cli list 1             # 商品列表
npm run cli detail <productId> # 商品详情
npm run cli template <catId>   # 类目模板
npm run cli draft <catId>      # 创建草稿
npm run cli cert               # 资质列表
npm run cli export 10          # 导出
```

### 3. HTTP API + 前端

```bash
npm run dev:all
```
- 前端 http://localhost:5199
- 后端 http://127.0.0.1:8787

功能：商品列表（23263 条）、详情抽屉（SKU 明细）、类目查询、草稿创建。

### 4. 反混淆

`docs/research/app-extract/public__electron__utils__productPublishTemplate.full.js`

解出了 payload 构造的全部字段名。

## 二、已查明但未打通

### 发布商品 / 改库存

**根因**：类目 12253（门口地垫）的 17 个属性全部 `isSale=false, isSku=false`。
API 强制要求 `mainProductSkuSpecReqs` 非空，但类目没有销售规格维度。

**页面上的证据**：编辑页有「*商品规格 / *父规格1 / 请先选择父规格」——页面也要求必填。

### 关键页面路由（已探明）

```
/goods/list              商品列表
/goods/create/category   新建商品（选类目）
/goods/edit              商品编辑（发布表单）
/goods/draft             商品草稿
/goods/stock-edit        批量设置库存
/goods/discard           已废弃商品
```

编辑页按钮：
```
创建       → 提交发布
保存草稿
```

## 三、卡点：登录态过期

`SUB_PASS_ID` 已失效。需要在浏览器手动重新登录一次：

```
https://seller.kuajingmaihuo.com/login
```

登录后：
1. 运行 `node login-cdp.mjs` 验证换票
2. 打开 `/goods/create/category`
3. 完整走一遍发布流程并抓包
4. 拿到真实 payload → 实现自动化

## 四、下一步（登录后立即执行）

1. `node login-cdp.mjs` 验证
2. 打开新建商品页，选择类目
3. 抓包器记录整个流程
4. 分析 POST 请求结构
5. 把它固化到 `publish-builder.mjs`
