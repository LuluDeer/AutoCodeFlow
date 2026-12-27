/**
 * API client for Employee Shadow-Run Canary Diff (`/employees/:employeeId/shadow-campaigns`).
 *
 * All interfaces live in `components/employee/employeeShadowTypes.ts` and are re-exported
 * strictly via `export type` so `check-web-type-drift` remains at 0.
 */
import { client } from './client';
import {
  SHADOW_CAMPAIGN_STATUSES,
  SHADOW_MAX_RUNS_DEFAULT,
  SHADOW_SAMPLE_RATE_DEFAULT,
  SHADOW_VERDICTS,
  type CreateShadowCampaignPayload,
  type PromoteCheckPayload,
  type PromoteCheckResponse,
  type SetShadowVerdictPayload,
  type ShadowCampaign,
  type ShadowCampaignListResponse,
  type ShadowCampaignStatus,
  type ShadowComparison,
  type ShadowComparisonListResponse,
  type ShadowComparisonSummary,
  type ShadowDivergenceSummary,
  type ShadowToolCallRecord,
  type ShadowVerdict,
} from '../components/employee/employeeShadowTypes';

export type {
  CreateShadowCampaignPayload,
  EmployeeShadowRunPanelProps,
  PromoteCheckPayload,
  PromoteCheckResponse,
  PromoteReadinessLevel,
  SetShadowVerdictPayload,
  ShadowCampaign,
  ShadowCampaignListResponse,
  ShadowCampaignStatus,
  ShadowComparison,
  ShadowComparisonListResponse,
  ShadowComparisonSummary,
  ShadowDivergenceSummary,
  ShadowResolvedVerdict,
  ShadowToolCallRecord,
  ShadowVerdict,
  ShadowVersionOption,
} from '../components/employee/employeeShadowTypes';

const STATUS_SET = new Set<string>(SHADOW_CAMPAIGN_STATUSES);
const VERDICT_SET = new Set<string>(SHADOW_VERDICTS);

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
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeToolCall(raw: unknown): ShadowToolCallRecord {
  const rec = asRecord(raw);
  return {
    toolName: asNullableString(rec.toolName) ?? 'unknown_tool',
    ...(asNullableString(rec.argsSummary) ? { argsSummary: asNullableString(rec.argsSummary)! } : {}),
    ...(typeof rec.mutating === 'boolean' ? { mutating: rec.mutating } : {}),
    ...(typeof rec.latencyMs === 'number' && Number.isFinite(rec.latencyMs)
      ? { latencyMs: Math.round(rec.latencyMs) }
      : {}),
    ...(typeof rec.costMicroUsd === 'number' && Number.isFinite(rec.costMicroUsd)
      ? { costMicroUsd: Math.round(rec.costMicroUsd) }
      : {}),
  };
}

function normalizeDivergenceSummary(raw: unknown): ShadowDivergenceSummary {
  const rec = asRecord(raw);
  return {
    addedTools: asStringArray(rec.addedTools),
    removedTools: asStringArray(rec.removedTools),
    argDiffCount: asNonNegInt(rec.argDiffCount, 0),
    mutatingInterceptedCount: asNonNegInt(rec.mutatingInterceptedCount, 0),
    latencyDeltaMs: Math.round(asFiniteNumber(rec.latencyDeltaMs, 0)),
    costDeltaMicroUsd: Math.round(asFiniteNumber(rec.costDeltaMicroUsd, 0)),
    prodToolCount: asNonNegInt(rec.prodToolCount, 0),
    shadowToolCount: asNonNegInt(rec.shadowToolCount, 0),
  };
}

function normalizeSummary(raw: unknown): ShadowComparisonSummary {
  const rec = asRecord(raw);
  const total = asNonNegInt(rec.total, 0);
  const avgRaw = asFiniteNumber(rec.avgDivergenceScore, 0);
  const avgDivergenceScore = avgRaw > 1 ? Math.min(1, avgRaw / 100) : Math.max(0, avgRaw);
  return {
    total,
    pending: asNonNegInt(rec.pending, 0),
    better: asNonNegInt(rec.better, 0),
    equivalent: asNonNegInt(rec.equivalent, 0),
    regressed: asNonNegInt(rec.regressed, 0),
    avgDivergenceScore: Math.round(avgDivergenceScore * 1000) / 1000,
    readyToPromote: Boolean(rec.readyToPromote),
  };
}

