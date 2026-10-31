# 接口实测状态清单

> 日期：2026-10-24
> 环境：Hearth Wares (mallId 634418231468795)
> 认证方式：中国站 cookie → 换票 → 国际站 seller_temp

---

## ✅ 已验证成功

| 接口 | 说明 | 返回样本 |
|---|---|---|
| `POST /api/seller/auth/userInfo` | 账号信息 | `{accountId, mallList:[{mallId, mallName}]}` |
| `POST /visage-agent-seller/product/skc/pageQuery` | **商品列表** | `{total: 23263, pageItems: [...]}` |
| `POST /anniston-agent-seller/category/template/query` | **类目模板** | `{templateId: 155379, properties: [...]}` |
| `POST /visage-agent-seller/product/draft/add` | **创建草稿** | `{productDraftId: 40383459133}` |
| `POST /mms/arbok/product_cert/query/list` | 资质列表 | `{product_with_cert_list: [...]}` |

---

## ⚠️ 认证通过但需要参数

| 接口 | 要求的参数（错误信息给的） |
|---|---|
| `POST /visage-agent-seller/product/draft/add` | `catId`（Leaf Category ID） |
| `POST /visage-agent-seller/product/draft/save` | `productName` 等 |
| `POST /visage-agent-seller/product/add` | `productSkcReqs`（Product SKC list） |
| `POST /anniston-agent-seller/category/template/query` | `catId` |
| `POST /anniston-agent-seller/sizespec/query` | `sizeSpecId` |
| `POST /darwin-mms/.../updateMmsProductSalesStock` | 商品/库存标识 |
| `POST /mms/venom/.../listOverall` | 分页参数 |
| `POST /ms/bg-flux-ms/compliance_property/page_query` | 合规查询参数 |
| `POST /ms/bg-flux-ms/compliance_property/query_detail` | 合规对象 ID |
| `POST /ms/bg-flux-ms/compliance_property/edit_compliance` | 合规修改参数 |

**注意**：合规接口返回的是裸 JSON（非 `{success,...}` 包装），客户端需要单独处理。

---

## 发布请求的完整字段结构

从 `utils/productPublishTemplate.js` 反混淆提取，共 142 个字段。

### 顶层结构

```
productName                商品名称
productDraftId             草稿 ID
catId / lastCatId          叶子类目
extCode                    货号
productSkcReqs             SKC 列表 ⭐（必填）
productSpecPropertyReqs    规格属性
productPropertyReqs        商品属性
productI18nReqs            多语言
carouselImageUrls          轮播图
carouselImageI18nReqs      轮播图多语言
productSkuReqs             SKU 列表 ⭐（必填）
productSkuSpecReqs         SKU 规格
productSkuSuggestedPriceReq 建议价
productSkuThumbUrlI18nReqs SKU 图多语言
productOutsidePackageReq   外包装
productGuideFileNewReqList 说明书文件
productComplianceStatementReq 合规声明
productOrigin              产地
productSaleExtAttrReq      销售扩展属性
freightTemplateId          运费模板
shipmentLimitSecond        发货时限
sizeTemplateId / sizeTemplateIds  尺码表
goodsModelReqs             商品模式
bindSiteIds / siteIdList   绑定站点
```

### SKU 相关字段

```
productSkuId                     SKU ID
supplierPrice                    供货价
currencyType                     币种
suggestedPrice                   建议售价
productSkuWhExtAttrReq           仓配扩展
productSkuVolumeReq              体积 {len,width,height}
productSkuWeightReq              重量
productSkuNetWeightReq           净重
productSkuBarCodeReqs            条码
productSkuSensitiveAttrReq       敏感属性
productSkuSensitiveLimitReq      敏感限制
productSkuMultiPackReq           多件装
productSkuNonAuditExtAttrReq     非审核扩展
warehouseStockQuantityReqs       仓库库存 [{warehouseId, targetStockAvailable}]
```

### SKC 相关字段

```
productSkcId                     SKC ID
colorImageUrl                    颜色图
previewImgUrls                   预览图
productSkcCarouselImageI18nReqs  轮播图多语言
mainProductSkuSpecReqs           主 SKU 规格
```

### 装饰图（详情页）

```
goodsLayerDecorationReqs         装饰模块
goodsLayerDecorationCustomizeI18nReqs
  └─ {floorId, key, lang, priority, type, contentList, imgUrl}
```

---

## 发布流程（从 task/publish.js 反推）

```
1. 读取 Excel（商品数据 + 货号 + 子目录）
2. 校验 Excel（标题、货号、素材目录）
3. 按货号匹配图片目录
4. buildProductRequestByProductTemplate() 组装请求
5. product.create(payload)  → POST /product/add
6. 失败则 draftSave(payload) → POST /product/draft/save（保留草稿）
7. 成功则把 productId 写回 Excel
8. 失败商品导出为 Excel
```

关键代码：

```js
try {
  created = await client.product().create(payload);   // product/add
} catch (e) {
  if (e.hasResponse) await client.product().draftSave(payload);  // 兜底存草稿
  throw e;
}
```

---

## 下一步需要的信息

要真正调通 `product/add`，需要一份**完整合法的 payload 样本**。获取方式：

1. **从现有商品反查**：调 `product/query` 拿一个已发布商品的完整结构（`productId: 52752651513`）
2. **抓真实发布请求**：在它自己的客户端发布时抓包

方式 1 更安全（只读），建议先做。
