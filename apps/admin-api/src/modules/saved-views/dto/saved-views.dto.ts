import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  SAVED_VIEW_SCOPES,
  SAVED_VIEW_SURFACES,
  type SavedViewScope,
  type SavedViewSurface,
} from "../entities/saved-filter-view.entity";

/** Maximum saved filter views a single user may own per surface. */
export const MAX_SAVED_VIEWS_PER_USER_PER_SURFACE = 50;

/** Maximum character length of a saved view name. */
export const MAX_SAVED_VIEW_NAME_LENGTH = 120;

/** Maximum character length of a saved view icon identifier. */
export const MAX_SAVED_VIEW_ICON_LENGTH = 40;

/** Sort-order bounds for saved views. */
export const MIN_SAVED_VIEW_SORT_ORDER = -100_000;
export const MAX_SAVED_VIEW_SORT_ORDER = 100_000;

/** Maximum distinct evidence tags a user may attach to a single session step. */
export const MAX_STEP_TAGS_PER_STEP = 10;

/** Maximum character length of a step tag label. */
export const MAX_STEP_TAG_LENGTH = 64;

/** Maximum character length of a step tag badge color token/hex. */
export const MAX_STEP_TAG_COLOR_LENGTH = 24;

/** Default badge color applied when creating a step tag without an explicit color. */
export const DEFAULT_STEP_TAG_COLOR = "blue";

/** Maximum character length of a step tag evidence note. */
export const MAX_STEP_TAG_NOTE_LENGTH = 300;

/** Default and maximum row count for cross-session step tag search. */
export const DEFAULT_STEP_TAG_SEARCH_LIMIT = 200;
export const MAX_STEP_TAG_SEARCH_LIMIT = 500;

function emptyStringToUndefined({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  return typeof value === "string" ? value.trim() : value;
}

function parseOptionalIntQuery({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^-?\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
  }
  return value;
}

// ─── Saved Filter Views Request DTOs ──────────────────────────────────────────

export class ListSavedViewsQueryDto {
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsIn(SAVED_VIEW_SURFACES)
  @ApiPropertyOptional({
    enum: SAVED_VIEW_SURFACES,
    description: "Optional control-plane surface filter",
    example: "workbench_sessions",
  })
  surface?: SavedViewSurface;

  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "Optional project UUID filter",
  })
  projectId?: string;

  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsIn(SAVED_VIEW_SCOPES)
  @ApiPropertyOptional({
    enum: SAVED_VIEW_SCOPES,
    description: "Optional scope filter (private or team)",
  })
  scope?: SavedViewScope;
}

export class CreateSavedViewDto {
  @IsIn(SAVED_VIEW_SURFACES)
  @ApiProperty({
    enum: SAVED_VIEW_SURFACES,
    description: "Target control-plane surface for this saved filter view",
    example: "workbench_sessions",
  })
  surface: SavedViewSurface;

  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SAVED_VIEW_NAME_LENGTH)
  @ApiProperty({
    type: String,
    maxLength: MAX_SAVED_VIEW_NAME_LENGTH,
    description: "Display name for the saved view (trimmed & secret-scrubbed)",
    example: "High-priority P1 sessions",
  })
  name: string;

  @IsOptional()
  @IsIn(SAVED_VIEW_SCOPES)
  @ApiPropertyOptional({
    enum: SAVED_VIEW_SCOPES,
    default: "private",
    description: "Visibility scope (`private` or `team`)",
  })
  scope?: SavedViewScope;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Optional project UUID to scope team visibility",
  })
  projectId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SAVED_VIEW_ICON_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_SAVED_VIEW_ICON_LENGTH,
    description: "Optional icon token or short glyph",
    example: "filter",
  })
  icon?: string | null;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: Object,
    description: "Sanitized filter criteria JSON object",
    example: { status: ["failed", "waiting_input"], pinnedOnly: true },
  })
  filtersJson?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: "Optional sanitized sort specification JSON object",
    example: { field: "updatedAt", order: "desc" },
  })
  sortJson?: Record<string, unknown> | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: "Pin this view to the top of the filter bar",
  })
  pinned?: boolean;

  @IsOptional()
  @IsInt()
  @Min(MIN_SAVED_VIEW_SORT_ORDER)
  @Max(MAX_SAVED_VIEW_SORT_ORDER)
  @ApiPropertyOptional({
    type: Number,
    default: 0,
    description: "Ascending display order within pinned/unpinned groups",
  })
  sortOrder?: number;
}

export class UpdateSavedViewDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SAVED_VIEW_NAME_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SAVED_VIEW_NAME_LENGTH,
    description: "Updated display name (trimmed & secret-scrubbed)",
  })
  name?: string;

  @IsOptional()
  @IsIn(SAVED_VIEW_SCOPES)
  @ApiPropertyOptional({
    enum: SAVED_VIEW_SCOPES,
    description: "Updated visibility scope (`private` or `team`)",
  })
  scope?: SavedViewScope;

  @IsOptional()
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "Updated project UUID scope (or null for workspace-level)",
  })
  projectId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SAVED_VIEW_ICON_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_SAVED_VIEW_ICON_LENGTH,
    description: "Updated icon token (or null to clear)",
  })
  icon?: string | null;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: Object,
    description: "Replacement sanitized filter criteria JSON object",
  })
  filtersJson?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: "Updated sanitized sort specification JSON object (or null)",
  })
  sortJson?: Record<string, unknown> | null;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description: "Pin or unpin this saved view",
  })
  pinned?: boolean;

  @IsOptional()
  @IsInt()
  @Min(MIN_SAVED_VIEW_SORT_ORDER)
  @Max(MAX_SAVED_VIEW_SORT_ORDER)
  @ApiPropertyOptional({
    type: Number,
    description: "Updated ascending display order",
  })
  sortOrder?: number;
}

