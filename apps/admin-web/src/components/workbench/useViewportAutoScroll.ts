/**
 * Smooth streaming auto-scroll hook for workbench chat & timeline viewports (inspired by R8 #4).
 *
 * Key ergonomics:
 * - Immediately disengages stick-to-bottom on the VERY FIRST upward wheel (`deltaY < 0`)
 *   or upward viewport touch drag (finger dragging downward), updating a synchronous ref
 *   before React re-renders so active token streams / ResizeObserver callbacks never fight
 *   the user's scroll.
 * - Top-anchor while reading history: once unpinned, the topmost visible position is kept
 *   fixed as new tokens arrive; streamed growth at the bottom never drags the reader back.
 * - Re-engages automatically when the user scrolls back within `bottomThresholdPx`
 *   (default 32px) of the bottom or invokes `scrollToBottom()`.
 * - Tracks `unreadCount` for content updates received while unpinned, resetting on re-pin
 *   or session change (`resetKey`).
 * - Optional session scroll memory: on WorkbenchCenter surfaces (`data-workbench-scroll-memory`),
 *   an unpinned position is kept per session in bounded, exception-safe sessionStorage and
 *   restored when returning to that session. Switching to a fresh session never inherits the
 *   previous position; archive/switch races are fenced by the current reset key and an epoch.
 * - Respects `prefers-reduced-motion` for programmatic `scrollToBottom()`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
const RESTORE_RETRY_MS = 32;
const RESTORE_MAX_ATTEMPTS = 12;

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

// ── Session scroll memory (bounded, exception-safe sessionStorage) ─────────────

export const SESSION_SCROLL_MEMORY_KEY = 'acf.workbench.sessionScroll.v1';
export const MAX_SESSION_SCROLL_ENTRIES = 64;
export const MAX_SESSION_SCROLL_ID_LENGTH = 200;
const MAX_SCROLL_TOP_VALUE = 10_000_000;

export interface SessionScrollSnapshot {
  /** Last observed top offset while the reader was away from the bottom edge. */
  top: number;
  /** True when the reader was following the tail (no restore needed on return). */
  atBottom: boolean;
  updatedAt: number;
}

type SessionScrollMap = Record<string, SessionScrollSnapshot>;

function getSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage ?? null;
  } catch {
    // Private mode / blocked storage / getter throwing must never break scrolling.
    return null;
  }
}

function sanitizeSessionId(sessionId: unknown): string | null {
  if (typeof sessionId !== 'string') return null;
  const trimmed = sessionId.trim();
  if (!trimmed || trimmed.length > MAX_SESSION_SCROLL_ID_LENGTH) return null;
  return trimmed;
}

function sanitizeSnapshot(raw: unknown): SessionScrollSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const top = typeof record.top === 'number' ? record.top : Number(record.top);
  if (!Number.isFinite(top) || top < 0) return null;
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : 0;
  return {
    top: Math.min(top, MAX_SCROLL_TOP_VALUE),
    atBottom: record.atBottom === true,
    updatedAt,
  };
}

function readSessionScrollMap(storage: Storage | null): SessionScrollMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(SESSION_SCROLL_MEMORY_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: SessionScrollMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const id = sanitizeSessionId(key);
      const snapshot = sanitizeSnapshot(value);
      if (id && snapshot) out[id] = snapshot;
    }
    return out;
  } catch {
    return {};
  }
}

function writeSessionScrollMap(map: SessionScrollMap, storage: Storage | null): void {
  if (!storage) return;
  try {
    storage.setItem(SESSION_SCROLL_MEMORY_KEY, JSON.stringify(map));
  } catch {
    // Quota exceeded / disabled storage: silently skip persistence.
  }
}

/** Keep only the most recently updated `maxEntries` snapshots (pure, exported for tests). */
export function pruneSessionScrollEntries(
  map: SessionScrollMap,
  maxEntries = MAX_SESSION_SCROLL_ENTRIES,
): SessionScrollMap {
  const entries = Object.entries(map).filter(([, value]) => sanitizeSnapshot(value) !== null);
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const limit = Math.max(0, Math.floor(Number.isFinite(maxEntries) ? maxEntries : MAX_SESSION_SCROLL_ENTRIES));
  return Object.fromEntries(entries.slice(0, limit));
}

