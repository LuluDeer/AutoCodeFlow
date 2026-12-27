/**
 * Types and helpers for the Capability Gap Radar & Craft-to-Skill Promotion Panel.
 *
 * Mirrors `apps/admin-api/src/modules/capability-gap-radar/gap-radar.types.ts` and `dto/gap-radar.dto.ts`.
 * Kept outside `src/api/` so `src/api/capabilityGapRadar.ts` only uses
 * `export type` re-exports and introduces zero `check-web-type-drift` entries.
 */

export const GAP_RADAR_WINDOWS = ['7d', '14d', '30d'] as const;
export type GapRadarWindow = (typeof GAP_RADAR_WINDOWS)[number];

export const GAP_SEVERITIES = ['p0', 'p1', 'p2'] as const;
export type GapSeverity = (typeof GAP_SEVERITIES)[number];

export const GAP_CATEGORIES = [
  'tool_friction',
  'approval_friction',
  'error_bottleneck',
  'latency_bottleneck',
] as const;
export type GapCategory = (typeof GAP_CATEGORIES)[number];

export const GAP_RECOMMENDATION_ACTIONS = [
  'bind_catalog_capability',
  'tighten_permission_rule',
  'fix_tool_schema',
  'optimize_tool_latency',
  'review_approval_policy',
] as const;
export type GapRecommendationAction = (typeof GAP_RECOMMENDATION_ACTIONS)[number];

export type PromoteMemoryTargetKind = 'sop_draft';

export interface GapRecommendation {
  action: GapRecommendationAction;
  summary: string;
  suggestedCapabilityKey: string | null;
  suggestedCapabilityKind: string | null;
}

export interface CapabilityGapItem {
  id: string;
  category: GapCategory;
  toolName: string;
  severity: GapSeverity;
  count: number;
  totalCalls: number;
  failRate: number | null;
  p95Ms: number | null;
  deniedCount: number;
  failedCount: number;
  approvalDeniedCount: number;
  approvalExpiredCount: number;
  sampleError: string | null;
  recommendation: GapRecommendation;
  lastSeenAt: string | null;
}

export interface MemoryPromotionCandidate {
  memoryId: string;
  scope: string;
  kind: string;
  outcome: string | null;
  importance: number;
  accessCount: number;
  vitality: number;
  confidenceScore: number;
  excerpt: string;
  suggestedTitle: string;
  tags: string[];
  updatedAt: string;
}

export interface CapabilityGapRadarSignalHealth {
  toolCallsAvailable: boolean;
  approvalsAvailable: boolean;
  memoriesAvailable: boolean;
  capabilitiesAvailable: boolean;
}

export interface CapabilityGapRadarReport {
  employeeId: string;
  employeeName: string | null;
  windowDays: number;
  healthScore: number;
  gapCount: number;
  p0Count: number;
  p1Count: number;
  p2Count: number;
  gaps: CapabilityGapItem[];
  promotionCandidates: MemoryPromotionCandidate[];
  signals: CapabilityGapRadarSignalHealth;
  generatedAt: string;
}

export interface PromoteMemoryPayload {
  memoryId: string;
  targetKind: PromoteMemoryTargetKind;
  title?: string;
  dryRun?: boolean;
}

export interface PromoteMemoryFrontMatter {
  sourceMemoryId: string;
  promotedFromEmployeeId: string;
  capabilities: string[];
  acceptance: unknown[];
  constraints: {
    maxDurationSec: number;
  };
}

export interface PromoteMemoryResult {
  employeeId: string;
  memoryId: string;
  targetKind: PromoteMemoryTargetKind;
  dryRun: boolean;
  created: boolean;
  sopId: string | null;
  slug: string;
  title: string;
  status: 'draft';
  frontMatter: PromoteMemoryFrontMatter;
  markdown: string;
  audited: boolean;
  generatedAt: string;
}

export interface CapabilityGapRadarPanelProps {
  employeeId: string;
  canManage?: boolean;
  onSopCreated?: (result: PromoteMemoryResult) => void;
}

export function windowToDays(window: GapRadarWindow): number {
  if (window === '7d') return 7;
  if (window === '30d') return 30;
  return 14;
}

export function clampHealthScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(100, Math.max(0, Math.round(score)));
}

export function healthScoreTone(score: number): 'success' | 'warning' | 'danger' {
  const clamped = clampHealthScore(score);
  if (clamped >= 80) return 'success';
  if (clamped >= 55) return 'warning';
  return 'danger';
}

export function formatConfidencePct(score: number): string {
  if (!Number.isFinite(score)) return '0%';
  const pct = score <= 1 ? score * 100 : score;
  return `${Math.min(100, Math.max(0, Math.round(pct)))}%`;
}

export function formatFailRatePct(rate: number | null): string | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  const pct = rate <= 1 ? rate * 100 : rate;
  return `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`;
}
