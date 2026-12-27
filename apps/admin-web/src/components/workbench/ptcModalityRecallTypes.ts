/**
 * Wave 57 Workbench Lab Drawer shared contracts, presets, and pure helpers:
 *   - BE-6: Code-Mode PTC Batch Sandbox (`POST /agent/ptc/dry-run`)
 *   - BE-7: Modality Degradation & Image Offload Preview (`POST /ai/modality-sanitizer/preview`)
 *   - BE-10: Conditional Deep-Recall Active Memory Preview (`POST /memory/active-recall/preview`)
 *
 * All interfaces and union types live here so `src/api/ptcModalityRecall.ts` only
 * re-exports them via `export type { ... }`, maintaining zero `check-web-type-drift` drift.
 */

export type PtcModalityRecallTabKey = 'ptc' | 'modality' | 'recall';

export interface PtcAndModalityLabDrawerProps {
  open: boolean;
  onClose: () => void;
  defaultTab?: PtcModalityRecallTabKey;
}

/* ── BE-6: Code-Mode PTC Batch Sandbox ───────────────────────────────────── */

export const PTC_MIN_INNER_CALLS = 1;
export const PTC_MAX_INNER_CALLS = 25;
export const PTC_DEFAULT_INNER_CALLS = 15;

export const PTC_MIN_TIMEOUT_MS = 500;
export const PTC_MAX_TIMEOUT_MS = 15_000;
export const PTC_DEFAULT_TIMEOUT_MS = 5_000;

export const PTC_INNER_CALL_STATUSES = ['ok', 'error', 'denied', 'timeout'] as const;
export type PtcInnerCallStatus = (typeof PTC_INNER_CALL_STATUSES)[number];

export const PTC_ERROR_CODES = [
  'PTC_SCRIPT_EMPTY',
  'PTC_SCRIPT_TOO_LARGE',
  'PTC_ESCAPE_BLOCKED',
  'PTC_SYNTAX_ERROR',
  'PTC_WRITE_TOOL_BLOCKED',
  'PTC_TOOL_NOT_ALLOWLISTED',
  'PTC_MAX_INNER_CALLS_EXCEEDED',
  'PTC_TIMEOUT',
  'PTC_RUNTIME_ERROR',
  'PTC_NO_READ_ONLY_TOOLS',
] as const;
export type PtcErrorCode = (typeof PTC_ERROR_CODES)[number];

export interface PtcDryRunRequest {
  script: string;
  maxInnerCalls?: number;
  timeoutMs?: number;
  perCallTimeoutMs?: number;
  maxOutputBytes?: number;
  allowedTools?: string[];
}

export interface PtcInnerCallTrace {
  seq: number;
  tool: string;
  durationMs: number;
  status: PtcInnerCallStatus;
  summaryBytes: number;
}

export interface PtcDryRunResponse {
  ok: boolean;
  dryRunOnly: true;
  availableTools: string[];
  value: unknown;
  consoleTail: string[];
  innerCalls: PtcInnerCallTrace[];
  totalDurationMs: number;
  estimatedTokensSaved: number;
  truncated: boolean;
  error?: string;
  errorCode?: PtcErrorCode;
  blockedToken?: string;
}

export interface PtcStarterPreset {
  id: 'multi-task-failure-audit' | 'kb-fleet-clashes-summary' | 'sandbox-escape-probe';
  labelZh: string;
  labelEn: string;
  descriptionZh: string;
  descriptionEn: string;
  isSecurityProbe?: boolean;
  script: string;
}

