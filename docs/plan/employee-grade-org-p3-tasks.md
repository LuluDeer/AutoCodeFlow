# 数字员工 P3-A 任务书：级别与组织基础

> **状态**：P3-A 契约冻结（2026-12-14）· **来源**：[组织模型 v1](digital-employee-org-model-v1.md) §8 / §11 P3
> **受众**：实现 agent / 复核 agent · **验收级别**：真 PG + HTTP（浏览器不在本切片）

## 0. 命题与边界

P3 的命题是「主管员工能批下级、能下放预算，且权限无法放大」。本切片只做**级别与组织底座**，不做审批链和预算链：

- `employee.manager_id`（直接主管，自关联）+ `employee.grade`（先两级：L1 执行 / L2 主管）；
- 管理链校验：自环、环、深度 ≤ 3；
- 组织树只读视图（工作台/中台可渲染「我直接管理的员工」）；
- 员工创建/更新/详情/列表响应携带 `managerId` / `grade`。

**不做**：P3-B 授权链审批、`budget_allocation`、组织图可视化拖拽、跨项目组织树。

## 1. 数据库契约（迁移 235）

```sql
ALTER TABLE "employee"
  ADD COLUMN IF NOT EXISTS "manager_id" uuid NULL
    REFERENCES "employee"("id") ON DELETE SET NULL;

ALTER TABLE "employee"
  ADD COLUMN IF NOT EXISTS "grade" varchar(8) NOT NULL DEFAULT 'L1';

ALTER TABLE "employee"
  ADD CONSTRAINT "chk_employee_grade" CHECK ("grade" IN ('L1','L2'));

CREATE INDEX IF NOT EXISTS "idx_employee_manager" ON "employee" ("manager_id");
CREATE INDEX IF NOT EXISTS "idx_employee_grade" ON "employee" ("grade");
```

- 存量行零回填：`manager_id` NULL = 无主管；`grade` 默认 L1（存量员工不因升级突然变成主管）。
- `down` 逆序：DROP INDEX ×2 → DROP CONSTRAINT → DROP COLUMN ×2；可重复执行。
- 实体 `employee.entity.ts` 增加 `managerId: string | null`、`grade: EmployeeGrade`；不挂 `@Index`（索引只在迁移 DDL）。
- 迁移号 **235** 已在 `docs/PLAN-CLAIMS.md` 预留，不得改其他行。

## 2. API 契约

### 2.1 员工创建 / 更新

`CreateEmployeeDto` 与 `UpdateEmployeeDto`（PartialType）增加：

| 字段 | 类型 | 规则 |
|---|---|---|
| `managerId` | uuid \| null | 可选；null = 清空主管；必须存在且未归档，且 `grade='L2'` |
| `grade` | `'L1' \| 'L2'` | 可选；缺省 L1；L2 才能当主管 |

`EmployeeResponseDto` / `EmployeeDetailResponseDto` / 列表行增加 `managerId`、`grade`。

### 2.2 组织树

| 方法 | 路径 | 鉴权 | 语义 |
|---|---|---|---|
| GET | `/employees/org-tree` | JWT | 返回全量组织树（只读）：`{ nodes: [{ id, name, title, grade, status, managerId, directReportCount }], roots: string[] }`；按 `grade DESC, name ASC` 稳定排序 |
| GET | `/employees/:id/reports` | JWT | 直接下级列表（`managerId = :id`，按 `grade DESC, name ASC`）；员工不存在 404 `EMPLOYEE_NOT_FOUND` |

组织树只读、不做权限裁剪（员工列表本身就是 JWT 可读面）；P3-B 再按主管视角收窄。

## 3. 管理链规则（服务层 fail-closed）

