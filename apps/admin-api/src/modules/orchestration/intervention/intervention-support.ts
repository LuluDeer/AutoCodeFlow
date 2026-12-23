import { Logger } from "@nestjs/common";
import type { EntityManager } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type {
  OrchBudgetPort,
  OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import {
  idOf,
  isUniqueViolation,
  rowsOf,
  spanIdOf,
  writeSpan,
} from "../join/orchestration-shared.util";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import { claimForkBudgetRelease } from "../sweep/fork-budget-release-claim.util";
import type {
  InterventionActor,
  InterventionHandle,
  RunInterventionHandle,
} from "./dto/intervention.dto";
import type { BranchRow } from "./intervention-branch.util";
import {
  buildInterventionAuditPayload,
  recordInterventionMetrics,
  type InterventionAuditSink,
} from "./intervention-audit.util";
import {
  CANCEL_AGENT_RUN_SQL,
  COUNT_ACTIVE_ALLOCATION_HOLDERS_SQL,
  SELECT_BUDGET_ALLOCATION_FOR_RELEASE_SQL,
  SELECT_LEASES_BY_HOLDER_SQL,
  forkBudgetRuOf,
} from "./intervention-reclaim.util";
import {
  INSERT_INTERVENTION_SQL,
  MANAGER_CHAIN_SQL,
  OWNER_ACTIONS,
  SELECT_INTERVENTION_SQL,
  type BindingRow,
  type InterventionRow,
  type NodeRunRow,
  type RunRow,
} from "./intervention-sql.util";

/** 事务宿主/管理器的最小面（本类只发 SQL，不碰实体仓储）。 */
interface SqlRunner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  transaction<T>(run: (manager: EntityManager) => Promise<T>): Promise<T>;
}

/**
 * ADR-053 · 干预动作共用的原子步骤（授权 / 幂等 / 干预行 + span / 补偿释放）。
 *
 * 抽成**普通类**而不是又一层 `@Injectable`：这些方法都需要「同一组三个依赖 +
 * 调用方事务」才能正确工作，注册成 Nest provider 只会让模块装配多一个可被误用
 * 的入口。边界也很明确——本类**不判定动作语义**（谁能 pause、何时 409 都在
 * service 里），只提供可复用的写入与补偿步骤。
 */
export class InterventionSupport {
  private readonly logger = new Logger("InterventionSupport");

  constructor(
    private readonly dataSource: SqlRunner,
    private readonly leases: OrchLeasePort,
    private readonly budget: OrchBudgetPort,
    private readonly audit?: InterventionAuditSink | null,
  ) {}

  one<T>(value: unknown): T | null {
    return rowsOf<T>(value)[0] ?? null;
  }

