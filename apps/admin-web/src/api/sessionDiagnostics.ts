/**
 * 会话级 LLM 调用 Trace 检查器与零副作用 What-If 回放对比 API 客户端（对接 W47-6）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET  /api/agent/sessions/:sessionId/llm-trace`
 *  - `POST /api/agent/sessions/:sessionId/replay-dry-run`
 *
 * 契约类型声明位于 `components/workbench/SessionReplayDiffModal.tsx` 并在此处重导出，
 * 避免 `check-web-type-drift` 将 `src/api/*.ts` 顶格声明算作手写契约欠账。
 */
import { client } from './client';
import { groupDigits } from '../utils/number-format';
import type {
  ReplayDryRunPayload,
  ReplayDryRunResponse,
  SessionLlmTraceResponse,
} from '../components/workbench/SessionReplayDiffModal';

export type {
  LlmTraceCallItem,
  LlmTraceCallStatus,
  LlmTraceSummary,
  ReplayAppliedOverrides,
  ReplayCandidateReply,
  ReplayComparison,
  ReplayDiffHunk,
  ReplayDiffHunkType,
  ReplayDryRunPayload,
  ReplayDryRunResponse,
  ReplayDryRunStatus,
  ReplayMessagePreview,
  ReplayObservedToolCall,
  ReplayOriginalReply,
  ReplayPromptPreview,
  ReplaySideEffectsGuard,
  ReplaySystemPromptSource,
  ReplayTextDiffSummary,
  SessionLlmTraceResponse,
  TraceStepSummary,
} from '../components/workbench/SessionReplayDiffModal';

/** 1 USD = 1_000_000 微美元（与后端价格账本同口径）。 */
export const MICRO_USD_PER_USD = 1_000_000;

/** What-If 隔离回放等待上游 LLM 单轮响应的超时上限（ms）。 */
export const REPLAY_DRY_RUN_TIMEOUT_MS = 120_000;

