// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1191 > 900、simulateFailoverChaos@L806 函数体 381 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BUNDLED_MODEL_CATALOG,
  matchBundledModel,
  matchModelGlobPattern,
  type BundledModelCatalogEntry,
} from "../catalog-sync/bundled-model-catalog";

/**
 * Pure Multi-Provider Failover Chaos Simulator & Cost/Latency Pareto Frontier Engine.
 *
 * Design principles (inspired by R3/R13 resilient enterprise routing):
 * - Zero NestJS, DB, Redis, or network side effects — 100% deterministic & testable.
 * - Evaluates every configured workload (gateway aliases, AI purpose fallback chains,
 *   cognitive slots, or inline custom what-if topologies) under injected failures
 *   (`disabledProviders`, `rateLimitedModels`, `latencyPenaltyByProviderMs`, `budgetMode`).
 * - Computes strict 2D/3D Pareto dominance over `(estimatedCostPer1M, estimatedLatencyMs,
 *   capabilityTierScore)` so FinOps/SRE teams can pick cost-latency-optimal fallbacks.
 */

export const SIMULATOR_BUDGET_MODES = [
  "balanced",
  "cost_saver",
  "performance",
  "resilience_first",
] as const;
export type SimulatorBudgetMode = (typeof SIMULATOR_BUDGET_MODES)[number];

export const PARETO_DIMENSIONS = ["3d", "2d"] as const;
export type ParetoDimensions = (typeof PARETO_DIMENSIONS)[number];

export const SIMULATION_WORKLOAD_KINDS = [
  "alias",
  "purpose",
  "cognitive_slot",
  "custom",
] as const;
export type SimulationWorkloadKind = (typeof SIMULATION_WORKLOAD_KINDS)[number];

export const SIMULATION_WORKLOAD_OUTCOMES = [
  "healthy_primary",
  "degraded_failover",
  "outage_503",
] as const;
export type SimulationWorkloadOutcome =
  (typeof SIMULATION_WORKLOAD_OUTCOMES)[number];

export const HOP_FAILURE_REASONS = [
  "provider_disabled",
  "provider_inactive",
  "provider_denied",
  "provider_circuit_open",
  "model_rate_limited",
  "sla_latency_exceeded",
] as const;
export type HopFailureReason = (typeof HOP_FAILURE_REASONS)[number];

export const MAX_SIMULATION_WORKLOADS = 100;
export const MAX_CHAIN_HOPS = 12;
export const MAX_LATENCY_PENALTY_MS = 120_000;
export const DEFAULT_BLENDED_INPUT_SHARE = 0.75;
export const DEFAULT_BLENDED_OUTPUT_SHARE = 0.25;

/** Provider catalog node fed into the chaos simulator. */
export interface SimulationProviderNode {
  id: string;
  label?: string;
  vendor?: string;
  enabled?: boolean;
  deniedForUse?: boolean;
  circuitOpen?: boolean;
  inCooldown?: boolean;
  baseLatencyMs?: number;
  models?: string[];
}

/** Single target hop inside a workload's failover chain. */
export interface SimulationChainHop {
  providerId: string;
  model: string;
  vendor?: string;
  /** Optional explicit blended cost (USD / 1M tokens). */
  estimatedCostPer1M?: number;
  /** Optional explicit baseline latency (ms). */
  estimatedLatencyMs?: number;
  /** Optional explicit capability tier score (0..100). */
  capabilityTierScore?: number;
  weight?: number;
  enabled?: boolean;
}

/** Workload specification (alias / AI purpose / cognitive slot / inline custom). */
export interface SimulationWorkloadSpec {
  id: string;
  name: string;
  kind: SimulationWorkloadKind;
  /** Ordered failover chain: index 0 is primary, indices 1..n are fallbacks. */
  chain: SimulationChainHop[];
  /** Relative traffic weight (>0, defaults to 1). */
  trafficWeight?: number;
  /** Optional latency SLA threshold (ms); exceeding fails the hop if alternatives exist. */
  maxLatencyMs?: number;
  /** True for safety-critical workloads (weighted 1.5x in resilience score). */
  critical?: boolean;
  /** Optional routing strategy label (e.g. weighted, sequential, cheapest, fastest). */
  strategy?: string;
}

export interface SimulateFailoverChaosInput {
  workloads: readonly SimulationWorkloadSpec[];
  providers?: readonly SimulationProviderNode[];
  disabledProviders?: readonly string[];
  rateLimitedModels?: readonly string[];
  latencyPenaltyByProviderMs?: Readonly<Record<string, number>>;
  budgetMode?: SimulatorBudgetMode;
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
  role: "primary" | "fallback";
  available: boolean;
  failureReasons: HopFailureReason[];
  estimatedCostPer1M: number;
  estimatedLatencyMs: number;
  effectiveLatencyMs: number;
  capabilityTierScore: number;
}