export const PTC_STARTER_PRESETS: readonly PtcStarterPreset[] = [
  {
    id: 'multi-task-failure-audit',
    labelZh: '多任务失败审计',
    labelEn: 'Multi-Task Failure Audit',
    descriptionZh: '批量拉取失败任务并汇总执行摘要，折叠中间工具载荷',
    descriptionEn: 'Fetch failed tasks and summarize execution reports in one batch call',
    script: `const failed = await tools.list_tasks({ status: 'failed', limit: 5 });
const items = Array.isArray(failed?.tasks) ? failed.tasks : Array.isArray(failed) ? failed : [];
const summaries = [];
for (const t of items.slice(0, 4)) {
  const summary = await tools.get_execution_summary({ taskId: t.id ?? t.taskId });
  summaries.push({ taskId: t.id ?? t.taskId, title: t.name ?? t.title ?? 'task', summary });
}
console.log('Audited failed tasks:', summaries.length);
return { failedCount: items.length, audited: summaries };`,
  },
  {
    id: 'kb-fleet-clashes-summary',
    labelZh: '知识库 + 集群冲突汇总',
    labelEn: 'KB + Fleet Clashes Summary',
    descriptionZh: '并发检索回滚文档与生产高危冲突，直接输出融合摘要',
    descriptionEn: 'Query runbooks and high-severity fleet clashes in a single script pass',
    script: `const [kbHits, clashes] = await Promise.all([
  tools.search_kb({ query: 'deployment rollback timeout', limit: 4 }),
  tools.get_fleet_clashes({ environment: 'prod', severity: 'high' }),
]);
const clashList = Array.isArray(clashes?.clashes) ? clashes.clashes : Array.isArray(clashes) ? clashes : [];
const docList = Array.isArray(kbHits?.items) ? kbHits.items : Array.isArray(kbHits) ? kbHits : [];
console.log('Matched KB docs:', docList.length, '| High clashes:', clashList.length);
return {
  highSeverityClashes: clashList.length,
  runbookCandidates: docList.length,
  clashes: clashList,
  runbooks: docList,
};`,
  },
  {
    id: 'sandbox-escape-probe',
    labelZh: '沙箱逃逸拦截验证',
    labelEn: 'Sandbox Escape Probe',
    descriptionZh: '尝试访问受限全局符号，验证 PTC 静态与运行时阻断告警',
    descriptionEn: 'Probe blocked host globals to verify sandbox-escape blocking',
    isSecurityProbe: true,
    script: `// Security probe: attempting to reach host process/env must be blocked
const host = ({}).constructor.constructor('return process')();
return { envKeys: Object.keys(host.env || {}) };`,
  },
] as const;

/* ── BE-7: Modality Degradation & Image Offload Preview ──────────────────── */

export type ModalityPreviewRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ModalityPreviewTextPart {
  type: 'text';
  text: string;
}

export interface ModalityPreviewImagePart {
  type: 'image_url';
  image_url: { url: string; detail?: string };
  id?: string;
  mediaId?: string;
}

export interface ModalityPreviewVideoPart {
  type: 'video_url';
  video_url: { url: string };
  id?: string;
  mediaId?: string;
}

export type ModalityPreviewContentPart =
  | ModalityPreviewTextPart
  | ModalityPreviewImagePart
  | ModalityPreviewVideoPart
  | Record<string, unknown>;

export interface ModalityPreviewMessage {
  role: ModalityPreviewRole;
  content: string | ModalityPreviewContentPart[];
  tool_call_id?: string;
  tool_calls?: Array<Record<string, unknown>>;
}

export interface ModalityCapabilityOverrides {
  visionSupported?: boolean;
  videoSupported?: boolean;
  toolCallingSupported?: boolean;
  reasoningSupported?: boolean;
  effortLevels?: string[];
}

export interface ModalityImageOffloadConfig {
  enabled?: boolean;
  keepRecentImages?: number;
}

export interface ModalityLengthRecoveryRequest {
  finishReason?: string | null;
  replyContent?: string | null;
  tokensOut?: number | null;
  rawToolCalls?: Array<Record<string, unknown>> | null;
  continuationsUsed?: number;
  maxContinuations?: number;
  remainingTokenBudget?: number | null;
  remainingWallClockMs?: number | null;
  sampleContinuationText?: string;
}

export interface ModalitySanitizerPreviewRequest {
  targetModel?: string;
  capabilities?: ModalityCapabilityOverrides;
  messages?: ModalityPreviewMessage[];
  requestParams?: Record<string, unknown>;
  imageOffload?: ModalityImageOffloadConfig;
  lengthRecovery?: ModalityLengthRecoveryRequest;
}

export interface ModalityResolvedCapabilities {
  model: string;
  visionSupported: boolean;
  videoSupported: boolean;
  toolCallingSupported: boolean;
  reasoningSupported: boolean;
  effortLevels: string[];
  vendor: string | null;
  family: string | null;
}

export interface ModalityOffloadedImageRef {
  messageIndex: number;
  partIndex: number;
  ref: string;
  estimatedTokensSaved: number;
}

export interface ModalityImageOffloadResult {
  enabled: boolean;
  keepRecentImages: number;
  offloadedCount: number;
  keptCount: number;
  estimatedVisionTokensSaved: number;
  offloadedRefs: ModalityOffloadedImageRef[];
}

