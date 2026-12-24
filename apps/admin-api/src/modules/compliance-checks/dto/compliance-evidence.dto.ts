import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { COMPLIANCE_EVIDENCE_TYPES } from "../entities/compliance-evidence.entity";
import type { ComplianceEvidenceType } from "../entities/compliance-evidence.entity";

/** 备注上限（与巡检结果备注同口径）。 */
export const COMPLIANCE_EVIDENCE_NOTE_MAX = 2000;
/** 证据引用上限（与巡检结果证据同口径）。 */
export const COMPLIANCE_EVIDENCE_REF_MAX = 1000;

/** 证据链单行视图。 */
export class ComplianceEvidenceViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty({ format: "uuid" })
  templateId: string;

  @ApiProperty({ description: "当时模板 items + severity 的 canonical sha256" })
  templateVersionHash: string;

  @ApiProperty({ enum: [...COMPLIANCE_EVIDENCE_TYPES] })
  evidenceType: ComplianceEvidenceType;

  @ApiProperty({ description: "只追加证据载荷" })
  payload: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true })
  actorUserId: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 证据链分页信封（时间正序）。 */
export class ComplianceEvidenceListDto {
  @ApiProperty({ type: [ComplianceEvidenceViewDto] })
  items: ComplianceEvidenceViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** POST /compliance-evidence/runs/:runId/snapshot 响应。 */
export class ComplianceEvidenceSnapshotDto {
  @ApiProperty({ description: "当前模板指纹（64 位小写十六进制 sha256）" })
  hash: string;

  @ApiProperty({ description: "本次调用是否追加了 drift_detected 证据" })
  driftDetected: boolean;

  @ApiProperty({
    format: "uuid",
    description: "本次写入的证据行 id（幂等返回既有 snapshot id）",
  })
  evidenceId: string;
}

/** GET /compliance-evidence/verify 响应。 */
export class ComplianceEvidenceVerifyDto {
  @ApiProperty()
  matched: boolean;

  @ApiProperty()
  currentHash: string;

  @ApiProperty()
  expectedHash: string;

  @ApiProperty()
  snapshotCount: number;

  @ApiProperty()
  driftCount: number;
}

/** POST /compliance-evidence/runs/:runId/notes 请求体。 */
export class CreateComplianceEvidenceNoteDto {
  @ApiProperty({ maxLength: COMPLIANCE_EVIDENCE_NOTE_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(COMPLIANCE_EVIDENCE_NOTE_MAX)
  note: string;

  @ApiPropertyOptional({
    maxLength: COMPLIANCE_EVIDENCE_REF_MAX,
    description: "可选证据引用（链接或说明）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(COMPLIANCE_EVIDENCE_REF_MAX)
  evidenceRef?: string;
}

/** GET /compliance-evidence/verify 查询参数。 */
export class VerifyComplianceEvidenceQueryDto {
  @ApiProperty({ format: "uuid" })
  @IsUuidShape()
  runId: string;

  @ApiProperty({ description: "待比对的 64 位小写十六进制 sha256 指纹" })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  expectedHash: string;
}

/** GET /compliance-evidence/runs/:runId 查询参数（分页）。 */
export class ListComplianceEvidenceQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: [...COMPLIANCE_EVIDENCE_TYPES] })
  @IsOptional()
  @IsIn([...COMPLIANCE_EVIDENCE_TYPES])
  evidenceType?: ComplianceEvidenceType;
}
