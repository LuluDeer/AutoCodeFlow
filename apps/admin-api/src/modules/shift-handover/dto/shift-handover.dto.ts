import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/** 值班交接回顾窗口边界（小时）。 */
export const SHIFT_HANDOVER_MIN_WINDOW_HOURS = 1;
export const SHIFT_HANDOVER_MAX_WINDOW_HOURS = 72;
export const SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS = 12;

/** 交班备注最大字符数。 */
export const SHIFT_HANDOVER_MAX_NOTE_LENGTH = 2000;

/** 列表类明细默认上限（活跃会话 / 待审批 / 未解失败 / 近期触发器）。 */
export const SHIFT_HANDOVER_MAX_ITEMS = 20;

/** 交接单输出语言枚举。 */
export const SHIFT_HANDOVER_LANGS = ["zh", "en"] as const;
export type ShiftHandoverLang = (typeof SHIFT_HANDOVER_LANGS)[number];

/** 值班交接核对项严重度枚举。 */
export const SHIFT_HANDOVER_CHECKLIST_SEVERITIES = [
  "critical",
  "high",
  "medium",
  "info",
] as const;
export type ShiftHandoverChecklistSeverity =
  (typeof SHIFT_HANDOVER_CHECKLIST_SEVERITIES)[number];

/** `POST /api/shift-handover/generate` 请求体。 */
export class GenerateShiftHandoverDto {
  @ApiPropertyOptional({
    description: "回顾时间窗口（小时，范围 1–72，默认 12）",
    minimum: SHIFT_HANDOVER_MIN_WINDOW_HOURS,
    maximum: SHIFT_HANDOVER_MAX_WINDOW_HOURS,
    default: SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS,
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SHIFT_HANDOVER_MIN_WINDOW_HOURS)
  @Max(SHIFT_HANDOVER_MAX_WINDOW_HOURS)
  windowHours?: number;

  @ApiPropertyOptional({
    description:
      "交班工程师补充备注（最多 2000 字符，服务端自动经 RuntimeSecretScrubber 脱敏）",
    maxLength: SHIFT_HANDOVER_MAX_NOTE_LENGTH,
    type: String,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SHIFT_HANDOVER_MAX_NOTE_LENGTH)
  outgoingNote?: string;

  @ApiPropertyOptional({
    description: "交接单 Markdown 输出语言（zh 中文 / en 英文，默认 zh）",
    enum: [...SHIFT_HANDOVER_LANGS],
    default: "zh",
  })
  @IsOptional()
  @IsIn(SHIFT_HANDOVER_LANGS)
  lang?: ShiftHandoverLang;

  @ApiPropertyOptional({
    description:
      "是否附带窗口内已完成任务与数字员工会话的汇总统计（默认 false）",
    default: false,
    type: Boolean,
  })
  @IsOptional()
  @IsBoolean()
  includeCompletedSummary?: boolean;
}

/** 进行中或等待审批的未结数字员工会话摘要。 */
export class ShiftHandoverActiveSessionDto {
  @ApiProperty({
    format: "uuid",
    description: "会话 UUID",
  })
  sessionId: string;

  @ApiProperty({
    description: "会话标题（已脱敏）",
  })
  title: string;

  @ApiProperty({
    description: "会话当前状态（pending / running / waiting_input）",
    example: "waiting_input",
  })
  status: string;

  @ApiPropertyOptional({
    type: String,
    description: "关联数字员工名称（若会话绑定了数字员工）",
  })
  employeeName?: string;

  @ApiProperty({
    format: "date-time",
    description: "会话最近更新时间（ISO 8601）",
  })
  updatedAt: string;
}

/** 当前待人工审批的 Agent 工具调用摘要。 */
export class ShiftHandoverPendingApprovalDto {
  @ApiProperty({
    description: "审批决策键（approvalKey，缺省回退为记录 UUID）",
  })
  approvalId: string;

  @ApiProperty({
    description: "申请执行的工具名称",
  })
  toolName: string;

  @ApiProperty({
    format: "uuid",
    description: "所属会话 UUID",
  })
  sessionId: string;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "已等待审批的分钟数",
  })
  waitingMinutes: number;

  @ApiPropertyOptional({
    type: String,
    description: "风险/审批原因提示（已脱敏截断）",
  })
  riskHint?: string;
}

/** 窗口内最新执行仍处于失败/超时状态的自动化任务摘要。 */
export class ShiftHandoverUnresolvedFailureDto {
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
    format: "uuid",
    description: "最近一次失败执行 UUID",
  })
  executionId: string;

  @ApiPropertyOptional({
    type: Number,
    description: "进程原始退出码（未上报时省略）",
  })
  exitCode?: number;

  @ApiProperty({
    format: "date-time",
    description: "最近一次失败时间（ISO 8601）",
  })
  failedAt: string;

  @ApiPropertyOptional({
    type: String,
    description: "脱敏后的错误摘要预览",
  })
  errorPreview?: string;
}

