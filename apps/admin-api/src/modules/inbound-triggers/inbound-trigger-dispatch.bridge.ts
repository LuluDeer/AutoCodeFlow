import { Injectable, Logger, Optional, type Type } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AGENT_TERMINAL_STATUSES } from "../agent/entities/agent-session.entity";
import { AgentEventStreamService } from "../agent/runtime/agent-event-stream.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { EmployeeDeskService } from "../employee/employee-desk.service";
import type {
  EmployeeChatDispatchInput,
  EmployeeChatDispatchPort,
  EmployeeChatDispatchResult,
} from "../im-identity/channel-inbound-router.service";
import { TaskService } from "../task/task.service";
import { User, UserRole } from "../users/entities/user.entity";
import { UsersService } from "../users/users.service";
import type {
  InboundTriggerDispatchContext,
  InboundTriggerDispatchPort,
  InboundTriggerDispatchResult,
} from "./inbound-trigger.types";

const MAX_DISPATCH_PROMPT_LENGTH = 4000;
const MAX_DISPATCH_TITLE_LENGTH = 120;
const TERMINAL_STATUS_SET = new Set<string>(AGENT_TERMINAL_STATUSES);

/**
 * 派发桥接器的可配置依赖（既支持 `AgentModule.onModuleInit` 传 `moduleRef + sessions + eventStream`
 * 惰性解析跨模块服务，也支持单测直接注入最小内存替身）。
 */
export interface InboundTriggerDispatchBridgeDeps {
  moduleRef?: Pick<ModuleRef, "get"> | null;
  sessions?: Pick<AgentSessionService, "findById"> | null;
  eventStream?: Pick<AgentEventStreamService, "sendMessageAndResume"> | null;
  employeeDesk?: Pick<EmployeeDeskService, "startSession"> | null;
  taskService?: Pick<TaskService, "trigger"> | null;
  users?: Pick<UsersService, "findByIdOrNull"> | null;
  dataSource?: Pick<DataSource, "getRepository"> | null;
  resolveUser?: (userId: number) => Promise<AuthUser | null>;
}

interface SessionLookupProjection {
  id: string;
  status: string;
  contextJson?: Record<string, unknown> | null;
}

function extractContextEmployeeId(
  context: Record<string, unknown> | null | undefined,
): string | null {
  if (!context || typeof context !== "object") return null;
  const direct = context.employeeId;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const extra = context.extra;
  if (extra && typeof extra === "object" && !Array.isArray(extra)) {
    const nested = (extra as Record<string, unknown>).employeeId;
    if (typeof nested === "string" && nested.trim()) return nested.trim();
  }
  return null;
}

function buildFallbackAuthUser(userId: number): AuthUser {
  return {
    id: userId,
    username: `user:${userId}`,
    email: "",
    role: UserRole.USER,
    isActive: true,
  };
}

/**
 * 入站触发器与 IM 双向员工对话的统一运行时派发桥接器。
 *
 * 同时实现：
 * - `InboundTriggerDispatchPort`（签名入站 Webhook 路由器派发目标员工 / 任务）
 * - `EmployeeChatDispatchPort`（IM 入站路由命中 `employee_chat` 时的员工对话派发）
 *
 * 模块解耦设计：
 * - 跨模块依赖（`EmployeeDeskService` / `TaskService` / `UsersService` / `DataSource`）
 *   默认通过 `ModuleRef.get(..., { strict: false })` 惰性解析，避免 `InboundTriggersModule`、
 *   `ImIdentityModule`、`AgentModule`、`EmployeeModule`、`TaskModule` 之间形成模块环；
 * - 由 `AgentModule.onModuleInit` 创建实例并分别挂接到 `InboundTriggersService.setDispatchPort`
 *   与 `ChannelInboundRouterService.setDispatchPort`。
 */
