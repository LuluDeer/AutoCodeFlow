// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1180 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  evaluateNonOverridableCommandDeny,
  type NonOverridableDenyCategory,
} from "../agent/boundary/non-overridable-denylist.util";
import type {
  SandboxMode,
  SandboxNetworkMode,
} from "../sandbox-policy/sandbox-policy.types";
import {
  APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_ACTIONS,
  APPROVAL_AUTO_POLICY_RISK_LEVELS,
  APPROVAL_AUTO_POLICY_SCOPE_TYPES,
  DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS,
  type ApprovalAutoApproveMaxRiskLevel,
  type ApprovalAutoPolicyAction,
  type ApprovalAutoPolicyGuardrails,
  type ApprovalAutoPolicyMatchConditions,
  type ApprovalAutoPolicyRiskLevel,
  type ApprovalAutoPolicyScopeType,
} from "./entities/approval-auto-policy-rule.entity";

export const AUTO_POLICY_MIN_PRIORITY = 0;
export const AUTO_POLICY_MAX_PRIORITY = 10000;
export const AUTO_POLICY_DEFAULT_PRIORITY = 100;
export const AUTO_POLICY_MAX_TOOL_PATTERNS = 50;
export const AUTO_POLICY_MAX_PATTERN_LENGTH = 160;
export const AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS = 30;
export const AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS = 1;
export const AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS = 14;
export const AUTO_POLICY_MAX_SAMPLE_MATCHES = 25;

export const AUTO_POLICY_RISK_RANK: Readonly<
  Record<ApprovalAutoPolicyRiskLevel, number>
> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const SCOPE_SPECIFICITY_RANK: Readonly<
  Record<ApprovalAutoPolicyScopeType, number>
> = {
  employee: 0,
  project: 1,
  global: 2,
};

const VALID_SCOPE_SET = new Set<string>(APPROVAL_AUTO_POLICY_SCOPE_TYPES);
const VALID_ACTION_SET = new Set<string>(APPROVAL_AUTO_POLICY_ACTIONS);
const VALID_RISK_SET = new Set<string>(APPROVAL_AUTO_POLICY_RISK_LEVELS);
const ALLOWED_AUTO_APPROVE_RISK_SET = new Set<string>(
  APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS,
);

const EXPLICIT_RISK_RE =
  /\b(?:risk(?:_level)?|severity)\s*[:=]\s*(low|medium|high|critical)\b/i;

const CRITICAL_SIGNAL_RE =
  /\b(?:rm\s+-?rf|drop\s+(?:table|database|schema)|truncate\s+table|delete\s+prod|destroy\s+prod|kube\w*\s+(?:delete|drain)|secret\s+export|rotate\s+master\s+key|wipe|format\s+disk|mkfs|dd\s+if=)\b/i;

const HIGH_SIGNAL_RE =
  /\b(?:deploy|exec|shell|bash|ssh|sql|delete|remove|kill|restart|rollback|grant|revoke|sudo|chmod|chown|iptables|firewall|terraform\s+apply|helm\s+upgrade|push\s+--force|push\s+-f|migrate|release|prod(?:uction)?\s+write)\b/i;

const READ_ONLY_TOOL_PREFIX_RE =
  /^(?:get|list|read|describe|inspect|search|query|check|view|fetch|stat|show|find|grep|glob|cat|head|tail|diff|status|count|audit|preview)[._:-]/i;

const READ_ONLY_EXACT_TOOLS = new Set<string>([
  "git_status",
  "git_log",
  "git_diff",
  "read_file",
  "list_files",
  "search_code",
  "search_files",
  "grep",
  "glob",
  "ls",
  "pwd",
  "whoami",
]);

const MUTATING_TOOL_TOKEN_RE =
  /(?:^|[._:-])(?:write|edit|delete|remove|rm|create|update|patch|put|post|exec|shell|bash|run|deploy|restart|kill|apply|push|chmod|chown|sudo|mutate|approve|revoke|publish|trigger|send|transfer|migrate|rollback|drain|scale|reboot|destroy|drop|truncate|install|uninstall)(?:$|[._:-])/i;

const COMMAND_KEYS = new Set<string>([
  "command",
  "cmd",
  "shellCommand",
  "shell_command",
  "script",
  "rawCommand",
  "raw_command",
]);

// ─── Atomic Permission Presets ────────────────────────────────────────────────

export const ATOMIC_PERMISSION_PRESET_IDS = [
  "read-only",
  "workspace-standard",
  "elevated-change",
] as const;
export type AtomicPermissionPresetId =
  (typeof ATOMIC_PERMISSION_PRESET_IDS)[number];

export const APPROVAL_INTENSITIES = [
  "relaxed_readonly",
  "balanced_guarded",
  "strict_cosign",
] as const;
export type ApprovalIntensity = (typeof APPROVAL_INTENSITIES)[number];

export interface AtomicPermissionPreset {
  id: AtomicPermissionPresetId;
  label: string;
  labelZh: string;
  description: string;
  sandboxMode: SandboxMode;
  sandboxNetworkMode: SandboxNetworkMode;
  approvalIntensity: ApprovalIntensity;
  signatureGrantEligible: boolean;
  defaultAction: ApprovalAutoPolicyAction;
  maxAutoApproveRiskLevel: ApprovalAutoApproveMaxRiskLevel | null;
  readOnlyOnly: boolean;
  requireCosignOnHighRisk: boolean;
  allowDestructiveOverride: false;
  recommendedToolPatterns: string[];
  recommendedGuardrails: ApprovalAutoPolicyGuardrails;
}

