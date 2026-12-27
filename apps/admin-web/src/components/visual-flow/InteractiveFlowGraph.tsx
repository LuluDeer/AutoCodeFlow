// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1963 > 900、InteractiveFlowGraph@L986 函数体 1182 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Button, Empty, Space, Tag, Tooltip, Typography, theme } from 'antd';
import {
  AimOutlined,
  CloseOutlined,
  ColumnHeightOutlined,
  ColumnWidthOutlined,
  ExclamationCircleOutlined,
  WarningOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS, SEMANTIC_COLORS, SEMANTIC_TEXT } from '../../theme/tokens';

const { Text } = Typography;

// ── Core Flow Graph Types ────────────────────────────────────────────────────

export type FlowDirection = 'LR' | 'TB';

export type FlowNodeKind =
  | 'start'
  | 'trigger'
  | 'script'
  | 'task'
  | 'sop'
  | 'employee'
  | 'agent'
  | 'approval'
  | 'condition'
  | 'merge'
  | 'wait'
  | 'end';

export type FlowNodeStatus =
  | 'idle'
  | 'pending'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'warning'
  | 'skipped';

export type FlowDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface FlowNodeDiagnostic {
  id?: string;
  severity: FlowDiagnosticSeverity;
  code?: string;
  message: string;
  line?: number;
  suggestion?: string;
}

export interface FlowNode {
  id: string;
  label: string;
  subtitle?: string;
  kind: FlowNodeKind;
  status?: FlowNodeStatus;
  badge?: string;
  description?: string;
  lineStart?: number;
  lineEnd?: number;
  config?: Record<string, unknown>;
  diagnostics?: FlowNodeDiagnostic[];
  meta?: Record<string, string | number | boolean | null | undefined>;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  branchKey?: string | null;
  condition?: string;
  animated?: boolean;
  dashed?: boolean;
  status?: FlowNodeStatus;
}

export interface PositionedFlowNode {
  node: FlowNode;
  layer: number;
  slot: number;
  x: number;
  y: number;
  width: number;
  height: number;
  inCycle: boolean;
}

export interface PositionedFlowEdge {
  edge: FlowEdge;
  from: PositionedFlowNode;
  to: PositionedFlowNode;
  isBackEdge: boolean;
  isSelfLoop: boolean;
}

export interface FlowLayoutResult {
  nodes: PositionedFlowNode[];
  edges: PositionedFlowEdge[];
  width: number;
  height: number;
  layerCount: number;
  hasCycle: boolean;
  cycleNodeIds: string[];
  topologicalOrder: string[];
}

export interface InteractiveFlowGraphProps {
  nodes: readonly FlowNode[];
  edges: readonly FlowEdge[];
  defaultDirection?: FlowDirection;
  selectedNodeId?: string | null;
  defaultSelectedNodeId?: string | null;
  onSelectNode?: (node: FlowNode | null) => void;
  height?: number | string;
  title?: string;
  emptyText?: string;
  showInspector?: boolean;
  showToolbar?: boolean;
  extraToolbar?: ReactNode;
  onDiagnosticClick?: (diagnostic: FlowNodeDiagnostic, node: FlowNode) => void;
  className?: string;
  style?: CSSProperties;
}

// ── Orchestration Graph Validate & Export Contract Types (re-exported by api/sopValidate.ts) ─

export type OrchestrationNodeTypeValue =
  | 'script'
  | 'sop'
  | 'agent_run'
  | 'employee_node'
  | 'human_approval'
  | 'wait_event'
  | 'merge_decision';

export type OrchestrationJoinPolicyValue = 'all' | 'any' | 'brain';

export interface ValidateGraphNodeInput {
  id?: string;
  nodeKey: string;
  nodeType: string;
  joinPolicy?: string | null;
  config?: unknown;
  slaMs?: unknown;
  maxAttempts?: unknown;
}

export interface ValidateGraphEdgeInput {
  fromNodeKey?: string;
  toNodeKey?: string;
  fromNodeId?: string;
  toNodeId?: string;
  branchKey?: string | null;
  condition?: unknown;
  inputMapping?: unknown;
}

export interface ValidateOrchestrationGraphPayload {
  name?: string;
  version?: unknown;
  spec?: unknown;
  inputSchema?: unknown;
  nodes: ValidateGraphNodeInput[];
  edges?: ValidateGraphEdgeInput[];
}

export interface GraphValidationIssue {
  code: string;
  path: string;
  message: string;
}

export interface GraphValidationSummary {
  nodeCount: number;
  edgeCount: number;
  rootNodeKeys: string[];
  topologicalOrder: string[];
  hasCycle: boolean;
}

export interface ValidateOrchestrationGraphResult {
  valid: boolean;
  errors: GraphValidationIssue[];
  warnings: GraphValidationIssue[];
  summary: GraphValidationSummary;
}

export interface ExportedGraphMeta {
  id: string;
  name: string;
  version: number;
  ownerEmployeeId: string;
  status: string;
  dedupeKey: string;
  spec: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}

export interface ExportedGraphNode {
  nodeKey: string;
  nodeType: OrchestrationNodeTypeValue;
  joinPolicy: OrchestrationJoinPolicyValue | null;
  config: Record<string, unknown>;
  slaMs: number | null;
  maxAttempts: number;
}

export interface ExportedGraphEdge {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey: string | null;
  condition: Record<string, unknown>;
  inputMapping: Record<string, unknown>;
}

export interface OrchestrationGraphExport {
  schemaVersion: string;
  exportedAt: string;
  graph: ExportedGraphMeta;
  nodes: ExportedGraphNode[];
  edges: ExportedGraphEdge[];
}

// ── Geometry & Zoom Constants ────────────────────────────────────────────────

const NODE_WIDTH = 224;
const NODE_HEIGHT = 86;
const LR_COL_GAP = 84;
const LR_ROW_GAP = 32;
const TB_COL_GAP = 42;
const TB_ROW_GAP = 68;
const CANVAS_PAD = 40;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.6;
const ZOOM_STEP = 0.15;

// ── Scoped CSS (Explicit transition-property only; strict reduced-motion fallback) ─

const VFLOW_STYLE_SHEET = `
@keyframes acf-vflow-dash-flow {
  from { stroke-dashoffset: 24; }
  to { stroke-dashoffset: 0; }
}
@keyframes acf-vflow-pulse-ring {
  0%, 100% { opacity: 0.72; }
  50% { opacity: 0.2; }
}
.acf-vflow-edge-running {
  animation: acf-vflow-dash-flow 1.15s linear infinite;
}
.acf-vflow-node-pulse {
  animation: acf-vflow-pulse-ring 1.8s ease-in-out infinite;
}
.acf-vflow-node-card {
  cursor: pointer;
  outline: none;
  transition-property: opacity;
  transition-duration: 160ms;
  transition-timing-function: ease;
}
.acf-vflow-node-card:focus-visible .acf-vflow-node-focus {
  opacity: 1;
}
.acf-vflow-edge-path {
  transition-property: stroke, stroke-width, opacity;
  transition-duration: 160ms;
  transition-timing-function: ease;
}
.acf-vflow-stage {
  transition-property: transform;
  transition-duration: 140ms;
  transition-timing-function: ease-out;
}
.acf-vflow-stage--dragging {
  transition-property: none;
}
@media (prefers-reduced-motion: reduce) {
  .acf-vflow-edge-running,
  .acf-vflow-node-pulse {
    animation: none !important;
  }
  .acf-vflow-node-card,
  .acf-vflow-edge-path,
  .acf-vflow-stage {
    transition-property: none !important;
    transition-duration: 0ms !important;
  }
}
`;

// ── Color & Theme Helpers ────────────────────────────────────────────────────

