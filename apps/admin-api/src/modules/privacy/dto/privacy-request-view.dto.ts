import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  PrivacyRequestStatus,
  PrivacyRequestType,
} from "../entities/privacy-request.entity";

/**
 * 隐私请求视图对象（管理台 / 本人共用）。
 *
 * `result` 只在详情返回（列表恒为 undefined，避免把 5MB 快照塞进列表）。
 */
export class PrivacyRequestViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: "数据主体用户 id" })
  subjectUserId: string;

  @ApiProperty({ description: "发起人用户 id" })
  requestedByUserId: string;

  @ApiProperty({ enum: ["export", "erasure"] })
  type: PrivacyRequestType;

  @ApiProperty({
    enum: [
      "pending",
      "approved",
      "rejected",
      "processing",
      "completed",
      "failed",
    ],
  })
  status: PrivacyRequestStatus;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    nullable: true,
    description: "导出快照或删除摘要（仅详情返回）",
  })
  result?: Record<string, unknown> | null;

  @ApiPropertyOptional({ nullable: true })
  approvedByUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  approvedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  errorMessage: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 隐私请求列表信封。 */
export class PrivacyRequestListDto {
  @ApiProperty({ type: [PrivacyRequestViewDto] })
  items: PrivacyRequestViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