const CANONICAL_ATOMIC_PERMISSION_PRESETS: readonly AtomicPermissionPreset[] = [
  {
    id: "read-only",
    label: "Read-Only Observer",
    labelZh: "只读巡检模式",
    description:
      "Confines execution to a strict read-only sandbox with automatic approval restricted to low-risk read-only tools and signature-grant reuse disabled.",
    sandboxMode: "strict_confined",
    sandboxNetworkMode: "none",
    approvalIntensity: "relaxed_readonly",
    signatureGrantEligible: false,
    defaultAction: "auto_approve",
    maxAutoApproveRiskLevel: "low",
    readOnlyOnly: true,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: [
      "read_*",
      "get_*",
      "list_*",
      "describe_*",
      "inspect_*",
      "search_*",
      "query_*",
      "git_status",
      "git_diff",
      "git_log",
    ],
    recommendedGuardrails: {
      maxPerHour: 60,
      maxPerSession: 25,
      tripOnConsecutiveErrors: 3,
    },
  },
  {
    id: "workspace-standard",
    label: "Workspace Standard",
    labelZh: "工作区标准模式",
    description:
      "Isolates writes inside the workspace boundary, permits circuit-breaker guarded auto-approval up to medium risk, and allows session signature grants for eligible workspace tools.",
    sandboxMode: "workspace_only",
    sandboxNetworkMode: "allowlist",
    approvalIntensity: "balanced_guarded",
    signatureGrantEligible: true,
    defaultAction: "auto_approve",
    maxAutoApproveRiskLevel: "medium",
    readOnlyOnly: false,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: [
      "read_*",
      "list_*",
      "search_*",
      "edit_*",
      "write_file",
      "run_tests",
      "lint_*",
      "format_*",
    ],
    recommendedGuardrails: {
      maxPerHour: 30,
      maxPerSession: 10,
      tripOnConsecutiveErrors: 3,
    },
  },
  {
    id: "elevated-change",
    label: "Elevated Change (Cosign Required)",
    labelZh: "受控高敏变更模式",
    description:
      "Standard runtime sandbox for elevated operational changes: disables silent auto-approval in favor of dual-approver cosign and forbids reusable signature grants.",
    sandboxMode: "standard",
    sandboxNetworkMode: "allowlist",
    approvalIntensity: "strict_cosign",
    signatureGrantEligible: false,
    defaultAction: "require_cosign",
    maxAutoApproveRiskLevel: null,
    readOnlyOnly: false,
    requireCosignOnHighRisk: true,
    allowDestructiveOverride: false,
    recommendedToolPatterns: [
      "deploy_*",
      "migrate_*",
      "restart_*",
      "release_*",
      "config_apply",
    ],
    recommendedGuardrails: {
      maxPerHour: 10,
      maxPerSession: 3,
      tripOnConsecutiveErrors: 2,
    },
  },
];

/** 返回 3 个规范化原子权限预设的深拷贝快照（防止调用方篡改内存常量）。 */
export function getAtomicPermissionPresets(): AtomicPermissionPreset[] {
  return CANONICAL_ATOMIC_PERMISSION_PRESETS.map((preset) => ({
    ...preset,
    recommendedToolPatterns: [...preset.recommendedToolPatterns],
    recommendedGuardrails: { ...preset.recommendedGuardrails },
  }));
}

// ─── ReDoS-Free Glob Matching ─────────────────────────────────────────────────

/**
 * 折叠连续的 `*`，消除冗余通配分片并避免重复扫描。
 */
export function collapseConsecutiveStars(pattern: string): string {
  if (!pattern.includes("**")) return pattern;
  let result = "";
  let prevStar = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (!prevStar) result += "*";
      prevStar = true;
    } else {
      result += ch;
      prevStar = false;
    }
  }
  return result;
}

/**
 * 无正则回溯（ReDoS-free）线性/多项式时间通配符匹配（大小写不敏感）。
 * 支持 `*`（0..N 任意字符）与 `?`（单个任意字符），绝不将用户输入编译为 `RegExp`。
 */
export function matchToolGlob(
  rawPattern: string | null | undefined,
  rawToolName: string | null | undefined,
): boolean {
  const patternTrimmed = (rawPattern ?? "").trim();
  const toolTrimmed = (rawToolName ?? "").trim();
  if (!patternTrimmed || !toolTrimmed) return false;
  if (patternTrimmed.length > AUTO_POLICY_MAX_PATTERN_LENGTH) return false;

  const p = collapseConsecutiveStars(patternTrimmed.toLowerCase());
  const s = toolTrimmed.toLowerCase();

  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi;
      matchIdx = si;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === "*") {
    pi += 1;
  }

  return pi === p.length;
}

/**
 * 匹配工具名是否命中模式数组中的任一通配符（空数组按 fail-closed 返回 `false`）。
 */
export function matchesAnyToolPattern(
  patterns: readonly string[] | null | undefined,
  toolName: string | null | undefined,
): boolean {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (matchToolGlob(pattern, toolName)) return true;
  }
  return false;
}

