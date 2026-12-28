import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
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
  INCIDENT_ACTION_ITEM_KINDS,
  INCIDENT_ACTION_ITEM_STATUSES,
  INCIDENT_SEVERITIES,
  INCIDENT_WAR_ROOM_STATUSES,
  type IncidentActionItemKind,
  type IncidentActionItemStatus,
  type IncidentSeverity,
  type IncidentWarRoomStatus,
} from "../entities/incident-war-room.entity";
import {
  INCIDENT_WAR_ROOM_EVENT_KINDS,
  type IncidentWarRoomEventKind,
} from "../entities/incident-war-room-event.entity";

export const DEFAULT_WAR_ROOM_LIST_LIMIT = 50;
export const MAX_WAR_ROOM_LIST_LIMIT = 200;
export const MAX_WAR_ROOM_TITLE_LENGTH = 200;
export const MAX_WAR_ROOM_SUMMARY_LENGTH = 8000;
export const MAX_EVENT_TITLE_LENGTH = 240;
export const MAX_EVENT_DETAIL_LENGTH = 8000;
export const MAX_EVENT_SOURCE_REF_LENGTH = 160;
export const MAX_LINKED_IDS_PER_GROUP = 50;
export const MAX_ACTION_ITEMS_PER_ROOM = 100;
export const MAX_ACTION_ITEM_TITLE_LENGTH = 200;
export const MAX_ACTION_ITEM_OWNER_NOTE_LENGTH = 160;
export const MAX_ACTION_ITEM_TARGET_REF_LENGTH = 160;
export const INCIDENT_POSTMORTEM_SCHEMA_VERSION =
  "incident-postmortem.v1" as const;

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

