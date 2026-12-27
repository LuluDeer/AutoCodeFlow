/**
 * Multi-Scope Quota Guardrails (BE-5) & Prompt-Cache Prefix Stability Advisor (BE-6) API client.
 *
 * `client` baseURL already includes `/api`.
 * - Quota Guardrails: `/quota-guardrails/*`
 * - Prompt-Cache Advisor: `/admin/llm-gateway/prompt-cache-advisor/*`
 *
 * All interface/type definitions live in
 * `pages/cost-attribution/quotaAndCacheTypes.ts` and are re-exported strictly
 * via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  DEFAULT_BUDGET_LIMIT_USD,
  DEFAULT_MONTHLY_REQUESTS,
  DEFAULT_PROMPT_CACHE_WINDOW_DAYS,
  DEFAULT_SOFT_WARN_PCT,
  DEFAULT_TURN_INTERVAL_SEC,
  MICRO_USD_PER_USD,
  PROMPT_CACHE_WINDOW_PRESETS,
  QUOTA_BUDGET_STATUSES,
  QUOTA_DECISIONS,
  QUOTA_DECISION_RANK,
  QUOTA_HARD_ACTIONS,
  QUOTA_PERIODS,
  QUOTA_SCOPE_TYPES,
  SAMPLE_UNSORTED_TOOLS_CSV,
  SAMPLE_UNSTABLE_SYSTEM_PROMPT,
  type AnalyzePromptPrefixGrade,
  type AnalyzePromptPrefixMessage,
  type AnalyzePromptPrefixPayload,
  type AnalyzePromptPrefixResponse,
  type CreateQuotaBudgetPayload,
  type DeleteQuotaBudgetResponse,
  type EvaluateQuotaPayload,
  type EvaluateQuotaResponse,
  type GetPromptCacheReportParams,
  type ListQuotaBudgetsParams,
  type PrefixLayoutDiffItem,
  type PrefixLayoutSegment,
  type PrefixLayoutSegmentKind,
  type ProjectedSavingsAssumptions,
  type PromptCacheAntiPatternCode,
  type PromptCacheFindingSeverity,
  type PromptCacheHealthGrade,
  type PromptCacheModelBreakdown,
  type PromptCachePrefixFinding,
  type PromptCachePricingSource,
  type PromptCacheProviderBreakdown,
  type PromptCacheReportResponse,
  type PromptCacheSavingsPricingSource,
  type PromptCacheSummary,
  type PromptCacheWindowDays,
  type QuotaAndCacheBiFn,
  type QuotaAndCacheSectionKey,
  type QuotaBudgetEnrichedView,
  type QuotaBudgetListResponse,
  type QuotaBudgetStatus,
  type QuotaDecision,
  type QuotaGuardrailsAndCachePanelProps,
  type QuotaHardAction,
  type QuotaMatchedBudgetView,
  type QuotaPeriod,
  type QuotaScopeType,
  type ReorderedPrefixPlan,
  type UpdateQuotaBudgetPayload,
} from '../pages/cost-attribution/quotaAndCacheTypes';

export {
  DEFAULT_BUDGET_LIMIT_USD,
  DEFAULT_MONTHLY_REQUESTS,
  DEFAULT_PROMPT_CACHE_WINDOW_DAYS,
  DEFAULT_SOFT_WARN_PCT,
  DEFAULT_TURN_INTERVAL_SEC,
  MICRO_USD_PER_USD,
  PROMPT_CACHE_WINDOW_PRESETS,
  QUOTA_BUDGET_STATUSES,
  QUOTA_DECISIONS,
  QUOTA_DECISION_RANK,
  QUOTA_HARD_ACTIONS,
  QUOTA_PERIODS,
  QUOTA_SCOPE_TYPES,
  SAMPLE_UNSORTED_TOOLS_CSV,
  SAMPLE_UNSTABLE_SYSTEM_PROMPT,
};

export type {
  AnalyzePromptPrefixGrade,
  AnalyzePromptPrefixMessage,
  AnalyzePromptPrefixPayload,
  AnalyzePromptPrefixResponse,
  CreateQuotaBudgetPayload,
  DeleteQuotaBudgetResponse,
  EvaluateQuotaPayload,
  EvaluateQuotaResponse,
  GetPromptCacheReportParams,
  ListQuotaBudgetsParams,
  PrefixLayoutDiffItem,
  PrefixLayoutSegment,
  PrefixLayoutSegmentKind,
  ProjectedSavingsAssumptions,
  PromptCacheAntiPatternCode,
  PromptCacheFindingSeverity,
  PromptCacheHealthGrade,
  PromptCacheModelBreakdown,
  PromptCachePrefixFinding,
  PromptCachePricingSource,
  PromptCacheProviderBreakdown,
  PromptCacheReportResponse,
  PromptCacheSavingsPricingSource,
  PromptCacheSummary,
  PromptCacheWindowDays,
  QuotaAndCacheBiFn,
  QuotaAndCacheSectionKey,
  QuotaBudgetEnrichedView,
  QuotaBudgetListResponse,
  QuotaBudgetStatus,
  QuotaDecision,
  QuotaGuardrailsAndCachePanelProps,
  QuotaHardAction,
  QuotaMatchedBudgetView,
  QuotaPeriod,
  QuotaScopeType,
  ReorderedPrefixPlan,
  UpdateQuotaBudgetPayload,
};

const QUOTA_BASE = '/quota-guardrails';
const PROMPT_CACHE_BASE = '/admin/llm-gateway/prompt-cache-advisor';

function normalizeCreateBudgetBody(
  payload: CreateQuotaBudgetPayload,
): CreateQuotaBudgetPayload {
  const scopeId =
    payload.scopeType === 'org'
      ? null
      : payload.scopeId?.trim() || null;
  const downgradeTargetModel =
    payload.hardAction === 'downgrade_model'
      ? payload.downgradeTargetModel?.trim() || null
      : null;

  const body: CreateQuotaBudgetPayload = {
    name: payload.name.trim(),
    scopeType: payload.scopeType,
    scopeId,
    period: payload.period,
    limitMicroUsd: Math.max(1, Math.round(payload.limitMicroUsd)),
    hardAction: payload.hardAction,
  };

  if (payload.limitTokens !== undefined) {
    body.limitTokens =
      payload.limitTokens === null
        ? null
        : Math.max(1, Math.round(payload.limitTokens));
  }
  if (payload.softWarnPct !== undefined) {
    body.softWarnPct = Math.min(99, Math.max(1, Math.round(payload.softWarnPct)));
  }
  if (downgradeTargetModel !== null || payload.downgradeTargetModel === null) {
    body.downgradeTargetModel = downgradeTargetModel;
  }
  if (payload.enabled !== undefined) {
    body.enabled = payload.enabled;
  }
  return body;
}

function normalizeUpdateBudgetBody(
  payload: UpdateQuotaBudgetPayload,
): UpdateQuotaBudgetPayload {
  const body: UpdateQuotaBudgetPayload = {};
  if (payload.name !== undefined) body.name = payload.name.trim();
  if (payload.scopeType !== undefined) body.scopeType = payload.scopeType;
  if (payload.scopeId !== undefined) {
    body.scopeId =
      payload.scopeType === 'org'
        ? null
        : payload.scopeId === null
          ? null
          : payload.scopeId.trim() || null;
  }
  if (payload.period !== undefined) body.period = payload.period;
  if (payload.limitMicroUsd !== undefined) {
    body.limitMicroUsd = Math.max(1, Math.round(payload.limitMicroUsd));
  }
  if (payload.limitTokens !== undefined) {
    body.limitTokens =
      payload.limitTokens === null
        ? null
        : Math.max(1, Math.round(payload.limitTokens));
  }
  if (payload.softWarnPct !== undefined) {
    body.softWarnPct = Math.min(99, Math.max(1, Math.round(payload.softWarnPct)));
  }
  if (payload.hardAction !== undefined) body.hardAction = payload.hardAction;
  if (payload.downgradeTargetModel !== undefined) {
    body.downgradeTargetModel =
      payload.downgradeTargetModel === null
        ? null
        : payload.downgradeTargetModel.trim() || null;
  }
  if (payload.enabled !== undefined) body.enabled = payload.enabled;
  return body;
}

// ── BE-5: Multi-Scope Quota Guardrails Endpoints ─────────────────────────────

/** `GET /quota-guardrails/budgets` — list budgets enriched with live spend & projections. */
export function listQuotaBudgets(
  params?: ListQuotaBudgetsParams,
  signal?: AbortSignal,
): Promise<QuotaBudgetListResponse> {
  const query: Record<string, string | boolean> = {};
  if (params?.scopeType) query.scopeType = params.scopeType;
  if (params?.scopeId && params.scopeId.trim().length > 0) {
    query.scopeId = params.scopeId.trim();
  }
  if (params?.period) query.period = params.period;
  if (params?.enabled !== undefined) query.enabled = params.enabled;

  return client.get<QuotaBudgetListResponse>(`${QUOTA_BASE}/budgets`, {
    params: query,
    signal,
  });
}

