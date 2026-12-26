import { useState } from 'react';

/**
 * Latch hook for lazy-loaded overlays (Modals / Drawers).
 *
 * Stays `false` until the first time `open` becomes `true`, then stays `true`
 * for the rest of the host component's lifetime. This preserves initial
 * code-split lazy loading while allowing Ant Design overlays (`open={isOpen}`)
 * to play smooth close transitions instead of unmounting in 0ms.
 */
export function useLazyMount(open: boolean): boolean {
  const [mounted, setMounted] = useState<boolean>(open);
  if (open && !mounted) {
    setMounted(true);
  }
  return mounted || open;
}

export default useLazyMount;
