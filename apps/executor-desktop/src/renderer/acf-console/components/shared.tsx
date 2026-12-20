/** AcfConsole 子组件共用的文案入口、状态标签与卡片外壳。 */
import React from 'react';
import { AlertCircle, Inbox, RefreshCw } from 'lucide-react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
import { Badge, Button, Card, Spinner, StatusDot, type StatusTone } from '../../ui';
import type { AcfStatusToken, ConsoleStage } from '../types';

export type AcfSectionKey = 'approvals' | 'sops' | 'executors' | 'projects';
export type ConsoleViewStage = ConsoleStage | 'loading';

/** 与原页面同一求值口径：模块加载时按 navigator.language 固定一次界面语言。 */
export const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

export function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export interface ErrorBarProps {
  message: string | null;
  onRetry?: () => void;
}

export function ErrorBar({ message, onRetry }: ErrorBarProps): React.JSX.Element | null {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft/50 px-3 py-2 text-ui-caption text-fg-primary"
    >
      <div className="flex items-center gap-2 min-w-0">
        <AlertCircle className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
        <span className="leading-snug">{message}</span>
      </div>
      {onRetry ? (
        <Button type="button" variant="ghost" size="xs" onClick={onRetry} className="shrink-0">
          {t('acfConsole.action.retry')}
        </Button>
      ) : null}
    </div>
  );
}

export interface SectionCardProps {
  title: string;
  desc?: string;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** 门禁分区隐藏「刷新」：USER 点了仍会 403，不给无效入口。 */
  refreshHidden?: boolean;
  /** 列表内容贴边渲染，消除盒中盒嵌套。 */
  flush?: boolean;
  children: React.ReactNode;
}

export function SectionCard({
  title,
  desc,
  loading,
  error,
  onRefresh,
  refreshHidden,
  flush = false,
  children,
}: SectionCardProps): React.JSX.Element {
  return (
    <Card className="overflow-hidden shadow-2xs" aria-busy={loading}>
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-3.5">
        <div className="min-w-0">
          <h3 className="text-ui-base font-semibold text-fg-primary tracking-tight">{title}</h3>
          {desc ? <p className="mt-0.5 text-ui-caption text-fg-muted leading-relaxed">{desc}</p> : null}
        </div>
        {refreshHidden ? null : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onRefresh}
            disabled={loading}
            className="shrink-0"
          >
            <RefreshCw className={`size-3${loading ? ' animate-spin' : ''}`} />
            <span>{t('acfConsole.action.refresh')}</span>
          </Button>
        )}
      </div>
      {error != null ? (
        <div className="p-4">
          <ErrorBar message={error} onRetry={onRefresh} />
        </div>
      ) : loading ? (
        <div className="flex items-center gap-2 px-5 py-6 text-ui-caption text-fg-muted" role="status">
          <Spinner size="sm" label={t('acfConsole.loading')} />
        </div>
      ) : (
        <div className={flush ? undefined : 'p-5 space-y-3'}>
          {children}
        </div>
      )}
    </Card>
  );
}

export function EmptyState({ text }: { text: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-fg-muted" role="status">
      <span className="flex size-9 items-center justify-center rounded-card bg-subtle text-fg-subtle">
        <Inbox className="size-4" aria-hidden="true" />
      </span>
      <p className="text-ui-caption text-fg-muted max-w-sm">{text}</p>
    </div>
  );
}

export interface StatusBadgeProps {
  token: AcfStatusToken;
  label: string;
}

const STATUS_TONE: Record<AcfStatusToken, StatusTone> = {
  pending: 'warning',
  granted: 'success',
  denied: 'danger',
  expired: 'neutral',
  draft: 'warning',
  published: 'success',
  deprecated: 'danger',
  online: 'success',
  offline: 'danger',
  unknown: 'neutral',
};

export function StatusBadge({ token, label }: StatusBadgeProps): React.JSX.Element {
  const tone = STATUS_TONE[token];
  return (
    <Badge tone={tone} size="sm" className="gap-1.5">
      <StatusDot tone={tone} pulse={token === 'online'} />
      <span>{label}</span>
    </Badge>
  );
}
