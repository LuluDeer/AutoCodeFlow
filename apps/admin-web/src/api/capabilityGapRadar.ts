/**
 * API client for Capability Gap Radar & Craft-to-Skill Promotion (`/capability-gap-radar`).
 *
 * Backend routes (`client` baseURL includes `/api`):
 * - `GET  /capability-gap-radar/employees/:employeeId?windowDays=14`
 * - `POST /capability-gap-radar/employees/:employeeId/promote-memory`
 *
 * All interfaces live in `components/employee/capabilityGapTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` remains at 0.
 */
import { client } from './client';
import {
  GAP_CATEGORIES,
  GAP_RECOMMENDATION_ACTIONS,
  GAP_SEVERITIES,
  clampHealthScore,
  windowToDays,
  type CapabilityGapItem,
  type CapabilityGapRadarReport,
  type GapCategory,
  type GapRadarWindow,
  type GapRecommendation,
  type GapRecommendationAction,
  type GapSeverity,
  type MemoryPromotionCandidate,
  type PromoteMemoryPayload,
  type PromoteMemoryResult,
} from '../components/employee/capabilityGapTypes';

export type {
  CapabilityGapItem,
  CapabilityGapRadarPanelProps,
  CapabilityGapRadarReport,
  CapabilityGapRadarSignalHealth,
  GapCategory,
  GapRadarWindow,
  GapRecommendation,
  GapRecommendationAction,
  GapSeverity,
  MemoryPromotionCandidate,
  PromoteMemoryFrontMatter,
  PromoteMemoryPayload,
  PromoteMemoryResult,
  PromoteMemoryTargetKind,
} from '../components/employee/capabilityGapTypes';

const SEVERITY_SET = new Set<string>(GAP_SEVERITIES);
const CATEGORY_SET = new Set<string>(GAP_CATEGORIES);
const ACTION_SET = new Set<string>(GAP_RECOMMENDATION_ACTIONS);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNonNegInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.trunc(n));
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim());
  }
  return out;
}

function normalizeSeverity(raw: unknown): GapSeverity {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (SEVERITY_SET.has(lower)) return lower as GapSeverity;
  }
  return 'p2';
}

function normalizeCategory(raw: unknown): GapCategory {
  if (typeof raw === 'string' && CATEGORY_SET.has(raw)) {
    return raw as GapCategory;
  }
  return 'tool_friction';
}

function normalizeRecommendation(raw: unknown): GapRecommendation {
  const rec = asRecord(raw);
  const rawAction = typeof rec.action === 'string' ? rec.action : 'fix_tool_schema';
  const action: GapRecommendationAction = ACTION_SET.has(rawAction)
    ? (rawAction as GapRecommendationAction)
    : 'fix_tool_schema';
  return {
    action,
    summary: asNullableString(rec.summary) ?? '',
    suggestedCapabilityKey: asNullableString(rec.suggestedCapabilityKey),
    suggestedCapabilityKind: asNullableString(rec.suggestedCapabilityKind),
  };
}

function normalizeGap(raw: unknown, idx: number): CapabilityGapItem {
  const rec = asRecord(raw);
  return {
    id: asNullableString(rec.id) ?? `gap-${idx + 1}`,
    category: normalizeCategory(rec.category),
    toolName: asNullableString(rec.toolName) ?? `tool_${idx + 1}`,
    severity: normalizeSeverity(rec.severity),
    count: asNonNegInt(rec.count, 0),
    totalCalls: asNonNegInt(rec.totalCalls, 0),
    failRate:
      typeof rec.failRate === 'number' && Number.isFinite(rec.failRate) ? rec.failRate : null,
    p95Ms: typeof rec.p95Ms === 'number' && Number.isFinite(rec.p95Ms) ? Math.round(rec.p95Ms) : null,
    deniedCount: asNonNegInt(rec.deniedCount, 0),
    failedCount: asNonNegInt(rec.failedCount, 0),
    approvalDeniedCount: asNonNegInt(rec.approvalDeniedCount, 0),
    approvalExpiredCount: asNonNegInt(rec.approvalExpiredCount, 0),
    sampleError: asNullableString(rec.sampleError),
    recommendation: normalizeRecommendation(rec.recommendation),
    lastSeenAt: asNullableString(rec.lastSeenAt),
  };
}

function normalizeCandidate(raw: unknown, idx: number): MemoryPromotionCandidate {
  const rec = asRecord(raw);
  const memoryId = asNullableString(rec.memoryId) ?? `mem-${idx + 1}`;
  return {
    memoryId,
    scope: asNullableString(rec.scope) ?? 'role',
    kind: asNullableString(rec.kind) ?? 'lesson',
    outcome: asNullableString(rec.outcome),
    importance: asFiniteNumber(rec.importance, 0),
    accessCount: asNonNegInt(rec.accessCount, 0),
    vitality: asFiniteNumber(rec.vitality, 0),
    confidenceScore: asFiniteNumber(rec.confidenceScore, 0),
    excerpt: asNullableString(rec.excerpt) ?? '',
    suggestedTitle: asNullableString(rec.suggestedTitle) ?? `Memory ${idx + 1}`,
    tags: asStringArray(rec.tags),
    updatedAt: asNullableString(rec.updatedAt) ?? '',
  };
}

