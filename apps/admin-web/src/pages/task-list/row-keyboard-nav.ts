/**
 * Task list table row keyboard navigation (roving tabindex).
 *
 * Pure helpers only; the page owns focus index state and DOM traversal.
 * Interactive descendants (checkboxes, buttons, links) keep their own
 * keyboard semantics — arrow / Space / Enter on them must not be stolen.
 */

export type RowFocusDirection = 'next' | 'prev' | 'first' | 'last';

export function nextRowFocusIndex(
  current: number,
  count: number,
  direction: RowFocusDirection,
): number | null {
  if (count <= 0) return null;
  const base = Number.isFinite(current) && current >= 0 && current < count
    ? Math.trunc(current)
    : 0;
  switch (direction) {
    case 'first':
      return 0;
    case 'last':
      return count - 1;
    case 'next':
      return Math.min(base + 1, count - 1);
    case 'prev':
      return Math.max(base - 1, 0);
    default:
      return null;
  }
}

export function rowKeyboardDirection(key: string): RowFocusDirection | null {
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  if (key === 'Home') return 'first';
  if (key === 'End') return 'last';
  return null;
}

const INTERACTIVE_SELECTOR =
  'a,button,input,select,textarea,label,[role="button"],[role="checkbox"],[role="link"],[tabindex]:not([tabindex="-1"])';

export function shouldHandleRowKeyboardKey(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  if (!target || target === currentTarget) return true;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return true;
  return !target.closest(INTERACTIVE_SELECTOR);
}
