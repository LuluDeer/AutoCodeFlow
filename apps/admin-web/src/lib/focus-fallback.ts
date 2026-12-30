/**
 * R106-T3: deterministic focus fallback after deleting a list row.
 * Priority: next surviving row, then previous surviving row, then the table container.
 * Fail-closed: invalid indices or missing DOM targets land on the container, never body.
 */

export type FocusFallbackKind = 'next' | 'previous' | 'container';

export interface FocusFallbackDecision {
  readonly kind: FocusFallbackKind;
  /** Index into the remaining rows array; -1 when focusing the container. */
  readonly index: number;
}

export interface FocusFallbackInput {
  /** Row count before deletion (including the deleted row). */
  readonly rowCount: number;
  /** 0-based index of the deleted row within the pre-deletion rows. */
  readonly deletedIndex: number;
}

export function resolveFocusFallback(input: FocusFallbackInput): FocusFallbackDecision {
  const { rowCount, deletedIndex } = input;
  if (
    !Number.isInteger(rowCount) ||
    !Number.isInteger(deletedIndex) ||
    rowCount < 1 ||
    deletedIndex < 0 ||
    deletedIndex >= rowCount
  ) {
    return { kind: 'container', index: -1 };
  }
  // After removal, the former next row occupies deletedIndex.
  if (deletedIndex < rowCount - 1) return { kind: 'next', index: deletedIndex };
  const previousIndex = deletedIndex - 1;
  if (previousIndex >= 0) return { kind: 'previous', index: previousIndex };
  return { kind: 'container', index: -1 };
}

export interface FocusFallbackDom {
  readonly rows: readonly (HTMLElement | null | undefined)[];
  readonly container: HTMLElement | null;
}

/** Focus the resolved target (or fail-closed to container); returns the focused element. */
export function applyFocusFallback(
  decision: FocusFallbackDecision,
  dom: FocusFallbackDom,
): HTMLElement | null {
  const rowTarget =
    decision.kind === 'container' ? null : decision.index >= 0 ? dom.rows[decision.index] ?? null : null;
  // The container is the guaranteed non-body fallback for every invalid/missing target.
  const target = rowTarget ?? dom.container;
  if (!target) return null;
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus();
  return target;
}