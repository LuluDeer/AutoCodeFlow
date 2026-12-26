/**
 * ADR-053 · 人工干预的 SQL 事实源（从 service 抽出的窄工具面）。
 *
 * 抽出的理由不是「文件太长」而是**判据要能被单测直接钉住**：
 * 状态写的条件谓词（`state NOT IN (...)`）是 ADR-026 的条件写纪律，
 * 与 service 的方法体混在一起时只能靠读代码确认，抽成常量后可逐字断言
 * （见 `__tests__/intervention-sql.spec.ts`）。
 *
 * 写入语义：
 *   · 所有状态 UPDATE 都带前置状态谓词（条件写），0 行由调用方区分「幂等」与 409；
 *   · `SELECT_LEASE_SQL` 带 `expires_at`，resume 用它判定「是否仍有 active 租约」。
 */

import { withStaleResultCleared } from "./stale-result.util";
import { createHash } from "node:crypto";

/** 干预轮转租约的 TTL（秒）：与工具层 acquire 的契约值对齐。 */
export const LEASE_TTL_SECONDS = 300;

/** 暂停节点的 SLA：blocked 必须带 sla_at（DDL CHECK），到期升级到人。 */
export const SLA_MS = 30 * 60 * 1000;

/** 无 fencing 轮转的 owner 动作（cancel 的 token 校验走单独的 lease 判定）。 */
export const OWNER_ACTIONS = ["pause", "retry", "resume", "cancel"];

/**
 * 节点实例事实行。`sla_at` 也在这里取：升级处置要把「违约时刻」写进审计 span
 * （`escalated` 按 DDL 恒有 `sla_at`），另起一条查询只为读一列不划算，且同一行
 * 两处取数会在并发处置时读到不同快照。
 */
export const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot","sla_at"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;

/** 租约补偿前的节点状态探针（并发成功者已恢复为 queued 时不得删其租约）。 */
export const SELECT_NODE_STATE_SQL = `
  SELECT "state" FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;

/** `orchestration_intervention.idempotency_key` 的列宽（varchar(256)）。 */
export const INTERVENTION_KEY_MAX_LENGTH = 256;

/**
 * run 级批量 resume 的逐节点幂等键：`key:nodeRunId`。
 *
 * 一次 run 级调用会恢复多个节点，而 `uq_orch_intervention_idem` 是全局唯一
 * 约束——多个节点共用同一个 key 会在第二行就 23505。派生键把原 key 保留为前缀
 * 便于审计反查；超过列宽（原 key 可达 256）时改用定长摘要，避免截断导致两个
 * 不同 key 碰撞。
 */
export function nodeResumeIdempotencyKey(
  key: string,
  nodeRunId: string,
): string {
  const direct = `${key}:${nodeRunId}`;
  if (direct.length <= INTERVENTION_KEY_MAX_LENGTH) return direct;
  const digest = createHash("sha256").update(key).digest("hex");
  return `resume:${digest}:${nodeRunId}`;
}

export const SELECT_FIRST_NODE_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
   ORDER BY "dedupe_key" LIMIT 1
`;

export const SELECT_RUN_SQL = `
  SELECT "id","trace_id","state" FROM "orchestration_run" WHERE "id" = $1::uuid
`;

export const SELECT_BINDING_SQL = `
  SELECT "employee_id","clone_id","owner_user_id","grant_snapshot","policy_version",
         "manager_employee_id","human_owner_user_id"
    FROM "employee_node" WHERE "node_id" = $1::uuid LIMIT 1
`;

export const SELECT_INTERVENTION_SQL = `
  SELECT "id","run_id","node_run_id","action","actor_user_id","actor_employee_id",
         "from_employee_id","to_employee_id","reason","idempotency_key",
         "before_state","after_state"
    FROM "orchestration_intervention" WHERE "idempotency_key" = $1
`;

export const INSERT_INTERVENTION_SQL = `
  INSERT INTO "orchestration_intervention"
    ("id","run_id","node_run_id","action","actor_user_id","actor_employee_id",
     "from_employee_id","to_employee_id","reason","idempotency_key",
     "before_state","after_state","created_at")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::uuid,$7::uuid,$8::uuid,$9,$10,$11,$12,now())
`;

export const MANAGER_CHAIN_SQL = `
  WITH RECURSIVE "chain" AS (
    SELECT "id","manager_id" FROM "employee" WHERE "id" = $1::uuid
    UNION ALL
    SELECT e."id", e."manager_id" FROM "employee" e
      JOIN "chain" c ON e."id" = c."manager_id"
  )
  SELECT "id" FROM "chain" WHERE "id" = $2::uuid LIMIT 1
`;

