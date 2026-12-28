/**
 * Digital Employee 24x7 Shift Roster & Automated Handoff Briefing API client
 * (`/api/shift-roster/*`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/shift-roster/shiftRosterTypes.ts` and are re-exported strictly via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  ALL_DAYS_OF_WEEK,
  COMMON_TIMEZONES,
  COVERAGE_CELL_STATUSES,
  DEFAULT_HANDOFF_WINDOW_HOURS,
  DEFAULT_WEEKDAYS,
  GRID_DAY_ORDER,
  HANDOFF_CHANNEL_PRESETS,
  HANDOFF_CHECKLIST_CATEGORIES,
  HANDOFF_RISK_LEVELS,
  HOURS_OF_DAY,
  MAX_HANDOFF_WINDOW_HOURS,
  MIN_HANDOFF_WINDOW_HOURS,
  SHIFT_OVERLOAD_WEEKLY_HOURS,
  SHIFT_ROLE_SLOTS,
  type CoverageCellShiftRef,
  type CoverageCellStatus,
  type CoverageGapRangeDto,
  type CoverageOverlapRangeDto,
  type CreateShiftRosterPayload,
  type DeleteShiftRosterResponseDto,
  type GenerateHandoffBriefPayload,
  type HandoffActionChecklistItemDto,
  type HandoffBriefEmployeeRef,
  type HandoffChecklistCategory,
  type HandoffDutyItemDto,
  type HandoffFailedRunDto,
  type HandoffOpenIncidentDto,
  type HandoffPendingApprovalDto,
  type HandoffRiskLevel,
  type ListHandoffBriefsQuery,
  type ShiftCoverageCellDto,
  type ShiftCoverageQuery,
  type ShiftCoverageResponseDto,
  type ShiftEmployeeLoadDto,
  type ShiftHandoffBriefDto,
  type ShiftHandoffBriefJsonDto,
  type ShiftHandoffBriefListResponseDto,
  type ShiftRoleSlot,
  type ShiftRosterDto,
  type ShiftRosterListQuery,
  type ShiftRosterListResponseDto,
  type UpdateShiftRosterPayload,
} from '../pages/shift-roster/shiftRosterTypes';

export {
  ALL_DAYS_OF_WEEK,
  COMMON_TIMEZONES,
  COVERAGE_CELL_STATUSES,
  DEFAULT_HANDOFF_WINDOW_HOURS,
  DEFAULT_WEEKDAYS,
  GRID_DAY_ORDER,
  HANDOFF_CHANNEL_PRESETS,
  HANDOFF_CHECKLIST_CATEGORIES,
  HANDOFF_RISK_LEVELS,
  HOURS_OF_DAY,
  MAX_HANDOFF_WINDOW_HOURS,
  MIN_HANDOFF_WINDOW_HOURS,
  SHIFT_OVERLOAD_WEEKLY_HOURS,
  SHIFT_ROLE_SLOTS,
};

export type {
  CoverageCellShiftRef,
  CoverageCellStatus,
  CoverageGapRangeDto,
  CoverageOverlapRangeDto,
  CreateShiftRosterPayload,
  DeleteShiftRosterResponseDto,
  GenerateHandoffBriefPayload,
  HandoffActionChecklistItemDto,
  HandoffBriefEmployeeRef,
  HandoffChecklistCategory,
  HandoffDutyItemDto,
  HandoffFailedRunDto,
  HandoffOpenIncidentDto,
  HandoffPendingApprovalDto,
  HandoffRiskLevel,
  ListHandoffBriefsQuery,
  ShiftCoverageCellDto,
  ShiftCoverageQuery,
  ShiftCoverageResponseDto,
  ShiftEmployeeLoadDto,
  ShiftHandoffBriefDto,
  ShiftHandoffBriefJsonDto,
  ShiftHandoffBriefListResponseDto,
  ShiftRoleSlot,
  ShiftRosterDto,
  ShiftRosterListQuery,
  ShiftRosterListResponseDto,
  UpdateShiftRosterPayload,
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

/** `GET /shift-roster/shifts` — list digital employee shift rosters. */
export function listShiftRosters(
  query: ShiftRosterListQuery = {},
  signal?: AbortSignal,
): Promise<ShiftRosterListResponseDto> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    employeeId: query.employeeId,
    roleSlot: query.roleSlot,
    enabled:
      typeof query.enabled === 'boolean' ? String(query.enabled) : undefined,
    limit: query.limit,
  });
  return client.get<ShiftRosterListResponseDto>('/shift-roster/shifts', {
    params,
    signal,
  });
}

/** `POST /shift-roster/shifts` — create a digital employee shift roster (ADMIN). */
export function createShiftRoster(
  payload: CreateShiftRosterPayload,
): Promise<ShiftRosterDto> {
  return client.post<ShiftRosterDto>('/shift-roster/shifts', payload);
}

/** `PATCH /shift-roster/shifts/:id` — update an existing shift roster (ADMIN). */
export function updateShiftRoster(
  id: string,
  payload: UpdateShiftRosterPayload,
): Promise<ShiftRosterDto> {
  return client.patch<ShiftRosterDto>(
    `/shift-roster/shifts/${encodeURIComponent(id)}`,
    payload,
  );
}

/** `DELETE /shift-roster/shifts/:id` — delete a shift roster (ADMIN). */
export function deleteShiftRoster(
  id: string,
): Promise<DeleteShiftRosterResponseDto> {
  return client.delete<DeleteShiftRosterResponseDto>(
    `/shift-roster/shifts/${encodeURIComponent(id)}`,
  );
}

/** `GET /shift-roster/coverage` — compute 7x24 coverage gap & overlap radar. */
export function getShiftCoverage(
  query: ShiftCoverageQuery = {},
  signal?: AbortSignal,
): Promise<ShiftCoverageResponseDto> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    timezone: query.timezone,
    roleSlot: query.roleSlot,
    referenceDate: query.referenceDate,
  });
  return client.get<ShiftCoverageResponseDto>('/shift-roster/coverage', {
    params,
    signal,
  });
}

/** `POST /shift-roster/handoff-briefs/generate` — generate & persist shift handoff briefing. */
export function generateShiftHandoffBrief(
  payload: GenerateHandoffBriefPayload,
): Promise<ShiftHandoffBriefDto> {
  return client.post<ShiftHandoffBriefDto>(
    '/shift-roster/handoff-briefs/generate',
    payload,
  );
}

/** `GET /shift-roster/handoff-briefs` — list saved shift handoff briefings. */
export function listShiftHandoffBriefs(
  query: ListHandoffBriefsQuery = {},
  signal?: AbortSignal,
): Promise<ShiftHandoffBriefListResponseDto> {
  const params = pruneQueryParams({
    projectId: query.projectId,
    incomingEmployeeId: query.incomingEmployeeId,
    outgoingEmployeeId: query.outgoingEmployeeId,
    limit: query.limit,
  });
  return client.get<ShiftHandoffBriefListResponseDto>(
    '/shift-roster/handoff-briefs',
    {
      params,
      signal,
    },
  );
}

export const shiftRosterApi = {
  listShifts: listShiftRosters,
  createShift: createShiftRoster,
  updateShift: updateShiftRoster,
  deleteShift: deleteShiftRoster,
  getCoverage: getShiftCoverage,
  generateHandoffBrief: generateShiftHandoffBrief,
  listHandoffBriefs: listShiftHandoffBriefs,
};
