import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { KbCommentStatus } from "../entities/kb-comment.entity";

/** 评论视图对象。 */
export class KbCommentViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  docId: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  parentId: string | null;

  @ApiProperty()
  authorUserId: string;

  @ApiProperty()
  content: string;

  @ApiPropertyOptional({ nullable: true })
  anchor: string | null;

  @ApiProperty({ type: [String] })
  mentionUserIds: string[];

  @ApiProperty({ enum: ["open", "resolved"] })
  status: KbCommentStatus;

  @ApiPropertyOptional({ nullable: true })
  resolvedByUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  resolvedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 列表项视图：在评论视图上附加直接回复数。 */
export class KbCommentListItemDto extends KbCommentViewDto {
  @ApiProperty({ description: "直接回复（子评论）数量" })
  replyCount: number;
}

/** 分页列表信封。 */
export class KbCommentListDto {
  @ApiProperty({ type: [KbCommentListItemDto] })
  items: KbCommentListItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 文档评论统计（`GET /kb-comments/summary?docId=`）。 */
export class KbCommentSummaryDto {
  @ApiProperty({ description: "评论总数（含回复）" })
  total: number;

  @ApiProperty({ description: "待处理（open）数量" })
  open: number;

  @ApiProperty({ description: "已解决（resolved）数量" })
  resolved: number;

  @ApiProperty({ description: "参与评论的去重作者数" })
  participants: number;
}
