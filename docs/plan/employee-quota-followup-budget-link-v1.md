# 数字员工 Phase 2 配额收尾与工作项预算接线（v1）

> **状态**：已实现（2026-12-14；真 PG 8 suites/83、迁移 240、remainingDailyRuns 三层口径）· **来源**：第 5 轮独立复核 P2 遗留 + 组织模型 §4.2 `work_item.budget_reservation_id`

## 0. 本切片

1. **配额收尾**：`employee-desk` 的 `remainingDailyRuns` 从「只看 grant.quota」改为四层（grant / user / employee）口径的剩余次数；`EmployeeQuotaLayerDto.rules` 的 OpenAPI 生成类型从 `Record<string, never>` 改为显式的 `{dailyRuns, monthlyRuns, maxActive}` 可空字段。
2. **工作项预算接线**：`work_item.budget_reservation_id` 列（迁移 240）+ 绑定端点，把工作项与 `budget_allocation` 的 `scope='work_item'` 分配关联。

**不做**：node 层在 desk 列的显示（无 node 上下文）；成本计量/自动扣费；预算 UI。

## 1. 配额收尾契约

### 1.1 `remainingDailyRuns`（GET /employee-desk 的 DeskItem 字段）

- 无 `employee_quota_layer` 行时：与现行 `grant.quota.dailyRuns - quotaUsage(employee).today` 逐字节相同（null=不限）。
- 有层时：对该 employee 计算 `min`：
  - grant 层：`grant.quota.dailyRuns - quotaUsage.get(employee.id).today`（若 dailyRuns 非 null）
  - user 层：`user_rules.dailyRuns - aggregateUserQuotaUsage(user.id).today`
  - employee 层：`employee_rules.dailyRuns - aggregateEmployeeQuotaUsage(employee.id).today`
  - 只纳入 dailyRuns 非 null 的层；全为 null → null；结果 clamp ≥0。
- 需要批量读取（`quotaLayers.getRulesForTargets`/新增批量方法），不得 N+1；聚合要用现有三个 `aggregate*QuotaUsage`。

### 1.2 `EmployeeQuotaLayerDto.rules` 显式类型

新增 `EmployeeQuotaRuleFieldsDto`：`dailyRuns: number | null`、`monthlyRuns: number | null`、`maxActive: number | null`，全部 `@ApiPropertyOptional({nullable:true,type:Number})`；`EmployeeQuotaLayerDto.rules` 用它。生成 OpenAPI 后 api-types 应为可读字段（非 `Record<string, never>`）。

## 2. 工作项预算接线契约

### 2.1 迁移 240

```sql
ALTER TABLE "work_item"
  ADD COLUMN IF NOT EXISTS "budget_reservation_id" uuid NULL
    REFERENCES "budget_allocation"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "idx_work_item_budget_reservation"
  ON "work_item" ("budget_reservation_id");
```
down 逆序 DROP INDEX → DROP COLUMN；可重复。

### 2.2 字段与端点

- `WorkItem` entity 增 `budgetReservationId: string | null`；`WorkItemResponseDto` 增同名字段（`@ApiPropertyOptional({nullable:true,type:String,format:'uuid'})`）；`toWorkItemDto` 透传。
- `POST /employee-work-items/:id/budget-reservation`（ADMIN-only，类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard）body `{allocationId: uuid | null}`：
  - `allocationId === null` → 清空列，200；
  - 非空：allocation 必须存在，`scope='work_item'` 且 `scope_id = work_item.id`，否则 400 `WORK_ITEM_BUDGET_RESERVATION_INVALID`；
  - work item 不存在 → 404 `WORK_ITEM_NOT_FOUND`；
  - 成功更新 `budget_reservation_id` 并返回 `WorkItemResponseDto`。
- 错误码：`WORK_ITEM_BUDGET_RESERVATION_INVALID` 400 加到 `catalog/employee.ts`。

## 3. 文件边界

只改：`apps/admin-api/src/modules/employee/employee-desk.service.ts`（仅 remainingDailyRuns）、`quota-layers/dto/employee-quota-layer.dto.ts`（rules 类型）、`quota-layers/quota-layers.service.ts`（批量读取方法）、`objects/work-item.*`（entity/dto/service/controller）、迁移 240、`catalog/employee.ts`（仅加一码）、对应测试、`docs/api-reference.md`（端点段）。

不得改：其它模块、admin-web、PLAN-CLAIMS（lead 登记）、任务书、README。

## 4. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| 无 quota layer：remainingDailyRuns 与旧公式一致 | 真 PG | 逐字相同 |
| 有 user/employee 层：remainingDailyRuns 取三层最小并 clamp 0 | 单测 + 真 PG | 例：grant 5、user 3 已用 1 → 2；employee 2 已用 1 → 1 ⇒ min=1 |
| rules 生成类型 | 生成链 | api-types 有 dailyRuns/monthlyRuns/maxActive，不再是 Record<string, never> |
| 绑定端点成功/清空 | 真 PG + HTTP | 200；回读列一致 |
| 错 scope/错 workitem 的 allocation | HTTP | 400 `WORK_ITEM_BUDGET_RESERVATION_INVALID`，不改列 |
| 工作项 404 / 非 ADMIN 403 | HTTP | 既有码/守卫 |

门禁：`make check FILES=...`、`check:migrations`（240、下一号 241）、`gen:error-i18n --check`、`check:api-reference`、`check:interface-maps`、`check:size-caps`、`check:route-authz`。
