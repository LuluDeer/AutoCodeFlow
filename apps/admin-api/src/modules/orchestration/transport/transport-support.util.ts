/**
 * P4-D · 传输层的 SQL 与纯函数（无 IO、无 Nest 依赖，可独立单测）。
 *
 * 集中三件最容易在分支里写错的事：
 *   ① fencing token 的比较——PG `bigint` 驱动返回字符串，`===`/`Number()`
 *      过了 2^53 就失真，统一走 `BigInt`；
 *   ② 会话状态 → 节点终态的映射（`budget_exceeded`/`aborted` 都落 `failed`，
 *      但 `error_code` 不同，读侧要能据此归因）；
 *   ③ 预算结算量——fork 分支的节点只拥有 `inputSnapshot.forkBudgetRu` 那一片，
 *      直接拿 allocation 的 `reserved` 全额结算会吞掉兄弟分支的预留。
 */
import type { NodeReconcileSweepOptions } from "./dto/transport.dto";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";

/** 与 `NodeRuntimeService` 同值：节点 claim 时持有的资源租约 TTL（秒）。 */
export const NODE_LEASE_TTL_SECONDS = 300;

/** 续租窗口：剩余 TTL 低于该值才续（= TTL/2，一个扫描周期内不会重复续）。 */
export const NODE_LEASE_RENEW_WINDOW_MS = (NODE_LEASE_TTL_SECONDS * 1000) / 2;

/** reconcile 单轮扫描上限与硬上限（有界扫描，不允许无界）。 */
export const ORCH_NODE_RECONCILE_LIMIT_DEFAULT = 50;
export const ORCH_NODE_RECONCILE_LIMIT_MAX = 200;

/** 「running 但未绑定会话」的宽限默认值：给 dispatch 一个完整周期。 */
export const ORCH_NODE_RECONCILE_GRACE_MS_DEFAULT = 60_000;

/** 节点已不可被本切片改写的终态。 */
export const TERMINAL_NODE_STATES: readonly string[] = [
  "succeeded",
  "failed",
  "cancelled",
  "taken_over",
];

/**
 * 可被「裁决成立」短路取消的**在途**分支状态：只认 `running`/`queued`。
 *
 * 这是 join 与 merge 两处「取消在途兄弟分支」的唯一判据，刻意只收这两个：
 * - `succeeded`/`failed`/`cancelled`/`taken_over` 已终态，改写等于篡改既有归因，
 *   且它们已经不再烧预算；
 * - `escalated`/`blocked` 是人工介入中的状态（等审批 / 等 resume），自动取消会把
 *   「等人」变成「已取消」，让审批面凭空少一行、`sla_at` 的到期事实失去意义；
 * - `created` 尚未派发、没有执行载体，不在「在途」定义内（与 merge 侧同一边界）。
 *
 * 消费方：
 * - `OrchestrationJoinService.reportResult` 的 `cancelIds` 与 `CANCEL_BRANCH_SQL`
 *   直接引用本导出；
 * - `MergeDecisionTransportAdapter` 的 `CANCEL_SHORT_CIRCUIT_BRANCH_SQL` /
 *   `shortCircuitBranches()` 目前以同一字面集合内联（该文件由并行切片持有，本切片
 *   不改），语义以此处为准；其 owner 下次改动该文件时应替换为引用本导出。
 */
export const SHORT_CIRCUIT_CANCELLABLE_STATES: readonly string[] = [
  "running",
  "queued",
];

/** SQL 条件写之外的 TS 侧同一判据：分支行是否仍在途、可被自动取消。 */
export function isShortCircuitCancellableState(state: unknown): boolean {
  return (
    typeof state === "string" &&
    SHORT_CIRCUIT_CANCELLABLE_STATES.includes(state)
  );
}

