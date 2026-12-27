// ALLOW: Wave 44–58 功能与测试集中本文件（InvestigationGraphTab@L191 函数体 728 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 FE-4 — Zero-Dependency Interactive SVG Investigation Mind-Map Tab.
 *
 * Pairs with Wave 57 BE-12:
 *  - `GET  /api/agent/plan-crew/sessions/:sessionId/mind-map-footer?maxTokens=300`
 *  - `POST /api/agent/plan-crew/sessions/:sessionId/mind-map/ops`
 *
 * Capabilities:
 *  - Layered SVG DAG/tree of investigation hypotheses (`open | verified | solved | refuted`)
 *    with mouse + keyboard navigation and zoom controls;
 *  - Status filter pills with live node counts;
 *  - Compact live-footer token count badge (`estimatedTokens / maxTokens`) + expandable preview;
 *  - Click-node-to-jump-step callback (`onJumpToStep(seq)`) whenever a node references a step;
 *  - 1-click "Mark Refuted" & "Add Branch" operator actions persisted via `/mind-map/ops`;
 *  - Strictly stale-session safe: immediately clears state and aborts requests on session change.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Alert, Button, Empty, Input, Skeleton, Tooltip } from 'antd';
import {
  AimOutlined,
  BranchesOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import { applyMindMapOps, fetchMindMapFooter } from '../../api/planCrewMindMap';
import {
  INVESTIGATION_MIND_MAP_STATUSES,
  MIND_MAP_DEFAULT_MAX_TOKENS,
  computeInvestigationGraphLayout,
  extractStepSeqFromNode,
  isPlanCrewUuid,
  truncateSvgLabel,
  type InvestigationGraphTabProps,
  type InvestigationMindMapFilter,
  type InvestigationMindMapStatus,
  type MindMapFooterResponse,
} from './planCrewMindMapTypes';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { message } from '../../utils/toast';
import './plan-crew-mindmap.css';

type LocaleKey = 'zh' | 'en';

interface GraphCopy {
  title: string;
  noSession: string;
  loadFailed: string;
  retry: string;
  refresh: string;
  emptyGraph: string;
  emptyFiltered: string;
  goalLabel: string;
  tokenBadge: (used: number, max: number) => string;
  tokenBadgeTooltip: string;
  toggleFooterPreview: string;
  addBranchBtn: string;
  addBranchTitle: string;
  branchTitlePlaceholder: string;
  branchBodyPlaceholder: string;
  branchParentHint: (parentTitle: string) => string;
  branchRootHint: string;
  branchSubmitBtn: string;
  branchCancelBtn: string;
  markRefutedBtn: string;
  markVerifiedBtn: string;
  markSolvedBtn: string;
  jumpToStepBtn: (seq: number) => string;
  stepTag: (seq: number) => string;
  degradedNotice: string;
  refutedToast: string;
  statusUpdatedToast: string;
  branchAddedToast: string;
  svgAriaLabel: string;
  zoomInAria: string;
  zoomOutAria: string;
  zoomResetAria: string;
  filterAll: string;
  statusLabel: Record<InvestigationMindMapStatus, string>;
}

const COPY: Record<LocaleKey, GraphCopy> = {
  zh: {
    title: '探索假设图谱',
    noSession: '请选择一个有效会话以查看探索假设图谱。',
    loadFailed: '加载探索假设图谱失败',
    retry: '重试',
    refresh: '刷新',
    emptyGraph: '当前会话尚无探索假设节点，可点击「添加分支」手动记录首条假设。',
    emptyFiltered: '当前筛选条件下没有匹配的假设节点。',
    goalLabel: '目标',
    tokenBadge: (u, m) => `${u}/${m} tokens`,
    tokenBadgeTooltip: '点击展开或收起注入 Agent 上下文的压缩尾注预览',
    toggleFooterPreview: '尾注预览',
    addBranchBtn: '添加分支',
    addBranchTitle: '新建探索假设分支',
    branchTitlePlaceholder: '假设标题（必填，如：检查连接池泄漏路径）',
    branchBodyPlaceholder: '可选：补充观察线索或待验证问题...',
    branchParentHint: (p) => `挂载于父节点：${p}`,
    branchRootHint: '作为顶层根节点添加',
    branchSubmitBtn: '确认添加',
    branchCancelBtn: '取消',
    markRefutedBtn: '标记证伪',
    markVerifiedBtn: '标记已验证',
    markSolvedBtn: '标记已解决',
    jumpToStepBtn: (seq) => `定位步骤 #${seq}`,
    stepTag: (seq) => `#${seq}`,
    degradedNotice: '探索图存储暂时降级，当前展示空图快照。',
    refutedToast: '已将该假设标记为证伪。',
    statusUpdatedToast: '已更新节点状态。',
    branchAddedToast: '已添加新的探索分支节点。',
    svgAriaLabel: '会话探索假设有向图',
    zoomInAria: '放大画布',
    zoomOutAria: '缩小画布',
    zoomResetAria: '重置缩放',
    filterAll: '全部',
    statusLabel: {
      open: '待验证',
      verified: '已验证',
      solved: '已解决',
      refuted: '已证伪',
    },
  },
  en: {
    title: 'Investigation Mind-Map',
    noSession: 'Select a valid session to view the investigation mind-map.',
    loadFailed: 'Failed to load investigation mind-map',
    retry: 'Retry',
    refresh: 'Refresh',
    emptyGraph: 'No investigation hypotheses recorded yet. Click Add Branch to create one.',
    emptyFiltered: 'No hypothesis nodes match the active status filter.',
    goalLabel: 'Goal',
    tokenBadge: (u, m) => `${u}/${m} tok`,
    tokenBadgeTooltip: 'Click to toggle the token-bounded live footer preview',
    toggleFooterPreview: 'Footer Preview',
    addBranchBtn: 'Add Branch',
    addBranchTitle: 'New Investigation Branch',
    branchTitlePlaceholder: 'Hypothesis title (required, e.g. Check pool leak path)',
    branchBodyPlaceholder: 'Optional notes, evidence, or verification question...',
    branchParentHint: (p) => `Branching under: ${p}`,
    branchRootHint: 'Adding as a root hypothesis node',
    branchSubmitBtn: 'Create Branch',
    branchCancelBtn: 'Cancel',
    markRefutedBtn: 'Mark Refuted',
    markVerifiedBtn: 'Mark Verified',
    markSolvedBtn: 'Mark Solved',
    jumpToStepBtn: (seq) => `Jump to Step #${seq}`,
    stepTag: (seq) => `#${seq}`,
    degradedNotice: 'Mind-map storage is currently degraded; showing an empty snapshot.',
    refutedToast: 'Hypothesis marked as refuted.',
    statusUpdatedToast: 'Node status updated.',
    branchAddedToast: 'Investigation branch added.',
    svgAriaLabel: 'Session investigation hypothesis DAG',
    zoomInAria: 'Zoom in',
    zoomOutAria: 'Zoom out',
    zoomResetAria: 'Reset zoom',
    filterAll: 'All',
    statusLabel: {
      open: 'Open',
      verified: 'Verified',
      solved: 'Solved',
      refuted: 'Refuted',
    },
  },
};

const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.5;
const ZOOM_STEP = 0.15;

export function InvestigationGraphTab({
  sessionId,
  onJumpToStep,
  maxTokens = MIND_MAP_DEFAULT_MAX_TOKENS,
  readOnly = false,
  refreshKey,
  onGraphChange,
}: InvestigationGraphTabProps) {
  const { i18n } = useTranslation();
  const lang: LocaleKey = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en')
    ? 'en'
    : 'zh';
  const copy = COPY[lang];

  const validSessionId = isPlanCrewUuid(sessionId) ? sessionId.trim() : null;
  const raceGuard = useRaceGuard();
  const prevSessionRef = useRef<string | null>(validSessionId);

  const [graph, setGraph] = useState<MindMapFooterResponse | null>(null);
  const [graphSessionId, setGraphSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [mutatingOp, setMutatingOp] = useState<'status' | 'branch' | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [statusFilter, setStatusFilter] = useState<InvestigationMindMapFilter>('all');
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [showFooterPreview, setShowFooterPreview] = useState(false);

  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const [branchTitle, setBranchTitle] = useState('');
  const [branchBody, setBranchBody] = useState('');

  // ── Stale-Session Safe Graph Fetch ───────────────────────────────────────
  useEffect(() => {
    if (prevSessionRef.current !== validSessionId) {
      prevSessionRef.current = validSessionId;
      setGraph(null);
      setGraphSessionId(null);
      setErrorText(null);
      setMutationError(null);
      setStatusFilter('all');
      setSelectedNodeKey(null);
      setBranchFormOpen(false);
      setBranchTitle('');
      setBranchBody('');
      setShowFooterPreview(false);
      setZoom(1);
    }

    if (!validSessionId) {
      raceGuard.next();
      setLoading(false);
      return;
    }

    const seq = raceGuard.next();
    const controller = new AbortController();
    setLoading(true);
    setErrorText(null);

    fetchMindMapFooter(validSessionId, maxTokens, {
      signal: controller.signal,
      skipGlobalToast: true,
    })
      .then((res) => {
        if (!raceGuard.isLatest(seq)) return;
        setGraph(res);
        setGraphSessionId(validSessionId);
        onGraphChange?.(res);
      })
      .catch((err: unknown) => {
        if (!raceGuard.isLatest(seq) || controller.signal.aborted || isCancel(err)) {
          return;
        }
        setErrorText(getErrMsg(err, copy.loadFailed));
      })
      .finally(() => {
        if (raceGuard.isLatest(seq)) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [validSessionId, maxTokens, reloadTick, refreshKey, raceGuard, copy.loadFailed, onGraphChange]);

  const activeGraph =
    graph && graphSessionId === validSessionId ? graph : null;

  const layout = useMemo(
    () =>
      activeGraph
        ? computeInvestigationGraphLayout(
            activeGraph.nodes,
            activeGraph.edges,
            statusFilter,
          )
        : null,
    [activeGraph, statusFilter],
  );

  const selectedNode = useMemo(() => {
    if (!activeGraph || !selectedNodeKey) return null;
    return activeGraph.nodes.find((n) => n.nodeKey === selectedNodeKey) ?? null;
  }, [activeGraph, selectedNodeKey]);

  const selectedStepSeq = useMemo(
    () => (selectedNode ? extractStepSeqFromNode(selectedNode) : null),
    [selectedNode],
  );

  // ── Node Selection & Click-to-Jump-Step ──────────────────────────────────
  const handleSelectNode = useCallback(
    (nodeKey: string, stepSeq: number | null) => {
      setSelectedNodeKey(nodeKey);
      setMutationError(null);
      if (stepSeq != null && onJumpToStep) {
        onJumpToStep(stepSeq);
      }
    },
    [onJumpToStep],
  );

  const handleNodeKeyDown = useCallback(
    (
      e: ReactKeyboardEvent<SVGGElement>,
      nodeKey: string,
      stepSeq: number | null,
    ) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleSelectNode(nodeKey, stepSeq);
      }
    },
    [handleSelectNode],
  );

  // ── Operator Action: Update Status (1-Click Mark Refuted / Verified / Solved) ─
  const handleUpdateNodeStatus = useCallback(
    async (nodeKey: string, nextStatus: InvestigationMindMapStatus) => {
      if (!validSessionId || readOnly || mutatingOp !== null) return;
      const targetSessionId = validSessionId;
      setMutatingOp('status');
      setMutationError(null);
      try {
        const updated = await applyMindMapOps(
          targetSessionId,
          {
            ops: [{ op: 'update_status', nodeKey, status: nextStatus }],
            maxTokens,
          },
          { skipGlobalToast: true },
        );
        if (prevSessionRef.current !== targetSessionId) return;
        setGraph(updated);
        setGraphSessionId(targetSessionId);
        onGraphChange?.(updated);
        message.success(
          nextStatus === 'refuted' ? copy.refutedToast : copy.statusUpdatedToast,
        );
      } catch (err: unknown) {
        if (prevSessionRef.current !== targetSessionId) return;
        setMutationError(getErrMsg(err, copy.loadFailed));
      } finally {
        setMutatingOp(null);
      }
    },
    [
      validSessionId,
      readOnly,
      mutatingOp,
      maxTokens,
      onGraphChange,
      copy.refutedToast,
      copy.statusUpdatedToast,
      copy.loadFailed,
    ],
  );

  // ── Operator Action: Add Branch ──────────────────────────────────────────
  const handleAddBranch = useCallback(async () => {
    if (!validSessionId || readOnly || mutatingOp !== null) return;
    const trimmedTitle = branchTitle.trim();
    if (!trimmedTitle) return;

    const targetSessionId = validSessionId;
    const parentKey = selectedNode?.nodeKey;
    const trimmedBody = branchBody.trim();
    setMutatingOp('branch');
    setMutationError(null);
    try {
      const updated = await applyMindMapOps(
        targetSessionId,
        {
          ops: [
            {
              op: 'add_node',
              title: trimmedTitle,
              ...(trimmedBody ? { body: trimmedBody } : {}),
              kind: 'hypothesis',
              ...(parentKey ? { parentKey } : {}),
              status: 'open',
            },
          ],
          maxTokens,
        },
        { skipGlobalToast: true },
      );
      if (prevSessionRef.current !== targetSessionId) return;
      setGraph(updated);
      setGraphSessionId(targetSessionId);
      setBranchTitle('');
      setBranchBody('');
      setBranchFormOpen(false);
      // Highlight the newly added node (typically last in array).
      const newest = updated.nodes[updated.nodes.length - 1];
      if (newest) {
        setSelectedNodeKey(newest.nodeKey);
      }
      onGraphChange?.(updated);
      message.success(copy.branchAddedToast);
    } catch (err: unknown) {
      if (prevSessionRef.current !== targetSessionId) return;
      setMutationError(getErrMsg(err, copy.loadFailed));
    } finally {
      setMutatingOp(null);
    }
  }, [
    validSessionId,
    readOnly,
    mutatingOp,
    branchTitle,
    branchBody,
    selectedNode?.nodeKey,
    maxTokens,
    onGraphChange,
    copy.branchAddedToast,
    copy.loadFailed,
  ]);

  const filterItems: Array<{
    key: InvestigationMindMapFilter;
    label: string;
    count: number;
  }> = useMemo(() => {
    const counts = activeGraph?.counts ?? {
      total: 0,
      open: 0,
      verified: 0,
      solved: 0,
      refuted: 0,
    };
    return [
      { key: 'all', label: copy.filterAll, count: counts.total },
      ...INVESTIGATION_MIND_MAP_STATUSES.map((status) => ({
        key: status as InvestigationMindMapFilter,
        label: copy.statusLabel[status],
        count: counts[status],
      })),
    ];
  }, [activeGraph?.counts, copy.filterAll, copy.statusLabel]);

  return (
    <div
      className="acf-inv-graph"
      data-testid="investigation-graph-tab"
      aria-label={copy.title}
    >
      {/* ── Top Toolbar: Token Badge & Operator Controls ─────────────────── */}
      <div className="acf-inv-graph__toolbar">
        <div className="acf-inv-graph__badges">
          <BranchesOutlined aria-hidden="true" />
          <strong>{copy.title}</strong>
          {activeGraph ? (
            <Tooltip title={copy.tokenBadgeTooltip}>
              <button
                type="button"
                className="acf-pcm-pill acf-pcm-pill--info acf-pcm-mono"
                data-testid="inv-live-footer-tokens-badge"
                aria-expanded={showFooterPreview}
                onClick={() => setShowFooterPreview((prev) => !prev)}
              >
                {copy.tokenBadge(activeGraph.estimatedTokens, activeGraph.maxTokens)}
              </button>
            </Tooltip>
          ) : null}
        </div>

        <div className="acf-inv-graph__actions">
          {!readOnly && validSessionId ? (
            <Button
              size="small"
              type={branchFormOpen ? 'primary' : 'default'}
              icon={<PlusOutlined aria-hidden="true" />}
              data-testid="inv-add-branch-toggle-btn"
              onClick={() => setBranchFormOpen((prev) => !prev)}
            >
              {copy.addBranchBtn}
            </Button>
          ) : null}
          {validSessionId ? (
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined spin={loading} />}
              disabled={loading}
              aria-label={copy.refresh}
              data-testid="inv-graph-refresh-btn"
              onClick={() => setReloadTick((n) => n + 1)}
            />
          ) : null}
        </div>
      </div>

      {/* ── Collapsible Live Footer Preview ──────────────────────────────── */}
      {showFooterPreview && activeGraph?.liveFooterText ? (
        <div
          className="acf-inv-graph__footer-preview"
          data-testid="inv-live-footer-preview"
        >
          {activeGraph.liveFooterText}
        </div>
      ) : null}

      {/* ── Empty / Loading / Error Guards ───────────────────────────────── */}
      {!validSessionId ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.noSession}
          data-testid="inv-graph-no-session"
        />
      ) : loading && !activeGraph ? (
        <Skeleton active paragraph={{ rows: 4 }} />
      ) : errorText && !activeGraph ? (
        <Alert
          type="error"
          showIcon
          title={copy.loadFailed}
          description={errorText}
          action={
            <Button size="small" onClick={() => setReloadTick((n) => n + 1)}>
              {copy.retry}
            </Button>
          }
        />
      ) : activeGraph ? (
        <>
          {activeGraph.degraded ? (
            <Alert type="warning" showIcon title={copy.degradedNotice} />
          ) : null}

          {mutationError ? (
            <Alert
              type="error"
              showIcon
              closable
              onClose={() => setMutationError(null)}
              title={mutationError}
              data-testid="inv-graph-mutation-error"
            />
          ) : null}

          {activeGraph.goal ? (
            <div className="acf-inv-graph__goal-banner" data-testid="inv-graph-goal">
              <span className="acf-inv-graph__goal-label">{copy.goalLabel}:</span>
              <span>{activeGraph.goal}</span>
            </div>
          ) : null}

          {/* ── Inline Add Branch Form ──────────────────────────────────── */}
          {branchFormOpen && !readOnly ? (
            <div
              className="acf-inv-graph__branch-form"
              data-testid="inv-add-branch-form"
            >
              <div className="acf-inv-graph__toolbar">
                <strong>{copy.addBranchTitle}</strong>
                <span className="acf-plan-crew-step__detail">
                  {selectedNode
                    ? copy.branchParentHint(selectedNode.title)
                    : copy.branchRootHint}
                </span>
              </div>
              <Input
                size="small"
                maxLength={200}
                value={branchTitle}
                placeholder={copy.branchTitlePlaceholder}
                data-testid="inv-branch-title-input"
                onChange={(e) => setBranchTitle(e.target.value)}
                onPressEnter={() => {
                  if (branchTitle.trim()) {
                    void handleAddBranch();
                  }
                }}
              />
              <Input.TextArea
                autoSize={{ minRows: 2, maxRows: 3 }}
                maxLength={2000}
                value={branchBody}
                placeholder={copy.branchBodyPlaceholder}
                data-testid="inv-branch-body-input"
                onChange={(e) => setBranchBody(e.target.value)}
              />
              <div className="acf-inv-graph__detail-actions">
                <Button
                  size="small"
                  type="primary"
                  loading={mutatingOp === 'branch'}
                  disabled={!branchTitle.trim() || mutatingOp !== null}
                  data-testid="inv-branch-submit-btn"
                  onClick={() => void handleAddBranch()}
                >
                  {copy.branchSubmitBtn}
                </Button>
                <Button
                  size="small"
                  onClick={() => {
                    setBranchFormOpen(false);
                    setBranchTitle('');
                    setBranchBody('');
                  }}
                >
                  {copy.branchCancelBtn}
                </Button>
              </div>
            </div>
          ) : null}

          {/* ── Status Filter Pills ─────────────────────────────────────── */}
          <div
            className="acf-inv-graph__filters"
            role="group"
            aria-label={copy.title}
          >
            {filterItems.map((item) => {
              const active = statusFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`inv-filter-${item.key}`}
                  className={[
                    'acf-inv-filter-pill',
                    active ? 'acf-inv-filter-pill--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => setStatusFilter(item.key)}
                >
                  <span>{item.label}</span>
                  <span>({item.count})</span>
                </button>
              );
            })}

            {/* Zoom controls */}
            {layout && layout.nodes.length > 0 ? (
              <div
                className="acf-inv-graph__actions"
                style={{ marginInlineStart: 'auto' }}
              >
                <Button
                  size="small"
                  type="text"
                  icon={<ZoomOutOutlined aria-hidden="true" />}
                  aria-label={copy.zoomOutAria}
                  disabled={zoom <= ZOOM_MIN}
                  onClick={() =>
                    setZoom((z) => Math.max(ZOOM_MIN, Math.round((z - ZOOM_STEP) * 100) / 100))
                  }
                />
                <Button
                  size="small"
                  type="text"
                  aria-label={copy.zoomResetAria}
                  onClick={() => setZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </Button>
                <Button
                  size="small"
                  type="text"
                  icon={<ZoomInOutlined aria-hidden="true" />}
                  aria-label={copy.zoomInAria}
                  disabled={zoom >= ZOOM_MAX}
                  onClick={() =>
                    setZoom((z) => Math.min(ZOOM_MAX, Math.round((z + ZOOM_STEP) * 100) / 100))
                  }
                />
              </div>
            ) : null}
          </div>

          {/* ── Zero-Dependency Interactive SVG Canvas ──────────────────── */}
          {activeGraph.nodes.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.emptyGraph}
              data-testid="inv-graph-empty"
            />
          ) : !layout || layout.nodes.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={copy.emptyFiltered}
              data-testid="inv-graph-filtered-empty"
            />
          ) : (
            <div className="acf-inv-graph__viewport">
              <svg
                className="acf-inv-graph__svg"
                data-testid="inv-graph-svg"
                role="img"
                aria-label={copy.svgAriaLabel}
                width={Math.round(layout.width * zoom)}
                height={Math.round(layout.height * zoom)}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
              >
                <defs>
                  <marker
                    id="acf-inv-arrow"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="currentColor" />
                  </marker>
                </defs>

                {/* Edges */}
                <g className="acf-inv-edges">
                  {layout.edges.map((edge) => {
                    const isActive =
                      selectedNodeKey != null &&
                      (edge.fromKey === selectedNodeKey ||
                        edge.toKey === selectedNodeKey);
                    return (
                      <path
                        key={edge.id}
                        d={edge.pathD}
                        data-testid={`inv-edge-${edge.fromKey}-${edge.toKey}`}
                        className={[
                          'acf-inv-edge',
                          isActive ? 'acf-inv-edge--active' : '',
                          edge.refuted ? 'acf-inv-edge--refuted' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        markerEnd="url(#acf-inv-arrow)"
                      />
                    );
                  })}
                </g>

                {/* Nodes */}
                <g className="acf-inv-nodes">
                  {layout.nodes.map((item) => {
                    const { node, x, y, width, height, stepSeq } = item;
                    const isSelected = selectedNodeKey === node.nodeKey;
                    return (
                      <g
                        key={node.nodeKey}
                        role="button"
                        tabIndex={0}
                        aria-label={`${node.title} (${copy.statusLabel[node.status]})`}
                        aria-pressed={isSelected}
                        data-testid={`inv-node-${node.nodeKey}`}
                        data-node-status={node.status}
                        className={[
                          'acf-inv-node',
                          `acf-inv-node--${node.status}`,
                          isSelected ? 'acf-inv-node--selected' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        transform={`translate(${x}, ${y})`}
                        onClick={() => handleSelectNode(node.nodeKey, stepSeq)}
                        onKeyDown={(e) => handleNodeKeyDown(e, node.nodeKey, stepSeq)}
                      >
                        <rect
                          className="acf-inv-node__rect"
                          width={width}
                          height={height}
                        />
                        <text
                          className="acf-inv-node__meta acf-inv-node__status"
                          x={10}
                          y={18}
                        >
                          {copy.statusLabel[node.status]}
                          {node.kind ? ` · ${truncateSvgLabel(node.kind, 12)}` : ''}
                        </text>
                        {stepSeq != null ? (
                          <text
                            className="acf-inv-node__meta"
                            x={width - 10}
                            y={18}
                            textAnchor="end"
                          >
                            {copy.stepTag(stepSeq)}
                          </text>
                        ) : null}
                        <text
                          className="acf-inv-node__title"
                          x={10}
                          y={40}
                        >
                          {truncateSvgLabel(node.title, 20)}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>
          )}

          {/* ── Selected Node Detail & 1-Click Operator Actions ─────────── */}
          {selectedNode ? (
            <div
              className="acf-inv-graph__detail"
              data-testid="inv-node-detail-card"
            >
              <div className="acf-inv-graph__detail-header">
                <div className="acf-plan-crew-dock__title-group">
                  <span className="acf-pcm-pill acf-pcm-mono">
                    {selectedNode.nodeKey}
                  </span>
                  <span className="acf-inv-graph__detail-title">
                    {selectedNode.title}
                  </span>
                </div>
                <span className="acf-pcm-pill">
                  {copy.statusLabel[selectedNode.status]}
                </span>
              </div>

              {selectedNode.body ? (
                <div className="acf-inv-graph__detail-body">
                  {selectedNode.body}
                </div>
              ) : null}

              <div className="acf-inv-graph__detail-actions">
                {selectedStepSeq != null && onJumpToStep ? (
                  <Button
                    size="small"
                    type="default"
                    icon={<AimOutlined aria-hidden="true" />}
                    data-testid="inv-jump-step-btn"
                    onClick={() => onJumpToStep(selectedStepSeq)}
                  >
                    {copy.jumpToStepBtn(selectedStepSeq)}
                  </Button>
                ) : null}

                {!readOnly ? (
                  <>
                    <Button
                      size="small"
                      danger
                      icon={<CloseCircleOutlined aria-hidden="true" />}
                      loading={mutatingOp === 'status'}
                      disabled={
                        selectedNode.status === 'refuted' || mutatingOp !== null
                      }
                      data-testid="inv-mark-refuted-btn"
                      onClick={() =>
                        void handleUpdateNodeStatus(selectedNode.nodeKey, 'refuted')
                      }
                    >
                      {copy.markRefutedBtn}
                    </Button>

                    {selectedNode.status !== 'verified' ? (
                      <Button
                        size="small"
                        icon={<CheckOutlined aria-hidden="true" />}
                        loading={mutatingOp === 'status'}
                        disabled={mutatingOp !== null}
                        data-testid="inv-mark-verified-btn"
                        onClick={() =>
                          void handleUpdateNodeStatus(
                            selectedNode.nodeKey,
                            'verified',
                          )
                        }
                      >
                        {copy.markVerifiedBtn}
                      </Button>
                    ) : null}

                    {selectedNode.status !== 'solved' ? (
                      <Button
                        size="small"
                        loading={mutatingOp === 'status'}
                        disabled={mutatingOp !== null}
                        data-testid="inv-mark-solved-btn"
                        onClick={() =>
                          void handleUpdateNodeStatus(selectedNode.nodeKey, 'solved')
                        }
                      >
                        {copy.markSolvedBtn}
                      </Button>
                    ) : null}

                    <Button
                      size="small"
                      type="dashed"
                      icon={<PlusOutlined aria-hidden="true" />}
                      data-testid="inv-detail-add-branch-btn"
                      onClick={() => setBranchFormOpen(true)}
                    >
                      {copy.addBranchBtn}
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default InvestigationGraphTab;
