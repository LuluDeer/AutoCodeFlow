/**
 * Multi-Employee Structured Roundtable domain types, constants, and pure helpers.
 *
 * Mirrors the `/api/roundtables` backend DTOs 1:1.
 * All interface and type alias declarations live in this file (and are re-exported
 * strictly via `export type` from `apps/admin-web/src/api/roundtables.ts`) so that
 * `scripts/check-web-type-drift.mjs` remains at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const ROUNDTABLE_MODERATOR_MODES = [
  'mention',
  'round_robin',
  'debate',
] as const;
export type RoundtableModeratorMode =
  (typeof ROUNDTABLE_MODERATOR_MODES)[number];

export const ROUNDTABLE_ROOM_STATUSES = [
  'active',
  'concluded',
  'archived',
] as const;
export type RoundtableRoomStatus = (typeof ROUNDTABLE_ROOM_STATUSES)[number];

export const ROUNDTABLE_DISPATCH_STATUSES = [
  'idle',
  'queued',
  'speaking',
  'replied',
  'failed',
] as const;
export type RoundtableDispatchStatus =
  (typeof ROUNDTABLE_DISPATCH_STATUSES)[number];

export const ROUNDTABLE_SPEAKER_TYPES = [
  'human',
  'employee',
  'moderator',
] as const;
export type RoundtableSpeakerType = (typeof ROUNDTABLE_SPEAKER_TYPES)[number];

export const ROUNDTABLE_TURN_STANCES = [
  'support',
  'concern',
  'proposal',
  'neutral',
] as const;
export type RoundtableTurnStance = (typeof ROUNDTABLE_TURN_STANCES)[number];

export const ROUNDTABLE_ACTION_PRIORITIES = ['high', 'medium', 'low'] as const;
export type RoundtableActionPriority =
  (typeof ROUNDTABLE_ACTION_PRIORITIES)[number];

export const ROUNDTABLE_MIN_PARTICIPANTS = 2;
export const ROUNDTABLE_MAX_PARTICIPANTS = 6;
export const ROUNDTABLE_MIN_ROUNDS = 1;
export const ROUNDTABLE_MAX_ROUNDS = 12;
export const ROUNDTABLE_DEFAULT_MAX_ROUNDS = 6;

export interface RoundtableParticipantDto {
  id: string;
  roomId: string;
  employeeId: string;
  roleLabel: string;
  displayName: string;
  dispatchStatus: RoundtableDispatchStatus;
  lastLatencyMs: number | null;
  turnCount: number;
  sortOrder: number;
  createdAt: string;
}

export interface RoundtableTurnDto {
  id: string;
  roomId: string;
  roundNo: number;
  speakerType: RoundtableSpeakerType;
  speakerUserId: number | null;
  employeeId: string | null;
  speakerLabel: string;
  content: string;
  mentionedEmployeeIds: string[];
  stance: RoundtableTurnStance;
  createdAt: string;
}

export interface RoundtableMinutesActionItemDto {
  id: string;
  title: string;
  ownerEmployeeId: string | null;
  ownerLabel: string;
  priority: RoundtableActionPriority;
  sourceTurnId: string | null;
}

/** 行动项 → 委派单链接状态（与后端委派五态同值）。 */
export type RoundtableDelegationStatus =
  | 'pending'
  | 'accepted'
  | 'completed'
  | 'rejected'
  | 'cancelled';

/** 圆桌行动项已生成的委派链接（徽标 / 双端互跳）。 */
export interface RoundtableActionItemDelegationDto {
  actionItemId: string;
  delegationId: string;
  status: RoundtableDelegationStatus | string;
  projectId: string | null;
  turnId: string | null;
}

export interface DelegateRoundtableActionItemPayload {
  fromEmployeeId?: string;
}

export interface DelegateRoundtableActionItemResponseDto {
  delegationId: string;
  delegationStatus: RoundtableDelegationStatus | string;
  roomId: string;
  actionItemId: string;
  conclusionId: string;
  projectId: string | null;
  alreadyDelegated: boolean;
}

export interface RoundtableMinutesParticipantStatDto {
  employeeId: string;
  displayName: string;
  roleLabel: string;
  turnCount: number;
  dispatchStatus: RoundtableDispatchStatus;
  lastLatencyMs: number | null;
  stances: {
    support: number;
    concern: number;
    proposal: number;
    neutral: number;
  };
}

export interface RoundtableMinutesDto {
  schemaVersion: 'roundtable-minutes.v1';
  roomId: string;
  title: string;
  topic: string;
  moderatorMode: RoundtableModeratorMode;
  roundsCompleted: number;
  generatedAt: string;
  summary: string;
  consensus: string[];
  dissents: string[];
  risks: string[];
  actionItems: RoundtableMinutesActionItemDto[];
  participantStats: RoundtableMinutesParticipantStatDto[];
  markdown: string;
  contentSha256: string;
  scrubbed: true;
}

