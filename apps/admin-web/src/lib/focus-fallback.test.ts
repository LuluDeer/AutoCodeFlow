import { describe, it, expect } from 'vitest';
import { applyFocusFallback, resolveFocusFallback } from './focus-fallback';

function makeEl(tag: string, text: string): HTMLElement {
  const el = document.createElement(tag);
  el.textContent = text;
  document.body.appendChild(el);
  return el;
}

describe('resolveFocusFallback', () => {
  it('deleting a middle row focuses the next surviving row', () => {
    expect(resolveFocusFallback({ rowCount: 4, deletedIndex: 1 })).toEqual({ kind: 'next', index: 1 });
  });

  it('deleting a middle row of two focuses the former next row', () => {
    expect(resolveFocusFallback({ rowCount: 2, deletedIndex: 0 })).toEqual({ kind: 'next', index: 0 });
  });

  it('deleting the last row focuses the previous row', () => {
    expect(resolveFocusFallback({ rowCount: 3, deletedIndex: 2 })).toEqual({ kind: 'previous', index: 1 });
  });

  it('deleting the only row falls back to the container', () => {
    expect(resolveFocusFallback({ rowCount: 1, deletedIndex: 0 })).toEqual({ kind: 'container', index: -1 });
  });

  it.each([
    { rowCount: 0, deletedIndex: 0 },
    { rowCount: -1, deletedIndex: 0 },
    { rowCount: 3, deletedIndex: -1 },
    { rowCount: 3, deletedIndex: 3 },
    { rowCount: 1.5, deletedIndex: 0 },
    { rowCount: 3, deletedIndex: 0.5 },
    { rowCount: Number.NaN, deletedIndex: 0 },
  ])('invalid input fails closed to container: %o', (input) => {
    expect(resolveFocusFallback(input)).toEqual({ kind: 'container', index: -1 });
  });
});

describe('applyFocusFallback', () => {
  const rowA = makeEl('tr', 'row-a');
  const rowB = makeEl('tr', 'row-b');
  const container = makeEl('div', 'table-container');

  it('focuses the next row and makes it programmatically focusable', () => {
    document.body.focus();
    const focused = applyFocusFallback({ kind: 'next', index: 1 }, { rows: [rowA, rowB], container });
    expect(focused).toBe(rowB);
    expect(document.activeElement).toBe(rowB);
    expect(rowB.getAttribute('tabindex')).toBe('-1');
  });

  it('focuses the previous row for last-row deletion', () => {
    const focused = applyFocusFallback({ kind: 'previous', index: 0 }, { rows: [rowA], container });
    expect(focused).toBe(rowA);
    expect(document.activeElement).toBe(rowA);
  });

  it('focuses the container when no rows remain', () => {
    const focused = applyFocusFallback({ kind: 'container', index: -1 }, { rows: [], container });
    expect(focused).toBe(container);
    expect(document.activeElement).toBe(container);
    expect(container.getAttribute('tabindex')).toBe('-1');
  });

  it('fail-closed to container when the target row is missing', () => {
    const focused = applyFocusFallback({ kind: 'next', index: 5 }, { rows: [rowA], container });
    expect(focused).toBe(container);
    expect(document.activeElement).toBe(container);
  });

  it('returns null when no container exists', () => {
    expect(applyFocusFallback({ kind: 'container', index: -1 }, { rows: [], container: null })).toBeNull();
  });
});