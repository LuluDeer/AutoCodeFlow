import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { EmployeeBudgetService } from "../../employee/budget/employee-budget.service";
import { EmployeeLeaseService } from "../../employee/lease/employee-lease.service";
import { WAITING_FOR_APPROVAL_PREFIX } from "../../agent/runtime/agent-approval-waiting";
import { rowsOf } from "../join/orchestration-shared.util";
import { writeGraphEndIfComplete } from "../trace-writer.util";
import type {
  AgentNodeFinalizeResult,
  AgentNodeReconcileInput,
  AgentNodeReconcileResult,
  FailTransportInput,
  TaskExecutionReconcileInput,
} from "./dto/transport.dto";
import {
  SELECT_LATEST_ORCH_EXECUTION_SQL,
  SELECT_NODE_RUN_TASK_ANCHOR_SQL,
  mapTaskExecutionTerminal,
  resolveExecutionConclusion,
  resolveTaskAnchor,
} from "./script-sop-support.util";
import {
  UNKNOWN_NODE_USAGE,
  decideNodeBudgetSettlement,
  parseNodeUsageFacts,
  resolveNodeUsagePricing,
  type NodeUsageFacts,
} from "./node-usage-budget.util";
import {
  ADVANCE_NODE_CHECKPOINT_SEQ_SQL,
  AGENT_RUN_ERROR_CODES,
  FINALIZE_AGENT_RUN_SQL,
  FINALIZE_NODE_RUN_SQL,
  INSERT_CHECKPOINT_SQL,
  INSERT_NODE_END_SPAN_SQL,
  LOCK_NODE_RUN_SQL,
  SELECT_ACTIVE_LEASE_SQL,
  SELECT_BUDGET_RESERVED_SQL,
  SELECT_LATEST_CHECKPOINT_SQL,
  SELECT_RUN_TRACE_SQL,
  SELECT_SESSION_LAST_EVENT_SEQ_SQL,
  TERMINAL_SESSION_STATUSES,
  asText,
  checkpointKindFor,
  cursorApprovalKey,
  mapSessionTerminal,
  resolveNodeBudgetAmount,
  tokenOf,
  tokensEqual,
} from "./transport-support.util";

interface AgentRunRow {
  id: string;
  nodeRunId: string;
  runId: string;
  workItemId: string;
  employeeId: string;
  cloneId: string | null;
  sessionId: string | null;
  threadId: string | null;
  attempt: number;
  state: string;
  inputSnapshot: Record<string, unknown> | null;
}

interface SessionRow {
  id: string;
  status: string;
  waitingFor: string | null;
  resultJson: Record<string, unknown> | null;
  summary: string | null;
  errorMessage: string | null;
}

/** script/sop：本节点本次 attempt 的最新执行行（终态映射的唯一读面）。 */
interface ExecutionRow {
  executionId: string;
  status: string;
  errorMessage: string | null;
  result: Record<string, unknown> | null;
}

interface NodeRunRow {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  checkpointSeq: number | string;
  budgetAllocationId: string | null;
  ownerUserId: number | null;
  inputSnapshot: Record<string, unknown> | null;
}

const SELECT_AGENT_RUN_SQL = `
  SELECT a."id" AS "id", a."node_run_id" AS "nodeRunId", n."run_id" AS "runId",
         a."work_item_id" AS "workItemId", a."employee_id" AS "employeeId",
         a."clone_id" AS "cloneId", a."session_id" AS "sessionId",
         a."thread_id" AS "threadId", a."attempt" AS "attempt",
         a."state" AS "state", a."input_snapshot" AS "inputSnapshot"
    FROM "agent_run" a
    JOIN "orchestration_node_run" n ON n."id" = a."node_run_id"
   WHERE a."id" = $1::uuid
   LIMIT 1
`;

/** 按会话反查仍 running 的 agent_run（钩子路径的唯一入口判据）。 */
const SELECT_RUNNING_AGENT_RUN_BY_SESSION_SQL = `
  SELECT "id" FROM "agent_run"
   WHERE "session_id" = $1::uuid AND "state" = 'running'
   ORDER BY "created_at" DESC
   LIMIT 1
`;

const SELECT_SESSION_SQL = `
  SELECT "id", "status", "waitingFor", "resultJson", "summary", "errorMessage"
    FROM "agent_sessions" WHERE "id" = $1::uuid
   LIMIT 1
`;

