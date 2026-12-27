// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1620 > 900、buildSessionFlamegraph@L887 函数体 819 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  SESSION_PROFILE_SCHEMA_VERSION,
  type BuildSessionFlamegraphInput,
  type SessionProfileCanonicalPayload,
  type SessionProfileResult,
  type SessionProfilerHintCode,
  type SessionProfilerHintSeverity,
  type SessionProfilerOptimizationHint,
  type SessionProfilerSessionInput,
  type SessionProfilerSessionMeta,
  type SessionProfilerSpan,
  type SessionProfilerSpanLane,
  type SessionProfilerSpanStatus,
  type SessionProfilerStepInput,
  type SessionProfilerSummary,
  type SessionProfilerTokenCurvePoint,
  type SessionProfilerToolBottleneck,
  type SessionProfilerToolCallInput,
  type SessionProfilerUsageRowInput,
} from "./session-profiler.types";

const STEP_MATCH_TIME_WINDOW_MS = 60_000;
const RETRY_GAP_MAX_WINDOW_MS = 300_000;
const MAX_MARKDOWN_SPANS = 200;

const TOOL_ERROR_STATUSES = new Set<string>([
  "error",
  "timeout",
  "denied",
  "circuit_open",
]);
const TOOL_RETRYABLE_ERROR_STATUSES = new Set<string>([
  "error",
  "timeout",
  "circuit_open",
]);

const LANE_SORT_PRIORITY: Record<SessionProfilerSpanLane, number> = {
  llm_turn: 0,
  approval_wait: 1,
  tool_call: 2,
  retry_gap: 3,
};

const TIER_SEVERITY: Record<string, number> = {
  unknown: 0,
  read: 1,
  write: 2,
  dangerous: 3,
};

const HINT_SEVERITY_RANK: Record<SessionProfilerHintSeverity, number> = {
  critical: 0,
  warn: 1,
  info: 2,
};

const HINT_CODE_ORDER: Record<SessionProfilerHintCode, number> = {
  high_retry_tool: 0,
  long_approval_wait: 1,
  context_bloat_growth: 2,
  low_prompt_cache_hit: 3,
  serial_read_batch_candidate: 4,
};

// ── Thresholds (exported for tests & documentation transparency) ─────────────

export const PROFILER_LOW_CACHE_HIT_THRESHOLD_PCT = 25;
export const PROFILER_LOW_CACHE_MIN_TOKENS_IN = 2_000;
export const PROFILER_LOW_CACHE_MIN_TURNS = 2;

export const PROFILER_CONTEXT_BLOAT_MIN_TURNS = 3;
export const PROFILER_CONTEXT_BLOAT_RATIO = 2.5;
export const PROFILER_CONTEXT_BLOAT_MIN_DELTA = 4_000;
export const PROFILER_CONTEXT_BLOAT_ABS_DELTA = 12_000;

export const PROFILER_SERIAL_READ_MIN_TURNS = 3;

export const PROFILER_LONG_APPROVAL_SINGLE_MS = 30_000;
export const PROFILER_LONG_APPROVAL_TOTAL_MS = 60_000;
export const PROFILER_LONG_APPROVAL_SHARE_PCT = 25;
export const PROFILER_LONG_APPROVAL_SHARE_MIN_MS = 10_000;

// ── Internal helpers ─────────────────────────────────────────────────────────

interface InternalSpan {
  spanId: string;
  parentId: string | null;
  lane: SessionProfilerSpanLane;
  label: string;
  stepSeq: number | null;
  toolName?: string;
  status: SessionProfilerSpanStatus;
  startMs: number;
  endMs: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  costMicroUsd: number;
  provider?: string | null;
  model?: string | null;
  errorSummary?: string | null;
}

interface InternalToolRecord {
  rawId: string;
  spanId: string;
  parentId: string | null;
  stepSeq: number | null;
  toolName: string;
  tier: string;
  status: SessionProfilerSpanStatus;
  startMs: number;
  endMs: number;
  durationMs: number;
}

function roundTo(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toNonNegativeInt(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.trunc(n);
}

function toNullableNonNegativeInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.trunc(n);
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  const ms = toTimestampMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function toIsoRequired(value: Date | string | null | undefined): string {
  return toIsoOrNull(value) ?? new Date(0).toISOString();
}

function sanitizeSingleLine(
  raw: string | null | undefined,
  maxLength = 200,
): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return null;
  const scrubbed = sanitizeSecrets(collapsed, { maxLength });
  return scrubbed.trim() || null;
}

function sanitizeToolName(raw: string | null | undefined): string {
  const cleaned = sanitizeSingleLine(raw, 80);
  return cleaned ?? "unknown_tool";
}

function normalizeTier(raw: string | null | undefined): string {
  const lower = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (lower === "read" || lower === "write" || lower === "dangerous") {
    return lower;
  }
  return "unknown";
}

function normalizeToolStatus(
  raw: string | null | undefined,
): SessionProfilerSpanStatus {
  switch (typeof raw === "string" ? raw.trim().toLowerCase() : "") {
    case "ok":
      return "ok";
    case "error":
      return "error";
    case "timeout":
      return "timeout";
    case "denied":
      return "denied";
    case "awaiting_approval":
      return "awaiting_approval";
    case "in_flight":
      return "in_flight";
    case "circuit_open":
      return "circuit_open";
    default:
      return "unknown";
  }
}

function normalizeUsageStatus(
  rawStatus: string | null | undefined,
  errorKind: string | null | undefined,
): SessionProfilerSpanStatus {
  const status =
    typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  if (status === "succeeded") return "ok";
  if (status === "quota_rejected") return "denied";
  const kind =
    typeof errorKind === "string" ? errorKind.trim().toLowerCase() : "";
  if (kind.includes("timeout")) return "timeout";
  if (status === "failed") return "error";
  return "unknown";
}

function normalizeApprovalStatus(
  rawStatus: string | null | undefined,
): SessionProfilerSpanStatus {
  switch (typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "") {
    case "granted":
    case "consumed":
      return "ok";
    case "denied":
    case "expired":
    case "revoked":
      return "denied";
    case "pending":
      return "awaiting_approval";
    default:
      return "unknown";
  }
}

function computeNearestRankP95(sortedAsc: readonly number[]): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil(0.95 * sortedAsc.length) - 1),
  );
  return sortedAsc[idx];
}

function escapeMdCell(value: string): string {
  return value
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function formatUsdFromMicro(microUsd: number): string {
  return `$${(microUsd / 1_000_000).toFixed(6)}`;
}

// ── Deterministic Canonical JSON & SHA-256 ──────────────────────────────────

/**
 * Recursive canonical JSON serializer with lexicographically sorted object keys.
 * Matches the repository's canonical JSON contract (`Object.keys(obj).sort()`).
 */
export function canonicalizeProfilerJson(
  value: unknown,
  depth = 0,
  ancestors = new Set<object>(),
): string {
  if (depth > 64) {
    return "null";
  }
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (value instanceof Date) {
    return JSON.stringify(
      Number.isNaN(value.getTime())
        ? new Date(0).toISOString()
        : value.toISOString(),
    );
  }
  if (typeof value !== "object") {
    return "null";
  }

  const obj = value as object;
  if (ancestors.has(obj)) {
    return "null";
  }
  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      const parts = obj.map((item) => {
        if (
          item === undefined ||
          typeof item === "function" ||
          typeof item === "symbol"
        ) {
          return "null";
        }
        return canonicalizeProfilerJson(item, depth + 1, ancestors);
      });
      return `[${parts.join(",")}]`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (
        prop === undefined ||
        typeof prop === "function" ||
        typeof prop === "symbol"
      ) {
        continue;
      }
      entries.push(
        `${JSON.stringify(key)}:${canonicalizeProfilerJson(prop, depth + 1, ancestors)}`,
      );
    }
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(obj);
  }
}

