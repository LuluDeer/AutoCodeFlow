import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';

export type ResizeOrientation = 'vertical' | 'horizontal';

export interface ResizableHandleProps {
  /**
   * Separator orientation following WAI-ARIA `role="separator"`:
   * - `'vertical'` (default): vertical bar between left/right panes, dragged along X axis.
   * - `'horizontal'`: horizontal bar between top/bottom panes, dragged along Y axis.
   */
  orientation?: ResizeOrientation;
  /** Called with incremental pixel delta while dragging or nudging with keyboard arrows. */
  onResize: (deltaPx: number) => void;
  /** Called when a drag gesture begins. */
  onResizeStart?: () => void;
  /** Called when a drag gesture finishes. */
  onResizeEnd?: () => void;
  /** Called on double-click or Home key to restore default pane size. */
  onReset?: () => void;
  /** Keyboard nudge step in pixels (default: 12). */
  step?: number;
  /** Keyboard Shift+Arrow nudge step in pixels (default: 48). */
  largeStep?: number;
  /** Disables drag, double-click reset, and keyboard interaction. */
  disabled?: boolean;
  /** Accessible label announced by screen readers. */
  ariaLabel?: string;
  /** Current controlled pane size for ARIA value semantics. */
  ariaValueNow?: number;
  /** Minimum pane size for ARIA value semantics. */
  ariaValueMin?: number;
  /** Maximum pane size for ARIA value semantics. */
  ariaValueMax?: number;
  /** ID of the primary pane controlled by this handle. */
  ariaControls?: string;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

export function ResizableHandle({
  orientation = 'vertical',
  onResize,
  onResizeStart,
  onResizeEnd,
  onReset,
  step = 12,
  largeStep = 48,
  disabled = false,
  ariaLabel = 'Resize panel',
  ariaValueNow,
  ariaValueMin,
  ariaValueMax,
  ariaControls,
  className,
  style,
  testId,
}: ResizableHandleProps) {
  const [isDragging, setIsDragging] = useState(false);

  const onResizeRef = useRef(onResize);
  const onResizeEndRef = useRef(onResizeEnd);
  onResizeRef.current = onResize;
  onResizeEndRef.current = onResizeEnd;

  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const handleMouseDown = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (disabled || event.button !== 0) return;

      event.preventDefault();
      let lastPos = orientation === 'vertical' ? event.clientX : event.clientY;
      let pendingDelta = 0;
      let frameId: number | null = null;
      setIsDragging(true);
      onResizeStart?.();

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = orientation === 'vertical' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const cancelPendingFrame = () => {
        if (frameId !== null) {
          cancelAnimationFrame(frameId);
          frameId = null;
        }
      };

      const flushPendingResize = () => {
        if (pendingDelta === 0) return;
        const delta = pendingDelta;
        pendingDelta = 0;
        onResizeRef.current(delta);
      };

      const schedulePendingResize = () => {
        if (frameId !== null) return;
        frameId = requestAnimationFrame(() => {
          frameId = null;
          flushPendingResize();
        });
      };

      const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
        const currentPos = orientation === 'vertical' ? moveEvent.clientX : moveEvent.clientY;
        const delta = currentPos - lastPos;
        if (delta === 0) return;
        lastPos = currentPos;
        // 同一帧内的多次 mousemove 合并成一次 onResize，避免每像素触发顶层 setState。
        pendingDelta += delta;
        schedulePendingResize();
      };

      const finishDrag = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', finishDrag);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        cleanupDragRef.current = null;
        cancelPendingFrame();
        // 先同步提交本帧尚未落下的位移，再通知拖动结束，保证最终宽度不丢。
        flushPendingResize();
        setIsDragging(false);
        onResizeEndRef.current?.();
      };

      cleanupDragRef.current = () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', finishDrag);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        cancelPendingFrame();
        pendingDelta = 0;
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', finishDrag);
    },
    [disabled, onResizeStart, orientation],
  );

  const handleDoubleClick = useCallback(() => {
    if (disabled) return;
    onReset?.();
  }, [disabled, onReset]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;

      const deltaMagnitude = event.shiftKey ? largeStep : step;

      if (orientation === 'vertical') {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          onResize(-deltaMagnitude);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          onResize(deltaMagnitude);
          return;
        }
      } else {
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          onResize(-deltaMagnitude);
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          onResize(deltaMagnitude);
          return;
        }
      }

      if (event.key === 'Home' && onReset) {
        event.preventDefault();
        onReset();
      }
    },
    [disabled, largeStep, onReset, onResize, orientation, step],
  );

  return (
    <div
      role="separator"
      tabIndex={disabled ? -1 : 0}
      aria-orientation={orientation}
      aria-label={ariaLabel}
      aria-valuenow={ariaValueNow}
      aria-valuemin={ariaValueMin}
      aria-valuemax={ariaValueMax}
      aria-controls={ariaControls}
      aria-disabled={disabled || undefined}
      data-orientation={orientation}
      data-dragging={isDragging ? 'true' : undefined}
      data-testid={testId}
      className={joinClasses('wb-resize-handle', className)}
      style={style}
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
    >
      <span aria-hidden="true" className="wb-resize-handle-track" />
    </div>
  );
}
