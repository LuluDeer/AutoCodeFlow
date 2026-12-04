import type { CSSProperties, ReactNode } from 'react';
import './feedback.css';
import { useReducedMotion } from './useReducedMotion';

/** Shared visual tones for every feedback surface. */
export type StateTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** Semantic wrapper size; maps to both spacing and icon scale. */
export type StateSize = 'sm' | 'md' | 'lg';

export interface StateBlockProps {
  /** Decorative glyph. Always rendered inside an `aria-hidden` wrapper. */
  icon?: ReactNode;
  /** Inline style for the icon wrapper (e.g. legacy `imageHeight`). */
  iconStyle?: CSSProperties;
  /** Primary line. */
  title?: ReactNode;
  /** Secondary line; accepts rich nodes from callers. */
  description?: ReactNode;
  /** Action slot; typically one Button. Gets focus-visible styling via CSS. */
  actions?: ReactNode;
  /** Extra slot rendered next to actions. */
  extra?: ReactNode;
  /** Colour semantics. Default: `neutral`. */
  tone?: StateTone;
  /** Compactness. Default: `md`. */
  size?: StateSize;
  /** Screen-reader semantics. Default: `status` (informational). */
  role?: 'status' | 'alert';
  /** Live region policy. Default: `polite`. */
  ariaLive?: 'polite' | 'assertive' | 'off';
  /** Optional accessible name. */
  ariaLabel?: string;
  /** Optional discriminator exposed as `data-kind`, e.g. load-failed vs zero. */
  dataKind?: string;
  className?: string;
  children?: ReactNode;
}

/**
 * StateBlock — the single layout primitive behind empty / error / loading
 * surfaces. It owns spacing, tone, entrance motion and a11y semantics so the
 * individual state components share one visual language.
 */
export function StateBlock({
  icon,
  iconStyle,
  title,
  description,
  actions,
  extra,
  tone = 'neutral',
  size = 'md',
  role = 'status',
  ariaLive = 'polite',
  ariaLabel,
  dataKind,
  className,
  children,
}: StateBlockProps) {
  const reduced = useReducedMotion();

  const classes = ['acf-fb-state', className].filter(Boolean).join(' ');
  const hasFooter = actions != null || extra != null;

  return (
    <div
      className={classes}
      data-tone={tone}
      data-size={size}
      data-kind={dataKind}
      data-reduced={reduced ? 'true' : undefined}
      role={role}
      aria-live={ariaLive}
      aria-label={ariaLabel}
    >
      {icon != null && (
        <span className="acf-fb-state__icon acf-empty-image" style={iconStyle} aria-hidden="true">
          {icon}
        </span>
      )}

      {title != null && <div className="acf-fb-state__title acf-empty-title">{title}</div>}

      {description != null && (
        <div className="acf-fb-state__desc acf-empty-description">{description}</div>
      )}

      {children}

      {hasFooter && (
        <div className="acf-fb-state__actions acf-empty-action">
          {actions}
          {extra}
        </div>
      )}
    </div>
  );
}

export default StateBlock;
