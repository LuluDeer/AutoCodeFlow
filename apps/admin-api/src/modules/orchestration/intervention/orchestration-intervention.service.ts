import { Injectable } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { EmployeeBudgetService } from "../../employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import {
  afterMinutes,
  isUuid,
  requireText,
  requireUuid,
  rowsOf,
  tokenOf,
} from "../join/orchestration-shared.util";
import {
  type InterventionActor,
  type InterventionHandle,
  type InterventionInput,
  type RunInterventionHandle,
  type RunInterventionInput,
  type RunResumeHandle,
  type RunResumeInput,
} from "./dto/intervention.dto";
import {
  CANCEL_NODE_SQL,
  CANCEL_RUN_SQL,
  CANCEL_SUBTREE_MAX_DEPTH,
  CANCEL_SUBTREE_MAX_NODES,
  NODE_DISPATCHED_STATES,
  NODE_TERMINAL_STATES,
  PAUSE_RUN_NODES_SQL,
  RESUME_NODE_SQL,
  RESUME_RUN_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_CHILD_TREE_SQL,
  SELECT_OUTGOING_EDGE_SQL,
  SELECT_PAUSED_NODE_SQL,
  SELECT_RUN_LIVE_NODES_SQL,
  SELECT_RUN_NODES_SQL,
  edgeConditionMatches,
  type BranchRow,
  type EdgeRow,
  type NodeStateRow,
} from "./intervention-branch.util";
import {
  RUN_OPERATION_MAX_NODES,
  assertCancelSubtreeLimits,
  assertRunOperationLimits,
} from "./intervention-reclaim.util";
import {
  LEASE_TTL_SECONDS,
  SELECT_BINDING_SQL,
  SELECT_EMPLOYEE_SQL,
  SELECT_FIRST_NODE_SQL,
  SELECT_LEASE_SQL,
  SELECT_NODE_RUN_SQL,
  SELECT_RUN_SQL,
  SLA_MS,
  UPDATE_PAUSE_SQL,
  UPDATE_REASSIGN_SQL,
  UPDATE_RETRY_SQL,
  UPDATE_RUN_PAUSE_SQL,
  UPDATE_TAKEOVER_SQL,
  type BindingRow,
  type NodeRunRow,
  type RunRow,
} from "./intervention-sql.util";
import { InterventionRunResume } from "./intervention-run-resume";
import { InterventionSupport } from "./intervention-support";

/**
 * ADR-053 · pause/resume/retry/reassign/takeover/cancel 的授权、fencing、
 * 审计四元组的唯一写入面。
 *
 * 本类只保留**动作语义**（谁能做、什么状态可做、前后状态是什么）；可复用的
 * 原子步骤（干预行 + span、租约/预算补偿释放、三档授权判据）在
 * `InterventionSupport`，SQL 常量在 `intervention-sql.util.ts` 与本目录两个
 * `*.util.ts` 里——同一套 SQL 只有一份，节点级与整 run 级动作共用它。
 */
@Injectable()
export class OrchestrationInterventionService {
  private readonly support: InterventionSupport;
  private readonly runResume: InterventionRunResume;

  constructor(
    private readonly dataSource: DataSource,
    private readonly leases: EmployeeLeaseService,
    private readonly budget: EmployeeBudgetService,
  ) {
    this.support = new InterventionSupport(dataSource, leases, budget);
    this.runResume = new InterventionRunResume({
      dataSource,
      support: this.support,
      leases,
      loadRun: (runId) => this.loadRun(runId),
      loadBinding: (nodeId) => this.loadBinding(nodeId),
      rotateLease: (nodeRunId, expectedToken) =>
        this.rotateLease(nodeRunId, expectedToken),
      planResumeBranches: (manager, runId, nodeRun) =>
        this.planResumeBranches(manager, runId, nodeRun),
    });
  }

