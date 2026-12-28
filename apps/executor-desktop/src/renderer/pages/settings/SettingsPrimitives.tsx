import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { cn } from '../../ui';

/**
 * 客户端设置页统一视觉原语：
 * - 通透层次：柔和画布底 + 干净 bg-surface 卡片 + 细腻 hairline 边框与 shadow-2xs
 * - SettingsGroup / SettingsRow / SegmentedControl / CollapsibleGroup 全站一致
 */
export function SettingsGroup({
  title,
  description,
  actions,
  children,
  className,
  testId,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section className={cn('space-y-2', className)} data-testid={testId}>
      {(title || actions) && (
        <div className="flex flex-wrap items-end justify-between gap-3 px-1">
          <div className="min-w-0">
            {title && (
              <h2 className="text-ui-sm font-semibold text-fg-secondary">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-0.5 text-ui-xs text-fg-muted">{description}</p>
            )}
          </div>
          {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="@container/group divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-default/80 bg-surface shadow-2xs">
        {children}
      </div>
    </section>
  );
}

export function SettingsRow({
  label,
  field,
  hint,
  error,
  required = false,
  stacked = false,
  controlWidth = 'input',
  children,
}: {
  label: React.ReactNode;
  field?: string;
  hint?: React.ReactNode;
  error?: string;
  required?: boolean;
  stacked?: boolean;
  controlWidth?: 'input' | 'wide' | 'auto';
  children: React.ReactNode;
}) {
  const errorId = error && field ? `cfgx-err-${field}` : undefined;
  return (
    <div
      data-cfgx-field={field}
      className={cn(
        'px-4 py-3.5 transition-colors duration-150',
        stacked
          ? 'flex flex-col gap-3'
          : 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5',
      )}
    >
      <div className={cn('min-w-0 [overflow-wrap:anywhere]', !stacked && 'flex-[1_1_15rem]')}>
        <div className="flex flex-wrap items-center gap-1.5 text-ui-sm font-medium text-fg-primary">
          {label}
          {required && <span className="text-danger" aria-hidden="true">*</span>}
        </div>
        {!error && hint && (
          <div className="mt-0.5 text-ui-xs leading-relaxed text-fg-muted">{hint}</div>
        )}
        {error && (
          <div
            id={errorId}
            role="alert"
            className="mt-1 flex items-start gap-1.5 text-ui-xs text-danger"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </div>
      <div
        className={cn(
          stacked
            ? 'w-full space-y-2'
            : controlWidth === 'auto'
              ? 'flex max-w-full flex-wrap items-center justify-end gap-2'
              : controlWidth === 'wide'
                ? 'w-full shrink-0 space-y-1.5 @min-[560px]/group:w-[280px]'
                : 'w-full shrink-0 space-y-1.5 @min-[500px]/group:w-[232px]',
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** radiogroup 方向键 roving：返回目标下标；非导航键返回 null（不吞 Tab）。 */
export function nextRadioIndex(key: string, index: number, count: number): number | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const size = Math.floor(count);
  const current = Number.isFinite(index) ? Math.min(Math.max(Math.trunc(index), 0), size - 1) : 0;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (current + 1) % size;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (current - 1 + size) % size;
  if (key === 'Home') return 0;
  if (key === 'End') return size - 1;
  return null;
}

/** 单选组键盘契约：方向键移动选中并聚焦目标 radio；Tab 等其它键不拦截。 */
export function handleRadioGroupKeyDown(
  event: React.KeyboardEvent<HTMLElement>,
  index: number,
  count: number,
  onSelect: (index: number) => void,
): void {
  const next = nextRadioIndex(event.key, index, count);
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  if (next === index) return;
  onSelect(next);
  const radios = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
  radios?.[next]?.focus();
}

export function SegmentedControl<V extends string>({
  value,
  options,
  label,
  onChange,
  size = 'sm',
  className,
}: {
  value: V;
  options: ReadonlyArray<{ value: V; label: string; badge?: string | number }>;
  label: string;
  onChange: (value: V) => void;
  size?: 'xs' | 'sm';
  className?: string;
}) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : 0;
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        'inline-flex min-h-8 flex-wrap items-center gap-1 rounded-control border border-border-subtle bg-subtle/80 p-1',
        className,
      )}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={index === tabbableIndex ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleRadioGroupKeyDown(
              event,
              index,
              options.length,
              (next) => onChange(options[next].value),
            )}
            className={cn(
              'inline-flex h-6 min-h-[24px] items-center gap-1.5 rounded-sm font-medium transition-all duration-150 cursor-pointer select-none',
              size === 'xs' ? 'px-2 text-ui-xs' : 'px-2.5 text-ui-xs',
              selected
                ? 'bg-surface text-fg-primary shadow-xs ring-1 ring-border-default/60'
                : 'text-fg-muted hover:text-fg-primary',
            )}
          >
            <span>{option.label}</span>
            {option.badge !== undefined && (
              <span className="rounded bg-subtle px-1 py-0.25 text-ui-xs tabular-nums text-fg-muted">
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function CollapsibleGroup({
  title,
  hint,
  summary,
  defaultOpen = false,
  reveal = false,
  open: controlledOpen,
  onOpenChange,
  testId,
  children,
}: {
  title: React.ReactNode;
  hint?: React.ReactNode;
  summary?: React.ReactNode;
  defaultOpen?: boolean;
  /** 搜索命中子字段：当次渲染即展开以便定位，清除搜索状态后仍保持打开。 */
  reveal?: boolean;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  testId?: string;
  children: React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = reveal || (controlledOpen ?? uncontrolledOpen);
  useEffect(() => {
    if (!reveal) return;
    if (controlledOpen === undefined) setUncontrolledOpen(true);
    else if (!controlledOpen) onOpenChange?.(true);
  }, [reveal, controlledOpen, onOpenChange]);
  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  return (
    <section
      data-testid={testId}
      className="overflow-hidden rounded-xl border border-border-default/80 bg-surface shadow-2xs"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-menu-hover/60 cursor-pointer select-none"
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-fg-muted transition-transform duration-150',
            open && 'rotate-90 text-fg-primary',
          )}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="text-ui-sm font-medium text-fg-primary">{title}</div>
          {hint && <div className="mt-0.5 text-ui-xs text-fg-muted">{hint}</div>}
        </div>
        {summary && !open && (
          <span className="max-w-[40%] shrink-0 rounded-md border border-border-subtle bg-subtle/70 px-2 py-0.5 font-mono text-ui-xs text-fg-muted [overflow-wrap:anywhere]">
            {summary}
          </span>
        )}
      </button>
      {open && (
        <div className="@container/group divide-y divide-border-subtle border-t border-border-subtle">
          {children}
        </div>
      )}
    </section>
  );
}
