/**
 * Interactive Cross-Task Dependency DAG & Blast-Radius Visualizer types,
 * constants, deterministic zero-dependency SVG layout engine, and pure helpers.
 *
 * Mirrors BE-8 (`apps/admin-api/src/modules/scheduler/dependency-dag/**`,
 * controller `@Controller("scheduler/dependency-dag")`).
 *
 * All interfaces and type aliases live here and are re-exported strictly via
 * `export type` from `apps/admin-web/src/api/dependencyDag.ts` so that
 * `scripts/check-web-type-drift.mjs` stays at 0.
 */

export const DEPENDENCY_NODE_KINDS = [
  'trigger',
  'topic_sub',
  'task',
  'orchestration',
  'briefing',
  'executor',
  'credential',
] as const;

export type DependencyNodeKind = (typeof DEPENDENCY_NODE_KINDS)[number];

export const DEPENDENCY_EDGE_RELATIONS = [
  'triggers',
  'publishes_to',
  'executes_on',
  'uses_credential',
  'invokes_sop',
  'chains_to',
] as const;

export type DependencyEdgeRelation = (typeof DEPENDENCY_EDGE_RELATIONS)[number];

export const DEPENDENCY_ORPHAN_REASONS = [
  'disabled_trigger',
  'missing_target',
  'inactive_target',
  'offline_executor',
  'missing_executor',
  'missing_dependency',
  'unhealthy_credential',
] as const;

export type DependencyOrphanReason = (typeof DEPENDENCY_ORPHAN_REASONS)[number];

export const BLAST_RADIUS_SEVERITIES = [
  'low',
  'medium',
  'high',
  'critical',
] as const;

export type BlastRadiusSeverity = (typeof BLAST_RADIUS_SEVERITIES)[number];

export type DependencyCycleSeverity = 'high' | 'critical';
export type DependencySpofSeverity = 'medium' | 'high' | 'critical';
export type BlastRadiusMitigationPriority = 'p0' | 'p1' | 'p2';
export type BlastRadiusImpactType = 'direct' | 'transitive';

export const BLAST_RADIUS_MIN_DEPTH = 1;
export const BLAST_RADIUS_MAX_DEPTH = 12;
export const BLAST_RADIUS_DEFAULT_DEPTH = 6;

export interface DependencyGraphNode {
  id: string;
  kind: DependencyNodeKind;
  label: string;
  status: string;
  projectId?: string | null;
  meta: Record<string, unknown>;
}

export interface DependencyGraphEdge {
  fromId: string;
  toId: string;
  relation: DependencyEdgeRelation;
  label?: string;
  meta?: Record<string, unknown>;
}

export interface DependencyCycleFinding {
  cycleId: string;
  nodeIds: string[];
  nodeLabels: string[];
  sccNodeIds: string[];
  length: number;
  isSelfLoop: boolean;
  relations: DependencyEdgeRelation[];
  severity: DependencyCycleSeverity;
  summary: string;
}

export interface DependencyOrphanFinding {
  nodeId: string;
  kind: DependencyNodeKind;
  label: string;
  reason: DependencyOrphanReason;
  severity: BlastRadiusSeverity;
  targetId?: string | null;
  targetLabel?: string | null;
  detail: string;
  recommendation: string;
}

export interface DependencySpofFinding {
  nodeId: string;
  kind: DependencyNodeKind;
  label: string;
  status: string;
  directFanOut: number;
  transitiveDownstreamCount: number;
  downstreamNodeIds: string[];
  severity: DependencySpofSeverity;
  reason: string;
  recommendation: string;
}

export interface DependencyGraphStats {
  totalNodes: number;
  totalEdges: number;
  nodeCountByKind: Record<DependencyNodeKind, number>;
  edgeCountByRelation: Record<DependencyEdgeRelation, number>;
  cycleCount: number;
  orphanCount: number;
  spofCount: number;
  healthScore: number;
}

