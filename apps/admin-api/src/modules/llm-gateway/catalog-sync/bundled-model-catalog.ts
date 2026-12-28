/**
 * Air-gap-safe bundled model capability & default pricing catalog.
 *
 * Zero external network calls: ships curated metadata for major enterprise and
 * open-weight model families so LLM gateway capability discovery and tariff
 * previews work deterministically even in fully offline / air-gapped deployments.
 */

export const MODEL_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
export type ModelEffortLevel = (typeof MODEL_EFFORT_LEVELS)[number];

export interface BundledModelCatalogEntry {
  /** Case-insensitive glob pattern (supports `*` wildcard), e.g. `gpt-4o*`, `o4-mini`. */
  readonly modelPattern: string;
  /** Logical model family identifier for grouping and UI display. */
  readonly family: string;
  /** Model vendor / ecosystem label. */
  readonly vendor: string;
  /** Maximum input + output context window in tokens. */
  readonly contextWindow: number;
  /** Maximum output completion tokens per response. */
  readonly maxOutputTokens: number;
  /** Whether multimodal image / vision input is supported. */
  readonly visionSupported: boolean;
  /** Whether native function / tool calling is supported. */
  readonly toolCallingSupported: boolean;
  /** Whether extended reasoning / thinking mode is supported. */
  readonly reasoningSupported: boolean;
  /** Whether prompt caching is supported. */
  readonly promptCacheSupported: boolean;
  /** Supported reasoning effort tiers (empty when not applicable). */
  readonly effortLevels: readonly ModelEffortLevel[];
  /** Default input price in micro-USD per 1M tokens (1 USD = 1_000_000 micro-USD). */
  readonly defaultInputMicroUsdPer1M: number;
  /** Default output price in micro-USD per 1M tokens (1 USD = 1_000_000 micro-USD). */
  readonly defaultOutputMicroUsdPer1M: number;
  /** Optional default prompt-cache read price in micro-USD per 1M tokens. */
  readonly defaultCacheReadMicroUsdPer1M: number | null;
}

export const BUNDLED_MODEL_CATALOG_VERSION = "2026.12.1";

/**
 * Curated air-gap-safe catalog covering enterprise and open-weight model families.
 * Matching uses deterministic specificity scoring (exact > dated snapshot > longest literal wildcard).
 */
