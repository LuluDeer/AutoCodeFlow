/**
 * W16-3 SCIM 2.0 管理面 API 客户端（后端前缀 `/api/scim/admin/tokens`，仅 ADMIN）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/scim/types`——`src/api` 下的手写类型会被 `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateScimTokenPayload,
  ScimSyncStatus,
  ScimTokenCreated,
  ScimTokenView,
} from '../pages/scim/types';

/** 列出全部 SCIM 令牌（不返回摘要与明文）。 */
export function listScimTokens(signal?: AbortSignal): Promise<ScimTokenView[]> {
  return client.get<ScimTokenView[]>('/scim/admin/tokens', { signal });
}

/** 生成新 SCIM 令牌（明文仅本次响应返回）。 */
export function createScimToken(
  body: CreateScimTokenPayload,
): Promise<ScimTokenCreated> {
  return client.post<ScimTokenCreated>('/scim/admin/tokens', body);
}

/** 软吊销 SCIM 令牌。 */
export function revokeScimToken(id: string): Promise<ScimTokenView> {
  return client.post<ScimTokenView>(
    `/scim/admin/tokens/${encodeURIComponent(id)}/revoke`,
  );
}

/** 查询 SCIM 同步状态概览。 */
export function getScimSyncStatus(signal?: AbortSignal): Promise<ScimSyncStatus> {
  return client.get<ScimSyncStatus>('/scim/admin/tokens/status', { signal });
}
