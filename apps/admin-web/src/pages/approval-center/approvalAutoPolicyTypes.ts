/**
 * Conditional Approval Auto-Policy — frontend domain contract & pure helpers.
 *
 * Mirrors the backend `/approval-auto-policy` module types & DTOs
 * (`apps/admin-api/src/modules/approval-auto-policy/`) so
 * `apps/admin-web/src/api/approvalAutoPolicy.ts` only re-exports types via
 * `export type` and introduces zero web-type-drift violations.
 */

export const APPROVAL_AUTO_POLICY_SCOPE_TYPES = [
  'global',
  'project',
  'employee',
] as const;
export type ApprovalAutoPolicyScopeType =
  (typeof APPROVAL_AUTO_POLICY_SCOPE_TYPES)[number];

export const APPROVAL_AUTO_POLICY_ACTIONS = [
  'auto_approve',
  'require_cosign',
  'escalate_immediately',
] as const;
export type ApprovalAutoPolicyAction =
  (typeof APPROVAL_AUTO_POLICY_ACTIONS)[number];

export const APPROVAL_AUTO_POLICY_RISK_LEVELS = [
  'low',
  'medium',
  'high',
  'critical',
] as const;
export type ApprovalAutoPolicyRiskLevel =
  (typeof APPROVAL_AUTO_POLICY_RISK_LEVELS)[number];

/** Hard security invariant: `auto_approve` only allows `low` or `medium`. */
export const APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS = [
  'low',
  'medium',
] as const;
export type ApprovalAutoApproveMaxRiskLevel =
  (typeof APPROVAL_AUTO_APPROVE_ALLOWED_MAX_RISK_LEVELS)[number];

export const ATOMIC_PERMISSION_PRESET_IDS = [
  'read-only',
  'workspace-standard',
  'elevated-change',
] as const;
export type AtomicPermissionPresetId =
  (typeof ATOMIC_PERMISSION_PRESET_IDS)[number];

export const APPROVAL_INTENSITIES = [
  'relaxed_readonly',
  'balanced_guarded',
  'strict_cosign',
] as const;
export type ApprovalIntensity = (typeof APPROVAL_INTENSITIES)[number];

export const SANDBOX_MODES = [
  'strict_confined',
  'workspace_only',
  'standard',
  'disabled',
] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];

export const SANDBOX_NETWORK_MODES = [
  'none',
  'allowlist',
  'unrestricted',
] as const;
export type SandboxNetworkMode = (typeof SANDBOX_NETWORK_MODES)[number];

export const AUTO_POLICY_MIN_PRIORITY = 0;
export const AUTO_POLICY_MAX_PRIORITY = 10000;
export const AUTO_POLICY_DEFAULT_PRIORITY = 100;
export const AUTO_POLICY_MAX_TOOL_PATTERNS = 50;
export const AUTO_POLICY_MAX_PATTERN_LENGTH = 160;
export const AUTO_POLICY_MIN_REPLAY_WINDOW_DAYS = 1;
export const AUTO_POLICY_MAX_REPLAY_WINDOW_DAYS = 30;
export const AUTO_POLICY_DEFAULT_REPLAY_WINDOW_DAYS = 14;

export const GUARDRAIL_MAX_PER_HOUR_MIN = 1;
export const GUARDRAIL_MAX_PER_HOUR_MAX = 1000;
export const GUARDRAIL_MAX_PER_SESSION_MIN = 1;
export const GUARDRAIL_MAX_PER_SESSION_MAX = 200;
export const GUARDRAIL_TRIP_ERRORS_MIN = 1;
export const GUARDRAIL_TRIP_ERRORS_MAX = 50;

/** Enterprise review baseline used to estimate reviewer time saved during replay. */
export const REVIEWER_MINUTES_PER_APPROVAL = 3;

export interface ApprovalAutoPolicyMatchConditions {
  toolPatterns: string[];
  maxRiskLevel: ApprovalAutoPolicyRiskLevel;
  readOnlyOnly: boolean;
  requireActiveMaintenanceWindowId?: string;
}

export interface ApprovalAutoPolicyGuardrails {
  maxPerHour: number;
  maxPerSession: number;
  tripOnConsecutiveErrors: number;
}

export const DEFAULT_APPROVAL_AUTO_POLICY_GUARDRAILS: Readonly<ApprovalAutoPolicyGuardrails> =
  {
    maxPerHour: 30,
    maxPerSession: 10,
    tripOnConsecutiveErrors: 3,
  };

