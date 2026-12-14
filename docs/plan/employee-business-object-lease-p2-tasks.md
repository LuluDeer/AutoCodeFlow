# 数字员工 P2 任务书：业务对象、工作项与资源租约

> **状态**：P2-A / P2-B 已交付（2026-12-14）；P2-C（冲突写入聊天 ask）待启动 · **来源**：[组织模型 v1](digital-employee-org-model-v1.md) §4.2 / §5.3 / §7.5 / §11 P2
> **受众**：实现 agent / 复核 agent · **验收级别**：真 PG + HTTP（浏览器不是本切片验收面）

## 0. 命题与边界

P2 要证明的命题：**两个分身同时改一个业务对象，不丢更新、不重复下单。**

本任务书只做三件事：

1. `business_object` + `work_item`：对象身份、归属、ACL、工作项状态机、`dedupe_key` 幂等；
2. `resource_lease` + `fencing_token`：同一资源的并发写串行化，旧持有者写入被拒绝；
3. 工具层 `resourceKeys` 声明 + 副作用工具幂等键接线（先接 `notify.send` 与 `update_task` 两个试点，其余工具显式声明空键）。

**不做**：级别/预算链（P3）、编排 DAG（P4）、员工主动性、聊天 UI 改造、`agent_message` 新表。P2 的冲突提示复用既有 `employee_decision(kind=fact|strategy)` 与 `raise_decision`，不另起消息栈。

## 1. 切片与文件边界

| 切片 | 交付 | 独占文件 | 不得触碰 |
|---|---|---|---|
| **P2-A** 对象与工作项 | 实体、迁移 233、服务、ADMIN API、单测、真 PG 并发用例 | `apps/admin-api/src/modules/employee/objects/**`（新建）、`apps/admin-api/src/modules/employee/employee.module.ts`、`apps/admin-api/src/migrations/...233-CreateBusinessObjectWorkItem.ts`（新建）、`apps/admin-api/src/common/errors/catalog/employee.ts` | `decision/**`、`agent/**`、`node/**`、`executor/**`、`apps/admin-web/**` |
| **P2-B** 租约与 fencing | 实体、迁移 234、租约服务、工具资源键与幂等接线、单测、真 PG 并发用例 | `apps/admin-api/src/modules/employee/lease/**`（新建，含独立 `EmployeeLeaseModule`）、`apps/admin-api/src/app.module.ts`（仅追加 import）、`apps/admin-api/src/migrations/...234-CreateResourceLease.ts`（新建）、`apps/admin-api/src/modules/agent/tools/tool-registry.ts`（仅 `AgentToolSpec` 与试点工具条目）、`apps/admin-api/src/modules/agent/tools/tool-binder.service.ts`（仅租约接线）、`apps/admin-api/src/common/errors/catalog/common.ts`（仅追加租约错误码） | P2-A 的 `objects/**`、`employee.module.ts`、`catalog/employee.ts`、`decision/**`、`node/**`、`executor/**`、`apps/admin-web/**` |
| **C4** 隔离红队 | 只读审计 + personal 派发 owner 校验 + 403 错误码 + 审计 + 真 PG/HTTP 负向用例 | `apps/admin-api/src/modules/node/**`、`apps/admin-api/src/modules/executor/executor.service.ts`（仅候选过滤/派发闸）、`apps/admin-api/src/common/errors/catalog/executor.ts` 或 `employee.ts` | `employee/objects/**`、`employee/lease/**`、`employee/decision/**`、`apps/admin-web/**` |

同一时刻只有 P2-A 拥有 `employee.module.ts` 的写权；P2-B 用独立 `EmployeeLeaseModule`（由 `app.module.ts` 挂载）避免与 P2-A 抢同一文件。C4 与 P2 的文件面不相交，可并行；三片各自只改自己域的错误码分片（P2-A → `employee.ts`，P2-B → `common.ts`，C4 → `executor.ts`）。

## 2. 数据库契约（迁移 233）

