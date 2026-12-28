/**
 * Incident War-Room & Auto-Postmortem API client (`/api/incident-war-room`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/incident-war-room/incidentWarRoomTypes.ts` and are re-exported strictly via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  INCIDENT_ACTION_ITEM_KINDS,
  INCIDENT_ACTION_ITEM_STATUSES,
  INCIDENT_SEVERITIES,
  INCIDENT_WAR_ROOM_EVENT_KINDS,
  INCIDENT_WAR_ROOM_STATUSES,
  QUICK_APPEND_EVENT_KINDS,
  type CreateIncidentWarRoomEventPayload,
  type CreateIncidentWarRoomPayload,
  type IncidentActionItemDto,
  type IncidentActionItemInput,
  type IncidentActionItemKind,
  type IncidentActionItemStatus,
  type IncidentPostmortemActionItemSummary,
  type IncidentPostmortemExportDto,
  type IncidentPostmortemLinkedResources,
  type IncidentPostmortemPayload,
  type IncidentPostmortemTimelineEntry,
  type IncidentSeverity,
  type IncidentWarRoomDetailDto,
  type IncidentWarRoomDto,
  type IncidentWarRoomEventDto,
  type IncidentWarRoomEventKind,
  type IncidentWarRoomListQuery,
  type IncidentWarRoomListResponseDto,
  type IncidentWarRoomStatus,
  type QuickAppendEventKind,
  type UpdateIncidentWarRoomPayload,
} from '../pages/incident-war-room/incidentWarRoomTypes';

export {
  INCIDENT_ACTION_ITEM_KINDS,
  INCIDENT_ACTION_ITEM_STATUSES,
  INCIDENT_SEVERITIES,
  INCIDENT_WAR_ROOM_EVENT_KINDS,
  INCIDENT_WAR_ROOM_STATUSES,
  QUICK_APPEND_EVENT_KINDS,
};

export type {
  CreateIncidentWarRoomEventPayload,
  CreateIncidentWarRoomPayload,
  IncidentActionItemDto,
  IncidentActionItemInput,
  IncidentActionItemKind,
  IncidentActionItemStatus,
  IncidentPostmortemActionItemSummary,
  IncidentPostmortemExportDto,
  IncidentPostmortemLinkedResources,
  IncidentPostmortemPayload,
  IncidentPostmortemTimelineEntry,
  IncidentSeverity,
  IncidentWarRoomDetailDto,
  IncidentWarRoomDto,
  IncidentWarRoomEventDto,
  IncidentWarRoomEventKind,
  IncidentWarRoomListQuery,
  IncidentWarRoomListResponseDto,
  IncidentWarRoomStatus,
  QuickAppendEventKind,
  UpdateIncidentWarRoomPayload,
};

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

/** `GET /incident-war-room` — list visible incident war rooms. */
export function listIncidentWarRooms(
  query: IncidentWarRoomListQuery = {},
  signal?: AbortSignal,
): Promise<IncidentWarRoomListResponseDto> {
  const params = pruneQueryParams({
    status: query.status,
    severity: query.severity,
    projectId: query.projectId,
    limit: query.limit,
  });
  return client.get<IncidentWarRoomListResponseDto>('/incident-war-room', {
    params,
    signal,
  });
}

/** `POST /incident-war-room` — open a new incident war room. */
export function createIncidentWarRoom(
  payload: CreateIncidentWarRoomPayload,
): Promise<IncidentWarRoomDetailDto> {
  return client.post<IncidentWarRoomDetailDto>('/incident-war-room', payload);
}

/** `GET /incident-war-room/:id` — fetch war-room detail and chronological timeline events. */
export function getIncidentWarRoom(
  id: string,
  signal?: AbortSignal,
): Promise<IncidentWarRoomDetailDto> {
  return client.get<IncidentWarRoomDetailDto>(
    `/incident-war-room/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** `PATCH /incident-war-room/:id` — update status, metadata, linked resources, or action items. */
export function updateIncidentWarRoom(
  id: string,
  payload: UpdateIncidentWarRoomPayload,
): Promise<IncidentWarRoomDetailDto> {
  return client.patch<IncidentWarRoomDetailDto>(
    `/incident-war-room/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `POST /incident-war-room/:id/events` — append a chronological timeline event. */
export function appendIncidentWarRoomEvent(
  id: string,
  payload: CreateIncidentWarRoomEventPayload,
): Promise<IncidentWarRoomEventDto> {
  return client.post<IncidentWarRoomEventDto>(
    `/incident-war-room/${encodeURIComponent(id)}/events`,
    payload,
  );
}

/** `POST /incident-war-room/:id/postmortem` — generate deterministic scrubbed auto-postmortem. */
export function exportIncidentPostmortem(
  id: string,
): Promise<IncidentPostmortemExportDto> {
  return client.post<IncidentPostmortemExportDto>(
    `/incident-war-room/${encodeURIComponent(id)}/postmortem`,
    {},
  );
}

export const incidentWarRoomApi = {
  list: listIncidentWarRooms,
  create: createIncidentWarRoom,
  get: getIncidentWarRoom,
  update: updateIncidentWarRoom,
  appendEvent: appendIncidentWarRoomEvent,
  exportPostmortem: exportIncidentPostmortem,
};
