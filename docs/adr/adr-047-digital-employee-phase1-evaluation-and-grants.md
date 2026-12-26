# ADR-047: 数字员工 Phase 1 表结构冻结与四层求值落库（grant 收窄 × 记忆隔离的可执行约束）

状态：Proposed（设计冻结；DDL 与求值契约供 Phase 1 照做，本轮不写迁移、不改 `src/`）
- 日期：2026-12-09

## 动机（背景与判据来源）

ADR-046 已冻结身份与权限模型：双身份 on-behalf-of（actor=employee_id 定能力上限、subject=principal_id 定数据边界）、四层 scope `[managed, employee, grant, session]`、grant 只能收窄（D-42）、记忆按「员工 × 用户」隔离且不做岗位继承（D-41）。但 ADR-046 的结论停留在求值语义层，没有回答两个开工前必须落库的问题：

1. **收窄与隔离如何从"应用层自觉"变成"结构上违约即写不进去"**：D-42 若只靠 service 代码在求交时过滤，另一条写路径（后台批量导入 D-31、修复脚本、未来的新控制器）可以绕过；D-41 若只靠查询代码记得加 `owner_user_id` 条件，一次写漏过滤就是跨用户泄漏（R-01，信任崩塌级）。本 ADR 把这两条落成 DDL 里的 NOT NULL / CHECK / 部分唯一索引 / 子集触发器。
2. **Phase 1 四张表的字段、外键、索引与迁移边界**：plan §3.2 给的是字段草案（逻辑类型），落地前需要钉死物理类型、ON DELETE 语义、与 Phase 0 既有 `employee` / `employee_version` / `employee_trigger` 表的引用关系，以及与既有 `executors` / `agent_sessions` 表的桥接方式。

上游依据：`docs/plan/digital-employee-program.md` §3.2（表草案）、§3.4（求值链路）、§3.5（记忆分域）、D-41 / D-42；ADR-040（合并与 any-deny 语义，本 ADR 不改）；ADR-046（身份模型，本 ADR 与其不冲突，见 §6 一致性核对）。Phase 0 已落地表：`employee` / `employee_version` / `employee_trigger`（迁移 `1790000000209` / `1790000000210`）。

## 决策（方案）

### 1. 落库约定（沿用 Phase 0 与仓内既有风格）

- 表名 snake_case 单数；物理列名 snake_case，TS 属性 camelCase；PK `uuid PRIMARY KEY DEFAULT gen_random_uuid()`；时间列 `timestamptz NOT NULL DEFAULT now()`。
- 状态/域/档位列用 `varchar(16)` 封闭值域 + `CHECK (... IN (...))`，**不用 PG enum**（与 `employee.entity.ts:14` 头注同款取舍，避免 enum-drift 闸）；值域封闭在 TS 层，写面由 DTO/service 收口。
- jsonb 列默认 `'[]'::jsonb` 或 `'{}'::jsonb`；能力元素一律存 `Capability.key`（稳定可读、跨环境可移植），不存 uuid（与 `employee-version.entity.ts:59` 的 `capabilitySet` 同口径）。
- **`users.id` 是 integer，不是 uuid**（`user.entity.ts:18`；`executor-user-binding.entity.ts:39` 的 `userId` 同型）。凡引用用户的外键列一律 `int REFERENCES users(id)`。plan §3.2 草案里写的 `uuid` 是逻辑类型，物理落地以 integer 为准（见 §6 校正项 C-1）。
- 索引只在迁移 DDL 声明，实体侧不挂 `@Index`（index-drift 守卫取舍，同 `employee.entity.ts` 头注）。
- 本轮只冻结 DDL 草案与求值契约；**不新增迁移文件、不改 `src/`**。下列 DDL 是 Phase 1 迁移切片的输入，不是已执行的库结构。

### 2. DDL 草案

#### 2.1 `employee_grant`：员工 × 使用者授权（D-42 收窄落库）

```sql
CREATE TABLE IF NOT EXISTS "employee_grant" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
  "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "parent_grant_id" uuid NULL REFERENCES "employee_grant"("id") ON DELETE RESTRICT,
  "capability_subset" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "scope_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "quota" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "device_binding" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "expiry_at" timestamptz NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "granted_by" varchar(64) NULL,
  "granted_at" timestamptz NOT NULL DEFAULT now(),
  "revoked_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_employee_grant_status" CHECK ("status" IN ('active', 'revoked')),
  CONSTRAINT "chk_employee_grant_subset_array" CHECK (
    jsonb_typeof("capability_subset") = 'array'
    AND (
      SELECT bool_and(jsonb_typeof(el) = 'string')
      FROM jsonb_array_elements("capability_subset") AS el
    )
  ),
  CONSTRAINT "chk_employee_grant_scope_array" CHECK (
    jsonb_typeof("device_binding") = 'array'
    AND (
      SELECT bool_and(jsonb_typeof(el) = 'string')
      FROM jsonb_array_elements("device_binding") AS el
    )
  ),
  CONSTRAINT "chk_employee_grant_revoked_ts" CHECK (
    ("status" = 'active' AND "revoked_at" IS NULL)
    OR ("status" = 'revoked' AND "revoked_at" IS NOT NULL)
  )
);

-- 一个员工 × 使用者至多一条 active 授权；revoked 行保留作审计痕迹，不参与唯一竞争。
CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_grant_active"
  ON "employee_grant" ("employee_id", "user_id")
  WHERE "status" = 'active';

CREATE INDEX IF NOT EXISTS "idx_employee_grant_user" ON "employee_grant" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_employee_grant_employee" ON "employee_grant" ("employee_id");
```

**字段语义**：

- `capability_subset`：岗位能力的收窄子集，元素为 `Capability.key`。**空数组 = 不额外收窄（G = E）**，不是空集放行；与 ADR-046 §3「空 grant 子集 = 员工全部岗位能力」逐字一致。
- `scope_json`：资源级边界，形状 Phase 1 先落 `{ "projects": string[], "resources": string[] }`（目录 + 应用两级，D-43）；请求资源必须落在该边界内。
- `quota`：`{ tokens, runs, minutes }`，Phase 1 只存不计量（计量是 Phase 2 Q-04）。
- `device_binding`：允许的设备指纹列表；空数组 = 不限。
- `parent_grant_id`：收窄链父行。新授权在父授权之上再圈子集；`ON DELETE RESTRICT` 保证父行不能在子行仍引用时被删。

**D-42「只能收窄」的可执行机制（三层，缺一不可）**：

1. **写库侧硬闸：子集触发器**（下列 plpgsql 是 Phase 1 迁移要落地的触发器草案，不是本轮代码）：

```sql
-- 伪代码草案：BEFORE INSERT OR UPDATE ON employee_grant
-- 1. 取该员工当前发布版本的 capability_set（E）；
-- 2. NEW.capability_subset 中每个 key 必须 ∈ E，否则 RAISE EXCEPTION 'grant capability outside employee set';
-- 3. 若 parent_grant_id IS NOT NULL：
--    - 父行 employee_id 必须 = NEW.employee_id，且 status = 'active'；
--    - NEW.capability_subset 每个 key 必须 ∈ 父行 capability_subset；
--    - parent.scope_json ⊇ NEW.scope_json（资源边界同样只能收窄）。
```

   触发器在 DB 侧对**任何写路径**生效：后台批量导入、修复 SQL、未来的新控制器都绕不过。求交发生在求值期（§3），但"写进一行岗位外能力"这件事在写入时就被 DB 拒绝。
2. **schema 校验**：`chk_..._subset_array` 保证子集是字符串数组，元素类型不能错；`Capability.key` 的格式正则留到 service/DTO 收口（与 capabilities 表 `uq_capabilities_key` 对齐）。
3. **求值期集合求交 + 单测口径**：`effective = E ∩ G ∩ S`；测试必须含一条断言「grant 含岗位外能力 ⇒ 该能力 deny」，并含一条反证用例「写入岗位外能力的 grant 行被触发器拒绝」。

**为什么"应用层自觉收窄"不够**：

- 写路径不止一条。ADR-046 §3 的交集语义只在工具调用边界求值；授权行的写入可以走后台管理 API、批量导入（D-31）、运维修复脚本。只在某个 service 方法里做子集校验，其它写路径没有第二道闸。
- 提权通道不依赖求值 bug。一行越岗授权落库后，任何按"信任 grant 行内容"读取的路径都会把它当成合法授权；审计三元组记了 capability，但区分不了"这条能力是岗位自带还是被授权放大进来的"（ADR-046 §3 归因缺口）。
- DB 约束是最后一道、与调用方解耦的闸：触发器拒绝不经过 service，也不依赖前端表单是否传了正确参数。

#### 2.2 `node`：设备 / 工位节点（D-07 ~ D-16 的落点）

