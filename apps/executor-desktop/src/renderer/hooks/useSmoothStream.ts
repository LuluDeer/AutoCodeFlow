/**
 * Smooth Token Frame Pacing Hook (`useSmoothStream`) & Pure Step Calculator.
 *
 * Inspired by R14 smooth streaming pacing: drains bursty SSE/IPC token chunks
 * smoothly at display refresh cadence via `requestAnimationFrame` with adaptive
 * backlog catch-up easing, while snapping instantaneously when:
 *  - `streaming === false` (final settled message), or
 *  - `prefers-reduced-motion: reduce` is active (when `respectReducedMotion !== false`), or
 *  - `requestAnimationFrame` is unavailable (SSR / headless test environment).
 *
 * Zero external dependencies (React only). Never splits UTF-16 surrogate pairs.
 */
import { useEffect, useRef, useState } from 'react';

export interface SmoothStreamStepOptions {
  /** Base characters revealed per 60Hz (~16.67ms) frame at low backlog (default: 3). */
  charsPerFrame?: number;
  /** Fraction of remaining backlog drained per 60Hz frame for burst catch-up (default: 0.18). */
  catchUpRatio?: number;
}

export interface UseSmoothStreamOptions extends SmoothStreamStepOptions {
  /** Whether the upstream response is actively streaming. Snaps immediately when `false`. */
  streaming: boolean;
  /** Honor OS `prefers-reduced-motion: reduce` by snapping immediately (default: `true`). */
  respectReducedMotion?: boolean;
}

export const DEFAULT_SMOOTH_STREAM_CHARS_PER_FRAME = 3;
export const DEFAULT_SMOOTH_STREAM_CATCH_UP_RATIO = 0.18;
export const NOMINAL_FRAME_MS = 1000 / 60;
const MAX_CLAMPED_DT_MS = 100;

/**
 * Pure frame-pacing step calculator.
 *
 * Given the currently displayed UTF-16 length `currentLen`, upstream `targetLen`,
 * and elapsed frame time `dtMs`, computes the next displayed length in
 * `[currentLen, targetLen]` (or snaps immediately to `targetLen` when `targetLen <= currentLen`).
 */
export function computeNextStreamStep(
  currentLen: number,
  targetLen: number,
  dtMs: number,
  options: SmoothStreamStepOptions = {},
): number {
  const safeTarget = Number.isFinite(targetLen) ? Math.max(0, Math.floor(targetLen)) : 0;
  const safeCurrent = Number.isFinite(currentLen) ? Math.max(0, Math.floor(currentLen)) : 0;

  if (safeTarget <= safeCurrent) {
    return safeTarget;
  }
  if (!Number.isFinite(dtMs) || dtMs <= 0) {
    return safeCurrent;
  }

  const backlog = safeTarget - safeCurrent;
  const baseChars = typeof options.charsPerFrame === 'number'
    && Number.isFinite(options.charsPerFrame)
    && options.charsPerFrame > 0
    ? options.charsPerFrame
    : DEFAULT_SMOOTH_STREAM_CHARS_PER_FRAME;
  const catchUpRatio = typeof options.catchUpRatio === 'number'
    && Number.isFinite(options.catchUpRatio)
    && options.catchUpRatio >= 0
    ? Math.min(1, options.catchUpRatio)
    : DEFAULT_SMOOTH_STREAM_CATCH_UP_RATIO;

  const clampedDt = Math.min(dtMs, MAX_CLAMPED_DT_MS);
  const frameScale = clampedDt / NOMINAL_FRAME_MS;

  // Blend steady low-backlog pacing with proportional ease-out catch-up so high-burst
  // SSE chunks (hundreds of chars arriving in one frame) drain fluidly without falling behind.
  const rawAdvance = (baseChars + backlog * catchUpRatio) * frameScale;
  const step = Math.max(1, Math.ceil(rawAdvance));

  return Math.min(safeTarget, safeCurrent + step);
}

/**
 * Prevents slicing in the middle of a UTF-16 surrogate pair (e.g. emoji or CJK Ext-B)
 * by nudging the cut index past the trailing low surrogate when needed.
 */
export function advanceGraphemeSafeBoundary(text: string, proposedIndex: number): number {
  if (proposedIndex <= 0) return 0;
  if (proposedIndex >= text.length) return text.length;
  const prevCode = text.charCodeAt(proposedIndex - 1);
  const nextCode = text.charCodeAt(proposedIndex);
  if (
    prevCode >= 0xd800 && prevCode <= 0xdbff
    && nextCode >= 0xdc00 && nextCode <= 0xdfff
  ) {
    return proposedIndex + 1;
  }
  return proposedIndex;
}

/** Reads the current OS `prefers-reduced-motion: reduce` setting safely (SSR-safe). */
export function prefersReducedMotionNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function subscribeReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  let mql: MediaQueryList;
  try {
    mql = window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return () => undefined;
  }
  onChange(mql.matches);
  const listener = (event: MediaQueryListEvent): void => {
    onChange(event.matches);
  };
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => {
      mql.removeEventListener('change', listener);
    };
  }
  return () => undefined;
}

