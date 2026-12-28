import { client } from './client';
import type { DelegationStatus } from '../pages/employee-delegations/types';

/**
 * 跨数字员工委派交付物交接与委派链一键固化为编排图 API 客户端（W46-6 / UI-25）。
 *
 * 后端来源：`apps/admin-api/src/modules/employee-delegation/delegation-handoff.controller.ts`
 * 与 `dto/delegation-handoff.dto.ts`（路由前缀 `/api/employee-delegations`，`client` baseURL 已含 `/api`）。
 */

/** 编排图名称最大长度（与 orchestration_graph.name varchar(128) 对齐）。 */
export const GRAPH_NAME_MAX_LENGTH = 128;

/** 编排图说明最大长度（与 SaveDelegationChainAsGraphDto.description 对齐）。 */
export const GRAPH_DESCRIPTION_MAX_LENGTH = 2000;

/** 单个委派可挂载的交付物 ID 上限（与 AttachDelegationHandoffDto 对齐）。 */
export const MAX_DELIVERABLE_IDS = 100;

/** 单个交付物 ID 最大长度（与 AttachDelegationHandoffDto 对齐）。 */
export const MAX_DELIVERABLE_ID_LENGTH = 128;

/** 结构化交接上下文 UTF-8 字节上限（64KB，与后端 MAX_STRUCTURED_CONTEXT_BYTES 对齐）。 */
export const MAX_STRUCTURED_CONTEXT_BYTES = 65536;

/** UUID 形态校验正则（与后端 ParseUuidShapePipe / IsUuidShape 对齐）。 */
export const UUID_SHAPE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 编排图物理节点类型（与后端 ORCHESTRATION_NODE_TYPES 同值）。 */
export const ORCHESTRATION_NODE_TYPES = [
  'script',
  'sop',
  'agent_run',
  'employee_node',
  'human_approval',
  'wait_event',
  'merge_decision',
] as const;

export type OrchestrationNodeType = (typeof ORCHESTRATION_NODE_TYPES)[number];

/** `PATCH /api/employee-delegations/:id/handoff` 请求体。 */
export interface AttachDelegationHandoffPayload {
  /** 交付物 ID 列表（传数组整体替换，空数组清空；上限 100 项，单项 ≤ 128 字符）。 */
  deliverableIds?: string[];
  /** 结构化 JSON 交接上下文（普通 JSON 对象，UTF-8 上限 64KB，传对象整体替换）。 */
  structuredContext?: Record<string, unknown>;
  /** 发起本次委派的源会话 UUID（传 null 清空）。 */
  sourceSessionId?: string | null;
}

/** `PATCH /api/employee-delegations/:id/handoff` 响应体。 */
export interface DelegationHandoffState {
  delegationId: string;
  deliverableIds: string[];
  structuredContext: Record<string, unknown>;
  sourceSessionId: string | null;
  savedGraphId: string | null;
  updatedAt: string;
}

/** `POST /api/employee-delegations/:rootId/save-as-graph` 请求体。 */
export interface SaveDelegationChainAsGraphPayload {
  /** 固化生成的编排图名称（缺省按链根委派标题自动生成，上限 128 字符）。 */
  name?: string;
  /** 固化编排图说明（写入 graph.spec.description，上限 2000 字符）。 */
  description?: string;
}

/** 委派链中单步摘要（预览读面展示用）。 */
export interface DelegationChainStepSummary {
  delegationId: string;
  parentDelegationId: string | null;
  fromEmployeeId: string;
  toEmployeeId: string;
  title: string;
  status: DelegationStatus;
  depth: number;
  deliverableIds: string[];
}

/** 编排图节点预览条目（尚未落库，无数据库 uuid）。 */
export interface DelegationGraphNodePreview {
  nodeKey: string;
  nodeType: OrchestrationNodeType;
  kind: 'employee';
  employeeId: string;
  employeeName: string | null;
  /** 对应进入本节点的委派单 ID（链首发起员工为 null）。 */
  delegationId: string | null;
  /** 链内步骤序号（从 1 起）。 */
  stepOrder: number;
  /** 由交接说明生成的节点 prompt 模板。 */
  promptTemplate: string;
  deliverableIds: string[];
  structuredContext: Record<string, unknown>;
  config: Record<string, unknown>;
}

/** 编排图边预览条目（上游节点 → 下游节点交接边）。 */
export interface DelegationGraphEdgePreview {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey: string | null;
  delegationId: string;
  handoffSummary: string;
  deliverableIds: string[];
  condition: Record<string, unknown>;
}

/** `GET /api/employee-delegations/:rootId/graph-preview` 响应体。 */
export interface DelegationGraphPreview {
  rootDelegationId: string;
  savedGraphId: string | null;
  suggestedName: string;
  ownerEmployeeId: string;
  nodeCount: number;
  edgeCount: number;
  nodes: DelegationGraphNodePreview[];
  edges: DelegationGraphEdgePreview[];
  delegations: DelegationChainStepSummary[];
}

/** 已落库编排图节点 DTO。 */
export interface DelegationGraphNode extends DelegationGraphNodePreview {
  id: string;
}

/** 已落库编排图边 DTO。 */
export interface DelegationGraphEdge extends DelegationGraphEdgePreview {
  id: string;
  fromNodeId: string;
  toNodeId: string;
}

