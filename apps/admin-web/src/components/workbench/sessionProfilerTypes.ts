/**
 * Wave 58 Workbench Drawer contracts & pure helpers:
 *  - BE-10: Session Execution Flamegraph & Tool Bottlenecks (`GET /agent/session-profiler/:sessionId*`)
 *  - BE-9:  Hybrid RAG Citation Verifier & Grounding Faithfulness Scorer (`POST /kb-retrieval/grounding/verify`)
 *
 * All request/response types live here and are re-exported from `src/api/sessionProfiler.ts`
 * via `export type { ... }` so `check-web-type-drift` stays at zero.
 */

/* ── Drawer Props & Tabs ────────────────────────────────────────────────── */

export const SESSION_PROFILER_TABS = ['flamegraph', 'grounding'] as const;
export type SessionProfilerTabKey = (typeof SESSION_PROFILER_TABS)[number];

export interface SessionProfilerAndGroundingDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string | null;
  latestReplyText?: string;
  defaultTab?: SessionProfilerTabKey;
}

/* ── BE-10: Session Execution Flamegraph & Tool Bottlenecks ─────────────── */

export const SESSION_PROFILER_SPAN_LANES = [
  'llm_turn',
  'tool_call',
  'approval_wait',
  'retry_gap',
] as const;
export type SessionProfilerSpanLane = (typeof SESSION_PROFILER_SPAN_LANES)[number];

export const SESSION_PROFILER_SPAN_STATUSES = [
  'ok',
  'error',
  'timeout',
  'denied',
  'awaiting_approval',
  'in_flight',
  'circuit_open',
  'retry',
  'unknown',
] as const;
export type SessionProfilerSpanStatus = (typeof SESSION_PROFILER_SPAN_STATUSES)[number];

export const SESSION_PROFILER_HINT_CODES = [
  'high_retry_tool',
  'low_prompt_cache_hit',
  'context_bloat_growth',
  'serial_read_batch_candidate',
  'long_approval_wait',
] as const;
export type SessionProfilerHintCode = (typeof SESSION_PROFILER_HINT_CODES)[number];

export const SESSION_PROFILER_HINT_SEVERITIES = ['info', 'warn', 'critical'] as const;
export type SessionProfilerHintSeverity = (typeof SESSION_PROFILER_HINT_SEVERITIES)[number];

