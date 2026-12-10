# employee 模块 — 数字员工（Phase 0 / Phase 1 工位 v1）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-10 · 对应代码: apps/admin-api/src/modules/employee

## 职责

数字员工（无人值守 Agent）的实体与版本发布：员工 CRUD、版本（人格 / 能力集 / 记忆策略 / 审批策略）草稿与发布、归档，以及 `employee_trigger` 定时触发器。发布版本会重建定时触发器并切换 `employee.current_version_id`；归档员工不可再新建版本或发布。

## 目录结构与关键文件

```text
modules/employee/
├── employee.module.ts          装配（entity / service / controller / trigger）
├── employee.controller.ts     @Controller("employees")：CRUD + 版本 + 发布/归档
├── employee.service.ts        员工 CRUD / 归档守卫
├── employee-version.service.ts 版本草稿 / 发布（事务内切换 current_version_id 与触发器重建）
├── employee-desk.controller.ts @Controller("employee-desk")：使用者读面 + 员工会话闸门
├── employee-desk.service.ts   我的可用员工 / 启动员工会话 / 我的员工会话历史
├── employee-grant.service.ts  授权 CRUD + 收窄触发器翻译 + findActiveForUser
├── employee-thread.service.ts 会话锚点（锁版本 / 会话级 S）/ 历史 / 终态 sweep
├── entities/                  Employee / EmployeeVersion / EmployeeTrigger / EmployeeGrant / AgentThread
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

## 路由（controller 前缀 `employee-desk`，员工工位 v1）

> 独立前缀是为了避开 `EmployeeController` 的 `@Get(":id")` 路由吞噬。三个端点均 `@Roles(ADMIN, USER)`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/employee-desk` | 我的可用员工（published 员工 + published 版本 + active 未过期 grant + E∩G 非空），`lastActiveAt DESC NULLS LAST, name ASC`，默认 50 / 上限 100 |
| POST | `/employee-desk/:employeeId/sessions` | 以员工身份开 `employee_chat` 会话（服务端闸门，见下），201 |
| GET | `/employee-desk/:employeeId/sessions` | 我的该员工会话历史（**不要求当前仍有 grant**），默认 20 / 上限 100 |

## 关键机制

- **发布原子性**：状态变更与触发器重建在同一事务内，失败整体回滚（`bbece6c1`）。
- **归档守卫**：归档员工不可新建版本 / 发布（`b3787967` 补后端守卫；前端发布入口同口径禁用，R282-D）。
- **工位会话闸门（R338）**：`POST /employee-desk/:employeeId/sessions` 逐条执行 11 步——参数校验 → 员工/版本 published（否则 409 `EMPLOYEE_NOT_PUBLISHED`）→ active grant（否则 403 `EMPLOYEE_GRANT_MISSING`）→ `E∩G` 非空（否则 403 `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`）→ 能力 key 存在（否则 400 `EMPLOYEE_CAPABILITY_NOT_FOUND`）→ 建会话（`scope={}`，persona/instruction/capabilitySet 快照进 context）→ 建线程（锁版本、`principalKind='user'`、`sessionCapabilities=E∩G`、`sessionResourceScope=project:<id>|global`）→ **线程失败先 `finish('failed')` 再抛原错**（照抄 `EmployeeRunService` 清理纪律）→ `sendMessageAndResume` 唯一写入口 → best-effort 审计 `employee.session.start`。
- **employee_chat 工具面**：`SESSION_TOOL_ALLOWLIST["employee_chat"]` = 只读工具集（与 `ops_watch` 同口径）。v1 刻意不含写/外发/删除/部署/触发类工具；工具级 E∩G∩S 求值审计留到下一片。
- **`scope = {}` 是显式边界**：资源绑定工具（按 task/application id 读）一律拒绝，员工只能用非资源读工具与对话；不假装「员工能操作一切」。
- **Phase 1 表结构（ADR-047）**：`employee_grant` / `node` / `agent_thread` / `memory` 四张表由迁移 `1790000000211` 建立，只建表不接代码路径；D-42 收窄触发器与 D-41 隔离 CHECK 已生效。
- **平台限制（易踩）**：`agent_sessions` 的时间列是**带引号的驼峰** `"createdAt"`（`@CreateDateColumn()` 无 name），手写 SQL 必须写 `s."createdAt"`；`agent_thread` 则是显式 snake_case（`last_active_at` / `session_id`）。两者口径不同，混写会得到 `column does not exist`。
