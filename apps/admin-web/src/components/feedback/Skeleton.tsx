import type { CSSProperties } from 'react';
import './feedback.css';
import { useReducedMotion } from './useReducedMotion';

export type SkeletonType = 'line' | 'block' | 'circle' | 'avatar';

export interface SkeletonProps {
  /** Bar shape. Default: `line`. */
  type?: SkeletonType;
  /** Number of stacked bars when `type="line"`. Default: `3`. */
  rows?: number;
  /** Bar height (number is treated as px). */
  height?: number | string;
  /** Bar width (number is treated as px). */
  width?: number | string;
  /** Allow shimmer. Default: `true`; reduced-motion always wins. */
  animate?: boolean;
  className?: string;
}

/**
 * Skeleton — single shimmer primitive. The whole surface is decorative and
 * stays hidden from assistive tech; the surrounding LoadingState owns
 * `aria-busy` / `aria-live` announcements.
 */
export function Skeleton({
  type = 'line',
  rows = 3,
  height,
  width,
  animate = true,
  className,
}: SkeletonProps) {
  const reduced = useReducedMotion();
  const count = type === 'line' ? Math.max(1, rows) : 1;

  const style: CSSProperties = {};
  if (height != null) style.height = height;
  if (width != null) style.width = width;

  const barClass = [
    'acf-fb-skel__bar',
    `acf-fb-skel__bar--${type}`,
    animate && !reduced ? '' : 'is-static',
  ]
    .filter(Boolean)
    .join(' ');

  const rootClass = ['acf-fb-skel', `acf-fb-skel--${type}`, className].filter(Boolean).join(' ');

  return (
    <div
      className={rootClass}
      role="presentation"
      aria-hidden="true"
      data-reduced={reduced ? 'true' : undefined}
    >
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className={barClass} style={style} />
      ))}
    </div>
  );
}

export default Skeleton;
