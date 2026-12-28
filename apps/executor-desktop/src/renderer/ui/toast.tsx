/**
 * Toast 底座的纯展示层（ui/ 内只依赖白名单包与 ui 内相对模块）。
 *
 * 这里不放队列、计时器、i18n：状态在 components/feedback/ToastProvider.tsx，
 * 文案在 components/feedback/toast-texts.ts。本文件只负责「一个 toast 长什么样」
 * 与「堆叠容器放在哪里」，保证换 provider 不会把视觉口径也换掉。
 *
 * 定位选右下角：Electron 窗口控制按钮在右上角，右下角堆叠不会与
 * minimize/maximize/close 抢命中区。容器常驻 DOM（即使队列为空）且
 * pointer-events-none，只有卡片本身 pointer-events-auto，避免遮挡底层交互。
 */
import * as React from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from './cn';

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  detail?: string;
  durationMs?: number;
}

/** 普通提示 4s；danger 默认留 8s 给读屏与手动关闭的时间。 */
export const DEFAULT_TOAST_DURATION_MS = 4000;
export const DANGER_TOAST_DURATION_MS = 8000;

/**
 * 显式 durationMs 优先；0/负数 = 常驻不自动消失；非法值回退 tone 默认值。
 * 统一在这里算，provider 与 selftest 共用同一口径。
 */
export function resolveToastDuration(tone: ToastTone, durationMs?: number): number {
  if (typeof durationMs === 'number' && Number.isFinite(durationMs)) {
    return Math.max(0, Math.trunc(durationMs));
  }
  return tone === 'danger' ? DANGER_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS;
}

interface ToneVisual {
  Icon: React.ElementType;
  chipClass: string;
  iconClass: string;
}

/** 只用 globals.css 已有的语义 token；无渐变、无硬编码色值。 */
const TONE_VISUALS: Record<ToastTone, ToneVisual> = {
  info: { Icon: Info, chipClass: 'bg-info-soft', iconClass: 'text-info' },
  success: { Icon: CheckCircle2, chipClass: 'bg-success-soft', iconClass: 'text-success' },
  warning: { Icon: AlertTriangle, chipClass: 'bg-warning-soft', iconClass: 'text-warning' },
  danger: { Icon: AlertOctagon, chipClass: 'bg-danger-soft', iconClass: 'text-danger' },
};

export interface ToastViewportProps {
  items: readonly ToastItem[];
  onDismiss: (id: string) => void;
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
  closeLabel: string;
  regionLabel?: string;
  className?: string;
}

/** 右下角堆叠容器；空队列时仍渲染，保证 live region 先于内容存在。 */
export function ToastViewport({
  items,
  onDismiss,
  onPause,
  onResume,
  closeLabel,
  regionLabel,
  className,
}: ToastViewportProps): React.JSX.Element {
  return (
    <section
      data-slot="toast-viewport"
      role="region"
      aria-label={regionLabel}
      className={cn(
        'pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(360px,calc(100vw-32px))] flex-col gap-2',
        className,
      )}
    >
      {items.map((item) => {
        const visual = TONE_VISUALS[item.tone] ?? TONE_VISUALS.info;
        const Icon = visual.Icon;
        return (
          <div
            key={item.id}
            data-slot="toast"
            data-toast-id={item.id}
            data-tone={item.tone}
            role="status"
            aria-live={item.tone === 'danger' ? 'assertive' : 'polite'}
            aria-atomic="true"
            onMouseEnter={() => onPause?.(item.id)}
            onMouseLeave={(event) => {
              const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
              if (!activeEl || !event.currentTarget.contains(activeEl)) {
                onResume?.(item.id);
              }
            }}
            onFocus={() => onPause?.(item.id)}
            onBlur={(event) => {
              const nextTarget = event.relatedTarget as Node | null;
              const stillFocused = Boolean(nextTarget && event.currentTarget.contains(nextTarget));
              const stillHovered = Boolean(event.currentTarget.matches?.(':hover'));
              if (!stillFocused && !stillHovered) {
                onResume?.(item.id);
              }
            }}
            className={cn(
              'app-no-drag pointer-events-auto relative flex w-full gap-2.5 rounded-card',
              'border border-border-subtle bg-elevated p-3 text-fg-primary shadow-md',
            )}
          >
            <div
              className={cn(
                'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-control',
                visual.chipClass,
              )}
              aria-hidden="true"
            >
              <Icon className={cn('size-3.5', visual.iconClass)} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-ui-sm font-semibold leading-snug text-fg-primary break-words">
                {item.title}
              </p>
              {item.detail ? (
                <p className="mt-1 text-ui-xs leading-relaxed text-fg-secondary break-words">
                  {item.detail}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={closeLabel}
              onClick={() => onDismiss(item.id)}
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-control text-fg-muted',
                'hover:bg-subtle hover:text-fg-primary',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
              )}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </section>
  );
}