export interface ModalitySanitizationStats {
  degraded: boolean;
  imagesOmitted: number;
  videosOmitted: number;
  reasoningStripped: boolean;
  effortClampedFrom?: string;
  effortClampedTo?: string;
  toolsStripped?: boolean;
  warnings: string[];
}

export interface ModalitySanitizationResult {
  messages: ModalityPreviewMessage[];
  requestParams: Record<string, unknown>;
  stats: ModalitySanitizationStats;
}

export const LENGTH_RECOVERY_MODES = [
  'truncated_text',
  'empty_reasoning_cutoff',
  'truncated_tool_call',
] as const;
export type LengthRecoveryMode = (typeof LENGTH_RECOVERY_MODES)[number];

export const LENGTH_RECOVERY_SKIP_REASONS = [
  'not_length_finish',
  'max_continuations_reached',
  'insufficient_token_budget',
  'insufficient_wall_clock',
  'no_recoverable_truncation',
] as const;
export type LengthRecoverySkipReason = (typeof LENGTH_RECOVERY_SKIP_REASONS)[number];

export interface ModalityTruncatedToolCall {
  index: number;
  id: string | null;
  name: string;
  reason: string;
  argumentsChars: number;
}

export interface ModalityLengthRecoveryResult {
  shouldContinue: boolean;
  mode: LengthRecoveryMode | null;
  skipReason: LengthRecoverySkipReason | null;
  continuationAttempt: number;
  maxContinuations: number;
  continuationPrompt: string | null;
  anchoredTail: string | null;
  truncatedToolCalls: ModalityTruncatedToolCall[];
  shouldStitchReply: boolean;
  suppressToolExecution: boolean;
  stitchedReply?: string;
}

export interface ModalitySanitizerPreviewResponse {
  targetModel: string;
  catalogMatched: boolean;
  resolvedCapabilities: ModalityResolvedCapabilities;
  imageOffload: ModalityImageOffloadResult;
  sanitization: ModalitySanitizationResult;
  lengthRecovery: ModalityLengthRecoveryResult | null;
}

export interface ModalityModelOption {
  value: string;
  labelZh: string;
  labelEn: string;
}

export const MODALITY_MODEL_OPTIONS: readonly ModalityModelOption[] = [
  {
    value: 'deepseek-chat',
    labelZh: 'deepseek-chat (纯文本回退目标)',
    labelEn: 'deepseek-chat (text-only target)',
  },
  {
    value: 'gpt-4o',
    labelZh: 'gpt-4o (原生视觉多模态)',
    labelEn: 'gpt-4o (native vision multimodal)',
  },
  {
    value: 'claude-sonnet-4',
    labelZh: 'claude-sonnet-4 (视觉 + 推理)',
    labelEn: 'claude-sonnet-4 (vision + reasoning)',
  },
  {
    value: 'claude-3-7-sonnet',
    labelZh: 'claude-3-7-sonnet (视觉 + 扩展思考)',
    labelEn: 'claude-3-7-sonnet (vision + extended thinking)',
  },
  {
    value: 'o3-mini',
    labelZh: 'o3-mini (纯文本推理 + effort 档位)',
    labelEn: 'o3-mini (text reasoning + effort clamp)',
  },
] as const;

export interface ModalitySamplePreset {
  id: 'multi-turn-screenshots' | 'vision-and-video-audit';
  labelZh: string;
  labelEn: string;
  messages: ModalityPreviewMessage[];
  requestParams: Record<string, unknown>;
}

