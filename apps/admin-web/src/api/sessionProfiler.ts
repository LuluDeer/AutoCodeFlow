/**
 * Wave 58 API client:
 *   - BE-10: `GET /agent/session-profiler/:sessionId`
 *            `GET /agent/session-profiler/:sessionId/export`
 *   - BE-9:  `POST /kb-retrieval/grounding/verify`
 *
 * `client` already configures the `/api` baseURL and unwraps `{ code, data }` envelopes.
 *
 * Type policy: ZERO standalone `interface` or `type Foo = ...` declarations in this file.
 * All shared contracts live in `src/components/workbench/sessionProfilerTypes.ts`
 * and are re-exported via `export type { ... }` to keep `check-web-type-drift` at 0.
 */
import { client } from './client';
import {
  CONFIDENTIALITY_ALERT_KINDS,
  CONFIDENTIALITY_ALERT_SEVERITIES,
  GROUNDING_CLAIM_STATUSES,
  GROUNDING_MAX_INLINE_SOURCES,
  GROUNDING_MAX_KB_DOC_IDS,
  GROUNDING_MAX_REPLY_CHARS,
  GROUNDING_NUMERIC_KINDS,
  GROUNDING_SENSITIVITIES,
  GROUNDING_SOURCE_ORIGINS,
  GROUNDING_VERDICTS,
  SESSION_PROFILER_HINT_CODES,
  SESSION_PROFILER_HINT_SEVERITIES,
  SESSION_PROFILER_SPAN_LANES,
  SESSION_PROFILER_SPAN_STATUSES,
  type ConfidentialityAlertKind,
  type ConfidentialityAlertSeverity,
  type GroundingClaimItem,
  type GroundingClaimStatus,
  type GroundingConfidentialityAlert,
  type GroundingInlineSourceDraft,
  type GroundingNumericCheck,
  type GroundingNumericKind,
  type GroundingSensitivity,
  type GroundingSourceOrigin,
  type GroundingSourceSummary,
  type GroundingSuggestedCitation,
  type GroundingVerdict,
  type InlineGroundingSourceRequest,
  type SessionProfileExportResponseDto,
  type SessionProfileResponseDto,
  type SessionProfilerAndGroundingDrawerProps,
  type SessionProfilerHintCode,
  type SessionProfilerHintSeverity,
  type SessionProfilerOptimizationHintDto,
  type SessionProfilerSessionMetaDto,
  type SessionProfilerSpanDto,
  type SessionProfilerSpanLane,
  type SessionProfilerSpanStatus,
  type SessionProfilerSummaryDto,
  type SessionProfilerTabKey,
  type SessionProfilerTokenCurvePointDto,
  type SessionProfilerToolBottleneckDto,
  type VerifyGroundingRequest,
  type VerifyGroundingResponse,
} from '../components/workbench/sessionProfilerTypes';

export type {
  ConfidentialityAlertKind,
  ConfidentialityAlertSeverity,
  GroundingClaimItem,
  GroundingClaimStatus,
  GroundingConfidentialityAlert,
  GroundingInlineSourceDraft,
  GroundingNumericCheck,
  GroundingNumericKind,
  GroundingSensitivity,
  GroundingSourceOrigin,
  GroundingSourceSummary,
  GroundingSuggestedCitation,
  GroundingVerdict,
  InlineGroundingSourceRequest,
  SessionProfileExportResponseDto,
  SessionProfileResponseDto,
  SessionProfilerAndGroundingDrawerProps,
  SessionProfilerHintCode,
  SessionProfilerHintSeverity,
  SessionProfilerOptimizationHintDto,
  SessionProfilerSessionMetaDto,
  SessionProfilerSpanDto,
  SessionProfilerSpanLane,
  SessionProfilerSpanStatus,
  SessionProfilerSummaryDto,
  SessionProfilerTabKey,
  SessionProfilerTokenCurvePointDto,
  SessionProfilerToolBottleneckDto,
  VerifyGroundingRequest,
  VerifyGroundingResponse,
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const num = asNumber(value, fallback);
  return num >= 0 ? num : fallback;
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  return Math.round(asNonNegativeNumber(value, fallback));
}

function asNullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? Math.round(num) : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asIntList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'number' ? item : Number(item)))
    .filter((num) => Number.isFinite(num))
    .map((num) => Math.round(num));
}

function asEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function normalizeSessionMeta(raw: unknown): SessionProfilerSessionMetaDto {
  const obj = asRecord(raw);
  return {
    sessionId: asString(obj.sessionId),
    kind: asString(obj.kind, 'chat'),
    status: asString(obj.status, 'unknown'),
    title: asNullableString(obj.title),
    startedAt: asNullableString(obj.startedAt),
    finishedAt: asNullableString(obj.finishedAt),
    createdAt: asString(obj.createdAt),
  };
}

function normalizeSummary(raw: unknown): SessionProfilerSummaryDto {
  const obj = asRecord(raw);
  return {
    totalDurationMs: asNonNegativeNumber(obj.totalDurationMs),
    llmDurationMs: asNonNegativeNumber(obj.llmDurationMs),
    toolDurationMs: asNonNegativeNumber(obj.toolDurationMs),
    approvalWaitMs: asNonNegativeNumber(obj.approvalWaitMs),
    retryGapMs: asNonNegativeNumber(obj.retryGapMs),
    spanCount: asNonNegativeInt(obj.spanCount),
    llmTurnCount: asNonNegativeInt(obj.llmTurnCount),
    toolCallCount: asNonNegativeInt(obj.toolCallCount),
    toolErrorCount: asNonNegativeInt(obj.toolErrorCount),
    approvalWaitCount: asNonNegativeInt(obj.approvalWaitCount),
    retryGapCount: asNonNegativeInt(obj.retryGapCount),
    totalTokensIn: asNonNegativeInt(obj.totalTokensIn),
    totalTokensOut: asNonNegativeInt(obj.totalTokensOut),
    totalCacheReadTokens: asNonNegativeInt(obj.totalCacheReadTokens),
    overallCacheHitPct: Math.min(100, asNonNegativeNumber(obj.overallCacheHitPct)),
    totalCostMicroUsd: asNonNegativeInt(obj.totalCostMicroUsd),
    bottleneckToolName: asNullableString(obj.bottleneckToolName),
    bottleneckToolSharePct: Math.min(100, asNonNegativeNumber(obj.bottleneckToolSharePct)),
    usageLedgerAvailable: Boolean(obj.usageLedgerAvailable),
  };
}

function normalizeSpan(raw: unknown, idx: number): SessionProfilerSpanDto {
  const obj = asRecord(raw);
  return {
    spanId: asString(obj.spanId, `span-${idx + 1}`),
    parentId: asNullableString(obj.parentId),
    lane: asEnum<SessionProfilerSpanLane>(obj.lane, SESSION_PROFILER_SPAN_LANES, 'llm_turn'),
    label: asString(obj.label, `Span #${idx + 1}`),
    stepSeq: asNullableInt(obj.stepSeq),
    ...(typeof obj.toolName === 'string' ? { toolName: obj.toolName } : {}),
    status: asEnum<SessionProfilerSpanStatus>(obj.status, SESSION_PROFILER_SPAN_STATUSES, 'unknown'),
    offsetMs: asNonNegativeNumber(obj.offsetMs),
    durationMs: asNonNegativeNumber(obj.durationMs),
    shareOfTotalPct: Math.min(100, asNonNegativeNumber(obj.shareOfTotalPct)),
    tokensIn: asNonNegativeInt(obj.tokensIn),
    tokensOut: asNonNegativeInt(obj.tokensOut),
    cacheReadTokens: asNonNegativeInt(obj.cacheReadTokens),
    costMicroUsd: asNonNegativeInt(obj.costMicroUsd),
    provider: asNullableString(obj.provider),
    model: asNullableString(obj.model),
    errorSummary: asNullableString(obj.errorSummary),
  };
}

function normalizeToolBottleneck(raw: unknown): SessionProfilerToolBottleneckDto {
  const obj = asRecord(raw);
  return {
    toolName: asString(obj.toolName, 'unknown'),
    tier: asString(obj.tier, 'unknown'),
    callCount: asNonNegativeInt(obj.callCount),
    errorCount: asNonNegativeInt(obj.errorCount),
    errorRatePct: Math.min(100, asNonNegativeNumber(obj.errorRatePct)),
    totalMs: asNonNegativeNumber(obj.totalMs),
    avgMs: asNonNegativeNumber(obj.avgMs),
    p95Ms: asNonNegativeInt(obj.p95Ms),
    maxMs: asNonNegativeNumber(obj.maxMs),
    shareOfToolTimePct: Math.min(100, asNonNegativeNumber(obj.shareOfToolTimePct)),
  };
}

