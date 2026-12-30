/**
 * PaneTreeView — recursive presentation/interaction layer for PaneLayoutSnapshot
 * (R16 / R12 pane tree patterns). Model-only pairing: does not replace the existing
 * WorkbenchShell three-column chrome. Invalid snapshots render nothing (fail-closed).
 */
import React, { useCallback, useEffect, useRef, type ReactNode } from 'react';
import {
  MIN_PANE_EXTENT_PX,
  PANE_LAYOUT_VERSION,
  collectPaneIds,
  effectiveSplitRatio,
  isPaneTreeValid,
  type PaneNode,
  type PaneOrientation,
} from './pane-layout-tree';
import { PANE_DIVIDER_PX, resolveSplitResize } from './pane-tree-view-model';

export interface PaneSplitResize {
  /** Branch indices from root: 0 = first child, 1 = second child. */
  readonly path: readonly number[];
  readonly ratio: number;
}

export interface PaneTreeViewProps {
  readonly snapshot: unknown;
  readonly panels: Readonly<Record<string, ReactNode>>;
  readonly onFocusPane?: (paneId: string) => void;
  readonly onResizeSplit?: (resize: PaneSplitResize) => void;
  readonly width?: number;
  readonly height?: number;
  readonly minExtent?: number;
  readonly className?: string;
}

function isSnapshotLike(value: unknown): value is { version: number; tree: PaneNode; focusedPaneId: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.version === PANE_LAYOUT_VERSION
    && typeof record.focusedPaneId === 'string'
    && isPaneTreeValid(record.tree)
    && collectPaneIds(record.tree).includes(record.focusedPaneId);
}

interface DragState {
  readonly path: readonly number[];
  readonly orientation: PaneOrientation;
  readonly rect: DOMRect;
  readonly available: number;
  readonly minExtent: number;
}

export default function PaneTreeView({
  snapshot,
  panels,
  onFocusPane,
  onResizeSplit,
  width = 800,
  height = 600,
  minExtent = MIN_PANE_EXTENT_PX,
  className,
}: PaneTreeViewProps): ReactNode {
  const dragRef = useRef<DragState | null>(null);
  useEffect(() => () => { dragRef.current = null; }, []);

  const emitResize = useCallback((path: readonly number[], rawRatio: number, available: number) => {
    onResizeSplit?.({ path, ratio: resolveSplitResize(rawRatio, available, minExtent) });
  }, [minExtent, onResizeSplit]);

  if (!isSnapshotLike(snapshot)) return null;
  const focusedId = snapshot.focusedPaneId;

  const startDrag = (event: React.MouseEvent<HTMLDivElement>, node: Extract<PaneNode, { type: 'split' }>, path: readonly number[], available: number): void => {
    if (!onResizeSplit) return;
    const container = event.currentTarget.parentElement;
    if (!container) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    dragRef.current = { path, orientation: node.orientation, rect, available, minExtent };
    const onMove = (moveEvent: MouseEvent): void => {
      const drag = dragRef.current;
      if (!drag) return;
      const raw = drag.orientation === 'horizontal'
        ? (moveEvent.clientX - drag.rect.left) / Math.max(1, drag.available)
        : (moveEvent.clientY - drag.rect.top) / Math.max(1, drag.available);
      emitResize(drag.path, raw, drag.available);
    };
    const onUp = (): void => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderNode = (node: PaneNode, path: readonly number[], cw: number, ch: number): ReactNode => {
    if (node.type === 'leaf') {
      const focused = node.id === focusedId;
      return (
        <div
          key={`pane:${path.join('.')}:${node.id}`}
          data-pane-id={node.id}
          data-pane-focused={focused ? 'true' : 'false'}
          data-pane-unvalidated={node.restoredUnvalidated ? 'true' : 'false'}
          aria-selected={focused}
          role="tabpanel"
          style={{ flex: '1 1 0%', minWidth: 0, minHeight: 0, overflow: 'auto' }}
          onMouseDown={() => onFocusPane?.(node.id)}
        >
          {panels[node.id] ?? null}
        </div>
      );
    }
    const total = node.orientation === 'horizontal' ? cw : ch;
    const available = Math.max(0, total - PANE_DIVIDER_PX);
    const ratio = effectiveSplitRatio(node.ratio, available, minExtent);
    const firstPx = Math.round(available * ratio);
    const firstCw = node.orientation === 'horizontal' ? firstPx : cw;
    const firstCh = node.orientation === 'vertical' ? firstPx : ch;
    const secondCw = node.orientation === 'horizontal' ? Math.max(0, cw - firstPx - PANE_DIVIDER_PX) : cw;
    const secondCh = node.orientation === 'vertical' ? Math.max(0, ch - firstPx - PANE_DIVIDER_PX) : ch;
    return (
      <div
        key={`split:${path.join('.')}`}
        data-pane-split={path.join('.') || 'root'}
        data-pane-orientation={node.orientation}
        style={{
          display: 'flex',
          flexDirection: node.orientation === 'horizontal' ? 'row' : 'column',
          width: '100%',
          height: '100%',
          minWidth: 0,
          minHeight: 0,
        }}
      >
        <div style={{ flex: `0 0 ${firstPx}px`, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: node.orientation === 'horizontal' ? 'row' : 'column' }}>
          {renderNode(node.first, [...path, 0], firstCw, firstCh)}
        </div>
        <div
          role="separator"
          tabIndex={0}
          aria-orientation={node.orientation === 'horizontal' ? 'vertical' : 'horizontal'}
          aria-valuenow={Math.round(ratio * 100)}
          data-pane-divider-path={path.join('.') || 'root'}
          data-pane-ratio={ratio}
          style={{ flex: `0 0 ${PANE_DIVIDER_PX}px`, cursor: onResizeSplit ? 'col-resize' : 'default' }}
          onMouseDown={(event) => startDrag(event, node, path, available)}
          onKeyDown={(event) => {
            const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -0.05
              : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 0.05 : 0;
            if (!delta || !onResizeSplit) return;
            event.preventDefault();
            emitResize(path, node.ratio + delta, available);
          }}
        />
        <div style={{ flex: '1 1 0%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: node.orientation === 'horizontal' ? 'row' : 'column' }}>
          {renderNode(node.second, [...path, 1], secondCw, secondCh)}
        </div>
      </div>
    );
  };

  return (
    <div
      className={className}
      data-pane-tree-version={PANE_LAYOUT_VERSION}
      data-pane-focused-id={focusedId}
      style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
    >
      {renderNode(snapshot.tree, [], width, height)}
    </div>
  );
}