/**
 * R99-M2 — PaneTreeView presentation/interaction tests (level 2 jsdom + real antd-free DOM).
 * Invariants: fail-closed invalid snapshot, unique focus layer, clamp + minimum extent resize,
 * recursive horizontal/vertical splits and MAX_WORKBENCH_PANES = 4.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PaneTreeView from './PaneTreeView';
import {
  MAX_WORKBENCH_PANES,
  MIN_PANE_EXTENT_PX,
  PANE_LAYOUT_VERSION,
  PRIMARY_PANE_ID,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type PaneLayoutSnapshot,
  type PaneNode,
} from './pane-layout-tree';
import { resolveSplitResize } from './pane-tree-view-model';

afterEach(() => { cleanup(); });

function leaf(id: string, restoredUnvalidated?: boolean): PaneNode {
  return restoredUnvalidated === undefined
    ? { type: 'leaf', id }
    : { type: 'leaf', id, restoredUnvalidated };
}

function split(first: PaneNode, second: PaneNode, orientation: 'horizontal' | 'vertical', ratio = 0.5): PaneNode {
  return { type: 'split', orientation, ratio, first, second };
}

function snapshot(tree: PaneNode, focusedPaneId = PRIMARY_PANE_ID): PaneLayoutSnapshot {
  return { version: PANE_LAYOUT_VERSION, tree, focusedPaneId };
}

function twoPaneTree(): PaneNode {
  return split(leaf(PRIMARY_PANE_ID), leaf('pane-a'), 'horizontal', 0.5);
}

function fourPaneTree(): PaneNode {
  return split(
    split(leaf(PRIMARY_PANE_ID), leaf('pane-a'), 'horizontal', 0.5),
    split(leaf('pane-b'), leaf('pane-c'), 'vertical', 0.6),
    'horizontal',
    0.5,
  );
}

describe('PaneTreeView - fail-closed snapshot validation', () => {
  it('renders nothing for null, wrong version, invalid ratio, duplicate id, missing primary, or focus outside tree', () => {
    const cases: unknown[] = [
      null,
      undefined,
      { version: PANE_LAYOUT_VERSION - 1, tree: twoPaneTree(), focusedPaneId: PRIMARY_PANE_ID },
      snapshot(split(leaf(PRIMARY_PANE_ID), leaf('pane-a'), 'horizontal', 0.1)),
      snapshot(split(leaf(PRIMARY_PANE_ID), leaf(PRIMARY_PANE_ID), 'horizontal', 0.5)),
      snapshot(split(leaf('pane-x'), leaf('pane-a'), 'horizontal', 0.5)),
      snapshot(twoPaneTree(), 'pane-missing'),
    ];
    for (const invalid of cases) {
      const { container } = render(<PaneTreeView snapshot={invalid} panels={{}} />);
      expect(container.querySelectorAll('[data-pane-id]')).toHaveLength(0);
      cleanup();
    }
  });

  it(`rejects ${MAX_WORKBENCH_PANES + 1} leaves (MAX_WORKBENCH_PANES = 4) and renders exactly 4`, () => {
    const five = split(
      split(leaf(PRIMARY_PANE_ID), leaf('pane-a'), 'horizontal', 0.5),
      split(leaf('pane-b'), split(leaf('pane-c'), leaf('pane-d'), 'vertical', 0.5), 'horizontal', 0.5),
      'horizontal',
      0.5,
    );
    const { container, rerender } = render(<PaneTreeView snapshot={snapshot(five)} panels={{}} />);
    expect(container.querySelectorAll('[data-pane-id]')).toHaveLength(0);
    rerender(<PaneTreeView snapshot={snapshot(fourPaneTree())} panels={{}} />);
    expect(container.querySelectorAll('[data-pane-id]')).toHaveLength(MAX_WORKBENCH_PANES);
  });
});

describe('PaneTreeView - recursive split rendering and unique focus', () => {
  it('renders horizontal and vertical splits with mapped panels and unvalidated flags', () => {
    const { container } = render(
      <PaneTreeView
        snapshot={snapshot(fourPaneTree(), 'pane-c')}
        panels={{ [PRIMARY_PANE_ID]: <span>main-panel</span>, 'pane-c': <span>third-panel</span> }}
        width={800}
        height={600}
      />
    );
    expect(screen.getByText('main-panel')).toBeTruthy();
    expect(screen.getByText('third-panel')).toBeTruthy();
    expect(container.querySelectorAll('[data-pane-orientation="horizontal"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-pane-orientation="vertical"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-pane-focused="true"]')).toHaveLength(1);
    expect(container.querySelector('[data-pane-id="pane-c"]')?.getAttribute('data-pane-focused')).toBe('true');
  });

  it('keeps exactly one focused pane and reports focus clicks only for real leaves', () => {
    const onFocusPane = vi.fn();
    const tree = split(leaf(PRIMARY_PANE_ID), leaf('pane-a', true), 'vertical', 0.5);
    const { container } = render(
      <PaneTreeView snapshot={snapshot(tree, 'pane-a')} panels={{}} onFocusPane={onFocusPane} />
    );
    const focused = container.querySelectorAll('[data-pane-focused="true"]');
    expect(focused).toHaveLength(1);
    expect(focused[0].getAttribute('data-pane-id')).toBe('pane-a');
    expect(container.querySelector('[data-pane-id="pane-a"]')?.getAttribute('data-pane-unvalidated')).toBe('true');
    fireEvent.mouseDown(container.querySelector('[data-pane-id="pane-a"]')!);
    fireEvent.mouseDown(container.querySelector('[data-pane-id="workspace-main"]')!);
    expect(onFocusPane.mock.calls).toEqual([['pane-a'], [PRIMARY_PANE_ID]]);
  });
});

describe('PaneTreeView - resize clamp and minimum extent', () => {
  it('resolveSplitResize honors both [0.25, 0.75] clamp and minimum pane extent', () => {
    expect(resolveSplitResize(Number.NaN, 800)).toBe(0.5);
    expect(resolveSplitResize(0.9, 800)).toBe(SPLIT_RATIO_MAX);
    expect(resolveSplitResize(0.01, 800)).toBe(SPLIT_RATIO_MIN);
    // available 396px, minExtent 160 => lower = 160/396 ~= 0.404, upper ~= 0.596
    expect(resolveSplitResize(0.01, 396, 160)).toBeCloseTo(160 / 396, 5);
    expect(resolveSplitResize(0.99, 396, 160)).toBeCloseTo(1 - 160 / 396, 5);
    expect(resolveSplitResize(0.5, 396, 160)).toBe(0.5);
    expect(resolveSplitResize(0.5, 100, MIN_PANE_EXTENT_PX)).toBe(0.5);
  });

  it('keyboard resize clamps ratio into [0.25, 0.75] and reports split path', () => {
    const onResizeSplit = vi.fn();
    const { container } = render(
      <PaneTreeView
        snapshot={snapshot(fourPaneTree())}
        panels={{}}
        width={800}
        height={600}
        onResizeSplit={onResizeSplit}
      />
    );
    const divider = container.querySelector('[data-pane-divider-path="root"]') as HTMLElement;
    expect(divider).toBeTruthy();
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(onResizeSplit.mock.calls[0][0]).toEqual({ path: [], ratio: 0.55 });
    for (let i = 0; i < 10; i += 1) fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    const last = onResizeSplit.mock.calls[onResizeSplit.mock.calls.length - 1][0];
    expect(last.path).toEqual([]);
    expect(last.ratio).toBeGreaterThanOrEqual(SPLIT_RATIO_MIN);
    expect(last.ratio).toBeLessThanOrEqual(SPLIT_RATIO_MAX);
    const nested = container.querySelector('[data-pane-divider-path="0"]') as HTMLElement;
    fireEvent.keyDown(nested, { key: 'ArrowUp' });
    expect(onResizeSplit.mock.calls[onResizeSplit.mock.calls.length - 1][0].path).toEqual([0]);
  });

  it('pointer drag applies minimum pane extent constraint before emitting resize', () => {
    const onResizeSplit = vi.fn();
    const { container } = render(
      <PaneTreeView
        snapshot={snapshot(twoPaneTree())}
        panels={{}}
        width={400}
        height={600}
        minExtent={160}
        onResizeSplit={onResizeSplit}
      />
    );
    const splitEl = container.querySelector('[data-pane-split="root"]') as HTMLElement;
    vi.spyOn(splitEl, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    const divider = container.querySelector('[data-pane-divider-path="root"]') as HTMLElement;
    fireEvent.mouseDown(divider, { clientX: 198 });
    fireEvent.mouseMove(window, { clientX: 10 });
    fireEvent.mouseUp(window);
    expect(onResizeSplit).toHaveBeenCalledTimes(1);
    const emitted = onResizeSplit.mock.calls[0][0];
    expect(emitted.path).toEqual([]);
    expect(emitted.ratio).toBeCloseTo(160 / 396, 5);
    expect(emitted.ratio).toBeGreaterThan(SPLIT_RATIO_MIN);
  });
});