function isZhLocale(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

function isDarkHexColor(hex: string): boolean {
  const clean = hex.trim();
  const full = /^#([0-9a-f]{6})$/i.exec(clean);
  if (full) {
    const num = parseInt(full[1], 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
  }
  const short = /^#([0-9a-f]{3})$/i.exec(clean);
  if (short) {
    const r = parseInt(short[1][0] + short[1][0], 16);
    const g = parseInt(short[1][1] + short[1][1], 16);
    const b = parseInt(short[1][2] + short[1][2], 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
  }
  return false;
}

function clampZoom(next: number): number {
  const rounded = Math.round(next * 100) / 100;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, rounded));
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

// ── Kahn Topological Layered Layout (Cycle-Safe Fallback) ────────────────────

function computeFlowLayoutInternal(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  direction: FlowDirection,
): FlowLayoutResult {
  if (nodes.length === 0) {
    return {
      nodes: [],
      edges: [],
      width: 320,
      height: 180,
      layerCount: 0,
      hasCycle: false,
      cycleNodeIds: [],
      topologicalOrder: [],
    };
  }

  const orderIndex = new Map<string, number>();
  const nodeById = new Map<string, FlowNode>();
  nodes.forEach((n, idx) => {
    orderIndex.set(n.id, idx);
    nodeById.set(n.id, n);
  });

  const validEdges = edges.filter((e) => nodeById.has(e.source) && nodeById.has(e.target));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
    inDegree.set(node.id, 0);
  }

  // Deduplicate directed pairs for topological degree calculation; ignore self-loops in degree.
  const seenPairs = new Set<string>();
  for (const edge of validEdges) {
    if (edge.source === edge.target) continue;
    const key = `${edge.source}\0${edge.target}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    outgoing.get(edge.source)?.push(edge.target);
    incoming.get(edge.target)?.push(edge.source);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const layerById = new Map<string, number>();
  const visited = new Set<string>();
  const topologicalOrder: string[] = [];

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
      layerById.set(node.id, 0);
    }
  }

  const drainQueue = () => {
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      topologicalOrder.push(current);
      const currentLayer = layerById.get(current) ?? 0;
      for (const nextId of outgoing.get(current) ?? []) {
        if (visited.has(nextId)) continue;
        const nextLayer = Math.max(layerById.get(nextId) ?? 0, currentLayer + 1);
        layerById.set(nextId, nextLayer);
        const rem = (inDegree.get(nextId) ?? 0) - 1;
        inDegree.set(nextId, rem);
        if (rem <= 0) {
          queue.push(nextId);
        }
      }
    }
  };

  drainQueue();

  // Cycle-safe fallback: iteratively break cycles on remaining unvisited nodes.
  const cycleNodeIds: string[] = [];
  if (visited.size < nodes.length) {
    for (const node of nodes) {
      if (!visited.has(node.id)) {
        cycleNodeIds.push(node.id);
      }
    }
    const maxAssignedLayer = () => {
      let max = 0;
      for (const val of layerById.values()) {
        if (val > max) max = val;
      }
      return max;
    };

    while (visited.size < nodes.length) {
      const unvisited = nodes.filter((n) => !visited.has(n.id));
      unvisited.sort((a, b) => {
        const aPreds = (incoming.get(a.id) ?? []).filter((p) => visited.has(p)).length;
        const bPreds = (incoming.get(b.id) ?? []).filter((p) => visited.has(p)).length;
        if (aPreds !== bPreds) return bPreds - aPreds;
        const aDeg = inDegree.get(a.id) ?? 0;
        const bDeg = inDegree.get(b.id) ?? 0;
        if (aDeg !== bDeg) return aDeg - bDeg;
        return (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
      });

      const seed = unvisited[0];
      const visitedPredLayers = (incoming.get(seed.id) ?? [])
        .filter((p) => visited.has(p))
        .map((p) => layerById.get(p) ?? 0);
      const seedLayer =
        visitedPredLayers.length > 0
          ? Math.max(...visitedPredLayers) + 1
          : layerById.has(seed.id)
            ? layerById.get(seed.id)!
            : maxAssignedLayer() + (visited.size > 0 ? 1 : 0);

      layerById.set(seed.id, seedLayer);
      inDegree.set(seed.id, 0);
      queue.push(seed.id);
      drainQueue();
    }
  }

  const cycleSet = new Set(cycleNodeIds);

  // Group into layers and order slots using predecessor barycenter heuristic.
  const maxLayer = Math.max(0, ...[...layerById.values()]);
  const layers: FlowNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of nodes) {
    const layer = layerById.get(node.id) ?? 0;
    layers[layer].push(node);
  }

  const slotIndex = new Map<string, number>();
  layers.forEach((group, layerIdx) => {
    if (layerIdx === 0) {
      group.sort((a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0));
    } else {
      group.sort((a, b) => {
        const score = (id: string) => {
          const preds = (incoming.get(id) ?? []).filter((p) => (layerById.get(p) ?? 0) < layerIdx);
          if (preds.length === 0) return Number.POSITIVE_INFINITY;
          const sum = preds.reduce((acc, p) => acc + (slotIndex.get(p) ?? 0), 0);
          return sum / preds.length;
        };
        const sa = score(a.id);
        const sb = score(b.id);
        if (sa !== sb) return sa - sb;
        return (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0);
      });
    }
    group.forEach((n, idx) => slotIndex.set(n.id, idx));
  });

  const maxSlotsInLayer = Math.max(1, ...layers.map((g) => g.length));
  const positionedNodes: PositionedFlowNode[] = [];
  const positionedById = new Map<string, PositionedFlowNode>();

  let canvasWidth: number;
  let canvasHeight: number;

  if (direction === 'LR') {
    const colStep = NODE_WIDTH + LR_COL_GAP;
    const rowStep = NODE_HEIGHT + LR_ROW_GAP;
    const contentHeight = maxSlotsInLayer * NODE_HEIGHT + Math.max(0, maxSlotsInLayer - 1) * LR_ROW_GAP;
    canvasWidth = CANVAS_PAD * 2 + layers.length * NODE_WIDTH + Math.max(0, layers.length - 1) * LR_COL_GAP;
    canvasHeight = CANVAS_PAD * 2 + contentHeight;

    layers.forEach((group, layerIdx) => {
      const groupHeight = group.length * NODE_HEIGHT + Math.max(0, group.length - 1) * LR_ROW_GAP;
      const startY = CANVAS_PAD + (contentHeight - groupHeight) / 2;
      group.forEach((node, slot) => {
        const item: PositionedFlowNode = {
          node,
          layer: layerIdx,
          slot,
          x: CANVAS_PAD + layerIdx * colStep,
          y: startY + slot * rowStep,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          inCycle: cycleSet.has(node.id),
        };
        positionedNodes.push(item);
        positionedById.set(node.id, item);
      });
    });
  } else {
    const colStep = NODE_WIDTH + TB_COL_GAP;
    const rowStep = NODE_HEIGHT + TB_ROW_GAP;
    const contentWidth = maxSlotsInLayer * NODE_WIDTH + Math.max(0, maxSlotsInLayer - 1) * TB_COL_GAP;
    canvasWidth = CANVAS_PAD * 2 + contentWidth;
    canvasHeight = CANVAS_PAD * 2 + layers.length * NODE_HEIGHT + Math.max(0, layers.length - 1) * TB_ROW_GAP;

    layers.forEach((group, layerIdx) => {
      const groupWidth = group.length * NODE_WIDTH + Math.max(0, group.length - 1) * TB_COL_GAP;
      const startX = CANVAS_PAD + (contentWidth - groupWidth) / 2;
      group.forEach((node, slot) => {
        const item: PositionedFlowNode = {
          node,
          layer: layerIdx,
          slot,
          x: startX + slot * colStep,
          y: CANVAS_PAD + layerIdx * rowStep,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
          inCycle: cycleSet.has(node.id),
        };
        positionedNodes.push(item);
        positionedById.set(node.id, item);
      });
    });
  }

  // Reserve extra space if any cycle back-edge arches outside the grid.
  let hasAnyBackOrLoop = false;
  const positionedEdges: PositionedFlowEdge[] = validEdges
    .map((edge) => {
      const from = positionedById.get(edge.source);
      const to = positionedById.get(edge.target);
      if (!from || !to) return null;
      const isSelfLoop = edge.source === edge.target;
      const isBackEdge = !isSelfLoop && to.layer <= from.layer;
      if (isSelfLoop || isBackEdge) hasAnyBackOrLoop = true;
      return { edge, from, to, isBackEdge, isSelfLoop };
    })
    .filter((item): item is PositionedFlowEdge => item !== null);

  if (hasAnyBackOrLoop) {
    if (direction === 'LR') canvasHeight += 42;
    else canvasWidth += 54;
  }

  return {
    nodes: positionedNodes,
    edges: positionedEdges,
    width: Math.max(360, Math.ceil(canvasWidth)),
    height: Math.max(200, Math.ceil(canvasHeight)),
    layerCount: layers.length,
    hasCycle: cycleNodeIds.length > 0,
    cycleNodeIds,
    topologicalOrder,
  };
}

// ── Bezier Geometry Helpers ──────────────────────────────────────────────────

interface EdgeCurveGeometry {
  path: string;
  labelX: number;
  labelY: number;
}

function evalCubicBezierMid(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
): number {
  return 0.125 * p0 + 0.375 * p1 + 0.375 * p2 + 0.125 * p3;
}

function computeEdgeGeometry(
  item: PositionedFlowEdge,
  direction: FlowDirection,
  edgeIndexOffset: number,
): EdgeCurveGeometry {
  const { from, to, isSelfLoop, isBackEdge } = item;

  if (isSelfLoop) {
    const x1 = from.x + from.width * 0.72;
    const y1 = from.y;
    const x2 = from.x + from.width * 0.34;
    const y2 = from.y;
    const lift = 36 + edgeIndexOffset * 10;
    const cx1 = x1 + 26;
    const cy1 = y1 - lift;
    const cx2 = x2 - 26;
    const cy2 = y2 - lift;
    return {
      path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
      labelX: evalCubicBezierMid(x1, cx1, cx2, x2),
      labelY: evalCubicBezierMid(y1, cy1, cy2, y2) - 8,
    };
  }

  if (direction === 'LR') {
    if (!isBackEdge) {
      const x1 = from.x + from.width;
      const y1 = from.y + from.height / 2;
      const x2 = to.x;
      const y2 = to.y + to.height / 2;
      const dx = Math.max(36, Math.abs(x2 - x1) * 0.48);
      const cx1 = x1 + dx;
      const cy1 = y1;
      const cx2 = x2 - dx;
      const cy2 = y2;
      return {
        path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
        labelX: evalCubicBezierMid(x1, cx1, cx2, x2),
        labelY: evalCubicBezierMid(y1, cy1, cy2, y2) - 10,
      };
    }
    // Back-edge arch under the nodes in LR mode
    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y + to.height;
    const drop = Math.max(y1, y2) + 46 + edgeIndexOffset * 14;
    const cx1 = x1;
    const cy1 = drop;
    const cx2 = x2;
    const cy2 = drop;
    return {
      path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
      labelX: evalCubicBezierMid(x1, cx1, cx2, x2),
      labelY: evalCubicBezierMid(y1, cy1, cy2, y2) - 8,
    };
  }

  // TB mode
  if (!isBackEdge) {
    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y;
    const dy = Math.max(30, Math.abs(y2 - y1) * 0.48);
    const cx1 = x1;
    const cy1 = y1 + dy;
    const cx2 = x2;
    const cy2 = y2 - dy;
    return {
      path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
      labelX: evalCubicBezierMid(x1, cx1, cx2, x2),
      labelY: evalCubicBezierMid(y1, cy1, cy2, y2) - 4,
    };
  }
  // Back-edge arch to the right in TB mode
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x + to.width;
  const y2 = to.y + to.height / 2;
  const reach = Math.max(x1, x2) + 52 + edgeIndexOffset * 14;
  return {
    path: `M ${x1} ${y1} C ${reach} ${y1}, ${reach} ${y2}, ${x2} ${y2}`,
    labelX: evalCubicBezierMid(x1, reach, reach, x2) + 4,
    labelY: evalCubicBezierMid(y1, y1, y2, y2),
  };
}

// ── Node Visual Palette & Crisp Inline SVG Glyphs ────────────────────────────

interface NodeVisualSpec {
  accent: string;
  tintBg: string;
  badgeBg: string;
  badgeText: string;
  tagColor: string;
  labelZh: string;
  labelEn: string;
  isApprovalGate?: boolean;
  isDiamondMark?: boolean;
}

function getNodeVisualSpec(
  kind: FlowNodeKind,
  isDark: boolean,
  token: ReturnType<typeof theme.useToken>['token'],
): NodeVisualSpec {
  switch (kind) {
    case 'start':
    case 'trigger':
      return {
        accent: isDark ? '#34d399' : '#059669',
        tintBg: isDark ? 'rgba(16, 185, 129, 0.14)' : '#ecfdf5',
        badgeBg: isDark ? 'rgba(16, 185, 129, 0.22)' : '#d1fae5',
        badgeText: isDark ? '#6ee7b7' : '#047857',
        tagColor: 'green',
        labelZh: kind === 'trigger' ? '触发器' : '起点 / 契约',
        labelEn: kind === 'trigger' ? 'Trigger' : 'Start / Contract',
      };
    case 'approval':
      return {
        accent: isDark ? '#fbbf24' : '#d97706',
        tintBg: isDark ? 'rgba(245, 158, 11, 0.16)' : '#fffbeb',
        badgeBg: isDark ? 'rgba(245, 158, 11, 0.24)' : '#fef3c7',
        badgeText: isDark ? '#fde68a' : '#b45309',
        tagColor: 'gold',
        labelZh: '人工审批闸门',
        labelEn: 'Approval Gate',
        isApprovalGate: true,
      };
    case 'employee':
    case 'agent':
      return {
        accent: isDark ? '#38bdf8' : '#0284c7',
        tintBg: isDark ? 'rgba(14, 165, 233, 0.15)' : '#f0f9ff',
        badgeBg: isDark ? 'rgba(14, 165, 233, 0.22)' : '#e0f2fe',
        badgeText: isDark ? '#7dd3fc' : '#0369a1',
        tagColor: 'cyan',
        labelZh: kind === 'employee' ? '数字员工' : '智能体执行',
        labelEn: kind === 'employee' ? 'Digital Employee' : 'Agent Run',
      };
    case 'condition':
    case 'merge':
      return {
        accent: isDark ? '#a78bfa' : '#7c3aed',
        tintBg: isDark ? 'rgba(139, 92, 246, 0.16)' : '#f5f3ff',
        badgeBg: isDark ? 'rgba(139, 92, 246, 0.24)' : '#ede9fe',
        badgeText: isDark ? '#ddd6fe' : '#6d28d9',
        tagColor: 'purple',
        labelZh: kind === 'merge' ? '汇合决策' : '条件分支',
        labelEn: kind === 'merge' ? 'Merge Decision' : 'Condition Branch',
        isDiamondMark: true,
      };
    case 'wait':
      return {
        accent: isDark ? '#60a5fa' : '#2563eb',
        tintBg: isDark ? 'rgba(59, 130, 246, 0.14)' : '#eff6ff',
        badgeBg: isDark ? 'rgba(59, 130, 246, 0.22)' : '#dbeafe',
        badgeText: isDark ? '#bfdbfe' : '#1d4ed8',
        tagColor: 'geekblue',
        labelZh: '等待事件',
        labelEn: 'Wait Event',
      };
    case 'end':
      return {
        accent: isDark ? '#4ade80' : '#15803d',
        tintBg: isDark ? 'rgba(34, 197, 94, 0.13)' : '#f0fdf4',
        badgeBg: isDark ? 'rgba(34, 197, 94, 0.22)' : '#dcfce7',
        badgeText: isDark ? '#86efac' : '#166534',
        tagColor: 'success',
        labelZh: '验收 / 终点',
        labelEn: 'Acceptance / End',
      };
    case 'sop':
      return {
        accent: token.colorPrimary,
        tintBg: isDark ? 'rgba(37, 99, 235, 0.16)' : '#eff6ff',
        badgeBg: isDark ? 'rgba(37, 99, 235, 0.24)' : '#dbeafe',
        badgeText: isDark ? '#93c5fd' : '#1d4ed8',
        tagColor: 'blue',
        labelZh: 'SOP 步骤',
        labelEn: 'SOP Step',
      };
    case 'script':
    case 'task':
    default:
      return {
        accent: token.colorPrimary,
        tintBg: isDark ? 'rgba(37, 99, 235, 0.15)' : '#eff6ff',
        badgeBg: isDark ? 'rgba(37, 99, 235, 0.22)' : '#dbeafe',
        badgeText: isDark ? '#93c5fd' : '#1e40af',
        tagColor: 'blue',
        labelZh: kind === 'script' ? '脚本 / 工具' : '执行任务',
        labelEn: kind === 'script' ? 'Script / Tool' : 'Task',
      };
  }
}

interface StatusVisualSpec {
  color: string;
  bg: string;
  tagColor: string;
  labelZh: string;
  labelEn: string;
  pulse?: boolean;
}

function getStatusVisualSpec(
  status: FlowNodeStatus | undefined,
  isDark: boolean,
  token: ReturnType<typeof theme.useToken>['token'],
): StatusVisualSpec | null {
  switch (status) {
    case 'running':
      return {
        color: isDark ? SEMANTIC_TEXT.info.dark : SEMANTIC_TEXT.info.light,
        bg: isDark ? 'rgba(59, 130, 246, 0.22)' : '#dbeafe',
        tagColor: 'processing',
        labelZh: '运行中',
        labelEn: 'Running',
        pulse: true,
      };
    case 'waiting':
      return {
        color: isDark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
        bg: isDark ? 'rgba(245, 158, 11, 0.22)' : '#fef3c7',
        tagColor: 'warning',
        labelZh: '等待审批/事件',
        labelEn: 'Waiting',
        pulse: true,
      };
    case 'succeeded':
      return {
        color: isDark ? SEMANTIC_TEXT.success.dark : SEMANTIC_TEXT.success.light,
        bg: isDark ? 'rgba(34, 197, 94, 0.2)' : '#dcfce7',
        tagColor: 'success',
        labelZh: '已通过',
        labelEn: 'Succeeded',
      };
    case 'failed':
      return {
        color: isDark ? SEMANTIC_TEXT.danger.dark : SEMANTIC_TEXT.danger.light,
        bg: isDark ? 'rgba(239, 68, 68, 0.22)' : '#fee2e2',
        tagColor: 'error',
        labelZh: '异常 / 阻断',
        labelEn: 'Failed',
      };
    case 'warning':
      return {
        color: isDark ? SEMANTIC_TEXT.warning.dark : SEMANTIC_TEXT.warning.light,
        bg: isDark ? 'rgba(245, 158, 11, 0.22)' : '#fef3c7',
        tagColor: 'warning',
        labelZh: '有告警',
        labelEn: 'Warning',
      };
    case 'pending':
      return {
        color: SEMANTIC_COLORS.neutral,
        bg: isDark ? 'rgba(148, 163, 184, 0.18)' : token.colorFillTertiary,
        tagColor: 'default',
        labelZh: '待执行',
        labelEn: 'Pending',
      };
    case 'skipped':
      return {
        color: SEMANTIC_COLORS.neutral,
        bg: isDark ? 'rgba(148, 163, 184, 0.14)' : token.colorFillQuaternary,
        tagColor: 'default',
        labelZh: '已跳过',
        labelEn: 'Skipped',
      };
    default:
      return null;
  }
}

function renderKindSvgIcon(kind: FlowNodeKind, color: string): ReactNode {
  switch (kind) {
    case 'approval':
      // Crisp padlock glyph for human approval gates
      return (
        <g stroke={color} strokeWidth={1.7} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <rect x={3.5} y={7.5} width={9} height={6.5} rx={1.6} />
          <path d="M5.5 7.5V5.4a2.5 2.5 0 0 1 5 0v2.1" />
          <circle cx={8} cy={10.8} r={0.9} fill={color} stroke="none" />
        </g>
      );
    case 'start':
    case 'trigger':
      return (
        <g stroke={color} strokeWidth={1.7} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.2 3.8l7.2 4.2-7.2 4.2V3.8z" fill={color} fillOpacity={0.18} />
        </g>
      );
    case 'employee':
    case 'agent':
      return (
        <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <rect x={3} y={5} width={10} height={8} rx={2.2} />
          <path d="M8 2.5v2.5" />
          <circle cx={6.2} cy={9} r={0.9} fill={color} stroke="none" />
          <circle cx={9.8} cy={9} r={0.9} fill={color} stroke="none" />
        </g>
      );
    case 'condition':
    case 'merge':
      return (
        <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2.6L13.4 8 8 13.4 2.6 8 8 2.6z" fill={color} fillOpacity={0.14} />
          <path d="M6.4 8h3.2" />
        </g>
      );
    case 'wait':
      return (
        <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <circle cx={8} cy={8} r={5.4} />
          <path d="M8 5.2V8l2.2 1.4" />
        </g>
      );
    case 'end':
      return (
        <g stroke={color} strokeWidth={1.7} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <circle cx={8} cy={8} r={5.5} />
          <path d="M5.4 8.2l1.8 1.8 3.6-3.8" />
        </g>
      );
    case 'script':
    case 'task':
    case 'sop':
    default:
      return (
        <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.2 5.4l2.8 2.6-2.8 2.6" />
          <path d="M8.6 11h3.4" />
        </g>
      );
  }
}

function formatConfigValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? '[]' : value.map((item) => formatConfigValue(item)).join(', ');
  }
  try {
    const raw = JSON.stringify(value);
    return raw.length > 140 ? `${raw.slice(0, 139)}…` : raw;
  } catch {
    return '[object]';
  }
}

// ── Main InteractiveFlowGraph Component ──────────────────────────────────────

export function InteractiveFlowGraph({
  nodes,
  edges,
  defaultDirection = 'LR',
  selectedNodeId,
  defaultSelectedNodeId = null,
  onSelectNode,
  height = 380,
  title,
  emptyText,
  showInspector = true,
  showToolbar = true,
  extraToolbar,
  onDiagnosticClick,
  className,
  style,
}: InteractiveFlowGraphProps) {
  const { i18n } = useTranslation();
  const isZh = isZhLocale(i18n.language);
  const { token } = theme.useToken();
  const isDark = isDarkHexColor(token.colorBgContainer);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [direction, setDirection] = useState<FlowDirection>(defaultDirection);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [uncontrolledSelectedId, setUncontrolledSelectedId] = useState<string | null>(
    defaultSelectedNodeId,
  );

  const isControlled = selectedNodeId !== undefined;
  const activeNodeId = isControlled ? selectedNodeId : uncontrolledSelectedId;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(
    null,
  );

  const layout = useMemo(
    () => computeFlowLayoutInternal(nodes, edges, direction),
    [nodes, edges, direction],
  );

  const nodeById = useMemo(() => {
    const map = new Map<string, FlowNode>();
    for (const node of nodes) map.set(node.id, node);
    return map;
  }, [nodes]);

  const selectedNode = useMemo(
    () => (activeNodeId ? nodeById.get(activeNodeId) ?? null : null),
    [activeNodeId, nodeById],
  );

  // If uncontrolled selected node disappears after graph change, clear selection cleanly.
  useEffect(() => {
    if (!isControlled && uncontrolledSelectedId && !nodeById.has(uncontrolledSelectedId)) {
      setUncontrolledSelectedId(null);
    }
  }, [isControlled, uncontrolledSelectedId, nodeById]);

  const selectNodeById = useCallback(
    (nextId: string | null) => {
      if (!isControlled) {
        setUncontrolledSelectedId(nextId);
      }
      onSelectNode?.(nextId ? nodeById.get(nextId) ?? null : null);
    },
    [isControlled, nodeById, onSelectNode],
  );

  const related = useMemo(() => {
    const relatedNodeIds = new Set<string>();
    const relatedEdgeIds = new Set<string>();
    if (!activeNodeId) return { nodeIds: relatedNodeIds, edgeIds: relatedEdgeIds };
    relatedNodeIds.add(activeNodeId);
    for (const edge of edges) {
      if (edge.source === activeNodeId || edge.target === activeNodeId) {
        relatedNodeIds.add(edge.source);
        relatedNodeIds.add(edge.target);
        relatedEdgeIds.add(edge.id);
      }
    }
    return { nodeIds: relatedNodeIds, edgeIds: relatedEdgeIds };
  }, [activeNodeId, edges]);

  const inspectorRelations = useMemo(() => {
    if (!selectedNode) return { upstream: [], downstream: [] };
    const upstream: Array<{ node: FlowNode; edge: FlowEdge }> = [];
    const downstream: Array<{ node: FlowNode; edge: FlowEdge }> = [];
    for (const edge of edges) {
      if (edge.target === selectedNode.id) {
        const src = nodeById.get(edge.source);
        if (src) upstream.push({ node: src, edge });
      }
      if (edge.source === selectedNode.id) {
        const dst = nodeById.get(edge.target);
        if (dst) downstream.push({ node: dst, edge });
      }
    }
    return { upstream, downstream };
  }, [selectedNode, edges, nodeById]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => clampZoom(prev + ZOOM_STEP));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => clampZoom(prev - ZOOM_STEP));
  }, []);

  const handleFitCanvas = useCallback(() => {
    const el = viewportRef.current;
    if (el && el.clientWidth > 40 && el.clientHeight > 40 && layout.width > 0 && layout.height > 0) {
      const pad = 20;
      const ratioX = (el.clientWidth - pad) / layout.width;
      const ratioY = (el.clientHeight - pad) / layout.height;
      const nextScale = clampZoom(Math.min(ratioX, ratioY, 1));
      const centeredX = Math.max(0, Math.round((el.clientWidth - layout.width * nextScale) / 2));
      const centeredY = Math.max(0, Math.round((el.clientHeight - layout.height * nextScale) / 2));
      setZoom(nextScale);
      setPan({ x: centeredX, y: centeredY });
      return;
    }
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [layout.width, layout.height]);

  const handleToggleDirection = useCallback(() => {
    setDirection((prev) => (prev === 'LR' ? 'TB' : 'LR'));
    setPan({ x: 0, y: 0 });
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-vflow-node="true"]')) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
    setDragging(true);
    if (typeof e.currentTarget.setPointerCapture === 'function') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore synthetic pointer events in tests */
      }
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPan({
      x: drag.panX + (e.clientX - drag.startX),
      y: drag.panY + (e.clientY - drag.startY),
    });
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    if (typeof e.currentTarget.hasPointerCapture === 'function') {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        /* ignore synthetic pointer events */
      }
    }
  };

  const handleNodeKeyDown = (event: ReactKeyboardEvent<SVGGElement>, nodeId: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectNodeById(activeNodeId === nodeId ? null : nodeId);
    }
  };

  const canvasBg = isDark ? '#0b1220' : token.colorBgLayout;
  const dotColor = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.22)';
  const cardSurface = token.colorBgContainer;
  const edgeDefaultStroke = isDark ? '#475569' : '#94a3b8';
  const runningStroke = isDark ? '#60a5fa' : '#2563eb';
  const errorStroke = token.colorError;
  const warningStroke = token.colorWarning;
  const successStroke = token.colorSuccess;

  const markerIds = {
    default: `${uid}-arrow-default`,
    active: `${uid}-arrow-active`,
    running: `${uid}-arrow-running`,
    succeeded: `${uid}-arrow-succeeded`,
    failed: `${uid}-arrow-failed`,
    warning: `${uid}-arrow-warning`,
  };
  const dotPatternId = `${uid}-dot-grid`;
  const shadowFilterId = `${uid}-card-shadow`;

  const zoomPercent = Math.round(zoom * 100);
  const directionLabel =
    direction === 'LR'
      ? isZh
        ? '切换纵向布局 (TB)'
        : 'Switch to Vertical (TB)'
      : isZh
        ? '切换横向布局 (LR)'
        : 'Switch to Horizontal (LR)';

  // Count back-edges to stagger parallel cycle arcs cleanly.
  let backEdgeCounter = 0;

  return (
    <div
      className={className}
      data-testid="interactive-flow-graph"
      data-direction={direction}
      data-has-cycle={String(layout.hasCycle)}
      data-layer-count={String(layout.layerCount)}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        background: token.colorBgContainer,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        ...style,
      }}
    >
      <style>{VFLOW_STYLE_SHEET}</style>

      {showToolbar && (
        <div
          data-testid="vflow-toolbar"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 12px',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            background: isDark ? token.colorBgElevated : token.colorFillQuaternary,
          }}
        >
          <Space size={8} wrap>
            {title && (
              <Text strong style={{ fontSize: 13 }}>
                {title}
              </Text>
            )}
            <Tag style={{ marginInlineEnd: 0 }}>
              {isZh ? `${nodes.length} 节点` : `${nodes.length} nodes`}
            </Tag>
            <Tag style={{ marginInlineEnd: 0 }}>
              {isZh ? `${edges.length} 连线` : `${edges.length} edges`}
            </Tag>
            {layout.hasCycle && (
              <Tag
                color="warning"
                icon={<WarningOutlined />}
                data-testid="vflow-cycle-badge"
                style={{ marginInlineEnd: 0 }}
              >
                {isZh ? '检测到环路 · 已安全降级排版' : 'Cycle detected · Fallback layout'}
              </Tag>
            )}
          </Space>

          <Space size={6} wrap>
            {extraToolbar}
            <Tooltip title={directionLabel}>
              <Button
                size="small"
                icon={direction === 'LR' ? <ColumnWidthOutlined /> : <ColumnHeightOutlined />}
                onClick={handleToggleDirection}
                aria-label={directionLabel}
                data-testid="vflow-toggle-direction"
              >
                {direction}
              </Button>
            </Tooltip>
            <Space.Compact size="small">
              <Tooltip title={isZh ? '缩小画布' : 'Zoom out'}>
                <Button
                  size="small"
                  icon={<ZoomOutOutlined />}
                  onClick={handleZoomOut}
                  disabled={zoom <= ZOOM_MIN}
                  aria-label={isZh ? '缩小画布' : 'Zoom out'}
                  data-testid="vflow-zoom-out"
                />
              </Tooltip>
              <Button
                size="small"
                disabled
                data-testid="vflow-zoom-value"
                style={{
                  minWidth: 52,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  color: token.colorTextSecondary,
                  cursor: 'default',
                }}
              >
                {`${zoomPercent}%`}
              </Button>
              <Tooltip title={isZh ? '放大画布' : 'Zoom in'}>
                <Button
                  size="small"
                  icon={<ZoomInOutlined />}
                  onClick={handleZoomIn}
                  disabled={zoom >= ZOOM_MAX}
                  aria-label={isZh ? '放大画布' : 'Zoom in'}
                  data-testid="vflow-zoom-in"
                />
              </Tooltip>
            </Space.Compact>
            <Tooltip title={isZh ? '适应画布' : 'Fit to canvas'}>
              <Button
                size="small"
                icon={<AimOutlined />}
                onClick={handleFitCanvas}
                aria-label={isZh ? '适应画布' : 'Fit to canvas'}
                data-testid="vflow-fit"
              >
                {isZh ? '适应' : 'Fit'}
              </Button>
            </Tooltip>
          </Space>
        </div>
      )}

      {nodes.length === 0 ? (
        <div
          style={{
            minHeight: typeof height === 'number' ? Math.min(height, 220) : 200,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            background: canvasBg,
          }}
        >
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={emptyText ?? (isZh ? '暂无可预览的流程节点' : 'No flow nodes to preview')}
          />
        </div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'row',
            height,
            minHeight: 240,
            position: 'relative',
          }}
        >
          {/* Interactive SVG Flow Viewport */}
          <div
            ref={viewportRef}
            data-testid="vflow-viewport"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'auto',
              position: 'relative',
              background: canvasBg,
              cursor: dragging ? 'grabbing' : 'grab',
              userSelect: dragging ? 'none' : 'auto',
              touchAction: 'none',
            }}
          >
            <div
              className={dragging ? 'acf-vflow-stage acf-vflow-stage--dragging' : 'acf-vflow-stage'}
              style={{
                width: layout.width,
                height: layout.height,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <svg
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                role="img"
                aria-label={
                  title ?? (isZh ? '交互式流程拓扑图' : 'Interactive flow topology graph')
                }
                style={{ display: 'block' }}
              >
                <defs>
                  <pattern
                    id={dotPatternId}
                    width={20}
                    height={20}
                    patternUnits="userSpaceOnUse"
                  >
                    <circle cx={10} cy={10} r={1.1} fill={dotColor} />
                  </pattern>
                  <filter id={shadowFilterId} x="-8%" y="-12%" width="116%" height="130%">
                    <feDropShadow
                      dx={0}
                      dy={2}
                      stdDeviation={3}
                      floodColor={isDark ? '#000000' : '#0f172a'}
                      floodOpacity={isDark ? 0.42 : 0.08}
                    />
                  </filter>
                  {(
                    [
                      ['default', edgeDefaultStroke],
                      ['active', token.colorPrimary],
                      ['running', runningStroke],
                      ['succeeded', successStroke],
                      ['failed', errorStroke],
                      ['warning', warningStroke],
                    ] as const
                  ).map(([key, color]) => (
                    <marker
                      key={key}
                      id={markerIds[key]}
                      viewBox="0 0 10 10"
                      refX="8.5"
                      refY="5"
                      markerWidth="6.5"
                      markerHeight="6.5"
                      orient="auto"
                    >
                      <path d="M 0 1 L 9 5 L 0 9 z" fill={color} />
                    </marker>
                  ))}
                </defs>

                {/* Subtle dot grid canvas backdrop */}
                <rect
                  x={0}
                  y={0}
                  width={layout.width}
                  height={layout.height}
                  fill={`url(#${dotPatternId})`}
                  onClick={() => selectNodeById(null)}
                />

                {/* Bezier Edges Layer */}
                <g data-testid="vflow-edges">
                  {layout.edges.map((item) => {
                    const edge = item.edge;
                    const offsetIdx = item.isBackEdge || item.isSelfLoop ? backEdgeCounter++ : 0;
                    const geom = computeEdgeGeometry(item, direction, offsetIdx);

                    const isRunningEdge =
                      edge.animated ||
                      edge.status === 'running' ||
                      item.to.node.status === 'running' ||
                      (item.from.node.status === 'running' && item.to.node.status === 'pending');

                    const isHighlighted = !activeNodeId || related.edgeIds.has(edge.id);
                    const isActiveEdge = Boolean(activeNodeId && related.edgeIds.has(edge.id));

                    let strokeColor = edgeDefaultStroke;
                    let markerId = markerIds.default;
                    if (edge.status === 'failed' || item.to.node.status === 'failed') {
                      strokeColor = errorStroke;
                      markerId = markerIds.failed;
                    } else if (edge.status === 'warning' || item.to.node.status === 'warning') {
                      strokeColor = warningStroke;
                      markerId = markerIds.warning;
                    } else if (isRunningEdge) {
                      strokeColor = runningStroke;
                      markerId = markerIds.running;
                    } else if (edge.status === 'succeeded') {
                      strokeColor = successStroke;
                      markerId = markerIds.succeeded;
                    } else if (isActiveEdge) {
                      strokeColor = token.colorPrimary;
                      markerId = markerIds.active;
                    }

                    const bubbleText = [edge.label, edge.branchKey, edge.condition]
                      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                      .filter((v, idx, arr) => arr.indexOf(v) === idx)
                      .join(' · ');
                    const displayBubble = bubbleText ? truncateText(bubbleText, 24) : '';
                    const bubbleWidth = displayBubble
                      ? Math.min(168, Math.max(46, displayBubble.length * 7.2 + 18))
                      : 0;

                    return (
                      <g
                        key={edge.id}
                        data-testid={`vflow-edge-${edge.id}`}
                        data-edge-source={edge.source}
                        data-edge-target={edge.target}
                        data-edge-running={String(isRunningEdge)}
                        data-edge-back={String(item.isBackEdge)}
                        style={{ opacity: isHighlighted ? 1 : 0.28 }}
                      >
                        {/* Base track path */}
                        <path
                          d={geom.path}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={isActiveEdge || isRunningEdge ? 2.2 : 1.65}
                          strokeOpacity={isRunningEdge ? 0.34 : 0.9}
                          strokeDasharray={
                            edge.dashed || item.isBackEdge ? '5 4' : undefined
                          }
                          markerEnd={`url(#${markerId})`}
                          className="acf-vflow-edge-path"
                        />

                        {/* Flowing dashed overlay when edge is in running state */}
                        {isRunningEdge && (
                          <path
                            d={geom.path}
                            fill="none"
                            stroke={runningStroke}
                            strokeWidth={2.4}
                            strokeDasharray="7 5"
                            strokeLinecap="round"
                            className="acf-vflow-edge-running"
                            data-testid={`vflow-edge-animated-${edge.id}`}
                          />
                        )}

                        {/* Condition / Branch Bubble */}
                        {displayBubble && (
                          <g
                            data-testid={`vflow-edge-label-${edge.id}`}
                            transform={`translate(${geom.labelX}, ${geom.labelY})`}
                          >
                            <rect
                              x={-bubbleWidth / 2}
                              y={-11}
                              width={bubbleWidth}
                              height={20}
                              rx={10}
                              fill={isDark ? token.colorBgElevated : token.colorBgContainer}
                              stroke={
                                isActiveEdge ? token.colorPrimary : token.colorBorderSecondary
                              }
                              strokeWidth={1}
                            />
                            <text
                              x={0}
                              y={2.5}
                              textAnchor="middle"
                              fontSize={11}
                              fontFamily={FONT_STACKS.body}
                              fill={
                                isActiveEdge ? token.colorPrimary : token.colorTextSecondary
                              }
                            >
                              {displayBubble}
                            </text>
                            <title>{bubbleText}</title>
                          </g>
                        )}
                      </g>
                    );
                  })}
                </g>

                {/* Differentiated Node Cards Layer */}
                <g data-testid="vflow-nodes">
                  {layout.nodes.map((item) => {
                    const { node, x, y, width: w, height: h } = item;
                    const kindSpec = getNodeVisualSpec(node.kind, isDark, token);
                    const diags = node.diagnostics ?? [];
                    const errorCount = diags.filter((d) => d.severity === 'error').length;
                    const warnCount = diags.filter((d) => d.severity === 'warning').length;

                    const effectiveStatus: FlowNodeStatus | undefined =
                      errorCount > 0
                        ? 'failed'
                        : warnCount > 0 && node.status !== 'failed'
                          ? 'warning'
                          : node.status;
                    const statusSpec = getStatusVisualSpec(effectiveStatus, isDark, token);

                    const isSelected = activeNodeId === node.id;
                    const isDimmed = Boolean(activeNodeId && !related.nodeIds.has(node.id));

                    let borderColor = isSelected
                      ? token.colorPrimary
                      : kindSpec.isApprovalGate
                        ? kindSpec.accent
                        : token.colorBorderSecondary;
                    let borderWidth = isSelected ? 2.2 : kindSpec.isApprovalGate ? 1.7 : 1.25;

                    if (errorCount > 0 || effectiveStatus === 'failed') {
                      borderColor = errorStroke;
                      borderWidth = isSelected ? 2.5 : 1.9;
                    } else if (warnCount > 0 || effectiveStatus === 'warning') {
                      borderColor = warningStroke;
                      borderWidth = isSelected ? 2.4 : 1.8;
                    } else if (effectiveStatus === 'running') {
                      borderColor = runningStroke;
                      borderWidth = isSelected ? 2.4 : 1.8;
                    }

                    const cardFill =
                      errorCount > 0
                        ? isDark
                          ? 'rgba(127, 29, 29, 0.28)'
                          : '#fff5f5'
                        : warnCount > 0
                          ? isDark
                            ? 'rgba(120, 53, 15, 0.24)'
                            : '#fffbeb'
                          : kindSpec.isApprovalGate
                            ? kindSpec.tintBg
                            : cardSurface;

                    const kindLabel = isZh ? kindSpec.labelZh : kindSpec.labelEn;
                    const statusLabel = statusSpec
                      ? isZh
                        ? statusSpec.labelZh
                        : statusSpec.labelEn
                      : null;

                    return (
                      <g
                        key={node.id}
                        transform={`translate(${x}, ${y})`}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        aria-label={`${node.label} (${kindLabel})`}
                        className="acf-vflow-node-card"
                        data-vflow-node="true"
                        data-testid={`vflow-node-${node.id}`}
                        data-node-kind={node.kind}
                        data-node-status={effectiveStatus ?? 'idle'}
                        data-node-layer={String(item.layer)}
                        data-node-errors={String(errorCount)}
                        data-node-warnings={String(warnCount)}
                        style={{ opacity: isDimmed ? 0.42 : 1 }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          selectNodeById(node.id);
                        }}
                        onKeyDown={(ev) => handleNodeKeyDown(ev, node.id)}
                      >
                        {/* Running / Waiting subtle animated halo */}
                        {statusSpec?.pulse && (
                          <rect
                            x={-4}
                            y={-4}
                            width={w + 8}
                            height={h + 8}
                            rx={15}
                            fill="none"
                            stroke={statusSpec.color}
                            strokeWidth={2}
                            className="acf-vflow-node-pulse"
                          />
                        )}

                        {/* Selection / Keyboard focus halo */}
                        <rect
                          x={-3.5}
                          y={-3.5}
                          width={w + 7}
                          height={h + 7}
                          rx={14.5}
                          fill="none"
                          stroke={errorCount > 0 ? errorStroke : token.colorPrimary}
                          strokeWidth={2.2}
                          opacity={isSelected ? 0.55 : 0}
                          className="acf-vflow-node-focus"
                        />

                        {/* Approval gate dashed outer marker */}
                        {kindSpec.isApprovalGate && (
                          <rect
                            x={-2}
                            y={-2}
                            width={w + 4}
                            height={h + 4}
                            rx={13}
                            fill="none"
                            stroke={kindSpec.accent}
                            strokeWidth={1.4}
                            strokeDasharray="6 3"
                            data-testid={`vflow-approval-gate-${node.id}`}
                          />
                        )}

                        {/* Main Node Surface */}
                        <rect
                          x={0}
                          y={0}
                          width={w}
                          height={h}
                          rx={11}
                          fill={cardFill}
                          stroke={borderColor}
                          strokeWidth={borderWidth}
                          filter={`url(#${shadowFilterId})`}
                        />

                        {/* Left Type Accent Bar */}
                        <rect
                          x={0}
                          y={10}
                          width={4}
                          height={h - 20}
                          rx={2}
                          fill={errorCount > 0 ? errorStroke : kindSpec.accent}
                        />

                        {/* Icon Medallion (Diamond accent for condition/merge) */}
                        {kindSpec.isDiamondMark ? (
                          <g transform="translate(24, 29)">
                            <rect
                              x={-11}
                              y={-11}
                              width={22}
                              height={22}
                              rx={4}
                              transform="rotate(45)"
                              fill={kindSpec.badgeBg}
                              stroke={kindSpec.accent}
                              strokeWidth={1.1}
                            />
                            <g transform="translate(-8, -8)">
                              {renderKindSvgIcon(node.kind, kindSpec.accent)}
                            </g>
                          </g>
                        ) : (
                          <g transform="translate(13, 16)">
                            <rect
                              x={0}
                              y={0}
                              width={26}
                              height={26}
                              rx={7}
                              fill={kindSpec.badgeBg}
                            />
                            <g transform="translate(5, 5)">
                              {renderKindSvgIcon(node.kind, kindSpec.accent)}
                            </g>
                          </g>
                        )}

                        {/* Title & Subtitle */}
                        <text
                          x={47}
                          y={27}
                          fontSize={13}
                          fontWeight={600}
                          fontFamily={FONT_STACKS.body}
                          fill={token.colorText}
                        >
                          {truncateText(node.label, 19)}
                        </text>
                        <text
                          x={47}
                          y={44}
                          fontSize={11}
                          fontFamily={FONT_STACKS.body}
                          fill={token.colorTextSecondary}
                        >
                          {truncateText(node.subtitle || kindLabel, 24)}
                        </text>

                        {/* Footer: Kind Pill + Status Pill */}
                        <g transform={`translate(13, ${h - 25})`}>
                          <rect
                            x={0}
                            y={0}
                            width={Math.min(104, Math.max(52, kindLabel.length * 7.4 + 14))}
                            height={18}
                            rx={9}
                            fill={kindSpec.badgeBg}
                          />
                          <text
                            x={8}
                            y={12.5}
                            fontSize={10.5}
                            fontWeight={500}
                            fontFamily={FONT_STACKS.body}
                            fill={kindSpec.badgeText}
                          >
                            {truncateText(node.badge || kindLabel, 13)}
                          </text>
                        </g>

                        {statusSpec && statusLabel && (
                          <g transform={`translate(${w - 10}, ${h - 16})`}>
                            <circle cx={-4} cy={0} r={3.5} fill={statusSpec.color} />
                            <text
                              x={-11}
                              y={3.5}
                              textAnchor="end"
                              fontSize={10.5}
                              fontWeight={500}
                              fontFamily={FONT_STACKS.body}
                              fill={statusSpec.color}
                            >
                              {truncateText(statusLabel, 11)}
                            </text>
                          </g>
                        )}

                        {/* Diagnostic Count Pill (top-right corner) */}
                        {(errorCount > 0 || warnCount > 0) && (
                          <g
                            transform={`translate(${w - 10}, -6)`}
                            data-testid={`vflow-node-diag-badge-${node.id}`}
                          >
                            <rect
                              x={-22}
                              y={0}
                              width={28}
                              height={18}
                              rx={9}
                              fill={errorCount > 0 ? errorStroke : warningStroke}
                            />
                            <text
                              x={-8}
                              y={12.5}
                              textAnchor="middle"
                              fontSize={10.5}
                              fontWeight={700}
                              fontFamily={FONT_STACKS.mono}
                              fill="#ffffff"
                            >
                              {errorCount > 0 ? `!${errorCount}` : `▲${warnCount}`}
                            </text>
                          </g>
                        )}

                        <title>
                          {`${node.label} · ${kindLabel}${node.subtitle ? ` · ${node.subtitle}` : ''}`}
                        </title>
                      </g>
                    );
                  })}
                </g>
              </svg>
            </div>
          </div>

          {/* Right-Side Compact Inspector Card */}
          {showInspector && selectedNode && (
            <aside
              data-testid="vflow-inspector"
              aria-label={isZh ? '节点检查卡片' : 'Node inspector'}
              style={{
                width: 288,
                flexShrink: 0,
                borderLeft: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorBgContainer,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {(() => {
                const kindSpec = getNodeVisualSpec(selectedNode.kind, isDark, token);
                const diags = selectedNode.diagnostics ?? [];
                const errorCount = diags.filter((d) => d.severity === 'error').length;
                const warnCount = diags.filter((d) => d.severity === 'warning').length;
                const effectiveStatus: FlowNodeStatus | undefined =
                  errorCount > 0
                    ? 'failed'
                    : warnCount > 0 && selectedNode.status !== 'failed'
                      ? 'warning'
                      : selectedNode.status;
                const statusSpec = getStatusVisualSpec(effectiveStatus, isDark, token);
                const configEntries = Object.entries(selectedNode.config ?? {});
                const metaEntries = Object.entries(selectedNode.meta ?? {}).filter(
                  ([, v]) => v !== undefined && v !== null && v !== '',
                );

                return (
                  <>
                    <div
                      style={{
                        padding: '10px 12px',
                        borderBottom: `1px solid ${token.colorBorderSecondary}`,
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 8,
                        background: isDark ? token.colorBgElevated : token.colorFillQuaternary,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <Space size={4} wrap style={{ marginBottom: 4 }}>
                          <Tag color={kindSpec.tagColor} style={{ marginInlineEnd: 0 }}>
                            {isZh ? kindSpec.labelZh : kindSpec.labelEn}
                          </Tag>
                          {statusSpec && (
                            <Tag color={statusSpec.tagColor} style={{ marginInlineEnd: 0 }}>
                              {isZh ? statusSpec.labelZh : statusSpec.labelEn}
                            </Tag>
                          )}
                          {selectedNode.lineStart !== undefined && (
                            <Tag
                              style={{
                                marginInlineEnd: 0,
                                fontFamily: FONT_STACKS.mono,
                                fontSize: 11,
                              }}
                            >
                              {selectedNode.lineEnd && selectedNode.lineEnd > selectedNode.lineStart
                                ? `L${selectedNode.lineStart}-L${selectedNode.lineEnd}`
                                : `L${selectedNode.lineStart}`}
                            </Tag>
                          )}
                        </Space>
                        <Text strong style={{ display: 'block', fontSize: 13.5 }}>
                          {selectedNode.label}
                        </Text>
                        {selectedNode.subtitle && (
                          <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>
                            {selectedNode.subtitle}
                          </Text>
                        )}
                      </div>
                      <Button
                        type="text"
                        size="small"
                        icon={<CloseOutlined />}
                        onClick={() => selectNodeById(null)}
                        aria-label={isZh ? '关闭节点详情' : 'Close inspector'}
                        data-testid="vflow-inspector-close"
                      />
                    </div>

                    <div
                      style={{
                        flex: 1,
                        overflowY: 'auto',
                        padding: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                      }}
                    >
                      {selectedNode.description && (
                        <div>
                          <Text
                            type="secondary"
                            style={{ fontSize: 11.5, display: 'block', marginBottom: 4 }}
                          >
                            {isZh ? '说明' : 'Description'}
                          </Text>
                          <Text style={{ fontSize: 12.5, whiteSpace: 'pre-wrap' }}>
                            {selectedNode.description}
                          </Text>
                        </div>
                      )}

                      {/* Node Diagnostics */}
                      {diags.length > 0 && (
                        <div data-testid="vflow-inspector-diagnostics">
                          <Text
                            type="secondary"
                            style={{ fontSize: 11.5, display: 'block', marginBottom: 6 }}
                          >
                            {isZh ? `校验告警 (${diags.length})` : `Diagnostics (${diags.length})`}
                          </Text>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {diags.map((diag, idx) => {
                              const isErr = diag.severity === 'error';
                              return (
                                <div
                                  key={diag.id ?? `${diag.code ?? 'diag'}-${idx}`}
                                  role={onDiagnosticClick ? 'button' : undefined}
                                  tabIndex={onDiagnosticClick ? 0 : undefined}
                                  onClick={() => onDiagnosticClick?.(diag, selectedNode)}
                                  onKeyDown={(ev) => {
                                    if (
                                      onDiagnosticClick &&
                                      (ev.key === 'Enter' || ev.key === ' ')
                                    ) {
                                      ev.preventDefault();
                                      onDiagnosticClick(diag, selectedNode);
                                    }
                                  }}
                                  style={{
                                    padding: '8px 10px',
                                    borderRadius: token.borderRadius,
                                    border: `1px solid ${isErr ? token.colorErrorBorder : token.colorWarningBorder}`,
                                    background: isErr ? token.colorErrorBg : token.colorWarningBg,
                                    cursor: onDiagnosticClick ? 'pointer' : 'default',
                                  }}
                                >
                                  <Space size={4} wrap style={{ marginBottom: 3 }}>
                                    {isErr ? (
                                      <ExclamationCircleOutlined
                                        style={{ color: token.colorError, fontSize: 12 }}
                                      />
                                    ) : (
                                      <WarningOutlined
                                        style={{ color: token.colorWarning, fontSize: 12 }}
                                      />
                                    )}
                                    {diag.code && (
                                      <Text
                                        code
                                        style={{ fontSize: 11, fontFamily: FONT_STACKS.mono }}
                                      >
                                        {diag.code}
                                      </Text>
                                    )}
                                    {diag.line !== undefined && (
                                      <Text type="secondary" style={{ fontSize: 11 }}>
                                        {`L${diag.line}`}
                                      </Text>
                                    )}
                                  </Space>
                                  <Text style={{ display: 'block', fontSize: 12 }}>
                                    {diag.message}
                                  </Text>
                                  {diag.suggestion && (
                                    <Text
                                      type="secondary"
                                      style={{ display: 'block', fontSize: 11.5, marginTop: 4 }}
                                    >
                                      {diag.suggestion}
                                    </Text>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Upstream & Downstream Relations */}
                      <div>
                        <Text
                          type="secondary"
                          style={{ fontSize: 11.5, display: 'block', marginBottom: 6 }}
                        >
                          {isZh ? '上下游依赖' : 'Dependencies'}
                        </Text>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {isZh ? '上游前置' : 'Upstream'}
                            </Text>
                            <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {inspectorRelations.upstream.length === 0 ? (
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  {isZh ? '无（入口节点）' : 'None (entry node)'}
                                </Text>
                              ) : (
                                inspectorRelations.upstream.map(({ node: up, edge }) => (
                                  <Tag
                                    key={`${edge.id}-up`}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => selectNodeById(up.id)}
                                    onKeyDown={(ev) => {
                                      if (ev.key === 'Enter' || ev.key === ' ') {
                                        ev.preventDefault();
                                        selectNodeById(up.id);
                                      }
                                    }}
                                    style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                                  >
                                    {edge.label ? `${up.label} (${edge.label})` : up.label}
                                  </Tag>
                                ))
                              )}
                            </div>
                          </div>
                          <div>
                            <Text type="secondary" style={{ fontSize: 11 }}>
                              {isZh ? '下游流向' : 'Downstream'}
                            </Text>
                            <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {inspectorRelations.downstream.length === 0 ? (
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                  {isZh ? '无（终点节点）' : 'None (terminal node)'}
                                </Text>
                              ) : (
                                inspectorRelations.downstream.map(({ node: down, edge }) => (
                                  <Tag
                                    key={`${edge.id}-down`}
                                    color="blue"
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => selectNodeById(down.id)}
                                    onKeyDown={(ev) => {
                                      if (ev.key === 'Enter' || ev.key === ' ') {
                                        ev.preventDefault();
                                        selectNodeById(down.id);
                                      }
                                    }}
                                    style={{ cursor: 'pointer', marginInlineEnd: 0 }}
                                  >
                                    {edge.label ? `${down.label} (${edge.label})` : down.label}
                                  </Tag>
                                ))
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Node Config & Metadata */}
                      {(metaEntries.length > 0 || configEntries.length > 0) && (
                        <div>
                          <Text
                            type="secondary"
                            style={{ fontSize: 11.5, display: 'block', marginBottom: 6 }}
                          >
                            {isZh ? '节点配置' : 'Node Configuration'}
                          </Text>
                          <div
                            style={{
                              borderRadius: token.borderRadius,
                              border: `1px solid ${token.colorBorderSecondary}`,
                              background: isDark ? token.colorBgElevated : token.colorFillQuaternary,
                              padding: '8px 10px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            {metaEntries.map(([k, v]) => (
                              <div
                                key={`meta-${k}`}
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  fontSize: 12,
                                }}
                              >
                                <Text type="secondary" style={{ fontSize: 11.5 }}>
                                  {k}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_STACKS.mono,
                                    fontSize: 11.5,
                                    textAlign: 'right',
                                    wordBreak: 'break-word',
                                  }}
                                >
                                  {String(v)}
                                </Text>
                              </div>
                            ))}
                            {configEntries.map(([k, v]) => (
                              <div
                                key={`cfg-${k}`}
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                  fontSize: 12,
                                }}
                              >
                                <Text type="secondary" style={{ fontSize: 11.5 }}>
                                  {k}
                                </Text>
                                <Text
                                  style={{
                                    fontFamily: FONT_STACKS.mono,
                                    fontSize: 11.5,
                                    wordBreak: 'break-all',
                                  }}
                                >
                                  {formatConfigValue(v)}
                                </Text>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

export default InteractiveFlowGraph;
