import {
  JOIN_POLICIES,
  ORCHESTRATION_NODE_TYPES,
  type JoinPolicy,
  type OrchestrationNodeType,
} from "../entities/orchestration-node.entity";
import { isObject } from "../join/orchestration-shared.util";
import type {
  RevisionEdgeSnapshotDto,
  RevisionFieldChangeDto,
  RevisionModifiedEdgeDto,
  RevisionModifiedNodeDto,
  RevisionNodeSnapshotDto,
  RevisionRiskAlertDto,
  RevisionRiskSeverity,
} from "./dto/orchestration-revisions.dto";

/**
 * W49-5-ORCH-BE · 编排图语义 Diff 与安全风险分析纯函数（零 DI、零 IO）。
 *
 * 职责：
 *  1. 规范化解析持久化的声明式快照（兼容 `buildGraphExportDocument` 格式与缺省 JSONB 键）；
 *  2. 基于键顺序无关的规范 JSON 深比较计算节点（类型/汇合策略/SLA/重试/配置）与边
 *     （路由条件/`inputMapping`）的语义增量；
 *  3. 识别审批门控移除、节点类型变更、根节点漂移、SLA 移除或大幅收紧、`inputMapping`
 *     交接契约变更、路由条件变更等安全与稳定性风险，输出中英双语告警。
 */

export interface NormalizedGraphMeta {
  name: string | null;
  spec: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}

export interface ParsedGraphRevisionSnapshot {
  graphMeta: NormalizedGraphMeta;
  nodes: RevisionNodeSnapshotDto[];
  edges: RevisionEdgeSnapshotDto[];
}

export interface GraphSemanticDiffResult {
  hasChanges: boolean;
  riskAlerts: RevisionRiskAlertDto[];
  addedNodes: RevisionNodeSnapshotDto[];
  removedNodes: RevisionNodeSnapshotDto[];
  modifiedNodes: RevisionModifiedNodeDto[];
  addedEdges: RevisionEdgeSnapshotDto[];
  removedEdges: RevisionEdgeSnapshotDto[];
  modifiedEdges: RevisionModifiedEdgeDto[];
}

const NODE_TYPE_SET = new Set<string>(ORCHESTRATION_NODE_TYPES);
const JOIN_POLICY_SET = new Set<string>(JOIN_POLICIES);

const SEVERITY_ORDER: Record<RevisionRiskSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNullableString(value: unknown): string | null {
  const text = asTrimmedString(value);
  return text.length > 0 ? text : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return isObject(value) ? { ...value } : {};
}

function asNullablePositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
}

function asMaxAttempts(value: unknown): number {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 5
  ) {
    return value;
  }
  return 1;
}

/** 从节点 config 中提取可选展示名（label / title / displayName）。 */
export function extractNodeLabel(
  config: Record<string, unknown>,
): string | undefined {
  for (const key of ["label", "title", "displayName"] as const) {
    const candidate = asTrimmedString(config[key]);
    if (candidate.length > 0) return candidate;
  }
  return undefined;
}

/** 构造稳定的语义边标识键（对齐 `uq_orch_edge_branch` 的 `(from, to, branchKey)` 语义）。 */
export function buildSemanticEdgeKey(
  fromNodeKey: string,
  toNodeKey: string,
  branchKey: string | null,
): string {
  return branchKey
    ? `${fromNodeKey}->${toNodeKey}[${branchKey}]`
    : `${fromNodeKey}->${toNodeKey}`;
}