function hasRafSupport(): boolean {
  return (
    typeof requestAnimationFrame === 'function'
    && typeof cancelAnimationFrame === 'function'
  );
}

/**
 * Smoothly paces a streaming text string across animation frames.
 *
 * - While `streaming === true` and motion is allowed, advances displayed text
 *   via `requestAnimationFrame` using `computeNextStreamStep`.
 * - Immediately snaps to full `targetText` when `streaming === false`, when
 *   `prefers-reduced-motion: reduce` is active (default), or when RAF is unavailable.
 * - Stops scheduling RAF frames immediately once caught up (zero idle overhead).
 */
export function useSmoothStream(
  targetText: string,
  options: UseSmoothStreamOptions,
): string {
  const safeTarget = typeof targetText === 'string' ? targetText : '';
  const streaming = Boolean(options.streaming);
  const respectReducedMotion = options.respectReducedMotion !== false;
  const charsPerFrame = options.charsPerFrame;
  const catchUpRatio = options.catchUpRatio;

  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    respectReducedMotion ? prefersReducedMotionNow() : false,
  );

  useEffect(() => {
    if (!respectReducedMotion) {
      setReducedMotion(false);
      return undefined;
    }
    return subscribeReducedMotion(setReducedMotion);
  }, [respectReducedMotion]);

  const shouldSnap = !streaming || (respectReducedMotion && reducedMotion) || !hasRafSupport();

  const [streamState, setStreamState] = useState<{ target: string; renderedLen: number }>(() => ({
    target: safeTarget,
    renderedLen: shouldSnap ? safeTarget.length : 0,
  }));

  const renderedLenRef = useRef<number>(streamState.renderedLen);
  const targetRef = useRef<string>(safeTarget);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const optsRef = useRef<SmoothStreamStepOptions>({ charsPerFrame, catchUpRatio });

  // Pure render-time derivation (zero ref reads/writes during render so React 19 StrictMode
  // double-rendering remains deterministic and never swallows buffer switches).
  let effectiveRenderedLen = streamState.renderedLen;
  if (shouldSnap) {
    effectiveRenderedLen = safeTarget.length;
  } else if (safeTarget.length < effectiveRenderedLen) {
    effectiveRenderedLen = safeTarget.length;
  } else if (
    streamState.target.length > 0
    && effectiveRenderedLen > 0
    && !safeTarget.startsWith(
      streamState.target.slice(0, Math.min(streamState.target.length, effectiveRenderedLen)),
    )
  ) {
    // Switched to an unrelated message buffer: snap cleanly instead of slicing with stale offset.
    effectiveRenderedLen = safeTarget.length;
  }

  useEffect(() => {
    optsRef.current = { charsPerFrame, catchUpRatio };
    targetRef.current = safeTarget;
    renderedLenRef.current = effectiveRenderedLen;

    const cancelPending = (): void => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
      lastFrameTsRef.current = null;
    };

    if (shouldSnap) {
      cancelPending();
      if (streamState.renderedLen !== safeTarget.length || streamState.target !== safeTarget) {
        setStreamState({ target: safeTarget, renderedLen: safeTarget.length });
      }
      return cancelPending;
    }

    if (effectiveRenderedLen !== streamState.renderedLen || streamState.target !== safeTarget) {
      setStreamState({ target: safeTarget, renderedLen: effectiveRenderedLen });
    }

    if (effectiveRenderedLen >= safeTarget.length) {
      cancelPending();
      return cancelPending;
    }

    if (rafIdRef.current !== null) {
      return undefined;
    }

    const tick = (timestamp: number): void => {
      rafIdRef.current = null;
      const latestTarget = targetRef.current;
      const current = renderedLenRef.current;

      if (current >= latestTarget.length) {
        lastFrameTsRef.current = null;
        return;
      }

      const dtMs = lastFrameTsRef.current === null
        ? NOMINAL_FRAME_MS
        : Math.max(1, timestamp - lastFrameTsRef.current);
      lastFrameTsRef.current = timestamp;

      const rawNext = computeNextStreamStep(
        current,
        latestTarget.length,
        dtMs,
        optsRef.current,
      );
      const safeNext = advanceGraphemeSafeBoundary(latestTarget, rawNext);

      if (safeNext !== current) {
        renderedLenRef.current = safeNext;
        setStreamState({ target: latestTarget, renderedLen: safeNext });
      }

      if (safeNext < latestTarget.length) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        lastFrameTsRef.current = null;
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);

    return undefined;
  }, [
    shouldSnap,
    safeTarget,
    effectiveRenderedLen,
    streamState.renderedLen,
    streamState.target,
    charsPerFrame,
    catchUpRatio,
  ]);

  // Always cancel any pending animation frame on unmount.
  useEffect(() => () => {
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    lastFrameTsRef.current = null;
  }, []);

  if (shouldSnap || effectiveRenderedLen >= safeTarget.length) {
    return safeTarget;
  }
  return safeTarget.slice(0, advanceGraphemeSafeBoundary(safeTarget, effectiveRenderedLen));
}

export default useSmoothStream;