export interface ApprovalAutoPolicyRule {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  scopeType: ApprovalAutoPolicyScopeType;
  scopeId: string | null;
  matchConditions: ApprovalAutoPolicyMatchConditions;
  action: ApprovalAutoPolicyAction;
  guardrails: ApprovalAutoPolicyGuardrails;
  breakerTripped: boolean;
  breakerTrippedReason: string | null;
  expiresAt: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListApprovalAutoPolicyRulesParams {
  enabled?: boolean;
  scopeType?: ApprovalAutoPolicyScopeType;
  scopeId?: string;
  action?: ApprovalAutoPolicyAction;
  breakerTripped?: boolean;
}

export interface ApprovalAutoPolicyRuleListResponse {
  items: ApprovalAutoPolicyRule[];
  total: number;
}

export interface CreateApprovalAutoPolicyRulePayload {
  name: string;
  description?: string | null;
  enabled?: boolean;
  priority?: number;
  scopeType?: ApprovalAutoPolicyScopeType;
  scopeId?: string | null;
  matchConditions: ApprovalAutoPolicyMatchConditions;
  action?: ApprovalAutoPolicyAction;
  guardrails?: Partial<ApprovalAutoPolicyGuardrails>;
  expiresAt?: string | null;
}

export type UpdateApprovalAutoPolicyRulePayload =
  Partial<CreateApprovalAutoPolicyRulePayload>;

export interface DeleteApprovalAutoPolicyRuleResponse {
  deleted: true;
  id: string;
}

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

export interface AtomicPermissionPresetListResponse {
  items: AtomicPermissionPreset[];
}

export interface SimulateApprovalAutoPolicyPayload {
  windowDays?: number;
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

export interface ReviewerTimeSavedEstimate {
  minutes: number;
  hours: number;
  formatted: string;
}

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidShape(value: string): boolean {
  return UUID_SHAPE_RE.test(value.trim());
}

export function isHighOrCriticalRisk(
  level: ApprovalAutoPolicyRiskLevel | string,
): boolean {
  const normalized = String(level ?? '')
    .trim()
    .toLowerCase();
  return normalized === 'high' || normalized === 'critical';
}

/**
 * Clamp `maxRiskLevel` to satisfy the backend hard invariant:
 * `auto_approve` is strictly forbidden from using `high` or `critical`.
 */
export function clampRiskForAction(
  action: ApprovalAutoPolicyAction,
  maxRiskLevel: ApprovalAutoPolicyRiskLevel,
): ApprovalAutoPolicyRiskLevel {
  if (action === 'auto_approve' && isHighOrCriticalRisk(maxRiskLevel)) {
    return 'medium';
  }
  return maxRiskLevel;
}

/**
 * Parse comma- or newline-separated glob tool patterns into a trimmed,
 * case-insensitively deduplicated array.
 */
export function parseToolPatternsInput(raw: string): string[] {
  const parts = raw.split(/[\n,]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Build a safe-by-default (`enabled: false`) policy create payload from one of
 * the 3 canonical atomic permission presets.
 */
export function buildCreatePayloadFromPreset(
  preset: AtomicPermissionPreset,
  lang: 'zh' | 'en',
  scopeOverride?: {
    scopeType?: ApprovalAutoPolicyScopeType;
    scopeId?: string | null;
  },
): CreateApprovalAutoPolicyRulePayload {
  const scopeType = scopeOverride?.scopeType ?? 'global';
  const scopeId =
    scopeType === 'global' ? null : (scopeOverride?.scopeId ?? null);
  const maxRiskLevel: ApprovalAutoPolicyRiskLevel =
    preset.defaultAction === 'auto_approve'
      ? (preset.maxAutoApproveRiskLevel ?? 'low')
      : 'high';

  return {
    name: lang === 'zh' ? preset.labelZh : preset.label,
    description: preset.description,
    enabled: false,
    priority:
      preset.id === 'read-only'
        ? 50
        : preset.id === 'workspace-standard'
          ? 100
          : 20,
    scopeType,
    scopeId,
    action: preset.defaultAction,
    matchConditions: {
      toolPatterns: [...preset.recommendedToolPatterns],
      maxRiskLevel,
      readOnlyOnly: preset.readOnlyOnly,
    },
    guardrails: {
      ...preset.recommendedGuardrails,
    },
    expiresAt: null,
  };
}

/** Compute rounded percentage (0..100, 1 decimal) of historical approvals auto-approved. */
export function computeAutoApproveSharePercent(
  wouldAutoApproveCount: number,
  totalHistorical: number,
): number {
  if (totalHistorical <= 0 || wouldAutoApproveCount <= 0) return 0;
  const raw = (wouldAutoApproveCount / totalHistorical) * 100;
  return Math.min(100, Math.round(raw * 10) / 10);
}

/**
 * Estimate human reviewer time saved based on auto-approved volume and a
 * conservative per-approval review baseline (default: 3 minutes).
 */
export function estimateReviewerHoursSaved(
  wouldAutoApproveCount: number,
  minutesPerApproval: number = REVIEWER_MINUTES_PER_APPROVAL,
): ReviewerTimeSavedEstimate {
  const safeCount = Math.max(0, Math.floor(wouldAutoApproveCount));
  const safeMinutesPer = Math.max(0, minutesPerApproval);
  const minutes = Math.round(safeCount * safeMinutesPer);
  const hours = Math.round((minutes / 60) * 10) / 10;
  const formatted = minutes >= 60 ? `${hours.toFixed(1)}h` : `${minutes}m`;
  return { minutes, hours, formatted };
}