export function computeSessionProfileSha256(
  payload: SessionProfileCanonicalPayload,
): string {
  const canonical = canonicalizeProfilerJson(payload);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function computeMarkdownSha256(markdown: string): string {
  return createHash("sha256").update(markdown, "utf8").digest("hex");
}

// ── Pending Approval End Resolution ─────────────────────────────────────────

function resolvePendingWaitEndMs(
  waitStartMs: number,
  sortedSteps: readonly SessionProfilerStepInput[],
  session: SessionProfilerSessionInput,
  now?: Date,
): number {
  for (const step of sortedSteps) {
    const stepCreatedMs = toTimestampMs(step.createdAt);
    if (stepCreatedMs === null) continue;
    const stepLatency = toNonNegativeInt(step.latencyMs);
    const stepStartMs = stepCreatedMs - stepLatency;
    if (stepStartMs > waitStartMs) {
      return stepStartMs;
    }
    if (stepCreatedMs > waitStartMs) {
      return stepCreatedMs;
    }
  }
  const finishedMs = toTimestampMs(session.finishedAt);
  if (finishedMs !== null && finishedMs >= waitStartMs) {
    return finishedMs;
  }
  if (now) {
    const nowMs = now.getTime();
    if (Number.isFinite(nowMs) && nowMs >= waitStartMs) {
      return nowMs;
    }
  }
  const updatedMs = toTimestampMs(session.updatedAt);
  if (updatedMs !== null && updatedMs >= waitStartMs) {
    return updatedMs;
  }
  return waitStartMs;
}

// ── Usage-to-Step Matching ──────────────────────────────────────────────────

function matchUsageRowsToSteps(
  sortedUsageRows: readonly SessionProfilerUsageRowInput[],
  assistantSteps: readonly SessionProfilerStepInput[],
): {
  usageByStepSeq: Map<number, SessionProfilerUsageRowInput[]>;
  orphanUsageRows: SessionProfilerUsageRowInput[];
} {
  const usageByStepSeq = new Map<number, SessionProfilerUsageRowInput[]>();
  const orphanUsageRows: SessionProfilerUsageRowInput[] = [];
  const assistantSeqSet = new Set<number>(assistantSteps.map((s) => s.seq));
  const claimedAssistantSeqs = new Set<number>();

  const attach = (seq: number, row: SessionProfilerUsageRowInput) => {
    const existing = usageByStepSeq.get(seq);
    if (existing) {
      existing.push(row);
    } else {
      usageByStepSeq.set(seq, [row]);
    }
  };

  // Pass 1: explicit stepSeq matches
  const pendingRows: SessionProfilerUsageRowInput[] = [];
  for (const row of sortedUsageRows) {
    const explicitSeq = toNullableNonNegativeInt(row.stepSeq);
    if (
      explicitSeq !== null &&
      explicitSeq > 0 &&
      assistantSeqSet.has(explicitSeq)
    ) {
      attach(explicitSeq, row);
      if (row.status === "succeeded") {
        claimedAssistantSeqs.add(explicitSeq);
      }
    } else {
      pendingRows.push(row);
    }
  }

  // Pass 2: conservative heuristic matching for legacy rows without stepSeq
  for (const row of pendingRows) {
    if (row.status !== "succeeded") {
      orphanUsageRows.push(row);
      continue;
    }
    const candidates = assistantSteps.filter(
      (s) => !claimedAssistantSeqs.has(s.seq),
    );
    if (candidates.length === 0) {
      orphanUsageRows.push(row);
      continue;
    }
    const rowIn = toNonNegativeInt(row.tokensIn);
    const rowOut = toNonNegativeInt(row.tokensOut);
    const rowModel = (row.model ?? "").trim();

    const exact = candidates.find(
      (s) =>
        toNonNegativeInt(s.tokensIn) === rowIn &&
        toNonNegativeInt(s.tokensOut) === rowOut &&
        (!rowModel || !s.model || s.model.trim() === rowModel),
    );
    if (exact) {
      attach(exact.seq, row);
      claimedAssistantSeqs.add(exact.seq);
      continue;
    }

    const rowTs = toTimestampMs(row.createdAt);
    let best: { seq: number; delta: number } | null = null;
    if (rowTs !== null) {
      for (const step of candidates) {
        if (rowModel && step.model && step.model.trim() !== rowModel) continue;
        const stepTs = toTimestampMs(step.createdAt);
        if (stepTs === null) continue;
        const delta = Math.abs(stepTs - rowTs);
        if (delta > STEP_MATCH_TIME_WINDOW_MS) continue;
        if (!best || delta < best.delta) {
          best = { seq: step.seq, delta };
        }
      }
    }
    if (best) {
      attach(best.seq, row);
      claimedAssistantSeqs.add(best.seq);
    } else {
      orphanUsageRows.push(row);
    }
  }

  return { usageByStepSeq, orphanUsageRows };
}

// ── Tool Bottleneck Leaderboard ─────────────────────────────────────────────

function buildToolBottlenecks(
  sortedToolCalls: readonly SessionProfilerToolCallInput[],
): SessionProfilerToolBottleneck[] {
  const byTool = new Map<
    string,
    {
      toolName: string;
      tier: string;
      callCount: number;
      errorCount: number;
      totalMs: number;
      durations: number[];
    }
  >();

  let grandTotalToolMs = 0;

  for (const tc of sortedToolCalls) {
    const toolName = sanitizeToolName(tc.toolName);
    const tier = normalizeTier(tc.tier);
    const durationMs = toNonNegativeInt(tc.durationMs);
    const status = normalizeToolStatus(tc.status);
    const isError = TOOL_ERROR_STATUSES.has(status);

    grandTotalToolMs += durationMs;

    let agg = byTool.get(toolName);
    if (!agg) {
      agg = {
        toolName,
        tier,
        callCount: 0,
        errorCount: 0,
        totalMs: 0,
        durations: [],
      };
      byTool.set(toolName, agg);
    }
    agg.callCount += 1;
    if (isError) agg.errorCount += 1;
    agg.totalMs += durationMs;
    agg.durations.push(durationMs);
    if ((TIER_SEVERITY[tier] ?? 0) > (TIER_SEVERITY[agg.tier] ?? 0)) {
      agg.tier = tier;
    }
  }

  const rows: SessionProfilerToolBottleneck[] = [];
  for (const agg of byTool.values()) {
    const sortedDurations = [...agg.durations].sort((a, b) => a - b);
    const p95Ms = computeNearestRankP95(sortedDurations);
    const maxMs =
      sortedDurations.length > 0
        ? sortedDurations[sortedDurations.length - 1]
        : 0;
    const avgMs =
      agg.callCount > 0 ? roundTo(agg.totalMs / agg.callCount, 2) : 0;
    const errorRatePct =
      agg.callCount > 0
        ? roundTo((agg.errorCount / agg.callCount) * 100, 2)
        : 0;
    const shareOfToolTimePct =
      grandTotalToolMs > 0
        ? roundTo((agg.totalMs / grandTotalToolMs) * 100, 2)
        : 0;

    rows.push({
      toolName: agg.toolName,
      tier: agg.tier,
      callCount: agg.callCount,
      errorCount: agg.errorCount,
      errorRatePct,
      totalMs: agg.totalMs,
      avgMs,
      p95Ms,
      maxMs,
      shareOfToolTimePct,
    });
  }

  rows.sort((a, b) => {
    if (b.totalMs !== a.totalMs) return b.totalMs - a.totalMs;
    if (b.callCount !== a.callCount) return b.callCount - a.callCount;
    return a.toolName.localeCompare(b.toolName);
  });

  return rows;
}

// ── Deterministic Optimization Hints ────────────────────────────────────────

function detectSerialReadBatchStreak(
  toolRecords: readonly InternalToolRecord[],
): {
  maxStreakTurns: number;
  maxStreakCalls: number;
  candidateTools: string[];
} {
  if (toolRecords.length === 0) {
    return { maxStreakTurns: 0, maxStreakCalls: 0, candidateTools: [] };
  }

  // Group chronologically by stepSeq (falling back to individual slots when stepSeq is null)
  const ordered = [...toolRecords].sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.spanId.localeCompare(b.spanId);
  });

  interface TurnBucket {
    key: string;
    hasNonRead: boolean;
    readTools: string[];
  }

  const buckets: TurnBucket[] = [];
  let nullCounter = 0;

  for (const rec of ordered) {
    const key =
      rec.stepSeq !== null
        ? `step:${rec.stepSeq}`
        : `unlinked:${++nullCounter}`;
    let bucket = buckets[buckets.length - 1];
    if (!bucket || bucket.key !== key) {
      bucket = { key, hasNonRead: false, readTools: [] };
      buckets.push(bucket);
    }
    if (rec.tier === "read") {
      bucket.readTools.push(rec.toolName);
    } else {
      bucket.hasNonRead = true;
    }
  }

  let bestTurns = 0;
  let bestCalls = 0;
  let bestTools: string[] = [];

  let curTurns = 0;
  let curCalls = 0;
  let curTools: string[] = [];

  const flush = () => {
    if (
      curTurns > bestTurns ||
      (curTurns === bestTurns && curCalls > bestCalls)
    ) {
      bestTurns = curTurns;
      bestCalls = curCalls;
      bestTools = [...curTools];
    }
    curTurns = 0;
    curCalls = 0;
    curTools = [];
  };

  for (const bucket of buckets) {
    if (!bucket.hasNonRead && bucket.readTools.length > 0) {
      curTurns += 1;
      curCalls += bucket.readTools.length;
      curTools.push(...bucket.readTools);
    } else {
      flush();
    }
  }
  flush();

  const toolCounts = new Map<string, number>();
  for (const t of bestTools) {
    toolCounts.set(t, (toolCounts.get(t) ?? 0) + 1);
  }
  const candidateTools = [...toolCounts.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 5)
    .map(([name]) => name);

  return {
    maxStreakTurns: bestTurns,
    maxStreakCalls: bestCalls,
    candidateTools,
  };
}

