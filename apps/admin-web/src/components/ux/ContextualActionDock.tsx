import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Button } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import { useReducedMotion } from '../feedback/useReducedMotion';
import '../../styles/ux-delight-wave51.css';

export type ContextualActionDockPlacement = 'bottom' | 'top';
export type ContextualActionDockPosition = 'fixed' | 'sticky' | 'static';

export interface ContextualActionDockAction {
  /** Stable React key for this action button. */
  key: string;
  /** Visible button label. */
  label: ReactNode;
  /** Optional leading icon. */
  icon?: ReactNode;
  /** Click handler. */
  onClick: () => void;
  /** Ant Design button visual priority (default `'default'`). */
  type?: 'primary' | 'default' | 'text';
  /** Destructive red emphasis. */
  danger?: boolean;
  /** Loading spinner state. */
  loading?: boolean;
  /** Disabled state. */
  disabled?: boolean;
  /** Optional compact keyboard shortcut hint (e.g. `'Del'`, `'⌘E'`). */
  shortcutHint?: string;
  /** Optional accessible button name override. */
  ariaLabel?: string;
  /** Optional `data-testid` for this button. */
  testId?: string;
}

export interface ContextualActionDockProps {
  /**
   * Explicit visibility flag. When omitted, the dock automatically opens
   * whenever `selectedCount > 0`.
   */
  open?: boolean;
  /** Number of selected items / rows displayed in the leading counter pill. */
  selectedCount: number;
  /**
   * Custom selection summary text or render callback.
   * Defaults to `` `${count} selected` ``.
   */
  selectionLabel?: ReactNode | ((count: number) => ReactNode);
  /** Primary and secondary contextual actions rendered inside the pill. */
  actions?: readonly ContextualActionDockAction[];
  /** Optional extra custom controls rendered beside `actions`. */
  children?: ReactNode;
  /** Called when the user presses `Escape` or clicks the dismiss/clear button. */
  onDismiss?: () => void;
  /** Allow dismissing the dock via the `Escape` key (default `true`). */
  dismissOnEsc?: boolean;
  /** Accessible label & tooltip for the dismiss button (default `'Clear selection'`). */
  dismissLabel?: string;
  /** Display subtle `Esc` keycap hint next to the dismiss button (default `true`). */
  showEscHint?: boolean;
  /** Dock vertical anchor (default `'bottom'`). */
  placement?: ContextualActionDockPlacement;
  /** CSS positioning strategy (default `'fixed'`). */
  position?: ContextualActionDockPosition;
  /** Stacking layer when positioned fixed/sticky (default `1040`). */
  zIndex?: number;
  /** Accessible toolbar name (default `'Contextual actions'`). */
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
  /** Root `data-testid` (default `'contextual-action-dock'`). */
  testId?: string;
}

const EXIT_DURATION_MS = 165;

/**
 * Animated frosted-glass floating action bar for batch row selections and
 * quick contextual operations.
 *
 * - Smooth GPU-composited entrance and exit transitions (`.acf-floating-pill`);
 * - Dismisses via `Escape` (respecting IME composition and higher-priority overlays)
 *   or the built-in clear button;
 * - Dual-theme light/dark glass surface with hairline border & top rim highlight;
 * - Instant mount/unmount with zero transform motion under `prefers-reduced-motion`.
 */
