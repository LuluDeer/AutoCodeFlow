/**
 * Cross-Task Dependency DAG & Blast-Radius API client (`/api/scheduler/dependency-dag`).
 *
 * Backend routes (`client` baseURL already includes `/api`, response interceptor unwraps envelope):
 * - `GET  /scheduler/dependency-dag/graph?projectId=...`
 * - `POST /scheduler/dependency-dag/blast-radius`
 *
 * Type-drift discipline: every interface and type alias lives in
 * `components/scheduler/dependencyDagTypes.ts`; this module re-exports types
 * strictly via `export type { ... }` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  BLAST_RADIUS_DEFAULT_DEPTH,
  BLAST_RADIUS_MAX_DEPTH,
  BLAST_RADIUS_MIN_DEPTH,
  BLAST_RADIUS_SEVERITIES,
  DEPENDENCY_EDGE_RELATIONS,
  DEPENDENCY_NODE_KINDS,
  DEPENDENCY_ORPHAN_REASONS,
  clampBlastMaxDepth,
  createZeroKindCounts,
  createZeroRelationCounts,
  type BlastRadiusImpactType,
  type BlastRadiusImpactedNode,
  type BlastRadiusMitigationPriority,
  type BlastRadiusMitigationStep,
  type BlastRadiusSeverity,
  type BlastRadiusSimulationResponse,
  type BlastRadiusTreeNode,
  type DependencyCycleFinding,
  type DependencyCycleSeverity,
  type DependencyDagBlastModalProps,
  type DependencyDagGraphQuery,
  type DependencyDagGraphResponse,
  type DependencyEdgeRelation,
  type DependencyGraphEdge,
  type DependencyGraphNode,
  type DependencyGraphStats,
  type DependencyNodeKind,
  type DependencyOrphanFinding,
  type DependencyOrphanReason,
  type DependencySpofFinding,
  type DependencySpofSeverity,
  type SimulateBlastRadiusRequest,
} from '../components/scheduler/dependencyDagTypes';

export {
  BLAST_RADIUS_DEFAULT_DEPTH,
  BLAST_RADIUS_MAX_DEPTH,
  BLAST_RADIUS_MIN_DEPTH,
  BLAST_RADIUS_SEVERITIES,
  DEPENDENCY_EDGE_RELATIONS,
  DEPENDENCY_NODE_KINDS,
  DEPENDENCY_ORPHAN_REASONS,
  clampBlastMaxDepth,
};

export type {
  BlastRadiusImpactType,
  BlastRadiusImpactedNode,
  BlastRadiusMitigationPriority,
  BlastRadiusMitigationStep,
  BlastRadiusSeverity,
  BlastRadiusSimulationResponse,
  BlastRadiusTreeNode,
  DependencyCycleFinding,
  DependencyCycleSeverity,
  DependencyDagBlastModalProps,
  DependencyDagGraphQuery,
  DependencyDagGraphResponse,
  DependencyEdgeRelation,
  DependencyGraphEdge,
  DependencyGraphNode,
  DependencyGraphStats,
  DependencyNodeKind,
  DependencyOrphanFinding,
  DependencyOrphanReason,
  DependencySpofFinding,
  DependencySpofSeverity,
  SimulateBlastRadiusRequest,
};

const NODE_KIND_SET = new Set<string>(DEPENDENCY_NODE_KINDS);
const EDGE_RELATION_SET = new Set<string>(DEPENDENCY_EDGE_RELATIONS);
const ORPHAN_REASON_SET = new Set<string>(DEPENDENCY_ORPHAN_REASONS);
const SEVERITY_SET = new Set<string>(BLAST_RADIUS_SEVERITIES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function normalizeNodeKind(value: unknown): DependencyNodeKind {
  if (typeof value === 'string' && NODE_KIND_SET.has(value)) {
    return value as DependencyNodeKind;
  }
  return 'task';
}

function normalizeEdgeRelation(value: unknown): DependencyEdgeRelation {
  if (typeof value === 'string' && EDGE_RELATION_SET.has(value)) {
    return value as DependencyEdgeRelation;
  }
  return 'chains_to';
}

function normalizeOrphanReason(value: unknown): DependencyOrphanReason {
  if (typeof value === 'string' && ORPHAN_REASON_SET.has(value)) {
    return value as DependencyOrphanReason;
  }
  return 'missing_dependency';
}

function normalizeSeverity(value: unknown, fallback: BlastRadiusSeverity = 'low'): BlastRadiusSeverity {
  if (typeof value === 'string' && SEVERITY_SET.has(value)) {
    return value as BlastRadiusSeverity;
  }
  return fallback;
}

function normalizeNode(raw: unknown, fallbackIndex = 0): DependencyGraphNode {
  const rec = asRecord(raw);
  const id = asString(rec.id).trim() || `node-${fallbackIndex + 1}`;
  const kind = normalizeNodeKind(rec.kind);
  const label = asString(rec.label).trim() || id;
  const status = asString(rec.status).trim() || 'unknown';
  const projectId =
    typeof rec.projectId === 'string'
      ? rec.projectId
      : rec.projectId === null
        ? null
        : undefined;
  const meta = asRecord(rec.meta);
  return {
    id,
    kind,
    label,
    status,
    ...(projectId !== undefined ? { projectId } : {}),
    meta,
  };
}

function normalizeEdge(raw: unknown): DependencyGraphEdge | null {
  const rec = asRecord(raw);
  const fromId = asString(rec.fromId).trim();
  const toId = asString(rec.toId).trim();
  if (!fromId || !toId) return null;
  const label = typeof rec.label === 'string' ? rec.label : undefined;
  const meta =
    rec.meta && typeof rec.meta === 'object'
      ? (rec.meta as Record<string, unknown>)
      : undefined;
  return {
    fromId,
    toId,
    relation: normalizeEdgeRelation(rec.relation),
    ...(label !== undefined ? { label } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
}

function normalizeCycle(raw: unknown, index: number): DependencyCycleFinding {
  const rec = asRecord(raw);
  const nodeIds = asStringArray(rec.nodeIds);
  const nodeLabels = asStringArray(rec.nodeLabels);
  const sccNodeIds = asStringArray(rec.sccNodeIds);
  const relations = Array.isArray(rec.relations)
    ? rec.relations.map((r) => normalizeEdgeRelation(r))
    : [];
  const severity: DependencyCycleSeverity =
    rec.severity === 'critical' ? 'critical' : 'high';
  return {
    cycleId: asString(rec.cycleId).trim() || `cycle-${index + 1}`,
    nodeIds,
    nodeLabels: nodeLabels.length > 0 ? nodeLabels : nodeIds,
    sccNodeIds: sccNodeIds.length > 0 ? sccNodeIds : nodeIds,
    length: asNonNegativeInt(rec.length, Math.max(1, sccNodeIds.length)),
    isSelfLoop: Boolean(rec.isSelfLoop),
    relations,
    severity,
    summary: asString(rec.summary),
  };
}

function normalizeOrphan(raw: unknown, index: number): DependencyOrphanFinding {
  const rec = asRecord(raw);
  const nodeId = asString(rec.nodeId).trim() || `orphan-${index + 1}`;
  return {
    nodeId,
    kind: normalizeNodeKind(rec.kind),
    label: asString(rec.label).trim() || nodeId,
    reason: normalizeOrphanReason(rec.reason),
    severity: normalizeSeverity(rec.severity, 'medium'),
    targetId:
      typeof rec.targetId === 'string'
        ? rec.targetId
        : rec.targetId === null
          ? null
          : undefined,
    targetLabel:
      typeof rec.targetLabel === 'string'
        ? rec.targetLabel
        : rec.targetLabel === null
          ? null
          : undefined,
    detail: asString(rec.detail),
    recommendation: asString(rec.recommendation),
  };
}

function normalizeSpof(raw: unknown, index: number): DependencySpofFinding {
  const rec = asRecord(raw);
  const nodeId = asString(rec.nodeId).trim() || `spof-${index + 1}`;
  const rawSeverity = rec.severity;
  const severity: DependencySpofSeverity =
    rawSeverity === 'critical' || rawSeverity === 'high' || rawSeverity === 'medium'
      ? rawSeverity
      : 'medium';
  return {
    nodeId,
    kind: normalizeNodeKind(rec.kind),
    label: asString(rec.label).trim() || nodeId,
    status: asString(rec.status).trim() || 'unknown',
    directFanOut: asNonNegativeInt(rec.directFanOut, 0),
    transitiveDownstreamCount: asNonNegativeInt(rec.transitiveDownstreamCount, 0),
    downstreamNodeIds: asStringArray(rec.downstreamNodeIds),
    severity,
    reason: asString(rec.reason),
    recommendation: asString(rec.recommendation),
  };
}

function normalizeKindCounts(
  raw: unknown,
  fallbackNodes?: readonly { kind: DependencyNodeKind }[],
): Record<DependencyNodeKind, number> {
  const counts = createZeroKindCounts();
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    for (const kind of DEPENDENCY_NODE_KINDS) {
      counts[kind] = asNonNegativeInt(rec[kind], 0);
    }
    return counts;
  }
  if (fallbackNodes) {
    for (const n of fallbackNodes) {
      counts[n.kind] += 1;
    }
  }
  return counts;
}

function normalizeRelationCounts(
  raw: unknown,
  fallbackEdges?: readonly DependencyGraphEdge[],
): Record<DependencyEdgeRelation, number> {
  const counts = createZeroRelationCounts();
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    for (const rel of DEPENDENCY_EDGE_RELATIONS) {
      counts[rel] = asNonNegativeInt(rec[rel], 0);
    }
    return counts;
  }
  if (fallbackEdges) {
    for (const edge of fallbackEdges) {
      counts[edge.relation] += 1;
    }
  }
  return counts;
}

function normalizeGraphResponse(raw: unknown): DependencyDagGraphResponse {
  const rec = asRecord(raw);
  const nodes = Array.isArray(rec.nodes)
    ? rec.nodes.map((item, idx) => normalizeNode(item, idx))
    : [];
  const edges = Array.isArray(rec.edges)
    ? rec.edges
        .map((item) => normalizeEdge(item))
        .filter((e): e is DependencyGraphEdge => e !== null)
    : [];
  const cycles = Array.isArray(rec.cycles)
    ? rec.cycles.map((item, idx) => normalizeCycle(item, idx))
    : [];
  const orphans = Array.isArray(rec.orphans)
    ? rec.orphans.map((item, idx) => normalizeOrphan(item, idx))
    : [];
  const spofs = Array.isArray(rec.spofs)
    ? rec.spofs.map((item, idx) => normalizeSpof(item, idx))
    : [];

  const statsRec = asRecord(rec.stats);
  const stats: DependencyGraphStats = {
    totalNodes: asNonNegativeInt(statsRec.totalNodes, nodes.length),
    totalEdges: asNonNegativeInt(statsRec.totalEdges, edges.length),
    nodeCountByKind: normalizeKindCounts(statsRec.nodeCountByKind, nodes),
    edgeCountByRelation: normalizeRelationCounts(statsRec.edgeCountByRelation, edges),
    cycleCount: asNonNegativeInt(statsRec.cycleCount, cycles.length),
    orphanCount: asNonNegativeInt(statsRec.orphanCount, orphans.length),
    spofCount: asNonNegativeInt(statsRec.spofCount, spofs.length),
    healthScore: Math.min(100, asNonNegativeInt(statsRec.healthScore, 100)),
  };

  return {
    nodes,
    edges,
    cycles,
    orphans,
    spofs,
    stats,
    degradedSources: asStringArray(rec.degradedSources),
    generatedAt: asString(rec.generatedAt) || new Date().toISOString(),
  };
}

function normalizeImpactedNode(raw: unknown, index: number): BlastRadiusImpactedNode {
  const rec = asRecord(raw);
  const nodeId = asString(rec.nodeId).trim() || `impacted-${index + 1}`;
  const depth = Math.max(1, asNonNegativeInt(rec.depth, 1));
  const impactType: BlastRadiusImpactType =
    rec.impactType === 'direct' || rec.impactType === 'transitive'
      ? rec.impactType
      : depth <= 1
        ? 'direct'
        : 'transitive';
  const projectId =
    typeof rec.projectId === 'string'
      ? rec.projectId
      : rec.projectId === null
        ? null
        : undefined;
  return {
    nodeId,
    kind: normalizeNodeKind(rec.kind),
    label: asString(rec.label).trim() || nodeId,
    status: asString(rec.status).trim() || 'unknown',
    depth,
    impactType,
    viaRelation: normalizeEdgeRelation(rec.viaRelation),
    path: asStringArray(rec.path),
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

function normalizeTreeNode(
  raw: unknown,
  fallbackTarget: DependencyGraphNode,
): BlastRadiusTreeNode {
  const rec = asRecord(raw);
  const nodeId = asString(rec.nodeId).trim() || fallbackTarget.id;
  const children = Array.isArray(rec.children)
    ? rec.children.map((child) => normalizeTreeNode(child, fallbackTarget))
    : [];
  const viaRelation =
    rec.viaRelation === null || rec.viaRelation === undefined
      ? null
      : normalizeEdgeRelation(rec.viaRelation);
  return {
    nodeId,
    kind: rec.kind ? normalizeNodeKind(rec.kind) : fallbackTarget.kind,
    label: asString(rec.label).trim() || (nodeId === fallbackTarget.id ? fallbackTarget.label : nodeId),
    status: asString(rec.status).trim() || fallbackTarget.status,
    depth: asNonNegativeInt(rec.depth, 0),
    viaRelation,
    children,
  };
}

function normalizeMitigationStep(
  raw: unknown,
  index: number,
): BlastRadiusMitigationStep {
  const rec = asRecord(raw);
  const rawPriority = rec.priority;
  const priority: BlastRadiusMitigationPriority =
    rawPriority === 'p0' || rawPriority === 'p1' || rawPriority === 'p2'
      ? rawPriority
      : 'p1';
  return {
    order: asNonNegativeInt(rec.order, index + 1),
    priority,
    action: asString(rec.action),
    detail: asString(rec.detail),
    affectedNodeIds: asStringArray(rec.affectedNodeIds),
  };
}

function normalizeBlastResponse(
  raw: unknown,
  fallbackTargetId: string,
  fallbackMaxDepth: number,
): BlastRadiusSimulationResponse {
  const rec = asRecord(raw);
  const targetNode = normalizeNode(
    rec.targetNode ?? { id: fallbackTargetId, kind: 'task', label: fallbackTargetId, status: 'unknown', meta: {} },
  );
  const impactedNodes = Array.isArray(rec.impactedNodes)
    ? rec.impactedNodes.map((item, idx) => normalizeImpactedNode(item, idx))
    : [];
  const directImpacted = Array.isArray(rec.directImpacted)
    ? rec.directImpacted.map((item, idx) => normalizeImpactedNode(item, idx))
    : impactedNodes.filter((n) => n.impactType === 'direct' || n.depth === 1);
  const transitiveImpacted = Array.isArray(rec.transitiveImpacted)
    ? rec.transitiveImpacted.map((item, idx) => normalizeImpactedNode(item, idx))
    : impactedNodes.filter((n) => n.impactType === 'transitive' && n.depth > 1);
  const mitigationChecklist = Array.isArray(rec.mitigationChecklist)
    ? rec.mitigationChecklist
        .map((item, idx) => normalizeMitigationStep(item, idx))
        .sort((a, b) => a.order - b.order)
    : [];

  const allImpacted =
    impactedNodes.length > 0
      ? impactedNodes
      : [...directImpacted, ...transitiveImpacted];

  return {
    targetNode,
    maxDepth: clampBlastMaxDepth(
      typeof rec.maxDepth === 'number' ? rec.maxDepth : fallbackMaxDepth,
    ),
    reachedDepth: asNonNegativeInt(rec.reachedDepth, 0),
    truncatedByMaxDepth: Boolean(rec.truncatedByMaxDepth),
    severity: normalizeSeverity(rec.severity, 'low'),
    totalImpactedCount: asNonNegativeInt(rec.totalImpactedCount, allImpacted.length),
    directImpactedCount: asNonNegativeInt(rec.directImpactedCount, directImpacted.length),
    transitiveImpactedCount: asNonNegativeInt(
      rec.transitiveImpactedCount,
      transitiveImpacted.length,
    ),
    impactedCountByKind: normalizeKindCounts(rec.impactedCountByKind, allImpacted),
    directImpacted,
    transitiveImpacted,
    impactedNodes: allImpacted,
    impactTree: normalizeTreeNode(rec.impactTree, targetNode),
    mitigationChecklist,
    degradedSources: asStringArray(rec.degradedSources),
    simulatedAt: asString(rec.simulatedAt) || new Date().toISOString(),
  };
}

/** TanStack Query key factory for optional caller caching/invalidation. */
export const dependencyDagKeys = {
  all: ['dependency-dag'] as const,
  graph: (projectId?: string) =>
    ['dependency-dag', 'graph', projectId?.trim() || ''] as const,
};