export const MODALITY_SAMPLE_PRESETS: readonly ModalitySamplePreset[] = [
  {
    id: 'multi-turn-screenshots',
    labelZh: '多轮告警截图 (4 张历史图 + 思考参数)',
    labelEn: 'Multi-turn Alert Screenshots (4 images + thinking)',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Earlier Grafana latency spike snapshot #1.' },
          {
            type: 'image_url',
            id: 'img-grafana-1',
            image_url: { url: 'https://assets.example.local/grafana-latency-1.png', detail: 'high' },
          },
          {
            type: 'image_url',
            id: 'img-grafana-2',
            image_url: { url: 'https://assets.example.local/grafana-errors-2.png', detail: 'high' },
          },
        ],
      },
      {
        role: 'assistant',
        content: 'Observed P99 rising from 180ms to 940ms on checkout-worker.',
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Here are two more screenshots after canary rollback.' },
          {
            type: 'image_url',
            id: 'img-canary-3',
            image_url: { url: 'https://assets.example.local/canary-trace-3.png', detail: 'high' },
          },
          {
            type: 'image_url',
            id: 'img-canary-4',
            image_url: { url: 'https://assets.example.local/pod-cpu-4.png', detail: 'auto' },
          },
        ],
      },
    ],
    requestParams: {
      reasoning_effort: 'max',
      thinking: { type: 'enabled', budget_tokens: 4096 },
    },
  },
  {
    id: 'vision-and-video-audit',
    labelZh: 'UI 录屏 + 控制台截图 (图片 + 视频)',
    labelEn: 'UI Recording + Console Capture (image + video)',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Inspect the console error screenshot and short repro clip.' },
          {
            type: 'image_url',
            id: 'img-console-1',
            image_url: { url: 'https://assets.example.local/console-stack.png', detail: 'high' },
          },
          {
            type: 'video_url',
            id: 'vid-repro-1',
            video_url: { url: 'https://assets.example.local/checkout-repro.mp4' },
          },
        ],
      },
    ],
    requestParams: {
      reasoning_effort: 'high',
    },
  },
] as const;

export const DEFAULT_LENGTH_RECOVERY_SAMPLE: ModalityLengthRecoveryRequest = {
  finishReason: 'length',
  replyContent:
    'Root cause analysis:\n1. Connection pool exhaustion on shard-b\n2. Retry storm amplified queue depth\n3. Recommended mitigation is to cap retry jitter and',
  tokensOut: 4096,
  continuationsUsed: 0,
  maxContinuations: 2,
  remainingTokenBudget: 16_000,
  remainingWallClockMs: 45_000,
  sampleContinuationText:
    ' cap retry jitter and enable circuit-breaker shedding at 75% pool saturation.',
};

/* ── BE-10: Conditional Deep-Recall Active Memory Preview ────────────────── */

export const RECALL_DECISIONS = ['skip', 'escalate'] as const;
export type ActiveMemoryRecallDecision = (typeof RECALL_DECISIONS)[number];

export const RECALL_REASONS = [
  'deep_recall_triggered',
  'non_interactive_turn',
  'no_recall_intent_signals',
  'flat_overlap_sufficient',
  'empty_message',
] as const;
export type ActiveMemoryRecallReason = (typeof RECALL_REASONS)[number];

export const RECALL_SOURCES = ['memory', 'agent_sessions', 'kb_docs'] as const;
export type ActiveMemoryRecallSource = (typeof RECALL_SOURCES)[number];

export const RECALL_TURN_KINDS = [
  'chat',
  'employee_chat',
  'cron',
  'ops_watch',
  'employee_run',
  'task_trigger',
  'headless',
  'subagent',
] as const;
export type ActiveMemoryRecallTurnKind = (typeof RECALL_TURN_KINDS)[number];

export interface ActiveMemoryRecallPreviewRequest {
  userMessage: string;
  flatOverlapScore?: number;
  turnKind?: string;
  employeeId?: string;
  overlapThreshold?: number;
  maxCapsuleTokens?: number;
  maxCitations?: number;
}

export interface ActiveMemoryCitation {
  source: ActiveMemoryRecallSource;
  id: string;
  title: string;
  snippet: string;
  updatedAt: string | null;
  score: number;
  redacted: boolean;
  sensitivity?: string;
}

export interface ActiveMemoryRecallPreviewResponse {
  decision: ActiveMemoryRecallDecision;
  reason: ActiveMemoryRecallReason;
  intentSignals: string[];
  latencyMs: number;
  capsuleTokens: number;
  capsuleText: string;
  citations: ActiveMemoryCitation[];
  overlapThreshold: number;
  flatOverlapScore: number;
  turnKind: string;
  maxCapsuleTokens: number;
  degradedSources: ActiveMemoryRecallSource[];
}

export interface RecallSamplePreset {
  id: 'cjk-temporal' | 'en-prior-decision' | 'skip-high-overlap';
  labelZh: string;
  labelEn: string;
  userMessage: string;
  flatOverlapScore: number;
  turnKind: ActiveMemoryRecallTurnKind;
}

