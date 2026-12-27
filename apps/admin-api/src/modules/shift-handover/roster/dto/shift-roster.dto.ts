import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  SHIFT_ROLE_SLOTS,
  type ShiftRoleSlot,
} from "../entities/employee-shift-roster.entity";

export const DEFAULT_SHIFT_LIST_LIMIT = 100;
export const MAX_SHIFT_LIST_LIMIT = 200;
export const DEFAULT_BRIEF_LIST_LIMIT = 20;
export const MAX_BRIEF_LIST_LIMIT = 100;
export const DEFAULT_HANDOFF_WINDOW_HOURS = 12;
export const MIN_HANDOFF_WINDOW_HOURS = 1;
export const MAX_HANDOFF_WINDOW_HOURS = 168;
export const MAX_SHIFT_NAME_LENGTH = 160;
export const MAX_HANDOFF_CHANNEL_LENGTH = 120;
export const MAX_TIMEZONE_LENGTH = 64;
export const MAX_OUTGOING_NOTE_LENGTH = 4000;
export const SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION =
  "shift-handoff-brief.v1" as const;

export const COVERAGE_CELL_STATUSES = [
  "uncovered",
  "covered",
  "overlap",
] as const;
export type CoverageCellStatus = (typeof COVERAGE_CELL_STATUSES)[number];

export const HANDOFF_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type HandoffRiskLevel = (typeof HANDOFF_RISK_LEVELS)[number];

export const HANDOFF_CHECKLIST_CATEGORIES = [
  "incident",
  "approval",
  "execution",
  "duty_item",
  "telemetry",
  "note",
] as const;
export type HandoffChecklistCategory =
  (typeof HANDOFF_CHECKLIST_CATEGORIES)[number];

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

function toOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

// ─── Input DTOs ─────────────────────────────────────────────────────────────

export class ListShiftRostersQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter shifts by project UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter shifts by digital employee UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    enum: SHIFT_ROLE_SLOTS,
    description: "Filter shifts by operational role slot",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsIn(SHIFT_ROLE_SLOTS)
  roleSlot?: ShiftRoleSlot;

  @ApiPropertyOptional({
    type: Boolean,
    description: "Filter shifts by enabled state",
  })
  @Transform(toOptionalBoolean)
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    description: "Maximum number of shifts to return (1..200, default 100)",
    minimum: 1,
    maximum: MAX_SHIFT_LIST_LIMIT,
    default: DEFAULT_SHIFT_LIST_LIMIT,
  })
  @Transform(toOptionalPositiveInt)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_SHIFT_LIST_LIMIT)
  limit?: number;
}

export class CreateShiftRosterDto {
  @ApiProperty({
    description: "Operational shift roster name (1..160 chars, scrubbed)",
    maxLength: MAX_SHIFT_NAME_LENGTH,
    example: "APAC Primary On-Call",
  })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  name: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "Optional project UUID scoping this shift",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiProperty({
    format: "uuid",
    description: "Digital employee UUID assigned to this shift",
  })
  @IsUuidShape()
  employeeId: string;

  @ApiPropertyOptional({
    enum: SHIFT_ROLE_SLOTS,
    default: "primary_oncall",
    description: "Operational duty role slot",
  })
  @IsOptional()
  @IsIn(SHIFT_ROLE_SLOTS)
  roleSlot?: ShiftRoleSlot;