/** 会话终态（与 `AGENT_TERMINAL_STATUSES` 同口径；本文件不 import agent 模块）。 */
export const TERMINAL_SESSION_STATUSES: readonly string[] = [
  "succeeded",
  "failed",
  "aborted",
  "budget_exceeded",
];

/** 内部 `agent_run.error_code` 取值（`varchar(64)`，不进错误码 catalog）。 */
export const AGENT_RUN_ERROR_CODES = {
  sessionFailed: "AGENT_SESSION_FAILED",
  budgetExceeded: "AGENT_BUDGET_EXCEEDED",
  sessionAborted: "AGENT_SESSION_ABORTED",
  transportSetupFailed: "TRANSPORT_SETUP_FAILED",
} as const;

/** 当前有效租约（holder 必须是本 node_run，且未过期）。 */
export const SELECT_ACTIVE_LEASE_SQL = `
  SELECT "id", "fencing_token"::text AS "fencingToken", "expires_at" AS "expiresAt"
    FROM "resource_lease"
   WHERE "holder_run_id" = $1::text AND "expires_at" > now()
   ORDER BY "created_at" DESC
   LIMIT 1
`;

/** 锁住 node_run 行（终态判定与事实写必须同事务串行）。 */
export const LOCK_NODE_RUN_SQL = `
  SELECT "id", "run_id" AS "runId", "node_id" AS "nodeId", "state",
         "attempt", "checkpoint_seq" AS "checkpointSeq",
         "budget_allocation_id" AS "budgetAllocationId",
         "owner_user_id" AS "ownerUserId",
         "input_snapshot" AS "inputSnapshot"
    FROM "orchestration_node_run"
   WHERE "id" = $1::uuid
   FOR UPDATE
`;

/** run 的 traceId（node.end / graph.end 的落点）。 */
export const SELECT_RUN_TRACE_SQL = `
  SELECT "trace_id" AS "traceId", "state" AS "state"
    FROM "orchestration_run" WHERE "id" = $1::uuid
`;

/**
 * 终态条件写：`state = 'running'` 是**赢家判据**。
 *
 * 为什么不是 `NOT IN (终态)`：`blocked`（人工 pause）与 `escalated` 都不是终态，
 * 但**都不是本切片可以改写的状态**——把一个人工暂停的节点因为「会话恰好在这时
 * 结束」改成 succeeded/failed，等于让旁路钩子推翻干预。故谓词收窄成正好
 * running：不是 running 就一格不动，等 resume 回到 running 后 reconciler 再收口。
 *
 * 并发第二次写命中 0 行 ⇒ 让位，不写 span、不动预算、不放租约。
 */
export const FINALIZE_NODE_RUN_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = $2,
         "result" = $3::jsonb,
         "finished_at" = now(),
         "checkpoint_seq" = GREATEST("checkpoint_seq", $4::int)
   WHERE "id" = $1::uuid
     AND "state" = 'running'
  RETURNING "checkpoint_seq" AS "checkpointSeq"
`;

/**
 * `agent_run` 的终态回写（既有 `NodeRuntimeService.complete` 不做这件事）。
 *
 * 谓词与 node_run 同一口径（`state = 'running'`）：`agent_run` 还有 `paused`
 * 这个非终态，pause 之后会话未必立刻结束，不能让一次迟到的会话终态覆盖它。
 */
export const FINALIZE_AGENT_RUN_SQL = `
  UPDATE "agent_run"
     SET "state" = $2,
         "output" = $3::jsonb,
         "error_code" = $4,
         "finished_at" = now(),
         "checkpoint_seq" = GREATEST("checkpoint_seq", $5::int)
   WHERE "id" = $1::uuid
     AND "state" = 'running'
  RETURNING "id"
