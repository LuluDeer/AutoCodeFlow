import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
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

export class RoundtableRoomDetailDto extends RoundtableRoomSummaryDto {
  @ApiProperty({ type: [RoundtableTurnDto] })
  turns: RoundtableTurnDto[];

  @ApiPropertyOptional({ nullable: true, type: RoundtableMinutesDto })
  minutes: RoundtableMinutesDto | null;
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
}
