import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

/** 数字员工 ROI 效能档位（从优到待调优）。 */
export const EMPLOYEE_ROI_TIERS = ["S", "A", "B", "needs_tuning"] as const;
export type EmployeeRoiTier = (typeof EMPLOYEE_ROI_TIERS)[number];

/** 调优建议严重程度。 */
export const EMPLOYEE_ROI_RECOMMENDATION_SEVERITIES = [
  "high",
  "medium",
  "low",
] as const;
export type EmployeeRoiRecommendationSeverity =
  (typeof EMPLOYEE_ROI_RECOMMENDATION_SEVERITIES)[number];

/** 调优建议稳定规则编码。 */
export const EMPLOYEE_ROI_RECOMMENDATION_CODES = [
  "zero_activity",
  "low_success_rate",
  "budget_exceeded_frequent",
  "high_human_intervention",
  "low_deliverable_yield",
  "high_cost_per_session",
  "slow_turnaround",
  "unpriced_models",
  "star_performer",
] as const;
export type EmployeeRoiRecommendationCode =
  (typeof EMPLOYEE_ROI_RECOMMENDATION_CODES)[number];

export const DEFAULT_ROI_WINDOW_DAYS = 30;
export const MIN_ROI_WINDOW_DAYS = 1;
export const MAX_ROI_WINDOW_DAYS = 90;

/** `GET /api/employees/analytics/roi-scorecard` 查询参数。 */
export class EmployeeRoiScorecardQueryDto {
  @ApiPropertyOptional({
    type: Number,
    default: DEFAULT_ROI_WINDOW_DAYS,
    minimum: MIN_ROI_WINDOW_DAYS,
    maximum: MAX_ROI_WINDOW_DAYS,
    description: "回看分析时间窗天数（1..90，默认 30）",
    example: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_ROI_WINDOW_DAYS)
  @Max(MAX_ROI_WINDOW_DAYS)
  days?: number;
}

/** 五维效能得分拆解（各维度 0..100）。 */
export class EmployeeRoiScoreBreakdownDto {
  @ApiProperty({
    type: Number,
    description: "任务成功率维度得分（0..100，权重 35%）",
    example: 95,
  })
  successScore: number;

  @ApiProperty({
    type: Number,
    description:
      "自治度维度得分（越少人工审批介入与驳回越高，0..100，权重 20%）",
    example: 92,
  })
  autonomyScore: number;

  @ApiProperty({
    type: Number,
    description: "交付物产出维度得分（0..100，权重 20%）",
    example: 100,
  })
  deliverableScore: number;

  @ApiProperty({
    type: Number,
    description: "响应耗时维度得分（0..100，权重 10%）",
    example: 96,
  })
  speedScore: number;

  @ApiProperty({
    type: Number,
    description: "单次成本效率维度得分（0..100，权重 15%）",
    example: 94,
  })
  costScore: number;
}

/** 单条中英文双语调优建议。 */
export class EmployeeRoiRecommendationDto {
  @ApiProperty({
    enum: EMPLOYEE_ROI_RECOMMENDATION_CODES,
    description: "建议规则稳定编码",
    example: "high_human_intervention",
  })
  code: EmployeeRoiRecommendationCode;

  @ApiProperty({
    enum: EMPLOYEE_ROI_RECOMMENDATION_SEVERITIES,
    description: "建议优先级：high / medium / low",
    example: "high",
  })
  severity: EmployeeRoiRecommendationSeverity;

  @ApiProperty({
    description: "中文调优建议标题",
    example: "人工审批介入偏高，建议收敛工具权限并配置低风险免审策略",
  })
  titleZh: string;

  @ApiProperty({
    description: "英文调优建议标题",
    example:
      "High human approval intervention; tighten tool scope or pre-approve low-risk policies",
  })
  titleEn: string;

  @ApiProperty({
    description: "中文调优说明与量化诊断依据",
  })
  detailZh: string;

  @ApiProperty({
    description: "英文调优说明与量化诊断依据",
  })
  detailEn: string;

