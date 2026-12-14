import type { ReactNode } from 'react';
import { Alert, Button } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import StateError from '../../../components/StateError';
import PageSkeleton from '../../../components/PageSkeleton';

export interface PanelFrameProps {
  testId: string;
  error: unknown;
  staleError?: boolean;
  loading: boolean;
  rows: number;
  skeletonRows?: number;
  onRetry: () => void;
  onDismissStale?: () => void;
  refreshLabel?: ReactNode;
  children: ReactNode;
}

/** 四面板共用骨架：三态不叠加；有旧数据时错误退化为 banner。 */
export default function PanelFrame({
  testId, error, staleError = false, loading, rows, skeletonRows = 6,
  onRetry, onDismissStale, refreshLabel, children,
}: PanelFrameProps) {
  const { t } = useTranslation();
  return (
    <div data-testid={testId}>
      {error !== null && error !== undefined && staleError ? (
        <Alert
          type="warning"
          showIcon
          banner
          data-testid={`${testId}-stale-error`}
          title={t('workbench.cockpit.staleNotice')}
          action={
            <Button size="small" onClick={onRetry}>{t('workbench.action.retry')}</Button>
          }
          closable
          onClose={onDismissStale}
        />
      ) : null}
      {error !== null && error !== undefined && !staleError ? (
        <StateError
          error={error}
          title={t('workbench.cockpit.panelError')}
          onRetry={onRetry}
        />
      ) : rows === 0 && loading ? (
        <PageSkeleton variant="table" rows={skeletonRows} />
      ) : (
        <>
          {refreshLabel ? (
            <div style={{ marginBottom: 'var(--acf-space-3)' }}>{refreshLabel}</div>
          ) : null}
          {children}
        </>
      )}
      {loading && !staleError && error === null && rows > 0 ? (
        <span role="status" aria-live="polite" aria-busy="true">
          <ReloadOutlined aria-hidden /> {t('workbench.cockpit.refreshing')}
        </span>
      ) : null}
    </div>
  );
}
