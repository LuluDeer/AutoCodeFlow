# 数字员工 Phase 2 任务书：三层配额（user / employee / node）

> **状态**：契约冻结（2026-12-14）· **来源**：[数字员工专项规划](digital-employee-program.md) Phase 2 / Q-04（已拍板「取最小 + 各自独立计量，报错时指明哪一层先耗尽」）
> **上游**：[员工配额 v1](employee-quota-v1.md) / [v2](employee-quota-v2.md)（grant 层已交付）
> **验收级别**：真 PG + 真 Nest HTTP

## 0. 命题与边界

在既有 `employee_grant.quota`（employee × user 授权层）之上，补 **user / employee / node 三层独立配额**：

- **user**：同一业务用户在所有员工上的会话用量；
- **employee**：同一员工在所有业务用户上的会话用量；
- **node**：同一 personal 节点上的会话用量（仅 `startSession` 携带 `nodeId` 时参与）；
- 四层（user / employee / node / grant）各自独立计量，**同一条规则取最小 limit**；任一层耗尽即拒绝，错误 params 必须带 `layer`（user / employee / node / grant）与 `rule`；
- 未配置任何层的旧部署行为逐字节不变。

**不做**：成本/RU 换算、配额变更审批、配额历史表、前端配置 UI（本轮只做 ADMIN API）。

## 1. 数据库契约（迁移 239）

```sql
CREATE TABLE "employee_quota_layer" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "scope" varchar(16) NOT NULL,
  "scope_id" varchar(128) NOT NULL,
  "rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_employee_quota_scope" CHECK ("scope" IN ('user','employee','node')),
  CONSTRAINT "chk_employee_quota_rules_object" CHECK (jsonb_typeof("rules") = 'object')
);
CREATE UNIQUE INDEX "uq_employee_quota_layer_scope_id"
  ON "employee_quota_layer" ("scope", "scope_id");
```

- `scope_id`：user 为十进制 `users.id` 字符串；employee 为 `employee.id` uuid；node 为 `node.id` uuid。
- `rules` 复用 v1 三键 `{dailyRuns?, monthlyRuns?, maxActive?}`，范围 1..10000 / 1..100000 / 1..1000，`dailyRuns <= monthlyRuns`。
- 只建表，存量零回填；down 逆序 `DROP INDEX` → `DROP TABLE`。

## 2. 纯函数：四层取最小

`apps/admin-api/src/modules/employee/quota-layers/...quota-layers.util.ts`：

```ts
export interface QuotaLayerInput {
  layer: "user" | "employee" | "node" | "grant";
  rules: EmployeeQuotaRules;      // 复用 employee-quota.util
  usage: EmployeeQuotaUsage;      // {today,last30Days,active}
}
export interface LayeredQuotaVerdict {
  allowed: boolean;
  binding: null | {
    layer: "user" | "employee" | "node" | "grant";
    rule: "dailyRuns" | "monthlyRuns" | "maxActive";
    used: number;
    limit: number;      // 该层自己的 limit（不是跨层最小）
    resetsAt: string | null;
  };
}
export function evaluateLayeredQuota(layers: QuotaLayerInput[], now?: Date): LayeredQuotaVerdict;
```

语义：

- **每一层先独立求值**（各自 rules + 各自 usage，复用 `evaluateQuota`）；任一层耗尽即拒绝；
- 多层同时耗尽时，binding 取该层 `used / limit` 最大者（剩余比例最小），并列按 user→employee→node→grant 固定序；
- `limit` / `used` 均返回 binding.layer **自己的**值；不能拿 A 层用量去比 B 层上限；
- `resetsAt`：dailyRuns 为下一个 UTC 00:00，其余 null；
- 零层/零规则 ⇒ allowed。
- 复用 `parseQuota` / `evaluateQuota` 的边界，不复制金额/规则解析。

