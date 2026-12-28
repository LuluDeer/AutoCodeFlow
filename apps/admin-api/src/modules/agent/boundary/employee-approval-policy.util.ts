import type { AgentSession } from "../entities/agent-session.entity";
import {
  matchRuleContent,
  matchToolPattern,
  ruleContentFromArgs,
  TOOL_PERMISSION_BEHAVIORS,
  TOOL_PERMISSION_EVAL_SCOPE_TYPES,
  type ToolPermissionBehavior,
  type ToolPermissionEvalScopeType,
  type ToolPermissionEvaluationResult,
  type ToolPermissionRuleLike,
} from "../tool-permission/tool-permission.util";

/**
 * Wave 44（W44-1）：员工版本 `EmployeeVersion.approvalPolicy` 三态策略纯函数 +
 * 统一工具策略裁决组合器。
 *
 * 刻意保持零 Nest / TypeORM 依赖：供运行时协作者 `ToolPolicyGateCollaborator`
 * 与预览接口 `POST /api/agent/tool-permissions/evaluate-effective` 复用同一份判定口径。
 */

export type EmployeeApprovalEffect = ToolPermissionBehavior;

export type EmployeeApprovalMatchSource =
  "rules" | "tools" | "list" | "groups" | "shorthand" | "defaultMode";

export interface EmployeeApprovalPolicyRule {
  toolPattern: string;
  effect: EmployeeApprovalEffect;
  ruleContent?: string | null;
  name?: string | null;
  priority?: number | null;
}

export interface EmployeeApprovalPolicyCall {
  toolName: string;
  toolTier?: "read" | "write" | "dangerous" | null;
  resourceKind?: string | null;
  args?: unknown;
  ruleContent?: string | null;
}

export interface EmployeeApprovalPolicyEvaluationResult {
  matched: boolean;
  effect: EmployeeApprovalEffect | null;
  source: EmployeeApprovalMatchSource | null;
  matchedKey: string | null;
  ruleName: string | null;
  reason: string;
}

export type ToolPolicyHardConstraint =
  | "not_in_toolset"
  | "hard_disabled"
  | "invalid_params"
  | "out_of_scope"
  | "rate_limited"
  | "circuit_open"
  | "executable_source_in_automation"
  | "dangerous_disabled"
  | "executable_source"
  | "dangerous"
  | "approval_required";

export type EffectiveToolPolicyDecidedBy =
  | "hard_boundary"
  | "tool_permission_rule"
  | "employee_approval_policy"
  | "boundary_default";

export interface ResolveEffectiveToolPolicyInput {
  toolName: string;
  boundaryDefaultEffect: ToolPermissionBehavior;
  hardConstraint: ToolPolicyHardConstraint | null;
  boundaryReason?: string | null;
  toolPermission: ToolPermissionEvaluationResult;
  employeeApprovalPolicy: EmployeeApprovalPolicyEvaluationResult;
  employeeVersionId?: string | null;
}

export interface EffectiveToolPolicyDecision {
  finalEffect: ToolPermissionBehavior;
  decidedBy: EffectiveToolPolicyDecidedBy;
  overrodeBoundaryApproval: boolean;
  hardConstraint: ToolPolicyHardConstraint | null;
  reason: string;
}

export interface SessionPolicyContext {
  sessionId: string;
  projectId: string | null;
  employeeId: string | null;
  employeeVersionId: string | null;
  inlineApprovalPolicy: Record<string, unknown> | null;
  sessionRules: ToolPermissionRuleLike[];
}

const RESERVED_TOP_LEVEL_KEYS = new Set([
  "tools",
  "groups",
  "rules",
  "allow",
  "ask",
  "deny",
  "defaultMode",
  "mode",
  "version",
  "description",
  "note",
]);

const EFFECT_RANK: Record<EmployeeApprovalEffect, number> = {
  deny: 0,
  ask: 1,
  allow: 2,
};

const EFFECT_WORD: Record<EmployeeApprovalEffect, string> = {
  deny: "拒绝",
  ask: "需人工审批",
  allow: "允许",
};

