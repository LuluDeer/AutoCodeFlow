import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  isISO8601,
} from "class-validator";

import {
  ACTIVITY_REPLAY_DEFAULT_EXPORT_LIMIT,
  ACTIVITY_REPLAY_DEFAULT_LIMIT,
  ACTIVITY_REPLAY_EXPORT_FORMATS,
  ACTIVITY_REPLAY_FRAME_STATUSES,
  ACTIVITY_REPLAY_LANES,
  ACTIVITY_REPLAY_MAX_LIMIT,
  ACTIVITY_REPLAY_MIN_LIMIT,
  type ActivityReplayExportDossier,
  type ActivityReplayExportFormat,
  type ActivityReplayFrame,
  type ActivityReplayFrameStatus,
  type ActivityReplayLane,
  type ActivityReplayLaneCounts,
  type ActivityReplayTimeline,
} from "../activity-replay.types";

/**
 * Normalizes `lanes` in export request bodies so callers can pass either a
 * comma-separated string (`"trigger,tool"`) or an explicit string array
 * (`["trigger", "tool"]`). Invalid scalar types are left intact so
 * `class-validator` rejects them with a 400 error.
 */
function normalizeExportLanesTransform({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }
  if (Array.isArray(value)) {
    const cleaned = value
      .map((item) => (typeof item === "string" ? item.trim() : item))
      .filter((item) => item !== "");
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return value;
}

const COMPOSITE_CURSOR_LANE_ORDER_RE = /^[0-5]$/;
const COMPOSITE_CURSOR_EVENT_ID_RE = /^[^\s|]{1,160}$/;

/**
 * Validates keyset pagination cursors for activity replay:
 * - Composite format: `<ISO-8601>|<laneOrder 0..5>|<eventId>`
 * - Legacy format (backward-compatible): bare strict ISO-8601 timestamp.
 */
@ValidatorConstraint({ name: "isActivityReplayCursor", async: false })
class IsActivityReplayCursorConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 220) return false;
    if (!trimmed.includes("|")) {
      return isISO8601(trimmed, { strict: true });
    }
    const parts = trimmed.split("|");
    if (parts.length !== 3) return false;
    const [isoPart, laneOrderPart, eventIdPart] = parts;
    return (
      isISO8601(isoPart, { strict: true }) &&
      COMPOSITE_CURSOR_LANE_ORDER_RE.test(laneOrderPart) &&
      COMPOSITE_CURSOR_EVENT_ID_RE.test(eventIdPart)
    );
  }

  defaultMessage(): string {
    return "cursor must be a valid ISO-8601 timestamp or composite '<iso>|<laneOrder>|<eventId>' cursor";
  }
}

/**
 * GET /employees/:employeeId/activity-replay query parameters.
 */
