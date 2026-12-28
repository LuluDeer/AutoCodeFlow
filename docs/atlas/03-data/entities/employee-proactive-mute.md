# EmployeeProactiveMute 实体（employee_proactive_mute 表）— 用户级静音开关

> 所属: docs/atlas/03-data/entities · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/employee/proactive/entities/employee-proactive-mute.entity.ts

## 所属模块与源文件

- 模块：[employee 模块](../../01-apps/admin-api/modules/employee.md)（`apps/admin-api/src/modules/employee/proactive/`）
- 源文件：`apps/admin-api/src/modules/employee/proactive/entities/employee-proactive-mute.entity.ts`
- 迁移：`1790000000252-CreateEmployeeProactiveReport`
- 定位：Phase 3 主动汇报的**用户意志**——「我不要再收到这个员工的主动汇报」

## 表名

`employee_proactive_mute`

## 字段表

主键 `id: uuid`（`@PrimaryGeneratedColumn("uuid")`）。

| 列名 | 类型 | 说明 |
|---|---|---|
| `employee_id` | uuid NOT NULL，FK → `employee(id)` CASCADE | 被静音的员工 |
| `user_id` | int NOT NULL，FK → `users(id)` CASCADE | 表态的用户 |
| `muted` | boolean NOT NULL default false | true = 只落汇报记录、不推送站内通知 |
| `updated_by` | varchar(64) nullable | 最后改动者（用户名快照，便于运营回答「谁关的」） |
| `created_at` / `updated_at` | timestamptz | TypeORM 时间列 |

## 索引与约束

| 索引/约束 | 定义 | 说明 |
|---|---|---|
| `uq_employee_proactive_mute_scope` | UNIQUE `(employee_id, user_id)` | 员工 × 用户一格，写面是 upsert 语义 |
| `idx_employee_proactive_mute_user` | `(user_id)` | 按用户取全部静音偏好 |
| FK | `employee_id` → employee（CASCADE）、`user_id` → users（CASCADE） | 级联清理 |

## 关系

- **引用**：[employee 模块](../../01-apps/admin-api/modules/employee.md) 的 `employee` 与 [users](user.md)。
- **被引用**：无表引用它；消费方是 `EmployeeProactiveReportService.isMuted`。

## 生命周期与写入方

- **创建/更新**：`PUT /employee-proactive/:employeeId/mute`（`EmployeeProactiveReportService.setMute`）——先 `save`，并发双建由唯一索引仲裁（23505）后退回条件 `update`。
- **默认无行**：没有行 = 未表态 = **不静音**。发布员工或创建授权时**不**预插默认行——否则「没人表态」会被写成「有人表过态」。
- **删除**：无删除入口（用户只会关回 `muted=false`，保留改动痕迹）。

## 常见改动场景

1. **加静音粒度**（按信号静音）：加 `signal` 列并把它并入唯一索引（需迁移），判定处先按 (员工,用户) 再按信号收窄。
2. **加静音到期**：加 `muted_until` 时间列，判定处读它；不要在 `muted` 上复载两种语义。
3. 相关流程：[employee 模块](../../01-apps/admin-api/modules/employee.md) 的「主动汇报」一节。
