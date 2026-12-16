# 数字员工 P4 任务书：编排上图（已交付切片存档）

> 状态：P4-A/B/C 已交付；P4-D 真传输 T1/T2 已交付、T3 的 SLA 部分交付；工具级 `before_tool`/`after_tool` 检查点与 T4 真栈验收待做（2026-12-16 核实）· 来源：组织模型 §11 P4
> 受众：实现 agent / 复核 agent · 上游：[组织模型 v1](digital-employee-org-model-v1.md) §7 / §8 / §9 / §10 / §11 P4 · 验收口径见 §5（不许越级上报）

## 0. 命题与边界

P4 只证明一件事：**一张图里 3 个员工 + 1 个人工审批，失败可重试、可断点续跑、可改派，且全链路一条 trace 可查**（组织模型 §11 P4）。

### 0.1 范围内

- 一张显式编排图：`agent_run` / `employee_node` / `human_approval` / `script` / `sop` / `wait_event` / `merge_decision` 七类节点；本命题的验收图固定为 **3 个员工节点 + 1 个人工审批节点**。
- fork/join 三策略（`all` / `any` / `brain`）、子工作项快照继承（上下文 + 授权 + 预算）、 fan-out 上限。
- 节点级失败重试（只重跑失败节点，已完成分支不回退）、节点级检查点（执行器被杀后从最近检查点继续）、改派与人工接管。
- 跨 run trace：一个业务请求 → 多员工 → 一条时间线；复用 ADR-048 的 `correlation_id`，不另造 trace 协议。
- 与 `employee_decision` / `resource_lease` / `budget_allocation` / `work_item` / `agent_session` 的**加性接线**。

### 0.2 明确不做

- **不做 agent 之间自由聊天式编排**：没有「agent 互发消息自行决定下一步」的通道；节点推进只由图的边、审批结果与登记过的工具调用驱动。理由见组织模型 §7.4（不可审计 / 不可复现 / 成本无上界 / 无法归因）。
- 不改 `Task.dependencies` 的既有语义（`{显示名: 上游任务 id}`，value 才是依赖 id），不把编排边塞进该 JSONB；不改 `params._dagRunId` 的既有同批匹配口径。
- 不新建第二套决策引擎、第二套租约或第二套配额：红档最终批准人必须是人，主脑只准备材料与建议（组织模型 §5.1 / D-05）。
- 不改 `principal_id` 语义；责任链只做加列 / 加事件（组织模型 §9 / D-59）。
- 不重做 P1–P3 已交付能力，不做页面美化、不做模型分级、不做成本分摊算法。

### 0.3 硬不变量映射

| 不变量（§1.5） | P4 落点 | 失败模式（§10）检测/对策 |
|---|---|---|
| I-1 分身零上下文共享 | fork 只继承消息 id 列表 + 岗位/团队记忆版本，不继承别的分身 `private` | F-04：trace payload 脱敏 + 检索层审计 |
| I-2 委派只收窄 | `employee_node.grant_snapshot` 必须是父 grant 子集；改派重算五层求值，any-deny | F-09：负向用例断言越权改派 409 |
| I-3 跨分身动作有租约+幂等键 | 每个 `agent_run` / `node_run` 一个 `idempotency_key`；`holderRunId` 用 node_run id，写入带 fencing token | F-06：重复触发只落一条；旧 token 写入被拒 |
| I-4 裁决留痕 | `merge_decision.decision_id` → `employee_decision`（理由必填、政策版本必填） | F-05：审计四元组齐全 |
| I-5 升级有 SLA、fail-closed | `node_run.sla_at` / `merge_decision.sla_at`；`blocked/escalated` 无 SLA 不许入库；超时升级到人 | F-01 / F-11：超时事件 + 排队/降级，不自动放行 |
| 预算逐层（D-56） | fork 先 `reserve` 子 allocation；`any` 取消分支与失败节点 `release`；成功 `settle` | F-02：fan-out 上限 + 预留失败整链回滚 |

## 1. 前置 ADR 缺口清单（阻塞项，不是排期备注）

组织模型 §0 与 §7.1 明确：架构级取舍要拆成独立 ADR，**「agent 节点的检查点能力必须单列 ADR 与估算，不能按『已有能力』排进 P4」**。ADR-048 已被触发谱系占用（见 `docs/adr/...adr-048-trigger-provenance.md`），故缺口从 **ADR-049** 起编号；下列五条必须在对应切片派发前 Accepted，否则该切片只许做静态设计，不许进入实现与验收。