export interface SimulatedWorkloadResult {
  id: string;
  name: string;
  kind: SimulationWorkloadKind;
  status: SimulationWorkloadOutcome;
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

export interface SimulateFailoverChaosResult {
  budgetMode: SimulatorBudgetMode;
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
  scenario: {
    disabledProviders: string[];
    rateLimitedModels: string[];
    latencyPenaltyByProviderMs: Record<string, number>;
    budgetMode: SimulatorBudgetMode;
  };
}

/** Input candidate model for Pareto frontier evaluation. */
export interface ParetoModelInput {
  id: string;
  providerId: string | null;
  model: string;
  vendor: string;
  family: string;
  source: "configured" | "bundled";
  active: boolean;
  estimatedCostPer1M: number;
  inputCostPer1M: number;
  outputCostPer1M: number;
  estimatedLatencyMs: number;
  latencySource: "observed" | "heuristic";
  capabilityTierScore: number;
  contextWindow: number;
  reasoningSupported: boolean;
  visionSupported: boolean;
  toolCallingSupported: boolean;
}

export interface ParetoModelResult extends ParetoModelInput {
  paretoOptimal: boolean;
  dominatedBy: string[];
  valueScore: number;
}

export interface ParetoFrontierOptions {
  /** "3d" evaluates (cost, latency, capability); "2d" evaluates (cost, latency) only. */
  dimensions?: ParetoDimensions;
}

export interface ParetoFrontierResult {
  dimensions: ParetoDimensions;
  items: ParetoModelResult[];
  optimalCount: number;
  dominatedCount: number;
  totalCount: number;
}

export interface PriceOverrideUsdPer1M {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

// ── Numeric & normalization helpers ─────────────────────────────────────────

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeToken(raw: string | null | undefined): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function normalizeStringList(items?: readonly string[]): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = typeof raw === "string" ? raw.trim() : "";
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function normalizeLatencyPenaltyMap(
  raw?: Readonly<Record<string, number>>,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = normalizeToken(k);
    if (!key) continue;
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const bounded = Math.round(clamp(v, 0, MAX_LATENCY_PENALTY_MS));
    if (bounded > 0) {
      out[key] = bounded;
    }
  }
  return out;
}

// ── Vendor / Cost / Latency / Capability Heuristics ─────────────────────────

/** Infer logical model vendor from bundled catalog, model ID, or provider ID. */
export function inferModelVendor(
  providerId: string | null | undefined,
  model: string,
  catalogEntry?: BundledModelCatalogEntry | null,
): string {
  if (catalogEntry?.vendor) {
    return catalogEntry.vendor.trim().toLowerCase();
  }
  const m = normalizeToken(model);
  const p = normalizeToken(providerId);

  if (m.includes("claude")) return "anthropic";
  if (m.includes("gpt-") || /^o[134](-|$)/.test(m)) return "openai";
  if (m.includes("gemini")) return "google";
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("qwen")) return "qwen";
  if (m.includes("glm-")) return "zhipu";
  if (m.includes("llama")) return "meta";
  if (m.includes("mistral") || m.includes("mixtral")) return "mistral";

  if (p.includes("anthropic") || p.includes("claude")) return "anthropic";
  if (p.includes("openai") || p.includes("azure")) return "openai";
  if (p.includes("google") || p.includes("gemini") || p.includes("vertex")) {
    return "google";
  }
  if (p.includes("deepseek")) return "deepseek";
  if (p.includes("qwen") || p.includes("dashscope") || p.includes("aliyun")) {
    return "qwen";
  }
  if (p.includes("zhipu") || p.includes("glm")) return "zhipu";
  if (p.includes("ollama") || p.includes("vllm") || p.includes("local")) {
    return "local";
  }

  return p || "unknown";
}

/** Compute blended USD per 1M tokens (75% input / 25% output). */
export function estimateBlendedCostPer1M(
  model: string,
  providerId?: string | null,
  catalogEntry?: BundledModelCatalogEntry | null,
  priceOverride?: PriceOverrideUsdPer1M | null,
): {
  blendedUsdPer1M: number;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
} {
  if (
    priceOverride &&
    Number.isFinite(priceOverride.inputUsdPer1M) &&
    Number.isFinite(priceOverride.outputUsdPer1M) &&
    priceOverride.inputUsdPer1M >= 0 &&
    priceOverride.outputUsdPer1M >= 0
  ) {
    const inputUsdPer1M = round4(priceOverride.inputUsdPer1M);
    const outputUsdPer1M = round4(priceOverride.outputUsdPer1M);
    const blendedUsdPer1M = round4(
      inputUsdPer1M * DEFAULT_BLENDED_INPUT_SHARE +
        outputUsdPer1M * DEFAULT_BLENDED_OUTPUT_SHARE,
    );
    return { blendedUsdPer1M, inputUsdPer1M, outputUsdPer1M };
  }

  const entry = catalogEntry ?? matchBundledModel(model);
  if (entry) {
    const inputUsdPer1M = round4(entry.defaultInputMicroUsdPer1M / 1_000_000);
    const outputUsdPer1M = round4(entry.defaultOutputMicroUsdPer1M / 1_000_000);
    const blendedUsdPer1M = round4(
      inputUsdPer1M * DEFAULT_BLENDED_INPUT_SHARE +
        outputUsdPer1M * DEFAULT_BLENDED_OUTPUT_SHARE,
    );
    return { blendedUsdPer1M, inputUsdPer1M, outputUsdPer1M };
  }

  const vendor = inferModelVendor(providerId, model, null);
  if (vendor === "local") {
    return { blendedUsdPer1M: 0.05, inputUsdPer1M: 0.05, outputUsdPer1M: 0.05 };
  }
  return { blendedUsdPer1M: 1.5, inputUsdPer1M: 1.0, outputUsdPer1M: 3.0 };
}