export function ContextualActionDock({
  open,
  selectedCount,
  selectionLabel,
  actions = [],
  children,
  onDismiss,
  dismissOnEsc = true,
  dismissLabel = 'Clear selection',
  showEscHint = true,
  placement = 'bottom',
  position = 'fixed',
  zIndex = 1040,
  ariaLabel = 'Contextual actions',
  className,
  style,
  testId = 'contextual-action-dock',
}: ContextualActionDockProps) {
  const reducedMotion = useReducedMotion();
  const isOpen = open ?? selectedCount > 0;

  const [mounted, setMounted] = useState<boolean>(isOpen);
  const [exiting, setExiting] = useState<boolean>(false);
  const exitTimerRef = useRef<number | null>(null);
  const lastPositiveCountRef = useRef<number>(Math.max(0, selectedCount));

  if (selectedCount > 0) {
    lastPositiveCountRef.current = selectedCount;
  }

  useEffect(() => {
    const clearExitTimer = () => {
      if (exitTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };

    clearExitTimer();

    if (isOpen) {
      setMounted(true);
      setExiting(false);
      return clearExitTimer;
    }

    if (!mounted) {
      return clearExitTimer;
    }

    if (reducedMotion || typeof window === 'undefined') {
      setExiting(false);
      setMounted(false);
      return clearExitTimer;
    }

    setExiting(true);
    exitTimerRef.current = window.setTimeout(() => {
      setExiting(false);
      setMounted(false);
      exitTimerRef.current = null;
    }, EXIT_DURATION_MS);

    return clearExitTimer;
  }, [isOpen, mounted, reducedMotion]);

  useEffect(() => {
    if (!isOpen || !dismissOnEsc || !onDismiss || typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
        return;
      }
      event.preventDefault();
      onDismiss();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, dismissOnEsc, onDismiss]);

  if (!mounted) {
    return null;
  }

  const shownCount = isOpen ? selectedCount : lastPositiveCountRef.current;
  const resolvedSelectionNode =
    typeof selectionLabel === 'function'
      ? selectionLabel(shownCount)
      : selectionLabel !== undefined
        ? selectionLabel
        : `${shownCount} selected`;

  const hasActions = actions.length > 0 || (children !== undefined && children !== null && children !== false);

  const anchorClassName = [
    'acf-floating-pill-anchor',
    position !== 'static' ? `acf-floating-pill-anchor--${position}` : '',
    `acf-floating-pill-anchor--${placement}`,
  ]
    .filter(Boolean)
    .join(' ');

  const pillClassName = [
    'acf-floating-pill',
    placement === 'top' ? 'acf-floating-pill--top' : '',
    exiting ? 'acf-floating-pill--exiting' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={anchorClassName}
      style={position === 'static' ? undefined : { zIndex }}
      data-testid={`${testId}-anchor`}
    >
      <div
        role="toolbar"
        aria-label={ariaLabel}
        data-testid={testId}
        data-state={exiting ? 'exiting' : 'open'}
        data-selected-count={String(shownCount)}
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
        className={pillClassName}
        style={style}
      >
        <span
          className="acf-floating-pill__count"
          aria-live="polite"
          aria-atomic="true"
          data-testid={`${testId}-count`}
        >
          {resolvedSelectionNode}
        </span>

        {hasActions && (
          <>
            <span className="acf-floating-pill__divider" aria-hidden="true" />
            <div className="acf-floating-pill__actions">
              {actions.map((action) => (
                <Button
                  key={action.key}
                  size="small"
                  type={action.type ?? 'default'}
                  danger={action.danger}
                  icon={action.icon}
                  loading={action.loading}
                  disabled={action.disabled || exiting}
                  aria-label={action.ariaLabel}
                  data-testid={action.testId ?? `${testId}-action-${action.key}`}
                  onClick={action.onClick}
                >
                  <span>{action.label}</span>
                  {action.shortcutHint && (
                    <kbd className="acf-floating-pill__kbd" aria-hidden="true">
                      {action.shortcutHint}
                    </kbd>
                  )}
                </Button>
              ))}
              {children}
            </div>
          </>
        )}

        {onDismiss && (
          <>
            <span className="acf-floating-pill__divider" aria-hidden="true" />
            <button
              type="button"
              className="acf-floating-pill__dismiss"
              aria-label={dismissLabel}
              title={dismissLabel}
              disabled={exiting}
              data-testid={`${testId}-dismiss`}
              onClick={onDismiss}
            >
              <CloseOutlined aria-hidden="true" />
              {showEscHint && dismissOnEsc && (
                <kbd className="acf-floating-pill__kbd" aria-hidden="true">
                  Esc
                </kbd>
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default ContextualActionDock;
