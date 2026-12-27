/**
 * Wave 57 Workbench Lab API client:
 *   - BE-6: `POST /agent/ptc/dry-run`
 *   - BE-7: `POST /ai/modality-sanitizer/preview`
 *   - BE-10: `POST /memory/active-recall/preview`
 *
 * `client` already configures the `/api` baseURL and unwraps `{ code, data }` envelopes.
 *
 * Type policy: NO standalone `interface` or `type Foo = ...` declarations in this file.
 * All shared contracts live in `src/components/workbench/ptcModalityRecallTypes.ts`
 * and are re-exported via `export type { ... }` to maintain zero `check-web-type-drift` drift.
 */
import { client } from './client';
import {
  LENGTH_RECOVERY_MODES,
  LENGTH_RECOVERY_SKIP_REASONS,
  PTC_ERROR_CODES,
  PTC_INNER_CALL_STATUSES,
  RECALL_DECISIONS,
  RECALL_REASONS,
  RECALL_SOURCES,
  clampPtcMaxInnerCalls,
  clampPtcTimeoutMs,
  clampScore01,
  type ActiveMemoryCitation,
  type ActiveMemoryRecallDecision,
  type ActiveMemoryRecallPreviewRequest,
  type ActiveMemoryRecallPreviewResponse,
  type ActiveMemoryRecallReason,
  type ActiveMemoryRecallSource,
  type ActiveMemoryRecallTurnKind,
  type LengthRecoveryMode,
  type LengthRecoverySkipReason,
  type ModalityCapabilityOverrides,
  type ModalityImageOffloadConfig,
  type ModalityImageOffloadResult,
  type ModalityLengthRecoveryRequest,
  type ModalityLengthRecoveryResult,
  type ModalityOffloadedImageRef,
  type ModalityPreviewContentPart,
  type ModalityPreviewImagePart,
  type ModalityPreviewMessage,
  type ModalityPreviewRole,
  type ModalityPreviewTextPart,
  type ModalityPreviewVideoPart,
  type ModalityResolvedCapabilities,
  type ModalitySanitizationResult,
  type ModalitySanitizationStats,
  type ModalitySanitizerPreviewRequest,
  type ModalitySanitizerPreviewResponse,
  type ModalityTruncatedToolCall,
  type PtcAndModalityLabDrawerProps,
  type PtcDryRunRequest,
  type PtcDryRunResponse,
  type PtcErrorCode,
  type PtcInnerCallStatus,
  type PtcInnerCallTrace,
  type PtcModalityRecallTabKey,
} from '../components/workbench/ptcModalityRecallTypes';