| ADR | 必须拍板的问题 | 为什么不能按「已有能力」跳过 | 缺失时阻塞的验收 |
|---|---|---|---|
| **ADR-049 agent 节点检查点** | 检查点写入边界（副作用工具前/后）、游标语义（`agent_events.seq` + 消息 id + 工具幂等键）、与租约/预算的补偿规则、保留期与垃圾收集 | 现有 `agent_session` 只有会话重开与 SSE 事件重放（`agent.controller.ts:757`、`agent-event-stream.service.ts:779`），**没有图节点级输入游标、重试去重、fencing token 与预留回滚的提交边界**；把它算作「已有 resume」会把断点续跑做成重跑一遍 | P4-B 检查点续跑；P4-D 杀执行器后从最近检查点继续 |
| **ADR-050 编排图与现有 Task DAG 的边界** | 复用调度器/执行记录/重试，但新建显式边表；`script`/`sop`/`wait_event` 走适配器，agent 节点走 `node_run`；`Task.dependencies` 保持原义 | `Task.dependencies` 是「显示名→上游任务 id」且扇出依赖 `params._dagRunId` 同批匹配，直接塞入 fork/join 策略会改变既有扇出判定与 GIN 表达式索引的语义 | P4-A 图模型；P4-B 节点运行时 |
| **ADR-051 fork/join 快照与三策略** | 快照内容（消息 id / 记忆版本 / 政策版本 / grant 子集 / 预算切片）、`all`/`any`/`brain` 的取消与释放语义、fan-out 上限、`brain` 默认与 SLA | 组织模型只给了策略名，未定义「竞速失败分支如何取消」「脑裁超时谁接手」；不拍板会退化成 last-write-wins | P4-B join 语义与预算不透支 |
| **ADR-052 跨 run trace 与归因** | `trace_id` 生成/传播（入口 → run → 子 run → `agent_events` → ADR-048 `correlation_id`）、span 词表、脱敏字段、审计四元组落点 | 现有 `traceparent` 只在本进程日志；跨 run 的 trace 是新协议面，不能靠日志拼接 | P4-D 一条 trace 贯穿 3 员工 + 审批 |
| **ADR-053 人工接管与改派** | 谁能暂停/接管（owner / manager / ADMIN）、旧 holder 的 fencing、改派是否允许跨员工/跨级别、接管后的责任归因 | 现有人工接管只有 Task 级 `pause/resume` 与工具层租约，没有「接管一个跑了一半的 agent 节点」的权限与审计契约 | P4-C 接管 UI；P4-D 负向用例 |

> 门禁：P4-B 派发前 ADR-049 / 050 / 051 / 052 必须 Accepted；P4-C 派发前 ADR-053 必须 Accepted。任一条仍为 Proposed，lead 只派发「写 ADR」任务，不派发实现任务。

## 2. DDL 草案（迁移编号从 243 起）

当前最大迁移为 **1790000000240**（`...240-AddWorkItemBudgetReservation.ts`）；241/242 由并行切片占用或预留，P4 固定使用 **243–246**。若 243 起被其它切片抢号，须由 lead 改号后再派发，不得复用已有号。`up` 全部 `IF NOT EXISTS`，`down` 逆序 `DROP ... IF EXISTS`，新表零回填；**不 ALTER 任何既有表**（尤其 `tasks` / `task_executions`）。

### 2.1 迁移分配

| 迁移 | 文件（省略写法） | 内容 |
|---|---|---|
| 1790000000243 | `apps/admin-api/src/migrations/...243-CreateOrchestrationGraph.ts` | `orchestration_graph` / `orchestration_node` / `orchestration_edge` |
| 1790000000244 | `apps/admin-api/src/migrations/...244-CreateOrchestrationRun.ts` | `orchestration_run` / `orchestration_node_run` / `employee_node` / `agent_run` |
| 1790000000245 | `apps/admin-api/src/migrations/...245-CreateOrchestrationCheckpoint.ts` | `agent_checkpoint` / `merge_decision` / `orchestration_intervention` |
| 1790000000246 | `apps/admin-api/src/migrations/...246-CreateOrchestrationTrace.ts` | `orchestration_trace_span` + 查询索引 |

### 2.2 243：图定义