/** 键序无关的规范 JSON 序列化，避免因对象键插入序不同产生假差异。 */
export function stableJsonStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = keys.map(
    (k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`,
  );
  return `{${entries.join(",")}}`;
}

/** 深比较两份 JSON 值是否语义相等。 */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  return stableJsonStringify(a) === stableJsonStringify(b);
}

function isNonEmptyObject(value: unknown): boolean {
  return isObject(value) && Object.keys(value).length > 0;
}

function parseNodeItem(raw: unknown): RevisionNodeSnapshotDto | null {
  if (!isObject(raw)) return null;
  const nodeKey = asTrimmedString(raw.nodeKey);
  if (!nodeKey) return null;

  const rawType = asTrimmedString(raw.nodeType);
  const nodeType = (
    NODE_TYPE_SET.has(rawType) ? rawType : rawType
  ) as OrchestrationNodeType;

  const rawJoin = asNullableString(raw.joinPolicy);
  const joinPolicy =
    rawJoin !== null && JOIN_POLICY_SET.has(rawJoin)
      ? (rawJoin as JoinPolicy)
      : (rawJoin as JoinPolicy | null);

  const config = asRecord(raw.config);
  const label = asTrimmedString(raw.label) || extractNodeLabel(config);

  const normalized: RevisionNodeSnapshotDto = {
    nodeKey,
    nodeType,
    joinPolicy,
    config,
    slaMs: asNullablePositiveInt(raw.slaMs),
    maxAttempts: asMaxAttempts(raw.maxAttempts),
  };
  if (label) normalized.label = label;
  return normalized;
}

function parseEdgeItem(raw: unknown): RevisionEdgeSnapshotDto | null {
  if (!isObject(raw)) return null;
  const fromNodeKey = asTrimmedString(raw.fromNodeKey);
  const toNodeKey = asTrimmedString(raw.toNodeKey);
  if (!fromNodeKey || !toNodeKey) return null;

  const branchKey = asNullableString(raw.branchKey);
  return {
    edgeKey: buildSemanticEdgeKey(fromNodeKey, toNodeKey, branchKey),
    fromNodeKey,
    toNodeKey,
    branchKey,
    condition: asRecord(raw.condition),
    inputMapping: asRecord(raw.inputMapping),
  };
}

/**
 * 将库内 `snapshot_json` 规范化为排序稳定的图元信息 + 节点 + 边集合。
 */
export function parseGraphRevisionSnapshot(
  snapshotJson: unknown,
): ParsedGraphRevisionSnapshot {
  const root = isObject(snapshotJson) ? snapshotJson : {};
  const graphObj = isObject(root.graph) ? root.graph : {};

  const graphMeta: NormalizedGraphMeta = {
    name: asNullableString(graphObj.name),
    spec: asRecord(graphObj.spec),
    inputSchema: asRecord(graphObj.inputSchema),
  };

  const rawNodes = Array.isArray(root.nodes) ? root.nodes : [];
  const rawEdges = Array.isArray(root.edges) ? root.edges : [];

  const nodes = rawNodes
    .map(parseNodeItem)
    .filter((item): item is RevisionNodeSnapshotDto => item !== null)
    .sort((a, b) => a.nodeKey.localeCompare(b.nodeKey));

  const edges = rawEdges
    .map(parseEdgeItem)
    .filter((item): item is RevisionEdgeSnapshotDto => item !== null)
    .sort((a, b) => {
      const fromCmp = a.fromNodeKey.localeCompare(b.fromNodeKey);
      if (fromCmp !== 0) return fromCmp;
      const toCmp = a.toNodeKey.localeCompare(b.toNodeKey);
      if (toCmp !== 0) return toCmp;
      return (a.branchKey ?? "").localeCompare(b.branchKey ?? "");
    });

  return { graphMeta, nodes, edges };
}

function computeRootNodeKeys(
  nodes: readonly RevisionNodeSnapshotDto[],
  edges: readonly RevisionEdgeSnapshotDto[],
): string[] {
  const indegree = new Map<string, number>(nodes.map((n) => [n.nodeKey, 0]));
  for (const edge of edges) {
    if (indegree.has(edge.toNodeKey)) {
      indegree.set(edge.toNodeKey, (indegree.get(edge.toNodeKey) ?? 0) + 1);
    }
  }
  return nodes
    .map((n) => n.nodeKey)
    .filter((key) => (indegree.get(key) ?? 0) === 0)
    .sort();
}

function compareNodeFields(
  before: RevisionNodeSnapshotDto,
  after: RevisionNodeSnapshotDto,
): RevisionFieldChangeDto[] {
  const changes: RevisionFieldChangeDto[] = [];
  if (before.nodeType !== after.nodeType) {
    changes.push({
      field: "nodeType",
      before: before.nodeType,
      after: after.nodeType,
    });
  }
  if ((before.joinPolicy ?? null) !== (after.joinPolicy ?? null)) {
    changes.push({
      field: "joinPolicy",
      before: before.joinPolicy ?? null,
      after: after.joinPolicy ?? null,
    });
  }
  if ((before.slaMs ?? null) !== (after.slaMs ?? null)) {
    changes.push({
      field: "slaMs",
      before: before.slaMs ?? null,
      after: after.slaMs ?? null,
    });
  }
  if (before.maxAttempts !== after.maxAttempts) {
    changes.push({
      field: "maxAttempts",
      before: before.maxAttempts,
      after: after.maxAttempts,
    });
  }
  if (!deepEqualJson(before.config, after.config)) {
    changes.push({
      field: "config",
      before: before.config,
      after: after.config,
    });
  }
  return changes;
}

function compareEdgeFields(
  before: RevisionEdgeSnapshotDto,
  after: RevisionEdgeSnapshotDto,
): RevisionFieldChangeDto[] {
  const changes: RevisionFieldChangeDto[] = [];
  if (!deepEqualJson(before.condition, after.condition)) {
    changes.push({
      field: "condition",
      before: before.condition,
      after: after.condition,
    });
  }
  if (!deepEqualJson(before.inputMapping, after.inputMapping)) {
    changes.push({
      field: "inputMapping",
      before: before.inputMapping,
      after: after.inputMapping,
    });
  }
  return changes;
}

function collectRiskAlerts(
  fromSnap: ParsedGraphRevisionSnapshot,
  toSnap: ParsedGraphRevisionSnapshot,
  removedNodes: readonly RevisionNodeSnapshotDto[],
  modifiedNodes: readonly RevisionModifiedNodeDto[],
  addedEdges: readonly RevisionEdgeSnapshotDto[],
  removedEdges: readonly RevisionEdgeSnapshotDto[],
  modifiedEdges: readonly RevisionModifiedEdgeDto[],
): RevisionRiskAlertDto[] {
  const alerts: RevisionRiskAlertDto[] = [];

  // 1. 人工审批闸门移除或被改为非审批类型（高风险：安全门控旁路）
  const removedApprovalKeys = removedNodes
    .filter((n) => n.nodeType === "human_approval")
    .map((n) => n.nodeKey);
  const downgradedApprovalKeys = modifiedNodes
    .filter((n) =>
      n.fieldChanges.some(
        (c) =>
          c.field === "nodeType" &&
          c.before === "human_approval" &&
          c.after !== "human_approval",
      ),
    )
    .map((n) => n.nodeKey);
  const approvalGateRiskKeys = Array.from(
    new Set([...removedApprovalKeys, ...downgradedApprovalKeys]),
  ).sort();
  if (approvalGateRiskKeys.length > 0) {
    const joined = approvalGateRiskKeys.join(", ");
    alerts.push({
      severity: "high",
      code: "HUMAN_APPROVAL_REMOVED",
      messageZh: `检测到人工审批门控被移除或降级（节点：${joined}），请确认人工复核合规要求`,
      messageEn: `Human approval gate removed or downgraded on node(s): ${joined}; verify compliance review requirements`,
    });
  }

  // 2. 非审批节点移除（高风险：拓扑裁剪）
  const removedOtherKeys = removedNodes
    .filter((n) => n.nodeType !== "human_approval")
    .map((n) => n.nodeKey);
  if (removedOtherKeys.length > 0) {
    const joined = removedOtherKeys.join(", ");
    alerts.push({
      severity: "high",
      code: "NODES_REMOVED",
      messageZh: `移除了 ${removedOtherKeys.length} 个编排节点（${joined}），新版本运行将不再执行这些步骤`,
      messageEn: `Removed ${removedOtherKeys.length} orchestration node(s) (${joined}); new runs will no longer execute them`,
    });
  }

  // 3. 节点类型变更（高风险：执行语义与传输适配切换）
  const nodeTypeChangedKeys = modifiedNodes
    .filter((n) => n.fieldChanges.some((c) => c.field === "nodeType"))
    .map((n) => n.nodeKey);
  if (nodeTypeChangedKeys.length > 0) {
    const joined = nodeTypeChangedKeys.join(", ");
    alerts.push({
      severity: "high",
      code: "NODE_TYPE_CHANGED",
      messageZh: `节点类型发生变化（${joined}），将改变节点调度器与执行器契约`,
      messageEn: `Node type changed on node(s) (${joined}), altering runtime dispatch and execution contracts`,
    });
  }

  // 4. 入口根节点变化（高风险：startRun 首个启动节点可能漂移）
  const fromRoots = computeRootNodeKeys(fromSnap.nodes, fromSnap.edges);
  const toRoots = computeRootNodeKeys(toSnap.nodes, toSnap.edges);
  if (!deepEqualJson(fromRoots, toRoots)) {
    alerts.push({
      severity: "high",
      code: "ROOT_NODE_CHANGED",
      messageZh: `图入口根节点发生变化（[${fromRoots.join(", ")}] -> [${toRoots.join(", ")}]），将影响新运行实例的启动入口`,
      messageEn: `Graph root node(s) changed ([${fromRoots.join(", ")}] -> [${toRoots.join(", ")}]), affecting entry execution for new runs`,
    });
  }

  // 5. SLA 超时守卫移除 / 收紧 / 放宽
  const slaRemovedKeys: string[] = [];
  const slaTightenedKeys: string[] = [];
  const slaRelaxedKeys: string[] = [];
  for (const mod of modifiedNodes) {
    const slaChange = mod.fieldChanges.find((c) => c.field === "slaMs");
    if (!slaChange) continue;
    const before =
      typeof slaChange.before === "number" ? slaChange.before : null;
    const after = typeof slaChange.after === "number" ? slaChange.after : null;
    if (before !== null && after === null) {
      slaRemovedKeys.push(mod.nodeKey);
    } else if (before !== null && after !== null && after < before) {
      slaTightenedKeys.push(`${mod.nodeKey} (${before}ms -> ${after}ms)`);
    } else if (before !== null && after !== null && after > before) {
      slaRelaxedKeys.push(`${mod.nodeKey} (${before}ms -> ${after}ms)`);
    }
  }
  if (slaRemovedKeys.length > 0) {
    const joined = slaRemovedKeys.join(", ");
    alerts.push({
      severity: "medium",
      code: "SLA_GUARD_REMOVED",
      messageZh: `节点超时 SLA 限制已移除（${joined}），阻塞节点可能无法自动升级`,
      messageEn: `SLA timeout guard removed on node(s) (${joined}); stalled nodes may no longer auto-escalate`,
    });
  }
  if (slaTightenedKeys.length > 0) {
    const joined = slaTightenedKeys.join(", ");
    alerts.push({
      severity: "medium",
      code: "SLA_TIGHTENED",
      messageZh: `节点 SLA 超时阈值被收紧（${joined}），可能增加超时升级频率`,
      messageEn: `Node SLA timeout tightened (${joined}), which may increase timeout escalations`,
    });
  }
  if (slaRelaxedKeys.length > 0) {
    const joined = slaRelaxedKeys.join(", ");
    alerts.push({
      severity: "low",
      code: "SLA_RELAXED",
      messageZh: `节点 SLA 超时阈值已放宽（${joined}）`,
      messageEn: `Node SLA timeout relaxed (${joined})`,
    });
  }

  // 6. 上下游 inputMapping 交接映射变更（中风险：下游入参契约变化）
  const mappingChangedEdges = new Set<string>();
  for (const mod of modifiedEdges) {
    if (mod.fieldChanges.some((c) => c.field === "inputMapping")) {
      mappingChangedEdges.add(mod.edgeKey);
    }
  }
  for (const edge of [...addedEdges, ...removedEdges]) {
    if (isNonEmptyObject(edge.inputMapping)) {
      mappingChangedEdges.add(edge.edgeKey);
    }
  }
  if (mappingChangedEdges.size > 0) {
    const joined = Array.from(mappingChangedEdges).sort().join(", ");
    alerts.push({
      severity: "medium",
      code: "INPUT_MAPPING_CHANGED",
      messageZh: `边交接映射 inputMapping 发生变更（${joined}），请确认下游节点输入字段兼容性`,
      messageEn: `Edge inputMapping contract changed (${joined}); verify downstream input compatibility`,
    });
  }

  // 7. 路由条件 condition 变更（中风险：分支走向改变）
  const conditionChangedEdges = modifiedEdges
    .filter((e) => e.fieldChanges.some((c) => c.field === "condition"))
    .map((e) => e.edgeKey);
  if (conditionChangedEdges.length > 0) {
    const joined = conditionChangedEdges.join(", ");
    alerts.push({
      severity: "medium",
      code: "EDGE_CONDITION_CHANGED",
      messageZh: `边路由条件 condition 发生变更（${joined}），分支流转逻辑已调整`,
      messageEn: `Edge routing condition changed (${joined}), modifying branch execution flow`,
    });
  }

  // 8. 边移除（中风险：依赖路径断开）
  if (removedEdges.length > 0) {
    const joined = removedEdges.map((e) => e.edgeKey).join(", ");
    alerts.push({
      severity: "medium",
      code: "EDGES_REMOVED",
      messageZh: `移除了 ${removedEdges.length} 条编排边（${joined}），部分上下游联动路径已断开`,
      messageEn: `Removed ${removedEdges.length} orchestration edge(s) (${joined}), disconnecting downstream handoff path(s)`,
    });
  }

  // 9. 汇合策略 joinPolicy 变更（中风险）
  const joinChangedKeys = modifiedNodes
    .filter((n) => n.fieldChanges.some((c) => c.field === "joinPolicy"))
    .map((n) => n.nodeKey);
  if (joinChangedKeys.length > 0) {
    const joined = joinChangedKeys.join(", ");
    alerts.push({
      severity: "medium",
      code: "JOIN_POLICY_CHANGED",
      messageZh: `汇合节点 joinPolicy 发生变更（${joined}），将改变多分支汇合门控语义`,
      messageEn: `Join policy changed on node(s) (${joined}), altering fan-in synchronization semantics`,
    });
  }

  // 10. 图输入 Schema 变更（中风险）
  if (
    !deepEqualJson(fromSnap.graphMeta.inputSchema, toSnap.graphMeta.inputSchema)
  ) {
    alerts.push({
      severity: "medium",
      code: "INPUT_SCHEMA_CHANGED",
      messageZh: "编排图 inputSchema 入参契约已变更，请确认外部触发方传参兼容",
      messageEn:
        "Graph inputSchema contract changed; verify compatibility with run callers",
    });
  }

  // 11. 最大重试次数 maxAttempts 变更（低风险）
  const attemptsChangedKeys = modifiedNodes
    .filter((n) => n.fieldChanges.some((c) => c.field === "maxAttempts"))
    .map((n) => n.nodeKey);
  if (attemptsChangedKeys.length > 0) {
    const joined = attemptsChangedKeys.join(", ");
    alerts.push({
      severity: "low",
      code: "MAX_ATTEMPTS_CHANGED",
      messageZh: `节点重试上限 maxAttempts 已调整（${joined}）`,
      messageEn: `Node maxAttempts retry budget adjusted on node(s) (${joined})`,
    });
  }

  return alerts.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.code.localeCompare(b.code),
  );
}

/**
 * 纯语义图 Diff 引擎：计算从基准快照 `fromSnapshot` 到目标快照 `toSnapshot` 的结构化差异与风险提示。
 */
export function diffGraphSnapshots(
  fromSnapshot: unknown,
  toSnapshot: unknown,
): GraphSemanticDiffResult {
  const fromSnap = parseGraphRevisionSnapshot(fromSnapshot);
  const toSnap = parseGraphRevisionSnapshot(toSnapshot);

  const fromNodeMap = new Map(fromSnap.nodes.map((n) => [n.nodeKey, n]));
  const toNodeMap = new Map(toSnap.nodes.map((n) => [n.nodeKey, n]));

  const addedNodes: RevisionNodeSnapshotDto[] = [];
  const removedNodes: RevisionNodeSnapshotDto[] = [];
  const modifiedNodes: RevisionModifiedNodeDto[] = [];

  for (const node of toSnap.nodes) {
    const prev = fromNodeMap.get(node.nodeKey);
    if (!prev) {
      addedNodes.push(node);
      continue;
    }
    const fieldChanges = compareNodeFields(prev, node);
    if (fieldChanges.length > 0) {
      const label = node.label ?? prev.label;
      const entry: RevisionModifiedNodeDto = {
        nodeKey: node.nodeKey,
        fieldChanges,
      };
      if (label) entry.label = label;
      modifiedNodes.push(entry);
    }
  }

  for (const node of fromSnap.nodes) {
    if (!toNodeMap.has(node.nodeKey)) {
      removedNodes.push(node);
    }
  }

  const fromEdgeMap = new Map(fromSnap.edges.map((e) => [e.edgeKey, e]));
  const toEdgeMap = new Map(toSnap.edges.map((e) => [e.edgeKey, e]));

  const addedEdges: RevisionEdgeSnapshotDto[] = [];
  const removedEdges: RevisionEdgeSnapshotDto[] = [];
  const modifiedEdges: RevisionModifiedEdgeDto[] = [];

  for (const edge of toSnap.edges) {
    const prev = fromEdgeMap.get(edge.edgeKey);
    if (!prev) {
      addedEdges.push(edge);
      continue;
    }
    const fieldChanges = compareEdgeFields(prev, edge);
    if (fieldChanges.length > 0) {
      modifiedEdges.push({
        edgeKey: edge.edgeKey,
        fromNodeKey: edge.fromNodeKey,
        toNodeKey: edge.toNodeKey,
        branchKey: edge.branchKey,
        fieldChanges,
      });
    }
  }

  for (const edge of fromSnap.edges) {
    if (!toEdgeMap.has(edge.edgeKey)) {
      removedEdges.push(edge);
    }
  }

  const graphMetaChanged =
    !deepEqualJson(fromSnap.graphMeta.spec, toSnap.graphMeta.spec) ||
    !deepEqualJson(
      fromSnap.graphMeta.inputSchema,
      toSnap.graphMeta.inputSchema,
    ) ||
    fromSnap.graphMeta.name !== toSnap.graphMeta.name;

  const hasChanges =
    addedNodes.length > 0 ||
    removedNodes.length > 0 ||
    modifiedNodes.length > 0 ||
    addedEdges.length > 0 ||
    removedEdges.length > 0 ||
    modifiedEdges.length > 0 ||
    graphMetaChanged;

  const riskAlerts = collectRiskAlerts(
    fromSnap,
    toSnap,
    removedNodes,
    modifiedNodes,
    addedEdges,
    removedEdges,
    modifiedEdges,
  );

  return {
    hasChanges,
    riskAlerts,
    addedNodes,
    removedNodes,
    modifiedNodes,
    addedEdges,
    removedEdges,
    modifiedEdges,
  };
}