export type {
  ActiveMemoryCitation,
  ActiveMemoryRecallDecision,
  ActiveMemoryRecallPreviewRequest,
  ActiveMemoryRecallPreviewResponse,
  ActiveMemoryRecallReason,
  ActiveMemoryRecallSource,
  ActiveMemoryRecallTurnKind,
  LengthRecoveryMode,
  LengthRecoverySkipReason,
  ModalityCapabilityOverrides,
  ModalityImageOffloadConfig,
  ModalityImageOffloadResult,
  ModalityLengthRecoveryRequest,
  ModalityLengthRecoveryResult,
  ModalityOffloadedImageRef,
  ModalityPreviewContentPart,
  ModalityPreviewImagePart,
  ModalityPreviewMessage,
  ModalityPreviewRole,
  ModalityPreviewTextPart,
  ModalityPreviewVideoPart,
  ModalityResolvedCapabilities,
  ModalitySanitizationResult,
  ModalitySanitizationStats,
  ModalitySanitizerPreviewRequest,
  ModalitySanitizerPreviewResponse,
  ModalityTruncatedToolCall,
  PtcAndModalityLabDrawerProps,
  PtcDryRunRequest,
  PtcDryRunResponse,
  PtcErrorCode,
  PtcInnerCallStatus,
  PtcInnerCallTrace,
  PtcModalityRecallTabKey,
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

function asNonNegativeInt(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.round(num);
}

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function normalizePtcInnerCallStatus(value: unknown): PtcInnerCallStatus {
  if (typeof value === 'string' && (PTC_INNER_CALL_STATUSES as readonly string[]).includes(value)) {
    return value as PtcInnerCallStatus;
  }
  return 'error';
}

function normalizePtcErrorCode(value: unknown): PtcErrorCode | undefined {
  if (typeof value === 'string' && (PTC_ERROR_CODES as readonly string[]).includes(value)) {
    return value as PtcErrorCode;
  }
  return undefined;
}

function normalizePtcDryRunResponse(raw: unknown): PtcDryRunResponse {
  const rec = asRecord(raw);
  const rawCalls = Array.isArray(rec.innerCalls) ? rec.innerCalls : [];
  const innerCalls: PtcInnerCallTrace[] = rawCalls.map((item, idx) => {
    const callRec = asRecord(item);
    return {
      seq: asNonNegativeInt(callRec.seq, idx + 1),
      tool: asString(callRec.tool, 'unknown_tool'),
      durationMs: asNonNegativeInt(callRec.durationMs, 0),
      status: normalizePtcInnerCallStatus(callRec.status),
      summaryBytes: asNonNegativeInt(callRec.summaryBytes, 0),
    };
  });

  const errorCode = normalizePtcErrorCode(rec.errorCode);
  const error = typeof rec.error === 'string' && rec.error.length > 0 ? rec.error : undefined;
  const blockedToken =
    typeof rec.blockedToken === 'string' && rec.blockedToken.length > 0
      ? rec.blockedToken
      : undefined;

  return {
    ok: Boolean(rec.ok),
    dryRunOnly: true,
    availableTools: asStringArray(rec.availableTools),
    value: 'value' in rec ? rec.value : null,
    consoleTail: asStringArray(rec.consoleTail),
    innerCalls,
    totalDurationMs: asNonNegativeInt(rec.totalDurationMs, 0),
    estimatedTokensSaved: asNonNegativeInt(rec.estimatedTokensSaved, 0),
    truncated: Boolean(rec.truncated),
    ...(error ? { error } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(blockedToken ? { blockedToken } : {}),
  };
}

function normalizePreviewRole(value: unknown): ModalityPreviewRole {
  if (value === 'system' || value === 'user' || value === 'assistant' || value === 'tool') {
    return value;
  }
  return 'user';
}

function normalizePreviewMessage(raw: unknown): ModalityPreviewMessage {
  const rec = asRecord(raw);
  const content =
    typeof rec.content === 'string'
      ? rec.content
      : Array.isArray(rec.content)
        ? rec.content.map((part) => asRecord(part))
        : '';
  return {
    role: normalizePreviewRole(rec.role),
    content,
    ...(typeof rec.tool_call_id === 'string' ? { tool_call_id: rec.tool_call_id } : {}),
    ...(Array.isArray(rec.tool_calls)
      ? { tool_calls: rec.tool_calls.map((tc) => asRecord(tc)) }
      : {}),
  };
}

function normalizeLengthRecoveryMode(value: unknown): LengthRecoveryMode | null {
  if (typeof value === 'string' && (LENGTH_RECOVERY_MODES as readonly string[]).includes(value)) {
    return value as LengthRecoveryMode;
  }
  return null;
}

function normalizeLengthRecoverySkipReason(value: unknown): LengthRecoverySkipReason | null {
  if (
    typeof value === 'string' &&
    (LENGTH_RECOVERY_SKIP_REASONS as readonly string[]).includes(value)
  ) {
    return value as LengthRecoverySkipReason;
  }
  return null;
}

function normalizeLengthRecovery(raw: unknown): ModalityLengthRecoveryResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = asRecord(raw);
  const rawTools = Array.isArray(rec.truncatedToolCalls) ? rec.truncatedToolCalls : [];
  const truncatedToolCalls: ModalityTruncatedToolCall[] = rawTools.map((item, idx) => {
    const tcRec = asRecord(item);
    return {
      index: asNonNegativeInt(tcRec.index, idx),
      id: asNullableString(tcRec.id),
      name: asString(tcRec.name, 'tool'),
      reason: asString(tcRec.reason),
      argumentsChars: asNonNegativeInt(tcRec.argumentsChars, 0),
    };
  });

  return {
    shouldContinue: Boolean(rec.shouldContinue),
    mode: normalizeLengthRecoveryMode(rec.mode),
    skipReason: normalizeLengthRecoverySkipReason(rec.skipReason),
    continuationAttempt: asNonNegativeInt(rec.continuationAttempt, 0),
    maxContinuations: asNonNegativeInt(rec.maxContinuations, 2),
    continuationPrompt: asNullableString(rec.continuationPrompt),
    anchoredTail: asNullableString(rec.anchoredTail),
    truncatedToolCalls,
    shouldStitchReply: Boolean(rec.shouldStitchReply),
    suppressToolExecution: Boolean(rec.suppressToolExecution),
    ...(typeof rec.stitchedReply === 'string' ? { stitchedReply: rec.stitchedReply } : {}),
  };
}

function normalizeModalityPreviewResponse(
  raw: unknown,
  fallbackModel: string,
): ModalitySanitizerPreviewResponse {
  const rec = asRecord(raw);
  const capsRec = asRecord(rec.resolvedCapabilities);
  const offloadRec = asRecord(rec.imageOffload);
  const sanitizationRec = asRecord(rec.sanitization);
  const statsRec = asRecord(sanitizationRec.stats);

  const rawRefs = Array.isArray(offloadRec.offloadedRefs) ? offloadRec.offloadedRefs : [];
  const offloadedRefs: ModalityOffloadedImageRef[] = rawRefs.map((item) => {
    const refRec = asRecord(item);
    return {
      messageIndex: asNonNegativeInt(refRec.messageIndex, 0),
      partIndex: asNonNegativeInt(refRec.partIndex, 0),
      ref: asString(refRec.ref),
      estimatedTokensSaved: asNonNegativeInt(refRec.estimatedTokensSaved, 0),
    };
  });

  const rawMessages = Array.isArray(sanitizationRec.messages) ? sanitizationRec.messages : [];
  const effortClampedFrom =
    typeof statsRec.effortClampedFrom === 'string' ? statsRec.effortClampedFrom : undefined;
  const effortClampedTo =
    typeof statsRec.effortClampedTo === 'string' ? statsRec.effortClampedTo : undefined;

  return {
    targetModel: asString(rec.targetModel, fallbackModel),
    catalogMatched: Boolean(rec.catalogMatched),
    resolvedCapabilities: {
      model: asString(capsRec.model, fallbackModel),
      visionSupported: Boolean(capsRec.visionSupported),
      videoSupported: Boolean(capsRec.videoSupported),
      toolCallingSupported: Boolean(capsRec.toolCallingSupported),
      reasoningSupported: Boolean(capsRec.reasoningSupported),
      effortLevels: asStringArray(capsRec.effortLevels),
      vendor: asNullableString(capsRec.vendor),
      family: asNullableString(capsRec.family),
    },
    imageOffload: {
      enabled: offloadRec.enabled !== false,
      keepRecentImages: asNonNegativeInt(offloadRec.keepRecentImages, 2),
      offloadedCount: asNonNegativeInt(offloadRec.offloadedCount, 0),
      keptCount: asNonNegativeInt(offloadRec.keptCount, 0),
      estimatedVisionTokensSaved: asNonNegativeInt(offloadRec.estimatedVisionTokensSaved, 0),
      offloadedRefs,
    },
    sanitization: {
      messages: rawMessages.map((msg) => normalizePreviewMessage(msg)),
      requestParams: asRecord(sanitizationRec.requestParams),
      stats: {
        degraded: Boolean(statsRec.degraded),
        imagesOmitted: asNonNegativeInt(statsRec.imagesOmitted, 0),
        videosOmitted: asNonNegativeInt(statsRec.videosOmitted, 0),
        reasoningStripped: Boolean(statsRec.reasoningStripped),
        ...(effortClampedFrom ? { effortClampedFrom } : {}),
        ...(effortClampedTo ? { effortClampedTo } : {}),
        ...(typeof statsRec.toolsStripped === 'boolean'
          ? { toolsStripped: statsRec.toolsStripped }
          : {}),
        warnings: asStringArray(statsRec.warnings),
      },
    },
    lengthRecovery: normalizeLengthRecovery(rec.lengthRecovery),
  };
}

function normalizeRecallDecision(value: unknown): ActiveMemoryRecallDecision {
  if (typeof value === 'string' && (RECALL_DECISIONS as readonly string[]).includes(value)) {
    return value as ActiveMemoryRecallDecision;
  }
  return 'skip';
}

function normalizeRecallReason(value: unknown): ActiveMemoryRecallReason {
  if (typeof value === 'string' && (RECALL_REASONS as readonly string[]).includes(value)) {
    return value as ActiveMemoryRecallReason;
  }
  return 'no_recall_intent_signals';
}

function normalizeRecallSource(value: unknown): ActiveMemoryRecallSource {
  if (typeof value === 'string' && (RECALL_SOURCES as readonly string[]).includes(value)) {
    return value as ActiveMemoryRecallSource;
  }
  return 'memory';
}

function normalizeActiveRecallResponse(raw: unknown): ActiveMemoryRecallPreviewResponse {
  const rec = asRecord(raw);
  const rawCitations = Array.isArray(rec.citations) ? rec.citations : [];
  const citations: ActiveMemoryCitation[] = rawCitations.map((item, idx) => {
    const citRec = asRecord(item);
    return {
      source: normalizeRecallSource(citRec.source),
      id: asString(citRec.id, `citation-${idx + 1}`),
      title: asString(citRec.title, 'Untitled memory'),
      snippet: asString(citRec.snippet),
      updatedAt: asNullableString(citRec.updatedAt),
      score: clampScore01(asNonNegativeNumber(citRec.score, 0)),
      redacted: Boolean(citRec.redacted),
      ...(typeof citRec.sensitivity === 'string' ? { sensitivity: citRec.sensitivity } : {}),
    };
  });

  const rawDegraded = Array.isArray(rec.degradedSources) ? rec.degradedSources : [];
  const degradedSources: ActiveMemoryRecallSource[] = rawDegraded.filter(
    (s): s is ActiveMemoryRecallSource =>
      typeof s === 'string' && (RECALL_SOURCES as readonly string[]).includes(s),
  );

  return {
    decision: normalizeRecallDecision(rec.decision),
    reason: normalizeRecallReason(rec.reason),
    intentSignals: asStringArray(rec.intentSignals),
    latencyMs: asNonNegativeInt(rec.latencyMs, 0),
    capsuleTokens: asNonNegativeInt(rec.capsuleTokens, 0),
    capsuleText: asString(rec.capsuleText),
    citations,
    overlapThreshold: clampScore01(asNonNegativeNumber(rec.overlapThreshold, 0.35)),
    flatOverlapScore: clampScore01(asNonNegativeNumber(rec.flatOverlapScore, 0)),
    turnKind: asString(rec.turnKind, 'chat'),
    maxCapsuleTokens: asNonNegativeInt(rec.maxCapsuleTokens, 500),
    degradedSources,
  };
}

/**
 * POST /agent/ptc/dry-run
 * Executes a zero-side-effect Code-Mode PTC batch script against deterministic read-only tools.
 */
export async function runPtcBatchDryRun(
  payload: PtcDryRunRequest,
  signal?: AbortSignal,
): Promise<PtcDryRunResponse> {
  const body: PtcDryRunRequest = {
    script: payload.script,
    ...(payload.maxInnerCalls !== undefined
      ? { maxInnerCalls: clampPtcMaxInnerCalls(payload.maxInnerCalls) }
      : {}),
    ...(payload.timeoutMs !== undefined
      ? { timeoutMs: clampPtcTimeoutMs(payload.timeoutMs) }
      : {}),
    ...(payload.perCallTimeoutMs !== undefined
      ? { perCallTimeoutMs: payload.perCallTimeoutMs }
      : {}),
    ...(payload.maxOutputBytes !== undefined ? { maxOutputBytes: payload.maxOutputBytes } : {}),
    ...(payload.allowedTools && payload.allowedTools.length > 0
      ? { allowedTools: payload.allowedTools }
      : {}),
  };

  const raw = await client.post<unknown>('/agent/ptc/dry-run', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizePtcDryRunResponse(raw);
}

/**
 * POST /ai/modality-sanitizer/preview
 * Previews Stage-1 historical image offload, target-model modality degradation,
 * and optional finishReason:"length" continuation recovery.
 */
export async function previewModalitySanitizer(
  payload: ModalitySanitizerPreviewRequest,
  signal?: AbortSignal,
): Promise<ModalitySanitizerPreviewResponse> {
  const targetModel = payload.targetModel?.trim() || 'deepseek-chat';
  const body: ModalitySanitizerPreviewRequest = {
    targetModel,
    ...(payload.capabilities ? { capabilities: payload.capabilities } : {}),
    ...(payload.messages ? { messages: payload.messages } : {}),
    ...(payload.requestParams ? { requestParams: payload.requestParams } : {}),
    ...(payload.imageOffload ? { imageOffload: payload.imageOffload } : {}),
    ...(payload.lengthRecovery ? { lengthRecovery: payload.lengthRecovery } : {}),
  };

  const raw = await client.post<unknown>('/ai/modality-sanitizer/preview', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeModalityPreviewResponse(raw, targetModel);
}

/**
 * POST /memory/active-recall/preview
 * Previews Conditional Deep-Recall escalation/skip gating, CJK/EN temporal signal
 * extraction, latency, and `<active-memory-capsule>` citations.
 */
export async function previewActiveMemoryRecall(
  payload: ActiveMemoryRecallPreviewRequest,
  signal?: AbortSignal,
): Promise<ActiveMemoryRecallPreviewResponse> {
  const body: ActiveMemoryRecallPreviewRequest = {
    userMessage: payload.userMessage,
    ...(payload.flatOverlapScore !== undefined
      ? { flatOverlapScore: clampScore01(payload.flatOverlapScore) }
      : {}),
    ...(payload.turnKind?.trim() ? { turnKind: payload.turnKind.trim() } : {}),
    ...(payload.employeeId?.trim() ? { employeeId: payload.employeeId.trim() } : {}),
    ...(payload.overlapThreshold !== undefined
      ? { overlapThreshold: clampScore01(payload.overlapThreshold) }
      : {}),
    ...(payload.maxCapsuleTokens !== undefined
      ? { maxCapsuleTokens: Math.min(500, Math.max(64, Math.round(payload.maxCapsuleTokens))) }
      : {}),
    ...(payload.maxCitations !== undefined
      ? { maxCitations: Math.min(12, Math.max(1, Math.round(payload.maxCitations))) }
      : {}),
  };

  const raw = await client.post<unknown>('/memory/active-recall/preview', body, {
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeActiveRecallResponse(raw);
}
