/**
 * LLM Gateway Shadow-Traffic Canary & Model Catalog Auto-Sync / Off-Peak Tariff API client.
 *
 * `client` baseURL already includes `/api`.
 * - Shadow Canary endpoints:  `/admin/llm-gateway/shadow/*`
 * - Catalog & Tariff endpoints: `/admin/llm-gateway/catalog/*`
 *
 * All interface/type definitions live in
 * `pages/settings/llm-gateway/llmShadowCatalogTypes.ts` and are re-exported
 * strictly via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  CATALOG_DIFF_KINDS,
  CATALOG_EFFORT_LEVELS,
  CATALOG_PRICING_SOURCES,
  DEFAULT_ESTIMATOR_CACHED_TOKENS,
  DEFAULT_ESTIMATOR_INPUT_TOKENS,
  DEFAULT_ESTIMATOR_OUTPUT_TOKENS,
  DEFAULT_SHADOW_DAILY_CAP_MICRO_USD,
  DEFAULT_SHADOW_SAMPLE_RATE_PCT,
  GATEWAY_SPEND_CAP_PERIODS,
  MAX_SHADOW_ALIAS_LENGTH,
  MAX_SHADOW_MODEL_LENGTH,
  MAX_SHADOW_NAME_LENGTH,
  MAX_SHADOW_SAMPLE_RATE_PCT,
  MICRO_USD_PER_USD,
  MIN_SHADOW_SAMPLE_RATE_PCT,
  SHADOW_AUTO_PAUSE_REASONS,
  SHADOW_SAMPLE_STATUSES,
  SHADOW_SOURCE_ALIAS_PRESETS,
  SHADOW_WINDOW_PRESETS,
  type ActiveOffPeakStatus,
  type ActiveOffPeakTemplate,
  type BundledCatalogModel,
  type BundledCatalogResponse,
  type CatalogCapabilitySnapshot,
  type CatalogDiffFilterKind,
  type CatalogEffortLevel,
  type CatalogPricingSource,
  type CatalogSyncDiffItem,
  type CatalogSyncPayload,
  type CatalogSyncProbeResult,
  type CatalogSyncResponse,
  type CatalogSyncSkippedLockedItem,
  type CatalogSyncUnmatchedItem,
  type CreateLlmShadowRulePayload,
  type DeleteLlmShadowRuleResponse,
  type GatewayMyLimitsResponse,
  type GatewaySelfServiceKeyLimit,
  type GatewaySpendCapPeriod,
  type GetShadowReportsParams,
  type ListShadowRulesParams,
  type LlmShadowAndCatalogPanelProps,
  type LlmShadowCatalogBiFn,
  type LlmShadowCatalogSectionKey,
  type LlmShadowReportResponse,
  type LlmShadowReportRuleSummary,
  type LlmShadowRuleListResponse,
  type LlmShadowRuleView,
  type LlmShadowSampleView,
  type NormalizedCatalogDiffRow,
  type OffPeakTariffWindow,
  type RecordLlmShadowSamplePayload,
  type RecordLlmShadowSampleResponse,
  type ShadowAutoPauseReason,
  type ShadowReportWindowHours,
  type ShadowSampleStatus,
  type TariffPreviewBaseCost,
  type TariffPreviewDiscountedCost,
  type TariffPreviewOffPeak,
  type TariffPreviewPayload,
  type TariffPreviewPricingRates,
  type TariffPreviewResponse,
  type TariffPreviewTokens,
  type UpdateLlmShadowRulePayload,
} from '../pages/settings/llm-gateway/llmShadowCatalogTypes';

export {
  CATALOG_DIFF_KINDS,
  CATALOG_EFFORT_LEVELS,
  CATALOG_PRICING_SOURCES,
  DEFAULT_ESTIMATOR_CACHED_TOKENS,
  DEFAULT_ESTIMATOR_INPUT_TOKENS,
  DEFAULT_ESTIMATOR_OUTPUT_TOKENS,
  DEFAULT_SHADOW_DAILY_CAP_MICRO_USD,
  DEFAULT_SHADOW_SAMPLE_RATE_PCT,
  GATEWAY_SPEND_CAP_PERIODS,
  MAX_SHADOW_ALIAS_LENGTH,
  MAX_SHADOW_MODEL_LENGTH,
  MAX_SHADOW_NAME_LENGTH,
  MAX_SHADOW_SAMPLE_RATE_PCT,
  MICRO_USD_PER_USD,
  MIN_SHADOW_SAMPLE_RATE_PCT,
  SHADOW_AUTO_PAUSE_REASONS,
  SHADOW_SAMPLE_STATUSES,
  SHADOW_SOURCE_ALIAS_PRESETS,
  SHADOW_WINDOW_PRESETS,
};

export type {
  ActiveOffPeakStatus,
  ActiveOffPeakTemplate,
  BundledCatalogModel,
  BundledCatalogResponse,
  CatalogCapabilitySnapshot,
  CatalogDiffFilterKind,
  CatalogEffortLevel,
  CatalogPricingSource,
  CatalogSyncDiffItem,
  CatalogSyncPayload,
  CatalogSyncProbeResult,
  CatalogSyncResponse,
  CatalogSyncSkippedLockedItem,
  CatalogSyncUnmatchedItem,
  CreateLlmShadowRulePayload,
  DeleteLlmShadowRuleResponse,
  GatewayMyLimitsResponse,
  GatewaySelfServiceKeyLimit,
  GatewaySpendCapPeriod,
  GetShadowReportsParams,
  ListShadowRulesParams,
  LlmShadowAndCatalogPanelProps,
  LlmShadowCatalogBiFn,
  LlmShadowCatalogSectionKey,
  LlmShadowReportResponse,
  LlmShadowReportRuleSummary,
  LlmShadowRuleListResponse,
  LlmShadowRuleView,
  LlmShadowSampleView,
  NormalizedCatalogDiffRow,
  OffPeakTariffWindow,
  RecordLlmShadowSamplePayload,
  RecordLlmShadowSampleResponse,
  ShadowAutoPauseReason,
  ShadowReportWindowHours,
  ShadowSampleStatus,
  TariffPreviewBaseCost,
  TariffPreviewDiscountedCost,
  TariffPreviewOffPeak,
  TariffPreviewPayload,
  TariffPreviewPricingRates,
  TariffPreviewResponse,
  TariffPreviewTokens,
  UpdateLlmShadowRulePayload,
};

const SHADOW_BASE = '/admin/llm-gateway/shadow';
const CATALOG_BASE = '/admin/llm-gateway/catalog';

function buildShadowRuleCreateBody(
  payload: CreateLlmShadowRulePayload,
): CreateLlmShadowRulePayload {
  const body: CreateLlmShadowRulePayload = {
    name: payload.name.trim(),
    sourceAlias: payload.sourceAlias.trim(),
    shadowTargetModel: payload.shadowTargetModel.trim(),
  };
  if (payload.sampleRatePct !== undefined) {
    body.sampleRatePct = Math.round(payload.sampleRatePct);
  }
  if (payload.maxDailyCostMicroUsd !== undefined) {
    body.maxDailyCostMicroUsd = Math.max(
      0,
      Math.round(payload.maxDailyCostMicroUsd),
    );
  }
  if (payload.enabled !== undefined) {
    body.enabled = payload.enabled;
  }
  if (payload.expiresAt !== undefined) {
    body.expiresAt = payload.expiresAt;
  }
  return body;
}

function buildShadowRuleUpdateBody(
  payload: UpdateLlmShadowRulePayload,
): UpdateLlmShadowRulePayload {
  const body: UpdateLlmShadowRulePayload = {};
  if (payload.name !== undefined) body.name = payload.name.trim();
  if (payload.sourceAlias !== undefined) {
    body.sourceAlias = payload.sourceAlias.trim();
  }
  if (payload.shadowTargetModel !== undefined) {
    body.shadowTargetModel = payload.shadowTargetModel.trim();
  }
  if (payload.sampleRatePct !== undefined) {
    body.sampleRatePct = Math.round(payload.sampleRatePct);
  }
  if (payload.maxDailyCostMicroUsd !== undefined) {
    body.maxDailyCostMicroUsd = Math.max(
      0,
      Math.round(payload.maxDailyCostMicroUsd),
    );
  }
  if (payload.enabled !== undefined) body.enabled = payload.enabled;
  if (payload.expiresAt !== undefined) body.expiresAt = payload.expiresAt;
  return body;
}

// ── Shadow-Traffic Canary Endpoints (BE-3) ──────────────────────────────────

/** `GET /admin/llm-gateway/shadow/rules` — paginated shadow canary rules. */
export function listShadowRules(
  params?: ListShadowRulesParams,
  signal?: AbortSignal,
): Promise<LlmShadowRuleListResponse> {
  const query: Record<string, string | number> = {};
  if (params?.sourceAlias && params.sourceAlias.trim().length > 0) {
    query.sourceAlias = params.sourceAlias.trim();
  }
  if (typeof params?.enabled === 'boolean') {
    query.enabled = String(params.enabled);
  }
  if (params?.page !== undefined) query.page = params.page;
  if (params?.pageSize !== undefined) query.pageSize = params.pageSize;

  return client.get<LlmShadowRuleListResponse>(`${SHADOW_BASE}/rules`, {
    params: query,
    signal,
  });
}

