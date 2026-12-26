/**
 * Unified Blast-Radius Change Impact Simulator — Shared Types.
 *
 * Mirrors `apps/admin-api/src/modules/change-impact/change-impact.types.ts` and
 * `dto/change-impact.dto.ts`. Kept outside `src/api/*.ts` and re-exported via
 * `export type` from `src/api/changeImpact.ts` to keep `check-web-type-drift` clean.
 */

export const CHANGE_IMPACT_TARGET_KINDS = [
  'executor',
  'mcp_server',
  'ai_provider',
  'kb_doc',
  'employee',
  'sop',
] as const;

export type ChangeImpactTargetKind =
  (typeof CHANGE_IMPACT_TARGET_KINDS)[number];

export const CHANGE_IMPACT_PROPOSED_ACTIONS = [
  'disable',
  'delete',
  'deprecate',
  'maintenance',
] as const;

export type ChangeImpactProposedAction =
  (typeof CHANGE_IMPACT_PROPOSED_ACTIONS)[number];

export const CHANGE_IMPACT_RISK_LEVELS = [
  'safe',
  'low',
  'medium',
  'high',
  'critical',
] as const;

export type ChangeImpactRiskLevel = (typeof CHANGE_IMPACT_RISK_LEVELS)[number];

export const CHANGE_IMPACT_SEVERITIES = [
  'info',
  'low',
  'medium',
  'high',
  'critical',
] as const;

export type ChangeImpactSeverity = (typeof CHANGE_IMPACT_SEVERITIES)[number];

export type ChangeImpactRemediationPriority = 'p0' | 'p1' | 'p2';

export type ChangeImpactGroupKey =
  | 'tasks'
  | 'orchestrationGraphs'
  | 'inboundTriggers'
  | 'sopAssignments'
  | 'sessionFolders'
  | 'employeeVersions'
  | 'employeeGrants'
  | 'agentSessions'
  | 'sops'
  | 'aiRoutes'
  | 'llmGatewayAliases'
  | 'llmGatewayRoutingVariants'
  | 'llmGatewayKeyPolicies'
  | 'modelPresets'
  | 'sessionModelPreferences'
  | 'kbShareLinks'
  | 'dutyCharters'
  | 'employeeTriggers'
  | 'channelRoutes'
  | 'employeeDelegations'
  | 'subordinateEmployees';

export interface SimulateChangeImpactPayload {
  targetKind: ChangeImpactTargetKind;
  targetId: string;
  proposedAction: ChangeImpactProposedAction;
}

export interface ChangeImpactTargetInfo {
  kind: ChangeImpactTargetKind;
  id: string;
  name: string;
  status: string | null;
  route: string;
  metadata?: Record<string, unknown>;
}

export interface ChangeImpactAffectedItem {
  id: string;
  name: string;
  assetType: ChangeImpactGroupKey;
  status: string | null;
  severity: ChangeImpactSeverity;
  isSpof: boolean;
  reason: string;
  route: string;
  estimatedDailyRuns: number;
  metadata?: Record<string, unknown>;
}

export interface ChangeImpactAffectedGroup {
  groupKey: ChangeImpactGroupKey;
  label: string;
  count: number;
  criticalCount: number;
  spofCount: number;
  estimatedDailyRunsImpacted: number;
  truncated: boolean;
  items: ChangeImpactAffectedItem[];
}

export interface ChangeImpactSummary {
  totalAffectedAssets: number;
  criticalCount: number;
  spofCount: number;
  estimatedDailyRunsImpacted: number;
}

export interface ChangeImpactRemediationStep {
  order: number;
  priority: ChangeImpactRemediationPriority;
  code: string;
  title: string;
  detail: string;
  route?: string;
}

export interface ChangeImpactDegradedSource {
  source: string;
  reason: string;
}

export interface ChangeImpactSimulationResult {
  simulatedAt: string;
  target: ChangeImpactTargetInfo;
  proposedAction: ChangeImpactProposedAction;
  blastRadiusScore: number;
  riskLevel: ChangeImpactRiskLevel;
  summary: ChangeImpactSummary;
  affectedGroups: ChangeImpactAffectedGroup[];
  remediationChecklist: ChangeImpactRemediationStep[];
  degradedSources: ChangeImpactDegradedSource[];
}

export interface ChangeImpactTargetKindCatalogItem {
  kind: ChangeImpactTargetKind;
  label: string;
  description: string;
  idHint: string;
  inspectedSources: readonly string[];
}

export interface ChangeImpactActionCatalogItem {
  action: ChangeImpactProposedAction;
  label: string;
  description: string;
  severityWeight: number;
}

export interface ChangeImpactTargetsCatalog {
  targetKinds: readonly ChangeImpactTargetKindCatalogItem[];
  proposedActions: readonly ChangeImpactActionCatalogItem[];
}

export interface TargetQuickPickOption {
  value: string;
  label: string;
  subtitle?: string;
  status?: string | null;
}
