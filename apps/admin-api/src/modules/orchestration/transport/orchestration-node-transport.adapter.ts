// ALLOW: P4-D 端口按节点类型分流后构造器有 9 个位置参数（agent 会话 / script-sop / human_approval / wait_event / merge 五个载体）；合并成聚合注入属独立重构，且会同时改动 5 个测试的装配方式（2026-12-15 实测 9 参数 > 8）。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { AgentEventStreamService } from "../../agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { EmployeeThreadService } from "../../employee/employee-thread.service";
import { rowsOf } from "../join/orchestration-shared.util";
import type {
  OrchestrationDispatchAgentNodeInput,
  OrchestrationNodeTransportPort,
} from "../dispatch/orchestration-dispatch.port";
import { AgentNodeCompletionService } from "./agent-node-completion.service";
import { HumanApprovalTransportAdapter } from "./human-approval-transport.adapter";
import { MergeDecisionTransportAdapter } from "./merge-decision-transport.adapter";
import {
  type UpstreamNodeResult,
  resolveNodeInstruction,
} from "./node-prompt.util";
import { ScriptSopTransportAdapter } from "./script-sop-transport.adapter";
import type { OrchestrationNodeRoute } from "./script-sop-transport.adapter";
import { WaitEventTransportAdapter } from "./wait-event-transport.adapter";
import {
  SELECT_NODE_ROUTING_SQL,
  isScriptSopNodeType,
} from "./script-sop-support.util";
import {
  AGENT_RUN_ERROR_CODES,
  BIND_AGENT_RUN_SESSION_SQL,
  SELECT_EMPLOYEE_NODE_GRANT_SQL,
  SELECT_EMPLOYEE_VERSION_CAPABILITIES_SQL,
  asText,
  capabilityKeysOf,
  employeeCapabilitySet,
  narrowSessionCapabilities,
} from "./transport-support.util";

/** 会话创建人 / 触发源（模型不可改的服务端主体）。 */
export const ORCH_TRANSPORT_CREATED_BY = "system:orchestration";
export const ORCH_TRANSPORT_TRIGGER_SOURCE = "orchestration:agent_node";

interface AgentRunRow {
  id: string;
  nodeRunId: string;
  state: string;
  sessionId: string | null;
  cloneId: string | null;
  inputSnapshot: Record<string, unknown> | null;
}

interface EmployeeRow {
  id: string;
  name: string;
  projectId: string | null;
  currentVersionId: string | null;
  status: string;
}

const SELECT_AGENT_RUN_SQL = `
  SELECT "id", "node_run_id" AS "nodeRunId", "state",
         "session_id" AS "sessionId", "clone_id" AS "cloneId",
         "input_snapshot" AS "inputSnapshot"
    FROM "agent_run" WHERE "id" = $1::uuid LIMIT 1
`;

const SELECT_EMPLOYEE_SQL = `
  SELECT "id", "name", "project_id" AS "projectId",
         "current_version_id" AS "currentVersionId", "status"
    FROM "employee" WHERE "id" = $1::uuid LIMIT 1
`;

/**
 * 本次 run 的上下文快照（P0-1：`startRun` 写进 `orchestration_run.context_snapshot`
 * 的指令/委派正文，此前只被投影成 `graph.start` span 的**键名**，从没进过节点
 * 提示）。走 `agent_run.node_run_id → orchestration_node_run.run_id → run` 这一条
 * 已存在的外键链，任一环缺失 ⇒ 空行 ⇒ 调用侧按「没有 run 层指令」处理。
 */
const SELECT_RUN_CONTEXT_SQL = `
  SELECT "context_snapshot" AS "contextSnapshot"
    FROM "orchestration_run"
   WHERE "id" = (
     SELECT "run_id" FROM "orchestration_node_run" WHERE "id" = $1::uuid
   )
   LIMIT 1
`;

/**
 * 直接前驱节点的产出（P0-1 的第 4 层）：只认本节点的**入边**
 * （`edge.to_node_id = 本节点`），同 run、每个前驱的**最新 attempt**、`result`
 * 非空的行。隔层与旁支不进来——那些文本不是本节点的输入。
 *
 * `DISTINCT ON` + `attempt DESC NULLS LAST` 与 merge 适配器的入边查询同口径
 * （同一前驱的重跑只取最新一次，不会把历史 attempt 的结果拼在一起）。
 */
