// ALLOW: P4-E 升级待处置（disposeEscalation/listPendingEscalations）与计划任务并行改同一服务，新增约 200 非注释行；拆分需先抽干预动作矩阵，属独立重构任务，本轮只登记理由（2026-12-15 实测 1233 非注释行）。
import { Injectable, Inject, Optional } from "@nestjs/common";
import { DataSource, EntityManager } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import {
  afterMinutes,
  isUuid,
  requireText,
  requireUuid,
  rowsOf,
  tokenOf,
} from "../join/orchestration-shared.util";
import { lockOrchestrationRun } from "../run-state.util";
import {
  type InterventionActor,
  type InterventionHandle,
  type InterventionInput,
  type RetryHandleFacts,
  type RunInterventionHandle,
  type RunInterventionInput,
  type RunResumeHandle,
  type RunResumeInput,
} from "./dto/intervention.dto";
import type {
  EscalationDispositionHandle,
  EscalationDispositionInput,
  EscalationPendingPageDto,
  EscalationPendingQueryDto,
} from "./dto/intervention-escalation.dto";
import {
  ESCALATED_STATE,
  ESCALATION_DISPOSED_EVENT,
  ESCALATION_DISPOSITION_AFTER_STATE,
  RESUME_ESCALATED_NODE_SQL,
  RESUME_REQUIRED_RUN_STATES,
  SELECT_PENDING_ESCALATIONS_SQL,
  SELECT_PENDING_ESCALATIONS_KEYSET_SQL,
  COUNT_PENDING_ESCALATIONS_SQL,
  breachedAtOf,
  escalatedForMsOf,
  isEscalationDispositionAction,
  isoTimestampOrNull,
  toEscalationPendingItem,
  type EscalationPendingRow,
} from "./intervention-escalation.util";
import {
  decodeCompositeCursor,
  encodeCompositeCursor,
} from "../../../common/utils/keyset-cursor.util";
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
  CLEAR_GRAPH_END_SQL,
  LEASE_TTL_SECONDS,
  REOPEN_FAILED_RUN_SQL,
  SELECT_BINDING_SQL,
  SELECT_EMPLOYEE_SQL,
  SELECT_FIRST_NODE_SQL,
  SELECT_LEASE_SQL,
  SELECT_HUMAN_RETRY_COUNT_SQL,
  SELECT_NODE_MAX_ATTEMPTS_SQL,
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
import {
  RETRY_RATIONALE_MIN_LENGTH,
  type RetryPlan,
  resolveRetryPlan,
} from "./retry-attempt.util";
import {
  gateCancelFacts,
  gateCancelRationale,
  gatePauseFacts,
  gateResumeDeadline,
  gateResumeFacts,
  gateResumeSql,
  loadGateNodeRef,
  loadGateWaitFacts,
  renewGateTicket,
  supersedeGateTickets,
  supersedeRunGateTickets,
} from "./gate-intervention.util";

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
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort,
    @Optional()
    @Inject(AuditService)
    private readonly auditService?: AuditService,
  ) {
    this.support = new InterventionSupport(
      dataSource,
      leases,
      budget,
      auditService,
    );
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
   * 行 id，而租约端口 `release` 自带事务、不能并入本事务；先放只会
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

    // 闸门节点（human_approval / wait_event）的等待事实**必须原样留下**：审批单
    // 仍是 proposed、等待检查点不删不改，resume 才能把它们重新变成可处置的。
    // 这里只读一次快照写进 span，作为「暂停时确实还有待处置事实」的可核对证据。
    const gate = await loadGateNodeRef(this.dataSource, nodeRun.id);
    const gateWait = gate
      ? await loadGateWaitFacts(this.dataSource, {
          nodeRunId: nodeRun.id,
          attempt: Number(nodeRun.attempt),
        })
      : null;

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
          extra: {
            releasedLeaseIds,
            fencingRotated: false,
            ...gatePauseFacts(gate, gateWait),
          },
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
    // 闸门节点恢复时要把「等待事实」一起续期（见 gate-intervention.util.ts 文件头）：
    // 通用 RESUME_NODE_SQL 会把 sla_at 置 NULL，而闸门重新派发不会重填它
    // （登记幂等早退），留下「running 但永不超时」的节点；审批单的 sla_at 也会在
    // 暂停窗口吃掉原期限后让 decide() 永远 409。两者都必须在这里续上。
    const gate = await loadGateNodeRef(this.dataSource, nodeRun.id);
    const deadline = gate ? gateResumeDeadline(gate) : null;
    const resumeSql = gate ? gateResumeSql("blocked") : RESUME_NODE_SQL;
    const resumeParams: unknown[] = gate
      ? [nodeRun.id, deadline?.at.toISOString()]
      : [nodeRun.id];

    try {
      return await this.dataSource.transaction(async (manager) => {
        const resumedRows = rowsOf<{ id: string }>(
          await manager.query(resumeSql, resumeParams),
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
        const renewed =
          gate && deadline
            ? {
                deadline,
                ticketIds: await renewGateTicket(manager, {
                  nodeRunId: nodeRun.id,
                  attempt: Number(nodeRun.attempt),
                  deadline: deadline.at,
                }),
              }
            : null;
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
            ...gateResumeFacts(gate, renewed),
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
    const supersededTickets: string[] = [];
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
        // 闸门节点的待处置审批单必须随节点一起收口，否则那张 proposed 单会永远挂在
        // 「待裁决」队列里。这份写**无条件执行**（含幂等重放）：历史遗留的挂单在同
        // 节点下一次取消时自愈，而已收口的单因谓词 status='proposed' 零命中。
        supersededTickets.push(
          ...(await supersedeGateTickets(manager, {
            nodeRunIds: [nodeRun.id, ...cancelledBranches],
            rationale: gateCancelRationale(reason, actor.userId),
          })),
        );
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
            ...gateCancelFacts(supersededTickets),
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
      // 幂等分支恰恰最需要收口历史挂单：run 早已终态，但闸门节点上可能还留着一张
      // proposed 审批单（旧路径取消时没有收口）。谓词 status='proposed' 保证零副作用。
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
            ...gateCancelFacts(
              await supersedeRunGateTickets(manager, {
                runId,
                rationale: gateCancelRationale(reason, actor.userId),
              }),
            ),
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
        // 节点锁在前，run 锁在后。等到 run 锁后另起一条查询，才能看到目标快照
        // 之后已提交的建行或重试。发现遗漏就整单回滚，交由调用方重新授权和取消。
        if (
          runRows.length === 0 ||
          rowsOf(await manager.query(SELECT_RUN_LIVE_NODES_SQL, [runId, 1]))
            .length > 0
        ) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            runId,
            runState: run.state,
            reason: "run_not_cancellable",
          });
        }
        // 同事务收口本 run 下所有已取消节点上的待处置闸门审批单（节点级 cancel 的
        // 同一件事，只是集合按 run 取）。
        const supersededTickets = await supersedeRunGateTickets(manager, {
          runId,
          rationale: gateCancelRationale(reason, actor.userId),
        });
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
            ...gateCancelFacts(supersededTickets),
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

    // 显式取消已由 CANCEL_RUN_SQL 赢得终态，补写 graph.end 不会重复计量。
    recordRuntime("autoflow_orchestration_run_terminal_total", {
      status: "cancelled",
    });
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

  /**
   * 升级处置：把停在 `escalated` 的节点收口成人能继续的世界。
   *
   * 三个动作都是**既有词表里的词**（词表闭集不可改，本批零迁移），语义映射写在
   * `intervention-escalation.util.ts` 文件头：takeover→taken_over（人接手）、
   * cancel→cancelled（强制收口）、resume→queued（判定安全后放回派发队列）。
   * 既没有「一键 escalated→succeeded」，也没有超时自动重试的旁路。
   *
   * 为什么单独一条写路径而不是复用 `cancel()`/`takeover()`：
   *   · 通用路径对 active 租约**强制**要求调用方给出持有者 token，而升级场景的
   *     前提就是「持有者沉默、现场没人知道那个 token」——照搬会让节点永远收不了口
   *     （这正是本切片要修的缺陷）；这里改成「用租约行自己的 token 释放」，
   *     与 `cancelRun` 已论证过的口径一致；
   *   · 通用路径的审计 extra 无法承载升级事实（sla_at / breachedAt / 已升级时长），
   *     而这三项是「留痕」要求的正文。
   *
   * 顺序是刻意的：全部校验（幂等键 / 授权 / 状态 / token）都在任何写之前，因此
   * 403 / 409 都是**零写入**；状态写与审计行同事务；租约释放与预算 release 在
   * 事务之后（它们各有自己的事务，见 `InterventionSupport` 的注释）。
   */
  async disposeEscalation(
    input: EscalationDispositionInput,
  ): Promise<EscalationDispositionHandle> {
    const action = input?.action;
    if (!isEscalationDispositionAction(action)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "action 必须是 takeover / cancel / resume 之一（既有动作词的子集）",
      });
    }
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);

    const nodeRun = await this.loadNodeRun(input?.runId, input?.nodeRunId);
    const run = await this.loadRun(nodeRun.run_id);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);
    await this.support.authorize(action, actor, nodeRun, binding);

    if (nodeRun.state !== ESCALATED_STATE) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: nodeRun.id,
        state: nodeRun.state,
        reason: "escalation_not_escalated",
      });
    }

    const now = new Date();
    const breachedAt = breachedAtOf(nodeRun.result);
    const escalatedForMs = escalatedForMsOf(
      nodeRun.result,
      nodeRun.sla_at,
      now,
    );

    if (action === "resume") {
      // 安全判据（util 文件头）：run 还必须可被派发，且预算预留仍在位。
      // 少了任何一条，放回 queued 只会得到「有状态无租约/无预算」的半态。
      if (!RESUME_REQUIRED_RUN_STATES.includes(run.state)) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId: nodeRun.id,
          runState: run.state,
          reason: "escalation_run_not_dispatchable",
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
    }

    await this.assertDispositionToken(nodeRun.id, input?.expectedFencingToken);
    const releasedLeaseIds = await this.support.releaseNodeLeases(nodeRun.id);
    await this.assertEscalatedLeaseReleased(nodeRun.id);

    let rotated: { leaseId: string; token: string } | null = null;
    const afterState = ESCALATION_DISPOSITION_AFTER_STATE[action];
    const tree =
      action === "cancel" ? await this.loadCancelTree(nodeRun.id) : [];
    const cancelledBranches: string[] = [];
    const cancelledAgentRuns: string[] = [];
    // 升级处置同样要照顾闸门的等待事实：cancel 收口审批单、resume 续期。理由与
    // resume() / cancel() 完全相同——RESUME_ESCALATED_NODE_SQL 也会把 sla_at 置
    // NULL，而对一个 escalated 的闸门来说 NULL 就是「以后再也不升级」。
    const escalatedGate = await loadGateNodeRef(this.dataSource, nodeRun.id);
    const escalatedDeadline = escalatedGate
      ? gateResumeDeadline(escalatedGate)
      : null;
    let cancelledRoot = false;

    let recorded: {
      handle: InterventionHandle;
      branches?: { resumed: string[]; skipped: string[] };
    };
    try {
      // resume 的租约**在事务外**取（lease 服务自带事务）；失败要能补偿。
      if (action === "resume") {
        rotated = await this.acquireDispositionLease(nodeRun.id);
      }
      recorded = await this.dataSource.transaction(async (manager) => {
        const moved = rowsOf<{ id: string }>(
          await manager.query(
            action === "takeover"
              ? UPDATE_TAKEOVER_SQL
              : action === "resume"
                ? escalatedGate
                  ? gateResumeSql("escalated")
                  : RESUME_ESCALATED_NODE_SQL
                : CANCEL_NODE_SQL,
            action === "resume" && escalatedGate
              ? [nodeRun.id, escalatedDeadline?.at.toISOString()]
              : [nodeRun.id],
          ),
        );
        if (moved.length === 0) {
          // 并发第二个处置在这里 0 行 ⇒ 409（只有一个处置能生效）。
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            nodeRunId: nodeRun.id,
            state: nodeRun.state,
            afterState,
            reason: "escalation_race_lost",
          });
        }
        if (action === "cancel") {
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
            if (rows.length === 0) continue;
            cancelledBranches.push(branch.id);
            cancelledAgentRuns.push(
              ...(await this.support.cancelAgentRuns(manager, branch.id)),
            );
          }
        }
        // cancel ⇒ 同事务收口本节点（及被连带取消的分支）上的待处置闸门审批单。
        const supersededTickets =
          action === "cancel"
            ? await supersedeGateTickets(manager, {
                nodeRunIds: [nodeRun.id, ...cancelledBranches],
                rationale: gateCancelRationale(reason, actor.userId),
              })
            : [];
        // resume ⇒ 与节点同事务续期待处置审批单（否则暂停/升级窗口一过就判不掉）。
        const renewedTickets =
          action === "resume" && escalatedGate && escalatedDeadline
            ? await renewGateTicket(manager, {
                nodeRunId: nodeRun.id,
                attempt: Number(nodeRun.attempt),
                deadline: escalatedDeadline.at,
              })
            : null;
        const branches =
          action === "resume"
            ? await this.planResumeBranches(manager, run.id, nodeRun)
            : undefined;
        const record = await this.support.recordIntervention({
          manager,
          action,
          run,
          nodeRun,
          key,
          reason,
          actor,
          beforeState: ESCALATED_STATE,
          afterState,
          toEmployeeId:
            action === "takeover" ? (actor.employeeId ?? null) : null,
          binding,
          disposition: true,
          extra: {
            event: ESCALATION_DISPOSED_EVENT,
            disposition: action,
            slaAt: isoTimestampOrNull(nodeRun.sla_at),
            breachedAt,
            escalatedForMs,
            releasedLeaseIds,
            fencingRotated: action === "resume",
            ...(branches
              ? {
                  resumedBranches: branches.resumed,
                  skippedBranches: branches.skipped,
                }
              : {}),
            ...(action === "cancel"
              ? {
                  subtreeSize: tree.length,
                  cancelledBranches,
                  cancelledAgentRuns,
                  ...gateCancelFacts(supersededTickets),
                }
              : {}),
            ...(action === "resume"
              ? gateResumeFacts(
                  escalatedGate,
                  renewedTickets && escalatedDeadline
                    ? { deadline: escalatedDeadline, ticketIds: renewedTickets }
                    : null,
                )
              : {}),
          },
        });
        return { handle: record.handle, branches };
      });
    } catch (err) {
      await this.compensateLease(rotated, err);
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }

    const released =
      action === "cancel"
        ? await this.support.releaseSubtree([
            { row: nodeRun, cancelled: cancelledRoot },
            ...tree.map((branch) => ({
              row: branch,
              cancelled: cancelledBranches.includes(branch.id),
            })),
          ])
        : { releasedRu: [], releasedLeaseIds: [] };

    // takeover：人接手后引擎不再派发，旁路释放本节点预留（ORCH-08）；失败由
    // sweep 按 taken_over 定向回收兜底，不撤销已提交的 takeover 事实。
    const takenOver =
      action === "takeover"
        ? await this.support.releaseTakenOverReservation(nodeRun)
        : { releasedRu: [] as string[], budgetOp: null as "release" | null };

    return {
      ...recorded.handle,
      action,
      breachedAt,
      escalatedForMs,
      slaAt: isoTimestampOrNull(nodeRun.sla_at),
      fencingToken: rotated?.token ?? null,
      // 升级节点自身那条租约一定被强制释放过：三个动作都如实回报（不只是 cancel）。
      releasedLeaseIds: [...releasedLeaseIds, ...released.releasedLeaseIds],
      releasedRu: [...released.releasedRu, ...takenOver.releasedRu],
      budgetOp: takenOver.budgetOp,
      ...(recorded.branches
        ? {
            branches: recorded.branches,
            resumedNodeRunIds: [nodeRun.id],
          }
        : {}),
      ...(action === "cancel"
        ? {
            cancelledBranches,
            cancelledAgentRuns,
          }
        : {}),
    };
  }

  /**
   * 升级待处置视图：`escalated` 节点列表 + 总数（同谓词），带 `sla_at` 与已升级时长。
   *
   * 「被看见」的最小实现：值班人不需要先猜哪个 run 有问题，一次查询就能拿到
   * 「还有哪些节点在等人、等了多久」。计数与列表共用同一份 WHERE（两个常量同源），
   * 避免「计数说有 3 条、列表只给 2 条」。
   *
   * 分页（DATA-02 / S2-4，口径同 audit / task 域 keyset 端点）：
   *   · 不带 `cursor` → 既有 OFFSET 分支，响应键集合与之前逐字节一致（不出现
   *     `nextCursor`）；
   *   · 带 `cursor`（含空串 = keyset 起点）→ 元组游标分支 `(sla_at, id) > (游标行)`，
   *     深翻页不再随 OFFSET 线性退化；多取一行判 hasMore，响应追加 `nextCursor`
   *     （null = 末页）。非法游标 400（VALIDATION_FAILED），不静默退回第一页。
   *
   * 只读：不写任何行、不改状态、不发通知 —— 这个端点不是「自动重试」的入口。
   */
  async listPendingEscalations(
    query: EscalationPendingQueryDto,
    now: Date = new Date(),
  ): Promise<EscalationPendingPageDto> {
    const pageSize = clampInt(query?.pageSize, 20, 1, 100);
    const runId = query?.runId ? requireUuid(query.runId, "runId") : null;

    // 游标先解码：非法游标 400 在任何 SQL 之前抛出（与 audit / task 端点同口径），
    // 不会先跑一遍 count 再失败。`undefined` = OFFSET 分支；`null` = keyset 起点；
    // 复合游标 = 续页。
    const cursor =
      query?.cursor === undefined
        ? undefined
        : query.cursor === ""
          ? null
          : decodeCompositeCursor(query.cursor);

    // total 必须在加游标谓词之前取（COUNT SQL 本身不带游标条件）：它量纲是真实总数，
    // 不是「剩余条数」。口径同 audit.service.findAllByKeyset 的注释。
    const totalRow = this.support.one<{ total: number | string }>(
      await this.dataSource.query(COUNT_PENDING_ESCALATIONS_SQL, [runId]),
    );
    const total = Number(totalRow?.total ?? 0);

    // OFFSET 分支：契约逐字节不变（响应里没有 nextCursor 键）。
    if (cursor === undefined) {
      const page = clampInt(query?.page, 1, 1, 100);
      const rows = rowsOf<EscalationPendingRow>(
        await this.dataSource.query(SELECT_PENDING_ESCALATIONS_SQL, [
          runId,
          pageSize,
          (page - 1) * pageSize,
        ]),
      );
      return {
        data: rows.map((row) => toEscalationPendingItem(row, now)),
        total,
        page,
        pageSize,
      };
    }

    // keyset 分支：空串 = 起点；非空必须是合法游标（解码器内部抛 400，不静默回退）。
    const rows = rowsOf<EscalationPendingRow>(
      await this.dataSource.query(SELECT_PENDING_ESCALATIONS_KEYSET_SQL, [
        runId,
        cursor?.id ?? null,
        pageSize + 1,
      ]),
    );
    const hasMore = rows.length > pageSize;
    const data = hasMore ? rows.slice(0, pageSize) : rows;
    const last = data[data.length - 1] as EscalationPendingRow | undefined;
    const lastSlaAt = last ? isoTimestampOrNull(last.slaAt) : null;
    const nextCursor =
      hasMore && last && lastSlaAt
        ? encodeCompositeCursor(lastSlaAt, String(last.nodeRunId))
        : null;

    return {
      data: data.map((row) => toEscalationPendingItem(row, now)),
      total,
      page: 1,
      pageSize,
      nextCursor,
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

  /**
   * 升级处置的 token 口径：**调用方给了就强校验，没给就跳过**。
   *
   * 与通用动作相反（那边 active 租约下不给 token 必 409），理由是升级场景的现场
   * 事实：发出 SLA 违约信号的是「沉默的 holder」，值班人不可能持有它的 token。
   * 但只要调用方**主动**给了一个 token，就必须与当前租约一致：
   *   · 给了一个对不上的（别人的旧 token / 手抄错）⇒ 409 零写入；
   *   · 给了一个连租约行都不存在的旧 token（沙发上的历史值）⇒ 同样 409 ——
   *     「旧 token 已失效」必须如实告诉调用方，不能因为省略校验而假装它是有效的。
   */
  private async assertDispositionToken(
    nodeRunId: string,
    expectedToken: unknown,
  ): Promise<void> {
    const expected = tokenOf(expectedToken);
    if (expected === null) return;
    const resourceKey = `node:${nodeRunId}`;
    const lease = this.support.one<{
      id: string;
      fencing_token: string | number;
      expires_at?: string | Date | null;
    }>(await this.dataSource.query(SELECT_LEASE_SQL, [resourceKey]));
    if (!lease) {
      throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
        resourceKey,
        expected,
      });
    }
    const current = tokenOf(lease.fencing_token);
    if (current === null || current !== expected) {
      throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
        leaseId: lease.id,
        resourceKey,
        expected,
      });
    }
  }

  /**
   * 强制释放后的兜底：仍能读到 active 租约 ⇒ fail-closed 409。
   *
   * `releaseNodeLeases` 刻意只吞异常（TTL 兜底，见 `InterventionSupport`），但那
   * 对**暂停**成立、对**处置**不成立：处置的结论是「人接手了/已取消/已放回队列」，
   * 若旧 holder 还拿着未过期 token 续租，node.start 的租约闸就会让新任执行者
   * 或重新派发拿不到租约。宁可在写之前 409（零写入，可重试），也不落一个
   * 看起来成功、实际被别人占着租约的状态。
   */
  private async assertEscalatedLeaseReleased(nodeRunId: string): Promise<void> {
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
    throw new AppError(ErrorCode.RESOURCE_LEASE_FENCED, {
      leaseId: lease.id,
      resourceKey,
      reason: "escalation_lease_release_failed",
    });
  }

  /**
   * resume 的重新取租：holder 仍是 `node_run.id`（与 claim/rotateLease 同口径），
   * 因此换发的是**新 token**（旧 holder 的 token 立刻失效）。
   */
  private async acquireDispositionLease(
    nodeRunId: string,
  ): Promise<{ leaseId: string; token: string }> {
    const acquired = await this.leases.acquire(
      `node:${nodeRunId}`,
      nodeRunId,
      LEASE_TTL_SECONDS,
      "exclusive",
    );
    return { leaseId: acquired.id, token: String(acquired.fencingToken) };
  }

  private async apply(
    input: InterventionInput,
    action: "retry" | "reassign" | "takeover",
  ): Promise<InterventionHandle> {
    const reason = requireText(input?.reason, "reason");
    const key = requireText(input?.idempotencyKey, "idempotencyKey");
    const actor = this.requireActor(input?.actor);
    // P1-1：只有 retry 会填它；reassign / takeover 保持既有口径（不记账）。
    let retryPlan: RetryPlan | null = null;

    const nodeRun = await this.loadNodeRun(input?.runId, input?.nodeRunId);
    const run = await this.loadRun(nodeRun.run_id);
    const binding = await this.loadBinding(nodeRun.node_id);

    await this.support.assertNoDuplicate(key);

    await this.support.authorize(action, actor, nodeRun, binding);
    if (action === "reassign") {
      await this.assertNoEscalation(actor, input?.toEmployeeId);
    }
    if (action === "retry") {
      this.assertRetryableRun(run.id, run.state);
      // 请求可能读到并发重试后的新尝试。此时不应轮转它仍在使用的租约。
      if (nodeRun.state !== "failed") {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId: nodeRun.id,
          state: nodeRun.state,
        });
      }
      // 已收束的失败图可能已退还预留。先核验，避免重试被拒时换掉原租约。
      if (run.state === "failed") await this.assertRetryBudget(nodeRun);
      // 人工重跑必须记账：人工次数与自动 attempt 分开，超配额要显式理由（P1-1）。
      // 顺序刻在 rotateLease 之前：被拒时不得换发租约，否则人只是被拒了，
      // 旧 holder 的写入却已经因为 fencing 失效。
      retryPlan = await this.planHumanRetry(nodeRun, input?.rationale);
    }

    const rotated = await this.rotateLease(
      nodeRun.id,
      input?.expectedFencingToken,
    );
    const afterState =
      action === "retry" || action === "reassign" ? "created" : "taken_over";

    try {
      const handle = await this.dataSource.transaction(async (manager) => {
        await this.writeState(manager, action, nodeRun, input, afterState);
        if (action === "retry") {
          // 与完成写者统一按节点 → run 上锁，避免并发取消后重试把节点留在 created。
          const current = await lockOrchestrationRun(manager, run.id);
          this.assertRetryableRun(run.id, current);
          if (current === "failed") {
            // 租约端口自带事务。等到节点、run 都已上锁，再复核绑定并锁住预留至提交。
            await this.assertRetryBudget(nodeRun, manager);
            await manager.query(REOPEN_FAILED_RUN_SQL, [run.id]);
          }
          // 旧版本可能只写了 graph.end，run 本身仍为 running。
          await manager.query(CLEAR_GRAPH_END_SQL, [run.id]);
        }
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
          extra: {
            fencingRotated: rotated !== null,
            ...(retryPlan
              ? {
                  retry: retryFactsOf(retryPlan),
                  retryRationale: retryRationaleOf(input?.rationale),
                }
              : {}),
          },
        });
        return {
          ...record.handle,
          fencingToken: rotated?.token ?? null,
          attempt: retryPlan
            ? retryPlan.nextAttempt
            : Number(nodeRun.attempt) + 1,
          ...(retryPlan ? { retry: retryFactsOf(retryPlan) } : {}),
        };
      });
      if (action === "takeover") {
        // ORCH-08：人接手后旁路释放预留；失败由 sweep 兜底。
        const takenOver =
          await this.support.releaseTakenOverReservation(nodeRun);
        return {
          ...handle,
          budgetOp: takenOver.budgetOp,
          releasedRu: takenOver.releasedRu,
        };
      }
      return handle;
    } catch (err) {
      await this.compensateLease(
        rotated,
        err,
        action === "retry" ? nodeRun : undefined,
      );
      await this.support.raiseRacedDuplicate(key, err);
      throw err;
    }
  }

  private assertRetryableRun(runId: string, runState: string | null): void {
    if (!runState || runState === "succeeded" || runState === "cancelled") {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, { runId, runState });
    }
  }

  /**
   * P1-1 · 人工重跑的配额与记账判据。
   *
   * 两个计数必须分开：`attempt` 是**执行序号**（首次运行 = 1），`humanRetries`
   * 是审计表里 `action='retry'` 的行数；自动额度 = `attempt − humanRetries`。
   * 人点重跑只涨人工额度，自动重跑只涨自动额度，两边互不侵蚀
   * （中心口径见 `retry-attempt.util.ts` 的头注）。
   *
   * 读两处都是**只读事实**，判据全在纯函数里；拒绝用既有 409
   * `ORCH_NODE_NOT_RUNNABLE` + 稳定 `reason`（`human_retry_rationale_required`），
   * 不新增错误码：新码要 error-codes/registry/docs 四处联动，本轮不碰。
   */
  private async planHumanRetry(
    nodeRun: NodeRunRow,
    rationale: unknown,
  ): Promise<RetryPlan> {
    const nodeRow = this.support.one<{ max_attempts?: string | number }>(
      await this.dataSource.query(SELECT_NODE_MAX_ATTEMPTS_SQL, [
        nodeRun.node_id,
      ]),
    );
    const humanRows = this.support.one<{ count?: string | number }>(
      await this.dataSource.query(SELECT_HUMAN_RETRY_COUNT_SQL, [nodeRun.id]),
    );
    const plan = resolveRetryPlan({
      attempt: nodeRun.attempt,
      maxAttempts: nodeRow?.max_attempts ?? null,
      retriedByHuman: true,
      humanRetries: humanRows?.count ?? 0,
      rationale: retryRationaleOf(rationale),
    });
    if (!plan.allowed) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: nodeRun.id,
        state: nodeRun.state,
        reason: plan.reason,
        attempt: Number(nodeRun.attempt),
        maxAttempts: plan.maxAttempts,
        humanRetries: plan.humanRetries,
        rationaleMinLength: RETRY_RATIONALE_MIN_LENGTH,
      });
    }
    return plan;
  }

  private async assertRetryBudget(
    nodeRun: NodeRunRow,
    manager?: EntityManager,
  ): Promise<void> {
    const current = manager
      ? this.support.one<NodeRunRow>(
          await manager.query(SELECT_NODE_RUN_SQL, [nodeRun.id]),
        )
      : nodeRun;
    const budgetAllocationId = current?.budget_allocation_id;
    const nodeRunId = nodeRun.id;
    if (!budgetAllocationId) {
      throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, { nodeRunId });
    }
    const reserved = await (manager ?? this.dataSource).query(
      `${SELECT_BUDGET_RESERVED_SQL} FOR SHARE`,
      [budgetAllocationId],
    );
    if (!this.support.one(reserved)) {
      throw new AppError(ErrorCode.ORCH_BUDGET_REQUIRED, {
        nodeRunId,
        budgetAllocationId,
      });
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
    retry?: NodeRunRow,
  ): Promise<void> {
    if (!rotated) return;
    if ((err as { code?: unknown } | null)?.code === "23505") return;
    try {
      if (retry) {
        // 同一 holder 并发 acquire 可能拿到同一 token。另一请求已提交了新尝试时，
        // 它仍需该租约来 claim/start，失败者不能释放。
        const current = await this.loadNodeRun(retry.run_id, retry.id);
        if (Number(current.attempt) !== Number(retry.attempt)) return;
      }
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
      rows = await manager.query(UPDATE_RETRY_SQL, [
        nodeRun.id,
        nodeRun.attempt,
      ]);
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

/** 查询参数收敛：缺省/越界一律夹到合法区间（DTO 已校验，这里只处理内部调用）。 */
function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * 重跑记账的响应/审计投影：人工重跑次数与自动 attempt 计数分列。
 *
 * 刻意不从 `attempt` 反推：`attempt` 是执行序号，两个计数要能被人直接核对，
 * 而不是再去减一次审计表的行数。
 */
function retryFactsOf(plan: RetryPlan): RetryHandleFacts {
  return {
    humanRetries: plan.humanRetries,
    autoAttempts: plan.autoAttempts,
    maxAttempts: plan.maxAttempts,
    reason: plan.reason,
    delayMs: plan.delayMs,
    requiresRationale: plan.requiresRationale,
    autoExhausted: plan.autoExhausted,
  };
}

/** 显式理由的窄化：非字符串 / 空白 ⇒ null（空串绝不能被当成「签过字」）。 */
function retryRationaleOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}
