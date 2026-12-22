/**
 * 编排图作者流（addNode / addEdge / startRun）表单：值形状、校验与请求体构造。
 * 纯函数、无 React 依赖；请求体字段名与生成契约一一对应，不造字段。
 *
 * 后端校验口径（orchestration.dto.ts / orchestration.service.ts）：
 *  · CreateOrchestrationNodeDto：nodeKey ≤64 必填；nodeType 七类闭集；
 *    joinPolicy 仅 employee_node / merge_decision 可非空；config JSON 对象；
 *    slaMs 正整数；maxAttempts 1..5。
 *  · CreateOrchestrationEdgeDto：fromNodeId/toNodeId 为图内节点 UUID 且不得相同；
 *    branchKey ≤64；condition JSON 对象。
 *  · StartOrchestrationRunDto：graphVersion ≥1；rootWorkItemId UUID；
 *    idempotencyKey ≤256 必填；traceId ≤128 可选；contextSnapshot JSON 对象。
 */
import type { TFunction } from 'i18next';
import type {
  CreateEdgePayload,
  CreateNodePayload,
  GraphNode,
  StartRunPayload,
} from '../api';

export const NODE_TYPES = [
  'agent_run',
  'employee_node',
  'human_approval',
  'script',
  'sop',
  'wait_event',
  'merge_decision',
] as const;

export const JOIN_POLICIES = ['all', 'any', 'brain'] as const;

export const MAX_NODE_KEY = 64;
export const MAX_BRANCH_KEY = 64;
export const MAX_IDEMPOTENCY_KEY = 256;
export const MAX_TRACE_ID = 128;
export const MAX_ATTEMPTS = 5;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 空串 = 未填；非空必须是 JSON 对象（数组 / null / 标量都算非法）。 */
function parseJsonObject(raw: string): { ok: true; value?: Record<string, unknown> } | { ok: false } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) return { ok: false };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

function positiveIntText(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return value;
}

// ── 添加节点 ───────────────────────────────────────────────────────────────

export interface NodeFormValues {
  nodeKey: string;
  nodeType: '' | GraphNode['nodeType'];
  joinPolicy: '' | (typeof JOIN_POLICIES)[number];
  config: string;
  slaMs: string;
  maxAttempts: string;
}

export type NodeFieldName = keyof NodeFormValues;
export type NodeFieldErrors = Partial<Record<NodeFieldName, string>>;

export interface NodeValidation {
  errors: NodeFieldErrors;
  payload?: CreateNodePayload;
}

export interface NodeValidationOptions {
  /** 当前图内已存在的 nodeKey：提交前拦截同图重复，不依赖后端 409。 */
  existingNodeKeys?: readonly string[];
}

export function createEmptyNodeFormValues(): NodeFormValues {
  return { nodeKey: '', nodeType: '', joinPolicy: '', config: '', slaMs: '', maxAttempts: '' };
}

/** 汇合策略只对这两类节点有意义（后端 assertJoinPolicy 同口径）。 */
export function nodeTypeSupportsJoin(nodeType: string): boolean {
  return nodeType === 'employee_node' || nodeType === 'merge_decision';
}

/**
 * 同图 nodeKey 重复的前置判据（区分大小写、去首尾空白后完全相等，与后端唯一性同口径）。
 * 返回可直接展示的错误文案；不重复返回 undefined。表单 onChange 与提交校验共用。
 */
export function duplicateNodeKeyError(
  nodeKey: string,
  existingNodeKeys: readonly string[],
  t: TFunction,
): string | undefined {
  const key = nodeKey.trim();
  if (!key) return undefined;
  const duplicate = existingNodeKeys.some((existing) => String(existing).trim() === key);
  return duplicate
    ? t('orch.authoring.node.nodeKey.duplicate', { nodeKey: key })
    : undefined;
}

export function validateNodeForm(
  values: NodeFormValues,
  t: TFunction,
  options: NodeValidationOptions = {},
): NodeValidation {
  const errors: NodeFieldErrors = {};

  const nodeKey = values.nodeKey.trim();
  if (!nodeKey) {
    errors.nodeKey = t('orch.authoring.node.nodeKey.required');
  } else if (nodeKey.length > MAX_NODE_KEY) {
    errors.nodeKey = t('orch.authoring.node.nodeKey.tooLong');
  } else {
    const duplicate = duplicateNodeKeyError(nodeKey, options.existingNodeKeys ?? [], t);
    if (duplicate) errors.nodeKey = duplicate;
  }

  const nodeType = values.nodeType;
  if (!nodeType || !(NODE_TYPES as readonly string[]).includes(nodeType)) {
    errors.nodeType = t('orch.authoring.node.nodeType.required');
  }

  const joinPolicy = values.joinPolicy;
  if (joinPolicy) {
    if (!(JOIN_POLICIES as readonly string[]).includes(joinPolicy)) {
      errors.joinPolicy = t('orch.authoring.node.joinPolicy.invalid');
    } else if (nodeType && !nodeTypeSupportsJoin(nodeType)) {
      errors.joinPolicy = t('orch.authoring.node.joinPolicy.invalid');
    }
  }

  const parsedConfig = parseJsonObject(values.config);
  if (!parsedConfig.ok) errors.config = t('orch.authoring.node.config.invalid');

  let slaMs: number | undefined;
  if (values.slaMs.trim()) {
    const parsed = positiveIntText(values.slaMs);
    if (parsed === null) errors.slaMs = t('orch.authoring.node.slaMs.invalid');
    else slaMs = parsed;
  }

  let maxAttempts: number | undefined;
  if (values.maxAttempts.trim()) {
    const parsed = positiveIntText(values.maxAttempts);
    if (parsed === null || parsed > MAX_ATTEMPTS) {
      errors.maxAttempts = t('orch.authoring.node.maxAttempts.invalid');
    } else {
      maxAttempts = parsed;
    }
  }

  if (Object.keys(errors).length > 0) return { errors };

  const payload: CreateNodePayload = { nodeKey, nodeType: nodeType as GraphNode['nodeType'] };
  if (joinPolicy) payload.joinPolicy = joinPolicy;
  // 生成契约把 @IsObject() 收成 Record<string, never>（缺 additionalProperties）；
  // 只在表单边界断言为 JSON 对象，不改生成物。
  if (parsedConfig.ok && parsedConfig.value) {
    payload.config = parsedConfig.value as unknown as CreateNodePayload['config'];
  }
  if (slaMs !== undefined) payload.slaMs = slaMs;
  if (maxAttempts !== undefined) payload.maxAttempts = maxAttempts;
  return { errors, payload };
}

