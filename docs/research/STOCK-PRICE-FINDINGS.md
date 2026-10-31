# 批量库存 / 核价 —— 调研结果

> 2026-10-24

## 一、库存修改

### 已解出完整接口结构 ✅

从 Temu 前端 JS（`product-create-stock.chunk.js`）提取：

```js
POST /darwin-mms/api/kiana/ghost/btg/sales/stock/updateMmsProductRoute
{
  productId: <商品ID>,
  source: 0,
  targetRouteList: [ ... ],        // 目标仓库路线
  currentRouteList: [ ... ],       // 当前仓库路线
  skuStockChangeList: [{
    productSkuId: <SKU ID>,
    warehouseId: <仓库 ID>,
    targetStockAvailable: <目标库存>,
    currentStockAvailable: <当前库存>,
  }],
}
```

**验证过程**：

| 请求 | 返回 |
|---|---|
| `{}` | `Target Route Information Cannot Be Empty; Must specify the product` |
| `{productId}` | `Target Route Information Cannot Be Empty` ← **productId 被接受** |
| `{productId, targetRouteList:[...], skuStockChangeList:[...]}` | `System Error` ← **结构被接受，warehouseId 无效** |

### 卡点：店铺没有仓库路由 ⚠️

```js
POST /darwin-mms/api/kiana/ghost/btg/route/queryWarehouseGoodsRouteTemplateList
→ { "templateList": [] }        // 空！
```

相关接口全部失败：

```
queryBtgProductRouteStock      → System Exception
preCheckWarehouseInfo          → System error. Refer: 7450365
```

**原因**：你的店铺是**全托管（FULL_MANAGED）**模式，商品卡片上显示「IP: 未配置」。
全托管模式下仓储由 Temu 管理，卖家侧没有仓库路线。

### 另一条路：虚拟库存

Temu管理工具客户端用的是另一个接口：

```js
POST /darwin-mms/api/kiana/foredawn/sales/stock/updateMmsProductSalesStock
{
  productId: <商品ID>,
  skcVirtualStockChangeDTOList: [{
    productSkcId: <SKC ID>,
    skuVirtualStockChangeList: [{
      productSkuId: <SKU ID>,
      ?? : <库存数>          // ← 字段名未知
    }]
  }]
}
```

**试了 45 个候选字段名**（virtualStock / stockNum / stockQuantity / targetStockAvailable / qty / amount …），全部返回：
```
Must specify virtual inventory
```

### Temu 自带批量功能 🎯

「设置库存」页面（`/goods/stock-edit`）有 **「批量填写」** 按钮。

base info 接口里也提到：
```
isExcelWarehouseAndStockExportGray: null
```
说明有 Excel 导入导出能力。

**这是 Temu 官方提供的批量库存方案，不需要自研。**

---

## 二、核价

### 已找到的线索

从 `task__nuclearPrice.js` 反混淆得到方法名：

```
getProductNuclearTypeAndPrice     查询核价类型和价格
getSuggestSupplyPrice             获取建议供货价
submitPrice                       提交价格
submitPriceForSemiSupplier        半托管提交价格
siteSupplierPriceList             站点供货价列表
```

字段名：
```
acceptPrice / rejectPrice / basePrice / reductionPrice
priceReviewStatus / priceOrderId
```

**接口 URL 未解出**（需进一步反混淆或抓包）。

---

## 三、结论与建议

### 库存

| 方案 | 可行性 |
|---|---|
| 走 `updateMmsProductRoute` | ❌ 全托管店铺没有仓库路线 |
| 走 `updateMmsProductSalesStock` | ⚠️ 缺字段名（试了 45 个都不对） |
| **用 Temu 自带「批量填写」** | ✅ **推荐**，官方功能 |
| 用浏览器自动化点页面 | ✅ 可行但脆弱 |

**建议**：批量库存先不自研，用 Temu 原生的「批量填写」。如果确实需要自动化，下一步应该是**分析那个页面的「批量填写」弹窗**（它会生成一个请求，抓到就能复用）。

### 核价

需要先抓到真实请求。步骤：
1. 打开核价相关页面（`/newon/compete-manager` 或建议零售价中心）
2. 手工改一个商品的价格
3. 抓 `submitPrice` 的请求

---

## 四、本次新增的工具

```
capture.mjs              注入会话后访问页面并抓包
capture-stock.mjs        交互库存页面并抓包
inspect-page.mjs         列出页面可操作元素
scripts/analyze-chunk.mjs 分析 Temu 前端 JS chunk
docs/research/app-extract/deobf.cjs  通用反混淆工具
```

---

## 五、下一步选项

1. **分析「批量填写」弹窗** —— 抓到 Temu 原生批量库存的请求，直接复用
2. **抓核价请求** —— 手工改一次价格，抓包
3. **接受现状** —— 库存/核价用 Temu 原生功能，工具只做商品管理

---

## 六、最终定位（决定性发现）

### 页面上明确显示

```
设置库存
站点：与发货仓关系
  覆盖站点  [下拉]
  发货仓    [下拉] → 打开后显示「无结果」
  **无可选发货仓？去创建**     ← 关键提示
```

### 根因

**你的店铺没有配置发货仓。**

证据链：

| 检查项 | 结果 |
|---|---|
| 发货仓下拉选项 | 「无结果」（空） |
| `queryWarehouseGoodsRouteTemplateList` | `{ templateList: [] }` |
| `queryBtgProductRouteStock` | System Exception |
| `preCheckWarehouseInfo` | System error |
| 商品卡片「IP」字段 | 未配置 |

### 结论

**这不是接口或技术问题，是店铺配置缺失。**

AI 无论怎么努力都绕不过去——因为服务端根本没有可用的仓库。

### 解决路径

1. **在 Temu 卖家后台创建发货仓**
   - 页面提示「去创建」
   - 常见入口：`/goods/warehouse` 或 备货管理 → 仓库设置

2. 配置完成后：
   - 发货仓下拉会出现选项
   - 「批量填写」按钮可用
   - 我之前解出的接口结构就能直接用：
   ```js
   POST /darwin-mms/api/kiana/ghost/btg/sales/stock/updateMmsProductRoute
   { productId, source: 0, targetRouteList, currentRouteList, skuStockChangeList }
   ```

3. 或者直接用 Temu 自带的「批量填写」——它支持 Excel 批量导入。

### 为什么现在能卖货

因为你是**全托管模式**：Temu 负责仓储和发货，你只需要备货到 Temu 仓。
卖家侧的「设置库存」用于**自发货**或**JIT 模式**，全托管下通常不用。

---

## 七、批量核价

未解出接口 URL。已知方法名：

```
getProductNuclearTypeAndPrice
getSuggestSupplyPrice
submitPrice
submitPriceForAll
```

**需要抓真实请求才能继续。**
