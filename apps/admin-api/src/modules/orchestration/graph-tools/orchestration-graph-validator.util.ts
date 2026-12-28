import { validateInputMapping } from "../dispatch/edge-handoff-mapper.util";
import {
  validateEdgeTriggerOn,
  validateReplanPolicy,
} from "../dispatch/orchestration-replan.util";
import type { OrchestrationEdge } from "../entities/orchestration-edge.entity";
import type { OrchestrationGraph } from "../entities/orchestration-graph.entity";
import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type OrchestrationNode,
} from "../entities/orchestration-node.entity";
import { isObject } from "../join/orchestration-shared.util";
import { validateMergeModeConfig } from "../transport/merge-decision-modes.util";
import type {
  GraphValidationIssueDto,
  OrchestrationGraphExportDto,
  ValidateGraphEdgeDto,
  ValidateGraphNodeDto,
  ValidateOrchestrationGraphDto,
  ValidateOrchestrationGraphResultDto,
} from "./orchestration-graph-tools.dto";

/**
 * MA-F2 · 编排图干跑校验与 GitOps 声明式导出纯函数。
 *
 * 与运行面保持单一事实源：
 * - 节点类型闭集来自 `ORCHESTRATION_NODE_TYPES`；
 * - join 策略闭集来自 `JOIN_POLICIES`（仅 `employee_node` / `merge_decision`）；
 * - 映射表达式校验复用 `validateInputMapping`；
 * - 无环校验采用 Kahn 拓扑排序并同步产出 `rootNodeKeys` 与 `topologicalOrder`。
 */

export const GRAPH_EXPORT_SCHEMA_VERSION = "1.0";

const NODE_TYPE_SET = new Set<string>(ORCHESTRATION_NODE_TYPES);
const JOIN_POLICY_SET = new Set<string>(JOIN_POLICIES);
const JOINABLE_NODE_TYPES = new Set<string>([
  "employee_node",
  "merge_decision",
]);

interface ResolvedNodeIndex {
  keys: string[];
  keySet: Set<string>;
  idToKey: Map<string, string>;
}

interface NormalizedEdgeLink {
  fromKey: string;
  toKey: string;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function validateGraphHeader(
  dto: ValidateOrchestrationGraphDto,
  errors: GraphValidationIssueDto[],
): void {
  if (dto.spec !== undefined && dto.spec !== null && !isObject(dto.spec)) {
    errors.push({
      code: "INVALID_GRAPH_SPEC",
      path: "spec",
      message: "图 spec 必须是 JSON 对象",
    });
  } else if (isObject(dto.spec) && dto.spec.replanPolicy !== undefined) {
    errors.push(
      ...validateReplanPolicy(dto.spec.replanPolicy, "spec.replanPolicy"),
    );
  }
  const topLevelReplan = isObject(dto)
    ? (dto as unknown as Record<string, unknown>).replanPolicy
    : undefined;
  if (topLevelReplan !== undefined) {
    errors.push(...validateReplanPolicy(topLevelReplan, "replanPolicy"));
  }
  if (
    dto.inputSchema !== undefined &&
    dto.inputSchema !== null &&
    !isObject(dto.inputSchema)
  ) {
    errors.push({
      code: "INVALID_INPUT_SCHEMA",
      path: "inputSchema",
      message: "图 inputSchema 必须是 JSON 对象",
    });
  }
}

function validateNodes(
  nodes: readonly ValidateGraphNodeDto[],
  errors: GraphValidationIssueDto[],
): ResolvedNodeIndex {
  const keys: string[] = [];
  const keySet = new Set<string>();
  const idToKey = new Map<string, string>();

  if (nodes.length === 0) {
    errors.push({
      code: "EMPTY_GRAPH",
      path: "nodes",
      message: "编排图至少需要定义一个节点",
    });
    return { keys, keySet, idToKey };
  }

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const base = `nodes[${i}]`;
    const nodeKey = asText(node?.nodeKey);
    if (!nodeKey || nodeKey.length > 64) {
      errors.push({
        code: "INVALID_NODE_KEY",
        path: `${base}.nodeKey`,
        message: "nodeKey 必须是非空字符串且长度不超过 64",
      });
    } else if (keySet.has(nodeKey)) {
      errors.push({
        code: "DUPLICATE_NODE_KEY",
        path: `${base}.nodeKey`,
        message: `重复的节点键 "${nodeKey}"`,
      });
    } else {
      keySet.add(nodeKey);
      keys.push(nodeKey);
      const nodeId = asText(node?.id);
      if (nodeId) idToKey.set(nodeId, nodeKey);
    }

    const nodeType = asText(node?.nodeType);
    if (!NODE_TYPE_SET.has(nodeType)) {
      errors.push({
        code: "INVALID_NODE_TYPE",
        path: `${base}.nodeType`,
        message: `非法节点类型 "${nodeType}"，允许值：${ORCHESTRATION_NODE_TYPES.join(", ")}`,
      });
    }

    validateNodeFields(node, nodeType, base, errors);
  }

