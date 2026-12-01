import type { ReactNode } from 'react';
import './feedback.css';
import { StateBlock, type StateTone } from './StateBlock';

/**
 * `load-failed` = the data could not be read (transport/parse/permission
 * failure): retryable, announced as an alert.
 * `no-data` = the read succeeded and the result is genuinely zero: not a
 * failure, announced as a polite status. Use EmptyState for the generic
 * factually-empty case; this variant is for callers that already live in an
 * error flow but must not claim a failure.
 */
export type ErrorKind = 'load-failed' | 'no-data';

export interface ErrorStateProps {
  /** Override headline. Defaults to an English i18n-style key-free label. */
  title?: string;
  description?: ReactNode;
  icon?: ReactNode;
  /** Retry button text. Default: `Retry`. */
  retryLabel?: string;
  onRetry?: () => void;
  /** Disables the retry button and exposes `aria-busy`. Default: `false`. */
  retrying?: boolean;
  /** Distinguishes a failed read from a factual zero. Default: `load-failed`. */
  kind?: ErrorKind;
  /** Colour override. Defaults to danger for failures, neutral for zero. */
  tone?: StateTone;
  className?: string;
  extra?: ReactNode;
}

function WarningGlyph() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" focusable="false">
      <path
        d="M12 3.6 2.8 19.4a1.5 1.5 0 0 0 1.3 2.25h15.8a1.5 1.5 0 0 0 1.3-2.25L12 3.6Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <path d="M12 9v5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="17.4" r="1" fill="currentColor" />
    </svg>
  );
}

function ZeroGlyph() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" focusable="false">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7.5 12h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/** ErrorState — actionable failure surface with an optional retry action. */
export function ErrorState({
  title,
  description,
  icon,
  retryLabel = 'Retry',
  onRetry,
  retrying = false,
  kind = 'load-failed',
  tone,
  className,
  extra,
}: ErrorStateProps) {
  const isFailure = kind === 'load-failed';
  const resolvedTone: StateTone = tone ?? (isFailure ? 'danger' : 'neutral');

  const actions = onRetry ? (
    <button
      type="button"
      className="acf-fb-btn acf-fb-btn--primary"
      onClick={onRetry}
      disabled={retrying}
      aria-busy={retrying ? 'true' : undefined}
    >
      {retrying && <span className="acf-fb-btn__spinner" aria-hidden="true" />}
      <span>{retryLabel}</span>
    </button>
  ) : undefined;

  return (
    <StateBlock
      className={className ? `acf-fb-error ${className}` : 'acf-fb-error'}
      tone={resolvedTone}
      role={isFailure ? 'alert' : 'status'}
      ariaLive={isFailure ? 'assertive' : 'polite'}
      dataKind={kind}
      icon={icon ?? (isFailure ? <WarningGlyph /> : <ZeroGlyph />)}
      title={title ?? (isFailure ? 'Something went wrong' : 'No data')}
      description={description}
      actions={actions}
      extra={extra}
    />
  );
}

export default ErrorState;
