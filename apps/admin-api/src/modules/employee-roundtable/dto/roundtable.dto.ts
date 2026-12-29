import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

import {
  ROUNDTABLE_DISPATCH_STATUSES,
  ROUNDTABLE_MODERATOR_MODES,
  ROUNDTABLE_ROOM_STATUSES,
  type RoundtableDispatchStatus,
  type RoundtableModeratorMode,
  type RoundtableRoomStatus,
} from "../entities/roundtable-room.entity";
import {
  ROUNDTABLE_SPEAKER_TYPES,
  ROUNDTABLE_TURN_STANCES,
  type RoundtableSpeakerType,
  type RoundtableTurnStance,
} from "../entities/roundtable-turn.entity";
import {
  ROUNDTABLE_LISTEN_MODES,
  ROUNDTABLE_NOTIFICATION_LEVELS,
  type RoundtableListenMode,
  type RoundtableNotificationLevel,
} from "../entities/roundtable-participant.entity";

export const DEFAULT_ROUNDTABLE_LIST_LIMIT = 50;
export const MAX_ROUNDTABLE_LIST_LIMIT = 200;
export const DEFAULT_ROUNDTABLE_MAX_ROUNDS = 6;
export const MIN_ROUNDTABLE_MAX_ROUNDS = 1;
export const MAX_ROUNDTABLE_MAX_ROUNDS = 20;
export const MIN_ROUNDTABLE_PARTICIPANTS = 2;
export const MAX_ROUNDTABLE_PARTICIPANTS = 6;
export const MAX_ROUNDTABLE_TITLE_LENGTH = 200;
export const MAX_ROUNDTABLE_TOPIC_LENGTH = 4000;
export const MAX_ROUNDTABLE_ROLE_LABEL_LENGTH = 80;
export const MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH = 120;
export const MAX_ROUNDTABLE_SPEAKER_LABEL_LENGTH = 120;
export const MAX_ROUNDTABLE_TURN_CONTENT_LENGTH = 8000;
export const MAX_ROUNDTABLE_CLOSING_NOTE_LENGTH = 2000;
export const ROUNDTABLE_MINUTES_SCHEMA_VERSION =
  "roundtable-minutes.v1" as const;

