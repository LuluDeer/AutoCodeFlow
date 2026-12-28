import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  BUDGET_ALERT_SCOPES,
  BURN_RATE_RISK_LEVELS,
  DEFAULT_ALERT_THRESHOLDS_PCT,
  DEFAULT_FORECAST_HISTORY_DAYS,
  DEFAULT_MIN_SPIKE_MICRO_USD,
  DEFAULT_SPIKE_MULTIPLIER,
  MAX_FORECAST_HISTORY_DAYS,
  type BudgetAlertScope,
  type BurnRateRiskLevel,
} from "../budget-forecast.util";

/** `GET /api/cost-attribution/forecast` 查询参数。 */
export class BudgetForecastQueryDto {
  @ApiPropertyOptional({
    enum: BUDGET_ALERT_SCOPES,
    description:
      "过滤预算池范围（global / api_key / employee / project；缺省或 global 返回全部）",
  })
  @IsOptional()
  @IsIn(BUDGET_ALERT_SCOPES)
  scope?: BudgetAlertScope;

  @ApiPropertyOptional({
    default: DEFAULT_FORECAST_HISTORY_DAYS,
    minimum: 1,
    maximum: MAX_FORECAST_HISTORY_DAYS,
    description: "历史日消费序列回看天数（默认 14，上限 90）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_FORECAST_HISTORY_DAYS)
  days?: number;
}

/** 单个活跃预算池的燃尽预测明细。 */
export class BudgetForecastPoolDto {
  @ApiProperty({
    enum: ["api_key", "employee", "project"],
    description: "预算池所属维度",
  })
  scope: "api_key" | "employee" | "project";

  @ApiProperty({
    description: "维度目标对象 ID（API Key ID / 员工 UUID / 项目 UUID）",
  })
  targetId: string;

  @ApiProperty({
    description:
      "统一对象键（如 api_key:12 / employee:<uuid> / project:<uuid>）",
  })
  targetKey: string;

  @ApiProperty({ description: "对象展示名称" })
  label: string;

  @ApiProperty({
    enum: ["day", "month", "total", "cycle"],
    description: "预算周期类型",
  })
  periodType: "day" | "month" | "total" | "cycle";

  @ApiProperty({
    description:
      "周期去重键（如 month:2026-12 / cycle:2026-12-01..2027-01-01）",
  })
  periodKey: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "周期起始时刻（ISO；total 周期为 null）",
  })
  periodStart: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "周期结束时刻（ISO；total 周期为 null）",
  })
  periodEnd: string | null;

  @ApiProperty({
    enum: ["micro_usd", "ru"],
    description:
      "预算计量单位（网关 Key 为 micro_usd，员工/项目周期预算为 ru）",
  })
  unit: "micro_usd" | "ru";

  @ApiProperty({ description: "当前周期已消耗额度（按 unit 计）" })
  spent: number;

  @ApiProperty({ description: "当前周期预算上限（按 unit 计）" })
  cap: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "已消耗金额（USD；仅 micro_usd 单位返回）",
  })
  spentUsd: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "预算上限（USD；仅 micro_usd 单位返回）",
  })
  capUsd: number | null;

  @ApiProperty({ description: "当前预算使用率（%，0..∞）" })
  utilizationPct: number;

  @ApiProperty({ description: "当前周期已流逝比例（%，0..100）" })
  periodElapsedPct: number;

  @ApiProperty({ description: "估算日均燃尽速率（按 unit/天）" })
  burnRatePerDay: number;

  @ApiProperty({ description: "预计周期结束时累计消费（按 unit 计）" })
  projectedPeriodEndSpend: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description:
      "预计预算耗尽时刻（ISO；不会在 10 年内耗尽或燃尽率为 0 时为 null）",
  })
  projectedExhaustionAt: string | null;

  @ApiProperty({
    enum: BURN_RATE_RISK_LEVELS,
    description: "燃尽风险等级（ok / watch / at_risk / over_pace）",
  })
  riskLevel: BurnRateRiskLevel;

  @ApiProperty({ description: "最近 1 小时消费额（微美元；非网关池为 0）" })
  lastHourSpend: number;

  @ApiProperty({ description: "近 7 天小时均消费额（微美元；非网关池为 0）" })
  avgHourlySpend7d: number;

  @ApiProperty({ description: "最近 1 小时相对 7 天小时均值倍数" })
  spikeRatio: number;

  @ApiProperty({ description: "是否命中突增异常" })
  isSpike: boolean;
}

