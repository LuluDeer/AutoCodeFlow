/**
 * Scheduled Proactive Briefings Studio API client (`/api/briefing-schedules`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/briefing-schedules/types.ts` and are re-exported strictly via `export type`
 * to maintain zero `check-web-type-drift` findings.
 */
import { client } from './client';
import {
  BRIEFING_CRON_PRESETS,
  BRIEFING_DEFAULT_TIMEZONE,
  BRIEFING_DEFAULT_WINDOW_HOURS,
  BRIEFING_DELIVERY_CHANNELS,
  BRIEFING_DIGEST_KINDS,
  BRIEFING_MAX_WINDOW_HOURS,
  BRIEFING_MIN_WINDOW_HOURS,
  BRIEFING_RUN_STATUSES,
  BRIEFING_WINDOW_HOUR_PRESETS,
  COMMON_BRIEFING_TIMEZONES,
  type BriefingCronPreset,
  type BriefingDeliveryChannel,
  type BriefingDigestKind,
  type BriefingDigestPreviewResponse,
  type BriefingRunStatus,
  type BriefingScheduleListResponse,
  type BriefingScheduleRunNowResponse,
  type BriefingScheduleView,
  type CreateBriefingSchedulePayload,
  type DeleteBriefingScheduleResponse,
  type ListBriefingSchedulesQuery,
  type UpdateBriefingSchedulePayload,
} from '../pages/briefing-schedules/types';

export {
  BRIEFING_CRON_PRESETS,
  BRIEFING_DEFAULT_TIMEZONE,
  BRIEFING_DEFAULT_WINDOW_HOURS,
  BRIEFING_DELIVERY_CHANNELS,
  BRIEFING_DIGEST_KINDS,
  BRIEFING_MAX_WINDOW_HOURS,
  BRIEFING_MIN_WINDOW_HOURS,
  BRIEFING_RUN_STATUSES,
  BRIEFING_WINDOW_HOUR_PRESETS,
  COMMON_BRIEFING_TIMEZONES,
};

export type {
  BriefingCronPreset,
  BriefingDeliveryChannel,
  BriefingDigestKind,
  BriefingDigestPreviewResponse,
  BriefingRunStatus,
  BriefingScheduleListResponse,
  BriefingScheduleRunNowResponse,
  BriefingScheduleView,
  CreateBriefingSchedulePayload,
  DeleteBriefingScheduleResponse,
  ListBriefingSchedulesQuery,
  UpdateBriefingSchedulePayload,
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

/** `GET /briefing-schedules` — list scheduled proactive briefings. */
export function listBriefingSchedules(
  query: ListBriefingSchedulesQuery = {},
  signal?: AbortSignal,
): Promise<BriefingScheduleListResponse> {
  const params = pruneQueryParams({
    digestKind: query.digestKind,
    deliveryChannel: query.deliveryChannel,
    enabled: query.enabled,
    projectId: query.projectId,
    limit: query.limit,
    offset: query.offset,
  });
  return client.get<BriefingScheduleListResponse>('/briefing-schedules', {
    params,
    signal,
  });
}

/** `POST /briefing-schedules` — create a briefing schedule (ADMIN). */
export function createBriefingSchedule(
  payload: CreateBriefingSchedulePayload,
): Promise<BriefingScheduleView> {
  return client.post<BriefingScheduleView>('/briefing-schedules', payload);
}

/** `PATCH /briefing-schedules/:id` — update a briefing schedule (ADMIN). */
export function updateBriefingSchedule(
  id: string,
  payload: UpdateBriefingSchedulePayload,
): Promise<BriefingScheduleView> {
  return client.patch<BriefingScheduleView>(
    `/briefing-schedules/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `DELETE /briefing-schedules/:id` — delete a briefing schedule (ADMIN). */
export function deleteBriefingSchedule(
  id: string,
): Promise<DeleteBriefingScheduleResponse> {
  return client.delete<DeleteBriefingScheduleResponse>(
    `/briefing-schedules/${encodeURIComponent(id)}`,
  );
}

/** `POST /briefing-schedules/:id/preview` — zero-side-effect dry-run preview. */
export function previewBriefingSchedule(
  id: string,
  signal?: AbortSignal,
): Promise<BriefingDigestPreviewResponse> {
  return client.post<BriefingDigestPreviewResponse>(
    `/briefing-schedules/${encodeURIComponent(id)}/preview`,
    {},
    { signal },
  );
}

/** `POST /briefing-schedules/:id/run-now` — execute immediate delivery (ADMIN). */
export function runBriefingScheduleNow(
  id: string,
): Promise<BriefingScheduleRunNowResponse> {
  return client.post<BriefingScheduleRunNowResponse>(
    `/briefing-schedules/${encodeURIComponent(id)}/run-now`,
    {},
  );
}

export const briefingSchedulesApi = {
  list: listBriefingSchedules,
  create: createBriefingSchedule,
  update: updateBriefingSchedule,
  remove: deleteBriefingSchedule,
  preview: previewBriefingSchedule,
  runNow: runBriefingScheduleNow,
};