/** `POST /quota-guardrails/budgets` — create a multi-scope budget guardrail (ADMIN). */
export function createQuotaBudget(
  payload: CreateQuotaBudgetPayload,
): Promise<QuotaBudgetEnrichedView> {
  return client.post<QuotaBudgetEnrichedView>(
    `${QUOTA_BASE}/budgets`,
    normalizeCreateBudgetBody(payload),
  );
}

/** `PATCH /quota-guardrails/budgets/:id` — update an existing budget guardrail (ADMIN). */
export function updateQuotaBudget(
  id: string,
  payload: UpdateQuotaBudgetPayload,
): Promise<QuotaBudgetEnrichedView> {
  return client.patch<QuotaBudgetEnrichedView>(
    `${QUOTA_BASE}/budgets/${encodeURIComponent(id)}`,
    normalizeUpdateBudgetBody(payload),
  );
}

/** `DELETE /quota-guardrails/budgets/:id` — delete a budget guardrail (ADMIN). */
export function deleteQuotaBudget(
  id: string,
): Promise<DeleteQuotaBudgetResponse> {
  return client.delete<DeleteQuotaBudgetResponse>(
    `${QUOTA_BASE}/budgets/${encodeURIComponent(id)}`,
  );
}

/** `POST /quota-guardrails/evaluate` — run pre-flight evaluation across matching scopes. */
export function evaluateQuotaGuardrails(
  payload: EvaluateQuotaPayload,
  signal?: AbortSignal,
): Promise<EvaluateQuotaResponse> {
  const body: EvaluateQuotaPayload = {};
  if (payload.projectId && payload.projectId.trim().length > 0) {
    body.projectId = payload.projectId.trim();
  }
  if (payload.employeeId && payload.employeeId.trim().length > 0) {
    body.employeeId = payload.employeeId.trim();
  }
  if (payload.userId && payload.userId.trim().length > 0) {
    body.userId = payload.userId.trim();
  }
  if (payload.estimatedRequestMicroUsd !== undefined) {
    body.estimatedRequestMicroUsd = Math.max(
      0,
      Math.round(payload.estimatedRequestMicroUsd),
    );
  }
  if (payload.estimatedRequestTokens !== undefined) {
    body.estimatedRequestTokens = Math.max(
      0,
      Math.round(payload.estimatedRequestTokens),
    );
  }
  return client.post<EvaluateQuotaResponse>(`${QUOTA_BASE}/evaluate`, body, {
    signal,
  });
}

