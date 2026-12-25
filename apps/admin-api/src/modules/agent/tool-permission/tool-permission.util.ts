/**
 * Wave 21（w21-tool-permission）：统一工具权限规则纯函数。
 *
 * 判定口径（确定性、无 IO，可被 AgentBoundaryService 的同步 check 直接调用）：
 *   ① 只取 enabled、scope 匹配（global 全体；project / employee 同 scopeId）、
 *      toolPattern 命中、ruleContent 命中（规则无内容约束时视为全匹配）的规则；
 *   ② 最具体的作用域层优先：employee → project → global；
 *   ③ 同一作用域层内只取 priority 最高的规则；
 *   ④ 同层同优先级出现多条冲突规则时按 deny > ask > allow 聚合；
 *   ⑤ 一条都没命中 → behavior = "default"。
 *
 * 注意：本文件不依赖 Nest / TypeORM，是纯函数，供单测直接覆盖。
 */

export const TOOL_PERMISSION_SCOPE_TYPES = [
  "global",
  "project",
  "employee",
] as const;
export type ToolPermissionScopeType =
  (typeof TOOL_PERMISSION_SCOPE_TYPES)[number];

export const TOOL_PERMISSION_BEHAVIORS = ["allow", "ask", "deny"] as const;
export type ToolPermissionBehavior = (typeof TOOL_PERMISSION_BEHAVIORS)[number];

/** 裁决结果：都没命中时给 default（交给既有的审批 / tier 判定流程）。 */
export type ToolPermissionEvaluationBehavior =
  ToolPermissionBehavior | "default";

export const TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH = 128;
export const TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH = 200;
export const TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH = 500;

/** 调用方传入的「当前工具调用」上下文。 */
export interface ToolPermissionCall {
  toolName: string;
  /**
   * 本次调用的内容片段（例如命令串 / 路径），用来和规则的 ruleContent 比。
   * 规则 ruleContent 为 null / 空串时代表「不限定内容」。
   */
  ruleContent?: string | null;
}

/** 当前评估的作用域上下文。 */
export interface ToolPermissionScopeContext {
  scopeType?: ToolPermissionScopeType | null;
  scopeId?: string | null;
  /** 可选补充：调用者同时属于哪些项目 / 员工（多层级同轮求值时用）。 */
  projectId?: string | null;
  employeeId?: string | null;
}

/** 规则的最小结构子集（实体 / DTO / 草稿都可直接传入）。 */
export interface ToolPermissionRuleLike {
  id?: string | null;
  scopeType: ToolPermissionScopeType;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior;
  priority?: number | null;
  enabled?: boolean | null;
}

export interface ToolPermissionEvaluationResult {
  behavior: ToolPermissionEvaluationBehavior;
  matchedRuleId?: string;
  reason: string;
}

const SCOPE_RANK: Record<ToolPermissionScopeType, number> = {
  employee: 0,
  project: 1,
  global: 2,
};

const BEHAVIOR_RANK: Record<ToolPermissionBehavior, number> = {
  deny: 0,
  ask: 1,
  allow: 2,
};

const SCOPE_WORD: Record<ToolPermissionScopeType, string> = {
  employee: "员工级",
  project: "项目级",
  global: "全局",
};

const BEHAVIOR_WORD: Record<ToolPermissionBehavior, string> = {
  deny: "拒绝",
  ask: "需确认",
  allow: "允许",
};

