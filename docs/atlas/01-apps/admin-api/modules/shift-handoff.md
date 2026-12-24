# shift-handoff 模块 — 班次交接（Shift Handoff）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/shift-handoff

## 职责与权限边界

值班结束时一键生成交接单：汇总交班人名下未结任务、待审批与活跃会话，指定接班人并确认接收。改稿/发布/接收三个写端点声明 `ownership`，由 service 真实落 `recordOwnershipAssertion("shift-handoff", "write")` 证据（`WriteGuardEnforcementInterceptor` 会核对）。普通用户只能看到自己提交或待接收的交接单。

## 端点（前缀 `/shift-handoffs`）

| 方法 | 路径 | 状态码 | 说明 |
|---|---|---:|---|
| GET | `/` | 200 | 列表，支持 status / teamKey / mine 过滤与分页 |
| POST | `/` | 201 | 建单（默认 draft，自动采集 context 快照），`scope="authenticated"` |
| GET | `/current?teamKey` | 200 | 当前待接收交接单（上限 20） |
| GET | `/preview` | 200 | 建单前预览快照，不落库 |
| GET | `/:id` | 200 | 详情 |
| PATCH | `/:id` | 200 | 仅 draft 可改 summary / teamKey / toUserId |
| POST | `/:id/publish` | 200 | 发布，要求接班人存在且账号启用 |
| POST | `/:id/ack` | 200 | 指定接班人本人或 ADMIN；重复 ack 只成功一次 |

## 数据表、错误码与审计

- 迁移 `1790000000296-CreateShiftHandoffs`：表 `shift_handoffs`（`teamKey`、`shiftLabel`、`fromUserId`、`toUserId`、`status`、`summary`、`context` jsonb、`handoffAt`、`publishedAt`、`acknowledgedAt`），索引 `(teamKey, handoffAt)` 与 `(toUserId, status)`，CHECK 限定状态值域；down 逆序拆索引、约束、表。
- 错误码 6 个：`SHIFT_HANDOFF_NOT_FOUND`(404) / `INVALID_STATE`(409) / `FORBIDDEN`(403) / `ALREADY_ACK`(409) / `RECEIVER_REQUIRED`(400) / `RECEIVER_INVALID`(400)。
- 审计：`shift_handoff.create` / `.update` / `.publish` / `.ack`，`@Optional()` fail-open。

## Web 入口与验收

- 页面 `/shift-handoff`（列表 + 详情抽屉 + 建单弹窗 + 上下文分区 + 发布/接收），i18n 单元 `shiftHandoff`。
- 验收：service spec 10/10（CAS 重复 ack、非接班人 403、draft 外不可改、他人单 404、缺接班人、快照降级）；页面 vitest 3/3。

## 已知边界

- `tasks` 表无独立 assignee 列，「未结任务」按 `ownerUserId = fromUserId` 统计，明细上限 20 条。
- 普通用户只统计自身会话与审批数量，ADMIN 才看全量；`cancelled` 为 DDL 预留终态，本轮无端点产生。
