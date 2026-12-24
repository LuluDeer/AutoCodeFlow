import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  AnnouncementAudienceType,
  AnnouncementPriority,
  AnnouncementStatus,
} from "../entities/announcement.entity";

/** 公告视图对象（列表项与详情同形）。 */
export class AnnouncementViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  content: string;

  @ApiPropertyOptional({ nullable: true })
  category: string | null;

  @ApiProperty({ enum: ["normal", "important", "urgent"] })
  priority: AnnouncementPriority;

  @ApiProperty({ enum: ["all", "role", "project"] })
  audienceType: AnnouncementAudienceType;

  @ApiProperty({ type: [String] })
  audienceRoles: string[];

  @ApiProperty({ type: [String] })
  audienceProjectIds: string[];

  @ApiProperty({ enum: ["draft", "published", "archived"] })
  status: AnnouncementStatus;

  @ApiProperty()
  pinned: boolean;

  @ApiPropertyOptional({ nullable: true })
  publishedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  expiresAt: Date | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ description: "当前用户是否已读" })
  read: boolean;
}

/** 分页列表信封。 */
export class AnnouncementListDto {
  @ApiProperty({ type: [AnnouncementViewDto] })
  items: AnnouncementViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 未读数量。 */
export class AnnouncementUnreadCountDto {
  @ApiProperty({ description: "当前用户可见的已发布未过期公告中未读数量" })
  count: number;
}

/** 已读回执写入结果（幂等：重复标记返回首次已读时间）。 */
export class AnnouncementReadResultDto {
  @ApiProperty()
  announcementId: string;

  @ApiProperty()
  readAt: Date;
}
