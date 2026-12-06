# AppDeploymentEvent 实体（`app_deployment_events` 表）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-04 · 对应代码: `apps/admin-api/src/modules/application/entities/app-deployment-event.entity.ts`

## 所属模块与源文件

- 模块：application（`apps/admin-api/src/modules/application/entities/`）
- 源文件：`apps/admin-api/src/modules/application/entities/app-deployment-event.entity.ts`

## 表名

`app_deployment_events`

## 字段表

| 列名 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | uuid (generated) | PK | — |
| `applicationId` | uuid NOT NULL | FK → `applications.id`，ON DELETE CASCADE | 2026-12-06 真库核对 `confdeltype='c'`；应用硬删会级联删除事件历史（决策待定，见 [application 模块页](../../01-apps/admin-api/modules/application.md)） |
| `deploymentId` | uuid | nullable | 触发本事件的部署行 id |
| `executorId` | inferred | nullable | — |
| `executorAddress` | inferred | nullable | — |
| `eventType` | varchar | — | AppDeploymentEventType（varchar 承载，同部署行 triggerType 的枚举风格 ——避免 PG enum … |
| `deployedVersion` | inferred | nullable | 动作发生时的版本事实（deploy/upgrade 写 app.version |
| `triggerType` | inferred | nullable | 动作语义（DeploymentTriggerType：manual/upgrade/rollback/approval） |
| `operator` | inferred | nullable | 操作人（JWT 用户名 |
| `detail` | jsonb | nullable | 短事实快照（reason/runMode/deletedStatus 等标量 |
| `createdAt` | timestamptz | — | — |

## 索引与约束

类级 `@Index`（以源码为准）：

- `idx_app_deployment_events_application_created`
- `idx_app_deployment_events_application_type`

## 关系

| 属性 | 类型 | 目标实体 | 删除策略 |
|---|---|---|---|
| `application` | ManyToOne | Application | CASCADE |

## 相关文档

- 数据层总览：[03-data/README](../../README.md)
- 同模块实体：[app-deployment](app-deployment.md) · [application-version](application-version.md) · [application](application.md) · [mutex-group](mutex-group.md) · [webhook-delivery](webhook-delivery.md)
