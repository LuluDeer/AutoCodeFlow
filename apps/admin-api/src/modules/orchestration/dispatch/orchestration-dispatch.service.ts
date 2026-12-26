import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { rowsOf } from "../join/orchestration-shared.util";
import {
  formatSkipSummary,
  observeSkipped,
} from "../sweep/skipped-observe.util";
import { traceSpanId, writeTraceSpan } from "../trace-writer.util";
import {
  BLOCK_NODE_ON_BUDGET_SQL,
  BUDGET_BLOCK_SPAN_EVENT,
  MARK_BUDGET_DEFERRAL_SQL,
  PROBE_BUDGET_RESERVATION_SQL,
  type BudgetDeferredVerdict,
  type BudgetReservationProbe,
  type BudgetTerminalVerdict,
  budgetBlockDeadline,
  budgetDeferralPatch,
  budgetTerminalPatch,
  classifyBudgetUnavailable,
  parseReservedRu,
  readBudgetDeferral,
} from "./budget-unavailable.util";
import type { NodeStartHandle, StartNodeRunDto } from "./dto/dispatch.dto";
import { NodeRuntimeService } from "./node-runtime.service";
import {
  ORCH_NODE_TRANSPORT,
  buildDispatchAgentNodeInput,
  type OrchestrationNodeTransportPort,
} from "./orchestration-dispatch.port";
import {
  type DispatchCandidateRow,
  type OrchestrationDispatchOptions,
  type OrchestrationDispatchResult,
  SELECT_DISPATCH_CANDIDATES_SQL,
  deriveDispatchEmployeeId,
  deriveDispatchWorkItemId,
  normalizeJsonObject,
  resolveOrchestrationDispatchLimit,
} from "./orchestration-dispatch.util";

/**
 * P4 · dispatch worker：扫描 `queued` 节点并调用 `NodeRuntimeService.start` 拉起。
 *
 * 设计约束（本切片契约）：
 *   · 候选只取 `node_run.state='queued'` 且 run 为 `created`/`running`；paused、
 *     blocked、终态 run 一律不消费；
 *   · 一条 SQL 带出 node_run + run + node config + 入边存在性，固定排序 + 有界
 *     limit（ConfigService `orchestration.dispatch.limit`，默认 50，硬上限 200）；
 *   · 缺 workItem / 缺 employee 在调用 start 前就跳过，零状态改写；
 *   · 每个节点独立 try/catch：start 的「可恢复前置条件错误」归 skipped
 *     （`budget_required` / `lease_required` / `node_not_runnable` /
 *     `validation_failed`），并发落败/幂等 running 句柄也归 skipped；其它异常
 *     与传输层异常归 failed。**不自动改节点状态、不写失败审计**；
 *   · start 成功后若注册了 `ORCH_NODE_TRANSPORT` 适配器则调用它；异常只记入
 *     failed，不改节点终态（该节点仍保留在 started 中——start 事实已提交）。
 *
 * P0-2 补丁（「预算不可用时节点静默滞留 queued」）：`ORCH_BUDGET_REQUIRED` 不再只是
 * 一句 skipped。两种情形分开收口（判据与 reason code 在 `budget-unavailable.util.ts`）：
 *   · **暂时**（预留还没建 / reserved > 0 但这拍落败）——`state` 不动，写
 *     `result.dispatch.budget` 退避标记。候选 SQL 会按 `nextEligibleAtMs` 把它排除在
 *     扫描之外，因此它**不再每一拍占据队首名额**；拍数 / 等待到阈值后退化成终态；
 *   · **终态**（allocation 行缺失，或 `reserved <= 0`）——条件写 `queued → blocked`
 *     带 `sla_at`（DDL 硬约束）与稳定 reason，同事务写一条 `decision` span
 *     （既有写者 `writeTraceSpan`）。之后由既有 SLA 扫描升级成 `escalated` 进待处置视图。
 * 两条路径都靠条件写幂等（`state = 'queued'` / `deferCount` 单调），重复扫到零改写。
 */
