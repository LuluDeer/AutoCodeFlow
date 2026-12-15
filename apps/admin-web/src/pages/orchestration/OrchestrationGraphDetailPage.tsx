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
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type {
  GraphDto,
  GraphNode,
  RunDto,
  RunRow,
  TraceSpan,
} from './api';
import { useT, errText, getOrchestrationApi, isForbidden, isNotFound, bannerText } from './view';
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

  /**
   * `keepContent` 只给「写操作成功后的重拉」用：保留已渲染的 run/节点实例，
   * 避免运行面板（含 run 级动作条的触发按钮）在重拉期间被卸载——否则确认框关闭
   * 时焦点归还的目标已经不在文档里，键盘位置会掉到 BODY。切换 run 仍然先清空。
   */
  const loadSelectedRun = useCallback(async (runId: string, keepContent = false) => {
    setTraceLoading(true);
    setTraceError(null);
    if (!keepContent) {
      setRunDetail(null);
      setSpans([]);
    }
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

  /** 干预成功后的读模型重拉：图 + run 列表 + 选中 run 详情 + trace 一起刷新。 */
  const refetchAfterIntervention = useCallback(() => {
    void loadGraph();
    void loadRuns();
    if (selectedRunId) void loadSelectedRun(selectedRunId, true);
  }, [loadGraph, loadRuns, loadSelectedRun, selectedRunId]);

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
              <span className="acf-orch-tag">{graph.status}</span>
              <span className="acf-orch-tag">{graph.dedupeKey}</span>
              {runDetail ? <RunStateLabel state={runDetail.state} /> : null}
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
            onNodeRunCreated={refetchAfterIntervention}
            onRunRefetch={refetchAfterIntervention}
            onRunError={setActionError}
          />
        </div>
      )}

      <NodeDetailDrawer
        node={selectedNode}
        nodeRuns={nodeRuns}
        runId={selectedRunId}
        onClose={() => setSelectedNode(null)}
        onActionDone={refetchAfterIntervention}
        onActionError={setActionError}
      />
    </div>
  );
}