```sql
CREATE TABLE "business_object" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "object_type" varchar(32) NOT NULL,
  "external_ref" varchar(128) NOT NULL,
  "name" varchar(256) NOT NULL,
  "owner_user_id" int NULL,
  "acl_scope" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "version" int NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_business_object_type" CHECK (object_type IN
    ('customer','order','ticket','project','custom','internal')),
  CONSTRAINT "chk_business_object_version" CHECK (version >= 1)
);
CREATE UNIQUE INDEX "uq_business_object_type_ref"
  ON "business_object" ("object_type", "external_ref");

CREATE TABLE "work_item" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
  "clone_id" uuid NULL REFERENCES "employee_clone"("id") ON DELETE SET NULL,
  "business_object_id" uuid NOT NULL REFERENCES "business_object"("id") ON DELETE RESTRICT,
  "parent_work_item_id" uuid NULL REFERENCES "work_item"("id") ON DELETE SET NULL,
  "employee_version_id" uuid NULL REFERENCES "employee_version"("id") ON DELETE SET NULL,
  "policy_version" varchar(64) NULL,
  "source" varchar(16) NOT NULL DEFAULT 'human',
  "state" varchar(16) NOT NULL DEFAULT 'created',
  "acceptance_criteria" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "priority" int NOT NULL DEFAULT 0,
  "dedupe_key" varchar(255) NULL,
  "due_at" timestamptz NULL,
  "sla_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_work_item_source" CHECK (source IN
    ('human','trigger','parent','peer')),
  CONSTRAINT "chk_work_item_state" CHECK (state IN
    ('created','assigned','running','blocked','escalated','done','failed','cancelled')),
  CONSTRAINT "chk_work_item_sla" CHECK
    (state NOT IN ('blocked','escalated') OR sla_at IS NOT NULL)
);
CREATE UNIQUE INDEX "uq_work_item_employee_dedupe"
  ON "work_item" ("employee_id", "dedupe_key") WHERE dedupe_key IS NOT NULL;
CREATE INDEX "idx_work_item_object" ON "work_item" ("business_object_id", "state");
CREATE INDEX "idx_work_item_clone" ON "work_item" ("clone_id", "created_at");
```

约束口径：

- `business_object` 的 `(object_type, external_ref)` 全局唯一；`internal` 对象的 `external_ref` 用 `employee:<employeeId>`，保证纯内部工作也有一条 ACL 唯一事实源。
- `work_item.business_object_id` **必填**；`dedupe_key` 为空表示不参与幂等。
- `blocked` / `escalated` 没有 `sla_at` 一律拒绝入库（DB CHECK + 服务层 400 双闸，服务层文案可读）。
- 迁移 up/down 可重复执行，down 先删索引再删表；表名/列名全小写下划线。

## 3. API 契约（ADMIN-only，P2 不开放业务用户写面）

所有端点沿用类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`；**不挂 `@WriteGuard`**（仓库 `route-authz-matrix` / `write-guard-coverage` 明确禁止同一 handler 同时有 `@Roles` 与 `@WriteGuard`，`employee-decision.controller.ts` 同款）。路径前缀 `/api`。

### 3.1 业务对象

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/business-objects` | 创建；`(objectType, externalRef)` 已存在 → 409 `BUSINESS_OBJECT_ALREADY_EXISTS` |
| GET | `/business-objects` | 列表：`objectType` / `externalRef` / `ownerUserId` / `page` / `pageSize`（≤100），按 `updatedAt DESC, id DESC` |
| GET | `/business-objects/:id` | 详情；不存在 → 404 `BUSINESS_OBJECT_NOT_FOUND` |
| PATCH | `/business-objects/:id` | 乐观锁更新：body 必带 `expectedVersion`；0 行 → 409 `BUSINESS_OBJECT_VERSION_CONFLICT`（params 带 `currentVersion`）；成功 `version = version + 1`，`updatedAt = now()` |

> **P2 不做 `facts/merge`**：组织模型 §4.2 的分工是「business_object 只承载身份、归属与 ACL；事实快照仍由 `employee_task_board` 按 `(employee_id, entity_type, entity_id)` 存储」。事实写回需要 `employeeId` 才能定位 task_board，放到 P2-C/P3 实现；本切片不新增 `facts` 列，也不把事实混进 `acl_scope`。

`acl_scope` P2 只存储与校验形状 `{users?: number[], roles?: string[]}`，读面仍 ADMIN-only；对象级 ACL 消费放到 P3，避免半套权限面。

