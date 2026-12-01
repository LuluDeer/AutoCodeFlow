import { Empty, Button } from 'antd';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './feedback/feedback.css';
import { StateBlock, type StateTone } from './feedback/StateBlock';
import { ErrorState } from './feedback/ErrorState';

/**
 * EmptyState — 统一的空状态组件（P0-2：空态与错误态标准化）
 *
 * 设计原则：
 * - 清晰的视觉层级：图标 → 标题 → 描述 → 操作
 * - 语义化：通过 title 和 description 传达明确的上下文
 * - 可操作：提供 action 属性引导用户下一步
 * - 多场景：支持无数据、搜索无结果、权限不足、错误等场景
 *
 * 样式由 feedback/feedback.css 统一管理（原 interaction-states 全局层已合并）。
 */

export interface EmptyStateProps {
  /** 空状态标题（可选，用于强调场景） */
  title?: string;
  /** 空状态描述（主要信息） */
  description?: string | ReactNode;
  /** 自定义图标（默认使用 antd Empty 的 PRESENTED_IMAGE_SIMPLE） */
  image?: ReactNode;
  /** 操作按钮（引导用户解决空态） */
  action?: ReactNode;
  /** 额外内容（如帮助链接、提示等） */
  extra?: ReactNode;
  /** 图片高度（默认 60px，大场景可用 100） */
  imageHeight?: number;
  /** 自定义类名 */
  className?: string;
  /** Optional visual tone; default `neutral`. */
  tone?: StateTone;
}

export default function EmptyState({
  title,
  description,
  image,
  action,
  extra,
  imageHeight = 60,
  className,
  tone = 'neutral',
}: EmptyStateProps) {
  return (
    <StateBlock
      className={className ? `acf-fb-empty ${className}` : 'acf-fb-empty'}
      tone={tone}
      role="status"
      ariaLive="polite"
      icon={image ?? Empty.PRESENTED_IMAGE_SIMPLE}
      iconStyle={{ height: imageHeight }}
      title={title}
      description={description}
      actions={action}
      extra={extra}
      size={imageHeight >= 100 ? 'lg' : 'md'}
    />
  );
}

/**
 * 预设场景组件 —— 常见空态的开箱即用变体。
 * 所有默认文案走 i18n；调用方仍可传 props 覆盖。
 */

/** 无数据空态 */
export function EmptyData({
  entity,
  action,
}: {
  entity?: string;
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      description={t('feedback.empty.noData', { entity: entity ?? t('feedback.empty.defaultEntity') })}
      action={action}
    />
  );
}

/** 搜索无结果空态 */
export function EmptySearch({
  keyword,
  onClear,
}: {
  keyword?: string;
  onClear?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      title={t('feedback.empty.searchNoMatch')}
      tone="info"
      description={
        keyword ? (
          <>
            {t('feedback.empty.searchPrefix')} <strong>"{keyword}"</strong> {t('feedback.empty.searchSuffix')}
          </>
        ) : (
          t('feedback.empty.searchNoMatchDesc')
        )
      }
      action={
        onClear && (
          <Button type="default" onClick={onClear}>
            {t('feedback.empty.clearFilters')}
          </Button>
        )
      }
    />
  );
}

/** 权限不足空态 */
export function EmptyPermission({ resource }: { resource?: string }) {
  const { t } = useTranslation();
  return (
    <EmptyState
      title={t('feedback.empty.permissionTitle')}
      description={t('feedback.empty.permissionDesc', { resource: resource ?? t('feedback.empty.defaultResource') })}
    />
  );
}

/** 错误空态（操作失败后的降级展示） */
export function EmptyError({
  message,
  onRetry,
}: {
  message?: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ErrorState
      title={t('feedback.empty.errorTitle')}
      description={message ?? t('feedback.empty.errorDesc')}
      onRetry={onRetry}
      retryLabel={t('feedback.error.retry')}
    />
  );
}

/** 创建引导空态（适合列表首次为空的场景） */
export function EmptyGuide({
  entity,
  description,
  onCreate,
  createLabel,
}: {
  entity: string;
  description?: string;
  onCreate?: () => void;
  createLabel?: string;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      title={t('feedback.empty.guideTitle', { entity })}
      description={description || t('feedback.empty.guideDesc', { entity })}
      imageHeight={100}
      action={
        onCreate && (
          <Button type="primary" onClick={onCreate}>
            {createLabel ?? t('feedback.empty.create')}{entity}
          </Button>
        )
      }
    />
  );
}