  @ApiPropertyOptional({
    default: "UTC",
    maxLength: MAX_TIMEZONE_LENGTH,
    description:
      "IANA timezone identifier (e.g., UTC, Asia/Shanghai, America/New_York)",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TIMEZONE_LENGTH)
  timezone?: string;

  @ApiPropertyOptional({
    type: [Number],
    default: [1, 2, 3, 4, 5],
    description: "Weekdays covered in shift timezone (0=Sun..6=Sat)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  daysOfWeek?: number[];

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: 1439,
    description: "Shift start time in minutes from local midnight (0..1439)",
    example: 540,
  })
  @IsInt()
  @Min(0)
  @Max(1439)
  startMinute: number;

  @ApiProperty({
    type: Number,
    minimum: 1,
    maximum: 1440,
    description:
      "Shift end time in minutes from local midnight (1..1440; <= startMinute wraps overnight)",
    example: 1080,
  })
  @IsInt()
  @Min(1)
  @Max(1440)
  endMinute: number;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description: "Whether the shift is active in 7x24 coverage evaluation",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_HANDOFF_CHANNEL_LENGTH,
    description: "Optional operational handoff channel identifier (scrubbed)",
    example: "#sre-oncall-handoff",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  handoffChannel?: string | null;
}

export class UpdateShiftRosterDto {
  @ApiPropertyOptional({
    description: "Updated shift roster name (1..160 chars, scrubbed)",
    maxLength: MAX_SHIFT_NAME_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  name?: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "Updated project UUID (pass null to clear)",
  })
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Updated digital employee UUID",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    enum: SHIFT_ROLE_SLOTS,
    description: "Updated operational duty role slot",
  })
  @IsOptional()
  @IsIn(SHIFT_ROLE_SLOTS)
  roleSlot?: ShiftRoleSlot;

  @ApiPropertyOptional({
    maxLength: MAX_TIMEZONE_LENGTH,
    description: "Updated IANA timezone identifier",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TIMEZONE_LENGTH)
  timezone?: string;

  @ApiPropertyOptional({
    type: [Number],
    description: "Updated weekdays covered (0=Sun..6=Sat)",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  daysOfWeek?: number[];

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 1439,
    description: "Updated start minute (0..1439)",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  startMinute?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 1440,
    description: "Updated end minute (1..1440; <= startMinute wraps overnight)",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  endMinute?: number;

  @ApiPropertyOptional({
    type: Boolean,
    description: "Updated enabled flag",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_HANDOFF_CHANNEL_LENGTH,
    description: "Updated handoff channel (pass null to clear)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  handoffChannel?: string | null;
}

export class ShiftCoverageQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "Optional project UUID filter",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    default: "UTC",
    maxLength: MAX_TIMEZONE_LENGTH,
    description: "Target IANA timezone for projecting the 7x24 coverage grid",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TIMEZONE_LENGTH)
  timezone?: string;

  @ApiPropertyOptional({
    enum: SHIFT_ROLE_SLOTS,
    description: "Optional duty role slot filter",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsIn(SHIFT_ROLE_SLOTS)
  roleSlot?: ShiftRoleSlot;

  @ApiPropertyOptional({
    description:
      "Optional ISO-8601 reference date anchoring the evaluated week (defaults to now)",
    example: "2026-12-27T00:00:00.000Z",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsISO8601()
  referenceDate?: string;
}

export class GenerateShiftHandoffBriefDto {
  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description:
      "Outgoing digital employee UUID (optional for initial shift start)",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  outgoingEmployeeId?: string | null;

  @ApiProperty({
    format: "uuid",
    description: "Incoming digital employee UUID assuming watch",
  })
  @IsUuidShape()
  incomingEmployeeId: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "Optional project UUID scoping the handoff telemetry & brief",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  projectId?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: MIN_HANDOFF_WINDOW_HOURS,
    maximum: MAX_HANDOFF_WINDOW_HOURS,
    default: DEFAULT_HANDOFF_WINDOW_HOURS,
    description:
      "Lookback window in hours for operational telemetry (1..168, default 12)",
  })
  @Transform(toOptionalPositiveInt)
  @IsOptional()
  @IsInt()
  @Min(MIN_HANDOFF_WINDOW_HOURS)
  @Max(MAX_HANDOFF_WINDOW_HOURS)
  windowHours?: number;

  @ApiPropertyOptional({
    enum: SHIFT_ROLE_SLOTS,
    description: "Optional duty role slot label for context",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsIn(SHIFT_ROLE_SLOTS)
  roleSlot?: ShiftRoleSlot;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: MAX_OUTGOING_NOTE_LENGTH,
    description: "Optional outgoing operator/shift remarks (scrubbed)",
  })
  @IsOptional()
  @IsString()
  @MaxLength(16000)
  outgoingNote?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description:
      "Persist generated briefing into employee_shift_handoff_briefs (default true)",
  })
  @Transform(toOptionalBoolean)
  @IsOptional()
  @IsBoolean()
  persist?: boolean;
}

export class ListShiftHandoffBriefsQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter briefs by project UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter briefs by incoming employee UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  incomingEmployeeId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "Filter briefs by outgoing employee UUID",
  })
  @Transform(emptyStringToUndefined)
  @IsOptional()
  @IsUuidShape()
  outgoingEmployeeId?: string;

  @ApiPropertyOptional({
    description: "Maximum number of briefs to return (1..100, default 20)",
    minimum: 1,
    maximum: MAX_BRIEF_LIST_LIMIT,
    default: DEFAULT_BRIEF_LIST_LIMIT,
  })
  @Transform(toOptionalPositiveInt)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_BRIEF_LIST_LIMIT)
  limit?: number;
}

