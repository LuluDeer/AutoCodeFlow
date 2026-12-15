/**
 * P4-C run 深链页：人工接管入口骨架的落地位置（?nodeRunId=<id> 高亮）。
 * 只展示 GET /orchestration-runs/:id 与 /trace 的只读结果；不调用 pause/retry/takeover。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type {
  RunDto,
  RunRow,
  TraceSpan,
} from './api';
import { useT, errText, getOrchestrationApi, isForbidden, isNotFound } from './view';
import { ErrorBlock, Skeleton } from './components/Ui';
import RunTracePanel from './components/RunTracePanel';
import './orchestration.css';

export default function OrchestrationRunPage() {
  const t = useT();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const highlightedNodeRunId = searchParams.get('nodeRunId') ?? undefined;
  const [run, setRun] = useState<RunDto | null>(null);
  const [spans, setSpans] = useState<TraceSpan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const api = await getOrchestrationApi();
      const [detail, trace] = await Promise.all([api.getRun(id), api.getTrace(id)]);
      setRun(detail);
      setSpans(trace);
    } catch (err: unknown) {
      setRun(null);
      setSpans([]);
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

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

      {error ? (
        <ErrorBlock
          testId="orch-run-error"
          status={isNotFound(error) ? '404' : isForbidden(error) ? '403' : 'error'}
          title={isNotFound(error)
            ? t('orch.detail.notFound')
            : isForbidden(error) ? t('orch.error.forbidden') : t('orch.detail.loadFail')}
          description={errText(error, t('orch.detail.loadFail'))}
          onRetry={() => void load()}
          retryLabel={t('orch.refresh')}
        />
      ) : loading ? (
        <Skeleton rows={4} />
      ) : (
        <RunTracePanel
          runs={runRow ? [runRow] : []}
          selectedRunId={run?.id}
          onSelectRun={() => undefined}
          runDetail={run}
          spans={spans}
          highlightedNodeRunId={highlightedNodeRunId}
          onNodeRunCreated={() => void load()}
        />
      )}
    </div>
  );
}
