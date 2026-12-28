/**
 * Shared TypeScript contracts, constants, and pure formatting/geometry helpers
 * for:
 * 1. Tamper-Evident Compliance Evidence Exporter (`ComplianceEvidenceExportModal`, BE-11)
 * 2. LLM Failover Chaos Simulator & Pareto Frontier (`FallbackChaosSimulatorPanel`, BE-12)
 *
 * Kept outside `src/api/` so `src/api/complianceAndChaos.ts` contains zero
 * top-level `interface` / `type` declarations (strict `check-web-type-drift`
 * compliance).
 */

// ── Compliance Evidence Exporter (BE-11) ───────────────────────────────────

export const COMPLIANCE_FRAMEWORKS = ['soc2', 'iso27001', 'general'] as const;
export type ComplianceFramework = (typeof COMPLIANCE_FRAMEWORKS)[number];

export const COMPLIANCE_EXPORT_FORMATS = ['json', 'markdown'] as const;
export type ComplianceExportFormat = (typeof COMPLIANCE_EXPORT_FORMATS)[number];

export const COMPLIANCE_RANGE_PRESETS = ['7d', '30d', '90d'] as const;
export type ComplianceRangePreset = (typeof COMPLIANCE_RANGE_PRESETS)[number];

export const COMPLIANCE_RANGE_DAYS: Readonly<Record<ComplianceRangePreset, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export const COMPLIANCE_PILLAR_KEYS = [
  'access_and_rbac',
  'human_in_the_loop_approvals',
  'high_risk_blocks_and_guardrails',
  'change_management_and_promotions',
] as const;

export type CompliancePillarKey = (typeof COMPLIANCE_PILLAR_KEYS)[number];

export type ComplianceEvidenceSource =
  | 'audit_logs'
  | 'agent_approvals'
  | 'approval_auto_policy_rules';

export type ComplianceRecordOutcome =
  | 'success'
  | 'failure'
  | 'denied'
  | 'pending'
  | 'tripped'
  | 'active';

export type ComplianceVerifyFailureReason =
  | 'invalid_chain_head'
  | 'out_of_order'
  | 'sequence_mismatch'
  | 'prev_hash_mismatch'
  | 'entry_hash_mismatch'
  | 'chain_head_mismatch'
  | 'invalid_record';

export interface CompliancePillarSummary {
  pillar: CompliancePillarKey;
  label: string;
  controlRefs: string[];
  count: number;
  failureOrDeniedCount: number;
  earliestAt: string | null;
  latestAt: string | null;
}

export interface ComplianceControlSummary {
  access_and_rbac: CompliancePillarSummary;
  human_in_the_loop_approvals: CompliancePillarSummary;
  high_risk_blocks_and_guardrails: CompliancePillarSummary;
  change_management_and_promotions: CompliancePillarSummary;
  totalClassified: number;
  unclassifiedCount: number;
}

export interface ComplianceSourceStatus {
  source: ComplianceEvidenceSource;
  available: boolean;
  fetchedCount: number;
  degradedReason?: string;
}

export interface ComplianceEvidenceRecord {
  sequence: number;
  id: string;
  source: ComplianceEvidenceSource;
  timestamp: string;
  pillar: CompliancePillarKey;
  action: string;
  actor: string;
  resource: string;
  resourceId: string | null;
  outcome: ComplianceRecordOutcome;
  summary: string;
  metadata: Record<string, unknown>;
  scrubbed: true;
  prevHash: string;
  entryHash: string;
}

export interface ComplianceEvidenceBundle {
  schemaVersion: 'compliance-evidence-bundle.v1';
  framework: ComplianceFramework;
  generatedAt: string;
  from: string;
  to: string;
  windowDays: number;
  chainAlgorithm: 'SHA-256';
  genesis: 'GENESIS';
  chainHeadSha256: string;
  recordCount: number;
  truncated: boolean;
  scrubbed: true;
  controlSummary: ComplianceControlSummary;
  sources: ComplianceSourceStatus[];
  degradedSources: string[];
  records: ComplianceEvidenceRecord[];
}

export interface GenerateComplianceExportPayload {
  from?: string;
  to?: string;
  days?: number;
  framework?: ComplianceFramework;
  format?: ComplianceExportFormat;
  domains?: string[];
  limit?: number;
}

