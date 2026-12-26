import { client } from './client';

/**
 * W44-1 / UI-18：统一工具权限规则管理与综合策略裁决模拟 API 客户端。
 *
 * 对接后端 `AgentToolPermissionController`（`/api/agent/tool-permissions`）：
 *  - GET    /agent/tool-permissions                    → 规则列表（ADMIN / USER）
 *  - POST   /agent/tool-permissions                    → 新建规则（ADMIN）
 *  - PATCH  /agent/tool-permissions/:id                → 更新规则（ADMIN）
 *  - DELETE /agent/tool-permissions/:id                → 删除规则（ADMIN）
 *  - POST   /agent/tool-permissions/evaluate           → 纯规则集 dry-run 预览
 *  - POST   /agent/tool-permissions/evaluate-effective → 综合有效策略裁决模拟
 */

export const TOOL_PERMISSION_SCOPE_TYPES = [
  'global',
  'project',
  'employee',
] as const;
export type ToolPermissionScopeType =
  (typeof TOOL_PERMISSION_SCOPE_TYPES)[number];

export const TOOL_PERMISSION_EVAL_SCOPE_TYPES = [
  'global',
  'project',
  'employee',
  'session',
] as const;
export type ToolPermissionEvalScopeType =
  (typeof TOOL_PERMISSION_EVAL_SCOPE_TYPES)[number];

export const TOOL_PERMISSION_BEHAVIORS = ['allow', 'ask', 'deny'] as const;
export type ToolPermissionBehavior = (typeof TOOL_PERMISSION_BEHAVIORS)[number];

export type ToolPermissionEvaluationBehavior =
  | ToolPermissionBehavior
  | 'default';

export const TOOL_PERMISSION_TIERS = ['read', 'write', 'dangerous'] as const;
export type ToolPermissionTier = (typeof TOOL_PERMISSION_TIERS)[number];

export const TOOL_PERMISSION_SESSION_KINDS = [
  'chat',
  'employee_chat',
  'employee_run',
  'incident',
  'ops_watch',
  'sop_authoring',
] as const;
export type ToolPermissionSessionKind =
  (typeof TOOL_PERMISSION_SESSION_KINDS)[number];

export type EffectiveToolPolicyDecidedBy =
  | 'hard_boundary'
  | 'tool_permission_rule'
  | 'employee_approval_policy'
  | 'boundary_default';

export type ToolPolicyHardConstraint =
  | 'not_in_toolset'
  | 'hard_disabled'
  | 'invalid_params'
  | 'out_of_scope'
  | 'rate_limited'
  | 'circuit_open'
  | 'executable_source_in_automation'
  | 'dangerous_disabled'
  | 'executable_source'
  | 'dangerous'
  | 'approval_required';

export const TOOL_PERMISSION_SCOPE_ID_MAX_LENGTH = 128;
export const TOOL_PERMISSION_TOOL_PATTERN_MAX_LENGTH = 200;
export const TOOL_PERMISSION_RULE_CONTENT_MAX_LENGTH = 500;
export const TOOL_PERMISSION_PRIORITY_MIN = -2147483648;
export const TOOL_PERMISSION_PRIORITY_MAX = 2147483647;