const HARD_CONSTRAINT_WORD: Record<ToolPolicyHardConstraint, string> = {
  not_in_toolset: "会话工具白名单",
  hard_disabled: "硬禁用保护",
  invalid_params: "参数安全校验",
  out_of_scope: "会话资源作用域校验",
  rate_limited: "工具调用频次限制",
  circuit_open: "连续失败熔断保护",
  executable_source_in_automation: "自动化会话可执行代码源闸门",
  dangerous_disabled: "危险工具禁用配置",
  executable_source: "可执行代码源闸门",
  dangerous: "危险类工具审批闸门",
  approval_required: "逐工具强制审批闸门",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidShape(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEffect(value: unknown): value is EmployeeApprovalEffect {
  return (
    typeof value === "string" &&
    (TOOL_PERMISSION_BEHAVIORS as readonly string[]).includes(value)
  );
}

function trimNonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

interface CandidateMatch {
  source: EmployeeApprovalMatchSource;
  matchedKey: string;
  ruleName: string;
  effect: EmployeeApprovalEffect;
  /** 3 = 精确工具名，2 = 通配工具模式，1 = 工具组 / tier / resourceKind。 */
  specificity: number;
  priority: number;
}

function matchGroupPattern(
  pattern: string,
  call: EmployeeApprovalPolicyCall,
): boolean {
  const key = pattern.trim();
  if (!key) return false;
  const tier = call.toolTier ?? null;
  const resource = call.resourceKind ?? null;
  if (
    tier &&
    (key === tier || key === `tier:${tier}` || key === `group:${tier}`)
  ) {
    return true;
  }
  if (
    resource &&
    resource !== "none" &&
    (key === resource ||
      key === `resource:${resource}` ||
      key === `group:${resource}`)
  ) {
    return true;
  }
  if (key.includes("*")) {
    return matchToolPattern(key, call.toolName);
  }
  return false;
}

function collectRuleCandidates(
  policy: Record<string, unknown>,
  call: EmployeeApprovalPolicyCall,
  effectiveContent: string | null,
): CandidateMatch[] {
  const out: CandidateMatch[] = [];
  const toolName = call.toolName;

  const pushPatternCandidate = (
    source: EmployeeApprovalMatchSource,
    pattern: string,
    effect: EmployeeApprovalEffect,
    priority = 0,
    explicitName?: string | null,
    ruleContent?: string | null,
  ): void => {
    const trimmed = pattern.trim();
    if (!trimmed) return;
    if (!matchRuleContent(ruleContent, effectiveContent, call.args)) return;

    const isGroupRef =
      trimmed.startsWith("tier:") ||
      trimmed.startsWith("group:") ||
      trimmed.startsWith("resource:") ||
      trimmed === "read" ||
      trimmed === "write" ||
      trimmed === "dangerous";

    if (source === "groups" || isGroupRef) {
      if (matchGroupPattern(trimmed, call)) {
        out.push({
          source: source === "groups" ? "groups" : source,
          matchedKey: trimmed,
          ruleName: explicitName?.trim() || `员工策略组:${trimmed}`,
          effect,
          specificity: 1,
          priority,
        });
      }
      return;
    }

    if (matchToolPattern(trimmed, toolName)) {
      const specificity = trimmed.includes("*") ? 2 : 3;
      out.push({
        source,
        matchedKey: trimmed,
        ruleName: explicitName?.trim() || `员工策略:${trimmed}`,
        effect,
        specificity,
        priority,
      });
    }
  };

  if (Array.isArray(policy.rules)) {
    for (const raw of policy.rules) {
      if (!isPlainRecord(raw)) continue;
      const pattern = trimNonEmpty(raw.toolPattern);
      const effect = raw.effect ?? raw.behavior;
      if (!pattern || !isEffect(effect)) continue;
      if (raw.enabled === false) continue;
      const rawPriority = Number(raw.priority ?? 0);
      const priority = Number.isFinite(rawPriority)
        ? Math.trunc(rawPriority)
        : 0;
      pushPatternCandidate(
        "rules",
        pattern,
        effect,
        priority,
        trimNonEmpty(raw.name),
        typeof raw.ruleContent === "string" ? raw.ruleContent : null,
      );
    }
  }

  if (isPlainRecord(policy.tools)) {
    for (const [pattern, effect] of Object.entries(policy.tools)) {
      if (isEffect(effect)) {
        pushPatternCandidate("tools", pattern, effect);
      }
    }
  }

  for (const effect of TOOL_PERMISSION_BEHAVIORS) {
    const list = policy[effect];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string") {
        pushPatternCandidate("list", item, effect);
      }
    }
  }

  if (isPlainRecord(policy.groups)) {
    for (const [groupKey, effect] of Object.entries(policy.groups)) {
      if (isEffect(effect)) {
        pushPatternCandidate("groups", groupKey, effect);
      }
    }
  }

  for (const [key, value] of Object.entries(policy)) {
    if (RESERVED_TOP_LEVEL_KEYS.has(key)) continue;
    if (isEffect(value)) {
      pushPatternCandidate("shorthand", key, value);
    }
  }

  return out;
}

