import {
  ALL_AGENT_TOOL_SPECS,
  toolsForSessionKind,
} from "../tools/tool-registry";
import { evaluateEmployeeApprovalPolicy } from "../boundary/employee-approval-policy.util";
import {
  matchToolPattern,
  type ToolPermissionRuleLike,
} from "../tool-permission/tool-permission.util";

/**
 * 子 Agent 单调减权（monotonic narrowing）派发前守卫。
 *
 * 事实入口：`AgentSubagentService.spawn()` 在 `sessions.create()` 之前调用
 * `findChildAgentMonotonicViolations()`；任何一条违规都 fail-closed 拒绝派生，
 * 不创建子会话、不投递首条指令。
 *
 * 四个维度都必须「子 ⊆ 父」：
 *   1. **工具集**：子会话显式工具白名单不得包含父会话有效工具集之外的工具；
 *      未显式给出时继承父会话（`kind` 相同 → `toolsForSessionKind` 结果相同）。
 *   2. **资源作用域**：子 `scopeOverride` 必须是父 `scopeJson` 的结构子集
 *      （数组逐项 ⊆、对象逐键 ⊆、标量相等；父 `unrestricted:true` 除外）。
 *      子不得把 `unrestricted` 置 true，也不得新增父作用域没有的键。
 *   3. **审批策略**：用与运行时相同的 `evaluateEmployeeApprovalPolicy` 在
 *      全量工具名上求值；对每个工具，子的严格度不得低于父。严格度序：
 *      deny(4) > ask(3) > 未命中(2) > allow(1) —— 未命中不是「更宽」，但
 *      「父未命中、子显式 allow」会被判为放宽（allow 可覆盖默认写审批闸），
 *      「父 ask/deny、子未命中或 allow」同理拒绝。
 *   4. **会话级工具权限规则**：`contextJson.toolPermissionRules` 的同款
 *      单调比较（enabled + 通配匹配 + priority 最高者；同级 deny>ask>allow）。
 *
 * 纯函数、零 IO、零 Nest 依赖；不读库、不写库。
 */

export type ChildAgentMonotonicViolationCode =
  | "CHILD_TOOL_SUPERSET"
  | "CHILD_SCOPE_WIDENED"
  | "CHILD_APPROVAL_POLICY_RELAXED"
  | "CHILD_TOOL_PERMISSION_RELAXED";

export interface ChildAgentMonotonicViolation {
  code: ChildAgentMonotonicViolationCode;
  detail: string;
}

export interface ChildAgentMonotonicParent {
  kind: string;
  scopeJson?: Record<string, unknown> | null;
  contextJson?: Record<string, unknown> | null;
}

export interface ChildAgentMonotonicCandidate {
  /** 可选：显式收窄的工具白名单（必须 ⊆ 父会话有效工具集）。 */
  toolAllowlist?: readonly string[] | null;
  /** 可选：显式收窄的资源作用域（必须 ⊆ 父 scopeJson）。 */
  scopeOverride?: Record<string, unknown> | null;
  /** 可选：审批策略覆盖（不得比父会话更宽松）。 */
  approvalPolicyOverride?: Record<string, unknown> | null;
  /** 可选：会话级工具权限规则覆盖（不得比父会话更宽松）。 */
  toolPermissionRulesOverride?: readonly ToolPermissionRuleLike[] | null;
}

/** 审批效果严格度：数值越大越严格；未命中（2）介于 ask 与 allow 之间。 */
const APPROVAL_STRICTNESS: Record<string, number> = {
  deny: 4,
  ask: 3,
  unmatched: 2,
  allow: 1,
};

const POLICY_META_KEYS = new Set([
  "rules",
  "tools",
  "groups",
  "allow",
  "ask",
  "deny",
  "defaultMode",
  "mode",
]);

/** 单次违规明细最多列出的条数（其余折叠成计数，避免日志被上百个工具名淹没）。 */
const MAX_LISTED_VIOLATIONS = 8;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueStrings(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function readStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  return uniqueStrings(value);
}

/**
 * 会话 kind 白名单与显式白名单的交集（父 / 子有效工具集同口径）。
 * `null` 表示不限工具（chat 且无阶段）；其余一律是封闭集合。
 */
