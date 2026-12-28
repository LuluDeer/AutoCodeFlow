import React from 'react';
import { cn } from '../../ui';
import type { ApprovalScope } from '../types';
import { lt, type LtKey } from '../texts';

const OPTIONS: ReadonlyArray<{ value: ApprovalScope; key: LtKey }> = [
  { value: 'once', key: 'localWb2.approval.once' },
  { value: 'session', key: 'localWb2.approval.session' },
  { value: 'workspace', key: 'localWb2.approval.workspace' },
];

/**
 * 审批作用范围：分段单选（radiogroup）。取代原生 <select>，三档一眼可见、一次点击即切换；
 * 方向键在组内移动选中（roving tabindex），与原生 radio 语义一致。
 */
export default function ApprovalScopeControl({ value, disabled, busy, onChange }: {
  value: ApprovalScope;
  disabled?: boolean;
  busy?: boolean;
  onChange: (scope: ApprovalScope) => void;
}): React.JSX.Element {
  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number): void {
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (index + (forward ? 1 : OPTIONS.length - 1)) % OPTIONS.length;
    onChange(OPTIONS[next].value);
    refs.current[next]?.focus();
  }

  return (
    <div
      role="radiogroup"
      aria-label={lt('localWb2.approval.scope')}
      aria-busy={busy || undefined}
      data-wb-approval-scope=""
      className="inline-flex items-center gap-0.5 rounded-lg bg-subtle p-0.5"
    >
      {OPTIONS.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => { refs.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            data-scope={option.value}
            className={cn(
              'h-6 min-h-[var(--control-h-xs)] cursor-pointer rounded-md px-2.5 text-xs font-medium leading-none transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-60',
              checked
                ? 'bg-elevated text-fg-primary shadow-sm'
                : 'text-fg-muted hover:text-fg-primary',
            )}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {lt(option.key)}
          </button>
        );
      })}
    </div>
  );
}
