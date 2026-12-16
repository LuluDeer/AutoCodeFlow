/**
 * P4-D · T2：`script` / `sop` 节点 → 既有 Task / 执行行的传输支持面。
 *
 * 本文件只放 SQL 与纯函数（无 IO、无 Nest 依赖），把三件最容易写错的事钉住：
 *   ① **幂等锚点**：同一 `(nodeRunId, attempt)` 只能有一个 Task + 一个在途执行；
 *   ② **触发谱系**：不新增 trigger source，编排来源始终是既有 `"system"`；
 *   ③ **终态映射**：`task_executions.status` → 节点终态 + 内部 `error_code`。
 *
 * ## 为什么 trigger_source 不新增 `"orchestration"`
 * `EXECUTION_TRIGGER_SOURCES`（task-execution.entity.ts）是封闭值域，加值要动
 * 迁移 + 枚举漂移守卫，而 ADR-048 只要求「来源可追溯」。故：
 *   · `trigger_source = "system"`（既有值，零迁移）；
 *   · `correlation_id = orchestration_run.trace_id`（ADR-052 跨 run 追溯的口径）；
 *   · `trigger_context` 只写 actor 侧字段（形状由 ADR-048 钉死，
 *     `toExecutionTriggerColumns` 会**丢弃**未声明键）；
 *   · 完整谱系（runId / nodeRunId / attempt / traceId / nodeId）写进执行行的
 *     `params._orchestration`——它随执行行持久化、可按 `->>` 查询，并且与既有
 *     DAG 扇出用的 `params._dagRunId` 同一约定（ADR-050 §5）。
 */

import type { OrchestrationDispatchAgentNodeInput } from "../dispatch/orchestration-dispatch.port";

/**
 * 锚点键名：`orchestration_node_run.input_snapshot.taskId`
 * （同时写一份到 `agent_run.input_snapshot.taskId`）。
 *
 * 为什么用加性 JSON 键而不是新列：本切片禁改迁移；`input_snapshot` 已是
 * 「节点派发事实」的既有载体（`workItemId`/`grant`/`instruction` 都在里面），
 * 加一个键零 DDL，且 deadline 之后可以整体迁成列而不改语义。
 */
export const ORCH_TASK_ANCHOR_KEY = "taskId";

/** 编排来源在执行行上的 actor 侧取值（ADR-048 的既有形状内表达）。 */
export const ORCH_TASK_TRIGGER_SOURCE = "system" as const;
export const ORCH_TASK_TRIGGER_ACTOR_TYPE = "orchestration_node";
export const ORCH_TASK_TRIGGER_ACTOR_LABEL = "orchestration:node_run";
export const ORCH_TASK_TRIGGER_CLIENT = "internal";

/** 执行行谱系键（`params._orchestration`）。 */
export const ORCH_TASK_PARAMS_KEY = "_orchestration";
/** 与既有 DAG 扇出同名的批次标记（ADR-050：仅用于同批匹配）。 */
export const ORCH_TASK_DAG_RUN_KEY = "_dagRunId";

/**
 * 内部 `agent_run.error_code` 取值（`varchar(64)`，**不进**错误码 catalog）。
 * 与 `AGENT_RUN_ERROR_CODES` 同一纪律：HTTP 面不新增码，读侧靠它归因。
 */
export const ORCH_TASK_ERROR_CODES = {
  taskFailed: "ORCH_TASK_FAILED",
  taskTimeout: "ORCH_TASK_TIMEOUT",
  taskKilled: "ORCH_TASK_KILLED",
  taskCancelled: "ORCH_TASK_CANCELLED",
  taskMissing: "ORCH_TASK_MISSING",
  taskSetupFailed: "ORCH_TASK_SETUP_FAILED",
} as const;

/** 执行行「仍在途」的状态（节点必须保持 running）。 */
export const IN_FLIGHT_EXECUTION_STATUSES: readonly string[] = [
  "pending",
  "running",
  "waiting",
];

/**
 * 走 Task 传输的节点类型。
 * `agent_run` / `employee_node` 走 T1 的会话路径，两者集合不相交。
 */
export const SCRIPT_SOP_NODE_TYPES: readonly string[] = ["script", "sop"];

