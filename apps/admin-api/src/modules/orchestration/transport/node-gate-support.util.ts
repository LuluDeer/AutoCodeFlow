/**
 * P4-D · `human_approval` / `wait_event` 两类「闸门节点」的共享落库面。
 *
 * ## 为什么需要一个独立 util（而不是复用 `AgentNodeCompletionService`）
 *
 * 闸门的终态写与 agent 节点**同谓词**（`state='running'` 唯一赢家 + `FOR UPDATE`
 * 串行 + 旧 attempt/token 409 + checkpoint 与 `node_run.checkpoint_seq` 同事务 +
 * `node.end` span + `graph.end` 收束 + 预算 settle/release + 租约释放），但
 * `AgentNodeCompletionService` 只公开了三条**按载体**的入口（`reconcile` 读会话、
 * `reconcileTaskExecution` 读执行行、`failTransport` 恒写 failed），没有一个
 * 「按闸门事实写任意终态」的公开方法。本切片不允许改那个服务，故这里**只重写
 * 一次**终态写，两个闸门共用同一份，而不是各写一遍。
 *
 * 复用面（不复制）：`transport-support.util.ts` 的条件写/锁/检查点/span SQL、
 * `checkpointKindFor` / `resolveNodeBudgetAmount` / `asText`、
 * `trace-writer.util.ts` 的 `writeGraphEndIfComplete`、员工预算与租约服务。
 *
 * ## 为什么可以零迁移
 *
 * 两类闸门需要的三个事实在既有表里都有位置：
 *   · **等待事实** ⇒ `agent_checkpoint`（`kind='await_approval'` 是闭集既有取值，
 *     `cursor` 存审批锚点 / 事件键 / 期限，`seq` 与 `node_run.checkpoint_seq`
 *     同事务推进——与 agent 会话的审批等待同一套语义）；
 *   · **审批单** ⇒ `employee_decision`（`subject_type='orchestration_node_run'`、
 *     `subject_id='<node_run_id>:a<attempt>'`、`options=[allow,deny]`、
 *     `needs_human` 承载红档、`sla_at` 承载期限）。**不塞 `agent_approvals`**：
 *     那张单要求 `session_id`（uuid NOT NULL）+ `tool_name`，语义是「某次工具
 *     调用的一次性放行」，`consume()` 与「恢复会话」强绑定；为闸门伪造一个会话
 *     行会把审批链语义改掉；
 *   · **超时** ⇒ 沿用上一批的 `sla_at` + `sweepSlaBreaches`（`running → escalated`，
 *     不释租约、不结算预算、不自动重试），不新写第二套超时器。
 *
 * ## 幂等锚点
 *
 * 审批单没有唯一索引（本切片不加迁移），故注册走 `pg_advisory_xact_lock` 把
 * 「同一 (node_run, attempt) 的注册」串行化，再用**检查点**做最终锚点：最新
 * 检查点已是 `await_approval` 且 `cursor.approvalKey` 相同 ⇒ 零新增（与
 * `writeAwaitApproval` 完全同一判据）。重复 dispatch、并发 dispatch、崩溃后
 * 重派都只会有一张单、一条等待检查点。
 */
import { randomUUID } from "node:crypto";
import type { DataSource, EntityManager } from "typeorm";