export class ActivityReplayQueryDto {
  @ApiPropertyOptional({
    description: "起始时间（ISO-8601，默认 to 往前 14 天）",
    example: "2026-12-13T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description: "截止时间（ISO-8601，默认当前时刻）",
    example: "2026-12-27T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({
    description:
      "逗号分隔泳道子集（trigger | session | tool | approval | memory | audit；留空查全部）",
    example: "trigger,session,tool,approval",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  lanes?: string;

  @ApiPropertyOptional({
    description: "单页最大帧数（1..200，默认 80）",
    minimum: ACTIVITY_REPLAY_MIN_LIMIT,
    maximum: ACTIVITY_REPLAY_MAX_LIMIT,
    default: ACTIVITY_REPLAY_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(ACTIVITY_REPLAY_MIN_LIMIT)
  @Max(ACTIVITY_REPLAY_MAX_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    description:
      "键集分页游标（支持复合游标 '<ISO-8601>|<laneOrder>|<eventId>' 及历史裸 ISO-8601 时间戳；传入上一页的 nextCursor）",
    example:
      "2026-12-26T18:30:00.000Z|2|tool:44444444-4444-4444-8444-444444444444",
  })
  @IsOptional()
  @IsString()
  @Validate(IsActivityReplayCursorConstraint)
  cursor?: string;
}

/**
 * POST /employees/:employeeId/activity-replay/export request body.
 */
export class ActivityReplayExportDto {
  @ApiPropertyOptional({
    description: "导出起始时间（ISO-8601，默认 to 往前 14 天）",
    example: "2026-12-13T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description: "导出截止时间（ISO-8601，默认当前时刻）",
    example: "2026-12-27T00:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({
    description:
      "导出泳道子集（支持逗号分隔字符串或数组：trigger | session | tool | approval | memory | audit）",
    enum: ACTIVITY_REPLAY_LANES,
    isArray: true,
    example: ["trigger", "session", "tool", "approval"],
  })
  @IsOptional()
  @Transform(normalizeExportLanesTransform)
  @IsArray()
  @IsIn(ACTIVITY_REPLAY_LANES, { each: true })
  lanes?: ActivityReplayLane[];

  @ApiPropertyOptional({
    description: "取证档案导出格式（默认 markdown）",
    enum: ACTIVITY_REPLAY_EXPORT_FORMATS,
    default: "markdown",
  })
  @IsOptional()
  @IsIn(ACTIVITY_REPLAY_EXPORT_FORMATS)
  format?: ActivityReplayExportFormat;

  @ApiPropertyOptional({
    description: "导出最大帧数（1..200，默认 200）",
    minimum: ACTIVITY_REPLAY_MIN_LIMIT,
    maximum: ACTIVITY_REPLAY_MAX_LIMIT,
    default: ACTIVITY_REPLAY_DEFAULT_EXPORT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(ACTIVITY_REPLAY_MIN_LIMIT)
  @Max(ACTIVITY_REPLAY_MAX_LIMIT)
  limit?: number;
}

// ── Response DTOs ───────────────────────────────────────────────────────────

export class ActivityReplayFrameDto implements ActivityReplayFrame {
  @ApiProperty({ example: "tool:33333333-3333-4333-8333-333333333333" })
  eventId: string;

  @ApiProperty({ enum: ACTIVITY_REPLAY_LANES })
  lane: ActivityReplayLane;

  @ApiProperty({ example: "2026-12-26T12:00:00.000Z" })
  occurredAt: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: ACTIVITY_REPLAY_FRAME_STATUSES })
  status: ActivityReplayFrameStatus;

  @ApiProperty()
  summary: string;

  @ApiProperty()
  entityId: string;

  @ApiPropertyOptional({ format: "uuid" })
  sessionId?: string;

  @ApiPropertyOptional()
  correlationId?: string;

  @ApiProperty({ type: "object", additionalProperties: true })
  metadata: Record<string, unknown>;
}

export class ActivityReplayLaneCountsDto implements ActivityReplayLaneCounts {
  @ApiProperty({ minimum: 0 })
  trigger: number;

  @ApiProperty({ minimum: 0 })
  session: number;

  @ApiProperty({ minimum: 0 })
  tool: number;

  @ApiProperty({ minimum: 0 })
  approval: number;

  @ApiProperty({ minimum: 0 })
  memory: number;

  @ApiProperty({ minimum: 0 })
  audit: number;
}

export class ActivityReplayTimelineDto implements ActivityReplayTimeline {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ nullable: true })
  employeeName: string | null;

  @ApiProperty()
  from: string;

  @ApiProperty()
  to: string;

  @ApiProperty({ type: ActivityReplayLaneCountsDto })
  laneCounts: ActivityReplayLaneCountsDto;

  @ApiProperty({ minimum: 0 })
  totalFrames: number;

  @ApiProperty({ nullable: true })
  nextCursor: string | null;

  @ApiProperty({ type: [ActivityReplayFrameDto] })
  frames: ActivityReplayFrameDto[];

  @ApiProperty({ enum: ACTIVITY_REPLAY_LANES, isArray: true })
  degradedLanes: ActivityReplayLane[];

  @ApiProperty()
  generatedAt: string;
}

export class ActivityReplayExportDossierDto implements ActivityReplayExportDossier {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({
    example: "activity-replay-11111111-20261227-025000Z.md",
  })
  filename: string;

  @ApiProperty({ enum: ACTIVITY_REPLAY_EXPORT_FORMATS })
  format: ActivityReplayExportFormat;

  @ApiProperty()
  content: string;

  @ApiProperty({
    description: "导出内容（已脱敏）的 64 位小写 SHA-256 摘要",
    minLength: 64,
    maxLength: 64,
  })
  contentSha256: string;

  @ApiProperty({ minimum: 0 })
  frameCount: number;

  @ApiProperty({ enum: [true] })
  scrubbed: true;

  @ApiProperty()
  generatedAt: string;
}