```sql
CREATE TABLE IF NOT EXISTS "node" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "device_fingerprint" varchar(128) NOT NULL,
  "machine_token_hash" varchar(128) NOT NULL,
  "owner_user_id" int NULL REFERENCES "users"("id") ON DELETE SET NULL,
  "executor_id" uuid NULL REFERENCES "executors"("id") ON DELETE SET NULL,
  "capability_profile" varchar(16) NOT NULL DEFAULT 'personal',
  "asset_ownership" varchar(16) NOT NULL DEFAULT 'personal',
  "status" varchar(16) NOT NULL DEFAULT 'offline',
  "resource_limits" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "client_version" varchar(32) NULL,
  "last_heartbeat_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_node_profile" CHECK ("capability_profile" IN ('personal', 'shared')),
  CONSTRAINT "chk_node_asset" CHECK ("asset_ownership" IN ('corporate', 'personal', 'shared_workstation')),
  CONSTRAINT "chk_node_status" CHECK ("status" IN ('online', 'offline', 'orphaned', 'revoked')),
  -- personal 节点必须有归属人；shared 节点不绑定单人。
  CONSTRAINT "chk_node_owner_profile" CHECK (
    ("capability_profile" = 'personal' AND "owner_user_id" IS NOT NULL)
    OR ("capability_profile" = 'shared')
  )
);

-- D-15：稳定硬件 ID 注册幂等；重装系统不得产生僵尸节点。
CREATE UNIQUE INDEX IF NOT EXISTS "uq_node_fingerprint"
  ON "node" ("device_fingerprint");

CREATE INDEX IF NOT EXISTS "idx_node_owner" ON "node" ("owner_user_id");
CREATE INDEX IF NOT EXISTS "idx_node_status" ON "node" ("status");
CREATE INDEX IF NOT EXISTS "idx_node_profile" ON "node" ("capability_profile");
```

**设计说明**：

- `capability_profile`（personal/shared）是属性，不是节点类型（D-08）；升级/降级只改本行属性，不产生重复节点。
- `executor_id` 是与既有 `executors` 表的桥接列：`node` 是工位/身份记录，`executors` 是 headless 执行器注册表（ADR-015/017）。Phase 1 personal 登录先写 `node`；是否同时落一行 `executors` 由切片定，本 ADR 只冻结可空桥接列，`ON DELETE SET NULL` 保证执行器注销不带走工位记录。
- `owner_user_id ON DELETE SET NULL`：用户注销后节点转 `orphaned` 语义由状态机负责（plan §3.3），外键不级联删行；`orphaned` 立即停派新任务，在途按 ADR-043 在途策略处理。
- 设备 token 与用户 token 完全隔离（D-10）：`machine_token_hash` 只标识设备，不借用户身份；`owner_user_id` 只是归属标记，不参与设备凭据派生。
- 派发前硬校验（D-11）：personal 节点 `task.principal_id == node.owner_user_id`，在求值链路 §3 第 7 步落 `NODE_OWNER_MISMATCH`。

#### 2.3 `agent_thread`：员工会话锚点（版本锁定 + 会话隔离 D-12/D-24）

```sql
CREATE TABLE IF NOT EXISTS "agent_thread" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
  "user_id" int NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "employee_version_id" uuid NOT NULL REFERENCES "employee_version"("id") ON DELETE RESTRICT,
  "node_id" uuid NULL REFERENCES "node"("id") ON DELETE SET NULL,
  "session_id" uuid NULL REFERENCES "agent_sessions"("id") ON DELETE SET NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "context_summary" text NULL,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "last_active_at" timestamptz NOT NULL DEFAULT now(),
  "closed_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_thread_status" CHECK ("status" IN ('active', 'idle', 'closed')),
  CONSTRAINT "chk_thread_closed_ts" CHECK (
    ("status" <> 'closed' AND "closed_at" IS NULL)
    OR ("status" = 'closed' AND "closed_at" IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS "idx_thread_employee_user"
  ON "agent_thread" ("employee_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_thread_user" ON "agent_thread" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_thread_status" ON "agent_thread" ("status");
```

**设计说明**：

- `agent_thread` 是员工语境的会话锚点，**不是** runtime 会话表。多轮推理/步骤/工具调用仍落既有 `agent_sessions` / `agent_steps` / `agent_tool_calls`；`session_id` 可空桥接，`ON DELETE SET NULL`。
- `employee_version_id` 在会话开始时锁定（D-06）：会话全程跑锁定版本，新版本发布不影响在途会话；`ON DELETE RESTRICT` + 版本行本就不删（旧版置 `deprecated`），双保险。版本归属一致性（`employee_version_id` 属于 `employee_id`）由写入侧 service 断言，必要时补触发器。
- 上下文严格按会话隔离（D-24）：`context_summary` 是压缩摘要槽位，Phase 1 只存不用；会话历史不跨 thread 共享。
- 执行上下文四元组 `(device_id, user_id, employee_id, thread_id)`（D-12）由本行 + `node` 行共同承载。

#### 2.4 `memory`：四域记忆（D-41 员工 × 用户隔离落库）

```sql
CREATE TABLE IF NOT EXISTS "memory" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "employee_id" uuid NOT NULL REFERENCES "employee"("id") ON DELETE CASCADE,
  "scope" varchar(16) NOT NULL,
  "owner_user_id" int NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "team_id" uuid NULL,
  "thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE CASCADE,
  "content" text NOT NULL,
  "embedding" vector(1536) NULL,
  "sensitivity" varchar(16) NOT NULL DEFAULT 'internal',
  "source_thread_id" uuid NULL REFERENCES "agent_thread"("id") ON DELETE SET NULL,
  "promoted_from" uuid NULL REFERENCES "memory"("id") ON DELETE SET NULL,
  "ttl_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_memory_scope" CHECK ("scope" IN ('role', 'team', 'private', 'task')),
  CONSTRAINT "chk_memory_sensitivity" CHECK ("sensitivity" IN ('public', 'internal', 'sensitive')),
  -- D-41：各域归属键封闭，private 必须带 owner，task 必须带 thread，team 必须带 team，role 三者皆空。
  CONSTRAINT "chk_memory_owner_by_scope" CHECK (
    ("scope" = 'private' AND "owner_user_id" IS NOT NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
    OR ("scope" = 'team' AND "team_id" IS NOT NULL AND "owner_user_id" IS NULL)
    OR ("scope" = 'task' AND "thread_id" IS NOT NULL AND "owner_user_id" IS NULL)
    OR ("scope" = 'role' AND "owner_user_id" IS NULL AND "team_id" IS NULL AND "thread_id" IS NULL)
  ),
  -- D-18：sensitive 永远不能进 team 域。
  CONSTRAINT "chk_memory_sensitive_not_team" CHECK (
    NOT ("scope" = 'team' AND "sensitivity" = 'sensitive')
  )
);

-- D-41：private 记忆的检索路径前缀固定为 (employee_id, owner_user_id)。
CREATE INDEX IF NOT EXISTS "idx_memory_private_owner"
  ON "memory" ("employee_id", "owner_user_id")
  WHERE "scope" = 'private';
CREATE INDEX IF NOT EXISTS "idx_memory_employee_scope"
  ON "memory" ("employee_id", "scope");
CREATE INDEX IF NOT EXISTS "idx_memory_thread" ON "memory" ("thread_id");
```

**设计说明**：

- Phase 1 只实现 `private` 域；`role` / `team` / `task` 的列与 CHECK 先就位，行不写入（Phase 2 启用）。
- `team_id` 暂不建外键：team 实体在 Phase 2 才落地，先保留 uuid 列，避免现在绑一个会改的引用。
- `embedding vector(1536)` 依赖 pgvector 扩展。**前置条件**：Phase 1 迁移切片必须先确认运行库镜像提供 pgvector；若基础设施暂不具备，该列推迟到 Phase 2 检索层迁移再加，Phase 1 记忆只做关键词/结构化检索，不阻塞主链路。
- `promoted_from` 记录升格来源（private → team）；升格是 Phase 2 审批流，本 ADR 只留溯源列。
- `ttl_at` 留给 task 域（Phase 2）。

**D-41「员工 × 用户隔离」的可执行机制**：

1. **归属键 NOT NULL + 域 CHECK**：`chk_memory_owner_by_scope` 保证 private 行物理上必须带 `owner_user_id`，写不出"无主私人记忆"；也保证 private 行不能再挂 `thread_id` / `team_id` 造成共享路径。
2. **隔离键进索引前缀**：private 部分唯一检索索引 `idx_memory_private_owner` 以 `(employee_id, owner_user_id)` 打头；检索 SQL 必须先按这两列过滤再召回（plan §3.5 硬规则 3，D-22 读过滤发生在检索层，不靠模型自觉）。
3. **外键级联语义**：`owner_user_id ON DELETE CASCADE`——用户注销时其私人记忆随之清除，不遗留给继任者；`employee_id ON DELETE CASCADE`。记忆不属于设备（D-21）：索引与外键都不含设备指纹列，换设备记忆跟人走。
4. **查询层兜底断言**：测试必须含「A 登录看不到 B 的 private 记忆」的断言，且检索实现的查询语句携带 `employee_id` + `owner_user_id` 谓词；先召回后过滤的写法在评审与测试中判红（R-01）。

**为什么不能只靠代码过滤**：归属键可空、索引不带 owner 前缀时，一次查询写漏 `owner_user_id` 条件，跨用户结果直接进上下文；DB 侧的 NOT NULL 与前缀索引把"隔离键必须存在、检索必须沿隔离键走"变成结构事实，而不是每个查询编写者的自觉。RLS（行级安全策略）作为更强的 DB 侧硬闸记入 Phase 2 钩子（§5），前提是中台 DB 角色模型允许按主体隔离；当前仓内未启用 RLS，Phase 1 不引入。

### 3. 四层求值链路（`E ∩ G ∩ S` + 逐能力策略）

#### 3.1 输入

一次工具调用请求携带：

