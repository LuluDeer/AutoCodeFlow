import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentBudget,
  type AgentSession,
} from "../entities/agent-session.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  SUBAGENT_ANNOUNCE_MODES,
  type SubagentAnnounceMode,
} from "./agent-subagent-announce.service";
import {
  findChildAgentMonotonicViolations,
  type ChildAgentMonotonicViolation,
} from "./child-agent-monotonic.guard";
import type { ToolPermissionRuleLike } from "../tool-permission/tool-permission.util";
import { resolveSubagentPolicy, type SubagentPolicy } from "./subagent-policy";
import {
  buildSubagentTree,
  querySubagentTreeRows,
  SUBAGENT_TREE_MAX_DEPTH,
  SUBAGENT_TREE_MAX_NODES,
  type SubagentAnnounceState,
  type SubagentTreeNode,
  type SubagentTreeResult,
  type SubagentTreeRow,
  type SubagentTreeSummary,
} from "./subagent-tree";

export type {
  SubagentAnnounceMode,
  SubagentAnnounceState,
  SubagentTreeNode,
  SubagentTreeResult,
  SubagentTreeSummary,
};

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SpawnSubagentInput {
  task: string;
  label?: string;
  announceMode?: SubagentAnnounceMode;
  batchId?: string;
  /**
   * 可选：显式收窄子会话工具白名单。必须是父会话有效工具集的子集，
   * 否则派发前 fail-closed 拒绝（见 child-agent-monotonic.guard.ts）。
   */
  toolAllowlist?: readonly string[];
  /** 可选：显式收窄子会话资源作用域（必须 ⊆ 父 scopeJson）。 */
  scopeOverride?: Record<string, unknown>;
  /** 可选：子会话审批策略覆盖（不得比父会话更宽松）。 */
  approvalPolicyOverride?: Record<string, unknown>;
  /** 可选：子会话会话级工具权限规则覆盖（不得比父会话更宽松）。 */
  toolPermissionRulesOverride?: readonly ToolPermissionRuleLike[];
}

export interface SpawnSubagentResult {
  childSessionId: string;
  status: string;
  kind: string;
  announceMode?: SubagentAnnounceMode;
  batchId?: string;
}

/**
 * W3-3：会话内技术子代理（spawn / control）后端闭环。
 *
 * ## 安全不变量
 *
 * - 父会话身份只能来自工具上下文 / 路由，**绝不**信任工具参数里传入的
 *   `parentSessionId`；`control_subagent` 只允许操作 `child.parentSessionId`
 *   等于当前父会话的子会话。
 * - 嵌套深度封顶：根会话(0) → 子代理(1) → 孙代理(2)，第三层拒绝。
 * - 子会话预算只能收窄：继承父会话预算快照，显式覆盖值逐项取 min，不自动
 *   获得超出父会话的额度；scope 同样继承父会话（不放大）。
 * - 内部可信调用（Agent 工具链路）viewer 传 `undefined` 跳过归属拦截；
 *   HTTP 面必须传真实 viewer，非本人会话与不存在同形 404。
 */
@Injectable()
export class AgentSubagentService {
  private readonly logger = new Logger(AgentSubagentService.name);

  /** 最大嵌套深度（根=0，允许到第 2 层）。 */
  static readonly MAX_DEPTH = 2;

  /** 任务指令 / 消息正文长度上限（与既有消息面同口径）。 */
  static readonly MAX_TEXT_LENGTH = 4000;

  constructor(
    private readonly sessions: AgentSessionService,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly config?: ConfigService | null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource | null,
  ) {}

  /** 当前生效的子代理策略（并发上限 / 超时，来自 ConfigService）。 */
  getPolicy(): SubagentPolicy {
    return resolveSubagentPolicy(this.config);
  }

  // ── spawn ──────────────────────────────────────────────────────────────

