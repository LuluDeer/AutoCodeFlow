import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot, Switch as RadixSwitch, Separator as RadixSeparator } from 'radix-ui';
import { Loader2 } from 'lucide-react';
import { Tooltip, TooltipTrigger, TooltipContent } from './overlays';
import { cn } from './cn';

/* ============================================================================
 * Button
 * ========================================================================== */

export const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control',
    'font-medium transition-colors duration-fast ease-standard select-none cursor-pointer',
    'disabled:pointer-events-none disabled:opacity-45',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-fg shadow-xs hover:bg-accent-hover',
        secondary: 'bg-elevated text-fg-primary border border-border-default shadow-xs hover:bg-subtle hover:border-border-strong',
        subtle: 'bg-subtle text-fg-primary hover:bg-muted',
        ghost: 'text-fg-secondary hover:bg-subtle hover:text-fg-primary',
        danger: 'bg-danger text-on-danger shadow-xs hover:opacity-90',
        'danger-subtle': 'bg-danger-soft text-danger hover:bg-danger hover:text-on-danger',
        success: 'bg-success text-on-success shadow-xs hover:opacity-90',
        link: 'text-accent underline-offset-4 hover:underline p-0 h-auto',
      },
      size: {
        // 高度下限用 :root 的绝对 px 令牌，避免被 13px 根字号下的 rem spacing 缩水。
        xs: 'h-6 min-h-[var(--control-h-xs)] px-2 text-ui-sm rounded-sm [&_svg]:size-3',
        sm: 'h-7 min-h-[var(--control-h-sm)] px-2.5 text-ui-sm rounded-sm [&_svg]:size-3.5',
        md: 'h-8 min-h-[var(--control-h-md)] px-3 text-ui-caption [&_svg]:size-4',
        lg: 'h-9 min-h-[var(--control-h-lg)] px-4 text-ui-base [&_svg]:size-4',
        icon: 'h-8 w-8 min-h-[var(--control-h-md)] min-w-[32px] p-0 [&_svg]:size-4',
        'icon-sm': 'h-7 w-7 min-h-[var(--control-h-sm)] min-w-[28px] p-0 rounded-sm [&_svg]:size-3.5',
        'icon-xs': 'h-6 w-6 min-h-[var(--control-h-icon)] min-w-[24px] p-0 rounded-sm [&_svg]:size-3.5',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, type = 'button', ...props }, ref) => {
    if (asChild) {
      return (
        <Slot.Root
          ref={ref}
          data-slot="button"
          className={cn(buttonVariants({ variant, size }), className)}
          {...props}
        >
          {children}
        </Slot.Root>
      );
    }
    return (
      <button
        ref={ref}
        type={type}
        data-slot="button"
        disabled={disabled || loading}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        {loading && <Loader2 className="animate-spin" aria-hidden="true" />}
        {children}
      </button>
    );
  },
);
Button.displayName = 'Button';

/* ============================================================================
 * IconButton（纯图标按钮统一接入点）
 * 触控区 ≥28px，图标 16px（sm 14px）；必填 label 同时渲染 aria-label 与内置 Tooltip。
 * 危险操作（停止 / 删除）用 variant="danger"；所有纯图标按钮必须使用本组件。
 * ========================================================================== */

export const iconButtonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control',
    'transition-colors duration-fast ease-standard select-none cursor-pointer',
    'disabled:pointer-events-none disabled:opacity-45',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        default:
          'bg-elevated text-fg-secondary border border-border-default hover:bg-subtle hover:text-fg-primary',
        ghost: 'text-fg-secondary hover:bg-subtle hover:text-fg-primary',
        danger: 'text-danger hover:bg-danger-soft',
      },
      size: {
        sm: 'h-7 w-7 min-h-[var(--control-h-sm)] min-w-[28px] [&_svg]:size-3.5',
        md: 'h-8 w-8 min-h-[var(--control-h-md)] min-w-[32px] [&_svg]:size-4',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'md',
    },
  },
);

