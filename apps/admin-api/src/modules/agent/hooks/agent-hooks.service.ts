import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { FindManyOptions, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentHookRun } from "./entities/agent-hook-run.entity";
import { AgentLifecycleHook } from "./entities/agent-lifecycle-hook.entity";
import {
  defaultHookExecutor,
  HOOK_EXECUTOR,
  HookTimeoutError,
  type HookExecutor,
} from "./hook-executor";
import { hooksError } from "./hooks.errors";
import {
  aggregateHookDecisions,
  hookEventMatches,
  isHookEvent,
  isHookHandlerType,
  isHookOnError,
  parseHookOutput,
  type AggregatedHookDecision,
  type HookDecision,
  type HookEvent,
  type HookHandlerType,
  type HookOnError,
  type HookRunContext,
  type HookRunStatus,
} from "./hook.util";

export const HOOK_NAME_MAX_LENGTH = 200;
export const HOOK_MATCHER_MAX_LENGTH = 200;
export const HOOK_HANDLER_MAX_LENGTH = 8192;
export const HOOK_TIMEOUT_MS_DEFAULT = 5000;
export const HOOK_TIMEOUT_MS_MAX = 600000;
export const HOOK_LIST_LIMIT_DEFAULT = 50;
export const HOOK_LIST_LIMIT_MAX = 200;
const HOOK_ERROR_MAX_LENGTH = 2000;

export interface CreateAgentHookInput {
  name: string;
  event: HookEvent | string;
  matcher?: string | null;
  handlerType: HookHandlerType | string;
  handler: string;
  timeoutMs?: number;
  onError?: HookOnError | string;
  enabled?: boolean;
  priority?: number;
  createdBy?: string | null;
}

export type UpdateAgentHookInput = Partial<CreateAgentHookInput>;

export interface HookRunResult {
  hookId: string;
  hookName: string;
  event: HookEvent;
  decision: HookDecision;
  status: HookRunStatus;
  durationMs: number;
  error: string | null;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
}

export interface HookRunSummary extends AggregatedHookDecision {
  results: HookRunResult[];
}

export interface RunHooksOptions {
  /** false = 只试跑并返回聚合结果，不写 agent_hook_runs（POST /test 用）。 */
  record?: boolean;
  /** 可选：只试跑/执行指定 ID 的单条钩子（配合 record=false 可预览未启用的草稿钩子）。 */
  hookId?: string;
}

export interface ListHookRunsFilter {
  hookId?: string | null;
  event?: HookEvent | null;
}

function invalidInput(detail: string): never {
  throw hooksError("HOOKS_INVALID_INPUT", { detail });
}

function requireText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") invalidInput(`${label}必须是字符串`);
  const text = value.trim();
  if (text.length === 0) invalidInput(`${label}不能为空`);
  if (text.length > max) invalidInput(`${label}不能超过 ${max} 字`);
  return text;
}

function normalizeMatcher(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") invalidInput("matcher 必须是字符串");
  const matcher = value.trim();
  if (matcher.length === 0) return null;
  if (matcher.length > HOOK_MATCHER_MAX_LENGTH) {
    invalidInput(`matcher 不能超过 ${HOOK_MATCHER_MAX_LENGTH} 字`);
  }
  try {
    new RegExp(matcher);
  } catch (error) {
    throw hooksError("HOOKS_INVALID_MATCHER", {
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  return matcher;
}

function normalizeTimeoutMs(value: unknown): number {
  if (value === undefined || value === null) return HOOK_TIMEOUT_MS_DEFAULT;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > HOOK_TIMEOUT_MS_MAX
  ) {
    invalidInput(`timeoutMs 必须是 1..${HOOK_TIMEOUT_MS_MAX} 的整数`);
  }
  return value;
}

function normalizePriority(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    invalidInput("priority 必须是整数");
  }
  return value;
}

function normalizeOnError(value: unknown): HookOnError {
  if (value === undefined || value === null) return "allow";
  if (!isHookOnError(value)) invalidInput("onError 只能是 allow 或 deny");
  return value;
}

function normalizeEnabled(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "boolean") invalidInput("enabled 必须是布尔值");
  return value;
}

function normalizeHandlerType(value: unknown): HookHandlerType {
  if (!isHookHandlerType(value)) {
    invalidInput("handlerType 只能是 command 或 webhook");
  }
  return value;
}

function normalizeEvent(value: unknown): HookEvent {
  if (!isHookEvent(value)) invalidInput(`未知的 Hook 事件：${String(value)}`);
  return value;
}

function describeHookError(error: unknown): string {
  let text: string;
  if (error instanceof Error) {
    text = error.message;
  } else if (typeof error === "string") {
    text = error;
  } else {
    try {
      text = JSON.stringify(error);
    } catch {
      text = String(error);
    }
  }
  return text.slice(0, HOOK_ERROR_MAX_LENGTH);
}