export function readSessionScrollSnapshot(
  sessionId: string | null | undefined,
): SessionScrollSnapshot | null {
  const id = sanitizeSessionId(sessionId);
  if (!id) return null;
  return readSessionScrollMap(getSessionStorage())[id] ?? null;
}

export function writeSessionScrollSnapshot(
  sessionId: string | null | undefined,
  snapshot: SessionScrollSnapshot,
): void {
  const id = sanitizeSessionId(sessionId);
  if (!id) return;
  const clean = sanitizeSnapshot(snapshot);
  if (!clean) return;
  const storage = getSessionStorage();
  if (!storage) return;
  const map = readSessionScrollMap(storage);
  map[id] = clean;
  writeSessionScrollMap(pruneSessionScrollEntries(map), storage);
}

export function removeSessionScrollSnapshot(sessionId: string | null | undefined): void {
  const id = sanitizeSessionId(sessionId);
  if (!id) return;
  const storage = getSessionStorage();
  if (!storage) return;
  const map = readSessionScrollMap(storage);
  if (!(id in map)) return;
  delete map[id];
  writeSessionScrollMap(map, storage);
}

/** Test / explicit reset helper: clears all remembered workbench positions. */
export function clearSessionScrollMemory(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(SESSION_SCROLL_MEMORY_KEY);
  } catch {
    // Ignore storage failures.
  }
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
  /**
   * Session scroll memory toggle.
   * - `'auto'` (default): enabled only inside a `[data-workbench-scroll-memory="true"]` surface.
   * - `true`: always remember per `resetKey` (useful for focused harnesses).
   * - `false`: never read/write sessionStorage.
   */
  scrollMemory?: boolean | 'auto';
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

function scrollMemorySurfaceEnabled(node: HTMLElement | null): boolean {
  if (!node || typeof node.closest !== 'function') return false;
  try {
    return node.closest('[data-workbench-scroll-memory="true"]') !== null;
  } catch {
    return false;
  }
}