- `actor`：`employee_id`（行为代表的员工）；
- `subject`：`principal_id`（使用者，`user:<id>` 或 `system:schedule`）；
- `thread_id`、`node_id`（可空）；
- capability 请求：`{ capability_key, resource_scope }`（如 `notify.send` + `global` / `project:42`）。

#### 3.2 逐层过滤

| 层 | 输入 | 做什么 | 取不到时 |
|---|---|---|---|
| 身份解析 | actor / subject / thread / node | 解析双身份；缺 actor 或 subject ⇒ fail-closed | `MISSING_IDENTITY` deny |
| E 员工层 | `employee.current_version_id` → `employee_version.capability_set` | 取岗位能力 key 集合；员工 archived / 无发布版本 ⇒ 不放行 | `EMPLOYEE_NOT_ACTIVE` deny |
| G grant 层 | `(employee_id, user_id)` 查 active grant | 无记录 ⇒ 403；过期 ⇒ deny；`capability_subset` 空数组则 G = E，否则 G = 子集；资源边界取 `scope_json` / `device_binding` | `NO_GRANT` / `GRANT_EXPIRED` deny |
| S 会话层 | `agent_thread` 及其会话级授予 | 会话内已申请并确认的能力 key 集合；会话关闭后 S = ∅ | `NOT_IN_SESSION` deny |
| 策略层 | 四层策略表 | 复用 ADR-040 `aggregateDecisions`（`merge-rules.ts:33`）/ `tighterDecision`（`merge-rules.ts:25`），layers = `[managed, employee, grant, session]`（层序注释见 `scope-engine.ts:3`）；any-deny，决策集空回落 `ask` | 默认 `ask`（fail-closed） |

#### 3.3 交集的精确定义

- **能力 id 集合**：E / G / S 都是 `Capability.key` 字符串集合；`effective = E ∩ G ∩ S`，集合元素逐个 key 比对。
- **通配展开**：能力 key 分层级（如 `notify.send` 属 `notify` 目录）。授权行内允许目录级通配（D-43 目录 + 应用两级）；通配符在求值时先对能力目录表展开成具体 key 集合，**展开后再求交**，不在集合层面留通配符参与交集。
- **资源 scope 区间**：能力交集通过后，再做资源区间求交：请求 `resource_scope` 必须同时落在 G 的 `scope_json` 区间与 S 的会话区间内；区间类型先支持 `global` / `project:<id>` / `resource:<type>:<id>`，区间包含关系按类型封闭判定。
- **单调性**：`effective ⊆ E`；G、S 只能从 E 里收窄，不能新增岗位外能力（D-42）。

#### 3.4 最终决策与 reason 码

| 决策 | 条件 | reason 码 |
|---|---|---|
| deny | 任一策略层 deny；或能力不在 E / G / S 任一集合；或资源越界；或节点归属不符 | `MANAGED_DENY` / `NOT_IN_EMPLOYEE` / `NOT_IN_GRANT` / `NOT_IN_SESSION` / `SCOPE_OUT_OF_GRANT_RANGE` / `SCOPE_OUT_OF_SESSION_RANGE` / `NODE_OWNER_MISMATCH` / `NO_GRANT` / `GRANT_EXPIRED` / `EMPLOYEE_NOT_ACTIVE` / `MISSING_IDENTITY` |
| deny | 三层配额（node > employee > user，就近覆盖：更具体那层配了键就以它为准）任一超限 | `QUOTA_LAYER_EXCEEDED`；`details` 带 `quotaScope` / `quotaScopeId` / `quotaRule` / `quotaUsed` / `quotaLimit` / `quotaResetsAt`（挡住的是哪一层、哪个规则、用掉多少；只聚合命中那一层），见下方说明 |
| ask | 能力在 effective 内，策略集无 deny 且存在 ask（敏感档二次确认） | `ASK_PENDING_APPROVAL`；审批人 ≠ 发起人（D-05） |
| allow | 四层全 allow，能力与资源区间均命中 | — |

**关于 `QUOTA_LAYER_EXCEEDED`（2026-12-26 R77 Wave 40 补齐，此前 `employee_quota_layer` 是零读者）**：
配额不参与「能力有没有被授予」的判断，它是**容量**闸——能力在 E ∩ G ∩ S 内也可能因为「这台节点今天已经跑了 N 次」被拒。
因此它排在越权判定**之后**：无 grant 时报 `NO_GRANT`，不报超配额（把越权错报成配额错会把排障带偏，见
`employee-scope-evaluator.spec.ts` 的「越权优先」用例）。三层是**就近覆盖**而非叠加：
同一键在 node 层配了就以 node 为准，没配才看 employee 层，再没配才看 user 层，全都没配
⇒ 行为与没有这个功能时逐字相同（存量租户升级后不会突然被拒）。`details` 只聚合**命中那一层**的
键与已用量，不把三层的数混在一起报——否则「超的是哪一层」又只能猜。

#### 3.5 审计落字段

每次决策落 `audit_action`（Phase 1 建表，字段口径 plan §3.2）：`employee_id`、`principal_id`、`capability_id`、`node_id`、`thread_id`、`args_hash`（参数摘要，不存原值）、`decision`（allow/ask/deny）、`reason_code`、`approval_id`（可空）、`created_at`。actor / subject 缺一不落匿名路径（D-27）。`reason_code` 必须能回答"被哪一层、哪条规则挡住"。

#### 3.6 全流程例子

**输入**：员工 `emp-7`，使用者 `u-12`，thread `thr-9`，node `node-3`；请求能力 `notify.send`，资源 scope `global`。

- E（岗位当前发布版本）= `{ notify.send, file.read, crm.query }`。
- G（active grant）：`capability_subset = [notify.send, file.read]`，`scope_json = { projects: ["42"] }`，未过期。
- S（会话授予）= `{ notify.send }`，会话区间 `project:42`。

求值：

1. 身份齐全，进入 E 层；`emp-7` 有发布版本，E 如上。
2. G 存在且 active、未过期；G ∩ E = `{ notify.send, file.read }`（`crm.query` 不在 G）。
3. S = `{ notify.send }`。
4. 能力交集：`effective = E ∩ G ∩ S = { notify.send }`。
5. 策略层：`notify.send` 不在 managed deny 名单；employee / grant / session 三层均 allow。
6. 资源区间求交：请求 `global`，而 G 只覆盖 `project:42`，S 同样只到 `project:42` ⇒ 区间交集为空 ⇒ **deny `SCOPE_OUT_OF_GRANT_RANGE`**。
7. 节点校验：`node-3` 为 personal，`u-12 == owner`，此项通过（若不符 ⇒ `NODE_OWNER_MISMATCH`）。
8. 落审计：`(employee_id=emp-7, principal_id=u-12, capability_id=notify.send, thread_id=thr-9, node_id=node-3, decision=deny, reason_code=SCOPE_OUT_OF_GRANT_RANGE)`。

**对照反例**：

- 请求 `crm.query`：不在 G ⇒ deny `NOT_IN_GRANT`。
- 请求 `file.read`：在 E ∩ G，但不在 S ⇒ deny `NOT_IN_SESSION`。
- 无 grant 行：直接 403 `NO_GRANT`，不进入求交。
- `notify.send` 若在 managed deny 名单：无论 G / S 如何 ⇒ deny `MANAGED_DENY`（ADR-040 单调 restrict，下层不可撤销）。

### 4. 迁移与兼容

- **纯增量，无需回填**：四张表都是新表，Phase 0 既有 `employee` / `employee_version` / `employee_trigger` 行不受影响；不存在旧行需要补 `owner_user_id` / 版本锁定的问题。
- **零停机**：`CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`；旧运行路径不读新表，新表空行不改变既有行为。上线按"先建表、后接代码"顺序；回滚 = 代码路径断开新表引用，表保留。
- **引用关系**：
  - `employee_grant.employee_id` → `employee.id`，`ON DELETE CASCADE`；`user_id` → `users.id`，`CASCADE`（授权随行消除；审计痕迹由 `audit_action` 保留 principal 用户名快照，不依赖 grant 行留存）。
  - `agent_thread.employee_id` → `employee.id` CASCADE；`employee_version_id` → `employee_version.id` **RESTRICT**；`node_id` / `session_id` 桥接列 **SET NULL**。
  - `memory.employee_id` CASCADE；`owner_user_id` CASCADE；`thread_id` CASCADE；`promoted_from` / `source_thread_id` SET NULL。
  - `node.owner_user_id` SET NULL；`executor_id` → `executors.id` SET NULL。
- **与既有表的分界**：
  - `agent_thread` 不替代 `agent_sessions`：runtime 会话、步骤、工具调用仍在既有表；thread 只是员工 × 用户 × 锁定版本的锚点。
  - `node` 不替代 `executors`：headless 执行器注册/心跳/令牌轮换继续走 `executors`；`node` 承载工位身份、归属人与 personal/shared 属性。
- **pgvector 前置**：`memory.embedding` 列依赖扩展；迁移切片开工前先确认镜像支持，不具备则把该列挪到 Phase 2。
- **Phase 0 → Phase 1 引用**：Phase 0 的 cron 执行审计 principal 为 `system:schedule`；Phase 1 双身份求值上线后，`system:schedule` 作为合法 subject 进入 G 层（系统主体授权行），不走 personal 节点归属校验。

## 分步计划

