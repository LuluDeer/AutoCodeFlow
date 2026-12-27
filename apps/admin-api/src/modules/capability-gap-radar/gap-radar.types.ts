import { AppError } from "../../common/errors/app-error";
import { ERROR_CATALOG, type ErrorCode } from "../../common/errors/error-codes";
import type { ErrorCodeDef } from "../../common/errors/error-code-def";

/**
 * Employee Capability / Skill Gap Radar & Craft-to-Skill Promotion domain types,
 * constants, and self-registering error definitions.
 */

export const GAP_RADAR_DEFAULT_WINDOW_DAYS = 14;
export const GAP_RADAR_MIN_WINDOW_DAYS = 1;
export const GAP_RADAR_MAX_WINDOW_DAYS = 90;

export const GAP_RADAR_HIGH_LATENCY_P95_MS = 10_000;
export const GAP_RADAR_HIGH_FAIL_RATE = 0.35;
export const GAP_RADAR_MIN_FAIL_RATE_SAMPLE = 2;

export const GAP_RADAR_PROMOTE_TITLE_MAX_LENGTH = 160;
export const GAP_RADAR_MAX_GAPS = 50;
export const GAP_RADAR_MAX_CANDIDATES = 20;
export const GAP_RADAR_SAMPLE_ERROR_MAX_LENGTH = 240;
export const GAP_RADAR_EXCERPT_MAX_LENGTH = 280;

export const GAP_RADAR_AUDIT_ACTION_PROMOTE =
  "capability_gap_radar.promote_memory";

export const GAP_SEVERITIES = ["p0", "p1", "p2"] as const;
export type GapSeverity = (typeof GAP_SEVERITIES)[number];

export const GAP_CATEGORIES = [
  "tool_friction",
  "approval_friction",
  "error_bottleneck",
  "latency_bottleneck",
] as const;
export type GapCategory = (typeof GAP_CATEGORIES)[number];

export const GAP_RECOMMENDATION_ACTIONS = [
  "bind_catalog_capability",
  "tighten_permission_rule",
  "fix_tool_schema",
  "optimize_tool_latency",
  "review_approval_policy",
] as const;
export type GapRecommendationAction =
  (typeof GAP_RECOMMENDATION_ACTIONS)[number];

export const PROMOTE_MEMORY_TARGET_KINDS = ["sop_draft"] as const;
export type PromoteMemoryTargetKind =
  (typeof PROMOTE_MEMORY_TARGET_KINDS)[number];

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
  status: "draft";
  frontMatter: PromoteMemoryFrontMatter;
  markdown: string;
  audited: boolean;
  generatedAt: string;
}

/** Raw SQL row shapes used by read queries inside CapabilityGapRadarService. */

export interface EmployeeRadarRow {
  id: string;
  name: string;
  status: string;
  currentVersionId: string | null;
}

export interface ToolCallSignalRow {
  toolName: string;
  tier: string | null;
  status: string;
  errorMessage: string | null;
  durationMs: number | string | null;
  createdAt: Date | string;
}

export interface ApprovalFrictionRow {
  toolName: string;
  status: string;
  reason: string | null;
  createdAt: Date | string;
}

export interface MemorySignalRow {
  id: string;
  employeeId: string;
  scope: string;
  kind: string;
  outcome: string | null;
  content: string;
  sensitivity: string;
  tags: string | null;
  importance: number | string;
  status: string;
  accessCount: number | string;
  vitality: number | string;
  sourceType: string | null;
  sourceId: string | null;
  ttlAt?: Date | string | null;
  updatedAt: Date | string;
}

export interface CatalogCapabilityRow {
  key: string;
  kind: string;
  label: string;
  description: string | null;
}

/**
 * Self-registering domain error codes so the module emits stable bilingual
 * `AppError` responses without mutating the shared `error-codes.ts` hub.
 */
export const CAPABILITY_GAP_RADAR_CODES = {
  CAPABILITY_GAP_RADAR_EMPLOYEE_NOT_FOUND: {
    status: 404,
    zh: "目标数字员工不存在",
    en: "Target digital employee not found",
  },
  CAPABILITY_GAP_RADAR_EMPLOYEE_FORBIDDEN: {
    status: 403,
    zh: "无权查看该数字员工的能力缺口雷达报告",
    en: "You do not have permission to inspect this employee's capability gap radar",
  },
  CAPABILITY_GAP_RADAR_MEMORY_NOT_FOUND: {
    status: 404,
    zh: "指定的员工记忆不存在",
    en: "Requested employee memory not found",
  },
  CAPABILITY_GAP_RADAR_MEMORY_OWNERSHIP_MISMATCH: {
    status: 403,
    zh: "该记忆不属于目标数字员工，禁止跨员工升格",
    en: "Memory does not belong to the target employee; cross-employee promotion is forbidden",
  },
  CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE: {
    status: 400,
    zh: "该记忆不满足升格为 SOP 草稿的条件：{{detail}}",
    en: "Memory is not eligible for SOP draft promotion: {{detail}}",
  },
  CAPABILITY_GAP_RADAR_SOP_CREATE_FAILED: {
    status: 400,
    zh: "创建 SOP 草稿失败：{{detail}}",
    en: "Failed to create draft SOP: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

const errorCatalog = ERROR_CATALOG as Record<string, ErrorCodeDef>;
for (const [code, def] of Object.entries(CAPABILITY_GAP_RADAR_CODES)) {
  if (!errorCatalog[code]) {
    errorCatalog[code] = def;
  }
}

export type CapabilityGapRadarErrorCode =
  keyof typeof CAPABILITY_GAP_RADAR_CODES;

function fail(
  code: CapabilityGapRadarErrorCode,
  params?: Record<string, unknown>,
): AppError {
  return new AppError(code as ErrorCode, params);
}

export const CapabilityGapRadarErrors = {
  employeeNotFound: (): AppError =>
    fail("CAPABILITY_GAP_RADAR_EMPLOYEE_NOT_FOUND"),
  employeeForbidden: (): AppError =>
    fail("CAPABILITY_GAP_RADAR_EMPLOYEE_FORBIDDEN"),
  memoryNotFound: (): AppError => fail("CAPABILITY_GAP_RADAR_MEMORY_NOT_FOUND"),
  memoryOwnershipMismatch: (): AppError =>
    fail("CAPABILITY_GAP_RADAR_MEMORY_OWNERSHIP_MISMATCH"),
  memoryNotEligible: (detail: string): AppError =>
    fail("CAPABILITY_GAP_RADAR_MEMORY_NOT_ELIGIBLE", { detail }),
  sopCreateFailed: (detail: string): AppError =>
    fail("CAPABILITY_GAP_RADAR_SOP_CREATE_FAILED", { detail }),
};