// ─── Validation & Safety Invariants ───────────────────────────────────────────

export function isHighOrCriticalRisk(
  level: ApprovalAutoPolicyRiskLevel | string,
): boolean {
  const normalized = String(level ?? "")
    .trim()
    .toLowerCase();
  return normalized === "high" || normalized === "critical";
}

export function normalizeScope(
  rawScopeType: string | undefined,
  rawScopeId: string | null | undefined,
): { scopeType: ApprovalAutoPolicyScopeType; scopeId: string | null } {
  const scopeType = (rawScopeType ?? "global").trim().toLowerCase();
  if (!VALID_SCOPE_SET.has(scopeType)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid scopeType "${rawScopeType}". Allowed values: ${APPROVAL_AUTO_POLICY_SCOPE_TYPES.join(", ")}.`,
    });
  }
  const typedScope = scopeType as ApprovalAutoPolicyScopeType;
  const trimmedId = typeof rawScopeId === "string" ? rawScopeId.trim() : "";

  if (typedScope === "global") {
    if (trimmedId.length > 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "scopeId must be null or omitted when scopeType is 'global'.",
      });
    }
    return { scopeType: "global", scopeId: null };
  }

  if (!trimmedId || !isUuidShape(trimmedId)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `scopeId must be a valid UUID shape when scopeType is '${typedScope}'.`,
    });
  }
  return { scopeType: typedScope, scopeId: trimmedId.toLowerCase() };
}

export function normalizeAction(
  rawAction: string | undefined,
): ApprovalAutoPolicyAction {
  const normalized = (rawAction ?? "auto_approve").trim().toLowerCase();
  if (!VALID_ACTION_SET.has(normalized)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid action "${rawAction}". Allowed values: ${APPROVAL_AUTO_POLICY_ACTIONS.join(", ")}.`,
    });
  }
  return normalized as ApprovalAutoPolicyAction;
}

/**
 * 校验并规范化匹配条件，同时强制执行硬安全不变量：
 * **`action === 'auto_approve'` 绝对禁止 `maxRiskLevel` 为 `'high'` 或 `'critical'`。**
 */
export function normalizeAndValidateMatchConditions(
  raw: Partial<ApprovalAutoPolicyMatchConditions> | null | undefined,
  action: ApprovalAutoPolicyAction,
): ApprovalAutoPolicyMatchConditions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "matchConditions must be a JSON object.",
    });
  }

  if (!Array.isArray(raw.toolPatterns) || raw.toolPatterns.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "matchConditions.toolPatterns must be a non-empty array of tool glob patterns.",
    });
  }
  if (raw.toolPatterns.length > AUTO_POLICY_MAX_TOOL_PATTERNS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `matchConditions.toolPatterns must contain at most ${AUTO_POLICY_MAX_TOOL_PATTERNS} patterns.`,
    });
  }

  const dedupedPatterns: string[] = [];
  const seenLower = new Set<string>();
  for (const item of raw.toolPatterns) {
    if (typeof item !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Each entry in matchConditions.toolPatterns must be a string.",
      });
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "matchConditions.toolPatterns must not contain empty strings.",
      });
    }
    if (trimmed.length > AUTO_POLICY_MAX_PATTERN_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Tool pattern "${trimmed.slice(0, 32)}..." exceeds maximum length of ${AUTO_POLICY_MAX_PATTERN_LENGTH}.`,
      });
    }
    if (/[\x00-\x1f\x7f]/.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "matchConditions.toolPatterns must not contain control characters.",
      });
    }
    const collapsed = collapseConsecutiveStars(trimmed);
    const key = collapsed.toLowerCase();
    if (!seenLower.has(key)) {
      seenLower.add(key);
      dedupedPatterns.push(collapsed);
    }
  }

  const rawRisk =
    raw.maxRiskLevel === undefined || raw.maxRiskLevel === null
      ? "low"
      : String(raw.maxRiskLevel).trim().toLowerCase();

  if (!VALID_RISK_SET.has(rawRisk)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid matchConditions.maxRiskLevel "${raw.maxRiskLevel}". Allowed values: ${APPROVAL_AUTO_POLICY_RISK_LEVELS.join(", ")}.`,
    });
  }
  const maxRiskLevel = rawRisk as ApprovalAutoPolicyRiskLevel;

  assertAutoApproveSafetyInvariant(action, maxRiskLevel);

  const readOnlyOnly =
    typeof raw.readOnlyOnly === "boolean" ? raw.readOnlyOnly : true;

  let requireActiveMaintenanceWindowId: string | undefined;
  if (
    raw.requireActiveMaintenanceWindowId !== undefined &&
    raw.requireActiveMaintenanceWindowId !== null
  ) {
    const trimmedWindowId = String(raw.requireActiveMaintenanceWindowId).trim();
    if (trimmedWindowId.length > 0) {
      if (!isUuidShape(trimmedWindowId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "matchConditions.requireActiveMaintenanceWindowId must be a valid UUID shape.",
        });
      }
      requireActiveMaintenanceWindowId = trimmedWindowId.toLowerCase();
    }
  }

  return {
    toolPatterns: dedupedPatterns,
    maxRiskLevel,
    readOnlyOnly,
    ...(requireActiveMaintenanceWindowId
      ? { requireActiveMaintenanceWindowId }
      : {}),
  };
}