### 3.2 工作项

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/employee-work-items` | 创建；`dedupeKey` 命中同员工已有行 → 返回已有行（HTTP 200，响应带 `deduped: true`），不新建、不改写 |
| GET | `/employee-work-items` | 列表：`employeeId` / `cloneId` / `state` / `businessObjectId` / `page` / `pageSize` |
| GET | `/employee-work-items/:id` | 详情；404 `WORK_ITEM_NOT_FOUND` |
| POST | `/employee-work-items/:id/transition` | body `{to, slaAt?, reason?}`；合法迁移见 §3.3；非法迁移 → 409 `WORK_ITEM_STATE_INVALID`；`blocked/escalated` 缺 `slaAt` → 400 `WORK_ITEM_SLA_REQUIRED` |

创建请求体：`{employeeId, cloneId?, businessObjectId?, objectType?, externalRef?, parentWorkItemId?, employeeVersionId?, policyVersion?, source?, acceptanceCriteria?, priority?, dedupeKey?, dueAt?, slaAt?}`。`businessObjectId` 缺省时按 `objectType/externalRef` 取或建对象；两者都缺 → 400 `VALIDATION_FAILED`。

### 3.3 工作项状态机

```text
created → assigned | cancelled
assigned → running | cancelled
running → blocked | escalated | done | failed
blocked → running | cancelled
escalated → running | cancelled
failed → assigned | cancelled
done / cancelled 终态
```

- 迁移必须走服务层显式映射；`to === from` 幂等返回当前行（不报错）。
- `blocked` / `escalated` 的 `slaAt` 必须在未来；过期 SLA 不阻止入库，但响应带 `slaExpired: true`。

## 4. 租约与 fencing 契约（迁移 234）

```sql
CREATE TABLE "resource_lease" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "resource_key" varchar(255) NOT NULL,
  "holder_run_id" varchar(128) NOT NULL,
  "mode" varchar(16) NOT NULL DEFAULT 'exclusive',
  "fencing_token" bigint NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_resource_lease_mode" CHECK (mode IN ('shared','exclusive')),
  CONSTRAINT "chk_resource_lease_ttl" CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX "uq_resource_lease_key" ON "resource_lease" ("resource_key");
