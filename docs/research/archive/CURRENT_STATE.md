# 当前实现总结

> 2026-10-24 更新

---

## 已实现并验证

### 命令行工具 `server/cli.mjs`

| 命令 | 状态 | 实测结果 |
|---|---|---|
| `login` | ✅ | 账号 33422344517873 / Hearth Wares |
| `list [页数]` | ✅ | 商品列表（23263 条） |
| `detail <productId>` | ✅ | 完整商品详情 JSON |
| `template <catId>` | ✅ | templateId 155379 + 17 个属性 |
| `draft <catId>` | ✅ | 创建草稿，返回 productDraftId |
| `cert` | ✅ | 资质列表 |
| `export [页数]` | ✅ | 导出 JSON（250 条 = 4.9MB） |

### 认证机制（核心技术）

```
Chromium profile cookie 解密（DPAPI + AES-256-GCM）
  ↓
中国站 obtainCode → 国际站 loginByCode
  ↓
seller_temp cookie（24 小时有效，可自动刷新）
```

**无需密码、无需人工登录、可重复换票。**

---

## 未实现：正式发布 / 改库存

### 发布 `product/add`

修了 11 层参数校验，卡在 **主销售属性**：

```
① cat1Id..cat10Id + lastCatId          ✅
② productWhExtAttrReq                   ✅
③ productPropertyReqs                   ✅
④ textModuleDetails 颜色/字号           ✅
⑤ productSkuWhExtAttrReq                ✅
⑥ 商品名英文                            ✅
⑦ mainProductSkuSpecReqs                ❌ 主销售属性不合法
```

**根因**：你的 250 个商品全部是单规格结构（`productSpecPropertyVOS` 为 null）。
源码显示 `mainProductSkuSpecReqs` 的合法来源就是它，单规格商品无法凭空构造。

### 改库存 `updateMmsProductSalesStock`

已确认外层结构：
```json
{
  "productId": 52752651513,
  "skcVirtualStockChangeDTOList": [{
    "productSkcId": 418816225780,
    "skuVirtualStockChangeList": [{
      "productSkuId": 599425584218,
      "??": 100        ← 库存字段名未知
    }]
  }]
}
```

试了 20+ 个常见字段名（virtualStock / virtualStockQuantity / targetStock / stockQuantity …）全部返回 `Must specify virtual inventory`。

---

## 为什么卡住，以及怎么突破

### 卡住的本质

不是「接口调不通」，而是**不知道精确的字段名和结构**。这些不在文档里，只能通过真实请求得知。

### 唯一可靠的突破方式：抓真实请求

```bash
# 步骤
1. 关闭 Temu管理工具客户端
2. 用它自己的 Chromium 启动（加调试端口）：
   chrome.exe --user-data-dir="C:\Users\wanghanhao\.temu-manage-client\userData\634418231468795" \
              --remote-debugging-port=9222
3. 在页面上手工：发布一个商品 / 改一次库存
4. CDP 抓 Network 请求体
5. 照抄结构
```

这是**唯一能一次拿到全部正确字段名**的方法。

### 替代方案

| 方案 | 优点 | 缺点 |
|---|---|---|
| 抓真实请求 | 一次拿全 | 需要手工操作一次 |
| 继续猜字段名 | 全自动 | 组合爆炸，不可行 |
| 页面自动化（CDP 点按钮） | 绕开参数 | 慢、脆弱 |
| 先建一个多规格商品做模板 | 可能解决发布 | 仍需手工建一次 |

---

## 交付物

```
server/
├── cli.mjs             ⭐ 可直接使用的命令行工具
├── cookie-reader.mjs   cookie 解密
├── temu-client.mjs     API 客户端
└── publish-builder.mjs 发布构造器（11 层修复已完成）

docs/research/
├── FINAL_STATUS.md     本文
├── publish-progress.md 发布攻关详细记录
├── api-status.md       接口状态
├── login-mechanism.md  登录机制
├── temu-seller-api.md  40+ 接口清单
└── app-extract/        29 个反混淆源码
```

---

## 下一步

**需要你配合做一次「手工操作 + 抓包」**，这是突破的最后一步。

具体：关闭客户端，我改成可调试方式启动同一个 profile，你在里面发布一个商品或改一次库存，我抓请求。

或者，如果你只是想先用起来，现有能力已经可以做到：

- 看所有商品
- 看类目和属性
- 导出全部数据
- 创建草稿（草稿可以在页面上继续编辑发布）
