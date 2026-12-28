# capability-social 模块 — 市场评价与收藏

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/capability-social

## 职责

R39 / MARKET-P1-1（`docs/plan/r38/gap-skill-marketplace.md`）：市场里只有「装上 / 卸下」不够——
用户需要知道**别人用得怎么样**（评分 + 一句话评论），也需要**把自己常用的攒起来**（收藏）。
本模块只做这两件事，不改动能力本体、不碰安装语义（`capability-installation` 的事）。

## 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/capabilities/:key/reviews` | 提交评价（同一用户同一能力唯一，重复提交**覆盖**） |
| GET | `/api/capabilities/:key/reviews` | 评价列表（含全量平均分） |
| DELETE | `/api/capabilities/:key/reviews/:id` | 删除评价（本人或 ADMIN；他人行按不存在处理） |
| POST | `/api/capabilities/:key/favorite` | 收藏（幂等：已收藏同形返回 200） |
| DELETE | `/api/capabilities/:key/favorite` | 取消收藏（幂等：本来没收藏也 200） |
| GET | `/api/me/favorite-capabilities` | 我收藏的能力（市场页签的「收藏」列表） |

## 可见性是前置条件

评价与收藏都先过 `CapabilityService.findVisibleByKey`：**看不见的能力连「给它评分」都不该知道它存在**。
能力不存在与不可见对外同形（同一个错误码），不区分。

## 评分模型

- `rating` 为 1..5 整数，`comment` 一句话（可省略；省略即清空既有评论）；
- 一人一能力一条：`UNIQUE(capabilityId, userId)`，重复提交是**覆盖**而不是累加；
- 列表返回 `summary`（`count` / `averageRating`），平均分服务端算而非客户端累加——分页场景下
  客户端累加必然只算到当前页；
- 评价人只回 `userName`（`users.username`），**不回 userId**；账号已删则回落「匿名」。

## 收藏

`UNIQUE(capabilityId, userId)`，两个方向都幂等。`/me/favorite-capabilities` 的数量口径是
「**当前可见**的收藏数」——收藏后能力变为 private 的项不计入，否则会出现「列表 3 条、总数 5」的错位。

## 存储

| 表 | 内容 |
|---|---|
| `capability_reviews` | 评价行（rating / comment / 时间戳），一人一能力唯一 |
| `capability_favorites` | 收藏行，一人一能力唯一 |

迁移：`1790000000256-CreateCapabilityMarketSocial`。

## 依赖方向

`CapabilityModule`（只要 `findVisibleByKey`）+ `AuditModule`（评价 upsert 落证，`@Optional()`，
内存单测缺席不崩）+ `TypeOrmModule.forFeature([Capability, User])` 的**只读**投影。

## 审计

`capability.review.upsert`（resource `capability`）。收藏是低风险个人偏好，不逐条落审计。

