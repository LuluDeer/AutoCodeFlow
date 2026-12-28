import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useReducedMotion } from '../feedback/useReducedMotion';

export interface AnimatedNumberProps {
  /** 目标数值。 */
  value: number;
  /** 动画时长（ms），默认 `320`。 */
  duration?: number;
  /** 自定义格式化函数；不传时按当前语言千分位格式化并自动保持小数位。 */
  formatter?: (value: number) => ReactNode;
  /** 显式指定小数位数（仅未传 `formatter` 时生效，范围 0–20）。 */
  precision?: number;
  /** 可选前缀（如 `¥`、`$`、`+`）。 */
  prefix?: ReactNode;
  /** 可选后缀（如 `%`、`ms`）。 */
  suffix?: ReactNode;
  /** 首次挂载是否从 `0` 过渡到目标值；默认 `false`（直接落地初值，后续更新平滑过渡）。 */
  animateOnMount?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 可选无障碍标签。 */
  ariaLabel?: string;
  /** 根节点 `data-testid`，默认 `'animated-number'`。 */
  testId?: string;
}

const DEFAULT_DURATION_MS = 320;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function easeOutCubic(progress: number): number {
  const clamped = progress <= 0 ? 0 : progress >= 1 ? 1 : progress;
  return 1 - Math.pow(1 - clamped, 3);
}

function getHighResNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches === true;
  } catch {
    return false;
  }
}

function canUseRafAnimation(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.requestAnimationFrame === 'function' &&
    typeof window.cancelAnimationFrame === 'function'
  );
}

function inferFractionDigits(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return 0;
  const text = String(value);
  if (text.includes('e') || text.includes('E')) return 2;
  const dotIdx = text.indexOf('.');
  if (dotIdx === -1) return 0;
  return Math.min(4, text.length - dotIdx - 1);
}

function clampPrecision(precision: number): number {
  if (!Number.isFinite(precision)) return 0;
  return Math.min(20, Math.max(0, Math.trunc(precision)));
}

/**
 * 数值微动效展示组件。
 *
 * - 基于 `requestAnimationFrame` + `easeOutCubic`（默认 320ms）平滑过渡数值变化；
 * - 强制开启 `tabular-nums` 等宽数字，消除动态跳字引起的布局抖动；
 * - 检测到 `prefers-reduced-motion: reduce` 或非浏览器/无 rAF 测试环境时自动瞬间落地终值；
 * - 组件卸载或目标值快速连续变更时严格 `cancelAnimationFrame`，零回调与定时器泄漏。
 */
export function AnimatedNumber({
  value,
  duration = DEFAULT_DURATION_MS,
  formatter,
  precision,
  prefix,
  suffix,
  animateOnMount = false,
  className,
  style,
  ariaLabel,
  testId = 'animated-number',
}: AnimatedNumberProps) {
  const { i18n } = useTranslation();
  const reducedMotionHook = useReducedMotion();

  const initialShouldSnap =
    !animateOnMount ||
    !Number.isFinite(value) ||
    duration <= 0 ||
    !canUseRafAnimation() ||
    isReducedMotionPreferred();

  const initialDisplay = initialShouldSnap ? value : 0;

  const [displayValue, setDisplayValue] = useState<number>(initialDisplay);
  const currentValueRef = useRef<number>(initialDisplay);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    const cancelPending = () => {
      if (rafIdRef.current !== null) {
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafIdRef.current);
        }
        rafIdRef.current = null;
      }
    };

    cancelPending();

    const from = currentValueRef.current;
    const shouldSnap =
      reducedMotionHook ||
      isReducedMotionPreferred() ||
      !canUseRafAnimation() ||
      duration <= 0 ||
      !Number.isFinite(value) ||
      !Number.isFinite(from) ||
      from === value;

    if (shouldSnap) {
      currentValueRef.current = value;
      setDisplayValue(value);
      return cancelPending;
    }

    let disposed = false;
    let startTime: number | null = null;
    const delta = value - from;

    const step = (timestamp: number) => {
      if (disposed) return;
      const now = Number.isFinite(timestamp) ? timestamp : getHighResNow();
      if (startTime === null) {
        startTime = now;
      }
      const elapsed = Math.max(0, now - startTime);
      const progress = Math.min(1, elapsed / duration);
      const eased = easeOutCubic(progress);
      const next = progress >= 1 ? value : from + delta * eased;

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
      cancelPending();
    };
  }, [value, duration, reducedMotionHook]);

  const fractionDigits = useMemo(() => {
    if (precision !== undefined) return clampPrecision(precision);
    return inferFractionDigits(value);
  }, [precision, value]);

  const lang = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const localeTag = lang.startsWith('zh') ? 'zh-CN' : 'en-US';

  const numberFormat = useMemo(() => {
    return new Intl.NumberFormat(localeTag, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
  }, [localeTag, fractionDigits]);

  const renderedValue = useMemo<ReactNode>(() => {
    if (formatter) {
      return formatter(displayValue);
    }
    if (!Number.isFinite(displayValue)) {
      return String(displayValue);
    }
    const factor = Math.pow(10, fractionDigits);
    const rounded = Math.round(displayValue * factor) / factor;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return numberFormat.format(normalized);
  }, [displayValue, formatter, fractionDigits, numberFormat]);

  return (
    <span
      data-testid={testId}
      data-value={Number.isFinite(value) ? String(value) : undefined}
      className={className}
      aria-label={ariaLabel}
      style={{
        fontVariantNumeric: 'tabular-nums',
        fontFeatureSettings: '"tnum"',
        ...style,
      }}
    >
      {prefix != null && <span className="acf-ux-animated-number-prefix">{prefix}</span>}
      <span className="acf-ux-animated-number-value">{renderedValue}</span>
      {suffix != null && <span className="acf-ux-animated-number-suffix">{suffix}</span>}
    </span>
  );
}

export default AnimatedNumber;
