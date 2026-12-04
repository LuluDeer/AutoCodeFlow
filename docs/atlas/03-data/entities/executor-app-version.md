# ExecutorAppVersion 实体（`executor_app_versions` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/executor/entities/executor-app-version.entity.ts`

## 所属模块与源文件

- 模块：executor（`apps/admin-api/src/modules/executor/entities/`）
- 源文件：`apps/admin-api/src/modules/executor/entities/executor-app-version.entity.ts`

## 表名

`executor_app_versions`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `executorId` | uuid | — | 事实所属执行器行（心跳按指纹/地址解析出的行身份，恒非空） |
| `applicationId` | uuid | — | 部署时的 applicationId（心跳契约的 appId） |
| `currentVersion` | varchar | nullable | 设备 current 软链指向的版本 |
| `currentReleaseKey` | varchar | nullable | current 软链指向的 release 目录名（版本 + 部署 ID 后缀） |
| `retainedVersions` | jsonb | nullable | 设备 releases/ 下仍保留的版本集合（prune 后快照 |
| `runMode` | varchar | nullable | once/daemon/scheduled（varchar 承载，枚举扩值免 ALTER，先例 app_deployment_events.… |
| `lastDeployedAt` | timestamptz | nullable | 最近一次部署完成时刻（设备上报） |
| `t` | timestamptz | — | 本行事实的最后落库时刻 |
| `createdAt` | timestamptz | — | — |
| `updatedAt` | timestamptz | — | — |
| `lastReportedAt` | timestamptz | default `now()` | 本行事实的最后落库时刻，**只在行内容真的变化时刷新**（幂等心跳不重写）。它不是设备活性——设备还在不在上报看 `executors.lastHeartbeat` |
## 索引与约束

类级 `@Index`（以源码为准）：

- `UQ_executor_app_versions_executor_application`
- `idx_executor_app_versions_application`

## 关系

| 属性 | 类型 | 目标实体 | 删除策略 |
|---|---|---|---|
| `executor` | ManyToOne | Executor | CASCADE |
| `application` | ManyToOne | Application | CASCADE |

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[executor-metrics-history](executor-metrics-history.md) · [executor-user-binding](executor-user-binding.md) · [executor](executor.md)