/** 预算池风险汇总计数。 */
export class BudgetForecastSummaryDto {
  @ApiProperty({ description: "纳入评估的活跃预算池总数" })
  totalPools: number;

  @ApiProperty({ description: "超速燃尽/已耗尽池数量（over_pace）" })
  overPaceCount: number;

  @ApiProperty({ description: "高危预警池数量（at_risk）" })
  atRiskCount: number;

  @ApiProperty({ description: "需关注池数量（watch）" })
  watchCount: number;

  @ApiProperty({ description: "健康池数量（ok）" })
  okCount: number;

  @ApiProperty({ description: "存在小时消费突增的池数量" })
  spikeCount: number;

  @ApiProperty({
    type: String,
    description: "近 7 天网关全局日均消费（微美元整数串）",
  })
  avgDailyBurnMicroUsd: string;
}

/** 日消费序列 / 未来预测点。 */
export class BudgetForecastDailyPointDto {
  @ApiProperty({ example: "2026-12-26", description: "UTC 日期（YYYY-MM-DD）" })
  date: string;

  @ApiProperty({ type: String, description: "当日实际消费（微美元整数串）" })
  actualMicroUsd: string;

  @ApiProperty({ description: "当日实际消费（USD）" })
  actualUsd: number;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "预测日消费（微美元整数串；历史点为 null）",
  })
  projectedMicroUsd: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "预测日消费（USD；历史点为 null）",
  })
  projectedUsd: number | null;

  @ApiProperty({ description: "是否为未来预测点" })
  isForecast: boolean;
}

/** `GET /api/cost-attribution/forecast` 完整响应。 */
export class BudgetForecastOverviewDto {
  @ApiProperty({
    type: String,
    format: "date-time",
    description: "预测生成时刻（ISO）",
  })
  generatedAt: string;

  @ApiProperty({ enum: BUDGET_ALERT_SCOPES, description: "本次查询范围" })
  scope: BudgetAlertScope;

  @ApiProperty({ description: "历史日序列回看天数" })
  days: number;

  @ApiProperty({ type: BudgetForecastSummaryDto })
  summary: BudgetForecastSummaryDto;

  @ApiProperty({ type: [BudgetForecastPoolDto] })
  pools: BudgetForecastPoolDto[];

  @ApiProperty({
    type: [BudgetForecastDailyPointDto],
    description: "近 N 天（默认 14 天）历史日消费序列（UTC，零填充）",
  })
  dailySeries: BudgetForecastDailyPointDto[];

  @ApiProperty({
    type: [BudgetForecastDailyPointDto],
    description: "未来 7 天预测日消费点（基于近 7 天实际均速）",
  })
  forecastPoints: BudgetForecastDailyPointDto[];
}

/** `GET /api/cost-attribution/alert-rules` 查询参数。 */
export class ListBudgetAlertRulesQueryDto {
  @ApiPropertyOptional({
    enum: BUDGET_ALERT_SCOPES,
    description: "按规则范围过滤",
  })
  @IsOptional()
  @IsIn(BUDGET_ALERT_SCOPES)
  scope?: BudgetAlertScope;
}

/** 单条预算预警规则视图。 */
export class BudgetAlertRuleDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: BUDGET_ALERT_SCOPES })
  scope: BudgetAlertScope;

  @ApiPropertyOptional({ nullable: true, type: String })
  targetId: string | null;

  @ApiProperty({
    type: [Number],
    example: DEFAULT_ALERT_THRESHOLDS_PCT,
    description: "多级软阈值百分比列表（升序，如 [70, 90]）",
  })
  thresholdsPct: number[];

  @ApiProperty({
    example: DEFAULT_SPIKE_MULTIPLIER,
    description: "小时突增倍数阈值（如 3.0）",
  })
  spikeMultiplier: number;

  @ApiProperty({
    example: DEFAULT_MIN_SPIKE_MICRO_USD,
    description: "小时突增最低金额门限（微美元，默认 1000000 = $1）",
  })
  minSpikeMicroUsd: number;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "最后修改人 users.id（integer）",
  })
  updatedBy: number | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** `GET /api/cost-attribution/alert-rules` 响应列表。 */
export class BudgetAlertRuleListDto {
  @ApiProperty({ type: [BudgetAlertRuleDto] })
  items: BudgetAlertRuleDto[];

  @ApiProperty()
  total: number;
}