## 3. API 契约（ADMIN-only，类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard）

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/employee-quota-layers` | 列表：`scope?` / `scopeId?` / `page` / `pageSize` ≤100 |
| PUT | `/employee-quota-layers/:scope/:scopeId` | upsert：body `{dailyRuns?, monthlyRuns?, maxActive?}`，省略=保持、null=清除、正整数=覆盖；至少一个键；合并后 `dailyRuns<=monthlyRuns`；返回 DTO |
| DELETE | `/employee-quota-layers/:scope/:scopeId` | 删除该层；不存在 404 |

- `scope` 仅 `user|employee|node`；`scopeId` 形状按 scope（user 十进制正整数；employee/node uuid）。
- 写入前校验对象存在：user → `users.id`、employee → `employee.id`、node → `node.id`（不存在 404 `EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND`）。
- 错误码：`EMPLOYEE_QUOTA_LAYER_NOT_FOUND`(404)、`EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND`(404)、`EMPLOYEE_QUOTA_LAYER_INVALID`(400)。

## 4. 用量聚合与 startSession 接入

### 4.1 `EmployeeThreadService` 新增三个聚合（或一个通用方法）

- `aggregateUserQuotaUsage(userId, now)`：`agent_thread.user_id=:id AND principal_kind='user'`；
- `aggregateEmployeeQuotaUsage(employeeId, now)`：`agent_thread.employee_id=:id`；
- `aggregateNodeQuotaUsage(nodeId, now)`：`agent_thread.node_id=:id`；
- 每个返回 `{today, last30Days, active}`，口径与既有 `aggregateQuotaUsage` 一致（UTC 日、滚动 30 天、非终态 active）。

### 4.2 `EmployeeDeskStartSessionRequestDto` 增加可选 `nodeId?: uuid`

- 提供 `nodeId` 时：节点必须存在、`capability_profile='personal'`、`owner_user_id=当前用户`，否则 403 `EMPLOYEE_QUOTA_NODE_DENIED`；
- 不提供时 node 层不参与（旧客户端零变化）。

### 4.3 `EmployeeDeskService.startSession` 配额闸门

在既有 grant 闸门之前/合并处：

1. 读取 `employee_quota_layer` 中 user=当前用户、employee=当前员工、node=当前 nodeId 的 rules（缺失=空 rules）；
2. 读取 grant 层 `grant.quota`；
3. 读取四层 usage（grant 层沿用既有 `aggregateQuotaUsage(user, [employeeId])`；user/employee/node 用 §4.1）；
4. `evaluateLayeredQuota([...])`；if not allowed → 写既有 `employee.session.start` 审计（detail 含 `layer`/`rule`/`used`/`limit`）→ 429 `EMPLOYEE_QUOTA_EXCEEDED`，params 必含 `layer`、`rule`、`used`、`limit`、`resetsAt`、`employeeId`；
5. 全部放行后才继续 clone / 会话创建；空层行为与今天逐字节一致。

错误码：`EMPLOYEE_QUOTA_NODE_DENIED`(403) 加入 catalog。

## 5. 文件边界

| 类型 | 允许文件 |
|---|---|
| 迁移 | `apps/admin-api/src/migrations/...239-CreateEmployeeQuotaLayer.ts` |
| 纯函数 | `apps/admin-api/src/modules/employee/quota-layers/...quota-layers.util.ts`（新建） |
| 实体/服务/API | `apps/admin-api/src/modules/employee/quota-layers/**`（entity/dto/service/controller/module 新建；由 `app.module.ts` 追加 import） |
| 线程聚合 | `apps/admin-api/src/modules/employee/employee-thread.service.ts`（仅新增三个方法） |
| 会话接入 | `apps/admin-api/src/modules/employee/employee-desk.service.ts`（仅配额闸门与 nodeId 校验）、`dto/employee-desk.dto.ts`（仅 `nodeId?`） |
| 错误码 | `apps/admin-api/src/common/errors/catalog/employee.ts`（仅追加） |
| 测试 | `quota-layers/__tests__/**`、`employee-desk.service.spec.ts`、`employee-desk-real-pg.e2e-spec.ts` 增量、真 PG `quota-layers.real-pg.spec.ts` |
| 文档 | `docs/api-reference.md` 追加配额层段 |

不得改：objects/lease/decision/budget/agent/node/executor/scheduler/admin-web、`employee-quota.util.ts`、PLAN-CLAIMS（lead 已登记）、任务书、README。

## 6. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| 纯函数：user 5 / employee 3 / 同规则 | 单测 | binding.layer=employee（min=3），limit=3 |
| 纯函数：并列 | 单测 | 固定序 user→employee→node→grant |
| API upsert/合并/null 清除/非法值 | HTTP | 200/400/404；DB 回读准确 |
| user 层 dailyRuns=1：同一用户第二次开会话 | 真 PG + HTTP | 429 `EMPLOYEE_QUOTA_EXCEEDED`, params.layer='user', rule='dailyRuns'；`agent_sessions` 零新增 |
| employee 层 dailyRuns=2、user 层 3：第 3 次 | 真 PG | 429 params.layer='employee' |
| node 层 dailyRuns=1 且 startSession 带合法 nodeId | 真 PG | 第二次 429 params.layer='node'；错 nodeId/他人 node → 403 `EMPLOYEE_QUOTA_NODE_DENIED` |
| 无任何配额层 | 真 PG | 行为与改动前一致（可开） |
| grant 层仍生效 | 真 PG | 既有 v1 用例不回归；四层取最小正确 |
| 并发 | 真 PG | 同用户 10 并发 startSession + dailyRuns=3 → 恰好 3 成功/7 429（若实现为事务外计数需说明） |

门禁：`make check FILES=...` 全绿；`check:migrations`（239、下一号 240）；`gen:error-i18n --check`；`check:size-caps`；`check:route-authz`；`check:interface-maps`。

## 7. 残余

- 前端配置 UI 未做（ADMIN API 可用即可）；节点配额只在 `startSession` 带 `nodeId` 时参与。
- 并发精确性依赖 startSession 的计数与创建之间的锁/顺序，若无法做到严格 10→3，需在返回里如实说明并给最小修复点。
