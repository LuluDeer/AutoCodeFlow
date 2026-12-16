# 数字员工 Phase 2 任务书：role / task 两域记忆完整实现

> **状态**：已实现（2026-12-14；role/task 4 端点、memory 真 PG 7 suites/145）· **来源**：[数字员工专项规划](digital-employee-program.md) Phase 2 / D-17 / D-22
> **上游已交付**：private 域读写与升格审批（M7 / M16）、team 域读与上下文注入（M17）与升格通知（M20）；本切片只补 role / task 两域。
> **验收级别**：真 PG + 真 Nest HTTP

## 0. 命题与边界

四域记忆里 `private` / `team` 已交付；本切片让 `role`（岗位共享只读）和 `task`（线程级 TTL）也真实可用，并明确「**先过滤后召回**」：隔离谓词必须进 SQL WHERE，不能先按 employee 召回再在内存里过滤。

**不做**：记忆检索向量化（ADR-047 §2.4 明确前置 pgvector 镜像不满足，推迟）、岗位记忆自动从 SOP 生成、task 记忆跨线程共享、team 域再改造。

## 1. 数据与隔离契约（复用 211 迁移，零新表）

`memory` 表已含四域 CHECK：
- `scope='role'` ⇒ `owner_user_id / team_id / thread_id` 均 NULL；
- `scope='task'` ⇒ `thread_id` 非 NULL，`owner_user_id` 为 NULL（所有权通过 `agent_thread.user_id` 只读投影）；
- `ttl_at` 用于 task 域 TTL。

所有查询 SQL 的 WHERE 必须**同时**含 `employee_id`、`scope`，task 还要含 `thread_id` 归属于当前用户 + `(ttl_at IS NULL OR ttl_at > now())`，role 还要含 active grant/ADMIN 前置校验；关键词检索 `content ILIKE '%' || escapeLikePattern(q) || '%' ESCAPE '\'` 追加在 WHERE 之后。

## 2. API 契约

| 方法 | 路径 | 鉴权 | 语义 |
|---|---|---|---|
| GET | `/employees/:id/memories/role` | JWT + active grant 或 ADMIN | 岗位共享记忆列表；`q?` + 分页，按 createdAt DESC,id DESC |
| POST | `/employees/:id/memories/role` | ADMIN | body `{content: string≤4000, sensitivity: 'public'\|'internal'}` → 201 `MemoryResponseDto`；sensitive 400 `VALIDATION_FAILED` |
| GET | `/employees/:id/memories/task` | JWT（只返回**本人线程**的 task 记忆） | `threadId?` / `q?` / 分页；过期 TTL 不可见 |
| POST | `/employees/:id/memories/task` | JWT + active grant | body `{threadId: uuid, content≤4000, sensitivity?, ttlSeconds?}` → 201；校验 thread 属于该 employee 且 `user_id=当前用户`、`principal_kind='user'`，否则 403/404 不泄露差异；`ttlSeconds` 1..2592000（默认 604800） |

- 复用现有 `employee.memory.create` 审计 action（detail 用 `scope='role'|'task'` 区分），不增审计动作表行；
- 错误码优先复用 `MEMORY_NOT_FOUND` / `EMPLOYEE_GRANT_MISSING` / `VALIDATION_FAILED`，不新增码（若确需新增先回报 lead）；
- 类级 `JwtAuthGuard` 不变；ADMIN 写面单独加 `@Roles(UserRole.ADMIN)`，不挂 @WriteGuard（同 memory.controller 现状）。

## 3. 文件边界

只改：`apps/admin-api/src/modules/memory/{memory.service.ts,memory.controller.ts,dto/memory.dto.ts}` 与 `apps/admin-api/src/modules/memory/__tests__/**`（含新 `role-task-memory.real-pg.spec.ts`）、`docs/api-reference.md` memory 段。

不得改：employee/objects/lease/decision/quota/budget/agent/node/executor、admin-web、migrations、PLAN-CLAIMS、任务书、README。

## 4. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| role：ADMIN 写 public/internal | HTTP + 真 PG | 201；DB `scope='role'` 且三列均 NULL；sensitive 400 |
| role：有 grant 的用户读，未授权用户 | HTTP | 授权用户 200；未授权 403 `EMPLOYEE_GRANT_MISSING`；ADMIN 可读 |
| task：A 在自己的 thread 写 TTL=2s | HTTP + 真 PG | 201；立即可见；等 TTL 过期后列表/搜索不可见（DB 行仍在） |
| task：B 的线程记忆 A 不可见 | HTTP + 真 PG | A 的列表/详情 0 条，`threadId` 定向查也 0 条 |
| task：用他人 threadId 写 | HTTP | 403/404，不创建行、不泄露 thread 归属 |
| 先过滤后召回 | 真 PG | 关键词命中他人员工/他人的 task 记忆全不可见；SQL WHERE 同时含 employee+scope+归属 |
| 既有 private/team 用例不回归 | 单测 + e2e | 原 memory 测试全过 |

门禁：`make check FILES=...`、`check:migrations`（仍 196/196，无新迁移）、`gen:error-i18n --check`（无新码则无漂移）、`check:api-reference`、`check:size-caps`、`check:route-authz`、`check:interface-maps`、`check:audit-doc`。

## 5. 残余

- 无前端 UI；memory 已有工作台私人记忆页，本轮 role/task 只提供 API。
- 自动从 SOP/岗位版本生成 role 记忆不在本切片。
- task 记忆不跨 thread 共享（D-21 延续）。