export interface DependencyDagGraphResponse {
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
  cycles: DependencyCycleFinding[];
  orphans: DependencyOrphanFinding[];
  spofs: DependencySpofFinding[];
  stats: DependencyGraphStats;
  degradedSources: string[];
  generatedAt: string;
}

export interface DependencyDagGraphQuery {
  projectId?: string;
}

export interface SimulateBlastRadiusRequest {
  targetNodeId: string;
  projectId?: string;
  maxDepth?: number;
  graph?: {
    nodes: DependencyGraphNode[];
    edges: DependencyGraphEdge[];
  };
}

export interface BlastRadiusImpactedNode {
  nodeId: string;
  kind: DependencyNodeKind;
  label: string;
  status: string;
  depth: number;
  impactType: BlastRadiusImpactType;
  viaRelation: DependencyEdgeRelation;
  path: string[];
  projectId?: string | null;
}

export interface BlastRadiusTreeNode {
  nodeId: string;
  kind: DependencyNodeKind;
  label: string;
  status: string;
  depth: number;
  viaRelation: DependencyEdgeRelation | null;
  children: BlastRadiusTreeNode[];
}

export interface BlastRadiusMitigationStep {
  order: number;
  priority: BlastRadiusMitigationPriority;
  action: string;
  detail: string;
  affectedNodeIds: string[];
}

export interface BlastRadiusSimulationResponse {
  targetNode: DependencyGraphNode;
  maxDepth: number;
  reachedDepth: number;
  truncatedByMaxDepth: boolean;
  severity: BlastRadiusSeverity;
  totalImpactedCount: number;
  directImpactedCount: number;
  transitiveImpactedCount: number;
  impactedCountByKind: Record<DependencyNodeKind, number>;
  directImpacted: BlastRadiusImpactedNode[];
  transitiveImpacted: BlastRadiusImpactedNode[];
  impactedNodes: BlastRadiusImpactedNode[];
  impactTree: BlastRadiusTreeNode;
  mitigationChecklist: BlastRadiusMitigationStep[];
  degradedSources: string[];
  simulatedAt: string;
}

export interface DependencyDagBlastModalProps {
  open: boolean;
  projectId?: string;
  onClose: () => void;
}

export type DependencyDagSidebarTab = 'cycles' | 'orphans' | 'spofs' | 'blast';

export type DagBlastNodeRole = 'none' | 'root' | 'direct' | 'transitive' | 'unaffected';

export interface DagRiskIndex {
  cycleNodeIds: Set<string>;
  cycleEdgeKeys: Set<string>;
  orphanByNodeId: Map<string, DependencyOrphanFinding[]>;
  spofByNodeId: Map<string, DependencySpofFinding>;
}

export interface DagBlastVisualIndex {
  active: boolean;
  rootNodeId: string | null;
  directNodeIds: Set<string>;
  transitiveNodeIds: Set<string>;
  impactedNodeMap: Map<string, BlastRadiusImpactedNode>;
  directEdgeKeys: Set<string>;
  transitiveEdgeKeys: Set<string>;
}

export interface DagLayoutColumn {
  kind: DependencyNodeKind;
  colIndex: number;
  x: number;
  width: number;
  nodeCount: number;
}

export interface DagLayoutNode {
  node: DependencyGraphNode;
  colIndex: number;
  rowIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  inCycle: boolean;
  isOrphan: boolean;
  spof: DependencySpofFinding | null;
}

export interface DagLayoutEdge {
  key: string;
  edge: DependencyGraphEdge;
  path: string;
  labelX: number;
  labelY: number;
  direction: 'forward' | 'same-column' | 'backward' | 'self-loop';
  inCycle: boolean;
}

export interface DagLayoutResult {
  width: number;
  height: number;
  columns: DagLayoutColumn[];
  nodes: DagLayoutNode[];
  edges: DagLayoutEdge[];
  nodeById: Map<string, DagLayoutNode>;
}

// ── Pure helpers ──────────────────────────────────────────────────────────────

