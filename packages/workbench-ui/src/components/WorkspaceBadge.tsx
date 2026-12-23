import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';

export type WorkspaceBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export type WorkspaceBadgeVariant = 'subtle' | 'outline' | 'solid';
export type WorkspaceBadgeShape = 'badge' | 'pill';
export type WorkspaceBadgeSize = 'xs' | 'sm';

export interface WorkspaceBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  /** Semantic color tone (default: `'neutral'`). */
  tone?: WorkspaceBadgeTone;
  /** Visual fill style (default: `'subtle'`). */
  variant?: WorkspaceBadgeVariant;
  /** Corner geometry: `'badge'` for status tags, `'pill'` for count capsules (default: `'badge'`). */
  shape?: WorkspaceBadgeShape;
  /** Compact density tier (default: `'sm'`). */
  size?: WorkspaceBadgeSize;
  /** Renders a small leading status dot. */
  dot?: boolean;
  /** Optional compact count rendered with tabular numerals. */
  count?: number | string;
  /** Caps numeric `count` display as `${maxCount}+` when exceeded. */
  maxCount?: number;
  /** Enforces `font-variant-numeric: tabular-nums` (default: `true`). */
  tabular?: boolean;
  /** Optional leading icon element. */
  icon?: ReactNode;
  children?: ReactNode;
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function resolveToneStyles(
  tone: WorkspaceBadgeTone,
  variant: WorkspaceBadgeVariant,
): CSSProperties {
  if (variant === 'solid') {
    return {
      color: `var(--status-${tone}-solid-fg)`,
      backgroundColor: `var(--status-${tone}-solid-bg)`,
      borderColor: 'transparent',
    };
  }

  if (variant === 'outline') {
    return {
      color: `var(--status-${tone}-fg)`,
      backgroundColor: 'transparent',
      borderColor: `var(--status-${tone}-border)`,
    };
  }

  return {
    color: `var(--status-${tone}-fg)`,
    backgroundColor: `var(--status-${tone}-bg)`,
    borderColor: `var(--status-${tone}-border)`,
  };
}

function formatCount(count: number | string | undefined, maxCount?: number): string | undefined {
  if (count === undefined) return undefined;
  if (typeof count === 'number' && typeof maxCount === 'number' && count > maxCount) {
    return `${maxCount}+`;
  }
  return String(count);
}

export function WorkspaceBadge({
  tone = 'neutral',
  variant = 'subtle',
  shape = 'badge',
  size = 'sm',
  dot = false,
  count,
  maxCount,
  tabular = true,
  icon,
  children,
  className,
  style,
  ...rest
}: WorkspaceBadgeProps) {
  const formattedCount = formatCount(count, maxCount);
  const toneStyle = resolveToneStyles(tone, variant);

  return (
    <span
      data-tone={tone}
      data-variant={variant}
      data-shape={shape}
      data-size={size}
      className={joinClasses(
        'wb-badge',
        size === 'xs' ? 'wb-badge--xs' : 'wb-badge--sm',
        shape === 'pill' ? 'wb-badge--pill' : 'wb-badge--badge',
        tabular && 'wb-badge--tabular',
        className,
      )}
      style={{ ...toneStyle, ...style }}
      {...rest}
    >
      {dot ? <span aria-hidden="true" className="wb-badge-dot" /> : null}
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
      {formattedCount !== undefined ? <span>{formattedCount}</span> : null}
    </span>
  );
}