function normalizeTokenCurvePoint(raw: unknown, idx: number): SessionProfilerTokenCurvePointDto {
  const obj = asRecord(raw);
  return {
    stepSeq: asNonNegativeInt(obj.stepSeq, idx + 1),
    tokensIn: asNonNegativeInt(obj.tokensIn),
    cumulativeTokensIn: asNonNegativeInt(obj.cumulativeTokensIn),
    tokensOut: asNonNegativeInt(obj.tokensOut),
    cumulativeTokensOut: asNonNegativeInt(obj.cumulativeTokensOut),
    cacheReadTokens: asNonNegativeInt(obj.cacheReadTokens),
    cacheHitPct: Math.min(100, asNonNegativeNumber(obj.cacheHitPct)),
    costMicroUsd: asNonNegativeInt(obj.costMicroUsd),
    cumulativeCostMicroUsd: asNonNegativeInt(obj.cumulativeCostMicroUsd),
    provider: asNullableString(obj.provider),
    model: asNullableString(obj.model),
  };
}

function normalizeOptimizationHint(raw: unknown): SessionProfilerOptimizationHintDto {
  const obj = asRecord(raw);
  const rawEvidence = asRecord(obj.evidence);
  const evidence: Record<string, string | number | boolean | null> = {};
  for (const [key, val] of Object.entries(rawEvidence)) {
    if (
      val === null ||
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      evidence[key] = val;
    }
  }
  return {
    code: asEnum<SessionProfilerHintCode>(
      obj.code,
      SESSION_PROFILER_HINT_CODES,
      'low_prompt_cache_hit',
    ),
    severity: asEnum<SessionProfilerHintSeverity>(
      obj.severity,
      SESSION_PROFILER_HINT_SEVERITIES,
      'info',
    ),
    title: asString(obj.title),
    detail: asString(obj.detail),
    recommendation: asString(obj.recommendation),
    evidence,
  };
}

function normalizeSessionProfileResponse(raw: unknown): SessionProfileResponseDto {
  const obj = asRecord(raw);
  const spansRaw = Array.isArray(obj.spans) ? obj.spans : [];
  const bottlenecksRaw = Array.isArray(obj.toolBottlenecks) ? obj.toolBottlenecks : [];
  const curveRaw = Array.isArray(obj.tokenCurve) ? obj.tokenCurve : [];
  const hintsRaw = Array.isArray(obj.optimizationHints) ? obj.optimizationHints : [];

  return {
    schemaVersion: 'acf-session-profile/v1',
    session: normalizeSessionMeta(obj.session),
    summary: normalizeSummary(obj.summary),
    spans: spansRaw.map((item, idx) => normalizeSpan(item, idx)),
    toolBottlenecks: bottlenecksRaw.map((item) => normalizeToolBottleneck(item)),
    tokenCurve: curveRaw.map((item, idx) => normalizeTokenCurvePoint(item, idx)),
    optimizationHints: hintsRaw.map((item) => normalizeOptimizationHint(item)),
    degradedSources: asStringList(obj.degradedSources),
    profileSha256: asString(obj.profileSha256),
    generatedAt: asString(obj.generatedAt),
  };
}

function normalizeSessionProfileExportResponse(raw: unknown): SessionProfileExportResponseDto {
  const obj = asRecord(raw);
  const bottlenecksRaw = Array.isArray(obj.toolBottlenecks) ? obj.toolBottlenecks : [];
  const curveRaw = Array.isArray(obj.tokenCurve) ? obj.tokenCurve : [];
  const hintsRaw = Array.isArray(obj.optimizationHints) ? obj.optimizationHints : [];

  return {
    schemaVersion: 'acf-session-profile-export/v1',
    sessionId: asString(obj.sessionId),
    filename: asString(obj.filename, 'session-profile.md'),
    profileSha256: asString(obj.profileSha256),
    markdownSha256: asString(obj.markdownSha256),
    markdown: asString(obj.markdown),
    session: normalizeSessionMeta(obj.session),
    summary: normalizeSummary(obj.summary),
    toolBottlenecks: bottlenecksRaw.map((item) => normalizeToolBottleneck(item)),
    tokenCurve: curveRaw.map((item, idx) => normalizeTokenCurvePoint(item, idx)),
    optimizationHints: hintsRaw.map((item) => normalizeOptimizationHint(item)),
    degradedSources: asStringList(obj.degradedSources),
    exportedAt: asString(obj.exportedAt),
  };
}