  @ApiProperty({
    description: "前端治理跳转路径",
    example: "/employees/00000000-0000-4000-8000-000000000001",
  })
  actionRoute: string;
}

/** 单个数字员工的 ROI 与效能记分卡条目。 */
export class EmployeeRoiItemDto {
  @ApiProperty({
    description: "数字员工 ID（UUID）",
    example: "00000000-0000-4000-8000-000000000001",
  })
  employeeId: string;

  @ApiProperty({
    description: "数字员工岗位名称",
    example: "运维巡检小美",
  })
  name: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "岗位头衔",
    example: "SRE 自动化值守专员",
  })
  title: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "头像 URL",
  })
  avatar: string | null;

  @ApiProperty({
    description: "员工职级（L1 / L2）",
    example: "L1",
  })
  grade: string;

  @ApiProperty({
    description: "员工生命周期状态（draft / published / archived）",
    example: "published",
  })
  status: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "归属项目 ID",
  })
  projectId: string | null;

  @ApiProperty({
    enum: EMPLOYEE_ROI_TIERS,
    description: "综合效能档位：S / A / B / needs_tuning",
    example: "S",
  })
  tier: EmployeeRoiTier;

  @ApiProperty({
    type: Number,
    description: "综合效能得分（0..100 整数）",
    example: 93,
  })
  effectivenessScore: number;

  @ApiProperty({
    type: EmployeeRoiScoreBreakdownDto,
    description: "五维效能评分明细",
  })
  scoreBreakdown: EmployeeRoiScoreBreakdownDto;

  @ApiProperty({
    type: Number,
    description: "时间窗内总会话数",
    example: 40,
  })
  totalSessions: number;

  @ApiProperty({
    type: Number,
    description:
      "时间窗内已终态会话数（succeeded + failed + aborted + budget_exceeded）",
    example: 39,
  })
  terminalSessions: number;

  @ApiProperty({
    type: Number,
    description: "成功会话数",
    example: 37,
  })
  succeededSessions: number;

  @ApiProperty({
    type: Number,
    description: "失败会话数",
    example: 1,
  })
  failedSessions: number;

  @ApiProperty({
    type: Number,
    description: "中止会话数",
    example: 1,
  })
  abortedSessions: number;

  @ApiProperty({
    type: Number,
    description: "触达预算闸门的会话数",
    example: 0,
  })
  budgetExceededSessions: number;

  @ApiProperty({
    type: Number,
    description: "仍在进行中/待输入的活跃会话数",
    example: 1,
  })
  activeSessions: number;

  @ApiProperty({
    type: Number,
    description: "无人值守定时执行会话数（kind=employee_run）",
    example: 28,
  })
  autonomousRuns: number;

  @ApiProperty({
    type: Number,
    description: "有人值守工位对话会话数（kind=employee_chat）",
    example: 12,
  })
  interactiveChats: number;

  @ApiProperty({
    type: Number,
    description: "任务成功率（0..1，按终态会话计算）",
    example: 0.9487,
  })
  successRate: number;

  @ApiProperty({
    type: Number,
    description: "人工审批介入率（0..1，触发审批的去重会话数 / 总会话数）",
    example: 0.05,
  })
  humanInterventionRate: number;

  @ApiProperty({
    type: Number,
    description: "交付物产出率（0..1，产出交付物的去重会话数 / 总会话数）",
    example: 0.85,
  })
  deliverableRate: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内交付物总件数",
    example: 46,
  })
  deliverableCount: number;

  @ApiProperty({
    type: Number,
    description: "至少产出 1 份交付物的去重会话数",
    example: 34,
  })
  sessionsWithDeliverables: number;

  @ApiProperty({
    type: Number,
    description: "单次会话平均交付物件数",
    example: 1.15,
  })
  deliverablesPerSession: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内人工审批请求总数（不含派生的会话级免审行）",
    example: 2,
  })
  approvalCount: number;

  @ApiProperty({
    type: Number,
    description: "触发过人工审批的去重会话数",
    example: 2,
  })
  sessionsWithApprovals: number;

  @ApiProperty({
    type: Number,
    description: "被人工拒绝的审批单数",
    example: 0,
  })
  deniedApprovalCount: number;

  @ApiProperty({
    type: Number,
    description: "当前仍待审批的审批单数",
    example: 0,
  })
  pendingApprovalCount: number;

  @ApiProperty({
    type: Number,
    description: "平均会话完成耗时（毫秒）",
    example: 42500,
  })
  avgDurationMs: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内输入 Token 总量",
    example: 420000,
  })
  totalTokensIn: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内输出 Token 总量",
    example: 85000,
  })
  totalTokensOut: number;

  @ApiProperty({
    type: Number,
    description: "关联到该员工会话的模型调用次数",
    example: 132,
  })
  llmCallCount: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内可计价总花费（微美元整数，1 USD = 1_000_000）",
    example: 1620000,
  })
  totalCostMicroUsd: number;

  @ApiProperty({
    type: Number,
    description: "单次会话平均花费（微美元整数）",
    example: 40500,
  })
  avgCostPerSessionMicroUsd: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: "单交付物平均花费（微美元整数；无交付物或未计价时为 null）",
    example: 35217,
  })
  costPerDeliverableMicroUsd: number | null;

  @ApiProperty({
    type: Boolean,
    description:
      "是否存在匹配 model_prices 的可计价调用（false 表示未配置单价，不编造金额）",
    example: true,
  })
  costPriced: boolean;

  @ApiProperty({
    type: Number,
    description: "未匹配到 model_prices 单价的调用次数",
    example: 0,
  })
  unpricedCallCount: number;

  @ApiProperty({
    type: Number,
    description: "估算为团队节省的人工工时（小时，保留 2 位小数）",
    example: 23.15,
  })
  estimatedSavedHours: number;

  @ApiProperty({
    type: Number,
    description: "按基准人工时薪折算的估算节省价值（微美元整数）",
    example: 1157500000,
  })
  estimatedValueSavedMicroUsd: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "估算投资回报倍数（节省价值 / 实耗成本；成本为 0 或未计价时为 null）",
    example: 714.51,
  })
  roiMultiple: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "最近一次会话活跃时间（ISO-8601 UTC）",
    example: "2026-12-26T18:30:00.000Z",
  })
  lastActiveAt: string | null;

  @ApiProperty({
    type: [EmployeeRoiRecommendationDto],
    description: "针对该数字员工的中英文双语调优建议（按严重度降序）",
  })
  recommendations: EmployeeRoiRecommendationDto[];
}

