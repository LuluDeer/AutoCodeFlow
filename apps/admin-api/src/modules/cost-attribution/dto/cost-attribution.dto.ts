import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from "class-validator";

import {
  COST_ATTRIBUTION_GROUP_BY,
  COST_ATTRIBUTION_SOURCES,
  COST_DEFAULT_PAGE_SIZE,
  COST_MAX_PAGE_SIZE,
  type CostAttributionGroupBy,
  type CostAttributionSnapshotPayload,
} from "../cost-attribution.types";

/** `GET /api/cost-attribution` 与 `/export` 的查询参数。 */
export class CostAttributionQueryDto {
  @ApiPropertyOptional({
    enum: COST_ATTRIBUTION_GROUP_BY,
    default: "project",
    description: "归因维度：project / team（部门）/ employee",
  })
  @IsOptional()
  @IsString()
  groupBy?: string;

  @ApiPropertyOptional({
    enum: COST_ATTRIBUTION_SOURCES,
    default: "gateway",
    description:
      "数据来源：gateway（仅网关，默认）/ agent_step（仅 Agent 步骤）/ both（网关与 Agent 步骤并排对账）",
  })
  @IsOptional()
  @IsIn(COST_ATTRIBUTION_SOURCES)
  source?: string;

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

  @ApiPropertyOptional({
    description: "W47-2 命中 Prompt Cache 的输入 token 合计",
  })
  cachedInputTokens?: number;

  @ApiPropertyOptional({
    description:
      "W47-2 Prompt Cache 命中率（cachedInputTokens / promptTokens，0..1）",
  })
  cacheHitRate?: number;

  @ApiPropertyOptional({
    type: String,
    description:
      "W47-2 Prompt Cache 节省成本合计（微美元整数串，bigint 字符串）",
  })
  cacheSavingsMicroUsd?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      "Agent 步骤成本（微美元整数串；source 为 both / agent_step 时返回）",
  })
  agentStepCostMicroUsd?: string;

  @ApiPropertyOptional({
    description: "Agent 步骤成本（USD；source 为 both / agent_step 时返回）",
  })
  agentStepCostUsd?: number;

  @ApiPropertyOptional({
    type: String,
    description:
      "网关与 Agent 步骤对账差额（微美元整数串；gateway - agent_step）",
  })
  reconciliationDeltaMicroUsd?: string;

  @ApiPropertyOptional({
    description: "网关与 Agent 步骤对账差额（USD；gateway - agent_step）",
  })
  reconciliationDeltaUsd?: number;

  @ApiPropertyOptional({
    description: "已计价 Agent 步骤数（source 为 both / agent_step 时返回）",
  })
  agentStepCount?: number;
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

  @ApiProperty({
    description: "汇总金额是否仅为下界（unpricedCalls > 0 时为 true）",
  })
  @IsBoolean()
  amountIsLowerBound: boolean;

  @ApiPropertyOptional({
    description:
      "W47-2 命中 Prompt Cache 的输入 token 总计（存在缓存指标时返回）",
  })
  cachedInputTokens?: number;

  @ApiPropertyOptional({
    description:
      "W47-2 整体 Prompt Cache 命中率（cachedInputTokens / totalPromptTokens，0..1，存在缓存指标时返回）",
  })
  cacheHitRate?: number;

  @ApiPropertyOptional({
    type: String,
    description:
      "W47-2 Prompt Cache 节省总金额（微美元整数串，存在缓存指标时返回）",
  })
  cacheSavingsMicroUsd?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      "Agent 步骤总成本（微美元整数串；source 为 both / agent_step 时返回）",
  })
  totalAgentStepCostMicroUsd?: string;

  @ApiPropertyOptional({
    description: "Agent 步骤总成本（USD；source 为 both / agent_step 时返回）",
  })
  agentStepCostUsd?: number;

  @ApiPropertyOptional({
    type: String,
    description: "总对账差额（微美元整数串；gateway - agent_step）",
  })
  reconciliationDeltaMicroUsd?: string;

  @ApiPropertyOptional({
    description: "总对账差额（USD；gateway - agent_step）",
  })
  reconciliationDeltaUsd?: number;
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

/** `GET /api/cost-attribution/snapshots` 查询参数。 */
export class ListCostSnapshotsQueryDto {
  @ApiPropertyOptional({
    example: "2026-12",
    description: "按自然月过滤（YYYY-MM）",
  })
  @IsOptional()
  @IsString()
  periodMonth?: string;

  @ApiPropertyOptional({
    enum: COST_ATTRIBUTION_GROUP_BY,
    description: "按归因维度过滤（project / team / employee）",
  })
  @IsOptional()
  @IsString()
  groupBy?: string;

  @ApiPropertyOptional({
    default: 36,
    minimum: 1,
    maximum: 120,
    description: "返回快照条数上限",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  limit?: number;
}

/** `POST /api/cost-attribution/snapshots/generate` 请求体。 */
export class GenerateCostSnapshotDto {
  @ApiProperty({
    example: "2026-12",
    description: "待冻结的自然月账期（YYYY-MM）",
  })
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: "periodMonth 必须为 YYYY-MM 格式",
  })
  periodMonth: string;

  @ApiPropertyOptional({
    enum: COST_ATTRIBUTION_GROUP_BY,
    description: "可选单维度；缺省同时生成 project / team / employee 三份快照",
  })
  @IsOptional()
  @IsString()
  groupBy?: string;
}

/** 单条冻结月度快照响应。 */
export class CostAttributionSnapshotDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ example: "2026-12" })
  periodMonth: string;

  @ApiProperty({ enum: COST_ATTRIBUTION_GROUP_BY })
  groupBy: CostAttributionGroupBy;

  @ApiProperty({ type: Object, additionalProperties: true })
  payload: CostAttributionSnapshotPayload;

  @ApiProperty({
    description: "该冻结月份是否存在未计价调用（true 表示总额为下界）",
  })
  amountIsLowerBound: boolean;

  @ApiProperty({ description: "快照生成时间（ISO 8601）" })
  createdAt: string;
}

export class CostAttributionSnapshotListDto {
  @ApiProperty({ type: [CostAttributionSnapshotDto] })
  items: CostAttributionSnapshotDto[];

  @ApiProperty()
  total: number;
}

export class GenerateCostSnapshotResponseDto {
  @ApiProperty({ example: "2026-12" })
  periodMonth: string;

  @ApiProperty({ type: [CostAttributionSnapshotDto] })
  snapshots: CostAttributionSnapshotDto[];
}
