# 数字员工 P3-C 任务书：预算分配与逐层预留

> **状态**：已实现（2026-12-14；迁移 238、budget_allocation 服务/API、真 PG 11/11）· **来源**：[组织模型 v1](digital-employee-org-model-v1.md) §4.2 / §8.4 / §11 P3-C
> **受众**：实现 agent / 复核 agent · **验收级别**：真 PG + 真 Nest HTTP

## 0. 命题与边界

P3-C 要证明：**预算逐层下放，下级只能花上级给的额度；任何一层超支都显式报错「哪一层先耗尽」，且不拖垮整棵树。**

本切片只做 `budget_allocation` 账本与预留/结算/释放：

- 分配树：`employee → clone → work_item → run` 四层（`scope` 封闭值域）；
- 金额单位 RU（`amount_ru`），`reserved` / `settled` 累计数；
- 逐层预留：`reserve` 必须沿 `parent_id` 链每一层都扣住，任一层的余量不足 → 整个事务回滚，409 带 `layer`（scope）与 `scopeId`；
- 结算 `settle` 只把既有 `reserved` 转为 `settled`（不超预留）；`release` 释放未用 `reserved`。

**不做**：自动扣费/计量事件（后续）、`work_item.budget_reservation_id` 写面（后续）、跨月结转、UI 编辑、真实 LLM 成本换算。

## 1. 数据库契约（迁移 238）

```sql
CREATE TABLE "budget_allocation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "scope" varchar(16) NOT NULL,
  "scope_id" uuid NOT NULL,
  "parent_id" uuid NULL REFERENCES "budget_allocation"("id") ON DELETE SET NULL,
  "period" tstzrange NOT NULL,
  "amount_ru" numeric(18,4) NOT NULL DEFAULT 0,
  "reserved" numeric(18,4) NOT NULL DEFAULT 0,
  "settled" numeric(18,4) NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_budget_scope" CHECK ("scope" IN ('employee','clone','work_item','run')),
  CONSTRAINT "chk_budget_amount" CHECK ("amount_ru" >= 0),
  CONSTRAINT "chk_budget_reserved" CHECK ("reserved" >= 0),
  CONSTRAINT "chk_budget_settled" CHECK ("settled" >= 0),
  CONSTRAINT "chk_budget_not_over" CHECK ("reserved" + "settled" <= "amount_ru")
);
CREATE INDEX "idx_budget_scope" ON "budget_allocation" ("scope", "scope_id");
CREATE INDEX "idx_budget_parent" ON "budget_allocation" ("parent_id");
CREATE INDEX "idx_budget_period" ON "budget_allocation" USING GIST ("period");
```

- 等级顺序：`employee`(0) < `clone`(1) < `work_item`(2) < `run`(3)。`parent_id` 为空只允许 `employee`；非空必须比子级**恰好高一级**（`child.level === parent.level + 1`）。
- `period` 用 `[start, end)`；`periodStart < periodEnd`。服务层用 `tstzrange($1::timestamptz, $2::timestamptz, '[)')` 写入。
- 同 `(scope, scope_id, period)` 只允许一条（唯一约束用 `btree_gist` 会引入扩展；本切片改为服务层同事务 advisory lock + SELECT 预检，不建扩展）。
- down 逆序 DROP INDEX ×3 → DROP TABLE；up/down 可重复。

## 2. 服务与不变量

### 2.1 分配 `createAllocation(input, actor?)`（ADMIN）

- `amountRu` 必须是有限十进制数 ≥0（上限 1e12，4 位小数内）；`scope` 在封闭值域；`scopeId` uuid。
- `parentId` 为空 ⇒ 仅允许 `scope='employee'`；否则父行必须存在，且 `child.level === parent.level + 1`。
- **子树不超父**：同一父下所有子女 `amount_ru` 之和（含本次）+ 父自身已 `reserved+settled` 不得超 `parent.amount_ru`。否则 409 `EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED`（params `parentId`、`requestedRu`、`availableRu`）。
- 同一 scope+scopeId+period 重复 → 409 `EMPLOYEE_BUDGET_ALREADY_ALLOCATED`。
- 并发创建：事务内 `pg_advisory_xact_lock(hashtext('budget:' || parentId))` 串行化子项校验，避免两个并发分配各自通过；无父的员工级用 `hashtext('budget:employee:'||scopeId||period)` 串行化。

### 2.2 逐层预留 `reserve(allocationId, amountRu)`

- `amountRu` 必须 >0 且最多 4 位小数；本层可用 = `amount_ru - reserved - settled - COALESCE(SUM(children.amount_ru),0)`（已下放给子女的额度不能再被本层直接预留）；`amountRu` 必须 ≤ 本层可用，否则 409 `EMPLOYEE_BUDGET_EXHAUSTED`（params: `layer` = 本层 scope，`scopeId`，`availableRu`，`requestedRu`）。
- 沿 `parent_id` 链向上**每一层**都要留：条件 `UPDATE budget_allocation SET reserved = reserved + :amount WHERE id = :id AND amount_ru - reserved - settled - COALESCE(SUM(children.amount_ru),0) >= :amount`。任一层 0 行 → 抛 `EMPLOYEE_BUDGET_EXHAUSTED`（params.layer = 该层 scope），**整个事务回滚**（之前已扣的各层恢复）。
- 先锁链（按 root→leaf 顺序 `SELECT ... FOR UPDATE`）再做条件更新 + 再定层名，避免并发下漏报层次。
- 返回 `{ allocationId, reserved, amountRu, layer }` 或更新后的 DTO；`layers` 可返回本次各层 reserved 快照（非必须）。

