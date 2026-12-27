/**
 * Server-backed Saved Filter Views & Step-Level Evidence Tags API client.
 *
 * Backend route prefix `/api/saved-views` (`client` baseURL already includes
 * `/api`). All interfaces/types are defined in
 * `components/views/savedViewsTypes.ts` and re-exported exclusively via
 * `export type` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import { DEFAULT_PROJECT_ID } from '../constants/project';
import type {
  AgentStepTagDto,
  CreateSavedViewPayload,
  DeleteSavedViewResponse,
  DeleteStepTagResponse,
  ListSavedViewsQuery,
  ListSavedViewsResponse,
  ListSessionStepTagsResponse,
  SavedFilterViewDto,
  SavedViewScope,
  SavedViewSurface,
  SavedViewVisibility,
  SearchStepTagsQuery,
  SearchStepTagsResponse,
  StepTagCatalogEntry,
  StepTagColor,
  StepTagSemanticColor,
  UpdateSavedViewPayload,
  UpsertStepTagPayload,
} from '../components/views/savedViewsTypes';

export const SAVED_VIEW_SCOPES = ['private', 'team'] as const;

export const SAVED_VIEW_SURFACES = [
  'workbench_sessions',
  'agent_sessions',
  'tasks',
  'executions',
  'approvals',
] as const;

export type {
  AgentStepTagDto,
  CreateSavedViewPayload,
  DeleteSavedViewResponse,
  DeleteStepTagResponse,
  ListSavedViewsQuery,
  ListSavedViewsResponse,
  ListSessionStepTagsResponse,
  SavedFilterViewDto,
  SavedViewScope,
  SavedViewSurface,
  SavedViewVisibility,
  SearchStepTagsQuery,
  SearchStepTagsResponse,
  StepTagCatalogEntry,
  StepTagColor,
  StepTagSemanticColor,
  UpdateSavedViewPayload,
  UpsertStepTagPayload,
};

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSavedViewProjectId(
  projectId: string | null | undefined,
): string | null {
  if (typeof projectId !== 'string') return null;
  const trimmed = projectId.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === 'default') return DEFAULT_PROJECT_ID;
  return UUID_SHAPE_RE.test(trimmed) ? trimmed : null;
}

function pruneQueryParams(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

/** List caller's private and visible team saved views (`GET /saved-views`). */
export function listSavedViews(
  query: ListSavedViewsQuery = {},
  signal?: AbortSignal,
): Promise<ListSavedViewsResponse> {
  const normalizedProjectId = normalizeSavedViewProjectId(query.projectId);
  const params = pruneQueryParams({
    surface: query.surface,
    projectId: normalizedProjectId ?? undefined,
    scope: query.scope,
  });
  return client.get<ListSavedViewsResponse>('/saved-views', {
    params,
    signal,
  });
}

/** Create a server-persisted saved filter view (`POST /saved-views`). */
export function createSavedView(
  payload: CreateSavedViewPayload,
): Promise<SavedFilterViewDto> {
  const body: CreateSavedViewPayload =
    'projectId' in payload
      ? {
          ...payload,
          projectId: normalizeSavedViewProjectId(payload.projectId),
        }
      : payload;
  return client.post<SavedFilterViewDto>('/saved-views', body);
}

/** Update a saved view (pin/unpin, rename, scope, filters, sort order) (`PATCH /saved-views/:id`). */
export function updateSavedView(
  id: string,
  payload: UpdateSavedViewPayload,
): Promise<SavedFilterViewDto> {
  const body: UpdateSavedViewPayload =
    'projectId' in payload
      ? {
          ...payload,
          projectId: normalizeSavedViewProjectId(payload.projectId),
        }
      : payload;
  return client.patch<SavedFilterViewDto>(
    `/saved-views/${encodeURIComponent(id)}`,
    body,
  );
}

/** Toggle pin state on a saved filter view (`PATCH /saved-views/:id`). */
export function toggleSavedViewPin(
  id: string,
  pinned: boolean,
): Promise<SavedFilterViewDto> {
  return updateSavedView(id, { pinned });
}

/** Delete a saved filter view (`DELETE /saved-views/:id`). */
export function deleteSavedView(id: string): Promise<DeleteSavedViewResponse> {
  return client.delete<DeleteSavedViewResponse>(
    `/saved-views/${encodeURIComponent(id)}`,
  );
}

/** List all step evidence tags for a session (`GET /saved-views/step-tags/sessions/:sessionId`). */
export function listSessionStepTags(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ListSessionStepTagsResponse> {
  return client.get<ListSessionStepTagsResponse>(
    `/saved-views/step-tags/sessions/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

/** Upsert a structured evidence tag on a session step (`PUT /saved-views/step-tags/sessions/:sessionId/steps/:stepSeq`). */
export function upsertStepTag(
  sessionId: string,
  stepSeq: number,
  payload: UpsertStepTagPayload,
): Promise<AgentStepTagDto> {
  return client.put<AgentStepTagDto>(
    `/saved-views/step-tags/sessions/${encodeURIComponent(sessionId)}/steps/${encodeURIComponent(String(stepSeq))}`,
    payload,
  );
}

/** Delete an evidence tag from a session step (`DELETE /saved-views/step-tags/sessions/:sessionId/steps/:stepSeq/:tag`). */
export function deleteStepTag(
  sessionId: string,
  stepSeq: number,
  tag: string,
): Promise<DeleteStepTagResponse> {
  return client.delete<DeleteStepTagResponse>(
    `/saved-views/step-tags/sessions/${encodeURIComponent(sessionId)}/steps/${encodeURIComponent(String(stepSeq))}/${encodeURIComponent(tag)}`,
  );
}

/** Search tagged evidence steps across accessible sessions (`GET /saved-views/step-tags/search`). */
export function searchStepTags(
  query: SearchStepTagsQuery = {},
  signal?: AbortSignal,
): Promise<SearchStepTagsResponse> {
  const params = pruneQueryParams({
    tag: query.tag,
    sessionId: query.sessionId,
    limit: query.limit,
  });
  return client.get<SearchStepTagsResponse>('/saved-views/step-tags/search', {
    params,
    signal,
  });
}

export const savedViewsApi = {
  list: listSavedViews,
  create: createSavedView,
  update: updateSavedView,
  togglePin: toggleSavedViewPin,
  remove: deleteSavedView,
  listSessionStepTags,
  upsertStepTag,
  deleteStepTag,
  searchStepTags,
};
