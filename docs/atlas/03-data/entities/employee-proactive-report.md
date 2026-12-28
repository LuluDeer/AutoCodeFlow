# EmployeeProactiveReport 实体（employee_proactive_report 表）— 主动汇报的每一次尝试（含被抑制的）

> 所属: docs/atlas/03-data/entities · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/employee/proactive/entities/employee-proactive-report.entity.ts

## 所属模块与源文件

- 模块：[employee 模块](../../01-apps/admin-api/modules/employee.md)（`apps/admin-api/src/modules/employee/proactive/`）
- 源文件：`apps/admin-api/src/modules/employee/proactive/entities/employee-proactive-report.entity.ts`
- 迁移：`1790000000252-CreateEmployeeProactiveReport`（两表四索引的唯一 DDL 事实源）
- 定位：Phase 3「主动性与协作」的**最小主动闭环**——员工按事件主动汇报，但同一用户同一员工 24 小时内默认最多 1 条

## 表名

`employee_proactive_report`

## 字段表

主键 `id: uuid`（`@PrimaryGeneratedColumn("uuid")`）。

| 列名 | 类型 | 说明 |
|---|---|---|
| `employee_id` | uuid NOT NULL，FK → `employee(id)` CASCADE | 发起汇报的员工 |
| `user_id` | int NOT NULL，FK → `users(id)` CASCADE | 收件人（`users.id` 是 integer，ADR-047 §6 C-1） |
| `signal` | varchar(32) NOT NULL | 信号词表值：`work_item_failed` / `budget_exceeded` / `sla_timeout` / `approval_overdue` |
| `report_class` | varchar(16) NOT NULL | `urgent` 异常即时 / `routine` 普通进展 |
| `subject_id` | varchar(128) nullable | 主体标识（工作项 / 会话 / 决策单 id）；空 = 信号级汇总，不参与去重 |
| `title` | varchar(200) NOT NULL | 汇报标题（已过出站脱敏闸） |
| `body` | text NOT NULL | 汇报正文（已过出站脱敏闸） |
| `status` | varchar(32) NOT NULL | `sent` / `suppressed_rate_limited` / `suppressed_muted`；**抑制行照样落库** |
| `suppress_reason` | varchar(200) nullable | 抑制原因（人可读）；`sent` 行恒为空 |
| `window_started_at` | timestamptz NOT NULL | 本次判定所用窗口起点快照（审计要回答「当时按哪段窗口算的」） |
| `created_at` / `updated_at` | timestamptz | TypeORM 时间列 |

## 索引与约束

| 索引/约束 | 定义 | 说明 |
|---|---|---|
| `idx_employee_proactive_report_window` | `(employee_id, user_id, status, created_at DESC)` | 24 小时频率上限的计数查询逐列命中 |
| `idx_employee_proactive_report_user_created` | `(user_id, created_at DESC)` | 用户读面（我的汇报列表） |
| `uq_employee_proactive_report_subject` | UNIQUE `(employee_id, user_id, signal, subject_id)` **WHERE subject_id IS NOT NULL** | 同一主体只落一行：扫描器每 10 分钟重新推导同一批失败工作项不会变成每轮一条 |
| FK | `employee_id` → employee（CASCADE）、`user_id` → users（CASCADE） | 员工或用户被删时汇报记录一并清理（不保留孤儿打扰记录） |

## 关系

- **引用**：[employee 模块](../../01-apps/admin-api/modules/employee.md) 的 `employee` 与 [users](user.md)。
- **被引用**：无表引用它；消费方是 `EmployeeProactiveReportService`（写入与读面）与 `EmployeeProactiveSweepService`（信号来源）。

## 生命周期与写入方

- **创建**：只有 `EmployeeProactiveReportService.ingest` 一个写入口——三层闸门（白名单 → 静音 → 频率上限）决定 `status`，**任何一次尝试都落行**。
- **不更新**：记录是事实，抑制原因不可回改；用户静音开关变更走另一张表。
- **读取**：`GET /employee-proactive/:employeeId/reports`（只返回本人的行，抑制行也在内）。
- **删除**：仅随员工/用户级联删除，无手工清理入口。

## 常见改动场景

1. **加信号**：`PROACTIVE_SIGNALS` 加值（varchar 无迁移）+ 扫描器加一类来源 + `PROACTIVE_SIGNAL_LABELS` 加中文名 + 前端 `empDetail.proactive.signal.*` 词条。
2. **改频率口径**：改 `employee.proactive.*` 配置（不改表），判定纯函数在 `proactive-signal.ts` 的 `decideDispatch`。
3. **去掉主体去重**：删 `uq_employee_proactive_report_subject`（会让扫描器每轮重复落行，需同时改成游标式扫描）。
4. 相关流程：[员工主动汇报](../../08-workflows/troubleshooting/README.md) 与 [employee 模块](../../01-apps/admin-api/modules/employee.md) 的「主动汇报」一节。
