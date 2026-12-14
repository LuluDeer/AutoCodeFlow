/**
 * P4-C 图详情（只读）：DAG + 节点抽屉 + 右侧 run 实例/trace 时间线。
 * 加载/空/错三态分离；403/404 分别落对应状态面板；不触发任何接管写操作。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type {
  GraphDto,
  GraphNode,
  RunDto,
  RunRow,
  TraceSpan,
} from './api';
import { useT, errText, getOrchestrationApi, isForbidden, isNotFound } from './view';
import { EmptyHint, ErrorBlock, Skeleton } from './components/Ui';
import GraphDagView from './components/GraphDagView';
import NodeDetailDrawer from './components/NodeDetailDrawer';
import RunTracePanel from './components/RunTracePanel';
import { RunStateLabel } from './components/Labels';
import './orchestration.css';

export default function OrchestrationGraphDetailPage() {
  const t = useT();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const deepLinkedRunId = searchParams.get('runId') ?? undefined;
  const highlightedNodeRunId = searchParams.get('nodeRunId') ?? undefined;

  const [graph, setGraph] = useState<GraphDto | null>(null);
  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState<unknown>(null);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);

  const [runs, setRuns] = useState<RunRow[]>([]);
  const [runsLoading, setRunsLoading] = useState(true);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>(deepLinkedRunId);
  const [runDetail, setRunDetail] = useState<RunDto | null>(null);
  const [spans, setSpans] = useState<TraceSpan[]>([]);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<unknown>(null);

  const loadGraph = useCallback(async () => {
    setGraphLoading(true);
    setGraphError(null);
    try {
      setGraph(await (await getOrchestrationApi()).getGraph(id));
    } catch (err: unknown) {
      setGraph(null);
      setGraphError(err);
    } finally {
      setGraphLoading(false);
    }
  }, [id]);

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    setRunsError(null);
    try {
      const page = await (await getOrchestrationApi()).listRuns({ graphId: id, page: 1, pageSize: 50 });
      setRuns(page.data);
    } catch (err: unknown) {
      setRuns([]);
      setRunsError(err);
    } finally {
      setRunsLoading(false);
    }
  }, [id]);

  const loadSelectedRun = useCallback(async (runId: string) => {
    setTraceLoading(true);
    setTraceError(null);
    setRunDetail(null);
    setSpans([]);
    try {
      const api = await getOrchestrationApi();
      const [run, trace] = await Promise.all([api.getRun(runId), api.getTrace(runId)]);
      setRunDetail(run);
      setSpans(trace);
    } catch (err: unknown) {
      setTraceError(err);
    } finally {
      setTraceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGraph();
    void loadRuns();
  }, [loadGraph, loadRuns]);

  useEffect(() => {
    if (!selectedRunId && runs.length > 0) setSelectedRunId(runs[0].id);
  }, [runs, selectedRunId]);

  useEffect(() => {
    if (selectedRunId) void loadSelectedRun(selectedRunId);
  }, [selectedRunId, loadSelectedRun]);

  const status = isNotFound(graphError) ? '404' : isForbidden(graphError) ? '403' : 'error';
  const title = isNotFound(graphError)
    ? t('orch.detail.notFound')
    : isForbidden(graphError)
      ? t('orch.error.forbidden')
      : t('orch.detail.loadFail');
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const nodeRuns = runDetail?.nodeRuns ?? [];

  return (
    <div className="acf-orch-page" data-testid="orch-detail-page">
      <header className="acf-orch-header">
        <div>
          <button
            type="button"
            className="acf-btn acf-btn--link"
            data-testid="orch-detail-back"
            onClick={() => navigate('/orchestration-graphs')}
          >
            {t('orch.back')}
          </button>
          <h1>{graph?.name ?? t('orch.title')}</h1>
          {graph ? (
            <p className="acf-orch-header__meta">
              <span className="acf-orch-tag">{`${t('orch.col.version')} ${graph.version}`}</span>
              <span className="acf-orch-tag">{graph.status}</span>
              <span className="acf-orch-tag">{graph.dedupeKey}</span>
              {runDetail ? <RunStateLabel state={runDetail.state} /> : null}
            </p>
          ) : null}
        </div>
      </header>

      {graphError ? (
        <ErrorBlock
          testId="orch-detail-error"
          status={status}
          title={title}
          description={errText(graphError, t('orch.detail.loadFail'))}
          onRetry={() => void loadGraph()}
          retryLabel={t('orch.refresh')}
        />
      ) : graphLoading && graph === null ? (
        <Skeleton rows={3} />
      ) : (
        <div className="acf-orch-layout">
          <section className="acf-orch-card" data-testid="orch-dag-card">
            <h2>{t('orch.detail.section.graph')}</h2>
            {nodes.length === 0 ? (
              <div data-testid="orch-dag-empty">
                <EmptyHint text={t('orch.detail.empty.nodes')} />
              </div>
            ) : (
              <GraphDagView
                nodes={nodes}
                edges={edges}
                nodeRuns={nodeRuns}
                selectedNodeId={selectedNode?.id}
                onSelectNode={setSelectedNode}
              />
            )}
            {edges.length === 0 ? (
              <p className="acf-orch-panel__hint" data-testid="orch-edges-empty">{t('orch.detail.empty.edges')}</p>
            ) : null}
          </section>

          <RunTracePanel
            runs={runs}
            selectedRunId={selectedRunId}
            onSelectRun={setSelectedRunId}
            runDetail={runDetail}
            spans={spans}
            runsLoading={runsLoading}
            runsError={runsError}
            onRetryRuns={() => void loadRuns()}
            traceLoading={traceLoading}
            traceError={traceError}
            onRetryTrace={() => selectedRunId && void loadSelectedRun(selectedRunId)}
            highlightedNodeRunId={highlightedNodeRunId}
          />
        </div>
      )}

      <NodeDetailDrawer node={selectedNode} nodeRuns={nodeRuns} onClose={() => setSelectedNode(null)} />
    </div>
  );
}