// ── BE-6: Prompt-Cache Prefix Stability Advisor Endpoints ────────────────────

/** `GET /admin/llm-gateway/prompt-cache-advisor/report` — rolling cache hit-rate & savings report. */
export function getPromptCacheReport(
  params?: GetPromptCacheReportParams,
  signal?: AbortSignal,
): Promise<PromptCacheReportResponse> {
  const query: Record<string, number> = {};
  if (params?.windowDays !== undefined) {
    query.windowDays = Math.min(90, Math.max(1, Math.round(params.windowDays)));
  }
  return client.get<PromptCacheReportResponse>(`${PROMPT_CACHE_BASE}/report`, {
    params: query,
    signal,
  });
}

/** `POST /admin/llm-gateway/prompt-cache-advisor/analyze-prefix` — analyze prompt prefix stability. */
export function analyzePromptPrefix(
  payload: AnalyzePromptPrefixPayload,
  signal?: AbortSignal,
): Promise<AnalyzePromptPrefixResponse> {
  const body: AnalyzePromptPrefixPayload = {
    systemPrompt: payload.systemPrompt,
  };
  if (payload.toolNames && payload.toolNames.length > 0) {
    body.toolNames = payload.toolNames
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
  }
  if (payload.messages && payload.messages.length > 0) {
    body.messages = payload.messages;
  }
  if (
    payload.requestIntervalSec !== undefined &&
    Number.isFinite(payload.requestIntervalSec)
  ) {
    body.requestIntervalSec = Math.max(0, Math.round(payload.requestIntervalSec));
  }
  if (payload.model && payload.model.trim().length > 0) {
    body.model = payload.model.trim();
  }
  if (payload.providerId && payload.providerId.trim().length > 0) {
    body.providerId = payload.providerId.trim();
  }
  if (
    payload.monthlyRequests !== undefined &&
    Number.isFinite(payload.monthlyRequests)
  ) {
    body.monthlyRequests = Math.min(
      100_000_000,
      Math.max(1, Math.round(payload.monthlyRequests)),
    );
  }
  return client.post<AnalyzePromptPrefixResponse>(
    `${PROMPT_CACHE_BASE}/analyze-prefix`,
    body,
    { signal },
  );
}

export const quotaAndCacheApi = {
  listQuotaBudgets,
  createQuotaBudget,
  updateQuotaBudget,
  deleteQuotaBudget,
  evaluateQuotaGuardrails,
  getPromptCacheReport,
  analyzePromptPrefix,
};
