import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";

/** 单条会话允许携带的最大标签数量（防滥用）。 */
export const MAX_SESSION_BOOKMARK_TAGS = 10;

/** 单个标签最小字符数（去首尾空白后）。 */
export const MIN_SESSION_BOOKMARK_TAG_LENGTH = 1;

/** 单个标签最大字符数（去首尾空白后）。 */
export const MAX_SESSION_BOOKMARK_TAG_LENGTH = 32;

/** 色标最大长度。 */
export const MAX_SESSION_BOOKMARK_COLOR_LENGTH = 24;

/** 个人短备注最大长度。 */
export const MAX_SESSION_BOOKMARK_NOTE_LENGTH = 240;

/** 批量追加 / 移除标签单次最多处理的会话数量。 */
export const MAX_BATCH_TAG_SESSIONS = 50;

/**
 * 严格解析布尔型查询参数：仅接受 `true` / `false` / `1` / `0`；
 * 缺省或空串视为未指定，非法值原样透传给 `@IsBoolean()` 返回 400。
 */
function parseBooleanQueryFlag({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return value;
}

/** 对字符串数组中的字符串元素执行 trim，非字符串原样透传供 class-validator 报错。 */
function trimTagArray({ value }: { value: unknown }): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => (typeof item === "string" ? item.trim() : item));
}

/** `GET /api/agent/session-bookmarks` 查询过滤参数。 */
export class ListSessionBookmarksQueryDto {
  @IsOptional()
  @Transform(parseBooleanQueryFlag)
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description: "仅返回置顶（true）或未置顶（false）的书签记录",
    example: true,
  })
  pinned?: boolean;

  @IsOptional()
  @Transform(parseBooleanQueryFlag)
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description: "仅返回星标（true）或未星标（false）的书签记录",
    example: true,
  })
  starred?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SESSION_BOOKMARK_TAG_LENGTH)
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SESSION_BOOKMARK_TAG_LENGTH,
    description: "按自定义标签精确过滤（去除首尾空白后匹配）",
    example: "urgent",
  })
  tag?: string;
}

/** `PUT /api/agent/sessions/:sessionId/bookmark` 请求体（幂等 upsert）。 */
export class UpsertSessionBookmarkDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description:
      "是否置顶；置为 true 时自动记录 pinnedAt（已置顶时保持原时间戳），置为 false 时清空 pinnedAt",
    example: true,
  })
  pinned?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({
    type: Boolean,
    description: "是否星标收藏",
    example: false,
  })
  starred?: boolean;

  @IsOptional()
  @Transform(trimTagArray)
  @IsArray()
  @ArrayMaxSize(MAX_SESSION_BOOKMARK_TAGS)
  @IsString({ each: true })
  @MinLength(MIN_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @MaxLength(MAX_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_SESSION_BOOKMARK_TAGS,
    description:
      "自定义标签完整列表（单会话最多 10 个，单标签 1..32 字符，自动去重；传 [] 清空标签）",
    example: ["urgent", "prod"],
  })
  tags?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SESSION_BOOKMARK_COLOR_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_SESSION_BOOKMARK_COLOR_LENGTH,
    description: "可选色标（如 #3b82f6 或语义色名）；传 null 或空串清空",
    example: "#3b82f6",
  })
  color?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SESSION_BOOKMARK_NOTE_LENGTH)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_SESSION_BOOKMARK_NOTE_LENGTH,
    description: "可选个人短备注（最长 240 字符）；传 null 或空串清空",
    example: "需跟进周一发布窗口回滚预案",
  })
  note?: string | null;
}