1. `managerId === id` → 409 `EMPLOYEE_MANAGER_SELF`。
2. `managerId` 指向的员工不存在 → 404 `EMPLOYEE_MANAGER_NOT_FOUND`（params 带 managerId）；`archived` → 409 `EMPLOYEE_MANAGER_ARCHIVED`。
3. 主管必须 `grade='L2'`，否则 409 `EMPLOYEE_MANAGER_NOT_SUPERVISOR`。
4. 环检测：从新主管向上走 `manager_id`，遇到自己 → 409 `EMPLOYEE_MANAGER_CYCLE`。
5. 深度 ≤ 3：从被更新员工向上数（含自己 + 主管 + 主管的主管）最多 3 个节点；超过 → 409 `EMPLOYEE_ORG_DEPTH_EXCEEDED`。深度计算必须在同一事务/快照内，且带最大步数上限防脏数据死循环。
6. `grade` 从 L2 改为 L1 且存在直接下级 → 409 `EMPLOYEE_GRADE_HAS_REPORTS`。
7. 所有校验在写库前完成；并发改主管/级别由 `SELECT ... FOR UPDATE` 锁员工行（或同员工 advisory lock）串行化，避免两个并发请求各自通过校验后形成环。

错误码加到 `apps/admin-api/src/common/errors/catalog/employee.ts`（8 个：`EMPLOYEE_MANAGER_NOT_FOUND`、`EMPLOYEE_MANAGER_SELF`、`EMPLOYEE_MANAGER_ARCHIVED`、`EMPLOYEE_MANAGER_NOT_SUPERVISOR`、`EMPLOYEE_MANAGER_CYCLE`、`EMPLOYEE_ORG_DEPTH_EXCEEDED`、`EMPLOYEE_GRADE_HAS_REPORTS`、`EMPLOYEE_GRADE_INVALID`）。

## 4. 文件边界

| 类型 | 允许文件 |
|---|---|
| 迁移 | `apps/admin-api/src/migrations/...235-AddEmployeeManagerGrade.ts`（新建） |
| 实体/DTO | `apps/admin-api/src/modules/employee/entities/employee.entity.ts`、`dto/employee.dto.ts`、`dto/employee-response.dto.ts` |
| 服务/控制器 | `apps/admin-api/src/modules/employee/employee.service.ts`、`employee.controller.ts`（仅新增 org-tree/reports 方法与字段透传） |
| 纯函数 | `apps/admin-api/src/modules/employee/...org-tree.util.ts`（新建：环/深度/树构建，纯函数） |
| 测试 | `apps/admin-api/src/modules/employee/__tests__/...employee-org-tree.spec.ts`、`employee.service.spec.ts` 增量、真 PG `...employee-org-tree.real-pg.spec.ts` |
| 文档 | `docs/api-reference.md` 追加 org-tree/reports 段 |

不得改：`employee/objects/**`、`employee/lease/**`、`decision/**`、`agent/**`、`node/**`、`executor/**`、`apps/admin-web/**`、`docs/PLAN-CLAIMS.md`（预留行已由 lead 登记）、任务书、README。

## 5. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| 创建 L1 员工并指定 L2 主管 | 真 PG | 落库 `managerId`/`grade`，响应字段一致 |
| 自环 | 单测 + HTTP | 409 `EMPLOYEE_MANAGER_SELF`，零写入 |
| A→B→A 环 | 真 PG | 409 `EMPLOYEE_MANAGER_CYCLE`，两行均未变 |
| 四级链（A→B→C→D） | 真 PG | 409 `EMPLOYEE_ORG_DEPTH_EXCEEDED` |
| L1 当主管 | HTTP | 409 `EMPLOYEE_MANAGER_NOT_SUPERVISOR` |
| L2 有下级改 L1 | 真 PG | 409 `EMPLOYEE_GRADE_HAS_REPORTS` |
| org-tree | HTTP | roots/节点/directReportCount 正确；无环；排序稳定 |
| 并发双改主管 | 真 PG | 两请求串行，最终无环、深度合法 |

门禁：`make check FILES=...` 全绿；`check:migrations`（235 登记、下一号 236）；`gen:error-i18n --check`；`check:size-caps`（新文件 ≤600 非注释行、函数 ≤300、构造器 ≤5）。

## 6. 后续（P3-B / P3-C）

- P3-B：**已交付（2026-12-14）**——L2 主管批直接下属裁决、`decided_by=manager`、审计 `manager_employee_id`、P2-C 并发唯一索引；见 [P3-B 任务书](employee-manager-approval-p3b-tasks.md)。
- P3-C：`budget_allocation` 逐层预留/结算与层级耗尽错误。
