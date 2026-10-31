# 发布接口：最终结论

> 2026-10-24

## 结论：`product/add` 无法用当前店铺数据构造出合法请求

不是缺字段，而是**这个类目本身不支持销售规格**。

---

## 证据链

### 1. 类目没有可用的销售规格属性

`/anniston-agent-seller/category/template/query { catId: 12253 }` 返回 17 个属性：

```
pid=1013 节假日      isSale=false isSku=false
pid=4    护理说明    isSale=false isSku=false
pid=112  形状        isSale=false isSku=false
pid=151  制造类型    isSale=false isSku=false
pid=150  背衬材料    isSale=false isSku=false
pid=10   图案        isSale=false isSku=false
pid=127  编织类型    isSale=false isSku=false
pid=2    材料        isSale=false isSku=false
pid=1467 品牌名      isSale=false isSku=false
pid=1829 面积判断    isSale=false isSku=false
pid=1832 边长判断    isSale=false isSku=false
pid=2077 材质类型    isSale=false isSku=false
pid=2078 纺织品材质  isSale=false isSku=false
pid=2079 非纺织材质  isSale=false isSku=false
pid=2080 平方克重    isSale=false isSku=false
pid=2357 绒毛类型    isSale=false isSku=false
pid=1776 平方克重    isSale=false isSku=false
```

**可作销售规格的属性数：0**

### 2. 商品数据印证了这一点

源商品（真实在售）：
```
productSpecPropertyVOS:  []      ← 空
mainParentSpecIds:       []      ← 空
productSkcSpecList:      [{parentSpecId:0, specId:0, specName:''}]   ← 全空
sizeTemplateId:          null    ← 没有尺码表
```

尺码信息只存在于 **SKU 层**（`productSkuSpecList`，parentSpecId=3001）。

### 3. 接口要求主销售规格非空，但数据构造不出来

| 尝试 | 结果 |
|---|---|
| `mainProductSkuSpecReqs: []` | `Main Sales Specification List cannot be empty` |
| 用 SKU 的尺码规格 | `主销售属性不合法` |
| 用 `queryOrAdd` 生成的合法 specId | `主销售属性不合法` |
| 用材料属性作规格 | `主销售属性不合法` |
| 加 `mainParentSpecIds: [3001]` | `主销售属性不合法` |
| 3 个尺码规格 | `Primary Sales Specification cannot exceed 1` |
| 带 `productDraftId` | 同上 |
| 完全照抄源商品 | `Product Attribute Cannot Be Empty`（字段名不匹配） |

**全部 250 个商品扫过，无一有 `productSpecPropertyVOS`。**

---

## 反混淆得到的确切逻辑

`productPublishTemplate.full.js`：

```js
mainProductSkuSpecReqs: (skc.productSkcSpecList || []).map(i => ({
  parentSpecId: i.parentSpecId,
  parentSpecName: i.parentSpecName,
  specId: i.specId,
  specName: i.specName,
}))
```

而 `productSpecPropertyReqs` 的完整字段：

```js
{
  parentSpecId, parentSpecName, specId, specName,
  propName, propValue, vid, specLangSimpleList: [],
  refPid, pid, templatePid, valueUnit,
  valueGroupId,     // Attribute Group ID
  valueGroupName, valueExtendInfo, groupId,
}
```

结论：**规则是清楚的，但这个类目没有合法的销售规格可填。**

---

## 为什么官方软件能发布

它的发布流程是：

```
读取 Excel（含货号、标题、图片目录）
  → buildProductRequestByProductTemplate(templateProductId, ...)
  → 用「模板商品」的 productSkcList 作为规格来源
  → product/add
```

**关键：它需要一个「模板商品」（templateProductId），而且这个模板商品必须有非空的 `productSkcSpecList`。**

你的店铺里没有这样的商品，所以它也走不通这条路——除非你先手工在页面上建一个带颜色规格的商品。

---

## 可行的替代方案

### 方案 A：页面自动化（推荐）

不做 API 调用，直接用 CDP 操作发布页面。

```bash
# 用同一 profile 启动可调试 Chromium
chrome.exe --user-data-dir="...\userData\634418231468795" --remote-debugging-port=9222
```
然后自动化填表、点提交。绕开所有参数校验。

### 方案 B：先手工建一个多规格商品

1. 在页面上创建一个带「颜色」规格的商品
2. 用它的 `productSkcSpecList` 作为模板
3. 之后所有发布都复用这个模板

### 方案 C：草稿 + 人工确认

```bash
node server/cli.mjs draft 12253   # 自动建草稿
```
然后在页面上完成发布。

---

## 已确认可用的能力（不受影响）

| 能力 | 状态 |
|---|---|
| 自动登录（无密码换票） | ✅ |
| 读商品列表（23263 条） | ✅ |
| 读商品详情 | ✅ |
| 读类目模板 | ✅ |
| 创建草稿 | ✅ |
| 读草稿 | ✅ |
| 查/建规格值 | ✅ |
| 读资质 | ✅ |
| 导出商品 | ✅ |
| 前端界面（列表 + 详情） | ✅ |
