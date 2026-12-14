import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { EmployeeBudgetService } from "../../employee/budget/employee-budget.service";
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
import {
  CANCEL_NODE_SQL,
  CANCEL_SUBTREE_MAX_DEPTH,
  CANCEL_SUBTREE_MAX_NODES,
  NODE_DISPATCHED_STATES,
  NODE_TERMINAL_STATES,
  RESUME_NODE_SQL,
  RESUME_RUN_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_CHILD_TREE_SQL,
  SELECT_OUTGOING_EDGE_SQL,
  SELECT_PAUSED_NODE_SQL,
  SELECT_RUN_NODES_SQL,
  edgeConditionMatches,
  type BranchRow,
  type EdgeRow,
  type NodeStateRow,
} from "./intervention-branch.util";
import {
  CANCEL_AGENT_RUN_SQL,
  COUNT_ACTIVE_ALLOCATION_HOLDERS_SQL,
  SELECT_BUDGET_ALLOCATION_FOR_RELEASE_SQL,
  SELECT_LEASES_BY_HOLDER_SQL,
  assertCancelSubtreeLimits,
  forkBudgetRuOf,
} from "./intervention-reclaim.util";

/**
 * ADR-053 · pause/resume/retry/reassign/takeover/cancel 的授权、fencing、
 * 审计四元组的唯一写入面。
 */

const LEASE_TTL_SECONDS = 300;
const SLA_MS = 30 * 60 * 1000;
const OWNER_ACTIONS = ["pause", "retry", "resume", "cancel"];