```sql
CREATE TABLE IF NOT EXISTS "orchestration_graph" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" varchar(128) NOT NULL,
  "version" int NOT NULL CHECK ("version" >= 1),
  "owner_employee_id" uuid NOT NULL,
  "spec" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "dedupe_key" varchar(256) NOT NULL,
  "created_by" int NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_orch_graph_status" CHECK ("status" IN ('active','archived')),
  CONSTRAINT "chk_orch_graph_spec" CHECK (jsonb_typeof("spec") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_graph_dedupe" ON "orchestration_graph" ("dedupe_key");
CREATE INDEX IF NOT EXISTS "idx_orch_graph_owner" ON "orchestration_graph" ("owner_employee_id","status");

CREATE TABLE IF NOT EXISTS "orchestration_node" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id") ON DELETE CASCADE,
  "node_key" varchar(64) NOT NULL,
  "node_type" varchar(24) NOT NULL,
  "join_policy" varchar(8) NULL,
  "config" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "sla_ms" int NULL CHECK ("sla_ms" IS NULL OR "sla_ms" > 0),
  "max_attempts" int NOT NULL DEFAULT 1 CHECK ("max_attempts" BETWEEN 1 AND 5),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_orch_node_type" CHECK ("node_type" IN
    ('agent_run','employee_node','human_approval','script','sop','wait_event','merge_decision')),
  CONSTRAINT "chk_orch_node_join" CHECK (
    "join_policy" IS NULL OR
    ("join_policy" IN ('all','any','brain') AND "node_type" IN ('employee_node','merge_decision'))
  ),
  CONSTRAINT "uq_orch_node_key" UNIQUE ("graph_id","node_key")
);

CREATE TABLE IF NOT EXISTS "orchestration_edge" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id") ON DELETE CASCADE,
  "from_node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
  "to_node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
  "branch_key" varchar(64) NULL,
  "condition" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_orch_edge_no_self" CHECK ("from_node_id" <> "to_node_id"),
  CONSTRAINT "chk_orch_edge_cond" CHECK (jsonb_typeof("condition") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_edge_branch" ON "orchestration_edge"
  ("graph_id","from_node_id","to_node_id", COALESCE("branch_key", ''::varchar));
CREATE INDEX IF NOT EXISTS "idx_orch_edge_to" ON "orchestration_edge" ("to_node_id");
```

- 环不能在单表 CHECK 里表达：写入面同事务 `pg_advisory_xact_lock(hashtext('orchgraph:'||graph_id))` + Kahn 拓扑校验，成环 400 `ORCH_GRAPH_CYCLE`。
- `node_key` 在单图内唯一；跨图可重名。`version` 只增不改：已启动 run 锁 `graph_version`，图改版用新 version，不回写历史 run。

### 2.3 244：运行与节点实例

```sql
CREATE TABLE IF NOT EXISTS "orchestration_run" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "graph_id" uuid NOT NULL REFERENCES "orchestration_graph"("id"),
  "graph_version" int NOT NULL CHECK ("graph_version" >= 1),
  "root_work_item_id" uuid NOT NULL,
  "trace_id" varchar(128) NOT NULL,
  "state" varchar(16) NOT NULL DEFAULT 'created',
  "idempotency_key" varchar(256) NOT NULL,
  "context_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "started_at" timestamptz NULL,
  "finished_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_orch_run_state" CHECK ("state" IN
    ('created','running','paused','blocked','succeeded','failed','cancelled')),
  CONSTRAINT "chk_orch_run_ctx" CHECK (jsonb_typeof("context_snapshot") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_run_idem" ON "orchestration_run" ("idempotency_key");
CREATE INDEX IF NOT EXISTS "idx_orch_run_trace" ON "orchestration_run" ("trace_id","created_at");
CREATE INDEX IF NOT EXISTS "idx_orch_run_state" ON "orchestration_run" ("state","created_at");

CREATE TABLE IF NOT EXISTS "orchestration_node_run" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id") ON DELETE CASCADE,
  "node_id" uuid NOT NULL REFERENCES "orchestration_node"("id"),
  "state" varchar(16) NOT NULL DEFAULT 'created',
  "attempt" int NOT NULL DEFAULT 1 CHECK ("attempt" >= 1),
  "join_policy" varchar(8) NULL,
  "assigned_employee_id" uuid NULL,
  "assigned_clone_id" uuid NULL,
  "owner_user_id" int NULL,
  "input_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "result" jsonb NULL,
  "checkpoint_seq" int NOT NULL DEFAULT 0 CHECK ("checkpoint_seq" >= 0),
  "budget_allocation_id" uuid NULL,
  "dedupe_key" varchar(256) NOT NULL,
  "sla_at" timestamptz NULL,
  "started_at" timestamptz NULL,
  "finished_at" timestamptz NULL,
  CONSTRAINT "chk_orch_node_run_state" CHECK ("state" IN
    ('created','queued','running','blocked','escalated','succeeded','failed','cancelled','taken_over')),
  CONSTRAINT "chk_orch_node_run_sla" CHECK (
    "state" NOT IN ('blocked','escalated') OR "sla_at" IS NOT NULL
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_node_run_attempt"
  ON "orchestration_node_run" ("run_id","node_id","attempt");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_node_run_dedupe"
  ON "orchestration_node_run" ("run_id","dedupe_key");
CREATE INDEX IF NOT EXISTS "idx_orch_node_run_state"
  ON "orchestration_node_run" ("run_id","state");

CREATE TABLE IF NOT EXISTS "employee_node" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "node_id" uuid NOT NULL REFERENCES "orchestration_node"("id") ON DELETE CASCADE,
  "employee_id" uuid NOT NULL,
  "clone_id" uuid NULL,
  "owner_user_id" int NULL,
  "grant_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "policy_version" varchar(64) NOT NULL,
  "manager_employee_id" uuid NULL,
  "human_owner_user_id" int NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_employee_node_grant" CHECK (jsonb_typeof("grant_snapshot") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_employee_node_binding"
  ON "employee_node" ("node_id","employee_id", COALESCE("clone_id"::text, ''));

CREATE TABLE IF NOT EXISTS "agent_run" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id") ON DELETE CASCADE,
  "work_item_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "clone_id" uuid NULL,
  "session_id" uuid NULL,
  "thread_id" uuid NULL,
  "attempt" int NOT NULL CHECK ("attempt" >= 1),
  "state" varchar(16) NOT NULL DEFAULT 'created',
  "idempotency_key" varchar(256) NOT NULL,
  "input_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "output" jsonb NULL,
  "checkpoint_seq" int NOT NULL DEFAULT 0 CHECK ("checkpoint_seq" >= 0),
  "error_code" varchar(64) NULL,
  "started_at" timestamptz NULL,
  "finished_at" timestamptz NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_agent_run_state" CHECK ("state" IN
    ('created','running','paused','succeeded','failed','cancelled')),
  CONSTRAINT "chk_agent_run_snapshot" CHECK (jsonb_typeof("input_snapshot") = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_run_idem" ON "agent_run" ("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_run_attempt" ON "agent_run" ("node_run_id","attempt");
CREATE INDEX IF NOT EXISTS "idx_agent_run_session" ON "agent_run" ("session_id");
```