export function effectiveToolsForChild(
  kind: string,
  allowlist?: readonly string[] | null,
): readonly string[] | null {
  const kindTools = toolsForSessionKind(kind);
  if (allowlist === undefined || allowlist === null) return kindTools;
  const explicit = uniqueStrings(allowlist);
  if (kindTools === null) return explicit;
  return explicit.filter((name) => kindTools.includes(name));
}

function valueIsSubset(parentValue: unknown, childValue: unknown): boolean {
  if (childValue === null || childValue === undefined) return true;
  if (Array.isArray(childValue)) {
    if (!Array.isArray(parentValue)) return false;
    return childValue.every((item) =>
      parentValue.some((candidate) => valueIsSubset(candidate, item)),
    );
  }
  if (isPlainRecord(childValue)) {
    if (!isPlainRecord(parentValue)) return false;
    return Object.entries(childValue).every(
      ([key, value]) =>
        key in parentValue && valueIsSubset(parentValue[key], value),
    );
  }
  if (Array.isArray(parentValue)) {
    return parentValue.some((candidate) =>
      valueIsSubset(candidate, childValue),
    );
  }
  return parentValue === childValue;
}

/**
 * 查找子作用域相对父作用域的任何放宽；返回可读的问题列表（空数组 = 合法子集）。
 */
export function findScopeWideningIssues(
  parentScope: unknown,
  childScope: unknown,
): string[] {
  const parent = isPlainRecord(parentScope) ? parentScope : {};
  if (childScope === undefined || childScope === null) return [];
  if (!isPlainRecord(childScope)) {
    return ["scope 覆盖必须是对象"];
  }
  if (parent.unrestricted === true) return [];
  const issues: string[] = [];
  if (childScope.unrestricted === true) {
    issues.push("scope.unrestricted 由 false 放宽为 true");
    return issues;
  }
  for (const [key, childValue] of Object.entries(childScope)) {
    if (key === "unrestricted") continue;
    if (!(key in parent)) {
      issues.push(`scope.${key} 是父作用域不存在的新增键`);
      continue;
    }
    const parentValue = parent[key];
    if (Array.isArray(childValue)) {
      if (!Array.isArray(parentValue)) {
        issues.push(`scope.${key} 父值不是数组`);
        continue;
      }
      for (const item of childValue) {
        if (!parentValue.some((candidate) => valueIsSubset(candidate, item))) {
          issues.push(
            `scope.${key} 含父作用域之外的项 ${JSON.stringify(item)}`,
          );
        }
      }
      continue;
    }
    if (isPlainRecord(childValue)) {
      if (!isPlainRecord(parentValue)) {
        issues.push(`scope.${key} 父值不是对象`);
        continue;
      }
      for (const [nestedKey, nestedValue] of Object.entries(childValue)) {
        if (!(nestedKey in parentValue)) {
          issues.push(`scope.${key}.${nestedKey} 是父作用域不存在的新增键`);
        } else if (!valueIsSubset(parentValue[nestedKey], nestedValue)) {
          issues.push(`scope.${key}.${nestedKey} 超出父作用域`);
        }
      }
      continue;
    }
    if (!valueIsSubset(parentValue, childValue)) {
      issues.push(
        `scope.${key} 由 ${JSON.stringify(parentValue)} 放宽为 ${JSON.stringify(childValue)}`,
      );
    }
  }
  return issues;
}

function approvalPolicyRank(
  policy: Record<string, unknown> | null | undefined,
  toolName: string,
): { rank: number; label: string } {
  const result = evaluateEmployeeApprovalPolicy(policy ?? null, { toolName });
  if (!result.matched || result.effect === null) {
    return { rank: APPROVAL_STRICTNESS.unmatched, label: "unmatched" };
  }
  return {
    rank: APPROVAL_STRICTNESS[result.effect] ?? APPROVAL_STRICTNESS.unmatched,
    label: result.effect,
  };
}

function defaultModeRank(policy: unknown): { rank: number; label: string } {
  if (!isPlainRecord(policy)) {
    return { rank: APPROVAL_STRICTNESS.unmatched, label: "unmatched" };
  }
  const mode = policy.defaultMode ?? policy.mode;
  if (mode === "deny" || mode === "ask" || mode === "allow") {
    return { rank: APPROVAL_STRICTNESS[mode], label: mode };
  }
  return { rank: APPROVAL_STRICTNESS.unmatched, label: "unmatched" };
}