@Injectable()
export class InboundTriggerDispatchBridge
  implements InboundTriggerDispatchPort, EmployeeChatDispatchPort
{
  private readonly logger = new Logger(InboundTriggerDispatchBridge.name);
  private customDeps: InboundTriggerDispatchBridgeDeps = {};

  constructor(
    @Optional()
    private readonly moduleRef?: ModuleRef,
    @Optional()
    private readonly sessions?: AgentSessionService,
    @Optional()
    private readonly eventStream?: AgentEventStreamService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
  ) {}

  /** 使用显式依赖（含 `ModuleRef` 或测试替身）构造桥接器实例。 */
  static fromDeps(
    deps: InboundTriggerDispatchBridgeDeps,
  ): InboundTriggerDispatchBridge {
    const bridge = new InboundTriggerDispatchBridge(
      (deps.moduleRef ?? undefined) as ModuleRef | undefined,
      (deps.sessions ?? undefined) as AgentSessionService | undefined,
      (deps.eventStream ?? undefined) as AgentEventStreamService | undefined,
      (deps.dataSource ?? undefined) as DataSource | undefined,
    );
    bridge.customDeps = { ...deps };
    return bridge;
  }

  // ── InboundTriggerDispatchPort ──────────────────────────────────────────

  async dispatch(
    ctx: InboundTriggerDispatchContext,
  ): Promise<InboundTriggerDispatchResult> {
    if (ctx.targetKind === "employee") {
      return this.dispatchToEmployee(ctx);
    }
    if (ctx.targetKind === "task") {
      return this.dispatchToTask(ctx);
    }
    throw new Error(
      `Unsupported inbound trigger targetKind: ${String(ctx.targetKind)}`,
    );
  }

  // ── EmployeeChatDispatchPort ────────────────────────────────────────────

  async dispatchInboundMessage(
    input: EmployeeChatDispatchInput,
  ): Promise<EmployeeChatDispatchResult> {
    const prompt = (input.message ?? "")
      .trim()
      .slice(0, MAX_DISPATCH_PROMPT_LENGTH);
    if (!prompt) {
      throw new Error("IM inbound message cannot be empty");
    }

    const owner = await this.requireActiveOwner(input.userId, "IM inbound");

    if (input.existingSessionId) {
      const reused = await this.trySteerOrResumeActiveSession({
        sessionId: input.existingSessionId,
        expectedEmployeeId: input.employeeId,
        prompt,
        mode: "followup",
        actor: `im:${input.platform}:${input.userId}`,
        owner,
      });
      if (reused) {
        return {
          sessionId: reused.sessionId,
          reusedSession: true,
          status: reused.status,
        };
      }
    }

    const employeeDesk = this.resolveEmployeeDesk();
    if (!employeeDesk) {
      throw new Error(
        "EmployeeDeskService is unavailable for IM employee chat dispatch",
      );
    }

    const title = `[${input.platform}] ${prompt}`
      .trim()
      .slice(0, MAX_DISPATCH_TITLE_LENGTH);
    const started = await employeeDesk.startSession(
      input.employeeId,
      { prompt, ...(title ? { title } : {}) },
      owner,
    );
    const sessionId =
      started && typeof started.sessionId === "string" ? started.sessionId : "";
    if (!sessionId) {
      throw new Error(
        "EmployeeDeskService.startSession returned empty sessionId",
      );
    }

    return {
      sessionId,
      reusedSession: false,
      status: started.status,
    };
  }

  // ── 内部派发实现 ────────────────────────────────────────────────────────

  private async dispatchToEmployee(
    ctx: InboundTriggerDispatchContext,
  ): Promise<InboundTriggerDispatchResult> {
    const owner = await this.requireActiveOwner(
      ctx.createdBy,
      `inbound trigger ${ctx.triggerId}`,
    );
    const rawPrompt = (ctx.renderedPrompt ?? "").trim();
    const prompt = (
      rawPrompt ||
      `Inbound trigger "${ctx.triggerName}" (${ctx.sourceType}) received an event.`
    ).slice(0, MAX_DISPATCH_PROMPT_LENGTH);

    if (
      ctx.sessionStrategy === "reuse_active_steer" &&
      ctx.activeSessionIdHint
    ) {
      const reused = await this.trySteerOrResumeActiveSession({
        sessionId: ctx.activeSessionIdHint,
        expectedEmployeeId: ctx.targetId,
        prompt,
        mode: "steer",
        actor: `trigger:${ctx.triggerId}`,
        owner,
        clientMessageId: ctx.deliveryRecordId,
      });
      if (reused) {
        return {
          sessionId: reused.sessionId,
          steered: true,
        };
      }
    }

    const employeeDesk = this.resolveEmployeeDesk();
    if (!employeeDesk) {
      throw new Error(
        "EmployeeDeskService is unavailable for inbound trigger dispatch",
      );
    }

    const title = `[${ctx.sourceType}] ${ctx.triggerName}`
      .trim()
      .slice(0, MAX_DISPATCH_TITLE_LENGTH);
    const started = await employeeDesk.startSession(
      ctx.targetId,
      { prompt, ...(title ? { title } : {}) },
      owner,
    );
    const sessionId =
      started && typeof started.sessionId === "string" ? started.sessionId : "";
    if (!sessionId) {
      throw new Error(
        "EmployeeDeskService.startSession returned empty sessionId",
      );
    }

    return {
      sessionId,
      steered: false,
    };
  }

  private async dispatchToTask(
    ctx: InboundTriggerDispatchContext,
  ): Promise<InboundTriggerDispatchResult> {
    const owner = await this.requireActiveOwner(
      ctx.createdBy,
      `inbound trigger ${ctx.triggerId}`,
    );
    const taskService = this.resolveTaskService();
    if (!taskService) {
      throw new Error(
        "TaskService is unavailable for inbound trigger dispatch",
      );
    }

    const prompt = (ctx.renderedPrompt ?? "")
      .trim()
      .slice(0, MAX_DISPATCH_PROMPT_LENGTH);
    const params: Record<string, unknown> = {
      inboundTriggerId: ctx.triggerId,
      inboundSourceType: ctx.sourceType,
      ...(ctx.deliveryId ? { inboundDeliveryId: ctx.deliveryId } : {}),
      ...(ctx.dedupKey ? { inboundDedupKey: ctx.dedupKey } : {}),
      ...(prompt ? { prompt } : {}),
    };

    const execution = await taskService.trigger(
      ctx.targetId,
      { params },
      { id: owner.id, role: owner.role },
      "webhook",
      {
        source: "webhook",
        actorType: "inbound_trigger",
        actorId: `inbound_trigger:${ctx.triggerId}`,
        actorLabel: ctx.triggerName,
        principalId: owner.id,
        client: ctx.sourceType,
        correlationId: ctx.deliveryRecordId,
      },
    );

    const executionId =
      execution && typeof (execution as { id?: unknown }).id === "string"
        ? (execution as { id: string }).id
        : null;

    return {
      sessionId: null,
      steered: false,
      executionId,
    };
  }

  /**
   * 尝试复用活跃会话注入新消息（steer / followup）。
   * 若会话已不存在、已进入任一终态（含 failed）、归属员工不匹配或 `sendMessageAndResume`
   * 返回 `rejected_terminal`，一律返回 `null` 由调用方回退新建员工会话。
   */
  private async trySteerOrResumeActiveSession(input: {
    sessionId: string;
    expectedEmployeeId: string;
    prompt: string;
    mode: "steer" | "followup";
    actor: string;
    owner: AuthUser;
    clientMessageId?: string;
  }): Promise<{ sessionId: string; status: string; action: string } | null> {
    const eventStream = this.resolveEventStream();
    if (!eventStream) return null;

    const sessions = this.resolveSessions();
    if (sessions) {
      let existing: SessionLookupProjection | null = null;
      try {
        existing = await sessions.findById(input.sessionId);
      } catch (err: unknown) {
        this.logger.warn(
          `[InboundTriggerDispatchBridge] session lookup failed for ${input.sessionId}, falling back to new session: ${this.errorText(err)}`,
        );
        return null;
      }
      if (!existing || TERMINAL_STATUS_SET.has(existing.status)) {
        return null;
      }
      const boundEmployeeId = extractContextEmployeeId(existing.contextJson);
      if (boundEmployeeId && boundEmployeeId !== input.expectedEmployeeId) {
        this.logger.warn(
          `[InboundTriggerDispatchBridge] hint session ${input.sessionId} belongs to employee ${boundEmployeeId}, expected ${input.expectedEmployeeId}; creating new session`,
        );
        return null;
      }
    }

    try {
      const outcome = await eventStream.sendMessageAndResume(input.sessionId, {
        content: input.prompt,
        mode: input.mode,
        actor: input.actor,
        viewer: input.owner,
        clientMessageId: input.clientMessageId,
      });
      if (!outcome || outcome.action === "rejected_terminal") {
        return null;
      }
      return {
        sessionId: outcome.sessionId || input.sessionId,
        status: outcome.status,
        action: outcome.action,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `[InboundTriggerDispatchBridge] steer/resume failed for session ${input.sessionId}, falling back to new session: ${this.errorText(err)}`,
      );
      return null;
    }
  }

  // ── 依赖解析与用户校验 ──────────────────────────────────────────────────

  private async requireActiveOwner(
    userId: number,
    scopeLabel: string,
  ): Promise<AuthUser> {
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error(
        `Invalid owner userId (${String(userId)}) for ${scopeLabel}`,
      );
    }

    if (this.customDeps.resolveUser) {
      const resolved = await this.customDeps.resolveUser(userId);
      if (!resolved || !resolved.isActive) {
        throw new Error(
          `Owner user ${userId} not found or inactive for ${scopeLabel}`,
        );
      }
      return resolved;
    }

    const users = this.resolveUsersService();
    if (users) {
      const user = await users.findByIdOrNull(userId);
      if (!user || !user.isActive) {
        throw new Error(
          `Owner user ${userId} not found or inactive for ${scopeLabel}`,
        );
      }
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
      };
    }

    const ds = this.resolveDataSource();
    if (ds) {
      const user = await ds.getRepository(User).findOne({
        where: { id: userId },
      });
      if (!user || !user.isActive) {
        throw new Error(
          `Owner user ${userId} not found or inactive for ${scopeLabel}`,
        );
      }
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        isActive: user.isActive,
      };
    }

    return buildFallbackAuthUser(userId);
  }

  private resolveFromModuleRef<T>(token: Type<T>): T | null {
    const ref = this.customDeps.moduleRef ?? this.moduleRef;
    if (!ref) return null;
    try {
      return ref.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private resolveSessions(): Pick<AgentSessionService, "findById"> | null {
    if (this.customDeps.sessions !== undefined) {
      return this.customDeps.sessions;
    }
    return this.sessions ?? this.resolveFromModuleRef(AgentSessionService);
  }

  private resolveEventStream(): Pick<
    AgentEventStreamService,
    "sendMessageAndResume"
  > | null {
    if (this.customDeps.eventStream !== undefined) {
      return this.customDeps.eventStream;
    }
    return (
      this.eventStream ?? this.resolveFromModuleRef(AgentEventStreamService)
    );
  }

  private resolveEmployeeDesk(): Pick<
    EmployeeDeskService,
    "startSession"
  > | null {
    if (this.customDeps.employeeDesk !== undefined) {
      return this.customDeps.employeeDesk;
    }
    return this.resolveFromModuleRef(EmployeeDeskService);
  }

  private resolveTaskService(): Pick<TaskService, "trigger"> | null {
    if (this.customDeps.taskService !== undefined) {
      return this.customDeps.taskService;
    }
    return this.resolveFromModuleRef(TaskService);
  }

  private resolveUsersService(): Pick<UsersService, "findByIdOrNull"> | null {
    if (this.customDeps.users !== undefined) {
      return this.customDeps.users;
    }
    return this.resolveFromModuleRef(UsersService);
  }

  private resolveDataSource(): Pick<DataSource, "getRepository"> | null {
    if (this.customDeps.dataSource !== undefined) {
      return this.customDeps.dataSource;
    }
    return this.dataSource ?? this.resolveFromModuleRef(DataSource);
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message || err.name : String(err);
  }
}

/**
 * 工厂函数：供 `AgentModule.onModuleInit` 一行创建桥接器并同时装配到
 * `InboundTriggersService.setDispatchPort(...)` 与 `ChannelInboundRouterService.setDispatchPort(...)`。
 */
export function createInboundTriggerDispatchBridge(
  deps: InboundTriggerDispatchBridgeDeps,
): InboundTriggerDispatchBridge {
  return InboundTriggerDispatchBridge.fromDeps(deps);
}
