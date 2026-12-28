/**
 * Wave 57 (BE-10, inspired by R11) — Unattended Duty Semantic Work-Item Dedup.
 *
 * Catches recurring duty incident work items across different time buckets when
 * titles vary slightly in wording or word order (e.g.
 * `"Redis cluster latency > 500ms on prod-eu"` vs
 * `"prod-eu Redis cluster latency spike > 500ms"`), combining:
 *  - Overlapping CJK 2-char bigrams (single isolated CJK char kept as fallback);
 *  - Normalized lowercase Latin/alphanumeric tokens (excluding pure grammatical connectors);
 *  - Deterministic Jaccard set similarity within a configurable lookback window.
 */

export const DUTY_SEMANTIC_DEDUP_DEFAULT_THRESHOLD = 0.78;
export const DUTY_SEMANTIC_DEDUP_DEFAULT_LOOKBACK_HOURS = 24;

/** Terminal work-item states excluded even if accidentally included by callers. */
const TERMINAL_WORK_ITEM_STATES: ReadonlySet<string> = new Set([
  "done",
  "completed",
  "closed",
  "cancelled",
  "canceled",
  "archived",
  "resolved",
]);

/**
 * Pure English grammatical connectors stripped during Latin tokenization so
 * minor preposition differences (`on` / `in` / `at` / `the`) do not break dedup,
 * while domain-bearing short words (`no`, `not`, `up`, `down`, `out`, `err`, `eu`, `us`)
 * remain intact.
 */
const LATIN_CONNECTOR_STOPWORDS: ReadonlySet<string> = new Set([
  "on",
  "in",
  "at",
  "of",
  "the",
  "a",
  "an",
  "to",
  "for",
  "with",
  "from",
  "by",
  "is",
  "are",
  "was",
  "were",
]);

export interface OpenDutyWorkItem {
  id: string;
  title: string;
  /** Optional creation timestamp (used for lookback window filtering). */
  createdAt?: Date | string | number | null;
  /** Optional last-update timestamp (preferred over `createdAt` when present). */
  updatedAt?: Date | string | number | null;
  /** Optional state; terminal states are ignored if provided. */
  state?: string | null;
}

export interface SemanticWorkItemDedupOptions {
  /** Minimum Jaccard similarity in `[0, 1]` to declare duplicate (default `0.78`). */
  threshold?: number;
  /** Only consider open items updated/created within the last N hours (default `24`). */
  lookbackHours?: number;
  /** Reference clock for deterministic testing (default `new Date()`). */
  now?: Date | string | number;
}

export interface SemanticWorkItemDedupResult {
  isDuplicate: boolean;
  matchedItemId?: string;
  similarity: number;
  suggestedRecurrenceNote: string;
}

/**
 * Tokenizes a work-item title into a normalized set of CJK overlapping bigrams
 * and lowercase Latin/alphanumeric tokens.
 */
export function tokenizeDutyWorkItemTitle(title: string): Set<string> {
  const tokens = new Set<string>();
  if (typeof title !== "string" || !title.trim()) {
    return tokens;
  }

  const normalized = title.normalize("NFKC").toLowerCase();

  // 1. Normalized Latin / alphanumeric word tokens (splits hyphens/underscores/punctuation)
  const latinMatches = normalized.match(/[a-z0-9]+/g);
  if (latinMatches) {
    for (const token of latinMatches) {
      if (!LATIN_CONNECTOR_STOPWORDS.has(token)) {
        tokens.add(token);
      }
    }
  }

  // 2. Overlapping CJK bigrams (with isolated single CJK character retained)
  const cjkRuns = normalized.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.add(run);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) {
          tokens.add(run.slice(i, i + 2));
        }
      }
    }
  }

  return tokens;
}

