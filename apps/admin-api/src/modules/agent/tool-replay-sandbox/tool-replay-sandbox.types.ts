import type { NonOverridableDenyCategory } from "../boundary/non-overridable-denylist.util";
import type { ApprovalAutoPolicyRiskLevel } from "../../approval-auto-policy/entities/approval-auto-policy-rule.entity";
import type { AutoPolicyRuleLike } from "../../approval-auto-policy/evaluator.util";
import type { PermissionRuleLike } from "../../permission-rules/matcher.util";

export const TOOL_SANDBOX_MAX_TOOL_NAME_LENGTH = 160;
export const TOOL_SANDBOX_MAX_COMMAND_LENGTH = 16_384;
export const TOOL_SANDBOX_MAX_ARGS_BYTES = 65_536; // 64 KiB
export const TOOL_SANDBOX_MAX_BATCH_SIZE = 20;
export const TOOL_SANDBOX_MAX_SCOPE_ID_LENGTH = 128;
export const TOOL_SANDBOX_MAX_ENV_LENGTH = 64;
export const TOOL_SANDBOX_MAX_POLICY_RULES_LOADED = 500;
export const TOOL_SANDBOX_MAX_PREVIEW_STRING_LENGTH = 512;
export const TOOL_SANDBOX_MAX_PREVIEW_NODES = 500;
export const TOOL_SANDBOX_MAX_AUDIT_SUMMARY_LENGTH = 300;

export const TOOL_SANDBOX_RISK_TIERS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type ToolSandboxRiskTier = ApprovalAutoPolicyRiskLevel;

export const TOOL_SANDBOX_SHELL_VERDICTS = [
  "read_only",
  "mutating_or_unknown",
  "hard_denied",
] as const;
export type ToolSandboxShellVerdict =
  (typeof TOOL_SANDBOX_SHELL_VERDICTS)[number];

export const TOOL_SANDBOX_FINAL_VERDICTS = [
  "allow",
  "auto_approve",
  "require_approval",
  "deny",
] as const;
export type ToolSandboxFinalVerdict =
  (typeof TOOL_SANDBOX_FINAL_VERDICTS)[number];

export const TOOL_SANDBOX_VERDICT_SOURCES = [
  "hygiene_reject",
  "hard_denied",
  "permission_deny",
  "high_risk_require_approval",
  "secret_leak_require_approval",
  "auto_approve",
  "auto_policy_escalate",
  "permission_ask",
  "permission_allow",
  "default_read_only_allow",
  "default_require_approval",
] as const;
export type ToolSandboxVerdictSource =
  (typeof TOOL_SANDBOX_VERDICT_SOURCES)[number];

export const TOOL_SANDBOX_SECRET_LEAK_KINDS = [
  "pem_private_key",
  "bearer_token",
  "basic_auth",
  "connection_uri",
  "jwt",
  "key_prefix",
  "secret_assignment",
  "high_entropy_token",
  "sensitive_field",
] as const;
export type ToolSandboxSecretLeakKind =
  (typeof TOOL_SANDBOX_SECRET_LEAK_KINDS)[number];

export const TOOL_SANDBOX_HYGIENE_ISSUE_CODES = [
  "prototype_pollution_key",
  "oversized_payload",
  "null_byte_detected",
  "invalid_args_structure",
  "secret_leak_detected",
] as const;
export type ToolSandboxHygieneIssueCode =
  (typeof TOOL_SANDBOX_HYGIENE_ISSUE_CODES)[number];

/** Shell/command execution tool names routed through Layer 2 deep shell classifier. */
export const TOOL_SANDBOX_SHELL_TOOL_NAMES: ReadonlySet<string> = new Set([
  "run_shell",
  "bash",
  "exec_command",
  "local_shell",
  "shell",
  "sh",
  "zsh",
  "terminal",
  "execute_command",
  "shell_exec",
  "run_command",
]);

export interface ToolSandboxPreflightInput {
  toolName: string;
  args?: Record<string, unknown>;
  command?: string;
  riskTier?: ToolSandboxRiskTier;
  projectId?: string;
  employeeId?: string;
  environment?: string;
}

export interface ToolSandboxSecretLeakFinding {
  path: string;
  kind: ToolSandboxSecretLeakKind;
  redactedPreview: string;
  severity: "high" | "medium";
}

export interface ToolSandboxHygieneIssue {
  code: ToolSandboxHygieneIssueCode;
  severity: "error" | "warning";
  path: string;
  message: string;
}

export interface ToolSandboxHygieneLayer {
  passed: boolean;
  blocked: boolean;
  payloadBytes: number;
  maxPayloadBytes: number;
  prototypeKeysFound: string[];
  nullBytePaths: string[];
  oversized: boolean;
  secretLeakCount: number;
  secretLeakFindings: ToolSandboxSecretLeakFinding[];
  issues: ToolSandboxHygieneIssue[];
}

export interface ToolSandboxShellSegment {
  raw: string;
  command: string;
  verdict: ToolSandboxShellVerdict;
  reason: string;
}

export interface ToolSandboxShellLayer {
  applicable: boolean;
  commandRedacted: string | null;
  verdict: ToolSandboxShellVerdict | null;
  hardDenyCategory?: NonOverridableDenyCategory;
  segments: ToolSandboxShellSegment[];
  summary: string;
}

export interface ToolSandboxMatchedRule {
  source: "system_denylist" | "permission_rule" | "approval_auto_policy";
  ruleId: string;
  ruleName: string;
  scope: "system" | "global" | "project" | "employee";
  priority: number;
  effect: string;
  winning: boolean;
  reason: string;
}

export interface ToolSandboxGovernanceLayer {
  finalVerdict: ToolSandboxFinalVerdict;
  verdictSource: ToolSandboxVerdictSource;
  effectiveRiskTier: ToolSandboxRiskTier;
  isReadOnly: boolean;
  matchedRules: ToolSandboxMatchedRule[];
  decisionTrace: string[];
  evaluatedRuleCounts: {
    permissionRules: number;
    approvalAutoPolicies: number;
  };
  degradedSources: string[];
}

export interface ToolSandboxRedactedPreviewLayer {
  toolName: string;
  command: string | null;
  args: Record<string, unknown>;
  auditSummary: string;
  redactedFieldPaths: string[];
  truncated: boolean;
}

export interface ToolSandboxPreflightResult {
  executed: false;
  dryRunOnly: true;
  evaluatedAt: string;
  toolName: string;
  environment: string | null;
  projectId: string | null;
  employeeId: string | null;
  hygiene: ToolSandboxHygieneLayer;
  shellClassification: ToolSandboxShellLayer;
  governance: ToolSandboxGovernanceLayer;
  redactedPreview: ToolSandboxRedactedPreviewLayer;
}

export interface ToolSandboxPreflightBatchResult {
  executed: false;
  dryRunOnly: true;
  evaluatedAt: string;
  totalCount: number;
  allowedCount: number;
  autoApprovedCount: number;
  approvalRequiredCount: number;
  blockedCount: number;
  secretLeakCount: number;
  callsWithSecretLeaksCount: number;
  results: ToolSandboxPreflightResult[];
}

export interface ToolSandboxPolicySnapshot {
  permissionRules: readonly PermissionRuleLike[];
  autoPolicies: readonly AutoPolicyRuleLike[];
  degradedSources: readonly string[];
}
