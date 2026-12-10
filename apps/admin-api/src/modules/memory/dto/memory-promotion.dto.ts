import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import type { MemorySensitivity } from "../entities/memory.entity";
import type { MemoryPromotionStatus } from "../entities/memory-promotion-request.entity";

/** 申请理由上限（与迁移 `reason varchar(500)` 同口径）。 */
export const MEMORY_PROMOTION_REASON_MAX_LENGTH = 500;

/** 升格状态的合法值域（与迁移 CHECK 同口径）。 */
export const MEMORY_PROMOTION_STATUSES: readonly MemoryPromotionStatus[] = [
  "pending",
  "approved",
  "rejected",
];

/** POST /api/employees/:id/memories/:memoryId/promote 请求体。 */
export class PromoteMemoryDto {
  @ApiPropertyOptional({ maxLength: MEMORY_PROMOTION_REASON_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MEMORY_PROMOTION_REASON_MAX_LENGTH)
  reason?: string;
}

/** approve/reject 共用的决定备注（只进 update + 审计，不改正文）。 */
export class MemoryPromotionDecisionDto {
  @ApiPropertyOptional({ maxLength: MEMORY_PROMOTION_REASON_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(MEMORY_PROMOTION_REASON_MAX_LENGTH)
  decisionNote?: string;
}

/** 升格申请行（实体列原样投影，驼峰命名）。 */
export class MemoryPromotionRequestResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() memoryId: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() requesterUserId: number;
  @ApiProperty() teamId: string;
  @ApiProperty({ enum: MEMORY_PROMOTION_STATUSES })
  status: MemoryPromotionStatus;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ type: String, nullable: true }) decisionNote: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true })
  decidedAt: Date | null;
  @ApiProperty({ type: String, nullable: true }) decidedBy: string | null;
  @ApiProperty({ type: String, nullable: true }) promotedMemoryId:
    string | null;
  @ApiProperty({ type: String, format: "date-time" }) createdAt: Date;
  @ApiProperty({ type: String, format: "date-time" }) updatedAt: Date;
}

/** 团队记忆列表行：只暴露团队读面允许的字段，private 行永不出现。 */
export class TeamMemoryResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeId: string;
  @ApiProperty() scope: string;
  @ApiProperty() content: string;
  @ApiProperty({ enum: ["public", "internal", "sensitive"] })
  sensitivity: MemorySensitivity;
  @ApiProperty({ type: String, format: "date-time" }) createdAt: Date;
  @ApiProperty({ type: String, nullable: true }) promotedFrom: string | null;
}

/** 团队记忆分页信封。 */
export class TeamMemoryPageDto {
  @ApiProperty({ type: [TeamMemoryResponseDto] })
  data: TeamMemoryResponseDto[];

  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
}

/** ADMIN 升格队列行：申请行 + join memory 正文/敏感级 + 申请人 username。 */
export class MemoryPromotionItemDto extends MemoryPromotionRequestResponseDto {
  @ApiProperty({ type: String, nullable: true }) requesterUsername:
    string | null;
  @ApiProperty() memoryContent: string;
  @ApiProperty({ enum: ["public", "internal", "sensitive"] })
  memorySensitivity: MemorySensitivity;
}

/** ADMIN 升格队列分页信封。 */
export class MemoryPromotionListDto {
  @ApiProperty({ type: [MemoryPromotionItemDto] })
  data: MemoryPromotionItemDto[];

  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
}

/** ADMIN 升格队列查询：可选 status 过滤 + 全站分页约定（20/100）。 */
export class ListMemoryPromotionsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: MEMORY_PROMOTION_STATUSES })
  @IsOptional()
  @IsIn(MEMORY_PROMOTION_STATUSES as readonly string[])
  status?: MemoryPromotionStatus;
}

/** approve 成功回执。 */
export class MemoryPromotionApproveResponseDto {
  @ApiProperty() requestId: string;
  @ApiProperty({ enum: ["approved"] }) status: "approved";
  @ApiProperty() promotedMemoryId: string;
}

/** reject 成功回执。 */
export class MemoryPromotionRejectResponseDto {
  @ApiProperty() requestId: string;
  @ApiProperty({ enum: ["rejected"] }) status: "rejected";
}
