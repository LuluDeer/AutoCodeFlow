/**
 * Wave 56 工作台「上下文预算与固定项抽屉」（BE-7）与
 * 「工具调用预检沙箱弹窗」（BE-10）共享契约类型与纯函数工具。
 *
 * 所有接口与联合类型集中定义于此，供 `src/api/contextPinsSandbox.ts`
 * 通过 `export type { ... }` 重导出，确保 `check-web-type-drift` 零漂移。
 */

/* ── BE-7: Context Budget Breakdown, Multi-Window Pack Preview & Pinned Context ── */

export const CONTEXT_WINDOW_PRESETS = [32_000, 64_000, 128_000, 200_000] as const;
export type ContextWindowPresetTokens = (typeof CONTEXT_WINDOW_PRESETS)[number];

export const CONTEXT_LAYER_KEYS = [
  'systemPrompt',
  'workspaceRules',
  'toolSchemas',
  'pinnedContext',
  'kbRag',
  'conversationHistory',
  'toolOutputs',
  'reservedOutput',
] as const;
export type ContextLayerKey = (typeof CONTEXT_LAYER_KEYS)[number];
export type PackableContextLayerKey = Exclude<ContextLayerKey, 'reservedOutput'>;

export const PINNED_CONTEXT_KINDS = ['file', 'fact', 'step', 'url', 'rule'] as const;
export type PinnedContextKind = (typeof PINNED_CONTEXT_KINDS)[number];

export const PINNED_CONTEXT_PRIORITIES = ['critical', 'high', 'normal'] as const;
export type PinnedContextPriority = (typeof PINNED_CONTEXT_PRIORITIES)[number];

export const CONTEXT_PACK_TIERS = [
  'pinned',
  'system',
  'recent_turns',
  'kb_rag',
  'old_tool_outputs',
] as const;
export type ContextPackTier = (typeof CONTEXT_PACK_TIERS)[number];

export const PACK_ITEM_STATUSES = ['survive', 'truncated', 'evicted'] as const;
export type PackItemStatus = (typeof PACK_ITEM_STATUSES)[number];

export const CONTEXT_PINS_MAX_ITEMS = 20;
export const CONTEXT_PIN_ID_MAX_CHARS = 128;
export const CONTEXT_PIN_LABEL_MAX_CHARS = 200;
export const CONTEXT_PIN_CONTENT_MAX_CHARS = 8_000;
export const RESERVED_OUTPUT_TOKENS_MIN = 256;
export const RESERVED_OUTPUT_TOKENS_MAX = 65_536;
export const RESERVED_OUTPUT_TOKENS_DEFAULT = 4_096;

export interface PinnedContextItemInputDto {
  id: string;
  kind: PinnedContextKind;
  label: string;
  content: string;
  priority: PinnedContextPriority;
}

export interface UpdateContextPinsDto {
  items: PinnedContextItemInputDto[];
  reservedOutputTokens?: number;
}

export interface PackPreviewItemInputDto {
  id: string;
  label: string;
  layer: PackableContextLayerKey;
  tier: ContextPackTier;
  estimatedTokens: number;
  priority?: PinnedContextPriority;
  pinnedKind?: PinnedContextKind;
  truncatable?: boolean;
}

export interface PackPreviewDto {
  sessionId?: string;
  items?: PackPreviewItemInputDto[];
  pinsOverride?: PinnedContextItemInputDto[];
  targetWindows?: number[];
  reservedOutputTokens?: number;
}

export interface PinnedContextItem {
  id: string;
  kind: PinnedContextKind;
  label: string;
  content: string;
  priority: PinnedContextPriority;
  estimatedTokens: number;
  updatedAt?: string;
}

export interface SessionTokenBreakdown {
  systemPrompt: number;
  workspaceRules: number;
  toolSchemas: number;
  pinnedContext: number;
  kbRag: number;
  conversationHistory: number;
  toolOutputs: number;
  reservedOutput: number;
  totalEstimatedTokens: number;
}

export interface ContextPackItemDecision {
  id: string;
  label: string;
  layer: PackableContextLayerKey;
  tier: ContextPackTier;
  priority?: PinnedContextPriority;
  pinnedKind?: PinnedContextKind;
  estimatedTokens: number;
  allocatedTokens: number;
  truncatedTokens: number;
  status: PackItemStatus;
  evictionReason: string | null;
}