/**
 * 硬安全不变量断言：`action === 'auto_approve'` 永远不得配置 `high` 或 `critical` 风险上限。
 */
export function assertAutoApproveSafetyInvariant(
  action: ApprovalAutoPolicyAction,
  maxRiskLevel: ApprovalAutoPolicyRiskLevel | string,
): void {
  const normalizedRisk = String(maxRiskLevel ?? "")
    .trim()
    .toLowerCase();
  if (
    action === "auto_approve" &&
    !ALLOWED_AUTO_APPROVE_RISK_SET.has(normalizedRisk)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `AUTO_APPROVE_HIGH_RISK_FORBIDDEN: action 'auto_approve' only allows maxRiskLevel in [${APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS.join(", ")}] (received '${normalizedRisk}').`,
    });
  }
}

export function normalizeAndValidateGuardrails(
  raw?: Partial<ApprovalAutoPolicyGuardrails> | null,
): ApprovalAutoPolicyGuardrails {
  const source = raw ?? {};
  const maxPerHour =
    source.maxPerHour ?? DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerHour;
  const maxPerSession =
    source.maxPerSession ??
    DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.maxPerSession;
  const tripOnConsecutiveErrors =
    source.tripOnConsecutiveErrors ??
    DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS.tripOnConsecutiveErrors;

  if (
    typeof maxPerHour !== "number" ||
    !Number.isInteger(maxPerHour) ||
    maxPerHour < 1 ||
    maxPerHour > 1000
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "guardrails.maxPerHour must be an integer between 1 and 1000.",
    });
  }
  if (
    typeof maxPerSession !== "number" ||
    !Number.isInteger(maxPerSession) ||
    maxPerSession < 1 ||
    maxPerSession > 200
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "guardrails.maxPerSession must be an integer between 1 and 200.",
    });
  }
  if (
    typeof tripOnConsecutiveErrors !== "number" ||
    !Number.isInteger(tripOnConsecutiveErrors) ||
    tripOnConsecutiveErrors < 1 ||
    tripOnConsecutiveErrors > 50
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "guardrails.tripOnConsecutiveErrors must be an integer between 1 and 50.",
    });
  }

  return { maxPerHour, maxPerSession, tripOnConsecutiveErrors };
}

// ─── Command Extraction, Risk Inference & Read-Only Detection ─────────────────

function collectCommandsFromUnknown(
  value: unknown,
  out: string[],
  depth: number,
): void {
  if (depth > 4 || out.length >= 8 || value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0 && trimmed.length <= 8000) {
      // 尝试解析内层 JSON 字符串（如 agent_approvals.preview 中的 args 字段）
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          collectCommandsFromUnknown(parsed, out, depth + 1);
          return;
        } catch {
          // 非法 JSON 视为普通文本，由外层调用方决定是否扫描
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectCommandsFromUnknown(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const [key, val] of Object.entries(obj)) {
      if (COMMAND_KEYS.has(key) && typeof val === "string" && val.trim()) {
        out.push(val.trim());
      } else if (key === "argv" && Array.isArray(val)) {
        const joined = val
          .filter((entry): entry is string => typeof entry === "string")
          .join(" ")
          .trim();
        if (joined) out.push(joined);
      } else if (
        key === "args" ||
        key === "input" ||
        key === "payload" ||
        key === "params"
      ) {
        collectCommandsFromUnknown(val, out, depth + 1);
      }
    }
  }
}

/**
 * 从显式命令字段或 `agent_approvals.preview`（JSON 信封或原始文本）中提取候选命令行片段，
 * 用于喂给 `evaluateNonOverridableCommandDeny`。
 */
export function extractCommandCandidates(input: {
  command?: string | null;
  preview?: string | null;
  reason?: string | null;
}): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (text: string | null | undefined) => {
    const trimmed = (text ?? "").trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };

  pushUnique(input.command);

  const preview = (input.preview ?? "").trim();
  if (preview) {
    let parsedJson = false;
    if (preview.startsWith("{") || preview.startsWith("[")) {
      try {
        const parsed = JSON.parse(preview) as unknown;
        parsedJson = true;
        const extracted: string[] = [];
        collectCommandsFromUnknown(parsed, extracted, 0);
        for (const cmd of extracted) {
          pushUnique(cmd);
        }
      } catch {
        parsedJson = false;
      }
    }
    if (!parsedJson) {
      pushUnique(preview);
    }
  }

  return candidates;
}

export interface NonOverridableCheckOutcome {
  denied: boolean;
  category: NonOverridableDenyCategory | null;
  reason: string | null;
  matchedFragment: string | null;
}

/**
 * 针对候选命令逐条执行不可覆盖破坏性命令黑名单检查（fail-closed）。
 */
export function checkNonOverridableCommands(input: {
  command?: string | null;
  preview?: string | null;
  reason?: string | null;
}): NonOverridableCheckOutcome {
  const candidates = extractCommandCandidates(input);
  for (const candidate of candidates) {
    const hit = evaluateNonOverridableCommandDeny(candidate);
    if (hit.denied) {
      return {
        denied: true,
        category: hit.category ?? null,
        reason:
          hit.reason ??
          "Blocked by non-overridable destructive command denylist",
        matchedFragment: hit.matchedFragment ?? null,
      };
    }
  }
  return {
    denied: false,
    category: null,
    reason: null,
    matchedFragment: null,
  };
}