  return { keys, keySet, idToKey };
}

function validateNodeFields(
  node: ValidateGraphNodeDto,
  nodeType: string,
  base: string,
  errors: GraphValidationIssueDto[],
): void {
  if (
    node?.joinPolicy !== undefined &&
    node.joinPolicy !== null &&
    node.joinPolicy !== ""
  ) {
    const policy = asText(node.joinPolicy);
    if (!JOIN_POLICY_SET.has(policy)) {
      errors.push({
        code: "INVALID_JOIN_POLICY",
        path: `${base}.joinPolicy`,
        message: `非法汇合策略 "${policy}"，允许值：${JOIN_POLICIES.join(", ")}`,
      });
    } else if (!JOINABLE_NODE_TYPES.has(nodeType)) {
      errors.push({
        code: "INVALID_JOIN_POLICY",
        path: `${base}.joinPolicy`,
        message: `节点类型 "${nodeType}" 不支持设置 joinPolicy`,
      });
    }
  }

  if (
    node?.config !== undefined &&
    node.config !== null &&
    !isObject(node.config)
  ) {
    errors.push({
      code: "INVALID_NODE_CONFIG",
      path: `${base}.config`,
      message: "节点 config 必须是 JSON 对象",
    });
  } else if (isObject(node?.config)) {
    errors.push(...validateMergeModeConfig(nodeType, node.config, base));
  }

  if (node?.slaMs !== undefined && node.slaMs !== null) {
    if (
      typeof node.slaMs !== "number" ||
      !Number.isInteger(node.slaMs) ||
      node.slaMs <= 0
    ) {
      errors.push({
        code: "INVALID_NODE_SLA",
        path: `${base}.slaMs`,
        message: "slaMs 必须是正整数（毫秒）",
      });
    }
  }

  if (node?.maxAttempts !== undefined && node.maxAttempts !== null) {
    if (
      typeof node.maxAttempts !== "number" ||
      !Number.isInteger(node.maxAttempts) ||
      node.maxAttempts < 1 ||
      node.maxAttempts > 5
    ) {
      errors.push({
        code: "INVALID_MAX_ATTEMPTS",
        path: `${base}.maxAttempts`,
        message: "maxAttempts 必须是 1..5 的整数",
      });
    }
  }
}

function resolveEndpointKey(
  rawKey: unknown,
  rawId: unknown,
  index: ResolvedNodeIndex,
): string | null {
  const key = asText(rawKey);
  if (key) return index.keySet.has(key) ? key : null;
  const id = asText(rawId);
  if (!id) return null;
  if (index.idToKey.has(id)) return index.idToKey.get(id) ?? null;
  return index.keySet.has(id) ? id : null;
}

