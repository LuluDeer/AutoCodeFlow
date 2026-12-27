/**
 * Turn Telemetry Footer & Explicit Stopped Action Bar (inspired by R8 #6).
 *
 * - Renders subtle monospace/tabular-nums telemetry after assistant turns:
 *   TTFT (`420ms`), throughput (`68 tok/s`), total duration (`2.4s`), and token count.
 * - When `stopReason` is `'user_cancelled' | 'max_tokens' | 'timeout'`, displays an
 *   explicit paused/stopped action bar with `Continue →` (`onContinue`) and `Discard` (`onDiscard`).
 * - Returns `null` when neither telemetry metrics nor an actionable stop reason exist.
 */
import { memo } from 'react';
import { Tooltip } from 'antd';
import {
  ClockCircleOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import './workbench-streaming-power.css';

export type ActionableStopReason = 'user_cancelled' | 'max_tokens' | 'timeout';

export type TurnStopReason =
  | 'completed'
  | 'end_turn'
  | ActionableStopReason
  | null
  | undefined;

export function isActionableStopReason(
  reason: TurnStopReason,
): reason is ActionableStopReason {
  return (
    reason === 'user_cancelled' ||
    reason === 'max_tokens' ||
    reason === 'timeout'
  );
}

/** Format millisecond timing cleanly (`420ms`, `2.4s`, `1m 05s`). */
export function formatDurationMetric(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1_000) {
    return `${Math.round(ms)}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1_000).toFixed(1)}s`;
  }
  const totalSec = Math.floor(ms / 1_000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

/** Format token throughput cleanly (`68 tok/s`, `4.5 tok/s`). */
export function formatThroughputMetric(
  tokensPerSecond: number | null | undefined,
): string | null {
  if (
    typeof tokensPerSecond !== 'number' ||
    !Number.isFinite(tokensPerSecond) ||
    tokensPerSecond <= 0
  ) {
    return null;
  }
  if (tokensPerSecond >= 10) {
    return `${Math.round(tokensPerSecond)} tok/s`;
  }
  return `${tokensPerSecond.toFixed(1)} tok/s`;
}

/** Derive output throughput from explicit rate or output tokens / generation time. */
export function deriveTurnThroughput(input: {
  tokensPerSecond?: number | null;
  outputTokens?: number | null;
  tokenCount?: number | null;
  totalDurationMs?: number | null;
  ttftMs?: number | null;
}): number | null {
  if (
    typeof input.tokensPerSecond === 'number' &&
    Number.isFinite(input.tokensPerSecond) &&
    input.tokensPerSecond > 0
  ) {
    return input.tokensPerSecond;
  }

  const tokens =
    typeof input.outputTokens === 'number' &&
    Number.isFinite(input.outputTokens) &&
    input.outputTokens > 0
      ? input.outputTokens
      : typeof input.tokenCount === 'number' &&
          Number.isFinite(input.tokenCount) &&
          input.tokenCount > 0
        ? input.tokenCount
        : null;

  if (
    tokens === null ||
    typeof input.totalDurationMs !== 'number' ||
    !Number.isFinite(input.totalDurationMs) ||
    input.totalDurationMs <= 0
  ) {
    return null;
  }

  const hasValidTtft =
    typeof input.ttftMs === 'number' &&
    Number.isFinite(input.ttftMs) &&
    input.ttftMs > 0 &&
    input.ttftMs < input.totalDurationMs;

  const genMs = hasValidTtft
    ? input.totalDurationMs - (input.ttftMs as number)
    : input.totalDurationMs;

  if (genMs <= 0) return null;
  return tokens / (genMs / 1_000);
}

export interface TurnTimingAndStoppedFooterProps {
  /** Time to first token in milliseconds (e.g. `420` -> `420ms`). */
  ttftMs?: number | null;
  /** Output throughput in tokens/sec (e.g. `68` -> `68 tok/s`). Auto-derived if omitted. */
  tokensPerSecond?: number | null;
  /** Total turn duration in milliseconds (e.g. `2400` -> `2.4s`). */
  totalDurationMs?: number | null;
  /** Total or output token count rendered in the footer. */
  tokenCount?: number | null;
  /** Optional input token breakdown shown in token tooltip. */
  inputTokens?: number | null;
  /** Optional output token breakdown shown in token tooltip & throughput derivation. */
  outputTokens?: number | null;
  /** Optional model identifier displayed quietly beside telemetry. */
  modelName?: string | null;
  /** Turn stop reason; actionable bar renders for `user_cancelled` | `max_tokens` | `timeout`. */
  stopReason?: TurnStopReason;
  /** Invoked when clicking `Continue →` on a paused/stopped turn. */
  onContinue?: () => void;
  /** Invoked when clicking `Discard` on a paused/stopped turn. */
  onDiscard?: () => void;
  /** Shows loading state on `Continue →` while resuming. */
  continuing?: boolean;
  /** Disables action buttons (e.g. session is actively streaming). */
  disabled?: boolean;
  className?: string;
  dataTestId?: string;
}

interface FooterCopy {
  telemetryAria: string;
  ttftLabel: string;
  ttftTooltip: string;
  throughputTooltip: string;
  durationTooltip: string;
  tokensTooltip: (input?: number | null, output?: number | null) => string;
  stopLabel: Record<ActionableStopReason, string>;
  continueBtn: string;
  continuingBtn: string;
  discardBtn: string;
}

const EN_COPY: FooterCopy = {
  telemetryAria: 'Turn timing telemetry',
  ttftLabel: 'TTFT',
  ttftTooltip: 'Time to first token',
  throughputTooltip: 'Generation throughput',
  durationTooltip: 'Total turn duration',
  tokensTooltip: (input, output) => {
    const hasIn = typeof input === 'number' && Number.isFinite(input) && input >= 0;
    const hasOut = typeof output === 'number' && Number.isFinite(output) && output >= 0;
    if (hasIn && hasOut) {
      return `Input ${groupDigits(input)} · Output ${groupDigits(output)} tokens`;
    }
    return 'Tokens used in this turn';
  },
  stopLabel: {
    user_cancelled: 'Generation paused by user',
    max_tokens: 'Stopped at max token limit',
    timeout: 'Generation timed out before completion',
  },
  continueBtn: 'Continue →',
  continuingBtn: 'Continuing…',
  discardBtn: 'Discard',
};

const ZH_COPY: FooterCopy = {
  telemetryAria: '本轮耗时与吞吐指标',
  ttftLabel: '首字',
  ttftTooltip: '首字响应耗时（TTFT）',
  throughputTooltip: '输出吞吐速率',
  durationTooltip: '本轮总耗时',
  tokensTooltip: (input, output) => {
    const hasIn = typeof input === 'number' && Number.isFinite(input) && input >= 0;
    const hasOut = typeof output === 'number' && Number.isFinite(output) && output >= 0;
    if (hasIn && hasOut) {
      return `输入 ${groupDigits(input)} · 输出 ${groupDigits(output)} tokens`;
    }
    return '本轮消耗 Token 数';
  },
  stopLabel: {
    user_cancelled: '已手动暂停生成',
    max_tokens: '已达到单轮 Token 上限',
    timeout: '生成超时已中断',
  },
  continueBtn: '继续生成 →',
  continuingBtn: '正在继续…',
  discardBtn: '丢弃',
};

function renderStopIcon(reason: ActionableStopReason) {
  if (reason === 'user_cancelled') {
    return <PauseCircleOutlined aria-hidden="true" />;
  }
  if (reason === 'timeout') {
    return <ClockCircleOutlined aria-hidden="true" />;
  }
  return <ExclamationCircleOutlined aria-hidden="true" />;
}

export const TurnTimingAndStoppedFooter = memo(function TurnTimingAndStoppedFooter({
  ttftMs,
  tokensPerSecond,
  totalDurationMs,
  tokenCount,
  inputTokens,
  outputTokens,
  modelName,
  stopReason,
  onContinue,
  onDiscard,
  continuing = false,
  disabled = false,
  className,
  dataTestId = 'turn-timing-stopped-footer',
}: TurnTimingAndStoppedFooterProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const ttftText = formatDurationMetric(ttftMs);
  const derivedRate = deriveTurnThroughput({
    tokensPerSecond,
    outputTokens,
    tokenCount,
    totalDurationMs,
    ttftMs,
  });
  const throughputText = formatThroughputMetric(derivedRate);
  const durationText = formatDurationMetric(totalDurationMs);

  const effectiveTokens =
    typeof tokenCount === 'number' && Number.isFinite(tokenCount) && tokenCount >= 0
      ? Math.round(tokenCount)
      : typeof inputTokens === 'number' &&
          Number.isFinite(inputTokens) &&
          typeof outputTokens === 'number' &&
          Number.isFinite(outputTokens)
        ? Math.round(inputTokens + outputTokens)
        : typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens >= 0
          ? Math.round(outputTokens)
          : null;

  const tokenText = effectiveTokens !== null ? `${groupDigits(effectiveTokens)} tok` : null;
  const trimmedModel = modelName?.trim() || null;

  const metrics: Array<{
    key: string;
    label?: string;
    value: string;
    tooltip: string;
    testId: string;
  }> = [];

  if (ttftText) {
    metrics.push({
      key: 'ttft',
      label: copy.ttftLabel,
      value: ttftText,
      tooltip: copy.ttftTooltip,
      testId: `${dataTestId}-ttft`,
    });
  }
  if (throughputText) {
    metrics.push({
      key: 'throughput',
      value: throughputText,
      tooltip: copy.throughputTooltip,
      testId: `${dataTestId}-throughput`,
    });
  }
  if (durationText) {
    metrics.push({
      key: 'duration',
      value: durationText,
      tooltip: copy.durationTooltip,
      testId: `${dataTestId}-duration`,
    });
  }
  if (tokenText) {
    metrics.push({
      key: 'tokens',
      value: tokenText,
      tooltip: copy.tokensTooltip(inputTokens, outputTokens),
      testId: `${dataTestId}-tokens`,
    });
  }

  const actionableStop = isActionableStopReason(stopReason) ? stopReason : null;

  if (metrics.length === 0 && !trimmedModel && !actionableStop) {
    return null;
  }

  const wrapperClass = ['wb-sp-turn-footer', className ?? ''].filter(Boolean).join(' ');

  return (
    <div
      className={wrapperClass}
      data-testid={dataTestId}
      data-stop-reason={actionableStop ?? undefined}
    >
      {metrics.length > 0 || trimmedModel ? (
        <div
          className="wb-sp-telemetry-row"
          aria-label={copy.telemetryAria}
          data-testid={`${dataTestId}-telemetry`}
        >
          {trimmedModel ? (
            <span className="wb-sp-telemetry-item" data-testid={`${dataTestId}-model`}>
              <span className="wb-sp-telemetry-val">{trimmedModel}</span>
            </span>
          ) : null}
          {metrics.map((metric, idx) => (
            <span key={metric.key} className="wb-sp-telemetry-item">
              {idx > 0 || trimmedModel ? (
                <span className="wb-sp-telemetry-sep" aria-hidden="true">
                  ·
                </span>
              ) : null}
              <Tooltip title={metric.tooltip} placement="top">
                <span className="wb-sp-telemetry-item" data-testid={metric.testId}>
                  {metric.key === 'throughput' ? (
                    <ThunderboltOutlined aria-hidden="true" style={{ fontSize: 10 }} />
                  ) : null}
                  {metric.label ? (
                    <span className="wb-sp-telemetry-key">{metric.label}</span>
                  ) : null}
                  <span className="wb-sp-telemetry-val">{metric.value}</span>
                </span>
              </Tooltip>
            </span>
          ))}
        </div>
      ) : null}

      {actionableStop ? (
        <div
          className={`wb-sp-stopped-bar wb-sp-stopped-bar--${actionableStop}`}
          role="status"
          aria-live="polite"
          data-testid={`${dataTestId}-stopped-bar`}
          data-stop-reason={actionableStop}
        >
          <span className="wb-sp-stopped-lead">
            {renderStopIcon(actionableStop)}
            <span>{copy.stopLabel[actionableStop]}</span>
          </span>

          {onContinue || onDiscard ? (
            <div className="wb-sp-stopped-actions">
              {onContinue ? (
                <button
                  type="button"
                  className="wb-sp-stopped-btn wb-sp-stopped-btn--continue"
                  data-testid="turn-stopped-continue"
                  disabled={disabled || continuing}
                  onClick={onContinue}
                >
                  {continuing ? <LoadingOutlined aria-hidden="true" /> : null}
                  <span>{continuing ? copy.continuingBtn : copy.continueBtn}</span>
                </button>
              ) : null}
              {onDiscard ? (
                <button
                  type="button"
                  className="wb-sp-stopped-btn wb-sp-stopped-btn--discard"
                  data-testid="turn-stopped-discard"
                  disabled={disabled || continuing}
                  onClick={onDiscard}
                >
                  <DeleteOutlined aria-hidden="true" />
                  <span>{copy.discardBtn}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

TurnTimingAndStoppedFooter.displayName = 'TurnTimingAndStoppedFooter';

export default TurnTimingAndStoppedFooter;