// ─── Response DTOs ──────────────────────────────────────────────────────────

export class ShiftRosterDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ nullable: true })
  employeeName: string | null;

  @ApiProperty({ enum: SHIFT_ROLE_SLOTS })
  roleSlot: ShiftRoleSlot;

  @ApiProperty()
  timezone: string;

  @ApiProperty({ type: [Number] })
  daysOfWeek: number[];

  @ApiProperty({ type: Number })
  startMinute: number;

  @ApiProperty({ type: Number })
  endMinute: number;

  @ApiProperty({ type: Boolean })
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  handoffChannel: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class ShiftRosterListResponseDto {
  @ApiProperty({ type: [ShiftRosterDto] })
  items: ShiftRosterDto[];

  @ApiProperty({ type: Number })
  total: number;
}

export class DeleteShiftRosterResponseDto {
  @ApiProperty({ type: Boolean })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}

export class CoverageSlotShiftRefDto {
  @ApiProperty({ format: "uuid" })
  shiftId: string;

  @ApiProperty()
  shiftName: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ nullable: true })
  employeeName: string | null;

  @ApiProperty({ enum: SHIFT_ROLE_SLOTS })
  roleSlot: ShiftRoleSlot;
}

export class CoverageCellDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: 167 })
  slotIndex: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 6 })
  dayOfWeek: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 23 })
  hour: number;

  @ApiProperty({ enum: COVERAGE_CELL_STATUSES })
  status: CoverageCellStatus;

  @ApiProperty({ type: Number })
  shiftCount: number;

  @ApiProperty({ type: [CoverageSlotShiftRefDto] })
  shifts: CoverageSlotShiftRefDto[];
}

export class CoverageRangeDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: 167 })
  startSlot: number;

  @ApiProperty({ type: Number, minimum: 1, maximum: 168 })
  endSlot: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 6 })
  startDayOfWeek: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 23 })
  startHour: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 6 })
  endDayOfWeek: number;

  @ApiProperty({ type: Number, minimum: 0, maximum: 23 })
  endHour: number;

  @ApiProperty({ type: Number, minimum: 1 })
  durationHours: number;

  @ApiPropertyOptional({ type: Number })
  maxConcurrency?: number;

  @ApiPropertyOptional({ type: [String] })
  shiftIds?: string[];
}

export class EmployeeWeeklyLoadDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({ nullable: true })
  employeeName: string | null;

  @ApiProperty({ type: Number })
  hoursPerWeek: number;

  @ApiProperty({ type: Number })
  shiftCount: number;

  @ApiProperty({ enum: SHIFT_ROLE_SLOTS, isArray: true })
  roleSlots: ShiftRoleSlot[];

  @ApiProperty({ type: Boolean })
  overloadWarning: boolean;
}

export class ShiftCoverageResponseDto {
  @ApiProperty()
  targetTimezone: string;

  @ApiPropertyOptional({ enum: SHIFT_ROLE_SLOTS, nullable: true })
  roleSlotFilter: ShiftRoleSlot | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ format: "date-time" })
  referenceWeekStartIso: string;

  @ApiProperty({ type: Number })
  totalHours: number;

  @ApiProperty({ type: Number })
  coveredHours: number;

  @ApiProperty({ type: Number })
  uncoveredHours: number;

  @ApiProperty({ type: Number })
  overlapHours: number;

  @ApiProperty({ type: Number })
  coveragePct: number;

  @ApiProperty({ type: Number })
  activeShiftCount: number;

  @ApiProperty({ type: [CoverageCellDto] })
  cells: CoverageCellDto[];

  @ApiProperty({ type: [CoverageRangeDto] })
  gapRanges: CoverageRangeDto[];

  @ApiProperty({ type: [CoverageRangeDto] })
  overlapRanges: CoverageRangeDto[];

  @ApiProperty({ type: [EmployeeWeeklyLoadDto] })
  employeeLoads: EmployeeWeeklyLoadDto[];

  @ApiProperty({ type: [String] })
  overloadedEmployeeIds: string[];

  @ApiProperty({ format: "date-time" })
  generatedAt: string;
}

