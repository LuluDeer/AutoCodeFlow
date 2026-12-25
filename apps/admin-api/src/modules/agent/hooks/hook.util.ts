/**
 * Wave 21（w21-hooks）：Agent 生命周期 Hook 的纯函数工具。
 *
 * - 事件 / 决策 / handler 等值域常量（实体、DTO、service 共用同一份）；
 * - `hookEventMatches`：matcher 正则匹配（空 = 全部，非法正则抛错）；
 * - `parseHookOutput`：stdout JSON 解析，非 JSON 回落 allow 且无 extra；
 * - `aggregateHookDecisions`：deny > ask > allow 聚合，并合并 context / input。
 */

export const HOOK_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "UserPromptSubmit",
  "SessionStart",
  "Stop",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_HANDLER_TYPES = ["command", "webhook"] as const;
export type HookHandlerType = (typeof HOOK_HANDLER_TYPES)[number];

export const HOOK_ON_ERROR_POLICIES = ["allow", "deny"] as const;
export type HookOnError = (typeof HOOK_ON_ERROR_POLICIES)[number];

export const HOOK_DECISIONS = ["allow", "ask", "deny"] as const;
export type HookDecision = (typeof HOOK_DECISIONS)[number];

export const HOOK_RUN_STATUSES = ["ok", "timeout", "error"] as const;
export type HookRunStatus = (typeof HOOK_RUN_STATUSES)[number];

export interface HookRunContext {
  sessionId?: string;
  toolName?: string;
  input?: unknown;
  [key: string]: unknown;
}

export interface ParsedHookOutput {
  decision: HookDecision;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
}

export interface HookDecisionContribution {
  decision?: HookDecision | null;
  additionalContext?: string | null;
  updatedInput?: Record<string, unknown> | null;
}

export interface AggregatedHookDecision {
  decision: HookDecision;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isHookEvent(value: unknown): value is HookEvent {
  return (
    typeof value === "string" &&
    (HOOK_EVENTS as readonly string[]).includes(value)
  );
}

export function isHookHandlerType(value: unknown): value is HookHandlerType {
  return (
    typeof value === "string" &&
    (HOOK_HANDLER_TYPES as readonly string[]).includes(value)
  );
}

export function isHookOnError(value: unknown): value is HookOnError {
  return (
    typeof value === "string" &&
    (HOOK_ON_ERROR_POLICIES as readonly string[]).includes(value)
  );
}

export function isHookDecision(value: unknown): value is HookDecision {
  return (
    typeof value === "string" &&
    (HOOK_DECISIONS as readonly string[]).includes(value)
  );
}

/** 调用方在 `runHooks` 返回后据此决定是否跳过真实工具执行（deny = 阻断）。 */
export function isHookDecisionBlocked(
  decision: HookDecision | null | undefined,
): boolean {
  return decision === "deny";
}

export function isHookRunStatus(value: unknown): value is HookRunStatus {
  return (
    typeof value === "string" &&
    (HOOK_RUN_STATUSES as readonly string[]).includes(value)
  );
}

export class HookMatcherError extends Error {
  constructor(
    readonly matcher: string,
    readonly cause?: unknown,
  ) {
    super(`Hook matcher 正则无效：${matcher}`);
    this.name = "HookMatcherError";
  }
}

/**
 * 判断一个 hook 事件是否命中 matcher。
 *
 * - matcher 为 null / undefined / 空串（含纯空白）→ 全部命中（true）；
 * - 非空 → 以 `new RegExp(matcher).test(目标)` 判断；目标优先取 toolName，
 *   无 toolName 时退回事件名（非 tool 事件可对事件名写 matcher）；
 * - 非法正则 → 抛 HookMatcherError（配置写入前与执行前都会先挡）。
 */
export function hookEventMatches(
  event: string,
  matcher?: string | null,
  toolName?: string | null,
): boolean {
  const pattern = typeof matcher === "string" ? matcher.trim() : "";
  if (pattern.length === 0) return true;

  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch (error) {
    throw new HookMatcherError(pattern, error);
  }

  const target = toolName !== undefined && toolName !== null ? toolName : event;
  return regex.test(target);
}

/**
 * 解析 hook 的 stdout 输出。
 *
 * 契约：`{decision?: 'allow'|'ask'|'deny', additionalContext?: string,
 * updatedInput?: object}`。非 JSON、空串、非对象 JSON 一律回落
 * `{decision:'allow'}`（无 extra）；未知字段忽略，已知字段类型不对也忽略。
 */
export function parseHookOutput(
  stdout: string | null | undefined,
): ParsedHookOutput {
  if (typeof stdout !== "string") return { decision: "allow" };
  const text = stdout.trim();
  if (text.length === 0) return { decision: "allow" };

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { decision: "allow" };
  }
  if (!isRecord(raw)) return { decision: "allow" };

  const out: ParsedHookOutput = {
    decision: isHookDecision(raw.decision) ? raw.decision : "allow",
  };
  if (
    typeof raw.additionalContext === "string" &&
    raw.additionalContext.length > 0
  ) {
    out.additionalContext = raw.additionalContext;
  }
  if (isRecord(raw.updatedInput)) {
    out.updatedInput = raw.updatedInput;
  }
  return out;
}

const HOOK_DECISION_RANK: Record<HookDecision, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

/**
 * 聚合多个 Hook 的裁决：deny > ask > allow。
 *
 * - additionalContext 按入参顺序用换行拼接（空串跳过）；
 * - updatedInput 按入参顺序做浅合并（后者覆盖同名键）；
 * - 无上下文 / 无 updatedInput 时不出现对应键。
 */
export function aggregateHookDecisions(
  results: ReadonlyArray<
    HookDecisionContribution | HookDecision | null | undefined
  >,
): AggregatedHookDecision {
  let decision: HookDecision = "allow";
  const contexts: string[] = [];
  let mergedInput: Record<string, unknown> | undefined;

  for (const item of results) {
    if (item === null || item === undefined) continue;
    const rawDecision = typeof item === "string" ? item : item.decision;
    if (
      isHookDecision(rawDecision) &&
      HOOK_DECISION_RANK[rawDecision] > HOOK_DECISION_RANK[decision]
    ) {
      decision = rawDecision;
    }
    if (typeof item === "string") continue;
    if (
      typeof item.additionalContext === "string" &&
      item.additionalContext.length > 0
    ) {
      contexts.push(item.additionalContext);
    }
    if (isRecord(item.updatedInput)) {
      mergedInput = { ...(mergedInput ?? {}), ...item.updatedInput };
    }
  }

  const out: AggregatedHookDecision = { decision };
  if (contexts.length > 0) out.additionalContext = contexts.join("\n");
  if (mergedInput !== undefined) out.updatedInput = mergedInput;
  return out;
}
