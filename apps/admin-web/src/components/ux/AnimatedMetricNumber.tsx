import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '../feedback/useReducedMotion';
import '../../styles/ux-delight-wave51.css';

export type MetricDeltaDirection = 'up' | 'down' | 'flat';

export interface AnimatedMetricNumberProps {
  /** Target numeric value for the KPI metric. */
  value: number;
  /**
   * Optional baseline value used to start the initial transition and compute
   * the delta pill. When omitted, live updates automatically diff against the
   * previously committed `value`.
   */
  previousValue?: number;
  /** Transition duration in ms (default `220`). */
  duration?: number;
  /** Optional custom value formatter; defaults to locale-aware `Intl.NumberFormat`. */
  format?: (value: number) => ReactNode;
  /** Explicit fraction digits when `format` is omitted (0–20). */
  precision?: number;
  /** Optional prefix (e.g. `$`, `¥`). */
  prefix?: ReactNode;
  /** Optional suffix (e.g. `%`, `ms`). */
  suffix?: ReactNode;
  /**
   * Whether to animate on initial mount from `previousValue ?? 0` to `value`.
   * Defaults to `true` (always snaps immediately under `prefers-reduced-motion`).
   */
  animateOnMount?: boolean;
  /** Render a compact inline delta chip next to the KPI value (default `false`). */
  showDelta?: boolean;
  /**
   * Invert semantic delta colors (useful for latency or error-rate KPIs where
   * lower values are favorable).
   */
  invertDeltaTone?: boolean;
  /** Optional custom formatter for the inline delta chip. */
  formatDelta?: (delta: number) => ReactNode;
  /** Briefly tint the KPI container on live value updates (default `true`). */
  flashOnChange?: boolean;
  /** Optional accessible label. */
  ariaLabel?: string;
  /** Optional `aria-live` politeness level (default `'off'`). */
  ariaLive?: 'off' | 'polite' | 'assertive';
  className?: string;
  style?: CSSProperties;
  /** Root `data-testid` (default `'animated-metric-number'`). */
  testId?: string;
}

const DEFAULT_DURATION_MS = 220;
const FLASH_DURATION_MS = 420;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Crisp ease-out curve approximating `cubic-bezier(0.2, 0.8, 0.2, 1)`. */
function easeOutSnap(progress: number): number {
  const t = progress <= 0 ? 0 : progress >= 1 ? 1 : progress;
  return 1 - Math.pow(1 - t, 3);
}

function getNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isReducedMotionSync(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches === true;
  } catch {
    return false;
  }
}

function canUseRaf(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.requestAnimationFrame === 'function' &&
    typeof window.cancelAnimationFrame === 'function'
  );
}

function clampPrecision(digits: number): number {
  if (!Number.isFinite(digits)) return 0;
  return Math.max(0, Math.min(20, Math.trunc(digits)));
}

