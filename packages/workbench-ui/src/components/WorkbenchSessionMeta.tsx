import type { HTMLAttributes, ReactNode } from 'react';

export interface WorkbenchSessionMetaProps extends HTMLAttributes<HTMLDivElement> {
  /** Leading status indicator (usually a `WorkbenchStatusDot`). */
  dot?: ReactNode;
  /** Status label supplied by the host (the primitive ships no copy). */
  statusText?: ReactNode;
  /** Timestamp slot; pushed to the inline end. */
  time?: ReactNode;
  /** Optional trailing slot (count badge, inline action, ...). */
  trailing?: ReactNode;
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function hasSlot(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false && node !== '';
}

export function WorkbenchSessionMeta({
  dot,
  statusText,
  time,
  trailing,
  className,
  ...rest
}: WorkbenchSessionMetaProps) {
  return (
    <div
      data-slot="wb-session-meta"
      className={joinClasses('wb-session-meta', className)}
      {...rest}
    >
      {hasSlot(dot) ? (
        <span data-slot="wb-session-meta-dot" className="wb-session-meta-dot">
          {dot}
        </span>
      ) : null}
      {hasSlot(statusText) ? (
        <span data-slot="wb-session-meta-status" className="wb-session-meta-status">
          {statusText}
        </span>
      ) : null}
      {hasSlot(time) ? (
        <span data-slot="wb-session-meta-time" className="wb-session-meta-time">
          {time}
        </span>
      ) : null}
      {hasSlot(trailing) ? (
        <span data-slot="wb-session-meta-trailing" className="wb-session-meta-trailing">
          {trailing}
        </span>
      ) : null}
    </div>
  );
}