export function useViewportAutoScroll(
  options: UseViewportAutoScrollOptions = {},
): UseViewportAutoScrollResult { // ALLOW: Wave 59 顶锚滚控与按会话滚位记忆需共用锚点/门闩状态，拆分另立重构任务
  const {
    bottomThresholdPx = DEFAULT_BOTTOM_THRESHOLD_PX,
    contentKey,
    resetKey = null,
    initialPinned = true,
    touchDisengagePx = DEFAULT_TOUCH_DISENGAGE_PX,
    scrollMemory = 'auto',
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
  const prevResetKeyRef = useRef<string | number | null | undefined>(undefined);
  const hasRunResetRef = useRef<boolean>(false);

  // Top-anchor while reading history.
  const anchorTopRef = useRef<number | null>(null);

  // Session scroll memory plumbing.
  const resetKeyRef = useRef<string | number | null>(resetKey);
  resetKeyRef.current = resetKey;
  const scrollMemoryEnabledRef = useRef<boolean>(scrollMemory === true);
  const restoreTimerRef = useRef<number | null>(null);
  const restoreTargetRef = useRef<number | null>(null);
  const restoreEpochRef = useRef<number>(0);
  const restorePendingRef = useRef<boolean>(false);

  const clearSmoothTimer = useCallback(() => {
    if (smoothTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(smoothTimerRef.current);
      smoothTimerRef.current = null;
    }
  }, []);

  const clearPendingRestore = useCallback(() => {
    restoreEpochRef.current += 1;
    restorePendingRef.current = false;
    restoreTargetRef.current = null;
    if (restoreTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
  }, []);

  const setPinnedSync = useCallback((next: boolean) => {
    isPinnedRef.current = next;
    setIsPinned((prev) => (prev === next ? prev : next));
    if (next) {
      setUnreadCount((prev) => (prev === 0 ? prev : 0));
    }
  }, []);

  const persistCurrentScroll = useCallback((node: HTMLElement | null) => {
    if (!node || !scrollMemoryEnabledRef.current) return;
    const key = resetKeyRef.current;
    if (key === null || key === undefined) return;
    const sessionId = String(key);
    if (!sessionId) return;
    if (isWithinBottomThreshold(node, bottomThresholdPx)) {
      removeSessionScrollSnapshot(sessionId);
      return;
    }
    if (!isPinnedRef.current) {
      writeSessionScrollSnapshot(sessionId, {
        top: node.scrollTop,
        atBottom: false,
        updatedAt: Date.now(),
      });
    }
  }, [bottomThresholdPx]);

  const unpin = useCallback(() => {
    clearSmoothTimer();
    clearPendingRestore();
    programmaticScrollRef.current = false;
    const node = containerRef.current;
    if (node) {
      prevScrollTopRef.current = node.scrollTop;
      anchorTopRef.current = node.scrollTop;
    }
    setPinnedSync(false);
  }, [clearPendingRestore, clearSmoothTimer, setPinnedSync]);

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

  /** Top-anchor guard: only pull back when something dragged the viewport toward the tail. */
  const keepTopAnchor = useCallback((node: HTMLElement) => {
    const anchor = anchorTopRef.current;
    if (anchor === null || restorePendingRef.current) return;
    const maxScroll = Math.max(0, node.scrollHeight - node.clientHeight);
    const target = Math.min(anchor, maxScroll);
    if (node.scrollTop <= target + 0.5) return;
    const previousProgrammatic = programmaticScrollRef.current;
    programmaticScrollRef.current = true;
    node.scrollTop = target;
    prevScrollTopRef.current = node.scrollTop;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        programmaticScrollRef.current = previousProgrammatic;
      });
    } else {
      programmaticScrollRef.current = previousProgrammatic;
    }
  }, []);

  const scrollToBottom = useCallback(
    (scrollOptions?: { behavior?: ScrollBehavior }) => {
      clearSmoothTimer();
      clearPendingRestore();
      setPinnedSync(true);
      anchorTopRef.current = null;

      const key = resetKeyRef.current;
      if (scrollMemoryEnabledRef.current && key !== null && key !== undefined) {
        removeSessionScrollSnapshot(String(key));
      }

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
    [clearPendingRestore, clearSmoothTimer, setPinnedSync],
  );

  // Reset state (and restore remembered position) when switching sessions / threads.
  useLayoutEffect(() => {
    const isInitialMount = !hasRunResetRef.current;
    hasRunResetRef.current = true;
    if (!isInitialMount && prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    prevContentKeyRef.current = contentKey;
    clearSmoothTimer();
    clearPendingRestore();
    programmaticScrollRef.current = false;
    touchAnchorYRef.current = null;
    anchorTopRef.current = null;
    setUnreadCount(0);

    const node = containerRef.current;
    const saved = scrollMemoryEnabledRef.current ? readSessionScrollSnapshot(resetKey == null ? null : String(resetKey)) : null;
    const shouldRestore = Boolean(saved && !saved.atBottom && saved.top > 0);

    isPinnedRef.current = shouldRestore ? false : initialPinned;
    setIsPinned(shouldRestore ? false : initialPinned);

    // On first mount the ref callback already positioned the viewport for `initialPinned`;
    // avoid marking that as a programmatic scroll (it can block an early user scroll).
    if (isInitialMount && !shouldRestore) return;

    if (!node) return;

    if (!shouldRestore) {
      if (initialPinned) {
        programmaticScrollRef.current = true;
        node.scrollTop = node.scrollHeight;
        prevScrollTopRef.current = node.scrollTop;
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            programmaticScrollRef.current = false;
          });
        } else {
          programmaticScrollRef.current = false;
        }
      }
      return;
    }

    const target = saved!.top;
    anchorTopRef.current = target;
    restoreTargetRef.current = target;
    restorePendingRef.current = true;
    const epoch = restoreEpochRef.current + 1;
    restoreEpochRef.current = epoch;

    const applyRestore = (attempt: number): void => {
      if (restoreEpochRef.current !== epoch) return;
      const current = containerRef.current;
      if (!current) {
        restorePendingRef.current = false;
        return;
      }
      const maxScroll = Math.max(0, current.scrollHeight - current.clientHeight);
      if (maxScroll <= 0 && attempt < RESTORE_MAX_ATTEMPTS) {
        // Content may not be laid out yet right after a session switch; retry briefly.
        if (typeof window !== 'undefined') {
          restoreTimerRef.current = window.setTimeout(() => {
            restoreTimerRef.current = null;
            applyRestore(attempt + 1);
          }, RESTORE_RETRY_MS);
          return;
        }
      }
      const clamped = Math.min(Math.max(0, target), maxScroll);
      programmaticScrollRef.current = true;
      current.scrollTop = clamped;
      prevScrollTopRef.current = current.scrollTop;
      anchorTopRef.current = current.scrollTop;
      restoreTargetRef.current = null;
      restorePendingRef.current = false;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
        });
      } else {
        programmaticScrollRef.current = false;
      }
    };

    applyRestore(0);
  }, [resetKey, contentKey, initialPinned, clearSmoothTimer, clearPendingRestore]);

  // React to streaming content updates: stay pinned (or keep top-anchor while reading history).
  useEffect(() => {
    if (prevContentKeyRef.current === contentKey) return;
    prevContentKeyRef.current = contentKey;

    if (restorePendingRef.current) return;

    if (isPinnedRef.current) {
      const node = containerRef.current;
      if (node) {
        pinImmediately(node);
      }
    } else {
      const node = containerRef.current;
      if (node) {
        keepTopAnchor(node);
      }
      setUnreadCount((count) => count + 1);
    }
  }, [contentKey, keepTopAnchor, pinImmediately]);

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

  // While unpinned, keep the top-anchor stable if layout above the viewport grows.
  useEffect(() => {
    if (!containerNode || isPinned || typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (!isPinnedRef.current && !restorePendingRef.current) {
        keepTopAnchor(containerNode);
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
  }, [containerNode, isPinned, keepTopAnchor]);

  useEffect(() => () => {
    clearSmoothTimer();
    clearPendingRestore();
  }, [clearSmoothTimer, clearPendingRestore]);

  // Best-effort persistence when the page is hidden / closed.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handlePageHide = () => {
      persistCurrentScroll(containerRef.current);
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [persistCurrentScroll]);

  const refCallback = useCallback<RefCallback<HTMLElement>>((node) => {
    containerRef.current = node;
    setContainerNode(node);
    if (scrollMemory === 'auto') {
      scrollMemoryEnabledRef.current = scrollMemorySurfaceEnabled(node);
    } else {
      scrollMemoryEnabledRef.current = scrollMemory;
    }
    if (node) {
      prevScrollTopRef.current = node.scrollTop;
      if (isPinnedRef.current) {
        node.scrollTop = node.scrollHeight;
        prevScrollTopRef.current = node.scrollTop;
      }
    }
  }, [scrollMemory]);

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
      if (restorePendingRef.current) return;
      const prevTop = prevScrollTopRef.current;
      const nextTop = el.scrollTop;
      const deltaTop = nextTop - prevTop;
      prevScrollTopRef.current = nextTop;

      const nearBottom = isWithinBottomThreshold(el, bottomThresholdPx);

      if (!programmaticScrollRef.current && !isPinnedRef.current) {
        anchorTopRef.current = nextTop;
      }

      // Persist the last user-facing position under the *current* session key only.
      if (scrollMemoryEnabledRef.current) {
        const key = resetKeyRef.current;
        if (key !== null && key !== undefined) {
          const sessionId = String(key);
          if (sessionId) {
            if (nearBottom) {
              removeSessionScrollSnapshot(sessionId);
            } else if (!isPinnedRef.current) {
              writeSessionScrollSnapshot(sessionId, {
                top: nextTop,
                atBottom: false,
                updatedAt: Date.now(),
              });
            }
          }
        }
      }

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