- 幂等分层：图定义用 `dedupe_key`，run 用 `idempotency_key`，node_run 用 `(run_id, dedupe_key)`，agent_run 用 `(node_run_id, attempt)` 与 `idempotency_key` 双唯一。重复 POST 返回既有行，不新建副作用。
- `agent_run.session_id` / `thread_id` 可空：脚本节点与尚未起会话的排队节点允许为空；agent 节点进入 running 前必须补齐。

### 2.4 245：检查点、裁决汇合、人工干预

```sql
CREATE TABLE IF NOT EXISTS "agent_checkpoint" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "run_id" uuid NOT NULL REFERENCES "agent_run"("id") ON DELETE CASCADE,
  "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id") ON DELETE CASCADE,
  "seq" int NOT NULL CHECK ("seq" > 0),
  "attempt" int NOT NULL CHECK ("attempt" >= 1),
  "kind" varchar(24) NOT NULL,
  "cursor" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "event_seq" int NULL,
  "lease_fencing_token" bigint NULL,
  "budget_reserved_ru" numeric(18,4) NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_checkpoint_kind" CHECK ("kind" IN
    ('before_tool','after_tool','await_approval','node_done','node_failed')),
  CONSTRAINT "chk_checkpoint_cursor" CHECK (jsonb_typeof("cursor") = 'object'),
  CONSTRAINT "uq_checkpoint" UNIQUE ("run_id","attempt","seq")
);
CREATE INDEX IF NOT EXISTS "idx_checkpoint_node" ON "agent_checkpoint" ("node_run_id","seq" DESC);

CREATE TABLE IF NOT EXISTS "merge_decision" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id"),
  "node_run_id" uuid NOT NULL REFERENCES "orchestration_node_run"("id"),
  "join_policy" varchar(8) NOT NULL CHECK ("join_policy" IN ('all','any','brain')),
  "branch_results" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "decision_id" uuid NULL REFERENCES "employee_decision"("id") ON DELETE SET NULL,
  "chosen" varchar(128) NULL,
  "rationale" text NULL,
  "decided_by" varchar(16) NULL CHECK ("decided_by" IN ('brain','human','manager') OR "decided_by" IS NULL),
  "policy_version" varchar(64) NULL,
  "sla_at" timestamptz NULL,
  "status" varchar(16) NOT NULL DEFAULT 'proposed',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "decided_at" timestamptz NULL,
  CONSTRAINT "chk_merge_status" CHECK ("status" IN ('proposed','decided','applied','superseded','cancelled')),
  CONSTRAINT "chk_merge_decided_fields" CHECK (
    "status" NOT IN ('decided','applied') OR
    ("chosen" IS NOT NULL AND length(btrim("rationale")) > 0
      AND "decided_by" IS NOT NULL AND "policy_version" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_merge_node_run" ON "merge_decision" ("node_run_id");

CREATE TABLE IF NOT EXISTS "orchestration_intervention" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "run_id" uuid NOT NULL REFERENCES "orchestration_run"("id"),
  "node_run_id" uuid NULL REFERENCES "orchestration_node_run"("id"),
  "action" varchar(16) NOT NULL,
  "actor_user_id" int NOT NULL,
  "actor_employee_id" uuid NULL,
  "from_employee_id" uuid NULL,
  "to_employee_id" uuid NULL,
  "reason" text NOT NULL CHECK (length(btrim("reason")) > 0),
  "idempotency_key" varchar(256) NOT NULL,
  "before_state" varchar(16) NOT NULL,
  "after_state" varchar(16) NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "chk_orch_intervention_action" CHECK ("action" IN
    ('pause','resume','retry','reassign','takeover','cancel'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_orch_intervention_idem"
  ON "orchestration_intervention" ("idempotency_key");
CREATE INDEX IF NOT EXISTS "idx_orch_intervention_run"
  ON "orchestration_intervention" ("run_id","created_at");
```