/**
 * 评估 `EmployeeVersion.approvalPolicy` 三态策略（allow / ask / deny）。
 *
 * 兼容既有空对象 `{}`：未配置任何规则且未设 `defaultMode` 时返回 `matched: false`，零副作用。
 * 优先级：显式规则（priority 降序 → 具体度 精确工具 > 通配 > 工具组 → 同级 deny > ask > allow）> defaultMode。
 */
export function evaluateEmployeeApprovalPolicy(
  policy: Record<string, unknown> | null | undefined,
  call: EmployeeApprovalPolicyCall,
): EmployeeApprovalPolicyEvaluationResult {
  if (!isPlainRecord(policy) || Object.keys(policy).length === 0) {
    return {
      matched: false,
      effect: null,
      source: null,
      matchedKey: null,
      ruleName: null,
      reason: "员工版本未配置审批策略，按默认流程处理",
    };
  }

  const toolName = trimNonEmpty(call?.toolName) ?? "";
  if (!toolName) {
    return {
      matched: false,
      effect: null,
      source: null,
      matchedKey: null,
      ruleName: null,
      reason: "工具名为空，跳过员工版本审批策略评估",
    };
  }

  const effectiveContent =
    call.ruleContent !== undefined
      ? call.ruleContent
      : ruleContentFromArgs(call.args);

  const candidates = collectRuleCandidates(
    policy,
    { ...call, toolName },
    effectiveContent,
  );

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (b.specificity !== a.specificity) return b.specificity - a.specificity;
      return EFFECT_RANK[a.effect] - EFFECT_RANK[b.effect];
    });
    const winner = candidates[0];
    return {
      matched: true,
      effect: winner.effect,
      source: winner.source,
      matchedKey: winner.matchedKey,
      ruleName: winner.ruleName,
      reason: `命中员工版本审批策略「${winner.ruleName}」（${EFFECT_WORD[winner.effect]}）`,
    };
  }

  const defaultMode = policy.defaultMode ?? policy.mode;
  if (isEffect(defaultMode)) {
    return {
      matched: true,
      effect: defaultMode,
      source: "defaultMode",
      matchedKey: "defaultMode",
      ruleName: `员工策略默认模式:${defaultMode}`,
      reason: `命中员工版本默认审批策略（defaultMode=${defaultMode}，${EFFECT_WORD[defaultMode]}）`,
    };
  }

  return {
    matched: false,
    effect: null,
    source: null,
    matchedKey: null,
    ruleName: null,
    reason: "员工版本审批策略未匹配当前工具，按默认流程处理",
  };
}

/**
 * 统一工具策略裁决组合器（运行时闸门与 evaluate-effective 预览共用同一判据）。
 *
 * 裁决优先级（高 → 低）：
 *   1. 硬安全边界（not_in_toolset / hardDisabled / params / scope / rate / circuit / 自动化代码源 / 危险禁用）
 *   2. 工具权限表显式 deny
 *   3. 员工版本 approvalPolicy 显式 deny
 *   4. 工具权限表显式 ask
 *   5. 员工版本 approvalPolicy 显式 ask
 *   6. 工具权限表 allow / 员工版本 allow（仅可覆盖 write_policy 写审批闸；绝不绕过硬安全约束、executable_source、dangerous、approval_required）
 *   7. 默认 boundary 判定
 */