function inferFractionDigits(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const text = String(value);
  if (text.includes('e') || text.includes('E')) {
    return Math.abs(value) < 1 ? 2 : 0;
  }
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : Math.min(6, text.length - dot - 1);
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function directionOf(delta: number): MetricDeltaDirection {
  if (!Number.isFinite(delta) || delta === 0) return 'flat';
  return delta > 0 ? 'up' : 'down';
}

/**
 * Smooth RAF count-up & live delta KPI metric primitive.
 *
 * - Enforces `tabular-nums` so counters never cause horizontal layout shift;
 * - Supports custom `format` callbacks or locale-aware `Intl.NumberFormat`;
 * - Optionally displays semantic delta chips and subtle directional flash;
 * - Automatically snaps to target immediately under `prefers-reduced-motion`
 *   or non-rAF environments, with strict `cancelAnimationFrame` cleanup.
 */
export function AnimatedMetricNumber({
  value,
  previousValue,
  duration = DEFAULT_DURATION_MS,
  format,
  precision,
  prefix,
  suffix,
  animateOnMount = true,
  showDelta = false,
  invertDeltaTone = false,
  formatDelta,
  flashOnChange = true,
  ariaLabel,
  ariaLive = 'off',
  className,
  style,
  testId = 'animated-metric-number',
}: AnimatedMetricNumberProps) {
  const { i18n } = useTranslation();
  const reducedMotionHook = useReducedMotion();
  const reducedMotion = reducedMotionHook || isReducedMotionSync();

  const initialBaseline =
    previousValue !== undefined && Number.isFinite(previousValue) ? previousValue : 0;

  const snapInitially =
    !animateOnMount ||
    !Number.isFinite(value) ||
    duration <= 0 ||
    !canUseRaf() ||
    reducedMotion;

  const initialDisplay = snapInitially ? value : initialBaseline;

  const [displayValue, setDisplayValue] = useState<number>(initialDisplay);
  const [liveDelta, setLiveDelta] = useState<number>(() =>
    previousValue !== undefined && Number.isFinite(previousValue) && Number.isFinite(value)
      ? value - previousValue
      : 0,
  );
  const [flashTone, setFlashTone] = useState<'up' | 'down' | null>(null);

  const currentValueRef = useRef<number>(initialDisplay);
  const lastCommittedRef = useRef<number>(value);
  const hasMountedRef = useRef<boolean>(false);
  const rafIdRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const cancelRaf = () => {
      if (rafIdRef.current !== null) {
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafIdRef.current);
        }
        rafIdRef.current = null;
      }
    };

    const clearFlashTimer = () => {
      if (flashTimerRef.current !== null) {
        if (typeof window !== 'undefined') {
          window.clearTimeout(flashTimerRef.current);
        }
        flashTimerRef.current = null;
      }
    };

    cancelRaf();

    const isUpdate = hasMountedRef.current;
    const prevCommitted = lastCommittedRef.current;
    hasMountedRef.current = true;
    lastCommittedRef.current = value;

    const computedDelta =
      previousValue !== undefined && Number.isFinite(previousValue) && Number.isFinite(value)
        ? value - previousValue
        : isUpdate && Number.isFinite(prevCommitted) && Number.isFinite(value)
          ? value - prevCommitted
          : 0;

    setLiveDelta(computedDelta);

    if (isUpdate && flashOnChange && !reducedMotion && computedDelta !== 0) {
      clearFlashTimer();
      const positive = invertDeltaTone ? computedDelta < 0 : computedDelta > 0;
      setFlashTone(positive ? 'up' : 'down');
      if (typeof window !== 'undefined') {
        flashTimerRef.current = window.setTimeout(() => {
          setFlashTone(null);
          flashTimerRef.current = null;
        }, FLASH_DURATION_MS);
      }
    } else if (reducedMotion) {
      clearFlashTimer();
      setFlashTone(null);
    }

    const from = currentValueRef.current;
    const shouldSnap =
      reducedMotion ||
      !canUseRaf() ||
      duration <= 0 ||
      !Number.isFinite(value) ||
      !Number.isFinite(from) ||
      from === value;

    if (shouldSnap) {
      currentValueRef.current = value;
      setDisplayValue(value);
      return () => {
        cancelRaf();
        clearFlashTimer();
      };
    }

    let disposed = false;
    let startTime: number | null = null;
    const span = value - from;

    const step = (timestamp: number) => {
      if (disposed) return;
      const now = Number.isFinite(timestamp) ? timestamp : getNow();
      if (startTime === null) {
        startTime = now;
      }
      const elapsed = Math.max(0, now - startTime);
      const progress = Math.min(1, elapsed / duration);
      const next = progress >= 1 ? value : from + span * easeOutSnap(progress);

      currentValueRef.current = next;
      setDisplayValue(next);

      if (progress < 1) {
        rafIdRef.current = window.requestAnimationFrame(step);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(step);

    return () => {
      disposed = true;
      cancelRaf();
      clearFlashTimer();
    };
  }, [value, previousValue, duration, reducedMotion, flashOnChange, invertDeltaTone]);

  const fractionDigits = useMemo(() => {
    if (precision !== undefined) return clampPrecision(precision);
    return inferFractionDigits(value);
  }, [precision, value]);

  const lang = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const localeTag = lang.startsWith('zh') ? 'zh-CN' : 'en-US';

  const numberFormatter = useMemo(
    () =>
      new Intl.NumberFormat(localeTag, {
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      }),
    [localeTag, fractionDigits],
  );

  const renderedValue = useMemo<ReactNode>(() => {
    if (format) {
      return format(displayValue);
    }
    if (!Number.isFinite(displayValue)) {
      return '—';
    }
    const factor = Math.pow(10, fractionDigits);
    const rounded = normalizeZero(Math.round(displayValue * factor) / factor);
    return numberFormatter.format(rounded);
  }, [displayValue, format, fractionDigits, numberFormatter]);

  const renderedText =
    typeof renderedValue === 'string' || typeof renderedValue === 'number'
      ? String(renderedValue)
      : '';
  const isLongValue = renderedText.length > 10;

  const direction = directionOf(liveDelta);
  const deltaSentimentClass = useMemo(() => {
    if (direction === 'flat') return '';
    const isPositive = invertDeltaTone ? direction === 'down' : direction === 'up';
    return isPositive ? 'acf-metric-number__delta--positive' : 'acf-metric-number__delta--negative';
  }, [direction, invertDeltaTone]);

  const renderedDelta = useMemo<ReactNode>(() => {
    if (!showDelta) return null;
    if (previousValue === undefined && liveDelta === 0) return null;
    if (formatDelta) return formatDelta(liveDelta);
    if (!Number.isFinite(liveDelta)) return null;
    const factor = Math.pow(10, fractionDigits);
    const rounded = normalizeZero(Math.round(liveDelta * factor) / factor);
    const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
    return `${sign}${numberFormatter.format(Math.abs(rounded))}`;
  }, [showDelta, previousValue, liveDelta, formatDelta, fractionDigits, numberFormatter]);

  const rootClassName = [
    'acf-metric-number',
    isLongValue ? 'acf-metric-number--long' : '',
    flashTone === 'up' ? 'acf-metric-number--flash-up' : '',
    flashTone === 'down' ? 'acf-metric-number--flash-down' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      data-testid={testId}
      data-value={Number.isFinite(value) ? String(value) : undefined}
      data-delta={Number.isFinite(liveDelta) ? String(liveDelta) : undefined}
      data-direction={direction}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      aria-label={ariaLabel}
      aria-live={ariaLive === 'off' ? undefined : ariaLive}
      title={isLongValue && renderedText ? renderedText : undefined}
      className={rootClassName}
      style={style}
    >
      <span className="acf-metric-number__main">
        {prefix != null && <span className="acf-metric-number__prefix">{prefix}</span>}
        <span className="acf-metric-number__value">{renderedValue}</span>
        {suffix != null && <span className="acf-metric-number__suffix">{suffix}</span>}
      </span>
      {renderedDelta != null && (
        <span
          className={['acf-metric-number__delta', deltaSentimentClass].filter(Boolean).join(' ')}
          data-testid={`${testId}-delta`}
        >
          {renderedDelta}
        </span>
      )}
    </span>
  );
}

export default AnimatedMetricNumber;