/** 窗口内入站事件触发器近期投递统计。 */
export class ShiftHandoverRecentTriggerDto {
  @ApiProperty({
    format: "uuid",
    description: "入站触发器 UUID",
  })
  triggerId: string;

  @ApiProperty({
    description: "入站触发器名称",
  })
  name: string;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内总投递次数",
  })
  recentCount: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内失败投递次数",
  })
  failedCount: number;
}

/** 自动生成的值班交接核对条目。 */
export class ShiftHandoverChecklistItemDto {
  @ApiProperty({
    description: "核对项稳定标识（用于前端勾选状态绑定）",
    example: "kill-switch-active",
  })
  id: string;

  @ApiProperty({
    enum: [...SHIFT_HANDOVER_CHECKLIST_SEVERITIES],
    description: "严重度（critical / high / medium / info）",
  })
  severity: ShiftHandoverChecklistSeverity;

  @ApiProperty({
    description: "中文核对文案",
  })
  textZh: string;

  @ApiProperty({
    description: "英文核对文案",
  })
  textEn: string;

  @ApiPropertyOptional({
    type: String,
    description: "建议跳转排查的管理台路由",
    example: "/inbox",
  })
  route?: string;
}

/** 窗口内已完成作业概况（仅 `includeCompletedSummary=true` 时返回）。 */
export class ShiftHandoverCompletedSummaryDto {
  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内成功完成的自动化任务执行次数（不含合成取消行）",
  })
  succeededExecutions: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内失败或超时的自动化任务执行次数（不含合成取消行）",
  })
  failedExecutions: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内正常结束的数字员工会话数",
  })
  succeededSessions: number;

  @ApiProperty({
    type: Number,
    minimum: 0,
    description: "窗口内失败或超预算结束的数字员工会话数",
  })
  failedSessions: number;
}

/** `POST /api/shift-handover/generate` 响应体：企业运维一键值班交接单。 */
export class ShiftHandoverDossierDto {
  @ApiProperty({
    format: "date-time",
    description: "交接单生成时间（ISO 8601）",
  })
  generatedAt: string;

  @ApiProperty({
    type: Number,
    minimum: SHIFT_HANDOVER_MIN_WINDOW_HOURS,
    maximum: SHIFT_HANDOVER_MAX_WINDOW_HOURS,
    description: "实际采用的交接回顾时间窗口（小时）",
  })
  windowHours: number;

  @ApiProperty({
    description: "生成人标识（当前登录管理员用户名）",
    example: "admin",
  })
  generatedBy: string;

  @ApiProperty({
    description:
      "对结构化交接单规范化 JSON 计算的 64 位小写 SHA-256 完整性摘要（防篡改核验）",
    example: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  })
  integritySha256: string;

  @ApiProperty({
    type: Boolean,
    description: "当前是否存在已生效的全局或项目级紧急停机闸",
  })
  killSwitchActive: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "生效停机闸摘要说明（未拉闸时为 null）",
  })
  killSwitchSummary?: string | null;

  @ApiProperty({
    type: [ShiftHandoverActiveSessionDto],
    description: "进行中或等待审批的未结数字员工会话列表（最多 20 条）",
  })
  activeSessions: ShiftHandoverActiveSessionDto[];

  @ApiProperty({
    type: [ShiftHandoverPendingApprovalDto],
    description: "当前未过期且待审批的 Agent 工具调用列表（最多 20 条）",
  })
  pendingApprovals: ShiftHandoverPendingApprovalDto[];

  @ApiProperty({
    type: [ShiftHandoverUnresolvedFailureDto],
    description:
      "窗口内最新一次真实执行仍处于失败/超时状态的任务列表（脱敏，最多 20 条）",
  })
  unresolvedFailures: ShiftHandoverUnresolvedFailureDto[];

  @ApiProperty({
    type: [ShiftHandoverRecentTriggerDto],
    description: "窗口内有投递活动的入站事件触发器统计（最多 20 条）",
  })
  recentTriggers: ShiftHandoverRecentTriggerDto[];

  @ApiProperty({
    type: [ShiftHandoverChecklistItemDto],
    description: "根据实时运行态势自动生成的值班交接核对清单（按严重度排序）",
  })
  checklist: ShiftHandoverChecklistItemDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "经 RuntimeSecretScrubber 脱敏后的交班人备注（未填写时为 null）",
  })
  outgoingNote?: string | null;

  @ApiPropertyOptional({
    type: ShiftHandoverCompletedSummaryDto,
    description:
      "窗口内已完成作业统计（仅请求 includeCompletedSummary=true 时返回）",
  })
  completedSummary?: ShiftHandoverCompletedSummaryDto;

  @ApiProperty({
    description: "可直接复制到值班群或运维工单的标准 Markdown 交接单正文",
  })
  markdown: string;

  @ApiProperty({
    type: [String],
    description:
      "本次聚合中发生查询降级的数据源标识列表；为空表示全部维度采集完整",
  })
  degradedSections: string[];
}