/** Computes exact Jaccard similarity `|A ∩ B| / |A ∪ B|` between two token sets. */
export function computeTokenSetJaccard(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

/** Computes semantic Jaccard similarity between two work-item titles (0..1). */
export function computeSemanticTitleSimilarity(a: string, b: string): number {
  const tokensA = tokenizeDutyWorkItemTitle(a);
  const tokensB = tokenizeDutyWorkItemTitle(b);
  return computeTokenSetJaccard(tokensA, tokensB);
}

function toTimestampMs(
  value: Date | string | number | null | undefined,
): number | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function roundSimilarity(score: number): number {
  return Math.round(score * 10_000) / 10_000;
}

/**
 * Pure semantic deduplicator for unattended duty work-item creation.
 *
 * Scans currently open work items within `lookbackHours` (default 24h) and compares
 * `candidateTitle` against each open item's title using CJK overlapping bigrams +
 * normalized Latin word-token Jaccard similarity.
 */
export function findSemanticDuplicateWorkItem(
  candidateTitle: string,
  openItems: readonly OpenDutyWorkItem[],
  options?: SemanticWorkItemDedupOptions,
): SemanticWorkItemDedupResult {
  const threshold =
    typeof options?.threshold === "number" && Number.isFinite(options.threshold)
      ? Math.min(1, Math.max(0, options.threshold))
      : DUTY_SEMANTIC_DEDUP_DEFAULT_THRESHOLD;

  const lookbackHours =
    typeof options?.lookbackHours === "number" &&
    Number.isFinite(options.lookbackHours)
      ? Math.max(0, options.lookbackHours)
      : DUTY_SEMANTIC_DEDUP_DEFAULT_LOOKBACK_HOURS;

  const nowMs = toTimestampMs(options?.now) ?? Date.now();
  const cutoffMs = nowMs - lookbackHours * 3_600_000;

  const trimmedCandidate =
    typeof candidateTitle === "string" ? candidateTitle.trim() : "";
  const candidateTokens = tokenizeDutyWorkItemTitle(trimmedCandidate);

  if (
    candidateTokens.size === 0 ||
    !Array.isArray(openItems) ||
    openItems.length === 0
  ) {
    return {
      isDuplicate: false,
      similarity: 0,
      suggestedRecurrenceNote: "",
    };
  }

  let bestItem: OpenDutyWorkItem | null = null;
  let bestSimilarity = 0;
  let bestTimestampMs = -Infinity;

  for (const item of openItems) {
    if (!item || typeof item.id !== "string" || !item.id.trim()) continue;
    if (
      typeof item.state === "string" &&
      TERMINAL_WORK_ITEM_STATES.has(item.state.trim().toLowerCase())
    ) {
      continue;
    }

    const itemTs =
      toTimestampMs(item.updatedAt) ?? toTimestampMs(item.createdAt);
    if (itemTs !== null && itemTs < cutoffMs) {
      continue;
    }

    const itemTokens = tokenizeDutyWorkItemTitle(item.title ?? "");
    if (itemTokens.size === 0) continue;

    const similarity = computeTokenSetJaccard(candidateTokens, itemTokens);
    const effectiveTs = itemTs ?? 0;

    const isBetter =
      similarity > bestSimilarity ||
      (similarity === bestSimilarity &&
        bestItem !== null &&
        (effectiveTs > bestTimestampMs ||
          (effectiveTs === bestTimestampMs &&
            item.id.localeCompare(bestItem.id) < 0)));

    if (isBetter || (bestItem === null && similarity > 0)) {
      bestItem = item;
      bestSimilarity = similarity;
      bestTimestampMs = effectiveTs;
    }
  }

  const rounded = roundSimilarity(bestSimilarity);
  if (bestItem !== null && bestSimilarity >= threshold) {
    const pct = Math.round(bestSimilarity * 100);
    const nowIso = new Date(nowMs).toISOString();
    const suggestedRecurrenceNote =
      `[Recurrence @ ${nowIso}] Suppressed duplicate duty work item ` +
      `(similarity=${pct}%, matched=${bestItem.id}): "${trimmedCandidate}"`;
    return {
      isDuplicate: true,
      matchedItemId: bestItem.id,
      similarity: rounded,
      suggestedRecurrenceNote,
    };
  }

  return {
    isDuplicate: false,
    similarity: rounded,
    suggestedRecurrenceNote: "",
  };
}
