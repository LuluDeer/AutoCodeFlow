/**
 * W45-5 · 子代理协作树可视化面板。
 *
 * 消费 `GET /api/agent/sessions/:id/subagents/tree`，展示当前会话的父↔子代理层级拓扑、
 * 并行批次徽标、每个节点的运行状态 / 耗时 / 回报状态（运行中、等待批次合流、已自动回报父会话等），
 * 并提供一键跳转至子会话或父会话的操作入口。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Empty,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  ClusterOutlined,
  DownOutlined,
  EyeOutlined,
  HourglassOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  StopOutlined,
  SyncOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { isCancel } from 'axios';
import {
  getSubagentTree,
  type SubagentAnnounceMode,
  type SubagentAnnounceState,
  type SubagentTreeNode,
  type SubagentTreeResponse,
} from '../../api/memoryAssetBridge';
import { getErrMsg } from '../../utils/error';

const { Text } = Typography;

export interface SubagentTreePanelProps {
  /** 要查询协作树的会话 ID（传父会话或任一子会话均可，后端会自动回溯根节点）。 */
  sessionId: string | null | undefined;
  /** 当前正在查看的高亮会话 ID（缺省取 `sessionId`）。 */
  activeSessionId?: string | null;
  /** 点击「进入会话」回调；缺省在 Router 内自动跳转 `/workbench?session=<id>`。 */
  onSelectSession?: (targetSessionId: string) => void;
  /** 点击「速览」回调：在抽屉内实时查看与引导子会话，不离开当前主会话。 */
  onPeekSession?: (node: SubagentTreeNode) => void;
  /** 当树中仍有运行中或合流等待节点时的自动轮询毫秒数；传 `0` 禁用轮询，默认 `5000`。 */
  autoRefreshMs?: number;
  /** 紧凑模式（适配工作台右侧 Inspector 面板）。 */
  compact?: boolean;
  /** 隐藏外层 Card 框（嵌入到已有折叠/页签容器时使用）。 */
  bordered?: boolean;
  className?: string;
  style?: CSSProperties;
}

