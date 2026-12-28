/**
 * Wave 21（w21-tool-permission）+ Wave 44（W44-1）：统一工具权限规则纯函数。
 *
 * 判定口径（确定性、无 IO）：
 *   ① 只取 enabled、scope 匹配（global 全体；project / employee / session 同 scopeId）、
 *      toolPattern 命中、ruleContent / 参数条件命中（规则无内容约束时视为全匹配）的规则；
 *   ② 最具体的作用域层优先：session → employee → project → global；
 *   ③ 同一作用域层内只取 priority 最高的规则；
 *   ④ 同层同优先级出现多条冲突规则时按 deny > ask > allow 聚合；
 *   ⑤ 一条都没命中 → matched=false, effect=null, behavior="default"。
 *
 * 注意：本文件不依赖 Nest / TypeORM，是纯函数，供运行时闸门与单测直接复用。
 */

/** 数据库持久化支持的作用域类型（与 agent_tool_permission_rules CHECK 约束一致）。 */
export const TOOL_PERMISSION_SCOPE_TYPES = [
  "global",
  "project",
  "employee",
] as const;
export type ToolPermissionScopeType =
  (typeof TOOL_PERMISSION_SCOPE_TYPES)[number];

/** 规则求值 / 预览支持的作用域类型（含会话级临时规则）。 */
export const TOOL_PERMISSION_EVAL_SCOPE_TYPES = [
  "global",
  "project",
  "employee",
  "session",
] as const;
export type ToolPermissionEvalScopeType =
  (typeof TOOL_PERMISSION_EVAL_SCOPE_TYPES)[number];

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
  /** 可选：原始调用参数对象，供 JSON 对象或 `key=pattern` 参数条件精确匹配。 */
  args?: unknown;
}

/** 当前评估的作用域上下文。 */
export interface ToolPermissionScopeContext {
  scopeType?: ToolPermissionEvalScopeType | null;
  scopeId?: string | null;
  /** 可选补充：调用者同时属于哪些项目 / 员工 / 会话（多层级同轮求值时用）。 */
  projectId?: string | null;
  employeeId?: string | null;
  sessionId?: string | null;
}

/** 规则的最小结构子集（实体 / DTO / 草稿都可直接传入）。 */
export interface ToolPermissionRuleLike {
  id?: string | null;
  /** 可选规则展示名；缺省时由 scopeType + toolPattern [+ ruleContent] 自动生成。 */
  name?: string | null;
  scopeType: ToolPermissionEvalScopeType;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior;
  priority?: number | null;
  enabled?: boolean | null;
}

export interface ToolPermissionEvaluationResult {
  /** 是否命中至少一条已启用规则。 */
  matched: boolean;
  /** 命中时的明确裁决效果；未命中时为 null。 */
  effect: ToolPermissionBehavior | null;
  /** 兼容既有口径：命中时同 effect，未命中时为 "default"。 */
  behavior: ToolPermissionEvaluationBehavior;
  /** 命中的优胜规则编号；未命中或草稿无 id 时为 null。 */
  ruleId: string | null;
  /** 兼容既有字段：仅命中且规则有 id 时赋值。 */
  matchedRuleId?: string;
  /** 命中的优胜规则可读名称；未命中时为 null。 */
  ruleName: string | null;
  /** 命中规则的作用域；未命中时为 null。 */
  matchedScopeType: ToolPermissionEvalScopeType | null;
  /** 命中规则的优先级；未命中时为 null。 */
  matchedPriority: number | null;
  /** 中文裁决说明。 */
  reason: string;
}

const SCOPE_RANK: Record<ToolPermissionEvalScopeType, number> = {
  session: 0,
  employee: 1,
  project: 2,
  global: 3,
};

const BEHAVIOR_RANK: Record<ToolPermissionBehavior, number> = {
  deny: 0,
  ask: 1,
  allow: 2,
};

const SCOPE_WORD: Record<ToolPermissionEvalScopeType, string> = {
  session: "会话级",
  employee: "员工级",
  project: "项目级",
  global: "全局",
};