const SELECT_UPSTREAM_RESULTS_SQL = `
  SELECT DISTINCT ON (edge."from_node_id")
         edge."from_node_id" AS "nodeId",
         node."node_key" AS "nodeKey",
         run."result" AS "result"
    FROM "orchestration_edge" edge
    LEFT JOIN "orchestration_node" node ON node."id" = edge."from_node_id"
    LEFT JOIN "orchestration_node_run" run
      ON run."node_id" = edge."from_node_id" AND run."run_id" = $2::uuid
   WHERE edge."to_node_id" = $1::uuid
     AND run."result" IS NOT NULL
   ORDER BY edge."from_node_id", run."attempt" DESC NULLS LAST
`;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * P4-D · `ORCH_NODE_TRANSPORT` 的真实实现：把已 `running` 的 agent 节点接到
 * 真实会话载体上。
 *
 * ## 只做「接线」，不做「执行」
 * dispatch worker 已经把 `node_run` 从 `queued` 拉到 `running` 并落到
 * `agent_run`；本适配器只负责三件快操作：**建会话 + 建线程锚点 + 条件绑定 +
 * 入队**。LLM 与工具副作用全部发生在 `AgentProcessor` 消费 `agent-jobs` 之后，
 * 所以端口本身是「异步快返回」的。
 *
 * ## 幂等（重复调用同一 agentRunId 零新增）
 * 三个判据按代价从低到高：`agent_run` 已 `session_id` ⇒ 直接返回；绑定条件写
 * `session_id IS NULL AND state='running'` 命中 0 行 ⇒ 说明已有 worker 赢，
 * **清理刚建的孤儿会话与线程**后让位；只有全程未赢过的那一路才入队。
 *
 * ## fail-closed（不绕过 D-11）
 * 克隆节点（`clone_id !== null`）与 personal 节点（`owner_user_id !== null`）
 * 需要 user 主体 + owner 匹配，切片 1 没有主体模型 ⇒ 先 `failTransport` 把节点
 * 收敛成 failed（`TRANSPORT_SETUP_FAILED`）再抛错。绝不「先跑起来再说」：
 * 那等于让一个没有 owner 校验的会话代行个人节点的权限。
 */
@Injectable()
export class OrchestrationNodeTransportAdapter implements OrchestrationNodeTransportPort {
  private readonly logger = new Logger(OrchestrationNodeTransportAdapter.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly sessions: AgentSessionService,
    private readonly threads: EmployeeThreadService,
    private readonly events: AgentEventStreamService,
    private readonly completion: AgentNodeCompletionService,
    private readonly scriptSop: ScriptSopTransportAdapter,
    // P4-D 闸门（human_approval / wait_event）。**可选注入**：模块装配顺序由
    // 集成方决定，缺其中一个 provider 时整个 App 仍能启动（其余节点类型照旧），
    // 只有真正派发到该类型节点时才 fail-closed 报
    // `gate_transport_not_registered`——绝不让一个闸门节点在没有任何载体的情况
    // 下「看起来在跑」。
    @Optional()
    private readonly humanApproval: HumanApprovalTransportAdapter | null = null,
    @Optional()
    private readonly waitEvent: WaitEventTransportAdapter | null = null,
    // P4-D merge：等分支聚合 / 等 brain 裁决的编排节点。同样可选注入（缺 provider
    // 不阻塞启动），派发到该类型时 fail-closed 报 `gate_transport_not_registered`。
    @Optional()
    private readonly merge: MergeDecisionTransportAdapter | null = null,
  ) {}