function maxRiskLevel(
  a: ApprovalAutoPolicyRiskLevel,
  b: ApprovalAutoPolicyRiskLevel,
): ApprovalAutoPolicyRiskLevel {
  return AUTO_POLICY_RISK_RANK[a] >= AUTO_POLICY_RISK_RANK[b] ? a : b;
}

/**
 * 根据工具名、审批理由、参数预览与候选命令推导审批风险等级。
 * 若命中不可覆盖破坏性命令黑名单，直接返回 `critical`。
 *
 * 安全不变量：先计算基于命令/工具/目标信号的客观风险，再与 `explicitRiskLevel`
 * 及 `reason` 中的显式标注取 `AUTO_POLICY_RISK_RANK` 最大值——显式标注只允许
 * 抬升风险，永远不得将已检测到的 `high` / `critical` 信号降级。
 */
export function inferApprovalRiskLevel(input: {
  toolName: string;
  reason?: string | null;
  preview?: string | null;
  command?: string | null;
  explicitRiskLevel?: ApprovalAutoPolicyRiskLevel | null;
}): ApprovalAutoPolicyRiskLevel {
  const nonOverridable = checkNonOverridableCommands(input);
  if (nonOverridable.denied) {
    return "critical";
  }

  const combined = `${input.toolName ?? ""} ${input.reason ?? ""} ${input.preview ?? ""} ${input.command ?? ""}`;
  const tokenized = combined.replace(/[._-]+/g, " ");

  let signalRisk: ApprovalAutoPolicyRiskLevel;
  if (CRITICAL_SIGNAL_RE.test(combined) || CRITICAL_SIGNAL_RE.test(tokenized)) {
    signalRisk = "critical";
  } else if (
    /\bprod(?:uction)?\b/i.test(tokenized) &&
    HIGH_SIGNAL_RE.test(tokenized)
  ) {
    signalRisk = "critical";
  } else if (HIGH_SIGNAL_RE.test(tokenized)) {
    signalRisk = "high";
  } else if (
    isReadOnlyToolCall({
      toolName: input.toolName,
      command: input.command,
      preview: input.preview,
    })
  ) {
    signalRisk = "low";
  } else {
    signalRisk = "medium";
  }

  let effective = signalRisk;

  if (input.explicitRiskLevel && VALID_RISK_SET.has(input.explicitRiskLevel)) {
    effective = maxRiskLevel(effective, input.explicitRiskLevel);
  }

  const explicitMatch = EXPLICIT_RISK_RE.exec(input.reason ?? "");
  if (explicitMatch?.[1]) {
    const parsed = explicitMatch[1].toLowerCase();
    if (VALID_RISK_SET.has(parsed)) {
      effective = maxRiskLevel(
        effective,
        parsed as ApprovalAutoPolicyRiskLevel,
      );
    }
  }

  return effective;
}

/**
 * 判断一次工具调用是否严格属于只读操作（fail-closed：有写/执行/破坏信号一律判 `false`）。
 */
export function isReadOnlyToolCall(input: {
  toolName: string;
  command?: string | null;
  preview?: string | null;
  readOnlyHint?: boolean;
}): boolean {
  if (input.readOnlyHint === false) return false;

  const nonOverridable = checkNonOverridableCommands({
    command: input.command,
    preview: input.preview,
  });
  if (nonOverridable.denied) return false;

  const normalizedTool = (input.toolName ?? "").trim().toLowerCase();
  if (!normalizedTool) return false;

  if (MUTATING_TOOL_TOKEN_RE.test(normalizedTool)) {
    return false;
  }

  if (
    READ_ONLY_EXACT_TOOLS.has(normalizedTool) ||
    READ_ONLY_TOOL_PREFIX_RE.test(normalizedTool)
  ) {
    return true;
  }

  return input.readOnlyHint === true;
}

// ─── Core Policy Evaluator ────────────────────────────────────────────────────