export function clampBlastMaxDepth(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return BLAST_RADIUS_DEFAULT_DEPTH;
  }
  return Math.min(
    BLAST_RADIUS_MAX_DEPTH,
    Math.max(BLAST_RADIUS_MIN_DEPTH, Math.trunc(value)),
  );
}

export function edgePairKey(fromId: string, toId: string): string {
  return `${fromId}->${toId}`;
}

export function createZeroKindCounts(): Record<DependencyNodeKind, number> {
  return {
    trigger: 0,
    topic_sub: 0,
    task: 0,
    orchestration: 0,
    briefing: 0,
    executor: 0,
    credential: 0,
  };
}

export function createZeroRelationCounts(): Record<DependencyEdgeRelation, number> {
  return {
    triggers: 0,
    publishes_to: 0,
    executes_on: 0,
    uses_credential: 0,
    invokes_sop: 0,
    chains_to: 0,
  };
}

export function buildDagRiskIndex(
  graph: DependencyDagGraphResponse | null,
): DagRiskIndex {
  const cycleNodeIds = new Set<string>();
  const cycleEdgeKeys = new Set<string>();
  const orphanByNodeId = new Map<string, DependencyOrphanFinding[]>();
  const spofByNodeId = new Map<string, DependencySpofFinding>();

  if (!graph) {
    return { cycleNodeIds, cycleEdgeKeys, orphanByNodeId, spofByNodeId };
  }

  for (const cycle of graph.cycles) {
    for (const id of cycle.sccNodeIds) {
      cycleNodeIds.add(id);
    }
    for (const id of cycle.nodeIds) {
      cycleNodeIds.add(id);
    }
    for (let i = 0; i < cycle.nodeIds.length - 1; i += 1) {
      const a = cycle.nodeIds[i];
      const b = cycle.nodeIds[i + 1];
      if (a && b) {
        cycleEdgeKeys.add(edgePairKey(a, b));
      }
    }
  }

  for (const orphan of graph.orphans) {
    const existing = orphanByNodeId.get(orphan.nodeId);
    if (existing) {
      existing.push(orphan);
    } else {
      orphanByNodeId.set(orphan.nodeId, [orphan]);
    }
  }

  for (const spof of graph.spofs) {
    spofByNodeId.set(spof.nodeId, spof);
  }

  return { cycleNodeIds, cycleEdgeKeys, orphanByNodeId, spofByNodeId };
}

export function buildBlastVisualIndex(
  blast: BlastRadiusSimulationResponse | null,
): DagBlastVisualIndex {
  const directNodeIds = new Set<string>();
  const transitiveNodeIds = new Set<string>();
  const impactedNodeMap = new Map<string, BlastRadiusImpactedNode>();
  const directEdgeKeys = new Set<string>();
  const transitiveEdgeKeys = new Set<string>();

  if (!blast) {
    return {
      active: false,
      rootNodeId: null,
      directNodeIds,
      transitiveNodeIds,
      impactedNodeMap,
      directEdgeKeys,
      transitiveEdgeKeys,
    };
  }

  const rootNodeId = blast.targetNode.id;

  for (const item of blast.impactedNodes) {
    impactedNodeMap.set(item.nodeId, item);
    if (item.impactType === 'direct' || item.depth === 1) {
      directNodeIds.add(item.nodeId);
    } else {
      transitiveNodeIds.add(item.nodeId);
    }

    if (Array.isArray(item.path) && item.path.length >= 2) {
      for (let i = 0; i < item.path.length - 1; i += 1) {
        const u = item.path[i];
        const v = item.path[i + 1];
        if (!u || !v) continue;
        const pair = edgePairKey(u, v);
        if (i === 0 && u === rootNodeId) {
          directEdgeKeys.add(pair);
        } else {
          transitiveEdgeKeys.add(pair);
        }
      }
    }
  }

  // Also walk impactTree so direct/transitive parent->child links highlight even
  // if a minimal test fixture omits path[] arrays.
  const walkTree = (node: BlastRadiusTreeNode | null | undefined) => {
    if (!node || !Array.isArray(node.children)) return;
    for (const child of node.children) {
      const pair = edgePairKey(node.nodeId, child.nodeId);
      if (child.depth <= 1) {
        directEdgeKeys.add(pair);
      } else {
        transitiveEdgeKeys.add(pair);
      }
      walkTree(child);
    }
  };
  walkTree(blast.impactTree);

  // Also include fallback direct edges if impactedNodes didn't populate path.
  for (const directItem of blast.directImpacted) {
    directNodeIds.add(directItem.nodeId);
    if (!impactedNodeMap.has(directItem.nodeId)) {
      impactedNodeMap.set(directItem.nodeId, directItem);
    }
    directEdgeKeys.add(edgePairKey(rootNodeId, directItem.nodeId));
  }
  for (const transItem of blast.transitiveImpacted) {
    if (!directNodeIds.has(transItem.nodeId)) {
      transitiveNodeIds.add(transItem.nodeId);
    }
    if (!impactedNodeMap.has(transItem.nodeId)) {
      impactedNodeMap.set(transItem.nodeId, transItem);
    }
  }

  return {
    active: true,
    rootNodeId,
    directNodeIds,
    transitiveNodeIds,
    impactedNodeMap,
    directEdgeKeys,
    transitiveEdgeKeys,
  };
}

