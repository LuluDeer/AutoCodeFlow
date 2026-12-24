import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/** `GET /kb-comment-annotations` 查询参数：docId 必填。 */
export class ListKbCommentAnnotationsQueryDto {
  @ApiProperty({ format: "uuid", description: "知识库文档 id（必填）" })
  @IsString()
  @IsNotEmpty()
  @IsUuidShape()
  docId: string;

  @ApiPropertyOptional({
    default: false,
    description: "true 时同时包含已解决评论；默认只返回未解决评论",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  includeResolved?: boolean;
}

/** `GET /kb-comment-annotations/summary` 查询参数：docId 必填。 */
export class KbCommentAnnotationSummaryQueryDto {
  @ApiProperty({ format: "uuid", description: "知识库文档 id（必填）" })
  @IsString()
  @IsNotEmpty()
  @IsUuidShape()
  docId: string;
}

/** `POST /kb-comment-annotations/:commentId/validate` 请求体。 */
export class ValidateKbCommentAnnotationDto {
  @ApiPropertyOptional({
    description: "当前文档正文；给出时按锚点文本是否在正文中复核有效性",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  docContent?: string;
}

/** 单条批注的锚点健康度视图。 */
export class KbCommentAnnotationItemDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  docId: string;

  @ApiProperty()
  authorUserId: string;

  @ApiProperty()
  content: string;

  @ApiPropertyOptional({ nullable: true })
  anchor: string | null;

  @ApiProperty({ enum: ["open", "resolved"] })
  status: "open" | "resolved";

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ description: "锚点是否有效；无锚点评论视为 true" })
  anchorValid: boolean;

  @ApiPropertyOptional({ nullable: true, description: "锚点文本 sha256 摘要" })
  anchorHash: string | null;

  @ApiProperty({
    description: "需要关注：open 且（锚点失效或已超过 7 天未解决）",
  })
  needsAttention: boolean;
}

/** `GET /kb-comment-annotations` 响应信封（已按未解决优先排序）。 */
export class KbCommentAnnotationListDto {
  @ApiProperty({ type: [KbCommentAnnotationItemDto] })
  items: KbCommentAnnotationItemDto[];

  @ApiProperty()
  total: number;
}

/** `POST /kb-comment-annotations/:commentId/validate` 响应。 */
export class KbCommentAnnotationValidateDto {
  @ApiProperty({ format: "uuid" })
  commentId: string;

  @ApiProperty()
  valid: boolean;

  @ApiProperty()
  anchor: string;

  @ApiProperty({ description: "锚点文本 sha256 摘要" })
  anchorHash: string;
}

/** `GET /kb-comment-annotations/summary` 响应（批注健康度）。 */
export class KbCommentAnnotationSummaryDto {
  @ApiProperty()
  total: number;

  @ApiProperty()
  open: number;

  @ApiProperty()
  resolved: number;

  @ApiProperty({ description: "锚点失效的批注数（含已解决评论）" })
  staleAnchors: number;

  @ApiProperty({ description: "open 且（锚点失效或超过 7 天）的批注数" })
  needsAttention: number;
}