export const BUNDLED_MODEL_CATALOG: readonly BundledModelCatalogEntry[] =
  Object.freeze([
    // ── OpenAI GPT-4o ────────────────────────────────────────────────────────
    {
      modelPattern: "gpt-4o-mini*",
      family: "gpt-4o",
      vendor: "openai",
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 150_000,
      defaultOutputMicroUsdPer1M: 600_000,
      defaultCacheReadMicroUsdPer1M: 75_000,
    },
    {
      modelPattern: "gpt-4o*",
      family: "gpt-4o",
      vendor: "openai",
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 2_500_000,
      defaultOutputMicroUsdPer1M: 10_000_000,
      defaultCacheReadMicroUsdPer1M: 1_250_000,
    },

    // ── OpenAI GPT-4.1 ───────────────────────────────────────────────────────
    {
      modelPattern: "gpt-4.1-nano*",
      family: "gpt-4.1",
      vendor: "openai",
      contextWindow: 1_047_576,
      maxOutputTokens: 32_768,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 100_000,
      defaultOutputMicroUsdPer1M: 400_000,
      defaultCacheReadMicroUsdPer1M: 25_000,
    },
    {
      modelPattern: "gpt-4.1-mini*",
      family: "gpt-4.1",
      vendor: "openai",
      contextWindow: 1_047_576,
      maxOutputTokens: 32_768,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 400_000,
      defaultOutputMicroUsdPer1M: 1_600_000,
      defaultCacheReadMicroUsdPer1M: 100_000,
    },
    {
      modelPattern: "gpt-4.1*",
      family: "gpt-4.1",
      vendor: "openai",
      contextWindow: 1_047_576,
      maxOutputTokens: 32_768,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 2_000_000,
      defaultOutputMicroUsdPer1M: 8_000_000,
      defaultCacheReadMicroUsdPer1M: 500_000,
    },

    // ── OpenAI o-series reasoning ────────────────────────────────────────────
    {
      modelPattern: "o3-mini*",
      family: "o3",
      vendor: "openai",
      contextWindow: 200_000,
      maxOutputTokens: 100_000,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 1_100_000,
      defaultOutputMicroUsdPer1M: 4_400_000,
      defaultCacheReadMicroUsdPer1M: 550_000,
    },
    {
      modelPattern: "o3*",
      family: "o3",
      vendor: "openai",
      contextWindow: 200_000,
      maxOutputTokens: 100_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 2_000_000,
      defaultOutputMicroUsdPer1M: 8_000_000,
      defaultCacheReadMicroUsdPer1M: 500_000,
    },
    {
      modelPattern: "o4-mini",
      family: "o4",
      vendor: "openai",
      contextWindow: 200_000,
      maxOutputTokens: 100_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 1_100_000,
      defaultOutputMicroUsdPer1M: 4_400_000,
      defaultCacheReadMicroUsdPer1M: 275_000,
    },

    // ── Anthropic Claude ─────────────────────────────────────────────────────
    {
      modelPattern: "claude-3-5-haiku*",
      family: "claude-3-5",
      vendor: "anthropic",
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 800_000,
      defaultOutputMicroUsdPer1M: 4_000_000,
      defaultCacheReadMicroUsdPer1M: 80_000,
    },
    {
      modelPattern: "claude-3-5*",
      family: "claude-3-5",
      vendor: "anthropic",
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 3_000_000,
      defaultOutputMicroUsdPer1M: 15_000_000,
      defaultCacheReadMicroUsdPer1M: 300_000,
    },
    {
      modelPattern: "claude-3-7*",
      family: "claude-3-7",
      vendor: "anthropic",
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 3_000_000,
      defaultOutputMicroUsdPer1M: 15_000_000,
      defaultCacheReadMicroUsdPer1M: 300_000,
    },
    {
      modelPattern: "claude-sonnet-4*",
      family: "claude-4",
      vendor: "anthropic",
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 3_000_000,
      defaultOutputMicroUsdPer1M: 15_000_000,
      defaultCacheReadMicroUsdPer1M: 300_000,
    },
    {
      modelPattern: "claude-opus-4*",
      family: "claude-4",
      vendor: "anthropic",
      contextWindow: 200_000,
      maxOutputTokens: 32_000,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high", "max"],
      defaultInputMicroUsdPer1M: 15_000_000,
      defaultOutputMicroUsdPer1M: 75_000_000,
      defaultCacheReadMicroUsdPer1M: 1_500_000,
    },

    // ── Google Gemini 2.5 ────────────────────────────────────────────────────
    {
      modelPattern: "gemini-2.5-flash*",
      family: "gemini-2.5",
      vendor: "google",
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 150_000,
      defaultOutputMicroUsdPer1M: 600_000,
      defaultCacheReadMicroUsdPer1M: 37_500,
    },
    {
      modelPattern: "gemini-2.5-pro*",
      family: "gemini-2.5",
      vendor: "google",
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 1_250_000,
      defaultOutputMicroUsdPer1M: 10_000_000,
      defaultCacheReadMicroUsdPer1M: 312_500,
    },
    {
      modelPattern: "gemini-2.5*",
      family: "gemini-2.5",
      vendor: "google",
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 1_250_000,
      defaultOutputMicroUsdPer1M: 10_000_000,
      defaultCacheReadMicroUsdPer1M: 312_500,
    },

    // ── DeepSeek ─────────────────────────────────────────────────────────────
    {
      modelPattern: "deepseek-chat",
      family: "deepseek",
      vendor: "deepseek",
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 270_000,
      defaultOutputMicroUsdPer1M: 1_100_000,
      defaultCacheReadMicroUsdPer1M: 70_000,
    },
    {
      modelPattern: "deepseek-reasoner",
      family: "deepseek",
      vendor: "deepseek",
      contextWindow: 128_000,
      maxOutputTokens: 64_000,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["medium", "high"],
      defaultInputMicroUsdPer1M: 550_000,
      defaultOutputMicroUsdPer1M: 2_190_000,
      defaultCacheReadMicroUsdPer1M: 140_000,
    },

    // ── Qwen ─────────────────────────────────────────────────────────────────
    {
      modelPattern: "qwen-vl*",
      family: "qwen",
      vendor: "qwen",
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 400_000,
      defaultOutputMicroUsdPer1M: 1_200_000,
      defaultCacheReadMicroUsdPer1M: 100_000,
    },
    {
      modelPattern: "qwen3*",
      family: "qwen",
      vendor: "qwen",
      contextWindow: 131_072,
      maxOutputTokens: 16_384,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: true,
      promptCacheSupported: true,
      effortLevels: ["low", "medium", "high"],
      defaultInputMicroUsdPer1M: 300_000,
      defaultOutputMicroUsdPer1M: 1_200_000,
      defaultCacheReadMicroUsdPer1M: 75_000,
    },
    {
      modelPattern: "qwen-max*",
      family: "qwen",
      vendor: "qwen",
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 1_600_000,
      defaultOutputMicroUsdPer1M: 6_400_000,
      defaultCacheReadMicroUsdPer1M: 400_000,
    },
    {
      modelPattern: "qwen*",
      family: "qwen",
      vendor: "qwen",
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 400_000,
      defaultOutputMicroUsdPer1M: 1_200_000,
      defaultCacheReadMicroUsdPer1M: 100_000,
    },

    // ── GLM-4 ────────────────────────────────────────────────────────────────
    {
      modelPattern: "glm-4v*",
      family: "glm-4",
      vendor: "zhipu",
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: false,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 700_000,
      defaultOutputMicroUsdPer1M: 700_000,
      defaultCacheReadMicroUsdPer1M: null,
    },
    {
      modelPattern: "glm-4-flash*",
      family: "glm-4",
      vendor: "zhipu",
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: false,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 15_000,
      defaultOutputMicroUsdPer1M: 15_000,
      defaultCacheReadMicroUsdPer1M: null,
    },
    {
      modelPattern: "glm-4*",
      family: "glm-4",
      vendor: "zhipu",
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: true,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 700_000,
      defaultOutputMicroUsdPer1M: 700_000,
      defaultCacheReadMicroUsdPer1M: 175_000,
    },

    // ── Open-Weight Llama 3 ──────────────────────────────────────────────────
    {
      modelPattern: "llama-3.2*vision*",
      family: "llama-3",
      vendor: "meta",
      contextWindow: 128_000,
      maxOutputTokens: 8_192,
      visionSupported: true,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: false,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 200_000,
      defaultOutputMicroUsdPer1M: 200_000,
      defaultCacheReadMicroUsdPer1M: null,
    },
    {
      modelPattern: "llama-3*",
      family: "llama-3",
      vendor: "meta",
      contextWindow: 131_072,
      maxOutputTokens: 8_192,
      visionSupported: false,
      toolCallingSupported: true,
      reasoningSupported: false,
      promptCacheSupported: false,
      effortLevels: [],
      defaultInputMicroUsdPer1M: 200_000,
      defaultOutputMicroUsdPer1M: 200_000,
      defaultCacheReadMicroUsdPer1M: null,
    },
  ]);