/**
 * 真实用量事实的**唯一**读面（settle 金额的来源）。
 *
 * 只用会话表上**已存在**的计数列（`totalSteps/totalTokensIn/totalTokensOut/
 * totalToolCalls` + `startedAt/finishedAt` 推墙钟），不臆造列也不扫描步骤表：
 * 结算发生在终态之后一次，按 id 主键取单行。
 */
const SELECT_SESSION_USAGE_SQL = `
  SELECT "totalSteps" AS "totalSteps",
         "totalTokensIn" AS "totalTokensIn",
         "totalTokensOut" AS "totalTokensOut",
         "totalToolCalls" AS "totalToolCalls",
         "startedAt" AS "startedAt",
         "finishedAt" AS "finishedAt"
    FROM "agent_sessions" WHERE "id" = $1::uuid
   LIMIT 1
`;

/**
 * P4-D · agent 节点的完成/失败/审批等待回写（**唯一**对账入口）。
 *
 * ## 为什么不用 `NodeRuntimeService.complete`
 * 那个方法是「HTTP 显式完成」的既有契约：**没有** fencing token 与 attempt
 * 谓词，也**不回写** `agent_run`。拿它当对账入口会让「旧 token 的写入者」
 * 与「真实会话终态」两个来源都能改写节点，且会话侧的结论（`output.conclusion`）
 * 永远落不到 `agent_run` 上。故本切片另建服务，两者的写面互不重叠。
 *
 * ## 赢家判据（并发只允许一次赢）
 * 一个事务内：`SELECT … FOR UPDATE` 锁 node_run → 条件写 `state NOT IN (终态)`。
 * 命中 0 行 ⇒ 让位：**不写 span、不动预算、不放租约**。预算与租约都在事务
 * **之后**由赢家执行一次——`EmployeeBudgetService.release` 不接受外部事务，
 * 而把它塞进事务会让「预算已被 sweep 释放」把整笔终态写回滚（节点永久 running，
 * 比少记一次结算更糟）。
 */
@Injectable()
export class AgentNodeCompletionService {
  private readonly logger = new Logger(AgentNodeCompletionService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly budget: EmployeeBudgetService,
    private readonly leases: EmployeeLeaseService,
    // 定价来源：ConfigService（全局 ConfigModule 读 env/配置文件）；未注入
    // （单测直接构造）时退回缺省系数，绝不直读 process.env（ARCH-27）。
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * 会话生命周期钩子的入口：`markWaiting` / `finish` 条件写命中后按
   * `session_id` 反查**仍 running** 的 `agent_run`。
   *
   * 返回 `null` = 这不是一个编排 agent 节点的会话（绝大多数会话都是这种），
   * 零写入、零日志噪声。
   */
  async reconcileBySession(
    sessionId: string,
    reason: string,
  ): Promise<AgentNodeReconcileResult | null> {
    const id = asText(sessionId);
    if (!id) return null;
    const row = rowsOf<{ id: string }>(
      await this.dataSource.query(SELECT_RUNNING_AGENT_RUN_BY_SESSION_SQL, [
        id,
      ]),
    )[0];
    if (!row) return null;
    return this.reconcile({
      agentRunId: String(row.id),
      sessionId: id,
      reason,
    });
  }

  /** 会话侧钩子 / reconciler 共用入口：按会话状态收敛节点。 */
  async reconcile(
    input: AgentNodeReconcileInput,
  ): Promise<AgentNodeReconcileResult> {
    const agentRunId = asText(input?.agentRunId);
    if (!agentRunId) {
      return this.empty("noop_not_bound", null, input?.sessionId ?? null);
    }
    const agentRun = await this.loadAgentRun(agentRunId);
    if (!agentRun) {
      // 绑定不存在：传输层从未成功过（或行被级联删除）。零写入。
      return this.empty("noop_not_bound", null, input?.sessionId ?? null);
    }

    const fence = await this.resolveFence(
      agentRun.nodeRunId,
      input?.fencingToken,
    );
    if (fence.state !== "ok") {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        agentRunId,
        nodeRunId: agentRun.nodeRunId,
        reason: fence.reason,
      });
    }