function normalizeSuggestedCitation(raw: unknown): GroundingSuggestedCitation {
  const obj = asRecord(raw);
  return {
    citationIndex: asNonNegativeInt(obj.citationIndex, 1),
    docId: asNullableString(obj.docId),
    title: asString(obj.title),
    overlapScore: Math.min(1, asNonNegativeNumber(obj.overlapScore)),
    sensitivity: asEnum<GroundingSensitivity>(obj.sensitivity, GROUNDING_SENSITIVITIES, 'internal'),
    isMasked: Boolean(obj.isMasked),
  };
}

function normalizeNumericCheck(raw: unknown): GroundingNumericCheck {
  const obj = asRecord(raw);
  return {
    kind: asEnum<GroundingNumericKind>(obj.kind, GROUNDING_NUMERIC_KINDS, 'number'),
    value: asString(obj.value),
    matched: Boolean(obj.matched),
  };
}

function normalizeGroundingClaim(raw: unknown, idx: number): GroundingClaimItem {
  const obj = asRecord(raw);
  const numericRaw = Array.isArray(obj.numericChecks) ? obj.numericChecks : [];
  const suggestedRaw = Array.isArray(obj.suggestedCitations) ? obj.suggestedCitations : [];

  return {
    index: asNonNegativeInt(obj.index, idx + 1),
    text: asString(obj.text),
    citationIndices: asIntList(obj.citationIndices),
    validCitations: asIntList(obj.validCitations),
    brokenCitations: asIntList(obj.brokenCitations),
    status: asEnum<GroundingClaimStatus>(obj.status, GROUNDING_CLAIM_STATUSES, 'unsupported'),
    overlapScore: Math.min(1, asNonNegativeNumber(obj.overlapScore)),
    matchedTerms: asStringList(obj.matchedTerms),
    numericChecks: numericRaw.map((item) => normalizeNumericCheck(item)),
    hasNumericMismatch: Boolean(obj.hasNumericMismatch),
    suggestedCitations: suggestedRaw.map((item) => normalizeSuggestedCitation(item)),
    reason: asString(obj.reason),
  };
}

function normalizeGroundingSource(raw: unknown, idx: number): GroundingSourceSummary {
  const obj = asRecord(raw);
  return {
    citationIndex: asNonNegativeInt(obj.citationIndex, idx + 1),
    origin: asEnum<GroundingSourceOrigin>(obj.origin, GROUNDING_SOURCE_ORIGINS, 'inline'),
    docId: asNullableString(obj.docId),
    chunkId: asNullableString(obj.chunkId),
    title: asString(obj.title, `Source #${idx + 1}`),
    sensitivity: asEnum<GroundingSensitivity>(obj.sensitivity, GROUNDING_SENSITIVITIES, 'internal'),
    isMasked: Boolean(obj.isMasked),
    snippet: asString(obj.snippet),
    citedByCount: asNonNegativeInt(obj.citedByCount),
  };
}

function normalizeConfidentialityAlert(raw: unknown): GroundingConfidentialityAlert {
  const obj = asRecord(raw);
  return {
    kind: asEnum<ConfidentialityAlertKind>(
      obj.kind,
      CONFIDENTIALITY_ALERT_KINDS,
      'unredacted_secret',
    ),
    severity: asEnum<ConfidentialityAlertSeverity>(
      obj.severity,
      CONFIDENTIALITY_ALERT_SEVERITIES,
      'high',
    ),
    claimIndex: asNullableInt(obj.claimIndex),
    sourceIndex: asNullableInt(obj.sourceIndex),
    docId: asNullableString(obj.docId),
    sourceTitle: asNullableString(obj.sourceTitle),
    matchedLength: asNullableInt(obj.matchedLength),
    redactedPreview: asNullableString(obj.redactedPreview),
    message: asString(obj.message),
  };
}

