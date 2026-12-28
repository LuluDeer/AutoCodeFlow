/**
 * W16-6 执行器出网策略 API 客户端（后端前缀 `/api/executor-network-policies`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。手写类型统一放在
 * `pages/executor-network-policies/types`。
 */
import { client } from './client';
import type {
  ExecutorNetworkPolicyEffective,
  ExecutorNetworkPolicyListResponse,
  ExecutorNetworkPolicyView,
  UpsertExecutorNetworkPolicyPayload,
} from '../pages/executor-network-policies/types';

/** 列出全局基线与全部按执行器覆写策略。 */
export function listExecutorNetworkPolicies(
  signal?: AbortSignal,
): Promise<ExecutorNetworkPolicyListResponse> {
  return client.get<ExecutorNetworkPolicyListResponse>(
    '/executor-network-policies',
    { signal },
  );
}

/** 写入全局出网策略（仅 ADMIN，幂等 upsert）。 */
export function upsertGlobalExecutorNetworkPolicy(
  body: UpsertExecutorNetworkPolicyPayload,
): Promise<ExecutorNetworkPolicyView> {
  return client.put<ExecutorNetworkPolicyView>(
    '/executor-network-policies/global',
    body,
  );
}

/** 写入按执行器覆写策略（仅 ADMIN，幂等 upsert）。 */
export function upsertExecutorNetworkPolicy(
  executorId: string,
  body: UpsertExecutorNetworkPolicyPayload,
): Promise<ExecutorNetworkPolicyView> {
  return client.put<ExecutorNetworkPolicyView>(
    `/executor-network-policies/executor/${encodeURIComponent(executorId)}`,
    body,
  );
}

/** 删除按执行器覆写策略（仅 ADMIN）。 */
export function deleteExecutorNetworkPolicy(
  executorId: string,
): Promise<{ ok: true }> {
  return client.delete<{ ok: true }>(
    `/executor-network-policies/executor/${encodeURIComponent(executorId)}`,
  );
}

/** 查询生效策略预览（可选 executorId）。 */
export function getEffectiveExecutorNetworkPolicy(
  executorId?: string,
  signal?: AbortSignal,
): Promise<ExecutorNetworkPolicyEffective> {
  return client.get<ExecutorNetworkPolicyEffective>(
    '/executor-network-policies/effective',
    {
      params: executorId ? { executorId } : undefined,
      signal,
    },
  );
}
