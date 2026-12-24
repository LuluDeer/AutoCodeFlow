# agent-plan 模块 — Plan 计划卡与授权范围绑定（Agent Plan Cards）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/agent-plan

## 职责与权限边界

会话内进入/退出 Plan 模式并以「计划卡」绑定批准后的工具与路径授权范围（`allowedScope`）。控制器类级 `@Roles(ADMIN, USER)` + `JwtAuthGuard`，归属复用 `agent-session-ownership`（非本人与不存在同形 404）。`/agent-plan` 已纳入 `JWT_ONLY_API_KEY_PATHS`。工具执行统一入口 `tool-executor.service.ts` 调用纯函数守卫 `plan-grant-guard.ts` 做范围收口。

## 端点

- POST `/agent-plan/sessions/:sessionId/enter`、POST `/agent-plan/sessions/:sessionId/exit` — 进入 / 退出 Plan 模式（退出恢复原 `baseMode` 并清除授权快照）
- GET `/agent-plan/sessions/:sessionId/active`、GET `/agent-plan/cards/:id` — 当前活跃卡与授权摘要 / 计划卡详情
- POST `/agent-plan/cards/:id/approve` — 批准计划卡（比对 `digest` 防 TOCTOU，批准范围只能收紧为提案子集，CAS 抢占并写 HMAC `grantHash`）
- POST `/agent-plan/cards/:id/reject` — 驳回计划卡（`proposed → rejected` CAS）

## 数据表与一致性

- 迁移 `1790000000286-CreateAgentPlanCards`：表 `agent_plan_cards`（含 `version` 乐观锁、JSONB 步骤/范围），partial 唯一索引 `uq_agent_plan_cards_active_session` 保证同会话至多一张活跃卡。
- 授权快照用 `COALESCE(contextJson,'{}'::jsonb) ||` 原子合并写入并保留无关键；`grantHash = HMAC-SHA256(AGENT_PLAN_GRANT_SECRET, canonicalJson(...))` 防直接改库扩权；未配置密钥时回落内置常量，生产必须配置独立密钥。
- 真 PG 隔离库 `autoflow_w4_plan` 实测越权 404、摘要 TOCTOU、白名单/前缀/`..` 逃逸、快照篡改拒绝与并发批准 9 场景通过。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/workbench-plan/PlanCardPanel.tsx`（props `{ sessionId, compact? }`，i18n 单元 `agentPlan`）。
- 最高验收级别第 3 级（真实 PG + 守卫纯函数单测与宿主相邻测试），未做浏览器交互验证；生产部署需配置 `AGENT_PLAN_GRANT_SECRET`。