- 检查点与 `node_run.checkpoint_seq` **必须同事务提交**；恢复只读已提交的 `max(seq)`，禁止把写入中的游标当恢复点。恢复时按 `lease_fencing_token` 重取租约、按 `budget_reserved_ru` 核对预算，旧 token 写入一律拒绝。
- `merge_decision` 不复制裁决引擎：只存引用 `decision_id`，理由/政策版本/红档 fail-closed 由 `employee_decision` 承担（其 `rationale` 必填、`decided_by` 三态、`needs_human` 见 §7 证据锚点）。
- 每次 pause / retry / reassign / takeover 都写一条 `orchestration_intervention`，带 `before_state` / `after_state`；同一 `idempotency_key` 重复提交只返回原行。

### 2.5 246：跨 run trace

```sql
CREATE TABLE IF NOT EXISTS "orchestration_trace_span" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "trace_id" varchar(128) NOT NULL,
  "span_id" varchar(64) NOT NULL,
  "parent_span_id" varchar(64) NULL,
  "run_id" uuid NULL REFERENCES "orchestration_run"("id"),
  "node_run_id" uuid NULL,
  "agent_run_id" uuid NULL,
  "session_id" uuid NULL,
  "work_item_id" uuid NULL,
  "employee_id" uuid NULL,
  "clone_id" uuid NULL,
  "principal_id" int NULL,
  "brain_version" varchar(64) NULL,
  "manager_employee_id" uuid NULL,
  "human_owner_user_id" int NULL,
  "kind" varchar(32) NOT NULL,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "correlation_id" uuid NULL,
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "ended_at" timestamptz NULL,
  CONSTRAINT "chk_trace_kind" CHECK ("kind" IN
    ('graph.start','fork','node.start','tool.call','checkpoint.write',
     'decision','join','intervention','node.end','graph.end')),
  CONSTRAINT "chk_trace_payload" CHECK (jsonb_typeof("payload") = 'object'),
  CONSTRAINT "uq_trace_span" UNIQUE ("trace_id","span_id")
);
CREATE INDEX IF NOT EXISTS "idx_trace_time" ON "orchestration_trace_span" ("trace_id","started_at","id");
CREATE INDEX IF NOT EXISTS "idx_trace_run" ON "orchestration_trace_span" ("run_id","started_at");
CREATE INDEX IF NOT EXISTS "idx_trace_correlation" ON "orchestration_trace_span" ("correlation_id");
```

- `trace_id` 由入口生成并透传到所有子 run / `agent_run` / `employee_decision`；`correlation_id` 继承 ADR-048 的执行谱系列，与现有 `traceparent` 并存而非替换。
- `payload` 只写脱敏后的结构化事实；`private` 记忆正文、凭据、完整工具参数禁止入表（读面统一走 sanitize 视图）。

## 3. 节点类型、fork/join 与现有 DAG 的关系

### 3.1 节点类型

| 节点 | 输入 | 输出 | 复用面 |
|---|---|---|---|
| `agent_run` | 工作项 + 上下文快照 | 结论 + 产物 | `agent_session` / 工具层 / 检查点（ADR-049） |
| `employee_node` | 工作项 + 绑定员工/分身 | 子工作项结果 | 员工授权五层求值 + 预算四层 |
| `human_approval` | 审批单 + SLA | allow / deny | 现有审批链；红档唯一最终批准人 |
| `script` / `sop` | 参数 | 产物 | 现有执行器 |
| `wait_event` | 事件键 + 超时 | 事件载荷 | scheduler |
| `merge_decision` | 多分支结果 | 裁决 | `employee_decision`，不另造引擎 |

