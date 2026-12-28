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
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import {
  APPLY_GATE_TICKET_SQL,
  DECIDE_GATE_TICKET_SQL,
  GATE_ADVISORY_LOCK_SQL,
  GATE_APPROVAL_OPTIONS,
  GATE_DECISION_KIND,
  GATE_ERROR_CODES,
  GATE_SUBJECT_TYPE,
  INSERT_GATE_TICKET_SQL,
  finalizeGateNode,
  gateCheckpointAnchor,
  gateDecisionToNodeState,
  gateSubjectId,
  isRedGrade,
  loadGateAgentRun,
  loadGateNodeRun,
  loadGateTicket,
  registerGateCheckpoint,
  resolveGateDeadline,
  type GateFinalizeDeps,
} from "./node-gate-support.util";
import type { OrchestrationNodeRoute } from "./script-sop-transport.adapter";
import {
  AGENT_RUN_ERROR_CODES,
  SELECT_ACTIVE_LEASE_SQL,
  asText,
  tokensEqual,
} from "./transport-support.util";

/** 人工闸门的处置角色（红档只允许 ADMIN 做最终批准人）。 */
export const GATE_ROLE_ADMIN = "admin";

/** 草稿问题文案的兜底（节点未给 `config.question` 时）。 */
const DEFAULT_QUESTION = "是否批准该编排节点继续执行？";

export interface GateApprovalActor {
  /** 处置主体（JWT `sub`/`username`），写进 span / 结果留痕。 */
  principal?: string | null;
  /** 主体角色（`admin`/`user`）：红档必须是 ADMIN。 */
  role?: string | null;
}

export interface GateApprovalDecideInput {
  nodeRunId: string;
  /** 处置针对的 attempt；缺省取节点当前 attempt（显式给出时不一致即 409）。 */
  attempt?: number;
  decision: "allow" | "deny";
  rationale: string;
  actor?: GateApprovalActor;
  /** 处置方持有的 fencing token；给出时必须与 active 租约一致，否则 409。 */
  fencingToken?: string | number | null;
}

export interface GateApprovalDecideResult {
  action: "succeeded" | "failed" | "idempotent_terminal";
  nodeRunId: string;
  attempt: number;
  nodeState: string;
  decisionId: string | null;
  checkpointSeq: number | null;
  budgetOp: "settle" | "release" | null;
  leaseReleased: boolean;
}

/**
 * P4-D · `human_approval` 节点的真传输（审批单 + SLA，输出 allow / deny）。
 *
 * ## 接线：把「等待」落成两个事实，而不是把节点标成跑完
 * `start` 已经把节点拉到 `running` 并写了 `sla_at`。本适配器只做三件事：
 *  ① 建**审批单**（`employee_decision`，`options=[allow,deny]`，红档
 *    `needs_human=true`）；
 *  ② 写 **`await_approval` 检查点**（`cursor` 里放审批锚点 / 单据 id / 期限）与
 *    一条 `checkpoint.write` span；
 *  ③ **不改节点状态**——它就是「在等」，把它标 succeeded 等于假装审批已经过了。
 *
 * ## 终态只由处置动作（或 SLA 升级）产生
 * approve ⇒ `succeeded` + `node_done` + `node.end` + 预算结算 + 释放租约；
 * deny ⇒ `failed` + `node_failed` + 预算退回 + 释放租约；超时 ⇒ 由上一批的
 * `sweepSlaBreaches` 升成 `escalated`（本适配器**不**参与，也就不会误结算）。
 *
 * ## fail-closed 的三条硬线
 *   · 没有期限（`sla_at` 与配置都推不出）⇒ 直接 `failTransport` 判死：
 *     没有期限的闸门会永远挂着，比失败更糟；
 *   · 处置角色不是 ADMIN 而单据是红档 ⇒ 403 `ORCH_INTERVENTION_UNAUTHORIZED`，
 *     零写入；
 *   · 过期单 / 旧 attempt / 旧 fencing token / 已终态节点 ⇒ 409，零写入
 *     （重复的同向处置例外：按幂等返回已有终态，绝不二次结算）。
 */
@Injectable()
export class HumanApprovalTransportAdapter {
  private readonly logger = new Logger(HumanApprovalTransportAdapter.name);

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

