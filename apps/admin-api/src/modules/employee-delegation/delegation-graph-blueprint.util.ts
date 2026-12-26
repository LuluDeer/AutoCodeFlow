import type { EmployeeDelegation } from "./entities/employee-delegation.entity";
import type { OrchestrationEdge } from "../orchestration/entities/orchestration-edge.entity";
import type { OrchestrationNode } from "../orchestration/entities/orchestration-node.entity";
import type {
  DelegationChainStepSummaryDto,
  DelegationGraphEdgeDto,
  DelegationGraphEdgePreviewDto,
  DelegationGraphNodeDto,
  DelegationGraphNodePreviewDto,
} from "./dto/delegation-handoff.dto";

/** 编排图名称上限（与 orchestration_graph.name varchar(128) 对齐）。 */
export const GRAPH_NAME_MAX_LENGTH = 128;

/** 节点 prompt 模板上限（与 node-prompt.util.ts MAX_INSTRUCTION_CHARS 对齐）。 */
export const MAX_PROMPT_TEMPLATE_LENGTH = 4000;

/** 边交接摘要上限。 */
export const MAX_EDGE_SUMMARY_LENGTH = 1000;

/** 交付物引用列表上限。 */
export const MAX_DELIVERABLE_IDS = 100;

/** 结构化交接上下文序列化后最大字节数（64KB）。 */
export const MAX_STRUCTURED_CONTEXT_BYTES = 65536;

/** 单条委派链固化为编排图的去重键前缀（与 uq_orch_graph_dedupe 对齐）。 */
export const DELEGATION_CHAIN_DEDUPE_PREFIX = "delegation-chain:";

export interface DelegationGraphBlueprint {
  suggestedName: string;
  ownerEmployeeId: string;
  dedupeKey: string;
  nodes: DelegationGraphNodePreviewDto[];
  edges: DelegationGraphEdgePreviewDto[];
  delegations: DelegationChainStepSummaryDto[];
}

/** 截断文本并在超长时补省略号。 */
export function capText(text: string, maxLength: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** 归一化交付物 id 列表：去空白、去重、保序、限长。 */
export function normalizeDeliverableIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_DELIVERABLE_IDS) break;
  }
  return out;
}

/** 归一化结构化上下文：非纯对象一律归一为空对象。 */
export function normalizeStructuredContext(
  raw: unknown,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  return raw as Record<string, unknown>;
}

/** 判断值是否为普通 JSON 对象（非 null、非数组）。 */
export function isPlainJsonObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 生成满足 varchar(64) 且单图唯一的节点 key。 */
function buildNodeKey(stepOrder: number, employeeId: string): string {
  const compact = employeeId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "emp";
  return `step_${stepOrder}_${compact}`;
}

/** 为链首发起员工节点生成 prompt 模板。 */
function buildInitiatorPromptTemplate(
  root: EmployeeDelegation,
  employeeName: string | null,
  deliverableIds: string[],
  structuredContext: Record<string, unknown>,
): string {
  const lines: string[] = [
    `【流程起点】负责员工：${employeeName ?? root.fromEmployeeId}`,
    `任务主题：${root.title}`,
    `发起交接说明：\n${root.handoffNote.trim()}`,
  ];
  if (deliverableIds.length > 0) {
    lines.push(`初始交付物引用：${deliverableIds.join(", ")}`);
  }
  const ctxKeys = Object.keys(structuredContext);
  if (ctxKeys.length > 0) {
    lines.push(`结构化上下文键：${ctxKeys.join(", ")}`);
  }
  lines.push("请整理初始产物并向下游节点输出结构化交接结论。");
  return capText(lines.join("\n\n"), MAX_PROMPT_TEMPLATE_LENGTH);
}

/** 为委派接收员工节点生成 prompt 模板（注入上游输出占位与交接说明）。 */
function buildDelegateePromptTemplate(
  delegation: EmployeeDelegation,
  toName: string | null,
  fromName: string | null,
  deliverableIds: string[],
  structuredContext: Record<string, unknown>,
): string {
  const lines: string[] = [
    `【承接任务】负责员工：${toName ?? delegation.toEmployeeId}（上游：${fromName ?? delegation.fromEmployeeId}）`,
    `任务标题：${delegation.title}`,
    `交接说明：\n${delegation.handoffNote.trim()}`,
  ];
  if (delegation.expectedOutcome?.trim()) {
    lines.push(`期望产出：${delegation.expectedOutcome.trim()}`);
  }
  if (deliverableIds.length > 0) {
    lines.push(`上游交付物引用：${deliverableIds.join(", ")}`);
  }
  const ctxKeys = Object.keys(structuredContext);
  if (ctxKeys.length > 0) {
    lines.push(
      `结构化交接上下文：{{upstream.structuredContext}}（模板键：${ctxKeys.join(", ")}）`,
    );
  }
  lines.push(
    "请基于上游节点输出 {{upstream.output}} 完成本步骤并输出交付结论。",
  );
  return capText(lines.join("\n\n"), MAX_PROMPT_TEMPLATE_LENGTH);
}

