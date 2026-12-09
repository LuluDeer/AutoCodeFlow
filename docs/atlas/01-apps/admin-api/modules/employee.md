# employee 模块 — 数字员工（Phase 0）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-09 · 对应代码: apps/admin-api/src/modules/employee

## 职责

数字员工（无人值守 Agent）的实体与版本发布：员工 CRUD、版本（人格 / 能力集 / 记忆策略 / 审批策略）草稿与发布、归档，以及 `employee_trigger` 定时触发器。发布版本会重建定时触发器并切换 `employee.current_version_id`；归档员工不可再新建版本或发布。

## 目录结构与关键文件

```text
modules/employee/
├── employee.module.ts          装配（entity / service / controller / trigger）
├── employee.controller.ts     @Controller("employees")：CRUD + 版本 + 发布/归档
├── employee.service.ts        员工 CRUD / 归档守卫
├── employee-version.service.ts 版本草稿 / 发布（事务内切换 current_version_id 与触发器重建）
├── entities/                  Employee / EmployeeVersion / EmployeeTrigger
└── trigger/                   定时触发器扫描与执行（employee_run 会话）
```

## 路由（controller 前缀 `employees`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/employees` | 列表 |
| POST | `/employees` | 新建员工 |
| GET / PATCH | `/employees/:id` | 详情 / 更新 |
| POST | `/employees/:id/archive` | 归档（停用触发器、禁止发布） |
| GET / POST | `/employees/:id/versions` | 版本列表 / 新建草稿 |
| GET / PATCH | `/employees/:id/versions/:vid` | 版本详情 / 更新草稿 |
| POST | `/employees/:id/versions/:vid/publish` | 发布（归档员工 400） |

## 关键机制

- **发布原子性**：状态变更与触发器重建在同一事务内，失败整体回滚（`bbece6c1`）。
- **归档守卫**：归档员工不可新建版本 / 发布（`b3787967` 补后端守卫；前端发布入口同口径禁用，R282-D）。
- **Phase 1 表结构（ADR-047）**：`employee_grant` / `node` / `agent_thread` / `memory` 四张表由迁移 `1790000000211` 建立，只建表不接代码路径；D-42 收窄触发器与 D-41 隔离 CHECK 已生效。
