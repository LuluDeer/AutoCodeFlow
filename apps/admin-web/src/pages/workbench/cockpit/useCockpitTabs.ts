import { useEffect, useState } from 'react';

/**
 * D1：驾驶舱「横向 tab」断点必须含 1024px。
 *
 * 不能复用 useListTableNarrow()（max-width:1023px）：1024 恰好落空，真浏览器
 * 验收（R11-2）在 1024×768 实测仍是左导航。本 hook 只服务驾驶舱导航形态，
 * 不改共享列表断点，1440 仍走左导航、≤768 由 useIsMobile 接管 Select。
 */
export const COCKPIT_TABS_MAX_WIDTH = 1024;
export const COCKPIT_TABS_QUERY = `(max-width: ${COCKPIT_TABS_MAX_WIDTH}px)`;

function readTabs(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

export function useCockpitTabs(): boolean {
  const [tabs, setTabs] = useState(() => readTabs(COCKPIT_TABS_QUERY));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(COCKPIT_TABS_QUERY);
    setTabs(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setTabs(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);

  return tabs;
}