/** Deterministic latency estimate (ms) based on model family/tier when live telemetry is absent. */
export function estimateCatalogLatencyMs(
  model: string,
  catalogEntry?: BundledModelCatalogEntry | null,
  providerId?: string | null,
): number {
  const entry = catalogEntry ?? matchBundledModel(model);
  const m = normalizeToken(model || entry?.modelPattern || "");
  const vendor = inferModelVendor(providerId, model, entry);

  if (m.includes("glm-4-flash")) return 360;
  if (m.includes("nano")) return 390;
  if (m.includes("gpt-4o-mini")) return 440;
  if (m.includes("gpt-4.1-mini")) return 510;
  if (m.includes("haiku")) return 520;
  if (
    m.includes("llama-3.1-8b") ||
    m.includes("llama-3.2") ||
    m.includes("8b")
  ) {
    return 460;
  }
  if (m.includes("gemini-2.5-flash")) return 620;
  if (m.includes("qwen3")) return 860;
  if (m.includes("deepseek-chat")) return 780;
  if (m.includes("qwen-vl")) return 820;
  if (m.includes("glm-4v")) return 880;
  if (m.includes("glm-4")) return 740;
  if (m.includes("qwen-max")) return 1_080;
  if (m.includes("qwen")) return 720;
  if (m.includes("gpt-4.1")) return 960;
  if (m.includes("gpt-4o")) return 920;
  if (m.includes("claude-3-5")) return 1_050;
  if (m.includes("claude-3-7")) return 1_420;
  if (m.includes("claude-sonnet-4")) return 1_320;
  if (m.includes("claude-opus-4")) return 2_350;
  if (m.includes("gemini-2.5-pro") || m.includes("gemini-2.5")) return 1_350;
  if (m.includes("o4-mini")) return 1_180;
  if (m.includes("o3-mini")) return 1_260;
  if (m.includes("o3")) return 1_850;
  if (m.includes("deepseek-reasoner")) return 1_780;
  if (m.includes("70b")) return 980;
  if (vendor === "local") return 650;

  if (entry?.reasoningSupported) {
    return entry.effortLevels.includes("max") ? 2_200 : 1_550;
  }
  return 850;
}

/** Deterministic capability tier score (0..100) derived from model capability metadata. */
export function computeCapabilityTierScore(
  model: string,
  catalogEntry?: BundledModelCatalogEntry | null,
): number {
  const entry = catalogEntry ?? matchBundledModel(model);
  const m = normalizeToken(model || entry?.modelPattern || "");

  let score = 42;
  if (entry) {
    if (entry.toolCallingSupported) score += 8;
    if (entry.visionSupported) score += 7;
    if (entry.promptCacheSupported) score += 5;
    if (entry.reasoningSupported) score += 14;

    if (entry.effortLevels.includes("max")) score += 8;
    else if (entry.effortLevels.length >= 3) score += 4;
    else if (entry.effortLevels.length >= 1) score += 2;

    if (entry.contextWindow >= 1_000_000) score += 8;
    else if (entry.contextWindow >= 200_000) score += 5;
    else if (entry.contextWindow >= 128_000) score += 3;
    else if (entry.contextWindow >= 32_000) score += 1;

    if (entry.maxOutputTokens >= 64_000) score += 4;
    else if (entry.maxOutputTokens >= 16_000) score += 2;
    else if (entry.maxOutputTokens >= 8_192) score += 1;
  } else {
    // Unknown model fallback baseline
    score = 58;
  }

  // Tier refinement by model class token (flagship vs mid vs ultra-light)
  if (m.includes("opus")) score += 6;
  else if (
    m.includes("claude-sonnet-4") ||
    m.includes("gemini-2.5-pro") ||
    (m.startsWith("o3") && !m.includes("mini"))
  ) {
    score += 5;
  } else if (
    m.includes("claude-3-7") ||
    m.includes("deepseek-reasoner") ||
    m.includes("o4-mini") ||
    m.includes("o3-mini") ||
    (m.includes("gpt-4.1") && !m.includes("mini") && !m.includes("nano")) ||
    (m.includes("gpt-4o") && !m.includes("mini"))
  ) {
    score += 4;
  } else if (
    m.includes("qwen-max") ||
    m.includes("qwen3") ||
    m.includes("gemini-2.5-flash") ||
    (m.includes("claude-3-5") && !m.includes("haiku")) ||
    m.includes("70b")
  ) {
    score += 2;
  } else if (m.includes("flash") && m.includes("glm")) {
    score -= 2;
  }

  return Math.round(clamp(score, 0, 100));
}

/** Check if a target `(providerId, model)` matches any rate-limited pattern (exact or glob). */
export function isModelRateLimited(
  providerId: string,
  model: string,
  rateLimitedPatterns: readonly string[],
): boolean {
  if (rateLimitedPatterns.length === 0) return false;
  const p = normalizeToken(providerId);
  const m = normalizeToken(model);
  const qualified = p ? `${p}/${m}` : m;
  const bareSlashIdx = m.lastIndexOf("/");
  const bare = bareSlashIdx >= 0 ? m.slice(bareSlashIdx + 1) : m;

  for (const rawPattern of rateLimitedPatterns) {
    const pat = normalizeToken(rawPattern);
    if (!pat) continue;
    if (pat === m || pat === bare || pat === qualified) {
      return true;
    }
    if (pat.includes("*")) {
      if (
        matchModelGlobPattern(pat, qualified) ||
        matchModelGlobPattern(pat, m) ||
        matchModelGlobPattern(pat, bare)
      ) {
        return true;
      }
    }
  }
  return false;
}

// ── Fail-Open Bundled Default Topology (when live config is empty) ──────────

export function buildDefaultBundledProviders(): SimulationProviderNode[] {
  return [
    {
      id: "openai",
      label: "OpenAI (Bundled Default)",
      vendor: "openai",
      enabled: true,
      models: ["gpt-4.1-mini", "gpt-4o-mini", "o4-mini"],
    },
    {
      id: "anthropic",
      label: "Anthropic (Bundled Default)",
      vendor: "anthropic",
      enabled: true,
      models: ["claude-sonnet-4", "claude-3-5-haiku"],
    },
    {
      id: "deepseek",
      label: "DeepSeek (Bundled Default)",
      vendor: "deepseek",
      enabled: true,
      models: ["deepseek-chat", "deepseek-reasoner"],
    },
    {
      id: "google",
      label: "Google Gemini (Bundled Default)",
      vendor: "google",
      enabled: true,
      models: ["gemini-2.5-flash", "gemini-2.5-pro"],
    },
  ];
}

