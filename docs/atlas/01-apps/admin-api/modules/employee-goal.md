# employee-goal 模块 — 员工目标与里程碑（Goal & Milestone）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/employee-goal

## 职责与权限边界

负责员工长期目标的创建、五态状态机流转（draft/active/paused/waiting_user/completed/cancelled 中的非终态互转）与里程碑进度汇总。

权限：ADMIN 全量；普通 USER 需对员工持有效 `employee_grant` 或为创建者。不可见与不存在统一 404，防 id 枚举。写面无 API Key 主体（`employee-goals` 在 `JWT_ONLY_API_KEY_PATHS`）。

## 端点

- GET /employee-goals/accessible-employees — 当前用户可访问员工下拉
- GET /employee-goals / POST /employee-goals — SQL 分页列表 / 创建目标（同时写里程碑）
- GET /employee-goals/:id / PATCH /employee-goals/:id — 详情（含里程碑与 suggestComplete）/ 基本信息更新
- POST /employee-goals/:id/transition — 状态流转（条件 UPDATE CAS，冲突 409 `GOAL_VERSION_CONFLICT`）
- POST /employee-goals/:id/milestones、PATCH/DELETE /employee-goals/milestones/:milestoneId、POST .../toggle — 里程碑维护与勾选

## 数据表与一致性

- 主表：`employee_goals`；关联表/存储：`employee_goal_milestones`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- 进度重算在事务内完成：分母剔除 skipped 里程碑，`round(done / effective * 100)` 限幅 0..100；里程碑全 done/skipped 不自动收口目标，只回 `suggestComplete` 提示。审计 action 前缀 `employee_goal.*`，fail-open 写入。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `employee-goals`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