export function resolveBlastNodeRole(
  nodeId: string,
  blastIndex: DagBlastVisualIndex,
): DagBlastNodeRole {
  if (!blastIndex.active) return 'none';
  if (blastIndex.rootNodeId === nodeId) return 'root';
  if (blastIndex.directNodeIds.has(nodeId)) return 'direct';
  if (blastIndex.transitiveNodeIds.has(nodeId)) return 'transitive';
  return 'unaffected';
}

// ── Deterministic Zero-Dependency Layered SVG Layout Engine ───────────────────

export const DAG_NODE_WIDTH = 196;
export const DAG_NODE_HEIGHT = 72;
export const DAG_COL_GAP = 84;
export const DAG_ROW_GAP = 22;
export const DAG_PAD_X = 28;
export const DAG_PAD_TOP = 58;
export const DAG_PAD_BOTTOM = 36;

const KIND_ORDER_INDEX = new Map<DependencyNodeKind, number>(
  DEPENDENCY_NODE_KINDS.map((kind, idx) => [kind, idx]),
);

function buildSvgEdgeGeometry(
  from: DagLayoutNode,
  to: DagLayoutNode,
  edgeIndexOffset: number,
): {
  path: string;
  labelX: number;
  labelY: number;
  direction: DagLayoutEdge['direction'];
} {
  if (from.node.id === to.node.id) {
    // Self-loop arc above the top-right shoulder of the node card
    const sx = from.x + from.width - 28;
    const sy = from.y;
    const ex = from.x + from.width;
    const ey = from.y + 22;
    const cx1 = sx + 8;
    const cy1 = sy - 34;
    const cx2 = ex + 36;
    const cy2 = ey - 24;
    return {
      path: `M ${sx} ${sy} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${ex} ${ey}`,
      labelX: ex + 16,
      labelY: sy - 18,
      direction: 'self-loop',
    };
  }

  const spread = edgeIndexOffset * 10;

  if (to.colIndex > from.colIndex) {
    // Forward left-to-right Bezier from right anchor to left anchor
    const sx = from.x + from.width;
    const sy = from.y + from.height / 2 + spread * 0.4;
    const ex = to.x;
    const ey = to.y + to.height / 2 + spread * 0.4;
    const dx = Math.max(36, (ex - sx) * 0.45);
    return {
      path: `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey}, ${ex} ${ey}`,
      labelX: (sx + ex) / 2,
      labelY: (sy + ey) / 2 - 8,
      direction: 'forward',
    };
  }

  if (to.colIndex === from.colIndex) {
    // Same-column edge: smooth bow on the right side of the lane
    const sx = from.x + from.width;
    const sy = from.y + from.height / 2;
    const ex = to.x + to.width;
    const ey = to.y + to.height / 2;
    const bow = Math.min(72, 34 + Math.abs(to.rowIndex - from.rowIndex) * 14) + Math.abs(spread);
    return {
      path: `M ${sx} ${sy} C ${sx + bow} ${sy}, ${ex + bow} ${ey}, ${ex} ${ey}`,
      labelX: sx + bow * 0.78,
      labelY: (sy + ey) / 2,
      direction: 'same-column',
    };
  }

  // Backward edge (cross-layer feedback / cycle): arch above the nodes cleanly
  const sx = from.x + from.width / 2;
  const sy = from.y;
  const ex = to.x + to.width / 2;
  const ey = to.y;
  const archTop = Math.min(sy, ey) - 30 - Math.abs(spread);
  return {
    path: `M ${sx} ${sy} C ${sx} ${archTop}, ${ex} ${archTop}, ${ex} ${ey}`,
    labelX: (sx + ex) / 2,
    labelY: archTop + 10,
    direction: 'backward',
  };
}