export function isScriptSopNodeType(value: unknown): boolean {
  return (
    typeof value === "string" &&
    SCRIPT_SOP_NODE_TYPES.includes(value.trim().toLowerCase())
  );
}

/**
 * 节点路由信息：`dispatchAgentNode` 只按这一条查询分流。
 * `config` 同时供 Task 派生使用（taskId / runtime / entrypoint / executorId）。
 */
export const SELECT_NODE_ROUTING_SQL = `
  SELECT "node_type" AS "nodeType", "config" AS "config", "node_key" AS "nodeKey"
    FROM "orchestration_node"
   WHERE "id" = $1::uuid
   LIMIT 1
`;

/** 本轮节点实例的可判定列（`node_run` 是节点事实源）。 */
export const SELECT_NODE_RUN_TASK_VIEW_SQL = `
  SELECT "id" AS "id", "run_id" AS "runId", "node_id" AS "nodeId",
         "state", "attempt", "owner_user_id" AS "ownerUserId",
         "budget_allocation_id" AS "budgetAllocationId",
         "input_snapshot" AS "inputSnapshot"
    FROM "orchestration_node_run"
   WHERE "id" = $1::uuid
   LIMIT 1
`;

/** 锚点读取（node_run 是跨 attempt 的真相源，agent_run 是本 attempt 的快照）。 */
export const SELECT_NODE_RUN_TASK_ANCHOR_SQL = `
  SELECT COALESCE(
           n."input_snapshot"->>'taskId',
           a."input_snapshot"->>'taskId'
         ) AS "taskId"
    FROM "orchestration_node_run" n
    LEFT JOIN "agent_run" a
      ON a."node_run_id" = n."id" AND a."attempt" = n."attempt"
   WHERE n."id" = $1::uuid
   LIMIT 1
`;

/** 已被节点声明的 Task（`config.taskId` / 锚点命中时的复用对象）。 */
export const SELECT_TASK_FOR_TRIGGER_SQL = `
  SELECT "id", "name", "status", "ownerUserId", "executorId", "params",
         "runtime", "entrypoint", "timeout", "maxRetry"
    FROM "tasks"
   WHERE "id" = $1::uuid
   LIMIT 1
`;

/**
 * 创建后被别人抢先/崩溃残留时按名字回查：任务名有**全局唯一索引**，
 * `create` 的 23505 分支会返回 `TASK_ID_EXISTS`/`TASK_NAME_UNAVAILABLE`，
 * 自愈路径据此复用同一行而不是把节点判死。
 */
export const SELECT_TASK_BY_NAME_SQL = `
  SELECT "id", "name", "status", "ownerUserId", "executorId", "params",
         "runtime", "entrypoint", "timeout", "maxRetry"
    FROM "tasks"
   WHERE "name" = $1
   LIMIT 1
`;

/**
 * 锚点写回（加性 JSON 键，零 DDL）：`||` 只增不改，重复 dispatch 等价。
 * 两条语句都带 id 谓词，并发两路写同一键得到同一结果。
 */
export const WRITE_NODE_RUN_TASK_ANCHOR_SQL = `
  UPDATE "orchestration_node_run"
     SET "input_snapshot" = COALESCE("input_snapshot", '{}'::jsonb)
                            || jsonb_build_object('taskId', $2::text)
   WHERE "id" = $1::uuid
   RETURNING "id"
`;

export const WRITE_AGENT_RUN_TASK_ANCHOR_SQL = `
  UPDATE "agent_run"
     SET "input_snapshot" = COALESCE("input_snapshot", '{}'::jsonb)
                            || jsonb_build_object('taskId', $2::text)
   WHERE "id" = $1::uuid
     AND "node_run_id" = $3::uuid
     AND "attempt" = $4::int
   RETURNING "id"
`;

/**
 * 在途执行判定：同一 `(taskId, nodeRunId, attempt)` 已有 pending/running/waiting
 * 行 ⇒ 本次 dispatch 是重复投递，零新增（不触发第二次执行）。
 */
export const SELECT_INFLIGHT_ORCH_EXECUTION_SQL = `
  SELECT "id"
    FROM "task_executions"
   WHERE "taskId" = $1::uuid
     AND "status"::text = ANY($2::text[])
     AND "params"->'_orchestration'->>'nodeRunId' = $3::text
     AND "params"->'_orchestration'->>'attempt' = $4::text
   ORDER BY "createdAt" DESC, "id" DESC
   LIMIT 1
`;