export class IncidentActionItemInputDto {
  @ApiPropertyOptional({
    description: "Optional stable ID (auto-generated UUID if omitted)",
    example: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiProperty({
    description: "Actionable remediation item title (scrubbed)",
    maxLength: MAX_ACTION_ITEM_TITLE_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  title: string;

  @ApiProperty({
    enum: INCIDENT_ACTION_ITEM_KINDS,
    description: "Remediation action category",
  })
  @IsIn(INCIDENT_ACTION_ITEM_KINDS)
  kind: IncidentActionItemKind;

  @ApiPropertyOptional({
    enum: INCIDENT_ACTION_ITEM_STATUSES,
    default: "open",
    description: "Completion status",
  })
  @IsOptional()
  @IsIn(INCIDENT_ACTION_ITEM_STATUSES)
  status?: IncidentActionItemStatus;

  @ApiPropertyOptional({
    description: "Optional operational owner / team note (scrubbed)",
    maxLength: MAX_ACTION_ITEM_OWNER_NOTE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  ownerNote?: string;

  @ApiPropertyOptional({
    description:
      "Optional target reference (SOP slug, monitor rule, PR/config key)",
    maxLength: MAX_ACTION_ITEM_TARGET_REF_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  targetRef?: string;
}

export class ListIncidentWarRoomsQueryDto {
  @ApiPropertyOptional({
    enum: INCIDENT_WAR_ROOM_STATUSES,
    description: "Filter by war-room status",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsIn(INCIDENT_WAR_ROOM_STATUSES)
  status?: IncidentWarRoomStatus;

  @ApiPropertyOptional({
    enum: INCIDENT_SEVERITIES,
    description: "Filter by incident severity",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsIn(INCIDENT_SEVERITIES)
  severity?: IncidentSeverity;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter by project UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    description: "Maximum number of war rooms to return (1..200, default 50)",
    minimum: 1,
    maximum: MAX_WAR_ROOM_LIST_LIMIT,
    default: DEFAULT_WAR_ROOM_LIST_LIMIT,
  })
  @Transform(toOptionalPositiveInt)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_WAR_ROOM_LIST_LIMIT)
  limit?: number;
}

export class CreateIncidentWarRoomDto {
  @ApiProperty({
    description: "Incident war-room headline (1..200 chars after redaction)",
    maxLength: MAX_WAR_ROOM_TITLE_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  title: string;

  @ApiPropertyOptional({
    enum: INCIDENT_SEVERITIES,
    default: "SEV2",
    description: "Incident severity tier",
  })
  @IsOptional()
  @IsIn(INCIDENT_SEVERITIES)
  severity?: IncidentSeverity;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "Optional project UUID (non-ADMIN must be a project member)",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    description: "Initial operational summary / impact description (scrubbed)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  summary?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Lead user ID (integer; defaults to caller if omitted)",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  leadUserId?: number | null;

  @ApiPropertyOptional({
    type: [String],
    description: "Linked task execution IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedExecutionIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Linked agent session IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedSessionIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Linked orchestration run IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedOrchestrationRunIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Linked SOP IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedSopIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Participating digital employee IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  participatingEmployeeIds?: string[];

  @ApiPropertyOptional({
    type: [IncidentActionItemInputDto],
    description: "Initial remediation action items",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ACTION_ITEMS_PER_ROOM)
  @ValidateNested({ each: true })
  @Type(() => IncidentActionItemInputDto)
  actionItems?: IncidentActionItemInputDto[];

  @ApiPropertyOptional({
    description: "Optional detail text for the initial opening timeline event",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  initialEventDetail?: string;
}

export class UpdateIncidentWarRoomDto {
  @ApiPropertyOptional({
    description: "Updated incident title (scrubbed)",
    maxLength: MAX_WAR_ROOM_TITLE_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  title?: string;

  @ApiPropertyOptional({
    enum: INCIDENT_SEVERITIES,
    description: "Updated incident severity",
  })
  @IsOptional()
  @IsIn(INCIDENT_SEVERITIES)
  severity?: IncidentSeverity;

  @ApiPropertyOptional({
    enum: INCIDENT_WAR_ROOM_STATUSES,
    description: "Updated war-room lifecycle status",
  })
  @IsOptional()
  @IsIn(INCIDENT_WAR_ROOM_STATUSES)
  status?: IncidentWarRoomStatus;

  @ApiPropertyOptional({
    description: "Updated operational summary (scrubbed)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  summary?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Updated incident lead user ID (integer or null)",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  leadUserId?: number | null;

  @ApiPropertyOptional({
    type: [String],
    description: "Replaced linked execution IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedExecutionIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Replaced linked agent session IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedSessionIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Replaced linked orchestration run IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedOrchestrationRunIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Replaced linked SOP IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  linkedSopIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: "Replaced participating digital employee IDs",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LINKED_IDS_PER_GROUP)
  @IsString({ each: true })
  participatingEmployeeIds?: string[];

  @ApiPropertyOptional({
    type: [IncidentActionItemInputDto],
    description: "Replaced remediation action items list",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ACTION_ITEMS_PER_ROOM)
  @ValidateNested({ each: true })
  @Type(() => IncidentActionItemInputDto)
  actionItems?: IncidentActionItemInputDto[];

  @ApiPropertyOptional({
    description:
      "Optional rationale recorded on the automatic `status_change` event when `status` changes",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  statusNote?: string;
}

export class CreateIncidentWarRoomEventDto {
  @ApiProperty({
    enum: INCIDENT_WAR_ROOM_EVENT_KINDS,
    description: "Timeline event category",
  })
  @IsIn(INCIDENT_WAR_ROOM_EVENT_KINDS)
  eventKind: IncidentWarRoomEventKind;

  @ApiProperty({
    description: "Concise event title (1..240 chars after redaction)",
    maxLength: MAX_EVENT_TITLE_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  title: string;

  @ApiPropertyOptional({
    description: "Detailed operational notes or evidence (scrubbed)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  detail?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "Optional correlation / source reference (scrubbed)",
    maxLength: MAX_EVENT_SOURCE_REF_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  sourceRef?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "Optional digital employee UUID associated with this event",
  })
  @IsOptional()
  @IsUuidShape()
  actorEmployeeId?: string | null;

  @ApiPropertyOptional({
    description:
      "Optional ISO-8601 timestamp when the event occurred (defaults to now)",
  })
  @IsOptional()
  @IsISO8601()
  occurredAt?: string;
}

// ─── Response DTOs ──────────────────────────────────────────────────────────

export class IncidentActionItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: INCIDENT_ACTION_ITEM_KINDS })
  kind: IncidentActionItemKind;

  @ApiProperty({ enum: INCIDENT_ACTION_ITEM_STATUSES })
  status: IncidentActionItemStatus;

  @ApiPropertyOptional()
  ownerNote?: string;

  @ApiPropertyOptional()
  targetRef?: string;
}

export class IncidentWarRoomDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: INCIDENT_SEVERITIES })
  severity: IncidentSeverity;

  @ApiProperty({ enum: INCIDENT_WAR_ROOM_STATUSES })
  status: IncidentWarRoomStatus;

  @ApiProperty()
  summary: string;

  @ApiProperty({ type: Number, nullable: true })
  leadUserId: number | null;

  @ApiProperty({ type: [String] })
  linkedExecutionIds: string[];

  @ApiProperty({ type: [String] })
  linkedSessionIds: string[];

  @ApiProperty({ type: [String] })
  linkedOrchestrationRunIds: string[];

  @ApiProperty({ type: [String] })
  linkedSopIds: string[];

  @ApiProperty({ type: [String] })
  participatingEmployeeIds: string[];

  @ApiProperty({ type: [IncidentActionItemDto] })
  actionItems: IncidentActionItemDto[];

  @ApiProperty({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty({ type: String, nullable: true })
  resolvedAt: string | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class IncidentWarRoomEventDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  warRoomId: string;

  @ApiProperty({ enum: INCIDENT_WAR_ROOM_EVENT_KINDS })
  eventKind: IncidentWarRoomEventKind;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiProperty({ type: String, nullable: true })
  sourceRef: string | null;

  @ApiProperty({ type: Number, nullable: true })
  actorUserId: number | null;

  @ApiProperty({ format: "uuid", nullable: true })
  actorEmployeeId: string | null;

  @ApiProperty()
  occurredAt: string;

  @ApiProperty()
  createdAt: string;
}

export class IncidentWarRoomDetailDto extends IncidentWarRoomDto {
  @ApiProperty({ type: [IncidentWarRoomEventDto] })
  events: IncidentWarRoomEventDto[];
}

export class IncidentWarRoomListResponseDto {
  @ApiProperty({ type: [IncidentWarRoomDto] })
  items: IncidentWarRoomDto[];

  @ApiProperty()
  total: number;
}

export class PostmortemLinkedResourcesDto {
  @ApiProperty({ type: [String] })
  executionIds: string[];

  @ApiProperty({ type: [String] })
  sessionIds: string[];

  @ApiProperty({ type: [String] })
  orchestrationRunIds: string[];

  @ApiProperty({ type: [String] })
  sopIds: string[];

  @ApiProperty({ type: [String] })
  participatingEmployeeIds: string[];
}

export class PostmortemTimelineEntryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  occurredAt: string;

  @ApiProperty({ enum: INCIDENT_WAR_ROOM_EVENT_KINDS })
  eventKind: IncidentWarRoomEventKind;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiProperty({ type: String, nullable: true })
  sourceRef: string | null;

  @ApiProperty({ type: Number, nullable: true })
  actorUserId: number | null;

  @ApiProperty({ format: "uuid", nullable: true })
  actorEmployeeId: string | null;
}

export class PostmortemActionItemSummaryDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  open: number;

  @ApiProperty()
  done: number;
}

export class IncidentPostmortemJsonDto {
  @ApiProperty({ example: INCIDENT_POSTMORTEM_SCHEMA_VERSION })
  schemaVersion: typeof INCIDENT_POSTMORTEM_SCHEMA_VERSION;

  @ApiProperty({ format: "uuid" })
  warRoomId: string;

  @ApiProperty({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: INCIDENT_SEVERITIES })
  severity: IncidentSeverity;

  @ApiProperty({ enum: INCIDENT_WAR_ROOM_STATUSES })
  status: IncidentWarRoomStatus;

  @ApiProperty()
  summary: string;

  @ApiProperty({ type: Number, nullable: true })
  leadUserId: number | null;

  @ApiProperty({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;

  @ApiProperty({ type: String, nullable: true })
  resolvedAt: string | null;

  @ApiProperty()
  durationMs: number;

  @ApiProperty()
  durationHuman: string;

  @ApiProperty({ enum: ["resolved", "last_activity"] })
  durationBasis: "resolved" | "last_activity";

  @ApiProperty({ type: PostmortemLinkedResourcesDto })
  linkedResources: PostmortemLinkedResourcesDto;

  @ApiProperty({ type: [PostmortemTimelineEntryDto] })
  timeline: PostmortemTimelineEntryDto[];

  @ApiProperty({ type: [IncidentActionItemDto] })
  actionItems: IncidentActionItemDto[];

  @ApiProperty({ type: PostmortemActionItemSummaryDto })
  actionItemSummary: PostmortemActionItemSummaryDto;
}

export class IncidentPostmortemExportDto {
  @ApiProperty({ example: INCIDENT_POSTMORTEM_SCHEMA_VERSION })
  schemaVersion: typeof INCIDENT_POSTMORTEM_SCHEMA_VERSION;

  @ApiProperty({ format: "uuid" })
  warRoomId: string;

  @ApiProperty({ example: "incident-postmortem-a1b2c3d4.md" })
  filename: string;

  @ApiProperty({
    description:
      "Deterministic, secret-scrubbed Markdown postmortem document (exact UTF-8 source for `contentSha256`)",
  })
  markdown: string;

  @ApiProperty({
    description: "64-character lowercase hex SHA-256 digest of `markdown`",
  })
  contentSha256: string;

  @ApiProperty({ example: true })
  scrubbed: true;

  @ApiProperty({
    description:
      "ISO-8601 UTC timestamp when this export was generated (excluded from canonical Markdown hash)",
  })
  generatedAt: string;

  @ApiProperty({ type: IncidentPostmortemJsonDto })
  postmortem: IncidentPostmortemJsonDto;
}