const SKIPPED_ERROR_REASONS: Record<string, string> = {
  [ErrorCode.ORCH_BUDGET_REQUIRED]: "budget_required",
  [ErrorCode.ORCH_LEASE_REQUIRED]: "lease_required",
  [ErrorCode.ORCH_NODE_NOT_RUNNABLE]: "node_not_runnable",
  [ErrorCode.VALIDATION_FAILED]: "validation_failed",
};

/**
 * 预算暂时不可用时归到 `skipped` 的原因。
 *
 * 刻意沿用既有的 `budget_required`（它确实还是「可恢复前置条件」，只是现在会退避 +
 * 有界重试）；更细的稳定 reason code 由 `result.dispatch.budget.reason` 与日志携带，
 * 终态则直接用 util 的 reason code，调用方不需要读 flag 才能区分。
 */
const BUDGET_SKIPPED_REASON =
  SKIPPED_ERROR_REASONS[ErrorCode.ORCH_BUDGET_REQUIRED];

function asText(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

function errorCodeOf(err: unknown, fallback: string): string {
  const obj = err as { errorCode?: unknown; code?: unknown } | null;
  if (typeof obj?.errorCode === "string" && obj.errorCode.trim()) {
    return obj.errorCode.trim();
  }
  if (typeof obj?.code === "string" && obj.code.trim()) {
    return obj.code.trim();
  }
  return fallback;
}

@Injectable()
export class OrchestrationDispatchService {
  private readonly logger = new Logger(OrchestrationDispatchService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly runtime: NodeRuntimeService,
    @Optional()
    @Inject(ORCH_NODE_TRANSPORT)
    private readonly transport: OrchestrationNodeTransportPort | null = null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /**
   * 定时入口（每分钟）：多实例先过 LeaderGate；整个扫描体由 guardedCron 包住
   * （cron 回调不 await Promise，异常必须被顶层闸吞掉并记 warn）。
   */
  @Cron("0 * * * * *")
  async handleDispatchCron(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("orchestration.dispatchQueued", this.logger, async () => {
      const result = await this.dispatchQueued();
      // P2-4：这条路原本把返回值整个丢掉，于是「这一拍为什么一个都没拉起」只能靠
      // 翻别的日志猜。这里把 skipped 归一成闭集 reason code 打一行摘要；failed 与它
      // 分开计数——「试了但没成」和「压根没试」在排障时是两个完全不同的动作。
      // 刻意不新增计数器名：RUNTIME_COUNTERS 是闭集（见 skipped-observe.util 头注）。
      const skipped = observeSkipped(result.skipped);
      if (skipped.total > 0 || result.failed.length > 0) {
        this.logger.warn(
          formatSkipSummary(skipped) +
            ` | started=${result.started.length} failed=${result.failed.length}` +
            ` scanned=${result.scanned}`,
        );
      }
      return result;
    });
  }

  /**
   * 扫一轮 queued 节点并逐个拉起。
   *
   * @param now 仅用于日志时间戳/签名对齐（租约有效性由 start 按 DB now() 校验）。
   * @param overrides 测试可注入 `limit`；仍受硬上限约束。
   */
  async dispatchQueued(
    now: Date = new Date(),
    overrides: OrchestrationDispatchOptions = {},
  ): Promise<OrchestrationDispatchResult> {
    const limit = resolveOrchestrationDispatchLimit(
      this.config,
      overrides.limit,
    );
    const result: OrchestrationDispatchResult = {
      scanned: 0,
      started: [],
      skipped: [],
      failed: [],
    };

    const rows = rowsOf<DispatchCandidateRow>(
      await this.dataSource.query(SELECT_DISPATCH_CANDIDATES_SQL, [limit]),
    );
    result.scanned = rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      const nodeConfig = normalizeJsonObject(row.nodeConfig);

      const workItemId = deriveDispatchWorkItemId(row);
      if (!workItemId) {
        result.skipped.push({ nodeRunId, reason: "work_item_missing" });
        continue;
      }

      const employeeId = deriveDispatchEmployeeId(row, nodeConfig);
      if (!employeeId) {
        result.skipped.push({ nodeRunId, reason: "employee_missing" });
        continue;
      }

      const inputSnapshot = normalizeJsonObject(row.inputSnapshot);
      const cloneId = asText(row.assignedCloneId);
      const policyVersion = asText(nodeConfig.policyVersion);
      const dto: StartNodeRunDto = {
        workItemId,
        employeeId,
        ...(cloneId ? { cloneId } : {}),
        ...(policyVersion ? { policyVersion } : {}),
        inputSnapshot,
      };

      let handle: NodeStartHandle;
      try {
        handle = await this.runtime.start(nodeRunId, dto);
      } catch (err) {
        await this.handleStartFailure(row, err, now, result);
        continue;
      }

      if (handle.idempotent === true) {
        // 并发第二个 worker：start 读回既有 running 事实行，不再插 agent_run/span，
        // 也不重复触发传输层。
        result.skipped.push({ nodeRunId, reason: "idempotent_running" });
        continue;
      }

      result.started.push(handle);

      if (!this.transport) continue;
      try {
        await this.transport.dispatchAgentNode(
          buildDispatchAgentNodeInput(handle, {
            nodeId: String(row.nodeId),
            ownerUserId:
              row.ownerUserId === null || row.ownerUserId === undefined
                ? null
                : Number(row.ownerUserId),
            budgetAllocationId: row.budgetAllocationId ?? null,
          }),
        );
      } catch (err) {
        const errorCode = errorCodeOf(err, "TRANSPORT_FAILED");
        result.failed.push({ nodeRunId, errorCode });
        this.logger.warn(
          `Orchestration dispatch transport failed for ${nodeRunId} at ${now.toISOString()}: ${errorCode}`,
        );
      }
    }

    return result;
  }

  /**
   * start 失败的分流：预算不可用单独走「推迟 / 判死」，其余沿用原来的 skipped/failed 归类。
   *
   * 收口写本身失败（连接抖动 / 竞态）不改这一拍的事实分类：节点下一拍还会被扫到，
   * 两条条件写都是幂等的，重试即可；失败记 warn，绝不把节点错误地标成终态。
   */
  private async handleStartFailure(
    row: DispatchCandidateRow,
    err: unknown,
    now: Date,
    result: OrchestrationDispatchResult,
  ): Promise<void> {
    const nodeRunId = String(row.nodeRunId);
    const code = errorCodeOf(err, "");
    if (code !== ErrorCode.ORCH_BUDGET_REQUIRED) {
      this.recordStartFailure(result, nodeRunId, err, now);
      return;
    }
    let reason = BUDGET_SKIPPED_REASON;
    try {
      reason = await this.settleBudgetUnavailable(row, now);
    } catch (writeErr) {
      this.logger.warn(
        `Orchestration dispatch budget settle failed for ${nodeRunId} at ${now.toISOString()}: ${errorCodeOf(writeErr, "BUDGET_SETTLE_FAILED")}`,
      );
    }
    result.skipped.push({ nodeRunId, reason });
  }

  /**
   * 预算不可用的收口（判据是纯函数，本方法只执行写）。
   *
   * 返回归到 `skipped` 的原因：暂时态保持 `budget_required`，终态用 util 的稳定
   * reason code（`budget_exhausted` / `budget_allocation_missing` /
   * `budget_reservation_timeout`）。
   */
  private async settleBudgetUnavailable(
    row: DispatchCandidateRow,
    now: Date,
  ): Promise<string> {
    const nodeRunId = String(row.nodeRunId);
    const allocationId = asText(row.budgetAllocationId);
    const probe = allocationId
      ? await this.probeBudgetReservation(allocationId)
      : null;
    const verdict = classifyBudgetUnavailable({
      budgetAllocationId: allocationId,
      probe,
      deferral: readBudgetDeferral(row.result),
      now,
    });

    if (verdict.kind === "deferred") {
      const marked = await this.markBudgetDeferral(nodeRunId, verdict);
      if (marked) {
        this.logger.log(
          `Orchestration dispatch deferred ${nodeRunId} (run=${String(row.runId)}) reason=${verdict.reason} deferCount=${verdict.deferCount} nextEligibleAt=${verdict.nextEligibleAt.toISOString()}`,
        );
      }
      return BUDGET_SKIPPED_REASON;
    }

    const blocked = await this.blockNodeForBudget(row, verdict, now);
    this.logger.warn(
      `Orchestration dispatch budget terminal for ${nodeRunId} (run=${String(row.runId)}) reason=${verdict.reason} needsHuman=${String(verdict.needsHuman)} blocked=${String(blocked)} at ${now.toISOString()}`,
    );
    return verdict.reason;
  }

  /** 只读探针：allocation 行存在与否 + 本层 reserved。 */
  private async probeBudgetReservation(
    allocationId: string,
  ): Promise<BudgetReservationProbe> {
    const row = rowsOf<{ reserved: unknown }>(
      await this.dataSource.query(PROBE_BUDGET_RESERVATION_SQL, [allocationId]),
    )[0];
    return {
      found: row !== undefined,
      reserved: parseReservedRu(row?.reserved),
    };
  }

  /** 暂时态：写退避标记（`deferCount` 单调 ⇒ 同一拍重复扫到只写一次）。 */
  private async markBudgetDeferral(
    nodeRunId: string,
    verdict: BudgetDeferredVerdict,
  ): Promise<boolean> {
    const rows = rowsOf<{ id: string }>(
      await this.dataSource.query(MARK_BUDGET_DEFERRAL_SQL, [
        nodeRunId,
        JSON.stringify(budgetDeferralPatch(verdict)),
        verdict.deferCount,
      ]),
    );
    return rows.length > 0;
  }

  /**
   * 终态：条件写 `queued → blocked`（带 `sla_at`）+ 同事务写 `decision` span。
   *
   * 只有条件写真的命中（RETURNING 有行）才写 span：重复扫到 / 并发两侧都不会留下
   * 第二条 trace，也不会把别的 worker 刚写下的状态再改一遍。
   */
  private async blockNodeForBudget(
    row: DispatchCandidateRow,
    verdict: BudgetTerminalVerdict,
    now: Date,
  ): Promise<boolean> {
    const nodeRunId = String(row.nodeRunId);
    const runId = String(row.runId);
    const traceId = asText(row.traceId);
    const deadline = budgetBlockDeadline(
      normalizeJsonObject(row.nodeConfig),
      now,
      {
        nodeSlaMs: row.nodeSlaMs,
      },
    );
    return this.dataSource.transaction(async (manager) => {
      const rows = rowsOf<{ id: string }>(
        await manager.query(BLOCK_NODE_ON_BUDGET_SQL, [
          nodeRunId,
          deadline.at.toISOString(),
          JSON.stringify(budgetTerminalPatch(verdict, now, deadline.at)),
        ]),
      );
      if (rows.length === 0) return false;
      if (!traceId) return true;
      await writeTraceSpan(manager, {
        traceId,
        spanId: traceSpanId("decision", runId, nodeRunId, 0),
        kind: "decision",
        runId,
        nodeRunId,
        payload: {
          event: BUDGET_BLOCK_SPAN_EVENT,
          reason: verdict.reason,
          needsHuman: verdict.needsHuman,
          budgetAllocationId: asText(row.budgetAllocationId),
          slaAt: deadline.at.toISOString(),
          deadlineSource: deadline.source,
        },
        startedAt: now,
      });
      return true;
    });
  }

  private recordStartFailure(
    result: OrchestrationDispatchResult,
    nodeRunId: string,
    err: unknown,
    now: Date,
  ): void {
    const code = errorCodeOf(err, "");
    const skippedReason = code ? SKIPPED_ERROR_REASONS[code] : undefined;
    if (skippedReason) {
      result.skipped.push({ nodeRunId, reason: skippedReason });
      return;
    }
    const errorCode = code || "DISPATCH_FAILED";
    result.failed.push({ nodeRunId, errorCode });
    this.logger.warn(
      `Orchestration dispatch failed for ${nodeRunId} at ${now.toISOString()}: ${errorCode}`,
    );
  }
}