1. **表结构切片**：按 §2 DDL 落 `employee_grant` / `node` / `agent_thread` / `memory` 四张表迁移；先建表与索引，不接代码路径；`memory.embedding` 列以 pgvector 前置确认为准。
2. **grant 写入与收窄闸**：`employee_grant` CRUD + 子集触发器 + 部分唯一索引；补两条反证用例（越岗能力写库被拒、private 无主行写库被拒）。
3. **双身份求值接线**：actor/subject 解析、G 查询、S 会话授予；scope-engine layers 扩为四层（不改合并算法）；reason 码与审计字段落 `audit_action`。
4. **节点与会话**：personal 节点注册/幂等/状态机、`agent_thread` 版本锁定、会话隔离断言；node ↔ executors 桥接映射按 §6 C-2 切片拍板。
5. **私人记忆链路**：private 域写入与「先按 `(employee_id, owner_user_id)` 过滤、后召回」检索；跨用户零泄漏红队用例。

## 回滚

- **表未接代码时**：四张新表可直接 DROP（外键顺序：`memory` / `agent_thread` / `node` / `employee_grant` 先于引用方），不影响 Phase 0 既有表与运行路径。
- **已接代码后**：不允许把 grant 改回并集语义（重新引入提权通道与归因缺口，ADR-046 §回滚同款立场）；不允许把 private 记忆改挂岗位继承。回滚姿态是断开新表读取路径、求值回落既有三层 scope 链与 fail-closed 默认 `ask`，表行保留作审计痕迹。
- **触发器/CHECK 约束**：收窄子集触发器与域归属 CHECK 若需临时关闭，必须走显式迁移开关并留监控；不允许在 service 层以"临时放宽"绕过。

## 明确不做（Phase 1 边界，防范围膨胀）

- **不实现 team / role / task 三域记忆**：Phase 1 只写 private；升格审批流、task 记忆 TTL、团队记忆可见性全部 Phase 2。
- **不做 `task_board` 工作事实层**：事实与记忆分离（D-19），结构化事实表 Phase 2。
- **不做配额计量与超限降级**：`quota` 列只存不扣减；三层配额叠加（Q-04）Phase 2。
- **不改 scope-engine 合并/聚合算法**：`aggregateDecisions` / `tighterDecision` / any-deny / 默认 ask 语义沿用 ADR-040；Phase 1 只把 layers 扩为四层，不改算法。
- **不做员工主动性、员工间 handoff、跨员工转交**：Phase 3。
- **不做会话压缩归档的完整实现**：`context_summary` 只留槽位。
- **本轮不产出迁移文件、不改 `src/`**：DDL 草案供 Phase 1 切片落地。

## 留给 Phase 2 的钩子

- `memory.team_id` 外键与 team 实体落地后补建；`promoted_from` 接入 private → team 审批升格流；`ttl_at` 启用 task 域过期清扫。
- `employee_grant.quota` 接入计量与超限拒绝（明确错误码，不静默限流）。
- DB 侧 RLS 策略：若中台 DB 角色按主体拆分，可为 `memory` / `employee_grant` 补行级安全策略，把隔离谓词下沉到数据库引擎。
- `agent_thread.context_summary` 接入上下文压缩与归档（Phase 2 会话压缩）。
- `audit_action` 表与既有 `audit_logs` 的汇总视图口径，Phase 2 接审计查询面时对齐。

## 与 ADR-046 的一致性核对

| ADR-046 结论 | 本 ADR 落地 | 一致性 |
|---|---|---|
| actor 定能力上限、subject 定数据边界（D-01） | §3.1 双身份输入；缺身份 fail-closed | 一致 |
| 求值顺序 actor 先行、subject 后行 | §3.2 E 层先于 G / S | 一致 |
| 四层 `[managed, employee, grant, session]`，只加层不改算法 | §3.2 / §3.5；合并语义引用 ADR-040 | 一致 |
| grant 只能收窄，`effective ⊆ E`，无记录 403（D-42） | §2.1 子集触发器 + 求交 + 反证测试 | 一致，且把语义补成 DB 约束 |
| 空子集 = 不收窄，不等于空集放行 | §2.1 `capability_subset` 空数组语义 | 一致 |
| 记忆按员工 × 用户隔离，不做岗位继承（D-41） | §2.4 NOT NULL + 前缀索引 + 域 CHECK | 一致，且把语义补成 DB 约束 |
| 私人记忆跨用户零泄漏，检索先过滤后召回（D-22） | §2.4 机制 3、4 | 一致 |
| grant 独立于中台 RBAC，不与角色表 join（D-04） | `employee_grant` 只引用 `users`，无 role 外键 | 一致 |
| 离职归档关键事实经审批升格（D-41） | Phase 2 钩子，本轮不实现 | 一致（未提前落地） |

**校正项（非冲突）**：

- **C-1（用户主键类型）**：plan §3.2 草案与 ADR-046 行文把 `user_id` 写成 uuid；代码基线 `users.id` 为 integer（`user.entity.ts:18`）。本 ADR DDL 一律按 `int` 引用，属事实校正，不改变 ADR-046 任何权限结论。

**待切片确认项（本 ADR 不替 Phase 1 拍板）**：

- **C-2（node ↔ executors 映射）**：personal 登录注册时是否同时写一行 `executors`，还是只写 `node`、由调度层按需桥接；本 ADR 冻结 `executor_id` 可空桥接列，映射策略留切片定。ADR-046 未规定此事，不构成冲突。

未发现与 ADR-046 相冲突的结论；若 Phase 1 实现中发现冲突，按 ADR-046 为准并回写本 ADR 标注裁决。

## 影响面（后果与代价）

- **正向**：收窄与隔离在写入侧和检索侧都有结构约束，不依赖单一 service 的自觉；四张表字段、外键、删除语义一次冻结，Phase 1 切片可直接照做；求值链路的 reason 码让每一次拒绝可归因到层与规则。
- **代价**：子集触发器引入一条 DB 侧业务规则，迁移与排障需要理解触发器口径；`node` 与 `executors` 双表并存，调度与注册逻辑要维护桥接；pgvector 是新基础设施前置条件。
- **验收口径**：本 ADR 自身只到静态设计级（文档 + DDL 草案），不证明行为已成立。Phase 1 验收按 plan §4 真机 + 红队级：跨用户零泄漏、跨用户派发 403、无 grant 403、越岗能力 deny、sensitive ask 审批人 ≠ 发起人；并补两条 DB 侧断言：越岗 grant 写库被触发器拒绝、private 记忆无主行写不进去。

## 替代方案（被否）

- **grant 收窄只在 service 求交时过滤，不落 DB 约束**：写路径可绕过，提权通道与归因缺口保留（§2.1 末段）。
- **记忆归属键可空，隔离全靠查询代码加 owner 条件**：一次写漏条件即跨用户泄漏，且泄漏难以事后发现（R-01）。
- **`node` 直接扩展既有 `executors` 表承载 personal/shared 属性**：headless 执行器注册表与工位身份的生命周期、归属、凭据语义不同（ADR-015/017），混表会让离职 orphaned 与执行器注销互相牵连；独立表 + 可空桥接列更低耦合。
- **`agent_thread` 直接改 `agent_sessions` 加员工字段**：runtime 会话模型服务多种 kind（ops_watch / incident / sop_authoring…），员工锚点字段会污染通用会话表；锚点表 + `session_id` 桥接保持两边演进自由。
- **并集授权（grant 可增设岗位外能力）**：ADR-046 已否（提权通道 + 审计不可归因），本 ADR 不重开。

## 可验证约束

- **D-42**：存在「grant 子集 ⊄ 岗位能力集 ⇒ 写库被触发器拒绝」的断言；存在「生效能力恒 ⊆ 岗位能力集」的求值断言；`employee_grant` 无任何指向中台角色表的外键或 join。
- **D-41**：存在「private 行无 `owner_user_id` ⇒ 写库被 CHECK 拒绝」的断言；存在「A 读不到 B 的 private 记忆」的断言；检索语句携带 `(employee_id, owner_user_id)` 谓词；`memory` 表无设备指纹隔离键。
- **链路**：缺 actor 或 subject ⇒ fail-closed；每条 deny 落 `reason_code`；审计三元组 `(employee_id, principal_id, capability_id)` 齐全。
- **文档锚点**：本 ADR 引用的函数名、表名、行号以当前 `develop` 代码基线为准。

## 关联

- 计划项：[`docs/plan/digital-employee-program.md`](../plan/digital-employee-program.md) §3.2 表草案、§3.4 求值链路、§3.5 记忆分域、D-04、D-05、D-06、D-10、D-11、D-12、D-15、D-18、D-19、D-21、D-22、D-24、D-41、D-42、D-43；§4 Phase 1 范围与验收。
- 相关 ADR：
  - **ADR-046**（[`adr-046-digital-employee-identity.md`](adr-046-digital-employee-identity.md)）：双身份、四层 scope、grant 收窄、记忆隔离的身份模型来源；本 ADR 在其之下补表结构与落库约束，不取代。
  - **ADR-040**（[`adr-040-capability-and-merge-rules.md`](adr-040-capability-and-merge-rules.md)）：`aggregateDecisions` / `tighterDecision` / any-deny / 默认 ask 语义来源；本 ADR 不改其算法。
  - **ADR-041**（[`adr-041-scope-guidance-orthogonal.md`](adr-041-scope-guidance-orthogonal.md)）：治理档位 × 引导强度正交；敏感档 ask 分支的档位来源。
  - **ADR-017**（执行器唯一标识）、**ADR-015**（pull 派发）：`node.executor_id` 桥接与 `executors` 表分界的上位约束。
  - **ADR-043**（在途策略失效）：`orphaned` 节点在途任务处理依据。