function collectDeclaredToolNames(policy: unknown): string[] {
  if (!isPlainRecord(policy)) return [];
  const names: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes("*")) return;
    if (
      trimmed.startsWith("tier:") ||
      trimmed.startsWith("group:") ||
      trimmed.startsWith("resource:") ||
      trimmed === "read" ||
      trimmed === "write" ||
      trimmed === "dangerous"
    ) {
      return;
    }
    names.push(trimmed);
  };
  if (Array.isArray(policy.rules)) {
    for (const rule of policy.rules) {
      if (isPlainRecord(rule)) push(rule.toolPattern);
    }
  }
  if (isPlainRecord(policy.tools)) {
    for (const key of Object.keys(policy.tools)) push(key);
  }
  for (const effect of ["allow", "ask", "deny"]) {
    const list = policy[effect];
    if (Array.isArray(list)) for (const item of list) push(item);
  }
  for (const [key, value] of Object.entries(policy)) {
    if (POLICY_META_KEYS.has(key)) continue;
    if (value === "allow" || value === "ask" || value === "deny") push(key);
  }
  return names;
}

function approvalPolicyToolUniverse(
  parentPolicy: Record<string, unknown> | null,
  childPolicy: Record<string, unknown> | null | undefined,
): string[] {
  return uniqueStrings([
    ...ALL_AGENT_TOOL_SPECS.map((spec) => spec.name),
    ...collectDeclaredToolNames(parentPolicy),
    ...collectDeclaredToolNames(childPolicy),
    // 兜底探针：覆盖「只有 defaultMode、没有任何规则」的策略形态。
    "__child_policy_probe__",
  ]);
}

/**
 * 查找子审批策略相对父策略的任何放宽（空数组 = 不更宽松）。
 */
export function findApprovalPolicyRelaxations(
  parentPolicy: Record<string, unknown> | null | undefined,
  childPolicy: Record<string, unknown> | null | undefined,
): string[] {
  const parent = isPlainRecord(parentPolicy) ? parentPolicy : null;
  const child = isPlainRecord(childPolicy) ? childPolicy : null;
  const issues: string[] = [];
  const parentDefault = defaultModeRank(parent);
  const childDefault = defaultModeRank(child);
  if (childDefault.rank < parentDefault.rank) {
    // defaultMode 放宽覆盖所有工具，无需逐工具重复列举。
    issues.push(
      `defaultMode: 父策略 ${parentDefault.label} → 子策略 ${childDefault.label}`,
    );
    return issues;
  }
  const toolIssues: string[] = [];
  for (const tool of approvalPolicyToolUniverse(parent, child)) {
    const parentRank = approvalPolicyRank(parent, tool);
    const childRank = approvalPolicyRank(child, tool);
    if (childRank.rank < parentRank.rank) {
      toolIssues.push(
        `工具 ${tool}: 父策略 ${parentRank.label} → 子策略 ${childRank.label}`,
      );
    }
  }
  if (toolIssues.length > MAX_LISTED_VIOLATIONS) {
    issues.push(
      ...toolIssues.slice(0, MAX_LISTED_VIOLATIONS),
      `另有 ${toolIssues.length - MAX_LISTED_VIOLATIONS} 个工具同样被放宽`,
    );
  } else {
    issues.push(...toolIssues);
  }
  return issues;
}

function normalizeRuleList(raw: unknown): ToolPermissionRuleLike[] {
  if (!Array.isArray(raw)) return [];
  const out: ToolPermissionRuleLike[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.toolPattern !== "string" || !item.toolPattern.trim()) {
      continue;
    }
    if (
      item.behavior !== "allow" &&
      item.behavior !== "ask" &&
      item.behavior !== "deny"
    ) {
      continue;
    }
    out.push(item as unknown as ToolPermissionRuleLike);
  }
  return out;
}

