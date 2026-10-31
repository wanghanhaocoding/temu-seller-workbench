# 本轮总结（Round 4）

> 2026-10-24

## 一、反混淆取得决定性突破

成功构建通用解码器，完整解出 `productPublishTemplate.js`。

输出：`docs/research/app-extract/public__electron__utils__productPublishTemplate.full.js`

### 解出的关键逻辑

**1. mainProductSkuSpecReqs 的真实来源**

```js
mainProductSkuSpecReqs: (skc.productSkcSpecList || []).map(i => ({
  parentSpecId: i.parentSpecId,
  parentSpecName: i.parentSpecName,
  specId: i.specId,
  specName: i.specName,
}))
```

**2. productSpecPropertyReqs 的完整字段**

```js
{
  parentSpecId, parentSpecName, specId, specName,
  propName, propValue, vid, specLangSimpleList: [],
  refPid, pid, templatePid, valueUnit,
  valueGroupId,       // Attribute Group ID
  valueGroupName, valueExtendInfo, groupId,
}
```

**3. 库存字段的正确写法**

```js
warehouseStockQuantityReqs: sku.warehouseStockQuantities.map(w => ({
  warehouseId: w.warehouseInfo.warehouseId,
  targetStockAvailable: w.stockAvailable,
}))
```

## 二、发布接口的最终结论

**`product/add` 无法用当前数据构造。**

根因不是缺字段，而是**类目不支持销售规格**：

```
catId 12253（门口地垫）的 17 个属性
全部 isSale=false, isSku=false
可作销售规格的属性数：0
```

而接口强制要求 `mainProductSkuSpecReqs` 非空。

源商品自己也是这种结构：
```
productSpecPropertyVOS:  []
mainParentSpecIds:       []
productSkcSpecList:      [{parentSpecId:0, specId:0, specName:''}]
sizeTemplateId:          null
```

尺码只存在于 SKU 层，不进主销售规格。

扫描 250 个商品，无一例外。

### 官方软件为什么能发

它需要 `templateProductId` 指向一个**有非空 productSkcSpecList 的模板商品**。你的店铺里没有这样的商品。

## 三、修复了一个真实 Bug

API 服务的会话失效后不会自动重建。已修复：

```js
async function withAuth(fn) {
  try {
    return await fn(await getClient());
  } catch (e) {
    if (!/Invalid Login State|40001/.test(e.message)) throw e;
    const client = await getClient({ force: true });
    return fn(client);
  }
}
```

已验证连续 5 次请求全部 200。

## 四、当前可用能力

| 能力 | 命令 / 接口 | 状态 |
|---|---|---|
| 自动登录 | `npm run cli login` | ✅ |
| 商品列表 | `GET /api/products` | ✅ 23263 条 |
| 商品详情 | `GET /api/products/:id` | ✅ |
| 类目模板 | `GET /api/categories/:catId` | ✅ |
| 创建草稿 | `POST /api/drafts` | ✅ |
| 资质列表 | `GET /api/certificates` | ✅ |
| 导出商品 | `npm run cli export` | ✅ |
| 前端界面 | http://localhost:5199 | ✅ |

## 五、发布功能的可行路径

### 方案 A：页面自动化（推荐）

用 CDP 直接操作发布页面，绕开参数校验。

### 方案 B：先建一个多规格商品做模板

1. 页面上手工创建带「颜色」规格的商品
2. 用它的 productSkcSpecList 作模板
3. 之后复用

### 方案 C：草稿 + 人工

```bash
npm run cli draft 12253
```
自动建草稿，人工在页面完成发布。

## 六、文件清单

```
server/
├── api-server.mjs      HTTP 服务（含自动重登）
├── cli.mjs             命令行工具
├── temu-client.mjs     Temu API 客户端
├── cookie-reader.mjs   cookie 解密
└── publish-builder.mjs 发布构造器

docs/research/
├── PUBLISH_VERDICT.md  发布结论（本文核心）
├── publish-breakthrough.md 攻关记录
├── temu-seller-api.md  40+ 接口清单
├── login-mechanism.md  登录机制
└── app-extract/
    └── public__electron__utils__productPublishTemplate.full.js  ⭐ 完整反混淆
```