function validateEdges(
  edges: readonly ValidateGraphEdgeDto[],
  index: ResolvedNodeIndex,
  errors: GraphValidationIssueDto[],
): NormalizedEdgeLink[] {
  const seen = new Set<string>();
  const validLinks: NormalizedEdgeLink[] = [];

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    const base = `edges[${i}]`;
    const fromKey = resolveEndpointKey(
      edge?.fromNodeKey,
      edge?.fromNodeId,
      index,
    );
    const toKey = resolveEndpointKey(edge?.toNodeKey, edge?.toNodeId, index);

    if (!fromKey) {
      errors.push({
        code: "DANGLING_EDGE_REFERENCE",
        path: `${base}.fromNodeKey`,
        message: `出边起点不存在：${asText(edge?.fromNodeKey) || asText(edge?.fromNodeId) || "<empty>"}`,
      });
    }
    if (!toKey) {
      errors.push({
        code: "DANGLING_EDGE_REFERENCE",
        path: `${base}.toNodeKey`,
        message: `出边终点不存在：${asText(edge?.toNodeKey) || asText(edge?.toNodeId) || "<empty>"}`,
      });
    }

    if (
      edge?.condition !== undefined &&
      edge.condition !== null &&
      !isObject(edge.condition)
    ) {
      errors.push({
        code: "INVALID_EDGE_CONDITION",
        path: `${base}.condition`,
        message: "边 condition 必须是 JSON 对象",
      });
    } else if (isObject(edge?.condition)) {
      errors.push(
        ...validateEdgeTriggerOn(edge.condition, `${base}.condition`),
      );
    }

    for (const issue of validateInputMapping(edge?.inputMapping)) {
      errors.push({
        code: "INVALID_INPUT_MAPPING",
        path: issue.field
          ? `${base}.inputMapping.${issue.field}`
          : `${base}.inputMapping`,
        message: `${issue.reason}（expression="${issue.expression}"）`,
      });
    }

    if (!fromKey || !toKey) continue;
    if (fromKey === toKey) {
      errors.push({
        code: "SELF_LOOP_EDGE",
        path: base,
        message: `编排边不允许自环（"${fromKey}" -> "${toKey}"）`,
      });
      continue;
    }

    const branchKey = asText(edge?.branchKey);
    const edgeIdentity = `${fromKey}\0${toKey}\0${branchKey}`;
    if (seen.has(edgeIdentity)) {
      errors.push({
        code: "DUPLICATE_EDGE",
        path: base,
        message: `重复边定义（"${fromKey}" -> "${toKey}", branchKey="${branchKey}"）`,
      });
      continue;
    }
    seen.add(edgeIdentity);
    validLinks.push({ fromKey, toKey });
  }

  return validLinks;
}

function analyzeTopology(
  nodeKeys: readonly string[],
  links: readonly NormalizedEdgeLink[],
): {
  rootNodeKeys: string[];
  topologicalOrder: string[];
  hasCycle: boolean;
  cycleNodes: string[];
} {
  const indegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const key of nodeKeys) {
    indegree.set(key, 0);
    adjacency.set(key, []);
  }
  for (const link of links) {
    adjacency.get(link.fromKey)?.push(link.toKey);
    indegree.set(link.toKey, (indegree.get(link.toKey) ?? 0) + 1);
  }

  const rootNodeKeys = nodeKeys.filter((key) => (indegree.get(key) ?? 0) === 0);
  const queue = [...rootNodeKeys];
  const topologicalOrder: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift() as string;
    topologicalOrder.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  const hasCycle = topologicalOrder.length < nodeKeys.length;
  const cycleNodes = hasCycle
    ? nodeKeys.filter((key) => (indegree.get(key) ?? 0) > 0)
    : [];

  return {
    rootNodeKeys,
    topologicalOrder: hasCycle ? [] : topologicalOrder,
    hasCycle,
    cycleNodes,
  };
}

/**
 * 只读干跑校验编排图草稿：节点类型、引用完整性、环检测、拓扑序与映射表达式合法性。
 */
