# ExecutionArtifactRow 实体（`execution_artifacts` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/artifacts/entities/execution-artifact.entity.ts`

## 所属模块与源文件

- 模块：artifacts（`apps/admin-api/src/modules/artifacts/entities/`）
- 源文件：`apps/admin-api/src/modules/artifacts/entities/execution-artifact.entity.ts`

## 表名

`execution_artifacts`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `executionId` | uuid | — | 所属执行（清单随终态回调上报，文件字节在 uploads/artifacts/<execId>/） |
| `taskId` | uuid | — | 冗余自执行行（task_executions.taskId）——按任务查产物不必回连执行表 |
| `applicationId` | uuid | nullable | 冗余自任务行（tasks.applicationId），可空：任务可不挂应用 |
| `name` | varchar(255) | — | 产物裸文件名（与 jsonb 清单条目同源，SAFE_ARTIFACT_NAME_RE 校验过） |
| `size` | integer | — | 字节数（与 jsonb 清单条目同源） |
| `sha256` | varchar(64) | — | 存储字节的 sha256（与 jsonb 清单条目同源） |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `UQ_execution_artifacts_execution_name`
- `idx_execution_artifacts_task`
- `idx_execution_artifacts_application`
- `idx_execution_artifacts_task_created_at_id`
- `idx_execution_artifacts_application_created_at_id`

## 关系

| 属性 | 类型 | 目标实体 | 删除策略 |
|---|---|---|---|
| `execution` | ManyToOne | TaskExecution | CASCADE |

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