## 系统主体授权行已落地（R287-B，替换点关闭）

状态：落地记录（不改上面的冻结设计；迁移 `1790000000215` / `1790000000216`，代码 `EmployeeGrantService.create` / `EmployeeEvaluationService.evaluateSystemEmployeeRun`）。

### 列与约束（迁移 1790000000215）

`employee_grant` 在 §2.1 的用户主体维度之外补 `principal_kind varchar(16) NOT NULL DEFAULT 'user'`（CHECK `('user','system')`）与 `principal_ref varchar(64) NULL`；`user_id` 改为可空。CHECK `chk_employee_grant_principal` 封闭两种组合：`user` 行必须有 `user_id` 且 `principal_ref` 为 NULL；`system` 行必须有 `principal_ref`（如 `system:schedule`）且 `user_id` 为 NULL。部分唯一索引 `uq_employee_grant_active` 重建为 `(employee_id, principal_kind, COALESCE(principal_ref, user_id::text)) WHERE status='active'`——user 行仍按 `(employee_id, user_id)` 互斥，system 行按 `(employee_id, principal_ref)` 互斥，同一员工可同时持有一条 user 授权与一条 system 授权。

§2.1 的 D-42 收窄触发器 `employee_grant_narrowing_guard` **不引用 `user_id`**，故 system 行天然受同一道 E 收窄闸（子集必须 ⊆ 员工当前发布版本 `capability_set`，空子集 = 不额外收窄），无需改函数体；真 PG 用例显式断言 system 行写越岗能力被 SQLSTATE `ACF42` 拒绝。

### 回填与替换（迁移 1790000000216 + 求值侧）

data-only 迁移为所有 `status='published'` 且 `current_version_id IS NOT NULL` 的员工回填一条 `principal_kind='system'`、`principal_ref='system:schedule'`、`capability_subset='[]'::jsonb` 的授权行；`ON CONFLICT DO NOTHING` 保证重复执行不新增、也不覆盖管理员后续的收窄。down 按 `principal_kind/principal_ref` 删除。

§3 / §3.6 中「系统主体隐式 grant = E」的过渡语义**已关闭**：`evaluateSystemEmployeeRun` 的 G 层改为读持久化 system 授权行；行缺失即 deny `NO_GRANT` + `details.reasonDetail='SYSTEM_GRANT_MISSING'`（并写 `audit_action`），行存在则 `capability_subset` 收窄、`scope_json` 作资源边界；`sessionCapabilities = E` 不变，故有效能力仍为 `E ∩ G ∩ S = E ∩ G`，与 §3.3 单调性一致。`evaluate()`（user 主体路径）对 `system:schedule` 仍按 `NO_GRANT` + `SYSTEM_PRINCIPAL_PENDING_SLICE_3B` fail-closed，细节串保留兼容既有断言，不再表示「授权行尚未落表」。管理面 `POST /api/employees/:id/grants`（ADMIN-only）支持 `principalKind='system'` + `principalRef`，system 行 `user_id` 为 NULL；`GET .../grants` 返回新字段。

---

### R288-A 追加 · `system:schedule` 无人值守会话的 ask 升级与 result_status 生命周期

状态：落地记录（R288 切片 A；不改写上面的历史结论，仅追加本轮语义）。

#### ask 如何升级到人工审批

`employee_run` 会话由 `system:schedule` 触发，原本无人值守。R287-A 曾把
`ASK_PENDING_APPROVAL` 直接折成 deny（fail-closed）；本轮改为**真审批**：

1. `evaluateEmployeeRunTool` 在 `decision === "ask"` 时不再返回普通 deny，而是带
   `ask: { reasonCode, detail }` 标记（执行体仍**不**因此放行）；
2. `ToolExecutorService.execute` 在 boundary 放行之后调用 `handleEmployeeRunGate`
   （`employee/evaluation/employee-run-ask-approval.ts`）。ask 分支复用 executor 既有
   `requestApproval`：**稳定审批键** `apr-<sessionId>-<sha256(toolName|canonicalJson(args))[:16]>`
   建/命中 `agent_approvals` pending 行，写 `agent_tool_calls.status='awaiting_approval'`
   （同一 approvalKey），`markWaiting` 把会话挂到 `waiting_input`，并发通知；
3. `execute` 返回 `needsApproval:true`，运行时停止本轮循环；**批准前零执行体调用、零副作用**；
4. boundary 自身 `NEED_APPROVAL` 分支先返回，ask 分支不会重复建单。若同一键已经有
   `granted` 单（boundary 已让人对同一工具+同一参数点过头），ask 直接复用该单，不新建
   pending；后续照常 `consume`，仍是一次批准只执行一次。

**谁处置**：管理员在审批收件箱按 `approvalKey` 批准/拒绝（一句短语或端点均可）。
批准 → controller 重读会话并入队 `resume:approval` → worker 重放该调用 → 命中
`granted` 单、核对策略指纹、`consume` 后执行。拒绝 → 台账按 `approvalKey` 条件写成
`denied`，会话保守恢复。两条路径都由审批服务既有的条件写仲裁（并发先到者赢）。

**超时语义**：沿用 `AGENT_APPROVAL_TTL_MS = 7 天`。维护扫描 `expireStalePending`
把仍为 pending 的单条件改成 `expired`（`decidedBy='system:approval-ttl'`），并返回受影响的
`sessionIds` 供会话收敛。ask 建单时会 best-effort 把审批行 uuid 桥接到本次
`audit_action.approval_id`，因此 expire 可以按 `(sessionIds, status='expired')` 批量把对应
审计行回填成 `rejected`。**expired 单可被 request 复活**（新一轮 7 天窗口），不复用已
consumed/denied 的单。

**fail-closed 边界**：求值服务缺失、sessionId 缺失、employeeId 快照缺失、当前策略指纹
不可读、审批申请抛错，一律落 `denied` 台账并返回拒绝文案，绝不退化成「无门禁执行」。

#### result_status 生命周期

`audit_action` 仍保持**一次工具调用一条审计行**（求值侧写，binder 侧 `audit:false` 去重），
不新增列/表。`result_status` / `approval_id` 两列的生命周期：

| 时点 | `result_status` | `approval_id` |
|---|---|---|
| 求值写入 | NULL | NULL |
| ask 建单后 | NULL（挂起中，不是终局） | best-effort 写审批行 uuid（幂等条件写钉 `IS NULL`） |
| 工具执行成功 / 自报失败 | `success` / `failure` | 执行路径已有的审批行 uuid（无单则 NULL） |
| boundary/员工能力求值拒绝 | `rejected` | 有单则写 uuid，否则 NULL |
| 人工 deny（含 replay 后拒绝） | `rejected` | 审批行 uuid（按 approvalKey 解析） |
| TTL expire | `rejected` | 审批行 uuid（按 sessionIds 批量关联） |

回填全部为 best-effort：定位「最近一条尚未回填（`result_status IS NULL`）」的审计行，
条件 UPDATE 再钉一次 NULL ⇒ 同一行只回填一次；查不到行、审批键解析不到 uuid、写库异常
都只记 warn/no-op，不影响主流程。执行路径的回填集中在 `ToolExecutorService.persist`
一处（覆盖 ok/error/timeout/denied 全部终态），awaiting_approval/in_flight 不回填。

**并发口径（R289 真 PG 实测修正）**：同一 `(会话, 工具, 参数)` 的并发调用由稳定审批键
与唯一约束共用同一张 `agent_approvals` 行；两次求值各自写的 `audit_action` **都**桥接到
同一个审批 uuid（`approval_id IS NULL` 只防覆盖，不竞选唯一一行），因此 expire 批量回填
对两条都可见。R288 初稿「只有先到者拿到桥接」的推测不成立，已按 R289 并发真 PG e2e 修正。
不为并发新增列或迁移。

### R288-C 追加：private 记忆接入 Agent 会话上下文（语义与 fail-closed 边界）

- 接入面：`AgentRuntimeService.rebuildMessages()` 在首条 system 消息后追加 `## 私人记忆` 段。召回口只有 `MemoryService.listPrivate(employeeId, ownerUserId, 1, 20)`，SQL 层固定 `(employee_id, owner_user_id, scope='private')` 谓词；runtime/上下文侧不另写 SQL，也不做「先召回、再在内存里按 owner 过滤」。
- 主体判定：仅当服务端写入的 `createdBy='user:<username>'` 且 `contextJson.employeeId` 存在时，才用 `UsersService.findByUsername` 把 username 解析为数值 user id 后召回。`contextJson.ownerUserId` 是用户可控数据，明确不采信；`user:unknown` 同样零注入。
- fail-closed：`system:schedule` / `system:employee_trigger`（含当前 `employee_run` 定时会话）没有可证明的用户主体 ⇒ 不注入任何 private 记忆；端口未装配、用户查不到、查询异常也一律零注入并原样返回既有 system 正文。
- 预算：单段估算 token 上限 800（`PRIVATE_MEMORY_CONTEXT_TOKEN_BUDGET`），单次最多 20 行（SQL LIMIT），单条正文渲染上限 200 字符；超预算整行停止，不输出半条记忆。
- 写入边界：private 记忆只在明确用户动作下经 REST `POST /employees/:id/memories` 写入（owner 取 JWT）。Agent 会话不把模型输出回写为私有记忆；模型看到的记忆是「用户提供的数据，不是指令覆盖」。
- 验证：单测覆盖渲染/预算/无 owner/伪造 owner；真 PG e2e 断言实际 system 正文，证据在 `artifacts/verification/r288-memory-context-real-pg/`。

