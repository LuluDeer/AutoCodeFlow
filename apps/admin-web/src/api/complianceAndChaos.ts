/**
 * Compliance Evidence Exporter (BE-11) & LLM Failover Chaos Simulator (BE-12) API client.
 *
 * `client` baseURL already includes `/api`.
 * - Compliance Evidence Exporter: `/audit/compliance-export/*`
 * - LLM Failover Chaos Simulator: `/admin/llm-gateway/fallback-simulator/*`
 *
 * All interface/type declarations live in
 * `components/audit/complianceAndChaosTypes.ts` and are re-exported strictly
 * via `export type` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  CHAOS_BUDGET_MODES,
  COMPLIANCE_EXPORT_FORMATS,
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_PILLAR_KEYS,
  COMPLIANCE_RANGE_DAYS,
  COMPLIANCE_RANGE_PRESETS,
  DEFAULT_CHAOS_PROVIDERS,
  type ChaosBudgetMode,
  type ComplianceControlSummary,
  type ComplianceEvidenceBundle,
  type ComplianceEvidenceExportModalProps,
  type ComplianceEvidenceRecord,
  type ComplianceEvidenceSource,
  type ComplianceExportFormat,
  type ComplianceExportGenerateResponse,
  type ComplianceExportVerifyResponse,
  type ComplianceFramework,
  type CompliancePillarKey,
  type CompliancePillarSummary,
  type ComplianceRangePreset,
  type ComplianceRecordOutcome,
  type ComplianceSourceStatus,
  type ComplianceVerifyFailureReason,
  type CustomSimulatedHopInput,
  type CustomSimulatedWorkloadInput,
  type FallbackChaosSimulatorPanelProps,
  type FallbackSimulationResponse,
  type FallbackSimulationScenario,
  type GenerateComplianceExportPayload,
  type GetParetoFrontierParams,
  type ParetoAvailableProvider,
  type ParetoChartGeometry,
  type ParetoChartPoint,
  type ParetoDimensions,
  type ParetoFrontierResponse,
  type ParetoModelItem,
  type RunFallbackSimulationPayload,
  type SimulatedHopEvaluation,
  type SimulatedHopFailureReason,
  type SimulatedTargetRef,
  type SimulatedWorkloadKind,
  type SimulatedWorkloadResult,
  type SimulatedWorkloadStatus,
  type SimulatorProviderSummary,
  type VerifyComplianceBundlePayload,
} from '../components/audit/complianceAndChaosTypes';

export {
  CHAOS_BUDGET_MODES,
  COMPLIANCE_EXPORT_FORMATS,
  COMPLIANCE_FRAMEWORKS,
  COMPLIANCE_PILLAR_KEYS,
  COMPLIANCE_RANGE_DAYS,
  COMPLIANCE_RANGE_PRESETS,
  DEFAULT_CHAOS_PROVIDERS,
};

export type {
  ChaosBudgetMode,
  ComplianceControlSummary,
  ComplianceEvidenceBundle,
  ComplianceEvidenceExportModalProps,
  ComplianceEvidenceRecord,
  ComplianceEvidenceSource,
  ComplianceExportFormat,
  ComplianceExportGenerateResponse,
  ComplianceExportVerifyResponse,
  ComplianceFramework,
  CompliancePillarKey,
  CompliancePillarSummary,
  ComplianceRangePreset,
  ComplianceRecordOutcome,
  ComplianceSourceStatus,
  ComplianceVerifyFailureReason,
  CustomSimulatedHopInput,
  CustomSimulatedWorkloadInput,
  FallbackChaosSimulatorPanelProps,
  FallbackSimulationResponse,
  FallbackSimulationScenario,
  GenerateComplianceExportPayload,
  GetParetoFrontierParams,
  ParetoAvailableProvider,
  ParetoChartGeometry,
  ParetoChartPoint,
  ParetoDimensions,
  ParetoFrontierResponse,
  ParetoModelItem,
  RunFallbackSimulationPayload,
  SimulatedHopEvaluation,
  SimulatedHopFailureReason,
  SimulatedTargetRef,
  SimulatedWorkloadKind,
  SimulatedWorkloadResult,
  SimulatedWorkloadStatus,
  SimulatorProviderSummary,
  VerifyComplianceBundlePayload,
};

const COMPLIANCE_EXPORT_BASE = '/audit/compliance-export';
const FALLBACK_SIMULATOR_BASE = '/admin/llm-gateway/fallback-simulator';

// ── Compliance Evidence Exporter Endpoints (BE-11) ─────────────────────────

/** `POST /audit/compliance-export/generate` — generate tamper-evident compliance bundle (ADMIN). */
export function generateComplianceExport(
  payload: GenerateComplianceExportPayload,
  signal?: AbortSignal,
): Promise<ComplianceExportGenerateResponse> {
  const body: GenerateComplianceExportPayload = {};
  if (payload.framework) body.framework = payload.framework;
  if (payload.format) body.format = payload.format;
  if (payload.days !== undefined && Number.isFinite(payload.days)) {
    body.days = Math.max(1, Math.min(90, Math.round(payload.days)));
  }
  if (payload.from) body.from = payload.from;
  if (payload.to) body.to = payload.to;
  if (payload.domains && payload.domains.length > 0) {
    body.domains = payload.domains;
  }
  if (payload.limit !== undefined && Number.isFinite(payload.limit)) {
    body.limit = Math.max(1, Math.min(2000, Math.round(payload.limit)));
  }

  return client.post<ComplianceExportGenerateResponse>(
    `${COMPLIANCE_EXPORT_BASE}/generate`,
    body,
    { signal },
  );
}