interface CopyBundle {
  title: string;
  refresh: string;
  retry: string;
  livePolling: string;
  noSession: string;
  noSubagentsHint: string;
  loadFailed: string;
  truncatedTitle: string;
  truncatedDesc: string;
  summaryNodes: (count: number) => string;
  summaryDepth: (depth: number) => string;
  summaryRunning: (count: number) => string;
  summaryWaitingBarrier: (count: number) => string;
  summaryAnnounced: (count: number) => string;
  summaryAbnormal: (count: number) => string;
  rootTag: string;
  currentTag: string;
  untitledSession: string;
  batchLabel: (index: number) => string;
  batchTooltip: (batchId: string, size: number, mode: string) => string;
  modeBarrier: string;
  modeEach: string;
  modeDefault: string;
  openChildSession: string;
  openParentSession: string;
  openSession: string;
  stepsShort: (count: number) => string;
  toolsShort: (count: number) => string;
  durationUnknown: string;
  announcedAtTooltip: (ts: string) => string;
  expandChildren: string;
  collapseChildren: string;
  statusLabels: Record<string, string>;
  announceLabels: Record<SubagentAnnounceState, string>;
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    title: '子代理协作树',
    refresh: '刷新',
    retry: '重新加载',
    livePolling: '实时跟踪中',
    noSession: '选择或发起会话后可查看子代理协作树',
    noSubagentsHint: '当前会话尚未派生子代理',
    loadFailed: '加载子代理协作树失败',
    truncatedTitle: '协作树节点已达单次展示上限，部分深层节点已截断',
    truncatedDesc: '可点击进入下级子会话查看其独立子树详情。',
    summaryNodes: (n) => `${n} 个节点`,
    summaryDepth: (d) => `深度 ${d}`,
    summaryRunning: (n) => `运行中 ${n}`,
    summaryWaitingBarrier: (n) => `等待合流 ${n}`,
    summaryAnnounced: (n) => `已回报 ${n}`,
    summaryAbnormal: (n) => `异常 ${n}`,
    rootTag: '主会话',
    currentTag: '当前',
    untitledSession: '未命名子代理会话',
    batchLabel: (idx) => `并行批次 #${idx}`,
    batchTooltip: (id, size, mode) => `批次 ${id} · 同批 ${size} 个子代理 · 回报模式：${mode}`,
    modeBarrier: '合流回报',
    modeEach: '逐个回报',
    modeDefault: '默认',
    openChildSession: '进入子会话',
    openParentSession: '查看父会话',
    openSession: '进入会话',
    stepsShort: (n) => `${n} 步`,
    toolsShort: (n) => `${n} 次工具`,
    durationUnknown: '耗时待定',
    announcedAtTooltip: (ts) => `自动回报时间：${ts}`,
    expandChildren: '展开子代理',
    collapseChildren: '收起子代理',
    statusLabels: {
      running: '运行中',
      pending: '排队中',
      waiting_input: '等待输入',
      succeeded: '已完成',
      failed: '执行失败',
      aborted: '已中止',
      budget_exceeded: '超出预算',
    },
    announceLabels: {
      none: '根会话',
      pending: '运行中',
      waiting_barrier: '等待批次合流',
      announced: '已自动回报父会话',
      unannounced: '未回报父会话',
    },
  },
  en: {
    title: 'Subagent Collaboration Tree',
    refresh: 'Refresh',
    retry: 'Retry',
    livePolling: 'Live',
    noSession: 'Select or start a session to inspect its subagent tree',
    noSubagentsHint: 'No subagents have been spawned in this session yet',
    loadFailed: 'Failed to load subagent collaboration tree',
    truncatedTitle: 'Collaboration tree reached the display cap; deeper nodes were truncated',
    truncatedDesc: 'Open a child session to inspect its subtree directly.',
    summaryNodes: (n) => `${n} nodes`,
    summaryDepth: (d) => `Depth ${d}`,
    summaryRunning: (n) => `${n} active`,
    summaryWaitingBarrier: (n) => `${n} barrier wait`,
    summaryAnnounced: (n) => `${n} reported`,
    summaryAbnormal: (n) => `${n} issues`,
    rootTag: 'Root',
    currentTag: 'Current',
    untitledSession: 'Untitled subagent session',
    batchLabel: (idx) => `Batch #${idx}`,
    batchTooltip: (id, size, mode) => `Batch ${id} · ${size} parallel subagents · Mode: ${mode}`,
    modeBarrier: 'Barrier join',
    modeEach: 'Report each',
    modeDefault: 'Default',
    openChildSession: 'Open child',
    openParentSession: 'Open parent',
    openSession: 'Open session',
    stepsShort: (n) => `${n} steps`,
    toolsShort: (n) => `${n} tools`,
    durationUnknown: 'Pending',
    announcedAtTooltip: (ts) => `Reported at ${ts}`,
    expandChildren: 'Expand subagents',
    collapseChildren: 'Collapse subagents',
    statusLabels: {
      running: 'Running',
      pending: 'Pending',
      waiting_input: 'Waiting input',
      succeeded: 'Succeeded',
      failed: 'Failed',
      aborted: 'Aborted',
      budget_exceeded: 'Budget exceeded',
    },
    announceLabels: {
      none: 'Root session',
      pending: 'Running',
      waiting_barrier: 'Waiting batch barrier',
      announced: 'Auto-reported to parent',
      unannounced: 'Unannounced',
    },
  },
};

const BATCH_TAG_COLORS = ['geekblue', 'purple', 'cyan', 'magenta', 'volcano', 'blue'] as const;

interface BatchMeta {
  index: number;
  color: string;
  size: number;
}

function collectBatchMeta(root: SubagentTreeNode): Map<string, BatchMeta> {
  const counts = new Map<string, number>();
  const order: string[] = [];
  const visit = (node: SubagentTreeNode) => {
    if (node.batchId) {
      if (!counts.has(node.batchId)) order.push(node.batchId);
      counts.set(node.batchId, (counts.get(node.batchId) ?? 0) + 1);
    }
    for (const child of node.children) visit(child);
  };
  visit(root);

  const meta = new Map<string, BatchMeta>();
  order.forEach((batchId, idx) => {
    meta.set(batchId, {
      index: idx + 1,
      color: BATCH_TAG_COLORS[idx % BATCH_TAG_COLORS.length],
      size: counts.get(batchId) ?? 1,
    });
  });
  return meta;
}