export function validateOrchestrationGraphDraft(
  dto: ValidateOrchestrationGraphDto,
): ValidateOrchestrationGraphResultDto {
  const errors: GraphValidationIssueDto[] = [];
  const warnings: GraphValidationIssueDto[] = [];
  const nodes = Array.isArray(dto?.nodes) ? dto.nodes : [];
  const edges = Array.isArray(dto?.edges) ? dto.edges : [];

  validateGraphHeader(dto, errors);
  const nodeIndex = validateNodes(nodes, errors);
  const validLinks = validateEdges(edges, nodeIndex, errors);
  const topology = analyzeTopology(nodeIndex.keys, validLinks);

  if (topology.hasCycle) {
    errors.push({
      code: "GRAPH_CYCLE_DETECTED",
      path: "edges",
      message: `编排图存在有向环，涉及节点：${topology.cycleNodes.join(", ")}`,
    });
  }
  if (!topology.hasCycle && topology.rootNodeKeys.length > 1) {
    warnings.push({
      code: "MULTIPLE_ROOT_NODES",
      path: "nodes",
      message: `检测到 ${topology.rootNodeKeys.length} 个入度为 0 的根节点（${topology.rootNodeKeys.join(", ")}），startRun 仅自动启动首个根节点`,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    summary: {
      nodeCount: nodeIndex.keys.length,
      edgeCount: edges.length,
      rootNodeKeys: topology.rootNodeKeys,
      topologicalOrder: topology.topologicalOrder,
      hasCycle: topology.hasCycle,
    },
  };
}

/**
 * 将持久化编排图实体投影为声明式 GitOps JSON（使用 nodeKey 引用边，零环境 UUID 耦合）。
 */
export function buildGraphExportDocument(
  graph: OrchestrationGraph,
  nodes: readonly OrchestrationNode[],
  edges: readonly OrchestrationEdge[],
  exportedAt: Date = new Date(),
): OrchestrationGraphExportDto {
  const sortedNodes = [...nodes].sort((a, b) =>
    String(a.nodeKey).localeCompare(String(b.nodeKey)),
  );
  const keyByNodeId = new Map(sortedNodes.map((n) => [n.id, n.nodeKey]));

  const exportedEdges = edges
    .map((edge) => ({
      fromNodeKey: keyByNodeId.get(edge.fromNodeId) ?? edge.fromNodeId,
      toNodeKey: keyByNodeId.get(edge.toNodeId) ?? edge.toNodeId,
      branchKey: edge.branchKey ?? null,
      condition: isObject(edge.condition) ? edge.condition : {},
      inputMapping: isObject(edge.inputMapping) ? edge.inputMapping : {},
    }))
    .sort((a, b) => {
      const fromCmp = a.fromNodeKey.localeCompare(b.fromNodeKey);
      if (fromCmp !== 0) return fromCmp;
      const toCmp = a.toNodeKey.localeCompare(b.toNodeKey);
      if (toCmp !== 0) return toCmp;
      return (a.branchKey ?? "").localeCompare(b.branchKey ?? "");
    });

  return {
    schemaVersion: GRAPH_EXPORT_SCHEMA_VERSION,
    exportedAt: exportedAt.toISOString(),
    graph: {
      id: graph.id,
      name: graph.name,
      version: graph.version,
      ownerEmployeeId: graph.ownerEmployeeId,
      status: graph.status,
      dedupeKey: graph.dedupeKey,
      spec: isObject(graph.spec) ? graph.spec : {},
      inputSchema: isObject(graph.inputSchema) ? graph.inputSchema : {},
    },
    nodes: sortedNodes.map((node) => ({
      nodeKey: node.nodeKey,
      nodeType: node.nodeType,
      joinPolicy: node.joinPolicy ?? null,
      config: isObject(node.config) ? node.config : {},
      slaMs: node.slaMs ?? null,
      maxAttempts: node.maxAttempts,
    })),
    edges: exportedEdges,
  };
}
