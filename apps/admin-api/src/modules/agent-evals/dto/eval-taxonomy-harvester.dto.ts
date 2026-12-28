import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import type { EvalRunStatus } from "../entities/eval-run.entity";
import { EVAL_RUN_STATUSES } from "../entities/eval-run.entity";
import {
  EVAL_FAILURE_CATEGORIES,
  type EvalFailureCategory,
  type EvalFailureOwnerLayer,
} from "../eval-failure-taxonomy.util";
import { EvalCaseViewDto } from "./eval-view.dto";

/** 从真实会话收获评测用例的极性枚举。 */
export const EVAL_HARVEST_POLARITIES = [
  "positive",
  "negative_anti_pattern",
] as const;
export type EvalHarvestPolarity = (typeof EVAL_HARVEST_POLARITIES)[number];

// ── 失败根因分类与 Pareto 报告 DTO ───────────────────────────────────────

export class EvalFailureCategoryDescriptorDto {
  @ApiProperty({ enum: [...EVAL_FAILURE_CATEGORIES] })
  category: EvalFailureCategory;

  @ApiProperty({ description: "中文分类名称" })
  label: string;

  @ApiProperty({ description: "英文分类名称" })
  labelEn: string;

  @ApiProperty({
    enum: [
      "planner",
      "prompt",
      "tooling",
      "runtime",
      "policy",
      "model",
      "general",
    ],
    description: "建议排查责任层",
  })
  ownerLayer: EvalFailureOwnerLayer;

  @ApiProperty({ description: "失败模式说明" })
  description: string;

  @ApiProperty({ type: [String], description: "典型触发信号" })
  typicalSignals: string[];

  @ApiProperty({ description: "建议修复动作" })
  remediationHint: string;
}

export class EvalFailureTaxonomyCatalogDto {
  @ApiProperty({ type: [EvalFailureCategoryDescriptorDto] })
  categories: EvalFailureCategoryDescriptorDto[];
}

export class EvalFailureTaxonomyBucketDto {
  @ApiProperty({ enum: [...EVAL_FAILURE_CATEGORIES] })
  category: EvalFailureCategory;

  @ApiProperty()
  label: string;

  @ApiProperty()
  labelEn: string;

  @ApiProperty({
    enum: [
      "planner",
      "prompt",
      "tooling",
      "runtime",
      "policy",
      "model",
      "general",
    ],
  })
  ownerLayer: EvalFailureOwnerLayer;

  @ApiProperty({ description: "落入该根因桶的失败用例数" })
  count: number;

  @ApiProperty({ description: "占全部失败用例的百分比（0~100，两位小数）" })
  percentage: number;

  @ApiProperty({ description: "Pareto 累计百分比（0~100，末桶收敛为 100）" })
  cumulativePct: number;

  @ApiProperty({ description: "该桶内失败用例的权重总和" })
  weightedCount: number;

  @ApiProperty({ description: "该桶平均分类置信度（0~1）" })
  avgConfidence: number;

  @ApiProperty({
    type: [String],
    description: "代表性失败用例 ID（最多 5 条）",
  })
  sampleCaseIds: string[];

  @ApiProperty({ description: "面向运维/研发的修复建议" })
  remediationHint: string;
}

export class EvalFailureTaxonomyCaseBreakdownDto {
  @ApiProperty({ format: "uuid" })
  caseId: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  caseResultId: string | null;

  @ApiProperty({ enum: [...EVAL_FAILURE_CATEGORIES] })
  category: EvalFailureCategory;

  @ApiProperty({ description: "分类置信度（0~1）" })
  confidence: number;

  @ApiProperty({ type: [String], description: "命中的确定性规则信号" })
  matchedSignals: string[];

  @ApiProperty()
  remediationHint: string;
}

export class EvalRunFailureTaxonomyDto {
  @ApiProperty({ format: "uuid" })
  runId: string;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty({ enum: [...EVAL_RUN_STATUSES] })
  runStatus: EvalRunStatus;

