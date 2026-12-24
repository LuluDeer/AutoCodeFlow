import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

/**
 * 新建知识库文档评论 / 回复请求体（`POST /kb-comments`）。
 *
 * `parentId` 非空时表示回复：服务层校验父评论存在、同文档且本身是顶层评论
 * （回复只能一层）。`mentionUserIds` 服务层去重，最多 20 个。
 */
export class CreateKbCommentDto {
  @ApiProperty({ format: "uuid", description: "所属知识库文档 id" })
  @IsString()
  @IsNotEmpty()
  @IsUuidShape()
  docId: string;

  @ApiProperty({ maxLength: 10000, description: "评论正文" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  content: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "引用片段 / 章节锚点（可空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  anchor?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    format: "uuid",
    description: "父评论 id（非空表示回复，仅支持一层回复）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  parentId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 20,
    description: "被 @ 提及的用户 id 列表（服务层去重，最多 20 个）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  mentionUserIds?: string[];
}
