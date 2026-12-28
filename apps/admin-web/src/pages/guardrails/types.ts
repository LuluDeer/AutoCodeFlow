/**
 * W7-3 内容安全护栏前端契约类型（对齐后端 `modules/guardrails`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 策略作用方向。 */
export type GuardrailDirection = 'input' | 'output' | 'both';

/** 评估请求方向（不能是 both）。 */
export type GuardrailEvaluateDirection = 'input' | 'output';

/** 策略命中后的动作。 */
export type GuardrailAction = 'block' | 'redact' | 'flag';

/** 评估结论（含 allow）。 */
export type GuardrailResultAction = GuardrailAction | 'allow';

/** 规则类型。 */
export type GuardrailRuleType = 'keyword' | 'regex' | 'pii' | 'secret';

/** 单条规则。 */
export interface GuardrailRule {
  type: GuardrailRuleType;
  pattern?: string;
  replacement?: string;
  label?: string;
  caseSensitive?: boolean;
}

/** 策略视图（对齐 `GuardrailPolicyViewDto`）。 */
export interface GuardrailPolicy {
  id: string;
  name: string;
  description: string | null;
  direction: GuardrailDirection;
  action: GuardrailAction;
  enabled: boolean;
  builtin: boolean;
  rules: GuardrailRule[];
  priority: number;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 策略列表响应（对齐 `GuardrailPolicyListDto`）。 */
export interface GuardrailPolicyListResponse {
  items: GuardrailPolicy[];
  total: number;
}

/** 新建策略请求体（对齐 `CreateGuardrailPolicyDto`）。 */
export interface CreateGuardrailPolicyPayload {
  name: string;
  description?: string | null;
  direction?: GuardrailDirection;
  action?: GuardrailAction;
  enabled?: boolean;
  priority?: number;
  rules: GuardrailRule[];
}

/** 更新策略请求体（对齐 `UpdateGuardrailPolicyDto`；字段缺省保留旧值）。 */
export interface UpdateGuardrailPolicyPayload {
  name?: string;
  description?: string | null;
  direction?: GuardrailDirection;
  action?: GuardrailAction;
  enabled?: boolean;
  priority?: number;
  rules?: GuardrailRule[];
}

/** 策略列表查询参数。 */
export interface ListGuardrailPoliciesQuery {
  enabled?: boolean;
}

/** 测试预览请求体（对齐 `EvaluateGuardrailDto`）。 */
export interface GuardrailEvaluatePayload {
  text: string;
  direction: GuardrailEvaluateDirection;
  persist?: boolean;
}

/** 结构化容器来源类型（对齐 `GuardrailStructuredKind`）。 */
export type GuardrailStructuredKind = 'env' | 'headers' | 'args' | 'dsn' | 'unknown';

/** 结构化容器测试预览请求体（对齐 `EvaluateStructuredGuardrailDto`）。 */
export interface GuardrailStructuredEvaluatePayload {
  kind: GuardrailStructuredKind;
  record: Record<string, unknown>;
  direction?: GuardrailEvaluateDirection;
}

/** 结构化容器 fail-closed 评估结果（对齐 `GuardrailStructuredEvaluateResultDto`）。 */
export interface GuardrailStructuredEvaluateResult {
  action: GuardrailResultAction;
  blocked: boolean;
  redacted: Record<string, unknown>;
  hits: GuardrailEvaluateHit[];
  redactedKeys: string[];
}

/** 评估结果中的单条命中（对齐 `GuardrailEvaluateHitDto`）。 */
export interface GuardrailEvaluateHit {
  policyId: string;
  policyName: string;
  action: GuardrailAction;
  ruleLabel: string;
  excerpt: string;
}

/** 测试预览评估结果（对齐 `GuardrailEvaluateResultDto`）。 */
export interface GuardrailEvaluateResult {
  action: GuardrailResultAction;
  blocked: boolean;
  output: string;
  hits: GuardrailEvaluateHit[];
}

/** 命中记录（对齐 `GuardrailHitViewDto`）。 */
export interface GuardrailHit {
  id: string;
  policyId: string | null;
  policyName: string;
  direction: GuardrailDirection;
  action: GuardrailAction;
  ruleLabel: string;
  excerpt: string;
  userId: string | null;
  source: string;
  createdAt: string;
}

/** 命中记录分页响应（对齐 `GuardrailHitListDto`）。 */
export interface GuardrailHitListResponse {
  items: GuardrailHit[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 命中记录查询参数。 */
export interface ListGuardrailHitsQuery {
  page?: number;
  pageSize?: number;
  policyId?: string;
  direction?: GuardrailDirection;
  action?: GuardrailAction;
  from?: string;
  to?: string;
}