  @ApiPropertyOptional({ nullable: true })
  passRate: number | null;

  @ApiProperty()
  totalCases: number;

  @ApiProperty()
  passedCases: number;

  @ApiProperty()
  failedCases: number;

  @ApiProperty()
  undeterminedCases: number;

  @ApiPropertyOptional({
    type: EvalFailureTaxonomyBucketDto,
    nullable: true,
    description: "首要失败根因桶（无失败用例时为 null）",
  })
  topRootCause: EvalFailureTaxonomyBucketDto | null;

  @ApiProperty({
    type: [String],
    enum: [...EVAL_FAILURE_CATEGORIES],
    description: "覆盖前 80% 失败用例的 Pareto 关键根因集合",
  })
  pareto80Categories: EvalFailureCategory[];

  @ApiProperty({
    type: [EvalFailureTaxonomyBucketDto],
    description: "按失败数降序排列的根因 Pareto 分桶",
  })
  buckets: EvalFailureTaxonomyBucketDto[];

  @ApiProperty({
    type: [EvalFailureTaxonomyCaseBreakdownDto],
    description: "逐条失败用例的归因明细",
  })
  classifiedFailures: EvalFailureTaxonomyCaseBreakdownDto[];
}

// ── 脱敏生产会话收获评测用例 DTO ──────────────────────────────────────────

/** `POST /agent-evals/datasets/:datasetId/import-from-session` 请求体。 */
export class ImportEvalCaseFromSessionDto {
  @ApiProperty({
    format: "uuid",
    description:
      "源生产会话 ID（要求调用者具备该会话读权限：发起人/交接接收人/管理员）",
  })
  @IsUuidShape()
  sessionId: string;

  @ApiPropertyOptional({
    enum: [...EVAL_HARVEST_POLARITIES],
    default: "positive",
    description:
      "用例极性：positive=正向黄金样本；negative_anti_pattern=反面防复现回归样本",
  })
  @IsOptional()
  @IsIn([...EVAL_HARVEST_POLARITIES])
  polarity?: EvalHarvestPolarity;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 20,
    description: "可选分类标签（用于回归分组与排障检索，自动脱敏去重）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(48, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 8000,
    description: "自定义评分标准（可选；缺省按会话工具里程碑与极性自动生成）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  rubric?: string | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 1,
    description: "用例权重（1~100）",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  weight?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1000000,
    description: "排序号；缺省追加到评测集末尾",
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000)
  orderIndex?: number;

  @ApiPropertyOptional({
    default: false,
    description: "仅预览脱敏后的待导入用例而不落库（dryRun=true 不写 DB）",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class HarvestedEvalCasePreviewDto {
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
}

export class HarvestFromSessionResultDto {
  @ApiProperty({ description: "是否为仅预览模式（true 时未写入数据库）" })
  dryRun: boolean;

  @ApiProperty({ format: "uuid" })
  datasetId: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ enum: [...EVAL_HARVEST_POLARITIES] })
  polarity: EvalHarvestPolarity;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiProperty({
    type: [String],
    description: "会话中观测到的成功工具调用里程碑（保序去重）",
  })
  expectedTools: string[];

  @ApiProperty({
    type: [String],
    description: "会话中观测到的失败/拒绝/超时工具（供反面用例排查参考）",
  })
  failedTools: string[];

  @ApiProperty({
    description: "本次提取内容中是否命中并执行了密钥/PII 脱敏替换",
  })
  redactionsApplied: boolean;

  @ApiProperty({ type: HarvestedEvalCasePreviewDto })
  preview: HarvestedEvalCasePreviewDto;

  @ApiPropertyOptional({
    type: EvalCaseViewDto,
    nullable: true,
    description: "已落库的评测用例（dryRun=true 时为 null）",
  })
  createdCase: EvalCaseViewDto | null;
}
