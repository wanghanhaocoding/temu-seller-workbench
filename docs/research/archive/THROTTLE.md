# 限流保护已实现

> 2026-10-24

## 一、本轮完成

### 限流保护模块 `server/throttle.mjs`

```js
RULES = {
  minIntervalMs: 3 * 60 * 1000,   // 两次采集最小间隔 3 分钟
  perHour: 6,                      // 每小时最多 6 次
  perDay: 30,                      // 每天最多 30 次
  banCooldownMs: 30 * 60 * 1000,   // 触发风控后冷却 30 分钟
}
```

状态持久化在 `data/collect-throttle.json`。

### 已接入 API

| 接口 | 行为 |
|---|---|
| `POST /api/collect/prepare` | 检查限流，超限返回 429 |
| `POST /api/collect/import` | 空结果时自动标记风控 |
| `GET /api/collect/throttle` | 查看当前状态 |
| `POST /api/collect/throttle/clear` | 手动解除冷却 |

### 实测验证

```
第 1 次 prepare → 200 OK
导入 1 条 → 记录采集
第 2 次 prepare → 429 "采集受限：距离上次采集不足 3 分钟，请等待 180 秒"
```

### 前端显示

采集页显示限流状态标签：

```
[可采集]  间隔 3 分钟 / 每小时 6 次
```

受限时显示：

```
[距离上次采集不足 3 分钟]  间隔 3 分钟 / 每小时 6 次 · 等待 180s
```

---

## 二、Temu 搜索限流现状 ⚠️

### 现象

| 页面 | 状态 |
|---|---|
| Temu 首页 | ✅ 正常（bodyLen 1948） |
| Temu 搜索页 | ❌ `pageSn: 10009`，`goodsList: []` |

**不是整个站被禁，只有搜索接口失效。**

### 已验证

1. 换标签页 → 一样失效
2. 先访问首页再进搜索 → 一样失效
3. 换关键词 → 一样失效

**结论**：账号级或 IP 级的搜索接口限流。

### 恢复

需要等待，可能几十分钟到几小时。触发原因是我在短时间内连续导航了 6-7 个搜索页。

---

## 三、当前完整能力

### 采集（限流恢复后可用）

```
1. 从 Temu 搜索页读 window.rawData.store.goodsList
2. 每页 40 条
3. 字段：goodsId / title / enTitle / image / price / sales / mallId / url / tags
4. POST /api/collect/import 入库（自动去重）
```

### 采集库（已完全可用）

```bash
curl http://127.0.0.1:8787/api/collect?page=1&size=20
curl http://127.0.0.1:8787/api/collect/stats
```

前端：http://localhost:5199/collect

```
商品总数 40 | 价格 $1.42~$45.06 | 均价 $19.23 | 总销量 7,184 | 店铺数 31
```

筛选：关键词 / 标题 / 价格区间 / 最低销量 / 排序

### 卖家后台（登录态过期）

| 功能 | 状态 |
|---|---|
| 商品列表 / 详情 | ❌ 需登录 |
| 类目模板 | ❌ 需登录 |
| 创建草稿 | ❌ 需登录 |
| 发布 / 库存 | ❌ 需登录 |

---

## 四、需要你做的事

### 选项 1：等限流恢复后继续采集

什么都不用做，等 1-2 小时后重试。

### 选项 2：恢复卖家后台登录

在浏览器里登录一次：

```
https://seller.kuajingmaihuo.com/login
```

登录后告诉我，我继续做商品管理功能。

### 选项 3：换个搜索入口

Temu 除了 `search_result.html` 还有类目页，可能不受影响。可以试试：

```
https://www.temu.com/us-zh-Hans/channel/best-sellers.html
```

---

## 五、代码结构

```
server/
├── api-server.mjs       HTTP 服务
├── db.mjs               SQLite 采集库
├── throttle.mjs         ⭐ 限流保护（本轮新增）
├── collector-core.mjs   采集核心逻辑
├── collect.mjs          采集封装
├── collect-cli.mjs      采集 CLI
├── temu-client.mjs      Temu API 客户端
├── cookie-reader.mjs    cookie 解密
└── cli.mjs              命令行工具

src/views/collect/index.vue   ⭐ 采集库页面（含限流状态）
data/
├── temu.db                    SQLite 数据库
└── collect-throttle.json      限流状态
```