export const SELECT_EMPLOYEE_SQL = `
  SELECT "id","grade","manager_id" FROM "employee" WHERE "id" = $1::uuid
`;

/** 节点主租约（含 expires_at）：resume/rotate 只对 **active** 租约要求 token。 */
export const SELECT_LEASE_SQL = `
  SELECT "id","fencing_token","expires_at"
    FROM "resource_lease" WHERE "resource_key" = $1
`;

/** 暂停：只认非终态（条件写；0 行 ⇒ 409，不把终态节点改回 blocked）。 */
export const UPDATE_PAUSE_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'blocked', "sla_at" = $2::timestamptz
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;

export const UPDATE_RUN_PAUSE_SQL = `
  UPDATE "orchestration_run" SET "state" = 'paused'
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled')
  RETURNING "id"
`;

/**
 * 重跑：`failed` → `created` 的条件写（人工重跑与自动重跑**共用**这一条）。
 *
 * P1-1：自动重跑不新造迁移，正是复用这条 `failed → created` 的既有迁移；
 * 条件谓词里的 `"attempt" = $2` 同时充当乐观并发闸（人工重跑与自动重跑撞上时
 * 只有一个能写成功，另一个 0 行退出，不会把两次重跑叠成一次）。
 */
export const UPDATE_RETRY_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'created', "attempt" = "attempt" + 1, "finished_at" = NULL`)}
   WHERE "id" = $1::uuid AND "state" = 'failed' AND "attempt" = $2::int
  RETURNING "id"
`;

/** 图定义上的自动尝试预算（`orchestration_node.max_attempts`，DDL 值域 1..5）。 */
export const SELECT_NODE_MAX_ATTEMPTS_SQL = `
  SELECT "max_attempts" FROM "orchestration_node" WHERE "id" = $1::uuid
`;

/**
 * 该节点实例**已发生**的人工重跑次数：`orchestration_intervention` 里
 * `action='retry'` 的行数。
 *
 * 为什么用审计表而不是加一列：DDL 冻结在 246，而人工重跑本来就必须落一行审计
 * （幂等键、理由、before/after 状态都在那里），行数就是事实，不需要第二份计数
 * 去跟它对齐（两份计数一定会漂）。
 */
export const SELECT_HUMAN_RETRY_COUNT_SQL = `
  SELECT count(*)::int AS "count"
    FROM "orchestration_intervention"
   WHERE "node_run_id" = $1::uuid AND "action" = 'retry'
`;

/**
 * 人工重跑次数的横向子查询：`attempt` 与人工重跑的分离口径（见 retry-attempt.util.ts）。
 *
 * `LEFT JOIN LATERAL ... ON true` 比在 SELECT 列表里重复三段子查询更不容易漏改：
 * 自动重跑候选与死信查询共用同一份计数表达式，判据不会两处漂移。
 */
const HUMAN_RETRY_LATERAL_SQL = `
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS "humanRetries"
      FROM "orchestration_intervention" i
     WHERE i."node_run_id" = n."id" AND i."action" = 'retry'
  ) c ON true
`;

/**
 * 自动重跑的候选（P1-1 退避的执行面）。
 *
 * 口径刻意窄，任何一条不满足都不进候选：
 *   · `state='failed'` —— 自动重跑只从失败行出发，不复活 blocked/escalated/取消；
 *   · run 仍在 `created`/`running` —— run 已 `failed` 的重开要走预算复核（那条路
 *     属于人工 retry 的 `assertRetryBudget` + `REOPEN_FAILED_RUN_SQL`），自动路径
 *     不碰，避免一次 cron 就把已退预留的图重新拉开；
 *   · **无 active 租约** —— 有在途 holder 时置回 `created` 只会让 claim 撞 fencing；
 *     等租约自然过期（TTL 300s）比强抢安全；
 *   · **预算预留仍在位**（`reserved > 0`）—— 节点终态时结算会消费预留、归还余量，
 *     若已退干净，置回 `created` 只会在 `start` 那里撞 ORCH_BUDGET_REQUIRED 并卡住
 *     （既有 claim 也不会替它重新预留）；宁可留在 `failed` 等人 retry（那条路会
 *     `assertRetryBudget` 并重开失败图），也不制造「有状态无预算」的半态行；
 *   · **自动额度未耗尽**：`attempt − humanRetries < max_attempts`。这一条必须下沉到
 *     SQL：死信行若留在候选里，会按 `finished_at` 排在前面，每拍把 `LIMIT` 占满，
 *     把真正到期的可重跑行饿死。TS 侧仍会用同一个纯函数复核（防两边漂移）。
 *     `attempt` / `humanRetries` / `max_attempts` 三个事实一起带出，判据不在 SQL 里
 *     另写一份。
 *
 * 排序以 `finished_at` 升序：最先失败的节点先到期，退避不会被后来的节点插队。
 */