  /** 端口分流进来的入口：建单 + 写等待检查点，**保持节点 running**。 */
  async dispatchApprovalNode(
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
      // 已终态 / blocked / escalated：没有可接的等待位，零写入。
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
    const deadline = resolveGateDeadline(
      nodeRow.slaAt,
      config,
      nodeRow.startedAt,
    );
    if (!deadline) {
      await this.failTransport(
        input,
        GATE_ERROR_CODES.approvalSlaMissing,
        "human_approval_sla_missing",
      );
      return;
    }

    const agentRun = await loadGateAgentRun(
      this.dataSource,
      input.nodeRunId,
      attempt,
    );
    if (!agentRun) {
      await this.failTransport(
        input,
        AGENT_RUN_ERROR_CODES.transportSetupFailed,
        "gate_agent_run_missing",
      );
      return;
    }

    const redGrade = isRedGrade(config);
    const question = asText(config.question) ?? DEFAULT_QUESTION;
    const subjectId = gateSubjectId(input.nodeRunId, attempt);
    const fencingToken = this.fencingTokenOf(input);

    await registerGateCheckpoint(this.dataSource, {
      gate: "human_approval",
      nodeRunId: input.nodeRunId,
      attempt,
      fencingToken,
      slaAt: deadline,
      payload: {
        gate: "human_approval",
        question,
        redGrade,
        options: GATE_APPROVAL_OPTIONS.map((option) => option.key),
        slaAt: deadline.toISOString(),
      },
      prepare: async (manager) => {
        // 同一 (node_run, attempt) 的注册串行化：没有唯一索引可用时，
        // advisory lock 是「查已有单再插」唯一安全的写法。
        await manager.query(GATE_ADVISORY_LOCK_SQL, ["orch_gate:" + subjectId]);
        const existing = rowsOf<{ id: string }>(
          await manager.query(
            `SELECT "id" FROM "employee_decision"
               WHERE "subject_type" = $1 AND "subject_id" = $2
               ORDER BY "created_at" DESC, "id" DESC LIMIT 1`,
            [GATE_SUBJECT_TYPE, subjectId],
          ),
        )[0];
        if (existing) {
          return {
            decisionId: existing.id,
            approvalKey: gateCheckpointAnchor(
              "human_approval",
              input.nodeRunId,
              attempt,
            ),
          };
        }
        const inserted = rowsOf<{ id: string }>(
          await manager.query(INSERT_GATE_TICKET_SQL, [
            agentRun.employeeId,
            agentRun.cloneId,
            GATE_DECISION_KIND,
            GATE_SUBJECT_TYPE,
            subjectId,
            question,
            JSON.stringify(GATE_APPROVAL_OPTIONS),
            redGrade,
            deadline.toISOString(),
            asText(config.policyVersion),
          ]),
        )[0];
        if (!inserted) {
          throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
            nodeRunId: input.nodeRunId,
            reason: "approval_ticket_insert_failed",
          });
        }
        return {
          decisionId: inserted.id,
          approvalKey: gateCheckpointAnchor(
            "human_approval",
            input.nodeRunId,
            attempt,
          ),
        };
      },
    });
  }

  /**
   * 人工处置（allow / deny）。**唯一**能把 `human_approval` 节点推进到终态的入口。
   *
   * 顺序即语义：先按「租约/attempt」判凭据，再判等待是否仍成立（过期/已终态/
   * 非 pending），最后判角色；任何一条不成立都**零写入**抛出（405/403/409）。
   * 同向重复处置按幂等返回已有终态（不二次结算）；反向处置 409。
   */
  async decide(
    input: GateApprovalDecideInput,
  ): Promise<GateApprovalDecideResult> {
    const decision = this.decisionOf(input);
    const rationale = asText(input.rationale);
    if (!rationale) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "rationale 必须是非空字符串",
      });
    }
    const nodeRunId = asText(input.nodeRunId);
    if (!nodeRunId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "nodeRunId 必须是非空字符串",
      });
    }

    const node = await loadGateNodeRun(this.dataSource, nodeRunId);
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, { nodeRunId });
    }
    const attempt = Number(node.attempt);
    if (
      input.attempt !== undefined &&
      input.attempt !== null &&
      Number(input.attempt) !== attempt
    ) {
      // 旧 attempt 的处置：节点已经重试过，这次处置不能落到新一轮上。
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        attempt,
        requestedAttempt: Number(input.attempt),
        reason: "attempt_mismatch",
      });
    }

    const ticket = await loadGateTicket(this.dataSource, nodeRunId, attempt);
    if (!ticket) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        attempt,
        reason: GATE_ERROR_CODES.ticketMissing,
      });
    }

    // 已终态的处置先按幂等/冲突裁定：终态节点已经没有租约（终态即释放），
    // 若把「租约缺失」判在前面，重复点同意就会被误报成 409 FENCED。
    if (node.state !== "running" || ticket.status !== "proposed") {
      return this.settleAlreadyDecided(
        nodeRunId,
        attempt,
        decision,
        node.state,
        ticket,
      );
    }

    const now = Date.now();
    const slaAtMs = this.timeOf(ticket.slaAt ?? node.slaAt);
    if (slaAtMs !== null && slaAtMs <= now) {
      // 过期单 fail-closed：迟到的处置不能改终态（超时收口属于 SLA 升级那条路）。
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId,
        attempt,
        reason: "approval_expired",
        errorCode: GATE_ERROR_CODES.approvalExpired,
        slaAt: ticket.slaAt ?? node.slaAt,
      });
    }

    // 仍在 running 且等待仍成立：凭据（租约 / 显式 token）必须有效。
    const lease = rowsOf<{ id: string; fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    if (!lease) {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        reason: "lease_missing",
      });
    }
    if (
      input.fencingToken !== undefined &&
      input.fencingToken !== null &&
      !tokensEqual(input.fencingToken, lease.fencingToken)
    ) {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        reason: "token_mismatch",
      });
    }

    if (ticket.needsHuman && !this.isAdmin(input.actor)) {
      // 红档唯一最终批准人：非 ADMIN 一律拒绝（零写入）。
      throw new AppError(ErrorCode.ORCH_INTERVENTION_UNAUTHORIZED, {
        nodeRunId,
        attempt,
        decisionId: ticket.id,
        reason: "red_grade_requires_admin",
      });
    }

    const mapped = gateDecisionToNodeState(decision);
    const principal = asText(input.actor?.principal);
    const outcome = await finalizeGateNode(this.deps(), {
      nodeRunId,
      attempt,
      nodeState: mapped.nodeState,
      errorCode: mapped.errorCode,
      result: {
        gate: "human_approval",
        decision,
        decisionId: ticket.id,
        rationale,
        decidedBy: principal,
        redGrade: Boolean(ticket.needsHuman),
        attempt,
        errorCode: mapped.errorCode,
      },
      cursor: {
        gate: "human_approval",
        decisionId: ticket.id,
        approvalKey: gateCheckpointAnchor("human_approval", nodeRunId, attempt),
        decision,
      },
      payload: {
        gate: "human_approval",
        decision,
        decisionId: ticket.id,
        attempt,
        redGrade: Boolean(ticket.needsHuman),
      },
      reason: "human_approval_" + decision,
      fencingToken: lease.fencingToken,
      mutate: async (manager) => {
        const won = rowsOf<{ id: string }>(
          await manager.query(DECIDE_GATE_TICKET_SQL, [
            ticket.id,
            decision,
            rationale,
          ]),
        )[0];
        return Boolean(won);
      },
      afterTerminal: async (manager) => {
        await manager.query(APPLY_GATE_TICKET_SQL, [ticket.id]);
      },
    });

    if (!outcome.won) {
      // 让位：节点已不在 running（并发处置 / SLA 升级），或单据已被抢先处置。
      const fresh = await loadGateTicket(this.dataSource, nodeRunId, attempt);
      return this.settleAlreadyDecided(
        nodeRunId,
        attempt,
        decision,
        outcome.nodeState ?? node.state,
        fresh ?? ticket,
      );
    }

    return {
      action: mapped.nodeState === "succeeded" ? "succeeded" : "failed",
      nodeRunId,
      attempt,
      nodeState: mapped.nodeState,
      decisionId: ticket.id,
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

  private decisionOf(input: GateApprovalDecideInput): "allow" | "deny" {
    const raw = input?.decision;
    if (raw === "allow" || raw === "deny") return raw;
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "decision 必须是 allow 或 deny",
      actual: raw,
    });
  }

  private isAdmin(actor: GateApprovalActor | undefined): boolean {
    return (asText(actor?.role) ?? "").toLowerCase() === GATE_ROLE_ADMIN;
  }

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

  /** 端口入参里的 fencing token → 检查点凭据文本（非法值一律 null）。 */
  private fencingTokenOf(
    input: OrchestrationDispatchAgentNodeInput,
  ): string | null {
    const raw = input?.lease?.fencingToken;
    if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) {
      return String(raw);
    }
    return null;
  }

  /**
   * 已终态/已被处置的收口：
   *   · 同向（单据的 chosen 与本次决策一致且已 decided/applied）⇒ 幂等返回，
   *     **零写入**（不二次结算、不二次写检查点）；
   *   · 反向或单据仍未处置 ⇒ 409 `ORCH_INTERVENTION_ALREADY_RESOLVED`。
   */
  private settleAlreadyDecided(
    nodeRunId: string,
    attempt: number,
    decision: "allow" | "deny",
    nodeState: string,
    ticket: { id: string; status: string; chosen: string | null },
  ): GateApprovalDecideResult {
    const decided = ticket.status === "decided" || ticket.status === "applied";
    if (decided && ticket.chosen === decision) {
      return {
        action: "idempotent_terminal",
        nodeRunId,
        attempt,
        nodeState,
        decisionId: ticket.id,
        checkpointSeq: null,
        budgetOp: null,
        leaseReleased: false,
      };
    }
    throw new AppError(ErrorCode.ORCH_INTERVENTION_ALREADY_RESOLVED, {
      nodeRunId,
      attempt,
      decisionId: ticket.id,
      nodeState,
      status: ticket.status,
      chosen: ticket.chosen,
      reason: "gate_already_resolved",
    });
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
        "Orchestration human_approval fail-closed converge failed: nodeRun=" +
          input.nodeRunId +
          " reason=" +
          reason +
          " — " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