export interface RoundtableRoomSummaryDto {
  id: string;
  projectId: string | null;
  title: string;
  topic: string;
  moderatorMode: RoundtableModeratorMode;
  maxRounds: number;
  currentRound: number;
  status: RoundtableRoomStatus;
  minutesSha256: string | null;
  createdBy: number | null;
  concludedAt: string | null;
  createdAt: string;
  updatedAt: string;
  participantCount: number;
  turnCount: number;
  participants: RoundtableParticipantDto[];
}

export interface RoundtableRoomDetailDto extends RoundtableRoomSummaryDto {
  turns: RoundtableTurnDto[];
  minutes: RoundtableMinutesDto | null;
  /** 行动项已生成的委派链接（未委派时后端返回空数组 / 旧响应可能缺省）。 */
  actionItemDelegations?: RoundtableActionItemDelegationDto[];
}

export interface RoundtableRoomListQuery {
  status?: RoundtableRoomStatus;
  projectId?: string;
  moderatorMode?: RoundtableModeratorMode;
  limit?: number;
}

export interface RoundtableRoomListResponseDto {
  items: RoundtableRoomSummaryDto[];
  total: number;
}

export interface CreateRoundtableParticipantInput {
  employeeId: string;
  roleLabel: string;
  displayName?: string;
  sortOrder?: number;
}

export interface CreateRoundtablePayload {
  title: string;
  topic: string;
  projectId?: string | null;
  moderatorMode?: RoundtableModeratorMode;
  maxRounds?: number;
  participants: CreateRoundtableParticipantInput[];
}

export interface PostRoundtableMessagePayload {
  content: string;
  mentionedEmployeeIds?: string[];
  stance?: RoundtableTurnStance;
}

export interface PostRoundtableMessageResponseDto {
  room: RoundtableRoomSummaryDto;
  humanTurn: RoundtableTurnDto;
  dispatchedTurns: RoundtableTurnDto[];
  participants: RoundtableParticipantDto[];
  roundNo: number;
  maxRoundsReached: boolean;
}

export interface ConcludeRoundtablePayload {
  closingNote?: string;
}

export interface ConcludeRoundtableResponseDto {
  room: RoundtableRoomDetailDto;
  minutes: RoundtableMinutesDto;
  minutesSha256: string;
}

export interface GetRoundtableMinutesResponseDto {
  roomId: string;
  status: RoundtableRoomStatus;
  persisted: boolean;
  minutesSha256: string;
  minutes: RoundtableMinutesDto;
  actionItemDelegations?: RoundtableActionItemDelegationDto[];
}

export type StatusFilterValue = 'all' | RoundtableRoomStatus;

export interface RoundGroup {
  roundNo: number;
  turns: RoundtableTurnDto[];
}

/** Engineering role presets for incident / release / security roundtables. */
export const TECHNICAL_ROLE_PRESETS = [
  'SRE Lead',
  'Release Engineer',
  'Security Auditor',
  'DB Architect',
  'Platform Ops',
  'QA Verifier',
] as const;

export function roomStatusLabel(status: RoundtableRoomStatus, bi: BiFn): string {
  switch (status) {
    case 'active':
      return bi('进行中', 'Active');
    case 'concluded':
      return bi('已结案', 'Concluded');
    case 'archived':
      return bi('已归档', 'Archived');
  }
}

export function roomStatusTagColor(status: RoundtableRoomStatus): string {
  switch (status) {
    case 'active':
      return 'processing';
    case 'concluded':
      return 'success';
    case 'archived':
      return 'default';
  }
}

export function moderatorModeLabel(
  mode: RoundtableModeratorMode,
  bi: BiFn,
): string {
  switch (mode) {
    case 'mention':
      return bi('定向点名', 'Mention');
    case 'round_robin':
      return bi('轮流发言', 'Round Robin');
    case 'debate':
      return bi('多方辩论', 'Debate');
  }
}

export function moderatorModeDescription(
  mode: RoundtableModeratorMode,
  bi: BiFn,
): string {
  switch (mode) {
    case 'mention':
      return bi(
        '仅被 @ 点名的数字员工响应，适合定向技术排查。',
        'Only @mentioned digital employees respond; ideal for targeted triage.',
      );
    case 'round_robin':
      return bi(
        '按座席顺序逐一发言，确保各岗位完整表态。',
        'Every seated digital employee speaks in turn order for complete coverage.',
      );
    case 'debate':
      return bi(
        '支持与质疑双视角交锋，适合发布评审与架构权衡。',
        'Structured pro/con critique across specialists for release and architecture decisions.',
      );
  }
}

export function dispatchStatusLabel(
  status: RoundtableDispatchStatus,
  bi: BiFn,
): string {
  switch (status) {
    case 'idle':
      return bi('待命', 'Idle');
    case 'queued':
      return bi('排队中', 'Queued');
    case 'speaking':
      return bi('发言中', 'Speaking');
    case 'replied':
      return bi('已回复', 'Replied');
    case 'failed':
      return bi('失败', 'Failed');
  }
}

