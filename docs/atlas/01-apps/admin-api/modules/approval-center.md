# approval-center 模块 — 统一审批中心与 SLA 催办（Approval Center）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/approval-center

## 职责与权限边界

把多来源待审批事项（`agent_approval` 工具审批、`employee_grant_request` 员工授权申请）合并为数据库层 UNION ALL 分页待办，并提供受控批量决策与 SLA 催办升级规则。

全部端点 ADMIN + JWT（`/approval-center` 在 `JWT_ONLY_API_KEY_PATHS`），跨模块底层审批 service 经 `ModuleRef.get(..., { strict:false })` 惰性解析（`AgentModule` 已导出 `AgentApprovalsService`）。

## 端点

- GET /approval-center/items — 跨源待办列表（来源/关键词/最小等待分钟筛选，SQL 排序分页）
- POST /approval-center/batch-decision — 批量批准/拒绝（去重 ≤50、并发 5、逐项调底层 service 返回部分成功汇总）
- GET/POST /approval-center/sla-rules、PATCH/DELETE /approval-center/sla-rules/:id — SLA 催办规则 CRUD（DELETE 为 204）

## 数据表与一致性

- 主表：`approval_sla_rules`；关联表/存储：`approval_escalation_events`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- SLA 扫描每分钟一轮（leader 门禁 + guardedCron），账本按 `(ruleId, source, targetId, bucketIndex)` 唯一索引去重，只有首次插入成功才发通知，**只催办不改业务状态**。已知边界：Agent 批量路径直接走底层 `decide`，未复刻 controller 层的会话恢复入队（由既有 wakeup 探针兜底）。审计 action `approval_center.batch_decision`。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `approval-center`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
