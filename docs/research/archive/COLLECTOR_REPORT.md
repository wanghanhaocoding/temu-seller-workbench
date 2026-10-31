# 采集器现状与限流问题

> 2026-10-24

## 一、已验证可用的能力 ✅

### 采集（成功时）

```json
{
  "keywords": ["door mat", "bath mat", "welcome mat", "floor mat"],
  "total": 40,
  "stats": {
    "priceMin": 142,
    "priceMax": 4506,
    "priceAvg": 1922.67,
    "salesTotal": 7184,
    "malls": 31
  }
}
```

每页 40 条，字段完整：goodsId / title / enTitle / image / price / sales / mallId / url / tags。

### 数据入库

SQLite（`data/temu.db`），表结构：

```sql
collected_goods (
  goods_id TEXT PRIMARY KEY,   -- 去重键
  title, en_title, image,
  price INTEGER, sales INTEGER,
  mall_id, url, tags TEXT, keyword TEXT,
  first_seen, last_seen
)
collect_log (id, keyword, count, created_at)
```

### 查询功能（前端已跑通）

- 关键词筛选
- 标题 / goodsId 搜索
- 价格区间
- 最低销量
- 排序（最新 / 价格升 / 价格降 / 销量）
- 分页

### 前端页面

http://localhost:5199/collect

```
商品总数 40 | 价格区间 $1.42~$45.06 | 均价 $19.23 | 总销量 7,184 | 店铺数 31

[商品]                    [价格]   [销量]  [标签]     [关键词]   [操作]
搞笑"希望你带了酒"门垫...  $45.06   139    仅剩3件    door mat   查看 复制ID
1pc,2d flat printing...   $22.20   322              door mat   查看 复制ID
```

---

## 二、遇到的问题 ⚠️

### 限流触发

**现象**：连续采集多个关键词后，所有搜索页返回 `pageSn: 10009`，`goodsList` 为空。

```js
{
  isRobot: false,
  banned: false,
  pageSn: 10009,        // ← 异常值
  goodsList: [],
  searchKey: 'pet mat'
}
```

**触发条件**：短时间内（几分钟内）多次导航到搜索页。

**影响范围**：整个 Temu 商城会话，不只是单个关键词。

### 恢复方法

1. 停止操作，等待一段时间（可能几十分钟）
2. 或在浏览器里手动访问，通过验证
3. 或换一个干净的浏览器环境

---

## 三、采集器的正确用法

### 应该做

1. **一次一个关键词**，每次间隔 **3-5 分钟以上**
2. 每天不超过 **10-20 个关键词**
3. 采集前确认页面正常（`pageSn !== 10009` 且 `goodsList.length > 0`）
4. 采集后用 `POST /api/collect/import` 入库

### 不应该做

1. ❌ 连续快速导航多个搜索页
2. ❌ 循环重试失败的关键词
3. ❌ 在限流状态下继续请求

---

## 四、接口清单

### 后端 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/collect?page&size&q&keyword&minPrice&maxPrice&minSales&sort` | 采集库列表 |
| GET | `/api/collect/stats` | 统计 + 关键词列表 |
| POST | `/api/collect/import` | 导入 `{items: [...]}` |
| POST | `/api/collect/prepare` | 准备采集任务（返回 URL + 提取代码） |

### 前端路由

```
/collect        采集商品库（主页面）
/temu/mall      店铺管理（需卖家后台登录，当前登录态已过期）
```

---

## 五、待改进

1. **限流感知**：采集前检查 `pageSn`，异常时自动停止
2. **采集队列**：加入间隔控制（如每个关键词间隔 5 分钟）
3. **增量采集**：已有 goodsId 只更新价格/销量，不重复插入
4. **定时任务**：每天自动采集一次（需要限流保护）

---

## 六、当前阻塞

**卖家后台登录态过期**（`SUB_PASS_ID` 失效），影响：
- 商品列表 / 详情（`/api/products`）
- 类目模板
- 草稿创建
- 发布、库存修改

**不影响**：
- 采集（走前端商城页面，不依赖卖家后台）
- 采集库查询和展示