export function stanceLabel(stance: RoundtableTurnStance, bi: BiFn): string {
  switch (stance) {
    case 'support':
      return bi('支持', 'Support');
    case 'concern':
      return bi('风险关切', 'Concern');
    case 'proposal':
      return bi('行动建议', 'Proposal');
    case 'neutral':
      return bi('中立陈述', 'Neutral');
  }
}

export function speakerTypeLabel(
  speakerType: RoundtableSpeakerType,
  bi: BiFn,
): string {
  switch (speakerType) {
    case 'human':
      return bi('值班工程师', 'Operator');
    case 'employee':
      return bi('数字员工', 'Digital Employee');
    case 'moderator':
      return bi('主持编排', 'Moderator');
  }
}

export function priorityLabel(
  priority: RoundtableActionPriority,
  bi: BiFn,
): string {
  switch (priority) {
    case 'high':
      return bi('高优先级', 'High');
    case 'medium':
      return bi('中优先级', 'Medium');
    case 'low':
      return bi('低优先级', 'Low');
  }
}

export function formatShortSha256(hash: string | null | undefined): string {
  if (!hash) return '—';
  const trimmed = hash.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 12)}...${trimmed.slice(-4)}`;
}

export function sanitizeDownloadFilename(raw: string | null | undefined): string {
  const safe = typeof raw === 'string' ? raw : '';
  const slug = safe
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return slug || 'roundtable-minutes';
}

export function canManageRoundtable(
  room: Pick<RoundtableRoomSummaryDto, 'createdBy'> | null | undefined,
  currentUserId: number | null | undefined,
  isAdmin: boolean,
): boolean {
  if (!room) return false;
  if (isAdmin) return true;
  if (currentUserId != null && room.createdBy != null) {
    return room.createdBy === currentUserId;
  }
  return false;
}

/**
 * Group chronological turns by `roundNo` in ascending order while preserving
 * intra-round order.
 */
export function groupTurnsByRound(
  turns: readonly RoundtableTurnDto[] | null | undefined,
): RoundGroup[] {
  if (!Array.isArray(turns)) return [];
  const ordered = [...turns].sort((a, b) => {
    if (a.roundNo !== b.roundNo) return a.roundNo - b.roundNo;
    return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
  });
  const groups: RoundGroup[] = [];
  for (const turn of ordered) {
    const last = groups[groups.length - 1];
    if (last && last.roundNo === turn.roundNo) {
      last.turns.push(turn);
    } else {
      groups.push({ roundNo: turn.roundNo, turns: [turn] });
    }
  }
  return groups;
}

/**
 * Resolve which participants are expected to be dispatched for a composer send,
 * used purely to render honest optimistic `speaking` / `queued` indicators in the
 * sticky dispatch strip while `POST /roundtables/:id/messages` is in flight.
 */
export function resolveExpectedDispatchIds(
  room: Pick<RoundtableRoomSummaryDto, 'moderatorMode'>,
  participants: readonly RoundtableParticipantDto[] | null | undefined,
  draftContent: string,
  explicitMentionIds: readonly string[],
): string[] {
  if (!Array.isArray(participants) || participants.length === 0) return [];
  const sorted = [...participants].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  if (room.moderatorMode === 'round_robin' || room.moderatorMode === 'debate') {
    return sorted.map((p) => p.employeeId);
  }
  const mentioned = new Set<string>(Array.isArray(explicitMentionIds) ? explicitMentionIds : []);
  const lower = (typeof draftContent === 'string' ? draftContent : '').toLowerCase();
  for (const p of sorted) {
    const tokens = [
      `@${(p.displayName ?? '').toLowerCase()}`,
      `@${(p.roleLabel ?? '').toLowerCase()}`,
      `@${(p.employeeId ?? '').toLowerCase()}`,
    ];
    if (tokens.some((tok) => tok.length > 1 && lower.includes(tok))) {
      mentioned.add(p.employeeId);
    }
  }
  if (mentioned.size === 0 && sorted.length > 0) {
    return sorted.map((p) => p.employeeId);
  }
  return sorted.filter((p) => mentioned.has(p.employeeId)).map((p) => p.employeeId);
}

/**
 * Insert `@DisplayName ` cleanly at the end of a draft string without duplicating
 * adjacent spaces.
 */
export function appendMentionToDraft(draft: string, displayName: string): string {
  const token = `@${(typeof displayName === 'string' ? displayName : '').trim()}`;
  const trimmedEnd = (typeof draft === 'string' ? draft : '').trimEnd();
  if (!trimmedEnd) return `${token} `;
  return `${trimmedEnd} ${token} `;
}

/** 行动项委派链接的状态徽标文案（i18n 键，中英成对）。 */
export function delegationStatusLabel(
  status: string,
  t: (key: string) => string,
): string {
  switch (status) {
    case 'pending':
      return t('roundtableDelegation.status.pending');
    case 'accepted':
      return t('roundtableDelegation.status.accepted');
    case 'completed':
      return t('roundtableDelegation.status.completed');
    case 'rejected':
      return t('roundtableDelegation.status.rejected');
    case 'cancelled':
      return t('roundtableDelegation.status.cancelled');
    default:
      return status;
  }
}
