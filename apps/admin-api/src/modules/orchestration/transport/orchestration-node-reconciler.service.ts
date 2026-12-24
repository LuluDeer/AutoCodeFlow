import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
// A2A P0-2：SLA 升级（running → escalated）是对外可订阅事实（ADR-053：外部据此
// 知道「卡在等人批」）。DomainEventModule 是 @Global，按 @Optional 注入。
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import {
  DOMAIN_EVENTS,
  type AgentSessionEscalatedEventPayload,
} from "../../../common/events/domain-events";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import { rowsOf } from "../join/orchestration-shared.util";
import { OrchestrationEscalationNotifierService } from "../intervention/orchestration-escalation-notifier.service";
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import { reconcileDecidedGates } from "./gate-reconcile-support.util";
import {
  reconcileCompletedRuns,
  type RunCompletionCursor,
} from "./run-completion-reconcile.util";
import type {
  NodeReconcileSweepOptions,
  NodeReconcileSweepResult,
} from "./dto/transport.dto";
import {
  type SlaBreachSweepResult,
  type SlaBreachedNodeRow,
  ESCALATE_SLA_BREACH_SQL,
  INSERT_SLA_BREACH_SPAN_SQL,
  SELECT_SLA_BREACHED_NODES_SQL,
  SLA_BREACH_SPAN_KIND,
  slaBreachPayload,
  slaBreachSpanId,
} from "./sla-scan.util";
import {
  AGENT_RUN_ERROR_CODES,
  NODE_LEASE_TTL_SECONDS,
  SELECT_RUNNING_NODES_SQL,
  SELECT_RUNNING_WAITING_NODES_SQL,
  WAITING_NODE_TYPES,
  asText,
  needsLeaseRenewal,
  resolveNodeReconcileGraceMs,
  resolveNodeReconcileLimit,
  timeOf,
  tokenOf,
} from "./transport-support.util";
import { SELECT_RUNNING_SCRIPT_NODES_SQL } from "./script-sop-support.util";

/** script/sop 的扫描行（与 agent 行同形，另外带 taskId 锚点）。 */
interface RunningScriptNodeRow {
  nodeRunId: string;
  attempt: number | string;
  startedAt: Date | string | null;
  taskId: string | null;
  agentRunId: string;
  leaseId: string | null;
  fencingToken: string | null;
  expiresAt: Date | string | null;
}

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

/** 等待外部事实的节点行（与 `RunningNodeRow` 同租约投影，用于续租心跳）。 */
interface RunningWaitingNodeRow {
  nodeRunId: string;
  attempt: number | string;
  leaseId: string | null;
  fencingToken: string | null;
  expiresAt: Date | string | null;
}