/** `POST /audit/compliance-export/verify` — verify SHA-256 hash chain integrity of exported bundle (ADMIN). */
export function verifyComplianceBundle(
  payload: VerifyComplianceBundlePayload,
  signal?: AbortSignal,
): Promise<ComplianceExportVerifyResponse> {
  return client.post<ComplianceExportVerifyResponse>(
    `${COMPLIANCE_EXPORT_BASE}/verify`,
    payload,
    { signal },
  );
}

// ── LLM Failover Chaos Simulator Endpoints (BE-12) ─────────────────────────

/** `POST /admin/llm-gateway/fallback-simulator/run` — simulate provider outages & latency degradation (read-only). */
export function runFallbackChaosSimulation(
  payload?: RunFallbackSimulationPayload,
  signal?: AbortSignal,
): Promise<FallbackSimulationResponse> {
  const body: RunFallbackSimulationPayload = {};
  if (payload?.disabledProviders && payload.disabledProviders.length > 0) {
    body.disabledProviders = payload.disabledProviders;
  }
  if (payload?.rateLimitedModels && payload.rateLimitedModels.length > 0) {
    body.rateLimitedModels = payload.rateLimitedModels;
  }
  if (
    payload?.latencyPenaltyByProviderMs &&
    Object.keys(payload.latencyPenaltyByProviderMs).length > 0
  ) {
    body.latencyPenaltyByProviderMs = payload.latencyPenaltyByProviderMs;
  }
  if (payload?.budgetMode) {
    body.budgetMode = payload.budgetMode;
  }
  if (payload?.includeLiveWorkloads !== undefined) {
    body.includeLiveWorkloads = payload.includeLiveWorkloads;
  }
  if (payload?.workloads && payload.workloads.length > 0) {
    body.workloads = payload.workloads;
  }

  return client.post<FallbackSimulationResponse>(
    `${FALLBACK_SIMULATOR_BASE}/run`,
    body,
    { signal },
  );
}

/** `GET /admin/llm-gateway/fallback-simulator/pareto` — fetch Cost × Latency × Capability Pareto frontier. */
export function getFallbackParetoFrontier(
  params?: GetParetoFrontierParams,
  signal?: AbortSignal,
): Promise<ParetoFrontierResponse> {
  const query: Record<string, string | boolean> = {};
  if (params?.dimensions) query.dimensions = params.dimensions;
  if (params?.includeBundled !== undefined) {
    query.includeBundled = params.includeBundled;
  }
  if (params?.vendor && params.vendor.trim().length > 0) {
    query.vendor = params.vendor.trim();
  }
  if (params?.reasoningOnly !== undefined) {
    query.reasoningOnly = params.reasoningOnly;
  }

  return client.get<ParetoFrontierResponse>(`${FALLBACK_SIMULATOR_BASE}/pareto`, {
    params: query,
    signal,
  });
}

export const complianceAndChaosApi = {
  generateComplianceExport,
  verifyComplianceBundle,
  runFallbackChaosSimulation,
  getFallbackParetoFrontier,
};