function normalizeVerifyGroundingResponse(raw: unknown): VerifyGroundingResponse {
  const obj = asRecord(raw);
  const claimsRaw = Array.isArray(obj.claims) ? obj.claims : [];
  const sourcesRaw = Array.isArray(obj.sources) ? obj.sources : [];
  const alertsRaw = Array.isArray(obj.confidentialityAlerts) ? obj.confidentialityAlerts : [];

  return {
    faithfulnessScore: Math.min(100, asNonNegativeInt(obj.faithfulnessScore)),
    citationCoveragePct: Math.min(100, asNonNegativeNumber(obj.citationCoveragePct)),
    verdict: asEnum<GroundingVerdict>(obj.verdict, GROUNDING_VERDICTS, 'needs_review'),
    totalClaims: asNonNegativeInt(obj.totalClaims),
    citedClaimCount: asNonNegativeInt(obj.citedClaimCount),
    supportedCount: asNonNegativeInt(obj.supportedCount),
    partiallySupportedCount: asNonNegativeInt(obj.partiallySupportedCount),
    unsupportedCount: asNonNegativeInt(obj.unsupportedCount),
    brokenCitationCount: asNonNegativeInt(obj.brokenCitationCount),
    skippedKbDocCount: asNonNegativeInt(obj.skippedKbDocCount),
    maskedSourceCount: asNonNegativeInt(obj.maskedSourceCount),
    claims: claimsRaw.map((item, idx) => normalizeGroundingClaim(item, idx)),
    sources: sourcesRaw.map((item, idx) => normalizeGroundingSource(item, idx)),
    confidentialityAlerts: alertsRaw.map((item) => normalizeConfidentialityAlert(item)),
    verifiedAt: asString(obj.verifiedAt),
  };
}

/**
 * GET /agent/session-profiler/:sessionId
 * Fetches deterministic execution flamegraph spans, tool bottlenecks, token/cache curve, and hints.
 */
export async function fetchSessionProfile(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionProfileResponseDto> {
  const encodedId = encodeURIComponent(sessionId.trim());
  const raw = await client.get<unknown>(`/agent/session-profiler/${encodedId}`, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeSessionProfileResponse(raw);
}

/**
 * GET /agent/session-profiler/:sessionId/export
 * Fetches deterministic scrubbed Markdown profiler report with `profileSha256` and `markdownSha256`.
 */
export async function exportSessionProfileReport(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionProfileExportResponseDto> {
  const encodedId = encodeURIComponent(sessionId.trim());
  const raw = await client.get<unknown>(`/agent/session-profiler/${encodedId}/export`, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeSessionProfileExportResponse(raw);
}

/**
 * POST /kb-retrieval/grounding/verify
 * Verifies claim-level citations & faithfulness against inline sources and/or RBAC-checked KB docs.
 * Sends strictly whitelisted fields only (`forbidNonWhitelisted: true`).
 */
export async function verifyGroundingFaithfulness(
  payload: VerifyGroundingRequest,
  signal?: AbortSignal,
): Promise<VerifyGroundingResponse> {
  const replyText = payload.replyText.slice(0, GROUNDING_MAX_REPLY_CHARS);

  const sources: InlineGroundingSourceRequest[] = (payload.sources ?? [])
    .slice(0, GROUNDING_MAX_INLINE_SOURCES)
    .map((src) => {
      const cleanTitle = src.title?.trim();
      const cleanDocId = src.docId?.trim();
      const cleanChunkId = src.chunkId?.trim();
      return {
        ...(cleanTitle ? { title: cleanTitle.slice(0, 200) } : {}),
        content: src.content.slice(0, GROUNDING_MAX_REPLY_CHARS),
        ...(cleanDocId ? { docId: cleanDocId.slice(0, 128) } : {}),
        ...(cleanChunkId ? { chunkId: cleanChunkId.slice(0, 128) } : {}),
        ...(src.sensitivity ? { sensitivity: src.sensitivity } : {}),
      };
    })
    .filter((src) => src.content.trim().length > 0);

  const kbDocIds = (payload.kbDocIds ?? [])
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, GROUNDING_MAX_KB_DOC_IDS);

  const body: VerifyGroundingRequest = {
    replyText,
    ...(sources.length > 0 ? { sources } : {}),
    ...(kbDocIds.length > 0 ? { kbDocIds } : {}),
  };

  const raw = await client.post<unknown>('/kb-retrieval/grounding/verify', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeVerifyGroundingResponse(raw);
}

/**
 * Triggers a browser file download for an exported Markdown profiler report.
 */
export function downloadProfilerMarkdownFile(filename: string, markdown: string): boolean {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return false;
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  const safeFilename = (filename.trim() || 'session-profile.md').replace(/[^a-zA-Z0-9._-]/g, '_');
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFilename.endsWith('.md') ? safeFilename : `${safeFilename}.md`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
