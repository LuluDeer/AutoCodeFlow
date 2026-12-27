// ALLOW: Wave 44–58 功能与测试集中本文件（SplitPaneContainer@L191 函数体 320 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import {
  DownOutlined,
  LeftOutlined,
  RightOutlined,
  UpOutlined,
} from '@ant-design/icons';
import '../../styles/ux-delight-wave51.css';

export type SplitPaneDirection = 'horizontal' | 'vertical';
export type SplitPaneCollapsible = 'first' | 'second' | 'none';

export interface SplitPaneContainerProps {
  /** Split axis: `'horizontal'` renders left/right panes; `'vertical'` renders top/bottom panes. */
  direction?: SplitPaneDirection;
  /** Content rendered inside the leading pane (left or top). */
  first: ReactNode;
  /** Content rendered inside the trailing pane (right or bottom). */
  second: ReactNode;
  /** Initial ratio of the first pane in `(0, 1)` (default `0.5`). */
  defaultRatio?: number;
  /** Optional controlled ratio in `[0, 1]`. */
  ratio?: number;
  /** Called whenever the split ratio changes via drag, keyboard, reset, or collapse/expand. */
  onRatioChange?: (ratio: number) => void;
  /** Minimum size of the first pane in pixels (default `160`). */
  minFirstPx?: number;
  /** Optional maximum size of the first pane in pixels. */
  maxFirstPx?: number;
  /** Minimum size of the second pane in pixels (default `160`). */
  minSecondPx?: number;
  /** Optional `localStorage` key used to persist user ratio and collapse state. */
  storageKey?: string;
  /** Which pane can be collapsed via the divider toggle button (default `'first'`). */
  collapsible?: SplitPaneCollapsible;
  /** Initial collapsed state when uncontrolled (default `false`). */
  defaultCollapsed?: boolean;
  /** Called whenever the collapsed state toggles. */
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Arrow-key resize increment in pixels (default `24`; `Shift+Arrow` moves 3×). */
  keyboardStepPx?: number;
  /** Accessible name for the separator handle (default `'Resize split panes'`). */
  resizerAriaLabel?: string;
  /** Accessible label for the collapse action (default `'Collapse panel'`). */
  collapseLabel?: string;
  /** Accessible label for the expand action (default `'Expand panel'`). */
  expandLabel?: string;
  /** Tooltip hint shown on the resizer handle. */
  doubleClickResetHint?: string;
  firstPaneClassName?: string;
  secondPaneClassName?: string;
  className?: string;
  style?: CSSProperties;
  /** Root `data-testid` (default `'split-pane-container'`). */
  testId?: string;
}

interface PersistedSplitState {
  ratio: number;
  collapsed: boolean;
}

const HANDLE_THICKNESS_PX = 11;
const MIN_SAFE_RATIO = 0.05;
const MAX_SAFE_RATIO = 0.95;
const FALLBACK_KEY_RATIO_STEP = 0.05;

function clampUnit(value: number, min = MIN_SAFE_RATIO, max = MAX_SAFE_RATIO): number {
  if (!Number.isFinite(value)) return 0.5;
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return Math.min(high, Math.max(low, value));
}

function clampRatioForContainer(
  desiredRatio: number,
  containerPx: number,
  minFirstPx: number,
  maxFirstPx: number | undefined,
  minSecondPx: number,
): number {
  const usablePx = containerPx - HANDLE_THICKNESS_PX;
  if (!Number.isFinite(usablePx) || usablePx <= 40) {
    return clampUnit(desiredRatio);
  }

  const safeMinFirst = Math.max(0, minFirstPx);
  const safeMinSecond = Math.max(0, minSecondPx);
  const effectiveMaxFirst =
    maxFirstPx !== undefined && Number.isFinite(maxFirstPx)
      ? Math.min(maxFirstPx, Math.max(safeMinFirst, usablePx - safeMinSecond))
      : Math.max(safeMinFirst, usablePx - safeMinSecond);

  const rawMinRatio = safeMinFirst / usablePx;
  const rawMaxRatio = effectiveMaxFirst / usablePx;

  if (rawMinRatio >= rawMaxRatio) {
    const balanced = safeMinFirst / Math.max(1, safeMinFirst + safeMinSecond);
    return clampUnit(balanced, 0.1, 0.9);
  }

  return clampUnit(desiredRatio, Math.max(0.02, rawMinRatio), Math.min(0.98, rawMaxRatio));
}

function readPersistedState(
  storageKey: string | undefined,
  defaultRatio: number,
  defaultCollapsed: boolean,
): PersistedSplitState {
  const fallback: PersistedSplitState = {
    ratio: clampUnit(defaultRatio),
    collapsed: defaultCollapsed,
  };
  if (!storageKey || typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'number' && Number.isFinite(parsed)) {
      return { ratio: clampUnit(parsed), collapsed: defaultCollapsed };
    }
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Partial<PersistedSplitState>;
      const ratio =
        typeof record.ratio === 'number' && Number.isFinite(record.ratio)
          ? clampUnit(record.ratio)
          : fallback.ratio;
      const collapsed =
        typeof record.collapsed === 'boolean' ? record.collapsed : fallback.collapsed;
      return { ratio, collapsed };
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function writePersistedState(storageKey: string | undefined, state: PersistedSplitState): void {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing errors gracefully.
  }
}