function formatDurationMs(ms: number | null, fallback: string): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return fallback;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(totalSec < 10 ? 1 : 0)} s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  if (mins < 60) return `${mins}m ${remSec}s`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return `${hrs}h ${remMin}m`;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function statusMeta(
  status: string,
  copy: CopyBundle,
): { color: string; icon: ReactNode; label: string } {
  const label = copy.statusLabels[status] ?? status;
  switch (status) {
    case 'running':
      return { color: 'processing', icon: <SyncOutlined spin />, label };
    case 'pending':
      return { color: 'default', icon: <ClockCircleOutlined />, label };
    case 'waiting_input':
      return { color: 'warning', icon: <PauseCircleOutlined />, label };
    case 'succeeded':
      return { color: 'success', icon: <CheckCircleOutlined />, label };
    case 'failed':
      return { color: 'error', icon: <CloseCircleOutlined />, label };
    case 'aborted':
      return { color: 'default', icon: <StopOutlined />, label };
    case 'budget_exceeded':
      return { color: 'volcano', icon: <WarningOutlined />, label };
    default:
      return { color: 'default', icon: null, label };
  }
}

function announceTagProps(
  state: SubagentAnnounceState,
  copy: CopyBundle,
): { color: string; icon: ReactNode; label: string } | null {
  if (state === 'none') return null;
  const label = copy.announceLabels[state] ?? state;
  switch (state) {
    case 'pending':
      return { color: 'blue', icon: <SyncOutlined spin />, label };
    case 'waiting_barrier':
      return { color: 'gold', icon: <HourglassOutlined />, label };
    case 'announced':
      return { color: 'green', icon: <CheckCircleOutlined />, label };
    case 'unannounced':
      return { color: 'default', icon: <ClockCircleOutlined />, label };
    default:
      return null;
  }
}

function announceModeLabel(mode: SubagentAnnounceMode | null, copy: CopyBundle): string {
  if (mode === 'barrier') return copy.modeBarrier;
  if (mode === 'each') return copy.modeEach;
  return copy.modeDefault;
}

function hasLiveWork(tree: SubagentTreeResponse | null): boolean {
  if (!tree) return false;
  const s = tree.summary;
  return s.running > 0 || s.pending > 0 || s.waitingInput > 0 || s.waitingBarrier > 0;
}

interface JumpButtonProps {
  targetSessionId: string;
  label: string;
  onSelectSession?: (targetSessionId: string) => void;
}

function RouterJumpButton({ targetSessionId, label }: { targetSessionId: string; label: string }) {
  const navigate = useNavigate();
  return (
    <Button
      size="small"
      type="link"
      icon={<ArrowRightOutlined />}
      iconPlacement="end"
      style={{ paddingInline: 4, height: 22, fontSize: 12 }}
      data-testid={`subagent-tree-jump-${targetSessionId}`}
      onClick={() => navigate(`/workbench?session=${encodeURIComponent(targetSessionId)}`)}
    >
      {label}
    </Button>
  );
}

function SessionJumpButton({ targetSessionId, label, onSelectSession }: JumpButtonProps) {
  const inRouter = useInRouterContext();
  if (onSelectSession) {
    return (
      <Button
        size="small"
        type="link"
        icon={<ArrowRightOutlined />}
        iconPlacement="end"
        style={{ paddingInline: 4, height: 22, fontSize: 12 }}
        data-testid={`subagent-tree-jump-${targetSessionId}`}
        onClick={() => onSelectSession(targetSessionId)}
      >
        {label}
      </Button>
    );
  }
  if (inRouter) {
    return <RouterJumpButton targetSessionId={targetSessionId} label={label} />;
  }
  return (
    <Button
      size="small"
      type="link"
      icon={<ArrowRightOutlined />}
      iconPlacement="end"
      style={{ paddingInline: 4, height: 22, fontSize: 12 }}
      data-testid={`subagent-tree-jump-${targetSessionId}`}
      onClick={() => {
        window.history.pushState({}, '', `/workbench?session=${encodeURIComponent(targetSessionId)}`);
      }}
    >
      {label}
    </Button>
  );
}

interface TreeNodeItemProps {
  node: SubagentTreeNode;
  isRoot: boolean;
  activeSessionId: string | null;
  batchMap: Map<string, BatchMeta>;
  collapsedIds: Set<string>;
  onToggleCollapse: (sessionId: string) => void;
  onSelectSession?: (targetSessionId: string) => void;
  onPeekSession?: (node: SubagentTreeNode) => void;
  compact: boolean;
  copy: CopyBundle;
}

