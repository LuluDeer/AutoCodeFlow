import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { EvalDatasetScope } from "../entities/eval-dataset.entity";
import { EVAL_RUN_MODES } from "../entities/eval-run.entity";
import type { EvalRunMode, EvalRunStatus } from "../entities/eval-run.entity";

/** 评测运行摘要视图（列表 / 评测集最近运行）。 */
export class EvalRunViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty({ enum: ["running", "completed", "cancelled"] })
  status: EvalRunStatus;

  @ApiProperty({ enum: [...EVAL_RUN_MODES] })
  mode: EvalRunMode;

  @ApiProperty()
  totalCases: number;

  @ApiProperty()
  settledCases: number;

  @ApiProperty()
  passedCases: number;

  @ApiProperty()
  failedCases: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "加权通过率（0~100，两位小数）；无已结算样本时为 null",
  })
  passRate: number | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  startedAt: Date;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 评测集视图（含用例数与最近一次运行摘要）。 */
export class EvalDatasetViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty({ enum: ["private", "team"] })
  scope: EvalDatasetScope;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty({ description: "用例数量" })
  caseCount: number;

  @ApiPropertyOptional({
    type: EvalRunViewDto,
    nullable: true,
    description: "最近一次运行摘要（无运行时为 null）",
  })
  latestRun: EvalRunViewDto | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 评测集分页列表信封。 */
export class EvalDatasetListDto {
  @ApiProperty({ type: [EvalDatasetViewDto] })
  items: EvalDatasetViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 评测用例视图。 */
export class EvalCaseViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty()
  input: string;

  @ApiPropertyOptional({ nullable: true })
  expectedOutput: string | null;

  @ApiPropertyOptional({ nullable: true })
  rubric: string | null;

  @ApiProperty()
  weight: number;

  @ApiProperty()
  orderIndex: number;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 评测用例列表信封。 */
export class EvalCaseListDto {
  @ApiProperty({ type: [EvalCaseViewDto] })
  items: EvalCaseViewDto[];

  @ApiProperty()
  total: number;
}

/** 评测结果视图（运行详情内的逐条结果）。 */
export class EvalCaseResultViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty({ format: "uuid" })
  caseId: string;

  @ApiProperty()
  inputSnapshot: string;

  @ApiPropertyOptional({ nullable: true })
  expectedSnapshot: string | null;

  @ApiPropertyOptional({ nullable: true })
  rubricSnapshot: string | null;

  @ApiProperty()
  weight: number;

  @ApiPropertyOptional({ nullable: true })
  actualOutput: string | null;

  @ApiPropertyOptional({ nullable: true })
  passed: boolean | null;

  @ApiPropertyOptional({ nullable: true })
  score: number | null;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiPropertyOptional({ nullable: true })
  settledAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 评测运行详情（摘要 + 逐条结果）。 */
export class EvalRunDetailDto extends EvalRunViewDto {
  @ApiProperty({ type: [EvalCaseResultViewDto] })
  results: EvalCaseResultViewDto[];
}

/** 评测运行分页列表信封。 */
export class EvalRunListDto {
  @ApiProperty({ type: [EvalRunViewDto] })
  items: EvalRunViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 评测集通过率趋势点（按完成时间升序）。 */
export class EvalRunTrendPointDto {
  @ApiProperty()
  runId: string;

  @ApiPropertyOptional({ nullable: true })
  completedAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "加权通过率（0~100，两位小数）",
  })
  passRate: number | null;

  @ApiProperty()
  passedCases: number;

  @ApiProperty()
  totalCases: number;
}

/** 评测集统计（最近 N 次已完成运行，时间序）。 */
export class EvalDatasetStatsDto {
  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty({ type: [EvalRunTrendPointDto] })
  items: EvalRunTrendPointDto[];
}
