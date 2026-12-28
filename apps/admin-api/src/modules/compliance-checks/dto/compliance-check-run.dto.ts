import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  COMPLIANCE_CHECK_EVIDENCE_MAX,
  COMPLIANCE_CHECK_NOTE_MAX,
  COMPLIANCE_CHECK_RUN_STATUSES,
  type ComplianceCheckRunStatus,
} from "../compliance-checks.constants";

/** POST /compliance-checks/runs：按模板发起一次巡检。 */
export class CreateComplianceCheckRunDto {
  @ApiProperty({ format: "uuid", description: "巡检模板 id（必须存在且启用）" })
  @IsUuidShape()
  templateId: string;
}

/** GET /compliance-checks/runs：运行列表过滤（分页 + 状态 / 模板）。 */
export class ListComplianceCheckRunsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...COMPLIANCE_CHECK_RUN_STATUSES],
    description: "按状态过滤",
  })
  @IsOptional()
  @IsIn([...COMPLIANCE_CHECK_RUN_STATUSES])
  status?: ComplianceCheckRunStatus;

  @ApiPropertyOptional({ format: "uuid", description: "按模板 id 过滤" })
  @IsOptional()
  @IsUuidShape()
  templateId?: string;
}

/** PATCH /compliance-checks/runs/:runId/results/:resultId：提交单项结果。 */
export class PatchComplianceCheckResultDto {
  @ApiProperty({ description: "是否通过（true 通过 / false 不通过）" })
  @IsBoolean()
  passed: boolean;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_NOTE_MAX,
    nullable: true,
    description: "备注（null / 空串 = 清空；缺省 = 保留原值）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_NOTE_MAX)
  note?: string | null;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_CHECK_EVIDENCE_MAX,
    nullable: true,
    description: "证据链接或说明（null / 空串 = 清空；缺省 = 保留原值）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_CHECK_EVIDENCE_MAX)
  evidence?: string | null;
}
