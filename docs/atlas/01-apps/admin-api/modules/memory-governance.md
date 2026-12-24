# memory-governance 模块 — 记忆治理：重要度、合并、归档与恢复（Memory Governance）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-24 · 对应代码: apps/admin-api/src/modules/memory-governance

## 职责与权限边界

在 `memory` 表新增重要度、生命周期状态与 supersede 指向字段之上，提供记忆重要度自动评分、近重复冲突候选发现与合并、归档与恢复。归档/合并后的记忆不再进入普通召回（`memory.service.ts` 4 套召回谓词过滤 `status='active'`，排序追加 `importance DESC` 同分决胜）。控制器写端点声明 `@WriteGuard("memory-governance", { scope: "authenticated" })`，service 内校验归属/权限；路径 `memory-governance` 已纳入 `JWT_ONLY_API_KEY_PATHS`。

## 端点

- GET `/memory-governance/stats`、`/memory-governance/conflicts`、`/memory-governance/memories` — 治理统计、冲突候选与记忆列表
- POST `/memory-governance/auto-score`、`/memory-governance/merge` — 重要度自动评分与冲突记忆合并（supersede）
- POST `/memory-governance/:id/archive`、`/memory-governance/:id/restore` — 归档与恢复记忆（已 superseded 不可直接恢复）
- 既有接口路径与签名零改动；本模块业务错误码为 `memory_governance.*` 小写点分字面量，由模块内异常类自包含渲染中英文消息。

## 数据表与一致性

- 迁移 `1790000000288-AddMemoryImportanceAndStatus`：给 `memory` 表加 `importance`（默认 0.5 NOT NULL）、`status`（默认 `'active'` NOT NULL，`chk_memory_status` CHECK）与 `supersededById`（可空 uuid）及 2 个显式命名索引；down() 用独立字面量 DROP 语句，up/down 对称。
- 合并与状态变更做版本/状态条件校验，并发合并仅一路成功。
- 真 PG 隔离库 `autoflow_w4_mem` 实测迁移 up→revert×2→up 闭环与 4 个业务场景通过；既有 `role-task-memory.real-pg.spec.ts` 建表夹具已同步执行 0288 迁移，memory 模块回归测试 151 例通过。

## Web 入口与验收说明

- 前端面板：`apps/admin-web/src/pages/memory-hub/governance/MemoryGovernancePanel.tsx`（独立路由 `/memory-governance`，可传可选 `employeeId`，i18n 单元 `memoryGov`）。
- 审计 action：`memory_governance.auto_score / merge / archive / restore` 已登记标签与 audit.md；最高验收级别第 3 级，未做浏览器点击验证。


## Wave 5 增量（2026-12-24，R42）

- **错误码收编全局目录**：原 6 个本地 `memory_governance.*` 字面量码改为全局标准码 `MEMORY_GOVERNANCE_NOT_FOUND`(404) / `MEMORY_GOVERNANCE_SELF_MERGE`(400) / `MEMORY_GOVERNANCE_ALREADY_SUPERSEDED`(409) / `MEMORY_GOVERNANCE_INVALID_TARGET`(400) / `MEMORY_GOVERNANCE_VERSION_CONFLICT`(409) / `MEMORY_GOVERNANCE_INVALID_STATUS`(409)，统一抛 `AppError`（分片 `catalog/memory-governance-codes.ts`，HTTP status 不变；注意客户端可见的 `errorCode` 字符串已切换）。
- **写入审阅门**：迁移 `1790000000291-AddMemoryPendingReviewStatus` 将 `memory.status` CHECK 扩为四态含 `'pending_review'`（down 先把存量 `pending_review` 更新为 `active` 再重建三态 CHECK）。新增审阅端点 `GET /memory-governance/pending` 与 `POST /memory-governance/:id/submit-review`（转 `pending_review`）、`POST :id/approve-review`（转 `active`）、`POST :id/reject-review`（转 `archived`），均 `@HttpCode(200)` 配类型化响应 DTO，未通过审阅的 `pending_review` 记忆不会被 `memory.service` 普通召回命中；审计新增 `memory_governance.review_submit` / `review_approve` / `review_reject`（`resource="memory"`）。前端「待审」Tab 支持通过/驳回。真 PG `verify-w5-mem.spec.ts` 4/4 通过。