function normalizeCampaign(raw: unknown, fallbackEmployeeId: string): ShadowCampaign {
  const rec = asRecord(raw);
  const rawStatus = typeof rec.status === 'string' ? rec.status : 'active';
  const status: ShadowCampaignStatus = STATUS_SET.has(rawStatus)
    ? (rawStatus as ShadowCampaignStatus)
    : 'active';
  const rawRate = asFiniteNumber(rec.sampleRate, SHADOW_SAMPLE_RATE_DEFAULT);
  const sampleRate = rawRate > 1 ? Math.min(1, rawRate / 100) : Math.max(0, rawRate);

  return {
    id: asNullableString(rec.id) ?? '',
    employeeId: asNullableString(rec.employeeId) ?? fallbackEmployeeId,
    name: asNullableString(rec.name) ?? 'Shadow Campaign',
    prodVersionId: asNullableString(rec.prodVersionId) ?? '',
    candidateVersionId: asNullableString(rec.candidateVersionId) ?? '',
    status,
    sampleRate,
    sources: asStringArray(rec.sources),
    maxShadowRuns: asNonNegInt(rec.maxShadowRuns, SHADOW_MAX_RUNS_DEFAULT),
    interceptMutatingTools:
      typeof rec.interceptMutatingTools === 'boolean' ? rec.interceptMutatingTools : true,
    expiresAt: asNullableString(rec.expiresAt),
    createdBy: typeof rec.createdBy === 'number' ? rec.createdBy : null,
    createdAt: asNullableString(rec.createdAt) ?? '',
    updatedAt: asNullableString(rec.updatedAt) ?? asNullableString(rec.createdAt) ?? '',
  };
}

function normalizeComparison(raw: unknown, fallbackCampaignId: string): ShadowComparison {
  const rec = asRecord(raw);
  const rawVerdict = typeof rec.verdict === 'string' ? rec.verdict : 'pending';
  const verdict: ShadowVerdict = VERDICT_SET.has(rawVerdict)
    ? (rawVerdict as ShadowVerdict)
    : 'pending';
  const rawScore = asFiniteNumber(rec.divergenceScore, 0);
  const divergenceScore = rawScore > 1 ? Math.min(1, rawScore / 100) : Math.max(0, rawScore);

  return {
    id: asNullableString(rec.id) ?? '',
    campaignId: asNullableString(rec.campaignId) ?? fallbackCampaignId,
    sourceEventRef: asNullableString(rec.sourceEventRef) ?? '-',
    prodSessionId: asNullableString(rec.prodSessionId),
    shadowSessionId: asNullableString(rec.shadowSessionId),
    prodToolCalls: Array.isArray(rec.prodToolCalls)
      ? rec.prodToolCalls.map(normalizeToolCall)
      : [],
    shadowIntendedToolCalls: Array.isArray(rec.shadowIntendedToolCalls)
      ? rec.shadowIntendedToolCalls.map(normalizeToolCall)
      : [],
    divergenceScore: Math.round(divergenceScore * 1000) / 1000,
    divergenceSummary: normalizeDivergenceSummary(rec.divergenceSummary),
    verdict,
    reviewerNote: asNullableString(rec.reviewerNote),
    reviewedBy: typeof rec.reviewedBy === 'number' ? rec.reviewedBy : null,
    createdAt: asNullableString(rec.createdAt) ?? '',
  };
}

