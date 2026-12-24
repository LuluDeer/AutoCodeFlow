import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

/**
 * 更新知识库文档评论请求体（`PATCH /kb-comments/:id`）。
 *
 * 仅作者或管理员可改；已解决（resolved）评论一律 409。字段缺省 = 保留旧值；
 * `anchor` 传 null 表示清空锚点。
 */
export class UpdateKbCommentDto {
  @ApiPropertyOptional({ maxLength: 10000, description: "评论正文" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  content?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 500,
    description: "引用片段 / 章节锚点（传 null 清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  anchor?: string | null;
}