export interface ToolPermissionRuleView {
  id: string;
  scopeType: ToolPermissionScopeType;
  scopeId: string | null;
  toolPattern: string;
  ruleContent: string | null;
  behavior: ToolPermissionBehavior;
  priority: number;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListToolPermissionRulesParams {
  scopeType?: ToolPermissionScopeType;
  scopeId?: string;
  enabled?: boolean;
}

export interface CreateToolPermissionRulePayload {
  scopeType: ToolPermissionScopeType;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior;
  priority?: number;
  enabled?: boolean;
}

export type UpdateToolPermissionRulePayload =
  Partial<CreateToolPermissionRulePayload>;

export interface DeleteToolPermissionRuleResult {
  id: string;
  deleted: true;
}

export interface PreviewToolPermissionRuleInput {
  id?: string | null;
  name?: string | null;
  scopeType: ToolPermissionEvalScopeType;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior;
  priority?: number;
  enabled?: boolean;
}

export interface EvaluateToolPermissionPayload {
  ruleSet: PreviewToolPermissionRuleInput[];
  toolName: string;
  ruleContent?: string | null;
  args?: Record<string, unknown>;
  scopeType?: ToolPermissionEvalScopeType;
  scopeId?: string;
  projectId?: string;
  employeeId?: string;
  sessionId?: string;
}

export interface EffectiveRuleCandidate {
  id?: string | null;
  name?: string | null;
  scopeType: ToolPermissionEvalScopeType;
  scopeId?: string | null;
  toolPattern: string;
  ruleContent?: string | null;
  behavior: ToolPermissionBehavior;
  priority?: number | null;
  enabled?: boolean | null;
}

export interface ToolPermissionPreviewResult {
  matched: boolean;
  effect: ToolPermissionBehavior | null;
  behavior: ToolPermissionEvaluationBehavior;
  ruleId: string | null;
  matchedRuleId?: string;
  ruleName: string | null;
  matchedScopeType: ToolPermissionEvalScopeType | null;
  matchedPriority: number | null;
  reason: string;
  effectiveRules: EffectiveRuleCandidate[];
}

export interface EvaluateEffectiveToolPermissionPayload {
  toolName: string;
  toolTier?: ToolPermissionTier;
  ruleContent?: string | null;
  args?: Record<string, unknown>;
  scopeType?: ToolPermissionEvalScopeType;
  scopeId?: string;
  projectId?: string;
  employeeId?: string;
  employeeVersionId?: string;
  sessionId?: string;
  employeeApprovalPolicy?: Record<string, unknown>;
  ruleSet?: PreviewToolPermissionRuleInput[];
  sessionKind?: string;
  writeRequiresApproval?: boolean;
  allowDangerous?: boolean;
  dangerousRequiresApproval?: boolean;
}

export interface ToolPermissionEvaluationSummary {
  matched: boolean;
  effect: ToolPermissionBehavior | null;
  behavior: ToolPermissionEvaluationBehavior;
  ruleId: string | null;
  ruleName: string | null;
  matchedScopeType: ToolPermissionEvalScopeType | null;
  matchedPriority: number | null;
  reason: string;
  effectiveRuleCount: number;
}

export interface EmployeeApprovalPolicySummary {
  matched: boolean;
  effect: ToolPermissionBehavior | null;
  source: string | null;
  matchedKey: string | null;
  ruleName: string | null;
  employeeVersionId: string | null;
  reason: string;
}

export interface EvaluateEffectiveToolPermissionResult {
  toolName: string;
  finalEffect: ToolPermissionBehavior;
  decidedBy: EffectiveToolPolicyDecidedBy;
  reason: string;
  overrodeBoundaryApproval: boolean;
  hardConstraint: ToolPolicyHardConstraint | string | null;
  toolPermission: ToolPermissionEvaluationSummary;
  employeeApprovalPolicy: EmployeeApprovalPolicySummary;
  effectiveRules: EffectiveRuleCandidate[];
}

export const toolPermissionsApi = {
  list: (params?: ListToolPermissionRulesParams, signal?: AbortSignal) => {
    const query: Record<string, unknown> = {};
    if (params?.scopeType) query.scopeType = params.scopeType;
    if (params?.scopeId && params.scopeId.trim()) {
      query.scopeId = params.scopeId.trim();
    }
    if (params?.enabled !== undefined) query.enabled = params.enabled;

    const config: { params?: Record<string, unknown>; signal?: AbortSignal } =
      {};
    if (Object.keys(query).length > 0) config.params = query;
    if (signal) config.signal = signal;

    return Object.keys(config).length > 0
      ? client.get<ToolPermissionRuleView[]>('/agent/tool-permissions', config)
      : client.get<ToolPermissionRuleView[]>('/agent/tool-permissions');
  },

  create: (payload: CreateToolPermissionRulePayload) =>
    client.post<ToolPermissionRuleView>('/agent/tool-permissions', payload),

  update: (id: string, payload: UpdateToolPermissionRulePayload) =>
    client.patch<ToolPermissionRuleView>(
      `/agent/tool-permissions/${encodeURIComponent(id)}`,
      payload,
    ),

  remove: (id: string) =>
    client.delete<DeleteToolPermissionRuleResult>(
      `/agent/tool-permissions/${encodeURIComponent(id)}`,
    ),

  evaluate: (payload: EvaluateToolPermissionPayload) =>
    client.post<ToolPermissionPreviewResult>(
      '/agent/tool-permissions/evaluate',
      payload,
    ),

  evaluateEffective: (payload: EvaluateEffectiveToolPermissionPayload) =>
    client.post<EvaluateEffectiveToolPermissionResult>(
      '/agent/tool-permissions/evaluate-effective',
      payload,
    ),
};
