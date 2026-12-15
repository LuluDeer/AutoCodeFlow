import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import { rowsOf } from "../join/orchestration-shared.util";
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import type {
  NodeReconcileSweepOptions,
  NodeReconcileSweepResult,
} from "./dto/transport.dto";
import {
  AGENT_RUN_ERROR_CODES,
  NODE_LEASE_TTL_SECONDS,
  SELECT_RUNNING_NODES_SQL,
  asText,
  needsLeaseRenewal,
  resolveNodeReconcileGraceMs,
  resolveNodeReconcileLimit,
  timeOf,
  tokenOf,
} from "./transport-support.util";

interface RunningNodeRow {
  nodeRunId: string;
  runId: string;
  attempt: number | string;
  startedAt: Date | string | null;
  agentRunId: string;
  sessionId: string | null;
  leaseId: string | null;
  fencingToken: string | null;
  expiresAt: Date | string | null;
}

/**
 * P4-D · 节点对账 reconciler（`@Cron` + LeaderGate + guardedCron）。
 *
 * ## 它兜的是哪两件事
 *   ① **钩子丢失**：会话已在别的进程/别的时刻收敛到终态，而 `finish` 的旁路
 *      钩子因崩溃、进程重启、模块重装而没跑（钩子缺席是**合法**装配形态，
 *      存量单测就是这么装的）⇒ 节点会永远停在 running；
 *   ② **租约过期**：节点租约 TTL 300s 而 `employee_run` 的 wallClock 默认 30min，
 *      长跑必须心跳续租，否则会被自己的 fencing 拒绝写。
 *
 * ## 为什么不是「再扫一遍 queued」
 * 那是 dispatch worker 的职责（`OrchestrationDispatchService`）。本服务只消费
 * **已经 running** 的节点，两者的候选集合不相交，不会抢同一行。
 *
 * ## 宽限（grace）
 * 「running 但 `agent_run.session_id` 仍为 NULL」可能是**正在进行的 dispatch**
 * （会话已建、绑定还没提交），也可能是传输层真的失败了。低于宽限一律不动，
 * 避免把正常在途的节点判死。
 */
@Injectable()
export class OrchestrationNodeReconcilerService {
  private readonly logger = new Logger(OrchestrationNodeReconcilerService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly completion: AgentNodeCompletionService,
    private readonly leases: EmployeeLeaseService,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /** 每 2 分钟一拍：对账 + 续租（相对 300s TTL 与 30min 会话窗口足够密）。 */
  @Cron("0 */2 * * * *")
  async handleNodeReconcileCron(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("orchestration.nodeReconcile", this.logger, () =>
      this.reconcileOnce(),
    );
  }

  /**
   * 扫一轮 running 节点。
   *
   * 三类处置（顺序即语义：先按会话状态收敛，再补「从未绑定」的失败，最后续租）：
   *   · 已绑定会话 ⇒ `reconcile`（终态回写 / 审批等待 / 无操作）；
   *   · 未绑定且超过宽限 ⇒ `failTransport(TRANSPORT_SETUP_FAILED)`；
   *   · 节点仍 running 且租约进入续租窗口 ⇒ `renew`。
   *
   * 每个节点独立 try/catch：一个节点的 DB 错误不该让整轮停摆（同
   * `OrchestrationBudgetReclaimSweepService` 的既有口径）。
   */
  async reconcileOnce(
    now: Date = new Date(),
    overrides: NodeReconcileSweepOptions = {},
  ): Promise<NodeReconcileSweepResult> {
    const limit = resolveNodeReconcileLimit(overrides);
    const graceMs = resolveNodeReconcileGraceMs(overrides);
    const result: NodeReconcileSweepResult = {
      scanned: 0,
      reconciled: [],
      failed: [],
      renewed: [],
      skipped: 0,
    };

    const rows = rowsOf<RunningNodeRow>(
      await this.dataSource.query(SELECT_RUNNING_NODES_SQL, [limit]),
    );
    result.scanned = rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      const attempt = Number(row.attempt);
      const fencingToken = tokenOf(row.fencingToken);
      try {
        const sessionId = asText(row.sessionId);
        if (!sessionId) {
          if (!this.pastGrace(row.startedAt, now, graceMs)) {
            result.skipped += 1;
            continue;
          }
          await this.completion.failTransport({
            nodeRunId,
            attempt,
            fencingToken,
            errorCode: AGENT_RUN_ERROR_CODES.transportSetupFailed,
            reason: "agent_session_not_bound",
            now,
          });
          result.failed.push({ nodeRunId, reason: "agent_session_not_bound" });
          continue;
        }

        const reconciled = await this.completion.reconcile({
          agentRunId: String(row.agentRunId),
          sessionId,
          reason: "reconciler",
          now,
        });
        result.reconciled.push({ nodeRunId, action: reconciled.action });

        const stillRunning =
          reconciled.action === "noop_session_running" ||
          reconciled.action === "await_approval";
        if (
          stillRunning &&
          row.leaseId &&
          needsLeaseRenewal(row.expiresAt, now)
        ) {
          await this.renewLease(row.leaseId, fencingToken, result);
        }
      } catch (err: unknown) {
        result.failed.push({
          nodeRunId,
          reason: err instanceof Error ? err.message : String(err),
        });
        this.logger.warn(
          `Orchestration node reconcile skipped ${nodeRunId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return result;
  }

  private pastGrace(
    startedAt: Date | string | null,
    now: Date,
    graceMs: number,
  ): boolean {
    const at = timeOf(startedAt);
    // 没有 started_at 的 running 行是畸形事实：按「已超宽限」处理（fail-closed）。
    if (at === null) return true;
    return now.getTime() - at >= graceMs;
  }

  private async renewLease(
    leaseId: string,
    fencingToken: bigint | null,
    result: NodeReconcileSweepResult,
  ): Promise<void> {
    if (fencingToken === null) return;
    try {
      await this.leases.renew(leaseId, fencingToken, NODE_LEASE_TTL_SECONDS);
      result.renewed.push(leaseId);
    } catch (err: unknown) {
      // 已被接管/已过期：旧 token 续不上是**正确**行为（下一拍会看到新 holder）。
      this.logger.warn(
        `Orchestration node lease renew skipped ${leaseId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
