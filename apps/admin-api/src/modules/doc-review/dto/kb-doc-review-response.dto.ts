import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { KbDocReviewStatus } from "../entities/kb-doc-review.entity";

/** 复审记录视图对象。 */
export class KbDocReviewViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  docId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "文档标题（文档缺失时为 null，不阻断列表）",
  })
  docTitle: string | null;

  @ApiProperty()
  ownerUserId: string;

  @ApiProperty()
  dueAt: Date;

  @ApiProperty({ enum: ["pending", "reviewed", "snoozed"] })
  status: KbDocReviewStatus;

  @ApiPropertyOptional({ nullable: true })
  lastReviewedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  lastNotifiedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  notes: string | null;

  @ApiPropertyOptional({ nullable: true })
  createdByUserId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 列表信封（items + 分页游标）。 */
export class KbDocReviewListDto {
  @ApiProperty({ type: [KbDocReviewViewDto] })
  items: KbDocReviewViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** ensure 批量补建结果。 */
export class KbDocReviewEnsureResultDto {
  @ApiProperty({ description: "本次新建的复审记录数" })
  created: number;

  @ApiProperty({ description: "已有记录 / 唯一索引冲突而跳过的文档数" })
  skipped: number;
}

/** 管理面统计口径：due = pending 总数；overdue = pending 且已过期。 */
export class KbDocReviewStatsDto {
  @ApiProperty({ description: "复审记录总数" })
  total: number;

  @ApiProperty({ description: "待复审（status=pending）数量" })
  due: number;

  @ApiProperty({ description: "已逾期未复审（pending 且 dueAt < now）数量" })
  overdue: number;

  @ApiProperty({ description: "已复审（status=reviewed）数量" })
  reviewed: number;
}
