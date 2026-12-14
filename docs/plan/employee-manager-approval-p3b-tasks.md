# 数字员工 P3-B 任务书：主管审批链与裁决加固

> **状态**：已实现（2026-12-14；迁移 236/237、`resolveByManager` + `resolve_subordinate_decision`、中台 manager 文案）· **来源**：[组织模型 v1](digital-employee-org-model-v1.md) §8.1 / §11 P3
> **受众**：实现 agent / 复核 agent · **验收级别**：真 PG + HTTP + 单测

## 0. 命题与边界

P3 的授权链命题：**L2 主管员工能替直接下属 L1 批准红档请求，但上级不能放大下级权限。**

本切片做三件事：

1. `employee_decision.decided_by` 增加 `manager` 值；
2. `EmployeeDecisionService.resolveByManager` + 工具 `resolve_subordinate_decision`：L2 主管员工只可裁决**直接下属**的 proposed decision；审计落 `audit_action.manager_employee_id`；
3. P2-C 遗留：`employee_decision` 对 `subject_type='resource_lease' AND status='proposed'` 的 `(employee_id, clone_id, subject_id)` 加 partial unique index，堵住并发双建。

**不做**：预算链（P3-C）、跨级审批、多级会签、员工能力授给下属的写面（该负向用例由既有 grant 收窄触发器 + 本切片回归覆盖）。

## 1. 迁移

### 1.1 迁移 236：P2-C 并发幂等唯一索引

```sql
CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_decision_lease_proposed"
  ON "employee_decision" (
    "employee_id",
    (COALESCE("clone_id", '00000000-0000-0000-0000-000000000000'::uuid)),
    "subject_id"
  )
  WHERE "subject_type" = 'resource_lease' AND "status" = 'proposed';
```

- 只约束租约冲突请示，不影响其它 decision。
- down：`DROP INDEX IF EXISTS`。
- 服务层 `raiseLeaseConflictAsk`：`raiseFromSession` 抛出 23505 且约束名为 `uq_employee_decision_lease_proposed` → 回读既有 proposed 行返回，不重复 appendStep；其它错误照抛。

### 1.2 迁移 237：`decided_by` 增加 `manager`

```sql
ALTER TABLE "employee_decision" DROP CONSTRAINT IF EXISTS "chk_employee_decision_decided_by";
ALTER TABLE "employee_decision"
  ADD CONSTRAINT "chk_employee_decision_decided_by"
  CHECK ("decided_by" IS NULL OR "decided_by" IN ('brain','human','manager'));
```

- 实体/`EmployeeDecisionDecidedBy` 增加 `"manager"`。
- down：先把 `decided_by='manager'` 行改为 `'human'`，再恢复旧 CHECK（与既有迁移 232 的 down 口径一致）。

## 2. 服务契约

```ts
resolveByManager(
  decisionId: string,
  managerEmployeeId: string,
  dto: { chosen: string; rationale: string },
): Promise<EmployeeDecisionResponseDto>
```

校验（全部 fail-closed）：

1. decision 必须存在且 `status='proposed'`（否则 409 `EMPLOYEE_DECISION_NOT_PENDING`）。
2. manager 员工必须存在、`grade='L2'`、`status != 'archived'`（否则 403 `EMPLOYEE_DECISION_MANAGER_FORBIDDEN`）。
3. decision 的 `employeeId` 必须满足 `target.managerId === managerEmployeeId`（否则 403 同上）。
4. `chosen` 必须是 `options[].key`，`rationale` 非空（复用 `validateChoice`）。
5. 成功：`status='decided'`、`decidedBy='manager'`、`needsHuman=false`、`decidedAt=now()`；`audit_action` 写 `decision.resolve`，`managerEmployeeId=manager.id`、`principalId='employee:<managerId>'`、detail 含 `decisionBy:'manager'`；`audit_logs` 同步 detail。
6. 并发：同一 decision 的 manager resolve 与人工 resolve 走条件写 `WHERE id AND status='proposed'`，0 行 → 409 `EMPLOYEE_DECISION_NOT_PENDING`，不得覆盖已终态。

