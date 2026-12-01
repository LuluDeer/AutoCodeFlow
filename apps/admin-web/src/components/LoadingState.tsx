import { Spin } from 'antd';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './feedback/feedback.css';
import { Skeleton } from './feedback/Skeleton';
import { useReducedMotion } from './feedback/useReducedMotion';

/**
 * LoadingState — 统一的加载状态组件（P0-1：交互态补全）
 *
 * 设计原则：
 * - 分层加载：区分全屏、区块、内联三种加载场景
 * - 性能优先：使用 CSS opacity 而非 display，避免重排
 * - 用户友好：超过 300ms 才显示加载指示（避免闪烁）
 * - 可中断：提供 fallback 和 error 降级路径
 *
 * 样式由 interaction-states.css 统一管理。
 */

export interface LoadingStateProps {
  /** 加载提示文案 */
  tip?: string;
  /** 是否为全屏加载（带遮罩） */
  fullscreen?: boolean;
  /** 加载指示器大小 */
  size?: 'small' | 'default' | 'large';
  /** 包裹内容（内联加载场景） */
  children?: ReactNode;
  /** 延迟显示（毫秒，默认 300ms 避免闪烁） */
  delay?: number;
  /** Optional accessible label; default English to stay i18n-guard safe. */
  ariaLabel?: string;
}

export default function LoadingState({
  tip,
  fullscreen = false,
  size = 'default',
  children,
  delay = 300,
  ariaLabel,
}: LoadingStateProps) {
  const reduced = useReducedMotion();
  const { t } = useTranslation();
  const busyProps = {
    role: 'status' as const,
    'aria-live': 'polite' as const,
    'aria-busy': true as const,
    'aria-label': ariaLabel === 'Loading' ? t('feedback.loading.ariaLabel') : ariaLabel,
  };
  const reducedAttr = reduced ? 'true' : undefined;

  if (fullscreen) {
    return (
      <div className="acf-fb-loading-overlay" data-reduced={reducedAttr} {...busyProps}>
        <Spin size={size} tip={tip} delay={delay} />
      </div>
    );
  }

  if (children) {
    return (
      <div className="acf-fb-loading-inline" data-reduced={reducedAttr} {...busyProps}>
        <Spin spinning size={size} tip={tip} delay={delay}>
          {children}
        </Spin>
      </div>
    );
  }

  return (
    <div className="acf-fb-loading-block" data-reduced={reducedAttr} {...busyProps}>
      <Spin size={size} tip={tip} delay={delay} />
    </div>
  );
}

/**
 * LoadingSkeleton — 骨架屏组件（比 Spin 更自然的内容加载占位）
 */
export interface LoadingSkeletonProps {
  /** 骨架屏类型 */
  type?: 'line' | 'block' | 'circle' | 'avatar';
  /** 行数（仅 type="line" 时有效） */
  rows?: number;
  /** 自定义高度（仅 type="block" 时有效） */
  height?: number;
  /** 自定义宽度 */
  width?: number | string;
  /** 自定义类名 */
  className?: string;
}

export function LoadingSkeleton({
  type = 'line',
  rows = 3,
  height,
  width,
  className,
}: LoadingSkeletonProps) {
  return (
    <Skeleton type={type} rows={rows} height={height} width={width} className={className} />
  );
}

/**
 * 预设场景组件 —— 常见加载态的开箱即用变体
 */

/** 页面级加载（全屏遮罩） */
export function LoadingPage({ tip }: { tip?: string }) {
  const { t } = useTranslation();
  return <LoadingState fullscreen tip={tip ?? t('feedback.loading.page')} size="large" />;
}

/** 卡片内容加载 */
export function LoadingCard({ tip }: { tip?: string }) {
  return <LoadingState tip={tip} size="default" />;
}

/** 表格加载骨架屏 */
export function LoadingTable({ rows = 5 }: { rows?: number }) {
  const { t } = useTranslation();
  return (
    <div className="acf-fb-rows" data-testid="page-skeleton" role="status" aria-live="polite" aria-busy="true" aria-label={t('feedback.loading.ariaLabel')}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="acf-fb-row">
          <LoadingSkeleton type="circle" />
          <div className="acf-fb-row__body">
            <LoadingSkeleton type="line" rows={1} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 列表项加载骨架屏 */
export function LoadingList({ count = 3 }: { count?: number }) {
  const { t } = useTranslation();
  return (
    <div className="acf-fb-rows acf-fb-rows--list" data-testid="page-skeleton" role="status" aria-live="polite" aria-busy="true" aria-label={t('feedback.loading.ariaLabel')}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="acf-fb-row">
          <LoadingSkeleton type="avatar" />
          <div className="acf-fb-row__body">
            <LoadingSkeleton type="line" rows={2} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 表单加载骨架屏 */
export function LoadingForm({ fields = 4 }: { fields?: number }) {
  const { t } = useTranslation();
  return (
    <div className="acf-fb-form" role="status" aria-live="polite" aria-busy="true" aria-label={t('feedback.loading.ariaLabel')}>
      {Array.from({ length: fields }).map((_, i) => (
        <div key={i} className="acf-fb-form__field">
          <LoadingSkeleton type="line" rows={1} width="120px" />
          <LoadingSkeleton type="block" height={40} />
        </div>
      ))}
    </div>
  );
}
