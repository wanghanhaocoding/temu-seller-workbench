# 发布接口攻关记录

> 日期：2026-10-24
> 目标：调通 `POST /visage-agent-seller/product/add`

---

## 一、已确认的完整链路

```
① 中国站 cookie（seller.kuajingmaihuo.com）
     ↓ POST /bg/quiet/api/auth/obtainCode {redirectUrl}
     ↓ 返回 code
② POST agentseller.temu.com/api/seller/auth/loginByCode {code, confirm:false, targetUniqueId}
     ↓ 返回 Set-Cookie: seller_temp / sessionType / api_uid
③ 用 seller_temp + mallid header 调用所有国际站接口 ✅
```

---

## 二、校验器逐层推进记录

`product/add` 的参数校验是**单层递进**的，每修一个就暴露下一个：

| # | 错误信息 | 缺失/错误项 | 修复方式 |
|---|---|---|---|
| 1 | `Level 10 Category ID cannot be empty` | 类目链 | 传 `cat1Id`…`cat10Id` + `lastCatId` |
| 2 | `Product Warehouse and Supply Chain Extension Attributes Request Cannot Be Empty` | 仓储扩展 | `productWhExtAttrReq` |
| 3 | `Product Attribute Cannot Be Empty` | 商品属性 | `productPropertyReqs`（**不是 productPropertyList**） |
| 4 | `Background Color cannot be empty` | 详情图模块颜色 | `goodsLayerDecorationReqs[].contentList[].textModuleDetails.backgroundColor` |
| 5 | `Font Color cannot be empty` | 同上 | `.fontColor` |
| 6 | `Font Size cannot be empty` | 同上 | `.fontSize`（0 也可以） |
| 7 | `Product SKU barcode cannot be empty` | SKU 条码 | `productSkuWhExtAttrReq.productSkuBarCodeReqs = []` |
| 8 | `Commodity SKU warehouse supply extension properties cannot be empty` | SKU 仓储 | 字段名必须是 **`productSkuWhExtAttrReq`**（不是 `productSkuWhExtAttr`） |
| 9 | `Main Sales Specification List cannot be empty` | 主销售规格 | `mainProductSkuSpecReqs` |
| 10 | `参数错误：请使用字母、数字和标点符号维护商品名称!` | 商品名中文 | 国际站商品名必须是英文 |
| 11 | `主销售属性不合法` | specId 语义 | **未解决** |

### 关键发现

- **错误码含义**：`1000002` = 参数/结构问题，`1000003` = 业务语义问题
- **字段命名规律**：详情接口 `xxxVO/xxxList/xxxAttr` → 提交接口 `xxxReqs/xxxReq`
- **`product/add` 不需要 anti-content**，只有 `draft/save` 需要

---

## 三、当前卡点：主销售属性

### 现象

| 尝试 | 结果 |
|---|---|
| `mainProductSkuSpecReqs: []` | `Main Sales Specification List cannot be empty` |
| 传入 SKU 的尺码规格（parentSpecId=3001, specId=1546000） | `主销售属性不合法` |
| 只传 parentSpecId，不传 specId | `Specification Name cannot be empty` |
| 传 specId=0 | `主销售属性不合法` |
| 传 3 个尺码规格 | `Primary Sales Specification cannot exceed 1` |

### 已排除的可能

- ❌ specId 存在于规格库：`queryOrAdd` 确认 `{parentSpecId:3001, specName:'40cmX60cm'} → specId 1546000` 是合法的
- ❌ 商品名问题：已改为纯英文
- ❌ 字段名问题：`mainProductSkuSpecReqs` 是源码确认的字段名
- ❌ 数量问题：只能 1 个，已确认

### 剩余可能

1. **主销售规格必须来自 `productSpecPropertyVOS`**（颜色等真实销售维度），而不仅是尺码
   - 源码：`mainProductSkuSpecReqs` 源自 `_0x2863c8`（即 `productSpecPropertyVOS`）
   - 但样本商品的 `productSpecPropertyVOS` 是空数组 `[]`

2. **`sizeTemplateId` 必须存在**
   - 样本商品的 `sizeTemplateId` 是 `null`
   - 尺码商品可能需要先绑定尺码表

3. **SKC 结构需要 `productSkcSpecList` 有真实值**
   - 样本的 `productSkcSpecList` 是 `[{parentSpecId:0, specId:0, specName:''}]`（全空）

4. **该商品可能是"单规格"商品**
   - 只有 1 个 SKC、3 个 SKU，全是尺码差异
   - 单规格商品可能根本不需要 `mainProductSkuSpecReqs`，但服务端仍要求非空

---

## 四、下一步建议

### 方案 A：抓真实发布请求（最可靠）

启动它自己的客户端，手工发布一个商品，用 CDP 抓完整请求体。

```bash
# 它的客户端启动 Chromium 时用 --remote-debugging-pipe
# 可以改为监听网络：
# 1. 关闭客户端
# 2. 自己用同样 profile 启动 Chromium，开 --remote-debugging-port=9222
# 3. 手工在页面上发布商品
# 4. Network 面板抓 product/add 的 request payload
```

### 方案 B：找一个"颜色维度"的商品

当前样本是纯尺码商品。找一个多颜色的商品，看它的 `productSpecPropertyVOS` 结构，再构造 payload。

### 方案 C：先用 `draft/add` + 页面编辑

`draft/add` 已验证可用（返回 `productDraftId`）。
可以：
1. 调 `draft/add` 创建草稿
2. 用 CDP 打开草稿编辑页
3. 人工或半自动填写
4. 页面提交

---

## 五、已验证可用的能力

| 能力 | 接口 | 状态 |
|---|---|---|
| 登录 | 换票流程 | ✅ |
| 读账号信息 | `/api/seller/auth/userInfo` | ✅ |
| 读商品列表（23263 条） | `/product/skc/pageQuery` | ✅ |
| 读商品详情 | `/product/query` | ✅ |
| 读类目模板（17 个属性） | `/category/template/query` | ✅ |
| 创建草稿 | `/product/draft/add` | ✅ |
| 查/建规格值 | `/sku/spec/byName/queryOrAdd` | ✅ |
| 读资质列表 | `/product_cert/query/list` | ✅ |
| **发布商品** | `/product/add` | ⚠️ 卡在主销售属性 |

---

## 六、代码位置

```
server/
├── cookie-reader.mjs      cookie 解密
├── temu-client.mjs        API 客户端
├── publish-builder.mjs    payload 构造器（含全部已修复字段）
└── test-*.mjs             各阶段验证脚本
```