`;

/** 检查点明细（`(run_id, attempt, seq)` 唯一；重复调用被 ON CONFLICT 吞掉）。 */
export const INSERT_CHECKPOINT_SQL = `
  INSERT INTO "agent_checkpoint"
    ("id","run_id","node_run_id","seq","attempt","kind","cursor","payload",
     "event_seq","lease_fencing_token","budget_reserved_ru")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4::int,$5::int,$6,$7::jsonb,$8::jsonb,
          $9::int,$10::bigint,$11::numeric)
  ON CONFLICT ("run_id","attempt","seq") DO NOTHING
  RETURNING "seq"
`;

/** `await_approval` 只推进 checkpoint_seq，**不动**节点状态（节点继续保持 running）。 */
export const ADVANCE_NODE_CHECKPOINT_SEQ_SQL = `
  UPDATE "orchestration_node_run"
     SET "checkpoint_seq" = $2::int
   WHERE "id" = $1::uuid
     AND "state" = 'running'
     AND "checkpoint_seq" < $2::int
  RETURNING "checkpoint_seq" AS "checkpointSeq"
`;

/** 同节点同 attempt 的最新一条检查点（判「是否已在等同一张审批单」）。 */
export const SELECT_LATEST_CHECKPOINT_SQL = `
  SELECT "kind", "seq", "cursor"
    FROM "agent_checkpoint"
   WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int
   ORDER BY "seq" DESC
   LIMIT 1
`;

/** 会话事件流的最后 seq（`await_approval` 游标的 lastEventSeq）。 */
export const SELECT_SESSION_LAST_EVENT_SEQ_SQL = `
  SELECT COALESCE(MAX("seq"), 0) AS "seq"
    FROM "agent_events" WHERE "sessionId" = $1::uuid
`;

/** `node.end` span：与 `NodeRuntimeService.complete` 同一 span_id 口径。 */
export const INSERT_NODE_END_SPAN_SQL = `
  INSERT INTO "orchestration_trace_span"
    ("id","trace_id","span_id","parent_span_id","run_id","node_run_id",
     "agent_run_id","session_id","work_item_id","employee_id","clone_id",
     "principal_id","brain_version","manager_employee_id","human_owner_user_id",
     "kind","payload","correlation_id","started_at","ended_at")
  VALUES ($1::uuid,$2,$3,$4,$5::uuid,$6::uuid,$7::uuid,$8::uuid,$9::uuid,
          $10::uuid,$11::uuid,$12,$13,$14::uuid,$15,$16,$17::jsonb,$18::uuid,
          $19::timestamptz,$20::timestamptz)
  ON CONFLICT ("trace_id","span_id") DO NOTHING
`;

/** 预算本层预留额（结算/释放的金额来源）。 */
export const SELECT_BUDGET_RESERVED_SQL = `
  SELECT "id", "reserved"::text AS "reserved"
    FROM "budget_allocation" WHERE "id" = $1::uuid