const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id","node_id","state","attempt","assigned_employee_id",
         "assigned_clone_id","owner_user_id","result","dedupe_key",
         "budget_allocation_id","input_snapshot"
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
  result: Record<string, unknown> | null;
  budget_allocation_id: string | null;
  input_snapshot: Record<string, unknown> | null;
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
    private readonly budget: EmployeeBudgetService,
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

  /**
   * resume：把 pause 置为 `blocked` 的节点放回 `queued`，run 回 `running`。
   *
   * 只认 `run.state='paused' + node_run.state='blocked'`（非此组合 409，不当成
   * 「重置任意节点」的万能口子）；放回前**重取租约**（旧 token 一律 409 FENCED）
   * 并核对预算预留仍在位，否则 queued 行会卡成「有状态无租约」的半态
   * （dispatch 的 claim 只认 created，start 又要求 active lease）。
   */
  async resume(input: InterventionInput): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadPausedNodeRun(
      input?.runId,
      input?.nodeRunId,
    );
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

    await this.assertNoDuplicate(key);
    await this.authorize("resume", actor, nodeRun, binding);

    if (run.state !== "paused" || nodeRun.state !== "blocked") {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: nodeRun.id,
        state: nodeRun.state,
        runState: run.state,
        reason: "resume_not_paused",
      });
    }

    if (nodeRun.budget_allocation_id) {
      const reserved = rowsOf<{ id: string }>(
        await this.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [
          nodeRun.budget_allocation_id,
        ]),
      );
      if (reserved.length === 0) {
        throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
          nodeRunId: nodeRun.id,
          budgetAllocationId: nodeRun.budget_allocation_id,
        });
      }
    }

    const rotated = await this.rotateLease(
      nodeRun.id,
      input?.expectedFencingToken,
    );
    const afterState = "queued";

    try {
      return await this.dataSource.transaction(async (manager) => {
        const resumedRows = rowsOf<{ id: string }>(
          await manager.query(RESUME_NODE_SQL, [nodeRun.id]),
        );
        const runRows = rowsOf<{ id: string }>(
          await manager.query(RESUME_RUN_SQL, [runId]),
        );
        if (resumedRows.length === 0 || runRows.length === 0) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            nodeRunId: nodeRun.id,
            state: nodeRun.state,
            runState: run.state,
            reason: "resume_not_paused",
          });
        }
        const branches = await this.planResumeBranches(manager, runId, nodeRun);
        const record = await this.recordIntervention({
          manager,
          action: "resume",
          run,
          nodeRun,
          key,
          reason,
          actor,
          beforeState: nodeRun.state,
          afterState,
          toEmployeeId: null,
          binding,
          extra: {
            fencingRotated: rotated !== null,
            resumedBranches: branches.resumed,
            skippedBranches: branches.skipped,
            budgetAllocationId: nodeRun.budget_allocation_id,
          },
        });
        return {
          ...record.handle,
          branches,
          fencingToken: rotated?.token ?? null,
        };
      });
    } catch (err) {
      await this.compensateLease(rotated, err);
      await this.raiseRacedDuplicate(key, err);
      throw err;
    }
  }

  /**
   * cancel：取消节点及其 fork 子树，并释放每层的未用预算预留。
   *
   * 授权 owner/manager/ADMIN；目标节点有租约时旧 holder 必须给出匹配 token
   * （否则 409 FENCED，旧持有者的在途写入不能因为「有人点了取消」被默认放行）。
   * 已是 `cancelled` 的节点按幂等处理：不重复释放预算/租约，只补一条
   * before=after 的审计行（不能因为重复点击再退一次钱）。
   */
  async cancel(input: InterventionInput): Promise<InterventionHandle> {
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

    await this.assertNoDuplicate(key);
    await this.authorize("cancel", actor, nodeRun, binding);

    const resourceKey = `node:${nodeRun.id}`;
    const lease = this.one<{ id: string; fencing_token: string | number }>(
      await this.dataSource.query(SELECT_LEASE_SQL, [resourceKey]),
    );
    if (lease) {
      const expected = tokenOf(input?.expectedFencingToken);
      const current = tokenOf(lease.fencing_token);
      if (expected === null || current === null || expected !== current) {
        throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
          leaseId: lease.id,
          resourceKey,
        });
      }
    }

    const alreadyCancelled = nodeRun.state === "cancelled";
    const tree = alreadyCancelled ? [] : await this.loadCancelTree(nodeRun.id);

    let record: { handle: InterventionHandle };
    const cancelledBranches: string[] = [];
    const cancelledAgentRuns: string[] = [];
    let cancelledRoot = false;
    try {
      record = await this.dataSource.transaction(async (manager) => {
        if (!alreadyCancelled) {
          const cancelled = rowsOf<{ id: string }>(
            await manager.query(CANCEL_NODE_SQL, [nodeRun.id]),
          );
          if (cancelled.length === 0) {
            throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
              nodeRunId: nodeRun.id,
              state: nodeRun.state,
              reason: "cancel_not_runnable",
            });
          }
          cancelledRoot = true;
          cancelledAgentRuns.push(
            ...(await this.cancelAgentRuns(manager, nodeRun.id)),
          );
          for (const branch of tree) {
            if (
              (NODE_TERMINAL_STATES as readonly string[]).includes(branch.state)
            ) {
              continue;
            }
            const rows = rowsOf<{ id: string }>(
              await manager.query(CANCEL_NODE_SQL, [branch.id]),
            );
            if (rows.length > 0) {
              cancelledBranches.push(branch.id);
              cancelledAgentRuns.push(
                ...(await this.cancelAgentRuns(manager, branch.id)),
              );
            }
          }
        }
        return this.recordIntervention({
          manager,
          action: "cancel",
          run,
          nodeRun,
          key,
          reason,
          actor,
          beforeState: nodeRun.state,
          afterState: "cancelled",
          toEmployeeId: null,
          binding,
          extra: {
            idempotentCancel: alreadyCancelled,
            subtreeSize: tree.length,
            cancelledBranches,
            cancelledAgentRuns,
          },
        });
      });
    } catch (err) {
      await this.raiseRacedDuplicate(key, err);
      throw err;
    }

    const released = alreadyCancelled
      ? { releasedRu: [], releasedLeaseIds: [] }
      : await this.releaseSubtree([
          { row: nodeRun, cancelled: cancelledRoot },
          ...tree.map((branch) => ({
            row: branch,
            cancelled: cancelledBranches.includes(branch.id),
          })),
        ]);
    return {
      ...record.handle,
      cancelledBranches,
      releasedRu: released.releasedRu,
      cancelledAgentRuns,
      releasedLeaseIds: released.releasedLeaseIds,
    };
  }

  /** 取消的子树探测：带 depth 一次取全；超限在写事务前 fail-closed。 */
  private async loadCancelTree(nodeRunId: string): Promise<BranchRow[]> {
    const rows = rowsOf<BranchRow>(
      await this.dataSource.query(SELECT_CHILD_TREE_SQL, [
        nodeRunId,
        CANCEL_SUBTREE_MAX_DEPTH + 1,
        CANCEL_SUBTREE_MAX_NODES + 2,
      ]),
    );
    assertCancelSubtreeLimits(rows);
    return rows;
  }

  /** 节点被取消的同事务副作用：其 agent_run 条件写终态 cancelled。 */
  private async cancelAgentRuns(
    manager: EntityManager,
    nodeRunId: string,
  ): Promise<string[]> {
    const rows = rowsOf<{ id: string }>(
      await manager.query(CANCEL_AGENT_RUN_SQL, [nodeRunId]),
    );
    return rows.map((row) => String(row.id));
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

    await this.assertNoDuplicate(key);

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
      await this.raiseRacedDuplicate(key, err);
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

  /** resume 的目标节点：显式 nodeRunId 优先，否则取 run 里被 pause 置为 blocked 的那一个。 */
  private async loadPausedNodeRun(
    runId: string | undefined,
    nodeRunId?: string,
  ): Promise<NodeRunRow> {
    if (nodeRunId) return this.loadNodeRun(runId, nodeRunId);
    const row = this.one<NodeRunRow>(
      await this.dataSource.query(SELECT_PAUSED_NODE_SQL, [
        requireUuid(runId, "runId"),
      ]),
    );
    if (!row) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: null,
        runId: runId ?? null,
        reason: "resume_not_paused",
      });
    }
    return row;
  }

  /** 幂等键命中 ⇒ 409 原行回传（不产生第二行副作用）。 */
  private async assertNoDuplicate(key: string): Promise<void> {
    const duplicate = this.one<InterventionRow>(
      await this.dataSource.query(SELECT_INTERVENTION_SQL, [key]),
    );
    if (!duplicate) return;
    throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
      interventionId: duplicate.id,
      intervention: duplicate,
    });
  }

  /**
   * 并发同键唯一约束竞态：23505 且能读到原行 ⇒ 409 原行；读不到则交回原异常
   * （约束之外的失败不能被改写成一条看似正常的业务冲突）。
   */
  private async raiseRacedDuplicate(key: string, err: unknown): Promise<void> {
    if (!isUniqueViolation(err)) return;
    await this.assertNoDuplicate(key);
  }

  /** 事务失败后归还刚换发的租约；幂等竞态不归还（另一条同键请求可能正持有它）。 */
  private async compensateLease(
    rotated: { leaseId: string; token: string } | null,
    err: unknown,
  ): Promise<void> {
    if (!rotated || isUniqueViolation(err)) return;
    try {
      await this.leases.release(rotated.leaseId, rotated.token);
    } catch {
      // 补偿失败不覆盖原始异常；租约会在 TTL 后自然失效。
    }
  }

  /**
   * 恢复节点的出边条件重算：只**判定**，不凭空建 node_run / 不抢后继租约。
   *
   * 后继的 node_run 由派发方（fork/startRun）物化，本切片造行等于绕过
   * 快照与预算校验；把后继直接置 queued 又会留下「有状态无租约」的半态。
   * 故这里只回答「哪些分支该继续 / 哪些已收敛」，写进 span 供核对。
   */
  private async planResumeBranches(
    manager: EntityManager,
    runId: string,
    nodeRun: NodeRunRow,
  ): Promise<{ resumed: string[]; skipped: string[] }> {
    const edges = rowsOf<EdgeRow>(
      await manager.query(SELECT_OUTGOING_EDGE_SQL, [nodeRun.node_id]),
    );
    if (edges.length === 0) return { resumed: [], skipped: [] };
    const nodes = rowsOf<NodeStateRow>(
      await manager.query(SELECT_RUN_NODES_SQL, [runId]),
    );
    const byNodeId = new Map(nodes.map((node) => [node.node_id, node]));
    const resumed: string[] = [];
    const skipped: string[] = [];
    for (const edge of edges) {
      if (!edgeConditionMatches(edge.condition, nodeRun.result)) continue;
      const successor = byNodeId.get(edge.to_node_id);
      if (!successor) continue;
      if (NODE_DISPATCHED_STATES.includes(successor.state)) {
        skipped.push(successor.id);
      } else {
        resumed.push(successor.id);
      }
    }
    return { resumed, skipped };
  }

  /**
   * 取消后的旁路补偿：按 holderRunId 释放租约、释放每层未用预算预留。
   *
   * 失败只吞掉（与 join 的 cancelBranch 同款）：取消事实已提交，补偿失败靠
   * 对账收敛；绝不能因为「退钱失败」把已取消的节点改回去。
   */
  private async releaseSubtree(
    entries: Array<{ row: NodeRunRow | BranchRow; cancelled: boolean }>,
  ): Promise<{ releasedRu: string[]; releasedLeaseIds: string[] }> {
    const releasedRu: string[] = [];
    const releasedLeaseIds: string[] = [];
    const allocationIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.cancelled) continue;
      try {
        const leaseRows = rowsOf<{
          id: string;
          fencing_token: string | number;
        }>(
          await this.dataSource.query(SELECT_LEASES_BY_HOLDER_SQL, [
            entry.row.id,
          ]),
        );
        for (const lease of leaseRows) {
          try {
            await this.leases.release(lease.id, lease.fencing_token);
            releasedLeaseIds.push(String(lease.id));
          } catch {
            // 租约可能自然过期/已被并发释放。
          }
        }
      } catch {
        // 租约可能自然过期。
      }
      if (entry.row.budget_allocation_id) {
        allocationIds.add(entry.row.budget_allocation_id);
      }
      const ru = forkBudgetRuOf(entry.row.input_snapshot);
      if (!entry.row.budget_allocation_id || ru === null) continue;
      try {
        await this.budget.release(entry.row.budget_allocation_id, ru);
        releasedRu.push(ru);
      } catch {
        // 释放失败留给对账，不撤销已提交的取消。
      }
    }
    // 切片已释放后仍有余额（例如根节点没有 forkBudgetRu）且该 allocation
    // 已无在途 holder ⇒ 把剩余未用预留一并 release 到 0。
    for (const allocationId of allocationIds) {
      try {
        const allocation = this.one<{
          id: string;
          scope: string;
          reserved: string;
        }>(
          await this.dataSource.query(
            SELECT_BUDGET_ALLOCATION_FOR_RELEASE_SQL,
            [allocationId],
          ),
        );
        if (
          !allocation ||
          allocation.scope !== "run" ||
          Number(allocation.reserved) <= 0
        ) {
          continue;
        }
        const active = this.one<{ n: number | string }>(
          await this.dataSource.query(COUNT_ACTIVE_ALLOCATION_HOLDERS_SQL, [
            allocationId,
          ]),
        );
        if (Number(active?.n ?? 1) > 0) continue;
        await this.budget.release(allocationId, allocation.reserved);
        releasedRu.push(String(allocation.reserved));
      } catch {
        // 同上：补偿失败不撤销取消。
      }
    }
    return { releasedRu, releasedLeaseIds };
  }

  /** 干预行 + intervention span 的唯一写入点（resume/cancel 共用）。 */
  private async recordIntervention(args: {
    manager: EntityManager;
    action: InterventionHandle["action"];
    run: RunRow;
    nodeRun: NodeRunRow;
    key: string;
    reason: string;
    actor: InterventionActor;
    beforeState: string;
    afterState: string;
    toEmployeeId: string | null;
    binding: BindingRow | null;
    extra: Record<string, unknown>;
  }): Promise<{ handle: InterventionHandle }> {
    const { manager, action, run, nodeRun, key, reason, actor, binding } = args;
    const interventionId = idOf();
    const fromEmployeeId =
      nodeRun.assigned_employee_id ?? binding?.employee_id ?? null;
    await manager.query(INSERT_INTERVENTION_SQL, [
      interventionId,
      run.id,
      nodeRun.id,
      action,
      actor.userId,
      actor.employeeId ?? null,
      fromEmployeeId,
      args.toEmployeeId,
      reason,
      key,
      args.beforeState,
      args.afterState,
    ]);
    const spanId = spanIdOf("intervention", key);
    await writeSpan(manager, {
      traceId: run.trace_id,
      spanId,
      runId: run.id,
      nodeRunId: nodeRun.id,
      kind: "intervention",
      payload: {
        action,
        beforeState: args.beforeState,
        afterState: args.afterState,
        interventionId,
        actorUserId: actor.userId,
        actorEmployeeId: actor.employeeId ?? null,
        fromEmployeeId,
        toEmployeeId: args.toEmployeeId,
        reason,
        ...args.extra,
      },
      employeeId: actor.employeeId ?? fromEmployeeId,
      cloneId: binding?.clone_id ?? null,
      principalId: nodeRun.owner_user_id ?? null,
      brainVersion: binding?.policy_version ?? null,
      managerEmployeeId: binding?.manager_employee_id ?? null,
      humanOwnerUserId: binding?.human_owner_user_id ?? null,
    });
    return {
      handle: {
        id: interventionId,
        runId: run.id,
        nodeRunId: nodeRun.id,
        action,
        beforeState: args.beforeState,
        afterState: args.afterState,
        actorUserId: actor.userId,
        actorEmployeeId: actor.employeeId ?? null,
        fromEmployeeId,
        toEmployeeId: args.toEmployeeId,
        reason,
        idempotencyKey: key,
        spanId,
        fencingToken: null,
        attempt: Number(nodeRun.attempt),
        idempotent: args.extra.idempotentCancel === true,
      },
    };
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