export const SELECT_AUTO_RETRY_CANDIDATES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."node_id" AS "nodeId",
         n."attempt" AS "attempt",
         n."finished_at" AS "finishedAt",
         COALESCE(node."max_attempts", 1) AS "maxAttempts",
         COALESCE(c."humanRetries", 0) AS "humanRetries"
    FROM "orchestration_node_run" n
    JOIN "orchestration_run" r ON r."id" = n."run_id"
    LEFT JOIN "orchestration_node" node ON node."id" = n."node_id"
    ${HUMAN_RETRY_LATERAL_SQL}
   WHERE n."state" = 'failed'
     AND r."state" IN ('created','running')
     AND n."attempt" - COALESCE(c."humanRetries", 0)
         < COALESCE(node."max_attempts", 1)
     AND NOT EXISTS (
       SELECT 1 FROM "resource_lease" l
        WHERE l."resource_key" = 'node:' || n."id"::text
          AND l."expires_at" > now()
     )
     AND EXISTS (
       SELECT 1 FROM "budget_allocation" b
        WHERE b."id" = n."budget_allocation_id"
          AND b."reserved" > 0
     )
   ORDER BY n."finished_at" ASC NULLS LAST, n."id" ASC
   LIMIT $1::int
`;

/**
 * 死信可查询面：`failed` 且自动额度已耗尽的节点（`attempt - humanRetries >= max_attempts`）。
 *
 * 为什么是**派生查询**而不是写一列/写一个标记：DDL 冻结、且行数/attempt 本身就是
 * 事实；再补一份标记就得跟 `complete` 的整列覆盖抢写入（`result` 会被整体替换），
 * 判据反而更容易失真。判据与 `retry-attempt.util.ts#isDeadLettered` 逐字同口径。
 */
export const SELECT_RETRY_DEAD_LETTERS_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."node_id" AS "nodeId",
         n."attempt" AS "attempt",
         n."finished_at" AS "finishedAt",
         COALESCE(node."max_attempts", 1) AS "maxAttempts",
         COALESCE(c."humanRetries", 0) AS "humanRetries"
    FROM "orchestration_node_run" n
    LEFT JOIN "orchestration_node" node ON node."id" = n."node_id"
    ${HUMAN_RETRY_LATERAL_SQL}
   WHERE n."state" = 'failed'
     AND n."attempt" - COALESCE(c."humanRetries", 0)
         >= COALESCE(node."max_attempts", 1)
   ORDER BY n."finished_at" ASC NULLS LAST, n."id" ASC
   LIMIT $1::int
`;

/** 重试仅重新打开失败的 run。其它在途状态（包括暂停）由原动作控制。 */
export const REOPEN_FAILED_RUN_SQL = `
  UPDATE "orchestration_run" SET "state" = 'running', "finished_at" = NULL
   WHERE "id" = $1::uuid AND "state" = 'failed'
`;

/** graph.end 是整次运行的唯一汇总。节点各次尝试的 node.end 和干预行保留。 */
export const CLEAR_GRAPH_END_SQL = `
  DELETE FROM "orchestration_trace_span" WHERE "run_id" = $1::uuid AND "kind" = 'graph.end'
`;

export const UPDATE_REASSIGN_SQL = `
  UPDATE "orchestration_node_run"
     SET ${withStaleResultCleared(`"state" = 'created', "attempt" = "attempt" + 1,
         "assigned_employee_id" = $2::uuid, "assigned_clone_id" = $3::uuid,
         "finished_at" = NULL`)}
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;

export const UPDATE_TAKEOVER_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'taken_over', "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;

export interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  state: string;
  attempt: string | number;
  assigned_employee_id: string | null;
  assigned_clone_id: string | null;
  owner_user_id: number | null;
  result: Record<string, unknown> | null;
  budget_allocation_id: string | null;
  input_snapshot: Record<string, unknown> | null;
  dedupe_key: string;
  /** 实例的 SLA 到期时刻（`blocked`/`escalated` 按 DDL 恒非空）。 */
  sla_at?: string | null;
}

export interface RunRow {
  id: string;
  trace_id: string;
  state: string;
}

export interface BindingRow {
  employee_id: string;
  clone_id: string | null;
  owner_user_id: number | null;
  grant_snapshot: Record<string, unknown>;
  policy_version: string;
  manager_employee_id: string | null;
  human_owner_user_id: number | null;
}

export interface InterventionRow {
  id: string;
  run_id: string;
  node_run_id: string | null;
  action: string;
  before_state: string;
  after_state: string;
  idempotency_key: string;
}

export interface LeaseRow {
  id: string;
  fencing_token: string | number;
  expires_at?: string | Date | null;
}