    const sessionId = asText(input?.sessionId) ?? asText(agentRun.sessionId);
    if (!sessionId) {
      return this.empty("noop_not_bound", agentRun.nodeRunId, null, agentRunId);
    }
    const session = await this.loadSession(sessionId);
    if (!session) {
      // 会话行消失（清理/回滚）：fail-closed 收敛，绝不让节点永久 running。
      const result = await this.finalize(agentRun, {
        nodeState: "failed",
        agentRunState: "failed",
        errorCode: AGENT_RUN_ERROR_CODES.transportSetupFailed,
        result: { reason: "agent_session_missing", sessionId },
        output: null,
        cursor: { sessionId, reason: "agent_session_missing" },
        payload: { reason: "agent_session_missing" },
        fence,
        reason: "agent_session_missing",
      });
      return { ...result, action: "failed", sessionId };
    }

    if (
      session.status !== "waiting_input" &&
      !TERMINAL_SESSION_STATUSES.includes(session.status)
    ) {
      // running / pending：会话还在跑，节点必须保持 running。
      return {
        ...this.empty(
          "noop_session_running",
          agentRun.nodeRunId,
          sessionId,
          agentRunId,
        ),
        nodeState: "running",
        won: false,
      };
    }

    if (session.status === "waiting_input") {
      const awaiting = await this.writeAwaitApproval(agentRun, session, fence);
      return {
        action: "await_approval",
        agentRunId,
        nodeRunId: agentRun.nodeRunId,
        sessionId,
        checkpointSeq: awaiting.checkpointSeq,
        nodeState: "running",
        won: awaiting.won,
        budgetOp: null,
        leaseReleased: false,
      };
    }

    const terminal = mapSessionTerminal(session.status);
    if (!terminal) {
      return this.empty(
        "noop_session_running",
        agentRun.nodeRunId,
        sessionId,
        agentRunId,
      );
    }
    const conclusion = asText(session.resultJson?.conclusion);
    const output =
      session.status === "succeeded"
        ? {
            conclusion: conclusion ?? session.summary ?? null,
            sessionId,
            threadId: agentRun.threadId,
            totalSteps: null,
          }
        : null;
    const nodeResult =
      session.status === "succeeded"
        ? {
            conclusion: output?.conclusion ?? null,
            sessionId,
            agentRunId: agentRun.id,
          }
        : {
            error: session.errorMessage ?? null,
            errorCode: terminal.errorCode,
            sessionId,
            agentRunId: agentRun.id,
          };