function emptyStringToUndefined({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
}

function toOptionalPositiveInt({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

// ─── Input DTOs ─────────────────────────────────────────────────────────────

export class CreateRoundtableParticipantInputDto {
  @ApiProperty({
    format: "uuid",
    description: "Participating digital employee UUID",
  })
  @IsUuidShape()
  employeeId: string;

  @ApiProperty({
    description:
      "Role perspective inside the roundtable (e.g. SRE Lead, Security Reviewer, DBA)",
    maxLength: MAX_ROUNDTABLE_ROLE_LABEL_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  roleLabel: string;

  @ApiPropertyOptional({
    description:
      "Optional display name (falls back to Employee.name or roleLabel when omitted)",
    maxLength: MAX_ROUNDTABLE_DISPLAY_NAME_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  displayName?: string;

  @ApiPropertyOptional({
    description: "Optional 0-indexed seating order",
    minimum: 0,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  sortOrder?: number;
}

export class CreateRoundtableRoomDto {
  @ApiProperty({
    description: "Concise roundtable title (1..200 chars after redaction)",
    maxLength: MAX_ROUNDTABLE_TITLE_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  title: string;

  @ApiProperty({
    description:
      "Technical incident, release readiness, or security decision topic (scrubbed)",
    maxLength: MAX_ROUNDTABLE_TOPIC_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32_768)
  topic: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "Optional project scope UUID (non-ADMIN must hold editor/admin role in the project)",
  })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    enum: ROUNDTABLE_MODERATOR_MODES,
    default: "mention",
    description: "Moderator dispatch mode (mention | round_robin | debate)",
  })
  @IsOptional()
  @IsIn(ROUNDTABLE_MODERATOR_MODES)
  moderatorMode?: RoundtableModeratorMode;

  @ApiPropertyOptional({
    default: DEFAULT_ROUNDTABLE_MAX_ROUNDS,
    minimum: MIN_ROUNDTABLE_MAX_ROUNDS,
    maximum: MAX_ROUNDTABLE_MAX_ROUNDS,
    description: "Maximum bounded rounds before room must conclude (1..20)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_ROUNDTABLE_MAX_ROUNDS)
  @Max(MAX_ROUNDTABLE_MAX_ROUNDS)
  maxRounds?: number;

  @ApiProperty({
    type: [CreateRoundtableParticipantInputDto],
    minItems: MIN_ROUNDTABLE_PARTICIPANTS,
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description: "2..6 unique digital employees seated at this roundtable",
  })
  @IsArray()
  @ArrayMinSize(MIN_ROUNDTABLE_PARTICIPANTS)
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @ValidateNested({ each: true })
  @Type(() => CreateRoundtableParticipantInputDto)
  participants: CreateRoundtableParticipantInputDto[];
}

export class ListRoundtableRoomsQueryDto {
  @ApiPropertyOptional({
    enum: ROUNDTABLE_ROOM_STATUSES,
    description: "Filter by room lifecycle status",
  })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsIn(ROUNDTABLE_ROOM_STATUSES)
  status?: RoundtableRoomStatus;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter by project UUID",
  })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    enum: ROUNDTABLE_MODERATOR_MODES,
    description: "Filter by moderator dispatch mode",
  })
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsIn(ROUNDTABLE_MODERATOR_MODES)
  moderatorMode?: RoundtableModeratorMode;

  @ApiPropertyOptional({
    default: DEFAULT_ROUNDTABLE_LIST_LIMIT,
    minimum: 1,
    maximum: MAX_ROUNDTABLE_LIST_LIMIT,
    description: "Maximum rooms to return (1..200)",
  })
  @IsOptional()
  @Transform(toOptionalPositiveInt)
  @IsInt()
  @Min(1)
  @Max(MAX_ROUNDTABLE_LIST_LIMIT)
  limit?: number;
}

export class PostRoundtableMessageDto {
  @ApiProperty({
    description:
      "Human operator prompt or decision question (supports @mention targeting; scrubbed)",
    maxLength: MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32_768)
  content: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description:
      "Optional explicit employee UUIDs to mention (merged with @mentions parsed from content)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  mentionedEmployeeIds?: string[];

  @ApiPropertyOptional({
    enum: ROUNDTABLE_TURN_STANCES,
    default: "neutral",
    description: "Optional stance tag for the human message",
  })
  @IsOptional()
  @IsIn(ROUNDTABLE_TURN_STANCES)
  stance?: RoundtableTurnStance;
}

/**
 * 只读受众预览输入（`POST /api/roundtables/:id/recipients/preview`）。
 * 只做投影，不写库、不派发、不产生轮次。
 */
export class PreviewRoundtableRecipientsDto {
  @ApiPropertyOptional({
    description: "可选：草稿消息正文（用于解析 @displayName 提及；不落库）",
    maxLength: MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  message?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description: "可选：显式 @ 的员工 UUID（与正文解析合并）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  mentionedEmployeeIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description: "可选：显式收件人（空数组 = 仅告知不唤醒；未传 = 普通群发）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  toMemberIds?: string[];

  @ApiPropertyOptional({
    format: "uuid",
    description: "可选：回复目标消息的发送者成员 id",
  })
  @IsOptional()
  @IsUuidShape()
  replyToId?: string;

  @ApiPropertyOptional({
    description: "可选：私语（仅 whisperToMemberIds / toMemberIds 可见）",
  })
  @IsOptional()
  @IsBoolean()
  isWhisper?: boolean;

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description:
      "可选：私语显式收件人（isWhisper=true 时缺省复用 toMemberIds）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  whisperToMemberIds?: string[];

  @ApiPropertyOptional({
    description: "可选：显式 @all（正文中的 @all 也会被识别）",
  })
  @IsOptional()
  @IsBoolean()
  mentionAll?: boolean;

  @ApiPropertyOptional({ description: "可选：重要消息标记" })
  @IsOptional()
  @IsBoolean()
  important?: boolean;

  @ApiPropertyOptional({
    description: "可选：以哪个成员身份预览发送（缺省为当前登录用户）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  senderId?: string;
}

/**
 * R16：更新单个席位监听档位（`PATCH /api/roundtables/:id/participants/:employeeId`）。
 * 至少提供一项；取值由 @IsIn 钉死。
 */
export class UpdateRoundtableSeatDto {
  @ApiPropertyOptional({
    enum: ROUNDTABLE_LISTEN_MODES,
    description:
      "Seat listening mode: passive = only directed signals, active = also plain group messages",
  })
  @IsOptional()
  @IsIn(ROUNDTABLE_LISTEN_MODES)
  listenMode?: RoundtableListenMode;

  @ApiPropertyOptional({
    enum: ROUNDTABLE_NOTIFICATION_LEVELS,
    description:
      "Seat notification level: all = every message, important = important/directed only, none = muted",
  })
  @IsOptional()
  @IsIn(ROUNDTABLE_NOTIFICATION_LEVELS)
  notificationLevel?: RoundtableNotificationLevel;
}

/**
 * R16：数字员工群消息写入（`POST /api/roundtables/:id/employee-messages`）。
 * 写侧 recipients-required：`toMemberIds` 必填数组（`[]` = 仅告知不唤醒），
 * 缺失在 DTO 校验层即 400；服务层纯函数再拒自唤醒 / 花名册外成员。
 */
export class PostRoundtableEmployeeMessageDto {
  @ApiProperty({
    format: "uuid",
    description: "Seated digital employee UUID that authors the message",
  })
  @IsUuidShape()
  employeeId: string;

  @ApiProperty({
    description: "Scrubbed message content",
    maxLength: MAX_ROUNDTABLE_TURN_CONTENT_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(32_768)
  content: string;

  @ApiProperty({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description:
      "Explicit recipient member ids (required; [] = notice-only, no wake)",
  })
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  toMemberIds: string[];

  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_ROUNDTABLE_PARTICIPANTS,
    description: "Optional explicit @mentions (merged into the wake predicate)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROUNDTABLE_PARTICIPANTS)
  @IsUuidShape({ each: true })
  mentionedEmployeeIds?: string[];

  @ApiPropertyOptional({ description: "Optional important marker" })
  @IsOptional()
  @IsBoolean()
  important?: boolean;

  @ApiPropertyOptional({ enum: ROUNDTABLE_TURN_STANCES })
  @IsOptional()
  @IsIn(ROUNDTABLE_TURN_STANCES)
  stance?: RoundtableTurnStance;
}

export class ConcludeRoundtableDto {
  @ApiPropertyOptional({
    description:
      "Optional scrubbed closing moderator remark recorded before synthesizing minutes",
    maxLength: MAX_ROUNDTABLE_CLOSING_NOTE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  closingNote?: string;
}

/**
 * 圆桌决议行动项 → 待受理委派。
 *
 * 默认由服务端选取首位非 owner 的座席员工作为委派方；调用方亦可显式指定
 * 一名在座员工（必须非 owner）。受理闸仍由委派状态机保留（生成即 pending）。
 */
export class DelegateRoundtableActionItemDto {
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "可选：指定委派方员工 id（必须是本圆桌在座员工且不是行动项 owner）",
  })
  @IsOptional()
  @IsUuidShape()
  fromEmployeeId?: string;
}

// ─── Response DTOs ──────────────────────────────────────────────────────────

export class RoundtableParticipantDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  roleLabel: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ enum: ROUNDTABLE_DISPATCH_STATUSES })
  dispatchStatus: RoundtableDispatchStatus;

  @ApiPropertyOptional({ nullable: true, type: Number })
  lastLatencyMs: number | null;

  @ApiProperty()
  turnCount: number;

  @ApiProperty()
  sortOrder: number;

  @ApiProperty({ enum: ROUNDTABLE_LISTEN_MODES })
  listenMode: RoundtableListenMode;

  @ApiProperty({ enum: ROUNDTABLE_NOTIFICATION_LEVELS })
  notificationLevel: RoundtableNotificationLevel;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class RoundtableTurnDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty()
  roundNo: number;

  @ApiProperty({ enum: ROUNDTABLE_SPEAKER_TYPES })
  speakerType: RoundtableSpeakerType;

  @ApiPropertyOptional({ nullable: true, type: Number })
  speakerUserId: number | null;

  @ApiPropertyOptional({ nullable: true, format: "uuid", type: String })
  employeeId: string | null;

  @ApiProperty()
  speakerLabel: string;

  @ApiProperty()
  content: string;

  @ApiProperty({ type: [String] })
  mentionedEmployeeIds: string[];

  @ApiPropertyOptional({ nullable: true, enum: ROUNDTABLE_TURN_STANCES })
  stance: RoundtableTurnStance | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class RoundtableEmployeeMessageResponseDto {
  @ApiProperty({ type: RoundtableTurnDto })
  turn: RoundtableTurnDto;

  @ApiProperty({
    type: [String],
    description:
      "Wake target ids computed by the shared selectWakeRecipients predicate",
  })
  wakeIds: string[];
}

export class RoundtableMinutesActionItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid", type: String })
  ownerEmployeeId: string | null;

  @ApiProperty()
  ownerLabel: string;

  @ApiProperty({ enum: ["high", "medium", "low"] })
  priority: "high" | "medium" | "low";

  @ApiPropertyOptional({ nullable: true, format: "uuid", type: String })
  sourceTurnId: string | null;
}

export class RoundtableMinutesStanceBreakdownDto {
  @ApiProperty()
  support: number;

  @ApiProperty()
  concern: number;

  @ApiProperty()
  proposal: number;

  @ApiProperty()
  neutral: number;
}

export class RoundtableMinutesParticipantStatDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty()
  roleLabel: string;

  @ApiProperty()
  turnCount: number;

  @ApiProperty({ enum: ROUNDTABLE_DISPATCH_STATUSES })
  dispatchStatus: RoundtableDispatchStatus;

  @ApiPropertyOptional({ nullable: true, type: Number })
  lastLatencyMs: number | null;

  @ApiProperty({ type: RoundtableMinutesStanceBreakdownDto })
  stances: RoundtableMinutesStanceBreakdownDto;
}

export class RoundtableMinutesDto {
  @ApiProperty({ example: ROUNDTABLE_MINUTES_SCHEMA_VERSION })
  schemaVersion: typeof ROUNDTABLE_MINUTES_SCHEMA_VERSION;

  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  topic: string;

  @ApiProperty({ enum: ROUNDTABLE_MODERATOR_MODES })
  moderatorMode: RoundtableModeratorMode;

  @ApiProperty()
  roundsCompleted: number;

  @ApiProperty({ format: "date-time" })
  generatedAt: string;

  @ApiProperty()
  summary: string;

  @ApiProperty({ type: [String] })
  consensus: string[];

  @ApiProperty({ type: [String] })
  dissents: string[];

  @ApiProperty({ type: [String] })
  risks: string[];

  @ApiProperty({ type: [RoundtableMinutesActionItemDto] })
  actionItems: RoundtableMinutesActionItemDto[];

  @ApiProperty({ type: [RoundtableMinutesParticipantStatDto] })
  participantStats: RoundtableMinutesParticipantStatDto[];

  @ApiProperty()
  markdown: string;

  @ApiProperty({
    description: "Lowercase 64-char SHA-256 hex of UTF-8 markdown",
  })
  contentSha256: string;

  @ApiProperty({ example: true })
  scrubbed: true;
}

export class RoundtableRoomSummaryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid", type: String })
  projectId: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty()
  topic: string;

  @ApiProperty({ enum: ROUNDTABLE_MODERATOR_MODES })
  moderatorMode: RoundtableModeratorMode;

  @ApiProperty()
  maxRounds: number;

  @ApiProperty()
  currentRound: number;

  @ApiProperty({ enum: ROUNDTABLE_ROOM_STATUSES })
  status: RoundtableRoomStatus;

  @ApiPropertyOptional({ nullable: true, type: String })
  minutesSha256: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  createdBy: number | null;

  @ApiPropertyOptional({ nullable: true, format: "date-time", type: String })
  concludedAt: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;

  @ApiProperty()
  participantCount: number;

  @ApiProperty()
  turnCount: number;

  @ApiProperty({ type: [RoundtableParticipantDto] })
  participants: RoundtableParticipantDto[];
}

/** 圆桌行动项 → 委派单只读链接（徽标 / 双端互跳）。 */
export class RoundtableActionItemDelegationDto {
  @ApiProperty({ description: "Decision Minutes 内的行动项 id" })
  actionItemId: string;

  @ApiProperty({ format: "uuid" })
  delegationId: string;

  @ApiProperty({
    enum: ["pending", "accepted", "completed", "rejected", "cancelled"],
  })
  status: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  turnId: string | null;
}

export class RoundtableRoomDetailDto extends RoundtableRoomSummaryDto {
  @ApiProperty({ type: [RoundtableTurnDto] })
  turns: RoundtableTurnDto[];

  @ApiPropertyOptional({ nullable: true, type: RoundtableMinutesDto })
  minutes: RoundtableMinutesDto | null;

  @ApiProperty({
    type: [RoundtableActionItemDelegationDto],
    description: "决议行动项已生成的委派链接（未委派为空数组）",
  })
  actionItemDelegations: RoundtableActionItemDelegationDto[];
}

export class RoundtableRoomListResponseDto {
  @ApiProperty({ type: [RoundtableRoomSummaryDto] })
  items: RoundtableRoomSummaryDto[];

  @ApiProperty()
  total: number;
}

export class PostRoundtableMessageResponseDto {
  @ApiProperty({ type: RoundtableRoomSummaryDto })
  room: RoundtableRoomSummaryDto;

  @ApiProperty({ type: RoundtableTurnDto })
  humanTurn: RoundtableTurnDto;

  @ApiProperty({ type: [RoundtableTurnDto] })
  dispatchedTurns: RoundtableTurnDto[];

  @ApiProperty({ type: [RoundtableParticipantDto] })
  participants: RoundtableParticipantDto[];

  @ApiProperty()
  roundNo: number;

  @ApiProperty()
  maxRoundsReached: boolean;
}

export class ConcludeRoundtableResponseDto {
  @ApiProperty({ type: RoundtableRoomDetailDto })
  room: RoundtableRoomDetailDto;

  @ApiProperty({ type: RoundtableMinutesDto })
  minutes: RoundtableMinutesDto;

  @ApiProperty()
  minutesSha256: string;
}

export class RoundtableMinutesReadResponseDto {
  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty({ enum: ROUNDTABLE_ROOM_STATUSES })
  status: RoundtableRoomStatus;

  @ApiProperty()
  persisted: boolean;

  @ApiProperty()
  minutesSha256: string;

  @ApiProperty({ type: RoundtableMinutesDto })
  minutes: RoundtableMinutesDto;

  @ApiProperty({
    type: [RoundtableActionItemDelegationDto],
    description: "决议行动项已生成的委派链接（未委派为空数组）",
  })
  actionItemDelegations: RoundtableActionItemDelegationDto[];
}

/** `POST /api/roundtables/:id/conclusions/:conclusionId/action-items/:itemId/delegate` 响应。 */
export class DelegateRoundtableActionItemResponseDto {
  @ApiProperty({
    format: "uuid",
    description: "既有或新建的委派单 id（幂等同一 ID）",
  })
  delegationId: string;

  @ApiProperty({
    enum: ["pending", "accepted", "completed", "rejected", "cancelled"],
  })
  delegationStatus: string;

  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty()
  actionItemId: string;

  @ApiProperty({ description: "决议纪要内容 SHA-256（即 conclusionId）" })
  conclusionId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({
    description: "true = 该行动项此前已转为委派，本次返回同一委派单（未新建）",
  })
  alreadyDelegated: boolean;
}

/** `POST /api/roundtables/:id/recipients/preview` 响应（只读，与唤醒谓词同源）。 */
export class RoundtableRecipientPreviewResponseDto {
  @ApiProperty({ format: "uuid" })
  roomId: string;

  @ApiProperty({
    description:
      "消息是否带显式定向信号（@ / 回复 / 私语 / 收件人信封 / @all）",
  })
  directed: boolean;

  @ApiProperty({
    description: "是否面向全体的普通群发（名单不完整时恒为 false）",
  })
  everyone: boolean;

  @ApiProperty({ type: [String], description: "谓词选中的唤醒对象 id" })
  recipientIds: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "在册且启用的成员 id；incomplete=true 时缺省",
  })
  activeIds?: string[];

  @ApiProperty({ description: "在册但未被唤醒的成员数" })
  blockedCount: number;

  @ApiProperty({ description: "引用了花名册之外的成员（或花名册为空）" })
  incomplete: boolean;

  @ApiProperty({ type: [String], description: "被引用但不在花名册内的成员 id" })
  unknownMemberIds: string[];
}
