# 发布接口攻关：关键突破

> 2026-10-24

## 反混淆成功

`public__electron__utils__productPublishTemplate.js` 已完整反混淆，
输出 `public__electron__utils__productPublishTemplate.full.js`。

## 核心发现

### 1. mainProductSkuSpecReqs 的真实来源

```js
mainProductSkuSpecReqs: (skc.productSkcSpecList || []).map(i => ({
  parentSpecId: i.parentSpecId,
  parentSpecName: i.parentSpecName,
  specId: i.specId,
  specName: i.specName,
}))
```

必须来自 SKC 的 `productSkcSpecList`，不是 SKU。

### 2. productSpecPropertyReqs 的完整字段

```js
{
  parentSpecId,
  parentSpecName,
  specId,
  specName,
  propName,           // Attribute Group Name
  propValue,
  vid,
  specLangSimpleList: [],
  refPid,
  pid,
  templatePid,
  valueUnit,
  valueGroupId,       // Attribute Group ID
  valueGroupName,
  valueExtendInfo,
  groupId,            // = valueGroupId
}
```

### 3. 库存字段（已解出）

```js
warehouseStockQuantityReqs: sku.warehouseStockQuantities.map(w => ({
  warehouseId: w.warehouseInfo.warehouseId,
  targetStockAvailable: w.stockAvailable,
}))
```

## 校准记录

推进到了「Attribute Group」这一层，说明主销售规格的结构已正确：

| valueGroupId | 结果 |
|---|---|
| 1965508 / 2016 / 0 / 1 | `Attribute Group ID cannot be empty` 消失 |
| 补齐后 | `创建失败，存在重复的货品属性：材料_聚酯纤维` |
| 用模板已有值 | `主销售属性不合法` |

## 当前结论

**材料（pid=2）不是合法的销售规格维度。**

销售规格必须是类目支持的「规格属性」：
- `propertyValueType=1` 的属性（本类目只有 pid=1776 平方克重）
- 或系统内置的颜色/尺码维度（parentSpecId=3001 是尺码）

## 下一步方向

1. **用尺码（3001）作为主销售规格** —— 原始商品就是这么做的
2. 但需要先解决「单规格商品」的结构问题
3. 或者接受：**单规格商品无法通过 API 发布**

## 已确认可用的替代路径

- `draft/add` 创建草稿 ✅
- `draft/query` 读草稿 ✅
- 草稿可以在页面继续编辑发布
