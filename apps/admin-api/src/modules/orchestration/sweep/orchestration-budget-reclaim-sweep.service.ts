import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { amountRuToUnits } from "../../employee/budget/budget.util";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import { rowsOf, ruToText, isObject } from "../join/orchestration-shared.util";
import { asText } from "../transport/transport-support.util";
import {
  type BudgetReclaimSweepOptions,
  type BudgetReclaimSweepResult,
  type CompensationRow,
  type OrphanAllocationRow,
  type OrphanLeaseRow,
  type OrphanSliceRow,
  CLEAR_COMPENSATION_MARKER_SQL,
  RELEASE_NODE_SLICE_CLAIM_SQL,
  SELECT_COMPENSATION_NODE_ALLOCATIONS_SQL,
  SELECT_ORPHAN_LEASES_SQL,
  SELECT_ORPHAN_NODE_ALLOCATIONS_SQL,
  SELECT_ORPHAN_NODE_SLICES_SQL,
  SELECT_ORPHAN_RUN_ALLOCATIONS_SQL,
  WRITE_COMPENSATION_MARKER_SQL,
  resolveOrchestrationBudgetReclaimGraceMs,
  resolveOrchestrationBudgetReclaimLimit,
} from "./orchestration-budget-reclaim.util";

/**
 * P4 · 跨 run 预算回收的孤儿清扫（cron 维护面）。
 *
 * 清扫两类「已是终态但账还没平」的孤儿：
 *   · 终态 run / 已 terminated 的 node_run 留下的 run-scope budget_allocation
 *     `reserved > 0` → 逐条预算端口 `release`；
 *   · holder 已 failed/cancelled 的 `resource_lease` 仍 active → 逐条 release。
 *
 * 安全性：候选 SQL 以 `COALESCE(finished_at, ...) <= now - grace` 为硬条件，
 * 宽限内绝不命中；每个 release 由既有服务做条件更新，重复/并发只成功一次，
 * 失败只 warn 不抛（幂等重试是下一拍）。多实例 cron 入口先过 LeaderGate，
 * 整个扫描体由 `guardedCron` 包住（cron 顶层异常闸的既有范式）。
 */