export interface ComplianceExportGenerateResponse {
  schemaVersion: 'compliance-evidence-bundle.v1';
  framework: ComplianceFramework;
  format: ComplianceExportFormat;
  generatedAt: string;
  from: string;
  to: string;
  windowDays: number;
  chainAlgorithm: 'SHA-256';
  genesis: 'GENESIS';
  chainHeadSha256: string;
  contentSha256: string;
  recordCount: number;
  truncated: boolean;
  scrubbed: true;
  filename: string;
  mimeType: 'application/json' | 'text/markdown';
  controlSummary: ComplianceControlSummary;
  sources: ComplianceSourceStatus[];
  degradedSources: string[];
  content: string;
  bundle: ComplianceEvidenceBundle;
}

export interface VerifyComplianceBundlePayload {
  bundle?: Partial<ComplianceEvidenceBundle> & Record<string, unknown>;
  chainHeadSha256?: string;
  records?: unknown[];
  [key: string]: unknown;
}

export interface ComplianceExportVerifyResponse {
  valid: boolean;
  verifiedCount: number;
  totalRecords: number;
  chainAlgorithm: 'SHA-256';
  genesis: 'GENESIS';
  computedChainHeadSha256: string;
  expectedChainHeadSha256: string;
  firstMismatchIndex?: number;
  expectedHash?: string;
  actualHash?: string;
  reason?: ComplianceVerifyFailureReason;
  message: string;
}

export interface ComplianceEvidenceExportModalProps {
  open: boolean;
  canManage?: boolean;
  onClose: () => void;
}

// ── LLM Failover Chaos Simulator & Pareto Frontier (BE-12) ─────────────────

export const CHAOS_BUDGET_MODES = [
  'balanced',
  'cost_saver',
  'performance',
  'resilience_first',
] as const;

export type ChaosBudgetMode = (typeof CHAOS_BUDGET_MODES)[number];

export const DEFAULT_CHAOS_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
] as const;

export type SimulatedWorkloadKind =
  | 'alias'
  | 'purpose'
  | 'cognitive_slot'
  | 'custom';

export type SimulatedWorkloadStatus =
  | 'healthy_primary'
  | 'degraded_failover'
  | 'outage_503';

export type SimulatedHopFailureReason =
  | 'provider_disabled'
  | 'provider_inactive'
  | 'provider_denied'
  | 'provider_circuit_open'
  | 'model_rate_limited'
  | 'sla_latency_exceeded';

export interface CustomSimulatedHopInput {
  providerId: string;
  model: string;
  vendor?: string;
  estimatedCostPer1M?: number;
  estimatedLatencyMs?: number;
  capabilityTierScore?: number;
}

export interface CustomSimulatedWorkloadInput {
  id?: string;
  name: string;
  kind?: SimulatedWorkloadKind;
  chain: CustomSimulatedHopInput[];
  trafficWeight?: number;
  maxLatencyMs?: number;
  critical?: boolean;
  strategy?: string;
}

export interface RunFallbackSimulationPayload {
  disabledProviders?: string[];
  rateLimitedModels?: string[];
  latencyPenaltyByProviderMs?: Record<string, number>;
  budgetMode?: ChaosBudgetMode;
  includeLiveWorkloads?: boolean;
  workloads?: CustomSimulatedWorkloadInput[];
}

export interface SimulatedTargetRef {
  providerId: string;
  model: string;
  vendor: string;
  estimatedCostPer1M: number;
  estimatedLatencyMs: number;
  effectiveLatencyMs: number;
  capabilityTierScore: number;
}

export interface SimulatedHopEvaluation {
  hopIndex: number;
  providerId: string;
  model: string;
  vendor: string;
  role: 'primary' | 'fallback';
  available: boolean;
  failureReasons: SimulatedHopFailureReason[];
  estimatedCostPer1M: number;
  estimatedLatencyMs: number;
  effectiveLatencyMs: number;
  capabilityTierScore: number;
}

export interface SimulatedWorkloadResult {
  id: string;
  name: string;
  kind: SimulatedWorkloadKind;
  status: SimulatedWorkloadStatus;
  critical: boolean;
  trafficWeight: number;
  strategy: string;
  isSpof: boolean;
  singleVendorRisk: boolean;
  primaryTarget: SimulatedTargetRef | null;
  selectedTarget: SimulatedTargetRef | null;
  latencyDeltaMs: number;
  costDeltaPct: number;
  hops: SimulatedHopEvaluation[];
  remediationHint: string | null;
}

