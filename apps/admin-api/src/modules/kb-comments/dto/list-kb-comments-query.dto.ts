import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional, IsString } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  KB_COMMENT_STATUSES,
  type KbCommentStatus,
} from "../entities/kb-comment.entity";

/**
 * `GET /kb-comments` 查询参数。
 *
 * `docId` 可选（推荐必填）：给出时先校验文档存在并按文档过滤；缺省列出
 * 全部文档评论（仍分页）。`mine=true` 只看当前用户作者的评论。
 */
export class ListKbCommentsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "按知识库文档 id 过滤（给出时校验文档存在）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  docId?: string;

  @ApiPropertyOptional({
    enum: [...KB_COMMENT_STATUSES],
    description: "按评论状态过滤",
  })
  @IsOptional()
  @IsIn([...KB_COMMENT_STATUSES])
  status?: KbCommentStatus;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只返回当前用户作者的评论",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  mine?: boolean;
}