@Injectable()
export class OrchestrationBudgetReclaimSweepService {
  private readonly logger = new Logger(
    OrchestrationBudgetReclaimSweepService.name,
  );

  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  @Cron("0 */5 * * * *")
  async handleBudgetReclaimSweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("orchestration.budgetReclaimSweep", this.logger, () =>
      this.sweep(),
    );
  }

  /** 别名：语义更直白的入口，测试与调用方用同一个实现。 */
  sweepOrphanedBudgetReservations(
    now: Date = new Date(),
    overrides: BudgetReclaimSweepOptions = {},
  ): Promise<BudgetReclaimSweepResult> {
    return this.sweep(now, overrides);
  }

  /**
   * 扫一轮：先整笔回收 terminal-run 的 run-scope 分配，再收节点切片与租约。
   * `overrides` 的 graceMs / limit 供测试注入（生产从 ConfigService 读）。
   */
  async sweep(
    now: Date = new Date(),
    overrides: BudgetReclaimSweepOptions = {},
  ): Promise<BudgetReclaimSweepResult> {
    const result: BudgetReclaimSweepResult = {
      scannedAllocations: 0,
      scannedLeases: 0,
      reclaimedAllocations: [],
      reclaimedLeases: [],
      releasedRu: [],
      compensationRetried: 0,
      compensationCleared: 0,
      failed: 0,
    };
    try {
      const graceMs =
        overrides.graceMs ??
        resolveOrchestrationBudgetReclaimGraceMs(this.config);
      const limit =
        overrides.limit ?? resolveOrchestrationBudgetReclaimLimit(this.config);
      const cutoff = new Date(now.getTime() - Math.max(0, graceMs));
      await this.reclaimAllocations(cutoff, limit, result);
      await this.reclaimCompensationNodes(cutoff, limit, result);
      await this.reclaimNodeSlices(cutoff, limit, result);
      await this.reclaimLeases(now, cutoff, limit, result);
    } catch (err) {
      this.logger.warn(
        `Orchestration budget reclaim sweep failed and was skipped: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return result;
  }

  private async reclaimAllocations(
    cutoff: Date,
    limit: number,
    result: BudgetReclaimSweepResult,
  ): Promise<void> {
    const seen = new Set<string>();
    // limit 是「单次 sweep 成功回收的 allocation 总数」上限：run 分配与
    // node 分配两段查询共用同一额度，不能各自 LIMIT 造成单次回收 2×limit。
    let remaining = Math.max(0, limit - result.reclaimedAllocations.length);
    for (const sql of [
      SELECT_ORPHAN_RUN_ALLOCATIONS_SQL,
      SELECT_ORPHAN_NODE_ALLOCATIONS_SQL,
    ]) {
      if (remaining <= 0) break;
      const rows = await this.queryRows<OrphanAllocationRow>(sql, [
        cutoff,
        remaining,
      ]);
      for (const row of rows) {
        if (remaining <= 0) break;
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        result.scannedAllocations += 1;
        try {
          await this.budget.release(row.id, row.reserved);
          result.reclaimedAllocations.push(row.id);
          result.releasedRu.push(String(row.reserved));
          remaining -= 1;
        } catch (err) {
          result.failed += 1;
          this.warnItem("allocation", row.id, err);
        }
      }
    }
  }

  private async reclaimNodeSlices(
    cutoff: Date,
    limit: number,
    result: BudgetReclaimSweepResult,
  ): Promise<void> {
    const remaining = Math.max(0, limit - result.reclaimedAllocations.length);
    if (remaining <= 0) return;
    const rows = await this.queryRows<OrphanSliceRow>(
      SELECT_ORPHAN_NODE_SLICES_SQL,
      [cutoff, remaining],
    );
    for (const row of rows) {
      if (result.reclaimedAllocations.length >= limit) break;
      const amount = ruToText(row.fork_budget_ru);
      if (!amount || !row.allocation_id) {
        result.failed += 1;
        this.warnItem(
          "node-slice",
          row.node_run_id,
          new Error("invalid forkBudgetRu or allocation_id"),
        );
        // 认领已提交但金额/分配非法：与 release 失败同口径撤回认领标记，
        // 让下一拍仍能重试，不能把行永久卡在 forkBudgetReleased=true。
        try {
          await this.dataSource.query(RELEASE_NODE_SLICE_CLAIM_SQL, [
            row.node_run_id,
          ]);
        } catch (clearErr) {
          this.warnItem("node-slice-claim", row.node_run_id, clearErr);
        }
        continue;
      }
      result.scannedAllocations += 1;
      try {
        await this.budget.release(row.allocation_id, amount);
        result.reclaimedAllocations.push(row.allocation_id);
        result.releasedRu.push(amount);
      } catch (err) {
        result.failed += 1;
        this.warnItem("node-slice", row.node_run_id, err);
        // 认领了但没退成功（如 allocation 已被并发释放归零）：撤回标记，
        // 让下一拍仍能重试；失败只 warn 不抛。
        try {
          await this.dataSource.query(RELEASE_NODE_SLICE_CLAIM_SQL, [
            row.node_run_id,
          ]);
        } catch (clearErr) {
          this.warnItem("node-slice-claim", row.node_run_id, clearErr);
        }
      }
    }
  }

  /**
   * 补偿定向回收（QUEUE-03）：节点已终态、结算/归还腿失败、预留仍占住的行。
   * 先补结未成功的 settle 腿，再归还余量（记录的 release 金额对不上当前 reserved
   * 时按当前 reserved 兜底）；两条腿都平了清掉快照标记，否则回写失败标志与
   * 重试次数，下一拍继续。失败只 warn 不抛（与孤儿回收同口径）。
   */
  private async reclaimCompensationNodes(
    cutoff: Date,
    limit: number,
    result: BudgetReclaimSweepResult,
  ): Promise<void> {
    const rows = await this.queryRows<CompensationRow>(
      SELECT_COMPENSATION_NODE_ALLOCATIONS_SQL,
      [cutoff, limit],
    );
    for (const row of rows) {
      const allocationId = asText(row.allocation_id);
      const nodeRunId = asText(row.node_run_id);
      const comp = row.compensation;
      if (!allocationId || !nodeRunId || !isObject(comp)) continue;
      result.scannedAllocations += 1;

      let settleOk = comp.settleSucceeded === true;
      let releaseOk = comp.releaseSucceeded === true;
      const settleRu = ruToText(comp.settleRu);
      const recordedReleaseRu = ruToText(comp.releaseRu);
      const currentRu = ruToText(row.reserved);
      const currentUnits = currentRu ? amountRuToUnits(currentRu) : null;

      if (!settleOk && settleRu) {
        let settleAmount = settleRu;
        let settleClamped = false;
        const settleUnits = amountRuToUnits(settleRu);
        // 候选行快照的 reserved 可能已被兄弟结算 / 取消 / 人工释放缩小；
        // 只在记录值大于当前快照时夹到快照值，避免 settle 带 `reserved >= $2`
        // 谓词不成立而每拍抛错。解析失败保持原值，不臆造金额。
        if (
          currentRu !== null &&
          settleUnits !== null &&
          currentUnits !== null &&
          settleUnits > currentUnits
        ) {
          settleAmount = currentRu;
          settleClamped = true;
        }
        try {
          // W39-6：补结的这笔钱仍属于该节点——与终态路径同一归因口径，否则补偿
          // 回收会退化成「只记到分配层级」，与首次结算的事件不同源。
          await this.budget.settle(allocationId, settleAmount, undefined, {
            scope: "node_run",
            nodeRunId,
          });
          settleOk = true;
          result.compensationRetried += 1;
          if (settleClamped) {
            // 夹取后这一笔已结算掉候选快照里的全部 reserved；若再走 release
            // 必然 release exceeds reserved 并留下 false 标记，故视两条腿均完成。
            releaseOk = true;
          }
        } catch (err) {
          this.warnItem("compensation-settle", nodeRunId, err);
        }
      }

      if (!releaseOk) {
        const recordedUnits = recordedReleaseRu
          ? amountRuToUnits(recordedReleaseRu)
          : null;
        // 记录值大于当前 reserved（并发部分释放 / 兄弟结算）⇒ 以当前 reserved
        // 兜底，否则 release 的 `reserved >= $2` 谓词不成立、会永远重试失败。
        const releaseRu =
          recordedReleaseRu !== null &&
          currentRu !== null &&
          recordedUnits !== null &&
          currentUnits !== null &&
          recordedUnits > currentUnits
            ? currentRu
            : (recordedReleaseRu ?? currentRu);
        if (releaseRu) {
          try {
            await this.budget.release(allocationId, releaseRu);
            releaseOk = true;
            result.compensationRetried += 1;
            result.releasedRu.push(releaseRu);
          } catch (err) {
            this.warnItem("compensation-release", nodeRunId, err);
          }
        } else {
          releaseOk = true;
        }
      }

      if (settleOk && releaseOk) {
        try {
          await this.dataSource.query(CLEAR_COMPENSATION_MARKER_SQL, [
            nodeRunId,
          ]);
          result.compensationCleared += 1;
        } catch (err) {
          this.warnItem("compensation-clear", nodeRunId, err);
        }
        continue;
      }

      result.failed += 1;
      const attempts = Number(comp.attempts) > 0 ? Number(comp.attempts) : 1;
      const next = {
        ...comp,
        settleSucceeded: settleOk,
        releaseSucceeded: releaseOk,
        attempts: attempts + 1,
      };
      try {
        await this.dataSource.query(WRITE_COMPENSATION_MARKER_SQL, [
          nodeRunId,
          JSON.stringify(next),
        ]);
      } catch (err) {
        this.warnItem("compensation-marker", nodeRunId, err);
      }
    }
  }

  private async reclaimLeases(
    now: Date,
    cutoff: Date,
    limit: number,
    result: BudgetReclaimSweepResult,
  ): Promise<void> {
    const rows = await this.queryRows<OrphanLeaseRow>(
      SELECT_ORPHAN_LEASES_SQL,
      [cutoff, now, limit],
    );
    for (const row of rows) {
      result.scannedLeases += 1;
      try {
        await this.leases.release(row.id, row.fencing_token);
        result.reclaimedLeases.push(row.id);
      } catch (err) {
        result.failed += 1;
        this.warnItem("lease", row.id, err);
      }
    }
  }

  private async queryRows<T>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      return rowsOf<T>(await this.dataSource.query(sql, params));
    } catch (err) {
      this.logger.warn(
        `Orchestration budget reclaim sweep query failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private warnItem(kind: string, id: string, err: unknown): void {
    this.logger.warn(
      `Orchestration budget reclaim sweep skipped ${kind} ${id}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