/** `POST /admin/llm-gateway/shadow/rules` — create a shadow canary rule (ADMIN). */
export function createShadowRule(
  payload: CreateLlmShadowRulePayload,
): Promise<LlmShadowRuleView> {
  return client.post<LlmShadowRuleView>(
    `${SHADOW_BASE}/rules`,
    buildShadowRuleCreateBody(payload),
  );
}

/** `PATCH /admin/llm-gateway/shadow/rules/:id` — update or toggle a shadow rule (ADMIN). */
export function updateShadowRule(
  id: string,
  payload: UpdateLlmShadowRulePayload,
): Promise<LlmShadowRuleView> {
  return client.patch<LlmShadowRuleView>(
    `${SHADOW_BASE}/rules/${encodeURIComponent(id)}`,
    buildShadowRuleUpdateBody(payload),
  );
}

/** `DELETE /admin/llm-gateway/shadow/rules/:id` — delete a shadow rule (ADMIN). */
export function deleteShadowRule(
  id: string,
): Promise<DeleteLlmShadowRuleResponse> {
  return client.delete<DeleteLlmShadowRuleResponse>(
    `${SHADOW_BASE}/rules/${encodeURIComponent(id)}`,
  );
}

/** `GET /admin/llm-gateway/shadow/reports` — aggregated primary-vs-shadow comparison metrics. */
export function getShadowReports(
  params?: GetShadowReportsParams,
  signal?: AbortSignal,
): Promise<LlmShadowReportResponse> {
  const query: Record<string, string | number> = {};
  if (params?.ruleId) query.ruleId = params.ruleId;
  if (params?.sourceAlias && params.sourceAlias.trim().length > 0) {
    query.sourceAlias = params.sourceAlias.trim();
  }
  if (params?.windowHours !== undefined) {
    query.windowHours = Math.round(params.windowHours);
  }

  return client.get<LlmShadowReportResponse>(`${SHADOW_BASE}/reports`, {
    params: query,
    signal,
  });
}