export interface AutoPolicyRuleLike {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  scopeType: ApprovalAutoPolicyScopeType;
  scopeId: string | null;
  matchConditions: ApprovalAutoPolicyMatchConditions;
  action: ApprovalAutoPolicyAction;
  guardrails: ApprovalAutoPolicyGuardrails;
  breakerTripped: boolean;
  breakerTrippedReason?: string | null;
  expiresAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface AutoPolicyEvalInput {
  toolName: string;
  riskLevel?: ApprovalAutoPolicyRiskLevel;
  command?: string | null;
  preview?: string | null;
  reason?: string | null;
  readOnly?: boolean;
  projectId?: string | null;
  employeeId?: string | null;
  sessionId?: string | null;
  /** 若上游硬策略/权限规则已给出 DENY，本引擎绝不覆盖。 */
  hardDenied?: boolean;
  hardDenyReason?: string | null;
  activeMaintenanceWindowIds?: ReadonlySet<string> | readonly string[];
  now?: Date;
}

export interface AutoPolicyRateState {
  hourlyCountByRuleId?: ReadonlyMap<string, number>;
  sessionCountByRuleId?: ReadonlyMap<string, number>;
}

export interface AutoPolicyEvalOptions {
  rateState?: AutoPolicyRateState;
  now?: Date;
  /** 仅用于历史回放模拟单条未启用规则，生产求值恒为 false。 */
  ignoreDisabled?: boolean;
  /** 仅用于历史回放模拟单条熔断规则的影响半径，生产求值恒为 false。 */
  ignoreBreaker?: boolean;
}

export type AutoPolicyDecision =
  | "auto_approve"
  | "require_cosign"
  | "escalate_immediately"
  | "manual_approval"
  | "blocked_hard_deny"
  | "blocked_non_overridable_deny";

export interface AutoPolicyTraceEntry {
  ruleId: string;
  ruleName: string;
  priority: number;
  action: ApprovalAutoPolicyAction;
  matched: boolean;
  reason: string;
}

export interface AutoPolicyEvaluationResult {
  decision: AutoPolicyDecision;
  matchedRuleId: string | null;
  matchedRuleName: string | null;
  action: ApprovalAutoPolicyAction | null;
  effectiveRiskLevel: ApprovalAutoPolicyRiskLevel;
  isReadOnly: boolean;
  highRiskBlocked: boolean;
  blockedByInvariant:
    | "hard_deny"
    | "non_overridable_command_deny"
    | "high_risk_auto_approve_blocked"
    | null;
  nonOverridableCategory: NonOverridableDenyCategory | null;
  reason: string;
  trace: AutoPolicyTraceEntry[];
}

function toEpochMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function toWindowIdSet(
  input?: ReadonlySet<string> | readonly string[],
): Set<string> {
  const out = new Set<string>();
  if (!input) return out;
  for (const id of input) {
    const trimmed = String(id ?? "")
      .trim()
      .toLowerCase();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

export function sortAutoPolicyRules<T extends AutoPolicyRuleLike>(
  rules: readonly T[],
): T[] {
  return [...rules].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const scopeDiff =
      SCOPE_SPECIFICITY_RANK[a.scopeType] - SCOPE_SPECIFICITY_RANK[b.scopeType];
    if (scopeDiff !== 0) return scopeDiff;
    const createdDiff = toEpochMs(a.createdAt) - toEpochMs(b.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return a.id.localeCompare(b.id);
  });
}

function matchesRuleScope(
  rule: AutoPolicyRuleLike,
  projectId: string | null | undefined,
  employeeId: string | null | undefined,
): boolean {
  if (rule.scopeType === "global") return true;
  const expected = (rule.scopeId ?? "").trim().toLowerCase();
  if (!expected) return false;
  if (rule.scopeType === "project") {
    return (projectId ?? "").trim().toLowerCase() === expected;
  }
  if (rule.scopeType === "employee") {
    return (employeeId ?? "").trim().toLowerCase() === expected;
  }
  return false;
}

/**
 * 纯函数条件审批策略求值引擎（fail-closed）：
 *
 * 硬安全不变量（永不绕过）：
 *  1. `input.hardDenied === true`：立即返回 `blocked_hard_deny`，绝不覆盖硬拒绝；
 *  2. `evaluateNonOverridableCommandDeny` 命中：立即返回 `blocked_non_overridable_deny`；
 *  3. `action === 'auto_approve'`：无论规则字段内容如何，高危（`high`）与极高危（`critical`）
 *     操作永远被硬阻断，绝不自动放行。
 */
export function evaluateAutoPolicy(
  rules: readonly AutoPolicyRuleLike[],
  input: AutoPolicyEvalInput,
  options: AutoPolicyEvalOptions = {},
): AutoPolicyEvaluationResult {
  const now = options.now ?? input.now ?? new Date();
  const nonOverridable = checkNonOverridableCommands({
    command: input.command,
    preview: input.preview,
    reason: input.reason,
  });
  const effectiveRiskLevel = nonOverridable.denied
    ? "critical"
    : inferApprovalRiskLevel({
        toolName: input.toolName,
        reason: input.reason,
        preview: input.preview,
        command: input.command,
        explicitRiskLevel: input.riskLevel ?? null,
      });
  const readOnly = isReadOnlyToolCall({
    toolName: input.toolName,
    command: input.command,
    preview: input.preview,
    readOnlyHint: input.readOnly,
  });

  // Invariant 1: NEVER override an upstream hard DENY.
  if (input.hardDenied === true) {
    return {
      decision: "blocked_hard_deny",
      matchedRuleId: null,
      matchedRuleName: null,
      action: null,
      effectiveRiskLevel,
      isReadOnly: readOnly,
      highRiskBlocked: isHighOrCriticalRisk(effectiveRiskLevel),
      blockedByInvariant: "hard_deny",
      nonOverridableCategory: nonOverridable.category,
      reason:
        input.hardDenyReason?.trim() ||
        "Blocked by upstream hard DENY policy; auto-policy cannot override hard denies.",
      trace: [],
    };
  }

  // Invariant 2: NEVER override non-overridable destructive commands.
  if (nonOverridable.denied) {
    const fragmentSuffix = nonOverridable.matchedFragment
      ? ` (fragment: ${nonOverridable.matchedFragment})`
      : "";
    return {
      decision: "blocked_non_overridable_deny",
      matchedRuleId: null,
      matchedRuleName: null,
      action: null,
      effectiveRiskLevel: "critical",
      isReadOnly: false,
      highRiskBlocked: true,
      blockedByInvariant: "non_overridable_command_deny",
      nonOverridableCategory: nonOverridable.category,
      reason: `Blocked by non-overridable destructive command denylist [${nonOverridable.category ?? "destructive"}]: ${nonOverridable.reason ?? "unconditionally denied"}${fragmentSuffix}`,
      trace: [],
    };
  }

  const ordered = sortAutoPolicyRules(rules);
  const activeWindows = toWindowIdSet(input.activeMaintenanceWindowIds);
  const trace: AutoPolicyTraceEntry[] = [];
  let sawHighRiskAutoApproveBlock = false;

  for (const rule of ordered) {
    if (!rule.enabled && !options.ignoreDisabled) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "rule_disabled",
      });
      continue;
    }