export const RECALL_SAMPLE_PRESETS: readonly RecallSamplePreset[] = [
  {
    id: 'cjk-temporal',
    labelZh: '中文时间回溯 (触发 escalate)',
    labelEn: 'CJK Temporal Recall (escalate)',
    userMessage: '上周我们之前决定采用哪种 Redis 限流兜底方案？上次事故用的临时绕过措施是什么？',
    flatOverlapScore: 0.15,
    turnKind: 'chat',
  },
  {
    id: 'en-prior-decision',
    labelZh: '英文历史决策追问 (触发 escalate)',
    labelEn: 'EN Prior-Decision Recall (escalate)',
    userMessage: 'What workaround did we previously agree on during last week earlier incident for webhook retries?',
    flatOverlapScore: 0.1,
    turnKind: 'employee_chat',
  },
  {
    id: 'skip-high-overlap',
    labelZh: '高重叠直出 (触发 skip)',
    labelEn: 'High Flat Overlap (skip)',
    userMessage: 'Remind me what we decided last week for the staging port.',
    flatOverlapScore: 0.75,
    turnKind: 'chat',
  },
] as const;

/* ── Pure Helpers ────────────────────────────────────────────────────────── */

export function clampPtcMaxInnerCalls(value: number): number {
  if (!Number.isFinite(value)) return PTC_DEFAULT_INNER_CALLS;
  return Math.min(PTC_MAX_INNER_CALLS, Math.max(PTC_MIN_INNER_CALLS, Math.round(value)));
}

export function clampPtcTimeoutMs(value: number): number {
  if (!Number.isFinite(value)) return PTC_DEFAULT_TIMEOUT_MS;
  return Math.min(PTC_MAX_TIMEOUT_MS, Math.max(PTC_MIN_TIMEOUT_MS, Math.round(value)));
}

export function clampScore01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

export function formatTokensShortK(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0;
  if (safe >= 1000) {
    const k = safe / 1000;
    const fixed = k >= 10 ? String(Math.round(k)) : k.toFixed(1).replace(/\.0$/, '');
    return `${fixed}k`;
  }
  return String(safe);
}

/**
 * Formats the collapsible PTC batch summary chip copy:
 * EN: "Batch script · N read calls · Xms · ~Yk tokens saved"
 * ZH: "批处理脚本 · N 次只读调用 · Xms · 约省 ~Yk tokens"
 */
export function formatPtcBatchSummaryChip(
  response: Pick<PtcDryRunResponse, 'innerCalls' | 'totalDurationMs' | 'estimatedTokensSaved'>,
  isEn: boolean,
): string {
  const readCalls = response.innerCalls.length;
  const durationMs = Math.max(0, Math.round(response.totalDurationMs));
  const savedShort = formatTokensShortK(response.estimatedTokensSaved);
  if (isEn) {
    const callLabel = readCalls === 1 ? '1 read call' : `${readCalls} read calls`;
    return `Batch script · ${callLabel} · ${durationMs}ms · ~${savedShort} tokens saved`;
  }
  return `批处理脚本 · ${readCalls} 次只读调用 · ${durationMs}ms · ~${savedShort} tokens 已节省`;
}

/**
 * Formats the inline Modality-Degraded Pill copy:
 * EN (degraded): "Fallback: text-only · N images substituted"
 * ZH (degraded): "回退: 纯文本模式 · 已替换 N 张图片"
 */
export function formatModalityDegradedPill(
  stats: Pick<ModalitySanitizationStats, 'degraded' | 'imagesOmitted' | 'videosOmitted'>,
  isEn: boolean,
): string {
  if (!stats.degraded) {
    return isEn ? 'Native multimodal · no degradation' : '原生多模态 · 无需降级';
  }
  const imgCount = Math.max(0, Math.round(stats.imagesOmitted));
  const vidCount = Math.max(0, Math.round(stats.videosOmitted));
  if (isEn) {
    const imgPart = imgCount === 1 ? '1 image substituted' : `${imgCount} images substituted`;
    if (vidCount > 0) {
      const vidPart = vidCount === 1 ? '1 video omitted' : `${vidCount} videos omitted`;
      return `Fallback: text-only · ${imgPart} · ${vidPart}`;
    }
    return `Fallback: text-only · ${imgPart}`;
  }
  if (vidCount > 0) {
    return `回退: 纯文本模式 · 已替换 ${imgCount} 张图片 · 已省略 ${vidCount} 段视频`;
  }
  return `回退: 纯文本模式 · 已替换 ${imgCount} 张图片`;
}

export function formatBytesShort(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0;
  if (safe >= 1024) {
    return `${(safe / 1024).toFixed(1).replace(/\.0$/, '')} KiB`;
  }
  return `${safe} B`;
}