### 2.3 结算 / 释放

- `settle(allocationId, amountRu)`：`amountRu` ≤ `reserved`；一条原子 UPDATE `SET reserved = reserved - :amount, settled = settled + :amount WHERE id=:id AND reserved >= :amount`；0 行 → 409 `EMPLOYEE_BUDGET_INVALID`（`detail: 'settle exceeds reserved'`）。
- `release(allocationId, amountRu)`：`amountRu` ≤ `reserved`；`SET reserved = reserved - :amount`；0 行 → 409 同上。
- 不需要沿父链返还：父层在 `reserve` 时已一并扣住，`settle`/`release` 只作用本层时父层保持已预留（结算的额度仍占父层预算）——口径写清即可。
- 所有写路径要 `updated_at=now()`。

## 3. API 契约（ADMIN-only，类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard）

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/employee-budget-allocations` | 创建分配 → 201 `EmployeeBudgetAllocationDto`；父子/金额校验错误按 §2.1 |
| GET | `/employee-budget-allocations` | 列表：`scope?` / `scopeId?` / `active?`（`period @> now()`），分页 `page` / `pageSize` ≤100 |
| GET | `/employee-budget-allocations/:id` | 详情 |
| POST | `/employee-budget-allocations/:id/reserve` | body `{amountRu}` → 200 更新后 DTO；层级耗尽 409 `EMPLOYEE_BUDGET_EXHAUSTED`（params.layer） |
| POST | `/employee-budget-allocations/:id/settle` | body `{amountRu}` → 200 |
| POST | `/employee-budget-allocations/:id/release` | body `{amountRu}` → 200 |

错误码（`apps/admin-api/src/common/errors/catalog/employee.ts`）：
`EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND`(404)、`EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED`(409)、`EMPLOYEE_BUDGET_ALREADY_ALLOCATED`(409)、`EMPLOYEE_BUDGET_EXHAUSTED`(409)、`EMPLOYEE_BUDGET_INVALID`(400)。

## 4. 文件边界

| 类型 | 允许文件 |
|---|---|
| 迁移 | `apps/admin-api/src/migrations/...238-CreateBudgetAllocation.ts` |
| 实体/纯函数 | `apps/admin-api/src/modules/employee/budget/...budget-allocation.entity.ts`、`budget.util.ts`（新建：层级映射、金额/周期校验） |
| 服务/控制器/模块 | `apps/admin-api/src/modules/employee/budget/**`（新建：service/controller/dto/module 或接入 employee.module.ts 仅追加） |
| 错误码 | `apps/admin-api/src/common/errors/catalog/employee.ts`（仅追加） |
| 测试 | `apps/admin-api/src/modules/employee/budget/__tests__/**`（单测 + 真 PG `budget-allocation.real-pg.spec.ts`） |
| 文档 | `docs/api-reference.md` 追加预算段 |

不得改：`employee/objects/**`、`employee/lease/**`、`employee/decision/**`、`agent/**`、`node/**`、`executor/**`、`admin-web/**`、`docs/PLAN-CLAIMS.md`（lead 已登记）、任务书、README。

## 5. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| 树：employee 10000 → clone 4000/3000、child employee 3000 | 真 PG | 创建成功；超父之和 → 409 `EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED` |
| 错级 parent（employee→work_item） | HTTP | 400 `EMPLOYEE_BUDGET_INVALID` |
| 同 scope 重复分配 | HTTP | 409 `EMPLOYEE_BUDGET_ALREADY_ALLOCATED` |
| 逐层预留成功 | 真 PG | 叶子 reserve 后，叶/父/祖父 reserved 各 +amount |
| 祖父层不足 | 真 PG | 409 `EMPLOYEE_BUDGET_EXHAUSTED`，`params.layer='employee'`，全部层回滚（零变化） |
| 20 并发 reserve 同一叶（余额只够 10） | 真 PG | 恰好 10 成功 / 10 409，`reserved+settled <= amount_ru` 始终成立 |
| settle/release | 真 PG | 只动本层 reserved/settled；超额 409 `EMPLOYEE_BUDGET_INVALID` |
| 列表/详情/active | HTTP | 分页正确；`active=true` 排除过期 period |

门禁：`make check FILES=...` 全绿；`check:migrations`（238、下一号 239）；`gen:error-i18n --check`；`check:size-caps`。

## 6. 残余（交接写清）

- 尚未把 `work_item.budget_reservation_id` 与 work_item 生命周期接起来（后续切片）。
- 无成本计量事件（真实 RU 消耗换算不在本切片）。
- 无 UI 编辑动作；P3-C-UI 只读预算 Tab 为可选。