// ── 添加边 ─────────────────────────────────────────────────────────────────

export interface EdgeFormValues {
  fromNodeId: string;
  toNodeId: string;
  branchKey: string;
  condition: string;
}

export type EdgeFieldName = keyof EdgeFormValues;
export type EdgeFieldErrors = Partial<Record<EdgeFieldName, string>>;

export interface EdgeValidation {
  errors: EdgeFieldErrors;
  payload?: CreateEdgePayload;
}

export function createEmptyEdgeFormValues(): EdgeFormValues {
  return { fromNodeId: '', toNodeId: '', branchKey: '', condition: '' };
}

export function validateEdgeForm(values: EdgeFormValues, t: TFunction): EdgeValidation {
  const errors: EdgeFieldErrors = {};

  const fromNodeId = values.fromNodeId.trim();
  const toNodeId = values.toNodeId.trim();
  if (!fromNodeId) errors.fromNodeId = t('orch.authoring.edge.from.required');
  if (!toNodeId) errors.toNodeId = t('orch.authoring.edge.to.required');
  else if (fromNodeId && fromNodeId === toNodeId) {
    errors.toNodeId = t('orch.authoring.edge.same');
  }

  const branchKey = values.branchKey.trim();
  if (branchKey.length > MAX_BRANCH_KEY) {
    errors.branchKey = t('orch.authoring.edge.branchKey.tooLong');
  }

  const parsedCondition = parseJsonObject(values.condition);
  if (!parsedCondition.ok) errors.condition = t('orch.authoring.edge.condition.invalid');

  if (Object.keys(errors).length > 0) return { errors };

  const payload: CreateEdgePayload = { fromNodeId, toNodeId };
  if (branchKey) payload.branchKey = branchKey;
  if (parsedCondition.ok && parsedCondition.value) {
    payload.condition = parsedCondition.value as unknown as CreateEdgePayload['condition'];
  }
  return { errors, payload };
}

// ── 启动运行 ───────────────────────────────────────────────────────────────

export interface RunFormValues {
  graphVersion: string;
  idempotencyKey: string;
  rootWorkItemId: string;
  traceId: string;
  contextSnapshot: string;
}

export type RunFieldName = keyof RunFormValues;
export type RunFieldErrors = Partial<Record<RunFieldName, string>>;

export interface RunValidation {
  errors: RunFieldErrors;
  payload?: StartRunPayload;
}

export function createEmptyRunFormValues(graphVersion: number): RunFormValues {
  return {
    graphVersion: String(graphVersion),
    idempotencyKey: '',
    rootWorkItemId: '',
    traceId: '',
    contextSnapshot: '',
  };
}

export function validateRunForm(values: RunFormValues, t: TFunction): RunValidation {
  const errors: RunFieldErrors = {};

  const graphVersion = positiveIntText(values.graphVersion);
  if (graphVersion === null) errors.graphVersion = t('orch.authoring.run.graphVersion.invalid');

  const idempotencyKey = values.idempotencyKey.trim();
  if (!idempotencyKey) {
    errors.idempotencyKey = t('orch.authoring.run.idempotencyKey.required');
  } else if (idempotencyKey.length > MAX_IDEMPOTENCY_KEY) {
    errors.idempotencyKey = t('orch.authoring.run.idempotencyKey.tooLong');
  }

  const rootWorkItemId = values.rootWorkItemId.trim();
  if (!rootWorkItemId) {
    errors.rootWorkItemId = t('orch.authoring.run.rootWorkItemId.required');
  } else if (!UUID_RE.test(rootWorkItemId)) {
    errors.rootWorkItemId = t('orch.authoring.run.rootWorkItemId.invalid');
  }

  const traceId = values.traceId.trim();
  if (traceId.length > MAX_TRACE_ID) {
    errors.traceId = t('orch.authoring.run.traceId.tooLong');
  }

  const parsedSnapshot = parseJsonObject(values.contextSnapshot);
  if (!parsedSnapshot.ok) errors.contextSnapshot = t('orch.authoring.run.contextSnapshot.invalid');

  if (Object.keys(errors).length > 0) return { errors };

  const payload: StartRunPayload = {
    graphVersion: graphVersion as number,
    idempotencyKey,
    rootWorkItemId,
  };
  if (traceId) payload.traceId = traceId;
  if (parsedSnapshot.ok && parsedSnapshot.value) {
    payload.contextSnapshot = parsedSnapshot.value as unknown as StartRunPayload['contextSnapshot'];
  }
  return { errors, payload };
}