/** `POST /api/cost-attribution/alert-rules` 新增或更新规则请求体。 */
export class UpsertBudgetAlertRuleDto {
  @ApiPropertyOptional({
    format: "uuid",
    description:
      "可选规则 ID；传入时按 ID 更新，缺省按 (scope, targetId) 幂等 Upsert",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @ApiProperty({
    enum: BUDGET_ALERT_SCOPES,
    description: "规则作用范围（global / api_key / employee / project）",
  })
  @IsIn(BUDGET_ALERT_SCOPES)
  scope: BudgetAlertScope;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    maxLength: 128,
    description:
      "目标对象 ID；scope=global 时必须为空，其他 scope 为空表示域级默认规则",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  targetId?: string | null;

  @ApiPropertyOptional({
    type: [Number],
    default: DEFAULT_ALERT_THRESHOLDS_PCT,
    description:
      "多级软阈值百分比数组（0 < t <= 1000，最多 10 级，默认 [70, 90]）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsNumber({}, { each: true })
  @Min(0.01, { each: true })
  @Max(1000, { each: true })
  thresholdsPct?: number[];

  @ApiPropertyOptional({
    default: DEFAULT_SPIKE_MULTIPLIER,
    minimum: 0.1,
    maximum: 1000,
    description: "小时突增倍数阈值（默认 3.0）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(1000)
  spikeMultiplier?: number;

  @ApiPropertyOptional({
    default: DEFAULT_MIN_SPIKE_MICRO_USD,
    minimum: 0,
    description: "小时突增最低金额门限（微美元整数，默认 1000000）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minSpikeMicroUsd?: number;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用规则（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** `DELETE /api/cost-attribution/alert-rules/:id` 响应。 */
export class DeleteBudgetAlertRuleResponseDto {
  @ApiProperty()
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}

/** `POST /api/cost-attribution/alert-rules/evaluate` 查询参数。 */
export class EvaluateBudgetAlertsQueryDto {
  @ApiPropertyOptional({
    default: false,
    description:
      "是否为演练模式（true 时只评估并返回命中项，不写投递去重表也不发通知）",
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === "") return false;
    if (typeof value === "boolean") return value;
    const norm = String(value).trim().toLowerCase();
    return norm === "true" || norm === "1";
  })
  @IsBoolean()
  dryRun?: boolean;
}

/** 单条命中的预警项。 */
export class TriggeredBudgetAlertDto {
  @ApiProperty({ format: "uuid" })
  ruleId: string;

  @ApiProperty({ enum: BUDGET_ALERT_SCOPES })
  scope: BudgetAlertScope;

  @ApiProperty({
    description: "目标对象键（如 api_key:12 / employee:<uuid> / global）",
  })
  targetKey: string;

  @ApiProperty({ description: "目标展示名称" })
  targetLabel: string;

  @ApiProperty({
    description: "去重周期键（如 month:2026-12 / hour:2026-12-26T18）",
  })
  periodKey: string;

  @ApiProperty({
    example: "threshold_70",
    description: "预警类型（如 threshold_70 / threshold_90 / spike）",
  })
  alertKind: string;

  @ApiProperty({ enum: ["warning", "critical"] })
  severity: "warning" | "critical";

  @ApiProperty({ description: "本次是否已实际落库投递（dryRun 时恒为 false）" })
  delivered: boolean;

  @ApiProperty({ description: "是否被同周期唯一索引去重跳过" })
  deduplicated: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "uuid",
    description:
      "新落库的 budget_alert_deliveries.id（dryRun 或去重时为 null）",
  })
  deliveryId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    format: "date-time",
    description: "投递时间（ISO）",
  })
  deliveredAt: string | null;

  @ApiProperty({ type: Object, description: "预警上下文详情（JSON）" })
  detail: Record<string, unknown>;
}

/** `POST /api/cost-attribution/alert-rules/evaluate` 响应。 */
export class EvaluateBudgetAlertsResultDto {
  @ApiProperty({ type: String, format: "date-time" })
  evaluatedAt: string;

  @ApiProperty({ description: "是否为 dryRun 演练" })
  dryRun: boolean;

  @ApiProperty({ description: "参与巡检的启用规则数" })
  rulesEvaluated: number;

  @ApiProperty({ description: "参与巡检的活跃预算池数" })
  poolsChecked: number;

  @ApiProperty({ description: "本次命中阈值/突增的告警总数" })
  triggeredCount: number;

  @ApiProperty({ description: "本次新落库并触发通知/审计的告警数" })
  deliveredCount: number;

  @ApiProperty({ description: "因同周期同阈值已发过而被去重的告警数" })
  deduplicatedCount: number;

  @ApiProperty({ type: [TriggeredBudgetAlertDto] })
  alerts: TriggeredBudgetAlertDto[];
}