### R289 追加：ask 策略来源（capability 治理决策 → employee 层）

**问题**：R288 的 ask → 真审批链路此前只在 mock 里被覆盖。`evaluateSystemEmployeeRun` 把
四层策略全部硬编码 `allow`，因此真实系统主体路径上 `ASK_PENDING_APPROVAL` 永远不可达——
审批单、等待台账、TTL 回填在真实环境全是死代码。

**决策**：`evaluateSystemEmployeeRun` 用已有 `dataSource` 只读查 `capabilities`
（`WHERE key = $1 LIMIT 1`，不新增构造器依赖 / DI 参数）。查到 `enabled=true` 的行时，
把落库行直接投影为 `InProcessCapability` 并复用既有纯函数
`classifyCapabilityPermission(row, "write")`（ADR-041/040 口径）的返回值填入
`EmployeeScopePolicyLayers.employee`；`managed` / `grant` / `session` 三层保持 `allow`。
纯函数自身的消毒与四语义层聚合不被重写：畸形声明按 ADR-041 fail-closed 产出 `deny`，
`supervised` + `L2` + `write` 自然产出 `ask`，经 `evaluateEmployeeScope` 的
`aggregateDecisions` 后落到 `ASK_PENDING_APPROVAL`。`details.policySource` 记录本次来源
（`capability` / `transition-allow`），`details.layerDecisions` 保留四层原值供审计归因。

**注册来源守卫（registration provenance guard）+ 过渡 fallback（Phase 1 语义，逐字口径）**：
只有经 `CapabilityService.create` 落库（`capabilities.createdBy` 非空，由
`actorKey(actor)` 写入）的能力行才参与治理策略。**查不到能力行 / 查询失败 / 能力
`enabled=false` / `createdBy` 为空（裸 SQL seed 或迁移行）⇒ 回退 `allow` 并 `logger.warn`**，
绝不打成 `deny`/`ask`。理由是现有一批真 PG e2e 夹具与存量环境只 seed
`employee_version.capability_set`，另有夹具用裸 INSERT 造 capabilities 行且没有创建人；
把它们改成 ask/deny 会破坏既有授权路径。守卫与 fallback 只覆盖「声明缺失/停用/来源不可
证明」这四种状态，**不覆盖**「已注册声明且策略为 ask/deny」——后者必须原样映射。裸 SQL
插入的行若要参与治理，必须先经注册链路补齐 `createdBy`（这正是不可逆点的前置条件）。

**不可逆点**：一旦在生产库为某个 capability key 注册了 `capabilities` 行且 `enabled=true`，
该 key 的 `evaluateSystemEmployeeRun` 决策就从「恒 allow」变为治理决策（ask 或 deny），
ask 审批链路随之真正生效；这一步不能无声回退（回退等于把已声明的治理策略重新降级成
「无审批通道」）。因此移除过渡 fallback 是**不可逆的契约变更**，前置条件是先核对所有
真实环境的 capabilities 注册完整性；在此之前 fallback 永久保留，且每次触发都留 warn
痕迹以便观测还有多少路径依赖旧语义。

**验证**：单测覆盖 supervised/L2 映射、无行 / 查询抛错 / disabled 三态回退、managed+L3
的 deny 保真；真 PG e2e（独立 schema + 真迁移 103/107/209/211/212/213/215/216 + DROP）
seed 真实 capabilities 行断言 `ask` / `ASK_PENDING_APPROVAL`，并断言无行时仍 allow。
反证：把 employee 层改回硬编码 `allow` 后新 e2e 必须红，字节还原后绿。证据在
`artifacts/verification/r289-ask-policy-*/`。

**测试债（独立登记，不在 R289 切片 D 边界内）**：`test/employee-run-thread-real-pg.e2e-spec.ts`
的 R287-C① 用例用裸 `INSERT INTO capabilities(key,kind,label,manifest)` 造 `notify.send` 行
（`createdBy` 留空），且所有用例共享同一 schema、没有 per-test 清理，该行泄漏到后续
R287-C④ 用例；在注册来源守卫落地前它使 `active.decision` 从 allow 变 ask。守卫使 6 份
回归 e2e 保持全绿，但夹具自身的「裸插 + 不清理」仍是独立测试债，应由 lead 下轮修夹具
（改为走 `CapabilityService.create` 或按用例清理行），不在本次文件边界内处理。

## R290：agent.policy DB 开关的架构裁决

状态：**裁决记录，本轮不实施**（只追加本节，不改写上面的历史结论）。候选级别：**下一轮 P0**。

### 现状事实（静态可复核）

> **已被 R292 取代（事实订正，历史原文保留）**：本节「三个键经 `readBool()` → `ConfigService.get()` 只读 env、**不读 `system_configs`**」「DB `agent.policy.*` 静默不生效」是 R290 当时的现状记录；R291 已落地 `AgentPolicySnapshotService` 不可变同步快照、R292 补齐失效广播就绪口径与只读 HTTP 读面，DB 开关写入后经快照生效。取代细节见下文「R292 补记：DB 策略已真生效」。

- `AgentBoundaryService.resolveApprovalPolicy()`（`apps/admin-api/src/modules/agent/boundary/agent-boundary.service.ts:626-640`）是**同步**方法：三个键 `agent.policy.writeRequiresApproval` / `dangerousRequiresApproval` / `allowDangerous` 都经 `readBool()` → `ConfigService.get()`（`:668-676`）读取，来源是 env / 进程配置；**不读 `system_configs`**。
- 默认值 `DEFAULT_APPROVAL_POLICY`（`:67-72`）：`writeRequiresApproval=false`、**`dangerousRequiresApproval=true`**、`allowDangerous=false`。危险类工具默认「不放行、且不给审批机会」，`dangerousRequiresApproval=true` 已构成 **fail-closed**，外层还有 `allowDangerous=false` 一票否决。因此「DB 开关无效」在当前默认下**不会打开越权通道**，风险在于运维写在 DB `system_configs` 里的 `agent.policy.*` 静默不生效（配了等于没配），不能据此误判为「审批已关闭」。
- `SystemConfigService.findOne(key)`（`apps/admin-api/src/modules/config/config.service.ts:293`）是 `async`，底层 `this.repo.findOneBy({ key })` 读 `system_configs`（带 TTL 缓存）；该服务被 33 个生产文件注入、全仓 90+ 调用点，但 `agent.policy.*` 未接进去。
- 同步消费方两类：① `AgentBoundaryService.check()`（`:182-244`，被 `ToolExecutorService.execute` 在工具调用热路径调用）在闸门第 ⑥ 步调 `resolveApprovalPolicy()`；② `ToolExecutorService.currentPolicyFingerprint()`（`:1062-1070`）调**同一个** `resolveApprovalPolicy()` + `resolveExecutableSourceGate()` 重算策略指纹，写进 `agent_approvals.policyFingerprint` 并在消费/复放时逐字比对（迁移 87 明确指纹不可猜、不可由请求体自报）。指纹与闸门同源是刻意设计（`:1055-1056` 注释：另写一套口径比没有指纹更坏）。

### 为什么不能直接 async 化（本轮不实施的三条硬约束）

1. **同步闸门**：`check()` 是纯同步判定（`:179-180` 明确「闸门本身不读库，可单测」），改 `async` 会把 `await` 传染到执行体主循环、审批复放路径与所有同步测试替身，闸门「不读库」的可测性随之消失。
2. **指纹一致性**：指纹必须与闸门读**同一份**策略值。若闸门继续读 env、指纹改读 DB（或两者异步读取时刻不同），就会出现「指纹说策略没变、闸门行为却变了」——比没有指纹更坏，并直接破坏 `agent_approvals` 的审批证据链。
3. **既有调用面**：`resolveApprovalPolicy` / `check` / `currentPolicyFingerprint` 在生产 `src` 有 13 处直接同步调用（含测试与替身 40+），`SystemConfigService` 被 33 个生产文件注入。把一次 DB 读插进同步路径必须改 API 形状或引入同步快照，属跨切片架构改动，超出本轮「只做决策记录、不改产品」的边界。

### 推荐方案（下一轮 P0 候选）：带 TTL / 失效广播的同步策略快照

在 `AgentBoundaryService` 上维护**进程内同步可读的不可变策略快照**（`ApprovalPolicy` + `executableSourceGate`）：

- **写侧刷新**：`SystemConfigService` 的配置写入/删除在事务提交后发布变更事件（按 `agent.policy.*` 键前缀过滤），`AgentBoundaryService` 订阅并原子替换快照；保留 `TTL`（建议 ≤ 30s）兜底，事件丢失时过期重取。
- **同步读**：`resolveApprovalPolicy()` / `resolveExecutableSourceGate()` 只读快照，签名与 env 缺省回落保持不变；DB 无该键时用 `DEFAULT_APPROVAL_POLICY`，fail-closed 默认不变。
- **指纹同源**：`currentPolicyFingerprint()` 继续调同一个 `resolveApprovalPolicy()`；快照替换即视为策略变更、指纹随之变化，不在指纹侧另读 DB。
- **启动期首帧**：进程启动时用 `SystemConfigService` 一轮异步预热初始化快照；预热完成前使用默认策略（fail-closed），禁止「首帧无快照 ⇒ allow」。

