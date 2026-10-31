# 最终状态报告

> 日期：2026-10-24
> 阶段：第一轮攻关完成

---

## 一、已成体系的能力

### 1.1 登录（核心突破）

```bash
node server/cli.mjs login
# 账号: 33422344517873
# 店铺: Hearth Wares (mallId=634418231468795) 状态=1
```

登录机制：

```
中国站 cookie（从 Chromium profile 解密）
  → POST /bg/quiet/api/auth/obtainCode
  → POST agentseller.temu.com/api/seller/auth/loginByCode
  → 拿到 seller_temp cookie
```

**不需要密码，不需要人工登录**——只要有中国站登录态就能换票。

### 1.2 可用命令

```bash
node server/cli.mjs login              # 登录 + 店铺信息
node server/cli.mjs list [页数]        # 商品列表
node server/cli.mjs detail <productId> # 商品详情
node server/cli.mjs template <catId>   # 类目模板
node server/cli.mjs draft <catId>      # 创建草稿
node server/cli.mjs cert               # 资质列表
node server/cli.mjs export [页数]      # 导出商品
```

### 1.3 实测数据

| 操作 | 结果 |
|---|---|
| 登录 | ✅ Hearth Wares |
| 商品总数 | **23263 个** |
| 导出 250 个 | ✅ 4.9 MB JSON |
| 类目模板 | ✅ 17 个属性 |
| 创建草稿 | ✅ 返回 productDraftId |
| 资质列表 | ✅ |

---

## 二、发布接口攻关结果

### 2.1 进展

从「完全不通」推进到「仅差最后一步」，共修复 11 层校验：

```
① 类目链 cat1Id..cat10Id + lastCatId
② productWhExtAttrReq（仓储扩展）
③ productPropertyReqs（不是 productPropertyList）
④ goodsLayerDecorationReqs 的 textModuleDetails
   { fontSize, fontColor, fontFamily, align, backgroundColor }
⑤ productSkuWhExtAttrReq（不是 productSkuWhExtAttr）
   └─ productSkuBarCodeReqs / productSkuVolumeReq / productSkuWeightReq
⑥ mainProductSkuSpecReqs（主销售规格）
⑦ 商品名必须英文
⑧ 主销售属性 ← 阻塞点
```

### 2.2 阻塞原因（已定位）

**你的店铺商品全部是单规格结构。**

扫描 250 个商品，`productSpecPropertyVOS` **全部为 null**，只有尺码维度（`parentSpecId=3001`）。

而 `mainProductSkuSpecReqs` 的合法来源在源码里就是 `productSpecPropertyVOS`。单规格商品这一项构造不出来，服务端判为"不合法"。

### 2.3 已验证失败的尝试

| 尝试 | 结果 |
|---|---|
| 空数组 | `Main Sales Specification List cannot be empty` |
| SKU 尺码规格 | `主销售属性不合法` |
| `queryOrAdd` 查回的合法 specId | `主销售属性不合法` |
| 只传 parentSpecId | `Specification Name cannot be empty` |
| 3 个尺码 | `Primary Sales Specification cannot exceed 1` |
| 带 productDraftId | 同上 |
| 带 templateProductId | 同上 |
| 单 SKC 单 SKU | 同上 |

---

## 三、结论与建议

### 3.1 当前能做什么

✅ **读**：商品、类目、资质、草稿
✅ **建**：草稿
✅ **导出**：全量商品数据
⚠️ **写**：仅草稿可用，正式发布卡住

### 3.2 突破阻塞的三条路

**路 A：换商品类型测试**
找一个真正有颜色维度的商品（多 SKC）。你的店铺没有，但可以：
- 看别的店铺商品（如果 API 支持）
- 或者先手工在页面上建一个多规格商品

**路 B：抓真实发布请求**
最可靠。步骤：
1. 关掉它的客户端
2. 用同一 profile 启动 Chromium：`--remote-debugging-port=9222`
3. 在页面上手工发布一个商品
4. 抓 Network 里 `product/add` 的完整 payload
5. 照抄结构

**路 C：改用页面自动化**
不做接口调用，直接用 CDP 操作发布页面。虽然慢，但不受参数校验限制。

### 3.3 我的建议

**优先做路 B**。你现在已经有完整的 profile 和登录态，抓一次真实请求就能拿到正确结构，比我盲猜几十个字段名高效得多。

---

## 四、代码清单

```
server/
├── cookie-reader.mjs      Chromium cookie 解密（DPAPI + AES-256-GCM）
├── temu-client.mjs        Temu API 客户端
├── publish-builder.mjs    发布 payload 构造器（含 11 层修复）
├── cli.mjs                ⭐ 命令行工具（可直接用）
└── test-*.mjs             各阶段验证脚本（可删）

docs/research/
├── REPORT.md              总报告
├── publish-progress.md    发布攻关记录
├── api-status.md          接口状态
├── login-mechanism.md     登录机制
├── temu-seller-api.md     全部接口清单
├── sample-product.json    商品详情样本
├── category-template.json 类目模板样本
└── app-extract/           反混淆源码（29 个文件）
```

---

## 五、风险提示

1. **cookie 24 小时过期**：`seller_temp` 的 Max-Age 是 86400 秒，需要自动刷新（换票流程已实现，可重复调用）
2. **换票有频率限制风险**：不宜高频调用
3. **接口随时可能变更**
4. **批量操作有账号风险**：Temu 可能判定异常