export interface ContextPackingWindowResult {
  targetWindowTokens: number;
  reservedOutputTokens: number;
  availableBudgetTokens: number;
  requestedTokens: number;
  packedTokens: number;
  totalUsedTokens: number;
  headroomTokens: number;
  utilizationPct: number;
  fitsCompletely: boolean;
  surviveCount: number;
  truncatedCount: number;
  evictedCount: number;
  pinnedSurviveCount: number;
  pinnedTotalCount: number;
  evictedTokens: number;
  items: ContextPackItemDecision[];
}

export interface SessionBreakdownResponseDto {
  sessionId: string;
  sessionKind: string;
  stepCount: number;
  maxPinnedItems: number;
  maxPinnedContentChars: number;
  pinnedItems: PinnedContextItem[];
  breakdown: SessionTokenBreakdown;
  windows: ContextPackingWindowResult[];
  recommendedMinWindowTokens: number | null;
}

export interface UpdateContextPinsResponseDto extends SessionBreakdownResponseDto {
  updatedAt: string;
}

export type PackPreviewSource = 'session' | 'inline' | 'hybrid';

export interface PackPreviewResponseDto {
  source: PackPreviewSource;
  sessionId: string | null;
  reservedOutputTokens: number;
  targetWindows: number[];
  breakdown: SessionTokenBreakdown;
  windows: ContextPackingWindowResult[];
  recommendedMinWindowTokens: number | null;
}

export interface ContextLayerShareItem {
  key: ContextLayerKey;
  tokens: number;
  pct: number;
}

export interface ContextBudgetAndPinsDrawerProps {
  open: boolean;
  sessionId: string | null | undefined;
  onClose: () => void;
  sessionTitle?: string | null;
  onPinsSaved?: (response: UpdateContextPinsResponseDto) => void;
}

/* ── BE-10: Interactive Tool-Call Preflight Sandbox ── */

export const TOOL_SANDBOX_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;
export type ToolSandboxEnvironment = (typeof TOOL_SANDBOX_ENVIRONMENTS)[number];

export const TOOL_SANDBOX_RISK_TIERS = ['low', 'medium', 'high', 'critical'] as const;
export type ToolSandboxRiskTier = (typeof TOOL_SANDBOX_RISK_TIERS)[number];

export const TOOL_SANDBOX_SHELL_VERDICTS = [
  'read_only',
  'mutating_or_unknown',
  'hard_denied',
] as const;
export type ToolSandboxShellVerdict = (typeof TOOL_SANDBOX_SHELL_VERDICTS)[number];

export const TOOL_SANDBOX_FINAL_VERDICTS = [
  'allow',
  'auto_approve',
  'require_approval',
  'deny',
] as const;
export type ToolSandboxFinalVerdict = (typeof TOOL_SANDBOX_FINAL_VERDICTS)[number];

export type ToolSandboxVerdictSource =
  | 'hygiene_reject'
  | 'hard_denied'
  | 'permission_deny'
  | 'high_risk_require_approval'
  | 'secret_leak_require_approval'
  | 'auto_approve'
  | 'auto_policy_escalate'
  | 'permission_ask'
  | 'permission_allow'
  | 'default_read_only_allow'
  | 'default_require_approval';

export type ToolSandboxSecretLeakKind =
  | 'pem_private_key'
  | 'bearer_token'
  | 'basic_auth'
  | 'connection_uri'
  | 'jwt'
  | 'key_prefix'
  | 'secret_assignment'
  | 'high_entropy_token'
  | 'sensitive_field';

export type ToolSandboxHygieneIssueCode =
  | 'prototype_pollution_key'
  | 'oversized_payload'
  | 'null_byte_detected'
  | 'invalid_args_structure'
  | 'secret_leak_detected';

export const TOOL_SANDBOX_SHELL_TOOL_NAMES = [
  'run_shell',
  'bash',
  'exec_command',
  'local_shell',
  'shell',
  'sh',
  'zsh',
  'terminal',
  'execute_command',
  'shell_exec',
  'run_command',
] as const;

export const TOOL_SANDBOX_MAX_TOOL_NAME_CHARS = 160;
export const TOOL_SANDBOX_MAX_COMMAND_CHARS = 16_384;
export const TOOL_SANDBOX_MAX_PAYLOAD_BYTES = 65_536;
export const TOOL_SANDBOX_MAX_BATCH_CALLS = 20;

