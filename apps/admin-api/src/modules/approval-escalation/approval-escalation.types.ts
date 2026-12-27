/**
 * 审批 SLA 分级升级与自动催办引擎的领域常量与结构化类型。
 */

export const APPROVAL_ESCALATION_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type ApprovalEscalationRiskLevel =
  (typeof APPROVAL_ESCALATION_RISK_LEVELS)[number];

export const APPROVAL_ESCALATION_TIER_LEVELS = [1, 2, 3] as const;
export type ApprovalEscalationTierLevel =
  (typeof APPROVAL_ESCALATION_TIER_LEVELS)[number];

export const APPROVAL_ESCALATION_TARGET_TYPES = [
  "user",
  "role",
  "oncall",
  "channel",
] as const;
export type ApprovalEscalationTargetType =
  (typeof APPROVAL_ESCALATION_TARGET_TYPES)[number];

export const APPROVAL_ESCALATION_ACTIONS = [
  "notify",
  "reassign",
  "auto_expire",
] as const;
export type ApprovalEscalationAction =
  (typeof APPROVAL_ESCALATION_ACTIONS)[number];

export const APPROVAL_SLA_STATES = ["ok", "warning", "breached"] as const;
export type ApprovalSlaState = (typeof APPROVAL_SLA_STATES)[number];

export const APPROVAL_ESCALATION_AUDIT_ACTIONS = {
  CREATE: "approval_escalation.create",
  UPDATE: "approval_escalation.update",
  DELETE: "approval_escalation.delete",
} as const;

export const APPROVAL_ESCALATION_AUDIT_RESOURCE = "approval_escalation_rule";

export const ESCALATION_TIER_MIN_AFTER_MINUTES = 1;
export const ESCALATION_TIER_MAX_AFTER_MINUTES = 10080; // 7 days
export const ESCALATION_RULE_MIN_PRIORITY = 0;
export const ESCALATION_RULE_MAX_PRIORITY = 10000;
export const ESCALATION_RULE_DEFAULT_PRIORITY = 100;
export const ESCALATION_SLA_WARNING_RATIO = 0.75;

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

export interface ApprovalEscalationRuleMatchInput {
  riskLevel: string;
  toolName?: string | null;
  projectId?: string | null;
}

export interface ApprovalEscalationTimelineEntry {
  tier: ApprovalEscalationTierLevel;
  afterMinutes: number;
  targetType: ApprovalEscalationTargetType;
  targetRef: string;
  action: ApprovalEscalationAction;
  quietHoursDeferred: boolean;
}

export interface PendingApprovalRow {
  approvalId: string;
  toolName: string;
  reason?: string | null;
  preview?: string | null;
  createdAt: Date | string;
  projectId?: string | null;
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
