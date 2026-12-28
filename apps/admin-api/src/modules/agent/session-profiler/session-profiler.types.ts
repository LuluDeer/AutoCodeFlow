/**
 * Session Execution Flamegraph & Tool-Bottleneck Profiler domain types
 * (Zero DB Migration, strictly read-only, zero raw prompts/secrets).
 */

export const SESSION_PROFILE_SCHEMA_VERSION = "acf-session-profile/v1" as const;
export const SESSION_PROFILE_EXPORT_SCHEMA_VERSION =
  "acf-session-profile-export/v1" as const;

export const SESSION_PROFILER_SPAN_LANES = [
  "llm_turn",
  "tool_call",
  "approval_wait",
  "retry_gap",
] as const;
export type SessionProfilerSpanLane =
  (typeof SESSION_PROFILER_SPAN_LANES)[number];

export const SESSION_PROFILER_SPAN_STATUSES = [
  "ok",
  "error",
  "timeout",
  "denied",
  "awaiting_approval",
  "in_flight",
  "circuit_open",
  "retry",
  "unknown",
] as const;
export type SessionProfilerSpanStatus =
  (typeof SESSION_PROFILER_SPAN_STATUSES)[number];

export const SESSION_PROFILER_HINT_CODES = [
  "high_retry_tool",
  "low_prompt_cache_hit",
  "context_bloat_growth",
  "serial_read_batch_candidate",
  "long_approval_wait",
] as const;
export type SessionProfilerHintCode =
  (typeof SESSION_PROFILER_HINT_CODES)[number];

export const SESSION_PROFILER_HINT_SEVERITIES = [
  "info",
  "warn",
  "critical",
] as const;
export type SessionProfilerHintSeverity =
  (typeof SESSION_PROFILER_HINT_SEVERITIES)[number];

export interface SessionProfilerSessionInput {
  id: string;
  kind: string;
  status: string;
  title?: string | null;
  startedAt?: Date | string | null;
  finishedAt?: Date | string | null;
  createdAt: Date | string;
  updatedAt?: Date | string | null;
  totalSteps?: number | null;
  totalTokensIn?: number | null;
  totalTokensOut?: number | null;
  totalToolCalls?: number | null;
}

export interface SessionProfilerStepInput {
  id: string;
  seq: number;
  role: string;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs?: number | null;
  provider?: string | null;
  model?: string | null;
  costMicroUsd?: number | string | null;
  createdAt: Date | string;
}

export interface SessionProfilerToolCallInput {
  id: string;
  stepId?: string | null;
  toolCallId?: string | null;
  toolName: string;
  tier?: string | null;
  status: string;
  errorMessage?: string | null;
  approvalId?: string | null;
  durationMs?: number | null;
  stateChangedAt?: Date | string | null;
  createdAt: Date | string;
}

export interface SessionProfilerUsageRowInput {
  id: string;
  purpose?: string | null;
  providerId?: string | null;
  model?: string | null;
  status: string;
  tokensIn?: number | string | null;
  tokensOut?: number | string | null;
  cachedTokens?: number | string | null;
  callCount?: number | string | null;
  latencyMs?: number | string | null;
  errorKind?: string | null;
  stepSeq?: number | string | null;
  ttftMs?: number | string | null;
  generationDurationMs?: number | string | null;
  attemptCount?: number | string | null;
  fallbackHops?: number | string | null;
  createdAt: Date | string;
}

export interface SessionProfilerApprovalInput {
  id: string;
  approvalKey?: string | null;
  toolName: string;
  status: string;
  scope?: string | null;
  createdAt: Date | string;
  decidedAt?: Date | string | null;
  consumedAt?: Date | string | null;
}

export interface BuildSessionFlamegraphInput {
  session: SessionProfilerSessionInput;
  steps: readonly SessionProfilerStepInput[];
  toolCalls: readonly SessionProfilerToolCallInput[];
  usageRows: readonly SessionProfilerUsageRowInput[];
  approvals?: readonly SessionProfilerApprovalInput[];
  degradedSources?: readonly string[];
  now?: Date;
}

export interface SessionProfilerSessionMeta {
  sessionId: string;
  kind: string;
  status: string;
  title: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface SessionProfilerSpan {
  spanId: string;
  parentId: string | null;
  lane: SessionProfilerSpanLane;
  label: string;
  stepSeq: number | null;
  toolName?: string;
  status: SessionProfilerSpanStatus;
  offsetMs: number;
  durationMs: number;
  shareOfTotalPct: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  costMicroUsd: number;
  provider?: string | null;
  model?: string | null;
  errorSummary?: string | null;
}

export interface SessionProfilerToolBottleneck {
  toolName: string;
  tier: string;
  callCount: number;
  errorCount: number;
  errorRatePct: number;
  totalMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  shareOfToolTimePct: number;
}

export interface SessionProfilerTokenCurvePoint {
  stepSeq: number;
  tokensIn: number;
  cumulativeTokensIn: number;
  tokensOut: number;
  cumulativeTokensOut: number;
  cacheReadTokens: number;
  cacheHitPct: number;
  costMicroUsd: number;
  cumulativeCostMicroUsd: number;
  provider: string | null;
  model: string | null;
}

export type SessionProfilerHintEvidenceValue = string | number | boolean | null;

export interface SessionProfilerOptimizationHint {
  code: SessionProfilerHintCode;
  severity: SessionProfilerHintSeverity;
  title: string;
  detail: string;
  recommendation: string;
  evidence: Record<string, SessionProfilerHintEvidenceValue>;
}

export interface SessionProfilerSummary {
  totalDurationMs: number;
  llmDurationMs: number;
  toolDurationMs: number;
  approvalWaitMs: number;
  retryGapMs: number;
  spanCount: number;
  llmTurnCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  approvalWaitCount: number;
  retryGapCount: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCacheReadTokens: number;
  overallCacheHitPct: number;
  totalCostMicroUsd: number;
  bottleneckToolName: string | null;
  bottleneckToolSharePct: number;
  usageLedgerAvailable: boolean;
}

export interface SessionProfileCanonicalPayload {
  schemaVersion: typeof SESSION_PROFILE_SCHEMA_VERSION;
  session: SessionProfilerSessionMeta;
  summary: SessionProfilerSummary;
  spans: SessionProfilerSpan[];
  toolBottlenecks: SessionProfilerToolBottleneck[];
  tokenCurve: SessionProfilerTokenCurvePoint[];
  optimizationHints: SessionProfilerOptimizationHint[];
  degradedSources: string[];
}

export interface SessionProfileResult extends SessionProfileCanonicalPayload {
  profileSha256: string;
  generatedAt: string;
}

export interface SessionProfileExportResult {
  schemaVersion: typeof SESSION_PROFILE_EXPORT_SCHEMA_VERSION;
  sessionId: string;
  filename: string;
  profileSha256: string;
  markdownSha256: string;
  markdown: string;
  session: SessionProfilerSessionMeta;
  summary: SessionProfilerSummary;
  toolBottlenecks: SessionProfilerToolBottleneck[];
  tokenCurve: SessionProfilerTokenCurvePoint[];
  optimizationHints: SessionProfilerOptimizationHint[];
  degradedSources: string[];
  exportedAt: string;
}