/** `POST /api/employee-delegations/:rootId/save-as-graph` 响应体。 */
export interface SavedDelegationGraph {
  graphId: string;
  name: string;
  version: number;
  ownerEmployeeId: string;
  /** true 表示该委派链此前已固化，本次幂等返回既有编排图。 */
  alreadySaved: boolean;
  nodeCount: number;
  edgeCount: number;
  nodes: DelegationGraphNode[];
  edges: DelegationGraphEdge[];
}

// ─── API 函数 ────────────────────────────────────────────────────────────────

/** 预览委派链映射为多数字员工编排图的拓扑结构（只读，不落库）。 */
export function previewDelegationGraph(
  rootId: string,
  signal?: AbortSignal,
): Promise<DelegationGraphPreview> {
  return client.get<DelegationGraphPreview>(
    `/employee-delegations/${encodeURIComponent(rootId)}/graph-preview`,
    { signal },
  );
}

/** 将委派链一键固化为可复用的多数字员工编排图模板（事务落库，重复调用幂等返回既有图）。 */
export function saveDelegationChainAsGraph(
  rootId: string,
  payload: SaveDelegationChainAsGraphPayload = {},
  signal?: AbortSignal,
): Promise<SavedDelegationGraph> {
  return client.post<SavedDelegationGraph>(
    `/employee-delegations/${encodeURIComponent(rootId)}/save-as-graph`,
    payload,
    { signal },
  );
}

/** 挂载/更新委派单的交付物引用、结构化 JSON 交接上下文与源会话 ID。 */
export function attachDelegationHandoff(
  delegationId: string,
  payload: AttachDelegationHandoffPayload,
  signal?: AbortSignal,
): Promise<DelegationHandoffState> {
  return client.patch<DelegationHandoffState>(
    `/employee-delegations/${encodeURIComponent(delegationId)}/handoff`,
    payload,
    { signal },
  );
}

/** 分组导出，便于统一按命名空间消费。 */
export const delegationHandoffApi = {
  previewGraph: previewDelegationGraph,
  saveAsGraph: saveDelegationChainAsGraph,
  attachHandoff: attachDelegationHandoff,
};

// ─── 纯函数校验与格式化辅助 ──────────────────────────────────────────────────

/** 计算字符串 UTF-8 编码字节数（用于结构化上下文 64KB 校验）。 */
export function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

/** 判断字符串是否符合 UUID 形态。 */
export function isValidUuidShape(value: string): boolean {
  return UUID_SHAPE_PATTERN.test(value.trim());
}

/** 归一化交付物 ID 列表（支持逗号/换行分隔的粘贴文本或字符串数组，去重保序并检查长度上限）。 */
export function normalizeDeliverableIdsInput(raw: string | readonly string[]): {
  ids: string[];
  tooLongIds: string[];
  truncated: boolean;
} {
  const tokens: string[] = Array.isArray(raw)
    ? raw.flatMap((entry) =>
        typeof entry === 'string' ? entry.split(/[\n,;，；]+/) : [],
      )
    : typeof raw === 'string'
      ? raw.split(/[\n,;，；]+/)
      : [];

  const seen = new Set<string>();
  const ids: string[] = [];
  const tooLongIds: string[] = [];
  let truncated = false;

  for (const token of tokens) {
    const trimmed = token.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (trimmed.length > MAX_DELIVERABLE_ID_LENGTH) {
      tooLongIds.push(trimmed);
      continue;
    }
    if (ids.length >= MAX_DELIVERABLE_IDS) {
      truncated = true;
      continue;
    }
    ids.push(trimmed);
  }

  return { ids, tooLongIds, truncated };
}

export type StructuredContextParseResult =
  | {
      ok: true;
      value: Record<string, unknown>;
      byteLength: number;
    }
  | {
      ok: false;
      code: 'invalid_json' | 'not_object' | 'too_large';
      byteLength?: number;
    };

/** 解析并校验结构化 JSON 交接上下文（空文本视为 `{}`，必须为纯 JSON 对象且 ≤ 64KB）。 */
export function parseStructuredContextJson(
  raw: string,
): StructuredContextParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: {}, byteLength: 2 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'not_object' };
  }
  const serialized = JSON.stringify(parsed);
  const byteLength = getUtf8ByteLength(serialized);
  if (byteLength > MAX_STRUCTURED_CONTEXT_BYTES) {
    return { ok: false, code: 'too_large', byteLength };
  }
  return {
    ok: true,
    value: parsed as Record<string, unknown>,
    byteLength,
  };
}

/** 生成节点 promptTemplate 的精简摘要（用于拓扑卡片默认折叠视图）。 */
export function summarizePromptTemplate(
  promptTemplate: string,
  maxChars = 160,
): { summary: string; truncated: boolean } {
  const compact = promptTemplate
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' · ');
  if (compact.length <= maxChars) {
    return { summary: compact, truncated: promptTemplate.includes('\n') && promptTemplate.length > maxChars };
  }
  return {
    summary: `${compact.slice(0, Math.max(0, maxChars - 1))}…`,
    truncated: true,
  };
}

/** 格式化字节大小为易读文本（如 `1.2 KB`）。 */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
