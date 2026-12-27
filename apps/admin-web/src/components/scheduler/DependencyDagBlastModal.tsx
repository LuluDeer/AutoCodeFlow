// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1819 > 900、DependencyDagBlastModal@L398 函数体 1537 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Interactive Cross-Task Dependency DAG & Blast-Radius Visualizer Modal
 * (Wave 56 FE-7, pairs with BE-8 `/api/scheduler/dependency-dag`).
 *
 * Features:
 * 1. Zero-dependency deterministic left-to-right layered SVG dependency graph
 *    grouping nodes by kind (`trigger | topic_sub | task | orchestration |
 *    briefing | executor | credential`), interactive mouse + keyboard
 *    (Enter / Space) node selection, incident edge highlighting, and clear
 *    visual badges for Cycles (red pulse), Orphans (amber), and SPOF
 *    Bottlenecks (purple / high fan-out).
 * 2. Risk Findings Sidebar with dedicated tabs for Cycles, Orphans, SPOFs,
 *    and Blast Radius.
 * 3. Click-to-Simulate Cascading Blast Radius (`POST /scheduler/dependency-dag/blast-radius`):
 *    visually dims unaffected nodes/edges while highlighting direct vs
 *    transitive downstream nodes in the SVG, and renders severity tier,
 *    impacted count breakdown by kind, downstream propagation list, and
 *    ordered mitigation checklist.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AimOutlined,
  AlertOutlined,
  ApartmentOutlined,
  ClearOutlined,
  ClusterOutlined,
  DisconnectOutlined,
  FireOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';

import {
  BLAST_RADIUS_DEFAULT_DEPTH,
  BLAST_RADIUS_MAX_DEPTH,
  BLAST_RADIUS_MIN_DEPTH,
  clampBlastMaxDepth,
  getDependencyDagGraph,
  simulateDependencyBlastRadius,
  type BlastRadiusSimulationResponse,
  type DependencyCycleFinding,
  type DependencyDagBlastModalProps,
  type DependencyDagGraphResponse,
  type DependencyNodeKind,
  type DependencyOrphanFinding,
  type DependencySpofFinding,
} from '../../api/dependencyDag';
import {
  DEPENDENCY_NODE_KINDS,
  buildBlastVisualIndex,
  buildDagRiskIndex,
  computeDagLayout,
  edgePairKey,
  edgeRelationLabel,
  mitigationPriorityTagColor,
  nodeKindLabel,
  orphanReasonLabel,
  resolveBlastNodeRole,
  severityAntTagColor,
  severityLabel,
  truncateLabel,
  type DagLayoutEdge,
  type DagLayoutNode,
  type DependencyDagSidebarTab,
} from './dependencyDagTypes';
import { getErrMsg } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime } from '../../utils/timeFormat';
import './dependency-dag-blast.css';

export type { DependencyDagBlastModalProps };

const { Text } = Typography;

const ZOOM_STEPS = [0.75, 1, 1.25] as const;

const KIND_COLOR_VAR: Record<DependencyNodeKind, string> = {
  trigger: 'var(--acf-dag-kind-trigger)',
  topic_sub: 'var(--acf-dag-kind-topic-sub)',
  task: 'var(--acf-dag-kind-task)',
  orchestration: 'var(--acf-dag-kind-orchestration)',
  briefing: 'var(--acf-dag-kind-briefing)',
  executor: 'var(--acf-dag-kind-executor)',
  credential: 'var(--acf-dag-kind-credential)',
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown };
  return (
    rec.name === 'AbortError' ||
    rec.name === 'CanceledError' ||
    rec.code === 'ERR_CANCELED'
  );
}

interface DagModalCopy {
  modalTitle: string;
  projectScopeBadge: (id: string) => string;
  fleetScopeBadge: string;
  healthBadge: (score: number) => string;
  generatedAt: (ts: string) => string;
  kpiTopology: string;
  kpiTopologySub: (edges: number) => string;
  kpiCycles: string;
  kpiCyclesSub: string;
  kpiOrphans: string;
  kpiOrphansSub: string;
  kpiSpofs: string;
  kpiSpofsSub: string;
  searchPlaceholder: string;
  searchAria: string;
  maxDepthLabel: string;
  maxDepthAria: string;
  refreshBtn: string;
  clearBlastBtn: string;
  filterAllKinds: (count: number) => string;
  degradedTitle: string;
  degradedDesc: (sources: string) => string;
  loadErrorTitle: string;
  loadErrorFallback: string;
  blastErrorTitle: string;
  blastErrorFallback: string;
  retryBtn: string;
  emptyGraphDesc: string;
  emptyFilteredDesc: string;
  resetFiltersBtn: string;
  svgAriaLabel: string;
  legendCycle: string;
  legendOrphan: string;
  legendSpof: string;
  legendDirect: string;
  legendTransitive: string;
  zoomOutAria: string;
  zoomInAria: string;
  zoomResetAria: string;
  selectedNoneHint: string;
  simulateOutageBtn: string;
  resimulateBtn: string;
  focusNodeBtn: string;
  highlightCycleBtn: string;
  tabCycles: (n: number) => string;
  tabOrphans: (n: number) => string;
  tabSpofs: (n: number) => string;
  tabBlast: string;
  emptyCycles: string;
  emptyOrphans: string;
  emptySpofs: string;
  cycleSelfLoopTag: string;
  cycleNodesCount: (n: number) => string;
  orphanTargetLabel: (target: string) => string;
  spofDirectFanOut: (n: number) => string;
  spofTransitiveDownstream: (n: number) => string;
  blastPromptTitle: string;
  blastPromptDesc: string;
  blastQuickSimulateTopSpof: (label: string) => string;
  blastQuickSimulateFirst: (label: string) => string;
  blastSimulating: string;
  blastSeverityLabel: (sev: string) => string;
  blastSimulatedAt: (ts: string) => string;
  blastDepthInfo: (reached: number, max: number) => string;
  blastTruncatedTag: string;
  blastTotalImpacted: string;
  blastDirectImpacted: string;
  blastTransitiveImpacted: string;
  blastBreakdownHeading: string;
  blastDirectHeading: (n: number) => string;
  blastTransitiveHeading: (n: number) => string;
  blastNoDownstream: string;
  blastMitigationHeading: (n: number) => string;
  blastNoMitigations: string;
  blastAffectedNodesBadge: (n: number) => string;
  badgeCycleShort: string;
  badgeOrphanShort: string;
  badgeSpofShort: (fanOut: number) => string;
  badgeBlastRoot: string;
  badgeBlastDirect: (depth: number) => string;
  badgeBlastTransitive: (depth: number) => string;
  hopBadge: (depth: number) => string;
  closeBtn: string;
}