### 3.2 与现有任务 DAG 的关系（ADR-050 拍板）

- **复用**：调度触发、重试计数、超时、`task_executions` 审计与 ADR-048 的 `trigger_source` / `correlation_id`。
- **新建**：显式 `orchestration_edge`（含 `branch_key` / `condition` / `join_policy`）作为编排事实源；`orchestration_node_run` 作为节点实例事实源。
- **不改**：`Task.dependencies` 仍是 `{显示名: 上游任务 id}`，`areDependenciesSatisfied*` 与 `params._dagRunId` 的同批优先语义逐字保留；编排边**不写进**该 JSONB。
- `script` / `sop` / `wait_event` 可由薄适配器落到既有 Task 执行行（其 `params._dagRunId` 填编排 run id 仅用于同批匹配，不承载 join 策略）；agent / employee / human / merge 节点由 `node_run` 驱动，避免把策略塞进依赖闸。

### 3.3 fork 语义

子工作项继承的是**快照**，不是「当前状态」：

- 上下文：消息 id 列表 + 记忆版本 + `policy_version`（可复现）；
- 授权：`grant_snapshot` 是父 grant 的**子集**，五层求值 any-deny，跨级只能收窄；
- 预算：父 `budget_allocation` 的预留切片，先 `reserve` 再起分支；预留失败整条 fork 回滚（F-02）。
- fan-out 上限由 `node.max_attempts` 之外的图级配置约束（ADR-051），超限拒绝启动并写 trace。

分叉本身**不需要主脑逐次批准**（D-48）；只有结果冲突才进入 `merge_decision`。

### 3.4 join 三策略

| 策略 | 适用 | 语义 | 取消/失败处理 |
|---|---|---|---|
| `all` | 必须全部完成 | 所有分支 `succeeded` 才继续；任一失败经重试耗尽 → 节点失败 | 其余在途分支取消、释放租约与未用预留；写 `merge_decision` 记录原因 |
| `any` | 竞速 / 冗余 | 第一个 `succeeded` 即继续 | 其余分支 `cancelled`（可观测，不是「查无此行」），释放租约/预算；晚到成功忽略；全失败 → 节点失败 |
| `brain` | 结果冲突（默认） | 等全部分支终态，`branch_results` 汇总后走 `employee_decision`；brain / manager 可裁，红档必须 human/manager | SLA 超时升级到人（fail-closed）；`needs_human=true` 时不得自动 applied |

三策略都不做 last-write-wins；结果写入前必须先完成 join 判定并落 `merge_decision`。

## 4. API / 工具契约与接线点

### 4.1 HTTP 面（统一 `/api/orchestration`，JwtAuthGuard）

| 方法 | 路径 | 语义 / 副作用 |
|---|---|---|
| POST | `/graphs` | 创建图（`name` / `version` / `nodes` / `edges` / `dedupeKey`）→ 201；环 / 非法 join_policy 400 `ORCH_GRAPH_CYCLE` / `VALIDATION_FAILED`；重复键返回既有行 |
| GET | `/graphs/:id` | 图定义 + 节点/边（可视化读模型） |
| POST | `/runs` | 启动 run（`graphId` / `graphVersion` / `rootWorkItemId` / `traceId?` / `idempotencyKey`）→ 201；创建 `orchestration_run` + 初始 `node_run` + `graph.start` span |
| GET | `/runs/:id` | run 状态 + 全部 `node_run`（供编排图渲染） |
| GET | `/runs/:id/trace` | 按 `traceId` 查跨 run span（`fromSeq` / `limit` / 脱敏），含 3 员工 + 审批一条时间线 |
| POST | `/runs/:runId/pause` | 暂停：停派发、写 intervention、保留检查点；不释放已提交结果 |
| POST | `/runs/:runId/resume` | 恢复：从 `max(checkpoint_seq)` 续，先重取租约/预算 |
| POST | `/nodes/:nodeRunId/retry` | 重试：新 `attempt` + 新 `agent_run`；已完成分支不重跑；幂等键复用 |
| POST | `/nodes/:nodeRunId/reassign` | 改派：`toEmployeeId` / `toCloneId` / `reason`；重算授权收窄与预算；越权 409 |
| POST | `/nodes/:nodeRunId/takeover` | 人工接管：旧 holder 被 fencing，`state=taken_over`，写 intervention + trace |