`;

/**
 * 单轮扫描：running 节点 + 其 (node_run_id, attempt) 的 agent_run + active 租约。
 * 一条 SQL 带出全部判定所需列，避免逐节点再查三遍。
 */
export const SELECT_RUNNING_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."run_id" AS "runId",
         n."attempt" AS "attempt",
         n."started_at" AS "startedAt",
         a."id" AS "agentRunId",
         a."session_id" AS "sessionId",
         l."id" AS "leaseId",
         l."fencingToken" AS "fencingToken",
         l."expiresAt" AS "expiresAt"
    FROM "orchestration_node_run" n
    JOIN "agent_run" a
      ON a."node_run_id" = n."id" AND a."attempt" = n."attempt"
    -- P4-D T2：script/sop 没有会话载体，由 SELECT_RUNNING_SCRIPT_NODES_SQL 单独
    -- 扫（那条按 taskId 锚点判定）。留在本集合里会被「未绑定会话超宽限即
    -- failTransport」误杀——两类节点的判定事实源不同，候选集合必须不相交。
    -- P4-D 闸门：human_approval / wait_event 按设计就没有会话载体（节点必须保持
    -- running 等审批单 / 等事件键），同样不能被会话超宽限判死；闸门超时由
    -- sweepSlaBreaches（running → escalated）负责，不是 transport 失联。
    -- P4-D merge：merge_decision 等分支聚合 / 等 brain 裁决期间同样保持 running
    -- 且 session_id 为 null（它没有也不是「该有」会话载体），必须一并排除，否则
    -- 会被误判成 TRANSPORT_SETUP_FAILED / agent_session_not_bound。它的收口是
    -- sla_at 到期（adapter 自己补写 sla_at → sweep 升级为 escalated）。
    LEFT JOIN "orchestration_node" node ON node."id" = n."node_id"
    LEFT JOIN LATERAL (
      SELECT "id", "fencing_token"::text AS "fencingToken", "expires_at" AS "expiresAt"
        FROM "resource_lease"
       WHERE "holder_run_id" = n."id"::text AND "expires_at" > now()
       ORDER BY "created_at" DESC
       LIMIT 1
    ) l ON TRUE
   WHERE n."state" = 'running'
     AND COALESCE(node."node_type", 'agent_run')
         NOT IN ('script', 'sop', 'human_approval', 'wait_event', 'merge_decision')
   ORDER BY n."started_at" NULLS FIRST, n."id"
   LIMIT $1::int
`;

/**
 * 等待外部事实的节点类型：`human_approval`（等审批单）、`wait_event`（等事件键）、
 * `merge_decision`（等分支聚合 / brain 裁决）。三者按设计都没有会话载体，被
 * 排除在 `SELECT_RUNNING_NODES_SQL` 的会话扫描之外；其租约心跳由 reconciler
 * 的 `renewWaitingNodeLeases` 专门负责（见 orchestration-node-reconciler.service.ts）。
 */
export const WAITING_NODE_TYPES = [
  "human_approval",
  "wait_event",
  "merge_decision",
] as const;

/**
 * 等待外部事实的 running 节点 + 其 active 租约（LATERAL 与主扫描同一口径）。
 * 供 reconciler 续租心跳：等待期可能远长于 300s 租约 TTL，过期后人工处置 /
 * 事件上报 / brain 回写会被 fencing 判 `lease_missing`（ORCH-03）。
 */
export const SELECT_RUNNING_WAITING_NODES_SQL = `
  SELECT n."id" AS "nodeRunId",
         n."attempt" AS "attempt",
         l."id" AS "leaseId",
         l."fencingToken" AS "fencingToken",
         l."expiresAt" AS "expiresAt"
    FROM "orchestration_node_run" n
    JOIN "orchestration_node" node ON node."id" = n."node_id"
    LEFT JOIN LATERAL (
      SELECT "id", "fencing_token"::text AS "fencingToken", "expires_at" AS "expiresAt"
        FROM "resource_lease"
       WHERE "holder_run_id" = n."id"::text AND "expires_at" > now()
       ORDER BY "created_at" DESC
       LIMIT 1
    ) l ON TRUE
   WHERE n."state" = 'running'
     AND node."node_type" = ANY($1::text[])
   ORDER BY n."started_at" NULLS FIRST, n."id"
   LIMIT $2::int
`;

/** 绑定用的条件写：只有「本 attempt 且仍 running 且未绑定」的行会被写。 */
export const BIND_AGENT_RUN_SESSION_SQL = `
  UPDATE "agent_run"
     SET "session_id" = $4::uuid, "thread_id" = $5::uuid
   WHERE "id" = $1::uuid
     AND "node_run_id" = $2::uuid
     AND "attempt" = $3::int
     AND "state" = 'running'
     AND "session_id" IS NULL
  RETURNING "id"
`;

/** 员工发布版本的能力集（会话级 S 的上界 E）。 */
export const SELECT_EMPLOYEE_VERSION_CAPABILITIES_SQL = `
  SELECT "id" AS "versionId", "capability_set" AS "capabilitySet",
         "persona_prompt" AS "personaPrompt", "status" AS "status"
    FROM "employee_version"
   WHERE "id" = $1::uuid AND "employee_id" = $2::uuid
`;