  /**
   * 节点级 pause：精确把**该**节点置 `blocked`、run 置 `paused`，并释放该节点
   * 持有的 active 租约（ADR-053：暂停即 fencing 旧 holder）。
   *
   * 顺序是刻意的：租约先放、`blocked` 后写。span 里要记录**真的被删掉**的 lease
   * 行 id，而 `EmployeeLeaseService.release` 自带事务、不能并入本事务；先放只会
   * 让旧 holder 更早被拒写（下一拍写入即 409 FENCED）。
   *
   * 幂等：节点已是 `blocked` 时条件写仍命中（`blocked` 非终态），before=after 的
   * 干预行如实记录；节点已终态则 0 行 ⇒ 409 ORCH_NODE_NOT_RUNNABLE。
   */
  async pause(input: InterventionInput): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadNodeRun(
      input?.runId,
      requireUuid(input?.nodeRunId, "nodeRunId"),
    );
    const run = await this.loadRun(nodeRun.run_id);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);
    await this.support.authorize("pause", actor, nodeRun, binding);

    const releasedLeaseIds = await this.support.releaseNodeLeases(nodeRun.id);
    const afterState = "blocked";
    try {
      const record = await this.dataSource.transaction(async (manager) => {
        const rows = rowsOf<{ id: string }>(
          await manager.query(UPDATE_PAUSE_SQL, [
            nodeRun.id,
            afterMinutes(SLA_MS),
          ]),
        );
        if (rows.length === 0) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            nodeRunId: nodeRun.id,
            state: nodeRun.state,
            afterState,
          });
        }
        await manager.query(UPDATE_RUN_PAUSE_SQL, [run.id]);
        return this.support.recordIntervention({
          manager,
          action: "pause",
          run,
          nodeRun,
          key,
          reason,
          actor,
          beforeState: nodeRun.state,
          afterState,
          toEmployeeId: null,
          binding,
          extra: { releasedLeaseIds, fencingRotated: false },
        });
      });
      return {
        ...record.handle,
        releasedLeaseIds,
        pausedNodeRunIds: [nodeRun.id],
      };
    } catch (err) {
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }
  }

  /**
   * run 级 pause：暂停该 run 下**全部**在途节点（非终态），run 置 `paused`。
   *
   * 旧实现按 `dedupe_key` 只取第一个节点，多分支 run 于是「显示已暂停、其余分支
   * 照旧派发继续花钱」——这正是本切片要修的缺陷。现在一次条件写覆盖全部在途
   * 节点并返回 `pausedNodeRunIds`，调用方可以逐个核对。
   *
   * 幂等：已 `blocked` 的节点不重复写（不再反复延长 SLA），重复暂停返回空数组；
   * 终态 run 409（没有任何节点可暂停，不能靠一次 200 让人以为停住了）。
   */
  async pauseRun(input: RunInterventionInput): Promise<RunInterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);
    const runId = requireUuid(input?.runId, "runId");

    const run = await this.loadRun(runId);
    await this.support.assertNoDuplicate(key);

    const targets = await this.loadRunLiveNodes(runId);
    if ((NODE_TERMINAL_STATES as readonly string[]).includes(run.state)) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        runId,
        runState: run.state,
        reason: "run_not_pausable",
      });
    }
    assertRunOperationLimits(targets, "run_pause_too_large");
    await this.authorizeRun("pause", actor, targets);

    const releasedLeaseIds: string[] = [];
    for (const node of targets) {
      releasedLeaseIds.push(...(await this.support.releaseNodeLeases(node.id)));
    }
    const afterState = "paused";
    try {
      const recorded = await this.dataSource.transaction(async (manager) => {
        const pausedNodeRunIds = rowsOf<{ id: string }>(
          await manager.query(PAUSE_RUN_NODES_SQL, [
            runId,
            afterMinutes(SLA_MS),
          ]),
        ).map((row) => String(row.id));
        const runRows = rowsOf<{ id: string }>(
          await manager.query(UPDATE_RUN_PAUSE_SQL, [runId]),
        );
        if (runRows.length === 0) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            runId,
            runState: run.state,
            reason: "run_not_pausable",
          });
        }
        const record = await this.support.recordRunIntervention({
          manager,
          action: "pause",
          run,
          key,
          reason,
          actor,
          beforeState: run.state,
          afterState,
          extra: { pausedNodeRunIds, releasedLeaseIds, fencingRotated: false },
          idempotent: pausedNodeRunIds.length === 0,
        });
        return { handle: record.handle, pausedNodeRunIds };
      });
      return {
        ...recorded.handle,
        pausedNodeRunIds: recorded.pausedNodeRunIds,
        releasedLeaseIds,
      };
    } catch (err) {
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }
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
   * 「重置任意节点」的万能口子）；放回前**重取租约**并核对预算预留仍在位，否则
   * queued 行会卡成「有状态无租约」的半态（dispatch 的 claim 只认 created，
   * start 又要求 active lease）。
   *
   * token 口径：只有当该节点**仍有未过期租约**时才要求 `expectedFencingToken`
   * 匹配（那说明还有在途 holder，不能让它的写入被默认放行）；pause 已经释放过
   * 租约的节点没有 active 租约，人工 resume 因此**不需要**知道旧 token——这正是
   * 「暂停后点继续默认 409」那个缺陷的修法。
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
    const run = await this.loadRun(runId);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);
    await this.support.authorize("resume", actor, nodeRun, binding);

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
        const record = await this.support.recordIntervention({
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
          resumedNodeRunIds: [nodeRun.id],
        };
      });
    } catch (err) {
      await this.compensateLease(rotated, err);
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }
  }

  /**
   * run 级批量 resume：委托 `InterventionRunResume`（一次恢复该 run 下全部
   * blocked 节点；run 级 + 逐节点双粒度审计；失败补偿已轮转租约）。
   */
  async resumeRun(input: RunResumeInput): Promise<RunResumeHandle> {
    return this.runResume.resumeRun({
      runId: requireUuid(input?.runId, "runId"),
      reason: requireText(input?.reason, "reason"),
      key: requireText(input?.idempotencyKey, "idempotencyKey"),
      actor: this.requireActor(input?.actor),
      expectedFencingToken: input?.expectedFencingToken,
    });
  }

  /**
   * cancel：取消节点及其 fork 子树，并释放每层的未用预算预留。
   *
   * 授权 owner/manager/ADMIN；目标节点有 active 租约时旧 holder 必须给出匹配
   * token（否则 409 FENCED，旧持有者的在途写入不能因为「有人点了取消」被默认
   * 放行）。已是 `cancelled` 的节点按幂等处理：不重复释放预算/租约，只补一条
   * before=after 的审计行（不能因为重复点击再退一次钱）。
   */
  async cancel(input: InterventionInput): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadNodeRun(input?.runId, input?.nodeRunId);
    const run = await this.loadRun(nodeRun.run_id);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);
    await this.support.authorize("cancel", actor, nodeRun, binding);

    await this.assertActiveLeaseToken(nodeRun.id, input?.expectedFencingToken);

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
            ...(await this.support.cancelAgentRuns(manager, nodeRun.id)),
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
                ...(await this.support.cancelAgentRuns(manager, branch.id)),
              );
            }
          }
        }
        return this.support.recordIntervention({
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
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }

    const released = alreadyCancelled
      ? { releasedRu: [], releasedLeaseIds: [] }
      : await this.support.releaseSubtree([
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

  /**
   * 整 run 回收：该 run 下所有非终态节点逐条复用节点级 cancel 的三件事——条件写
   * `cancelled`、同事务把 `agent_run` 置 cancelled、事务后释放租约与预算切片——
   * 再把 run 置 `cancelled` + `finished_at`，并对无在途 holder 的 run-scope
   * allocation 归零（`releaseSubtree` 的最后一步）。
   *
   * **fencing 取舍（明确写下）**：run 级回收是运维动作，调用方不持有任何单个节点的
   * lease handle，因此**不要求** `expectedFencingToken`；但也**没有绕过**租约校验——
   * 释放一律用「该租约行自己的 token」（不是调用方猜的值），释放后旧 holder 的下一次
   * fenced 写（checkpoint 提交 / renew）会因「无 active 租约行」被 409 拒绝，
   * 所以旧持有者并不会因为一次 run 取消而获得多写一次的机会。真被释放的 lease 行 id
   * 全部进 `releasedLeaseIds` 如实返回，不静默丢弃。
   *
   * 幂等：run 已是终态时零改写、只补一条干预行（不能因为重复点击再退一次钱）；
   * 节点数超上限（500）在任何写与任何租约释放之前 409，保证「不半回收」。
   */
  async cancelRun(input: RunInterventionInput): Promise<RunInterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);
    const runId = requireUuid(input?.runId, "runId");

    const run = await this.loadRun(runId);
    await this.support.assertNoDuplicate(key);

    const targets = await this.loadRunLiveNodes(runId);
    assertRunOperationLimits(targets, "run_cancel_too_large");

    if ((NODE_TERMINAL_STATES as readonly string[]).includes(run.state)) {
      // 没有任何在途节点可作授权锚点时，只允许 ADMIN 补审计行（否则任意登录用户
      // 都能往别人的 run 上写干预行）。
      if (targets.length === 0 && actor.role.toLowerCase() !== "admin") {
        throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED, {
          runId,
          userId: actor.userId,
        });
      }
      await this.authorizeRun("cancel", actor, targets);
      const recorded = await this.dataSource.transaction(async (manager) =>
        this.support.recordRunIntervention({
          manager,
          action: "cancel",
          run,
          key,
          reason,
          actor,
          beforeState: run.state,
          afterState: run.state,
          extra: {
            cancelledNodeRunIds: [],
            cancelledAgentRuns: [],
            nodeCount: targets.length,
            idempotentRunCancel: true,
          },
          idempotent: true,
        }),
      );
      return { ...recorded.handle, idempotentRunCancel: true };
    }

    await this.authorizeRun("cancel", actor, targets);

    let recorded: {
      handle: RunInterventionHandle;
      cancelledNodeRunIds: string[];
      cancelledAgentRuns: string[];
    };
    try {
      recorded = await this.dataSource.transaction(async (manager) => {
        const cancelledNodeRunIds: string[] = [];
        const cancelledAgentRuns: string[] = [];
        for (const node of targets) {
          const rows = rowsOf<{ id: string }>(
            await manager.query(CANCEL_NODE_SQL, [node.id]),
          );
          if (rows.length === 0) continue;
          cancelledNodeRunIds.push(node.id);
          cancelledAgentRuns.push(
            ...(await this.support.cancelAgentRuns(manager, node.id)),
          );
        }
        const runRows = rowsOf<{ id: string }>(
          await manager.query(CANCEL_RUN_SQL, [runId]),
        );
        if (runRows.length === 0) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            runId,
            runState: run.state,
            reason: "run_not_cancellable",
          });
        }
        const record = await this.support.recordRunIntervention({
          manager,
          action: "cancel",
          run,
          key,
          reason,
          actor,
          beforeState: run.state,
          afterState: "cancelled",
          extra: {
            cancelledNodeRunIds,
            cancelledAgentRuns,
            nodeCount: targets.length,
          },
        });
        return {
          handle: record.handle,
          cancelledNodeRunIds,
          cancelledAgentRuns,
        };
      });
    } catch (err) {
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }

    const released = await this.support.releaseSubtree(
      targets.map((node) => ({
        row: node,
        cancelled: recorded.cancelledNodeRunIds.includes(node.id),
      })),
    );
    return {
      ...recorded.handle,
      cancelledNodeRunIds: recorded.cancelledNodeRunIds,
      cancelledAgentRuns: recorded.cancelledAgentRuns,
      releasedRu: released.releasedRu,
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

  /** run 下全部在途节点：多探一行用于「先探测、后写」的超限判定。 */
  private async loadRunLiveNodes(runId: string): Promise<NodeRunRow[]> {
    return rowsOf<NodeRunRow>(
      await this.dataSource.query(SELECT_RUN_LIVE_NODES_SQL, [
        runId,
        RUN_OPERATION_MAX_NODES + 1,
      ]),
    );
  }

  /**
   * run 级授权的 fail-closed 口径：逐个在途节点复用节点级判据（owner / manager /
   * ADMIN），任何一个不通过就整次拒绝——「点一次 run 暂停/取消」不该顺手改掉别人
   * 管的节点，也不该出现「停一半」的结果。
   */
  private async authorizeRun(
    action: "pause" | "cancel",
    actor: InterventionActor,
    nodes: NodeRunRow[],
  ): Promise<void> {
    if (actor.role.toLowerCase() === "admin") return;
    for (const node of nodes) {
      await this.support.authorize(action, actor, node, null);
    }
  }

  /**
   * 目标节点仍有 **active**（未过期）租约时，调用方必须给出匹配 token。
   *
   * 已过期/已释放的租约不构成「在途 holder」，此时不要求 token —— 否则
   * 「cancel 一个已经没有持有者的节点」会永远 409，而它没有任何需要保护的写入。
   */
  private async assertActiveLeaseToken(
    nodeRunId: string,
    expectedToken: unknown,
  ): Promise<void> {
    const resourceKey = `node:${nodeRunId}`;
    const lease = this.support.one<{
      id: string;
      fencing_token: string | number;
      expires_at?: string | Date | null;
    }>(await this.dataSource.query(SELECT_LEASE_SQL, [resourceKey]));
    if (!lease) return;
    const expiresAt = new Date(String(lease.expires_at ?? ""));
    if (
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()
    ) {
      return;
    }
    const expected = tokenOf(expectedToken);
    const current = tokenOf(lease.fencing_token);
    if (expected === null || current === null || expected !== current) {
      throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
        leaseId: lease.id,
        resourceKey,
      });
    }
  }

  private async apply(
    input: InterventionInput,
    action: "retry" | "reassign" | "takeover",
  ): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadNodeRun(input?.runId, input?.nodeRunId);
    const run = await this.loadRun(nodeRun.run_id);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);

    await this.support.authorize(action, actor, nodeRun, binding);
    if (action === "reassign") {
      await this.assertNoEscalation(actor, input?.toEmployeeId);
    }

    const rotated = await this.rotateLease(
      nodeRun.id,
      input?.expectedFencingToken,
    );
    const afterState =
      action === "retry" || action === "reassign" ? "created" : "taken_over";

    try {
      return await this.dataSource.transaction(async (manager) => {
        await this.writeState(manager, action, nodeRun, input, afterState);
        const record = await this.support.recordIntervention({
          manager,
          action,
          run,
          nodeRun,
          key,
          reason,
          actor,
          beforeState: nodeRun.state,
          afterState,
          toEmployeeId:
            action === "reassign"
              ? requireUuid(input?.toEmployeeId, "toEmployeeId")
              : action === "takeover"
                ? (actor.employeeId ?? null)
                : null,
          binding,
          extra: { fencingRotated: rotated !== null },
        });
        return {
          ...record.handle,
          fencingToken: rotated?.token ?? null,
          attempt: Number(nodeRun.attempt) + 1,
        };
      });
    } catch (err) {
      await this.compensateLease(rotated, err);
      await this.support.raiseRacedDuplicate(key, err);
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

  private async loadRun(runId: string): Promise<RunRow> {
    const run = this.support.one<RunRow>(
      await this.dataSource.query(SELECT_RUN_SQL, [runId]),
    );
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }
    return run;
  }

  private async loadBinding(nodeId: string): Promise<BindingRow | null> {
    return this.support.one<BindingRow>(
      await this.dataSource.query(SELECT_BINDING_SQL, [nodeId]),
    );
  }

  private async loadNodeRun(
    runId: string | undefined,
    nodeRunId?: string,
  ): Promise<NodeRunRow> {
    const row = nodeRunId
      ? this.support.one<NodeRunRow>(
          await this.dataSource.query(SELECT_NODE_RUN_SQL, [
            requireUuid(nodeRunId, "nodeRunId"),
          ]),
        )
      : this.support.one<NodeRunRow>(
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
    const row = this.support.one<NodeRunRow>(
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

  /** 事务失败后归还刚换发的租约；幂等竞态不归还（另一条同键请求可能正持有它）。 */
  private async compensateLease(
    rotated: { leaseId: string; token: string } | null,
    err: unknown,
  ): Promise<void> {
    if (!rotated) return;
    if ((err as { code?: unknown } | null)?.code === "23505") return;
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

  /**
   * 取/换发节点主租约。
   *
   * token 只对 **active**（未过期）租约强制：过期租约不再保护任何在途写入，
   * 此时直接 `acquire` 由 lease 服务换发新 token（旧 token 立即失效）。
   */
  private async rotateLease(
    nodeRunId: string,
    expectedToken: unknown,
  ): Promise<{ leaseId: string; token: string } | null> {
    const key = `node:${nodeRunId}`;
    const existing = this.support.one<{
      id: string;
      fencing_token: string | number;
      expires_at?: string | Date | null;
    }>(await this.dataSource.query(SELECT_LEASE_SQL, [key]));
    if (existing) {
      const expiresAt = new Date(String(existing.expires_at ?? ""));
      const active =
        Number.isFinite(expiresAt.getTime()) &&
        expiresAt.getTime() > Date.now();
      if (active) {
        const expected = tokenOf(expectedToken);
        const current = tokenOf(existing.fencing_token);
        if (expected === null || current === null || expected !== current) {
          throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
            leaseId: existing.id,
            resourceKey: key,
          });
        }
      }
      try {
        await this.leases.release(existing.id, existing.fencing_token);
      } catch {
        // 已过期/已被并发释放：交给下面的 acquire 收敛。
      }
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
    action: "retry" | "reassign" | "takeover",
    nodeRun: NodeRunRow,
    input: InterventionInput,
    afterState: string,
  ): Promise<void> {
    let rows: unknown;
    if (action === "retry") {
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
}