import type { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  type OrchestrationGateDecidedEventPayload,
} from "../../../common/events/domain-events";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type {
  OrchBudgetPort,
  OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import { isObject, rowsOf } from "../join/orchestration-shared.util";
import { claimForkBudgetRelease } from "../sweep/fork-budget-release-claim.util";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import {
  planNodeBudgetSettlement,
  executeNodeBudgetSettlement,
  writeBudgetCompensation,
} from "./node-budget-settlement.util";
import {
  ADVANCE_NODE_CHECKPOINT_SEQ_SQL,
  FINALIZE_AGENT_RUN_SQL,
  FINALIZE_NODE_RUN_SQL,
  INSERT_CHECKPOINT_SQL,
  INSERT_NODE_END_SPAN_SQL,
  SELECT_ACTIVE_LEASE_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_LATEST_CHECKPOINT_SQL,
  SELECT_RUN_TRACE_SQL,
  asText,
  checkpointKindFor,
  cursorApprovalKey,
  resolveNodeBudgetAmount,
} from "./transport-support.util";
import { nodeStartSpanId } from "./span-parent.util";

/** 闸门节点的两种类型（`chk_orch_node_type` 闭集内的成员）。 */
export const GATE_NODE_TYPES = ["human_approval", "wait_event"] as const;
export type GateNodeType = (typeof GATE_NODE_TYPES)[number];

/** 等待态检查点的 kind（`chk_checkpoint_kind` 闭集内的 `await_approval`）。 */
export const GATE_AWAIT_CHECKPOINT_KIND = "await_approval";

/** 审批单落在 `employee_decision` 上的主体类型（`subject_type` varchar(32)）。 */
export const GATE_SUBJECT_TYPE = "orchestration_node_run";

/** 审批单的 `kind`：人工闸门是对「下一步做什么」的策略裁决，不是事实确认。 */
export const GATE_DECISION_KIND = "strategy";

/** allow / deny 二选一（写进 `employee_decision.options`，与既有读面同形）。 */
export const GATE_APPROVAL_OPTIONS = [
  {
    key: "allow",
    label: "批准放行",
    impact: "节点 succeeded 并放行下游；预算满额结算、租约释放",
  },
  {
    key: "deny",
    label: "拒绝",
    impact: "节点 failed 终止该分支；预算退回预留、租约释放",
  },
] as const;

/**
 * 闸门内部错误码（写进 `agent_run.error_code` / `node_run.result.errorCode`，
 * 与 `AGENT_RUN_ERROR_CODES` 同款：varchar(64)，**不进**错误码 catalog）。
 */
export const GATE_ERROR_CODES = {
  approvalDenied: "ORCH_HUMAN_APPROVAL_DENIED",
  approvalExpired: "ORCH_HUMAN_APPROVAL_EXPIRED",
  approvalSlaMissing: "ORCH_HUMAN_APPROVAL_SLA_MISSING",
  eventSlaMissing: "ORCH_WAIT_EVENT_SLA_MISSING",
  eventExpired: "ORCH_WAIT_EVENT_EXPIRED",
  eventKeyMissing: "ORCH_WAIT_EVENT_KEY_MISSING",
  eventKeyMismatch: "ORCH_WAIT_EVENT_KEY_MISMATCH",
  ticketMissing: "ORCH_GATE_TICKET_MISSING",
} as const;

/** 注册/等待 span 的 kind：闭集里的 `checkpoint.write`（不新增词表值）。 */
export const GATE_REGISTER_SPAN_KIND = "checkpoint.write";

/** 节点类型判定（大小写/空白归一；非字符串一律 false）。 */
export function isGateNodeType(value: unknown): value is GateNodeType {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return (GATE_NODE_TYPES as readonly string[]).includes(normalized);
}

/** 审批单的 `subject_id`：按 attempt 分区，重试产生新单而不是改写旧单。 */
export function gateSubjectId(nodeRunId: string, attempt: number): string {
  return nodeRunId + ":a" + String(attempt);
}

/** 等待检查点的幂等锚点（写进 `cursor.approvalKey`，与既有判定同源）。 */
export function gateCheckpointAnchor(
  gate: GateNodeType,
  nodeRunId: string,
  attempt: number,
): string {
  return "gate:" + gate + ":" + nodeRunId + ":" + String(attempt);
}

/**
 * 注册 span 的确定性 id（并发两轮撞同一 `(trace_id, span_id)`，靠唯一索引
 * 只留一条）。长度 = 14 + 36 + 1 + attempt ≤ 64（`span_id` 是 varchar(64)）。
 */
export function gateRegisterSpanId(nodeRunId: string, attempt: number): string {
  return "gate.register:" + nodeRunId + ":" + String(attempt);
}

/** `node.end` span 的 id：与 `NodeRuntimeService.complete` 同一口径。 */
export function gateNodeEndSpanId(nodeRunId: string, attempt: number): string {
  return "node.end:" + nodeRunId + ":" + String(attempt);
}

/** 红档判定（高风险 / 明确要求人审）：命中即 `needs_human=true`，只有 ADMIN 能批。 */
export function isRedGrade(
  config: Record<string, unknown> | null | undefined,
): boolean {
  if (!isObject(config)) return false;
  if (config.needsHuman === true) return true;
  for (const field of ["riskLevel", "risk_level", "risk", "approvalLevel"]) {
    const value = config[field];
    if (typeof value !== "string") continue;
    const normalized = value.trim().toLowerCase();
    if (["high", "red", "critical", "p0"].includes(normalized)) return true;
  }
  return false;
}

/**
 * 事件键：节点配置优先（`config.eventKey`），其次实例快照
 * （`input_snapshot.eventKey` / `input_snapshot.params.eventKey`）。
 * 三处都没有 ⇒ null（调用方 fail-closed，绝不用空键建等待）。
 */
export function resolveEventKey(
  config: Record<string, unknown> | null | undefined,
  inputSnapshot: Record<string, unknown> | null | undefined,
): string | null {
  const fromConfig = isObject(config) ? asText(config.eventKey) : null;
  if (fromConfig) return fromConfig;
  if (!isObject(inputSnapshot)) return null;
  const direct = asText(inputSnapshot.eventKey);
  if (direct) return direct;
  const params = inputSnapshot.params;
  return isObject(params) ? asText(params.eventKey) : null;
}

/**
 * 闸门的期限事实：`node_run.sla_at` 优先（`start` 已按 `orchestration_node.sla_ms`
 * 写过的到期时刻），否则按节点配置推导（`slaMs` / `timeoutMs` / `approvalSlaMs`）。
 *
 * 三者都没有 ⇒ null。调用方必须 fail-closed：没有期限的闸门会**永远**挂着
 * （`sweepSlaBreaches` 只认 `sla_at` 非空的节点），所以宁可在注册时把节点判死。
 */
export function resolveGateDeadline(
  existingSlaAt: Date | string | null | undefined,
  config: Record<string, unknown> | null | undefined,
  startedAt: Date | string | null | undefined,
): Date | null {
  const existing =
    existingSlaAt instanceof Date
      ? existingSlaAt
      : typeof existingSlaAt === "string"
        ? new Date(existingSlaAt)
        : null;
  if (existing && Number.isFinite(existing.getTime())) return existing;
  if (!isObject(config)) return null;
  const anchor =
    startedAt instanceof Date
      ? startedAt
      : typeof startedAt === "string"
        ? new Date(startedAt)
        : new Date();
  if (!Number.isFinite(anchor.getTime())) return null;
  for (const field of ["slaMs", "timeoutMs", "approvalSlaMs"]) {
    const raw = config[field];
    const ms = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    return new Date(anchor.getTime() + ms);
  }
  return null;
}

/** allow/deny → 节点终态 + 内部错误码。 */
export function gateDecisionToNodeState(decision: "allow" | "deny"): {
  nodeState: "succeeded" | "failed";
  errorCode: string | null;
} {
  return decision === "allow"
    ? { nodeState: "succeeded", errorCode: null }
    : { nodeState: "failed", errorCode: GATE_ERROR_CODES.approvalDenied };
}

/** 锁住闸门节点行（含 `sla_at`/`started_at`：期限判定与终态写必须同事务串行）。 */
export const LOCK_GATE_NODE_RUN_SQL = `
  SELECT "id", "run_id" AS "runId", "node_id" AS "nodeId", "state",
         "attempt", "checkpoint_seq" AS "checkpointSeq",
         "budget_allocation_id" AS "budgetAllocationId",
         "owner_user_id" AS "ownerUserId",
         "assigned_employee_id" AS "assignedEmployeeId",
         "input_snapshot" AS "inputSnapshot",
         "sla_at" AS "slaAt", "started_at" AS "startedAt"
    FROM "orchestration_node_run"
   WHERE "id" = $1::uuid
   FOR UPDATE
`;

/** 闸门节点的 `agent_run`（检查点 FK 与审批单的员工主体都来自它）。 */
export const SELECT_GATE_AGENT_RUN_SQL = `
  SELECT "id" AS "agentRunId", "employee_id" AS "employeeId",
         "clone_id" AS "cloneId", "session_id" AS "sessionId",
         "thread_id" AS "threadId", "work_item_id" AS "workItemId",
         "attempt" AS "attempt", "state" AS "state"
    FROM "agent_run"
   WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int
   LIMIT 1
`;

/** 同一 (node_run, attempt) 的审批单（幂等锚点的读面）。 */
export const SELECT_GATE_TICKET_SQL = `
  SELECT "id", "status", "chosen", "rationale",
         "needs_human" AS "needsHuman", "sla_at" AS "slaAt"
    FROM "employee_decision"
   WHERE "subject_type" = $1 AND "subject_id" = $2
   ORDER BY "created_at" DESC, "id" DESC
   LIMIT 1
`;

/** 建单：`status='proposed'`、`decided_by` 留空、红档置 `needs_human`。 */
export const INSERT_GATE_TICKET_SQL = `
  INSERT INTO "employee_decision"
    ("employee_id","clone_id","thread_id","kind","subject_type","subject_id",
     "question","options","status","needs_human","sla_at","policy_version")
  VALUES ($1::uuid,$2::uuid,NULL,$3,$4,$5,$6,$7::jsonb,'proposed',$8,
          $9::timestamptz,$10)
  RETURNING "id"
`;

/**
 * 人工处置的条件写：`status='proposed'` 是赢家判据。
 * 并发第二个处置者命中 0 行 ⇒ 让位，不覆盖已终态的裁决。
 */
export const DECIDE_GATE_TICKET_SQL = `
  UPDATE "employee_decision"
     SET "chosen" = $2,
         "rationale" = $3,
         "status" = 'decided',
         "decided_by" = 'human',
         "needs_human" = false,
         "decided_at" = now()
   WHERE "id" = $1::uuid AND "status" = 'proposed'
  RETURNING "id", "chosen"
`;

/** 裁决已落到节点上：`decided → applied`（`applied` 的语义就是「真的生效了」）。 */
export const APPLY_GATE_TICKET_SQL = `
  UPDATE "employee_decision"
     SET "status" = 'applied'
   WHERE "id" = $1::uuid AND "status" = 'decided'
  RETURNING "id"
`;

/** 闸门注册的串行化锁（同一 (node_run, attempt) 只允许一个注册者建单）。 */
export const GATE_ADVISORY_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext($1)) AS "locked"`;

/** 期限回填：只在 `sla_at` 仍为空时写（不抹掉 `start`/resume 已落的到期事实）。 */
export const SET_GATE_SLA_SQL = `
  UPDATE "orchestration_node_run"
     SET "sla_at" = $2::timestamptz
   WHERE "id" = $1::uuid AND "state" = 'running' AND "sla_at" IS NULL
  RETURNING "sla_at" AS "slaAt"
