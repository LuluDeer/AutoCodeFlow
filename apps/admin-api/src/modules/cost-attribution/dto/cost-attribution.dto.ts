import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, Min } from "class-validator";

import {
  COST_ATTRIBUTION_GROUP_BY,
  COST_DEFAULT_PAGE_SIZE,
  COST_MAX_PAGE_SIZE,
} from "../cost-attribution.types";

/** `GET /api/cost-attribution` 与 `/export` 的查询参数。 */
export class CostAttributionQueryDto {
  @ApiPropertyOptional({
    enum: COST_ATTRIBUTION_GROUP_BY,
    default: "project",
    description: "归因维度：project / team / employee",
  })
  @IsOptional()
  @IsString()
  groupBy?: string;

  @ApiPropertyOptional({
    description: "窗起点（ISO 时刻或 YYYY-MM-DD，缺省回看 30 天）",
  })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({
    description: "窗终点（ISO 时刻或 YYYY-MM-DD，缺省为当前时刻）",
  })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1, description: "页码" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    default: COST_DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: COST_MAX_PAGE_SIZE,
    description: "每页条数（导出忽略此参数）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COST_MAX_PAGE_SIZE)
  pageSize?: number;
}

/** 单条归因明细。 */
export class CostAttributionItemDto {
  @ApiProperty({ description: "稳定分组键" })
  key: string;

  @ApiProperty({ description: "展示名；查不到归属时为「无项目」/「未分组」" })
  label: string;

  @ApiProperty({ description: "成功调用次数" })
  calls: number;

  @ApiProperty({ description: "输入 token 合计" })
  promptTokens: number;

  @ApiProperty({ description: "输出 token 合计" })
  completionTokens: number;

  @ApiProperty({
    type: String,
    description: "成本（微美元整数，bigint 字符串；无价格记 0）",
  })
  costMicroUsd: string;

  @ApiProperty({ description: "命中单价的调用次数" })
  pricedCalls: number;

  @ApiProperty({ description: "未命中单价的调用次数（金额恒记 0，不编造）" })
  unpricedCalls: number;
}

/** 过滤集合汇总。 */
export class CostAttributionSummaryDto {
  @ApiProperty({
    type: String,
    description: "总成本（微美元整数，bigint 字符串）",
  })
  totalCostMicroUsd: string;

  @ApiProperty({ description: "成功调用总次数" })
  totalCalls: number;

  @ApiProperty({ description: "未计价调用总次数" })
  unpricedCalls: number;

  @ApiProperty({
    description: "未计价覆盖率（unpricedCalls / totalCalls，0..1）",
  })
  unpricedCoverage: number;
}

/** 分页响应。 */
export class CostAttributionResultDto {
  @ApiProperty({ type: [CostAttributionItemDto] })
  items: CostAttributionItemDto[];

  @ApiProperty({ description: "分组总数（与分页无关）" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty({ type: CostAttributionSummaryDto })
  summary: CostAttributionSummaryDto;
}