export interface IconButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof iconButtonVariants> {
  /** 无障碍名称 + Tooltip 文案，必填 */
  label: string;
  /** Tooltip 弹出位置 */
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
  /** Tooltip 延迟（ms），默认 300 */
  tooltipDelay?: number;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  (
    { className, variant, size, label, tooltipSide = 'top', tooltipDelay = 300, type = 'button', children, ...props },
    ref,
  ) => (
    <Tooltip delayDuration={tooltipDelay}>
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type={type}
          data-slot="icon-button"
          aria-label={label}
          className={cn(iconButtonVariants({ variant, size }), className)}
          {...props}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{label}</TooltipContent>
    </Tooltip>
  ),
);
IconButton.displayName = 'IconButton';

/* ============================================================================
 * Badge & StatusDot
 * ========================================================================== */

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap select-none tabular-nums',
  {
    variants: {
      tone: {
        neutral: 'bg-subtle text-fg-secondary border border-border-subtle',
        accent: 'bg-accent-soft text-accent',
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        danger: 'bg-danger-soft text-danger',
        info: 'bg-info-soft text-info',
      },
      size: {
        sm: 'px-1.5 py-0.5 text-ui-xs leading-tight',
        md: 'px-2 py-0.5 text-ui-sm leading-tight',
      },
    },
    defaultVariants: {
      tone: 'neutral',
      size: 'sm',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, size, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ tone, size }), className)}
      {...props}
    />
  );
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'accent';

export function StatusDot({
  tone = 'neutral',
  pulse = false,
  className,
}: {
  tone?: StatusTone;
  pulse?: boolean;
  className?: string;
}) {
  const colorMap: Record<StatusTone, string> = {
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
    info: 'bg-info',
    accent: 'bg-accent',
    neutral: 'bg-fg-subtle',
  };
  return (
    <span data-slot="status-dot" className={cn('relative inline-flex h-2 w-2 shrink-0', className)} aria-hidden="true">
      {pulse && (
        <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', colorMap[tone])} />
      )}
      <span className={cn('relative inline-flex h-full w-full rounded-full', colorMap[tone])} />
    </span>
  );
}

