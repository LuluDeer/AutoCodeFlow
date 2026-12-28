/**
 * 工作台微交互组件：实时耗时跳表（LiveElapsedTimer）。
 *
 * - 运行态使用单一轻量 `setInterval`，在停止或卸载时严格 `clearInterval` 防泄漏；
 * - `< 60s` 以十分之一秒格式展示（如 `12.4s`），`>= 60s` 自动切换 `MM:SS`（如 `01:24`），
 *   `>= 1h` 展示 `HH:MM:SS`；
 * - 使用 `font-variant-numeric: tabular-nums` 等宽数字，跳表过程零水平抖动；
 * - 完成后静止展示精确总耗时（优先采用 `finishedAt - startedAt`）。
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

export interface LiveElapsedTimerProps {
  startedAt: string | number | Date;
  finishedAt?: string | number | Date | null;
  running?: boolean;
  /** 实时刷新间隔（毫秒），默认 100ms，最小限幅 50ms。 */
  intervalMs?: number;
  className?: string;
  style?: CSSProperties;
  /** 测试锚点，默认 `live-elapsed-timer`。 */
  dataTestId?: string;
  /** 自定义无障碍读屏标签；省略时按当前语言自动生成。 */
  ariaLabel?: string;
}

const DEFAULT_INTERVAL_MS = 100;
const MIN_INTERVAL_MS = 50;

const COPY: Record<'zh' | 'en', { runningLabel: (v: string) => string; finishedLabel: (v: string) => string }> = {
  zh: {
    runningLabel: (v) => `已用时 ${v}`,
    finishedLabel: (v) => `总耗时 ${v}`,
  },
  en: {
    runningLabel: (v) => `Elapsed ${v}`,
    finishedLabel: (v) => `Total duration ${v}`,
  },
};

function toEpochMs(value: string | number | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function formatElapsed(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  if (safeMs < 60_000) {
    const tenths = Math.floor(safeMs / 100);
    return `${(tenths / 10).toFixed(1)}s`;
  }
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

function formatIsoDuration(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const tenths = Math.floor(safeMs / 100);
  return `PT${(tenths / 10).toFixed(1)}S`;
}

export function LiveElapsedTimer({
  startedAt,
  finishedAt = null,
  running,
  intervalMs = DEFAULT_INTERVAL_MS,
  className,
  style,
  dataTestId = 'live-elapsed-timer',
  ariaLabel,
}: LiveElapsedTimerProps) {
  const { i18n } = useTranslation();
  const lang: 'zh' | 'en' = (i18n.resolvedLanguage || i18n.language || 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';

  const startMs = toEpochMs(startedAt);
  const endMs = toEpochMs(finishedAt);
  const isRunning = startMs !== null && endMs === null && (running ?? true);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isRunning) return undefined;

    const safeInterval = Math.max(MIN_INTERVAL_MS, Math.floor(intervalMs));
    setNowMs(Date.now());
    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, safeInterval);

    return () => {
      window.clearInterval(timerId);
    };
  }, [isRunning, startMs, intervalMs]);

  const elapsedMs =
    startMs === null
      ? 0
      : endMs !== null
        ? Math.max(0, endMs - startMs)
        : Math.max(0, nowMs - startMs);

  const formatted = formatElapsed(elapsedMs);
  const copy = COPY[lang];
  const computedAriaLabel =
    ariaLabel ?? (isRunning ? copy.runningLabel(formatted) : copy.finishedLabel(formatted));

  return (
    <time
      dateTime={formatIsoDuration(elapsedMs)}
      aria-label={computedAriaLabel}
      aria-live="off"
      data-testid={dataTestId}
      data-running={isRunning ? 'true' : 'false'}
      className={className}
      style={{
        display: 'inline-block',
        fontVariantNumeric: 'tabular-nums',
        fontFeatureSettings: '"tnum" 1',
        whiteSpace: 'nowrap',
        lineHeight: 'inherit',
        ...style,
      }}
    >
      {formatted}
    </time>
  );
}

export default LiveElapsedTimer;
