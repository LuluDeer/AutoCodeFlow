import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  LegalHoldStatus,
  LegalHoldSubjectType,
} from "../entities/legal-hold.entity";
import {
  LEGAL_HOLD_STATUSES,
  LEGAL_HOLD_SUBJECT_TYPES,
} from "../entities/legal-hold.entity";

/** 保留策略视图。 */
export class RetentionPolicyViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  dataClass: string;

  @ApiProperty()
  retentionDays: number;

  @ApiPropertyOptional({ nullable: true })
  maxBytes: string | null;

  @ApiProperty({ type: [String] })
  truncateColumns: string[];

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 法律保留视图。 */
export class LegalHoldViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: [...LEGAL_HOLD_SUBJECT_TYPES] })
  subjectType: LegalHoldSubjectType;

  @ApiProperty()
  subjectId: string;

  @ApiProperty()
  reason: string;

  @ApiProperty({ enum: [...LEGAL_HOLD_STATUSES] })
  status: LegalHoldStatus;

  @ApiProperty()
  createdByUserId: string;

  @ApiPropertyOptional({ nullable: true })
  releasedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 单个数据类的扫描结果（只含计数，不含数据正文）。 */
export class RetentionSweepClassResultDto {
  @ApiProperty()
  dataClass: string;

  @ApiProperty({ description: "实际删除行数；dryRun 时为预计删除行数" })
  deleted: number;

  @ApiProperty({ description: "因生效法律保留而跳过的行数" })
  skippedByHold: number;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  retentionDays: number | null;

  @ApiPropertyOptional({ nullable: true })
  cutoff: string | null;
}

/** 扫描汇总。 */
export class RetentionSweepResultDto {
  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  ranAt: string;

  @ApiProperty({ type: [RetentionSweepClassResultDto] })
  results: RetentionSweepClassResultDto[];

  @ApiProperty()
  totalDeleted: number;

  @ApiProperty()
  totalSkippedByHold: number;
}