export interface SimulatorProviderSummary {
  id: string;
  label: string;
  vendor: string;
  enabled: boolean;
  deniedForUse: boolean;
  inCooldown: boolean;
  simulatedDisabled: boolean;
  injectedLatencyMs: number;
  models: string[];
}

export interface FallbackSimulationScenario {
  disabledProviders: string[];
  rateLimitedModels: string[];
  latencyPenaltyByProviderMs: Record<string, number>;
  budgetMode: ChaosBudgetMode;
}

export interface FallbackSimulationResponse {
  readOnly: true;
  configSource: 'live' | 'bundled_defaults' | 'custom_only';
  budgetMode: ChaosBudgetMode;
  resilienceScore: number;
  survivingPct: number;
  totalWorkloads: number;
  survivingCount: number;
  healthyPrimaryCount: number;
  degradedFailoverCount: number;
  outageCount: number;
  spofCount: number;
  projectedLatencyDeltaMs: number;
  projectedCostDeltaPct: number;
  workloads: SimulatedWorkloadResult[];
  remediationHints: string[];
  providers: SimulatorProviderSummary[];
  scenario: FallbackSimulationScenario;
  simulatedAt: string;
}

export type ParetoDimensions = '2d' | '3d';

export interface GetParetoFrontierParams {
  dimensions?: ParetoDimensions;
  includeBundled?: boolean;
  vendor?: string;
  reasoningOnly?: boolean;
}

export interface ParetoModelItem {
  id: string;
  providerId: string | null;
  model: string;
  vendor: string;
  family: string;
  source: 'configured' | 'bundled';
  active: boolean;
  estimatedCostPer1M: number;
  inputCostPer1M: number;
  outputCostPer1M: number;
  estimatedLatencyMs: number;
  latencySource: 'observed' | 'heuristic';
  capabilityTierScore: number;
  contextWindow: number;
  reasoningSupported: boolean;
  visionSupported: boolean;
  toolCallingSupported: boolean;
  paretoOptimal: boolean;
  dominatedBy: string[];
  valueScore: number;
}

export interface ParetoAvailableProvider {
  id: string;
  label: string;
  vendor: string;
  enabled: boolean;
}

export interface ParetoFrontierResponse {
  dimensions: ParetoDimensions;
  catalogVersion: string;
  items: ParetoModelItem[];
  optimalCount: number;
  dominatedCount: number;
  totalCount: number;
  availableProviders: ParetoAvailableProvider[];
  generatedAt: string;
}

export interface FallbackChaosSimulatorPanelProps {
  compact?: boolean;
}

// ── Pure Formatting & Calculation Helpers ──────────────────────────────────

/** Truncate a 64-char SHA-256 hex digest for compact display while preserving head & tail. */
export function shortenSha256(hash: string | null | undefined): string {
  const clean = (hash ?? '').trim();
  if (!clean) return '—';
  if (clean.length <= 20) return clean;
  return `${clean.slice(0, 12)}…${clean.slice(-8)}`;
}

/** Parse comma/newline-separated rate-limited model patterns into deduplicated strings. */
export function parseRateLimitedModelsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Format signed millisecond latency delta (`+420ms`, `-85ms`, `0ms`). */
export function formatSignedLatencyDeltaMs(deltaMs: number): string {
  if (!Number.isFinite(deltaMs)) return '—';
  const rounded = Math.round(deltaMs);
  if (rounded === 0) return '0ms';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  if (abs >= 1000) {
    return `${sign}${(abs / 1000).toFixed(2)}s`;
  }
  return `${sign}${abs}ms`;
}

/** Format signed percentage delta (`+14.5%`, `-22.0%`, `0%`). */
export function formatSignedPct(pct: number): string {
  if (!Number.isFinite(pct)) return '—';
  if (Math.abs(pct) < 0.05) return '0%';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

/** Format USD per 1M tokens cleanly. */
export function formatUsdPer1M(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return '—';
  if (usd === 0) return '$0.00';
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** Classify 0..100 resilience score into semantic visual tone. */
export function resilienceScoreTone(score: number): 'good' | 'warn' | 'bad' {
  if (score >= 80) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
}

/**
 * Extract the verifiable compliance bundle object from pasted/uploaded JSON text.
 * Supports:
 * - Raw downloaded JSON bundle (`{ chainHeadSha256, records, ... }`)
 * - Wrapped payload (`{ bundle: { chainHeadSha256, records, ... } }`)
 */
export function parseComplianceVerifyJson(
  rawText: string,
): { ok: true; payload: VerifyComplianceBundlePayload } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'not_object' };
    }
    const obj = parsed as Record<string, unknown>;
    if (
      obj.bundle &&
      typeof obj.bundle === 'object' &&
      !Array.isArray(obj.bundle)
    ) {
      return {
        ok: true,
        payload: {
          bundle: obj.bundle as Partial<ComplianceEvidenceBundle> &
            Record<string, unknown>,
        },
      };
    }
    return {
      ok: true,
      payload: obj as VerifyComplianceBundlePayload,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'invalid_json',
    };
  }
}