export function buildDefaultBundledWorkloads(): SimulationWorkloadSpec[] {
  return [
    {
      id: "alias:fast",
      name: "fast",
      kind: "alias",
      strategy: "fastest",
      trafficWeight: 3,
      chain: [
        { providerId: "openai", model: "gpt-4o-mini" },
        { providerId: "google", model: "gemini-2.5-flash" },
        { providerId: "deepseek", model: "deepseek-chat" },
      ],
    },
    {
      id: "alias:balanced",
      name: "balanced",
      kind: "alias",
      strategy: "weighted",
      trafficWeight: 4,
      chain: [
        { providerId: "anthropic", model: "claude-sonnet-4" },
        { providerId: "openai", model: "gpt-4.1-mini" },
        { providerId: "google", model: "gemini-2.5-pro" },
      ],
    },
    {
      id: "alias:reasoning",
      name: "reasoning",
      kind: "alias",
      strategy: "sequential",
      trafficWeight: 2,
      critical: true,
      chain: [
        { providerId: "openai", model: "o4-mini" },
        { providerId: "deepseek", model: "deepseek-reasoner" },
      ],
    },
    {
      id: "cognitive_slot:auto_review",
      name: "auto_review",
      kind: "cognitive_slot",
      strategy: "safety_floor",
      trafficWeight: 1,
      critical: true,
      chain: [
        { providerId: "anthropic", model: "claude-sonnet-4" },
        { providerId: "google", model: "gemini-2.5-pro" },
      ],
    },
  ];
}

// ── Failover Chaos Simulator Engine ─────────────────────────────────────────

function computeCostDeltaPct(
  baselineCost: number,
  selectedCost: number,
): number {
  if (!Number.isFinite(baselineCost) || !Number.isFinite(selectedCost)) {
    return 0;
  }
  if (baselineCost <= 0) {
    return selectedCost > 0 ? 100 : 0;
  }
  return round2(((selectedCost - baselineCost) / baselineCost) * 100);
}

function toTargetRef(hop: SimulatedHopEvaluation): SimulatedTargetRef {
  return {
    providerId: hop.providerId,
    model: hop.model,
    vendor: hop.vendor,
    estimatedCostPer1M: hop.estimatedCostPer1M,
    estimatedLatencyMs: hop.estimatedLatencyMs,
    effectiveLatencyMs: hop.effectiveLatencyMs,
    capabilityTierScore: hop.capabilityTierScore,
  };
}

function workloadKindLabel(kind: SimulationWorkloadKind): string {
  switch (kind) {
    case "alias":
      return "alias";
    case "purpose":
      return "purpose route";
    case "cognitive_slot":
      return "cognitive slot";
    case "custom":
      return "workload";
  }
}

function selectFallbackHop(
  survivingFallbacks: readonly SimulatedHopEvaluation[],
  primary: SimulatedHopEvaluation,
  budgetMode: SimulatorBudgetMode,
): SimulatedHopEvaluation {
  if (survivingFallbacks.length === 1 || budgetMode === "balanced") {
    return survivingFallbacks[0];
  }

  const sorted = [...survivingFallbacks];
  if (budgetMode === "cost_saver") {
    sorted.sort(
      (a, b) =>
        a.estimatedCostPer1M - b.estimatedCostPer1M ||
        a.effectiveLatencyMs - b.effectiveLatencyMs ||
        b.capabilityTierScore - a.capabilityTierScore ||
        a.hopIndex - b.hopIndex,
    );
    return sorted[0];
  }

  if (budgetMode === "performance") {
    sorted.sort(
      (a, b) =>
        a.effectiveLatencyMs - b.effectiveLatencyMs ||
        b.capabilityTierScore - a.capabilityTierScore ||
        a.estimatedCostPer1M - b.estimatedCostPer1M ||
        a.hopIndex - b.hopIndex,
    );
    return sorted[0];
  }

  // resilience_first: prefer cross-vendor, then cross-provider, then higher capability
  sorted.sort((a, b) => {
    const aCrossVendor = a.vendor !== primary.vendor ? 0 : 1;
    const bCrossVendor = b.vendor !== primary.vendor ? 0 : 1;
    if (aCrossVendor !== bCrossVendor) return aCrossVendor - bCrossVendor;
    const aCrossProvider =
      normalizeToken(a.providerId) !== normalizeToken(primary.providerId)
        ? 0
        : 1;
    const bCrossProvider =
      normalizeToken(b.providerId) !== normalizeToken(primary.providerId)
        ? 0
        : 1;
    if (aCrossProvider !== bCrossProvider) {
      return aCrossProvider - bCrossProvider;
    }
    return (
      b.capabilityTierScore - a.capabilityTierScore ||
      a.effectiveLatencyMs - b.effectiveLatencyMs ||
      a.hopIndex - b.hopIndex
    );
  });
  return sorted[0];
}

function scoreWorkloadResilience(
  result: Omit<SimulatedWorkloadResult, "remediationHint">,
): number {
  if (result.status === "outage_503") {
    return 0;
  }

  if (result.status === "healthy_primary") {
    let score = 100;
    if (result.latencyDeltaMs > 0) {
      score -= Math.min(20, Math.round((result.latencyDeltaMs / 2_000) * 15));
    }
    if (result.isSpof) {
      score -= 15;
    } else if (result.singleVendorRisk) {
      score -= 5;
    }
    return clamp(score, 50, 100);
  }

  // degraded_failover
  let score = 72;
  if (result.latencyDeltaMs > 0) {
    score -= Math.min(18, Math.round((result.latencyDeltaMs / 2_000) * 12));
  }
  if (result.costDeltaPct > 50) {
    score -= Math.min(12, Math.round(((result.costDeltaPct - 50) / 200) * 12));
  }
  if (result.primaryTarget && result.selectedTarget) {
    const capabilityDrop =
      result.primaryTarget.capabilityTierScore -
      result.selectedTarget.capabilityTierScore;
    if (capabilityDrop > 15) {
      score -= Math.min(10, Math.round((capabilityDrop - 15) / 3));
    }
  }
  return clamp(score, 35, 80);
}

