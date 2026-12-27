// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1319 > 900、detectOrphansAndBottlenecks@L695 函数体 355 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Cross-Task Dependency & Trigger Graph Analysis Engine (Zero-Migration, Pure Logic).
 *
 * Provides:
 * 1. Unified automation topology model spanning tasks, inbound triggers, topic
 *    subscriptions, briefing schedules, orchestration graphs, executors, and
 *    credentials.
 * 2. Tarjan's Strongly Connected Components (SCC) cycle detector with concrete
 *    elementary cycle paths and self-loop detection (`detectDependencyCycles`).
 * 3. Orphan, dead-trigger, broken-binding, and Single-Point-of-Failure (SPOF)
 *    bottleneck analyzer (`detectOrphansAndBottlenecks`).
 * 4. Cascading BFS blast-radius simulator with spanning impact tree, severity
 *    tiering, and ordered mitigation checklist (`simulateNodeBlastRadius`).
 */

export const DEPENDENCY_NODE_KINDS = [
  "task",
  "trigger",
  "topic_sub",
  "briefing",
  "orchestration",
  "executor",
  "credential",
] as const;

export type DependencyNodeKind = (typeof DEPENDENCY_NODE_KINDS)[number];

export const DEPENDENCY_EDGE_RELATIONS = [
  "triggers",
  "publishes_to",
  "executes_on",
  "uses_credential",
  "invokes_sop",
  "chains_to",
] as const;

export type DependencyEdgeRelation = (typeof DEPENDENCY_EDGE_RELATIONS)[number];

export const DEPENDENCY_ORPHAN_REASONS = [
  "disabled_trigger",
  "missing_target",
  "inactive_target",
  "offline_executor",
  "missing_executor",
  "missing_dependency",
  "unhealthy_credential",
] as const;

export type DependencyOrphanReason = (typeof DEPENDENCY_ORPHAN_REASONS)[number];

export const BLAST_RADIUS_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const;

export type BlastRadiusSeverity = (typeof BLAST_RADIUS_SEVERITIES)[number];

export const DEFAULT_SPOF_FANOUT_THRESHOLD = 3;
export const DEFAULT_BLAST_RADIUS_MAX_DEPTH = 6;
export const MIN_BLAST_RADIUS_MAX_DEPTH = 1;
export const MAX_BLAST_RADIUS_MAX_DEPTH = 12;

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

export interface DependencyGraph {
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
}

export interface DependencyCycleFinding {
  cycleId: string;
  nodeIds: string[];
  nodeLabels: string[];
  sccNodeIds: string[];
  length: number;
  isSelfLoop: boolean;
  relations: DependencyEdgeRelation[];
  severity: "high" | "critical";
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
  severity: "medium" | "high" | "critical";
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

export interface BlastRadiusImpactedNode {
  nodeId: string;
  kind: DependencyNodeKind;
  label: string;
  status: string;
  depth: number;
  impactType: "direct" | "transitive";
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
  priority: "p0" | "p1" | "p2";
  action: string;
  detail: string;
  affectedNodeIds: string[];
}

export interface BlastRadiusSimulationResult {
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

export interface OrphansAndBottlenecksResult {
  orphans: DependencyOrphanFinding[];
  spofs: DependencySpofFinding[];
}

export interface AnalyzeDependencyGraphOptions {
  spofThreshold?: number;
}

export interface SimulateBlastRadiusOptions {
  degradedSources?: string[];
  now?: Date;
}

interface ImpactNeighbor {
  toId: string;
  relation: DependencyEdgeRelation;
}

const AUTOMATION_NODE_KINDS: ReadonlySet<DependencyNodeKind> = new Set([
  "task",
  "trigger",
  "topic_sub",
  "briefing",
  "orchestration",
]);

const INFRA_AND_ENTRY_SPOF_KINDS: ReadonlySet<DependencyNodeKind> = new Set([
  "executor",
  "credential",
  "trigger",
  "topic_sub",
]);

const INACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "paused",
  "disabled",
  "archived",
  "deleted",
]);

const UNHEALTHY_CREDENTIAL_STATUSES: ReadonlySet<string> = new Set([
  "revoked",
  "expired",
  "refresh_failed",
]);

const SEVERITY_RANK: Record<BlastRadiusSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function createEmptyKindCounts(): Record<DependencyNodeKind, number> {
  return {
    task: 0,
    trigger: 0,
    topic_sub: 0,
    briefing: 0,
    orchestration: 0,
    executor: 0,
    credential: 0,
  };
}

function createEmptyRelationCounts(): Record<DependencyEdgeRelation, number> {
  return {
    triggers: 0,
    publishes_to: 0,
    executes_on: 0,
    uses_credential: 0,
    invokes_sop: 0,
    chains_to: 0,
  };
}

function normalizeStatus(status: string | null | undefined): string {
  return typeof status === "string" ? status.trim().toLowerCase() : "unknown";
}

function isInactiveStatus(status: string | null | undefined): boolean {
  return INACTIVE_STATUSES.has(normalizeStatus(status));
}

function isActiveStatus(status: string | null | undefined): boolean {
  const s = normalizeStatus(status);
  return s === "active" || s === "enabled" || s === "online";
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const str = asString(item);
    if (str) out.push(str);
  }
  return out;
}

/**
 * Matches a dot-delimited topic name against a subscription topic pattern
 * supporting exact match, single-segment `*`, and multi-segment `**` / `#`.
 */