function TreeNodeItem({
  node,
  isRoot,
  activeSessionId,
  batchMap,
  collapsedIds,
  onToggleCollapse,
  onSelectSession,
  onPeekSession,
  compact,
  copy,
}: TreeNodeItemProps) {
  const { token } = theme.useToken();
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsedIds.has(node.sessionId);
  const isActive = activeSessionId === node.sessionId;
  const status = statusMeta(node.status, copy);
  const announce = announceTagProps(node.announceState, copy);
  const batch = node.batchId ? batchMap.get(node.batchId) : undefined;
  const durationLabel = formatDurationMs(node.durationMs, copy.durationUnknown);

  const jumpLabel = isRoot
    ? copy.openParentSession
    : node.depth > 0
      ? copy.openChildSession
      : copy.openSession;

  return (
    <div
      role="treeitem"
      aria-expanded={hasChildren ? !isCollapsed : undefined}
      aria-selected={isActive}
      data-testid={`subagent-tree-node-${node.sessionId}`}
      data-depth={node.depth}
      data-announce-state={node.announceState}
      style={{ position: 'relative' }}
    >
      <div
        style={{
          border: `1px solid ${isActive ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
          background: isActive ? token.colorPrimaryBg : token.colorBgContainer,
          borderRadius: token.borderRadius,
          padding: compact ? '8px 10px' : '10px 12px',
          transition: 'border-color 0.2s ease, background-color 0.2s ease',
        }}
      >
        {/* Row 1: Collapse toggle + Title + Root/Current badges + Jump CTA */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            {hasChildren ? (
              <Button
                type="text"
                size="small"
                aria-label={isCollapsed ? copy.expandChildren : copy.collapseChildren}
                icon={isCollapsed ? <RightOutlined /> : <DownOutlined />}
                onClick={() => onToggleCollapse(node.sessionId)}
                style={{ width: 20, height: 20, minWidth: 20, padding: 0, color: token.colorTextSecondary }}
              />
            ) : (
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: isRoot ? token.colorPrimary : token.colorBorder,
                  flexShrink: 0,
                  marginInline: 6,
                }}
              />
            )}

            <Text
              strong={isRoot || isActive}
              ellipsis={{ tooltip: node.title || node.sessionId }}
              style={{ fontSize: compact ? 13 : 14, maxWidth: '100%' }}
            >
              {node.title?.trim() || copy.untitledSession}
            </Text>

            {isRoot ? (
              <Tag color="blue" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.rootTag}
              </Tag>
            ) : null}

            {isActive ? (
              <Tag color="geekblue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.currentTag}
              </Tag>
            ) : null}
          </div>

          {!isActive ? (
            <Space size={4}>
              {onPeekSession ? (
                <Button
                  type="text"
                  size="small"
                  icon={<EyeOutlined aria-hidden />}
                  data-testid={`subagent-peek-btn-${node.sessionId}`}
                  onClick={() => onPeekSession(node)}
                >
                  {copy.openChildSession === '查看子会话' ? '速览' : 'Peek'}
                </Button>
              ) : null}
              <SessionJumpButton
                targetSessionId={node.sessionId}
                label={jumpLabel}
                onSelectSession={onSelectSession}
              />
            </Space>
          ) : null}
        </div>

        {/* Row 2: Run status + Parallel batch badge + Announce state + Duration & counts */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            marginTop: 6,
            paddingLeft: 26,
          }}
        >
          <Tag color={status.color} icon={status.icon} style={{ marginInlineEnd: 0 }}>
            {status.label}
          </Tag>

          {batch && node.batchId ? (
            <Tooltip
              title={copy.batchTooltip(
                node.batchId,
                batch.size,
                announceModeLabel(node.announceMode, copy),
              )}
            >
              <Tag
                color={batch.color}
                icon={<ClusterOutlined />}
                data-testid={`subagent-batch-badge-${node.batchId}`}
                style={{ marginInlineEnd: 0 }}
              >
                {copy.batchLabel(batch.index)}
                {node.announceMode === 'barrier' ? ` · ${copy.modeBarrier}` : ''}
              </Tag>
            </Tooltip>
          ) : null}

          {announce ? (
            <Tooltip
              title={
                node.announcedAt
                  ? copy.announcedAtTooltip(formatShortTime(node.announcedAt))
                  : undefined
              }
            >
              <Tag
                color={announce.color}
                icon={announce.icon}
                data-testid={`subagent-announce-${node.announceState}`}
                style={{ marginInlineEnd: 0 }}
              >
                {announce.label}
              </Tag>
            </Tooltip>
          ) : null}

          <Text
            type="secondary"
            style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <ClockCircleOutlined style={{ fontSize: 11 }} />
            {durationLabel}
          </Text>

          {node.totalSteps > 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              · {copy.stepsShort(node.totalSteps)}
            </Text>
          ) : null}

          {node.totalToolCalls > 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              · {copy.toolsShort(node.totalToolCalls)}
            </Text>
          ) : null}
        </div>

        {/* Optional Row 3: Waiting reason / error / summary */}
        {node.errorMessage ? (
          <div style={{ marginTop: 6, paddingLeft: 26 }}>
            <Text type="danger" ellipsis={{ tooltip: node.errorMessage }} style={{ fontSize: 12 }}>
              {node.errorMessage}
            </Text>
          </div>
        ) : node.waitingFor ? (
          <div style={{ marginTop: 6, paddingLeft: 26 }}>
            <Text type="warning" ellipsis={{ tooltip: node.waitingFor }} style={{ fontSize: 12 }}>
              {node.waitingFor}
            </Text>
          </div>
        ) : node.summary ? (
          <div style={{ marginTop: 4, paddingLeft: 26 }}>
            <Text type="secondary" ellipsis={{ tooltip: node.summary }} style={{ fontSize: 12 }}>
              {node.summary}
            </Text>
          </div>
        ) : null}
      </div>

      {/* Recursive children with vertical hierarchy rail */}
      {hasChildren && !isCollapsed ? (
        <div
          role="group"
          style={{
            marginLeft: compact ? 14 : 20,
            paddingLeft: compact ? 12 : 16,
            marginTop: 8,
            borderLeft: `2px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {node.children.map((child) => (
            <TreeNodeItem
              key={child.sessionId}
              node={child}
              isRoot={false}
              activeSessionId={activeSessionId}
              batchMap={batchMap}
              collapsedIds={collapsedIds}
              onToggleCollapse={onToggleCollapse}
              onSelectSession={onSelectSession}
              onPeekSession={onPeekSession}
              compact={compact}
              copy={copy}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SubagentTreePanel({
  sessionId,
  activeSessionId,
  onSelectSession,
  onPeekSession,
  autoRefreshMs = 5000,
  compact = false,
  bordered = true,
  className,
  style,
}: SubagentTreePanelProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');
  const copy = isZh ? COPY.zh : COPY.en;

  const [tree, setTree] = useState<SubagentTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const abortRef = useRef<AbortController | null>(null);
  const currentActiveId = activeSessionId ?? sessionId ?? null;

  const fetchTree = useCallback(
    async (silent: boolean) => {
      if (!sessionId) {
        setTree(null);
        setErrorText(null);
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (silent) setRefreshing(true);
      else setLoading(true);

      try {
        const res = await getSubagentTree(sessionId, {
          signal: controller.signal,
          skipGlobalToast: true,
        });
        if (controller.signal.aborted) return;
        setTree(res);
        setErrorText(null);
      } catch (err) {
        if (controller.signal.aborted || isCancel(err)) return;
        setErrorText(getErrMsg(err, copy.loadFailed));
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [sessionId, copy.loadFailed],
  );

  useEffect(() => {
    setCollapsedIds(new Set());
    void fetchTree(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchTree]);

  const shouldPoll = autoRefreshMs > 0 && Boolean(sessionId) && hasLiveWork(tree);

  useEffect(() => {
    if (!shouldPoll) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchTree(true);
    }, autoRefreshMs);
    return () => window.clearInterval(timer);
  }, [shouldPoll, autoRefreshMs, fetchTree]);

  const batchMap = useMemo(
    () => (tree ? collectBatchMeta(tree.root) : new Map<string, BatchMeta>()),
    [tree],
  );

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const summary = tree?.summary ?? null;
  const activeCount = summary ? summary.running + summary.pending + summary.waitingInput : 0;
  const abnormalCount = summary ? summary.failed + summary.aborted + summary.budgetExceeded : 0;

  const headerTitle = (
    <Space size={8} align="center">
      <ApartmentOutlined style={{ color: token.colorPrimary }} />
      <Text strong style={{ fontSize: compact ? 13 : 14 }}>
        {copy.title}
      </Text>
      {shouldPoll ? (
        <Badge status="processing" text={<Text type="secondary" style={{ fontSize: 12 }}>{copy.livePolling}</Text>} />
      ) : null}
    </Space>
  );

  const headerExtra = sessionId ? (
    <Button
      size="small"
      type="text"
      icon={<ReloadOutlined spin={loading || refreshing} />}
      onClick={() => void fetchTree(Boolean(tree))}
      disabled={loading}
      data-testid="subagent-tree-refresh"
    >
      {compact ? null : copy.refresh}
    </Button>
  ) : null;

  const body = (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {!sessionId ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.noSession}
          style={{ marginBlock: compact ? 12 : 20 }}
        />
      ) : loading && !tree ? (
        <Skeleton active paragraph={{ rows: 3 }} />
      ) : errorText && !tree ? (
        <Alert
          type="error"
          showIcon
          title={copy.loadFailed}
          description={errorText}
          action={
            <Button size="small" onClick={() => void fetchTree(false)}>
              {copy.retry}
            </Button>
          }
        />
      ) : tree ? (
        <>
          {errorText ? (
            <Alert
              type="warning"
              showIcon
              title={errorText}
              action={
                <Button size="small" onClick={() => void fetchTree(true)}>
                  {copy.retry}
                </Button>
              }
            />
          ) : null}

          {/* Summary metrics bar */}
          <div
            data-testid="subagent-tree-summary"
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
            }}
          >
            <Tag variant="filled" style={{ marginInlineEnd: 0 }}>
              {copy.summaryNodes(tree.summary.totalNodes)}
            </Tag>
            {tree.summary.maxDepth > 0 ? (
              <Tag variant="filled" style={{ marginInlineEnd: 0 }}>
                {copy.summaryDepth(tree.summary.maxDepth)}
              </Tag>
            ) : null}
            {activeCount > 0 ? (
              <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                {copy.summaryRunning(activeCount)}
              </Tag>
            ) : null}
            {tree.summary.waitingBarrier > 0 ? (
              <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                {copy.summaryWaitingBarrier(tree.summary.waitingBarrier)}
              </Tag>
            ) : null}
            {tree.summary.announced > 0 ? (
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                {copy.summaryAnnounced(tree.summary.announced)}
              </Tag>
            ) : null}
            {abnormalCount > 0 ? (
              <Tag color="error" style={{ marginInlineEnd: 0 }}>
                {copy.summaryAbnormal(abnormalCount)}
              </Tag>
            ) : null}
          </div>

          {tree.truncated ? (
            <Alert
              type="warning"
              showIcon
              title={copy.truncatedTitle}
              description={copy.truncatedDesc}
            />
          ) : null}

          <div role="tree" aria-label={copy.title} data-testid="subagent-tree-canvas">
            <TreeNodeItem
              node={tree.root}
              isRoot
              activeSessionId={currentActiveId}
              batchMap={batchMap}
              collapsedIds={collapsedIds}
              onToggleCollapse={toggleCollapse}
              onSelectSession={onSelectSession}
              onPeekSession={onPeekSession}
              compact={compact}
              copy={copy}
            />
          </div>

          {tree.root.children.length === 0 ? (
            <Text type="secondary" style={{ fontSize: 12, paddingLeft: 4 }}>
              {copy.noSubagentsHint}
            </Text>
          ) : null}
        </>
      ) : null}
    </Space>
  );

  if (!bordered) {
    return (
      <div className={className} style={style} data-testid="subagent-tree-panel">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 10,
          }}
        >
          {headerTitle}
          {headerExtra}
        </div>
        {body}
      </div>
    );
  }

  return (
    <Card
      size={compact ? 'small' : 'default'}
      title={headerTitle}
      extra={headerExtra}
      className={className}
      style={style}
      data-testid="subagent-tree-panel"
    >
      {body}
    </Card>
  );
}

export default SubagentTreePanel;