/** `POST /api/agent/session-bookmarks/batch-tag` 请求体。 */
export class BatchTagSessionBookmarksDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_TAG_SESSIONS)
  @IsUuidShape({ each: true })
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_BATCH_TAG_SESSIONS,
    description:
      "要批量操作的会话 ID 列表（1..50 个 UUID，事务内逐条校验归属）",
    example: ["aaaa0000-0000-4000-8000-000000000001"],
  })
  sessionIds: string[];

  @IsOptional()
  @Transform(trimTagArray)
  @IsArray()
  @ArrayMaxSize(MAX_SESSION_BOOKMARK_TAGS)
  @IsString({ each: true })
  @MinLength(MIN_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @MaxLength(MAX_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_SESSION_BOOKMARK_TAGS,
    description:
      "要批量追加的标签列表（每个标签 1..32 字符；单会话合并后总数上限 10 个）",
    example: ["release-check"],
  })
  addTags?: string[];

  @IsOptional()
  @Transform(trimTagArray)
  @IsArray()
  @ArrayMaxSize(MAX_SESSION_BOOKMARK_TAGS)
  @IsString({ each: true })
  @MinLength(MIN_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @MaxLength(MAX_SESSION_BOOKMARK_TAG_LENGTH, { each: true })
  @ApiPropertyOptional({
    type: [String],
    maxItems: MAX_SESSION_BOOKMARK_TAGS,
    description:
      "要批量移除的标签列表（每个标签 1..32 字符；移除后若该书签为空且未置顶/未星标则自动清理）",
    example: ["draft"],
  })
  removeTags?: string[];
}

/** 聚合标签计数条目。 */
export class SessionBookmarkTagCountDto {
  @ApiProperty({ description: "自定义标签名称", example: "urgent" })
  tag: string;

  @ApiProperty({ description: "当前用户带有该标签的会话数", example: 3 })
  count: number;
}

/** 单条会话书签视图。 */
export class SessionBookmarkViewDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "书签记录 ID（UUID）；空态自动清理未落库时为 null",
  })
  id: string | null;

  @ApiProperty({ description: "会话 ID（UUID）" })
  sessionId: string;

  @ApiProperty({ description: "是否置顶" })
  pinned: boolean;

  @ApiProperty({ description: "是否星标" })
  starred: boolean;

  @ApiProperty({
    type: [String],
    description: "自定义标签列表（已规范化去重，单会话最多 10 个）",
  })
  tags: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "色标（如 #3b82f6 或语义色名）",
  })
  color: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "个人短备注（最长 240 字符）",
  })
  note: string | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "置顶时间；未置顶时为 null",
  })
  pinnedAt: Date | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "创建时间；未持久化空态时为 null",
  })
  createdAt: Date | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近更新时间；未持久化空态时为 null",
  })
  updatedAt: Date | null;
}

/** `PUT /api/agent/sessions/:sessionId/bookmark` 响应体。 */
export class UpsertSessionBookmarkResponseDto extends SessionBookmarkViewDto {
  @ApiProperty({
    description:
      "是否为全空且未置顶/未星标状态（true 表示已自动清理数据库空行或未落库）",
  })
  cleanedUp: boolean;
}

/** `GET /api/agent/session-bookmarks` 响应信封。 */
export class SessionBookmarkListDto {
  @ApiProperty({
    type: [SessionBookmarkViewDto],
    description: "符合过滤条件的当前用户会话书签记录（置顶优先倒序排列）",
  })
  items: SessionBookmarkViewDto[];

  @ApiProperty({
    type: [SessionBookmarkTagCountDto],
    description:
      "当前用户全量可读会话书签的聚合标签计数（按 count 降序、tag 升序）",
  })
  tagCounts: SessionBookmarkTagCountDto[];
}

/** `POST /api/agent/session-bookmarks/batch-tag` 响应体。 */
export class BatchTagSessionBookmarksResultDto {
  @ApiProperty({ description: "本次批量处理的去重会话总数" })
  processedCount: number;

  @ApiProperty({ description: "本次实际新增、更新或清理书签的会话数" })
  updatedCount: number;

  @ApiProperty({ description: "移除标签后成为全空状态并自动清理的记录数" })
  cleanedUpCount: number;

  @ApiProperty({
    type: [SessionBookmarkViewDto],
    description: "本次批量操作完成后各目标会话的最新书签视图",
  })
  items: SessionBookmarkViewDto[];
}