CREATE INDEX "idx_resource_lease_expiry" ON "resource_lease" ("expires_at");
```

语义：

- **一个 `resource_key` 同时最多一条租约行**；`shared` 也按独占行处理（P2 不做共享计数，`mode` 仅落库供 P3 扩展）。
- `acquire(resourceKey, holderRunId, ttlSeconds)`：
  - 事务内 `pg_advisory_xact_lock(hashtext(resourceKey)::bigint)`；
  - 无行或 `expires_at <= now()` → 新 `fencing_token = COALESCE(MAX(fencing_token),0)+1`（按 resource_key 历史最大值；被删行也保留单调性，用 `resource_lease_counter` 表或 `SELECT ... FOR UPDATE` 的计数表，二选一但必须在任务书实现说明里写清）；
  - 未过期且 holder 不同 → 409 `RESOURCE_LEASE_CONFLICT`（params 带 `holderRunId`、`expiresAt`）；
  - 未过期且 holder 相同 → 续租并返回同一 token。
- `renew(leaseId, fencingToken, ttlSeconds)`：token 不匹配或已过期 → 409 `RESOURCE_LEASE_FENCED`；成功刷新 `expires_at`。
- `release(leaseId, fencingToken)`：token 不匹配 → 409 `RESOURCE_LEASE_FENCED`；成功删除行；重复释放返回 204（幂等）。
- **fencing 校验是写入侧责任**：任何使用租约的写面必须把 `fencingToken` 带进条件更新（`WHERE fencing_token = :token`），旧 token 的写入 0 行 → 409，不得只靠“我持有租约”这一事实。

HTTP（ADMIN-only，便于验收；内部服务调用同语义；类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`，不挂 `@WriteGuard`）：

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/employee-resource-leases` | `{resourceKey, holderRunId, ttlSeconds?, mode?}` → 201 `{id, resourceKey, holderRunId, mode, fencingToken, expiresAt}` |
| POST | `/employee-resource-leases/:id/renew` | `{fencingToken, ttlSeconds?}` → 200 |
| DELETE | `/employee-resource-leases/:id` | header `x-fencing-token` → 204 |

错误码：`RESOURCE_LEASE_CONFLICT`(409)、`RESOURCE_LEASE_FENCED`(409)、`RESOURCE_LEASE_NOT_FOUND`(404)。

## 5. 工具层接线

1. `AgentToolSpec` 增加可选 `resourceKeys?: (args: Record<string, unknown>) => string[]`（纯函数、无 IO、返回去重后的 `string[]`；缺省 = 不声明）。
2. `tool-binder.service` 在**有副作用的工具**执行前：对声明的每个 key `acquire`（holderRunId = `session.id`，TTL 默认 120s），执行后 `release`；`acquire` 冲突时**不执行**工具，返回结构化失败（含 `RESOURCE_LEASE_CONFLICT` 与当前 holder），会话不崩溃。
3. 试点工具：`notify.send` 声明 `["notify:" + employeeId]`（或 `["notify:" + recipient]`，以工具参数实际字段为准）；`update_task` 声明 `["task:" + taskId]`。其余工具显式不声明（= 空键），并在任务书实现说明里列清单。
   > **实现口径（2026-12-14 收口）**：`notify.send` 的实际参数只有 `title/content/level`，渠道与收件人由服务端决定，工具参数里没有 `employeeId`/`recipient`。P2 试点取降级键 `notify:global`（同一进程内串行化平台外发面），P3 若把渠道维度拆进参数再换细粒度键。这是**有意接受的降级**，不是遗漏。
4. 幂等：复用既有 `idempotencyKey = ${session.id}:${call.id}`；有副作用工具在租约内执行，重复调用同一 `toolCallId` 不产生第二次副作用（已有 in-flight 台账，补一条「同一 key 已成功 → 返回缓存结果」的断言即可，不新建表）。

## 6. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| 并发 20 次 PATCH 同一对象，同一 `expectedVersion` | 真 PG | 1 次成功、19 次 409；最终 `version = 初始 + 1`，无静默覆盖 |
| 20 次递增版本写 | 真 PG | 20 次成功，最终 `version = 初始 + 20`，`updatedAt` 单调 |
| 同一 `dedupeKey` 并发创建 10 次 | 真 PG | 只有 1 行；10 个响应同一 id，9 个 `deduped=true` |
| `blocked` 无 `slaAt` | 单测 + HTTP | 400 `WORK_ITEM_SLA_REQUIRED`，不落库 |
| 租约：A 持有，B acquire | 真 PG | 409 + `holderRunId=A`；A 续租成功 |
| 租约：过期后 B acquire | 真 PG | 成功，`fencingToken > A.token` |
| 租约：A 用旧 token 写 | 真 PG | 0 行 / 409 `RESOURCE_LEASE_FENCED` |
| 工具冲突 | 单测 | acquire 409 时工具未执行、会话未崩溃、错误结构化 |
| C4：他人任务派发到 personal 节点 | 真 PG + HTTP | 403 `PERSONAL_NODE_TASK_FORBIDDEN` + `audit_action` 一条；owner 自己的任务可派发 |
| C4：同设备 A/B 切换 | 真 PG + HTTP | A 的会话/记忆/工作项对 B 全部不可见（列表 + 详情双面） |

门禁：`make check FILES=...` 全绿；`check:migrations`（233/234 登记、下一号 235）；`gen:error-i18n --check`；`check:size-caps`（新文件 ≤600 非注释行、函数 ≤300 行、构造器 ≤5 参数）。

> **真 PG 用例的跑法**：本仓 `test/jest-e2e.json` 只收 `test/*.e2e-spec.ts`；放在 `__tests__/*.real-pg.spec.ts` 的用例要用默认 jest + `DB_HOST=127.0.0.1`：
> `cd apps/admin-api && DB_HOST=127.0.0.1 npx --node-options="--experimental-vm-modules" jest --runInBand <pattern>`。
> 用 `--config ./test/jest-e2e.json` 会 0 matches（不是用例失败）。

## 7. 交付物清单

- 迁移 233/234 + 实体 + 服务 + 控制器 + DTO + 单测 + 真 PG 用例；
- `employee.module.ts` 接线；
- 错误码目录 + 生成 i18n；
- `docs/api-reference.md` 端点段（由实现 agent 追加，不重写全文）；
- 本轮交接写回 `docs/AGENT_HANDOFF.md` 顶部（由 lead 收口时统一写）。

## 8. P2 明确保留的残余（写入交接，不阻塞本切片）

1. 工具幂等目前是**进程内缓存**（`${session.id}:${call.id}` → 已成功结果）+ 既有 `agent_tool_calls` in_flight 台账；跨进程重启的同 `toolCallId` 去重仍依赖 executor 侧，未落新表。
2. `notify.send` 的租约键是 `notify:global`（降级键，见 §5）。
3. `work_item` 的 `reason` 字段只接收不落库（DDL 无列）；P3 若要审计状态迁移理由需加列。
4. `business_object.acl_scope` 只存储与形状校验，P2 读面仍 ADMIN-only；对象级 ACL 消费在 P3。
