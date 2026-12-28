/** Composer 权限模式菜单：从 ComposerToolbar 拆出，保持既有 data-testid 契约。 */
import React from 'react';
import { Check, ChevronDown, Eye, Shield, ShieldAlert } from 'lucide-react';
import { cn } from '../../ui';
import type { SessionPermissionMode } from '../types';
import { tComposer } from './texts';

const hooks = React as unknown as {
  useState?: typeof React.useState;
  useRef?: typeof React.useRef;
  useEffect?: typeof React.useEffect;
};
const useState: typeof React.useState = (hooks.useState ?? ((init: unknown) => [
  typeof init === 'function' ? (init as () => unknown)() : init,
  () => undefined,
])) as typeof React.useState;
const useRef: typeof React.useRef = (hooks.useRef ?? ((value: unknown) => ({ current: value }))) as typeof React.useRef;
const useEffect: typeof React.useEffect = hooks.useEffect ?? (() => undefined);

interface ModeMeta {
  value: SessionPermissionMode;
  labelKey: 'guarded' | 'plan' | 'full';
  pillClass: string;
  icon: typeof Shield;
}

const MODES: readonly ModeMeta[] = [
  {
    value: 'guarded',
    labelKey: 'guarded',
    pillClass: 'border-border-subtle bg-menu text-fg-secondary hover:bg-menu-hover hover:text-fg-primary',
    icon: Shield,
  },
  {
    value: 'plan',
    labelKey: 'plan',
    pillClass: 'border-info/25 bg-info-soft/70 text-info hover:bg-info-soft',
    icon: Eye,
  },
  {
    value: 'full_access',
    labelKey: 'full',
    pillClass: 'border-warning/30 bg-warning-soft text-warning font-medium hover:bg-warning-soft/90',
    icon: ShieldAlert,
  },
];

function labelOf(mode: ModeMeta): string {
  return tComposer(`composer.permission.${mode.labelKey}.label`);
}

function descriptionOf(mode: ModeMeta): string {
  return tComposer(`composer.permission.${mode.labelKey}.description`);
}

export interface PermissionMenuProps {
  mode: SessionPermissionMode;
  disabled?: boolean;
  onChange?: (mode: SessionPermissionMode) => void;
}

export function PermissionMenu({ mode, disabled = false, onChange }: PermissionMenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const current = MODES.find((item) => item.value === mode) ?? MODES[0];
  const CurrentIcon = current.icon;

  useEffect(() => {
    if (!open) {
      setConfirmFull(false);
      return undefined;
    }
    // 打开时焦点进入首个可用项（WAI-ARIA menu button）；roving tabindex 同步归零。
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    const first = items?.[0];
    if (first && typeof first.focus === 'function') {
      setActiveIndex(0);
      first.focus();
    }
    const onPointerDown = (event: MouseEvent): void => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  function select(next: SessionPermissionMode): void {
    if (next === 'full_access' && mode !== 'full_access') {
      setConfirmFull(true);
      return;
    }
    setConfirmFull(false);
    setOpen(false);
    if (next !== mode) onChange?.(next);
  }

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    if (items.length === 0) return;
    const index = items.indexOf(event.target as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    setActiveIndex(next);
    items[next]?.focus();
  }

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        data-testid="wb-permission-mode"
        data-mode={current.value}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tComposer('composer.permission.aria', labelOf(current))}
        title={tComposer('composer.permission.title', labelOf(current), descriptionOf(current))}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className={cn(
          'inline-flex h-7 min-h-[28px] items-center gap-1.5 rounded-md border px-2 text-ui-xs transition-colors duration-fast select-none cursor-pointer',
          'disabled:pointer-events-none disabled:opacity-45',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40',
          current.pillClass,
        )}
      >
        <CurrentIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="whitespace-nowrap">{labelOf(current)}</span>
        <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
      </button>

      {open ? (
        <div
          ref={menuRef}
          role="menu"
          data-testid="wb-permission-menu"
          aria-label={tComposer('composer.permission.menu')}
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
          className="absolute bottom-full left-0 z-40 mb-1.5 w-64 rounded-xl border border-border-default bg-popover p-1.5 shadow-[var(--shadow-lg)]"
        >
          <div className="space-y-0.5">
            {MODES.map((option, index) => {
              const OptionIcon = option.icon;
              const selected = option.value === current.value;
              const pending = option.value === 'full_access' && confirmFull;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  tabIndex={index === activeIndex ? 0 : -1}
                  data-testid={`wb-permission-option-${option.value}`}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => select(option.value)}
                  className={cn(
                    'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors duration-fast cursor-pointer',
                    selected || pending ? 'bg-menu-hover' : 'hover:bg-menu-hover/70',
                  )}
                >
                  <OptionIcon
                    className={cn(
                      'mt-0.5 size-3.5 shrink-0',
                      option.value === 'full_access' ? 'text-warning'
                        : option.value === 'plan' ? 'text-info' : 'text-fg-muted',
                    )}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-1 text-ui-xs font-medium text-fg-primary">
                      <span>{labelOf(option)}</span>
                      {selected ? <Check className="size-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                    </span>
                    <span className="mt-0.5 block text-ui-xs leading-snug text-fg-muted">
                      {descriptionOf(option)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {confirmFull ? (
            <div
              data-testid="wb-permission-confirm-full-access"
              className="mt-1.5 rounded-lg border border-warning/30 bg-warning-soft/70 p-2 text-ui-xs"
            >
              <p className="leading-snug text-warning">{tComposer('composer.permission.full.confirm')}</p>
              <div className="mt-2 flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  data-testid="wb-permission-confirm-cancel"
                  onClick={() => setConfirmFull(false)}
                  className="rounded-md px-2 py-1 text-ui-xs font-medium text-fg-secondary hover:bg-menu-hover cursor-pointer"
                >
                  {tComposer('composer.permission.confirm.cancel')}
                </button>
                <button
                  type="button"
                  data-testid="wb-permission-confirm-accept"
                  onClick={() => {
                    setConfirmFull(false);
                    setOpen(false);
                    onChange?.('full_access');
                  }}
                  className="rounded-md bg-warning px-2.5 py-1 text-ui-xs font-medium text-on-warning hover:opacity-90 cursor-pointer"
                >
                  {tComposer('composer.permission.confirm.accept')}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default PermissionMenu;