  /**
   * 端口入口：**按节点类型分流**（P4-D T2 + 闸门）。
   *
   * `agent_run` / `employee_node` 走本类既有的会话接线（T1）；`script` / `sop`
   * 交给 `ScriptSopTransportAdapter` 落既有 Task 执行行；`human_approval` /
   * `wait_event` 交给两个闸门适配器（建审批单 / 登记事件键 + 写 `await_approval`
   * 检查点，节点**保持 running**）；`merge_decision` 交给 merge 适配器（聚合分支
   * 结果 / 问 brain 端口，节点在等待期同样保持 running）。剩余类型仍 fail-closed
   * 抛错（dispatch 记 failed、**不改节点终态**）——绝不「先跑起来再说」。
   */
  async dispatchAgentNode(
    input: OrchestrationDispatchAgentNodeInput,
  ): Promise<void> {
    const node = await this.loadNodeRoute(input.nodeId);
    if (!node) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_FOUND, {
        nodeRunId: input.nodeRunId,
        nodeId: input.nodeId,
      });
    }
    if (isScriptSopNodeType(node.nodeType)) {
      await this.scriptSop.dispatchTaskNode(input, node);
      return;
    }
    const nodeType = (asText(node.nodeType) ?? "").toLowerCase();
    if (nodeType === "human_approval") {
      if (!this.humanApproval) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId: input.nodeRunId,
          nodeId: input.nodeId,
          reason: "gate_transport_not_registered:human_approval",
        });
      }
      await this.humanApproval.dispatchApprovalNode(input, node);
      return;
    }
    if (nodeType === "wait_event") {
      if (!this.waitEvent) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId: input.nodeRunId,
          nodeId: input.nodeId,
          reason: "gate_transport_not_registered:wait_event",
        });
      }
      await this.waitEvent.dispatchWaitEventNode(input, node);
      return;
    }
    if (nodeType === "merge_decision") {
      if (!this.merge) {
        throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
          nodeRunId: input.nodeRunId,
          nodeId: input.nodeId,
          reason: "gate_transport_not_registered:merge_decision",
        });
      }
      await this.merge.dispatchMergeDecisionNode(input, node);
      return;
    }
    if (node.nodeType !== "agent_run" && node.nodeType !== "employee_node") {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        nodeId: input.nodeId,
        reason: `unsupported_node_type:${node.nodeType}`,
      });
    }
    await this.dispatchAgentRunNode(input, node);
  }

  /** T1 的 agent 节点接线（会话 + 线程 + 条件绑定 + 入队）。 */
  private async dispatchAgentRunNode(
    input: OrchestrationDispatchAgentNodeInput,
    node: OrchestrationNodeRoute,
  ): Promise<void> {
    const agentRun = await this.loadAgentRun(input.agentRunId);
    if (!agentRun) {
      throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
        nodeRunId: input.nodeRunId,
        agentRunId: input.agentRunId,
        reason: "agent_run_missing",
      });
    }
    if (agentRun.state !== "running") {
      // 已终态/已 cancelled：没有任何可接的载体，交给对账，不重开会话。
      return;
    }
    if (asText(agentRun.sessionId)) {
      // 幂等重入：同一 agentRunId 已经有会话，零新增（session/thread/job）。
      return;
    }

    const cloneId = asText(input.cloneId) ?? asText(agentRun.cloneId);
    if (cloneId) {
      await this.failClosed(input, "clone_node_pending_slice3", { cloneId });
      return;
    }
    if (input.ownerUserId !== null && input.ownerUserId !== undefined) {
      await this.failClosed(input, "personal_node_pending_slice1", {
        ownerUserId: input.ownerUserId,
      });
      return;
    }

    const employee = await this.loadEmployee(input.employeeId);
    if (!employee) {
      await this.failClosed(input, "employee_not_found");
      return;
    }
    if (employee.status !== "published") {
      await this.failClosed(input, "employee_not_published", {
        status: employee.status,
      });
      return;
    }
    const version = employee.currentVersionId
      ? await this.loadVersion(employee.currentVersionId, employee.id)
      : null;
    if (!version || version.status !== "published") {
      await this.failClosed(input, "employee_version_not_published", {
        versionId: employee.currentVersionId,
      });
      return;
    }

    const inputSnapshot = isObject(input.inputSnapshot)
      ? input.inputSnapshot
      : (agentRun.inputSnapshot ?? {});
    const employeeSet = employeeCapabilitySet(version.capabilitySet);
    const grantSource = await this.resolveGrantSource(input, inputSnapshot);
    const sessionCapabilities = narrowSessionCapabilities(
      capabilityKeysOf(grantSource),
      employeeSet,
    );
    // P0-1：指令分层解析（节点配置 > 节点实例快照 > run 上下文 > 上游结果 > 兜底），
    // 来源标注一并进会话快照，trace/排障能直接看出这次提示是哪一层给的。
    const prompt = resolveNodeInstruction({
      // 节点定义里的部署态指令此前**读不到**（只读了快照里的 `nodeConfig` 副本）；
      // 两者都是「节点配置」这一层，合并后快照仍覆盖定义（保留既有 fork 语义）。
      nodeConfig: {
        ...(node.config ?? {}),
        ...(isObject(inputSnapshot.nodeConfig) ? inputSnapshot.nodeConfig : {}),
      },
      nodeInputSnapshot: inputSnapshot,
      runContextSnapshot: await this.loadRunContextSnapshot(agentRun.nodeRunId),
      upstreamResults: await this.loadUpstreamResults(
        input.nodeId,
        input.runId,
      ),
      nodeId: input.nodeId,
    });
    const instruction = prompt.instruction;
    const projectId = asText(employee.projectId);

    if (prompt.sources[0] === "default") {
      // 落回兜底文案就是 P0-1 的原始症状：只记 debug，不当错误——没有指令的节点
      // 仍然要跑（兜底语义是有意保留的），但排障时这条日志能直接指出来源层。
      this.logger.debug(
        `Orchestration node prompt fell back to default: nodeRun=${input.nodeRunId} node=${input.nodeId}`,
      );
    }

    const session = await this.sessions.create({
      kind: "employee_run",
      triggerSource: ORCH_TRANSPORT_TRIGGER_SOURCE,
      createdBy: ORCH_TRANSPORT_CREATED_BY,
      title: `${employee.name} · 编排节点`,
      context: {
        employeeId: employee.id,
        versionId: version.versionId,
        instruction,
        capabilitySet: sessionCapabilities,
        projectId,
        workItemId: input.workItemId,
        runId: input.runId,
        nodeRunId: input.nodeRunId,
        nodeId: input.nodeId,
        attempt: input.attempt,
        traceId: input.traceId,
        correlationId: input.correlationId ?? null,
        orchestration: "p4d-transport",
        // 指令来源（`nodeConfig.x` / `runContextSnapshot.x` / `upstream:<节点>` / `default`）。
        instructionSources: prompt.sources,
      },
      // 无人值守：scope 保守为空，工具面由 employee_run 白名单收窄。
      scope: {},
    });

    let threadId: string | null = null;
    try {
      const thread = await this.threads.createForSession({
        employeeId: employee.id,
        employeeVersionId: version.versionId,
        sessionId: session.id,
        principalKind: "system",
        sessionCapabilities,
        sessionResourceScope: projectId ? `project:${projectId}` : "global",
      });
      threadId = thread.id;
    } catch (err: unknown) {
      // 会话锚点必须在入队前落定：没有 thread 的 employee_run 会让求值侧退回
      // 「S = E」的过渡语义（等于绕过会话级授权），故 fail-closed 不建 job。
      await this.abandonSession(
        session.id,
        `orchestration 会话锚点创建失败：${err instanceof Error ? err.message : String(err)}`,
      );
      // 收敛用**不抛**的变体：线程失败的原错误比统一的 ORCH_NODE_NOT_RUNNABLE
      // 更该冒泡到 dispatch 日志（那里能直接看到 23505 / 校验文案）。
      await this.convergeFailed(input, "agent_thread_anchor_failed");
      throw err;
    }

    const bound = rowsOf<{ id: string }>(
      await this.dataSource.query(BIND_AGENT_RUN_SESSION_SQL, [
        input.agentRunId,
        input.nodeRunId,
        input.attempt,
        session.id,
        threadId,
      ]),
    );
    if (bound.length === 0) {
      // 并发/重入：另一路已把 agent_run 绑定出去（或节点已不在 running）。
      // 清理刚建的孤儿会话与线程，不建第二条绑定、不入队。
      await this.closeThread(threadId);
      await this.abandonSession(
        session.id,
        "agent_run 条件绑定落败（已有 worker 赢得本次绑定）",
      );
      this.logger.warn(
        `Orchestration transport bind lost for agentRun=${input.agentRunId} ` +
          `nodeRun=${input.nodeRunId}: orphan session ${session.id} abandoned`,
      );
      return;
    }

    await this.events.sendMessageAndResume(session.id, {
      content: instruction,
      mode: "followup",
      actor: ORCH_TRANSPORT_CREATED_BY,
    });
    this.logger.log(
      `Orchestration agent node dispatched: nodeRun=${input.nodeRunId} ` +
        `agentRun=${input.agentRunId} session=${session.id} thread=${threadId}`,
    );
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /**
   * 授权快照来源（收窄 S 的唯一依据）：`input_snapshot.grant`（fork 分支快照）
   * > `input_snapshot.grantSnapshot` > `employee_node.grant_snapshot`。
   * 三者都缺席 = 未收窄（`capabilityKeysOf` 的 `unset`），与 grant 行
   * `capability_subset` 为空同义；畸形值则 fail-closed 成空集。
   */
  private async resolveGrantSource(
    input: OrchestrationDispatchAgentNodeInput,
    inputSnapshot: Record<string, unknown>,
  ): Promise<unknown> {
    for (const field of ["grant", "grantSnapshot", "grant_snapshot"]) {
      if (inputSnapshot[field] !== undefined) return inputSnapshot[field];
    }
    const row = rowsOf<{ grantSnapshot: unknown }>(
      await this.dataSource.query(SELECT_EMPLOYEE_NODE_GRANT_SQL, [
        input.nodeId,
        input.employeeId,
        input.cloneId ?? null,
      ]),
    )[0];
    return row?.grantSnapshot ?? null;
  }

  /**
   * 本次 run 的上下文快照（`orchestration_run.context_snapshot`）。
   *
   * 关联链是既有的外键链：`agent_run.node_run_id → orchestration_node_run.run_id
   * → orchestration_run.id`；run 行缺失或快照畸形一律退化成 `{}`（调用侧据此
   * 继续往下一层找，不编造指令）。
   */
  private async loadRunContextSnapshot(
    nodeRunId: string,
  ): Promise<Record<string, unknown>> {
    const rows = rowsOf<{ contextSnapshot: unknown }>(
      await this.dataSource.query(SELECT_RUN_CONTEXT_SQL, [nodeRunId]),
    );
    const snapshot = rows[0]?.contextSnapshot;
    return isObject(snapshot) ? snapshot : {};
  }

  /**
   * 直接前驱节点的产出（本节点入边、同 run、每前驱最新 attempt、`result` 非空）。
   *
   * 只查不判：哪些结果能进提示（结论字段、400/2000 字符预算、整条停止）由
   * `node-prompt.util` 决定，本方法只把行捞回来。
   */
  private async loadUpstreamResults(
    nodeId: string,
    runId: string,
  ): Promise<UpstreamNodeResult[]> {
    return rowsOf<UpstreamNodeResult>(
      await this.dataSource.query(SELECT_UPSTREAM_RESULTS_SQL, [nodeId, runId]),
    );
  }

  private async loadNodeRoute(
    nodeId: string,
  ): Promise<OrchestrationNodeRoute | null> {
    const rows = rowsOf<OrchestrationNodeRoute>(
      await this.dataSource.query(SELECT_NODE_ROUTING_SQL, [nodeId]),
    );
    return rows[0] ?? null;
  }

  private async loadAgentRun(id: string): Promise<AgentRunRow | null> {
    const rows = rowsOf<AgentRunRow>(
      await this.dataSource.query(SELECT_AGENT_RUN_SQL, [id]),
    );
    return rows[0] ?? null;
  }

  private async loadEmployee(id: string): Promise<EmployeeRow | null> {
    const rows = rowsOf<EmployeeRow>(
      await this.dataSource.query(SELECT_EMPLOYEE_SQL, [id]),
    );
    return rows[0] ?? null;
  }

  private async loadVersion(
    versionId: string,
    employeeId: string,
  ): Promise<{
    versionId: string;
    capabilitySet: unknown;
    personaPrompt: string | null;
    status: string;
  } | null> {
    const rows = rowsOf<{
      versionId: string;
      capabilitySet: unknown;
      personaPrompt: string | null;
      status: string;
    }>(
      await this.dataSource.query(SELECT_EMPLOYEE_VERSION_CAPABILITIES_SQL, [
        versionId,
        employeeId,
      ]),
    );
    return rows[0] ?? null;
  }

  /** 条件写置 failed（已终态者不覆盖）：清理孤儿会话，不留 pending 半状态。 */
  private async abandonSession(
    sessionId: string,
    errorMessage: string,
  ): Promise<void> {
    try {
      await this.sessions.finish(sessionId, "failed", { errorMessage });
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration transport session cleanup failed: session=${sessionId} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async closeThread(threadId: string | null): Promise<void> {
    if (!threadId) return;
    try {
      await this.threads.close(threadId);
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration transport thread cleanup failed: thread=${threadId} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * fail-closed：先让节点收敛到 failed（`TRANSPORT_SETUP_FAILED`），再抛错。
   * 抛错的目的是让 dispatch 结果如实记一条失败；收敛的目的是不让节点停在
   * running 等下一次对账才发现——两者都要，缺一就会留下「看起来在跑」的节点。
   */
  /** 只收敛不抛：给「原错误更该冒泡」的路径复用（收敛失败交给 reconciler 重试）。 */
  private async convergeFailed(
    input: OrchestrationDispatchAgentNodeInput,
    reason: string,
  ): Promise<void> {
    try {
      await this.completion.failTransport({
        nodeRunId: input.nodeRunId,
        attempt: input.attempt,
        fencingToken: input.lease?.fencingToken ?? null,
        errorCode: AGENT_RUN_ERROR_CODES.transportSetupFailed,
        reason,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Orchestration transport fail-closed converge failed (reconciler will retry): ` +
          `nodeRun=${input.nodeRunId} reason=${reason} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async failClosed(
    input: OrchestrationDispatchAgentNodeInput,
    reason: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.convergeFailed(input, reason);
    throw new AppError(ErrorCode.ORCH_NODE_NOT_RUNNABLE, {
      nodeRunId: input.nodeRunId,
      attempt: input.attempt,
      reason,
      ...extra,
    });
  }
}
