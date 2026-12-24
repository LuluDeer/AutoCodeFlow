import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import type { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  ORCH_BUDGET_PORT,
  ORCH_LEASE_PORT,
  type OrchBudgetPort,
  type OrchLeasePort,
} from "../dispatch/employee-lease-budget.port";
import type { OrchestrationDispatchAgentNodeInput } from "../dispatch/orchestration-dispatch.port";
import { isObject, rowsOf } from "../join/orchestration-shared.util";
import { keyNames } from "../trace-writer.util";
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import { recordWaitEventDeliveryReceipt } from "./gate-reconcile-support.util";
import {
  canMachineReportNode,
  gateReportedBy,
  type GateMachineReporter,
} from "./gate-machine-report.util";
import {
  finalizeGateNode,
  gateCheckpointAnchor,
  GATE_AWAIT_CHECKPOINT_KIND,
  GATE_ERROR_CODES,
  loadGateNodeRun,
  registerGateCheckpoint,
  resolveEventKey,
  resolveGateDeadline,
  type GateFinalizeDeps,
} from "./node-gate-support.util";
import type { OrchestrationNodeRoute } from "./script-sop-transport.adapter";
import {
  SELECT_ACTIVE_LEASE_SQL,
  SELECT_LATEST_CHECKPOINT_SQL,
  asText,
  tokensEqual,
} from "./transport-support.util";

export interface WaitEventDeliverInput {
  nodeRunId: string;
  /** 事件键（必须与注册时一致，否则 409 零写入）。 */
  eventKey: string;
  /** 事件载荷：整体落 `node_run.result.eventPayload`（节点的数据面输出）。 */
  payload?: Record<string, unknown>;
  /** 显式 attempt：与节点当前 attempt 不一致即 409（旧轮次的事件不推进新轮）。 */
  attempt?: number;
  /** 上报方持有的 fencing token（可选；给出时必须与 active 租约一致）。 */
  fencingToken?: string | number | null;
  /** 事件到达时刻（缺省 now；测试可注入以保证确定性）。 */
  receivedAt?: Date;
  /**
   * 上报主体（机器面，缺省 = 人工 JWT 面）。
   *
   * 给出时本方法多做两件事，且**都在既有事实之上**（零迁移、无新表新列）：
   *   1. 跨租户判定：key 属主 `userId` 必须等于 `node_run.owner_user_id`
   *      ⇒ 否则 403 零写入（在读到节点行之后判，故不会掩盖 404）；
   *   2. 来源留痕：`node_run.result.reportedBy` 记 `api-key:<prefix>#<id>`。
   * 人工面不传，result 形状与行为逐字节不变。
   */
  reporter?: GateMachineReporter | null;
}

export interface WaitEventDeliverResult {
  action: "succeeded" | "idempotent_terminal";
  nodeRunId: string;
  attempt: number;
  nodeState: string;
  eventKey: string;
  checkpointSeq: number | null;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

/**
 * P4-D · `wait_event` 节点的真传输（事件键 + 超时，输出事件载荷）。
 *
 * ## 事实面
 * 「在等某个事件」这件事落在 `agent_checkpoint`（`kind='await_approval'`，
 * `cursor.eventKey` + `cursor.slaAt`），**不改节点状态**：节点保持 `running`，
 * 直到事件到达（`succeeded`）或被 SLA 扫描升级（`escalated`）。
 *
 * ## 为什么不用 `event-subscriptions` 那套
 * 那个模块是**出站** Webhook 订阅 + outbox（订阅方是我们，事件是往外发的）。
 * 闸门需要的是**入站**事实：外部系统把事件交给编排（HTTP 路由在
 * `orchestration-node-gate.controller.ts`）。为它改造成双向总线会动既有投递语义，
 * 故这里只做「登记 + 收单 + 幂等推进」，不新造第二套事件总线。
 *
 * ## 幂等
 * 同一事件重复到达：第一次把节点推进到 `succeeded`（载荷落 `node_run.result`），
 * 之后每次都命中「已终态且 `result.eventKey` 相同」⇒ `idempotent_terminal`，
 * 零写入（不二次结算、不二次写检查点）。并发重复到达由 node_run 行锁串行化。
 *
 * ## 超时
 * 不做自己的超时器：`sla_at` 由 `start`（`orchestration_node.sla_ms`）或节点配置
 * 推导后回填，超时收口沿用上一批的 `sweepSlaBreaches`
 * （`running → escalated`，不释租约、不结算预算、不自动重试）。迟到的事件
 * 落在 `escalated` 节点上 ⇒ 409 零写入（不把人工待接管的事件偷偷放行）。
 */
@Injectable()
export class WaitEventTransportAdapter {
  private readonly logger = new Logger(WaitEventTransportAdapter.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORCH_BUDGET_PORT)
    private readonly budget: OrchBudgetPort,
    @Inject(ORCH_LEASE_PORT)
    private readonly leases: OrchLeasePort,
    private readonly completion: AgentNodeCompletionService,
    /** A2A P0-2（W3-7）：领域事件总线（缺席即不发布，fail-safe）。 */
    @Optional()
    private readonly eventBus?: DomainEventBus,
  ) {}

