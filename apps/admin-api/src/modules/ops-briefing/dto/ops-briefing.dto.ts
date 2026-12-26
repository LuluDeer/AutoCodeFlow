import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Max, Min } from "class-validator";

/** 统计窗口边界常量（小时）。 */
export const OPS_BRIEFING_MIN_WINDOW_HOURS = 1;
export const OPS_BRIEFING_MAX_WINDOW_HOURS = 168;
export const OPS_BRIEFING_DEFAULT_WINDOW_HOURS = 24;

/** 综合健康等级枚举。 */
export const OPS_BRIEFING_HEALTH_LEVELS = [
  "healthy",
  "attention",
  "critical",
] as const;
export type OpsBriefingHealthLevel =
  (typeof OPS_BRIEFING_HEALTH_LEVELS)[number];

/** 待处置建议严重度枚举。 */
export const OPS_BRIEFING_ACTION_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "info",
] as const;
export type OpsBriefingActionSeverity =
  (typeof OPS_BRIEFING_ACTION_SEVERITIES)[number];

/** 待处置建议归类枚举（聚焦企业自动化运维域）。 */
export const OPS_BRIEFING_ACTION_CATEGORIES = [
  "executions",
  "approvals",
  "sessions",
  "integrations",
  "credentials",
] as const;
export type OpsBriefingActionCategory =
  (typeof OPS_BRIEFING_ACTION_CATEGORIES)[number];

/** Markdown 简报语言枚举。 */
export const OPS_BRIEFING_LANGS = ["zh", "en"] as const;
export type OpsBriefingLang = (typeof OPS_BRIEFING_LANGS)[number];

/** `GET /api/ops-briefing/summary` 查询参数。 */
export class OpsBriefingSummaryQueryDto {
  @ApiPropertyOptional({
    description: "统计时间窗口（小时，范围 1–168，默认 24）",
    minimum: OPS_BRIEFING_MIN_WINDOW_HOURS,
    maximum: OPS_BRIEFING_MAX_WINDOW_HOURS,
    default: OPS_BRIEFING_DEFAULT_WINDOW_HOURS,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(OPS_BRIEFING_MIN_WINDOW_HOURS)
  @Max(OPS_BRIEFING_MAX_WINDOW_HOURS)
  windowHours?: number;
}

/** `GET /api/ops-briefing/markdown` 查询参数。 */
export class OpsBriefingMarkdownQueryDto extends OpsBriefingSummaryQueryDto {
  @ApiPropertyOptional({
    description: "简报输出语言（zh 中文 / en 英文，默认 zh）",
    enum: [...OPS_BRIEFING_LANGS],
    default: "zh",
  })
  @IsOptional()
  @IsIn(OPS_BRIEFING_LANGS)
  lang?: OpsBriefingLang;
}

/** 窗口内高频失败自动化任务摘要。 */
export class OpsBriefingTopFailingTaskDto {
  @ApiProperty({
    format: "uuid",
    description: "任务 UUID",
  })
  taskId: string;

  @ApiProperty({
    description: "任务名称",
  })
  taskName: string;

  @ApiProperty({
    type: Number,
    description: "窗口内失败或超时执行次数",
  })
  failCount: number;

  @ApiPropertyOptional({
    type: String,
    description: "最近一次失败的脱敏错误摘要",
  })
  lastError?: string;
}

/** 自动化任务执行态势汇总。 */
export class OpsBriefingExecutionsDto {
  @ApiProperty({
    type: Number,
    description: "窗口内真实执行总次数（不含合成取消行）",
  })
  total: number;

  @ApiProperty({
    type: Number,
    description: "窗口内成功执行次数",
  })
  succeeded: number;

  @ApiProperty({
    type: Number,
    description: "窗口内失败与超时执行次数",
  })
  failed: number;

  @ApiProperty({
    type: Number,
    description: "窗口内仍在运行中的执行次数",
  })
  running: number;

  @ApiProperty({
    type: Number,
    description: "窗口内终态通过率百分比（0–100，无终态样本时为 100）",
  })
  passRatePct: number;

  @ApiProperty({
    type: [OpsBriefingTopFailingTaskDto],
    description: "窗口内失败次数最高的前若干个自动化任务",
  })
  topFailingTasks: OpsBriefingTopFailingTaskDto[];
}

/** 待人工审批态势汇总。 */
export class OpsBriefingApprovalsDto {
  @ApiProperty({
    type: Number,
    description: "当前未过期且待审批的 Agent 工具调用审批单数量",
  })
  pendingCount: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "等待最久的待审批单已等待分钟数（无待审批单时为 null）",
  })
  oldestPendingMinutes: number | null;
}

/** 数字员工与 Agent 会话运行态汇总。 */
export class OpsBriefingSessionsDto {
  @ApiProperty({
    type: Number,
    description: "窗口内新建的 Agent 会话总数",
  })
  totalInWindow: number;

  @ApiProperty({
    type: Number,
    description: "当前处于运行中的会话数量",
  })
  runningCount: number;

