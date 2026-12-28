import { useId, useRef, useState, type KeyboardEvent } from 'react';

/** Only manage keys originating in this popover, not its portaled menus or dialogs. */
export function useSessionPopover(label: string) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (event.key === 'Escape') {
      if (target.closest('[aria-expanded="true"], .ant-select-open, .ant-popover-open, .ant-dropdown-open')) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
        'button, a[href], input, select, textarea, [tabindex]',
      )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
      // At either edge, return to the trigger so the next Tab follows the session bar.
      if (!controls.length || (event.shiftKey
        ? target === event.currentTarget || target === controls[0]
        : target === controls[controls.length - 1])) {
        event.preventDefault();
        close();
      }
    }
  };

  return {
    open, setOpen, close,
    afterOpenChange(shown: boolean) {
      if (shown && trigger.current === document.activeElement) {
        panel.current?.focus({ preventScroll: true });
      }
    },
    triggerProps: { ref: trigger, 'aria-controls': open ? id : undefined },
    panelProps: { id, ref: panel, role: 'dialog', tabIndex: -1, 'aria-label': label, onKeyDown },
  };
}
