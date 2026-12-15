import { randomUUID } from "node:crypto";

import { Injectable, Optional } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  normalizeFencingToken,
  unwrapQueryRows,
} from "../../employee/lease/lease.util";
import { CHECKPOINT_KINDS } from "../entities/agent-checkpoint.entity";
import type { CommitCheckpointDto } from "./dto/checkpoint.dto";
import { OrchestrationEscalationNotifierService } from "../intervention/orchestration-escalation-notifier.service";

/** P4-B 检查点结果读面（只含脱敏事实，cursor 为恢复所需结构化游标）。 */
export interface AgentCheckpointDto {
  id: string;
  runId: string;
  nodeRunId: string;
  seq: number;
  attempt: number;
  kind: CommitCheckpointDto["kind"];
  cursor: Record<string, unknown>;
  eventSeq: number | null;
  leaseFencingToken: string | null;
  budgetReservedRu: string | null;
  createdAt: string;
}

interface CheckpointRow {
  id: string;
  run_id: string;
  node_run_id: string;
  seq: string | number;
  attempt: string | number;
  kind: CommitCheckpointDto["kind"];
  cursor: Record<string, unknown>;
  event_seq: string | number | null;
  lease_fencing_token: string | number | null;
  budget_reserved_ru: string | null;
  created_at: string | Date;
}

interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  attempt: string | number;
  checkpoint_seq: string | number;
  budget_allocation_id: string | null;
  state: string;
  sla_at: string | Date | null;
}

interface AgentRunRow {
  id: string;
  node_run_id: string;
  attempt: string | number;
  idempotency_key: string;
}

interface LeaseRow {
  id: string;
  resource_key: string;
  holder_run_id: string;
  fencing_token: string | number;
  expires_at: string | Date;
}

interface BudgetRow {
  id: string;
  reserved: string;
}

export type RecoveryFailureReason =
  | "NODE_RUN_NOT_FOUND"
  | "ATTEMPT_MISMATCH"
  | "NO_CHECKPOINT"
  | "LEASE_NOT_FOUND"
  | "LEASE_FENCED"
  | "BUDGET_NOT_FOUND"
  | "BUDGET_INSUFFICIENT"
  | "CURSOR_INVALID";

export type RecoverCheckpointResult =
  | {
      ok: true;
      checkpoint: AgentCheckpointDto;
      nodeRunId: string;
      attempt: number;
      state: string;
    }
  | {
      ok: false;
      reason: RecoveryFailureReason;
      nodeRunId: string;
      attempt: number;
      state: "blocked" | "escalated";
      slaAt: string;
      checkpoint: AgentCheckpointDto | null;
    };

const SELECT_NODE_RUN_FOR_UPDATE = `
  SELECT "id", "run_id", "node_id", "attempt", "checkpoint_seq",
         "budget_allocation_id", "state", "sla_at"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid FOR UPDATE
`;

const SELECT_TRACE_SQL = `
  SELECT "trace_id" AS "traceId" FROM "orchestration_run" WHERE "id" = $1::uuid
`;

const SELECT_AGENT_RUN_SQL = `
  SELECT "id", "node_run_id", "attempt", "idempotency_key"
    FROM "agent_run" WHERE "id" = $1::uuid AND "node_run_id" = $2::uuid
`;

const ADVANCE_SEQ_SQL = `
  UPDATE "orchestration_node_run"
     SET "checkpoint_seq" = $2::int
   WHERE "id" = $1::uuid AND "checkpoint_seq" < $2::int
`;

const INSERT_CHECKPOINT_SQL = `
  INSERT INTO "agent_checkpoint"
    ("id", "run_id", "node_run_id", "seq", "attempt", "kind", "cursor",
     "event_seq", "lease_fencing_token", "budget_reserved_ru")
  VALUES ($1::uuid, $2::uuid, $3::uuid, $4::int, $5::int, $6, $7::jsonb,
          $8::int, $9::bigint, $10::numeric)
  RETURNING "id", "run_id", "node_run_id", "seq", "attempt", "kind", "cursor",
            "event_seq", "lease_fencing_token", "budget_reserved_ru", "created_at"
`;

