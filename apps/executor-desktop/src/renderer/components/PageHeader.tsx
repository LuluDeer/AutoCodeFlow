import React from 'react';
import { cn } from '../ui';

/**
 * 统一页头：图标底板 + 标题（20px，分区传 h2 时 16px）+ 一句摘要 + 右侧动作区。
 * 布局约定：非工作台页统一「页头 + 内容」，动作靠右、与标题基线对齐。
 */
interface PageHeaderProps {
  icon: React.ReactNode;      // 已包好尺寸的 <Icon/>
  title: string;
  /** 标题下一句摘要：这一页做什么、当前状态；可选 */
  description?: React.ReactNode;
  meta?: React.ReactNode;     // 标题右侧次级信息（如「30 次执行 · 9 个任务」），度量数字带 tabular-nums
  actions?: React.ReactNode;  // 右侧动作区
  headingLevel?: 'h1' | 'h2';
}

export default function PageHeader({ icon, title, description, meta, actions, headingLevel = 'h1' }: PageHeaderProps) {
  const Heading = headingLevel === 'h2' ? 'h2' : 'h1';

  return (
    <div className="page-header flex flex-wrap items-center gap-3 bg-panel border-b border-border-subtle px-5 py-3">
      <span
        className="page-header-icon flex size-7 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-sidebar text-fg-secondary [&_svg]:size-3.5"
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <Heading
            className={cn(
              'page-header-title font-semibold tracking-tight text-fg-primary',
              headingLevel === 'h2' ? 'text-ui-lg' : 'text-ui-xl',
            )}
          >
            {title}
          </Heading>
          {meta != null && (
            <span className="page-header-meta text-ui-xs text-fg-muted tabular-nums">
              {meta}
            </span>
          )}
        </div>
        {description != null && (
          <p className="page-header-description mt-0.5 text-ui-sm text-fg-muted">
            {description}
          </p>
        )}
      </div>
      {actions != null && (
        <div className="page-header-actions ml-auto flex shrink-0 items-center gap-1.5">
          {actions}
        </div>
      )}
    </div>
  );
}