## 3. 工具契约

新增内部工具 `resolve_subordinate_decision`：

| 项 | 值 |
|---|---|
| tier | `write` |
| resourceKind | `none` |
| 参数 | `{ decisionId: uuid, chosen: string, rationale: string≤4000 }` |
| 执行体 | `resolveByManagerFromSession(sessionId, args)`：从会话 context 取 `employeeId` 作为 manager，调 `resolveByManager` |
| allowlist | `employee_run` 与 `employee_chat`（服务层强校验 L2/直接下属，工具本身不信任模型） |
| 能力映射 | 写工具走 `tool-capability-map`；映射为 `decision.resolve`。L2 主管员工的发布版本 `capability_set` 必须包含该 key 才能通过求值（生产由管理员注册能力，测试夹具需显式 seed） |
| 审批 | 不设 `approvalRequired`（该工具本身就是审批动作，避免套娃） |

错误码加到 `apps/admin-api/src/common/errors/catalog/employee.ts`：
`EMPLOYEE_DECISION_NOT_PENDING`（409）、`EMPLOYEE_DECISION_MANAGER_FORBIDDEN`（403）。

## 4. 中台展示

`apps/admin-web/src/pages/employee-decisions/DecisionDetailDrawer.tsx` 与 `decisionColumns.tsx`：

- `decidedBy='manager'` → 中文「主管裁决」/ 英文 "Manager decision"；与 brain/human 三态互不混译。
- 详情抽屉显示裁决来源；不新增路由、不改列表列。

## 5. 文件边界

| 切片 | 允许文件 |
|---|---|
| 后端 | `apps/admin-api/src/migrations/...236-AddEmployeeDecisionLeaseUnique.ts`、`...237-AddEmployeeDecisionManager.ts`（新建）、`employee-decision.entity.ts`、`employee-decision.service.ts`、`dto/employee-decision.dto.ts`、`employee.controller.ts` 或 decision controller（仅新工具不需要 HTTP）、`agent/tools/tool-registry.ts`（仅新增一个工具与 allowlist）、`agent/tools/tool-binder.service.ts`（仅新增 handler）、`common/errors/catalog/employee.ts`、对应测试 |
| 中台 | `apps/admin-web/src/pages/employee-decisions/**`、`apps/admin-web/src/locales/groups/**`、对应测试 |
| 文档 | `docs/api-reference.md`（如需要工具说明；不新增 REST 端点） |

不得改：objects/lease/node/executor/scheduler、P2-C 其它行为、PLAN-CLAIMS（预留行由 lead 登记）、任务书、README、AGENT_HANDOFF。

## 6. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| L2 主管 resolve 直接下属 L1 的 proposed strategy | 真 PG | status=decided / decidedBy=manager / audit managerEmployeeId=M |
| 非直接主管 L2 resolve | 真 PG | 403 `EMPLOYEE_DECISION_MANAGER_FORBIDDEN`，decision 不变 |
| L1 员工 resolve | 真 PG | 403 同上 |
| 已 decided 再 resolve | 真 PG | 409 `EMPLOYEE_DECISION_NOT_PENDING` |
| 人工 resolve 与 manager resolve 并发 | 真 PG | 恰好一个成功，另一个 409，不覆盖 |
| P2-C 并发 4 次同资源冲突 | 真 PG | 只有 1 条 proposed + 1 条 ask step |
| 中台 manager 文案 | 组件测试 | decidedBy=manager 显示「主管裁决」且与 brain/human 不同 |
| L2 不能把自身能力授给 L1 | 真 PG | 既有 employee_grant 收窄触发器拒绝越岗 capability（回归用例，不改实现） |

门禁：`make check FILES=...` 全绿；`check:migrations`（236/237、下一号 238）；`gen:error-i18n --check`；`check:size-caps`。

## 7. 残余

- 多级会签、预算链（P3-C）、manager 审批的 UI 待办队列不在本切片。
- 工具 allowlist 新增 `resolve_subordinate_decision` 只对 `employee_run`/`employee_chat` 开放；其他会话类型保持不可见。