/** 该节点本次 attempt 的最新执行行（终态映射的唯一读面）。 */
export const SELECT_LATEST_ORCH_EXECUTION_SQL = `
  SELECT "id" AS "executionId", "status"::text AS "status",
         "errorMessage", "result"
    FROM "task_executions"
   WHERE "taskId" = $1::uuid
     AND "params"->'_orchestration'->>'nodeRunId' = $2::text
     AND "params"->'_orchestration'->>'attempt' = $3::text
   ORDER BY "createdAt" DESC, "id" DESC
   LIMIT 1
`;

/**
 * 对账扫描：`running` 的 `script`/`sop` 节点，且已写下 taskId 锚点。
 *
 * 与 T1 的 `SELECT_RUNNING_NODES_SQL` **刻意分开**：那条带 session 语义
 * （未绑定会话超宽限即 failTransport），脚本节点没有会话，混在一起会把
 * 正常在跑的任务节点判死。两条扫描的候选集合不相交。
 */
export const SELECT_RUNNING_SCRIPT_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."attempt" AS "attempt",
         n."started_at" AS "startedAt",
         COALESCE(n."input_snapshot"->>'taskId', a."input_snapshot"->>'taskId')
           AS "taskId",
         a."id" AS "agentRunId",
         l."id" AS "leaseId",
         l."fencingToken" AS "fencingToken",
         l."expiresAt" AS "expiresAt"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
    JOIN "agent_run" a
      ON a."node_run_id" = n."id" AND a."attempt" = n."attempt"
    LEFT JOIN LATERAL (
      SELECT "id", "fencing_token"::text AS "fencingToken", "expires_at" AS "expiresAt"
        FROM "resource_lease"
       WHERE "holder_run_id" = n."id"::text AND "expires_at" > now()
       ORDER BY "created_at" DESC
       LIMIT 1
    ) l ON TRUE
   WHERE n."state" = 'running'
     AND node."node_type" IN ('script', 'sop')
     AND COALESCE(n."input_snapshot"->>'taskId', a."input_snapshot"->>'taskId')
         IS NOT NULL
   ORDER BY n."started_at" NULLS FIRST, n."id"
   LIMIT $1::int