function sessionDiagnosticsPath(sessionId: string, suffix: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/${suffix}`;
}

/** 获取指定会话的底层 LLM 调用 Trace 汇总与逐轮调用明细（严格只读）。 */
export function getSessionLlmTrace(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionLlmTraceResponse> {
  return client.get<SessionLlmTraceResponse>(
    sessionDiagnosticsPath(sessionId, 'llm-trace'),
    signal ? { signal } : undefined,
  );
}

/** 发起一次零副作用 What-If 对比回放（tools=[]，不写库不污染原会话台账）。 */
export function runSessionReplayDryRun(
  sessionId: string,
  payload: ReplayDryRunPayload,
  signal?: AbortSignal,
): Promise<ReplayDryRunResponse> {
  const body: ReplayDryRunPayload = {
    upToStepSeq: payload.upToStepSeq,
  };
  const providerRef = payload.overrideProviderRef?.trim();
  if (providerRef) {
    body.overrideProviderRef = providerRef;
  }
  if (
    typeof payload.overrideTemperature === 'number' &&
    Number.isFinite(payload.overrideTemperature)
  ) {
    body.overrideTemperature = payload.overrideTemperature;
  }
  const systemPrompt = payload.overrideSystemPrompt?.trim();
  if (systemPrompt) {
    body.overrideSystemPrompt = systemPrompt;
  }
  if (
    typeof payload.maxTokens === 'number' &&
    Number.isInteger(payload.maxTokens) &&
    payload.maxTokens >= 1
  ) {
    body.maxTokens = payload.maxTokens;
  }

  return client.post<ReplayDryRunResponse>(
    sessionDiagnosticsPath(sessionId, 'replay-dry-run'),
    body,
    {
      timeout: REPLAY_DRY_RUN_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
}

export const sessionDiagnosticsApi = {
  getLlmTrace: getSessionLlmTrace,
  replayDryRun: runSessionReplayDryRun,
};

// ── 诊断指标展示纯函数 ────────────────────────────────────────────────────────

function formatAbsMicroUsd(absMicroUsd: number): string {
  const rounded = Math.round(absMicroUsd);
  const whole = Math.floor(rounded / MICRO_USD_PER_USD);
  const fracRaw = String(rounded % MICRO_USD_PER_USD).padStart(6, '0');
  const frac = fracRaw.slice(4) === '00'
    ? fracRaw.slice(0, 4)
    : fracRaw.replace(/0+$/, '');
  return `$${groupDigits(whole)}.${frac}`;
}

/**
 * 格式化微美元费用，严格区分「未计价（null）」与「真实 0 费用」。
 * 保留到 1 微美元分辨率，避免小额调用被四舍五入成 `$0.00`。
 */
export function formatTraceCostMicroUsd(
  microUsd: number | null | undefined,
  unpricedLabel: string,
): string {
  if (typeof microUsd !== 'number' || !Number.isFinite(microUsd)) {
    return unpricedLabel;
  }
  const negative = microUsd < 0;
  return `${negative ? '-' : ''}${formatAbsMicroUsd(Math.abs(microUsd))}`;
}

/** 格式化带符号费用差额（`+$0.00041` / `-$0.00012` / `$0.0000`）。 */
export function formatSignedCostDeltaMicroUsd(
  deltaMicroUsd: number | null | undefined,
  unavailableLabel: string,
): string {
  if (typeof deltaMicroUsd !== 'number' || !Number.isFinite(deltaMicroUsd)) {
    return unavailableLabel;
  }
  if (deltaMicroUsd === 0) return '$0.0000';
  const sign = deltaMicroUsd > 0 ? '+' : '-';
  return `${sign}${formatAbsMicroUsd(Math.abs(deltaMicroUsd))}`;
}

/** 格式化毫秒耗时（< 1s 显示 ms，>= 1s 显示保留 2 位小数的 s）。 */
export function formatTraceLatencyMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  const clamped = Math.max(0, ms);
  if (clamped < 1000) return `${Math.round(clamped)} ms`;
  return `${(clamped / 1000).toFixed(2)} s`;
}

/** 格式化带符号延迟差额（负数表示更快，如 `-420 ms` / `+1.25 s`）。 */
export function formatSignedLatencyDeltaMs(deltaMs: number | null | undefined): string {
  if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs)) return '—';
  if (deltaMs === 0) return '0 ms';
  const sign = deltaMs > 0 ? '+' : '-';
  const abs = Math.abs(deltaMs);
  if (abs < 1000) return `${sign}${Math.round(abs)} ms`;
  return `${sign}${(abs / 1000).toFixed(2)} s`;
}

/** 格式化输出吞吐率 TPS（`tok/s`）。 */
export function formatTraceTps(tps: number | null | undefined): string {
  if (typeof tps !== 'number' || !Number.isFinite(tps)) return '—';
  return `${tps.toFixed(1)} tok/s`;
}

/** 格式化 Prompt Cache 命中率（0..1 -> 百分比）。 */
export function formatCacheHitPercent(rate: number | null | undefined): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—';
  const clamped = Math.max(0, Math.min(1, rate));
  return `${(clamped * 100).toFixed(1)}%`;
}

/** 组合 Provider 与 Model 展示文本（如 `openai/gpt-4o-mini`）。 */
export function formatProviderModelRef(
  provider: string | null | undefined,
  model: string | null | undefined,
): string {
  const p = provider?.trim() ?? '';
  const m = model?.trim() ?? '';
  if (p && m) return `${p}/${m}`;
  return p || m || '—';
}

/** 格式化带符号整数增量（用于 Token 与字符数变化）。 */
export function formatSignedInteger(delta: number | null | undefined): string {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '—';
  const truncated = Math.trunc(delta);
  if (truncated === 0) return '0';
  return `${truncated > 0 ? '+' : '-'}${groupDigits(Math.abs(truncated))}`;
}