/**
 * Deterministic left-to-right kind-grouped topological layout.
 *
 * - Groups visible nodes into canonical left-to-right layers matching
 *   `trigger -> topic_sub -> task -> orchestration -> briefing -> executor -> credential`
 *   (only non-empty lanes are allocated so narrow graphs stay compact).
 * - Orders nodes within each lane using deterministic barycenter of connected
 *   upstream neighbors (with intra-column topological tie-break + alphabetical label/id),
 *   minimizing edge crossings while staying 100% deterministic across renders.
 */
export function computeDagLayout(
  nodes: readonly DependencyGraphNode[],
  edges: readonly DependencyGraphEdge[],
  riskIndex: DagRiskIndex,
): DagLayoutResult {
  if (nodes.length === 0) {
    return {
      width: 640,
      height: 280,
      columns: [],
      nodes: [],
      edges: [],
      nodeById: new Map(),
    };
  }

  const buckets = new Map<DependencyNodeKind, DependencyGraphNode[]>();
  const visibleNodeIds = new Set<string>();
  for (const node of nodes) {
    visibleNodeIds.add(node.id);
    const list = buckets.get(node.kind);
    if (list) {
      list.push(node);
    } else {
      buckets.set(node.kind, [node]);
    }
  }

  const activeKinds = Array.from(buckets.keys()).sort(
    (a, b) => (KIND_ORDER_INDEX.get(a) ?? 99) - (KIND_ORDER_INDEX.get(b) ?? 99),
  );

  // Build adjacency maps restricted to visible nodes
  const incomingByNode = new Map<string, string[]>();
  const outgoingByNode = new Map<string, string[]>();
  const visibleEdges: DependencyGraphEdge[] = [];
  for (const edge of edges) {
    if (!visibleNodeIds.has(edge.fromId) || !visibleNodeIds.has(edge.toId)) {
      continue;
    }
    visibleEdges.push(edge);
    const inc = incomingByNode.get(edge.toId);
    if (inc) inc.push(edge.fromId);
    else incomingByNode.set(edge.toId, [edge.fromId]);

    const out = outgoingByNode.get(edge.fromId);
    if (out) out.push(edge.toId);
    else outgoingByNode.set(edge.fromId, [edge.toId]);
  }

  const columns: DagLayoutColumn[] = [];
  const layoutNodes: DagLayoutNode[] = [];
  const nodeById = new Map<string, DagLayoutNode>();
  const rowIndexByNodeId = new Map<string, number>();

  let maxRows = 0;

  activeKinds.forEach((kind, colIndex) => {
    const rawGroup = buckets.get(kind) ?? [];
    const groupIdSet = new Set(rawGroup.map((n) => n.id));

    // Intra-column in-degree (helps chains_to within the same kind flow top->down)
    const intraInDegree = new Map<string, number>();
    for (const n of rawGroup) {
      const inc = incomingByNode.get(n.id) ?? [];
      let count = 0;
      for (const src of inc) {
        if (src !== n.id && groupIdSet.has(src)) count += 1;
      }
      intraInDegree.set(n.id, count);
    }

    // Barycenter from already-placed upstream columns
    const barycenter = new Map<string, number>();
    for (const n of rawGroup) {
      const inc = incomingByNode.get(n.id) ?? [];
      let sum = 0;
      let count = 0;
      for (const src of inc) {
        const srcRow = rowIndexByNodeId.get(src);
        if (srcRow !== undefined) {
          sum += srcRow;
          count += 1;
        }
      }
      barycenter.set(n.id, count > 0 ? sum / count : Number.POSITIVE_INFINITY);
    }

    const sortedGroup = [...rawGroup].sort((a, b) => {
      const ba = barycenter.get(a.id) ?? Number.POSITIVE_INFINITY;
      const bb = barycenter.get(b.id) ?? Number.POSITIVE_INFINITY;
      if (ba !== bb) return ba - bb;

      const da = intraInDegree.get(a.id) ?? 0;
      const db = intraInDegree.get(b.id) ?? 0;
      if (da !== db) return da - db;

      // Higher fan-out SPOF / cycle nodes surface cleanly above quiet siblings
      const scoreA =
        (riskIndex.cycleNodeIds.has(a.id) ? 4 : 0) +
        (riskIndex.spofByNodeId.has(a.id) ? 2 : 0) +
        (riskIndex.orphanByNodeId.has(a.id) ? 1 : 0);
      const scoreB =
        (riskIndex.cycleNodeIds.has(b.id) ? 4 : 0) +
        (riskIndex.spofByNodeId.has(b.id) ? 2 : 0) +
        (riskIndex.orphanByNodeId.has(b.id) ? 1 : 0);
      if (scoreA !== scoreB) return scoreB - scoreA;

      const labelCmp = a.label.localeCompare(b.label);
      if (labelCmp !== 0) return labelCmp;
      return a.id.localeCompare(b.id);
    });

    const colX = DAG_PAD_X + colIndex * (DAG_NODE_WIDTH + DAG_COL_GAP);
    columns.push({
      kind,
      colIndex,
      x: colX,
      width: DAG_NODE_WIDTH,
      nodeCount: sortedGroup.length,
    });

    maxRows = Math.max(maxRows, sortedGroup.length);

    sortedGroup.forEach((node, rowIndex) => {
      rowIndexByNodeId.set(node.id, rowIndex);
      const y = DAG_PAD_TOP + rowIndex * (DAG_NODE_HEIGHT + DAG_ROW_GAP);
      const placed: DagLayoutNode = {
        node,
        colIndex,
        rowIndex,
        x: colX,
        y,
        width: DAG_NODE_WIDTH,
        height: DAG_NODE_HEIGHT,
        inCycle: riskIndex.cycleNodeIds.has(node.id),
        isOrphan: riskIndex.orphanByNodeId.has(node.id),
        spof: riskIndex.spofByNodeId.get(node.id) ?? null,
      };
      layoutNodes.push(placed);
      nodeById.set(node.id, placed);
    });
  });

  // Deduplicate parallel edge offsets deterministically
  const pairSeenCount = new Map<string, number>();
  const layoutEdges: DagLayoutEdge[] = [];

  for (const edge of visibleEdges) {
    const from = nodeById.get(edge.fromId);
    const to = nodeById.get(edge.toId);
    if (!from || !to) continue;

    const pair = edgePairKey(edge.fromId, edge.toId);
    const seen = pairSeenCount.get(pair) ?? 0;
    pairSeenCount.set(pair, seen + 1);

    const geom = buildSvgEdgeGeometry(from, to, seen);
    const inCycle =
      riskIndex.cycleEdgeKeys.has(pair) ||
      (from.inCycle && to.inCycle && (geom.direction === 'backward' || geom.direction === 'self-loop'));

    layoutEdges.push({
      key: `${pair}:${edge.relation}:${seen}`,
      edge,
      path: geom.path,
      labelX: geom.labelX,
      labelY: geom.labelY,
      direction: geom.direction,
      inCycle,
    });
  }

  const width = Math.max(
    640,
    DAG_PAD_X * 2 +
      activeKinds.length * DAG_NODE_WIDTH +
      Math.max(0, activeKinds.length - 1) * DAG_COL_GAP +
      44,
  );
  const height = Math.max(
    300,
    DAG_PAD_TOP +
      maxRows * DAG_NODE_HEIGHT +
      Math.max(0, maxRows - 1) * DAG_ROW_GAP +
      DAG_PAD_BOTTOM,
  );

  return {
    width,
    height,
    columns,
    nodes: layoutNodes,
    edges: layoutEdges,
    nodeById,
  };
}