  /**
   * 在父会话下派生子代理。
   *
   * @param parentSessionId 父会话 id（来自上下文，不由调用方指定）
   * @param input.task 任务指令；input.label 可选标题
   * @param viewer 调用主体（HTTP 面传真实用户；内部可信调用传 undefined）
   * @param budgetOverride 可选收窄预算（逐项 ≤ 父会话预算）
   */
  async spawn(
    parentSessionId: string,
    input: SpawnSubagentInput,
    viewer?: AuthUser | null,
    budgetOverride?: Partial<AgentBudget>,
  ): Promise<SpawnSubagentResult> {
    const task = input.task?.trim() ?? "";
    if (!task) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "spawn_subagent: 任务指令不能为空",
      });
    }
    if (task.length > AgentSubagentService.MAX_TEXT_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `任务指令超出 ${AgentSubagentService.MAX_TEXT_LENGTH} 字上限`,
      });
    }

    const { announceMode, batchId } = normalizeSpawnAnnounceOptions(
      input.announceMode,
      input.batchId,
    );

    const parent = await this.sessions.requireById(parentSessionId);
    assertAgentSessionAccess(viewer, parent);

    if (AGENT_TERMINAL_STATUSES.includes(parent.status)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `父会话已处于终态（${parent.status}），不能再派生子代理`,
      });
    }

    const depth = await this.ancestorDepth(parent.id);
    if (depth >= AgentSubagentService.MAX_DEPTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `子代理嵌套深度已达上限（${AgentSubagentService.MAX_DEPTH} 层），禁止继续派生`,
      });
    }

    const policy = this.getPolicy();
    const children = (await this.sessions.findChildren?.(parent.id)) ?? [];
    const current = children.filter(
      (c) => !AGENT_TERMINAL_STATUSES.includes(c.status),
    ).length;
    if (current >= policy.maxConcurrent) {
      throw new AppError(ErrorCode.SUBAGENT_CONCURRENCY_LIMIT, {
        current,
        limit: policy.maxConcurrent,
      });
    }

    const budget = this.narrowBudget(parent, budgetOverride);

    // 子 Agent 单调减权（Wave 59 A5）：创建前 fail-closed 校验工具集 / 作用域 /
    // 审批策略 / 会话级权限规则都必须是父会话的合法子集；越权即拒绝，不落库、
    // 不投递首条指令，并留下结构化拒绝原因（codes + detail）。
    const parentContext = isPlainRecord(parent.contextJson)
      ? parent.contextJson
      : {};
    const violations = findChildAgentMonotonicViolations({
      parent: {
        kind: parent.kind,
        scopeJson: parent.scopeJson ?? null,
        contextJson: parent.contextJson ?? null,
      },
      child: {
        toolAllowlist: input.toolAllowlist,
        scopeOverride: input.scopeOverride,
        approvalPolicyOverride: input.approvalPolicyOverride,
        toolPermissionRulesOverride: input.toolPermissionRulesOverride,
      },
    });
    if (violations.length > 0) {
      this.logRejectedSpawn(parent.id, violations);
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          `spawn_subagent: 子会话权限不得超出父会话（` +
          `${violations.map((v) => v.code).join(", ")}）：` +
          violations.map((v) => v.detail).join("; "),
        reasonCodes: violations.map((v) => v.code),
      });
    }

    // 合法子集：继承父会话的安全相关上下文（审批策略 / 会话规则 / 员工版本 /
    // 项目 / 工具白名单），再叠加经过校验的收窄覆盖。缺省继承可避免「子会话
    // 丢掉父会话的审批策略 → 相对父会话被放宽」。
    const inheritedPolicyContext: Record<string, unknown> = {};
    for (const key of [
      "employeeId",
      "versionId",
      "employeeVersionId",
      "projectId",
      "approvalPolicy",
      "toolPermissionRules",
      "toolAllowlist",
    ]) {
      if (parentContext[key] !== undefined) {
        inheritedPolicyContext[key] = parentContext[key];
      }
    }
    const childScope = input.scopeOverride ?? parent.scopeJson ?? {};

    const child = await this.sessions.create({
      kind: parent.kind,
      triggerSource: `agent:${parent.id}`,
      createdBy: parent.createdBy ?? null,
      parentSessionId: parent.id,
      title: input.label?.trim() ?? parent.title ?? null,
      context: {
        ...inheritedPolicyContext,
        ...(input.approvalPolicyOverride !== undefined
          ? { approvalPolicy: input.approvalPolicyOverride }
          : {}),
        ...(input.toolPermissionRulesOverride !== undefined
          ? { toolPermissionRules: input.toolPermissionRulesOverride }
          : {}),
        ...(input.toolAllowlist !== undefined
          ? { toolAllowlist: [...input.toolAllowlist] }
          : {}),
        instruction: task,
        label: input.label?.trim() ?? null,
        parentSessionId: parent.id,
        subagent: true,
        ...(input.announceMode !== undefined ? { announceMode } : {}),
        ...(batchId !== null ? { batchId } : {}),
      },
      scope: childScope,
      budget,
      subagentTimeoutAt: new Date(Date.now() + policy.timeoutMs),
    });

    // W45-5：直接条件 SQL 写入新增回报列，避免侵入 AgentSession 实体定义。
    if (this.dataSource) {
      await this.dataSource.query(
        `UPDATE "agent_sessions"
            SET "subagentAnnounceMode" = $2,
                "subagentBatchId" = $3
          WHERE "id" = $1`,
        [child.id, announceMode, batchId],
      );
    }

    // 复用既有消息 / 入队链路把首条任务指令投递给子会话（不直写 run()、不绕过状态机）。
    await this.stream.sendMessageAndResume(child.id, {
      content: task,
      actor: `agent:${parent.id}`,
      // 内部可信调用：viewer 留空，归属由父会话上下文保证。
      viewer: undefined,
    });

    this.logger.log(
      `subagent spawned: parent=${parent.id} child=${child.id} depth=${depth + 1} ` +
        `announceMode=${announceMode} batchId=${batchId ?? "none"}`,
    );
    return {
      childSessionId: child.id,
      status: child.status,
      kind: child.kind,
      ...(input.announceMode !== undefined ? { announceMode } : {}),
      ...(batchId !== null ? { batchId } : {}),
    };
  }

  // ── tree ──────────────────────────────────────────────────────────────

  /**
   * W45-5：返回以 `rootSessionId` 为根的完整父子拓扑树（含状态、回报态与耗时），
   * 供前端拓扑面板与 CLI `acf agent tree` 消费。
   */
  async getSubagentTree(
    rootSessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SubagentTreeResult> {
    const root = await this.sessions.requireById(rootSessionId);
    assertAgentSessionAccess(viewer, root);

    if (this.dataSource) {
      const { rows, truncated } = await querySubagentTreeRows(
        this.dataSource,
        root.id,
      );
      if (rows.length > 0) {
        return buildSubagentTree(root.id, rows, { truncated });
      }
    }

    // 无 DataSource（内存单测替身）时按 findChildren 广度优先组装同形拓扑。
    const rows: SubagentTreeRow[] = [];
    const queue: Array<{ session: AgentSession; depth: number }> = [
      { session: root, depth: 0 },
    ];
    const visited = new Set<string>([root.id]);
    let truncated = false;

    while (queue.length > 0) {
      const next = queue.shift()!;
      rows.push(sessionToTreeRow(next.session, next.depth));
      if (rows.length >= SUBAGENT_TREE_MAX_NODES) {
        if (queue.length > 0) truncated = true;
        break;
      }
      if (next.depth >= SUBAGENT_TREE_MAX_DEPTH) continue;
      const children =
        (await this.sessions.findChildren?.(next.session.id)) ?? [];
      for (const child of children) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        queue.push({ session: child, depth: next.depth + 1 });
      }
    }

    return buildSubagentTree(root.id, rows, { truncated });
  }

  // ── list ──────────────────────────────────────────────────────────────

  /** 列出父会话的直接子代理。 */
  async listChildren(
    parentSessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionSummary[]> {
    const parent = await this.sessions.requireById(parentSessionId);
    assertAgentSessionAccess(viewer, parent);
    const children = await this.sessions.findChildren(parentSessionId);
    return children.map((c) => this.toSummary(c));
  }

  // ── status / control ──────────────────────────────────────────────────

  /**
   * 读取子代理状态摘要。
   *
   * @param expectedParentId 工具上下文给出的父会话 id；提供时要求子会话必须挂在
   *   该父会话下（防跨会话操纵）。HTTP 面可省略，改用 viewer 归属判定。
   */
  async getStatus(
    childSessionId: string,
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<AgentSessionSummary> {
    const child = await this.requireOwned(
      childSessionId,
      viewer,
      expectedParentId,
    );
    return this.toSummary(child);
  }

  /** 向在管子代理追加指令（终态子会话拒绝投递）。 */
  async sendInstruction(
    childSessionId: string,
    message: string,
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<{ sessionId: string; status: string; action: string }> {
    const text = message?.trim() ?? "";
    if (!text) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "发给子代理的消息不能为空",
      });
    }
    if (text.length > AgentSubagentService.MAX_TEXT_LENGTH) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `消息超出 ${AgentSubagentService.MAX_TEXT_LENGTH} 字上限`,
      });
    }
    const child = await this.requireOwned(
      childSessionId,
      viewer,
      expectedParentId,
    );
    const result = await this.stream.sendMessageAndResume(child.id, {
      content: text,
      actor: `agent:${child.parentSessionId ?? child.id}`,
      viewer: undefined,
    });
    return {
      sessionId: child.id,
      status: result.status,
      action: result.action,
    };
  }

  /** 终止子代理（走既有取消路径：清理 pending 审批、置终态、广播 worker 停止）。 */
  async stop(
    childSessionId: string,
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<{ sessionId: string; status: string; aborted: boolean }> {
    const child = await this.requireOwned(
      childSessionId,
      viewer,
      expectedParentId,
    );
    const result = await this.stream.requestAbort(
      child.id,
      `agent:${child.parentSessionId ?? child.id}`,
      undefined,
    );
    return {
      sessionId: child.id,
      status: result.status,
      aborted: result.aborted,
    };
  }

  /** 读取子代理最后结论（最后一条 assistant 步 + 会话摘要；不泄露完整历史）。 */
  async readResult(
    childSessionId: string,
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<AgentSubagentResult> {
    const child = await this.requireOwned(
      childSessionId,
      viewer,
      expectedParentId,
    );
    const steps = (await this.sessions.listSteps?.(child.id)) ?? [];
    const lastAssistant = [...steps]
      .reverse()
      .find((s) => s.role === "assistant" && s.content != null);
    return {
      sessionId: child.id,
      status: child.status,
      summary: child.summary ?? null,
      lastAssistant: lastAssistant
        ? { seq: lastAssistant.seq, content: lastAssistant.content }
        : null,
      totalSteps: child.totalSteps,
    };
  }

  // ── wait ──────────────────────────────────────────────────────────────

  /**
   * 等待单个子代理到达终态（或超时）。
   *
   * 先 requireOwned（归属校验），随后按 pollIntervalMs 轮询 sessions.findById
   * 直到终态或 timeoutMs（默认 30000ms，最大 120000ms）。
   */
  async waitForResult(
    childSessionId: string,
    opts?: { timeoutMs?: number; pollIntervalMs?: number },
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<AgentSubagentWaitResult> {
    let child = await this.requireOwned(
      childSessionId,
      viewer,
      expectedParentId,
    );
    const startedAt = Date.now();
    const timeoutMs = normalizeSubagentWaitTimeout(opts?.timeoutMs);
    const pollIntervalMs = normalizeSubagentWaitPollInterval(
      opts?.pollIntervalMs,
    );
    const deadline = startedAt + timeoutMs;
    while (!AGENT_TERMINAL_STATUSES.includes(child.status)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(pollIntervalMs, remaining)),
      );
      const fresh = await this.sessions.findById(childSessionId);
      if (fresh) child = fresh;
    }
    const done = AGENT_TERMINAL_STATUSES.includes(child.status);
    const steps = (await this.sessions.listSteps?.(child.id)) ?? [];
    const lastAssistant = [...steps]
      .reverse()
      .find((s) => s.role === "assistant" && s.content != null);
    return {
      sessionId: child.id,
      status: child.status,
      done,
      timedOut: !done,
      waitedMs: Math.max(0, Date.now() - startedAt),
      summary: child.summary ?? null,
      lastAssistant: lastAssistant
        ? { seq: lastAssistant.seq, content: lastAssistant.content }
        : null,
      totalSteps: child.totalSteps,
    };
  }

  /**
   * 等待并聚合指定父会话的全部直接子代理。
   *
   * 每个子项复用 waitForResult（viewer / expectedParentId 透传），并汇总
   * total / done / pending / timedOut 计数。
   */
  async waitForAllChildren(
    parentSessionId: string,
    opts?: { timeoutMs?: number; pollIntervalMs?: number },
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<AgentSubagentWaitAllResult> {
    const parent = await this.sessions.requireById(parentSessionId);
    if (expectedParentId !== undefined) {
      if (parent.id !== expectedParentId) {
        throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, {
          sessionId: parent.id,
        });
      }
    } else {
      assertAgentSessionAccess(viewer, parent);
    }
    const children = (await this.sessions.findChildren?.(parent.id)) ?? [];
    const startedAt = Date.now();
    const items = await Promise.all(
      children.map((child) =>
        this.waitForResult(
          child.id,
          opts,
          viewer,
          expectedParentId ?? parent.id,
        ),
      ),
    );
    const done = items.filter((item) => item.done).length;
    return {
      total: items.length,
      done,
      pending: items.length - done,
      timedOut: items.filter((item) => item.timedOut).length,
      waitedMs: Math.max(0, Date.now() - startedAt),
      items,
    };
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  /**
   * 归属校验：expectedParentId 优先（工具链路防越权）；其次 viewer 归属判定。
   * 不满足一律 AGENT_SESSION_NOT_FOUND（不泄露会话存在性）。
   */
  private async requireOwned(
    childSessionId: string,
    viewer?: AuthUser | null,
    expectedParentId?: string,
  ): Promise<AgentSession> {
    const child = await this.sessions.requireById(childSessionId);
    if (expectedParentId !== undefined) {
      if (child.parentSessionId !== expectedParentId) {
        throw new AppError(ErrorCode.AGENT_SESSION_NOT_FOUND, {
          sessionId: child.id,
        });
      }
    } else {
      assertAgentSessionAccess(viewer, child);
    }
    return child;
  }

  /** 沿 parentSessionId 向上走，返回祖先代数（根会话 = 0）。 */
  private async ancestorDepth(sessionId: string): Promise<number> {
    let depth = 0;
    let currentId: string | null = sessionId;
    const seen = new Set<string>();
    while (currentId && depth <= AgentSubagentService.MAX_DEPTH) {
      if (seen.has(currentId)) break;
      seen.add(currentId);
      const current = await this.sessions.findById(currentId);
      if (!current || !current.parentSessionId) break;
      depth += 1;
      currentId = current.parentSessionId;
    }
    return depth;
  }

  /** 预算逐项收窄：继承父会话快照，覆盖值不得高于父会话。 */
  private narrowBudget(
    parent: AgentSession,
    override?: Partial<AgentBudget>,
  ): AgentBudget {
    const base: AgentBudget = parent.budgetJson ?? {
      maxSteps: 20,
      maxTokens: 120_000,
      wallClockMs: 600_000,
      maxToolCalls: 40,
    };
    if (!override) return { ...base };
    const pick = (key: keyof AgentBudget, value?: number): number =>
      value === undefined ? base[key] : Math.min(base[key], Math.max(1, value));
    return {
      maxSteps: pick("maxSteps", override.maxSteps),
      maxTokens: pick("maxTokens", override.maxTokens),
      wallClockMs: pick("wallClockMs", override.wallClockMs),
      maxToolCalls: pick("maxToolCalls", override.maxToolCalls),
    };
  }

  private toSummary(session: AgentSession): AgentSessionSummary {
    return {
      id: session.id,
      status: session.status,
      kind: session.kind,
      title: session.title ?? null,
      parentSessionId: session.parentSessionId ?? null,
      totalSteps: session.totalSteps,
      totalToolCalls: session.totalToolCalls,
      totalTokensIn: session.totalTokensIn,
      totalTokensOut: session.totalTokensOut,
      waitingFor: session.waitingFor ?? null,
      subagentTimeoutAt: session.subagentTimeoutAt ?? null,
      createdAt: session.createdAt,
    };
  }

  /**
   * 记录单调减权拒绝原因（可审计）：结构化 warn 日志携带 parentSessionId /
   * codes / detail；拒绝本身由调用方 fail-closed 抛出（不新建子会话、不投递）。
   * 不新增 audit_logs action（docs/audit 守卫与文件边界不允许改文档）。
   */
  private logRejectedSpawn(
    parentSessionId: string,
    violations: readonly ChildAgentMonotonicViolation[],
  ): void {
    const codes = [...new Set(violations.map((v) => v.code))];
    const shown = violations.slice(0, 8);
    this.logger.warn(
      `subagent spawn rejected by monotonic guard: parent=${parentSessionId} ` +
        `codes=${codes.join(",")} ` +
        `violations=${violations.length} ` +
        `detail=${JSON.stringify(shown)}`,
    );
  }
}

/** 子代理摘要（列表 / status 共用）。 */
export interface AgentSessionSummary {
  id: string;
  status: string;
  kind: string;
  title: string | null;
  parentSessionId: string | null;
  totalSteps: number;
  totalToolCalls: number;
  totalTokensIn: number;
  totalTokensOut: number;
  waitingFor: string | null;
  subagentTimeoutAt: Date | null;
  createdAt: Date;
}

/** readResult 返回形状。 */
export interface AgentSubagentResult {
  sessionId: string;
  status: string;
  summary: string | null;
  lastAssistant: { seq: number; content: string | null } | null;
  totalSteps: number;
}

/** waitForResult 返回形状。 */
export interface AgentSubagentWaitResult {
  sessionId: string;
  status: string;
  done: boolean;
  timedOut: boolean;
  waitedMs: number;
  summary: string | null;
  lastAssistant: { seq: number; content: string | null } | null;
  totalSteps: number;
}

/** waitForAllChildren 聚合返回形状。 */
export interface AgentSubagentWaitAllResult {
  total: number;
  done: number;
  pending: number;
  timedOut: number;
  waitedMs: number;
  items: AgentSubagentWaitResult[];
}

export const SUBAGENT_WAIT_TIMEOUT_MS_DEFAULT = 30000;
export const SUBAGENT_WAIT_TIMEOUT_MS_MAX = 120000;
export const SUBAGENT_WAIT_POLL_INTERVAL_MS_DEFAULT = 250;

function normalizeSubagentWaitTimeout(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return SUBAGENT_WAIT_TIMEOUT_MS_DEFAULT;
  return Math.min(Math.trunc(n), SUBAGENT_WAIT_TIMEOUT_MS_MAX);
}

function normalizeSubagentWaitPollInterval(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return SUBAGENT_WAIT_POLL_INTERVAL_MS_DEFAULT;
  }
  return Math.trunc(n);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeSpawnAnnounceOptions(
  rawMode?: SubagentAnnounceMode,
  rawBatchId?: string,
): { announceMode: SubagentAnnounceMode; batchId: string | null } {
  if (
    rawMode !== undefined &&
    !(SUBAGENT_ANNOUNCE_MODES as readonly string[]).includes(rawMode)
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "spawn_subagent: announceMode 仅支持 'each' 或 'barrier'",
    });
  }
  const trimmedBatchId =
    typeof rawBatchId === "string" ? rawBatchId.trim() : "";
  if (rawBatchId !== undefined && !UUID_SHAPE_RE.test(trimmedBatchId)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "spawn_subagent: batchId 必须是合法 UUID",
    });
  }
  const announceMode: SubagentAnnounceMode = rawMode ?? "each";
  const batchId = trimmedBatchId ? trimmedBatchId : null;
  if (announceMode === "barrier" && batchId === null) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "spawn_subagent: announceMode 为 'barrier' 时必须提供 batchId",
    });
  }
  return { announceMode, batchId };
}

function sessionToTreeRow(
  session: AgentSession,
  depth: number,
): SubagentTreeRow {
  const ctx = (session.contextJson ?? null) as Record<string, unknown> | null;
  const ctxMode =
    ctx?.announceMode === "each" || ctx?.announceMode === "barrier"
      ? ctx.announceMode
      : null;
  const ctxBatchId = typeof ctx?.batchId === "string" ? ctx.batchId : null;
  return {
    id: session.id,
    parentSessionId: session.parentSessionId ?? null,
    status: session.status,
    kind: session.kind,
    title: session.title ?? null,
    summary: session.summary ?? null,
    errorMessage: session.errorMessage ?? null,
    totalSteps: session.totalSteps,
    totalToolCalls: session.totalToolCalls,
    totalTokensIn: session.totalTokensIn,
    totalTokensOut: session.totalTokensOut,
    waitingFor: session.waitingFor ?? null,
    subagentTimeoutAt: session.subagentTimeoutAt ?? null,
    subagentAnnouncedAt: null,
    subagentBatchId: ctxBatchId,
    subagentAnnounceMode: ctxMode,
    startedAt: session.startedAt ?? null,
    finishedAt: session.finishedAt ?? null,
    createdAt: session.createdAt,
    depth,
  };
}
