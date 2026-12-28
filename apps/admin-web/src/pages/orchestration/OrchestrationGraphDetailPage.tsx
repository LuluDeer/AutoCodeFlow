/**
 * P4-C 图详情：DAG + 节点抽屉（含人工干预动作）+ 右侧 run 实例/trace 时间线。
 * 加载/空/错三态分离；403/404 分别落对应状态面板。
 *
 * 写面有两处：抽屉里的节点级干预动作，与运行面板里的 run 级动作条
 * （pause/resume/cancel，按 run.state 门控）。两者共用一条收口：成功由
 * onActionDone / onRunRefetch 重拉图/run/trace（不做乐观更新），失败由
 * onActionError / onRunError 落到顶部错误条——已渲染的读模型一律不动，避免
 * 「请求失败但界面已经变成成功态」这种不可复现的状态。
 */
import { lazy, Suspense, useEffect, useReducer, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { GraphDto, RunDto, RunRow } from './api';
import { useRunTrace } from './useRunTrace';
import { useT, errText, getOrchestrationApi, isForbidden, isNotFound, bannerText } from './view';
import { EmptyHint, ErrorBlock, Skeleton } from './components/Ui';
import GraphAuthoring, { type GraphAuthoringHandle } from './components/GraphAuthoring';
import GraphDagView from './components/GraphDagView';
import NodeDetailDrawer from './components/NodeDetailDrawer';
import RunTracePanel from './components/RunTracePanel';
import { GraphStatusLabel, RunStateLabel } from './components/Labels';
import './orchestration.css';

const OrchestrationRevisionDiffDrawer = lazy(
  () => import('./components/OrchestrationRevisionDiffDrawer'),
);

export default function OrchestrationGraphDetailPage() {
  const { id = '' } = useParams();
  return <GraphDetail key={id} id={id} />;
}

function GraphDetail({ id }: { id: string }) {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const highlightedNodeRunId = searchParams.get('nodeRunId') ?? undefined;

  const [graphRevision, loadGraph] = useReducer((n: number) => n + 1, 0);
  const [graph, setGraph] = useState<GraphDto | null>(null);
  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState<unknown>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  /** 空图 CTA 与工具条共用同一个作者表单（GraphAuthoring 暴露 openAddNode）。 */
  const authoringRef = useRef<GraphAuthoringHandle | null>(null);

  const [runsRevision, loadRuns] = useReducer((n: number) => n + 1, 0);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [runsLoading, setRunsLoading] = useState(true);
  const [runsError, setRunsError] = useState<unknown>(null);
  const [defaultRunId, setDefaultRunId] = useState<string>();
  const selectedRunId = searchParams.get('runId') || defaultRunId;
  const { run: runDetail, spans, loading: traceLoading, error: traceError, refetch } =
    useRunTrace(selectedRunId, id);
  /**
   * 人工干预失败**原始错误**：只驱动顶部错误条，不参与任何读模型（旧数据保留）。
   * 节点级干预仍交回已解析字符串（既有口径），`bannerText` 对两种形态都成立；
   * 存原始错误的那一路在渲染期解析 ⇒ 语言热切换后错误条会重译。
   */
  const [actionError, setActionError] = useState<unknown>(null);
  /** 错误条落点：确认框失败后关闭，焦点必须有去处，否则键盘位置掉到 BODY。 */
  const bannerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (actionError) bannerRef.current?.focus();
  }, [actionError]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setGraphLoading(true);
    setGraphError(null);
    void (async () => {
      try {
        const api = await getOrchestrationApi();
        if (signal.aborted) return;
        const detail = await api.getGraph(id, signal);
        if (detail.id !== id) throw new Error();
        if (!signal.aborted) setGraph(detail);
      } catch (err: unknown) {
        if (signal.aborted) return;
        setGraph(null);
        setGraphError(err);
      } finally {
        if (!signal.aborted) setGraphLoading(false);
      }
    })();
    return () => controller.abort();
  }, [id, graphRevision]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setRunsLoading(true);
    setRunsError(null);
    void (async () => {
      try {
        const api = await getOrchestrationApi();
        if (signal.aborted) return;
        const page = await api.listRuns({ graphId: id, page: 1, pageSize: 50 }, signal);
        if (signal.aborted) return;
        const rows = page.data.filter((row) => row.graphId === id);
        setRuns(rows);
        // 默认项只初始化一次，写后列表重排不能带走当前选择和焦点。
        setDefaultRunId((prev) => prev ?? rows[0]?.id);
      } catch (err: unknown) {
        if (signal.aborted) return;
        setRuns([]);
        setRunsError(err);
      } finally {
        if (!signal.aborted) setRunsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [id, runsRevision]);

  useEffect(() => {
    setActionError(null);
  }, [selectedRunId]);

  const selectRun = (runId: string) => {
    if (runId === selectedRunId) return;
    const next = new URLSearchParams(searchParams);
    next.set('runId', runId);
    next.delete('nodeRunId');
    setSearchParams(next);
  };

  /** 闸门 409 也会在显示错误条后重拉，不能在此清除刚收到的错误。 */
  const refetchAfterIntervention = () => {
    loadGraph();
    loadRuns();
    refetch();
  };

  /** 作者流写成功：重拉图与 run 列表（成功判据是 2xx + 重拉，不做乐观更新）。 */
  const refetchAfterAuthoring = () => {
    loadGraph();
    loadRuns();
  };

  /**
   * run 启动成功：切到新 run（useRunTrace 随后按 runId 重拉详情与 trace）。
   * 图 / run 列表的重拉由 GraphAuthoring 的 onChanged 统一触发，这里不重复发请求。
   */
  const handleRunStarted = (created: RunDto) => {
    setDefaultRunId(created.id);
    selectRun(created.id);
  };

  const status = isNotFound(graphError) ? '404' : isForbidden(graphError) ? '403' : 'error';
  const title = isNotFound(graphError)
    ? t('orch.detail.notFound')
    : isForbidden(graphError)
      ? t('orch.error.forbidden')
      : t('orch.detail.loadFail');
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const nodeRuns = runDetail?.nodeRuns ?? [];
  const selectedNode = nodes.find((node) => node.id === selectedNodeId) ?? null;

  return (
    <div className="acf-orch-page" data-testid="orch-detail-page" tabIndex={-1}>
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
              <span className="acf-orch-tag"><GraphStatusLabel status={graph.status} /></span>
              <span className="acf-orch-tag">{graph.dedupeKey}</span>
              {runDetail ? <RunStateLabel state={runDetail.state} /> : null}
              <button
                type="button"
                className="acf-btn"
                data-testid="orch-revisions-btn"
                onClick={() => setRevisionsOpen(true)}
              >
                {t('orch.col.version')} Diff / Rollback
              </button>
            </p>
          ) : null}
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
              fallback: t('orch.intervention.error.fallback'),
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

      {graphError ? (
        <ErrorBlock
          testId="orch-detail-error"
          status={status}
          title={title}
          description={errText(graphError, t('orch.detail.loadFail'))}
          onRetry={loadGraph}
          retryLabel={t('orch.refresh')}
        />
      ) : graphLoading && graph === null ? (
        <Skeleton rows={3} />
      ) : (
        <div className="acf-orch-layout">
          <section className="acf-orch-card" data-testid="orch-dag-card">
            <div className="acf-orch-card__head">
              <h2>{t('orch.detail.section.graph')}</h2>
              {graph ? (
                <GraphAuthoring
                  ref={authoringRef}
                  graphId={id}
                  graphVersion={graph.version}
                  nodes={nodes}
                  onChanged={refetchAfterAuthoring}
                  onRunStarted={handleRunStarted}
                />
              ) : null}
            </div>
            {nodes.length === 0 ? (
              <div className="acf-orch-empty-state" data-testid="orch-dag-empty">
                <EmptyHint text={t('orch.detail.empty.nodes')} />
                <p className="acf-orch-empty-state__hint">{t('orch.detail.empty.startHint')}</p>
                {graph ? (
                  <button
                    type="button"
                    className="acf-btn acf-btn--primary"
                    data-testid="orch-dag-empty-add-node"
                    onClick={() => authoringRef.current?.openAddNode()}
                  >
                    {t('orch.detail.empty.addFirstNode')}
                  </button>
                ) : null}
              </div>
            ) : (
              <GraphDagView
                nodes={nodes}
                edges={edges}
                nodeRuns={nodeRuns}
                selectedNodeId={selectedNode?.id}
                onSelectNode={(node) => setSelectedNodeId(node.id)}
              />
            )}
            {edges.length === 0 ? (
              <p className="acf-orch-panel__hint" data-testid="orch-edges-empty">{t('orch.detail.empty.edges')}</p>
            ) : null}
          </section>

          <RunTracePanel
            runs={runs}
            selectedRunId={selectedRunId}
            onSelectRun={selectRun}
            runDetail={runDetail}
            spans={spans}
            runsLoading={runsLoading}
            runsError={runsError}
            onRetryRuns={loadRuns}
            traceLoading={traceLoading}
            traceError={traceError}
            onRetryTrace={refetch}
            highlightedNodeRunId={highlightedNodeRunId}
            onNodeRunCreated={refetchAfterIntervention}
            onRunRefetch={refetchAfterIntervention}
            onRunError={setActionError}
          />
        </div>
      )}

      <NodeDetailDrawer
        node={selectedNode}
        nodeRuns={nodeRuns}
        runDetail={runDetail}
        onClose={() => setSelectedNodeId(undefined)}
        onActionDone={refetchAfterIntervention}
        onActionError={setActionError}
      />
      {revisionsOpen && graph ? (
        <Suspense fallback={null}>
          <OrchestrationRevisionDiffDrawer
            open
            graphId={graph.id}
            graphName={graph.name}
            currentVersion={graph.version}
            onClose={() => setRevisionsOpen(false)}
            onRolledBack={refetchAfterAuthoring}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