const INSERT_SPAN_SQL = `
  INSERT INTO "orchestration_trace_span"
    ("id", "trace_id", "span_id", "run_id", "node_run_id", "agent_run_id",
     "kind", "payload", "started_at", "ended_at")
  VALUES ($1::uuid, $2, $3, $4::uuid, $5::uuid, $6::uuid,
          'checkpoint.write', $7::jsonb, now(), now())
`;

const SELECT_LATEST_SQL = `
  SELECT "id", "run_id", "node_run_id", "seq", "attempt", "kind", "cursor",
         "event_seq", "lease_fencing_token", "budget_reserved_ru", "created_at"
    FROM "agent_checkpoint"
   WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int
   ORDER BY "seq" DESC LIMIT 1
`;

const SELECT_LEASE_SQL = `
  SELECT "id", "resource_key", "holder_run_id", "fencing_token", "expires_at"
    FROM "resource_lease" WHERE "resource_key" = $1::varchar
`;

const SELECT_BUDGET_SQL = `
  SELECT "id", "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid
`;

const FAIL_CLOSED_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = $2, "sla_at" = now()
   WHERE "id" = $1::uuid AND "state" NOT IN
         ('succeeded','failed','cancelled','taken_over')
`;

function toDto(row: CheckpointRow): AgentCheckpointDto {
  return {
    id: row.id,
    runId: row.run_id,
    nodeRunId: row.node_run_id,
    seq: Number(row.seq),
    attempt: Number(row.attempt),
    kind: row.kind,
    cursor: row.cursor ?? {},
    eventSeq:
      row.event_seq === null || row.event_seq === undefined
        ? null
        : Number(row.event_seq),
    leaseFencingToken:
      row.lease_fencing_token === null || row.lease_fencing_token === undefined
        ? null
        : String(row.lease_fencing_token),
    budgetReservedRu: row.budget_reserved_ru ?? null,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(String(row.created_at)).toISOString(),
  };
}

function isCursorObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeRu(raw: unknown): string | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return raw.toFixed(4);
  }
  if (typeof raw === "string" && /^\d+(\.\d{1,4})?$/.test(raw.trim())) {
    return raw.trim();
  }
  return null;
}

function ruUnits(raw: unknown): bigint {
  const text = normalizeRu(raw);
  if (!text) return 0n;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, "0"));
}

function requireUuid(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是 UUID 形状的字符串`,
    });
  }
  return value;
}

function requirePositiveInt(value: unknown, field: string): number {
  const n =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `${field} 必须是 >=1 的安全整数`,
    });
  }
  return n;
}

function requireToken(value: unknown): string {
  const token = normalizeFencingToken(value);
  if (!token) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "fencingToken 必须是正整数",
    });
  }
  return token;
}

function requireKind(value: unknown): CommitCheckpointDto["kind"] {
  if (
    typeof value !== "string" ||
    !CHECKPOINT_KINDS.includes(value as (typeof CHECKPOINT_KINDS)[number])
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "kind 只能是 ADR-049 五类闭集之一",
    });
  }
  return value as CommitCheckpointDto["kind"];
}

function tokenMatches(left: unknown, right: unknown): boolean {
  const a = normalizeFencingToken(left);
  const b = normalizeFencingToken(right);
  return a !== null && b !== null && BigInt(a) === BigInt(b);
}

function leaseResourceKeys(
  nodeRun: NodeRunRow,
  agentRun: AgentRunRow | null,
): string[] {
  const keys = [
    `node:${nodeRun.id}`,
    `agent:${agentRun?.id ?? ""}`,
    `node:${nodeRun.node_id}`,
  ];
  return [...new Set(keys.filter((key) => !key.endsWith(":")))];
}

