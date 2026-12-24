# employee-duty 模块 — 值守职责 charter 与执行账本（Employee Duty）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/employee-duty

## 职责与权限边界

把数字员工的周期性值守职责定义为结构化 charter（范围类型与引用、动作类型、5–1440 分钟巡检周期、预算配额、冷却与启停状态），按 cron 认领或手动触发执行，落运行账本并发送通知。控制器类级 `JwtAuthGuard` + `@Roles(ADMIN)`，全部端点仅管理员可用；路径 `employee-duty` 已纳入 `JWT_ONLY_API_KEY_PATHS`。并发认领与状态更新走条件更新防重复执行；通知与审计为 `@Optional()` 旁路，缺失时不阻断主流程；审计写 `employee_duty_charter` 资源与 `employee_duty.charter.*` 5 个 action。

## 端点

- GET `/employee-duty`、POST `/employee-duty` — charter 分页查询与新建（含参数/范围校验）
- GET `/employee-duty/:id`、PATCH `/employee-duty/:id`、DELETE `/employee-duty/:id` — 详情、乐观锁 CAS 更新（版本冲突 409）与删除
- POST `/employee-duty/:id/toggle`、POST `/employee-duty/:id/run` — 启停切换与手动触发值守运行
- GET `/employee-duty/:id/runs` — 该职责的执行账本记录查询

## 数据表与一致性

- 迁移 `1790000000287-CreateEmployeeDutyCharters`：两表 `employee_duty_charters` 与 `employee_duty_runs`（驼峰加双引号列名与实体一致，up 建索引、down 逆序 DROP INDEX→DROP TABLE 对称）。
- 列名含 `budgetQuotaLimit`、`unitUsage`（为符合凭据列命名守卫由初稿 `budgetTokensLimit`/`tokenUsage` 改名）；`run_skill` 动作当前未开放，显式记 failed 不假成功。
- 本地业务错误码 `EMPLOYEE_DUTY_*` 9 个已同步并入全局 `ERROR_CATALOG`（`EMPLOYEE_DUTY_CODES` 分片），异常类本地表保持同源文案。
- 真 PG 隔离库 `autoflow_w4_duty` 实测 4 场景通过（CRUD+CAS 409、运行落账与通知副作用、cron 并发认领去重与冷却/禁用短路、迁移对称与索引核对），后端单测 7 例通过。

## Web 入口与验收说明

- 前端页面：`apps/admin-web/src/pages/employee-duty/EmployeeDutyPage.tsx`（default export，独立 ADMIN 路由 `/employee-duty`，含新建/编辑弹窗与运行记录抽屉；i18n 单元 `employeeDuty`）。
- 最高验收级别第 3 级（真实 PG 落库与并发认领断言），未做浏览器点击路径验证。


## Wave 5 增量（2026-12-24，R42）

- **开放 `run_skill` 真实执行载体**：不再一律记 failed；`actionType='run_skill'` 先查 `capabilities` 技能存在且启用，再落一条 `ops_watch` 真实 `agent_sessions` 行并投递 `AGENT_QUEUE_NAME` 队列任务（`jobId=session.id`），同步链路不等 Agent 跑完即记触发成功；技能不存在/停用/载体异常如实记 `failed`（`sanitizeError` 截断 500 字、不回显密钥）。通过 `ModuleRef.get(..., { strict: false })` 惰性取 `AgentSessionService` 避免模块环（模块环数仍 1）。
- **并发认领去重（0 新迁移，退还预留号 0292）**：`reserveCooldown` 单行原子条件 UPDATE 认领 `lastRunAt` 冷却窗口（处理 TypeORM UPDATE 返回元组 `[rows, affected]`），叠加运行账本 `dedupeKey` 唯一索引 `ON CONFLICT DO NOTHING`；真 PG 实测 3 并发手动 `/run` 仅 1 `succeeded` + 2 `skipped_cooldown`、只产 1 条会话行。边界：BullMQ 异步入队后由 Agent worker 执行的真实模型结果未在 standalone harness 内等待。
- 动作配置拆分为嵌套 DTO（`DutyActionConfigDto`/`TargetDto`/`TemplateDto`）进 OpenAPI，前端表单开放 `run_skill` 目标配置；`toggle` 保持显式 200。真 PG `verify-w5-duty.spec.ts` 3/3 通过。