export interface ParetoChartPoint {
  item: ParetoModelItem;
  cx: number;
  cy: number;
  radius: number;
}

export interface ParetoChartGeometry {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  maxCost: number;
  maxLatency: number;
  xTicks: Array<{ value: number; x: number }>;
  yTicks: Array<{ value: number; y: number }>;
  points: ParetoChartPoint[];
  frontierPolyline: string;
}

/**
 * Pure deterministic layout for the zero-dependency Pareto Frontier SVG scatter plot.
 * X-axis = Cost (`estimatedCostPer1M`, lower is better -> left)
 * Y-axis = Latency (`estimatedLatencyMs`, lower is better -> bottom)
 */
export function computeParetoChartGeometry(
  items: ParetoModelItem[],
  dimensions: ParetoDimensions = '3d',
): ParetoChartGeometry {
  const width = 660;
  const height = 340;
  const padLeft = 64;
  const padRight = 28;
  const padTop = 24;
  const padBottom = 46;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const rawMaxCost = items.reduce(
    (acc, item) => Math.max(acc, Number.isFinite(item.estimatedCostPer1M) ? item.estimatedCostPer1M : 0),
    0,
  );
  const rawMaxLatency = items.reduce(
    (acc, item) => Math.max(acc, Number.isFinite(item.estimatedLatencyMs) ? item.estimatedLatencyMs : 0),
    0,
  );

  const maxCost = rawMaxCost > 0 ? Math.ceil(rawMaxCost * 1.15 * 10) / 10 : 10;
  const maxLatency = rawMaxLatency > 0 ? Math.ceil((rawMaxLatency * 1.15) / 100) * 100 : 2000;

  const mapX = (cost: number) =>
    padLeft + (Math.max(0, Math.min(maxCost, cost)) / maxCost) * plotW;
  const mapY = (latency: number) =>
    padTop + plotH - (Math.max(0, Math.min(maxLatency, latency)) / maxLatency) * plotH;

  const tickSteps = 4;
  const xTicks = Array.from({ length: tickSteps + 1 }, (_, i) => {
    const value = (maxCost * i) / tickSteps;
    return { value, x: mapX(value) };
  });
  const yTicks = Array.from({ length: tickSteps + 1 }, (_, i) => {
    const value = (maxLatency * i) / tickSteps;
    return { value, y: mapY(value) };
  });

  const points: ParetoChartPoint[] = items.map((item) => {
    const score = Number.isFinite(item.capabilityTierScore)
      ? Math.max(0, Math.min(100, item.capabilityTierScore))
      : 50;
    const baseR = item.paretoOptimal ? 7 : 5;
    const radius =
      dimensions === '3d'
        ? Math.round((baseR + (score / 100) * 3.5) * 10) / 10
        : baseR;
    return {
      item,
      cx: Math.round(mapX(item.estimatedCostPer1M) * 10) / 10,
      cy: Math.round(mapY(item.estimatedLatencyMs) * 10) / 10,
      radius,
    };
  });

  // Trace Pareto-optimal frontier in ascending cost order (breaking ties by ascending latency)
  const frontierPoints = points
    .filter((p) => p.item.paretoOptimal)
    .sort((a, b) =>
      a.item.estimatedCostPer1M !== b.item.estimatedCostPer1M
        ? a.item.estimatedCostPer1M - b.item.estimatedCostPer1M
        : a.item.estimatedLatencyMs - b.item.estimatedLatencyMs,
    );

  const frontierPolyline =
    frontierPoints.length >= 2
      ? frontierPoints.map((p) => `${p.cx},${p.cy}`).join(' ')
      : '';

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    maxCost,
    maxLatency,
    xTicks,
    yTicks,
    points,
    frontierPolyline,
  };
}
