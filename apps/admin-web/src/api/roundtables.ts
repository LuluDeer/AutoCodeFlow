/**
 * Multi-Employee Structured Roundtable API client (`/api/roundtables`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `pages/roundtables/roundtablesTypes.ts` and are re-exported strictly via
 * `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  ROUNDTABLE_ACTION_PRIORITIES,
  ROUNDTABLE_DEFAULT_MAX_ROUNDS,
  ROUNDTABLE_DISPATCH_STATUSES,
  ROUNDTABLE_MAX_PARTICIPANTS,
  ROUNDTABLE_MAX_ROUNDS,
  ROUNDTABLE_MIN_PARTICIPANTS,
  ROUNDTABLE_MIN_ROUNDS,
  ROUNDTABLE_MODERATOR_MODES,
  ROUNDTABLE_ROOM_STATUSES,
  ROUNDTABLE_SPEAKER_TYPES,
  ROUNDTABLE_TURN_STANCES,
  TECHNICAL_ROLE_PRESETS,
  type ConcludeRoundtablePayload,
  type ConcludeRoundtableResponseDto,
  type CreateRoundtableParticipantInput,
  type CreateRoundtablePayload,
  type DelegateRoundtableActionItemPayload,
  type DelegateRoundtableActionItemResponseDto,
  type GetRoundtableMinutesResponseDto,
  type PostRoundtableMessagePayload,
  type PostRoundtableMessageResponseDto,
  type RoundtableActionItemDelegationDto,
  type RoundtableActionPriority,
  type RoundtableDelegationStatus,
  type RoundtableDispatchStatus,
  type RoundtableMinutesActionItemDto,
  type RoundtableMinutesDto,
  type RoundtableMinutesParticipantStatDto,
  type RoundtableModeratorMode,
  type RoundtableParticipantDto,
  type RoundtableRoomDetailDto,
  type RoundtableRoomListQuery,
  type RoundtableRoomListResponseDto,
  type RoundtableRoomStatus,
  type RoundtableRoomSummaryDto,
  type RoundtableSpeakerType,
  type RoundtableTurnDto,
  type RoundtableTurnStance,
} from '../pages/roundtables/roundtablesTypes';

export {
  ROUNDTABLE_ACTION_PRIORITIES,
  ROUNDTABLE_DEFAULT_MAX_ROUNDS,
  ROUNDTABLE_DISPATCH_STATUSES,
  ROUNDTABLE_MAX_PARTICIPANTS,
  ROUNDTABLE_MAX_ROUNDS,
  ROUNDTABLE_MIN_PARTICIPANTS,
  ROUNDTABLE_MIN_ROUNDS,
  ROUNDTABLE_MODERATOR_MODES,
  ROUNDTABLE_ROOM_STATUSES,
  ROUNDTABLE_SPEAKER_TYPES,
  ROUNDTABLE_TURN_STANCES,
  TECHNICAL_ROLE_PRESETS,
};

export type {
  ConcludeRoundtablePayload,
  ConcludeRoundtableResponseDto,
  CreateRoundtableParticipantInput,
  CreateRoundtablePayload,
  DelegateRoundtableActionItemPayload,
  DelegateRoundtableActionItemResponseDto,
  GetRoundtableMinutesResponseDto,
  PostRoundtableMessagePayload,
  PostRoundtableMessageResponseDto,
  RoundtableActionItemDelegationDto,
  RoundtableActionPriority,
  RoundtableDelegationStatus,
  RoundtableDispatchStatus,
  RoundtableMinutesActionItemDto,
  RoundtableMinutesDto,
  RoundtableMinutesParticipantStatDto,
  RoundtableModeratorMode,
  RoundtableParticipantDto,
  RoundtableRoomDetailDto,
  RoundtableRoomListQuery,
  RoundtableRoomListResponseDto,
  RoundtableRoomStatus,
  RoundtableRoomSummaryDto,
  RoundtableSpeakerType,
  RoundtableTurnDto,
  RoundtableTurnStance,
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

/** `GET /roundtables` — list visible structured roundtables. */
export function listRoundtables(
  query: RoundtableRoomListQuery = {},
  signal?: AbortSignal,
): Promise<RoundtableRoomListResponseDto> {
  const params = pruneQueryParams({
    status: query.status,
    projectId: query.projectId,
    moderatorMode: query.moderatorMode,
    limit: query.limit,
  });
  return client.get<RoundtableRoomListResponseDto>('/roundtables', {
    params,
    signal,
  });
}

/** `POST /roundtables` — create a new structured roundtable room. */
export function createRoundtable(
  payload: CreateRoundtablePayload,
): Promise<RoundtableRoomDetailDto> {
  return client.post<RoundtableRoomDetailDto>('/roundtables', payload);
}

/** `GET /roundtables/:id` — fetch roundtable room detail, participants, turns, and minutes. */
export function getRoundtable(
  id: string,
  signal?: AbortSignal,
): Promise<RoundtableRoomDetailDto> {
  return client.get<RoundtableRoomDetailDto>(
    `/roundtables/${encodeURIComponent(id)}`,
    { signal },
  );
}

/** `POST /roundtables/:id/messages` — post an operator turn and dispatch digital employee replies. */
export function postRoundtableMessage(
  id: string,
  payload: PostRoundtableMessagePayload,
): Promise<PostRoundtableMessageResponseDto> {
  return client.post<PostRoundtableMessageResponseDto>(
    `/roundtables/${encodeURIComponent(id)}/messages`,
    payload,
  );
}

/** `POST /roundtables/:id/conclude` — conclude an active roundtable and persist SHA-256 minutes. */
export function concludeRoundtable(
  id: string,
  payload: ConcludeRoundtablePayload = {},
): Promise<ConcludeRoundtableResponseDto> {
  return client.post<ConcludeRoundtableResponseDto>(
    `/roundtables/${encodeURIComponent(id)}/conclude`,
    payload,
  );
}

/** `GET /roundtables/:id/minutes` — fetch persisted decision minutes or live preview. */
export function getRoundtableMinutes(
  id: string,
  signal?: AbortSignal,
): Promise<GetRoundtableMinutesResponseDto> {
  return client.get<GetRoundtableMinutesResponseDto>(
    `/roundtables/${encodeURIComponent(id)}/minutes`,
    { signal },
  );
}

/** `POST /roundtables/:id/archive` — archive a roundtable room. */
export function archiveRoundtable(id: string): Promise<RoundtableRoomDetailDto> {
  return client.post<RoundtableRoomDetailDto>(
    `/roundtables/${encodeURIComponent(id)}/archive`,
  );
}

/**
 * `POST /roundtables/:id/conclusions/:conclusionId/action-items/:itemId/delegate`
 * — convert a persisted Decision Minutes action item into a pending delegation.
 * Idempotent: repeated calls return the same delegation id.
 */
export function delegateRoundtableActionItem(
  roomId: string,
  conclusionId: string,
  itemId: string,
  payload: DelegateRoundtableActionItemPayload = {},
): Promise<DelegateRoundtableActionItemResponseDto> {
  return client.post<DelegateRoundtableActionItemResponseDto>(
    `/roundtables/${encodeURIComponent(roomId)}/conclusions/${encodeURIComponent(conclusionId)}/action-items/${encodeURIComponent(itemId)}/delegate`,
    payload,
  );
}

export const roundtablesApi = {
  list: listRoundtables,
  create: createRoundtable,
  get: getRoundtable,
  postMessage: postRoundtableMessage,
  conclude: concludeRoundtable,
  getMinutes: getRoundtableMinutes,
  archive: archiveRoundtable,
  delegateActionItem: delegateRoundtableActionItem,
};
