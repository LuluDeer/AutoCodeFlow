/**
 * Smooth streaming auto-scroll hook for workbench chat & timeline viewports (inspired by R8 #4).
 *
 * Key ergonomics:
 * - Immediately disengages stick-to-bottom on the VERY FIRST upward wheel (`deltaY < 0`)
 *   or upward viewport touch drag (finger dragging downward), updating a synchronous ref
 *   before React re-renders so active token streams / ResizeObserver callbacks never fight
 *   the user's scroll.
 * - Re-engages automatically when the user scrolls back within `bottomThresholdPx`
 *   (default 32px) of the bottom or invokes `scrollToBottom()`.
 * - Tracks `unreadCount` for content updates received while unpinned, resetting on re-pin
 *   or session change (`resetKey`).
 * - Respects `prefers-reduced-motion` for programmatic `scrollToBottom()`.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefCallback,
  type TouchEvent as ReactTouchEvent,
  type UIEvent as ReactUIEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

export const DEFAULT_BOTTOM_THRESHOLD_PX = 32;
export const DEFAULT_TOUCH_DISENGAGE_PX = 4;
const SMOOTH_SCROLL_SETTLE_MS = 450;

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

/** Compute remaining scrollable distance below the current viewport bottom. */
export function computeDistanceFromBottom(el: ScrollMetrics): number {
  return Math.max(0, el.scrollHeight - (el.scrollTop + el.clientHeight));
}

/** True when the scroll container is within `thresholdPx` of its bottom edge. */
export function isWithinBottomThreshold(
  el: ScrollMetrics,
  thresholdPx = DEFAULT_BOTTOM_THRESHOLD_PX,
): boolean {
  const safeThreshold = Math.max(0, Number.isFinite(thresholdPx) ? thresholdPx : DEFAULT_BOTTOM_THRESHOLD_PX);
  return computeDistanceFromBottom(el) <= safeThreshold;
}

export interface UseViewportAutoScrollOptions {
  /** Pixel tolerance from bottom edge to auto-re-engage pinning (default: 32). */
  bottomThresholdPx?: number;
  /**
   * Reactive signature representing streaming content changes (e.g. step count + live draft length).
   * When changed while pinned, scrolls to bottom; when changed while unpinned, increments `unreadCount`.
   */
  contentKey?: string | number;
  /** Session or thread identity; changing it resets `isPinned` to `initialPinned` and clears `unreadCount`. */
  resetKey?: string | number | null;
  /** Initial pinned state (default: true). */
  initialPinned?: boolean;
  /** Minimum downward finger drag in px to treat touch gesture as upward viewport scroll (default: 4). */
  touchDisengagePx?: number;
}

export interface ViewportAutoScrollContainerProps {
  ref: RefCallback<HTMLElement>;
  onWheel: (event: ReactWheelEvent<HTMLElement>) => void;
  onTouchStart: (event: ReactTouchEvent<HTMLElement>) => void;
  onTouchMove: (event: ReactTouchEvent<HTMLElement>) => void;
  onTouchEnd: () => void;
  onScroll: (event: ReactUIEvent<HTMLElement>) => void;
}

export interface UseViewportAutoScrollResult {
  /** Whether the viewport is currently pinned to the bottom edge. */
  isPinned: boolean;
  /** Number of content updates observed while unpinned. */
  unreadCount: number;
  /** Re-engage stick-to-bottom lock, reset unreadCount, and scroll to bottom. */
  scrollToBottom: (options?: { behavior?: ScrollBehavior }) => void;
  /** Programmatically disengage stick-to-bottom (e.g. when jumping to a step or expanding details). */
  unpin: () => void;
  /** Event handlers and ref callback to spread onto the scrollable container. */
  containerProps: ViewportAutoScrollContainerProps;
}

function extractTouchClientY(event: ReactTouchEvent<HTMLElement>): number | null {
  const firstTouch = event.touches?.[0] ?? event.changedTouches?.[0];
  if (!firstTouch || typeof firstTouch.clientY !== 'number' || !Number.isFinite(firstTouch.clientY)) {
    return null;
  }
  return firstTouch.clientY;
}

