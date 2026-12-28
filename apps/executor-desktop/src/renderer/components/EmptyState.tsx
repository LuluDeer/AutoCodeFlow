import React from 'react';
import Icon, { type IconName } from './Icon';
import { cn } from '../ui';

/**
 * 页面/面板级空态：图标底板 + 一句话标题 + 可选说明与单个 CTA。
 * 结构约定：空态只给一个主操作；说明文字次级色；不要堆叠第二、第三个按钮。
 * `size="large"` 用于整页空态（图标 12 · 标题 text-ui-lg · 纵向 12）；面板内默认 `default`（text-ui-caption）。
 */
export interface EmptyStateProps {
  icon: IconName;
  title: string;
  children?: React.ReactNode;
  /** 补充类名（如需要覆盖 flex:1 的场景） */
  className?: string;
  /** 尺寸档位：default 面板内密度 / large 整页空态 */
  size?: 'default' | 'large';
}

export default function EmptyState({ icon, title, children, className, size = 'default' }: EmptyStateProps) {
  const large = size === 'large';

  return (
    <div
      className={cn(
        'empty-state flex flex-col items-center justify-center rounded-card border border-border-subtle bg-subtle/40 px-6 text-center',
        large ? 'py-12' : 'py-8',
        className,
      )}
    >
      <span
        className={cn(
          'empty-state-icon mb-3 flex items-center justify-center rounded-card border border-border-subtle bg-elevated text-fg-muted shadow-xs [&_svg]:size-5',
          large ? 'size-12' : 'size-10',
        )}
        aria-hidden="true"
      >
        <Icon name={icon} />
      </span>
      <strong
        className={cn(
          'empty-state-title font-semibold tracking-tight text-fg-primary',
          large ? 'text-ui-lg' : 'text-ui-caption',
        )}
      >
        {title}
      </strong>
      {children && (
        <div className="mt-2 flex max-w-sm flex-col items-center gap-2 text-ui-sm text-fg-muted">
          {children}
        </div>
      )}
    </div>
  );
}
