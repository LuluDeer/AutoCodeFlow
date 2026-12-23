import { randomUUID } from "node:crypto";
import type { EntityManager, Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { isApiKeyUser } from "../../common/interfaces/auth-user.interface";
import {
  TaskExecution,
  type ExecutionTriggerContext,
  type ExecutionTriggerSource,
} from "./entities/task-execution.entity";

// 便于触发器/调度器等调用方从单一 util 入口取类型（实体文件仍是定义源）。
export type {
  ExecutionTriggerContext,
  ExecutionTriggerSource,
} from "./entities/task-execution.entity";

/**
 * ADR-048（S0-a）：执行触发来源与执行谱系的**纯逻辑/持久化辅助**。
 *
 * 为什么单独成文件：`task.service.ts` / `scheduler.service.ts` 都已顶到
 * `check:size-caps` 基线，来源推导、链深校验、失败回退与字段构造全部放在
 * 这里，service 只留最小接线。本文件不 import TaskService，避免模块环。
 */

/** 链深上限（ADR-048 TP-05：超过 5 层拒绝）。 */
export const EXECUTION_TRIGGER_MAX_CHAIN_DEPTH = 5;

/** 执行行上由触发上下文派生的列（ADR-048 四列 + agentSessionId 列）。 */
export interface ExecutionTriggerColumns {
  triggerSource: ExecutionTriggerSource | null;
  triggerContext: ExecutionTriggerContext | null;
  correlationId: string | null;
  parentExecutionId: string | null;
  /**
   * `task_executions.agentSessionId` 独立列（迁移 1790000000040）。
   * 此前只有 trigger_context jsonb 里有该值、独立列无写入点，会话→执行→
   * 产物回流查询（workbench 产物摘要）恒空。ADR-055 起由本收口统一写列；
   * 非 UUID 形态降为 null，绝不让来源字段写失败阻断触发。
   */
  agentSessionId: string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TriggerWarn = (message: string) => void;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把触发上下文转为落库四列。
 *
 * - 缺省 `correlationId` 时由服务端生成（ADR-048：首个触发无上游即新链）；
 * - `trigger_context` 只存 actor 侧字段，`correlationId` / `parentExecutionId`
 *   在独立列（避免同一事实两份拷贝）；
 * - 构造/序列化失败只 warn 并回退 `{source:'system', actorType:'system'}`，
 *   由调用方继续落执行主行——绝不因来源字段写失败阻断触发。
 */
export function toExecutionTriggerColumns(
  context: ExecutionTriggerContext | null | undefined,
  warn: TriggerWarn,
): ExecutionTriggerColumns {
  const correlationId =
    typeof context?.correlationId === "string" &&
    context.correlationId.trim().length > 0
      ? context.correlationId.trim()
      : randomUUID();
  const parentExecutionId = context?.parentExecutionId ?? null;
  if (!context) {
    return {
      triggerSource: null,
      triggerContext: null,
      correlationId,
      parentExecutionId,
      agentSessionId: null,
    };
  }
  try {
    const triggerContext: ExecutionTriggerContext = {
      source: context.source,
      actorType: context.actorType,
      actorId: context.actorId ?? null,
      actorLabel: context.actorLabel ?? null,
      principalId: context.principalId ?? null,
      apiKeyId: context.apiKeyId ?? null,
      agentSessionId: context.agentSessionId ?? null,
      client: context.client ?? null,
    };
    // 校验可序列化（例如外部注入值含 BigInt / 抛异常的 getter）——真正落库
    // 前失败可在这里回退，而不是让整个 INSERT 失败。
    JSON.stringify(triggerContext);
    return {
      triggerSource: context.source,
      triggerContext,
      correlationId,
      parentExecutionId,
      agentSessionId:
        typeof context.agentSessionId === "string" &&
        UUID_PATTERN.test(context.agentSessionId.trim())
          ? context.agentSessionId.trim()
          : null,
    };
  } catch (error: unknown) {
    warn(
      `ADR-048: trigger_context 构造失败，回退 system 来源（不阻断触发）：${errorMessage(error)}`,
    );
    return {
      triggerSource: "system",
      triggerContext: { source: "system", actorType: "system" },
      correlationId,
      parentExecutionId,
      agentSessionId: null,
    };
  }
}

/**
 * 链深校验：新执行本身算第 1 层，沿 `parent_execution_id` 向上数。
 * 超过 `EXECUTION_TRIGGER_MAX_CHAIN_DEPTH` 抛稳定错误码。
 */
export async function assertExecutionTriggerChainDepth(
  execRepo: Pick<Repository<TaskExecution>, "findOne">,
  parentExecutionId: string,
): Promise<void> {
  let current: string | null = parentExecutionId;
  let depth = 1;
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current)) {
      throw new AppError("EXECUTION_TRIGGER_CHAIN_TOO_DEEP", {
        maxDepth: EXECUTION_TRIGGER_MAX_CHAIN_DEPTH,
      });
    }
    seen.add(current);
    depth += 1;
    if (depth > EXECUTION_TRIGGER_MAX_CHAIN_DEPTH) {
      throw new AppError("EXECUTION_TRIGGER_CHAIN_TOO_DEEP", {
        maxDepth: EXECUTION_TRIGGER_MAX_CHAIN_DEPTH,
      });
    }
    const parent = await execRepo.findOne({
      where: { id: current },
      select: { id: true, parentExecutionId: true },
    });
    if (!parent) return;
    current = parent.parentExecutionId ?? null;
  }
}