export function matchesTopicPattern(topic: string, pattern: string): boolean {
  const normTopic = topic.trim().toLowerCase();
  const normPattern = pattern.trim().toLowerCase();
  if (!normTopic || !normPattern) return false;
  if (normPattern === "*" || normPattern === "**" || normPattern === "#") {
    return true;
  }
  if (normTopic === normPattern) return true;

  const tParts = normTopic.split(".");
  const pParts = normPattern.split(".");

  const memo = new Map<string, boolean>();
  const match = (ti: number, pi: number): boolean => {
    const key = `${ti}:${pi}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let result = false;
    if (pi === pParts.length) {
      result = ti === tParts.length;
    } else if (pParts[pi] === "**" || pParts[pi] === "#") {
      // Multi-segment wildcard matches 0 or more segments.
      result = match(ti, pi + 1) || (ti < tParts.length && match(ti + 1, pi));
    } else if (ti < tParts.length) {
      if (pParts[pi] === "*" || pParts[pi] === tParts[ti]) {
        result = match(ti + 1, pi + 1);
      }
    }

    memo.set(key, result);
    return result;
  };

  return match(0, 0);
}

/**
 * Builds the failure/change impact propagation adjacency list.
 *
 * - Forward causal edges (`triggers`, `publishes_to`, `invokes_sop`, `chains_to`):
 *   impact propagates `fromId -> toId`.
 * - Infrastructure binding edges (`executes_on`, `uses_credential`):
 *   an automation node depends on an executor/credential (`task --executes_on--> executor`,
 *   `task --uses_credential--> credential`), so failure of the provider propagates
 *   `provider -> dependent` (`toId -> fromId`). If an inline graph oriented the edge
 *   from provider to consumer (`fromNode.kind === 'executor'|'credential'`), we
 *   gracefully preserve `fromId -> toId`.
 */
function buildImpactAdjacency(
  graph: DependencyGraph,
  nodeById: ReadonlyMap<string, DependencyGraphNode>,
): Map<string, ImpactNeighbor[]> {
  const adj = new Map<string, ImpactNeighbor[]>();
  const dedup = new Set<string>();

  const addNeighbor = (
    sourceId: string,
    targetId: string,
    relation: DependencyEdgeRelation,
  ): void => {
    if (sourceId === targetId) return;
    if (!nodeById.has(sourceId) || !nodeById.has(targetId)) return;
    const key = `${sourceId}\0${targetId}\0${relation}`;
    if (dedup.has(key)) return;
    dedup.add(key);

    let list = adj.get(sourceId);
    if (!list) {
      list = [];
      adj.set(sourceId, list);
    }
    list.push({ toId: targetId, relation });
  };

  for (const edge of graph.edges) {
    const fromNode = nodeById.get(edge.fromId);
    const toNode = nodeById.get(edge.toId);
    if (!fromNode || !toNode) continue;

    if (edge.relation === "executes_on") {
      if (fromNode.kind === "executor" && toNode.kind !== "executor") {
        addNeighbor(edge.fromId, edge.toId, edge.relation);
      } else {
        addNeighbor(edge.toId, edge.fromId, edge.relation);
      }
      continue;
    }

    if (edge.relation === "uses_credential") {
      if (fromNode.kind === "credential" && toNode.kind !== "credential") {
        addNeighbor(edge.fromId, edge.toId, edge.relation);
      } else {
        addNeighbor(edge.toId, edge.fromId, edge.relation);
      }
      continue;
    }

    addNeighbor(edge.fromId, edge.toId, edge.relation);
  }

  for (const list of adj.values()) {
    list.sort((a, b) => {
      const cmpId = a.toId.localeCompare(b.toId);
      if (cmpId !== 0) return cmpId;
      return a.relation.localeCompare(b.relation);
    });
  }

  return adj;
}

/**
 * Extracts a concrete elementary cycle path starting and ending at `startId`
 * inside a strongly connected component using deterministic BFS.
 */
function findShortestCycleInScc(
  startId: string,
  sccSet: ReadonlySet<string>,
  outgoing: ReadonlyMap<string, DependencyGraphEdge[]>,
): { nodeIds: string[]; relations: DependencyEdgeRelation[] } {
  interface QueueItem {
    nodeId: string;
    path: string[];
    relations: DependencyEdgeRelation[];
  }

  const startEdges = (outgoing.get(startId) ?? []).filter((e) =>
    sccSet.has(e.toId),
  );
  const visited = new Set<string>();
  const queue: QueueItem[] = [];

  for (const edge of startEdges) {
    if (edge.toId === startId) {
      return {
        nodeIds: [startId, startId],
        relations: [edge.relation],
      };
    }
    if (!visited.has(edge.toId)) {
      visited.add(edge.toId);
      queue.push({
        nodeId: edge.toId,
        path: [startId, edge.toId],
        relations: [edge.relation],
      });
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    const nextEdges = (outgoing.get(current.nodeId) ?? []).filter((e) =>
      sccSet.has(e.toId),
    );

    for (const edge of nextEdges) {
      if (edge.toId === startId) {
        return {
          nodeIds: [...current.path, startId],
          relations: [...current.relations, edge.relation],
        };
      }
      if (!visited.has(edge.toId)) {
        visited.add(edge.toId);
        queue.push({
          nodeId: edge.toId,
          path: [...current.path, edge.toId],
          relations: [...current.relations, edge.relation],
        });
      }
    }
  }

  // Fallback (should not happen for valid SCC with size > 1)
  const fallbackIds = [...sccSet].sort();
  return {
    nodeIds: [...fallbackIds, fallbackIds[0]],
    relations: fallbackIds.map(() => "chains_to"),
  };
}

/**
 * Detects all cyclic dependency/trigger/topic loops via Tarjan's Strongly
 * Connected Components (SCC) algorithm (O(V + E)).
 *
 * Identifies:
 * - Every SCC containing > 1 node (2-node, 3-node, N-node, and overlapping loops)
 * - Every self-loop (`fromId === toId`), even when SCC size is 1
 *
 * Output is 100% deterministic regardless of input node/edge ordering.
 */
export function detectDependencyCycles(
  graph: DependencyGraph,
): DependencyCycleFinding[] {
  const nodeById = new Map<string, DependencyGraphNode>();
  const vertexSet = new Set<string>();

  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
    vertexSet.add(node.id);
  }

  const outgoing = new Map<string, DependencyGraphEdge[]>();
  const edgeDedup = new Set<string>();
  const selfLoopByNode = new Map<string, DependencyGraphEdge>();

  for (const edge of graph.edges) {
    if (!edge.fromId || !edge.toId) continue;
    vertexSet.add(edge.fromId);
    vertexSet.add(edge.toId);

    const key = `${edge.fromId}\0${edge.toId}\0${edge.relation}`;
    if (edgeDedup.has(key)) continue;
    edgeDedup.add(key);

    if (edge.fromId === edge.toId && !selfLoopByNode.has(edge.fromId)) {
      selfLoopByNode.set(edge.fromId, edge);
    }

    let list = outgoing.get(edge.fromId);
    if (!list) {
      list = [];
      outgoing.set(edge.fromId, list);
    }
    list.push(edge);
  }

  for (const list of outgoing.values()) {
    list.sort((a, b) => {
      const cmpTo = a.toId.localeCompare(b.toId);
      if (cmpTo !== 0) return cmpTo;
      return a.relation.localeCompare(b.relation);
    });
  }

  const sortedVertices = [...vertexSet].sort((a, b) => a.localeCompare(b));

  // Iterative Tarjan's SCC to eliminate stack overflow risk on deep graphs.
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];

  interface Frame {
    v: string;
    neighbors: string[];
    edgeIdx: number;
  }

  for (const root of sortedVertices) {
    if (indices.has(root)) continue;

    const callStack: Frame[] = [];
    const pushVertex = (v: string): void => {
      indices.set(v, nextIndex);
      lowlink.set(v, nextIndex);
      nextIndex += 1;
      tarjanStack.push(v);
      onStack.add(v);

      const seenNeighbors = new Set<string>();
      const neighbors: string[] = [];
      for (const edge of outgoing.get(v) ?? []) {
        if (!seenNeighbors.has(edge.toId)) {
          seenNeighbors.add(edge.toId);
          neighbors.push(edge.toId);
        }
      }
      callStack.push({ v, neighbors, edgeIdx: 0 });
    };

    pushVertex(root);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.edgeIdx < frame.neighbors.length) {
        const w = frame.neighbors[frame.edgeIdx];
        frame.edgeIdx += 1;

        if (!indices.has(w)) {
          pushVertex(w);
        } else if (onStack.has(w)) {
          const curLow = lowlink.get(frame.v)!;
          const wIdx = indices.get(w)!;
          if (wIdx < curLow) {
            lowlink.set(frame.v, wIdx);
          }
        }
      } else {
        callStack.pop();
        const vLow = lowlink.get(frame.v)!;
        const vIdx = indices.get(frame.v)!;

        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1];
          const parentLow = lowlink.get(parent.v)!;
          if (vLow < parentLow) {
            lowlink.set(parent.v, vLow);
          }
        }

        if (vLow === vIdx) {
          const component: string[] = [];
          while (tarjanStack.length > 0) {
            const w = tarjanStack.pop()!;
            onStack.delete(w);
            component.push(w);
            if (w === frame.v) break;
          }
          component.sort((a, b) => a.localeCompare(b));
          sccs.push(component);
        }
      }
    }
  }

  const rawFindings: Omit<DependencyCycleFinding, "cycleId">[] = [];

  for (const scc of sccs) {
    const sccSet = new Set(scc);
    if (scc.length > 1) {
      const startId = scc[0];
      const { nodeIds, relations } = findShortestCycleInScc(
        startId,
        sccSet,
        outgoing,
      );
      const nodeLabels = nodeIds.map((id) => nodeById.get(id)?.label ?? id);
      const hasActiveNode = scc.some((id) =>
        isActiveStatus(nodeById.get(id)?.status),
      );
      const hasTriggerOrTopic = scc.some((id) => {
        const kind = nodeById.get(id)?.kind;
        return kind === "trigger" || kind === "topic_sub";
      });
      const severity: "high" | "critical" =
        hasActiveNode || hasTriggerOrTopic ? "critical" : "high";

      rawFindings.push({
        nodeIds,
        nodeLabels,
        sccNodeIds: scc,
        length: Math.max(1, nodeIds.length - 1),
        isSelfLoop: false,
        relations,
        severity,
        summary: `Cyclic automation loop detected (${nodeLabels.join(" -> ")})`,
      });
    } else if (scc.length === 1) {
      const onlyId = scc[0];
      const selfEdge = selfLoopByNode.get(onlyId);
      if (selfEdge) {
        const label = nodeById.get(onlyId)?.label ?? onlyId;
        const severity: "high" | "critical" = isActiveStatus(
          nodeById.get(onlyId)?.status,
        )
          ? "critical"
          : "high";

        rawFindings.push({
          nodeIds: [onlyId, onlyId],
          nodeLabels: [label, label],
          sccNodeIds: [onlyId],
          length: 1,
          isSelfLoop: true,
          relations: [selfEdge.relation],
          severity,
          summary: `Self-triggering loop detected (${label} -> ${label})`,
        });
      }
    }
  }

  rawFindings.sort((a, b) => {
    const sevCmp = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevCmp !== 0) return sevCmp;
    if (b.sccNodeIds.length !== a.sccNodeIds.length) {
      return b.sccNodeIds.length - a.sccNodeIds.length;
    }
    return a.sccNodeIds[0].localeCompare(b.sccNodeIds[0]);
  });

  return rawFindings.map((finding, idx) => ({
    cycleId: `cycle-${idx + 1}`,
    ...finding,
  }));
}

/**
 * Detects disabled/orphan triggers, tasks pinned to offline or missing
 * executors, dangling upstream dependencies, unhealthy credentials in active
 * use, and Single-Point-of-Failure (SPOF) hubs with high downstream fan-out
 * (`>= spofThreshold`, default `3`).
 */
export function detectOrphansAndBottlenecks(
  graph: DependencyGraph,
  options: AnalyzeDependencyGraphOptions = {},
): OrphansAndBottlenecksResult {
  const spofThreshold = Math.max(
    1,
    Math.trunc(options.spofThreshold ?? DEFAULT_SPOF_FANOUT_THRESHOLD),
  );

  const nodeById = new Map<string, DependencyGraphNode>();
  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
  }

  const outgoingByNode = new Map<string, DependencyGraphEdge[]>();
  const incomingByNode = new Map<string, DependencyGraphEdge[]>();
  for (const edge of graph.edges) {
    let out = outgoingByNode.get(edge.fromId);
    if (!out) {
      out = [];
      outgoingByNode.set(edge.fromId, out);
    }
    out.push(edge);

    let inc = incomingByNode.get(edge.toId);
    if (!inc) {
      inc = [];
      incomingByNode.set(edge.toId, inc);
    }
    inc.push(edge);
  }

  const orphans: DependencyOrphanFinding[] = [];
  const orphanDedup = new Set<string>();

  const pushOrphan = (finding: DependencyOrphanFinding): void => {
    const key = `${finding.nodeId}\0${finding.reason}\0${finding.targetId ?? ""}`;
    if (orphanDedup.has(key)) return;
    orphanDedup.add(key);
    orphans.push(finding);
  };

  for (const node of graph.nodes) {
    const normStatus = normalizeStatus(node.status);
    const outEdges = outgoingByNode.get(node.id) ?? [];
    const inEdges = incomingByNode.get(node.id) ?? [];

    // 1. Trigger & Topic Subscription checks (disabled, missing target, inactive target)
    if (node.kind === "trigger" || node.kind === "topic_sub") {
      const isDisabled = normStatus === "disabled" || normStatus === "paused";
      if (isDisabled) {
        pushOrphan({
          nodeId: node.id,
          kind: node.kind,
          label: node.label,
          reason: "disabled_trigger",
          severity: "low",
          targetId: asString(node.meta?.targetId),
          targetLabel: null,
          detail: `${node.kind === "trigger" ? "Inbound trigger" : "Topic subscription"} "${node.label}" is currently ${normStatus} and will not dispatch events.`,
          recommendation:
            "Re-enable if still required, or archive/delete stale trigger definitions to reduce topology noise.",
        });
      }

      const triggerEdges = outEdges.filter(
        (e) => e.relation === "triggers" || e.relation === "invokes_sop",
      );

      for (const edge of triggerEdges) {
        const target = nodeById.get(edge.toId);
        if (!target) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "missing_target",
            severity: isDisabled ? "medium" : "high",
            targetId: edge.toId,
            targetLabel: null,
            detail: `${node.kind === "trigger" ? "Inbound trigger" : "Topic subscription"} "${node.label}" references missing target "${edge.toId}".`,
            recommendation:
              "Repoint the trigger to an active target or disable/remove the orphaned rule.",
          });
        } else if (!isDisabled && isInactiveStatus(target.status)) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "inactive_target",
            severity: "medium",
            targetId: target.id,
            targetLabel: target.label,
            detail: `Active ${node.kind === "trigger" ? "trigger" : "topic subscription"} "${node.label}" targets ${target.status} ${target.kind} "${target.label}".`,
            recommendation:
              "Resume the target automation or disable the upstream trigger to avoid silent delivery drops.",
          });
        }
      }

      // Check metadata-declared missing target (e.g., deleted task/employee not present in DB)
      const missingTargetId = asString(node.meta?.missingTargetId);
      if (missingTargetId) {
        pushOrphan({
          nodeId: node.id,
          kind: node.kind,
          label: node.label,
          reason: "missing_target",
          severity: isDisabled ? "medium" : "high",
          targetId: missingTargetId,
          targetLabel: null,
          detail: `${node.kind === "trigger" ? "Inbound trigger" : "Topic subscription"} "${node.label}" points to missing ${asString(node.meta?.targetKind) ?? "target"} "${missingTargetId}".`,
          recommendation:
            "Update the trigger target or delete the orphaned trigger to prevent failed dispatches.",
        });
      } else if (triggerEdges.length === 0 && !node.meta?.externalTargetValid) {
        const expectedTargetId = asString(node.meta?.targetId);
        if (expectedTargetId) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "missing_target",
            severity: isDisabled ? "medium" : "high",
            targetId: expectedTargetId,
            targetLabel: null,
            detail: `${node.kind === "trigger" ? "Inbound trigger" : "Topic subscription"} "${node.label}" has no resolvable target node for "${expectedTargetId}".`,
            recommendation:
              "Verify that the configured target still exists and is accessible in the current project scope.",
          });
        }
      }
    }

    // 2. Executor bindings (offline or missing executors)
    if (node.kind === "task" || node.kind === "orchestration") {
      const nodeIsActive = !isInactiveStatus(node.status);
      const execEdges = outEdges.filter((e) => e.relation === "executes_on");

      for (const edge of execEdges) {
        const execNode = nodeById.get(edge.toId);
        if (!execNode) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "missing_executor",
            severity: nodeIsActive ? "critical" : "medium",
            targetId: edge.toId,
            targetLabel: null,
            detail: `${node.kind} "${node.label}" is bound to missing executor "${edge.toId}".`,
            recommendation:
              "Unpin or reassign the task to an online executor or resilient executor group.",
          });
        } else if (normalizeStatus(execNode.status) === "offline") {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "offline_executor",
            severity: nodeIsActive ? "high" : "medium",
            targetId: execNode.id,
            targetLabel: execNode.label,
            detail: `${node.kind} "${node.label}" is bound to offline executor "${execNode.label}".`,
            recommendation:
              "Restore the executor node or switch the task to an online executor pool.",
          });
        }
      }

      const missingExecutorId = asString(node.meta?.missingExecutorId);
      if (missingExecutorId) {
        pushOrphan({
          nodeId: node.id,
          kind: node.kind,
          label: node.label,
          reason: "missing_executor",
          severity: nodeIsActive ? "critical" : "medium",
          targetId: missingExecutorId,
          targetLabel: null,
          detail: `${node.kind} "${node.label}" is pinned to deleted/missing executor "${missingExecutorId}".`,
          recommendation:
            "Clear the stale executor pin or bind the task to a healthy online executor.",
        });
      }

      // 3. Missing upstream task dependencies
      for (const edge of inEdges) {
        if (edge.relation === "chains_to" && !nodeById.has(edge.fromId)) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "missing_dependency",
            severity: nodeIsActive ? "high" : "low",
            targetId: edge.fromId,
            targetLabel: null,
            detail: `${node.kind} "${node.label}" depends on missing upstream node "${edge.fromId}".`,
            recommendation:
              "Remove the broken upstream dependency reference or restore the missing upstream task.",
          });
        }
      }

      for (const missingDepId of asStringArray(
        node.meta?.missingDependencyIds,
      )) {
        pushOrphan({
          nodeId: node.id,
          kind: node.kind,
          label: node.label,
          reason: "missing_dependency",
          severity: nodeIsActive ? "high" : "low",
          targetId: missingDepId,
          targetLabel: null,
          detail: `${node.kind} "${node.label}" declares upstream dependency "${missingDepId}" which no longer exists.`,
          recommendation:
            "Clean up the stale dependency entry so dependency gating does not stall downstream scheduling.",
        });
      }
    }

    // 4. Unhealthy or missing credential references
    if (!isInactiveStatus(node.status)) {
      const credEdges = outEdges.filter(
        (e) => e.relation === "uses_credential",
      );
      for (const edge of credEdges) {
        const credNode = nodeById.get(edge.toId);
        if (!credNode) {
          pushOrphan({
            nodeId: node.id,
            kind: node.kind,
            label: node.label,
            reason: "unhealthy_credential",
            severity: "high",
            targetId: edge.toId,
            targetLabel: null,
            detail: `Active ${node.kind} "${node.label}" references missing credential "${edge.toId}".`,
            recommendation:
              "Rebind this automation to a valid active credential before the next run.",
          });
        } else {
          const credStatus = normalizeStatus(credNode.status);
          if (UNHEALTHY_CREDENTIAL_STATUSES.has(credStatus)) {
            pushOrphan({
              nodeId: node.id,
              kind: node.kind,
              label: node.label,
              reason: "unhealthy_credential",
              severity: credStatus === "refresh_failed" ? "high" : "critical",
              targetId: credNode.id,
              targetLabel: credNode.label,
              detail: `Active ${node.kind} "${node.label}" relies on ${credStatus} credential "${credNode.label}".`,
              recommendation:
                "Rotate or replace the unhealthy credential and verify downstream authorization grants.",
            });
          }
        }
      }
    }
  }

  orphans.sort((a, b) => {
    const sevCmp = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sevCmp !== 0) return sevCmp;
    const reasonCmp = a.reason.localeCompare(b.reason);
    if (reasonCmp !== 0) return reasonCmp;
    return a.nodeId.localeCompare(b.nodeId);
  });

  // 5. SPOF / High Fan-Out Bottleneck Detection
  const impactAdj = buildImpactAdjacency(graph, nodeById);
  const spofs: DependencySpofFinding[] = [];

  for (const node of graph.nodes) {
    const directNeighbors = impactAdj.get(node.id) ?? [];
    const directAutomationSet = new Set<string>();
    for (const neighbor of directNeighbors) {
      const target = nodeById.get(neighbor.toId);
      if (target && AUTOMATION_NODE_KINDS.has(target.kind)) {
        directAutomationSet.add(target.id);
      }
    }

    // BFS to compute all reachable downstream automation nodes
    const visited = new Set<string>([node.id]);
    const reachableAutomation = new Set<string>();
    const queue: string[] = [node.id];
    let head = 0;

    while (head < queue.length) {
      const cur = queue[head++];
      for (const neighbor of impactAdj.get(cur) ?? []) {
        if (visited.has(neighbor.toId)) continue;
        visited.add(neighbor.toId);
        const target = nodeById.get(neighbor.toId);
        if (target && AUTOMATION_NODE_KINDS.has(target.kind)) {
          reachableAutomation.add(target.id);
        }
        queue.push(neighbor.toId);
      }
    }

    const directFanOut = directAutomationSet.size;
    const transitiveDownstreamCount = reachableAutomation.size;

    const qualifiesAsSpof = INFRA_AND_ENTRY_SPOF_KINDS.has(node.kind)
      ? transitiveDownstreamCount >= spofThreshold
      : directFanOut >= spofThreshold;

    if (!qualifiesAsSpof) continue;

    const normStatus = normalizeStatus(node.status);
    const isDegradedNode =
      normStatus === "offline" ||
      UNHEALTHY_CREDENTIAL_STATUSES.has(normStatus) ||
      normStatus === "disabled";

    const severity: "medium" | "high" | "critical" =
      transitiveDownstreamCount >= 8 ||
      directFanOut >= 6 ||
      (isDegradedNode && transitiveDownstreamCount >= spofThreshold)
        ? "critical"
        : transitiveDownstreamCount >= 5 || directFanOut >= 4
          ? "high"
          : "medium";

    const downstreamNodeIds = [...reachableAutomation].sort((a, b) =>
      a.localeCompare(b),
    );

    spofs.push({
      nodeId: node.id,
      kind: node.kind,
      label: node.label,
      status: node.status,
      directFanOut,
      transitiveDownstreamCount,
      downstreamNodeIds,
      severity,
      reason: buildSpofReason(node, directFanOut, transitiveDownstreamCount),
      recommendation: buildSpofRecommendation(node),
    });
  }

  spofs.sort((a, b) => {
    if (b.transitiveDownstreamCount !== a.transitiveDownstreamCount) {
      return b.transitiveDownstreamCount - a.transitiveDownstreamCount;
    }
    if (b.directFanOut !== a.directFanOut) {
      return b.directFanOut - a.directFanOut;
    }
    return a.nodeId.localeCompare(b.nodeId);
  });

  return { orphans, spofs };
}

function buildSpofReason(
  node: DependencyGraphNode,
  directFanOut: number,
  transitiveDownstreamCount: number,
): string {
  const kindLabel =
    node.kind === "executor"
      ? "Executor"
      : node.kind === "credential"
        ? "Credential"
        : node.kind === "trigger"
          ? "Inbound trigger"
          : node.kind === "topic_sub"
            ? "Topic subscription"
            : node.kind === "orchestration"
              ? "Orchestration graph"
              : "Automation node";

  if (transitiveDownstreamCount > directFanOut) {
    return `${kindLabel} "${node.label}" impacts ${directFanOut} direct and ${transitiveDownstreamCount} total downstream automation nodes.`;
  }
  return `${kindLabel} "${node.label}" concentrates fan-out across ${directFanOut} downstream automation nodes.`;
}

function buildSpofRecommendation(node: DependencyGraphNode): string {
  switch (node.kind) {
    case "executor":
      return "Add standby online executors in the same executor group and replace hard executor pins with group-based routing.";
    case "credential":
      return "Split high-blast-radius credentials into least-privilege per-workflow credentials and establish an overlap rotation window.";
    case "trigger":
    case "topic_sub":
      return "Decouple critical downstream workflows with explicit circuit breakers, deduplication keys, or dedicated queues.";
    case "orchestration":
      return "Decompose the hub orchestration into modular sub-workflows with independent retry and fallback branches.";
    default:
      return "Introduce isolation boundaries and fallback triggers so a single failure does not stall downstream chains.";
  }
}

/**
 * Resolves a target node by exact `node.id` first, falling back to a unique
 * `node.meta.entityId` match (convenient when callers pass a raw entity UUID).
 */
export function resolveTargetNode(
  graph: DependencyGraph,
  targetNodeId: string,
): DependencyGraphNode | null {
  const trimmed = targetNodeId.trim();
  if (!trimmed) return null;

  const exact = graph.nodes.find((n) => n.id === trimmed);
  if (exact) return exact;

  const byEntityId = graph.nodes.filter(
    (n) => asString(n.meta?.entityId) === trimmed,
  );
  if (byEntityId.length === 1) {
    return byEntityId[0];
  }
  return null;
}

/**
 * Simulates cascading downstream blast radius from `targetNodeId` up to
 * `maxDepth` hops (default 6, clamped 1..12) using deterministic BFS.
 *
 * Returns `null` when `targetNodeId` does not exist in `graph`.
 */
export function simulateNodeBlastRadius(
  graph: DependencyGraph,
  targetNodeId: string,
  maxDepth: number = DEFAULT_BLAST_RADIUS_MAX_DEPTH,
  options: SimulateBlastRadiusOptions = {},
): BlastRadiusSimulationResult | null {
  const targetNode = resolveTargetNode(graph, targetNodeId);
  if (!targetNode) return null;

  const clampedMaxDepth = Math.min(
    MAX_BLAST_RADIUS_MAX_DEPTH,
    Math.max(
      MIN_BLAST_RADIUS_MAX_DEPTH,
      Number.isFinite(maxDepth)
        ? Math.trunc(maxDepth)
        : DEFAULT_BLAST_RADIUS_MAX_DEPTH,
    ),
  );

  const nodeById = new Map<string, DependencyGraphNode>();
  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
  }

  const impactAdj = buildImpactAdjacency(graph, nodeById);

  interface BfsEntry {
    nodeId: string;
    depth: number;
    parentId: string | null;
    viaRelation: DependencyEdgeRelation | null;
    path: string[];
  }

  const visited = new Map<string, BfsEntry>();
  visited.set(targetNode.id, {
    nodeId: targetNode.id,
    depth: 0,
    parentId: null,
    viaRelation: null,
    path: [targetNode.id],
  });

  const childrenMap = new Map<string, string[]>();
  const queue: BfsEntry[] = [visited.get(targetNode.id)!];
  let head = 0;
  let reachedDepth = 0;
  let truncatedByMaxDepth = false;

  while (head < queue.length) {
    const current = queue[head++];
    const neighbors = impactAdj.get(current.nodeId) ?? [];

    for (const neighbor of neighbors) {
      if (visited.has(neighbor.toId)) continue;

      if (current.depth >= clampedMaxDepth) {
        truncatedByMaxDepth = true;
        continue;
      }

      const nextDepth = current.depth + 1;
      if (nextDepth > reachedDepth) {
        reachedDepth = nextDepth;
      }

      const entry: BfsEntry = {
        nodeId: neighbor.toId,
        depth: nextDepth,
        parentId: current.nodeId,
        viaRelation: neighbor.relation,
        path: [...current.path, neighbor.toId],
      };

      visited.set(neighbor.toId, entry);
      let childList = childrenMap.get(current.nodeId);
      if (!childList) {
        childList = [];
        childrenMap.set(current.nodeId, childList);
      }
      childList.push(neighbor.toId);
      queue.push(entry);
    }
  }

  const impactedCountByKind = createEmptyKindCounts();
  const impactedNodes: BlastRadiusImpactedNode[] = [];

  for (const entry of visited.values()) {
    if (entry.depth === 0 || !entry.viaRelation) continue;
    const node = nodeById.get(entry.nodeId);
    if (!node) continue;

    impactedCountByKind[node.kind] += 1;
    impactedNodes.push({
      nodeId: node.id,
      kind: node.kind,
      label: node.label,
      status: node.status,
      depth: entry.depth,
      impactType: entry.depth === 1 ? "direct" : "transitive",
      viaRelation: entry.viaRelation,
      path: entry.path,
      projectId: node.projectId ?? null,
    });
  }

  impactedNodes.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    const kindCmp = a.kind.localeCompare(b.kind);
    if (kindCmp !== 0) return kindCmp;
    return a.nodeId.localeCompare(b.nodeId);
  });

  const directImpacted = impactedNodes.filter((n) => n.depth === 1);
  const transitiveImpacted = impactedNodes.filter((n) => n.depth >= 2);
  const activeImpactedCount = impactedNodes.filter(
    (n) => !isInactiveStatus(n.status),
  ).length;

  const severity = computeBlastRadiusSeverity({
    targetNode,
    totalImpactedCount: impactedNodes.length,
    directImpactedCount: directImpacted.length,
    activeImpactedCount,
    reachedDepth,
    impactedCountByKind,
  });

  const buildTree = (nodeId: string): BlastRadiusTreeNode => {
    const node = nodeById.get(nodeId)!;
    const entry = visited.get(nodeId)!;
    const childIds = [...(childrenMap.get(nodeId) ?? [])].sort((a, b) => {
      const nodeA = nodeById.get(a)!;
      const nodeB = nodeById.get(b)!;
      const kindCmp = nodeA.kind.localeCompare(nodeB.kind);
      if (kindCmp !== 0) return kindCmp;
      return a.localeCompare(b);
    });
    return {
      nodeId: node.id,
      kind: node.kind,
      label: node.label,
      status: node.status,
      depth: entry.depth,
      viaRelation: entry.viaRelation,
      children: childIds.map(buildTree),
    };
  };

  const degradedSources = [...new Set(options.degradedSources ?? [])].sort();

  const mitigationChecklist = buildBlastRadiusMitigationChecklist({
    targetNode,
    severity,
    directImpacted,
    transitiveImpacted,
    impactedCountByKind,
    truncatedByMaxDepth,
    maxDepth: clampedMaxDepth,
    degradedSources,
  });

  return {
    targetNode,
    maxDepth: clampedMaxDepth,
    reachedDepth,
    truncatedByMaxDepth,
    severity,
    totalImpactedCount: impactedNodes.length,
    directImpactedCount: directImpacted.length,
    transitiveImpactedCount: transitiveImpacted.length,
    impactedCountByKind,
    directImpacted,
    transitiveImpacted,
    impactedNodes,
    impactTree: buildTree(targetNode.id),
    mitigationChecklist,
    degradedSources,
    simulatedAt: (options.now ?? new Date()).toISOString(),
  };
}

function computeBlastRadiusSeverity(params: {
  targetNode: DependencyGraphNode;
  totalImpactedCount: number;
  directImpactedCount: number;
  activeImpactedCount: number;
  reachedDepth: number;
  impactedCountByKind: Record<DependencyNodeKind, number>;
}): BlastRadiusSeverity {
  const {
    targetNode,
    totalImpactedCount,
    directImpactedCount,
    activeImpactedCount,
    reachedDepth,
    impactedCountByKind,
  } = params;

  if (totalImpactedCount === 0) {
    return "low";
  }

  const isInfraTarget =
    targetNode.kind === "executor" || targetNode.kind === "credential";

  if (
    totalImpactedCount >= 8 ||
    directImpactedCount >= 5 ||
    (isInfraTarget && activeImpactedCount >= 4) ||
    (impactedCountByKind.orchestration >= 2 && totalImpactedCount >= 4)
  ) {
    return "critical";
  }

  if (
    totalImpactedCount >= 4 ||
    directImpactedCount >= 3 ||
    reachedDepth >= 3
  ) {
    return "high";
  }

  return "medium";
}

function buildBlastRadiusMitigationChecklist(params: {
  targetNode: DependencyGraphNode;
  severity: BlastRadiusSeverity;
  directImpacted: BlastRadiusImpactedNode[];
  transitiveImpacted: BlastRadiusImpactedNode[];
  impactedCountByKind: Record<DependencyNodeKind, number>;
  truncatedByMaxDepth: boolean;
  maxDepth: number;
  degradedSources: string[];
}): BlastRadiusMitigationStep[] {
  const {
    targetNode,
    severity,
    directImpacted,
    transitiveImpacted,
    impactedCountByKind,
    truncatedByMaxDepth,
    maxDepth,
    degradedSources,
  } = params;

  const steps: Omit<BlastRadiusMitigationStep, "order">[] = [];
  const allImpacted = [...directImpacted, ...transitiveImpacted];

  if (allImpacted.length === 0) {
    steps.push({
      priority: "p2",
      action: "Proceed with standard verification",
      detail: `No downstream dependents were detected for ${targetNode.kind} "${targetNode.label}". Confirm manual/external callers before making destructive changes.`,
      affectedNodeIds: [],
    });
  } else {
    if (targetNode.kind === "executor") {
      steps.push({
        priority: "p0",
        action: "Drain and fail over pinned workloads",
        detail: `Migrate or unpin ${directImpacted.length} directly bound automation node(s) from executor "${targetNode.label}" onto healthy online peers before maintenance or shutdown.`,
        affectedNodeIds: directImpacted.map((n) => n.nodeId),
      });
    } else if (targetNode.kind === "credential") {
      steps.push({
        priority: "p0",
        action: "Establish dual-valid credential rotation window",
        detail: `Ensure upstream provider overlap before rotating or revoking credential "${targetNode.label}", which directly backs ${directImpacted.length} automation node(s).`,
        affectedNodeIds: directImpacted.map((n) => n.nodeId),
      });
    } else if (
      targetNode.kind === "trigger" ||
      targetNode.kind === "topic_sub"
    ) {
      steps.push({
        priority: "p0",
        action: "Pause ingress and record replay checkpoint",
        detail: `Snapshot event offsets or disable "${targetNode.label}" during maintenance so ${directImpacted.length} directly triggered node(s) do not miss or duplicate deliveries.`,
        affectedNodeIds: directImpacted.map((n) => n.nodeId),
      });
    } else if (severity === "critical" || severity === "high") {
      steps.push({
        priority: "p0",
        action: "Schedule maintenance window and notify downstream owners",
        detail: `Changes to ${targetNode.kind} "${targetNode.label}" cascade across ${allImpacted.length} downstream node(s); coordinate a maintenance window first.`,
        affectedNodeIds: directImpacted.map((n) => n.nodeId),
      });
    }

    if (impactedCountByKind.task > 0) {
      const taskIds = allImpacted
        .filter((n) => n.kind === "task")
        .map((n) => n.nodeId);
      steps.push({
        priority: severity === "critical" ? "p0" : "p1",
        action: "Verify dependent task schedules and failure-edge behavior",
        detail: `Review ${taskIds.length} impacted task(s) for runOnUpstreamFailure and misfire policies so intermediate failures do not trigger unintended compensation runs.`,
        affectedNodeIds: taskIds,
      });
    }

    if (impactedCountByKind.orchestration > 0) {
      const orchIds = allImpacted
        .filter((n) => n.kind === "orchestration")
        .map((n) => n.nodeId);
      steps.push({
        priority: "p1",
        action: "Check in-flight orchestration runs",
        detail: `Inspect ${orchIds.length} impacted orchestration graph(s) for active runs and pause new dispatches until "${targetNode.label}" stabilizes.`,
        affectedNodeIds: orchIds,
      });
    }

    if (transitiveImpacted.length > 0) {
      steps.push({
        priority: "p1",
        action: "Validate multi-hop cascading recovery order",
        detail: `${transitiveImpacted.length} transitive downstream node(s) sit 2+ hops away; verify recovery in topological depth order after restoring "${targetNode.label}".`,
        affectedNodeIds: transitiveImpacted.map((n) => n.nodeId),
      });
    }

    if (impactedCountByKind.briefing > 0) {
      const briefingIds = allImpacted
        .filter((n) => n.kind === "briefing")
        .map((n) => n.nodeId);
      steps.push({
        priority: "p2",
        action: "Suppress noisy anomaly briefings during maintenance",
        detail: `${briefingIds.length} briefing schedule(s) may emit transient alerts while "${targetNode.label}" is undergoing change.`,
        affectedNodeIds: briefingIds,
      });
    }
  }

  if (truncatedByMaxDepth) {
    steps.push({
      priority: "p1",
      action: "Re-run simulation with higher maxDepth",
      detail: `Traversal reached the maxDepth=${maxDepth} cutoff with additional downstream edges remaining; re-run with a larger maxDepth for full blast-radius coverage.`,
      affectedNodeIds: [],
    });
  }

  if (degradedSources.length > 0) {
    steps.push({
      priority: "p2",
      action: "Account for degraded topology sources",
      detail: `Partial visibility: sources [${degradedSources.join(", ")}] were unavailable during graph construction; manually verify bindings in those subsystems.`,
      affectedNodeIds: [],
    });
  }

  const priorityRank: Record<"p0" | "p1" | "p2", number> = {
    p0: 0,
    p1: 1,
    p2: 2,
  };
  steps.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);

  return steps.map((step, index) => ({
    order: index + 1,
    ...step,
  }));
}

/**
 * Computes summary topology statistics and a deterministic 0..100 health score.
 */
export function computeDependencyGraphStats(
  graph: DependencyGraph,
  cycles: readonly DependencyCycleFinding[],
  orphans: readonly DependencyOrphanFinding[],
  spofs: readonly DependencySpofFinding[],
): DependencyGraphStats {
  const nodeCountByKind = createEmptyKindCounts();
  for (const node of graph.nodes) {
    if (node.kind in nodeCountByKind) {
      nodeCountByKind[node.kind] += 1;
    }
  }

  const edgeCountByRelation = createEmptyRelationCounts();
  for (const edge of graph.edges) {
    if (edge.relation in edgeCountByRelation) {
      edgeCountByRelation[edge.relation] += 1;
    }
  }

  let penalty = 0;
  for (const cycle of cycles) {
    penalty += cycle.severity === "critical" ? 25 : 15;
  }
  for (const orphan of orphans) {
    penalty +=
      orphan.severity === "critical"
        ? 15
        : orphan.severity === "high"
          ? 10
          : orphan.severity === "medium"
            ? 5
            : 2;
  }
  for (const spof of spofs) {
    penalty +=
      spof.severity === "critical" ? 12 : spof.severity === "high" ? 8 : 4;
  }

  return {
    totalNodes: graph.nodes.length,
    totalEdges: graph.edges.length,
    nodeCountByKind,
    edgeCountByRelation,
    cycleCount: cycles.length,
    orphanCount: orphans.length,
    spofCount: spofs.length,
    healthScore: Math.max(0, Math.min(100, 100 - penalty)),
  };
}

/**
 * Convenience aggregator running cycle detection, orphan/SPOF analysis, and
 * topology stats computation over a `DependencyGraph`.
 */
export function analyzeDependencyGraph(
  graph: DependencyGraph,
  options: AnalyzeDependencyGraphOptions = {},
): {
  cycles: DependencyCycleFinding[];
  orphans: DependencyOrphanFinding[];
  spofs: DependencySpofFinding[];
  stats: DependencyGraphStats;
} {
  const cycles = detectDependencyCycles(graph);
  const { orphans, spofs } = detectOrphansAndBottlenecks(graph, options);
  const stats = computeDependencyGraphStats(graph, cycles, orphans, spofs);
  return { cycles, orphans, spofs, stats };
}