/** 各档位员工数量分布。 */
export class EmployeeRoiTierDistributionDto {
  @ApiProperty({ type: Number, description: "S 档员工数", example: 2 })
  S: number;

  @ApiProperty({ type: Number, description: "A 档员工数", example: 4 })
  A: number;

  @ApiProperty({ type: Number, description: "B 档员工数", example: 3 })
  B: number;

  @ApiProperty({ type: Number, description: "待调优员工数", example: 2 })
  needs_tuning: number;
}

/** 组织级数字员工 ROI 汇总。 */
export class EmployeeRoiSummaryDto {
  @ApiProperty({
    type: Number,
    description: "纳入评估的数字员工总数",
    example: 11,
  })
  totalEmployees: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内有运行记录的活跃员工数",
    example: 9,
  })
  activeEmployees: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内所有数字员工累计会话数",
    example: 320,
  })
  totalSessions: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内成功会话总数",
    example: 278,
  })
  succeededSessions: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内交付物产出总件数",
    example: 245,
  })
  totalDeliverables: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内人工审批请求总数",
    example: 38,
  })
  totalApprovals: number;

  @ApiProperty({
    type: Number,
    description: "组织加权任务成功率（0..1）",
    example: 0.8968,
  })
  avgSuccessRate: number;

  @ApiProperty({
    type: Number,
    description: "组织加权人工审批介入率（0..1）",
    example: 0.1188,
  })
  avgHumanInterventionRate: number;

  @ApiProperty({
    type: Number,
    description: "组织加权交付物产出率（0..1）",
    example: 0.725,
  })
  avgDeliverableRate: number;

  @ApiProperty({
    type: Number,
    description: "活跃员工平均效能得分（0..100）",
    example: 78,
  })
  avgEffectivenessScore: number;

  @ApiProperty({
    type: Number,
    description: "时间窗内可计价总花费（微美元整数）",
    example: 42500000,
  })
  totalCostMicroUsd: number;

  @ApiProperty({
    type: Number,
    description: "全局单次会话平均花费（微美元整数）",
    example: 132813,
  })
  avgCostPerSessionMicroUsd: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "全局单交付物平均花费（微美元整数；无交付物或未计价时为 null）",
    example: 173469,
  })
  costPerDeliverableMicroUsd: number | null;

  @ApiProperty({
    type: Number,
    description: "估算累计节省人工工时（小时）",
    example: 148.6,
  })
  totalEstimatedSavedHours: number;

  @ApiProperty({
    type: Number,
    description: "估算累计节省人工价值（微美元整数）",
    example: 7430000000,
  })
  totalEstimatedValueSavedMicroUsd: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description:
      "组织级估算投资回报倍数（节省价值 / 总花费；总花费为 0 时为 null）",
    example: 174.82,
  })
  overallRoiMultiple: number | null;

  @ApiProperty({
    type: EmployeeRoiTierDistributionDto,
    description: "各效能档位员工数量分布",
  })
  tierDistribution: EmployeeRoiTierDistributionDto;
}

