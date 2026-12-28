/**
 * Approval SLA Escalation Ladder — local frontend domain contract & pure timing helpers.
 *
 * Mirrors the backend `/approval-escalation` module types & DTOs
 * (`apps/admin-api/src/modules/approval-escalation/approval-escalation.types.ts`
 * and `dto/approval-escalation.dto.ts`) so `apps/admin-web/src/api/approvalEscalation.ts`
 * only re-exports types via `export type` and introduces zero web-type-drift violations.
 */

export const APPROVAL_ESCALATION_RISK_LEVELS = [
  'low',
  'medium',
  'high',
  'critical',
] as const;
export type ApprovalEscalationRiskLevel =
  (typeof APPROVAL_ESCALATION_RISK_LEVELS)[number];

export const APPROVAL_ESCALATION_TIER_LEVELS = [1, 2, 3] as const;
export type ApprovalEscalationTierLevel =
  (typeof APPROVAL_ESCALATION_TIER_LEVELS)[number];

export const APPROVAL_ESCALATION_TARGET_TYPES = [
  'user',
  'role',
  'oncall',
  'channel',
] as const;
export type ApprovalEscalationTargetType =
  (typeof APPROVAL_ESCALATION_TARGET_TYPES)[number];

export const APPROVAL_ESCALATION_ACTIONS = [
  'notify',
  'reassign',
  'auto_expire',
] as const;
export type ApprovalEscalationAction =
  (typeof APPROVAL_ESCALATION_ACTIONS)[number];

export const APPROVAL_SLA_STATES = ['ok', 'warning', 'breached'] as const;
export type ApprovalSlaState = (typeof APPROVAL_SLA_STATES)[number];

export const ESCALATION_TIER_MIN_AFTER_MINUTES = 1;
export const ESCALATION_TIER_MAX_AFTER_MINUTES = 10080;
export const ESCALATION_RULE_MIN_PRIORITY = 0;
export const ESCALATION_RULE_MAX_PRIORITY = 10000;
export const ESCALATION_RULE_DEFAULT_PRIORITY = 100;

export const COMMON_ESCALATION_TIMEZONES = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
] as const;

export interface ApprovalEscalationTier {
  tier: ApprovalEscalationTierLevel;
  afterMinutes: number;
  targetType: ApprovalEscalationTargetType;
  targetRef: string;
  action: ApprovalEscalationAction;
}

export interface ApprovalEscalationQuietHours {
  enabled: boolean;
  timezone: string;
  startHour: number;
  endHour: number;
  deferNonCritical: boolean;
}

export interface ApprovalEscalationRule {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  projectId: string | null;
  riskLevels: ApprovalEscalationRiskLevel[];
  toolPattern: string | null;
  tiers: ApprovalEscalationTier[];
  quietHours: ApprovalEscalationQuietHours | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListApprovalEscalationRulesParams {
  enabled?: boolean;
  projectId?: string;
}

export interface PendingSlaQueryParams {
  projectId?: string;
}

export interface ApprovalEscalationRuleListResponse {
  items: ApprovalEscalationRule[];
  total: number;
}

export interface DeleteApprovalEscalationRuleResponse {
  deleted: true;
  id: string;
}

export interface CreateApprovalEscalationRulePayload {
  name: string;
  description?: string | null;
  enabled?: boolean;
  priority?: number;
  projectId?: string | null;
  riskLevels?: ApprovalEscalationRiskLevel[];
  toolPattern?: string | null;
  tiers: ApprovalEscalationTier[];
  quietHours?: ApprovalEscalationQuietHours | null;
}

export type UpdateApprovalEscalationRulePayload =
  Partial<CreateApprovalEscalationRulePayload>;

export interface SimulateApprovalEscalationPayload {
  riskLevel: ApprovalEscalationRiskLevel;
  toolName?: string;
  projectId?: string;
  simulatedAt?: string;
}

export interface ApprovalEscalationTimelineEntry {
  tier: ApprovalEscalationTierLevel;
  afterMinutes: number;
  targetType: ApprovalEscalationTargetType;
  targetRef: string;
  action: ApprovalEscalationAction;
  quietHoursDeferred: boolean;
}

export interface SimulateApprovalEscalationResult {
  matchedRuleId: string | null;
  matchedRuleName: string | null;
  timeline: ApprovalEscalationTimelineEntry[];
}

export interface PendingApprovalSlaItem {
  approvalId: string;
  toolName: string;
  riskLevel: ApprovalEscalationRiskLevel;
  createdAt: string;
  elapsedMinutes: number;
  nextTier: number | null;
  minutesUntilEscalation: number | null;
  slaState: ApprovalSlaState;
}

export interface PendingApprovalSlaResponse {
  items: PendingApprovalSlaItem[];
}

export interface LiveSlaTiming {
  elapsedSeconds: number;
  remainingSeconds: number | null;
  effectiveState: ApprovalSlaState;
  progressPercent: number;
}

/** Return tiers sorted by ascending tier number (L1 -> L2 -> L3). */
export function sortEscalationTiers(
  tiers: readonly ApprovalEscalationTier[],
): ApprovalEscalationTier[] {
  return [...tiers].sort((a, b) => a.tier - b.tier);
}

/** Format an integer hour (0..23) as HH:00. */
export function formatHourLabel(hour: number): string {
  const clamped = Math.max(0, Math.min(23, Math.floor(hour)));
  return `${String(clamped).padStart(2, '0')}:00`;
}

/** Format escalation offset minutes as compact duration (+15m, +1h 30m, +2d). */
export function formatOffsetMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) {
    return `+${safe}m`;
  }
  const days = Math.floor(safe / 1440);
  const remAfterDays = safe % 1440;
  const hours = Math.floor(remAfterDays / 60);
  const mins = remAfterDays % 60;
  if (days > 0) {
    return hours > 0 ? `+${days}d ${hours}h` : `+${days}d`;
  }
  return mins === 0 ? `+${hours}h` : `+${hours}h ${mins}m`;
}

/** Format elapsed or countdown seconds with tabular-friendly zero padding. */
export function formatDurationSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}h ${mm}m ${ss}s`;
  }
  return `${mm}m ${ss}s`;
}

/**
 * Compute live ticking SLA elapsed & countdown values from the last API snapshot
 * plus wall-clock drift in seconds.
 */
export function computeLiveSlaTiming(
  item: PendingApprovalSlaItem,
  driftSeconds: number,
): LiveSlaTiming {
  const safeDrift = Math.max(0, driftSeconds);
  const elapsedSeconds = Math.max(
    0,
    Math.round(item.elapsedMinutes * 60 + safeDrift),
  );

  if (item.minutesUntilEscalation === null) {
    return {
      elapsedSeconds,
      remainingSeconds: null,
      effectiveState: item.slaState,
      progressPercent: item.slaState === 'breached' ? 100 : 0,
    };
  }

  const remainingSeconds = Math.max(
    0,
    Math.round(item.minutesUntilEscalation * 60 - safeDrift),
  );
  const effectiveState: ApprovalSlaState =
    item.slaState === 'breached' ||
    (remainingSeconds <= 0 && item.nextTier !== null)
      ? 'breached'
      : item.slaState;

  const totalWindow = Math.max(1, elapsedSeconds + remainingSeconds);
  const progressPercent =
    effectiveState === 'breached'
      ? 100
      : Math.min(99, Math.max(4, Math.round((elapsedSeconds / totalWindow) * 100)));

  return {
    elapsedSeconds,
    remainingSeconds,
    effectiveState,
    progressPercent,
  };
}