const DATED_SNAPSHOT_SUFFIX_RE = /^(?:-\d{4}-?\d{2}-?\d{2}|-latest)$/;

/**
 * Iterative case-insensitive `*` glob matcher (ReDoS-free, O(n*m) worst-case).
 */
export function matchModelGlobPattern(pattern: string, value: string): boolean {
  const p = pattern.trim().toLowerCase();
  const s = value.trim().toLowerCase();
  if (!p) return false;
  if (p === "*") return s.length > 0;

  let pi = 0;
  let si = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && p[pi] === s[si]) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi;
      matchIdx = si;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      si = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === "*") {
    pi += 1;
  }

  return pi === p.length;
}

/**
 * Extract normalized candidate strings from a raw model identifier.
 * Handles `provider/model`, nested `router/vendor/model`, Ollama `:tag`, and `meta-llama-*` prefixes.
 */
export function normalizeModelCandidates(rawModelId: string): string[] {
  const trimmed = (rawModelId ?? "").trim().toLowerCase();
  if (!trimmed) return [];

  const candidates: string[] = [];
  const pushUnique = (v: string) => {
    const clean = v.trim();
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  const lastSlash = trimmed.lastIndexOf("/");
  const bare = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  pushUnique(bare);

  const colonIdx = bare.indexOf(":");
  if (colonIdx > 0) {
    pushUnique(bare.slice(0, colonIdx));
  }

  if (bare.startsWith("meta-")) {
    const stripped = bare.slice("meta-".length);
    pushUnique(stripped);
    const strippedColon = stripped.indexOf(":");
    if (strippedColon > 0) {
      pushUnique(stripped.slice(0, strippedColon));
    }
  }

  return candidates;
}

interface ScoredCatalogMatch {
  readonly entry: BundledModelCatalogEntry;
  readonly tier: number;
  readonly literalCount: number;
  readonly wildcardCount: number;
  readonly catalogIndex: number;
}

/**
 * Match a model ID (bare or `provider/model`) against the air-gap-safe bundled catalog.
 *
 * Specificity precedence:
 * 1. Exact pattern match (e.g. `o4-mini`, `deepseek-chat`)
 * 2. Dated snapshot / `-latest` suffix on exact pattern (e.g. `o4-mini-2025-04-16`)
 * 3. Wildcard pattern with highest non-wildcard literal length (e.g. `gpt-4o-mini*` over `gpt-4o*`)
 */
export function matchBundledModel(
  modelId: string,
  catalog: readonly BundledModelCatalogEntry[] = BUNDLED_MODEL_CATALOG,
): BundledModelCatalogEntry | null {
  const candidates = normalizeModelCandidates(modelId);
  if (candidates.length === 0) return null;

  let best: ScoredCatalogMatch | null = null;

  for (let idx = 0; idx < catalog.length; idx += 1) {
    const entry = catalog[idx];
    const pat = entry.modelPattern.trim().toLowerCase();
    if (!pat) continue;
    const hasWildcard = pat.includes("*");
    const wildcardCount = hasWildcard ? pat.split("*").length - 1 : 0;
    const literalCount = pat.length - wildcardCount;

    let matchedTier = 0;
    for (const candidate of candidates) {
      if (!hasWildcard) {
        if (candidate === pat) {
          matchedTier = Math.max(matchedTier, 3);
        } else if (
          candidate.startsWith(pat) &&
          DATED_SNAPSHOT_SUFFIX_RE.test(candidate.slice(pat.length))
        ) {
          matchedTier = Math.max(matchedTier, 2);
        }
      } else if (matchModelGlobPattern(pat, candidate)) {
        matchedTier = Math.max(matchedTier, 1);
      }
    }

    if (matchedTier === 0) continue;

    const current: ScoredCatalogMatch = {
      entry,
      tier: matchedTier,
      literalCount,
      wildcardCount,
      catalogIndex: idx,
    };

    if (
      !best ||
      current.tier > best.tier ||
      (current.tier === best.tier &&
        current.literalCount > best.literalCount) ||
      (current.tier === best.tier &&
        current.literalCount === best.literalCount &&
        current.wildcardCount < best.wildcardCount) ||
      (current.tier === best.tier &&
        current.literalCount === best.literalCount &&
        current.wildcardCount === best.wildcardCount &&
        current.catalogIndex < best.catalogIndex)
    ) {
      best = current;
    }
  }

  return best ? best.entry : null;
}
