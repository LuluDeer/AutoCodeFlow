# AgentApproval 实体（`agent_approvals` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/agent/entities/agent-approval.entity.ts`

## 所属模块与源文件

- 模块：agent（`apps/admin-api/src/modules/agent/entities/`）
- 源文件：`apps/admin-api/src/modules/agent/entities/agent-approval.entity.ts`

## 表名

`agent_approvals`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `approvalKey` | varchar(128) | unique | 申请幂等键（= agent_tool_calls.approvalId，`apr-<sessionId>-<指纹>`） |
| `sessionId` | uuid | — | — |
| `toolName` | varchar(64) | — | — |
| `reason` | text | — | 边界闸门给出的审批理由（原样透传给审批人） |
| `argsDigest` | varchar(64) | nullable | 被批对象的参数摘要 = `sha256(canonicalJson(args))`（64 位 hex） |
| `preview` | text | nullable | 人类可读的参数预览（**已脱敏 + 已截断**，S1-C3） |
| `status` | varchar(16) | default "pending" | — |
| `scope` | varchar(16) | default "once" | 授权范围（S1-C2，迁移 1790000000087） |
| `policyFingerprint` | varchar(64) | nullable | 批这份授权时的「策略指纹」（N3，迁移 1790000000087） |
| `expiresAt` | timestamptz | nullable | 会话级授权的有效期（S1-C2，迁移 1790000000087） |
| `decidedBy` | varchar(64) | nullable | 处置人（JWT sub） |
| `decidedAt` | timestamptz | nullable | — |
| `consumedAt` | timestamptz | nullable | 领取（= 副作用真的开始执行）时刻 |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_agent_approvals_status_createdAt`
- `idx_agent_approvals_sessionId`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-event](agent-event.md) · [agent-session](agent-session.md) · [agent-step](agent-step.md) · [agent-tool-call](agent-tool-call.md) · [funnel-event](funnel-event.md) · [telemetry-optin](telemetry-optin.md)