export interface PreflightToolCallRequest {
  toolName: string;
  args?: Record<string, unknown>;
  command?: string;
  riskTier?: ToolSandboxRiskTier;
  projectId?: string;
  employeeId?: string;
  environment?: string;
}

export interface PreflightToolCallBatchRequest {
  calls: PreflightToolCallRequest[];
}

export interface ToolSandboxSecretLeakFinding {
  path: string;
  kind: ToolSandboxSecretLeakKind;
  redactedPreview: string;
  severity: 'high' | 'medium';
}

export interface ToolSandboxHygieneIssue {
  code: ToolSandboxHygieneIssueCode;
  severity: 'error' | 'warning';
  path: string;
  message: string;
}

export interface ToolSandboxHygieneReport {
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

export interface ToolSandboxShellClassification {
  applicable: boolean;
  commandRedacted: string | null;
  verdict: ToolSandboxShellVerdict | null;
  hardDenyCategory?: string;
  segments: ToolSandboxShellSegment[];
  summary: string;
}

export interface ToolSandboxMatchedRule {
  source: 'system_denylist' | 'permission_rule' | 'approval_auto_policy';
  ruleId: string;
  ruleName: string;
  scope: 'system' | 'global' | 'project' | 'employee';
  priority: number;
  effect: string;
  winning: boolean;
  reason: string;
}

export interface ToolSandboxGovernanceReport {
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

export interface ToolSandboxRedactedPreview {
  toolName: string;
  command: string | null;
  args: Record<string, unknown>;
  auditSummary: string;
  redactedFieldPaths: string[];
  truncated: boolean;
}

export interface ToolSandboxPreflightResponse {
  executed: false;
  dryRunOnly: true;
  evaluatedAt: string;
  toolName: string;
  environment: string | null;
  projectId: string | null;
  employeeId: string | null;
  hygiene: ToolSandboxHygieneReport;
  shellClassification: ToolSandboxShellClassification;
  governance: ToolSandboxGovernanceReport;
  redactedPreview: ToolSandboxRedactedPreview;
}

export interface ToolSandboxPreflightBatchResponse {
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
  results: ToolSandboxPreflightResponse[];
}

export interface ToolPreflightSandboxModalProps {
  open: boolean;
  onClose: () => void;
  defaultProjectId?: string | null;
  defaultEmployeeId?: string | null;
  defaultToolName?: string | null;
}

/* ── Pure Helpers ── */

export function formatWindowLabel(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}M`;
  }
  if (tokens >= 1_000 && tokens % 1_000 === 0) {
    return `${tokens / 1_000}k`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}k`;
  }
  return String(Math.round(tokens));
}

export function computeLayerShares(
  breakdown: SessionTokenBreakdown | null | undefined,
): ContextLayerShareItem[] {
  if (!breakdown) {
    return CONTEXT_LAYER_KEYS.map((key) => ({ key, tokens: 0, pct: 0 }));
  }
  const sum = CONTEXT_LAYER_KEYS.reduce((acc, key) => {
    const value = breakdown[key];
    return acc + (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  }, 0);
  const denom =
    breakdown.totalEstimatedTokens > 0
      ? Math.max(breakdown.totalEstimatedTokens, sum)
      : sum;
  return CONTEXT_LAYER_KEYS.map((key) => {
    const raw = breakdown[key];
    const tokens = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
    const pct = denom > 0 ? Math.round((tokens / denom) * 1000) / 10 : 0;
    return { key, tokens, pct };
  });
}

export function estimatePinTokens(label: string, content: string): number {
  const combined = `${label.trim()} ${content.trim()}`.trim();
  if (!combined) return 0;
  let cjkCount = 0;
  for (let i = 0; i < combined.length; i += 1) {
    if (combined.charCodeAt(i) > 0x2e80) cjkCount += 1;
  }
  const asciiCount = combined.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.75 + asciiCount / 4));
}

const SHELL_TOOL_NAME_SET = new Set<string>(TOOL_SANDBOX_SHELL_TOOL_NAMES);

export function isShellLikeToolName(toolName: string): boolean {
  return SHELL_TOOL_NAME_SET.has(toolName.trim().toLowerCase());
}