function isTimeoutFailure(error: unknown): boolean {
  if (error instanceof HookTimeoutError) return true;
  const candidate = error as
    { name?: unknown; code?: unknown; message?: unknown } | null | undefined;
  const name = String(candidate?.name ?? "");
  const code = String(candidate?.code ?? "");
  const message = String(candidate?.message ?? "");
  return (
    name === "TimeoutError" ||
    name === "HookTimeoutError" ||
    code === "HOOK_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    /timeout|超时/i.test(message)
  );
}

/** 给任意 Hook 执行 Promise 套一层服务侧超时（即使注入的 executor 不自律）。 */
export function withHookTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new HookTimeoutError(timeoutMs));
    }, timeoutMs);
    timer.unref?.();
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 的配置 CRUD 与执行聚合。
 *
 * `runHooks` 逐条按 priority 降序执行命中的 enabled Hook：单条超时 / 异常
 * 都按该条 onError 兜底（'deny' 则记 deny，否则 allow），每执行一条写一行
 * agent_hook_runs 账本；最终裁决走 `aggregateHookDecisions`（deny > ask > allow）。
 */
@Injectable()
export class AgentHooksService {
  constructor(
    @InjectRepository(AgentLifecycleHook)
    private readonly hooks: Repository<AgentLifecycleHook>,
    @InjectRepository(AgentHookRun)
    private readonly runs: Repository<AgentHookRun>,
    @Optional()
    @Inject(HOOK_EXECUTOR)
    private readonly executor: HookExecutor = defaultHookExecutor,
  ) {}

  async list(): Promise<AgentLifecycleHook[]> {
    return this.hooks.find({
      order: { priority: "DESC", createdAt: "ASC" },
    });
  }

  async create(
    input: CreateAgentHookInput,
    actor?: AuthUser | null,
  ): Promise<AgentLifecycleHook> {
    const row = this.hooks.create({
      id: randomUUID(),
      name: requireText(input.name, "name", HOOK_NAME_MAX_LENGTH),
      event: normalizeEvent(input.event),
      matcher: normalizeMatcher(input.matcher),
      handlerType: normalizeHandlerType(input.handlerType),
      handler: requireText(input.handler, "handler", HOOK_HANDLER_MAX_LENGTH),
      timeoutMs: normalizeTimeoutMs(input.timeoutMs),
      onError: normalizeOnError(input.onError),
      enabled: normalizeEnabled(input.enabled),
      priority: normalizePriority(input.priority),
      createdBy: input.createdBy ?? (actor ? `user:${actor.username}` : null),
    });
    await this.hooks.insert(row);
    return (await this.hooks.findOne({ where: { id: row.id } })) ?? row;
  }

  async update(
    id: string,
    input: UpdateAgentHookInput,
  ): Promise<AgentLifecycleHook> {
    const existing = await this.hooks.findOne({ where: { id } });
    if (!existing) throw hooksError("HOOKS_NOT_FOUND", { id });

    const patch: Partial<AgentLifecycleHook> = {};
    if (input.name !== undefined) {
      patch.name = requireText(input.name, "name", HOOK_NAME_MAX_LENGTH);
    }
    if (input.event !== undefined) patch.event = normalizeEvent(input.event);
    if (input.matcher !== undefined) {
      patch.matcher = normalizeMatcher(input.matcher);
    }
    if (input.handlerType !== undefined) {
      patch.handlerType = normalizeHandlerType(input.handlerType);
    }
    if (input.handler !== undefined) {
      patch.handler = requireText(
        input.handler,
        "handler",
        HOOK_HANDLER_MAX_LENGTH,
      );
    }
    if (input.timeoutMs !== undefined) {
      patch.timeoutMs = normalizeTimeoutMs(input.timeoutMs);
    }
    if (input.onError !== undefined) {
      patch.onError = normalizeOnError(input.onError);
    }
    if (input.enabled !== undefined) {
      patch.enabled = normalizeEnabled(input.enabled);
    }
    if (input.priority !== undefined) {
      patch.priority = normalizePriority(input.priority);
    }
    if (Object.keys(patch).length === 0) return existing;

    // ADR-026：带旧 updatedAt 的条件写；并发被抢先（affected=0）时明确 409。
    const stamped = new Date();
    const written = await this.hooks.update(
      { id: existing.id, updatedAt: existing.updatedAt },
      { ...patch, updatedAt: stamped },
    );
    if ((written?.affected ?? 0) < 1) {
      throw hooksError("HOOKS_STATE_CONFLICT", { id });
    }
    return (
      (await this.hooks.findOne({ where: { id } })) ?? {
        ...existing,
        ...patch,
        updatedAt: stamped,
      }
    );
  }

  async remove(id: string): Promise<AgentLifecycleHook> {
    const existing = await this.hooks.findOne({ where: { id } });
    if (!existing) throw hooksError("HOOKS_NOT_FOUND", { id });
    await this.hooks.delete({ id: existing.id });
    return existing;
  }