  /** 端口分流进来的入口：登记事件键 + 期限，**保持节点 running**。 */
  async dispatchWaitEventNode(
    input: OrchestrationDispatchAgentNodeInput,
    node: OrchestrationNodeRoute,
  ): Promise<void> {
    const nodeRow = await loadGateNodeRun(this.dataSource, input.nodeRunId);
    if (!nodeRow) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
      });
    }
    if (nodeRow.state !== "running") {
      return;
    }
    const attempt = Number(nodeRow.attempt);
    if (Number.isInteger(attempt) && attempt !== input.attempt) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        attempt,
        requestedAttempt: input.attempt,
        reason: "attempt_mismatch",
      });
    }

    const config = isObject(node.config) ? node.config : {};
    const eventKey = resolveEventKey(config, nodeRow.inputSnapshot);
    if (!eventKey) {
      // 没有事件键的等待等于「永不唤醒」：宁可判死也不留一个看不见的挂起。
      await this.failTransport(
        input,
        GATE_ERROR_CODES.eventKeyMissing,
        "wait_event_key_missing",
      );
      return;
    }
    const deadline = resolveGateDeadline(
      nodeRow.slaAt,
      config,
      nodeRow.startedAt,
    );
    if (!deadline) {
      await this.failTransport(
        input,
        GATE_ERROR_CODES.eventSlaMissing,
        "wait_event_sla_missing",
      );
      return;
    }

    await registerGateCheckpoint(this.dataSource, {
      gate: "wait_event",
      nodeRunId: input.nodeRunId,
      attempt,
      fencingToken: this.fencingTokenOf(input),
      slaAt: deadline,
      payload: {
        gate: "wait_event",
        eventKey,
        slaAt: deadline.toISOString(),
        nodeKey: node.nodeKey ?? null,
      },
      prepare: async () => ({
        eventKey,
        approvalKey: gateCheckpointAnchor(
          "wait_event",
          input.nodeRunId,
          attempt,
        ),
      }),
    });
  }

  /**
   * 事件到达。**唯一**能把 `wait_event` 节点推进到 `succeeded` 的入口。
   *
   * 判定顺序：事件键非空 → 节点存在 → attempt 一致 → 事件键与登记一致 →
   * 节点仍 running（否则按幂等/409 收口）→ 投递回执 → 终态写。
   *
   * 回执先于终态写是**刻意**的（与 `recordWaitEventDeliveryReceipt()` 同一形状）：
   * 事件已到达这件事必须先有持久事实，收口事务失败时 `reconcileDecidedGates()`
   * 才有得扫；反过来写就只剩一条谁都不会再看的 running 节点。
   */
  async deliverEvent(
    input: WaitEventDeliverInput,
  ): Promise<WaitEventDeliverResult> {
    const nodeRunId = asText(input?.nodeRunId);
    const eventKey = asText(input?.eventKey);
    if (!nodeRunId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "nodeRunId 必须是非空字符串",
      });
    }
    if (!eventKey) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "eventKey 必须是非空字符串",
      });
    }

    const node = await loadGateNodeRun(this.dataSource, nodeRunId);
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, { nodeRunId });
    }
    // 机器面：租户边界**先于**任何终态/幂等判定——非属主的 key 连「这个节点
    // 现在是什么状态」都不该从响应里读出来（403 与 404/409 的区别只对属主可见）。
    // 人工面不传 reporter ⇒ 本节零改动（ADMIN 处置语义维持在 controller 角色层）。
    const reporter = input.reporter ?? null;
    if (reporter) {
      const verdict = canMachineReportNode(reporter, node.ownerUserId);
      if (!verdict.allowed) {
        throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED, {
          nodeRunId,
          apiKeyId: reporter.apiKeyId,
          reporterUserId: reporter.userId,
          nodeOwnerUserId: node.ownerUserId ?? null,
          reason: verdict.reason,
        });
      }
    }
    const reportedBy = gateReportedBy(reporter);
    const attempt = Number(node.attempt);
    if (
      input.attempt !== undefined &&
      input.attempt !== null &&
      Number(input.attempt) !== attempt
    ) {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        attempt,
        requestedAttempt: Number(input.attempt),
        reason: "attempt_mismatch",
      });
    }

    // 凭据先判：显式 token 与 active 租约不一致 = 旧持有者，零写入。
    if (input.fencingToken !== undefined && input.fencingToken !== null) {
      const current = rowsOf<{ fencingToken: string }>(
        await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
      )[0];
      if (!current || !tokensEqual(input.fencingToken, current.fencingToken)) {
        throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
          nodeRunId,
          reason: current ? "token_mismatch" : "lease_missing",
        });
      }
    }

    if (node.state !== "running") {
      // 已终态：只有「同键且已成功」才是幂等重放；escalated/failed 上的迟到
      // 事件一律 409（不能把人工待接管的节点偷偷放行）。
      const deliveredKey = await this.readDeliveredKey(nodeRunId);
      if (node.state === "succeeded" && deliveredKey === eventKey) {
        return {
          action: "idempotent_terminal",
          nodeRunId,
          attempt,
          nodeState: node.state,
          eventKey,
          checkpointSeq: null,
          budgetOp: null,
          leaseReleased: false,
        };
      }
      throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
        nodeRunId,
        attempt,
        nodeState: node.state,
        eventKey,
        reason: "gate_already_resolved",
      });
    }

    // 仍然 running：等待事实必须存在且事件键一致，否则说明这根本不是
    // 一个已登记的 wait_event 闸门（未注册 / 键不符），零写入拒绝。
    // 与审批路径同一口径：SLA 已过但扫描还没跑到（最长约 2 分钟窗）时，迟到
    // 事件同样 fail-closed 409，不把已过期的等待偷偷放行（ORCH-04）。
    const slaAtMs = this.timeOf(node.slaAt);
    if (slaAtMs !== null && slaAtMs <= Date.now()) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        attempt,
        reason: "event_expired",
        errorCode: GATE_ERROR_CODES.eventExpired,
        slaAt: node.slaAt,
      });
    }
    const gate = await this.loadAwaitCheckpoint(nodeRunId, attempt);
    if (!gate) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        attempt,
        reason: "gate_not_registered",
      });
    }
    const registeredKey = asText(gate.cursor.eventKey);
    if (registeredKey !== eventKey) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        attempt,
        reason: GATE_ERROR_CODES.eventKeyMismatch,
        eventKey,
        registeredKey,
      });
    }

    const lease = rowsOf<{ fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    const receivedAt = input.receivedAt ?? new Date();
    const payload = isObject(input.payload) ? input.payload : {};
    // 先落回执再收口：两段写之间的失败留下一张可自愈的事实，而不是僵尸节点。
    await recordWaitEventDeliveryReceipt(this.dataSource, {
      nodeRunId,
      attempt,
      eventKey,
      eventPayload: payload,
      receivedAt,
    });
    const outcome = await finalizeGateNode(this.deps(), {
      nodeRunId,
      attempt,
      nodeState: "succeeded",
      errorCode: null,
      result: {
        gate: "wait_event",
        eventKey,
        eventPayload: payload,
        receivedAt: receivedAt.toISOString(),
        attempt,
        // 机器面来源（人工面不传 reporter ⇒ 键不出现，形状不变）。
        ...(reportedBy ? { reportedBy } : {}),
      },
      cursor: {
        gate: "wait_event",
        eventKey,
        approvalKey: gateCheckpointAnchor("wait_event", nodeRunId, attempt),
        receivedAt: receivedAt.toISOString(),
        ...(reportedBy ? { reportedBy } : {}),
      },
      payload: {
        gate: "wait_event",
        eventKey,
        attempt,
        receivedAt: receivedAt.toISOString(),
        payloadKeys: keyNames(payload),
      },
      reason: "wait_event_delivered",
      fencingToken: lease?.fencingToken ?? null,
    });

    if (!outcome.won) {
      // 让位：并发另一个投递已赢，或 SLA 扫描刚把它升成 escalated。
      const fresh = await loadGateNodeRun(this.dataSource, nodeRunId);
      const deliveredKey = await this.readDeliveredKey(nodeRunId);
      if (fresh?.state === "succeeded" && deliveredKey === eventKey) {
        return {
          action: "idempotent_terminal",
          nodeRunId,
          attempt,
          nodeState: "succeeded",
          eventKey,
          checkpointSeq: null,
          budgetOp: null,
          leaseReleased: false,
        };
      }
      throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
        nodeRunId,
        attempt,
        nodeState: fresh?.state ?? null,
        eventKey,
        reason: "gate_already_resolved",
      });
    }

    return {
      action: "succeeded",
      nodeRunId,
      attempt,
      nodeState: "succeeded",
      eventKey,
      checkpointSeq: outcome.checkpointSeq,
      budgetOp: outcome.budgetOp,
      leaseReleased: outcome.leaseReleased,
    };
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  private deps(): GateFinalizeDeps {
    return {
      dataSource: this.dataSource,
      budget: this.budget,
      leases: this.leases,
      warn: (message: string) => this.logger.warn(message),
      eventBus: this.eventBus ?? null,
    };
  }

  private async loadAwaitCheckpoint(
    nodeRunId: string,
    attempt: number,
  ): Promise<{ seq: number; cursor: Record<string, unknown> } | null> {
    const row = rowsOf<{ kind: string; seq: number | string; cursor: unknown }>(
      await this.dataSource.query(SELECT_LATEST_CHECKPOINT_SQL, [
        nodeRunId,
        attempt,
      ]),
    )[0];
    if (!row || row.kind !== GATE_AWAIT_CHECKPOINT_KIND) return null;
    return {
      seq: Number(row.seq),
      cursor: isObject(row.cursor) ? row.cursor : {},
    };
  }

  /** 已投递的事件键（`node_run.result.eventKey`）——幂等重放的判据。 */
  private async readDeliveredKey(nodeRunId: string): Promise<string | null> {
    const row = rowsOf<{ result: Record<string, unknown> | null }>(
      await this.dataSource.query(
        `SELECT "result" FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
        [nodeRunId],
      ),
    )[0];
    return isObject(row?.result) ? asText(row.result.eventKey) : null;
  }

  private fencingTokenOf(
    input: OrchestrationDispatchAgentNodeInput,
  ): string | null {
    const raw = input?.lease?.fencingToken;
    if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) {
      return String(raw);
    }
    return null;
  }

  /** 时间值 → 毫秒；非法返回 null（与审批路径同一解析口径）。 */
  private timeOf(value: Date | string | null | undefined): number | null {
    if (value instanceof Date) {
      return Number.isFinite(value.getTime()) ? value.getTime() : null;
    }
    if (typeof value === "string") {
      const at = new Date(value).getTime();
      return Number.isFinite(at) ? at : null;
    }
    return null;
  }

  /** 注册期的 fail-closed：先让节点收敛成 failed，再让 dispatch 记一条失败。 */
  private async failTransport(
    input: OrchestrationDispatchAgentNodeInput,
    errorCode: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.completion.failTransport({
        nodeRunId: input.nodeRunId,
        attempt: input.attempt,
        fencingToken: input.lease?.fencingToken ?? null,
        errorCode,
        reason,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "Orchestration wait_event fail-closed converge failed: nodeRun=" +
          input.nodeRunId +
          " reason=" +
          reason +
          " — " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