/** `POST /admin/llm-gateway/shadow/rules/:id/record-sample` — record a shadow comparison sample (ADMIN). */
export function recordShadowSample(
  id: string,
  payload: RecordLlmShadowSamplePayload,
): Promise<RecordLlmShadowSampleResponse> {
  return client.post<RecordLlmShadowSampleResponse>(
    `${SHADOW_BASE}/rules/${encodeURIComponent(id)}/record-sample`,
    payload,
  );
}

// ── Model Catalog Auto-Sync & Off-Peak Tariff Endpoints (BE-2) ──────────────

/** `GET /admin/llm-gateway/catalog/bundled` — bundled capability catalog and off-peak templates. */
export function getBundledCatalog(
  signal?: AbortSignal,
): Promise<BundledCatalogResponse> {
  return client.get<BundledCatalogResponse>(`${CATALOG_BASE}/bundled`, {
    signal,
  });
}

/** `POST /admin/llm-gateway/catalog/sync` — dry-run preview or apply bundled catalog sync (ADMIN). */
export function runCatalogSync(
  payload?: CatalogSyncPayload,
): Promise<CatalogSyncResponse> {
  const body: CatalogSyncPayload = {};
  if (payload?.dryRun !== undefined) body.dryRun = payload.dryRun;
  if (payload?.overwriteUnlockedOnly !== undefined) {
    body.overwriteUnlockedOnly = payload.overwriteUnlockedOnly;
  }
  if (payload?.includeProviderProbe !== undefined) {
    body.includeProviderProbe = payload.includeProviderProbe;
  }
  if (payload?.seedMissingPrices !== undefined) {
    body.seedMissingPrices = payload.seedMissingPrices;
  }
  return client.post<CatalogSyncResponse>(`${CATALOG_BASE}/sync`, body);
}

/** `POST /admin/llm-gateway/catalog/tariff-preview` — estimate standard vs off-peak token cost. */
export function previewTariff(
  payload: TariffPreviewPayload,
  signal?: AbortSignal,
): Promise<TariffPreviewResponse> {
  const body: TariffPreviewPayload = {
    modelId: payload.modelId.trim(),
    inputTokens: Math.max(0, Math.round(payload.inputTokens)),
    outputTokens: Math.max(0, Math.round(payload.outputTokens)),
  };
  if (payload.cachedInputTokens !== undefined) {
    body.cachedInputTokens = Math.max(
      0,
      Math.min(body.inputTokens, Math.round(payload.cachedInputTokens)),
    );
  }
  if (payload.at) {
    body.at = payload.at;
  }
  if (payload.offPeakWindows && payload.offPeakWindows.length > 0) {
    body.offPeakWindows = payload.offPeakWindows;
  }
  return client.post<TariffPreviewResponse>(
    `${CATALOG_BASE}/tariff-preview`,
    body,
    { signal },
  );
}

/** `GET /admin/llm-gateway/catalog/my-limits` — caller self-service gateway key usage & limits. */
export function getMyGatewayLimits(
  signal?: AbortSignal,
): Promise<GatewayMyLimitsResponse> {
  return client.get<GatewayMyLimitsResponse>(`${CATALOG_BASE}/my-limits`, {
    signal,
  });
}

export const llmShadowCatalogApi = {
  listShadowRules,
  createShadowRule,
  updateShadowRule,
  deleteShadowRule,
  getShadowReports,
  recordShadowSample,
  getBundledCatalog,
  runCatalogSync,
  previewTariff,
  getMyGatewayLimits,
};
