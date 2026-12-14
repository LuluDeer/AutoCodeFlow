import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import {
  afterMinutes,
  idOf,
  isUniqueViolation,
  isUuid,
  requireText,
  requireUuid,
  rowsOf,
  spanIdOf,
  tokenOf,
  writeSpan,
} from "../join/orchestration-shared.util";
import {
  type InterventionActor,
  type InterventionHandle,
  type InterventionInput,
} from "./dto/intervention.dto";

/** ADR-053 · pause/retry/reassign/takeover 的授权、fencing、审计四元组唯一写入面。 */

const LEASE_TTL_SECONDS = 300;
const SLA_MS = 30 * 60 * 1000;
const OWNER_ACTIONS = ["pause", "retry"];

const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;
const SELECT_FIRST_NODE_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key"
    FROM "orchestration_node_run"
   WHERE "run_id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
   ORDER BY "dedupe_key" LIMIT 1
`;
const SELECT_RUN_SQL = `
  SELECT "id","trace_id","state" FROM "orchestration_run" WHERE "id" = $1::uuid
`;
const SELECT_BINDING_SQL = `
  SELECT "employee_id","clone_id","owner_user_id","grant_snapshot","policy_version",
         "manager_employee_id","human_owner_user_id"
    FROM "employee_node" WHERE "node_id" = $1::uuid LIMIT 1
`;
const SELECT_INTERVENTION_SQL = `
  SELECT "id","run_id","node_run_id","action","actor_user_id","actor_employee_id",
         "from_employee_id","to_employee_id","reason","idempotency_key",
         "before_state","after_state"
    FROM "orchestration_intervention" WHERE "idempotency_key" = $1
`;
const INSERT_INTERVENTION_SQL = `
  INSERT INTO "orchestration_intervention"
    ("id","run_id","node_run_id","action","actor_user_id","actor_employee_id",
     "from_employee_id","to_employee_id","reason","idempotency_key",
     "before_state","after_state","created_at")
  VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::uuid,$7::uuid,$8::uuid,$9,$10,$11,$12,now())
`;
const MANAGER_CHAIN_SQL = `
  WITH RECURSIVE "chain" AS (
    SELECT "id","manager_id" FROM "employee" WHERE "id" = $1::uuid
    UNION ALL
    SELECT e."id", e."manager_id" FROM "employee" e
      JOIN "chain" c ON e."id" = c."manager_id"
  )
  SELECT "id" FROM "chain" WHERE "id" = $2::uuid LIMIT 1
`;
const SELECT_EMPLOYEE_SQL = `
  SELECT "id","grade","manager_id" FROM "employee" WHERE "id" = $1::uuid
`;
const SELECT_LEASE_SQL = `
  SELECT "id","fencing_token" FROM "resource_lease" WHERE "resource_key" = $1
`;
const UPDATE_PAUSE_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'blocked', "sla_at" = $2::timestamptz
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;
const UPDATE_RUN_PAUSE_SQL = `
  UPDATE "orchestration_run" SET "state" = 'paused'
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled')
  RETURNING "id"
`;
const UPDATE_RETRY_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'created', "attempt" = "attempt" + 1, "finished_at" = NULL
   WHERE "id" = $1::uuid AND "state" = 'failed'
  RETURNING "id"
`;
const UPDATE_REASSIGN_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'created', "attempt" = "attempt" + 1,
         "assigned_employee_id" = $2::uuid, "assigned_clone_id" = $3::uuid,
         "finished_at" = NULL
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;
const UPDATE_TAKEOVER_SQL = `
  UPDATE "orchestration_node_run"
     SET "state" = 'taken_over', "finished_at" = now()
   WHERE "id" = $1::uuid
     AND "state" NOT IN ('succeeded','failed','cancelled','taken_over')
  RETURNING "id"
`;

interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  state: string;
  attempt: string | number;
  assigned_employee_id: string | null;
  assigned_clone_id: string | null;
  owner_user_id: number | null;
  dedupe_key: string;
}

interface RunRow {
  id: string;
  trace_id: string;
  state: string;
}

interface BindingRow {
  employee_id: string;
  clone_id: string | null;
  owner_user_id: number | null;
  grant_snapshot: Record<string, unknown>;
  policy_version: string;
  manager_employee_id: string | null;
  human_owner_user_id: number | null;
}

interface InterventionRow {
  id: string;
  run_id: string;
  node_run_id: string | null;
  action: string;
  before_state: string;
  after_state: string;
  idempotency_key: string;
}

