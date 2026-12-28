# agent-feedback 模块 — 回答反馈与质量分析（Agent Feedback）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/agent-feedback

## 职责与权限边界

员工对 AI 回答点赞/点踩并选原因标签；管理者按员工、模型、时间窗查看质量趋势与差评原因分布。个人反馈按 `userId` 隔离，删除他人反馈一律 404；统计与最近反馈读面限 ADMIN。

## 端点（前缀 `/agent-feedback`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| POST | `/` | 201 | 提交/更新本人反馈；rating 与 reasonTags 走白名单 |
| GET | `/mine?sessionId` | 200 | 本人反馈（可按会话过滤） |
| DELETE | `/:id` | 204 | 只能删自己的，越权 404 |
| GET | `/stats?from&to&employeeId&model` | 200 | ADMIN：total / up / down / positiveRate、按天趋势、按员工/原因/模型聚合 |
| GET | `/recent?limit&rating` | 200 | ADMIN：最近反馈，评论截断与脱敏 |

## 数据表、错误码与审计

- 迁移 `1790000000298-CreateAgentFeedback`：表 `agent_feedback`（`sessionId`、`messageRef`、`rating`、`reasonTags` jsonb、`comment`、`userId`、`employeeId`、`model`），索引 `(userId, createdAt)`、`(employeeId, createdAt)`、`(rating, createdAt)`，并建部分唯一索引 `(sessionId, messageRef, userId) WHERE "messageRef" IS NOT NULL`：同一消息重复提交改为更新（upsert，只留一行）；down 逆序拆索引与表。
- 错误码 6 个：`AGENT_FEEDBACK_INVALID_RATING`(400) / `INVALID_REASON`(400) / `PAIR_INVALID`(400) / `NOT_FOUND`(404) / `FORBIDDEN`(403) / `RANGE_INVALID`(400)。
- 审计：`agent_feedback.create` / `.update` / `.delete`，fail-open。

## Web 入口与验收

- 页面 `/agent-quality`（ADMIN）：KPI 卡、按天趋势表、差评原因分布、最近反馈表与筛选器，i18n 单元 `agentQuality`。
- `pages/agent-quality/FeedbackButtons.tsx` 是受控组件（`onRate` 回调），尚未接进工作台会话流；工作台接线由后续轮次完成。
- 验收：service spec 覆盖 upsert 单行、非法 rating/reason 400、聚合口径、非本人删除 404（内存替身级）。
