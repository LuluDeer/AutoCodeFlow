import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export const COST_OPTIMIZATION_CATEGORIES = [
  "model_right_sizing",
  "prompt_cache_opportunity",
  "retry_waste",
] as const;

export type CostOptimizationCategory =
  (typeof COST_OPTIMIZATION_CATEGORIES)[number];

export const COST_OPTIMIZATION_IMPACTS = ["high", "medium", "low"] as const;

export type CostOptimizationImpact = (typeof COST_OPTIMIZATION_IMPACTS)[number];

export const DEFAULT_OPTIMIZER_WINDOW_DAYS = 30;
export const MIN_OPTIMIZER_WINDOW_DAYS = 1;
export const MAX_OPTIMIZER_WINDOW_DAYS = 90;

/** `GET /api/cost-attribution/optimizer/recommendations` 查询参数。 */
export class CostOptimizerQueryDto {
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_OPTIMIZER_WINDOW_DAYS,
    minimum: MIN_OPTIMIZER_WINDOW_DAYS,
    maximum: MAX_OPTIMIZER_WINDOW_DAYS,
    description: "回看分析时间窗天数（1..90，默认 30）",
    example: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_OPTIMIZER_WINDOW_DAYS)
  @Max(MAX_OPTIMIZER_WINDOW_DAYS)
  days?: number;
}

/** 单条 AI 成本智能优化建议。 */
export class CostOptimizationRecommendationDto {
  @ApiProperty({
    description: "建议稳定标识（按类别与目标模型生成，便于去重与定位）",
    example: "model_right_sizing:openai-gpt-4o",
  })
  id: string;

  @ApiProperty({
    enum: COST_OPTIMIZATION_CATEGORIES,
    description:
      "省钱机会类别：model_right_sizing（模型降级）/ prompt_cache_opportunity（缓存机会）/ retry_waste（重试回退浪费）",
    example: "model_right_sizing",
  })
  category: CostOptimizationCategory;

  @ApiProperty({
    enum: COST_OPTIMIZATION_IMPACTS,
    description: "影响级别：high / medium / low",
    example: "high",
  })
  impact: CostOptimizationImpact;

  @ApiProperty({
    description: "优化目标标签（provider/model 或 model）",
    example: "openai/gpt-4o",
  })
  targetLabel: string;

  @ApiProperty({
    type: Number,
    description: "当前分析窗口内该目标实耗（微美元整数，1 USD = 1_000_000）",
    example: 120_000_000,
  })
  currentSpendMicroUsd: number;

  @ApiProperty({
    type: Number,
    description: "折算 30 天预计月省金额（微美元整数）",
    example: 78_500_000,
  })
  estimatedMonthlySavingsMicroUsd: number;

  @ApiProperty({
    description: "中文建议标题",
    example: "将 openai/gpt-4o 的高频短输出流量降级至 gpt-4o-mini",
  })
  titleZh: string;

  @ApiProperty({
    description: "英文建议标题",
    example:
      "Right-size high-frequency short-output traffic from openai/gpt-4o to gpt-4o-mini",
  })
  titleEn: string;

  @ApiProperty({
    description: "中文优化说明与量化测算明细",
  })
  detailZh: string;

  @ApiProperty({
    description: "英文优化说明与量化测算明细",
  })
  detailEn: string;

  @ApiProperty({
    description: "前端跳转治理入口路由",
    example: "/settings?tab=ai",
  })
  actionRoute: string;

  @ApiProperty({
    description: "支撑本建议的结构化量化指标",
    type: "object",
    additionalProperties: {
      oneOf: [{ type: "number" }, { type: "string" }],
    },
    example: {
      okCalls: 1200,
      shortOutputCalls: 960,
      shortOutputPct: 80,
      recommendedModel: "gpt-4o-mini",
    },
  })
  metrics: Record<string, number | string>;
}

/** `GET /api/cost-attribution/optimizer/recommendations` 响应体。 */
export class CostOptimizationReportDto {
  @ApiProperty({
    description: "报告生成时间（ISO-8601 UTC）",
    example: "2026-12-26T12:00:00.000Z",
  })
  generatedAt: string;

  @ApiProperty({
    type: Number,
    description: "本次分析回看天数（1..90）",
    example: 30,
  })
  windowDays: number;

  @ApiProperty({
    type: Number,
    description: "纳入分析的调用总数（网关台账 + 内部 AI 台账）",
    example: 18420,
  })
  analyzedCalls: number;

  @ApiProperty({
    type: Number,
    description: "分析窗口内可计价总花费（微美元整数）",
    example: 320_000_000,
  })
  totalSpendMicroUsd: number;

  @ApiProperty({
    type: Number,
    description: "去重封顶后的预计 30 天总月省金额（微美元整数）",
    example: 112_000_000,
  })
  estimatedMonthlySavingsMicroUsd: number;

  @ApiProperty({
    type: Number,
    description: "预计月省占月化总花费百分比（0..100，保留 1 位小数）",
    example: 35.0,
  })
  savingsPct: number;

  @ApiProperty({
    type: [CostOptimizationRecommendationDto],
    description: "按预计月省降序排列的高 ROI 优化建议列表",
  })
  recommendations: CostOptimizationRecommendationDto[];

  @ApiProperty({
    type: [String],
    description: "fail-open 降级跳过的数据源分片名称列表（正常时为空数组）",
    example: [],
  })
  degradedSections: string[];
}
