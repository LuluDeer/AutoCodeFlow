# ExecutionFinalization 实体（`execution_finalizations` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/task/entities/execution-finalization.entity.ts`

## 所属模块与源文件

- 模块：task（`apps/admin-api/src/modules/task/entities/`）
- 源文件：`apps/admin-api/src/modules/task/entities/execution-finalization.entity.ts`

## 表名

`execution_finalizations`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `taskId` | uuid | — | 冗余的任务 id（快照语义，**不加 FK**）：sweep 的门禁子查询只按执行维度走， 本列服务运维查询「这个任务下哪些执行已留收尾记录… |
| `attempt` | int | default 0 | 收尾尝试序号（0 起，upsert 时由 SQL `attempt + 1` 自增，无读改写） |
| `leaseOwner` | varchar(255) | nullable | 收尾租约持有者（`<hostname>:<pid>`） |
| `leaseExpiresAt` | timestamptz | nullable | 租约到期时刻（收尾那一刻取 now + 30s） |
| `controllerBootId` | varchar(64) | nullable | 控制面进程启动标识（每次 boot 一个随机值） |
| `t` | jsonb | — | 收尾历史（jsonb 数组，只追加不回改 |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |
| `kind` | varchar(32) | NOT NULL | 收尾记录类型：`stale_finalization`（本次清扫**赢得**收尾，与终态同一事务写入，恰好一条由终态门 winner 语义保证）/ `finalization_deferred`（门禁拒绝收尾，行保持 RUNNING 且不写租约；同因同 successor 的重复拒绝被 `recoveryHistory @>` 折叠成一条） |
| `recoveryHistory` | jsonb | default `[]` | 收尾历史，**只追加不回改**；条目类型 `ExecutionFinalizationHistoryEntry`（`kind` 判别） |
## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_execution_finalizations_task_id`

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[execution-log-line](execution-log-line.md) · [task-execution](task-execution.md) · [task-version](task-version.md) · [task](task.md)