function buildWorkloadRemediationHint(
  result: Omit<SimulatedWorkloadResult, "remediationHint">,
): string | null {
  const kindText = workloadKindLabel(result.kind);
  const primaryProvider = result.primaryTarget?.providerId ?? "unknown";
  const primaryVendor = result.primaryTarget?.vendor ?? "unknown";

  if (result.status === "outage_503") {
    if (result.hops.length === 0) {
      return `Configure at least two cross-vendor providers for ${kindText} \`${result.name}\` (currently has no active targets)`;
    }
    if (result.isSpof) {
      return `Add cross-vendor fallback for ${kindText} \`${result.name}\` (currently single-provider SPOF on \`${primaryProvider}\`)`;
    }
    const hasRateLimit = result.hops.some((h) =>
      h.failureReasons.includes("model_rate_limited"),
    );
    if (hasRateLimit) {
      return `Add an unaffected cross-vendor fallback model for ${kindText} \`${result.name}\` (all configured targets were blocked or rate-limited)`;
    }
    const failedProviders = [
      ...new Set(result.hops.map((h) => h.providerId)),
    ].join(", ");
    return `Add a resilient cross-vendor fallback for ${kindText} \`${result.name}\` outside failed providers (${failedProviders})`;
  }

  if (result.status === "degraded_failover" && result.selectedTarget) {
    if (result.costDeltaPct >= 50) {
      return `Failover for ${kindText} \`${result.name}\` increases projected cost by +${result.costDeltaPct}% (${result.primaryTarget?.model} -> ${result.selectedTarget.model}); consider a Pareto-optimal fallback`;
    }
    if (result.latencyDeltaMs >= 800) {
      return `Failover for ${kindText} \`${result.name}\` adds +${result.latencyDeltaMs}ms latency; add a lower-latency fallback candidate`;
    }
    if (result.singleVendorRisk) {
      return `All fallback hops for ${kindText} \`${result.name}\` share vendor \`${primaryVendor}\`; add a second vendor to reduce correlated outage risk`;
    }
    return null;
  }

  // healthy_primary structural checks
  if (result.isSpof) {
    return `Add cross-vendor fallback for ${kindText} \`${result.name}\` (currently single-provider SPOF on \`${primaryProvider}\`)`;
  }
  if (result.singleVendorRisk) {
    return `Diversify ${kindText} \`${result.name}\` beyond single vendor \`${primaryVendor}\` to avoid vendor-wide blast radius`;
  }
  if (result.latencyDeltaMs >= 1_000) {
    return `Injected +${result.latencyDeltaMs}ms latency spike on \`${primaryProvider}\` degrades ${kindText} \`${result.name}\`; configure a latency SLA to trigger faster failover`;
  }
  return null;
}

/**
 * Pure failover chaos simulator.
 * Evaluates every workload's primary + fallback chain under injected failures
 * with zero mutation and zero external I/O.
 */
