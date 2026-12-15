import type { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import { rowsOf } from "../join/orchestration-shared.util";
import type {
  InterventionActor,
  InterventionHandle,
  RunResumeHandle,
  RunResumeNodeHandle,
} from "./dto/intervention.dto";
import {
  RESUME_NODE_SQL,
  RESUME_RUN_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_RUN_BLOCKED_NODES_SQL,
  mergeResumeBranches,
} from "./intervention-branch.util";
import {
  RUN_OPERATION_MAX_NODES,
  assertRunOperationLimits,
} from "./intervention-reclaim.util";
import {
  SELECT_NODE_STATE_SQL,
  nodeResumeIdempotencyKey,
  type BindingRow,
  type NodeRunRow,
  type RunRow,
} from "./intervention-sql.util";
import type { InterventionSupport } from "./intervention-support";

/** run 级批量 resume 的已校验入参（controller/service 负责 require* 校验）。 */
export interface RunResumeRequest {
  runId: string;
  reason: string;
  key: string;
  actor: InterventionActor;
  expectedFencingToken?: unknown;
}

/**
 * run 级批量 resume 的依赖窄面：可复用的原子步骤（rotateLease /
 * planResumeBranches / loadRun / loadBinding）仍只有 service 一份实现，这里通过
 * 回调注入，避免把租约/出边判据复制成第二套。
 */
export interface InterventionRunResumeDeps {
  dataSource: DataSource;
  support: InterventionSupport;
  leases: EmployeeLeaseService;
  loadRun(runId: string): Promise<RunRow>;
  loadBinding(nodeId: string): Promise<BindingRow | null>;
  rotateLease(
    nodeRunId: string,
    expectedToken: unknown,
  ): Promise<{ leaseId: string; token: string } | null>;
  planResumeBranches(
    manager: EntityManager,
    runId: string,
    nodeRun: NodeRunRow,
  ): Promise<{ resumed: string[]; skipped: string[] }>;
}

/**
 * run 级批量 resume：一次恢复该 run 下**全部** `state='blocked'` 的节点实例，
 * run `paused→running`，沿用节点级 resume 的预算/租约/授权/审计口径。
 *
 * 设计要点：
 *   · 上限复用 `RUN_OPERATION_MAX_NODES`（500），先探测后写：超限在事务与任何
 *     租约轮转之前 409 `run_resume_too_large`，零改写；
 *   · 预算复核逐个节点在事务前完成，任一节点 `reserved` 不为正即 409
 *     `ORCH_BUDGET_REQUIRED`（零状态改写、不把 run 改成 running）；
 *   · 授权对每个目标节点复用节点级 `owner / manager / ADMIN` 判据（带 binding，
 *     与节点级 resume 同一份判据），任一不通过整次 403；
 *   · 事务内锁序与 pause / pauseRun / cancel / cancelRun / 节点级 resume 一致：
 *     **节点行 → run 行**（`RESUME_NODE_SQL` … → `RESUME_RUN_SQL`）。节点条件写
 *     是最先的互斥点，并发两个不同幂等键的 run 级 resume 只有一个赢家；
 *     反序（先 run 后节点）会与持节点行等 run 行的 pause 构成 AB/BA 死锁，
 *     已由 `test/orchestration-lock-order` 的行锁门控用例钉住；
 *   · 赢家才在事务内轮转各节点租约（`LEASE_TTL_SECONDS`），任何后续失败由
 *     catch 逐节点补偿已轮转租约（已被并发成功者恢复为 queued 的节点不删其
 *     赢家租约）；
 *   · 审计口径：run 维度写一条（原始 `idempotencyKey`，`paused→running`），
 *     每个恢复节点各写一条 `recordIntervention`（`blocked→queued`，幂等键派生为
 *     `key:nodeRunId`，超列宽走定长摘要）——run 级行负责「同 key 重放返回原行」，
 *     节点级行保证逐节点审计四元组与 pause 的节点粒度可对照。
 */
export class InterventionRunResume {
  constructor(private readonly deps: InterventionRunResumeDeps) {}

  async resumeRun(input: RunResumeRequest): Promise<RunResumeHandle> {
    const { runId, reason, key, actor } = input;
    const { support, dataSource } = this.deps;

    const run = await this.deps.loadRun(runId);
    await support.assertNoDuplicate(key);

    const targets = await this.loadRunBlockedNodes(runId);
    if (run.state !== "paused") {
      if (targets.length > 0) {
        const bindings = await this.loadBindings(targets);
        await this.authorizeRun(actor, targets, bindings);
      }
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        runId,
        runState: run.state,
        reason: "resume_not_paused",
      });
    }
    if (targets.length === 0) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        runId,
        runState: run.state,
        reason: "resume_no_blocked_nodes",
      });
    }
    assertRunOperationLimits(targets, "run_resume_too_large");
    const bindings = await this.loadBindings(targets);
    await this.authorizeRun(actor, targets, bindings);
    await this.assertResumeBudgets(targets);

    const rotatedLeases: Array<{
      nodeRunId: string;
      lease: { leaseId: string; token: string } | null;
    }> = [];
    try {
      const recorded = await dataSource.transaction(async (manager) => {
        // 锁序：**先节点后 run**，与 pause / pauseRun / cancel / cancelRun /
        // 节点级 resume 一致（那些路径都是 节点行 → run 行）。
        //
        // 反过来的「先 run 后节点」会构成 AB/BA 锁序反转：本事务持 run 行去等
        // 节点行，而并发的 pause 持节点行去等 run 行 —— PG 只能报 40P01。
        // 这一点已由 test/orchestration-lock-order 的行锁门控用例钉住。
        //
        // 赢家判定不依赖 run 行锁：节点条件写（`AND state='blocked'`）本身就是
        // 互斥点，并发不同键的输家在这里 0 行退出、且发生在任何租约轮转之前；
        // 赢家在轮转之后若 run 条件写或审计写入失败，catch 统一补偿已轮转租约。
        const resumedNodeRunIds: string[] = [];
        for (const node of targets) {
          const resumedRows = rowsOf<{ id: string }>(
            await manager.query(RESUME_NODE_SQL, [node.id]),
          );
          if (resumedRows.length === 0) {
            throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
              nodeRunId: node.id,
              runId,
              state: node.state,
              runState: run.state,
              reason: "resume_not_paused",
            });
          }
          resumedNodeRunIds.push(node.id);
        }
        for (const node of targets) {
          const lease = await this.deps.rotateLease(
            node.id,
            input.expectedFencingToken,
          );
          rotatedLeases.push({ nodeRunId: node.id, lease });
        }
        const runRows = rowsOf<{ id: string }>(
          await manager.query(RESUME_RUN_SQL, [runId]),
        );
        if (runRows.length === 0) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            runId,
            runState: run.state,
            reason: "resume_not_paused",
          });
        }
        const plans = new Map<
          string,
          { resumed: string[]; skipped: string[] }
        >();
        for (const node of targets) {
          plans.set(
            node.id,
            await this.deps.planResumeBranches(manager, runId, node),
          );
        }
        const branches = mergeResumeBranches([...plans.values()]);
        const runRecord = await support.recordRunIntervention({
          manager,
          action: "resume",
          run,
          key,
          reason,
          actor,
          beforeState: run.state,
          afterState: "running",
          extra: {
            resumedNodeRunIds,
            nodeCount: targets.length,
            fencingRotated: rotatedLeases.some((entry) => entry.lease !== null),
          },
        });
        const resumedNodes: RunResumeNodeHandle[] = [];
        const handles: InterventionHandle[] = [];
        for (const node of targets) {
          const rotated =
            rotatedLeases.find((entry) => entry.nodeRunId === node.id)?.lease ??
            null;
          const plan = plans.get(node.id) ?? { resumed: [], skipped: [] };
          const derivedKey = nodeResumeIdempotencyKey(key, node.id);
          const record = await support.recordIntervention({
            manager,
            action: "resume",
            run,
            nodeRun: node,
            key: derivedKey,
            reason,
            actor,
            beforeState: node.state,
            afterState: "queued",
            toEmployeeId: null,
            binding: bindings.get(node.id) ?? null,
            extra: {
              fencingRotated: rotated !== null,
              resumedBranches: plan.resumed,
              skippedBranches: plan.skipped,
              budgetAllocationId: node.budget_allocation_id,
              runResumeIdempotencyKey: key,
              runResumeInterventionId: runRecord.handle.id,
            },
          });
          handles.push(record.handle);
          resumedNodes.push({
            nodeRunId: node.id,
            nodeId: node.node_id,
            interventionId: record.handle.id,
            spanId: record.handle.spanId,
            idempotencyKey: derivedKey,
            beforeState: node.state,
            afterState: "queued",
            attempt: Number(node.attempt),
            fencingToken: rotated?.token ?? null,
            fencingRotated: rotated !== null,
            budgetAllocationId: node.budget_allocation_id,
            branches: plan,
          });
        }
        return {
          runHandle: runRecord.handle,
          resumedNodeRunIds,
          resumedNodes,
          branches,
          firstHandle: handles[0],
        };
      });
      const first = recorded.firstHandle;
      const firstNode = recorded.resumedNodes[0];
      return {
        id: recorded.runHandle.id,
        runId,
        nodeRunId: null,
        action: "resume",
        beforeState: first?.beforeState ?? "blocked",
        afterState: first?.afterState ?? "queued",
        actorUserId: actor.userId,
        actorEmployeeId: actor.employeeId ?? null,
        fromEmployeeId: first?.fromEmployeeId ?? null,
        toEmployeeId: null,
        reason,
        idempotencyKey: key,
        spanId: recorded.runHandle.spanId,
        fencingToken: firstNode?.fencingToken ?? null,
        attempt: firstNode?.attempt ?? 0,
        idempotent: false,
        branches: recorded.branches,
        resumedNodeRunIds: recorded.resumedNodeRunIds,
        resumedNodes: recorded.resumedNodes,
        runBeforeState: run.state,
        runAfterState: "running",
      };
    } catch (err) {
      await this.compensateResumeLeases(rotatedLeases);
      try {
        await support.assertNoDuplicate(key);
      } catch (duplicateErr) {
        throw duplicateErr;
      }
      throw err;
    }
  }

  /** run 下全部 blocked 节点（多探一行判超限）：run 级批量 resume 的目标集合。 */
  private async loadRunBlockedNodes(runId: string): Promise<NodeRunRow[]> {
    return rowsOf<NodeRunRow>(
      await this.deps.dataSource.query(SELECT_RUN_BLOCKED_NODES_SQL, [
        runId,
        RUN_OPERATION_MAX_NODES + 1,
      ]),
    );
  }

  /** 批量授权与逐节点审计共用的 binding 读取（按 node_id 去重）。 */
  private async loadBindings(
    nodes: NodeRunRow[],
  ): Promise<Map<string, BindingRow | null>> {
    const byNodeId = new Map<string, BindingRow | null>();
    const result = new Map<string, BindingRow | null>();
    for (const node of nodes) {
      if (!byNodeId.has(node.node_id)) {
        byNodeId.set(node.node_id, await this.deps.loadBinding(node.node_id));
      }
      result.set(node.id, byNodeId.get(node.node_id) ?? null);
    }
    return result;
  }

  /** run 级授权：逐节点复用节点级 resume 的 owner / manager / ADMIN 判据。 */
  private async authorizeRun(
    actor: InterventionActor,
    nodes: NodeRunRow[],
    bindings: Map<string, BindingRow | null>,
  ): Promise<void> {
    if (actor.role.toLowerCase() === "admin") return;
    for (const node of nodes) {
      await this.deps.support.authorize(
        "resume",
        actor,
        node,
        bindings.get(node.id) ?? null,
      );
    }
  }

  /** 批量 resume 的预算预留复核：任一节点缺 reserved>0 即 fail-closed（事务前）。 */
  private async assertResumeBudgets(nodes: NodeRunRow[]): Promise<void> {
    const checked = new Map<string, boolean>();
    for (const node of nodes) {
      const allocationId = node.budget_allocation_id;
      if (!allocationId) continue;
      if (!checked.has(allocationId)) {
        const reserved = rowsOf<{ id: string }>(
          await this.deps.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [
            allocationId,
          ]),
        );
        checked.set(allocationId, reserved.length > 0);
      }
      if (!checked.get(allocationId)) {
        throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
          nodeRunId: node.id,
          budgetAllocationId: allocationId,
        });
      }
    }
  }

  /**
   * 批量 resume 失败后的租约补偿：只归还仍处于 `blocked` 的节点租约；已被并发
   * 成功者恢复为 `queued` 的节点保留其赢家租约（否则会把赢家的句柄删掉）。
   */
  private async compensateResumeLeases(
    rotated: Array<{
      nodeRunId: string;
      lease: { leaseId: string; token: string } | null;
    }>,
  ): Promise<void> {
    for (const entry of rotated) {
      if (!entry.lease) continue;
      try {
        const row = this.deps.support.one<{ state: string }>(
          await this.deps.dataSource.query(SELECT_NODE_STATE_SQL, [
            entry.nodeRunId,
          ]),
        );
        if (row && row.state !== "blocked") continue;
        await this.deps.leases.release(entry.lease.leaseId, entry.lease.token);
      } catch {
        // 补偿失败不覆盖原始异常；租约会在 TTL 后自然失效。
      }
    }
  }
}
