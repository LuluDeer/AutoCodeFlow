/**
 * W16-7 知识库外部分享 API 客户端（后端前缀 `/api/kb-shares`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/kb-shares/types`。公开读端点免 JWT，同样经 client 调用以统一解包。
 */
import { client } from './client';
import { parsePageResponse } from './pagination';
import type {
  CreateKbSharePayload,
  KbShareCreateResponse,
  KbShareItem,
  KbShareListResponse,
  KbSharePublicSnapshot,
  ListKbSharesQuery,
} from '../pages/kb-shares/types';

export async function listKbShares(
  params: ListKbSharesQuery = {},
  signal?: AbortSignal,
): Promise<KbShareListResponse> {
  const body = await client.get<unknown>('/kb-shares', { params, signal });
  const page = parsePageResponse<KbShareItem>(body, {
    module: 'kbShares.list',
    endpoint: '/kb-shares',
  });
  return {
    items: page.items,
    total: page.total,
    page: page.page ?? params.page ?? 1,
    pageSize: page.pageSize ?? params.pageSize ?? 20,
    totalPages: page.totalPages ?? 0,
  };
}

export function createKbShare(
  body: CreateKbSharePayload,
): Promise<KbShareCreateResponse> {
  return client.post<KbShareCreateResponse>('/kb-shares', body);
}

export function updateKbShareTtl(
  id: string,
  ttlDays: number,
): Promise<KbShareItem> {
  return client.patch<KbShareItem>(
    `/kb-shares/${encodeURIComponent(id)}/ttl`,
    { ttlDays },
  );
}

export function revokeKbShare(id: string): Promise<KbShareItem> {
  return client.post<KbShareItem>(`/kb-shares/${encodeURIComponent(id)}/revoke`);
}

export function restoreKbShare(id: string): Promise<KbShareItem> {
  return client.post<KbShareItem>(`/kb-shares/${encodeURIComponent(id)}/restore`);
}

export function deleteKbShare(id: string): Promise<void> {
  return client.delete<void>(`/kb-shares/${encodeURIComponent(id)}`);
}

export function fetchPublicKbShare(
  token: string,
  signal?: AbortSignal,
): Promise<KbSharePublicSnapshot> {
  return client.get<KbSharePublicSnapshot>(
    `/kb-shares/public/${encodeURIComponent(token.trim())}`,
    { signal },
  );
}