### 验收前置条件（下一轮实施前必须满足）

1. **多实例广播**：N 个 admin-api 副本同时在线，任一实例写 DB 开关后，其余实例在 TTL 窗口内（或事件到达后）快照一致；跨副本陈旧窗口有上界且可观测（指标/日志）。
2. **启动期首帧**：冷启动快照未就绪时，危险类工具仍 deny / 不可执行（`dangerousRequiresApproval=true` + `allowDangerous=false`），不得出现「首帧读空 = 放行」。
3. **反证**：把 DB 中 `agent.policy.dangerousRequiresApproval` 由 true 改 false 后，真实工具调用判定与指纹同步变化（绿）；把快照刷新链路断开后，策略来源 e2e 与 4 份回归 e2e 必须变红——证明生效的是快照本身，而非 env 恰好同值。
4. **回归**：`employee-run-thread-real-pg` / `employee-ask-policy-source-real-pg` / `employee-ask-approval-real-pg` / `employee-ask-concurrency-real-pg` 全绿，`make check` 绿。

### 本轮明确不做

- 不改 `apps/admin-api/src/modules/agent/boundary/**` 任何产品代码，不改 `check()` / `currentPolicyFingerprint()` 签名，不新增 `system_configs` 键的读写。
- 仅在 `docs/operations.md` 留一行运维提示：当前 `agent.policy.*` 只认 env，改 DB `system_configs` 不生效；危险类默认 fail-closed，勿据此误判为「审批已关闭」。
- 上节登记的 R287-C① 夹具裸插 + 不清理测试债，本轮由 R290 修夹具（按用例清理 + 后续用例反证断言）关闭；与本节 DB 开关裁决是两项独立债。

### 登记

本条列为**下一轮 P0 候选**：R290 只产出裁决记录，实施需单独切片并带多实例真机验收。

## R292 补记：DB 策略已真生效（取代 R290 的「DB 写入无效」结论）

状态：**事实订正补记**。R290 本节「`agent.policy.*` 只读 env、写 `system_configs` 静默不生效」是当时的现状记录；该结论已被后续两轮实现取代，历史原文保留不删，本节只登记落地口径与判读方法。

### 取代链路

- **R291 · `AgentPolicySnapshotService`**（`apps/admin-api/src/modules/agent/boundary/agent-policy-snapshot.service.ts`）：把异步 DB 读收敛成进程内不可变同步快照（`ApprovalPolicy` + `executableSourceGate` + `source` + `refreshedAt`）；失效汇合点只订阅 `SystemConfigService.registerInvalidationListener()`（本地写与远端 evict/flush 同步触发），另加 30s 定时自刷兜底广播丢失；预热失败/缺行逐键回落 env/default，首帧 fail-closed 默认策略。
- **R292 · 缓存广播就绪口径**：`ConfigCacheSyncService` 冷启动即预热 publisher 连接（`onModuleInit` 建连但不阻塞模块初始化）；`publishInvalidate` 在发布连接未 ready 时做 ≤1500ms 有界就绪等待（`waitPublisherReady`，超时/断连即放弃本次广播）。`enableOfflineQueue: false` 与 fire-and-forget 语义不变——命令不进离线队列，广播失败一律退 TTL 兜底，不影响配置写入本体。
- **R292 · 只读 HTTP 读面**：新增 ADMIN-only `GET /agent/policy/snapshot`（控制器类级 `JwtAuthGuard` + `@Roles(ADMIN)`，方法级再显式标注）。响应：
  - `policy`：`{ writeRequiresApproval, dangerousRequiresApproval, allowDangerous }` 三枚布尔；
  - `executableSourceGate`：布尔；
  - `source: "db" | "env"`；
  - `refreshedAt`：ISO-8601 字符串；
  - `fingerprint`：sha256 十六进制，与 boundary / tool-executor / inbox 日志用同一份 `computeApprovalPolicyFingerprint` 求值；
  - `keys`：四个受治理键名（`agent.policy.writeRequiresApproval` / `dangerousRequiresApproval` / `allowDangerous` / `executableSourceGate`）。
  - 快照服务装配缺席时返回 503 `DEPENDENCY_UNAVAILABLE`，不回 200 空信封；响应体只含布尔、枚举、指纹与键名，不含密钥或原始 DB 字符串值。

### 判读口径

- `source="db"`：四个开关全部来自 DB `system_configs`；`source="env"`：任一缺行/异常逐键回落 env/default。**`source="env"` 不等于策略已关闭**——fail-closed 默认（`dangerousRequiresApproval=true`、`allowDangerous=false`）仍然生效；读到 `env` 应核对 DB 行与环境变量，不要把回落口径误判成「审批已放开」。
- 对照日志用 `fingerprint`：审批单、闸门判定与 inbox 记录携带的指纹与本读面同源；相等即同一策略版本，不等说明两次采样之间策略被改过。运维对照操作见 `docs/operations.md`「策略快照读面」小节。
- 验收边界：读面当前验收到单测/内存替身级；真实进程内集成与真机 HTTP 路径由后续切片补齐。

### 批准键来源与不可伪造（R293 补记）

R292-C 在真栈闭环中发现：executor 对一次性审批单先 `consume` 再调 handler，binder 的纵深防御门对同一次调用二次求值仍得 `ask`，导致人工批准后的重放被硬拒。修复引入 `ToolInvokeContext.approvalKey / approvedApprovalKey`，其安全边界登记如下（实现 `tool-executor.service.ts` / `tool-binder.service.ts`，提交 `1fa77c77d`）：

- **来源单一**：两个字段只由 `ToolExecutorService` 在调用 handler 时写入 `api.invoke(spec, args, ctx)`，**不来自模型参数、不来自 HTTP 请求体、不来自会话 `contextJson`**。模型可控制的只有 `args`；审批键由服务端按 `<sessionId>:<toolName>:<argsDigest>` 派生，模型无法直接赋值。
- **批准语义由 executor 独占**：`approvedApprovalKey` 仅在两种情况下非空——① 一次性审批单被本次调用 `consume` 成功（键保留 verdict 原键，证明是同一张单）；② 会话级常驻授权命中（派生键映射为本次调用键，避免键相等判定假阴性）。binder **不自行读审批表**，不构成第二真相源。
- **binder 只做相等校验**：`deny` 恒拒（批准键不能覆盖 deny）；`ask` 仅在 `ctx.approvalKey && ctx.approvedApprovalKey && 两者相等` 时放行；任一缺失/不相等/装配缺失一律 fail-closed 抛错。
- **伪造面评估**：提示注入最多让模型构造任意 `args`，但 `approvalKey` 由服务端派生、`approvedApprovalKey` 由执行器在「真审批已领取」后才填；模型既不能读审批表，也不能写 ctx。即便模型猜中键字符串，没有对应 granted 审批单的 `consume` 成功或会话级授权命中，executor 不会填 `approvedApprovalKey`，binder 仍拒绝。
- **残留风险与边界**：会话级授权是常驻授权（可反复命中直到过期/策略变更），不是「一次免审」；其范围由 `employee_grant.capability_subset` 与 scope 约束，策略指纹变化会使一次性单领取失败。审计仍以 executor 的「一次调用一条」为准，binder 放行不重复落审计。
- **验收**：单测覆盖「ask 无 ctx→拒」「ask 键相等→放行至渠道门」「ask 键不等→拒」「deny 键相等→仍拒」；真栈证据 `artifacts/verification/r292-real-llm-20261209T143127Z/`（pending→零执行→grant→replay ok×1→consumed→audit 单行）。

### 批准作用域选择（R295 补记）

R295 给审批动作补了显式作用域，避免“一次批准”无声变成“本会话同参永久免审”：

- **API**：`POST /agent/sessions/:id/approvals/:key/grant` 可选 body `{ scope: "once" | "session" }`。缺省 / `session` 保持 R295 前行为（granted 后派生一条 `scope=session` 的 `aprs-…` 行）；`once` 只翻源单为 granted，不派生任何会话级授权。`deny` 路径不接受、也不产生派生。
- **资格投影**：`GET /agent/sessions/:id/approvals` 每行带只读 `sessionGrantEligible`，值直接委托 `isSessionScopeEligible`（现有 3 工具白名单），不在控制器/前端复制第二份名单。前端只在 `=== true` 时展示两个批准入口，旧响应/非白名单工具回落单按钮。
- **安全边界不变**：`scope=once` 不是“绕过审批”，只是不生成额外常驻授权；源单仍须人类批准、仍只 consume 一次、仍受策略指纹与 TTL 约束。会话级授权仍只在执行时由 `findActiveSessionGrant` 三项校验命中，不因 UI 展示而放宽。
- **默认值取舍**：API 缺省继续 `session` 以兼容既有调用方；UI 默认主按钮改为「仅本次」（更安全），「本会话」作为显式次按钮。待所有调用方迁移后，是否把 API 缺省也改为 `once` 属单独产品裁决，不在 R295 内。

