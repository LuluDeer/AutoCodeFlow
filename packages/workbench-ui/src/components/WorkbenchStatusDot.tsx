import type { HTMLAttributes } from 'react';

export type WorkbenchStatusDotTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export type WorkbenchStatusDotSize = 'sm' | 'md' | 'lg';

export interface WorkbenchStatusDotProps extends HTMLAttributes<HTMLSpanElement> {
  /** Semantic tone (default: `'neutral'`). */
  tone?: WorkbenchStatusDotTone;
  /** Renders an animated pulse ring behind the dot (default: `false`). */
  pulse?: boolean;
  /** Dot diameter tier (default: `'md'` = 8px). */
  size?: WorkbenchStatusDotSize;
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

export function WorkbenchStatusDot({
  tone = 'neutral',
  pulse = false,
  size = 'md',
  className,
  ...rest
}: WorkbenchStatusDotProps) {
  return (
    <span
      data-slot="wb-status-dot"
      data-tone={tone}
      data-size={size}
      data-pulse={pulse ? 'true' : 'false'}
      aria-hidden="true"
      className={joinClasses('wb-status-dot', className)}
      {...rest}
    >
      {pulse ? <span className="wb-status-dot-pulse" aria-hidden="true" /> : null}
      <span className="wb-status-dot-core" aria-hidden="true" />
    </span>
  );
}
