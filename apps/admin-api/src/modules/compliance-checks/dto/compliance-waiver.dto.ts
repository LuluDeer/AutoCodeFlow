import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  COMPLIANCE_WAIVER_REASON_MAX,
  COMPLIANCE_WAIVER_DECISION_NOTE_MAX,
  type ComplianceCheckRunStatus,
  type ComplianceCheckSeverity,
} from "../compliance-checks.constants";
import {
  COMPLIANCE_WAIVER_STATUSES,
  type ComplianceWaiverEffectiveStatus,
  type ComplianceWaiverStatus,
} from "../entities/compliance-check-waiver.entity";

/** POST /compliance-checks/waivers：对未通过结果申请风险接受。 */
export class CreateComplianceWaiverDto {
  @ApiProperty({ format: "uuid", description: "未通过的巡检结果项 id" })
  @IsUuidShape()
  resultId: string;

  @ApiProperty({ maxLength: COMPLIANCE_WAIVER_REASON_MAX })
  @IsString()
  @Matches(/\S/, { message: "reason must not be blank" })
  @MaxLength(COMPLIANCE_WAIVER_REASON_MAX)
  reason: string;

  @ApiProperty({ description: "有效期截止（ISO 8601，必须晚于当前时间）" })
  @IsISO8601()
  expiresAt: string;
}

/** POST /compliance-checks/waivers/:id/approve|reject：可选的审批备注。 */
export class DecideComplianceWaiverDto {
  @ApiPropertyOptional({
    maxLength: COMPLIANCE_WAIVER_DECISION_NOTE_MAX,
    nullable: true,
    description: "审批备注（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_WAIVER_DECISION_NOTE_MAX)
  decisionNote?: string | null;
}

/** GET /compliance-checks/waivers：分页 + 状态 / 运行过滤。 */
export class ListComplianceWaiversQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...COMPLIANCE_WAIVER_STATUSES],
    description: "按有效状态过滤",
  })
  @IsOptional()
  @IsIn([...COMPLIANCE_WAIVER_STATUSES])
  status?: ComplianceWaiverStatus;

  @ApiPropertyOptional({ format: "uuid", description: "按巡检运行 id 过滤" })
  @IsOptional()
  @IsUuidShape()
  runId?: string;
}

/** 风险接受单视图。 */
export class ComplianceWaiverViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  resultId: string;

  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  templateId: string | null;

  @ApiProperty({ enum: [...COMPLIANCE_WAIVER_STATUSES] })
  status: ComplianceWaiverStatus;

  @ApiProperty({
    enum: [...COMPLIANCE_WAIVER_STATUSES],
    description: "读面有效状态：approved 且已过期时为 expired",
  })
  effectiveStatus: ComplianceWaiverEffectiveStatus;

  @ApiProperty()
  reason: string;

  @ApiProperty()
  requestedByUserId: string;

  @ApiPropertyOptional({ nullable: true })
  requestedByUsername: string | null;

  @ApiPropertyOptional({ nullable: true })
  decidedByUsername: string | null;

  @ApiPropertyOptional({ nullable: true })
  decidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  decisionNote: string | null;

  @ApiProperty()
  expiresAt: Date;

  @ApiPropertyOptional({ nullable: true })
  resultTitle: string | null;

  @ApiPropertyOptional({ enum: ["low", "medium", "high"], nullable: true })
  resultSeverity: ComplianceCheckSeverity | null;

  @ApiPropertyOptional({
    enum: ["in_progress", "completed"],
    nullable: true,
  })
  runStatus: ComplianceCheckRunStatus | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 风险接受单分页信封。 */
export class ComplianceWaiverListDto {
  @ApiProperty({ type: [ComplianceWaiverViewDto] })
  items: ComplianceWaiverViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