/** 为父子委派边生成上游输出交接说明。 */
function buildEdgeHandoffSummary(
  delegation: EmployeeDelegation,
  fromName: string | null,
  toName: string | null,
  deliverableIds: string[],
): string {
  const parts: string[] = [
    `${fromName ?? delegation.fromEmployeeId} → ${toName ?? delegation.toEmployeeId}：${delegation.title}`,
    delegation.handoffNote.trim(),
  ];
  if (delegation.expectedOutcome?.trim()) {
    parts.push(`期望产出：${delegation.expectedOutcome.trim()}`);
  }
  if (deliverableIds.length > 0) {
    parts.push(
      `附带交付物（${deliverableIds.length} 项）：${deliverableIds.join(", ")}`,
    );
  }
  return capText(parts.join(" | "), MAX_EDGE_SUMMARY_LENGTH);
}

/** 按 depth / createdAt / id 拓扑排序委派链，保证链根居首、父单先于子单。 */
export function sortChainRows(
  rows: EmployeeDelegation[],
  canonicalRootId: string,
): EmployeeDelegation[] {
  return [...rows].sort((a, b) => {
    if (a.id === canonicalRootId && b.id !== canonicalRootId) return -1;
    if (b.id === canonicalRootId && a.id !== canonicalRootId) return 1;
    if (a.depth !== b.depth) return a.depth - b.depth;
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

/**
 * 把一条委派链（支持线性 A→B→C、扇出 A→B→{C,D} 与合法往返 A→B→A）
 * 映射为严格无环（DAG）的编排图蓝图。
 */
export function buildDelegationGraphBlueprint(
  chainRows: EmployeeDelegation[],
  employeeNameById: Map<string, string>,
  canonicalRootId: string,
): DelegationGraphBlueprint {
  const ordered = sortChainRows(chainRows, canonicalRootId);
  const root = ordered[0];
  const rootDeliverables = normalizeDeliverableIds(root.deliverableIds);
  const rootContext = normalizeStructuredContext(root.structuredContext);
  const rootFromName = employeeNameById.get(root.fromEmployeeId) ?? null;

  const nodes: DelegationGraphNodePreviewDto[] = [];
  const edges: DelegationGraphEdgePreviewDto[] = [];
  const nodeByDelegationId = new Map<string, DelegationGraphNodePreviewDto>();

  // 节点 1：链首发起员工节点
  const initiatorPrompt = buildInitiatorPromptTemplate(
    root,
    rootFromName,
    rootDeliverables,
    rootContext,
  );
  const initiatorNode: DelegationGraphNodePreviewDto = {
    nodeKey: buildNodeKey(1, root.fromEmployeeId),
    nodeType: "employee_node",
    kind: "employee",
    employeeId: root.fromEmployeeId,
    employeeName: rootFromName,
    delegationId: null,
    stepOrder: 1,
    promptTemplate: initiatorPrompt,
    deliverableIds: rootDeliverables,
    structuredContext: rootContext,
    config: {
      kind: "employee",
      employeeId: root.fromEmployeeId,
      employeeName: rootFromName,
      role: "initiator",
      stepOrder: 1,
      delegationId: null,
      title: root.title,
      instruction: initiatorPrompt,
      promptTemplate: initiatorPrompt,
      expectedOutcome: root.expectedOutcome ?? null,
      deliverableIds: rootDeliverables,
      structuredContext: rootContext,
      sourceSessionId: root.sourceSessionId ?? null,
    },
  };
  nodes.push(initiatorNode);

  // 为每条委派生成目标员工节点与对应的父子交接边（天然构成有向无环树/DAG）
  for (let i = 0; i < ordered.length; i += 1) {
    const delegation = ordered[i];
    const stepOrder = nodes.length + 1;
    const fromName = employeeNameById.get(delegation.fromEmployeeId) ?? null;
    const toName = employeeNameById.get(delegation.toEmployeeId) ?? null;
    const deliverableIds = normalizeDeliverableIds(delegation.deliverableIds);
    const structuredContext = normalizeStructuredContext(
      delegation.structuredContext,
    );
    const promptTemplate = buildDelegateePromptTemplate(
      delegation,
      toName,
      fromName,
      deliverableIds,
      structuredContext,
    );

    const targetNode: DelegationGraphNodePreviewDto = {
      nodeKey: buildNodeKey(stepOrder, delegation.toEmployeeId),
      nodeType: "employee_node",
      kind: "employee",
      employeeId: delegation.toEmployeeId,
      employeeName: toName,
      delegationId: delegation.id,
      stepOrder,
      promptTemplate,
      deliverableIds,
      structuredContext,
      config: {
        kind: "employee",
        employeeId: delegation.toEmployeeId,
        employeeName: toName,
        role: "delegatee",
        stepOrder,
        delegationId: delegation.id,
        title: delegation.title,
        instruction: promptTemplate,
        promptTemplate,
        expectedOutcome: delegation.expectedOutcome ?? null,
        deliverableIds,
        structuredContext,
        sourceSessionId: delegation.sourceSessionId ?? null,
      },
    };
    nodes.push(targetNode);
    nodeByDelegationId.set(delegation.id, targetNode);

    const upstreamNode =
      (delegation.parentDelegationId
        ? nodeByDelegationId.get(delegation.parentDelegationId)
        : undefined) ?? initiatorNode;

    const handoffSummary = buildEdgeHandoffSummary(
      delegation,
      fromName,
      toName,
      deliverableIds,
    );
    const branchKey = `delegation_${i + 1}`;
    edges.push({
      fromNodeKey: upstreamNode.nodeKey,
      toNodeKey: targetNode.nodeKey,
      branchKey,
      delegationId: delegation.id,
      handoffSummary,
      deliverableIds,
      condition: {
        handoff: {
          delegationId: delegation.id,
          title: delegation.title,
          handoffNote: delegation.handoffNote,
          expectedOutcome: delegation.expectedOutcome ?? null,
          deliverableIds,
          structuredContext,
          upstreamOutputInstruction: handoffSummary,
        },
      },
    });
  }

  const delegations: DelegationChainStepSummaryDto[] = ordered.map((d) => ({
    delegationId: d.id,
    parentDelegationId: d.parentDelegationId ?? null,
    fromEmployeeId: d.fromEmployeeId,
    toEmployeeId: d.toEmployeeId,
    title: d.title,
    status: d.status,
    depth: d.depth,
    deliverableIds: normalizeDeliverableIds(d.deliverableIds),
  }));

  const suggestedName = capText(
    `委派链模板：${root.title}`,
    GRAPH_NAME_MAX_LENGTH,
  );

  return {
    suggestedName,
    ownerEmployeeId: root.fromEmployeeId,
    dedupeKey: `${DELEGATION_CHAIN_DEDUPE_PREFIX}${canonicalRootId}`,
    nodes,
    edges,
    delegations,
  };
}

/** 将已落库的 OrchestrationNode 还原为对外 DTO。 */
export function mapSavedNodeToDto(
  node: OrchestrationNode,
  fallbackStepOrder: number,
): DelegationGraphNodeDto {
  const cfg = isPlainJsonObject(node.config) ? node.config : {};
  return {
    id: node.id,
    nodeKey: node.nodeKey,
    nodeType: node.nodeType,
    kind: "employee",
    employeeId: typeof cfg.employeeId === "string" ? cfg.employeeId : "",
    employeeName:
      typeof cfg.employeeName === "string" ? cfg.employeeName : null,
    delegationId:
      typeof cfg.delegationId === "string" ? cfg.delegationId : null,
    stepOrder:
      typeof cfg.stepOrder === "number" ? cfg.stepOrder : fallbackStepOrder,
    promptTemplate:
      typeof cfg.promptTemplate === "string"
        ? cfg.promptTemplate
        : typeof cfg.instruction === "string"
          ? cfg.instruction
          : "",
    deliverableIds: normalizeDeliverableIds(cfg.deliverableIds),
    structuredContext: normalizeStructuredContext(cfg.structuredContext),
    config: cfg,
  };
}

/** 将已落库的 OrchestrationEdge 还原为对外 DTO。 */
export function mapSavedEdgeToDto(
  edge: OrchestrationEdge,
  nodeKeyById: Map<string, string>,
): DelegationGraphEdgeDto {
  const cond = isPlainJsonObject(edge.condition) ? edge.condition : {};
  const handoff = isPlainJsonObject(cond.handoff) ? cond.handoff : {};
  return {
    id: edge.id,
    fromNodeId: edge.fromNodeId,
    toNodeId: edge.toNodeId,
    fromNodeKey: nodeKeyById.get(edge.fromNodeId) ?? "",
    toNodeKey: nodeKeyById.get(edge.toNodeId) ?? "",
    branchKey: edge.branchKey ?? null,
    delegationId:
      typeof handoff.delegationId === "string" ? handoff.delegationId : "",
    handoffSummary:
      typeof handoff.upstreamOutputInstruction === "string"
        ? handoff.upstreamOutputInstruction
        : "",
    deliverableIds: normalizeDeliverableIds(handoff.deliverableIds),
    condition: cond,
  };
}