function buildOptimizationHints(params: {
  spans: readonly SessionProfilerSpan[];
  toolBottlenecks: readonly SessionProfilerToolBottleneck[];
  tokenCurve: readonly SessionProfilerTokenCurvePoint[];
  summary: SessionProfilerSummary;
  toolRecords: readonly InternalToolRecord[];
  hasUsageRows: boolean;
}): SessionProfilerOptimizationHint[] {
  const {
    spans,
    toolBottlenecks,
    tokenCurve,
    summary,
    toolRecords,
    hasUsageRows,
  } = params;
  const hints: SessionProfilerOptimizationHint[] = [];

  // 1. high_retry_tool
  const flakyTools = toolBottlenecks
    .filter(
      (tb) =>
        (tb.errorCount >= 2 && tb.errorRatePct >= 30) || tb.errorCount >= 3,
    )
    .sort((a, b) => {
      if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
      if (b.errorRatePct !== a.errorRatePct) {
        return b.errorRatePct - a.errorRatePct;
      }
      return a.toolName.localeCompare(b.toolName);
    });

  if (
    flakyTools.length > 0 ||
    (summary.retryGapCount >= 2 && summary.toolErrorCount >= 2)
  ) {
    const worst =
      flakyTools[0] ?? toolBottlenecks.find((t) => t.errorCount > 0);
    if (worst) {
      const severity: SessionProfilerHintSeverity =
        worst.errorRatePct >= 50 || worst.errorCount >= 4 ? "critical" : "warn";
      hints.push({
        code: "high_retry_tool",
        severity,
        title: `Repeated failures/retries on tool "${worst.toolName}"`,
        detail: `Tool "${worst.toolName}" failed ${worst.errorCount} of ${worst.callCount} calls (${worst.errorRatePct}% error rate) with ${summary.retryGapCount} retry gap(s) totaling ${summary.retryGapMs} ms.`,
        recommendation:
          "Inspect tool argument validation and downstream timeouts, narrow flaky scope/inputs before retrying, or tighten circuit-breaker/backoff bounds.",
        evidence: {
          toolName: worst.toolName,
          errorCount: worst.errorCount,
          callCount: worst.callCount,
          errorRatePct: worst.errorRatePct,
          retryGapCount: summary.retryGapCount,
          retryGapMs: summary.retryGapMs,
        },
      });
    }
  }

  // 2. low_prompt_cache_hit (only when usage telemetry is available & non-empty)
  if (
    summary.usageLedgerAvailable &&
    hasUsageRows &&
    tokenCurve.length >= PROFILER_LOW_CACHE_MIN_TURNS &&
    summary.totalTokensIn >= PROFILER_LOW_CACHE_MIN_TOKENS_IN &&
    summary.overallCacheHitPct < PROFILER_LOW_CACHE_HIT_THRESHOLD_PCT
  ) {
    const severity: SessionProfilerHintSeverity =
      summary.overallCacheHitPct < 10 && summary.totalTokensIn >= 10_000
        ? "warn"
        : "info";
    hints.push({
      code: "low_prompt_cache_hit",
      severity,
      title: `Low prompt cache hit rate (${summary.overallCacheHitPct}%)`,
      detail: `Across ${tokenCurve.length} LLM turns (${summary.totalTokensIn} input tokens), only ${summary.totalCacheReadTokens} tokens (${summary.overallCacheHitPct}%) were served from prompt cache.`,
      recommendation:
        "Keep system prompts, tool schemas, and early context prefix-stable across turns; avoid injecting per-turn timestamps or dynamic IDs ahead of static prompt blocks.",
      evidence: {
        llmTurnCount: tokenCurve.length,
        totalTokensIn: summary.totalTokensIn,
        totalCacheReadTokens: summary.totalCacheReadTokens,
        overallCacheHitPct: summary.overallCacheHitPct,
      },
    });
  }

  // 3. context_bloat_growth
  if (tokenCurve.length >= PROFILER_CONTEXT_BLOAT_MIN_TURNS) {
    const firstTurnIn = tokenCurve[0].tokensIn;
    const lastTurnIn = tokenCurve[tokenCurve.length - 1].tokensIn;
    let peakTurnIn = 0;
    for (const pt of tokenCurve) {
      if (pt.tokensIn > peakTurnIn) peakTurnIn = pt.tokensIn;
    }
    const tokenDelta = Math.max(0, peakTurnIn - firstTurnIn);
    const growthRatio =
      firstTurnIn > 0 ? roundTo(peakTurnIn / firstTurnIn, 2) : 0;

    const triggered =
      (firstTurnIn > 0 &&
        growthRatio >= PROFILER_CONTEXT_BLOAT_RATIO &&
        tokenDelta >= PROFILER_CONTEXT_BLOAT_MIN_DELTA) ||
      tokenDelta >= PROFILER_CONTEXT_BLOAT_ABS_DELTA ||
      (peakTurnIn >= 32_000 && tokenDelta >= 6_000);

    if (triggered) {
      const severity: SessionProfilerHintSeverity =
        peakTurnIn >= 64_000 || growthRatio >= 5 ? "critical" : "warn";
      hints.push({
        code: "context_bloat_growth",
        severity,
        title: `Rapid per-turn context growth (${firstTurnIn} -> ${peakTurnIn} input tokens)`,
        detail: `Per-turn input tokens grew by +${tokenDelta} tokens (${growthRatio > 0 ? `${growthRatio}x` : "steep ramp"}) over ${tokenCurve.length} turns, inflating latency and prompt cost.`,
        recommendation:
          "Enable session micro-compaction / context folding, cap verbose tool output payloads, and unpin stale context attachments before context pressure compounds.",
        evidence: {
          firstTurnTokensIn: firstTurnIn,
          peakTurnTokensIn: peakTurnIn,
          lastTurnTokensIn: lastTurnIn,
          growthRatio,
          tokenDelta,
          turnCount: tokenCurve.length,
        },
      });
    }
  }

  // 4. serial_read_batch_candidate (explicitly recommends PTC!)
  const serialRead = detectSerialReadBatchStreak(toolRecords);
  if (serialRead.maxStreakTurns >= PROFILER_SERIAL_READ_MIN_TURNS) {
    const estimatedSavedTurns = Math.max(1, serialRead.maxStreakTurns - 1);
    const severity: SessionProfilerHintSeverity =
      serialRead.maxStreakTurns >= 5 ? "warn" : "info";
    hints.push({
      code: "serial_read_batch_candidate",
      severity,
      title: `${serialRead.maxStreakTurns} consecutive read-only turns can be batched via PTC`,
      detail: `Detected ${serialRead.maxStreakCalls} read-tier tool call(s) across ${serialRead.maxStreakTurns} consecutive LLM turns without intervening writes (${serialRead.candidateTools.join(", ")}).`,
      recommendation:
        "Use Programmatic Tool Calling (PTC) sandboxed batch read-only orchestration (POST /api/agent/ptc/dry-run) to aggregate multiple read lookups in a single turn and eliminate redundant LLM round-trips.",
      evidence: {
        serialReadTurns: serialRead.maxStreakTurns,
        serialReadCalls: serialRead.maxStreakCalls,
        estimatedSavedTurns,
        candidateTools: serialRead.candidateTools.join(","),
      },
    });
  }

  // 5. long_approval_wait
  const approvalSpans = spans.filter((s) => s.lane === "approval_wait");
  if (approvalSpans.length > 0) {
    let maxApprovalWaitMs = 0;
    for (const s of approvalSpans) {
      if (s.durationMs > maxApprovalWaitMs) maxApprovalWaitMs = s.durationMs;
    }
    const approvalWaitSharePct =
      summary.totalDurationMs > 0
        ? roundTo(
            Math.min(
              100,
              (summary.approvalWaitMs / summary.totalDurationMs) * 100,
            ),
            2,
          )
        : 0;

    const triggered =
      maxApprovalWaitMs >= PROFILER_LONG_APPROVAL_SINGLE_MS ||
      summary.approvalWaitMs >= PROFILER_LONG_APPROVAL_TOTAL_MS ||
      (summary.approvalWaitMs >= PROFILER_LONG_APPROVAL_SHARE_MIN_MS &&
        approvalWaitSharePct >= PROFILER_LONG_APPROVAL_SHARE_PCT);

    if (triggered) {
      const severity: SessionProfilerHintSeverity =
        maxApprovalWaitMs >= 300_000 || approvalWaitSharePct >= 60
          ? "critical"
          : "warn";
      hints.push({
        code: "long_approval_wait",
        severity,
        title: `Human approval wait stalled session for ${summary.approvalWaitMs} ms (${approvalWaitSharePct}%)`,
        detail: `${approvalSpans.length} approval wait(s) accounted for ${summary.approvalWaitMs} ms total (longest wait: ${maxApprovalWaitMs} ms, ${approvalWaitSharePct}% of wall-clock time).`,
        recommendation:
          "Evaluate session-scoped durable approval grants for pre-vetted repeatable write actions and verify approval notification routing to active responders.",
        evidence: {
          approvalWaitCount: approvalSpans.length,
          totalApprovalWaitMs: summary.approvalWaitMs,
          maxApprovalWaitMs,
          approvalWaitSharePct,
        },
      });
    }
  }

  hints.sort((a, b) => {
    const sevDiff =
      HINT_SEVERITY_RANK[a.severity] - HINT_SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return HINT_CODE_ORDER[a.code] - HINT_CODE_ORDER[b.code];
  });

  return hints;
}