export class HandoffEmployeeRefDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;
}

export class HandoffOpenIncidentDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  severity: string;

  @ApiProperty()
  status: string;

  @ApiPropertyOptional()
  summary?: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class HandoffPendingApprovalDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  toolName: string;

  @ApiProperty()
  sessionId: string;

  @ApiProperty({ type: Number })
  waitingMinutes: number;

  @ApiPropertyOptional()
  reason?: string;
}

export class HandoffFailedRunDto {
  @ApiProperty()
  executionId: string;

  @ApiProperty()
  taskId: string;

  @ApiProperty()
  taskName: string;

  @ApiPropertyOptional({ type: Number })
  exitCode?: number;

  @ApiProperty({ format: "date-time" })
  failedAt: string;

  @ApiPropertyOptional()
  errorPreview?: string;
}

export class HandoffDutyItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  state: string;

  @ApiProperty()
  employeeId: string;

  @ApiProperty({ type: Number })
  priority: number;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  slaAt: string | null;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class HandoffChecklistItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: HANDOFF_RISK_LEVELS })
  severity: HandoffRiskLevel;

  @ApiProperty()
  title: string;

  @ApiProperty()
  detail: string;

  @ApiProperty({ enum: HANDOFF_CHECKLIST_CATEGORIES })
  category: HandoffChecklistCategory;
}

export class ShiftHandoffBriefJsonDto {
  @ApiProperty({ example: SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION })
  schemaVersion: typeof SHIFT_HANDOFF_BRIEF_SCHEMA_VERSION;

  @ApiProperty({ format: "date-time" })
  generatedAt: string;

  @ApiProperty({ type: Number })
  windowHours: number;

  @ApiPropertyOptional({ enum: SHIFT_ROLE_SLOTS, nullable: true })
  roleSlot: ShiftRoleSlot | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ type: HandoffEmployeeRefDto, nullable: true })
  outgoingEmployee: HandoffEmployeeRefDto | null;

  @ApiProperty({ type: HandoffEmployeeRefDto })
  incomingEmployee: HandoffEmployeeRefDto;

  @ApiProperty({ enum: HANDOFF_RISK_LEVELS })
  riskLevel: HandoffRiskLevel;

  @ApiProperty({ type: [HandoffOpenIncidentDto] })
  openIncidents: HandoffOpenIncidentDto[];

  @ApiProperty({ type: [HandoffPendingApprovalDto] })
  pendingApprovals: HandoffPendingApprovalDto[];

  @ApiProperty({ type: [HandoffFailedRunDto] })
  failedRuns: HandoffFailedRunDto[];

  @ApiProperty({ type: [HandoffDutyItemDto] })
  recentDutyItems: HandoffDutyItemDto[];

  @ApiProperty({ type: [HandoffChecklistItemDto] })
  actionChecklist: HandoffChecklistItemDto[];

  @ApiPropertyOptional({ nullable: true })
  outgoingNote: string | null;

  @ApiProperty({ type: [String] })
  degradedSources: string[];
}

export class ShiftHandoffBriefDto {
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  id: string | null;

  @ApiProperty({ type: Boolean })
  persisted: boolean;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  outgoingEmployeeId: string | null;

  @ApiPropertyOptional({ nullable: true })
  outgoingEmployeeName: string | null;

  @ApiProperty({ format: "uuid" })
  incomingEmployeeId: string;

  @ApiPropertyOptional({ nullable: true })
  incomingEmployeeName: string | null;

  @ApiProperty({ type: Number })
  windowHours: number;

  @ApiProperty({ enum: HANDOFF_RISK_LEVELS })
  riskLevel: HandoffRiskLevel;

  @ApiProperty()
  summaryMarkdown: string;

  @ApiProperty({ type: ShiftHandoffBriefJsonDto })
  briefJson: ShiftHandoffBriefJsonDto;

  @ApiProperty({
    description:
      "64-character lowercase hex SHA-256 digest of UTF-8 summaryMarkdown",
  })
  contentSha256: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  createdBy: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class ShiftHandoffBriefListResponseDto {
  @ApiProperty({ type: [ShiftHandoffBriefDto] })
  items: ShiftHandoffBriefDto[];

  @ApiProperty({ type: Number })
  total: number;
}