`;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 锚点解析：节点实例快照优先，其次端口入参快照（dispatch 刚起时两者可能
 * 只写了一份）。只接受 UUID 形状——脏值必须当成「没有锚点」重新走一次
 * create/taskId 判定，而不是拿它去查一个必然不存在的行。
 */
export function resolveTaskAnchor(
  snapshot: Record<string, unknown> | null | undefined,
): string | null {
  if (!isObject(snapshot)) return null;
  const raw = snapshot[ORCH_TASK_ANCHOR_KEY];
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    text,
  )
    ? text
    : null;
}

/**
 * 触发上下文（ADR-048 的既有形状）：来源固定 `system`，actor 指向节点实例。
 *
 * `correlationId` 取 `run.trace_id`——但 `task_executions.correlation_id` 是
 * **uuid 列**（ADR-048 的链式谱系按 UUID 建链），而编排的 `trace_id` 是自由文本
 * （如 `trace-<run>`）。故只在 trace_id 本身是 UUID 形状时才继承；否则交给
 * TaskService 生成新链，完整的 trace 仍随 `params._orchestration.traceId` 落到
 * 执行行——宁可少一条链，也不让整次触发因为类型不符而 500。
 */
export function buildOrchestrationTriggerContext(
  nodeRunId: string,
  traceId: string | null,
): {
  source: "system";
  actorType: string;
  actorId: string;
  actorLabel: string;
  client: string;
  correlationId: string | null;
} {
  const uuidTrace =
    typeof traceId === "string" && UUID_RE.test(traceId.trim())
      ? traceId.trim()
      : null;
  return {
    source: ORCH_TASK_TRIGGER_SOURCE,
    actorType: ORCH_TASK_TRIGGER_ACTOR_TYPE,
    actorId: nodeRunId,
    actorLabel: ORCH_TASK_TRIGGER_ACTOR_LABEL,
    client: ORCH_TASK_TRIGGER_CLIENT,
    correlationId: uuidTrace,
  };
}

/**
 * 执行行 params：任务自身默认参数 → 节点覆盖参数 → 谱系键。
 *
 * 为什么必须显式合并任务默认参数：`TaskService.trigger` 的生效参数是
 * `dto.params ?? task.params`（整取代，不是合并）——只传谱系键会让任务原本的
 * 默认参数整体丢失，等于改了任务语义。
 */
export function buildOrchestrationExecutionParams(
  taskParams: Record<string, unknown> | null | undefined,
  nodeParams: Record<string, unknown> | null | undefined,
  input: Pick<
    OrchestrationDispatchAgentNodeInput,
    "runId" | "nodeRunId" | "nodeId" | "attempt" | "traceId"
  >,
): Record<string, unknown> {
  return {
    ...(isObject(taskParams) ? taskParams : {}),
    ...(isObject(nodeParams) ? nodeParams : {}),
    [ORCH_TASK_DAG_RUN_KEY]: input.runId,
    [ORCH_TASK_PARAMS_KEY]: {
      runId: input.runId,
      nodeRunId: input.nodeRunId,
      nodeId: input.nodeId,
      attempt: input.attempt,
      traceId: input.traceId ?? null,
    },
  };
}

/**
 * `task_executions.status` → 节点终态 + 内部 error_code。
 * 非终态（pending/running/waiting）与未知值返回 `null`（调用方保持节点 running）。
 *
 * `killed` / `cancelled` 也是 failed：节点侧没有「被人停掉」这个终态，
 * 三个非成功终态都必须让图能继续走失败边（ADR-050），差别只在 error_code。
 */
export function mapTaskExecutionTerminal(status: unknown): {
  nodeState: "succeeded" | "failed";
  agentRunState: "succeeded" | "failed";
  errorCode: string | null;
} | null {
  if (typeof status !== "string") return null;
  const value = status.trim().toLowerCase();
  if (value === "success") {
    return {
      nodeState: "succeeded",
      agentRunState: "succeeded",
      errorCode: null,
    };
  }
  const errorCode =
    value === "timeout"
      ? ORCH_TASK_ERROR_CODES.taskTimeout
      : value === "killed"
        ? ORCH_TASK_ERROR_CODES.taskKilled
        : value === "cancelled"
          ? ORCH_TASK_ERROR_CODES.taskCancelled
          : value === "failed"
            ? ORCH_TASK_ERROR_CODES.taskFailed
            : null;
  if (!errorCode) return null;
  return { nodeState: "failed", agentRunState: "failed", errorCode };
}

/** 完成任务可落进节点结果的结论文本（执行 result 里的常见键）。 */
export function resolveExecutionConclusion(
  result: Record<string, unknown> | null | undefined,
): string | null {
  if (!isObject(result)) return null;
  for (const field of ["conclusion", "summary", "message", "output"]) {
    const value = result[field];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

/**
 * 新建 Task 的名字：任务名有全局唯一索引（含软删行），故缺省名必须带
 * 节点实例 id 的短前缀——重试（新 attempt）靠锚点复用同一行，不会撞名；
 * 真的崩在 create 与锚点写回之间时，自愈路径按名字回查同一行。
 * `config.taskName` 显式给出时原样使用（由调用方负责全局唯一）。
 */
export function resolveOrchestrationTaskName(
  config: Record<string, unknown> | null | undefined,
  nodeKey: string | null,
  nodeRunId: string,
): string {
  const explicit = isObject(config)
    ? typeof config.taskName === "string"
      ? config.taskName.trim()
      : ""
    : "";
  if (explicit !== "") return explicit.slice(0, 255);
  const label = (nodeKey ?? "node").slice(0, 60);
  return `编排·${label}·${nodeRunId.slice(0, 8)}`;
}

/** 节点 config 里允许透传给 Task 的字段（白名单，避免把编排私有键灌进 Task）。 */
export function pickTaskConfig(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const source = isObject(config) ? config : {};
  const out: Record<string, unknown> = {};
  for (const field of [
    "description",
    "runtime",
    "runtimeVersion",
    "entrypoint",
    "executorId",
    "executorGroup",
    "timeout",
    "maxRetry",
    "params",
  ]) {
    if (source[field] !== undefined && source[field] !== null) {
      out[field] = source[field];
    }
  }
  return out;
}