@Injectable()
export class OrchestrationInterventionService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly leases: EmployeeLeaseService,
  ) {}

  pause(input: InterventionInput): Promise<InterventionHandle> {
    return this.apply(input, "pause");
  }

  retry(input: InterventionInput): Promise<InterventionHandle> {
    return this.apply(input, "retry");
  }

  reassign(input: InterventionInput): Promise<InterventionHandle> {
    return this.apply(input, "reassign");
  }

  takeover(input: InterventionInput): Promise<InterventionHandle> {
    return this.apply(input, "takeover");
  }

  private async apply(
    input: InterventionInput,
    action: InterventionHandle["action"],
  ): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadNodeRun(input?.runId, input?.nodeRunId);
    const runId = nodeRun.run_id;
    const run = this.one<RunRow>(
      await this.dataSource.query(SELECT_RUN_SQL, [runId]),
    );
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }
    const binding = this.one<BindingRow>(
      await this.dataSource.query(SELECT_BINDING_SQL, [nodeRun.node_id]),
    );

    const duplicate = this.one<InterventionRow>(
      await this.dataSource.query(SELECT_INTERVENTION_SQL, [key]),
    );
    if (duplicate) {
      throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
        interventionId: duplicate.id,
        intervention: duplicate,
      });
    }

    await this.authorize(action, actor, nodeRun, binding);
    if (action === "reassign") {
      await this.assertNoEscalation(actor, input?.toEmployeeId);
    }

    const rotate = action !== "pause";
    const rotated = rotate
      ? await this.rotateLease(nodeRun.id, input?.expectedFencingToken)
      : null;
    const afterState =
      action === "pause"
        ? "blocked"
        : action === "retry" || action === "reassign"
          ? "created"
          : "taken_over";

    try {
      return await this.dataSource.transaction(async (manager) => {
        await this.writeState(manager, action, nodeRun, input, afterState);
        const interventionId = idOf();
        const fromEmployeeId =
          nodeRun.assigned_employee_id ?? binding?.employee_id ?? null;
        const toEmployeeId =
          action === "reassign"
            ? requireUuid(input?.toEmployeeId, "toEmployeeId")
            : action === "takeover"
              ? (actor.employeeId ?? null)
              : null;
        await manager.query(INSERT_INTERVENTION_SQL, [
          interventionId,
          runId,
          nodeRun.id,
          action,
          actor.userId,
          actor.employeeId ?? null,
          fromEmployeeId,
          toEmployeeId,
          reason,
          key,
          nodeRun.state,
          afterState,
        ]);
        const spanId = spanIdOf("intervention", key);
        await writeSpan(manager, {
          traceId: run.trace_id,
          spanId,
          runId,
          nodeRunId: nodeRun.id,
          kind: "intervention",
          payload: {
            action,
            beforeState: nodeRun.state,
            afterState,
            interventionId,
            actorUserId: actor.userId,
            actorEmployeeId: actor.employeeId ?? null,
            fromEmployeeId,
            toEmployeeId,
            fencingRotated: rotated !== null,
            reason,
          },
          employeeId: actor.employeeId ?? fromEmployeeId,
          cloneId:
            action === "reassign"
              ? (input?.toCloneId ?? null)
              : (binding?.clone_id ?? null),
          principalId: nodeRun.owner_user_id ?? null,
          brainVersion: binding?.policy_version ?? null,
          managerEmployeeId: binding?.manager_employee_id ?? null,
          humanOwnerUserId: binding?.human_owner_user_id ?? null,
        });
        return {
          id: interventionId,
          runId,
          nodeRunId: nodeRun.id,
          action,
          beforeState: nodeRun.state,
          afterState,
          actorUserId: actor.userId,
          actorEmployeeId: actor.employeeId ?? null,
          fromEmployeeId,
          toEmployeeId,
          reason,
          idempotencyKey: key,
          spanId,
          fencingToken: rotated?.token ?? null,
          attempt: Number(nodeRun.attempt) + (rotate ? 1 : 0),
          idempotent: false,
        };
      });
    } catch (err) {
      if (rotated && !isUniqueViolation(err)) {
        try {
          await this.leases.release(rotated.leaseId, rotated.token);
        } catch {
          // 补偿失败不覆盖原始异常；租约会在 TTL 后自然失效。
        }
      }
      if (isUniqueViolation(err)) {
        const raced = this.one<InterventionRow>(
          await this.dataSource.query(SELECT_INTERVENTION_SQL, [key]),
        );
        if (raced) {
          throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
            interventionId: raced.id,
            intervention: raced,
          });
        }
      }
      throw err;
    }
  }

  private requireActor(value: unknown): InterventionActor {
    const actor = value as InterventionActor | null;
    if (
      !actor ||
      typeof actor.userId !== "number" ||
      !Number.isSafeInteger(actor.userId) ||
      actor.userId < 0 ||
      typeof actor.role !== "string"
    ) {
      throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED);
    }
    return actor;
  }

  private async loadNodeRun(
    runId: string | undefined,
    nodeRunId?: string,
  ): Promise<NodeRunRow> {
    const row = nodeRunId
      ? this.one<NodeRunRow>(
          await this.dataSource.query(SELECT_NODE_RUN_SQL, [
            requireUuid(nodeRunId, "nodeRunId"),
          ]),
        )
      : this.one<NodeRunRow>(
          await this.dataSource.query(SELECT_FIRST_NODE_SQL, [
            requireUuid(runId, "runId"),
          ]),
        );
    if (!row || (runId && isUuid(runId) && row.run_id !== runId)) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: nodeRunId ?? null,
        runId: runId ?? null,
      });
    }
    return row;
  }

  private async authorize(
    action: InterventionHandle["action"],
    actor: InterventionActor,
    nodeRun: NodeRunRow,
    binding: BindingRow | null,
  ): Promise<void> {
    if (actor.role.toLowerCase() === "admin") return;
    const ownerId =
      nodeRun.owner_user_id ??
      binding?.owner_user_id ??
      binding?.human_owner_user_id ??
      null;
    if (
      OWNER_ACTIONS.includes(action) &&
      ownerId !== null &&
      actor.userId === ownerId
    ) {
      return;
    }
    const managerId = binding?.manager_employee_id ?? null;
    if (actor.employeeId && managerId === actor.employeeId) return;
    const targetEmployeeId =
      nodeRun.assigned_employee_id ?? binding?.employee_id ?? null;
    if (actor.employeeId && targetEmployeeId) {
      const rows = rowsOf<{ id: string }>(
        await this.dataSource.query(MANAGER_CHAIN_SQL, [
          targetEmployeeId,
          actor.employeeId,
        ]),
      );
      if (rows.length > 0) return;
    }
    throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED, {
      nodeRunId: nodeRun.id,
      userId: actor.userId,
    });
  }

  private async assertNoEscalation(
    actor: InterventionActor,
    toEmployeeId: unknown,
  ): Promise<void> {
    if (actor.role.toLowerCase() === "admin") return;
    const targetId = requireUuid(toEmployeeId, "toEmployeeId");
    if (!actor.employeeId) {
      throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED);
    }
    const actorRows = rowsOf<{
      id: string;
      grade: string;
      manager_id: string | null;
    }>(await this.dataSource.query(SELECT_EMPLOYEE_SQL, [actor.employeeId]));
    const targetRows = rowsOf<{
      id: string;
      grade: string;
      manager_id: string | null;
    }>(await this.dataSource.query(SELECT_EMPLOYEE_SQL, [targetId]));
    const from = actorRows[0];
    const to = targetRows[0];
    if (
      (from?.grade === "L1" && to?.grade === "L2") ||
      (to?.manager_id && to.manager_id === actor.employeeId) ||
      !to
    ) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        reason: "reassign_escalation",
        fromEmployeeId: actor.employeeId,
        toEmployeeId: targetId,
      });
    }
  }

  private async rotateLease(
    nodeRunId: string,
    expectedToken: unknown,
  ): Promise<{ leaseId: string; token: string } | null> {
    const key = `node:${nodeRunId}`;
    const existing = this.one<{ id: string; fencing_token: string | number }>(
      await this.dataSource.query(SELECT_LEASE_SQL, [key]),
    );
    const expected = tokenOf(expectedToken);
    if (existing) {
      const current = tokenOf(existing.fencing_token);
      if (expected === null || current === null || expected !== current) {
        throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
          leaseId: existing.id,
          resourceKey: key,
        });
      }
      await this.leases.release(existing.id, existing.fencing_token);
    }
    const acquired = await this.leases.acquire(
      key,
      nodeRunId,
      LEASE_TTL_SECONDS,
      "exclusive",
    );
    return { leaseId: acquired.id, token: String(acquired.fencingToken) };
  }

  private async writeState(
    manager: EntityManager,
    action: InterventionHandle["action"],
    nodeRun: NodeRunRow,
    input: InterventionInput,
    afterState: string,
  ): Promise<void> {
    let rows: unknown;
    if (action === "pause") {
      rows = await manager.query(UPDATE_PAUSE_SQL, [
        nodeRun.id,
        afterMinutes(SLA_MS),
      ]);
      await manager.query(UPDATE_RUN_PAUSE_SQL, [nodeRun.run_id]);
    } else if (action === "retry") {
      rows = await manager.query(UPDATE_RETRY_SQL, [nodeRun.id]);
    } else if (action === "reassign") {
      rows = await manager.query(UPDATE_REASSIGN_SQL, [
        nodeRun.id,
        requireUuid(input?.toEmployeeId, "toEmployeeId"),
        input?.toCloneId ? requireUuid(input.toCloneId, "toCloneId") : null,
      ]);
    } else {
      rows = await manager.query(UPDATE_TAKEOVER_SQL, [nodeRun.id]);
    }
    if (rowsOf<{ id: string }>(rows).length === 0) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: nodeRun.id,
        state: nodeRun.state,
        afterState,
      });
    }
  }

  private one<T>(value: unknown): T | null {
    return rowsOf<T>(value)[0] ?? null;
  }
}
