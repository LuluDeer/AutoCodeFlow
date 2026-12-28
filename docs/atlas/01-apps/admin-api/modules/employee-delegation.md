# employee-delegation 模块 — 跨员工内部委派（Internal Delegation）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/employee-delegation

## 职责与权限边界

负责一个数字员工向另一个数字员工发起任务/上下文交接的单据状态机（pending / accepted / completed / rejected / cancelled）与事件时间线。

权限：propose 需源员工 grant；accept/reject 需目标员工 grant；complete 需任一端 grant；cancel 仅发起人或 ADMIN；API Key 机器主体显式拒绝。

## 端点

- POST /employee-delegations — 发起委派
- GET /employee-delegations — sent/received/all 视角 + 状态/员工筛选 SQL 分页
- GET /employee-delegations/:id — 详情 + 最近 50 条事件
- POST /employee-delegations/:id/accept|reject|complete|cancel — 状态流转（均带 `WHERE status + version` CAS）

## 数据表与一致性

- 主表：`employee_delegations`；关联表/存储：`employee_delegation_events`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- accept 在 CAS 单赢家后调用既有 `WorkItemService.create`（`source=peer`，dedupeKey `delegation:<id>`）创建工作项并回写 `workItemId`，写事件表。当前接受后的工作项为 `created` 初始态，派发链自动拉起属后续增强；CAS 与工作项创建未包同一事务。审计 action `employee-delegation.*`。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `employee-delegations`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