/* ============================================================================
 * Card
 * ========================================================================== */

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  interactive?: boolean;
}

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, elevated = false, interactive = false, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="card"
      className={cn(
        'rounded-card border border-border-subtle bg-elevated text-fg-primary',
        elevated && 'shadow-sm',
        interactive && 'transition-colors hover:border-border-default hover:bg-subtle/40 cursor-pointer',
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = 'Card';

/* ============================================================================
 * Input & Textarea & Select (Native styled)
 * ========================================================================== */

const fieldControlBase = [
  'w-full rounded-control border border-border-default bg-input text-fg-primary',
  'placeholder:text-fg-subtle transition-colors duration-fast ease-standard',
  'hover:border-border-strong',
  'focus:outline-none focus:bg-input-focused focus:border-focus-ring focus:ring-2 focus:ring-focus-ring/20',
  'disabled:cursor-not-allowed disabled:opacity-50 disabled:bg-subtle',
].join(' ');

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  inputSize?: 'sm' | 'md';
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, invalid, inputSize = 'md', ...props }, ref) => (
    <input
      ref={ref}
      data-slot="input"
      aria-invalid={invalid || undefined}
      className={cn(
        fieldControlBase,
        inputSize === 'sm'
          ? 'h-7 min-h-[var(--control-h-sm)] px-2.5 text-ui-sm'
          : 'h-8 min-h-[var(--control-h-md)] px-3 text-ui-caption',
        invalid && 'border-danger focus:border-danger focus:ring-danger/20',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, invalid, ...props }, ref) => (
    <textarea
      ref={ref}
      data-slot="textarea"
      aria-invalid={invalid || undefined}
      className={cn(
        fieldControlBase,
        'min-h-[72px] px-3 py-2 text-ui-caption leading-relaxed resize-y',
        invalid && 'border-danger focus:border-danger focus:ring-danger/20',
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = 'Textarea';

export interface NativeSelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
  selectSize?: 'sm' | 'md';
}

export const NativeSelect = React.forwardRef<HTMLSelectElement, NativeSelectProps>(
  ({ className, invalid, selectSize = 'md', ...props }, ref) => (
    <select
      ref={ref}
      data-slot="select"
      aria-invalid={invalid || undefined}
      className={cn(
        fieldControlBase,
        'acf-native-select cursor-pointer truncate',
        selectSize === 'sm'
          ? 'h-7 min-h-[var(--control-h-sm)] pl-2.5 pr-7 text-ui-sm'
          : 'h-8 min-h-[var(--control-h-md)] pl-3 pr-8 text-ui-caption',
        invalid && 'border-danger focus:border-danger focus:ring-danger/20',
        className,
      )}
      {...props}
    />
  ),
);
NativeSelect.displayName = 'NativeSelect';

/* ============================================================================
 * Switch (Radix)
 * ========================================================================== */

export type SwitchProps = React.ComponentPropsWithoutRef<typeof RadixSwitch.Root>;

export const Switch = React.forwardRef<React.ElementRef<typeof RadixSwitch.Root>, SwitchProps>(
  ({ className, ...props }, ref) => (
    <RadixSwitch.Root
      ref={ref}
      data-slot="switch"
      className={cn(
        'peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-border-default',
        'bg-muted transition-colors duration-fast ease-standard',
        'data-[state=checked]:border-transparent data-[state=checked]:bg-accent',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <RadixSwitch.Thumb
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-xs transition-[transform,background-color] duration-fast ease-standard',
          'data-[state=checked]:bg-accent-fg',
          'translate-x-[1px] data-[state=checked]:translate-x-[17px]',
        )}
      />
    </RadixSwitch.Root>
  ),
);
Switch.displayName = 'Switch';

/* ============================================================================
 * Separator, Kbd, Spinner, Field, EmptyState, SectionHeader
 * ========================================================================== */

export function Separator({
  orientation = 'horizontal',
  className,
}: {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}) {
  return (
    <RadixSeparator.Root
      decorative
      orientation={orientation}
      className={cn(
        'shrink-0 bg-border-subtle',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className,
      )}
    />
  );
}

export function Kbd({ className, children, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border-default',
        'bg-subtle px-1.5 font-mono text-ui-xs font-medium text-fg-muted shadow-2xs',
        className,
      )}
      {...props}
    >
      {children}
    </kbd>
  );
}

export function Spinner({
  size = 'sm',
  className,
  label,
}: {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  label?: string;
}) {
  const sizeClass = {
    xs: 'size-3',
    sm: 'size-4',
    md: 'size-5',
    lg: 'size-6',
  }[size];
  return (
    <span className={cn('inline-flex items-center gap-2 text-fg-muted', className)} role="status" aria-live="polite">
      <Loader2 className={cn('animate-spin text-accent', sizeClass)} aria-hidden="true" />
      {label && <span className="text-ui-sm">{label}</span>}
    </span>
  );
}

export interface FieldProps {
  label?: React.ReactNode;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}

export function Field({ label, htmlFor, hint, error, required, className, children }: FieldProps) {
  return (
    <div data-slot="field" className={cn('flex flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={htmlFor} className="text-ui-sm font-medium text-fg-primary flex items-center gap-1">
          {label}
          {required && <span className="text-danger">*</span>}
        </label>
      )}
      {children}
      {error ? (
        <p className="text-ui-sm text-danger" role="alert">{error}</p>
      ) : hint ? (
        <p className="text-ui-sm text-fg-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        <h2 className="text-ui-lg font-semibold text-fg-primary tracking-tight">{title}</h2>
        {description && <p className="mt-0.5 text-ui-sm text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
