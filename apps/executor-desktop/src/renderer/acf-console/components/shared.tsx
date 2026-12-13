/** AcfConsole 子组件共用的文案入口、状态标签与卡片外壳。 */
import React from 'react';
import { createCfgTexts, resolveRendererLocale } from '../../i18n';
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
    <div className="acfc-error" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="acfc-btn acfc-btn-ghost" onClick={onRetry}>
          {t('acfConsole.action.retry')}
        </button>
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
  children: React.ReactNode;
}

export function SectionCard({
  title,
  desc,
  loading,
  error,
  onRefresh,
  refreshHidden,
  children,
}: SectionCardProps): React.JSX.Element {
  return (
    <section className="acfc-card" aria-busy={loading}>
      <div className="acfc-card-head">
        <div>
          <h3>{title}</h3>
          {desc ? <p className="acfc-card-desc">{desc}</p> : null}
        </div>
        {refreshHidden ? null : (
          <button type="button" className="acfc-btn acfc-btn-ghost" onClick={onRefresh} disabled={loading}>
            {t('acfConsole.action.refresh')}
          </button>
        )}
      </div>
      <ErrorBar message={error} onRetry={onRefresh} />
      {error != null ? null : loading ? <p className="acfc-loading" role="status">{t('acfConsole.loading')}</p> : children}
    </section>
  );
}

export interface StatusBadgeProps {
  token: AcfStatusToken;
  label: string;
}

export function StatusBadge({ token, label }: StatusBadgeProps): React.JSX.Element {
  return <span className={`acfc-badge acfc-badge--${token}`}>{label}</span>;
}