/** 触发入口准备：先做链深校验，再构造四列（失败回退都在构造内）。 */
export async function prepareExecutionTriggerProvenance(
  execRepo: Pick<Repository<TaskExecution>, "findOne">,
  context: ExecutionTriggerContext | null | undefined,
  warn: TriggerWarn,
): Promise<ExecutionTriggerColumns> {
  if (context?.parentExecutionId) {
    await assertExecutionTriggerChainDepth(execRepo, context.parentExecutionId);
  }
  return toExecutionTriggerColumns(context, warn);
}

/**
 * 落执行行（带 provenance）。`trigger_context` 写失败时回退 system 来源并
 * 重试一次；执行主行不受影响。第二次仍失败才把原始错误上抛。
 */
export async function saveExecutionWithTriggerProvenance(
  manager: Pick<EntityManager, "create" | "save">,
  payload: Partial<TaskExecution>,
  columns: ExecutionTriggerColumns,
  warn: TriggerWarn,
): Promise<TaskExecution> {
  try {
    return await manager.save(
      manager.create(TaskExecution, { ...payload, ...columns }),
    );
  } catch (error: unknown) {
    if (!columns.triggerContext) throw error;
    warn(
      `ADR-048: trigger_context 写入失败，回退 system 来源并重试执行主行：${errorMessage(error)}`,
    );
    const fallback: ExecutionTriggerColumns = {
      ...columns,
      triggerSource: "system",
      triggerContext: { source: "system", actorType: "system" },
      // 回退行不再声称会话归属，避免来源字段写失败时留下半真关联。
      agentSessionId: null,
    };
    try {
      return await manager.save(
        manager.create(TaskExecution, { ...payload, ...fallback }),
      );
    } catch {
      throw error;
    }
  }
}

/** 调度器 Cron / 周期 / misfire 补偿：source=schedule，client=internal。 */
export function buildScheduleTriggerContext(): ExecutionTriggerContext {
  return {
    source: "schedule",
    actorType: "system",
    actorId: "scheduler",
    client: "internal",
    correlationId: randomUUID(),
  };
}

/** 调度器直接建行用：把 schedule 上下文转成四列。 */
export function buildScheduleExecutionTriggerColumns(
  warn: TriggerWarn,
): ExecutionTriggerColumns {
  return toExecutionTriggerColumns(buildScheduleTriggerContext(), warn);
}

