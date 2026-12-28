import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  ComplianceCheckRunStatus,
  ComplianceCheckSeverity,
} from "../compliance-checks.constants";

/** 模板检查项视图。 */
export class ComplianceCheckTemplateItemViewDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ enum: ["low", "medium", "high"] })
  severity: ComplianceCheckSeverity;
}

/** 合规巡检模板视图。 */
export class ComplianceCheckTemplateViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  category: string | null;

  @ApiProperty({ type: [ComplianceCheckTemplateItemViewDto] })
  items: ComplianceCheckTemplateItemViewDto[];

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 模板列表信封。 */
export class ComplianceCheckTemplateListDto {
  @ApiProperty({ type: [ComplianceCheckTemplateViewDto] })
  items: ComplianceCheckTemplateViewDto[];
}

/** 巡检结果项视图。 */
export class ComplianceCheckResultViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  runId: string;

  @ApiProperty()
  itemKey: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ enum: ["low", "medium", "high"] })
  severity: ComplianceCheckSeverity;

  @ApiPropertyOptional({
    nullable: true,
    description: "null = 未填写；true = 通过；false = 不通过",
  })
  passed: boolean | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidence: string | null;

  @ApiPropertyOptional({ nullable: true })
  checkedByUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  checkedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 巡检运行视图（列表项，不含结果明细）。 */
export class ComplianceCheckRunViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  templateId: string;

  @ApiProperty()
  templateName: string;

  @ApiProperty({ enum: ["in_progress", "completed"] })
  status: ComplianceCheckRunStatus;

  @ApiProperty()
  totalItems: number;

  @ApiProperty()
  passedItems: number;

  @ApiProperty()
  failedItems: number;

  @ApiProperty()
  startedByUserId: string;

  @ApiProperty()
  startedAt: Date;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 巡检运行详情（含结果项列表）。 */
export class ComplianceCheckRunDetailDto extends ComplianceCheckRunViewDto {
  @ApiProperty({ type: [ComplianceCheckResultViewDto] })
  results: ComplianceCheckResultViewDto[];
}

/** 运行列表分页信封。 */
export class ComplianceCheckRunListDto {
  @ApiProperty({ type: [ComplianceCheckRunViewDto] })
  items: ComplianceCheckRunViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 模板统计里的单次已完成运行摘要。 */
export class ComplianceCheckRunSummaryDto {
  @ApiProperty()
  runId: string;

  @ApiProperty({ enum: ["in_progress", "completed"] })
  status: ComplianceCheckRunStatus;

  @ApiProperty()
  startedAt: Date;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiProperty()
  passedItems: number;

  @ApiProperty()
  failedItems: number;

  @ApiProperty()
  totalItems: number;

  @ApiProperty({ description: "通过率（0-100，保留 2 位小数）" })
  passRate: number;
}

/** 模板统计视图（GET /compliance-checks/templates/:id/stats）。 */
export class ComplianceCheckTemplateStatsDto {
  @ApiProperty()
  templateId: string;

  @ApiProperty({ description: "该模板累计巡检运行数（含进行中）" })
  totalRuns: number;

  @ApiProperty({ description: "该模板累计已完成运行数" })
  completedRuns: number;

  @ApiProperty({
    type: [ComplianceCheckRunSummaryDto],
    description: "最近 20 次已完成运行（completedAt 倒序）",
  })
  recentRuns: ComplianceCheckRunSummaryDto[];

  @ApiPropertyOptional({
    type: ComplianceCheckRunSummaryDto,
    nullable: true,
    description: "最近一次运行（按创建时间倒序，任意状态）",
  })
  lastRun: ComplianceCheckRunSummaryDto | null;
}