function rulePriority(rule: ToolPermissionRuleLike): number {
  const value = Number(rule.priority ?? 0);
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function ruleRankForTool(
  rules: readonly ToolPermissionRuleLike[],
  toolName: string,
): { rank: number; label: string } {
  const matched = rules.filter(
    (rule) =>
      rule.enabled !== false && matchToolPattern(rule.toolPattern, toolName),
  );
  if (matched.length === 0) {
    return { rank: APPROVAL_STRICTNESS.unmatched, label: "unmatched" };
  }
  const topPriority = Math.max(...matched.map((rule) => rulePriority(rule)));
  const tied = matched.filter((rule) => rulePriority(rule) === topPriority);
  const effect = tied.some((rule) => rule.behavior === "deny")
    ? "deny"
    : tied.some((rule) => rule.behavior === "ask")
      ? "ask"
      : "allow";
  return { rank: APPROVAL_STRICTNESS[effect], label: effect };
}

function ruleToolUniverse(
  parentRules: readonly ToolPermissionRuleLike[],
  childRules: readonly ToolPermissionRuleLike[],
): string[] {
  const literal = (rules: readonly ToolPermissionRuleLike[]): string[] =>
    rules
      .map((rule) => rule.toolPattern.trim())
      .filter((pattern) => pattern && !pattern.includes("*"));
  return uniqueStrings([
    ...ALL_AGENT_TOOL_SPECS.map((spec) => spec.name),
    ...literal(parentRules),
    ...literal(childRules),
    "__child_rule_probe__",
  ]);
}

/**
 * 查找子会话级工具权限规则相对父规则的任何放宽（空数组 = 不更宽松）。
 */
export function findToolPermissionRuleRelaxations(
  parentRulesRaw: unknown,
  childRulesRaw: unknown,
): string[] {
  const parentRules = normalizeRuleList(parentRulesRaw);
  const childRules = normalizeRuleList(childRulesRaw);
  const issues: string[] = [];
  for (const tool of ruleToolUniverse(parentRules, childRules)) {
    const parentRank = ruleRankForTool(parentRules, tool);
    const childRank = ruleRankForTool(childRules, tool);
    if (childRank.rank < parentRank.rank) {
      issues.push(
        `工具 ${tool}: 父规则 ${parentRank.label} → 子规则 ${childRank.label}`,
      );
    }
  }
  if (issues.length > MAX_LISTED_VIOLATIONS) {
    const hidden = issues.length - MAX_LISTED_VIOLATIONS;
    return [
      ...issues.slice(0, MAX_LISTED_VIOLATIONS),
      `另有 ${hidden} 个工具同样被放宽`,
    ];
  }
  return issues;
}

/**
 * 汇总四个维度的单调减权违规项（空数组 = 合法子集，可放行）。
 * 传入的候选字段为 `undefined` 时表示「继承父会话」，不会产生违规。
 */
export function findChildAgentMonotonicViolations(input: {
  parent: ChildAgentMonotonicParent;
  child: ChildAgentMonotonicCandidate;
}): ChildAgentMonotonicViolation[] {
  const { parent, child } = input;
  const violations: ChildAgentMonotonicViolation[] = [];
  const parentContext = isPlainRecord(parent.contextJson)
    ? parent.contextJson
    : {};
  const parentScope = isPlainRecord(parent.scopeJson) ? parent.scopeJson : {};

  // ① 工具集
  const parentTools = effectiveToolsForChild(
    parent.kind,
    readStringArray(parentContext.toolAllowlist),
  );
  if (child.toolAllowlist !== undefined && child.toolAllowlist !== null) {
    const childExplicit = uniqueStrings(child.toolAllowlist);
    if (parentTools !== null) {
      const extras = childExplicit.filter(
        (tool) => !parentTools.includes(tool),
      );
      if (extras.length > 0) {
        violations.push({
          code: "CHILD_TOOL_SUPERSET",
          detail: `工具 ${extras.join(", ")} 不在父会话有效工具集内`,
        });
      }
    }
  }

  // ② 资源作用域
  if (child.scopeOverride !== undefined && child.scopeOverride !== null) {
    for (const issue of findScopeWideningIssues(
      parentScope,
      child.scopeOverride,
    )) {
      violations.push({ code: "CHILD_SCOPE_WIDENED", detail: issue });
    }
  }

  // ③ 审批策略
  const parentPolicy = isPlainRecord(parentContext.approvalPolicy)
    ? parentContext.approvalPolicy
    : null;
  if (child.approvalPolicyOverride !== undefined) {
    for (const issue of findApprovalPolicyRelaxations(
      parentPolicy,
      child.approvalPolicyOverride,
    )) {
      violations.push({ code: "CHILD_APPROVAL_POLICY_RELAXED", detail: issue });
    }
  }

  // ④ 会话级工具权限规则
  if (child.toolPermissionRulesOverride !== undefined) {
    for (const issue of findToolPermissionRuleRelaxations(
      parentContext.toolPermissionRules,
      child.toolPermissionRulesOverride,
    )) {
      violations.push({
        code: "CHILD_TOOL_PERMISSION_RELAXED",
        detail: issue,
      });
    }
  }

  return violations;
}