/** 既有员工绑定自带的能力快照（`input_snapshot.grant` 缺席时的收窄来源）。 */
export const SELECT_EMPLOYEE_NODE_GRANT_SQL = `
  SELECT "grant_snapshot" AS "grantSnapshot"
    FROM "employee_node"
   WHERE "node_id" = $1::uuid AND "employee_id" = $2::uuid
     AND COALESCE("clone_id"::text, '') = COALESCE($3::text, '')
   LIMIT 1
`;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 非空字符串（去首尾空白）；否则 null。 */
export function asText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** fencing token 归一化：只接受正整数，返回 `bigint`（比较不走 number）。 */
export function tokenOf(value: unknown): bigint | null {
  if (typeof value === "bigint") return value > 0n ? value : null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? BigInt(value) : null;
  }
  if (typeof value === "string" && /^[1-9]\d*$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return null;
}

/** 两个 token 是否相等（任一非法 ⇒ false，fail-closed）。 */
export function tokensEqual(left: unknown, right: unknown): boolean {
  const a = tokenOf(left);
  const b = tokenOf(right);
  return a !== null && b !== null && a === b;
}

/** 会话终态 → 节点终态 + `agent_run.error_code`。非终态返回 null。 */
export function mapSessionTerminal(status: unknown): {
  nodeState: "succeeded" | "failed";
  agentRunState: "succeeded" | "failed";
  errorCode: string | null;
} | null {
  if (status === "succeeded") {
    return {
      nodeState: "succeeded",
      agentRunState: "succeeded",
      errorCode: null,
    };
  }
  if (status === "budget_exceeded") {
    // S3-1：节点预算触顶计数（会话成本闸门把节点打回 failed 的归一写点）。
    recordRuntime("autoflow_orchestration_node_budget_exceeded_total");
    return {
      nodeState: "failed",
      agentRunState: "failed",
      errorCode: AGENT_RUN_ERROR_CODES.budgetExceeded,
    };
  }
  if (status === "aborted") {
    return {
      nodeState: "failed",
      agentRunState: "failed",
      errorCode: AGENT_RUN_ERROR_CODES.sessionAborted,
    };
  }
  if (status === "failed") {
    return {
      nodeState: "failed",
      agentRunState: "failed",
      errorCode: AGENT_RUN_ERROR_CODES.sessionFailed,
    };
  }
  return null;
}

/** 终态对应的检查点种类（`chk_checkpoint_kind` 只认这五个值）。 */
export function checkpointKindFor(
  nodeState: string,
): "node_done" | "node_failed" {
  return nodeState === "succeeded" ? "node_done" : "node_failed";
}

/** 授权快照解析的三态：键集合 / 未声明 / 畸形。 */
export type CapabilityGrantView = string[] | "unset" | "invalid";

/**
 * 从授权快照取能力键。三种载体都见过：`string[]`、`{capabilitySet}`、
 * `{capability_subset}`（grant 行的列名）。**未声明**与**畸形**必须分开：
 * 前者表示「不收窄」（G = E，与 `employee_grant.capability_subset` 空值同义），
 * 后者必须 fail-closed 成空集，绝不能静默升格成「全部能力」。
 */
export function capabilityKeysOf(value: unknown): CapabilityGrantView {
  if (Array.isArray(value)) {
    const keys: string[] = [];
    for (const item of value) {
      if (typeof item !== "string" || item.trim() === "") return "invalid";
      keys.push(item.trim());
    }
    return [...new Set(keys)];
  }
  if (isObject(value)) {
    for (const field of [
      "capabilitySet",
      "capabilities",
      "capability_subset",
    ]) {
      if (value[field] !== undefined) return capabilityKeysOf(value[field]);
    }
    return "unset";
  }
  if (value === undefined || value === null) return "unset";
  return "invalid";
}

