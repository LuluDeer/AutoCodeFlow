import type { CSSProperties, ReactNode } from 'react';
import { Tooltip } from 'antd';
import type { TooltipProps } from 'antd';
import { useReducedMotion } from '../feedback/useReducedMotion';
import '../../styles/ux-delight-wave51.css';

export type LiveStatusTone = 'online' | 'running' | 'warning' | 'error' | 'idle';
export type LiveStatusSize = 'sm' | 'md' | 'lg';
export type LiveStatusVariant = 'inline' | 'pill';

export interface LiveStatusPulseProps {
  /** Semantic live state represented by the dual-ring status dot. */
  status: LiveStatusTone;
  /** Optional visible text label rendered alongside the indicator dot. */
  label?: ReactNode;
  /** Optional Ant Design tooltip shown on hover/focus. */
  tooltip?: ReactNode;
  /** Tooltip placement (default `'top'`). */
  tooltipPlacement?: TooltipProps['placement'];
  /** Indicator dot size (default `'md'`). */
  size?: LiveStatusSize;
  /** Visual container style: bare inline indicator or subtle semantic pill (default `'inline'`). */
  variant?: LiveStatusVariant;
  /**
   * Enable outer sonar pulse animation (default `true`).
   * Automatically disabled when `status === 'idle'` or `prefers-reduced-motion` is active.
   */
  animate?: boolean;
  /** Accessible label fallback for dot-only usage or custom screen-reader copy. */
  ariaLabel?: string;
  /** Mark indicator as a polite ARIA live status region (default `false`). */
  live?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Root `data-testid` (default `'live-status-pulse'`). */
  testId?: string;
}

const DEFAULT_ARIA_LABELS: Record<LiveStatusTone, string> = {
  online: 'Online',
  running: 'Running',
  warning: 'Warning',
  error: 'Error',
  idle: 'Idle',
};

/**
 * Accessible dual-ring live indicator badge for running executions, live
 * streaming channels, online executor nodes, and health alerts.
 *
 * Automatically disables sonar keyframes under `prefers-reduced-motion` and
 * pairs seamlessly with light and dark AutoCodeFlow themes.
 */
export function LiveStatusPulse({
  status,
  label,
  tooltip,
  tooltipPlacement = 'top',
  size = 'md',
  variant = 'inline',
  animate = true,
  ariaLabel,
  live = false,
  className,
  style,
  testId = 'live-status-pulse',
}: LiveStatusPulseProps) {
  const reducedMotion = useReducedMotion();
  const isAnimated = animate && status !== 'idle' && !reducedMotion;

  const hasLabel = label !== undefined && label !== null && label !== false;
  const resolvedAriaLabel =
    ariaLabel ?? (typeof label === 'string' && label.trim().length > 0 ? label : DEFAULT_ARIA_LABELS[status]);

  const badgeClassName = [
    'acf-live-badge',
    `acf-live-badge--${status}`,
    variant === 'pill' ? 'acf-live-badge--pill' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const dotClassName = [
    'acf-live-pulse',
    `acf-live-pulse--${status}`,
    `acf-live-pulse--${size}`,
    isAnimated ? '' : 'acf-live-pulse--static',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <span
      role={live ? 'status' : hasLabel ? undefined : 'img'}
      aria-live={live ? 'polite' : undefined}
      aria-label={hasLabel && !ariaLabel ? undefined : resolvedAriaLabel}
      data-testid={testId}
      data-status={status}
      data-animated={isAnimated ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={badgeClassName}
      style={style}
    >
      <span className={dotClassName} aria-hidden="true" />
      {hasLabel && <span className="acf-live-badge__label">{label}</span>}
    </span>
  );

  if (tooltip === undefined || tooltip === null || tooltip === false) {
    return content;
  }

  return (
    <Tooltip title={tooltip} placement={tooltipPlacement}>
      {content}
    </Tooltip>
  );
}

export default LiveStatusPulse;
