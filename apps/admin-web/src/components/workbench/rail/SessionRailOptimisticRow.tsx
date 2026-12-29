/**
 * R16 · 会话栏乐观占位行（「会话初始化中」/ 失败态）。
 *
 * 与真会话行同高、同时间位置（置于会话列表顶部 = 最新时间槽），
 * 真会话到达后原地替换不跳动；按钮均 ≥24×24 CSS px，视觉消费现有 token。
 */
import { useTranslation } from 'react-i18next';
import { CloseOutlined, ReloadOutlined } from '@ant-design/icons';
import type { OptimisticSessionPlaceholder } from './useOptimisticSessionPlaceholder';
import './rail-w59.css';

export interface SessionRailOptimisticRowProps {
  placeholder: OptimisticSessionPlaceholder;
}

export function SessionRailOptimisticRow({ placeholder }: SessionRailOptimisticRowProps) {
  const { t } = useTranslation();
  if (placeholder.phase === 'none') return null;
  const failed = placeholder.phase === 'failed';
  return (
    <div
      className={`acf-w59-optimistic-row${failed ? ' acf-w59-optimistic-row--failed' : ''}`}
      data-testid="workbench-rail-optimistic-row"
      data-phase={placeholder.phase}
      role={failed ? 'alert' : 'status'}
      aria-label={t('workbench.rail.placeholder.aria')}
    >
      <span className="acf-w59-optimistic-dot" aria-hidden="true" />
      <span className="acf-w59-optimistic-label">
        {failed
          ? t('workbench.rail.placeholder.failed')
          : t('workbench.rail.placeholder.initializing')}
      </span>
      {failed ? (
        <span className="acf-w59-optimistic-actions">
          <button
            type="button"
            className="acf-w59-optimistic-action"
            data-testid="workbench-rail-optimistic-retry"
            aria-label={t('workbench.rail.placeholder.retry')}
            onClick={placeholder.retry}
          >
            <ReloadOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            className="acf-w59-optimistic-action"
            data-testid="workbench-rail-optimistic-dismiss"
            aria-label={t('workbench.rail.placeholder.dismiss')}
            onClick={placeholder.dismiss}
          >
            <CloseOutlined aria-hidden="true" />
          </button>
        </span>
      ) : null}
    </div>
  );
}