/** 任务 Webhook：source=webhook，actorId=webhook:<taskId>，client=webhook。 */
export function buildWebhookTriggerContext(
  taskId: string,
): ExecutionTriggerContext {
  return {
    source: "webhook",
    actorType: "system",
    actorId: `webhook:${taskId}`,
    client: "webhook",
    correlationId: randomUUID(),
  };
}

/**
 * 依赖扇出：source=dependency，parentExecutionId=父执行 id。
 * 父行有 correlationId 时继承，否则生成新链。
 */
export async function buildDependencyTriggerContext(
  execRepo: Pick<Repository<TaskExecution>, "findOne">,
  parentExecutionId: string | null | undefined,
  warn: TriggerWarn,
): Promise<ExecutionTriggerContext> {
  let correlationId: string | null = null;
  if (parentExecutionId) {
    try {
      const parent = await execRepo.findOne({
        where: { id: parentExecutionId },
        select: { id: true, correlationId: true },
      });
      correlationId = parent?.correlationId ?? null;
    } catch (error: unknown) {
      warn(
        `ADR-048: 读取父执行 ${parentExecutionId} 的 correlationId 失败，改为生成新链：${errorMessage(error)}`,
      );
    }
  }
  return {
    source: "dependency",
    actorType: "system",
    actorId: parentExecutionId
      ? `dependency:${parentExecutionId}`
      : "dependency",
    client: "internal",
    parentExecutionId: parentExecutionId ?? null,
    correlationId: correlationId ?? randomUUID(),
  };
}

/** 内部 tool binder：source=agent，actorType=agent_session。 */
export function buildAgentSessionTriggerContext(ctx?: {
  sessionId?: string;
  actor?: { id?: number };
}): ExecutionTriggerContext {
  return {
    source: "agent",
    actorType: "agent_session",
    actorId: ctx?.sessionId ?? null,
    agentSessionId: ctx?.sessionId ?? null,
    principalId: ctx?.actor?.id ?? null,
    client: "internal",
    correlationId: randomUUID(),
  };
}

export interface HttpTriggerResolution {
  /** API Key 触发时兼容写 `triggerType='agent'`。 */
  triggerTypeOverride?: "agent";
  triggerContext: ExecutionTriggerContext;
}

function readHeader(
  headers: Record<string, unknown> | undefined,
  name: string,
): string | undefined {
  const raw = headers?.[name] ?? headers?.[name.toLowerCase()];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== "string") return undefined;
  const value = first.trim();
  return value.length > 0 ? value : undefined;
}

/**
 * HTTP 触发面来源推导（JWT / API Key）。身份只从认证主体推导；`X-ACF-Client`
 * 仅作展示标签，`X-ACF-Correlation-Id` 非法 UUID → 400。
 */
export function resolveHttpTriggerContext(
  user: RequestUser | null | undefined,
  headers?: Record<string, unknown>,
): HttpTriggerResolution {
  const correlationHeader = readHeader(headers, "x-acf-correlation-id");
  if (correlationHeader && !UUID_PATTERN.test(correlationHeader)) {
    throw new AppError("VALIDATION_FAILED", {
      detail: "X-ACF-Correlation-Id must be a valid UUID",
    });
  }
  const clientHeader = readHeader(headers, "x-acf-client");
  const correlationId = correlationHeader ?? randomUUID();
  if (!user) {
    return {
      triggerContext: {
        source: "system",
        actorType: "system",
        actorId: "system",
        client: clientHeader ?? "web",
        correlationId,
      },
    };
  }
  if (isApiKeyUser(user)) {
    return {
      triggerTypeOverride: "agent",
      triggerContext: {
        source: "agent",
        actorType: "api_key",
        actorId: String(user.apiKeyId),
        actorLabel: `api-key:${user.keyPrefix}`,
        principalId: user.userId,
        apiKeyId: user.apiKeyId,
        client: clientHeader ?? "api",
        correlationId,
      },
    };
  }
  return {
    triggerContext: {
      source: "human",
      actorType: "user",
      actorId: String(user.id),
      actorLabel: user.username,
      principalId: user.id,
      client: clientHeader ?? "web",
      correlationId,
    },
  };
}