export function resolveEffectiveToolPolicy(
  input: ResolveEffectiveToolPolicyInput,
): EffectiveToolPolicyDecision {
  const {
    toolName,
    boundaryDefaultEffect,
    hardConstraint,
    boundaryReason,
    toolPermission,
    employeeApprovalPolicy,
    employeeVersionId,
  } = input;

  if (boundaryDefaultEffect === "deny") {
    return {
      finalEffect: "deny",
      decidedBy: "hard_boundary",
      overrodeBoundaryApproval: false,
      hardConstraint,
      reason:
        boundaryReason?.trim() ||
        `工具 ${toolName} 触发硬边界保护（${hardConstraint ? HARD_CONSTRAINT_WORD[hardConstraint] : "拒绝"}）`,
    };
  }

  if (toolPermission.matched && toolPermission.effect === "deny") {
    const label = toolPermission.ruleName ?? toolPermission.ruleId ?? "-";
    return {
      finalEffect: "deny",
      decidedBy: "tool_permission_rule",
      overrodeBoundaryApproval: false,
      hardConstraint,
      reason: `工具 ${toolName} 命中工具权限规则「${label}」（拒绝）：${toolPermission.reason}。本次调用已拒绝执行。`,
    };
  }

  if (
    employeeApprovalPolicy.matched &&
    employeeApprovalPolicy.effect === "deny"
  ) {
    const label =
      employeeApprovalPolicy.ruleName ??
      employeeApprovalPolicy.matchedKey ??
      "-";
    const verSuffix = employeeVersionId ? `（版本 ${employeeVersionId}）` : "";
    return {
      finalEffect: "deny",
      decidedBy: "employee_approval_policy",
      overrodeBoundaryApproval: false,
      hardConstraint,
      reason: `工具 ${toolName} 命中员工版本审批策略「${label}」${verSuffix}（拒绝）：${employeeApprovalPolicy.reason}。本次调用已拒绝执行。`,
    };
  }

  if (toolPermission.matched && toolPermission.effect === "ask") {
    const label = toolPermission.ruleName ?? toolPermission.ruleId ?? "-";
    const base = `工具 ${toolName} 命中工具权限规则「${label}」（需人工审批）：${toolPermission.reason}。`;
    const reason =
      hardConstraint === "executable_source" && boundaryReason
        ? `${boundaryReason}；同时${base}`
        : base;
    return {
      finalEffect: "ask",
      decidedBy: "tool_permission_rule",
      overrodeBoundaryApproval: false,
      hardConstraint,
      reason,
    };
  }

  if (
    employeeApprovalPolicy.matched &&
    employeeApprovalPolicy.effect === "ask"
  ) {
    const label =
      employeeApprovalPolicy.ruleName ??
      employeeApprovalPolicy.matchedKey ??
      "-";
    const verSuffix = employeeVersionId ? `（版本 ${employeeVersionId}）` : "";
    const base = `工具 ${toolName} 命中员工版本审批策略「${label}」${verSuffix}（需人工审批）：${employeeApprovalPolicy.reason}。`;
    const reason =
      hardConstraint === "executable_source" && boundaryReason
        ? `${boundaryReason}；同时${base}`
        : base;
    return {
      finalEffect: "ask",
      decidedBy: "employee_approval_policy",
      overrodeBoundaryApproval: false,
      hardConstraint,
      reason,
    };
  }

  const ruleAllows =
    toolPermission.matched && toolPermission.effect === "allow";
  const empAllows =
    employeeApprovalPolicy.matched && employeeApprovalPolicy.effect === "allow";

  if (ruleAllows || empAllows) {
    const decidedBy: EffectiveToolPolicyDecidedBy = ruleAllows
      ? "tool_permission_rule"
      : "employee_approval_policy";
    const label = ruleAllows
      ? (toolPermission.ruleName ?? toolPermission.ruleId ?? "-")
      : (employeeApprovalPolicy.ruleName ??
        employeeApprovalPolicy.matchedKey ??
        "-");

    if (boundaryDefaultEffect === "ask" && hardConstraint !== null) {
      return {
        finalEffect: "ask",
        decidedBy: "hard_boundary",
        overrodeBoundaryApproval: false,
        hardConstraint,
        reason:
          `${boundaryReason?.trim() || `工具 ${toolName} 需人工审批`}。` +
          `（虽然命中允许策略「${label}」，但不得绕过${HARD_CONSTRAINT_WORD[hardConstraint]}）`,
      };
    }

    const overrodeBoundaryApproval = boundaryDefaultEffect === "ask";
    return {
      finalEffect: "allow",
      decidedBy,
      overrodeBoundaryApproval,
      hardConstraint: null,
      reason: overrodeBoundaryApproval
        ? `工具 ${toolName} 命中${ruleAllows ? "工具权限规则" : "员工版本审批策略"}「${label}」（允许），已覆盖默认写审批闸放行`
        : `工具 ${toolName} 命中${ruleAllows ? "工具权限规则" : "员工版本审批策略"}「${label}」（允许）`,
    };
  }

  return {
    finalEffect: boundaryDefaultEffect,
    decidedBy: "boundary_default",
    overrodeBoundaryApproval: false,
    hardConstraint,
    reason:
      boundaryReason?.trim() ||
      (boundaryDefaultEffect === "ask"
        ? `未命中工具权限规则或员工审批策略，按默认边界策略需人工审批`
        : `未命中工具权限规则或员工审批策略，按默认边界策略放行`),
  };
}

