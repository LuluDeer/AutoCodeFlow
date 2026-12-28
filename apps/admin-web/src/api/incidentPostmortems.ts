/**
 * W16-11 事故复盘 API 客户端（后端前缀 `/api/incident-postmortems`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/incident-postmortems/types`（避免 `check-web-type-drift` 新增欠账）。
 */
import { client } from './client';
import { parsePageResponse } from './pagination';
import type {
  AddIncidentActionItemPayload,
  CreateIncidentPostmortemPayload,
  IncidentActionItemStatus,
  IncidentPostmortem,
  IncidentPostmortemListResponse,
  IncidentPostmortemTemplate,
  ListIncidentPostmortemsQuery,
  UpdateIncidentPostmortemPayload,
} from '../pages/incident-postmortems/types';

/** 内置复盘模板（机制 / 安全网为何失效 / 新增护栏 / 时间线 / 行动项字段名）。 */
export function getIncidentPostmortemTemplates(
  signal?: AbortSignal,
): Promise<IncidentPostmortemTemplate> {
  return client.get<IncidentPostmortemTemplate>('/incident-postmortems/templates', { signal });
}

/** 分页列出复盘（非 ADMIN 后端恒只返回 published）。 */
export async function listIncidentPostmortems(
  params: ListIncidentPostmortemsQuery = {},
  signal?: AbortSignal,
): Promise<IncidentPostmortemListResponse> {
  const body = await client.get<unknown>('/incident-postmortems', { params, signal });
  const page = parsePageResponse<IncidentPostmortem>(body, {
    module: 'incidentPostmortems.list',
    endpoint: '/incident-postmortems',
  });
  return {
    items: page.items,
    total: page.total,
    page: page.page ?? params.page ?? 1,
    pageSize: page.pageSize ?? params.pageSize ?? 20,
    totalPages: page.totalPages ?? 0,
  };
}

export function getIncidentPostmortemDetail(
  id: string,
  signal?: AbortSignal,
): Promise<IncidentPostmortem> {
  return client.get<IncidentPostmortem>(
    `/incident-postmortems/${encodeURIComponent(id)}`,
    { signal },
  );
}

export function createIncidentPostmortem(
  body: CreateIncidentPostmortemPayload,
): Promise<IncidentPostmortem> {
  return client.post<IncidentPostmortem>('/incident-postmortems', body);
}

export function updateIncidentPostmortem(
  id: string,
  body: UpdateIncidentPostmortemPayload,
): Promise<IncidentPostmortem> {
  return client.patch<IncidentPostmortem>(
    `/incident-postmortems/${encodeURIComponent(id)}`,
    body,
  );
}

export function publishIncidentPostmortem(id: string): Promise<IncidentPostmortem> {
  return client.post<IncidentPostmortem>(
    `/incident-postmortems/${encodeURIComponent(id)}/publish`,
  );
}

export function addIncidentActionItem(
  id: string,
  body: AddIncidentActionItemPayload,
): Promise<IncidentPostmortem> {
  return client.post<IncidentPostmortem>(
    `/incident-postmortems/${encodeURIComponent(id)}/action-items`,
    body,
  );
}

export function updateIncidentActionItem(
  id: string,
  itemId: string,
  status: IncidentActionItemStatus,
): Promise<IncidentPostmortem> {
  return client.patch<IncidentPostmortem>(
    `/incident-postmortems/${encodeURIComponent(id)}/action-items/${encodeURIComponent(itemId)}`,
    { status },
  );
}