const BEHAVIOR_WORD: Record<ToolPermissionBehavior, string> = {
  deny: "拒绝",
  ask: "需确认",
  allow: "允许",
};

const KEY_VALUE_CONDITION_RE = /^[A-Za-z_][A-Za-z0-9_.-]*=[^=\r\n]+$/;

function escapeGlobPart(part: string): string {
  return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

function matchGlobAnchored(pattern: string, text: string): boolean {
  const source = pattern.split("*").map(escapeGlobPart).join(".*");
  try {
    return new RegExp(`^${source}$`, "s").test(text);
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readArgPath(args: Record<string, unknown>, pathKey: string): unknown {
  if (Object.prototype.hasOwnProperty.call(args, pathKey)) {
    return args[pathKey];
  }
  if (!pathKey.includes(".")) return undefined;
  let current: unknown = args;
  for (const segment of pathKey.split(".")) {
    if (!isPlainRecord(current)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function matchStructuredValue(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null;
  if (actual === undefined || actual === null) return false;
  if (typeof expected === "string") {
    const text = String(actual);
    return expected.includes("*")
      ? matchGlobAnchored(expected, text)
      : text === expected;
  }
  if (typeof expected === "number" || typeof expected === "boolean") {
    return actual === expected || String(actual) === String(expected);
  }
  try {
    return JSON.stringify(actual) === JSON.stringify(expected);
  } catch {
    return false;
  }
}

/** 生成规则的可读名称（供日志、审计与用户提示使用）。 */
export function formatToolPermissionRuleName(
  rule: ToolPermissionRuleLike,
): string {
  const explicit = typeof rule.name === "string" ? rule.name.trim() : "";
  if (explicit) return explicit;
  const scopeLabel = SCOPE_WORD[rule.scopeType] ?? rule.scopeType;
  const scopeSuffix =
    rule.scopeType !== "global" && rule.scopeId ? `(${rule.scopeId})` : "";
  const contentRaw =
    typeof rule.ruleContent === "string" ? rule.ruleContent.trim() : "";
  const contentSuffix = contentRaw
    ? ` [${contentRaw.length > 48 ? `${contentRaw.slice(0, 48)}…` : contentRaw}]`
    : "";
  return `${scopeLabel}${scopeSuffix}:${rule.toolPattern}${contentSuffix}`;
}

/**
 * `*` 通配匹配（只支持 `*`，匹配任意长度字符；区分大小写）。
 * 例：`matchToolPattern("deploy_*", "deploy_app") === true`。
 */
export function matchToolPattern(pattern: string, toolName: string): boolean {
  if (typeof pattern !== "string" || typeof toolName !== "string") return false;
  if (!pattern || !toolName) return false;
  if (!pattern.includes("*")) return pattern === toolName;
  return matchGlobAnchored(pattern, toolName);
}

/**
 * ruleContent 与调用内容 / 参数对象的匹配：
 *   · 规则没有 ruleContent（null/undefined/空串）→ 不限定，恒匹配；
 *   · 传入结构化 `args` 且 ruleContent 是 JSON 对象（如 `{"env":"prod","region":"cn-*"}`）
 *     → 按键值逐项精确/通配比对（支持 `a.b` 点路径）；
 *   · 传入结构化 `args` 且 ruleContent 是 `key=value`（如 `env=prod*`）且 args 含该字段
 *     → 按字段值精确/通配比对（未命中字段时再退回文本包含，兼容命令串参数）；
 *   · 规则含 `*` → 整串通配；
 *   · 无 `*` → 调用内容包含该片段即匹配（区分大小写）。
 * 调用方没传内容（null/undefined）且未命中结构化参数而规则有内容约束 → 不匹配。
 */
export function matchRuleContent(
  ruleContent: string | null | undefined,
  content: string | null | undefined,
  args?: unknown,
): boolean {
  if (ruleContent === null || ruleContent === undefined) return true;
  const pattern = String(ruleContent);
  if (!pattern) return true;

  const trimmed = pattern.trim();
  if (isPlainRecord(args) && trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainRecord(parsed)) {
        const entries = Object.entries(parsed);
        return entries.every(([key, expected]) =>
          matchStructuredValue(expected, readArgPath(args, key)),
        );
      }
    } catch {
      // 非合法 JSON，退回普通字符串/通配匹配
    }
  }

  if (isPlainRecord(args) && KEY_VALUE_CONDITION_RE.test(trimmed)) {
    const eqIdx = trimmed.indexOf("=");
    const key = trimmed.slice(0, eqIdx);
    const expected = trimmed.slice(eqIdx + 1).trim();
    const actual = readArgPath(args, key);
    if (actual !== undefined) {
      return matchStructuredValue(expected, actual);
    }
  }

  if (content === null || content === undefined) return false;
  const text = String(content);
  if (pattern.includes("*")) {
    return matchGlobAnchored(pattern, text);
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

function scopeRankOf(scopeType: ToolPermissionEvalScopeType): number {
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
  if (rule.scopeType === "session") {
    if (scope.scopeType === "session" && scope.scopeId === rule.scopeId) {
      return true;
    }
    return Boolean(scope.sessionId) && scope.sessionId === rule.scopeId;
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
 * 筛选出本次调用的全部生效候选（enabled + scope 匹配 + 工具通配 + 内容/参数条件匹配），
 * 并按裁决优先级排序：scope 越具体越靠前 → 同 scope priority 越高越靠前 →
 * 同优先级按 deny > ask > allow 排。
 */
export function filterEffectiveRules(
  rules: readonly ToolPermissionRuleLike[] | null | undefined,
  call: ToolPermissionCall,
  scope: ToolPermissionScopeContext = {},
): ToolPermissionRuleLike[] {
  if (!Array.isArray(rules)) return [];
  const effectiveContent =
    call?.ruleContent !== undefined
      ? call.ruleContent
      : ruleContentFromArgs(call?.args);
  const matched: ToolPermissionRuleLike[] = rules.filter(
    (rule) =>
      isMatchableRule(rule) &&
      scopeMatchesRule(rule, scope) &&
      matchToolPattern(rule.toolPattern, call?.toolName ?? "") &&
      matchRuleContent(rule.ruleContent, effectiveContent, call?.args),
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
 * 返回 `{ matched, effect, behavior, ruleId, matchedRuleId, ruleName, reason }`：
 * 同层同优先级冲突聚合时，取该层该优先级里承担最终 behavior 的第一条规则。
 */
export function evaluateToolPermission(
  rules: readonly ToolPermissionRuleLike[] | null | undefined,
  call: ToolPermissionCall,
  scope: ToolPermissionScopeContext = {},
): ToolPermissionEvaluationResult {
  const candidates = filterEffectiveRules(rules, call, scope);
  if (candidates.length === 0) {
    return {
      matched: false,
      effect: null,
      behavior: "default",
      ruleId: null,
      ruleName: null,
      matchedScopeType: null,
      matchedPriority: null,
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
  const winner = tied.find((rule) => rule.behavior === behavior) ?? tied[0];
  const scopeType = winner?.scopeType ?? topScope[0]?.scopeType ?? "global";
  const ruleName = winner ? formatToolPermissionRuleName(winner) : null;
  const ruleId = winner?.id ?? null;
  const reason =
    tied.length > 1
      ? `同一作用域同优先级命中 ${tied.length} 条冲突规则，按拒绝优先聚合为「${BEHAVIOR_WORD[behavior]}」（生效规则：${ruleName ?? ruleId ?? "-"}）`
      : `命中${SCOPE_WORD[scopeType]}规则「${ruleName ?? ruleId ?? "-"}」（${BEHAVIOR_WORD[behavior]}，优先级 ${topPriority}）`;

  return {
    matched: true,
    effect: behavior,
    behavior,
    ruleId,
    matchedRuleId: ruleId ?? undefined,
    ruleName,
    matchedScopeType: scopeType,
    matchedPriority: topPriority,
    reason,
  };
}