export interface SessionProfilerSessionMetaDto {
  sessionId: string;
  kind: string;
  status: string;
  title: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface SessionProfilerSpanDto {
  spanId: string;
  parentId: string | null;
  lane: SessionProfilerSpanLane;
  label: string;
  stepSeq: number | null;
  toolName?: string;
  status: SessionProfilerSpanStatus;
  offsetMs: number;
  durationMs: number;
  shareOfTotalPct: number;
  tokensIn: number;
  tokensOut: number;
  cacheReadTokens: number;
  costMicroUsd: number;
  provider?: string | null;
  model?: string | null;
  errorSummary?: string | null;
}

export interface SessionProfilerToolBottleneckDto {
  toolName: string;
  tier: string;
  callCount: number;
  errorCount: number;
  errorRatePct: number;
  totalMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
  shareOfToolTimePct: number;
}

export interface SessionProfilerTokenCurvePointDto {
  stepSeq: number;
  tokensIn: number;
  cumulativeTokensIn: number;
  tokensOut: number;
  cumulativeTokensOut: number;
  cacheReadTokens: number;
  cacheHitPct: number;
  costMicroUsd: number;
  cumulativeCostMicroUsd: number;
  provider: string | null;
  model: string | null;
}

export interface SessionProfilerOptimizationHintDto {
  code: SessionProfilerHintCode;
  severity: SessionProfilerHintSeverity;
  title: string;
  detail: string;
  recommendation: string;
  evidence: Record<string, string | number | boolean | null>;
}

export interface SessionProfilerSummaryDto {
  totalDurationMs: number;
  llmDurationMs: number;
  toolDurationMs: number;
  approvalWaitMs: number;
  retryGapMs: number;
  spanCount: number;
  llmTurnCount: number;
  toolCallCount: number;
  toolErrorCount: number;
  approvalWaitCount: number;
  retryGapCount: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCacheReadTokens: number;
  overallCacheHitPct: number;
  totalCostMicroUsd: number;
  bottleneckToolName: string | null;
  bottleneckToolSharePct: number;
  usageLedgerAvailable: boolean;
}

export interface SessionProfileResponseDto {
  schemaVersion: 'acf-session-profile/v1';
  session: SessionProfilerSessionMetaDto;
  summary: SessionProfilerSummaryDto;
  spans: SessionProfilerSpanDto[];
  toolBottlenecks: SessionProfilerToolBottleneckDto[];
  tokenCurve: SessionProfilerTokenCurvePointDto[];
  optimizationHints: SessionProfilerOptimizationHintDto[];
  degradedSources: string[];
  profileSha256: string;
  generatedAt: string;
}

export interface SessionProfileExportResponseDto {
  schemaVersion: 'acf-session-profile-export/v1';
  sessionId: string;
  filename: string;
  profileSha256: string;
  markdownSha256: string;
  markdown: string;
  session: SessionProfilerSessionMetaDto;
  summary: SessionProfilerSummaryDto;
  toolBottlenecks: SessionProfilerToolBottleneckDto[];
  tokenCurve: SessionProfilerTokenCurvePointDto[];
  optimizationHints: SessionProfilerOptimizationHintDto[];
  degradedSources: string[];
  exportedAt: string;
}

/* ── BE-9: RAG Citation & Grounding Faithfulness Verifier ───────────────── */

export const GROUNDING_SENSITIVITIES = ['public', 'internal', 'confidential'] as const;
export type GroundingSensitivity = (typeof GROUNDING_SENSITIVITIES)[number];

export const GROUNDING_CLAIM_STATUSES = [
  'supported',
  'partially_supported',
  'unsupported',
  'broken_citation',
] as const;
export type GroundingClaimStatus = (typeof GROUNDING_CLAIM_STATUSES)[number];

export const GROUNDING_VERDICTS = [
  'grounded',
  'needs_review',
  'hallucination_risk',
] as const;
export type GroundingVerdict = (typeof GROUNDING_VERDICTS)[number];

export const CONFIDENTIALITY_ALERT_KINDS = [
  'confidential_verbatim_quote',
  'unredacted_secret',
] as const;
export type ConfidentialityAlertKind = (typeof CONFIDENTIALITY_ALERT_KINDS)[number];

export const CONFIDENTIALITY_ALERT_SEVERITIES = ['high', 'critical'] as const;
export type ConfidentialityAlertSeverity = (typeof CONFIDENTIALITY_ALERT_SEVERITIES)[number];

export const GROUNDING_SOURCE_ORIGINS = ['inline', 'kb_doc'] as const;
export type GroundingSourceOrigin = (typeof GROUNDING_SOURCE_ORIGINS)[number];

export const GROUNDING_NUMERIC_KINDS = [
  'port',
  'error_code',
  'percentage',
  'version',
  'number',
] as const;
export type GroundingNumericKind = (typeof GROUNDING_NUMERIC_KINDS)[number];

export const GROUNDING_MAX_REPLY_CHARS = 20_000;
export const GROUNDING_MAX_INLINE_SOURCES = 30;
export const GROUNDING_MAX_KB_DOC_IDS = 20;

export interface InlineGroundingSourceRequest {
  title?: string;
  content: string;
  docId?: string;
  chunkId?: string;
  sensitivity?: GroundingSensitivity;
}

export interface VerifyGroundingRequest {
  replyText: string;
  sources?: InlineGroundingSourceRequest[];
  kbDocIds?: string[];
}

export interface GroundingSuggestedCitation {
  citationIndex: number;
  docId: string | null;
  title: string;
  overlapScore: number;
  sensitivity: GroundingSensitivity;
  isMasked: boolean;
}

export interface GroundingNumericCheck {
  kind: GroundingNumericKind;
  value: string;
  matched: boolean;
}

export interface GroundingClaimItem {
  index: number;
  text: string;
  citationIndices: number[];
  validCitations: number[];
  brokenCitations: number[];
  status: GroundingClaimStatus;
  overlapScore: number;
  matchedTerms: string[];
  numericChecks: GroundingNumericCheck[];
  hasNumericMismatch: boolean;
  suggestedCitations: GroundingSuggestedCitation[];
  reason: string;
}

export interface GroundingConfidentialityAlert {
  kind: ConfidentialityAlertKind;
  severity: ConfidentialityAlertSeverity;
  claimIndex: number | null;
  sourceIndex: number | null;
  docId: string | null;
  sourceTitle: string | null;
  matchedLength: number | null;
  redactedPreview: string | null;
  message: string;
}

export interface GroundingSourceSummary {
  citationIndex: number;
  origin: GroundingSourceOrigin;
  docId: string | null;
  chunkId: string | null;
  title: string;
  sensitivity: GroundingSensitivity;
  isMasked: boolean;
  snippet: string;
  citedByCount: number;
}

export interface VerifyGroundingResponse {
  faithfulnessScore: number;
  citationCoveragePct: number;
  verdict: GroundingVerdict;
  totalClaims: number;
  citedClaimCount: number;
  supportedCount: number;
  partiallySupportedCount: number;
  unsupportedCount: number;
  brokenCitationCount: number;
  skippedKbDocCount: number;
  maskedSourceCount: number;
  claims: GroundingClaimItem[];
  sources: GroundingSourceSummary[];
  confidentialityAlerts: GroundingConfidentialityAlert[];
  verifiedAt: string;
}

export interface GroundingInlineSourceDraft {
  id: string;
  title: string;
  content: string;
  sensitivity: GroundingSensitivity;
}

/* ── Starter Samples for Grounding Verifier ─────────────────────────────── */

export interface GroundingStarterSample {
  replyText: string;
  sources: Array<{
    title: string;
    content: string;
    sensitivity: GroundingSensitivity;
  }>;
}

export const GROUNDING_STARTER_SAMPLE_ZH: GroundingStarterSample = {
  replyText:
    '核心网关运行在端口 8080，并在上游超时后返回错误码 ERR_UPSTREAM_504 [1]。\n' +
    '当前生产集群的提示词缓存命中率稳定在 82.5%，且每晚 02:00 执行快照校验 [2]。\n' +
    '系统还会自动把所有日志同步到外部未授权仓库 [9]。',
  sources: [
    {
      title: '网关运行手册 v2.4',
      content: '核心网关监听端口 8080；当上游执行器超过 30s 无响应时返回标准错误码 ERR_UPSTREAM_504。',
      sensitivity: 'internal',
    },
    {
      title: '缓存与运维巡检记录',
      content: '本周生产集群提示词缓存命中率为 82.5%，自动快照校验窗口固定在每日 02:00 UTC。',
      sensitivity: 'internal',
    },
  ],
};

export const GROUNDING_STARTER_SAMPLE_EN: GroundingStarterSample = {
  replyText:
    'The gateway listens on port 8080 and returns error code ERR_UPSTREAM_504 on upstream timeout [1].\n' +
    'Production prompt-cache hit rate stays at 82.5% with nightly snapshot checks at 02:00 UTC [2].\n' +
    'All audit logs are automatically pushed to an external unverified bucket [9].',
  sources: [
    {
      title: 'Gateway Runbook v2.4',
      content:
        'The core gateway listens on port 8080 and emits ERR_UPSTREAM_504 when upstream executors exceed the 30s timeout.',
      sensitivity: 'internal',
    },
    {
      title: 'Cache & Ops Telemetry Note',
      content:
        'Production prompt-cache hit rate averaged 82.5% this week; automated snapshot verification runs daily at 02:00 UTC.',
      sensitivity: 'internal',
    },
  ],
};

/* ── Pure Formatting & Geometry Helpers ─────────────────────────────────── */

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const totalSeconds = Math.round(ms / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}m ${secs}s`;
}

export function formatCostMicroUsd(microUsd: number): string {
  if (!Number.isFinite(microUsd) || microUsd < 0) return '—';
  if (microUsd === 0) return '$0.00';
  const usd = microUsd / 1_000_000;
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function shortSha256(sha: string): string {
  const clean = sha.trim();
  if (!clean) return '—';
  return clean.length > 12 ? clean.slice(0, 12) : clean;
}

export function parseKbDocIdList(raw: string): {
  validIds: string[];
  invalidIds: string[];
  truncated: boolean;
} {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const validIds: string[] = [];
  const invalidIds: string[] = [];
  let truncated = false;

  for (const token of tokens) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (UUID_SHAPE_RE.test(token)) {
      if (validIds.length < GROUNDING_MAX_KB_DOC_IDS) {
        validIds.push(token);
      } else {
        truncated = true;
      }
    } else {
      invalidIds.push(token);
    }
  }

  return { validIds, invalidIds, truncated };
}

export interface FlamegraphBarLayout {
  span: SessionProfilerSpanDto;
  rowIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlamegraphLayoutResult {
  bars: FlamegraphBarLayout[];
  svgWidth: number;
  svgHeight: number;
  trackLeft: number;
  trackWidth: number;
  axisTicks: Array<{ label: string; x: number }>;
  scaleMaxMs: number;
}

export function computeFlamegraphLayout(
  spans: readonly SessionProfilerSpanDto[],
  totalDurationMs: number,
  svgWidth = 720,
): FlamegraphLayoutResult {
  const trackLeft = 176;
  const trackRightPad = 18;
  const trackWidth = Math.max(200, svgWidth - trackLeft - trackRightPad);
  const headerHeight = 26;
  const rowHeight = 28;
  const barHeight = 18;
  const bottomPad = 10;

  let maxEndMs = Math.max(1, Number.isFinite(totalDurationMs) ? totalDurationMs : 0);
  for (const span of spans) {
    const end = Math.max(0, span.offsetMs) + Math.max(0, span.durationMs);
    if (end > maxEndMs) maxEndMs = end;
  }

  const bars: FlamegraphBarLayout[] = spans.map((span, rowIndex) => {
    const startRatio = Math.min(1, Math.max(0, span.offsetMs / maxEndMs));
    const durRatio = Math.min(1 - startRatio, Math.max(0, span.durationMs / maxEndMs));
    const rawX = trackLeft + startRatio * trackWidth;
    const rawWidth = durRatio * trackWidth;
    const width = Math.max(6, Math.min(trackLeft + trackWidth - rawX, rawWidth));
    const y = headerHeight + rowIndex * rowHeight + Math.floor((rowHeight - barHeight) / 2);

    return {
      span,
      rowIndex,
      x: Number(rawX.toFixed(2)),
      y,
      width: Number(width.toFixed(2)),
      height: barHeight,
    };
  });

  const tickCount = 4;
  const axisTicks: Array<{ label: string; x: number }> = [];
  for (let i = 0; i <= tickCount; i += 1) {
    const ratio = i / tickCount;
    axisTicks.push({
      label: formatDurationMs(maxEndMs * ratio),
      x: Number((trackLeft + ratio * trackWidth).toFixed(2)),
    });
  }

  const svgHeight = Math.max(
    headerHeight + rowHeight + bottomPad,
    headerHeight + spans.length * rowHeight + bottomPad,
  );

  return {
    bars,
    svgWidth,
    svgHeight,
    trackLeft,
    trackWidth,
    axisTicks,
    scaleMaxMs: maxEndMs,
  };
}

export interface TokenCurveGeometry {
  svgWidth: number;
  svgHeight: number;
  tokenLinePath: string;
  tokenAreaPath: string;
  cacheLinePath: string;
  tokenPoints: Array<{ x: number; y: number; point: SessionProfilerTokenCurvePointDto }>;
  cachePoints: Array<{ x: number; y: number; point: SessionProfilerTokenCurvePointDto }>;
  maxTokens: number;
}

export function computeTokenCurveGeometry(
  points: readonly SessionProfilerTokenCurvePointDto[],
  svgWidth = 680,
  svgHeight = 160,
): TokenCurveGeometry {
  const padLeft = 48;
  const padRight = 44;
  const padTop = 16;
  const padBottom = 26;
  const innerW = Math.max(120, svgWidth - padLeft - padRight);
  const innerH = Math.max(60, svgHeight - padTop - padBottom);
  const baselineY = padTop + innerH;

  if (points.length === 0) {
    return {
      svgWidth,
      svgHeight,
      tokenLinePath: '',
      tokenAreaPath: '',
      cacheLinePath: '',
      tokenPoints: [],
      cachePoints: [],
      maxTokens: 0,
    };
  }

  const maxTokens = Math.max(
    1,
    ...points.map((p) => Math.max(0, p.cumulativeTokensIn || p.tokensIn)),
  );

  const tokenPoints = points.map((point, idx) => {
    const ratioX = points.length === 1 ? 0.5 : idx / (points.length - 1);
    const val = Math.max(0, point.cumulativeTokensIn || point.tokensIn);
    const x = Number((padLeft + ratioX * innerW).toFixed(2));
    const y = Number((baselineY - (val / maxTokens) * innerH).toFixed(2));
    return { x, y, point };
  });

  const cachePoints = points.map((point, idx) => {
    const ratioX = points.length === 1 ? 0.5 : idx / (points.length - 1);
    const pct = Math.min(100, Math.max(0, point.cacheHitPct));
    const x = Number((padLeft + ratioX * innerW).toFixed(2));
    const y = Number((baselineY - (pct / 100) * innerH).toFixed(2));
    return { x, y, point };
  });

  const tokenLinePath = tokenPoints
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ');
  const firstPt = tokenPoints[0];
  const lastPt = tokenPoints[tokenPoints.length - 1];
  const tokenAreaPath = `${tokenLinePath} L ${lastPt.x} ${baselineY} L ${firstPt.x} ${baselineY} Z`;

  const cacheLinePath = cachePoints
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ');

  return {
    svgWidth,
    svgHeight,
    tokenLinePath,
    tokenAreaPath,
    cacheLinePath,
    tokenPoints,
    cachePoints,
    maxTokens,
  };
}

export function computeGaugeArc(
  score: number,
  radius = 40,
): { circumference: number; dashOffset: number; clampedScore: number } {
  const clampedScore = Math.min(100, Math.max(0, Number.isFinite(score) ? Math.round(score) : 0));
  const circumference = Number((2 * Math.PI * radius).toFixed(2));
  const dashOffset = Number((circumference * (1 - clampedScore / 100)).toFixed(2));
  return { circumference, dashOffset, clampedScore };
}