角色：图定义 ADMIN；run 启停由 owner / manager / ADMIN（ADR-053 拍板）；所有写面带 `idempotencyKey`，重复提交返回原结果且不产生第二行副作用。错误码只追加到 `apps/admin-api/src/common/errors/catalog/...`，不改既有码语义。

### 4.2 工具契约（agent 运行时调用，ADR-049/052 冻结）

| 工具 | 入参要点 | 成功副作用 | 失败语义 |
|---|---|---|---|
| `orchestration.fork` | `runId` / `nodeRunId` / `children[]`（employeeId、grant 子集、预算切片） | 子 `node_run` + `work_item` + `fork` span | 预算不足 409 带 `layer`，整批回滚 |
| `orchestration.checkpoint` | `agentRunId` / `seq` / `kind` / `cursor` / `eventSeq` / `fencingToken` | checkpoint 行 + `node_run.checkpoint_seq` 同事务提交 | token 不匹配 409 FENCED，不得写游标 |
| `orchestration.report_result` | `nodeRunId` / `result` / `idempotencyKey` | 节点结果 + join 判定 | 重复键返回原结果，不二次触发下游 |
| `orchestration.request_decision` | `nodeRunId` / `options` / `evidence` / `slaAt` | `employee_decision` 行 + `merge_decision.decision_id` | 红档只建 `needs_human` 单，不自动批准 |
| `orchestration.trace` | `traceId` / `fromSeq` / `limit` | 脱敏 span 列表 | 不暴露私密记忆与工具原参 |

### 4.3 与既有服务的接线点

| 服务 | 接线方式 | 禁止 |
|---|---|---|
| `employee_decision` | `merge_decision.decision_id` 引用；brain join 调既有创建/`decide` 流程，`needs_human` / 红档落到 `human_approval` 节点 | 复制一套裁决逻辑或让 brain 批红档 |
| `resource_lease` | `holderRunId` = `node_run.id`；工具 `resourceKeys` → `acquire` / `renew`；checkpoint 保存 fencing token；接管/取消按 token 拒绝旧写入 | 无主租约、无 token 的覆盖写 |
| `budget_allocation` | fork 前 `reserve`（沿 parent 链），成功 `settle`，失败/取消 `release`；`agent_run` 用 scope=`run` 分配 | 绕过逐层预留直接扣总额 |
| `work_item` | 每个 `agent_run` 关联 `work_item`；`dedupe_key` 由「对象 + 动作 + 时间窗」生成；`blocked` / `escalated` 必带 `sla_at` | 用 `employee_task_board` 事实层当任务层 |
| `agent_session` / `agent_thread` | `agent_run.session_id` / `thread_id` 绑定；恢复以 `agent_events.seq` 为游标，会话重开只作为运行时手段 | 把 SSE 重放冒充图检查点 |
| 审计 | trace span 落 `actor(employee)` + `clone_id` + `principal_id` + `brain_version` + `manager_employee_id` + `human_owner` | 翻转 `principal_id` 语义 |

## 5. 切片计划与验收级别

一个切片一个可验收路径；文件边界互斥，跨切片只通过 §4 契约对齐。所有级别按 AGENTS.md §4.4 上报，**静态探查 / 单测不得冒充真 PG 或浏览器结论**；「接口返回成功」不算验收，必须断言实际落库行、状态与副作用。

| 切片 | 用户可验收路径 | 允许文件（省略写法） | 验收级别与硬判据 |
|---|---|---|---|
| **P4-A 图模型与 DDL** | 建一张「3 员工 + 1 审批」图并读回 | 迁移 243–246；`apps/admin-api/src/modules/orchestration/...`（实体、DTO、服务、控制器、图校验纯函数） | **真 PG + 真 Nest HTTP**：约束/唯一/索引生效；环 400；重复 POST 零新增行；`up/down` 可重放；不触碰 `tasks.dependencies` |
| **P4-B 节点运行时** | 图跑起来：fork → 3 节点 → brain join → 审批；杀执行器后从检查点续；一分支失败重试不影响已完成分支 | `apps/admin-api/src/modules/orchestration/...`；对 `apps/admin-api/src/modules/agent/...`、`.../employee/...` 只加端口不改公开契约；错误码只追加 | **真 PG + 真 Nest HTTP + 假传输层**（模型/执行器替身）：断言 checkpoint 行、attempt 序号、租约 token、预算 reserved/settled、join 结果；checkpoint 续跑用真 PG 重启验证。前置：ADR-049/050/051/052 Accepted |
| **P4-C 可视化与接管** | 在编排图上看到三员工卡住，暂停 / 重试 / 改派 / 人工接管并看到状态变化 | `apps/admin-web/src/pages/orchestration/...`、`apps/admin-web/src/components/...`、`apps/admin-web/e2e/...`；API 面按 §4 追加 | **浏览器/真机**：真实构建 + 真实 Chromium；断言 DOM 状态与后端 intervention/span 落库一致；负向用例断言越权改派被拒。前置：ADR-053 Accepted |
| **P4-D 真栈验收** | 一次跑通 3 员工 + 1 人工审批；杀执行器重启从最近检查点继续；全链路一条 trace | 仅 `apps/admin-api/test/...`、`apps/admin-web/e2e/...` 与验收脚本；生产代码修复须 lead 批准 | **真 PG + 真 Nest HTTP + 浏览器/真机**：真实副作用断言；F-01 超时升级、F-02 fan-out 上限、F-06 去重、F-11 主脑降级、F-12 接管全部覆盖；一条 trace 贯穿 3 员工 + 审批 |

