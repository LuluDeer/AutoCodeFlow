/**
 * W7-3 内容安全护栏 API 客户端（后端前缀 `/api/guardrails`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/guardrails/types`——`src/api` 下的手写类型会被 `check-web-type-drift`
 * 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateGuardrailPolicyPayload,
  GuardrailEvaluatePayload,
  GuardrailEvaluateResult,
  GuardrailHitListResponse,
  GuardrailPolicy,
  GuardrailPolicyListResponse,
  GuardrailStructuredEvaluatePayload,
  GuardrailStructuredEvaluateResult,
  ListGuardrailHitsQuery,
  ListGuardrailPoliciesQuery,
  UpdateGuardrailPolicyPayload,
} from '../pages/guardrails/types';

/** 列出护栏策略（priority DESC, createdAt ASC）；可按 enabled 过滤。 */
export function listGuardrailPolicies(
  params: ListGuardrailPoliciesQuery = {},
  signal?: AbortSignal,
): Promise<GuardrailPolicyListResponse> {
  return client.get<GuardrailPolicyListResponse>('/guardrails/policies', { params, signal });
}

/** 读取策略详情。 */
export function getGuardrailPolicy(id: string, signal?: AbortSignal): Promise<GuardrailPolicy> {
  return client.get<GuardrailPolicy>(`/guardrails/policies/${encodeURIComponent(id)}`, {
    signal,
  });
}

/** 新建策略（管理员）。 */
export function createGuardrailPolicy(
  body: CreateGuardrailPolicyPayload,
): Promise<GuardrailPolicy> {
  return client.post<GuardrailPolicy>('/guardrails/policies', body);
}

/** 更新策略（管理员）；内置策略仅允许改 enabled / priority。 */
export function updateGuardrailPolicy(
  id: string,
  body: UpdateGuardrailPolicyPayload,
): Promise<GuardrailPolicy> {
  return client.patch<GuardrailPolicy>(`/guardrails/policies/${encodeURIComponent(id)}`, body);
}

/** 删除策略（管理员）；内置策略返回 409。 */
export function deleteGuardrailPolicy(id: string): Promise<void> {
  return client.delete<void>(`/guardrails/policies/${encodeURIComponent(id)}`);
}

/** 测试预览评估；persist=true 时写入命中记录。 */
export function evaluateGuardrail(
  body: GuardrailEvaluatePayload,
): Promise<GuardrailEvaluateResult> {
  return client.post<GuardrailEvaluateResult>('/guardrails/evaluate', body);
}

/** 结构化容器 fail-closed 脱敏测试预览（不写命中记录）。 */
export function evaluateStructuredGuardrail(
  body: GuardrailStructuredEvaluatePayload,
): Promise<GuardrailStructuredEvaluateResult> {
  return client.post<GuardrailStructuredEvaluateResult>(
    '/guardrails/evaluate-structured',
    body,
  );
}

/** 分页查询命中记录（管理员）。 */
export function listGuardrailHits(
  params: ListGuardrailHitsQuery = {},
  signal?: AbortSignal,
): Promise<GuardrailHitListResponse> {
  return client.get<GuardrailHitListResponse>('/guardrails/hits', { params, signal });
}
