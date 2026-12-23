import type { HTMLAttributes, ReactNode } from 'react';

export interface WorkbenchEmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** Leading illustration / icon element (rendered in a decorative wrapper). */
  icon?: ReactNode;
  /** Headline slot; copy is always supplied by the host. */
  title?: ReactNode;
  /** Supporting description slot. */
  description?: ReactNode;
  /** Single primary action slot. */
  action?: ReactNode;
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function hasSlot(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false && node !== '';
}

export function WorkbenchEmptyState({
  icon,
  title,
  description,
  action,
  className,
  ...rest
}: WorkbenchEmptyStateProps) {
  return (
    <div
      data-slot="wb-empty-state"
      className={joinClasses('wb-empty-state', className)}
      {...rest}
    >
      {hasSlot(icon) ? (
        <span data-slot="wb-empty-state-icon" className="wb-empty-state-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {hasSlot(title) ? (
        <div data-slot="wb-empty-state-title" className="wb-empty-state-title">
          {title}
        </div>
      ) : null}
      {hasSlot(description) ? (
        <div data-slot="wb-empty-state-description" className="wb-empty-state-description">
          {description}
        </div>
      ) : null}
      {hasSlot(action) ? (
        <div data-slot="wb-empty-state-action" className="wb-empty-state-action">
          {action}
        </div>
      ) : null}
    </div>
  );
}