共同禁止：`README.md`、`docs/README.md`、`docs/AGENT_HANDOFF.md`、其它任务书由 lead 维护；不得改 `Task.dependencies` 语义与既有 `employee_decision` / lease / budget 服务的公开契约。文档只新增本任务书，README 索引由 lead 挂载。

## 6. 残余与待拍板问题（5 条）

| ID | 问题 | 建议默认 | 阻塞点 |
|---|---|---|---|
| P4-Q1 | 检查点粒度与保留期：每工具调用 vs 每节点阶段；保留多久 | 先按 §2.4 的 5 类 `kind`，保留期由 ADR-049 定；未定前不做自动 GC | ADR-049 / P4-B |
| P4-Q2 | 跨员工编排成本归属（组织模型 Q-14） | 先记发起员工（选项 A），不分摊；错误文案标明层级 | ADR-051 / P4-D |
| P4-Q3 | 改派是否允许跨员工 / 跨级别 | 默认只允许同或更低权限；任何提权重算五层求值后 409 | ADR-053 / P4-C |
| P4-Q4 | trace 采样、保留与 PII 脱敏口径 | 关键 span 全量、工具参数只记键名；沿用 `AUTOFLOW_TRACE_ID` 与 `correlation_id` 双通道 | ADR-052 / P4-D |
| P4-Q5 | 人工接管的授权人：owner / manager / ADMIN 谁可接管，接管后是否新建 `work_item` | 先复用原 `work_item`，授权人由 ADR-053 拍板；每次接管写 intervention | ADR-053 / P4-C |

## 7. 证据锚点（CodeGraph 核对，2026-12-14）

| 事实 | 锚点 |
|---|---|
| `dependencies` 契约 = `{显示名: 上游任务 id}`，value 才是 id；`params._dagRunId` 仅同批优先匹配 | `dependency-gate.util.ts:144-150`、`dependency-gate.util.ts:338-344`、`task.service.ts:4318-4327`；GIN 表达式见 `...0053-AddTasksDependenciesValuesGinIndex.ts:35-47` |
| 扇出/claim 与拓扑序是既有独立能力，编排边不应塞进该路径 | `dependency-claim.util.ts:128-198`、`dependency-claim.util.ts:292-330`、`task.service.ts:4358-4368` |
| `employee_decision` 三态 `brain/human/manager`、`needs_human` fail-closed、理由必填 | `employee-decision.entity.ts:8-21`、`employee-decision.entity.ts:62-125`、`brain-decision.service.ts:87-170` |
| 预算四层 `employee < clone < work_item < run`，`reserve` 沿 parent 链、耗尽报层级 | `budget.util.ts:12-22`、`employee-budget.service.ts:421-506` |
| 租约 acquire/renew + fencing token；工具层无 session id 即拒绝 | `employee-lease.dto.ts:22-61`、`employee-lease.service.ts:221-251`、`tool-resource-lease.ts:120-149` |
| 现有 resume 是会话级，事件重放按 `agent_events.seq`，不等于图检查点 | `agent.controller.ts:753-757`、`agent-session.service.ts:996-1001`、`agent-event-stream.service.ts:779-818` |
| 当前最大迁移号 240，P4 从 243 起 | `...240-AddWorkItemBudgetReservation.ts`（`apps/admin-api/src/migrations/...` 省略写法） |

> 交接：本任务书原以「契约草案」冻结；ADR-049~053 已 Accepted 并落地实现（见各 ADR 文末「实施核实注记」，2026-12-16）。交付切片以 [transport-tasks](employee-orchestration-transport-tasks.md) 与 atlas `modules/orchestration.md` 为准；待做项见 §6 残余与待拍板问题。