function escapeGlobPart(part: string): string {
  return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * `*` 通配匹配（只支持 `*`，匹配任意长度字符；区分大小写）。
 * 例：`matchToolPattern("deploy_*", "deploy_app") === true`。
 */
export function matchToolPattern(pattern: string, toolName: string): boolean {
  if (typeof pattern !== "string" || typeof toolName !== "string") return false;
  if (!pattern || !toolName) return false;
  if (!pattern.includes("*")) return pattern === toolName;
  const source = pattern.split("*").map(escapeGlobPart).join(".*");
  try {
    return new RegExp(`^${source}$`, "s").test(toolName);
  } catch {
    return false;
  }
}

/**
 * ruleContent 与调用内容的匹配：
 *   · 规则没有 ruleContent（null/undefined/空串）→ 不限定，恒匹配；
 *   · 规则含 `*` → 同款通配（整串锚定）；
 *   · 无 `*` → 调用内容包含该片段即匹配（区分大小写）。
 * 调用方没传内容（null/undefined）而规则有内容约束 → 不匹配。
 */
export function matchRuleContent(
  ruleContent: string | null | undefined,
  content: string | null | undefined,
): boolean {
  if (ruleContent === null || ruleContent === undefined) return true;
  const pattern = String(ruleContent);
  if (!pattern) return true;
  if (content === null || content === undefined) return false;
  const text = String(content);
  if (pattern.includes("*")) {
    const source = pattern.split("*").map(escapeGlobPart).join(".*");
    try {
      return new RegExp(`^${source}$`, "s").test(text);
    } catch {
      return false;
    }
  }
  return text.includes(pattern);
}

/**
 * 从工具调用参数推导 ruleContent 的候选文本（供 preview / evaluateFor 用）：
 * 字符串参数直接作为内容；对象优先取 `ruleContent` 字段，否则 JSON 序列化整串。
 */
export function ruleContentFromArgs(args: unknown): string | null {
  if (args === null || args === undefined) return null;
  if (typeof args === "string") return args;
  if (typeof args === "object") {
    const candidate = (args as Record<string, unknown>).ruleContent;
    if (typeof candidate === "string") return candidate;
    try {
      return JSON.stringify(args);
    } catch {
      return null;
    }
  }
  return String(args);
}

function scopeRankOf(scopeType: ToolPermissionScopeType): number {
  return SCOPE_RANK[scopeType] ?? Number.MAX_SAFE_INTEGER;
}

function priorityOf(rule: ToolPermissionRuleLike): number {
  const value = Number(rule?.priority ?? 0);
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

/** 该规则是否属于 `scope` 描述的作用域（global 全体，其余要求同 scopeId）。 */
export function scopeMatchesRule(
  rule: ToolPermissionRuleLike,
  scope: ToolPermissionScopeContext = {},
): boolean {
  if (!rule || typeof rule !== "object") return false;
  if (rule.scopeType === "global") return true;
  if (rule.scopeType === "project") {
    if (scope.scopeType === "project" && scope.scopeId === rule.scopeId) {
      return true;
    }
    return Boolean(scope.projectId) && scope.projectId === rule.scopeId;
  }
  if (rule.scopeType === "employee") {
    if (scope.scopeType === "employee" && scope.scopeId === rule.scopeId) {
      return true;
    }
    return Boolean(scope.employeeId) && scope.employeeId === rule.scopeId;
  }
  return false;
}

function isMatchableRule(rule: ToolPermissionRuleLike): boolean {
  return (
    !!rule &&
    typeof rule === "object" &&
    rule.enabled !== false &&
    typeof rule.toolPattern === "string" &&
    (TOOL_PERMISSION_BEHAVIORS as readonly string[]).includes(rule.behavior)
  );
}

/**
 * 筛选出本次调用的全部生效候选（enabled + scope 匹配 + 工具通配 + 内容匹配），
 * 并按裁决优先级排序：scope 越具体越靠前 → 同 scope priority 越高越靠前 →
 * 同优先级按 deny > ask > allow 排。
 */
export function filterEffectiveRules(
  rules: readonly ToolPermissionRuleLike[] | null | undefined,
  call: ToolPermissionCall,
  scope: ToolPermissionScopeContext = {},
): ToolPermissionRuleLike[] {
  if (!Array.isArray(rules)) return [];
  const matched: ToolPermissionRuleLike[] = rules.filter(
    (rule) =>
      isMatchableRule(rule) &&
      scopeMatchesRule(rule, scope) &&
      matchToolPattern(rule.toolPattern, call?.toolName ?? "") &&
      matchRuleContent(rule.ruleContent, call?.ruleContent),
  );
  return [...matched].sort((a, b) => {
    const byScope = scopeRankOf(a.scopeType) - scopeRankOf(b.scopeType);
    if (byScope !== 0) return byScope;
    const byPriority = priorityOf(b) - priorityOf(a);
    if (byPriority !== 0) return byPriority;
    return (BEHAVIOR_RANK[a.behavior] ?? 9) - (BEHAVIOR_RANK[b.behavior] ?? 9);
  });
}

/**
 * 统一工具权限规则裁决入口。
 *
 * 返回的 `matchedRuleId` 只在真正命中时给出：同层同优先级冲突聚合时，
 * 取该层该优先级里承担最终 behavior 的第一条规则。
 */
export function evaluateToolPermission(
  rules: readonly ToolPermissionRuleLike[] | null | undefined,
  call: ToolPermissionCall,
  scope: ToolPermissionScopeContext = {},
): ToolPermissionEvaluationResult {
  const candidates = filterEffectiveRules(rules, call, scope);
  if (candidates.length === 0) {
    return {
      behavior: "default",
      reason: "未命中任何已启用的工具权限规则，按默认流程处理",
    };
  }

  const topScopeRank = Math.min(
    ...candidates.map((rule) => scopeRankOf(rule.scopeType)),
  );
  const topScope = candidates.filter(
    (rule) => scopeRankOf(rule.scopeType) === topScopeRank,
  );
  const topPriority = Math.max(...topScope.map((rule) => priorityOf(rule)));
  const tied = topScope.filter((rule) => priorityOf(rule) === topPriority);

  const behavior: ToolPermissionBehavior = tied.some(
    (rule) => rule.behavior === "deny",
  )
    ? "deny"
    : tied.some((rule) => rule.behavior === "ask")
      ? "ask"
      : "allow";
  const winner = tied.find((rule) => rule.behavior === behavior);
  const scopeType = winner?.scopeType ?? topScope[0]?.scopeType ?? "global";
  const reason =
    tied.length > 1
      ? `同一作用域同优先级命中 ${tied.length} 条冲突规则，按拒绝优先聚合为「${BEHAVIOR_WORD[behavior]}」`
      : `命中${SCOPE_WORD[scopeType]}规则（${BEHAVIOR_WORD[behavior]}，优先级 ${topPriority}）`;

  return {
    behavior,
    matchedRuleId: winner?.id ?? undefined,
    reason,
  };
}