function normalizeSessionRules(
  raw: unknown,
  sessionId: string,
): ToolPermissionRuleLike[] {
  if (!Array.isArray(raw)) return [];
  const rules: ToolPermissionRuleLike[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const toolPattern = trimNonEmpty(item.toolPattern);
    const behavior = item.behavior ?? item.effect;
    if (!toolPattern || !isEffect(behavior)) continue;
    const rawScope = trimNonEmpty(item.scopeType) ?? "session";
    if (
      !(TOOL_PERMISSION_EVAL_SCOPE_TYPES as readonly string[]).includes(
        rawScope,
      )
    ) {
      continue;
    }
    const scopeType = rawScope as ToolPermissionEvalScopeType;
    const scopeId =
      scopeType === "global"
        ? null
        : (trimNonEmpty(item.scopeId) ??
          (scopeType === "session" ? sessionId : null));
    if (scopeType !== "global" && !scopeId) continue;
    const rawPriority = Number(item.priority ?? 0);
    rules.push({
      id: trimNonEmpty(item.id) ?? undefined,
      name: trimNonEmpty(item.name) ?? undefined,
      scopeType,
      scopeId,
      toolPattern,
      ruleContent:
        typeof item.ruleContent === "string" ? item.ruleContent : null,
      behavior,
      priority: Number.isFinite(rawPriority) ? Math.trunc(rawPriority) : 0,
      enabled: item.enabled !== false,
    });
  }
  return rules;
}

/**
 * 从会话对象安全提取策略上下文（只读服务端写入的 contextJson / scopeJson，绝不信任模型参数）。
 */
export function extractSessionPolicyContext(
  session: Pick<AgentSession, "id" | "kind" | "contextJson" | "scopeJson">,
): SessionPolicyContext {
  const ctx = isPlainRecord(session.contextJson) ? session.contextJson : {};
  const scope = isPlainRecord(session.scopeJson) ? session.scopeJson : {};

  const employeeId = trimNonEmpty(ctx.employeeId);
  const employeeVersionId =
    trimNonEmpty(ctx.versionId) ?? trimNonEmpty(ctx.employeeVersionId);

  let projectId = trimNonEmpty(ctx.projectId) ?? trimNonEmpty(scope.projectId);
  if (
    !projectId &&
    Array.isArray(scope.projects) &&
    scope.projects.length === 1
  ) {
    projectId = trimNonEmpty(scope.projects[0]);
  }

  const inlineApprovalPolicy = isPlainRecord(ctx.approvalPolicy)
    ? ctx.approvalPolicy
    : null;

  const sessionRules = normalizeSessionRules(
    ctx.toolPermissionRules,
    session.id,
  );

  return {
    sessionId: session.id,
    projectId,
    employeeId,
    employeeVersionId,
    inlineApprovalPolicy,
    sessionRules,
  };
}