/**
 * P4-B 检查点唯一写入口（ADR-049 §方案 6）。
 *
 * 成功事务内原子写：checkpoint 明细、`node_run.checkpoint_seq` 条件推进、
 * `checkpoint.write` trace span。失败在事务内抛错回滚，零写入。
 * 恢复只读已提交 max(seq)，禁止读写入中的游标。
 */
@Injectable()
export class AgentCheckpointService {
  constructor(
    private readonly dataSource: DataSource,
    /**
     * P4-E：fail-closed 把节点升级到人处置之后叫醒值班人。
     * 手工装配（只 new 一个带 DataSource 的实例）仍合法——缺失即不通知。
     */
    @Optional()
    private readonly escalationNotifier: OrchestrationEscalationNotifierService | null = null,
  ) {}

  async commit(dto: CommitCheckpointDto): Promise<AgentCheckpointDto> {
    const runId = requireUuid(dto.runId, "runId");
    const nodeRunId = requireUuid(dto.nodeRunId, "nodeRunId");
    const attempt = requirePositiveInt(dto.attempt, "attempt");
    const seq = requirePositiveInt(dto.seq, "seq");
    const kind = requireKind(dto.kind);
    if (!isCursorObject(dto.cursor)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "cursor 必须是 JSON 对象",
      });
    }
    const token = requireToken(dto.fencingToken);
    const eventSeq =
      dto.eventSeq === undefined || dto.eventSeq === null
        ? null
        : requirePositiveInt(dto.eventSeq, "eventSeq");
    const budgetRu =
      dto.budgetReservedRu === undefined
        ? null
        : normalizeRu(dto.budgetReservedRu);
    if (dto.budgetReservedRu !== undefined && budgetRu === null) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "budgetReservedRu 必须是 >=0 且最多 4 位小数的数",
      });
    }

    return this.dataSource.transaction(async (manager) => {
      const nodeRun = unwrapQueryRows<NodeRunRow>(
        await manager.query(SELECT_NODE_RUN_FOR_UPDATE, [nodeRunId]),
      )[0];
      // run_id DDL 指向 agent_run(id)，不是 node_run.run_id（那是 orchestration_run）。
      // 归属校验由下面的 SELECT_AGENT_RUN_SQL（id=runId AND node_run_id=nodeRunId）承担。
      if (!nodeRun) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, { nodeRunId });
      }
      if (Number(nodeRun.attempt) !== attempt) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_SEQ_CONFLICT, {
          nodeRunId,
          attempt,
          currentAttempt: Number(nodeRun.attempt),
        });
      }

      const agentRun = unwrapQueryRows<AgentRunRow>(
        await manager.query(SELECT_AGENT_RUN_SQL, [runId, nodeRunId]),
      )[0];
      if (!agentRun || Number(agentRun.attempt) !== attempt) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
          nodeRunId,
          runId,
          reason: "agent_run holder/attempt mismatch",
        });
      }

      const currentSeq = Number(nodeRun.checkpoint_seq ?? 0);
      const committedMax = Number(
        unwrapQueryRows<{ max: string | number }>(
          await manager.query(
            `SELECT COALESCE(MAX("seq"), 0) AS "max" FROM "agent_checkpoint"
              WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int`,
            [nodeRunId, attempt],
          ),
        )[0]?.max ?? 0,
      );
      if (seq <= currentSeq || seq <= committedMax) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_SEQ_CONFLICT, {
          nodeRunId,
          seq,
          checkpointSeq: Math.max(currentSeq, committedMax),
        });
      }

      // fencing：只认仍存在、未过期、holder 正确的同 token 租约。
      let fenced = true;
      for (const key of leaseResourceKeys(nodeRun, agentRun)) {
        const lease = unwrapQueryRows<LeaseRow>(
          await manager.query(SELECT_LEASE_SQL, [key]),
        )[0];
        if (
          lease &&
          (lease.holder_run_id === nodeRunId ||
            lease.holder_run_id === runId) &&
          tokenMatches(lease.fencing_token, token) &&
          new Date(String(lease.expires_at)).getTime() > Date.now()
        ) {
          fenced = false;
          break;
        }
      }
      if (fenced) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
          nodeRunId,
          fencingToken: token,
        });
      }

      await manager.query(ADVANCE_SEQ_SQL, [nodeRunId, seq]);
      const saved = unwrapQueryRows<CheckpointRow>(
        await manager.query(INSERT_CHECKPOINT_SQL, [
          randomUUID(),
          runId,
          nodeRunId,
          seq,
          attempt,
          kind,
          JSON.stringify(dto.cursor),
          eventSeq,
          token,
          budgetRu,
        ]),
      )[0];
      if (!saved || Number(saved.seq) !== seq) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_SEQ_CONFLICT, {
          nodeRunId,
          seq,
        });
      }

      const traceId =
        dto.traceId?.trim() ||
        unwrapQueryRows<{ traceId: string }>(
          await manager.query(SELECT_TRACE_SQL, [nodeRun.run_id]),
        )[0]?.traceId ||
        `checkpoint:${nodeRunId}`;
      await this.writeSpan(manager, {
        traceId,
        runId: nodeRun.run_id,
        nodeRunId,
        agentRunId: runId,
        checkpointId: saved.id,
        seq,
        kind,
      });
      return toDto(saved);
    });
  }

  /** 只读已提交的 max(seq)；没有提交过返回 null。 */
  async findLatest(
    nodeRunId: string,
    attempt: number,
  ): Promise<AgentCheckpointDto | null> {
    const id = requireUuid(nodeRunId, "nodeRunId");
    const n = requirePositiveInt(attempt, "attempt");
    const rows = unwrapQueryRows<CheckpointRow>(
      await this.dataSource.query(SELECT_LATEST_SQL, [id, n]),
    );
    return rows.length > 0 ? toDto(rows[0]) : null;
  }

  /**
   * 恢复校验（核心永不抛）：按顺序校验租约 token → 预算预留 → cursor。
   * 任一失败先 fail-closed（node_run → blocked/escalated + sla_at），再返回 union。
   */
  async recover(dto: {
    nodeRunId: string;
    attempt: number;
    expectedFencingToken: string | number | bigint;
  }): Promise<RecoverCheckpointResult> {
    const nodeRunId = requireUuid(dto.nodeRunId, "nodeRunId");
    const attempt = requirePositiveInt(dto.attempt, "attempt");
    const expected = requireToken(dto.expectedFencingToken);
    const checkpoint = await this.findLatest(nodeRunId, attempt);

    const fail = async (
      reason: RecoveryFailureReason,
      state: "blocked" | "escalated" = "escalated",
      runId = "",
    ): Promise<RecoverCheckpointResult> => {
      await this.dataSource.query(FAIL_CLOSED_SQL, [nodeRunId, state]);
      const rows = unwrapQueryRows<{ sla_at: string | Date }>(
        await this.dataSource.query(
          `SELECT "sla_at" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
          [nodeRunId],
        ),
      );
      const slaAt =
        rows[0]?.sla_at instanceof Date
          ? rows[0].sla_at.toISOString()
          : new Date(String(rows[0]?.sla_at ?? Date.now())).toISOString();
      // P4-E：升级事实已落库，再叫醒值班人。通知服务自身 fail-open（不抛、
      // 不占位失败不阻断），所以这条 await 不会把 recover 的「永不抛」改坏；
      // 同一 node_run + attempt 的重复升级由服务侧的 result 判据去重。
      if (state === "escalated") {
        await this.escalationNotifier?.notifyEscalation({
          nodeRunId,
          runId,
          attempt,
          slaAt,
          breachedAt: new Date(),
        });
      }
      return {
        ok: false,
        reason,
        nodeRunId,
        attempt,
        state,
        slaAt,
        checkpoint,
      };
    };

    if (!checkpoint) return fail("NO_CHECKPOINT");

    const nodeRun = unwrapQueryRows<NodeRunRow>(
      await this.dataSource.query(SELECT_NODE_RUN_FOR_UPDATE, [nodeRunId]),
    )[0];
    if (!nodeRun) return fail("NODE_RUN_NOT_FOUND");
    if (Number(nodeRun.attempt) !== attempt) return fail("ATTEMPT_MISMATCH");
    // 已知 run 的失败分支把 runId 带进通知载荷（未知时退回待处置视图）。
    const failEscalated = (reason: RecoveryFailureReason) =>
      fail(reason, "escalated", nodeRun.run_id);

    const agentRuns = unwrapQueryRows<AgentRunRow>(
      await this.dataSource.query(
        `SELECT "id", "node_run_id", "attempt", "idempotency_key"
           FROM "agent_run" WHERE "node_run_id" = $1::uuid AND "attempt" = $2::int`,
        [nodeRunId, attempt],
      ),
    );
    const agentRun =
      agentRuns.find((row) => row.id === checkpoint.runId) ?? agentRuns[0];

    let lease: LeaseRow | undefined;
    for (const key of leaseResourceKeys(nodeRun, agentRun ?? null)) {
      lease = unwrapQueryRows<LeaseRow>(
        await this.dataSource.query(SELECT_LEASE_SQL, [key]),
      )[0];
      if (lease) break;
    }
    if (
      !lease ||
      (lease.holder_run_id !== nodeRunId &&
        lease.holder_run_id !== checkpoint.runId)
    ) {
      return failEscalated("LEASE_NOT_FOUND");
    }
    if (
      !tokenMatches(lease.fencing_token, expected) ||
      !tokenMatches(checkpoint.leaseFencingToken, expected)
    ) {
      return failEscalated("LEASE_FENCED");
    }

    const budgetId = nodeRun.budget_allocation_id;
    const frozenRu = checkpoint.budgetReservedRu;
    if (!budgetId || frozenRu === null)
      return failEscalated("BUDGET_NOT_FOUND");
    const budgetRows = unwrapQueryRows<BudgetRow>(
      await this.dataSource.query(SELECT_BUDGET_SQL, [budgetId]),
    );
    if (budgetRows.length === 0) return failEscalated("BUDGET_NOT_FOUND");
    if (ruUnits(budgetRows[0].reserved) < ruUnits(frozenRu)) {
      return failEscalated("BUDGET_INSUFFICIENT");
    }

    if (!isCursorObject(checkpoint.cursor))
      return failEscalated("CURSOR_INVALID");

    return {
      ok: true,
      checkpoint,
      nodeRunId,
      attempt,
      state: nodeRun.state,
    };
  }

  /** HTTP / 需要异常语义的调用方：先落 fail-closed，再抛 409。 */
  async recoverOrThrow(dto: {
    nodeRunId: string;
    attempt: number;
    expectedFencingToken: string | number | bigint;
  }): Promise<Extract<RecoverCheckpointResult, { ok: true }>> {
    const result = await this.recover(dto);
    if (result.ok === false) {
      throw new AppError(ErrorCode.ORCH_RECOVERY_FAILED, {
        nodeRunId: result.nodeRunId,
        reason: result.reason,
        state: result.state,
        slaAt: result.slaAt,
      });
    }
    return result;
  }

  private async writeSpan(
    manager: EntityManager,
    input: {
      traceId: string;
      runId: string;
      nodeRunId: string;
      agentRunId: string;
      checkpointId: string;
      seq: number;
      kind: CommitCheckpointDto["kind"];
    },
  ): Promise<void> {
    await manager.query(INSERT_SPAN_SQL, [
      randomUUID(),
      input.traceId,
      `checkpoint:${input.nodeRunId}:${input.seq}`,
      input.runId,
      input.nodeRunId,
      input.agentRunId,
      JSON.stringify({
        seq: input.seq,
        kind: input.kind,
        checkpointId: input.checkpointId,
      }),
    ]);
  }
}