`;

export interface GateNodeRunRow {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number | string;
  checkpointSeq: number | string;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  assignedEmployeeId: string | null;
  inputSnapshot: Record<string, unknown> | null;
  slaAt: Date | string | null;
  startedAt: Date | string | null;
}

export interface GateAgentRunRow {
  agentRunId: string;
  employeeId: string;
  cloneId: string | null;
  sessionId: string | null;
  threadId: string | null;
  workItemId: string;
  attempt: number | string;
  state: string;
}

export interface GateTicketRow {
  id: string;
  status: string;
  chosen: string | null;
  rationale: string | null;
  needsHuman: boolean;
  slaAt: Date | string | null;
}

/** 只读加载闸门节点（调用方在事务外先做前置校验）。 */
export async function loadGateNodeRun(
  dataSource: DataSource,
  nodeRunId: string,
): Promise<GateNodeRunRow | null> {
  const rows = rowsOf<GateNodeRunRow>(
    await dataSource.query(
      `SELECT "id","run_id" AS "runId","node_id" AS "nodeId","state",
              "attempt","checkpoint_seq" AS "checkpointSeq",
              "budget_allocation_id" AS "budgetAllocationId",
              "owner_user_id" AS "ownerUserId",
              "assigned_employee_id" AS "assignedEmployeeId",
              "input_snapshot" AS "inputSnapshot",
              "sla_at" AS "slaAt","started_at" AS "startedAt"
         FROM "orchestration_node_run" WHERE "id" = $1::uuid LIMIT 1`,
      [nodeRunId],
    ),
  );
  return rows[0] ?? null;
}

/** 只读加载本 attempt 的 `agent_run`。 */
export async function loadGateAgentRun(
  dataSource: DataSource,
  nodeRunId: string,
  attempt: number,
): Promise<GateAgentRunRow | null> {
  const rows = rowsOf<GateAgentRunRow>(
    await dataSource.query(SELECT_GATE_AGENT_RUN_SQL, [nodeRunId, attempt]),
  );
  return rows[0] ?? null;
}

/** 只读加载审批单（`subject_id` 已含 attempt）。 */
export async function loadGateTicket(
  dataSource: DataSource,
  nodeRunId: string,
  attempt: number,
): Promise<GateTicketRow | null> {
  const rows = rowsOf<GateTicketRow>(
    await dataSource.query(SELECT_GATE_TICKET_SQL, [
      GATE_SUBJECT_TYPE,
      gateSubjectId(nodeRunId, attempt),
    ]),
  );
  return rows[0] ?? null;
}

export interface GateRegistrationInput {
  nodeRunId: string;
  attempt: number;
  gate: GateNodeType;
  fencingToken: string | null;
  /** 本次注册应当生效的期限（`node_run.sla_at` 为空时才回填）。 */
  slaAt: Date;
  /** 等待检查点的 `payload`（脱敏结构化事实：gate / 键名 / 期限 / 红档）。 */
  payload: Record<string, unknown>;
  /**
   * 同事务的准备步骤（建审批单 / 校验事件键）。返回的字段并入 `cursor`；
   * 返回 `false` ⇒ 让位（零写入，调用方按幂等处理）。
   */
  prepare?: (
    manager: EntityManager,
    node: GateNodeRunRow,
  ) => Promise<Record<string, unknown> | false>;
}

export interface GateRegistrationOutcome {
  registered: boolean;
  checkpointSeq: number | null;
  cursor: Record<string, unknown> | null;
  slaAt: Date | null;
}

/**
 * 登记「等待事实」：检查点（`await_approval`）+ 期限 + `checkpoint.write` span，
 * 与 `node_run.checkpoint_seq` 同事务。**不改节点状态**（仍是 running）。
 *
 * 幂等：最新检查点已是同一 `approvalKey` ⇒ `registered:false` 且零写入。
 */
export async function registerGateCheckpoint(
  dataSource: DataSource,
  input: GateRegistrationInput,
): Promise<GateRegistrationOutcome> {
  const anchor = gateCheckpointAnchor(
    input.gate,
    input.nodeRunId,
    input.attempt,
  );
  return dataSource.transaction(async (manager) => {
    const node = rowsOf<GateNodeRunRow>(
      await manager.query(LOCK_GATE_NODE_RUN_SQL, [input.nodeRunId]),
    )[0];
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
      });
    }
    if (node.state !== "running") {
      // 已终态 / blocked / escalated：没有可接的等待位，零写入。
      return {
        registered: false,
        checkpointSeq: null,
        cursor: null,
        slaAt: null,
      } as GateRegistrationOutcome;
    }
    const attempt = Number(node.attempt);
    if (Number.isInteger(attempt) && attempt !== input.attempt) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        attempt,
        requestedAttempt: input.attempt,
        reason: "attempt_mismatch",
      });
    }

    const latest = rowsOf<{
      kind: string;
      seq: number | string;
      cursor: unknown;
    }>(
      await manager.query(SELECT_LATEST_CHECKPOINT_SQL, [
        input.nodeRunId,
        attempt,
      ]),
    )[0];
    if (
      latest &&
      latest.kind === GATE_AWAIT_CHECKPOINT_KIND &&
      cursorApprovalKey(latest.cursor) === anchor
    ) {
      // 同一闸门已经在等：重复 dispatch 不再推进序号，也不再建单。
      return {
        registered: false,
        checkpointSeq: Number(latest.seq),
        cursor: isObject(latest.cursor) ? latest.cursor : null,
        slaAt: null,
      } as GateRegistrationOutcome;
    }

    const prepared = input.prepare ? await input.prepare(manager, node) : {};
    if (prepared === false) {
      return {
        registered: false,
        checkpointSeq: null,
        cursor: null,
        slaAt: null,
      } as GateRegistrationOutcome;
    }

    const seq =
      Math.max(Number(node.checkpointSeq ?? 0), Number(latest?.seq ?? 0)) + 1;
    const advanced = rowsOf<{ checkpointSeq: number | string }>(
      await manager.query(ADVANCE_NODE_CHECKPOINT_SEQ_SQL, [
        input.nodeRunId,
        seq,
      ]),
    )[0];
    if (!advanced) {
      return {
        registered: false,
        checkpointSeq: null,
        cursor: null,
        slaAt: null,
      } as GateRegistrationOutcome;
    }

    let slaAt = input.slaAt;
    if (!node.slaAt) {
      const written = rowsOf<{ slaAt: Date | string }>(
        await manager.query(SET_GATE_SLA_SQL, [
          input.nodeRunId,
          input.slaAt.toISOString(),
        ]),
      )[0];
      if (written?.slaAt instanceof Date) slaAt = written.slaAt;
    }

    const cursor: Record<string, unknown> = {
      approvalKey: anchor,
      slaAt: slaAt.toISOString(),
      ...prepared,
    };
    const run = rowsOf<{ traceId: string }>(
      await manager.query(SELECT_RUN_TRACE_SQL, [node.runId]),
    )[0];
    const traceId = run?.traceId ?? randomUUID();
    const agentRun = rowsOf<GateAgentRunRow>(
      await manager.query(SELECT_GATE_AGENT_RUN_SQL, [
        input.nodeRunId,
        attempt,
      ]),
    )[0];
    if (!agentRun) {
      // `agent_checkpoint.run_id` 的 FK 指向 `agent_run(id)`：没有事实行就写不了
      // 等待检查点。宁可显式报错（fail-closed）也不留一条没有载体的「在等」。
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        attempt,
        reason: "gate_agent_run_missing",
      });
    }

    await manager.query(INSERT_CHECKPOINT_SQL, [
      randomUUID(),
      agentRun?.agentRunId ?? null,
      input.nodeRunId,
      seq,
      attempt,
      GATE_AWAIT_CHECKPOINT_KIND,
      JSON.stringify(cursor),
      JSON.stringify(input.payload),
      null,
      input.fencingToken,
      null,
    ]);

    const spanAt = new Date();
    await manager.query(INSERT_NODE_END_SPAN_SQL, [
      randomUUID(),
      traceId,
      gateRegisterSpanId(input.nodeRunId, attempt),
      nodeStartSpanId(input.nodeRunId, attempt),
      node.runId,
      input.nodeRunId,
      agentRun?.agentRunId ?? null,
      agentRun?.sessionId ?? null,
      agentRun?.workItemId ?? null,
      agentRun?.employeeId ?? null,
      agentRun?.cloneId ?? null,
      node.ownerUserId,
      null,
      null,
      node.ownerUserId,
      GATE_REGISTER_SPAN_KIND,
      JSON.stringify({
        ...input.payload,
        checkpointSeq: seq,
        slaAt: slaAt.toISOString(),
        attempt,
      }),
      null,
      spanAt,
      spanAt,
    ]);

    return {
      registered: true,
      checkpointSeq: seq,
      cursor,
      slaAt,
    } as GateRegistrationOutcome;
  });
}

export interface GateFinalizeDeps {
  readonly dataSource: DataSource;
  readonly budget: Pick<OrchBudgetPort, "settle" | "release">;
  readonly leases: Pick<OrchLeasePort, "release">;
  readonly warn: (message: string) => void;
  /** A2A P0-2（W3-7）：领域事件总线（缺席即不发布，fail-safe，与既有端口同款可选）。 */
  readonly eventBus?: DomainEventBus | null;
}

export interface GateFinalizeInput {
  nodeRunId: string;
  attempt: number;
  nodeState: "succeeded" | "failed";
  errorCode: string | null;
  result: Record<string, unknown>;
  cursor: Record<string, unknown>;
  payload: Record<string, unknown>;
  reason: string;
  fencingToken?: string | null;
  eventSeq?: number | null;
  /**
   * 拿到节点行锁、确认仍 running 之后的同事务附加条件写（如把审批单
   * `proposed → decided`）。返回 `false` ⇒ 让位：本事务不写节点终态。
   */
  mutate?: (manager: EntityManager, node: GateNodeRunRow) => Promise<boolean>;
  /** 终态写成功后的同事务收尾（如 `decided → applied`）。 */
  afterTerminal?: (manager: EntityManager, seq: number) => Promise<void>;
}

export interface GateFinalizeOutcome {
  won: boolean;
  nodeState: string | null;
  checkpointSeq: number | null;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

/**
 * 闸门节点的终态写（与 `AgentNodeCompletionService.finalize` 同谓词、同 span 口径）。
 *
 * 一个事务内：`FOR UPDATE` 锁 node_run → `mutate`（可选）→ 条件写
 * `state='running'` → `agent_run` 终态 → `node_done`/`node_failed` 检查点 →
 * `node.end` span → `graph.end` 收束。命中 0 行 ⇒ 让位：不写 span、不动预算、
 * 不放租约。预算与租约在事务**之后**由赢家执行一次（两者都无法塞进外部事务，
 * 且「退钱失败」不该回滚已提交的终态事实）。
 */
export async function finalizeGateNode(
  deps: GateFinalizeDeps,
  input: GateFinalizeInput,
): Promise<GateFinalizeOutcome> {
  const outcome = await deps.dataSource.transaction(async (manager) => {
    const node = rowsOf<GateNodeRunRow>(
      await manager.query(LOCK_GATE_NODE_RUN_SQL, [input.nodeRunId]),
    )[0];
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
      });
    }
    if (node.state !== "running") {
      // 已终态 / blocked / escalated：一格不动，也不抢检查点序号。
      return {
        won: false as const,
        nodeState: node.state,
        seq: null as number | null,
      };
    }
    if (input.mutate) {
      const proceed = await input.mutate(manager, node);
      if (!proceed) {
        return {
          won: false as const,
          nodeState: node.state,
          seq: null as number | null,
        };
      }
    }
    const attempt = Number(node.attempt);
    const seq = Number(node.checkpointSeq ?? 0) + 1;
    const advanced = rowsOf<{ checkpointSeq: number | string }>(
      await manager.query(FINALIZE_NODE_RUN_SQL, [
        input.nodeRunId,
        input.nodeState,
        JSON.stringify(input.result),
        seq,
      ]),
    )[0];
    if (!advanced) {
      // 并发第二个写者已赢：读回其终态，零新增副作用。
      return {
        won: false as const,
        nodeState: input.nodeState,
        seq: null as number | null,
      };
    }

    const agentRun = rowsOf<GateAgentRunRow>(
      await manager.query(SELECT_GATE_AGENT_RUN_SQL, [
        input.nodeRunId,
        attempt,
      ]),
    )[0];
    if (agentRun) {
      await manager.query(FINALIZE_AGENT_RUN_SQL, [
        agentRun.agentRunId,
        input.nodeState,
        JSON.stringify(input.result),
        input.errorCode,
        seq,
      ]);
    }

    const run = rowsOf<{ traceId: string }>(
      await manager.query(SELECT_RUN_TRACE_SQL, [node.runId]),
    )[0];
    const traceId = run?.traceId ?? randomUUID();
    const budgetAmount = await readGateBudgetAmount(
      manager,
      node.budgetAllocationId,
      node.inputSnapshot,
    );
    if (agentRun) {
      // `agent_checkpoint.run_id` 的 FK 指向 `agent_run(id)`：没有绑定行时不伪造
      // 检查点（不撞 FK），终态事实仍由 node_run / span 承载。
      await manager.query(INSERT_CHECKPOINT_SQL, [
        randomUUID(),
        agentRun.agentRunId,
        input.nodeRunId,
        seq,
        attempt,
        checkpointKindFor(input.nodeState),
        JSON.stringify(input.cursor),
        JSON.stringify(input.payload),
        input.eventSeq ?? null,
        input.fencingToken ?? null,
        budgetAmount,
      ]);
    }

    const spanAt = new Date();
    await manager.query(INSERT_NODE_END_SPAN_SQL, [
      randomUUID(),
      traceId,
      gateNodeEndSpanId(input.nodeRunId, attempt),
      nodeStartSpanId(input.nodeRunId, attempt),
      node.runId,
      input.nodeRunId,
      agentRun?.agentRunId ?? null,
      agentRun?.sessionId ?? null,
      agentRun?.workItemId ?? null,
      agentRun?.employeeId ?? null,
      agentRun?.cloneId ?? null,
      node.ownerUserId,
      null,
      null,
      node.ownerUserId,
      "node.end",
      JSON.stringify({
        attempt,
        state: input.nodeState,
        errorCode: input.errorCode,
        resultKeys: Object.keys(input.result),
        reason: input.reason,
      }),
      null,
      spanAt,
      spanAt,
    ]);
    await writeGraphEndIfComplete(manager, {
      traceId,
      runId: node.runId,
      startedAt: new Date(spanAt.getTime() + 1),
    });

    if (input.afterTerminal) await input.afterTerminal(manager, seq);

    return {
      won: true as const,
      nodeState: input.nodeState,
      seq,
      budgetAllocationId: node.budgetAllocationId,
      budgetAmount,
      sessionId: agentRun?.sessionId ?? null,
      runId: node.runId,
      nodeId: node.nodeId,
      attempt,
    };
  });

  if (!outcome.won) {
    return {
      won: false,
      nodeState: outcome.nodeState,
      checkpointSeq: outcome.seq,
      budgetOp: null,
      leaseReleased: false,
    };
  }

  // A2A P0-2（W3-7）：终态已提交 —— 先发布裁决事实，再做预算/租约旁路收口
  // （与 AgentNodeCompletionService 同一顺序：订阅方不该被预算端口慢/失败拖住）。
  emitGateDecided(deps, input, {
    runId: outcome.runId ?? "",
    nodeId: outcome.nodeId ?? null,
    attempt: outcome.attempt ?? Number(input.attempt),
    nodeState: outcome.nodeState ?? input.nodeState,
  });

  const budgetOp = await applyGateBudget(
    deps,
    outcome.budgetAllocationId ?? null,
    outcome.budgetAmount ?? null,
    input.nodeState,
    input.nodeRunId,
    outcome.sessionId ?? null,
  );
  const leaseReleased = await releaseGateLease(
    deps,
    input.nodeRunId,
    input.fencingToken ?? null,
  );
  return {
    won: true,
    nodeState: outcome.nodeState,
    checkpointSeq: outcome.seq,
    budgetOp,
    leaseReleased,
  };
}

async function readGateBudgetAmount(
  manager: EntityManager,
  allocationId: string | null,
  inputSnapshot: Record<string, unknown> | null,
): Promise<string | null> {
  if (!allocationId) return null;
  const row = rowsOf<{ reserved: string }>(
    await manager.query(SELECT_BUDGET_RESERVED_SQL, [allocationId]),
  )[0];
  return resolveNodeBudgetAmount(inputSnapshot, row?.reserved ?? null);
}

/**
 * 成功 = **按用量 / 零消耗结算**并全额 release 余量；失败 = 退回预留。
 * 口径与 agent / merge 节点共用 `node-budget-settlement.util.ts`（QUEUE-02）；
 * 失败腿落可检索补偿记录（QUEUE-03）。都是「赢家一次」。
 */
async function applyGateBudget(
  deps: GateFinalizeDeps,
  allocationId: string | null,
  amount: string | null,
  nodeState: string,
  nodeRunId: string,
  sessionId: string | null,
): Promise<"settle" | "release" | null> {
  if (!allocationId || !amount) return null;
  const budgetDeps = {
    dataSource: deps.dataSource,
    budget: deps.budget,
    warn: deps.warn,
  };

  if (nodeState !== "succeeded") {
    try {
      await claimForkBudgetRelease(
        { dataSource: deps.dataSource, budget: deps.budget },
        { nodeRunId, allocationId, forkBudgetRu: amount },
      );
      return "release";
    } catch (err: unknown) {
      // sweep 可能已回收同一笔预留：退钱失败不撤销已提交的终态事实。
      deps.warn(
        "Orchestration gate budget release failed (bypass — terminal " +
          "facts already committed): nodeRun=" +
          nodeRunId +
          " allocation=" +
          allocationId +
          " — " +
          (err instanceof Error ? err.message : String(err)),
      );
      await writeBudgetCompensation(budgetDeps, {
        nodeRunId,
        nodeKind: "gate",
        settleRu: "0.0000",
        releaseRu: amount,
        capRu: amount,
        usageRu: null,
        reason: null,
        settleSucceeded: true,
        releaseSucceeded: false,
      });
      return null;
    }
  }

  const decision = await planNodeBudgetSettlement(budgetDeps, {
    allocationId,
    capRu: amount,
    sessionId,
    nodeRunId,
    nodeKind: "gate",
  });
  if (!decision) return null;
  const execution = await executeNodeBudgetSettlement(budgetDeps, {
    allocationId,
    nodeRunId,
    nodeKind: "gate",
    decision,
  });
  return execution.op;
}

/** 终态即释放租约；释放失败只告警（TTL 兜底，不回滚终态）。 */
async function releaseGateLease(
  deps: GateFinalizeDeps,
  nodeRunId: string,
  fencingToken: string | null,
): Promise<boolean> {
  const lease = rowsOf<{ id: string; fencingToken: string }>(
    await deps.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
  )[0];
  if (!lease) return true;
  const token = asText(fencingToken) ?? String(lease.fencingToken);
  try {
    await deps.leases.release(lease.id, token);
    return true;
  } catch (err: unknown) {
    deps.warn(
      "Orchestration gate lease release failed (bypass — TTL fallback): " +
        "nodeRun=" +
        nodeRunId +
        " lease=" +
        lease.id +
        " — " +
        (err instanceof Error ? err.message : String(err)),
    );
    return false;
  }
}

/**
 * A2A P0-2（W3-7）：发布闸门裁决事件（旁路，fail-open）。
 *
 * 只在条件写赢家分支调用（事务已提交）；总线缺席或 emit 抛错只告警，不回滚已提交
 * 的终态。载荷只带标识与状态事实，不带审批正文与事件载荷原文。
 */
function emitGateDecided(
  deps: GateFinalizeDeps,
  input: GateFinalizeInput,
  facts: {
    runId: string;
    nodeId: string | null;
    attempt: number;
    nodeState: string;
  },
): void {
  const bus = deps.eventBus;
  if (!bus) return;
  const result = input.result ?? {};
  const gateKind: OrchestrationGateDecidedEventPayload["gate"] =
    asText(result.gate) === "wait_event" ? "wait_event" : "human_approval";
  const decision: OrchestrationGateDecidedEventPayload["decision"] =
    gateKind === "wait_event"
      ? "delivered"
      : asText(result.decision) === "deny"
        ? "deny"
        : "allow";
  const decisionId = asText(result.decisionId);
  const eventKey = asText(result.eventKey);
  const payload: OrchestrationGateDecidedEventPayload = {
    nodeRunId: input.nodeRunId,
    runId: facts.runId,
    ...(facts.nodeId ? { nodeId: facts.nodeId } : {}),
    gate: gateKind,
    decision,
    nodeState: facts.nodeState,
    attempt: facts.attempt,
    ...(decisionId ? { decisionId } : {}),
    ...(eventKey ? { eventKey } : {}),
    reason: input.reason,
    decidedAt: new Date().toISOString(),
  };
  try {
    bus.emit(DOMAIN_EVENTS.ORCH_GATE_DECIDED, payload);
  } catch (err: unknown) {
    deps.warn(
      "orchestration.gate.decided emit failed (bypass): nodeRun=" +
        input.nodeRunId +
        " — " +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}
