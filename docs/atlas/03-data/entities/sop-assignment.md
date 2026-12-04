# SopAssignment 实体（`sop_assignments` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/sop/entities/sop-assignment.entity.ts`

## 所属模块与源文件

- 模块：sop（`apps/admin-api/src/modules/sop/entities/`）
- 源文件：`apps/admin-api/src/modules/sop/entities/sop-assignment.entity.ts`

## 表名

`sop_assignments`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `sopId` | uuid | — | — |
| `sopVersion` | varchar(32) | — | 指派的 SOP 版本——执行器按**具体版本**执行（contentHash 校验锚） |
| `targetExecutorId` | uuid | nullable | 目标执行器（uuid，poll 时按 address 反查 executor 再匹配此列） |
| `targetAgentSessionId` | varchar(128) | nullable | 执行器侧 Agent 会话 id（执行器自生成，中台只透传存档） |
| `status` | varchar(16) | default "assigned" | — |
| `clarificationRound` | int | default 0 | 已完成澄清轮次（对照 maxRounds 硬闸） |
| `maxRounds` | int | default 5 | 澄清轮次上限——**指派时从 SOP front-matter 快照**（事后改 SOP 不追溯 已派工单，与预算快照同款语义） |
| `resultJson` | jsonb | nullable | 完成回报（status/acceptanceResults/artifacts/summary） |
| `parentSessionId` | uuid | nullable | 中台编排会话（澄清链 parentSessionId 的锚） |
| `pulledAt` | timestamptz | nullable | 首次被领取时间（「派出去了但没人接」的判定依据，11 §6） |
| `lastProgressAt` | timestamptz | nullable | 最后一次进度上报（卡死判定依据） |
| `progressJson` | jsonb | nullable | 最新进度快照（幂等覆盖写） |
| `attempt` | int | default 0 | 回报重试计数（幂等键 `(assignmentId, attempt)` 的一部分） |
| `lastReplyDeliveredAt` | timestamptz | nullable | 澄清回复投递游标（poll 只投递该时刻之后 resolution 落定的行） |
| `capabilitySnapshotJson` | jsonb | nullable | 领取时该机器的能力快照（事后复盘「当时它能做什么」，11 §4.1） |
| `permissionProfileAtPull` | varchar(32) | nullable | 领取时的权限档位（审计：它当时被允许做什么） |
| `assignedBy` | varchar(128) | — | 指派人：`agent:<sessionId>` 或 `user:<id>` |
| `name` | inferred | — | 机器验收状态（切片 D1）：见 SOP_VERIFICATION_STATUSES |
| `verificationSessionId` | uuid | nullable | 验收复核会话锚（spawn 失败 fail-closed 路径为 NULL——没有会话可指） |
| `name` | inferred | — | 验收结论落定时间（passed/failed/unclear 回写时置，unverified 保持 NULL） |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |
| `verificationStatus` | varchar | nullable（值域见 `SOP_VERIFICATION_STATUSES`） | 机器验收状态（切片 D1）；NULL = 没有验收语义 |
| `verificationCheckedAt` | timestamptz | nullable | 验收结论落定时间（`passed`/`failed`/`unclear` 回写时置，`unverified` 保持 NULL） |
## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_sop_assignments_sopId`
- `idx_sop_assignments_targetExecutorId_status`
- `idx_sop_assignments_status_createdAt`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[agent-media](agent-media.md) · [sop-clarification](sop-clarification.md) · [sop-version](sop-version.md) · [sop](sop.md)