  async runHooks(
    event: HookEvent | string,
    ctx: HookRunContext = {},
    options: RunHooksOptions = {},
  ): Promise<HookRunSummary> {
    if (!isHookEvent(event)) {
      throw hooksError("HOOKS_INVALID_INPUT", {
        detail: `未知的 Hook 事件：${String(event)}`,
      });
    }

    let ordered: AgentLifecycleHook[];
    if (options.hookId) {
      const single = await this.hooks.findOne({
        where: { id: options.hookId },
      });
      if (!single) throw hooksError("HOOKS_NOT_FOUND", { id: options.hookId });
      if (single.event !== event) {
        invalidInput(
          `钩子 ${options.hookId} 绑定事件为 ${single.event}，与本次试跑事件 ${event} 不一致`,
        );
      }
      ordered =
        options.record === false || single.enabled !== false ? [single] : [];
    } else {
      const candidates = await this.hooks.find({
        where: { event, enabled: true },
        order: { priority: "DESC", createdAt: "ASC" },
      });
      ordered = [...candidates]
        .filter((hook) => hook.event === event && hook.enabled !== false)
        .sort((a, b) => {
          const byPriority = (b.priority ?? 0) - (a.priority ?? 0);
          if (byPriority !== 0) return byPriority;
          return timeOf(a.createdAt) - timeOf(b.createdAt);
        });
    }

    const results: HookRunResult[] = [];
    for (const hook of ordered) {
      if (!hookEventMatches(event, hook.matcher, ctx.toolName)) continue;
      results.push(
        await this.runOne(hook, event, ctx, options.record !== false),
      );
    }

    const aggregate = aggregateHookDecisions(results);
    return { ...aggregate, results };
  }

  /** POST /test：试跑匹配的 Hook 并返回聚合，不写 agent_hook_runs。 */
  async testHooks(
    event: HookEvent | string,
    ctx: HookRunContext = {},
    options: Pick<RunHooksOptions, "hookId"> = {},
  ): Promise<HookRunSummary> {
    return this.runHooks(event, ctx, { record: false, hookId: options.hookId });
  }

  async getRuns(
    limit: number = HOOK_LIST_LIMIT_DEFAULT,
    session?: string | null,
    filter?: ListHookRunsFilter,
  ): Promise<AgentHookRun[]> {
    const numeric = Number(limit);
    const take =
      Number.isFinite(numeric) && numeric > 0
        ? Math.min(Math.trunc(numeric), HOOK_LIST_LIMIT_MAX)
        : HOOK_LIST_LIMIT_DEFAULT;
    const options: FindManyOptions<AgentHookRun> = {
      order: { createdAt: "DESC" },
      take,
    };
    const where: Record<string, unknown> = {};
    if (session) where.sessionId = session;
    if (filter?.hookId) where.hookId = filter.hookId;
    if (filter?.event) {
      where.event = normalizeEvent(filter.event);
    }
    if (Object.keys(where).length > 0) {
      options.where = where;
    }
    return this.runs.find(options);
  }

  private async runOne(
    hook: AgentLifecycleHook,
    event: HookEvent,
    ctx: HookRunContext,
    record: boolean,
  ): Promise<HookRunResult> {
    const startedAt = Date.now();
    const timeoutMs = hook.timeoutMs ?? HOOK_TIMEOUT_MS_DEFAULT;
    let decision: HookDecision = "allow";
    let status: HookRunStatus = "ok";
    let errorText: string | null = null;
    let additionalContext: string | undefined;
    let updatedInput: Record<string, unknown> | undefined;

    try {
      const stdout = await withHookTimeout(
        Promise.resolve().then(() =>
          this.executor.run(
            hook.handler,
            {
              ...ctx,
              event,
              hookId: hook.id,
              hookName: hook.name,
              handlerType: hook.handlerType,
            },
            timeoutMs,
          ),
        ),
        timeoutMs,
      );
      const parsed = parseHookOutput(stdout);
      decision = parsed.decision;
      additionalContext = parsed.additionalContext;
      updatedInput = parsed.updatedInput;
    } catch (error) {
      status = isTimeoutFailure(error) ? "timeout" : "error";
      errorText = describeHookError(error);
      decision = hook.onError === "deny" ? "deny" : "allow";
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (record) {
      await this.runs.insert({
        hookId: hook.id,
        event,
        decision,
        status,
        durationMs,
        error: errorText,
        sessionId: ctx.sessionId ?? null,
      });
    }

    const result: HookRunResult = {
      hookId: hook.id,
      hookName: hook.name,
      event,
      decision,
      status,
      durationMs,
      error: errorText,
    };
    if (additionalContext !== undefined) {
      result.additionalContext = additionalContext;
    }
    if (updatedInput !== undefined) result.updatedInput = updatedInput;
    return result;
  }
}

function timeOf(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}