const ZH_COPY: DagModalCopy = {
  modalTitle: '跨任务依赖 DAG 与爆炸半径仿真',
  projectScopeBadge: (id) => `项目作用域: ${id}`,
  fleetScopeBadge: '全局调度拓扑',
  healthBadge: (score) => `健康分 ${score}/100`,
  generatedAt: (ts) => `拓扑快照: ${ts}`,
  kpiTopology: '依赖拓扑规模',
  kpiTopologySub: (edges) => `${edges} 条依赖边`,
  kpiCycles: '循环依赖环路',
  kpiCyclesSub: '红色脉冲节点告警',
  kpiOrphans: '孤立 / 失效依赖',
  kpiOrphansSub: '悬空目标或离线资源',
  kpiSpofs: '单点瓶颈 (SPOF)',
  kpiSpofsSub: '高扇出共享依赖',
  searchPlaceholder: '搜索节点名称、ID 或类型...',
  searchAria: '搜索依赖图节点',
  maxDepthLabel: '最大仿真深度',
  maxDepthAria: '爆炸半径最大仿真跳数',
  refreshBtn: '刷新拓扑',
  clearBlastBtn: '清除仿真高亮',
  filterAllKinds: (count) => `全部类型 (${count})`,
  degradedTitle: '部分依赖源降级',
  degradedDesc: (sources) => `以下数据源暂不可用，当前图谱基于可用数据源构建: ${sources}`,
  loadErrorTitle: '依赖图谱加载失败',
  loadErrorFallback: '无法获取跨任务依赖 DAG，请稍后重试。',
  blastErrorTitle: '爆炸半径仿真失败',
  blastErrorFallback: '无法计算该节点的级联故障影响，请稍后重试。',
  retryBtn: '重试',
  emptyGraphDesc: '当前作用域下暂无调度依赖节点。',
  emptyFilteredDesc: '当前筛选条件下无匹配节点。',
  resetFiltersBtn: '重置筛选',
  svgAriaLabel: '跨任务依赖关系分层 DAG 拓扑图',
  legendCycle: '环路告警',
  legendOrphan: '孤立 / 悬空',
  legendSpof: '单点瓶颈',
  legendDirect: '直接波及 (D1)',
  legendTransitive: '传导波及 (D2+)',
  zoomOutAria: '缩小画布',
  zoomInAria: '放大画布',
  zoomResetAria: '重置缩放为 100%',
  selectedNoneHint: '点击图中任意节点（或聚焦后按 Enter / Space）即可立即仿真故障爆炸半径',
  simulateOutageBtn: '仿真故障',
  resimulateBtn: '重新仿真',
  focusNodeBtn: '定位节点',
  highlightCycleBtn: '高亮环路',
  tabCycles: (n) => `环路 (${n})`,
  tabOrphans: (n) => `孤立 (${n})`,
  tabSpofs: (n) => `单点 (${n})`,
  tabBlast: '爆炸半径',
  emptyCycles: '未检测到循环依赖环路，调度 DAG 无死锁风险。',
  emptyOrphans: '未检测到孤立触发器或悬空失效引用。',
  emptySpofs: '未检测到高扇出单点故障瓶颈。',
  cycleSelfLoopTag: '自环',
  cycleNodesCount: (n) => `${n} 个节点`,
  orphanTargetLabel: (target) => `关联目标: ${target}`,
  spofDirectFanOut: (n) => `直接扇出 ${n}`,
  spofTransitiveDownstream: (n) => `级联下游 ${n}`,
  blastPromptTitle: '交互式级联故障仿真',
  blastPromptDesc: '在左侧依赖图中点击任意节点，或从风险页签发起仿真，即可计算直接与传导下游影响范围并生成处置清单。',
  blastQuickSimulateTopSpof: (label) => `仿真最高风险单点: ${label}`,
  blastQuickSimulateFirst: (label) => `快速仿真节点: ${label}`,
  blastSimulating: '正在推演级联爆炸半径...',
  blastSeverityLabel: (sev) => `严重度: ${sev}`,
  blastSimulatedAt: (ts) => `仿真时刻: ${ts}`,
  blastDepthInfo: (reached, max) => `穿透深度 ${reached} / ${max} 跳`,
  blastTruncatedTag: '已达深度上限截断',
  blastTotalImpacted: '受影响总计',
  blastDirectImpacted: '直接波及 (D1)',
  blastTransitiveImpacted: '传导波及 (D2+)',
  blastBreakdownHeading: '按节点类型统计影响',
  blastDirectHeading: (n) => `直接下游受影响节点 (${n})`,
  blastTransitiveHeading: (n) => `间接传导受影响节点 (${n})`,
  blastNoDownstream: '该节点故障未波及任何下游节点，属于叶节点或隔离资源。',
  blastMitigationHeading: (n) => `按优先级排序的应急处置清单 (${n})`,
  blastNoMitigations: '当前影响较低，无需额外紧急处置步骤。',
  blastAffectedNodesBadge: (n) => `涉及 ${n} 节点`,
  badgeCycleShort: '环路',
  badgeOrphanShort: '孤立',
  badgeSpofShort: (fanOut) => `SPOF x${fanOut}`,
  badgeBlastRoot: '故障源',
  badgeBlastDirect: (depth) => `直接 D${depth}`,
  badgeBlastTransitive: (depth) => `传导 D${depth}`,
  hopBadge: (depth) => `D${depth}`,
  closeBtn: '关闭',
};

const EN_COPY: DagModalCopy = {
  modalTitle: 'Cross-Task Dependency DAG & Blast-Radius Simulator',
  projectScopeBadge: (id) => `Project Scope: ${id}`,
  fleetScopeBadge: 'Fleet Topology',
  healthBadge: (score) => `Health ${score}/100`,
  generatedAt: (ts) => `Snapshot: ${ts}`,
  kpiTopology: 'Topology Size',
  kpiTopologySub: (edges) => `${edges} dependency edges`,
  kpiCycles: 'Dependency Cycles',
  kpiCyclesSub: 'Red pulse cycle alerts',
  kpiOrphans: 'Orphan / Broken Links',
  kpiOrphansSub: 'Missing targets or offline resources',
  kpiSpofs: 'SPOF Bottlenecks',
  kpiSpofsSub: 'High fan-out shared dependencies',
  searchPlaceholder: 'Search node label, ID, or kind...',
  searchAria: 'Search dependency graph nodes',
  maxDepthLabel: 'Max Depth',
  maxDepthAria: 'Maximum blast-radius hop depth',
  refreshBtn: 'Refresh',
  clearBlastBtn: 'Clear Blast Overlay',
  filterAllKinds: (count) => `All Kinds (${count})`,
  degradedTitle: 'Partial Dependency Sources Degraded',
  degradedDesc: (sources) =>
    `Graph built from available sources; degraded sources: ${sources}`,
  loadErrorTitle: 'Failed to Load Dependency DAG',
  loadErrorFallback: 'Could not load the cross-task dependency graph. Please try again.',
  blastErrorTitle: 'Blast-Radius Simulation Failed',
  blastErrorFallback: 'Could not simulate cascading outage impact for this node.',
  retryBtn: 'Retry',
  emptyGraphDesc: 'No scheduler dependency nodes found in this scope.',
  emptyFilteredDesc: 'No nodes match the active filter criteria.',
  resetFiltersBtn: 'Reset Filters',
  svgAriaLabel: 'Layered cross-task dependency DAG graph',
  legendCycle: 'Cycle',
  legendOrphan: 'Orphan',
  legendSpof: 'SPOF',
  legendDirect: 'Direct (D1)',
  legendTransitive: 'Transitive (D2+)',
  zoomOutAria: 'Zoom out graph',
  zoomInAria: 'Zoom in graph',
  zoomResetAria: 'Reset graph zoom to 100%',
  selectedNoneHint:
    'Click any node (or focus and press Enter / Space) to simulate cascading outage blast radius',
  simulateOutageBtn: 'Simulate Outage',
  resimulateBtn: 'Re-Simulate',
  focusNodeBtn: 'Focus',
  highlightCycleBtn: 'Highlight Cycle',
  tabCycles: (n) => `Cycles (${n})`,
  tabOrphans: (n) => `Orphans (${n})`,
  tabSpofs: (n) => `SPOFs (${n})`,
  tabBlast: 'Blast Radius',
  emptyCycles: 'No dependency cycles detected in the current topology.',
  emptyOrphans: 'No orphaned triggers or broken dependency targets detected.',
  emptySpofs: 'No high fan-out single points of failure detected.',
  cycleSelfLoopTag: 'Self-Loop',
  cycleNodesCount: (n) => `${n} nodes`,
  orphanTargetLabel: (target) => `Target: ${target}`,
  spofDirectFanOut: (n) => `Direct Fan-Out: ${n}`,
  spofTransitiveDownstream: (n) => `Downstream: ${n}`,
  blastPromptTitle: 'Interactive Cascading Blast-Radius Simulation',
  blastPromptDesc:
    'Click any node on the SVG graph or launch a simulation from the findings tabs to highlight direct vs transitive downstream impact and generate an ordered mitigation checklist.',
  blastQuickSimulateTopSpof: (label) => `Simulate Top SPOF: ${label}`,
  blastQuickSimulateFirst: (label) => `Simulate Node: ${label}`,
  blastSimulating: 'Simulating cascading blast radius...',
  blastSeverityLabel: (sev) => `Severity: ${sev}`,
  blastSimulatedAt: (ts) => `Simulated: ${ts}`,
  blastDepthInfo: (reached, max) => `Depth ${reached} / ${max} hops`,
  blastTruncatedTag: 'Truncated at Max Depth',
  blastTotalImpacted: 'Total Impacted',
  blastDirectImpacted: 'Direct (D1)',
  blastTransitiveImpacted: 'Transitive (D2+)',
  blastBreakdownHeading: 'Impacted Breakdown by Kind',
  blastDirectHeading: (n) => `Direct Downstream Impacted (${n})`,
  blastTransitiveHeading: (n) => `Transitive Downstream Impacted (${n})`,
  blastNoDownstream:
    'Outage of this node does not propagate to any downstream nodes.',
  blastMitigationHeading: (n) => `Ordered Mitigation Checklist (${n})`,
  blastNoMitigations: 'No urgent mitigation steps required for this outage scope.',
  blastAffectedNodesBadge: (n) => `${n} nodes`,
  badgeCycleShort: 'CYCLE',
  badgeOrphanShort: 'ORPHAN',
  badgeSpofShort: (fanOut) => `SPOF x${fanOut}`,
  badgeBlastRoot: 'OUTAGE',
  badgeBlastDirect: (depth) => `DIRECT D${depth}`,
  badgeBlastTransitive: (depth) => `TRANS D${depth}`,
  hopBadge: (depth) => `D${depth}`,
  closeBtn: 'Close',
};