export function simulateFailoverChaos(
  input: SimulateFailoverChaosInput,
): SimulateFailoverChaosResult {
  const budgetMode: SimulatorBudgetMode = SIMULATOR_BUDGET_MODES.includes(
    input.budgetMode as SimulatorBudgetMode,
  )
    ? (input.budgetMode as SimulatorBudgetMode)
    : "balanced";

  const disabledProviders = normalizeStringList(input.disabledProviders);
  const disabledSet = new Set(disabledProviders.map((p) => p.toLowerCase()));
  const rateLimitedModels = normalizeStringList(input.rateLimitedModels);
  const latencyPenaltyByProviderMs = normalizeLatencyPenaltyMap(
    input.latencyPenaltyByProviderMs,
  );

  // Build provider lookup table from explicit providers + hops referenced by workloads
  const providerMap = new Map<string, SimulationProviderNode>();
  for (const p of input.providers ?? []) {
    const id = (p.id ?? "").trim();
    if (!id) continue;
    const key = id.toLowerCase();
    const existing = providerMap.get(key);
    const mergedModels = normalizeStringList([
      ...(existing?.models ?? []),
      ...(p.models ?? []),
    ]);
    providerMap.set(key, {
      ...existing,
      ...p,
      id,
      vendor:
        p.vendor?.trim().toLowerCase() ||
        existing?.vendor ||
        inferModelVendor(id, mergedModels[0] ?? "", null),
      models: mergedModels,
    });
  }

  const workloads = (input.workloads ?? []).slice(0, MAX_SIMULATION_WORKLOADS);
  for (const w of workloads) {
    for (const hop of (w.chain ?? []).slice(0, MAX_CHAIN_HOPS)) {
      const pid = (hop.providerId ?? "").trim();
      const model = (hop.model ?? "").trim();
      if (!pid) continue;
      const key = pid.toLowerCase();
      const existing = providerMap.get(key);
      const entry = matchBundledModel(model);
      const vendor =
        hop.vendor?.trim().toLowerCase() ||
        existing?.vendor ||
        inferModelVendor(pid, model, entry);
      if (!existing) {
        providerMap.set(key, {
          id: pid,
          label: pid,
          vendor,
          enabled: true,
          deniedForUse: false,
          circuitOpen: false,
          inCooldown: false,
          models: model ? [model] : [],
        });
      } else if (model) {
        const models = normalizeStringList([...(existing.models ?? []), model]);
        existing.models = models;
      }
    }
  }

  const workloadResults: SimulatedWorkloadResult[] = [];
  const remediationHints: string[] = [];
  const hintSeen = new Set<string>();

  const pushHint = (hint: string | null) => {
    if (!hint) return;
    if (!hintSeen.has(hint)) {
      hintSeen.add(hint);
      remediationHints.push(hint);
    }
  };

  let healthyPrimaryCount = 0;
  let degradedFailoverCount = 0;
  let outageCount = 0;
  let spofCount = 0;

  let weightedResilienceSum = 0;
  let totalResilienceWeight = 0;
  let survivingLatencyWeightedSum = 0;
  let survivingTrafficWeightSum = 0;
  let survivingBaselineCostWeightedSum = 0;
  let survivingProjectedCostWeightedSum = 0;

  for (const w of workloads) {
    const trafficWeight =
      typeof w.trafficWeight === "number" &&
      Number.isFinite(w.trafficWeight) &&
      w.trafficWeight > 0
        ? round2(w.trafficWeight)
        : 1;
    const critical = Boolean(w.critical);
    const strategy = (w.strategy ?? "sequential").trim() || "sequential";
    const rawHops = (w.chain ?? []).slice(0, MAX_CHAIN_HOPS);

    const evaluatedHops: SimulatedHopEvaluation[] = rawHops.map((hop, idx) => {
      const providerId = (hop.providerId ?? "").trim();
      const providerKey = providerId.toLowerCase();
      const model = (hop.model ?? "").trim();
      const catalogEntry = matchBundledModel(model);
      const providerNode = providerMap.get(providerKey);
      const vendor =
        hop.vendor?.trim().toLowerCase() ||
        providerNode?.vendor ||
        inferModelVendor(providerId, model, catalogEntry);

      const estimatedCostPer1M =
        typeof hop.estimatedCostPer1M === "number" &&
        Number.isFinite(hop.estimatedCostPer1M) &&
        hop.estimatedCostPer1M >= 0
          ? round4(hop.estimatedCostPer1M)
          : estimateBlendedCostPer1M(model, providerId, catalogEntry)
              .blendedUsdPer1M;

      const estimatedLatencyMs =
        typeof hop.estimatedLatencyMs === "number" &&
        Number.isFinite(hop.estimatedLatencyMs) &&
        hop.estimatedLatencyMs > 0
          ? Math.round(hop.estimatedLatencyMs)
          : typeof providerNode?.baseLatencyMs === "number" &&
              Number.isFinite(providerNode.baseLatencyMs) &&
              providerNode.baseLatencyMs > 0
            ? Math.round(providerNode.baseLatencyMs)
            : estimateCatalogLatencyMs(model, catalogEntry, providerId);

      const injectedPenalty =
        latencyPenaltyByProviderMs[providerKey] ??
        latencyPenaltyByProviderMs[vendor] ??
        0;
      const effectiveLatencyMs = estimatedLatencyMs + injectedPenalty;

      const capabilityTierScore =
        typeof hop.capabilityTierScore === "number" &&
        Number.isFinite(hop.capabilityTierScore)
          ? Math.round(clamp(hop.capabilityTierScore, 0, 100))
          : computeCapabilityTierScore(model, catalogEntry);

      const failureReasons: HopFailureReason[] = [];
      if (disabledSet.has(providerKey) || disabledSet.has(vendor)) {
        failureReasons.push("provider_disabled");
      }
      if (hop.enabled === false || providerNode?.enabled === false) {
        failureReasons.push("provider_inactive");
      }
      if (providerNode?.deniedForUse === true) {
        failureReasons.push("provider_denied");
      }
      if (providerNode?.circuitOpen === true) {
        failureReasons.push("provider_circuit_open");
      }
      if (isModelRateLimited(providerId, model, rateLimitedModels)) {
        failureReasons.push("model_rate_limited");
      }
      if (
        typeof w.maxLatencyMs === "number" &&
        Number.isFinite(w.maxLatencyMs) &&
        w.maxLatencyMs > 0 &&
        effectiveLatencyMs > w.maxLatencyMs
      ) {
        failureReasons.push("sla_latency_exceeded");
      }

      return {
        hopIndex: idx,
        providerId,
        model,
        vendor,
        role: idx === 0 ? "primary" : "fallback",
        available: failureReasons.length === 0,
        failureReasons,
        estimatedCostPer1M,
        estimatedLatencyMs,
        effectiveLatencyMs,
        capabilityTierScore,
      };
    });

    const distinctProviders = new Set(
      evaluatedHops
        .filter((h) => h.providerId.length > 0)
        .map((h) => h.providerId.toLowerCase()),
    );
    const distinctVendors = new Set(
      evaluatedHops
        .filter((h) => h.vendor.length > 0)
        .map((h) => h.vendor.toLowerCase()),
    );
    const isSpof = distinctProviders.size <= 1;
    const singleVendorRisk = distinctVendors.size <= 1;
    if (isSpof) {
      spofCount += 1;
    }

    const primaryHop = evaluatedHops[0] ?? null;
    const primaryTarget = primaryHop ? toTargetRef(primaryHop) : null;

    let status: SimulationWorkloadOutcome;
    let selectedTarget: SimulatedTargetRef | null = null;
    let latencyDeltaMs = 0;
    let costDeltaPct = 0;

    if (!primaryHop) {
      status = "outage_503";
      outageCount += 1;
    } else if (primaryHop.available) {
      status = "healthy_primary";
      selectedTarget = toTargetRef(primaryHop);
      latencyDeltaMs = round2(
        primaryHop.effectiveLatencyMs - primaryHop.estimatedLatencyMs,
      );
      costDeltaPct = 0;
      healthyPrimaryCount += 1;
    } else {
      const survivingFallbacks = evaluatedHops
        .slice(1)
        .filter((h) => h.available);
      if (survivingFallbacks.length === 0) {
        status = "outage_503";
        selectedTarget = null;
        latencyDeltaMs = 0;
        costDeltaPct = 0;
        outageCount += 1;
      } else {
        const chosen = selectFallbackHop(
          survivingFallbacks,
          primaryHop,
          budgetMode,
        );
        status = "degraded_failover";
        selectedTarget = toTargetRef(chosen);
        latencyDeltaMs = round2(
          chosen.effectiveLatencyMs - primaryHop.estimatedLatencyMs,
        );
        costDeltaPct = computeCostDeltaPct(
          primaryHop.estimatedCostPer1M,
          chosen.estimatedCostPer1M,
        );
        degradedFailoverCount += 1;
      }
    }

    const partialResult: Omit<SimulatedWorkloadResult, "remediationHint"> = {
      id: w.id,
      name: w.name,
      kind: w.kind,
      status,
      critical,
      trafficWeight,
      strategy,
      isSpof,
      singleVendorRisk,
      primaryTarget,
      selectedTarget,
      latencyDeltaMs,
      costDeltaPct,
      hops: evaluatedHops,
    };

    const remediationHint = buildWorkloadRemediationHint(partialResult);
    workloadResults.push({
      ...partialResult,
      remediationHint,
    });

    const resilienceWeight = trafficWeight * (critical ? 1.5 : 1);
    weightedResilienceSum +=
      scoreWorkloadResilience(partialResult) * resilienceWeight;
    totalResilienceWeight += resilienceWeight;

    if (status !== "outage_503" && primaryTarget && selectedTarget) {
      survivingLatencyWeightedSum += latencyDeltaMs * trafficWeight;
      survivingTrafficWeightSum += trafficWeight;
      survivingBaselineCostWeightedSum +=
        primaryTarget.estimatedCostPer1M * trafficWeight;
      survivingProjectedCostWeightedSum +=
        selectedTarget.estimatedCostPer1M * trafficWeight;
    }
  }

  // Order remediation hints by severity: outages first, then degraded, then healthy SPOFs
  const orderedForHints = [...workloadResults].sort((a, b) => {
    const rank = (s: SimulationWorkloadOutcome) =>
      s === "outage_503" ? 0 : s === "degraded_failover" ? 1 : 2;
    return (
      rank(a.status) - rank(b.status) ||
      Number(b.critical) - Number(a.critical) ||
      b.trafficWeight - a.trafficWeight
    );
  });
  for (const w of orderedForHints) {
    pushHint(w.remediationHint);
  }
  if (workloads.length === 0) {
    pushHint(
      "No workloads configured for simulation; add gateway aliases or pass inline custom workloads to validate failover coverage",
    );
  }

  const totalWorkloads = workloadResults.length;
  const survivingCount = healthyPrimaryCount + degradedFailoverCount;
  const survivingPct =
    totalWorkloads === 0
      ? 100
      : round2((survivingCount / totalWorkloads) * 100);

  const resilienceScore =
    totalResilienceWeight === 0
      ? 100
      : Math.round(
          clamp(weightedResilienceSum / totalResilienceWeight, 0, 100),
        );

  const projectedLatencyDeltaMs =
    survivingTrafficWeightSum > 0
      ? round2(survivingLatencyWeightedSum / survivingTrafficWeightSum)
      : 0;

  const projectedCostDeltaPct =
    survivingTrafficWeightSum > 0
      ? computeCostDeltaPct(
          survivingBaselineCostWeightedSum,
          survivingProjectedCostWeightedSum,
        )
      : 0;

  const providers: SimulatorProviderSummary[] = [...providerMap.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((p) => {
      const pidLower = p.id.toLowerCase();
      const vendor =
        p.vendor ?? inferModelVendor(p.id, p.models?.[0] ?? "", null);
      const simulatedDisabled =
        disabledSet.has(pidLower) || disabledSet.has(vendor.toLowerCase());
      const injectedLatencyMs =
        latencyPenaltyByProviderMs[pidLower] ??
        latencyPenaltyByProviderMs[vendor.toLowerCase()] ??
        0;
      return {
        id: p.id,
        label: p.label?.trim() || p.id,
        vendor,
        enabled: p.enabled !== false,
        deniedForUse: Boolean(p.deniedForUse),
        inCooldown: Boolean(p.inCooldown || p.circuitOpen),
        simulatedDisabled,
        injectedLatencyMs,
        models: [...(p.models ?? [])].sort(),
      };
    });

  return {
    budgetMode,
    resilienceScore,
    survivingPct,
    totalWorkloads,
    survivingCount,
    healthyPrimaryCount,
    degradedFailoverCount,
    outageCount,
    spofCount,
    projectedLatencyDeltaMs,
    projectedCostDeltaPct,
    workloads: workloadResults,
    remediationHints,
    providers,
    scenario: {
      disabledProviders,
      rateLimitedModels,
      latencyPenaltyByProviderMs,
      budgetMode,
    },
  };
}

// ── Pareto Frontier Engine ──────────────────────────────────────────────────

/**
 * Determine whether model `a` strictly Pareto-dominates model `b`:
 * - Lower `estimatedCostPer1M` is better (minimize)
 * - Lower `estimatedLatencyMs` is better (minimize)
 * - Higher `capabilityTierScore` is better (maximize; included in "3d" mode)
 */
export function strictlyDominates(
  a: Pick<
    ParetoModelInput,
    "estimatedCostPer1M" | "estimatedLatencyMs" | "capabilityTierScore"
  >,
  b: Pick<
    ParetoModelInput,
    "estimatedCostPer1M" | "estimatedLatencyMs" | "capabilityTierScore"
  >,
  dimensions: ParetoDimensions = "3d",
): boolean {
  const costNoWorse = a.estimatedCostPer1M <= b.estimatedCostPer1M;
  const latencyNoWorse = a.estimatedLatencyMs <= b.estimatedLatencyMs;
  if (!costNoWorse || !latencyNoWorse) return false;

  if (dimensions === "2d") {
    return (
      a.estimatedCostPer1M < b.estimatedCostPer1M ||
      a.estimatedLatencyMs < b.estimatedLatencyMs
    );
  }

  const capNoWorse = a.capabilityTierScore >= b.capabilityTierScore;
  if (!capNoWorse) return false;

  return (
    a.estimatedCostPer1M < b.estimatedCostPer1M ||
    a.estimatedLatencyMs < b.estimatedLatencyMs ||
    a.capabilityTierScore > b.capabilityTierScore
  );
}

/**
 * Compute 2D or 3D Pareto frontier over `(estimatedCostPer1M, estimatedLatencyMs,
 * capabilityTierScore)`. Marks each model with `paretoOptimal` and `dominatedBy[]`.
 */
export function computeModelParetoFrontier(
  models: readonly ParetoModelInput[],
  options?: ParetoFrontierOptions,
): ParetoFrontierResult {
  const dimensions: ParetoDimensions =
    options?.dimensions === "2d" ? "2d" : "3d";

  if (models.length === 0) {
    return {
      dimensions,
      items: [],
      optimalCount: 0,
      dominatedCount: 0,
      totalCount: 0,
    };
  }

  // Compute normalization bounds for composite FinOps valueScore (0..100)
  const costs = models.map((m) => Math.max(0, m.estimatedCostPer1M));
  const latencies = models.map((m) => Math.max(1, m.estimatedLatencyMs));
  const minLogCost = Math.min(...costs.map((c) => Math.log10(c + 0.01)));
  const maxLogCost = Math.max(...costs.map((c) => Math.log10(c + 0.01)));
  const minLatency = Math.min(...latencies);
  const maxLatency = Math.max(...latencies);

  const items: ParetoModelResult[] = models.map((candidate, idx) => {
    const dominatedBy: string[] = [];
    for (let j = 0; j < models.length; j += 1) {
      if (idx === j) continue;
      const other = models[j];
      if (strictlyDominates(other, candidate, dimensions)) {
        dominatedBy.push(other.id);
      }
    }
    dominatedBy.sort((a, b) => a.localeCompare(b));
    const paretoOptimal = dominatedBy.length === 0;

    // Normalized cost efficiency (cheaper -> closer to 100)
    const logCost = Math.log10(
      Math.max(0, candidate.estimatedCostPer1M) + 0.01,
    );
    const costScore =
      maxLogCost > minLogCost
        ? (1 - (logCost - minLogCost) / (maxLogCost - minLogCost)) * 100
        : 100;
    // Normalized latency efficiency (faster -> closer to 100)
    const lat = Math.max(1, candidate.estimatedLatencyMs);
    const latencyScore =
      maxLatency > minLatency
        ? (1 - (lat - minLatency) / (maxLatency - minLatency)) * 100
        : 100;
    const capScore = clamp(candidate.capabilityTierScore, 0, 100);

    const rawValue =
      dimensions === "2d"
        ? costScore * 0.55 + latencyScore * 0.45
        : costScore * 0.35 + latencyScore * 0.25 + capScore * 0.4;

    return {
      ...candidate,
      estimatedCostPer1M: round4(candidate.estimatedCostPer1M),
      inputCostPer1M: round4(candidate.inputCostPer1M),
      outputCostPer1M: round4(candidate.outputCostPer1M),
      estimatedLatencyMs: Math.round(candidate.estimatedLatencyMs),
      capabilityTierScore: Math.round(capScore),
      paretoOptimal,
      dominatedBy,
      valueScore: Math.round(clamp(rawValue, 0, 100)),
    };
  });

  // Sort: Pareto-optimal first, then active configured models, then highest valueScore, then cheapest
  items.sort(
    (a, b) =>
      Number(b.paretoOptimal) - Number(a.paretoOptimal) ||
      Number(b.active) - Number(a.active) ||
      b.valueScore - a.valueScore ||
      a.estimatedCostPer1M - b.estimatedCostPer1M ||
      a.id.localeCompare(b.id),
  );

  let optimalCount = 0;
  for (const item of items) {
    if (item.paretoOptimal) optimalCount += 1;
  }

  return {
    dimensions,
    items,
    optimalCount,
    dominatedCount: items.length - optimalCount,
    totalCount: items.length,
  };
}

/** Build baseline Pareto candidate list from the air-gap-safe bundled catalog. */
export function buildBundledParetoCandidates(): ParetoModelInput[] {
  const out: ParetoModelInput[] = [];
  const seen = new Set<string>();

  for (const entry of BUNDLED_MODEL_CATALOG) {
    // Strip trailing wildcard for clean representative model display (skip overly broad catch-alls if more specific exists)
    const displayModel = entry.modelPattern.replace(/\*+$/g, "");
    if (!displayModel) continue;
    const key = `${entry.vendor}/${displayModel}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const pricing = estimateBlendedCostPer1M(displayModel, entry.vendor, entry);
    const latencyMs = estimateCatalogLatencyMs(
      displayModel,
      entry,
      entry.vendor,
    );
    const capabilityTierScore = computeCapabilityTierScore(displayModel, entry);

    out.push({
      id: `bundled/${entry.vendor}/${displayModel}`,
      providerId: null,
      model: displayModel,
      vendor: entry.vendor,
      family: entry.family,
      source: "bundled",
      active: false,
      estimatedCostPer1M: pricing.blendedUsdPer1M,
      inputCostPer1M: pricing.inputUsdPer1M,
      outputCostPer1M: pricing.outputUsdPer1M,
      estimatedLatencyMs: latencyMs,
      latencySource: "heuristic",
      capabilityTierScore,
      contextWindow: entry.contextWindow,
      reasoningSupported: entry.reasoningSupported,
      visionSupported: entry.visionSupported,
      toolCallingSupported: entry.toolCallingSupported,
    });
  }

  return out;
}