/**
 * P4-D · 节点对账 reconciler（`@Cron` + LeaderGate + guardedCron）。
 *
 * ## 对账范围
 *   ① **钩子丢失**：会话已在别的进程/别的时刻收敛到终态，而 `finish` 的旁路
 *      钩子因崩溃、进程重启、模块重装而没跑（钩子缺席是**合法**装配形态，
 *      存量单测就是这么装的）⇒ 节点会永远停在 running；
 *   ② **租约过期**：节点租约 TTL 300s 而 `employee_run` 的 wallClock 默认 30min，
 *      长跑必须心跳续租，否则会被自己的 fencing 拒绝写。
 *   ③ **历史运行**：旧版已经写入 graph.end 的图，需按终态事实恢复结束时间及状态。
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
  private runCursor?: RunCompletionCursor;

  /**
   * 闸门自愈的预算桩：手工装配（只装部分 provider 的单测/集成）可能没有预算服务。
   * 生产 DI 恒注入；缺失时收口照样落终态，那笔预留由
   * `OrchestrationBudgetReclaimSweepService` 回收（已提交的终态事实不回滚）。
   */
  private static readonly NO_BUDGET = {
    settle: () => Promise.resolve(undefined),
    release: () => Promise.resolve(undefined),
  } as unknown as Pick<OrchBudgetPort, "settle" | "release">;

  constructor(
    private readonly dataSource: DataSource,
    private readonly completion: AgentNodeCompletionService,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort | null = null,
    /**
     * 升级待处置通知（P4-E 接线）：缺失时升级照旧落库，只是没人被叫醒
     * （手工装配的单测/集成是合法形态，与 `leaderGate` / `budget` 同款）。
     */
    @Optional()
    private readonly escalationNotifier: OrchestrationEscalationNotifierService | null = null,
    /** A2A P0-2：领域事件总线（缺席即不发布，与上面两个 @Optional 同款 fail-safe）。 */
    @Optional()
    private readonly eventBus: DomainEventBus | null = null,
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
   * 四条处置（顺序即语义：SLA 升级 → script/sop 执行行 → 闸门自愈 → 会话状态
   * 收敛/续租）：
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
    // ⚠️ SLA 升级必须**先**跑：升级后的节点不再是 running，
    // `SELECT_RUNNING_NODES_SQL` 那条路因此看不到它 ⇒ 同一条节点不会在同一拍里
    // 既被「SLA 升级」又被「对账判死/续租」各写一次。两段复用同一个 `now`，
    // 一拍内只有一个判定基准。
    await this.sweepSlaBreaches(now, overrides);

    const limit = resolveNodeReconcileLimit(overrides);
    const graceMs = resolveNodeReconcileGraceMs(overrides);
    const result: NodeReconcileSweepResult = {
      scanned: 0,
      reconciled: [],
      failed: [],
      renewed: [],
      skipped: 0,
    };

    // P4-D T2：script/sop 的候选集合与 agent 节点不相交（见扫描 SQL 头注），
    // 先跑这一支——它们的判定事实源是 task_executions，不涉及会话状态。
    await this.reconcileScriptSopNodes(now, limit, result);

    // P4-E：闸门节点（human_approval / wait_event）的「决定已落库、节点仍 running」
    // 自愈。候选集与上面三条**刻意分开**（见 gate-reconcile-support.util.ts 头注）：
    // 它认的是「决定已终态」，不是「载体在途 / 期限已过」。
    await this.reconcileGateNodes(now, limit, result);

    // ORCH-03：闸门 / merge 等外部事实的节点不在会话扫描集合内，主扫描不会续
    // 它们的租约；等待期远长于 300s TTL 时必须由本拍心跳续租，否则人工处置 /
    // 事件上报 / brain 回写会被 fencing 判 `lease_missing`。
    await this.renewWaitingNodeLeases(now, limit, result);

    const rows = rowsOf<RunningNodeRow>(
      await this.dataSource.query(SELECT_RUNNING_NODES_SQL, [limit]),
    );
    result.scanned += rows.length;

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
    // 存量图在节点心跳之后独立修复。游标只影响扫描顺序，进程重启可安全重扫。
    try {
      this.runCursor = await reconcileCompletedRuns(
        this.dataSource,
        limit,
        this.runCursor,
        (message) => this.logger.warn(message),
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration run recovery scan failed: ${String(err)}`,
      );
    }
    return result;
  }

  /**
   * SLA 超时收口：`running` 且 `sla_at` 已过 ⇒ 条件写 `escalated` + 一条违约 span。
   *
   * 与 `reconcileOnce` 的另外三条处置**互不重叠**：这里只认
   * `state = 'running' AND sla_at < now`，升级成功后节点就不在 running 了。
   *
   * 超时动作**只有升级**：不释放租约、不结算/释放预算、不改 attempt、不入队重试。
   * 违约是「要人来接手」的信号，收口由人 cancel / takeover 决定
   * （自动重试只会把同一条卡住的路径再跑一遍）。
   *
   * 幂等：同一节点重复扫到只升一次（条件写 `state = 'running'`），escalated 之后
   * 再扫是 0 行 ⇒ `skipped`；并发两轮只留 1 条 span（span_id 确定性 + 唯一索引）。
   *
   * span 的 `kind` 为什么是闭集里的 `intervention`（以及将来独立成
   * `node.sla_breached` 需要一条迁移同时扩 CHECK 与实体常量），见
   * `sla-scan.util.ts` 文件头的取舍说明。
   */
  async sweepSlaBreaches(
    now: Date = new Date(),
    overrides: NodeReconcileSweepOptions = {},
  ): Promise<SlaBreachSweepResult> {
    const limit = resolveNodeReconcileLimit(overrides);
    const result: SlaBreachSweepResult = {
      scanned: 0,
      escalated: [],
      skipped: 0,
      failed: [],
    };

    const rows = rowsOf<SlaBreachedNodeRow>(
      await this.dataSource.query(SELECT_SLA_BREACHED_NODES_SQL, [now, limit]),
    );
    result.scanned = rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      try {
        const escalated = await this.escalateBreachedNode(row, now);
        if (!escalated) {
          // 并发输家 / 已不在 running：正常让位，不写 span、不动租约与预算。
          result.skipped += 1;
          continue;
        }
        result.escalated.push({ nodeRunId, spanId: escalated.spanId });
        // A2A P0-2：升级落库（条件写赢家 + span 已提交）之后才对发布——订阅方
        // 按 nodeRunId 回查时能看到 escalated 状态本身。旁路 fail-open：
        // 发布失败只 warn，绝不回滚升级事实，也不阻断下面的通知。
        this.emitSessionEscalated(row);
        // S3-1：SLA 违约只在条件写 escalated 赢方 +1（并发输家/已不在 running 走 skipped，不计）。
        recordRuntime("autoflow_orchestration_node_sla_breach_total");
        this.logger.warn(
          `Orchestration node ${nodeRunId} escalated: SLA breached at ` +
            `${escalated.slaAt} (breachedAt=${now.toISOString()})`,
        );
        // 升级落库之后才通知：通知服务自身 fail-open（不抛），坏了也不回滚升级。
        // 同一 node_run + attempt 的重复升级由服务侧的 result 判据去重。
        await this.escalationNotifier?.notifyEscalation({
          nodeRunId,
          runId: String(row.runId),
          attempt: Number(row.attempt),
          slaAt: escalated.slaAt,
          breachedAt: now,
        });
      } catch (err: unknown) {
        result.failed.push({
          nodeRunId,
          reason: err instanceof Error ? err.message : String(err),
        });
        this.logger.warn(
          `Orchestration node SLA escalation skipped ${nodeRunId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return result;
  }

  /**
   * A2A P0-2：发布 `agent.session.escalated`（旁路，fail-open）。
   *
   * 载荷只带**升级事实**（节点 / run / attempt / 原因 / 时刻），不带违约输入快照与
   * 会话正文——这条事件会经 event_outbox 落库并外发第三方。`sessionId` 在本扫描的
   * 投影里拿不到（`SELECT_SLA_BREACHED_NODES_SQL` 只带节点与 trace 列），订阅方按
   * nodeRunId 回查即可，故该键缺省（「有则带」契约见 domain-events.ts）。
   */
  private emitSessionEscalated(row: SlaBreachedNodeRow): void {
    if (!this.eventBus) return;
    const traceId = asText(row.traceId);
    try {
      const payload: AgentSessionEscalatedEventPayload = {
        nodeRunId: String(row.nodeRunId),
        runId: String(row.runId),
        attempt: Number(row.attempt),
        reason: "sla_breached",
        escalatedAt: new Date().toISOString(),
        ...(traceId ? { traceId } : {}),
      };
      this.eventBus.emit(DOMAIN_EVENTS.AGENT_SESSION_ESCALATED, payload);
    } catch (err: unknown) {
      this.logger.warn(
        `agent.session.escalated emit failed (bypass): nodeRun=${String(row.nodeRunId)} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 单节点升级（条件写 + span 同事务）。
   *
   * 返回 `null` = 本轮没赢（条件写 0 行），调用方计入 `skipped`；
   * 返回 span 句柄 = 真的把 `running` 改成了 `escalated`。
   */
  private async escalateBreachedNode(
    row: SlaBreachedNodeRow,
    now: Date,
  ): Promise<{ spanId: string; slaAt: string | null } | null> {
    const nodeRunId = String(row.nodeRunId);
    return this.dataSource.transaction(async (manager) => {
      const won = rowsOf<{ slaAt?: Date | string | null }>(
        await manager.query(ESCALATE_SLA_BREACH_SQL, [
          nodeRunId,
          now.toISOString(),
        ]),
      )[0];
      if (!won) return null;

      const spanId = slaBreachSpanId(nodeRunId);
      const slaAt = won.slaAt instanceof Date ? won.slaAt : row.slaAt;
      const traceId = asText(row.traceId) ?? asText(row.runId) ?? nodeRunId;
      await manager.query(INSERT_SLA_BREACH_SPAN_SQL, [
        traceId,
        spanId,
        String(row.runId),
        nodeRunId,
        SLA_BREACH_SPAN_KIND,
        JSON.stringify(slaBreachPayload(row, now)),
        now,
      ]);

      return {
        spanId,
        slaAt: slaAt instanceof Date ? slaAt.toISOString() : (slaAt ?? null),
      };
    });
  }

  /**
   * P4-D · T2：`script` / `sop` 节点按 `task_executions` 终态收口。
   *
   * 与 agent 分支完全独立的候选集合（见 `SELECT_RUNNING_SCRIPT_NODES_SQL` 的
   * 头注）：脚本节点没有会话，「未绑定会话即失败」的判据对它们不成立。这里的
   * 每一步都走 `AgentNodeCompletionService.reconcileTaskExecution`——赢家判据、
   * 检查点、span、预算与租约收口全部复用 agent 路径，不复制第二套回写。
   */
  private async reconcileScriptSopNodes(
    now: Date,
    limit: number,
    result: NodeReconcileSweepResult,
  ): Promise<void> {
    let rows: RunningScriptNodeRow[];
    try {
      rows = rowsOf<RunningScriptNodeRow>(
        await this.dataSource.query(SELECT_RUNNING_SCRIPT_NODES_SQL, [limit]),
      );
    } catch (err: unknown) {
      // 一条扫描语句失败不该让整轮停摆（agent 分支的候选已经跑完）。
      this.logger.warn(
        `Orchestration script node scan failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    result.scanned += rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      try {
        const reconciled = await this.completion.reconcileTaskExecution({
          nodeRunId,
          attempt: Number(row.attempt),
          fencingToken: tokenOf(row.fencingToken),
          reason: "reconciler:task_execution",
          now,
        });
        result.reconciled.push({ nodeRunId, action: reconciled.action });
        const stillRunning =
          reconciled.action === "noop_task_running" ||
          reconciled.action === "noop_task_anchor_missing";
        if (
          stillRunning &&
          row.leaseId &&
          needsLeaseRenewal(row.expiresAt, now)
        ) {
          await this.renewLease(row.leaseId, tokenOf(row.fencingToken), result);
        }
      } catch (err: unknown) {
        result.failed.push({
          nodeRunId,
          reason: err instanceof Error ? err.message : String(err),
        });
        this.logger.warn(
          `Orchestration script node reconcile skipped ${nodeRunId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * P4-E · 闸门节点的自愈收口（decided-but-running / delivered-but-running）。
   *
   * 与其它三条扫描的**唯一**交集是「都只碰 running 节点」；判据完全不同：
   *   · 这里要求「收口的决定已经落库」（审批单 decided/applied、事件投递回执
   *     delivered），节点却还是 running ⇒ 没有任何人还会来收口；
   *   · 收口本身走 `finalizeGateNode`——与人工处置逐字同语义，不复制终态 SQL。
   *
   * 整条扫描各自 try/catch（连同 `reconcileDecidedGates` 内部的逐节点 try）：
   * 自愈出问题时其余三条扫描照常完成。
   */
  private async reconcileGateNodes(
    now: Date,
    limit: number,
    result: NodeReconcileSweepResult,
  ): Promise<void> {
    try {
      const sweep = await reconcileDecidedGates(
        {
          dataSource: this.dataSource,
          budget: this.budget ?? OrchestrationNodeReconcilerService.NO_BUDGET,
          leases: this.leases,
          warn: (message: string) => this.logger.warn(message),
          eventBus: this.eventBus ?? null,
        },
        { limit, now },
      );
      result.scanned += sweep.scanned;
      result.skipped += sweep.skipped;
      for (const healed of sweep.healed) {
        result.reconciled.push({
          nodeRunId: healed.nodeRunId,
          action: healed.nodeState === "succeeded" ? "succeeded" : "failed",
        });
      }
      for (const failed of sweep.failed) {
        result.failed.push({
          nodeRunId: failed.nodeRunId,
          reason: failed.reason,
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration gate self-heal pass failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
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

  /**
   * ORCH-03 · 等待外部事实节点的租约心跳。
   *
   * 与 agent / script-sop 主扫描同一口径：剩余 TTL 进入续租窗口（< 150s）才续，
   * 每条独立 try/catch；续不上（已被接管 / 已过期）只告警交下一拍，不回滚任何
   * 终态事实。候选集是 `WAITING_NODE_TYPES` 三类 running 节点，与会话扫描互不相交。
   */
  private async renewWaitingNodeLeases(
    now: Date,
    limit: number,
    result: NodeReconcileSweepResult,
  ): Promise<void> {
    let rows: RunningWaitingNodeRow[];
    try {
      rows = rowsOf<RunningWaitingNodeRow>(
        await this.dataSource.query(SELECT_RUNNING_WAITING_NODES_SQL, [
          WAITING_NODE_TYPES,
          limit,
        ]),
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration waiting-node lease scan failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    result.scanned += rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      try {
        if (!row.leaseId || row.fencingToken === null) continue;
        if (!needsLeaseRenewal(row.expiresAt, now)) continue;
        await this.renewLease(row.leaseId, tokenOf(row.fencingToken), result);
      } catch (err: unknown) {
        result.failed.push({
          nodeRunId,
          reason: err instanceof Error ? err.message : String(err),
        });
        this.logger.warn(
          `Orchestration waiting-node lease renew skipped ${nodeRunId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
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