  /** 幂等键命中 ⇒ 409 原行回传（不产生第二行副作用）。 */
  async assertNoDuplicate(key: string): Promise<void> {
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
  async raiseRacedDuplicate(key: string, err: unknown): Promise<void> {
    if (!isUniqueViolation(err)) return;
    await this.assertNoDuplicate(key);
  }

  /** 节点被取消的同事务副作用：其 agent_run 条件写终态 cancelled。 */
  async cancelAgentRuns(
    manager: SqlRunner,
    nodeRunId: string,
  ): Promise<string[]> {
    const rows = rowsOf<{ id: string }>(
      await manager.query(CANCEL_AGENT_RUN_SQL, [nodeRunId]),
    );
    return rows.map((row) => String(row.id));
  }

  /**
   * 该节点持有的全部 active 租约（按 `holderRunId`，不只 `node:` 前缀）。
   *
   * 失败只吞：租约会在 TTL 后自然过期，且暂停的目的（fencing 旧 holder）已经由
   * 「暂停后不再续租」达成；不能因为一条释放失败把已落库的暂停改回去。
   */
  async releaseNodeLeases(nodeRunId: string): Promise<string[]> {
    const released: string[] = [];
    const rows = rowsOf<{ id: string; fencing_token: string | number }>(
      await this.dataSource.query(SELECT_LEASES_BY_HOLDER_SQL, [nodeRunId]),
    );
    for (const lease of rows) {
      try {
        await this.leases.release(lease.id, lease.fencing_token);
        released.push(String(lease.id));
      } catch {
        // TTL 兜底：释放失败不影响暂停事实。
      }
    }
    return released;
  }

  /**
   * 取消后的旁路补偿：按 holderRunId 释放租约、释放每层未用预算预留。
   *
   * 失败只吞掉（与 join 的 cancelBranch 同款）：取消事实已提交，补偿失败靠对账
   * 收敛；绝不能因为「退钱失败」把已取消的节点改回去。
   */
  async releaseSubtree(
    entries: Array<{ row: NodeRunRow | BranchRow; cancelled: boolean }>,
  ): Promise<{ releasedRu: string[]; releasedLeaseIds: string[] }> {
    const releasedRu: string[] = [];
    const releasedLeaseIds: string[] = [];
    const allocationIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.cancelled) continue;
      releasedLeaseIds.push(...(await this.releaseNodeLeases(entry.row.id)));
      if (entry.row.budget_allocation_id) {
        allocationIds.add(entry.row.budget_allocation_id);
      }
      const ru = forkBudgetRuOf(entry.row.input_snapshot);
      if (!entry.row.budget_allocation_id || ru === null) continue;
      try {
        const outcome = await claimForkBudgetRelease(
          { dataSource: this.dataSource, budget: this.budget },
          {
            nodeRunId: entry.row.id,
            allocationId: entry.row.budget_allocation_id,
            forkBudgetRu: ru,
          },
        );
        if (outcome.released) releasedRu.push(ru);
      } catch {
        // 释放失败留给对账，不撤销已提交的取消。
      }
    }
    // 切片已释放后仍有余额（例如根节点没有 forkBudgetRu）且该 allocation 已无
    // 在途 holder ⇒ 把剩余未用预留一并 release 到 0。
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

  /**
   * 人接手（takeover）后的旁路补偿：引擎不再派发该节点，先退本节点的 fork 切片，
   * allocation 上无其他在途 holder 时退剩余预留（ORCH-08）。失败只吞：状态已提交，
   * 补偿失败由 sweep 按 taken_over 定向回收兜底。
   */
  async releaseTakenOverReservation(
    row: NodeRunRow,
  ): Promise<{ releasedRu: string[]; budgetOp: "release" | null }> {
    const releasedRu: string[] = [];
    const allocationId = row.budget_allocation_id;
    if (!allocationId) return { releasedRu, budgetOp: null };

    const sliceRu = forkBudgetRuOf(row.input_snapshot);
    if (sliceRu) {
      try {
        const outcome = await claimForkBudgetRelease(
          { dataSource: this.dataSource, budget: this.budget },
          {
            nodeRunId: row.id,
            allocationId,
            forkBudgetRu: sliceRu,
          },
        );
        if (outcome.released) releasedRu.push(sliceRu);
      } catch {
        // 释放失败留给对账，不撤销已提交的 takeover。
      }
    }
    try {
      const allocation = this.one<{
        id: string;
        scope: string;
        reserved: string;
      }>(
        await this.dataSource.query(SELECT_BUDGET_ALLOCATION_FOR_RELEASE_SQL, [
          allocationId,
        ]),
      );
      const active = this.one<{ n: number | string }>(
        await this.dataSource.query(COUNT_ACTIVE_ALLOCATION_HOLDERS_SQL, [
          allocationId,
        ]),
      );
      if (
        allocation &&
        allocation.scope === "run" &&
        Number(allocation.reserved) > 0 &&
        Number(active?.n ?? 1) === 0
      ) {
        await this.budget.release(allocationId, allocation.reserved);
        releasedRu.push(String(allocation.reserved));
      }
    } catch {
      // 同上：补偿失败不撤销 takeover。
    }
    return { releasedRu, budgetOp: releasedRu.length > 0 ? "release" : null };
  }

