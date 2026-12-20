/**
 * 向导共享的小控件：开关包装 + 内联提示条。
 * 从 Wizard.tsx 拆出（R2 体积瘦身），props / testid / 行为不变。
 */
import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Switch, cn } from '../../ui';

export function Toggle({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return <Switch id={id} aria-label={label} checked={checked} onCheckedChange={onChange} />;
}

export function InlineNotice({
  tone,
  children,
  action,
  id,
  role,
  ariaLive,
  testId,
  className,
  ...rest
}: {
  tone: 'danger' | 'success' | 'info' | 'warning';
  children: React.ReactNode;
  action?: React.ReactNode;
  id?: string;
  role?: string;
  ariaLive?: 'polite' | 'assertive';
  testId?: string;
  className?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  const styles = {
    danger: 'border-danger/25 bg-danger-soft/70 text-fg-primary',
    success: 'border-success/25 bg-success-soft/70 text-fg-primary',
    info: 'border-info/25 bg-info-soft/70 text-fg-primary',
    warning: 'border-warning/30 bg-warning-soft/70 text-fg-primary',
  }[tone];
  const IconComp = {
    danger: AlertCircle,
    success: CheckCircle2,
    info: Info,
    warning: AlertTriangle,
  }[tone];
  const iconColor = {
    danger: 'text-danger',
    success: 'text-success',
    info: 'text-info',
    warning: 'text-warning',
  }[tone];

  return (
    <div
      id={id}
      role={role}
      aria-live={ariaLive}
      data-testid={testId}
      {...rest}
      className={cn(
        'flex items-start justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs leading-relaxed',
        styles,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <IconComp className={cn('mt-0.5 size-4 shrink-0', iconColor)} aria-hidden="true" />
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
