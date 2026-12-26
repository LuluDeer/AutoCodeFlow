/**
 * Wave 51 统一多层策略溯源诊断（Policy Explain）API 客户端。
 *
 * 后端路由前缀 `/api/governance/policy-explain`（`client` 的 baseURL 已含 `/api`）：
 *  - `GET  /governance/policy-explain/layers` —— 按运行时严格优先级（1→7）返回治理层目录
 *  - `POST /governance/policy-explain`        —— 100% 只读零副作用的多层策略溯源模拟
 */
import { client } from './client';

export const POLICY_EXPLAIN_VERDICTS = ['allow', 'require_approval', 'deny'] as const;
export type PolicyExplainVerdict = (typeof POLICY_EXPLAIN_VERDICTS)[number];

export const POLICY_LAYER_TRACE_VERDICTS = [
  'allow',
  'require_approval',
  'deny',
  'skipped',
  'unavailable',
] as const;
export type PolicyLayerTraceVerdict = (typeof POLICY_LAYER_TRACE_VERDICTS)[number];

export const POLICY_LAYER_KEYS = [
  'kill_switch',
  'hard_boundary',
  'tool_permission',
  'sandbox_policy',
  'executor_network_policy',
  'content_guardrails',
  'durable_approval',
] as const;
export type PolicyLayerKey = (typeof POLICY_LAYER_KEYS)[number];

export const POLICY_DECIDING_LAYERS = [...POLICY_LAYER_KEYS, 'default_allow'] as const;
export type PolicyDecidingLayer = (typeof POLICY_DECIDING_LAYERS)[number];

export const POLICY_FILE_ACCESS_MODES = ['read', 'write'] as const;
export type PolicyFileAccessMode = (typeof POLICY_FILE_ACCESS_MODES)[number];

export const POLICY_GUARDRAIL_DIRECTIONS = ['input', 'output'] as const;
export type PolicyGuardrailDirection = (typeof POLICY_GUARDRAIL_DIRECTIONS)[number];

export type PolicySessionKind = 'user_chat' | 'employee_desk' | 'scheduled_duty' | 'subagent';

export interface PolicyExplainRequest {
  sessionId?: string;
  employeeId?: string;
  projectId?: string;
  executorId?: string;
  toolName?: string;
  mcpServerId?: string;
  command?: string;
  filePath?: string;
  targetHost?: string;
  sampleOutputText?: string;
  sessionKind?: PolicySessionKind;
  toolArgs?: Record<string, unknown>;
  fileAccessMode?: PolicyFileAccessMode;
  capabilityId?: string;
  guardrailDirection?: PolicyGuardrailDirection;
}

export interface PolicyLayerTraceItem {
  layerKey: PolicyLayerKey;
  precedence: number;
  layerName: string;
  verdict: PolicyLayerTraceVerdict;
  applicable: boolean;
  decided: boolean;
  reason: string;
  matchedRule: string | null;
  evidence: Record<string, unknown>;
  fixItRoute: string | null;
}

export interface PolicyFixItHint {
  label: string;
  route: string;
  detail: string;
  layerKey?: PolicyLayerKey;
}

export interface PolicyExplainResolvedContext {
  sessionId: string | null;
  sessionFound: boolean;
  sessionKind: string;
  isSubagent: boolean;
  employeeId: string | null;
  employeeVersionId: string | null;
  projectId: string | null;
  capabilityId: string | null;
  executorId: string | null;
  toolName: string | null;
  effectiveToolName: string | null;
  toolTier: string | null;
  mcpServerId: string | null;
  mcpServerName: string | null;
  targetHost: string | null;
}

export interface PolicyExplainResponse {
  effectiveVerdict: PolicyExplainVerdict;
  decidingLayer: PolicyDecidingLayer;
  summary: string;
  trace: PolicyLayerTraceItem[];
  fixItHints: PolicyFixItHint[];
  resolvedContext: PolicyExplainResolvedContext;
  evaluatedAt: string;
}

export interface PolicyLayerCatalogItem {
  precedence: number;
  layerKey: PolicyLayerKey;
  name: string;
  serviceName: string;
  overrideBehavior: string;
  description: string;
  evaluatesInputs: string[];
  adminRoute: string;
  serviceAvailable: boolean;
}

export interface PolicyLayerCatalogResponse {
  totalLayers: number;
  layers: PolicyLayerCatalogItem[];
  precedenceRules: string[];
}

/** 查询按运行时优先级（1→7）排列的治理策略层目录及装配状态（ADMIN）。 */
export function listPolicyLayers(
  signal?: AbortSignal,
): Promise<PolicyLayerCatalogResponse> {
  return client.get<PolicyLayerCatalogResponse>('/governance/policy-explain/layers', {
    signal,
  });
}

/** 100% 只读零副作用的多层策略溯源诊断（ADMIN）。 */
export function explainPolicy(
  payload: PolicyExplainRequest = {},
  signal?: AbortSignal,
): Promise<PolicyExplainResponse> {
  return client.post<PolicyExplainResponse>('/governance/policy-explain', payload, {
    signal,
  });
}

export const policyExplainApi = {
  listLayers: listPolicyLayers,
  explain: explainPolicy,
};