// ── Main Flamegraph & Bottleneck Builder ────────────────────────────────────

/**
 * Pure deterministic Session Execution Flamegraph & Tool-Bottleneck Engine.
 *
 * Accepts raw session, step, tool-call, usage-ledger (and optional approval)
 * records, scrubs every user/tool string via `sanitizeSecrets`, never reads
 * raw prompt/reasoning/args/result payloads, and produces a deterministic
 * `SessionProfileResult` with stable `profileSha256`.
 */
export function buildSessionFlamegraph(
  input: BuildSessionFlamegraphInput,
): SessionProfileResult {
  const { session, steps, toolCalls, usageRows, approvals = [], now } = input;
  const degradedSources = [...new Set(input.degradedSources ?? [])].sort();
  const degradedSet = new Set<string>(degradedSources);

  // Defensive deterministic ordering without mutating caller arrays
  const sortedSteps = [...steps].sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    const ta = toTimestampMs(a.createdAt) ?? 0;
    const tb = toTimestampMs(b.createdAt) ?? 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const sortedToolCalls = [...toolCalls].sort((a, b) => {
    const ta = toTimestampMs(a.createdAt) ?? 0;
    const tb = toTimestampMs(b.createdAt) ?? 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const sortedUsageRows = [...usageRows].sort((a, b) => {
    const ta = toTimestampMs(a.createdAt) ?? 0;
    const tb = toTimestampMs(b.createdAt) ?? 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const sortedApprovals = [...approvals].sort((a, b) => {
    const ta = toTimestampMs(a.createdAt) ?? 0;
    const tb = toTimestampMs(b.createdAt) ?? 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });

  const stepById = new Map<string, SessionProfilerStepInput>();
  for (const step of sortedSteps) {
    stepById.set(step.id, step);
  }
  const assistantSteps = sortedSteps.filter((s) => s.role === "assistant");

  const { usageByStepSeq, orphanUsageRows } = matchUsageRowsToSteps(
    sortedUsageRows,
    assistantSteps,
  );

  const sessionBaseMs =
    toTimestampMs(session.startedAt) ?? toTimestampMs(session.createdAt) ?? 0;

  const internalSpans: InternalSpan[] = [];
  const tokenCurve: SessionProfilerTokenCurvePoint[] = [];

  // Track LLM attempt spans in time order to compute failed-to-retry gaps
  interface LlmAttemptMarker {
    spanId: string;
    stepSeq: number | null;
    status: SessionProfilerSpanStatus;
    startMs: number;
    endMs: number;
  }
  const llmAttemptMarkers: LlmAttemptMarker[] = [];

  let cumulativeTokensIn = 0;
  let cumulativeTokensOut = 0;
  let cumulativeCostMicroUsd = 0;

  // ── 1. LLM turns from assistant steps + matched usage rows ────────────────
  for (const step of assistantSteps) {
    const matchedRows = usageByStepSeq.get(step.seq) ?? [];
    const succeededRows = matchedRows.filter((r) => r.status === "succeeded");
    const failedRows = matchedRows.filter((r) => r.status !== "succeeded");

    // Emit failed usage rows attached to this step first
    for (let i = 0; i < failedRows.length; i++) {
      const row = failedRows[i];
      const durationMs = toNonNegativeInt(row.latencyMs);
      const endMs = toTimestampMs(row.createdAt) ?? sessionBaseMs;
      const startMs = endMs - durationMs;
      const provider = sanitizeSingleLine(row.providerId, 64);
      const model = sanitizeSingleLine(row.model, 96);
      const errorSummary = sanitizeSingleLine(row.errorKind, 120);
      const spanStatus = normalizeUsageStatus(row.status, row.errorKind);
      const spanId = `llm:usage-${row.id || `${step.seq}-fail-${i}`}`;
      const label = sanitizeSingleLine(
        `LLM turn #${step.seq} attempt failed${model ? ` (${model})` : ""}${errorSummary ? `: ${errorSummary}` : ""}`,
        180,
      )!;

      internalSpans.push({
        spanId,
        parentId: null,
        lane: "llm_turn",
        label,
        stepSeq: step.seq,
        status: spanStatus,
        startMs,
        endMs,
        durationMs,
        tokensIn: toNonNegativeInt(row.tokensIn),
        tokensOut: toNonNegativeInt(row.tokensOut),
        cacheReadTokens: Math.min(
          toNonNegativeInt(row.tokensIn),
          toNonNegativeInt(row.cachedTokens),
        ),
        costMicroUsd: 0,
        provider,
        model,
        errorSummary,
      });

      llmAttemptMarkers.push({
        spanId,
        stepSeq: step.seq,
        status: spanStatus,
        startMs,
        endMs,
      });
    }

    const tokenSourceRows =
      succeededRows.length > 0 ? succeededRows : matchedRows;
    const usageTokensIn = tokenSourceRows.reduce(
      (sum, r) => sum + toNonNegativeInt(r.tokensIn),
      0,
    );
    const usageTokensOut = tokenSourceRows.reduce(
      (sum, r) => sum + toNonNegativeInt(r.tokensOut),
      0,
    );
    const usageCachedTokens = tokenSourceRows.reduce(
      (sum, r) => sum + toNonNegativeInt(r.cachedTokens),
      0,
    );
    const usageLatencyMs = succeededRows.reduce(
      (sum, r) => sum + toNonNegativeInt(r.latencyMs),
      0,
    );

    const stepTokensIn = toNonNegativeInt(step.tokensIn);
    const stepTokensOut = toNonNegativeInt(step.tokensOut);
    const tokensIn = stepTokensIn > 0 ? stepTokensIn : usageTokensIn;
    const tokensOut = stepTokensOut > 0 ? stepTokensOut : usageTokensOut;
    const cacheReadTokens = Math.min(tokensIn, usageCachedTokens);
    const stepLatencyMs = toNonNegativeInt(step.latencyMs);
    const durationMs = stepLatencyMs > 0 ? stepLatencyMs : usageLatencyMs;
    const costMicroUsd = toNonNegativeInt(step.costMicroUsd);

    const firstRow = tokenSourceRows[0] ?? null;
    const provider = sanitizeSingleLine(
      step.provider ?? firstRow?.providerId ?? null,
      64,
    );
    const model = sanitizeSingleLine(step.model ?? firstRow?.model ?? null, 96);

    const endMs = toTimestampMs(step.createdAt) ?? sessionBaseMs + durationMs;
    const startMs = endMs - durationMs;
    const spanId = `llm:step-${step.seq}`;
    const label = sanitizeSingleLine(
      `LLM turn #${step.seq}${model ? ` (${model})` : ""}`,
      180,
    )!;

    internalSpans.push({
      spanId,
      parentId: null,
      lane: "llm_turn",
      label,
      stepSeq: step.seq,
      status: "ok",
      startMs,
      endMs,
      durationMs,
      tokensIn,
      tokensOut,
      cacheReadTokens,
      costMicroUsd,
      provider,
      model,
      errorSummary: null,
    });

    llmAttemptMarkers.push({
      spanId,
      stepSeq: step.seq,
      status: "ok",
      startMs,
      endMs,
    });

    // Surface hidden provider-level retries inside a single succeeded ledger row
    if (failedRows.length === 0 && succeededRows.length > 0) {
      let maxAttempts = 1;
      let retryOverheadMs = 0;
      for (const r of succeededRows) {
        const attempts = Math.max(1, toNonNegativeInt(r.attemptCount, 1));
        if (attempts > maxAttempts) maxAttempts = attempts;
        if (attempts > 1) {
          const rowLatency = toNonNegativeInt(r.latencyMs);
          const ttft = toNullableNonNegativeInt(r.ttftMs);
          const gen = toNullableNonNegativeInt(r.generationDurationMs);
          if (ttft !== null && gen !== null && rowLatency > ttft + gen) {
            retryOverheadMs += rowLatency - ttft - gen;
          } else if (rowLatency > 0) {
            retryOverheadMs += Math.round(
              rowLatency * ((attempts - 1) / attempts),
            );
          }
        }
      }
      if (maxAttempts > 1 && retryOverheadMs > 0) {
        const clampedOverhead = Math.min(durationMs, retryOverheadMs);
        internalSpans.push({
          spanId: `retry:llm-attempts-step-${step.seq}`,
          parentId: spanId,
          lane: "retry_gap",
          label: sanitizeSingleLine(
            `LLM retry overhead (step #${step.seq}, ${maxAttempts} attempts)`,
            180,
          )!,
          stepSeq: step.seq,
          status: "retry",
          startMs,
          endMs: startMs + clampedOverhead,
          durationMs: clampedOverhead,
          tokensIn: 0,
          tokensOut: 0,
          cacheReadTokens: 0,
          costMicroUsd: 0,
          provider,
          model,
          errorSummary: null,
        });
      }
    }

    // Per-turn token growth & cache hit curve
    cumulativeTokensIn += tokensIn;
    cumulativeTokensOut += tokensOut;
    cumulativeCostMicroUsd += costMicroUsd;
    const cacheHitPct =
      tokensIn > 0 ? roundTo((cacheReadTokens / tokensIn) * 100, 2) : 0;

    tokenCurve.push({
      stepSeq: step.seq,
      tokensIn,
      cumulativeTokensIn,
      tokensOut,
      cumulativeTokensOut,
      cacheReadTokens,
      cacheHitPct,
      costMicroUsd,
      cumulativeCostMicroUsd,
      provider,
      model,
    });
  }

  // ── 2. Orphan usage rows (failed calls or sessions with usage but no assistant steps) ──
  for (let i = 0; i < orphanUsageRows.length; i++) {
    const row = orphanUsageRows[i];
    const durationMs = toNonNegativeInt(row.latencyMs);
    const endMs = toTimestampMs(row.createdAt) ?? sessionBaseMs + durationMs;
    const startMs = endMs - durationMs;
    const tokensIn = toNonNegativeInt(row.tokensIn);
    const tokensOut = toNonNegativeInt(row.tokensOut);
    const cacheReadTokens = Math.min(
      tokensIn,
      toNonNegativeInt(row.cachedTokens),
    );
    const provider = sanitizeSingleLine(row.providerId, 64);
    const model = sanitizeSingleLine(row.model, 96);
    const errorSummary = sanitizeSingleLine(row.errorKind, 120);
    const status = normalizeUsageStatus(row.status, row.errorKind);
    const explicitSeq = toNullableNonNegativeInt(row.stepSeq);
    const stepSeq =
      explicitSeq !== null && explicitSeq > 0 ? explicitSeq : null;
    const spanId = `llm:usage-${row.id || `orphan-${i}`}`;
    const label = sanitizeSingleLine(
      status === "ok"
        ? `LLM call${model ? ` (${model})` : ""}`
        : `LLM call ${status}${model ? ` (${model})` : ""}${errorSummary ? `: ${errorSummary}` : ""}`,
      180,
    )!;

    internalSpans.push({
      spanId,
      parentId: null,
      lane: "llm_turn",
      label,
      stepSeq,
      status,
      startMs,
      endMs,
      durationMs,
      tokensIn,
      tokensOut,
      cacheReadTokens,
      costMicroUsd: 0,
      provider,
      model,
      errorSummary,
    });

    llmAttemptMarkers.push({
      spanId,
      stepSeq,
      status,
      startMs,
      endMs,
    });

    // If there are no assistant steps at all, still populate tokenCurve from succeeded orphan rows
    if (assistantSteps.length === 0 && status === "ok") {
      cumulativeTokensIn += tokensIn;
      cumulativeTokensOut += tokensOut;
      const cacheHitPct =
        tokensIn > 0 ? roundTo((cacheReadTokens / tokensIn) * 100, 2) : 0;
      tokenCurve.push({
        stepSeq: stepSeq ?? i + 1,
        tokensIn,
        cumulativeTokensIn,
        tokensOut,
        cumulativeTokensOut,
        cacheReadTokens,
        cacheHitPct,
        costMicroUsd: 0,
        cumulativeCostMicroUsd,
        provider,
        model,
      });
    }
  }

  // Emit retry_gap spans between failed LLM attempts and subsequent LLM attempts
  const orderedLlmAttempts = [...llmAttemptMarkers].sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.spanId.localeCompare(b.spanId);
  });
  for (let i = 0; i < orderedLlmAttempts.length - 1; i++) {
    const prev = orderedLlmAttempts[i];
    const next = orderedLlmAttempts[i + 1];
    if (prev.status === "ok") continue;
    const gapMs = Math.round(next.startMs - prev.endMs);
    if (gapMs > 0 && gapMs <= RETRY_GAP_MAX_WINDOW_MS) {
      internalSpans.push({
        spanId: `retry:llm-${prev.spanId}-to-${next.spanId}`,
        parentId: null,
        lane: "retry_gap",
        label: sanitizeSingleLine(
          `LLM retry backoff${next.stepSeq !== null ? ` (step #${next.stepSeq})` : ""}`,
          180,
        )!,
        stepSeq: next.stepSeq ?? prev.stepSeq,
        status: "retry",
        startMs: prev.endMs,
        endMs: next.startMs,
        durationMs: gapMs,
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        costMicroUsd: 0,
        errorSummary: null,
      });
    }
  }

  // ── 3. Tool call spans ────────────────────────────────────────────────────
  const toolRecords: InternalToolRecord[] = [];
  const toolCallByApprovalRef = new Map<
    string,
    {
      tc: SessionProfilerToolCallInput;
      parentId: string | null;
      stepSeq: number | null;
    }
  >();

  const resolveToolParent = (
    tc: SessionProfilerToolCallInput,
  ): { parentId: string | null; stepSeq: number | null } => {
    if (tc.stepId) {
      const step = stepById.get(tc.stepId);
      if (step) {
        return {
          parentId: step.role === "assistant" ? `llm:step-${step.seq}` : null,
          stepSeq: step.seq,
        };
      }
    }
    const tcTs = toTimestampMs(tc.createdAt);
    if (tcTs !== null && assistantSteps.length > 0) {
      let best: SessionProfilerStepInput | null = null;
      for (const s of assistantSteps) {
        const sTs = toTimestampMs(s.createdAt);
        if (sTs !== null && sTs <= tcTs) {
          best = s;
        }
      }
      if (best) {
        return { parentId: `llm:step-${best.seq}`, stepSeq: best.seq };
      }
    }
    return { parentId: null, stepSeq: null };
  };

  for (let i = 0; i < sortedToolCalls.length; i++) {
    const tc = sortedToolCalls[i];
    const toolName = sanitizeToolName(tc.toolName);
    const tier = normalizeTier(tc.tier);
    const status = normalizeToolStatus(tc.status);
    const durationMs = toNonNegativeInt(tc.durationMs);
    const createdMs = toTimestampMs(tc.createdAt) ?? sessionBaseMs;
    const changedMs = toTimestampMs(tc.stateChangedAt);
    const { parentId, stepSeq } = resolveToolParent(tc);

    let startMs = createdMs;
    let endMs = createdMs + durationMs;

    if (
      changedMs !== null &&
      changedMs >= createdMs &&
      status !== "awaiting_approval"
    ) {
      if (tc.approvalId || changedMs - createdMs > durationMs + 500) {
        endMs = changedMs;
        startMs = Math.max(createdMs, changedMs - durationMs);
      }
    }

    const rawId = tc.id || `idx-${i}`;
    const spanId = `tool:${rawId}`;
    const errorSummary = sanitizeSingleLine(tc.errorMessage, 240);
    const tierSuffix =
      tier === "write" || tier === "dangerous" ? ` [${tier}]` : "";
    const label = sanitizeSingleLine(`Tool: ${toolName}${tierSuffix}`, 180)!;

    internalSpans.push({
      spanId,
      parentId,
      lane: "tool_call",
      label,
      stepSeq,
      toolName,
      status,
      startMs,
      endMs,
      durationMs,
      tokensIn: 0,
      tokensOut: 0,
      cacheReadTokens: 0,
      costMicroUsd: 0,
      errorSummary,
    });

    toolRecords.push({
      rawId,
      spanId,
      parentId,
      stepSeq,
      toolName,
      tier,
      status,
      startMs,
      endMs,
      durationMs,
    });

    if (tc.approvalId) {
      toolCallByApprovalRef.set(tc.approvalId, { tc, parentId, stepSeq });
    }
  }

  // ── 4. Approval wait spans (from explicit approvals + fallback from toolCalls) ──
  const coveredToolCallIds = new Set<string>();

  for (let i = 0; i < sortedApprovals.length; i++) {
    const approval = sortedApprovals[i];
    // Session-scoped derived grants are standing passes, not interactive waits
    if (approval.scope === "session") continue;

    const matched =
      (approval.approvalKey
        ? toolCallByApprovalRef.get(approval.approvalKey)
        : undefined) ?? toolCallByApprovalRef.get(approval.id);
    if (matched) {
      coveredToolCallIds.add(matched.tc.id);
    }

    const toolName = sanitizeToolName(
      approval.toolName || matched?.tc.toolName,
    );
    const startMs =
      toTimestampMs(approval.createdAt) ??
      toTimestampMs(matched?.tc.createdAt) ??
      sessionBaseMs;

    const decidedMs = toTimestampMs(approval.decidedAt);
    const consumedMs = toTimestampMs(approval.consumedAt);
    let endMs: number;
    if (decidedMs !== null && decidedMs >= startMs) {
      endMs = decidedMs;
    } else if (consumedMs !== null && consumedMs >= startMs) {
      endMs = consumedMs;
    } else if (approval.status === "pending") {
      endMs = resolvePendingWaitEndMs(startMs, sortedSteps, session, now);
    } else {
      const tcChangedMs = toTimestampMs(matched?.tc.stateChangedAt);
      endMs =
        tcChangedMs !== null && tcChangedMs >= startMs ? tcChangedMs : startMs;
    }

    const durationMs = Math.max(0, Math.round(endMs - startMs));
    const status = normalizeApprovalStatus(approval.status);
    const spanId = `approval:${approval.id || `idx-${i}`}`;
    const label = sanitizeSingleLine(
      `Approval wait: ${toolName} (${approval.status})`,
      180,
    )!;

    internalSpans.push({
      spanId,
      parentId: matched?.parentId ?? null,
      lane: "approval_wait",
      label,
      stepSeq: matched?.stepSeq ?? null,
      toolName,
      status,
      startMs,
      endMs,
      durationMs,
      tokensIn: 0,
      tokensOut: 0,
      cacheReadTokens: 0,
      costMicroUsd: 0,
      errorSummary: null,
    });
  }

  // Fallback approval waits derived directly from AgentToolCall when approvals rows are absent
  for (let i = 0; i < sortedToolCalls.length; i++) {
    const tc = sortedToolCalls[i];
    if (coveredToolCallIds.has(tc.id)) continue;
    const status = normalizeToolStatus(tc.status);
    if (!tc.approvalId && status !== "awaiting_approval") continue;

    const toolName = sanitizeToolName(tc.toolName);
    const startMs = toTimestampMs(tc.createdAt) ?? sessionBaseMs;
    const changedMs = toTimestampMs(tc.stateChangedAt);
    const execDurationMs = toNonNegativeInt(tc.durationMs);

    let endMs = startMs;
    if (status === "awaiting_approval") {
      endMs =
        changedMs !== null && changedMs > startMs
          ? changedMs
          : resolvePendingWaitEndMs(startMs, sortedSteps, session, now);
    } else if (changedMs !== null && changedMs > startMs) {
      endMs = Math.max(startMs, changedMs - execDurationMs);
    }

    const durationMs = Math.max(0, Math.round(endMs - startMs));
    if (durationMs === 0 && status !== "awaiting_approval") continue;

    const { parentId, stepSeq } = resolveToolParent(tc);
    const approvalStatus: SessionProfilerSpanStatus =
      status === "denied"
        ? "denied"
        : status === "awaiting_approval"
          ? "awaiting_approval"
          : "ok";
    const spanId = `approval:tool-${tc.id || `idx-${i}`}`;
    const label = sanitizeSingleLine(`Approval wait: ${toolName}`, 180)!;

    internalSpans.push({
      spanId,
      parentId,
      lane: "approval_wait",
      label,
      stepSeq,
      toolName,
      status: approvalStatus,
      startMs,
      endMs,
      durationMs,
      tokensIn: 0,
      tokensOut: 0,
      cacheReadTokens: 0,
      costMicroUsd: 0,
      errorSummary: null,
    });
  }

  // ── 5. Tool retry gaps (failed tool call -> subsequent call to same tool) ──
  const orderedToolRecords = [...toolRecords].sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.spanId.localeCompare(b.spanId);
  });
  const lastFailedByTool = new Map<string, InternalToolRecord>();

  for (const rec of orderedToolRecords) {
    const prevFailed = lastFailedByTool.get(rec.toolName);
    if (prevFailed) {
      const gapMs = Math.round(rec.startMs - prevFailed.endMs);
      if (gapMs > 0 && gapMs <= RETRY_GAP_MAX_WINDOW_MS) {
        internalSpans.push({
          spanId: `retry:tool-${prevFailed.rawId}-to-${rec.rawId}`,
          parentId: rec.parentId,
          lane: "retry_gap",
          label: sanitizeSingleLine(`Retry gap: ${rec.toolName}`, 180)!,
          stepSeq: rec.stepSeq,
          toolName: rec.toolName,
          status: "retry",
          startMs: prevFailed.endMs,
          endMs: rec.startMs,
          durationMs: gapMs,
          tokensIn: 0,
          tokensOut: 0,
          cacheReadTokens: 0,
          costMicroUsd: 0,
          errorSummary: null,
        });
      }
    }
    if (TOOL_RETRYABLE_ERROR_STATUSES.has(rec.status)) {
      lastFailedByTool.set(rec.toolName, rec);
    } else {
      lastFailedByTool.delete(rec.toolName);
    }
  }

  // ── 6. Normalize timeline origin, totalDurationMs, and shareOfTotalPct ────
  let originMs = sessionBaseMs;
  for (const span of internalSpans) {
    if (span.startMs < originMs) {
      originMs = span.startMs;
    }
  }

  let endAnchorMs = Math.max(
    originMs,
    toTimestampMs(session.finishedAt) ?? originMs,
  );
  for (const span of internalSpans) {
    if (span.endMs > endAnchorMs) {
      endAnchorMs = span.endMs;
    }
  }

  let totalDurationMs = Math.max(0, Math.round(endAnchorMs - originMs));
  if (totalDurationMs === 0 && internalSpans.length > 0) {
    totalDurationMs = internalSpans.reduce(
      (sum, s) => sum + (s.parentId === null ? s.durationMs : 0),
      0,
    );
  }

  const spans: SessionProfilerSpan[] = internalSpans
    .map((s) => {
      const offsetMs = Math.max(0, Math.round(s.startMs - originMs));
      const durationMs = Math.max(0, Math.round(s.durationMs));
      const shareOfTotalPct =
        totalDurationMs > 0
          ? roundTo(Math.min(100, (durationMs / totalDurationMs) * 100), 2)
          : 0;

      const out: SessionProfilerSpan = {
        spanId: s.spanId,
        parentId: s.parentId,
        lane: s.lane,
        label: s.label,
        stepSeq: s.stepSeq,
        ...(s.toolName !== undefined ? { toolName: s.toolName } : {}),
        status: s.status,
        offsetMs,
        durationMs,
        shareOfTotalPct,
        tokensIn: s.tokensIn,
        tokensOut: s.tokensOut,
        cacheReadTokens: s.cacheReadTokens,
        costMicroUsd: s.costMicroUsd,
        ...(s.provider !== undefined ? { provider: s.provider } : {}),
        ...(s.model !== undefined ? { model: s.model } : {}),
        ...(s.errorSummary !== undefined
          ? { errorSummary: s.errorSummary }
          : {}),
      };
      return out;
    })
    .sort((a, b) => {
      if (a.offsetMs !== b.offsetMs) return a.offsetMs - b.offsetMs;
      const sa = a.stepSeq ?? Number.MAX_SAFE_INTEGER;
      const sb = b.stepSeq ?? Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;
      const la = LANE_SORT_PRIORITY[a.lane];
      const lb = LANE_SORT_PRIORITY[b.lane];
      if (la !== lb) return la - lb;
      return a.spanId.localeCompare(b.spanId);
    });

  // ── 7. Tool bottlenecks & summary KPIs ────────────────────────────────────
  const toolBottlenecks = buildToolBottlenecks(sortedToolCalls);

  let llmDurationMs = 0;
  let toolDurationMs = 0;
  let approvalWaitMs = 0;
  let retryGapMs = 0;
  let llmTurnCount = 0;
  let approvalWaitCount = 0;
  let retryGapCount = 0;

  for (const s of spans) {
    switch (s.lane) {
      case "llm_turn":
        llmDurationMs += s.durationMs;
        llmTurnCount += 1;
        break;
      case "tool_call":
        toolDurationMs += s.durationMs;
        break;
      case "approval_wait":
        approvalWaitMs += s.durationMs;
        approvalWaitCount += 1;
        break;
      case "retry_gap":
        retryGapMs += s.durationMs;
        retryGapCount += 1;
        break;
    }
  }

  const toolCallCount = sortedToolCalls.length;
  const toolErrorCount = toolBottlenecks.reduce(
    (s, tb) => s + tb.errorCount,
    0,
  );

  let totalTokensIn = tokenCurve.reduce((s, p) => s + p.tokensIn, 0);
  let totalTokensOut = tokenCurve.reduce((s, p) => s + p.tokensOut, 0);
  const totalCacheReadTokens = tokenCurve.reduce(
    (s, p) => s + p.cacheReadTokens,
    0,
  );
  const totalCostMicroUsd = tokenCurve.reduce((s, p) => s + p.costMicroUsd, 0);

  if (tokenCurve.length === 0) {
    totalTokensIn = toNonNegativeInt(session.totalTokensIn);
    totalTokensOut = toNonNegativeInt(session.totalTokensOut);
  }

  const overallCacheHitPct =
    totalTokensIn > 0
      ? roundTo(Math.min(100, (totalCacheReadTokens / totalTokensIn) * 100), 2)
      : 0;

  const topBottleneck = toolBottlenecks[0] ?? null;

  const summary: SessionProfilerSummary = {
    totalDurationMs,
    llmDurationMs,
    toolDurationMs,
    approvalWaitMs,
    retryGapMs,
    spanCount: spans.length,
    llmTurnCount,
    toolCallCount,
    toolErrorCount,
    approvalWaitCount,
    retryGapCount,
    totalTokensIn,
    totalTokensOut,
    totalCacheReadTokens,
    overallCacheHitPct,
    totalCostMicroUsd,
    bottleneckToolName: topBottleneck?.toolName ?? null,
    bottleneckToolSharePct: topBottleneck?.shareOfToolTimePct ?? 0,
    usageLedgerAvailable: !degradedSet.has("ai_usage_ledger"),
  };

  // ── 8. Optimization hints ─────────────────────────────────────────────────
  const optimizationHints = buildOptimizationHints({
    spans,
    toolBottlenecks,
    tokenCurve,
    summary,
    toolRecords,
    hasUsageRows: sortedUsageRows.length > 0,
  });

  // ── 9. Session meta & deterministic SHA-256 ───────────────────────────────
  const sessionMeta: SessionProfilerSessionMeta = {
    sessionId: session.id,
    kind: sanitizeSingleLine(session.kind, 64) ?? "unknown",
    status: sanitizeSingleLine(session.status, 64) ?? "unknown",
    title: sanitizeSingleLine(session.title, 200),
    startedAt: toIsoOrNull(session.startedAt),
    finishedAt: toIsoOrNull(session.finishedAt),
    createdAt: toIsoRequired(session.createdAt),
  };

  const canonicalPayload: SessionProfileCanonicalPayload = {
    schemaVersion: SESSION_PROFILE_SCHEMA_VERSION,
    session: sessionMeta,
    summary,
    spans,
    toolBottlenecks,
    tokenCurve,
    optimizationHints,
    degradedSources,
  };

  const profileSha256 = computeSessionProfileSha256(canonicalPayload);
  const generatedAt = (now ?? new Date()).toISOString();

  return {
    ...canonicalPayload,
    profileSha256,
    generatedAt,
  };
}

// ── Deterministic Scrubbed Markdown Report Renderer ─────────────────────────

/**
 * Renders a deterministic, ticket-ready, secret-scrubbed Markdown summary from
 * a `SessionProfileResult`. Excludes wall-clock `generatedAt` so identical
 * session snapshots produce byte-identical Markdown and `markdownSha256`.
 */
export function renderSessionProfileMarkdown(
  profile: SessionProfileResult,
): string {
  const {
    session,
    summary,
    spans,
    toolBottlenecks,
    tokenCurve,
    optimizationHints,
    degradedSources,
    profileSha256,
  } = profile;

  const lines: string[] = [];
  lines.push(`# Session Execution Profile — ${session.sessionId}`);
  lines.push("");
  lines.push(`- **Schema Version**: \`${profile.schemaVersion}\``);
  lines.push(`- **Session ID**: \`${session.sessionId}\``);
  lines.push(
    `- **Kind / Status**: \`${escapeMdCell(session.kind)}\` / \`${escapeMdCell(session.status)}\``,
  );
  if (session.title) {
    lines.push(`- **Title**: ${escapeMdCell(session.title)}`);
  }
  lines.push(`- **Created At**: \`${session.createdAt}\``);
  if (session.startedAt) {
    lines.push(`- **Started At**: \`${session.startedAt}\``);
  }
  if (session.finishedAt) {
    lines.push(`- **Finished At**: \`${session.finishedAt}\``);
  }
  lines.push(`- **Profile SHA-256**: \`${profileSha256}\``);
  if (degradedSources.length > 0) {
    lines.push(
      `- **Degraded Sources (fail-open)**: ${degradedSources.map((d) => `\`${escapeMdCell(d)}\``).join(", ")}`,
    );
  }
  lines.push("");

  // KPI Summary
  lines.push("## KPI Summary");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Total Wall-Clock Duration | ${summary.totalDurationMs} ms |`);
  lines.push(
    `| LLM Turns / Time | ${summary.llmTurnCount} / ${summary.llmDurationMs} ms |`,
  );
  lines.push(
    `| Tool Calls / Errors / Time | ${summary.toolCallCount} / ${summary.toolErrorCount} / ${summary.toolDurationMs} ms |`,
  );
  lines.push(
    `| Approval Waits / Time | ${summary.approvalWaitCount} / ${summary.approvalWaitMs} ms |`,
  );
  lines.push(
    `| Retry Gaps / Time | ${summary.retryGapCount} / ${summary.retryGapMs} ms |`,
  );
  lines.push(
    `| Tokens (In / Out / Cache Read) | ${summary.totalTokensIn} / ${summary.totalTokensOut} / ${summary.totalCacheReadTokens} |`,
  );
  lines.push(`| Overall Prompt Cache Hit | ${summary.overallCacheHitPct}% |`);
  lines.push(
    `| Total Cost | ${formatUsdFromMicro(summary.totalCostMicroUsd)} (${summary.totalCostMicroUsd} micro-USD) |`,
  );
  lines.push(
    `| Top Bottleneck Tool | ${summary.bottleneckToolName ? `\`${escapeMdCell(summary.bottleneckToolName)}\` (${summary.bottleneckToolSharePct}%)` : "None"} |`,
  );
  lines.push("");

  // Optimization Hints
  lines.push("## Optimization Hints");
  lines.push("");
  if (optimizationHints.length === 0) {
    lines.push("_No optimization anomalies detected for this session._");
  } else {
    for (const hint of optimizationHints) {
      lines.push(
        `- **[${hint.severity.toUpperCase()}] \`${hint.code}\` — ${escapeMdCell(hint.title)}**`,
      );
      lines.push(`  - Observed: ${escapeMdCell(hint.detail)}`);
      lines.push(`  - Recommendation: ${escapeMdCell(hint.recommendation)}`);
    }
  }
  lines.push("");

  // Tool Bottleneck Leaderboard
  lines.push("## Tool Bottleneck Leaderboard");
  lines.push("");
  if (toolBottlenecks.length === 0) {
    lines.push("_No tool calls recorded in this session._");
  } else {
    lines.push(
      "| Tool | Tier | Calls | Errors | Error % | Total ms | Avg ms | P95 ms | Max ms | Tool Share % |",
    );
    lines.push(
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const tb of toolBottlenecks) {
      lines.push(
        `| \`${escapeMdCell(tb.toolName)}\` | ${escapeMdCell(tb.tier)} | ${tb.callCount} | ${tb.errorCount} | ${tb.errorRatePct}% | ${tb.totalMs} | ${tb.avgMs} | ${tb.p95Ms} | ${tb.maxMs} | ${tb.shareOfToolTimePct}% |`,
      );
    }
  }
  lines.push("");

  // Token Growth & Cache Hit Curve
  lines.push("## Per-Turn Token Growth & Prompt Cache Curve");
  lines.push("");
  if (tokenCurve.length === 0) {
    lines.push("_No LLM token telemetry recorded in this session._");
  } else {
    lines.push(
      "| Step | Tokens In | Cumulative In | Tokens Out | Cache Read | Cache Hit % | Cost (micro-USD) | Model |",
    );
    lines.push("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
    for (const pt of tokenCurve) {
      lines.push(
        `| ${pt.stepSeq} | ${pt.tokensIn} | ${pt.cumulativeTokensIn} | ${pt.tokensOut} | ${pt.cacheReadTokens} | ${pt.cacheHitPct}% | ${pt.costMicroUsd} | ${escapeMdCell(pt.model ?? "-")} |`,
      );
    }
  }
  lines.push("");

  // Flamegraph Spans
  lines.push("## Execution Flamegraph Spans");
  lines.push("");
  if (spans.length === 0) {
    lines.push("_No execution spans recorded in this session._");
  } else {
    const visibleSpans = spans.slice(0, MAX_MARKDOWN_SPANS);
    lines.push(
      "| Offset ms | Duration ms | Share % | Lane | Step | Status | Label |",
    );
    lines.push("| ---: | ---: | ---: | --- | ---: | --- | --- |");
    for (const span of visibleSpans) {
      lines.push(
        `| ${span.offsetMs} | ${span.durationMs} | ${span.shareOfTotalPct}% | \`${span.lane}\` | ${span.stepSeq ?? "-"} | \`${span.status}\` | ${escapeMdCell(span.label)} |`,
      );
    }
    if (spans.length > MAX_MARKDOWN_SPANS) {
      lines.push("");
      lines.push(
        `_Showing first ${MAX_MARKDOWN_SPANS} of ${spans.length} spans; fetch JSON profile for the complete trace._`,
      );
    }
  }
  lines.push("");

  return lines.join("\n");
}

export function buildProfileExportFilename(sessionId: string): string {
  const shortId =
    sessionId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "session";
  return `session-profile-${shortId}.md`;
}