/**
 * `GET /scheduler/dependency-dag/graph` — fetch fleet or project-scoped cross-task
 * dependency DAG along with detected cycles, orphans, SPOF bottlenecks, and health score.
 */
export async function getDependencyDagGraph(
  query?: DependencyDagGraphQuery,
  signal?: AbortSignal,
): Promise<DependencyDagGraphResponse> {
  const params: Record<string, string> = {};
  const trimmedProjectId = query?.projectId?.trim();
  if (trimmedProjectId) {
    params.projectId = trimmedProjectId;
  }
  const raw = await client.get<unknown>('/scheduler/dependency-dag/graph', {
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(signal ? { signal } : {}),
    skipGlobalToast: true,
  });
  return normalizeGraphResponse(raw);
}

/**
 * `POST /scheduler/dependency-dag/blast-radius` — simulate cascading downstream outage
 * blast radius from `targetNodeId` up to `maxDepth` hops.
 */
export async function simulateDependencyBlastRadius(
  payload: SimulateBlastRadiusRequest,
  signal?: AbortSignal,
): Promise<BlastRadiusSimulationResponse> {
  const targetNodeId = payload.targetNodeId.trim();
  const maxDepth = clampBlastMaxDepth(payload.maxDepth);
  const body: SimulateBlastRadiusRequest = {
    targetNodeId,
    maxDepth,
  };
  const trimmedProjectId = payload.projectId?.trim();
  if (trimmedProjectId) {
    body.projectId = trimmedProjectId;
  }
  if (payload.graph) {
    body.graph = payload.graph;
  }

  const raw = await client.post<unknown>(
    '/scheduler/dependency-dag/blast-radius',
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeBlastResponse(raw, targetNodeId, maxDepth);
}

export const dependencyDagApi = {
  getGraph: getDependencyDagGraph,
  simulateBlastRadius: simulateDependencyBlastRadius,
};
