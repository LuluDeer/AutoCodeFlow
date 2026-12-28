/**
 * run 深链页：?nodeRunId=<id> 定位节点，待处置节点可在行内打开干预确认框。
 * run 级动作条独立按 run.state 门控，不代替节点级操作。
 *
 * 失败语义与详情页同口径：动作失败只落到顶部错误条（role=alert），已渲染的
 * run/trace 一律不动；成功则由服务端 2xx 触发重拉，不做乐观更新。
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { RunRow } from './api';
import { useRunTrace } from './useRunTrace';
import { useT, errText, isForbidden, isNotFound, bannerText } from './view';
import { ErrorBlock, Skeleton } from './components/Ui';
import RunTracePanel from './components/RunTracePanel';
import './orchestration.css';

const RunSwimlaneTimeline = lazy(
  () => import('./components/RunSwimlaneTimeline'),
);

export default function OrchestrationRunPage() {
  const { id = '' } = useParams();
  return <RunDetail key={id} id={id} />;
}

function RunDetail({ id }: { id: string }) {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const highlightedNodeRunId = searchParams.get('nodeRunId') ?? undefined;
  const { run, spans, loading, error, refetch } = useRunTrace(id);
  /**
   * run 级动作失败**原始错误**：只驱动顶部错误条，不参与任何读模型（旧数据保留）。
   * 存原始错误而不是已解析文案——解析放到渲染期，语言热切换后错误条会重译。
   */
  const [actionError, setActionError] = useState<unknown>(null);
  /** 错误条落点：确认框失败后关闭，焦点必须有去处，否则键盘位置掉到 BODY。 */
  const bannerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (actionError) bannerRef.current?.focus();
  }, [actionError]);

  useEffect(() => {
    setActionError(null);
  }, [highlightedNodeRunId]);

  const afterAction = () => {
    setActionError(null);
    refetch();
  };

  const runRow: RunRow | null = run
    ? {
        id: run.id,
        graphId: run.graphId,
        traceId: run.traceId,
        createdAt: run.createdAt,
        status: run.state,
      }
    : null;

  return (
    <div className="acf-orch-page" data-testid="orch-run-page">
      <header className="acf-orch-header">
        <div>
          <button
            type="button"
            className="acf-btn acf-btn--link"
            data-testid="orch-run-back"
            onClick={() => navigate('/orchestration-graphs')}
          >
            {t('orch.back')}
          </button>
          <h1>{t('orch.run.nodeRuns')}</h1>
          <p>{run?.id ?? ''}</p>
        </div>
      </header>

      {actionError ? (
        <div
          ref={bannerRef}
          tabIndex={-1}
          className="acf-orch-banner"
          role="alert"
          data-testid="orch-action-error"
        >
          <span className="acf-orch-banner__text">
            {bannerText(actionError, {
              forbidden: t('orch.runAction.error.forbidden'),
              conflict: t('orch.runAction.error.conflict'),
              notFound: t('orch.runAction.error.notFound'),
              fallback: t('orch.runAction.error.fallback'),
            })}
          </span>
          <button
            type="button"
            className="acf-btn acf-btn--link"
            data-testid="orch-action-error-dismiss"
            onClick={() => setActionError(null)}
          >
            {t('orch.intervention.error.dismiss')}
          </button>
        </div>
      ) : null}

      {error ? (
        <ErrorBlock
          testId="orch-run-error"
          status={isNotFound(error) ? '404' : isForbidden(error) ? '403' : 'error'}
          title={isNotFound(error)
            ? t('orch.detail.notFound')
            : isForbidden(error) ? t('orch.error.forbidden') : t('orch.detail.loadFail')}
          description={errText(error, t('orch.detail.loadFail'))}
          onRetry={refetch}
          retryLabel={t('orch.refresh')}
        />
      ) : loading && run === null ? (
        <Skeleton rows={4} />
      ) : run ? (
        <>
          <RunTracePanel
            runs={runRow ? [runRow] : []}
            selectedRunId={id}
            onSelectRun={() => undefined}
            runDetail={run}
            spans={spans}
            highlightedNodeRunId={highlightedNodeRunId}
            nodeIntervention={{ onRefetch: afterAction, onError: setActionError }}
            onNodeRunCreated={afterAction}
            onRunRefetch={afterAction}
            onRunError={setActionError}
          />
          <Suspense fallback={null}>
            <RunSwimlaneTimeline
              runId={run.id}
              highlightedNodeRunId={highlightedNodeRunId}
            />
          </Suspense>
        </>
      ) : null}
    </div>
  );
}