  /** owner / manager / ADMIN 三档判据（ADR-053 §1）。 */
  async authorize(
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

  /**
   * 审计行 + 干预计数的统一出口。
   *
   * 失败语义与 sop / config 域一致：fail-open——审计落库失败只记 service 日志，
   * 不回滚已提交的干预事实；干预行与 span 已在调用方事务内落库，审计是旁路留痕。
   */
  private async emitInterventionAudit(
    facts: Parameters<typeof buildInterventionAuditPayload>[0],
  ): Promise<void> {
    recordInterventionMetrics(facts.action, facts.disposition);
    if (!this.audit) return;
    try {
      await this.audit.log(buildInterventionAuditPayload(facts));
    } catch (err: unknown) {
      this.logger.error(
        `干预审计写入失败（${facts.action} ${facts.nodeRunId ?? facts.runId}）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** 节点级干预行 + intervention span 的唯一写入点（pause/resume/cancel 共用）。 */
  async recordIntervention(args: {
    manager: SqlRunner;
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
    /** 升级处置路径（escalated 节点的独立处置）：落处置审计行 + 处置计数。 */
    disposition?: boolean;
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
    await writeSpan(manager as never, {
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
    // 普通干预和升级处置共用此处。先记本次干预，再判断它是否结束整张图。
    if (action === "cancel" || action === "takeover") {
      await writeGraphEndIfComplete(manager, {
        runId: run.id,
        traceId: run.trace_id,
        startedAt: new Date(Date.now() + 1),
      });
    }
    await this.emitInterventionAudit({
      scope: "node",
      action,
      runId: run.id,
      nodeRunId: nodeRun.id,
      beforeState: args.beforeState,
      afterState: args.afterState,
      reason,
      actor,
      fromEmployeeId,
      toEmployeeId: args.toEmployeeId,
      interventionId,
      idempotencyKey: key,
      disposition: args.disposition === true,
      extra: args.extra,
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

  /**
   * run 维度的干预行 + span（`node_run_id` 为 NULL ≠ 节点级干预）。
   *
   * 为什么单独一份而不是给 `recordIntervention` 加参数：节点级那份要绑定
   * `employee_node` 的 clone/policy/manager 快照，run 级没有单一节点可绑，混在
   * 一起会让「这一行到底代表哪个节点」变得不可判定。
   */
  async recordRunIntervention(args: {
    manager: SqlRunner;
    action: "pause" | "resume" | "cancel";
    run: RunRow;
    key: string;
    reason: string;
    actor: InterventionActor;
    beforeState: string;
    afterState: string;
    extra: Record<string, unknown>;
    idempotent?: boolean;
  }): Promise<{ handle: RunInterventionHandle }> {
    const { manager, action, run, key, reason, actor } = args;
    const interventionId = idOf();
    await manager.query(INSERT_INTERVENTION_SQL, [
      interventionId,
      run.id,
      null,
      action,
      actor.userId,
      actor.employeeId ?? null,
      null,
      null,
      reason,
      key,
      args.beforeState,
      args.afterState,
    ]);
    const spanId = spanIdOf("intervention", key);
    await writeSpan(manager as never, {
      traceId: run.trace_id,
      spanId,
      runId: run.id,
      nodeRunId: null,
      kind: "intervention",
      payload: {
        action,
        scope: "run",
        beforeState: args.beforeState,
        afterState: args.afterState,
        interventionId,
        actorUserId: actor.userId,
        actorEmployeeId: actor.employeeId ?? null,
        reason,
        ...args.extra,
      },
      employeeId: actor.employeeId ?? null,
    });
    if (action === "cancel" && !args.idempotent) {
      await writeGraphEndIfComplete(manager, {
        runId: run.id,
        traceId: run.trace_id,
        startedAt: new Date(Date.now() + 1),
      });
    }
    await this.emitInterventionAudit({
      scope: "run",
      action,
      runId: run.id,
      nodeRunId: null,
      beforeState: args.beforeState,
      afterState: args.afterState,
      reason,
      actor,
      fromEmployeeId: null,
      toEmployeeId: null,
      interventionId,
      idempotencyKey: key,
      disposition: false,
      extra: args.extra,
    });
    return {
      handle: {
        id: interventionId,
        runId: run.id,
        nodeRunId: null,
        action,
        beforeState: args.beforeState,
        afterState: args.afterState,
        actorUserId: actor.userId,
        actorEmployeeId: actor.employeeId ?? null,
        reason,
        idempotencyKey: key,
        spanId,
        fencingToken: null,
        idempotent: args.idempotent === true,
        pausedNodeRunIds: [],
        cancelledNodeRunIds: [],
        cancelledAgentRuns: [],
        releasedRu: [],
        releasedLeaseIds: [],
      },
    };
  }
}