    if (rule.breakerTripped && !options.ignoreBreaker) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "breaker_tripped",
      });
      continue;
    }

    if (rule.expiresAt !== null && rule.expiresAt !== undefined) {
      const expiresMs = toEpochMs(rule.expiresAt);
      if (expiresMs > 0 && expiresMs <= now.getTime()) {
        trace.push({
          ruleId: rule.id,
          ruleName: rule.name,
          priority: rule.priority,
          action: rule.action,
          matched: false,
          reason: "rule_expired",
        });
        continue;
      }
    }

    if (!matchesRuleScope(rule, input.projectId, input.employeeId)) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "scope_mismatch",
      });
      continue;
    }

    const conditions = rule.matchConditions;
    if (
      !conditions ||
      !matchesAnyToolPattern(conditions.toolPatterns, input.toolName)
    ) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "tool_pattern_mismatch",
      });
      continue;
    }

    // Invariant 3: Even if a persisted row was somehow tampered, auto_approve
    // NEVER permits high or critical risk operations.
    if (
      rule.action === "auto_approve" &&
      isHighOrCriticalRisk(effectiveRiskLevel)
    ) {
      sawHighRiskAutoApproveBlock = true;
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "high_risk_auto_approve_blocked",
      });
      continue;
    }

    if (conditions.readOnlyOnly && !readOnly) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "mutating_tool_rejected",
      });
      continue;
    }

    if (conditions.requireActiveMaintenanceWindowId) {
      const requiredId = conditions.requireActiveMaintenanceWindowId
        .trim()
        .toLowerCase();
      if (!activeWindows.has(requiredId)) {
        trace.push({
          ruleId: rule.id,
          ruleName: rule.name,
          priority: rule.priority,
          action: rule.action,
          matched: false,
          reason: "maintenance_window_inactive",
        });
        continue;
      }
    }

    // Risk ceiling check (clamped to medium for auto_approve as defense-in-depth).
    const rawRuleMaxRisk = conditions.maxRiskLevel ?? "low";
    const effectiveMaxRisk: ApprovalAutoPolicyRiskLevel =
      rule.action === "auto_approve" && isHighOrCriticalRisk(rawRuleMaxRisk)
        ? "medium"
        : rawRuleMaxRisk;

    if (
      AUTO_POLICY_RISK_RANK[effectiveRiskLevel] >
      AUTO_POLICY_RISK_RANK[effectiveMaxRisk]
    ) {
      trace.push({
        ruleId: rule.id,
        ruleName: rule.name,
        priority: rule.priority,
        action: rule.action,
        matched: false,
        reason: "risk_exceeds_rule_max",
      });
      continue;
    }

    // Guardrail rate caps apply to auto_approve decisions.
    if (rule.action === "auto_approve" && options.rateState) {
      const guardrails =
        rule.guardrails ?? DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS;
      const hourlyUsed =
        options.rateState.hourlyCountByRuleId?.get(rule.id) ?? 0;
      if (hourlyUsed >= guardrails.maxPerHour) {
        trace.push({
          ruleId: rule.id,
          ruleName: rule.name,
          priority: rule.priority,
          action: rule.action,
          matched: false,
          reason: "guardrail_max_per_hour_reached",
        });
        continue;
      }
      const sessionUsed =
        options.rateState.sessionCountByRuleId?.get(rule.id) ?? 0;
      if (sessionUsed >= guardrails.maxPerSession) {
        trace.push({
          ruleId: rule.id,
          ruleName: rule.name,
          priority: rule.priority,
          action: rule.action,
          matched: false,
          reason: "guardrail_max_per_session_reached",
        });
        continue;
      }
    }

    trace.push({
      ruleId: rule.id,
      ruleName: rule.name,
      priority: rule.priority,
      action: rule.action,
      matched: true,
      reason: `matched_rule_${rule.action}`,
    });

    return {
      decision: rule.action,
      matchedRuleId: rule.id,
      matchedRuleName: rule.name,
      action: rule.action,
      effectiveRiskLevel,
      isReadOnly: readOnly,
      highRiskBlocked: false,
      blockedByInvariant: null,
      nonOverridableCategory: null,
      reason: `Matched rule "${rule.name}" (priority=${rule.priority}) -> ${rule.action}.`,
      trace,
    };
  }

  return {
    decision: "manual_approval",
    matchedRuleId: null,
    matchedRuleName: null,
    action: null,
    effectiveRiskLevel,
    isReadOnly: readOnly,
    highRiskBlocked: sawHighRiskAutoApproveBlock,
    blockedByInvariant: sawHighRiskAutoApproveBlock
      ? "high_risk_auto_approve_blocked"
      : null,
    nonOverridableCategory: null,
    reason: sawHighRiskAutoApproveBlock
      ? `High/critical risk (${effectiveRiskLevel}) cannot be auto-approved; falling back to manual approval.`
      : "No auto-policy rule matched; falling back to manual approval.",
    trace,
  };
}