/** 评分模型权重说明。 */
export class EmployeeRoiWeightsDto {
  @ApiProperty({ type: Number, example: 0.35 })
  success: number;

  @ApiProperty({ type: Number, example: 0.2 })
  autonomy: number;

  @ApiProperty({ type: Number, example: 0.2 })
  deliverable: number;

  @ApiProperty({ type: Number, example: 0.1 })
  speed: number;

  @ApiProperty({ type: Number, example: 0.15 })
  cost: number;
}

/** ROI 测算口径元信息（前端透明展示估算基准）。 */
export class EmployeeRoiMethodologyDto {
  @ApiProperty({
    type: Number,
    description:
      "工时价值折算基准人工时薪（微美元 / 小时，默认 $50/h = 50_000_000）",
    example: 50000000,
  })
  benchmarkHumanHourlyRateMicroUsd: number;

  @ApiProperty({
    type: EmployeeRoiWeightsDto,
    description: "五维综合效能评分权重",
  })
  weights: EmployeeRoiWeightsDto;
}

/** `GET /api/employees/analytics/roi-scorecard` 响应体。 */
export class EmployeeRoiScorecardDto {
  @ApiProperty({
    description: "记分卡生成时间（ISO-8601 UTC）",
    example: "2026-12-26T12:00:00.000Z",
  })
  generatedAt: string;

  @ApiProperty({
    type: Number,
    description: "本次回看分析窗口天数（1..90）",
    example: 30,
  })
  windowDays: number;

  @ApiProperty({
    type: EmployeeRoiSummaryDto,
    description: "组织级数字员工 ROI 汇总指标",
  })
  summary: EmployeeRoiSummaryDto;

  @ApiProperty({
    type: [EmployeeRoiItemDto],
    description: "按综合效能排序的数字员工 ROI 记分卡列表",
  })
  employees: EmployeeRoiItemDto[];

  @ApiProperty({
    type: EmployeeRoiMethodologyDto,
    description: "评分权重与人工工时折算基准口径",
  })
  methodology: EmployeeRoiMethodologyDto;

  @ApiProperty({
    type: [String],
    description:
      "fail-open 降级跳过的只读数据分区名称列表（空数组表示全部数据源正常）",
    example: [],
  })
  degradedSections: string[];
}