export async function listShadowCampaigns(
  employeeId: string,
  params?: { status?: ShadowCampaignStatus; page?: number; pageSize?: number },
  signal?: AbortSignal,
): Promise<ShadowCampaignListResponse> {
  const safeEmpId = employeeId.trim();
  const raw = await client.get<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/shadow-campaigns`,
    { params, ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  const rec = asRecord(raw);
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(rec.items)
      ? rec.items
      : [];
  const items = list.map((item) => normalizeCampaign(item, safeEmpId));
  return { items, total: asNonNegInt(rec.total, items.length) };
}

export async function createShadowCampaign(
  employeeId: string,
  payload: CreateShadowCampaignPayload,
  signal?: AbortSignal,
): Promise<ShadowCampaign> {
  const safeEmpId = employeeId.trim();
  const body: CreateShadowCampaignPayload = {
    name: payload.name.trim(),
    prodVersionId: payload.prodVersionId.trim(),
    candidateVersionId: payload.candidateVersionId.trim(),
    ...(payload.sampleRate !== undefined ? { sampleRate: payload.sampleRate } : {}),
    ...(payload.sources !== undefined ? { sources: payload.sources } : {}),
    ...(payload.maxShadowRuns !== undefined ? { maxShadowRuns: payload.maxShadowRuns } : {}),
    ...(payload.interceptMutatingTools !== undefined
      ? { interceptMutatingTools: payload.interceptMutatingTools }
      : {}),
    ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
  };
  const raw = await client.post<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/shadow-campaigns`,
    body,
    { ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  return normalizeCampaign(raw, safeEmpId);
}

export async function listShadowComparisons(
  employeeId: string,
  campaignId: string,
  params?: { verdict?: ShadowVerdict },
  signal?: AbortSignal,
): Promise<ShadowComparisonListResponse> {
  const safeEmpId = employeeId.trim();
  const safeCampaignId = campaignId.trim();
  const raw = await client.get<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/shadow-campaigns/${encodeURIComponent(safeCampaignId)}/comparisons`,
    { params, ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  const rec = asRecord(raw);
  const rawItems = Array.isArray(rec.items) ? rec.items : [];
  const items = rawItems.map((item) => normalizeComparison(item, safeCampaignId));
  const summary = normalizeSummary(rec.summary);
  const campaign = rec.campaign ? normalizeCampaign(rec.campaign, safeEmpId) : null;
  return { campaign, summary, items };
}

export async function setShadowComparisonVerdict(
  employeeId: string,
  campaignId: string,
  comparisonId: string,
  payload: SetShadowVerdictPayload,
  signal?: AbortSignal,
): Promise<ShadowComparison> {
  const safeEmpId = employeeId.trim();
  const safeCampaignId = campaignId.trim();
  const safeCompId = comparisonId.trim();
  const body: SetShadowVerdictPayload = {
    verdict: payload.verdict,
    ...(payload.reviewerNote !== undefined ? { reviewerNote: payload.reviewerNote } : {}),
  };
  const raw = await client.post<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/shadow-campaigns/${encodeURIComponent(safeCampaignId)}/comparisons/${encodeURIComponent(safeCompId)}/verdict`,
    body,
    { ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  return normalizeComparison(raw, safeCampaignId);
}

export async function checkAndPromoteShadowCampaign(
  employeeId: string,
  campaignId: string,
  payload?: PromoteCheckPayload,
  signal?: AbortSignal,
): Promise<PromoteCheckResponse> {
  const safeEmpId = employeeId.trim();
  const safeCampaignId = campaignId.trim();
  const body: PromoteCheckPayload = {
    confirmPromote: Boolean(payload?.confirmPromote),
  };
  const raw = await client.post<unknown>(
    `/employees/${encodeURIComponent(safeEmpId)}/shadow-campaigns/${encodeURIComponent(safeCampaignId)}/promote-check`,
    body,
    { ...(signal ? { signal } : {}), skipGlobalToast: true },
  );
  const rec = asRecord(raw);
  return {
    ready: Boolean(rec.ready),
    promoted: Boolean(rec.promoted),
    blockers: asStringArray(rec.blockers),
    summary: normalizeSummary(rec.summary),
    campaign: normalizeCampaign(rec.campaign, safeEmpId),
  };
}

export const employeeShadowApi = {
  listCampaigns: listShadowCampaigns,
  createCampaign: createShadowCampaign,
  listComparisons: listShadowComparisons,
  setVerdict: setShadowComparisonVerdict,
  promoteCheck: checkAndPromoteShadowCampaign,
};