function healthPillTone(score: number): 'good' | 'warn' | 'danger' {
  if (score >= 80) return 'good';
  if (score >= 50) return 'warn';
  return 'danger';
}

export function DependencyDagBlastModal({
  open,
  projectId,
  onClose,
}: DependencyDagBlastModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const trimmedProjectId = projectId?.trim() || undefined;

  const [graph, setGraph] = useState<DependencyDagGraphResponse | null>(null);
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [graphError, setGraphError] = useState<string | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [highlightedCycleId, setHighlightedCycleId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DependencyDagSidebarTab>('cycles');

  const [kindFilter, setKindFilter] = useState<DependencyNodeKind | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [maxDepth, setMaxDepth] = useState<number>(BLAST_RADIUS_DEFAULT_DEPTH);
  const [zoomIndex, setZoomIndex] = useState<number>(1);

  const [blastResult, setBlastResult] = useState<BlastRadiusSimulationResponse | null>(null);
  const [simulatingNodeId, setSimulatingNodeId] = useState<string | null>(null);
  const [blastError, setBlastError] = useState<string | null>(null);

  const graphRaceGuard = useRaceGuard();
  const blastRaceGuard = useRaceGuard();
  const graphAbortRef = useRef<AbortController | null>(null);
  const blastAbortRef = useRef<AbortController | null>(null);

  const abortBlast = useCallback(() => {
    blastAbortRef.current?.abort();
    blastAbortRef.current = null;
  }, []);

  const clearBlastOverlay = useCallback(() => {
    abortBlast();
    blastRaceGuard.next();
    setBlastResult(null);
    setSimulatingNodeId(null);
    setBlastError(null);
  }, [abortBlast, blastRaceGuard]);

  const loadGraph = useCallback(async () => {
    graphAbortRef.current?.abort();
    const controller = new AbortController();
    graphAbortRef.current = controller;
    const seq = graphRaceGuard.next();

    setLoadingGraph(true);
    setGraphError(null);
    try {
      const data = await getDependencyDagGraph(
        trimmedProjectId ? { projectId: trimmedProjectId } : undefined,
        controller.signal,
      );
      if (controller.signal.aborted || !graphRaceGuard.isLatest(seq)) return;
      setGraph(data);
      // Pick the highest-priority non-empty risk tab on initial load
      if (data.cycles.length > 0) {
        setActiveTab('cycles');
      } else if (data.spofs.length > 0) {
        setActiveTab('spofs');
      } else if (data.orphans.length > 0) {
        setActiveTab('orphans');
      } else {
        setActiveTab('blast');
      }
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (!graphRaceGuard.isLatest(seq)) return;
      setGraphError(getErrMsg(err, copy.loadErrorFallback));
    } finally {
      if (!controller.signal.aborted && graphRaceGuard.isLatest(seq)) {
        setLoadingGraph(false);
      }
    }
  }, [copy.loadErrorFallback, graphRaceGuard, trimmedProjectId]);

  const runBlastSimulation = useCallback(
    async (targetNodeId: string, overrideDepth?: number) => {
      const normalizedId = targetNodeId.trim();
      if (!normalizedId) return;

      abortBlast();
      const controller = new AbortController();
      blastAbortRef.current = controller;
      const seq = blastRaceGuard.next();
      const effectiveDepth = clampBlastMaxDepth(overrideDepth ?? maxDepth);

      setSelectedNodeId(normalizedId);
      setHighlightedCycleId(null);
      setActiveTab('blast');
      setSimulatingNodeId(normalizedId);
      setBlastError(null);

      try {
        const res = await simulateDependencyBlastRadius(
          {
            targetNodeId: normalizedId,
            ...(trimmedProjectId ? { projectId: trimmedProjectId } : {}),
            maxDepth: effectiveDepth,
          },
          controller.signal,
        );
        if (controller.signal.aborted || !blastRaceGuard.isLatest(seq)) return;
        setBlastResult(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (!blastRaceGuard.isLatest(seq)) return;
        setBlastError(getErrMsg(err, copy.blastErrorFallback));
      } finally {
        if (!controller.signal.aborted && blastRaceGuard.isLatest(seq)) {
          setSimulatingNodeId(null);
        }
      }
    },
    [abortBlast, blastRaceGuard, copy.blastErrorFallback, maxDepth, trimmedProjectId],
  );

  // Load graph whenever modal opens or projectId changes; clean up on close.
  useEffect(() => {
    if (!open) {
      graphAbortRef.current?.abort();
      abortBlast();
      return;
    }

    setSelectedNodeId(null);
    setHoveredNodeId(null);
    setHighlightedCycleId(null);
    setKindFilter('all');
    setSearchQuery('');
    setZoomIndex(1);
    setBlastResult(null);
    setBlastError(null);
    setSimulatingNodeId(null);

    void loadGraph();

    return () => {
      graphAbortRef.current?.abort();
      abortBlast();
    };
  }, [open, trimmedProjectId, loadGraph, abortBlast]);

  const riskIndex = useMemo(() => buildDagRiskIndex(graph), [graph]);
  const blastVisualIndex = useMemo(
    () => buildBlastVisualIndex(blastResult),
    [blastResult],
  );

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const visibleNodes = useMemo(() => {
    if (!graph) return [];
    return graph.nodes.filter((node) => {
      if (kindFilter !== 'all' && node.kind !== kindFilter) return false;
      return true;
    });
  }, [graph, kindFilter]);

  const searchMatchedNodeIds = useMemo(() => {
    const matched = new Set<string>();
    if (!trimmedQuery || !graph) return matched;
    for (const node of graph.nodes) {
      const kindLabelZh = nodeKindLabel(node.kind, false).toLowerCase();
      const kindLabelEn = nodeKindLabel(node.kind, true).toLowerCase();
      if (
        node.label.toLowerCase().includes(trimmedQuery) ||
        node.id.toLowerCase().includes(trimmedQuery) ||
        node.kind.toLowerCase().includes(trimmedQuery) ||
        kindLabelZh.includes(trimmedQuery) ||
        kindLabelEn.includes(trimmedQuery)
      ) {
        matched.add(node.id);
      }
    }
    return matched;
  }, [graph, trimmedQuery]);

  const layout = useMemo(
    () => computeDagLayout(visibleNodes, graph?.edges ?? [], riskIndex),
    [visibleNodes, graph?.edges, riskIndex],
  );

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !graph) return null;
    return graph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graph, selectedNodeId]);

  const highlightedCycle = useMemo(() => {
    if (!highlightedCycleId || !graph) return null;
    return graph.cycles.find((c) => c.cycleId === highlightedCycleId) ?? null;
  }, [graph, highlightedCycleId]);

  const highlightedCycleEdgeKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!highlightedCycle) return keys;
    for (let i = 0; i < highlightedCycle.nodeIds.length - 1; i += 1) {
      const u = highlightedCycle.nodeIds[i];
      const v = highlightedCycle.nodeIds[i + 1];
      if (u && v) keys.add(edgePairKey(u, v));
    }
    return keys;
  }, [highlightedCycle]);

  const activeFocusNodeId = hoveredNodeId ?? selectedNodeId;
  const zoomScale = ZOOM_STEPS[zoomIndex] ?? 1;

  const presentKinds = useMemo(() => {
    if (!graph) return [];
    return DEPENDENCY_NODE_KINDS.filter(
      (kind) => (graph.stats.nodeCountByKind[kind] ?? 0) > 0,
    );
  }, [graph]);

  const degradedSourcesList = useMemo(() => {
    const combined = new Set<string>();
    for (const s of graph?.degradedSources ?? []) combined.add(s);
    for (const s of blastResult?.degradedSources ?? []) combined.add(s);
    return Array.from(combined);
  }, [graph?.degradedSources, blastResult?.degradedSources]);

  const handleNodeClick = useCallback(
    (nodeId: string) => {
      void runBlastSimulation(nodeId);
    },
    [runBlastSimulation],
  );

  const handleNodeKeyDown = useCallback(
    (e: KeyboardEvent<SVGGElement>, nodeId: string) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void runBlastSimulation(nodeId);
      }
    },
    [runBlastSimulation],
  );

  const handleFocusNodeOnly = useCallback((nodeId: string) => {
    setKindFilter('all');
    setSelectedNodeId(nodeId);
    setHighlightedCycleId(null);
  }, []);

  const handleHighlightCycle = useCallback((cycle: DependencyCycleFinding) => {
    setKindFilter('all');
    setHighlightedCycleId(cycle.cycleId);
    if (cycle.nodeIds[0]) {
      setSelectedNodeId(cycle.nodeIds[0]);
    }
  }, []);

  const renderSvgEdge = (layoutEdge: DagLayoutEdge) => {
    const pair = edgePairKey(layoutEdge.edge.fromId, layoutEdge.edge.toId);
    const isIncidentToFocus =
      activeFocusNodeId !== null &&
      (layoutEdge.edge.fromId === activeFocusNodeId ||
        layoutEdge.edge.toId === activeFocusNodeId);
    const isInHighlightedCycle = highlightedCycleEdgeKeys.has(pair);

    let blastEdgeState: 'none' | 'direct' | 'transitive' | 'dimmed' = 'none';
    if (blastVisualIndex.active) {
      if (blastVisualIndex.directEdgeKeys.has(pair)) {
        blastEdgeState = 'direct';
      } else if (blastVisualIndex.transitiveEdgeKeys.has(pair)) {
        blastEdgeState = 'transitive';
      } else {
        blastEdgeState = 'dimmed';
      }
    }

    const isHighlighted = isIncidentToFocus || isInHighlightedCycle;
    const showRelationPill =
      isHighlighted ||
      blastEdgeState === 'direct' ||
      blastEdgeState === 'transitive';

    let markerEnd = 'url(#acf-dag-arrow-default)';
    if (blastEdgeState === 'direct') {
      markerEnd = 'url(#acf-dag-arrow-blast-direct)';
    } else if (blastEdgeState === 'transitive') {
      markerEnd = 'url(#acf-dag-arrow-blast-transitive)';
    } else if (layoutEdge.inCycle || isInHighlightedCycle) {
      markerEnd = 'url(#acf-dag-arrow-cycle)';
    } else if (isHighlighted) {
      markerEnd = 'url(#acf-dag-arrow-active)';
    }

    const edgeClasses = [
      'acf-dag-edge',
      layoutEdge.inCycle ? 'acf-dag-edge--cycle' : '',
      isHighlighted ? 'acf-dag-edge--highlighted' : '',
      blastEdgeState === 'direct' ? 'acf-dag-edge--blast-direct' : '',
      blastEdgeState === 'transitive' ? 'acf-dag-edge--blast-transitive' : '',
      blastEdgeState === 'dimmed' ? 'acf-dag-edge--dimmed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const relLabel =
      layoutEdge.edge.label?.trim() ||
      edgeRelationLabel(layoutEdge.edge.relation, isEn);
    const pillText = truncateLabel(relLabel, 18);
    const pillWidth = Math.max(54, pillText.length * 6.5 + 14);

    return (
      <g
        key={layoutEdge.key}
        className={edgeClasses}
        data-testid={`dag-edge-${layoutEdge.edge.fromId}-${layoutEdge.edge.toId}`}
        data-relation={layoutEdge.edge.relation}
        data-highlighted={isHighlighted ? 'true' : 'false'}
        data-blast-edge={blastEdgeState}
      >
        <path
          d={layoutEdge.path}
          className="acf-dag-edge-path"
          markerEnd={markerEnd}
        />
        {showRelationPill ? (
          <g transform={`translate(${layoutEdge.labelX - pillWidth / 2}, ${layoutEdge.labelY - 9})`}>
            <rect
              width={pillWidth}
              height={18}
              rx={9}
              className="acf-dag-edge-label-bg"
            />
            <text
              x={pillWidth / 2}
              y={12}
              textAnchor="middle"
              className="acf-dag-edge-label-text"
            >
              {pillText}
            </text>
          </g>
        ) : null}
      </g>
    );
  };

  const renderSvgNode = (layoutNode: DagLayoutNode) => {
    const { node, x, y, width, height, inCycle, isOrphan, spof } = layoutNode;
    const isSelected = selectedNodeId === node.id;
    const isSearchHit = searchMatchedNodeIds.has(node.id);
    const blastRole = resolveBlastNodeRole(node.id, blastVisualIndex);
    const impactedEntry = blastVisualIndex.impactedNodeMap.get(node.id);

    const nodeClasses = [
      'acf-dag-node',
      isSelected ? 'acf-dag-node--selected' : '',
      isSearchHit ? 'acf-dag-node--search-hit' : '',
      inCycle ? 'acf-dag-node--cycle' : '',
      isOrphan ? 'acf-dag-node--orphan' : '',
      spof ? 'acf-dag-node--spof' : '',
      blastRole === 'root' ? 'acf-dag-node--blast-root' : '',
      blastRole === 'direct' ? 'acf-dag-node--blast-direct' : '',
      blastRole === 'transitive' ? 'acf-dag-node--blast-transitive' : '',
      blastRole === 'unaffected' ? 'acf-dag-node--dimmed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    // Build compact risk badges along the bottom strip of the card
    const badges: Array<{
      key: string;
      text: string;
      tone: 'cycle' | 'orphan' | 'spof';
      width: number;
    }> = [];
    if (inCycle) {
      const txt = copy.badgeCycleShort;
      badges.push({
        key: 'cycle',
        text: txt,
        tone: 'cycle',
        width: isEn ? 44 : 34,
      });
    }
    if (isOrphan) {
      const txt = copy.badgeOrphanShort;
      badges.push({
        key: 'orphan',
        text: txt,
        tone: 'orphan',
        width: isEn ? 48 : 34,
      });
    }
    if (spof) {
      const txt = copy.badgeSpofShort(spof.directFanOut);
      badges.push({
        key: 'spof',
        text: txt,
        tone: 'spof',
        width: Math.max(54, txt.length * 6.2 + 10),
      });
    }

    let badgeCursorX = 12;

    // Optional blast overlay pill on top-right of the card
    let blastBadge: { text: string; tone: 'blast-root' | 'blast-direct' | 'blast-transitive'; width: number } | null = null;
    if (blastRole === 'root') {
      blastBadge = {
        text: copy.badgeBlastRoot,
        tone: 'blast-root',
        width: isEn ? 52 : 44,
      };
    } else if (blastRole === 'direct') {
      const depth = impactedEntry?.depth ?? 1;
      const txt = copy.badgeBlastDirect(depth);
      blastBadge = {
        text: txt,
        tone: 'blast-direct',
        width: isEn ? 62 : 48,
      };
    } else if (blastRole === 'transitive') {
      const depth = impactedEntry?.depth ?? 2;
      const txt = copy.badgeBlastTransitive(depth);
      blastBadge = {
        text: txt,
        tone: 'blast-transitive',
        width: isEn ? 60 : 48,
      };
    }

    const ariaParts = [
      node.label,
      nodeKindLabel(node.kind, isEn),
      node.status,
      ...(inCycle ? [copy.legendCycle] : []),
      ...(isOrphan ? [copy.legendOrphan] : []),
      ...(spof ? [copy.badgeSpofShort(spof.directFanOut)] : []),
      ...(blastBadge ? [blastBadge.text] : []),
    ];

    return (
      <g
        key={node.id}
        transform={`translate(${x}, ${y})`}
        className={nodeClasses}
        role="button"
        tabIndex={0}
        aria-pressed={isSelected}
        aria-label={ariaParts.join(' - ')}
        data-testid={`dag-node-${node.id}`}
        data-node-id={node.id}
        data-node-kind={node.kind}
        data-risk-cycle={inCycle ? 'true' : 'false'}
        data-risk-orphan={isOrphan ? 'true' : 'false'}
        data-risk-spof={spof ? 'true' : 'false'}
        data-blast-role={blastRole}
        onClick={() => handleNodeClick(node.id)}
        onKeyDown={(e) => handleNodeKeyDown(e, node.id)}
        onMouseEnter={() => setHoveredNodeId(node.id)}
        onMouseLeave={() =>
          setHoveredNodeId((prev) => (prev === node.id ? null : prev))
        }
      >
        <title>{`${node.label} (${node.id}) · ${nodeKindLabel(node.kind, isEn)} · ${node.status}`}</title>

        {/* Red pulsing halo for cycle nodes */}
        {inCycle ? (
          <rect
            x={-4}
            y={-4}
            width={width + 8}
            height={height + 8}
            rx={12}
            className="acf-dag-node-cycle-ring"
          />
        ) : null}

        {/* Main card background */}
        <rect
          width={width}
          height={height}
          rx={9}
          className="acf-dag-node-card"
        />

        {/* Kind semantic accent bar on left edge */}
        <rect
          x={1}
          y={1}
          width={5}
          height={height - 2}
          rx={3}
          fill={KIND_COLOR_VAR[node.kind]}
        />

        {/* Kind + Status micro-line */}
        <text x={12} y={18} className="acf-dag-node-meta">
          {truncateLabel(`${nodeKindLabel(node.kind, isEn)} · ${node.status}`, blastBadge ? 18 : 26)}
        </text>

        {/* Blast impact badge in top-right when simulation active */}
        {blastBadge ? (
          <g transform={`translate(${width - blastBadge.width - 7}, 6)`}>
            <rect
              width={blastBadge.width}
              height={16}
              rx={8}
              className={`acf-dag-svg-badge-bg--${blastBadge.tone}`}
            />
            <text
              x={blastBadge.width / 2}
              y={11}
              textAnchor="middle"
              className={`acf-dag-svg-badge-text--${blastBadge.tone}`}
            >
              {blastBadge.text}
            </text>
          </g>
        ) : null}

        {/* Primary node label */}
        <text x={12} y={38} className="acf-dag-node-title">
          {truncateLabel(node.label, 22)}
        </text>

        {/* Risk badges strip along bottom of card */}
        {badges.length > 0 ? (
          <g transform="translate(0, 48)">
            {badges.map((badge) => {
              const bx = badgeCursorX;
              badgeCursorX += badge.width + 5;
              return (
                <g key={badge.key} transform={`translate(${bx}, 0)`}>
                  <rect
                    width={badge.width}
                    height={16}
                    rx={8}
                    className={`acf-dag-svg-badge-bg--${badge.tone}`}
                  />
                  <text
                    x={badge.width / 2}
                    y={11}
                    textAnchor="middle"
                    className={`acf-dag-svg-badge-text--${badge.tone}`}
                  >
                    {badge.text}
                  </text>
                </g>
              );
            })}
          </g>
        ) : (
          <text x={12} y={60} className="acf-dag-node-meta">
            {truncateLabel(node.id, 24)}
          </text>
        )}
      </g>
    );
  };

  const renderCyclesTab = () => {
    const cycles = graph?.cycles ?? [];
    if (cycles.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.emptyCycles}
        />
      );
    }
    return (
      <div className="acf-dag-finding-list" data-testid="dag-cycles-list">
        {cycles.map((cycle: DependencyCycleFinding) => {
          const isActive = highlightedCycleId === cycle.cycleId;
          const primaryNodeId = cycle.nodeIds[0] ?? cycle.sccNodeIds[0];
          return (
            <div
              key={cycle.cycleId}
              className={`acf-dag-finding-card${isActive ? ' acf-dag-finding-card--active' : ''}`}
              data-testid={`dag-cycle-item-${cycle.cycleId}`}
            >
              <div className="acf-dag-finding-head">
                <Space size={4} wrap>
                  <Tag color={severityAntTagColor(cycle.severity)}>
                    {severityLabel(cycle.severity, isEn)}
                  </Tag>
                  <Tag>{copy.cycleNodesCount(cycle.length)}</Tag>
                  {cycle.isSelfLoop ? (
                    <Tag color="red">{copy.cycleSelfLoopTag}</Tag>
                  ) : null}
                </Space>
              </div>
              <div className="acf-dag-cycle-path">
                {cycle.nodeLabels.join(' -> ')}
              </div>
              {cycle.summary ? (
                <div className="acf-dag-finding-detail">{cycle.summary}</div>
              ) : null}
              <Space size={6} wrap>
                <Button
                  size="small"
                  icon={<AimOutlined />}
                  onClick={() => handleHighlightCycle(cycle)}
                >
                  {copy.highlightCycleBtn}
                </Button>
                {primaryNodeId ? (
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<FireOutlined />}
                    loading={simulatingNodeId === primaryNodeId}
                    onClick={() => void runBlastSimulation(primaryNodeId)}
                  >
                    {copy.simulateOutageBtn}
                  </Button>
                ) : null}
              </Space>
            </div>
          );
        })}
      </div>
    );
  };

  const renderOrphansTab = () => {
    const orphans = graph?.orphans ?? [];
    if (orphans.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.emptyOrphans}
        />
      );
    }
    return (
      <div className="acf-dag-finding-list" data-testid="dag-orphans-list">
        {orphans.map((orphan: DependencyOrphanFinding, idx: number) => {
          const isActive = selectedNodeId === orphan.nodeId;
          return (
            <div
              key={`${orphan.nodeId}-${orphan.reason}-${idx}`}
              className={`acf-dag-finding-card${isActive ? ' acf-dag-finding-card--active' : ''}`}
              data-testid={`dag-orphan-item-${orphan.nodeId}`}
            >
              <div className="acf-dag-finding-head">
                <span className="acf-dag-finding-title">{orphan.label}</span>
                <Space size={4} wrap>
                  <Tag color={severityAntTagColor(orphan.severity)}>
                    {severityLabel(orphan.severity, isEn)}
                  </Tag>
                  <Tag color="gold">{orphanReasonLabel(orphan.reason, isEn)}</Tag>
                </Space>
              </div>
              <div className="acf-dag-finding-detail">
                <Tag>{nodeKindLabel(orphan.kind, isEn)}</Tag>
                {orphan.targetLabel || orphan.targetId ? (
                  <span>
                    {copy.orphanTargetLabel(orphan.targetLabel || orphan.targetId || '')}
                  </span>
                ) : null}
              </div>
              {orphan.detail ? (
                <div className="acf-dag-finding-detail">{orphan.detail}</div>
              ) : null}
              {orphan.recommendation ? (
                <div className="acf-dag-finding-rec">{orphan.recommendation}</div>
              ) : null}
              <Space size={6} wrap>
                <Button
                  size="small"
                  icon={<AimOutlined />}
                  onClick={() => handleFocusNodeOnly(orphan.nodeId)}
                >
                  {copy.focusNodeBtn}
                </Button>
                <Button
                  size="small"
                  icon={<FireOutlined />}
                  loading={simulatingNodeId === orphan.nodeId}
                  onClick={() => void runBlastSimulation(orphan.nodeId)}
                >
                  {copy.simulateOutageBtn}
                </Button>
              </Space>
            </div>
          );
        })}
      </div>
    );
  };

  const renderSpofsTab = () => {
    const spofs = graph?.spofs ?? [];
    if (spofs.length === 0) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={copy.emptySpofs}
        />
      );
    }
    return (
      <div className="acf-dag-finding-list" data-testid="dag-spofs-list">
        {spofs.map((spof: DependencySpofFinding) => {
          const isActive = selectedNodeId === spof.nodeId;
          return (
            <div
              key={spof.nodeId}
              className={`acf-dag-finding-card${isActive ? ' acf-dag-finding-card--active' : ''}`}
              data-testid={`dag-spof-item-${spof.nodeId}`}
            >
              <div className="acf-dag-finding-head">
                <span className="acf-dag-finding-title">{spof.label}</span>
                <Tag color={severityAntTagColor(spof.severity)}>
                  {severityLabel(spof.severity, isEn)}
                </Tag>
              </div>
              <div className="acf-dag-spof-metrics">
                <span className="acf-dag-spof-pill">
                  {copy.spofDirectFanOut(spof.directFanOut)}
                </span>
                <span className="acf-dag-spof-pill">
                  {copy.spofTransitiveDownstream(spof.transitiveDownstreamCount)}
                </span>
                <Tag>{nodeKindLabel(spof.kind, isEn)}</Tag>
              </div>
              {spof.reason ? (
                <div className="acf-dag-finding-detail">{spof.reason}</div>
              ) : null}
              {spof.recommendation ? (
                <div className="acf-dag-finding-rec">{spof.recommendation}</div>
              ) : null}
              <Space size={6} wrap>
                <Button
                  size="small"
                  icon={<AimOutlined />}
                  onClick={() => handleFocusNodeOnly(spof.nodeId)}
                >
                  {copy.focusNodeBtn}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<FireOutlined />}
                  data-testid={`dag-simulate-spof-${spof.nodeId}`}
                  loading={simulatingNodeId === spof.nodeId}
                  onClick={() => void runBlastSimulation(spof.nodeId)}
                >
                  {copy.simulateOutageBtn}
                </Button>
              </Space>
            </div>
          );
        })}
      </div>
    );
  };

  const renderBlastTab = () => {
    if (simulatingNodeId && !blastResult) {
      return (
        <div style={{ padding: '40px 12px', textAlign: 'center' }} data-testid="dag-blast-loading">
          <Spin />
          <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
            {copy.blastSimulating}
          </Text>
        </div>
      );
    }

    if (blastError) {
      return (
        <Alert
          type="error"
          showIcon
          data-testid="dag-blast-error"
          title={copy.blastErrorTitle}
          description={blastError}
          action={
            selectedNodeId ? (
              <Button
                size="small"
                onClick={() => void runBlastSimulation(selectedNodeId)}
              >
                {copy.retryBtn}
              </Button>
            ) : null
          }
        />
      );
    }

    if (!blastResult) {
      const topSpof = graph?.spofs[0] ?? null;
      const firstNode = graph?.nodes[0] ?? null;
      return (
        <div className="acf-dag-blast-section" data-testid="dag-blast-empty">
          <Alert
            type="info"
            showIcon
            title={copy.blastPromptTitle}
            description={copy.blastPromptDesc}
          />
          {topSpof ? (
            <Button
              type="primary"
              icon={<FireOutlined />}
              data-testid="dag-blast-quick-sim-btn"
              onClick={() => void runBlastSimulation(topSpof.nodeId)}
            >
              {copy.blastQuickSimulateTopSpof(topSpof.label)}
            </Button>
          ) : firstNode ? (
            <Button
              type="primary"
              icon={<FireOutlined />}
              data-testid="dag-blast-quick-sim-btn"
              onClick={() => void runBlastSimulation(firstNode.id)}
            >
              {copy.blastQuickSimulateFirst(firstNode.label)}
            </Button>
          ) : null}
        </div>
      );
    }

    const impactedKinds = DEPENDENCY_NODE_KINDS.filter(
      (kind) => (blastResult.impactedCountByKind[kind] ?? 0) > 0,
    );

    return (
      <div className="acf-dag-blast-section" data-testid="dag-blast-panel">
        {simulatingNodeId ? (
          <Alert type="info" showIcon title={copy.blastSimulating} />
        ) : null}

        {/* Severity tier & target summary banner */}
        <div
          className={`acf-dag-blast-banner acf-dag-blast-banner--${blastResult.severity}`}
          data-testid="dag-blast-severity-banner"
          data-severity={blastResult.severity}
        >
          <div className="acf-dag-finding-head">
            <span className="acf-dag-finding-title">
              {blastResult.targetNode.label}
            </span>
            <Tag
              color={severityAntTagColor(blastResult.severity)}
              data-testid="dag-blast-severity-tag"
            >
              {copy.blastSeverityLabel(severityLabel(blastResult.severity, isEn))}
            </Tag>
          </div>
          <Space size={6} wrap>
            <Tag>{nodeKindLabel(blastResult.targetNode.kind, isEn)}</Tag>
            <Tag>{copy.blastDepthInfo(blastResult.reachedDepth, blastResult.maxDepth)}</Tag>
            {blastResult.truncatedByMaxDepth ? (
              <Tag color="warning">{copy.blastTruncatedTag}</Tag>
            ) : null}
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {copy.blastSimulatedAt(formatDateTime(blastResult.simulatedAt))}
          </Text>
        </div>

        {/* Impacted count breakdown */}
        <div className="acf-dag-blast-counts" data-testid="dag-blast-counts">
          <div className="acf-dag-blast-stat">
            <span className="acf-dag-blast-stat-num" data-testid="dag-blast-total-count">
              {blastResult.totalImpactedCount}
            </span>
            <span className="acf-dag-blast-stat-label">{copy.blastTotalImpacted}</span>
          </div>
          <div className="acf-dag-blast-stat">
            <span className="acf-dag-blast-stat-num" data-testid="dag-blast-direct-count">
              {blastResult.directImpactedCount}
            </span>
            <span className="acf-dag-blast-stat-label">{copy.blastDirectImpacted}</span>
          </div>
          <div className="acf-dag-blast-stat">
            <span className="acf-dag-blast-stat-num" data-testid="dag-blast-transitive-count">
              {blastResult.transitiveImpactedCount}
            </span>
            <span className="acf-dag-blast-stat-label">
              {copy.blastTransitiveImpacted}
            </span>
          </div>
        </div>

        {/* Impacted count by kind */}
        {impactedKinds.length > 0 ? (
          <div>
            <h4 className="acf-dag-section-heading">{copy.blastBreakdownHeading}</h4>
            <div className="acf-dag-kind-breakdown" data-testid="dag-blast-kind-breakdown">
              {impactedKinds.map((kind) => (
                <span key={kind} className="acf-dag-kind-breakdown-chip">
                  <span
                    className="acf-dag-kind-dot"
                    style={{ backgroundColor: KIND_COLOR_VAR[kind] }}
                  />
                  <span>{nodeKindLabel(kind, isEn)}</span>
                  <strong>{blastResult.impactedCountByKind[kind]}</strong>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {/* Downstream impacted nodes (Direct vs Transitive) */}
        {blastResult.totalImpactedCount === 0 ? (
          <Alert type="success" showIcon title={copy.blastNoDownstream} />
        ) : (
          <>
            {blastResult.directImpacted.length > 0 ? (
              <div>
                <h4 className="acf-dag-section-heading">
                  {copy.blastDirectHeading(blastResult.directImpacted.length)}
                </h4>
                <div className="acf-dag-finding-list" data-testid="dag-blast-direct-list">
                  {blastResult.directImpacted.map((item) => (
                    <div
                      key={item.nodeId}
                      className="acf-dag-impacted-item acf-dag-impacted-item--direct"
                    >
                      <div className="acf-dag-finding-head">
                        <span className="acf-dag-finding-title">{item.label}</span>
                        <Space size={4}>
                          <Tag color="error">{copy.hopBadge(item.depth)}</Tag>
                          <Tag>{nodeKindLabel(item.kind, isEn)}</Tag>
                        </Space>
                      </div>
                      <div className="acf-dag-finding-detail">
                        {edgeRelationLabel(item.viaRelation, isEn)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {blastResult.transitiveImpacted.length > 0 ? (
              <div>
                <h4 className="acf-dag-section-heading">
                  {copy.blastTransitiveHeading(blastResult.transitiveImpacted.length)}
                </h4>
                <div className="acf-dag-finding-list" data-testid="dag-blast-transitive-list">
                  {blastResult.transitiveImpacted.map((item) => (
                    <div
                      key={item.nodeId}
                      className="acf-dag-impacted-item acf-dag-impacted-item--transitive"
                    >
                      <div className="acf-dag-finding-head">
                        <span className="acf-dag-finding-title">{item.label}</span>
                        <Space size={4}>
                          <Tag color="warning">{copy.hopBadge(item.depth)}</Tag>
                          <Tag>{nodeKindLabel(item.kind, isEn)}</Tag>
                        </Space>
                      </div>
                      <div className="acf-dag-finding-detail">
                        {edgeRelationLabel(item.viaRelation, isEn)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}

        {/* Ordered Mitigation Checklist */}
        <div>
          <h4 className="acf-dag-section-heading">
            {copy.blastMitigationHeading(blastResult.mitigationChecklist.length)}
          </h4>
          {blastResult.mitigationChecklist.length === 0 ? (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.blastNoMitigations}
            </Text>
          ) : (
            <ol className="acf-dag-mitigation-list" data-testid="dag-blast-mitigations">
              {blastResult.mitigationChecklist.map((step) => (
                <li
                  key={`${step.order}-${step.action}`}
                  className="acf-dag-mitigation-item"
                  data-testid={`dag-mitigation-step-${step.order}`}
                >
                  <span className="acf-dag-mitigation-order">{step.order}</span>
                  <div className="acf-dag-mitigation-body">
                    <div className="acf-dag-finding-head">
                      <span className="acf-dag-finding-title">{step.action}</span>
                      <Space size={4}>
                        <Tag color={mitigationPriorityTagColor(step.priority)}>
                          {step.priority.toUpperCase()}
                        </Tag>
                        {step.affectedNodeIds.length > 0 ? (
                          <Tag>{copy.blastAffectedNodesBadge(step.affectedNodeIds.length)}</Tag>
                        ) : null}
                      </Space>
                    </div>
                    {step.detail ? (
                      <div className="acf-dag-finding-detail">{step.detail}</div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        <Space wrap>
          <Button
            size="small"
            type="primary"
            ghost
            icon={<FireOutlined />}
            loading={simulatingNodeId === blastResult.targetNode.id}
            onClick={() => void runBlastSimulation(blastResult.targetNode.id)}
          >
            {copy.resimulateBtn}
          </Button>
          <Button
            size="small"
            icon={<ClearOutlined />}
            onClick={clearBlastOverlay}
          >
            {copy.clearBlastBtn}
          </Button>
        </Space>
      </div>
    );
  };

  const healthScore = graph?.stats.healthScore ?? 100;
  const healthTone = healthPillTone(healthScore);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={1220}
      destroyOnHidden
      className="acf-dag-modal"
      data-testid="dependency-dag-blast-modal"
      title={
        <div className="acf-dag-header-meta">
          <Space size={8}>
            <ApartmentOutlined />
            <span>{copy.modalTitle}</span>
          </Space>
          <Tag color={trimmedProjectId ? 'blue' : 'default'}>
            {trimmedProjectId
              ? copy.projectScopeBadge(trimmedProjectId)
              : copy.fleetScopeBadge}
          </Tag>
          {graph ? (
            <span
              className={`acf-dag-health-pill acf-dag-health-pill--${healthTone}`}
              data-testid="dag-health-score"
            >
              <SafetyCertificateOutlined />
              {copy.healthBadge(healthScore)}
            </span>
          ) : null}
        </div>
      }
      footer={
        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {graph ? copy.generatedAt(formatDateTime(graph.generatedAt)) : ''}
          </Text>
          <Button onClick={onClose}>{copy.closeBtn}</Button>
        </Space>
      }
    >
      {graphError ? (
        <Alert
          type="error"
          showIcon
          data-testid="dag-graph-error"
          title={copy.loadErrorTitle}
          description={graphError}
          action={
            <Button size="small" onClick={() => void loadGraph()}>
              {copy.retryBtn}
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}

      {degradedSourcesList.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          data-testid="dag-degraded-alert"
          title={copy.degradedTitle}
          description={copy.degradedDesc(degradedSourcesList.join(', '))}
          style={{ marginBottom: 12 }}
        />
      ) : null}

      {/* KPI Strip */}
      {graph ? (
        <div className="acf-dag-kpi-grid" data-testid="dag-kpi-grid">
          <div className="acf-dag-kpi-card">
            <span className="acf-dag-kpi-label">{copy.kpiTopology}</span>
            <span className="acf-dag-kpi-value">{graph.stats.totalNodes}</span>
            <span className="acf-dag-kpi-sub">
              {copy.kpiTopologySub(graph.stats.totalEdges)}
            </span>
          </div>
          <div
            className={`acf-dag-kpi-card${graph.stats.cycleCount > 0 ? ' acf-dag-kpi-card--cycle' : ''}`}
          >
            <span className="acf-dag-kpi-label">{copy.kpiCycles}</span>
            <span className="acf-dag-kpi-value" data-testid="dag-kpi-cycles">
              {graph.stats.cycleCount}
            </span>
            <span className="acf-dag-kpi-sub">{copy.kpiCyclesSub}</span>
          </div>
          <div
            className={`acf-dag-kpi-card${graph.stats.orphanCount > 0 ? ' acf-dag-kpi-card--orphan' : ''}`}
          >
            <span className="acf-dag-kpi-label">{copy.kpiOrphans}</span>
            <span className="acf-dag-kpi-value" data-testid="dag-kpi-orphans">
              {graph.stats.orphanCount}
            </span>
            <span className="acf-dag-kpi-sub">{copy.kpiOrphansSub}</span>
          </div>
          <div
            className={`acf-dag-kpi-card${graph.stats.spofCount > 0 ? ' acf-dag-kpi-card--spof' : ''}`}
          >
            <span className="acf-dag-kpi-label">{copy.kpiSpofs}</span>
            <span className="acf-dag-kpi-value" data-testid="dag-kpi-spofs">
              {graph.stats.spofCount}
            </span>
            <span className="acf-dag-kpi-sub">{copy.kpiSpofsSub}</span>
          </div>
        </div>
      ) : null}

      {/* Toolbar */}
      <div className="acf-dag-toolbar">
        <div className="acf-dag-toolbar-group">
          <Input
            allowClear
            size="small"
            style={{ width: 240 }}
            prefix={<SearchOutlined />}
            placeholder={copy.searchPlaceholder}
            aria-label={copy.searchAria}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {copy.maxDepthLabel}
            </Text>
            <InputNumber
              size="small"
              min={BLAST_RADIUS_MIN_DEPTH}
              max={BLAST_RADIUS_MAX_DEPTH}
              value={maxDepth}
              aria-label={copy.maxDepthAria}
              style={{ width: 64 }}
              onChange={(val) => {
                if (typeof val === 'number' && Number.isFinite(val)) {
                  setMaxDepth(clampBlastMaxDepth(val));
                }
              }}
            />
          </Space>
        </div>
        <div className="acf-dag-toolbar-group">
          {blastResult ? (
            <Button
              size="small"
              icon={<ClearOutlined />}
              data-testid="dag-clear-blast-btn"
              onClick={clearBlastOverlay}
            >
              {copy.clearBlastBtn}
            </Button>
          ) : null}
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loadingGraph}
            data-testid="dag-refresh-btn"
            onClick={() => {
              clearBlastOverlay();
              void loadGraph();
            }}
          >
            {copy.refreshBtn}
          </Button>
        </div>
      </div>

      {/* Kind filter pills */}
      {graph && presentKinds.length > 0 ? (
        <div className="acf-dag-kind-filter-bar" role="group" aria-label="Filter by kind">
          <button
            type="button"
            className={`acf-dag-kind-chip${kindFilter === 'all' ? ' acf-dag-kind-chip--active' : ''}`}
            onClick={() => setKindFilter('all')}
          >
            {copy.filterAllKinds(graph.nodes.length)}
          </button>
          {presentKinds.map((kind) => (
            <button
              key={kind}
              type="button"
              className={`acf-dag-kind-chip${kindFilter === kind ? ' acf-dag-kind-chip--active' : ''}`}
              onClick={() =>
                setKindFilter((prev) => (prev === kind ? 'all' : kind))
              }
            >
              <span
                className="acf-dag-kind-dot"
                style={{ backgroundColor: KIND_COLOR_VAR[kind] }}
              />
              <span>{`${nodeKindLabel(kind, isEn)} (${graph.stats.nodeCountByKind[kind]})`}</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Main split workspace: SVG Graph (left) + Risk Findings Sidebar (right) */}
      <div className="acf-dag-workspace">
        <div className="acf-dag-graph-pane">
          <div className="acf-dag-graph-topbar">
            <div className="acf-dag-legend">
              <span className="acf-dag-legend-item">
                <span className="acf-dag-legend-swatch acf-dag-legend-swatch--cycle" />
                {copy.legendCycle}
              </span>
              <span className="acf-dag-legend-item">
                <span className="acf-dag-legend-swatch acf-dag-legend-swatch--orphan" />
                {copy.legendOrphan}
              </span>
              <span className="acf-dag-legend-item">
                <span className="acf-dag-legend-swatch acf-dag-legend-swatch--spof" />
                {copy.legendSpof}
              </span>
              {blastVisualIndex.active ? (
                <>
                  <span className="acf-dag-legend-item">
                    <span className="acf-dag-legend-swatch acf-dag-legend-swatch--direct" />
                    {copy.legendDirect}
                  </span>
                  <span className="acf-dag-legend-item">
                    <span className="acf-dag-legend-swatch acf-dag-legend-swatch--transitive" />
                    {copy.legendTransitive}
                  </span>
                </>
              ) : null}
            </div>
            <Space size={4}>
              <Tooltip title={copy.zoomOutAria}>
                <Button
                  size="small"
                  icon={<ZoomOutOutlined />}
                  aria-label={copy.zoomOutAria}
                  disabled={zoomIndex <= 0}
                  onClick={() => setZoomIndex((z) => Math.max(0, z - 1))}
                />
              </Tooltip>
              <Button
                size="small"
                aria-label={copy.zoomResetAria}
                onClick={() => setZoomIndex(1)}
              >
                {`${Math.round(zoomScale * 100)}%`}
              </Button>
              <Tooltip title={copy.zoomInAria}>
                <Button
                  size="small"
                  icon={<ZoomInOutlined />}
                  aria-label={copy.zoomInAria}
                  disabled={zoomIndex >= ZOOM_STEPS.length - 1}
                  onClick={() =>
                    setZoomIndex((z) => Math.min(ZOOM_STEPS.length - 1, z + 1))
                  }
                />
              </Tooltip>
            </Space>
          </div>

          <div
            className={`acf-dag-canvas-scroll${blastVisualIndex.active ? ' acf-dag-canvas--blast-active' : ''}`}
            data-testid="dependency-dag-canvas"
            data-blast-active={blastVisualIndex.active ? 'true' : 'false'}
          >
            {loadingGraph && !graph ? (
              <div style={{ padding: '72px 24px', textAlign: 'center' }}>
                <Spin />
              </div>
            ) : !graph || graph.nodes.length === 0 ? (
              <div style={{ padding: '64px 24px' }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.emptyGraphDesc}
                />
              </div>
            ) : layout.nodes.length === 0 ? (
              <div style={{ padding: '64px 24px', textAlign: 'center' }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.emptyFilteredDesc}
                >
                  <Button
                    size="small"
                    onClick={() => {
                      setKindFilter('all');
                      setSearchQuery('');
                    }}
                  >
                    {copy.resetFiltersBtn}
                  </Button>
                </Empty>
              </div>
            ) : (
              <svg
                className="acf-dag-svg"
                data-testid="dependency-dag-svg"
                role="img"
                aria-label={copy.svgAriaLabel}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                width={Math.round(layout.width * zoomScale)}
                height={Math.round(layout.height * zoomScale)}
              >
                <defs>
                  <marker
                    id="acf-dag-arrow-default"
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--acf-dag-edge-idle)" />
                  </marker>
                  <marker
                    id="acf-dag-arrow-active"
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--acf-color-primary)" />
                  </marker>
                  <marker
                    id="acf-dag-arrow-cycle"
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--acf-color-danger)" />
                  </marker>
                  <marker
                    id="acf-dag-arrow-blast-direct"
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--acf-color-danger)" />
                  </marker>
                  <marker
                    id="acf-dag-arrow-blast-transitive"
                    viewBox="0 0 10 10"
                    refX="8.5"
                    refY="5"
                    markerWidth="6.5"
                    markerHeight="6.5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--acf-dag-blast-transitive)" />
                  </marker>
                </defs>

                {/* Column lane bands and headers */}
                <g className="acf-dag-lanes">
                  {layout.columns.map((col) => (
                    <g key={col.kind} data-testid={`dag-lane-${col.kind}`}>
                      <rect
                        x={col.x - 10}
                        y={12}
                        width={col.width + 20}
                        height={layout.height - 24}
                        rx={12}
                        className="acf-dag-lane-band"
                      />
                      <rect
                        x={col.x}
                        y={18}
                        width={col.width}
                        height={26}
                        rx={13}
                        className="acf-dag-lane-header-pill"
                      />
                      <circle
                        cx={col.x + 14}
                        cy={31}
                        r={4.5}
                        fill={KIND_COLOR_VAR[col.kind]}
                      />
                      <text
                        x={col.x + 25}
                        y={35}
                        className="acf-dag-lane-header-text"
                      >
                        {nodeKindLabel(col.kind, isEn)}
                      </text>
                      <text
                        x={col.x + col.width - 12}
                        y={35}
                        textAnchor="end"
                        className="acf-dag-lane-count-text"
                      >
                        {col.nodeCount}
                      </text>
                    </g>
                  ))}
                </g>

                {/* Directed dependency edges */}
                <g className="acf-dag-edges">
                  {layout.edges.map((layoutEdge) => renderSvgEdge(layoutEdge))}
                </g>

                {/* Interactive nodes */}
                <g className="acf-dag-nodes">
                  {layout.nodes.map((layoutNode) => renderSvgNode(layoutNode))}
                </g>
              </svg>
            )}
          </div>

          {/* Selected node footer action bar */}
          <div className="acf-dag-selection-bar" data-testid="dag-selection-bar">
            {selectedNode ? (
              <>
                <div className="acf-dag-selection-info">
                  <Tag>{nodeKindLabel(selectedNode.kind, isEn)}</Tag>
                  <span className="acf-dag-selection-label">{selectedNode.label}</span>
                  <span className="acf-dag-selection-id">{selectedNode.id}</span>
                </div>
                <Space size={6}>
                  <Button
                    size="small"
                    type="primary"
                    icon={<FireOutlined />}
                    data-testid="dag-simulate-outage-btn"
                    loading={simulatingNodeId === selectedNode.id}
                    onClick={() => void runBlastSimulation(selectedNode.id)}
                  >
                    {copy.simulateOutageBtn}
                  </Button>
                </Space>
              </>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ThunderboltOutlined style={{ marginRight: 6 }} />
                {copy.selectedNoneHint}
              </Text>
            )}
          </div>
        </div>

        {/* Risk Findings & Blast Radius Sidebar */}
        <aside className="acf-dag-sidebar" data-testid="dag-findings-sidebar">
          <Tabs
            size="small"
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as DependencyDagSidebarTab)}
            items={[
              {
                key: 'cycles',
                label: (
                  <Space size={4}>
                    <AlertOutlined />
                    <span>{copy.tabCycles(graph?.cycles.length ?? 0)}</span>
                  </Space>
                ),
                children: renderCyclesTab(),
              },
              {
                key: 'orphans',
                label: (
                  <Space size={4}>
                    <DisconnectOutlined />
                    <span>{copy.tabOrphans(graph?.orphans.length ?? 0)}</span>
                  </Space>
                ),
                children: renderOrphansTab(),
              },
              {
                key: 'spofs',
                label: (
                  <Space size={4}>
                    <ClusterOutlined />
                    <span>{copy.tabSpofs(graph?.spofs.length ?? 0)}</span>
                  </Space>
                ),
                children: renderSpofsTab(),
              },
              {
                key: 'blast',
                label: (
                  <Space size={4}>
                    <NodeIndexOutlined />
                    <span>{copy.tabBlast}</span>
                  </Space>
                ),
                children: renderBlastTab(),
              },
            ]}
          />
        </aside>
      </div>
    </Modal>
  );
}

export default DependencyDagBlastModal;