// ── Bilingual domain label helpers (ASCII-only punctuation in EN) ─────────────

export function nodeKindLabel(kind: DependencyNodeKind, isEn: boolean): string {
  switch (kind) {
    case 'trigger':
      return isEn ? 'Trigger' : '入站触发器';
    case 'topic_sub':
      return isEn ? 'Topic Sub' : '主题订阅';
    case 'task':
      return isEn ? 'Task' : '调度任务';
    case 'orchestration':
      return isEn ? 'Orchestration' : '编排图';
    case 'briefing':
      return isEn ? 'Briefing' : '简报';
    case 'executor':
      return isEn ? 'Executor' : '执行器';
    case 'credential':
      return isEn ? 'Credential' : '凭据';
  }
}

export function edgeRelationLabel(
  relation: DependencyEdgeRelation,
  isEn: boolean,
): string {
  switch (relation) {
    case 'triggers':
      return isEn ? 'triggers' : '触发';
    case 'publishes_to':
      return isEn ? 'publishes to' : '发布至';
    case 'executes_on':
      return isEn ? 'executes on' : '执行于';
    case 'uses_credential':
      return isEn ? 'uses credential' : '依赖凭据';
    case 'invokes_sop':
      return isEn ? 'invokes SOP' : '调用 SOP';
    case 'chains_to':
      return isEn ? 'chains to' : '串联至';
  }
}