  @ApiProperty({
    type: Number,
    description: "当前挂起等待人工审批或输入的会话数量",
  })
  waitingApprovalCount: number;

  @ApiProperty({
    type: Number,
    description: "窗口内失败或触发预算超限的会话数量",
  })
  failedCount: number;
}

/** MCP 服务、事件订阅与外部凭据集成健康汇总。 */
export class OpsBriefingIntegrationsDto {
  @ApiProperty({
    type: Number,
    description: "已启用但处于异常、断连或需重新鉴权状态的 MCP 服务器数量",
  })
  unhealthyMcpCount: number;

  @ApiProperty({
    type: Number,
    description: "已启用且连续失败达到告警阈值的事件订阅数量",
  })
  failingSubscriptionsCount: number;

  @ApiProperty({
    type: Number,
    description: "尚未重放清空的事件订阅死信积压总数",
  })
  deadLetterCount: number;

  @ApiProperty({
    type: Number,
    description: "未撤销且 14 天内到期、已过期或自动刷新失败的外部凭据数量",
  })
  expiringCredentialsCount: number;
}

/** 自动排优先级的结构化待处置建议条目。 */
export class OpsBriefingActionItemDto {
  @ApiProperty({
    enum: [...OPS_BRIEFING_ACTION_SEVERITIES],
    description: "建议严重度（critical / high / medium / info）",
  })
  severity: OpsBriefingActionSeverity;

  @ApiProperty({
    enum: [...OPS_BRIEFING_ACTION_CATEGORIES],
    description:
      "所属运维维度（executions / approvals / sessions / integrations / credentials）",
  })
  category: OpsBriefingActionCategory;

  @ApiProperty({ description: "中文处置标题" })
  titleZh: string;

  @ApiProperty({ description: "英文处置标题" })
  titleEn: string;

  @ApiPropertyOptional({ type: String, description: "中文补充明细" })
  detailZh?: string;

  @ApiPropertyOptional({ type: String, description: "英文补充明细" })
  detailEn?: string;

  @ApiProperty({
    description:
      "前端控制台处置跳转路径（如 /executions、/inbox、/mcp-servers）",
  })
  route: string;

  @ApiPropertyOptional({
    type: Number,
    description: "关联的异常或待办数量",
  })
  count?: number;
}

/** `GET /api/ops-briefing/summary` 响应契约。 */
export class OpsBriefingSummaryResponseDto {
  @ApiProperty({
    format: "date-time",
    description: "简报生成时间（ISO 8601）",
  })
  generatedAt: string;

  @ApiProperty({
    type: Number,
    description: "实际采用的统计时间窗口（小时）",
  })
  windowHours: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: 100,
    description: "平台自动化运行综合健康分（0–100）",
  })
  healthScore: number;

  @ApiProperty({
    enum: [...OPS_BRIEFING_HEALTH_LEVELS],
    description: "综合健康等级（healthy / attention / critical）",
  })
  healthLevel: OpsBriefingHealthLevel;

  @ApiProperty({
    type: OpsBriefingExecutionsDto,
    description: "自动化任务执行汇总",
  })
  executions: OpsBriefingExecutionsDto;

  @ApiProperty({
    type: OpsBriefingApprovalsDto,
    description: "待人工审批汇总",
  })
  approvals: OpsBriefingApprovalsDto;

  @ApiProperty({
    type: OpsBriefingSessionsDto,
    description: "数字员工会话运行态汇总",
  })
  sessions: OpsBriefingSessionsDto;

  @ApiProperty({
    type: OpsBriefingIntegrationsDto,
    description: "MCP、事件订阅与外部凭据集成健康汇总",
  })
  integrations: OpsBriefingIntegrationsDto;

  @ApiProperty({
    type: [OpsBriefingActionItemDto],
    description: "按严重度降序排列的结构化待处置建议列表",
  })
  actionItems: OpsBriefingActionItemDto[];

  @ApiProperty({
    type: [String],
    description: "查询异常时自动 fail-open 降级的维度名称列表",
  })
  degradedSections: string[];
}

/** `GET /api/ops-briefing/markdown` 响应契约。 */
export class OpsBriefingMarkdownResponseDto {
  @ApiProperty({
    description: "可直接复制到值班群或交接单的 Markdown 运维运行简报正文",
  })
  markdown: string;

  @ApiProperty({
    format: "date-time",
    description: "简报生成时间（ISO 8601）",
  })
  generatedAt: string;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: 100,
    description: "平台自动化运行综合健康分（0–100）",
  })
  healthScore: number;

  @ApiProperty({
    type: Number,
    description: "实际采用的统计时间窗口（小时）",
  })
  windowHours: number;

  @ApiProperty({
    enum: [...OPS_BRIEFING_LANGS],
    description: "Markdown 输出语言（zh / en）",
  })
  lang: OpsBriefingLang;

  @ApiProperty({
    description:
      "建议下载或归档的文件名（如 ops-briefing-2026-12-26-24h-zh.md）",
  })
  filename: string;
}
