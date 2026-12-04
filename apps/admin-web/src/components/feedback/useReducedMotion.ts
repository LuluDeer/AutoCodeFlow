import { useEffect, useState } from 'react';

/**
 * SSR/jsdom-safe `prefers-reduced-motion` hook.
 *
 * Returns `false` when `window.matchMedia` is unavailable (server render,
 * jsdom without a polyfill), so markup stays deterministic and hydration is
 * stable. Components use the result to drop decorative animation; CSS keeps a
 * matching `@media (prefers-reduced-motion: reduce)` fallback.
 */
const QUERY = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  // Start from `false` on both server and client so hydration markup matches;
  // the effect below applies the real preference on the first commit.
  const [reduced, setReduced] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    let media: MediaQueryList;
    try {
      media = window.matchMedia(QUERY);
    } catch {
      return;
    }

    const sync = (matches: boolean) => setReduced(matches);
    sync(media.matches);

    if (typeof media.addEventListener === 'function') {
      const onChange = (event: MediaQueryListEvent) => sync(event.matches === true);
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    }

    // Legacy Safari / older jsdom shims.
    const legacy = media as MediaQueryList & {
      addListener?: (cb: (event: MediaQueryListEvent) => void) => void;
      removeListener?: (cb: (event: MediaQueryListEvent) => void) => void;
    };
    if (typeof legacy.addListener === 'function') {
      const onChange = (event: MediaQueryListEvent) => sync(event.matches === true);
      legacy.addListener(onChange);
      return () => legacy.removeListener?.(onChange);
    }

    return undefined;
  }, []);

  return reduced;
}

export default useReducedMotion;