/**
 * Accessible, drag-resizable horizontal/vertical split pane container.
 *
 * Features:
 * - Smooth Pointer-Event resizing with `minFirstPx` / `maxFirstPx` / `minSecondPx` bounds;
 * - Optional `localStorage` persistence for ratio and collapsed state;
 * - Double-click (or `Enter`) on the handle resets to `defaultRatio`;
 * - Full keyboard navigation (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`,
 *   `Shift+Arrow` 3× step, `Home`/`End`);
 * - Built-in collapse/expand toggle button with exact ratio restoration.
 */
export function SplitPaneContainer({
  direction = 'horizontal',
  first,
  second,
  defaultRatio = 0.5,
  ratio: controlledRatio,
  onRatioChange,
  minFirstPx = 160,
  maxFirstPx,
  minSecondPx = 160,
  storageKey,
  collapsible = 'first',
  defaultCollapsed = false,
  onCollapsedChange,
  keyboardStepPx = 24,
  resizerAriaLabel = 'Resize split panes',
  collapseLabel = 'Collapse panel',
  expandLabel = 'Expand panel',
  doubleClickResetHint = 'Drag to resize · Double-click to reset',
  firstPaneClassName,
  secondPaneClassName,
  className,
  style,
  testId = 'split-pane-container',
}: SplitPaneContainerProps) {
  const safeDefaultRatio = clampUnit(defaultRatio);
  const initialPersisted = readPersistedState(storageKey, safeDefaultRatio, defaultCollapsed);

  const [internalRatio, setInternalRatio] = useState<number>(initialPersisted.ratio);
  const [collapsed, setCollapsed] = useState<boolean>(
    collapsible === 'none' ? false : initialPersisted.collapsed,
  );
  const [dragging, setDragging] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const lastExpandedRatioRef = useRef<number>(
    controlledRatio !== undefined ? clampUnit(controlledRatio) : initialPersisted.ratio,
  );

  const activeRatio =
    controlledRatio !== undefined ? clampUnit(controlledRatio) : internalRatio;

  const isHorizontal = direction === 'horizontal';

  useEffect(() => {
    if (!collapsed) {
      lastExpandedRatioRef.current = activeRatio;
    }
  }, [activeRatio, collapsed]);

  useEffect(() => {
    if (collapsible === 'none' && collapsed) {
      setCollapsed(false);
    }
  }, [collapsible, collapsed]);

  const measureContainerPx = useCallback((): number => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return isHorizontal ? rect.width : rect.height;
  }, [isHorizontal]);

  const commitState = useCallback(
    (nextRatio: number, nextCollapsed: boolean) => {
      const clamped = clampRatioForContainer(
        nextRatio,
        measureContainerPx(),
        minFirstPx,
        maxFirstPx,
        minSecondPx,
      );

      if (controlledRatio === undefined) {
        setInternalRatio(clamped);
      }
      if (!nextCollapsed) {
        lastExpandedRatioRef.current = clamped;
      }

      if (nextCollapsed !== collapsed) {
        setCollapsed(nextCollapsed);
        onCollapsedChange?.(nextCollapsed);
      }

      onRatioChange?.(nextCollapsed ? (collapsible === 'first' ? 0 : 1) : clamped);
      writePersistedState(storageKey, { ratio: clamped, collapsed: nextCollapsed });
    },
    [
      collapsed,
      collapsible,
      controlledRatio,
      maxFirstPx,
      measureContainerPx,
      minFirstPx,
      minSecondPx,
      onCollapsedChange,
      onRatioChange,
      storageKey,
    ],
  );

  const updateFromClientPos = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const totalPx = isHorizontal ? rect.width : rect.height;
      const usablePx = totalPx - HANDLE_THICKNESS_PX;
      if (usablePx <= 0) return;

      const offsetPx = isHorizontal
        ? clientX - rect.left - HANDLE_THICKNESS_PX / 2
        : clientY - rect.top - HANDLE_THICKNESS_PX / 2;
      const desiredRatio = offsetPx / usablePx;
      commitState(desiredRatio, false);
    },
    [commitState, isHorizontal],
  );

  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return;

    const handleMove = (event: PointerEvent) => {
      updateFromClientPos(event.clientX, event.clientY);
    };

    const stopDragging = () => {
      setDragging(false);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);

    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
    };
  }, [dragging, updateFromClientPos]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without an active pointerId.
    }
    setDragging(true);
    handleRef.current?.focus({ preventScroll: true });
  };

  const handleDoubleClick = () => {
    commitState(safeDefaultRatio, false);
  };

  const handleToggleCollapse = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (collapsible === 'none') return;
    if (collapsed) {
      commitState(lastExpandedRatioRef.current || safeDefaultRatio, false);
    } else {
      lastExpandedRatioRef.current = activeRatio;
      commitState(activeRatio, true);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    const decreaseKey = isHorizontal ? 'ArrowLeft' : 'ArrowUp';
    const increaseKey = isHorizontal ? 'ArrowRight' : 'ArrowDown';

    if (key === 'Enter') {
      event.preventDefault();
      commitState(safeDefaultRatio, false);
      return;
    }

    if (key === 'Home') {
      event.preventDefault();
      commitState(0, false);
      return;
    }

    if (key === 'End') {
      event.preventDefault();
      commitState(1, false);
      return;
    }

    if (key !== decreaseKey && key !== increaseKey) {
      return;
    }

    event.preventDefault();
    const containerPx = measureContainerPx();
    const usablePx = containerPx - HANDLE_THICKNESS_PX;
    const multiplier = event.shiftKey ? 3 : 1;
    const stepRatio =
      usablePx > 40
        ? (keyboardStepPx * multiplier) / usablePx
        : FALLBACK_KEY_RATIO_STEP * multiplier;

    const baseRatio = collapsed
      ? collapsible === 'first'
        ? 0
        : 1
      : activeRatio;
    const nextRatio = key === decreaseKey ? baseRatio - stepRatio : baseRatio + stepRatio;
    commitState(nextRatio, false);
  };

  const isFirstCollapsed = collapsed && collapsible === 'first';
  const isSecondCollapsed = collapsed && collapsible === 'second';

  const firstPaneStyle: CSSProperties = isFirstCollapsed
    ? {}
    : isSecondCollapsed
      ? { flex: '1 1 100%' }
      : { flex: `0 0 calc(${(activeRatio * 100).toFixed(4)}% - ${HANDLE_THICKNESS_PX / 2}px)` };

  const secondPaneStyle: CSSProperties = isSecondCollapsed
    ? {}
    : { flex: '1 1 0%' };

  const ariaPercent = isFirstCollapsed
    ? 0
    : isSecondCollapsed
      ? 100
      : Math.round(activeRatio * 100);

  const renderCollapseIcon = () => {
    if (isHorizontal) {
      if (collapsible === 'first') {
        return collapsed ? <RightOutlined /> : <LeftOutlined />;
      }
      return collapsed ? <LeftOutlined /> : <RightOutlined />;
    }
    if (collapsible === 'first') {
      return collapsed ? <DownOutlined /> : <UpOutlined />;
    }
    return collapsed ? <UpOutlined /> : <DownOutlined />;
  };

  const rootClassName = [
    'acf-split-pane',
    isHorizontal ? 'acf-split-pane--horizontal' : 'acf-split-pane--vertical',
    dragging ? 'acf-split-pane--dragging' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleClassName = [
    'acf-split-handle',
    isHorizontal ? 'acf-split-handle--horizontal' : 'acf-split-handle--vertical',
    dragging ? 'acf-split-handle--dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const collapseActionLabel = collapsed ? expandLabel : collapseLabel;

  return (
    <div
      ref={containerRef}
      data-testid={testId}
      data-direction={direction}
      data-ratio={String(ariaPercent)}
      data-collapsed={collapsed ? collapsible : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      className={rootClassName}
      style={style}
    >
      <div
        className={[
          'acf-split-pane__first',
          isFirstCollapsed ? 'acf-split-pane__first--collapsed' : '',
          firstPaneClassName ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={firstPaneStyle}
        aria-hidden={isFirstCollapsed || undefined}
        data-testid={`${testId}-first`}
      >
        {first}
      </div>

      <div
        ref={handleRef}
        role="separator"
        tabIndex={0}
        aria-label={resizerAriaLabel}
        aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
        aria-valuenow={ariaPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        title={doubleClickResetHint}
        data-testid={`${testId}-handle`}
        data-dragging={dragging ? 'true' : 'false'}
        className={handleClassName}
        onPointerDown={handlePointerDown}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      >
        <span className="acf-split-handle__grip" aria-hidden="true" />
        {collapsible !== 'none' && (
          <button
            type="button"
            className="acf-split-handle__collapse"
            aria-label={collapseActionLabel}
            aria-expanded={!collapsed}
            title={collapseActionLabel}
            data-testid={`${testId}-collapse`}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={handleToggleCollapse}
          >
            {renderCollapseIcon()}
          </button>
        )}
      </div>

      <div
        className={[
          'acf-split-pane__second',
          isSecondCollapsed ? 'acf-split-pane__second--collapsed' : '',
          secondPaneClassName ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={secondPaneStyle}
        aria-hidden={isSecondCollapsed || undefined}
        data-testid={`${testId}-second`}
      >
        {second}
      </div>
    </div>
  );
}

export default SplitPaneContainer;