export function useViewportAutoScroll(
  options: UseViewportAutoScrollOptions = {},
): UseViewportAutoScrollResult {
  const {
    bottomThresholdPx = DEFAULT_BOTTOM_THRESHOLD_PX,
    contentKey,
    resetKey = null,
    initialPinned = true,
    touchDisengagePx = DEFAULT_TOUCH_DISENGAGE_PX,
  } = options;

  const [isPinned, setIsPinned] = useState<boolean>(initialPinned);
  const [unreadCount, setUnreadCount] = useState<number>(0);

  const containerRef = useRef<HTMLElement | null>(null);
  const [containerNode, setContainerNode] = useState<HTMLElement | null>(null);

  // Synchronous mirror so active streaming/ResizeObserver ticks never fight an in-flight disengage.
  const isPinnedRef = useRef<boolean>(initialPinned);
  const prevScrollTopRef = useRef<number>(0);
  const touchAnchorYRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef<boolean>(false);
  const smoothTimerRef = useRef<number | null>(null);
  const prevContentKeyRef = useRef<string | number | undefined>(contentKey);
  const prevResetKeyRef = useRef<string | number | null>(resetKey);

  const clearSmoothTimer = useCallback(() => {
    if (smoothTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(smoothTimerRef.current);
      smoothTimerRef.current = null;
    }
  }, []);

  const setPinnedSync = useCallback((next: boolean) => {
    isPinnedRef.current = next;
    setIsPinned((prev) => (prev === next ? prev : next));
    if (next) {
      setUnreadCount((prev) => (prev === 0 ? prev : 0));
    }
  }, []);

  const unpin = useCallback(() => {
    clearSmoothTimer();
    programmaticScrollRef.current = false;
    const node = containerRef.current;
    if (node) {
      prevScrollTopRef.current = node.scrollTop;
    }
    setPinnedSync(false);
  }, [clearSmoothTimer, setPinnedSync]);

  const pinImmediately = useCallback((node: HTMLElement) => {
    if (!isPinnedRef.current || programmaticScrollRef.current) return;
    programmaticScrollRef.current = true;
    node.scrollTop = node.scrollHeight;
    prevScrollTopRef.current = node.scrollTop;
    // Release programmatic guard on next microtask/frame so subsequent user scrolls are honored.
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    } else {
      programmaticScrollRef.current = false;
    }
  }, []);

  const scrollToBottom = useCallback(
    (scrollOptions?: { behavior?: ScrollBehavior }) => {
      clearSmoothTimer();
      setPinnedSync(true);

      const node = containerRef.current;
      if (!node) return;

      const desiredBehavior: ScrollBehavior =
        scrollOptions?.behavior ?? (prefersReducedMotion() ? 'auto' : 'smooth');

      programmaticScrollRef.current = true;

      if (desiredBehavior === 'smooth' && typeof node.scrollTo === 'function') {
        node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
        if (typeof window !== 'undefined') {
          smoothTimerRef.current = window.setTimeout(() => {
            smoothTimerRef.current = null;
            programmaticScrollRef.current = false;
            const current = containerRef.current;
            if (current && isPinnedRef.current) {
              current.scrollTop = current.scrollHeight;
              prevScrollTopRef.current = current.scrollTop;
            }
          }, SMOOTH_SCROLL_SETTLE_MS);
        } else {
          programmaticScrollRef.current = false;
        }
      } else {
        node.scrollTop = node.scrollHeight;
        prevScrollTopRef.current = node.scrollTop;
        programmaticScrollRef.current = false;
      }
    },
    [clearSmoothTimer, setPinnedSync],
  );

  // Reset state when switching sessions / threads.
  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    prevContentKeyRef.current = contentKey;
    clearSmoothTimer();
    programmaticScrollRef.current = false;
    touchAnchorYRef.current = null;
    isPinnedRef.current = initialPinned;
    setIsPinned(initialPinned);
    setUnreadCount(0);
    const node = containerRef.current;
    if (node && initialPinned) {
      node.scrollTop = node.scrollHeight;
      prevScrollTopRef.current = node.scrollTop;
    }
  }, [resetKey, contentKey, initialPinned, clearSmoothTimer]);

  // React to streaming content updates: stay pinned or accumulate unreadCount.
  useEffect(() => {
    if (prevContentKeyRef.current === contentKey) return;
    prevContentKeyRef.current = contentKey;

    if (isPinnedRef.current) {
      const node = containerRef.current;
      if (node) {
        pinImmediately(node);
      }
    } else {
      setUnreadCount((count) => count + 1);
    }
  }, [contentKey, pinImmediately]);

  // Observe layout growth inside the scroll container while pinned so wrapped tokens stay in view.
  useEffect(() => {
    if (!containerNode || !isPinned || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (isPinnedRef.current && !programmaticScrollRef.current) {
        pinImmediately(containerNode);
      }
    });
    observer.observe(containerNode);
    const firstChild = containerNode.firstElementChild;
    if (firstChild) {
      observer.observe(firstChild);
    }
    return () => {
      observer.disconnect();
    };
  }, [containerNode, isPinned, pinImmediately]);

  useEffect(() => () => {
    clearSmoothTimer();
  }, [clearSmoothTimer]);

  const refCallback = useCallback<RefCallback<HTMLElement>>((node) => {
    containerRef.current = node;
    setContainerNode(node);
    if (node) {
      prevScrollTopRef.current = node.scrollTop;
      if (isPinnedRef.current) {
        node.scrollTop = node.scrollHeight;
        prevScrollTopRef.current = node.scrollTop;
      }
    }
  }, []);

  const handleWheel = useCallback(
    (event: ReactWheelEvent<HTMLElement>) => {
      if (event.deltaY < 0) {
        // First upward wheel tick wins immediately — zero scroll fighting.
        unpin();
        return;
      }
      if (
        !isPinnedRef.current &&
        event.deltaY > 0 &&
        isWithinBottomThreshold(event.currentTarget, bottomThresholdPx)
      ) {
        clearSmoothTimer();
        programmaticScrollRef.current = false;
        setPinnedSync(true);
      }
    },
    [bottomThresholdPx, clearSmoothTimer, setPinnedSync, unpin],
  );

  const handleTouchStart = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    touchAnchorYRef.current = extractTouchClientY(event);
  }, []);

  const handleTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const currentY = extractTouchClientY(event);
      if (currentY === null) return;

      const anchorY = touchAnchorYRef.current;
      if (anchorY === null) {
        touchAnchorYRef.current = currentY;
        return;
      }

      // Pulling the finger downward scrolls the viewport upward toward earlier messages.
      const fingerDeltaY = currentY - anchorY;
      if (fingerDeltaY >= touchDisengagePx) {
        unpin();
        touchAnchorYRef.current = currentY;
      } else if (currentY < anchorY) {
        // Ratchet anchor upward if finger moves toward bottom so any subsequent reversal triggers immediately.
        touchAnchorYRef.current = currentY;
      }
    },
    [touchDisengagePx, unpin],
  );

  const handleTouchEnd = useCallback(() => {
    touchAnchorYRef.current = null;
  }, []);

  const handleScroll = useCallback(
    (event: ReactUIEvent<HTMLElement>) => {
      const el = event.currentTarget;
      const prevTop = prevScrollTopRef.current;
      const nextTop = el.scrollTop;
      const deltaTop = nextTop - prevTop;
      prevScrollTopRef.current = nextTop;

      const nearBottom = isWithinBottomThreshold(el, bottomThresholdPx);

      if (programmaticScrollRef.current) {
        if (nearBottom) {
          clearSmoothTimer();
          programmaticScrollRef.current = false;
        } else if (deltaTop <= 0) {
          // User interrupted smooth scroll upward (or scroll did not advance downward): disengage immediately.
          unpin();
        }
        return;
      }

      if (isPinnedRef.current) {
        // User scrolled away from the bottom via scrollbar drag, keyboard, or jump outside threshold.
        if (!nearBottom) {
          unpin();
        }
        return;
      }

      // Unpinned: only re-engage when moving downward (or reaching bottom) within threshold,
      // preventing an upward scroll tick still inside `bottomThresholdPx` from immediately re-pinning.
      if (deltaTop > 0 && nearBottom) {
        setPinnedSync(true);
      }
    },
    [bottomThresholdPx, clearSmoothTimer, setPinnedSync, unpin],
  );

  const containerProps = useMemo<ViewportAutoScrollContainerProps>(
    () => ({
      ref: refCallback,
      onWheel: handleWheel,
      onTouchStart: handleTouchStart,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
      onScroll: handleScroll,
    }),
    [refCallback, handleWheel, handleTouchStart, handleTouchMove, handleTouchEnd, handleScroll],
  );

  return {
    isPinned,
    unreadCount,
    scrollToBottom,
    unpin,
    containerProps,
  };
}

export default useViewportAutoScroll;