function normalizeReport(
  raw: unknown,
  fallbackEmployeeId: string,
  fallbackWindowDays: number,
): CapabilityGapRadarReport {
  const rec = asRecord(raw);
  const gaps = Array.isArray(rec.gaps) ? rec.gaps.map((g, i) => normalizeGap(g, i)) : [];
  const promotionCandidates = Array.isArray(rec.promotionCandidates)
    ? rec.promotionCandidates.map((c, i) => normalizeCandidate(c, i))
    : [];
  const sig = asRecord(rec.signals);

  return {
    employeeId: asNullableString(rec.employeeId) ?? fallbackEmployeeId,
    employeeName: asNullableString(rec.employeeName),
    windowDays: asNonNegInt(rec.windowDays, fallbackWindowDays),
    healthScore: clampHealthScore(asFiniteNumber(rec.healthScore, 100)),
    gapCount: asNonNegInt(rec.gapCount, gaps.length),
    p0Count: asNonNegInt(rec.p0Count, gaps.filter((g) => g.severity === 'p0').length),
    p1Count: asNonNegInt(rec.p1Count, gaps.filter((g) => g.severity === 'p1').length),
    p2Count: asNonNegInt(rec.p2Count, gaps.filter((g) => g.severity === 'p2').length),
    gaps,
    promotionCandidates,
    signals: {
      toolCallsAvailable: sig.toolCallsAvailable !== false,
      approvalsAvailable: sig.approvalsAvailable !== false,
      memoriesAvailable: sig.memoriesAvailable !== false,
      capabilitiesAvailable: sig.capabilitiesAvailable !== false,
    },
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

function normalizePromoteResult(
  raw: unknown,
  employeeId: string,
  payload: PromoteMemoryPayload,
): PromoteMemoryResult {
  const rec = asRecord(raw);
  const fm = asRecord(rec.frontMatter);
  const constraints = asRecord(fm.constraints);
  const dryRun = typeof rec.dryRun === 'boolean' ? rec.dryRun : payload.dryRun !== false;
  return {
    employeeId: asNullableString(rec.employeeId) ?? employeeId,
    memoryId: asNullableString(rec.memoryId) ?? payload.memoryId,
    targetKind: 'sop_draft',
    dryRun,
    created: typeof rec.created === 'boolean' ? rec.created : !dryRun,
    sopId: asNullableString(rec.sopId),
    slug: asNullableString(rec.slug) ?? `craft-${payload.memoryId.slice(0, 8)}`,
    title: asNullableString(rec.title) ?? payload.title ?? 'Draft SOP',
    status: 'draft',
    frontMatter: {
      sourceMemoryId: asNullableString(fm.sourceMemoryId) ?? payload.memoryId,
      promotedFromEmployeeId: asNullableString(fm.promotedFromEmployeeId) ?? employeeId,
      capabilities: asStringArray(fm.capabilities),
      acceptance: Array.isArray(fm.acceptance) ? fm.acceptance : [],
      constraints: {
        maxDurationSec: asNonNegInt(constraints.maxDurationSec, 600),
      },
    },
    markdown: typeof rec.markdown === 'string' ? rec.markdown : '',
    audited: Boolean(rec.audited),
    generatedAt: asNullableString(rec.generatedAt) ?? new Date().toISOString(),
  };
}

export async function fetchCapabilityGapRadar(
  employeeId: string,
  window: GapRadarWindow = '14d',
  signal?: AbortSignal,
): Promise<CapabilityGapRadarReport> {
  const safeEmpId = employeeId.trim();
  const windowDays = windowToDays(window);
  const raw = await client.get<unknown>(
    `/capability-gap-radar/employees/${encodeURIComponent(safeEmpId)}`,
    {
      params: { windowDays },
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeReport(raw, safeEmpId, windowDays);
}

export async function promoteCraftMemoryToSop(
  employeeId: string,
  payload: PromoteMemoryPayload,
  signal?: AbortSignal,
): Promise<PromoteMemoryResult> {
  const safeEmpId = employeeId.trim();
  const body: PromoteMemoryPayload = {
    memoryId: payload.memoryId.trim(),
    targetKind: 'sop_draft',
    ...(payload.title?.trim() ? { title: payload.title.trim() } : {}),
    dryRun: payload.dryRun !== false,
  };
  const raw = await client.post<unknown>(
    `/capability-gap-radar/employees/${encodeURIComponent(safeEmpId)}/promote-memory`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizePromoteResult(raw, safeEmpId, body);
}

export const capabilityGapRadarApi = {
  getEmployeeRadar: fetchCapabilityGapRadar,
  promoteMemory: promoteCraftMemoryToSop,
};