// ─── Saved Filter Views Response DTOs ─────────────────────────────────────────

export class SavedFilterViewDto {
  @ApiProperty({ type: String })
  id: string;

  @ApiProperty({ type: Number })
  ownerUserId: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  projectId: string | null;

  @ApiProperty({ enum: SAVED_VIEW_SCOPES })
  scope: SavedViewScope;

  @ApiProperty({ enum: SAVED_VIEW_SURFACES })
  surface: SavedViewSurface;

  @ApiProperty({ type: String })
  name: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  icon: string | null;

  @ApiProperty({ type: Object })
  filtersJson: Record<string, unknown>;

  @ApiPropertyOptional({ type: Object, nullable: true })
  sortJson: Record<string, unknown> | null;

  @ApiProperty({ type: Boolean })
  pinned: boolean;

  @ApiProperty({ type: Number })
  sortOrder: number;

  @ApiProperty({ type: String })
  createdAt: string;

  @ApiProperty({ type: String })
  updatedAt: string;
}

export class SavedFilterViewListResponseDto {
  @ApiProperty({ type: [SavedFilterViewDto] })
  items: SavedFilterViewDto[];

  @ApiProperty({ type: Number })
  total: number;
}

export class DeleteSavedViewResponseDto {
  @ApiProperty({ type: Boolean })
  deleted: boolean;

  @ApiProperty({ type: String })
  id: string;
}

// ─── Step-Level Evidence Tag Request DTOs ─────────────────────────────────────

export class SearchStepTagsQueryDto {
  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsString()
  @MaxLength(MAX_STEP_TAG_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_STEP_TAG_LENGTH,
    description: "Optional exact tag label filter (trimmed)",
    example: "root-cause",
  })
  tag?: string;

  @IsOptional()
  @Transform(emptyStringToUndefined)
  @IsUuidShape()
  @ApiPropertyOptional({
    type: String,
    description: "Optional Agent session UUID filter",
  })
  sessionId?: string;

  @IsOptional()
  @Transform(parseOptionalIntQuery)
  @IsInt()
  @Min(1)
  @Max(MAX_STEP_TAG_SEARCH_LIMIT)
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_STEP_TAG_SEARCH_LIMIT,
    maximum: MAX_STEP_TAG_SEARCH_LIMIT,
    description: "Maximum matching step tags to return (1..500)",
  })
  limit?: number;
}

export class UpsertStepTagDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_STEP_TAG_LENGTH)
  @ApiProperty({
    type: String,
    maxLength: MAX_STEP_TAG_LENGTH,
    description: "Evidence tag label (1..64 chars after trim)",
    example: "root-cause",
  })
  tag: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_STEP_TAG_COLOR_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_STEP_TAG_COLOR_LENGTH,
    default: DEFAULT_STEP_TAG_COLOR,
    description:
      "Visual color token or hex value matching /^[#a-zA-Z0-9_-]{1,24}$/",
    example: "red",
  })
  color?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_STEP_TAG_NOTE_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_STEP_TAG_NOTE_LENGTH,
    description: "Optional evidence note (max 300 chars, secret-scrubbed)",
    example: "Confirmed DB deadlock triggered retry loop",
  })
  note?: string | null;
}

// ─── Step-Level Evidence Tag Response DTOs ────────────────────────────────────

export class AgentStepTagDto {
  @ApiProperty({ type: String })
  id: string;

  @ApiProperty({ type: String })
  sessionId: string;

  @ApiProperty({ type: Number })
  stepSeq: number;

  @ApiProperty({ type: Number })
  userId: number;

  @ApiProperty({ type: String })
  tag: string;

  @ApiProperty({ type: String })
  color: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  note: string | null;

  @ApiProperty({ type: String })
  createdAt: string;
}

export class SessionStepTagsResponseDto {
  @ApiProperty({ type: String })
  sessionId: string;

  @ApiProperty({ type: [AgentStepTagDto] })
  items: AgentStepTagDto[];
}

export class StepTagCatalogEntryDto {
  @ApiProperty({ type: String })
  tag: string;

  @ApiProperty({ type: Number })
  count: number;
}

export class SearchStepTagsResponseDto {
  @ApiProperty({ type: [AgentStepTagDto] })
  items: AgentStepTagDto[];

  @ApiProperty({ type: [StepTagCatalogEntryDto] })
  tagCatalog: StepTagCatalogEntryDto[];
}

export class DeleteStepTagResponseDto {
  @ApiProperty({ type: Boolean })
  deleted: boolean;
}