/**
 * 会话级 S = 授权快照 ∩ 发布版本能力集。
 * `unset` ⇒ S = E（未收窄）；`invalid` ⇒ 空集（fail-closed）。
 */
export function narrowSessionCapabilities(
  grant: CapabilityGrantView,
  employeeSet: readonly string[],
): string[] {
  if (grant === "invalid") return [];
  if (grant === "unset") return [...new Set(employeeSet)];
  const employee = new Set(employeeSet);
  return grant.filter((key) => employee.has(key));
}

/** 版本 `capability_set` 的元素级消毒（非字符串元素丢弃）。 */
export function employeeCapabilitySet(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const keys: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim() !== "") keys.push(item.trim());
  }
  return [...new Set(keys)];
}

/**
 * 本节点应结算/释放的金额：fork 分支取 `inputSnapshot.forkBudgetRu`，
 * 否则退回 allocation 的 `reserved` 全额。两者都非法 ⇒ null（不动预算）。
 */
export function resolveNodeBudgetAmount(
  inputSnapshot: Record<string, unknown> | null | undefined,
  reservedText: string | null,
): string | null {
  const slice = isObject(inputSnapshot)
    ? inputSnapshot.forkBudgetRu
    : undefined;
  const sliceText =
    typeof slice === "string"
      ? slice.trim()
      : typeof slice === "number" && Number.isFinite(slice)
        ? String(slice)
        : "";
  if (/^\d+(\.\d{1,4})?$/.test(sliceText) && Number(sliceText) > 0) {
    return sliceText;
  }
  const reserved = (reservedText ?? "").trim();
  if (/^\d+(\.\d{1,4})?$/.test(reserved) && Number(reserved) > 0) {
    return reserved;
  }
  return null;
}

/** 归一化扫描 limit（override > 默认；任何来源都受硬上限约束）。 */
export function resolveNodeReconcileLimit(
  overrides: NodeReconcileSweepOptions = {},
): number {
  const raw = overrides.limit;
  if (raw === undefined || raw === null) {
    return ORCH_NODE_RECONCILE_LIMIT_DEFAULT;
  }
  if (!Number.isInteger(raw) || raw <= 0) {
    return ORCH_NODE_RECONCILE_LIMIT_DEFAULT;
  }
  return Math.min(raw, ORCH_NODE_RECONCILE_LIMIT_MAX);
}

/** 归一化宽限毫秒（0 是合法值：测试用「立刻判死」）。 */
export function resolveNodeReconcileGraceMs(
  overrides: NodeReconcileSweepOptions = {},
): number {
  const raw = overrides.graceMs;
  if (raw === undefined || raw === null) {
    return ORCH_NODE_RECONCILE_GRACE_MS_DEFAULT;
  }
  if (!Number.isFinite(raw) || raw < 0) {
    return ORCH_NODE_RECONCILE_GRACE_MS_DEFAULT;
  }
  return Math.trunc(raw);
}

/** 时间值 → 毫秒；非法返回 null（调用方按「未知」处理）。 */
export function timeOf(value: unknown): number | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value === "string" || typeof value === "number") {
    const at = new Date(value).getTime();
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

/** 租约是否已进入续租窗口（剩余 TTL < 半周期）。未知一律视为需要续。 */
export function needsLeaseRenewal(expiresAt: unknown, now: Date): boolean {
  const at = timeOf(expiresAt);
  if (at === null) return true;
  return at - now.getTime() < NODE_LEASE_RENEW_WINDOW_MS;
}

/** `cursor` 里的 approvalKey（幂等判据：同一张单不重复写检查点）。 */
export function cursorApprovalKey(cursor: unknown): string | null {
  if (!isObject(cursor)) return null;
  return asText(cursor.approvalKey);
}