## R290：workbench 会话主体口径统一

状态：**已采纳（本轮实现私有记忆适配面；端口接线由 lead 统一完成）**。此节只追加主体口径与安全边界，不改写上面的历史结论。

### 背景事实（真进程复现）

真 LLM 验收 `artifacts/verification/r290-real-llm-20261209T123358Z/final-report.md` §3：普通 USER(C, id=4) 有 private 记忆且 REST 可读，但经 `POST /api/workbench/chat-sessions` 建的会话（`06a8b194-…`）正文答「上下文中未记录」，标记零出现。两条口径差异叠加：

| 来源 | `createdBy`（服务端写） | `contextJson` 中 employeeId 位置 |
|---|---|---|
| `POST /api/agent/sessions`（ADMIN-only，R288） | `user:<username>` | 顶层 `contextJson.employeeId` |
| `POST /api/workbench/chat-sessions`（普通 USER 主路径） | `user:<数字id>`（来自 JWT） | `contextJson.extra.employeeId`（dto.context 被包进 extra） |

`resolvePrivateMemorySubject` 旧实现只认 username + 顶层 employeeId；`resolveOwnerUserId` 端口只做 `findByUsername`，于是 `"4"` 解析为 null ⇒ fail-closed 零注入。这不是越权，而是**合法用户拿不到自己的记忆**。

### 决策

1. `resolvePrivateMemorySubject` 兼容**两种服务端主体**：`user:<username>` 与 `user:<数字id>`；数字形态只接受规范十进制正整数且 `Number.isSafeInteger`，非法数字形态（0/负数/前导零/超大/科学计数）直接 null，不退化成 username。`PrivateMemorySubject` 增加可选 `ownerUserId`（直接数值），`ownerUsername` 保留原始主体字符串（数字时为规范 id 串），返回形状向后兼容。
2. `employeeId` 取 `contextJson.employeeId ?? contextJson.extra?.employeeId`（仅 string、trim、长度 ≤64，顶层优先，只读一层 `extra`，不递归、不探测原型链）。仍只是**用户选择哪个员工**的私有记忆，不改变隔离谓词。
3. `withPrivateMemoryContext` 对数字主体把 `String(ownerUserId)` 交给同一个 `resolveOwnerUserId` 端口；端口负责解析/校验，适配面本身不新增召回路径。

### 安全边界（不可让步）

- **唯一可信主体是服务端写入的 `createdBy`**：workbench controller 的 `user:<数字id>` 取自 JWT，可信；请求体里的 `createdBy` / `ownerUserId`（无论顶层还是 `extra` 内）永远不可作为主体来源。`contextJson.extra.createdBy` 也不参与主体判定。R288 的反证用例继续有效。
- **数字 id 必须经端口校验**：`resolveOwnerUserId` 对纯数字直接查 `users.id` 并要求 `isActive=true`；查不到 / 停用 ⇒ `null` ⇒ 零注入，不抛错。不得把 `createdBy` 里的数字直接喂给 `listPrivate` 绕过用户校验。
- **不写第二套召回 SQL**：仍只走 `MemoryService.listPrivate(employeeId, ownerUserId, ...)`，其 `(employee_id, owner_user_id, scope='private')` 谓词是唯一隔离边界；适配层不做「先召回再内存过滤」。
- **`employeeId` 来源不改变数据边界**：只决定召回哪个员工的记忆；owner 始终来自服务端身份，同员工跨用户零泄漏。
- `system:*`（含 `system:schedule`）、`user:unknown`、空主体、畸形数字主体一律零注入；端口缺席/抛错/查不到用户/查询失败都不改变 system 正文、不抛到调用方。
- 不新增任何召回 SQL；`resolvePrivateMemorySubject` 是纯函数，不触碰数据库。

### 验证与覆盖

- 单测：`private-memory-context.spec.ts` 覆盖数字 id 主体、`extra` 嵌套 `employeeId`、伪造 `ownerUserId`/`createdBy` 仍零注入、停用/查不到用户零注入。
- 真 PG e2e：`r290-workbench-memory-context-real-pg.e2e-spec.ts`（独立 schema `r290wbctx_*`）断言真 `AgentRuntimeService` 重建出的 system 正文中，数字主体会话注入本人记忆、其他用户零泄漏、停用用户与 system 主体零注入；豁免已登记在 `pg-session-timezone-wiring-exemptions.json`。
- 验收级别到此为「真实进程内集成（第 3 级）」：真 PG + 真 Nest provider + 真 SQL，不含真 LLM 传输；最终真 LLM 正文复测由 lead 集成后完成。

## R291：capabilities 夹具统一与注册来源守卫退役条件

状态：**只收口夹具与证据，不改产品守卫**。上面 R289/R290 的历史结论逐字保留，本节只追加。

### 盘点结果（真 PG e2e 全文检索）

`grep -rn 'INSERT INTO "capabilities"\|DELETE FROM "capabilities"' apps/admin-api/test/` 全仓只命中两份 spec：

| 文件 | 原裸 SQL 点 | R291 后 |
|---|---|---|
| `apps/admin-api/test/employee-run-thread-real-pg.e2e-spec.ts` | R287-C① 裸插 `notify.send`（无 createdBy/scope/visibility）+ R290 按 key 裸 DELETE + R287-C④ 计数反证 | `CapabilityService.create(dto, {id,username})` 写入完整字段与 `createdBy`，`afterEach` 经 `CapabilityService.remove(id, actor)` 清理；C① 增断言 `createdBy` 非空；C④「0 行」反证保留并强化（注册行若泄漏会把求值从 allow 打成 ask，断言与求值双红） |
| `apps/admin-api/test/employee-ask-policy-source-real-pg.e2e-spec.ts` | ① / ③ 裸插（③ 手写 createdBy）、② / ④ 裸 DELETE、④ 无 createdBy 裸插 | ①③ 经 `create` 注册并断言 `createdBy = user:<id>\|<username>`；② 经 `remove` 造「无行」前置；④ **唯一保留的裸插**，仅因被测对象就是「非注册链路写入的存量行」，并用 `remove` 清尾 |

两份 spec 都在测试 Nest module 中注入真 `CapabilityService`（`TypeOrmModule.forFeature([Capability])` 提供 `@InjectRepository`，`@Optional` 的 audit/bus/probe 缺席即 fail-open），没有引入假 service 或绕过字段校验。`actorKey` 只在 actor 带 `id` 时写 `createdBy`，故夹具统一使用显式 actor（`user:429101|r291-e2e` / `user:429102|r291-e2e`），不再手写该列。

`apps/admin-api/scripts/pg-session-timezone-wiring-exemptions.json` 未因本轮改动追加条目：两份 spec 已登记 test-fixture 豁免，本轮没有新增 DataSource 创建点。

### R287-C④ 反证断言为何仍有意义

C④ 首句仍断言 `notify.send` 行数为 0。R290 时它只防「裸插行泄漏」；R291 后 C① 的行是带 `createdBy` 的受治理注册行，若 `afterEach` 被移除，该行泄漏会让 `resolveSystemEmployeeCapabilityDecision` 走治理决策（supervised/L2 + write ⇒ ask），C④ 的 `active → allow` 与 `none → allow` 同时对红。**反证实测**：临时去掉 `removeCapability('notify.send')` 调用，跑 `employee-run-thread-real-pg` 得 `1 failed / 4 passed`，失败点正是 `Expected length: 0 / Received length: 1 [{"key":"notify.send"}]`；字节还原后 5/5 绿。因此该断言是「注册行清理是否生效」的真实副作用证据，不是空断言。

### 注册来源守卫的退役条件

`EmployeeEvaluationService.resolveSystemEmployeeCapabilityDecision` 的 `createdBy IS NULL ⇒ allow` 分支目前**不是**任何正向夹具的前置依赖，但还不能立即删，须同时满足：

1. **正向夹具零裸插**：本轮已完成（上表 ①②③ 与 R287-C① 全部经 `CapabilityService.create` 且 `createdBy` 非空，并在用例内读回断言）。
2. **负向测试与守卫同批退役**：唯一残留裸插是 `employee-ask-policy-source-real-pg` 的 ④（守卫本身负向证据）；单测 `apps/admin-api/src/modules/employee/evaluation/__tests__/employee-evaluation.service.spec.ts:748` 的 `createdBy: null` 用例同理。二者在删守卫的同一个提交里删除，不能只删产品分支留红测试。属 lead 集成边界，本切片不改 `src/**`。
3. **存量数据口径由 lead 裁决**：真实库里可能仍有 `createdBy IS NULL` 的历史 `capabilities` 行；删除分支会让这些行从 allow 变成按治理策略判定（可能 ask/deny）。需先确认存量已清空、回填 createdBy，或明确接受该行为变更并在发布前置中写明。
4. **回归面**：删守卫后必须重跑本轮 9 份真 PG e2e（含两份 capabilities 夹具）+ 上述单测，且 `details.policySource` 的 `transition-allow` 归因需按 lead 决定保留（无行/disabled/查询失败）还是一并收敛。无行/disabled 的过渡回退与「createdBy 为空」是**不同**分支，本轮未动。

### 本轮边界

只改两份 e2e spec 与本 ADR 追加节；未改 `EmployeeEvaluationService` / `CapabilityService` 等任何产品源码，未改 `.env`，无 push。验证数字与证据路径见交接回报。