    const result = await this.finalize(agentRun, {
      nodeState: terminal.nodeState,
      agentRunState: terminal.agentRunState,
      errorCode: terminal.errorCode,
      result: nodeResult,
      output,
      cursor: { sessionId, reason: input.reason },
      payload: {
        reason: input.reason,
        sessionStatus: session.status,
        errorCode: terminal.errorCode,
      },
      fence,
      reason: input.reason,
    });
    if (!result.won) {
      return { ...result, action: "idempotent_terminal", sessionId };
    }
    return {
      ...result,
      action: terminal.nodeState === "succeeded" ? "succeeded" : "failed",
      sessionId,
    };
  }

  /**
   * 传输层自身的失败：建会话失败 / 克隆节点未支持 / 会话行消失 / 调度后长时间
   * 未绑定。**与 `reconcile` 共用同一个赢家判据**，所以两处并发只会一次生效。
   */
  async failTransport(
    input: FailTransportInput,
  ): Promise<AgentNodeFinalizeResult> {
    const nodeRunId = asText(input?.nodeRunId);
    if (!nodeRunId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "nodeRunId 必须是非空字符串",
      });
    }
    const agentRun = await this.loadAgentRunByNode(
      nodeRunId,
      Number(input.attempt),
    );
    const fence = await this.resolveFence(nodeRunId, input?.fencingToken);
    if (fence.state !== "ok") {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        attempt: input.attempt,
        reason: fence.reason,
      });
    }
    const errorCode =
      asText(input.errorCode) ?? AGENT_RUN_ERROR_CODES.transportSetupFailed;
    const reason = asText(input.reason) ?? "transport_setup_failed";
    const synthetic: AgentRunRow = agentRun ?? {
      id: "",
      nodeRunId,
      runId: "",
      workItemId: "",
      employeeId: "",
      cloneId: null,
      sessionId: null,
      threadId: null,
      attempt: Number(input.attempt),
      state: "running",
      inputSnapshot: null,
    };
    return this.finalize(synthetic, {
      nodeState: "failed",
      agentRunState: "failed",
      errorCode,
      result: { errorCode, reason },
      output: null,
      cursor: { reason, errorCode },
      payload: { reason, errorCode },
      fence,
      reason,
    });
  }

  /**
   * P4-D · T2：`script` / `sop` 节点的终态收敛——**事实源是 `task_executions`**。
   *
   * 为什么复用本服务而不是新写一套回写：节点终态、检查点、`node.end` span、
   * 预算 settle/release、租约释放这五件事的谓词（`state='running'` 赢家判据、
   * `FOR UPDATE` 串行、旧 token 409 零写入）在 agent 路径上已经钉死过一次。
   * 两个载体（会话 / 执行行）只差「读哪一行判终态」，故这里只做「读执行行 →
   * 映射 → 交给同一个 `finalize`」，不复制第二套条件写。
   */
  async reconcileTaskExecution(
    input: TaskExecutionReconcileInput,
  ): Promise<AgentNodeReconcileResult> {
    const nodeRunId = asText(input?.nodeRunId);
    if (!nodeRunId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "nodeRunId 必须是非空字符串",
      });
    }
    const attempt =
      Number.isInteger(input?.attempt) && input.attempt > 0
        ? Number(input.attempt)
        : 1;
    const agentRun = await this.loadAgentRunByNode(nodeRunId, attempt);
    const fence = await this.resolveFence(nodeRunId, input?.fencingToken);
    if (fence.state !== "ok") {
      throw new AppError(ErrorCode.ORCH_CHECKPOINT_FENCED, {
        nodeRunId,
        attempt,
        reason: fence.reason,
      });
    }

    const taskId =
      resolveTaskAnchor(agentRun?.inputSnapshot ?? null) ??
      (await this.loadTaskAnchor(nodeRunId));
    if (!taskId) {
      return this.empty(
        "noop_task_anchor_missing",
        nodeRunId,
        null,
        agentRun?.id ?? "",
      );
    }

    const execution = await this.loadLatestExecution(
      taskId,
      nodeRunId,
      attempt,
    );
    const terminal = mapTaskExecutionTerminal(execution?.status);
    if (!execution || !terminal) {
      return {
        ...this.empty("noop_task_running", nodeRunId, null, agentRun?.id ?? ""),
        nodeState: "running",
        won: false,
      };
    }

    const synthetic: AgentRunRow = agentRun ?? {
      id: "",
      nodeRunId,
      runId: "",
      workItemId: "",
      employeeId: "",
      cloneId: null,
      sessionId: null,
      threadId: null,
      attempt,
      state: "running",
      inputSnapshot: null,
    };
    const conclusion = resolveExecutionConclusion(execution.result);
    const output =
      terminal.nodeState === "succeeded"
        ? {
            conclusion,
            taskId,
            executionId: execution.executionId,
            taskStatus: execution.status,
          }
        : null;
    const nodeResult =
      terminal.nodeState === "succeeded"
        ? {
            conclusion,
            taskId,
            executionId: execution.executionId,
            taskStatus: execution.status,
          }
        : {
            error: execution.errorMessage ?? null,
            errorCode: terminal.errorCode,
            taskId,
            executionId: execution.executionId,
            taskStatus: execution.status,
          };

    const result = await this.finalize(synthetic, {
      nodeState: terminal.nodeState,
      agentRunState: terminal.agentRunState,
      errorCode: terminal.errorCode,
      result: nodeResult,
      output,
      cursor: {
        taskId,
        executionId: execution.executionId,
        status: execution.status,
        reason: input.reason,
      },
      payload: {
        source: "task_execution",
        reason: input.reason,
        taskId,
        executionId: execution.executionId,
        status: execution.status,
        errorCode: terminal.errorCode,
      },
      fence,
      reason: input.reason,
    });
    const action: AgentNodeReconcileResult["action"] = !result.won
      ? "idempotent_terminal"
      : terminal.nodeState === "succeeded"
        ? "succeeded"
        : "failed";
    return { ...result, action, sessionId: synthetic.sessionId };
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /**
   * active 租约 = fencing 事实源。`fencingToken` 显式给出时必须与它一致；
   * 缺省（钩子路径）则直接用租约里的 token 作为检查点凭据。
   */
  private async resolveFence(
    nodeRunId: string,
    explicit: string | number | bigint | null | undefined,
  ): Promise<
    | { state: "ok"; token: bigint; tokenText: string }
    | { state: "fenced"; reason: string }
  > {
    const lease = rowsOf<{ fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    if (!lease) return { state: "fenced", reason: "lease_missing" };
    const token = tokenOf(lease.fencingToken);
    if (token === null)
      return { state: "fenced", reason: "lease_token_invalid" };
    if (explicit !== undefined && explicit !== null) {
      if (!tokensEqual(explicit, token)) {
        return { state: "fenced", reason: "token_mismatch" };
      }
    }
    return { state: "ok", token, tokenText: token.toString() };
  }

  private async loadAgentRun(id: string): Promise<AgentRunRow | null> {
    const rows = rowsOf<AgentRunRow>(
      await this.dataSource.query(SELECT_AGENT_RUN_SQL, [id]),
    );
    return rows[0] ?? null;
  }

  private async loadAgentRunByNode(
    nodeRunId: string,
    attempt: number,
  ): Promise<AgentRunRow | null> {
    const rows = rowsOf<AgentRunRow>(
      await this.dataSource.query(
        `SELECT a."id" AS "id", a."node_run_id" AS "nodeRunId", n."run_id" AS "runId",
                a."work_item_id" AS "workItemId", a."employee_id" AS "employeeId",
                a."clone_id" AS "cloneId", a."session_id" AS "sessionId",
                a."thread_id" AS "threadId", a."attempt" AS "attempt",
                a."state" AS "state", a."input_snapshot" AS "inputSnapshot"
           FROM "agent_run" a
           JOIN "orchestration_node_run" n ON n."id" = a."node_run_id"
          WHERE a."node_run_id" = $1::uuid AND a."attempt" = $2::int
          LIMIT 1`,
        [nodeRunId, Number.isInteger(attempt) && attempt > 0 ? attempt : 1],
      ),
    );
    return rows[0] ?? null;
  }

  /** 锚点（`node_run` 快照优先，agent_run 快照已由调用方先试过）。 */
  private async loadTaskAnchor(nodeRunId: string): Promise<string | null> {
    const row = rowsOf<{ taskId: string | null }>(
      await this.dataSource.query(SELECT_NODE_RUN_TASK_ANCHOR_SQL, [nodeRunId]),
    )[0];
    return asText(row?.taskId);
  }

  private async loadLatestExecution(
    taskId: string,
    nodeRunId: string,
    attempt: number,
  ): Promise<ExecutionRow | null> {
    const row = rowsOf<ExecutionRow>(
      await this.dataSource.query(SELECT_LATEST_ORCH_EXECUTION_SQL, [
        taskId,
        nodeRunId,
        String(attempt),
      ]),
    )[0];
    return row ?? null;
  }

  private async loadSession(id: string): Promise<SessionRow | null> {
    const rows = rowsOf<SessionRow>(
      await this.dataSource.query(SELECT_SESSION_SQL, [id]),
    );
    return rows[0] ?? null;
  }

  private empty(
    action: AgentNodeReconcileResult["action"],
    nodeRunId: string | null,
    sessionId: string | null,
    agentRunId = "",
  ): AgentNodeReconcileResult {
    return {
      action,
      agentRunId,
      nodeRunId,
      sessionId,
      checkpointSeq: null,
      nodeState: null,
      won: false,
      budgetOp: null,
      leaseReleased: false,
    };
  }

  /** 审批等待：写 `await_approval` 检查点并**保持**节点 running。 */
  private async writeAwaitApproval(
    agentRun: AgentRunRow,
    session: SessionRow,
    fence: { token: bigint; tokenText: string },
  ): Promise<{ checkpointSeq: number | null; won: boolean }> {
    const waitingFor = asText(session.waitingFor) ?? "";
    const approvalKey = waitingFor.startsWith(WAITING_FOR_APPROVAL_PREFIX)
      ? asText(waitingFor.slice(WAITING_FOR_APPROVAL_PREFIX.length))
      : null;

    return this.dataSource.transaction(async (manager) => {
      const nodeRun = rowsOf<NodeRunRow>(
        await manager.query(LOCK_NODE_RUN_SQL, [agentRun.nodeRunId]),
      )[0];
      if (!nodeRun || nodeRun.state !== "running") {
        return { checkpointSeq: null, won: false };
      }
      const latest = rowsOf<{
        kind: string;
        seq: number | string;
        cursor: unknown;
      }>(
        await manager.query(SELECT_LATEST_CHECKPOINT_SQL, [
          agentRun.nodeRunId,
          agentRun.attempt,
        ]),
      )[0];
      if (
        latest &&
        latest.kind === "await_approval" &&
        (cursorApprovalKey(latest.cursor) ?? null) === (approvalKey ?? null)
      ) {
        // 同一张审批单已经在等：重复的 finish/markWaiting 不再推进序号。
        return { checkpointSeq: Number(latest.seq), won: false };
      }
      const seq =
        Math.max(Number(nodeRun.checkpointSeq ?? 0), Number(latest?.seq ?? 0)) +
        1;
      const advanced = rowsOf<{ checkpointSeq: number | string }>(
        await manager.query(ADVANCE_NODE_CHECKPOINT_SEQ_SQL, [
          agentRun.nodeRunId,
          seq,
        ]),
      )[0];
      if (!advanced) return { checkpointSeq: null, won: false };

      const eventSeq = rowsOf<{ seq: number | string }>(
        await manager.query(SELECT_SESSION_LAST_EVENT_SEQ_SQL, [session.id]),
      )[0];
      await manager.query(INSERT_CHECKPOINT_SQL, [
        randomUUID(),
        agentRun.id,
        agentRun.nodeRunId,
        seq,
        agentRun.attempt,
        "await_approval",
        JSON.stringify({
          approvalKey,
          waitingFor,
          lastEventSeq: Number(eventSeq?.seq ?? 0),
        }),
        JSON.stringify({ sessionId: session.id, waitingFor }),
        Number(eventSeq?.seq ?? 0) > 0 ? Number(eventSeq?.seq ?? 0) : null,
        fence.tokenText,
        null,
      ]);
      return { checkpointSeq: seq, won: true };
    });
  }

  /** 终态写：同事务写 node_run / agent_run / checkpoint / node.end / graph.end。 */
  private async finalize(
    agentRun: AgentRunRow,
    params: {
      nodeState: "succeeded" | "failed";
      agentRunState: "succeeded" | "failed";
      errorCode: string | null;
      result: Record<string, unknown>;
      output: Record<string, unknown> | null;
      cursor: Record<string, unknown>;
      payload: Record<string, unknown>;
      fence: { token: bigint; tokenText: string };
      reason: string;
    },
  ): Promise<AgentNodeFinalizeResult> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const nodeRun = rowsOf<NodeRunRow>(
        await manager.query(LOCK_NODE_RUN_SQL, [agentRun.nodeRunId]),
      )[0];
      if (!nodeRun) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
          nodeRunId: agentRun.nodeRunId,
        });
      }
      if (nodeRun.state !== "running") {
        // 已终态 / blocked（人工暂停）/ escalated：一格不动，也不抢检查点序号。
        return { won: false as const, nodeState: nodeRun.state, seq: null };
      }
      const seq = Number(nodeRun.checkpointSeq ?? 0) + 1;
      const advanced = rowsOf<{ checkpointSeq: number | string }>(
        await manager.query(FINALIZE_NODE_RUN_SQL, [
          agentRun.nodeRunId,
          params.nodeState,
          JSON.stringify(params.result),
          seq,
        ]),
      )[0];
      if (!advanced) {
        // 并发第二个写者已赢：读回其终态，零新增副作用。
        return { won: false as const, nodeState: params.nodeState, seq: null };
      }

      if (agentRun.id) {
        await manager.query(FINALIZE_AGENT_RUN_SQL, [
          agentRun.id,
          params.agentRunState,
          JSON.stringify(params.output ?? {}),
          params.errorCode,
          seq,
        ]);
      }

      const run = rowsOf<{ traceId: string }>(
        await manager.query(SELECT_RUN_TRACE_SQL, [nodeRun.runId]),
      )[0];
      const budgetAmount = await this.readBudgetAmount(
        nodeRun.budgetAllocationId,
        nodeRun.inputSnapshot,
      );
      if (agentRun.id) {
        // `agent_checkpoint.run_id` 的 FK 指向 `agent_run(id)`：没有绑定行时
        // 不写检查点（不伪造 id 去撞 FK），终态事实仍由 node_run/span 承载。
        await manager.query(INSERT_CHECKPOINT_SQL, [
          randomUUID(),
          agentRun.id,
          agentRun.nodeRunId,
          seq,
          agentRun.attempt || nodeRun.attempt,
          checkpointKindFor(params.nodeState),
          JSON.stringify(params.cursor),
          JSON.stringify(params.payload),
          null,
          params.fence.tokenText,
          budgetAmount,
        ]);
      }

      const spanId = `node.end:${agentRun.nodeRunId}:${nodeRun.attempt}`;
      const traceId = run?.traceId ?? randomUUID();
      const spanAt = new Date();
      await manager.query(INSERT_NODE_END_SPAN_SQL, [
        randomUUID(),
        traceId,
        spanId,
        `node.start:${agentRun.nodeRunId}:${nodeRun.attempt}`,
        nodeRun.runId,
        agentRun.nodeRunId,
        agentRun.id || null,
        agentRun.sessionId,
        agentRun.workItemId || null,
        agentRun.employeeId || null,
        agentRun.cloneId,
        nodeRun.ownerUserId,
        null,
        null,
        nodeRun.ownerUserId,
        "node.end",
        JSON.stringify({
          attempt: nodeRun.attempt,
          state: params.nodeState,
          errorCode: params.errorCode,
          resultKeys: Object.keys(params.result),
          reason: params.reason,
        }),
        null,
        spanAt,
        spanAt,
      ]);
      // 同一事务里 node.end 与 graph.end 若共用同一毫秒，getTrace 的
      // (started_at,id) 排序会被随机 uuid 决定；显式错开 1ms。
      await writeGraphEndIfComplete(manager, {
        traceId,
        runId: nodeRun.runId,
        startedAt: new Date(spanAt.getTime() + 1),
      });
      return {
        won: true as const,
        nodeState: params.nodeState,
        seq,
        budgetAllocationId: nodeRun.budgetAllocationId,
        budgetAmount,
      };
    });

    if (!outcome.won) {
      return {
        nodeRunId: agentRun.nodeRunId,
        agentRunId: agentRun.id || null,
        nodeState: outcome.nodeState,
        checkpointSeq: outcome.seq,
        won: false,
        budgetOp: null,
        leaseReleased: false,
      };
    }

    // 预算与租约：只有赢家执行一次（各自独立 try/catch，失败只 warn）。
    const budgetOp = await this.applyBudget(
      outcome.budgetAllocationId ?? null,
      outcome.budgetAmount ?? null,
      params.nodeState,
      agentRun.nodeRunId,
      agentRun.sessionId,
    );
    const leaseReleased = await this.releaseLease(
      agentRun.nodeRunId,
      params.fence.tokenText,
    );
    return {
      nodeRunId: agentRun.nodeRunId,
      agentRunId: agentRun.id || null,
      nodeState: outcome.nodeState,
      checkpointSeq: outcome.seq,
      won: true,
      budgetOp,
      leaseReleased,
    };
  }

  private async readBudgetAmount(
    allocationId: string | null,
    inputSnapshot: Record<string, unknown> | null,
  ): Promise<string | null> {
    if (!allocationId) return null;
    const row = rowsOf<{ reserved: string }>(
      await this.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [allocationId]),
    )[0];
    return resolveNodeBudgetAmount(inputSnapshot, row?.reserved ?? null);
  }

  /**
   * 成功 = **按会话真实用量结算**（上限 = 节点可结算额，余量 release 归还）；
   * 失败/取消/超时 = 退回预留。都是「赢家一次」。
   *
   * 结算与归还各自独立 try/catch：结算成功、归还失败只是预留暂时占住，不能因为
   * 「余量退不掉」把已经落库的结算再撤掉（终态事实不随预算回滚，见类注释）。
   */
  private async applyBudget(
    allocationId: string | null,
    amount: string | null,
    nodeState: string,
    nodeRunId: string,
    sessionId: string | null,
  ): Promise<"settle" | "release" | null> {
    if (!allocationId || !amount) return null;
    if (nodeState !== "succeeded") {
      try {
        await this.budget.release(allocationId, amount);
        return "release";
      } catch (err: unknown) {
        // sweep 可能已回收同一笔预留：退钱失败不撤销已提交的终态事实。
        this.logger.warn(
          `Orchestration node budget release failed (bypass — terminal facts already ` +
            `committed): nodeRun=${nodeRunId} allocation=${allocationId} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
    }

    const decision = await this.resolveSettlement(
      allocationId,
      amount,
      sessionId,
      nodeRunId,
    );
    if (!decision) return null;

    let settled = false;
    if (decision.settleUnits > 0n) {
      try {
        await this.budget.settle(allocationId, decision.settleRu);
        settled = true;
      } catch (err: unknown) {
        this.logger.warn(
          `Orchestration node budget settle failed (bypass — terminal facts already ` +
            `committed): nodeRun=${nodeRunId} allocation=${allocationId} ` +
            `settleRu=${decision.settleRu} capRu=${decision.capRu} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    let released = false;
    if (decision.releaseUnits > 0n) {
      try {
        await this.budget.release(allocationId, decision.releaseRu);
        released = true;
      } catch (err: unknown) {
        this.logger.warn(
          `Orchestration node budget leftover release failed (reservation stays held): ` +
            `nodeRun=${nodeRunId} allocation=${allocationId} ` +
            `releaseRu=${decision.releaseRu} — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (settled || released) {
      this.logger.log(
        `Orchestration node budget settled: nodeRun=${nodeRunId} ` +
          `allocation=${allocationId} usageRu=${decision.usageRu ?? "unknown"} ` +
          `settleRu=${decision.settleRu} releaseRu=${decision.releaseRu} ` +
          `capRu=${decision.capRu}${decision.degraded ? " degraded=usage_unavailable" : ""}`,
      );
    }
    if (settled) return "settle";
    return released ? "release" : null;
  }

  /**
   * 结算决策：读本层 `reserved` + 会话用量事实，交给纯函数夹上限。
   * 读失败/无上限 ⇒ null（不动预算，但要留日志，不能静默）。
   */
  private async resolveSettlement(
    allocationId: string,
    capRu: string,
    sessionId: string | null,
    nodeRunId: string,
  ): Promise<ReturnType<typeof decideNodeBudgetSettlement>> {
    let reservedRu: string | null = null;
    try {
      const row = rowsOf<{ reserved: string }>(
        await this.dataSource.query(SELECT_BUDGET_RESERVED_SQL, [allocationId]),
      )[0];
      reservedRu = row?.reserved ?? null;
    } catch (err: unknown) {
      // 读不到 reserved 时仍可用 cap 作上限（settle 会被预算服务二次校验）。
      this.logger.warn(
        `Orchestration node budget reserved read failed (fallback to cap): ` +
          `nodeRun=${nodeRunId} allocation=${allocationId} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const facts = await this.loadUsageFacts(sessionId, nodeRunId);
    const pricing = resolveNodeUsagePricing((key) => this.config?.get(key));
    const decision = decideNodeBudgetSettlement({
      capRu,
      reservedRu,
      facts,
      pricing,
    });
    if (decision?.degraded) {
      // fail-safe 不是静默：满额结算必须能被日志追溯（会话缺失/计数全空）。
      this.logger.warn(
        `Orchestration node budget usage unavailable → full-cap settle (fail-safe): ` +
          `nodeRun=${nodeRunId} session=${sessionId ?? "none"} ` +
          `reason=${decision.reason} capRu=${decision.capRu}`,
      );
    }
    return decision;
  }

  /** 会话用量事实；会话缺失/查询失败 ⇒ 全未知（调用方走 fail-safe）。 */
  private async loadUsageFacts(
    sessionId: string | null,
    nodeRunId: string,
  ): Promise<NodeUsageFacts> {
    if (!sessionId) return { ...UNKNOWN_NODE_USAGE };
    try {
      const row = rowsOf<Record<string, unknown>>(
        await this.dataSource.query(SELECT_SESSION_USAGE_SQL, [sessionId]),
      )[0];
      return parseNodeUsageFacts(row);
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration node usage read failed (treat as unavailable): ` +
          `nodeRun=${nodeRunId} session=${sessionId} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return { ...UNKNOWN_NODE_USAGE };
    }
  }

  private async releaseLease(
    nodeRunId: string,
    tokenText: string,
  ): Promise<boolean> {
    const lease = rowsOf<{ id: string; fencingToken: string }>(
      await this.dataSource.query(SELECT_ACTIVE_LEASE_SQL, [nodeRunId]),
    )[0];
    if (!lease) return true;
    try {
      await this.leases.release(lease.id, tokenText);
      return true;
    } catch (err: unknown) {
      // TTL 兜底：释放失败不影响终态事实。
      this.logger.warn(
        `Orchestration node lease release failed (bypass — TTL fallback): ` +
          `nodeRun=${nodeRunId} lease=${lease.id} — ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }
}
