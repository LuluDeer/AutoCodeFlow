import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Result, Spin } from 'antd';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { client } from '../../api/client';
import type { ListSavedViewsResponse } from '../../api/savedViews';
import ExecutionsPage from '../ExecutionsPage';
import { parseSharedExecutionViewLink, resolveSharedExecutionViewLink } from './sharedExecutionViewLink';

type LoadState = 'loading' | 'unavailable' | 'retryable';

function isUnavailable(error: unknown): boolean {
  const http = error as { __status?: number; response?: { status?: number } } | null;
  const status = http?.__status ?? http?.response?.status;
  return status === 400 || status === 403 || status === 404;
}

function SharedViewStatus({ state, onExit, onRetry }: {
  state: LoadState;
  onExit: () => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const exit = <Button data-testid="shared-execution-view-exit" onClick={onExit}>{t('execs.sharedView.exit')}</Button>;
  if (state === 'loading') {
    return (
      <div className="cx-page">
        <Result
          icon={<Spin />}
          title={<span role="status" data-testid="shared-execution-view-loading">{t('execs.sharedView.loading')}</span>}
          extra={exit}
        />
      </div>
    );
  }
  const retryable = state === 'retryable';
  return (
    <div className="cx-page">
      <Result
        status={retryable ? 'error' : 'warning'}
        title={retryable
          ? <span role="alert" data-testid="shared-execution-view-retryable">{t('execs.sharedView.retryable')}</span>
          : <span role="alert" data-testid="shared-execution-view-unavailable">{t('execs.sharedView.unavailable')}</span>}
        extra={(
          <>
            {retryable && <Button type="primary" data-testid="shared-execution-view-retry" onClick={onRetry}>{t('execs.sharedView.retry')}</Button>}
            {exit}
          </>
        )}
      />
    </div>
  );
}

function ResolveSharedView({ projectId, savedViewId }: { projectId: string; savedViewId: string }) {
  const navigate = useNavigate();
  const [state, setState] = useState<LoadState>('loading');
  const [attempt, setAttempt] = useState(0);
  const request = useRef<AbortController | null>(null);

  // A different location unmounts this resolver. Clean up at commit (before a
  // late response could navigate), even when the transport ignores abort.
  useLayoutEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    // Same read contract as listSavedViews, but this route owns a generic error
    // state: do not show the transport's business-message toast for this request.
    void client.get<ListSavedViewsResponse>('/saved-views', {
      params: { surface: 'executions', scope: 'team', projectId },
      signal,
      skipGlobalToast: true,
    }).then((response) => {
      if (signal.aborted) return;
      const to = resolveSharedExecutionViewLink({ kind: 'shared', projectId, savedViewId }, response);
      if (to) void navigate(to, { replace: true });
      else setState('unavailable');
    }).catch((error: unknown) => {
      if (!signal.aborted) setState(isUnavailable(error) ? 'unavailable' : 'retryable');
    });
    return () => controller.abort();
  }, [attempt, navigate, projectId, savedViewId]);

  return (
    <SharedViewStatus
      state={state}
      onExit={() => {
        request.current?.abort();
        void navigate('/executions', { replace: true });
      }}
      onRetry={() => {
        setState('loading');
        setAttempt((previous) => previous + 1);
      }}
    />
  );
}

export default function SharedExecutionViewRoute() {
  const location = useLocation();
  const navigate = useNavigate();
  const link = parseSharedExecutionViewLink(new URLSearchParams(location.search));
  if (link.kind === 'plain') return <ExecutionsPage />;
  if (link.kind === 'invalid') {
    return <SharedViewStatus state="unavailable" onExit={() => void navigate('/executions', { replace: true })} />;
  }
  return <ResolveSharedView key={location.key} projectId={link.projectId} savedViewId={link.savedViewId} />;
}