export function orphanReasonLabel(
  reason: DependencyOrphanReason,
  isEn: boolean,
): string {
  switch (reason) {
    case 'disabled_trigger':
      return isEn ? 'Disabled Trigger' : '已停用触发器';
    case 'missing_target':
      return isEn ? 'Missing Target' : '目标已缺失';
    case 'inactive_target':
      return isEn ? 'Inactive Target' : '目标未启用';
    case 'offline_executor':
      return isEn ? 'Offline Executor' : '执行器离线';
    case 'missing_executor':
      return isEn ? 'Missing Executor' : '执行器缺失';
    case 'missing_dependency':
      return isEn ? 'Missing Dependency' : '依赖节点缺失';
    case 'unhealthy_credential':
      return isEn ? 'Unhealthy Credential' : '凭据状态异常';
  }
}

export function severityLabel(
  severity: BlastRadiusSeverity,
  isEn: boolean,
): string {
  switch (severity) {
    case 'critical':
      return isEn ? 'Critical' : '严重';
    case 'high':
      return isEn ? 'High' : '高危';
    case 'medium':
      return isEn ? 'Medium' : '中危';
    case 'low':
      return isEn ? 'Low' : '低危';
  }
}

export function severityAntTagColor(severity: BlastRadiusSeverity): string {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'high':
      return 'volcano';
    case 'medium':
      return 'warning';
    case 'low':
      return 'blue';
  }
}

export function mitigationPriorityTagColor(
  priority: BlastRadiusMitigationPriority,
): string {
  switch (priority) {
    case 'p0':
      return 'error';
    case 'p1':
      return 'warning';
    case 'p2':
      return 'blue';
  }
}

export function truncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}