// ─── Historical Replay Simulator Pure Kernel ──────────────────────────────────

export interface HistoricalApprovalRecord {
  approvalId: string;
  approvalKey: string;
  sessionId: string | null;
  toolName: string;
  reason: string | null;
  preview: string | null;
  status: string;
  createdAt: Date | string;
  projectId?: string | null;
  employeeId?: string | null;
  activeMaintenanceWindowIds?: readonly string[];
}

export interface HistoricalReplaySampleMatch {
  approvalId: string;
  approvalKey: string;
  toolName: string;
  inferredRiskLevel: ApprovalAutoPolicyRiskLevel;
  readOnly: boolean;
  historicalStatus: string;
  actionWouldTake: ApprovalAutoPolicyAction;
  createdAt: string;
  reasonExcerpt: string | null;
}

export interface HistoricalReplayResult {
  ruleId: string;
  windowDays: number;
  totalHistorical: number;
  matchedCount: number;
  wouldAutoApproveCount: number;
  highRiskBlockedCount: number;
  sampleMatches: HistoricalReplaySampleMatch[];
}

function toIsoSafe(value: Date | string): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date(0).toISOString();
}

function excerptReason(reason: string | null | undefined): string | null {
  const trimmed = (reason ?? "").trim();
  if (!trimmed) return null;
  return trimmed.length > 160 ? `${trimmed.slice(0, 157)}...` : trimmed;
}

/**
 * 对单条规则执行历史审批回放模拟（无副作用），计算影响半径统计：
 *  - `totalHistorical`：回溯窗口内历史审批单总数；
 *  - `matchedCount`：满足该规则作用域、工具模式、只读要求、维护窗口与风险上限的条数；
 *  - `wouldAutoApproveCount`：其中将被自动放行的条数（高危/极高危与不可覆盖命令绝不计入）；
 *  - `highRiskBlockedCount`：虽在工具模式候选面内但被高危/不可覆盖破坏性命令安全墙拦截的条数；
 *  - `sampleMatches`：最多返回 25 条命中样本供管理员启用前复核。
 */
export function simulateRuleAgainstHistory(
  rule: AutoPolicyRuleLike,
  records: readonly HistoricalApprovalRecord[],
  windowDays: number,
  now: Date = new Date(),
): HistoricalReplayResult {
  let matchedCount = 0;
  let wouldAutoApproveCount = 0;
  let highRiskBlockedCount = 0;
  const sampleMatches: HistoricalReplaySampleMatch[] = [];

  for (const record of records) {
    const recordDate =
      record.createdAt instanceof Date
        ? record.createdAt
        : new Date(record.createdAt);
    const evalTime = Number.isFinite(recordDate.getTime()) ? recordDate : now;

    // 针对候选记录执行单规则模拟（忽略 rule.enabled / breakerTripped 以便启用前预览影响半径）。
    const outcome = evaluateAutoPolicy(
      [rule],
      {
        toolName: record.toolName,
        reason: record.reason,
        preview: record.preview,
        projectId: record.projectId ?? null,
        employeeId: record.employeeId ?? null,
        sessionId: record.sessionId ?? null,
        activeMaintenanceWindowIds: record.activeMaintenanceWindowIds,
        now: evalTime,
      },
      {
        ignoreDisabled: true,
        ignoreBreaker: true,
      },
    );

    if (outcome.decision === "blocked_non_overridable_deny") {
      // 仅当该历史单本来会命中该规则作用域与工具模式时，才计入本规则视角的高危拦截数；
      // 若通配规则覆盖了该工具，管理员就能直观看到安全墙拦下了多少高危指令。
      if (
        matchesRuleScope(rule, record.projectId, record.employeeId) &&
        matchesAnyToolPattern(
          rule.matchConditions?.toolPatterns,
          record.toolName,
        )
      ) {
        highRiskBlockedCount += 1;
      }
      continue;
    }

    if (outcome.highRiskBlocked) {
      highRiskBlockedCount += 1;
      continue;
    }

    if (outcome.matchedRuleId === rule.id && outcome.action !== null) {
      matchedCount += 1;
      if (outcome.action === "auto_approve") {
        wouldAutoApproveCount += 1;
      }
      if (sampleMatches.length < AUTO_POLICY_MAX_SAMPLE_MATCHES) {
        sampleMatches.push({
          approvalId: record.approvalId,
          approvalKey: record.approvalKey,
          toolName: record.toolName,
          inferredRiskLevel: outcome.effectiveRiskLevel,
          readOnly: outcome.isReadOnly,
          historicalStatus: record.status,
          actionWouldTake: outcome.action,
          createdAt: toIsoSafe(record.createdAt),
          reasonExcerpt: excerptReason(record.reason),
        });
      }
    }
  }

  return {
    ruleId: rule.id,
    windowDays,
    totalHistorical: records.length,
    matchedCount,
    wouldAutoApproveCount,
    highRiskBlockedCount,
    sampleMatches,
  };
}
